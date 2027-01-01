// Reclaim - Electron main: window, tray with free space, weekly scan, low-space alert, cleaning to the Recycle Bin,
// phone notifications (ntfy) and the phone remote (remote.js), self-update from GitHub releases.
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, shell, dialog, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const S = require('./scan');
const D = require('./deep');
const DF = require('./defender');
const C = require('./clean');
const { execFile } = require('child_process');
const os = require('os');

// ---- elevated helper: `Reclaim.exe --reclaim-mft <job.json>` runs the deep scan with the fast MFT read, then exits ----
const mftJob = process.argv.indexOf('--reclaim-mft');
if (mftJob > 0) {
  const job = JSON.parse(fs.readFileSync(process.argv[mftJob + 1], 'utf8'));
  app.setPath('userData', path.join(path.dirname(job.out), 'reclaim-helper')); // never share the main app's profile
  Object.assign(process.env, job.env); // the same profile paths as the app that asked (UAC may be another account)
  let last = 0;
  require('./deep').deepScan(Object.assign({}, job.options, { mft: true }), {
    progress: p => { const n = Date.now(); if (n - last > 300) { last = n; try { fs.writeFileSync(job.progress, JSON.stringify(p)); } catch (_) {} } },
    cancelled: () => fs.existsSync(job.cancel),
  }).then(r => { fs.writeFileSync(job.out + '.part', JSON.stringify(r)); fs.renameSync(job.out + '.part', job.out); app.exit(0); },
    e => { try { fs.writeFileSync(job.out + '.err', String(e && e.stack || e)); } catch (_) {} app.exit(1); });
} else
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('il.eliorsasi.reclaim');

const dataDir = () => app.getPath('userData');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), f), 'utf8')); } catch (_) { return d; } };
const writeJson = (f, v) => { try { fs.mkdirSync(dataDir(), { recursive: true }); const p = path.join(dataDir(), f); fs.writeFileSync(p + '.part', JSON.stringify(v, null, 1)); fs.renameSync(p + '.part', p); } catch (_) {} }; // through .part: a full disk never leaves a broken file

const DEF = { fastScan: true, protected: [], weekly: true, weeklyDay: 0, weeklyHour: 10, lowOn: true, lowGB: 20, ntfy: '', login: true, remote: true, tempMinAgeHours: 24 };
let settings = Object.assign({}, DEF, readJson('settings.json', {}));
let last = readJson('last-scan.json', null);
let deep = readJson('last-deep.json', null); // { at, items, drives:[{root,total,free,tree}] }
let deepRun = null, deepStop = false;
let locked = readJson('locked.json', []); // targets that were in use at the last clean
let nobin = readJson('nobin.json', []); // [{p,size}] - Windows could not put them in the Recycle Bin
let cleanLog = readJson('clean-log.json', []); // why items stayed, newest first
let history = readJson('history.json', []);
let win = null, tray = null, quitting = false, scanning = null, cleaning = false, remote = null;
const ICONS = path.join(__dirname, 'build', 'icons');
const hidden = process.argv.includes('--hidden');

const GB = 1024 ** 3;
const fmt = b => b >= GB ? (b / GB).toFixed(b >= 10 * GB ? 0 : 1) + 'GB' : b >= 1024 ** 2 ? Math.round(b / 1024 ** 2) + 'MB' : Math.max(0, Math.round(b / 1024)) + 'KB';

function send(ch, v) { if (win && !win.isDestroyed()) win.webContents.send(ch, v); }

function createWindow() {
  const wa = screen.getPrimaryDisplay().workAreaSize; // never bigger than the screen
  win = new BrowserWindow({
    width: Math.min(1180, wa.width - 40), height: Math.min(780, wa.height - 40), minWidth: Math.min(820, wa.width), minHeight: Math.min(560, wa.height), show: !hidden, backgroundColor: '#0c0e1c',
    title: 'Reclaim', icon: path.join(ICONS, 'app.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  const t = String(process.env.RECLAIM_SHOW_TAB || '').replace(/[^a-z]/g, ''); // tests: open a tab
  if (t) win.webContents.once('did-finish-load', () => setTimeout(() => win.webContents.executeJavaScript(`document.querySelector('nav button[data-tab="${t}"]').click()`).catch(() => {}), 1500));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
}
function show() { if (!win) createWindow(); win.show(); win.focus(); }

/* ---------- tray: free space next to the clock ---------- */
const trayImg = low => nativeImage.createFromPath(path.join(ICONS, low ? 'tray-low.png' : 'tray.png'));
async function refreshTray() {
  const d = await S.disk();
  if (!tray) return d;
  const low = settings.lowOn && d.free < settings.lowGB * GB;
  tray.setImage(trayImg(low));
  tray.setToolTip(`Reclaim · פנוי ${fmt(d.free)} מתוך ${fmt(d.total)}` + (low ? ' · המקום נמוך' : ''));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `פנוי ${fmt(d.free)}`, enabled: false },
    { type: 'separator' },
    { label: 'פתח את Reclaim', click: show },
    { label: 'סרוק עכשיו', click: () => { show(); runScan('manual'); } },
    { type: 'separator' },
    { label: 'יציאה', click: () => { quitting = true; app.quit(); } },
  ]));
  send('disk', d);
  return d;
}

