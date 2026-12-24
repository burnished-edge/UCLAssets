#requires -Version 5.1
# Pure PowerShell 5.1 Local HTTP Server on 127.0.0.1:0 via TcpListener (Zero netsh, Zero HttpListener, Zero Admin)

Add-Type -AssemblyName System.Windows.Forms

$script:MimeMap = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.mjs'  = 'application/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.jpeg' = 'image/jpeg'
    '.jpe'  = 'image/jpeg'
    '.gif'  = 'image/gif'
    '.webp' = 'image/webp'
    '.pdf'  = 'application/pdf'
    '.woff2'= 'font/woff2'
    '.woff' = 'font/woff'
    '.ico'  = 'image/x-icon'
    '.webmanifest' = 'application/manifest+json; charset=utf-8'
}

function Send-HttpResponse {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$BodyBytes,
        [string]$CacheControl = 'no-store'
    )
    $hdr = "HTTP/1.1 $StatusCode $StatusText`r`nContent-Type: $ContentType`r`nContent-Length: $($BodyBytes.Length)`r`nCache-Control: $CacheControl`r`nConnection: close`r`n`r`n"
    $hdrBytes = [System.Text.Encoding]::ASCII.GetBytes($hdr)
    $Stream.Write($hdrBytes, 0, $hdrBytes.Length)
    if ($BodyBytes.Length -gt 0) {
        $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
    $Stream.Flush()
}

function Send-HttpJson {
    param([System.Net.Sockets.NetworkStream]$Stream, [int]$StatusCode, $Obj)
    $json = ConvertTo-SafeJson $Obj
    $bytes = $script:Utf8NoBom.GetBytes($json)
    $statusText = switch ($StatusCode) {
        200 { 'OK' }
        400 { 'Bad Request' }
        401 { 'Unauthorized' }
        403 { 'Forbidden' }
        404 { 'Not Found' }
        default { 'Internal Server Error' }
    }
    Send-HttpResponse -Stream $Stream -StatusCode $StatusCode -StatusText $statusText -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes
}

function Read-HttpRequest {
    param([System.Net.Sockets.NetworkStream]$Stream)
    $buf = New-Object System.IO.MemoryStream
    $chunk = New-Object byte[] 8192
    $headerEnd = -1

    try {
        while ($headerEnd -lt 0) {
            $n = $Stream.Read($chunk, 0, $chunk.Length)
            if ($n -le 0) { break }
            $buf.Write($chunk, 0, $n)
            $arr = $buf.ToArray()
            for ($i = 0; $i -le $arr.Length - 4; $i++) {
                if ($arr[$i] -eq 13 -and $arr[$i+1] -eq 10 -and $arr[$i+2] -eq 13 -and $arr[$i+3] -eq 10) {
                    $headerEnd = $i
                    break
                }
            }
            if ($buf.Length -gt 65536 -and $headerEnd -lt 0) {
                $buf.Dispose()
                return $null
            }
        }
    } catch [System.IO.IOException] {
        $buf.Dispose()
        return $null
    }
    if ($headerEnd -lt 0) {
        $buf.Dispose()
        return $null
    }

    $allBytes = $buf.ToArray()
    $hdrText = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
    $lines = $hdrText -split "`r`n"
    $parts = $lines[0] -split ' '
    if ($parts.Count -lt 2) {
        $buf.Dispose()
        return $null
    }

    $method = $parts[0].ToUpperInvariant()
    $rawTarget = $parts[1]
    $headers = @{}
    for ($i = 1; $i -lt $lines.Count; $i++) {
        $c = $lines[$i].IndexOf(':')
        if ($c -gt 0) {
            $headers[$lines[$i].Substring(0, $c).Trim().ToLowerInvariant()] = $lines[$i].Substring($c + 1).Trim()
        }
    }

    $contentLen = 0
    if ($headers.ContainsKey('content-length')) { [void][int]::TryParse($headers['content-length'], [ref]$contentLen) }
    $bodyStart = $headerEnd + 4
    $bodyStream = New-Object System.IO.MemoryStream
    $initialBody = $allBytes.Length - $bodyStart
    if ($initialBody -gt 0) { $bodyStream.Write($allBytes, $bodyStart, $initialBody) }

    if ($contentLen -gt 0) {
        try { $Stream.ReadTimeout = 15000 } catch {}
    }
    while ($bodyStream.Length -lt $contentLen) {
        $need = [Math]::Min(65536, $contentLen - [int]$bodyStream.Length)
        $bchunk = New-Object byte[] $need
        $n = $Stream.Read($bchunk, 0, $need)
        if ($n -le 0) { break }
        $bodyStream.Write($bchunk, 0, $n)
    }

    $bodyText = [System.Text.Encoding]::UTF8.GetString($bodyStream.ToArray())
    $bodyStream.Dispose()
    $buf.Dispose()

    $qIdx = $rawTarget.IndexOf('?')
    $path = if ($qIdx -ge 0) { $rawTarget.Substring(0, $qIdx) } else { $rawTarget }
    $queryStr = if ($qIdx -ge 0) { $rawTarget.Substring($qIdx + 1) } else { '' }
    $query = @{}
    foreach ($pair in ($queryStr -split '&')) {
        if (-not $pair) { continue }
        $eq = $pair.IndexOf('=')
        if ($eq -ge 0) {
            $qk = [System.Uri]::UnescapeDataString($pair.Substring(0, $eq))
            $qv = [System.Uri]::UnescapeDataString($pair.Substring($eq + 1))
            $query[$qk] = $qv
        }
    }

    return @{ Method = $method; Path = $path; Query = $query; Headers = $headers; Body = $bodyText }
}

