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

echo Cleaning old build folders...
if exist dist rmdir /s /q dist
if exist release rmdir /s /q release

echo Installing dependencies...
call npm install
if %errorlevel% neq 0 (
  echo.
  echo npm install failed.
  pause
  exit /b %errorlevel%
)

echo Building Windows installer...
call npm run dist:installer
if %errorlevel% neq 0 (
  echo.
  echo Installer build failed.
  pause
  exit /b %errorlevel%
)

set "SETUP_FILE="
for %%F in (dist\YCG-Esports-*-x64.exe) do (
  if /I not "%%~xF"==".blockmap" set "SETUP_FILE=%%F"
)

if "%SETUP_FILE%"=="" (
  echo.
  echo Could not find installer output in dist.
  pause
  exit /b 1
)

mkdir release
copy /Y "%SETUP_FILE%" "release\YCG-Esports-Setup.exe" >nul

echo YCG Esports Installer > release\README.txt
echo ==================== >> release\README.txt
echo File: YCG-Esports-Setup.exe >> release\README.txt
echo. >> release\README.txt
echo How to install: >> release\README.txt
echo 1. Double-click YCG-Esports-Setup.exe >> release\README.txt
echo 2. Choose install location (optional) >> release\README.txt
echo 3. Keep "Desktop Shortcut" enabled if desired >> release\README.txt
echo 4. Click Install >> release\README.txt

certutil -hashfile "release\YCG-Esports-Setup.exe" SHA256 > "release\SHA256.txt"

echo.
echo Public installer ready:
echo %cd%\release\YCG-Esports-Setup.exe
echo.
echo Share the whole "release" folder.
pause
