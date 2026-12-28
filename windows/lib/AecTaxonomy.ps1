#requires -Version 5.1
# Pure PowerShell 5.1 AEC Taxonomy Loader, Phrase Stripper, Auto-Tagger & Suppression Merger
# Pure ASCII; non-ASCII vendor/alias labels load from UTF-8 JSON (aec-taxonomy.default.json).

$script:TaxonomyCache = @{}
$script:TaxRegexHint = New-Object System.Text.RegularExpressions.Regex('\\[bBsSdDwW.\-+*?^$()[\]{}|]', [System.Text.RegularExpressions.RegexOptions]::None)
$script:TaxShortWordRe = New-Object System.Text.RegularExpressions.Regex('^[a-z0-9]+$', [System.Text.RegularExpressions.RegexOptions]::None)
$script:TaxNonAsciiRe = New-Object System.Text.RegularExpressions.Regex('[^\x00-\x7F]', [System.Text.RegularExpressions.RegexOptions]::None)
$script:TaxClauseSplitRe = New-Object System.Text.RegularExpressions.Regex('(?:\r?\n|;|(?<=[.!?])\s+)+', [System.Text.RegularExpressions.RegexOptions]::None)
$script:TaxNameSepRe = New-Object System.Text.RegularExpressions.Regex('[_\-.]+', [System.Text.RegularExpressions.RegexOptions]::None)
$script:TaxIgnoreCase = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
$script:TaxDomainRe = New-Object System.Text.RegularExpressions.Regex('(?:https?://)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|us|ca|de|co))', $script:TaxIgnoreCase)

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
    $rxOpts = [System.Text.RegularExpressions.RegexOptions]::IgnoreCase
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
    $extLower = ([string]$FileExtension).Trim().ToLowerInvariant().TrimStart('.')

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
        $rawCat = if ($Metadata['revitRawCategory']) { [string]$Metadata['revitRawCategory'] } else { [string]$Metadata['revitCategory'] }
        $tCustomMap = $null
        if ($Taxonomy -is [System.Collections.IDictionary]) { $tCustomMap = $Taxonomy['revitCategoryMap'] }
        $normCat = Normalize-RevitCategory -RawCategory $rawCat -FileExtension $extLower -FilePath $FilePath -CustomMap $tCustomMap
        if ($normCat) { & $addTag 'Revit Category' $normCat }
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
    if ($extLower -eq 'rvt' -and (Test-SystemFamilyRvt -FilePath $FilePath)) {
        & $addTag 'Revit Category' 'System Families'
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

$script:RevitCategoryNormVersion = 1

$script:CanonicalRevitCategoryMap = @{
    'title block' = 'Title Blocks'
    'title blocks' = 'Title Blocks'
    'titleblock' = 'Title Blocks'
    'titleblocks' = 'Title Blocks'

    'system family' = 'System Families'
    'system families' = 'System Families'

    'annotation symbols' = 'Annotation Symbols > Generic Annotations'
    'annotations' = 'Annotation Symbols > Generic Annotations'
    'generic annotation' = 'Annotation Symbols > Generic Annotations'
    'generic annotations' = 'Annotation Symbols > Generic Annotations'
    'callout head' = 'Annotation Symbols > Callout Heads'
    'callout heads' = 'Annotation Symbols > Callout Heads'
    'elevation mark' = 'Annotation Symbols > Elevation Marks'
    'elevation marks' = 'Annotation Symbols > Elevation Marks'
    'grid head' = 'Annotation Symbols > Grid Heads'
    'grid heads' = 'Annotation Symbols > Grid Heads'
    'level head' = 'Annotation Symbols > Level Heads'
    'level heads' = 'Annotation Symbols > Level Heads'
    'north arrow' = 'Annotation Symbols > North Arrows'
    'north arrows' = 'Annotation Symbols > North Arrows'
    'section head' = 'Annotation Symbols > Section Marks'
    'section heads' = 'Annotation Symbols > Section Marks'
    'section mark' = 'Annotation Symbols > Section Marks'
    'section marks' = 'Annotation Symbols > Section Marks'
    'view reference' = 'Annotation Symbols > View Titles'
    'view references' = 'Annotation Symbols > View Titles'
    'view title' = 'Annotation Symbols > View Titles'
    'view titles' = 'Annotation Symbols > View Titles'
    'span direction symbol' = 'Annotation Symbols > Spot Symbols'
    'span direction symbols' = 'Annotation Symbols > Spot Symbols'
    'spot coordinate' = 'Annotation Symbols > Spot Symbols'
    'spot coordinates' = 'Annotation Symbols > Spot Symbols'
    'spot coordinate symbol' = 'Annotation Symbols > Spot Symbols'
    'spot coordinate symbols' = 'Annotation Symbols > Spot Symbols'
    'spot elevation' = 'Annotation Symbols > Spot Symbols'
    'spot elevations' = 'Annotation Symbols > Spot Symbols'
    'spot elevation symbol' = 'Annotation Symbols > Spot Symbols'
    'spot elevation symbols' = 'Annotation Symbols > Spot Symbols'
    'spot slope' = 'Annotation Symbols > Spot Symbols'
    'spot slopes' = 'Annotation Symbols > Spot Symbols'
    'spot slope symbol' = 'Annotation Symbols > Spot Symbols'
    'spot slope symbols' = 'Annotation Symbols > Spot Symbols'
    'revision cloud tag' = 'Annotation Symbols > Tags > Revision Cloud Tags'
    'revision cloud tags' = 'Annotation Symbols > Tags > Revision Cloud Tags'

    'baluster' = 'Railings > Balusters'
    'balusters' = 'Railings > Balusters'
    'post' = 'Railings > Balusters'
    'posts' = 'Railings > Balusters'
    'railing support' = 'Railings > Supports'
    'railing supports' = 'Railings > Supports'
    'supports' = 'Railings > Supports'
    'railing termination' = 'Railings > Terminations'
    'railing terminations' = 'Railings > Terminations'
    'terminations' = 'Railings > Terminations'
    'railing' = 'Railings'
    'railings' = 'Railings'
    'handrail' = 'Railings'
    'handrails' = 'Railings'
    'top rail' = 'Railings'
    'top rails' = 'Railings'

    'curtain wall panel' = 'Curtain Panels > Curtain Wall Panels'
    'curtain wall panels' = 'Curtain Panels > Curtain Wall Panels'
    'curtain panel by pattern' = 'Curtain Panels > Curtain Panel By Pattern'
    'curtain panels by pattern' = 'Curtain Panels > Curtain Panel By Pattern'
    'curtain panel' = 'Curtain Panels'
    'curtain panels' = 'Curtain Panels'

    'rebar shape' = 'Structural Rebar > Structural Rebar Shapes'
    'rebar shapes' = 'Structural Rebar > Structural Rebar Shapes'
    'structural rebar shape' = 'Structural Rebar > Structural Rebar Shapes'
    'structural rebar shapes' = 'Structural Rebar > Structural Rebar Shapes'
    'structural rebar' = 'Structural Rebar'
    'structural rebar coupler' = 'Structural Rebar Couplers'
    'structural rebar couplers' = 'Structural Rebar Couplers'

    'abutment' = 'Abutments'
    'abutments' = 'Abutments'
    'air terminal' = 'Air Terminals'
    'air terminals' = 'Air Terminals'
    'audio visual device' = 'Audio Visual Devices'
    'audio visual devices' = 'Audio Visual Devices'
    'bearing' = 'Bearings'
    'bearings' = 'Bearings'
    'cable tray fitting' = 'Cable Tray Fittings'
    'cable tray fittings' = 'Cable Tray Fittings'
    'casework' = 'Casework'
    'column' = 'Columns'
    'columns' = 'Columns'
    'communication device' = 'Communications Devices'
    'communication devices' = 'Communications Devices'
    'communications device' = 'Communications Devices'
    'communications devices' = 'Communications Devices'
    'conduit fitting' = 'Conduit Fittings'
    'conduit fittings' = 'Conduit Fittings'
    'data device' = 'Data Devices'
    'data devices' = 'Data Devices'
    'detail item' = 'Detail Items'
    'detail items' = 'Detail Items'
    'door' = 'Doors'
    'doors' = 'Doors'
    'duct accessory' = 'Duct Accessories'
    'duct accessories' = 'Duct Accessories'
    'duct fitting' = 'Duct Fittings'
    'duct fittings' = 'Duct Fittings'
    'electrical equipment' = 'Electrical Equipment'
    'electrical fixture' = 'Electrical Fixtures'
    'electrical fixtures' = 'Electrical Fixtures'
    'entourage' = 'Entourage'
    'fire alarm device' = 'Fire Alarm Devices'
    'fire alarm devices' = 'Fire Alarm Devices'
    'fire protection' = 'Fire Protection'
    'food service equipment' = 'Food Service Equipment'
    'furniture' = 'Furniture'
    'furniture system' = 'Furniture Systems'
    'furniture systems' = 'Furniture Systems'
    'generic model' = 'Generic Models'
    'generic models' = 'Generic Models'
    'hardscape' = 'Hardscape'
    'lighting device' = 'Lighting Devices'
    'lighting devices' = 'Lighting Devices'
    'lighting fixture' = 'Lighting Fixtures'
    'lighting fixtures' = 'Lighting Fixtures'
    'mass' = 'Mass'
    'mechanical control device' = 'Mechanical Control Devices'
    'mechanical control devices' = 'Mechanical Control Devices'
    'mechanical equipment' = 'Mechanical Equipment'
    'medical equipment' = 'Medical Equipment'
    'mep fabrication ductwork' = 'MEP Fabrication Ductwork'
    'nurse call device' = 'Nurse Call Devices'
    'nurse call devices' = 'Nurse Call Devices'
    'parking' = 'Parking'
    'pipe accessory' = 'Pipe Accessories'
    'pipe accessories' = 'Pipe Accessories'
    'pipe fitting' = 'Pipe Fittings'
    'pipe fittings' = 'Pipe Fittings'
    'planting' = 'Planting'
    'plumbing equipment' = 'Plumbing Equipment'
    'plumbing fixture' = 'Plumbing Fixtures'
    'plumbing fixtures' = 'Plumbing Fixtures'
    'profile' = 'Profiles'
    'profiles' = 'Profiles'
    'road' = 'Roads'
    'roads' = 'Roads'
    'security device' = 'Security Devices'
    'security devices' = 'Security Devices'
    'signage' = 'Signage'
    'site' = 'Site'
    'specialty equipment' = 'Specialty Equipment'
    'sprinkler' = 'Sprinklers'
    'sprinklers' = 'Sprinklers'
    'structural column' = 'Structural Columns'
    'structural columns' = 'Structural Columns'
    'structural connection' = 'Structural Connections'
    'structural connections' = 'Structural Connections'
    'structural foundation' = 'Structural Foundations'
    'structural foundations' = 'Structural Foundations'
    'structural framing' = 'Structural Framing'
    'structural stiffener' = 'Structural Stiffeners'
    'structural stiffeners' = 'Structural Stiffeners'
    'structural truss' = 'Structural Trusses'
    'structural trusses' = 'Structural Trusses'
    'telephone device' = 'Telephone Devices'
    'telephone devices' = 'Telephone Devices'
    'temporary structure' = 'Temporary Structures'
    'temporary structures' = 'Temporary Structures'
    'vertical circulation' = 'Vertical Circulation'
    'window' = 'Windows'
    'windows' = 'Windows'
}

function Test-SystemFamilyRvt {
    param([string]$FilePath, [string]$FileName = '')
    $norm = ([string]$FilePath).Replace('\', '/')
    $targetForExt = if ($norm) { $norm } else { $FileName }
    $ext = ''
    try { $ext = [System.IO.Path]::GetExtension($targetForExt).ToLowerInvariant() } catch {}
    if ($ext -and $ext -ne '.rvt') { return $false }

    $segs = $norm -split '/'
    for ($i = 0; $i -lt ($segs.Length - 1); $i++) {
        $seg = $segs[$i].Trim()
        if ($seg -match '^system\s*famil(y|ies)$') { return $true }
    }
    $base = if ($FileName) { $FileName } elseif ($segs.Length -gt 0) { $segs[$segs.Length - 1] } else { $norm }
    if ($base -match 'system\s*famil(y|ies)') { return $true }
    return $false
}

function Normalize-RevitCategory {
    param(
        [string]$RawCategory,
        [string]$FileExtension = '',
        [string]$FilePath = '',
        $CustomMap = $null
    )
    $ext = ([string]$FileExtension).Trim().ToLowerInvariant().TrimStart('.')
    if ($ext -eq 'rvt') {
        if (Test-SystemFamilyRvt -FilePath $FilePath) { return 'System Families' }
        return $null
    }
    if ($ext -and $ext -ne 'rfa' -and $ext -ne 'rft') {
        return $null
    }
    $trimmed = ([string]$RawCategory).Trim()
    if (-not $trimmed) { return $null }

    $lower = [regex]::Replace($trimmed.ToLowerInvariant(), '\s+', ' ')
    if ($CustomMap -is [System.Collections.IDictionary]) {
        foreach ($ck in $CustomMap.psbase.Keys) {
            if (([string]$ck).Trim().ToLowerInvariant() -eq $lower) {
                $cv = ([string]$CustomMap[$ck]).Trim()
                if ($cv) { return $cv }
            }
        }
    }

    if ($trimmed.Contains(' > ')) {
        $parts = New-Object System.Collections.ArrayList
        foreach ($p in ($trimmed -split ' > ')) {
            $pt = $p.Trim()
            if ($pt) { [void]$parts.Add($pt) }
        }
        if ($parts.Count -gt 0) { return ($parts -join ' > ') }
    }

    if ($script:CanonicalRevitCategoryMap.ContainsKey($lower)) {
        return [string]$script:CanonicalRevitCategoryMap[$lower]
    }

    if ($trimmed -match '^(.+?)\s+tags?$') {
        $base = [regex]::Replace($matches[1].Trim(), '\s+', ' ')
        if ($base) {
            if ($base -eq $base.ToLowerInvariant() -or ($base.Length -gt 3 -and $base -eq $base.ToUpperInvariant())) {
                $base = [regex]::Replace($base, '\b[a-zA-Z]', { param($m) $m.Value.ToUpperInvariant() })
            }
            return "Annotation Symbols > Tags > $base Tags"
        }
    }

    return $trimmed
}

function Update-ItemRevitCategoryInPlace {
    param($Item, $CustomMap = $null)
    if (-not ($Item -is [System.Collections.IDictionary])) { return $false }
    if ([string]$Item['itemType'] -ne 'file') { return $false }
    $ext = ([string]$Item['fileExtension']).Trim().ToLowerInvariant().TrimStart('.')
    $fp = [string]$Item['filePath']
    $meta = $Item['metadata']
    if (-not ($meta -is [System.Collections.IDictionary])) {
        $meta = @{}
        $Item['metadata'] = $meta
    }
    $tags = $Item['tags']
    if (-not ($tags -is [System.Collections.IDictionary])) {
        $tags = @{}
        $Item['tags'] = $tags
    }
    $autoApplied = $Item['autoAppliedTags']
    if (-not ($autoApplied -is [System.Collections.IDictionary])) { $autoApplied = @{} }
    $suppressed = $Item['suppressedAutoTags']
    $supSet = @{}
    if ($suppressed -is [System.Collections.IDictionary] -and $suppressed.ContainsKey('Revit Category')) {
        foreach ($sv in (Ensure-ArrayList $suppressed['Revit Category'])) { $supSet[([string]$sv).ToLowerInvariant()] = $true }
    }

    $changed = $false

    if ($ext -eq 'rfa' -or $ext -eq 'rft') {
        $rawCat = if ($meta['revitRawCategory']) { [string]$meta['revitRawCategory'] } elseif ($meta['revitCategory']) { [string]$meta['revitCategory'] } else { '' }
        if ($rawCat) {
            $normCat = Normalize-RevitCategory -RawCategory $rawCat -FileExtension $ext -FilePath $fp -CustomMap $CustomMap
            if ($normCat) {
                $curCat = [string]$meta['revitCategory']
                if ($normCat -ne $curCat) {
                    if (-not $meta['revitRawCategory'] -and $rawCat -ne $normCat) {
                        $meta['revitRawCategory'] = $rawCat
                    }
                    $meta['revitCategory'] = $normCat
                    $changed = $true
                } elseif (-not $meta['revitRawCategory'] -and $rawCat -ne $normCat) {
                    $meta['revitRawCategory'] = $rawCat
                    $changed = $true
                }
            }
        }

        if ($tags.ContainsKey('Revit Category')) {
            $newList = New-Object System.Collections.ArrayList
            $seen = @{}
            $tagChanged = $false
            foreach ($tv in (Ensure-ArrayList $tags['Revit Category'])) {
                $tvStr = [string]$tv
                $nv = Normalize-RevitCategory -RawCategory $tvStr -FileExtension $ext -FilePath $fp -CustomMap $CustomMap
                if (-not $nv) { $nv = $tvStr }
                if ($nv -ne $tvStr) { $tagChanged = $true }
                $nvLow = $nv.ToLowerInvariant()
                if (-not $seen.ContainsKey($nvLow)) {
                    $seen[$nvLow] = $true
                    [void]$newList.Add($nv)
                } else {
                    $tagChanged = $true
                }
            }
            if ($tagChanged) {
                $tags['Revit Category'] = $newList
                $changed = $true
            }
        } elseif ($meta['revitCategory'] -and -not $supSet.ContainsKey(([string]$meta['revitCategory']).ToLowerInvariant())) {
            $tags['Revit Category'] = @([string]$meta['revitCategory'])
            if (-not ($Item['autoAppliedTags'] -is [System.Collections.IDictionary])) { $Item['autoAppliedTags'] = @{} }
            $Item['autoAppliedTags']['Revit Category'] = @([string]$meta['revitCategory'])
            $changed = $true
        }

        if ($autoApplied.ContainsKey('Revit Category')) {
            $newAuto = New-Object System.Collections.ArrayList
            $seenA = @{}
            $autoChanged = $false
            foreach ($av in (Ensure-ArrayList $autoApplied['Revit Category'])) {
                $avStr = [string]$av
                $nv = Normalize-RevitCategory -RawCategory $avStr -FileExtension $ext -FilePath $fp -CustomMap $CustomMap
                if (-not $nv) { $nv = $avStr }
                if ($nv -ne $avStr) { $autoChanged = $true }
                $nvLow = $nv.ToLowerInvariant()
                if (-not $seenA.ContainsKey($nvLow)) {
                    $seenA[$nvLow] = $true
                    [void]$newAuto.Add($nv)
                } else {
                    $autoChanged = $true
                }
            }
            if ($autoChanged) {
                $autoApplied['Revit Category'] = $newAuto
                $changed = $true
            }
        }
    } elseif ($ext -eq 'rvt') {
        if (Test-SystemFamilyRvt -FilePath $fp) {
            if ([string]$meta['revitCategory'] -ne 'System Families') {
                $meta['revitCategory'] = 'System Families'
                $changed = $true
            }
            if (-not $supSet.ContainsKey('system families')) {
                $hasSf = $false
                if ($tags.ContainsKey('Revit Category')) {
                    foreach ($tv in (Ensure-ArrayList $tags['Revit Category'])) {
                        if (([string]$tv).ToLowerInvariant() -eq 'system families') { $hasSf = $true; break }
                    }
                }
                if (-not $hasSf) {
                    $nextT = New-Object System.Collections.ArrayList
                    if ($tags.ContainsKey('Revit Category')) {
                        foreach ($tv in (Ensure-ArrayList $tags['Revit Category'])) { [void]$nextT.Add($tv) }
                    }
                    [void]$nextT.Add('System Families')
                    $tags['Revit Category'] = $nextT
                    if (-not ($Item['autoAppliedTags'] -is [System.Collections.IDictionary])) { $Item['autoAppliedTags'] = @{} }
                    $Item['autoAppliedTags']['Revit Category'] = @('System Families')
                    $changed = $true
                }
            }
        } else {
            if ($meta.ContainsKey('revitCategory')) { $meta.Remove('revitCategory'); $changed = $true }
            if ($meta.ContainsKey('revitRawCategory')) { $meta.Remove('revitRawCategory'); $changed = $true }
            if ($autoApplied.ContainsKey('Revit Category')) {
                $autoValsLow = @{}
                foreach ($av in (Ensure-ArrayList $autoApplied['Revit Category'])) { $autoValsLow[([string]$av).ToLowerInvariant()] = $true }
                if ($tags.ContainsKey('Revit Category')) {
                    $kept = New-Object System.Collections.ArrayList
                    foreach ($tv in (Ensure-ArrayList $tags['Revit Category'])) {
                        if (-not $autoValsLow.ContainsKey(([string]$tv).ToLowerInvariant())) { [void]$kept.Add($tv) }
                    }
                    if ($kept.Count -gt 0) { $tags['Revit Category'] = $kept }
                    else { $tags.Remove('Revit Category') }
                }
                $autoApplied.Remove('Revit Category')
                $changed = $true
            }
        }
    }

    return $changed
}

