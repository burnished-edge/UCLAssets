export type PatPatternType = 'DRAFTING' | 'MODEL' | 'UNKNOWN';
export type PatUnits = 'INCH' | 'MM' | 'UNKNOWN';

export interface PatLineFamily {
  angle: number;
  xOrigin: number;
  yOrigin: number;
  deltaX: number;
  deltaY: number;
  dashes: number[];
  rawLine?: string;
  lineNumber?: number;
}

export interface PatDefinition {
  name: string;
  description: string;
  type: PatPatternType;
  units: PatUnits;
  version?: string;
  families: PatLineFamily[];
  rawBlock?: string;
}

export interface PatLintWarning {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  patternName?: string;
  lineNumber?: number;
}

export interface PatParseResult {
  patterns: PatDefinition[];
  fileUnits: PatUnits;
  fileType: PatPatternType;
  fileVersion?: string;
  warnings: PatLintWarning[];
  hasTrailingBlankLine: boolean;
}

export interface LineSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BhxHatch {
  name: string;
  description: string;
  scaleX: number;
  scaleY: number;
  size: string;
  lineWidth: number;
  elements: LineSegment2D[];
}

export const PAT_SCALE_PRESETS: Array<{ label: string; factor: number; note: string }> = [
  { label: '1:1 (Drafting / Full Size)', factor: 1, note: 'No scaling' },
  { label: '1/4" = 1\'-0" (1:48)', factor: 1 / 48, note: 'Imperial floor plan' },
  { label: '1/8" = 1\'-0" (1:96)', factor: 1 / 96, note: 'Imperial overall plan' },
  { label: '1/2" = 1\'-0" (1:24)', factor: 1 / 24, note: 'Imperial enlarged plan' },
  { label: '3/4" = 1\'-0" (1:16)', factor: 1 / 16, note: 'Imperial section detail' },
  { label: '1-1/2" = 1\'-0" (1:8)', factor: 1 / 8, note: 'Imperial detail' },
  { label: '1:50 (Metric)', factor: 1 / 50, note: 'Metric plan' },
  { label: '1:100 (Metric)', factor: 1 / 100, note: 'Metric overall plan' },
];

const PAT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_$-]*$/;

function stripInlineComment(line: string): string {
  const idx = line.indexOf(';');
  return idx >= 0 ? line.slice(0, idx) : line;
}

