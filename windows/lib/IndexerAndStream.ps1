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
                    if ($isCatalogRoot -and ($fn -ieq 'catalog.meta.json' -or $fn -ieq 'snapshot.json' -or $fn -ieq 'manifest.json' -or $fn -ieq 'aec-taxonomy.json')) { continue }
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
                    if ($isCatalogRoot -and ($dnLow -eq 'ops' -or $dnLow -eq 'thumbs' -or $dnLow -eq 'locks' -or $dnLow -eq 'channels' -or $dnLow -eq 'search-text')) { continue }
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
    param($Ctx, $Options, [scriptblock]$OnHeartbeat = $null)
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    $channelId = [string]$Options['channelId']
    if (-not $Ctx.State['channels'].ContainsKey($channelId)) { throw "Channel not found: $channelId" }
    Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $channelId

    $channelObj = $Ctx.State['channels'][$channelId]
    $chProfile = if ($channelObj['autoTagProfile']) { [string]$channelObj['autoTagProfile'] } else { 'general' }
    $taxRes = Get-AecTaxonomy -Ctx $Ctx
    $activeTax = $taxRes['taxonomy']
    $compiledTax = $taxRes['compiled']

    $mode = if ($Options['folderTagMode']) { [string]$Options['folderTagMode'] } else { 'folder_key' }
    $depthMap = Ensure-ArrayList $Options['depthKeyMap']
    $skipDups = if ($Options.ContainsKey('skipDuplicates')) { [bool]$Options['skipDuplicates'] } else { $true }
    $updateExisting = [bool]$Options['updateExisting']
    $deferCompact = if ($Options.ContainsKey('deferCompact')) { [bool]$Options['deferCompact'] } else { $false }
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

    # Filter duplicates upfront before dispatching to multi-core worker pool
    $workItems = New-Object System.Collections.ArrayList
    $workMetaByIdx = @{}
    $skipped = 0
    $seenInBatch = @{}

    for ($ci = 0; $ci -lt $candidates.Count; $ci++) {
        $cand = $candidates[$ci]
        $fp = [string]$cand['filePath']
        $norm = Normalize-ComparePath $fp
        $existing = $existingByPath[$norm]
        if (($null -ne $existing -and $skipDups -and -not $updateExisting) -or $seenInBatch.ContainsKey($norm)) {
            $skipped++
            continue
        }
        $seenInBatch[$norm] = $true
        $ext = [System.IO.Path]::GetExtension($fp).TrimStart('.').ToLowerInvariant()
        $disp = [System.IO.Path]::GetFileNameWithoutExtension($fp)
        $exMeta = if ($null -ne $existing) { $existing['metadata'] } else { $null }
        $segs = @($cand['relSegments'])

        [void]$workItems.Add(@{
            index         = $ci
            filePath      = $fp
            relSegments   = $segs
            existingMeta  = $exMeta
            displayName   = $disp
            fileExtension = $ext
        })
        $workMetaByIdx[$ci] = @{
            fp       = $fp
            norm     = $norm
            segs     = $segs
            ext      = $ext
            disp     = $disp
            existing = $existing
        }
    }

    $swTotal = [System.Diagnostics.Stopwatch]::StartNew()
    $swExtract = [System.Diagnostics.Stopwatch]::StartNew()
    $extractedMap = Invoke-ParallelAssetExtraction -Ctx $Ctx -WorkItems $workItems -Profile $chProfile -Taxonomy $activeTax -CompiledTaxonomy $compiledTax -SkipThumbnail $false -RunOcr $false -FastRetag $false -OnHeartbeat $OnHeartbeat
    $swExtract.Stop()

    $swMerge = [System.Diagnostics.Stopwatch]::StartNew()
    $toUpsert = New-Object System.Collections.ArrayList
    $added = 0; $updated = 0
    $now = [DateTime]::UtcNow.ToString('o')

    foreach ($w in $workItems) {
        $idx = [int]$w['index']
        $wm = $workMetaByIdx[$idx]
        $res = $extractedMap[$idx]
        if ($null -eq $res -or -not [bool]$res['ok']) {
            $errMsg = if ($null -ne $res -and $res['error']) { [string]$res['error'] } else { "Failed to index $($wm['fp'])" }
            [void]$errors.Add($errMsg)
            continue
        }

        $fp = [string]$wm['fp']
        $norm = [string]$wm['norm']
        $segs = @($wm['segs'])
        $ext = [string]$wm['ext']
        $disp = [string]$wm['disp']
        $existing = $wm['existing']

        $folderTags = @{}
        $subSegs = if ($segs.Count -gt 1) { $segs[1..($segs.Count - 1)] } else { $segs }
        if ($mode -eq 'folder_key' -and $subSegs.Count -gt 0) {
            $folderTags['Folder'] = $subSegs
        } elseif ($mode -eq 'depth_map' -and $subSegs.Count -gt 0) {
            for ($dIdx = 0; $dIdx -lt $subSegs.Count; $dIdx++) {
                $k = if ($dIdx -lt $depthMap.Count -and -not [string]::IsNullOrWhiteSpace([string]$depthMap[$dIdx])) { ([string]$depthMap[$dIdx]).Trim() } else { 'Folder' }
                if (-not $folderTags.ContainsKey($k)) { $folderTags[$k] = New-Object System.Collections.ArrayList }
                [void]$folderTags[$k].Add($subSegs[$dIdx])
            }
        }

        $freshAuto = @{}
        foreach ($srcMap in @($folderTags, $res['autoTags'])) {
            if ($srcMap -is [System.Collections.IDictionary]) {
                foreach ($k in $srcMap.psbase.Keys) {
                    if (-not $freshAuto.ContainsKey($k)) { $freshAuto[$k] = New-Object System.Collections.ArrayList }
                    foreach ($v in (Ensure-ArrayList $srcMap[$k])) { [void]$freshAuto[$k].Add($v) }
                }
            }
        }
        $freshAuto = Normalize-TagMap $freshAuto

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
            if ($res['metadata'] -is [System.Collections.IDictionary]) {
                foreach ($mk in $res['metadata'].psbase.Keys) { $mergedMeta[$mk] = $res['metadata'][$mk] }
            }
            $isCustom = ([string]$existing['thumbnailSource'] -eq 'custom')
            $itemObj = @{
                id                   = $existing['id']
                channelId            = $channelId
                displayName          = $existing['displayName']
                filePath             = $fp
                fileExtension        = $ext
                fileSize             = [long]$res['fileSize']
                fileModifiedAt       = [string]$res['fileModifiedAt']
                itemType             = 'file'
                thumbnailId          = $(if ($isCustom) { $existing['thumbnailId'] } elseif ($res['thumbId']) { $res['thumbId'] } else { $existing['thumbnailId'] })
                thumbnailSource      = $(if ($isCustom) { 'custom' } else { $res['thumbSource'] })
                thumbnailNeedsReview = $(if ($isCustom) { $false } else { [bool]$res['needsReview'] })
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
                fileSize             = [long]$res['fileSize']
                fileModifiedAt       = [string]$res['fileModifiedAt']
                itemType             = 'file'
                thumbnailId          = $res['thumbId']
                thumbnailSource      = $res['thumbSource']
                thumbnailNeedsReview = [bool]$res['needsReview']
                status               = 'valid'
                isFlagged            = $false
                tags                 = $mergeRes['mergedTags']
                autoAppliedTags      = $mergeRes['appliedAutoTags']
                metadata             = $res['metadata']
                createdAt            = $now
                updatedAt            = $now
            }
            [void]$toUpsert.Add($itemObj)
            $existingByPath[$norm] = $itemObj
            $added++
        }
    }
    $swMerge.Stop()

    $swCommit = [System.Diagnostics.Stopwatch]::StartNew()
    for ($i = 0; $i -lt $toUpsert.Count; $i += 250) {
        $batch = New-Object System.Collections.ArrayList
        $end = [Math]::Min($i + 250, $toUpsert.Count)
        for ($j = $i; $j -lt $end; $j++) { [void]$batch.Add($toUpsert[$j]) }
        Add-CatalogOp -Ctx $Ctx -Type 'ITEMS_UPSERT' -Payload @{ items = $batch } -SkipAutoCompact $deferCompact | Out-Null
    }
    $swCommit.Stop()
    $swTotal.Stop()

    if ($workItems.Count -ge 10) {
        try {
            $totMs = [Math]::Max(1, $swTotal.ElapsedMilliseconds)
            $rateStr = ([Math]::Round(($workItems.Count * 1000.0) / $totMs, 1)).ToString([System.Globalization.CultureInfo]::InvariantCulture)
            $wCount = if ($Ctx.ContainsKey('WorkerPoolSize') -and $Ctx['WorkerPoolSize']) { [int]$Ctx['WorkerPoolSize'] } else { Get-IndexingWorkerCount }
            if (Get-Command Write-StartupLog -ErrorAction SilentlyContinue) {
                Write-StartupLog "[PERF] IndexBatch files=$($workItems.Count) workers=$wCount totalMs=$totMs extractMs=$($swExtract.ElapsedMilliseconds) mergeMs=$($swMerge.ElapsedMilliseconds) commitMs=$($swCommit.ElapsedMilliseconds) rate=$rateStr/s"
            }
        } catch {}
    }

    return @{
        added             = $added
        updated           = $updated
        skippedDuplicates = $skipped
        errors            = $errors
        items             = $toUpsert
    }
}

