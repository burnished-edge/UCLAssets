#requires -Version 5.1
# Pure PowerShell 5.1 + .NET 4.8 GAC PAT/BHX Manager & AVAIL-Parity Format Parsers
# Zero external DLLs, zero inline C# compilation, pure ASCII.

function ConvertTo-ZlibHexString {
    param([string]$Text)
    $raw = [System.Text.Encoding]::UTF8.GetBytes($Text)
    # Adler-32 checksum
    [uint32]$s1 = 1
    [uint32]$s2 = 0
    for ($i = 0; $i -lt $raw.Length; $i++) {
        $s1 = ($s1 + [uint32]$raw[$i]) % 65521
        $s2 = ($s2 + $s1) % 65521
    }
    [uint32]$adler = ($s2 -shl 16) -bor $s1

    $ms = New-Object System.IO.MemoryStream
    $ms.WriteByte(0x78)
    $ms.WriteByte(0x9C)
    $ds = New-Object System.IO.Compression.DeflateStream($ms, [System.IO.Compression.CompressionMode]::Compress, $true)
    $ds.Write($raw, 0, $raw.Length)
    $ds.Dispose()
    $ms.WriteByte([byte](($adler -shr 24) -band 0xFF))
    $ms.WriteByte([byte](($adler -shr 16) -band 0xFF))
    $ms.WriteByte([byte](($adler -shr 8) -band 0xFF))
    $ms.WriteByte([byte]($adler -band 0xFF))
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $sb = New-Object System.Text.StringBuilder($bytes.Length * 2)
    foreach ($b in $bytes) { [void]$sb.Append($b.ToString('x2')) }
    return $sb.ToString()
}

function Sanitize-PatName {
    param([string]$Name)
    $clean = [regex]::Replace(([string]$Name).Trim(), '[^A-Za-z0-9_$-]+', '_').TrimStart('_')
    if (-not $clean -or -not ($clean -match '^[A-Za-z0-9]')) {
        $clean = "P_$clean"
        if ($clean -eq 'P_') { $clean = 'P_HATCH' }
    }
    if ($clean.Length -gt 31) { $clean = $clean.Substring(0, 31) }
    return $clean
}

function Format-PatNumber {
    param([double]$Val, [int]$Decimals = 6)
    if ([double]::IsNaN($Val) -or [double]::IsInfinity($Val) -or [Math]::Abs($Val) -lt 1e-9) { return '0' }
    $r = [Math]::Round($Val, $Decimals)
    if ($r -eq 0) { return '0' }
    return $r.ToString('0.######', [System.Globalization.CultureInfo]::InvariantCulture)
}

function Parse-PatText {
    param([string]$Text)
    $norm = ([string]$Text).TrimStart([char]0xFEFF)
    $rawLines = $norm -split "`r?`n"
    $hasTrailingBlank = ($rawLines.Length -gt 0 -and [string]::IsNullOrWhiteSpace($rawLines[$rawLines.Length - 1]))

    $fileUnits = 'UNKNOWN'
    $fileType = 'UNKNOWN'
    $fileVersion = $null
    $pendingType = $null
    $pendingUnits = $null

    $patterns = New-Object System.Collections.ArrayList
    $current = $null
    $inv = [System.Globalization.CultureInfo]::InvariantCulture

    for ($i = 0; $i -lt $rawLines.Length; $i++) {
        $raw = $rawLines[$i]
        $trimmed = $raw.Trim()
        if (-not $trimmed) { continue }

        if ($trimmed -match '^;%\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$') {
            $dk = $Matches[1].ToUpperInvariant()
            $dv = $Matches[2].Trim().ToUpperInvariant()
            if ($dk -eq 'VERSION') {
                $fileVersion = $dv
            } elseif ($dk -eq 'UNITS') {
                $u = if ($dv.StartsWith('MM') -or $dv -eq 'METRIC') { 'MM' } elseif ($dv.StartsWith('IN')) { 'INCH' } else { 'UNKNOWN' }
                if ($null -eq $current) {
                    if ($fileUnits -eq 'UNKNOWN') { $fileUnits = $u }
                    $pendingUnits = $u
                } else {
                    $current['units'] = $u
                }
            } elseif ($dk -eq 'TYPE') {
                $t = if ($dv -eq 'MODEL') { 'MODEL' } elseif ($dv -eq 'DRAFTING') { 'DRAFTING' } else { 'UNKNOWN' }
                if ($null -eq $current) {
                    if ($fileType -eq 'UNKNOWN') { $fileType = $t }
                    $pendingType = $t
                } else {
                    $current['type'] = $t
                }
            }
            continue
        }

        if ($trimmed.StartsWith(';')) { continue }

        if ($trimmed.StartsWith('*')) {
            if ($null -ne $current) { [void]$patterns.Add($current) }
            $body = $trimmed.Substring(1)
            $cIdx = $body.IndexOf(',')
            $pName = if ($cIdx -ge 0) { $body.Substring(0, $cIdx).Trim() } else { $body.Trim() }
            $pDesc = if ($cIdx -ge 0) { $body.Substring($cIdx + 1).Trim() } else { '' }
            $pType = if ($pendingType) { $pendingType } else { $fileType }
            $pUnits = if ($pendingUnits) { $pendingUnits } else { $fileUnits }
            $current = @{
                name        = $pName
                description = $pDesc
                type        = $pType
                units       = $pUnits
                version     = $fileVersion
                families    = (New-Object System.Collections.ArrayList)
            }
            $pendingType = $null
            $pendingUnits = $null
            continue
        }

        if ($null -ne $current) {
            $semi = $trimmed.IndexOf(';')
            $clean = if ($semi -ge 0) { $trimmed.Substring(0, $semi).Trim() } else { $trimmed }
            if (-not $clean) { continue }
            $parts = @($clean -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_.Length -gt 0 })
            if ($parts.Length -ge 5) {
                $nums = New-Object System.Collections.ArrayList
                $ok = $true
                foreach ($p in $parts) {
                    $v = 0.0
                    if ([double]::TryParse($p, [System.Globalization.NumberStyles]::Float, $inv, [ref]$v)) {
                        [void]$nums.Add($v)
                    } else {
                        $ok = $false; break
                    }
                }
                if ($ok -and $nums.Count -ge 5) {
                    $dashes = New-Object System.Collections.ArrayList
                    for ($d = 5; $d -lt $nums.Count; $d++) { [void]$dashes.Add([double]$nums[$d]) }
                    [void]$current['families'].Add(@{
                        angle      = [double]$nums[0]
                        xOrigin    = [double]$nums[1]
                        yOrigin    = [double]$nums[2]
                        deltaX     = [double]$nums[3]
                        deltaY     = [double]$nums[4]
                        dashes     = $dashes
                        rawLine    = $raw
                        lineNumber = ($i + 1)
                    })
                }
            }
        }
    }

    if ($null -ne $current) { [void]$patterns.Add($current) }

    $warnings = New-Object System.Collections.ArrayList
    if ($patterns.Count -eq 0) {
        [void]$warnings.Add(@{ severity = 'error'; code = 'NO_PATTERNS'; message = 'No valid *Pattern definitions found in file.' })
    } else {
        $seenNames = @{}
        foreach ($def in $patterns) {
            $nm = [string]$def['name']
            if (-not $nm) {
                [void]$warnings.Add(@{ severity = 'error'; code = 'EMPTY_NAME'; message = 'Pattern header is missing a name after "*".' })
            } else {
                if ($nm.Length -gt 31) {
                    [void]$warnings.Add(@{ severity = 'error'; code = 'NAME_TOO_LONG'; patternName = $nm; message = "Pattern name '$nm' exceeds 31-character limit." })
                }
                if (-not ($nm -match '^[A-Za-z0-9][A-Za-z0-9_$-]*$')) {
                    [void]$warnings.Add(@{ severity = 'error'; code = 'INVALID_NAME_CHARS'; patternName = $nm; message = "Pattern name '$nm' contains invalid characters." })
                }
                $lk = $nm.ToLowerInvariant()
                if ($seenNames.ContainsKey($lk)) {
                    [void]$warnings.Add(@{ severity = 'warning'; code = 'DUPLICATE_NAME'; patternName = $nm; message = "Duplicate pattern name '*$nm' in file." })
                }
                $seenNames[$lk] = $true
            }

            $minSpacing = if ($def['units'] -eq 'MM') { 0.1 } else { 0.005 }
            $denseFlagged = $false
            $dotFlagged = $false
            foreach ($fam in $def['families']) {
                if ($fam['rawLine'] -and ([string]$fam['rawLine']).Length -gt 80) {
                    [void]$warnings.Add(@{ severity = 'warning'; code = 'LINE_TOO_LONG'; patternName = $nm; lineNumber = $fam['lineNumber']; message = "Line $($fam['lineNumber']) exceeds 80 characters." })
                }
                if ($fam['dashes'].Count -gt 6) {
                    [void]$warnings.Add(@{ severity = 'error'; code = 'TOO_MANY_DASHES'; patternName = $nm; lineNumber = $fam['lineNumber']; message = "Line $($fam['lineNumber']) has more than 6 dash/gap segments." })
                }
                if (-not $denseFlagged -and [Math]::Abs([double]$fam['deltaY']) -gt 0 -and [Math]::Abs([double]$fam['deltaY']) -lt $minSpacing) {
                    $denseFlagged = $true
                    [void]$warnings.Add(@{ severity = 'warning'; code = 'OVERLY_DENSE'; patternName = $nm; lineNumber = $fam['lineNumber']; message = "Very dense line spacing (delta-y = $($fam['deltaY']))." })
                }
                if (-not $dotFlagged) {
                    foreach ($dv in $fam['dashes']) {
                        if ([double]$dv -eq 0.0) {
                            $dotFlagged = $true
                            [void]$warnings.Add(@{ severity = 'warning'; code = 'ZERO_LENGTH_DOT'; patternName = $nm; lineNumber = $fam['lineNumber']; message = 'Contains 0-length dot segment(s).' })
                            break
                        }
                    }
                }
            }
        }
    }

    if (-not $hasTrailingBlank -and $norm.Trim().Length -gt 0) {
        [void]$warnings.Add(@{ severity = 'warning'; code = 'MISSING_TRAILING_BLANK'; message = 'Missing trailing blank line.' })
    }

    return @{
        patterns             = $patterns
        fileUnits            = $fileUnits
        fileType             = $fileType
        fileVersion          = $fileVersion
        warnings             = $warnings
        hasTrailingBlankLine = $hasTrailingBlank
    }
}

