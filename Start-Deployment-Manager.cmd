@echo off
rem Starts the app on http://localhost:3000 (builds it first if needed). Close this window to stop it.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\run-local.ps1"
echo.
pause
