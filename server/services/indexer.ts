import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  ContentItem,
  FolderTagMode,
  ItemStatus,
  PathReplacePreviewRow,
  ScanOptions,
  ScanResult,
} from '../../src/types/catalog.js';
import { extractMetadataAndThumbnail } from '../parsers/metadataExtractor.js';
import type { CatalogStore } from '../store/catalogStore.js';
import { normalizeTags } from '../store/stateReducer.js';

const AEC_PRIMARY_EXTS = new Set(['.rvt', '.rfa', '.rte', '.rft', '.dwg', '.dxf', '.skp', '.3dm', '.ifc']);
const SIDECAR_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.bmp', '.webp']);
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

function collectFilesFromRoot(
  rootInput: string,
  includeGlobs?: string[],
  excludeGlobs?: string[]
): Array<{ filePath: string; relSegments: string[] }> {
  const resolved = path.resolve(rootInput);
  if (!fs.existsSync(resolved)) return [];
  const st = fs.statSync(resolved);
  if (st.isFile()) {
    const fileName = path.basename(resolved);
    if (!shouldIncludeFile(fileName, fileName, includeGlobs, excludeGlobs)) return [];
    return [{ filePath: resolved, relSegments: [] }];
  }
  if (!st.isDirectory()) return [];

  const collected: Array<{ filePath: string; relSegments: string[] }> = [];
  const rootName = path.basename(resolved);

  function walk(dir: string, segs: string[]): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // Track primary AEC stems in this folder to avoid indexing companion sidecar images as duplicate cards
    const aecStemsInDir = new Set<string>();
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (AEC_PRIMARY_EXTS.has(ext)) {
        aecStemsInDir.add(path.basename(ent.name, path.extname(ent.name)).toLowerCase());
      }
    }

    const dirNameLower = path.basename(dir).toLowerCase();
    const isThumbSubdir = dirNameLower === 'thumbnails' || dirNameLower === '.thumbs';
    if (isThumbSubdir) return;

    for (const ent of entries) {
      if (ent.name.startsWith('.uclassets')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, [...segs, ent.name]);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        const stem = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
        if (SIDECAR_IMAGE_EXTS.has(ext) && aecStemsInDir.has(stem)) {
          continue;
        }
        const rel = segs.length > 0 ? `${segs.join('/')}/${ent.name}` : ent.name;
        if (shouldIncludeFile(ent.name, rel, includeGlobs, excludeGlobs)) {
          collected.push({ filePath: full, relSegments: [rootName, ...segs] });
        }
      }
    }
  }

  walk(resolved, []);
  return collected;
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

  const mode: FolderTagMode = options.folderTagMode ?? 'folder_key';
  const depthMap = options.depthKeyMap ?? [];
  const skipDuplicates = options.skipDuplicates !== false;

  const existingByPath = new Map<string, ContentItem>();
  for (const item of Object.values(state.items)) {
    if (item.channelId === options.channelId && item.itemType === 'file') {
      existingByPath.set(normalizeComparePath(item.filePath), item);
    }
  }

  const candidates: Array<{ filePath: string; relSegments: string[] }> = [];
  const errors: string[] = [];

  for (const rawPath of options.paths) {
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    if (!fs.existsSync(path.resolve(trimmed))) {
      errors.push(`Path not found: ${trimmed}`);
      continue;
    }
    const found = collectFilesFromRoot(trimmed, options.includeGlobs, options.excludeGlobs);
    candidates.push(...found);
  }

  const toUpsert: ContentItem[] = [];
  let added = 0;
  let updated = 0;
  let skippedDuplicates = 0;
  const now = new Date().toISOString();

  for (const cand of candidates) {
    const norm = normalizeComparePath(cand.filePath);
    const existing = existingByPath.get(norm);
    if (existing && skipDuplicates && !options.updateExisting) {
      skippedDuplicates += 1;
      continue;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(cand.filePath);
    } catch (err) {
      errors.push(`Cannot stat ${cand.filePath}: ${String(err)}`);
      continue;
    }

    const extracted = await extractMetadataAndThumbnail(cand.filePath, store);
    const folderTags = buildFolderTags(cand.relSegments, mode, depthMap);
    const ext = path.extname(cand.filePath).replace(/^\./, '').toLowerCase();
    const displayName = path.basename(cand.filePath, path.extname(cand.filePath));

    if (existing) {
      const mergedTags = mergeTagMaps(existing.tags, folderTags, extracted.autoTags, options.staticTags);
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
        metadata: { ...existing.metadata, ...extracted.metadata },
        updatedAt: now,
      };
      toUpsert.push(nextItem);
      updated += 1;
    } else {
      const tags = mergeTagMaps(folderTags, extracted.autoTags, options.staticTags);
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
        tags,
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
  for (let i = 0; i < toUpsert.length; i += 250) {
    store.appendOp('ITEMS_UPSERT', { items: toUpsert.slice(i, i + 250) });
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

export function previewBulkPathReplace(
  store: CatalogStore,
  params: { find: string; replace: string; caseInsensitive?: boolean; channelId?: string; onlyBroken?: boolean }
): PathReplacePreviewRow[] {
  store.sync();
  const state = store.getState();
  const findStr = params.find;
  if (!findStr) return [];

  const flags = params.caseInsensitive !== false ? 'gi' : 'g';
  const escaped = findStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(escaped, flags);

  const rows: PathReplacePreviewRow[] = [];
  for (const item of Object.values(state.items)) {
    if (item.itemType !== 'file') continue;
    if (params.channelId && item.channelId !== params.channelId) continue;
    if (params.onlyBroken && item.status !== 'broken_path') continue;
    if (!re.test(item.filePath)) continue;
    re.lastIndex = 0;
    const newPath = item.filePath.replace(re, params.replace);
    if (newPath === item.filePath) continue;
    rows.push({
      itemId: item.id,
      channelId: item.channelId,
      displayName: item.displayName,
      oldPath: item.filePath,
      newPath,
      targetExistsOnDisk: fs.existsSync(newPath),
    });
  }
  return rows;
}

export function applyBulkPathReplace(
  store: CatalogStore,
  params: { find: string; replace: string; caseInsensitive?: boolean; channelId?: string; onlyBroken?: boolean; itemIds?: string[] }
): { updatedCount: number; validCount: number } {
  const rows = previewBulkPathReplace(store, params);
  const filterSet = params.itemIds ? new Set(params.itemIds) : null;
  const selected = filterSet ? rows.filter((r) => filterSet.has(r.itemId)) : rows;

  if (selected.length === 0) return { updatedCount: 0, validCount: 0 };

  let validCount = 0;
  const updates = selected.map((r) => {
    if (r.targetExistsOnDisk) validCount += 1;
    return {
      itemId: r.itemId,
      newPath: r.newPath,
      status: (r.targetExistsOnDisk ? 'valid' : 'broken_path') as ItemStatus,
    };
  });

  store.appendOp('PATHS_BULK_REPLACE', { updates });
  return { updatedCount: updates.length, validCount };
}
