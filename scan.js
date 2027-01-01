// Reclaim - finds junk: temp files, crash reports, stuck downloads, caches and leftovers of uninstalled programs.
// Nothing here deletes anything: scan() only measures. Deleting is done by main.js (to the Recycle Bin).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const DAY = 864e5;
const isWin = process.platform === 'win32';

function paths() {
  const e = process.env;
  const home = e.RECLAIM_HOME || os.homedir();
  const local = e.RECLAIM_LOCALAPPDATA || e.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = e.RECLAIM_APPDATA || e.APPDATA || path.join(home, 'AppData', 'Roaming');
  const temp = e.RECLAIM_TEMP || e.TEMP || path.join(local, 'Temp');
  const downloads = e.RECLAIM_DOWNLOADS || path.join(home, 'Downloads');
  const winTemp = e.RECLAIM_WINTEMP || (isWin ? path.join(e.SystemRoot || 'C:\\Windows', 'Temp') : '');
  return { home, local, roaming, temp, downloads, winTemp };
}

const same = (a, b) => isWin ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (p, root) => {
  const a = path.resolve(p), r = path.resolve(root);
  const A = isWin ? a.toLowerCase() : a, R = isWin ? r.toLowerCase() : r;
  return A === R || A.startsWith(R.endsWith(path.sep) ? R : R + path.sep);
};

async function exists(p) { try { await fsp.access(p); return true; } catch (_) { return false; } }

// size of a file or folder (links and junctions are not followed), with its newest change time
async function measure(p, budget = { left: 400000 }) {
  let size = 0, count = 0, newest = 0;
  const walk = async q => {
    if (budget.left-- <= 0) return;
    let st;
    try { st = await fsp.lstat(q); } catch (_) { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let names;
      try { names = await fsp.readdir(q); } catch (_) { return; }
      for (let i = 0; i < names.length; i += 32) await Promise.all(names.slice(i, i + 32).map(n => walk(path.join(q, n))));
    } else if (st.isFile()) { size += st.size; count++; newest = Math.max(newest, st.mtimeMs); }
  };
  await walk(p);
  return { size, count, newest };
}

// the entries of a folder, each measured (for folders whose contents are junk, like Temp)
async function entriesOf(dir, minAgeMs) {
  let names;
  try { names = await fsp.readdir(dir); } catch (_) { return []; }
  const out = [], now = Date.now(), budget = { left: 600000 };
  for (let i = 0; i < names.length; i += 16) {
    const part = await Promise.all(names.slice(i, i + 16).map(async n => {
      const p = path.join(dir, n);
      const m = await measure(p, budget);
      return { path: p, ...m };
    }));
    for (const e of part) if (!minAgeMs || now - e.newest >= minAgeMs) out.push(e);
  }
  return out;
}

const sum = list => list.reduce((a, e) => a + e.size, 0);
const cnt = list => list.reduce((a, e) => a + Math.max(1, e.count), 0);

function item(o) {
  return Object.assign({ safe: true, checked: true, note: '', targets: [], kind: 'paths' }, o);
}

/* ---------- installed programs (from the Windows uninstall list) ---------- */
function regQuery(key) {
  return new Promise(res => {
    if (!isWin) return res('');
    execFile('reg', ['query', key, '/s'], { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (_e, out) => res(out || ''));
  });
}
async function installedPrograms() {
  if (process.env.RECLAIM_INSTALLED) return JSON.parse(process.env.RECLAIM_INSTALLED);
  const keys = [
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const progs = [];
  for (const k of keys) {
    const txt = await regQuery(k);
    let cur = null;
    for (const line of txt.split(/\r?\n/)) {
      if (/^HKEY_/i.test(line)) { cur = {}; progs.push(cur); continue; }
      const m = line.match(/^\s+(DisplayName|Publisher|InstallLocation|DisplayIcon|UninstallString)\s+REG_\w+\s+(.*)$/);
      if (m && cur) cur[m[1]] = m[2].trim();
    }
  }
  return progs.filter(p => p.DisplayName).map(p => ({
    name: p.DisplayName, publisher: p.Publisher || '',
    loc: (p.InstallLocation || '').replace(/^"|"$/g, ''),
    exe: ((p.DisplayIcon || p.UninstallString || '').match(/^"?([^",]+?\.exe)/i) || [])[1] || '',
  }));
}

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\u0590-\u05ff]/g, '');
const stem = s => norm(s).replace(/(updater|update|installer|setup|launcher|desktop|app|data|cache|files)$/g, '');

