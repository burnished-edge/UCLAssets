#requires -Version 5.1
# Pure PowerShell 5.1 + .NET 4.8 GAC AEC Parsers & JPEG Thumbnail Rasterizer (Zero external DLLs/exes)

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$script:CfbfMagic = [byte[]](0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1)
$script:PngHeader = [byte[]](0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
$script:PngIend   = [byte[]](0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82)
$script:DwgSentinel = [byte[]](0x1F,0x25,0x6D,0x07,0xD4,0x36,0x28,0x28,0x9D,0x57,0xCA,0x3F,0x9D,0x44,0x10,0x2B)

$script:CfbfMaxRegSector = [int64]4294967290
$script:CfbfEndOfChain   = [uint32]4294967294

function Find-BytePattern {
    param([byte[]]$Haystack, [byte[]]$Needle, [int]$StartIndex = 0)
    if ($null -eq $Haystack -or $null -eq $Needle -or $Needle.Length -eq 0) { return -1 }
    $limit = $Haystack.Length - $Needle.Length
    $pos = if ($StartIndex -lt 0) { 0 } else { $StartIndex }
    if ($pos -gt $limit) { return -1 }
    $first = [byte]$Needle[0]
    while ($pos -le $limit) {
        $hit = [Array]::IndexOf($Haystack, $first, [int]$pos, [int]($limit - $pos + 1))
        if ($hit -lt 0) { return -1 }
        $match = $true
        for ($j = 1; $j -lt $Needle.Length; $j++) {
            if ($Haystack[$hit + $j] -ne $Needle[$j]) { $match = $false; break }
        }
        if ($match) { return $hit }
        $pos = $hit + 1
    }
    return -1
}

function Compare-BytePrefix {
    param([byte[]]$A, [int]$Offset, [byte[]]$B)
    if ($Offset + $B.Length -gt $A.Length) { return $false }
    for ($i = 0; $i -lt $B.Length; $i++) {
        if ($A[$Offset + $i] -ne $B[$i]) { return $false }
    }
    return $true
}

function Read-CfbfNamedStreams {
    param([string]$FilePath, [string[]]$TargetNames)
    $results = @{}
    $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $bs = $null
    try {
        $fileLen = $fs.Length
        if ($fileLen -lt 512) { return $results }

        # Fast path: small-to-medium files (<= 8 MB, typical .rfa / detail .rvt) read in ONE sequential I/O
        # Large Revit files (> 8 MB, e.g. 50-500 MB .rvt) stream via 64 KB BufferedStream with zero big RAM allocation
        $memBuf = $null
        if ($fileLen -le 8388608) {
            $memBuf = New-Object byte[] ([int]$fileLen)
            $offRead = 0
            while ($offRead -lt $memBuf.Length) {
                $n = $fs.Read($memBuf, $offRead, $memBuf.Length - $offRead)
                if ($n -le 0) { break }
                $offRead += $n
            }
            $header = $memBuf
        } else {
            $bs = New-Object System.IO.BufferedStream($fs, 65536)
            $header = New-Object byte[] 512
            [void]$bs.Read($header, 0, 512)
        }

        if (-not (Compare-BytePrefix $header 0 $script:CfbfMagic)) { return $results }

        $sectorShift = [BitConverter]::ToUInt16($header, 30)
        $sectorSize = 1 -shl $sectorShift
        if ($sectorSize -ne 512 -and $sectorSize -ne 4096) { return $results }

        $numFatSectors = [BitConverter]::ToUInt32($header, 44)
        $firstDirSector = [BitConverter]::ToUInt32($header, 48)
        $miniCutoff = [BitConverter]::ToUInt32($header, 56)
        $firstMiniFatSector = [BitConverter]::ToUInt32($header, 60)
        $numMiniFatSectors = [BitConverter]::ToUInt32($header, 64)
        $firstDifatSector = [BitConverter]::ToUInt32($header, 68)
        $numDifatSectors = [BitConverter]::ToUInt32($header, 72)

        $readRange = {
            param([uint32]$startSecIdx, [int]$secCount)
            $pos = ([int64]$startSecIdx + 1) * $sectorSize
            if ($pos -ge $fileLen) { return ,([byte[]]@()) }
            $want = [int][Math]::Min(([int64]$secCount * $sectorSize), ($fileLen - $pos))
            if ($want -le 0) { return ,([byte[]]@()) }
            $buf = New-Object byte[] $want
            if ($null -ne $memBuf) {
                [System.Buffer]::BlockCopy($memBuf, [int]$pos, $buf, 0, $want)
                return ,$buf
            }
            [void]$bs.Seek($pos, [System.IO.SeekOrigin]::Begin)
            $got = 0
            while ($got -lt $want) {
                $n = $bs.Read($buf, $got, $want - $got)
                if ($n -le 0) { break }
                $got += $n
            }
            if ($got -lt $want) {
                $trimmed = New-Object byte[] $got
                [System.Buffer]::BlockCopy($buf, 0, $trimmed, 0, $got)
                return ,$trimmed
            }
            return ,$buf
        }

        $fatSectorIds = New-Object System.Collections.Generic.List[uint32]
        for ($i = 0; $i -lt 109 -and $fatSectorIds.Count -lt $numFatSectors; $i++) {
            $s = [BitConverter]::ToUInt32($header, 76 + $i * 4)
            if ([int64]$s -lt $script:CfbfMaxRegSector) { $fatSectorIds.Add($s) }
        }

        $difatSec = $firstDifatSector
        $difatSeen = @{}
        $entriesPerDifat = ($sectorSize / 4) - 1
        $dCount = 0
        while ([int64]$difatSec -lt $script:CfbfMaxRegSector -and $dCount -lt $numDifatSectors -and $fatSectorIds.Count -lt $numFatSectors -and -not $difatSeen.ContainsKey($difatSec)) {
            $difatSeen[$difatSec] = $true
            $dbuf = & $readRange $difatSec 1
            if ($dbuf.Length -lt $sectorSize) { break }
            for ($i = 0; $i -lt $entriesPerDifat -and $fatSectorIds.Count -lt $numFatSectors; $i++) {
                $s = [BitConverter]::ToUInt32($dbuf, $i * 4)
                if ([int64]$s -lt $script:CfbfMaxRegSector) { $fatSectorIds.Add($s) }
            }
            $difatSec = [BitConverter]::ToUInt32($dbuf, $entriesPerDifat * 4)
            $dCount++
        }

        $entriesPerSector = [int]($sectorSize / 4)
        $totalFatEntries = $fatSectorIds.Count * $entriesPerSector
        $fat = New-Object uint32[] $totalFatEntries
        $fatByteOffset = 0
        $maxRunSecs = [Math]::Max(1, [int](262144 / $sectorSize))
        $fiIdx = 0
        while ($fiIdx -lt $fatSectorIds.Count) {
            $runStart = $fatSectorIds[$fiIdx]
            $runLen = 1
            while (($fiIdx + $runLen) -lt $fatSectorIds.Count -and $runLen -lt $maxRunSecs -and $fatSectorIds[$fiIdx + $runLen] -eq ($runStart + [uint32]$runLen)) {
                $runLen++
            }
            $fbuf = & $readRange $runStart $runLen
            $copyBytes = [Math]::Min(([int][Math]::Floor($fbuf.Length / 4)) * 4, ($totalFatEntries * 4) - $fatByteOffset)
            if ($copyBytes -gt 0) {
                [System.Buffer]::BlockCopy($fbuf, 0, $fat, $fatByteOffset, $copyBytes)
                $fatByteOffset += $copyBytes
            }
            $fiIdx += $runLen
        }

        $readChain = {
            param([uint32]$startSec, [int64]$maxBytes)
            $chain = New-Object System.Collections.Generic.List[uint32]
            $sec = $startSec
            $seen = @{}
            $maxSecs = [int][Math]::Ceiling([double]$maxBytes / [double]$sectorSize) + 1
            while ([int64]$sec -lt $script:CfbfMaxRegSector -and $chain.Count -lt $maxSecs -and -not $seen.ContainsKey($sec)) {
                $seen[$sec] = $true
                $chain.Add($sec)
                $sec = if ($sec -lt $fat.Length) { $fat[[int]$sec] } else { $script:CfbfEndOfChain }
            }
            if ($chain.Count -eq 0) { return ,([byte[]]@()) }

            $ms = New-Object System.IO.MemoryStream([int][Math]::Min($maxBytes, ([int64]$chain.Count * $sectorSize)))
            $ci = 0
            while ($ci -lt $chain.Count -and $ms.Length -lt $maxBytes) {
                $rStart = $chain[$ci]
                $rLen = 1
                while (($ci + $rLen) -lt $chain.Count -and $rLen -lt $maxRunSecs -and $chain[$ci + $rLen] -eq ($rStart + [uint32]$rLen)) {
                    $rLen++
                }
                $b = & $readRange $rStart $rLen
                if ($b.Length -eq 0) { break }
                $toWrite = [int][Math]::Min([int64]$b.Length, ($maxBytes - $ms.Length))
                if ($toWrite -gt 0) { $ms.Write($b, 0, $toWrite) }
                $ci += $rLen
            }
            $arr = $ms.ToArray()
            $ms.Dispose()
            return ,$arr
        }

        $dirBytes = & $readChain $firstDirSector (8 * 1024 * 1024)
        $targetSet = @{}
        foreach ($tn in $TargetNames) { $targetSet[$tn.ToLowerInvariant()] = $true }

        $rootEntry = $null
        $matched = New-Object System.Collections.ArrayList
        for ($off = 0; $off + 128 -le $dirBytes.Length; $off += 128) {
            $nameLen = [BitConverter]::ToUInt16($dirBytes, $off + 64)
            $objType = $dirBytes[$off + 66]
            if ($objType -eq 0 -or $nameLen -lt 2 -or $nameLen -gt 64) { continue }
            $name = [System.Text.Encoding]::Unicode.GetString($dirBytes, $off, $nameLen - 2)
            $startSec = [BitConverter]::ToUInt32($dirBytes, $off + 116)
            $size = if ($sectorSize -eq 512) { [int64][BitConverter]::ToUInt32($dirBytes, $off + 120) } else { [BitConverter]::ToInt64($dirBytes, $off + 120) }

            if ($objType -eq 5 -and $null -eq $rootEntry) {
                $rootEntry = @{ start = $startSec; size = $size }
            } elseif ($objType -eq 2 -and $targetSet.ContainsKey($name.ToLowerInvariant())) {
                [void]$matched.Add(@{ name = $name; start = $startSec; size = $size })
            }
        }

        $miniStream = $null
        $miniFat = $null
        foreach ($m in $matched) {
            if ($m.size -le 0) { $results[$m.name] = [byte[]]@(); continue }
            $limit = [Math]::Min([int64]$m.size, [int64](16 * 1024 * 1024))
            if ($m.size -lt $miniCutoff -and $null -ne $rootEntry) {
                if ($null -eq $miniStream) {
                    $mfBytes = if ([int64]$firstMiniFatSector -lt $script:CfbfMaxRegSector -and $numMiniFatSectors -gt 0) {
                        & $readChain $firstMiniFatSector ($numMiniFatSectors * $sectorSize)
                    } else { [byte[]]@() }
                    $mfCount = [int][Math]::Floor($mfBytes.Length / 4)
                    $miniFat = New-Object uint32[] $mfCount
                    if ($mfCount -gt 0) {
                        [System.Buffer]::BlockCopy($mfBytes, 0, $miniFat, 0, $mfCount * 4)
                    }
                    $miniStream = & $readChain $rootEntry.start $rootEntry.size
                }
                $msOut = New-Object System.IO.MemoryStream
                $msec = $m.start
                $rem = $limit
                $seenM = @{}
                while ([int64]$msec -lt $script:CfbfMaxRegSector -and $rem -gt 0 -and -not $seenM.ContainsKey($msec)) {
                    $seenM[$msec] = $true
                    $startOff = [int]$msec * 64
                    if ($startOff -ge $miniStream.Length) { break }
                    $slice = [Math]::Min(64, [Math]::Min($rem, $miniStream.Length - $startOff))
                    $msOut.Write($miniStream, $startOff, [int]$slice)
                    $rem -= $slice
                    $msec = if ($msec -lt $miniFat.Length) { $miniFat[[int]$msec] } else { $script:CfbfEndOfChain }
                }
                $results[$m.name] = $msOut.ToArray()
                $msOut.Dispose()
            } else {
                $results[$m.name] = & $readChain $m.start $limit
            }
        }
    } finally {
        if ($null -ne $bs) { $bs.Dispose() }
        $fs.Dispose()
    }
    return $results
}

$script:RevitPartAtomTagMap = @{
    'Family'                  = 'revitFamily'
    'Type'                    = 'revitType'
    'Category'                = 'revitCategory'
    'VIEWS___Classification'  = 'revitClassification'
    'Sheet_Number'            = 'revitSheetNumber'
    'Sheet_Name'              = 'revitSheetName'
    'Detail_Number'           = 'revitDetailNumber'
    'Manufacturer'            = 'revitManufacturer'
    'Model'                   = 'revitModel'
    'Description'             = 'revitDescription'
    'Assembly_Code'           = 'revitAssemblyCode'
    'Keynote'                 = 'revitKeynote'
    'URL'                     = 'revitUrl'
    'Host'                    = 'revitHostType'
}

function Parse-RevitMetadataAndPreview {
    param(
        [string]$FilePath,
        [bool]$IncludePreview = $true
    )
    $meta = @{}
    $preview = $null
    $extraMaterials = New-Object System.Collections.ArrayList
    $targets = if ($IncludePreview) {
        @('BasicFileInfo', 'ProjectInformation', 'PartAtom', 'RevitPreview4.0')
    } else {
        @('BasicFileInfo', 'ProjectInformation', 'PartAtom')
    }
    try {
        $streams = Read-CfbfNamedStreams -FilePath $FilePath -TargetNames $targets
    } catch {
        return @{ metadata = $meta; preview = $null; extraMaterials = $extraMaterials }
    }

    if ($streams.ContainsKey('BasicFileInfo')) {
        $b = $streams['BasicFileInfo']
        $candidates = @([System.Text.Encoding]::Unicode.GetString($b))
        if ($b.Length -gt 1) { $candidates += [System.Text.Encoding]::Unicode.GetString($b, 1, $b.Length - 1) }
        foreach ($txt in $candidates) {
            if ($txt.Contains('Format:') -or $txt.Contains('Build:')) {
                foreach ($line in ($txt -split "`r?`n")) {
                    $clean = [regex]::Replace($line, '[^\x20-\x7E]', '').Trim()
                    $idx = $clean.IndexOf(':')
                    if ($idx -gt 0) {
                        $k = $clean.Substring(0, $idx).Trim()
                        $v = $clean.Substring($idx + 1).Trim()
                        if ($k -eq 'Format' -and $v -match '\b(20\d{2})\b') { $meta['revitVersion'] = $matches[1] }
                        elseif ($k -eq 'Build') {
                            $meta['revitBuild'] = $v
                            if (-not $meta['revitVersion'] -and $v -match '^(20\d{2})') { $meta['revitVersion'] = $matches[1] }
                        }
                        elseif ($k -eq 'Worksharing') { $meta['worksharing'] = $v }
                    }
                }
                break
            }
        }
    }

    foreach ($sn in @('ProjectInformation', 'PartAtom')) {
        if (-not $streams.ContainsKey($sn)) { continue }
        $sb = $streams[$sn]
        $xmlText = $null
        if ($sb.Length -ge 2 -and $sb[0] -eq 0x50 -and $sb[1] -eq 0x4B) {
            try {
                $ms = [System.IO.MemoryStream]::new($sb)
                $zip = New-Object System.IO.Compression.ZipArchive($ms, [System.IO.Compression.ZipArchiveMode]::Read)
                $entry = $zip.Entries | Where-Object { $_.FullName -match '\.xml$' } | Select-Object -First 1
                if ($null -eq $entry -and $zip.Entries.Count -gt 0) { $entry = $zip.Entries[0] }
                if ($null -ne $entry) {
                    $sr = New-Object System.IO.StreamReader($entry.Open(), [System.Text.Encoding]::UTF8)
                    $xmlText = $sr.ReadToEnd()
                    $sr.Dispose()
                }
                $zip.Dispose()
                $ms.Dispose()
            } catch {}
        } else {
            $u8 = [System.Text.Encoding]::UTF8.GetString($sb)
            if ($u8.Contains('<entry') -or $u8.Contains('<?xml')) { $xmlText = $u8 }
        }

        if ($xmlText) {
            $typeList = New-Object System.Collections.ArrayList
            $seenTypes = @{}
            $seenMats = @{}
            $extraTagTexts = New-Object System.Collections.ArrayList
            $xmlParsedOk = $false

            try {
                $xSettings = New-Object System.Xml.XmlReaderSettings
                $xSettings.DtdProcessing = [System.Xml.DtdProcessing]::Ignore
                $xSettings.CheckCharacters = $false
                $xSettings.IgnoreComments = $true
                $xSettings.IgnoreWhitespace = $true
                $xSettings.IgnoreProcessingInstructions = $true
                $xSr = New-Object System.IO.StringReader($xmlText)
                $xr = [System.Xml.XmlReader]::Create($xSr, $xSettings)
                try {
                    $inPartDepth = -1
                    $inCatDepth = -1
                    $capKind = $null
                    $capKey = $null
                    $capDepth = -1
                    $capText = ''

                    while ($xr.Read()) {
                        $nt = $xr.NodeType
                        if ($nt -eq [System.Xml.XmlNodeType]::Element) {
                            # Nested child element inside a candidate leaf cancels leaf capture
                            if ($capDepth -ge 0) { $capDepth = -1; $capKind = $null }

                            $loc = $xr.LocalName
                            $depth = $xr.Depth
                            $isEmpty = $xr.IsEmptyElement

                            if ($loc -eq 'link' -and -not $meta['revitDesignDimension']) {
                                $relAttr = $xr.GetAttribute('rel')
                                if ($relAttr -eq 'design-2d') { $meta['revitDesignDimension'] = '2d' }
                                elseif ($relAttr -eq 'design-3d') { $meta['revitDesignDimension'] = '3d' }
                            }

                            if ($isEmpty) { continue }

                            if ($loc -eq 'part' -and $xr.Prefix -eq 'A') {
                                $inPartDepth = $depth
                            } elseif ($loc -eq 'category') {
                                $inCatDepth = $depth
                            } elseif ($loc -eq 'product-version' -and -not $meta['revitVersion']) {
                                $capKind = 'ver'; $capDepth = $depth; $capText = ''
                            } elseif ($inPartDepth -ge 0 -and $loc -eq 'title') {
                                $capKind = 'partTitle'; $capDepth = $depth; $capText = ''
                            } elseif ($inCatDepth -ge 0 -and $loc -eq 'term' -and -not $meta['revitCategory']) {
                                $capKind = 'meta'; $capKey = 'revitCategory'; $capDepth = $depth; $capText = ''
                            } elseif ($script:RevitPartAtomTagMap.ContainsKey($loc)) {
                                $fKey = $script:RevitPartAtomTagMap[$loc]
                                if (-not $meta[$fKey]) {
                                    $capKind = 'meta'; $capKey = $fKey; $capDepth = $depth; $capText = ''
                                }
                            } elseif ($loc -eq 'OmniClass_Title') {
                                $capKind = 'omniTitle'; $capDepth = $depth; $capText = ''
                            } elseif ($loc -eq 'OmniClass_Number' -and -not $meta['revitOmniClass']) {
                                $capKind = 'meta'; $capKey = 'revitOmniClass'; $capDepth = $depth; $capText = ''
                            } elseif ($loc -eq 'Placement' -and -not $meta['revitHostType']) {
                                $capKind = 'meta'; $capKey = 'revitHostType'; $capDepth = $depth; $capText = ''
                            } elseif ($loc -eq 'Assembly_Description' -or $loc -eq 'Type_Comments' -or $loc -eq 'Fire_Rating') {
                                $capKind = 'extraText'; $capDepth = $depth; $capText = ''
                            } elseif ($loc.IndexOf('Material', [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $loc.IndexOf('Finish', [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                                $capKind = 'mat'; $capDepth = $depth; $capText = ''
                            }
                        } elseif ($nt -eq [System.Xml.XmlNodeType]::Text -or $nt -eq [System.Xml.XmlNodeType]::CDATA) {
                            if ($capDepth -ge 0 -and $xr.Depth -eq ($capDepth + 1)) {
                                $capText += $xr.Value
                            }
                        } elseif ($nt -eq [System.Xml.XmlNodeType]::EndElement) {
                            $depth = $xr.Depth
                            if ($capDepth -ge 0 -and $depth -eq $capDepth) {
                                $val = $capText.Trim()
                                if ($val) {
                                    if ($capKind -eq 'meta') {
                                        if (-not $meta[$capKey]) { $meta[$capKey] = $val }
                                    } elseif ($capKind -eq 'omniTitle') {
                                        $meta['revitOmniClass'] = $val
                                    } elseif ($capKind -eq 'ver') {
                                        if (-not $meta['revitVersion'] -and $val -match '\b(20\d{2})\b') { $meta['revitVersion'] = $matches[1] }
                                    } elseif ($capKind -eq 'partTitle') {
                                        $tLow = $val.ToLowerInvariant()
                                        if (-not $seenTypes.ContainsKey($tLow)) {
                                            $seenTypes[$tLow] = $true
                                            [void]$typeList.Add($val)
                                        }
                                    } elseif ($capKind -eq 'mat') {
                                        $mLow = $val.ToLowerInvariant()
                                        if (-not $seenMats.ContainsKey($mLow)) {
                                            $seenMats[$mLow] = $true
                                            [void]$extraMaterials.Add($val)
                                        }
                                    } elseif ($capKind -eq 'extraText') {
                                        [void]$extraTagTexts.Add($val)
                                    }
                                }
                                $capDepth = -1; $capKind = $null; $capKey = $null; $capText = ''
                            }
                            if ($inPartDepth -ge 0 -and $depth -le $inPartDepth) { $inPartDepth = -1 }
                            if ($inCatDepth -ge 0 -and $depth -le $inCatDepth) { $inCatDepth = -1 }
                        }
                    }
                    $xmlParsedOk = $true
                } finally {
                    $xr.Dispose()
                    $xSr.Dispose()
                }
            } catch {
                $xmlParsedOk = $false
            }

            if (-not $xmlParsedOk) {
                if (-not $meta['revitVersion'] -and $xmlText -match '<A:product-version>([^<]+)</A:product-version>') {
                    if ($matches[1] -match '\b(20\d{2})\b') { $meta['revitVersion'] = $matches[1] }
                }
                if ($xmlText -match 'rel="design-2d"') { $meta['revitDesignDimension'] = '2d' }
                elseif ($xmlText -match 'rel="design-3d"') { $meta['revitDesignDimension'] = '3d' }
                foreach ($tag in $script:RevitPartAtomTagMap.psbase.Keys) {
                    $field = $script:RevitPartAtomTagMap[$tag]
                    if (-not $meta[$field] -and $xmlText -match "<$tag(?:\s[^>]*)?>([^<]+)</$tag>") {
                        $meta[$field] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                    }
                }
                if (-not $meta['revitCategory'] -and $xmlText -match '<category>\s*<term>([^<]+)</term>') {
                    $meta['revitCategory'] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                }
                if ($xmlText -match '<OmniClass_Title(?:\s[^>]*)?>([^<]+)</OmniClass_Title>') {
                    $meta['revitOmniClass'] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                } elseif (-not $meta['revitOmniClass'] -and $xmlText -match '<OmniClass_Number(?:\s[^>]*)?>([^<]+)</OmniClass_Number>') {
                    $meta['revitOmniClass'] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                }
                if (-not $meta['revitHostType'] -and $xmlText -match '<Placement(?:\s[^>]*)?>([^<]+)</Placement>') {
                    $meta['revitHostType'] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                }
                $partMatches = [regex]::Matches($xmlText, '<A:part\b[^>]*>[\s\S]*?<A:title>([^<]+)</A:title>', 'IgnoreCase')
                foreach ($pm in $partMatches) {
                    $tn = [System.Net.WebUtility]::HtmlDecode($pm.Groups[1].Value.Trim())
                    if ($tn -and -not $seenTypes.ContainsKey($tn.ToLowerInvariant())) {
                        $seenTypes[$tn.ToLowerInvariant()] = $true
                        [void]$typeList.Add($tn)
                    }
                }
                $matMatches = [regex]::Matches($xmlText, '<([A-Za-z0-9_:-]*(?:Material|Finish)[A-Za-z0-9_:-]*)(?:\s[^>]*)?>([^<]+)</\1>', 'IgnoreCase')
                foreach ($mm in $matMatches) {
                    $mv = [System.Net.WebUtility]::HtmlDecode($mm.Groups[2].Value.Trim())
                    if ($mv -and -not $seenMats.ContainsKey($mv.ToLowerInvariant())) {
                        $seenMats[$mv.ToLowerInvariant()] = $true
                        [void]$extraMaterials.Add($mv)
                    }
                }
                foreach ($extraTag in @('Assembly_Description', 'Type_Comments', 'Fire_Rating')) {
                    if ($xmlText -match "<$extraTag(?:\s[^>]*)?>([^<]+)</$extraTag>") {
                        [void]$extraTagTexts.Add([System.Net.WebUtility]::HtmlDecode($matches[1].Trim()))
                    }
                }
            }

            if ($typeList.Count -gt 0) { $meta['revitTypes'] = $typeList }

            $textParts = New-Object System.Collections.ArrayList
            foreach ($fk in @('revitFamily', 'revitCategory', 'revitManufacturer', 'revitModel', 'revitDescription', 'revitAssemblyCode', 'revitKeynote', 'revitUrl', 'revitOmniClass')) {
                if ($meta[$fk]) { [void]$textParts.Add([string]$meta[$fk]) }
            }
            foreach ($et in $extraTagTexts) { [void]$textParts.Add([string]$et) }
            foreach ($tn in $typeList) { [void]$textParts.Add([string]$tn) }
            foreach ($mv in $extraMaterials) { [void]$textParts.Add([string]$mv) }
            if ($textParts.Count -gt 0) {
                $joined = $textParts -join "`n"
                if ($joined.Length -gt 16384) { $joined = $joined.Substring(0, 16384) }
                $meta['extractedText'] = $joined
                $meta['extractedTextSource'] = 'part_atom'
            }
            break
        }
    }

    if ($streams.ContainsKey('RevitPreview4.0')) {
        $ps = $streams['RevitPreview4.0']
        $start = Find-BytePattern $ps $script:PngHeader 0
        if ($start -ge 0) {
            $end = Find-BytePattern $ps $script:PngIend ($start + 8)
            if ($end -ge 0) {
                $len = ($end + $script:PngIend.Length) - $start
                $preview = New-Object byte[] $len
                [Array]::Copy($ps, $start, $preview, 0, $len)
            }
        }
    }

    return @{ metadata = $meta; preview = $preview; extraMaterials = $extraMaterials }
}

function Parse-DwgMetadataAndPreview {
    param([string]$FilePath)
    $dwgMap = @{
        'AC1012' = 'AutoCAD R13'; 'AC1014' = 'AutoCAD R14'; 'AC1015' = 'AutoCAD 2000-2002';
        'AC1018' = 'AutoCAD 2004-2006'; 'AC1021' = 'AutoCAD 2007-2009';
        'AC1024' = 'AutoCAD 2010-2012'; 'AC1027' = 'AutoCAD 2013-2017'; 'AC1032' = 'AutoCAD 2018-2026'
    }
    $meta = @{}
    $preview = $null
    $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
        if ($fs.Length -lt 6) { return @{ metadata = $meta; preview = $null } }
        $head = New-Object byte[] 64
        $readHead = $fs.Read($head, 0, 64)
        $magic = [System.Text.Encoding]::ASCII.GetString($head, 0, 6)
        if ($magic.StartsWith('AC')) {
            $meta['dwgCode'] = $magic
            $meta['dwgVersion'] = if ($dwgMap.ContainsKey($magic)) { $dwgMap[$magic] } else { "AutoCAD ($magic)" }
        }
        if ($readHead -lt 24) { return @{ metadata = $meta; preview = $null } }
        $pAddr = [BitConverter]::ToUInt32($head, 13)
        if ($pAddr -eq 0 -or $pAddr + 32 -ge $fs.Length) { return @{ metadata = $meta; preview = $null } }
        [void]$fs.Seek($pAddr, [System.IO.SeekOrigin]::Begin)
        $pHdr = New-Object byte[] 256
        $got = $fs.Read($pHdr, 0, 256)
        if ($got -lt 22 -or -not (Compare-BytePrefix $pHdr 0 $script:DwgSentinel)) {
            return @{ metadata = $meta; preview = $null }
        }
        $imgCount = $pHdr[20]
        $cur = 21
        $bmpDib = $null
        for ($i = 0; $i -lt $imgCount -and $cur + 9 -le $got; $i++) {
            $code = $pHdr[$cur]
            $start = [BitConverter]::ToUInt32($pHdr, $cur + 1)
            $size = [BitConverter]::ToUInt32($pHdr, $cur + 5)
            $cur += 9
            if ($size -eq 0 -or $size -gt 10485760 -or ($start + $size) -gt $fs.Length) { continue }
            if ($code -eq 6) {
                $preview = New-Object byte[] ([int]$size)
                [void]$fs.Seek($start, [System.IO.SeekOrigin]::Begin)
                [void]$fs.Read($preview, 0, [int]$size)
                return @{ metadata = $meta; preview = $preview }
            } elseif ($code -eq 2 -and $null -eq $bmpDib) {
                $dib = New-Object byte[] ([int]$size)
                [void]$fs.Seek($start, [System.IO.SeekOrigin]::Begin)
                [void]$fs.Read($dib, 0, [int]$size)
                if ($dib.Length -ge 40) {
                    $biSize = [BitConverter]::ToUInt32($dib, 0)
                    $biBitCount = [BitConverter]::ToUInt16($dib, 14)
                    $biClrUsed = [BitConverter]::ToUInt32($dib, 32)
                    $numCols = if ($biClrUsed -ne 0) { $biClrUsed } elseif ($biBitCount -le 8) { 1 -shl $biBitCount } else { 0 }
                    $bfOff = 14 + $biSize + ($numCols * 4)
                    $bfSize = 14 + $dib.Length
                    $bmpOut = New-Object byte[] $bfSize
                    $bmpOut[0] = 0x42; $bmpOut[1] = 0x4D
                    [Array]::Copy([BitConverter]::GetBytes([uint32]$bfSize), 0, $bmpOut, 2, 4)
                    [Array]::Copy([BitConverter]::GetBytes([uint32]$bfOff), 0, $bmpOut, 10, 4)
                    [Array]::Copy($dib, 0, $bmpOut, 14, $dib.Length)
                    $bmpDib = $bmpOut
                }
            }
        }
        $preview = $bmpDib
    } finally {
        $fs.Dispose()
    }
    return @{ metadata = $meta; preview = $preview }
}

function Parse-OfficeOrGenericPreview {
    param([string]$FilePath, [string]$Ext)
    $meta = @{}
    $preview = $null
    try {
        if ($Ext -in @('docx', 'xlsx', 'pptx')) {
            $zip = [System.IO.Compression.ZipFile]::OpenRead($FilePath)
            try {
                $entry = $zip.Entries | Where-Object { $_.FullName -match '^docProps/thumbnail\.(jpe?g|png|gif|bmp)$' } | Select-Object -First 1
                if ($null -ne $entry) {
                    $ms = New-Object System.IO.MemoryStream
                    $s = $entry.Open()
                    $s.CopyTo($ms)
                    $s.Dispose()
                    $preview = $ms.ToArray()
                    $ms.Dispose()
                }
            } finally { $zip.Dispose() }
        } elseif ($Ext -in @('skp', '3dm')) {
            $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
            try {
                $len = [Math]::Min([int]$fs.Length, 4194304)
                $buf = New-Object byte[] $len
                [void]$fs.Read($buf, 0, $len)
                if ($Ext -eq 'skp') {
                    $head = [System.Text.Encoding]::Unicode.GetString($buf, 0, [Math]::Min(512, $buf.Length))
                    if ($head -match '\{(\d+(?:\.\d+)+)\}') {
                        $maj = [int]$matches[1].Split('.')[0]
                        $yr = if ($maj -ge 13 -and $maj -lt 100) { 2000 + $maj } else { $maj }
                        $meta['skpVersion'] = "SketchUp $yr"
                    }
                } else {
                    $head = [System.Text.Encoding]::ASCII.GetString($buf, 0, [Math]::Min(64, $buf.Length))
                    if ($head -match '3D Geometry File Format\s+(\d+)') {
                        $rv = [int]$matches[1]; if ($rv -ge 10) { $rv = [Math]::Floor($rv / 10) }
                        $meta['rhinoVersion'] = "Rhino $rv"
                    }
                }
                $start = Find-BytePattern $buf $script:PngHeader 0
                if ($start -ge 0) {
                    $end = Find-BytePattern $buf $script:PngIend ($start + 8)
                    if ($end -ge 0) {
                        $plen = ($end + $script:PngIend.Length) - $start
                        $preview = New-Object byte[] $plen
                        [Array]::Copy($buf, $start, $preview, 0, $plen)
                    }
                }
            } finally { $fs.Dispose() }
        }
    } catch {}
    return @{ metadata = $meta; preview = $preview }
}

$script:JpegCodec = $null
foreach ($enc in [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()) {
    if ($enc.MimeType -eq 'image/jpeg') { $script:JpegCodec = $enc; break }
}

$script:DirFileCache = @{}
$script:AncestorDbCache = @{}
$script:SharedDirFileCache = $null
$script:SharedAncestorDbCache = $null
$script:SharedMetadataDbCache = $null

function Set-SharedParserCaches {
    param($Caches)
    if ($Caches -is [System.Collections.IDictionary]) {
        $script:SharedDirFileCache = $Caches['dirFiles']
        $script:SharedAncestorDbCache = $Caches['ancestorDbs']
        $script:SharedMetadataDbCache = $Caches['metadataDbs']
    } else {
        $script:SharedDirFileCache = $null
        $script:SharedAncestorDbCache = $null
        $script:SharedMetadataDbCache = $null
    }
}

function Clear-ParserCaches {
    $script:DirFileCache.Clear()
    $script:AncestorDbCache.Clear()
    if ($null -ne $script:SharedDirFileCache) { $script:SharedDirFileCache.Clear() }
    if ($null -ne $script:SharedAncestorDbCache) { $script:SharedAncestorDbCache.Clear() }
}

function Get-DirFileMap {
    param([string]$DirPath)
    if ([string]::IsNullOrWhiteSpace($DirPath)) { return $null }
    $key = $DirPath.ToLowerInvariant()
    if ($null -ne $script:SharedDirFileCache) {
        $cachedVal = $null
        if ($script:SharedDirFileCache.TryGetValue($key, [ref]$cachedVal)) {
            if ($cachedVal -eq '__MISSING__') { return $null }
            return $cachedVal
        }
        if (-not [System.IO.Directory]::Exists($DirPath)) {
            $script:SharedDirFileCache[$key] = '__MISSING__'
            return $null
        }
        $map = @{}
        try {
            foreach ($f in [System.IO.Directory]::GetFiles($DirPath)) {
                $bn = [System.IO.Path]::GetFileName($f).ToLowerInvariant()
                $map[$bn] = $f
            }
        } catch {}
        $script:SharedDirFileCache[$key] = $map
        return $map
    }

    if ($script:DirFileCache.ContainsKey($key)) {
        return $script:DirFileCache[$key]
    }
    if ($script:DirFileCache.Count -ge 4096) {
        $script:DirFileCache.Clear()
    }
    if (-not [System.IO.Directory]::Exists($DirPath)) {
        $script:DirFileCache[$key] = $null
        return $null
    }
    $map = @{}
    try {
        foreach ($f in [System.IO.Directory]::GetFiles($DirPath)) {
            $bn = [System.IO.Path]::GetFileName($f).ToLowerInvariant()
            $map[$bn] = $f
        }
    } catch {}
    $script:DirFileCache[$key] = $map
    return $map
}

function Find-FileInDirCache {
    param([string]$DirPath, [string]$FileNameLower)
    $map = Get-DirFileMap $DirPath
    if ($null -eq $map) { return $null }
    if ($map.ContainsKey($FileNameLower)) { return [string]$map[$FileNameLower] }
    return $null
}

function ConvertTo-ThumbJpegBytes {
    param([byte[]]$InputBytes)
    $msIn = [System.IO.MemoryStream]::new($InputBytes)
    # validateImageData=$false reads header dimensions without decoding pixels upfront
    $img = [System.Drawing.Image]::FromStream($msIn, $false, $false)
    try {
        $srcW = $img.Width
        $srcH = $img.Height

        # Fast passthrough: already a compact JPEG <= 800px (e.g. Dynamo/Avail sidecar)
        if ($img.RawFormat.Guid -eq [System.Drawing.Imaging.ImageFormat]::Jpeg.Guid -and $srcW -le 800 -and $srcH -le 800 -and $InputBytes.Length -le 262144) {
            return @{
                jpegBytes = $InputBytes
                lowDetail = ($srcW -lt 32 -or $srcH -lt 32)
            }
        }

        $scale = [Math]::Min(1.0, [Math]::Min(800.0 / [Math]::Max(1, $srcW), 800.0 / [Math]::Max(1, $srcH)))
        $dstW = [Math]::Max(1, [int][Math]::Round($srcW * $scale))
        $dstH = [Math]::Max(1, [int][Math]::Round($srcH * $scale))

        $bmp = New-Object System.Drawing.Bitmap($dstW, $dstH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.Clear([System.Drawing.Color]::White)
                if ($dstW -eq $srcW -and $dstH -eq $srcH) {
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
                } else {
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
                }
                $g.DrawImage($img, 0, 0, $dstW, $dstH)
            } finally { $g.Dispose() }

            $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
            $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [int64]85)
            $msOut = New-Object System.IO.MemoryStream
            $bmp.Save($msOut, $script:JpegCodec, $ep)
            $outArr = $msOut.ToArray()
            $msOut.Dispose()
            $ep.Dispose()
            return @{
                jpegBytes = $outArr
                lowDetail = ($dstW -lt 32 -or $dstH -lt 32)
            }
        } finally { $bmp.Dispose() }
    } finally {
        $img.Dispose()
        $msIn.Dispose()
    }
}

function Split-CsvLineSimple {
    param([string]$Line)
    $out = New-Object System.Collections.ArrayList
    $cur = New-Object System.Text.StringBuilder
    $inQuotes = $false
    for ($i = 0; $i -lt $Line.Length; $i++) {
        $ch = $Line[$i]
        if ($ch -eq '"') {
            if ($inQuotes -and ($i + 1) -lt $Line.Length -and $Line[$i + 1] -eq '"') {
                [void]$cur.Append('"')
                $i++
            } else {
                $inQuotes = -not $inQuotes
            }
        } elseif ($ch -eq ',' -and -not $inQuotes) {
            [void]$out.Add($cur.ToString().Trim())
            [void]$cur.Clear()
        } else {
            [void]$cur.Append($ch)
        }
    }
    [void]$out.Add($cur.ToString().Trim())
    return ,$out
}

function Parse-TypeCatalogTxt {
    param([string]$RfaFilePath)
    $dir = [System.IO.Path]::GetDirectoryName($RfaFilePath)
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($RfaFilePath)
    $txtPath = [System.IO.Path]::Combine($dir, "$stem.txt")
    if (-not [System.IO.File]::Exists($txtPath)) { return $null }

    try {
        $fi = New-Object System.IO.FileInfo($txtPath)
        $bytes = [System.IO.File]::ReadAllBytes($txtPath)
        $text = if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) {
            [System.Text.Encoding]::Unicode.GetString($bytes, 2, $bytes.Length - 2)
        } elseif ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
            [System.Text.Encoding]::UTF8.GetString($bytes, 3, $bytes.Length - 3)
        } else {
            [System.Text.Encoding]::UTF8.GetString($bytes)
        }
        $lines = @($text -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        if ($lines.Count -lt 2 -or -not $lines[0].Contains('##')) { return $null }

        $rawHeaders = Split-CsvLineSimple $lines[0]
        $matCols = New-Object System.Collections.ArrayList
        $mfrCol = -1; $modelCol = -1; $descCol = -1
        for ($hIdx = 1; $hIdx -lt $rawHeaders.Count; $hIdx++) {
            $h = ([string]$rawHeaders[$hIdx]).Split(@('##'), [System.StringSplitOptions]::None)[0].Trim().ToLowerInvariant()
            if ($h.Contains('material') -or $h.Contains('finish')) { [void]$matCols.Add($hIdx) }
            if ($mfrCol -eq -1 -and $h.Contains('manufacturer')) { $mfrCol = $hIdx }
            if ($modelCol -eq -1 -and $h -eq 'model') { $modelCol = $hIdx }
            if ($descCol -eq -1 -and $h.Contains('description')) { $descCol = $hIdx }
        }

        $types = New-Object System.Collections.ArrayList
        $mats = New-Object System.Collections.ArrayList
        $bits = New-Object System.Collections.ArrayList
        $mfr = $null; $mdl = $null; $dsc = $null

        for ($li = 1; $li -lt $lines.Count; $li++) {
            $cols = Split-CsvLineSimple $lines[$li]
            if ($cols.Count -gt 0 -and $cols[0]) {
                [void]$types.Add([string]$cols[0])
                [void]$bits.Add([string]$cols[0])
            }
            if ($mfrCol -ge 0 -and $mfrCol -lt $cols.Count -and $cols[$mfrCol]) {
                if (-not $mfr) { $mfr = [string]$cols[$mfrCol] }
                [void]$bits.Add([string]$cols[$mfrCol])
            }
            if ($modelCol -ge 0 -and $modelCol -lt $cols.Count -and $cols[$modelCol]) {
                if (-not $mdl) { $mdl = [string]$cols[$modelCol] }
                [void]$bits.Add([string]$cols[$modelCol])
            }
            if ($descCol -ge 0 -and $descCol -lt $cols.Count -and $cols[$descCol]) {
                if (-not $dsc) { $dsc = [string]$cols[$descCol] }
                [void]$bits.Add([string]$cols[$descCol])
            }
            foreach ($mc in $matCols) {
                if ($mc -lt $cols.Count -and $cols[$mc]) {
                    [void]$mats.Add([string]$cols[$mc])
                    [void]$bits.Add([string]$cols[$mc])
                }
            }
        }

        $joined = $bits -join "`n"
        if ($joined.Length -gt 16384) { $joined = $joined.Substring(0, 16384) }
        return @{
            revitTypes    = $types
            materials     = $mats
            extractedText = $joined
            manufacturer  = $mfr
            model         = $mdl
            description   = $dsc
            mtimeTicks    = $fi.LastWriteTimeUtc.Ticks
        }
    } catch { return $null }
}

$script:MetadataDbCache = @{}

function Test-IsIgnoredSidecarMaterial {
    param([string]$MatName)
    if ([string]::IsNullOrWhiteSpace($MatName)) { return $true }
    $low = $MatName.Trim().ToLowerInvariant()
    $ignored = @('default', 'by category', 'generic', 'material', 'none', 'varies', 'tbd', 'analytical panels', 'analytical spaces', 'analytical surfaces', 'poche', 'air')
    if ($ignored -contains $low) { return $true }
    if ($low.StartsWith('default ') -or $low.StartsWith('phase -') -or $low.StartsWith('<')) { return $true }
    return $false
}

function ConvertFrom-DynamoSidecarEntry {
    param($Raw, [long]$MtimeTicks)
    if (-not ($Raw -is [System.Collections.IDictionary])) { return $null }
    $parts = New-Object System.Collections.ArrayList
    if ($Raw['viewName']) { [void]$parts.Add(([string]$Raw['viewName']).Trim()) }
    if ($Raw['titleOnSheet']) { [void]$parts.Add(([string]$Raw['titleOnSheet']).Trim()) }
    $mats = New-Object System.Collections.ArrayList
    foreach ($m in (Ensure-ArrayList $Raw['materials'])) {
        $cm = ([string]$m).Trim()
        if ($cm -and -not (Test-IsIgnoredSidecarMaterial $cm)) {
            [void]$mats.Add($cm)
            [void]$parts.Add($cm)
        }
    }
    $types = New-Object System.Collections.ArrayList
    foreach ($t in (Ensure-ArrayList $Raw['types'])) {
        $ct = ([string]$t).Trim()
        if ($ct) { [void]$types.Add($ct) }
    }
    foreach ($arrKey in @('textNotes', 'tagTexts', 'filledRegions', 'detailItems', 'nestedFamilies', 'subcategories', 'types')) {
        foreach ($v in (Ensure-ArrayList $Raw[$arrKey])) {
            $cv = ([string]$v).Trim()
            if ($cv) { [void]$parts.Add($cv) }
        }
    }
    $joined = $parts -join "`n"
    if ($joined.Length -gt 16384) { $joined = $joined.Substring(0, 16384) }
    $cat = if ($Raw['category']) { ([string]$Raw['category']).Trim() } else { $null }
    $hostT = if ($Raw['hostType']) { ([string]$Raw['hostType']).Trim() } else { $null }
    return @{
        extractedText = $joined
        materials     = $mats
        revitCategory = $cat
        revitHostType = $hostT
        revitTypes    = $types
        mtimeTicks    = $MtimeTicks
    }
}

function Get-ConsolidatedMetadataDb {
    param([string]$DbPath)
    try {
        $fi = New-Object System.IO.FileInfo($DbPath)
        $ticks = $fi.LastWriteTimeUtc.Ticks
        $cacheKey = $DbPath.ToLowerInvariant()
        if ($null -ne $script:SharedMetadataDbCache) {
            $sharedHit = $null
            if ($script:SharedMetadataDbCache.TryGetValue($cacheKey, [ref]$sharedHit)) {
                if ($null -ne $sharedHit -and $sharedHit['mtimeTicks'] -eq $ticks) { return $sharedHit }
            }
        } elseif ($script:MetadataDbCache.ContainsKey($DbPath)) {
            $cached = $script:MetadataDbCache[$DbPath]
            if ($cached['mtimeTicks'] -eq $ticks) { return $cached }
        }
        $raw = ConvertFrom-SafeJson (Read-Utf8Text $DbPath)
        if (-not ($raw -is [System.Collections.IDictionary])) { return $null }
        $rawEntries = $raw['entries']
        $entries = @{}
        $byBase = @{}
        if ($rawEntries -is [System.Collections.IDictionary]) {
            foreach ($ek in $rawEntries.psbase.Keys) {
                $ev = $rawEntries[$ek]
                if (-not ($ev -is [System.Collections.IDictionary])) { continue }
                $nk = ([string]$ek).Replace('\', '/').ToLowerInvariant()
                $entries[$nk] = $ev
                $slashIdx = $nk.LastIndexOf('/')
                $bn = if ($slashIdx -ge 0) { $nk.Substring($slashIdx + 1) } else { $nk }
                if ($bn -and -not $byBase.ContainsKey($bn)) { $byBase[$bn] = $ev }
            }
        }
        $obj = @{
            mtimeTicks = $ticks
            entries    = $entries
            byBaseName = $byBase
        }
        if ($null -ne $script:SharedMetadataDbCache) {
            $script:SharedMetadataDbCache[$cacheKey] = $obj
        } else {
            $script:MetadataDbCache[$DbPath] = $obj
        }
        return $obj
    } catch { return $null }
}

function Get-AncestorDbPathsForDir {
    param([string]$DirPath)
    $key = $DirPath.ToLowerInvariant()
    if ($null -ne $script:SharedAncestorDbCache) {
        $sharedAnc = $null
        if ($script:SharedAncestorDbCache.TryGetValue($key, [ref]$sharedAnc)) {
            return ,$sharedAnc
        }
    } elseif ($script:AncestorDbCache.ContainsKey($key)) {
        return ,$script:AncestorDbCache[$key]
    }
    if ($null -eq $script:SharedAncestorDbCache -and $script:AncestorDbCache.Count -ge 4096) {
        $script:AncestorDbCache.Clear()
    }
    $found = New-Object System.Collections.ArrayList
    $candDirs = New-Object System.Collections.ArrayList
    [void]$candDirs.Add($DirPath)
    [void]$candDirs.Add([System.IO.Path]::Combine($DirPath, 'Thumbnails'))
    [void]$candDirs.Add([System.IO.Path]::Combine($DirPath, '.thumbs'))
    $cur = $DirPath
    for ($depth = 0; $depth -lt 8; $depth++) {
        $parent = $null
        try { $parent = [System.IO.Path]::GetDirectoryName($cur) } catch {}
        if ([string]::IsNullOrEmpty($parent) -or $parent -eq $cur) { break }
        [void]$candDirs.Add($parent)
        $cur = $parent
    }
    foreach ($cd in $candDirs) {
        $hit = Find-FileInDirCache -DirPath $cd -FileNameLower 'uclassets-metadata.json'
        if ($hit) { [void]$found.Add(@{ dir = $cd; dbPath = $hit }) }
    }
    if ($null -ne $script:SharedAncestorDbCache) {
        $script:SharedAncestorDbCache[$key] = $found
    } else {
        $script:AncestorDbCache[$key] = $found
    }
    return ,$found
}

function Parse-DynamoSidecarJson {
    param([string]$FilePath)
    $fullPath = $FilePath
    try { $fullPath = [System.IO.Path]::GetFullPath($FilePath) } catch {}
    $dir = [System.IO.Path]::GetDirectoryName($fullPath)
    $stemLow = [System.IO.Path]::GetFileNameWithoutExtension($fullPath).ToLowerInvariant()
    $baseLow = [System.IO.Path]::GetFileName($fullPath).ToLowerInvariant()

    # 1. Lookup cached ancestor uclassets-metadata.json DBs (0 File.Exists calls per file)
    $ancList = Get-AncestorDbPathsForDir -DirPath $dir
    foreach ($anc in $ancList) {
        $cd = [string]$anc['dir']
        $dbPath = [string]$anc['dbPath']
        $db = Get-ConsolidatedMetadataDb $dbPath
        if ($null -eq $db) { continue }

        $leaf = [System.IO.Path]::GetFileName($cd).ToLowerInvariant()
        $relRoot = if ($leaf -eq 'thumbnails' -or $leaf -eq '.thumbs') { [System.IO.Path]::GetDirectoryName($cd) } else { $cd }
        $rootNorm = $relRoot.TrimEnd('\', '/')
        $relKey = ''
        if ($fullPath.StartsWith($rootNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
            $relKey = $fullPath.Substring($rootNorm.Length).TrimStart('\', '/').Replace('\', '/').ToLowerInvariant()
        }
        $foundEntry = $null
        if ($relKey -and $db['entries'].ContainsKey($relKey)) {
            $foundEntry = $db['entries'][$relKey]
        } elseif ($db['byBaseName'].ContainsKey($baseLow)) {
            $foundEntry = $db['byBaseName'][$baseLow]
        }
        if ($null -ne $foundEntry) {
            return ConvertFrom-DynamoSidecarEntry -Raw $foundEntry -MtimeTicks ([long]$db['mtimeTicks'])
        }
    }

    # 2. Fallback to legacy per-file <stem>.uclassets.json via cached dir map
    $legacyName = "$stemLow.uclassets.json"
    $sidecarPath = $null
    foreach ($cd in @($dir, [System.IO.Path]::Combine($dir, 'Thumbnails'), [System.IO.Path]::Combine($dir, '.thumbs'))) {
        $cand = Find-FileInDirCache -DirPath $cd -FileNameLower $legacyName
        if ($cand) { $sidecarPath = $cand; break }
    }
    if (-not $sidecarPath) { return $null }

    try {
        $fi = New-Object System.IO.FileInfo($sidecarPath)
        $raw = ConvertFrom-SafeJson (Read-Utf8Text $sidecarPath)
        return ConvertFrom-DynamoSidecarEntry -Raw $raw -MtimeTicks $fi.LastWriteTimeUtc.Ticks
    } catch { return $null }
}

function Invoke-WindowsOcrOnImage {
    param([string]$ImagePath)
    if ([string]::IsNullOrWhiteSpace($ImagePath) -or -not [System.IO.File]::Exists($ImagePath)) { return $null }
    try {
        Add-Type -AssemblyName System.Runtime.WindowsRuntime -ErrorAction Stop
        $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
        $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
        $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
        $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
        }) | Select-Object -First 1
        if ($null -eq $asTaskGeneric) { return $null }

        $awaitOp = {
            param($WinRtOp, [Type]$ResultType)
            $t = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtOp))
            [void]$t.Wait(8000)
            if ($t.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) { return $t.Result }
            return $null
        }

        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
        if ($null -eq $engine) { return $null }
        $file = & $awaitOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
        if ($null -eq $file) { return $null }
        $stream = & $awaitOp ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
        if ($null -eq $stream) { return $null }
        try {
            $decoder = & $awaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
            if ($null -eq $decoder) { return $null }
            $softBmp = & $awaitOp ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
            if ($null -eq $softBmp) { return $null }
            try {
                $ocrRes = & $awaitOp ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
                if ($null -ne $ocrRes -and $ocrRes.Text) {
                    $txt = ([string]$ocrRes.Text).Trim()
                    if ($txt.Length -gt 16384) { $txt = $txt.Substring(0, 16384) }
                    return $txt
                }
            } finally { $softBmp.Dispose() }
        } finally { $stream.Dispose() }
    } catch { return $null }
    return $null
}

function Find-SidecarsForFile {
    param([string]$FilePath, [string]$Ext)
    $dir = [System.IO.Path]::GetDirectoryName($FilePath)
    $stemLow = [System.IO.Path]::GetFileNameWithoutExtension($FilePath).ToLowerInvariant()
    $sidecarImg = $null
    $sidecarPdf = $null

    foreach ($candDir in @($dir, [System.IO.Path]::Combine($dir, 'Thumbnails'), [System.IO.Path]::Combine($dir, '.thumbs'))) {
        $dirMap = Get-DirFileMap $candDir
        if ($null -eq $dirMap) { continue }
        if (-not $sidecarImg) {
            foreach ($imgExt in @('.jpg', '.jpeg', '.jpe', '.png', '.tif', '.tiff', '.bmp', '.tga')) {
                $key = "$stemLow$imgExt"
                if ($dirMap.ContainsKey($key)) {
                    $cand = [string]$dirMap[$key]
                    if ([string]::Compare($cand, $FilePath, [System.StringComparison]::OrdinalIgnoreCase) -ne 0) {
                        $sidecarImg = $cand
                        break
                    }
                }
            }
        }
        if (-not $sidecarPdf -and $Ext -ne 'pdf') {
            $pdfKey = "$stemLow.pdf"
            if ($dirMap.ContainsKey($pdfKey)) { $sidecarPdf = [string]$dirMap[$pdfKey] }
        }
        if ($sidecarImg -and ($sidecarPdf -or $Ext -eq 'pdf')) { break }
    }
    return @{ sidecarImg = $sidecarImg; sidecarPdf = $sidecarPdf }
}

function Get-AssetMetadataAndThumb {
    param(
        $Ctx,
        [string]$FilePath,
        [string]$Profile = 'general',
        $Taxonomy = $null,
        $FolderSegments = $null,
        [bool]$RunOcr = $false,
        $ExistingMeta = $null,
        [bool]$SkipThumbnail = $false,
        $CompiledTaxonomy = $null
    )
    $ext = [System.IO.Path]::GetExtension($FilePath).TrimStart('.').ToLowerInvariant()
    $dispName = [System.IO.Path]::GetFileNameWithoutExtension($FilePath)
    $meta = @{}
    $embedded = $null
    $extraMaterials = New-Object System.Collections.ArrayList
    $baseSig = ''
    try {
        $fiMain = New-Object System.IO.FileInfo($FilePath)
        $baseSig = "$($fiMain.Length):$($fiMain.LastWriteTimeUtc.ToString('o'))"
    } catch {}

    $swParse = [System.Diagnostics.Stopwatch]::StartNew()
    $sidecars = Find-SidecarsForFile -FilePath $FilePath -Ext $ext
    $sidecarImg = $sidecars['sidecarImg']
    $sidecarPdf = $sidecars['sidecarPdf']
    $needEmbeddedPreview = (-not $SkipThumbnail) -and (-not $sidecarImg)

    if ($ext -in @('rvt', 'rfa', 'rte', 'rft')) {
        $r = Parse-RevitMetadataAndPreview -FilePath $FilePath -IncludePreview $needEmbeddedPreview
        $meta = $r.metadata; $embedded = $r.preview
        if ($r.extraMaterials) {
            foreach ($em in $r.extraMaterials) { [void]$extraMaterials.Add($em) }
        }
        if ($ext -eq 'rfa') {
            $txtHit = Find-FileInDirCache -DirPath ([System.IO.Path]::GetDirectoryName($FilePath)) -FileNameLower "$($dispName.ToLowerInvariant()).txt"
            if ($txtHit) {
                $tc = Parse-TypeCatalogTxt $FilePath
                if ($null -ne $tc) {
                    if ($tc['manufacturer'] -and -not $meta['revitManufacturer']) { $meta['revitManufacturer'] = $tc['manufacturer'] }
                    if ($tc['model'] -and -not $meta['revitModel']) { $meta['revitModel'] = $tc['model'] }
                    if ($tc['description'] -and -not $meta['revitDescription']) { $meta['revitDescription'] = $tc['description'] }
                    if ($tc['revitTypes'] -and $tc['revitTypes'].Count -gt 0) {
                        $mergedT = New-Object System.Collections.ArrayList
                        $seenT = @{}
                        foreach ($t in (Ensure-ArrayList $meta['revitTypes'])) {
                            $lt = ([string]$t).ToLowerInvariant()
                            if (-not $seenT.ContainsKey($lt)) { $seenT[$lt] = $true; [void]$mergedT.Add($t) }
                        }
                        foreach ($t in $tc['revitTypes']) {
                            $lt = ([string]$t).ToLowerInvariant()
                            if (-not $seenT.ContainsKey($lt)) { $seenT[$lt] = $true; [void]$mergedT.Add($t) }
                        }
                        $meta['revitTypes'] = $mergedT
                    }
                    foreach ($m in $tc['materials']) { [void]$extraMaterials.Add($m) }
                    $comb = @($meta['extractedText'], $tc['extractedText']) | Where-Object { $_ }
                    $joinedTc = $comb -join "`n"
                    if ($joinedTc.Length -gt 16384) { $joinedTc = $joinedTc.Substring(0, 16384) }
                    if ($joinedTc) {
                        $meta['extractedText'] = $joinedTc
                        if (-not $meta['extractedTextSource']) { $meta['extractedTextSource'] = 'type_catalog' }
                    }
                    $baseSig = "$baseSig|tc:$($tc['mtimeTicks'])"
                }
            }
        }
    } elseif ($ext -eq 'dwg') {
        $r = Parse-DwgMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'dxf') {
        $r = Parse-DxfMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'pat') {
        $r = Parse-PatFileMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'bhx') {
        $r = Parse-BhxFileMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -in @('dwf', 'dwfx')) {
        $r = Parse-DwfMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -in @('psd', 'psb')) {
        $r = Parse-PsdMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -in @('max', 'dgn', 'cel')) {
        $r = Parse-OlePreviewMetadataAndPreview $FilePath $ext
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'rpc') {
        $r = Parse-RpcMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'url') {
        $r = Parse-UrlShortcutMetadata $FilePath
        $meta = $r.metadata; $embedded = $r.preview
    } elseif ($ext -eq 'emf' -and $needEmbeddedPreview) {
        $embedded = Convert-EmfFileToJpegBytes $FilePath
    } elseif ($ext -in @('skp', '3dm', 'docx', 'xlsx', 'pptx')) {
        $r = Parse-OfficeOrGenericPreview $FilePath $ext
        $meta = $r.metadata; $embedded = $r.preview
    }

    # Tier 1 Dynamo JSON sidecar
    $dyn = Parse-DynamoSidecarJson $FilePath
    if ($null -ne $dyn) {
        if ($dyn['revitCategory'] -and -not $meta['revitCategory']) { $meta['revitCategory'] = $dyn['revitCategory'] }
        if ($dyn['revitHostType'] -and -not $meta['revitHostType']) { $meta['revitHostType'] = $dyn['revitHostType'] }
        if ($dyn['revitTypes'] -and $dyn['revitTypes'].Count -gt 0) {
            $mt = New-Object System.Collections.ArrayList
            $st = @{}
            foreach ($t in (Ensure-ArrayList $meta['revitTypes'])) { $st[([string]$t).ToLowerInvariant()] = $true; [void]$mt.Add($t) }
            foreach ($t in $dyn['revitTypes']) { if (-not $st.ContainsKey(([string]$t).ToLowerInvariant())) { $st[([string]$t).ToLowerInvariant()] = $true; [void]$mt.Add($t) } }
            $meta['revitTypes'] = $mt
        }
        foreach ($m in $dyn['materials']) { [void]$extraMaterials.Add($m) }
        $combDyn = @($dyn['extractedText'], $meta['extractedText']) | Where-Object { $_ }
        $joinedDyn = $combDyn -join "`n"
        if ($joinedDyn.Length -gt 16384) { $joinedDyn = $joinedDyn.Substring(0, 16384) }
        if ($joinedDyn) {
            $meta['extractedText'] = $joinedDyn
            $meta['extractedTextSource'] = 'dynamo_sidecar'
        }
        $baseSig = "$baseSig|dyn:$($dyn['mtimeTicks'])"
    }

    # Canonical hierarchical Revit Category normalization (families only + System Families .rvt)
    $customCatMap = $null
    if ($Taxonomy -is [System.Collections.IDictionary]) { $customCatMap = $Taxonomy['revitCategoryMap'] }
    if ($ext -eq 'rfa' -or $ext -eq 'rft') {
        $rawCat = if ($meta['revitRawCategory']) { [string]$meta['revitRawCategory'] } elseif ($meta['revitCategory']) { [string]$meta['revitCategory'] } else { '' }
        if ($rawCat) {
            $normCat = Normalize-RevitCategory -RawCategory $rawCat -FileExtension $ext -FilePath $FilePath -CustomMap $customCatMap
            if ($normCat -and $normCat -ne $rawCat) {
                $meta['revitRawCategory'] = $rawCat
                $meta['revitCategory'] = $normCat
            } elseif ($normCat) {
                $meta['revitCategory'] = $normCat
            }
        }
    } elseif ($ext -eq 'rvt') {
        if (Test-SystemFamilyRvt -FilePath $FilePath) {
            $meta['revitCategory'] = 'System Families'
        } else {
            if ($meta.ContainsKey('revitCategory')) { $meta.Remove('revitCategory') }
            if ($meta.ContainsKey('revitRawCategory')) { $meta.Remove('revitRawCategory') }
        }
    } elseif ($meta.ContainsKey('revitCategory')) {
        $meta.Remove('revitCategory')
        if ($meta.ContainsKey('revitRawCategory')) { $meta.Remove('revitRawCategory') }
    }
    $swParse.Stop()

    # 4-Tier JPEG thumbnail pipeline (skipped completely during fast re-tagging)
    $swThumb = [System.Diagnostics.Stopwatch]::StartNew()
    $thumbId = $null
    $thumbSource = 'fallback'
    $needsReview = $true

    if ($sidecarImg) {
        $meta['sidecarPath'] = $sidecarImg
    }
    if ($sidecarPdf -and -not $meta['sidecarPdfPath']) {
        $meta['sidecarPdfPath'] = $sidecarPdf
    }

    if (-not $SkipThumbnail) {
        if ($sidecarImg) {
            try {
                $scExt = [System.IO.Path]::GetExtension($sidecarImg).TrimStart('.').ToLowerInvariant()
                $scBytes = [System.IO.File]::ReadAllBytes($sidecarImg)
                if ($scExt -eq 'tga') { $scBytes = Convert-TgaBytesToJpegBytes $scBytes }
                if ($null -ne $scBytes) {
                    $rast = ConvertTo-ThumbJpegBytes $scBytes
                    $thumbId = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
                    $thumbSource = 'sidecar'
                    $needsReview = $rast.lowDetail
                }
            } catch {}
        }

        if (-not $thumbId) {
            if ($ext -in @('jpg', 'jpeg', 'jpe', 'png', 'tif', 'tiff', 'bmp', 'gif', 'tga')) {
                try {
                    $imgBytes = [System.IO.File]::ReadAllBytes($FilePath)
                    if ($ext -eq 'tga') { $imgBytes = Convert-TgaBytesToJpegBytes $imgBytes }
                    if ($null -ne $imgBytes) {
                        $rast = ConvertTo-ThumbJpegBytes $imgBytes
                        $thumbId = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
                        $thumbSource = 'embedded'
                        $needsReview = $rast.lowDetail
                    }
                } catch {}
            } elseif ($null -ne $embedded) {
                try {
                    $rast = ConvertTo-ThumbJpegBytes $embedded
                    $thumbId = Save-ThumbJpegBytes $Ctx $rast.jpegBytes
                    $thumbSource = 'embedded'
                    $needsReview = $rast.lowDetail
                } catch {}
            }
        }

        if (-not $thumbId) {
            if ($ext -eq 'pdf') { $meta['needsPdfThumb'] = $true }
            elseif ($sidecarPdf) { $meta['sidecarPdfPath'] = $sidecarPdf; $meta['needsPdfThumb'] = $true }
        }
    }
    $swThumb.Stop()

    # Reuse cached extractedText or optionally run Tier 3 Windows OCR on sidecar image
    $swTax = [System.Diagnostics.Stopwatch]::StartNew()
    if (-not $meta['extractedText'] -and $ExistingMeta -is [System.Collections.IDictionary] -and $ExistingMeta['extractedText'] -and [string]$ExistingMeta['extractedTextSignature'] -eq $baseSig) {
        $meta['extractedText'] = [string]$ExistingMeta['extractedText']
        if ($ExistingMeta['extractedTextSource']) { $meta['extractedTextSource'] = [string]$ExistingMeta['extractedTextSource'] }
    }
    if ($RunOcr -and -not $meta['extractedText'] -and $sidecarImg) {
        $ocrTxt = Invoke-WindowsOcrOnImage $sidecarImg
        if ($ocrTxt) {
            $meta['extractedText'] = $ocrTxt
            $meta['extractedTextSource'] = 'windows_ocr'
        }
    }
    if ($baseSig) { $meta['extractedTextSignature'] = $baseSig }

    $autoTags = @{}
    if ($ext) { $autoTags['File Type'] = @($ext.ToUpperInvariant()) }
    if ($meta['revitVersion']) { $autoTags['Revit Version'] = @([string]$meta['revitVersion']) }
    if ($meta['revitFamily']) { $autoTags['Revit Family'] = @([string]$meta['revitFamily']) }
    if ($meta['revitType']) { $autoTags['Revit Type'] = @([string]$meta['revitType']) }
    if ($meta['revitClassification']) { $autoTags['Classification'] = @([string]$meta['revitClassification']) }
    if ($meta['revitSheetNumber']) { $autoTags['Sheet Number'] = @([string]$meta['revitSheetNumber']) }
    if ($meta['dwgVersion']) { $autoTags['AutoCAD Version'] = @([string]$meta['dwgVersion']) }
    if ($meta['skpVersion']) { $autoTags['SketchUp Version'] = @([string]$meta['skpVersion']) }
    if ($meta['rhinoVersion']) { $autoTags['Rhino Version'] = @([string]$meta['rhinoVersion']) }
    if ($meta['patType'] -and $meta['patType'] -ne 'UNKNOWN') {
        $ptLabel = if ($meta['patType'] -eq 'MODEL') { 'Model' } else { 'Drafting' }
        $autoTags['Pattern Type'] = @($ptLabel)
    }
    if ($meta['patUnits'] -and $meta['patUnits'] -ne 'UNKNOWN') {
        $puLabel = if ($meta['patUnits'] -eq 'MM') { 'Metric (mm)' } else { 'Imperial (in)' }
        $autoTags['Pattern Units'] = @($puLabel)
    }
    if ($meta['patPatternCount'] -and [int]$meta['patPatternCount'] -gt 1) {
        $autoTags['Multi-Pattern'] = @('Yes')
    }
    if ($meta['formatVersion']) {
        $autoTags['Format'] = @([string]$meta['formatVersion'])
    }

    $activeTax = $Taxonomy
    $activeComp = $CompiledTaxonomy
    if ($null -eq $activeTax -and $null -eq $activeComp) {
        $tRes = Get-AecTaxonomy -Ctx $Ctx
        $activeTax = $tRes['taxonomy']
        $activeComp = $tRes['compiled']
    }
    $taxOut = Invoke-TaxonomyAutoTagging -FilePath $FilePath -DisplayName $dispName -FileExtension $ext -FolderSegments $FolderSegments -Metadata $meta -Profile $Profile -Taxonomy $activeTax -ExtraMaterialValues $extraMaterials -CompiledTaxonomy $activeComp
    $meta['needsClassification'] = [bool]$taxOut['needsClassification']
    $taxTags = $taxOut['taxonomyTags']
    if ($taxTags -is [System.Collections.IDictionary]) {
        foreach ($tk in $taxTags.psbase.Keys) {
            if (-not $autoTags.ContainsKey($tk)) { $autoTags[$tk] = New-Object System.Collections.ArrayList }
            elseif (-not ($autoTags[$tk] -is [System.Collections.ArrayList])) {
                $tmpList = New-Object System.Collections.ArrayList
                foreach ($ev in $autoTags[$tk]) { [void]$tmpList.Add($ev) }
                $autoTags[$tk] = $tmpList
            }
            foreach ($tv in (Ensure-ArrayList $taxTags[$tk])) {
                $dup = $false
                $tvLow = ([string]$tv).ToLowerInvariant()
                foreach ($ev in $autoTags[$tk]) { if (([string]$ev).ToLowerInvariant() -eq $tvLow) { $dup = $true; break } }
                if (-not $dup) { [void]$autoTags[$tk].Add($tv) }
            }
        }
    }
    $swTax.Stop()

    return @{
        metadata    = $meta
        autoTags    = $autoTags
        thumbId     = $thumbId
        thumbSource = $thumbSource
        needsReview = $needsReview
        parseMs     = $swParse.ElapsedMilliseconds
        thumbMs     = $swThumb.ElapsedMilliseconds
        taxMs       = $swTax.ElapsedMilliseconds
    }
}
