<#
.SYNOPSIS
  Removes the server from this Windows computer. Deployments and settings are kept, unless -RemoveData is given.
#>
[CmdletBinding()]
param(
  [switch]$RemoveData,
  [string]$ProgramFolder = (Join-Path $env:ProgramFiles 'ISC Deployment Manager'),
  [string]$DataFolder = (Join-Path $env:ProgramData 'ISC Deployment Manager')
)
$ErrorActionPreference = 'Stop'
$Task = 'ISC Deployment Manager'
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Write-Host 'Run this as an administrator.' -ForegroundColor Red; exit 1 }
if (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) {
  Disable-ScheduledTask -TaskName $Task | Out-Null
  Stop-ScheduledTask -TaskName $Task
  Unregister-ScheduledTask -TaskName $Task -Confirm:$false
}
$node = Join-Path $ProgramFolder 'node.exe'
Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue; try { $_.WaitForExit(10000) | Out-Null } catch { } }
Get-NetFirewallRule -DisplayName $Task -ErrorAction SilentlyContinue | Remove-NetFirewallRule
# Only a folder this app was installed to.
if (Test-Path (Join-Path $ProgramFolder 'server\start-server.cjs')) { Set-Location $env:SystemRoot; Remove-Item $ProgramFolder -Recurse -Force }
if ($RemoveData -and (Test-Path (Join-Path $DataFolder 'server.env'))) { Remove-Item $DataFolder -Recurse -Force; Write-Host 'The server and its data were removed.' }
else { Write-Host "The server was removed. Deployments and settings are still in $DataFolder." }
