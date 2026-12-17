'use strict';
const $ = s => document.querySelector(s);
const main = $('#main');
let S = { last: null, deep: null, settings: {}, disk: { free: 0, total: 0 }, scanning: false, cleaning: false, deepRunning: false, history: [] };
let tab = 'clean', view = 'cards', listCat = 'all', checked = new Set(), progress = '', deepProg = null;
let map = { drives: null, drive: 0, path: [] }; // treemap: chosen drive + the folders opened under it

const GB = 1024 ** 3;
const fmt = b => b >= 1024 * GB ? (b / 1024 / GB).toFixed(1) + 'TB' : b >= GB ? (b / GB).toFixed(b >= 10 * GB ? 0 : 1) + 'GB' : b >= 1024 ** 2 ? Math.round(b / 1024 ** 2) + 'MB' : Math.max(0, Math.round((b || 0) / 1024)) + 'KB';
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const when = t => { const d = new Date(t); return `יום ${DAYS[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1} בשעה ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const CATS = {
  temp: { t: 'זמניים', icon: 'ti-clock', desc: 'קבצים זמניים, הורדות תקועות ומטמון' },
  crash: { t: 'קריסות', icon: 'ti-alert-triangle', desc: 'דוחות קריסה של תוכנות' },
  left: { t: 'שאריות', icon: 'ti-package-off', desc: 'תיקיות של תוכנות שהוסרו' },
  dup: { t: 'כפולים', icon: 'ti-copy', desc: 'קבצים עם תוכן זהה - נשאר עותק אחד', deep: 1 },
  inst: { t: 'קבצי התקנה', icon: 'ti-package-import', desc: 'קבצי התקנה ישנים בהורדות ובשולחן העבודה', deep: 1 },
  adobe: { t: 'מטמון Adobe', icon: 'ti-movie', desc: 'מטמון מדיה של Premiere ו-After Effects', deep: 1 },
  ai: { t: 'מודלי AI', icon: 'ti-brain', desc: 'מודלים שהורדו - ומי משתמש בכל אחד', deep: 1 },
  thumbs: { t: 'תמונות ממוזערות', icon: 'ti-photo', desc: 'מטמון התמונות הממוזערות של Windows', deep: 1 },
  winupd: { t: 'Windows', icon: 'ti-brand-windows', desc: 'שאריות עדכונים ומטמון גופנים - דורש אישור מנהל', deep: 1 },
};
const PHASES = { walk: 'עובר על כל התיקיות', duplicates: 'משווה תוכן של קבצים', caches: 'בודק מטמונים', ai: 'בודק אילו כלים משתמשים במודלים' };

// small DOM builder - text always goes in as text, never as HTML
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
const icon = n => h('i', { class: 'ti ' + n, 'aria-hidden': 'true' });
function toast(msg, ms = 7000) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms); }

const items = () => ((S.last && S.last.items) || []).concat((S.deep && S.deep.items) || []);
const byCat = c => items().filter(i => i.cat === c && i.kind !== 'bin');
const sumOf = list => list.reduce((a, i) => a + i.size, 0);

function render() {
  document.querySelectorAll('nav.side button').forEach(b => b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  const v = { clean: view === 'list' ? viewList : viewCards, map: viewMap, protect: viewProtect, sched: viewSched, phone: viewPhone, settings: viewSettings }[tab];
  main.replaceChildren(...v().filter(x => x != null && x !== false));
  if (tab === 'map') requestAnimationFrame(drawMap);
}

/* ---------- cleaning: hero + tiles ---------- */
function viewCards() {
  const d = S.disk, used = d.total - d.free, pct = d.total ? Math.round(used / d.total * 100) : 0;
  const quick = sumOf(((S.last && S.last.items) || []).filter(i => i.kind !== 'bin'));
  const deepSum = S.deep ? sumOf(S.deep.items) : 0;
  const title = pct >= 90 ? `דיסק ${(d.root || 'C:').replace(/[:\\]+$/, '')} כמעט מלא` : pct >= 75 ? `דיסק ${(d.root || 'C:').replace(/[:\\]+$/, '')} מתמלא` : `דיסק ${(d.root || 'C:').replace(/[:\\]+$/, '')} במצב טוב`;
  const ring = `conic-gradient(${pct >= 90 ? '#ff6a3d' : '#ff9a3c'} 0 ${pct}%, #2b2f4a ${pct}% 100%)`;
  const lead = [S.last ? `הסריקה המהירה מצאה ${fmt(quick)}.` : 'סורק בפעם הראשונה...',
    S.deep ? ` הסריקה העמוקה (${when(S.deep.at)}) מצאה ${fmt(deepSum)} לבדיקה.` : ' סריקה עמוקה תבדוק את כל הכוננים: כפולים, קבצי התקנה, מטמונים ומודלי AI. היא לוקחת כמה דקות.'].join('');
  const out = [h('section', { class: 'hero', 'aria-label': 'מצב הדיסק' },
    h('div', { class: 'gauge', style: `background:${ring}`, role: 'img', 'aria-label': `הדיסק תפוס ב-${pct} אחוז. פנוי ${fmt(d.free)} מתוך ${fmt(d.total)}` },
      h('div', null, h('div', { class: 'n' }, pct + '%'), h('div', { class: 's' }, 'תפוס'))),
    h('div', { style: 'flex:1;min-width:320px' },
      h('h1', null, title),
      h('div', { class: 'pill' + (pct >= 90 ? ' hot' : '') }, `נשארו ${fmt(d.free)} מתוך ${fmt(d.total)}`),
      h('p', { class: 'lead' }, lead),
      h('div', { class: 'row' },
        S.deepRunning
          ? h('button', { class: 'btn big', onclick: () => window.rc.deepCancel() }, icon('ti-player-stop'), 'עצור סריקה עמוקה')
          : h('button', { class: 'btn pri big', onclick: () => { S.deepRunning = true; deepProg = null; window.rc.deepStart(); render(); } }, icon('ti-radar-2'), S.deep ? 'סריקה עמוקה שוב' : 'סריקה עמוקה'),
        h('button', { class: 'btn', onclick: doScan, 'aria-disabled': S.scanning ? 'true' : null }, icon(S.scanning ? 'ti-loader-2 spin' : 'ti-bolt'), S.scanning ? 'סורק...' : 'סריקה מהירה'))))];
  if (S.deepRunning) out.push(viewProgress());
  if (S.locked > 0) out.push(h('section', { class: 'prog', 'aria-label': 'פריטים שהיו בשימוש' },
    h('div', { class: 'row' }, icon('ti-lock'), h('b', null, `${S.locked} פריטים היו בשימוש ולא נמחקו`),
      h('button', { class: 'btn push', onclick: async () => { const r = await window.rc.lockedReboot(); if (r.ok) { toast('יימחקו בהפעלה הבאה של המחשב.'); S.locked = 0; render(); } else if (r.res === 'declined') toast('לא אושרה הרשאת מנהל'); else if (r.err || r.res) toast(r.err || 'הסימון נכשל'); } }, icon('ti-power'), 'מחק בהפעלה הבאה')),
    h('p', { class: 'sub' }, 'Windows ימחק אותם כשהמחשב יופעל מחדש, לפני שתוכנות נפתחות. מחיקה סופית, עם אישור מנהל.')));
  const tiles = h('div', { class: 'tiles' });
  for (const [c, meta] of Object.entries(CATS)) {
    const list = byCat(c), size = sumOf(list), safe = list.filter(i => i.safe);
    const pending = meta.deep && !S.deep;
    const tag = pending ? h('span', { class: 'tag off' }, 'בסריקה עמוקה') : !list.length ? h('span', { class: 'tag' }, '✓ נקי') : safe.length === list.length ? h('span', { class: 'tag' }, 'בטוח למחוק') : h('span', { class: 'tag warn' }, 'לבדוק');
    const desc = pending ? meta.desc : !list.length ? 'לא נמצא כלום' : list.length === 1 ? list[0].title : list.length + ' פריטים';
    tiles.append(h('section', { class: 'tile', 'aria-label': `${meta.t}: ${pending ? 'עוד לא נסרק' : fmt(size)}` },
      h('span', { class: 'ic' }, icon(meta.icon)), h('div', { class: 't' }, meta.t), h('div', { class: 'n' }, pending ? '—' : fmt(size)),
      h('div', { class: 'd' }, desc), tag,
      list.length ? h('div', { class: 'acts' },
        safe.length ? h('button', { class: 'btn pri', onclick: () => cleanIds(safe.map(i => i.id)) }, 'נקה · ' + fmt(sumOf(safe))) : null,
        h('button', { class: 'btn', onclick: () => openList(c) }, 'פתח')) : null));
  }
  out.push(tiles);
  const bin = items().find(i => i.kind === 'bin');
  out.push(h('div', { class: 'row', style: 'margin-top:22px' },
    h('button', { class: 'btn', onclick: () => openList('all') }, icon('ti-list-check'), 'כל מה שנמצא'),
    bin ? h('button', { class: 'btn', onclick: () => openList('all') }, icon('ti-recycle'), 'בסל המחזור: ' + fmt(bin.size)) : null,
    S.settings.weekly ? h('span', { class: 'sub' }, 'סריקה מהירה הבאה: ' + when(S.next)) : null));
  if (progress) out.push(h('p', { class: 'sub', role: 'status' }, progress));
  return out;
}
function viewProgress() {
  const p = deepProg || { phase: 'walk', files: 0, bytes: 0 };
  const known = p.of > 0 && p.phase !== 'walk';
  return h('section', { class: 'prog', 'aria-label': 'התקדמות הסריקה העמוקה' },
    h('div', { class: 'row' }, icon('ti-loader-2 spin'), h('b', null, PHASES[p.phase] || 'סורק'), h('span', { class: 'sub push' }, `${(p.files || 0).toLocaleString('he-IL')} קבצים · ${fmt(p.bytes || 0)} · ${Math.round((p.ms || 0) / 1000)} שניות`)),
    h('div', { class: 'pbar' + (known ? '' : ' ind'), role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': known ? Math.round(p.i / p.of * 100) : null, 'aria-label': PHASES[p.phase] || 'סורק' },
      h('span', { style: known ? `width:${Math.round(p.i / p.of * 100)}%` : '' })),
    p.at ? h('div', { class: 'at' }, p.at) : null,
    h('p', { class: 'sub' }, 'אפשר להמשיך לעבוד בזמן הסריקה. שום דבר לא נמחק בלי שתסמן ותאשר.'));
}

/* ---------- cleaning: the list with checkboxes ---------- */
function openList(c) {
  listCat = c; view = 'list';
  checked = new Set(items().filter(i => (c === 'all' || i.cat === c) && i.checked).map(i => i.id));
  render(); main.focus();
}
function viewList() {
  const shown = items().filter(i => listCat === 'all' || i.cat === listCat || (listCat === 'temp' && i.kind === 'bin'));
  const total = () => sumOf(shown.filter(i => checked.has(i.id)));
  const go = h('button', { class: 'btn pri' });
  const upd = () => {
    const sel = shown.filter(i => checked.has(i.id)), admin = sel.some(i => i.kind === 'admin');
    go.replaceChildren(icon(admin ? 'ti-shield-lock' : 'ti-trash'), sel.length ? `נקה את המסומנים · ${fmt(total())}` : 'לא סומן כלום');
  };
  go.onclick = () => { const ids = [...checked].filter(id => shown.some(i => i.id === id)); if (ids.length) cleanIds(ids); };
  const out = [h('div', { class: 'row' },
    h('button', { class: 'btn', onclick: () => { view = 'cards'; render(); } }, icon('ti-arrow-right'), 'חזרה'),
    h('h1', null, listCat === 'all' ? 'כל מה שנמצא' : CATS[listCat].t))];
  const box = h('div', { class: 'list', role: 'group', 'aria-label': 'פריטים לניקוי' });
  for (const [c, meta] of Object.entries(CATS)) {
    const list = shown.filter(i => i.cat === c && i.kind !== 'bin').concat(c === 'temp' ? shown.filter(i => i.kind === 'bin') : []);
    if (!list.length) continue;
    box.append(h('h3', null, icon(meta.icon), meta.desc));
    for (const it of list) {
      const id = 'cb-' + btoa(unescape(encodeURIComponent(it.id))).replace(/[^a-z0-9]/gi, '').slice(-40);
      const cb = h('input', { type: 'checkbox', id, onchange: e => { e.target.checked ? checked.add(it.id) : checked.delete(it.id); upd(); } });
      cb.checked = checked.has(it.id);
      const paths = it.cat === 'dup' ? it.targets : (it.shown || [it.sub]).filter(Boolean);
      box.append(h('div', { class: 'it' }, cb,
        h('label', { for: id },
          h('div', null, it.title), it.note ? h('div', { class: 'note' }, it.note) : null,
          ...paths.slice(0, 3).map(p => h('div', { class: 'p' }, (it.cat === 'dup' ? '✕ ' : '') + p)),
          paths.length > 3 ? h('div', { class: 'note' }, `ועוד ${paths.length - 3}`) : null,
          it.protectedSkipped ? h('div', { class: 'note' }, `${it.protectedSkipped} פריטים בתיקייה מוגנת לא ייגעו`) : null),
        it.safe ? h('span', { class: 'tag' }, 'בטוח') : h('span', { class: 'tag warn' }, it.kind === 'bin' || it.kind === 'admin' ? 'סופי' : 'לבדוק'),
        h('span', { class: 'sz' }, fmt(it.size)),
        (it.shown || [])[0] ? h('button', { class: 'rev', 'aria-label': 'הצג בסייר הקבצים: ' + it.title, title: 'הצג בסייר הקבצים', onclick: () => window.rc.reveal(it.shown[0]) }, icon('ti-folder-open')) : h('span', { class: 'rev', 'aria-hidden': 'true' }, icon('ti-point'))));
    }
  }
  out.push(shown.length ? box : h('div', { class: 'empty' }, icon('ti-circle-check'), 'אין כאן מה לנקות'));
  upd();
  out.push(h('div', { class: 'bar row' }, go, h('span', { class: 'sub' }, 'קבצים עוברים לסל המחזור. מחיקה סופית רק לסל המחזור עצמו ולפריטי Windows, שמבקשים אישור מנהל.')));
  return out;
}

async function doScan() { if (S.scanning) return; S.scanning = true; render(); await window.rc.scan(); }
async function cleanIds(ids) {
  if (S.cleaning) return;
  S.cleaning = true; progress = 'מנקה...'; render();
  const r = await window.rc.clean(ids);
  progress = '';
  if (!r.ok) { toast(r.err || 'הניקוי נכשל'); return; }
  view = 'cards';
  const parts = [];
  if (r.moved) parts.push(`הועברו לסל המחזור ${fmt(r.moved)}`);
  if (r.emptied) parts.push('סל המחזור רוקן');
  if (r.admin === 'ok') parts.push('פריטי Windows נמחקו');
  if (r.admin === 'declined') parts.push('פריטי Windows לא נמחקו - לא אושרה הרשאת מנהל');
  if (r.admin === 'failed') parts.push('מחיקת פריטי Windows נכשלה');
  if (r.failed) parts.push(`${r.failed} פריטים בשימוש ונשארו במקום - אפשר למחוק אותם בהפעלה הבאה`);
  if (r.freed) parts.push(`התפנו ${fmt(r.freed)}`);
  if (r.moved && !r.emptied) parts.push('כדי שהמקום יתפנה באמת, רוקן את סל המחזור');
  toast(parts.join('. ') + '.', 12000);
  await refresh();
}

/* ---------- folder map (treemap) ---------- */
function viewMap() {
  if (!S.deep) return [h('h1', null, 'מפת תיקיות'), h('div', { class: 'empty' }, icon('ti-chart-treemap'), h('p', null, 'המפה נבנית בסריקה העמוקה.'),
    h('button', { class: 'btn pri big', onclick: () => { tab = 'clean'; S.deepRunning = true; deepProg = null; window.rc.deepStart(); render(); } }, icon('ti-radar-2'), 'סריקה עמוקה'))];
  if (!map.drives) { window.rc.mapGet().then(d => { map.drives = d || []; render(); }); return [h('h1', null, 'מפת תיקיות'), h('p', { class: 'sub' }, 'טוען...')]; }
  const dr = map.drives[map.drive];
  const node = currentNode();
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'מיקום במפה' },
    h('button', { onclick: () => { map.path = []; render(); }, 'aria-current': map.path.length ? null : 'location' }, h('bdi', null, dr.root.replace(/\\$/, ''))),
    ...map.path.map((n, i) => [h('span', { 'aria-hidden': 'true' }, '›'), h('button', { onclick: () => { map.path = map.path.slice(0, i + 1); render(); }, 'aria-current': i === map.path.length - 1 ? 'location' : null }, n.n)]).flat());
  return [
    h('div', { class: 'row' }, h('h1', null, 'מפת תיקיות'),
      map.drives.length > 1 ? h('div', { class: 'drives', role: 'group', 'aria-label': 'כונן' }, ...map.drives.map((d, i) => h('button', { class: 'btn', 'aria-pressed': String(i === map.drive), onclick: () => { map.drive = i; map.path = []; render(); } }, h('bdi', null, d.root.replace(/\\$/, '')), ' · ' + fmt(d.total)))) : null,
      h('button', { class: 'btn push', onclick: () => window.rc.open(fullPath()) }, icon('ti-folder-open'), 'פתח בסייר')),
    crumbs,
    h('p', { class: 'sub' }, h('bdi', null, node.n || dr.root), ` · ${fmt(node.s)} · לחיצה על ריבוע נכנסת פנימה. המפה מהסריקה העמוקה של ${when(S.deep.at)}.`),
    h('div', { class: 'tm', id: 'tm', role: 'list', 'aria-label': 'תיקיות וקבצים לפי גודל' }),
    h('div', { class: 'legend', 'aria-hidden': 'true' },
      h('span', null, h('span', { class: 'sw', style: 'background:#ff9a3c' }), 'תיקייה (כהה יותר = גדולה יותר)'),
      h('span', null, h('span', { class: 'sw', style: 'background:#d9c2ad' }), 'קובץ'),
      h('span', null, h('span', { class: 'sw', style: 'background:#2b2f4a' }), 'קטנים יחד')),
  ];
}
function currentNode() { const dr = map.drives[map.drive]; return map.path.length ? map.path[map.path.length - 1] : dr.tree; }
function fullPath() { const dr = map.drives[map.drive]; return [dr.root.replace(/\\$/, '')].concat(map.path.map(n => n.n)).join('\\') + (map.path.length ? '' : '\\'); }
async function openNode(c) {
  if (c.f || c.o) return;
  if (!c.c || c.m) { // deeper than the deep scan kept - measured now
    const p = fullPath().replace(/\\$/, '') + '\\' + c.n;
    toast('מודד את ' + c.n + '...', 3000);
    const live = await window.rc.mapDir(p);
    if (!live) return;
    c.c = live.c; delete c.m;
  }
  map.path.push(c); render();
}
// squarified treemap (Bruls et al.) laid out right-to-left
function squarify(kids, x, y, w, hgt) {
  const total = kids.reduce((a, c) => a + c.s, 0), out = [];
  if (!total) return out;
  const scale = (w * hgt) / total;
  let rest = kids.map(c => ({ c, a: c.s * scale })).filter(r => r.a > 0);
  const worst = (row, side) => { const s = row.reduce((a, r) => a + r.a, 0); let mx = 0; for (const r of row) { const v = Math.max(side * side * r.a / (s * s), (s * s) / (side * side * r.a)); if (v > mx) mx = v; } return mx; };
  while (rest.length) {
    const side = Math.min(w, hgt);
    let row = [rest[0]], i = 1;
    while (i < rest.length && worst(row.concat(rest[i]), side) <= worst(row, side)) { row.push(rest[i]); i++; }
    rest = rest.slice(i);
    const s = row.reduce((a, r) => a + r.a, 0);
    if (w >= hgt) { const cw = s / hgt; let cy = y; for (const r of row) { const ch = r.a / cw; out.push({ c: r.c, x: x + w - cw, y: cy, w: cw, h: ch }); cy += ch; } w -= cw; }
    else { const ch = s / w; let cx = x + w; for (const r of row) { const rw = r.a / ch; cx -= rw; out.push({ c: r.c, x: cx, y, w: rw, h: ch }); } y += ch; hgt -= ch; }
  }
  return out;
}
function drawMap() {
  const box = $('#tm'); if (!box || !map.drives) return;
  const node = currentNode(), kids = (node.c || []).filter(c => c.s > 0).sort((a, b) => (a.o ? 1 : 0) - (b.o ? 1 : 0) || b.s - a.s); // 'small ones together' last
  const W = box.clientWidth, H = box.clientHeight;
  if (!kids.length) { box.replaceChildren(h('div', { class: 'empty' }, icon('ti-folder'), 'אין כאן קבצים או תיקיות מעל 1MB')); return; }
  const rects = squarify(kids, 0, 0, W, H);
  const max = Math.max(...kids.filter(c => !c.f && !c.o).map(c => c.s), 1);
  box.replaceChildren(...rects.map(({ c, x, y, w, h: hh }) => {
    const t = Math.sqrt(c.s / max);
    const bg = c.o ? '#2b2f4a' : c.f ? '#d9c2ad' : `hsl(${28 - t * 6} ${100}% ${80 - t * 22}%)`;
    const cls = 'r' + (c.o ? ' other' : '') + (w < 90 || hh < 46 ? ' small' : '') + (w < 50 || hh < 30 ? ' tiny' : '');
    const label = c.o ? `${c.o} קטנים יחד` : c.n;
    const el = h(c.o || c.f ? 'div' : 'button', { class: cls, role: 'listitem', style: `left:${x}px;top:${y}px;width:${w}px;height:${hh}px;background:${bg}`, title: `${label} · ${fmt(c.s)}`,
      'aria-label': `${c.f ? 'קובץ' : c.o ? '' : 'תיקייה'} ${label}, ${fmt(c.s)}`, onclick: c.o || c.f ? null : () => openNode(c) },
      h('span', { class: 'nm' }, label), h('span', { class: 'sz' }, fmt(c.s)));
    return el;
  }));
}
window.addEventListener('resize', () => { if (tab === 'map') drawMap(); });

