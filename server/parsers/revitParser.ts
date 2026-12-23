import fs from 'node:fs';
import path from 'node:path';
import type { ContentMetadata } from '../../src/types/catalog.js';
import { CfbfDocument } from './cfbfReader.js';
import { extractZipEntries } from './zipMiniReader.js';

export interface RevitParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
  extraMaterials?: string[];
}

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

function extractKeyLines(text: string): Record<string, string> {
  const map: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const clean = raw.replace(/[^\x20-\x7E]/g, '').trim();
    const colon = clean.indexOf(':');
    if (colon <= 0) continue;
    const key = clean.slice(0, colon).trim();
    const val = clean.slice(colon + 1).trim();
    if (key && val) {
      map[key] = val;
    }
  }
  return map;
}

function parseBasicFileInfo(buf: Buffer): Record<string, string> {
  // BasicFileInfo has a binary length prefix which can shift UTF-16LE alignment by 1 byte
  const candidates = [
    buf.toString('utf16le'),
    buf.length > 1 ? buf.subarray(1).toString('utf16le') : '',
  ];
  for (const text of candidates) {
    if (text.includes('Format:') || text.includes('Build:') || text.includes('Worksharing:')) {
      return extractKeyLines(text);
    }
  }
  return {};
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractXmlTagText(xml: string, tagRegex: RegExp): string | undefined {
  const m = xml.match(tagRegex);
  if (!m || !m[1]) return undefined;
  const cleaned = decodeXmlEntities(m[1].replace(/<[^>]+>/g, '').trim());
  return cleaned || undefined;
}

function extractPartAtomParam(xml: string, elementName: string): string | undefined {
  const re = new RegExp(`<${elementName}(?:\\s[^>]*)?>([^<]+)<\\/${elementName}>`, 'i');
  return extractXmlTagText(xml, re);
}

export function parseProjectXml(xml: string): {
  metadata: Partial<ContentMetadata>;
  materials: string[];
} {
  const out: Partial<ContentMetadata> = {};
  const productVersion = extractXmlTagText(xml, /<A:product-version>([^<]+)<\/A:product-version>/i);
  if (productVersion) {
    const yr = productVersion.match(/\b(20\d{2})\b/);
    out.revitVersion = yr ? yr[1] : productVersion;
  }

  if (/rel="design-2d"/i.test(xml)) out.revitDesignDimension = '2d';
  else if (/rel="design-3d"/i.test(xml)) out.revitDesignDimension = '3d';

  out.revitFamily = extractPartAtomParam(xml, 'Family');
  out.revitType = extractPartAtomParam(xml, 'Type');
  out.revitCategory =
    extractPartAtomParam(xml, 'Category') ??
    extractXmlTagText(xml, /<category>\s*<term>([^<]+)<\/term>/i);
  out.revitClassification = extractPartAtomParam(xml, 'VIEWS___Classification');
  out.revitSheetNumber = extractPartAtomParam(xml, 'Sheet_Number');
  out.revitSheetName = extractPartAtomParam(xml, 'Sheet_Name');
  out.revitDetailNumber =
    extractPartAtomParam(xml, 'Detail_Number') ?? extractPartAtomParam(xml, 'Referencing_Detail');

  // Expanded Identity Data params for Revit Families (.rfa)
  out.revitManufacturer = extractPartAtomParam(xml, 'Manufacturer');
  out.revitModel = extractPartAtomParam(xml, 'Model');
  out.revitDescription = extractPartAtomParam(xml, 'Description');
  out.revitAssemblyCode = extractPartAtomParam(xml, 'Assembly_Code');
  out.revitKeynote = extractPartAtomParam(xml, 'Keynote');
  out.revitUrl = extractPartAtomParam(xml, 'URL');
  out.revitOmniClass =
    extractPartAtomParam(xml, 'OmniClass_Title') ?? extractPartAtomParam(xml, 'OmniClass_Number');
  const assemblyDesc = extractPartAtomParam(xml, 'Assembly_Description');
  const typeComments = extractPartAtomParam(xml, 'Type_Comments');
  const fireRating = extractPartAtomParam(xml, 'Fire_Rating');
  const hostParam =
    extractPartAtomParam(xml, 'Host') ?? extractPartAtomParam(xml, 'Placement');
  if (hostParam) out.revitHostType = hostParam;

  // All family type names from <A:part><A:title>...</A:title>
  const typeNames: string[] = [];
  const seenTypes = new Set<string>();
  const partRe = /<A:part\b[^>]*>[\s\S]*?<A:title>([^<]+)<\/A:title>/gi;
  let pm: RegExpExecArray | null;
  while ((pm = partRe.exec(xml)) !== null) {
    const tn = decodeXmlEntities(pm[1].trim());
    if (tn && !seenTypes.has(tn.toLowerCase())) {
      seenTypes.add(tn.toLowerCase());
      typeNames.push(tn);
    }
  }
  if (typeNames.length > 0) out.revitTypes = typeNames;

  // Collect all *Material* and *Finish* parameter values
  const materials: string[] = [];
  const seenMats = new Set<string>();
  const matRe = /<([A-Za-z0-9_:-]*(?:Material|Finish)[A-Za-z0-9_:-]*)(?:\s[^>]*)?>([^<]+)<\/\1>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = matRe.exec(xml)) !== null) {
    const val = decodeXmlEntities(mm[2].trim());
    if (val && !seenMats.has(val.toLowerCase())) {
      seenMats.add(val.toLowerCase());
      materials.push(val);
    }
  }

  const textParts = [
    out.revitFamily,
    out.revitCategory,
    out.revitManufacturer,
    out.revitModel,
    out.revitDescription,
    out.revitAssemblyCode,
    assemblyDesc,
    out.revitKeynote,
    typeComments,
    out.revitUrl,
    out.revitOmniClass,
    fireRating,
    ...typeNames,
    ...materials,
  ].filter((x): x is string => Boolean(x));

  if (textParts.length > 0) {
    out.extractedText = textParts.join('\n').slice(0, 16384);
    out.extractedTextSource = 'part_atom';
  }

  return { metadata: out, materials };
}

