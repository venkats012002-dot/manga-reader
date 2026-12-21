// The shelf: every volume taped into the sketchbook, with where you left off.
import { el, rng, hashSeed, volLabel } from './util.js';
import { sketch, box, underline, scribble, hatchBar, tick, doodle, RED, SOFT } from './sketch.js';
import { progress } from './store.js';
import { allVolumes, cleanFolderName, getCover, folderList, saveFolders, loadLibrary } from './library.js';
import { drive, AuthError } from './drive.js';
import { volumeChapters, chapterRange, chapterAt, findChapter } from './chapters.js';

let io = null;

export function renderShelf(root, lib, { onSignOut, onRefresh, refreshing, error } = {}) {
  io?.disconnect();
  io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); e.target._load?.(); }
  }, { rootMargin: '700px 0px' });

  const vols = allVolumes(lib);
  const prog = progress.all();
  const lastId = progress.last();
  const last = vols.find((v) => v.id === lastId);
  const readCount = vols.filter((v) => prog[v.id]?.done).length;

  const page = el('main.shelf');
  // title
  const h1 = el('h1', { text: 'One Piece' });
  const head = el('header.top', {}, [
    el('div.title', {}, [h1, el('p.sub', { text: vols.length ? `${vols.length} volumes${readCount ? ` · ${readCount} read` : ''}` : 'your reading sketchbook' })]),
    el('nav.tools', {}, [
      vols.length ? jumpForm(lib) : null,
      btn(refreshing ? 'checking…' : 'refresh', onRefresh, 'refresh-btn', refreshing),
      el('button.link', { text: 'sign out', onclick: onSignOut }),
    ]),
  ]);
  sketch(h1, (rc, w, h, s) => scribble(rc, 2, Math.min(w, 300), h - 4, s), { key: 'title', layer: 'over', margin: 12 });
  page.append(head);

  if (error) page.append(note(error));

  // continue reading
  if (last) {
    const p = prog[last.id];
    const card = el('section.continue');
    const photo = coverPhoto(last, true);
    const go = btn(p && p.p > 0 ? 'keep reading' : 'start reading', () => { location.hash = `#/v/${last.id}`; }, 'go');
    const chLine = el('p.cont-ch', { hidden: true });
    const txt = el('div.cont-text', {}, [
      el('h2', { text: 'Pick up where you left off' }),
      chLine,
      el('p.where', { text: p ? `${volLabel(last)}, page ${p.p + 1} of ${p.n}` : volLabel(last) }),
      el('div.cont-go', {}, [go]),
    ]);
    volumeChapters(lib, last).then((chs) => {
      const c = chs[chapterAt(chs, p ? p.p : 0)];
      if (!c) return;
      chLine.replaceChildren(el('b', { text: c.num != null ? `Ch. ${c.num}` : '' }), ' ', c.title || '');
      chLine.hidden = false;
    }).catch(() => {});
    const arrow = el('span.cont-arrow');
    sketch(arrow, (rc, w, h, s) => doodle(rc, 'arrow', 0, 0, w / 60, s, { stroke: RED, strokeWidth: 1.6 }), { key: 'arrow', margin: 4 });
    card.append(photo, txt, arrow);
    sketch(card, (rc, w, h, s) => box(rc, w, h, s, { roughness: 1.6, stroke: SOFT }), { key: 'continue-card' });
    page.append(card);
  }

  // parts
  lib.forEach((f, fi) => {
    if (!f.vols.length) return;
    const nums = f.vols.map((v) => v.num).filter(Number.isFinite);
    const range = nums.length ? `Vol ${Math.min(...nums)}–${Math.max(...nums)}` : `${f.vols.length} volumes`;
    const h2 = el('h2', {}, [cleanFolderName(f.name)]);
    sketch(h2, (rc, w, h, s) => underline(rc, 0, w, h - 2, s, { strokeWidth: 1.1 }), { key: 'part' + fi, layer: 'over', margin: 8 });
    const grid = el('div.grid');
    for (const v of f.vols) grid.append(volCard(lib, v, prog[v.id]));
    const sec = el('section.part', {}, [
      el('div.part-head', {}, [h2, el('span.range', { text: range })]),
      grid,
    ]);
    page.append(sec);
  });

  const noFolders = !folderList().length;
  if (noFolders) page.append(welcome(onRefresh));
  else if (!vols.length && !error) page.append(el('p.empty', { text: refreshing ? 'Opening your folders…' : 'No volumes found in these folders yet.' }));

  if (!noFolders) page.append(folderForm(onRefresh));
  page.append(margins(vols.length));

  root.replaceChildren(page);
  return page;
}

function btn(label, onclick, cls = '', disabled = false) {
  const b = el('button.sk-btn' + (cls ? '.' + cls : ''), { onclick, disabled }, [label]);
  sketch(b, (rc, w, h, s) => box(rc, w, h, s, { roughness: 1.15 }), { key: 'btn-' + label, boil: true, margin: 6 });
  return b;
}

