import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  ContentItem,
  ConvertPortableResult,
  ConvertPortableSampleChange,
  DiscoveredFileEntry,
  DiscoverResult,
  FolderTagMode,
  ItemStatus,
  PathReplacePreviewRow,
  ScanOptions,
  ScanResult,
  StreamRuleReplacePreviewRow,
} from '../../src/types/catalog.js';
import { applyAutoTagsWithSuppression, loadTaxonomy } from '../parsers/aecTaxonomy.js';
import { extractMetadataAndThumbnail } from '../parsers/metadataExtractor.js';
import type { CatalogStore } from '../store/catalogStore.js';
import { normalizeTags } from '../store/stateReducer.js';
import {
  isPortableToken,
  resolveMappedDriveToUnc,
  resolvePortablePath,
  toPortablePath,
} from '../utils/pathPortability.js';

const AEC_PRIMARY_EXTS = new Set([
  '.rvt', '.rfa', '.rte', '.rft',
  '.dwg', '.dxf', '.dwf', '.dwfx',
  '.skp', '.3dm', '.ifc',
  '.pat', '.bhx',
  '.dgn', '.cel', '.max', '.rpc',
]);
const SIDECAR_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.jpe', '.png', '.tif', '.tiff', '.bmp', '.webp', '.tga']);
const REVIT_BACKUP_RE = /\.\d{4}\.(rvt|rfa|rte|rft)$/i;

