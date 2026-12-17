'use strict';
/* Reclaim - folder map in the style of WizTree (Elior, 17.12.2026):
   tree grid on top (size, % of parent, files), file types beside it, nested "cushion" treemap below coloured by file type.
   Plus: the biggest files with search and type filter, right-click actions, CSV export / copy, scan one folder.
   The canvas is a picture of the tree grid - every action is also reachable from the grid and the keyboard. */

const TYPES = [
  { k: 'video', t: 'וידאו', c: '#ff9a3c', e: 'mkv mp4 m4v mov avi wmv webm ts m2ts mts mpg mpeg flv 3gp vob' },
  { k: 'audio', t: 'אודיו', c: '#facc15', e: 'mp3 wav flac aac m4a ogg opus wma aif aiff' },
  { k: 'image', t: 'תמונות ועיצוב', c: '#f472b6', e: 'jpg jpeg png gif bmp tif tiff webp heic heif raw cr2 cr3 nef arw dng psd psb ai svg ico exr' },
  { k: 'docs', t: 'מסמכים וכתוביות', c: '#e5e7eb', e: 'pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt srt ass ssa vtt epub md csv json xml' },
  { k: 'archive', t: 'ארכיונים', c: '#a78bfa', e: 'zip rar 7z tar gz bz2 xz iso img cab dmg' },
  { k: 'program', t: 'תוכנות', c: '#4ade80', e: 'exe dll sys msi msix appx ocx cpl scr drv mui lib a so pyd node' },
  { k: 'ai', t: 'מודלי AI', c: '#38bdf8', e: 'pt pth safetensors gguf onnx ckpt h5 tflite' },
  { k: 'dev', t: 'קוד ופיתוח', c: '#2dd4bf', e: 'js mjs ts py c cpp h hpp cs java go rs pdb obj class jar wasm map' },
  { k: 'other', t: 'אחר', c: '#7c86a6', e: '' },
];
const EXT2T = {}; TYPES.forEach(t => t.e.split(' ').filter(Boolean).forEach(x => { EXT2T[x] = t; }));
const typeOf = name => { const i = name.lastIndexOf('.'); return (i > 0 && EXT2T[name.slice(i + 1).toLowerCase()]) || TYPES[TYPES.length - 1]; };

const M = { drives: null, drive: 0, zoom: [], sel: null, open: new Set(), mode: 'tree', hl: null, files: null, q: '', qType: '', qSort: 'size' };
window.mapReset = () => { M.drives = null; M.zoom = []; M.sel = null; M.open = new Set(); M.files = null; };

const curDrive = () => M.drives[M.drive];
const zoomNode = () => M.zoom.length ? M.zoom[M.zoom.length - 1] : curDrive().tree;
const sep = r => (/^[a-z]:$/i.test(r) ? r + '\\' : r.replace(/[\\/]$/, '') + '\\');
// full path of a node, given the chain of nodes from the drive root
function pathOf(chain) { const d = curDrive(); const names = chain.slice(1).map(n => n.n); return names.length ? sep(d.root.replace(/[\\/]$/, '')) + names.join('\\') : d.root; }
function chainTo(target) { // the nodes from the drive root down to target
  const out = [];
  const walk = (n, acc) => { if (n === target) { out.push(...acc, n); return true; } return (n.c || []).some(c => walk(c, acc.concat(n))); };
  walk(curDrive().tree, []);
  return out;
}

