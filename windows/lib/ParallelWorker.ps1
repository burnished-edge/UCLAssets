#requires -Version 5.1
# Pure PowerShell 5.1 Multi-Core RunspacePool + Work-Stealing ConcurrentQueue Engine
# Accelerates bulk indexing & channel re-tagging across physical CPU cores (zero .exe, zero inline C# compilation).

function Get-IndexingWorkerCount {
    $cores = [Environment]::ProcessorCount
    if ($cores -lt 2) { return 1 }
    $target = $cores - 2
    if ($target -lt 2) { $target = 2 }
    if ($target -gt 8) { $target = 8 }
    return $target
}

function Get-OrCreateWorkerPool {
    param($Ctx, [string]$ScriptDir)
    if ($Ctx.ContainsKey('WorkerPool') -and $null -ne $Ctx['WorkerPool']) {
        $existingPool = $Ctx['WorkerPool']
        if ($existingPool.RunspacePoolStateInfo.State -eq [System.Management.Automation.Runspaces.RunspacePoolState]::Opened) {
            return $existingPool
        }
    }
    $maxWorkers = Get-IndexingWorkerCount
    $iss = [System.Management.Automation.Runspaces.InitialSessionState]::CreateDefault()
    $pool = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspacePool(1, $maxWorkers, $iss, $Host)
    $pool.ApartmentState = [System.Threading.ApartmentState]::MTA
    $pool.ThreadOptions = [System.Management.Automation.Runspaces.PSThreadOptions]::ReuseThread
    $pool.Open()
    $Ctx['WorkerPool'] = $pool
    $Ctx['WorkerPoolSize'] = $maxWorkers
    if ($ScriptDir) { $Ctx['ScriptDir'] = $ScriptDir }
    return $pool
}

function Get-OrCreateSharedParserCaches {
    param($Ctx, [bool]$ResetDirCaches = $false)
    $nowTicks = [DateTime]::UtcNow.Ticks
    $ttlTicks = [TimeSpan]::FromSeconds(90).Ticks

    $existing = $null
    if ($Ctx -is [System.Collections.IDictionary] -and $Ctx.ContainsKey('SharedParserCaches')) {
        $existing = $Ctx['SharedParserCaches']
    }

    if ($null -eq $existing) {
        $existing = @{
            dirFiles     = (New-Object 'System.Collections.Concurrent.ConcurrentDictionary[string, object]')
            ancestorDbs  = (New-Object 'System.Collections.Concurrent.ConcurrentDictionary[string, object]')
            metadataDbs  = (New-Object 'System.Collections.Concurrent.ConcurrentDictionary[string, object]')
            createdTicks = $nowTicks
        }
        if ($Ctx -is [System.Collections.IDictionary]) {
            $Ctx['SharedParserCaches'] = $existing
        }
        return $existing
    }

    if ($ResetDirCaches -or (($nowTicks - [long]$existing['createdTicks']) -gt $ttlTicks)) {
        $existing['dirFiles'].Clear()
        $existing['ancestorDbs'].Clear()
        $existing['createdTicks'] = $nowTicks
    }
    return $existing
}

function Close-WorkerPool {
    param($Ctx)
    if ($null -eq $Ctx -or -not ($Ctx -is [System.Collections.IDictionary])) { return }
    if ($Ctx.ContainsKey('WorkerPool') -and $null -ne $Ctx['WorkerPool']) {
        try { $Ctx['WorkerPool'].Close() } catch {}
        try { $Ctx['WorkerPool'].Dispose() } catch {}
        $Ctx['WorkerPool'] = $null
    }
}

