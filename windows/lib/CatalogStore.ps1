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

$script:SharedJsonSer = New-JsonSerializer

function ConvertTo-MutablePsObject {
    param($Value)
    if ($null -eq $Value -or $Value -is [string] -or $Value -is [int] -or $Value -is [bool] -or $Value -is [long] -or $Value -is [double]) {
        return $Value
    }
    if ($Value -is [System.Collections.IDictionary]) {
        $ht = @{}
        foreach ($k in $Value.psbase.Keys) {
            $v = $Value[$k]
            if ($null -eq $v -or $v -is [string] -or $v -is [int] -or $v -is [bool] -or $v -is [long] -or $v -is [double]) {
                $ht[[string]$k] = $v
            } else {
                $ht[[string]$k] = ConvertTo-MutablePsObject $v
            }
        }
        return $ht
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        $list = New-Object System.Collections.ArrayList
        foreach ($item in $Value) {
            if ($null -eq $item -or $item -is [string] -or $item -is [int] -or $item -is [bool] -or $item -is [long] -or $item -is [double]) {
                [void]$list.Add($item)
            } else {
                [void]$list.Add((ConvertTo-MutablePsObject $item))
            }
        }
        return ,$list
    }
    return $Value
}

function ConvertFrom-SafeJson {
    param([string]$JsonText)
    if ([string]::IsNullOrWhiteSpace($JsonText)) { return @{} }
    # Native .NET deserialization returns mutable Dictionary<string,object> + object[] directly (~100x faster than walking every node in PowerShell)
    $res = $script:SharedJsonSer.DeserializeObject($JsonText)
    if ($null -eq $res) { return @{} }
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
        $nextDepth = $Depth + 1
        foreach ($k in $Value.psbase.Keys) {
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            $ks = [string]$k
            if ($ks.IndexOfAny($script:JsonSpecialChars) -lt 0 -and -not $script:JsonCtrlRegex.IsMatch($ks)) {
                [void]$Sb.Append('"').Append($ks).Append('":')
            } else {
                Append-JsonString -Sb $Sb -Text $ks
                [void]$Sb.Append(':')
            }
            $v = $Value[$k]
            if ($null -eq $v -or $v -is [System.DBNull]) {
                [void]$Sb.Append('null')
            } elseif ($v -is [string]) {
                if ($v.IndexOfAny($script:JsonSpecialChars) -lt 0 -and -not $script:JsonCtrlRegex.IsMatch($v)) {
                    [void]$Sb.Append('"').Append($v).Append('"')
                } else {
                    Append-JsonString -Sb $Sb -Text $v
                }
            } elseif ($v -is [bool]) {
                if ($v) { [void]$Sb.Append('true') } else { [void]$Sb.Append('false') }
            } elseif ($v -is [int] -or $v -is [long]) {
                [void]$Sb.Append($v.ToString([System.Globalization.CultureInfo]::InvariantCulture))
            } else {
                Write-JsonValue $Sb $v $nextDepth
            }
        }
        [void]$Sb.Append('}')
        return
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        [void]$Sb.Append('[')
        $first = $true
        $nextDepth = $Depth + 1
        foreach ($item in $Value) {
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            if ($null -eq $item -or $item -is [System.DBNull]) {
                [void]$Sb.Append('null')
            } elseif ($item -is [string]) {
                if ($item.IndexOfAny($script:JsonSpecialChars) -lt 0 -and -not $script:JsonCtrlRegex.IsMatch($item)) {
                    [void]$Sb.Append('"').Append($item).Append('"')
                } else {
                    Append-JsonString -Sb $Sb -Text $item
                }
            } elseif ($item -is [bool]) {
                if ($item) { [void]$Sb.Append('true') } else { [void]$Sb.Append('false') }
            } elseif ($item -is [int] -or $item -is [long]) {
                [void]$Sb.Append($item.ToString([System.Globalization.CultureInfo]::InvariantCulture))
            } else {
                Write-JsonValue $Sb $item $nextDepth
            }
        }
        [void]$Sb.Append(']')
        return
    }
    if ($Value -is [System.Management.Automation.PSCustomObject]) {
        [void]$Sb.Append('{')
        $first = $true
        $nextDepth = $Depth + 1
        foreach ($prop in $Value.PSObject.Properties) {
            if ($prop -is [System.Management.Automation.PSParameterizedProperty]) { continue }
            if (-not $prop.IsGettable) { continue }
            if (-not $first) { [void]$Sb.Append(',') }
            $first = $false
            Append-JsonString -Sb $Sb -Text ([string]$prop.Name)
            [void]$Sb.Append(':')
            $pv = $null
            try { $pv = $prop.Value } catch {}
            Write-JsonValue $Sb $pv $nextDepth
        }
        [void]$Sb.Append('}')
        return
    }
    Append-JsonString -Sb $Sb -Text ([string]$Value)
}

function ConvertTo-SafeJson {
    param($Value)
    try {
        $sb = New-Object System.Text.StringBuilder(4096)
        $script:SharedJsonSer.Serialize($Value, $sb)
        return $sb.ToString()
    } catch {
        $sb2 = New-Object System.Text.StringBuilder(4096)
        Write-JsonValue $sb2 $Value 0
        return $sb2.ToString()
    }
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
        treeDepthByKey = (Ensure-Hashtable $kcc['treeDepthByKey'])
        valueOverrides = (Ensure-Hashtable $kcc['valueOverrides'])
    }
    if ($FallbackTs) {
        if (-not $Channel['createdAt']) { $Channel['createdAt'] = $FallbackTs }
        if (-not $Channel['updatedAt']) { $Channel['updatedAt'] = $FallbackTs }
    }
}

