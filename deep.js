// Reclaim - deep scan (button only, takes minutes): walks every drive once and builds
//  - the folder map (sizes tree for the treemap)
//  - duplicates (same content, ≥1MB, in user areas - content is compared, not names)
//  - old installers (in Downloads / Desktop) of programs that are already installed
//  - Adobe media / disk caches, AI models (and which of Elior's tools use each), thumbnail cache,
//  - Windows update leftovers + Windows font cache (cleaning them needs an admin prompt)
// Like scan.js it only measures. main.js cleans.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const S = require('./scan');
const MFT = require('./mft');

const isWin = process.platform === 'win32';
const MB = 1024 * 1024, DAY = 864e5;
const low = s => (isWin ? s.toLowerCase() : s);

function limiter(n) {
  let active = 0; const q = [];
  const next = () => { if (active >= n || !q.length) return; active++; const [fn, res, rej] = q.shift(); fn().then(res, rej).finally(() => { active--; next(); }); };
  return fn => new Promise((res, rej) => { q.push([fn, res, rej]); next(); });
}

async function drives() {
  if (process.env.RECLAIM_DRIVES) return process.env.RECLAIM_DRIVES.split(',').filter(Boolean);
  if (!isWin) return ['/'];
  const out = [];
  for (const L of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    const r = L + ':\\';
    try { const s = await fsp.statfs(r); if (s.blocks > 0) out.push(r); } catch (_) {}
  }
  return out;
}

// folders that are never "user files" (duplicates are not looked for there; the map still counts them)
const SYS = /[\\/](windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|recovery|\$windows\.~bt|\$windows\.~ws|appdata|node_modules|\.git|\.venv|venv|__pycache__|site-packages)([\\/]|$)/i;
const DOT = /[\\/]\.[^\\/]+([\\/]|$)/; // dot-folders (.cache, .ollama ...) hold tools' data, not user files
const INSTALLER = /\.(exe|msi|msix|msixbundle|appx|appxbundle)$/i;
// duplicates are looked for only in things a person keeps (17.12: a real scan found copies inside Miniconda / MinGW -
// identical program parts that must not be touched), never in program files (.dll .exe .lib ...)
const USER_FILE = /\.(mkv|mp4|m4v|mov|avi|wmv|webm|ts|m2ts|mpg|mpeg|flv|3gp|mp3|wav|flac|aac|m4a|ogg|opus|wma|aiff?|jpe?g|png|gif|bmp|tiff?|webp|heic|heif|raw|cr2|cr3|nef|arw|dng|psd|psb|ai|indd|aep|prproj|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|txt|srt|ass|ssa|vtt|epub|cbz|cbr|zip|rar|7z|tar|gz|iso|img)$/i;
const SOFTWARE_DIR = /[\\/](bin|lib|lib64|include|share|libs|dlls|runtimes|toolchains|\.store|packages|vendor|third_party|sdk|sdks|platform-tools|resources|locales)([\\/]|$)/i;
const ADOBE_CACHE = /^(media cache files|media cache|peak files|.*disk cache.*)$/i;

