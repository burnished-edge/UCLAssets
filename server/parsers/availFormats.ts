import fs from 'node:fs';
import type { ContentMetadata } from '../../src/types/catalog.js';
import { CfbfDocument } from './cfbfReader.js';
import { extractZipEntries } from './zipMiniReader.js';

export interface FormatParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
}

const ACAD_VERSION_MAP: Record<string, string> = {
  AC1009: 'AutoCAD R11/R12',
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018+',
};

const PSD_COLOR_MODES: Record<number, string> = {
  0: 'Bitmap',
  1: 'Grayscale',
  2: 'Indexed',
  3: 'RGB',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab',
};

/**
 * 1. Windows .url Internet Shortcut parser
 */
export function parseUrlShortcutFile(filePath: string): { targetUrl?: string; iconFile?: string } {
  const text = fs.readFileSync(filePath, 'utf8');
  let targetUrl: string | undefined;
  let iconFile: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!targetUrl && /^URL\s*=/i.test(line)) {
      targetUrl = line.replace(/^URL\s*=\s*/i, '').trim();
    } else if (!iconFile && /^IconFile\s*=/i.test(line)) {
      iconFile = line.replace(/^IconFile\s*=\s*/i, '').trim();
    }
  }
  return { targetUrl, iconFile };
}

/**
 * 2. Autodesk .dwf / .dwfx (ZIP-based container)
 */
export function parseDwfFile(filePath: string): FormatParseResult {
  const buf = fs.readFileSync(filePath);
  const metadata: ContentMetadata = {};
  let previewImageBuffer: Buffer | null = null;

  // Locate PK header (some older DWF files have a short text banner before PK\x03\x04)
  const pkIdx = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (pkIdx === -1) return { metadata, previewImageBuffer };

  const zipBuf = pkIdx > 0 ? buf.subarray(pkIdx) : buf;
  const entries = extractZipEntries(zipBuf);

  let bestThumbScore = -1;
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (/\.(png|jpg|jpeg)$/.test(lower)) {
      const score = lower.includes('thumbnail') ? 100 + entry.data.length : entry.data.length;
      if (score > bestThumbScore && entry.data.length > 100) {
        bestThumbScore = score;
        previewImageBuffer = entry.data;
      }
    } else if (lower.endsWith('manifest.xml') || lower.endsWith('descriptor.xml')) {
      const xml = entry.data.toString('utf8');
      const verM = xml.match(/version="([^"]+)"/i);
      if (verM && !metadata.formatVersion) {
        metadata.formatVersion = `DWF ${verM[1]}`;
      }
    }
  }

  return { metadata, previewImageBuffer };
}

/**
 * 3. Adobe Photoshop .psd binary parser (Header + 8BIM Resource ID 1036 / 1033 embedded JPEG)
 */
export function parsePsdFile(filePath: string): FormatParseResult {
  const buf = fs.readFileSync(filePath);
  const metadata: ContentMetadata = {};
  let previewImageBuffer: Buffer | null = null;

  if (buf.length < 26 || buf.subarray(0, 4).toString('ascii') !== '8BPS') {
    return { metadata, previewImageBuffer };
  }

  const version = buf.readUInt16BE(4); // 1 = PSD, 2 = PSB
  const height = buf.readUInt32BE(14);
  const width = buf.readUInt32BE(18);
  const depth = buf.readUInt16BE(22);
  const colorModeId = buf.readUInt16BE(24);

  metadata.imageWidth = width;
  metadata.imageHeight = height;
  metadata.colorMode = `${PSD_COLOR_MODES[colorModeId] ?? `Mode ${colorModeId}`} (${depth}-bit)`;
  metadata.formatVersion = version === 2 ? 'PSB (Large Document)' : 'PSD';

  // Skip Color Mode Data section
  let pos = 26;
  if (pos + 4 > buf.length) return { metadata, previewImageBuffer };
  const colorModeLen = buf.readUInt32BE(pos);
  pos += 4 + colorModeLen;

  // Image Resources section
  if (pos + 4 > buf.length) return { metadata, previewImageBuffer };
  const resourcesLen = buf.readUInt32BE(pos);
  pos += 4;
  const resourcesEnd = Math.min(buf.length, pos + resourcesLen);

  while (pos + 12 <= resourcesEnd) {
    const sig = buf.subarray(pos, pos + 4).toString('ascii');
    if (sig !== '8BIM' && sig !== 'MeSa') break;
    pos += 4;
    const resId = buf.readUInt16BE(pos);
    pos += 2;
    const nameLen = buf[pos];
    pos += 1 + nameLen;
    if ((1 + nameLen) % 2 !== 0) pos += 1; // pad to even
    if (pos + 4 > resourcesEnd) break;
    const dataLen = buf.readUInt32BE(pos);
    pos += 4;
    const dataStart = pos;
    const dataEnd = Math.min(resourcesEnd, dataStart + dataLen);

    // 1036 = Photoshop 5.0+ JPEG thumbnail, 1033 = Photoshop 4.0 JPEG thumbnail
    if ((resId === 1036 || resId === 1033) && dataLen > 28) {
      const format = buf.readUInt32BE(dataStart);
      if (format === 1) {
        const jpegSlice = buf.subarray(dataStart + 28, dataEnd);
        if (jpegSlice.length > 4 && jpegSlice[0] === 0xff && jpegSlice[1] === 0xd8) {
          previewImageBuffer = Buffer.from(jpegSlice);
          if (resId === 1036) break;
        }
      }
    }

    pos = dataStart + dataLen + (dataLen % 2);
  }

  return { metadata, previewImageBuffer };
}

