# End-to-end test of the INSTALLED app on a real Windows machine:
# plants junk + real files, starts Reclaim, checks what it found, cleans through the phone API,
# checks what went to the Recycle Bin and what stayed, and takes screenshots of the real window.
$ErrorActionPreference = 'Stop'
$shots = Join-Path $env:RUNNER_TEMP 'shots'; New-Item -ItemType Directory -Force $shots | Out-Null
$old = (Get-Date).AddDays(-3); $older = (Get-Date).AddDays(-60)
function Plant($path, $mb, $when) {
  New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
  $f = [IO.File]::Create($path); $f.SetLength($mb * 1MB); $f.Close()
  (Get-Item $path).LastWriteTime = $when
}
$dl = Join-Path $env:USERPROFILE 'Downloads'
$junkTemp = Join-Path $env:TEMP 'reclaim-e2e-old.bin'
$freshTemp = Join-Path $env:TEMP 'reclaim-e2e-fresh.bin'
$stuck = Join-Path $dl 'e2e-movie.mkv.crdownload'
$real = Join-Path $dl 'e2e-real-movie.mkv'
$dump = Join-Path $env:LOCALAPPDATA 'CrashDumps\e2e-app.exe.999.dmp'
$leftDir = Join-Path $env:LOCALAPPDATA 'E2EOldGame'
$protDir = Join-Path $env:LOCALAPPDATA 'E2EProtectedTool'
Plant $junkTemp 40 $old
Plant $freshTemp 5 (Get-Date)
Plant $stuck 30 $old
Plant $real 20 $old
Plant $dump 10 (Get-Date)
Plant (Join-Path $leftDir 'data.pak') 150 $older
Plant (Join-Path $protDir 'data.pak') 150 $older

# settings before first start: one protected folder
$ud = Join-Path $env:APPDATA 'Reclaim'; New-Item -ItemType Directory -Force $ud | Out-Null
@{ protected = @($protDir); ntfy = ''; login = $false; remote = $true } | ConvertTo-Json | Set-Content (Join-Path $ud 'settings.json') -Encoding utf8

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
  $g = [Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $shots "$name.png")); $g.Dispose(); $bmp.Dispose()
}

$exe = "$env:LOCALAPPDATA\Programs\reclaim\Reclaim.exe"
$app = Start-Process $exe -PassThru
$token = $null
for ($i = 0; $i -lt 60 -and -not $token; $i++) { Start-Sleep 2; try { $token = (Get-Content (Join-Path $ud 'remote.json') | ConvertFrom-Json).token } catch {} }
if (-not $token) { throw 'remote.json never appeared' }
$h = @{ 'x-reclaim-token' = $token }
$api = 'http://127.0.0.1:18095/api'
$st = $null
for ($i = 0; $i -lt 90; $i++) { Start-Sleep 2; try { $st = Invoke-RestMethod "$api/state" -Headers $h; if ($st.last -and -not $st.scanning) { break } } catch {} }
if (-not $st.last) { throw 'no scan result' }
Start-Sleep 2; Shot '1-main'

# wrong token must be refused
$refused = $false; try { Invoke-RestMethod "$api/state" -Headers @{ 'x-reclaim-token' = 'nope' } | Out-Null } catch { $refused = $true }
if (-not $refused) { throw 'API accepted a wrong token' }

$items = @($st.last.items)
$items | ForEach-Object { Write-Host ("FOUND {0,-28} {1,8:N1}MB safe={2} targets={3}" -f $_.id, ($_.size / 1MB), $_.safe, @($_.targets).Count) }
$all = $items | ForEach-Object { @($_.targets) }
function Has($p) { return @($all | Where-Object { $_ -ieq $p }).Count -gt 0 }
function Check($cond, $msg) { if (-not $cond) { throw "FAILED: $msg" } else { Write-Host "OK  $msg" } }
Check (Has $junkTemp) 'old temp file found'
Check (-not (Has $freshTemp)) 'fresh temp file (in use today) left out'
Check (Has $stuck) 'stuck download found'
Check (-not (Has $real)) 'real movie in Downloads never listed'
Check (Has $dump) 'crash dump found'
Check (Has $leftDir) 'leftover folder of an uninstalled program found'
Check (-not ($all | Where-Object { $_ -like "$protDir*" })) 'protected folder never listed'
$left = $items | Where-Object { $_.id -eq "left:$leftDir" }
Check ($left -and -not $left.checked -and -not $left.safe) 'leftover is "check first" and not ticked'
Check (-not ($items | Where-Object { $_.targets -like "*\Programs\reclaim*" })) 'Reclaim itself never listed'

