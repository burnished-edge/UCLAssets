#requires -Version 5.1
# Pure PowerShell 5.1 AEC Taxonomy Loader, Phrase Stripper, Auto-Tagger & Suppression Merger
# Pure ASCII; non-ASCII vendor/alias labels load from UTF-8 JSON (aec-taxonomy.default.json).

$script:TaxonomyCache = @{}
$script:TaxRegexHint = New-Object System.Text.RegularExpressions.Regex('\\[bBsSdDwW.\-+*?^$()[\]{}|]', [System.Text.RegularExpressions.RegexOptions]::Compiled)
$script:TaxShortWordRe = New-Object System.Text.RegularExpressions.Regex('^[a-z0-9]+$', [System.Text.RegularExpressions.RegexOptions]::Compiled)
$script:TaxNonAsciiRe = New-Object System.Text.RegularExpressions.Regex('[^\x00-\x7F]', [System.Text.RegularExpressions.RegexOptions]::Compiled)
$script:TaxClauseSplitRe = New-Object System.Text.RegularExpressions.Regex('(?:\r?\n|;|(?<=[.!?])\s+)+', [System.Text.RegularExpressions.RegexOptions]::Compiled)
$script:TaxNameSepRe = New-Object System.Text.RegularExpressions.Regex('[_\-.]+', [System.Text.RegularExpressions.RegexOptions]::Compiled)
$script:TaxIgnoreCaseCompiled = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::Compiled
$script:TaxDomainRe = New-Object System.Text.RegularExpressions.Regex('(?:https?://)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|us|ca|de|co))', $script:TaxIgnoreCaseCompiled)

function Get-DefaultTaxonomyPath {
    param([string]$ScriptDir, [string]$AppRoot)
    $candidates = @(
        [System.IO.Path]::Combine($ScriptDir, 'lib', 'aec-taxonomy.default.json'),
        [System.IO.Path]::Combine($AppRoot, 'data', 'aec-taxonomy.default.json'),
        [System.IO.Path]::Combine($AppRoot, 'app', 'lib', 'aec-taxonomy.default.json'),
        [System.IO.Path]::Combine($AppRoot, 'windows', 'lib', 'aec-taxonomy.default.json')
    )
    foreach ($c in $candidates) {
        if ($c -and [System.IO.File]::Exists($c)) { return $c }
    }
    return $candidates[0]
}

function Remove-DiacriticsAscii {
    param([string]$InputText)
    if ([string]::IsNullOrEmpty($InputText)) { return '' }
    # Fast path: pure ASCII strings need zero Unicode FormD decomposition
    if (-not $script:TaxNonAsciiRe.IsMatch($InputText)) { return $InputText }
    $norm = $InputText.Normalize([System.Text.NormalizationForm]::FormD)
    $sb = New-Object System.Text.StringBuilder($norm.Length)
    for ($i = 0; $i -lt $norm.Length; $i++) {
        $ch = $norm[$i]
        $cat = [System.Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch)
        if ($cat -ne [System.Globalization.UnicodeCategory]::NonSpacingMark) {
            [void]$sb.Append($ch)
        }
    }
    return $sb.ToString()
}

function Normalize-TaxonomyRuleArray {
    param($Raw)
    $list = New-Object System.Collections.ArrayList
    foreach ($item in (Ensure-ArrayList $Raw)) {
        if (-not ($item -is [System.Collections.IDictionary])) { continue }
        $canon = ([string]$item['canonical']).Trim()
        if (-not $canon) { continue }
        $aliases = New-Object System.Collections.ArrayList
        foreach ($a in (Ensure-ArrayList $item['aliases'])) {
            $ca = ([string]$a).Trim()
            if ($ca) { [void]$aliases.Add($ca) }
        }
        if ($aliases.Count -eq 0) { continue }
        $rule = @{
            canonical = $canon
            aliases   = $aliases
        }
        $exc = New-Object System.Collections.ArrayList
        if ($item.ContainsKey('excludePhrases')) {
            foreach ($e in (Ensure-ArrayList $item['excludePhrases'])) {
                $ce = ([string]$e).Trim()
                if ($ce) { [void]$exc.Add($ce) }
            }
        }
        if ($exc.Count -gt 0) { $rule['excludePhrases'] = $exc }
        [void]$list.Add($rule)
    }
    return ,$list
}

