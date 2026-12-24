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

$script:DriveResolutionCache = @{}
$script:LibRootInfoCache = @{}

function Resolve-MappedDriveToUnc {
    param([string]$RawPath)
    if ([string]::IsNullOrWhiteSpace($RawPath)) { return $RawPath }
    $p = $RawPath.Trim()
    if ((Test-IsPortableToken $p) -or $p.StartsWith('\\')) { return $p }
    if ($p.Length -lt 2 -or $p[1] -ne ':') { return $p }
    $c0 = $p[0]
    if (-not (($c0 -ge 'a' -and $c0 -le 'z') -or ($c0 -ge 'A' -and $c0 -le 'Z'))) { return $p }
    if ($p.Length -gt 2 -and $p[2] -ne '\' -and $p[2] -ne '/') { return $p }

    $letter = ([string]$c0).ToUpperInvariant()
    $rest = if ($p.Length -gt 2) { $p.Substring(2) } else { '' }

    if ($script:DriveResolutionCache.ContainsKey($letter)) {
        $cachedUnc = $script:DriveResolutionCache[$letter]
        if ([string]::IsNullOrEmpty($cachedUnc)) { return $p }
        $cleanRest = $rest.Replace('/', '\')
        if ($cleanRest -and -not $cleanRest.StartsWith('\')) { $cleanRest = '\' + $cleanRest }
        return ($cachedUnc + $cleanRest)
    }

    # Fast-path skip for local fixed/removable drives (only resolve Network drives)
    $isNetwork = $false
    try {
        $di = New-Object System.IO.DriveInfo($letter)
        if ($di.DriveType -eq [System.IO.DriveType]::Network) {
            $isNetwork = $true
        } else {
            $script:DriveResolutionCache[$letter] = ''
            return $p
        }
    } catch {
        # Disconnected or virtual mapped drive may throw; continue to PSDrive/Registry check
        $isNetwork = $true
    }
    if (-not $isNetwork) {
        $script:DriveResolutionCache[$letter] = ''
        return $p
    }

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
        $script:DriveResolutionCache[$letter] = $uncRoot
        $cleanRest = $rest.Replace('/', '\')
        if ($cleanRest -and -not $cleanRest.StartsWith('\')) { $cleanRest = '\' + $cleanRest }
        return ($uncRoot + $cleanRest)
    }
    $script:DriveResolutionCache[$letter] = ''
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

function Get-CachedLibRootInfo {
    param([string]$CatalogPath)
    if ($script:LibRootInfoCache.ContainsKey($CatalogPath)) {
        return $script:LibRootInfoCache[$CatalogPath]
    }
    $libRoot = Get-LibraryRootFromCatalogPath $CatalogPath
    $baseInfo = Split-NormalizedPathInfo $libRoot
    $prefix = if ($libRoot.EndsWith('\')) { $libRoot } else { $libRoot + '\' }
    $entry = @{
        libRoot       = $libRoot
        libRootPrefix = $prefix
        baseInfo      = $baseInfo
    }
    $script:LibRootInfoCache[$CatalogPath] = $entry
    return $entry
}

function ConvertTo-PortablePath {
    param(
        [string]$AbsPath,
        [string]$CatalogPath,
        [bool]$AllowSibling = $false
    )
    if ([string]::IsNullOrWhiteSpace($AbsPath) -or [string]::IsNullOrWhiteSpace($CatalogPath)) { return $AbsPath }
    $trimmed = $AbsPath.Trim()
    if ((Test-IsPortableToken $trimmed) -or $trimmed.StartsWith('http://', [System.StringComparison]::OrdinalIgnoreCase) -or $trimmed.StartsWith('https://', [System.StringComparison]::OrdinalIgnoreCase)) {
        return $trimmed
    }

    $cached = Get-CachedLibRootInfo $CatalogPath
    $libRoot = [string]$cached['libRoot']
    $prefix = [string]$cached['libRootPrefix']

    # O(1) prefix fast-path for standard paths inside library root (no '..' segments)
    if (-not $trimmed.Contains('..')) {
        $normWin = if ($trimmed.IndexOf('/') -ge 0) { $trimmed.Replace('/', '\') } else { $trimmed }
        if ($normWin.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $rel = $normWin.Substring($prefix.Length).TrimEnd('\')
            if ([string]::IsNullOrEmpty($rel)) { return $script:PortablePrefix }
            return ($script:PortablePrefix + '/' + $rel.Replace('\', '/'))
        }
        if ([string]::Equals($normWin.TrimEnd('\'), $libRoot.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase)) {
            return $script:PortablePrefix
        }
        if (-not $AllowSibling) {
            return $trimmed
        }
    }

    $baseInfo = $cached['baseInfo']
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

    $cached = Get-CachedLibRootInfo $CatalogPath
    $libRoot = [string]$cached['libRoot']
    if ($trimmed.Length -eq $script:PortablePrefix.Length) {
        return $libRoot
    }

    $rest = $trimmed.Substring($script:PortablePrefix.Length + 1)
    # O(1) string concat fast-path for standard @lib/sub/file paths (99.9% of items)
    if (-not $rest.Contains('..') -and -not $rest.Contains('./') -and -not $rest.Contains('.\')) {
        $relWin = $rest.Replace('/', '\').TrimStart('\')
        if ([string]::IsNullOrEmpty($relWin)) { return $libRoot }
        return ([string]$cached['libRootPrefix'] + $relWin)
    }

    $baseInfo = $cached['baseInfo']
    if ($null -eq $baseInfo) { return $StoredPath }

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
    $resolvedInfo = @{
        style       = $baseInfo['style']
        rootKey     = $baseInfo['rootKey']
        rootDisplay = $baseInfo['rootDisplay']
        segments    = $combined
    }
    return Format-NormalizedPathInfo $resolvedInfo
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

function Copy-ShallowDict {
    param($Dict)
    if ($Dict -is [hashtable]) {
        return $Dict.Clone()
    }
    if ($Dict -is [System.Collections.IDictionary]) {
        return (New-Object System.Collections.Hashtable($Dict, [System.StringComparer]::OrdinalIgnoreCase))
    }
    return @{}
}

function Copy-DeepCatalogValue {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [System.Collections.IDictionary]) {
        $ht = @{}
        foreach ($k in $Value.psbase.Keys) {
            $ht[$k] = Copy-DeepCatalogValue $Value[$k]
        }
        return $ht
    }
    if ($Value -is [System.Collections.IEnumerable] -and -not ($Value -is [string])) {
        $list = New-Object System.Collections.ArrayList
        foreach ($el in $Value) { [void]$list.Add((Copy-DeepCatalogValue $el)) }
        return ,$list
    }
    return $Value
}

function ConvertTo-HydratedItem {
    param(
        $RawItem,
        [string]$CatalogPath
    )
    if (-not ($RawItem -is [System.Collections.IDictionary])) { return $RawItem }
    if ([string]::IsNullOrWhiteSpace($CatalogPath) -or [string]$RawItem['itemType'] -ne 'file') {
        return (Copy-ShallowDict $RawItem)
    }
    $rawFp = [string]$RawItem['filePath']
    $fpPortable = ($rawFp.Length -ge 4 -and $rawFp.StartsWith('@lib', [System.StringComparison]::OrdinalIgnoreCase) -and (Test-IsPortableToken $rawFp))

    $rawMeta = $RawItem['metadata']
    $spPortable = $false
    $sppPortable = $false
    if ($rawMeta -is [System.Collections.IDictionary]) {
        $spVal = [string]$rawMeta['sidecarPath']
        if ($spVal.Length -ge 4 -and $spVal.StartsWith('@lib', [System.StringComparison]::OrdinalIgnoreCase)) {
            $spPortable = Test-IsPortableToken $spVal
        }
        $sppVal = [string]$rawMeta['sidecarPdfPath']
        if ($sppVal.Length -ge 4 -and $sppVal.StartsWith('@lib', [System.StringComparison]::OrdinalIgnoreCase)) {
            $sppPortable = Test-IsPortableToken $sppVal
        }
    }

    $it = Copy-ShallowDict $RawItem
    if ($fpPortable) {
        $it['filePath'] = Resolve-PortablePath -StoredPath $rawFp -CatalogPath $CatalogPath
    }
    if ($spPortable -or $sppPortable) {
        $mCopy = Copy-ShallowDict $rawMeta
        if ($spPortable) {
            $mCopy['sidecarPath'] = Resolve-PortablePath -StoredPath ([string]$mCopy['sidecarPath']) -CatalogPath $CatalogPath
        }
        if ($sppPortable) {
            $mCopy['sidecarPdfPath'] = Resolve-PortablePath -StoredPath ([string]$mCopy['sidecarPdfPath']) -CatalogPath $CatalogPath
        }
        $it['metadata'] = $mCopy
    }
    return $it
}

function ConvertTo-HydratedState {
    param(
        $RawState,
        [string]$CatalogPath
    )
    if (-not ($RawState -is [System.Collections.IDictionary])) { return $RawState }
    # Structural-sharing hydration: shallow-clone only containers & file items/rules so RawState stays un-hydrated without walking every nested tag/comment array
    $cloned = Copy-ShallowDict $RawState

    if ($RawState['channels'] -is [System.Collections.IDictionary]) {
        $chMap = @{}
        foreach ($ck in $RawState['channels'].psbase.Keys) { $chMap[$ck] = Copy-ShallowDict $RawState['channels'][$ck] }
        $cloned['channels'] = $chMap
    }
    if ($RawState['channelGroups'] -is [System.Collections.IDictionary]) {
        $cloned['channelGroups'] = Copy-ShallowDict $RawState['channelGroups']
    }
    if ($RawState['palettes'] -is [System.Collections.IDictionary]) {
        $cloned['palettes'] = Copy-ShallowDict $RawState['palettes']
    }
    if ($RawState['relatedLinks'] -is [System.Collections.IDictionary]) {
        $cloned['relatedLinks'] = Copy-ShallowDict $RawState['relatedLinks']
    }
    if ($RawState['comments'] -is [System.Collections.IDictionary]) {
        $cloned['comments'] = Copy-ShallowDict $RawState['comments']
    }

    $itemsOut = @{}
    if ($RawState['items'] -is [System.Collections.IDictionary]) {
        foreach ($ik in $RawState['items'].psbase.Keys) {
            $itemsOut[$ik] = ConvertTo-HydratedItem -RawItem $RawState['items'][$ik] -CatalogPath $CatalogPath
        }
    }
    $cloned['items'] = $itemsOut

    $rulesOut = @{}
    if ($RawState['streamRules'] -is [System.Collections.IDictionary]) {
        foreach ($rk in $RawState['streamRules'].psbase.Keys) {
            $rCopy = Copy-ShallowDict $RawState['streamRules'][$rk]
            if (-not [string]::IsNullOrWhiteSpace($CatalogPath) -and $rCopy['rootPath'] -and (Test-IsPortableToken ([string]$rCopy['rootPath']))) {
                $rCopy['rootPath'] = Resolve-PortablePath -StoredPath ([string]$rCopy['rootPath']) -CatalogPath $CatalogPath
            }
            $rulesOut[$rk] = $rCopy
        }
    }
    $cloned['streamRules'] = $rulesOut

    return $cloned
}

function ConvertTo-HydratedOp {
    param(
        $Op,
        [string]$CatalogPath
    )
    if (-not ($Op -is [System.Collections.IDictionary])) { return $Op }
    $type = [string]$Op['type']
    $payload = $Op['payload']
    if (-not ($payload -is [System.Collections.IDictionary])) { return (Copy-DeepCatalogValue $Op) }

    $hasCat = (-not [string]::IsNullOrWhiteSpace($CatalogPath))

    if ($type -eq 'ITEMS_UPSERT' -and $payload.ContainsKey('items')) {
        $clonedOp = Copy-ShallowDict $Op
        $clonedPayload = Copy-ShallowDict $payload
        $newItems = New-Object System.Collections.ArrayList
        foreach ($rawIt in (Ensure-ArrayList $payload['items'])) {
            if (-not ($rawIt -is [System.Collections.IDictionary])) { continue }
            $it = Copy-ShallowDict $rawIt
            if ($it['metadata'] -is [System.Collections.IDictionary]) {
                $it['metadata'] = Copy-ShallowDict $it['metadata']
            }
            if ($hasCat -and [string]$it['itemType'] -eq 'file') {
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
            [void]$newItems.Add($it)
        }
        $clonedPayload['items'] = $newItems
        $clonedOp['payload'] = $clonedPayload
        return $clonedOp
    }

    if ($type -eq 'ITEM_PATCH' -and ($payload['patch'] -is [System.Collections.IDictionary])) {
        $clonedOp = Copy-ShallowDict $Op
        $clonedPayload = Copy-ShallowDict $payload
        $patch = Copy-ShallowDict $payload['patch']
        if ($patch['metadata'] -is [System.Collections.IDictionary]) {
            $patch['metadata'] = Copy-ShallowDict $patch['metadata']
        }
        if ($hasCat) {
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
        }
        $clonedPayload['patch'] = $patch
        $clonedOp['payload'] = $clonedPayload
        return $clonedOp
    }

    if ($type -eq 'STREAM_RULE_UPSERT' -and ($payload['rule'] -is [System.Collections.IDictionary])) {
        $clonedOp = Copy-DeepCatalogValue $Op
        if ($hasCat -and $clonedOp['payload']['rule']['rootPath']) {
            $clonedOp['payload']['rule']['rootPath'] = Resolve-PortablePath -StoredPath ([string]$clonedOp['payload']['rule']['rootPath']) -CatalogPath $CatalogPath
        }
        return $clonedOp
    }

    if ($type -eq 'PATHS_BULK_REPLACE') {
        $clonedOp = Copy-ShallowDict $Op
        $clonedPayload = Copy-ShallowDict $payload
        if ($payload.ContainsKey('updates')) {
            $newUpdates = New-Object System.Collections.ArrayList
            foreach ($uRaw in (Ensure-ArrayList $payload['updates'])) {
                if (-not ($uRaw -is [System.Collections.IDictionary])) { continue }
                $u = Copy-ShallowDict $uRaw
                if ($hasCat) {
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
                [void]$newUpdates.Add($u)
            }
            $clonedPayload['updates'] = $newUpdates
        }
        if ($payload.ContainsKey('streamRuleUpdates')) {
            $newRuleUpdates = New-Object System.Collections.ArrayList
            foreach ($ruRaw in (Ensure-ArrayList $payload['streamRuleUpdates'])) {
                if (-not ($ruRaw -is [System.Collections.IDictionary])) { continue }
                $ru = Copy-ShallowDict $ruRaw
                if ($hasCat -and $ru['rootPath']) {
                    $ru['rootPath'] = Resolve-PortablePath -StoredPath ([string]$ru['rootPath']) -CatalogPath $CatalogPath
                }
                [void]$newRuleUpdates.Add($ru)
            }
            $clonedPayload['streamRuleUpdates'] = $newRuleUpdates
        }
        $clonedOp['payload'] = $clonedPayload
        return $clonedOp
    }

    return (Copy-DeepCatalogValue $Op)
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