# clean through the phone API: temp + stuck download + crash dumps (not the leftover)
$ids = @($items | Where-Object { $_.id -in @('temp:0', 'stuck', 'crash') } | ForEach-Object { $_.id })
$r = Invoke-RestMethod "$api/clean" -Method Post -Headers $h -ContentType 'application/json' -Body (@{ ids = $ids } | ConvertTo-Json)
Write-Host ("CLEAN moved={0:N0}MB failed={1}" -f ($r.moved / 1MB), $r.failed)
Check ($r.ok) 'clean returned ok'
Check (-not (Test-Path $junkTemp)) 'old temp file removed'
Check (-not (Test-Path $stuck)) 'stuck download removed'
Check (-not (Test-Path $dump)) 'crash dump removed'
Check (Test-Path $real) 'real movie still there'
Check (Test-Path $freshTemp) 'fresh temp file still there'
Check (Test-Path $leftDir) 'leftover (not ticked) still there'
Check (Test-Path $protDir) 'protected folder still there'
$bin = (New-Object -ComObject Shell.Application).NameSpace(10).Items() | ForEach-Object { $_.Name }
Check ($bin -contains 'reclaim-e2e-old.bin' -or $bin -contains 'reclaim-e2e-old') 'old temp file is in the Recycle Bin (can be restored)'
Check ($bin -contains 'e2e-movie.mkv.crdownload' -or $bin -contains 'e2e-movie.mkv') 'stuck download is in the Recycle Bin'

# after cleaning a fresh scan runs by itself; the bin now shows as its own item, not ticked
for ($i = 0; $i -lt 60; $i++) { Start-Sleep 2; $st = Invoke-RestMethod "$api/state" -Headers $h; if (-not $st.scanning -and $st.last.why -eq 'after-clean') { break } }
$binItem = @($st.last.items) | Where-Object { $_.kind -eq 'bin' }
Check ($binItem -and -not $binItem.checked) 'Recycle Bin listed after cleaning, not ticked'
Start-Sleep 2; Shot '2-after-clean'

# phone page is served
$page = Invoke-WebRequest 'http://127.0.0.1:18095/' -UseBasicParsing
Check ($page.Content -match 'Reclaim') 'phone page served'

