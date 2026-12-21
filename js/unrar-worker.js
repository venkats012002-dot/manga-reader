// Unpacks one RAR5 page. The page's own header and data arrive as they sit in the big file; we
// wrap them in the smallest archive unrar will accept (signature, main header, the page, end
// marker) and let unrar do the rest.
import { createExtractorFromData } from '../vendor/unrar/index.js';

let wasm = null;

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(u) {
  let c = 0xffffffff;
  for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// A header block: CRC32 of the rest, then the rest.
function headerBlock(body) {
  const out = new Uint8Array(4 + body.length);
  new DataView(out.buffer).setUint32(0, crc32(body), true);
  out.set(body, 4);
  return out;
}
const SIG = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00]);
const MAIN = headerBlock(new Uint8Array([3, 1, 0, 0]));  // size 3: main header, no flags, no archive flags
const END = headerBlock(new Uint8Array([3, 5, 0, 0]));   // size 3: end of archive

// unrar keeps one shared state, so pages are unpacked strictly one after another.
let chain = Promise.resolve();
self.onmessage = ({ data }) => { chain = chain.then(() => handle(data)); };

async function handle({ id, buf }) {
  try {
    if (!wasm) wasm = await (await fetch(new URL('../vendor/unrar/unrar.wasm', import.meta.url))).arrayBuffer();
    const page = new Uint8Array(buf);
    const arc = new Uint8Array(SIG.length + MAIN.length + page.length + END.length);
    let p = 0;
    for (const part of [SIG, MAIN, page, END]) { arc.set(part, p); p += part.length; }
    const ex = await createExtractorFromData({ wasmBinary: wasm, data: arc.buffer });
    let out = null;
    for (const f of ex.extract().files) if (f.extraction instanceof Uint8Array) out = f.extraction;
    if (!out || !out.length) throw new Error('empty');
    const copy = out.byteOffset || out.byteLength !== out.buffer.byteLength ? out.slice() : out;
    self.postMessage({ id, out: copy }, [copy.buffer]);
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message || e) });
  }
}
