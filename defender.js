// Reclaim - "הגנה": a front for Microsoft Defender, the antivirus built into Windows. Reclaim has no virus engine of its own.
// Everything goes through Defender's official tools (checked in Microsoft's docs, 17.12.2026):
//  Get-MpComputerStatus / Get-MpThreat / Get-MpThreatDetection (status + history),
//  MpCmdRun.exe -Scan -ScanType 1|2 (quick|full; exit 0 = clean or fixed, 2 = found and not fixed, or errors),
//  MpCmdRun.exe -SignatureUpdate, Start-MpWDOScan (offline scan: restarts and scans before Windows loads - admin).
// The docs say to run MpCmdRun elevated, so main.js retries with an admin prompt when a plain run is refused.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const isWin = process.platform === 'win32';

function ps(cmd, timeout = 60000) {
  return new Promise(res => {
    if (!isWin) return res({ code: -1, out: '' });
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + cmd],
      { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (e, out) => res({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out || '').trim() }));
  });
}
const json = s => { try { return JSON.parse(s); } catch (_) { return null; } };
const iso = '{ param($d) if ($d) { ([datetime]$d).ToUniversalTime().ToString("o") } else { $null } }';

async function status() {
  if (process.env.RECLAIM_DEFENDER_MOCK) return JSON.parse(process.env.RECLAIM_DEFENDER_MOCK).status;
  const r = await ps(`$f=${iso}; $s=Get-MpComputerStatus -ErrorAction SilentlyContinue;
    $av=@(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct -ErrorAction SilentlyContinue | ForEach-Object { $_.displayName });
    [pscustomobject]@{ ok=[bool]$s; on=$s.AntivirusEnabled; rt=$s.RealTimeProtectionEnabled; svc=$s.AMServiceEnabled; tamper=$s.IsTamperProtected;
      sigVersion=$s.AntivirusSignatureVersion; sigAge=$s.AntivirusSignatureAge; sigUpdated=(& $f $s.AntivirusSignatureLastUpdated);
      quickEnd=(& $f $s.QuickScanEndTime); fullEnd=(& $f $s.FullScanEndTime); products=$av } | ConvertTo-Json -Compress`);
  const s = json(r.out);
  return s && s.ok ? s : { ok: false, products: (s && s.products) || [] };
}

async function threats() {
  if (process.env.RECLAIM_DEFENDER_MOCK) return JSON.parse(process.env.RECLAIM_DEFENDER_MOCK).threats;
  const r = await ps(`$f=${iso}; $names=@{}; Get-MpThreat -ErrorAction SilentlyContinue | ForEach-Object { $names[[string]$_.ThreatID]=$_ };
    @(Get-MpThreatDetection -ErrorAction SilentlyContinue | Sort-Object InitialDetectionTime -Descending | Select-Object -First 40 | ForEach-Object {
      $t=$names[[string]$_.ThreatID]; [pscustomobject]@{ id=[string]$_.ThreatID; name=$t.ThreatName; sev=$t.SeverityID; active=$t.IsActive; fixed=$_.ActionSuccess;
        at=(& $f $_.InitialDetectionTime); files=@($_.Resources | Select-Object -First 5) } }) | ConvertTo-Json -Compress -Depth 4`);
  const t = json(r.out);
  return Array.isArray(t) ? t : t ? [t] : [];
}

// the newest MpCmdRun (Platform folder), else the one in Program Files
function mpCmdRun() {
  const base = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows Defender', 'Platform');
  try {
    const v = fs.readdirSync(base).filter(n => fs.existsSync(path.join(base, n, 'MpCmdRun.exe'))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (v.length) return path.join(base, v[v.length - 1], 'MpCmdRun.exe');
  } catch (_) {}
  return path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe');
}
function run(args, timeout) {
  return new Promise(res => {
    if (!isWin) return res(-1);
    execFile(mpCmdRun(), args, { windowsHide: true, timeout }, e => res(e ? (typeof e.code === 'number' ? e.code : -1) : 0));
  });
}
const ARGS = { quick: ['-Scan', '-ScanType', '1'], full: ['-Scan', '-ScanType', '2'], update: ['-SignatureUpdate'] };
// for the admin prompt: the same command, exit code passed on
const adminCmd = what => `& '${mpCmdRun().replace(/'/g, "''")}' ${ARGS[what].join(' ')}; exit $LASTEXITCODE`;
const offlineCmd = () => 'Start-MpWDOScan';

module.exports = { status, threats, run, ARGS, adminCmd, offlineCmd, mpCmdRun };
