@echo off
rem Relay Server - HTTPS launcher (run "npm run cert" first)
setlocal EnableExtensions
cd /d "%~dp0"

if not exist "data\tls\cert.pem" (
  echo [ERROR] Certificate not found.
  echo Run: npm run cert
  echo.
  pause
  exit /b 1
)
if not exist "data\tls\key.pem" (
  echo [ERROR] Key not found. Run: npm run cert
  echo.
  pause
  exit /b 1
)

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

set "PORT=8443"
if not "%RELAY_PORT%"=="" set "PORT=%RELAY_PORT%"
netstat -ano | findstr /C:":%PORT% " | findstr /I "LISTENING" >nul
if not errorlevel 1 (
  echo [ERROR] Port %PORT% is already in use.
  echo Stop the existing relay first, or set RELAY_PORT to another port.
  echo.
  pause
  exit /b 1
)

set "RELAY_TLS_CERT=%CD%\data\tls\cert.pem"
set "RELAY_TLS_KEY=%CD%\data\tls\key.pem"
if "%RELAY_HTTPS_REDIRECT_PORT%"=="" set "RELAY_HTTPS_REDIRECT_PORT=8080"

echo Node:
"%NODE%" -v
echo HTTPS cert: %RELAY_TLS_CERT%
echo HTTP redirect port: %RELAY_HTTPS_REDIRECT_PORT%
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