// shared by the folder walk and the fast MFT scan: what a folder / file means for the lists
function dirInfo(p, name, ctx) {
  const onSystemDrive = ctx.sysRoot && S.inside(p, ctx.sysRoot);
  const userArea = !SYS.test(p + path.sep) && !SOFTWARE_DIR.test(p + path.sep)
    && (!onSystemDrive || (ctx.home && S.inside(p, ctx.home))) // on C: only your own profile (not other users, not C:\Miniconda ...)
    && !(ctx.home && S.inside(p, ctx.home) && DOT.test(p.slice(ctx.home.length) + path.sep));
  if (ADOBE_CACHE.test(name) && /adobe|premiere|after effects|media cache files/i.test(p)) ctx.adobe.push(p);
  const inst = ctx.installerDirs.some(d => low(p) === low(d));
  return { userArea, inst };
}
const extOf = n => { const i = n.lastIndexOf('.'); return i > 0 && n.length - i <= 12 ? n.slice(i + 1).toLowerCase() : ''; };
function fileSeen(dir, name, size, mtime, info, ctx) {
  ctx.files++; ctx.bytes += size;
  const e = extOf(name), t = ctx.types[e] || (ctx.types[e] = { s: 0, n: 0 });
  t.s += size; t.n++;
  if (size >= MB) {
    const q = path.join(dir, name);
    if (ctx.list.length < 400000) ctx.list.push({ p: q, s: size, t: mtime });
    if (info.userArea && USER_FILE.test(name)) ctx.big.push({ p: q, size, mtime });
    if (info.inst && INSTALLER.test(name)) ctx.installers.push({ p: q, size, mtime });
  }
}
// what the map keeps of a folder: the 20 biggest, anything ≥0.02% of the drive, max 80, the rest as one "…" block
function prune(kids, keepMin) {
  kids.sort((a, b) => b.s - a.s);
  const keep = kids.filter((c, i) => i < 20 || c.s >= keepMin).slice(0, 80);
  const rest = kids.slice(keep.length);
  if (rest.length) keep.push({ n: '…', s: rest.reduce((a, c) => a + c.s, 0), o: rest.length });
  return keep;
}
const MAX_DEPTH = 12;
const mainExt = o => { let b = '', v = -1; for (const k in o) if (o[k] > v) { v = o[k]; b = k; } return b; }; // the type most of the small files are
const KEEP_FILE = 256 * 1024; // files under this are only counted in "…"

async function walkDrive(root, ctx) {
  const run = limiter(48);
  const keepMin = ctx.totalOf(root) * 0.0002;
  async function dir(p, depth) {
    let ents;
    try { ents = await run(() => fsp.readdir(p, { withFileTypes: true })); } catch (_) { return { n: path.basename(p) || p, s: 0, d: 1, k: 0, x: 1 }; }
    const node = { n: path.basename(p) || p, s: 0, d: 1, k: 0 };
    const kids = []; let small = 0, smallN = 0; const smallExt = {};
    const info = dirInfo(p, node.n, ctx);
    await Promise.all(ents.map(async e => {
      const q = path.join(p, e.name);
      if (e.isSymbolicLink()) return;
      if (e.isDirectory()) {
        if (ctx.cancelled()) return;
        const c = await dir(q, depth + 1);
        node.s += c.s; node.k += c.k || 0; kids.push(c);
      } else if (e.isFile()) {
        let st; try { st = await run(() => fsp.lstat(q)); } catch (_) { return; }
        if (st.nlink > 1) { const key = st.dev + ':' + st.ino; const seen = ctx.links || (ctx.links = new Set()); if (seen.has(key)) return; seen.add(key); } // hard links count once
        node.s += st.size; node.k++;
        fileSeen(p, e.name, st.size, st.mtimeMs, info, ctx);
        if (st.size >= KEEP_FILE) kids.push({ n: e.name, s: st.size, f: 1 }); else { small += st.size; smallN++; const x = extOf(e.name); smallExt[x] = (smallExt[x] || 0) + st.size; }
      }
    }));
    ctx.tick(p);
    if (smallN) kids.push({ n: '…', s: small, o: smallN, sf: 1, e: mainExt(smallExt) });
    if (depth < MAX_DEPTH) node.c = prune(kids, keepMin); else node.m = 1; // deeper folders are measured live when opened
    return node;
  }
  const t = await dir(root, 0);
  t.n = root.replace(/[\\/]$/, '');
  return t;
}

