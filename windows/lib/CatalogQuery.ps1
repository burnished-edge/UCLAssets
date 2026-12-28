#requires -Version 5.1
# UCLAssets High-Speed In-RAM Catalog Query, Facets, Key-Card Aggregation & Pagination Engine

function Get-QuerySynonymLookup {
    param($Ctx)
    $taxRes = Get-AecTaxonomy -Ctx $Ctx
    $tax = $taxRes['taxonomy']
    if ($Ctx.ContainsKey('QuerySynTaxRef') -and [object]::ReferenceEquals($Ctx['QuerySynTaxRef'], $tax) -and ($Ctx['QuerySynLookup'] -is [System.Collections.IDictionary])) {
        return $Ctx['QuerySynLookup']
    }
    $lookup = @{}
    if ($tax -is [System.Collections.IDictionary] -and $tax.ContainsKey('querySynonyms')) {
        foreach ($rawGrp in (Ensure-ArrayList $tax['querySynonyms'])) {
            $cleaned = New-Object System.Collections.ArrayList
            foreach ($s in (Ensure-ArrayList $rawGrp)) {
                $cs = ([string]$s).Trim().ToLowerInvariant()
                if ($cs) { [void]$cleaned.Add($cs) }
            }
            if ($cleaned.Count -lt 2) { continue }
            foreach ($entry in $cleaned) {
                $normNoPunct = [regex]::Replace($entry, '[^a-z0-9]+', '')
                foreach ($k in @($entry, $normNoPunct)) {
                    if (-not $k) { continue }
                    if (-not $lookup.ContainsKey($k)) { $lookup[$k] = New-Object System.Collections.ArrayList }
                    foreach ($alt in $cleaned) {
                        if (-not $lookup[$k].Contains($alt)) { [void]$lookup[$k].Add($alt) }
                    }
                }
            }
        }
    }
    $Ctx['QuerySynTaxRef'] = $tax
    $Ctx['QuerySynLookup'] = $lookup
    return $lookup
}

function Get-ItemSearchHaystack {
    param($Ctx, $Item)
    $iid = [string]$Item['id']
    $rev = [int]$Ctx.Revision
    if (-not $Ctx.ContainsKey('SearchHaystackCache') -or $Ctx['SearchHaystackRev'] -ne $rev) {
        $Ctx['SearchHaystackCache'] = @{}
        $Ctx['SearchHaystackRev'] = $rev
    }
    $cache = $Ctx['SearchHaystackCache']
    if ($cache.ContainsKey($iid)) {
        return [string]$cache[$iid]
    }

    $sb = New-Object System.Text.StringBuilder(512)
    [void]$sb.Append([string]$Item['displayName']).Append(' ')
    [void]$sb.Append([string]$Item['filePath']).Append(' ')
    [void]$sb.Append([string]$Item['fileExtension']).Append(' ')

    $meta = $Item['metadata']
    if ($meta -is [System.Collections.IDictionary]) {
        foreach ($mk in @(
            'revitVersion', 'revitFamily', 'revitType', 'revitSheetNumber', 'revitSheetName',
            'revitCategory', 'revitRawCategory', 'revitManufacturer', 'revitModel', 'revitDescription', 'revitHostType',
            'revitAssemblyCode', 'revitKeynote', 'revitOmniClass', 'dwgVersion', 'skpVersion', 'rhinoVersion'
        )) {
            $mv = $meta[$mk]
            if ($mv) { [void]$sb.Append([string]$mv).Append(' ') }
        }
        if ($meta['revitTypes']) {
            $rtVal = $meta['revitTypes']
            if ($rtVal -is [System.Collections.IEnumerable] -and -not ($rtVal -is [string])) {
                foreach ($rt in $rtVal) { if ($rt) { [void]$sb.Append([string]$rt).Append(' ') } }
            } else {
                [void]$sb.Append([string]$rtVal).Append(' ')
            }
        }
    }

    if ($Ctx.SearchTexts.ContainsKey($iid)) {
        $stObj = $Ctx.SearchTexts[$iid]
        if ($stObj -is [System.Collections.IDictionary] -and $stObj['text']) {
            [void]$sb.Append([string]$stObj['text']).Append(' ')
        }
    }

    if ($Item['tags'] -is [System.Collections.IDictionary]) {
        foreach ($tk in $Item['tags'].psbase.Keys) {
            [void]$sb.Append([string]$tk).Append(' ')
            $tvList = $Item['tags'][$tk]
            if ($tvList -is [System.Collections.IEnumerable] -and -not ($tvList -is [string])) {
                foreach ($tv in $tvList) { if ($tv) { [void]$sb.Append([string]$tv).Append(' ') } }
            } elseif ($tvList) {
                [void]$sb.Append([string]$tvList).Append(' ')
            }
        }
    }

    $hay = $sb.ToString().ToLowerInvariant()
    $cache[$iid] = $hay
    return $hay
}

