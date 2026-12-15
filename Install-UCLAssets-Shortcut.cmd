@echo off
setlocal
set "ROOT=%~dp0"
set "PS_INSTALL=%ROOT%app\Install-Shortcut.ps1"
if not exist "%PS_INSTALL%" set "PS_INSTALL=%ROOT%windows\Install-Shortcut.ps1"

if not exist "%PS_INSTALL%" (
    echo Could not find Install-Shortcut.ps1 under "%ROOT%app" or "%ROOT%windows".
    pause
    exit /b 1
)

echo Installing UCLAssets Desktop and Start Menu shortcuts...
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%PS_INSTALL%"
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo Shortcut installation failed with error code %ERRORLEVEL%.
    pause
)
endlocal
