Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
rootDir = fso.GetParentFolderName(WScript.ScriptFullName)

psScript = fso.BuildPath(fso.BuildPath(rootDir, "app"), "Start-UCLAssets.ps1")
If Not fso.FileExists(psScript) Then
    psScript = fso.BuildPath(fso.BuildPath(rootDir, "windows"), "Start-UCLAssets.ps1")
End If

If Not fso.FileExists(psScript) Then
    MsgBox "Could not find Start-UCLAssets.ps1 under:" & vbCrLf & rootDir & "\app or " & rootDir & "\windows" & vbCrLf & vbCrLf & "Keep UCLAssets.vbs in the root UCLAssets folder (run Install-UCLAssets-Shortcut.cmd to create a Desktop shortcut).", vbCritical, "UCLAssets Launcher Error"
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

On Error Resume Next
Set logFolder = fso.GetFolder(logDir)
For Each oldFile In logFolder.Files
    fn = LCase(oldFile.Name)
    If fn = "launcher.log" Or (Left(fn, 9) = "launcher_" And Right(fn, 4) = ".log") Then
        fso.DeleteFile oldFile.Path, True
    End If
Next
Err.Clear
On Error GoTo 0

Randomize
d = Now
ts = Year(d) & Right("0" & Month(d), 2) & Right("0" & Day(d), 2) & "_" & Right("0" & Hour(d), 2) & Right("0" & Minute(d), 2) & Right("0" & Second(d), 2)
randNum = Int((899999 * Rnd) + 100000)
launcherLog = fso.BuildPath(logDir, "launcher_" & ts & "_" & randNum & ".log")

On Error Resume Next
shell.CurrentDirectory = logDir
Err.Clear
On Error GoTo 0

cmd = "cmd.exe /c ""powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File """ & psScript & """ 2>> """ & launcherLog & """"""
shell.Run cmd, 0, False

WScript.Sleep 2500
If fso.FileExists(launcherLog) Then
    logSize = 0
    On Error Resume Next
    logSize = fso.GetFile(launcherLog).Size
    If Err.Number <> 0 Then
        logSize = 0
        Err.Clear
    End If
    On Error GoTo 0

    If logSize > 0 Then
        errText = ""
        On Error Resume Next
        Set tf = fso.OpenTextFile(launcherLog, 1)
        errText = tf.ReadAll()
        tf.Close
        On Error GoTo 0
        If Len(Trim(errText)) > 0 Then
            If Len(errText) > 900 Then
                errText = Left(errText, 900) & "..."
            End If
            MsgBox "UCLAssets failed to start:" & vbCrLf & vbCrLf & Trim(errText) & vbCrLf & vbCrLf & "Log: " & launcherLog, vbCritical, "UCLAssets Launcher Error"
        End If
    Else
        On Error Resume Next
        fso.DeleteFile launcherLog, True
        Err.Clear
        On Error GoTo 0
    End If
End If