/* ---------- protection (Microsoft Defender) ---------- */
let DEF = null, defBusy = null;
const SEV = { 1: 'נמוכה', 2: 'בינונית', 4: 'גבוהה', 5: 'חמורה' };
const ago = t => { if (!t) return 'אף פעם'; const h = (Date.now() - new Date(t)) / 3600e3; return h < 1 ? 'לפני פחות משעה' : h < 48 ? `לפני ${Math.round(h)} שעות` : `לפני ${Math.round(h / 24)} ימים`; };
function viewProtect() {
  if (!DEF) { window.rc.defStatus().then(d => { DEF = d; defBusy = d.busy; if (tab === 'protect') render(); }); return [h('h1', null, 'הגנה'), h('p', { class: 'sub' }, 'בודק את Microsoft Defender...')]; }
  const s = DEF.status || {}, th = DEF.threats || [], active = th.filter(t => t.active);
  const others = (s.products || []).filter(n => !/defender/i.test(n));
  const off = !s.ok || !s.on || !s.rt;
  const old = s.ok && (s.sigAge || 0) >= 3;
  const state = active.length ? 'bad' : off ? 'bad' : old ? 'warn' : 'good';
  const title = active.length ? `נמצאו ${active.length} איומים פעילים` : !s.ok ? (others.length ? `ההגנה בידי ${others.join(', ')}` : 'Microsoft Defender לא זמין') : off ? 'ההגנה בזמן אמת כבויה' : old ? 'מאגר הווירוסים לא עודכן כמה ימים' : 'המחשב מוגן';
  const ringColor = state === 'good' ? '#3ccf8e' : state === 'warn' ? '#ffb347' : '#ff6a3d';
  const runBtn = (what, label, ic, pri) => h('button', { class: 'btn' + (pri ? ' pri big' : ''), 'aria-disabled': defBusy ? 'true' : null, onclick: async () => {
    if (defBusy) return; defBusy = what; render();
    const r = await window.rc.defRun(what); defBusy = null;
    toast(what === 'update' ? (r.ok ? 'מאגר הווירוסים עודכן' : 'העדכון נכשל') : r.res === 'ok' ? 'הסריקה הסתיימה - לא נמצאו איומים' : r.res === 'code2' ? 'הסריקה מצאה משהו - ראה למטה' : r.res === 'declined' ? 'לא אושרה הרשאת מנהל' : 'הסריקה נכשלה', 10000);
    DEF = null; render(); } }, icon(defBusy === what ? 'ti-loader-2 spin' : ic), defBusy === what ? (what === 'update' ? 'מעדכן...' : 'סורק...') : label);
  const out = [h('section', { class: 'hero', 'aria-label': 'מצב ההגנה' },
    h('div', { class: 'gauge', style: `background:conic-gradient(${ringColor} 0 100%);box-shadow:0 0 60px ${ringColor}55`, role: 'img', 'aria-label': title },
      h('div', null, h('i', { class: 'ti ' + (state === 'good' ? 'ti-shield-check' : 'ti-shield-exclamation'), 'aria-hidden': 'true', style: `font-size:78px;color:${ringColor}` }))),
    h('div', { style: 'flex:1;min-width:320px' },
      h('h1', null, title),
      h('div', { class: 'pill' + (state === 'good' ? '' : ' hot') }, s.ok ? `מאגר הווירוסים עודכן ${ago(s.sigUpdated)}` : 'Reclaim עובד רק עם Microsoft Defender'),
      h('p', { class: 'lead' }, s.ok ? `סריקה מהירה אחרונה: ${ago(s.quickEnd)}. סריקה מלאה אחרונה: ${ago(s.fullEnd)}. Reclaim משתמש ב-Microsoft Defender, האנטי וירוס של Windows - אין לו מנוע וירוסים משלו.` : others.length ? `במחשב פועל ${others.join(', ')}, ולכן Microsoft Defender כבוי. את הסריקות עושים דרכו.` : 'אפשר לבדוק את זה באבטחת Windows.'),
      s.ok ? h('div', { class: 'row' }, runBtn('quick', 'סריקה מהירה', 'ti-bolt', true), runBtn('full', 'סריקה מלאה', 'ti-radar-2'), runBtn('update', 'עדכן מאגר וירוסים', 'ti-refresh')) : null))];
  if (defBusy && defBusy !== 'update') out.push(h('section', { class: 'prog', role: 'status' }, h('div', { class: 'row' }, icon('ti-loader-2 spin'), h('b', null, defBusy === 'full' ? 'סריקה מלאה רצה - זה יכול לקחת שעה ויותר' : 'סריקה מהירה רצה - כמה דקות')),
    h('div', { class: 'pbar ind' }, h('span')), h('p', { class: 'sub' }, 'אפשר להמשיך לעבוד. תקבל התראה כשהיא תסתיים.')));
  if (s.ok) out.push(h('div', { class: 'tiles' },
    tileP('ti-shield-bolt', 'הגנה בזמן אמת', s.rt ? 'פועלת' : 'כבויה', s.rt),
    tileP('ti-database', 'מאגר וירוסים', s.sigAge != null ? (s.sigAge === 0 ? 'עדכני' : `בן ${s.sigAge} ימים`) : '—', (s.sigAge || 0) < 3, s.sigVersion),
    tileP('ti-lock', 'הגנה מפני שינויים', s.tamper ? 'פועלת' : 'כבויה', s.tamper),
    tileP('ti-bug', 'איומים פעילים', String(active.length), !active.length)));
  out.push(h('h2', null, 'איומים שנמצאו'));
  out.push(th.length ? h('div', { class: 'list' }, ...th.map(t => h('div', { class: 'it' },
    h('div', { style: 'flex:1;min-width:0' }, h('div', null, h('bdi', null, t.name || 'איום')),
      h('div', { class: 'note' }, `חומרה: ${SEV[t.sev] || 'לא ידועה'} · נמצא ${ago(t.at)}`), ...(t.files || []).slice(0, 2).map(f => h('div', { class: 'p' }, String(f).replace(/^file:_/, '')))),
    h('span', { class: t.active ? 'tag warn' : 'tag' }, t.active ? 'פעיל - לטפל' : 'טופל')))) : h('p', { class: 'sub' }, 'Microsoft Defender לא מצא איומים במחשב הזה.'));
  out.push(h('h2', null, 'סריקה לפני הפעלת Windows'));
  out.push(h('p', { class: 'sub' }, 'הסריקה הלא מקוונת של Microsoft Defender מפעילה את המחשב מחדש וסורקת לפני ש-Windows עולה. היא תופסת וירוסים שמסתתרים כש-Windows פועל. לוקחת כ-15 דקות.'));
  out.push(h('div', { class: 'row' },
    s.ok ? h('button', { class: 'btn', onclick: async () => { const r = await window.rc.defOffline(); if (r.res === 'declined') toast('לא אושרה הרשאת מנהל'); else if (r.res !== 'cancelled' && !r.ok) toast('ההפעלה נכשלה'); } }, icon('ti-power'), 'הפעל מחדש וסרוק') : null,
    h('button', { class: 'btn', onclick: () => window.rc.defOpen() }, icon('ti-external-link'), 'פתח את אבטחת Windows')));
  return out;
}
function tileP(ic, t, value, good, sub) {
  return h('section', { class: 'tile', 'aria-label': `${t}: ${value}` }, h('span', { class: 'ic' }, icon(ic)), h('div', { class: 't' }, t), h('div', { class: 'n', style: 'font-size:24px' }, value),
    sub ? h('div', { class: 'd' }, h('bdi', null, sub)) : null, h('span', { class: good ? 'tag' : 'tag warn' }, good ? '✓ תקין' : 'לבדוק'));
}

