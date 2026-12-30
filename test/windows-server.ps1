# The server setup for Windows, tried on a real Windows Server: installed, answered over HTTPS, stopped, updated, given a new
# certificate, put behind a proxy and removed. Usage: test\windows-server.ps1 <the unzipped download> <version>
param([Parameter(Mandatory)][string]$Folder, [string]$Version = '')
$ErrorActionPreference = 'Stop'
$Name = 'deployments.acme.example'; $Site = "https://$Name"; $Task = 'ISC Deployment Manager'
$Program = Join-Path $env:ProgramFiles $Task; $Data = Join-Path $env:ProgramData $Task
$Work = Join-Path $env:TEMP "iscdm-$(Get-Random)"; New-Item -ItemType Directory $Work | Out-Null
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$bad = 0
function Check($name, $ok, $detail = '') { if ($ok) { Write-Host "ok   $name" } else { Write-Host "FAIL $name $detail"; $script:bad++ } }
function Secret($s) { ConvertTo-SecureString $s -AsPlainText -Force }
function Pfx($dns, $file) {
  $c = New-SelfSignedCertificate -DnsName $dns -CertStoreLocation Cert:\LocalMachine\My -NotAfter (Get-Date).AddDays(30)
  Export-PfxCertificate -Cert $c -FilePath $file -Password (Secret 'made-up') | Out-Null
  $cer = "$file.cer"; Export-Certificate -Cert $c -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Remove-Item "Cert:\LocalMachine\My\$($c.Thumbprint)" -DeleteKey -Force
  $c.Thumbprint
}
function Install([string[]]$more) {
  # As IT would run it: another PowerShell, whose exit code counts.
  $line = "`$s = ConvertTo-SecureString 'made-up' -AsPlainText -Force; & '$Folder\server\Install-Server.ps1' $($more -join ' '); exit `$LASTEXITCODE"
  $out = & powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $line 2>&1 | Out-String
  @{ code = $LASTEXITCODE; out = $out }
}
function Answers($url) { foreach ($i in 1..100) { try { return Invoke-RestMethod "$url/api/config" -TimeoutSec 5 } catch { $script:last = $_.Exception.Message; Start-Sleep 1 } }; $null }
function Serving { $t = New-Object Net.Sockets.TcpClient('127.0.0.1', 443); $s = New-Object Net.Security.SslStream($t.GetStream(), $false, { $true }); $s.AuthenticateAsClient($Name); $x = $s.RemoteCertificate.GetCertHashString(); $s.Dispose(); $t.Dispose(); $x }

Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`r`n127.0.0.1 $Name"
$one = Pfx $Name "$Work\one.pfx"; $two = Pfx $Name "$Work\two.pfx"; Pfx 'other.acme.example' "$Work\other.pfx" | Out-Null
$before = @(Get-ChildItem Cert:\LocalMachine\My).Count
$all = @("-Address $Site", '-CertificatePassword $s', '-TenantUrl https://acme.identitynow.com', '-ClientId made-up-id', '-ClientSecret $s')

