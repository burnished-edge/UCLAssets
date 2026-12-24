#requires -Version 5.1
# Pure PowerShell 5.1 Path Portability, Auto-Relative @lib/ Tokens, and Mapped-Drive-to-UNC Helpers

$script:PortablePrefix = '@lib'

function Test-IsPortableToken {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $false }
    $s = $RawPath.Trim()
    $low = $s.ToLowerInvariant()
    return ($low -eq $script:PortablePrefix -or $low.StartsWith('@lib/') -or $low.StartsWith('@lib\'))
}

function Test-IsAbsoluteWinOrPosixPath {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $false }
    $s = $RawPath.Trim()
    if ($s -match '^[a-zA-Z]:([\\/]|$)') { return $true }
    if ($s -match '^\\\\[^\\]+\\[^\\]+') { return $true }
    if ($s.StartsWith('/')) { return $true }
    return $false
}

function Resolve-MappedDriveToUnc {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $RawPath }
    $p = $RawPath.Trim()
    if ((Test-IsPortableToken $p) -or $p.StartsWith('\\')) { return $p }
    if ($p -notmatch '^([a-zA-Z]):([\\/].*)?$') { return $p }

    $letter = $matches[1].ToUpperInvariant()
    $rest = if ($matches[2]) { $matches[2] } else { '' }

    # Fast-path skip for local fixed/removable drives (only resolve Network drives)
    $isNetwork = $false
    try {
        $di = New-Object System.IO.DriveInfo($letter)
        if ($di.DriveType -eq [System.IO.DriveType]::Network) {
            $isNetwork = $true
        } else {
            return $p
        }
    } catch {
        # Disconnected or virtual mapped drive may throw; continue to PSDrive/Registry check
        $isNetwork = $true
    }
    if (-not $isNetwork) { return $p }

    $uncRoot = $null
    try {
        $drv = Get-PSDrive -Name $letter -PSProvider FileSystem -ErrorAction SilentlyContinue
        if ($null -ne $drv -and -not [string]::IsNullOrWhiteSpace([string]$drv.DisplayRoot)) {
            $cand = [string]$drv.DisplayRoot
            if ($cand.StartsWith('\\')) {
                $uncRoot = $cand.TrimEnd('\', '/')
            }
        }
    } catch {}

    if (-not $uncRoot) {
        try {
            $rk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Network\$letter")
            if ($null -ne $rk) {
                try {
                    $rp = [string]$rk.GetValue('RemotePath')
                    if ($rp -and $rp.StartsWith('\\')) {
                        $uncRoot = $rp.TrimEnd('\', '/')
                    }
                } finally {
                    $rk.Close()
                }
            }
        } catch {}
    }

    if ($uncRoot) {
        $cleanRest = $rest.Replace('/', '\')
        if ($cleanRest -and -not $cleanRest.StartsWith('\')) { $cleanRest = '\' + $cleanRest }
        return ($uncRoot + $cleanRest)
    }
    return $p
}

function Split-NormalizedPathInfo {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $null }
    $s = $RawPath.Trim()

    if ($s -match '^\\\\([^\\]+)\\([^\\]+)(.*)$') {
        $srv = $matches[1]
        $shr = $matches[2]
        $rest = $matches[3]
        $segs = New-Object System.Collections.ArrayList
        foreach ($seg in ($rest -split '[\\/]+')) {
            if (-not $seg -or $seg -eq '.') { continue }
            if ($seg -eq '..') {
                if ($segs.Count -gt 0) { $segs.RemoveAt($segs.Count - 1) }
            } else {
                [void]$segs.Add($seg)
            }
        }
        return @{
            style       = 'win-unc'
            rootKey     = ('\\' + $srv.ToLowerInvariant() + '\' + $shr.ToLowerInvariant())
            rootDisplay = ('\\' + $srv + '\' + $shr)
            segments    = $segs
        }
    }

    if ($s -match '^([a-zA-Z]):(.*)$') {
        $ltr = $matches[1].ToUpperInvariant()
        $rest = $matches[2]
        $segs = New-Object System.Collections.ArrayList
        foreach ($seg in ($rest -split '[\\/]+')) {
            if (-not $seg -or $seg -eq '.') { continue }
            if ($seg -eq '..') {
                if ($segs.Count -gt 0) { $segs.RemoveAt($segs.Count - 1) }
            } else {
                [void]$segs.Add($seg)
            }
        }
        return @{
            style       = 'win-drive'
            rootKey     = ($ltr.ToLowerInvariant() + ':')
            rootDisplay = ($ltr + ':\')
            segments    = $segs
        }
    }

    return $null
}

function Format-NormalizedPathInfo {
    param($Info)
    if ($null -eq $Info) { return '' }
    $segs = @($Info['segments'])
    if ($Info['style'] -eq 'win-drive') {
        if ($segs.Count -eq 0) { return [string]$Info['rootDisplay'] }
        return ([string]$Info['rootDisplay'] + ($segs -join '\'))
    }
    if ($Info['style'] -eq 'win-unc') {
        if ($segs.Count -eq 0) { return [string]$Info['rootDisplay'] }
        return ([string]$Info['rootDisplay'] + '\' + ($segs -join '\'))
    }
    return ''
}

function Get-LibraryRootFromCatalogPath {
    param([string]$CatalogPath)
    if ([string]::IsNullOrWhiteSpace($CatalogPath)) { return $CatalogPath }
    $info = Split-NormalizedPathInfo $CatalogPath
    if ($null -eq $info) {
        $parent = [System.IO.Path]::GetDirectoryName($CatalogPath)
        if ($parent) { return $parent }
        return $CatalogPath
    }
    $segs = $info['segments']
    if ($segs.Count -gt 0) {
        $parentSegs = New-Object System.Collections.ArrayList
        for ($i = 0; $i -lt ($segs.Count - 1); $i++) { [void]$parentSegs.Add($segs[$i]) }
        $info['segments'] = $parentSegs
    }
    return Format-NormalizedPathInfo $info
}

function ConvertTo-PortablePath {
    param(
        [string]$AbsPath,
        [string]$CatalogPath,
        [bool]$AllowSibling = $false
    )
    if ([string]::IsNullOrWhiteSpace($AbsPath) -or [string]::IsNullOrWhiteSpace($CatalogPath)) { return $AbsPath }
    $trimmed = $AbsPath.Trim()
    if ((Test-IsPortableToken $trimmed) -or ($trimmed -match '^https?://')) { return $trimmed }

    $libRoot = Get-LibraryRootFromCatalogPath $CatalogPath
    $baseInfo = Split-NormalizedPathInfo $libRoot
    $targetInfo = Split-NormalizedPathInfo $trimmed
    if ($null -eq $baseInfo -or $null -eq $targetInfo) { return $trimmed }
    if ($baseInfo['style'] -ne $targetInfo['style'] -or $baseInfo['rootKey'] -ne $targetInfo['rootKey']) {
        return $trimmed
    }

    $bSegs = $baseInfo['segments']
    $tSegs = $targetInfo['segments']
    $common = 0
    $maxCommon = [Math]::Min($bSegs.Count, $tSegs.Count)
    while ($common -lt $maxCommon -and ([string]::Compare([string]$bSegs[$common], [string]$tSegs[$common], [System.StringComparison]::OrdinalIgnoreCase) -eq 0)) {
        $common++
    }

    $upCount = $bSegs.Count - $common
    if ($upCount -gt 0) {
        if (-not $AllowSibling) { return $trimmed }
        if ($upCount -gt 3) { return $trimmed }
    }

    $relParts = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $upCount; $i++) { [void]$relParts.Add('..') }
    for ($i = $common; $i -lt $tSegs.Count; $i++) { [void]$relParts.Add([string]$tSegs[$i]) }

    if ($relParts.Count -eq 0) { return $script:PortablePrefix }
    return ($script:PortablePrefix + '/' + ($relParts -join '/'))
}

function Resolve-PortablePath {
    param(
        [string]$StoredPath,
        [string]$CatalogPath
    )
    if ([string]::IsNullOrWhiteSpace($StoredPath) -or [string]::IsNullOrWhiteSpace($CatalogPath)) { return $StoredPath }
    $trimmed = $StoredPath.Trim()
    if (-not (Test-IsPortableToken $trimmed)) { return $StoredPath }

    $libRoot = Get-LibraryRootFromCatalogPath $CatalogPath
    $baseInfo = Split-NormalizedPathInfo $libRoot
    if ($null -eq $baseInfo) { return $StoredPath }

    $rest = if ($trimmed.Length -gt $script:PortablePrefix.Length) { $trimmed.Substring($script:PortablePrefix.Length + 1) } else { '' }
    $combined = New-Object System.Collections.ArrayList
    foreach ($s in $baseInfo['segments']) { [void]$combined.Add($s) }
    if ($rest) {
        foreach ($seg in ($rest -split '[\\/]+')) {
            if (-not $seg -or $seg -eq '.') { continue }
            if ($seg -eq '..') {
                if ($combined.Count -gt 0) { $combined.RemoveAt($combined.Count - 1) }
            } else {
                [void]$combined.Add($seg)
            }
        }
    }
    $baseInfo['segments'] = $combined
    return Format-NormalizedPathInfo $baseInfo
}

function Get-PortableRelativeDir {
    param(
        [string]$FromDir,
        [string]$TargetDir
    )
    $fromInfo = Split-NormalizedPathInfo $FromDir
    $targetInfo = Split-NormalizedPathInfo $TargetDir
    if ($null -eq $fromInfo -or $null -eq $targetInfo) { return $null }
    if ($fromInfo['style'] -ne $targetInfo['style'] -or $fromInfo['rootKey'] -ne $targetInfo['rootKey']) {
        return $null
    }

    $fSegs = $fromInfo['segments']
    $tSegs = $targetInfo['segments']
    $common = 0
    $maxCommon = [Math]::Min($fSegs.Count, $tSegs.Count)
    while ($common -lt $maxCommon -and ([string]::Compare([string]$fSegs[$common], [string]$tSegs[$common], [System.StringComparison]::OrdinalIgnoreCase) -eq 0)) {
        $common++
    }

    $upCount = $fSegs.Count - $common
    $parts = New-Object System.Collections.ArrayList
    for ($i = 0; $i -lt $upCount; $i++) { [void]$parts.Add('..') }
    for ($i = $common; $i -lt $tSegs.Count; $i++) { [void]$parts.Add([string]$tSegs[$i]) }

    if ($parts.Count -eq 0) { return '.' }
    $rel = $parts -join '\'
    if ($parts[0] -eq '..') { return $rel }
    return ('.\' + $rel)
}

function Resolve-ConfigRelativePath {
    param(
        [string]$RawPath,
        [string]$BaseDir
    )
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $RawPath }
    $trimmed = $RawPath.Trim()
    if (Test-IsAbsoluteWinOrPosixPath $trimmed) {
        return Resolve-MappedDriveToUnc $trimmed
    }
    $norm = $trimmed.Replace('/', '\')
    $combined = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($BaseDir, $norm))
    return Resolve-MappedDriveToUnc $combined
}

function ConvertTo-DehydratedPath {
    param(
        [string]$RawPath,
        [string]$CatalogPath,
        [bool]$AllowSibling = $false
    )
    if ([string]::IsNullOrWhiteSpace($RawPath) -or [string]::IsNullOrWhiteSpace($CatalogPath)) { return $RawPath }
    if (Test-IsPortableToken $RawPath) { return $RawPath }
    $unc = Resolve-MappedDriveToUnc $RawPath
    return ConvertTo-PortablePath -AbsPath $unc -CatalogPath $CatalogPath -AllowSibling $AllowSibling
}

function ConvertTo-HydratedState {
    param(
        $RawState,
        [string]$CatalogPath
    )
    # Deep clone via JSON so RawState remains strictly un-hydrated on disk
    $cloned = ConvertFrom-SafeJson (ConvertTo-SafeJson $RawState)
    if ([string]::IsNullOrWhiteSpace($CatalogPath)) { return $cloned }

    if ($cloned['items'] -is [System.Collections.IDictionary]) {
        foreach ($it in $cloned['items'].psbase.Values) {
            if (-not ($it -is [System.Collections.IDictionary])) { continue }
            if ([string]$it['itemType'] -ne 'file') { continue }
            if ($it['filePath']) {
                $it['filePath'] = Resolve-PortablePath -StoredPath ([string]$it['filePath']) -CatalogPath $CatalogPath
            }
            if ($it['metadata'] -is [System.Collections.IDictionary]) {
                if ($it['metadata']['sidecarPath']) {
                    $it['metadata']['sidecarPath'] = Resolve-PortablePath -StoredPath ([string]$it['metadata']['sidecarPath']) -CatalogPath $CatalogPath
                }
                if ($it['metadata']['sidecarPdfPath']) {
                    $it['metadata']['sidecarPdfPath'] = Resolve-PortablePath -StoredPath ([string]$it['metadata']['sidecarPdfPath']) -CatalogPath $CatalogPath
                }
            }
        }
    }

    if ($cloned['streamRules'] -is [System.Collections.IDictionary]) {
        foreach ($rule in $cloned['streamRules'].psbase.Values) {
            if (-not ($rule -is [System.Collections.IDictionary])) { continue }
            if ($rule['rootPath']) {
                $rule['rootPath'] = Resolve-PortablePath -StoredPath ([string]$rule['rootPath']) -CatalogPath $CatalogPath
            }
        }
    }

    return $cloned
}

function ConvertTo-HydratedOp {
    param(
        $Op,
        [string]$CatalogPath
    )
    # Deep-clone ONLY this single small op so RawState and hydrated State never share mutable hashtables
    $cloned = ConvertFrom-SafeJson (ConvertTo-SafeJson $Op)
    if ([string]::IsNullOrWhiteSpace($CatalogPath)) { return $cloned }
    if (-not ($cloned -is [System.Collections.IDictionary])) { return $cloned }
    $type = [string]$cloned['type']
    $payload = $cloned['payload']
    if (-not ($payload -is [System.Collections.IDictionary])) { return $cloned }

    if ($type -eq 'ITEMS_UPSERT' -and $payload.ContainsKey('items')) {
        foreach ($it in (Ensure-ArrayList $payload['items'])) {
            if (-not ($it -is [System.Collections.IDictionary])) { continue }
            if ([string]$it['itemType'] -ne 'file') { continue }
            if ($it['filePath']) {
                $it['filePath'] = Resolve-PortablePath -StoredPath ([string]$it['filePath']) -CatalogPath $CatalogPath
            }
            if ($it['metadata'] -is [System.Collections.IDictionary]) {
                if ($it['metadata']['sidecarPath']) {
                    $it['metadata']['sidecarPath'] = Resolve-PortablePath -StoredPath ([string]$it['metadata']['sidecarPath']) -CatalogPath $CatalogPath
                }
                if ($it['metadata']['sidecarPdfPath']) {
                    $it['metadata']['sidecarPdfPath'] = Resolve-PortablePath -StoredPath ([string]$it['metadata']['sidecarPdfPath']) -CatalogPath $CatalogPath
                }
            }
        }
    } elseif ($type -eq 'ITEM_PATCH' -and ($payload['patch'] -is [System.Collections.IDictionary])) {
        $patch = $payload['patch']
        if ($patch['filePath']) {
            $patch['filePath'] = Resolve-PortablePath -StoredPath ([string]$patch['filePath']) -CatalogPath $CatalogPath
        }
        if ($patch['metadata'] -is [System.Collections.IDictionary]) {
            if ($patch['metadata']['sidecarPath']) {
                $patch['metadata']['sidecarPath'] = Resolve-PortablePath -StoredPath ([string]$patch['metadata']['sidecarPath']) -CatalogPath $CatalogPath
            }
            if ($patch['metadata']['sidecarPdfPath']) {
                $patch['metadata']['sidecarPdfPath'] = Resolve-PortablePath -StoredPath ([string]$patch['metadata']['sidecarPdfPath']) -CatalogPath $CatalogPath
            }
        }
    } elseif ($type -eq 'STREAM_RULE_UPSERT' -and ($payload['rule'] -is [System.Collections.IDictionary])) {
        if ($payload['rule']['rootPath']) {
            $payload['rule']['rootPath'] = Resolve-PortablePath -StoredPath ([string]$payload['rule']['rootPath']) -CatalogPath $CatalogPath
        }
    } elseif ($type -eq 'PATHS_BULK_REPLACE') {
        if ($payload.ContainsKey('updates')) {
            foreach ($u in (Ensure-ArrayList $payload['updates'])) {
                if (-not ($u -is [System.Collections.IDictionary])) { continue }
                if ($u.ContainsKey('newPath') -and $null -ne $u['newPath']) {
                    $u['newPath'] = Resolve-PortablePath -StoredPath ([string]$u['newPath']) -CatalogPath $CatalogPath
                }
                if ($u.ContainsKey('sidecarPath') -and $null -ne $u['sidecarPath']) {
                    $u['sidecarPath'] = Resolve-PortablePath -StoredPath ([string]$u['sidecarPath']) -CatalogPath $CatalogPath
                }
                if ($u.ContainsKey('sidecarPdfPath') -and $null -ne $u['sidecarPdfPath']) {
                    $u['sidecarPdfPath'] = Resolve-PortablePath -StoredPath ([string]$u['sidecarPdfPath']) -CatalogPath $CatalogPath
                }
            }
        }
        if ($payload.ContainsKey('streamRuleUpdates')) {
            foreach ($ru in (Ensure-ArrayList $payload['streamRuleUpdates'])) {
                if (-not ($ru -is [System.Collections.IDictionary])) { continue }
                if ($ru['rootPath']) {
                    $ru['rootPath'] = Resolve-PortablePath -StoredPath ([string]$ru['rootPath']) -CatalogPath $CatalogPath
                }
            }
        }
    }

    return $cloned
}

function Get-PortabilityStats {
    param($RawState)
    $pItems = 0; $aItems = 0; $pRules = 0; $aRules = 0
    if ($RawState['items'] -is [System.Collections.IDictionary]) {
        foreach ($it in $RawState['items'].psbase.Values) {
            if ([string]$it['itemType'] -ne 'file') { continue }
            if (Test-IsPortableToken ([string]$it['filePath'])) { $pItems++ } else { $aItems++ }
        }
    }
    if ($RawState['streamRules'] -is [System.Collections.IDictionary]) {
        foreach ($rule in $RawState['streamRules'].psbase.Values) {
            $rp = [string]$rule['rootPath']
            if (-not $rp) { continue }
            if (Test-IsPortableToken $rp) { $pRules++ } else { $aRules++ }
        }
    }
    return @{
        portableItems       = $pItems
        absoluteItems       = $aItems
        portableStreamRules = $pRules
        absoluteStreamRules = $aRules
    }
}
