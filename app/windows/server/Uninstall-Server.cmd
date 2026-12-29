@echo off
rem Removes the server from this Windows computer. Deployments and settings are kept. Asks for administrator rights.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-Server.ps1" %*
pause
