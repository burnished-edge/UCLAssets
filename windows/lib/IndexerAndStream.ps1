#requires -Version 5.1
# UCLAssets Non-Destructive Indexer, Path Repair, and Stream Sync (Pure PowerShell 5.1)

function Normalize-ComparePath {
    param([string]$PathStr)
    if ([string]::IsNullOrWhiteSpace($PathStr)) { return '' }
    return ([regex]::Replace($PathStr.Trim(), '[\\/]+', '\')).ToLowerInvariant()
}

function Convert-GlobToRegex {
    param([string]$Glob)
    $esc = [regex]::Escape($Glob.Trim())
    $esc = $esc.Replace('\*\*', '::DS::').Replace('\*', '[^/\\]*').Replace('\?', '[^/\\]').Replace('::DS::', '.*')
    return "^$esc$"
}

function Test-ShouldIncludeFile {
    param([string]$FileName, [string]$RelPath, [string[]]$IncludeGlobs, [string[]]$ExcludeGlobs)
    if ($FileName -match '\.\d{4}\.(rvt|rfa|rte|rft)$') { return $false }
    if ($FileName.StartsWith('~$') -or $FileName -eq 'Thumbs.db' -or $FileName -eq '.DS_Store') { return $false }

    if ($ExcludeGlobs) {
        foreach ($g in $ExcludeGlobs) {
            if ([string]::IsNullOrWhiteSpace($g)) { continue }
            $pat = Convert-GlobToRegex $g
            if ($FileName -imatch $pat -or $RelPath -imatch $pat) { return $false }
        }
    }
    $validInc = @($IncludeGlobs | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($validInc.Count -gt 0) {
        foreach ($g in $validInc) {
            $pat = Convert-GlobToRegex $g
            if ($FileName -imatch $pat -or $RelPath -imatch $pat) { return $true }
        }
        return $false
    }
    return $true
}

function Test-IsRevitTypeCatalogTxt {
    param([string]$FilePath)
    $sr = $null
    try {
        $sr = New-Object System.IO.StreamReader($FilePath, [System.Text.Encoding]::UTF8, $true)
        $first = $sr.ReadLine()
        if ($null -eq $first) { return $false }
        return $first.Contains('##')
    } catch {
        return $false
    } finally {
        if ($null -ne $sr) { $sr.Dispose() }
    }
}

function Discover-IndexableFiles {
    param($Options)
    $incGlobs = @((Ensure-ArrayList $Options['includeGlobs']) | ForEach-Object { [string]$_ })
    $excGlobs = @((Ensure-ArrayList $Options['excludeGlobs']) | ForEach-Object { [string]$_ })

    $candidates = New-Object System.Collections.ArrayList
    $errors = New-Object System.Collections.ArrayList
    $subfolderCount = 0
    $skippedBackups = 0
    $aecPrimary = @('.rvt', '.rfa', '.rte', '.rft', '.dwg', '.dxf', '.dwf', '.dwfx', '.skp', '.3dm', '.ifc', '.pat', '.bhx', '.dgn', '.cel', '.max', '.rpc')
    $sidecarImgExts = @('.jpg', '.jpeg', '.jpe', '.png', '.tif', '.tiff', '.bmp', '.webp', '.tga')

    foreach ($rawP in (Ensure-ArrayList $Options['paths'])) {
        $trimmed = Resolve-MappedDriveToUnc (([string]$rawP).Trim().Trim('"'))
        if (-not $trimmed) { continue }
        if ($trimmed.Length -gt 3 -and -not ($trimmed -match '^\\\\[^\\]+\\[^\\]+\\?$')) {
            $trimmed = $trimmed.TrimEnd('\', '/')
        }
        $resolved = $null
        try {
            $resolved = [System.IO.Path]::GetFullPath($trimmed)
        } catch {
            [void]$errors.Add("Invalid path ${trimmed}: $($_.Exception.Message)")
            continue
        }

        if ([System.IO.File]::Exists($resolved)) {
            $fn = [System.IO.Path]::GetFileName($resolved)
            if ($fn -match '\.\d{4}\.(rvt|rfa|rte|rft)$') {
                $skippedBackups++
            } elseif (Test-ShouldIncludeFile $fn $fn $incGlobs $excGlobs) {
                [void]$candidates.Add(@{ filePath = $resolved; relSegments = @() })
            }
        } elseif ([System.IO.Directory]::Exists($resolved)) {
            $rootName = (New-Object System.IO.DirectoryInfo($resolved)).Name
            $queue = New-Object 'System.Collections.Generic.Queue[hashtable]'
            $queue.Enqueue(@{ dir = $resolved; segs = @() })

            while ($queue.Count -gt 0) {
                $node = $queue.Dequeue()
                $curDir = [string]$node['dir']
                $segs = @($node['segs'])

                $isCatalogRoot = [System.IO.File]::Exists([System.IO.Path]::Combine($curDir, 'catalog.meta.json'))

                $files = @()
                try {
                    $files = [System.IO.Directory]::GetFiles($curDir)
                } catch {
                    [void]$errors.Add("Cannot read files in ${curDir}: $($_.Exception.Message)")
                    $files = @()
                }

                $dirs = @()
                try {
                    $dirs = [System.IO.Directory]::GetDirectories($curDir)
                } catch {
                    [void]$errors.Add("Cannot list subfolders in ${curDir}: $($_.Exception.Message)")
                    $dirs = @()
                }

                $aecStems = @{}
                $rfaStems = @{}
                foreach ($f in $files) {
                    $ext = [System.IO.Path]::GetExtension($f).ToLowerInvariant()
                    $stLow = [System.IO.Path]::GetFileNameWithoutExtension($f).ToLowerInvariant()
                    if ($aecPrimary -contains $ext) {
                        $aecStems[$stLow] = $true
                    }
                    if ($ext -eq '.rfa') {
                        $rfaStems[$stLow] = $true
                    }
                }

                foreach ($f in $files) {
                    $fn = [System.IO.Path]::GetFileName($f)
                    $fnLow = $fn.ToLowerInvariant()
                    if ($fn.StartsWith('.uclassets')) { continue }
                    if ($fnLow.EndsWith('.uclassets.json') -or $fnLow -eq 'uclassets-metadata.json' -or $fnLow -eq 'uclassets-metadata.json.tmp' -or $fnLow -eq '_uclassets_export_log.txt') { continue }
                    if ($isCatalogRoot -and ($fn -ieq 'catalog.meta.json' -or $fn -ieq 'snapshot.json')) { continue }
                    if ($fn -match '\.\d{4}\.(rvt|rfa|rte|rft)$') {
                        $skippedBackups++
                        continue
                    }
                    $ext = [System.IO.Path]::GetExtension($f).ToLowerInvariant()
                    $stem = [System.IO.Path]::GetFileNameWithoutExtension($f).ToLowerInvariant()
                    if (($sidecarImgExts -contains $ext) -and $aecStems.ContainsKey($stem)) { continue }
                    if ($ext -eq '.txt' -and $rfaStems.ContainsKey($stem) -and (Test-IsRevitTypeCatalogTxt $f)) { continue }
                    $rel = if ($segs.Count -gt 0) { "$($segs -join '/')/$fn" } else { $fn }
                    if (Test-ShouldIncludeFile $fn $rel $incGlobs $excGlobs) {
                        [void]$candidates.Add(@{ filePath = $f; relSegments = @($rootName) + $segs })
                    }
                }

                foreach ($d in $dirs) {
                    $dn = [System.IO.Path]::GetFileName($d)
                    $dnLow = $dn.ToLowerInvariant()
                    if ($dnLow -eq 'thumbnails' -or $dnLow -eq '.thumbs' -or $dn.StartsWith('.uclassets')) { continue }
                    if ($isCatalogRoot -and ($dnLow -eq 'ops' -or $dnLow -eq 'thumbs' -or $dnLow -eq 'locks')) { continue }
                    $subfolderCount++
                    $nextSegs = $segs + @($dn)
                    $queue.Enqueue(@{ dir = $d; segs = $nextSegs })
                }
            }
        } else {
            [void]$errors.Add("Path not found: $trimmed")
        }
    }

    return @{
        entries        = $candidates
        totalFiles     = $candidates.Count
        subfolderCount = $subfolderCount
        skippedBackups = $skippedBackups
        errors         = $errors
    }
}

function Invoke-IndexPathsIntoChannel {
    param($Ctx, $Options)
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    $channelId = [string]$Options['channelId']
    if (-not $Ctx.State['channels'].ContainsKey($channelId)) { throw "Channel not found: $channelId" }

    $channelObj = $Ctx.State['channels'][$channelId]
    $chProfile = if ($channelObj['autoTagProfile']) { [string]$channelObj['autoTagProfile'] } else { 'general' }
    $taxRes = Get-AecTaxonomy -Ctx $Ctx
    $activeTax = $taxRes['taxonomy']

    $mode = if ($Options['folderTagMode']) { [string]$Options['folderTagMode'] } else { 'folder_key' }
    $depthMap = Ensure-ArrayList $Options['depthKeyMap']
    $skipDups = if ($Options.ContainsKey('skipDuplicates')) { [bool]$Options['skipDuplicates'] } else { $true }
    $updateExisting = [bool]$Options['updateExisting']
    $staticTags = Ensure-Hashtable $Options['staticTags']

    $existingByPath = @{}
    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['channelId'] -eq $channelId -and [string]$item['itemType'] -eq 'file') {
            $existingByPath[(Normalize-ComparePath ([string]$item['filePath']))] = $item
        }
    }

    $candidates = New-Object System.Collections.ArrayList
    $errors = New-Object System.Collections.ArrayList

    if ($Options.ContainsKey('discoveredEntries') -and $null -ne $Options['discoveredEntries']) {
        foreach ($rawEnt in (Ensure-ArrayList $Options['discoveredEntries'])) {
            $ent = Ensure-Hashtable $rawEnt
            $fp = [string]$ent['filePath']
            if ([string]::IsNullOrWhiteSpace($fp)) { continue }
            $segsList = Ensure-ArrayList $ent['relSegments']
            [void]$candidates.Add(@{ filePath = $fp; relSegments = @($segsList) })
        }
    } else {
        $disc = Discover-IndexableFiles -Options $Options
        $candidates = $disc['entries']
        $errors = $disc['errors']
    }

    $toUpsert = New-Object System.Collections.ArrayList
    $added = 0; $updated = 0; $skipped = 0; $procCount = 0
    $now = [DateTime]::UtcNow.ToString('o')

    foreach ($cand in $candidates) {
        $procCount++
        if (($procCount % 5) -eq 0) {
            try { [System.Windows.Forms.Application]::DoEvents() } catch {}
        }
        $fp = [string]$cand['filePath']
        $norm = Normalize-ComparePath $fp
        $existing = $existingByPath[$norm]
        if ($null -ne $existing -and $skipDups -and -not $updateExisting) {
            $skipped++
            continue
        }
        try { $fi = New-Object System.IO.FileInfo($fp) } catch {
            [void]$errors.Add("Cannot stat $fp")
            continue
        }

        $segs = @($cand['relSegments'])
        $exMeta = if ($existing) { $existing['metadata'] } else { $null }
        $extInfo = Get-AssetMetadataAndThumb -Ctx $Ctx -FilePath $fp -Profile $chProfile -Taxonomy $activeTax -FolderSegments $segs -ExistingMeta $exMeta
        $folderTags = @{}
        $subSegs = if ($segs.Count -gt 1) { $segs[1..($segs.Count - 1)] } else { $segs }
        if ($mode -eq 'folder_key' -and $subSegs.Count -gt 0) {
            $folderTags['Folder'] = $subSegs
        } elseif ($mode -eq 'depth_map' -and $subSegs.Count -gt 0) {
            for ($idx = 0; $idx -lt $subSegs.Count; $idx++) {
                $k = if ($idx -lt $depthMap.Count -and -not [string]::IsNullOrWhiteSpace([string]$depthMap[$idx])) { ([string]$depthMap[$idx]).Trim() } else { 'Folder' }
                if (-not $folderTags.ContainsKey($k)) { $folderTags[$k] = New-Object System.Collections.ArrayList }
                [void]$folderTags[$k].Add($subSegs[$idx])
            }
        }

        $freshAuto = @{}
        foreach ($srcMap in @($folderTags, $extInfo.autoTags)) {
            if ($srcMap -is [System.Collections.IDictionary]) {
                foreach ($k in $srcMap.psbase.Keys) {
                    if (-not $freshAuto.ContainsKey($k)) { $freshAuto[$k] = New-Object System.Collections.ArrayList }
                    foreach ($v in (Ensure-ArrayList $srcMap[$k])) { [void]$freshAuto[$k].Add($v) }
                }
            }
        }
        $freshAuto = Normalize-TagMap $freshAuto

        $ext = [System.IO.Path]::GetExtension($fp).TrimStart('.').ToLowerInvariant()
        $disp = [System.IO.Path]::GetFileNameWithoutExtension($fp)

        if ($null -ne $existing) {
            $manualBase = @{}
            foreach ($srcMap in @($existing['tags'], $staticTags)) {
                if ($srcMap -is [System.Collections.IDictionary]) {
                    foreach ($k in $srcMap.psbase.Keys) {
                        if (-not $manualBase.ContainsKey($k)) { $manualBase[$k] = New-Object System.Collections.ArrayList }
                        foreach ($v in (Ensure-ArrayList $srcMap[$k])) { [void]$manualBase[$k].Add($v) }
                    }
                }
            }
            $mergeRes = Merge-AutoTagsWithSuppression -ExistingTags (Normalize-TagMap $manualBase) -ExistingAutoApplied $existing['autoAppliedTags'] -SuppressedAutoTags $existing['suppressedAutoTags'] -NewAutoTags $freshAuto
            $mergedMeta = @{}
            if ($existing['metadata'] -is [System.Collections.IDictionary]) {
                foreach ($mk in $existing['metadata'].psbase.Keys) { $mergedMeta[$mk] = $existing['metadata'][$mk] }
            }
            if ($extInfo.metadata -is [System.Collections.IDictionary]) {
                foreach ($mk in $extInfo.metadata.psbase.Keys) { $mergedMeta[$mk] = $extInfo.metadata[$mk] }
            }
            $isCustom = ([string]$existing['thumbnailSource'] -eq 'custom')
            $itemObj = @{
                id                   = $existing['id']
                channelId            = $channelId
                displayName          = $existing['displayName']
                filePath             = $fp
                fileExtension        = $ext
                fileSize             = $fi.Length
                fileModifiedAt       = $fi.LastWriteTimeUtc.ToString('o')
                itemType             = 'file'
                thumbnailId          = $(if ($isCustom) { $existing['thumbnailId'] } elseif ($extInfo.thumbId) { $extInfo.thumbId } else { $existing['thumbnailId'] })
                thumbnailSource      = $(if ($isCustom) { 'custom' } else { $extInfo.thumbSource })
                thumbnailNeedsReview = $(if ($isCustom) { $false } else { $extInfo.needsReview })
                status               = 'valid'
                isFlagged            = [bool]$existing['isFlagged']
                tags                 = $mergeRes['mergedTags']
                autoAppliedTags      = $mergeRes['appliedAutoTags']
                suppressedAutoTags   = $existing['suppressedAutoTags']
                metadata             = $mergedMeta
                createdAt            = $existing['createdAt']
                updatedAt            = $now
            }
            [void]$toUpsert.Add($itemObj)
            $updated++
        } else {
            $mergeRes = Merge-AutoTagsWithSuppression -ExistingTags $staticTags -ExistingAutoApplied $null -SuppressedAutoTags $null -NewAutoTags $freshAuto
            $itemObj = @{
                id                   = [Guid]::NewGuid().ToString()
                channelId            = $channelId
                displayName          = $disp
                filePath             = $fp
                fileExtension        = $ext
                fileSize             = $fi.Length
                fileModifiedAt       = $fi.LastWriteTimeUtc.ToString('o')
                itemType             = 'file'
                thumbnailId          = $extInfo.thumbId
                thumbnailSource      = $extInfo.thumbSource
                thumbnailNeedsReview = $extInfo.needsReview
                status               = 'valid'
                isFlagged            = $false
                tags                 = $mergeRes['mergedTags']
                autoAppliedTags      = $mergeRes['appliedAutoTags']
                metadata             = $extInfo.metadata
                createdAt            = $now
                updatedAt            = $now
            }
            [void]$toUpsert.Add($itemObj)
            $existingByPath[$norm] = $itemObj
            $added++
        }
    }

    for ($i = 0; $i -lt $toUpsert.Count; $i += 250) {
        $batch = New-Object System.Collections.ArrayList
        $end = [Math]::Min($i + 250, $toUpsert.Count)
        for ($j = $i; $j -lt $end; $j++) { [void]$batch.Add($toUpsert[$j]) }
        Add-CatalogOp -Ctx $Ctx -Type 'ITEMS_UPSERT' -Payload @{ items = $batch } | Out-Null
    }

    return @{
        added             = $added
        updated           = $updated
        skippedDuplicates = $skipped
        errors            = $errors
        items             = $toUpsert
    }
}

function Invoke-VerifyAllPaths {
    param($Ctx, [string]$ChannelId = '')
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    $updates = New-Object System.Collections.ArrayList
    $checked = 0; $broken = 0; $repaired = 0

    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['itemType'] -ne 'file') { continue }
        if ($ChannelId -and [string]$item['channelId'] -ne $ChannelId) { continue }
        $checked++
        $exists = [System.IO.File]::Exists([string]$item['filePath'])
        $nextStatus = if ($exists) { 'valid' } else { 'broken_path' }
        if (-not $exists) { $broken++ }
        if ([string]$item['status'] -ne $nextStatus) {
            if ([string]$item['status'] -eq 'broken_path' -and $nextStatus -eq 'valid') { $repaired++ }
            [void]$updates.Add(@{ itemId = $item['id']; status = $nextStatus })
        }
    }

    if ($updates.Count -gt 0) {
        Add-CatalogOp -Ctx $Ctx -Type 'STATUS_BULK_UPDATE' -Payload @{ updates = $updates } | Out-Null
    }
    return @{ checked = $checked; brokenCount = $broken; repairedCount = $repaired }
}