function Build-CompiledRuleGroup {
    param($Rules)
    $compiledList = New-Object System.Collections.ArrayList
    $rxOpts = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::Compiled
    foreach ($r in (Ensure-ArrayList $Rules)) {
        if (-not ($r -is [System.Collections.IDictionary])) { continue }
        $canon = [string]$r['canonical']
        if (-not $canon) { continue }

        $excRegexes = New-Object System.Collections.ArrayList
        if ($r.ContainsKey('excludePhrases')) {
            foreach ($ex in (Ensure-ArrayList $r['excludePhrases'])) {
                $cex = ([string]$ex).Trim()
                if ($cex) {
                    [void]$excRegexes.Add((New-Object System.Text.RegularExpressions.Regex([regex]::Escape($cex), $rxOpts)))
                }
            }
        }

        $compAliases = New-Object System.Collections.ArrayList
        foreach ($aRaw in (Ensure-ArrayList $r['aliases'])) {
            $alias = ([string]$aRaw).Trim()
            if (-not $alias) { continue }
            $isRx = $script:TaxRegexHint.IsMatch($alias)
            if ($isRx) {
                $rxObj = $null
                try { $rxObj = New-Object System.Text.RegularExpressions.Regex($alias, $rxOpts) } catch {}
                if ($null -ne $rxObj) {
                    [void]$compAliases.Add(@{ kind = 'regex'; regex = $rxObj; low = $alias.ToLowerInvariant() })
                } else {
                    $la = $alias.ToLowerInvariant()
                    [void]$compAliases.Add(@{ kind = 'plain'; low = $la; ascii = (Remove-DiacriticsAscii $la) })
                }
            } else {
                $la = $alias.ToLowerInvariant()
                $aa = Remove-DiacriticsAscii $la
                $isShort = ($la.Length -le 4 -and $script:TaxShortWordRe.IsMatch($la))
                $isShortAscii = ($aa.Length -le 4 -and $script:TaxShortWordRe.IsMatch($aa))
                $wRx = if ($isShort) { New-Object System.Text.RegularExpressions.Regex("\b$([regex]::Escape($la))\b", $rxOpts) } else { $null }
                $wRxAscii = if ($isShortAscii) {
                    if ($aa -eq $la -and $null -ne $wRx) { $wRx } else { New-Object System.Text.RegularExpressions.Regex("\b$([regex]::Escape($aa))\b", $rxOpts) }
                } else { $null }
                [void]$compAliases.Add(@{
                    kind       = $(if ($isShort -or $isShortAscii) { 'short' } else { 'plain' })
                    low        = $la
                    ascii      = $aa
                    sameAscii  = ($aa -eq $la)
                    wordRx     = $wRx
                    wordRxAsc  = $wRxAscii
                })
            }
        }

        [void]$compiledList.Add(@{
            canonical  = $canon
            excRegexes = $excRegexes
            aliases    = $compAliases
        })
    }
    return ,$compiledList
}

