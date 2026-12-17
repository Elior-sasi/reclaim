// Reclaim - fast scan: reads an NTFS volume's Master File Table directly (like WizTree), instead of asking
// Windows about every folder. Needs admin (raw volume read), so main.js runs it in an elevated helper.
// Layout (Microsoft docs, FILE_RECORD_SEGMENT_HEADER / ATTRIBUTE_RECORD_HEADER / FILE_NAME, checked 17.12.2026):
//  record: "FILE", usa offset @4, usa count @6, flags @0x16 (1 in use, 2 directory), base record @0x20, first attribute @0x14;
//  fixup: the last 2 bytes of every 512-byte stride hold the sequence number, the real bytes are in the update sequence array.
//  attribute: type @0, length @4, non-resident @8, name length @9; resident value length @0x10, offset @0x14;
//  non-resident start VCN @0x10, runs offset @0x20, real size @0x30.
//  $STANDARD_INFORMATION (0x10) modified @8; $FILE_NAME (0x30) parent @0, name length @0x40, namespace @0x41, name @0x42;
//  $DATA (0x80) unnamed = the file's content.
const fs = require('fs');

const STRIDE = 512;
const EPOCH = 11644473600000; // ms between 1601 and 1970

function readAt(fd, buf, len, pos) {
  let done = 0;
  while (done < len) {
    const n = fs.readSync(fd, buf, done, len - done, pos + done);
    if (!n) break;
    done += n;
  }
  return done;
}
const u48 = (b, o) => b.readUInt32LE(o) + b.readUInt16LE(o + 4) * 4294967296;
const u64 = (b, o) => b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296;
const ft = (b, o) => { const v = u64(b, o); return v ? v / 1e4 - EPOCH : 0; };

function bootSector(fd) {
  const b = Buffer.alloc(512);
  readAt(fd, b, 512, 0);
  if (b.toString('latin1', 3, 11) !== 'NTFS    ') throw new Error('not NTFS');
  const bps = b.readUInt16LE(0x0b);
  let spc = b.readUInt8(0x0d); if (spc > 0x80) spc = 2 ** (256 - spc);
  const cluster = bps * spc;
  const mftLcn = u64(b, 0x30);
  const c = b.readInt8(0x40);
  const recSize = c < 0 ? 2 ** -c : c * cluster;
  return { bps, cluster, mftLcn, recSize };
}

function fixup(b, off, recSize) {
  const usa = b.readUInt16LE(off + 4), cnt = b.readUInt16LE(off + 6);
  if (!usa || usa + cnt * 2 > recSize) return false;
  const usn = b.readUInt16LE(off + usa);
  for (let i = 1; i < cnt && i * STRIDE <= recSize; i++) {
    const at = off + i * STRIDE - 2;
    if (b.readUInt16LE(at) !== usn) return false;
    b.writeUInt16LE(b.readUInt16LE(off + usa + i * 2), at);
  }
  return true;
}

function dataRuns(b, off, end) {
  const runs = []; let lcn = 0;
  while (off < end) {
    const h = b[off]; if (!h) break;
    const ls = h & 15, os = h >> 4; off++;
    let len = 0; for (let i = 0; i < ls; i++) len += b[off + i] * 2 ** (8 * i);
    off += ls;
    if (os) {
      let d = 0; for (let i = 0; i < os; i++) d += b[off + i] * 2 ** (8 * i);
      if (b[off + os - 1] & 0x80) d -= 2 ** (8 * os);
      lcn += d; runs.push({ lcn, len });
    } else runs.push({ lcn: -1, len }); // sparse
    off += os;
  }
  return runs;
}

