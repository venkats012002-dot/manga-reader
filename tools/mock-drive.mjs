// A tiny stand-in for the Google Drive API, for testing the reader offline.
// usage: node tools/mock-drive.mjs   (serves tools/mock-data on http://localhost:5289/drive/v3/)
// Folders are the sub-folders of mock-data; any file with "quota" in its name answers like a
// Drive file whose download quota ran out.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'mock-data');
const PORT = +(process.env.PORT || 5289);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function scan() {
  const folders = {}, files = {};
  for (const d of fs.readdirSync(DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const fid = 'mock-' + slug(d.name).split('-').slice(0, 2).join('');
    folders[fid] = { id: fid, name: d.name, files: [] };
    for (const f of fs.readdirSync(path.join(DIR, d.name))) {
      const p = path.join(DIR, d.name, f);
      const id = fid + '-' + slug(f);
      const rec = { id, name: f, size: String(fs.statSync(p).size), path: p };
      folders[fid].files.push(rec);
      files[id] = rec;
    }
  }
  return { folders, files };
}

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  await sleep(40 + Math.random() * 60);
  const u = new URL(req.url, 'http://x');
  const { folders, files } = scan();
  const m = u.pathname.match(/^\/drive\/v3\/files(?:\/([^/]+))?$/);
  if (!m) return json(res, 404, { error: { code: 404, message: 'not found' } });
  if (!m[1]) {
    const q = u.searchParams.get('q') || '';
    const fm = q.match(/'([^']+)' in parents/);
    const f = fm && folders[fm[1]];
    if (!f) return json(res, 404, { error: { code: 404, message: 'File not found: ' + (fm && fm[1]) } });
    return json(res, 200, { files: f.files.map(({ id, name, size }) => ({ id, name, size })) });
  }
  const id = m[1];
  if (folders[id]) return json(res, 200, { id, name: folders[id].name });
  const f = files[id];
  if (!f) return json(res, 404, { error: { code: 404, message: 'File not found: ' + id } });
  if (u.searchParams.get('alt') !== 'media') return json(res, 200, { id, name: f.name, size: f.size });
  if (/quota/i.test(f.name)) {
    return json(res, 403, { error: { code: 403, message: 'The download quota for this file has been exceeded.', errors: [{ reason: 'downloadQuotaExceeded' }] } });
  }
  const size = +f.size;
  const r = (req.headers.range || '').match(/bytes=(\d+)-(\d*)/);
  if (!r) { res.writeHead(200, { 'Content-Length': size }); return fs.createReadStream(f.path).pipe(res); }
  const start = +r[1], end = Math.min(r[2] ? +r[2] : size - 1, size - 1);
  res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1, 'Content-Type': 'application/octet-stream' });
  fs.createReadStream(f.path, { start, end }).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log('mock drive on http://localhost:' + PORT + '/drive/v3/'));