function Get-ItemSortKey {
    param($Item, [string]$SortBy)
    if ($SortBy -eq 'modified') {
        return [string]$Item['fileModifiedAt']
    }
    if ($SortBy -eq 'ext') {
        return (([string]$Item['fileExtension']).ToLowerInvariant() + '|' + ([string]$Item['displayName']).ToLowerInvariant())
    }
    if ($SortBy -eq 'version') {
        $meta = $Item['metadata']
        $ver = ''
        if ($meta -is [System.Collections.IDictionary]) {
            if ($meta['revitVersion']) { $ver = [string]$meta['revitVersion'] }
            elseif ($meta['dwgVersion']) { $ver = [string]$meta['dwgVersion'] }
            elseif ($meta['skpVersion']) { $ver = [string]$meta['skpVersion'] }
            elseif ($meta['rhinoVersion']) { $ver = [string]$meta['rhinoVersion'] }
        }
        return ($ver.ToLowerInvariant() + '|' + ([string]$Item['displayName']).ToLowerInvariant())
    }
    if ($SortBy -eq 'flagged') {
        $flg = if ([bool]$Item['isFlagged']) { '0' } else { '1' }
        return ($flg + '|' + ([string]$Item['displayName']).ToLowerInvariant())
    }
    return ([string]$Item['displayName']).ToLowerInvariant()
}

function Get-NaturalSortKey {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return '' }
    $low = $Text.ToLowerInvariant()
    return [regex]::Replace($low, '\d+', { param($m) $m.Value.PadLeft(10, '0') })
}

function Test-TagValueMatch {
    param([string]$ItemValLower, [string]$ReqValLower)
    if ($ItemValLower -eq $ReqValLower) { return $true }
    if ($ItemValLower.StartsWith($ReqValLower + ' > ')) { return $true }
    return $false
}

