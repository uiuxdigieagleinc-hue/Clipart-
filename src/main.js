const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);
const q = $('#q'), list = $('#list'), empty = $('#empty'), tabs = $('#tabs');
const isMac = navigator.userAgent.includes('Mac');
const MOD = isMac ? '⌘' : 'Ctrl';

const ICON = {
  text: '<path d="M5 7h14M5 12h14M5 17h9"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  files: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 15.5-5-5-9 9"/>',
  pin: '<path d="M9 4h6l-1 5 3.5 3.5h-11L10 9z"/><path d="M12 12.5V20"/>',
  trash: '<path d="M5 7h14M10 11v5M14 11v5M7 7l1 12h8l1-12M9.5 7V4.5h5V7"/>',
  system: '<rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24">${ICON[n]}</svg>`;

const FILTERS = [['all', 'All'], ['pinned', 'Pinned'], ['text', 'Text'], ['link', 'Links'], ['image', 'Images'], ['files', 'Files'], ['color', 'Colours']];
let filter = 'all', items = [], sel = 0, done = false, loading = false, gen = 0, visible = false;

/* ---------- tabs ---------- */
tabs.innerHTML = FILTERS.map(([f, l]) => `<button role="tab" data-f="${f}" tabindex="-1">${l}</button>`).join('');
const paintTabs = () => tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b.dataset.f === filter));
const setFilter = (f) => { filter = f; paintTabs(); load(); q.focus(); };
tabs.addEventListener('mousedown', (e) => { e.preventDefault(); const b = e.target.closest('button'); if (b) setFilter(b.dataset.f); });
paintTabs();

/* ---------- list ---------- */
function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 45) return 'now';
  if (s < 3600) return Math.round(s / 60) + 'm';
  if (s < 86400) return Math.round(s / 3600) + 'h';
  if (s < 604800) return Math.round(s / 86400) + 'd';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const fileName = (p) => { const n = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop(); try { return decodeURIComponent(n); } catch { return n; } };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function row(it, i) {
  const li = el('li', 'item k-' + it.kind + (it.pinned ? ' pinned' : ''));
  li.setAttribute('role', 'option');
  const lead = el('div', 'lead'), body = el('div', 'body'), main = el('div', 'main'), meta = el('div', 'meta');
  let m = {}; try { m = JSON.parse(it.meta); } catch {}
  const t = it.text.trim();
  let label = 'Text', extra = '';

  if (it.kind === 'image') {
    lead.innerHTML = svg('image');
    const img = el('img', 'preview'); img.decoding = 'async'; img.alt = ''; if (it.thumb) img.src = it.thumb;
    main.append(img); label = 'Image'; extra = m.w ? `${m.w} × ${m.h}` : '';
  } else if (it.kind === 'color') {
    if (CSS.supports('color', t)) lead.style.background = t;
    main.textContent = t; main.classList.add('mono'); label = 'Colour';
  } else if (it.kind === 'link') {
    lead.innerHTML = svg('link'); main.textContent = t; label = 'Link';
    try { extra = new URL(t).hostname.replace(/^www\./, ''); } catch {}
  } else if (it.kind === 'files') {
    const f = it.text.split('\n').filter(Boolean);
    lead.innerHTML = svg('files');
    main.textContent = f.length > 1 ? `${fileName(f[0])}  +${f.length - 1} more` : fileName(f[0] || '');
    label = f.length > 1 ? `${f.length} files` : 'File';
  } else {
    lead.innerHTML = svg('text');
    const code = it.text.includes('\n') && /[{};<>=]|^\s{2,}\S/m.test(it.text);
    main.textContent = code ? it.text.trim() : t.replace(/\s+/g, ' ');
    if (code) main.classList.add('mono');
    extra = it.text.length > 80 ? `${it.text.length.toLocaleString()} chars` : '';
  }

  meta.append(el('span', '', label), el('span', '', '·'), el('span', '', ago(it.used)));
  if (extra) meta.append(el('span', '', '·'), el('span', '', extra));
  body.append(main, meta);

  const side = el('div', 'side');
  side.append(el('span', 'num', i < 9 ? String(i + 1) : ''));
  const pinB = el('button', 'pin'); pinB.innerHTML = svg('pin'); pinB.dataset.a = 'pin'; pinB.title = `Pin (${MOD} P)`;
  const delB = el('button', 'del'); delB.innerHTML = svg('trash'); delB.dataset.a = 'del'; delB.title = 'Remove (Del)';
  side.append(pinB, delB);

  li.append(lead, body, side);
  return li;
}

function reindex() {
  [...list.children].forEach((li, j) => { li.querySelector('.num').textContent = j < 9 ? String(j + 1) : ''; });
}

