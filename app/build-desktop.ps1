# Builds the desktop app (SailPoint's UI Development Kit with Deployments and the deployment engine inside) as a
# Windows installer and program: release\desktop\. Each person runs it on their own computer and chooses, under
# Deployments > Settings, whether deployments are kept on that computer or in a shared network folder for a team.
#
#   powershell -ExecutionPolicy Bypass -File app\build-desktop.ps1     (or double-click Build-Desktop.cmd)
#
# Needs Node.js 20+ and Git, and internet access for the desktop runtime (Electron). Takes 15-25 minutes.
param([switch]$PackageOnly)   # -PackageOnly: reuse the last build and only package again
$ErrorActionPreference = 'Stop'
$app = $PSScriptRoot
$root = Split-Path $app -Parent
$uidk = Join-Path $app '.local\uidk'
$log = Join-Path $root 'release\desktop-build.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Force | Out-Null
trap { Write-Host "BUILD FAILED: $_" -ForegroundColor Red; Stop-Transcript | Out-Null; break }

function Step($t) { Write-Host ''; Write-Host "==> $t" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv, $dir) {
  Push-Location $dir
  try {
    $line = $exe + ' ' + (($argv | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' ')
    cmd /c "$line 2>&1" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$line failed (exit $LASTEXITCODE) in $dir" }
  } finally { Pop-Location }
}

# The same kit, engine and screens as the web version, freshly built.
if (-not $PackageOnly) { & (Join-Path $app 'run-local.ps1') -Rebuild -BuildOnly }

Step 'Adding the deployment engine to the desktop app'
$res = Join-Path $uidk 'resources\deployments-engine'
if (Test-Path $res) { Remove-Item -Recurse -Force $res }
New-Item -ItemType Directory -Force $res | Out-Null
Copy-Item -Recurse (Join-Path $root 'dist') (Join-Path $res 'dist')
Copy-Item (Join-Path $root 'package.json') $res
# The rules for reading SailPoint's answers (the build also puts a copy in dist\rules).
Copy-Item -Recurse (Join-Path $root 'rules') (Join-Path $res 'rules')
Run 'npm' @('install', '--omit=dev', '--ignore-scripts', '--no-package-lock', '--no-audit', '--no-fund') $res

Step 'Getting the desktop runtime (Electron)'
# The web build skips this download; the desktop app needs it.
Run 'node' @('node_modules\electron\install.js') $uidk

if (-not $PackageOnly) {
  Step 'Building the desktop screens'
  Run 'npm' @('run', 'build:prod') $uidk
  Run 'npm' @('run', 'electron:tsc') $uidk
}

Step 'Packaging the desktop app'
# Three files come out: an installer (Setup), a single-file program that needs no install (Portable), and a zip of
# the unpacked program. The packaging settings are in app\desktop-builder.json; the version comes from package.json.
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
Copy-Item (Join-Path $app 'desktop-builder.json') (Join-Path $uidk 'desktop-builder.json') -Force
$rel = Join-Path $uidk 'release'
if (Test-Path $rel) { Get-ChildItem $rel -File | Remove-Item -Force }
$base = @('electron-builder', 'build', '--win', '--publish', 'never', '--config', 'desktop-builder.json',
          "-c.extraMetadata.version=$version")
# Code signing is optional. When CSC_LINK (the .pfx file) and CSC_KEY_PASSWORD are set in the environment, the
# programs are signed and Windows shows the publisher's name. Without them they are unsigned and Windows SmartScreen
# asks people to confirm on first run.
if ($env:CSC_LINK) { Write-Host 'Signing with the certificate in CSC_LINK.' } else { $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false' }
# First try with the program's own name, icon and version written into the .exe. That needs a helper download
# which some computers can't unpack without Developer Mode or admin rights; if it fails, package without it.
try {
  Run 'npx' $base $uidk
} catch {
  if ($env:CSC_LINK) { throw }
  Write-Host 'Packaging again without writing the program details into the .exe (the helper could not be unpacked).' -ForegroundColor Yellow
  Run 'npx' ($base + '-c.win.signAndEditExecutable=false') $uidk
}

$out = Join-Path $root 'release\desktop'
New-Item -ItemType Directory -Force $out | Out-Null
function Pick($pattern) { Get-ChildItem $rel -File -Filter $pattern | Sort-Object LastWriteTime -Descending | Select-Object -First 1 }
$setup = Pick 'ISC-Deployment-Manager-Setup-*.exe'
$portable = Pick 'ISC-Deployment-Manager-Portable-*.exe'
$zip = Pick '*.zip'
if (-not $setup) { throw 'The installer was not produced (no Setup .exe in the kit''s release folder).' }
# A copy that is open (for example the portable app still running) can't be replaced; the others still are.
$inUse = @()
function Place($from, $name) {
  try { Copy-Item $from.FullName (Join-Path $out $name) -Force -ErrorAction Stop }
  catch { $script:inUse += $name }
}
Place $setup 'ISC-Deployment-Manager-Setup.exe'
if ($portable) { Place $portable 'ISC-Deployment-Manager-Portable.exe' }
if ($zip) { Place $zip 'ISC-Deployment-Manager-windows.zip' }
foreach ($n in $inUse) {
  Write-Host "  $n is in use (close the app), so it was not replaced. The new one is in $rel." -ForegroundColor Yellow
}
Step "Done (version $version): $out"
Write-Host '  ISC-Deployment-Manager-Setup.exe     installs for one person or for everyone on the computer, with'
Write-Host '                                       Start menu and desktop shortcuts and an uninstaller.'
Write-Host '                                       Silent install for IT: ISC-Deployment-Manager-Setup.exe /S  (add /allusers for all users)'
Write-Host '  ISC-Deployment-Manager-Portable.exe  runs without installing (slower to start: it unpacks itself each time).'
Write-Host '  ISC-Deployment-Manager-windows.zip   the unpacked program, for computers where installers are not allowed.'
Write-Host 'On first use: sign in to SailPoint in the app, open Deployments > Settings, and under "Where deployments are'
Write-Host 'kept" choose this computer or the team''s shared network folder.'
Write-Host 'BUILD OK'
Stop-Transcript | Out-Null