/* ---------- phone notifications through ntfy (free app) ---------- */
function push(title, message, tags) {
  const topic = settings.ntfy;
  if (!topic || !/^[\w-]{6,64}$/.test(topic)) return Promise.resolve(false);
  return new Promise(res => {
    const data = Buffer.from(JSON.stringify({ topic, title, message, tags: tags || ['broom'] }));
    const req = https.request({ hostname: 'ntfy.sh', path: '/', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length }, timeout: 10000 }, r => { r.resume(); res(r.statusCode < 300); });
    req.on('error', () => res(false)); req.on('timeout', () => { req.destroy(); res(false); });
    req.end(data);
  });
}
function notify(title, body) {
  try { const n = new Notification({ title, body, icon: path.join(ICONS, 'app.png') }); n.on('click', show); n.show(); } catch (_) {}
}

/* ---------- scan ---------- */
function summary(r) {
  const cats = { temp: 0, crash: 0, left: 0 }, safe = { temp: 0, crash: 0, left: 0 };
  for (const it of r.items) { if (it.kind === 'bin') continue; cats[it.cat] += it.size; if (it.safe) safe[it.cat] += it.size; }
  return { cats, safe, total: cats.temp + cats.crash + cats.left, safeTotal: safe.temp + safe.crash + safe.left };
}
function runScan(why) {
  if (scanning) return scanning;
  send('scan:busy', true);
  scanning = S.scan(settings).then(r => {
    last = Object.assign(r, { why, sum: summary(r) });
    writeJson('last-scan.json', last);
    if (why === 'weekly') {
      settings.lastWeekly = Date.now(); writeJson('settings.json', settings);
      if (last.sum.total > 0) {
        const t = 'Reclaim · נמצאו ' + fmt(last.sum.total) + ' לניקוי';
        const b = `בטוח למחוק: ${fmt(last.sum.safeTotal)}. פנוי בדיסק: ${fmt(r.disk.free)}.`;
        notify(t, b); push(t, b);
      }
    }
    send('scan:done', last); remote && remote.changed();
    return last;
  }).catch(e => { send('scan:error', String(e && e.message || e)); return last; })
    .finally(() => { scanning = null; send('scan:busy', false); refreshTray(); });
  return scanning;
}

