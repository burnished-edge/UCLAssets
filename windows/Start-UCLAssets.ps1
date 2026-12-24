#requires -Version 5.1
# UCLAssets Entry Launcher (Pure PowerShell 5.1, Zero .exe, Zero Admin)
# Run with: powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File Start-UCLAssets.ps1

$ErrorActionPreference = 'Stop'

try { Add-Type -AssemblyName System.Windows.Forms } catch {}
try { Add-Type -AssemblyName System.Drawing } catch {}

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$AppRoot = Split-Path -Parent $ScriptDir
$WebDir = Join-Path $ScriptDir 'web'

$LocalAppDataDir = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath('LocalApplicationData') }
$LogDir = Join-Path $LocalAppDataDir 'UCLAssets'
$PortableSeedCandidates = @(
    (Join-Path $AppRoot 'uclassets.config.json'),
    (Join-Path $AppRoot 'windows\uclassets.config.json'),
    (Join-Path $AppRoot 'app\uclassets.config.json')
)
foreach ($pSeedFile in $PortableSeedCandidates) {
    if ([System.IO.File]::Exists($pSeedFile)) {
        try {
            $pSeedRaw = [System.IO.File]::ReadAllText($pSeedFile, [System.Text.Encoding]::UTF8)
            $pSeedObj = $pSeedRaw | ConvertFrom-Json
            if ($null -ne $pSeedObj -and $pSeedObj.portable -eq $true) {
                $pSeedDir = Split-Path -Parent $pSeedFile
                $pDataRel = if ($pSeedObj.portableDataDir) { [string]$pSeedObj.portableDataDir } else { '.uclassets-local' }
                $pDataNorm = $pDataRel.Trim().Replace('/', '\')
                if ($pDataNorm -match '^[a-zA-Z]:([\\/]|$)' -or $pDataNorm.StartsWith('\\')) {
                    $LogDir = $pDataNorm
                } else {
                    $LogDir = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($pSeedDir, $pDataNorm))
                }
            }
            break
        } catch {}
    }
}
$StartupLog = Join-Path $LogDir 'startup.log'
$RunningLockFile = Join-Path $LogDir 'running.json'

