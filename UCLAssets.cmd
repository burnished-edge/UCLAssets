@echo off
setlocal
set "ROOT=%~dp0"
set "PS_SCRIPT=%ROOT%app\Start-UCLAssets.ps1"
if not exist "%PS_SCRIPT%" set "PS_SCRIPT=%ROOT%windows\Start-UCLAssets.ps1"

if not exist "%PS_SCRIPT%" (
    echo Could not find Start-UCLAssets.ps1 under "%ROOT%app" or "%ROOT%windows".
    pause
    exit /b 1
)

echo Starting UCLAssets...
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%PS_SCRIPT%"
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo UCLAssets exited with error code %ERRORLEVEL%.
    echo Check "%LOCALAPPDATA%\UCLAssets\startup.log" for details.
    pause
)
endlocal