function note(text) {
  const n = el('div.note', { role: 'status' }, [text]);
  sketch(n, (rc, w, h, s) => box(rc, w, h, s, { stroke: RED, roughness: 1.4 }), { key: 'note' });
  return n;
}

function coverPhoto(v, big = false, onLoaded = null) {
  const r = rng(hashSeed(v.id));
  const photo = el('div.photo' + (big ? '.big' : ''), { style: { '--r': ((r() - 0.5) * 5.2).toFixed(2) + 'deg', '--t1': ((r() - 0.5) * 14 - 38).toFixed(1) + 'deg', '--t2': ((r() - 0.5) * 14 + 38).toFixed(1) + 'deg' } });
  const ph = el('div.ph', {}, [el('span', { text: Number.isFinite(v.num) ? String(v.num) : '?' })]);
  sketch(ph, (rc, w, h, s) => rc.rectangle(2, 2, w - 4, h - 4, { stroke: 'rgba(42,40,37,.35)', strokeWidth: 1, roughness: 1.4, fill: 'rgba(42,40,37,.16)', fillStyle: 'hachure', hachureGap: 7, fillWeight: 0.8, seed: s }), { key: 'ph' + v.id, margin: 4 });
  photo.append(ph, el('span.tape.t1'), el('span.tape.t2'));
  sketch(photo, (rc, w, h, s) => box(rc, w, h, s, { roughness: 1.4 }), { key: 'photo' + v.id, layer: 'over', margin: 7 });
  photo._load = () => getCover(v).then((url) => {
    const img = el('img', { alt: '', src: url, draggable: 'false' });
    img.onload = () => { photo.classList.add('has-img'); };
    photo.prepend(img);
    onLoaded?.();
  }).catch(() => photo.classList.add('no-img'));
  io.observe(photo);
  return photo;
}

function volCard(lib, v, p) {
  const a = el('a.vol', { href: `#/v/${v.id}`, 'aria-label': volLabel(v) + (p ? `, page ${p.p + 1} of ${p.n}` : '') });
  const meta = el('div.meta', {}, [el('span.num', { text: volLabel(v) })]);
  const chs = el('div.chs');
  const setRange = (r) => { if (r && r[2] === v.size) chs.textContent = r[0] === r[1] ? `ch. ${r[0]}` : `ch. ${r[0]}–${r[1]}`; };
  setRange(chapterRange(v));
  // once the cover is in, its table of contents is too, so the chapter numbers can follow
  const photo = coverPhoto(v, false, () => { if (!chs.textContent) volumeChapters(lib, v).then(() => setRange(chapterRange(v))).catch(() => {}); });
  a.append(photo, meta, chs);
  if (p) {
    if (p.done) {
      const t = el('span.done', { text: 'read' });
      sketch(t, (rc, w, h, s) => tick(rc, -18, 1, 13, s), { key: 'tick' + v.id, layer: 'over', margin: 20 });
      meta.append(t);
    } else {
      meta.append(el('span.at', { text: `p. ${p.p + 1}/${p.n}` }));
      const bar = el('div.bar');
      sketch(bar, (rc, w, h, s) => hatchBar(rc, w, h, (p.p + 1) / p.n, s), { key: 'bar' + v.id, margin: 3 });
      a.append(bar);
    }
  }
  return a;
}

// "go to chapter 1044": finds the volume it's in and opens it at that chapter's first page.
function jumpForm(lib) {
  const input = el('input', { type: 'text', inputmode: 'numeric', placeholder: 'no.', 'aria-label': 'Jump to chapter number', autocomplete: 'off', enterkeyhint: 'go', spellcheck: 'false' });
  const field = el('div.field.jump-field', {}, [input]);
  sketch(field, (rc, w, h, s) => underline(rc, 0, w, h - 3, s), { key: 'jump-field', layer: 'over', margin: 6 });
  const msg = el('p.jump-msg', { role: 'status' });
  let busy = false;
  const form = el('form.jump', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (busy) return;
      const n = parseFloat(input.value.replace(/[^\d.]/g, ''));
      if (!Number.isFinite(n) || n <= 0) { msg.textContent = 'Type a chapter number, like 1044.'; return; }
      busy = true;
      msg.textContent = 'Looking…';
      try {
        const hit = await findChapter(lib, n, (d, t) => { msg.textContent = `Looking through your volumes… ${d} of ${t}`; });
        if (hit) { msg.textContent = ''; location.hash = `#/v/${hit.vol.id}/${hit.chapter.start + 1}/c`; }
        else msg.textContent = `Chapter ${n} isn't in your folders.`;
      } catch (err) { msg.textContent = err.message; }
      busy = false;
    },
  }, [el('label.jump-label', { text: 'jump to chapter', for: 'jump-in' }), field, btn('go', null, 'small')]);
  input.id = 'jump-in';
  return el('div.jump-wrap', {}, [form, msg]);
}