// the same result from the MFT (mft.js): records → folders → the same tree and lists as walkDrive
function fromMft(m, root, ctx) {
  const ROOT = 5, N = m.count, ok = new Uint8Array(N);
  for (let i = 0; i < N; i++) ok[i] = (m.flags[i] & 1) && m.name[i] !== undefined && (i === ROOT || i >= 16) ? 1 : 0;
  // children lists (counting sort by parent)
  const start = new Int32Array(N + 1), kidsArr = new Int32Array(N);
  for (let i = 0; i < N; i++) if (ok[i] && i !== ROOT) { const p = m.parent[i]; if (p >= 0 && p < N && ok[p] && (m.flags[p] & 2)) start[p + 1]++; else ok[i] = 0; }
  for (let i = 0; i < N; i++) start[i + 1] += start[i];
  const fill = start.slice(0, N);
  for (let i = 0; i < N; i++) if (ok[i] && i !== ROOT) kidsArr[fill[m.parent[i]]++] = i;
  // sizes bottom-up (iterative post-order from the root; unreachable records are skipped)
  const dsize = new Float64Array(N), dcount = new Float64Array(N), order = [], stack = [ROOT];
  while (stack.length) { const d = stack.pop(); order.push(d); for (let j = start[d]; j < start[d + 1]; j++) { const c = kidsArr[j]; if (m.flags[c] & 2) stack.push(c); } }
  for (let k = order.length - 1; k >= 0; k--) {
    const d = order[k];
    for (let j = start[d]; j < start[d + 1]; j++) { const c = kidsArr[j]; if (m.flags[c] & 2) { dsize[d] += dsize[c]; dcount[d] += dcount[c]; } else { dsize[d] += m.size[c]; dcount[d]++; } }
  }
  const keepMin = ctx.totalOf(root) * 0.0002;
  const rootPath = root.replace(/[\\/]$/, '');
  function build(d, p, depth) {
    const node = { n: d === ROOT ? rootPath : m.name[d], s: dsize[d], d: 1, k: dcount[d] };
    const info = dirInfo(d === ROOT ? root : p, node.n, ctx);
    const kids = []; let small = 0, smallN = 0; const smallExt = {};
    for (let j = start[d]; j < start[d + 1]; j++) {
      const c = kidsArr[j];
      if (m.flags[c] & 2) {
        const nm = m.name[c];
        if (d === ROOT && /^\$/.test(nm)) continue; // NTFS internal ($Extend ...)
        kids.push(depth + 1 < MAX_DEPTH ? build(c, p + '\\' + nm, depth + 1) : { n: nm, s: dsize[c], d: 1, k: dcount[c], m: 1 });
      } else {
        fileSeen(d === ROOT ? root : p, m.name[c], m.size[c], m.mtime[c], info, ctx);
        if (m.size[c] >= KEEP_FILE) kids.push({ n: m.name[c], s: m.size[c], f: 1 }); else { small += m.size[c]; smallN++; const x = extOf(m.name[c]); smallExt[x] = (smallExt[x] || 0) + m.size[c]; }
      }
    }
    if (smallN) kids.push({ n: '…', s: small, o: smallN, sf: 1, e: mainExt(smallExt) });
    node.c = prune(kids, keepMin);
    return node;
  }
  // deeper than MAX_DEPTH: still count every file for the lists
  function countDeep(d, p) {
    const info = dirInfo(p, m.name[d], ctx);
    for (let j = start[d]; j < start[d + 1]; j++) { const c = kidsArr[j]; if (m.flags[c] & 2) countDeep(c, p + '\\' + m.name[c]); else fileSeen(p, m.name[c], m.size[c], m.mtime[c], info, ctx); }
  }
  const origBuild = build;
  const tree = (function walk() {
    // build() stops at MAX_DEPTH; walk the rest for the file lists
    const t = origBuild(ROOT, rootPath, 0);
    const deepen = (d, p, depth) => { for (let j = start[d]; j < start[d + 1]; j++) { const c = kidsArr[j]; if (!(m.flags[c] & 2)) continue; const q = p + '\\' + m.name[c]; if (depth + 1 >= MAX_DEPTH) countDeep(c, q); else deepen(c, q, depth + 1); } };
    deepen(ROOT, rootPath, 0);
    return t;
  })();
  return tree;
}

