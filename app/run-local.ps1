# Runs the app on this computer, without Docker: SailPoint's UI Development Kit with the Deployments
# screens, and the deployment engine. Then open http://localhost:3000 and sign in with ISC.
#
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1            (from the product folder)
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1 -Rebuild   (after changing the code)
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1 -BuildOnly (build only; start later)
#
# First run takes 10-15 minutes (downloads and builds the kit). Later runs start in seconds.
# Needs Node.js 20+ and Git. The first start asks for the sign-in client and saves it to app\.env; every
# other setting is made on the app's Settings page. Deployments and settings are kept in app\data.
param([switch]$Rebuild, [switch]$BuildOnly)
$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$app   = Join-Path $root 'app'
$local = Join-Path $app '.local'
$uidk  = Join-Path $local 'uidk'
$data  = Join-Path $app 'data'
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv, $dir) {
  Push-Location $dir
  try {
    & $exe @argv
    if ($LASTEXITCODE -ne 0) { throw "$exe $($argv -join ' ') failed (exit $LASTEXITCODE) in $dir" }
  } finally { Pop-Location }
}

# ---- checks
foreach ($tool in 'node', 'npm', 'git') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed or not on PATH." }
}
$major = [int]((node -v).TrimStart('v').Split('.')[0])
if ($major -lt 20) { throw "Node.js 20 or later is needed (found $(node -v))." }
# ---- engine
if ($Rebuild -or -not (Test-Path (Join-Path $root 'dist\index.js'))) {
  Step 'Building the deployment engine'
  Run 'npm' @('ci', '--no-audit', '--no-fund') $root
  Run 'npm' @('run', 'build') $root
}

$addonsDue = $false
# ---- UI Development Kit at the tested version, with the Deployments screens
$commit = (Get-Content (Join-Path $app 'UIDK_COMMIT')).Trim()
if (-not (Test-Path $uidk)) {
  Step 'Downloading the UI Development Kit'
  New-Item -ItemType Directory -Force $local | Out-Null
  Run 'git' @('-c', 'core.autocrlf=false', 'clone', 'https://github.com/sailpoint-oss/ui-development-kit.git', $uidk) $local
  Run 'git' @('-c', 'core.autocrlf=false', 'checkout', '-q', $commit) $uidk
  Run 'git' @('apply', '--whitespace=nowarn', (Join-Path $app 'uidk-deployments.patch')) $uidk
  $Rebuild = $true
  $addonsDue = $true
} elseif ($Rebuild) {
  Step 'Re-applying the Deployments screens'
  Run 'git' @('-c', 'core.autocrlf=false', 'checkout', '-q', '--', '.') $uidk
  Run 'git' @('clean', '-fdq', '--', 'projects', 'server/controllers', 'app/deployments') $uidk
  Run 'git' @('apply', '--whitespace=nowarn', (Join-Path $app 'uidk-deployments.patch')) $uidk
  $addonsDue = $true
}
# ---- Other kit components (each brings an add-to-kit.mjs). The steps above reset the kit, which
# removes them, so they're added again after the Deployments patch and before the build.
# Put each component's folder in app\kit-addons\, or list folders in KIT_ADDONS (separated by ;).
if ($addonsDue) {
  $addonDirs = @()
  $addonRoot = Join-Path $app 'kit-addons'
  if (Test-Path $addonRoot) { $addonDirs += Get-ChildItem $addonRoot -Directory | ForEach-Object { $_.FullName } }
  if ($env:KIT_ADDONS) { $addonDirs += $env:KIT_ADDONS.Split(';') | Where-Object { $_.Trim() } | ForEach-Object { $_.Trim() } }
  foreach ($d in $addonDirs) {
    $script = Join-Path $d 'add-to-kit.mjs'
    if (Test-Path $script) {
      Step "Adding kit component: $(Split-Path $d -Leaf)"
      Run 'node' @($script, $uidk) $d
    } else {
      Write-Warning "No add-to-kit.mjs in $d - skipped."
    }
  }
}
$server = Join-Path $uidk 'server'
if ($Rebuild -or -not (Test-Path (Join-Path $server 'public\index.html'))) {
  # --ignore-scripts skips the desktop app's downloads and native modules (Electron, keytar), which
  # the web version doesn't use and which can need extra build tools on Windows.
  Step 'Installing the kit (several minutes the first time)'
  Run 'npm' @('ci', '--ignore-scripts', '--no-audit', '--no-fund') $uidk
  Step 'Building the screens'
  Run 'npm' @('run', 'build', '--', '-c', 'web-production') $uidk
  Step 'Building the kit server'
  Run 'npm' @('ci', '--no-audit', '--no-fund') $server
  Run 'npm' @('run', 'build') $server
  $public = Join-Path $server 'public'
  if (Test-Path $public) { Remove-Item -Recurse -Force $public }
  Copy-Item -Recurse (Join-Path $uidk 'dist') $public
}

if ($BuildOnly) {
  Step 'Build finished. Start the app with Start-Deployment-Manager.cmd.'
  exit 0
}