function Scale-PatDefinition {
    param($Def, [double]$Factor)
    $newFams = New-Object System.Collections.ArrayList
    foreach ($f in $Def['families']) {
        $newDashes = New-Object System.Collections.ArrayList
        foreach ($d in $f['dashes']) {
            $val = if ([double]$d -eq 0.0) { 0.0 } else { [double]$d * $Factor }
            [void]$newDashes.Add($val)
        }
        [void]$newFams.Add(@{
            angle   = [double]$f['angle']
            xOrigin = ([double]$f['xOrigin'] * $Factor)
            yOrigin = ([double]$f['yOrigin'] * $Factor)
            deltaX  = ([double]$f['deltaX'] * $Factor)
            deltaY  = ([double]$f['deltaY'] * $Factor)
            dashes  = $newDashes
        })
    }
    return @{
        name        = $Def['name']
        description = $Def['description']
        type        = $Def['type']
        units       = $Def['units']
        families    = $newFams
    }
}

function Format-PatLine {
    param($Fam, [bool]$AutoFix = $false)
    $nums = New-Object System.Collections.ArrayList
    [void]$nums.Add([double]$Fam['angle'])
    [void]$nums.Add([double]$Fam['xOrigin'])
    [void]$nums.Add([double]$Fam['yOrigin'])
    [void]$nums.Add([double]$Fam['deltaX'])
    [void]$nums.Add([double]$Fam['deltaY'])
    $maxD = if ($AutoFix) { [Math]::Min(6, $Fam['dashes'].Count) } else { $Fam['dashes'].Count }
    for ($i = 0; $i -lt $maxD; $i++) { [void]$nums.Add([double]$Fam['dashes'][$i]) }
    $parts = @($nums | ForEach-Object { Format-PatNumber $_ 6 })
    $line = $parts -join ', '
    if ($AutoFix -and $line.Length -gt 80) {
        $parts = @($nums | ForEach-Object { Format-PatNumber $_ 4 })
        $line = $parts -join ','
    }
    return $line
}

function Format-PatDefinition {
    param($Def, [bool]$IncludeRevitHeader = $true, [bool]$AutoFix = $false)
    $lines = New-Object System.Collections.ArrayList
    if ($IncludeRevitHeader) {
        [void]$lines.Add(';%VERSION=3.0')
        if ($Def['units'] -and $Def['units'] -ne 'UNKNOWN') {
            [void]$lines.Add(";%UNITS=$($Def['units'])")
        }
    }
    $nm = if ($AutoFix) { Sanitize-PatName ([string]$Def['name']) } else { [string]$Def['name'] }
    $desc = ([string]$Def['description']) -replace '[\r\n]+', ' '
    $desc = $desc.Trim()
    if ($desc) { [void]$lines.Add("*$nm,$desc") } else { [void]$lines.Add("*$nm") }
    if ($IncludeRevitHeader -and $Def['type'] -and $Def['type'] -ne 'UNKNOWN') {
        [void]$lines.Add(";%TYPE=$($Def['type'])")
    }
    foreach ($fam in $Def['families']) {
        [void]$lines.Add((Format-PatLine $fam $AutoFix))
    }
    [void]$lines.Add('')
    return ($lines -join "`r`n")
}