/* ---------- duplicates: same size → same first 64KB → same content ---------- */
async function hashFile(p, size, full) {
  return new Promise(res => {
    const h = crypto.createHash('sha1');
    h.update(String(size));
    if (full) {
      const s = fs.createReadStream(p, { highWaterMark: 1024 * 1024 });
      s.on('data', b => h.update(b)); s.on('end', () => res(h.digest('hex'))); s.on('error', () => res(null));
    } else {
      fs.open(p, 'r', (e, fd) => {
        if (e) return res(null);
        const b = Buffer.alloc(Math.min(65536, size));
        fs.read(fd, b, 0, b.length, 0, (e2) => { fs.close(fd, () => {}); res(e2 ? null : (h.update(b), h.digest('hex'))); });
      });
    }
  });
}
// big files: 16 slices of 1MB across the file (a full read of 100GB of video would take an hour)
async function sampledHash(p, size) {
  const fh = await fsp.open(p, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const h = crypto.createHash('sha1'); h.update('s' + size);
    const b = Buffer.alloc(MB);
    for (let i = 0; i < 16; i++) {
      const pos = Math.floor((size - MB) * i / 15);
      const { bytesRead } = await fh.read(b, 0, MB, pos);
      h.update(b.subarray(0, bytesRead));
    }
    return h.digest('hex');
  } catch (_) { return null; } finally { await fh.close(); }
}
async function duplicates(files, ctx) {
  const bySize = new Map();
  for (const f of files) { if (!bySize.has(f.size)) bySize.set(f.size, []); bySize.get(f.size).push(f); }
  const groups = [];
  const run = limiter(12); // file reads in flight - groups are worked on side by side, not one after another
  const cands = [...bySize.values()].filter(g => g.length > 1);
  let done = 0;
  await Promise.all(cands.map(async g => {
    if (ctx.cancelled()) return;
    const quick = new Map();
    await Promise.all(g.map(f => run(async () => { const k = await hashFile(f.p, f.size, false); if (k) (quick.get(k) || quick.set(k, []).get(k)).push(f); })));
    for (const q of quick.values()) {
      if (q.length < 2 || ctx.cancelled()) continue;
      const fullM = new Map();
      await Promise.all(q.map(f => run(async () => {
        const k = f.size > 512 * MB ? await sampledHash(f.p, f.size) : await hashFile(f.p, f.size, true);
        if (k) (fullM.get(k) || fullM.set(k, []).get(k)).push(f);
      })));
      for (const [k, list] of fullM) if (list.length > 1) groups.push({ k, list });
    }
    ctx.phase('duplicates', ++done, cands.length);
  }));
  // which copy stays: not in Downloads / Desktop / Temp, then the oldest
  const loose = p => /[\\/](downloads|desktop|temp|tmp)[\\/]/i.test(p) ? 1 : 0;
  return groups.map(({ k, list }) => {
    list.sort((a, b) => loose(a.p) - loose(b.p) || a.mtime - b.mtime || a.p.length - b.p.length);
    const [keep, ...extra] = list;
    return {
      id: 'dup:' + k.slice(0, 16), cat: 'dup', title: path.basename(keep.p), safe: false, checked: false,
      note: `${list.length} עותקים זהים. נשאר: ${keep.p}`, keep: keep.p,
      size: keep.size * extra.length, count: extra.length, targets: extra.map(f => f.p), shown: list.map(f => f.p), kind: 'paths',
    };
  }).sort((a, b) => b.size - a.size).slice(0, 300);
}