/* ---------- schedule + alerts ---------- */
function viewSched() {
  const st = S.settings;
  const set = patch => window.rc.settings(patch).then(r => { S.settings = r.settings; S.next = r.next; render(); });
  const sw = (key, label) => { const i = h('input', { type: 'checkbox', onchange: e => set({ [key]: e.target.checked }) }); i.checked = !!st[key]; return h('label', { class: 'switch' }, i, label); };
  const day = h('select', { id: 'wday', onchange: e => set({ weeklyDay: +e.target.value }) }, ...DAYS.map((d, i) => h('option', { value: i }, 'יום ' + d)));
  day.value = st.weeklyDay;
  const hour = h('select', { id: 'whour', onchange: e => set({ weeklyHour: +e.target.value }) }, ...Array.from({ length: 24 }, (_, i) => h('option', { value: i }, String(i).padStart(2, '0') + ':00')));
  hour.value = st.weeklyHour;
  const gb = h('input', { type: 'number', id: 'lowgb', min: 1, max: 500, step: 1, value: st.lowGB, onchange: e => { const v = Math.round(+e.target.value); if (v >= 1) set({ lowGB: v }); } });
  return [
    h('h1', null, 'תזמון והתראות'),
    h('h2', null, 'סריקה שבועית'),
    sw('weekly', 'לסרוק פעם בשבוע ולשלוח סיכום לטלפון'),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'wday' }, 'יום'), day), h('div', { class: 'field' }, h('label', { for: 'whour' }, 'שעה'), hour)),
    st.weekly ? h('p', { class: 'sub' }, 'הסריקה הבאה: ' + when(S.next) + '. אם המחשב כבוי בזמן הזה, הסריקה תרוץ כשהוא יידלק.') : null,
    h('p', { class: 'sub' }, 'הסריקה רק מוצאת ומדווחת. שום דבר לא נמחק בלי שתסמן ותאשר.'),
    h('h2', null, 'התראה כשהמקום נמוך'),
    sw('lowOn', 'להתריע כשהמקום הפנוי יורד מתחת ל:'),
    h('div', { class: 'field' }, h('label', { for: 'lowgb' }, 'גיגה-בייט פנויים'), gb),
    h('p', { class: 'sub' }, 'ההתראה מגיעה גם לטלפון, אם חיברת אותו בלשונית "טלפון".'),
  ];
}