export function normalizeComparePath(p: string): string {
  return p.trim().replace(/[\\/]+/g, '\\').toLowerCase();
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/\\\\]*')
    .replace(/\?/g, '[^/\\\\]')
    .replace(/::DOUBLE_STAR::/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

function shouldIncludeFile(
  fileName: string,
  relPath: string,
  includeGlobs?: string[],
  excludeGlobs?: string[]
): boolean {
  if (REVIT_BACKUP_RE.test(fileName)) return false;
  if (fileName.startsWith('~$') || fileName === 'Thumbs.db' || fileName === '.DS_Store') return false;

  if (excludeGlobs && excludeGlobs.length > 0) {
    for (const g of excludeGlobs) {
      if (!g.trim()) continue;
      const re = globToRegex(g);
      if (re.test(fileName) || re.test(relPath)) return false;
    }
  }

  if (includeGlobs && includeGlobs.length > 0) {
    const valid = includeGlobs.map((g) => g.trim()).filter(Boolean);
    if (valid.length > 0) {
      return valid.some((g) => {
        const re = globToRegex(g);
        return re.test(fileName) || re.test(relPath);
      });
    }
  }

  return true;
}

function isRevitTypeCatalogTxt(fullPath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead <= 0) return false;
    const head = buf.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
    const firstLine = head.split(/\r?\n/)[0] ?? '';
    return firstLine.includes('##');
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function discoverIndexableFiles(options: {
  paths: string[];
  includeGlobs?: string[];
  excludeGlobs?: string[];
}): DiscoverResult {
  const entries: DiscoveredFileEntry[] = [];
  const errors: string[] = [];
  let subfolderCount = 0;
  let skippedBackups = 0;

  for (const rawPath of options.paths ?? []) {
    const trimmed = resolveMappedDriveToUnc(rawPath.trim().replace(/^"+|"+$/g, ''));
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);

    if (!fs.existsSync(resolved)) {
      errors.push(`Path not found: ${trimmed}`);
      continue;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(resolved);
    } catch (err) {
      errors.push(`Cannot stat ${resolved}: ${String(err)}`);
      continue;
    }

    if (st.isFile()) {
      const fileName = path.basename(resolved);
      if (REVIT_BACKUP_RE.test(fileName)) {
        skippedBackups += 1;
      } else if (shouldIncludeFile(fileName, fileName, options.includeGlobs, options.excludeGlobs)) {
        entries.push({ filePath: resolved, relSegments: [] });
      }
      continue;
    }

    if (!st.isDirectory()) continue;

    const rootName = path.basename(resolved) || resolved;
    const queue: Array<{ dir: string; segs: string[] }> = [{ dir: resolved, segs: [] }];

    while (queue.length > 0) {
      const node = queue.shift()!;
      const curDir = node.dir;
      const segs = node.segs;

      let dirEntries: fs.Dirent[];
      try {
        dirEntries = fs.readdirSync(curDir, { withFileTypes: true });
      } catch (err) {
        errors.push(`Cannot read folder ${curDir}: ${String(err)}`);
        continue;
      }

      const isCatalogRoot = fs.existsSync(path.join(curDir, 'catalog.meta.json'));

      // Track primary AEC stems in this folder to avoid indexing companion sidecar images / type catalogs as duplicate cards
      const aecStemsInDir = new Set<string>();
      const rfaStemsInDir = new Set<string>();
      for (const ent of dirEntries) {
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        const stLow = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
        if (AEC_PRIMARY_EXTS.has(ext)) {
          aecStemsInDir.add(stLow);
        }
        if (ext === '.rfa') {
          rfaStemsInDir.add(stLow);
        }
      }

      for (const ent of dirEntries) {
        if (ent.name.startsWith('.uclassets')) continue;
        const full = path.join(curDir, ent.name);
        const low = ent.name.toLowerCase();

        if (ent.isDirectory()) {
          if (low === 'thumbnails' || low === '.thumbs') continue;
          if (isCatalogRoot && (low === 'ops' || low === 'thumbs' || low === 'locks' || low === 'channels' || low === 'search-text')) continue;
          subfolderCount += 1;
          queue.push({ dir: full, segs: [...segs, ent.name] });
        } else if (ent.isFile()) {
          if (
            low.endsWith('.uclassets.json') ||
            low === 'uclassets-metadata.json' ||
            low === 'uclassets-metadata.json.tmp' ||
            low === '_uclassets_export_log.txt'
          ) {
            continue;
          }
          if (isCatalogRoot && (low === 'catalog.meta.json' || low === 'snapshot.json' || low === 'manifest.json' || low === 'aec-taxonomy.json')) continue;
          if (REVIT_BACKUP_RE.test(ent.name)) {
            skippedBackups += 1;
            continue;
          }
          const ext = path.extname(ent.name).toLowerCase();
          const stem = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
          if (SIDECAR_IMAGE_EXTS.has(ext) && aecStemsInDir.has(stem)) {
            continue;
          }
          if (ext === '.txt' && rfaStemsInDir.has(stem) && isRevitTypeCatalogTxt(full)) {
            continue;
          }
          const rel = segs.length > 0 ? `${segs.join('/')}/${ent.name}` : ent.name;
          if (shouldIncludeFile(ent.name, rel, options.includeGlobs, options.excludeGlobs)) {
            entries.push({ filePath: full, relSegments: [rootName, ...segs] });
          }
        }
      }
    }
  }

  return {
    entries,
    totalFiles: entries.length,
    subfolderCount,
    skippedBackups,
    errors,
  };
}

function buildFolderTags(
  relSegments: string[],
  mode: FolderTagMode,
  depthKeyMap: string[]
): Record<string, string[]> {
  if (mode === 'none' || relSegments.length === 0) return {};
  if (mode === 'depth_map') {
    const out: Record<string, string[]> = {};
    // Strip the top root folder if depthMap corresponds to subfolders inside root, or map from subfolder[1..]
    const subSegs = relSegments.length > 1 ? relSegments.slice(1) : relSegments;
    subSegs.forEach((seg, idx) => {
      const key = depthKeyMap[idx]?.trim() || 'Folder';
      if (!out[key]) out[key] = [];
      if (!out[key].includes(seg)) out[key].push(seg);
    });
    return out;
  }
  // Default 'folder_key': capture folder segments under 'Folder'
  const subSegs = relSegments.length > 1 ? relSegments.slice(1) : relSegments;
  return subSegs.length > 0 ? { Folder: subSegs } : {};
}

function mergeTagMaps(...maps: Array<Record<string, string[]> | undefined>): Record<string, string[]> {
  const combined: Record<string, string[]> = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [k, vals] of Object.entries(map)) {
      if (!combined[k]) combined[k] = [];
      combined[k].push(...vals);
    }
  }
  return normalizeTags(combined);
}

