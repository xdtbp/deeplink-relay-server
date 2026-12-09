@echo off
rem Dafeiyu Relay - Windows launcher (double-click)
rem Node lookup order: bundled node\bin\node.exe -> PATH -> common install dirs.
setlocal EnableExtensions
cd /d "%~dp0"

set "NODE="
if exist "%~dp0node\bin\node.exe" set "NODE=%~dp0node\bin\node.exe"
if not defined NODE for %%I in (node.exe) do if not "%%~$PATH:I"=="" set "NODE=%%~$PATH:I"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE (
  echo [ERROR] Node.js not found.
  echo   Runnable package: node\bin\node.exe should be bundled - check the unzip is complete.
  echo   Source package  : install Node 22.13+ from https://nodejs.org/ and run again.
  echo.
  pause
  exit /b 1
)

echo Node:
"%NODE%" -v
"%NODE%" -e "const n=process.versions.node.split('.').map(Number);if(n[0]<22||(n[0]==22&&n[1]<13))console.log('[WARN] Node 22.13+ is required, current '+process.versions.node)"

rem Port: RELAY_PORT env > .env RELAY_PORT > 8443
set "PORT=8443"
if exist ".env" for /f "usebackq tokens=1,* delims==" %%A in (`findstr /R /C:"^RELAY_PORT=" ".env" 2^>nul`) do set "PORT=%%~B"
if not "%RELAY_PORT%"=="" set "PORT=%RELAY_PORT%"
if "%PORT%"=="" set "PORT=8443"

netstat -ano | findstr /C:":%PORT% " | findstr /I "LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo [ERROR] Port %PORT% is already in use.
  echo The relay may already be running:
  echo   http://127.0.0.1:%PORT%/healthz
  echo Stop the existing node process first, or set RELAY_PORT to another port.
  echo.
  pause
  exit /b 1
)

echo.
echo Starting relay on port %PORT% ...
echo Open in browser: http://127.0.0.1:%PORT%/
echo Press Ctrl+C to stop.
echo.

if exist ".env" (
  "%NODE%" --env-file=.env src\server.mjs
) else (
  "%NODE%" src\server.mjs
)

set "CODE=%ERRORLEVEL%"
echo.
echo [ERROR] Relay exited with code %CODE%.
echo See data\logs for details. The first start prints the admin password (shown once).
pause
exit /b %CODE%