// apps whose data lives under other names than the app (Elior 16.12: LM Studio, Ollama)
const KNOWN = [
  { app: 'LM Studio', match: /lm ?studio/i, dirs: ['home:.lmstudio', 'home:.cache/lm-studio', 'local:lm-studio-updater', 'roaming:LM Studio'] },
  { app: 'Ollama', match: /^ollama/i, dirs: ['home:.ollama', 'local:Ollama', 'local:Programs/Ollama'] },
  { app: 'GPT4All', match: /gpt4all/i, dirs: ['home:.cache/gpt4all', 'local:nomic.ai'] },
  { app: 'Jan', match: /^jan$/i, dirs: ['roaming:Jan', 'home:jan'] },
  { app: 'Docker Desktop', match: /docker/i, dirs: ['local:Docker', 'roaming:Docker', 'home:.docker'] },
  { app: 'Android Studio', match: /android studio/i, dirs: ['local:Google/AndroidStudio', 'home:.android/avd', 'local:Android/Sdk'] },
  { app: 'Unity', match: /unity/i, dirs: ['local:Unity', 'roaming:Unity'] },
  { app: 'Epic Games', match: /epic games/i, dirs: ['local:EpicGamesLauncher'] },
  { app: 'Zoom', match: /^zoom/i, dirs: ['roaming:Zoom'] },
  { app: 'Discord', match: /^discord/i, dirs: ['local:Discord', 'roaming:discord'] },
  { app: 'Spotify', match: /^spotify/i, dirs: ['local:Spotify', 'roaming:Spotify'] },
];

// folders that belong to Windows or to things that are never "a program" - never suggested
const NEVER = new Set(['microsoft', 'packages', 'temp', 'programs', 'crashdumps', 'npmcache', 'pip', 'd3dscache', 'connecteddevicesplatform',
  'comms', 'publishers', 'virtualstore', 'squirreltemp', 'history', 'fontcache', 'iconcache', 'windows', 'elevateddiagnostics',
  'placeholdertilelogofolder', 'peerdistrepub', 'packagecache', 'google', 'mozilla', 'nvidia', 'nvidiacorporation', 'intel', 'amd',
  'apple', 'applecomputer', 'adobe', 'claude', 'claudenative', 'anthropic', 'reclaim', 'common', 'cache', 'logs', 'log', 'tmp',
  'microsoftedge', 'edge', 'onedrive', 'teams', 'windowsapps', 'mapdata', 'identities', 'sun', 'oracle', 'java', 'python', 'npm',
  'nodejs', 'git', 'github', 'githubdesktop', 'electron', 'pnpm', 'yarn', 'uv', 'pypa', 'jedi', 'realtek', 'asus', 'asusvivobook',
  'lenovo', 'dell', 'hp', 'nuget', 'dotnet', 'sentry', 'crashpad', 'gamedvr', 'nvidiacorp', 'conda', 'continuum', 'lnv', 'tsh']);

// a folder is "of" an installed program when their names overlap
function belongsTo(folderName, progs) {
  const f = stem(folderName);
  if (f.length < 3) return true; // too short to judge - never suggest it
  for (const p of progs) {
    for (const s of [p.name, p.publisher, path.basename(p.loc || ''), path.basename(path.dirname(p.exe || '')), path.basename(p.exe || '', '.exe')]) {
      const n = stem(s);
      if (n.length >= 3 && (n.includes(f) || f.includes(n))) return true;
      const first = norm(String(s || '').split(/\s+/)[0]);
      if (first.length >= 4 && f.startsWith(first)) return true;
    }
  }
  return false;
}

