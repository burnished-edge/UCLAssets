#requires -Version 5.1
# UCLAssets Branded Desktop & Start Menu Shortcut Installer (Zero Admin, Zero .exe, UNC-Safe)

function Install-UCLAssetsShortcuts {
    param(
        [Parameter(Mandatory = $true)][string]$ScriptDir,
        [bool]$CreateDesktop = $true,
        [bool]$CreateStartMenu = $true
    )

    $startScript = Join-Path $ScriptDir 'Start-UCLAssets.ps1'
    if (-not [System.IO.File]::Exists($startScript)) {
        throw "Could not locate Start-UCLAssets.ps1 in $ScriptDir"
    }

    $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath('LocalApplicationData') }
    $localDir = Join-Path $localAppData 'UCLAssets'
    if (-not [System.IO.Directory]::Exists($localDir)) {
        [void][System.IO.Directory]::CreateDirectory($localDir)
    }

    # Copy icon locally so Desktop/Start Menu renders instantly even on UNC network shares
    $srcIcon = Join-Path (Join-Path $ScriptDir 'web') 'favicon.ico'
    $localIcon = Join-Path $localDir 'UCLAssets.ico'
    $iconLocation = "$env:SystemRoot\System32\shell32.dll,13"
    if ([System.IO.File]::Exists($srcIcon)) {
        try {
            [System.IO.File]::Copy($srcIcon, $localIcon, $true)
            $iconLocation = "$localIcon,0"
        } catch {
            $iconLocation = "$srcIcon,0"
        }
    }

    # Write a tiny local VBScript wrapper so Windows Explorer launches a trusted local file
    # (eliminates "Open File - Security Warning" prompts on UNC network shares)
    $escapedPsPath = $startScript.Replace('"', '""')
    $wrapperPath = Join-Path $localDir 'UCLAssets-Launcher.vbs'
    $wrapperLines = @(
        'Set fso = CreateObject("Scripting.FileSystemObject")',
        'Set shell = CreateObject("WScript.Shell")',
        ('psScript = "' + $escapedPsPath + '"'),
        'If Not fso.FileExists(psScript) Then',
        '    MsgBox "Could not reach UCLAssets at:" & vbCrLf & psScript & vbCrLf & vbCrLf & "Check your network/VPN connection or re-run Install-UCLAssets-Shortcut.cmd.", vbCritical, "UCLAssets"',
        '    WScript.Quit 1',
        'End If',
        'localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")',
        'If localAppData = "" Or InStr(localAppData, "%") > 0 Then',
        '    localAppData = CreateObject("Shell.Application").NameSpace(28).Self.Path',
        'End If',
        'logDir = fso.BuildPath(localAppData, "UCLAssets")',
        'If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)',
        'Randomize',
        'd = Now',
        'ts = Year(d) & Right("0" & Month(d), 2) & Right("0" & Day(d), 2) & "_" & Right("0" & Hour(d), 2) & Right("0" & Minute(d), 2) & Right("0" & Second(d), 2)',
        'randNum = Int((899999 * Rnd) + 100000)',
        'launcherLog = fso.BuildPath(logDir, "launcher_" & ts & "_" & randNum & ".log")',
        'cmd = "cmd.exe /c ""powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File """ & psScript & """ 2>> """ & launcherLog & """"""',
        'shell.Run cmd, 0, False',
        'WScript.Sleep 2500',
        'If fso.FileExists(launcherLog) Then',
        '    logSize = 0',
        '    On Error Resume Next',
        '    logSize = fso.GetFile(launcherLog).Size',
        '    If Err.Number <> 0 Then logSize = 0 : Err.Clear',
        '    On Error GoTo 0',
        '    If logSize > 0 Then',
        '        errText = ""',
        '        On Error Resume Next',
        '        Set tf = fso.OpenTextFile(launcherLog, 1)',
        '        errText = tf.ReadAll()',
        '        tf.Close',
        '        On Error GoTo 0',
        '        If Len(Trim(errText)) > 0 Then',
        '            If Len(errText) > 900 Then errText = Left(errText, 900) & "..."',
        '            MsgBox "UCLAssets failed to start:" & vbCrLf & vbCrLf & Trim(errText) & vbCrLf & vbCrLf & "Log: " & launcherLog, vbCritical, "UCLAssets Launcher Error"',
        '        End If',
        '    Else',
        '        On Error Resume Next',
        '        fso.DeleteFile launcherLog, True',
        '        Err.Clear',
        '        On Error GoTo 0',
        '    End If',
        'End If'
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($wrapperPath, ($wrapperLines -join "`r`n") + "`r`n", $utf8NoBom)

    $wsh = New-Object -ComObject WScript.Shell
    $wscriptExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $created = New-Object System.Collections.ArrayList

    if ($CreateDesktop) {
        $desktopDir = [Environment]::GetFolderPath('Desktop')
        if ($desktopDir -and [System.IO.Directory]::Exists($desktopDir)) {
            $lnkPath = Join-Path $desktopDir 'UCLAssets.lnk'
            $sc = $wsh.CreateShortcut($lnkPath)
            $sc.TargetPath = $wscriptExe
            $sc.Arguments = "`"$wrapperPath`""
            $sc.WorkingDirectory = $localDir
            $sc.IconLocation = $iconLocation
            $sc.Description = 'UCLAssets - AEC Content Manager'
            $sc.Save()
            [void]$created.Add($lnkPath)
        }
    }

    if ($CreateStartMenu) {
        $programsDir = [Environment]::GetFolderPath('Programs')
        if ($programsDir -and [System.IO.Directory]::Exists($programsDir)) {
            $lnkPath = Join-Path $programsDir 'UCLAssets.lnk'
            $sc = $wsh.CreateShortcut($lnkPath)
            $sc.TargetPath = $wscriptExe
            $sc.Arguments = "`"$wrapperPath`""
            $sc.WorkingDirectory = $localDir
            $sc.IconLocation = $iconLocation
            $sc.Description = 'UCLAssets - AEC Content Manager'
            $sc.Save()
            [void]$created.Add($lnkPath)
        }
    }

    return @{
        ok          = $true
        supported   = $true
        shortcuts   = $created
        targetPath  = $startScript
        wrapperPath = $wrapperPath
    }
}