function New-CompiledTaxonomy {
    param($ValidatedTax)
    $ignLow = New-Object System.Collections.ArrayList
    foreach ($p in (Ensure-ArrayList $ValidatedTax['ignorePhrases'])) {
        $cp = ([string]$p).Trim().ToLowerInvariant()
        if ($cp) { [void]$ignLow.Add($cp) }
    }
    $stopSet = @{}
    foreach ($sw in (Ensure-ArrayList $ValidatedTax['materialStoplist'])) {
        $csw = ([string]$sw).Trim().ToLowerInvariant()
        if ($csw) { $stopSet[$csw] = $true }
    }
    return @{
        ignoreLow  = $ignLow
        stopSet    = $stopSet
        materials  = (Build-CompiledRuleGroup $ValidatedTax['materials'])
        systems    = (Build-CompiledRuleGroup $ValidatedTax['systems'])
        conditions = (Build-CompiledRuleGroup $ValidatedTax['conditions'])
        attributes = (Build-CompiledRuleGroup $ValidatedTax['attributes'])
        vendors    = (Build-CompiledRuleGroup $ValidatedTax['vendors'])
    }
}

function ConvertTo-ValidatedTaxonomy {
    param($Raw)
    if (-not ($Raw -is [System.Collections.IDictionary])) {
        throw 'Taxonomy must be a JSON object.'
    }
    $ver = 1
    if ($Raw['version']) { [void][int]::TryParse([string]$Raw['version'], [ref]$ver) }
    $ign = New-Object System.Collections.ArrayList
    foreach ($s in (Ensure-ArrayList $Raw['ignorePhrases'])) {
        $cs = ([string]$s).Trim()
        if ($cs) { [void]$ign.Add($cs) }
    }
    $stop = New-Object System.Collections.ArrayList
    foreach ($s in (Ensure-ArrayList $Raw['materialStoplist'])) {
        $cs = ([string]$s).Trim()
        if ($cs) { [void]$stop.Add($cs) }
    }
    $syns = New-Object System.Collections.ArrayList
    foreach ($grp in (Ensure-ArrayList $Raw['querySynonyms'])) {
        $gList = New-Object System.Collections.ArrayList
        foreach ($s in (Ensure-ArrayList $grp)) {
            $cs = ([string]$s).Trim().ToLowerInvariant()
            if ($cs) { [void]$gList.Add($cs) }
        }
        if ($gList.Count -ge 2) { [void]$syns.Add($gList) }
    }
    return @{
        version          = $ver
        ignorePhrases    = $ign
        materialStoplist = $stop
        querySynonyms    = $syns
        materials        = (Normalize-TaxonomyRuleArray $Raw['materials'])
        systems          = (Normalize-TaxonomyRuleArray $Raw['systems'])
        conditions       = (Normalize-TaxonomyRuleArray $Raw['conditions'])
        attributes       = (Normalize-TaxonomyRuleArray $Raw['attributes'])
        vendors          = (Normalize-TaxonomyRuleArray $Raw['vendors'])
    }
}

function Get-CachedTaxonomyFromFile {
    param([string]$FilePath, [bool]$IsOverride)
    $fi = New-Object System.IO.FileInfo($FilePath)
    $ticks = $fi.LastWriteTimeUtc.Ticks
    $cacheKey = "$FilePath|$IsOverride"
    if ($script:TaxonomyCache.ContainsKey($cacheKey)) {
        $hit = $script:TaxonomyCache[$cacheKey]
        if ($hit['ticks'] -eq $ticks) {
            return @{ taxonomy = $hit['taxonomy']; compiled = $hit['compiled']; isOverride = $IsOverride }
        }
    }
    $raw = ConvertFrom-SafeJson (Read-Utf8Text $FilePath)
    $val = ConvertTo-ValidatedTaxonomy $raw
    $comp = New-CompiledTaxonomy $val
    $script:TaxonomyCache[$cacheKey] = @{
        ticks    = $ticks
        taxonomy = $val
        compiled = $comp
    }
    return @{ taxonomy = $val; compiled = $comp; isOverride = $IsOverride }
}

