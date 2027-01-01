// information only: what shell.trashItem does with a 5MB file when the Recycle Bin takes 1MB
const { app, shell } = require('electron'); const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const p = path.join(process.env.USERPROFILE, 'Documents', 'raw-big.bin'), s = path.join(process.env.USERPROFILE, 'Documents', 'raw-small.bin'); fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(5 << 20, 7)); fs.writeFileSync(s, Buffer.alloc(1000, 7));
  let out = ''; for (const f of [p, s]) { let r = 'resolved'; try { await shell.trashItem(f); } catch (e) { r = 'rejected: ' + e.message; } out += `RAW ${path.basename(f)}: ${r}, still there: ${fs.existsSync(f)}\n`; }
  fs.writeFileSync(process.env.RAW_OUT, out); app.exit(0);
});
