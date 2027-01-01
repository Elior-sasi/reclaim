// Reclaim - the phone remote: a small page served on the home network and over Tailscale (100.64/10).
// The phone opens it once from a QR code (the address carries a secret token) and adds it to the home screen.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PRIVATE = [/^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^::1$/, /^f[cd]/i, /^fe80:/i];
const isPrivate = ip => { const a = String(ip || '').replace(/^::ffff:/, ''); return PRIVATE.some(r => r.test(a)); };

function create({ readJson, writeJson, appDir, state, progress, stop, eraseNobin, scan, deep, clean, iconFile }) {
  let cfg = Object.assign({ port: 18095, token: '' }, readJson('remote.json', {}));
  if (!cfg.token) { cfg.token = crypto.randomBytes(18).toString('base64url'); writeJson('remote.json', cfg); }
  let server = null, lastErr = '', version = 0;

  const ips = () => {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) for (const n of list || [])
      if (n.family === 'IPv4' && !n.internal && isPrivate(n.address)) out.push(n.address);
    return out.sort((a, b) => (b.startsWith('192.168.') - a.startsWith('192.168.')) || (a.startsWith('100.') - b.startsWith('100.')));
  };
  const info = async () => {
    const list = ips(), ip = list[0] || '127.0.0.1', ts = list.find(a => a.startsWith('100.'));
    const url = `http://${ip}:${cfg.port}/#t=${cfg.token}`;
    let qr = '';
    try { qr = await require('qrcode').toDataURL(url, { margin: 1, width: 360 }); } catch (_) {}
    return { on: !!server, url, qr, tailscale: ts ? `http://${ts}:${cfg.port}/#t=${cfg.token}` : '', err: lastErr };
  };
  const tokenOk = req => {
    const got = Buffer.from(String(req.headers['x-reclaim-token'] || '')), want = Buffer.from(cfg.token);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };
  const json = (r, code, v) => { const b = Buffer.from(JSON.stringify(v)); r.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length, 'Cache-Control': 'no-store' }); r.end(b); };
  const body = req => new Promise(res => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) req.destroy(); }); req.on('end', () => { try { res(JSON.parse(s || '{}')); } catch (_) { res({}); } }); });
  const FILES = {
    '/': ['phone.html', 'text/html; charset=utf-8'], '/manifest.json': ['manifest.json', 'application/manifest+json'],
  };

  async function handle(req, r) {
    if (!isPrivate(req.socket.remoteAddress)) { r.writeHead(403); r.end(); return; }
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && FILES[u.pathname]) {
      const [f, type] = FILES[u.pathname];
      r.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); r.end(fs.readFileSync(path.join(appDir, 'app', f))); return;
    }
    if (req.method === 'GET' && u.pathname === '/icon.png') { r.writeHead(200, { 'Content-Type': 'image/png' }); r.end(fs.readFileSync(iconFile)); return; }
    if (!u.pathname.startsWith('/api/')) { r.writeHead(404); r.end(); return; }
    if (!tokenOk(req)) { json(r, 401, { ok: false, err: 'צריך לחבר את הטלפון מחדש' }); return; }
    if (u.pathname === '/api/state') { json(r, 200, Object.assign({ ok: true, v: version }, await state())); return; }
    if (u.pathname === '/api/progress') { json(r, 200, Object.assign({ ok: true }, progress())); return; }
    if (req.method !== 'POST') { r.writeHead(405); r.end(); return; }
    const b = await body(req);
    if (u.pathname === '/api/scan') { scan(); json(r, 200, { ok: true }); return; }
    if (u.pathname === '/api/deep') { deep(); json(r, 200, { ok: true }); return; }
    if (u.pathname === '/api/clean') {
      const s = await state(); const items = ((s.last && s.last.items) || []).concat((s.deep && s.deep.items) || []);
      // the phone sends a category ("all safe") or item ids - never paths
      const ids = b.cat ? items.filter(i => i.safe && (b.cat === 'all' || i.cat === b.cat)).map(i => i.id) : (b.ids || []).filter(id => items.some(i => i.id === id));
      json(r, 200, await clean(ids, { eraseAdobe: b.erase === true && b.cat === 'adobe' })); return; // direct erase: only the Adobe card, after a confirm
    }
    if (u.pathname === '/api/stop') { stop(); json(r, 200, { ok: true }); return; }
    if (u.pathname === '/api/erase-nobin') { json(r, 200, b.yes === true ? await eraseNobin() : { ok: false, err: 'צריך אישור' }); return; }
    r.writeHead(404); r.end();
  }

  function configure(on) {
    return new Promise(resolve => {
      if (!on) { if (server) server.close(); server = null; resolve(info()); return; }
      if (server) { resolve(info()); return; }
      const s = http.createServer((q, r) => { handle(q, r).catch(() => { try { r.writeHead(500); r.end(); } catch (_) {} }); });
      s.on('error', e => { lastErr = e.code === 'EADDRINUSE' ? 'הפורט ' + cfg.port + ' תפוס' : String(e.message || e); server = null; resolve(info()); });
      s.listen(cfg.port, '0.0.0.0', () => { server = s; lastErr = ''; resolve(info()); });
    });
  }
  return { configure, info, changed: () => { version++; } };
}
module.exports = { create };
