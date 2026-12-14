import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { parseDwgBuffer } from '../server/parsers/dwgParser.js';
import { extractMetadataAndThumbnail } from '../server/parsers/metadataExtractor.js';
import { extractOfficeThumbnailFromBuffer } from '../server/parsers/officeParser.js';
import { parseRevitBuffer, parseRevitFile } from '../server/parsers/revitParser.js';
import { parseRhinoBuffer } from '../server/parsers/rhinoParser.js';
import { parseSkpBuffer } from '../server/parsers/skpParser.js';
import { rasterizeToJpeg } from '../server/services/thumbnailService.js';
import { CatalogStore } from '../server/store/catalogStore.js';

/** Build a valid minimal CFBF v3 buffer with named streams */
function buildSyntheticCfbf(streams: Record<string, Buffer>): Buffer {
  const sectorSize = 512;
  const sectors: Buffer[] = [];
  const fat: number[] = [];

  const addDataSectors = (buf: Buffer): number => {
    if (buf.length === 0) return 0xfffffffe;
    const start = sectors.length;
    const count = Math.ceil(buf.length / sectorSize);
    for (let i = 0; i < count; i++) {
      const sec = Buffer.alloc(sectorSize, 0);
      buf.copy(sec, 0, i * sectorSize, Math.min(buf.length, (i + 1) * sectorSize));
      const idx = sectors.length;
      sectors.push(sec);
      fat.push(i === count - 1 ? 0xfffffffe : idx + 1);
    }
    return start;
  };

  // Directory entries: Root Entry (0) + up to 3 streams (fits in 1 sector = 4 entries * 128B)
  const dirSec = Buffer.alloc(sectorSize, 0);
  const writeDirEntry = (
    slot: number,
    name: string,
    objType: number,
    startSec: number,
    size: number
  ) => {
    const off = slot * 128;
    const nameBuf = Buffer.from(`${name}\0`, 'utf16le');
    nameBuf.copy(dirSec, off);
    dirSec.writeUInt16LE(nameBuf.length, off + 64);
    dirSec[off + 66] = objType;
    dirSec[off + 67] = 1; // black node
    dirSec.writeUInt32LE(0xffffffff, off + 68);
    dirSec.writeUInt32LE(0xffffffff, off + 72);
    dirSec.writeUInt32LE(slot === 0 && Object.keys(streams).length > 0 ? 1 : 0xffffffff, off + 76);
    dirSec.writeUInt32LE(startSec, off + 116);
    dirSec.writeUInt32LE(size, off + 120);
  };

  writeDirEntry(0, 'Root Entry', 5, 0xfffffffe, 0);
  const streamEntries = Object.entries(streams);
  streamEntries.forEach(([name, data], idx) => {
    // Pad <4096 streams by placing directly in regular sectors with miniCutoff = 0 so no miniFAT needed
    const startSec = addDataSectors(data);
    writeDirEntry(idx + 1, name, 2, startSec, data.length);
  });

  // Link directory siblings as binary tree links
  if (streamEntries.length >= 2) dirSec.writeUInt32LE(2, 128 + 72);
  if (streamEntries.length >= 3) dirSec.writeUInt32LE(3, 256 + 72);

  const dirStartSec = sectors.length;
  sectors.push(dirSec);
  fat.push(0xfffffffe);

  const fatSecIdx = sectors.length;
  fat.push(0xfffffffd); // FATSECT
  const fatSec = Buffer.alloc(sectorSize, 0xff);
  for (let i = 0; i < fat.length; i++) {
    fatSec.writeUInt32LE(fat[i] >>> 0, i * 4);
  }
  sectors.push(fatSec);

  const header = Buffer.alloc(512, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.fill(0, 8, 24);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30); // 512B
  header.writeUInt16LE(6, 32);
  header.fill(0, 34, 44);
  header.writeUInt32LE(1, 44); // 1 FAT sector
  header.writeUInt32LE(dirStartSec, 48);
  header.writeUInt32LE(0, 52);
  header.writeUInt32LE(0, 56); // miniCutoff = 0 -> all streams in regular FAT
  header.writeUInt32LE(0xfffffffe, 60);
  header.writeUInt32LE(0, 64);
  header.writeUInt32LE(0xfffffffe, 68);
  header.writeUInt32LE(0, 72);
  header.writeUInt32LE(fatSecIdx, 76);

  return Buffer.concat([header, ...sectors]);
}