function parseDirective(line: string): { key: string; value: string } | null {
  const m = line.trim().match(/^;%\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
  if (!m) return null;
  return { key: m[1].toUpperCase(), value: m[2].trim().toUpperCase() };
}

function fmtNum(val: number, maxDecimals = 6): string {
  if (!Number.isFinite(val) || Math.abs(val) < 1e-9) return '0';
  const rounded = Number(val.toFixed(maxDecimals));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function sanitizePatName(name: string): string {
  let clean = name.trim().replace(/[^A-Za-z0-9_$-]+/g, '_').replace(/^_+/, '');
  if (!clean || !/^[A-Za-z0-9]/.test(clean)) {
    clean = `P_${clean || 'HATCH'}`;
  }
  return clean.slice(0, 31);
}

export function parsePatText(text: string): PatParseResult {
  const normalized = text.replace(/^\uFEFF/, '');
  const rawLines = normalized.split(/\r?\n/);
  const hasTrailingBlankLine = rawLines.length > 0 && rawLines[rawLines.length - 1].trim() === '';

  let fileUnits: PatUnits = 'UNKNOWN';
  let fileType: PatPatternType = 'UNKNOWN';
  let fileVersion: string | undefined;

  let pendingType: PatPatternType | null = null;
  let pendingUnits: PatUnits | null = null;

  const patterns: PatDefinition[] = [];
  let current: PatDefinition | null = null;
  let currentRawLines: string[] = [];

  const flushCurrent = () => {
    if (current) {
      current.rawBlock = currentRawLines.join('\n').trimEnd();
      patterns.push(current);
      current = null;
      currentRawLines = [];
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      if (current) currentRawLines.push(raw);
      continue;
    }

    const dir = parseDirective(trimmed);
    if (dir) {
      if (dir.key === 'VERSION') {
        fileVersion = dir.value;
      } else if (dir.key === 'UNITS') {
        const u: PatUnits = dir.value.startsWith('MM') || dir.value === 'METRIC' ? 'MM' : dir.value.startsWith('IN') ? 'INCH' : 'UNKNOWN';
        if (!current) {
          if (fileUnits === 'UNKNOWN') fileUnits = u;
          pendingUnits = u;
        } else {
          current.units = u;
        }
      } else if (dir.key === 'TYPE') {
        const t: PatPatternType = dir.value === 'MODEL' ? 'MODEL' : dir.value === 'DRAFTING' ? 'DRAFTING' : 'UNKNOWN';
        if (!current) {
          if (fileType === 'UNKNOWN') fileType = t;
          pendingType = t;
        } else {
          current.type = t;
        }
      }
      if (current) currentRawLines.push(raw);
      continue;
    }

    if (trimmed.startsWith(';')) {
      if (current) currentRawLines.push(raw);
      continue;
    }

    if (trimmed.startsWith('*')) {
      flushCurrent();
      const body = trimmed.slice(1);
      const commaIdx = body.indexOf(',');
      const name = (commaIdx >= 0 ? body.slice(0, commaIdx) : body).trim();
      const description = commaIdx >= 0 ? body.slice(commaIdx + 1).trim() : '';
      current = {
        name,
        description,
        type: pendingType ?? fileType,
        units: pendingUnits ?? fileUnits,
        version: fileVersion,
        families: [],
      };
      pendingType = null;
      pendingUnits = null;
      currentRawLines = [raw];
      continue;
    }

    if (current) {
      currentRawLines.push(raw);
      const clean = stripInlineComment(trimmed).trim();
      if (!clean) continue;
      const parts = clean.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      if (parts.length >= 5) {
        const nums = parts.map((p) => Number(p));
        if (nums.slice(0, 5).every((n) => Number.isFinite(n))) {
          current.families.push({
            angle: nums[0],
            xOrigin: nums[1],
            yOrigin: nums[2],
            deltaX: nums[3],
            deltaY: nums[4],
            dashes: nums.slice(5).filter((n) => Number.isFinite(n)),
            rawLine: raw,
            lineNumber: i + 1,
          });
        }
      }
    }
  }

  flushCurrent();

  const warnings: PatLintWarning[] = [];
  if (patterns.length === 0) {
    warnings.push({
      severity: 'error',
      code: 'NO_PATTERNS',
      message: 'No valid *Pattern definitions found in file.',
    });
  } else {
    for (const def of patterns) {
      warnings.push(...lintPatDefinition(def));
    }
  }

  if (!hasTrailingBlankLine && normalized.trim().length > 0) {
    warnings.push({
      severity: 'warning',
      code: 'MISSING_TRAILING_BLANK',
      message: 'Missing trailing blank line (required by AutoCAD/Revit .pat parsers).',
    });
  }

  // Check duplicate names & Drafting/Model collisions
  const byName = new Map<string, Set<PatPatternType>>();
  for (const p of patterns) {
    const key = p.name.toLowerCase();
    const set = byName.get(key) ?? new Set<PatPatternType>();
    if (set.size > 0) {
      warnings.push({
        severity: 'warning',
        code: 'DUPLICATE_NAME',
        patternName: p.name,
        message: `Duplicate pattern name "*${p.name}" detected in file.`,
      });
    }
    set.add(p.type);
    byName.set(key, set);
  }

  return {
    patterns,
    fileUnits,
    fileType,
    fileVersion,
    warnings,
    hasTrailingBlankLine,
  };
}

export function lintPatDefinition(def: PatDefinition): PatLintWarning[] {
  const warnings: PatLintWarning[] = [];
  if (!def.name) {
    warnings.push({
      severity: 'error',
      code: 'EMPTY_NAME',
      message: 'Pattern header is missing a name after "*".',
    });
  } else {
    if (def.name.length > 31) {
      warnings.push({
        severity: 'error',
        code: 'NAME_TOO_LONG',
        patternName: def.name,
        message: `Pattern name "${def.name}" exceeds 31-character AutoCAD/Revit limit (${def.name.length} chars).`,
      });
    }
    if (!PAT_NAME_RE.test(def.name)) {
      warnings.push({
        severity: 'error',
        code: 'INVALID_NAME_CHARS',
        patternName: def.name,
        message: `Pattern name "${def.name}" has invalid characters (must start with letter/digit and use only A-Z, 0-9, _, $, -).`,
      });
    }
  }

  if (def.families.length === 0) {
    warnings.push({
      severity: 'error',
      code: 'NO_LINE_FAMILIES',
      patternName: def.name,
      message: `Pattern "${def.name}" contains no valid line definitions.`,
    });
  }

  const minSpacing = def.units === 'MM' ? 0.1 : 0.005;
  let denseFlagged = false;
  let dotFlagged = false;

  for (const fam of def.families) {
    if (fam.rawLine && fam.rawLine.length > 80) {
      warnings.push({
        severity: 'warning',
        code: 'LINE_TOO_LONG',
        patternName: def.name,
        lineNumber: fam.lineNumber,
        message: `Line ${fam.lineNumber ?? '?'} exceeds 80 characters (${fam.rawLine.length} chars).`,
      });
    }
    if (fam.dashes.length > 6) {
      warnings.push({
        severity: 'error',
        code: 'TOO_MANY_DASHES',
        patternName: def.name,
        lineNumber: fam.lineNumber,
        message: `Line ${fam.lineNumber ?? '?'} has ${fam.dashes.length} dash/gap segments (maximum is 6).`,
      });
    }
    if (!denseFlagged && Math.abs(fam.deltaY) > 0 && Math.abs(fam.deltaY) < minSpacing) {
      denseFlagged = true;
      warnings.push({
        severity: 'warning',
        code: 'OVERLY_DENSE',
        patternName: def.name,
        lineNumber: fam.lineNumber,
        message: `Very dense line spacing (delta-y = ${fam.deltaY}) may hit Revit/Bluebeam hatch density limits.`,
      });
    }
    if (!dotFlagged && fam.dashes.some((d) => d === 0)) {
      dotFlagged = true;
      warnings.push({
        severity: 'warning',
        code: 'ZERO_LENGTH_DOT',
        patternName: def.name,
        lineNumber: fam.lineNumber,
        message: 'Contains 0-length dot segment(s); verify rendering in Revit and Bluebeam Revu.',
      });
    }
  }

  return warnings;
}

export function scalePatDefinition(def: PatDefinition, factor: number): PatDefinition {
  if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-12) {
    return {
      ...def,
      families: def.families.map((f) => ({ ...f, dashes: [...f.dashes] })),
    };
  }
  return {
    ...def,
    families: def.families.map((f) => ({
      ...f,
      // Angle is NEVER scaled
      angle: f.angle,
      xOrigin: f.xOrigin * factor,
      yOrigin: f.yOrigin * factor,
      deltaX: f.deltaX * factor,
      deltaY: f.deltaY * factor,
      dashes: f.dashes.map((d) => (d === 0 ? 0 : d * factor)),
    })),
  };
}

export function formatPatLine(fam: PatLineFamily, autoFix = false): string {
  const dashes = autoFix ? fam.dashes.slice(0, 6) : fam.dashes;
  const nums = [fam.angle, fam.xOrigin, fam.yOrigin, fam.deltaX, fam.deltaY, ...dashes];
  let line = nums.map((n) => fmtNum(n, 6)).join(', ');
  if (autoFix && line.length > 80) {
    line = nums.map((n) => fmtNum(n, 4)).join(',');
    if (line.length > 80) {
      line = nums.map((n) => fmtNum(n, 3)).join(',');
    }
  }
  return line;
}

export function formatPatDefinition(
  def: PatDefinition,
  options?: { includeRevitHeader?: boolean; autoFix?: boolean }
): string {
  const includeRevitHeader = options?.includeRevitHeader ?? true;
  const autoFix = options?.autoFix ?? false;
  const name = autoFix ? sanitizePatName(def.name) : def.name;
  const desc = def.description.replace(/[\r\n]+/g, ' ').trim();
  const lines: string[] = [];

  if (includeRevitHeader) {
    lines.push(';%VERSION=3.0');
    if (def.units !== 'UNKNOWN') {
      lines.push(`;%UNITS=${def.units}`);
    }
  }

  lines.push(desc ? `*${name},${desc}` : `*${name}`);
  if (includeRevitHeader && def.type !== 'UNKNOWN') {
    lines.push(`;%TYPE=${def.type}`);
  }

  for (const fam of def.families) {
    lines.push(formatPatLine(fam, autoFix));
  }
  lines.push('');
  return lines.join('\r\n');
}

/**
 * Liang-Barsky line segment clipping against [0, w] x [0, h]
 */
function clipSegmentToBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  w: number,
  h: number
): LineSegment2D | null {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1, w - x1, y1, h - y1];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  if (t1 < t0) return null;
  return {
    x1: x1 + t0 * dx,
    y1: y1 + t0 * dy,
    x2: x1 + t1 * dx,
    y2: y1 + t1 * dy,
  };
}

