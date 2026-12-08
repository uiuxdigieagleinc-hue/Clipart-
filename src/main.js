const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);
const q = $('#q'), list = $('#list'), empty = $('#empty'), tabs = $('#tabs'), menu = $('#menu');
const isMac = navigator.userAgent.includes('Mac');
const MOD = isMac ? '⌘' : 'Ctrl';

/* ---------- icons ---------- */
const ICON = {
  text: '<path d="M5 7h14M5 12h14M5 17h9"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  files: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 15.5-5-5-9 9"/>',
  pin: '<path d="M9 4h6l-1 5 3.5 3.5h-11L10 9z"/><path d="M12 12.5V20"/>',
  trash: '<path d="M5 7h14M10 11v5M14 11v5M7 7l1 12h8l1-12M9.5 7V4.5h5V7"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2H6.5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  paste: '<path d="M19 5v7a3 3 0 0 1-3 3H6"/><path d="m10 11-4 4 4 4"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  clip: '<rect x="6" y="4.5" width="12" height="16" rx="2.5"/><path d="M9.5 4.5V3.5h5v1M9.5 10h5M9.5 14h3"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24">${ICON[n]}</svg>`;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/* ---------- look & personal preferences (kept on this computer) ---------- */
const ACCENTS = { iris: '#5E5CE6', blue: '#2F7CF6', teal: '#0E9F9A', green: '#2FA56A', rose: '#E5484D', graphite: '' };
const pref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const prefs = {
  theme: pref('p.theme', 'system'), accent: pref('p.accent', 'iris'), compact: pref('p.compact', false),
  enterPastes: pref('p.enterPastes', true), closeAfterCopy: pref('p.closeAfterCopy', false),
};
const setPref = (k, v) => { prefs[k] = v; localStorage.setItem('p.' + k, JSON.stringify(v)); applyLook(); };
function applyLook() {
  const r = document.documentElement;
  if (prefs.theme === 'system') delete r.dataset.theme; else r.dataset.theme = prefs.theme;
  r.style.setProperty('--accent', ACCENTS[prefs.accent] || 'var(--ink)');
  document.body.classList.toggle('compact', prefs.compact);
  paintHints();
}

/* ---------- views ---------- */
let current = 'home';
function view(name) {
  current = name; closeMenu();
  for (const v of ['home', 'settings', 'welcome']) $('#' + v).hidden = v !== name;
  if (name === 'home') q.focus();
}

/* ---------- tabs ---------- */
const FILTERS = [['all', 'All'], ['pinned', 'Pinned'], ['text', 'Text'], ['link', 'Links'], ['image', 'Images'], ['files', 'Files'], ['color', 'Colours']];
let filter = 'all', items = [], sel = 0, done = false, loading = false, gen = 0, visible = true;
tabs.innerHTML = FILTERS.map(([f, l]) => `<button role="tab" data-f="${f}" tabindex="-1">${l}</button>`).join('');
const paintTabs = () => tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b.dataset.f === filter));
const setFilter = (f) => { filter = f; paintTabs(); load(); q.focus(); };
tabs.addEventListener('mousedown', (e) => { e.preventDefault(); const b = e.target.closest('button'); if (b) setFilter(b.dataset.f); });
paintTabs();

/* ---------- rows ---------- */
function ago(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 45) return 'Just now';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  if (s < 604800) return Math.round(s / 86400) + 'd ago';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const fileName = (p) => { const n = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop(); try { return decodeURIComponent(n); } catch { return n; } };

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

  if (it.pinned) meta.append(el('span', 'pin-tag', 'Pinned'), el('span', '', '·'));
  meta.append(el('span', '', label), el('span', '', '·'), el('span', '', ago(it.used)));
  if (extra) meta.append(el('span', '', '·'), el('span', '', extra));
  body.append(main, meta);

  const side = el('div', 'side');
  side.append(el('span', 'num', i < 9 ? String(i + 1) : ''));
  const acts = el('div', 'acts');
  for (const [a, ic, tip] of [['copy', 'copy', `Copy (${MOD} C)`], ['pin', 'pin', `Pin (${MOD} P)`], ['del', 'trash', 'Remove (Del)']]) {
    const b = el('button', a); b.innerHTML = svg(ic); b.dataset.a = a; b.title = tip; acts.append(b);
  }
  side.append(acts);
  li.append(lead, body, side);
  return li;
}

