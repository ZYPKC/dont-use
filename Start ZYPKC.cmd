@echo off
cd /d "%~dp0"
set "PATH=%CD%\.tools\node;%PATH%"
where node >nul 2>nul || (echo Install Node 24 first & pause & exit /b 1)
if not exist node_modules\express call npm ci
if "%1"=="wifi" (
 set TEST_LAN=yes
 set PORT=4318
 set TEST_DATA=data/wifi
) else (
 set PORT=4317
 set TEST_DATA=data
)
curl.exe -s -f http://127.0.0.1:%PORT%/ >nul 2>&1 && (
 echo ZYPKC already running. Driver PIN:
 type "%TEST_DATA%\driver-pin.txt"
 echo.
 echo Use an InPrivate window for the rider.
 start "" "http://127.0.0.1:%PORT%/#driver"
 pause
 exit /b
)
echo Keep this window open. Use an InPrivate window for the rider.
start "" "http://127.0.0.1:%PORT%/#driver"
node server.js
pause