export async function indexPathsIntoChannel(
  store: CatalogStore,
  options: ScanOptions
): Promise<ScanResult> {
  store.sync();
  const state = store.getState();
  if (!state.channels[options.channelId]) {
    throw new Error(`Channel not found: ${options.channelId}`);
  }

  const channel = state.channels[options.channelId];
  const channelProfile = channel.autoTagProfile ?? 'general';
  const { taxonomy: activeTaxonomy } = loadTaxonomy(store.getStatus().catalogPath);

  const mode: FolderTagMode = options.folderTagMode ?? 'folder_key';
  const depthMap = options.depthKeyMap ?? [];
  const skipDuplicates = options.skipDuplicates !== false;

  const existingByPath = new Map<string, ContentItem>();
  for (const item of Object.values(state.items)) {
    if (item.channelId === options.channelId && item.itemType === 'file') {
      existingByPath.set(normalizeComparePath(item.filePath), item);
    }
  }

  let candidates: DiscoveredFileEntry[] = [];
  let errors: string[] = [];

  if (Array.isArray(options.discoveredEntries)) {
    candidates = options.discoveredEntries.filter((e) => Boolean(e?.filePath));
  } else {
    const discovered = discoverIndexableFiles({
      paths: options.paths,
      includeGlobs: options.includeGlobs,
      excludeGlobs: options.excludeGlobs,
    });
    candidates = discovered.entries;
    errors = discovered.errors;
  }

  const workItems: Array<{
    cand: DiscoveredFileEntry;
    norm: string;
    existing: ContentItem | undefined;
  }> = [];
  let skippedDuplicates = 0;
  const seenNorm = new Set<string>();

  for (const cand of candidates) {
    const norm = normalizeComparePath(cand.filePath);
    const existing = existingByPath.get(norm);
    if ((existing && skipDuplicates && !options.updateExisting) || seenNorm.has(norm)) {
      skippedDuplicates += 1;
      continue;
    }
    seenNorm.add(norm);
    workItems.push({ cand, norm, existing });
  }

  const concurrency = Math.max(2, Math.min(8, workItems.length || 1));
  const results = new Array<{
    st: fs.Stats;
    extracted: Awaited<ReturnType<typeof extractMetadataAndThumbnail>>;
  } | null>(workItems.length).fill(null);
  let nextIdx = 0;

  const workerFn = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= workItems.length) break;
      const { cand, existing } = workItems[idx];
      let st: fs.Stats;
      try {
        st = fs.statSync(cand.filePath);
      } catch (err) {
        errors.push(`Cannot stat ${cand.filePath}: ${String(err)}`);
        continue;
      }
      const extracted = await extractMetadataAndThumbnail(cand.filePath, store, {
        profile: channelProfile,
        taxonomy: activeTaxonomy,
        folderSegments: cand.relSegments,
        existingMeta: existing?.metadata,
      });
      results[idx] = { st, extracted };
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => workerFn()));

  const toUpsert: ContentItem[] = [];
  let added = 0;
  let updated = 0;
  const now = new Date().toISOString();

  for (let idx = 0; idx < workItems.length; idx++) {
    const resItem = results[idx];
    if (!resItem) continue;
    const { cand, norm, existing } = workItems[idx];
    const { st, extracted } = resItem;
    const folderTags = buildFolderTags(cand.relSegments, mode, depthMap);
    const ext = path.extname(cand.filePath).replace(/^\./, '').toLowerCase();
    const displayName = path.basename(cand.filePath, path.extname(cand.filePath));
    const freshAutoTags = mergeTagMaps(folderTags, extracted.autoTags);

    if (existing) {
      const manualBase = mergeTagMaps(existing.tags, options.staticTags);
      const { mergedTags, appliedAutoTags } = applyAutoTagsWithSuppression(
        manualBase,
        existing.autoAppliedTags,
        existing.suppressedAutoTags,
        freshAutoTags
      );
      const nextItem: ContentItem = {
        ...existing,
        fileSize: st.size,
        fileModifiedAt: st.mtime.toISOString(),
        status: 'valid',
        thumbnailId: existing.thumbnailSource === 'custom' ? existing.thumbnailId : extracted.thumbnailId ?? existing.thumbnailId,
        thumbnailSource: existing.thumbnailSource === 'custom' ? 'custom' : extracted.thumbnailSource,
        thumbnailNeedsReview:
          existing.thumbnailSource === 'custom' ? false : extracted.thumbnailNeedsReview,
        tags: mergedTags,
        autoAppliedTags: appliedAutoTags,
        suppressedAutoTags: existing.suppressedAutoTags,
        metadata: { ...existing.metadata, ...extracted.metadata },
        updatedAt: now,
      };
      toUpsert.push(nextItem);
      updated += 1;
    } else {
      const { mergedTags, appliedAutoTags } = applyAutoTagsWithSuppression(
        options.staticTags,
        undefined,
        undefined,
        freshAutoTags
      );
      const item: ContentItem = {
        id: uuidv4(),
        channelId: options.channelId,
        displayName,
        filePath: cand.filePath,
        fileExtension: ext,
        fileSize: st.size,
        fileModifiedAt: st.mtime.toISOString(),
        itemType: 'file',
        thumbnailId: extracted.thumbnailId,
        thumbnailSource: extracted.thumbnailSource,
        thumbnailNeedsReview: extracted.thumbnailNeedsReview,
        status: 'valid',
        isFlagged: false,
        tags: mergedTags,
        autoAppliedTags: appliedAutoTags,
        metadata: extracted.metadata,
        createdAt: now,
        updatedAt: now,
      };
      toUpsert.push(item);
      existingByPath.set(norm, item);
      added += 1;
    }
  }

  // Write in chunks of 250 items per op so op files stay nimble
  const skipAutoCompact = Boolean(options.deferCompact);
  for (let i = 0; i < toUpsert.length; i += 250) {
    store.appendOp('ITEMS_UPSERT', { items: toUpsert.slice(i, i + 250) }, undefined, skipAutoCompact);
  }

  return {
    added,
    updated,
    skippedDuplicates,
    errors,
    items: toUpsert,
  };
}

