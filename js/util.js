// Small shared helpers.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// el('div.card', { onclick, style: {...}, dataset: {...}, text: '..', html: '..' }, [children])
export function el(spec, props = {}, kids = []) {
  const [tag, ...cls] = spec.split('.');
  const n = document.createElement(tag || 'div');
  if (cls.length) n.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) n.style.setProperty(sk, sv); else n.style[sk] = sv; }
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of [].concat(kids)) if (k != null && k !== false) n.append(k);
  return n;
}

export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 2147483646 + 1;
}
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const volNumber = (name) => { const m = name.match(/(\d+(?:\.\d+)?)/); return m ? +m[1] : NaN; };
export const volLabel = (v) => (Number.isFinite(v.num) ? 'Vol. ' + v.num : v.name.replace(/\.cbz$/i, ''));
export const mimeOf = (name) => {
  const e = name.split('.').pop().toLowerCase();
  return { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }[e] || 'application/octet-stream';
};
export const isImage = (name) => /\.(jpe?g|png|webp|gif|avif)$/i.test(name) && !/(^|\/)(__MACOSX|\.)/.test(name);

// A tiny priority queue that runs at most `n` jobs at once. Lower priority number runs first.
export class Queue {
  constructor(n) { this.n = n; this.running = 0; this.jobs = []; }
  add(fn, prio = 5) {
    return new Promise((resolve, reject) => {
      this.jobs.push({ fn, prio, resolve, reject, t: performance.now() });
      this.jobs.sort((a, b) => a.prio - b.prio || a.t - b.t);
      this.pump();
    });
  }
  pump() {
    while (this.running < this.n && this.jobs.length) {
      const j = this.jobs.shift();
      this.running++;
      Promise.resolve().then(j.fn).then(j.resolve, j.reject).finally(() => { this.running--; this.pump(); });
    }
  }
}