/* ---------- clean: to the Recycle Bin (the bin itself is emptied only when ticked; Adobe cache can be erased directly when asked to) ---------- */
let cleanProg = null, cleanStop = null;
const allItems = () => ((last && last.items) || []).concat((deep && deep.items) || []);
const logProblems = list => { if (list.length) { cleanLog = list.slice().reverse().concat(cleanLog).slice(0, 500); writeJson('clean-log.json', cleanLog); } };
// one run of the engine with everything around it: live progress, a journal on disk (so a run that was cut off is known), log, history
async function runJobs(jobs, extra) {
  let sent = 0, saved = 0, cur = null;
  const started = Date.now();
  const report = r => {
    cur = r; const n = Date.now();
    cleanProg = { done: r.done, of: r.of, bytes: r.moved + r.erased, failed: r.failed, at: r.at, wait: Math.round((n - r.since) / 1000) };
    if (n - sent > 200 || r.done === r.of) { sent = n; send('clean:progress', cleanProg); }
    if (n - saved > 1000) { saved = n; writeJson('clean-run.json', { at: started, of: r.of, done: r.done, moved: r.moved, erased: r.erased, failed: r.failed, current: r.at }); }
  };
  const lim = await S.binLimits(jobs.filter(j => !j.erase).map(j => j.p));
  const beat = setInterval(() => cur && report(cur), 1000); // keeps counting when one item takes long
  let r;
  try {
    r = await C.run(jobs, { trash: p => shell.trashItem(p), measure: p => S.measure(p), binLimit: p => lim[path.parse(p).root.toUpperCase()] || 0, progress: report, isProtected, stop: new Promise(res => { cleanStop = res; }) });
  } finally { clearInterval(beat); cleanStop = null; cleanProg = null; try { fs.unlinkSync(path.join(dataDir(), 'clean-run.json')); } catch (_) {} }
  logProblems(r.problems);
  const keep = w => r.problems.filter(x => w.includes(x.why) && C.exists(x.p));
  locked = [...new Set((extra && extra.keepLists ? locked : []).concat(keep(['busy', 'denied']).map(x => x.p)))].filter(C.exists); writeJson('locked.json', locked);
  nobin = (extra && extra.keepLists ? nobin : []).concat(keep(['nobin']).map(x => ({ p: x.p, size: x.size }))).filter(x => C.exists(x.p)); writeJson('nobin.json', nobin);
  return r;
}
function addHistory(rec) { history.unshift(rec); history = history.slice(0, 200); writeJson('history.json', history); }
// what the deep scan found and is now gone leaves its list (the deep scan is not re-run by itself)
async function tidyDeep(ids, adminResult) {
  if (!deep) return;
  const items = [];
  for (const it of deep.items) {
    if (it.kind === 'admin') { if (!(adminResult === 'ok' && ids.has(it.id))) items.push(it); continue; }
    const left = it.targets.filter(C.exists);
    if (!left.length) continue;
    if (left.length !== it.targets.length) { it.targets = left; it.count = left.length; it.size = 0; for (const t of left) it.size += (await S.measure(t)).size; }
    items.push(it);
  }
  deep.items = items; writeJson('last-deep.json', deep); send('deep:done', deepSummary());
}
async function clean(ids, opts) {
  if (cleaning) return { ok: false, err: 'כבר מנקה' };
  if (!last) return { ok: false, err: 'צריך לסרוק קודם' };
  cleaning = true; send('clean:busy', true);
  const want = new Set(ids || []), erase = !!(opts && opts.eraseAdobe);
  const rec = { at: Date.now(), moved: 0, erased: 0, failed: 0, emptied: false, admin: null, freed: 0, locked: 0, nobin: 0, stopped: false };
  try {
    const before = (await S.disk()).free;
    const chosen = allItems().filter(it => want.has(it.id));
    const admin = chosen.filter(it => it.kind === 'admin');
    if (admin.length) rec.admin = await runAdmin(admin.map(it => it.action));
    if (chosen.some(it => it.kind === 'bin')) { await S.emptyRecycleBin(); rec.emptied = true; }
    const jobs = [];
    for (const it of chosen) if (it.kind !== 'admin' && it.kind !== 'bin') for (const p of it.targets) jobs.push({ p, erase: erase && it.cat === 'adobe' });
    const r = await runJobs(jobs);
    Object.assign(rec, { moved: r.moved, erased: r.erased, failed: r.failed, stopped: r.stopped, done: r.done, of: r.of, locked: locked.length, nobin: nobin.length, nobinSize: nobin.reduce((a, x) => a + x.size, 0) });
    rec.freed = Math.max(0, (await S.disk()).free - before);
    await tidyDeep(want, rec.admin);
  } catch (e) {
    rec.err = String((e && e.message) || e);
    logProblems([{ at: Date.now(), p: '', why: 'other', code: (e && e.code) || '', msg: rec.err, size: 0 }]);
  } finally { cleaning = false; send('clean:busy', false); }
  addHistory(rec);
  await runScan('after-clean');
  return rec.err ? { ok: false, err: 'הניקוי נכשל: ' + rec.err } : Object.assign({ ok: true }, rec);
}
// items Windows could not put in the Recycle Bin: erased for good, only after a yes (a dialog here, a confirm on the phone page)
async function eraseNobin() {
  if (cleaning) return { ok: false, err: 'כבר מנקה' };
  const list = nobin.filter(x => C.exists(x.p));
  if (!list.length) return { ok: false, err: 'אין מה למחוק' };
  cleaning = true; send('clean:busy', true);
  const rec = { at: Date.now(), moved: 0, erased: 0, failed: 0, emptied: false, admin: null, freed: 0, locked: 0, nobin: 0 };
  try {
    const before = (await S.disk()).free;
    const r = await runJobs(list.map(x => ({ p: x.p, erase: true })), { keepLists: true });
    Object.assign(rec, { erased: r.erased, failed: r.failed, stopped: r.stopped, done: r.done, of: r.of, locked: locked.length, nobin: nobin.length });
    rec.freed = Math.max(0, (await S.disk()).free - before);
    await tidyDeep(new Set(), null);
  } catch (e) { rec.err = String((e && e.message) || e); } finally { cleaning = false; send('clean:busy', false); }
  addHistory(rec);
  await runScan('after-clean');
  return rec.err ? { ok: false, err: 'המחיקה נכשלה: ' + rec.err } : Object.assign({ ok: true }, rec);
}
// a journal left on disk means the last run never finished (closed, crashed, power cut)
function recoverCut() {
  const j = readJson('clean-run.json', null); if (!j) return;
  addHistory({ at: j.at, moved: j.moved || 0, erased: j.erased || 0, failed: j.failed || 0, done: j.done, of: j.of, emptied: false, freed: 0, cut: true });
  logProblems([{ at: j.at, p: j.current || '', why: 'cut', code: '', msg: `${j.done} / ${j.of}`, size: 0 }]);
  try { fs.unlinkSync(path.join(dataDir(), 'clean-run.json')); } catch (_) {}
}

