// Google Drive: list the volume folders and fetch byte ranges of a volume.
import { auth, MOCK } from './auth.js';
import { sleep } from './util.js';

const BASE = MOCK ? 'http://localhost:5289/drive/v3/' : 'https://www.googleapis.com/drive/v3/';

export class AuthError extends Error {}
export class QuotaError extends Error {}

async function call(path, { range, signal } = {}) {
  for (let attempt = 0; ; attempt++) {
    const token = auth.token();
    if (!token) throw new AuthError('signed out');
    let r;
    try {
      r = await fetch(BASE + path, { headers: { Authorization: 'Bearer ' + token, ...(range ? { Range: `bytes=${range[0]}-${range[1]}` } : {}) }, signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (attempt < 3) { await sleep(600 * 2 ** attempt); continue; }
      throw new Error("Couldn't reach Google Drive. Check your connection.");
    }
    if (r.ok) {
      if (range && r.status !== 206) {
        // Never pull a whole 300 MB volume by accident.
        try { await r.body?.cancel(); } catch { /* ignore */ }
        throw new Error('Drive sent the whole file instead of a part of it.');
      }
      return r;
    }
    let msg = '', reason = '';
    try { const j = await r.json(); msg = j.error?.message || ''; reason = j.error?.errors?.[0]?.reason || ''; } catch { /* not json */ }
    if (r.status === 401) { auth.expire(); throw new AuthError('signed out'); }
    if (r.status === 403 && /quota|limit/i.test(reason + msg) && !/rateLimit|userRateLimit/i.test(reason)) {
      throw new QuotaError('Google is limiting downloads of this volume right now. It usually clears within a day.');
    }
    if ((r.status === 429 || r.status >= 500 || /rateLimit/i.test(reason)) && attempt < 4) { await sleep(700 * 2 ** attempt); continue; }
    if (r.status === 404) throw new Error("This file or folder isn't available to your account.");
    throw new Error(`Drive said ${r.status}${msg ? ': ' + msg : ''}`);
  }
}

export const drive = {
  async folderName(id) {
    const j = await (await call(`files/${id}?fields=name&supportsAllDrives=true`)).json();
    return j.name;
  },
  async list(folderId) {
    let out = [], token = '';
    do {
      const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
      const j = await (await call(`files?q=${q}&fields=nextPageToken,files(id,name,size)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${token ? '&pageToken=' + token : ''}`)).json();
      out = out.concat(j.files || []);
      token = j.nextPageToken || '';
    } while (token);
    return out;
  },
  async range(fileId, from, to, signal) {
    const r = await call(`files/${fileId}?alt=media&supportsAllDrives=true`, { range: [from, to], signal });
    return new Uint8Array(await r.arrayBuffer());
  },
};