/* ---------- phone ---------- */
function viewPhone() {
  const st = S.settings, rm = S.remote || {};
  const set = patch => window.rc.settings(patch).then(r => { S.settings = r.settings; S.remote = r.remote; render(); });
  const on = h('input', { type: 'checkbox', onchange: e => set({ remote: e.target.checked }) }); on.checked = !!st.remote;
  const topic = h('input', { type: 'text', id: 'topic', dir: 'ltr', value: st.ntfy || '', placeholder: 'reclaim-…', onchange: e => set({ ntfy: e.target.value.trim() }) });
  return [
    h('h1', null, 'טלפון'),
    h('h2', null, 'שלט מהטלפון'),
    h('label', { class: 'switch' }, on, 'לאפשר לסרוק ולנקות מהטלפון'),
    st.remote && rm.on ? h('div', { class: 'row', style: 'align-items:flex-start;gap:24px' },
      rm.qr ? h('img', { class: 'qr', src: rm.qr, alt: 'קוד QR לפתיחת Reclaim בטלפון' }) : null,
      h('div', null,
        h('p', null, '1. סרוק את הקוד במצלמה של האייפון.'),
        h('p', null, '2. בספארי: שיתוף ← "הוסף למסך הבית".'),
        h('p', { class: 'sub' }, rm.tailscale ? 'מחוץ לבית זה עובד דרך Tailscale, כל עוד הוא פועל בטלפון ובמחשב.' : 'מחוץ לבית צריך ש-Tailscale יפעל במחשב.'),
        h('p', { class: 'sub', dir: 'ltr', style: 'text-align:right;word-break:break-all' }, rm.tailscale || rm.url || ''))) : null,
    rm.err ? h('p', { style: 'color:var(--danger)' }, rm.err) : null,
    h('h2', null, 'התראות לטלפון (ntfy)'),
    h('p', null, 'ההתראות מגיעות דרך האפליקציה החינמית ntfy. הנושא הוא כמו סיסמה - רק מי שיודע אותו מקבל את ההתראות.'),
    h('div', { class: 'field' }, h('label', { for: 'topic' }, 'נושא'), topic),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: async () => { const t = await window.rc.newTopic(); S.settings.ntfy = t; render(); } }, icon('ti-key'), 'צור נושא חדש'),
      h('button', { class: 'btn', onclick: async () => toast((await window.rc.testPush()) ? 'נשלחה התראת בדיקה' : 'השליחה נכשלה - בדוק את הנושא') }, icon('ti-send'), 'שלח בדיקה')),
    h('p', { class: 'sub' }, 'באפליקציית ntfy בטלפון: + ← הקלד את הנושא בדיוק כמו כאן ← Subscribe.'),
  ];
}