function Get-AecTaxonomy {
    param($Ctx, [string]$ScriptDir = '')
    if ($Ctx.CatalogPath) {
        $overridePath = [System.IO.Path]::Combine($Ctx.CatalogPath, 'aec-taxonomy.json')
        if ([System.IO.File]::Exists($overridePath)) {
            try {
                return Get-CachedTaxonomyFromFile -FilePath $overridePath -IsOverride $true
            } catch {}
        }
    }
    $sDir = if ($ScriptDir) { $ScriptDir } else { [System.IO.Path]::Combine($Ctx.AppRoot, 'app') }
    $defPath = Get-DefaultTaxonomyPath -ScriptDir $sDir -AppRoot $Ctx.AppRoot
    if ([System.IO.File]::Exists($defPath)) {
        return Get-CachedTaxonomyFromFile -FilePath $defPath -IsOverride $false
    }
    $emptyTax = @{
        version          = 1
        ignorePhrases    = (New-Object System.Collections.ArrayList)
        materialStoplist = (New-Object System.Collections.ArrayList)
        querySynonyms    = (New-Object System.Collections.ArrayList)
        materials        = (New-Object System.Collections.ArrayList)
        systems          = (New-Object System.Collections.ArrayList)
        conditions       = (New-Object System.Collections.ArrayList)
        attributes       = (New-Object System.Collections.ArrayList)
        vendors          = (New-Object System.Collections.ArrayList)
    }
    return @{
        taxonomy   = $emptyTax
        compiled   = (New-CompiledTaxonomy $emptyTax)
        isOverride = $false
    }
}

function Save-AecTaxonomyOverride {
    param($Ctx, $TaxonomyObj)
    if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
    if (-not $Ctx.CatalogPath) { throw 'No catalog connected.' }
    $validated = ConvertTo-ValidatedTaxonomy $TaxonomyObj
    $overridePath = [System.IO.Path]::Combine($Ctx.CatalogPath, 'aec-taxonomy.json')
    Write-AtomicUtf8Text $overridePath (ConvertTo-SafeJson $validated)
    $script:TaxonomyCache.Clear()
    return $validated
}

function Reset-AecTaxonomyOverride {
    param($Ctx)
    if ($Ctx.ReadOnly) { throw 'READ_ONLY: Shared catalog is read-only.' }
    if (-not $Ctx.CatalogPath) { throw 'No catalog connected.' }
    $overridePath = [System.IO.Path]::Combine($Ctx.CatalogPath, 'aec-taxonomy.json')
    if ([System.IO.File]::Exists($overridePath)) {
        [System.IO.File]::Delete($overridePath)
    }
    $script:TaxonomyCache.Clear()
}

function Strip-IgnoredPhrases {
    param([string]$Text, $IgnorePhrases, $PreLowered = $null)
    if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
    $igs = $PreLowered
    if ($null -eq $igs) {
        $igs = New-Object System.Collections.ArrayList
        foreach ($p in (Ensure-ArrayList $IgnorePhrases)) {
            $cp = ([string]$p).Trim().ToLowerInvariant()
            if ($cp) { [void]$igs.Add($cp) }
        }
    }
    if ($igs.Count -eq 0) { return $Text }

    $clauses = $script:TaxClauseSplitRe.Split($Text)
    $kept = New-Object System.Collections.ArrayList
    foreach ($clause in $clauses) {
        $tr = $clause.Trim()
        if (-not $tr) { continue }
        $low = $tr.ToLowerInvariant()
        $skip = $false
        foreach ($ig in $igs) {
            if ($low.Contains($ig)) { $skip = $true; break }
        }
        if (-not $skip) { [void]$kept.Add($tr) }
    }
    return ($kept -join "`n")
}

function New-NormalizedSearchText {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) {
        return @{ raw = ''; low = ''; ascii = ''; asciiRaw = ''; isPureAscii = $true }
    }
    $low = $Text.ToLowerInvariant()
    $isPureAscii = -not $script:TaxNonAsciiRe.IsMatch($Text)
    if ($isPureAscii) {
        return @{ raw = $Text; low = $low; ascii = $low; asciiRaw = $Text; isPureAscii = $true }
    }
    $asciiRaw = Remove-DiacriticsAscii $Text
    return @{ raw = $Text; low = $low; ascii = $asciiRaw.ToLowerInvariant(); asciiRaw = $asciiRaw; isPureAscii = $false }
}

