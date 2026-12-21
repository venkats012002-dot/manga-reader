// Some of the volumes are RAR archives wearing a .cbz name. RAR5 keeps a "quick open" copy of every
// page's header near the end of the file, so, like the zip reader, one small read lists the pages
// and each page is then one request of its own. Pages are compressed, so a small worker runs the
// official unrar code (compiled to WebAssembly) on each one.
import { drive } from './drive.js';
import { collator, isImage, mimeOf } from './util.js';

const SIG5 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];
export const isRar5 = (u) => u.length >= 8 && SIG5.every((b, i) => u[i] === b);
export const isRar4 = (u) => u.length >= 7 && [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00].every((b, i) => u[i] === b);

const utf8 = new TextDecoder();

class Cursor {
  constructor(buf, p) { this.b = buf; this.p = p; }
  vint() {
    let r = 0, s = 0, b;
    do {
      if (this.p >= this.b.length) throw new RangeError('short');
      b = this.b[this.p++];
      r += (b & 0x7f) * 2 ** s;
      s += 7;
    } while (b & 0x80);
    return r;
  }
}

// One header block at buf[p]: { len (the whole block: CRC, size and header), type, data (bytes
// that follow it), ... }, or null when buf stops before the block does.
function block(buf, p) {
  try {
    const c = new Cursor(buf, p + 4);
    const hsize = c.vint();
    const hstart = c.p;
    const len = hstart - p + hsize;
    if (p + len > buf.length) return { short: true, len };
    const type = c.vint(), flags = c.vint();
    const extra = flags & 1 ? c.vint() : 0;
    const data = flags & 2 ? c.vint() : 0;
    const b = { len, type, data };
    if (type === 1) {
      b.arcFlags = c.vint();
      if (b.arcFlags & 2) c.vint();
      let q = hstart + hsize - extra;
      while (q < hstart + hsize) {
        const r = new Cursor(buf, q);
        const size = r.vint(), after = r.p;
        if (r.vint() === 1) { const lf = r.vint(); if (lf & 1) b.qo = r.vint(); }
        q = after + size;
      }
    } else if (type === 2 || type === 3) {
      const ff = c.vint();
      c.vint(); c.vint(); // unpacked size, attributes
      if (ff & 2) c.p += 4;
      if (ff & 4) c.p += 4;
      const ci = c.vint();
      b.solid = !!(ci & 0x40);
      b.method = (ci >> 7) & 7;
      c.vint();
      const nl = c.vint();
      b.name = utf8.decode(buf.subarray(c.p, c.p + nl));
      b.dir = !!(ff & 1);
    }
    return b;
  } catch { return { short: true, len: 0 }; }
}

const LOCKED = 'This volume is locked with a password.';

export async function readRarIndex(file, head, tail, tailStart) {
  if (isRar4(head)) throw new Error("This volume is an older kind of RAR file the reader can't open yet.");
  const main = block(head, 8);
  if (main.short || main.type !== 1) throw new Error(main.type === 4 ? LOCKED : 'This volume looks damaged.');
  if (main.arcFlags & 4) throw new Error("This volume is packed as one solid block, so its pages can't be opened one at a time.");
  const size = Number(file.size);
  const first = 8 + main.len;
  let found = [];
  let stop = size;
  if (main.qo) {
    const qoPos = 8 + main.qo;
    stop = qoPos;
    try { found = await quickOpen(file, qoPos, tail, tailStart); } catch { found = []; }
  }
  // Anything the quick-open list skipped (or the whole book, if it has none) is read header by header.
  found.sort((a, b) => a.off - b.off);
  const all = [];
  let at = first;
  for (const e of found) {
    if (e.off > at) all.push(...await walk(file, at, e.off));
    all.push(e);
    at = Math.max(at, e.off + e.hlen + e.csize);
  }
  if (at < stop) all.push(...await walk(file, at, stop));
  const pages = [];
  for (const e of all) {
    if (e.type !== 2 || e.dir || !isImage(e.name) || !e.csize) continue;
    if (e.solid) throw new Error("This volume is packed as one solid block, so its pages can't be opened one at a time.");
    pages.push({ kind: 'rar', name: e.name, off: e.off, hlen: e.hlen, csize: e.csize, method: e.method });
  }
  pages.sort((a, b) => collator.compare(a.name, b.name));
  return { pages, at: Date.now(), kind: 'rar' };
}

async function quickOpen(file, qoPos, tail, tailStart) {
  const size = Number(file.size);
  const buf = qoPos >= tailStart ? tail.subarray(qoPos - tailStart) : await drive.range(file.id, qoPos, size - 1);
  const qo = block(buf, 0);
  if (qo.short || qo.type !== 3 || qo.name !== 'QO') return [];
  const out = [];
  let q = qo.len;
  const end = Math.min(buf.length, qo.len + qo.data);
  while (q + 4 < end) {
    const c = new Cursor(buf, q + 4);
    const size2 = c.vint(), after = c.p;
    c.vint(); // flags
    const offset = c.vint();
    const dlen = c.vint();
    const h = block(buf, c.p);
    if (!h.short && dlen === h.len) out.push({ ...h, off: qoPos - offset, hlen: h.len, csize: h.data });
    q = after + size2;
  }
  return out;
}

// Read headers one after another between two offsets. A small gap (folder entries, notes) comes
// down in one request; across big page data we jump from header to header.
async function walk(file, from, to) {
  const out = [];
  let at = from, buf = new Uint8Array(0), bufAt = from;
  const fetchAt = async (p, atLeast = 0) => {
    const want = Math.max(atLeast, to - p <= 256 * 1024 ? to - p : 4096);
    bufAt = p;
    buf = await drive.range(file.id, p, Math.min(to, p + want) - 1);
  };
  while (at < to) {
    if (at < bufAt || at >= bufAt + buf.length) await fetchAt(at);
    let b = block(buf, at - bufAt);
    if (b.short) {
      if (bufAt === at && (bufAt + buf.length >= to || (b.len && buf.length >= b.len))) break;
      await fetchAt(at, b.len || 4096);
      b = block(buf, 0);
      if (b.short) break;
    }
    if (b.type === 4) throw new Error(LOCKED);
    if (b.type === 5) break;
    if (b.type === 2) out.push({ ...b, off: at, hlen: b.len, csize: b.data });
    at += b.len + b.data;
  }
  return out;
}

// --- one page ------------------------------------------------------------------
export async function readRarPage(fileId, e, signal) {
  const buf = await drive.range(fileId, e.off, e.off + e.hlen + e.csize - 1, signal);
  const type = mimeOf(e.name);
  if (e.method === 0) return new Blob([buf.subarray(e.hlen)], { type });
  return new Blob([await unpack(buf)], { type });
}

let worker = null, seq = 0;
const waiting = new Map();
function unpack(buf) {
  if (!worker) {
    worker = new Worker(new URL('./unrar-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const w = waiting.get(data.id);
      if (!w) return;
      waiting.delete(data.id);
      if (data.error) w.reject(new Error("This page couldn't be unpacked."));
      else w.resolve(data.out);
    };
    worker.onerror = () => {
      for (const w of waiting.values()) w.reject(new Error("This page couldn't be unpacked."));
      waiting.clear();
      worker = null;
    };
  }
  const id = ++seq;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    const copy = buf.slice();
    worker.postMessage({ id, buf: copy.buffer }, [copy.buffer]);
  });
}