/* ---------- view ---------- */
function viewMap() {
  if (!S.deep) return [h('h1', null, 'מפת תיקיות'), h('div', { class: 'empty' }, icon('ti-chart-treemap'), h('p', null, 'המפה נבנית בסריקה העמוקה, או מסריקה של תיקייה אחת.'),
    h('div', { class: 'row', style: 'justify-content:center' },
      h('button', { class: 'btn pri big', onclick: () => { tab = 'clean'; S.deepRunning = true; deepProg = null; window.rc.deepStart(); render(); } }, icon('ti-radar-2'), 'סריקה עמוקה'),
      h('button', { class: 'btn', onclick: scanFolder }, icon('ti-folder-search'), 'סרוק תיקייה')))];
  if (!M.drives) { window.rc.mapGet().then(d => { M.drives = d || []; if (!M.drives.length) M.drives = null; render(); }); return [h('h1', null, 'מפת תיקיות'), h('p', { class: 'sub' }, 'טוען...')]; }
  if (M.drive >= M.drives.length) M.drive = 0;
  const d = curDrive();
  const bar = h('div', { class: 'row maptop' },
    h('h1', null, 'מפת תיקיות'),
    h('div', { class: 'drives', role: 'group', 'aria-label': 'מה להציג' }, ...M.drives.map((x, i) => h('button', { class: 'btn', 'aria-pressed': String(i === M.drive), onclick: () => { M.drive = i; M.zoom = []; M.sel = null; M.open = new Set(); M.files = null; render(); } },
      icon(x.folder ? 'ti-folder' : 'ti-device-desktop-analytics'), h('bdi', null, x.folder ? x.root.split(/[\\/]/).filter(Boolean).pop() : x.root.replace(/[\\/]$/, '')), ' · ' + fmt(x.folder ? x.tree.s : x.total)))),
    h('button', { class: 'btn', onclick: scanFolder }, icon('ti-folder-search'), 'סרוק תיקייה'),
    h('div', { class: 'seg push', role: 'group', 'aria-label': 'תצוגה' },
      h('button', { class: 'btn', 'aria-pressed': String(M.mode === 'tree'), onclick: () => { M.mode = 'tree'; render(); } }, icon('ti-list-tree'), 'עץ ומפה'),
      h('button', { class: 'btn', 'aria-pressed': String(M.mode === 'files'), onclick: () => { M.mode = 'files'; render(); } }, icon('ti-sort-descending'), 'הקבצים הכי גדולים')),
    h('button', { class: 'btn', onclick: exportCsv, title: 'ייצוא ל-CSV' }, icon('ti-file-spreadsheet'), 'CSV'),
    h('button', { class: 'btn', onclick: copyView, title: 'העתק את מה שמוצג' }, icon('ti-copy'), 'העתק'));
  const info = h('p', { class: 'sub mapinfo' }, d.folder ? `תיקייה שנסרקה בנפרד · ${fmt(d.tree.s)}` : `${fmt(d.total - d.free)} בשימוש מתוך ${fmt(d.total)} · ${d.fast ? 'נקרא ישירות מהדיסק' : 'נסרק תיקייה-תיקייה'} · ${when(S.deep.at)}`);
  if (M.mode === 'files') return [bar, info, viewFiles()];
  return [bar, info,
    h('div', { class: 'wiz' },
      h('div', { class: 'wtree' }, treeGrid()),
      h('aside', { class: 'wtypes', 'aria-label': 'סוגי קבצים' }, h('h3', null, 'סוגי קבצים'), ...typeRows())),
    h('nav', { class: 'crumbs', 'aria-label': 'מיקום במפה' },
      h('button', { onclick: () => { M.zoom = []; render(); }, 'aria-current': M.zoom.length ? null : 'location' }, h('bdi', null, d.folder ? d.root : d.root.replace(/[\\/]$/, ''))),
      ...M.zoom.map((n, i) => [h('span', { 'aria-hidden': 'true' }, '›'), h('button', { onclick: () => { M.zoom = M.zoom.slice(0, i + 1); render(); }, 'aria-current': i === M.zoom.length - 1 ? 'location' : null }, h('bdi', null, n.n))]).flat(),
      h('span', { class: 'sub', style: 'margin-inline-start:12px' }, 'לחיצה בוחרת · לחיצה כפולה על תיקייה נכנסת פנימה · לחיצה ימנית לפעולות')),
    h('div', { class: 'tmwrap' }, h('canvas', { id: 'tmc', 'aria-hidden': 'true' }), h('div', { class: 'tip', id: 'tip', hidden: true }))];
}