const reindex = () => [...list.children].forEach((li, j) => { li.querySelector('.num').textContent = j < 9 ? String(j + 1) : ''; });
function mark(scroll = true) {
  list.querySelector('.sel')?.classList.remove('sel');
  const cur = list.children[sel];
  if (cur) { cur.classList.add('sel'); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
}
function showEmpty() {
  list.hidden = !items.length; empty.hidden = !!items.length;
  empty.querySelector('.empty-ic').innerHTML = svg('clip');
  empty.querySelector('strong').textContent = q.value.trim() ? 'No matches' : filter === 'pinned' ? 'No pinned items' : 'Nothing here yet';
  empty.querySelector('p').textContent = q.value.trim() ? 'Try a different word.' : filter === 'pinned' ? `Select an item and press ${MOD} P.` : 'Copy anything. It lands here.';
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
  showEmpty();
  if (reset) mark();
}

/* ---------- actions ---------- */
let toastT;
function toast(text, icon = 'check') {
  const t = $('#toast'); t.innerHTML = svg(icon); t.append(el('span', '', text)); t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 1300);
}
// mode: 'paste' = paste into the app, 'copy' = copy only
async function act(i, mode) {
  const it = items[i]; if (!it) return;
  const close = mode === 'paste' || prefs.closeAfterCopy;
  await invoke('paste', { id: it.id, auto: mode === 'paste', close }).catch(() => {});
  if (!close) {
    const li = list.children[i]; li?.classList.add('copied');
    const b = li?.querySelector('.copy'); if (b) b.innerHTML = svg('check');
    setTimeout(() => { li?.classList.remove('copied'); if (b) b.innerHTML = svg('copy'); }, 1200);
    toast('Copied');
  }
}
async function pin(i) {
  const it = items[i]; if (!it) return;
  it.pinned = await invoke('pin', { id: it.id });
  if (filter === 'pinned' && !it.pinned) return drop(i);
  list.children[i].replaceWith(row(it, i)); mark(false);
  toast(it.pinned ? 'Pinned' : 'Unpinned', 'pin');
}
async function del(i) { const it = items[i]; if (!it) return; await invoke('remove', { id: it.id }); drop(i); }
function drop(i) {
  items.splice(i, 1); list.children[i].remove(); reindex();
  sel = Math.max(0, Math.min(sel, items.length - 1)); mark(); showEmpty();
}
const openItem = (i) => { const it = items[i]; if (it) invoke('open_item', { id: it.id }).catch(() => {}); };
function move(d) {
  if (!items.length) return;
  sel = Math.max(0, Math.min(items.length - 1, sel + d)); mark();
  if (sel > items.length - 10) load(false);
}
function run(a, i) {
  closeMenu();
  if (a === 'paste') act(i, 'paste'); else if (a === 'copy') act(i, 'copy');
  else if (a === 'pin') pin(i); else if (a === 'del') del(i); else if (a === 'open') openItem(i);
}

