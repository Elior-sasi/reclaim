// Cleaning engine: moves targets to the Recycle Bin one by one, or erases them directly when that was approved.
// Knows WHY an item stayed (in use / blocked / Windows could not put it in the Recycle Bin), reports live progress, can be stopped.
// No Electron in here, so test/clean-test.js runs it on plain Node.
'use strict';
const fs = require('fs'), fsp = fs.promises;

const WHY = {
  busy: 'הקובץ פתוח בתוכנה אחרת',
  denied: 'Windows חסם את הגישה לקובץ',
  nobin: 'הפריט לא נכנס לסל המחזור, כנראה כי הוא גדול מדי בשבילו',
  stuck: 'הפעולה על הפריט נתקעה והניקוי נעצר',
  cut: 'Reclaim נסגר באמצע הניקוי',
  other: 'שגיאה לא מוכרת',
};
const exists = p => { try { fs.lstatSync(p); return true; } catch (e) { return e.code !== 'ENOENT' && e.code !== 'ENOTDIR'; } };
const byCode = c => c === 'EBUSY' || c === 'ETXTBSY' ? 'busy' : c === 'EPERM' || c === 'EACCES' ? 'denied' : null;

// The Recycle Bin call fails with one general message for everything. Renaming an item to its own name changes nothing,
// but Windows refuses it when the item is open elsewhere or blocked - so that tells the cases apart.
async function whyNotTrashed(p) {
  try { await fsp.rename(p, p); return 'nobin'; } catch (e) { return byCode(e.code) || 'other'; }
}

// jobs: [{ p, erase }]. deps: { trash, measure, progress, stop: Promise, isProtected }
async function run(jobs, deps) {
  const r = { of: jobs.length, done: 0, moved: 0, erased: 0, failed: 0, stopped: false, at: '', since: Date.now(), problems: [] };
  let stop = false; const stopP = (deps.stop || new Promise(() => {})).then(() => { stop = true; return 'stop'; });
  const tell = () => deps.progress && deps.progress(r);
  for (const j of jobs) {
    await null;
    if (stop) { r.stopped = true; break; }
    r.at = j.p; r.since = Date.now(); tell();
    if (deps.isProtected && deps.isProtected(j.p)) { r.done++; continue; } // protected since the scan
    if (!exists(j.p)) { r.done++; continue; } // already gone
    const bad = (why, e) => { r.failed++; r.problems.push({ at: Date.now(), p: j.p, why, code: (e && e.code) || '', msg: String((e && e.message) || e || '').slice(0, 300), size }); };
    let size = 0;
    const work = (async () => {
      size = (await deps.measure(j.p)).size;
      if (!j.erase && deps.binLimit && size > deps.binLimit(j.p)) throw Object.assign(new Error('bigger than the Recycle Bin of this drive'), { code: 'NOBIN' }); // Windows would erase it for good
      if (j.erase) await fsp.rm(j.p, { recursive: true, maxRetries: 2, retryDelay: 150 }); else await deps.trash(j.p);
      return 'ok';
    })();
    work.catch(() => {});
    try {
      if (await Promise.race([work, stopP]) === 'stop') { // the current item gets a moment to finish, then it counts as stuck
        const end = await Promise.race([work, new Promise(res => setTimeout(() => res('stuck'), deps.grace == null ? 3000 : deps.grace))]);
        r.stopped = true;
        if (end === 'stuck') { bad('stuck', 'no answer after ' + Math.round((Date.now() - r.since) / 1000) + 's'); r.done++; break; }
      }
      if (j.erase) r.erased += size; else r.moved += size;
    } catch (e) {
      if (exists(j.p)) bad(e.code === 'NOBIN' ? 'nobin' : j.erase ? byCode(e.code) || 'other' : await whyNotTrashed(j.p), e);
    }
    r.done++;
    if (r.stopped) break;
  }
  r.at = ''; tell();
  return r;
}
module.exports = { run, whyNotTrashed, exists, WHY };
