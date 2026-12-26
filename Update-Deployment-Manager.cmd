@echo off
rem Rebuilds the engine and the app screens after an update (a few minutes), keeping your settings and data.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\run-local.ps1" -Rebuild -BuildOnly
echo.
pause
