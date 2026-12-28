import fs from 'node:fs';
import path from 'node:path';
import type {
  AecTaxonomyConfig,
  AecTaxonomyRule,
  AutoTagProfile,
  ContentMetadata,
} from '../../src/types/catalog.js';
import { normalizeTags } from '../store/stateReducer.js';
import { isSystemFamilyRvt, normalizeRevitCategory } from './revitCategoryNormalizer.js';

const DEFAULT_TAXONOMY_PATHS = [
  path.resolve(process.cwd(), 'data', 'aec-taxonomy.default.json'),
];

const REGEX_META_RE = /\\[bBsSdDwW.\-+*?^$()[\]{}|]/;

export function getDefaultTaxonomyPath(appRoot?: string): string {
  const candidates = [
    ...(appRoot
      ? [
          path.join(appRoot, 'data', 'aec-taxonomy.default.json'),
          path.join(appRoot, 'app', 'lib', 'aec-taxonomy.default.json'),
          path.join(appRoot, 'windows', 'lib', 'aec-taxonomy.default.json'),
        ]
      : []),
    ...DEFAULT_TAXONOMY_PATHS,
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function normalizeRuleArray(raw: unknown): AecTaxonomyRule[] {
  if (!Array.isArray(raw)) return [];
  const out: AecTaxonomyRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const canonical = String(obj.canonical ?? '').trim();
    if (!canonical) continue;
    const aliases = Array.isArray(obj.aliases)
      ? obj.aliases.map((a) => String(a).trim()).filter(Boolean)
      : [];
    if (aliases.length === 0) continue;
    const excludePhrases = Array.isArray(obj.excludePhrases)
      ? obj.excludePhrases.map((e) => String(e).trim()).filter(Boolean)
      : undefined;
    out.push(excludePhrases && excludePhrases.length > 0 ? { canonical, aliases, excludePhrases } : { canonical, aliases });
  }
  return out;
}

export function validateTaxonomy(raw: unknown): AecTaxonomyConfig {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Taxonomy must be a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'number' && Number.isFinite(obj.version) ? obj.version : 1;
  const ignorePhrases = Array.isArray(obj.ignorePhrases)
    ? obj.ignorePhrases.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const materialStoplist = Array.isArray(obj.materialStoplist)
    ? obj.materialStoplist.map((s) => String(s).trim()).filter(Boolean)
    : [];
  const querySynonyms: string[][] = [];
  if (Array.isArray(obj.querySynonyms)) {
    for (const grp of obj.querySynonyms) {
      if (!Array.isArray(grp)) continue;
      const cleaned = grp.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
      if (cleaned.length >= 2) querySynonyms.push(cleaned);
    }
  }
  return {
    version,
    ignorePhrases,
    materialStoplist,
    querySynonyms,
    materials: normalizeRuleArray(obj.materials),
    systems: normalizeRuleArray(obj.systems),
    conditions: normalizeRuleArray(obj.conditions),
    attributes: normalizeRuleArray(obj.attributes),
    vendors: normalizeRuleArray(obj.vendors),
  };
}

export function loadDefaultTaxonomy(appRoot?: string): AecTaxonomyConfig {
  const filePath = getDefaultTaxonomyPath(appRoot);
  if (fs.existsSync(filePath)) {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return validateTaxonomy(raw);
  }
  return {
    version: 1,
    ignorePhrases: [],
    materialStoplist: ['default', 'by category', 'generic', 'material', 'none', 'varies', 'tbd'],
    querySynonyms: [],
    materials: [],
    systems: [],
    conditions: [],
    attributes: [],
    vendors: [],
  };
}

export function loadTaxonomy(
  catalogPath: string | null,
  appRoot?: string
): { taxonomy: AecTaxonomyConfig; isOverride: boolean } {
  if (catalogPath) {
    const overridePath = path.join(catalogPath, 'aec-taxonomy.json');
    if (fs.existsSync(overridePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(overridePath, 'utf8'));
        return { taxonomy: validateTaxonomy(parsed), isOverride: true };
      } catch {
        // Fallback to bundled default if override is corrupted
      }
    }
  }
  return { taxonomy: loadDefaultTaxonomy(appRoot), isOverride: false };
}

