import fs from 'node:fs';
import type { ContentMetadata } from '../../src/types/catalog.js';

export interface SkpParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
}

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

export function parseSkpBuffer(buf: Buffer): SkpParseResult {
  const metadata: ContentMetadata = {};
  const headText = buf.subarray(0, Math.min(512, buf.length)).toString('utf16le');
  const verMatch = headText.match(/\{(\d+(?:\.\d+)+)\}/);
  if (verMatch) {
    const major = Number(verMatch[1].split('.')[0]);
    const label = major >= 13 && major < 100 ? `SketchUp ${2000 + major}` : `SketchUp ${major}`;
    metadata.skpVersion = label;
  } else if (headText.includes('SketchUp')) {
    metadata.skpVersion = 'SketchUp';
  }

  // SketchUp embeds PNG thumbnail near header/document start
  const searchLimit = Math.min(buf.length, 4 * 1024 * 1024);
  const start = buf.subarray(0, searchLimit).indexOf(PNG_HEADER);
  if (start !== -1) {
    const end = buf.subarray(0, searchLimit).indexOf(PNG_IEND, start + 8);
    if (end !== -1) {
      return {
        metadata,
        previewImageBuffer: buf.subarray(start, end + PNG_IEND.length),
      };
    }
  }

  return { metadata, previewImageBuffer: null };
}

export function parseSkpFile(filePath: string): SkpParseResult {
  const st = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const len = Math.min(st.size, 4 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return parseSkpBuffer(buf);
  } finally {
    fs.closeSync(fd);
  }
}
