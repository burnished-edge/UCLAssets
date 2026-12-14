import fs from 'node:fs';
import { extractZipEntries } from './zipMiniReader.js';

export function extractOfficeThumbnail(filePath: string): Buffer | null {
  try {
    const buf = fs.readFileSync(filePath);
    return extractOfficeThumbnailFromBuffer(buf);
  } catch {
    return null;
  }
}

export function extractOfficeThumbnailFromBuffer(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) return null;
  const entries = extractZipEntries(buf);
  const thumb = entries.find((e) =>
    /^docProps\/thumbnail\.(jpe?g|png|gif|bmp)$/i.test(e.name)
  );
  return thumb ? thumb.data : null;
}
