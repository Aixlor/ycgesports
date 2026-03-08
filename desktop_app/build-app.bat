@echo off
setlocal
cd /d "%~dp0"

where npm >nul 2>&1
if %errorlevel% neq 0 (
  echo Node.js / npm was not found on this PC.
  echo Install Node.js LTS from https://nodejs.org/ and run this again.
  pause
  exit /b 1
)

if exist dist (
  echo Removing old dist output...
  rmdir /s /q dist
)

echo Installing dependencies...
call npm install
if %errorlevel% neq 0 (
  echo.
  echo Dependency install failed.
  pause
  exit /b %errorlevel%
)

echo Building YCG Esports app...
call npm run dist

if %errorlevel% neq 0 (
  echo.
  echo Build failed.
  pause
  exit /b %errorlevel%
)

echo.
echo Build complete. Open the "dist" folder for:
echo - YCG-Esports-1.0.0-x64.exe
echo.
echo Optional portable build:
echo - Run: npm run dist:portable
pause
