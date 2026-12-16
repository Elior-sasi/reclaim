// builds a fake user profile and checks that the scan finds the junk - and only the junk
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reclaim-test-'));
const home = path.join(root, 'home'), local = path.join(home, 'AppData', 'Local'), roaming = path.join(home, 'AppData', 'Roaming');
const old = Date.now() - 90 * 864e5;
const mk = (p, bytes, age) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  if (age) fs.utimesSync(p, new Date(age), new Date(age));
};
const MB = 1024 * 1024;

mk(path.join(local, 'Temp', 'old.tmp'), 3 * MB, old);
mk(path.join(local, 'Temp', 'olddir', 'a.bin'), 2 * MB, old);
mk(path.join(local, 'Temp', 'fresh.tmp'), 5 * MB); // in use today - must be left alone
mk(path.join(local, 'CrashDumps', 'app.exe.123.dmp'), 4 * MB);
mk(path.join(local, 'npm-cache', '_cacache', 'x'), 1 * MB);
mk(path.join(local, 'CrashDumps', 'tiny.dmp'), 0);
mk(path.join(roaming, 'x', 'y'), 0);
mk(path.join(home, 'Downloads', 'model.tmp'), 6 * MB, old);
mk(path.join(home, 'Downloads', 'film.mkv'), 9 * MB, old); // a real file - never touched
mk(path.join(home, 'Downloads', 'now.crdownload'), 1 * MB); // still downloading
mk(path.join(home, '.lmstudio', 'models', 'm.gguf'), 8 * MB, old);
mk(path.join(local, 'lm-studio-updater', 'installer.exe'), 2 * MB, old);
mk(path.join(home, '.ollama', 'models', 'blobs', 'x-partial'), 7 * MB, old);
mk(path.join(local, 'OldGame', 'big.pak'), 150 * MB, old); // big + untouched + not installed → suggested
mk(path.join(local, 'Recut', 'data.bin'), 150 * MB, old); // installed program - never suggested
mk(path.join(local, 'Microsoft', 'x.bin'), 150 * MB, old); // Windows - never suggested
mk(path.join(local, 'Protected', 'big.pak'), 150 * MB, old); // in a protected folder

process.env.RECLAIM_HOME = home;
process.env.RECLAIM_LOCALAPPDATA = local;
process.env.RECLAIM_APPDATA = roaming;
process.env.RECLAIM_TEMP = path.join(local, 'Temp');
process.env.RECLAIM_DOWNLOADS = path.join(home, 'Downloads');
process.env.RECLAIM_WINTEMP = '';
process.env.RECLAIM_DISK = root;
process.env.RECLAIM_BIN = '0';
process.env.RECLAIM_INSTALLED = JSON.stringify([{ name: 'Recut', publisher: 'אליאור', loc: path.join(local, 'Programs', 'recut'), exe: '' }]);

const { scan, inside } = require('../scan');
(async () => {
  mk(path.join(home, 'Downloads', 'tiny.tmp'), 2048, old);
  mk(path.join(local, 'pip', 'Cache', 'x'), 2048);
  const r = await scan({ protected: [path.join(local, 'Protected')] });
  const by = id => r.items.find(i => i.id === id);
  const show = r.items.map(i => `${i.id}  ${(i.size / MB).toFixed(1)}MB  safe=${i.safe}  ${i.targets.length} targets`);
  console.log(show.join('\n'));

  const temp = by('temp:0');
  assert(temp, 'temp found');
  assert.strictEqual(temp.size, 5 * MB, 'only old temp entries');
  assert(!temp.targets.some(t => t.endsWith('fresh.tmp')), 'fresh temp file left alone');

  const stuck = by('stuck');
  assert(stuck && stuck.targets.length === 2 && stuck.targets[0].endsWith('model.tmp'), 'only the old stuck download');
  assert(!r.items.some(i => i.targets.some(t => t.endsWith('film.mkv'))), 'real files never listed');

  assert.strictEqual(by('crash').size, 4 * MB, 'crash dumps');
  assert(!by('cache:pip'), 'an item under 1MB is not shown');
  assert.strictEqual(by('cache:npm').size, 1 * MB, 'npm cache');

  const lm = by('left:LM Studio');
  assert(lm && lm.size === 10 * MB && lm.targets.length === 2 && !lm.checked, 'LM Studio leftovers found, not ticked');
  assert(by('left:Ollama'), 'Ollama leftovers found');
  assert(by('left:' + path.join(local, 'OldGame')), 'unknown big idle folder suggested');
  assert(!r.items.some(i => i.targets.some(t => inside(t, path.join(local, 'Recut')))), 'installed program never suggested');
  assert(!r.items.some(i => i.targets.some(t => inside(t, path.join(local, 'Microsoft')))), 'Windows folder never suggested');
  assert(!r.items.some(i => i.targets.some(t => inside(t, path.join(local, 'Protected')))), 'protected folder never touched');
  assert(r.disk.total > 0, 'disk size read');
  fs.rmSync(root, { recursive: true, force: true });
  console.log('SCAN TEST OK');
})().catch(e => { console.error(e); process.exit(1); });