function Get-ChannelFacetsFromItems {
    param(
        $Items,
        $TagOrder,
        $HiddenKeys
    )
    $facets = New-Object System.Collections.ArrayList
    if ($null -eq $Items) { return ,$facets }
    if ($Items -is [System.Collections.IDictionary]) {
        $itemList = @($Items)
    } else {
        $itemList = $Items
    }

    $hiddenSet = @{}
    if ($null -ne $HiddenKeys -and $HiddenKeys -is [System.Collections.IEnumerable] -and -not ($HiddenKeys -is [string])) {
        foreach ($hk in $HiddenKeys) {
            if ($hk) { $hiddenSet[([string]$hk).ToLowerInvariant()] = $true }
        }
    }

    $keyMap = @{}
    $hasHidden = ($hiddenSet.Count -gt 0)
    foreach ($item in $itemList) {
        if (-not ($item -is [System.Collections.IDictionary])) { continue }
        $tagsObj = $item['tags']
        if (-not ($tagsObj -is [System.Collections.IDictionary])) { continue }
        foreach ($k in $tagsObj.psbase.Keys) {
            $ks = [string]$k
            if ($hasHidden -and $hiddenSet.ContainsKey($ks.ToLowerInvariant())) { continue }
            $valMap = $keyMap[$ks]
            if ($null -eq $valMap) {
                $valMap = @{}
                $keyMap[$ks] = $valMap
            }
            $tVals = $tagsObj[$k]
            if ($tVals -is [System.Collections.IEnumerable] -and -not ($tVals -is [string])) {
                foreach ($v in $tVals) {
                    $vs = [string]$v
                    if ($valMap.ContainsKey($vs)) { $valMap[$vs] = [int]$valMap[$vs] + 1 }
                    else { $valMap[$vs] = 1 }
                }
            } elseif ($null -ne $tVals) {
                $vs = [string]$tVals
                if ($valMap.ContainsKey($vs)) { $valMap[$vs] = [int]$valMap[$vs] + 1 }
                else { $valMap[$vs] = 1 }
            }
        }
    }

    $orderMap = @{}
    $ordIdx = 0
    if ($null -ne $TagOrder -and $TagOrder -is [System.Collections.IEnumerable] -and -not ($TagOrder -is [string])) {
        foreach ($ok in $TagOrder) {
            if ($ok) {
                $okLow = ([string]$ok).ToLowerInvariant()
                if (-not $orderMap.ContainsKey($okLow)) { $orderMap[$okLow] = $ordIdx }
                $ordIdx++
            }
        }
    }

    $keyCount = $keyMap.Count
    $keySortArr = New-Object string[] $keyCount
    $keyArr = New-Object string[] $keyCount
    $ki = 0
    foreach ($k in $keyMap.psbase.Keys) {
        $kStr = [string]$k
        $kLow = $kStr.ToLowerInvariant()
        $ordPrefix = if ($orderMap.ContainsKey($kLow)) { ([int]$orderMap[$kLow]).ToString('000000') } else { '999999' }
        $keySortArr[$ki] = "${ordPrefix}|${kLow}"
        $keyArr[$ki] = $kStr
        $ki++
    }
    if ($keyCount -gt 1) {
        [Array]::Sort($keySortArr, $keyArr, [System.StringComparer]::Ordinal)
    }

    foreach ($kStr in $keyArr) {
        $valMap = $keyMap[$kStr]
        $vCount = $valMap.Count
        $vSortKeys = New-Object string[] $vCount
        $vEntries = New-Object object[] $vCount
        $vi = 0
        foreach ($vk in $valMap.psbase.Keys) {
            $cnt = [int]$valMap[$vk]
            $vStr = [string]$vk
            $vSortKeys[$vi] = Get-NaturalSortKey $vStr
            $vEntries[$vi] = @{ value = $vStr; count = $cnt }
            $vi++
        }
        if ($vCount -gt 1) {
            [Array]::Sort($vSortKeys, $vEntries, [System.StringComparer]::Ordinal)
        }
        $vList = New-Object System.Collections.ArrayList($vCount)
        foreach ($ve in $vEntries) { [void]$vList.Add($ve) }
        [void]$facets.Add(@{ key = $kStr; values = $vList })
    }
    return ,$facets
}

