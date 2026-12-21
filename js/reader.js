// The reader: right-to-left manga pages, one or two at a time, with zoom, swipe and a pencil scrubber.
import { el, clamp, volLabel } from './util.js';
import { sketch, box, pencil, tick, scribble, RED, SOFT, INK } from './sketch.js';
import { getIndex, peekIndex, getPage, trimPages, allVolumes } from './library.js';
import { chaptersOf, volumeChapters, chapterAt, chapterLabel } from './chapters.js';
import { progress, settings, pages } from './store.js';
import { AuthError } from './drive.js';

const isWide = (d) => d.w > d.h * 1.08;

export function openReader(root, lib, volId, startPage, { exact = false, onExit, onReconnect }) {
  const vols = allVolumes(lib);
  const vi = vols.findIndex((v) => v.id === volId);
  const vol = vols[vi];
  const nextVol = vols[vi + 1] || null;
  let idx = null, n = 0;
  let cfg = settings.get();
  let double = false;
  let s = 0;               // first page of what's on screen
  let group = [];
  let token = 0;
  let ending = false;
  let zoom = { z: 1, x: 0, y: 0 };
  let closed = false;
  let chs = [];            // chapters in this volume

  // ---------------------------------------------------------------- DOM
  const spread = el('div.spread');
  const stage = el('div.stage', {}, [spread]);
  const loading = el('div.loading', { hidden: true }, [el('span.spin'), el('span.lt')]);
  sketch(loading.firstChild, (rc, w, h, sd) => rc.ellipse(w / 2, h / 2, w - 6, h - 8, pencil(sd, { strokeWidth: 1.6 })), { key: 'spin', margin: 4 });
  const noteBox = el('div.rnote', { hidden: true, role: 'status' });

  const back = el('a.back', { href: '#/', text: '← shelf' });
  const vname = el('span.vname', { text: vol ? volLabel(vol) : '' });
  const curNum = el('span', { text: '–' });
  const cur = el('b.cur', {}, [curNum]);
  const curTo = el('span.curto');
  const total = el('span.total');
  sketch(cur, (rc, w, h, sd) => rc.ellipse(w / 2, h / 2 + 1, w + 18, h + 4, pencil(sd, { stroke: RED, strokeWidth: 1.5, roughness: 1.6 })), { key: 'cur', layer: 'over', margin: 14 });
  const count = el('span.count', {}, [cur, curTo, total]);
  const chNum = el('b.chnum');
  const chTitle = el('span.chtitle');
  const chBtn = el('button.chap', { hidden: true, title: 'Chapters (c)', onclick: (e) => { e.stopPropagation(); if (e.detail) chBtn.blur(); if (toc.hidden) openContents(!e.detail); else closeContents(); } }, [chNum, chTitle]);

  const mk = (label, fn, title) => {
    // a mouse click leaves focus on the page, so Space keeps turning pages
    const b = el('button.sk-btn.small', { onclick: (e) => { e.stopPropagation(); if (e.detail) b.blur(); fn(); }, title }, [label]);
    sketch(b, (rc, w, h, sd) => box(rc, w, h, sd, { roughness: 1.1 }), { key: 'rb-' + title, boil: true, margin: 6 });
    return b;
  };
  const bMode = mk('', () => { cfg = settings.set({ mode: double ? 'single' : 'double' }); relayoutMode(true); }, 'pages');
  const bShift = mk('shift', () => { cfg = settings.set({ offset: cfg.offset ? 0 : 1 }); seen.clear(); show(align(s), 0); }, 'shift pages by one');
  const bDir = mk('', () => { cfg = settings.set({ dir: cfg.dir === 'rtl' ? 'ltr' : 'rtl' }); applyDir(); drawScrub(); }, 'reading direction');
  const bFull = mk('full screen', () => toggleFull(), 'full screen');
  if (!document.fullscreenEnabled) bFull.hidden = true;
  const ctrls = el('div.ctrls', {}, [bMode, bShift, bDir, bFull]);
  const bar = el('header.rbar', {}, [back, el('div.where', {}, [el('div.where-top', {}, [vname, count]), chBtn]), ctrls]);

  const knob = el('span.knob');
  const bubble = el('span.bubble', { hidden: true });
  const track = el('div.track');
  const scrub = el('div.scrub', { role: 'slider', 'aria-label': 'Page', tabindex: '0' }, [track, knob, bubble]);
  let scrubDraw = sketch(track, (rc, w, h, sd) => scrubShapes(rc, w, h, sd), { key: 'scrub', margin: 8 });

  const endcard = el('div.endcard', { hidden: true });
  const toc = el('div.toc-wrap', { hidden: true });
  const view = el('div.reader', {}, [stage, loading, noteBox, bar, scrub, endcard, toc]);
  root.replaceChildren(view);
  document.body.classList.add('reading');

  // ---------------------------------------------------------------- helpers
  const load = (i, prio) => getPage(vol, idx, i, prio);
  const here = () => location.hash.startsWith('#/v/' + vol.id);
  const exit = () => { closed = true; token++; onExit(); };
  const align = (p) => {
    if (!double || p <= 0) return Math.max(0, p);
    return (p - (cfg.offset ? 0 : 1)) % 2 === 0 ? p : p - 1;
  };
  async function groupAt(a) {
    if (!double) return [a];
    const da = await load(a, 0);
    if (isWide(da) || (a === 0 && !cfg.offset) || a + 1 >= n) return [a];
    const db = await load(a + 1, 0);
    return isWide(db) ? [a] : [a, a + 1];
  }
  // Remember how pages were paired on the way forward, so going back pairs them the same way.
  const seen = new Map(); // last page of a pair -> its first page
  async function prevStart(a) {
    const j = a - 1;
    if (j < 0) return null;
    if (!double) return j;
    if (seen.has(j)) return seen.get(j);
    if (isWide(await load(j, 0)) || j === 0) return j;
    const k = j - 1;
    if (k === 0 && !cfg.offset) return j;
    if ((k - (cfg.offset ? 0 : 1)) % 2 !== 0) return j;
    return isWide(await load(k, 0)) ? j : k;
  }
  const decideDouble = () => cfg.mode === 'double' || (cfg.mode === 'auto' && innerWidth > innerHeight * 1.1 && innerWidth >= 900);

  function applyDir() {
    view.classList.toggle('ltr', cfg.dir === 'ltr');
    setLabel(bDir, cfg.dir === 'rtl' ? 'read ←' : 'read →');
  }
  function setLabel(b, t) {
    const txt = [...b.childNodes].find((c) => c.nodeType === 3);
    if (txt) txt.textContent = t; else b.append(t);
  }
  function relayoutMode(force) {
    const d = decideDouble();
    if (d === double && !force) { layout(); return; }
    double = d;
    seen.clear();
    setLabel(bMode, double ? '2 pages' : '1 page');
    bShift.hidden = !double;
    show(align(s), 0);
  }

  // ---------------------------------------------------------------- showing pages
  let loadingTimer = 0;
  async function show(a, dir) {
    if (closed || !idx) return;
    a = clamp(a, 0, n - 1);
    const my = ++token;
    hideNote();
    clearTimeout(loadingTimer);
    loadingTimer = setTimeout(() => { if (my === token) { loading.querySelector('.lt').textContent = `page ${a + 1}`; loading.hidden = false; } }, 180);
    try {
      const g = await groupAt(a);
      const ds = await Promise.all(g.map((i) => load(i, 0)));
      if (my !== token || closed || !here()) return;
      s = a; group = g;
      seen.set(g[g.length - 1], g[0]);
      const imgs = ds.map((d, k) => el('img.pg', { src: d.url, alt: `Page ${g[k] + 1}`, draggable: 'false' }));
      spread.replaceChildren(...imgs);
      spread._dims = ds;
      resetZoom();
      layout();
      if (dir) { spread.classList.remove('in-next', 'in-prev'); void spread.offsetWidth; spread.classList.add(dir > 0 ? 'in-next' : 'in-prev'); }
      curNum.textContent = g[0] + 1;
      curTo.textContent = g.length > 1 ? '–' + (g[1] + 1) : '';
      total.textContent = ' / ' + n;
      drawScrub();
      showChapter();
      const lastShown = g[g.length - 1];
      progress.set(vol.id, s, n);
      // a chapter counts as read once its last page has been on screen
      for (const i of g) { const ci = chapterAt(chs, i); if (ci >= 0 && chs[ci].end === i) progress.chapterRead(vol.id, chs[ci].start); }
      if (lastShown >= n - 1) progress.markDone(vol.id);
      history.replaceState(null, '', `#/v/${vol.id}/${s + 1}`);
      prefetch(lastShown);
    } catch (e) {
      if (my !== token) return;
      showError(e, () => show(a, dir));
    } finally {
      if (my === token) { clearTimeout(loadingTimer); loading.hidden = true; }
    }
  }

  function prefetch(lastShown) {
    for (let i = lastShown + 1; i <= Math.min(n - 1, lastShown + 4); i++) load(i, i - lastShown + 1).catch(() => {});
    for (let i = s - 1; i >= Math.max(0, s - 2); i--) load(i, 6).catch(() => {});
    trimPages(vol, s, 14);
    if (nextVol && lastShown >= n - 5) getIndex(nextVol).catch(() => {});
  }

  // Turns queue up, so pressing three times quickly turns three times.
  let chain = Promise.resolve();
  let queued = 0;
  const turn = (fn) => { if (queued > 6) return; queued++; chain = chain.then(fn).catch(() => {}).finally(() => { queued--; }); };
  function next() {
    turn(async () => {
      if (ending) { if (nextVol) location.hash = `#/v/${nextVol.id}/1`; return; }
      const after = s + group.length;
      if (after >= n) { showEnd(); return; }
      await show(after, 1);
    });
  }
  function prev() {
    turn(async () => {
      if (ending) { hideEnd(); return; }
      try {
        const p = await prevStart(s);
        if (p != null) await show(p, -1);
      } catch (e) { showError(e, prev); }
    });
  }

  function layout() {
    const ds = spread._dims;
    if (!ds) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    const pad = W < 700 ? 0 : 12;
    const aspect = ds.reduce((t, d) => t + d.w / d.h, 0);
    let h = H - pad * 2, w = h * aspect;
    if (w > W - pad * 2) { w = W - pad * 2; h = w / aspect; }
    [...spread.children].forEach((img, k) => { img.style.width = (h * ds[k].w / ds[k].h).toFixed(1) + 'px'; img.style.height = h.toFixed(1) + 'px'; });
    spread._w = w; spread._h = h;
    applyZoom();
  }

  // ---------------------------------------------------------------- zoom
  function resetZoom() { zoom = { z: 1, x: 0, y: 0 }; applyZoom(); }
  function applyZoom() {
    const W = stage.clientWidth, H = stage.clientHeight;
    const mx = Math.max(0, ((spread._w || W) * zoom.z - W) / 2), my = Math.max(0, ((spread._h || H) * zoom.z - H) / 2);
    zoom.x = clamp(zoom.x, -mx, mx); zoom.y = clamp(zoom.y, -my, my);
    spread.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})`;
    view.classList.toggle('zoomed', zoom.z > 1.01);
  }
  function zoomAt(z, cx, cy) {
    const r = stage.getBoundingClientRect();
    const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
    const nz = clamp(z, 1, 5);
    zoom.x = px - (px - zoom.x) * (nz / zoom.z);
    zoom.y = py - (py - zoom.y) * (nz / zoom.z);
    zoom.z = nz;
    if (nz <= 1.01) { zoom.x = 0; zoom.y = 0; zoom.z = 1; }
    applyZoom();
  }

  // ---------------------------------------------------------------- end of volume
  function showEnd() {
    ending = true;
    progress.markDone(vol.id);
    const kids = [el('h2', { text: `That's the end of ${volLabel(vol)}.` })];
    if (nextVol) {
      const go = el('button.sk-btn.go', { onclick: (e) => { e.stopPropagation(); location.hash = `#/v/${nextVol.id}/1`; } }, [`${volLabel(nextVol)} →`]);
      sketch(go, (rc, w, h, sd) => box(rc, w, h, sd), { key: 'end-go', boil: true, margin: 6 });
      const upNext = el('p.upnext');
      kids.push(upNext, el('p', { text: 'Turn the page again to keep going.' }), go);
      peekIndex(nextVol).then((nx) => {
        const c = chaptersOf(nx).find((x) => x.num != null);
        if (c) upNext.textContent = `Up next: ${chapterLabel(c)}${c.title ? ', ' + c.title : ''}`;
      }).catch(() => {});
    } else kids.push(el('p', { text: "That's the last volume here for now." }));
    kids.push(el('a.link', { href: '#/', text: 'back to the shelf' }));
    endcard.replaceChildren(...kids);
    sketch(endcard, (rc, w, h, sd) => box(rc, w, h, sd, { roughness: 1.5 }), { key: 'endcard' });
    endcard.hidden = false;
    view.classList.add('ui');
  }
  function hideEnd() { ending = false; endcard.hidden = true; }

  // ---------------------------------------------------------------- notes + errors
  function showError(e, retry) {
    const auth = e instanceof AuthError;
    const kids = [el('p', { text: auth ? 'Your Google sign-in ran out (it lasts an hour).' : e.message || 'Something went wrong.' })];
    const b = el('button.sk-btn', {
      onclick: async (ev) => {
        ev.stopPropagation();
        try { if (auth) await onReconnect(); hideNote(); retry(); } catch (err) { kids[0].textContent = err.message; }
      },
    }, [auth ? 'reconnect' : 'try again']);
    sketch(b, (rc, w, h, sd) => box(rc, w, h, sd), { key: 'note-b', boil: true, margin: 6 });
    noteBox.replaceChildren(...kids, b);
    sketch(noteBox, (rc, w, h, sd) => box(rc, w, h, sd, { stroke: RED, roughness: 1.4 }), { key: 'rnote' });
    noteBox.hidden = false;
    loading.hidden = true;
  }
  function hideNote() { noteBox.hidden = true; }

  // ---------------------------------------------------------------- chapters
  function showChapter() {
    const ci = chapterAt(chs, s);
    chBtn.hidden = ci < 0;
    if (ci < 0) return;
    const c = chs[ci];
    chNum.textContent = c.num != null ? 'Ch. ' + c.num : '';
    chTitle.textContent = c.num != null ? c.title : c.title;
    chBtn.setAttribute('aria-label', `${chapterLabel(c)}${c.title && c.num != null ? ', ' + c.title : ''}. Show all chapters`);
  }
  function goChapter(i, dir = 0) {
    if (i < 0 || i >= chs.length) return;
    closeContents();
    if (ending) hideEnd();
    turn(() => show(chs[i].start, dir));
  }
  function nextChapter() {
    const ci = chapterAt(chs, s);
    if (ci < 0) return;
    if (ci + 1 < chs.length) goChapter(ci + 1, 1); else if (!ending) turn(async () => showEnd());
  }
  function prevChapter() {
    if (ending) { hideEnd(); return; }
    const ci = chapterAt(chs, s);
    if (ci < 0) return;
    goChapter(s > chs[ci].start ? ci : ci - 1, -1);
  }

  // The contents page: every chapter in the volume, where you are, and what you've read.
  function openContents(viaKey = false) {
    if (!chs.length) return;
    const ci = chapterAt(chs, s);
    const readStarts = new Set(progress.get(vol.id)?.c || []);
    const head = el('h2', { text: 'Contents' });
    sketch(head, (rc, w, h, sd) => scribble(rc, 2, w - 2, h - 2, sd), { key: 'toc-h', layer: 'over', margin: 10 });
    const close = el('button.link.toc-close', { onclick: (e) => { e.stopPropagation(); closeContents(); } }, ['close']);
    const numbered = chs.filter((c) => c.num != null).length;
    const rows = chs.map((c, i) => {
      const here = i === ci;
      const read = !here && readStarts.has(c.start);
      const numEl = el('span.toc-n', { text: c.num != null ? String(c.num) : '' });
      const mark = el('span.toc-mark');
      const b = el('button.toc-row' + (here ? '.here' : '') + (read ? '.read' : ''), {
        onclick: (e) => { e.stopPropagation(); goChapter(i, i > ci ? 1 : i < ci ? -1 : 0); },
        'aria-current': here ? 'true' : null,
        'aria-label': `${chapterLabel(c)}${c.num != null && c.title ? ', ' + c.title : ''}, page ${c.start + 1}${here ? ', you are here' : read ? ', read' : ''}`,
      }, [mark, numEl, el('span.toc-t', { text: c.title || chapterLabel(c) }), el('span.toc-dots'), el('span.toc-p', { text: String(c.start + 1) })]);
      if (here) sketch(numEl, (rc, w, h, sd) => { const tw = Math.max(h * 0.75, textWidth(numEl) || w); return rc.ellipse(w - tw / 2, h / 2 + 1, tw + 14, h + 4, pencil(sd, { stroke: RED, strokeWidth: 1.5, roughness: 1.4 })); }, { key: 'toc-here', layer: 'over', margin: 14 });
      if (read) sketch(mark, (rc, w, h, sd) => tick(rc, 1, 2, 12, sd), { key: 'toc-tick' + i, margin: 4 });
      return el('li', {}, [b]);
    });
    const digits = Math.max(1, ...chs.map((c) => (c.num != null ? String(c.num).length : 0)));
    const list = el('ol.toc-list', { style: { '--nd': String(digits) } }, rows);
    const sheet = el('section.toc', { role: 'dialog', 'aria-modal': 'true', 'aria-label': `Chapters in ${volLabel(vol)}`, onclick: (e) => e.stopPropagation() }, [
      el('header.toc-head', {}, [el('div', {}, [head, el('p.toc-sub', { text: `${volLabel(vol)} · ${numbered} chapter${numbered === 1 ? '' : 's'}` })]), close]),
      list,
    ]);
    sketch(sheet, (rc, w, h, sd) => box(rc, w, h, sd, { roughness: 1.5 }), { key: 'toc' });
    toc.replaceChildren(sheet);
    toc.hidden = false;
    showUi();
    requestAnimationFrame(() => {
      const cur = list.querySelector('.here') || list.querySelector('.toc-row');
      cur?.scrollIntoView({ block: 'center' });
      if (viaKey) cur?.focus({ preventScroll: true });
    });
  }
  function closeContents(refocus = false) {
    if (toc.hidden) return;
    toc.hidden = true;
    toc.replaceChildren();
    if (refocus) chBtn.focus({ preventScroll: true }); else document.activeElement?.blur?.();
  }
  // width of the digits themselves (the number sits right-aligned in a wider column)
  function textWidth(node) {
    const t = [...node.childNodes].find((c) => c.nodeType === 3);
    if (!t) return 0;
    const r = document.createRange(); r.selectNodeContents(t); return r.getBoundingClientRect().width;
  }
  function moveTocFocus(d) {
    const rows = [...toc.querySelectorAll('.toc-row')];
    const i = rows.indexOf(document.activeElement);
    rows[clamp(i + d, 0, rows.length - 1)]?.focus();
  }
  toc.addEventListener('click', closeContents);
  toc.addEventListener('pointerdown', (e) => e.stopPropagation());
  toc.addEventListener('wheel', (e) => e.stopPropagation());

  // ---------------------------------------------------------------- scrubber
  function scrubShapes(rc, w, h) {
    const y = h / 2;
    const out = [rc.line(0, y, w, y, pencil(11, { stroke: SOFT, strokeWidth: 1.2, roughness: 1.2 }))];
    if (n > 1) {
      const last = group.length ? group[group.length - 1] : s;
      const frac = clamp(last / (n - 1), 0, 1);
      const rtl = cfg.dir === 'rtl';
      const x0 = rtl ? w : 0, x1 = rtl ? w - frac * w : frac * w;
      if (Math.abs(x1 - x0) > 2) out.push(rc.line(x0, y, x1, y, pencil(23, { stroke: RED, strokeWidth: 2.4, roughness: 1.4 })));
      if (chs.length > 1) {
        // a pencil tick where each chapter starts
        chs.forEach((c, i) => {
          if (!c.start) return;
          const f = c.start / (n - 1), x = rtl ? w - f * w : f * w;
          out.push(rc.line(x, y - 7, x, y + 7, pencil(40 + i, { stroke: INK, strokeWidth: 1.3, roughness: 0.9 })));
        });
      } else {
        for (let i = 1; i < 10; i++) { const x = (w * i) / 10; out.push(rc.line(x, y - 4, x, y + 4, pencil(30 + i, { stroke: SOFT, strokeWidth: 1, roughness: 0.8 }))); }
      }
    }
    return out;
  }
  function drawScrub() {
    scrubDraw.redraw();
    const frac = n > 1 ? s / (n - 1) : 0;
    const pos = cfg.dir === 'rtl' ? 1 - frac : frac;
    knob.style.left = (pos * 100).toFixed(2) + '%';
    scrub.setAttribute('aria-valuenow', String(s + 1));
    scrub.setAttribute('aria-valuemax', String(n));
  }
  const scrubPage = (clientX) => {
    const r = track.getBoundingClientRect();
    let f = clamp((clientX - r.left) / r.width, 0, 1);
    if (cfg.dir === 'rtl') f = 1 - f;
    return Math.round(f * (n - 1));
  };
  let scrubbing = false;
  scrub.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    scrubbing = true;
    try { scrub.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    moveScrub(e);
  });
  scrub.addEventListener('pointermove', (e) => { if (scrubbing) moveScrub(e); });
  const endScrub = (e) => {
    if (!scrubbing) return;
    scrubbing = false;
    bubble.hidden = true;
    const p = scrubPage(e.clientX);
    if (ending) hideEnd();
    show(align(p), 0);
  };
  scrub.addEventListener('pointerup', endScrub);
  scrub.addEventListener('pointercancel', endScrub);
  function moveScrub(e) {
    const p = scrubPage(e.clientX);
    const r = track.getBoundingClientRect();
    const f = n > 1 ? p / (n - 1) : 0;
    const pos = cfg.dir === 'rtl' ? 1 - f : f;
    knob.style.left = (pos * 100).toFixed(2) + '%';
    bubble.style.left = (pos * r.width).toFixed(1) + 'px';
    const ci = chapterAt(chs, p);
    bubble.textContent = 'p. ' + (p + 1) + (ci >= 0 ? ' · ' + chapterLabel(chs[ci]).replace(/^Ch\./, 'ch.') : '');
    bubble.hidden = false;
  }
  scrub.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); keyTurn(e.key); }
  });

  // ---------------------------------------------------------------- input on the page
  const pts = new Map();
  let gesture = null, tapTimer = 0, lastTap = 0;
  const left = () => (cfg.dir === 'rtl' ? next() : prev());
  const right = () => (cfg.dir === 'rtl' ? prev() : next());

  stage.addEventListener('pointerdown', (e) => {
    try { stage.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), z: zoom.z };
    } else if (pts.size === 1) {
      gesture = { type: 'one', x0: e.clientX, y0: e.clientY, lx: e.clientX, ly: e.clientY, t0: performance.now(), moved: 0 };
    }
  });
  stage.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) { if (e.pointerType === 'mouse') poke(); return; }
    p.x = e.clientX; p.y = e.clientY;
    if (!gesture) return;
    if (gesture.type === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAt(gesture.z * d / gesture.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (gesture.type === 'one') {
      const dx = e.clientX - gesture.lx, dy = e.clientY - gesture.ly;
      gesture.lx = e.clientX; gesture.ly = e.clientY;
      gesture.moved = Math.max(gesture.moved, Math.hypot(e.clientX - gesture.x0, e.clientY - gesture.y0));
      if (zoom.z > 1.01) { zoom.x += dx; zoom.y += dy; applyZoom(); }
      else if (gesture.moved > 8) spread.style.transform = `translateX(${((e.clientX - gesture.x0) * 0.3).toFixed(1)}px)`;
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!gesture) return;
    if (gesture.type === 'pinch') { if (pts.size === 0) gesture = null; if (zoom.z < 1.05) resetZoom(); return; }
    const g = gesture; gesture = null;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0, dt = performance.now() - g.t0;
    if (zoom.z <= 1.01) spread.style.transform = '';
    if (g.moved < 10 && dt < 400) return tap(e.clientX, e.clientY, e.pointerType);
    if (zoom.z <= 1.01 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      // finger moving right turns forward in a right-to-left book
      if (dx > 0) (cfg.dir === 'rtl' ? next() : prev()); else (cfg.dir === 'rtl' ? prev() : next());
    }
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); gesture = null; spread.style.transform = ''; applyZoom(); });

  function tap(x, y, type) {
    if (ending) { hideEnd(); return; }
    const r = stage.getBoundingClientRect();
    const zone = (x - r.left) / r.width;
    const now = performance.now();
    if (zone > 0.3 && zone < 0.7 || zoom.z > 1.01) {
      if (now - lastTap < 280) {
        clearTimeout(tapTimer); lastTap = 0;
        if (zoom.z > 1.01) resetZoom(); else zoomAt(2.4, x, y);
        return;
      }
      lastTap = now;
      tapTimer = setTimeout(() => { if (zoom.z <= 1.01) toggleUi(); }, 280);
      return;
    }
    if (type === 'mouse') poke(); else hideUi();
    if (zone <= 0.3) left(); else right();
  }

  let wheelAcc = 0, wheelLock = 0;
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { zoomAt(zoom.z * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY); return; }
    if (zoom.z > 1.01) { zoom.x -= e.deltaX; zoom.y -= e.deltaY; applyZoom(); return; }
    const now = performance.now();
    if (now < wheelLock) return;
    const horiz = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    wheelAcc += horiz ? e.deltaX : e.deltaY;
    if (Math.abs(wheelAcc) > 90) {
      const fwd = horiz ? (cfg.dir === 'rtl' ? wheelAcc < 0 : wheelAcc > 0) : wheelAcc > 0;
      wheelAcc = 0; wheelLock = now + 380;
      fwd ? next() : prev();
    }
  }, { passive: false });

  function keyTurn(k) { if (k === 'ArrowLeft') left(); else right(); }
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea')) return;
    const k = e.key;
    if ((k === ' ' || k === 'Enter') && e.target.closest?.('button, a')) return;
    if (!toc.hidden) {
      if (k === 'Escape' || k === 'c' || k === 'C') { closeContents(true); e.preventDefault(); }
      else if (k === 'ArrowDown' || k === 'ArrowUp') { moveTocFocus(k === 'ArrowDown' ? 1 : -1); e.preventDefault(); }
      return;
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight') { if (zoom.z > 1.01) { zoom.x += k === 'ArrowLeft' ? 80 : -80; applyZoom(); } else keyTurn(k); }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { if (zoom.z > 1.01) { zoom.y += k === 'ArrowUp' ? 80 : -80; applyZoom(); } else return; }
    else if (k === ' ' || k === 'PageDown') (e.shiftKey ? prev() : next());
    else if (k === 'PageUp') prev();
    else if (k === 'Home') show(0, -1);
    else if (k === 'End') show(align(n - 1), 1);
    else if (k === 'd' || k === 'D') bMode.click();
    else if (k === 's' || k === 'S') { if (double) bShift.click(); }
    else if (k === 'f' || k === 'F') toggleFull();
    else if (k === 'c' || k === 'C') { if (chs.length) openContents(true); }
    else if (k === ']') nextChapter();
    else if (k === '[') prevChapter();
    else if (k === '+' || k === '=') zoomAt(zoom.z * 1.4, innerWidth / 2, innerHeight / 2);
    else if (k === '-' || k === '_') zoomAt(zoom.z / 1.4, innerWidth / 2, innerHeight / 2);
    else if (k === '0') resetZoom();
    else if (k === 'Escape') { if (zoom.z > 1.01) resetZoom(); else if (ending) hideEnd(); else exit(); }
    else return;
    e.preventDefault();
  };
  addEventListener('keydown', onKey);

  // ---------------------------------------------------------------- chrome visibility
  let uiTimer = 0;
  function showUi() { view.classList.add('ui'); }
  function hideUi() { if (!bar.matches(':hover') && !scrub.matches(':hover') && !ending && toc.hidden) view.classList.remove('ui'); }
  function poke() { showUi(); clearTimeout(uiTimer); uiTimer = setTimeout(hideUi, 2400); }
  function toggleUi() { if (view.classList.contains('ui')) hideUi(); else showUi(); }
  view.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !pts.size) poke(); });

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  }
  const onFull = () => setLabel(bFull, document.fullscreenElement ? 'exit full screen' : 'full screen');
  document.addEventListener('fullscreenchange', onFull);

  const onResize = () => relayoutMode(false);
  addEventListener('resize', onResize);

  // ---------------------------------------------------------------- start
  (async () => {
    if (!vol) { showError(new Error("That volume isn't in your folders."), () => onExit()); return; }
    double = decideDouble();
    setLabel(bMode, double ? '2 pages' : '1 page');
    bShift.hidden = !double;
    applyDir();
    poke();
    loading.querySelector('.lt').textContent = 'opening ' + volLabel(vol);
    loading.hidden = false;
    try {
      idx = await getIndex(vol);
      n = idx.pages.length;
      chs = chaptersOf(idx);
      volumeChapters(lib, vol, idx).then((c) => { if (closed) return; chs = c; showChapter(); drawScrub(); }).catch(() => {});
      pages.touch(vol.id);
      const saved = progress.get(vol.id);
      const want = startPage != null ? startPage : saved ? saved.p : 0;
      // a chapter link opens exactly on the chapter's first page; anything else keeps the book's pairs
      await show(exact ? clamp(want, 0, n - 1) : align(clamp(want, 0, n - 1)), 0);
    } catch (e) {
      loading.hidden = true;
      showError(e, () => location.reload());
    }
  })();

  return {
    close() {
      closed = true;
      token++;
      removeEventListener('keydown', onKey);
      removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFull);
      clearTimeout(uiTimer); clearTimeout(loadingTimer); clearTimeout(tapTimer);
      document.body.classList.remove('reading');
    },
    debug: () => ({ vol: vol?.name, s, group: group.slice(), n, double, zoom: { ...zoom }, ending, dir: cfg.dir, offset: cfg.offset, chapter: chs[chapterAt(chs, s)] || null, chapters: chs.length, toc: !toc.hidden }),
  };
}