/* ---------- right-click menu ---------- */
function openMenu(i, x, y) {
  const it = items[i]; if (!it) return;
  sel = i; mark(false);
  const o = [['paste', 'Paste', 'paste', '↵'], ['copy', 'Copy', 'copy', MOD + ' C'], ['pin', it.pinned ? 'Unpin' : 'Pin', 'pin', MOD + ' P']];
  if (it.kind === 'link') o.push(['open', 'Open in browser', 'external', '']);
  if (it.kind === 'files') o.push(['open', isMac ? 'Show in Finder' : 'Show in folder', 'folder', '']);
  o.push(['-'], ['del', 'Remove', 'trash', 'Del']);
  menu.innerHTML = o.map((r) => r[0] === '-' ? '<hr>' : `<button data-m="${r[0]}" class="${r[0] === 'del' ? 'danger' : ''}">${svg(r[2])}<span>${r[1]}</span><kbd>${r[3]}</kbd></button>`).join('');
  menu.dataset.i = i; menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(6, Math.min(x, innerWidth - w - 6)) + 'px';
  menu.style.top = Math.max(6, Math.min(y, innerHeight - h - 6)) + 'px';
}
const closeMenu = () => { menu.hidden = true; };
menu.addEventListener('mousedown', (e) => e.preventDefault());
menu.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) run(b.dataset.m, +menu.dataset.i); });
document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); });

/* ---------- list events ---------- */
const indexOf = (li) => [...list.children].indexOf(li);
list.addEventListener('click', (e) => {
  const li = e.target.closest('li'); if (!li) return;
  const a = e.target.closest('button')?.dataset.a;
  run(a || 'paste', indexOf(li));
});
list.addEventListener('contextmenu', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); openMenu(indexOf(li), e.clientX, e.clientY); } });
list.addEventListener('mousedown', (e) => { if (e.button === 0) e.preventDefault(); });
let lastXY = '';
list.addEventListener('mousemove', (e) => {
  if (!menu.hidden) return;
  const xy = e.clientX + ',' + e.clientY; if (xy === lastXY) return; lastXY = xy;
  const li = e.target.closest('li'); if (!li) return;
  const i = indexOf(li); if (i !== sel) { sel = i; mark(false); }
});
list.addEventListener('scroll', () => { closeMenu(); if (list.scrollTop + list.clientHeight > list.scrollHeight - 300) load(false); }, { passive: true });