export function extractPngFromRevitPreviewStream(streamBuf: Buffer): Buffer | null {
  const start = streamBuf.indexOf(PNG_HEADER);
  if (start === -1) return null;
  const endMarker = streamBuf.indexOf(PNG_IEND, start + 8);
  if (endMarker === -1) return null;
  return streamBuf.subarray(start, endMarker + PNG_IEND.length);
}

export function parseTypeCatalogTxt(rfaFilePath: string): {
  revitTypes: string[];
  extractedText: string;
  materials: string[];
  manufacturer?: string;
  model?: string;
  description?: string;
  mtimeMs?: number;
} | null {
  const dir = path.dirname(rfaFilePath);
  const stem = path.basename(rfaFilePath, path.extname(rfaFilePath));
  const txtPath = path.join(dir, `${stem}.txt`);
  if (!fs.existsSync(txtPath)) return null;

  let text: string;
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(txtPath).mtimeMs;
    const rawBuf = fs.readFileSync(txtPath);
    // Revit Type Catalogs are often UTF-16LE or UTF-8
    if (rawBuf.length >= 2 && rawBuf[0] === 0xff && rawBuf[1] === 0xfe) {
      text = rawBuf.subarray(2).toString('utf16le');
    } else if (rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
      text = rawBuf.subarray(3).toString('utf8');
    } else {
      text = rawBuf.toString('utf8');
    }
  } catch {
    return null;
  }

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2 || !lines[0].includes('##')) return null;

  const splitCsvLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitCsvLine(lines[0]).map((h) => h.split('##')[0].trim().toLowerCase());
  const revitTypes: string[] = [];
  const materials: string[] = [];
  const textBits: string[] = [];
  let manufacturer: string | undefined;
  let model: string | undefined;
  let description: string | undefined;

  const matCols: number[] = [];
  let mfrCol = -1;
  let modelCol = -1;
  let descCol = -1;
  headers.forEach((h, idx) => {
    if (idx === 0) return;
    if (h.includes('material') || h.includes('finish')) matCols.push(idx);
    if (mfrCol === -1 && h.includes('manufacturer')) mfrCol = idx;
    if (modelCol === -1 && h === 'model') modelCol = idx;
    if (descCol === -1 && h.includes('description')) descCol = idx;
  });

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const tName = cols[0];
    if (tName) {
      revitTypes.push(tName);
      textBits.push(tName);
    }
    if (mfrCol >= 0 && cols[mfrCol] && !manufacturer) manufacturer = cols[mfrCol];
    if (modelCol >= 0 && cols[modelCol] && !model) model = cols[modelCol];
    if (descCol >= 0 && cols[descCol] && !description) description = cols[descCol];
    if (mfrCol >= 0 && cols[mfrCol]) textBits.push(cols[mfrCol]);
    if (modelCol >= 0 && cols[modelCol]) textBits.push(cols[modelCol]);
    if (descCol >= 0 && cols[descCol]) textBits.push(cols[descCol]);
    for (const mc of matCols) {
      if (cols[mc]) {
        materials.push(cols[mc]);
        textBits.push(cols[mc]);
      }
    }
  }

  return {
    revitTypes: Array.from(new Set(revitTypes)),
    extractedText: Array.from(new Set(textBits)).join('\n').slice(0, 16384),
    materials: Array.from(new Set(materials)),
    manufacturer,
    model,
    description,
    mtimeMs,
  };
}

