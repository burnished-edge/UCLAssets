#requires -Version 5.1
# UCLAssets Serverless Shared Catalog Store (Pure PowerShell 5.1 + .NET 4.8 GAC)

Add-Type -AssemblyName System.Web.Extensions

$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:AutoCompactThreshold = 150
$script:OpGraceMs = 30000
$script:LockStaleMs = 60000

function New-JsonSerializer {
    $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength = [int]::MaxValue
    $ser.RecursionLimit = 100
    return $ser
}

function ConvertTo-MutablePsObject {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [System.Collections.IDictionary]) {
        $ht = @{}
        foreach ($k in $Value.psbase.Keys) {
            $ht[[string]$k] = ConvertTo-MutablePsObject $Value[$k]
        }
        return $ht
    }
    if ($Value -is [System.Collections.IEnumerable] -and -not ($Value -is [string])) {
        $list = New-Object System.Collections.ArrayList
        foreach ($item in $Value) {
            [void]$list.Add((ConvertTo-MutablePsObject $item))
        }
        return ,$list
    }
    return $Value
}

function ConvertFrom-SafeJson {
    param([string]$JsonText)
    if ([string]::IsNullOrWhiteSpace($JsonText)) { return @{} }
    $ser = New-JsonSerializer
    $raw = $ser.DeserializeObject($JsonText)
    $res = ConvertTo-MutablePsObject $raw
    if ($res -is [System.Collections.IEnumerable] -and -not ($res -is [string]) -and -not ($res -is [System.Collections.IDictionary])) {
        return ,$res
    }
    return $res
}

$script:JsonSpecialChars = [char[]]@([char]34, [char]92, [char]8, [char]12, [char]10, [char]13, [char]9)
$script:JsonCtrlRegex = New-Object System.Text.RegularExpressions.Regex('[\x00-\x1F]', [System.Text.RegularExpressions.RegexOptions]::None)