function Clip-LineSegmentToBox {
    param([double]$X1, [double]$Y1, [double]$X2, [double]$Y2, [double]$W, [double]$H)
    $t0 = 0.0; $t1 = 1.0
    $dx = $X2 - $X1; $dy = $Y2 - $Y1
    $p = @(-$dx, $dx, -$dy, $dy)
    $q = @($X1, ($W - $X1), $Y1, ($H - $Y1))
    for ($i = 0; $i -lt 4; $i++) {
        if ([Math]::Abs($p[$i]) -lt 1e-12) {
            if ($q[$i] -lt 0) { return $null }
        } else {
            $r = $q[$i] / $p[$i]
            if ($p[$i] -lt 0) {
                if ($r -gt $t1) { return $null }
                if ($r -gt $t0) { $t0 = $r }
            } else {
                if ($r -lt $t0) { return $null }
                if ($r -lt $t1) { $t1 = $r }
            }
        }
    }
    if ($t1 -lt $t0) { return $null }
    return @{
        x1 = ($X1 + $t0 * $dx)
        y1 = ($Y1 + $t0 * $dy)
        x2 = ($X1 + $t1 * $dx)
        y2 = ($Y1 + $t1 * $dy)
    }
}

function Get-PatTileSegments {
    param($Def, [double]$TileSize = 0.0, [int]$MaxSegments = 1200)
    $ts = $TileSize
    if ($ts -le 0.0) {
        $spacings = New-Object System.Collections.ArrayList
        foreach ($fam in $Def['families']) {
            if ([Math]::Abs([double]$fam['deltaY']) -gt 1e-6) { [void]$spacings.Add([Math]::Abs([double]$fam['deltaY'])) }
            $per = 0.0
            foreach ($d in $fam['dashes']) { $per += [Math]::Abs([double]$d) }
            if ($per -gt 1e-6) { [void]$spacings.Add($per) }
        }
        if ($spacings.Count -eq 0) { $ts = 1.0 }
        else {
            $spacings.Sort()
            $med = [double]$spacings[[int][Math]::Floor($spacings.Count / 2)]
            $ts = [Math]::Max($med * 6.0, 1e-4)
        }
    }

    $segments = New-Object System.Collections.ArrayList
    $halfDiag = $ts * 1.41421356
    $cx = $ts * 0.5; $cy = $ts * 0.5

    foreach ($fam in $Def['families']) {
        if ($segments.Count -ge $MaxSegments) { break }
        $rad = ([double]$fam['angle']) * [Math]::PI / 180.0
        $ux = [Math]::Cos($rad); $uy = [Math]::Sin($rad)
        $vx = -$uy; $vy = $ux
        $dy = [double]$fam['deltaY']
        $stepY = if ([Math]::Abs($dy) -gt 1e-7) { $dy } else { $ts }
        $centerPerp = ($cx - [double]$fam['xOrigin']) * $vx + ($cy - [double]$fam['yOrigin']) * $vy
        $nCenter = [int][Math]::Round($centerPerp / $stepY)
        $nRadius = [Math]::Min(60, [int][Math]::Ceiling(($halfDiag * 1.15) / [Math]::Abs($stepY)) + 1)

        $dashPeriod = 0.0
        foreach ($d in $fam['dashes']) { $dashPeriod += [Math]::Abs([double]$d) }
        $hasDashes = ($fam['dashes'].Count -gt 0 -and $dashPeriod -gt 1e-7)

        for ($n = $nCenter - $nRadius; $n -le $nCenter + $nRadius; $n++) {
            if ($segments.Count -ge $MaxSegments) { break }
            $ox = [double]$fam['xOrigin'] + $n * ([double]$fam['deltaX'] * $ux + $dy * $vx)
            $oy = [double]$fam['yOrigin'] + $n * ([double]$fam['deltaX'] * $uy + $dy * $vy)
            $clipped = Clip-LineSegmentToBox ($ox - $ux * $halfDiag * 2) ($oy - $uy * $halfDiag * 2) ($ox + $ux * $halfDiag * 2) ($oy + $uy * $halfDiag * 2) $ts $ts
            if ($null -eq $clipped) { continue }

            if (-not $hasDashes) {
                [void]$segments.Add($clipped)
                continue
            }

            $tStart = ($clipped['x1'] - $ox) * $ux + ($clipped['y1'] - $oy) * $uy
            $tEnd = ($clipped['x2'] - $ox) * $ux + ($clipped['y2'] - $oy) * $uy
            $tMin = [Math]::Min($tStart, $tEnd)
            $tMax = [Math]::Max($tStart, $tEnd)
            $firstC = [int][Math]::Floor($tMin / $dashPeriod)
            $maxC = [Math]::Min($firstC + 100, [int][Math]::Ceiling($tMax / $dashPeriod))

            for ($c = $firstC; $c -le $maxC; $c++) {
                if ($segments.Count -ge $MaxSegments) { break }
                $cursor = $c * $dashPeriod
                foreach ($d in $fam['dashes']) {
                    $dv = [double]$d
                    $segLen = [Math]::Abs($dv)
                    if ($dv -ge 0.0) {
                        $drawLen = if ($dv -eq 0.0) { $ts * 0.006 } else { $segLen }
                        $a = [Math]::Max($cursor, $tMin)
                        $b = [Math]::Min($cursor + $drawLen, $tMax)
                        if ($b -gt ($a + 1e-9)) {
                            [void]$segments.Add(@{
                                x1 = ($ox + $ux * $a); y1 = ($oy + $uy * $a)
                                x2 = ($ox + $ux * $b); y2 = ($oy + $uy * $b)
                            })
                            if ($segments.Count -ge $MaxSegments) { break }
                        }
                    }
                    $cursor += $segLen
                }
            }
        }
    }

    return @{ segments = $segments; tileSize = $ts }
}

function Render-SegmentsToJpegBytes {
    param($Segments, [double]$MinX, [double]$MinY, [double]$SpanX, [double]$SpanY, [int]$SizePx = 800, [bool]$DrawBorder = $true)
    $bmp = New-Object System.Drawing.Bitmap($SizePx, $SizePx, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(30, 41, 59), 2.0)
        $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(203, 213, 225), 1.0)
        try {
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $g.Clear([System.Drawing.Color]::White)
            $pad = [int][Math]::Round($SizePx * 0.05)
            $drawSize = $SizePx - ($pad * 2)
            $maxSpan = [Math]::Max([Math]::Max($SpanX, $SpanY), 1e-6)
            $k = $drawSize / $maxSpan
            $ox = $pad + ($drawSize - $SpanX * $k) * 0.5
            $oy = $pad + ($drawSize - $SpanY * $k) * 0.5

            foreach ($s in $Segments) {
                $x1 = [float]($ox + ([double]$s['x1'] - $MinX) * $k)
                $y1 = [float]($SizePx - ($oy + ([double]$s['y1'] - $MinY) * $k))
                $x2 = [float]($ox + ([double]$s['x2'] - $MinX) * $k)
                $y2 = [float]($SizePx - ($oy + ([double]$s['y2'] - $MinY) * $k))
                $g.DrawLine($pen, $x1, $y1, $x2, $y2)
            }
            if ($DrawBorder) {
                $g.DrawRectangle($borderPen, $pad, $pad, $drawSize, $drawSize)
            }
        } finally {
            $pen.Dispose(); $borderPen.Dispose(); $g.Dispose()
        }

        $jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
        $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
        $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [int64]85)
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, $jpegCodec, $ep)
        $arr = $ms.ToArray()
        $ms.Dispose(); $ep.Dispose()
        return ,$arr
    } finally {
        $bmp.Dispose()
    }
}