/* ---------- deep scan (button only) ---------- */
function deepSummary() { return deep ? { at: deep.at, ms: deep.ms, cancelled: deep.cancelled, files: deep.files, items: deep.items, drives: deep.drives.map(d => ({ root: d.root, total: d.total, free: d.free, fast: !!d.fast, folder: !!d.folder })) } : null; }
let fileList = readJson('last-files.json', []); // files ≥1MB from the last deep scan, for "the biggest files" + search
function finishDeep(r) {
  fileList = r.list || []; delete r.list; writeJson('last-files.json', fileList);
  deep = r; writeJson('last-deep.json', deep);
  if (!r.cancelled) { const sz = r.items.reduce((a, i) => a + i.size, 0); notify('הסריקה העמוקה הסתיימה', `נמצאו ${fmt(sz)} שאפשר לבדוק.` + (r.drives.some(d => d.fast) ? ` · ${Math.round(r.ms / 1000)} שניות` : '')); }
  send('deep:done', deepSummary()); return deepSummary();
}
// the fast scan reads the disk itself, which Windows allows only to an admin: one UAC prompt, then a helper copy of Reclaim does the work
async function deepViaHelper() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reclaim-job-'));
  const job = { out: path.join(dir, 'out.json'), progress: path.join(dir, 'progress.json'), cancel: path.join(dir, 'cancel'),
    env: (({ home, local, roaming, temp, downloads }) => ({ RECLAIM_HOME: home, RECLAIM_LOCALAPPDATA: local, RECLAIM_APPDATA: roaming, RECLAIM_TEMP: temp, RECLAIM_DOWNLOADS: downloads }))(S.paths()),
    options: { protected: settings.protected, progs: await S.installedPrograms() } };
  const jf = path.join(dir, 'job.json'); fs.writeFileSync(jf, JSON.stringify(job));
  const args = (app.isPackaged ? [] : [app.getAppPath()]).concat(['--reclaim-mft', jf]).map(a => "'" + a.replace(/'/g, "''") + "'").join(',');
  const cmd = `try { $p = Start-Process -FilePath '${process.execPath.replace(/'/g, "''")}' -ArgumentList ${args} -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode } catch { exit 1223 }`;
  const poll = setInterval(() => { try { send('deep:progress', JSON.parse(fs.readFileSync(job.progress, 'utf8'))); } catch (_) {} if (deepStop) try { fs.writeFileSync(job.cancel, '1'); } catch (_) {} }, 400);
  const code = await new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 4 * 3600e3 }, e => res(e ? e.code : 0)));
  clearInterval(poll);
  let r = null; try { r = JSON.parse(fs.readFileSync(job.out, 'utf8')); } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  return { r, declined: code === 1223 };
}
function runDeep() {
  if (deepRun) return deepRun;
  deepStop = false; send('deep:busy', true); remote && remote.changed();
  deepRun = (async () => {
    if (process.platform === 'win32' && settings.fastScan !== false) {
      const h = await deepViaHelper();
      if (h.r) return finishDeep(h.r);
      if (deepStop) return deepSummary();
      send('deep:progress', { phase: 'walk', at: h.declined ? 'לא אושרה הרשאת מנהל - סורק בדרך הרגילה (איטית יותר)' : 'הסריקה המהירה לא הצליחה - סורק בדרך הרגילה' });
    }
    return finishDeep(await D.deepScan(Object.assign({}, settings), { progress: p => send('deep:progress', p), cancelled: () => deepStop }));
  })().catch(e => { send('scan:error', String(e && e.message || e)); return deepSummary(); })
    .finally(() => { deepRun = null; send('deep:busy', false); refreshTray(); });
  return deepRun;
}
// Windows update leftovers and the font cache need an admin prompt (UAC) - one prompt for all of them
function runAdmin(actions, script) {
  const file = path.join(os.tmpdir(), 'reclaim-admin.ps1');
  fs.writeFileSync(file, '\ufeff' + (script || D.adminScript(actions)), 'utf8');
  const cmd = `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','"${file}"'; exit $p.ExitCode } catch { exit 1223 }`;
  return new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 30 * 60e3 }, e => {
    try { fs.unlinkSync(file); } catch (_) {}
    res(!e ? 'ok' : e.code === 1223 ? 'declined' : e.code === 2 ? 'code2' : 'failed');
  }));
}

