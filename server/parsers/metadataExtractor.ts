import fs from 'node:fs';
import path from 'node:path';
import type {
  AecTaxonomyConfig,
  AutoTagProfile,
  ContentMetadata,
  ThumbnailSource,
} from '../../src/types/catalog.js';
import type { CatalogStore } from '../store/catalogStore.js';
import { computeTaxonomyAutoTags, loadDefaultTaxonomy } from './aecTaxonomy.js';
import { isSystemFamilyRvt, normalizeRevitCategory } from './revitCategoryNormalizer.js';
import {
  parseDwfFile,
  parseDxfFile,
  parseOlePreviewFile,
  parsePsdFile,
  parseRpcFile,
  parseUrlShortcutFile,
} from './availFormats.js';
import { parseDwgFile } from './dwgParser.js';
import { extractOfficeThumbnail } from './officeParser.js';
import { parseBhxFile, parsePatFile } from './patParser.js';
import {
  parseDynamoSidecarJson,
  parseRevitFile,
  parseTypeCatalogTxt,
} from './revitParser.js';
import { parseRhinoFile } from './rhinoParser.js';
import { parseSkpFile } from './skpParser.js';
import { rasterizeToJpeg } from '../services/thumbnailService.js';
import { fetchUrlMetadata } from '../services/urlMetadata.js';

const SIDECAR_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jpe', '.png', '.tif', '.tiff', '.bmp', '.webp', '.tga']);
const NATIVE_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jpe', '.png', '.webp', '.tif', '.tiff', '.bmp', '.gif', '.svg', '.tga']);
const REVIT_EXTS = new Set(['rvt', 'rfa', 'rte', 'rft']);
const OFFICE_EXTS = new Set(['docx', 'xlsx', 'pptx']);
const OLE_PREVIEW_EXTS = new Set(['max', 'dgn', 'cel']);

export interface ExtractOptions {
  profile?: AutoTagProfile;
  taxonomy?: AecTaxonomyConfig;
  folderSegments?: string[];
  existingMeta?: ContentMetadata;
  runOcr?: boolean;
  skipThumbnail?: boolean;
}

export interface ExtractedAssetInfo {
  metadata: ContentMetadata;
  autoTags: Record<string, string[]>;
  thumbnailId: string | null;
  thumbnailSource: ThumbnailSource;
  thumbnailNeedsReview: boolean;
}

export function findSidecarFiles(filePath: string): { imageSidecar?: string; pdfSidecar?: string } {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const stem = path.basename(filePath, ext).toLowerCase();

  const candidateDirs = [dir, path.join(dir, 'Thumbnails'), path.join(dir, '.thumbs')];
  let imageSidecar: string | undefined;
  let pdfSidecar: string | undefined;

  for (const d of candidateDirs) {
    if (!fs.existsSync(d)) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(d);
    } catch {
      continue;
    }

    for (const name of entries) {
      const fExt = path.extname(name).toLowerCase();
      const fStem = path.basename(name, path.extname(name)).toLowerCase();
      if (fStem !== stem) continue;
      const full = path.join(d, name);
      if (full === filePath) continue;

      if (!imageSidecar && SIDECAR_IMAGE_EXTS.has(fExt)) {
        imageSidecar = full;
      } else if (!pdfSidecar && fExt === '.pdf' && ext.toLowerCase() !== '.pdf') {
        pdfSidecar = full;
      }
    }
    if (imageSidecar) break;
  }

  return { imageSidecar, pdfSidecar };
}

