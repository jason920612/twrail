@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\.bin\vite.cmd" (
  call npm ci
  if errorlevel 1 goto fail
)
call npm start
:fail
pause