/* ---------- settings ---------- */
function viewSettings() {
  const st = S.settings;
  const set = patch => window.rc.settings(patch).then(r => { S.settings = r.settings; render(); });
  const login = h('input', { type: 'checkbox', onchange: e => set({ login: e.target.checked }) }); login.checked = !!st.login;
  const prot = st.protected || [];
  return [
    h('h1', null, 'הגדרות'),
    h('h2', null, 'תיקיות מוגנות'),
    h('p', { class: 'sub' }, 'Reclaim לעולם לא יציע למחוק שום דבר בתוך התיקיות האלה.'),
    prot.length ? h('ul', { class: 'prot' }, ...prot.map(p => h('li', null, h('span', null, p),
      h('button', { class: 'btn', 'aria-label': 'הסר הגנה מ-' + p, onclick: () => set({ protected: prot.filter(x => x !== p) }) }, icon('ti-x'), 'הסר')))) : h('p', { class: 'sub' }, 'אין עדיין תיקיות מוגנות.'),
    h('button', { class: 'btn', onclick: async () => { const p = await window.rc.pickFolder(); if (p && !prot.includes(p)) set({ protected: prot.concat(p) }); } }, icon('ti-shield-plus'), 'הוסף תיקייה מוגנת'),
    h('h2', null, 'הפעלה'),
    h('label', { class: 'switch' }, login, 'להפעיל עם Windows (ברקע, ליד השעון)'),
    h('p', { class: 'sub' }, 'סגירת החלון משאירה את Reclaim ליד השעון, כדי שהסריקה השבועית וההתראות ימשיכו לעבוד.'),
    S.history.length ? h('h2', null, 'ניקויים אחרונים') : null,
    ...S.history.slice(0, 8).map(r => h('p', { class: 'sub' }, when(r.at) + ' · לסל המחזור ' + fmt(r.moved) + (r.emptied ? ' · סל המחזור רוקן' : '') + (r.freed ? ' · התפנו ' + fmt(r.freed) : ''))),
    h('p', { class: 'sub', style: 'margin-top:28px' }, 'Reclaim ' + (S.version || '') + ' · נוצר ע״י אליאור מצליח סאסי'),
  ];
}