let typing;
q.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(load, 70); });

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  const mod = isMac ? e.metaKey : e.ctrlKey, k = e.key;
  if (k === 'Escape') {
    e.preventDefault();
    if (!menu.hidden) closeMenu();
    else if (current === 'settings') view('home');
    else if (current === 'welcome') invoke('close');
    else if (q.value) { q.value = ''; load(); }
    else invoke('close');
    return;
  }
  if (mod && k === ',') { e.preventDefault(); openSettings(); return; }
  if (current === 'welcome' && k === 'Enter') { e.preventDefault(); finishWelcome(); return; }
  if (current !== 'home') return;

  if (!menu.hidden) {
    const bs = [...menu.querySelectorAll('button')]; const f = bs.indexOf(document.activeElement);
    if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); bs[(f + (k === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus(); return; }
    if (k === 'Enter' && f >= 0) { e.preventDefault(); bs[f].click(); return; }
  }
  if (k === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (k === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (k === 'PageDown') { e.preventDefault(); move(8); }
  else if (k === 'PageUp') { e.preventDefault(); move(-8); }
  else if (k === 'Enter') { e.preventDefault(); act(sel, prefs.enterPastes !== e.shiftKey ? 'paste' : 'copy'); }
  else if (k === 'Tab') {
    e.preventDefault();
    const i = FILTERS.findIndex(([f]) => f === filter);
    setFilter(FILTERS[(i + (e.shiftKey ? -1 : 1) + FILTERS.length) % FILTERS.length][0]);
  }
  else if (mod && /^[1-9]$/.test(k)) { e.preventDefault(); act(+k - 1, 'paste'); }
  else if (mod && k.toLowerCase() === 'p') { e.preventDefault(); pin(sel); }
  else if (mod && k.toLowerCase() === 'c' && q.selectionStart === q.selectionEnd) { e.preventDefault(); act(sel, 'copy'); }
  else if (mod && k.toLowerCase() === 'o') { e.preventDefault(); openItem(sel); }
  else if (k === 'ContextMenu' || (e.shiftKey && k === 'F10')) {
    e.preventDefault(); const r = list.children[sel]?.getBoundingClientRect(); if (r) openMenu(sel, r.right - 200, r.bottom);
  }
  else if (k === 'Delete' || (isMac && mod && k === 'Backspace')) {
    if (k === 'Delete' && q.value && q.selectionStart < q.value.length) return;
    e.preventDefault(); del(sel);
  }
});
document.addEventListener('contextmenu', (e) => { if (e.target !== q) e.preventDefault(); });

function paintHints() {
  const enter = prefs.enterPastes ? ['paste', 'copy'] : ['copy', 'paste'];
  $('#hints').innerHTML = `<span><kbd>↵</kbd>${enter[0]}</span><span><kbd>⇧↵</kbd>${enter[1]}</span><span><kbd>Tab</kbd>filter</span><span><kbd>Right-click</kbd>more</span>`;
}

/* ---------- settings ---------- */
const S_KEEP = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'Forever']];
const setS = (key, value) => invoke('set_setting', { key, value }).catch(() => {});
function toggle(on, onChange) {
  const b = el('button', 'switch'); b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', !!on);
  b.onclick = () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', v); onChange(v); };
  return b;
}
function seg(options, value, onChange) {
  const w = el('div', 'seg');
  for (const [v, l] of options) {
    const b = el('button', '', l); b.setAttribute('aria-pressed', v === value);
    b.onclick = () => { w.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b)); onChange(v); };
    w.append(b);
  }
  return w;
}
function srow(title, desc, control, stack) {
  const r = el('div', 'srow' + (stack ? ' stack' : '')), t = el('div', 'stext');
  t.append(el('div', 'stitle', title)); if (desc) t.append(el('div', 'sdesc', desc));
  r.append(t); if (control) r.append(control);
  return r;
}
function group(name, rows) {
  const g = el('div', 'group'), c = el('div', 'card');
  g.append(el('div', 'glabel', name)); c.append(...rows.filter(Boolean)); g.append(c);
  return g;
}
function swatches() {
  const w = el('div', 'swatches');
  for (const [k, hex] of Object.entries(ACCENTS)) {
    const b = el('button', 'sw'); b.title = k[0].toUpperCase() + k.slice(1);
    b.style.background = hex || 'var(--ink)'; b.setAttribute('aria-pressed', k === prefs.accent);
    b.onclick = () => { setPref('accent', k); w.querySelectorAll('.sw').forEach((x) => x.setAttribute('aria-pressed', x === b)); };
    w.append(b);
  }
  return w;
}
const themeSeg = () => seg([['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], prefs.theme, (v) => setPref('theme', v));
function button(text, cls, onClick) { const b = el('button', 'btn sm ' + cls, text); b.onclick = onClick; return b; }

let hotkeyLabel = '';
async function openSettings() {
  const s = await invoke('get_settings').catch(() => null); if (!s) return;
  const body = $('#settingsBody'); body.textContent = '';

  const clear = button('Clear', 'danger', async () => {
    if (!clear.classList.contains('armed')) { clear.classList.add('armed'); clear.textContent = 'Sure?'; setTimeout(() => { clear.classList.remove('armed'); clear.textContent = 'Clear'; }, 2500); return; }
    clear.classList.remove('armed'); clear.textContent = 'Cleared'; await invoke('clear'); load();
  });

  let perm = null;
  if (s.platform === 'mac') {
    perm = s.accessibility
      ? srow('Auto-paste permission', 'Stash can paste into other apps.', el('span', 'badge', 'Allowed'))
      : srow('Auto-paste permission', 'Needed so Enter pastes for you.', button('Allow', 'primary', () => invoke('request_accessibility')));
  }

  body.append(
    group('Appearance', [
      srow('Theme', null, themeSeg()),
      srow('Accent colour', null, swatches()),
      srow('Compact list', 'One line per item. Fits more on screen.', toggle(prefs.compact, (v) => setPref('compact', v))),
    ]),
    group('Behaviour', [
      srow('Enter pastes directly', 'Off: Enter only copies. Shift+Enter does the other.', toggle(prefs.enterPastes, (v) => setPref('enterPastes', v))),
      srow('Close after copying', 'The Copy button also closes Stash.', toggle(prefs.closeAfterCopy, (v) => setPref('closeAfterCopy', v))),
    ]),
    group('Saving', [
      srow('Pause saving', 'Nothing new is saved while this is on.', toggle(s.paused, (v) => setS('paused', v))),
      srow('Save images', 'Screenshots and copied pictures.', toggle(s.save_images, (v) => setS('save_images', v))),
      srow('Save files', `Files copied in ${isMac ? 'Finder' : 'Explorer'}.`, toggle(s.save_files, (v) => setS('save_files', v))),
      srow('Keep history for', 'Pinned items are always kept.', seg(S_KEEP, s.keep_days, (v) => setS('keep_days', v)), true),
    ]),
    group('System', [
      srow('Start at login', 'Stash is ready the moment you sign in.', toggle(s.autostart, (v) => setS('autostart', v))),
      s.platform === 'windows' ? srow('Use Win+V for Stash', 'Off gives Win+V back to Windows. The taskbar refreshes for a second.', toggle(s.winv, (v) => setS('winv', v))) : null,
      perm,
    ]),
    group('Data', [srow('Clear history', 'Removes everything except pinned items.', clear)]),
    el('div', 'about', `Stash ${s.version}  ·  Open with ${hotkeyLabel}  ·  ${MOD} , for settings`),
  );
  view('settings');
  $('#settingsBody').scrollTop = 0;
}
$('#openSettings').innerHTML = svg('sliders');
$('#openSettings').onclick = openSettings;
$('#back').innerHTML = svg('back');
$('#back').onclick = () => view('home');

/* ---------- welcome (first run) ---------- */
function finishWelcome() { localStorage.setItem('p.welcomed', 'true'); view('home'); load(); }
$('#start').onclick = finishWelcome;
$('#wTheme').append(themeSeg());
$('#wAllow').onclick = () => invoke('request_accessibility');
if (isMac) { $('#wMac').hidden = false; } // Windows step is shown only if Win+V still needs the restart

/* ---------- shortcut ---------- */
function setHotkey(h) {
  hotkeyLabel = h.label;
  $('#hk').textContent = h.label; $('#wHk').textContent = h.label;
  $('#notice').hidden = !h.pending;
  $('#noticeText').textContent = `Win+V turns on after the taskbar restarts. Use ${h.label} until then.`;
  if (!isMac) { $('#wWin').hidden = !h.pending; $('#wLast').textContent = h.pending ? '3' : '2'; }
  if (isMac) $('#wLast').textContent = '3';
  document.querySelectorAll('[data-restart]').forEach((b) => { b.textContent = 'Restart Explorer'; });
}
document.querySelectorAll('[data-restart]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-restart]').forEach((x) => { x.textContent = 'Restarting…'; });
  invoke('restart_explorer');
}));
invoke('hotkey').then(setHotkey);
listen('hotkey', (e) => setHotkey(e.payload));

/* ---------- lifecycle ---------- */
listen('shown', () => {
  visible = true;
  if (current === 'welcome') return;
  view('home'); q.value = '';
  if (filter !== 'all') { filter = 'all'; paintTabs(); }
  load();
});
listen('open-settings', openSettings);
window.addEventListener('blur', () => { visible = false; closeMenu(); });
listen('changed', () => { if (visible && current === 'home' && !q.value && sel === 0) load(); });

applyLook();
if (pref('p.welcomed', false)) view('home'); else view('welcome');
load();