/* ---------- tree grid ---------- */
function rowsOf() {
  const out = [], root = zoomNode();
  const add = (n, level, chain) => {
    out.push({ n, level, chain });
    if (n.c && M.open.has(n)) for (const c of n.c) if (c.d) add(c, level + 1, chain.concat(c)); else if (!c.o || c.s) out.push({ n: c, level: level + 1, chain: chain.concat(c) });
  };
  M.open.add(root);
  add(root, 1, chainTo(root));
  return out;
}
function treeGrid() {
  const rows = rowsOf();
  const grid = h('div', { class: 'tgrid', role: 'treegrid', 'aria-label': 'תיקיות לפי גודל', tabindex: '0', onkeydown: gridKey });
  grid.append(h('div', { class: 'tr th', role: 'row' }, ...['שם', 'גודל', 'חלק מההורה', 'קבצים'].map(t => h('span', { role: 'columnheader' }, t))));
  rows.forEach((r, i) => {
    const n = r.n, parent = r.chain[r.chain.length - 2], pct = parent && parent.s ? Math.round(n.s / parent.s * 1000) / 10 : 100;
    const isDir = !!n.d, sel = M.sel === n;
    const row = h('div', { class: 'tr' + (sel ? ' sel' : ''), role: 'row', id: 'tr' + i, 'aria-level': r.level, 'aria-selected': String(sel), 'aria-expanded': isDir && n.c ? String(M.open.has(n)) : null,
      onclick: () => select(n), ondblclick: () => { if (isDir) zoomTo(n); else window.rc.fsOpen(pathOf(r.chain)); }, oncontextmenu: e => { e.preventDefault(); select(n, true); menuFor(r.chain, e.clientX, e.clientY); } },
      h('span', { role: 'gridcell', class: 'nm', style: `padding-inline-start:${(r.level - 1) * 16}px` },
        isDir && n.c ? h('button', { class: 'tw', tabindex: '-1', 'aria-label': M.open.has(n) ? 'סגור' : 'פתח', onclick: e => { e.stopPropagation(); toggle(n); } }, icon(M.open.has(n) ? 'ti-chevron-down' : 'ti-chevron-left')) : h('span', { class: 'tw' }),
        h('span', { class: 'fi', style: `color:${n.o ? '#7c86a6' : isDir ? '#ffb070' : typeOf(n.n).c}` }, icon(n.o ? 'ti-dots' : isDir ? 'ti-folder' : 'ti-file')),
        h('bdi', null, n.o ? `${n.o} ${n.sf ? 'קבצים קטנים' : 'קטנים יחד'}` : n.n)),
      h('span', { role: 'gridcell', class: 'sz' }, fmt(n.s)),
      h('span', { role: 'gridcell', class: 'pc' }, h('span', { class: 'pbar2' }, h('span', { style: `width:${Math.min(100, pct)}%` })), h('span', null, pct + '%')),
      h('span', { role: 'gridcell', class: 'cnt' }, isDir ? Number(n.k || 0).toLocaleString('he-IL') : n.o ? Number(n.o).toLocaleString('he-IL') : ''));
    grid.append(row);
  });
  return grid;
}
function toggle(n) { M.open.has(n) ? M.open.delete(n) : M.open.add(n); render(); }
function select(n, quiet) {
  M.sel = n;
  if (!quiet) { // open the folders above it so the row is visible, then show it
    for (const a of chainTo(n).slice(0, -1)) M.open.add(a);
    if (!chainTo(zoomNode()).length || !chainTo(n).includes(zoomNode())) M.zoom = [];
  }
  render();
  requestAnimationFrame(() => { const el = document.querySelector('.tr.sel'); if (el) el.scrollIntoView({ block: 'nearest' }); });
}
function zoomTo(n) { if (!n.d) return; if (n.m && !n.c) return loadDeeper(n); M.zoom = chainTo(n).slice(1); M.open.add(n); render(); }
async function loadDeeper(n) { // a folder deeper than the scan kept: measured now
  const p = pathOf(chainTo(n));
  toast('מודד את ' + n.n + '...', 3000);
  const live = await window.rc.mapDir(p);
  if (!live) return;
  n.c = live.c; delete n.m; zoomTo(n);
}
function gridKey(e) {
  const rows = rowsOf(), i = rows.findIndex(r => r.n === M.sel);
  const go = j => { if (rows[j]) { select(rows[j].n, true); requestAnimationFrame(() => { const el = document.querySelector('.tr.sel'); if (el) el.scrollIntoView({ block: 'nearest' }); }); } };
  const r = rows[i];
  if (e.key === 'ArrowDown') { e.preventDefault(); go(Math.min(rows.length - 1, i + 1)); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); go(Math.max(0, i - 1)); }
  else if (r && e.key === 'ArrowLeft') { e.preventDefault(); if (r.n.c && !M.open.has(r.n)) toggle(r.n); else go(i + 1); } // RTL: left = deeper
  else if (r && e.key === 'ArrowRight') { e.preventDefault(); if (r.n.c && M.open.has(r.n)) toggle(r.n); else { const p = r.chain[r.chain.length - 2]; const j = rows.findIndex(x => x.n === p); if (j >= 0) go(j); } }
  else if (r && e.key === 'Enter') { e.preventDefault(); r.n.d ? zoomTo(r.n) : window.rc.fsOpen(pathOf(r.chain)); }
  else if (r && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) { e.preventDefault(); const el = document.querySelector('.tr.sel'); const b = el ? el.getBoundingClientRect() : { left: 200, top: 200 }; menuFor(r.chain, b.left + 40, b.top + 20); }
  else if (r && e.key === 'Delete') { e.preventDefault(); trash(pathOf(r.chain)); }
}

