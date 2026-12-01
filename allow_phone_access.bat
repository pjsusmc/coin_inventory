@echo off
REM Run once, as Administrator (right-click > Run as administrator).
REM Opens port 8765 in Windows Firewall on private (home) networks only,
REM so your phone on the same Wi-Fi can reach the app.
netsh advfirewall firewall add rule name="Coin Inventory" dir=in action=allow protocol=TCP localport=8765 profile=private
echo.
echo Done. If your Wi-Fi is set to "Public network" in Windows, change it to
echo "Private network" (Settings ^> Network ^& internet ^> Wi-Fi ^> your network).
pause