function Invoke-ApplyCatalogOp {
    param($State, $Op, [bool]$SkipTagNormalize = $false)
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
            $items = $payload['items']
            if ($null -eq $items) { return }
            $itemsMap = $State['items']
            foreach ($rawItem in $items) {
                if (-not ($rawItem -is [System.Collections.IDictionary])) { continue }
                $iid = [string]$rawItem['id']
                if (-not $iid) { continue }
                if (-not $SkipTagNormalize) {
                    if ([string]$rawItem['itemType'] -ne 'url') { $rawItem['itemType'] = 'file' }
                    $rawItem['tags'] = Normalize-TagMap $rawItem['tags']
                    if ($rawItem.ContainsKey('autoAppliedTags') -and $null -ne $rawItem['autoAppliedTags']) {
                        $rawItem['autoAppliedTags'] = Normalize-TagMap $rawItem['autoAppliedTags']
                    }
                    if ($rawItem.ContainsKey('suppressedAutoTags') -and $null -ne $rawItem['suppressedAutoTags']) {
                        $rawItem['suppressedAutoTags'] = Normalize-TagMap $rawItem['suppressedAutoTags']
                    }
                    if (-not $rawItem['metadata']) { $rawItem['metadata'] = @{} }
                    if (-not $rawItem['createdAt']) { $rawItem['createdAt'] = $ts }
                    if (-not $rawItem['updatedAt']) { $rawItem['updatedAt'] = $ts }
                }
                $itemsMap[$iid] = $rawItem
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
    param(
        [string]$AppRoot,
        [bool]$DeferConnect = $false
    )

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

    $pendingPath = if ($DeferConnect -and $cfg['sharedCatalogPath']) { [string]$cfg['sharedCatalogPath'] } else { $null }

    $ctx = @{
        AppRoot                  = $AppRoot
        PortableMode             = $portableMode
        ConfigDir                = $localBase
        ConfigFile               = $configFile
        PersonalPalettesFile     = $personalFile
        Config                   = $cfg
        CatalogPath              = $null
        PendingConnectPath       = $pendingPath
        Connected                = $false
        ReadOnly                 = $false
        Revision                 = 0
        OpCount                  = 0
        LastSyncedAt             = [DateTime]::UtcNow.ToString('o')
        LastError                = $null
        StorageFormat            = 'v1_snapshot'
        RawState                 = (New-EmptyCatalogState)
        State                    = (New-EmptyCatalogState)
        AppliedOpIds             = @{}
        ProcessedFiles           = @{}
        LastFilenameApplied      = ''
        LastSnapshotSig          = ''
        LoadedChannels           = @{}
        LoadedSearchTextChannels = @{}
        SearchTexts              = @{}
        ChannelStats             = @{}
        PortabilityStatsCache    = @{ portableItems = 0; absoluteItems = 0; portableStreamRules = 0; absoluteStreamRules = 0 }
        PendingOps               = (New-Object System.Collections.ArrayList)
        ChannelReplayedOpIds     = @{}
        DragTrayItemIds          = (New-Object System.Collections.ArrayList)
    }

    if (-not $DeferConnect -and $cfg['sharedCatalogPath']) {
        try {
            Connect-CatalogStore -Ctx $ctx -TargetPath $cfg['sharedCatalogPath'] -CreateIfMissing $false | Out-Null
        } catch {
            $ctx.LastError = $_.Exception.Message
            $ctx.Connected = $false
        }
    }

    return $ctx
}

function Ensure-CatalogConnected {
    param($Ctx)
    if ($Ctx.Connected) { return $true }
    if ($Ctx['PendingConnectPath']) {
        $target = [string]$Ctx['PendingConnectPath']
        $Ctx['PendingConnectPath'] = $null
        try {
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            Connect-CatalogStore -Ctx $Ctx -TargetPath $target -CreateIfMissing $false | Out-Null
            $sw.Stop()
            if (Get-Command Write-StartupLog -ErrorAction SilentlyContinue) {
                Write-StartupLog "[PERF] Deferred catalog connect finished in $($sw.ElapsedMilliseconds)ms (format=$($Ctx.StorageFormat), channels=$($Ctx.State['channels'].Count))"
            }
        } catch {
            $Ctx.LastError = $_.Exception.Message
            $Ctx.Connected = $false
        }
    }
    return [bool]$Ctx.Connected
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

function Get-SafeShardFileName {
    param([string]$ChannelId)
    $clean = [regex]::Replace([string]$ChannelId, '[^a-zA-Z0-9._-]', '_')
    if ([string]::IsNullOrWhiteSpace($clean)) { return 'default' }
    return $clean
}

function Get-CatalogShardCacheDir {
    param($Ctx)
    if (-not $Ctx.CatalogPath) { return $null }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(([string]$Ctx.CatalogPath).ToLowerInvariant())
        $h = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant().Substring(0, 16)
    } finally {
        $sha.Dispose()
    }
    return [System.IO.Path]::Combine([string]$Ctx.Config['localCacheDir'], 'catalog-cache', $h)
}

function Read-CachedShardJson {
    param(
        $Ctx,
        [string]$RemotePath,
        [string]$CacheKey
    )
    if (-not [System.IO.File]::Exists($RemotePath)) { return $null }
    $fi = New-Object System.IO.FileInfo($RemotePath)
    $sig = "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"

    $cacheDir = Get-CatalogShardCacheDir $Ctx
    $cacheJson = $null
    $cacheSig = $null
    if ($cacheDir -and $CacheKey) {
        $cacheJson = [System.IO.Path]::Combine($cacheDir, "$CacheKey.json")
        $cacheSig = [System.IO.Path]::Combine($cacheDir, "$CacheKey.sig")
        if ([System.IO.File]::Exists($cacheSig) -and [System.IO.File]::Exists($cacheJson)) {
            try {
                if ((Read-Utf8Text $cacheSig).Trim() -eq $sig) {
                    return (ConvertFrom-SafeJson (Read-Utf8Text $cacheJson))
                }
            } catch {}
        }
    }

    $rawText = Read-Utf8Text $RemotePath
    if ($cacheDir -and $cacheJson -and $cacheSig) {
        try {
            [void][System.IO.Directory]::CreateDirectory($cacheDir)
            Write-AtomicUtf8Text $cacheJson $rawText
            Write-AtomicUtf8Text $cacheSig $sig
        } catch {}
    }
    return (ConvertFrom-SafeJson $rawText)
}

function Write-LocalShardCache {
    param(
        $Ctx,
        [string]$RemotePath,
        [string]$CacheKey,
        [string]$JsonText
    )
    try {
        $cacheDir = Get-CatalogShardCacheDir $Ctx
        if (-not $cacheDir -or -not $CacheKey -or -not [System.IO.File]::Exists($RemotePath)) { return }
        $fi = New-Object System.IO.FileInfo($RemotePath)
        $sig = "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
        [void][System.IO.Directory]::CreateDirectory($cacheDir)
        Write-AtomicUtf8Text ([System.IO.Path]::Combine($cacheDir, "$CacheKey.json")) $JsonText
        Write-AtomicUtf8Text ([System.IO.Path]::Combine($cacheDir, "$CacheKey.sig")) $sig
    } catch {}
}

function Extract-ItemSearchTextIntoCtx {
    param($Ctx, $Item)
    if (-not ($Item -is [System.Collections.IDictionary])) { return }
    $iid = [string]$Item['id']
    $meta = $Item['metadata']
    if (-not $iid -or -not ($meta -is [System.Collections.IDictionary])) { return }
    if ($meta.ContainsKey('extractedText') -and -not [string]::IsNullOrEmpty([string]$meta['extractedText'])) {
        $Ctx.SearchTexts[$iid] = @{
            text      = [string]$meta['extractedText']
            source    = $(if ($meta['extractedTextSource']) { [string]$meta['extractedTextSource'] } else { '' })
            signature = $(if ($meta['extractedTextSignature']) { [string]$meta['extractedTextSignature'] } else { '' })
        }
        $meta['hasExtractedText'] = $true
        $meta.Remove('extractedText')
    } elseif ($Ctx.SearchTexts.ContainsKey($iid)) {
        $meta['hasExtractedText'] = $true
    }
}

function Update-ChannelStatsForChannel {
    param($Ctx, [string]$ChannelId)
    if (-not $ChannelId) { return }
    $count = 0
    $broken = 0
    $flagged = 0
    $lastMod = ''
    if ($Ctx.State['channels'].ContainsKey($ChannelId)) {
        $ch = $Ctx.State['channels'][$ChannelId]
        if ($ch['updatedAt']) { $lastMod = [string]$ch['updatedAt'] }
        elseif ($ch['createdAt']) { $lastMod = [string]$ch['createdAt'] }
    }
    $tagKeySet = @{}
    foreach ($it in $Ctx.State['items'].psbase.Values) {
        if ([string]$it['channelId'] -ne $ChannelId) { continue }
        $count++
        if ([string]$it['status'] -eq 'broken_path') { $broken++ }
        if ([bool]$it['isFlagged']) { $flagged++ }
        if ($it['updatedAt']) {
            $uTs = [string]$it['updatedAt']
            if ([string]::Compare($uTs, $lastMod, [System.StringComparison]::Ordinal) -gt 0) {
                $lastMod = $uTs
            }
        }
        if ($it['tags'] -is [System.Collections.IDictionary]) {
            foreach ($tk in $it['tags'].psbase.Keys) { $tagKeySet[[string]$tk] = $true }
        }
    }
    $tkList = New-Object System.Collections.ArrayList
    foreach ($tk in $tagKeySet.psbase.Keys) { [void]$tkList.Add($tk) }
    $stObj = @{
        itemCount    = $count
        tagKeys      = $tkList
        brokenCount  = $broken
        flaggedCount = $flagged
    }
    if ($lastMod) { $stObj['lastModifiedAt'] = $lastMod }
    $Ctx.ChannelStats[$ChannelId] = $stObj
}

function Update-AllLoadedChannelStats {
    param($Ctx)
    foreach ($cid in @($Ctx.State['channels'].psbase.Keys)) {
        if ($Ctx.LoadedChannels.ContainsKey($cid)) {
            Update-ChannelStatsForChannel -Ctx $Ctx -ChannelId $cid
        } elseif (-not $Ctx.ChannelStats.ContainsKey($cid)) {
            $ch = $Ctx.State['channels'][$cid]
            $lm = if ($ch['updatedAt']) { [string]$ch['updatedAt'] } elseif ($ch['createdAt']) { [string]$ch['createdAt'] } else { '' }
            $stObj = @{
                itemCount    = 0
                tagKeys      = (New-Object System.Collections.ArrayList)
                brokenCount  = 0
                flaggedCount = 0
            }
            if ($lm) { $stObj['lastModifiedAt'] = $lm }
            $Ctx.ChannelStats[$cid] = $stObj
        }
    }
}

function Test-AreAllChannelsLoaded {
    param($Ctx)
    if ($Ctx.StorageFormat -ne 'v2_sharded') { return $true }
    foreach ($cid in $Ctx.RawState['channels'].psbase.Keys) {
        if (-not $Ctx.LoadedChannels.ContainsKey([string]$cid)) { return $false }
    }
    return $true
}

function Get-FilteredOpForChannel {
    param($Op, [string]$ChannelId)
    $type = [string]$Op['type']
    $payload = $Op['payload']
    if (-not ($payload -is [System.Collections.IDictionary])) { return $null }

    if ($type -eq 'ITEMS_UPSERT') {
        $matching = New-Object System.Collections.ArrayList
        foreach ($it in (Ensure-ArrayList $payload['items'])) {
            if (($it -is [System.Collections.IDictionary]) -and [string]$it['channelId'] -eq $ChannelId) {
                [void]$matching.Add($it)
            }
        }
        if ($matching.Count -eq 0) { return $null }
        $copyOp = Copy-ShallowDict $Op
        $copyPayload = Copy-ShallowDict $payload
        $copyPayload['items'] = $matching
        $copyOp['payload'] = $copyPayload
        return $copyOp
    }
    if ($type -in @('ITEMS_DELETE', 'ITEM_PATCH', 'TAGS_BULK_APPLY', 'STATUS_BULK_UPDATE', 'PATHS_BULK_REPLACE', 'COMMENT_ADD', 'COMMENT_DELETE')) {
        return $Op
    }
    return $null
}

function Invoke-ApplyOpToLoadedStates {
    param(
        $Ctx,
        $Op,
        [bool]$IncrementalHydrate = $true,
        [string]$OnlyForChannelId = '',
        [bool]$SkipTagNormalize = $false,
        $PreHydratedItems = $null
    )
    $type = [string]$Op['type']
    $payload = $Op['payload']

    # Capture extractedText from op into SearchTexts and strip from hot metadata
    if ($type -eq 'ITEMS_UPSERT' -and ($payload -is [System.Collections.IDictionary])) {
        $upItems = $payload['items']
        if ($null -ne $upItems) {
            foreach ($it in $upItems) {
                Extract-ItemSearchTextIntoCtx -Ctx $Ctx -Item $it
            }
        }
        if ($null -ne $PreHydratedItems) {
            foreach ($hit in $PreHydratedItems) {
                if (($hit -is [System.Collections.IDictionary]) -and ($hit['metadata'] -is [System.Collections.IDictionary])) {
                    $hm = $hit['metadata']
                    if ($hm.ContainsKey('extractedText')) {
                        $hm['hasExtractedText'] = $true
                        $hm.Remove('extractedText')
                    }
                }
            }
        }
    } elseif ($type -eq 'ITEM_PATCH' -and ($payload -is [System.Collections.IDictionary])) {
        $iid = [string]$payload['itemId']
        $patch = $payload['patch']
        if ($iid -and ($patch -is [System.Collections.IDictionary]) -and ($patch['metadata'] -is [System.Collections.IDictionary])) {
            $pm = $patch['metadata']
            if ($pm.ContainsKey('extractedText') -and -not [string]::IsNullOrEmpty([string]$pm['extractedText'])) {
                $Ctx.SearchTexts[$iid] = @{
                    text      = [string]$pm['extractedText']
                    source    = $(if ($pm['extractedTextSource']) { [string]$pm['extractedTextSource'] } else { '' })
                    signature = $(if ($pm['extractedTextSignature']) { [string]$pm['extractedTextSignature'] } else { '' })
                }
                $pm['hasExtractedText'] = $true
                $pm.Remove('extractedText')
            }
        }
    }

    if ($OnlyForChannelId) {
        $scopedOp = Get-FilteredOpForChannel -Op $Op -ChannelId $OnlyForChannelId
        if ($null -eq $scopedOp) { return }
        Invoke-ApplyCatalogOp -State $Ctx.RawState -Op $scopedOp -SkipTagNormalize $SkipTagNormalize
        if ($IncrementalHydrate) {
            $hOp = ConvertTo-HydratedOp -Op $scopedOp -CatalogPath ([string]$Ctx.CatalogPath)
            Invoke-ApplyCatalogOp -State $Ctx.State -Op $hOp -SkipTagNormalize $true
        }
        return
    }

    # Fast-path for bulk indexer ITEMS_UPSERT with pre-hydrated & pre-normalized items (zero ConvertTo-HydratedOp / Normalize-TagMap overhead)
    if ($type -eq 'ITEMS_UPSERT' -and $IncrementalHydrate -and $null -ne $PreHydratedItems -and ($payload -is [System.Collections.IDictionary])) {
        $rawMap = $Ctx.RawState['items']
        $stateMap = $Ctx.State['items']
        $isV2 = ($Ctx.StorageFormat -eq 'v2_sharded')
        foreach ($rawIt in $payload['items']) {
            if (-not ($rawIt -is [System.Collections.IDictionary])) { continue }
            $cid = [string]$rawIt['channelId']
            if ($isV2 -and -not $Ctx.LoadedChannels.ContainsKey($cid)) { continue }
            $iid = [string]$rawIt['id']
            if ($iid) { $rawMap[$iid] = $rawIt }
        }
        foreach ($hIt in $PreHydratedItems) {
            if (-not ($hIt -is [System.Collections.IDictionary])) { continue }
            $cid = [string]$hIt['channelId']
            if ($isV2 -and -not $Ctx.LoadedChannels.ContainsKey($cid)) { continue }
            $iid = [string]$hIt['id']
            if ($iid) { $stateMap[$iid] = $hIt }
        }
        return
    }

    # For sharded catalogs, keep unloaded channels unloaded during sync while updating stats & metadata
    if ($Ctx.StorageFormat -eq 'v2_sharded' -and $type -eq 'ITEMS_UPSERT' -and ($payload -is [System.Collections.IDictionary])) {
        $loadedItems = New-Object System.Collections.ArrayList
        $touchedUnloaded = @{}
        foreach ($it in (Ensure-ArrayList $payload['items'])) {
            if (-not ($it -is [System.Collections.IDictionary])) { continue }
            $cid = [string]$it['channelId']
            if ($Ctx.LoadedChannels.ContainsKey($cid)) {
                [void]$loadedItems.Add($it)
            } else {
                if (-not $touchedUnloaded.ContainsKey($cid)) { $touchedUnloaded[$cid] = 0 }
                $touchedUnloaded[$cid] = [int]$touchedUnloaded[$cid] + 1
            }
        }
        foreach ($ucid in $touchedUnloaded.psbase.Keys) {
            if ($Ctx.ChannelStats.ContainsKey($ucid)) {
                $Ctx.ChannelStats[$ucid]['itemCount'] = [int]$Ctx.ChannelStats[$ucid]['itemCount'] + [int]$touchedUnloaded[$ucid]
            } else {
                $Ctx.ChannelStats[$ucid] = @{ itemCount = [int]$touchedUnloaded[$ucid]; tagKeys = (New-Object System.Collections.ArrayList); brokenCount = 0; flaggedCount = 0 }
            }
        }
        if ($loadedItems.Count -eq 0) { return }
        $filteredOp = Copy-ShallowDict $Op
        $filteredPayload = Copy-ShallowDict $payload
        $filteredPayload['items'] = $loadedItems
        $filteredOp['payload'] = $filteredPayload
        Invoke-ApplyCatalogOp -State $Ctx.RawState -Op $filteredOp -SkipTagNormalize $SkipTagNormalize
        if ($IncrementalHydrate) {
            $hOp = ConvertTo-HydratedOp -Op $filteredOp -CatalogPath ([string]$Ctx.CatalogPath)
            Invoke-ApplyCatalogOp -State $Ctx.State -Op $hOp -SkipTagNormalize $true
        }
        return
    }

    if ($type -eq 'CHANNEL_UPSERT' -and ($payload -is [System.Collections.IDictionary]) -and ($payload['channel'] -is [System.Collections.IDictionary])) {
        $newCid = [string]$payload['channel']['id']
        if ($newCid -and -not $Ctx.RawState['channels'].ContainsKey($newCid)) {
            $Ctx.LoadedChannels[$newCid] = $true
            $Ctx.LoadedSearchTextChannels[$newCid] = $true
        }
    } elseif ($type -eq 'CHANNEL_DELETE' -and ($payload -is [System.Collections.IDictionary])) {
        $delCid = [string]$payload['channelId']
        if ($delCid) {
            $Ctx.LoadedChannels.Remove($delCid)
            $Ctx.LoadedSearchTextChannels.Remove($delCid)
            $Ctx.ChannelStats.Remove($delCid)
            $Ctx.ChannelReplayedOpIds.Remove($delCid)
        }
    }

    Invoke-ApplyCatalogOp -State $Ctx.RawState -Op $Op -SkipTagNormalize $SkipTagNormalize
    if ($IncrementalHydrate) {
        $hOp = ConvertTo-HydratedOp -Op $Op -CatalogPath ([string]$Ctx.CatalogPath)
        Invoke-ApplyCatalogOp -State $Ctx.State -Op $hOp -SkipTagNormalize $true
    }
}

function Ensure-ChannelLoaded {
    param(
        $Ctx,
        [string]$ChannelId
    )
    if ([string]::IsNullOrWhiteSpace($ChannelId)) { return }
    if ($Ctx.StorageFormat -ne 'v2_sharded') { return }
    if ($Ctx.LoadedChannels.ContainsKey($ChannelId)) { return }

    $swAll = [System.Diagnostics.Stopwatch]::StartNew()
    $swRead = [System.Diagnostics.Stopwatch]::StartNew()
    $safeName = Get-SafeShardFileName $ChannelId
    $shardPath = [System.IO.Path]::Combine([string]$Ctx.CatalogPath, 'channels', "$safeName.json")
    $shard = $null
    if ([System.IO.File]::Exists($shardPath)) {
        try {
            $shard = Read-CachedShardJson -Ctx $Ctx -RemotePath $shardPath -CacheKey "ch_$safeName"
        } catch {}
    }
    $swRead.Stop()

    $swHyd = [System.Diagnostics.Stopwatch]::StartNew()
    $loadedCount = 0
    if ($shard -is [System.Collections.IDictionary]) {
        $catPath = [string]$Ctx.CatalogPath
        $rawItemsMap = $Ctx.RawState['items']
        $stateItemsMap = $Ctx.State['items']
        if ($shard['items'] -is [System.Collections.IDictionary]) {
            $doReadOnlyNorm = ($Ctx.ReadOnly -and [int]$Ctx.RevitCategoryNormVersion -lt [int]$script:RevitCategoryNormVersion -and (Get-Command Update-ItemRevitCategoryInPlace -ErrorAction SilentlyContinue))
            $roCustomMap = $null
            if ($doReadOnlyNorm -and (Get-Command Get-AecTaxonomy -ErrorAction SilentlyContinue)) {
                try {
                    $roTax = (Get-AecTaxonomy -Ctx $Ctx)['taxonomy']
                    if ($roTax -is [System.Collections.IDictionary]) { $roCustomMap = $roTax['revitCategoryMap'] }
                } catch {}
            }
            foreach ($ik in $shard['items'].psbase.Keys) {
                $rawIt = $shard['items'][$ik]
                if (-not ($rawIt -is [System.Collections.IDictionary])) { continue }
                Extract-ItemSearchTextIntoCtx -Ctx $Ctx -Item $rawIt
                if ($doReadOnlyNorm) {
                    [void](Update-ItemRevitCategoryInPlace -Item $rawIt -CustomMap $roCustomMap)
                }
                $rawItemsMap[$ik] = $rawIt
                $stateItemsMap[$ik] = ConvertTo-HydratedItem -RawItem $rawIt -CatalogPath $catPath
                $loadedCount++
            }
        }
        if ($shard['comments'] -is [System.Collections.IDictionary]) {
            foreach ($ck in $shard['comments'].psbase.Keys) {
                $cList = Ensure-ArrayList $shard['comments'][$ck]
                $Ctx.RawState['comments'][$ck] = $cList
                $Ctx.State['comments'][$ck] = $cList
            }
        }
    }
    $swHyd.Stop()

    $Ctx.LoadedChannels[$ChannelId] = $true
    $swRep = [System.Diagnostics.Stopwatch]::StartNew()
    $replayed = @{}
    foreach ($pOp in $Ctx.PendingOps) {
        $oid = [string]$pOp['opId']
        if ($oid -and $replayed.ContainsKey($oid)) { continue }
        Invoke-ApplyOpToLoadedStates -Ctx $Ctx -Op $pOp -IncrementalHydrate $true -OnlyForChannelId $ChannelId
        if ($oid) { $replayed[$oid] = $true }
    }
    $Ctx.ChannelReplayedOpIds[$ChannelId] = $replayed
    $swRep.Stop()

    $swSt = [System.Diagnostics.Stopwatch]::StartNew()
    if ($Ctx.PendingOps.Count -gt 0 -or -not $Ctx.ChannelStats.ContainsKey($ChannelId)) {
        Update-ChannelStatsForChannel -Ctx $Ctx -ChannelId $ChannelId
    }
    $swSt.Stop()
    $swAll.Stop()

    if (($loadedCount -ge 50 -or $swAll.ElapsedMilliseconds -ge 100) -and (Get-Command Write-StartupLog -ErrorAction SilentlyContinue)) {
        try {
            Write-StartupLog "[PERF] LoadChannel ch=$ChannelId items=$loadedCount pendingOps=$($Ctx.PendingOps.Count) readMs=$($swRead.ElapsedMilliseconds) hydrateMs=$($swHyd.ElapsedMilliseconds) replayMs=$($swRep.ElapsedMilliseconds) statsMs=$($swSt.ElapsedMilliseconds) totalMs=$($swAll.ElapsedMilliseconds)"
        } catch {}
    }
}

function Ensure-SearchTextLoaded {
    param(
        $Ctx,
        [string]$ChannelId
    )
    if ([string]::IsNullOrWhiteSpace($ChannelId)) { return }
    if ($Ctx.StorageFormat -ne 'v2_sharded') { return }
    if ($Ctx.LoadedSearchTextChannels.ContainsKey($ChannelId)) { return }

    $safeName = Get-SafeShardFileName $ChannelId
    $stPath = [System.IO.Path]::Combine([string]$Ctx.CatalogPath, 'search-text', "$safeName.json")
    if ([System.IO.File]::Exists($stPath)) {
        try {
            $parsed = Read-CachedShardJson -Ctx $Ctx -RemotePath $stPath -CacheKey "st_$safeName"
            if (($parsed -is [System.Collections.IDictionary]) -and ($parsed['texts'] -is [System.Collections.IDictionary])) {
                foreach ($iid in $parsed['texts'].psbase.Keys) {
                    if (-not $Ctx.SearchTexts.ContainsKey($iid)) {
                        $entry = $parsed['texts'][$iid]
                        if ($entry -is [System.Collections.IDictionary]) {
                            $Ctx.SearchTexts[$iid] = @{
                                text      = [string]$entry['text']
                                source    = $(if ($entry['source']) { [string]$entry['source'] } else { '' })
                                signature = $(if ($entry['signature']) { [string]$entry['signature'] } else { '' })
                            }
                        } elseif ($entry -is [string]) {
                            $Ctx.SearchTexts[$iid] = @{ text = $entry; source = ''; signature = '' }
                        }
                    }
                }
            }
        } catch {}
    }
    $Ctx.LoadedSearchTextChannels[$ChannelId] = $true
    if ($Ctx.ContainsKey('SearchHaystackCache')) { $Ctx['SearchHaystackCache'] = @{} }
}

function Ensure-AllChannelsLoaded {
    param(
        $Ctx,
        [bool]$IncludeSearchText = $false
    )
    foreach ($cid in @($Ctx.RawState['channels'].psbase.Keys)) {
        Ensure-ChannelLoaded -Ctx $Ctx -ChannelId ([string]$cid)
        if ($IncludeSearchText) {
            Ensure-SearchTextLoaded -Ctx $Ctx -ChannelId ([string]$cid)
        }
    }
}

function Get-ItemExtractedText {
    param($Ctx, [string]$ItemId)
    if ([string]::IsNullOrWhiteSpace($ItemId)) { return $null }
    if (-not $Ctx.State['items'].ContainsKey($ItemId)) {
        Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $false
    }
    if (-not $Ctx.State['items'].ContainsKey($ItemId)) { return $null }
    $it = $Ctx.State['items'][$ItemId]
    $cid = [string]$it['channelId']
    if ($cid) { Ensure-SearchTextLoaded -Ctx $Ctx -ChannelId $cid }
    $entry = if ($Ctx.SearchTexts.ContainsKey($ItemId)) { $Ctx.SearchTexts[$ItemId] } else { $null }
    $meta = if ($it['metadata'] -is [System.Collections.IDictionary]) { $it['metadata'] } else { @{} }
    return @{
        itemId                 = $ItemId
        extractedText          = $(if ($null -ne $entry) { [string]$entry['text'] } else { '' })
        extractedTextSource    = $(if ($null -ne $entry -and $entry['source']) { [string]$entry['source'] } else { [string]$meta['extractedTextSource'] })
        extractedTextSignature = $(if ($null -ne $entry -and $entry['signature']) { [string]$entry['signature'] } else { [string]$meta['extractedTextSignature'] })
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
    $channelsDir = [System.IO.Path]::Combine($resolved, 'channels')
    $searchTextDir = [System.IO.Path]::Combine($resolved, 'search-text')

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
        [void][System.IO.Directory]::CreateDirectory($channelsDir)
        [void][System.IO.Directory]::CreateDirectory($searchTextDir)
        $catId = [Guid]::NewGuid().ToString()
        $meta = @{
            schemaVersion = 2
            catalogId     = $catId
            catalogName   = $CatalogName
            createdAt     = [DateTime]::UtcNow.ToString('o')
        }
        Write-AtomicUtf8Text $metaFile (ConvertTo-SafeJson $meta)
        $manifestFile = [System.IO.Path]::Combine($resolved, 'manifest.json')
        if (-not [System.IO.File]::Exists($manifestFile)) {
            $empty = New-EmptyCatalogState -CatalogId $catId -CatalogName $CatalogName
            $manifest = @{
                schemaVersion     = 2
                compactedAt       = [DateTime]::UtcNow.ToString('o')
                appliedOpIds      = (New-Object System.Collections.ArrayList)
                catalogId         = $catId
                catalogName       = $CatalogName
                channels          = $empty['channels']
                channelGroups     = $empty['channelGroups']
                palettes          = $empty['palettes']
                relatedCategories = $empty['relatedCategories']
                relatedLinks      = $empty['relatedLinks']
                streamRules       = $empty['streamRules']
                channelStats      = @{}
                portabilityStats  = @{ portableItems = 0; absoluteItems = 0; portableStreamRules = 0; absoluteStreamRules = 0 }
            }
            Write-AtomicUtf8Text $manifestFile (ConvertTo-SafeJson $manifest)
        }
    } else {
        try {
            if (-not [System.IO.Directory]::Exists($thumbsDir)) { [void][System.IO.Directory]::CreateDirectory($thumbsDir) }
            if (-not [System.IO.Directory]::Exists($locksDir)) { [void][System.IO.Directory]::CreateDirectory($locksDir) }
        } catch {}
    }

    $Ctx.CatalogPath = $resolved
    $Ctx['PendingConnectPath'] = $null
    $Ctx.Connected = $true
    $Ctx.ReadOnly = -not (Test-DirectoryWritable $opsDir)
    $Ctx.LastError = $null
    $Ctx.LastSnapshotSig = ''
    $Ctx.ProcessedFiles = @{}
    $Ctx.AppliedOpIds = @{}
    $Ctx.LastFilenameApplied = ''
    $Ctx.LoadedChannels = @{}
    $Ctx.LoadedSearchTextChannels = @{}
    $Ctx.SearchTexts = @{}
    $Ctx.ChannelStats = @{}
    $Ctx.PendingOps = New-Object System.Collections.ArrayList
    $Ctx.ChannelReplayedOpIds = @{}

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
    $pStats = if (Test-AreAllChannelsLoaded $Ctx) {
        Get-PortabilityStats -RawState $Ctx.RawState
    } else {
        $Ctx.PortabilityStatsCache
    }
    $isConnecting = (-not [bool]$Ctx.Connected) -and (-not [string]::IsNullOrWhiteSpace([string]$Ctx['PendingConnectPath']))
    return @{
        connected           = [bool]$Ctx.Connected
        connecting          = [bool]$isConnecting
        catalogPath         = $(if ($Ctx.CatalogPath) { $Ctx.CatalogPath } elseif ($Ctx['PendingConnectPath']) { [string]$Ctx['PendingConnectPath'] } else { $null })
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
        storageFormat       = [string]$Ctx.StorageFormat
    }
}

function Get-CatalogManifest {
    param($Ctx)
    $totalItems = 0
    $totalBroken = 0
    $statsOut = @{}
    foreach ($cid in $Ctx.State['channels'].psbase.Keys) {
        $st = if ($Ctx.ChannelStats.ContainsKey($cid)) {
            $Ctx.ChannelStats[$cid]
        } else {
            @{ itemCount = 0; tagKeys = (New-Object System.Collections.ArrayList); brokenCount = 0; flaggedCount = 0 }
        }
        $statsOut[$cid] = $st
        $totalItems += [int]$st['itemCount']
        $totalBroken += [int]$st['brokenCount']
    }
    return @{
        schemaVersion            = 2
        catalogId                = [string]$Ctx.State['catalogId']
        catalogName              = [string]$Ctx.State['catalogName']
        channels                 = $Ctx.State['channels']
        channelGroups            = $Ctx.State['channelGroups']
        palettes                 = $Ctx.State['palettes']
        relatedCategories        = $Ctx.State['relatedCategories']
        relatedLinks             = $Ctx.State['relatedLinks']
        streamRules              = $Ctx.State['streamRules']
        channelStats             = $statsOut
        totalItemCount           = $totalItems
        brokenItemCount          = $totalBroken
        revitCategoryNormVersion = [int]$Ctx.RevitCategoryNormVersion
    }
}

function Apply-OpFileIfUnseen {
    param(
        $Ctx,
        [string]$OpsDir,
        [string]$FileName,
        [bool]$IncrementalHydrate = $false,
        $PreloadedOps = $null,
        [bool]$SkipTagNormalize = $false,
        $PreHydratedItems = $null
    )
    $op = $null
    $isPreloaded = ($PreloadedOps -is [System.Collections.IDictionary] -and $PreloadedOps.ContainsKey($FileName))
    if ($isPreloaded) {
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

    if ($Ctx.StorageFormat -eq 'v2_sharded') {
        [void]$Ctx.PendingOps.Add($op)
        foreach ($lcid in $Ctx.LoadedChannels.psbase.Keys) {
            if (-not $Ctx.ChannelReplayedOpIds.ContainsKey($lcid)) { $Ctx.ChannelReplayedOpIds[$lcid] = @{} }
            $Ctx.ChannelReplayedOpIds[$lcid][$opId] = $true
        }
    }

    $useSkipNorm = ($SkipTagNormalize -and $isPreloaded)
    $usePreHyd = if ($isPreloaded) { $PreHydratedItems } else { $null }
    Invoke-ApplyOpToLoadedStates -Ctx $Ctx -Op $op -IncrementalHydrate $IncrementalHydrate -SkipTagNormalize $useSkipNorm -PreHydratedItems $usePreHyd
    $Ctx.AppliedOpIds[$opId] = $true
    return $true
}

function Sync-CatalogStore {
    param(
        $Ctx,
        [bool]$ForceReset = $false,
        $PreloadedOps = $null,
        [bool]$SkipTagNormalize = $false,
        $PreHydratedItems = $null,
        [bool]$DeferStats = $false
    )
    if (-not $Ctx.Connected -or -not $Ctx.CatalogPath) { return $false }

    $metaFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'catalog.meta.json')
    $manifestFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'manifest.json')
    $snapFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'snapshot.json')
    $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')
    $changed = $ForceReset
    $didFullReset = $false

    $useV2 = [System.IO.File]::Exists($manifestFile)
    $sig = 'none'
    if ($useV2) {
        $fi = New-Object System.IO.FileInfo($manifestFile)
        $sig = "v2:$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
    } elseif ([System.IO.File]::Exists($snapFile)) {
        $fi = New-Object System.IO.FileInfo($snapFile)
        $sig = "v1:$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
    }

    if ($ForceReset -or ($sig -ne $Ctx.LastSnapshotSig)) {
        $Ctx.LoadedChannels = @{}
        $Ctx.LoadedSearchTextChannels = @{}
        $Ctx.SearchTexts = @{}
        $Ctx.ChannelStats = @{}
        $Ctx.PendingOps = New-Object System.Collections.ArrayList
        $Ctx.ChannelReplayedOpIds = @{}
        $Ctx.AppliedOpIds = @{}
        $Ctx.ProcessedFiles = @{}
        $Ctx.LastFilenameApplied = ''
        $Ctx.RevitCategoryNormVersion = 0

        if ($useV2) {
            $Ctx.StorageFormat = 'v2_sharded'
            $mParsed = $null
            try { $mParsed = Read-CachedShardJson -Ctx $Ctx -RemotePath $manifestFile -CacheKey 'manifest' } catch {}
            if ($mParsed -is [System.Collections.IDictionary]) {
                $cid = if ($mParsed['catalogId']) { [string]$mParsed['catalogId'] } else { 'default' }
                $cname = if ($mParsed['catalogName']) { [string]$mParsed['catalogName'] } else { 'UCLAssets Shared Catalog' }
                $baseState = New-EmptyCatalogState -CatalogId $cid -CatalogName $cname
                if ($mParsed['channels'] -is [System.Collections.IDictionary]) { $baseState['channels'] = $mParsed['channels'] }
                if ($mParsed['channelGroups'] -is [System.Collections.IDictionary]) { $baseState['channelGroups'] = $mParsed['channelGroups'] }
                if ($mParsed['palettes'] -is [System.Collections.IDictionary]) { $baseState['palettes'] = $mParsed['palettes'] }
                if ($mParsed['relatedCategories']) { $baseState['relatedCategories'] = Ensure-ArrayList $mParsed['relatedCategories'] }
                if ($mParsed['relatedLinks'] -is [System.Collections.IDictionary]) { $baseState['relatedLinks'] = $mParsed['relatedLinks'] }
                if ($mParsed['streamRules'] -is [System.Collections.IDictionary]) { $baseState['streamRules'] = $mParsed['streamRules'] }
                $Ctx.RawState = $baseState
                foreach ($oid in (Ensure-ArrayList $mParsed['appliedOpIds'])) {
                    $Ctx.AppliedOpIds[[string]$oid] = $true
                }
                if ($mParsed.ContainsKey('revitCategoryNormVersion') -and $null -ne $mParsed['revitCategoryNormVersion']) {
                    $nv = 0
                    [void][int]::TryParse([string]$mParsed['revitCategoryNormVersion'], [ref]$nv)
                    $Ctx.RevitCategoryNormVersion = $nv
                }
                if ($mParsed['channelStats'] -is [System.Collections.IDictionary]) {
                    foreach ($ck in $mParsed['channelStats'].psbase.Keys) {
                        $cs = Ensure-Hashtable $mParsed['channelStats'][$ck]
                        $csObj = @{
                            itemCount    = [int]$cs['itemCount']
                            tagKeys      = (Ensure-ArrayList $cs['tagKeys'])
                            brokenCount  = [int]$cs['brokenCount']
                            flaggedCount = [int]$cs['flaggedCount']
                        }
                        if ($cs['lastModifiedAt']) { $csObj['lastModifiedAt'] = [string]$cs['lastModifiedAt'] }
                        $Ctx.ChannelStats[$ck] = $csObj
                    }
                }
                if ($mParsed['portabilityStats'] -is [System.Collections.IDictionary]) {
                    $ps = $mParsed['portabilityStats']
                    $Ctx.PortabilityStatsCache = @{
                        portableItems       = [int]$ps['portableItems']
                        absoluteItems       = [int]$ps['absoluteItems']
                        portableStreamRules = [int]$ps['portableStreamRules']
                        absoluteStreamRules = [int]$ps['absoluteStreamRules']
                    }
                }
            } else {
                $Ctx.RawState = New-EmptyCatalogState
            }
        } else {
            $Ctx.StorageFormat = 'v1_snapshot'
            if ([System.IO.File]::Exists($snapFile)) {
                try {
                    $parsed = Read-CachedShardJson -Ctx $Ctx -RemotePath $snapFile -CacheKey 'snapshot_v1'
                    if (($parsed -is [System.Collections.IDictionary]) -and $parsed['state']) {
                        $Ctx.RawState = $parsed['state']
                        foreach ($oid in (Ensure-ArrayList $parsed['appliedOpIds'])) {
                            $Ctx.AppliedOpIds[[string]$oid] = $true
                        }
                    } else {
                        $Ctx.RawState = New-EmptyCatalogState
                    }
                } catch {
                    $Ctx.RawState = New-EmptyCatalogState
                }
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
                $Ctx.RawState = New-EmptyCatalogState -CatalogId $mId -CatalogName $mName
            }
            if ($Ctx.RawState['items'] -is [System.Collections.IDictionary]) {
                foreach ($it in $Ctx.RawState['items'].psbase.Values) {
                    Extract-ItemSearchTextIntoCtx -Ctx $Ctx -Item $it
                }
            }
            if ($Ctx.RawState['channels'] -is [System.Collections.IDictionary]) {
                foreach ($cid in $Ctx.RawState['channels'].psbase.Keys) {
                    $Ctx.LoadedChannels[[string]$cid] = $true
                    $Ctx.LoadedSearchTextChannels[[string]$cid] = $true
                }
            }
        }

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

    if ($needsReplay -and -not $didFullReset) {
        return (Sync-CatalogStore -Ctx $Ctx -ForceReset $true -PreloadedOps $PreloadedOps)
    }

    if ($unseen.Count -gt 0) {
        $incHydrate = (-not $didFullReset)
        foreach ($f in $unseen) {
            if (Apply-OpFileIfUnseen -Ctx $Ctx -OpsDir $opsDir -FileName $f -IncrementalHydrate $incHydrate -PreloadedOps $PreloadedOps -SkipTagNormalize $SkipTagNormalize -PreHydratedItems $PreHydratedItems) { $changed = $true }
        }
    }

    if ($changed -and -not $DeferStats -and ($Ctx.RawState['channels'] -is [System.Collections.IDictionary])) {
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
        if (-not $DeferStats -or $didFullReset) {
            Update-AllLoadedChannelStats -Ctx $Ctx
            if (Test-AreAllChannelsLoaded $Ctx) {
                $Ctx.PortabilityStatsCache = Get-PortabilityStats -RawState $Ctx.RawState
            }
        }
        $Ctx.Revision += 1
    }
    if (-not $Ctx.InCategoryMigration -and $Ctx.Connected -and (Get-Command Update-ItemRevitCategoryInPlace -ErrorAction SilentlyContinue)) {
        if ([int]$Ctx.RevitCategoryNormVersion -lt [int]$script:RevitCategoryNormVersion) {
            if (Invoke-RevitCategoryMigrationIfNeeded -Ctx $Ctx) {
                $changed = $true
            }
        }
    }
    return $changed
}