/* ---------- file types ---------- */
function typeTotals() {
  const tot = {}; TYPES.forEach(t => { tot[t.k] = { t, s: 0, n: 0, exts: [] }; });
  for (const [e, v] of Object.entries(curDrive().types || {})) { const t = EXT2T[e] || TYPES[TYPES.length - 1]; tot[t.k].s += v.s; tot[t.k].n += v.n; tot[t.k].exts.push(e); }
  return Object.values(tot).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
}
function typeRows() {
  return typeTotals().map(x => h('button', { class: 'trow' + (M.hl === x.t.k ? ' on' : ''), 'aria-pressed': String(M.hl === x.t.k), onclick: () => { M.hl = M.hl === x.t.k ? null : x.t.k; render(); },
    title: 'הדגש במפה', 'aria-label': `${x.t.t}: ${fmt(x.s)}, ${x.n.toLocaleString('he-IL')} קבצים. לחיצה מדגישה במפה` },
    h('span', { class: 'sw', style: `background:${x.t.c}` }), h('span', { class: 'tn' }, x.t.t), h('b', null, fmt(x.s))));
}

/* ---------- nested cushion treemap (canvas) ---------- */
function squarify(kids, x, y, w, hgt) { // Bruls et al., laid out right-to-left
  const total = kids.reduce((a, c) => a + c.s, 0), out = [];
  if (!total || w < 1 || hgt < 1) return out;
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
const sortKids = n => (n.c || []).filter(c => c.s > 0).sort((a, b) => (a.o ? 1 : 0) - (b.o ? 1 : 0) || b.s - a.s);
let RECTS = [], base = null;
function drawMap() {
  const cv = document.getElementById('tmc'); if (!cv || !M.drives) return;
  const W = cv.clientWidth, H = cv.clientHeight, dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  g.fillStyle = '#07080f'; g.fillRect(0, 0, W, H);
  RECTS = [];
  const rootChain = chainTo(zoomNode());
  const leaf = (r, color) => {
    if (r.w < 0.7 || r.h < 0.7) return;
    const gr = g.createRadialGradient(r.x + r.w * 0.3, r.y + r.h * 0.3, 0, r.x + r.w * 0.5, r.y + r.h * 0.5, Math.max(r.w, r.h) * 0.75);
    gr.addColorStop(0, shade(color, 0.5)); gr.addColorStop(0.6, color); gr.addColorStop(1, shade(color, -0.4));
    g.fillStyle = gr; g.fillRect(r.x, r.y, r.w, r.h);
  };
  const dim = k => M.hl && k !== M.hl;
  const draw = (n, chain, x, y, w, hh, depth) => {
    for (const r of squarify(sortKids(n), x, y, w, hh)) {
      const c = r.c, ch = chain.concat(c);
      RECTS.push({ x: r.x, y: r.y, w: r.w, h: r.h, n: c, chain: ch, depth });
      if (c.d && c.c && r.w > 22 && r.h > 22) {
        g.fillStyle = '#11131f'; g.fillRect(r.x, r.y, r.w, r.h);
        const head = r.w > 70 && r.h > 34 ? 15 : 0;
        if (head) { g.fillStyle = '#1c1f33'; g.fillRect(r.x, r.y, r.w, head); g.fillStyle = '#e6e8fa'; g.font = '600 11px Heebo, Segoe UI, sans-serif'; g.textBaseline = 'middle'; g.save(); g.beginPath(); g.rect(r.x + 2, r.y, r.w - 4, head); g.clip(); g.direction = 'ltr'; g.fillText(`${c.n}  ${fmt(c.s)}`, r.x + 4, r.y + head / 2 + 1); g.restore(); }
        draw(c, ch, r.x + 1, r.y + 1 + head, r.w - 2, r.h - 2 - head, depth + 1);
      } else {
        const t = c.d ? mainType(c) : c.o ? (c.sf && c.e ? typeOf('x.' + c.e) : null) : typeOf(c.n); // a small folder or a lump of small files takes the colour of what fills it
        let color = t ? (c.o || c.d ? shade(t.c, -0.15) : t.c) : c.o ? '#4a5068' : '#5b6385';
        if (t ? dim(t.k) : M.hl) color = '#262a3d';
        leaf(r, color);
      }
      if (r.w > 3 && r.h > 3) { g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 0.5; g.strokeRect(r.x, r.y, r.w, r.h); }
    }
  };
  draw(zoomNode(), rootChain, 0, 0, W, H, 0);
  base = g.getImageData(0, 0, W * dpr, H * dpr);
  outline();
  cv.onclick = e => { const r = hit(e); if (r) select(r.n); }; // opens the tree down to it, like WizTree
  cv.ondblclick = e => { const r = hit(e, true); if (r) zoomTo(r.n); };
  cv.oncontextmenu = e => { e.preventDefault(); const r = hit(e); if (r) { select(r.n, true); menuFor(r.chain, e.clientX, e.clientY); } };
  cv.onmousemove = e => { const r = hit(e), tip = document.getElementById('tip'); if (!r) { tip.hidden = true; return; } tip.hidden = false; tip.textContent = `${r.n.o ? r.n.o + ' קטנים' : r.n.n} · ${fmt(r.n.s)}`; const b = cv.getBoundingClientRect(); tip.style.left = Math.min(e.clientX - b.left + 14, b.width - 220) + 'px'; tip.style.top = (e.clientY - b.top + 14) + 'px'; };
  cv.onmouseleave = () => { document.getElementById('tip').hidden = true; };
}
function hit(e, dirOnly) {
  const b = e.target.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
  let best = null;
  for (const r of RECTS) if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h && (!dirOnly || r.n.d) && (!best || r.depth >= best.depth)) best = r;
  return best;
}
function outline() {
  const cv = document.getElementById('tmc'); if (!cv || !base) return;
  const g = cv.getContext('2d'); g.putImageData(base, 0, 0);
  const r = RECTS.find(q => q.n === M.sel); if (!r) return;
  const dpr = window.devicePixelRatio || 1;
  g.save(); g.scale(dpr, dpr); g.strokeStyle = '#ffd54a'; g.lineWidth = 3; g.strokeRect(r.x + 1.5, r.y + 1.5, r.w - 3, r.h - 3); g.restore();
}
// the type that fills a folder most: follow the biggest child down to a file (or a lump of small files)
function mainType(n) { let x = n; for (let i = 0; i < 30 && x && x.d; i++) x = sortKids(x)[0]; return !x ? null : x.o ? (x.sf && x.e ? typeOf('x.' + x.e) : null) : typeOf(x.n); }
function shade(col, f) { let r, gg, b; if (col[0] === '#') { const n = parseInt(col.slice(1), 16); r = n >> 16; gg = (n >> 8) & 255; b = n & 255; } else [r, gg, b] = col.match(/\d+/g).map(Number); const t = f > 0 ? 255 : 0, a = Math.abs(f); r = Math.round(r + (t - r) * a); gg = Math.round(gg + (t - gg) * a); b = Math.round(b + (t - b) * a); return `rgb(${r},${gg},${b})`; }
window.mapAfterRender = () => { if (M.mode === 'tree') drawMap(); };
window.addEventListener('resize', () => { if (tab === 'map' && M.mode === 'tree') drawMap(); });

