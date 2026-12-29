@echo off
setlocal
title Bot Studio
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get version 22.18 or newer from https://nodejs.org
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 (
  echo Bot Studio needs Node.js 22.18 or newer. Get it from https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo First start: installing packages...
  call npm install || goto failed
)
echo Building the dashboard...
call npm run build --silent || goto failed

where ffmpeg >nul 2>nul
if errorlevel 1 echo ffmpeg was not found, so live view and recording are off. To add it: winget install Gyan.FFmpeg

node server/src/index.ts --open
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo Bot Studio stopped because of the error above.
pause
exit /b 1