export function verifyAllPaths(
  store: CatalogStore,
  channelId?: string
): { checked: number; brokenCount: number; repairedCount: number; changedIds: string[] } {
  store.sync();
  const state = store.getState();
  const updates: Array<{ itemId: string; status: ItemStatus }> = [];
  let checked = 0;
  let brokenCount = 0;
  let repairedCount = 0;

  for (const item of Object.values(state.items)) {
    if (item.itemType !== 'file') continue;
    if (channelId && item.channelId !== channelId) continue;
    checked += 1;
    const exists = fs.existsSync(item.filePath);
    const nextStatus: ItemStatus = exists ? 'valid' : 'broken_path';
    if (!exists) brokenCount += 1;
    if (item.status !== nextStatus) {
      if (item.status === 'broken_path' && nextStatus === 'valid') repairedCount += 1;
      updates.push({ itemId: item.id, status: nextStatus });
    }
  }

  if (updates.length > 0) {
    store.appendOp('STATUS_BULK_UPDATE', { updates });
  }

  return {
    checked,
    brokenCount,
    repairedCount,
    changedIds: updates.map((u) => u.itemId),
  };
}

function buildReplaceRegex(findStr: string, caseInsensitive = true): RegExp {
  const flags = caseInsensitive !== false ? 'gi' : 'g';
  const escaped = findStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, flags);
}