function Invoke-HandleHttpClient {
    param(
        [System.Net.Sockets.TcpClient]$Client,
        $Ctx,
        [string]$Token,
        [string]$WebDir,
        [int]$Port,
        [scriptblock]$OnOpenDragTray,
        [scriptblock]$OnQuit = $null,
        [scriptblock]$OnActivity = $null,
        [scriptblock]$OnClosing = $null
    )
    $Client.ReceiveTimeout = 2000
    $Client.SendTimeout = 15000
    $stream = $Client.GetStream()
    try {
        $req = Read-HttpRequest $stream
        if ($null -eq $req) { return }
        $pathname = $req.Path
        $method = $req.Method

        if (-not $pathname.StartsWith('/api/')) {
            $decodedPath = [System.Uri]::UnescapeDataString($pathname)
            $rel = if ($decodedPath -eq '/') { 'index.html' } else { $decodedPath.TrimStart('/').Replace('/', '\') }
            $full = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($WebDir, $rel))
            $webRootFull = [System.IO.Path]::GetFullPath($WebDir)
            if (-not $full.StartsWith($webRootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-HttpResponse $stream 403 'Forbidden' 'text/plain' ($script:Utf8NoBom.GetBytes('Forbidden'))
                return
            }
            if (-not [System.IO.File]::Exists($full)) {
                $full = [System.IO.Path]::Combine($webRootFull, 'index.html')
            }
            if (-not [System.IO.File]::Exists($full)) {
                Send-HttpResponse $stream 404 'Not Found' 'text/plain' ($script:Utf8NoBom.GetBytes('UI bundle missing in windows/web'))
                return
            }
            $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
            $mime = if ($script:MimeMap.ContainsKey($ext)) { $script:MimeMap[$ext] } else { 'application/octet-stream' }
            $bytes = [System.IO.File]::ReadAllBytes($full)
            $cc = if ($ext -eq '.html') { 'no-store' } else { 'public, max-age=3600' }
            Send-HttpResponse $stream 200 'OK' $mime $bytes $cc
            return
        }

        if ($pathname -eq '/api/health' -and $method -eq 'GET') {
            Send-HttpJson $stream 200 @{
                ok                    = $true
                hostType              = 'powershell'
                supportsSse           = $false
                supportsDragTray      = $true
                supportsNativeDialogs = $true
                version               = '1.0.0'
                username              = $(if ($env:USERNAME) { $env:USERNAME } else { 'user' })
            }
            return
        }

        $authOk = ($req.Headers['authorization'] -eq "Bearer $Token") -or ($req.Query['token'] -eq $Token)
        if (-not $authOk) {
            Send-HttpJson $stream 401 @{ error = 'Unauthorized' }
            return
        }

        if ($pathname -eq '/api/app/closing' -and $method -eq 'POST') {
            Send-HttpJson $stream 200 @{ ok = $true }
            if ($null -ne $OnClosing) { & $OnClosing }
            return
        }

        if ($null -ne $OnActivity -and $pathname -ne '/api/app/quit') {
            & $OnActivity
        }

        if ($pathname -eq '/api/app/heartbeat' -and $method -eq 'POST') {
            Send-HttpJson $stream 200 @{ ok = $true }
            return
        }

        $bodyObj = if ($req.Body) { ConvertFrom-SafeJson $req.Body } else { @{} }

        if ($pathname -eq '/api/config' -and $method -eq 'GET') {
            Send-HttpJson $stream 200 @{ config = $Ctx.Config; status = (Get-CatalogStatus $Ctx) }
        }
        elseif ($pathname -eq '/api/config/theme' -and $method -eq 'POST') {
            $Ctx.Config['theme'] = if ($bodyObj['theme'] -eq 'light') { 'light' } else { 'dark' }
            Write-AtomicUtf8Text $Ctx.ConfigFile (ConvertTo-SafeJson $Ctx.Config)
            Send-HttpJson $stream 200 @{ config = $Ctx.Config }
        }
        elseif ($pathname -eq '/api/config/preferences' -and $method -eq 'POST') {
            if ($bodyObj.ContainsKey('showTooltips')) {
                $Ctx.Config['showTooltips'] = [bool]$bodyObj['showTooltips']
            }
            if ($bodyObj.ContainsKey('theme')) {
                $Ctx.Config['theme'] = if ($bodyObj['theme'] -eq 'light') { 'light' } else { 'dark' }
            }
            Write-AtomicUtf8Text $Ctx.ConfigFile (ConvertTo-SafeJson $Ctx.Config)
            Send-HttpJson $stream 200 @{ config = $Ctx.Config }
        }
        elseif ($pathname -eq '/api/config/test-path' -and $method -eq 'POST') {
            Send-HttpJson $stream 200 (Test-CatalogPathInfo ([string]$bodyObj['path']))
        }
        elseif ($pathname -eq '/api/config/catalog' -and $method -eq 'POST') {
            $create = if ($bodyObj.ContainsKey('createIfMissing')) { [bool]$bodyObj['createIfMissing'] } else { $true }
            $cname = if ($bodyObj['catalogName']) { [string]$bodyObj['catalogName'] } else { 'UCLAssets Shared Catalog' }
            $st = Connect-CatalogStore -Ctx $Ctx -TargetPath ([string]$bodyObj['path']) -CreateIfMissing $create -CatalogName $cname
            Send-HttpJson $stream 200 @{
                config           = $Ctx.Config
                status           = $st
                catalog          = $Ctx.State
                personalPalettes = (Get-PersonalPalettesList $Ctx)
            }
        }
        elseif ($pathname -eq '/api/config/write-portable-config' -and $method -eq 'POST') {
            $pDir = if ($bodyObj['portableDataDir']) { [string]$bodyObj['portableDataDir'] } else { '' }
            $res = Write-PortableConfigFile -Ctx $Ctx -PortableDataDir $pDir
            $res['config'] = $Ctx.Config
            $res['status'] = Get-CatalogStatus $Ctx
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname -eq '/api/catalog' -and $method -eq 'GET') {
            Sync-CatalogStore -Ctx $Ctx | Out-Null
            Send-HttpJson $stream 200 @{
                status           = (Get-CatalogStatus $Ctx)
                catalog          = $Ctx.State
                personalPalettes = (Get-PersonalPalettesList $Ctx)
            }
        }
        elseif ($pathname -eq '/api/sync/status' -and $method -eq 'GET') {
            Sync-CatalogStore -Ctx $Ctx | Out-Null
            $st = Get-CatalogStatus $Ctx
            $since = -1
            if ($req.Query['since']) { [void][int]::TryParse($req.Query['since'], [ref]$since) }
            $st['changed'] = ($since -lt 0 -or $st['revision'] -ne $since)
            $st['dragTrayCount'] = $Ctx.DragTrayItemIds.Count
            Send-HttpJson $stream 200 $st
        }
        elseif ($pathname -eq '/api/ops' -and $method -eq 'POST') {
            $op = Add-CatalogOp -Ctx $Ctx -Type ([string]$bodyObj['type']) -Payload (Ensure-Hashtable $bodyObj['payload'])
            Send-HttpJson $stream 200 @{ ok = $true; op = $op; status = (Get-CatalogStatus $Ctx); catalog = $Ctx.State }
        }
        elseif ($pathname -eq '/api/personal-palettes' -and $method -eq 'POST') {
            $pals = Save-PersonalPalettesList -Ctx $Ctx -Palettes $bodyObj['palettes']
            Send-HttpJson $stream 200 @{ palettes = $pals }
        }
        elseif ($pathname -eq '/api/index/scan' -and $method -eq 'POST') {
            $res = Invoke-IndexPathsIntoChannel -Ctx $Ctx -Options $bodyObj
            $res['status'] = Get-CatalogStatus $Ctx
            $res['catalog'] = $Ctx.State
            Send-HttpJson $stream 200 $res
            if ($null -ne $OnActivity) { & $OnActivity }
        }
        elseif ($pathname -eq '/api/index/discover' -and $method -eq 'POST') {
            $res = Discover-IndexableFiles -Options $bodyObj
            Send-HttpJson $stream 200 $res
            if ($null -ne $OnActivity) { & $OnActivity }
        }
        elseif ($pathname -eq '/api/app/quit' -and $method -eq 'POST') {
            Send-HttpJson $stream 200 @{ ok = $true; hostType = 'powershell' }
            if ($null -ne $OnQuit) { & $OnQuit }
        }
        elseif ($pathname -eq '/api/app/install-shortcut' -and $method -eq 'POST') {
            $scriptDirResolved = Split-Path -Parent $WebDir
            $res = Install-UCLAssetsShortcuts -ScriptDir $scriptDirResolved -CreateDesktop $true -CreateStartMenu $true
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname.StartsWith('/api/thumbs/') -and $method -eq 'GET') {
            $tid = $pathname.Substring('/api/thumbs/'.Length) -replace '\.jpg$', ''
            $bytes = Get-ThumbJpegBytes -Ctx $Ctx -ThumbId $tid
            if ($null -eq $bytes) { Send-HttpJson $stream 404 @{ error = 'Thumbnail not found' } }
            else { Send-HttpResponse $stream 200 'OK' 'image/jpeg' $bytes 'public, max-age=31536000, immutable' }
        }
        elseif ($pathname -eq '/api/thumbs/upload' -and $method -eq 'POST') {
            $du = [string]$bodyObj['dataUrl']
            $comma = $du.IndexOf(',')
            $b64 = if ($comma -ge 0) { $du.Substring($comma + 1) } else { $du }
            $raw = [Convert]::FromBase64String($b64)
            $rast = ConvertTo-ThumbJpegBytes $raw
            $tid = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
            $tt = [string]$bodyObj['targetType']
            $targetId = [string]$bodyObj['targetId']
            if ($tt -eq 'item' -and $targetId) {
                Add-CatalogOp -Ctx $Ctx -Type 'ITEM_PATCH' -Payload @{ itemId = $targetId; patch = @{ thumbnailId = $tid; thumbnailSource = 'custom'; thumbnailNeedsReview = $false } } | Out-Null
            } elseif ($tt -eq 'channel' -and $targetId -and $Ctx.State['channels'].ContainsKey($targetId)) {
                $ch = $Ctx.State['channels'][$targetId]
                $ch['cardImageThumbId'] = $tid
                Add-CatalogOp -Ctx $Ctx -Type 'CHANNEL_UPSERT' -Payload @{ channel = $ch } | Out-Null
            } elseif ($tt -eq 'keycard' -and $targetId -and $Ctx.State['channels'].ContainsKey($targetId)) {
                $ch = $Ctx.State['channels'][$targetId]
                $k = [string]$bodyObj['key']; $v = [string]$bodyObj['value']
                $kcc = Ensure-Hashtable $ch['keyCardConfig']
                $vo = Ensure-Hashtable $kcc['valueOverrides']
                $km = Ensure-Hashtable $vo[$k]
                $ov = Ensure-Hashtable $km[$v]
                $ov['thumbId'] = $tid; $km[$v] = $ov; $vo[$k] = $km; $kcc['valueOverrides'] = $vo
                $ch['keyCardConfig'] = $kcc
                Add-CatalogOp -Ctx $Ctx -Type 'CHANNEL_UPSERT' -Payload @{ channel = $ch } | Out-Null
            }
            Send-HttpJson $stream 200 @{ thumbnailId = $tid; status = (Get-CatalogStatus $Ctx) }
        }
        elseif ($pathname.StartsWith('/api/thumbs/item/') -and $method -eq 'POST') {
            $itemId = [System.Uri]::UnescapeDataString($pathname.Substring('/api/thumbs/item/'.Length))
            $du = [string]$bodyObj['dataUrl']
            $comma = $du.IndexOf(',')
            $b64 = if ($comma -ge 0) { $du.Substring($comma + 1) } else { $du }
            $rast = ConvertTo-ThumbJpegBytes ([Convert]::FromBase64String($b64))
            $tid = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
            $src = if ($bodyObj['source']) { [string]$bodyObj['source'] } else { 'pdf' }
            if (-not $Ctx.ReadOnly) {
                Add-CatalogOp -Ctx $Ctx -Type 'ITEM_PATCH' -Payload @{ itemId = $itemId; patch = @{ thumbnailId = $tid; thumbnailSource = $src; thumbnailNeedsReview = $false; metadata = @{ needsPdfThumb = $false } } } | Out-Null
            }
            Send-HttpJson $stream 200 @{ thumbnailId = $tid; status = (Get-CatalogStatus $Ctx) }
        }
        elseif ($pathname -eq '/api/files/raw' -and $method -eq 'GET') {
            $fp = [string]$req.Query['path']
            $norm = Normalize-ComparePath $fp
            $allowed = $false
            foreach ($it in $Ctx.State['items'].psbase.Values) {
                $sidePdf = if ($it['metadata'] -is [System.Collections.IDictionary]) { [string]$it['metadata']['sidecarPdfPath'] } else { '' }
                $sideImg = if ($it['metadata'] -is [System.Collections.IDictionary]) { [string]$it['metadata']['sidecarPath'] } else { '' }
                if ((Normalize-ComparePath ([string]$it['filePath'])) -eq $norm -or (Normalize-ComparePath $sidePdf) -eq $norm -or (Normalize-ComparePath $sideImg) -eq $norm) {
                    $allowed = $true; break
                }
            }
            if (-not $allowed) { Send-HttpJson $stream 403 @{ error = 'Not in catalog' } }
            elseif (-not [System.IO.File]::Exists($fp)) { Send-HttpJson $stream 404 @{ error = 'File not found' } }
            else {
                $ext = [System.IO.Path]::GetExtension($fp).ToLowerInvariant()
                $mime = if ($script:MimeMap.ContainsKey($ext)) { $script:MimeMap[$ext] } else { 'application/octet-stream' }
                Send-HttpResponse $stream 200 'OK' $mime ([System.IO.File]::ReadAllBytes($fp))
            }
        }
        elseif ($pathname -eq '/api/files/open' -and $method -eq 'POST') {
            $fp = [string]$bodyObj['path']
            if ($fp) { Start-Process -FilePath $fp }
            Send-HttpJson $stream 200 @{ ok = $true }
        }
        elseif ($pathname -eq '/api/files/reveal' -and $method -eq 'POST') {
            $fp = [string]$bodyObj['path']
            if ($fp) { Start-Process -FilePath 'explorer.exe' -ArgumentList "/select,`"$fp`"" }
            Send-HttpJson $stream 200 @{ ok = $true }
        }
        elseif ($pathname -eq '/api/files/copy-path' -and $method -eq 'POST') {
            $fp = [string]$bodyObj['path']
            if ($fp) { try { [System.Windows.Forms.Clipboard]::SetText($fp) } catch {} }
            Send-HttpJson $stream 200 @{ ok = $true; path = $fp }
        }
        elseif ($pathname -eq '/api/files/pick-folder' -and $method -eq 'POST') {
            $owner = New-Object System.Windows.Forms.Form
            $owner.TopMost = $true
            $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
            $dlg = New-Object System.Windows.Forms.OpenFileDialog
            $dlg.Title = 'Select Folder (navigate or paste path in address bar, then click Open)'
            $dlg.ValidateNames = $false
            $dlg.CheckFileExists = $false
            $dlg.CheckPathExists = $true
            $dlg.DereferenceLinks = $true
            $dlg.FileName = 'Select Folder'
            $dlg.Filter = 'Folders|*.this_extension_does_not_exist'
            $res = $dlg.ShowDialog($owner)
            $chosen = $null
            if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.FileName) {
                $candidate = [System.IO.Path]::GetDirectoryName($dlg.FileName)
                if ([System.IO.Directory]::Exists($dlg.FileName)) {
                    $chosen = Resolve-MappedDriveToUnc $dlg.FileName
                } elseif ($candidate -and [System.IO.Directory]::Exists($candidate)) {
                    $chosen = Resolve-MappedDriveToUnc $candidate
                }
            }
            $dlg.Dispose()
            $owner.Dispose()
            if ($null -ne $OnActivity) { & $OnActivity }
            Send-HttpJson $stream 200 @{ supported = $true; path = $chosen }
        }
        elseif ($pathname -eq '/api/files/pick-files' -and $method -eq 'POST') {
            $owner = New-Object System.Windows.Forms.Form
            $owner.TopMost = $true
            $dlg = New-Object System.Windows.Forms.OpenFileDialog
            $dlg.Multiselect = $true
            $res = $dlg.ShowDialog($owner)
            $pathsList = New-Object System.Collections.ArrayList
            if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
                foreach ($pf in @($dlg.FileNames)) {
                    [void]$pathsList.Add((Resolve-MappedDriveToUnc ([string]$pf)))
                }
            }
            $dlg.Dispose()
            $owner.Dispose()
            if ($null -ne $OnActivity) { & $OnActivity }
            Send-HttpJson $stream 200 @{ supported = $true; paths = $pathsList }
        }
        elseif ($pathname -eq '/api/files/verify-paths' -and $method -eq 'POST') {
            $res = Invoke-VerifyAllPaths -Ctx $Ctx -ChannelId ([string]$bodyObj['channelId'])
            $res['status'] = Get-CatalogStatus $Ctx
            $res['catalog'] = $Ctx.State
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname -eq '/api/paths/replace-preview' -and $method -eq 'POST') {
            $preview = Get-PathReplacePreviewDetailed -Ctx $Ctx -Params $bodyObj
            Send-HttpJson $stream 200 $preview
        }
        elseif ($pathname -eq '/api/paths/replace-apply' -and $method -eq 'POST') {
            $res = Invoke-PathReplaceApply -Ctx $Ctx -Params $bodyObj
            $res['status'] = Get-CatalogStatus $Ctx
            $res['catalog'] = $Ctx.State
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname -eq '/api/paths/convert-portable' -and $method -eq 'POST') {
            $res = Invoke-ConvertCatalogToPortable -Ctx $Ctx -Params $bodyObj
            $res['status'] = Get-CatalogStatus $Ctx
            $res['catalog'] = $Ctx.State
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname -eq '/api/url/metadata' -and $method -eq 'POST') {
            Send-HttpJson $stream 200 (Get-UrlMetadataInfo -Ctx $Ctx -RawUrl ([string]$bodyObj['url']))
        }
        elseif ($pathname.StartsWith('/api/stream/sync/') -and $method -eq 'POST') {
            $rid = [System.Uri]::UnescapeDataString($pathname.Substring('/api/stream/sync/'.Length))
            $sum = Invoke-SyncStreamRule -Ctx $Ctx -RuleId $rid
            Send-HttpJson $stream 200 @{ summary = $sum; status = (Get-CatalogStatus $Ctx); catalog = $Ctx.State }
        }
        elseif ($pathname -eq '/api/drag-tray/items' -and $method -eq 'GET') {
            $items = New-Object System.Collections.ArrayList
            foreach ($id in $Ctx.DragTrayItemIds) {
                if ($Ctx.State['items'].ContainsKey([string]$id)) { [void]$items.Add($Ctx.State['items'][[string]$id]) }
            }
            Send-HttpJson $stream 200 @{ itemIds = $Ctx.DragTrayItemIds; items = $items }
        }
        elseif ($pathname -eq '/api/drag-tray/items' -and $method -eq 'POST') {
            $mode = if ($bodyObj['mode']) { [string]$bodyObj['mode'] } else { 'replace' }
            $incoming = Ensure-ArrayList $bodyObj['itemIds']
            if ($mode -eq 'replace') { $Ctx.DragTrayItemIds = $incoming }
            elseif ($mode -eq 'add') {
                foreach ($x in $incoming) { if (-not ($Ctx.DragTrayItemIds -contains $x)) { [void]$Ctx.DragTrayItemIds.Add($x) } }
            } elseif ($mode -eq 'remove') {
                $rm = @{}; foreach ($x in $incoming) { $rm[[string]$x] = $true }
                $kept = New-Object System.Collections.ArrayList
                foreach ($x in $Ctx.DragTrayItemIds) { if (-not $rm.ContainsKey([string]$x)) { [void]$kept.Add($x) } }
                $Ctx.DragTrayItemIds = $kept
            }
            $items = New-Object System.Collections.ArrayList
            foreach ($id in $Ctx.DragTrayItemIds) {
                if ($Ctx.State['items'].ContainsKey([string]$id)) { [void]$items.Add($Ctx.State['items'][[string]$id]) }
            }
            Send-HttpJson $stream 200 @{ itemIds = $Ctx.DragTrayItemIds; items = $items }
        }
        elseif ($pathname -eq '/api/drag-tray/open' -and $method -eq 'POST') {
            if ($bodyObj.ContainsKey('itemIds') -and $null -ne $bodyObj['itemIds']) {
                $Ctx.DragTrayItemIds = Ensure-ArrayList $bodyObj['itemIds']
            }
            if ($null -ne $OnOpenDragTray) { & $OnOpenDragTray }
            Send-HttpJson $stream 200 @{ ok = $true; supported = $true; itemIds = $Ctx.DragTrayItemIds }
        }
        elseif ($pathname -eq '/api/compact' -and $method -eq 'POST') {
            $res = Invoke-CompactCatalog -Ctx $Ctx -Force ([bool]$bodyObj['force'])
            $res['status'] = Get-CatalogStatus $Ctx
            Send-HttpJson $stream 200 $res
        }
        elseif ($pathname -eq '/api/backup/export' -and $method -eq 'GET') {
            Sync-CatalogStore -Ctx $Ctx | Out-Null
            Send-HttpJson $stream 200 @{
                exportedAt       = [DateTime]::UtcNow.ToString('o')
                catalogState     = $Ctx.RawState
                personalPalettes = (Get-PersonalPalettesList $Ctx)
            }
        }
        elseif ($pathname -eq '/api/backup/import' -and $method -eq 'POST') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            if ($bodyObj['catalogState']) {
                $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')
                if ([System.IO.Directory]::Exists($opsDir)) {
                    foreach ($f in [System.IO.Directory]::GetFiles($opsDir, '*.json')) { try { [System.IO.File]::Delete($f) } catch {} }
                }
                $snapFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'snapshot.json')
                $snap = @{ schemaVersion = 1; compactedAt = [DateTime]::UtcNow.ToString('o'); appliedOpIds = @(); state = $bodyObj['catalogState'] }
                Write-AtomicUtf8Text $snapFile (ConvertTo-SafeJson $snap)
                Sync-CatalogStore -Ctx $Ctx -ForceReset $true | Out-Null
            }
            if ($bodyObj['personalPalettes']) { Save-PersonalPalettesList -Ctx $Ctx -Palettes $bodyObj['personalPalettes'] | Out-Null }
            Send-HttpJson $stream 200 @{ ok = $true; status = (Get-CatalogStatus $Ctx); catalog = $Ctx.State; personalPalettes = (Get-PersonalPalettesList $Ctx) }
        }
        elseif ($pathname -eq '/api/pat/inspect' -and $method -eq 'GET') {
            $itemId = [string]$req.Query['itemId']
            if (-not $itemId -or -not $Ctx.State['items'].ContainsKey($itemId)) {
                Send-HttpJson $stream 404 @{ error = 'Pattern item not found.' }
            } else {
                $it = $Ctx.State['items'][$itemId]
                $fp = [string]$it['filePath']
                if (-not [System.IO.File]::Exists($fp)) {
                    Send-HttpJson $stream 404 @{ error = "File not found on disk: $fp" }
                } else {
                    $rawText = [System.IO.File]::ReadAllText($fp, [System.Text.Encoding]::UTF8)
                    Send-HttpJson $stream 200 @{
                        itemId   = $itemId
                        filePath = $fp
                        rawText  = $rawText
                    }
                }
            }
        }
        elseif ($pathname -eq '/api/pat/save' -and $method -eq 'POST') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            $itemId = [string]$bodyObj['itemId']
            if (-not $itemId -or -not $Ctx.State['items'].ContainsKey($itemId)) {
                Send-HttpJson $stream 404 @{ error = 'Pattern item not found.' }
            } else {
                $it = $Ctx.State['items'][$itemId]
                $fp = [string]$it['filePath']
                if (-not [System.IO.File]::Exists($fp)) {
                    Send-HttpJson $stream 404 @{ error = "File not found on disk: $fp" }
                } else {
                    $autoFix = [bool]$bodyObj['autoFix']
                    $nextText = $null
                    if ($bodyObj.ContainsKey('rawText') -and $null -ne $bodyObj['rawText']) {
                        $nextText = [string]$bodyObj['rawText']
                        if ($autoFix) {
                            $pTmp = Parse-PatText $nextText
                            if ($pTmp['patterns'].Count -gt 0) {
                                $blocks = New-Object System.Collections.ArrayList
                                foreach ($d in $pTmp['patterns']) { [void]$blocks.Add((Format-PatDefinition $d $true $true)) }
                                $nextText = $blocks -join "`r`n"
                            }
                        }
                    } else {
                        $existingText = [System.IO.File]::ReadAllText($fp, [System.Text.Encoding]::UTF8)
                        $pOld = Parse-PatText $existingText
                        if ($pOld['patterns'].Count -eq 0) {
                            Send-HttpJson $stream 400 @{ error = 'No valid pattern definitions found to update.' }
                            return
                        }
                        $firstDef = $pOld['patterns'][0]
                        if ($bodyObj.ContainsKey('name') -and $null -ne $bodyObj['name']) { $firstDef['name'] = [string]$bodyObj['name'] }
                        if ($bodyObj.ContainsKey('description') -and $null -ne $bodyObj['description']) { $firstDef['description'] = [string]$bodyObj['description'] }
                        if ($bodyObj.ContainsKey('type') -and $bodyObj['type']) { $firstDef['type'] = [string]$bodyObj['type'] }
                        if ($bodyObj.ContainsKey('units') -and $bodyObj['units']) { $firstDef['units'] = [string]$bodyObj['units'] }
                        $blocks = New-Object System.Collections.ArrayList
                        foreach ($d in $pOld['patterns']) { [void]$blocks.Add((Format-PatDefinition $d $true $autoFix)) }
                        $nextText = $blocks -join "`r`n"
                    }

                    $mode = if ([string]$bodyObj['mode'] -eq 'copy') { 'copy' } else { 'inplace' }
                    $targetPath = $fp
                    if ($mode -eq 'copy') {
                        $dir = [System.IO.Path]::GetDirectoryName($fp)
                        $stem = [System.IO.Path]::GetFileNameWithoutExtension($fp)
                        $pNew = Parse-PatText $nextText
                        $bName = if ($pNew['patterns'].Count -gt 0) { Sanitize-PatName ([string]$pNew['patterns'][0]['name']) } else { Sanitize-PatName "${stem}_copy" }
                        $targetPath = [System.IO.Path]::Combine($dir, "$bName.pat")
                        $cnt = 2
                        while ([System.IO.File]::Exists($targetPath)) {
                            $targetPath = [System.IO.Path]::Combine($dir, "${bName}_${cnt}.pat")
                            $cnt++
                        }
                    }

                    [System.IO.File]::WriteAllText($targetPath, $nextText, (New-Object System.Text.UTF8Encoding($false)))

                    if ($mode -eq 'copy') {
                        $scanOpts = @{
                            channelId     = [string]$it['channelId']
                            paths         = @($targetPath)
                            folderTagMode = 'none'
                        }
                        [void](Invoke-IndexPathsIntoChannel -Ctx $Ctx -Options $scanOpts)
                    } else {
                        $extInfo = Get-AssetMetadataAndThumb $Ctx $targetPath
                        $fi = New-Object System.IO.FileInfo($targetPath)
                        $mergedMeta = @{}
                        if ($it['metadata'] -is [hashtable]) {
                            foreach ($mk in $it['metadata'].psbase.Keys) { $mergedMeta[$mk] = $it['metadata'][$mk] }
                        }
                        foreach ($mk in $extInfo['metadata'].psbase.Keys) { $mergedMeta[$mk] = $extInfo['metadata'][$mk] }
                        $mergedTags = @{}
                        if ($it['tags'] -is [hashtable]) {
                            foreach ($tk in $it['tags'].psbase.Keys) { $mergedTags[$tk] = $it['tags'][$tk] }
                        }
                        foreach ($tk in $extInfo['autoTags'].psbase.Keys) { $mergedTags[$tk] = $extInfo['autoTags'][$tk] }

                        $nextThumbId = if ($extInfo['thumbId']) { $extInfo['thumbId'] } else { $it['thumbnailId'] }
                        $nextThumbSrc = if ($extInfo['thumbId']) { $extInfo['thumbSource'] } else { $it['thumbnailSource'] }
                        $patchObj = @{
                            fileSize             = $fi.Length
                            fileModifiedAt       = $fi.LastWriteTimeUtc.ToString('o')
                            metadata             = $mergedMeta
                            tags                 = $mergedTags
                            thumbnailId          = $nextThumbId
                            thumbnailSource      = $nextThumbSrc
                            thumbnailNeedsReview = $extInfo['needsReview']
                        }
                        [void](Append-CatalogOp -Ctx $Ctx -Type 'ITEM_PATCH' -Payload @{ itemId = $itemId; patch = $patchObj })
                    }

                    Send-HttpJson $stream 200 @{
                        ok        = $true
                        savedPath = $targetPath
                        parsed    = (Parse-PatText $nextText)
                        status    = (Get-CatalogStatus $Ctx)
                        catalog   = $Ctx.State
                    }
                }
            }
        }
        elseif ($pathname -eq '/api/pat/split' -and $method -eq 'POST') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            $itemId = [string]$bodyObj['itemId']
            if (-not $itemId -or -not $Ctx.State['items'].ContainsKey($itemId)) {
                Send-HttpJson $stream 404 @{ error = 'Pattern item not found.' }
            } else {
                $it = $Ctx.State['items'][$itemId]
                $fp = [string]$it['filePath']
                if (-not [System.IO.File]::Exists($fp)) {
                    Send-HttpJson $stream 404 @{ error = "File not found on disk: $fp" }
                } else {
                    $rawText = [System.IO.File]::ReadAllText($fp, [System.Text.Encoding]::UTF8)
                    $parsed = Parse-PatText $rawText
                    if ($parsed['patterns'].Count -lt 2) {
                        Send-HttpJson $stream 400 @{ error = 'This .pat file contains fewer than 2 patterns.' }
                    } else {
                        $baseDir = [System.IO.Path]::GetDirectoryName($fp)
                        $orgByType = if ($bodyObj.ContainsKey('organizeByType')) { [bool]$bodyObj['organizeByType'] } else { $true }
                        $autoFix = if ($bodyObj.ContainsKey('autoFix')) { [bool]$bodyObj['autoFix'] } else { $true }
                        $created = New-Object System.Collections.ArrayList
                        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

                        foreach ($def in $parsed['patterns']) {
                            $safeName = Sanitize-PatName ([string]$def['name'])
                            $subDir = $baseDir
                            if ($orgByType) {
                                $subFolder = if ($def['type'] -eq 'MODEL') { 'model' } else { 'drafting' }
                                $subDir = [System.IO.Path]::Combine($baseDir, $subFolder)
                            }
                            if (-not [System.IO.Directory]::Exists($subDir)) { [void][System.IO.Directory]::CreateDirectory($subDir) }
                            $outPath = [System.IO.Path]::Combine($subDir, "$safeName.pat")
                            $n = 2
                            while ([System.IO.File]::Exists($outPath) -and ((Normalize-ComparePath $outPath) -ne (Normalize-ComparePath $fp))) {
                                $outPath = [System.IO.Path]::Combine($subDir, "${safeName}_${n}.pat")
                                $n++
                            }
                            $content = Format-PatDefinition $def $true $autoFix
                            [System.IO.File]::WriteAllText($outPath, $content, $utf8NoBom)
                            [void]$created.Add($outPath)
                        }

                        $ftMode = if ($orgByType) { 'folder_key' } else { 'none' }
                        [void](Invoke-IndexPathsIntoChannel -Ctx $Ctx -Options @{
                            channelId     = [string]$it['channelId']
                            paths         = $created
                            folderTagMode = $ftMode
                        })

                        Send-HttpJson $stream 200 @{
                            ok           = $true
                            createdCount = $created.Count
                            createdPaths = $created
                            status       = (Get-CatalogStatus $Ctx)
                            catalog      = $Ctx.State
                        }
                    }
                }
            }
        }
        elseif ($pathname -eq '/api/pat/export' -and $method -eq 'POST') {
            $itemIds = Ensure-ArrayList $bodyObj['itemIds']
            $defs = New-Object System.Collections.ArrayList
            $warns = New-Object System.Collections.ArrayList
            foreach ($id in $itemIds) {
                $sid = [string]$id
                if (-not $Ctx.State['items'].ContainsKey($sid)) { continue }
                $it = $Ctx.State['items'][$sid]
                if ([string]$it['itemType'] -ne 'file' -or ([string]$it['fileExtension']).ToLowerInvariant() -ne 'pat') { continue }
                $fp = [string]$it['filePath']
                if (-not [System.IO.File]::Exists($fp)) { [void]$warns.Add("Skipped missing file: $($it['displayName'])"); continue }
                try {
                    $p = Parse-PatText ([System.IO.File]::ReadAllText($fp, [System.Text.Encoding]::UTF8))
                    foreach ($d in $p['patterns']) { [void]$defs.Add($d) }
                } catch {
                    [void]$warns.Add("Failed to parse $($it['displayName'])")
                }
            }

            if ($defs.Count -eq 0) {
                Send-HttpJson $stream 400 @{ error = 'No valid .pat items selected for export.' }
            } else {
                $target = if ($bodyObj['target']) { [string]$bodyObj['target'] } else { 'revit-drafting' }
                $units = if ($bodyObj['units']) { [string]$bodyObj['units'] } else { 'INCH' }
                $scaleF = 1.0
                if ($bodyObj['scaleFactor']) { $scaleF = [double]$bodyObj['scaleFactor'] }
                $bName = if ($bodyObj['bundleName']) { [string]$bodyObj['bundleName'] } else { 'UCLAssets_Hatches' }
                $safeBundle = [regex]::Replace($bName, '[^A-Za-z0-9_-]+', '_')

                $res = Export-PatBundlePs -Defs $defs -Target $target -Units $units -ScaleFactor $scaleF -BundleName $bName
                foreach ($w in $res['warnings']) { [void]$warns.Add($w) }
                $fname = if ($target -eq 'bluebeam-bhx') { "$safeBundle.bhx" } else { "${safeBundle}_${target}.pat" }
                $mime = if ($target -eq 'bluebeam-bhx') { 'application/xml; charset=utf-8' } else { 'text/plain; charset=utf-8' }
                Send-HttpJson $stream 200 @{
                    filename = $fname
                    mimeType = $mime
                    content  = $res['content']
                    warnings = $warns
                    count    = $res['count']
                }
            }
        }
        elseif ($pathname -eq '/api/taxonomy' -and $method -eq 'GET') {
            $resTax = Get-AecTaxonomy -Ctx $Ctx
            Send-HttpJson $stream 200 $resTax
        }
        elseif ($pathname -eq '/api/taxonomy' -and $method -eq 'PUT') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            if (-not $Ctx.CatalogPath) {
                Send-HttpJson $stream 400 @{ error = 'No shared catalog connected.' }
            } elseif ($bodyObj['reset']) {
                Reset-AecTaxonomyOverride -Ctx $Ctx
                $taxDefRes = Get-AecTaxonomy -Ctx $Ctx
                Send-HttpJson $stream 200 @{ ok = $true; taxonomy = $taxDefRes['taxonomy']; isOverride = $false }
            } else {
                try {
                    $cand = if ($bodyObj.ContainsKey('taxonomy') -and $null -ne $bodyObj['taxonomy']) { $bodyObj['taxonomy'] } else { $bodyObj }
                    $savedTax = Save-AecTaxonomyOverride -Ctx $Ctx -TaxonomyObj $cand
                    Send-HttpJson $stream 200 @{ ok = $true; taxonomy = $savedTax; isOverride = $true }
                } catch {
                    Send-HttpJson $stream 400 @{ error = $_.Exception.Message }
                }
            }
        }
        elseif ($pathname -match '^/api/channels/([^/]+)/retag$' -and $method -eq 'POST') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            $channelId = [Uri]::UnescapeDataString($matches[1])
            $runOcr = [bool]$bodyObj['runOcr']
            Sync-CatalogStore -Ctx $Ctx | Out-Null
            if (-not $Ctx.State['channels'].ContainsKey($channelId)) {
                Send-HttpJson $stream 404 @{ error = "Channel not found: $channelId" }
            } else {
                $chObj = $Ctx.State['channels'][$channelId]
                $chProfile = if ($chObj['autoTagProfile']) { [string]$chObj['autoTagProfile'] } else { 'general' }
                $taxRes = Get-AecTaxonomy -Ctx $Ctx
                $activeTax = $taxRes['taxonomy']
                $managedKeys = @(
                    'material / finish', 'system', 'condition', 'manufacturer', 'revit category', 'host / placement', 'attributes',
                    'file type', 'revit version', 'revit family', 'revit type', 'classification', 'sheet number',
                    'autocad version', 'sketchup version', 'rhino version', 'pattern type', 'pattern units', 'multi-pattern', 'format'
                )
                $now = [DateTime]::UtcNow.ToString('o')
                $toUpsert = New-Object System.Collections.ArrayList
                $tagsAdded = 0
                $needsClsCount = 0
                $ocrScanned = 0

                foreach ($item in $Ctx.State['items'].psbase.Values) {
                    if ([string]$item['channelId'] -ne $channelId -or [string]$item['itemType'] -ne 'file') { continue }
                    $fp = [string]$item['filePath']
                    $dirName = ''
                    try { $dirName = [System.IO.Path]::GetFileName([System.IO.Path]::GetDirectoryName($fp)) } catch {}
                    $folderSegs = @()
                    if ($item['tags'] -is [System.Collections.IDictionary] -and $item['tags'].ContainsKey('Folder')) {
                        $folderSegs = @(Ensure-ArrayList $item['tags']['Folder'])
                    } elseif ($dirName) {
                        $folderSegs = @($dirName)
                    }

                    $freshMeta = @{}
                    if ($item['metadata'] -is [System.Collections.IDictionary]) {
                        foreach ($mk in $item['metadata'].psbase.Keys) { $freshMeta[$mk] = $item['metadata'][$mk] }
                    }
                    $freshAuto = @{}
                    $prevSrc = [string]$freshMeta['extractedTextSource']

                    if ([System.IO.File]::Exists($fp)) {
                        $extInfo = Get-AssetMetadataAndThumb -Ctx $Ctx -FilePath $fp -Profile $chProfile -Taxonomy $activeTax -FolderSegments $folderSegs -RunOcr $runOcr -ExistingMeta $item['metadata']
                        foreach ($mk in $extInfo.metadata.psbase.Keys) { $freshMeta[$mk] = $extInfo.metadata[$mk] }
                        $freshAuto = $extInfo.autoTags
                        if ($runOcr -and [string]$freshMeta['extractedTextSource'] -eq 'windows_ocr' -and $prevSrc -ne 'windows_ocr') {
                            $ocrScanned++
                        }
                    } else {
                        $taxOut = Invoke-TaxonomyAutoTagging -FilePath $fp -DisplayName ([string]$item['displayName']) -FileExtension ([string]$item['fileExtension']) -FolderSegments $folderSegs -Metadata $freshMeta -Profile $chProfile -Taxonomy $activeTax
                        $freshMeta['needsClassification'] = [bool]$taxOut['needsClassification']
                        $freshAuto = $taxOut['taxonomyTags']
                    }

                    if ([bool]$freshMeta['needsClassification']) { $needsClsCount++ }

                    $prevManaged = @{}
                    $keptUnmanaged = @{}
                    if ($item['autoAppliedTags'] -is [System.Collections.IDictionary]) {
                        foreach ($ak in $item['autoAppliedTags'].psbase.Keys) {
                            if ($managedKeys -contains ([string]$ak).ToLowerInvariant()) {
                                $prevManaged[$ak] = $item['autoAppliedTags'][$ak]
                            } else {
                                $keptUnmanaged[$ak] = $item['autoAppliedTags'][$ak]
                            }
                        }
                    }

                    $mergeRes = Merge-AutoTagsWithSuppression -ExistingTags $item['tags'] -ExistingAutoApplied $prevManaged -SuppressedAutoTags $item['suppressedAutoTags'] -NewAutoTags $freshAuto
                    $nextApplied = @{}
                    foreach ($uk in $keptUnmanaged.psbase.Keys) { $nextApplied[$uk] = $keptUnmanaged[$uk] }
                    foreach ($nk in $mergeRes['appliedAutoTags'].psbase.Keys) { $nextApplied[$nk] = $mergeRes['appliedAutoTags'][$nk] }

                    foreach ($tk in $mergeRes['mergedTags'].psbase.Keys) {
                        $prevSet = @{}
                        if ($item['tags'] -is [System.Collections.IDictionary] -and $item['tags'].ContainsKey($tk)) {
                            foreach ($pv in (Ensure-ArrayList $item['tags'][$tk])) { $prevSet[([string]$pv).ToLowerInvariant()] = $true }
                        }
                        foreach ($nv in (Ensure-ArrayList $mergeRes['mergedTags'][$tk])) {
                            if (-not $prevSet.ContainsKey(([string]$nv).ToLowerInvariant())) { $tagsAdded++ }
                        }
                    }

                    $clone = @{}
                    foreach ($ik in $item.psbase.Keys) { $clone[$ik] = $item[$ik] }
                    $clone['tags'] = $mergeRes['mergedTags']
                    $clone['autoAppliedTags'] = (Normalize-TagMap $nextApplied)
                    $clone['metadata'] = $freshMeta
                    $clone['updatedAt'] = $now
                    [void]$toUpsert.Add($clone)
                }

                for ($i = 0; $i -lt $toUpsert.Count; $i += 250) {
                    $batch = New-Object System.Collections.ArrayList
                    $end = [Math]::Min($i + 250, $toUpsert.Count)
                    for ($j = $i; $j -lt $end; $j++) { [void]$batch.Add($toUpsert[$j]) }
                    Add-CatalogOp -Ctx $Ctx -Type 'ITEMS_UPSERT' -Payload @{ items = $batch } | Out-Null
                }

                Send-HttpJson $stream 200 @{
                    ok                       = $true
                    itemsUpdated             = $toUpsert.Count
                    tagsAdded                = $tagsAdded
                    needsClassificationCount = $needsClsCount
                    ocrScanned               = $ocrScanned
                    status                   = (Get-CatalogStatus $Ctx)
                    catalog                  = $Ctx.State
                }
            }
        }
        elseif ($pathname -match '^/api/items/([^/]+)/extracted-text$' -and $method -eq 'POST') {
            if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
            $itemId = [Uri]::UnescapeDataString($matches[1])
            Sync-CatalogStore -Ctx $Ctx | Out-Null
            if (-not $Ctx.State['items'].ContainsKey($itemId)) {
                Send-HttpJson $stream 404 @{ error = "Item not found: $itemId" }
            } else {
                $item = $Ctx.State['items'][$itemId]
                $curMeta = @{}
                if ($item['metadata'] -is [System.Collections.IDictionary]) {
                    foreach ($mk in $item['metadata'].psbase.Keys) { $curMeta[$mk] = $item['metadata'][$mk] }
                }
                if ([string]$curMeta['extractedTextSource'] -eq 'dynamo_sidecar' -and -not [bool]$bodyObj['force']) {
                    Send-HttpJson $stream 200 @{
                        ok      = $true
                        skipped = $true
                        item    = $item
                        status  = (Get-CatalogStatus $Ctx)
                        catalog = $Ctx.State
                    }
                } else {
                    $rawTxt = ([string]$bodyObj['text']).Trim()
                    if ($rawTxt.Length -gt 16384) { $rawTxt = $rawTxt.Substring(0, 16384) }
                    $src = if ($bodyObj['source']) { [string]$bodyObj['source'] } else { 'pdf_text' }
                    $sig = if ($bodyObj['signature']) { [string]$bodyObj['signature'] } else { "$($item['fileSize']):$($item['fileModifiedAt'])" }
                    $curMeta['extractedText'] = $rawTxt
                    $curMeta['extractedTextSource'] = $src
                    $curMeta['extractedTextSignature'] = $sig

                    $chObj = $Ctx.State['channels'][[string]$item['channelId']]
                    $chProfile = if ($chObj -and $chObj['autoTagProfile']) { [string]$chObj['autoTagProfile'] } else { 'general' }
                    $taxRes = Get-AecTaxonomy -Ctx $Ctx
                    $dirName = ''
                    try { $dirName = [System.IO.Path]::GetFileName([System.IO.Path]::GetDirectoryName([string]$item['filePath'])) } catch {}
                    $folderSegs = @()
                    if ($item['tags'] -is [System.Collections.IDictionary] -and $item['tags'].ContainsKey('Folder')) {
                        $folderSegs = @(Ensure-ArrayList $item['tags']['Folder'])
                    } elseif ($dirName) {
                        $folderSegs = @($dirName)
                    }

                    $taxOut = Invoke-TaxonomyAutoTagging -FilePath ([string]$item['filePath']) -DisplayName ([string]$item['displayName']) -FileExtension ([string]$item['fileExtension']) -FolderSegments $folderSegs -Metadata $curMeta -Profile $chProfile -Taxonomy $taxRes['taxonomy']
                    $curMeta['needsClassification'] = [bool]$taxOut['needsClassification']

                    $taxKeys = @('material / finish', 'system', 'condition', 'manufacturer', 'revit category', 'host / placement', 'attributes')
                    $prevTaxAuto = @{}
                    $keptAuto = @{}
                    if ($item['autoAppliedTags'] -is [System.Collections.IDictionary]) {
                        foreach ($ak in $item['autoAppliedTags'].psbase.Keys) {
                            if ($taxKeys -contains ([string]$ak).ToLowerInvariant()) {
                                $prevTaxAuto[$ak] = $item['autoAppliedTags'][$ak]
                            } else {
                                $keptAuto[$ak] = $item['autoAppliedTags'][$ak]
                            }
                        }
                    }

                    $mergeRes = Merge-AutoTagsWithSuppression -ExistingTags $item['tags'] -ExistingAutoApplied $prevTaxAuto -SuppressedAutoTags $item['suppressedAutoTags'] -NewAutoTags $taxOut['taxonomyTags']
                    $nextApplied = @{}
                    foreach ($uk in $keptAuto.psbase.Keys) { $nextApplied[$uk] = $keptAuto[$uk] }
                    foreach ($nk in $mergeRes['appliedAutoTags'].psbase.Keys) { $nextApplied[$nk] = $mergeRes['appliedAutoTags'][$nk] }

                    Add-CatalogOp -Ctx $Ctx -Type 'ITEM_PATCH' -Payload @{
                        itemId = $itemId
                        patch  = @{
                            metadata        = $curMeta
                            tags            = $mergeRes['mergedTags']
                            autoAppliedTags = (Normalize-TagMap $nextApplied)
                        }
                    } | Out-Null

                    Send-HttpJson $stream 200 @{
                        ok      = $true
                        item    = $Ctx.State['items'][$itemId]
                        status  = (Get-CatalogStatus $Ctx)
                        catalog = $Ctx.State
                    }
                }
            }
        }
        else {
            Send-HttpJson $stream 404 @{ error = "Unknown endpoint: $method $pathname" }
        }
    } catch {
        $msg = $_.Exception.Message
        $code = if ($msg -match 'READ_ONLY') { 403 } else { 500 }
        if (Get-Command Write-StartupLog -ErrorAction SilentlyContinue) {
            Write-StartupLog "HTTP $code on $method $pathname : $msg"
        }
        try { Send-HttpJson $stream $code @{ error = $msg } } catch {}
    } finally {
        try { $stream.Dispose() } catch {}
        try { $Client.Close() } catch {}
    }
}