/* ---------- old installers ---------- */
const cleanName = s => s.toLowerCase().replace(/\.(exe|msi|msix\w*|appx\w*)$/, '').replace(/[-_. ]?(v?\d+(\.\d+)*|setup|installer|install|x64|x86|win(64|32|dows)?|amd64|arm64|full|offline|online|latest|release|portable|stable|beta)\b/g, ' ').replace(/[^a-z0-9\u0590-\u05ff]+/g, ' ').trim();
function installerItems(list, progs) {
  const items = [];
  for (const f of list) {
    const name = cleanName(path.basename(f.p));
    const words = name.split(' ').filter(w => w.length >= 3);
    const hit = words.length && progs.find(pr => { const pn = pr.name.toLowerCase(); return words.slice(0, 2).every(w => pn.includes(w)); });
    const age = Date.now() - f.mtime;
    if (hit && age > 2 * DAY) items.push({ id: 'inst:' + f.p, cat: 'inst', title: path.basename(f.p), note: 'התוכנה כבר מותקנת: ' + hit.name, safe: true, checked: true, size: f.size, count: 1, targets: [f.p], shown: [f.p], kind: 'paths' });
    else if (!hit && age > 90 * DAY) items.push({ id: 'inst:' + f.p, cat: 'inst', title: path.basename(f.p), note: 'לא מצאתי שהתוכנה מותקנת · ' + Math.floor(age / DAY) + ' ימים', safe: false, checked: false, size: f.size, count: 1, targets: [f.p], shown: [f.p], kind: 'paths' });
  }
  return items.sort((a, b) => b.size - a.size);
}

/* ---------- AI models, and which of Elior's tools mention them ---------- */
async function lsDirs(p) { try { return (await fsp.readdir(p, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => path.join(p, d.name)); } catch (_) { return []; } }
async function lsFiles(p, re) { try { return (await fsp.readdir(p, { withFileTypes: true })).filter(d => d.isFile() && re.test(d.name)).map(d => path.join(p, d.name)); } catch (_) { return []; } }
async function aiModels(P) {
  const h = P.home, out = [];
  const add = async (p, title, needle, family) => { const m = await S.measure(p); if (m.size >= 50 * MB) out.push({ p, title, needle: needle.toLowerCase(), family, size: m.size, count: m.count, newest: m.newest }); };
  for (const d of await lsDirs(path.join(h, '.cache', 'huggingface', 'hub'))) {
    const b = path.basename(d); if (!b.startsWith('models--')) continue;
    const id = b.slice(8).replace('--', '/'); await add(d, id, id.split('/').pop(), 'HuggingFace');
  }
  for (const f of await lsFiles(path.join(h, '.cache', 'whisper'), /\.pt$/i)) await add(f, 'Whisper ' + path.basename(f, '.pt'), path.basename(f, '.pt'), 'Whisper');
  for (const f of await lsFiles(path.join(h, '.cache', 'torch', 'hub', 'checkpoints'), /./)) await add(f, path.basename(f), path.basename(f).replace(/\.\w+$/, ''), 'PyTorch');
  for (const d of await lsDirs(path.join(h, '.paddlex', 'official_models'))) await add(d, path.basename(d), path.basename(d), 'PaddleOCR');
  for (const d of await lsDirs(path.join(h, '.paddleocr'))) await add(d, 'PaddleOCR ' + path.basename(d), path.basename(d), 'PaddleOCR');
  for (const pub of await lsDirs(path.join(h, '.lmstudio', 'models'))) for (const d of await lsDirs(pub)) await add(d, path.basename(d), path.basename(d), 'LM Studio');
  if (fs.existsSync(path.join(h, '.ollama', 'models'))) await add(path.join(h, '.ollama', 'models'), 'Ollama', 'ollama', 'Ollama');
  return out;
}
// the places Elior's tools live: installed apps (Local\Programs) and his AI-Projects scripts
async function toolFiles(P, progs = []) {
  const nice = dir => { const b = path.basename(dir).toLowerCase(); const p = progs.find(x => x.loc && path.basename(x.loc).toLowerCase() === b); return p ? p.name : path.basename(dir); };
  const out = [];
  const walk = async (dir, depth, tool) => {
    let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const q = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 5 && !/^(node_modules|\.git|venv|\.venv|site-packages|__pycache__|locales|swiftshader)$/i.test(e.name)) await walk(q, depth + 1, tool); }
      else if (/\.(asar|py|js|json|ya?ml|bat|cmd|ps1|txt|toml|ini|cfg)$/i.test(e.name)) {
        try { const st = await fsp.stat(q); if (st.size < 400 * MB) out.push({ p: q, tool }); } catch (_) {}
      }
    }
  };
  for (const d of await lsDirs(path.join(P.local, 'Programs'))) await walk(d, 0, nice(d));
  for (const d of await lsDirs(path.join(P.home, 'AI-Projects'))) await walk(d, 0, 'AI-Projects\\' + path.basename(d));
  return out;
}
async function whoUses(models, files, ctx) {
  const users = new Map(models.map(m => [m, new Set()]));
  const needles = models.map(m => [m, Buffer.from(m.needle)]);
  let i = 0;
  for (const f of files) {
    if (ctx.cancelled()) break;
    await new Promise(res => {
      const s = fs.createReadStream(f.p, { highWaterMark: 4 * MB }); let tail = Buffer.alloc(0);
      s.on('data', b => { const buf = Buffer.concat([tail, b]).toString('latin1').toLowerCase(); for (const [m, n] of needles) if (!users.get(m).has(f.tool) && buf.includes(n.toString('latin1'))) users.get(m).add(f.tool); tail = b.subarray(Math.max(0, b.length - 200)); });
      s.on('end', res); s.on('error', res);
    });
    ctx.phase('ai', ++i, files.length);
  }
  return models.map(m => {
    const u = [...users.get(m)];
    return {
      id: 'ai:' + m.p, cat: 'ai', title: m.title, safe: false, checked: false, size: m.size, count: m.count, targets: [m.p], shown: [m.p], kind: 'paths',
      users: u, note: (u.length ? 'בשימוש ע״י ' + u.join(', ') : 'לא מצאתי כלי שלך שמשתמש בו') + ' · ' + m.family + (m.newest ? ' · שונה לאחרונה ' + new Date(m.newest).toLocaleDateString('he-IL') : ''),
    };
  }).sort((a, b) => (a.users.length - b.users.length) || (b.size - a.size));
}