export function previewBulkPathReplaceDetailed(
  store: CatalogStore,
  params: { find: string; replace: string; caseInsensitive?: boolean; channelId?: string; onlyBroken?: boolean }
): {
  rows: PathReplacePreviewRow[];
  streamRuleMatches: StreamRuleReplacePreviewRow[];
  sidecarMatchCount: number;
} {
  store.sync();
  const state = store.getState();
  const findStr = params.find;
  if (!findStr) return { rows: [], streamRuleMatches: [], sidecarMatchCount: 0 };

  const re = buildReplaceRegex(findStr, params.caseInsensitive);
  const rows: PathReplacePreviewRow[] = [];
  let sidecarMatchCount = 0;

  for (const item of Object.values(state.items)) {
    if (item.itemType !== 'file') continue;
    if (params.channelId && item.channelId !== params.channelId) continue;
    if (params.onlyBroken && item.status !== 'broken_path') continue;

    re.lastIndex = 0;
    if (re.test(item.filePath)) {
      re.lastIndex = 0;
      const newPath = item.filePath.replace(re, params.replace);
      if (newPath !== item.filePath) {
        rows.push({
          itemId: item.id,
          channelId: item.channelId,
          displayName: item.displayName,
          oldPath: item.filePath,
          newPath,
          targetExistsOnDisk: fs.existsSync(newPath),
        });
      }
    }

    if (item.metadata?.sidecarPath) {
      re.lastIndex = 0;
      if (re.test(item.metadata.sidecarPath)) {
        re.lastIndex = 0;
        if (item.metadata.sidecarPath.replace(re, params.replace) !== item.metadata.sidecarPath) {
          sidecarMatchCount += 1;
        }
      }
    }
    if (item.metadata?.sidecarPdfPath) {
      re.lastIndex = 0;
      if (re.test(item.metadata.sidecarPdfPath)) {
        re.lastIndex = 0;
        if (item.metadata.sidecarPdfPath.replace(re, params.replace) !== item.metadata.sidecarPdfPath) {
          sidecarMatchCount += 1;
        }
      }
    }
  }

  const streamRuleMatches: StreamRuleReplacePreviewRow[] = [];
  for (const rule of Object.values(state.streamRules)) {
    if (!rule.rootPath) continue;
    if (params.channelId && rule.channelId !== params.channelId) continue;
    if (params.onlyBroken && fs.existsSync(rule.rootPath)) continue;
    re.lastIndex = 0;
    if (!re.test(rule.rootPath)) continue;
    re.lastIndex = 0;
    const newPath = rule.rootPath.replace(re, params.replace);
    if (newPath === rule.rootPath) continue;
    streamRuleMatches.push({
      ruleId: rule.id,
      channelId: rule.channelId,
      name: rule.name,
      oldPath: rule.rootPath,
      newPath,
      targetExistsOnDisk: fs.existsSync(newPath),
    });
  }

  return { rows, streamRuleMatches, sidecarMatchCount };
}

export function previewBulkPathReplace(
  store: CatalogStore,
  params: { find: string; replace: string; caseInsensitive?: boolean; channelId?: string; onlyBroken?: boolean }
): PathReplacePreviewRow[] {
  return previewBulkPathReplaceDetailed(store, params).rows;
}