function Invoke-QueryCatalogItems {
    param($Ctx, $Params)
    $swQTotal = [System.Diagnostics.Stopwatch]::StartNew()
    Ensure-CatalogConnected -Ctx $Ctx | Out-Null
    Sync-CatalogStore -Ctx $Ctx | Out-Null

    if (-not ($Params -is [System.Collections.IDictionary])) { $Params = @{} }

    $channelId = if ($Params['channelId']) { [string]$Params['channelId'] } else { '' }
    $groupId = if ($Params['groupId']) { [string]$Params['groupId'] } else { '' }
    $rawQuery = if ($Params['query']) { ([string]$Params['query']).Trim().ToLowerInvariant() } else { '' }
    $onlyFlagged = [bool]$Params['onlyFlagged']
    $onlyBroken = [bool]$Params['onlyBroken']
    $onlyNeedsThumb = [bool]$Params['onlyNeedsThumb']
    $onlyNeedsCls = [bool]$Params['onlyNeedsClassification']
    $sortBy = if ($Params['sortBy']) { [string]$Params['sortBy'] } else { 'name' }
    $sortDir = if ([string]$Params['sortDir'] -eq 'desc') { 'desc' } else { 'asc' }
    $offset = 0
    if ($Params.ContainsKey('offset') -and $null -ne $Params['offset']) { [void][int]::TryParse([string]$Params['offset'], [ref]$offset) }
    if ($offset -lt 0) { $offset = 0 }
    $limit = 120
    if ($Params.ContainsKey('limit') -and $null -ne $Params['limit']) { [void][int]::TryParse([string]$Params['limit'], [ref]$limit) }
    if ($limit -lt 1) { $limit = 120 }
    if ($limit -gt 50000) { $limit = 50000 }
    $includeFacets = [bool]$Params['includeFacets']
    $includeKeyCards = [bool]$Params['includeKeyCards']
    $keyCardKey = if ($Params['keyCardKey']) { [string]$Params['keyCardKey'] } else { '' }
    $keyCardPrefix = if ($Params['keyCardPrefix']) { ([string]$Params['keyCardPrefix']).Trim() } else { '' }
    $includeMatchedIds = [bool]$Params['includeMatchedIds']

    # Direct itemIds lookup (e.g. Palettes, Related links)
    if ($Params.ContainsKey('itemIds') -and $null -ne $Params['itemIds']) {
        $reqIds = Ensure-ArrayList $Params['itemIds']
        $missingAny = $false
        foreach ($rid in $reqIds) {
            if (-not $Ctx.State['items'].ContainsKey([string]$rid)) { $missingAny = $true; break }
        }
        if ($missingAny) {
            Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $false
        }
        $foundItems = New-Object System.Collections.ArrayList
        $commentsOut = @{}
        foreach ($rid in $reqIds) {
            $sid = [string]$rid
            if ($Ctx.State['items'].ContainsKey($sid)) {
                [void]$foundItems.Add($Ctx.State['items'][$sid])
                if ($Ctx.State['comments'] -is [System.Collections.IDictionary] -and $Ctx.State['comments'].ContainsKey($sid)) {
                    $commentsOut[$sid] = $Ctx.State['comments'][$sid]
                }
            }
        }
        return @{
            items        = $foundItems
            comments     = $commentsOut
            totalMatched = $foundItems.Count
            channelTotal = $foundItems.Count
            offset       = 0
            limit        = $foundItems.Count
            hasMore      = $false
            revision     = [int]$Ctx.Revision
        }
    }

    # Load only the required channel(s) and search-text shard(s)
    $swLoad = [System.Diagnostics.Stopwatch]::StartNew()
    if ($channelId) {
        Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $channelId
        if ($rawQuery) { Ensure-SearchTextLoaded -Ctx $Ctx -ChannelId $channelId }
    } else {
        Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText ([bool]($rawQuery.Length -gt 0))
    }
    $swLoad.Stop()

    $groupAllowedChannels = $null
    if ($groupId) {
        $groupAllowedChannels = @{}
        foreach ($ch in $Ctx.State['channels'].psbase.Values) {
            $gids = $ch['groupIds']
            if ($gids -is [System.Collections.IEnumerable] -and -not ($gids -is [string])) {
                foreach ($gid in $gids) {
                    if ([string]$gid -eq $groupId) {
                        $groupAllowedChannels[[string]$ch['id']] = $true
                        break
                    }
                }
            }
        }
    }

    # Build query term variant groups (AND across terms, OR across synonym variants)
    $termVariantGroups = New-Object System.Collections.ArrayList
    if ($rawQuery) {
        $synLookup = Get-QuerySynonymLookup $Ctx
        $rawTerms = $rawQuery -split '\s+'
        foreach ($rt in $rawTerms) {
            if (-not $rt) { continue }
            $normNoPunct = [regex]::Replace($rt, '[^a-z0-9]+', '')
            $variants = New-Object System.Collections.ArrayList
            [void]$variants.Add($rt)
            if ($synLookup.ContainsKey($rt)) {
                foreach ($alt in $synLookup[$rt]) {
                    if (-not $variants.Contains($alt)) { [void]$variants.Add($alt) }
                }
            } elseif ($normNoPunct -and $synLookup.ContainsKey($normNoPunct)) {
                foreach ($alt in $synLookup[$normNoPunct]) {
                    if (-not $variants.Contains($alt)) { [void]$variants.Add($alt) }
                }
            }
            [void]$termVariantGroups.Add($variants)
        }
    }

    # Parse tagFilters & matchModes
    $activeTagFilters = New-Object System.Collections.ArrayList
    if ($Params['tagFilters'] -is [System.Collections.IDictionary]) {
        $modes = if ($Params['tagMatchMode'] -is [System.Collections.IDictionary]) { $Params['tagMatchMode'] } else { @{} }
        foreach ($fk in $Params['tagFilters'].psbase.Keys) {
            $vals = New-Object System.Collections.ArrayList
            $rawFvs = $Params['tagFilters'][$fk]
            if ($rawFvs -is [System.Collections.IEnumerable] -and -not ($rawFvs -is [string])) {
                foreach ($fv in $rawFvs) {
                    $cv = ([string]$fv).ToLowerInvariant()
                    if ($cv) { [void]$vals.Add($cv) }
                }
            } elseif ($rawFvs) {
                $cv = ([string]$rawFvs).ToLowerInvariant()
                if ($cv) { [void]$vals.Add($cv) }
            }
            if ($vals.Count -gt 0) {
                $m = if ($modes.ContainsKey($fk) -and [string]$modes[$fk] -eq 'AND') { 'AND' } else { 'OR' }
                [void]$activeTagFilters.Add(@{ key = [string]$fk; vals = $vals; mode = $m })
            }
        }
    }

    $swFilter = [System.Diagnostics.Stopwatch]::StartNew()
    $channelAllItems = New-Object System.Collections.ArrayList
    $matched = New-Object System.Collections.ArrayList
    $hasTagFilters = ($activeTagFilters.Count -gt 0)
    $hasQueryTerms = ($termVariantGroups.Count -gt 0)
    $hasQuickFilters = ($onlyFlagged -or $onlyBroken -or $onlyNeedsThumb -or $onlyNeedsCls)

    foreach ($item in $Ctx.State['items'].psbase.Values) {
        $itCh = [string]$item['channelId']
        if ($channelId -and $itCh -ne $channelId) { continue }
        if ($null -ne $groupAllowedChannels -and -not $groupAllowedChannels.ContainsKey($itCh)) { continue }
        if ($channelId) { [void]$channelAllItems.Add($item) }

        if ($hasQuickFilters) {
            if ($onlyFlagged -and -not [bool]$item['isFlagged']) { continue }
            if ($onlyBroken -and [string]$item['status'] -ne 'broken_path') { continue }
            if ($onlyNeedsThumb -and $null -ne $item['thumbnailId'] -and -not [bool]$item['thumbnailNeedsReview']) { continue }
            if ($onlyNeedsCls) {
                $m = $item['metadata']
                if (-not ($m -is [System.Collections.IDictionary]) -or -not [bool]$m['needsClassification']) { continue }
            }
        }

        if ($hasTagFilters) {
            $itTags = $item['tags']
            $passesTags = $true
            foreach ($tf in $activeTagFilters) {
                $tk = [string]$tf['key']
                $itemValsLower = New-Object System.Collections.ArrayList
                if (($itTags -is [System.Collections.IDictionary]) -and $itTags.ContainsKey($tk)) {
                    $rawIvs = $itTags[$tk]
                    if ($rawIvs -is [System.Collections.IEnumerable] -and -not ($rawIvs -is [string])) {
                        foreach ($iv in $rawIvs) { [void]$itemValsLower.Add(([string]$iv).ToLowerInvariant()) }
                    } elseif ($null -ne $rawIvs) {
                        [void]$itemValsLower.Add(([string]$rawIvs).ToLowerInvariant())
                    }
                }
                if ($tf['mode'] -eq 'AND') {
                    foreach ($rv in $tf['vals']) {
                        $hitVal = $false
                        foreach ($ivLow in $itemValsLower) {
                            if (Test-TagValueMatch -ItemValLower $ivLow -ReqValLower $rv) { $hitVal = $true; break }
                        }
                        if (-not $hitVal) { $passesTags = $false; break }
                    }
                } else {
                    $anyHit = $false
                    foreach ($rv in $tf['vals']) {
                        foreach ($ivLow in $itemValsLower) {
                            if (Test-TagValueMatch -ItemValLower $ivLow -ReqValLower $rv) { $anyHit = $true; break }
                        }
                        if ($anyHit) { break }
                    }
                    if (-not $anyHit) { $passesTags = $false }
                }
                if (-not $passesTags) { break }
            }
            if (-not $passesTags) { continue }
        }

        if ($hasQueryTerms) {
            $hay = Get-ItemSearchHaystack -Ctx $Ctx -Item $item
            $allTermsHit = $true
            foreach ($vGroup in $termVariantGroups) {
                $hit = $false
                foreach ($v in $vGroup) {
                    if ($hay.Contains([string]$v)) { $hit = $true; break }
                }
                if (-not $hit) { $allTermsHit = $false; break }
            }
            if (-not $allTermsHit) { continue }
        }

        [void]$matched.Add($item)
    }
    $swFilter.Stop()

    # Fast .NET parallel-key array sort
    $swSort = [System.Diagnostics.Stopwatch]::StartNew()
    $totalMatched = $matched.Count
    $sortedItems = New-Object object[] $totalMatched
    if ($totalMatched -gt 0) {
        $sortKeys = New-Object string[] $totalMatched
        if ($sortBy -eq 'name') {
            for ($i = 0; $i -lt $totalMatched; $i++) {
                $it = $matched[$i]
                $sortedItems[$i] = $it
                $sortKeys[$i] = ([string]$it['displayName']).ToLowerInvariant()
            }
        } else {
            for ($i = 0; $i -lt $totalMatched; $i++) {
                $it = $matched[$i]
                $sortedItems[$i] = $it
                $sortKeys[$i] = Get-ItemSortKey -Item $it -SortBy $sortBy
            }
        }
        if ($totalMatched -gt 1) {
            [Array]::Sort($sortKeys, $sortedItems, [System.StringComparer]::Ordinal)
            if ($sortDir -eq 'desc') { [Array]::Reverse($sortedItems) }
        }
    }
    $swSort.Stop()

    $pageItems = New-Object System.Collections.ArrayList
    $commentsOut = @{}
    $endIdx = [Math]::Min($offset + $limit, $totalMatched)
    for ($i = $offset; $i -lt $endIdx; $i++) {
        $pIt = $sortedItems[$i]
        [void]$pageItems.Add($pIt)
        $pidStr = [string]$pIt['id']
        if ($Ctx.State['comments'] -is [System.Collections.IDictionary] -and $Ctx.State['comments'].ContainsKey($pidStr)) {
            $commentsOut[$pidStr] = $Ctx.State['comments'][$pidStr]
        }
    }

    $resp = @{
        items        = $pageItems
        comments     = $commentsOut
        totalMatched = $totalMatched
        channelTotal = $(if ($channelId) { $channelAllItems.Count } else { $totalMatched })
        offset       = $offset
        limit        = $limit
        hasMore      = ($endIdx -lt $totalMatched)
        revision     = [int]$Ctx.Revision
    }

    if ($includeMatchedIds) {
        $idsList = New-Object System.Collections.ArrayList($totalMatched)
        for ($i = 0; $i -lt $totalMatched; $i++) { [void]$idsList.Add([string]$sortedItems[$i]['id']) }
        $resp['matchedIds'] = $idsList
    }

    $swFacets = [System.Diagnostics.Stopwatch]::StartNew()
    if ($includeFacets) {
        if ($channelId -and $Ctx.State['channels'].ContainsKey($channelId)) { $chObj = $Ctx.State['channels'][$channelId] } else { $chObj = $null }
        if ($null -ne $chObj) { $tagOrder = $chObj['tagOrder'] } else { $tagOrder = $null }
        if ($null -ne $chObj) { $hiddenKeys = $chObj['hiddenTagKeys'] } else { $hiddenKeys = $null }
        if ($matched.Count -gt 0) { $facetPool = $matched } else { $facetPool = $channelAllItems }
        $resp['facets'] = Get-ChannelFacetsFromItems -Items $facetPool -TagOrder $tagOrder -HiddenKeys $hiddenKeys
    }

    if ($includeKeyCards -and $keyCardKey) {
        $kcCounts = @{}
        $kcLabels = @{}
        $kcHasChildren = @{}
        $prefixLow = $keyCardPrefix.ToLowerInvariant()
        $prefixSep = if ($prefixLow) { $prefixLow + ' > ' } else { '' }
        foreach ($it in $matched) {
            if (($it['tags'] -is [System.Collections.IDictionary]) -and $it['tags'].ContainsKey($keyCardKey)) {
                $kVals = $it['tags'][$keyCardKey]
                $valItems = New-Object System.Collections.ArrayList
                if ($kVals -is [System.Collections.IEnumerable] -and -not ($kVals -is [string])) {
                    foreach ($v in $kVals) { if ($null -ne $v) { [void]$valItems.Add(([string]$v).Trim()) } }
                } elseif ($null -ne $kVals) {
                    [void]$valItems.Add(([string]$kVals).Trim())
                }
                $seenBuckets = @{}
                foreach ($vs in $valItems) {
                    if (-not $vs) { continue }
                    $seg = ''
                    $bucketVal = ''
                    $hasChild = $false
                    if (-not $prefixLow) {
                        $sepIdx = $vs.IndexOf(' > ')
                        if ($sepIdx -ge 0) {
                            $seg = $vs.Substring(0, $sepIdx).Trim()
                            $bucketVal = $seg
                            $hasChild = $true
                        } else {
                            $seg = $vs
                            $bucketVal = $vs
                            $hasChild = $false
                        }
                    } else {
                        $vsLow = $vs.ToLowerInvariant()
                        if (-not $vsLow.StartsWith($prefixSep)) { continue }
                        $rem = $vs.Substring($keyCardPrefix.Length + 3).Trim()
                        if (-not $rem) { continue }
                        $sepIdx = $rem.IndexOf(' > ')
                        if ($sepIdx -ge 0) {
                            $seg = $rem.Substring(0, $sepIdx).Trim()
                            $bucketVal = $keyCardPrefix + ' > ' + $seg
                            $hasChild = $true
                        } else {
                            $seg = $rem
                            $bucketVal = $keyCardPrefix + ' > ' + $rem
                            $hasChild = $false
                        }
                    }
                    if (-not $bucketVal) { continue }
                    if ($hasChild) { $kcHasChildren[$bucketVal] = $true }
                    elseif (-not $kcHasChildren.ContainsKey($bucketVal)) { $kcHasChildren[$bucketVal] = $false }
                    if (-not $kcLabels.ContainsKey($bucketVal)) { $kcLabels[$bucketVal] = $seg }
                    if (-not $seenBuckets.ContainsKey($bucketVal)) {
                        $seenBuckets[$bucketVal] = $true
                        if ($kcCounts.ContainsKey($bucketVal)) { $kcCounts[$bucketVal] = [int]$kcCounts[$bucketVal] + 1 }
                        else { $kcCounts[$bucketVal] = 1 }
                    }
                }
            }
        }
        $kcN = $kcCounts.Count
        $kcSort = New-Object string[] $kcN
        $kcArr = New-Object object[] $kcN
        $ki = 0
        foreach ($kv in $kcCounts.psbase.Keys) {
            $kvStr = [string]$kv
            $kcSort[$ki] = Get-NaturalSortKey ([string]$kcLabels[$kvStr])
            $kcArr[$ki] = @{
                value       = $kvStr
                label       = [string]$kcLabels[$kvStr]
                count       = [int]$kcCounts[$kvStr]
                hasChildren = [bool]$kcHasChildren[$kvStr]
            }
            $ki++
        }
        if ($kcN -gt 1) { [Array]::Sort($kcSort, $kcArr, [System.StringComparer]::Ordinal) }
        $kcList = New-Object System.Collections.ArrayList($kcN)
        foreach ($kce in $kcArr) { [void]$kcList.Add($kce) }
        $resp['keyCardStats'] = $kcList
    }
    $swFacets.Stop()
    $swQTotal.Stop()

    if ($swQTotal.ElapsedMilliseconds -ge 100 -and (Get-Command Write-StartupLog -ErrorAction SilentlyContinue)) {
        try {
            Write-StartupLog "[PERF] Query ch=$channelId matched=$totalMatched loadMs=$($swLoad.ElapsedMilliseconds) filterMs=$($swFilter.ElapsedMilliseconds) sortMs=$($swSort.ElapsedMilliseconds) facetMs=$($swFacets.ElapsedMilliseconds) totalMs=$($swQTotal.ElapsedMilliseconds)"
        } catch {}
    }

    return $resp
}