# ---------- deep scan ----------
function RandFile($path, $mb, $when, $seed) {
  New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
  $b = New-Object byte[] ($mb * 1MB); (New-Object Random $seed).NextBytes($b); [IO.File]::WriteAllBytes($path, $b)
  if ($when) { (Get-Item $path).LastWriteTime = $when }
}
$orig = Join-Path $env:USERPROFILE 'Documents\e2e-film.mkv'
$copy = Join-Path $dl 'e2e-film (1).mkv'
RandFile $orig 3 $older 7
RandFile $copy 3 $null 7
$inst = Join-Path $dl 'Reclaim-Setup-0.9.0.exe'; RandFile $inst 2 $older 11
$adobe = Join-Path $env:APPDATA 'Adobe\Common\Media Cache Files\e2e.cfa'; RandFile $adobe 4 $older 12
$model = Join-Path $env:USERPROFILE '.cache\whisper\e2etiny.pt'; RandFile $model 60 $older 13
Invoke-RestMethod "$api/deep" -Method Post -Headers $h -ContentType 'application/json' -Body '{}' | Out-Null
$t0 = Get-Date; $st = $null
do { Start-Sleep 10; $st = Invoke-RestMethod "$api/state" -Headers $h } while (($st.deepRunning -or -not $st.deep) -and ((Get-Date) - $t0).TotalMinutes -lt 35)
Check ($st.deep -and -not $st.deepRunning) ("deep scan finished in {0:N0}s, {1:N0} files" -f ($st.deep.ms / 1000), $st.deep.files)
$di = @($st.deep.items)
$di | ForEach-Object { Write-Host ("DEEP {0,-8} {1,9:N1}MB safe={2} {3} | {4}" -f $_.cat, ($_.size / 1MB), $_.safe, $_.title, $_.note) }
$dup = $di | Where-Object { $_.cat -eq 'dup' -and (@($_.targets) -contains $copy) }
Check ($dup) 'duplicate copy found'
Check ($dup -and -not (@($dup.targets) -contains $orig) -and $dup.keep -eq $orig) 'the original (in Documents, older) is the one that stays'
Check ($dup -and -not $dup.checked) 'duplicates not ticked by themselves'
$ins = $di | Where-Object { $_.cat -eq 'inst' -and $_.title -eq 'Reclaim-Setup-0.9.0.exe' }
Check ($ins -and $ins.safe) 'old installer of an installed program (Reclaim) found as safe'
Check ($di | Where-Object { $_.cat -eq 'adobe' }) 'Adobe media cache found'
$ai = $di | Where-Object { $_.cat -eq 'ai' -and $_.title -like '*e2etiny*' }
Check ($ai -and -not $ai.checked) 'AI model found, not ticked'
Check (@($st.deep.drives).Count -ge 1) 'folder map built for the drives'
Check ((@($st.deep.drives) | Where-Object { $_.root -eq 'C:\' }).fast) ('fast scan (MFT, through the admin helper) was used for C: - ' + [int]($st.deep.ms / 1000) + 's')
Start-Sleep 2; Shot '3-deep-done'
$r = Invoke-RestMethod "$api/clean" -Method Post -Headers $h -ContentType 'application/json' -Body (@{ ids = @($dup.id, $ins.id) } | ConvertTo-Json)
Check ($r.ok) 'deep clean ok'
Check (-not (Test-Path $copy)) 'duplicate copy moved to the Recycle Bin'
Check (Test-Path $orig) 'original kept'
Check (-not (Test-Path $inst)) 'old installer moved to the Recycle Bin'
Check (Test-Path $adobe) 'Adobe cache (not chosen) still there'

# a file that is open in another program stays, and the reason is known
function Api($path, $body) { Invoke-RestMethod "$api/$path" -Method Post -Headers $h -ContentType 'application/json' -Body ($body | ConvertTo-Json) -TimeoutSec 300 }
$adobeId = (@($di) | Where-Object { $_.cat -eq 'adobe' }).id
$lock = [IO.File]::Open($adobe, 'Open', 'Read', 'Read')
$r = Api 'clean' @{ ids = @($adobeId) }
Write-Host ($r | ConvertTo-Json -Compress)
Check ($r.failed -eq 1 -and $r.locked -eq 1 -and $r.nobin -eq 0) 'open file: stays, reported as in use'
$log = Get-Content (Join-Path $ud 'clean-log.json') -Raw -Encoding utf8 | ConvertFrom-Json
Write-Host ('LOG ' + (@($log)[0] | ConvertTo-Json -Compress))
Check (@('busy', 'denied') -contains @($log)[0].why) 'the log has the real reason'
$lock.Close()

# a file too big for the Recycle Bin: Recycle Bin limited to 1MB, app restarted
Stop-Process -Id $app.Id -Force; Start-Sleep 3
$guid = ([regex]'\{[0-9a-f-]+\}').Match((mountvol C: /L)).Value
$k = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$guid"
New-Item $k -Force | Out-Null
New-ItemProperty $k -Name MaxCapacity -Value 1 -PropertyType DWord -Force | Out-Null; New-ItemProperty $k -Name NukeOnDelete -Value 0 -PropertyType DWord -Force | Out-Null
# also a journal left from a run that was cut off
'{"at":1767225600000,"of":9,"done":4,"moved":5,"erased":0,"failed":0,"current":"C:\\x"}' | Set-Content (Join-Path $ud 'clean-run.json') -Encoding ascii
$app = Start-Process $exe -PassThru
for ($i = 0; $i -lt 60; $i++) { Start-Sleep 2; try { $st = Invoke-RestMethod "$api/state" -Headers $h; break } catch {} }
Start-Sleep 5
$hist = Get-Content (Join-Path $ud 'history.json') -Raw -Encoding utf8 | ConvertFrom-Json
Check (@($hist)[0].cut -and @($hist)[0].done -eq 4) 'a run that was cut off is in the history'
$r = Api 'clean' @{ ids = @($adobeId) }
Write-Host ($r | ConvertTo-Json -Compress)
Check ($r.nobin -eq 1 -and $r.locked -eq 0 -and (Test-Path $adobe)) 'file too big for the Recycle Bin: stays, and is not called "in use"'
Start-Sleep 2; Shot '5-nobin'
$r = Api 'erase-nobin' @{ yes = $false }
Check (-not $r.ok -and (Test-Path $adobe)) 'nothing is erased without a yes'
$r = Api 'erase-nobin' @{ yes = $true }
Check ($r.ok -and $r.erased -eq 4MB -and -not (Test-Path $adobe)) 'erased for good after a yes'
$st = Invoke-RestMethod "$api/state" -Headers $h
Check (@($st.nobin | Where-Object { $_ }).Count -eq 0) 'the banner is gone'
Check (-not (@($st.deep.items) | Where-Object { $_.cat -eq 'adobe' })) 'the Adobe card is gone too'

# the map tab, in the real window
Stop-Process -Id $app.Id -Force; Start-Sleep 3
$env:RECLAIM_SHOW_TAB = 'map'; $app = Start-Process $exe -PassThru; Start-Sleep 12; Shot '4-map'; $env:RECLAIM_SHOW_TAB = ''
Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue
Get-Process Reclaim -ErrorAction SilentlyContinue | Stop-Process -Force
Write-Host 'E2E OK'
