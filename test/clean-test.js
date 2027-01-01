// the cleaning engine: recycle, direct erase, in use, cannot be recycled, protected, already gone, stop, stuck item
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const C = require('../clean'), { measure } = require('../scan');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-clean-')), bin = path.join(root, 'bin'); fs.mkdirSync(bin);
const mk = (n, kb = 4) => { const p = path.join(root, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(kb * 1024)); return p; };
const trash = async p => fs.renameSync(p, path.join(bin, path.basename(p)));
const base = { trash, measure, grace: 100 };
(async () => {
  let seen = [];
  const a = mk('a'), b = mk('b - עברית ／ 日本語'), d = mk('dir/in/file', 8), prot = mk('prot'), big = mk('big');
  let r = await C.run([{ p: a }, { p: b, erase: true }, { p: path.join(root, 'dir'), erase: true }, { p: prot }, { p: path.join(root, 'gone') }, { p: big }],
    { ...base, isProtected: p => p === prot, progress: x => seen.push(x.done), trash: async p => { if (p === big) throw new Error('Operation was aborted'); return trash(p); } });
  assert.deepStrictEqual([r.done, r.moved, r.erased, r.failed, r.stopped], [6, 4096, 12288, 1, false]);
  assert(fs.existsSync(path.join(bin, 'a')) && !fs.existsSync(b) && !fs.existsSync(d) && fs.existsSync(prot) && fs.existsSync(big));
  assert.strictEqual(r.problems[0].why, 'nobin'); assert.strictEqual(r.problems[0].size, 4096);
  assert(seen.length >= 5 && seen[seen.length - 1] === 6);
  // bigger than the bin: never handed to Windows, which would erase it for good
  let asked = 0; r = await C.run([{ p: big }], { ...base, binLimit: () => 4095, trash: async () => { asked++; } });
  assert(asked === 0 && r.problems[0].why === 'nobin' && r.moved === 0 && fs.existsSync(big));
  // stop between items
  let stop; const many = Array.from({ length: 20 }, (_, i) => ({ p: mk('m' + i) }));
  r = await C.run(many, { ...base, stop: new Promise(res => { stop = res; }), trash: async p => { await trash(p); await new Promise(x => setTimeout(x, 10)); if (p.endsWith('m3')) stop(); } });
  assert(r.stopped && r.done >= 4 && r.done <= 6 && r.failed === 0, JSON.stringify(r));
  // an item that never answers: stop still works and says which one
  const hang = mk('hang'); setTimeout(() => stop2(), 50); let stop2;
  r = await C.run([{ p: hang }, { p: mk('after') }], { ...base, stop: new Promise(res => { stop2 = res; }), trash: () => new Promise(() => {}) });
  assert(r.stopped && r.problems[0].why === 'stuck' && r.problems[0].p === hang && fs.existsSync(path.join(root, 'after')));
  if (process.platform === 'win32') { // a file held open by another program without sharing
    const held = mk('held'); const ps = require('child_process').spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${held}','Open','Read','Read'); 'ready'; Start-Sleep 60`]);
    await new Promise(res => ps.stdout.once('data', res));
    const why = await C.whyNotTrashed(held); console.log('held file:', why); assert(['busy', 'denied'].includes(why));
    r = await C.run([{ p: held, erase: true }], base); console.log('erase held:', r.problems); assert(r.failed === 1 && fs.existsSync(held));
    ps.kill(); await new Promise(res => setTimeout(res, 800)); assert.strictEqual(await C.whyNotTrashed(held), 'nobin');
  }
  fs.rmSync(root, { recursive: true, force: true }); console.log('CLEAN TEST OK');
})().catch(e => { console.error(e); process.exit(1); });