/**
 * Computes a representative tile size and clipped 2D line segments in [0, tileSize] x [0, tileSize]
 * (Cartesian Y-up coordinates, matching AutoCAD/Revit/Bluebeam conventions).
 */
export function generatePatTileSegments(
  def: PatDefinition,
  options?: { tileSize?: number; maxSegments?: number }
): { segments: LineSegment2D[]; tileSize: number } {
  const maxSegments = options?.maxSegments ?? 1800;

  let tileSize = options?.tileSize ?? 0;
  if (!tileSize || tileSize <= 0) {
    const spacings: number[] = [];
    for (const fam of def.families) {
      if (Math.abs(fam.deltaY) > 1e-6) spacings.push(Math.abs(fam.deltaY));
      const period = fam.dashes.reduce((acc, d) => acc + Math.abs(d), 0);
      if (period > 1e-6) spacings.push(period);
    }
    if (spacings.length === 0) {
      tileSize = 1;
    } else {
      spacings.sort((a, b) => a - b);
      const median = spacings[Math.floor(spacings.length / 2)];
      tileSize = Math.max(median * 6, 1e-4);
    }
  }

  const segments: LineSegment2D[] = [];
  const halfDiag = tileSize * Math.SQRT2;
  const cx = tileSize * 0.5;
  const cy = tileSize * 0.5;

  for (const fam of def.families) {
    if (segments.length >= maxSegments) break;
    const rad = (fam.angle * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const vx = -uy;
    const vy = ux;

    const dy = fam.deltaY;
    const stepY = Math.abs(dy) > 1e-7 ? dy : tileSize;

    // Perpendicular distance from family origin to box center
    const centerPerp = (cx - fam.xOrigin) * vx + (cy - fam.yOrigin) * vy;
    const nCenter = Math.round(centerPerp / stepY);
    const nRadius = Math.min(80, Math.ceil((halfDiag * 1.15) / Math.abs(stepY)) + 1);

    const dashPeriod = fam.dashes.reduce((acc, d) => acc + Math.abs(d), 0);
    const hasDashes = fam.dashes.length > 0 && dashPeriod > 1e-7;

    for (let n = nCenter - nRadius; n <= nCenter + nRadius; n++) {
      if (segments.length >= maxSegments) break;

      const ox = fam.xOrigin + n * (fam.deltaX * ux + dy * vx);
      const oy = fam.yOrigin + n * (fam.deltaX * uy + dy * vy);

      // Clip infinite line through (ox, oy) in direction (ux, uy) to the tile box
      const clippedFull = clipSegmentToBox(
        ox - ux * halfDiag * 2,
        oy - uy * halfDiag * 2,
        ox + ux * halfDiag * 2,
        oy + uy * halfDiag * 2,
        tileSize,
        tileSize
      );
      if (!clippedFull) continue;

      if (!hasDashes) {
        segments.push(clippedFull);
        continue;
      }

      // Project clipped endpoints onto line parameter t relative to (ox, oy)
      const tStart = (clippedFull.x1 - ox) * ux + (clippedFull.y1 - oy) * uy;
      const tEnd = (clippedFull.x2 - ox) * ux + (clippedFull.y2 - oy) * uy;
      const tMin = Math.min(tStart, tEnd);
      const tMax = Math.max(tStart, tEnd);

      const firstCycle = Math.floor(tMin / dashPeriod);
      const maxCycles = Math.min(firstCycle + 120, Math.ceil(tMax / dashPeriod));

      for (let c = firstCycle; c <= maxCycles; c++) {
        if (segments.length >= maxSegments) break;
        let cursor = c * dashPeriod;
        for (const d of fam.dashes) {
          const segLen = Math.abs(d);
          if (d >= 0) {
            const drawLen = d === 0 ? tileSize * 0.006 : segLen;
            const a = Math.max(cursor, tMin);
            const b = Math.min(cursor + drawLen, tMax);
            if (b > a + 1e-9) {
              segments.push({
                x1: ox + ux * a,
                y1: oy + uy * a,
                x2: ox + ux * b,
                y2: oy + uy * b,
              });
              if (segments.length >= maxSegments) break;
            }
          }
          cursor += segLen;
        }
      }
    }
  }

  return { segments, tileSize };
}

export function renderPatToSvg(
  def: PatDefinition,
  options?: {
    sizePx?: number;
    strokeColor?: string;
    bgColor?: string;
    strokeWidth?: number;
    scale?: number;
    tileSize?: number;
  }
): string {
  const sizePx = options?.sizePx ?? 800;
  const strokeColor = options?.strokeColor ?? '#1e293b';
  const bgColor = options?.bgColor ?? '#ffffff';
  const strokeWidth = options?.strokeWidth ?? Math.max(1.2, sizePx / 360);
  const scaled = options?.scale && options.scale !== 1 ? scalePatDefinition(def, options.scale) : def;
  const { segments, tileSize } = generatePatTileSegments(scaled, {
    tileSize: options?.tileSize,
    maxSegments: 1800,
  });

  const pad = Math.round(sizePx * 0.05);
  const drawSize = sizePx - pad * 2;
  const k = drawSize / tileSize;

  const lineEls: string[] = [];
  for (const s of segments) {
    const x1 = (pad + s.x1 * k).toFixed(2);
    const y1 = (pad + (tileSize - s.y1) * k).toFixed(2);
    const x2 = (pad + s.x2 * k).toFixed(2);
    const y2 = (pad + (tileSize - s.y2) * k).toFixed(2);
    lineEls.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`);
  }

  const border = `<rect x="${pad}" y="${pad}" width="${drawSize}" height="${drawSize}" fill="none" stroke="#cbd5e1" stroke-width="1" />`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${sizePx} ${sizePx}">`,
    `<rect width="${sizePx}" height="${sizePx}" fill="${bgColor}" />`,
    `<g stroke="${strokeColor}" stroke-width="${strokeWidth.toFixed(2)}" stroke-linecap="round">`,
    ...lineEls,
    `</g>`,
    border,
    `</svg>`,
  ].join('\n');
}

export function compilePatBundle(
  defs: PatDefinition[],
  options: {
    target: 'revit-drafting' | 'revit-model' | 'bluebeam-pat';
    units?: 'INCH' | 'MM';
    scaleFactor?: number;
    headerComment?: string;
  }
): { content: string; warnings: string[]; patternCount: number } {
  const warnings: string[] = [];
  const targetUnits: PatUnits = options.units ?? 'INCH';
  const lines: string[] = [];

  if (options.headerComment) {
    lines.push(`; ${options.headerComment}`);
  }
  lines.push(`; Compiled by UCLAssets (${options.target})`);

  if (options.target === 'revit-drafting' || options.target === 'revit-model') {
    lines.push(';%VERSION=3.0');
    lines.push(`;%UNITS=${targetUnits}`);
  }
  lines.push('');

  const seenNames = new Map<string, PatPatternType>();
  let count = 0;

  for (const rawDef of defs) {
    // Convert units if source differs from target
    let unitFactor = 1;
    if (rawDef.units === 'INCH' && targetUnits === 'MM') unitFactor = 25.4;
    else if (rawDef.units === 'MM' && targetUnits === 'INCH') unitFactor = 1 / 25.4;

    let extraScale = options.scaleFactor ?? 1;
    // For Bluebeam .pat: Drafting transfers 1:1 unless user explicitly overrides; Model scales by scaleFactor
    if (options.target === 'bluebeam-pat' && rawDef.type === 'DRAFTING' && options.scaleFactor && options.scaleFactor !== 1) {
      // Keep user's requested scale if explicitly set, or warn if applying model scale to drafting
      warnings.push(`Drafting pattern "${rawDef.name}" was scaled by ${options.scaleFactor}x (usually Drafting transfers 1:1).`);
    }

    const totalFactor = unitFactor * extraScale;
    const scaled = scalePatDefinition(rawDef, totalFactor);
    const safeName = sanitizePatName(scaled.name);
    const key = safeName.toLowerCase();

    if (seenNames.has(key)) {
      const prevType = seenNames.get(key);
      warnings.push(
        `Name collision: "*${safeName}" appears multiple times${prevType && prevType !== rawDef.type ? ` (${prevType} vs ${rawDef.type})` : ''}.`
      );
    } else {
      seenNames.set(key, rawDef.type);
    }

    const desc = scaled.description.replace(/[\r\n]+/g, ' ').trim();
    lines.push(desc ? `*${safeName},${desc}` : `*${safeName}`);

    if (options.target === 'revit-drafting') {
      lines.push(';%TYPE=DRAFTING');
    } else if (options.target === 'revit-model') {
      lines.push(';%TYPE=MODEL');
    }

    for (const fam of scaled.families) {
      lines.push(formatPatLine(fam, true));
    }
    lines.push('');
    count++;
  }

  return {
    content: lines.join('\r\n'),
    warnings,
    patternCount: count,
  };
}

function escapeXmlAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Compiles PatDefinitions into a Bluebeam Revu .bhx XML Hatch Set (<BluebeamRevuHatchSet Version="1">).
 * Coordinates are normalized into the HalfInch (0.5") tile box [0..1] matching Bluebeam's native .bhx schema.
 */
export function compileBhxXml(
  defs: PatDefinition[],
  options: {
    titleHex: string;
    scaleFactor?: number;
    units?: 'INCH' | 'MM';
    lineWidth?: number;
  }
): { content: string; warnings: string[]; hatchCount: number } {
  const warnings: string[] = [];
  const lineWidth = options.lineWidth ?? 0.5;
  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<BluebeamRevuHatchSet Version="1">',
    `  <Title>${escapeXmlAttr(options.titleHex)}</Title>`,
  ];

  let hatchCount = 0;
  for (const rawDef of defs) {
    // Convert to inches for HalfInch (0.5") tile space
    let unitToInch = 1;
    if (rawDef.units === 'MM') unitToInch = 1 / 25.4;
    const scale = (options.scaleFactor ?? 1) * unitToInch;
    const scaled = scalePatDefinition(rawDef, scale);

    // Bluebeam HalfInch tile = 0.5 inches across [0, 1]
    const tileInches = 0.5;
    const { segments } = generatePatTileSegments(scaled, {
      tileSize: tileInches,
      maxSegments: 450,
    });

    if (segments.length === 0) {
      warnings.push(`Pattern "${rawDef.name}" produced no visible segments at this scale; using auto-fit tile.`);
    }

    const finalSegs =
      segments.length > 0
        ? segments.map((s) => ({
            x1: s.x1 / tileInches,
            y1: s.y1 / tileInches,
            x2: s.x2 / tileInches,
            y2: s.y2 / tileInches,
          }))
        : (() => {
            const auto = generatePatTileSegments(scaled, { maxSegments: 300 });
            return auto.segments.map((s) => ({
              x1: s.x1 / auto.tileSize,
              y1: s.y1 / auto.tileSize,
              x2: s.x2 / auto.tileSize,
              y2: s.y2 / auto.tileSize,
            }));
          })();

    const name = sanitizePatName(rawDef.name);
    const desc = (rawDef.description || name).replace(/[\r\n]+/g, ' ').trim();
    lines.push(`  <Hatch Name="${escapeXmlAttr(name)}">`);
    lines.push(`    <Description>${escapeXmlAttr(desc)}</Description>`);
    lines.push(`    <ScaleX>1</ScaleX>`);
    lines.push(`    <ScaleY>1</ScaleY>`);
    lines.push(`    <Size>HalfInch</Size>`);
    lines.push(`    <LineWidth>${fmtNum(lineWidth, 3)}</LineWidth>`);
    for (const s of finalSegs) {
      lines.push(
        `    <Element Type="Line" X1="${fmtNum(s.x1, 6)}" Y1="${fmtNum(s.y1, 6)}" X2="${fmtNum(s.x2, 6)}" Y2="${fmtNum(s.y2, 6)}" />`
      );
    }
    lines.push('  </Hatch>');
    hatchCount++;
  }

  lines.push('</BluebeamRevuHatchSet>');
  lines.push('');
  return { content: lines.join('\r\n'), warnings, hatchCount };
}

export function parseBhxText(xml: string): { titleHex: string; hatches: BhxHatch[] } {
  const titleMatch = xml.match(/<Title>([^<]*)<\/Title>/i);
  const titleHex = titleMatch ? titleMatch[1].trim() : '';

  const hatches: BhxHatch[] = [];
  const hatchRe = /<Hatch\s+Name="([^"]+)"[^>]*>([\s\S]*?)<\/Hatch>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hatchRe.exec(xml)) !== null) {
    const name = decodeXmlEntities(hm[1]);
    const body = hm[2];
    const descM = body.match(/<Description>([\s\S]*?)<\/Description>/i);
    const sxM = body.match(/<ScaleX>([^<]+)<\/ScaleX>/i);
    const syM = body.match(/<ScaleY>([^<]+)<\/ScaleY>/i);
    const sizeM = body.match(/<Size>([^<]+)<\/Size>/i);
    const lwM = body.match(/<LineWidth>([^<]+)<\/LineWidth>/i);

    const elements: LineSegment2D[] = [];
    const elRe = /<Element\s+[^>]*Type="Line"[^>]*\/?>/gi;
    let em: RegExpExecArray | null;
    while ((em = elRe.exec(body)) !== null) {
      const tag = em[0];
      const x1 = Number(tag.match(/X1="([^"]+)"/i)?.[1]);
      const y1 = Number(tag.match(/Y1="([^"]+)"/i)?.[1]);
      const x2 = Number(tag.match(/X2="([^"]+)"/i)?.[1]);
      const y2 = Number(tag.match(/Y2="([^"]+)"/i)?.[1]);
      if ([x1, y1, x2, y2].every((n) => Number.isFinite(n))) {
        elements.push({ x1, y1, x2, y2 });
      }
    }

    hatches.push({
      name,
      description: descM ? decodeXmlEntities(descM[1].trim()) : '',
      scaleX: sxM ? Number(sxM[1]) || 1 : 1,
      scaleY: syM ? Number(syM[1]) || 1 : 1,
      size: sizeM ? sizeM[1].trim() : 'HalfInch',
      lineWidth: lwM ? Number(lwM[1]) || 0.5 : 0.5,
      elements,
    });
  }

  return { titleHex, hatches };
}

