#requires -Version 5.1
# UCLAssets Entry Launcher (Pure PowerShell 5.1, Zero .exe, Zero Admin)
# Run with: powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File Start-UCLAssets.ps1

$ErrorActionPreference = 'Stop'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppRoot = Split-Path -Parent $ScriptDir
$WebDir = Join-Path $ScriptDir 'web'

. (Join-Path $ScriptDir 'lib\CatalogStore.ps1')
. (Join-Path $ScriptDir 'lib\AecParsers.ps1')
. (Join-Path $ScriptDir 'lib\IndexerAndStream.ps1')
. (Join-Path $ScriptDir 'lib\HttpServer.ps1')

$ctx = New-CatalogStoreContext -AppRoot $AppRoot
$token = [Guid]::NewGuid().ToString('N')

# Bind TcpListener strictly to loopback 127.0.0.1 ephemeral port (zero netsh URL ACLs, zero UAC)
$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$appUrl = "http://127.0.0.1:$port/?token=$token"

$script:DragTrayProc = $null
$openDragTray = {
    if ($null -eq $script:DragTrayProc -or $script:DragTrayProc.HasExited) {
        $trayScript = Join-Path $ScriptDir 'DragTray.ps1'
        $script:DragTrayProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden',
            '-File', "`"$trayScript`"", '-Port', $port, '-Token', $token
        ) -PassThru
    }
}

function Open-UCLAssetsBrowser {
    param([string]$Url)
    $edgeCandidates = @(
        "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
    )
    $edge = $edgeCandidates | Where-Object { $_ -and [System.IO.File]::Exists($_) } | Select-Object -First 1
    if ($edge) {
        $profileDir = Join-Path $ctx.ConfigDir 'edge-profile'
        Start-Process -FilePath $edge -ArgumentList "--app=`"$Url`" --user-data-dir=`"$profileDir`""
        return
    }
    Start-Process -FilePath $Url
}

# System Tray Icon for clean control & exit
$script:Running = $true
$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Icon = [System.Drawing.SystemIcons]::Application
$notify.Text = "UCLAssets (Port $port)"
$notify.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $menu.Items.Add('Open UCLAssets')
$miOpen.Add_Click({ Open-UCLAssetsBrowser $appUrl })
$miTray = $menu.Items.Add('Open Drag-to-Revit Tray')
$miTray.Add_Click($openDragTray)
$miExit = $menu.Items.Add('Exit UCLAssets')
$miExit.Add_Click({ $script:Running = $false })
$notify.ContextMenuStrip = $menu
$notify.Add_DoubleClick({ Open-UCLAssetsBrowser $appUrl })

Write-Host "UCLAssets running at $appUrl"
Open-UCLAssetsBrowser $appUrl

$lastStreamCheck = [DateTime]::UtcNow
try {
    while ($script:Running) {
        while ($listener.Pending()) {
            $client = $listener.AcceptTcpClient()
            Invoke-HandleHttpClient -Client $client -Ctx $ctx -Token $token -WebDir $WebDir -Port $port -OnOpenDragTray $openDragTray
        }
        if (([DateTime]::UtcNow - $lastStreamCheck).TotalSeconds -ge 60) {
            $lastStreamCheck = [DateTime]::UtcNow
            if ($ctx.Connected -and -not $ctx.ReadOnly) {
                try {
                    Sync-CatalogStore -Ctx $ctx | Out-Null
                    foreach ($rid in @($ctx.State['streamRules'].Keys)) {
                        $rule = $ctx.State['streamRules'][$rid]
                        if ($rule['enabled'] -and $rule['rootPath'] -and [System.IO.Directory]::Exists([string]$rule['rootPath'])) {
                            Invoke-SyncStreamRule -Ctx $ctx -RuleId ([string]$rid) | Out-Null
                        }
                    }
                } catch {}
            }
        }
        [System.Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 15
    }
} finally {
    $notify.Visible = $false
    $notify.Dispose()
    $listener.Stop()
    if ($null -ne $script:DragTrayProc -and -not $script:DragTrayProc.HasExited) {
        try { $script:DragTrayProc.Kill() } catch {}
    }
}