/* ---------- Adobe caches, thumbnails, Windows leftovers ---------- */
async function adobeItems(dirs, P) {
  const def = ['Media Cache Files', 'Media Cache', 'Peak Files'].map(n => path.join(P.roaming, 'Adobe', 'Common', n));
  const all = [...new Set([...def, ...dirs].map(d => path.resolve(d)))];
  const items = [];
  for (const d of all) {
    const list = await (async () => { try { return await fsp.readdir(d); } catch (_) { return null; } })();
    if (!list) continue;
    const ents = [];
    for (const n of list) { const q = path.join(d, n); const m = await S.measure(q); if (Date.now() - m.newest > DAY) ents.push({ p: q, ...m }); }
    const size = ents.reduce((a, e) => a + e.size, 0);
    if (size >= MB) items.push({ id: 'adobe:' + d, cat: 'adobe', title: 'מטמון Adobe - ' + path.basename(d), note: 'Premiere / After Effects יבנו אותו מחדש כשצריך', safe: true, checked: true, size, count: ents.length, targets: ents.map(e => e.p), shown: [d], kind: 'paths' });
  }
  return items;
}
async function thumbItems(P) {
  const d = path.join(P.local, 'Microsoft', 'Windows', 'Explorer');
  const files = await lsFiles(d, /^(thumbcache|iconcache)_.*\.db$/i);
  let size = 0; const t = [];
  for (const f of files) { try { const s = (await fsp.stat(f)).size; if (s > 0) { size += s; t.push(f); } } catch (_) {} }
  return size >= MB ? [{ id: 'thumbs', cat: 'thumbs', title: 'מטמון תמונות ממוזערות', note: 'Windows יבנה אותו מחדש. קבצים שסייר הקבצים משתמש בהם עכשיו יישארו', safe: true, checked: true, size, count: t.length, targets: t, shown: [d], kind: 'paths' }] : [];
}
async function adminItems() {
  if (!isWin && !process.env.RECLAIM_WINDIR) return [];
  const win = process.env.RECLAIM_WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const sysDrive = path.parse(win).root;
  const out = [];
  const one = async (id, title, p, note, action) => {
    if (!fs.existsSync(p)) return;
    const m = await S.measure(p, { left: 300000 });
    if (m.size >= 10 * MB) out.push({ id, cat: 'winupd', kind: 'admin', action, title, note, safe: false, checked: false, size: m.size, count: m.count, targets: [], shown: [p] });
  };
  await one('admin:wu', 'קבצי עדכון של Windows שכבר הותקנו', path.join(win, 'SoftwareDistribution', 'Download'), 'Windows מוריד אותם שוב רק אם צריך · דורש אישור מנהל · מחיקה סופית', 'wu');
  await one('admin:old', 'Windows.old - הגרסה הקודמת של Windows', path.join(sysDrive, 'Windows.old'), 'אחרי זה אי אפשר לחזור לגרסה הקודמת · דורש אישור מנהל · מחיקה סופית', 'old');
  await one('admin:font', 'מטמון גופנים של Windows', path.join(win, 'ServiceProfiles', 'LocalService', 'AppData', 'Local', 'FontCache'), 'נבנה מחדש לבד · דורש אישור מנהל', 'font');
  return out;
}
// the commands for the admin prompt (one prompt for everything ticked)
function adminScript(actions) {
  const L = ['$ErrorActionPreference = "SilentlyContinue"'];
  if (actions.includes('wu')) L.push('Stop-Service wuauserv, bits -Force', 'Get-ChildItem "$env:SystemRoot\\SoftwareDistribution\\Download" -Force | Remove-Item -Recurse -Force', 'Start-Service wuauserv, bits');
  if (actions.includes('old')) L.push('$o = "$env:SystemDrive\\Windows.old"', 'if (Test-Path $o) { takeown /F $o /R /A /D Y | Out-Null; icacls $o /grant *S-1-5-32-544:F /T /C /Q | Out-Null; Remove-Item $o -Recurse -Force }');
  if (actions.includes('font')) L.push('Stop-Service FontCache -Force', 'Get-ChildItem "$env:SystemRoot\\ServiceProfiles\\LocalService\\AppData\\Local\\FontCache" -Force | Remove-Item -Recurse -Force', 'Start-Service FontCache');
  return L.join('\r\n');
}

