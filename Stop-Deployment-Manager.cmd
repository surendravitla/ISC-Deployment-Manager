@echo off
rem Stops the Deployments app: only the program listening on port 3000.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($c) { $c | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }; Write-Host 'Stopped the app on port 3000.' } else { Write-Host 'Nothing was running on port 3000.' }"
timeout /t 4 >nul