// Paste one or more Drive folder links (or IDs); each is checked for volumes, then saved on this device.
function folderAdder(onRefresh, { label = 'add folder', multi = false } = {}) {
  const list = folderList();
  const attrs = { placeholder: multi ? 'Paste your Google Drive folder links' : 'Paste a Google Drive folder link', 'aria-label': 'Google Drive folder links', spellcheck: 'false', autocomplete: 'off' };
  const input = multi ? el('textarea', { ...attrs, rows: '3' }) : el('input', { type: 'text', ...attrs });
  const msg = el('p.msg', { role: 'status' });
  const add = btn(label, async () => {
    const ids = [...new Set(input.value.split(/[\s,]+/).map((t) => {
      const m = t.match(/folders\/([\w-]{10,})/) || t.match(/[?&]id=([\w-]{10,})/) || t.match(/^([\w-]{10,})$/);
      return m && m[1];
    }).filter(Boolean))];
    if (!ids.length) { msg.textContent = "That doesn't look like a Drive folder link."; return; }
    const fresh = ids.filter((id) => !list.some((f) => f.id === id));
    if (!fresh.length) { msg.textContent = ids.length > 1 ? 'Those folders are already here.' : 'That folder is already here.'; return; }
    msg.textContent = fresh.length > 1 ? `Checking ${fresh.length} folders…` : 'Checking the folder…';
    const good = [], bad = [];
    for (const id of fresh) {
      try {
        const files = await drive.list(id);
        (files.some((f) => /\.cbz$/i.test(f.name)) ? good : bad).push(id);
      } catch (e) { if (e instanceof AuthError) { msg.textContent = 'Your sign-in ran out. Refresh the page and sign in again.'; return; } bad.push(id); }
    }
    if (good.length) { saveFolders([...list, ...good.map((id) => ({ id }))]); input.value = ''; }
    msg.textContent = bad.length ? `${bad.length === fresh.length ? 'No' : bad.length + ' of those had no'} volumes (.cbz files) I could open.` : '';
    if (good.length) onRefresh?.();
  }, 'add');
  const field = el('div.field' + (multi ? '.multi' : ''), {}, [input]);
  sketch(field, (rc, w, h, s) => (multi ? box(rc, w, h, s, { roughness: 1.2, stroke: SOFT }) : underline(rc, 0, w, h - 3, s)), { key: 'field' + (multi ? 'm' : ''), layer: 'over', margin: 6 });
  return { row: el('div.add-row', {}, [field, add]), msg };
}

// First visit on a device: no folders yet.
function welcome(onRefresh) {
  const { row, msg } = folderAdder(onRefresh, { label: 'add folders', multi: true });
  const h2 = el('h2', { text: 'Add your folders' });
  const card = el('section.welcome', {}, [
    h2,
    el('p', { text: 'Paste the links of the Google Drive folders your volumes are in. You can paste them all at once. They stay on this device.' }),
    row, msg,
  ]);
  sketch(card, (rc, w, h, s) => box(rc, w, h, s, { roughness: 1.6, stroke: SOFT }), { key: 'welcome' });
  const boat = el('span.welcome-boat');
  sketch(boat, (rc, w, h, s) => doodle(rc, 'boat', 0, 0, w / 60, s), { key: 'welcome-boat', margin: 6 });
  card.append(boat);
  return card;
}

function folderForm(onRefresh) {
  const wrap = el('footer.folders');
  const list = folderList();
  const { row, msg } = folderAdder(onRefresh);
  const details = el('details', {}, [
    el('summary', { text: 'Folders' }),
    el('ul', {}, list.map((f, i) => el('li', {}, [
      el('code', { text: f.id.slice(0, 10) + '…' }),
      el('button.link', {
        text: 'remove',
        onclick: () => { if (list.length > 1) { saveFolders(list.filter((_, j) => j !== i)); onRefresh?.(); } else msg.textContent = 'Keep at least one folder.'; },
      }),
    ]))),
    row,
    msg,
  ]);
  wrap.append(details);
  return wrap;
}

// A few pencil doodles in the margins (wide screens only).
function margins(n) {
  const layer = el('div.margins', { 'aria-hidden': 'true' });
  const names = ['boat', 'waves', 'gull', 'compass', 'fish', 'star', 'spiral', 'sun', 'waves', 'gull'];
  const r = rng(7);
  const count = Math.min(names.length, 3 + Math.floor(n / 14));
  for (let i = 0; i < count; i++) {
    const d = el('span.doodle', { style: { top: (6 + (i / count) * 88 + r() * 4).toFixed(1) + '%', [i % 2 ? 'right' : 'left']: (1.2 + r() * 2.2).toFixed(1) + 'vw', '--s': (0.8 + r() * 0.6).toFixed(2) } });
    const name = names[i];
    sketch(d, (rc, w, h, s) => doodle(rc, name, 0, 0, w / 60, s, name === 'star' ? { stroke: RED } : {}), { key: 'doodle' + i, margin: 6 });
    layer.append(d);
  }
  return layer;
}

export { loadLibrary };
