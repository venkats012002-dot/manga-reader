// Google sign-in (browser token flow). Tokens last an hour; when one runs out the reader asks for a
// tap to reconnect.
// - On a computer, Google's sign-in window pops up over the page (it only opens from a click).
// - On a phone, or when opened from the home screen, the page itself goes to Google and comes back
//   to where you were: pop-up windows are clumsy on phones and unreliable in home-screen apps.
import { local } from './store.js';

const C = window.MR_CONFIG;
let client = null;
let pending = [];
let listeners = [];

export const MOCK = new URLSearchParams(location.search).has('mock');
const SAME_TAB = matchMedia('(pointer: coarse)').matches || matchMedia('(display-mode: standalone)').matches;
const RETURN = 'mr.oauth';
let lastError = '';

const ss = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch { /* blocked */ } },
};

// This page's own address, the one Google sends you back to (registered in the Google project).
const backTo = () => location.origin + location.pathname.replace(/index\.html$/, '');

// Coming back from Google: the token (or the reason there isn't one) is in the address after '#'.
(function returning() {
  const h = location.hash;
  if (!/[#&](access_token|error)=/.test(h)) return;
  const p = new URLSearchParams(h.slice(1));
  const saved = ss.get(RETURN);
  ss.del(RETURN);
  if (saved && p.get('state') === saved.state) {
    if (p.get('access_token')) {
      local.set('token', { v: p.get('access_token'), exp: Date.now() + (Number(p.get('expires_in')) || 3600) * 1000 });
    } else {
      lastError = p.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in did not finish. Try again.';
    }
  } else lastError = 'Sign-in did not finish. Try again.';
  // never leave the token sitting in the address bar or the history
  history.replaceState(null, '', location.pathname + location.search + (saved?.hash && saved.hash.startsWith('#/') ? saved.hash : '#/'));
})();

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Google sign-in. Check your connection.'));
    document.head.append(s);
  });
}

export const auth = {
  token() {
    if (MOCK) return 'mock';
    const t = local.get('token');
    return t && t.exp > Date.now() + 30_000 ? t.v : null;
  },
  signedIn: () => !!auth.token(),
  onChange(fn) { listeners.push(fn); },
  // why the last same-tab sign-in didn't work, shown once on the sign-in page
  takeError() { const e = lastError; lastError = ''; return e; },

  async prepare() {
    if (MOCK || SAME_TAB) return;
    await loadGis();
    client = google.accounts.oauth2.initTokenClient({
      client_id: C.clientId,
      scope: C.scope,
      callback: (resp) => {
        const waiting = pending; pending = [];
        if (resp.error) { waiting.forEach((p) => p.reject(new Error(resp.error_description || resp.error))); return; }
        local.set('token', { v: resp.access_token, exp: Date.now() + (Number(resp.expires_in) || 3600) * 1000 });
        waiting.forEach((p) => p.resolve());
        listeners.forEach((fn) => fn(true));
      },
      error_callback: (e) => {
        const waiting = pending; pending = [];
        waiting.forEach((p) => p.reject(new Error(e.type === 'popup_closed' ? 'Sign-in window was closed.' : (e.message || 'Sign-in did not finish.'))));
      },
    });
  },

  sameTab: SAME_TAB,

  // Must be called from a click or tap.
  signIn() {
    if (MOCK) return Promise.resolve();
    if (SAME_TAB) {
      const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      ss.set(RETURN, { state, hash: location.hash });
      const q = new URLSearchParams({
        client_id: C.clientId, redirect_uri: backTo(), response_type: 'token', scope: C.scope,
        include_granted_scopes: 'true', state,
      });
      location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
      return new Promise(() => {}); // the page is leaving
    }
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject });
      client.requestAccessToken({ prompt: '' });
    });
  },

  expire() { local.del('token'); listeners.forEach((fn) => fn(false)); },

  signOut() {
    const t = local.get('token');
    local.del('token');
    if (t) {
      if (window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.v, () => {});
      else fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: t.v }) }).catch(() => {});
    }
    listeners.forEach((fn) => fn(false));
  },
};
