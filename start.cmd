@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if not %errorlevel%==0 (
  echo Node.js was not found. Install Node 22.5 or newer from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installing packages...
  call npm install
  if errorlevel 1 goto fail
)

if not exist dist (
  echo Building the app...
  call npm run build
  if errorlevel 1 goto fail
)

echo Open http://127.0.0.1:3001
call npm start
exit /b 0

:fail
echo The command failed.
pause
exit /b 1
