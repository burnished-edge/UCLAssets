Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
psScript = fso.BuildPath(scriptDir, "Start-UCLAssets.ps1")

If Not fso.FileExists(psScript) Then
    MsgBox "Could not find Start-UCLAssets.ps1 in:" & vbCrLf & scriptDir & vbCrLf & vbCrLf & "Keep Launch-UCLAssets.vbs inside the windows folder (create a shortcut instead of moving it).", vbCritical, "UCLAssets Launcher Error"
    WScript.Quit 1
End If

localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
If localAppData = "" Or InStr(localAppData, "%") > 0 Then
    localAppData = CreateObject("Shell.Application").NameSpace(28).Self.Path
End If
logDir = fso.BuildPath(localAppData, "UCLAssets")
If Not fso.FolderExists(logDir) Then
    fso.CreateFolder(logDir)
End If

launcherLog = fso.BuildPath(logDir, "launcher.log")
Set lf = fso.CreateTextFile(launcherLog, True)
lf.Close

cmd = "cmd.exe /c ""powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File """ & psScript & """ 2>> """ & launcherLog & """"""
shell.Run cmd, 0, False

WScript.Sleep 2000
If fso.FileExists(launcherLog) Then
    If fso.GetFile(launcherLog).Size > 0 Then
        Set ts = fso.OpenTextFile(launcherLog, 1)
        errText = ts.ReadAll()
        ts.Close
        If Len(errText) > 900 Then
            errText = Left(errText, 900) & "..."
        End If
        MsgBox "UCLAssets failed to start:" & vbCrLf & vbCrLf & Trim(errText) & vbCrLf & vbCrLf & "Log: " & launcherLog, vbCritical, "UCLAssets Launcher Error"
    End If
End If
