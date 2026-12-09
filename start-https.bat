@echo off
rem Dafeiyu Relay - HTTPS launcher (run "scripts\gen-cert.mjs" first)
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

if not exist "data\tls\cert.pem" (
  echo [ERROR] Certificate not found: data\tls\cert.pem
  echo Generate a self-signed pair with:
  echo   "%NODE%" scripts\gen-cert.mjs
  echo or put your own cert.pem / key.pem into data\tls\.
  echo.
  pause
  exit /b 1
)
if not exist "data\tls\key.pem" (
  echo [ERROR] Key not found: data\tls\key.pem
  echo Run: "%NODE%" scripts\gen-cert.mjs
  echo.
  pause
  exit /b 1
)

rem Port: RELAY_PORT env > .env RELAY_PORT > 8443
set "PORT=8443"
if exist ".env" for /f "usebackq tokens=1,* delims==" %%A in (`findstr /R /C:"^RELAY_PORT=" ".env" 2^>nul`) do set "PORT=%%~B"
if not "%RELAY_PORT%"=="" set "PORT=%RELAY_PORT%"
if "%PORT%"=="" set "PORT=8443"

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