/**
 * 4. AutoCAD .dxf parser ($ACADVER, THUMBNAILIMAGE hex BMP, + 2D vector wireframe SVG fallback)
 */
export function parseDxfFile(filePath: string): FormatParseResult {
  const st = fs.statSync(filePath);
  // Read up to 24 MB for text DXF parsing
  const maxBytes = Math.min(st.size, 24 * 1024 * 1024);
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(maxBytes);
  try {
    fs.readSync(fd, buf, 0, maxBytes, 0);
  } finally {
    fs.closeSync(fd);
  }

  const text = buf.toString('latin1');
  const lines = text.split(/\r?\n/);
  const metadata: ContentMetadata = {};
  let previewImageBuffer: Buffer | null = null;

  const thumbHexChunks: string[] = [];
  let inThumbnailSection = false;
  let inEntitiesSection = false;
  const dxfTexts: string[] = [];
  const dxfLayers = new Set<string>();
  const cleanMtext = (raw: string): string =>
    raw
      .replace(/\\P/gi, '\n')
      .replace(/\\[fFcChHwWtTqQaAoOlLkKpPxX][^;]*;/g, '')
      .replace(/\\~/g, ' ')
      .replace(/\\\\/g, '\\')
      .replace(/[{}]/g, '')
      .trim();

  interface DxfSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const segments: DxfSegment[] = [];
  const maxWireSegs = 2500;

  let i = 0;
  while (i + 1 < lines.length) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    i += 2;

    if (code === '9' && val === '$ACADVER' && i + 1 < lines.length) {
      const vCode = lines[i].trim();
      const vVal = lines[i + 1].trim();
      if (vCode === '1') {
        metadata.dwgCode = vVal;
        metadata.dwgVersion = ACAD_VERSION_MAP[vVal] ?? vVal;
        i += 2;
      }
      continue;
    }

    if (code === '0' && val === 'SECTION' && i + 1 < lines.length) {
      const sCode = lines[i].trim();
      const sVal = lines[i + 1].trim().toUpperCase();
      if (sCode === '2') {
        inThumbnailSection = sVal === 'THUMBNAILIMAGE';
        inEntitiesSection = sVal === 'ENTITIES';
        i += 2;
      }
      continue;
    }

    if (code === '0' && val === 'ENDSEC') {
      inThumbnailSection = false;
      inEntitiesSection = false;
      continue;
    }

    if (inThumbnailSection && code === '310') {
      thumbHexChunks.push(val);
      continue;
    }

    if (inEntitiesSection && code === '8') {
      const layerLow = val.toLowerCase();
      if (val && layerLow !== '0' && layerLow !== 'defpoints' && dxfLayers.size < 200) {
        dxfLayers.add(val);
      }
      continue;
    }

    if (inEntitiesSection && code === '0') {
      const entType = val.toUpperCase();
      if (entType === 'TEXT' || entType === 'MTEXT' || entType === 'ATTRIB') {
        const chunks: string[] = [];
        while (i + 1 < lines.length && lines[i].trim() !== '0') {
          const ec = lines[i].trim();
          const ev = lines[i + 1];
          i += 2;
          if (ec === '8') {
            const lTrim = ev.trim();
            const lLow = lTrim.toLowerCase();
            if (lTrim && lLow !== '0' && lLow !== 'defpoints' && dxfLayers.size < 200) {
              dxfLayers.add(lTrim);
            }
          } else if (ec === '1' || ec === '3') {
            chunks.push(ev);
          }
        }
        const cleaned = cleanMtext(chunks.join(''));
        if (cleaned && dxfTexts.length < 500) {
          dxfTexts.push(cleaned);
        }
        continue;
      }
      if (segments.length >= maxWireSegs) continue;
      if (entType === 'LINE') {
        let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
        while (i + 1 < lines.length && lines[i].trim() !== '0') {
          const ec = lines[i].trim();
          const evRaw = lines[i + 1].trim();
          const ev = Number(evRaw);
          i += 2;
          if (ec === '8') {
            const lLow = evRaw.toLowerCase();
            if (evRaw && lLow !== '0' && lLow !== 'defpoints' && dxfLayers.size < 200) dxfLayers.add(evRaw);
          } else if (ec === '10') x1 = ev;
          else if (ec === '20') y1 = ev;
          else if (ec === '11') x2 = ev;
          else if (ec === '21') y2 = ev;
        }
        if ([x1, y1, x2, y2].every(Number.isFinite)) {
          segments.push({ x1, y1, x2, y2 });
        }
      } else if (entType === 'LWPOLYLINE') {
        const pts: Array<{ x: number; y: number }> = [];
        let curX: number | null = null;
        let closed = false;
        while (i + 1 < lines.length && lines[i].trim() !== '0') {
          const ec = lines[i].trim();
          const evRaw = lines[i + 1].trim();
          const ev = Number(evRaw);
          i += 2;
          if (ec === '8') {
            const lLow = evRaw.toLowerCase();
            if (evRaw && lLow !== '0' && lLow !== 'defpoints' && dxfLayers.size < 200) dxfLayers.add(evRaw);
          } else if (ec === '70' && (ev & 1) === 1) closed = true;
          else if (ec === '10') curX = ev;
          else if (ec === '20' && curX !== null) {
            if (Number.isFinite(curX) && Number.isFinite(ev)) pts.push({ x: curX, y: ev });
            curX = null;
          }
        }
        for (let p = 0; p + 1 < pts.length && segments.length < maxWireSegs; p++) {
          segments.push({ x1: pts[p].x, y1: pts[p].y, x2: pts[p + 1].x, y2: pts[p + 1].y });
        }
        if (closed && pts.length > 2 && segments.length < maxWireSegs) {
          segments.push({ x1: pts[pts.length - 1].x, y1: pts[pts.length - 1].y, x2: pts[0].x, y2: pts[0].y });
        }
      } else if (entType === 'CIRCLE' || entType === 'ARC') {
        let cx = 0, cy = 0, r = 0, a1 = 0, a2 = 360;
        while (i + 1 < lines.length && lines[i].trim() !== '0') {
          const ec = lines[i].trim();
          const evRaw = lines[i + 1].trim();
          const ev = Number(evRaw);
          i += 2;
          if (ec === '8') {
            const lLow = evRaw.toLowerCase();
            if (evRaw && lLow !== '0' && lLow !== 'defpoints' && dxfLayers.size < 200) dxfLayers.add(evRaw);
          } else if (ec === '10') cx = ev;
          else if (ec === '20') cy = ev;
          else if (ec === '40') r = ev;
          else if (ec === '50') a1 = ev;
          else if (ec === '51') a2 = ev;
        }
        if (r > 0 && Number.isFinite(cx) && Number.isFinite(cy)) {
          let sweep = entType === 'CIRCLE' ? 360 : a2 - a1;
          if (sweep <= 0) sweep += 360;
          const steps = Math.max(8, Math.min(36, Math.round(sweep / 15)));
          for (let s = 0; s < steps && segments.length < maxWireSegs; s++) {
            const rad1 = ((a1 + (sweep * s) / steps) * Math.PI) / 180;
            const rad2 = ((a1 + (sweep * (s + 1)) / steps) * Math.PI) / 180;
            segments.push({
              x1: cx + Math.cos(rad1) * r,
              y1: cy + Math.sin(rad1) * r,
              x2: cx + Math.cos(rad2) * r,
              y2: cy + Math.sin(rad2) * r,
            });
          }
        }
      }
    }
  }

  const combinedDxfText = [...dxfTexts, ...Array.from(dxfLayers)].filter(Boolean).join('\n').trim();
  if (combinedDxfText) {
    metadata.extractedText = combinedDxfText.slice(0, 16384);
    metadata.extractedTextSource = 'dxf_text';
  }

  // Prefer embedded THUMBNAILIMAGE BMP
  if (thumbHexChunks.length > 0) {
    try {
      const hex = thumbHexChunks.join('').replace(/[^0-9a-fA-F]/g, '');
      const dib = Buffer.from(hex, 'hex');
      if (dib.length >= 40) {
        if (dib[0] === 0x42 && dib[1] === 0x4d) {
          previewImageBuffer = dib;
        } else {
          // Wrap raw DIB in 14-byte BMP file header
          const headerSize = dib.readUInt32LE(0);
          const bpp = dib.readUInt16LE(14);
          const clrUsed = dib.readUInt32LE(32);
          const palColors = bpp <= 8 ? (clrUsed || 1 << bpp) : 0;
          const pixelOffset = 14 + headerSize + palColors * 4;
          const bmpHeader = Buffer.alloc(14);
          bmpHeader.write('BM', 0, 'ascii');
          bmpHeader.writeUInt32LE(14 + dib.length, 2);
          bmpHeader.writeUInt32LE(pixelOffset, 10);
          previewImageBuffer = Buffer.concat([bmpHeader, dib]);
        }
      }
    } catch {
      // fall through to wireframe
    }
  }

  // Fallback to 2D wireframe SVG
  if (!previewImageBuffer && segments.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of segments) {
      if (s.x1 < minX) minX = s.x1;
      if (s.x2 < minX) minX = s.x2;
      if (s.x1 > maxX) maxX = s.x1;
      if (s.x2 > maxX) maxX = s.x2;
      if (s.y1 < minY) minY = s.y1;
      if (s.y2 < minY) minY = s.y2;
      if (s.y1 > maxY) maxY = s.y1;
      if (s.y2 > maxY) maxY = s.y2;
    }
    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);
    const size = 800;
    const pad = 40;
    const scale = (size - pad * 2) / Math.max(spanX, spanY);
    const ox = pad + ((size - pad * 2) - spanX * scale) * 0.5;
    const oy = pad + ((size - pad * 2) - spanY * scale) * 0.5;

    const svgLines = segments.map((s) => {
      const x1 = (ox + (s.x1 - minX) * scale).toFixed(1);
      const y1 = (size - (oy + (s.y1 - minY) * scale)).toFixed(1);
      const x2 = (ox + (s.x2 - minX) * scale).toFixed(1);
      const y2 = (size - (oy + (s.y2 - minY) * scale)).toFixed(1);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
    });

    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`,
      `<rect width="${size}" height="${size}" fill="#ffffff" />`,
      `<g stroke="#0f172a" stroke-width="1.5" stroke-linecap="round">`,
      ...svgLines,
      `</g>`,
      `</svg>`,
    ].join('\n');
    previewImageBuffer = Buffer.from(svg, 'utf8');
  }

  return { metadata, previewImageBuffer };
}

/**
 * 5. OLE2 / CFBF SummaryInformation thumbnail extractor (.max, .dgn, .cel)
 */
export function parseOlePreviewFile(filePath: string, ext: string): FormatParseResult {
  const metadata: ContentMetadata = {
    formatVersion: ext === 'max' ? '3ds Max Scene' : ext === 'dgn' ? 'MicroStation DGN' : 'MicroStation Cell Library',
  };
  let previewImageBuffer: Buffer | null = null;

  try {
    const cfbf = CfbfDocument.fromFile(filePath);
    try {
      const summary = cfbf.readStreamByName('\x05SummaryInformation');
      if (summary && summary.length > 48) {
        previewImageBuffer = extractThumbnailFromSummaryInfo(summary);
      }
      // Fallback: some DGN/MAX files store an embedded PNG/JPEG/BMP directly in a preview stream
      if (!previewImageBuffer) {
        const entries = cfbf.listEntries();
        for (const entry of entries) {
          const lower = entry.name.toLowerCase();
          if (entry.objType === 2 && (lower.includes('thumb') || lower.includes('preview') || lower.includes('image'))) {
            const sBuf = cfbf.readStreamByName(entry.name);
            if (sBuf && sBuf.length > 64) {
              const found = extractEmbeddedImageBytes(sBuf);
              if (found) {
                previewImageBuffer = found;
                break;
              }
            }
          }
        }
      }
    } finally {
      cfbf.close();
    }
  } catch {
    // Non-OLE or unreadable; return basic metadata
  }

  return { metadata, previewImageBuffer };
}

function extractThumbnailFromSummaryInfo(buf: Buffer): Buffer | null {
  // OLE PropertySetStream: byte 44 = section0 offset
  if (buf.length < 52) return null;
  const secOffset = buf.readUInt32LE(44);
  if (secOffset + 8 > buf.length) return null;
  const propCount = buf.readUInt32LE(secOffset + 4);
  const maxProps = Math.min(propCount, 64);

  for (let i = 0; i < maxProps; i++) {
    const entryPos = secOffset + 8 + i * 8;
    if (entryPos + 8 > buf.length) break;
    const propId = buf.readUInt32LE(entryPos);
    const relOff = buf.readUInt32LE(entryPos + 4);
    if (propId !== 17) continue; // PIDSI_THUMBNAIL = 0x11 (17)

    const valPos = secOffset + relOff;
    if (valPos + 16 > buf.length) break;
    const vtType = buf.readUInt32LE(valPos);
    if (vtType !== 0x47) continue; // VT_CF
    const clipSize = buf.readUInt32LE(valPos + 4);
    const clipFmt = buf.readInt32LE(valPos + 8);
    const clipDataStart = valPos + 12;
    const clipDataEnd = Math.min(buf.length, valPos + 8 + clipSize);
    if (clipDataEnd <= clipDataStart + 4) break;

    // Built-in Windows clipboard format (-1), followed by 4-byte format ID (CF_DIB = 8, CF_BITMAP = 2)
    if (clipFmt === -1 && clipDataStart + 44 <= clipDataEnd) {
      const cfId = buf.readUInt32LE(clipDataStart);
      if (cfId === 8) {
        const dib = buf.subarray(clipDataStart + 4, clipDataEnd);
        if (dib.length >= 40) {
          const headerSize = dib.readUInt32LE(0);
          const bpp = dib.readUInt16LE(14);
          const clrUsed = dib.readUInt32LE(32);
          const palColors = bpp <= 8 ? (clrUsed || 1 << bpp) : 0;
          const pixelOffset = 14 + headerSize + palColors * 4;
          const bmpHeader = Buffer.alloc(14);
          bmpHeader.write('BM', 0, 'ascii');
          bmpHeader.writeUInt32LE(14 + dib.length, 2);
          bmpHeader.writeUInt32LE(pixelOffset, 10);
          return Buffer.concat([bmpHeader, dib]);
        }
      }
    }

    // Fallback: scan clip data for embedded PNG/JPEG/BMP
    return extractEmbeddedImageBytes(buf.subarray(clipDataStart, clipDataEnd));
  }

  return null;
}

/**
 * 6. ArchVision .rpc parser (scans for embedded JFIF JPEG or BMP preview)
 */
export function parseRpcFile(filePath: string): FormatParseResult {
  const metadata: ContentMetadata = { formatVersion: 'ArchVision RPC' };
  const st = fs.statSync(filePath);
  const maxRead = Math.min(st.size, 8 * 1024 * 1024);
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(maxRead);
  try {
    fs.readSync(fd, buf, 0, maxRead, 0);
  } finally {
    fs.closeSync(fd);
  }

  const previewImageBuffer = extractEmbeddedImageBytes(buf);
  return { metadata, previewImageBuffer };
}

export function extractEmbeddedImageBytes(buf: Buffer): Buffer | null {
  // 1. PNG
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngIend = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  const pStart = buf.indexOf(pngSig);
  if (pStart !== -1) {
    const pEnd = buf.indexOf(pngIend, pStart + 8);
    if (pEnd !== -1) return Buffer.from(buf.subarray(pStart, pEnd + pngIend.length));
  }

  // 2. JPEG (FF D8 FF ... FF D9)
  const jpgSig = Buffer.from([0xff, 0xd8, 0xff]);
  const jStart = buf.indexOf(jpgSig);
  if (jStart !== -1) {
    const jEnd = buf.indexOf(Buffer.from([0xff, 0xd9]), jStart + 4);
    if (jEnd !== -1 && jEnd - jStart > 128) {
      return Buffer.from(buf.subarray(jStart, jEnd + 2));
    }
  }

  return null;
}
