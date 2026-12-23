// Boot, sign-in and routing: #/ is the shelf, #/v/<volume id>/<page> is the reader.
import { auth, MOCK } from './auth.js';
import { AuthError } from './drive.js';
import { renderShelf } from './shelf.js';
import { openReader } from './reader.js';
import { loadLibrary, cachedLibrary, folderList, saveFolders } from './library.js';
import { el, $ } from './util.js';
import { sketch, box, scribble, doodle } from './sketch.js';
import { pages, local } from './store.js';

const root = $('#app');

// A setup link (#setup=<folder id>,<folder id>,…) saves your folders on this device in one go.
// Everything after '#' stays on the device; it's never sent to a server. Works on a fresh load and
// when pasted into a tab where the reader is already open (then only the '#' part changes).
function setupLink() {
  const m = location.hash.match(/^#setup=([\w,-]+)/);
  if (!m) return false;
  const ids = m[1].split(',').filter((x) => /^[\w-]{10,}$/.test(x));
  if (ids.length) {
    const have = folderList();
    saveFolders([...have, ...ids.filter((id) => !have.some((f) => f.id === id)).map((id) => ({ id }))]);
    local.del('library');
  }
  history.replaceState(null, '', location.pathname + location.search + '#/');
  return true;
}
setupLink();

let lib = cachedLibrary();
let reader = null;
let refreshing = false, libError = null, loadedOnce = false;
let shelfScroll = 0;

const route = () => {
  const m = location.hash.match(/^#\/v\/([^/]+)(?:\/(\d+))?(\/c)?/);
  return m ? { name: 'read', id: decodeURIComponent(m[1]), page: m[2] ? +m[2] - 1 : null, exact: !!m[3] } : { name: 'shelf' };
};

function drawShelf() {
  renderShelf(root, lib || [], {
    refreshing, error: libError,
    onRefresh: refresh,
    onSignOut: () => { auth.signOut(); pages.clear(); local.del('library'); lib = null; loadedOnce = false; go(); },
  });
}

async function refresh() {
  if (refreshing) return;
  refreshing = true; libError = null;
  if (route().name === 'shelf' && auth.signedIn()) drawShelf();
  try {
    lib = await loadLibrary();
    loadedOnce = true;
  } catch (e) {
    if (e instanceof AuthError) { refreshing = false; return go(); }
    libError = e.message;
  }
  refreshing = false;
  if (route().name === 'shelf' && auth.signedIn()) { drawShelf(); scrollTo(0, shelfScroll); }
}

async function go() {
  if (!auth.signedIn()) return showSignIn();
  const r = route();
  if (r.name === 'read') {
    if (!reader) shelfScroll = scrollY;
    reader?.close(); reader = null;
    if (!lib || !lib.some((f) => f.vols.some((v) => v.id === r.id))) {
      root.replaceChildren(el('p.empty', { text: 'Opening your folders…' }));
      await refresh();
    }
    if (route().name !== 'read') return;
    reader = openReader(root, lib || [], r.id, r.page, { exact: r.exact, onExit: () => { location.hash = '#/'; }, onReconnect: () => auth.signIn() });
  } else {
    const wasReading = !!reader;
    reader?.close(); reader = null;
    drawShelf();
    if (wasReading) requestAnimationFrame(() => scrollTo(0, shelfScroll));
    if (!loadedOnce) refresh();
  }
}

function showSignIn(message) {
  reader?.close(); reader = null;
  const title = el('h1', { text: 'One Piece' });
  sketch(title, (rc, w, h, s) => scribble(rc, 4, w - 4, h - 2, s), { key: 'signin-title', layer: 'over', margin: 12 });
  const msg = el('p.fine', { text: message || auth.takeError() || 'Only your Google account can open this.' });
  const b = el('button.sk-btn.go', { disabled: !MOCK && !ready }, [ready || MOCK ? 'Sign in with Google' : 'getting ready…']);
  sketch(b, (rc, w, h, s) => box(rc, w, h, s), { key: 'signin-btn', boil: true, margin: 6 });
  b.addEventListener('click', async () => {
    msg.textContent = auth.sameTab ? 'Taking you to Google…' : 'A Google window will open. Pick your account.';
    try { await auth.signIn(); go(); } catch (e) { msg.textContent = e.message; }
  });
  const boat = el('span.cover-doodle');
  sketch(boat, (rc, w, h, s) => doodle(rc, 'boat', 0, 0, w / 60, s), { key: 'cover-boat', margin: 6 });
  const waves = el('span.cover-waves');
  sketch(waves, (rc, w, h, s) => doodle(rc, 'waves', 0, 0, w / 60, s), { key: 'cover-waves', margin: 6 });
  const sheet = el('div.sheet', {}, [boat, waves, title, el('p.sub', { text: 'your reading sketchbook' }), b, msg]);
  sketch(sheet, (rc, w, h, s) => box(rc, w, h, s, { roughness: 1.8, strokeWidth: 1.4 }), { key: 'sheet' });
  root.replaceChildren(el('main.signin', {}, [sheet]));
  signInButton = b;
}

let ready = false, signInButton = null;
addEventListener('hashchange', () => {
  if (setupLink()) { lib = null; loadedOnce = false; }
  go();
});

(async () => {
  go();
  try {
    await auth.prepare();
    ready = true;
    if (signInButton) { signInButton.disabled = false; signInButton.lastChild.textContent = 'Sign in with Google'; }
  } catch (e) {
    if (!auth.signedIn()) showSignIn(e.message);
  }
})();

window.__mr = { route, reader: () => reader?.debug(), lib: () => lib, refresh };