/* ---------- weekly scan + low-space alert ---------- */
let lowWarned = false;
async function tick() {
  const d = await refreshTray();
  if (settings.lowOn && d.total) {
    if (d.free < settings.lowGB * GB && !lowWarned) {
      lowWarned = true;
      const t = 'המקום במחשב נמוך', b = `נשארו ${fmt(d.free)} פנויים בדיסק ${d.root.replace(/\\$/, '')}. פתח את Reclaim כדי לפנות מקום.`;
      notify(t, b); push(t, b, ['warning']);
    } else if (d.free > (settings.lowGB + 5) * GB) lowWarned = false;
  }
  if (settings.weekly) {
    const now = new Date(), due = new Date(now);
    due.setHours(settings.weeklyHour, 0, 0, 0);
    due.setDate(now.getDate() - ((now.getDay() - settings.weeklyDay + 7) % 7));
    if (due > now) due.setDate(due.getDate() - 7);
    if ((settings.lastWeekly || 0) < due.getTime()) runScan('weekly'); // also catches a scan missed while the PC was off
  }
}
function nextWeekly() {
  const now = new Date(), n = new Date(now);
  n.setHours(settings.weeklyHour, 0, 0, 0);
  n.setDate(now.getDate() + ((settings.weeklyDay - now.getDay() + 7) % 7));
  if (n <= now) n.setDate(n.getDate() + 7);
  return n.getTime();
}

/* ---------- IPC ---------- */
ipcMain.handle('state', async () => ({ settings, last, deep: deepSummary(), deepRunning: !!deepRun, locked: locked.filter(t => fs.existsSync(t)).length, nobin: nobin.filter(x => C.exists(x.p)), cleanProg, log: cleanLog.slice(0, 60).map(x => Object.assign({ text: C.WHY[x.why] || C.WHY.other }, x)), history: history.slice(0, 30), disk: await S.disk(), scanning: !!scanning, cleaning, next: nextWeekly(), version: app.getVersion(), remote: remote ? await remote.info() : null }));
ipcMain.handle('scan', () => runScan('manual'));
ipcMain.handle('deep:start', () => { runDeep(); return true; });
ipcMain.handle('deep:cancel', () => { deepStop = true; return true; });
ipcMain.handle('map:get', () => deep ? deep.drives : null);
/* ---------- protection: Microsoft Defender (defender.js) ---------- */
let defBusy = null;
ipcMain.handle('def:status', async () => ({ status: await DF.status(), threats: await DF.threats(), busy: defBusy }));
ipcMain.handle('def:run', async (_e, what) => {
  if (!DF.ARGS[what] || defBusy) return { ok: false };
  defBusy = what; send('def:busy', what);
  try {
    let code = await DF.run(DF.ARGS[what], what === 'full' ? 6 * 3600e3 : 3600e3);
    let res = code === 0 ? 'ok' : code === 2 ? 'code2' : null;
    if (res === null) res = await runAdmin(null, DF.adminCmd(what)); // the docs ask for an elevated run - one admin prompt
    const threats = await DF.threats();
    const active = threats.filter(t => t.active);
    if (what !== 'update') {
      const t = res === 'ok' ? 'הסריקה הסתיימה - לא נמצאו איומים' : res === 'code2' ? 'הסריקה מצאה משהו שצריך לטפל בו' : res === 'declined' ? 'הסריקה לא רצה - לא אושרה הרשאת מנהל' : 'הסריקה נכשלה';
      notify(t, active.length ? `${active.length} איומים פעילים. פתח את Reclaim ← הגנה.` : 'Microsoft Defender'); if (res !== 'declined') push('Reclaim · ' + t, active.length ? `${active.length} איומים פעילים` : 'Microsoft Defender', [res === 'ok' ? 'shield' : 'warning']);
    }
    return { ok: res === 'ok', res, threats };
  } finally { defBusy = null; send('def:busy', null); }
});
ipcMain.handle('def:offline', async () => {
  const r = await dialog.showMessageBox(win, { type: 'warning', title: 'סריקה לפני הפעלת Windows', buttons: ['הפעל מחדש וסרוק', 'ביטול'], defaultId: 1, cancelId: 1,
    message: 'המחשב יופעל מחדש בעוד דקה ו-Microsoft Defender יסרוק אותו לפני ש-Windows עולה.',
    detail: 'הסריקה לוקחת בערך 15 דקות. כל התוכנות ייסגרו - שמור קודם את מה שפתוח. Windows יבקש אישור מנהל.' });
  if (r.response !== 0) return { ok: false, res: 'cancelled' };
  const res = await runAdmin(null, DF.offlineCmd());
  return { ok: res === 'ok', res };
});
ipcMain.handle('def:open', () => shell.openExternal('windowsdefender://threat'));

