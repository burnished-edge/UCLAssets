import fs from 'node:fs';
import type { ContentMetadata } from '../../src/types/catalog.js';

export interface DwgParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
}

const DWG_VERSIONS: Record<string, string> = {
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000–2002',
  AC1018: 'AutoCAD 2004–2006',
  AC1021: 'AutoCAD 2007–2009',
  AC1024: 'AutoCAD 2010–2012',
  AC1027: 'AutoCAD 2013–2017',
  AC1032: 'AutoCAD 2018–2026',
};

const DWG_PREVIEW_SENTINEL = Buffer.from([
  0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28,
  0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b,
]);

export function wrapDibAsBmp(dib: Buffer): Buffer | null {
  if (dib.length < 40) return null;
  const biSize = dib.readUInt32LE(0);
  if (biSize < 12 || biSize > dib.length) return null;
  const biBitCount = biSize >= 40 ? dib.readUInt16LE(14) : dib.readUInt16LE(10);
  const biClrUsed = biSize >= 40 ? dib.readUInt32LE(32) : 0;
  const numColors = biClrUsed !== 0 ? biClrUsed : biBitCount <= 8 ? 1 << biBitCount : 0;
  const bfOffBits = 14 + biSize + numColors * 4;
  const bfSize = 14 + dib.length;

  const header = Buffer.alloc(14);
  header.write('BM', 0, 'ascii');
  header.writeUInt32LE(bfSize, 2);
  header.writeUInt32LE(0, 6);
  header.writeUInt32LE(bfOffBits, 10);
  return Buffer.concat([header, dib]);
}

export function parseDwgBuffer(buf: Buffer): DwgParseResult {
  const metadata: ContentMetadata = {};
  if (buf.length < 24) {
    return { metadata, previewImageBuffer: null };
  }

  const magic = buf.subarray(0, 6).toString('ascii');
  if (magic.startsWith('AC')) {
    metadata.dwgCode = magic;
    metadata.dwgVersion = DWG_VERSIONS[magic] ?? `AutoCAD (${magic})`;
  }

  const previewAddr = buf.readUInt32LE(13);
  if (previewAddr === 0 || previewAddr + 24 >= buf.length) {
    return { metadata, previewImageBuffer: null };
  }

  // Validate sentinel
  if (!buf.subarray(previewAddr, previewAddr + 16).equals(DWG_PREVIEW_SENTINEL)) {
    return { metadata, previewImageBuffer: null };
  }

  const imageCount = buf[previewAddr + 20];
  let cursor = previewAddr + 21;

  let bmpFallback: Buffer | null = null;
  for (let i = 0; i < imageCount && cursor + 9 <= buf.length; i++) {
    const code = buf[cursor];
    const start = buf.readUInt32LE(cursor + 1);
    const size = buf.readUInt32LE(cursor + 5);
    cursor += 9;

    if (size === 0 || start + size > buf.length) continue;
    const slice = buf.subarray(start, start + size);

    if (code === 6) {
      // PNG preview (AutoCAD 2013+)
      return { metadata, previewImageBuffer: slice };
    }
    if (code === 2 && !bmpFallback) {
      // BMP DIB preview (no 14-byte BITMAPFILEHEADER)
      bmpFallback = wrapDibAsBmp(slice);
    }
  }

  return { metadata, previewImageBuffer: bmpFallback };
}

export function parseDwgFile(filePath: string): DwgParseResult {
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(64);
    const readHead = fs.readSync(fd, head, 0, 64, 0);
    if (readHead < 6) return { metadata: {}, previewImageBuffer: null };

    const metadata: ContentMetadata = {};
    const magic = head.subarray(0, 6).toString('ascii');
    if (magic.startsWith('AC')) {
      metadata.dwgCode = magic;
      metadata.dwgVersion = DWG_VERSIONS[magic] ?? `AutoCAD (${magic})`;
    }

    if (readHead < 24) {
      return { metadata, previewImageBuffer: null };
    }

    const st = fs.fstatSync(fd);
    const previewAddr = head.readUInt32LE(13);
    if (previewAddr === 0 || previewAddr + 32 >= st.size) {
      return { metadata, previewImageBuffer: null };
    }

    // Read preview header + up to 2MB for embedded preview
    const previewWindow = Buffer.alloc(Math.min(2 * 1024 * 1024, st.size - previewAddr));
    fs.readSync(fd, previewWindow, 0, previewWindow.length, previewAddr);
    if (!previewWindow.subarray(0, 16).equals(DWG_PREVIEW_SENTINEL)) {
      return { metadata, previewImageBuffer: null };
    }

    const overallSize = previewWindow.readUInt32LE(16);
    const imageCount = previewWindow[20];
    let cursor = 21;
    let bmpFallback: Buffer | null = null;

    for (let i = 0; i < imageCount && cursor + 9 <= previewWindow.length; i++) {
      const code = previewWindow[cursor];
      const start = previewWindow.readUInt32LE(cursor + 1);
      const size = previewWindow.readUInt32LE(cursor + 5);
      cursor += 9;

      if (size === 0 || size > 10 * 1024 * 1024 || start + size > st.size) continue;
      if (code !== 6 && code !== 2) continue;

      let slice: Buffer;
      if (start >= previewAddr && start + size <= previewAddr + previewWindow.length) {
        slice = previewWindow.subarray(start - previewAddr, start - previewAddr + size);
      } else if (overallSize > 0) {
        slice = Buffer.alloc(size);
        fs.readSync(fd, slice, 0, size, start);
      } else {
        continue;
      }

      if (code === 6) return { metadata, previewImageBuffer: slice };
      if (code === 2 && !bmpFallback) bmpFallback = wrapDibAsBmp(slice);
    }

    return { metadata, previewImageBuffer: bmpFallback };
  } finally {
    fs.closeSync(fd);
  }
}