function Get-PathReplacePreview {
    param($Ctx, $Params)
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    $find = [string]$Params['find']
    $replace = [string]$Params['replace']
    $rows = New-Object System.Collections.ArrayList
    if ([string]::IsNullOrEmpty($find)) { return ,$rows }

    $ci = if ($Params.ContainsKey('caseInsensitive')) { [bool]$Params['caseInsensitive'] } else { $true }
    $opts = if ($ci) { [System.Text.RegularExpressions.RegexOptions]::IgnoreCase } else { [System.Text.RegularExpressions.RegexOptions]::None }
    $re = New-Object System.Text.RegularExpressions.Regex([regex]::Escape($find), $opts)
    $chFilter = [string]$Params['channelId']
    $onlyBroken = [bool]$Params['onlyBroken']

    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['itemType'] -ne 'file') { continue }
        if ($chFilter -and [string]$item['channelId'] -ne $chFilter) { continue }
        if ($onlyBroken -and [string]$item['status'] -ne 'broken_path') { continue }
        $old = [string]$item['filePath']
        if (-not $re.IsMatch($old)) { continue }
        $newPath = $re.Replace($old, $replace)
        if ($newPath -eq $old) { continue }
        [void]$rows.Add(@{
            itemId             = $item['id']
            channelId          = $item['channelId']
            displayName        = $item['displayName']
            oldPath            = $old
            newPath            = $newPath
            targetExistsOnDisk = [System.IO.File]::Exists($newPath)
        })
    }
    return ,$rows
}

