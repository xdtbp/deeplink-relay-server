@echo off
rem Relay Server - Windows launcher
setlocal EnableExtensions
cd /d "%~dp0"

set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE=%ProgramFiles%\nodejs\node.exe"
  ) else (
    echo [ERROR] Node.js not found.
    echo Install Node 22.13+ from https://nodejs.org/
    echo.
    pause
    exit /b 1
  )
)

echo Node:
"%NODE%" -v

set "PORT=8443"
if not "%RELAY_PORT%"=="" set "PORT=%RELAY_PORT%"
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

echo Starting relay on port %PORT% ...
echo.

if exist ".env" (
  "%NODE%" --env-file=.env src\server.mjs
) else (
  "%NODE%" src\server.mjs
)

set "CODE=%ERRORLEVEL%"
echo.
echo [ERROR] Relay exited with code %CODE%.
pause
exit /b %CODE%
