import fs from 'node:fs';
import type { ContentMetadata } from '../../src/types/catalog.js';

export interface RhinoParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
}

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

export function parseRhinoBuffer(buf: Buffer): RhinoParseResult {
  const metadata: ContentMetadata = {};
  const header = buf.subarray(0, Math.min(64, buf.length)).toString('ascii');
  if (header.startsWith('3D Geometry File Format')) {
    const verMatch = header.slice(23).match(/\b(\d+)\b/);
    if (verMatch) {
      const rawVer = Number(verMatch[1]);
      const major = rawVer >= 10 ? Math.floor(rawVer / 10) : rawVer;
      metadata.rhinoVersion = `Rhino ${major}`;
    }
  }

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

export function parseRhinoFile(filePath: string): RhinoParseResult {
  const st = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const len = Math.min(st.size, 4 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return parseRhinoBuffer(buf);
  } finally {
    fs.closeSync(fd);
  }
}