$script:ParallelAssetWorkerBlock = {
    param(
        [string]$_W_LibDir,
        [System.Collections.Concurrent.ConcurrentQueue[object]]$_W_Queue,
        [System.Collections.Concurrent.ConcurrentBag[object]]$_W_OutBag,
        $_W_WorkerCtx,
        [string]$_W_Profile,
        [string]$_W_TaxJson,
        [string]$_W_TaxKey,
        [bool]$_W_SkipThumb,
        [bool]$_W_RunOcr,
        [bool]$_W_FastRetag,
        $_W_SharedCaches
    )
    $ErrorActionPreference = 'Stop'

    # Runs with useLocalScope=$false so loaded libraries, functions, and compiled taxonomy
    # truly persist in each pooled runspace across all scan batches.
    if (-not $global:UCL_WorkerLibsLoaded) {
        . ([System.IO.Path]::Combine($_W_LibDir, 'PathPortability.ps1'))
        . ([System.IO.Path]::Combine($_W_LibDir, 'CatalogStore.ps1'))
        . ([System.IO.Path]::Combine($_W_LibDir, 'AecTaxonomy.ps1'))
        . ([System.IO.Path]::Combine($_W_LibDir, 'AecParsers.ps1'))
        . ([System.IO.Path]::Combine($_W_LibDir, 'PatAndFormats.ps1'))

        function global:Invoke-UCLWorkerBatch {
            param(
                [System.Collections.Concurrent.ConcurrentQueue[object]]$Queue,
                [System.Collections.Concurrent.ConcurrentBag[object]]$OutBag,
                $WorkerCtx,
                [string]$Profile,
                $WorkerTax,
                $WorkerCompiledTax,
                [bool]$SkipThumbnail,
                [bool]$RunOcr,
                [bool]$FastRetag
            )
            $task = $null
            while ($Queue.TryDequeue([ref]$task)) {
                $idx = [int]$task['index']
                $fp = [string]$task['filePath']
                $segs = @($task['relSegments'])
                $exMeta = $task['existingMeta']
                $dispName = [string]$task['displayName']
                $ext = [string]$task['fileExtension']

                try {
                    if (-not [System.IO.File]::Exists($fp)) {
                        if ($FastRetag) {
                            $mClone = @{}
                            if ($exMeta -is [System.Collections.IDictionary]) {
                                foreach ($mk in $exMeta.psbase.Keys) { $mClone[$mk] = $exMeta[$mk] }
                            }
                            $taxOut = Invoke-TaxonomyAutoTagging -FilePath $fp -DisplayName $dispName -FileExtension $ext -FolderSegments $segs -Metadata $mClone -Profile $Profile -Taxonomy $WorkerTax -CompiledTaxonomy $WorkerCompiledTax
                            $mClone['needsClassification'] = [bool]$taxOut['needsClassification']
                            $OutBag.Add(@{
                                index      = $idx
                                ok         = $true
                                fileExists = $false
                                metadata   = $mClone
                                autoTags   = $taxOut['taxonomyTags']
                            })
                        } else {
                            $OutBag.Add(@{ index = $idx; ok = $false; error = "File not found: $fp" })
                        }
                        continue
                    }

                    $fi = New-Object System.IO.FileInfo($fp)
                    $baseSigPrefix = "$($fi.Length):$($fi.LastWriteTimeUtc.ToString('o'))"

                    # Fast re-tag path: if file + sidecar DB + type catalog are unchanged and OCR isn't needed,
                    # skip re-parsing huge .rvt/.rfa binaries and re-run pure in-memory compiled taxonomy!
                    $didFastRetag = $false
                    if ($FastRetag -and ($exMeta -is [System.Collections.IDictionary])) {
                        $prevSig = [string]$exMeta['extractedTextSignature']
                        if ($prevSig -and $prevSig.StartsWith($baseSigPrefix, [System.StringComparison]::Ordinal)) {
                            $needsOcrWork = ($RunOcr -and -not $exMeta['extractedText'])
                            if (-not $needsOcrWork) {
                                $dynNow = Parse-DynamoSidecarJson $fp
                                $curSig = $baseSigPrefix
                                if ($ext -eq 'rfa') {
                                    $txtHit = Find-FileInDirCache -DirPath ([System.IO.Path]::GetDirectoryName($fp)) -FileNameLower "$($dispName.ToLowerInvariant()).txt"
                                    if ($txtHit) {
                                        try {
                                            $tcFi = New-Object System.IO.FileInfo($txtHit)
                                            $curSig = "$curSig|tc:$($tcFi.LastWriteTimeUtc.Ticks)"
                                        } catch {}
                                    }
                                }
                                if ($null -ne $dynNow) {
                                    $curSig = "$curSig|dyn:$($dynNow['mtimeTicks'])"
                                }
                                if ($curSig -eq $prevSig) {
                                    $mClone = @{}
                                    foreach ($mk in $exMeta.psbase.Keys) { $mClone[$mk] = $exMeta[$mk] }
                                    $extraMats = New-Object System.Collections.ArrayList
                                    if ($null -ne $dynNow -and $dynNow['materials']) {
                                        foreach ($dm in $dynNow['materials']) { [void]$extraMats.Add($dm) }
                                    }
                                    $autoTags = @{}
                                    if ($ext) { $autoTags['File Type'] = @($ext.ToUpperInvariant()) }
                                    if ($mClone['revitVersion']) { $autoTags['Revit Version'] = @([string]$mClone['revitVersion']) }
                                    if ($mClone['revitFamily']) { $autoTags['Revit Family'] = @([string]$mClone['revitFamily']) }
                                    if ($mClone['revitType']) { $autoTags['Revit Type'] = @([string]$mClone['revitType']) }
                                    if ($mClone['revitClassification']) { $autoTags['Classification'] = @([string]$mClone['revitClassification']) }
                                    if ($mClone['revitSheetNumber']) { $autoTags['Sheet Number'] = @([string]$mClone['revitSheetNumber']) }
                                    if ($mClone['dwgVersion']) { $autoTags['AutoCAD Version'] = @([string]$mClone['dwgVersion']) }
                                    if ($mClone['skpVersion']) { $autoTags['SketchUp Version'] = @([string]$mClone['skpVersion']) }
                                    if ($mClone['rhinoVersion']) { $autoTags['Rhino Version'] = @([string]$mClone['rhinoVersion']) }
                                    if ($mClone['patType'] -and $mClone['patType'] -ne 'UNKNOWN') {
                                        $autoTags['Pattern Type'] = @( $(if ($mClone['patType'] -eq 'MODEL') { 'Model' } else { 'Drafting' }) )
                                    }
                                    if ($mClone['patUnits'] -and $mClone['patUnits'] -ne 'UNKNOWN') {
                                        $autoTags['Pattern Units'] = @( $(if ($mClone['patUnits'] -eq 'MM') { 'Metric (mm)' } else { 'Imperial (in)' }) )
                                    }
                                    if ($mClone['patPatternCount'] -and [int]$mClone['patPatternCount'] -gt 1) {
                                        $autoTags['Multi-Pattern'] = @('Yes')
                                    }
                                    if ($mClone['formatVersion']) { $autoTags['Format'] = @([string]$mClone['formatVersion']) }

                                    $taxOut = Invoke-TaxonomyAutoTagging -FilePath $fp -DisplayName $dispName -FileExtension $ext -FolderSegments $segs -Metadata $mClone -Profile $Profile -Taxonomy $WorkerTax -ExtraMaterialValues $extraMats -CompiledTaxonomy $WorkerCompiledTax
                                    $mClone['needsClassification'] = [bool]$taxOut['needsClassification']
                                    $taxTags = $taxOut['taxonomyTags']
                                    if ($taxTags -is [System.Collections.IDictionary]) {
                                        foreach ($tk in $taxTags.psbase.Keys) {
                                            if (-not $autoTags.ContainsKey($tk)) { $autoTags[$tk] = New-Object System.Collections.ArrayList }
                                            elseif (-not ($autoTags[$tk] -is [System.Collections.ArrayList])) {
                                                $tmpL = New-Object System.Collections.ArrayList
                                                foreach ($ev in $autoTags[$tk]) { [void]$tmpL.Add($ev) }
                                                $autoTags[$tk] = $tmpL
                                            }
                                            foreach ($tv in (Ensure-ArrayList $taxTags[$tk])) {
                                                $dup = $false
                                                $tvLow = ([string]$tv).ToLowerInvariant()
                                                foreach ($ev in $autoTags[$tk]) { if (([string]$ev).ToLowerInvariant() -eq $tvLow) { $dup = $true; break } }
                                                if (-not $dup) { [void]$autoTags[$tk].Add($tv) }
                                            }
                                        }
                                    }
                                    $OutBag.Add(@{
                                        index          = $idx
                                        ok             = $true
                                        fileExists     = $true
                                        fastPath       = $true
                                        fileSize       = $fi.Length
                                        fileModifiedAt = $fi.LastWriteTimeUtc.ToString('o')
                                        metadata       = $mClone
                                        autoTags       = $autoTags
                                    })
                                    $didFastRetag = $true
                                }
                            }
                        }
                    }

                    if (-not $didFastRetag) {
                        $extInfo = Get-AssetMetadataAndThumb -Ctx $WorkerCtx -FilePath $fp -Profile $Profile -Taxonomy $WorkerTax -FolderSegments $segs -RunOcr $RunOcr -ExistingMeta $exMeta -SkipThumbnail $SkipThumbnail -CompiledTaxonomy $WorkerCompiledTax
                        $OutBag.Add(@{
                            index          = $idx
                            ok             = $true
                            fileExists     = $true
                            fastPath       = $false
                            fileSize       = $fi.Length
                            fileModifiedAt = $fi.LastWriteTimeUtc.ToString('o')
                            metadata       = $extInfo['metadata']
                            autoTags       = $extInfo['autoTags']
                            thumbId        = $extInfo['thumbId']
                            thumbSource    = $extInfo['thumbSource']
                            needsReview    = $extInfo['needsReview']
                        })
                    }
                } catch {
                    $OutBag.Add(@{
                        index = $idx
                        ok    = $false
                        error = "Failed processing ${fp}: $($_.Exception.Message)"
                    })
                }
            }
        }

        $global:UCL_WorkerLibsLoaded = $true
    }

    if ($null -ne $_W_SharedCaches) {
        Set-SharedParserCaches -Caches $_W_SharedCaches
    }

    if ($global:UCL_WorkerTaxKey -ne $_W_TaxKey -or $null -eq $global:UCL_WorkerCompiledTax) {
        $rawTax = ConvertFrom-SafeJson $_W_TaxJson
        $global:UCL_WorkerTax = ConvertTo-ValidatedTaxonomy $rawTax
        $global:UCL_WorkerCompiledTax = New-CompiledTaxonomy $global:UCL_WorkerTax
        $global:UCL_WorkerTaxKey = $_W_TaxKey
    }

    Invoke-UCLWorkerBatch -Queue $_W_Queue -OutBag $_W_OutBag -WorkerCtx $_W_WorkerCtx -Profile $_W_Profile -WorkerTax $global:UCL_WorkerTax -WorkerCompiledTax $global:UCL_WorkerCompiledTax -SkipThumbnail $_W_SkipThumb -RunOcr $_W_RunOcr -FastRetag $_W_FastRetag
}