function Parse-PatFileMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $text = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
        $parsed = Parse-PatText $text
        $first = if ($parsed['patterns'].Count -gt 0) { $parsed['patterns'][0] } else { $null }
        if ($null -ne $first) {
            $meta['patPatternName'] = [string]$first['name']
            if ($first['description']) { $meta['patDescription'] = [string]$first['description'] }
            $meta['patType'] = [string]$first['type']
            $meta['patUnits'] = [string]$first['units']
        } else {
            $meta['patType'] = [string]$parsed['fileType']
            $meta['patUnits'] = [string]$parsed['fileUnits']
        }
        $meta['patPatternCount'] = $parsed['patterns'].Count
        $lineCount = 0
        foreach ($p in $parsed['patterns']) { $lineCount += $p['families'].Count }
        $meta['patLineCount'] = $lineCount
        $warnMsgs = New-Object System.Collections.ArrayList
        foreach ($w in $parsed['warnings']) { [void]$warnMsgs.Add([string]$w['message']) }
        if ($warnMsgs.Count -gt 0) { $meta['patLintWarnings'] = $warnMsgs }

        if ($null -ne $first -and $first['families'].Count -gt 0) {
            $tile = Get-PatTileSegments $first 0.0 1200
            if ($tile['segments'].Count -gt 0) {
                $ts = [double]$tile['tileSize']
                $preview = Render-SegmentsToJpegBytes $tile['segments'] 0.0 0.0 $ts $ts 800 $true
            }
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Parse-BhxFileMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $xml = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
        $matches = [regex]::Matches($xml, '<Hatch\s+Name="([^"]+)"[^>]*>([\s\S]*?)</Hatch>', 'IgnoreCase')
        $meta['patType'] = 'DRAFTING'
        $meta['patUnits'] = 'INCH'
        $meta['patPatternCount'] = $matches.Count
        if ($matches.Count -gt 0) {
            $firstM = $matches[0]
            $meta['patPatternName'] = $firstM.Groups[1].Value
            $body = $firstM.Groups[2].Value
            $descM = [regex]::Match($body, '<Description>([\s\S]*?)</Description>', 'IgnoreCase')
            if ($descM.Success) { $meta['patDescription'] = $descM.Groups[1].Value.Trim() }

            $segs = New-Object System.Collections.ArrayList
            $inv = [System.Globalization.CultureInfo]::InvariantCulture
            $elMatches = [regex]::Matches($body, '<Element\s+[^>]*Type="Line"[^>]*/>', 'IgnoreCase')
            foreach ($em in $elMatches) {
                if ($segs.Count -ge 1000) { break }
                $tag = $em.Value
                $m1 = [regex]::Match($tag, 'X1="([^"]+)"', 'IgnoreCase')
                $m2 = [regex]::Match($tag, 'Y1="([^"]+)"', 'IgnoreCase')
                $m3 = [regex]::Match($tag, 'X2="([^"]+)"', 'IgnoreCase')
                $m4 = [regex]::Match($tag, 'Y2="([^"]+)"', 'IgnoreCase')
                if ($m1.Success -and $m2.Success -and $m3.Success -and $m4.Success) {
                    $x1 = [double]::Parse($m1.Groups[1].Value, $inv)
                    $y1 = [double]::Parse($m2.Groups[1].Value, $inv)
                    $x2 = [double]::Parse($m3.Groups[1].Value, $inv)
                    $y2 = [double]::Parse($m4.Groups[1].Value, $inv)
                    $cl = Clip-LineSegmentToBox $x1 $y1 $x2 $y2 1.0 1.0
                    if ($null -ne $cl) { [void]$segs.Add($cl) }
                }
            }
            $meta['patLineCount'] = $segs.Count
            if ($segs.Count -gt 0) {
                $preview = Render-SegmentsToJpegBytes $segs 0.0 0.0 1.0 1.0 800 $true
            }
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Export-PatBundlePs {
    param($Defs, [string]$Target, [string]$Units = 'INCH', [double]$ScaleFactor = 1.0, [string]$BundleName = 'UCLAssets_Hatches')
    $warnings = New-Object System.Collections.ArrayList
    $lines = New-Object System.Collections.ArrayList
    if ($Target -eq 'bluebeam-bhx') {
        $titleHex = ConvertTo-ZlibHexString $BundleName
        [void]$lines.Add('<?xml version="1.0" encoding="utf-8"?>')
        [void]$lines.Add('<BluebeamRevuHatchSet Version="1">')
        [void]$lines.Add("  <Title>$titleHex</Title>")
        $count = 0
        foreach ($rawDef in $Defs) {
            $unitToInch = if ($rawDef['units'] -eq 'MM') { 1.0 / 25.4 } else { 1.0 }
            $scaled = Scale-PatDefinition $rawDef ($ScaleFactor * $unitToInch)
            $tile = Get-PatTileSegments $scaled 0.5 450
            $segs = $tile['segments']
            $normDiv = 0.5
            if ($segs.Count -eq 0) {
                $auto = Get-PatTileSegments $scaled 0.0 300
                $segs = $auto['segments']
                $normDiv = [double]$auto['tileSize']
            }
            $nm = [System.Security.SecurityElement]::Escape((Sanitize-PatName ([string]$rawDef['name'])))
            $ds = [System.Security.SecurityElement]::Escape((if ($rawDef['description']) { [string]$rawDef['description'] } else { $nm }))
            [void]$lines.Add("  <Hatch Name=`"$nm`">")
            [void]$lines.Add("    <Description>$ds</Description>")
            [void]$lines.Add('    <ScaleX>1</ScaleX>')
            [void]$lines.Add('    <ScaleY>1</ScaleY>')
            [void]$lines.Add('    <Size>HalfInch</Size>')
            [void]$lines.Add('    <LineWidth>0.5</LineWidth>')
            foreach ($s in $segs) {
                $x1 = Format-PatNumber ([double]$s['x1'] / $normDiv) 6
                $y1 = Format-PatNumber ([double]$s['y1'] / $normDiv) 6
                $x2 = Format-PatNumber ([double]$s['x2'] / $normDiv) 6
                $y2 = Format-PatNumber ([double]$s['y2'] / $normDiv) 6
                [void]$lines.Add("    <Element Type=`"Line`" X1=`"$x1`" Y1=`"$y1`" X2=`"$x2`" Y2=`"$y2`" />")
            }
            [void]$lines.Add('  </Hatch>')
            $count++
        }
        [void]$lines.Add('</BluebeamRevuHatchSet>')
        [void]$lines.Add('')
        return @{ content = ($lines -join "`r`n"); warnings = $warnings; count = $count }
    }

    [void]$lines.Add("; $BundleName")
    [void]$lines.Add("; Compiled by UCLAssets ($Target)")
    if ($Target -eq 'revit-drafting' -or $Target -eq 'revit-model') {
        [void]$lines.Add(';%VERSION=3.0')
        [void]$lines.Add(";%UNITS=$Units")
    }
    [void]$lines.Add('')

    $seen = @{}
    $count = 0
    foreach ($rawDef in $Defs) {
        $uf = 1.0
        if ($rawDef['units'] -eq 'INCH' -and $Units -eq 'MM') { $uf = 25.4 }
        elseif ($rawDef['units'] -eq 'MM' -and $Units -eq 'INCH') { $uf = 1.0 / 25.4 }
        $scaled = Scale-PatDefinition $rawDef ($uf * $ScaleFactor)
        $nm = Sanitize-PatName ([string]$scaled['name'])
        $lk = $nm.ToLowerInvariant()
        if ($seen.ContainsKey($lk)) {
            [void]$warnings.Add("Name collision: '*$nm' appears multiple times.")
        } else {
            $seen[$lk] = $true
        }
        $desc = ([string]$scaled['description']) -replace '[\r\n]+', ' '
        $desc = $desc.Trim()
        if ($desc) { [void]$lines.Add("*$nm,$desc") } else { [void]$lines.Add("*$nm") }
        if ($Target -eq 'revit-drafting') { [void]$lines.Add(';%TYPE=DRAFTING') }
        elseif ($Target -eq 'revit-model') { [void]$lines.Add(';%TYPE=MODEL') }
        foreach ($fam in $scaled['families']) {
            [void]$lines.Add((Format-PatLine $fam $true))
        }
        [void]$lines.Add('')
        $count++
    }
    return @{ content = ($lines -join "`r`n"); warnings = $warnings; count = $count }
}

function Convert-TgaBytesToJpegBytes {
    param([byte[]]$Tga)
    if ($null -eq $Tga -or $Tga.Length -lt 18) { return $null }
    $idLen = [int]$Tga[0]
    $cmType = [int]$Tga[1]
    $imgType = [int]$Tga[2]
    $cmLen = [BitConverter]::ToUInt16($Tga, 5)
    $cmBpp = [int]$Tga[7]
    $w = [int][BitConverter]::ToUInt16($Tga, 12)
    $h = [int][BitConverter]::ToUInt16($Tga, 14)
    $bpp = [int]$Tga[16]
    $desc = [int]$Tga[17]
    if ($w -le 0 -or $h -le 0 -or $w -gt 4096 -or $h -gt 4096) { return $null }
    if ($imgType -ne 2 -and $imgType -ne 10) { return $null }
    if ($bpp -ne 24 -and $bpp -ne 32) { return $null }

    $bytesPerPix = [int]($bpp / 8)
    $cmBytes = if ($cmType -eq 1) { [int][Math]::Ceiling(($cmLen * $cmBpp) / 8.0) } else { 0 }
    $off = 18 + $idLen + $cmBytes
    $topDown = (($desc -band 0x20) -ne 0)

    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
        $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
        $bd = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::WriteOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $total = $w * $h
            $outBuf = New-Object byte[] ($total * 4)
            if ($imgType -eq 2) {
                for ($i = 0; $i -lt $total -and ($off + $bytesPerPix) -le $Tga.Length; $i++) {
                    $x = $i % $w
                    $ry = [int][Math]::Floor($i / $w)
                    $y = if ($topDown) { $ry } else { $h - 1 - $ry }
                    $dst = ($y * $w + $x) * 4
                    $outBuf[$dst] = $Tga[$off]
                    $outBuf[$dst + 1] = $Tga[$off + 1]
                    $outBuf[$dst + 2] = $Tga[$off + 2]
                    $outBuf[$dst + 3] = if ($bytesPerPix -eq 4) { $Tga[$off + 3] } else { [byte]255 }
                    $off += $bytesPerPix
                }
            } else {
                $pix = 0
                while ($pix -lt $total -and $off -lt $Tga.Length) {
                    $hdr = [int]$Tga[$off]; $off++
                    $cnt = ($hdr -band 0x7F) + 1
                    if (($hdr -band 0x80) -ne 0) {
                        if ($off + $bytesPerPix -gt $Tga.Length) { break }
                        $b = $Tga[$off]; $g = $Tga[$off + 1]; $r = $Tga[$off + 2]
                        $a = if ($bytesPerPix -eq 4) { $Tga[$off + 3] } else { [byte]255 }
                        $off += $bytesPerPix
                        for ($k = 0; $k -lt $cnt -and $pix -lt $total; $k++) {
                            $x = $pix % $w; $ry = [int][Math]::Floor($pix / $w)
                            $y = if ($topDown) { $ry } else { $h - 1 - $ry }
                            $dst = ($y * $w + $x) * 4
                            $outBuf[$dst] = $b; $outBuf[$dst + 1] = $g; $outBuf[$dst + 2] = $r; $outBuf[$dst + 3] = $a
                            $pix++
                        }
                    } else {
                        for ($k = 0; $k -lt $cnt -and $pix -lt $total -and ($off + $bytesPerPix) -le $Tga.Length; $k++) {
                            $x = $pix % $w; $ry = [int][Math]::Floor($pix / $w)
                            $y = if ($topDown) { $ry } else { $h - 1 - $ry }
                            $dst = ($y * $w + $x) * 4
                            $outBuf[$dst] = $Tga[$off]; $outBuf[$dst + 1] = $Tga[$off + 1]; $outBuf[$dst + 2] = $Tga[$off + 2]
                            $outBuf[$dst + 3] = if ($bytesPerPix -eq 4) { $Tga[$off + 3] } else { [byte]255 }
                            $off += $bytesPerPix
                            $pix++
                        }
                    }
                }
            }
            [System.Runtime.InteropServices.Marshal]::Copy($outBuf, 0, $bd.Scan0, $outBuf.Length)
        } finally { $bmp.UnlockBits($bd) }

        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBytes = $ms.ToArray()
        $ms.Dispose()
        return ,$pngBytes
    } finally {
        $bmp.Dispose()
    }
}

