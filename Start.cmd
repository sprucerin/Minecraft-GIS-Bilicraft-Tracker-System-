@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 LTS and restart this script.
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Node.js 24 or later is required.
  pause
  exit /b 1
)
if not exist "dist\server.cjs" (
  echo Extract the full ZIP file to a writable folder first.
  pause
  exit /b 1
)
if not exist "dist\statistics-worker.cjs" (
  echo Missing statistics worker. Please rebuild or extract the full ZIP file.
  pause
  exit /b 1
)
echo Open the local URL printed below in your browser. Press Ctrl+C to stop.
node dist\server.cjs
if errorlevel 1 pause
