@echo off
setlocal
echo Starting UCLAssets...
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0Start-UCLAssets.ps1"
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo UCLAssets exited with error code %ERRORLEVEL%.
    echo Check "%LOCALAPPDATA%\UCLAssets\startup.log" for details.
    pause
)
endlocal
