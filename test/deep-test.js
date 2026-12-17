// fake drive + profile: checks the deep scan's duplicates, installers, Adobe cache, AI models (+ who uses them),
// thumbnail cache, Windows leftovers and the folder map
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

// not under AppData: on Windows os.tmpdir() is inside AppData, which the duplicate search skips on purpose
const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'reclaim-deep-'));
const home = path.join(root, 'Users', 'ASUS'), local = path.join(home, 'AppData', 'Local'), roaming = path.join(home, 'AppData', 'Roaming');
const win = path.join(root, 'Windows');
const MB = 1024 * 1024, old = Date.now() - 120 * 864e5;
const mk = (p, data, age) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, typeof data === 'number' ? require('crypto').randomBytes(data) : data);
  if (age) fs.utimesSync(p, new Date(age), new Date(age));
};
const rnd = n => require('crypto').randomBytes(n);

const film = rnd(3 * MB);
mk(path.join(home, 'Videos', 'episode.mkv'), film, old);           // the original (oldest, not in Downloads) stays
mk(path.join(home, 'Downloads', 'episode (1).mkv'), film);         // the copy
mk(path.join(home, 'Desktop', 'episode-copy.mkv'), film);          // another copy
mk(path.join(home, 'Videos', 'other.mkv'), rnd(3 * MB));           // same size, different content - not a duplicate
mk(path.join(local, 'Foo', 'dup.mkv'), film);                       // in AppData - never counted as a user duplicate
const lib = rnd(2 * MB);
mk(path.join(root, 'Miniconda', 'Library', 'lib', 'grpc.lib'), lib);     // program parts outside the profile (17.12 real-run case)
mk(path.join(root, 'Miniconda', 'Library', 'bin', 'grpc.lib'), lib);
mk(path.join(home, 'Tools', 'bin', 'gcc.exe'), lib);                     // program file types are never duplicates
mk(path.join(home, 'Tools2', 'gcc.exe'), lib);
const other = path.join(root, 'Users', 'Default', 'x.mkv'); mk(other, film); // another user's profile on C:
mk(path.join(home, 'Protected', 'episode.mkv'), film);              // protected folder
mk(path.join(home, 'Downloads', 'Recut-Setup-1.2.0.exe'), 2 * MB, old);   // Recut is installed → safe
mk(path.join(home, 'Downloads', 'OldTool_setup_x64.exe'), 2 * MB, old);   // not installed, old → check first
mk(path.join(home, 'Downloads', 'NewThing-setup.exe'), 2 * MB);           // fresh, not installed → not listed
mk(path.join(roaming, 'Adobe', 'Common', 'Media Cache Files', 'clip.cfa'), 4 * MB, old);
mk(path.join(home, 'Work', 'Adobe', 'Premiere Pro', 'Media Cache', 'x.pek'), 2 * MB, old); // a custom cache folder found by the walk
mk(path.join(home, '.cache', 'whisper', 'large-v3.pt'), 60 * MB, old);
mk(path.join(home, '.cache', 'huggingface', 'hub', 'models--org--unused-model', 'blobs', 'b'), 55 * MB, old);
mk(path.join(local, 'Programs', 'resub', 'resources', 'app.asar'), Buffer.from('xx model="large-v3" yy'));
mk(path.join(local, 'Microsoft', 'Windows', 'Explorer', 'thumbcache_256.db'), 2 * MB);
mk(path.join(win, 'SoftwareDistribution', 'Download', 'kb.cab'), 20 * MB, old);

Object.assign(process.env, {
  RECLAIM_HOME: home, RECLAIM_LOCALAPPDATA: local, RECLAIM_APPDATA: roaming, RECLAIM_DRIVES: root, RECLAIM_WINDIR: win, RECLAIM_SYSROOT: root,
  RECLAIM_INSTALLED: JSON.stringify([{ name: 'Recut', publisher: '', loc: '', exe: '' }, { name: 'Resub', publisher: '', loc: path.join(local, 'Programs', 'resub'), exe: '' }]),
});
const { deepScan, adminScript } = require('../deep');
(async () => {
  const phases = new Set();
  const r = await deepScan({ protected: [path.join(home, 'Protected')] }, { progress: p => phases.add(p.phase) });
  for (const i of r.items) console.log(`${i.cat.padEnd(7)} ${(i.size / MB).toFixed(1).padStart(6)}MB safe=${i.safe} ${i.title} | ${i.note || ''}`);
  const by = c => r.items.filter(i => i.cat === c);

  const dup = by('dup');
  assert.strictEqual(dup.length, 1, 'one duplicate group');
  assert.strictEqual(dup[0].keep, path.join(home, 'Videos', 'episode.mkv'), 'the original in Videos stays');
  assert.deepStrictEqual(dup[0].targets.map(t => path.basename(t)).sort(), ['episode (1).mkv', 'episode-copy.mkv'], 'the two copies are offered');
  assert(!dup[0].checked && !dup[0].safe, 'duplicates are never ticked by themselves');
  assert(!dup[0].shown.some(p => p.includes('AppData') || p.includes('Protected') || p.includes('Default')), 'AppData, other users and protected folders left out');
  assert(!r.items.some(i => i.cat === 'dup' && /grpc|gcc/.test(i.title)), 'program parts are never duplicates');

  const inst = by('inst');
  const recut = inst.find(i => i.title.startsWith('Recut'));
  assert(recut && recut.safe && recut.checked, 'installer of an installed program is safe');
  const oldTool = inst.find(i => i.title.startsWith('OldTool'));
  assert(oldTool && !oldTool.safe && !oldTool.checked, 'old unknown installer is "check first"');
  assert(!inst.some(i => i.title.startsWith('NewThing')), 'a fresh installer is not listed');

  const adobe = by('adobe');
  assert.strictEqual(adobe.length, 2, 'default + custom Adobe cache folders');
  const ai = by('ai');
  const whisper = ai.find(i => i.title.includes('large-v3'));
  assert(whisper && whisper.users.includes('Resub'), 'Whisper model is used by Resub');
  const hf = ai.find(i => i.title === 'org/unused-model');
  assert(hf && hf.users.length === 0, 'unused HF model has no users');
  assert(ai.every(i => !i.checked), 'AI models never ticked');
  assert(by('thumbs').length === 1, 'thumbnail cache');
  const wu = r.items.find(i => i.id === 'admin:wu');
  assert(wu && wu.kind === 'admin' && !wu.checked, 'Windows update leftovers (admin, not ticked)');
  assert(adminScript(['wu', 'font']).includes('SoftwareDistribution'), 'admin script');

  const t = r.drives[0].tree;
  assert(t.s > 100 * MB && t.c && t.c.length, 'folder map built');
  const users = t.c.find(c => c.n === 'Users');
  assert(users && users.s > 90 * MB, 'map has sizes per folder');
  assert(phases.has('walk') && phases.has('duplicates'), 'progress reported');
  fs.rmSync(root, { recursive: true, force: true });
  console.log('DEEP TEST OK');
})().catch(e => { console.error(e); process.exit(1); });
