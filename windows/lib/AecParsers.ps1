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
    try {
        if ($fs.Length -lt 512) { return $results }
        $header = New-Object byte[] 512
        [void]$fs.Read($header, 0, 512)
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

        $readSec = {
            param([uint32]$secIdx)
            $pos = ([int64]$secIdx + 1) * $sectorSize
            if ($pos -ge $fs.Length) { return ,([byte[]]@()) }
            [void]$fs.Seek($pos, [System.IO.SeekOrigin]::Begin)
            $buf = New-Object byte[] $sectorSize
            $read = $fs.Read($buf, 0, $sectorSize)
            if ($read -lt $sectorSize) {
                $trimmed = New-Object byte[] $read
                [Array]::Copy($buf, $trimmed, $read)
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
            $dbuf = & $readSec $difatSec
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
        foreach ($fsIdx in $fatSectorIds) {
            $fbuf = & $readSec $fsIdx
            $copyBytes = [Math]::Min(([int][Math]::Floor($fbuf.Length / 4)) * 4, ($totalFatEntries * 4) - $fatByteOffset)
            if ($copyBytes -gt 0) {
                [System.Buffer]::BlockCopy($fbuf, 0, $fat, $fatByteOffset, $copyBytes)
                $fatByteOffset += $copyBytes
            }
        }

        $readChain = {
            param([uint32]$startSec, [int64]$maxBytes)
            $ms = New-Object System.IO.MemoryStream
            $sec = $startSec
            $seen = @{}
            while ([int64]$sec -lt $script:CfbfMaxRegSector -and $ms.Length -lt $maxBytes -and -not $seen.ContainsKey($sec)) {
                $seen[$sec] = $true
                $b = & $readSec $sec
                if ($b.Length -eq 0) { break }
                $ms.Write($b, 0, $b.Length)
                $sec = if ($sec -lt $fat.Length) { $fat[[int]$sec] } else { $script:CfbfEndOfChain }
            }
            $arr = $ms.ToArray()
            $ms.Dispose()
            if ($arr.Length -gt $maxBytes) {
                $out = New-Object byte[] ([int]$maxBytes)
                [Array]::Copy($arr, $out, [int]$maxBytes)
                return ,$out
            }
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
        $fs.Dispose()
    }
    return $results
}

function Parse-RevitMetadataAndPreview {
    param([string]$FilePath)
    $meta = @{}
    $preview = $null
    try {
        $streams = Read-CfbfNamedStreams -FilePath $FilePath -TargetNames @('BasicFileInfo', 'ProjectInformation', 'PartAtom', 'RevitPreview4.0')
    } catch {
        return @{ metadata = $meta; preview = $null }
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
            if (-not $meta['revitVersion'] -and $xmlText -match '<A:product-version>([^<]+)</A:product-version>') {
                if ($matches[1] -match '\b(20\d{2})\b') { $meta['revitVersion'] = $matches[1] }
            }
            if ($xmlText -match 'rel="design-2d"') { $meta['revitDesignDimension'] = '2d' }
            elseif ($xmlText -match 'rel="design-3d"') { $meta['revitDesignDimension'] = '3d' }
            foreach ($pair in @(
                @('Family', 'revitFamily'),
                @('Type', 'revitType'),
                @('Category', 'revitCategory'),
                @('VIEWS___Classification', 'revitClassification'),
                @('Sheet_Number', 'revitSheetNumber'),
                @('Sheet_Name', 'revitSheetName'),
                @('Detail_Number', 'revitDetailNumber')
            )) {
                $tag = $pair[0]; $field = $pair[1]
                if ($xmlText -match "<$tag(?:\s[^>]*)?>([^<]+)</$tag>") {
                    $meta[$field] = [System.Net.WebUtility]::HtmlDecode($matches[1].Trim())
                }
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

    return @{ metadata = $meta; preview = $preview }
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

function ConvertTo-ThumbJpegBytes {
    param([byte[]]$InputBytes)
    $msIn = [System.IO.MemoryStream]::new($InputBytes)
    $img = [System.Drawing.Image]::FromStream($msIn)
    try {
        $srcW = $img.Width
        $srcH = $img.Height
        $scale = [Math]::Min(1.0, [Math]::Min(800.0 / [Math]::Max(1, $srcW), 800.0 / [Math]::Max(1, $srcH)))
        $dstW = [Math]::Max(1, [int][Math]::Round($srcW * $scale))
        $dstH = [Math]::Max(1, [int][Math]::Round($srcH * $scale))

        $bmp = New-Object System.Drawing.Bitmap($dstW, $dstH, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            try {
                $g.Clear([System.Drawing.Color]::White)
                $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $g.DrawImage($img, 0, 0, $dstW, $dstH)
            } finally { $g.Dispose() }

            $jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
            $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
            $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [int64]85)
            $msOut = New-Object System.IO.MemoryStream
            $bmp.Save($msOut, $jpegCodec, $ep)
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

function Get-AssetMetadataAndThumb {
    param($Ctx, [string]$FilePath)
    $ext = [System.IO.Path]::GetExtension($FilePath).TrimStart('.').ToLowerInvariant()
    $meta = @{}
    $embedded = $null

    if ($ext -in @('rvt', 'rfa', 'rte', 'rft')) {
        $r = Parse-RevitMetadataAndPreview $FilePath
        $meta = $r.metadata; $embedded = $r.preview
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
    } elseif ($ext -eq 'emf') {
        $embedded = Convert-EmfFileToJpegBytes $FilePath
    } elseif ($ext -in @('skp', '3dm', 'docx', 'xlsx', 'pptx')) {
        $r = Parse-OfficeOrGenericPreview $FilePath $ext
        $meta = $r.metadata; $embedded = $r.preview
    }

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

    # 4-Tier JPEG thumbnail pipeline
    $thumbId = $null
    $thumbSource = 'fallback'
    $needsReview = $true

    $dir = [System.IO.Path]::GetDirectoryName($FilePath)
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($FilePath)
    $sidecarImg = $null
    $sidecarPdf = $null

    foreach ($candDir in @($dir, [System.IO.Path]::Combine($dir, 'Thumbnails'), [System.IO.Path]::Combine($dir, '.thumbs'))) {
        if (-not [System.IO.Directory]::Exists($candDir)) { continue }
        foreach ($imgExt in @('.jpg', '.jpeg', '.jpe', '.png', '.tif', '.tiff', '.bmp', '.tga')) {
            $cand = [System.IO.Path]::Combine($candDir, "$stem$imgExt")
            if ([System.IO.File]::Exists($cand) -and $cand -ne $FilePath) { $sidecarImg = $cand; break }
        }
        if (-not $sidecarPdf -and $ext -ne 'pdf') {
            $candP = [System.IO.Path]::Combine($candDir, "$stem.pdf")
            if ([System.IO.File]::Exists($candP)) { $sidecarPdf = $candP }
        }
        if ($sidecarImg) { break }
    }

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
                $meta['sidecarPath'] = $sidecarImg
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

    return @{
        metadata    = $meta
        autoTags    = $autoTags
        thumbId     = $thumbId
        thumbSource = $thumbSource
        needsReview = $needsReview
    }
}