$r = Install ($all + "-CertificateFile '$Work\other.pfx'")
Check 'a certificate for another address is refused' ($r.code -eq 1 -and $r.out -match 'not for deployments\.acme\.example') $r.out
$web = $null -ne (Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue)
if ($web) {
  # GitHub's machines have IIS on port 80, as a customer's server may.
  $r = Install ($all + "-CertificateFile '$Work\one.pfx'")
  Check 'with IIS on port 80 it is installed, and says so' ($r.code -eq 0 -and $r.out -match 'Port 80 is used by another program' -and $null -ne (Answers $Site)) $r.out
  Stop-Service W3SVC, WAS -Force -ErrorAction SilentlyContinue; & net stop http /y | Out-Null
}
$r = Install ($all + "-CertificateFile '$Work\one.pfx'")
Write-Host $r.out
Check 'installed' ($r.code -eq 0 -and $r.out -match 'is running\. Open https://deployments\.acme\.example') $r.code
$c = Answers $Site
Check 'it answers HTTPS with the certificate, which Windows accepts' ($null -ne $c) $last
if ($Version) { Check 'the version is right' ($c.version -eq $Version) $c.version }
Check 'the certificate is the one given' ((Serving) -eq $one)
Check 'nothing is left in the certificate store' (@(Get-ChildItem Cert:\LocalMachine\My).Count -eq $before)
Check 'the screens are there' ((Invoke-WebRequest -UseBasicParsing "$Site/").Content -match '<app-root>')
Check 'signing in is set up' ((Invoke-RestMethod "$Site/api/auth/me").signInReady -eq $true)
$plain = [Net.WebRequest]::Create("http://$Name/x"); $plain.AllowAutoRedirect = $false; $ans = $(try { $plain.GetResponse() } catch { $_.Exception.InnerException.Response })
Check 'http sends people on to https' ([int]$ans.StatusCode -eq 301 -and $ans.Headers['Location'] -eq "$Site/x") $ans.Headers['Location']; $ans.Close()
$node = Join-Path $Program 'node.exe'
$p = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq $node }
Check 'it runs as LOCAL SERVICE, not as an administrator' ((Invoke-CimMethod -InputObject $p -MethodName GetOwner).User -eq 'LOCAL SERVICE')
$who = @((Get-Acl $Data).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)
Check 'only administrators and the app open its data' (($who -join ',') -eq 'S-1-5-18,S-1-5-19,S-1-5-32-544') ($who -join ',')
Check 'the firewall lets people in' (@(Get-NetFirewallRule -DisplayName $Task).Count -eq 1)
$t = Get-ScheduledTask -TaskName $Task
Check 'it starts with Windows' (@($t.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' }).Count -eq 1)

Stop-Process -Id $p.ProcessId -Force; Start-Sleep 2
Check 'stopped by force, it is back within two minutes' ($null -ne (Answers $Site)) $last

Set-Content (Join-Path $Data 'policy.json') '{"min_approvals":2}'
Add-Content (Join-Path $Data 'server.env') 'ISCDM_ADDED_BY_HAND=yes'
$r = Install @()
Check 'updated without asking anything again' ($r.code -eq 0 -and $r.out -match 'Updating' -and $null -ne (Answers $Site)) $r.out
Check 'settings and lines added by hand are kept' ((Get-Content (Join-Path $Data 'policy.json') -Raw) -match '"min_approvals":2' -and (Get-Content (Join-Path $Data 'server.env') -Raw) -match 'ISCDM_ADDED_BY_HAND=yes')
$r = Install @("-CertificateFile '$Work\two.pfx'", '-CertificatePassword $s')
Check 'a new certificate is put in place' ($r.code -eq 0 -and (Serving) -eq $two) $r.out

$l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 3999); $l.Start()
$r = Install @('-BehindProxy', '-Port 3999')
Check 'an update that goes wrong starts the app that was there again' ($r.code -eq 1 -and $r.out -match 'used by another program' -and $r.out -match 'has been started again' -and $null -ne (Answers $Site)) $r.out
$l.Stop()

$r = Install @('-BehindProxy')
Check 'behind a proxy it listens on this computer only' ($r.code -eq 0 -and (Get-NetTCPConnection -LocalPort 3000 -State Listen).LocalAddress -eq '127.0.0.1' -and @(Get-NetFirewallRule -DisplayName $Task -ErrorAction SilentlyContinue).Count -eq 0) $r.out

& powershell -NoProfile -ExecutionPolicy Bypass -File "$Folder\server\Uninstall-Server.ps1" | Out-Host
Check 'removed, with the data kept' (-not (Test-Path $Program) -and (Test-Path (Join-Path $Data 'policy.json')) -and -not (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) -and @(Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node }).Count -eq 0)
if ($bad) { Get-Content (Join-Path $Data 'logs\server.log') -Tail 30 -ErrorAction SilentlyContinue }
& powershell -NoProfile -ExecutionPolicy Bypass -File "$Folder\server\Uninstall-Server.ps1" -RemoveData | Out-Host
Check 'and with -RemoveData the data goes too' (-not (Test-Path $Data))
if ($bad) { Write-Host "$bad failed"; exit 1 }
Write-Host 'The Windows server setup works.'
