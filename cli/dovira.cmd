@echo off
rem DOVIRA CLI launcher (Windows). Runs the bundled dovira.mjs with
rem the system Node.js when present; otherwise falls back to the
rem Electron binary shipped with DOVIRA (ELECTRON_RUN_AS_NODE).
setlocal
set "SCRIPT=%~dp0dovira.mjs"
where node >nul 2>nul
if %ERRORLEVEL%==0 (
  node "%SCRIPT%" %*
  exit /b %ERRORLEVEL%
)
set "ELECTRON=%~dp0..\DOVIRA.exe"
if exist "%ELECTRON%" (
  set ELECTRON_RUN_AS_NODE=1
  "%ELECTRON%" "%SCRIPT%" %*
  exit /b %ERRORLEVEL%
)
echo dovira: Node.js was not found and no bundled DOVIRA.exe sits next to this script. 1>&2
exit /b 2
