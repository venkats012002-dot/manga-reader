// The collection: which folders, which volumes, their indexes, pages and covers.
import { drive } from './drive.js';
import { readIndex, readPage } from './zip.js';
import { idb, local, pages } from './store.js';
import { MOCK } from './auth.js';
import { Queue, collator, volNumber } from './util.js';

export const queue = new Queue(4);

const MOCK_FOLDERS = [{ id: 'mock-part1' }, { id: 'mock-part2' }, { id: 'mock-part3' }];

export function folderList() {
  const saved = local.get('folders');
  if (Array.isArray(saved)) return saved;
  return (MOCK ? MOCK_FOLDERS : (window.MR_CONFIG.folders || [])).map((f) => ({ id: f.id }));
}
export function saveFolders(list) { local.set('folders', list.map((f) => ({ id: f.id }))); }

export const cleanFolderName = (n) => (n || '').replace(/\s*\([^)]*\)?\s*$/, '').trim() || n;

// Library shape: [{ id, name, vols: [{ id, name, num, size, folder }] }]
export const cachedLibrary = () => local.get('library', null);

export async function loadLibrary() {
  const folders = folderList();
  const out = await Promise.all(folders.map(async (f) => {
    const [name, files] = await Promise.all([drive.folderName(f.id).catch(() => 'Folder'), drive.list(f.id)]);
    const vols = files
      .filter((x) => /\.cbz$/i.test(x.name))
      .map((x) => ({ id: x.id, name: x.name, num: volNumber(x.name), size: Number(x.size || 0), folder: f.id }))
      .sort((a, b) => (a.num - b.num) || collator.compare(a.name, b.name));
    return { id: f.id, name, vols };
  }));
  out.sort((a, b) => (a.vols[0]?.num ?? 1e9) - (b.vols[0]?.num ?? 1e9));
  local.set('library', out);
  return out;
}

export const allVolumes = (lib) => (lib || []).flatMap((f) => f.vols);

// --- indexes -----------------------------------------------------------------
const indexMem = new Map();
export async function getIndex(vol) {
  if (indexMem.has(vol.id)) return indexMem.get(vol.id);
  const p = (async () => {
    const cached = await idb.get('index', vol.id);
    if (cached && cached.size === vol.size && cached.pages?.length) return cached;
    const idx = await readIndex(vol);
    idx.size = vol.size;
    if (!idx.pages.length) throw new Error('No pages found in this volume.');
    idb.put('index', vol.id, idx);
    return idx;
  })();
  indexMem.set(vol.id, p);
  p.catch(() => indexMem.delete(vol.id));
  return p;
}

// The index only if we already have it (memory or this device), never from the network.
export async function peekIndex(vol) {
  if (indexMem.has(vol.id)) return indexMem.get(vol.id).catch(() => null);
  const cached = await idb.get('index', vol.id);
  return cached && cached.size === vol.size && cached.pages?.length ? cached : null;
}

// --- pages -------------------------------------------------------------------
// In memory we keep decoded pages near where you're reading: { url, w, h }.
const pageMem = new Map(); // key `${volId}:${i}` -> Promise<{url,w,h}>
const key = (v, i) => v.id + ':' + i;

async function decode(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try { await img.decode(); } catch {
    await new Promise((res, rej) => { if (img.complete && img.naturalWidth) res(); else { img.onload = res; img.onerror = () => rej(new Error("This page couldn't be shown.")); } });
  }
  return { url, w: img.naturalWidth, h: img.naturalHeight };
}

export function getPage(vol, idx, i, prio = 1) {
  const k = key(vol, i);
  if (pageMem.has(k)) return pageMem.get(k);
  const e = idx.pages[i];
  const p = queue.add(async () => {
    let blob = await pages.get(vol.id, i);
    if (!blob) {
      blob = await readPage(vol.id, e);
      pages.put(vol.id, i, blob);
    }
    return decode(blob);
  }, prio);
  pageMem.set(k, p);
  p.catch(() => pageMem.delete(k));
  return p;
}
export const peekPage = (vol, i) => pageMem.get(key(vol, i));

// Let go of decoded pages far from where you are.
export function trimPages(vol, center, keep = 12) {
  for (const [k, p] of pageMem) {
    const [vid, si] = [k.slice(0, k.lastIndexOf(':')), +k.slice(k.lastIndexOf(':') + 1)];
    if (vid !== vol.id || Math.abs(si - center) > keep) {
      pageMem.delete(k);
      p.then((r) => URL.revokeObjectURL(r.url), () => {});
    }
  }
}

// --- covers ------------------------------------------------------------------
const coverMem = new Map();
export function getCover(vol) {
  if (coverMem.has(vol.id)) return coverMem.get(vol.id);
  const p = (async () => {
    let blob = await idb.get('covers', vol.id);
    if (!blob) {
      blob = await queue.add(async () => {
        const idx = await getIndex(vol);
        const full = await readPage(vol.id, idx.pages[0]);
        return shrink(full, 420);
      }, 10);
      if (blob) idb.put('covers', vol.id, blob);
    }
    return URL.createObjectURL(blob);
  })();
  coverMem.set(vol.id, p);
  p.catch(() => coverMem.delete(vol.id));
  return p;
}

async function shrink(blob, width) {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, width / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    return await new Promise((r) => c.toBlob((b) => r(b || blob), 'image/jpeg', 0.84));
  } catch { return blob; }
}
