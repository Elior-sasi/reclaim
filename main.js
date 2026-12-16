// Reclaim - Electron main: window, tray with free space, weekly scan, low-space alert, cleaning to the Recycle Bin,
// phone notifications (ntfy) and the phone remote (remote.js), self-update from GitHub releases.
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, Notification, shell, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const S = require('./scan');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('il.eliorsasi.reclaim');

const dataDir = () => app.getPath('userData');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), f), 'utf8')); } catch (_) { return d; } };
const writeJson = (f, v) => { try { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(path.join(dataDir(), f), JSON.stringify(v, null, 1)); } catch (_) {} };

const DEF = { protected: [], weekly: true, weeklyDay: 0, weeklyHour: 10, lowOn: true, lowGB: 20, ntfy: '', login: true, remote: true, tempMinAgeHours: 24 };
let settings = Object.assign({}, DEF, readJson('settings.json', {}));
let last = readJson('last-scan.json', null);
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
    width: Math.min(1180, wa.width - 40), height: Math.min(780, wa.height - 40), minWidth: Math.min(820, wa.width), minHeight: Math.min(560, wa.height), show: !hidden, backgroundColor: '#202020',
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
  let moved = 0, failed = 0, emptied = false;
  try {
    const want = new Set(ids || []);
    const prot = settings.protected || [];
    for (const it of last.items) {
      if (!want.has(it.id)) continue;
      if (it.kind === 'bin') { await S.emptyRecycleBin(); emptied = true; continue; }
      let done = 0;
      for (const t of it.targets) {
        if (prot.some(r => S.inside(t, r) || S.inside(r, t))) continue; // protected since the scan
        try {
          const m = await S.measure(t);
          await shell.trashItem(t);
          moved += m.size; done++;
        } catch (_) { failed++; } // in use or blocked by Windows - left where it is
        if (done % 25 === 0) send('clean:progress', { id: it.id, done, of: it.targets.length });
      }
    }
  } finally { cleaning = false; send('clean:busy', false); }
  const after = (await S.disk()).free;
  const rec = { at: Date.now(), moved, failed, emptied, freed: Math.max(0, after - before) };
  history.unshift(rec); history = history.slice(0, 200); writeJson('history.json', history);
  await runScan('after-clean');
  return Object.assign({ ok: true }, rec);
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
ipcMain.handle('state', async () => ({ settings, last, history: history.slice(0, 30), disk: await S.disk(), scanning: !!scanning, cleaning, next: nextWeekly(), version: app.getVersion(), remote: remote ? await remote.info() : null }));
ipcMain.handle('scan', () => runScan('manual'));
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
ipcMain.handle('reveal', (_e, p) => { if (typeof p === 'string' && last && last.items.some(i => (i.shown || []).includes(p))) shell.showItemInFolder(p); });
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
    state: async () => ({ last, disk: await S.disk(), scanning: !!scanning, cleaning, next: nextWeekly() }),
    scan: () => runScan('phone'), clean, iconFile: path.join(ICONS, 'app.png'),
  });
  await remote.configure(!!settings.remote);
  setupUpdates();
  await tick();
  setInterval(tick, 10 * 60e3);
  if (process.env.RECLAIM_SMOKE) { // CI: one real scan inside the app, write what it found, close
    const r = await runScan('smoke');
    fs.writeFileSync(process.env.RECLAIM_SMOKE, JSON.stringify({ ok: !!r, items: r ? r.items.length : 0, disk: r && r.disk, remote: await remote.info() }));
    quitting = true; app.exit(0); return;
  }
  if (!last) runScan('first');
});
app.on('window-all-closed', () => {}); // Reclaim stays next to the clock
