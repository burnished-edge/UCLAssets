import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compilePatBundle,
  formatPatDefinition,
  parseBhxText,
  parsePatText,
  renderPatToSvg,
  scalePatDefinition,
} from '../src/utils/patEngine.js';
import {
  decodeBhxTitleHex,
  encodeBhxTitleHex,
  exportDefsToBhx,
  parseBhxFile,
} from '../server/parsers/patParser.js';
import { rasterizeToJpeg } from '../server/services/thumbnailService.js';

const SAMPLE_PAT = [
  ';%VERSION=3.0',
  ';%UNITS=INCH',
  '*ANSI31, ANSI Iron, Brick, Stone masonry',
  ';%TYPE=DRAFTING',
  '45, 0, 0, 0, 0.125',
  '',
  '*CMU_8x16, 8x16 Concrete Masonry Unit',
  ';%TYPE=MODEL',
  '0, 0, 0, 0, 8',
  '90, 0, 0, 8, 8, 8, -8',
  '',
].join('\r\n');

describe('PAT Hatch Engine & Bluebeam BHX Exporter', () => {
  it('parses Revit directives, multiple patterns, and line families accurately', () => {
    const res = parsePatText(SAMPLE_PAT);
    expect(res.fileVersion).toBe('3.0');
    expect(res.fileUnits).toBe('INCH');
    expect(res.patterns).toHaveLength(2);
    expect(res.patterns[0].name).toBe('ANSI31');
    expect(res.patterns[0].type).toBe('DRAFTING');
    expect(res.patterns[1].name).toBe('CMU_8x16');
    expect(res.patterns[1].type).toBe('MODEL');
    expect(res.patterns[1].families).toHaveLength(2);
    expect(res.warnings).toHaveLength(0);
  });

  it('detects syntax & compatibility lint warnings and auto-fixes them', () => {
    const badPat = [
      '*This Pattern Name Is Way Too Long And Has Spaces Over 31 Chars, Bad Pattern',
      '45, 0, 0, 0, 0.001, 0, -0.1, 0.2, -0.1, 0.2, -0.1, 0.2',
    ].join('\n'); // also missing trailing blank line

    const parsed = parsePatText(badPat);
    const codes = parsed.warnings.map((w) => w.code);
    expect(codes).toContain('NAME_TOO_LONG');
    expect(codes).toContain('INVALID_NAME_CHARS');
    expect(codes).toContain('TOO_MANY_DASHES');
    expect(codes).toContain('OVERLY_DENSE');
    expect(codes).toContain('ZERO_LENGTH_DOT');
    expect(codes).toContain('MISSING_TRAILING_BLANK');

    const fixed = formatPatDefinition(parsed.patterns[0], { includeRevitHeader: true, autoFix: true });
    const reparsed = parsePatText(fixed);
    expect(reparsed.patterns[0].name.length).toBeLessThanOrEqual(31);
    expect(reparsed.patterns[0].families[0].dashes.length).toBeLessThanOrEqual(6);
    expect(reparsed.hasTrailingBlankLine).toBe(true);
  });

  it('scales coordinates and dashes while preserving angle unchanged', () => {
    const parsed = parsePatText(SAMPLE_PAT);
    const cmu = parsed.patterns[1];
    const scaled = scalePatDefinition(cmu, 1 / 48);
    expect(scaled.families[1].angle).toBe(90);
    expect(scaled.families[1].deltaX).toBeCloseTo(8 / 48, 6);
    expect(scaled.families[1].deltaY).toBeCloseTo(8 / 48, 6);
    expect(scaled.families[1].dashes[0]).toBeCloseTo(8 / 48, 6);
    expect(scaled.families[1].dashes[1]).toBeCloseTo(-8 / 48, 6);
  });

  it('renders PAT tile to SVG and rasterizes cleanly to 800x800 JPEG', async () => {
    const parsed = parsePatText(SAMPLE_PAT);
    const svg = renderPatToSvg(parsed.patterns[1], { sizePx: 800 });
    expect(svg).toContain('<svg');
    expect(svg).toContain('<line');
    const rast = await rasterizeToJpeg(Buffer.from(svg, 'utf8'));
    expect(rast.jpegBuffer[0]).toBe(0xff);
    expect(rast.jpegBuffer[1]).toBe(0xd8);
    expect(rast.width).toBe(800);
    expect(rast.height).toBe(800);
  });

  it('compiles Revit bundles with unit conversion and detects name collisions', () => {
    const parsed = parsePatText(SAMPLE_PAT);
    const dup = [parsed.patterns[0], { ...parsed.patterns[0], type: 'MODEL' as const }];
    const bundle = compilePatBundle(dup, {
      target: 'revit-drafting',
      units: 'MM',
      scaleFactor: 1,
    });
    expect(bundle.patternCount).toBe(2);
    expect(bundle.content).toContain(';%UNITS=MM');
    expect(bundle.content).toContain(';%TYPE=DRAFTING');
    expect(bundle.warnings.some((w) => w.includes('Name collision'))).toBe(true);
    // 0.125 inch * 25.4 = 3.175 mm
    expect(bundle.content).toContain('3.175');
  });

  it('exports native Bluebeam .bhx XML with zlib-hex Title and valid Hatch elements', () => {
    const parsed = parsePatText(SAMPLE_PAT);
    const bhx = exportDefsToBhx(parsed.patterns, {
      title: 'UCLAssets Standard Hatches',
      scaleFactor: 1,
      units: 'INCH',
    });
    expect(bhx.hatchCount).toBe(2);
    expect(bhx.content).toContain('<BluebeamRevuHatchSet Version="1">');
    expect(bhx.content).toContain('<Size>HalfInch</Size>');
    expect(bhx.content).toContain('<Element Type="Line"');

    const roundtrip = parseBhxText(bhx.content);
    expect(decodeBhxTitleHex(roundtrip.titleHex)).toBe('UCLAssets Standard Hatches');
    expect(roundtrip.hatches).toHaveLength(2);
    expect(roundtrip.hatches[0].name).toBe('ANSI31');
    expect(roundtrip.hatches[0].elements.length).toBeGreaterThan(0);

    // Also verify title hex roundtrip helper directly
    expect(decodeBhxTitleHex(encodeBhxTitleHex('Test Set'))).toBe('Test Set');
  });

  it('parses the user-supplied Bluebeam .bhx sample if present', async () => {
    const samplePath = '/home/antigravity/upload/f6ac7996-3db8-4e7e-9296-f28e61464151/UChapter2_Hatch_Patterns.bhx';
    if (!fs.existsSync(samplePath)) return;
    const res = parseBhxFile(samplePath);
    expect(res.metadata.patPatternCount).toBe(94);
    expect(res.metadata.patPatternName).toBe('ANGLE');
    expect(res.metadata.patDescription).toContain('UChapter2.com Hatch Patterns');
    expect(res.previewImageBuffer).not.toBeNull();
    const rast = await rasterizeToJpeg(res.previewImageBuffer!);
    expect(rast.jpegBuffer[0]).toBe(0xff);
    expect(rast.jpegBuffer[1]).toBe(0xd8);
  });
});
