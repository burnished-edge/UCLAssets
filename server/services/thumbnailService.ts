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

/**
 * Pure TypeScript Truevision TGA decoder (uncompressed type 2 and RLE type 10, 24-bit BGR and 32-bit BGRA).
 */
export function decodeTgaToRgba(tga: Buffer): { data: Buffer; width: number; height: number } {
  if (tga.length < 18) throw new Error('Invalid TGA header');
  const idLength = tga[0];
  const colorMapType = tga[1];
  const imageType = tga[2];
  const colorMapLength = tga.readUInt16LE(5);
  const colorMapEntrySize = tga[7];
  const width = tga.readUInt16LE(12);
  const height = tga.readUInt16LE(14);
  const bpp = tga[16];
  const descriptor = tga[17];

  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) {
    throw new Error('Unsupported TGA dimensions');
  }
  if (imageType !== 2 && imageType !== 10) {
    throw new Error(`Unsupported TGA image type: ${imageType}`);
  }
  if (bpp !== 24 && bpp !== 32) {
    throw new Error(`Unsupported TGA bit depth: ${bpp}`);
  }

  const bytesPerPixel = bpp / 8;
  const colorMapBytes = colorMapType === 1 ? Math.ceil((colorMapLength * colorMapEntrySize) / 8) : 0;
  let offset = 18 + idLength + colorMapBytes;
  const totalPixels = width * height;
  const pixels = Buffer.alloc(totalPixels * 4);

  const writePixel = (pixIdx: number, b: number, g: number, r: number, a: number) => {
    const x = pixIdx % width;
    const rawY = Math.floor(pixIdx / width);
    const topDown = (descriptor & 0x20) !== 0;
    const y = topDown ? rawY : height - 1 - rawY;
    const dst = (y * width + x) * 4;
    pixels[dst] = r;
    pixels[dst + 1] = g;
    pixels[dst + 2] = b;
    pixels[dst + 3] = a;
  };

  if (imageType === 2) {
    for (let i = 0; i < totalPixels && offset + bytesPerPixel <= tga.length; i++) {
      const b = tga[offset];
      const g = tga[offset + 1];
      const r = tga[offset + 2];
      const a = bytesPerPixel === 4 ? tga[offset + 3] : 255;
      writePixel(i, b, g, r, a);
      offset += bytesPerPixel;
    }
  } else {
    let pixIdx = 0;
    while (pixIdx < totalPixels && offset < tga.length) {
      const header = tga[offset++];
      const count = (header & 0x7f) + 1;
      if ((header & 0x80) !== 0) {
        if (offset + bytesPerPixel > tga.length) break;
        const b = tga[offset];
        const g = tga[offset + 1];
        const r = tga[offset + 2];
        const a = bytesPerPixel === 4 ? tga[offset + 3] : 255;
        offset += bytesPerPixel;
        for (let k = 0; k < count && pixIdx < totalPixels; k++) {
          writePixel(pixIdx++, b, g, r, a);
        }
      } else {
        for (let k = 0; k < count && pixIdx < totalPixels && offset + bytesPerPixel <= tga.length; k++) {
          const b = tga[offset];
          const g = tga[offset + 1];
          const r = tga[offset + 2];
          const a = bytesPerPixel === 4 ? tga[offset + 3] : 255;
          offset += bytesPerPixel;
          writePixel(pixIdx++, b, g, r, a);
        }
      }
    }
  }

  return { data: pixels, width, height };
}

export async function rasterizeToJpeg(inputBuffer: Buffer, extHint?: string): Promise<RasterizeResult> {
  let pipeline: sharp.Sharp;
  const cleanExt = (extHint || '').replace(/^\./, '').toLowerCase();
  if (cleanExt === 'tga') {
    const tga = decodeTgaToRgba(inputBuffer);
    pipeline = sharp(tga.data, {
      raw: { width: tga.width, height: tga.height, channels: 4 },
    });
  } else if (inputBuffer.length >= 2 && inputBuffer[0] === 0x42 && inputBuffer[1] === 0x4d) {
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
