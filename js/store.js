// Everything the reader remembers: settings and progress (localStorage), zip indexes and covers
// (IndexedDB), and pages you've opened (Cache Storage, kept for the last few volumes).
const NS = new URLSearchParams(location.search).has('mock') ? 'mr.mock.' : 'mr.';

export const local = {
  get(k, d = null) { try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch { /* full or blocked */ } },
  del(k) { try { localStorage.removeItem(NS + k); } catch { /* blocked */ } },
};

// --- IndexedDB ---------------------------------------------------------------
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(NS + 'db', 1); } catch { return resolve(null); }
      req.onupgradeneeded = () => { const d = req.result; d.createObjectStore('index'); d.createObjectStore('covers'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const t = d.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => resolve(r && 'result' in r ? r.result : null);
      t.onerror = t.onabort = () => resolve(null);
    } catch { resolve(null); }
  });
}
export const idb = {
  get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
  put: (store, key, val) => tx(store, 'readwrite', (s) => s.put(val, key)),
  del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
};

// --- page cache --------------------------------------------------------------
const CACHE = NS + 'pages';
const KEEP_VOLUMES = 3;
const pageUrl = (volId, i) => `${location.origin}/__pages/${encodeURIComponent(volId)}/${i}`;
const hasCaches = typeof caches !== 'undefined';

export const pages = {
  async get(volId, i) {
    if (!hasCaches) return null;
    try { const r = await (await caches.open(CACHE)).match(pageUrl(volId, i)); return r ? await r.blob() : null; } catch { return null; }
  },
  async put(volId, i, blob) {
    if (!hasCaches) return;
    try {
      const c = await caches.open(CACHE);
      await c.put(pageUrl(volId, i), new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }));
    } catch { /* quota: fine, we just won't cache */ }
  },
  // Mark a volume as recently read; forget the pages of volumes beyond the last few.
  async touch(volId) {
    const lru = local.get('pageLRU', []).filter((v) => v !== volId);
    lru.unshift(volId);
    const drop = lru.splice(KEEP_VOLUMES);
    local.set('pageLRU', lru);
    if (!drop.length || !hasCaches) return;
    try {
      const c = await caches.open(CACHE);
      for (const req of await c.keys()) {
        if (drop.some((v) => req.url.includes('/__pages/' + encodeURIComponent(v) + '/'))) await c.delete(req);
      }
    } catch { /* ignore */ }
  },
  async clear() { if (hasCaches) try { await caches.delete(CACHE); } catch { /* ignore */ } },
};

// --- progress + settings -----------------------------------------------------
export const progress = {
  all: () => local.get('progress', {}),
  get: (volId) => progress.all()[volId] || null,
  // p: the page you're on; c: first pages of the chapters you've read to the end
  set(volId, page, total) {
    const all = progress.all();
    const was = all[volId] || {};
    all[volId] = { ...was, p: page, n: total, t: Date.now(), done: page >= total - 2 || was.done || false };
    local.set('progress', all);
    local.set('last', volId);
  },
  chapterRead(volId, start) {
    const all = progress.all();
    const p = all[volId];
    if (!p || (p.c || []).includes(start)) return;
    p.c = [...(p.c || []), start].sort((x, y) => x - y);
    local.set('progress', all);
  },
  markDone(volId) { const all = progress.all(); if (all[volId]) { all[volId].done = true; local.set('progress', all); } },
  last: () => local.get('last', null),
};

export const settings = {
  get: () => ({ mode: 'auto', dir: 'rtl', offset: 0, ...local.get('settings', {}) }),
  set(patch) { const s = { ...settings.get(), ...patch }; local.set('settings', s); return s; },
};