function Invoke-RetagChannelItems {
    param(
        $Ctx,
        [string]$ChannelId,
        $Params,
        [scriptblock]$OnHeartbeat = $null
    )
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    if (-not $Ctx.State['channels'].ContainsKey($ChannelId)) {
        throw "Channel not found: $ChannelId"
    }
    Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $ChannelId
    Ensure-SearchTextLoaded -Ctx $Ctx -ChannelId $ChannelId

    $chObj = $Ctx.State['channels'][$ChannelId]
    $chProfile = if ($chObj['autoTagProfile']) { [string]$chObj['autoTagProfile'] } else { 'general' }
    $taxRes = Get-AecTaxonomy -Ctx $Ctx
    $activeTax = $taxRes['taxonomy']
    $compiledTax = $taxRes['compiled']

    $runOcr = if ($Params.ContainsKey('runOcr')) { [bool]$Params['runOcr'] } else { $false }
    $forceReparse = if ($Params.ContainsKey('forceReparse')) { [bool]$Params['forceReparse'] } else { $false }
    $deferCompact = if ($Params.ContainsKey('deferCompact')) { [bool]$Params['deferCompact'] } else { $false }
    $itemIdFilter = $null
    if ($Params.ContainsKey('itemIds') -and $null -ne $Params['itemIds']) {
        $itemIdFilter = @{}
        foreach ($fid in (Ensure-ArrayList $Params['itemIds'])) { $itemIdFilter[[string]$fid] = $true }
    }

    $managedKeys = @(
        'material / finish', 'system', 'condition', 'manufacturer', 'revit category', 'host / placement', 'attributes',
        'file type', 'revit version', 'revit family', 'revit type', 'classification', 'sheet number',
        'autocad version', 'sketchup version', 'rhino version', 'pattern type', 'pattern units', 'multi-pattern', 'format'
    )

    $workItems = New-Object System.Collections.ArrayList
    $itemsByIdx = @{}
    $wIdx = 0
    foreach ($item in $Ctx.State['items'].psbase.Values) {
        if ([string]$item['channelId'] -ne $ChannelId -or [string]$item['itemType'] -ne 'file') { continue }
        $iid = [string]$item['id']
        if ($null -ne $itemIdFilter -and -not $itemIdFilter.ContainsKey($iid)) { continue }

        $fp = [string]$item['filePath']
        $dirName = ''
        try { $dirName = [System.IO.Path]::GetFileName([System.IO.Path]::GetDirectoryName($fp)) } catch {}
        $folderSegs = @()
        if ($item['tags'] -is [System.Collections.IDictionary] -and $item['tags'].ContainsKey('Folder')) {
            $folderSegs = @(Ensure-ArrayList $item['tags']['Folder'])
        } elseif ($dirName) {
            $folderSegs = @($dirName)
        }

        $exMetaWithText = $item['metadata']
        if ($Ctx.SearchTexts.ContainsKey($iid)) {
            $exMetaWithText = Copy-ShallowDict $item['metadata']
            $exMetaWithText['extractedText'] = [string]$Ctx.SearchTexts[$iid]['text']
        }

        [void]$workItems.Add(@{
            index         = $wIdx
            filePath      = $fp
            relSegments   = $folderSegs
            existingMeta  = $exMetaWithText
            displayName   = [string]$item['displayName']
            fileExtension = [string]$item['fileExtension']
        })
        $itemsByIdx[$wIdx] = $item
        $wIdx++
    }

    # Multi-core extraction with SkipThumbnail=$true and FastRetag=!forceReparse
    $extractedMap = Invoke-ParallelAssetExtraction -Ctx $Ctx -WorkItems $workItems -Profile $chProfile -Taxonomy $activeTax -CompiledTaxonomy $compiledTax -SkipThumbnail $true -RunOcr $runOcr -FastRetag (-not $forceReparse) -OnHeartbeat $OnHeartbeat

    $now = [DateTime]::UtcNow.ToString('o')
    $toUpsert = New-Object System.Collections.ArrayList
    $tagsAdded = 0
    $needsClsCount = 0
    $ocrScanned = 0

    for ($kIdx = 0; $kIdx -lt $wIdx; $kIdx++) {
        $item = $itemsByIdx[$kIdx]
        $res = $extractedMap[$kIdx]
        if ($null -eq $res -or -not [bool]$res['ok']) { continue }

        $freshMeta = @{}
        if ($item['metadata'] -is [System.Collections.IDictionary]) {
            foreach ($mk in $item['metadata'].psbase.Keys) { $freshMeta[$mk] = $item['metadata'][$mk] }
        }
        $prevSrc = [string]$freshMeta['extractedTextSource']
        if ($res['metadata'] -is [System.Collections.IDictionary]) {
            foreach ($mk in $res['metadata'].psbase.Keys) { $freshMeta[$mk] = $res['metadata'][$mk] }
        }
        if ($runOcr -and [string]$freshMeta['extractedTextSource'] -eq 'windows_ocr' -and $prevSrc -ne 'windows_ocr') {
            $ocrScanned++
        }
        if ([bool]$freshMeta['needsClassification']) { $needsClsCount++ }

        $freshAuto = $res['autoTags']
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
        Add-CatalogOp -Ctx $Ctx -Type 'ITEMS_UPSERT' -Payload @{ items = $batch } -SkipAutoCompact $deferCompact | Out-Null
    }

    return @{
        ok                       = $true
        itemsUpdated             = $toUpsert.Count
        tagsAdded                = $tagsAdded
        needsClassificationCount = $needsClsCount
        ocrScanned               = $ocrScanned
    }
}

function Invoke-VerifyAllPaths {
    param($Ctx, [string]$ChannelId = '')
    Sync-CatalogStore -Ctx $Ctx | Out-Null
    if ($ChannelId) { Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $ChannelId } else { Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $false }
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
    $chFilter = [string]$Params['channelId']
    if ($chFilter) { Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $chFilter } else { Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $false }
    $find = [string]$Params['find']
    $replace = [string]$Params['replace']
    $rows = New-Object System.Collections.ArrayList
    if ([string]::IsNullOrEmpty($find)) { return ,$rows }

    $ci = if ($Params.ContainsKey('caseInsensitive')) { [bool]$Params['caseInsensitive'] } else { $true }
    $opts = if ($ci) { [System.Text.RegularExpressions.RegexOptions]::IgnoreCase } else { [System.Text.RegularExpressions.RegexOptions]::None }
    $re = New-Object System.Text.RegularExpressions.Regex([regex]::Escape($find), $opts)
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
    Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $false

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
    Ensure-ChannelLoaded -Ctx $Ctx -ChannelId ([string]$rule['channelId'])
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
