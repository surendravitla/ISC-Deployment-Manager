# Runs the app on this computer from the source, without Docker. Then open http://localhost:3000.
#
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1            (from the product folder)
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1 -Rebuild   (after changing or updating the code)
#   powershell -ExecutionPolicy Bypass -File app\run-local.ps1 -BuildOnly (build only; start later)
#
# The first run builds the app (a few minutes). Later runs start in seconds. Needs Node.js 22 or later.
# The first start asks for the sign-in client and saves it to app\.env; press Enter to look around with sample
# deployments first. Every other setting is made on the app's Settings page. Deployments and settings are kept
# in app\data.
param([switch]$Rebuild, [switch]$BuildOnly)
$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$app   = Join-Path $root 'app'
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
foreach ($tool in 'node', 'npm') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed or not on PATH." }
}
$major = [int]((node -v).TrimStart('v').Split('.')[0])
if ($major -lt 22) { throw "Node.js 22 or later is needed (found $(node -v))." }
# ---- build
$main = Join-Path $root 'dist\server\main.js'
$screens = Join-Path $root 'ui\dist'
if ($Rebuild -or -not (Test-Path $main)) {
  Step 'Building the engine and the server'
  Run 'npm' @('ci', '--no-audit', '--no-fund') $root
  Run 'npm' @('run', 'build') $root
}
if ($Rebuild -or -not (Test-Path (Join-Path $screens 'index.html'))) {
  Step 'Building the screens (a few minutes the first time)'
  Run 'npm' @('run', 'build:ui') $root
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
  Write-Host 'First start: the app needs the SailPoint OAuth client people sign in with.'
  Write-Host "Create it in SailPoint: Admin > Global > Security Settings > API Management > New, grant types Authorization Code and Refresh Token,"
  Write-Host "redirect URL http://localhost:$(if ($settings['PORT']) { $settings['PORT'] } else { '3000' })/api/oauth/callback"
  Write-Host 'To look around with sample deployments first, press Enter at the tenant address.'
  Write-Host ''
  $later = $false
  foreach ($q in $missing) {
    if ($later) { break }
    do {
      if ($q.Secret) {
        $sec = Read-Host -Prompt $q.Prompt -AsSecureString
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
        try { $val = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
      } else {
        $val = Read-Host -Prompt $q.Prompt
      }
      $val = "$val".Trim()
      if ($q.Key -eq 'TENANT_URL' -and $val -and $val -notmatch '^https://') { Write-Host '  It must start with https://'; $val = ''; continue }
      if ($q.Key -eq 'TENANT_URL' -and -not $val) { $later = $true; break }
    } while (-not $val)
    if ($later) { break }
    $settings[$q.Key] = $val
  }
  if (-not $later) {
  # Saved for the next start. The file is readable by this Windows account only.
  $lines = @()
  if (Test-Path $envFile) { $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^\s*(TENANT_URL|CLIENT_ID|CLIENT_SECRET)\s*=' }) }
  else { $lines = @('# Sign-in client for ISC Deployment Manager. Everything else is set up on the app''s Settings page.') }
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
  } else { foreach ($q in $ask) { $settings.Remove($q.Key) } }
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
# Only this computer can reach it, unless HOST says otherwise.
if (-not $env:HOST) { $env:HOST = '127.0.0.1' }
$env:ISCDM_PUBLIC = $screens
$env:ISCDM_DATA = $data
$env:ISCDM_RUNS = Join-Path $data 'runs'
$env:ISCDM_POLICY = $policy

Step "Starting on $url (press Ctrl+C to stop)"
Write-Host "Sign-in client redirect URL must be: $($env:REDIRECT_URI)"
Start-Job -ScriptBlock { param($u) Start-Sleep 4; Start-Process $u } -ArgumentList $url | Out-Null
Run 'node' @($main) $root
