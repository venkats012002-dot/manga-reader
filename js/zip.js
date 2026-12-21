// Reads a .cbz (a zip of images) straight from Drive, a few bytes at a time: the table of contents
// lives at the end of the file, so one small request lists every page, and each page is then one
// request of its own.
import { drive } from './drive.js';
import { collator, isImage, mimeOf } from './util.js';
import { isRar5, isRar4, readRarIndex, readRarPage } from './rar.js';

const TAIL = 128 * 1024;

export async function readIndex(file) {
  const size = Number(file.size);
  const tailLen = Math.min(size, TAIL);
  const tailStart = size - tailLen;
  const tail = await drive.range(file.id, tailStart, size - 1);
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) {
    // No zip directory: some volumes are RAR archives with a .cbz name.
    const head = tailStart === 0 ? tail : await drive.range(file.id, 0, Math.min(size, 4096) - 1);
    if (isRar5(head) || isRar4(head)) return readRarIndex(file, head, tail, tailStart);
    throw new Error("This doesn't look like a .cbz file.");
  }
  let count = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) {
    // zip64: the real numbers sit in a record just before
    const loc = eocd - 20;
    if (loc >= 0 && dv.getUint32(loc, true) === 0x07064b50) {
      const z64 = Number(dv.getBigUint64(loc + 8, true)) - tailStart;
      if (z64 >= 0) {
        count = Number(dv.getBigUint64(z64 + 32, true));
        cdSize = Number(dv.getBigUint64(z64 + 40, true));
        cdOff = Number(dv.getBigUint64(z64 + 48, true));
      }
    }
  }
  const cd = cdOff >= tailStart
    ? tail.subarray(cdOff - tailStart, cdOff - tailStart + cdSize)
    : await drive.range(file.id, cdOff, cdOff + cdSize - 1);
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const utf8 = new TextDecoder();
  const latin = new TextDecoder('latin1');
  const entries = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.length; n++) {
    if (cv.getUint32(p, true) !== 0x02014b50) break;
    const flags = cv.getUint16(p + 8, true);
    const method = cv.getUint16(p + 10, true);
    let csize = cv.getUint32(p + 20, true);
    const nl = cv.getUint16(p + 28, true), el = cv.getUint16(p + 30, true), cl = cv.getUint16(p + 32, true);
    let off = cv.getUint32(p + 42, true);
    const nameBytes = cd.subarray(p + 46, p + 46 + nl);
    const name = (flags & 0x800 ? utf8 : latin).decode(nameBytes);
    if (csize === 0xffffffff || off === 0xffffffff) {
      // zip64 extra field
      let q = p + 46 + nl;
      const end = q + el;
      while (q + 4 <= end) {
        const id = cv.getUint16(q, true), len = cv.getUint16(q + 2, true);
        if (id === 1) {
          let k = q + 4;
          if (cv.getUint32(p + 24, true) === 0xffffffff) k += 8;
          if (csize === 0xffffffff) { csize = Number(cv.getBigUint64(k, true)); k += 8; }
          if (off === 0xffffffff) off = Number(cv.getBigUint64(k, true));
        }
        q += 4 + len;
      }
    }
    if (isImage(name) && csize > 0) entries.push({ name, method, csize, off, nl, el });
    p += 46 + nl + el + cl;
  }
  entries.sort((a, b) => collator.compare(a.name, b.name));
  return { pages: entries, at: Date.now() };
}

export async function readPage(fileId, e, signal) {
  if (e.kind === 'rar') return readRarPage(fileId, e, signal);
  // Ask for the local header and the data in one go; the header's own extra field is usually the
  // same length as the directory's, with a little slack in case it isn't.
  const guess = 30 + e.nl + e.el + 64;
  let buf = await drive.range(fileId, e.off, e.off + guess + e.csize - 1, signal);
  const hv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (hv.getUint32(0, true) !== 0x04034b50) throw new Error('This page is damaged in the file.');
  const start = 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
  if (start + e.csize > buf.length) {
    const rest = await drive.range(fileId, e.off + buf.length, e.off + start + e.csize - 1, signal);
    const all = new Uint8Array(buf.length + rest.length);
    all.set(buf); all.set(rest, buf.length);
    buf = all;
  }
  const raw = buf.subarray(start, start + e.csize);
  const type = mimeOf(e.name);
  if (e.method === 0) return new Blob([raw], { type });
  if (e.method === 8) {
    const out = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Blob([await new Response(out).arrayBuffer()], { type });
  }
  throw new Error('This page uses a compression the reader does not know.');
}
