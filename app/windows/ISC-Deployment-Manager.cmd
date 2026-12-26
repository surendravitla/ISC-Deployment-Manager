@echo off
rem Starts ISC Deployment Manager with the node.exe in this folder (signed by the OpenJS Foundation).
title ISC Deployment Manager
if not exist "%~dp0node.exe" (echo node.exe is missing from this folder. Unzip the whole zip and try again. & pause & exit /b 1)
"%~dp0node.exe" "%~dp0start.cjs"
pause