/* ---------- map: files list, actions, folder scan, export (WizTree-style) ---------- */
const scannedRoots = () => ((deep && deep.drives) || []).map(d => d.root);
const allowed = p => typeof p === 'string' && p.length > 2 && scannedRoots().some(r => S.inside(p, r));
const isProtected = p => (settings.protected || []).some(r => S.inside(p, r) || S.inside(r, p));
ipcMain.handle('files:query', (_e, q = {}) => {
  const text = String(q.text || '').trim().toLowerCase(), exts = q.exts ? new Set(q.exts) : null, root = q.root || null;
  let out = fileList;
  if (root) out = out.filter(f => S.inside(f.p, root));
  if (exts) out = out.filter(f => { const i = f.p.lastIndexOf('.'); return exts.has(i > 0 ? f.p.slice(i + 1).toLowerCase() : ''); });
  if (text) { const parts = text.split(/\s+/); out = out.filter(f => { const l = f.p.toLowerCase(); return parts.every(t => l.includes(t)); }); }
  const total = out.length, bytes = out.reduce((a, f) => a + f.s, 0);
  out = [...out].sort(q.sort === 'date' ? (a, b) => b.t - a.t : q.sort === 'name' ? (a, b) => path.basename(a.p).localeCompare(path.basename(b.p), 'he') : (a, b) => b.s - a.s);
  return { total, bytes, rows: out.slice(0, q.limit || 500) };
});
ipcMain.handle('fs:open', (_e, p) => { if (allowed(p)) shell.openPath(p); });
ipcMain.handle('fs:reveal', (_e, p) => { if (allowed(p)) shell.showItemInFolder(p); });
ipcMain.handle('fs:copy', (_e, text) => { if (typeof text === 'string') clipboard.writeText(text); return true; });
// one file or folder to the Recycle Bin, from the map or the files list - asked first
function dropFromDeep(p) {
  fileList = fileList.filter(f => !S.inside(f.p, p));
  for (const d of (deep && deep.drives) || []) {
    if (!S.inside(p, d.root)) continue;
    const rel = path.relative(d.root, p).split(/[\\/]/).filter(Boolean);
    const chain = [d.tree]; let n = d.tree;
    for (const part of rel) { n = n && (n.c || []).find(c => c.n.toLowerCase() === part.toLowerCase()); if (!n) break; chain.push(n); }
    if (n && chain.length > 1) { const sz = n.s, k = n.k || 1; chain[chain.length - 2].c = chain[chain.length - 2].c.filter(c => c !== n); for (const a of chain.slice(0, -1)) { a.s -= sz; if (a.k) a.k -= k; } }
  }
  writeJson('last-deep.json', deep); writeJson('last-files.json', fileList);
}
ipcMain.handle('fs:trash', async (_e, p) => {
  if (!allowed(p)) return { ok: false, err: 'לא נמצא בסריקה' };
  if (isProtected(p)) return { ok: false, err: 'זו תיקייה מוגנת - שנה את זה בהגדרות' };
  if (/^[a-z]:\\?$/i.test(p) || SYSPATH.test(p)) return { ok: false, err: 'את זה Reclaim לא מוחק - זה חלק מ-Windows' };
  const r = await dialog.showMessageBox(win, { type: 'question', title: 'העברה לסל המחזור', buttons: ['העבר לסל המחזור', 'ביטול'], defaultId: 1, cancelId: 1,
    message: 'להעביר לסל המחזור?', detail: p + '\n\nאפשר לשחזר מסל המחזור.' });
  if (r.response !== 0) return { ok: false, err: '' };
  const lim = (await S.binLimits([p]))[path.parse(p).root.toUpperCase()] || 0;
  if ((await S.measure(p)).size > lim) return { ok: false, err: C.WHY.nobin + ' - הוא נשאר במקום' }; // Windows would erase it for good
  try { await shell.trashItem(p); } catch (e) { const why = await C.whyNotTrashed(p); logProblems([{ at: Date.now(), p, why, code: '', msg: String(e && e.message || e), size: 0 }]); return { ok: false, err: C.WHY[why] + ' - הוא נשאר במקום' }; }
  dropFromDeep(p); refreshTray();
  return { ok: true };
});
const SYSPATH = /^[a-z]:\\(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|recovery)(\\|$)/i;
// one folder only (no admin, normal walk): shown in the map next to the drives
ipcMain.handle('scan:folder', async (_e, p) => {
  if (!p) { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'בחר תיקייה למפה' }); if (r.canceled) return null; p = r.filePaths[0]; }
  if (typeof p !== 'string' || !fs.existsSync(p)) return null;
  const ctx = { home: S.paths().home, sysRoot: '', files: 0, bytes: 0, big: [], installers: [], adobe: [], types: {}, list: [], installerDirs: [], totalOf: () => 0, cancelled: () => false, tick: q => send('deep:progress', { phase: 'walk', at: q }), phase() {} };
  const tree = await D.walkDrive(p, ctx);
  tree.n = p;
  const entry = { root: p, total: tree.s, free: 0, tree, types: ctx.types, folder: true };
  if (!deep) deep = { at: Date.now(), ms: 0, items: [], drives: [], files: 0 };
  deep.drives = deep.drives.filter(d => !(d.folder && d.root.toLowerCase() === p.toLowerCase())).concat(entry);
  fileList = fileList.filter(f => !S.inside(f.p, p)).concat(ctx.list);
  writeJson('last-deep.json', deep); writeJson('last-files.json', fileList);
  return { drives: deep.drives };
});
ipcMain.handle('export:csv', async (_e, { name, rows }) => {
  const r = await dialog.showSaveDialog(win, { title: 'ייצוא ל-CSV', defaultPath: path.join(app.getPath('documents'), (name || 'Reclaim') + '.csv'), filters: [{ name: 'CSV', extensions: ['csv'] }] });
  if (r.canceled || !r.filePath) return false;
  const esc = v => { const t = String(v == null ? '' : v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  fs.writeFileSync(r.filePath, '\ufeff' + rows.map(row => row.map(esc).join(',')).join('\r\n'), 'utf8'); // BOM: Excel opens Hebrew right
  shell.showItemInFolder(r.filePath);
  return true;
});

ipcMain.handle('locked:get', () => locked.filter(t => fs.existsSync(t)));
ipcMain.handle('locked:reboot', async () => {
  const list = locked.filter(t => fs.existsSync(t));
  if (!list.length) return { ok: false, err: 'אין קבצים שמחכים' };
  const r = await dialog.showMessageBox(win, { type: 'warning', title: 'מחיקה בהפעלה הבאה', buttons: ['כן, מחק בהפעלה הבאה', 'ביטול'], defaultId: 1, cancelId: 1,
    message: `${list.length} פריטים היו בשימוש ולא עברו לסל המחזור.`,
    detail: 'Windows ימחק אותם בהפעלה הבאה של המחשב, לפני שתוכנות נפתחות. זו מחיקה סופית - הם לא יעברו לסל המחזור. Windows יבקש אישור מנהל.' });
  if (r.response !== 0) return { ok: false, err: '' };
  const lf = path.join(os.tmpdir(), 'reclaim-locked.txt');
  fs.writeFileSync(lf, '\ufeff' + list.join('\r\n'), 'utf8');
  const res = await runAdmin(null, D.rebootDeleteScript(lf));
  try { fs.unlinkSync(lf); } catch (_) {}
  if (res === 'ok') { locked = []; writeJson('locked.json', locked); }
  return { ok: res === 'ok', res };
});
ipcMain.handle('map:dir', async (_e, p) => {
  if (typeof p !== 'string' || !deep || !deep.drives.some(d => S.inside(p, d.root))) return null;
  return D.folderNode(p);
});
ipcMain.handle('open', (_e, p) => { if (typeof p === 'string' && deep && deep.drives.some(d => S.inside(p, d.root))) shell.openPath(p); });
ipcMain.handle('clean', async (_e, ids) => {
  const ad = allItems().filter(it => it.cat === 'adobe' && (ids || []).includes(it.id));
  let eraseAdobe = false;
  if (ad.length && !cleaning) {
    const r = await dialog.showMessageBox(win, { type: 'question', title: 'מטמון Adobe', buttons: ['מחק ישירות', 'העבר לסל המחזור', 'ביטול'], defaultId: 2, cancelId: 2,
      message: `איך לנקות את מטמון Adobe (${fmt(ad.reduce((a, i) => a + i.size, 0))})?`,
      detail: 'מחיקה ישירה מפנה את המקום מיד, ואי אפשר לשחזר אותה. אלה קבצי עזר - Premiere ו-After Effects בונים אותם מחדש כשצריך.\nכדאי לסגור קודם את תוכנות Adobe.\n\n' + ad.slice(0, 5).map(i => (i.shown || [])[0]).join('\n') + (ids.length > ad.length ? '\n\nשאר הפריטים שסימנת יעברו לסל המחזור.' : '') });
    if (r.response === 2) return { ok: false, cancelled: true, err: '' };
    eraseAdobe = r.response === 0;
  }
  return clean(ids, { eraseAdobe });
});
ipcMain.handle('clean:stop', () => { if (cleanStop) cleanStop(); return true; });
ipcMain.handle('nobin:erase', async () => {
  const list = nobin.filter(x => C.exists(x.p)); if (!list.length) return { ok: false, err: 'אין מה למחוק' };
  const r = await dialog.showMessageBox(win, { type: 'warning', title: 'מחיקה לצמיתות', buttons: ['מחק לצמיתות', 'ביטול'], defaultId: 1, cancelId: 1,
    message: `למחוק לצמיתות ${list.length === 1 ? 'פריט אחד' : list.length + ' פריטים'} (${fmt(list.reduce((a, x) => a + x.size, 0))})?`,
    detail: 'הם לא נכנסים לסל המחזור. אחרי המחיקה אי אפשר לשחזר.\n\n' + list.slice(0, 8).map(x => x.p).join('\n') + (list.length > 8 ? `\nועוד ${list.length - 8}` : '') });
  return r.response === 0 ? eraseNobin() : { ok: false, cancelled: true, err: '' };
});
ipcMain.handle('settings', async (_e, patch) => {
  const allowed = Object.keys(DEF);
  for (const k of Object.keys(patch || {})) if (allowed.includes(k)) settings[k] = patch[k];
  writeJson('settings.json', settings);
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!settings.login, args: ['--hidden'] });
  if (remote) await remote.configure(!!settings.remote);
  lowWarned = false; refreshTray();
  return { settings, next: nextWeekly(), remote: remote ? await remote.info() : null };
});
ipcMain.handle('pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'בחר תיקייה מוגנת' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('reveal', (_e, p) => { const all = ((last && last.items) || []).concat((deep && deep.items) || []); if (typeof p === 'string' && all.some(i => (i.shown || []).includes(p))) shell.showItemInFolder(p); });
ipcMain.handle('testPush', () => push('Reclaim', 'ההתראות לטלפון עובדות'));
ipcMain.handle('newTopic', () => { settings.ntfy = 'reclaim-' + require('crypto').randomBytes(6).toString('hex'); writeJson('settings.json', settings); return settings.ntfy; });

/* ---------- self-update from GitHub releases (public repo - no token needed) ---------- */
function setupUpdates() {
  if (!app.isPackaged) return;
  let updater; try { updater = require('electron-updater').autoUpdater; } catch (_) { return; }
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', info => send('update-ready', info.version));
  updater.on('error', () => {});
  ipcMain.handle('update:install', () => { if (cleaning) return false; quitting = true; setImmediate(() => updater.quitAndInstall(true, true)); return true; });
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 8000); setInterval(check, 30 * 60e3);
}