export async function extractMetadataAndThumbnail(
  filePath: string,
  store: CatalogStore,
  options?: ExtractOptions
): Promise<ExtractedAssetInfo> {
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  const displayName = path.basename(filePath, path.extname(filePath));
  let metadata: ContentMetadata = {};
  let embeddedPreview: Buffer | null = null;
  let extraMaterials: string[] = [];

  let baseSig = '';
  try {
    const st = fs.statSync(filePath);
    baseSig = `${st.size}:${st.mtime.toISOString()}`;
  } catch {
    baseSig = '';
  }

  // 1. Format-specific metadata + embedded preview extraction
  try {
    if (REVIT_EXTS.has(ext)) {
      const res = parseRevitFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
      if (res.extraMaterials && res.extraMaterials.length > 0) {
        extraMaterials.push(...res.extraMaterials);
      }

      // Check optional <stem>.txt Type Catalog sidecar for .rfa
      if (ext === 'rfa') {
        const tc = parseTypeCatalogTxt(filePath);
        if (tc) {
          if (tc.manufacturer && !metadata.revitManufacturer) metadata.revitManufacturer = tc.manufacturer;
          if (tc.model && !metadata.revitModel) metadata.revitModel = tc.model;
          if (tc.description && !metadata.revitDescription) metadata.revitDescription = tc.description;
          if (tc.revitTypes.length > 0) {
            metadata.revitTypes = Array.from(new Set([...(metadata.revitTypes ?? []), ...tc.revitTypes]));
          }
          if (tc.materials.length > 0) extraMaterials.push(...tc.materials);
          const combinedText = [metadata.extractedText, tc.extractedText].filter(Boolean).join('\n').slice(0, 16384);
          if (combinedText) {
            metadata.extractedText = combinedText;
            metadata.extractedTextSource = metadata.extractedTextSource ?? 'type_catalog';
          }
          if (tc.mtimeMs) baseSig = `${baseSig}|tc:${Math.round(tc.mtimeMs)}`;
        }
      }
    } else if (ext === 'dwg') {
      const res = parseDwgFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'dxf') {
      const res = parseDxfFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'skp') {
      const res = parseSkpFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === '3dm') {
      const res = parseRhinoFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'pat') {
      const res = parsePatFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'bhx') {
      const res = parseBhxFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'dwf' || ext === 'dwfx') {
      const res = parseDwfFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'psd' || ext === 'psb') {
      const res = parsePsdFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (OLE_PREVIEW_EXTS.has(ext)) {
      const res = parseOlePreviewFile(filePath, ext);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'rpc') {
      const res = parseRpcFile(filePath);
      metadata = { ...metadata, ...res.metadata };
      embeddedPreview = res.previewImageBuffer;
    } else if (ext === 'url') {
      const parsedUrl = parseUrlShortcutFile(filePath);
      if (parsedUrl.targetUrl) {
        metadata.targetUrl = parsedUrl.targetUrl;
        try {
          const urlMeta = await fetchUrlMetadata(parsedUrl.targetUrl);
          if (urlMeta.title) metadata.urlTitle = urlMeta.title;
          if (urlMeta.faviconUrl) metadata.faviconUrl = urlMeta.faviconUrl;
        } catch {
          // ignore network errors during offline indexing
        }
      }
    } else if (OFFICE_EXTS.has(ext)) {
      embeddedPreview = extractOfficeThumbnail(filePath);
    }
  } catch {
    // Non-fatal: still index file cleanly with fallback metadata
  }

  // Tier 1 Detail/Family Sidecar: <stem>.uclassets.json (from Dynamo export script)
  const dynamoSidecar = parseDynamoSidecarJson(filePath);
  if (dynamoSidecar) {
    if (dynamoSidecar.revitCategory && !metadata.revitCategory) {
      metadata.revitCategory = dynamoSidecar.revitCategory;
    }
    if (dynamoSidecar.revitHostType && !metadata.revitHostType) {
      metadata.revitHostType = dynamoSidecar.revitHostType;
    }
    if (dynamoSidecar.revitTypes && dynamoSidecar.revitTypes.length > 0) {
      metadata.revitTypes = Array.from(new Set([...(metadata.revitTypes ?? []), ...dynamoSidecar.revitTypes]));
    }
    if (dynamoSidecar.materials.length > 0) {
      extraMaterials.push(...dynamoSidecar.materials);
    }
    const mergedText = [dynamoSidecar.extractedText, metadata.extractedText]
      .filter(Boolean)
      .join('\n')
      .slice(0, 16384);
    if (mergedText) {
      metadata.extractedText = mergedText;
      metadata.extractedTextSource = 'dynamo_sidecar';
    }
    if (dynamoSidecar.mtimeMs) {
      baseSig = `${baseSig}|dyn:${Math.round(dynamoSidecar.mtimeMs)}`;
    }
  }

  // Canonical hierarchical Revit Category normalization (families only + System Families .rvt)
  if (ext === 'rfa' || ext === 'rft') {
    const rawCat = metadata.revitRawCategory || metadata.revitCategory;
    if (rawCat) {
      const normCat = normalizeRevitCategory(rawCat, {
        fileExtension: ext,
        filePath,
        customMap: options?.taxonomy?.revitCategoryMap,
      });
      if (normCat && normCat !== rawCat) {
        metadata.revitRawCategory = rawCat;
        metadata.revitCategory = normCat;
      } else if (normCat) {
        metadata.revitCategory = normCat;
      }
    }
  } else if (ext === 'rvt') {
    if (isSystemFamilyRvt(filePath)) {
      metadata.revitCategory = 'System Families';
    } else {
      delete metadata.revitCategory;
      delete metadata.revitRawCategory;
    }
  } else if (metadata.revitCategory) {
    delete metadata.revitCategory;
    delete metadata.revitRawCategory;
  }

  // Reuse cached extractedText (e.g., from PDF Page 1 or Windows OCR) if signature still matches
  if (
    !metadata.extractedText &&
    options?.existingMeta?.extractedText &&
    options.existingMeta.extractedTextSignature === baseSig
  ) {
    metadata.extractedText = options.existingMeta.extractedText;
    metadata.extractedTextSource = options.existingMeta.extractedTextSource;
  }
  if (baseSig) {
    metadata.extractedTextSignature = baseSig;
  }
  if (metadata.extractedText && metadata.extractedText.length > 16384) {
    metadata.extractedText = metadata.extractedText.slice(0, 16384);
  }

  // 2. Build compatibility auto-tags
  const autoTags: Record<string, string[]> = {};
  if (ext) {
    autoTags['File Type'] = [ext.toUpperCase()];
  }
  if (metadata.revitVersion) autoTags['Revit Version'] = [metadata.revitVersion];
  if (metadata.revitFamily) autoTags['Revit Family'] = [metadata.revitFamily];
  if (metadata.revitType) autoTags['Revit Type'] = [metadata.revitType];
  if (metadata.revitClassification) autoTags['Classification'] = [metadata.revitClassification];
  if (metadata.revitSheetNumber) autoTags['Sheet Number'] = [metadata.revitSheetNumber];
  if (metadata.dwgVersion) autoTags['AutoCAD Version'] = [metadata.dwgVersion];
  if (metadata.skpVersion) autoTags['SketchUp Version'] = [metadata.skpVersion];
  if (metadata.rhinoVersion) autoTags['Rhino Version'] = [metadata.rhinoVersion];
  if (metadata.patType && metadata.patType !== 'UNKNOWN') {
    autoTags['Pattern Type'] = [metadata.patType === 'MODEL' ? 'Model' : 'Drafting'];
  }
  if (metadata.patUnits && metadata.patUnits !== 'UNKNOWN') {
    autoTags['Pattern Units'] = [metadata.patUnits === 'MM' ? 'Metric (mm)' : 'Imperial (in)'];
  }
  if (metadata.patPatternCount && metadata.patPatternCount > 1) {
    autoTags['Multi-Pattern'] = ['Yes'];
  }
  if (metadata.formatVersion) {
    autoTags['Format'] = [metadata.formatVersion];
  }

  // 2b. Run AEC Taxonomy auto-tagging (strict canonical keys + guardrails)
  const taxonomy = options?.taxonomy ?? loadDefaultTaxonomy();
  const taxResult = computeTaxonomyAutoTags({
    filePath,
    displayName,
    fileExtension: ext,
    folderSegments: options?.folderSegments,
    metadata,
    profile: options?.profile ?? 'general',
    taxonomy,
    extraMaterialValues: extraMaterials,
  });
  metadata.needsClassification = taxResult.needsClassification;
  for (const [k, vals] of Object.entries(taxResult.taxonomyTags)) {
    if (!autoTags[k]) autoTags[k] = [];
    for (const v of vals) {
      if (!autoTags[k].some((ev) => ev.toLowerCase() === v.toLowerCase())) {
        autoTags[k].push(v);
      }
    }
  }

  // 3. 4-Tier JPEG Thumbnail Pipeline (skipped during fast re-tagging)
  let thumbnailId: string | null = null;
  let thumbnailSource: ThumbnailSource = 'fallback';
  let thumbnailNeedsReview = true;

  // Tier 1: Matching sidecar image or PDF
  const sidecars = findSidecarFiles(filePath);
  if (sidecars.imageSidecar) {
    metadata.sidecarPath = sidecars.imageSidecar;
  }
  if (sidecars.pdfSidecar && !metadata.sidecarPdfPath) {
    metadata.sidecarPdfPath = sidecars.pdfSidecar;
  }

  if (!options?.skipThumbnail) {
    if (sidecars.imageSidecar) {
      try {
        const raw = fs.readFileSync(sidecars.imageSidecar);
        const rast = await rasterizeToJpeg(raw, path.extname(sidecars.imageSidecar));
        thumbnailId = store.saveThumbJpeg(rast.jpegBuffer);
        thumbnailSource = 'sidecar';
        thumbnailNeedsReview = rast.lowDetail;
      } catch {
        // fall through to Tier 2
      }
    }

    // Tier 2: Native image OR embedded binary preview
    if (!thumbnailId) {
      if (NATIVE_IMAGE_EXTS.has(`.${ext}`)) {
        try {
          const raw = fs.readFileSync(filePath);
          const rast = await rasterizeToJpeg(raw, ext);
          thumbnailId = store.saveThumbJpeg(rast.jpegBuffer);
          thumbnailSource = 'embedded';
          thumbnailNeedsReview = rast.lowDetail;
        } catch {
          // fall through
        }
      } else if (embeddedPreview) {
        try {
          const rast = await rasterizeToJpeg(embeddedPreview);
          thumbnailId = store.saveThumbJpeg(rast.jpegBuffer);
          thumbnailSource = 'embedded';
          thumbnailNeedsReview = rast.lowDetail;
        } catch {
          // fall through
        }
      }
    }

    // Mark PDF items (or items with a PDF sidecar and no image thumb) for client pdfjs-dist rendering
    if (!thumbnailId) {
      if (ext === 'pdf') {
        metadata.needsPdfThumb = true;
      } else if (sidecars.pdfSidecar) {
        metadata.sidecarPdfPath = sidecars.pdfSidecar;
        metadata.needsPdfThumb = true;
      }
    }
  }

  return {
    metadata,
    autoTags,
    thumbnailId,
    thumbnailSource,
    thumbnailNeedsReview,
  };
}
