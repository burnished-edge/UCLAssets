import fs from 'node:fs';

const CFBF_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const MAX_REGULAR_SECTOR = 0xfffffffa;

export interface CfbfDirEntry {
  name: string;
  objType: number;
  startSector: number;
  size: number;
}

interface ByteReader {
  length: number;
  readAt(offset: number, length: number): Buffer;
  close(): void;
}

function createBufferReader(buf: Buffer): ByteReader {
  return {
    length: buf.length,
    readAt(offset: number, length: number) {
      if (offset >= buf.length) return Buffer.alloc(0);
      const end = Math.min(buf.length, offset + length);
      return buf.subarray(offset, end);
    },
    close() {
      // noop
    },
  };
}

function createFileReader(filePath: string): ByteReader {
  const st = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  return {
    length: st.size,
    readAt(offset: number, length: number) {
      if (offset >= st.size || length <= 0) return Buffer.alloc(0);
      const toRead = Math.min(length, st.size - offset);
      const out = Buffer.allocUnsafe(toRead);
      const bytesRead = fs.readSync(fd, out, 0, toRead, offset);
      return bytesRead === toRead ? out : out.subarray(0, bytesRead);
    },
    close() {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    },
  };
}

export class CfbfDocument {
  private readonly reader: ByteReader;
  private readonly sectorSize: number;
  private readonly miniCutoff: number;
  private readonly fat: number[] = [];
  private readonly entries: CfbfDirEntry[] = [];
  private miniFat: number[] | null = null;
  private miniStream: Buffer | null = null;
  private rootEntry: CfbfDirEntry | null = null;

  private constructor(reader: ByteReader) {
    this.reader = reader;
    const header = reader.readAt(0, 512);
    if (header.length < 512 || !header.subarray(0, 8).equals(CFBF_MAGIC)) {
      throw new Error('Not a valid OLE Compound File Binary Format file.');
    }

    const sectorShift = header.readUInt16LE(30);
    this.sectorSize = 1 << sectorShift;
    if (this.sectorSize !== 512 && this.sectorSize !== 4096) {
      throw new Error(`Unsupported CFBF sector size: ${this.sectorSize}`);
    }

    const numFatSectors = header.readUInt32LE(44);
    const firstDirSector = header.readUInt32LE(48);
    this.miniCutoff = header.readUInt32LE(56);
    const firstMiniFatSector = header.readUInt32LE(60);
    const numMiniFatSectors = header.readUInt32LE(64);
    const firstDifatSector = header.readUInt32LE(68);
    const numDifatSectors = header.readUInt32LE(72);

    // 1. Collect FAT sector indices from inline DIFAT (109 entries) + extra DIFAT chain
    const fatSectorIds: number[] = [];
    for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
      const sec = header.readUInt32LE(76 + i * 4);
      if (sec < MAX_REGULAR_SECTOR) fatSectorIds.push(sec);
    }

    let difatSec = firstDifatSector;
    let difatCount = 0;
    const difatSeen = new Set<number>();
    const entriesPerDifat = this.sectorSize / 4 - 1;
    while (
      difatSec < MAX_REGULAR_SECTOR &&
      difatCount < numDifatSectors &&
      fatSectorIds.length < numFatSectors &&
      !difatSeen.has(difatSec)
    ) {
      difatSeen.add(difatSec);
      const buf = this.readSector(difatSec);
      if (buf.length < this.sectorSize) break;
      for (let i = 0; i < entriesPerDifat && fatSectorIds.length < numFatSectors; i++) {
        const s = buf.readUInt32LE(i * 4);
        if (s < MAX_REGULAR_SECTOR) fatSectorIds.push(s);
      }
      difatSec = buf.readUInt32LE(entriesPerDifat * 4);
      difatCount++;
    }

    // 2. Build FAT table
    const intsPerSector = this.sectorSize / 4;
    for (const fatSec of fatSectorIds) {
      const buf = this.readSector(fatSec);
      const count = Math.floor(buf.length / 4);
      for (let i = 0; i < count; i++) {
        this.fat.push(buf.readUInt32LE(i * 4));
      }
      if (count < intsPerSector) break;
    }

