@echo off
chcp 65001 >nul
cd /d "%~dp0"
REM 사용법: BUILD_WINDOWS.bat        → 누니 창작실 설치 파일
REM         BUILD_WINDOWS.bat gomo   → 고모 창작실 설치 파일
if not exist "node_modules\electron" (
  call npm install
  if errorlevel 1 exit /b 1
)
call npm run typecheck
if errorlevel 1 (
  echo Quality checks failed. Please fix errors before packaging.
  pause
  exit /b 1
)
if "%~1"=="" (call npm run dist:win) else (call npm run dist:win -- %~1)
pause
