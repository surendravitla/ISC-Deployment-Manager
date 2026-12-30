<#
.SYNOPSIS
  Installs ISC Deployment Manager as a server on Windows, or updates it. No Docker, no IIS and no other program is needed.
.DESCRIPTION
  Copies the app to "C:\Program Files\ISC Deployment Manager" and keeps deployments and settings in
  "C:\ProgramData\ISC Deployment Manager", which only administrators and the app can open. A scheduled task starts it with
  Windows as LOCAL SERVICE, and again within a minute when it stops. It answers HTTPS itself with your certificate.
  Run it again from a newer download to update, or with -CertificateFile to replace the certificate: what was entered is kept.
.PARAMETER Address
  The address people open, for example https://deployments.company.com
.PARAMETER CertificateFile
  The certificate for that address as a .pfx file with its private key.
.PARAMETER BehindProxy
  Another web server or load balancer answers HTTPS and passes requests on to http://127.0.0.1:3000 of this computer.
#>
[CmdletBinding()]
param(
  [string]$Address, [string]$CertificateFile, [securestring]$CertificatePassword,
  [string]$TenantUrl, [string]$ClientId, [securestring]$ClientSecret,
  [int]$Port = 0, [switch]$BehindProxy,
  [string]$ProgramFolder = (Join-Path $env:ProgramFiles 'ISC Deployment Manager'),
  [string]$DataFolder = (Join-Path $env:ProgramData 'ISC Deployment Manager')
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
$Task = 'ISC Deployment Manager'
$from = Split-Path -Parent $PSScriptRoot

# True while the app that was there is stopped for its update: whatever goes wrong meanwhile, it is started again.
$script:Stopped = $false
function Fail($text) {
  Write-Host ''; Write-Host $text -ForegroundColor Red
  if ($script:Stopped) {
    $script:Stopped = $false
    try {
      Enable-ScheduledTask -TaskName $Task | Out-Null; Start-ScheduledTask -TaskName $Task
      Write-Host 'The app that was there has been started again.' -ForegroundColor Yellow
    } catch { Write-Host "The app that was there could not be started again: $($_.Exception.Message)" -ForegroundColor Red }
  }
  exit 1
}
function Plain([securestring]$s) { [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
trap { Fail "Not installed: $($_.Exception.Message)" }

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'Run this as an administrator.' }
foreach ($f in 'node.exe', 'app\dist\server\main.js', 'server\start-server.cjs') {
  if (-not (Test-Path (Join-Path $from $f))) { Fail "$f is missing. Unzip the whole download and start again." }
}

# What was entered at an earlier install.
$envFile = Join-Path $DataFolder 'server.env'
$kept = @{}
if (Test-Path $envFile) {
  foreach ($line in [IO.File]::ReadAllLines($envFile)) { if ($line -match '^\s*([A-Z_]+)=(.*)$') { $kept[$Matches[1]] = $Matches[2] } }
}
$update = $kept.Count -gt 0
function Kept($name) { if ($kept.ContainsKey($name)) { $kept[$name] } else { '' } }
Write-Host $(if ($update) { 'Updating ISC Deployment Manager on this computer.' } else { 'Installing ISC Deployment Manager as a server on this computer.' })

# ---------------------------------------------------------------- the address
if (-not $Address) { $Address = Kept 'WEBSITE_URL' }
if (-not $Address) { $Address = Read-Host 'Web address people will open, for example https://deployments.company.com' }
$Address = $Address.Trim().TrimEnd('/')
if ($Address -notmatch '^https?://') { $Address = "https://$Address" }
$uri = $null
if (-not [Uri]::TryCreate($Address, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.AbsolutePath -ne '/') {
  Fail "$Address is not an address the app can use. It looks like https://deployments.company.com, with nothing after the name."
}
if (-not $BehindProxy -and $update -and -not $CertificateFile -and (Kept 'HOST') -eq '127.0.0.1') { $BehindProxy = $true }
$wasProxy = (Kept 'HOST') -eq '127.0.0.1'
if ($Port -eq 0) { $Port = $(if (-not $BehindProxy) { $uri.Port } elseif ($wasProxy -and (Kept 'PORT')) { [int](Kept 'PORT') } else { 3000 }) }

# ---------------------------------------------------------------- the folder for the data, closed to everybody else
New-Item -ItemType Directory -Force -Path $DataFolder | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($who in @(@('S-1-5-18', 'FullControl'), @('S-1-5-32-544', 'FullControl'), @('S-1-5-19', 'Modify'))) {
  $sid = New-Object Security.Principal.SecurityIdentifier($who[0])
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, $who[1], 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
}
Set-Acl -Path $DataFolder -AclObject $acl

# ---------------------------------------------------------------- the certificate
$pfx = Join-Path $DataFolder 'certificate.pfx'
$pfxPassword = Kept 'HTTPS_PASSWORD'
if (-not $BehindProxy) {
  if (-not $CertificateFile -and -not (Test-Path $pfx)) {
    $CertificateFile = (Read-Host "Certificate for $($uri.Host): path of the .pfx file").Trim('"', ' ')
  }
  if ($CertificateFile) {
    if (-not (Test-Path $CertificateFile)) { Fail "There is no file $CertificateFile." }
    if ($null -eq $CertificatePassword) { $CertificatePassword = Read-Host 'Password of the .pfx file (not shown)' -AsSecureString }
    $file = (Resolve-Path $CertificateFile).Path
    # Taken in and written again: older .pfx files use a protection that the app's Node.js no longer reads.
    $flags = [Security.Cryptography.X509Certificates.X509KeyStorageFlags]'Exportable'
    $all = New-Object Security.Cryptography.X509Certificates.X509Certificate2Collection
    try { $all.Import($file, (Plain $CertificatePassword), $flags) } catch { Fail "The certificate file can't be opened: $($_.Exception.Message.Trim())" }
    $own = @($all | Where-Object { $_.HasPrivateKey }) | Select-Object -First 1
    if (-not $own) { Fail 'The .pfx file has no private key in it. Export the certificate again with its private key.' }
    if ($own.NotAfter -lt (Get-Date)) { Fail "The certificate ended on $($own.NotAfter.ToString('yyyy-MM-dd'))." }
    $names = @($own.DnsNameList | ForEach-Object { $_.Unicode })
    $fits = @($names | Where-Object { $_ -eq $uri.Host -or ($_.StartsWith('*.') -and $uri.Host.Substring($uri.Host.IndexOf('.') + 1) -eq $_.Substring(2)) }).Count -gt 0
    if (-not $fits) { Fail "The certificate is for $($names -join ', '), not for $($uri.Host). Browsers would refuse it." }
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pfxPassword = [Convert]::ToBase64String($bytes)
    $secure = ConvertTo-SecureString $pfxPassword -AsPlainText -Force
    # Goes through the computer's certificate store for a moment, and leaves nothing there that wasn't there before.
    $had = @(Get-ChildItem Cert:\LocalMachine\My | ForEach-Object { $_.Thumbprint })
    $temp = @(Import-PfxCertificate -FilePath $file -Password $CertificatePassword -CertStoreLocation Cert:\LocalMachine\My -Exportable)
    try {
      $mine = $temp | Where-Object { $_.Thumbprint -eq $own.Thumbprint } | Select-Object -First 1
      Export-PfxCertificate -Cert $mine -FilePath $pfx -Password $secure -ChainOption BuildChain -CryptoAlgorithmOption AES256_SHA256 -Force | Out-Null
    } finally {
      foreach ($c in $temp) { if ($c.Thumbprint -notin $had) { Remove-Item "Cert:\LocalMachine\My\$($c.Thumbprint)" -DeleteKey -Force -ErrorAction SilentlyContinue } }
    }
    Write-Host "Certificate for $($uri.Host), valid until $($own.NotAfter.ToString('yyyy-MM-dd'))."
  }
}

# ---------------------------------------------------------------- the tenant people sign in to
if (-not $TenantUrl) { $TenantUrl = Kept 'TENANT_URL' }
if (-not $ClientId) { $ClientId = Kept 'CLIENT_ID' }
$secret = $(if ($null -ne $ClientSecret) { Plain $ClientSecret } else { Kept 'CLIENT_SECRET' })
if (-not $TenantUrl -or -not $ClientId -or -not $secret) {
  Write-Host ''
  Write-Host 'In the tenant people sign in to: Admin > Global > Security Settings > API Management > New.'
  Write-Host 'Grant types Authorization Code and Refresh Token, scope sp:scopes:all, and this redirect URL:'
  Write-Host "  $Address/api/oauth/callback" -ForegroundColor Cyan
  if (-not $TenantUrl) { $TenantUrl = Read-Host 'Tenant address, for example https://acme.identitynow.com' }
  if (-not $ClientId) { $ClientId = Read-Host 'Client ID' }
  if (-not $secret) { $secret = Plain (Read-Host 'Client secret (not shown)' -AsSecureString) }
}
$TenantUrl = $TenantUrl.Trim().TrimEnd('/')
if ($TenantUrl -notmatch '^https?://') { $TenantUrl = "https://$TenantUrl" }

# ---------------------------------------------------------------- stop the old one, copy the program, write the settings
if (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) {
  $script:Stopped = $true
  Disable-ScheduledTask -TaskName $Task | Out-Null
  Stop-ScheduledTask -TaskName $Task
}
$node = Join-Path $ProgramFolder 'node.exe'
Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | ForEach-Object {
  # It may have ended by itself a moment ago, as its task was stopped.
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
  try { $_.WaitForExit(10000) | Out-Null } catch { }
}
$busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($busy) {
  $other = (Get-Process -Id $busy.OwningProcess -ErrorAction SilentlyContinue).ProcessName
  Fail "Port $Port is used by another program ($other). Stop it, or give the app another port with -Port."
}
# Port 80 only sends people on who type the address without https. Another web server, such as IIS, may have it already.
$redirect = -not $BehindProxy -and $Port -eq 443
if ($redirect -and (Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue)) {
  $redirect = $false
  Write-Host 'Port 80 is used by another program, for example IIS. That is no problem: people open the address with https.' -ForegroundColor Yellow
}
if ((Resolve-Path $from).Path -ne $ProgramFolder) {
  & robocopy $from $ProgramFolder /MIR /NFL /NDL /NJH /NJS /NP /R:3 /W:2 | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "The program could not be copied to $ProgramFolder (robocopy $LASTEXITCODE)." }
  $global:LASTEXITCODE = 0
}
$own = [ordered]@{ WEBSITE_URL = $Address; PORT = $Port; TENANT_URL = $TenantUrl; CLIENT_ID = $ClientId.Trim(); CLIENT_SECRET = $secret.Trim() }
if ($BehindProxy) { $own.HOST = '127.0.0.1'; $own.ISCDM_SERVER = '1' } else { $own.HTTPS_PFX = $pfx; $own.HTTPS_PASSWORD = $pfxPassword; if ($redirect) { $own.HTTPS_REDIRECT_PORT = 80 } }
# Lines somebody added by hand, such as ISCDM_SECRETS_KEY, stay.
foreach ($k in $kept.Keys) { if (-not $own.Contains($k) -and $k -notin 'HOST', 'ISCDM_SERVER', 'HTTPS_PFX', 'HTTPS_PASSWORD', 'HTTPS_REDIRECT_PORT') { $own[$k] = $kept[$k] } }
[IO.File]::WriteAllLines($envFile, [string[]](@('# Written by Install-Server.ps1. Restart the scheduled task "ISC Deployment Manager" after a change.') + @($own.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })))

# ---------------------------------------------------------------- the firewall and the task
Get-NetFirewallRule -DisplayName $Task -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (-not $BehindProxy) {
  $ports = @($Port); if ($redirect) { $ports += 80 }
  New-NetFirewallRule -DisplayName $Task -Direction Inbound -Action Allow -Protocol TCP -LocalPort $ports -Program $node | Out-Null
}
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$(Join-Path $ProgramFolder 'server\start-server.cjs')`" `"$DataFolder`"" -WorkingDirectory $ProgramFolder
# With Windows, and looked at every minute: one that stopped is started again, one that runs is left alone.
$triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)))
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$as = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount
Register-ScheduledTask -TaskName $Task -Action $action -Trigger $triggers -Settings $settings -Principal $as -Force -Description 'Moves SailPoint configuration between tenants. Started with Windows.' | Out-Null
$script:Stopped = $false
Start-ScheduledTask -TaskName $Task