/* ---------- the biggest files + search ---------- */
function viewFiles() {
  const d = curDrive();
  const box = h('div', { class: 'list', role: 'region', 'aria-label': 'הקבצים הכי גדולים' });
  const q = h('input', { type: 'text', id: 'fq', value: M.q, placeholder: 'חיפוש לפי שם או תיקייה', 'aria-label': 'חיפוש קבצים', oninput: e => { M.q = e.target.value; clearTimeout(viewFiles.t); viewFiles.t = setTimeout(load, 200); } });
  const ty = h('select', { 'aria-label': 'סוג קובץ', onchange: e => { M.qType = e.target.value; load(); } }, h('option', { value: '' }, 'כל הסוגים'), ...TYPES.filter(t => t.e).map(t => h('option', { value: t.k }, t.t)));
  ty.value = M.qType;
  const so = h('select', { 'aria-label': 'מיון', onchange: e => { M.qSort = e.target.value; load(); } }, h('option', { value: 'size' }, 'מהגדול לקטן'), h('option', { value: 'date' }, 'מהחדש לישן'), h('option', { value: 'name' }, 'לפי שם'));
  so.value = M.qSort;
  const sum = h('p', { class: 'sub', role: 'status' });
  async function load() {
    const t = TYPES.find(x => x.k === M.qType);
    const r = await window.rc.filesQuery({ text: M.q, exts: t ? t.e.split(' ') : null, sort: M.qSort, root: d.root, limit: 500 });
    M.files = r.rows;
    sum.textContent = `${r.total.toLocaleString('he-IL')} קבצים מעל 1MB · ${fmt(r.bytes)}` + (r.total > r.rows.length ? ` · מוצגים ${r.rows.length} הראשונים` : '');
    box.replaceChildren(h('div', { class: 'fr th', role: 'row' }, h('span', null, 'קובץ'), h('span', null, 'תיקייה'), h('span', null, 'גודל'), h('span', null, 'שונה')),
      ...r.rows.map(f => { const i = f.p.lastIndexOf('\\') >= 0 ? f.p.lastIndexOf('\\') : f.p.lastIndexOf('/'); const t2 = typeOf(f.p);
        return h('div', { class: 'fr', role: 'row', tabindex: '0', ondblclick: () => window.rc.fsOpen(f.p), onkeydown: e => { if (e.key === 'Enter') window.rc.fsOpen(f.p); if (e.key === 'Delete') trash(f.p); if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const b = e.target.getBoundingClientRect(); fileMenu(f.p, b.left + 40, b.top + 20); } },
          oncontextmenu: e => { e.preventDefault(); fileMenu(f.p, e.clientX, e.clientY); } },
          h('span', { class: 'nm' }, h('span', { class: 'fi', style: `color:${t2.c}` }, icon('ti-file')), h('bdi', null, f.p.slice(i + 1))),
          h('span', { class: 'p' }, h('bdi', null, f.p.slice(0, i))), h('span', { class: 'sz' }, fmt(f.s)), h('span', { class: 'sub' }, f.t ? new Date(f.t).toLocaleDateString('he-IL') : '')); }));
  }
  load();
  return h('div', null, h('div', { class: 'row', style: 'margin-top:8px' }, q, ty, so), sum, box);
}

