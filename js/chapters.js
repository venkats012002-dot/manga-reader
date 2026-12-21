// Chapters inside a volume, read from how its pages are named: a folder per chapter
// ("Vol. 1 Ch. 3 - Pirate Hunter Zoro Enters/…"), or a chapter number in the file name ("c003").
import { allVolumes, getIndex, peekIndex } from './library.js';
import { local } from './store.js';

const MARK = /(?:^|[^a-z0-9])(?:chapter|chap|ch|c)[\s._#-]*(\d{1,4}(?:\.\d+)?)(?!\d)/i;

function parse(seg) {
  const m = seg.match(MARK);
  if (!m) return null;
  const title = seg.slice(m.index + m[0].length)
    .replace(/^[\s._]*[-–—:.]?\s*/, '')
    .replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return { num: parseFloat(m[1]), title };
}

// [{ num, title, start, end }] in page order; empty when the volume doesn't mark its chapters.
const memo = new WeakMap();
export function chaptersOf(idx) {
  if (!idx) return [];
  if (memo.has(idx)) return memo.get(idx);
  const list = [];
  idx.pages.forEach((p, i) => {
    const parts = p.name.split('/');
    const file = parts.pop();
    let info = null;
    for (let k = parts.length - 1; k >= 0 && !info; k--) info = parse(parts[k]);
    if (!info) { const f = parse(file.replace(/\.[a-z0-9]+$/i, '')); if (f) info = { num: f.num, title: '' }; }
    const key = info ? 'n' + info.num : 'd' + parts.join('/');
    const last = list[list.length - 1];
    if (last && last.key === key) { last.end = i; return; }
    list.push({ key, num: info ? info.num : null, title: info ? info.title : '', start: i, end: i });
  });
  let out = [];
  if (list.some((c) => c.num != null)) {
    const firstNum = list.findIndex((c) => c.num != null);
    out = list.map((c, i) => ({
      num: c.num,
      title: c.num != null ? c.title : i < firstNum ? 'Opening pages' : 'Extras',
      start: c.start, end: c.end,
    }));
  }
  memo.set(idx, out);
  return out;
}

// One volume's files number a few chapters one too high (it skips 822, and its last chapter
// "828" is the same number the next volume starts with). When a volume skips exactly one number
// and its last chapter collides with the next volume's first, the chapters after the gap step
// back by one.
function tidy(chs, nextChs) {
  const nums = chs.filter((c) => c.num != null);
  const nextFirst = (nextChs || []).find((c) => c.num != null)?.num;
  if (nums.length < 2 || nextFirst == null || nums[nums.length - 1].num !== nextFirst) return chs;
  const gaps = [];
  for (let i = 1; i < nums.length; i++) if (nums[i].num - nums[i - 1].num !== 1) gaps.push(i);
  if (gaps.length !== 1 || nums[gaps[0]].num - nums[gaps[0] - 1].num !== 2) return chs;
  const from = nums[gaps[0]].start;
  return chs.map((c) => (c.num != null && c.start >= from ? { ...c, num: c.num - 1 } : c));
}

// A volume's chapters, tidied against the next volume when we already have its index.
export async function volumeChapters(lib, vol, idx = null) {
  idx = idx || await getIndex(vol);
  const vols = allVolumes(lib);
  const next = vols[vols.findIndex((v) => v.id === vol.id) + 1];
  const nextIdx = next ? await peekIndex(next).catch(() => null) : null;
  const chs = tidy(chaptersOf(idx), nextIdx && chaptersOf(nextIdx));
  remember(vol, chs);
  return chs;
}

// first–last chapter of each volume, kept on this device so the shelf can show it straight away
export function chapterRange(vol) { return (local.get('chmap', {}) || {})[vol.id] || null; }
function remember(vol, chs) {
  const nums = chs.map((c) => c.num).filter((x) => x != null);
  const map = local.get('chmap', {}) || {};
  const val = nums.length ? [Math.min(...nums), Math.max(...nums), vol.size] : null;
  if (JSON.stringify(map[vol.id] || null) === JSON.stringify(val)) return;
  if (val) map[vol.id] = val; else delete map[vol.id];
  local.set('chmap', map);
}

export const chapterAt = (chs, page) => {
  for (let i = chs.length - 1; i >= 0; i--) if (chs[i].start <= page) return i;
  return chs.length ? 0 : -1;
};
export const chapterLabel = (c) => (c.num != null ? `Ch. ${c.num}` : c.title);

// Find chapter `n` anywhere in the library: { vol, chapter } or null.
export async function findChapter(lib, n, onProgress) {
  const vols = allVolumes(lib);
  const map = local.get('chmap', {}) || {};
  const known = (v) => map[v.id] && map[v.id][2] === v.size;
  // the volumes whose known range covers n, then any we haven't looked inside yet
  const likely = vols.filter((v) => known(v) && map[v.id][0] <= n && n <= map[v.id][1]);
  for (const v of likely) {
    const c = (await volumeChapters(lib, v)).find((x) => x.num === n);
    if (c) return { vol: v, chapter: c };
  }
  const unknown = vols.filter((v) => !known(v));
  let done = 0;
  for (let i = 0; i < unknown.length; i += 6) {
    const batch = unknown.slice(i, i + 6);
    const found = await Promise.all(batch.map(async (v) => {
      try {
        const c = (await volumeChapters(lib, v)).find((x) => x.num === n);
        return c ? { vol: v, chapter: c } : null;
      } catch { return null; }
    }));
    done += batch.length;
    onProgress?.(done, unknown.length);
    const hit = found.find(Boolean);
    if (hit) return hit;
  }
  return null;
}