/* ---------- the deep scan ---------- */
async function deepScan(options = {}, hooks = {}) {
  const P = S.paths();
  const prot = (options.protected || []).filter(Boolean);
  const started = Date.now();
  let cancelled = false, lastTick = 0;
  const report = o => hooks.progress && hooks.progress(Object.assign({ files: ctx.files, bytes: ctx.bytes, ms: Date.now() - started }, o));
  const totals = {};
  const ctx = {
    types: {}, list: [],
    home: P.home, sysRoot: process.env.RECLAIM_SYSROOT || (isWin ? path.parse(P.home).root : ''), files: 0, bytes: 0, big: [], installers: [], adobe: [],
    installerDirs: [path.join(P.home, 'Downloads'), path.join(P.home, 'Desktop'), path.join(P.home, 'OneDrive', 'Desktop')],
    totalOf: r => totals[r] || 0,
    cancelled: () => cancelled || (hooks.cancelled && hooks.cancelled()),
    tick: p => { const n = Date.now(); if (n - lastTick > 250) { lastTick = n; report({ phase: 'walk', at: p }); } },
    phase: (phase, i, of) => { const n = Date.now(); if (n - lastTick > 250 || i === of) { lastTick = n; report({ phase, i, of }); } },
  };
  const list = await drives();
  const map = [];
  for (const r of list) {
    try { const s = await fsp.statfs(r); totals[r] = s.blocks * s.bsize; map.push({ root: r, total: s.blocks * s.bsize, free: s.bavail * s.bsize, tree: null }); } catch (_) {}
  }
  for (const d of map) {
    if (ctx.cancelled()) break;
    report({ phase: 'walk', at: d.root });
    ctx.types = {};
    // fast: read the NTFS Master File Table (needs admin - the elevated helper sets options.mft); else walk the folders
    const dev = options.mft ? (options.mftDevice ? options.mftDevice(d.root) : '\\\\.\\' + d.root.slice(0, 2)) : null;
    let m = null;
    if (dev) { try { m = MFT.readMft(dev, { progress: (i, of) => report({ phase: 'mft', at: d.root, i, of }) }); } catch (e) { d.mftError = String(e.message || e); } }
    if (m) { d.tree = fromMft(m, d.root, ctx); d.fast = true; m = null; } else d.tree = await walkDrive(d.root, ctx);
    d.types = ctx.types;
  }
  const notProt = f => !prot.some(r => S.inside(f.p, r));
  const items = [];
  report({ phase: 'duplicates', i: 0, of: 1 });
  items.push(...await duplicates(ctx.big.filter(notProt), ctx));
  const progs = options.progs || await S.installedPrograms();
  items.push(...installerItems(ctx.installers.filter(notProt), progs));
  report({ phase: 'caches' });
  items.push(...await adobeItems(ctx.adobe, P));
  items.push(...await thumbItems(P));
  report({ phase: 'ai', i: 0, of: 1 });
  const models = await aiModels(P);
  if (models.length) items.push(...await whoUses(models, await toolFiles(P, progs), ctx));
  items.push(...await adminItems());
  for (const it of items) it.targets = it.targets.filter(t => !prot.some(r => S.inside(t, r)));
  return { at: Date.now(), ms: Date.now() - started, cancelled: ctx.cancelled(), drives: map, items: items.filter(i => i.kind === 'admin' || i.targets.length), files: ctx.files, bytes: ctx.bytes, list: ctx.list };
}

