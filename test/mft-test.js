// fast scan vs folder walk on the same NTFS volume: the map and the lists must agree.
//   node test/mft-test.js <device or image> <mounted path of the same volume> [subfolder to compare, default: whole volume]
// Linux: an image made with mkntfs + mounted with ntfs-3g. Windows CI: \\.\C: and C:\ (as admin), compares one folder.
const path = require('path');
const assert = require('assert');
const { readMft } = require('../mft');
const D = require('../deep');

const [dev, mount, sub] = process.argv.slice(2);
const ctxOf = () => ({ home: '', sysRoot: '', files: 0, bytes: 0, big: [], installers: [], adobe: [], types: {}, list: [], installerDirs: [], totalOf: () => 1e12, cancelled: () => false, tick() {}, phase() {} });
const find = (t, parts) => parts.reduce((n, p) => n && (n.c || []).find(c => c.n.toLowerCase() === p.toLowerCase()), t);

(async () => {
  let t = Date.now();
  const m = readMft(dev);
  const cm = ctxOf();
  const fast = D.fromMft(m, mount, cm);
  const fastMs = Date.now() - t;
  const parts = sub ? sub.split(/[\\/]/).filter(Boolean) : [];
  const fn = parts.length ? find(fast, parts) : fast;
  assert(fn, 'folder found in the fast map: ' + sub);
  t = Date.now();
  const cw = ctxOf();
  const slow = await D.walkDrive(parts.length ? path.join(mount, ...parts) : mount, cw);
  const slowMs = Date.now() - t;
  console.log(`fast ${fastMs}ms (${m.count} records) · walk ${slowMs}ms`);
  console.log(`size fast ${fn.s} walk ${slow.s} · files fast ${fn.k} walk ${slow.k}`);
  const tol = Number(process.env.TOL || 0); // a live C: drive changes between the two reads
  assert(Math.abs(fn.s - slow.s) <= Math.max(tol * slow.s, 0), 'sizes agree');
  assert(Math.abs(fn.k - slow.k) <= Math.max(tol * slow.k, 0), 'file counts agree');
  if (!parts.length) {
    for (const c of slow.c.filter(c => c.d)) {
      const f = find(fast, [c.n]);
      console.log(`  ${c.n}: fast ${f && f.s} walk ${c.s}`);
      assert(f && f.s === c.s, 'folder ' + c.n);
    }
    assert.strictEqual(cm.list.length, cw.list.length, 'same big-file list');
    const sum = o => Object.values(o).reduce((a, v) => a + v.s, 0);
    assert.strictEqual(sum(cm.types), sum(cw.types), 'same file-type totals');
  }
  console.log('MFT TEST OK');
})().catch(e => { console.error(e); process.exit(1); });
