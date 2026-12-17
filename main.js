// Reclaim - Electron main: window, tray with free space, weekly scan, low-space alert, cleaning to the Recycle Bin,
// phone notifications (ntfy) and the phone remote (remote.js), self-update from GitHub releases.
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, shell, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const S = require('./scan');
const D = require('./deep');
const DF = require('./defender');
const { execFile } = require('child_process');
const os = require('os');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('il.eliorsasi.reclaim');

const dataDir = () => app.getPath('userData');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), f), 'utf8')); } catch (_) { return d; } };
const writeJson = (f, v) => { try { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(path.join(dataDir(), f), JSON.stringify(v, null, 1)); } catch (_) {} };

const DEF = { protected: [], weekly: true, weeklyDay: 0, weeklyHour: 10, lowOn: true, lowGB: 20, ntfy: '', login: true, remote: true, tempMinAgeHours: 24 };
let settings = Object.assign({}, DEF, readJson('settings.json', {}));
let last = readJson('last-scan.json', null);
let deep = readJson('last-deep.json', null); // { at, items, drives:[{root,total,free,tree}] }
let deepRun = null, deepStop = false;
let locked = readJson('locked.json', []); // targets that were in use at the last clean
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

/* ---------- clean: everything goes to the Recycle Bin (the bin itself is emptied only when ticked) ---------- */
async function clean(ids) {
  if (cleaning) return { ok: false, err: 'כבר מנקה' };
  if (!last) return { ok: false, err: 'צריך לסרוק קודם' };
  cleaning = true; send('clean:busy', true);
  const before = (await S.disk()).free;
  let moved = 0, failed = 0, emptied = false, adminResult = null; const lockedNow = [];
  try {
    const want = new Set(ids || []);
    const prot = settings.protected || [];
    const all = last.items.concat((deep && deep.items) || []);
    const admin = all.filter(it => it.kind === 'admin' && want.has(it.id));
    if (admin.length) adminResult = await runAdmin(admin.map(it => it.action));
    for (const it of all) {
      if (!want.has(it.id) || it.kind === 'admin') continue;
      if (it.kind === 'bin') { await S.emptyRecycleBin(); emptied = true; continue; }
      let done = 0;
      for (const t of it.targets) {
        if (prot.some(r => S.inside(t, r) || S.inside(r, t))) continue; // protected since the scan
        try {
          const m = await S.measure(t);
          await shell.trashItem(t);
          moved += m.size; done++;
        } catch (_) { failed++; lockedNow.push(t); } // in use or blocked by Windows - left where it is
        if (done % 25 === 0) send('clean:progress', { id: it.id, done, of: it.targets.length });
      }
    }
  } finally { cleaning = false; send('clean:busy', false); }
  const after = (await S.disk()).free;
  locked = [...new Set(lockedNow.filter(t => fs.existsSync(t)))]; writeJson('locked.json', locked);
  const rec = { at: Date.now(), moved, failed, emptied, admin: adminResult, freed: Math.max(0, after - before), locked: locked.length };
  if (deep) { // what the deep scan found and is now gone leaves its list (the deep scan is not re-run by itself)
    deep.items = deep.items.filter(it => {
      if (it.kind === 'admin') return !(adminResult === 'ok' && (ids || []).includes(it.id));
      it.targets = it.targets.filter(t => fs.existsSync(t));
      return it.targets.length > 0;
    });
    writeJson('last-deep.json', deep); send('deep:done', deepSummary());
  }
  history.unshift(rec); history = history.slice(0, 200); writeJson('history.json', history);
  await runScan('after-clean');
  return Object.assign({ ok: true }, rec);
}

/* ---------- deep scan (button only) ---------- */
function deepSummary() { return deep ? { at: deep.at, ms: deep.ms, cancelled: deep.cancelled, files: deep.files, items: deep.items, drives: deep.drives.map(d => ({ root: d.root, total: d.total, free: d.free })) } : null; }
function runDeep() {
  if (deepRun) return deepRun;
  deepStop = false; send('deep:busy', true); remote && remote.changed();
  deepRun = D.deepScan(settings, { progress: p => send('deep:progress', p), cancelled: () => deepStop }).then(r => {
    deep = r; writeJson('last-deep.json', deep);
    if (!r.cancelled) { const sz = r.items.reduce((a, i) => a + i.size, 0); notify('הסריקה העמוקה הסתיימה', `נמצאו ${fmt(sz)} שאפשר לבדוק.`); }
    send('deep:done', deepSummary()); return deepSummary();
  }).catch(e => { send('scan:error', String(e && e.message || e)); return deepSummary(); })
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
ipcMain.handle('state', async () => ({ settings, last, deep: deepSummary(), deepRunning: !!deepRun, locked: locked.filter(t => fs.existsSync(t)).length, history: history.slice(0, 30), disk: await S.disk(), scanning: !!scanning, cleaning, next: nextWeekly(), version: app.getVersion(), remote: remote ? await remote.info() : null }));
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
ipcMain.handle('clean', (_e, ids) => clean(ids));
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

app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });
app.whenReady().then(async () => {
  createWindow();
  tray = new Tray(trayImg(false));
  tray.on('click', show);
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!settings.login, args: ['--hidden'] });
  remote = require('./remote').create({
    dataDir, readJson, writeJson, appDir: __dirname,
    state: async () => ({ last, deep: deepSummary(), deepRunning: !!deepRun, disk: await S.disk(), scanning: !!scanning, cleaning, next: nextWeekly() }),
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
