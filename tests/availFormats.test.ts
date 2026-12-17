import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseDwfFile,
  parseDxfFile,
  parsePsdFile,
  parseRpcFile,
  parseUrlShortcutFile,
} from '../server/parsers/availFormats.js';
import { decodeTgaToRgba, rasterizeToJpeg } from '../server/services/thumbnailService.js';

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-formats-'));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 8); // store
    lh.writeUInt32LE(f.data.length, 18);
    lh.writeUInt32LE(f.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, f.data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(f.data.length, 20);
    cd.writeUInt32LE(f.data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += 30 + nameBuf.length + f.data.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('AVAIL-Parity File Format Parsers', () => {
  it('decodes uncompressed (type 2) and RLE (type 10) 24/32-bit TGA images', async () => {
    // 2x2 uncompressed 24-bit TGA (blue, green, red, white)
    const hdr = Buffer.alloc(18);
    hdr[2] = 2;
    hdr.writeUInt16LE(2, 12);
    hdr.writeUInt16LE(2, 14);
    hdr[16] = 24;
    hdr[17] = 0x20; // top-down
    const px = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
    const tgaUncomp = Buffer.concat([hdr, px]);
    const dec1 = decodeTgaToRgba(tgaUncomp);
    expect(dec1.width).toBe(2);
    expect(dec1.height).toBe(2);
    expect(dec1.data[2]).toBe(255); // first pixel B=255

    const rast = await rasterizeToJpeg(tgaUncomp, 'tga');
    expect(rast.jpegBuffer[0]).toBe(0xff);
    expect(rast.jpegBuffer[1]).toBe(0xd8);

    // 4x1 RLE 32-bit TGA (run of 4 red pixels)
    const hdrRle = Buffer.alloc(18);
    hdrRle[2] = 10;
    hdrRle.writeUInt16LE(4, 12);
    hdrRle.writeUInt16LE(1, 14);
    hdrRle[16] = 32;
    hdrRle[17] = 0x20;
    const rleData = Buffer.from([0x80 | 3, 0, 0, 255, 255]); // repeat 4x BGRA(0,0,255,255)
    const dec2 = decodeTgaToRgba(Buffer.concat([hdrRle, rleData]));
    expect(dec2.width).toBe(4);
    expect(dec2.data[0]).toBe(255); // R=255
    expect(dec2.data[12]).toBe(255); // 4th pixel R=255
  });

  it('parses Windows .url InternetShortcut files', () => {
    const urlPath = path.join(tmpDir, 'revit-docs.url');
    fs.writeFileSync(urlPath, '[InternetShortcut]\r\nURL=https://www.autodesk.com/revit\r\n', 'utf8');
    const parsed = parseUrlShortcutFile(urlPath);
    expect(parsed.targetUrl).toBe('https://www.autodesk.com/revit');
  });

  it('extracts thumbnail and version metadata from .dwfx ZIP container', async () => {
    const pngBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 220 } },
    })
      .png()
      .toBuffer();

    const dwfxPath = path.join(tmpDir, 'sample.dwfx');
    const zip = buildStoredZip([
      { name: 'manifest.xml', data: Buffer.from('<manifest version="6.01" />', 'utf8') },
      { name: 'dwf/documents/sheet1/thumbnail.png', data: pngBuf },
    ]);
    fs.writeFileSync(dwfxPath, zip);

    const res = parseDwfFile(dwfxPath);
    expect(res.metadata.formatVersion).toBe('DWF 6.01');
    expect(res.previewImageBuffer).not.toBeNull();
    expect(res.previewImageBuffer!.subarray(0, 4).toString('hex')).toBe('89504e47');
  });

  it('extracts dimensions, color mode, and 8BIM 1036 JPEG thumbnail from .psd', async () => {
    const jpgBuf = await sharp({
      create: { width: 48, height: 48, channels: 3, background: { r: 200, g: 50, b: 50 } },
    })
      .jpeg()
      .toBuffer();

    // 26-byte PSD header
    const hdr = Buffer.alloc(26);
    hdr.write('8BPS', 0, 'ascii');
    hdr.writeUInt16BE(1, 4); // PSD
    hdr.writeUInt16BE(3, 12); // channels
    hdr.writeUInt32BE(1080, 14); // height
    hdr.writeUInt32BE(1920, 18); // width
    hdr.writeUInt16BE(8, 22); // depth
    hdr.writeUInt16BE(3, 24); // RGB

    const colorModeLen = Buffer.alloc(4); // 0
    // 8BIM resource 1036: 28-byte thumbnail header (format=1) + JPEG
    const thumbHdr = Buffer.alloc(28);
    thumbHdr.writeUInt32BE(1, 0); // JPEG format
    const resData = Buffer.concat([thumbHdr, jpgBuf]);
    const resHdr = Buffer.alloc(12);
    resHdr.write('8BIM', 0, 'ascii');
    resHdr.writeUInt16BE(1036, 4);
    resHdr.writeUInt16BE(0, 6); // empty Pascal string (0 + 1 pad)
    resHdr.writeUInt32BE(resData.length, 8);
    const pad = resData.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
    const resSection = Buffer.concat([resHdr, resData, pad]);
    const resSectionLen = Buffer.alloc(4);
    resSectionLen.writeUInt32BE(resSection.length, 0);

    const psdPath = path.join(tmpDir, 'render.psd');
    fs.writeFileSync(psdPath, Buffer.concat([hdr, colorModeLen, resSectionLen, resSection]));

    const res = parsePsdFile(psdPath);
    expect(res.metadata.imageWidth).toBe(1920);
    expect(res.metadata.imageHeight).toBe(1080);
    expect(res.metadata.colorMode).toBe('RGB (8-bit)');
    expect(res.previewImageBuffer).not.toBeNull();
    expect(res.previewImageBuffer![0]).toBe(0xff);
    expect(res.previewImageBuffer![1]).toBe(0xd8);
  });

  it('parses .dxf $ACADVER and renders 2D wireframe SVG when no THUMBNAILIMAGE exists', async () => {
    const dxfContent = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1032',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '10', '0', '20', '0', '11', '100', '21', '100',
      '0', 'CIRCLE', '10', '50', '20', '50', '40', '25',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const dxfPath = path.join(tmpDir, 'detail.dxf');
    fs.writeFileSync(dxfPath, dxfContent, 'utf8');

    const res = parseDxfFile(dxfPath);
    expect(res.metadata.dwgCode).toBe('AC1032');
    expect(res.metadata.dwgVersion).toBe('AutoCAD 2018+');
    expect(res.previewImageBuffer).not.toBeNull();
    const rast = await rasterizeToJpeg(res.previewImageBuffer!);
    expect(rast.jpegBuffer[0]).toBe(0xff);
    expect(rast.jpegBuffer[1]).toBe(0xd8);
  });

  it('extracts embedded JPEG preview from .rpc container', async () => {
    const jpgBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 40, g: 160, b: 80 } },
    })
      .jpeg()
      .toBuffer();
    const rpcPath = path.join(tmpDir, 'tree.rpc');
    fs.writeFileSync(rpcPath, Buffer.concat([Buffer.from('RPC_HEADER_DATA_0000'), jpgBuf, Buffer.from('TAIL')]));

    const res = parseRpcFile(rpcPath);
    expect(res.metadata.formatVersion).toBe('ArchVision RPC');
    expect(res.previewImageBuffer).not.toBeNull();
    expect(res.previewImageBuffer![0]).toBe(0xff);
    expect(res.previewImageBuffer![1]).toBe(0xd8);
  });
});