async function leftovers(P, progs, opt) {
  const found = [], seen = new Set();
  const base = { home: P.home, local: P.local, roaming: P.roaming };
  for (const k of KNOWN) {
    if (progs.some(p => k.match.test(p.name))) continue;
    const dirs = [];
    for (const d of k.dirs) {
      const [root, rel] = d.split(':');
      const p = path.join(base[root], ...rel.split('/'));
      if (await exists(p)) dirs.push(p);
    }
    if (!dirs.length) continue;
    const ms = await Promise.all(dirs.map(d => measure(d)));
    const size = ms.reduce((a, m) => a + m.size, 0);
    dirs.forEach(d => seen.add(d.toLowerCase()));
    if (size < 1024 * 1024) continue;
    found.push(item({
      id: 'left:' + k.app, cat: 'left', title: k.app, sub: 'התוכנה לא מותקנת', safe: false, checked: false,
      note: 'נמצאו ' + dirs.length + (dirs.length === 1 ? ' תיקייה' : ' תיקיות') + ' של תוכנה שלא מותקנת',
      size, count: ms.reduce((a, m) => a + m.count, 0), targets: dirs, shown: dirs,
    }));
  }
  // any other big, untouched folder whose name matches no installed program
  const minSize = opt.leftMinMB * 1024 * 1024, idleMs = opt.leftIdleDays * DAY;
  for (const root of [P.local, P.roaming, path.join(P.local, 'Programs')]) {
    let names = [];
    try { names = await fsp.readdir(root, { withFileTypes: true }); } catch (_) { continue; }
    for (const d of names) {
      if (!d.isDirectory()) continue;
      const p = path.join(root, d.name);
      if (seen.has(p.toLowerCase()) || NEVER.has(norm(d.name)) || NEVER.has(stem(d.name))) continue;
      if (same(p, P.temp) || same(p, path.join(P.local, 'Programs'))) continue;
      if (belongsTo(d.name, progs)) continue;
      const m = await measure(p, { left: 150000 });
      if (m.size < minSize || Date.now() - m.newest < idleMs) continue;
      found.push(item({
        id: 'left:' + p, cat: 'left', title: d.name, sub: 'לא נמצאה תוכנה מותקנת בשם הזה', safe: false, checked: false,
        note: 'לא השתנה ' + Math.floor((Date.now() - m.newest) / DAY) + ' ימים', size: m.size, count: m.count, targets: [p], shown: [p],
      }));
    }
  }
  return found;
}

/* ---------- Recycle Bin ---------- */
function ps(cmd) {
  return new Promise(res => {
    if (!isWin) return res('');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => res(String(out || '').trim()));
  });
}
async function recycleBinSize() {
  if (process.env.RECLAIM_BIN) return { size: Number(process.env.RECLAIM_BIN), count: 1 };
  const out = await ps('$b=(New-Object -ComObject Shell.Application).NameSpace(10); $s=0; $n=0; foreach($i in $b.Items()){ $s+=$i.Size; $n++ }; "$s $n"');
  const [s, n] = out.split(/\s+/).map(Number);
  return { size: s || 0, count: n || 0 };
}
// How big an item each drive's Recycle Bin takes, in bytes. An item above that is NOT refused by Windows - it is erased for good,
// so Reclaim has to know before it asks. 0 = no Recycle Bin there (network / removable drive, or "delete immediately" is set).
async function binLimits(paths) {
  const out = {};
  const drives = [...new Set((paths || []).map(p => path.parse(p).root.toUpperCase()))];
  if (process.platform !== 'win32') { for (const d of drives) out[d] = Infinity; return out; }
  for (const d of drives) out[d] = 0;
  const letters = drives.filter(d => /^[A-Z]:\\$/.test(d)).map(d => d[0]);
  if (!letters.length) return out;
  const t = await ps(`$no = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer' -Name NoRecycleFiles -ErrorAction SilentlyContinue).NoRecycleFiles
foreach ($l in '${letters.join("','")}') {
  $d = New-Object IO.DriveInfo $l; if ($no -or $d.DriveType -ne 'Fixed' -or -not $d.IsReady) { "$l 0"; continue }
  $g = ([regex]'\\{[0-9a-f-]+\\}').Match((mountvol "$($l):" /L)).Value
  $k = Get-ItemProperty "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$g" -ErrorAction SilentlyContinue
  if ($k.NukeOnDelete) { "$l 0" } elseif ($k.MaxCapacity -ne $null) { "$l $([int64]$k.MaxCapacity * 1MB)" } else { "$l $([int64]($d.TotalSize * 0.05))" } }`);
  for (const m of String(t || '').matchAll(/^([A-Z]) (\d+)\s*$/gm)) out[m[1] + ':\\'] = +m[2];
  return out;
}
async function emptyRecycleBin() { await ps('Clear-RecycleBin -Force -ErrorAction SilentlyContinue'); }

/* ---------- the scan ---------- */
const DEFAULTS = { tempMinAgeHours: 24, stuckMinAgeHours: 24, leftMinMB: 100, leftIdleDays: 30, protected: [] };