function mark(scroll = true) {
  const prev = list.querySelector('.sel'); if (prev) { prev.classList.remove('sel'); prev.removeAttribute('aria-selected'); }
  const cur = list.children[sel];
  if (cur) { cur.classList.add('sel'); cur.setAttribute('aria-selected', 'true'); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
}

async function load(reset = true) {
  if (reset) { gen++; done = false; } else if (loading || done) return;
  const g = gen; loading = true;
  const off = reset ? 0 : items.length;
  const res = await invoke('list', { filter, query: q.value.trim(), offset: off }).catch(() => []);
  loading = false;
  if (g !== gen) return;
  if (res.length < 60) done = true;
  if (reset) { items = res; sel = 0; list.textContent = ''; list.scrollTop = 0; } else items = items.concat(res);
  const frag = document.createDocumentFragment();
  res.forEach((it, k) => frag.append(row(it, off + k)));
  list.append(frag);
  list.hidden = !items.length; empty.hidden = !!items.length;
  empty.querySelector('strong').textContent = q.value.trim() ? 'No matches' : 'Nothing here yet';
  if (reset) mark();
}

/* ---------- actions ---------- */
const act = (i, auto = true) => { const it = items[i]; if (it) invoke('paste', { id: it.id, auto }).catch(() => {}); };
async function pin(i) {
  const it = items[i]; if (!it) return;
  it.pinned = await invoke('pin', { id: it.id });
  list.children[i].classList.toggle('pinned', it.pinned);
  if (filter === 'pinned' && !it.pinned) drop(i);
}
async function del(i) { const it = items[i]; if (!it) return; await invoke('remove', { id: it.id }); drop(i); }
function drop(i) {
  items.splice(i, 1); list.children[i].remove(); reindex();
  sel = Math.max(0, Math.min(sel, items.length - 1)); mark();
  list.hidden = !items.length; empty.hidden = !!items.length;
}
function move(d) {
  if (!items.length) return;
  sel = Math.max(0, Math.min(items.length - 1, sel + d)); mark();
  if (sel > items.length - 10) load(false);
}

list.addEventListener('click', (e) => {
  const li = e.target.closest('li'); if (!li) return;
  const i = [...list.children].indexOf(li);
  const a = e.target.closest('button')?.dataset.a;
  if (a === 'pin') pin(i); else if (a === 'del') del(i); else act(i);
});
list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in search
let lastXY = '';
list.addEventListener('mousemove', (e) => {
  const xy = e.clientX + ',' + e.clientY; if (xy === lastXY) return; lastXY = xy;
  const li = e.target.closest('li'); if (!li) return;
  const i = [...list.children].indexOf(li); if (i !== sel) { sel = i; mark(false); }
});
list.addEventListener('scroll', () => { if (list.scrollTop + list.clientHeight > list.scrollHeight - 300) load(false); }, { passive: true });

let typing;
q.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(load, 70); });

document.addEventListener('keydown', (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey, k = e.key;
  if (k === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (k === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (k === 'PageDown') { e.preventDefault(); move(8); }
  else if (k === 'PageUp') { e.preventDefault(); move(-8); }
  else if (k === 'Enter') { e.preventDefault(); act(sel, !e.shiftKey); }
  else if (k === 'Escape') { e.preventDefault(); if (q.value) { q.value = ''; load(); } else invoke('close'); }
  else if (k === 'Tab') {
    e.preventDefault();
    const i = FILTERS.findIndex(([f]) => f === filter);
    setFilter(FILTERS[(i + (e.shiftKey ? -1 : 1) + FILTERS.length) % FILTERS.length][0]);
  }
  else if (mod && /^[1-9]$/.test(k)) { e.preventDefault(); act(+k - 1); }
  else if (mod && k.toLowerCase() === 'p') { e.preventDefault(); pin(sel); }
  else if (k === 'Delete' || (isMac && mod && k === 'Backspace')) {
    if (k === 'Delete' && q.value && q.selectionStart < q.value.length) return;
    e.preventDefault(); del(sel);
  }
});
document.addEventListener('contextmenu', (e) => { if (e.target !== q) e.preventDefault(); });

/* ---------- footer ---------- */
$('#hints').innerHTML = `<span><b>↵</b>paste</span><span><b>⇧↵</b>copy</span><span><b>${MOD} P</b>pin</span><span><b>Tab</b>filter</span>`;

const THEMES = ['system', 'light', 'dark'];
let theme = localStorage.getItem('theme') || 'system';
const themeBtn = $('#theme');
function applyTheme() {
  if (theme === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
  themeBtn.innerHTML = svg(theme); themeBtn.title = `Theme: ${theme}`;
}
themeBtn.addEventListener('click', () => { theme = THEMES[(THEMES.indexOf(theme) + 1) % 3]; localStorage.setItem('theme', theme); applyTheme(); q.focus(); });
applyTheme();

const clearBtn = $('#clear'); let armed;
const resetClear = () => { clearBtn.innerHTML = svg('trash'); clearBtn.classList.remove('warn'); armed = null; };
clearBtn.addEventListener('click', async () => {
  if (!armed) { clearBtn.textContent = 'Clear all?'; clearBtn.classList.add('warn'); armed = setTimeout(resetClear, 2500); return; }
  clearTimeout(armed); resetClear(); await invoke('clear'); load(); q.focus();
});
resetClear();

/* ---------- shortcut notice ---------- */
function setHotkey(h) {
  $('#hk').textContent = h.label;
  $('#notice').hidden = !h.pending;
  $('#noticeText').textContent = `Win+V turns on after Explorer restarts. Use ${h.label} until then.`;
}
$('#noticeBtn').addEventListener('click', (e) => { e.target.textContent = 'Restarting…'; invoke('restart_explorer'); });
invoke('hotkey').then(setHotkey);
listen('hotkey', (e) => { setHotkey(e.payload); $('#noticeBtn').textContent = 'Restart Explorer'; });

/* ---------- lifecycle ---------- */
listen('shown', () => {
  visible = true; q.value = '';
  if (filter !== 'all') { filter = 'all'; paintTabs(); }
  load(); q.focus();
});
window.addEventListener('blur', () => { visible = false; });
listen('changed', () => { if (visible && !q.value && sel === 0) load(); });
load();
