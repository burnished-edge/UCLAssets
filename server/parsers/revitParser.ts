import type { ContentMetadata } from '../../src/types/catalog.js';
import { CfbfDocument } from './cfbfReader.js';
import { extractZipEntries } from './zipMiniReader.js';

export interface RevitParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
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

function parseProjectXml(xml: string): Partial<ContentMetadata> {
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
  out.revitCategory = extractPartAtomParam(xml, 'Category');
  out.revitClassification = extractPartAtomParam(xml, 'VIEWS___Classification');
  out.revitSheetNumber = extractPartAtomParam(xml, 'Sheet_Number');
  out.revitSheetName = extractPartAtomParam(xml, 'Sheet_Name');
  out.revitDetailNumber =
    extractPartAtomParam(xml, 'Detail_Number') ?? extractPartAtomParam(xml, 'Referencing_Detail');

  return out;
}

export function extractPngFromRevitPreviewStream(streamBuf: Buffer): Buffer | null {
  const start = streamBuf.indexOf(PNG_HEADER);
  if (start === -1) return null;
  const endMarker = streamBuf.indexOf(PNG_IEND, start + 8);
  if (endMarker === -1) return null;
  return streamBuf.subarray(start, endMarker + PNG_IEND.length);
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
        ...parsed,
        revitVersion: metadata.revitVersion || parsed.revitVersion,
      });
      break;
    }
  }

  let previewImageBuffer: Buffer | null = null;
  const previewStream = cfbf.readStreamByName('RevitPreview4.0');
  if (previewStream) {
    previewImageBuffer = extractPngFromRevitPreviewStream(previewStream);
  }

  return { metadata, previewImageBuffer };
}