if (mftJob < 0) app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.whenReady().then(async () => {
  if (mftJob > 0) return; // helper mode: no window, no tray
  recoverCut();
  createWindow();
  tray = new Tray(trayImg(false));
  tray.on('click', show);
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!settings.login, args: ['--hidden'] });
  remote = require('./remote').create({
    dataDir, readJson, writeJson, appDir: __dirname,
    state: async () => ({ last, deep: deepSummary(), deepRunning: !!deepRun, disk: await S.disk(), scanning: !!scanning, cleaning, cleanProg, nobin: nobin.filter(x => C.exists(x.p)), next: nextWeekly() }),
    progress: () => ({ cleaning, prog: cleanProg, lastClean: history[0] || null }), stop: () => { if (cleanStop) cleanStop(); }, eraseNobin,
    scan: () => runScan('phone'), deep: () => runDeep(), clean, iconFile: path.join(ICONS, 'app.png'),
  });
  await remote.configure(!!settings.remote);
  setupUpdates();
  await tick();
  setInterval(tick, 10 * 60e3);
  if (process.env.RECLAIM_SMOKE) { // CI: one real scan inside the app, write what it found, close
    const r = await runScan('smoke');
    const dz = process.env.RECLAIM_SMOKE_DEEP ? await runDeep() : null;
    fs.writeFileSync(process.env.RECLAIM_SMOKE, JSON.stringify({ ok: !!r, items: r ? r.items.length : 0, disk: r && r.disk, remote: await remote.info(), deep: dz && { items: dz.items.length, files: dz.files, drives: dz.drives } }));
    quitting = true; app.exit(0); return;
  }
  if (!last) runScan('first');
});
app.on('window-all-closed', () => {}); // Reclaim stays next to the clock