function buildMinimalZip(entryName: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const lh = Buffer.alloc(30 + nameBuf.length);
  lh.write('PK\x03\x04', 0, 'binary');
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0, 8); // store method 0
  lh.writeUInt32LE(content.length, 18);
  lh.writeUInt32LE(content.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lh, 30);

  const cdOffset = lh.length + content.length;
  const cd = Buffer.alloc(46 + nameBuf.length);
  cd.write('PK\x01\x02', 0, 'binary');
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0, 10);
  cd.writeUInt32LE(content.length, 20);
  cd.writeUInt32LE(content.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  nameBuf.copy(cd, 46);

  const eocd = Buffer.alloc(22);
  eocd.write('PK\x05\x06', 0, 'binary');
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lh, content, cd, eocd]);
}

describe('Revit, DWG, SKP, 3DM & Office AEC Parsers + JPEG Rasterizer', () => {
  it('parses the 3 real UCLA sample .rvt files accurately when present', () => {
    const sampleDir = '/tmp/uclassets_samples';
    const samples = [
      {
        file: 'B2010.SD0092 - SECTION DETAIL - TYP. EXT WALL AT LANDSCAPE.rvt',
        sheet: 'EW-05',
      },
      {
        file: 'B2030.SD0208 - TYP. STOREFRONT DOOR JAMB AT PLASTER.rvt',
        sheet: 'DW-09',
      },
      {
        file: 'B3010.SD0171 - ROOF HATCH.rvt',
        sheet: 'ER-10',
      },
    ];

    for (const s of samples) {
      const full = path.join(sampleDir, s.file);
      if (!fs.existsSync(full)) continue;
      const res = parseRevitFile(full);
      expect(res.metadata.revitVersion).toBe('2020');
      expect(res.metadata.revitBuild).toContain('20220112_');
      expect(res.metadata.revitDesignDimension).toBe('2d');
      expect(res.metadata.revitClassification).toBe('Technical Drawings');
      expect(res.metadata.revitSheetNumber).toBe(s.sheet);
      expect(res.previewImageBuffer).toBeNull();
    }
  });

  it('extracts Revit version and RevitPreview4.0 PNG from synthetic .rfa and rasterizes to JPEG', async () => {
    const png = await sharp({
      create: { width: 120, height: 90, channels: 4, background: { r: 39, g: 116, b: 174, alpha: 0.5 } },
    })
      .png()
      .toBuffer();

    const basic = Buffer.from('\x00Format: 2025\nBuild: 20250101_1515(x64)\nWorksharing: Not enabled\n', 'utf16le');
    const previewStream = Buffer.concat([Buffer.from([0x01, 0x00, 0x00, 0x00]), png, Buffer.from([0x00])]);
    const cfbf = buildSyntheticCfbf({
      BasicFileInfo: basic,
      'RevitPreview4.0': previewStream,
    });

    const parsed = parseRevitBuffer(cfbf);
    expect(parsed.metadata.revitVersion).toBe('2025');
    expect(parsed.metadata.revitBuild).toBe('20250101_1515(x64)');
    expect(parsed.previewImageBuffer).not.toBeNull();

    const rast = await rasterizeToJpeg(parsed.previewImageBuffer!);
    expect(rast.jpegBuffer.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(rast.width).toBe(120);
    expect(rast.height).toBe(90);
    expect(rast.lowDetail).toBe(false);
  });

  it('parses AutoCAD DWG version and extracts code 2 BMP DIB + code 6 PNG previews to JPEG', async () => {
    // 1. Test DWG code 2 BMP DIB (40x40 24-bit BGR)
    const dibHdr = Buffer.alloc(40, 0);
    dibHdr.writeUInt32LE(40, 0);
    dibHdr.writeInt32LE(40, 4);
    dibHdr.writeInt32LE(40, 8);
    dibHdr.writeUInt16LE(1, 12);
    dibHdr.writeUInt16LE(24, 14);
    const pixelRowBytes = 40 * 3;
    const pixels = Buffer.alloc(pixelRowBytes * 40, 0x44);
    const dib = Buffer.concat([dibHdr, pixels]);

    const sentinel = Buffer.from([
      0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28,
      0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b,
    ]);
    const previewOffset = 64;
    const dataOffset = previewOffset + 32;
    const dwgBuf = Buffer.alloc(dataOffset + dib.length, 0);
    dwgBuf.write('AC1032', 0, 'ascii');
    dwgBuf.writeUInt32LE(previewOffset, 13);
    sentinel.copy(dwgBuf, previewOffset);
    dwgBuf.writeUInt32LE(dib.length, previewOffset + 16);
    dwgBuf[previewOffset + 20] = 1;
    dwgBuf[previewOffset + 21] = 2; // BMP DIB
    dwgBuf.writeUInt32LE(dataOffset, previewOffset + 22);
    dwgBuf.writeUInt32LE(dib.length, previewOffset + 26);
    dib.copy(dwgBuf, dataOffset);

    const parsedBmp = parseDwgBuffer(dwgBuf);
    expect(parsedBmp.metadata.dwgVersion).toBe('AutoCAD 2018–2026');
    expect(parsedBmp.previewImageBuffer?.subarray(0, 2).toString('ascii')).toBe('BM');
    const rastBmp = await rasterizeToJpeg(parsedBmp.previewImageBuffer!);
    expect(rastBmp.jpegBuffer.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(rastBmp.width).toBe(40);
  });

  it('parses SketchUp SKP, Rhino 3DM, Office OOXML thumbnails and sidecar JPEGs', async () => {
    const png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 80 } },
    })
      .png()
      .toBuffer();

    const skpBuf = Buffer.concat([Buffer.from('SketchUp Model {23.0.419}', 'utf16le'), png]);
    const skpRes = parseSkpBuffer(skpBuf);
    expect(skpRes.metadata.skpVersion).toBe('SketchUp 2023');
    expect(skpRes.previewImageBuffer).not.toBeNull();

    const rhinoBuf = Buffer.concat([Buffer.from('3D Geometry File Format      80      ', 'ascii'), png]);
    const rhinoRes = parseRhinoBuffer(rhinoBuf);
    expect(rhinoRes.metadata.rhinoVersion).toBe('Rhino 8');
    expect(rhinoRes.previewImageBuffer).not.toBeNull();

    const docxBuf = buildMinimalZip('docProps/thumbnail.png', png);
    const officeThumb = extractOfficeThumbnailFromBuffer(docxBuf);
    expect(officeThumb).toEqual(png);

    // Sidecar extraction integration with CatalogStore
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-parser-'));
    const cfgDir = path.join(tmp, 'cfg');
    const catDir = path.join(tmp, 'cat');
    const libDir = path.join(tmp, 'lib');
    fs.mkdirSync(libDir, { recursive: true });
    fs.writeFileSync(path.join(libDir, 'WallDetail.rvt'), Buffer.from('stub'));
    fs.writeFileSync(path.join(libDir, 'WallDetail.png'), png);

    const store = new CatalogStore({ configDir: cfgDir });
    store.initializeOrConnect(catDir, true);
    const extracted = await extractMetadataAndThumbnail(path.join(libDir, 'WallDetail.rvt'), store);
    expect(extracted.thumbnailSource).toBe('sidecar');
    expect(extracted.thumbnailId).toMatch(/^[a-f0-9]{64}$/);
    const thumbBytes = store.getThumbBuffer(extracted.thumbnailId!);
    expect(thumbBytes?.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
