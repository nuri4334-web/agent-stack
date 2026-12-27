@echo off
rem Double-click to set up or update the Agent Stack desktop app. The policy applies to this one process only.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0desktop\setup.ps1"
echo.
pause