    // 3. Read Directory entries
    const dirBytes = this.readChain(firstDirSector, 8 * 1024 * 1024);
    for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
      const nameLen = dirBytes.readUInt16LE(off + 64);
      const objType = dirBytes[off + 66];
      if (objType === 0 || nameLen < 2 || nameLen > 64) continue;
      const name = dirBytes.subarray(off, off + nameLen - 2).toString('utf16le');
      const startSector = dirBytes.readUInt32LE(off + 116);
      const size =
        this.sectorSize === 512
          ? dirBytes.readUInt32LE(off + 120)
          : Number(dirBytes.readBigUInt64LE(off + 120));
      const entry: CfbfDirEntry = { name, objType, startSector, size };
      this.entries.push(entry);
      if (objType === 5 && !this.rootEntry) {
        this.rootEntry = entry;
      }
    }

    // Store mini-FAT metadata lazily until a small stream is read
    this.pendingMiniFat = { firstMiniFatSector, numMiniFatSectors };
  }

  private pendingMiniFat: { firstMiniFatSector: number; numMiniFatSectors: number };

  public static fromFile(filePath: string): CfbfDocument {
    const reader = createFileReader(filePath);
    try {
      return new CfbfDocument(reader);
    } catch (err) {
      reader.close();
      throw err;
    }
  }

  public static fromBuffer(buf: Buffer): CfbfDocument {
    return new CfbfDocument(createBufferReader(buf));
  }

  public close(): void {
    this.reader.close();
  }

  public listEntries(): CfbfDirEntry[] {
    return [...this.entries];
  }

  public readStreamByName(streamName: string, maxBytes = 16 * 1024 * 1024): Buffer | null {
    const target = this.entries.find(
      (e) => e.objType === 2 && e.name.toLowerCase() === streamName.toLowerCase()
    );
    if (!target) return null;
    if (target.size === 0) return Buffer.alloc(0);

    const limit = Math.min(target.size, maxBytes);
    if (target.size < this.miniCutoff) {
      this.ensureMiniStream();
      if (!this.miniStream || !this.miniFat) return null;
      const chunks: Buffer[] = [];
      let sec = target.startSector;
      let remaining = limit;
      const seen = new Set<number>();
      while (sec < MAX_REGULAR_SECTOR && remaining > 0 && !seen.has(sec)) {
        seen.add(sec);
        const start = sec * 64;
        if (start >= this.miniStream.length) break;
        const sliceLen = Math.min(64, remaining, this.miniStream.length - start);
        chunks.push(this.miniStream.subarray(start, start + sliceLen));
        remaining -= sliceLen;
        sec = sec < this.miniFat.length ? this.miniFat[sec] : 0xfffffffe;
      }
      return Buffer.concat(chunks);
    }

    return this.readChain(target.startSector, limit).subarray(0, limit);
  }

  private ensureMiniStream(): void {
    if (this.miniStream !== null) return;
    if (!this.rootEntry) {
      this.miniStream = Buffer.alloc(0);
      this.miniFat = [];
      return;
    }
    const { firstMiniFatSector, numMiniFatSectors } = this.pendingMiniFat;
    const miniFatBuf =
      firstMiniFatSector < MAX_REGULAR_SECTOR && numMiniFatSectors > 0
        ? this.readChain(firstMiniFatSector, numMiniFatSectors * this.sectorSize)
        : Buffer.alloc(0);
    const mf: number[] = [];
    for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) {
      mf.push(miniFatBuf.readUInt32LE(i));
    }
    this.miniFat = mf;
    this.miniStream = this.readChain(this.rootEntry.startSector, this.rootEntry.size).subarray(
      0,
      this.rootEntry.size
    );
  }

  private readSector(sectorIndex: number): Buffer {
    const offset = (sectorIndex + 1) * this.sectorSize;
    return this.reader.readAt(offset, this.sectorSize);
  }

  private readChain(startSector: number, maxBytes: number): Buffer {
    const chunks: Buffer[] = [];
    let total = 0;
    let sec = startSector;
    const seen = new Set<number>();
    while (sec < MAX_REGULAR_SECTOR && total < maxBytes && !seen.has(sec)) {
      seen.add(sec);
      const buf = this.readSector(sec);
      if (buf.length === 0) break;
      chunks.push(buf);
      total += buf.length;
      sec = sec < this.fat.length ? this.fat[sec] : 0xfffffffe;
    }
    const combined = Buffer.concat(chunks);
    return combined.length > maxBytes ? combined.subarray(0, maxBytes) : combined;
  }
}