function Get-PathReplacePreviewDetailed {
    param($Ctx, $Params)
    $rows = Get-PathReplacePreview -Ctx $Ctx -Params $Params
    $find = [string]$Params['find']
    $replace = [string]$Params['replace']
    $ruleMatches = New-Object System.Collections.ArrayList
    $sidecarMatches = 0
    if ([string]::IsNullOrEmpty($find)) {
        return @{ rows = $rows; streamRuleMatches = $ruleMatches; sidecarMatchCount = 0 }
    }

    $ci = if ($Params.ContainsKey('caseInsensitive')) { [bool]$Params['caseInsensitive'] } else { $true }
    $opts = if ($ci) { [System.Text.RegularExpressions.RegexOptions]::IgnoreCase } else { [System.Text.RegularExpressions.RegexOptions]::None }
    $re = New-Object System.Text.RegularExpressions.Regex([regex]::Escape($find), $opts)
    $chFilter = [string]$Params['channelId']
    $onlyBroken = [bool]$Params['onlyBroken']

    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['itemType'] -ne 'file') { continue }
        if ($chFilter -and [string]$item['channelId'] -ne $chFilter) { continue }
        if ($onlyBroken -and [string]$item['status'] -ne 'broken_path') { continue }
        if ($item['metadata'] -is [System.Collections.IDictionary]) {
            $sp = [string]$item['metadata']['sidecarPath']
            if ($sp -and $re.IsMatch($sp) -and ($re.Replace($sp, $replace) -ne $sp)) { $sidecarMatches++ }
            $spp = [string]$item['metadata']['sidecarPdfPath']
            if ($spp -and $re.IsMatch($spp) -and ($re.Replace($spp, $replace) -ne $spp)) { $sidecarMatches++ }
        }
    }

    foreach ($rule in $Ctx.State['streamRules'].psbase.Values) {
        $rp = [string]$rule['rootPath']
        if (-not $rp) { continue }
        if ($chFilter -and [string]$rule['channelId'] -ne $chFilter) { continue }
        if ($onlyBroken -and [System.IO.Directory]::Exists($rp)) { continue }
        if (-not $re.IsMatch($rp)) { continue }
        $newRp = $re.Replace($rp, $replace)
        if ($newRp -eq $rp) { continue }
        [void]$ruleMatches.Add(@{
            ruleId             = $rule['id']
            channelId          = $rule['channelId']
            name               = $rule['name']
            oldPath            = $rp
            newPath            = $newRp
            targetExistsOnDisk = [System.IO.Directory]::Exists($newRp)
        })
    }

    return @{
        rows              = $rows
        streamRuleMatches = $ruleMatches
        sidecarMatchCount = $sidecarMatches
    }
}