function Write-StartupLog {
    param([string]$Message)
    try {
        if (-not [System.IO.Directory]::Exists($LogDir)) {
            [void][System.IO.Directory]::CreateDirectory($LogDir)
        }
        $ts = [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss')
        [System.IO.File]::AppendAllText($StartupLog, "[$ts] $Message`r`n", [System.Text.Encoding]::UTF8)
    } catch {}
}

function Get-ScriptVersionStamp {
    $parts = New-Object System.Collections.ArrayList
    $targets = New-Object System.Collections.ArrayList
    [void]$targets.Add((Join-Path $ScriptDir 'Start-UCLAssets.ps1'))
    $libDir = Join-Path $ScriptDir 'lib'
    if ([System.IO.Directory]::Exists($libDir)) {
        $libs = [System.IO.Directory]::GetFiles($libDir, '*.ps1')
        [Array]::Sort($libs, [System.StringComparer]::OrdinalIgnoreCase)
        foreach ($lf in $libs) { [void]$targets.Add($lf) }
    }
    $idxHtml = Join-Path $WebDir 'index.html'
    if ([System.IO.File]::Exists($idxHtml)) { [void]$targets.Add($idxHtml) }
    foreach ($tf in $targets) {
        if ([System.IO.File]::Exists($tf)) {
            $fi = New-Object System.IO.FileInfo($tf)
            [void]$parts.Add(([System.IO.Path]::GetFileName($tf) + ':' + $fi.LastWriteTimeUtc.Ticks))
        }
    }
    return ($parts -join '|')
}

function Open-UCLAssetsBrowser {
    param([string]$Url)
    $winW = 1280
    $winH = 960
    $winX = 80
    $winY = 40
    try {
        $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $winW = [Math]::Min(1280, [Math]::Max(800, $wa.Width - 80))
        $winH = [int][Math]::Round($winW * 3.0 / 4.0)
        if ($winH -gt ($wa.Height - 60)) {
            $winH = [Math]::Max(600, $wa.Height - 60)
            $winW = [int][Math]::Round($winH * 4.0 / 3.0)
        }
        $winX = $wa.X + [Math]::Max(0, [int][Math]::Round(($wa.Width - $winW) / 2.0))
        $winY = $wa.Y + [Math]::Max(0, [int][Math]::Round(($wa.Height - $winH) / 2.0))
    } catch {}
    $appArgs = @(
        "--app=`"$Url`"",
        "--window-size=$winW,$winH",
        "--window-position=$winX,$winY"
    )

    $edgeCandidates = @(
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "${env:ProgramFiles}\Microsoft\Edge\Application\msedge.exe",
        "${env:LOCALAPPDATA}\Microsoft\Edge\Application\msedge.exe"
    )
    $edge = $edgeCandidates | Where-Object { $_ -and [System.IO.File]::Exists($_) } | Select-Object -First 1
    if ($edge) {
        try {
            Start-Process -FilePath $edge -ArgumentList $appArgs
            return
        } catch {
            Write-StartupLog "Edge launch failed, trying fallback: $($_.Exception.Message)"
        }
    }

    $chromeCandidates = @(
        "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "${env:LOCALAPPDATA}\Google\Chrome\Application\chrome.exe"
    )
    $chrome = $chromeCandidates | Where-Object { $_ -and [System.IO.File]::Exists($_) } | Select-Object -First 1
    if ($chrome) {
        try {
            Start-Process -FilePath $chrome -ArgumentList $appArgs
            return
        } catch {
            Write-StartupLog "Chrome launch failed, falling back to default browser: $($_.Exception.Message)"
        }
    }

    Start-Process -FilePath $Url
}

$notify = $null
$listener = $null
$script:DragTrayProc = $null

try {
    Write-StartupLog "Launching UCLAssets (ScriptDir=$ScriptDir, PID=$PID)"

    . (Join-Path $ScriptDir 'lib\PathPortability.ps1')
    . (Join-Path $ScriptDir 'lib\CatalogStore.ps1')
    . (Join-Path $ScriptDir 'lib\AecTaxonomy.ps1')
    . (Join-Path $ScriptDir 'lib\CatalogQuery.ps1')
    . (Join-Path $ScriptDir 'lib\AecParsers.ps1')
    . (Join-Path $ScriptDir 'lib\PatAndFormats.ps1')
    . (Join-Path $ScriptDir 'lib\IndexerAndStream.ps1')
    . (Join-Path $ScriptDir 'lib\ParallelWorker.ps1')
    . (Join-Path $ScriptDir 'lib\ShortcutInstaller.ps1')
    . (Join-Path $ScriptDir 'lib\HttpServer.ps1')

    $scriptSig = Get-ScriptVersionStamp

    if ([System.IO.File]::Exists($RunningLockFile)) {
        try {
            $prev = ConvertFrom-SafeJson (Read-Utf8Text $RunningLockFile)
            $oldPid = 0
            if ($prev['processId']) { [void][int]::TryParse([string]$prev['processId'], [ref]$oldPid) }
            $oldPort = 0
            if ($prev['port']) { [void][int]::TryParse([string]$prev['port'], [ref]$oldPort) }
            $oldToken = [string]$prev['token']
            $oldUrl = [string]$prev['url']
            $oldDir = [string]$prev['scriptDir']
            $oldSig = [string]$prev['scriptSig']

            if ($oldPid -gt 0 -and $oldPid -ne $PID -and $oldPort -gt 0) {
                $oldProc = $null
                try { $oldProc = Get-Process -Id $oldPid -ErrorAction SilentlyContinue } catch {}
                if ($null -ne $oldProc -and -not $oldProc.HasExited) {
                    $healthy = $false
                    $wcHealth = New-Object System.Net.WebClient
                    try {
                        $healthJson = $wcHealth.DownloadString("http://127.0.0.1:$oldPort/api/health")
                        $hObj = ConvertFrom-SafeJson $healthJson
                        if ($hObj['ok']) { $healthy = $true }
                    } catch {} finally {
                        $wcHealth.Dispose()
                    }

                    if ($healthy) {
                        $sameDir = ([string]::Compare($oldDir, $ScriptDir, [System.StringComparison]::OrdinalIgnoreCase) -eq 0)
                        $sameSig = ($oldSig -eq $scriptSig)
                        if ($sameDir -and $sameSig -and $oldUrl) {
                            Write-StartupLog "Reusing running UCLAssets instance (PID=$oldPid, Port=$oldPort)"
                            Open-UCLAssetsBrowser $oldUrl
                            exit 0
                        }

                        Write-StartupLog "Stopping outdated UCLAssets instance (PID=$oldPid, Port=$oldPort)"
                        $wcQuit = New-Object System.Net.WebClient
                        try {
                            if ($oldToken) { $wcQuit.Headers.Add('Authorization', "Bearer $oldToken") }
                            $wcQuit.Headers.Add('Content-Type', 'application/json')
                            [void]$wcQuit.UploadString("http://127.0.0.1:$oldPort/api/app/quit", 'POST', '{}')
                        } catch {} finally {
                            $wcQuit.Dispose()
                        }

                        $deadline = [DateTime]::UtcNow.AddMilliseconds(2500)
                        while ([DateTime]::UtcNow -lt $deadline) {
                            $chk = $null
                            try { $chk = Get-Process -Id $oldPid -ErrorAction SilentlyContinue } catch {}
                            if ($null -eq $chk -or $chk.HasExited) { break }
                            Start-Sleep -Milliseconds 100
                        }
                        try {
                            $still = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
                            if ($null -ne $still -and -not $still.HasExited) {
                                Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
                                Start-Sleep -Milliseconds 200
                            }
                        } catch {}
                    }
                }
            }
        } catch {
            Write-StartupLog "Warning checking running.json: $($_.Exception.Message)"
        }
    }

    $bootSw = [System.Diagnostics.Stopwatch]::StartNew()
    $ctx = New-CatalogStoreContext -AppRoot $AppRoot -DeferConnect $true
    $ctx['ScriptDir'] = $ScriptDir
    $token = [Guid]::NewGuid().ToString('N')

    # Bind TcpListener strictly to loopback 127.0.0.1 ephemeral port (zero netsh URL ACLs, zero UAC)
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $appUrl = "http://127.0.0.1:$port/?token=$token"
    Write-StartupLog "HTTP server listening on http://127.0.0.1:$port/ (boot=$($bootSw.ElapsedMilliseconds)ms)"

    try {
        Write-AtomicUtf8Text $RunningLockFile (ConvertTo-SafeJson @{
            processId = $PID
            port      = $port
            token     = $token
            url       = $appUrl
            scriptDir = $ScriptDir
            scriptSig = $scriptSig
        })
    } catch {}

    $openDragTray = {
        if ($null -eq $script:DragTrayProc -or $script:DragTrayProc.HasExited) {
            $trayScript = Join-Path $ScriptDir 'DragTray.ps1'
            $script:DragTrayProc = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
                '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden',
                '-File', "`"$trayScript`"", '-Port', $port, '-Token', $token
            ) -PassThru
        }
    }

    # System Tray Icon for clean control & exit
    $script:Running = $true
    $script:ClientEverConnected = $false
    $script:LastClientSeenUtc = [DateTime]::UtcNow
    $script:ClosingRequestedUtc = $null

    $onQuit = { $script:Running = $false }
    $onActivity = {
        $script:ClientEverConnected = $true
        $script:LastClientSeenUtc = [DateTime]::UtcNow
        $script:ClosingRequestedUtc = $null
    }
    $onClosing = {
        $script:ClosingRequestedUtc = [DateTime]::UtcNow
    }

    $notify = New-Object System.Windows.Forms.NotifyIcon
    $trayIconPath = Join-Path $WebDir 'favicon.ico'
    $trayIcon = $null
    if ([System.IO.File]::Exists($trayIconPath)) {
        try { $trayIcon = New-Object System.Drawing.Icon($trayIconPath) } catch {}
    }
    if ($null -ne $trayIcon) {
        $notify.Icon = $trayIcon
    } else {
        $notify.Icon = [System.Drawing.SystemIcons]::Application
    }
    $notify.Text = "UCLAssets (Port $port)"
    $notify.Visible = $true

    $menu = New-Object System.Windows.Forms.ContextMenuStrip
    $miOpen = $menu.Items.Add('Open UCLAssets')
    $miOpen.Add_Click({
        $script:ClosingRequestedUtc = $null
        $script:LastClientSeenUtc = [DateTime]::UtcNow
        Open-UCLAssetsBrowser $appUrl
    })
    $miTray = $menu.Items.Add('Open Drag-to-Revit Tray')
    $miTray.Add_Click($openDragTray)
    $miExit = $menu.Items.Add('Exit UCLAssets')
    $miExit.Add_Click({ $script:Running = $false })
    $notify.ContextMenuStrip = $menu
    $notify.Add_DoubleClick({
        $script:ClosingRequestedUtc = $null
        $script:LastClientSeenUtc = [DateTime]::UtcNow
        Open-UCLAssetsBrowser $appUrl
    })

    Write-Host "UCLAssets running at $appUrl"
    Open-UCLAssetsBrowser $appUrl

    $lastStreamCheck = [DateTime]::UtcNow
    while ($script:Running) {
        while ($listener.Pending()) {
            $client = $listener.AcceptTcpClient()
            Invoke-HandleHttpClient -Client $client -Ctx $ctx -Token $token -WebDir $WebDir -Port $port -OnOpenDragTray $openDragTray -OnQuit $onQuit -OnActivity $onActivity -OnClosing $onClosing
            if ($script:ClientEverConnected -and $null -eq $script:ClosingRequestedUtc) {
                $script:LastClientSeenUtc = [DateTime]::UtcNow
            }
        }

        if ($null -ne $script:ClosingRequestedUtc) {
            if (([DateTime]::UtcNow - $script:ClosingRequestedUtc).TotalSeconds -ge 3.0) {
                Write-StartupLog 'Browser window closed; shutting down UCLAssets cleanly.'
                $script:Running = $false
                break
            }
        } elseif ($script:ClientEverConnected) {
            if (([DateTime]::UtcNow - $script:LastClientSeenUtc).TotalSeconds -ge 20.0) {
                Write-StartupLog 'No browser heartbeat for 20s; shutting down UCLAssets cleanly.'
                $script:Running = $false
                break
            }
        }

        if (([DateTime]::UtcNow - $lastStreamCheck).TotalSeconds -ge 60) {
            $lastStreamCheck = [DateTime]::UtcNow
            if ($ctx.Connected -and -not $ctx.ReadOnly) {
                try {
                    Sync-CatalogStore -Ctx $ctx | Out-Null
                    foreach ($rid in @($ctx.State['streamRules'].psbase.Keys)) {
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
} catch {
    $detail = ($_ | Format-List -Force | Out-String) + "`r`n" + $_.ScriptStackTrace
    Write-StartupLog "FATAL ERROR:`r`n$detail"
    try {
        [System.Windows.Forms.MessageBox]::Show(
            "UCLAssets failed to start:`r`n`r`n$($_.Exception.Message)`r`n`r`nDetails logged to:`r`n$StartupLog",
            'UCLAssets Startup Error',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    } catch {}
    exit 1
} finally {
    if ($null -ne $ctx) {
        try { Close-WorkerPool -Ctx $ctx } catch {}
    }
    if ($null -ne $notify) {
        try {
            $notify.Visible = $false
            $notify.Dispose()
        } catch {}
    }
    if ($null -ne $listener) {
        try { $listener.Stop() } catch {}
    }
    if ($null -ne $script:DragTrayProc -and -not $script:DragTrayProc.HasExited) {
        try { $script:DragTrayProc.Kill() } catch {}
    }
    if ([System.IO.File]::Exists($RunningLockFile)) {
        try {
            $cur = ConvertFrom-SafeJson (Read-Utf8Text $RunningLockFile)
            $curPid = 0
            if ($cur['processId']) { [void][int]::TryParse([string]$cur['processId'], [ref]$curPid) }
            if ($curPid -eq $PID) {
                [System.IO.File]::Delete($RunningLockFile)
            }
        } catch {}
    }
}

