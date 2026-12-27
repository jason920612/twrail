@echo off
cd /d "%~dp0"
pwsh -NoProfile -File ".\scripts\tdx.ps1"
pause