function Invoke-ParallelAssetExtraction {
    param(
        $Ctx,
        [System.Collections.ArrayList]$WorkItems,
        [string]$Profile = 'general',
        $Taxonomy,
        $CompiledTaxonomy = $null,
        [bool]$SkipThumbnail = $false,
        [bool]$RunOcr = $false,
        [bool]$FastRetag = $false,
        [scriptblock]$OnHeartbeat = $null
    )
    $resultsByIdx = @{}
    if ($null -eq $WorkItems -or $WorkItems.Count -eq 0) { return $resultsByIdx }

    $sharedCaches = Get-OrCreateSharedParserCaches -Ctx $Ctx
    Set-SharedParserCaches -Caches $sharedCaches

    $libDir = $null
    if ($Ctx.ContainsKey('ScriptDir') -and $Ctx['ScriptDir']) {
        $libDir = [System.IO.Path]::Combine([string]$Ctx['ScriptDir'], 'lib')
    } else {
        $cand1 = [System.IO.Path]::Combine([string]$Ctx.AppRoot, 'app', 'lib')
        $cand2 = [System.IO.Path]::Combine([string]$Ctx.AppRoot, 'windows', 'lib')
        $libDir = if ([System.IO.Directory]::Exists($cand1)) { $cand1 } else { $cand2 }
    }

    $maxWorkers = Get-IndexingWorkerCount
    $useParallel = ($WorkItems.Count -ge 6 -and $maxWorkers -gt 1 -and [System.IO.Directory]::Exists($libDir))

    if (-not $useParallel) {
        $compTax = if ($null -ne $CompiledTaxonomy) { $CompiledTaxonomy } else { New-CompiledTaxonomy $Taxonomy }
        $queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[object]'
        foreach ($w in $WorkItems) { $queue.Enqueue($w) }

        $t = $null
        $count = 0
        while ($queue.TryDequeue([ref]$t)) {
            $count++
            if (($count % 8) -eq 0) {
                try { [System.Windows.Forms.Application]::DoEvents() } catch {}
                if ($null -ne $OnHeartbeat) { & $OnHeartbeat }
            }
            $idx = [int]$t['index']
            $fp = [string]$t['filePath']
            $segs = @($t['relSegments'])
            $exMeta = $t['existingMeta']
            $dispName = [string]$t['displayName']
            $ext = [string]$t['fileExtension']
            try {
                if (-not [System.IO.File]::Exists($fp)) {
                    if ($FastRetag) {
                        $mClone = @{}
                        if ($exMeta -is [System.Collections.IDictionary]) {
                            foreach ($mk in $exMeta.psbase.Keys) { $mClone[$mk] = $exMeta[$mk] }
                        }
                        $taxOut = Invoke-TaxonomyAutoTagging -FilePath $fp -DisplayName $dispName -FileExtension $ext -FolderSegments $segs -Metadata $mClone -Profile $Profile -Taxonomy $Taxonomy -CompiledTaxonomy $compTax
                        $mClone['needsClassification'] = [bool]$taxOut['needsClassification']
                        $resultsByIdx[$idx] = @{ index = $idx; ok = $true; fileExists = $false; metadata = $mClone; autoTags = $taxOut['taxonomyTags'] }
                    } else {
                        $resultsByIdx[$idx] = @{ index = $idx; ok = $false; error = "File not found: $fp" }
                    }
                    continue
                }
                $fi = New-Object System.IO.FileInfo($fp)
                $extInfo = Get-AssetMetadataAndThumb -Ctx $Ctx -FilePath $fp -Profile $Profile -Taxonomy $Taxonomy -FolderSegments $segs -RunOcr $RunOcr -ExistingMeta $exMeta -SkipThumbnail $SkipThumbnail -CompiledTaxonomy $compTax
                $resultsByIdx[$idx] = @{
                    index          = $idx
                    ok             = $true
                    fileExists     = $true
                    fileSize       = $fi.Length
                    fileModifiedAt = $fi.LastWriteTimeUtc.ToString('o')
                    metadata       = $extInfo['metadata']
                    autoTags       = $extInfo['autoTags']
                    thumbId        = $extInfo['thumbId']
                    thumbSource    = $extInfo['thumbSource']
                    needsReview    = $extInfo['needsReview']
                }
            } catch {
                $resultsByIdx[$idx] = @{ index = $idx; ok = $false; error = "Failed processing ${fp}: $($_.Exception.Message)" }
            }
        }
        return $resultsByIdx
    }

    $pool = Get-OrCreateWorkerPool -Ctx $Ctx -ScriptDir ([System.IO.Path]::GetDirectoryName($libDir))
    $workerCount = [Math]::Min($maxWorkers, $WorkItems.Count)

    $queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[object]'
    $bag = New-Object 'System.Collections.Concurrent.ConcurrentBag[object]'
    foreach ($w in $WorkItems) { $queue.Enqueue($w) }

    $workerCtx = @{
        Connected   = [bool]$Ctx.Connected
        CatalogPath = $Ctx.CatalogPath
        ReadOnly    = [bool]$Ctx.ReadOnly
        AppRoot     = $Ctx.AppRoot
        Config      = @{ localCacheDir = [string]$Ctx.Config['localCacheDir'] }
    }

    # Cache serialized taxonomy JSON on Ctx so we don't re-serialize on every batch
    if ($Ctx.ContainsKey('CachedTaxRef') -and [object]::ReferenceEquals($Ctx['CachedTaxRef'], $Taxonomy) -and $Ctx['CachedTaxJson']) {
        $taxJson = [string]$Ctx['CachedTaxJson']
        $taxKey = [string]$Ctx['CachedTaxKey']
    } else {
        $taxJson = ConvertTo-SafeJson $Taxonomy
        $taxKey = "$($Taxonomy['version'])|$($taxJson.Length)|$([Guid]::NewGuid().ToString('N').Substring(0,8))"
        $Ctx['CachedTaxRef'] = $Taxonomy
        $Ctx['CachedTaxJson'] = $taxJson
        $Ctx['CachedTaxKey'] = $taxKey
    }

    $workerScriptText = $script:ParallelAssetWorkerBlock.ToString()
    $jobs = New-Object System.Collections.ArrayList
    for ($wi = 0; $wi -lt $workerCount; $wi++) {
        $ps = [System.Management.Automation.PowerShell]::Create()
        $ps.RunspacePool = $pool
        [void]$ps.AddScript($workerScriptText, $false)
        [void]$ps.AddArgument($libDir)
        [void]$ps.AddArgument($queue)
        [void]$ps.AddArgument($bag)
        [void]$ps.AddArgument($workerCtx)
        [void]$ps.AddArgument($Profile)
        [void]$ps.AddArgument($taxJson)
        [void]$ps.AddArgument($taxKey)
        [void]$ps.AddArgument($SkipThumbnail)
        [void]$ps.AddArgument($RunOcr)
        [void]$ps.AddArgument($FastRetag)
        [void]$ps.AddArgument($sharedCaches)
        $async = $ps.BeginInvoke()
        [void]$jobs.Add(@{ ps = $ps; async = $async })
    }

    try {
        while ($true) {
            $allDone = $true
            foreach ($j in $jobs) {
                if (-not $j['async'].IsCompleted) { $allDone = $false; break }
            }
            if ($allDone) { break }
            try { [System.Windows.Forms.Application]::DoEvents() } catch {}
            if ($null -ne $OnHeartbeat) { & $OnHeartbeat }
            Start-Sleep -Milliseconds 25
        }
        foreach ($j in $jobs) {
            try { [void]$j['ps'].EndInvoke($j['async']) } catch {}
        }
    } finally {
        foreach ($j in $jobs) {
            try { $j['ps'].Dispose() } catch {}
        }
    }

    $resItem = $null
    while ($bag.TryTake([ref]$resItem)) {
        $resultsByIdx[[int]$resItem['index']] = $resItem
    }
    return $resultsByIdx
}
