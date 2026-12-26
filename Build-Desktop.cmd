@echo off
rem Builds the desktop app with Deployments inside: release\desktop\ (installer, portable program and zip; 15-25 minutes).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\build-desktop.ps1"
echo.
pause