# ---- settings from app\.env
# Only the sign-in client is needed to start. Everything else (SailPoint API clients, email, Teams, Slack,
# ServiceNow, Jira, evidence storage) is entered by an admin on the app's Settings page.
$envFile = Join-Path $app '.env'
$settings = @{}
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    $t = $line.Trim()
    if ($t -eq '' -or $t.StartsWith('#') -or -not $t.Contains('=')) { continue }
    $k, $v = $t.Split('=', 2)
    $settings[$k.Trim()] = $v.Trim().Trim('"').Trim("'")
  }
}
$ask = @(
  @{ Key = 'TENANT_URL';    Prompt = 'SailPoint tenant address for signing in (e.g. https://acme.identitynow.com)'; Secret = $false },
  @{ Key = 'CLIENT_ID';     Prompt = 'Sign-in client ID (an Authorization Code OAuth client in that tenant)';      Secret = $false },
  @{ Key = 'CLIENT_SECRET'; Prompt = 'Sign-in client secret (hidden as you type)';                               Secret = $true }
)
$missing = @($ask | Where-Object { -not $settings[$_.Key] })
if ($missing.Count) {
  Write-Host ''
  Write-Host 'First start: the app needs the SailPoint OAuth client you sign in with.'
  Write-Host "Create it in SailPoint: Admin > Global > Security Settings > API Management > New, grant type Authorization Code,"
  Write-Host "redirect URL http://localhost:$(if ($settings['PORT']) { $settings['PORT'] } else { '3000' })/api/oauth/callback"
  Write-Host 'Everything else is set up later on the app''s Settings page.'
  Write-Host ''
  foreach ($q in $missing) {
    do {
      if ($q.Secret) {
        $sec = Read-Host -Prompt $q.Prompt -AsSecureString
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try { $val = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
      } else {
        $val = Read-Host -Prompt $q.Prompt
      }
      $val = "$val".Trim()
      if ($q.Key -eq 'TENANT_URL' -and $val -and $val -notmatch '^https://') { Write-Host '  It must start with https://'; $val = '' }
    } while (-not $val)
    $settings[$q.Key] = $val
  }
  # Saved for the next start. The file is readable by this Windows account only.
  $lines = @()
  if (Test-Path $envFile) { $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^\s*(TENANT_URL|CLIENT_ID|CLIENT_SECRET)\s*=' }) }
  else { $lines = @('# Sign-in client for the Deployments app. Everything else is set up on the app''s Settings page.') }
  foreach ($q in $ask) { $lines += "$($q.Key)=$($settings[$q.Key])" }
  [IO.File]::WriteAllLines($envFile, $lines, (New-Object System.Text.UTF8Encoding $false))
  try {
    $acl = Get-Acl $envFile
    $acl.SetAccessRuleProtection($true, $false)
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $acl.SetAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($me, 'FullControl', 'Allow')))
    Set-Acl $envFile $acl
  } catch { Write-Warning "Couldn't limit who can read app\.env: $($_.Exception.Message)" }
  Write-Host 'Saved to app\.env.'
}
foreach ($k in 'JWT_SECRET', 'SESSION_SECRET') {
  if (-not $settings[$k]) { $settings[$k] = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N') }
}

# ---- data folder and a starter policy
New-Item -ItemType Directory -Force (Join-Path $data 'runs') | Out-Null
$policy = Join-Path $data 'policy.json'
if (-not (Test-Path $policy)) {
  $starter = @'
{
  "min_approvals": 1,
  "forbid_self_approval": true,
  "forbid_approver_as_deployer": true,
  "require_ticket": true,
  "roles": { "authors": {}, "approvers": {}, "deployers": {} },
  "app_url": "http://localhost:3000"
}
'@
  # Written without a byte order mark (PowerShell 5's -Encoding utf8 adds one).
  [IO.File]::WriteAllText($policy, $starter, (New-Object System.Text.UTF8Encoding $false))
  Write-Host "Created app\data\policy.json. Next: sign in as a SailPoint tenant admin and open Deployments > Settings"
  Write-Host "to set up the connections."
}

# ---- start
foreach ($k in $settings.Keys) { Set-Item "env:$k" $settings[$k] }
$env:PORT = if ($settings['PORT']) { $settings['PORT'] } else { '3000' }
$url = "http://localhost:$($env:PORT)"
if (-not $settings['WEBSITE_URL'])  { $env:WEBSITE_URL = $url }
if (-not $settings['REDIRECT_URI']) { $env:REDIRECT_URI = "$url/api/oauth/callback" }
$env:NODE_ENV = 'production'
$env:ISCDM_ENGINE_MODULE = Join-Path $root 'dist\index.js'
$env:ISCDM_DATA = $data
$env:ISCDM_RUNS = Join-Path $data 'runs'
$env:ISCDM_POLICY = $policy

Step "Starting on $url (press Ctrl+C to stop)"
Write-Host "Sign-in client redirect URL must be: $($env:REDIRECT_URI)"
Start-Job -ScriptBlock { param($u) Start-Sleep 4; Start-Process $u } -ArgumentList $url | Out-Null
Run 'node' @('dist\web-api.js') $server