function Invoke-PathReplaceApply {
    param($Ctx, $Params)
    $det = Get-PathReplacePreviewDetailed -Ctx $Ctx -Params $Params
    $rows = $det['rows']
    $ruleMatches = $det['streamRuleMatches']
    $find = [string]$Params['find']
    $replace = [string]$Params['replace']
    if ([string]::IsNullOrEmpty($find)) {
        return @{ updatedCount = 0; validCount = 0; sidecarsUpdatedCount = 0; streamRulesUpdatedCount = 0 }
    }

    $filterMap = $null
    if ($Params.ContainsKey('itemIds') -and $null -ne $Params['itemIds']) {
        $filterMap = @{}
        foreach ($fid in (Ensure-ArrayList $Params['itemIds'])) { $filterMap[[string]$fid] = $true }
    }

    $ci = if ($Params.ContainsKey('caseInsensitive')) { [bool]$Params['caseInsensitive'] } else { $true }
    $opts = if ($ci) { [System.Text.RegularExpressions.RegexOptions]::IgnoreCase } else { [System.Text.RegularExpressions.RegexOptions]::None }
    $re = New-Object System.Text.RegularExpressions.Regex([regex]::Escape($find), $opts)
    $chFilter = [string]$Params['channelId']
    $onlyBroken = [bool]$Params['onlyBroken']

    $updatesById = @{}
    $validCount = 0
    $selectedCount = 0
    foreach ($r in $rows) {
        $iid = [string]$r['itemId']
        if ($null -ne $filterMap -and -not $filterMap.ContainsKey($iid)) { continue }
        $selectedCount++
        if ($r['targetExistsOnDisk']) { $validCount++ }
        $updatesById[$iid] = @{
            itemId  = $iid
            newPath = [string]$r['newPath']
            status  = $(if ($r['targetExistsOnDisk']) { 'valid' } else { 'broken_path' })
        }
    }

    $sidecarsUpdated = 0
    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['itemType'] -ne 'file') { continue }
        $iid = [string]$item['id']
        if ($chFilter -and [string]$item['channelId'] -ne $chFilter) { continue }
        if ($null -ne $filterMap -and -not $filterMap.ContainsKey($iid)) { continue }
        if ($onlyBroken -and [string]$item['status'] -ne 'broken_path' -and -not $updatesById.ContainsKey($iid)) { continue }
        if (-not ($item['metadata'] -is [System.Collections.IDictionary])) { continue }

        $newSp = $null
        $newSpp = $null
        $sp = [string]$item['metadata']['sidecarPath']
        if ($sp -and $re.IsMatch($sp)) {
            $repSp = $re.Replace($sp, $replace)
            if ($repSp -ne $sp) { $newSp = $repSp; $sidecarsUpdated++ }
        }
        $spp = [string]$item['metadata']['sidecarPdfPath']
        if ($spp -and $re.IsMatch($spp)) {
            $repSpp = $re.Replace($spp, $replace)
            if ($repSpp -ne $spp) { $newSpp = $repSpp; $sidecarsUpdated++ }
        }
        if ($null -ne $newSp -or $null -ne $newSpp) {
            if (-not $updatesById.ContainsKey($iid)) { $updatesById[$iid] = @{ itemId = $iid } }
            if ($null -ne $newSp) { $updatesById[$iid]['sidecarPath'] = $newSp }
            if ($null -ne $newSpp) { $updatesById[$iid]['sidecarPdfPath'] = $newSpp }
        }
    }

    $updates = New-Object System.Collections.ArrayList
    foreach ($u in $updatesById.psbase.Values) { [void]$updates.Add($u) }

    $streamRuleUpdates = New-Object System.Collections.ArrayList
    if ($null -eq $filterMap) {
        foreach ($rm in $ruleMatches) {
            [void]$streamRuleUpdates.Add(@{
                ruleId   = [string]$rm['ruleId']
                rootPath = [string]$rm['newPath']
            })
        }
    }

    if ($updates.Count -gt 0 -or $streamRuleUpdates.Count -gt 0) {
        $opPayload = @{ updates = $updates }
        if ($streamRuleUpdates.Count -gt 0) { $opPayload['streamRuleUpdates'] = $streamRuleUpdates }
        Add-CatalogOp -Ctx $Ctx -Type 'PATHS_BULK_REPLACE' -Payload $opPayload | Out-Null
    }
    return @{
        updatedCount            = $selectedCount
        validCount              = $validCount
        sidecarsUpdatedCount    = $sidecarsUpdated
        streamRulesUpdatedCount = $streamRuleUpdates.Count
    }
}