export function applyBulkPathReplace(
  store: CatalogStore,
  params: { find: string; replace: string; caseInsensitive?: boolean; channelId?: string; onlyBroken?: boolean; itemIds?: string[] }
): { updatedCount: number; validCount: number; sidecarsUpdatedCount: number; streamRulesUpdatedCount: number } {
  const { rows, streamRuleMatches } = previewBulkPathReplaceDetailed(store, params);
  const filterSet = params.itemIds ? new Set(params.itemIds) : null;
  const selected = filterSet ? rows.filter((r) => filterSet.has(r.itemId)) : rows;
  const state = store.getState();

  const findStr = params.find;
  if (!findStr) {
    return { updatedCount: 0, validCount: 0, sidecarsUpdatedCount: 0, streamRulesUpdatedCount: 0 };
  }
  const re = buildReplaceRegex(findStr, params.caseInsensitive);

  let validCount = 0;
  let sidecarsUpdatedCount = 0;

  const updatesByItemId = new Map<
    string,
    { itemId: string; newPath?: string; status?: ItemStatus; sidecarPath?: string; sidecarPdfPath?: string }
  >();

  for (const r of selected) {
    if (r.targetExistsOnDisk) validCount += 1;
    updatesByItemId.set(r.itemId, {
      itemId: r.itemId,
      newPath: r.newPath,
      status: (r.targetExistsOnDisk ? 'valid' : 'broken_path') as ItemStatus,
    });
  }

  // Also rewrite matching sidecarPath / sidecarPdfPath on matching items
  for (const item of Object.values(state.items)) {
    if (item.itemType !== 'file') continue;
    if (params.channelId && item.channelId !== params.channelId) continue;
    if (filterSet && !filterSet.has(item.id)) continue;
    if (params.onlyBroken && item.status !== 'broken_path' && !updatesByItemId.has(item.id)) continue;

    let nextSidecar: string | undefined;
    let nextSidecarPdf: string | undefined;

    if (item.metadata?.sidecarPath) {
      re.lastIndex = 0;
      if (re.test(item.metadata.sidecarPath)) {
        re.lastIndex = 0;
        const replaced = item.metadata.sidecarPath.replace(re, params.replace);
        if (replaced !== item.metadata.sidecarPath) {
          nextSidecar = replaced;
          sidecarsUpdatedCount += 1;
        }
      }
    }
    if (item.metadata?.sidecarPdfPath) {
      re.lastIndex = 0;
      if (re.test(item.metadata.sidecarPdfPath)) {
        re.lastIndex = 0;
        const replaced = item.metadata.sidecarPdfPath.replace(re, params.replace);
        if (replaced !== item.metadata.sidecarPdfPath) {
          nextSidecarPdf = replaced;
          sidecarsUpdatedCount += 1;
        }
      }
    }

    if (nextSidecar !== undefined || nextSidecarPdf !== undefined) {
      const existingUpdate = updatesByItemId.get(item.id) ?? { itemId: item.id };
      if (nextSidecar !== undefined) existingUpdate.sidecarPath = nextSidecar;
      if (nextSidecarPdf !== undefined) existingUpdate.sidecarPdfPath = nextSidecarPdf;
      updatesByItemId.set(item.id, existingUpdate);
    }
  }

  const streamRuleUpdates = filterSet
    ? []
    : streamRuleMatches.map((m) => ({ ruleId: m.ruleId, rootPath: m.newPath }));

  const updates = Array.from(updatesByItemId.values());
  if (updates.length === 0 && streamRuleUpdates.length === 0) {
    return { updatedCount: 0, validCount: 0, sidecarsUpdatedCount: 0, streamRulesUpdatedCount: 0 };
  }

  store.appendOp('PATHS_BULK_REPLACE', {
    updates,
    ...(streamRuleUpdates.length > 0 ? { streamRuleUpdates } : {}),
  });

  return {
    updatedCount: selected.length,
    validCount,
    sidecarsUpdatedCount,
    streamRulesUpdatedCount: streamRuleUpdates.length,
  };
}