export function saveTaxonomyOverride(catalogPath: string, taxonomy: AecTaxonomyConfig): AecTaxonomyConfig {
  const validated = validateTaxonomy(taxonomy);
  const overridePath = path.join(catalogPath, 'aec-taxonomy.json');
  const tmpPath = `${overridePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(validated, null, 2), 'utf8');
  fs.renameSync(tmpPath, overridePath);
  return validated;
}

export function resetTaxonomyOverride(catalogPath: string): void {
  const overridePath = path.join(catalogPath, 'aec-taxonomy.json');
  if (fs.existsSync(overridePath)) {
    fs.unlinkSync(overridePath);
  }
}

export function stripIgnoredPhrases(text: string, ignorePhrases: string[]): string {
  if (!text) return '';
  if (!ignorePhrases || ignorePhrases.length === 0) return text;
  const ignoreLowers = ignorePhrases.map((p) => p.toLowerCase()).filter(Boolean);
  if (ignoreLowers.length === 0) return text;

  // Split into lines / semicolon clauses / sentence clauses
  const clauses = text.split(/(?:\r?\n|;|(?<=[.!?])\s+)+/);
  const kept: string[] = [];
  for (const clause of clauses) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    const low = trimmed.toLowerCase();
    // Strip negative/cross-reference clauses
    if (ignoreLowers.some((ig) => low.includes(ig))) continue;
    kept.push(trimmed);
  }
  return kept.join('\n');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function matchAlias(text: string, alias: string): boolean {
  if (!text || !alias) return false;
  const isRegex = REGEX_META_RE.test(alias);
  if (isRegex) {
    try {
      const re = new RegExp(alias, 'i');
      if (re.test(text)) return true;
      const asciiText = stripDiacritics(text);
      if (asciiText !== text && re.test(asciiText)) return true;
      return false;
    } catch {
      return text.toLowerCase().includes(alias.toLowerCase());
    }
  }

  const lowText = text.toLowerCase();
  const lowAlias = alias.toLowerCase();
  if (lowText.includes(lowAlias)) {
    // Word-boundary guard for short plain alphanumeric tokens (e.g., "sto", "wp")
    if (lowAlias.length <= 4 && /^[a-z0-9]+$/.test(lowAlias)) {
      const wordRe = new RegExp(`\\b${escapeRegExp(lowAlias)}\\b`, 'i');
      return wordRe.test(text);
    }
    return true;
  }

  const asciiText = stripDiacritics(lowText);
  const asciiAlias = stripDiacritics(lowAlias);
  if (asciiText.includes(asciiAlias)) {
    if (asciiAlias.length <= 4 && /^[a-z0-9]+$/.test(asciiAlias)) {
      return new RegExp(`\\b${escapeRegExp(asciiAlias)}\\b`, 'i').test(asciiText);
    }
    return true;
  }
  return false;
}

export function matchTaxonomyRule(text: string, rule: AecTaxonomyRule): boolean {
  if (!text || !rule.aliases || rule.aliases.length === 0) return false;
  let hay = text;
  if (rule.excludePhrases && rule.excludePhrases.length > 0) {
    for (const ex of rule.excludePhrases) {
      if (!ex) continue;
      hay = hay.replace(new RegExp(escapeRegExp(ex), 'gi'), ' ');
    }
  }
  return rule.aliases.some((alias) => matchAlias(hay, alias));
}

export function filterStoplistMaterials(values: string[], stoplist: string[]): string[] {
  const stopSet = new Set(stoplist.map((s) => s.toLowerCase()));
  const out: string[] = [];
  for (const raw of values) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (stopSet.has(low)) continue;
    if (low.startsWith('default ') || low === 'by layer' || low === 'bylayer') continue;
    out.push(clean);
  }
  return out;
}

export function resolveEffectiveProfile(
  profile: AutoTagProfile | undefined,
  fileExtension: string
): Exclude<AutoTagProfile, 'general'> {
  if (profile && profile !== 'general') return profile;
  const ext = fileExtension.replace(/^\./, '').toLowerCase();
  if (ext === 'rfa' || ext === 'rft') return 'families';
  if (ext === 'pat' || ext === 'bhx') return 'materials_hatches';
  if (ext === 'pdf' || ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return 'documents';
  if (ext === 'rvt' || ext === 'rte' || ext === 'dwg' || ext === 'dxf' || ext === 'dwf' || ext === 'dwfx') {
    return 'details';
  }
  return 'details';
}

function normalizeVendorFromText(text: string, vendors: AecTaxonomyRule[]): string | null {
  if (!text) return null;
  for (const v of vendors) {
    if (matchTaxonomyRule(text, v)) return v.canonical;
  }
  return null;
}

function extractDomainFromText(text: string): string | null {
  if (!text) return null;
  const m = text.match(/(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|us|ca|de|co))/i);
  return m ? m[1].toLowerCase() : null;
}

export function normalizeSeparators(s: string): string {
  return s.replace(/[_\-.]+/g, ' ');
}

export function computeTaxonomyAutoTags(input: {
  filePath: string;
  displayName: string;
  fileExtension: string;
  folderSegments?: string[];
  metadata: ContentMetadata;
  profile?: AutoTagProfile;
  taxonomy: AecTaxonomyConfig;
  extraMaterialValues?: string[];
}): { taxonomyTags: Record<string, string[]>; needsClassification: boolean } {
  const { metadata, taxonomy } = input;
  const ext = input.fileExtension.replace(/^\./, '').toLowerCase();
  const effectiveProfile = resolveEffectiveProfile(input.profile, ext);

  if (effectiveProfile === 'off') {
    return { taxonomyTags: {}, needsClassification: false };
  }

  const tags: Record<string, string[]> = {};
  const addTag = (key: string, val: string | undefined | null) => {
    const clean = String(val ?? '').trim();
    if (!clean) return;
    if (!tags[key]) tags[key] = [];
    if (!tags[key].some((v) => v.toLowerCase() === clean.toLowerCase())) {
      tags[key].push(clean);
    }
  };

  const parentFolder = input.folderSegments && input.folderSegments.length > 0
    ? input.folderSegments.join(' ')
    : path.basename(path.dirname(input.filePath || ''));

  const nameContext = normalizeSeparators(`${input.displayName} ${parentFolder}`);
  let rawText = metadata.extractedText ?? '';
  // Guardrail #2: Documents / Cut Sheets strictly cap extracted text to first ~2,000 chars (Page 1)
  if (effectiveProfile === 'documents' && rawText.length > 2000) {
    rawText = rawText.slice(0, 2000);
  }

  // Guardrail #3: Strip cross-references & negative mentions from body text before rule matching
  const cleanedBody = stripIgnoredPhrases(rawText, taxonomy.ignorePhrases);
  const combinedForMatch = [
    nameContext,
    cleanedBody,
    metadata.revitDescription ?? '',
    metadata.revitSheetName ?? '',
    metadata.revitFamily ?? '',
    metadata.patDescription ?? '',
  ]
    .filter(Boolean)
    .join('\n');

  // --- Manufacturer Resolution Order ---
  // 1. Explicit revitManufacturer (normalized through vendors dict)
  // 2. URL domain match in revitUrl or extractedText
  // 3. Vendor name / product-line alias match in filename, parent folder, and cleaned text
  if (metadata.revitManufacturer) {
    const norm = normalizeVendorFromText(metadata.revitManufacturer, taxonomy.vendors);
    addTag('Manufacturer', norm ?? metadata.revitManufacturer);
  } else {
    let matchedVendor: string | null = null;
    if (metadata.revitUrl) {
      const domain = extractDomainFromText(metadata.revitUrl);
      if (domain) matchedVendor = normalizeVendorFromText(domain, taxonomy.vendors);
    }
    if (!matchedVendor && rawText) {
      const domainInText = extractDomainFromText(rawText);
      if (domainInText) matchedVendor = normalizeVendorFromText(domainInText, taxonomy.vendors);
    }
    if (!matchedVendor) {
      matchedVendor = normalizeVendorFromText(nameContext, taxonomy.vendors);
    }
    if (!matchedVendor && cleanedBody) {
      matchedVendor = normalizeVendorFromText(cleanedBody, taxonomy.vendors);
    }
    if (matchedVendor) addTag('Manufacturer', matchedVendor);
  }

  // --- Material / Finish ---
  const filteredExtraMats = filterStoplistMaterials(
    input.extraMaterialValues ?? [],
    taxonomy.materialStoplist
  );
  const matText = [combinedForMatch, filteredExtraMats.join('\n')].filter(Boolean).join('\n');
  const matchedMaterials: string[] = [];
  for (const rule of taxonomy.materials) {
    if (matchTaxonomyRule(matText, rule)) {
      addTag('Material / Finish', rule.canonical);
      matchedMaterials.push(rule.canonical);
    }
  }

  // --- Profile-Specific Rules ---
  if (effectiveProfile === 'details') {
    for (const rule of taxonomy.systems) {
      if (matchTaxonomyRule(combinedForMatch, rule)) addTag('System', rule.canonical);
    }
    for (const rule of taxonomy.conditions) {
      if (matchTaxonomyRule(combinedForMatch, rule)) addTag('Condition', rule.canonical);
    }
    // 2+ distinct finish materials => Condition: Material Transition
    if (matchedMaterials.length >= 2) {
      addTag('Condition', 'Material Transition');
    }
    for (const rule of taxonomy.attributes) {
      if (matchTaxonomyRule(combinedForMatch, rule)) addTag('Attributes', rule.canonical);
    }
  } else if (effectiveProfile === 'families') {
    // Guardrail #1: Families prioritize Category, Manufacturer, Material, Host, Attributes
    // and intentionally skip detail-only System/Condition rules on family descriptions
    const rawCat = metadata.revitRawCategory || metadata.revitCategory;
    const normCat = normalizeRevitCategory(rawCat, {
      fileExtension: ext,
      filePath: input.filePath,
      customMap: taxonomy.revitCategoryMap,
    });
    if (normCat) addTag('Revit Category', normCat);
    if (metadata.revitHostType) addTag('Host / Placement', metadata.revitHostType);
    for (const rule of taxonomy.attributes) {
      if (matchTaxonomyRule(combinedForMatch, rule)) addTag('Attributes', rule.canonical);
    }
    if (metadata.revitDesignDimension) {
      addTag('Attributes', metadata.revitDesignDimension.toUpperCase());
    }
  } else if (effectiveProfile === 'documents') {
    for (const rule of taxonomy.systems) {
      if (matchTaxonomyRule(combinedForMatch, rule)) addTag('System', rule.canonical);
    }
  }
  if (ext === 'rvt' && isSystemFamilyRvt(input.filePath)) {
    addTag('Revit Category', 'System Families');
  }
  // 'materials_hatches' keeps Manufacturer + Material / Finish only

  const hasMaterial = Boolean(tags['Material / Finish']?.length);
  const hasVendor = Boolean(tags['Manufacturer']?.length);
  const needsClassification =
    (effectiveProfile === 'details' || effectiveProfile === 'families') &&
    !hasMaterial &&
    !hasVendor;

  return {
    taxonomyTags: normalizeTags(tags),
    needsClassification,
  };
}

/**
 * Guardrail #4: Merges fresh auto-tags into existing item tags while:
 * - Never resurrecting tags recorded in suppressedAutoTags
 * - Preserving all manually added tags (tags present in existingTags but not in existingAutoApplied)
 * - Cleanly replacing stale auto-applied tags with fresh newAutoTags
 */
export function applyAutoTagsWithSuppression(
  existingTags: Record<string, string[]> | undefined,
  existingAutoApplied: Record<string, string[]> | undefined,
  suppressedAutoTags: Record<string, string[]> | undefined,
  newAutoTags: Record<string, string[]>
): { mergedTags: Record<string, string[]>; appliedAutoTags: Record<string, string[]> } {
  const prevAutoLower = new Map<string, Set<string>>();
  for (const [k, vals] of Object.entries(existingAutoApplied ?? {})) {
    prevAutoLower.set(k.toLowerCase(), new Set(vals.map((v) => v.toLowerCase())));
  }

  const suppressedLower = new Map<string, Set<string>>();
  for (const [k, vals] of Object.entries(suppressedAutoTags ?? {})) {
    suppressedLower.set(k.toLowerCase(), new Set(vals.map((v) => v.toLowerCase())));
  }

  const merged: Record<string, string[]> = {};
  const applied: Record<string, string[]> = {};

  // 1. Preserve manual tags (anything in existingTags that was NOT previously auto-applied)
  for (const [k, vals] of Object.entries(existingTags ?? {})) {
    const kLow = k.toLowerCase();
    const autoSet = prevAutoLower.get(kLow);
    for (const v of vals) {
      if (autoSet && autoSet.has(v.toLowerCase())) continue;
      if (!merged[k]) merged[k] = [];
      merged[k].push(v);
    }
  }

  // 2. Apply fresh auto-tags unless suppressed
  for (const [k, vals] of Object.entries(newAutoTags)) {
    const kLow = k.toLowerCase();
    const supSet = suppressedLower.get(kLow);
    for (const v of vals) {
      if (supSet && supSet.has(v.toLowerCase())) continue;
      if (!applied[k]) applied[k] = [];
      applied[k].push(v);
      if (!merged[k]) merged[k] = [];
      merged[k].push(v);
    }
  }

  return {
    mergedTags: normalizeTags(merged),
    appliedAutoTags: normalizeTags(applied),
  };
}
