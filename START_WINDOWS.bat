@echo off
chcp 65001 >nul
cd /d "%~dp0"
REM 사용법: START_WINDOWS.bat        → 누니 창작실
REM         START_WINDOWS.bat gomo   → 고모 창작실
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.12+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)
if not exist "node_modules\electron" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo Install failed. Check your internet connection and Node.js version.
    pause
    exit /b 1
  )
)
if "%~1"=="" (call npm run dev) else (call npm run dev -- %~1)
if errorlevel 1 pause