/* ---------- right-click menu ---------- */
function closeMenu() { const m = document.getElementById('cmenu'); if (m) m.remove(); document.removeEventListener('mousedown', outside, true); }
function outside(e) { if (!e.target.closest('#cmenu')) closeMenu(); }
function showMenu(items, x, y) {
  closeMenu();
  const m = h('div', { id: 'cmenu', class: 'cmenu', role: 'menu', onkeydown: e => {
    const all = [...m.querySelectorAll('[role=menuitem]')], i = all.indexOf(document.activeElement);
    if (e.key === 'Escape') { closeMenu(); } else if (e.key === 'ArrowDown') { e.preventDefault(); all[(i + 1) % all.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); all[(i - 1 + all.length) % all.length].focus(); }
  } }, ...items.filter(Boolean).map(([ic, label, fn, danger]) => h('button', { role: 'menuitem', class: danger ? 'danger' : '', onclick: () => { closeMenu(); fn(); } }, icon(ic), label)));
  document.body.append(m);
  const b = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - b.width - 8) + 'px'; m.style.top = Math.min(y, innerHeight - b.height - 8) + 'px';
  m.querySelector('[role=menuitem]').focus();
  setTimeout(() => document.addEventListener('mousedown', outside, true));
}
function menuFor(chain, x, y) {
  const n = chain[chain.length - 1]; if (n.o) return;
  const p = pathOf(chain);
  showMenu([
    n.d ? ['ti-zoom-in', 'היכנס לתיקייה במפה', () => zoomTo(n)] : ['ti-external-link', 'פתח', () => window.rc.fsOpen(p)],
    n.d ? ['ti-folder-open', 'פתח בסייר הקבצים', () => window.rc.fsOpen(p)] : ['ti-folder-open', 'הצג בסייר הקבצים', () => window.rc.fsReveal(p)],
    ['ti-copy', 'העתק נתיב', () => { window.rc.fsCopy(p); toast('הנתיב הועתק'); }],
    n.d ? ['ti-folder-search', 'סרוק את התיקייה הזו לבד', () => scanFolder(p)] : null,
    ['ti-trash', 'העבר לסל המחזור', () => trash(p), true],
  ], x, y);
}
function fileMenu(p, x, y) {
  showMenu([['ti-external-link', 'פתח', () => window.rc.fsOpen(p)], ['ti-folder-open', 'הצג בסייר הקבצים', () => window.rc.fsReveal(p)],
    ['ti-copy', 'העתק נתיב', () => { window.rc.fsCopy(p); toast('הנתיב הועתק'); }], ['ti-trash', 'העבר לסל המחזור', () => trash(p), true]], x, y);
}
async function trash(p) {
  const r = await window.rc.fsTrash(p);
  if (r.ok) { toast('הועבר לסל המחזור. כדי לפנות את המקום באמת, רוקן את סל המחזור.', 9000); const keep = M.drive; M.drives = await window.rc.mapGet(); M.drive = keep; M.zoom = []; M.sel = null; M.open = new Set(); render(); }
  else if (r.err) toast(r.err);
}
async function scanFolder(p) {
  toast('סורק את התיקייה...', 4000);
  const r = await window.rc.scanFolder(typeof p === 'string' ? p : null);
  if (!r) return;
  if (!S.deep) S.deep = { at: Date.now(), items: [], drives: [] };
  M.drives = r.drives; M.drive = r.drives.length - 1; M.zoom = []; M.sel = null; M.open = new Set(); M.files = null; tab = 'map'; render();
}

