'use strict';
const $ = s => document.querySelector(s);
const main = $('#main');
let S = { last: null, settings: {}, disk: { free: 0, total: 0 }, scanning: false, cleaning: false, history: [] };
let tab = 'clean', view = 'cards', listCat = 'all', checked = new Set(), progress = '';

const GB = 1024 ** 3;
const fmt = b => b >= GB ? (b / GB).toFixed(b >= 10 * GB ? 0 : 1) + 'GB' : b >= 1024 ** 2 ? Math.round(b / 1024 ** 2) + 'MB' : Math.max(0, Math.round((b || 0) / 1024)) + 'KB';
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const when = t => { const d = new Date(t); return `יום ${DAYS[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1} בשעה ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const CATS = {
  temp: { t: 'זמניים', icon: 'ti-clock', desc: 'קבצים זמניים, הורדות תקועות ומטמון' },
  crash: { t: 'קריסות', icon: 'ti-alert-triangle', desc: 'דוחות קריסה של תוכנות' },
  left: { t: 'שאריות', icon: 'ti-package-off', desc: 'תיקיות של תוכנות שהוסרו' },
};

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

const items = () => (S.last && S.last.items) || [];
const byCat = c => items().filter(i => i.cat === c && i.kind !== 'bin');
const sumOf = list => list.reduce((a, i) => a + i.size, 0);

function render() {
  document.querySelectorAll('nav.side button').forEach(b => b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  main.replaceChildren(...({ clean: tab === 'clean' && view === 'list' ? viewList : viewCards, sched: viewSched, phone: viewPhone, settings: viewSettings }[tab])().filter(x => x != null && x !== false));
}

/* ---------- cleaning: cards ---------- */
function viewCards() {
  const d = S.disk, all = items().filter(i => i.kind !== 'bin'), can = sumOf(all), used = d.total - d.free;
  const pct = v => d.total ? Math.max(0, v / d.total * 100).toFixed(2) + '%' : '0';
  const scanBtn = h('button', { class: 'btn push', onclick: doScan, 'aria-disabled': S.scanning ? 'true' : null },
    icon(S.scanning ? 'ti-loader-2 spin' : 'ti-refresh'), S.scanning ? 'סורק...' : 'סרוק שוב');
  const out = [
    h('div', { class: 'row' }, h('h1', null, 'דיסק ' + (d.root || 'C:').replace(/\\$/, '')), scanBtn),
    h('div', { class: 'meter', role: 'img', 'aria-label': `בשימוש ${fmt(used - can)}, אפשר לפנות ${fmt(can)}, פנוי ${fmt(d.free)} מתוך ${fmt(d.total)}` },
      h('span', { style: `width:${pct(used - can)};background:var(--used)` }), h('span', { style: `width:${pct(can)};background:var(--accent)` })),
    h('div', { class: 'legend', 'aria-hidden': 'true' },
      h('span', null, h('span', { class: 'sw', style: 'background:var(--used)' }), 'בשימוש ', h('b', null, fmt(used - can))),
      h('span', null, h('span', { class: 'sw', style: 'background:var(--accent)' }), 'אפשר לפנות ', h('b', null, fmt(can))),
      h('span', null, h('span', { class: 'sw', style: 'background:var(--free)' }), 'פנוי ', h('b', null, fmt(d.free)), ' מתוך ' + fmt(d.total))),
  ];
  if (!S.last) { out.push(h('div', { class: 'empty' }, icon('ti-loader-2 spin'), 'סורק את המחשב בפעם הראשונה...')); return out; }
  const cards = h('div', { class: 'cards' });
  for (const [c, meta] of Object.entries(CATS)) {
    const list = byCat(c), size = sumOf(list), safe = sumOf(list.filter(i => i.safe));
    const tag = !list.length ? h('span', { class: 'tag' }, 'נקי') : safe === size ? h('span', { class: 'tag' }, 'בטוח למחוק') : h('span', { class: 'tag warn' }, 'לבדוק לפני מחיקה');
    const sub = !list.length ? 'לא נמצא כלום' : list.length === 1 ? list[0].title : list.length + ' פריטים · ' + list.slice(0, 2).map(i => i.title).join(', ');
    cards.append(h('section', { class: 'card', 'aria-label': `${meta.t}: ${fmt(size)}` },
      h('i', { class: 'ti ' + meta.icon + ' ic', 'aria-hidden': 'true' }), h('div', { class: 't' }, meta.t), h('div', { class: 'n' }, fmt(size)), h('div', { class: 'sub' }, sub), h('div', null, tag),
      h('div', { class: 'acts' },
        safe > 0 ? h('button', { class: 'btn pri', onclick: () => cleanIds(list.filter(i => i.safe).map(i => i.id)) }, icon('ti-trash'), 'נקה הכול · ' + fmt(safe)) : null,
        list.length ? h('button', { class: 'btn', onclick: () => openList(c) }, icon('ti-list-check'), 'פתח רשימה') : null)));
  }
  out.push(cards);
  const bin = items().find(i => i.kind === 'bin');
  out.push(h('div', { class: 'row', style: 'margin-top:24px' },
    h('button', { class: 'btn pri', onclick: () => openList('all') }, icon('ti-list-check'), 'פתח רשימה וסמן'),
    bin ? h('button', { class: 'btn', onclick: () => openList('all') }, icon('ti-recycle'), 'בסל המחזור: ' + fmt(bin.size)) : null,
    S.settings.weekly ? h('span', { class: 'sub' }, icon('ti-calendar'), ' סריקה הבאה: ' + when(S.next)) : null));
  out.push(h('p', { class: 'sub' }, 'סריקה אחרונה: ' + when(S.last.at) + (progress ? ' · ' + progress : '')));
  return out;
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
  const upd = () => { const n = shown.filter(i => checked.has(i.id)).length; go.replaceChildren(icon('ti-trash'), n ? `העבר לסל המחזור · ${fmt(total())}` : 'לא סומן כלום'); };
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
      const id = 'cb-' + btoa(unescape(encodeURIComponent(it.id))).replace(/[^a-z0-9]/gi, '');
      const cb = h('input', { type: 'checkbox', id, onchange: e => { e.target.checked ? checked.add(it.id) : checked.delete(it.id); upd(); } });
      cb.checked = checked.has(it.id);
      box.append(h('div', { class: 'it' }, cb,
        h('label', { for: id },
          h('div', null, it.title), it.note ? h('div', { class: 'note' }, it.note) : null,
          ...(it.shown || [it.sub]).filter(Boolean).slice(0, 3).map(p => h('div', { class: 'p' }, p)),
          it.protectedSkipped ? h('div', { class: 'note' }, `${it.protectedSkipped} פריטים בתיקייה מוגנת לא ייגעו`) : null),
        it.safe ? h('span', { class: 'tag' }, 'בטוח') : h('span', { class: 'tag warn' }, it.kind === 'bin' ? 'סופי' : 'לבדוק'),
        h('span', { class: 'sz' }, fmt(it.size)),
        (it.shown || [])[0] ? h('button', { class: 'rev', 'aria-label': 'הצג בסייר הקבצים: ' + it.title, title: 'הצג בסייר הקבצים', onclick: () => window.rc.reveal(it.shown[0]) }, icon('ti-folder-open')) : h('span', { class: 'rev', 'aria-hidden': 'true' }, icon('ti-point'))));
    }
  }
  out.push(shown.length ? box : h('div', { class: 'empty' }, icon('ti-circle-check'), 'אין כאן מה לנקות'));
  upd();
  out.push(h('div', { class: 'bar row' }, go, h('span', { class: 'sub' }, 'הקבצים עוברים לסל המחזור. סל המחזור עצמו מתרוקן רק אם תסמן אותו.')));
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
  if (r.failed) parts.push(`${r.failed} פריטים בשימוש ונשארו במקום`);
  if (r.freed) parts.push(`התפנו ${fmt(r.freed)}`);
  if (r.moved && !r.emptied) parts.push('כדי שהמקום יתפנה באמת, רוקן את סל המחזור');
  toast(parts.join('. ') + '.', 12000);
  await refresh();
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
document.querySelectorAll('nav.side button').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab; if (tab === 'clean') view = 'cards'; render(); main.focus(); }));
async function refresh() { S = Object.assign(S, await window.rc.state()); render(); }
window.rc.onScanBusy(v => { S.scanning = v; if (tab === 'clean' && view === 'cards') render(); });
window.rc.onScanDone(l => { S.last = l; S.disk = l.disk; if (!(tab === 'clean' && view === 'list')) render(); });
window.rc.onScanError(e => toast('הסריקה נכשלה: ' + e));
window.rc.onCleanBusy(v => { S.cleaning = v; });
window.rc.onCleanProgress(p => { progress = `מנקה... ${p.done} מתוך ${p.of}`; });
window.rc.onDisk(d => { S.disk = d; });
window.rc.onUpdate(v => {
  const t = $('#toast'); t.replaceChildren('גרסה ' + v + ' מוכנה. ', h('button', { class: 'btn', onclick: () => window.rc.installUpdate() }, 'הפעל מחדש ועדכן')); t.hidden = false;
});
refresh();