/* ---------- wiring ---------- */
document.querySelectorAll('nav.side button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; if (tab === 'clean') view = 'cards'; if (tab === 'protect' && !defBusy) DEF = null; render(); main.focus(); }));
window.rc.onDefBusy(v => { defBusy = v; if (!v) DEF = null; if (tab === 'protect') render(); });
async function refresh() { S = Object.assign(S, await window.rc.state()); render(); }
window.rc.onScanBusy(v => { S.scanning = v; if (tab === 'clean' && view === 'cards') render(); });
window.rc.onScanDone(l => { S.last = l; S.disk = l.disk; if (!(tab === 'clean' && view === 'list')) render(); });
window.rc.onScanError(e => toast('הסריקה נכשלה: ' + e));
window.rc.onCleanBusy(v => { S.cleaning = v; });
window.rc.onCleanProgress(p => { progress = `מנקה... ${p.done} מתוך ${p.of}`; });
window.rc.onDisk(d => { S.disk = d; });
window.rc.onDeepBusy(v => { S.deepRunning = v; if (tab === 'clean' && view === 'cards') render(); });
window.rc.onDeepProgress(p => {
  deepProg = p;
  const old = document.querySelector('.prog');
  if (old && tab === 'clean' && view === 'cards') old.replaceWith(viewProgress());
});
window.rc.onDeepDone(d => { S.deep = d; map.drives = null; map.path = []; if (!(tab === 'clean' && view === 'list')) render(); });
window.rc.onUpdate(v => {
  const t = $('#toast'); t.replaceChildren('גרסה ' + v + ' מוכנה. ', h('button', { class: 'btn', onclick: () => window.rc.installUpdate() }, 'הפעל מחדש ועדכן')); t.hidden = false;
});
refresh();