// one folder, measured live (for the map below the depth the deep scan kept)
async function folderNode(p) {
  let ents; try { ents = await fsp.readdir(p, { withFileTypes: true }); } catch (_) { return { n: path.basename(p), s: 0, c: [] }; }
  const kids = [];
  for (const e of ents) {
    const q = path.join(p, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { const m = await S.measure(q, { left: 200000 }); kids.push({ n: e.name, s: m.size, d: 1, m: 1 }); }
    else if (e.isFile()) { try { const s = (await fsp.lstat(q)).size; if (s >= MB) kids.push({ n: e.name, s, f: 1 }); } catch (_) {} }
  }
  kids.sort((a, b) => b.s - a.s);
  return { n: path.basename(p), s: kids.reduce((a, c) => a + c.s, 0), d: 1, c: kids.slice(0, 60) };
}

// files that were in use: Windows deletes them on the next start, before programs open them
// (MoveFileEx with MOVEFILE_DELAY_UNTIL_REBOOT - needs admin; directories only once empty, so files first, deepest folders last)
function rebootDeleteScript(listFile) {
  return [
    '$ErrorActionPreference = "SilentlyContinue"',
    'Add-Type -Namespace R -Name K -MemberDefinition \'[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool MoveFileEx(string a, string b, int f);\'',
    `$paths = Get-Content -LiteralPath '${listFile.replace(/'/g, "''")}' -Encoding UTF8`,
    '$files = @(); $dirs = @()',
    'foreach ($p in $paths) { if (Test-Path -LiteralPath $p -PathType Container) { $dirs += $p; $files += (Get-ChildItem -LiteralPath $p -Recurse -Force -File).FullName; $dirs += (Get-ChildItem -LiteralPath $p -Recurse -Force -Directory).FullName } elseif (Test-Path -LiteralPath $p) { $files += $p } }',
    '$n = 0; foreach ($f in $files) { if ([R.K]::MoveFileEx($f, [NullString]::Value, 4)) { $n++ } else { Write-Output ("FAIL " + $f + " error " + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) } }',
    'Write-Output ("marked " + $n + " of " + $files.Count + " files")',
    'foreach ($d in ($dirs | Sort-Object Length -Descending)) { [void][R.K]::MoveFileEx($d, [NullString]::Value, 4) }',
    'if ($n -eq 0 -and $files.Count -gt 0) { exit 2 }',
  ].join('\r\n');
}

module.exports = { deepScan, fromMft, walkDrive, folderNode, adminScript, rebootDeleteScript, cleanName, drives };
