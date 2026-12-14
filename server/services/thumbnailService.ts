import sharp from 'sharp';

export interface RasterizeResult {
  jpegBuffer: Buffer;
  width: number;
  height: number;
  lowDetail: boolean;
}

/**
 * Pure TypeScript uncompressed BMP decoder (8-bit indexed, 24-bit BGR, 32-bit BGRA)
 * so DWG DIB previews and .bmp files rasterize cleanly without ImageMagick.
 */
export function decodeBmpToRgba(bmp: Buffer): { data: Buffer; width: number; height: number } {
  if (bmp.length < 54 || bmp[0] !== 0x42 || bmp[1] !== 0x4d) {
    throw new Error('Invalid BMP signature');
  }
  const pixelOffset = bmp.readUInt32LE(10);
  const dibSize = bmp.readUInt32LE(14);
  const width = bmp.readInt32LE(18);
  const rawHeight = bmp.readInt32LE(22);
  const bpp = bmp.readUInt16LE(28);
  const compression = dibSize >= 40 ? bmp.readUInt32LE(30) : 0;

  if (width <= 0 || rawHeight === 0 || width > 8192 || Math.abs(rawHeight) > 8192) {
    throw new Error('Unsupported BMP dimensions');
  }
  if (compression !== 0 && compression !== 3) {
    throw new Error(`Unsupported BMP compression: ${compression}`);
  }

  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const rgba = Buffer.alloc(width * height * 4);
  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  const paletteOffset = 14 + dibSize;

  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y;
    const srcRowStart = pixelOffset + srcY * rowStride;
    if (srcRowStart >= bmp.length) continue;

    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (bpp === 24) {
        const p = srcRowStart + x * 3;
        if (p + 2 >= bmp.length) continue;
        rgba[dst] = bmp[p + 2];
        rgba[dst + 1] = bmp[p + 1];
        rgba[dst + 2] = bmp[p];
        rgba[dst + 3] = 255;
      } else if (bpp === 32) {
        const p = srcRowStart + x * 4;
        if (p + 3 >= bmp.length) continue;
        rgba[dst] = bmp[p + 2];
        rgba[dst + 1] = bmp[p + 1];
        rgba[dst + 2] = bmp[p];
        rgba[dst + 3] = 255;
      } else if (bpp === 8) {
        const p = srcRowStart + x;
        if (p >= bmp.length) continue;
        const idx = bmp[p];
        const pal = paletteOffset + idx * 4;
        if (pal + 2 < bmp.length) {
          rgba[dst] = bmp[pal + 2];
          rgba[dst + 1] = bmp[pal + 1];
          rgba[dst + 2] = bmp[pal];
          rgba[dst + 3] = 255;
        }
      } else if (bpp === 4) {
        const p = srcRowStart + (x >> 1);
        if (p >= bmp.length) continue;
        const byte = bmp[p];
        const idx = x % 2 === 0 ? (byte >> 4) & 0x0f : byte & 0x0f;
        const pal = paletteOffset + idx * 4;
        if (pal + 2 < bmp.length) {
          rgba[dst] = bmp[pal + 2];
          rgba[dst + 1] = bmp[pal + 1];
          rgba[dst + 2] = bmp[pal];
          rgba[dst + 3] = 255;
        }
      } else {
        throw new Error(`Unsupported BMP bit depth: ${bpp}`);
      }
    }
  }

  return { data: rgba, width, height };
}

export async function rasterizeToJpeg(inputBuffer: Buffer): Promise<RasterizeResult> {
  let pipeline: sharp.Sharp;
  if (inputBuffer.length >= 2 && inputBuffer[0] === 0x42 && inputBuffer[1] === 0x4d) {
    const bmp = decodeBmpToRgba(inputBuffer);
    pipeline = sharp(bmp.data, {
      raw: { width: bmp.width, height: bmp.height, channels: 4 },
    });
  } else {
    pipeline = sharp(inputBuffer, { failOn: 'none' }).rotate();
  }

  const { data, info } = await pipeline
    .flatten({ background: '#ffffff' })
    .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  const lowDetail = info.width < 32 || info.height < 32;
  return {
    jpegBuffer: data,
    width: info.width,
    height: info.height,
    lowDetail,
  };
}

export function decodeDataUrl(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) {
    return Buffer.from(dataUrl, 'base64');
  }
  const b64 = dataUrl.slice(comma + 1);
  return Buffer.from(b64, 'base64');
}
