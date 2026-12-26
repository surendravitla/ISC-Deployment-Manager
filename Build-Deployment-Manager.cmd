@echo off
rem Builds the app (first time: 10-15 minutes). Fill in app\.env meanwhile, then run Start-Deployment-Manager.cmd.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\run-local.ps1" -BuildOnly
echo.
pause