export function renderBhxHatchToSvg(hatch: BhxHatch, sizePx = 800): string {
  const pad = Math.round(sizePx * 0.05);
  const drawSize = sizePx - pad * 2;
  const lineEls: string[] = [];

  // Tile 2x2 across [0..1] clipped to [0..1]
  for (const el of hatch.elements.slice(0, 1200)) {
    const clipped = clipSegmentToBox(el.x1, el.y1, el.x2, el.y2, 1, 1);
    if (!clipped) continue;
    const x1 = (pad + clipped.x1 * drawSize).toFixed(2);
    const y1 = (pad + (1 - clipped.y1) * drawSize).toFixed(2);
    const x2 = (pad + clipped.x2 * drawSize).toFixed(2);
    const y2 = (pad + (1 - clipped.y2) * drawSize).toFixed(2);
    lineEls.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`);
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${sizePx} ${sizePx}">`,
    `<rect width="${sizePx}" height="${sizePx}" fill="#ffffff" />`,
    `<g stroke="#1e293b" stroke-width="${Math.max(1.5, sizePx / 320).toFixed(2)}" stroke-linecap="round">`,
    ...lineEls,
    `</g>`,
    `<rect x="${pad}" y="${pad}" width="${drawSize}" height="${drawSize}" fill="none" stroke="#cbd5e1" stroke-width="1" />`,
    `</svg>`,
  ].join('\n');
}