/* ---------- export / copy ---------- */
function viewRows() {
  if (M.mode === 'files') return [['קובץ', 'גודל (בתים)', 'גודל', 'שונה']].concat((M.files || []).map(f => [f.p, f.s, fmt(f.s), f.t ? new Date(f.t).toISOString().slice(0, 10) : '']));
  const out = [['נתיב', 'סוג', 'גודל (בתים)', 'גודל', 'קבצים', 'חלק מההורה']];
  const walk = (n, chain, parent) => {
    if (!n.o) out.push([pathOf(chain), n.d ? 'תיקייה' : 'קובץ', n.s, fmt(n.s), n.d ? n.k || 0 : '', parent ? (Math.round(n.s / parent.s * 1000) / 10) + '%' : '100%']);
    for (const c of n.c || []) walk(c, chain.concat(c), n);
  };
  walk(zoomNode(), chainTo(zoomNode()), null);
  return out;
}
async function exportCsv() { const name = 'Reclaim ' + (M.mode === 'files' ? 'קבצים' : 'מפה') + ' ' + new Date().toISOString().slice(0, 10); if (await window.rc.exportCsv({ name, rows: viewRows() })) toast('נשמר'); }
async function copyView() { const rows = viewRows(); await window.rc.fsCopy(rows.map(r => r.join('\t')).join('\r\n')); toast(`הועתקו ${rows.length - 1} שורות - אפשר להדביק באקסל`); }
