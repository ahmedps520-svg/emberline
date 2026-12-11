@echo off
rem Emberline - double-click to open the editor.
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Setting up Emberline for the first time. This takes a minute...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo Setup failed. Make sure Node.js is installed: https://nodejs.org
    pause
    exit /b 1
  )
)
start "" "node_modules\electron\dist\electron.exe" "%~dp0."
