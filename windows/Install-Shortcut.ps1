#requires -Version 5.1
# Standalone entry point for Install-UCLAssets-Shortcut.cmd (Zero Admin, Zero .exe)
param(
    [switch]$LaunchAfter
)

$ErrorActionPreference = 'Stop'
try { Add-Type -AssemblyName System.Windows.Forms } catch {}

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
. (Join-Path $ScriptDir 'lib\ShortcutInstaller.ps1')

try {
    $res = Install-UCLAssetsShortcuts -ScriptDir $ScriptDir -CreateDesktop $true -CreateStartMenu $true
    $listText = ($res['shortcuts'] | ForEach-Object { "  - $_" }) -join "`r`n"
    Write-Host "UCLAssets shortcuts created:"
    Write-Host $listText

    if ($LaunchAfter) {
        $wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
        Start-Process -FilePath $wscriptExe -ArgumentList "`"$($res['wrapperPath'])`""
    } else {
        $choice = [System.Windows.Forms.MessageBox]::Show(
            "UCLAssets shortcuts were created:`r`n$listText`r`n`r`nLaunch UCLAssets now?",
            'UCLAssets Shortcut Installed',
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Information
        )
        if ($choice -eq [System.Windows.Forms.DialogResult]::Yes) {
            $wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
            Start-Process -FilePath $wscriptExe -ArgumentList "`"$($res['wrapperPath'])`""
        }
    }
} catch {
    Write-Error $_.Exception.Message
    try {
        [System.Windows.Forms.MessageBox]::Show(
            "Failed to install UCLAssets shortcuts:`r`n`r`n$($_.Exception.Message)",
            'UCLAssets Shortcut Error',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    } catch {}
    exit 1
}