// one record → calls back with what it holds (the caller merges extension records into their base)
function parseRecord(b, off, recSize, out) {
  out.base = u48(b, off + 0x20);
  out.flags = b.readUInt16LE(off + 0x16);
  out.names = null; out.size = -1; out.mtime = 0; out.runs = null; out.realSize = -1;
  let a = off + b.readUInt16LE(off + 0x14);
  const end = off + recSize;
  while (a + 16 <= end) {
    const type = b.readUInt32LE(a);
    if (type === 0xffffffff) break;
    const len = b.readUInt32LE(a + 4);
    if (len < 16 || a + len > end) break;
    const nonRes = b[a + 8], nameLen = b[a + 9];
    if (type === 0x10 && !nonRes) {
      const v = a + b.readUInt16LE(a + 0x14);
      out.mtime = ft(b, v + 8);
    } else if (type === 0x30 && !nonRes) {
      const v = a + b.readUInt16LE(a + 0x14);
      const nl = b[v + 0x40], ns = b[v + 0x41];
      const name = b.toString('utf16le', v + 0x42, v + 0x42 + nl * 2);
      (out.names || (out.names = [])).push({ parent: u48(b, v), name, ns });
    } else if (type === 0x80 && nameLen === 0) {
      if (!nonRes) out.size = b.readUInt32LE(a + 0x10);
      else if (u64(b, a + 0x10) === 0) { // first segment carries the real size
        out.size = u64(b, a + 0x30);
        out.runs = dataRuns(b, a + b.readUInt16LE(a + 0x20), a + len);
      }
    }
    a += len;
  }
}

// reads the whole MFT of a volume. dev: '\\\\.\\C:' on Windows (admin) or an image file (tests).
function readMft(dev, hooks = {}) {
  const fd = fs.openSync(dev, 'r');
  try {
    const bs = bootSector(fd);
    const { cluster, recSize } = bs;
    const r0 = Buffer.alloc(Math.max(recSize, 4096));
    readAt(fd, r0, r0.length, bs.mftLcn * cluster);
    if (r0.toString('latin1', 0, 4) !== 'FILE' || !fixup(r0, 0, recSize)) throw new Error('bad $MFT record');
    const rec = {};
    parseRecord(r0, 0, recSize, rec);
    if (!rec.runs || rec.size <= 0) throw new Error('$MFT data not found (attribute list)');
    const count = Math.floor(rec.size / recSize);
    const parent = new Int32Array(count).fill(-1), size = new Float64Array(count), mtime = new Float64Array(count);
    const flags = new Uint8Array(count); // 1 in use, 2 dir, 4 has data, 8 name is DOS-only
    const name = new Array(count);
    const CH = Math.max(cluster, Math.floor((8 * 1024 * 1024) / cluster) * cluster);
    const buf = Buffer.alloc(CH);
    let idx = 0, lastTick = 0;
    for (const run of rec.runs) {
      let bytes = run.len * cluster, pos = run.lcn * cluster;
      while (bytes > 0 && idx < count) {
        const n = Math.min(bytes, CH);
        if (run.lcn < 0) { idx += Math.floor(n / recSize); bytes -= n; continue; }
        const got = readAt(fd, buf, n, pos);
        for (let o = 0; o + recSize <= got && idx < count; o += recSize, idx++) {
          if (buf.readUInt32LE(o) !== 0x454c4946 /* FILE */) continue;
          if (!fixup(buf, o, recSize)) continue;
          parseRecord(buf, o, recSize, rec);
          if (!(rec.flags & 1)) continue; // free record
          const t = rec.base ? rec.base : idx;
          if (t >= count) continue;
          if (!rec.base) flags[t] |= 1 | (rec.flags & 2 ? 2 : 0);
          if (rec.mtime) mtime[t] = rec.mtime;
          if (rec.size >= 0) { size[t] = rec.size; flags[t] |= 4; }
          if (rec.names) for (const nm of rec.names) {
            const dosOnly = nm.ns === 2;
            if (name[t] === undefined || ((flags[t] & 8) && !dosOnly)) { // first real name wins (hard links counted once)
              name[t] = nm.name; parent[t] = nm.parent; flags[t] = dosOnly ? flags[t] | 8 : flags[t] & ~8;
            }
          }
        }
        pos += n; bytes -= n;
        const now = Date.now();
        if (hooks.progress && now - lastTick > 250) { lastTick = now; hooks.progress(idx, count); }
      }
    }
    return { count, parent, size, mtime, flags, name, recSize, cluster };
  } finally { fs.closeSync(fd); }
}

module.exports = { readMft, bootSector, dataRuns, fixup };
