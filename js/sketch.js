// Pencil drawing on top of the page: rough.js shapes sized to an element, redrawn when it resizes.
// Each element keeps its own seed, so its lines stay the same between redraws; "boil" draws three
// slightly different takes that flicker on hover, like a hand-drawn animation.
import { hashSeed } from './util.js';

export const INK = '#2a2825';
export const SOFT = 'rgba(42, 40, 37, .38)';
export const RED = '#bf3f2a';
const NS = 'http://www.w3.org/2000/svg';

export const pencil = (seed, o = {}) => ({ stroke: INK, strokeWidth: 1.25, roughness: 1.3, bowing: 1.1, seed, ...o });

const watched = new Map();
const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((list) => {
  for (const e of list) { const s = watched.get(e.target); if (s) s.render(); }
}) : null;

export function sketch(el, draw, { margin = 10, key = '', boil = false, layer = 'under' } = {}) {
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  let svg = el.querySelector(`:scope > svg.sk-${layer}`);
  if (!svg) {
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', `sk sk-${layer}`);
    svg.setAttribute('aria-hidden', 'true');
    if (layer === 'under') el.prepend(svg); else el.append(svg);
  }
  const seed = hashSeed(key || el.textContent || String(Math.random()));
  let lastW = 0, lastH = 0;
  const state = {
    svg,
    render(force = false) {
      const w = el.offsetWidth, h = el.offsetHeight;
      if (!w || !h) return;
      if (!force && w === lastW && h === lastH) return;
      lastW = w; lastH = h;
      svg.setAttribute('width', w + margin * 2);
      svg.setAttribute('height', h + margin * 2);
      svg.style.left = svg.style.top = -margin + 'px';
      svg.replaceChildren();
      const rc = rough.svg(svg);
      const takes = boil ? 3 : 1;
      for (let t = 0; t < takes; t++) {
        const g = document.createElementNS(NS, 'g');
        g.setAttribute('class', 'v' + t);
        g.setAttribute('transform', `translate(${margin} ${margin})`);
        for (const n of [].concat(draw(rc, w, h, seed + t * 7919) || [])) if (n) g.append(n);
        svg.append(g);
      }
    },
    redraw() { state.render(true); },
  };
  if (boil) el.classList.add('boil');
  watched.set(el, state);
  ro?.observe(el);
  requestAnimationFrame(() => state.render());
  return state;
}

// --- shapes --------------------------------------------------------------------
export const box = (rc, w, h, seed, o = {}) => rc.rectangle(1, 1, w - 2, h - 2, pencil(seed, o));

export const underline = (rc, x0, x1, y, seed, o = {}) => rc.curve(
  [[x0, y + 1], [x0 + (x1 - x0) * 0.35, y - 1.5], [x0 + (x1 - x0) * 0.7, y + 1.2], [x1, y - 0.5]],
  pencil(seed, { roughness: 1.1, ...o }),
);

// A quick looping scribble, the way you'd underline a title twice in red.
export const scribble = (rc, x0, x1, y, seed, o = {}) => {
  const pts = [];
  const n = Math.max(4, Math.round((x1 - x0) / 38));
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    pts.push([x, y + (i % 2 ? 3.5 : -1.5)]);
  }
  return rc.curve(pts, pencil(seed, { stroke: RED, strokeWidth: 1.8, roughness: 1.6, ...o }));
};

export const hatchBar = (rc, w, h, frac, seed, color = RED) => {
  const out = [rc.rectangle(1, 1, w - 2, h - 2, pencil(seed, { strokeWidth: 1, roughness: 0.9, stroke: SOFT }))];
  if (frac > 0.01) {
    out.push(rc.rectangle(1, 1, Math.max(4, (w - 2) * Math.min(1, frac)), h - 2, pencil(seed + 3, {
      stroke: 'none', fill: color, fillStyle: 'hachure', hachureGap: 3.2, fillWeight: 1.3, hachureAngle: -48, roughness: 1.1,
    })));
  }
  return out;
};

export const tick = (rc, x, y, s, seed, color = RED) => rc.linearPath([[x, y + s * 0.5], [x + s * 0.35, y + s], [x + s, y]], pencil(seed, { stroke: color, strokeWidth: 2, roughness: 1.2 }));

// --- doodles (drawn in a 60x60 box) ----------------------------------------------
export const DOODLES = {
  boat: ['M6 38 L54 38 L46 50 L14 50 Z', 'M30 38 L30 8', 'M31 10 L50 34 L31 34 Z', 'M30 9 L22 13 L30 16'],
  waves: ['M2 30 Q 9 22 16 30 T 30 30 T 44 30 T 58 30', 'M8 42 Q 15 34 22 42 T 36 42 T 50 42'],
  gull: ['M8 30 Q 18 18 28 30 Q 38 18 48 30'],
  star: ['M30 6 L36 23 L54 23 L40 34 L45 52 L30 41 L15 52 L20 34 L6 23 L24 23 Z'],
  sun: ['M30 18 a 12 12 0 1 0 0.1 0', 'M30 4 L30 11', 'M30 49 L30 56', 'M4 30 L11 30', 'M49 30 L56 30', 'M12 12 L17 17', 'M43 43 L48 48', 'M12 48 L17 43', 'M43 17 L48 12'],
  fish: ['M10 30 Q 26 14 44 30 Q 26 46 10 30 Z', 'M44 30 L56 20 L54 30 L56 40 Z', 'M20 27 a 1.6 1.6 0 1 0 0.1 0'],
  spiral: ['M30 30 m -2 0 a 2 2 0 1 1 4 0 a 5 5 0 1 1 -9 0 a 9 9 0 1 1 16 0 a 13 13 0 1 1 -23 0 a 17 17 0 1 1 30 0'],
  arrow: ['M4 40 C 18 18, 38 14, 54 22', 'M44 14 L55 22 L44 29'],
  compass: ['M30 6 a 24 24 0 1 0 0.1 0', 'M30 12 L35 30 L30 48 L25 30 Z', 'M12 30 L48 30'],
};

export function doodle(rc, name, x, y, scale, seed, o = {}) {
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
  for (const d of DOODLES[name]) g.append(rc.path(d, pencil(seed, { strokeWidth: 1.3 / scale, roughness: 1.4, ...o })));
  return g;
}