const METADATA_DB_FILENAME = 'uclassets-metadata.json';
const IGNORED_SIDE_MATERIALS = new Set([
  'default',
  'by category',
  'generic',
  'material',
  'none',
  'varies',
  'tbd',
  'analytical panels',
  'analytical spaces',
  'analytical surfaces',
  'poche',
  'air',
]);

function isIgnoredSidecarMaterial(name: string): boolean {
  const low = name.trim().toLowerCase();
  if (!low || IGNORED_SIDE_MATERIALS.has(low)) return true;
  return low.startsWith('default ') || low.startsWith('phase -') || low.startsWith('<');
}

const metadataDbCache = new Map<
  string,
  { mtimeMs: number; entries: Record<string, Record<string, unknown>>; byBaseName: Map<string, Record<string, unknown>> }
>();

function loadConsolidatedMetadataDb(dbPath: string): {
  mtimeMs: number;
  entries: Record<string, Record<string, unknown>>;
  byBaseName: Map<string, Record<string, unknown>>;
} | null {
  try {
    const mtimeMs = fs.statSync(dbPath).mtimeMs;
    const cached = metadataDbCache.get(dbPath);
    if (cached && cached.mtimeMs === mtimeMs) return cached;

    const raw = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as Record<string, unknown>;
    const rawEntries = raw && typeof raw.entries === 'object' && raw.entries !== null
      ? (raw.entries as Record<string, unknown>)
      : {};
    const entries: Record<string, Record<string, unknown>> = {};
    const byBaseName = new Map<string, Record<string, unknown>>();
    for (const [k, v] of Object.entries(rawEntries)) {
      if (!v || typeof v !== 'object') continue;
      const normKey = k.replace(/\\/g, '/').toLowerCase();
      const obj = v as Record<string, unknown>;
      entries[normKey] = obj;
      const base = normKey.split('/').pop();
      if (base && !byBaseName.has(base)) byBaseName.set(base, obj);
    }
    const entry = { mtimeMs, entries, byBaseName };
    metadataDbCache.set(dbPath, entry);
    return entry;
  } catch {
    return null;
  }
}

function findConsolidatedMetadataMatch(filePath: string): {
  entry: Record<string, unknown>;
  mtimeMs: number;
} | null {
  const startDir = path.dirname(path.resolve(filePath));
  const candidateDirs: string[] = [
    startDir,
    path.join(startDir, 'Thumbnails'),
    path.join(startDir, '.thumbs'),
  ];
  let cur = startDir;
  for (let i = 0; i < 8; i++) {
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    candidateDirs.push(parent);
    cur = parent;
  }

  const baseNameLow = path.basename(filePath).toLowerCase();
  const resolvedFile = path.resolve(filePath);

  for (const dir of candidateDirs) {
    const dbPath = path.join(dir, METADATA_DB_FILENAME);
    if (!fs.existsSync(dbPath)) continue;
    const db = loadConsolidatedMetadataDb(dbPath);
    if (!db) continue;

    // For Thumbnails/.thumbs, compute relative path from startDir
    const relRoot =
      path.basename(dir).toLowerCase() === 'thumbnails' || path.basename(dir).toLowerCase() === '.thumbs'
        ? path.dirname(dir)
        : dir;
    const relKey = path.relative(relRoot, resolvedFile).replace(/\\/g, '/').toLowerCase();
    const direct = db.entries[relKey];
    if (direct) return { entry: direct, mtimeMs: db.mtimeMs };

    const byBase = db.byBaseName.get(baseNameLow);
    if (byBase) return { entry: byBase, mtimeMs: db.mtimeMs };
  }
  return null;
}

function convertSidecarEntry(
  raw: Record<string, unknown>,
  mtimeMs: number
): {
  extractedText: string;
  materials: string[];
  revitCategory?: string;
  revitHostType?: string;
  revitTypes?: string[];
  mtimeMs?: number;
} {
  const toStrArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [];

  const textNotes = toStrArr(raw.textNotes);
  const tagTexts = toStrArr(raw.tagTexts);
  const filledRegions = toStrArr(raw.filledRegions);
  const detailItems = toStrArr(raw.detailItems);
  const materials = toStrArr(raw.materials).filter((m) => !isIgnoredSidecarMaterial(m));
  const nestedFamilies = toStrArr(raw.nestedFamilies);
  const subcategories = toStrArr(raw.subcategories);
  const revitTypes = toStrArr(raw.types);
  const viewName = typeof raw.viewName === 'string' ? raw.viewName.trim() : '';
  const titleOnSheet = typeof raw.titleOnSheet === 'string' ? raw.titleOnSheet.trim() : '';
  const revitCategory = typeof raw.category === 'string' ? raw.category.trim() || undefined : undefined;
  const revitHostType = typeof raw.hostType === 'string' ? raw.hostType.trim() || undefined : undefined;

  const parts = [
    viewName,
    titleOnSheet,
    ...textNotes,
    ...tagTexts,
    ...filledRegions,
    ...detailItems,
    ...materials,
    ...nestedFamilies,
    ...subcategories,
    ...revitTypes,
  ].filter(Boolean);

  return {
    extractedText: parts.join('\n').slice(0, 16384),
    materials,
    revitCategory,
    revitHostType,
    revitTypes: revitTypes.length > 0 ? revitTypes : undefined,
    mtimeMs,
  };
}

