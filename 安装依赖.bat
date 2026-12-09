@echo off
rem Dafeiyu Relay - install / refresh runtime dependencies (argon2)
rem Dependency cache policy (keeps C: clean):
rem   pnpm store -> D:\aTamp\pnpm-cache   (node_modules is hardlinked into it)
rem   npm cache  -> D:\aTamp\npm-cache
rem Override with RELAY_PNPM_STORE / RELAY_NPM_CACHE, or RELAY_PNPM=<path to pnpm.mjs>.
rem Layout: --node-linker=hoisted -> flat real directories (no junctions/symlinks),
rem so the folder can be zipped / copied / unzipped without breaking node_modules.
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "STORE_DIR=%RELAY_PNPM_STORE%"
if not defined STORE_DIR set "STORE_DIR=D:\aTamp\pnpm-cache"
set "NPM_CACHE_DIR=%RELAY_NPM_CACHE%"
if not defined NPM_CACHE_DIR set "NPM_CACHE_DIR=D:\aTamp\npm-cache"

if not exist "D:\" (
  echo [WARN] Drive D: not found, falling back to .cache inside this folder.
  set "STORE_DIR=%~dp0.cache\pnpm-store"
  set "NPM_CACHE_DIR=%~dp0.cache\npm-cache"
)
if not exist "%STORE_DIR%" mkdir "%STORE_DIR%" >nul 2>nul
if not exist "%NPM_CACHE_DIR%" mkdir "%NPM_CACHE_DIR%" >nul 2>nul
set "npm_config_cache=%NPM_CACHE_DIR%"
set "NPM_CONFIG_CACHE=%NPM_CACHE_DIR%"

rem ---------- locate node ----------
set "NODE="
if exist "%~dp0node\bin\node.exe" set "NODE=%~dp0node\bin\node.exe"
if not defined NODE for %%I in (node.exe) do if not "%%~$PATH:I"=="" set "NODE=%%~$PATH:I"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE (
  echo [ERROR] Node.js not found.
  echo   Runnable package: node\bin\node.exe should be bundled - check the unzip is complete.
  echo   Source package  : install Node 22.13+ from https://nodejs.org/.
  echo.
  pause
  exit /b 1
)
echo Node runtime : "%NODE%"
"%NODE%" -v
echo pnpm store   : %STORE_DIR%
echo npm cache    : %NPM_CACHE_DIR%
echo.

rem ---------- pick pnpm / npm (pnpm is preferred when available) ----------
set "PNPM_ENTRY="
set "PNPM_CMD="
for %%I in (pnpm.cmd) do if not "%%~$PATH:I"=="" set "PNPM_CMD=%%~$PATH:I"
if defined RELAY_PNPM if exist "%RELAY_PNPM%" set "PNPM_ENTRY=%RELAY_PNPM%"
if not defined PNPM_ENTRY if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-plugin-desktop-primary-runtime\dependencies\pnpm\bin\pnpm.mjs" set "PNPM_ENTRY=%USERPROFILE%\.dsh\dsh-runtimes\dsh-plugin-desktop-primary-runtime\dependencies\pnpm\bin\pnpm.mjs"

if defined PNPM_CMD goto :use_pnpm_cmd
if defined PNPM_ENTRY goto :use_pnpm_entry
goto :use_npm

:use_pnpm_cmd
echo [1/2] pnpm install --prod --ignore-scripts --node-linker=hoisted --store-dir "%STORE_DIR%"
call "%PNPM_CMD%" install --prod --ignore-scripts --node-linker=hoisted --store-dir "%STORE_DIR%" --config.confirmModulesPurge=false
set "RC=%ERRORLEVEL%"
goto :finish

:use_pnpm_entry
echo [1/2] node pnpm.mjs install --prod --ignore-scripts --node-linker=hoisted --store-dir "%STORE_DIR%"
"%NODE%" "%PNPM_ENTRY%" install --prod --ignore-scripts --node-linker=hoisted --store-dir "%STORE_DIR%" --config.confirmModulesPurge=false
set "RC=%ERRORLEVEL%"
goto :finish

:use_npm
set "NPM_CMD="
for %%I in (npm.cmd) do if not "%%~$PATH:I"=="" set "NPM_CMD=%%~$PATH:I"
if not defined NPM_CMD (
  echo [ERROR] Neither pnpm nor npm found. Install Node 22.13+ and run this script again.
  echo.
  pause
  exit /b 1
)
echo [1/2] npm install --omit=dev --ignore-scripts --cache "%NPM_CACHE_DIR%"
call "%NPM_CMD%" install --omit=dev --ignore-scripts --cache "%NPM_CACHE_DIR%"
set "RC=%ERRORLEVEL%"
goto :finish

:finish
echo.
if not "%RC%"=="0" (
  echo [ERROR] Dependency install failed with exit code %RC%.
  echo Check the network / proxy, then run this script again.
  pause
  exit /b %RC%
)
rem With the hoisted linker the .pnpm virtual store only holds junctions; drop it so
rem the folder stays copy/zip friendly.
if exist "node_modules\.pnpm" rmdir /s /q "node_modules\.pnpm"
if not exist "node_modules\argon2" (
  echo [ERROR] node_modules\argon2 is missing after install.
  pause
  exit /b 1
)
echo [2/2] Dependencies ready: node_modules\argon2
echo   argon2 0.41.1 ships prebuilt binaries, no compiler needed (build scripts skipped on purpose).
echo   Layout: hoisted flat node_modules (no junctions); files are hardlinked to the pnpm store.
echo   To run the relay: start-windows.bat  (or the hidden-start .vbs for background mode)
echo.
pause
exit /b 0