function Invoke-RevitCategoryMigrationIfNeeded {
    param($Ctx)
    if ($Ctx.InCategoryMigration -or -not $Ctx.Connected -or -not $Ctx.CatalogPath) { return $false }
    if ([int]$Ctx.RevitCategoryNormVersion -ge [int]$script:RevitCategoryNormVersion) { return $false }

    $Ctx.InCategoryMigration = $true
    try {
        $customMap = $null
        if (Get-Command Get-AecTaxonomy -ErrorAction SilentlyContinue) {
            try {
                $tRes = (Get-AecTaxonomy -Ctx $Ctx)['taxonomy']
                if ($tRes -is [System.Collections.IDictionary]) { $customMap = $tRes['revitCategoryMap'] }
            } catch {}
        }

        if ($Ctx.ReadOnly) {
            $anyChg = $false
            foreach ($it in $Ctx.RawState['items'].psbase.Values) {
                if (Update-ItemRevitCategoryInPlace -Item $it -CustomMap $customMap) { $anyChg = $true }
            }
            if ($anyChg) {
                $Ctx.State = ConvertTo-HydratedState -RawState $Ctx.RawState -CatalogPath ([string]$Ctx.CatalogPath)
                Update-AllLoadedChannelStats -Ctx $Ctx
                $Ctx.Revision += 1
            }
            return $anyChg
        }

        Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $true
        $migCount = 0
        foreach ($it in $Ctx.RawState['items'].psbase.Values) {
            if (Update-ItemRevitCategoryInPlace -Item $it -CustomMap $customMap) { $migCount++ }
        }
        $Ctx.State = ConvertTo-HydratedState -RawState $Ctx.RawState -CatalogPath ([string]$Ctx.CatalogPath)
        Update-AllLoadedChannelStats -Ctx $Ctx
        $Ctx.RevitCategoryNormVersion = [int]$script:RevitCategoryNormVersion
        if ($Ctx.StorageFormat -eq 'v2_sharded' -or $migCount -gt 0) {
            Invoke-CompactCatalog -Ctx $Ctx -Force $true -SkipSyncReset $true | Out-Null
        }
        if ($migCount -gt 0 -and (Get-Command Write-StartupLog -ErrorAction SilentlyContinue)) {
            Write-StartupLog "[MIGRATE] Normalized Revit categories on $migCount item(s)."
        }
        $Ctx.Revision += 1
        return ($migCount -gt 0)
    } catch {
        return $false
    } finally {
        $Ctx.InCategoryMigration = $false
    }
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
    param(
        $Ctx,
        [string]$Type,
        $Payload,
        [string]$Author = $env:USERNAME,
        [bool]$SkipAutoCompact = $false,
        [bool]$PreDehydrated = $false,
        [bool]$PreNormalized = $false,
        $PreHydratedItems = $null,
        [bool]$DeferStats = $false
    )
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

    $storedPayload = if ($PreDehydrated) { $Payload } else { ConvertTo-DehydratedOpPayload -Ctx $Ctx -Type $Type -Payload $Payload }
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

    Sync-CatalogStore -Ctx $Ctx -PreloadedOps @{ $finalName = $op } -SkipTagNormalize $PreNormalized -PreHydratedItems $PreHydratedItems -DeferStats $DeferStats | Out-Null
    if (-not $SkipAutoCompact -and $Ctx.OpCount -gt $script:AutoCompactThreshold) {
        Invoke-CompactCatalog -Ctx $Ctx -Force $false | Out-Null
    }
    return $op
}

