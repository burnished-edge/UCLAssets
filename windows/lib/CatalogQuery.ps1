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
            'revitCategory', 'revitManufacturer', 'revitModel', 'revitDescription', 'revitHostType',
            'revitAssemblyCode', 'revitKeynote', 'revitOmniClass', 'dwgVersion', 'skpVersion', 'rhinoVersion'
        )) {
            $mv = $meta[$mk]
            if ($mv) { [void]$sb.Append([string]$mv).Append(' ') }
        }
        if ($meta['revitTypes']) {
            foreach ($rt in (Ensure-ArrayList $meta['revitTypes'])) {
                if ($rt) { [void]$sb.Append([string]$rt).Append(' ') }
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
            foreach ($tv in (Ensure-ArrayList $Item['tags'][$tk])) {
                if ($tv) { [void]$sb.Append([string]$tv).Append(' ') }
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

function Get-ChannelFacetsFromItems {
    param(
        [System.Collections.ArrayList]$Items,
        $TagOrder,
        $HiddenKeys
    )
    $hiddenSet = @{}
    foreach ($hk in (Ensure-ArrayList $HiddenKeys)) {
        $hiddenSet[([string]$hk).ToLowerInvariant()] = $true
    }

    $keyMap = @{}
    foreach ($item in $Items) {
        if (-not ($item['tags'] -is [System.Collections.IDictionary])) { continue }
        foreach ($k in $item['tags'].psbase.Keys) {
            $ks = [string]$k
            if ($hiddenSet.ContainsKey($ks.ToLowerInvariant())) { continue }
            if (-not $keyMap.ContainsKey($ks)) { $keyMap[$ks] = @{} }
            $valMap = $keyMap[$ks]
            foreach ($v in (Ensure-ArrayList $item['tags'][$k])) {
                $vs = [string]$v
                if ($valMap.ContainsKey($vs)) { $valMap[$vs] = [int]$valMap[$vs] + 1 }
                else { $valMap[$vs] = 1 }
            }
        }
    }

    $orderMap = @{}
    $ordIdx = 0
    foreach ($ok in (Ensure-ArrayList $TagOrder)) {
        $okLow = ([string]$ok).ToLowerInvariant()
        if (-not $orderMap.ContainsKey($okLow)) { $orderMap[$okLow] = $ordIdx }
        $ordIdx++
    }

    $allKeys = New-Object System.Collections.ArrayList
    foreach ($k in $keyMap.psbase.Keys) { [void]$allKeys.Add([string]$k) }

    $keyCount = $allKeys.Count
    $keySortArr = New-Object string[] $keyCount
    $keyArr = New-Object string[] $keyCount
    for ($i = 0; $i -lt $keyCount; $i++) {
        $kStr = [string]$allKeys[$i]
        $kLow = $kStr.ToLowerInvariant()
        $ordPrefix = if ($orderMap.ContainsKey($kLow)) { ([int]$orderMap[$kLow]).ToString('000000') } else { '999999' }
        $keySortArr[$i] = "${ordPrefix}|${kLow}"
        $keyArr[$i] = $kStr
    }
    if ($keyCount -gt 1) {
        [Array]::Sort($keySortArr, $keyArr, [System.StringComparer]::Ordinal)
    }

    $facets = New-Object System.Collections.ArrayList
    foreach ($kStr in $keyArr) {
        $valMap = $keyMap[$kStr]
        $vCount = $valMap.Count
        $vSortKeys = New-Object string[] $vCount
        $vEntries = New-Object object[] $vCount
        $vi = 0
        foreach ($vk in $valMap.psbase.Keys) {
            $cnt = [int]$valMap[$vk]
            $invCnt = (9999999 - $cnt).ToString('0000000')
            $vSortKeys[$vi] = "${invCnt}|$(([string]$vk).ToLowerInvariant())"
            $vEntries[$vi] = @{ value = [string]$vk; count = $cnt }
            $vi++
        }
        if ($vCount -gt 1) {
            [Array]::Sort($vSortKeys, $vEntries, [System.StringComparer]::Ordinal)
        }
        $vList = New-Object System.Collections.ArrayList
        foreach ($ve in $vEntries) { [void]$vList.Add($ve) }
        [void]$facets.Add(@{ key = $kStr; values = $vList })
    }
    return ,$facets
}

function Invoke-QueryCatalogItems {
    param($Ctx, $Params)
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
    if ($channelId) {
        Ensure-ChannelLoaded -Ctx $Ctx -ChannelId $channelId
        if ($rawQuery) { Ensure-SearchTextLoaded -Ctx $Ctx -ChannelId $channelId }
    } else {
        Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText ([bool]($rawQuery.Length -gt 0))
    }

    $groupAllowedChannels = $null
    if ($groupId) {
        $groupAllowedChannels = @{}
        foreach ($ch in $Ctx.State['channels'].psbase.Values) {
            foreach ($gid in (Ensure-ArrayList $ch['groupIds'])) {
                if ([string]$gid -eq $groupId) {
                    $groupAllowedChannels[[string]$ch['id']] = $true
                    break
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
            foreach ($fv in (Ensure-ArrayList $Params['tagFilters'][$fk])) {
                $cv = ([string]$fv).ToLowerInvariant()
                if ($cv) { [void]$vals.Add($cv) }
            }
            if ($vals.Count -gt 0) {
                $m = if ($modes.ContainsKey($fk) -and [string]$modes[$fk] -eq 'AND') { 'AND' } else { 'OR' }
                [void]$activeTagFilters.Add(@{ key = [string]$fk; vals = $vals; mode = $m })
            }
        }
    }

    $channelAllItems = New-Object System.Collections.ArrayList
    $matched = New-Object System.Collections.ArrayList

    foreach ($item in $Ctx.State['items'].psbase.Values) {
        $itCh = [string]$item['channelId']
        if ($channelId -and $itCh -ne $channelId) { continue }
        if ($null -ne $groupAllowedChannels -and -not $groupAllowedChannels.ContainsKey($itCh)) { continue }
        if ($channelId) { [void]$channelAllItems.Add($item) }

        if ($onlyFlagged -and -not [bool]$item['isFlagged']) { continue }
        if ($onlyBroken -and [string]$item['status'] -ne 'broken_path') { continue }
        if ($onlyNeedsThumb -and $null -ne $item['thumbnailId'] -and -not [bool]$item['thumbnailNeedsReview']) { continue }
        if ($onlyNeedsCls) {
            $m = $item['metadata']
            if (-not ($m -is [System.Collections.IDictionary]) -or -not [bool]$m['needsClassification']) { continue }
        }

        if ($activeTagFilters.Count -gt 0) {
            $itTags = $item['tags']
            $passesTags = $true
            foreach ($tf in $activeTagFilters) {
                $tk = [string]$tf['key']
                $itemValSet = @{}
                if (($itTags -is [System.Collections.IDictionary]) -and $itTags.ContainsKey($tk)) {
                    foreach ($iv in (Ensure-ArrayList $itTags[$tk])) {
                        $itemValSet[([string]$iv).ToLowerInvariant()] = $true
                    }
                }
                if ($tf['mode'] -eq 'AND') {
                    foreach ($rv in $tf['vals']) {
                        if (-not $itemValSet.ContainsKey($rv)) { $passesTags = $false; break }
                    }
                } else {
                    $anyHit = $false
                    foreach ($rv in $tf['vals']) {
                        if ($itemValSet.ContainsKey($rv)) { $anyHit = $true; break }
                    }
                    if (-not $anyHit) { $passesTags = $false }
                }
                if (-not $passesTags) { break }
            }
            if (-not $passesTags) { continue }
        }

        if ($termVariantGroups.Count -gt 0) {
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

    # Fast .NET parallel-key array sort
    $totalMatched = $matched.Count
    $sortedItems = New-Object object[] $totalMatched
    if ($totalMatched -gt 0) {
        $sortKeys = New-Object string[] $totalMatched
        for ($i = 0; $i -lt $totalMatched; $i++) {
            $it = $matched[$i]
            $sortedItems[$i] = $it
            $sortKeys[$i] = Get-ItemSortKey -Item $it -SortBy $sortBy
        }
        if ($totalMatched -gt 1) {
            [Array]::Sort($sortKeys, $sortedItems, [System.StringComparer]::Ordinal)
            if ($sortDir -eq 'desc') { [Array]::Reverse($sortedItems) }
        }
    }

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
        $idsList = New-Object System.Collections.ArrayList
        for ($i = 0; $i -lt $totalMatched; $i++) { [void]$idsList.Add([string]$sortedItems[$i]['id']) }
        $resp['matchedIds'] = $idsList
    }

    if ($includeFacets) {
        $chObj = if ($channelId -and $Ctx.State['channels'].ContainsKey($channelId)) { $Ctx.State['channels'][$channelId] } else { $null }
        $tagOrder = if ($null -ne $chObj) { $chObj['tagOrder'] } else { $null }
        $hiddenKeys = if ($null -ne $chObj) { $chObj['hiddenTagKeys'] } else { $null }
        $facetPool = if ($matched.Count -gt 0) { $matched } else { $channelAllItems }
        $resp['facets'] = Get-ChannelFacetsFromItems -Items $facetPool -TagOrder $tagOrder -HiddenKeys $hiddenKeys
    }

    if ($includeKeyCards -and $keyCardKey) {
        $kcCounts = @{}
        foreach ($it in $matched) {
            if (($it['tags'] -is [System.Collections.IDictionary]) -and $it['tags'].ContainsKey($keyCardKey)) {
                foreach ($v in (Ensure-ArrayList $it['tags'][$keyCardKey])) {
                    $vs = [string]$v
                    if ($kcCounts.ContainsKey($vs)) { $kcCounts[$vs] = [int]$kcCounts[$vs] + 1 }
                    else { $kcCounts[$vs] = 1 }
                }
            }
        }
        $kcN = $kcCounts.Count
        $kcSort = New-Object string[] $kcN
        $kcArr = New-Object object[] $kcN
        $ki = 0
        foreach ($kv in $kcCounts.psbase.Keys) {
            $kcSort[$ki] = ([string]$kv).ToLowerInvariant()
            $kcArr[$ki] = @{ value = [string]$kv; count = [int]$kcCounts[$kv] }
            $ki++
        }
        if ($kcN -gt 1) { [Array]::Sort($kcSort, $kcArr, [System.StringComparer]::Ordinal) }
        $kcList = New-Object System.Collections.ArrayList
        foreach ($kce in $kcArr) { [void]$kcList.Add($kce) }
        $resp['keyCardStats'] = $kcList
    }

    return $resp
}