async function scan(options = {}) {
  const opt = Object.assign({}, DEFAULTS, options);
  const P = paths();
  const items = [];
  const tempAge = opt.tempMinAgeHours * 3600e3;

  // Temp (only what nothing touched for a day - files in use are skipped anyway)
  const tempDirs = [P.temp];
  if (P.winTemp && !same(P.winTemp, P.temp)) tempDirs.push(P.winTemp);
  for (const [i, dir] of tempDirs.entries()) {
    const list = await entriesOf(dir, tempAge);
    if (list.length) items.push(item({
      id: 'temp:' + i, cat: 'temp', title: i ? 'קבצים זמניים של המערכת' : 'קבצים זמניים של Windows', sub: dir,
      size: sum(list), count: cnt(list), targets: list.map(e => e.path), shown: [dir],
    }));
  }

  // stuck downloads (a download that never finished: .tmp/.crdownload/.partial/... untouched for a day)
  const STUCK = /\.(tmp|crdownload|partial|part|download|opdownload|!ut|aria2)$|-partial(-\d+)?$/i;
  try {
    const now = Date.now(), list = [];
    for (const d of await fsp.readdir(P.downloads, { withFileTypes: true })) {
      if (!STUCK.test(d.name)) continue;
      const p = path.join(P.downloads, d.name);
      const m = await measure(p);
      if (now - m.newest >= opt.stuckMinAgeHours * 3600e3 && m.size > 0) list.push({ path: p, ...m });
    }
    if (list.length) items.push(item({
      id: 'stuck', cat: 'temp', title: list.length === 1 ? 'הורדה שנתקעה' : list.length + ' הורדות שנתקעו',
      sub: list.length === 1 ? list[0].path : P.downloads, size: sum(list), count: list.length, targets: list.map(e => e.path), shown: list.map(e => e.path),
    }));
  } catch (_) {}

  // caches that rebuild themselves
  for (const [id, title, rel] of [['npm', 'מטמון npm', 'npm-cache'], ['pip', 'מטמון pip', 'pip/Cache']]) {
    const dir = path.join(P.local, ...rel.split('/'));
    const list = await entriesOf(dir, 0);
    if (sum(list) > 0) items.push(item({ id: 'cache:' + id, cat: 'temp', title, sub: dir, size: sum(list), count: cnt(list), targets: list.map(e => e.path), shown: [dir] }));
  }

  // crash reports
  const crashDirs = [path.join(P.local, 'CrashDumps'), path.join(P.local, 'Microsoft', 'Windows', 'WER', 'ReportArchive'), path.join(P.local, 'Microsoft', 'Windows', 'WER', 'ReportQueue')];
  const crash = [];
  for (const d of crashDirs) crash.push(...await entriesOf(d, 0));
  if (crash.length) items.push(item({
    id: 'crash', cat: 'crash', title: 'דוחות קריסה', sub: crashDirs[0], size: sum(crash), count: crash.length, targets: crash.map(e => e.path), shown: crashDirs,
  }));

  // leftovers of uninstalled programs
  const progs = await installedPrograms();
  items.push(...await leftovers(P, progs, opt));

  // Recycle Bin - deleting from it is final, so it is never ticked by itself
  const bin = await recycleBinSize();
  if (bin && bin.size > 0) items.push(item({
    id: 'bin', cat: 'temp', kind: 'bin', title: 'סל המחזור', sub: 'ריקון סופי - אי אפשר לשחזר', safe: false, checked: false, size: bin.size, count: bin.count,
  }));

  // protected folders: nothing inside them is ever touched
  const prot = (opt.protected || []).filter(Boolean);
  for (const it of items) {
    if (!it.targets.length) continue;
    const before = it.targets.length;
    it.targets = it.targets.filter(t => !prot.some(r => inside(t, r) || inside(r, t)));
    if (it.targets.length !== before) {
      it.protectedSkipped = before - it.targets.length;
      const kept = await Promise.all(it.targets.map(t => measure(t)));
      it.size = kept.reduce((a, m) => a + m.size, 0);
    }
  }
  const out = items.filter(it => it.kind === 'bin' || (it.targets.length && it.size >= (opt.minItemBytes != null ? opt.minItemBytes : 1024 * 1024))); // under 1MB is not worth a button
  return { at: Date.now(), items: out, disk: await disk() };
}

async function disk() {
  const root = process.env.RECLAIM_DISK || (isWin ? (process.env.SystemDrive || 'C:') + '\\' : '/');
  try {
    const s = await fsp.statfs(root);
    return { root, free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch (_) { return { root, free: 0, total: 0 }; }
}

module.exports = { scan, disk, binLimits, emptyRecycleBin, measure, inside, paths, belongsTo, installedPrograms, DEFAULTS };
