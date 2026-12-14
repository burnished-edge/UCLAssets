import zlib from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * Minimal zero-dependency ZIP reader supporting Store (method 0) and Deflate (method 8).
 * Reads via the End-of-Central-Directory record so Data Descriptor entries work accurately.
 */
export function extractZipEntries(zipBuffer: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  // Find EOCD signature PK\x05\x06 from end
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (
      zipBuffer[i] === 0x50 &&
      zipBuffer[i + 1] === 0x4b &&
      zipBuffer[i + 2] === 0x05 &&
      zipBuffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    // Fallback: scan local file headers PK\x03\x04
    return extractFromLocalHeaders(zipBuffer);
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  let ptr = cdOffset;
  for (let n = 0; n < totalEntries && ptr + 46 <= zipBuffer.length; n++) {
    if (
      zipBuffer[ptr] !== 0x50 ||
      zipBuffer[ptr + 1] !== 0x4b ||
      zipBuffer[ptr + 2] !== 0x01 ||
      zipBuffer[ptr + 3] !== 0x02
    ) {
      break;
    }

    const method = zipBuffer.readUInt16LE(ptr + 10);
    const compressedSize = zipBuffer.readUInt32LE(ptr + 20);
    const nameLen = zipBuffer.readUInt16LE(ptr + 28);
    const extraLen = zipBuffer.readUInt16LE(ptr + 30);
    const commentLen = zipBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(ptr + 42);
    const name = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > zipBuffer.length) continue;
    if (
      zipBuffer[localHeaderOffset] !== 0x50 ||
      zipBuffer[localHeaderOffset + 1] !== 0x4b ||
      zipBuffer[localHeaderOffset + 2] !== 0x03 ||
      zipBuffer[localHeaderOffset + 3] !== 0x04
    ) {
      continue;
    }

    const lhNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressed = zipBuffer.subarray(dataStart, Math.min(zipBuffer.length, dataStart + compressedSize));

    try {
      if (method === 0) {
        entries.push({ name, data: compressed });
      } else if (method === 8) {
        entries.push({ name, data: zlib.inflateRawSync(compressed) });
      }
    } catch {
      // skip unreadable entry
    }
  }

  return entries;
}

function extractFromLocalHeaders(zipBuffer: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let ptr = 0;
  while (ptr + 30 <= zipBuffer.length) {
    if (
      zipBuffer[ptr] !== 0x50 ||
      zipBuffer[ptr + 1] !== 0x4b ||
      zipBuffer[ptr + 2] !== 0x03 ||
      zipBuffer[ptr + 3] !== 0x04
    ) {
      break;
    }
    const method = zipBuffer.readUInt16LE(ptr + 8);
    const compressedSize = zipBuffer.readUInt32LE(ptr + 18);
    const nameLen = zipBuffer.readUInt16LE(ptr + 26);
    const extraLen = zipBuffer.readUInt16LE(ptr + 28);
    const name = zipBuffer.subarray(ptr + 30, ptr + 30 + nameLen).toString('utf8');
    const dataStart = ptr + 30 + nameLen + extraLen;
    if (compressedSize === 0) break;
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize);
    try {
      if (method === 0) entries.push({ name, data: compressed });
      else if (method === 8) entries.push({ name, data: zlib.inflateRawSync(compressed) });
    } catch {
      // ignore
    }
    ptr = dataStart + compressedSize;
  }
  return entries;
}