function Parse-UrlShortcutMetadata {
    param([string]$FilePath)
    $meta = @{}
    try {
        foreach ($line in [System.IO.File]::ReadAllLines($FilePath)) {
            $t = $line.Trim()
            if (-not $meta['targetUrl'] -and $t -imatch '^URL\s*=\s*(.+)$') {
                $meta['targetUrl'] = $Matches[1].Trim()
            }
        }
    } catch {}
    return @{ metadata = $meta; preview = $null }
}

function Parse-DwfMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $bytes = [System.IO.File]::ReadAllBytes($FilePath)
        $pkSig = [byte[]](0x50, 0x4B, 0x03, 0x04)
        $pkIdx = Find-BytePattern $bytes $pkSig 0
        if ($pkIdx -lt 0) { return @{ metadata = $meta; preview = $null } }
        $ms = New-Object System.IO.MemoryStream($bytes, $pkIdx, ($bytes.Length - $pkIdx))
        $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Read)
        try {
            $bestScore = -1
            foreach ($entry in $zip.Entries) {
                $ln = $entry.FullName.ToLowerInvariant()
                if ($ln -match '\.(png|jpg|jpeg)$' -and $entry.Length -gt 100) {
                    $score = if ($ln.Contains('thumbnail')) { 1000000 + $entry.Length } else { $entry.Length }
                    if ($score -gt $bestScore) {
                        $bestScore = $score
                        $es = $entry.Open()
                        $ems = New-Object System.IO.MemoryStream
                        $es.CopyTo($ems)
                        $preview = $ems.ToArray()
                        $ems.Dispose(); $es.Dispose()
                    }
                } elseif ($ln.EndsWith('manifest.xml') -or $ln.EndsWith('descriptor.xml')) {
                    $sr = New-Object System.IO.StreamReader($entry.Open())
                    $xml = $sr.ReadToEnd(); $sr.Dispose()
                    if ($xml -match 'version="([^"]+)"') { $meta['formatVersion'] = "DWF $($Matches[1])" }
                }
            }
        } finally { $zip.Dispose(); $ms.Dispose() }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Parse-PsdMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $buf = [System.IO.File]::ReadAllBytes($FilePath)
        if ($buf.Length -lt 26) { return @{ metadata = $meta; preview = $null } }
        $sig = [System.Text.Encoding]::ASCII.GetString($buf, 0, 4)
        if ($sig -ne '8BPS') { return @{ metadata = $meta; preview = $null } }

        $readU16BE = { param([int]$o) return (([int]$buf[$o] -shl 8) -bor [int]$buf[$o + 1]) }
        $readU32BE = { param([int]$o) return (([uint32]$buf[$o] -shl 24) -bor ([uint32]$buf[$o + 1] -shl 16) -bor ([uint32]$buf[$o + 2] -shl 8) -bor [uint32]$buf[$o + 3]) }

        $ver = & $readU16BE 4
        $meta['imageHeight'] = [int](& $readU32BE 14)
        $meta['imageWidth'] = [int](& $readU32BE 18)
        $depth = & $readU16BE 22
        $cm = & $readU16BE 24
        $cmName = switch ($cm) { 0 { 'Bitmap' } 1 { 'Grayscale' } 2 { 'Indexed' } 3 { 'RGB' } 4 { 'CMYK' } default { "Mode $cm" } }
        $meta['colorMode'] = "$cmName ($depth-bit)"
        $meta['formatVersion'] = if ($ver -eq 2) { 'PSB (Large Document)' } else { 'PSD' }

        $pos = 26
        if ($pos + 4 -gt $buf.Length) { return @{ metadata = $meta; preview = $null } }
        $cmLen = [int](& $readU32BE $pos); $pos += 4 + $cmLen
        if ($pos + 4 -gt $buf.Length) { return @{ metadata = $meta; preview = $null } }
        $resLen = [int](& $readU32BE $pos); $pos += 4
        $resEnd = [Math]::Min($buf.Length, $pos + $resLen)

        while ($pos + 12 -le $resEnd) {
            $rsig = [System.Text.Encoding]::ASCII.GetString($buf, $pos, 4)
            if ($rsig -ne '8BIM' -and $rsig -ne 'MeSa') { break }
            $pos += 4
            $resId = & $readU16BE $pos; $pos += 2
            $nLen = [int]$buf[$pos]; $pos += 1 + $nLen
            if (((1 + $nLen) % 2) -ne 0) { $pos++ }
            if ($pos + 4 -gt $resEnd) { break }
            $dLen = [int](& $readU32BE $pos); $pos += 4
            $dStart = $pos
            $dEnd = [Math]::Min($resEnd, $dStart + $dLen)
            if (($resId -eq 1036 -or $resId -eq 1033) -and $dLen -gt 28) {
                $fmt = & $readU32BE $dStart
                if ($fmt -eq 1 -and ($dStart + 30) -lt $dEnd -and $buf[$dStart + 28] -eq 0xFF -and $buf[$dStart + 29] -eq 0xD8) {
                    $jLen = $dEnd - ($dStart + 28)
                    $jArr = New-Object byte[] $jLen
                    [Array]::Copy($buf, $dStart + 28, $jArr, 0, $jLen)
                    $preview = $jArr
                    if ($resId -eq 1036) { break }
                }
            }
            $pos = $dStart + $dLen + ($dLen % 2)
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Parse-DxfMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $fi = New-Object System.IO.FileInfo($FilePath)
        $maxRead = [int][Math]::Min($fi.Length, 12 * 1024 * 1024)
        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $buf = New-Object byte[] $maxRead
        try { [void]$fs.Read($buf, 0, $maxRead) } finally { $fs.Dispose() }
        $text = [System.Text.Encoding]::GetEncoding(28591).GetString($buf)
        $lines = $text -split "`r?`n"

        $acadMap = @{
            'AC1009' = 'AutoCAD R11/R12'; 'AC1012' = 'AutoCAD R13'; 'AC1014' = 'AutoCAD R14'
            'AC1015' = 'AutoCAD 2000'; 'AC1018' = 'AutoCAD 2004'; 'AC1021' = 'AutoCAD 2007'
            'AC1024' = 'AutoCAD 2010'; 'AC1027' = 'AutoCAD 2013'; 'AC1032' = 'AutoCAD 2018+'
        }

        $thumbHex = New-Object System.Text.StringBuilder
        $inThumb = $false
        $inEnts = $false
        $segs = New-Object System.Collections.ArrayList
        $dxfTexts = New-Object System.Collections.ArrayList
        $dxfLayers = @{}
        $inv = [System.Globalization.CultureInfo]::InvariantCulture
        $i = 0

        while ($i + 1 -lt $lines.Length) {
            $code = $lines[$i].Trim()
            $val = $lines[$i + 1].Trim()
            $i += 2

            if ($code -eq '9' -and $val -eq '$ACADVER' -and ($i + 1) -lt $lines.Length) {
                if ($lines[$i].Trim() -eq '1') {
                    $vc = $lines[$i + 1].Trim()
                    $meta['dwgCode'] = $vc
                    $meta['dwgVersion'] = if ($acadMap.ContainsKey($vc)) { $acadMap[$vc] } else { $vc }
                    $i += 2
                }
                continue
            }
            if ($code -eq '0' -and $val -eq 'SECTION' -and ($i + 1) -lt $lines.Length) {
                if ($lines[$i].Trim() -eq '2') {
                    $sn = $lines[$i + 1].Trim().ToUpperInvariant()
                    $inThumb = ($sn -eq 'THUMBNAILIMAGE')
                    $inEnts = ($sn -eq 'ENTITIES')
                    $i += 2
                }
                continue
            }
            if ($code -eq '0' -and $val -eq 'ENDSEC') {
                $inThumb = $false; $inEnts = $false; continue
            }
            if ($inThumb -and $code -eq '310') {
                [void]$thumbHex.Append($val)
                continue
            }
            if ($inEnts -and $code -eq '8') {
                $lLow = $val.ToLowerInvariant()
                if ($val -and $lLow -ne '0' -and $lLow -ne 'defpoints' -and $dxfLayers.Count -lt 200) { $dxfLayers[$val] = $true }
                continue
            }
            if ($inEnts -and $code -eq '0') {
                $et = $val.ToUpperInvariant()
                if ($et -eq 'TEXT' -or $et -eq 'MTEXT' -or $et -eq 'ATTRIB') {
                    $tb = New-Object System.Text.StringBuilder
                    while (($i + 1) -lt $lines.Length -and $lines[$i].Trim() -ne '0') {
                        $ec = $lines[$i].Trim(); $ev = $lines[$i + 1]
                        $i += 2
                        if ($ec -eq '8') {
                            $lt = $ev.Trim(); $ll = $lt.ToLowerInvariant()
                            if ($lt -and $ll -ne '0' -and $ll -ne 'defpoints' -and $dxfLayers.Count -lt 200) { $dxfLayers[$lt] = $true }
                        } elseif ($ec -eq '1' -or $ec -eq '3') {
                            [void]$tb.Append($ev)
                        }
                    }
                    $cleanedTxt = [regex]::Replace($tb.ToString(), '\\P', "`n", 'IgnoreCase')
                    $cleanedTxt = [regex]::Replace($cleanedTxt, '\\[fFcChHwWtTqQaAoOlLkKpPxX][^;]*;', '')
                    $cleanedTxt = [regex]::Replace($cleanedTxt, '\\~', ' ')
                    $cleanedTxt = [regex]::Replace($cleanedTxt, '[{}]', '').Trim()
                    if ($cleanedTxt -and $dxfTexts.Count -lt 500) { [void]$dxfTexts.Add($cleanedTxt) }
                    continue
                }
                if ($segs.Count -ge 2000) { continue }
                if ($et -eq 'LINE') {
                    $x1 = 0.0; $y1 = 0.0; $x2 = 0.0; $y2 = 0.0
                    while (($i + 1) -lt $lines.Length -and $lines[$i].Trim() -ne '0') {
                        $ec = $lines[$i].Trim(); $evRaw = $lines[$i + 1].Trim(); $ev = 0.0
                        [void][double]::TryParse($evRaw, [System.Globalization.NumberStyles]::Float, $inv, [ref]$ev)
                        $i += 2
                        if ($ec -eq '8') { $ll = $evRaw.ToLowerInvariant(); if ($evRaw -and $ll -ne '0' -and $ll -ne 'defpoints' -and $dxfLayers.Count -lt 200) { $dxfLayers[$evRaw] = $true } }
                        elseif ($ec -eq '10') { $x1 = $ev } elseif ($ec -eq '20') { $y1 = $ev } elseif ($ec -eq '11') { $x2 = $ev } elseif ($ec -eq '21') { $y2 = $ev }
                    }
                    [void]$segs.Add(@{ x1 = $x1; y1 = $y1; x2 = $x2; y2 = $y2 })
                } elseif ($et -eq 'LWPOLYLINE') {
                    $pts = New-Object System.Collections.ArrayList
                    $curX = $null; $closed = $false
                    while (($i + 1) -lt $lines.Length -and $lines[$i].Trim() -ne '0') {
                        $ec = $lines[$i].Trim(); $evRaw = $lines[$i + 1].Trim(); $ev = 0.0
                        [void][double]::TryParse($evRaw, [System.Globalization.NumberStyles]::Float, $inv, [ref]$ev)
                        $i += 2
                        if ($ec -eq '8') { $ll = $evRaw.ToLowerInvariant(); if ($evRaw -and $ll -ne '0' -and $ll -ne 'defpoints' -and $dxfLayers.Count -lt 200) { $dxfLayers[$evRaw] = $true } }
                        elseif ($ec -eq '70' -and (([int]$ev -band 1) -eq 1)) { $closed = $true }
                        elseif ($ec -eq '10') { $curX = $ev }
                        elseif ($ec -eq '20' -and $null -ne $curX) { [void]$pts.Add(@{ x = $curX; y = $ev }); $curX = $null }
                    }
                    for ($p = 0; ($p + 1) -lt $pts.Count -and $segs.Count -lt 2000; $p++) {
                        [void]$segs.Add(@{ x1 = $pts[$p]['x']; y1 = $pts[$p]['y']; x2 = $pts[$p + 1]['x']; y2 = $pts[$p + 1]['y'] })
                    }
                    if ($closed -and $pts.Count -gt 2 -and $segs.Count -lt 2000) {
                        [void]$segs.Add(@{ x1 = $pts[$pts.Count - 1]['x']; y1 = $pts[$pts.Count - 1]['y']; x2 = $pts[0]['x']; y2 = $pts[0]['y'] })
                    }
                } elseif ($et -eq 'CIRCLE' -or $et -eq 'ARC') {
                    $cx = 0.0; $cy = 0.0; $r = 0.0; $a1 = 0.0; $a2 = 360.0
                    while (($i + 1) -lt $lines.Length -and $lines[$i].Trim() -ne '0') {
                        $ec = $lines[$i].Trim(); $evRaw = $lines[$i + 1].Trim(); $ev = 0.0
                        [void][double]::TryParse($evRaw, [System.Globalization.NumberStyles]::Float, $inv, [ref]$ev)
                        $i += 2
                        if ($ec -eq '8') { $ll = $evRaw.ToLowerInvariant(); if ($evRaw -and $ll -ne '0' -and $ll -ne 'defpoints' -and $dxfLayers.Count -lt 200) { $dxfLayers[$evRaw] = $true } }
                        elseif ($ec -eq '10') { $cx = $ev } elseif ($ec -eq '20') { $cy = $ev } elseif ($ec -eq '40') { $r = $ev } elseif ($ec -eq '50') { $a1 = $ev } elseif ($ec -eq '51') { $a2 = $ev }
                    }
                    if ($r -gt 0.0) {
                        $sw = if ($et -eq 'CIRCLE') { 360.0 } else { $a2 - $a1 }
                        if ($sw -le 0.0) { $sw += 360.0 }
                        $steps = [Math]::Max(8, [Math]::Min(32, [int][Math]::Round($sw / 15.0)))
                        for ($s = 0; $s -lt $steps -and $segs.Count -lt 2000; $s++) {
                            $r1 = ($a1 + $sw * $s / $steps) * [Math]::PI / 180.0
                            $r2 = ($a1 + $sw * ($s + 1) / $steps) * [Math]::PI / 180.0
                            [void]$segs.Add(@{
                                x1 = ($cx + [Math]::Cos($r1) * $r); y1 = ($cy + [Math]::Sin($r1) * $r)
                                x2 = ($cx + [Math]::Cos($r2) * $r); y2 = ($cy + [Math]::Sin($r2) * $r)
                            })
                        }
                    }
                }
            }
        }

        $allDxfTxt = New-Object System.Collections.ArrayList
        foreach ($dt in $dxfTexts) { [void]$allDxfTxt.Add($dt) }
        foreach ($lk in $dxfLayers.psbase.Keys) { [void]$allDxfTxt.Add([string]$lk) }
        if ($allDxfTxt.Count -gt 0) {
            $joined = ($allDxfTxt -join "`n").Trim()
            if ($joined.Length -gt 16384) { $joined = $joined.Substring(0, 16384) }
            $meta['extractedText'] = $joined
            $meta['extractedTextSource'] = 'dxf_text'
        }

        if ($thumbHex.Length -ge 80) {
            $hexStr = [regex]::Replace($thumbHex.ToString(), '[^0-9A-Fa-f]', '')
            if (($hexStr.Length % 2) -eq 0 -and $hexStr.Length -ge 80) {
                $dib = New-Object byte[] ($hexStr.Length / 2)
                for ($h = 0; $h -lt $dib.Length; $h++) { $dib[$h] = [Convert]::ToByte($hexStr.Substring($h * 2, 2), 16) }
                if ($dib[0] -eq 0x42 -and $dib[1] -eq 0x4D) {
                    $preview = $dib
                } else {
                    $hdrSz = [BitConverter]::ToUInt32($dib, 0)
                    $bpp = [BitConverter]::ToUInt16($dib, 14)
                    $clr = [BitConverter]::ToUInt32($dib, 32)
                    $pal = if ($bpp -le 8) { if ($clr -gt 0) { $clr } else { 1 -shl $bpp } } else { 0 }
                    $pixOff = [uint32](14 + $hdrSz + $pal * 4)
                    $bmp = New-Object byte[] (14 + $dib.Length)
                    $bmp[0] = 0x42; $bmp[1] = 0x4D
                    [Array]::Copy([BitConverter]::GetBytes([uint32]$bmp.Length), 0, $bmp, 2, 4)
                    [Array]::Copy([BitConverter]::GetBytes($pixOff), 0, $bmp, 10, 4)
                    [Array]::Copy($dib, 0, $bmp, 14, $dib.Length)
                    $preview = $bmp
                }
            }
        }

        if ($null -eq $preview -and $segs.Count -gt 0) {
            $minX = [double]::MaxValue; $minY = [double]::MaxValue
            $maxX = [double]::MinValue; $maxY = [double]::MinValue
            foreach ($s in $segs) {
                if ($s['x1'] -lt $minX) { $minX = $s['x1'] }; if ($s['x2'] -lt $minX) { $minX = $s['x2'] }
                if ($s['x1'] -gt $maxX) { $maxX = $s['x1'] }; if ($s['x2'] -gt $maxX) { $maxX = $s['x2'] }
                if ($s['y1'] -lt $minY) { $minY = $s['y1'] }; if ($s['y2'] -lt $minY) { $minY = $s['y2'] }
                if ($s['y1'] -gt $maxY) { $maxY = $s['y1'] }; if ($s['y2'] -gt $maxY) { $maxY = $s['y2'] }
            }
            $preview = Render-SegmentsToJpegBytes $segs $minX $minY ($maxX - $minX) ($maxY - $minY) 800 $false
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Parse-OlePreviewMetadataAndPreview {
    param([string]$FilePath, [string]$Ext)
    $fmtVer = if ($Ext -eq 'max') { '3ds Max Scene' } elseif ($Ext -eq 'dgn') { 'MicroStation DGN' } else { 'MicroStation Cell Library' }
    $meta = @{
        formatVersion = $fmtVer
    }
    $preview = $null
    try {
        $sumName = ([char]5) + 'SummaryInformation'
        $streams = Read-CfbfNamedStreams $FilePath @($sumName)
        if ($streams.ContainsKey($sumName.ToLowerInvariant())) {
            $buf = [byte[]]$streams[$sumName.ToLowerInvariant()]
            if ($buf.Length -ge 52) {
                $secOff = [int][BitConverter]::ToUInt32($buf, 44)
                if ($secOff + 8 -le $buf.Length) {
                    $propCnt = [Math]::Min(64, [int][BitConverter]::ToUInt32($buf, $secOff + 4))
                    for ($i = 0; $i -lt $propCnt; $i++) {
                        $ep = $secOff + 8 + $i * 8
                        if ($ep + 8 -gt $buf.Length) { break }
                        $propId = [BitConverter]::ToUInt32($buf, $ep)
                        $relOff = [int][BitConverter]::ToUInt32($buf, $ep + 4)
                        if ($propId -ne 17) { continue }
                        $vp = $secOff + $relOff
                        if ($vp + 16 -gt $buf.Length) { break }
                        $vt = [BitConverter]::ToUInt32($buf, $vp)
                        if ($vt -ne 0x47) { continue }
                        $cSz = [int][BitConverter]::ToUInt32($buf, $vp + 4)
                        $cFmt = [BitConverter]::ToInt32($buf, $vp + 8)
                        $cStart = $vp + 12
                        $cEnd = [Math]::Min($buf.Length, $vp + 8 + $cSz)
                        if ($cFmt -eq -1 -and ($cStart + 44) -le $cEnd) {
                            $cfId = [BitConverter]::ToUInt32($buf, $cStart)
                            if ($cfId -eq 8) {
                                $dibLen = $cEnd - ($cStart + 4)
                                $dib = New-Object byte[] $dibLen
                                [Array]::Copy($buf, $cStart + 4, $dib, 0, $dibLen)
                                $hdrSz = [BitConverter]::ToUInt32($dib, 0)
                                $bpp = [BitConverter]::ToUInt16($dib, 14)
                                $clr = [BitConverter]::ToUInt32($dib, 32)
                                $pal = if ($bpp -le 8) { if ($clr -gt 0) { $clr } else { 1 -shl $bpp } } else { 0 }
                                $pixOff = [uint32](14 + $hdrSz + $pal * 4)
                                $bmp = New-Object byte[] (14 + $dibLen)
                                $bmp[0] = 0x42; $bmp[1] = 0x4D
                                [Array]::Copy([BitConverter]::GetBytes([uint32]$bmp.Length), 0, $bmp, 2, 4)
                                [Array]::Copy([BitConverter]::GetBytes($pixOff), 0, $bmp, 10, 4)
                                [Array]::Copy($dib, 0, $bmp, 14, $dibLen)
                                $preview = $bmp
                                break
                            }
                        }
                    }
                }
            }
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Parse-RpcMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{ formatVersion = 'ArchVision RPC' }
    $preview = $null
    try {
        $fi = New-Object System.IO.FileInfo($FilePath)
        $maxRead = [int][Math]::Min($fi.Length, 4 * 1024 * 1024)
        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $buf = New-Object byte[] $maxRead
        try { [void]$fs.Read($buf, 0, $maxRead) } finally { $fs.Dispose() }
        $jpgSig = [byte[]](0xFF, 0xD8, 0xFF)
        $jpgEnd = [byte[]](0xFF, 0xD9)
        $js = Find-BytePattern $buf $jpgSig 0
        if ($js -ge 0) {
            $je = Find-BytePattern $buf $jpgEnd ($js + 4)
            if ($je -gt ($js + 128)) {
                $len = ($je + 2) - $js
                $arr = New-Object byte[] $len
                [Array]::Copy($buf, $js, $arr, 0, $len)
                $preview = $arr
            }
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

function Convert-EmfFileToJpegBytes {
    param([string]$FilePath)
    try {
        $mf = New-Object System.Drawing.Imaging.Metafile($FilePath)
        try {
            $srcW = [Math]::Max(1, $mf.Width)
            $srcH = [Math]::Max(1, $mf.Height)
            $scale = [Math]::Min(1.0, [Math]::Min(800.0 / $srcW, 800.0 / $srcH))
            $dstW = [Math]::Max(1, [int][Math]::Round($srcW * $scale))
            $dstH = [Math]::Max(1, [int][Math]::Round($srcH * $scale))
            $bmp = New-Object System.Drawing.Bitmap($dstW, $dstH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
            try {
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                try {
                    $g.Clear([System.Drawing.Color]::White)
                    $g.DrawImage($mf, 0, 0, $dstW, $dstH)
                } finally { $g.Dispose() }
                $ms = New-Object System.IO.MemoryStream
                $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
                $arr = $ms.ToArray()
                $ms.Dispose()
                return ,$arr
            } finally { $bmp.Dispose() }
        } finally { $mf.Dispose() }
    } catch { return $null }
}