function Append-JsonString {
    param(
        [System.Text.StringBuilder]$Sb,
        [string]$Text
    )
    [void]$Sb.Append('"')
    if (-not [string]::IsNullOrEmpty($Text)) {
        if ($Text.IndexOfAny($script:JsonSpecialChars) -lt 0 -and -not $script:JsonCtrlRegex.IsMatch($Text)) {
            [void]$Sb.Append($Text)
        } else {
            $escaped = $Text.Replace('\', '\\').Replace('"', '\"').Replace("`b", '\b').Replace("`f", '\f').Replace("`n", '\n').Replace("`r", '\r').Replace("`t", '\t')
            if ($script:JsonCtrlRegex.IsMatch($escaped)) {
                foreach ($ch in $escaped.ToCharArray()) {
                    $code = [int][char]$ch
                    if ($code -lt 32) {
                        [void]$Sb.Append('\u')
                        [void]$Sb.Append($code.ToString('x4'))
                    } else {
                        [void]$Sb.Append($ch)
                    }
                }
            } else {
                [void]$Sb.Append($escaped)
            }
        }
    }
    [void]$Sb.Append('"')
}

function Write-JsonValue {
    param(
        [System.Text.StringBuilder]$Sb,
        $Value,
        [int]$Depth = 0
    )
    if ($null -eq $Value -or $Value -is [System.DBNull] -or $Depth -gt 64) {
        [void]$Sb.Append('null')
        return
    }
    if ($Value -is [string]) {
        Append-JsonString -Sb $Sb -Text $Value
        return
    }
    if ($Value -is [char]) {
        Append-JsonString -Sb $Sb -Text ([string]$Value)
        return
    }
    if ($Value -is [bool]) {
        if ($Value) { [void]$Sb.Append('true') } else { [void]$Sb.Append('false') }
        return
    }
    if ($Value -is [DateTime]) {
        Append-JsonString -Sb $Sb -Text ($Value.ToUniversalTime().ToString('o', [System.Globalization.CultureInfo]::InvariantCulture))
        return
    }
    if ($Value -is [Enum]) {
        Append-JsonString -Sb $Sb -Text ([string]$Value)
        return
    }
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [decimal] -or $Value -is [byte] -or $Value -is [sbyte] -or $Value -is [int16] -or $Value -is [uint16] -or $Value -is [uint32] -or $Value -is [uint64]) {
        [void]$Sb.Append($Value.ToString([System.Globalization.CultureInfo]::InvariantCulture))
        return
    }
    if ($Value -is [double] -or $Value -is [float]) {
        $dbl = [double]$Value
        if ([double]::IsNaN($dbl) -or [double]::IsInfinity($dbl)) {
            [void]$Sb.Append('null')
        } else {
            [void]$Sb.Append($dbl.ToString('R', [System.Globalization.CultureInfo]::InvariantCulture))
        }
        return
    }
    if ($Value -is [System.Collections.IDictionary]) {
        [void]$Sb.Append('{')
        $first = $true
        foreach ($k in $Value.psbase.Keys) {
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            Append-JsonString -Sb $Sb -Text ([string]$k)
            [void]$Sb.Append(':')
            Write-JsonValue -Sb $Sb -Value $Value[$k] -Depth ($Depth + 1)
        }
        [void]$Sb.Append('}')
        return
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        [void]$Sb.Append('[')
        $first = $true
        foreach ($item in $Value) {
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            Write-JsonValue -Sb $Sb -Value $item -Depth ($Depth + 1)
        }
        [void]$Sb.Append(']')
        return
    }
    if ($Value -is [System.Management.Automation.PSCustomObject]) {
        [void]$Sb.Append('{')
        $first = $true
        foreach ($prop in $Value.PSObject.Properties) {
            if ($prop -is [System.Management.Automation.PSParameterizedProperty]) { continue }
            if (-not $prop.IsGettable) { continue }
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            Append-JsonString -Sb $Sb -Text ([string]$prop.Name)
            [void]$Sb.Append(':')
            $pv = $null
            try { $pv = $prop.Value } catch {}
            Write-JsonValue -Sb $Sb -Value $pv -Depth ($Depth + 1)
        }
        [void]$Sb.Append('}')
        return
    }
    Append-JsonString -Sb $Sb -Text ([string]$Value)
}

function ConvertTo-SafeJson {
    param($Value)
    $sb = New-Object System.Text.StringBuilder
    Write-JsonValue -Sb $sb -Value $Value -Depth 0
    return $sb.ToString()
}

function Read-Utf8Text {
    param([string]$FilePath)
    return [System.IO.File]::ReadAllText($FilePath, $script:Utf8NoBom)
}

function Write-AtomicUtf8Text {
    param([string]$TargetPath, [string]$Content)
    $dir = [System.IO.Path]::GetDirectoryName($TargetPath)
    if (-not [System.IO.Directory]::Exists($dir)) {
        [void][System.IO.Directory]::CreateDirectory($dir)
    }
    $tmp = [System.IO.Path]::Combine($dir, ".tmp_$([Guid]::NewGuid().ToString('N').Substring(0,8)).tmp")
    [System.IO.File]::WriteAllText($tmp, $Content, $script:Utf8NoBom)
    if ([System.IO.File]::Exists($TargetPath)) {
        [System.IO.File]::Copy($tmp, $TargetPath, $true)
        [System.IO.File]::Delete($tmp)
    } else {
        [System.IO.File]::Move($tmp, $TargetPath)
    }
}

function Write-AtomicBytes {
    param([string]$TargetPath, [byte[]]$Bytes)
    $dir = [System.IO.Path]::GetDirectoryName($TargetPath)
    if (-not [System.IO.Directory]::Exists($dir)) {
        [void][System.IO.Directory]::CreateDirectory($dir)
    }
    $tmp = [System.IO.Path]::Combine($dir, ".tmp_$([Guid]::NewGuid().ToString('N').Substring(0,8)).tmp")
    [System.IO.File]::WriteAllBytes($tmp, $Bytes)
    if ([System.IO.File]::Exists($TargetPath)) {
        [System.IO.File]::Copy($tmp, $TargetPath, $true)
        [System.IO.File]::Delete($tmp)
    } else {
        [System.IO.File]::Move($tmp, $TargetPath)
    }
}

function New-EmptyCatalogState {
    param([string]$CatalogId = 'default', [string]$CatalogName = 'UCLAssets Shared Catalog')
    $cats = New-Object System.Collections.ArrayList
    [void]$cats.Add(@{ id = 'cat-specs'; name = 'Specifications'; order = 0 })
    [void]$cats.Add(@{ id = 'cat-details'; name = 'Details'; order = 1 })
    [void]$cats.Add(@{ id = 'cat-install'; name = 'Installation Guides'; order = 2 })
    [void]$cats.Add(@{ id = 'cat-schedules'; name = 'Schedules'; order = 3 })
    return @{
        schemaVersion     = 1
        catalogId         = $CatalogId
        catalogName       = $CatalogName
        channels          = @{}
        channelGroups     = @{}
        items             = @{}
        comments          = @{}
        palettes          = @{}
        relatedCategories = $cats
        relatedLinks      = @{}
        streamRules       = @{}
    }
}

function Ensure-Hashtable {
    param($Obj)
    if ($Obj -is [System.Collections.IDictionary]) { return $Obj }
    return @{}
}

function Ensure-ArrayList {
    param($Obj)
    $list = New-Object System.Collections.ArrayList
    if ($null -eq $Obj) { return ,$list }
    if ($Obj -is [System.Collections.IEnumerable] -and -not ($Obj -is [string]) -and -not ($Obj -is [System.Collections.IDictionary])) {
        foreach ($x in $Obj) { [void]$list.Add($x) }
    } else {
        [void]$list.Add($Obj)
    }
    return ,$list
}

function Normalize-TagMap {
    param($Tags)
    $out = @{}
    if (-not ($Tags -is [System.Collections.IDictionary])) { return $out }
    foreach ($k in $Tags.psbase.Keys) {
        $cleanKey = ([string]$k).Trim()
        if ([string]::IsNullOrEmpty($cleanKey)) { continue }
        $vals = Ensure-ArrayList $Tags[$k]
        $dedup = New-Object System.Collections.ArrayList
        $seen = @{}
        foreach ($v in $vals) {
            $cv = ([string]$v).Trim()
            if ([string]::IsNullOrEmpty($cv)) { continue }
            $low = $cv.ToLowerInvariant()
            if (-not $seen.ContainsKey($low)) {
                $seen[$low] = $true
                [void]$dedup.Add($cv)
            }
        }
        if ($dedup.Count -gt 0) {
            $out[$cleanKey] = $dedup
        }
    }
    return $out
}

function Normalize-ChannelObject {
    param($Channel, [string]$FallbackTs = '')
    if (-not ($Channel -is [System.Collections.IDictionary])) { return }
    $Channel['groupIds'] = Ensure-ArrayList $Channel['groupIds']
    $Channel['tagOrder'] = Ensure-ArrayList $Channel['tagOrder']
    $Channel['hiddenTagKeys'] = Ensure-ArrayList $Channel['hiddenTagKeys']
    if (-not $Channel['autoTagProfile']) { $Channel['autoTagProfile'] = 'general' }
    $kcc = Ensure-Hashtable $Channel['keyCardConfig']
    $Channel['keyCardConfig'] = @{
        enabled        = [bool]$kcc['enabled']
        layout         = $(if ([string]$kcc['layout'] -eq 'banner') { 'banner' } else { 'grid' })
        keys           = (Ensure-ArrayList $kcc['keys'])
        valueOverrides = (Ensure-Hashtable $kcc['valueOverrides'])
    }
    if ($FallbackTs) {
        if (-not $Channel['createdAt']) { $Channel['createdAt'] = $FallbackTs }
        if (-not $Channel['updatedAt']) { $Channel['updatedAt'] = $FallbackTs }
    }
}

function Invoke-ApplyCatalogOp {
    param($State, $Op)
    $type = [string]$Op['type']
    $payload = Ensure-Hashtable $Op['payload']
    $ts = if ($Op['timestamp']) { [string]$Op['timestamp'] } else { [DateTime]::UtcNow.ToString('o') }

    switch ($type) {
        'CHANNEL_UPSERT' {
            $ch = Ensure-Hashtable $payload['channel']
            if (-not $ch['id']) { return }
            Normalize-ChannelObject -Channel $ch -FallbackTs $ts
            $State['channels'][[string]$ch['id']] = $ch
        }
        'CHANNEL_DELETE' {
            $cid = [string]$payload['channelId']
            if (-not $cid -or -not $State['channels'].ContainsKey($cid)) { return }
            $State['channels'].Remove($cid)
            $deletedIds = @{}
            foreach ($iid in @($State['items'].psbase.Keys)) {
                if ([string]$State['items'][$iid]['channelId'] -eq $cid) {
                    $deletedIds[$iid] = $true
                    $State['items'].Remove($iid)
                    $State['comments'].Remove($iid)
                }
            }
            foreach ($lid in @($State['relatedLinks'].psbase.Keys)) {
                $lnk = $State['relatedLinks'][$lid]
                if ($deletedIds.ContainsKey([string]$lnk['sourceItemId']) -or $deletedIds.ContainsKey([string]$lnk['targetItemId'])) {
                    $State['relatedLinks'].Remove($lid)
                }
            }
            foreach ($palId in @($State['palettes'].psbase.Keys)) {
                $pal = $State['palettes'][$palId]
                $kept = New-Object System.Collections.ArrayList
                foreach ($x in (Ensure-ArrayList $pal['itemIds'])) {
                    if (-not $deletedIds.ContainsKey([string]$x)) { [void]$kept.Add($x) }
                }
                $pal['itemIds'] = $kept
            }
            foreach ($rid in @($State['streamRules'].psbase.Keys)) {
                if ([string]$State['streamRules'][$rid]['channelId'] -eq $cid) {
                    $State['streamRules'].Remove($rid)
                }
            }
        }
        'CHANNEL_GROUP_UPSERT' {
            $grp = Ensure-Hashtable $payload['group']
            if (-not $grp['id']) { return }
            if (-not $grp['createdAt']) { $grp['createdAt'] = $ts }
            $State['channelGroups'][[string]$grp['id']] = $grp
        }
        'CHANNEL_GROUP_DELETE' {
            $gid = [string]$payload['groupId']
            if (-not $gid) { return }
            $State['channelGroups'].Remove($gid)
            foreach ($cid in @($State['channels'].psbase.Keys)) {
                $ch = $State['channels'][$cid]
                $next = New-Object System.Collections.ArrayList
                foreach ($g in (Ensure-ArrayList $ch['groupIds'])) {
                    if ([string]$g -ne $gid) { [void]$next.Add($g) }
                }
                $ch['groupIds'] = $next
            }
        }
        'ITEMS_UPSERT' {
            $items = Ensure-ArrayList $payload['items']
            foreach ($rawItem in $items) {
                $item = Ensure-Hashtable $rawItem
                if (-not $item['id']) { continue }
                if ([string]$item['itemType'] -ne 'url') { $item['itemType'] = 'file' }
                $item['tags'] = Normalize-TagMap $item['tags']
                if ($item.ContainsKey('autoAppliedTags') -and $null -ne $item['autoAppliedTags']) {
                    $item['autoAppliedTags'] = Normalize-TagMap $item['autoAppliedTags']
                }
                if ($item.ContainsKey('suppressedAutoTags') -and $null -ne $item['suppressedAutoTags']) {
                    $item['suppressedAutoTags'] = Normalize-TagMap $item['suppressedAutoTags']
                }
                if (-not $item['metadata']) { $item['metadata'] = @{} }
                if (-not $item['createdAt']) { $item['createdAt'] = $ts }
                if (-not $item['updatedAt']) { $item['updatedAt'] = $ts }
                $State['items'][[string]$item['id']] = $item
            }
        }
        'ITEMS_DELETE' {
            $removeMap = @{}
            foreach ($id in (Ensure-ArrayList $payload['itemIds'])) {
                $sid = [string]$id
                $removeMap[$sid] = $true
                $State['items'].Remove($sid)
                $State['comments'].Remove($sid)
            }
            foreach ($lid in @($State['relatedLinks'].psbase.Keys)) {
                $lnk = $State['relatedLinks'][$lid]
                if ($removeMap.ContainsKey([string]$lnk['sourceItemId']) -or $removeMap.ContainsKey([string]$lnk['targetItemId'])) {
                    $State['relatedLinks'].Remove($lid)
                }
            }
            foreach ($palId in @($State['palettes'].psbase.Keys)) {
                $pal = $State['palettes'][$palId]
                $kept = New-Object System.Collections.ArrayList
                foreach ($x in (Ensure-ArrayList $pal['itemIds'])) {
                    if (-not $removeMap.ContainsKey([string]$x)) { [void]$kept.Add($x) }
                }
                $pal['itemIds'] = $kept
            }
        }
        'ITEM_PATCH' {
            $iid = [string]$payload['itemId']
            if (-not $State['items'].ContainsKey($iid)) { return }
            $existing = $State['items'][$iid]
            $patch = Ensure-Hashtable $payload['patch']
            foreach ($pk in $patch.psbase.Keys) {
                if ($pk -eq 'id') { continue }
                elseif ($pk -eq 'tags') { $existing['tags'] = Normalize-TagMap $patch['tags'] }
                elseif ($pk -eq 'autoAppliedTags') { $existing['autoAppliedTags'] = Normalize-TagMap $patch['autoAppliedTags'] }
                elseif ($pk -eq 'suppressedAutoTags') { $existing['suppressedAutoTags'] = Normalize-TagMap $patch['suppressedAutoTags'] }
                elseif ($pk -eq 'metadata') {
                    $meta = Ensure-Hashtable $existing['metadata']
                    $pm = Ensure-Hashtable $patch['metadata']
                    foreach ($mk in $pm.psbase.Keys) { $meta[$mk] = $pm[$mk] }
                    $existing['metadata'] = $meta
                }
                else { $existing[$pk] = $patch[$pk] }
            }
            $existing['updatedAt'] = $ts
        }
        'TAGS_BULK_APPLY' {
            foreach ($uRaw in (Ensure-ArrayList $payload['updates'])) {
                $u = Ensure-Hashtable $uRaw
                $iid = [string]$u['itemId']
                if ($State['items'].ContainsKey($iid)) {
                    $State['items'][$iid]['tags'] = Normalize-TagMap $u['tags']
                    $State['items'][$iid]['updatedAt'] = $ts
                }
            }
        }
        'COMMENT_ADD' {
            $c = Ensure-Hashtable $payload['comment']
            if (-not $c['id'] -or -not $c['itemId']) { return }
            $iid = [string]$c['itemId']
            $list = Ensure-ArrayList $State['comments'][$iid]
            $dup = $false
            foreach ($ex in $list) { if ([string]$ex['id'] -eq [string]$c['id']) { $dup = $true; break } }
            if (-not $dup) {
                [void]$list.Add($c)
                $State['comments'][$iid] = $list
            }
        }
        'COMMENT_DELETE' {
            $iid = [string]$payload['itemId']
            $cid = [string]$payload['commentId']
            if ($State['comments'].ContainsKey($iid)) {
                $next = New-Object System.Collections.ArrayList
                foreach ($c in (Ensure-ArrayList $State['comments'][$iid])) {
                    if ([string]$c['id'] -ne $cid) { [void]$next.Add($c) }
                }
                $State['comments'][$iid] = $next
            }
        }
        'PALETTE_UPSERT' {
            $pal = Ensure-Hashtable $payload['palette']
            if (-not $pal['id']) { return }
            $pal['scope'] = 'shared'
            $ids = New-Object System.Collections.ArrayList
            $seen = @{}
            foreach ($x in (Ensure-ArrayList $pal['itemIds'])) {
                $sx = [string]$x
                if (-not $seen.ContainsKey($sx) -and $ids.Count -lt 200) {
                    $seen[$sx] = $true
                    [void]$ids.Add($sx)
                }
            }
            $pal['itemIds'] = $ids
            if (-not $pal['createdAt']) { $pal['createdAt'] = $ts }
            if (-not $pal['updatedAt']) { $pal['updatedAt'] = $ts }
            $State['palettes'][[string]$pal['id']] = $pal
        }
        'PALETTE_ITEMS_UPDATE' {
            $palId = [string]$payload['paletteId']
            if (-not $State['palettes'].ContainsKey($palId)) { return }
            $pal = $State['palettes'][$palId]
            $removeSet = @{}
            foreach ($r in (Ensure-ArrayList $payload['removeIds'])) { $removeSet[[string]$r] = $true }
            $nextIds = New-Object System.Collections.ArrayList
            $seen = @{}
            if ($payload.ContainsKey('itemIds') -and $null -ne $payload['itemIds']) {
                foreach ($x in (Ensure-ArrayList $payload['itemIds'])) {
                    $sx = [string]$x
                    if (-not $seen.ContainsKey($sx) -and $nextIds.Count -lt 200) {
                        $seen[$sx] = $true; [void]$nextIds.Add($sx)
                    }
                }
            } else {
                foreach ($x in (Ensure-ArrayList $pal['itemIds'])) {
                    $sx = [string]$x
                    if (-not $removeSet.ContainsKey($sx) -and -not $seen.ContainsKey($sx) -and $nextIds.Count -lt 200) {
                        $seen[$sx] = $true; [void]$nextIds.Add($sx)
                    }
                }
                foreach ($a in (Ensure-ArrayList $payload['addIds'])) {
                    $sa = [string]$a
                    if ($State['items'].ContainsKey($sa) -and -not $seen.ContainsKey($sa) -and $nextIds.Count -lt 200) {
                        $seen[$sa] = $true; [void]$nextIds.Add($sa)
                    }
                }
            }
            $pal['itemIds'] = $nextIds
            $pal['updatedAt'] = $ts
        }
        'PALETTE_DELETE' {
            $palId = [string]$payload['paletteId']
            if ($palId) { $State['palettes'].Remove($palId) }
        }
        'RELATED_CATEGORY_UPSERT' {
            $cat = Ensure-Hashtable $payload['category']
            if (-not $cat['id'] -or -not $cat['name']) { return }
            $next = New-Object System.Collections.ArrayList
            foreach ($c in (Ensure-ArrayList $State['relatedCategories'])) {
                if ([string]$c['id'] -ne [string]$cat['id']) { [void]$next.Add($c) }
            }
            [void]$next.Add($cat)
            $sorted = $next | Sort-Object { [int]$_['order'] }
            $out = New-Object System.Collections.ArrayList
            foreach ($s in $sorted) { [void]$out.Add($s) }
            $State['relatedCategories'] = $out
        }
        'RELATED_CATEGORY_DELETE' {
            $cid = [string]$payload['categoryId']
            $next = New-Object System.Collections.ArrayList
            foreach ($c in (Ensure-ArrayList $State['relatedCategories'])) {
                if ([string]$c['id'] -ne $cid) { [void]$next.Add($c) }
            }
            $State['relatedCategories'] = $next
        }
        'RELATED_LINK_UPSERT' {
            $lnk = Ensure-Hashtable $payload['link']
            if (-not $lnk['id'] -or -not $lnk['sourceItemId'] -or -not $lnk['targetItemId']) { return }
            if ([string]$lnk['sourceItemId'] -eq [string]$lnk['targetItemId']) { return }
            if (-not $lnk['createdAt']) { $lnk['createdAt'] = $ts }
            $State['relatedLinks'][[string]$lnk['id']] = $lnk
        }
        'RELATED_LINK_DELETE' {
            $lid = [string]$payload['linkId']
            if ($lid) { $State['relatedLinks'].Remove($lid) }
        }
        'STREAM_RULE_UPSERT' {
            $rule = Ensure-Hashtable $payload['rule']
            if (-not $rule['id']) { return }
            $State['streamRules'][[string]$rule['id']] = $rule
        }
        'STREAM_RULE_DELETE' {
            $rid = [string]$payload['ruleId']
            if ($rid) { $State['streamRules'].Remove($rid) }
        }
        'STATUS_BULK_UPDATE' {
            foreach ($uRaw in (Ensure-ArrayList $payload['updates'])) {
                $u = Ensure-Hashtable $uRaw
                $iid = [string]$u['itemId']
                if ($State['items'].ContainsKey($iid)) {
                    $State['items'][$iid]['status'] = [string]$u['status']
                    $State['items'][$iid]['updatedAt'] = $ts
                }
            }
        }
        'PATHS_BULK_REPLACE' {
            foreach ($uRaw in (Ensure-ArrayList $payload['updates'])) {
                $u = Ensure-Hashtable $uRaw
                $iid = [string]$u['itemId']
                if ($State['items'].ContainsKey($iid)) {
                    $it = $State['items'][$iid]
                    if ($u.ContainsKey('newPath') -and $null -ne $u['newPath']) {
                        $it['filePath'] = [string]$u['newPath']
                    }
                    if ($u['status']) { $it['status'] = [string]$u['status'] }
                    if ($u.ContainsKey('sidecarPath') -or $u.ContainsKey('sidecarPdfPath')) {
                        $meta = Ensure-Hashtable $it['metadata']
                        if ($u.ContainsKey('sidecarPath') -and $null -ne $u['sidecarPath']) {
                            $meta['sidecarPath'] = [string]$u['sidecarPath']
                        }
                        if ($u.ContainsKey('sidecarPdfPath') -and $null -ne $u['sidecarPdfPath']) {
                            $meta['sidecarPdfPath'] = [string]$u['sidecarPdfPath']
                        }
                        $it['metadata'] = $meta
                    }
                    $it['updatedAt'] = $ts
                }
            }
            if ($payload.ContainsKey('streamRuleUpdates')) {
                foreach ($ruRaw in (Ensure-ArrayList $payload['streamRuleUpdates'])) {
                    $ru = Ensure-Hashtable $ruRaw
                    $rid = [string]$ru['ruleId']
                    $rp = [string]$ru['rootPath']
                    if ($rid -and $rp -and $State['streamRules'].ContainsKey($rid)) {
                        $State['streamRules'][$rid]['rootPath'] = $rp
                    }
                }
            }
        }
    }
}

function Test-DirectoryWritable {
    param([string]$Dir)
    $probe = [System.IO.Path]::Combine($Dir, ".uclassets_probe_$([Guid]::NewGuid().ToString('N').Substring(0,8))")
    try {
        [System.IO.File]::WriteAllText($probe, 'ok', $script:Utf8NoBom)
        [System.IO.File]::Delete($probe)
        return $true
    } catch {
        try { if ([System.IO.File]::Exists($probe)) { [System.IO.File]::Delete($probe) } } catch {}
        return $false
    }
}

function Find-SeedConfigInfo {
    param([string]$AppRoot)
    $seedCandidates = @(
        [System.IO.Path]::Combine($AppRoot, 'uclassets.config.json'),
        [System.IO.Path]::Combine($AppRoot, 'windows', 'uclassets.config.json'),
        [System.IO.Path]::Combine($AppRoot, 'app', 'uclassets.config.json')
    )
    foreach ($seedFile in $seedCandidates) {
        if ([System.IO.File]::Exists($seedFile)) {
            try {
                $seed = ConvertFrom-SafeJson (Read-Utf8Text $seedFile)
                if ($seed -is [System.Collections.IDictionary]) {
                    return @{
                        seedFile = $seedFile
                        seedDir  = [System.IO.Path]::GetDirectoryName($seedFile)
                        seed     = $seed
                    }
                }
            } catch {}
        }
    }
    return $null
}

function New-CatalogStoreContext {
    param([string]$AppRoot)

    $seedInfo = Find-SeedConfigInfo -AppRoot $AppRoot
    $portableMode = $false
    if ($null -ne $seedInfo -and ($seedInfo['seed']['portable'] -eq $true)) {
        $portableMode = $true
        $rawDataDir = if ($seedInfo['seed']['portableDataDir']) { [string]$seedInfo['seed']['portableDataDir'] } else { '.uclassets-local' }
        $localBase = Resolve-ConfigRelativePath -RawPath $rawDataDir -BaseDir ([string]$seedInfo['seedDir'])
    } else {
        $localBase = if ($env:UCLASSETS_CONFIG_DIR) { $env:UCLASSETS_CONFIG_DIR }
                     elseif ($env:LOCALAPPDATA) { [System.IO.Path]::Combine($env:LOCALAPPDATA, 'UCLAssets') }
                     else { [System.IO.Path]::Combine($HOME, 'AppData', 'Local', 'UCLAssets') }
    }

    [void][System.IO.Directory]::CreateDirectory($localBase)
    $configFile = [System.IO.Path]::Combine($localBase, 'config.json')
    $personalFile = [System.IO.Path]::Combine($localBase, 'personal_palettes.json')
    $defaultCache = [System.IO.Path]::Combine($localBase, 'cache')

    $cfg = @{
        sharedCatalogPath = $null
        localCacheDir     = $defaultCache
        theme             = 'dark'
        showTooltips      = $true
        recentCatalogs    = (New-Object System.Collections.ArrayList)
        portableMode      = $portableMode
    }

    if ([System.IO.File]::Exists($configFile)) {
        try {
            $loaded = ConvertFrom-SafeJson (Read-Utf8Text $configFile)
            if ($loaded['sharedCatalogPath']) { $cfg['sharedCatalogPath'] = [string]$loaded['sharedCatalogPath'] }
            if (-not $portableMode -and $loaded['localCacheDir']) { $cfg['localCacheDir'] = [string]$loaded['localCacheDir'] }
            if ($loaded['theme'] -eq 'light') { $cfg['theme'] = 'light' }
            if ($loaded.ContainsKey('showTooltips')) { $cfg['showTooltips'] = [bool]$loaded['showTooltips'] }
            if ($loaded['recentCatalogs']) { $cfg['recentCatalogs'] = Ensure-ArrayList $loaded['recentCatalogs'] }
        } catch {}
    }

    if ($null -ne $seedInfo -and $seedInfo['seed']['sharedCatalogPath']) {
        $seedCat = Resolve-ConfigRelativePath -RawPath ([string]$seedInfo['seed']['sharedCatalogPath']) -BaseDir ([string]$seedInfo['seedDir'])
        if ($portableMode) {
            $cfg['sharedCatalogPath'] = $seedCat
        } elseif (-not $cfg['sharedCatalogPath']) {
            $cfg['sharedCatalogPath'] = $seedCat
        }
    }

    [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::Combine($cfg['localCacheDir'], 'thumbs'))
    Write-AtomicUtf8Text $configFile (ConvertTo-SafeJson $cfg)

    $ctx = @{
        AppRoot              = $AppRoot
        PortableMode         = $portableMode
        ConfigDir            = $localBase
        ConfigFile           = $configFile
        PersonalPalettesFile = $personalFile
        Config               = $cfg
        CatalogPath          = $null
        Connected            = $false
        ReadOnly             = $false
        Revision             = 0
        OpCount              = 0
        LastSyncedAt         = [DateTime]::UtcNow.ToString('o')
        LastError            = $null
        RawState             = (New-EmptyCatalogState)
        State                = (New-EmptyCatalogState)
        SnapshotState        = (New-EmptyCatalogState)
        SnapshotAppliedOpIds = @{}
        AppliedOpIds         = @{}
        ProcessedFiles       = @{}
        LastFilenameApplied  = ''
        LastSnapshotSig      = ''
        DragTrayItemIds      = (New-Object System.Collections.ArrayList)
    }

    if ($cfg['sharedCatalogPath']) {
        try {
            Connect-CatalogStore -Ctx $ctx -TargetPath $cfg['sharedCatalogPath'] -CreateIfMissing $false | Out-Null
        } catch {
            $ctx.LastError = $_.Exception.Message
            $ctx.Connected = $false
        }
    }

    return $ctx
}

function Write-PortableConfigFile {
    param(
        $Ctx,
        [string]$PortableDataDir = ''
    )
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) {
        throw 'Connect to a catalog before creating a portable uclassets.config.json.'
    }
    $relCatalog = Get-PortableRelativeDir -FromDir ([string]$Ctx.AppRoot) -TargetDir ([string]$Ctx.CatalogPath)
    if (-not $relCatalog) {
        throw "App folder ($($Ctx.AppRoot)) and catalog ($($Ctx.CatalogPath)) are on different drives or network shares. Copy the UCLAssets folder onto the same portable drive as your catalog first."
    }
    $dataDir = if ([string]::IsNullOrWhiteSpace($PortableDataDir)) { '.\.uclassets-local' } else { $PortableDataDir.Trim() }
    $cfgPath = [System.IO.Path]::Combine([string]$Ctx.AppRoot, 'uclassets.config.json')
    $payload = @{
        portable          = $true
        sharedCatalogPath = $relCatalog
        portableDataDir   = $dataDir
    }
    Write-AtomicUtf8Text $cfgPath (ConvertTo-SafeJson $payload)
    $Ctx.PortableMode = $true
    $Ctx.Config['portableMode'] = $true
    return @{
        ok                = $true
        configPath        = $cfgPath
        sharedCatalogPath = $relCatalog
        portableDataDir   = $dataDir
    }
}

function Test-CatalogPathInfo {
    param([string]$RawPath)
    $cleanPath = if ($null -eq $RawPath) { '' } else { Resolve-MappedDriveToUnc ($RawPath.Trim().Trim('"')) }
    if ([string]::IsNullOrWhiteSpace($cleanPath)) {
        return @{ valid = $false; exists = $false; initialized = $false; writable = $false; error = 'Path is empty.' }
    }
    $target = [System.IO.Path]::GetFullPath($cleanPath)
    $exists = [System.IO.Directory]::Exists($target)
    if (-not $exists) {
        $parent = [System.IO.Path]::GetDirectoryName($target)
        $pExists = $parent -and [System.IO.Directory]::Exists($parent)
        $pWrite = if ($pExists) { Test-DirectoryWritable $parent } else { $false }
        return @{
            valid       = $pWrite
            exists      = $false
            initialized = $false
            writable    = $pWrite
            error       = $(if ($pWrite) { $null } else { 'Folder does not exist and parent directory is not writable.' })
        }
    }

    $metaPath = [System.IO.Path]::Combine($target, 'catalog.meta.json')
    $opsDir = [System.IO.Path]::Combine($target, 'ops')
    $initialized = ([System.IO.File]::Exists($metaPath) -and [System.IO.Directory]::Exists($opsDir))
    $catName = $null
    if ([System.IO.File]::Exists($metaPath)) {
        try {
            $m = ConvertFrom-SafeJson (Read-Utf8Text $metaPath)
            $catName = $m['catalogName']
        } catch {}
    }
    $probeDir = if ($initialized) { $opsDir } else { $target }
    $writable = Test-DirectoryWritable $probeDir
    return @{
        valid       = $true
        exists      = $true
        initialized = $initialized
        writable    = $writable
        catalogName = $catName
    }
}

function Connect-CatalogStore {
    param(
        $Ctx,
        [string]$TargetPath,
        [bool]$CreateIfMissing = $true,
        [string]$CatalogName = 'UCLAssets Shared Catalog'
    )
    $cleanTarget = if ($null -eq $TargetPath) { '' } else { Resolve-MappedDriveToUnc ($TargetPath.Trim().Trim('"')) }
    if ([string]::IsNullOrWhiteSpace($cleanTarget)) { throw 'Catalog folder path is empty.' }
    $resolved = [System.IO.Path]::GetFullPath($cleanTarget)
    $metaFile = [System.IO.Path]::Combine($resolved, 'catalog.meta.json')
    $opsDir = [System.IO.Path]::Combine($resolved, 'ops')
    $thumbsDir = [System.IO.Path]::Combine($resolved, 'thumbs')
    $locksDir = [System.IO.Path]::Combine($resolved, 'locks')

    if (-not [System.IO.Directory]::Exists($resolved)) {
        if (-not $CreateIfMissing) { throw "Catalog folder does not exist: $resolved" }
        [void][System.IO.Directory]::CreateDirectory($resolved)
    }

    $alreadyInit = ([System.IO.File]::Exists($metaFile) -and [System.IO.Directory]::Exists($opsDir))
    if (-not $alreadyInit) {
        if (-not $CreateIfMissing) { throw "Folder is not an initialized UCLAssets catalog: $resolved" }
        [void][System.IO.Directory]::CreateDirectory($opsDir)
        [void][System.IO.Directory]::CreateDirectory($thumbsDir)
        [void][System.IO.Directory]::CreateDirectory($locksDir)
        $catId = [Guid]::NewGuid().ToString()
        $meta = @{
            schemaVersion = 1
            catalogId     = $catId
            catalogName   = $CatalogName
            createdAt     = [DateTime]::UtcNow.ToString('o')
        }
        Write-AtomicUtf8Text $metaFile (ConvertTo-SafeJson $meta)
        $snapFile = [System.IO.Path]::Combine($resolved, 'snapshot.json')
        if (-not [System.IO.File]::Exists($snapFile)) {
            $snap = @{
                schemaVersion = 1
                compactedAt   = [DateTime]::UtcNow.ToString('o')
                appliedOpIds  = (New-Object System.Collections.ArrayList)
                state         = (New-EmptyCatalogState -CatalogId $catId -CatalogName $CatalogName)
            }
            Write-AtomicUtf8Text $snapFile (ConvertTo-SafeJson $snap)
        }
    } else {
        try {
            if (-not [System.IO.Directory]::Exists($thumbsDir)) { [void][System.IO.Directory]::CreateDirectory($thumbsDir) }
            if (-not [System.IO.Directory]::Exists($locksDir)) { [void][System.IO.Directory]::CreateDirectory($locksDir) }
        } catch {}
    }

    $Ctx.CatalogPath = $resolved
    $Ctx.Connected = $true
    $Ctx.ReadOnly = -not (Test-DirectoryWritable $opsDir)
    $Ctx.LastError = $null
    $Ctx.LastSnapshotSig = ''
    $Ctx.ProcessedFiles = @{}
    $Ctx.AppliedOpIds = @{}
    $Ctx.LastFilenameApplied = ''

    $recents = New-Object System.Collections.ArrayList
    [void]$recents.Add($resolved)
    foreach ($r in (Ensure-ArrayList $Ctx.Config['recentCatalogs'])) {
        if ([string]$r -ne $resolved -and $recents.Count -lt 8) { [void]$recents.Add($r) }
    }
    $Ctx.Config['sharedCatalogPath'] = $resolved
    $Ctx.Config['recentCatalogs'] = $recents
    Write-AtomicUtf8Text $Ctx.ConfigFile (ConvertTo-SafeJson $Ctx.Config)

    Sync-CatalogStore -Ctx $Ctx -ForceReset $true | Out-Null
    return Get-CatalogStatus $Ctx
}

function Get-CatalogStatus {
    param($Ctx)
    $pStats = Get-PortabilityStats -RawState $Ctx.RawState
    return @{
        connected           = [bool]$Ctx.Connected
        catalogPath         = $Ctx.CatalogPath
        catalogName         = [string]$Ctx.State['catalogName']
        readOnly            = [bool]$Ctx.ReadOnly
        revision            = [int]$Ctx.Revision
        opCount             = [int]$Ctx.OpCount
        lastSyncedAt        = [string]$Ctx.LastSyncedAt
        error               = $Ctx.LastError
        portableMode        = [bool]$Ctx.PortableMode
        portableItems       = [int]$pStats['portableItems']
        absoluteItems       = [int]$pStats['absoluteItems']
        portableStreamRules = [int]$pStats['portableStreamRules']
        absoluteStreamRules = [int]$pStats['absoluteStreamRules']
    }
}

function Apply-OpFileIfUnseen {
    param($Ctx, [string]$OpsDir, [string]$FileName, [bool]$IncrementalHydrate = $false, $PreloadedOps = $null)
    $op = $null
    if ($PreloadedOps -is [System.Collections.IDictionary] -and $PreloadedOps.ContainsKey($FileName)) {
        $op = $PreloadedOps[$FileName]
    } else {
        $full = [System.IO.Path]::Combine($OpsDir, $FileName)
        try {
            $raw = Read-Utf8Text $full
        } catch {
            $Ctx.ProcessedFiles[$FileName] = $true
            return $false
        }
        try {
            $op = ConvertFrom-SafeJson $raw
        } catch {
            return $false
        }
    }
    $Ctx.ProcessedFiles[$FileName] = $true
    if ([string]::CompareOrdinal($FileName, $Ctx.LastFilenameApplied) -gt 0) {
        $Ctx.LastFilenameApplied = $FileName
    }
    $opId = [string]$op['opId']
    if (-not $opId -or $Ctx.AppliedOpIds.ContainsKey($opId)) { return $false }
    Invoke-ApplyCatalogOp -State $Ctx.RawState -Op $op
    if ($IncrementalHydrate) {
        $hydratedOp = ConvertTo-HydratedOp -Op $op -CatalogPath ([string]$Ctx.CatalogPath)
        Invoke-ApplyCatalogOp -State $Ctx.State -Op $hydratedOp
    }
    $Ctx.AppliedOpIds[$opId] = $true
    return $true
}

function Sync-CatalogStore {
    param($Ctx, [bool]$ForceReset = $false, $PreloadedOps = $null)
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) { return $false }

    $metaFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'catalog.meta.json')
    $snapFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'snapshot.json')
    $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')
    $changed = $ForceReset
    $didFullReset = $false

    $sig = 'none'
    if ([System.IO.File]::Exists($snapFile)) {
        $fi = New-Object System.IO.FileInfo($snapFile)
        $sig = "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
    }

    if ($ForceReset -or ($sig -ne $Ctx.LastSnapshotSig)) {
        if ([System.IO.File]::Exists($snapFile)) {
            try {
                $parsed = ConvertFrom-SafeJson (Read-Utf8Text $snapFile)
                if ($parsed['state']) {
                    $Ctx.SnapshotState = $parsed['state']
                    $Ctx.SnapshotAppliedOpIds = @{}
                    foreach ($oid in (Ensure-ArrayList $parsed['appliedOpIds'])) {
                        $Ctx.SnapshotAppliedOpIds[[string]$oid] = $true
                    }
                }
            } catch {}
        } else {
            $mName = 'UCLAssets Shared Catalog'
            $mId = 'default'
            if ([System.IO.File]::Exists($metaFile)) {
                try {
                    $m = ConvertFrom-SafeJson (Read-Utf8Text $metaFile)
                    if ($m['catalogName']) { $mName = [string]$m['catalogName'] }
                    if ($m['catalogId']) { $mId = [string]$m['catalogId'] }
                } catch {}
            }
            $Ctx.SnapshotState = New-EmptyCatalogState -CatalogId $mId -CatalogName $mName
            $Ctx.SnapshotAppliedOpIds = @{}
        }

        $Ctx.RawState = Copy-DeepCatalogValue $Ctx.SnapshotState
        $Ctx.AppliedOpIds = @{}
        foreach ($k in $Ctx.SnapshotAppliedOpIds.psbase.Keys) { $Ctx.AppliedOpIds[$k] = $true }
        $Ctx.ProcessedFiles = @{}
        $Ctx.LastFilenameApplied = ''
        $Ctx.LastSnapshotSig = $sig
        $changed = $true
        $didFullReset = $true
    }

    $opFiles = New-Object System.Collections.ArrayList
    if ([System.IO.Directory]::Exists($opsDir)) {
        $rawOpFiles = [System.IO.Directory]::GetFiles($opsDir, '*.json')
        if ($rawOpFiles.Length -gt 1) { [Array]::Sort($rawOpFiles, [System.StringComparer]::Ordinal) }
        foreach ($f in $rawOpFiles) {
            $name = [System.IO.Path]::GetFileName($f)
            if (-not $name.StartsWith('.tmp_')) { [void]$opFiles.Add($name) }
        }
    }
    $Ctx.OpCount = $opFiles.Count

    $needsReplay = $false
    $unseen = New-Object System.Collections.ArrayList
    foreach ($f in $opFiles) {
        if (-not $Ctx.ProcessedFiles.ContainsKey($f)) {
            [void]$unseen.Add($f)
            if ($Ctx.LastFilenameApplied -and ([string]::CompareOrdinal($f, $Ctx.LastFilenameApplied) -lt 0)) {
                $needsReplay = $true
            }
        }
    }

    if ($needsReplay) {
        $Ctx.RawState = Copy-DeepCatalogValue $Ctx.SnapshotState
        $Ctx.AppliedOpIds = @{}
        foreach ($k in $Ctx.SnapshotAppliedOpIds.psbase.Keys) { $Ctx.AppliedOpIds[$k] = $true }
        $Ctx.ProcessedFiles = @{}
        $Ctx.LastFilenameApplied = ''
        foreach ($f in $opFiles) {
            [void](Apply-OpFileIfUnseen -Ctx $Ctx -OpsDir $opsDir -FileName $f -IncrementalHydrate $false -PreloadedOps $PreloadedOps)
        }
        $changed = $true
        $didFullReset = $true
    } elseif ($unseen.Count -gt 0) {
        $incHydrate = (-not $didFullReset)
        foreach ($f in $unseen) {
            if (Apply-OpFileIfUnseen -Ctx $Ctx -OpsDir $opsDir -FileName $f -IncrementalHydrate $incHydrate -PreloadedOps $PreloadedOps) { $changed = $true }
        }
    }

    if ($changed -and ($Ctx.RawState['channels'] -is [System.Collections.IDictionary])) {
        foreach ($chObj in $Ctx.RawState['channels'].psbase.Values) {
            Normalize-ChannelObject -Channel $chObj
        }
        if (-not $didFullReset -and ($Ctx.State['channels'] -is [System.Collections.IDictionary])) {
            foreach ($chObj in $Ctx.State['channels'].psbase.Values) {
                Normalize-ChannelObject -Channel $chObj
            }
        }
    }

    $Ctx.LastSyncedAt = [DateTime]::UtcNow.ToString('o')
    if ($changed) {
        if ($didFullReset) {
            $Ctx.State = ConvertTo-HydratedState -RawState $Ctx.RawState -CatalogPath ([string]$Ctx.CatalogPath)
        }
        $Ctx.Revision += 1
    }
    return $changed
}

function ConvertTo-DehydratedOpPayload {
    param($Ctx, [string]$Type, $Payload)
    if (-not $Ctx.CatalogPath -or -not ($Payload -is [System.Collections.IDictionary])) { return $Payload }
    $catPath = [string]$Ctx.CatalogPath

    if ($Type -eq 'ITEMS_UPSERT' -and $Payload.ContainsKey('items')) {
        $cloned = Copy-ShallowDict $Payload
        $newItems = New-Object System.Collections.ArrayList
        foreach ($rawItem in (Ensure-ArrayList $Payload['items'])) {
            if (-not ($rawItem -is [System.Collections.IDictionary])) { continue }
            $item = Copy-ShallowDict $rawItem
            if ([string]$item['itemType'] -eq 'file') {
                $iid = [string]$item['id']
                $allowSib = $false
                if ($iid -and $Ctx.RawState['items'].ContainsKey($iid)) {
                    $exRawFp = [string]$Ctx.RawState['items'][$iid]['filePath']
                    if ((Test-IsPortableToken $exRawFp) -and $exRawFp.Contains('..')) { $allowSib = $true }
                }
                if ($item['filePath']) {
                    $item['filePath'] = ConvertTo-DehydratedPath -RawPath ([string]$item['filePath']) -CatalogPath $catPath -AllowSibling $allowSib
                }
                if ($item['metadata'] -is [System.Collections.IDictionary]) {
                    $hasSp = [bool]$item['metadata']['sidecarPath']
                    $hasSpp = [bool]$item['metadata']['sidecarPdfPath']
                    if ($hasSp -or $hasSpp) {
                        $mCopy = Copy-ShallowDict $item['metadata']
                        if ($hasSp) {
                            $mCopy['sidecarPath'] = ConvertTo-DehydratedPath -RawPath ([string]$mCopy['sidecarPath']) -CatalogPath $catPath -AllowSibling $allowSib
                        }
                        if ($hasSpp) {
                            $mCopy['sidecarPdfPath'] = ConvertTo-DehydratedPath -RawPath ([string]$mCopy['sidecarPdfPath']) -CatalogPath $catPath -AllowSibling $allowSib
                        }
                        $item['metadata'] = $mCopy
                    }
                }
            }
            [void]$newItems.Add($item)
        }
        $cloned['items'] = $newItems
        return $cloned
    }

    if ($Type -eq 'ITEM_PATCH' -and ($Payload['patch'] -is [System.Collections.IDictionary])) {
        $cloned = Copy-ShallowDict $Payload
        $iid = [string]$cloned['itemId']
        $allowSib = $false
        if ($iid -and $Ctx.RawState['items'].ContainsKey($iid)) {
            $exRawFp = [string]$Ctx.RawState['items'][$iid]['filePath']
            if ((Test-IsPortableToken $exRawFp) -and $exRawFp.Contains('..')) { $allowSib = $true }
        }
        $patch = Copy-ShallowDict $Payload['patch']
        if ($patch['filePath']) {
            $patch['filePath'] = ConvertTo-DehydratedPath -RawPath ([string]$patch['filePath']) -CatalogPath $catPath -AllowSibling $allowSib
        }
        if ($patch['metadata'] -is [System.Collections.IDictionary]) {
            $hasSp = [bool]$patch['metadata']['sidecarPath']
            $hasSpp = [bool]$patch['metadata']['sidecarPdfPath']
            if ($hasSp -or $hasSpp) {
                $mCopy = Copy-ShallowDict $patch['metadata']
                if ($hasSp) {
                    $mCopy['sidecarPath'] = ConvertTo-DehydratedPath -RawPath ([string]$mCopy['sidecarPath']) -CatalogPath $catPath -AllowSibling $allowSib
                }
                if ($hasSpp) {
                    $mCopy['sidecarPdfPath'] = ConvertTo-DehydratedPath -RawPath ([string]$mCopy['sidecarPdfPath']) -CatalogPath $catPath -AllowSibling $allowSib
                }
                $patch['metadata'] = $mCopy
            }
        }
        $cloned['patch'] = $patch
        return $cloned
    }

    if ($Type -eq 'STREAM_RULE_UPSERT' -and ($Payload['rule'] -is [System.Collections.IDictionary])) {
        $cloned = Copy-ShallowDict $Payload
        $rule = Copy-ShallowDict $Payload['rule']
        $rid = [string]$rule['id']
        $allowSib = $false
        if ($rid -and $Ctx.RawState['streamRules'].ContainsKey($rid)) {
            $exRawRp = [string]$Ctx.RawState['streamRules'][$rid]['rootPath']
            if ((Test-IsPortableToken $exRawRp) -and $exRawRp.Contains('..')) { $allowSib = $true }
        }
        if ($rule['rootPath']) {
            $rule['rootPath'] = ConvertTo-DehydratedPath -RawPath ([string]$rule['rootPath']) -CatalogPath $catPath -AllowSibling $allowSib
        }
        $cloned['rule'] = $rule
        return $cloned
    }

    if ($Type -eq 'PATHS_BULK_REPLACE') {
        $cloned = Copy-ShallowDict $Payload
        if ($Payload.ContainsKey('updates')) {
            $newUpdates = New-Object System.Collections.ArrayList
            foreach ($uRaw in (Ensure-ArrayList $Payload['updates'])) {
                if (-not ($uRaw -is [System.Collections.IDictionary])) { continue }
                $u = Copy-ShallowDict $uRaw
                if ($u.ContainsKey('newPath') -and $null -ne $u['newPath']) {
                    $u['newPath'] = ConvertTo-DehydratedPath -RawPath ([string]$u['newPath']) -CatalogPath $catPath -AllowSibling $false
                }
                if ($u.ContainsKey('sidecarPath') -and $null -ne $u['sidecarPath']) {
                    $u['sidecarPath'] = ConvertTo-DehydratedPath -RawPath ([string]$u['sidecarPath']) -CatalogPath $catPath -AllowSibling $false
                }
                if ($u.ContainsKey('sidecarPdfPath') -and $null -ne $u['sidecarPdfPath']) {
                    $u['sidecarPdfPath'] = ConvertTo-DehydratedPath -RawPath ([string]$u['sidecarPdfPath']) -CatalogPath $catPath -AllowSibling $false
                }
                [void]$newUpdates.Add($u)
            }
            $cloned['updates'] = $newUpdates
        }
        if ($Payload.ContainsKey('streamRuleUpdates')) {
            $newRuleUpdates = New-Object System.Collections.ArrayList
            foreach ($ruRaw in (Ensure-ArrayList $Payload['streamRuleUpdates'])) {
                if (-not ($ruRaw -is [System.Collections.IDictionary])) { continue }
                $ru = Copy-ShallowDict $ruRaw
                if ($ru['rootPath']) {
                    $ru['rootPath'] = ConvertTo-DehydratedPath -RawPath ([string]$ru['rootPath']) -CatalogPath $catPath -AllowSibling $false
                }
                [void]$newRuleUpdates.Add($ru)
            }
            $cloned['streamRuleUpdates'] = $newRuleUpdates
        }
        return $cloned
    }

    return $Payload
}

function Add-CatalogOp {
    param($Ctx, [string]$Type, $Payload, [string]$Author = $env:USERNAME, [bool]$SkipAutoCompact = $false)
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) { throw 'No shared catalog connected.' }
    if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
    if ([string]::IsNullOrWhiteSpace($Author)) { $Author = 'user' }

    $now = [DateTime]::UtcNow
    $msKey = $now.ToString('yyyyMMddTHHmmssfffZ')
    if ($Ctx['LastOpMsKey'] -eq $msKey) {
        $Ctx['SameMsSeq'] = [int]$Ctx['SameMsSeq'] + 1
    } else {
        $Ctx['LastOpMsKey'] = $msKey
        $Ctx['SameMsSeq'] = 0
    }
    $seqStr = ([int]$Ctx['SameMsSeq']).ToString('000000')

    $storedPayload = ConvertTo-DehydratedOpPayload -Ctx $Ctx -Type $Type -Payload $Payload
    $opId = [Guid]::NewGuid().ToString()
    $op = @{
        opId      = $opId
        timestamp = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        author    = $Author
        type      = $Type
        payload   = $storedPayload
    }

    $compactTs = $msKey
    $safeUser = ([regex]::Replace($Author, '[^a-zA-Z0-9_-]', '_'))
    if ($safeUser.Length -gt 24) { $safeUser = $safeUser.Substring(0, 24) }
    if (-not $safeUser) { $safeUser = 'user' }

    $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')
    [void][System.IO.Directory]::CreateDirectory($opsDir)
    $finalName = "${compactTs}_${seqStr}_${safeUser}_$($opId.Substring(0,8)).json"
    $tmpFile = [System.IO.Path]::Combine($opsDir, ".tmp_${opId}.json")
    $finalFile = [System.IO.Path]::Combine($opsDir, $finalName)

    [System.IO.File]::WriteAllText($tmpFile, (ConvertTo-SafeJson $op), $script:Utf8NoBom)
    [System.IO.File]::Move($tmpFile, $finalFile)

    Sync-CatalogStore -Ctx $Ctx -PreloadedOps @{ $finalName = $op } | Out-Null
    if (-not $SkipAutoCompact -and $Ctx.OpCount -gt $script:AutoCompactThreshold) {
        Invoke-CompactCatalog -Ctx $Ctx -Force $false | Out-Null
    }
    return $op
}

function Invoke-CompactCatalog {
    param($Ctx, [bool]$Force = $false)
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) { return @{ compacted = $false; compactedOps = 0; remainingOps = 0 } }
    if ($Ctx.ReadOnly) { return @{ compacted = $false; compactedOps = 0; remainingOps = $Ctx.OpCount } }

    $locksDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'locks')
    $lockFile = [System.IO.Path]::Combine($locksDir, 'compact.lock')
    [void][System.IO.Directory]::CreateDirectory($locksDir)

    $fs = $null
    try {
        $fs = [System.IO.File]::Open($lockFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $fs.Close()
    } catch {
        if ([System.IO.File]::Exists($lockFile)) {
            $fi = New-Object System.IO.FileInfo($lockFile)
            if (([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalMilliseconds -gt $script:LockStaleMs) {
                try { [System.IO.File]::Delete($lockFile) } catch {}
                try {
                    $fs = [System.IO.File]::Open($lockFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
                    $fs.Close()
                } catch {
                    return @{ compacted = $false; compactedOps = 0; remainingOps = $Ctx.OpCount; reason = 'locked' }
                }
            } else {
                return @{ compacted = $false; compactedOps = 0; remainingOps = $Ctx.OpCount; reason = 'locked' }
            }
        } else {
            return @{ compacted = $false; compactedOps = 0; remainingOps = $Ctx.OpCount; reason = 'lock_failed' }
        }
    }

    try {
        Sync-CatalogStore -Ctx $Ctx -ForceReset $true | Out-Null
        $snapFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'snapshot.json')
        $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')

        $appliedList = New-Object System.Collections.ArrayList
        foreach ($id in $Ctx.AppliedOpIds.psbase.Keys) { [void]$appliedList.Add($id) }

        $snap = @{
            schemaVersion = 1
            compactedAt   = [DateTime]::UtcNow.ToString('o')
            appliedOpIds  = $appliedList
            state         = $Ctx.RawState
        }
        Write-AtomicUtf8Text $snapFile (ConvertTo-SafeJson $snap)

        $graceMs = if ($Force) { 1000 } else { $script:OpGraceMs }
        $removed = 0
        $remaining = 0
        if ([System.IO.Directory]::Exists($opsDir)) {
            foreach ($f in [System.IO.Directory]::GetFiles($opsDir, '*.json')) {
                $name = [System.IO.Path]::GetFileName($f)
                if ($name.StartsWith('.tmp_')) { continue }
                $fi = New-Object System.IO.FileInfo($f)
                if (([DateTime]::UtcNow - $fi.LastWriteTimeUtc).TotalMilliseconds -ge $graceMs) {
                    try { [System.IO.File]::Delete($f); $removed++ } catch { $remaining++ }
                } else {
                    $remaining++
                }
            }
        }
        Sync-CatalogStore -Ctx $Ctx -ForceReset $true | Out-Null
        return @{ compacted = $true; compactedOps = $removed; remainingOps = $remaining }
    } finally {
        try { if ([System.IO.File]::Exists($lockFile)) { [System.IO.File]::Delete($lockFile) } } catch {}
    }
}

function Write-ContentAddressedBytes {
    param([string]$TargetPath, [byte[]]$Bytes)
    if ([System.IO.File]::Exists($TargetPath)) { return }
    $dir = [System.IO.Path]::GetDirectoryName($TargetPath)
    if (-not [System.IO.Directory]::Exists($dir)) {
        try { [void][System.IO.Directory]::CreateDirectory($dir) } catch {}
    }
    $tmp = [System.IO.Path]::Combine($dir, ".tmp_$([Guid]::NewGuid().ToString('N').Substring(0,8)).tmp")
    try {
        [System.IO.File]::WriteAllBytes($tmp, $Bytes)
        [System.IO.File]::Move($tmp, $TargetPath)
    } catch {
        try { if ([System.IO.File]::Exists($tmp)) { [System.IO.File]::Delete($tmp) } } catch {}
        # If another parallel worker wrote the exact same content-addressed SHA-256 thumb concurrently, ignore cleanly
        if (-not [System.IO.File]::Exists($TargetPath)) { throw }
    }
}

function Save-ThumbJpegBytes {
    param($Ctx, [byte[]]$JpegBytes)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hashBytes = $sha.ComputeHash($JpegBytes)
        $hash = ([BitConverter]::ToString($hashBytes)).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }

    $localThumb = [System.IO.Path]::Combine($Ctx.Config['localCacheDir'], 'thumbs', "$hash.jpg")
    if (-not [System.IO.File]::Exists($localThumb)) {
        try { Write-ContentAddressedBytes $localThumb $JpegBytes } catch {}
    }
    if ($Ctx.Connected -and $Ctx.CatalogPath -and -not $Ctx.ReadOnly) {
        $sharedThumb = [System.IO.Path]::Combine($Ctx.CatalogPath, 'thumbs', "$hash.jpg")
        if (-not [System.IO.File]::Exists($sharedThumb)) {
            try { Write-ContentAddressedBytes $sharedThumb $JpegBytes } catch {}
        }
    }
    return $hash
}

function Get-ThumbJpegBytes {
    param($Ctx, [string]$ThumbId)
    if ($ThumbId -notmatch '^[a-fA-F0-9]{64}$') { return $null }
    $localThumb = [System.IO.Path]::Combine($Ctx.Config['localCacheDir'], 'thumbs', "$ThumbId.jpg")
    if ([System.IO.File]::Exists($localThumb)) {
        return ,([System.IO.File]::ReadAllBytes($localThumb))
    }
    if ($Ctx.Connected -and $Ctx.CatalogPath) {
        $sharedThumb = [System.IO.Path]::Combine($Ctx.CatalogPath, 'thumbs', "$ThumbId.jpg")
        if ([System.IO.File]::Exists($sharedThumb)) {
            $bytes = [System.IO.File]::ReadAllBytes($sharedThumb)
            try { Write-AtomicBytes $localThumb $bytes } catch {}
            return ,$bytes
        }
    }
    return $null
}

function Get-PersonalPalettesList {
    param($Ctx)
    if (-not [System.IO.File]::Exists($Ctx.PersonalPalettesFile)) { return ,(New-Object System.Collections.ArrayList) }
    try {
        $raw = ConvertFrom-SafeJson (Read-Utf8Text $Ctx.PersonalPalettesFile)
        return ,(Ensure-ArrayList $raw)
    } catch {
        return ,(New-Object System.Collections.ArrayList)
    }
}

function Save-PersonalPalettesList {
    param($Ctx, $Palettes)
    $list = New-Object System.Collections.ArrayList
    foreach ($pRaw in (Ensure-ArrayList $Palettes)) {
        $p = Ensure-Hashtable $pRaw
        $p['scope'] = 'personal'
        $ids = New-Object System.Collections.ArrayList
        $seen = @{}
        foreach ($x in (Ensure-ArrayList $p['itemIds'])) {
            $sx = [string]$x
            if (-not $seen.ContainsKey($sx) -and $ids.Count -lt 200) {
                $seen[$sx] = $true; [void]$ids.Add($sx)
            }
        }
        $p['itemIds'] = $ids
        [void]$list.Add($p)
    }
    Write-AtomicUtf8Text $Ctx.PersonalPalettesFile (ConvertTo-SafeJson $list)
    return ,$list
}
