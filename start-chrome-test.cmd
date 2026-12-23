@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PORA_NODE=node.exe"
if exist "tools\runtime.local\node.exe" set "PORA_NODE=%CD%\tools\runtime.local\node.exe"
"%PORA_NODE%" -e "process.exit(process.versions.node.startsWith('24.') ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
  echo Для локальной приёмки нужен Node.js 24.
  pause
  exit /b 1
)
if not exist "apps\frontend\dist\index.html" goto missing
if not exist "apps\backend\dist\server.js" goto missing
"%PORA_NODE%" "scripts\chrome-test.mjs" %*
set "PORA_RESULT=%errorlevel%"
if not "%PORA_RESULT%"=="0" if "%~1"=="" pause
exit /b %PORA_RESULT%

:missing
echo Сборка не найдена. Попросите разработчика выполнить pnpm build.
pause
exit /b 1