function Invoke-ConvertCatalogToPortable {
    param($Ctx, $Params)
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) {
        throw 'No shared catalog is currently connected.'
    }

    $catPath = [string]$Ctx.CatalogPath
    $dryRun = if ($Params.ContainsKey('dryRun')) { [bool]$Params['dryRun'] } else { $false }
    $allowSib = if ($Params.ContainsKey('allowSiblingFolders')) { [bool]$Params['allowSiblingFolders'] } else { $false }
    $convertUnc = if ($Params.ContainsKey('convertMappedToUnc')) { [bool]$Params['convertMappedToUnc'] } else { $true }
    $compactAfter = if ($Params.ContainsKey('compactAfter')) { [bool]$Params['compactAfter'] } else { $true }

    $itemUpdates = New-Object System.Collections.ArrayList
    $ruleUpdates = New-Object System.Collections.ArrayList
    $samples = New-Object System.Collections.ArrayList

    $convertedItems = 0
    $convertedSidecars = 0
    $convertedRules = 0
    $uncConverted = 0
    $alreadyPortable = 0
    $externalAbsolute = 0

    foreach ($item in $Ctx.RawState['items'].psbase.Values) {
        if ([string]$item['itemType'] -ne 'file') { continue }
        $u = @{ itemId = [string]$item['id'] }
        $changed = $false
        $rawFp = [string]$item['filePath']

        if (Test-IsPortableToken $rawFp) {
            $alreadyPortable++
        } else {
            $afterUnc = if ($convertUnc) { Resolve-MappedDriveToUnc $rawFp } else { $rawFp }
            if ($afterUnc -ne $rawFp) { $uncConverted++ }
            $nextFp = ConvertTo-PortablePath -AbsPath $afterUnc -CatalogPath $catPath -AllowSibling $allowSib
            if ($nextFp -ne $rawFp) {
                $u['newPath'] = $nextFp
                $liveFp = Resolve-PortablePath -StoredPath $nextFp -CatalogPath $catPath
                if ([System.IO.File]::Exists($liveFp)) { $u['status'] = 'valid' }
                $changed = $true
                if (Test-IsPortableToken $nextFp) { $convertedItems++ } else { $externalAbsolute++ }
                if ($samples.Count -lt 15) {
                    [void]$samples.Add(@{ kind = 'item'; name = [string]$item['displayName']; from = $rawFp; to = $nextFp })
                }
            } else {
                $externalAbsolute++
            }
        }

        if ($item['metadata'] -is [System.Collections.IDictionary]) {
            $rawSp = [string]$item['metadata']['sidecarPath']
            if ($rawSp -and -not (Test-IsPortableToken $rawSp)) {
                $afterUncSp = if ($convertUnc) { Resolve-MappedDriveToUnc $rawSp } else { $rawSp }
                if ($afterUncSp -ne $rawSp) { $uncConverted++ }
                $nextSp = ConvertTo-PortablePath -AbsPath $afterUncSp -CatalogPath $catPath -AllowSibling $allowSib
                if ($nextSp -ne $rawSp) {
                    $u['sidecarPath'] = $nextSp
                    $changed = $true
                    $convertedSidecars++
                    if ($samples.Count -lt 15) {
                        [void]$samples.Add(@{ kind = 'sidecar'; name = ("$($item['displayName']) (sidecar)"); from = $rawSp; to = $nextSp })
                    }
                }
            }
            $rawSpp = [string]$item['metadata']['sidecarPdfPath']
            if ($rawSpp -and -not (Test-IsPortableToken $rawSpp)) {
                $afterUncSpp = if ($convertUnc) { Resolve-MappedDriveToUnc $rawSpp } else { $rawSpp }
                if ($afterUncSpp -ne $rawSpp) { $uncConverted++ }
                $nextSpp = ConvertTo-PortablePath -AbsPath $afterUncSpp -CatalogPath $catPath -AllowSibling $allowSib
                if ($nextSpp -ne $rawSpp) {
                    $u['sidecarPdfPath'] = $nextSpp
                    $changed = $true
                    $convertedSidecars++
                    if ($samples.Count -lt 15) {
                        [void]$samples.Add(@{ kind = 'sidecar'; name = ("$($item['displayName']) (PDF sidecar)"); from = $rawSpp; to = $nextSpp })
                    }
                }
            }
        }

        if ($changed) { [void]$itemUpdates.Add($u) }
    }

    foreach ($rule in $Ctx.RawState['streamRules'].psbase.Values) {
        $rawRp = [string]$rule['rootPath']
        if (-not $rawRp -or (Test-IsPortableToken $rawRp)) { continue }
        $afterUncRp = if ($convertUnc) { Resolve-MappedDriveToUnc $rawRp } else { $rawRp }
        if ($afterUncRp -ne $rawRp) { $uncConverted++ }
        $nextRp = ConvertTo-PortablePath -AbsPath $afterUncRp -CatalogPath $catPath -AllowSibling $allowSib
        if ($nextRp -ne $rawRp) {
            [void]$ruleUpdates.Add(@{ ruleId = [string]$rule['id']; rootPath = $nextRp })
            $convertedRules++
            if ($samples.Count -lt 15) {
                [void]$samples.Add(@{ kind = 'streamRule'; name = $(if ($rule['name']) { [string]$rule['name'] } else { [string]$rule['id'] }); from = $rawRp; to = $nextRp })
            }
        }
    }

    $compacted = $false
    if (-not $dryRun -and ($itemUpdates.Count -gt 0 -or $ruleUpdates.Count -gt 0)) {
        $opPayload = @{ updates = $itemUpdates }
        if ($ruleUpdates.Count -gt 0) { $opPayload['streamRuleUpdates'] = $ruleUpdates }
        Add-CatalogOp -Ctx $Ctx -Type 'PATHS_BULK_REPLACE' -Payload $opPayload | Out-Null
        if ($compactAfter) {
            $cRes = Invoke-CompactCatalog -Ctx $Ctx -Force $true
            $compacted = [bool]$cRes['compacted']
        }
    }

    return @{
        dryRun               = $dryRun
        convertedItems       = $convertedItems
        convertedSidecars    = $convertedSidecars
        convertedStreamRules = $convertedRules
        uncConverted         = $uncConverted
        alreadyPortable      = $alreadyPortable
        externalAbsolute     = $externalAbsolute
        compacted            = $compacted
        sampleChanges        = $samples
    }
}

