import fs from 'node:fs';
import zlib from 'node:zlib';
import type { ContentMetadata } from '../../src/types/catalog.js';
import {
  compileBhxXml,
  parseBhxText,
  parsePatText,
  renderBhxHatchToSvg,
  renderPatToSvg,
  type PatDefinition,
  type PatParseResult,
} from '../../src/utils/patEngine.js';

export interface PatFileParseResult {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
  parsed: PatParseResult;
}

export function encodeBhxTitleHex(title: string): string {
  return zlib.deflateSync(Buffer.from(title || 'UCLAssets Hatch Set', 'utf8')).toString('hex');
}

export function decodeBhxTitleHex(hex: string): string {
  try {
    const clean = hex.trim();
    if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return clean;
    return zlib.inflateSync(Buffer.from(clean, 'hex')).toString('utf8');
  } catch {
    return hex;
  }
}

export function parsePatFile(filePath: string): PatFileParseResult {
  const text = fs.readFileSync(filePath, 'utf8');
  const parsed = parsePatText(text);
  const first = parsed.patterns[0];

  const metadata: ContentMetadata = {
    patPatternName: first?.name,
    patDescription: first?.description || undefined,
    patType: first?.type ?? parsed.fileType,
    patUnits: first?.units ?? parsed.fileUnits,
    patPatternCount: parsed.patterns.length,
    patLineCount: parsed.patterns.reduce((sum, p) => sum + p.families.length, 0),
    patLintWarnings: parsed.warnings.map((w) => w.message),
  };

  let previewImageBuffer: Buffer | null = null;
  if (first && first.families.length > 0) {
    const svg = renderPatToSvg(first, { sizePx: 800 });
    previewImageBuffer = Buffer.from(svg, 'utf8');
  }

  return { metadata, previewImageBuffer, parsed };
}

export function parseBhxFile(filePath: string): {
  metadata: ContentMetadata;
  previewImageBuffer: Buffer | null;
} {
  const xml = fs.readFileSync(filePath, 'utf8');
  const { titleHex, hatches } = parseBhxText(xml);
  const decodedTitle = titleHex ? decodeBhxTitleHex(titleHex) : undefined;
  const first = hatches[0];

  const metadata: ContentMetadata = {
    patPatternName: first?.name,
    patDescription: decodedTitle || first?.description || undefined,
    patType: 'DRAFTING',
    patUnits: 'INCH',
    patPatternCount: hatches.length,
    patLineCount: hatches.reduce((sum, h) => sum + h.elements.length, 0),
  };

  let previewImageBuffer: Buffer | null = null;
  if (first && first.elements.length > 0) {
    const svg = renderBhxHatchToSvg(first, 800);
    previewImageBuffer = Buffer.from(svg, 'utf8');
  }

  return { metadata, previewImageBuffer };
}

export function exportDefsToBhx(
  defs: PatDefinition[],
  options: { title: string; scaleFactor?: number; units?: 'INCH' | 'MM'; lineWidth?: number }
): { content: string; warnings: string[]; hatchCount: number } {
  const titleHex = encodeBhxTitleHex(options.title);
  return compileBhxXml(defs, {
    titleHex,
    scaleFactor: options.scaleFactor,
    units: options.units,
    lineWidth: options.lineWidth,
  });
}
