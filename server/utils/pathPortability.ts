import path from 'node:path';
import type {
  CatalogState,
  ContentItem,
  StreamRule,
} from '../../src/types/catalog.js';

export const PORTABLE_PREFIX = '@lib';

let testMappedDriveMap: Record<string, string> | null = null;

export function setMappedDriveMapForTesting(map: Record<string, string> | null): void {
  if (!map) {
    testMappedDriveMap = null;
    return;
  }
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    const letter = k.replace(/[:\\/]/g, '').trim().toUpperCase();
    if (letter.length === 1 && v) {
      normalized[letter] = v.replace(/[\\/]+$/, '');
    }
  }
  testMappedDriveMap = normalized;
}

function getActiveMappedDriveMap(): Record<string, string> {
  if (testMappedDriveMap) return testMappedDriveMap;
  const raw = process.env.UCLASSETS_MAPPED_DRIVES_JSON;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    const normalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const letter = k.replace(/[:\\/]/g, '').trim().toUpperCase();
      if (letter.length === 1 && typeof v === 'string' && v.trim()) {
        normalized[letter] = v.trim().replace(/[\\/]+$/, '');
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

export function isPortableToken(p: string | null | undefined): boolean {
  if (!p) return false;
  const s = p.trim();
  if (!s) return false;
  const low = s.toLowerCase();
  return low === PORTABLE_PREFIX || low.startsWith(`${PORTABLE_PREFIX}/`) || low.startsWith(`${PORTABLE_PREFIX}\\`);
}

export function isWindowsDrivePath(p: string): boolean {
  return /^[a-zA-Z]:(?:[\\/]|$)/.test(p.trim());
}

export function isUncPath(p: string): boolean {
  return /^\\\\[^\\]+\\[^\\]+/.test(p.trim());
}

export function isAbsoluteAnyOs(p: string): boolean {
  const s = p.trim();
  return isWindowsDrivePath(s) || isUncPath(s) || s.startsWith('/');
}

/**
 * Resolves a Windows mapped network drive path (e.g. Z:\BIM\Wall.rfa) to its UNC path
 * (\\Server\Share\BIM\Wall.rfa) using configured drive mappings (or leaves local/UNC/POSIX paths unchanged).
 */
export function resolveMappedDriveToUnc(rawPath: string): string {
  if (!rawPath) return rawPath;
  const trimmed = rawPath.trim();
  if (isPortableToken(trimmed) || isUncPath(trimmed)) return trimmed;
  const m = /^([a-zA-Z]):([\\/].*)?$/.exec(trimmed);
  if (!m) return trimmed;
  const letter = m[1].toUpperCase();
  const rest = m[2] ?? '';
  const map = getActiveMappedDriveMap();
  const uncRoot = map[letter];
  if (!uncRoot) return trimmed;
  const cleanRest = rest.replace(/\//g, '\\');
  const suffix = cleanRest ? (cleanRest.startsWith('\\') ? cleanRest : `\\${cleanRest}`) : '';
  return `${uncRoot}${suffix}`;
}

interface ParsedPath {
  style: 'win-drive' | 'win-unc' | 'posix';
  rootKey: string; // normalized lowercase volume/share key for comparison
  rootDisplay: string; // e.g. "E:\\" or "\\\\Server\\Share" or "/"
  segments: string[];
}

function parseAnyPath(rawPath: string): ParsedPath | null {
  const s = rawPath.trim();
  if (!s) return null;

  // UNC: \\server\share\a\b
  const uncMatch = /^\\\\([^\\]+)\\([^\\]+)(.*)$/.exec(s);
  if (uncMatch) {
    const server = uncMatch[1];
    const share = uncMatch[2];
    const rest = uncMatch[3] || '';
    const segments = normalizeSegments(rest.split(/[\\/]+/));
    return {
      style: 'win-unc',
      rootKey: `\\\\${server.toLowerCase()}\\${share.toLowerCase()}`,
      rootDisplay: `\\\\${server}\\${share}`,
      segments,
    };
  }

  // Windows drive: E:\a\b or E:/a/b
  const drvMatch = /^([a-zA-Z]):(.*)$/.exec(s);
  if (drvMatch) {
    const letter = drvMatch[1].toUpperCase();
    const rest = drvMatch[2] || '';
    const segments = normalizeSegments(rest.split(/[\\/]+/));
    return {
      style: 'win-drive',
      rootKey: `${letter.toLowerCase()}:`,
      rootDisplay: `${letter}:\\`,
      segments,
    };
  }

  // POSIX absolute: /a/b
  if (s.startsWith('/')) {
    const segments = normalizeSegments(s.split(/[\\/]+/));
    return {
      style: 'posix',
      rootKey: '/',
      rootDisplay: '/',
      segments,
    };
  }

  return null;
}

function normalizeSegments(rawSegs: string[]): string[] {
  const out: string[] = [];
  for (const seg of rawSegs) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0) out.pop();
    } else {
      out.push(seg);
    }
  }
  return out;
}