function Invoke-SyncStreamRule {
    param($Ctx, [string]$RuleId)
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    if (-not $Ctx.State['streamRules'].ContainsKey($RuleId)) { throw "Stream rule not found: $RuleId" }
    $rule = $Ctx.State['streamRules'][$RuleId]
    $rootPath = [string]$rule['rootPath']
    if (-not [System.IO.Directory]::Exists($rootPath)) { throw "Stream root folder missing: $rootPath" }

    $scanRes = Invoke-IndexPathsIntoChannel -Ctx $Ctx -Options @{
        channelId      = $rule['channelId']
        paths          = @($rootPath)
        includeGlobs   = $rule['includeGlobs']
        excludeGlobs   = $rule['excludeGlobs']
        folderTagMode  = $rule['folderTagMode']
        depthKeyMap    = $rule['depthKeyMap']
        staticTags     = $rule['staticTags']
        skipDuplicates = $true
    }

    $rootNorm = Normalize-ComparePath ([System.IO.Path]::GetFullPath($rootPath))
    $brokenUpdates = New-Object System.Collections.ArrayList
    $brokenCount = 0
    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['channelId'] -ne [string]$rule['channelId'] -or [string]$item['itemType'] -ne 'file') { continue }
        $itemNorm = Normalize-ComparePath ([string]$item['filePath'])
        if (-not $itemNorm.StartsWith($rootNorm)) { continue }
        $exists = [System.IO.File]::Exists([string]$item['filePath'])
        if (-not $exists -and [string]$item['status'] -ne 'broken_path') {
            $brokenCount++
            [void]$brokenUpdates.Add(@{ itemId = $item['id']; status = 'broken_path' })
        } elseif ($exists -and [string]$item['status'] -eq 'broken_path') {
            [void]$brokenUpdates.Add(@{ itemId = $item['id']; status = 'valid' })
        }
    }
    if ($brokenUpdates.Count -gt 0) {
        Add-CatalogOp -Ctx $Ctx -Type 'STATUS_BULK_UPDATE' -Payload @{ updates = $brokenUpdates } | Out-Null
    }

    $summary = @{ added = $scanRes.added; updated = $scanRes.updated; broken = $brokenCount }
    $rule['lastSyncedAt'] = [DateTime]::UtcNow.ToString('o')
    $rule['lastResult'] = $summary
    Add-CatalogOp -Ctx $Ctx -Type 'STREAM_RULE_UPSERT' -Payload @{ rule = $rule } | Out-Null
    return $summary
}