# ---------------------------------------------------------------- does it answer
$log = Join-Path $DataFolder 'logs\server.log'
$ask = "require('$(if ($BehindProxy) { 'http' } else { 'https' })').get({host:'127.0.0.1',port:$Port,path:'/api/config',servername:'$($uri.Host)',rejectUnauthorized:false,headers:{host:'$($uri.Authority)'}},r=>{let b='';r.on('data',x=>b+=x);r.on('end',()=>{console.log(b);process.exit(r.statusCode===200?0:1)})}).on('error',()=>process.exit(1))"
$answer = $null
foreach ($i in 1..60) {
  $answer = & $node -e $ask 2>$null
  if ($LASTEXITCODE -eq 0) { break }
  $answer = $null; Start-Sleep 1
}
$global:LASTEXITCODE = 0
if (-not $answer) {
  if (Test-Path $log) { Get-Content $log -Tail 8 }
  Fail "The app was installed but does not answer. The lines above are the end of its log, $log"
}
$version = ($answer | ConvertFrom-Json).version
Write-Host ''
Write-Host "ISC Deployment Manager $version is running. Open $Address" -ForegroundColor Green
Write-Host "It starts with Windows. Deployments and settings are kept in $DataFolder. Back that folder up."
if (-not (Resolve-DnsName $uri.Host -ErrorAction SilentlyContinue)) { Write-Host "$($uri.Host) is not known in DNS yet: it has to point to this computer." -ForegroundColor Yellow }