function Invoke-CompactCatalog {
    param($Ctx, [bool]$Force = $false, [bool]$SkipSyncReset = $false)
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
            return @{ compacted = $false; compactedOps = 0; remainingOps = $Ctx.OpCount; reason = 'locked' }
        }
    }

    try {
        if (-not $SkipSyncReset) {
            Sync-CatalogStore -Ctx $Ctx -ForceReset $true | Out-Null
        }
        Ensure-AllChannelsLoaded -Ctx $Ctx -IncludeSearchText $true

        $channelsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'channels')
        $searchTextDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'search-text')
        $manifestFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'manifest.json')
        $legacySnapFile = [System.IO.Path]::Combine($Ctx.CatalogPath, 'snapshot.json')
        $opsDir = [System.IO.Path]::Combine($Ctx.CatalogPath, 'ops')
        [void][System.IO.Directory]::CreateDirectory($channelsDir)
        [void][System.IO.Directory]::CreateDirectory($searchTextDir)

        $compactedAt = [DateTime]::UtcNow.ToString('o')
        $appliedList = New-Object System.Collections.ArrayList
        foreach ($id in $Ctx.AppliedOpIds.psbase.Keys) { [void]$appliedList.Add($id) }

        # Group raw items, comments, and search texts by channelId
        $itemsByCh = @{}
        $commentsByCh = @{}
        $textsByCh = @{}
        foreach ($cid in $Ctx.RawState['channels'].psbase.Keys) {
            $itemsByCh[[string]$cid] = @{}
            $commentsByCh[[string]$cid] = @{}
            $textsByCh[[string]$cid] = @{}
        }

        if ($Ctx.RawState['items'] -is [System.Collections.IDictionary]) {
            foreach ($iid in $Ctx.RawState['items'].psbase.Keys) {
                $rawIt = $Ctx.RawState['items'][$iid]
                if (-not ($rawIt -is [System.Collections.IDictionary])) { continue }
                $cid = [string]$rawIt['channelId']
                if (-not $cid -or -not $itemsByCh.ContainsKey($cid)) { continue }
                Extract-ItemSearchTextIntoCtx -Ctx $Ctx -Item $rawIt
                $itemsByCh[$cid][$iid] = $rawIt
                if ($Ctx.RawState['comments'] -is [System.Collections.IDictionary] -and $Ctx.RawState['comments'].ContainsKey($iid)) {
                    $commentsByCh[$cid][$iid] = $Ctx.RawState['comments'][$iid]
                }
                if ($Ctx.SearchTexts.ContainsKey($iid)) {
                    $textsByCh[$cid][$iid] = $Ctx.SearchTexts[$iid]
                }
            }
        }

        $activeSafeNames = @{}
        foreach ($cid in $itemsByCh.psbase.Keys) {
            $safeName = Get-SafeShardFileName $cid
            $activeSafeNames["$safeName.json"] = $true

            $chPayload = @{
                schemaVersion = 2
                channelId     = $cid
                compactedAt   = $compactedAt
                items         = $itemsByCh[$cid]
                comments      = $commentsByCh[$cid]
            }
            $chJson = ConvertTo-SafeJson $chPayload
            $chFile = [System.IO.Path]::Combine($channelsDir, "$safeName.json")
            Write-AtomicUtf8Text $chFile $chJson
            Write-LocalShardCache -Ctx $Ctx -RemotePath $chFile -CacheKey "ch_$safeName" -JsonText $chJson

            $stFile = [System.IO.Path]::Combine($searchTextDir, "$safeName.json")
            if ($textsByCh[$cid].Count -gt 0) {
                $stPayload = @{
                    schemaVersion = 2
                    channelId     = $cid
                    compactedAt   = $compactedAt
                    texts         = $textsByCh[$cid]
                }
                $stJson = ConvertTo-SafeJson $stPayload
                Write-AtomicUtf8Text $stFile $stJson
                Write-LocalShardCache -Ctx $Ctx -RemotePath $stFile -CacheKey "st_$safeName" -JsonText $stJson
            } elseif ([System.IO.File]::Exists($stFile)) {
                try { [System.IO.File]::Delete($stFile) } catch {}
            }
        }

        Update-AllLoadedChannelStats -Ctx $Ctx
        $pStats = Get-PortabilityStats -RawState $Ctx.RawState
        $Ctx.PortabilityStatsCache = $pStats

        # Write manifest.json LAST so readers never see a manifest pointing to unwritten shards
        $Ctx.RevitCategoryNormVersion = [int]$script:RevitCategoryNormVersion
        $manifest = @{
            schemaVersion            = 2
            compactedAt              = $compactedAt
            appliedOpIds             = $appliedList
            catalogId                = [string]$Ctx.RawState['catalogId']
            catalogName              = [string]$Ctx.RawState['catalogName']
            channels                 = $Ctx.RawState['channels']
            channelGroups            = $Ctx.RawState['channelGroups']
            palettes                 = $Ctx.RawState['palettes']
            relatedCategories        = $Ctx.RawState['relatedCategories']
            relatedLinks             = $Ctx.RawState['relatedLinks']
            streamRules              = $Ctx.RawState['streamRules']
            channelStats             = $Ctx.ChannelStats
            portabilityStats         = $pStats
            revitCategoryNormVersion = [int]$script:RevitCategoryNormVersion
        }
        $manifestJson = ConvertTo-SafeJson $manifest
        Write-AtomicUtf8Text $manifestFile $manifestJson
        Write-LocalShardCache -Ctx $Ctx -RemotePath $manifestFile -CacheKey 'manifest' -JsonText $manifestJson

        # Clean up orphaned shards for deleted channels and superseded legacy snapshot.json
        foreach ($dirToClean in @($channelsDir, $searchTextDir)) {
            if ([System.IO.Directory]::Exists($dirToClean)) {
                foreach ($sf in [System.IO.Directory]::GetFiles($dirToClean, '*.json')) {
                    $sn = [System.IO.Path]::GetFileName($sf)
                    if (-not $sn.StartsWith('.tmp_') -and -not $activeSafeNames.ContainsKey($sn)) {
                        try { [System.IO.File]::Delete($sf) } catch {}
                    }
                }
            }
        }
        if ([System.IO.File]::Exists($legacySnapFile)) {
            try { [System.IO.File]::Delete($legacySnapFile) } catch {}
        }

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

    # In-memory dedup across workers avoids redundant File.Exists / write syscalls for identical thumbnails
    $writtenSet = $null
    if ($Ctx -is [System.Collections.IDictionary] -and $Ctx.ContainsKey('WrittenThumbIds')) {
        $writtenSet = $Ctx['WrittenThumbIds']
        if ($null -ne $writtenSet -and $writtenSet.ContainsKey($hash)) {
            return $hash
        }
    }

    $catPath = if ($Ctx.Connected -and $Ctx.CatalogPath) { [string]$Ctx.CatalogPath } else { '' }
    $isUncCatalog = ($catPath.StartsWith('\\'))

    if ($catPath -and -not $Ctx.ReadOnly) {
        $sharedThumb = [System.IO.Path]::Combine($catPath, 'thumbs', "$hash.jpg")
        if (-not [System.IO.File]::Exists($sharedThumb)) {
            try { Write-ContentAddressedBytes $sharedThumb $JpegBytes } catch {}
        }
        # Only mirror to local SSD cache during write when the shared catalog is on a UNC network share
        if ($isUncCatalog) {
            $localThumb = [System.IO.Path]::Combine($Ctx.Config['localCacheDir'], 'thumbs', "$hash.jpg")
            if (-not [System.IO.File]::Exists($localThumb)) {
                try { Write-ContentAddressedBytes $localThumb $JpegBytes } catch {}
            }
        }
    } else {
        $localThumb = [System.IO.Path]::Combine($Ctx.Config['localCacheDir'], 'thumbs', "$hash.jpg")
        if (-not [System.IO.File]::Exists($localThumb)) {
            try { Write-ContentAddressedBytes $localThumb $JpegBytes } catch {}
        }
    }

    if ($null -ne $writtenSet) {
        try { [void]$writtenSet.TryAdd($hash, $true) } catch {}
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
