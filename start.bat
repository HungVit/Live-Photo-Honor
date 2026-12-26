@echo off
title HONOR Live Photo to TikTok - Local Server
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Dang cai dat va build lan dau...
  call npm run build
)
node server.mjs
pause
