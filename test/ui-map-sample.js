// sample drive for the map screenshots: nested folders with files of many types (seeded, so shots are stable)
window.GEN = () => {
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const GB = 1024 ** 3;
  const files = (n, exts, scale) => Array.from({ length: n }, (_, i) => ({ n: 'file' + i + '.' + exts[Math.floor(rnd() * exts.length)], s: Math.round((Math.pow(rnd(), 2.2) * scale + scale * 0.02) * GB), f: 1 }));
  const dir = (n, kids) => ({ n, d: 1, s: kids.reduce((a, k) => a + k.s, 0), k: kids.reduce((a, k) => a + (k.d ? k.k : 1), 0), c: kids.sort((a, b) => b.s - a.s) });
  const tree = dir('C:', [
    dir('Games', [dir('Steam', [dir('Elden Ring', files(30, ['pak', 'dll', 'exe'], 6)), dir('Cyberpunk 2077', files(40, ['archive', 'dll'], 5))]), dir('Epic', files(25, ['pak', 'dll'], 3))]),
    dir('Video Projects', [dir('Asif ep2', files(30, ['mkv', 'wav', 'psd', 'png'], 2.5)), dir('Asif ep1', files(25, ['mkv', 'wav', 'psd'], 2.2)), dir('Renders', files(12, ['mp4'], 4))]),
    dir('Users', [dir('ASUS', [dir('Downloads', files(40, ['mkv', 'zip', 'exe', 'srt'], 0.9)), dir('.cache', [dir('huggingface', files(8, ['safetensors'], 1.4)), dir('whisper', files(4, ['pt'], 1))]),
      dir('AppData', files(60, ['dat', 'dll', 'json'], 0.15)), dir('iCloudPhotos', files(80, ['jpg', 'heic', 'mp4'], 0.08)), dir('Documents', files(50, ['docx', 'pdf', 'srt', 'xlsx'], 0.03))])]),
    dir('Windows', files(120, ['dll', 'exe', 'sys', 'dat'], 0.25)), dir('Program Files', files(90, ['dll', 'exe', 'dat'], 0.3))]);
  const types = {}; (function w(n) { if (n.c) n.c.forEach(w); else { const e = n.n.split('.').pop(); (types[e] = types[e] || { s: 0, n: 0 }).s += n.s; types[e].n++; } })(tree);
  const list = []; (function w(n, p) { if (n.c) n.c.forEach(c => w(c, p + '\\' + c.n)); else list.push({ p, s: n.s, t: Date.now() - Math.floor(rnd() * 400) * 864e5 }); })(tree, 'C:');
  window.LIST = list.sort((a, b) => b.s - a.s);
  return [{ root: 'C:\\', total: 1022 * GB, free: 26 * GB, tree, types, fast: true }, { root: 'D:\\', total: 2000 * GB, free: 900 * GB, tree: dir('D:', [dir('Backup', files(10, ['zip', '7z'], 60)), dir('Anime', files(40, ['mkv'], 6))]), types: { mkv: { s: 200 * GB, n: 40 } }, fast: true }];
};
