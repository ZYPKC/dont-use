@echo off
cd /d "%~dp0"
echo This starts a separate preview on your local network over HTTP.
echo Use fictional data only on a private trusted Wi-Fi network.
echo Do not allow access from public networks. Close the server window to stop.
pause
call "Start ZYPKC.cmd" wifi