function formatParsedPath(parsed: ParsedPath): string {
  if (parsed.style === 'win-drive') {
    return parsed.segments.length === 0
      ? parsed.rootDisplay
      : `${parsed.rootDisplay}${parsed.segments.join('\\')}`;
  }
  if (parsed.style === 'win-unc') {
    return parsed.segments.length === 0
      ? parsed.rootDisplay
      : `${parsed.rootDisplay}\\${parsed.segments.join('\\')}`;
  }
  return `/${parsed.segments.join('/')}`;
}

export function getLibraryRootFromCatalogPath(catalogPath: string): string {
  const parsed = parseAnyPath(catalogPath);
  if (!parsed) return path.dirname(catalogPath);
  if (parsed.segments.length === 0) return formatParsedPath(parsed);
  return formatParsedPath({
    ...parsed,
    segments: parsed.segments.slice(0, -1),
  });
}

function segmentEquals(a: string, b: string, caseInsensitive: boolean): boolean {
  return caseInsensitive ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Converts an absolute path to a portable `@lib/...` token relative to `dirname(catalogPath)`.
 * - If `allowSibling` is false (default for automatic indexing), only paths strictly inside
 *   `dirname(catalogPath)` (or equal to it) are converted.
 * - If `allowSibling` is true (e.g. explicit catalog migration for `E:\Catalog\.uclassets`
 *   alongside `E:\RevitLibrary`), sibling folders on the same drive/UNC share (up to 3 `..`
 *   hops; on POSIX requiring a shared non-root prefix of at least 2 segments) are also converted.
 * - Cross-drive / cross-share paths are NEVER relativized and are returned unchanged.
 */
export function toPortablePath(
  absPath: string,
  catalogPath: string | null | undefined,
  allowSibling = false
): string {
  if (!absPath || !catalogPath) return absPath;
  const trimmed = absPath.trim();
  if (!trimmed || isPortableToken(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  const baseParsed = parseAnyPath(getLibraryRootFromCatalogPath(catalogPath));
  const targetParsed = parseAnyPath(trimmed);
  if (!baseParsed || !targetParsed) return trimmed;
  if (baseParsed.style !== targetParsed.style || baseParsed.rootKey !== targetParsed.rootKey) {
    return trimmed;
  }

  const ci = baseParsed.style !== 'posix';
  let common = 0;
  const maxCommon = Math.min(baseParsed.segments.length, targetParsed.segments.length);
  while (common < maxCommon && segmentEquals(baseParsed.segments[common], targetParsed.segments[common], ci)) {
    common += 1;
  }

  const upCount = baseParsed.segments.length - common;
  if (upCount > 0) {
    if (!allowSibling) return trimmed;
    if (upCount > 3) return trimmed;
    // On POSIX, require sharing at least 2 root segments (e.g. /mnt/usb or /tmp/work)
    // so unrelated system paths like /etc/... are never relativized.
    if (baseParsed.style === 'posix' && common < 2) return trimmed;
  }

  const relParts: string[] = [];
  for (let i = 0; i < upCount; i++) relParts.push('..');
  for (let i = common; i < targetParsed.segments.length; i++) relParts.push(targetParsed.segments[i]);

  if (relParts.length === 0) return PORTABLE_PREFIX;
  return `${PORTABLE_PREFIX}/${relParts.join('/')}`;
}

/**
 * Expands a stored `@lib` or `@lib/...` portable token back into a live OS path
 * anchored at `dirname(catalogPath)`. Non-token paths are returned as-is.
 */
export function resolvePortablePath(
  storedPath: string,
  catalogPath: string | null | undefined
): string {
  if (!storedPath || !catalogPath) return storedPath;
  const trimmed = storedPath.trim();
  if (!isPortableToken(trimmed)) return storedPath;

  const baseParsed = parseAnyPath(getLibraryRootFromCatalogPath(catalogPath));
  if (!baseParsed) return storedPath;

  const rest = trimmed.length > PORTABLE_PREFIX.length ? trimmed.slice(PORTABLE_PREFIX.length + 1) : '';
  const relSegs = rest ? rest.split(/[\\/]+/) : [];
  const combined = normalizeSegments([...baseParsed.segments, ...relSegs]);
  return formatParsedPath({
    ...baseParsed,
    segments: combined,
  });
}

/**
 * Computes a relative path from `fromDir` to `targetDir` if they share the same volume/share,
 * suitable for writing into `uclassets.config.json`. Returns null if on different drives/shares.
 */
export function computePortableRelativeDir(fromDir: string, targetDir: string): string | null {
  const fromParsed = parseAnyPath(fromDir);
  const targetParsed = parseAnyPath(targetDir);
  if (!fromParsed || !targetParsed) return null;
  if (fromParsed.style !== targetParsed.style || fromParsed.rootKey !== targetParsed.rootKey) {
    return null;
  }
  const ci = fromParsed.style !== 'posix';
  let common = 0;
  const maxCommon = Math.min(fromParsed.segments.length, targetParsed.segments.length);
  while (common < maxCommon && segmentEquals(fromParsed.segments[common], targetParsed.segments[common], ci)) {
    common += 1;
  }
  const upCount = fromParsed.segments.length - common;
  const parts: string[] = [];
  for (let i = 0; i < upCount; i++) parts.push('..');
  for (let i = common; i < targetParsed.segments.length; i++) parts.push(targetParsed.segments[i]);
  if (parts.length === 0) return '.';
  const sep = fromParsed.style === 'posix' ? '/' : '\\';
  const rel = parts.join(sep);
  return parts[0] === '..' ? rel : `.${sep}${rel}`;
}

/**
 * Resolves a possibly-relative config path (from uclassets.config.json) against `baseDir`.
 */
export function resolveConfigRelativePath(rawPath: string, baseDir: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  if (isAbsoluteAnyOs(trimmed)) {
    return resolveMappedDriveToUnc(trimmed);
  }
  const normalized = trimmed.replace(/[\\/]+/g, path.sep);
  return resolveMappedDriveToUnc(path.resolve(baseDir, normalized));
}

export function hydrateItem(item: ContentItem, catalogPath: string | null | undefined): ContentItem {
  if (!catalogPath || item.itemType !== 'file') return item;
  const fp = resolvePortablePath(item.filePath, catalogPath);
  const meta = item.metadata ?? {};
  const sidecarPath = meta.sidecarPath ? resolvePortablePath(meta.sidecarPath, catalogPath) : meta.sidecarPath;
  const sidecarPdfPath = meta.sidecarPdfPath
    ? resolvePortablePath(meta.sidecarPdfPath, catalogPath)
    : meta.sidecarPdfPath;

  if (fp === item.filePath && sidecarPath === meta.sidecarPath && sidecarPdfPath === meta.sidecarPdfPath) {
    return item;
  }

  return {
    ...item,
    filePath: fp,
    metadata: {
      ...meta,
      ...(sidecarPath !== undefined ? { sidecarPath } : {}),
      ...(sidecarPdfPath !== undefined ? { sidecarPdfPath } : {}),
    },
  };
}

export function dehydrateItem(
  item: ContentItem,
  catalogPath: string | null | undefined,
  allowSibling = false
): ContentItem {
  if (!catalogPath || item.itemType !== 'file') return item;
  const normFp = isPortableToken(item.filePath)
    ? item.filePath
    : toPortablePath(resolveMappedDriveToUnc(item.filePath), catalogPath, allowSibling);
  const meta = item.metadata ?? {};
  const normSidecar =
    meta.sidecarPath !== undefined
      ? isPortableToken(meta.sidecarPath)
        ? meta.sidecarPath
        : toPortablePath(resolveMappedDriveToUnc(meta.sidecarPath), catalogPath, allowSibling)
      : undefined;
  const normSidecarPdf =
    meta.sidecarPdfPath !== undefined
      ? isPortableToken(meta.sidecarPdfPath)
        ? meta.sidecarPdfPath
        : toPortablePath(resolveMappedDriveToUnc(meta.sidecarPdfPath), catalogPath, allowSibling)
      : undefined;

  if (
    normFp === item.filePath &&
    normSidecar === meta.sidecarPath &&
    normSidecarPdf === meta.sidecarPdfPath
  ) {
    return item;
  }

  return {
    ...item,
    filePath: normFp,
    metadata: {
      ...meta,
      ...(normSidecar !== undefined ? { sidecarPath: normSidecar } : {}),
      ...(normSidecarPdf !== undefined ? { sidecarPdfPath: normSidecarPdf } : {}),
    },
  };
}

export function hydrateStreamRule(rule: StreamRule, catalogPath: string | null | undefined): StreamRule {
  if (!catalogPath || !rule.rootPath) return rule;
  const resolved = resolvePortablePath(rule.rootPath, catalogPath);
  if (resolved === rule.rootPath) return rule;
  return { ...rule, rootPath: resolved };
}

export function dehydrateStreamRule(
  rule: StreamRule,
  catalogPath: string | null | undefined,
  allowSibling = false
): StreamRule {
  if (!catalogPath || !rule.rootPath) return rule;
  const stored = isPortableToken(rule.rootPath)
    ? rule.rootPath
    : toPortablePath(resolveMappedDriveToUnc(rule.rootPath), catalogPath, allowSibling);
  if (stored === rule.rootPath) return rule;
  return { ...rule, rootPath: stored };
}

export function hydrateCatalogState(state: CatalogState, catalogPath: string | null | undefined): CatalogState {
  if (!catalogPath) return state;

  let itemsChanged = false;
  const nextItems: Record<string, ContentItem> = {};
  for (const [id, item] of Object.entries(state.items)) {
    const hydrated = hydrateItem(item, catalogPath);
    if (hydrated !== item) itemsChanged = true;
    nextItems[id] = hydrated;
  }

  let rulesChanged = false;
  const nextRules: Record<string, StreamRule> = {};
  for (const [id, rule] of Object.entries(state.streamRules)) {
    const hydrated = hydrateStreamRule(rule, catalogPath);
    if (hydrated !== rule) rulesChanged = true;
    nextRules[id] = hydrated;
  }

  if (!itemsChanged && !rulesChanged) return state;
  return {
    ...state,
    items: itemsChanged ? nextItems : state.items,
    streamRules: rulesChanged ? nextRules : state.streamRules,
  };
}

export interface PortabilityStats {
  portableItems: number;
  absoluteItems: number;
  portableStreamRules: number;
  absoluteStreamRules: number;
}

export function computePortabilityStats(rawState: CatalogState): PortabilityStats {
  let portableItems = 0;
  let absoluteItems = 0;
  for (const item of Object.values(rawState.items)) {
    if (item.itemType !== 'file') continue;
    if (isPortableToken(item.filePath)) portableItems += 1;
    else absoluteItems += 1;
  }

  let portableStreamRules = 0;
  let absoluteStreamRules = 0;
  for (const rule of Object.values(rawState.streamRules)) {
    if (!rule.rootPath) continue;
    if (isPortableToken(rule.rootPath)) portableStreamRules += 1;
    else absoluteStreamRules += 1;
  }

  return { portableItems, absoluteItems, portableStreamRules, absoluteStreamRules };
}