function Test-CompiledTaxonomyRule {
    param($NormText, $CompRule)
    if ([string]::IsNullOrEmpty([string]$NormText['raw'])) { return $false }

    $t = $NormText
    if ($CompRule['excRegexes'].Count -gt 0) {
        $hay = [string]$NormText['raw']
        $modified = $false
        foreach ($exRx in $CompRule['excRegexes']) {
            if ($exRx.IsMatch($hay)) {
                $hay = $exRx.Replace($hay, ' ')
                $modified = $true
            }
        }
        if ($modified) {
            $t = New-NormalizedSearchText $hay
        }
    }

    $raw = [string]$t['raw']
    $low = [string]$t['low']
    $ascii = [string]$t['ascii']
    $isPureAscii = [bool]$t['isPureAscii']

    foreach ($a in $CompRule['aliases']) {
        $kind = [string]$a['kind']
        if ($kind -eq 'plain') {
            if ($low.Contains([string]$a['low'])) { return $true }
            if (-not $isPureAscii -or -not [bool]$a['sameAscii']) {
                if ($ascii.Contains([string]$a['ascii'])) { return $true }
            }
        } elseif ($kind -eq 'short') {
            $la = [string]$a['low']
            if ($low.Contains($la)) {
                $rx = $a['wordRx']
                if ($null -eq $rx -or $rx.IsMatch($low)) { return $true }
            }
            if (-not $isPureAscii -or -not [bool]$a['sameAscii']) {
                $aa = [string]$a['ascii']
                if ($ascii.Contains($aa)) {
                    $rxA = $a['wordRxAsc']
                    if ($null -eq $rxA -or $rxA.IsMatch($ascii)) { return $true }
                }
            }
        } else {
            $rx = $a['regex']
            if ($rx.IsMatch($raw)) { return $true }
            if (-not $isPureAscii -and $rx.IsMatch([string]$t['asciiRaw'])) { return $true }
        }
    }
    return $false
}