export function findDynamoSidecarPath(filePath: string): string | null {
  const dir = path.dirname(filePath);
  const stem = path.basename(filePath, path.extname(filePath));
  const candidateDirs = [dir, path.join(dir, 'Thumbnails'), path.join(dir, '.thumbs')];
  for (const d of candidateDirs) {
    const direct = path.join(d, `${stem}.uclassets.json`);
    if (fs.existsSync(direct)) return direct;
  }
  return null;
}

export function parseDynamoSidecarJson(filePath: string): {
  extractedText: string;
  materials: string[];
  revitCategory?: string;
  revitHostType?: string;
  revitTypes?: string[];
  mtimeMs?: number;
} | null {
  // 1. Prefer consolidated uclassets-metadata.json at library root / ancestor
  const consolidated = findConsolidatedMetadataMatch(filePath);
  if (consolidated) {
    return convertSidecarEntry(consolidated.entry, consolidated.mtimeMs);
  }

  // 2. Fallback to legacy per-file <stem>.uclassets.json sidecar
  const sidecarPath = findDynamoSidecarPath(filePath);
  if (!sidecarPath) return null;

  try {
    const mtimeMs = fs.statSync(sidecarPath).mtimeMs;
    const raw = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as Record<string, unknown>;
    return convertSidecarEntry(raw, mtimeMs);
  } catch {
    return null;
  }
}

export function parseRevitFile(filePath: string): RevitParseResult {
  const cfbf = CfbfDocument.fromFile(filePath);
  try {
    return parseRevitFromCfbf(cfbf);
  } finally {
    cfbf.close();
  }
}

export function parseRevitBuffer(buf: Buffer): RevitParseResult {
  const cfbf = CfbfDocument.fromBuffer(buf);
  try {
    return parseRevitFromCfbf(cfbf);
  } finally {
    cfbf.close();
  }
}

function parseRevitFromCfbf(cfbf: CfbfDocument): RevitParseResult {
  const metadata: ContentMetadata = {};
  let extraMaterials: string[] = [];

  const basicBuf = cfbf.readStreamByName('BasicFileInfo');
  if (basicBuf) {
    const info = parseBasicFileInfo(basicBuf);
    if (info['Format']) {
      const m = info['Format'].match(/\b(20\d{2})\b/);
      metadata.revitVersion = m ? m[1] : info['Format'];
    }
    if (info['Build']) {
      metadata.revitBuild = info['Build'];
      if (!metadata.revitVersion) {
        const yr = info['Build'].match(/^(20\d{2})/);
        if (yr) metadata.revitVersion = yr[1];
      }
    }
    if (info['Worksharing']) {
      metadata.worksharing = info['Worksharing'];
    }
  }

  // ProjectInformation or PartAtom (RFA files sometimes store XML in PartAtom or ProjectInformation)
  for (const streamName of ['ProjectInformation', 'PartAtom']) {
    const stream = cfbf.readStreamByName(streamName);
    if (!stream || stream.length === 0) continue;

    let xmlText: string | null = null;
    if (stream[0] === 0x50 && stream[1] === 0x4b) {
      const entries = extractZipEntries(stream);
      const xmlEntry = entries.find((e) => /\.xml$/i.test(e.name)) ?? entries[0];
      if (xmlEntry) {
        xmlText = xmlEntry.data.toString('utf8');
      }
    } else {
      const utf8 = stream.toString('utf8');
      if (utf8.includes('<entry') || utf8.includes('<?xml')) {
        xmlText = utf8;
      }
    }

    if (xmlText) {
      const parsed = parseProjectXml(xmlText);
      Object.assign(metadata, {
        ...parsed.metadata,
        revitVersion: metadata.revitVersion || parsed.metadata.revitVersion,
      });
      extraMaterials = parsed.materials;
      break;
    }
  }

  let previewImageBuffer: Buffer | null = null;
  const previewStream = cfbf.readStreamByName('RevitPreview4.0');
  if (previewStream) {
    previewImageBuffer = extractPngFromRevitPreviewStream(previewStream);
  }

  return { metadata, previewImageBuffer, extraMaterials };
}