export function convertCatalogToPortable(
  store: CatalogStore,
  options?: {
    dryRun?: boolean;
    allowSiblingFolders?: boolean;
    convertMappedToUnc?: boolean;
    compactAfter?: boolean;
  }
): ConvertPortableResult {
  store.sync();
  const status = store.getStatus();
  const catalogPath = status.catalogPath;
  if (!status.connected || !catalogPath) {
    throw new Error('No shared catalog is currently connected.');
  }

  const dryRun = Boolean(options?.dryRun);
  const allowSibling = Boolean(options?.allowSiblingFolders);
  const convertUnc = options?.convertMappedToUnc !== false;
  const compactAfter = options?.compactAfter !== false;

  const rawState = store.getRawState();
  const itemUpdates: Array<{
    itemId: string;
    newPath?: string;
    status?: ItemStatus;
    sidecarPath?: string;
    sidecarPdfPath?: string;
  }> = [];
  const streamRuleUpdates: Array<{ ruleId: string; rootPath: string }> = [];
  const sampleChanges: ConvertPortableSampleChange[] = [];

  let convertedItems = 0;
  let convertedSidecars = 0;
  let convertedStreamRules = 0;
  let uncConverted = 0;
  let alreadyPortable = 0;
  let externalAbsolute = 0;

  const convertOne = (rawPath: string): { next: string; becamePortable: boolean; becameUnc: boolean } => {
    if (!rawPath || isPortableToken(rawPath)) {
      return { next: rawPath, becamePortable: false, becameUnc: false };
    }
    const afterUnc = convertUnc ? resolveMappedDriveToUnc(rawPath) : rawPath;
    const becameUnc = afterUnc !== rawPath;
    const afterPortable = toPortablePath(afterUnc, catalogPath, allowSibling);
    const becamePortable = isPortableToken(afterPortable);
    return { next: afterPortable, becamePortable, becameUnc };
  };

  for (const item of Object.values(rawState.items)) {
    if (item.itemType !== 'file') continue;
    const update: {
      itemId: string;
      newPath?: string;
      status?: ItemStatus;
      sidecarPath?: string;
      sidecarPdfPath?: string;
    } = { itemId: item.id };
    let changed = false;

    if (isPortableToken(item.filePath)) {
      alreadyPortable += 1;
    } else {
      const res = convertOne(item.filePath);
      if (res.becameUnc) uncConverted += 1;
      if (res.next !== item.filePath) {
        update.newPath = res.next;
        const resolvedLive = resolvePortablePath(res.next, catalogPath);
        if (fs.existsSync(resolvedLive)) {
          update.status = 'valid';
        }
        changed = true;
        if (res.becamePortable) convertedItems += 1;
        else externalAbsolute += 1;
        if (sampleChanges.length < 15) {
          sampleChanges.push({
            kind: 'item',
            name: item.displayName,
            from: item.filePath,
            to: res.next,
          });
        }
      } else {
        externalAbsolute += 1;
      }
    }

    if (item.metadata?.sidecarPath && !isPortableToken(item.metadata.sidecarPath)) {
      const res = convertOne(item.metadata.sidecarPath);
      if (res.becameUnc) uncConverted += 1;
      if (res.next !== item.metadata.sidecarPath) {
        update.sidecarPath = res.next;
        changed = true;
        convertedSidecars += 1;
        if (sampleChanges.length < 15) {
          sampleChanges.push({
            kind: 'sidecar',
            name: `${item.displayName} (sidecar)`,
            from: item.metadata.sidecarPath,
            to: res.next,
          });
        }
      }
    }

    if (item.metadata?.sidecarPdfPath && !isPortableToken(item.metadata.sidecarPdfPath)) {
      const res = convertOne(item.metadata.sidecarPdfPath);
      if (res.becameUnc) uncConverted += 1;
      if (res.next !== item.metadata.sidecarPdfPath) {
        update.sidecarPdfPath = res.next;
        changed = true;
        convertedSidecars += 1;
        if (sampleChanges.length < 15) {
          sampleChanges.push({
            kind: 'sidecar',
            name: `${item.displayName} (PDF sidecar)`,
            from: item.metadata.sidecarPdfPath,
            to: res.next,
          });
        }
      }
    }

    if (changed) itemUpdates.push(update);
  }

  for (const rule of Object.values(rawState.streamRules)) {
    if (!rule.rootPath || isPortableToken(rule.rootPath)) continue;
    const res = convertOne(rule.rootPath);
    if (res.becameUnc) uncConverted += 1;
    if (res.next !== rule.rootPath) {
      streamRuleUpdates.push({ ruleId: rule.id, rootPath: res.next });
      convertedStreamRules += 1;
      if (sampleChanges.length < 15) {
        sampleChanges.push({
          kind: 'streamRule',
          name: rule.name || rule.id,
          from: rule.rootPath,
          to: res.next,
        });
      }
    }
  }

  let compacted = false;
  if (!dryRun && (itemUpdates.length > 0 || streamRuleUpdates.length > 0)) {
    store.appendOp('PATHS_BULK_REPLACE', {
      updates: itemUpdates,
      ...(streamRuleUpdates.length > 0 ? { streamRuleUpdates } : {}),
    });
    if (compactAfter) {
      const c = store.compact(true);
      compacted = c.compacted;
    }
  }

  return {
    dryRun,
    convertedItems,
    convertedSidecars,
    convertedStreamRules,
    uncConverted,
    alreadyPortable,
    externalAbsolute,
    compacted,
    sampleChanges,
  };
}