function Test-TaxonomyAlias {
    param([string]$Text, [string]$Alias)
    if ([string]::IsNullOrEmpty($Text) -or [string]::IsNullOrEmpty($Alias)) { return $false }
    $isRegex = $script:TaxRegexHint.IsMatch($Alias)
    if ($isRegex) {
        try {
            if ([regex]::IsMatch($Text, $Alias, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) { return $true }
            $ascii = Remove-DiacriticsAscii $Text
            if ($ascii -ne $Text -and [regex]::IsMatch($ascii, $Alias, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) { return $true }
            return $false
        } catch {
            return $Text.ToLowerInvariant().Contains($Alias.ToLowerInvariant())
        }
    }

    $lowT = $Text.ToLowerInvariant()
    $lowA = $Alias.ToLowerInvariant()
    if ($lowT.Contains($lowA)) {
        if ($lowA.Length -le 4 -and $script:TaxShortWordRe.IsMatch($lowA)) {
            return [regex]::IsMatch($Text, "\b$([regex]::Escape($lowA))\b", [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
        }
        return $true
    }

    $asciiT = (Remove-DiacriticsAscii $lowT)
    $asciiA = (Remove-DiacriticsAscii $lowA)
    if ($asciiT.Contains($asciiA)) {
        if ($asciiA.Length -le 4 -and $script:TaxShortWordRe.IsMatch($asciiA)) {
            return [regex]::IsMatch($asciiT, "\b$([regex]::Escape($asciiA))\b", [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
        }
        return $true
    }
    return $false
}

function Test-TaxonomyRule {
    param([string]$Text, $Rule)
    if ([string]::IsNullOrEmpty($Text)) { return $false }
    $hay = $Text
    if ($Rule.ContainsKey('excludePhrases')) {
        foreach ($ex in (Ensure-ArrayList $Rule['excludePhrases'])) {
            $cex = [string]$ex
            if ($cex) {
                $hay = [regex]::Replace($hay, [regex]::Escape($cex), ' ', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
            }
        }
    }
    foreach ($alias in (Ensure-ArrayList $Rule['aliases'])) {
        if (Test-TaxonomyAlias $hay ([string]$alias)) { return $true }
    }
    return $false
}

function Resolve-EffectiveAutoTagProfile {
    param([string]$Profile, [string]$Ext)
    if ($Profile -and $Profile -ne 'general') { return $Profile }
    $e = ([string]$Ext).TrimStart('.').ToLowerInvariant()
    if ($e -eq 'rfa' -or $e -eq 'rft') { return 'families' }
    if ($e -eq 'pat' -or $e -eq 'bhx') { return 'materials_hatches' }
    if ($e -in @('pdf', 'docx', 'xlsx', 'pptx')) { return 'documents' }
    return 'details'
}

function Find-VendorInCompiled {
    param($NormText, $CompVendors)
    if ([string]::IsNullOrEmpty([string]$NormText['raw'])) { return $null }
    foreach ($v in $CompVendors) {
        if (Test-CompiledTaxonomyRule -NormText $NormText -CompRule $v) { return [string]$v['canonical'] }
    }
    return $null
}

function Invoke-TaxonomyAutoTagging {
    param(
        [string]$FilePath,
        [string]$DisplayName,
        [string]$FileExtension,
        $FolderSegments,
        $Metadata,
        [string]$Profile = 'general',
        $Taxonomy,
        $ExtraMaterialValues = $null,
        $CompiledTaxonomy = $null
    )
    $eff = Resolve-EffectiveAutoTagProfile -Profile $Profile -Ext $FileExtension
    if ($eff -eq 'off') {
        return @{ taxonomyTags = @{}; needsClassification = $false }
    }

    $comp = $CompiledTaxonomy
    if ($null -eq $comp) {
        $comp = New-CompiledTaxonomy $Taxonomy
    }

    $tags = @{}
    $addTag = {
        param([string]$K, [string]$V)
        $cv = ([string]$V).Trim()
        if (-not $cv) { return }
        if (-not $tags.ContainsKey($K)) { $tags[$K] = New-Object System.Collections.ArrayList }
        $exists = $false
        $cvLow = $cv.ToLowerInvariant()
        foreach ($ev in $tags[$K]) {
            if (([string]$ev).ToLowerInvariant() -eq $cvLow) { $exists = $true; break }
        }
        if (-not $exists) { [void]$tags[$K].Add($cv) }
    }

    $segList = Ensure-ArrayList $FolderSegments
    $parentFolder = if ($segList.Count -gt 0) { $segList -join ' ' } else { [System.IO.Path]::GetFileName([System.IO.Path]::GetDirectoryName($FilePath)) }
    $nameCtx = $script:TaxNameSepRe.Replace("$DisplayName $parentFolder", ' ')

    $rawText = if ($Metadata['extractedText']) { [string]$Metadata['extractedText'] } else { '' }
    if ($eff -eq 'documents' -and $rawText.Length -gt 2000) {
        $rawText = $rawText.Substring(0, 2000)
    }

    $cleanedBody = Strip-IgnoredPhrases -Text $rawText -IgnorePhrases $null -PreLowered $comp['ignoreLow']
    $parts = New-Object System.Collections.ArrayList
    if ($nameCtx) { [void]$parts.Add($nameCtx) }
    if ($cleanedBody) { [void]$parts.Add($cleanedBody) }
    if ($Metadata['revitDescription']) { [void]$parts.Add([string]$Metadata['revitDescription']) }
    if ($Metadata['revitSheetName']) { [void]$parts.Add([string]$Metadata['revitSheetName']) }
    if ($Metadata['revitFamily']) { [void]$parts.Add([string]$Metadata['revitFamily']) }
    if ($Metadata['patDescription']) { [void]$parts.Add([string]$Metadata['patDescription']) }
    $combined = $parts -join "`n"
    $normCombined = New-NormalizedSearchText $combined

    # Manufacturer resolution order (pre-normalized once per candidate string)
    $compVendors = $comp['vendors']
    if ($Metadata['revitManufacturer']) {
        $mfrStr = [string]$Metadata['revitManufacturer']
        $mv = Find-VendorInCompiled (New-NormalizedSearchText $mfrStr) $compVendors
        $chosen = if ($mv) { $mv } else { $mfrStr }
        & $addTag 'Manufacturer' $chosen
    } else {
        $foundV = $null
        if ($Metadata['revitUrl']) {
            $dm = $script:TaxDomainRe.Match([string]$Metadata['revitUrl'])
            if ($dm.Success) { $foundV = Find-VendorInCompiled (New-NormalizedSearchText $dm.Groups[1].Value) $compVendors }
        }
        if (-not $foundV -and $rawText) {
            $dm2 = $script:TaxDomainRe.Match($rawText)
            if ($dm2.Success) { $foundV = Find-VendorInCompiled (New-NormalizedSearchText $dm2.Groups[1].Value) $compVendors }
        }
        if (-not $foundV -and $nameCtx) { $foundV = Find-VendorInCompiled (New-NormalizedSearchText $nameCtx) $compVendors }
        if (-not $foundV -and $cleanedBody) { $foundV = Find-VendorInCompiled (New-NormalizedSearchText $cleanedBody) $compVendors }
        if ($foundV) { & $addTag 'Manufacturer' $foundV }
    }

    # Materials with pre-built stoplist filtering
    $stopSet = $comp['stopSet']
    $extraMats = New-Object System.Collections.ArrayList
    foreach ($em in (Ensure-ArrayList $ExtraMaterialValues)) {
        $cm = ([string]$em).Trim()
        if (-not $cm) { continue }
        $lm = $cm.ToLowerInvariant()
        if ($stopSet.ContainsKey($lm) -or $lm.StartsWith('default ') -or $lm -eq 'by layer' -or $lm -eq 'bylayer') { continue }
        [void]$extraMats.Add($cm)
    }
    $normMat = if ($extraMats.Count -gt 0) {
        New-NormalizedSearchText ("$combined`n$($extraMats -join "`n")")
    } else {
        $normCombined
    }

    $matCount = 0
    foreach ($rule in $comp['materials']) {
        if (Test-CompiledTaxonomyRule -NormText $normMat -CompRule $rule) {
            & $addTag 'Material / Finish' ([string]$rule['canonical'])
            $matCount++
        }
    }

    if ($eff -eq 'details') {
        foreach ($rule in $comp['systems']) {
            if (Test-CompiledTaxonomyRule -NormText $normCombined -CompRule $rule) { & $addTag 'System' ([string]$rule['canonical']) }
        }
        foreach ($rule in $comp['conditions']) {
            if (Test-CompiledTaxonomyRule -NormText $normCombined -CompRule $rule) { & $addTag 'Condition' ([string]$rule['canonical']) }
        }
        if ($matCount -ge 2) { & $addTag 'Condition' 'Material Transition' }
        foreach ($rule in $comp['attributes']) {
            if (Test-CompiledTaxonomyRule -NormText $normCombined -CompRule $rule) { & $addTag 'Attributes' ([string]$rule['canonical']) }
        }
    } elseif ($eff -eq 'families') {
        if ($Metadata['revitCategory']) { & $addTag 'Revit Category' ([string]$Metadata['revitCategory']) }
        if ($Metadata['revitHostType']) { & $addTag 'Host / Placement' ([string]$Metadata['revitHostType']) }
        foreach ($rule in $comp['attributes']) {
            if (Test-CompiledTaxonomyRule -NormText $normCombined -CompRule $rule) { & $addTag 'Attributes' ([string]$rule['canonical']) }
        }
        if ($Metadata['revitDesignDimension']) {
            & $addTag 'Attributes' ([string]$Metadata['revitDesignDimension']).ToUpperInvariant()
        }
    } elseif ($eff -eq 'documents') {
        foreach ($rule in $comp['systems']) {
            if (Test-CompiledTaxonomyRule -NormText $normCombined -CompRule $rule) { & $addTag 'System' ([string]$rule['canonical']) }
        }
    }

    $hasMat = ($tags.ContainsKey('Material / Finish') -and $tags['Material / Finish'].Count -gt 0)
    $hasVen = ($tags.ContainsKey('Manufacturer') -and $tags['Manufacturer'].Count -gt 0)
    $needsCls = (($eff -eq 'details' -or $eff -eq 'families') -and -not $hasMat -and -not $hasVen)

    return @{
        taxonomyTags        = (Normalize-TagMap $tags)
        needsClassification = $needsCls
    }
}

function Merge-AutoTagsWithSuppression {
    param($ExistingTags, $ExistingAutoApplied, $SuppressedAutoTags, $NewAutoTags)
    $prevAuto = @{}
    if ($ExistingAutoApplied -is [System.Collections.IDictionary]) {
        foreach ($k in $ExistingAutoApplied.psbase.Keys) {
            $set = @{}
            foreach ($v in (Ensure-ArrayList $ExistingAutoApplied[$k])) { $set[([string]$v).ToLowerInvariant()] = $true }
            $prevAuto[([string]$k).ToLowerInvariant()] = $set
        }
    }

    $suppressed = @{}
    if ($SuppressedAutoTags -is [System.Collections.IDictionary]) {
        foreach ($k in $SuppressedAutoTags.psbase.Keys) {
            $set = @{}
            foreach ($v in (Ensure-ArrayList $SuppressedAutoTags[$k])) { $set[([string]$v).ToLowerInvariant()] = $true }
            $suppressed[([string]$k).ToLowerInvariant()] = $set
        }
    }

    $merged = @{}
    $applied = @{}

    if ($ExistingTags -is [System.Collections.IDictionary]) {
        foreach ($k in $ExistingTags.psbase.Keys) {
            $kl = ([string]$k).ToLowerInvariant()
            $autoSet = if ($prevAuto.ContainsKey($kl)) { $prevAuto[$kl] } else { $null }
            foreach ($v in (Ensure-ArrayList $ExistingTags[$k])) {
                if ($null -ne $autoSet -and $autoSet.ContainsKey(([string]$v).ToLowerInvariant())) { continue }
                if (-not $merged.ContainsKey($k)) { $merged[$k] = New-Object System.Collections.ArrayList }
                [void]$merged[$k].Add($v)
            }
        }
    }

    if ($NewAutoTags -is [System.Collections.IDictionary]) {
        foreach ($k in $NewAutoTags.psbase.Keys) {
            $kl = ([string]$k).ToLowerInvariant()
            $supSet = if ($suppressed.ContainsKey($kl)) { $suppressed[$kl] } else { $null }
            foreach ($v in (Ensure-ArrayList $NewAutoTags[$k])) {
                if ($null -ne $supSet -and $supSet.ContainsKey(([string]$v).ToLowerInvariant())) { continue }
                if (-not $applied.ContainsKey($k)) { $applied[$k] = New-Object System.Collections.ArrayList }
                [void]$applied[$k].Add($v)
                if (-not $merged.ContainsKey($k)) { $merged[$k] = New-Object System.Collections.ArrayList }
                [void]$merged[$k].Add($v)
            }
        }
    }

    return @{
        mergedTags      = (Normalize-TagMap $merged)
        appliedAutoTags = (Normalize-TagMap $applied)
    }
}