function Get-UrlMetadataInfo {
    param($Ctx, [string]$RawUrl)
    $norm = if ($RawUrl.Trim() -match '^https?://') { $RawUrl.Trim() } else { "https://$($RawUrl.Trim())" }
    $title = $norm
    $faviconUrl = $null
    $thumbId = $null
    try {
        $uri = New-Object System.Uri($norm)
        $title = $uri.Host
        $faviconUrl = "$($uri.Scheme)://$($uri.Authority)/favicon.ico"
        try { [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12 } catch {}
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add('User-Agent', 'UCLAssets/1.0')
        $html = $wc.DownloadString($uri)
        if ($html -match '(?is)<title[^>]*>(.*?)</title>') {
            $t = [System.Net.WebUtility]::HtmlDecode(([regex]::Replace($matches[1], '\s+', ' ')).Trim())
            if ($t) { $title = $t }
        }
        if ($html -match '(?i)<link[^>]+rel=["''][^"'']*icon[^"'']*["''][^>]+href=["'']([^"'']+)["'']') {
            $faviconUrl = (New-Object System.Uri($uri, $matches[1])).AbsoluteUri
        }
        if (-not $Ctx.ReadOnly -and $faviconUrl) {
            try {
                $ib = $wc.DownloadData($faviconUrl)
                if ($ib.Length -gt 0 -and $ib.Length -lt 2097152) {
                    $rast = ConvertTo-ThumbJpegBytes $ib
                    $thumbId = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
                }
            } catch {}
        }
        $wc.Dispose()
    } catch {}
    return @{ url = $norm; title = $title; faviconUrl = $faviconUrl; thumbnailId = $thumbId }
}
