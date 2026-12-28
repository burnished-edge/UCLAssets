import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  AppConfig,
  CatalogManifestPayload,
  CatalogOp,
  CatalogOpType,
  CatalogState,
  CatalogStatus,
  ChannelStats,
  CommentItem,
  ContentItem,
  ExtractedTextSource,
  ItemQueryRequest,
  ItemQueryResponse,
  KeyCardStatBucket,
  Palette,
  QueryFacetGroup,
  StreamRule,
  WritePortableConfigResult,
} from '../../src/types/catalog.js';
import { collectChannelFacets, sortItems } from '../../src/utils/searchEngine.js';
import { loadTaxonomy } from '../parsers/aecTaxonomy.js';
import {
  isSystemFamilyRvt,
  normalizeRevitCategory,
  REVIT_CATEGORY_NORM_VERSION,
  tagValueMatchesHierarchical,
} from '../parsers/revitCategoryNormalizer.js';
import {
  computePortabilityStats,
  computePortableRelativeDir,
  dehydrateItem,
  dehydrateStreamRule,
  hydrateCatalogState,
  hydrateItem,
  isPortableToken,
  resolveConfigRelativePath,
  resolveMappedDriveToUnc,
  toPortablePath,
} from '../utils/pathPortability.js';
import { applyOp, createEmptyCatalogState } from './stateReducer.js';

export class ReadOnlyCatalogError extends Error {
  constructor(message = 'Shared catalog is read-only. You do not have write permission.') {
    super(message);
    this.name = 'ReadOnlyCatalogError';
  }
}

export interface SnapshotFile {
  schemaVersion: number;
  compactedAt: string;
  appliedOpIds: string[];
  state: CatalogState;
}

export interface ManifestFile {
  schemaVersion: number;
  compactedAt: string;
  appliedOpIds: string[];
  catalogId: string;
  catalogName: string;
  channels: CatalogState['channels'];
  channelGroups: CatalogState['channelGroups'];
  palettes: CatalogState['palettes'];
  relatedCategories: CatalogState['relatedCategories'];
  relatedLinks: CatalogState['relatedLinks'];
  streamRules: CatalogState['streamRules'];
  channelStats: Record<string, ChannelStats>;
  portabilityStats: {
    portableItems: number;
    absoluteItems: number;
    portableStreamRules: number;
    absoluteStreamRules: number;
  };
  revitCategoryNormVersion?: number;
}

export interface ChannelShardFile {
  schemaVersion: number;
  channelId: string;
  compactedAt: string;
  items: Record<string, ContentItem>;
  comments: Record<string, CommentItem[]>;
}

export interface SearchTextEntry {
  text: string;
  source?: ExtractedTextSource;
  signature?: string;
}

export interface SearchTextShardFile {
  schemaVersion: number;
  channelId: string;
  compactedAt: string;
  texts: Record<string, SearchTextEntry>;
}

export interface CatalogMetaFile {
  schemaVersion: number;
  catalogId: string;
  catalogName: string;
  createdAt: string;
}

export interface TestPathResult {
  valid: boolean;
  exists: boolean;
  initialized: boolean;
  writable: boolean;
  catalogName?: string;
  error?: string;
}

const AUTO_COMPACT_THRESHOLD = 150;
const OP_GRACE_WINDOW_MS = 30_000;
const LOCK_STALE_MS = 60_000;

function compactUtcTimestamp(iso: string): string {
  // 2026-12-14T19:25:01.123Z -> 20261214T192501123Z
  return iso.replace(/[-:.]/g, '');
}

function sanitizeUser(user: string): string {
  const clean = user.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24);
  return clean || 'user';
}

export function resolveConfigDir(): string {
  if (process.env.UCLASSETS_CONFIG_DIR) {
    return path.resolve(process.env.UCLASSETS_CONFIG_DIR);
  }
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'UCLAssets');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'uclassets');
}

export function resolveAppRoot(): string {
  return process.env.UCLASSETS_APP_ROOT ? path.resolve(process.env.UCLASSETS_APP_ROOT) : process.cwd();
}

interface SeedConfigFile {
  sharedCatalogPath?: string;
  portable?: boolean;
  portableDataDir?: string;
}

export function normalizeItemRevitCategoryInPlace(
  item: ContentItem,
  customMap?: Record<string, string>
): boolean {
  if (!item || item.itemType !== 'file') return false;
  const ext = (item.fileExtension || '').trim().toLowerCase().replace(/^\./, '');
  if (!item.metadata) item.metadata = {};
  if (!item.tags) item.tags = {};
  const supSet = new Set(
    (item.suppressedAutoTags?.['Revit Category'] ?? []).map((v) => v.toLowerCase())
  );
  let changed = false;

  if (ext === 'rfa' || ext === 'rft') {
    const rawCat = (item.metadata.revitRawCategory || item.metadata.revitCategory || '').trim();
    if (rawCat) {
      const normCat = normalizeRevitCategory(rawCat, {
        fileExtension: ext,
        filePath: item.filePath,
        customMap,
      });
      if (normCat) {
        if (normCat !== (item.metadata.revitCategory || '')) {
          if (!item.metadata.revitRawCategory && rawCat !== normCat) {
            item.metadata.revitRawCategory = rawCat;
          }
          item.metadata.revitCategory = normCat;
          changed = true;
        } else if (!item.metadata.revitRawCategory && rawCat !== normCat) {
          item.metadata.revitRawCategory = rawCat;
          changed = true;
        }
      }
    }

    if (Array.isArray(item.tags['Revit Category'])) {
      const nextTags: string[] = [];
      const seen = new Set<string>();
      let tagChanged = false;
      for (const tv of item.tags['Revit Category']) {
        const nv =
          normalizeRevitCategory(tv, {
            fileExtension: ext,
            filePath: item.filePath,
            customMap,
          }) ?? tv;
        if (nv !== tv) tagChanged = true;
        const low = nv.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          nextTags.push(nv);
        } else {
          tagChanged = true;
        }
      }
      if (tagChanged) {
        item.tags['Revit Category'] = nextTags;
        changed = true;
      }
    } else if (
      item.metadata.revitCategory &&
      !supSet.has(item.metadata.revitCategory.toLowerCase())
    ) {
      item.tags['Revit Category'] = [item.metadata.revitCategory];
      if (!item.autoAppliedTags) item.autoAppliedTags = {};
      item.autoAppliedTags['Revit Category'] = [item.metadata.revitCategory];
      changed = true;
    }

    if (item.autoAppliedTags && Array.isArray(item.autoAppliedTags['Revit Category'])) {
      const nextAuto: string[] = [];
      const seenA = new Set<string>();
      let autoChanged = false;
      for (const av of item.autoAppliedTags['Revit Category']) {
        const nv =
          normalizeRevitCategory(av, {
            fileExtension: ext,
            filePath: item.filePath,
            customMap,
          }) ?? av;
        if (nv !== av) autoChanged = true;
        const low = nv.toLowerCase();
        if (!seenA.has(low)) {
          seenA.add(low);
          nextAuto.push(nv);
        } else {
          autoChanged = true;
        }
      }
      if (autoChanged) {
        item.autoAppliedTags['Revit Category'] = nextAuto;
        changed = true;
      }
    }
  } else if (ext === 'rvt') {
    if (isSystemFamilyRvt(item.filePath)) {
      if (item.metadata.revitCategory !== 'System Families') {
        item.metadata.revitCategory = 'System Families';
        changed = true;
      }
      if (!supSet.has('system families')) {
        const cur = item.tags['Revit Category'] ?? [];
        if (!cur.some((v) => v.toLowerCase() === 'system families')) {
          item.tags['Revit Category'] = [...cur, 'System Families'];
          if (!item.autoAppliedTags) item.autoAppliedTags = {};
          item.autoAppliedTags['Revit Category'] = ['System Families'];
          changed = true;
        }
      }
    } else {
      if (item.metadata.revitCategory !== undefined) {
        delete item.metadata.revitCategory;
        changed = true;
      }
      if (item.metadata.revitRawCategory !== undefined) {
        delete item.metadata.revitRawCategory;
        changed = true;
      }
      const autoVals = item.autoAppliedTags?.['Revit Category'];
      if (Array.isArray(autoVals) && autoVals.length > 0) {
        const autoLow = new Set(autoVals.map((v) => v.toLowerCase()));
        if (Array.isArray(item.tags['Revit Category'])) {
          const kept = item.tags['Revit Category'].filter((tv) => !autoLow.has(tv.toLowerCase()));
          if (kept.length > 0) item.tags['Revit Category'] = kept;
          else delete item.tags['Revit Category'];
        }
        delete item.autoAppliedTags!['Revit Category'];
        changed = true;
      }
    }
  }

  return changed;
}

export class CatalogStore extends EventEmitter {
  private readonly configDir: string;
  private readonly configFile: string;
  private readonly personalPalettesFile: string;
  private readonly appRoot: string;
  private portableMode = false;

  private config: AppConfig;
  private rawState: CatalogState = createEmptyCatalogState();
  private state: CatalogState = createEmptyCatalogState();
  private appliedOpIds = new Set<string>();
  private processedFiles = new Set<string>();
  private lastFilenameApplied = '';
  private lastSnapshotSignature = '';
  private lastOpCount = 0;

  private storageFormat: 'v1_snapshot' | 'v2_sharded' = 'v1_snapshot';
  private revitCategoryNormVersion = 0;
  private loadedChannels = new Set<string>();
  private loadedSearchTextChannels = new Set<string>();
  private searchTexts = new Map<string, SearchTextEntry>();
  private channelStats: Record<string, ChannelStats> = {};
  private portabilityStatsCache = {
    portableItems: 0,
    absoluteItems: 0,
    portableStreamRules: 0,
    absoluteStreamRules: 0,
  };
  private pendingOps: CatalogOp[] = [];
  private searchHaystackCache = new Map<string, string>();
  private searchHaystackRevision = -1;

  private catalogPath: string | null = null;
  private connected = false;
  private readOnly = false;
  private revision = 0;
  private lastSyncedAt = new Date().toISOString();
  private lastError: string | undefined;
  private lastOpMs = 0;
  private sameMsSeq = 0;

  constructor(opts?: { configDir?: string; appRoot?: string }) {
    super();
    this.appRoot = opts?.appRoot ? path.resolve(opts.appRoot) : resolveAppRoot();
    const seedInfo = this.findSeedConfig();

    if (seedInfo && seedInfo.seed.portable === true) {
      this.portableMode = true;
      const rawDataDir = seedInfo.seed.portableDataDir?.trim() || '.uclassets-local';
      this.configDir = resolveConfigRelativePath(rawDataDir, seedInfo.seedDir);
    } else {
      this.configDir = opts?.configDir ? path.resolve(opts.configDir) : resolveConfigDir();
    }

    fs.mkdirSync(this.configDir, { recursive: true });
    this.configFile = path.join(this.configDir, 'config.json');
    this.personalPalettesFile = path.join(this.configDir, 'personal_palettes.json');
    this.config = this.loadOrInitConfig(seedInfo);
    fs.mkdirSync(path.join(this.config.localCacheDir, 'thumbs'), { recursive: true });

    if (this.config.sharedCatalogPath) {
      try {
        this.initializeOrConnect(this.config.sharedCatalogPath, false);
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        this.connected = false;
      }
    }
  }

  private findSeedConfig(): { seedFile: string; seedDir: string; seed: SeedConfigFile } | null {
    const seedCandidates = [
      path.join(this.appRoot, 'uclassets.config.json'),
      path.join(this.appRoot, 'windows', 'uclassets.config.json'),
      path.join(this.appRoot, 'app', 'uclassets.config.json'),
    ];
    for (const seedFile of seedCandidates) {
      if (fs.existsSync(seedFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(seedFile, 'utf8')) as SeedConfigFile;
          if (parsed && typeof parsed === 'object') {
            return { seedFile, seedDir: path.dirname(seedFile), seed: parsed };
          }
        } catch {
          // ignore malformed seed file
        }
      }
    }
    return null;
  }

  private loadOrInitConfig(
    seedInfo: { seedFile: string; seedDir: string; seed: SeedConfigFile } | null
  ): AppConfig {
    const defaultCache = path.join(this.configDir, 'cache');
    let loaded: Partial<AppConfig> = {};
    if (fs.existsSync(this.configFile)) {
      try {
        loaded = JSON.parse(fs.readFileSync(this.configFile, 'utf8')) as Partial<AppConfig>;
      } catch {
        loaded = {};
      }
    }

    let sharedCatalogPath = loaded.sharedCatalogPath ?? null;
    if (this.portableMode && seedInfo?.seed.sharedCatalogPath) {
      // Always resolve relative portable catalog path fresh against current drive/folder
      sharedCatalogPath = resolveConfigRelativePath(seedInfo.seed.sharedCatalogPath, seedInfo.seedDir);
    } else if (!sharedCatalogPath && seedInfo?.seed.sharedCatalogPath) {
      sharedCatalogPath = resolveConfigRelativePath(seedInfo.seed.sharedCatalogPath, seedInfo.seedDir);
    }

    const cfg: AppConfig = {
      sharedCatalogPath,
      localCacheDir: this.portableMode ? defaultCache : loaded.localCacheDir || defaultCache,
      theme: loaded.theme === 'light' ? 'light' : 'dark',
      showTooltips: loaded.showTooltips !== false,
      recentCatalogs: Array.isArray(loaded.recentCatalogs) ? loaded.recentCatalogs : [],
      portableMode: this.portableMode,
    };
    this.saveConfig(cfg);
    return cfg;
  }

  private saveConfig(cfg: AppConfig): void {
    this.writeAtomicText(this.configFile, JSON.stringify(cfg, null, 2));
  }

  private writeAtomicText(targetFile: string, content: string): void {
    const dir = path.dirname(targetFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.tmp_${uuid4Short()}.tmp`);
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, targetFile);
  }

  private writeAtomicBuffer(targetFile: string, data: Buffer): void {
    const dir = path.dirname(targetFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.tmp_${uuid4Short()}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, targetFile);
  }

  public getUsername(): string {
    try {
      return os.userInfo().username || 'user';
    } catch {
      return process.env.USERNAME || process.env.USER || 'user';
    }
  }

  public getConfig(): AppConfig {
    return { ...this.config, portableMode: this.portableMode };
  }

  public getAppRoot(): string {
    return this.appRoot;
  }

  public isPortableMode(): boolean {
    return this.portableMode;
  }

  public writePortableConfig(opts?: { portableDataDir?: string }): WritePortableConfigResult {
    if (!this.connected || !this.catalogPath) {
      throw new Error('Connect to a catalog before creating a portable uclassets.config.json.');
    }
    const relCatalog = computePortableRelativeDir(this.appRoot, this.catalogPath);
    if (!relCatalog) {
      throw new Error(
        `App folder (${this.appRoot}) and catalog (${this.catalogPath}) are on different drives or network shares. Copy the UCLAssets folder onto the same portable drive as your catalog first.`
      );
    }
    const portableDataDir = opts?.portableDataDir?.trim() || (process.platform === 'win32' ? '.\\.uclassets-local' : './.uclassets-local');
    const configPath = path.join(this.appRoot, 'uclassets.config.json');
    const payload = {
      portable: true,
      sharedCatalogPath: relCatalog,
      portableDataDir,
    };
    this.writeAtomicText(configPath, JSON.stringify(payload, null, 2));
    this.portableMode = true;
    this.config = { ...this.config, portableMode: true };
    return {
      ok: true,
      configPath,
      sharedCatalogPath: relCatalog,
      portableDataDir,
    };
  }

  public updatePreferences(prefs: { theme?: 'dark' | 'light'; showTooltips?: boolean }): AppConfig {
    if (prefs.theme === 'light' || prefs.theme === 'dark') {
      this.config.theme = prefs.theme;
    }
    if (typeof prefs.showTooltips === 'boolean') {
      this.config.showTooltips = prefs.showTooltips;
    }
    this.saveConfig(this.config);
    return this.getConfig();
  }

  public updateTheme(theme: 'dark' | 'light'): AppConfig {
    this.config = { ...this.config, theme };
    this.saveConfig(this.config);
    return this.getConfig();
  }

  public getStorageFormat(): 'v1_snapshot' | 'v2_sharded' {
    return this.storageFormat;
  }

  public getLoadedChannelIds(): string[] {
    return Array.from(this.loadedChannels);
  }

  public getLoadedSearchTextChannelIds(): string[] {
    return Array.from(this.loadedSearchTextChannels);
  }

  private safeShardFileName(channelId: string): string {
    const clean = String(channelId).replace(/[^a-zA-Z0-9._-]/g, '_');
    return clean || 'default';
  }

  private getShardCacheDir(): string | null {
    if (!this.catalogPath) return null;
    const h = crypto
      .createHash('sha256')
      .update(this.catalogPath.toLowerCase())
      .digest('hex')
      .slice(0, 16);
    return path.join(this.config.localCacheDir, 'catalog-cache', h);
  }

  private readCachedShardJson<T>(remotePath: string, cacheKey: string): T | null {
    if (!fs.existsSync(remotePath)) return null;
    const st = fs.statSync(remotePath);
    const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
    const cacheDir = this.getShardCacheDir();
    if (cacheDir && cacheKey) {
      const cJson = path.join(cacheDir, `${cacheKey}.json`);
      const cSig = path.join(cacheDir, `${cacheKey}.sig`);
      if (fs.existsSync(cSig) && fs.existsSync(cJson)) {
        try {
          if (fs.readFileSync(cSig, 'utf8').trim() === sig) {
            return JSON.parse(fs.readFileSync(cJson, 'utf8')) as T;
          }
        } catch {
          // cache miss
        }
      }
    }
    const raw = fs.readFileSync(remotePath, 'utf8');
    if (cacheDir && cacheKey) {
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        this.writeAtomicText(path.join(cacheDir, `${cacheKey}.json`), raw);
        this.writeAtomicText(path.join(cacheDir, `${cacheKey}.sig`), sig);
      } catch {
        // non-fatal
      }
    }
    return JSON.parse(raw) as T;
  }

  private writeLocalShardCache(remotePath: string, cacheKey: string, jsonText: string): void {
    try {
      const cacheDir = this.getShardCacheDir();
      if (!cacheDir || !cacheKey || !fs.existsSync(remotePath)) return;
      const st = fs.statSync(remotePath);
      const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
      fs.mkdirSync(cacheDir, { recursive: true });
      this.writeAtomicText(path.join(cacheDir, `${cacheKey}.json`), jsonText);
      this.writeAtomicText(path.join(cacheDir, `${cacheKey}.sig`), sig);
    } catch {
      // non-fatal
    }
  }

  private extractItemSearchText(item: ContentItem): ContentItem {
    if (!item || !item.id || !item.metadata) return item;
    const rawText = item.metadata.extractedText;
    if (typeof rawText === 'string' && rawText.length > 0) {
      this.searchTexts.set(item.id, {
        text: rawText,
        source: item.metadata.extractedTextSource,
        signature: item.metadata.extractedTextSignature,
      });
      const nextMeta = { ...item.metadata, hasExtractedText: true };
      delete nextMeta.extractedText;
      return { ...item, metadata: nextMeta };
    }
    if (this.searchTexts.has(item.id) && !item.metadata.hasExtractedText) {
      return { ...item, metadata: { ...item.metadata, hasExtractedText: true } };
    }
    return item;
  }

  private areAllChannelsLoaded(): boolean {
    if (this.storageFormat !== 'v2_sharded') return true;
    for (const cid of Object.keys(this.rawState.channels)) {
      if (!this.loadedChannels.has(cid)) return false;
    }
    return true;
  }

  private inCategoryMigration = false;

  private updateChannelStatsForChannel(channelId: string): void {
    let itemCount = 0;
    let brokenCount = 0;
    let flaggedCount = 0;
    const ch = this.state.channels[channelId];
    let lastModifiedAt = ch?.updatedAt || ch?.createdAt || '';
    const tagKeys = new Set<string>();
    for (const it of Object.values(this.state.items)) {
      if (it.channelId !== channelId) continue;
      itemCount += 1;
      if (it.status === 'broken_path') brokenCount += 1;
      if (it.isFlagged) flaggedCount += 1;
      if (it.updatedAt && it.updatedAt > lastModifiedAt) lastModifiedAt = it.updatedAt;
      for (const k of Object.keys(it.tags ?? {})) tagKeys.add(k);
    }
    this.channelStats[channelId] = {
      itemCount,
      tagKeys: Array.from(tagKeys),
      brokenCount,
      flaggedCount,
      ...(lastModifiedAt ? { lastModifiedAt } : {}),
    };
  }

  private updateAllLoadedChannelStats(): void {
    for (const cid of Object.keys(this.state.channels)) {
      if (this.loadedChannels.has(cid)) {
        this.updateChannelStatsForChannel(cid);
      } else if (!this.channelStats[cid]) {
        const ch = this.state.channels[cid];
        const lm = ch?.updatedAt || ch?.createdAt || '';
        this.channelStats[cid] = {
          itemCount: 0,
          tagKeys: [],
          brokenCount: 0,
          flaggedCount: 0,
          ...(lm ? { lastModifiedAt: lm } : {}),
        };
      }
    }
  }

  public getStatus(): CatalogStatus {
    const stats = this.areAllChannelsLoaded()
      ? computePortabilityStats(this.rawState)
      : this.portabilityStatsCache;
    return {
      connected: this.connected,
      catalogPath: this.catalogPath,
      catalogName: this.state.catalogName,
      readOnly: this.readOnly,
      revision: this.revision,
      opCount: this.lastOpCount,
      lastSyncedAt: this.lastSyncedAt,
      error: this.lastError,
      portableMode: this.portableMode,
      portableItems: stats.portableItems,
      absoluteItems: stats.absoluteItems,
      portableStreamRules: stats.portableStreamRules,
      absoluteStreamRules: stats.absoluteStreamRules,
      storageFormat: this.storageFormat,
    };
  }

  public getManifest(): CatalogManifestPayload {
    const channelStatsOut: Record<string, ChannelStats> = {};
    let totalItemCount = 0;
    let brokenItemCount = 0;
    for (const cid of Object.keys(this.state.channels)) {
      const ch = this.state.channels[cid];
      const st = this.channelStats[cid] ?? {
        itemCount: 0,
        tagKeys: [],
        brokenCount: 0,
        flaggedCount: 0,
        lastModifiedAt: ch?.updatedAt || ch?.createdAt || undefined,
      };
      channelStatsOut[cid] = st;
      totalItemCount += st.itemCount;
      brokenItemCount += st.brokenCount;
    }
    return {
      schemaVersion: 2,
      catalogId: this.state.catalogId,
      catalogName: this.state.catalogName,
      channels: this.state.channels,
      channelGroups: this.state.channelGroups,
      palettes: this.state.palettes,
      relatedCategories: this.state.relatedCategories,
      relatedLinks: this.state.relatedLinks,
      streamRules: this.state.streamRules,
      channelStats: channelStatsOut,
      totalItemCount,
      brokenItemCount,
      revitCategoryNormVersion: this.revitCategoryNormVersion,
    };
  }

  public getState(): CatalogState {
    this.ensureAllChannelsLoaded(false);
    return this.state;
  }

  public getRawState(): CatalogState {
    this.ensureAllChannelsLoaded(false);
    return this.rawState;
  }

  public testCatalogPath(rawPath: string): TestPathResult {
    const trimmed = resolveMappedDriveToUnc(String(rawPath ?? '').trim());
    if (!trimmed) {
      return { valid: false, exists: false, initialized: false, writable: false, error: 'Path is empty.' };
    }
    const targetPath = path.resolve(trimmed);
    const exists = fs.existsSync(targetPath);
    if (!exists) {
      // Test if parent exists and is writable so user knows if Create will succeed
      const parent = path.dirname(targetPath);
      const parentExists = fs.existsSync(parent);
      const parentWritable = parentExists ? this.probeDirectoryWritable(parent) : false;
      return {
        valid: parentWritable,
        exists: false,
        initialized: false,
        writable: parentWritable,
        error: parentExists
          ? parentWritable
            ? undefined
            : 'Directory does not exist and parent folder is not writable.'
          : 'Directory and parent folder do not exist or are unreachable.',
      };
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(targetPath);
    } catch (err) {
      return {
        valid: false,
        exists: false,
        initialized: false,
        writable: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (!stat.isDirectory()) {
      return {
        valid: false,
        exists: true,
        initialized: false,
        writable: false,
        error: 'Path exists but is a file, not a directory.',
      };
    }

    const metaPath = path.join(targetPath, 'catalog.meta.json');
    const opsDir = path.join(targetPath, 'ops');
    const initialized = fs.existsSync(metaPath) && fs.existsSync(opsDir);
    let catalogName: string | undefined;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CatalogMetaFile;
        catalogName = meta.catalogName;
      } catch {
        // ignore
      }
    }

    const probeDir = initialized ? opsDir : targetPath;
    const writable = this.probeDirectoryWritable(probeDir);
    return {
      valid: true,
      exists: true,
      initialized,
      writable,
      catalogName,
    };
  }

  private probeDirectoryWritable(dir: string): boolean {
    const probeFile = path.join(dir, `.uclassets_probe_${uuid4Short()}`);
    try {
      fs.writeFileSync(probeFile, 'ok', 'utf8');
      fs.unlinkSync(probeFile);
      return true;
    } catch {
      try {
        if (fs.existsSync(probeFile)) fs.unlinkSync(probeFile);
      } catch {
        // ignore
      }
      return false;
    }
  }

  public initializeOrConnect(
    rawPath: string,
    createIfMissing = true,
    catalogName = 'UCLAssets Shared Catalog'
  ): CatalogStatus {
    const normalizedInput = resolveMappedDriveToUnc(String(rawPath ?? '').trim());
    const targetPath = normalizedInput ? path.resolve(normalizedInput) : '';
    if (!targetPath) {
      throw new Error('Catalog path cannot be empty.');
    }

    const metaFile = path.join(targetPath, 'catalog.meta.json');
    const opsDir = path.join(targetPath, 'ops');
    const thumbsDir = path.join(targetPath, 'thumbs');
    const locksDir = path.join(targetPath, 'locks');
    const channelsDir = path.join(targetPath, 'channels');
    const searchTextDir = path.join(targetPath, 'search-text');

    const exists = fs.existsSync(targetPath);
    if (!exists) {
      if (!createIfMissing) {
        throw new Error(`Catalog folder does not exist: ${targetPath}`);
      }
      fs.mkdirSync(targetPath, { recursive: true });
    }

    const alreadyInitialized = fs.existsSync(metaFile) && fs.existsSync(opsDir);
    if (!alreadyInitialized) {
      if (!createIfMissing) {
        throw new Error(`Folder is not an initialized UCLAssets catalog: ${targetPath}`);
      }
      fs.mkdirSync(opsDir, { recursive: true });
      fs.mkdirSync(thumbsDir, { recursive: true });
      fs.mkdirSync(locksDir, { recursive: true });
      fs.mkdirSync(channelsDir, { recursive: true });
      fs.mkdirSync(searchTextDir, { recursive: true });
      const catalogId = uuidv4();
      const meta: CatalogMetaFile = {
        schemaVersion: 2,
        catalogId,
        catalogName,
        createdAt: new Date().toISOString(),
      };
      if (!fs.existsSync(metaFile)) {
        this.writeAtomicText(metaFile, JSON.stringify(meta, null, 2));
      }
      const manifestFile = path.join(targetPath, 'manifest.json');
      if (!fs.existsSync(manifestFile)) {
        const empty = createEmptyCatalogState(catalogId, catalogName);
        const manifest: ManifestFile = {
          schemaVersion: 2,
          compactedAt: new Date().toISOString(),
          appliedOpIds: [],
          catalogId,
          catalogName,
          channels: empty.channels,
          channelGroups: empty.channelGroups,
          palettes: empty.palettes,
          relatedCategories: empty.relatedCategories,
          relatedLinks: empty.relatedLinks,
          streamRules: empty.streamRules,
          channelStats: {},
          portabilityStats: {
            portableItems: 0,
            absoluteItems: 0,
            portableStreamRules: 0,
            absoluteStreamRules: 0,
          },
        };
        this.writeAtomicText(manifestFile, JSON.stringify(manifest, null, 2));
      }
    } else {
      try {
        if (!fs.existsSync(thumbsDir)) fs.mkdirSync(thumbsDir, { recursive: true });
        if (!fs.existsSync(locksDir)) fs.mkdirSync(locksDir, { recursive: true });
      } catch {
        // read-only share is okay
      }
    }

    this.catalogPath = targetPath;
    this.connected = true;
    this.readOnly = !this.probeDirectoryWritable(opsDir);
    this.lastError = undefined;
    this.lastSnapshotSignature = '';
    this.processedFiles.clear();
    this.appliedOpIds.clear();
    this.lastFilenameApplied = '';
    this.loadedChannels.clear();
    this.loadedSearchTextChannels.clear();
    this.searchTexts.clear();
    this.channelStats = {};
    this.pendingOps = [];

    const recents = [targetPath, ...this.config.recentCatalogs.filter((p) => p !== targetPath)].slice(0, 8);
    this.config = {
      ...this.config,
      sharedCatalogPath: targetPath,
      recentCatalogs: recents,
    };
    this.saveConfig(this.config);

    this.sync(true);
    return this.getStatus();
  }

  private filterOpForChannel(op: CatalogOp, channelId: string): CatalogOp | null {
    const p = op.payload as Record<string, unknown>;
    if (!p || typeof p !== 'object') return null;
    if (op.type === 'ITEMS_UPSERT' && Array.isArray(p.items)) {
      const matching = (p.items as ContentItem[]).filter((it) => it && it.channelId === channelId);
      if (matching.length === 0) return null;
      return { ...op, payload: { ...p, items: matching } };
    }
    if (
      op.type === 'ITEMS_DELETE' ||
      op.type === 'ITEM_PATCH' ||
      op.type === 'TAGS_BULK_APPLY' ||
      op.type === 'STATUS_BULK_UPDATE' ||
      op.type === 'PATHS_BULK_REPLACE' ||
      op.type === 'COMMENT_ADD' ||
      op.type === 'COMMENT_DELETE'
    ) {
      return op;
    }
    return null;
  }

  private stripSearchTextFromOp(op: CatalogOp): CatalogOp {
    const p = op.payload as Record<string, unknown>;
    if (!p || typeof p !== 'object') return op;
    if (op.type === 'ITEMS_UPSERT' && Array.isArray(p.items)) {
      const stripped = (p.items as ContentItem[]).map((it) => this.extractItemSearchText(it));
      return { ...op, payload: { ...p, items: stripped } };
    }
    if (op.type === 'ITEM_PATCH' && typeof p.itemId === 'string' && p.patch && typeof p.patch === 'object') {
      const patch = p.patch as Partial<ContentItem>;
      if (patch.metadata && typeof patch.metadata.extractedText === 'string' && patch.metadata.extractedText.length > 0) {
        this.searchTexts.set(p.itemId, {
          text: patch.metadata.extractedText,
          source: patch.metadata.extractedTextSource,
          signature: patch.metadata.extractedTextSignature,
        });
        const nextMeta = { ...patch.metadata, hasExtractedText: true };
        delete nextMeta.extractedText;
        return { ...op, payload: { ...p, patch: { ...patch, metadata: nextMeta } } };
      }
    }
    return op;
  }

  private applyOpToLoadedStates(rawOp: CatalogOp, onlyForChannelId?: string): void {
    const op = this.stripSearchTextFromOp(rawOp);

    if (onlyForChannelId) {
      const scoped = this.filterOpForChannel(op, onlyForChannelId);
      if (!scoped) return;
      this.rawState = applyOp(this.rawState, scoped);
      this.state = hydrateCatalogState(this.rawState, this.catalogPath);
      return;
    }

    if (this.storageFormat === 'v2_sharded' && op.type === 'ITEMS_UPSERT') {
      const p = op.payload as { items?: ContentItem[] };
      const allItems = Array.isArray(p?.items) ? p.items : [];
      const loadedItems: ContentItem[] = [];
      const unloadedCounts = new Map<string, number>();
      for (const it of allItems) {
        if (!it) continue;
        if (this.loadedChannels.has(it.channelId)) {
          loadedItems.push(it);
        } else {
          unloadedCounts.set(it.channelId, (unloadedCounts.get(it.channelId) ?? 0) + 1);
        }
      }
      for (const [ucid, addCount] of unloadedCounts.entries()) {
        const cur = this.channelStats[ucid] ?? { itemCount: 0, tagKeys: [], brokenCount: 0, flaggedCount: 0 };
        this.channelStats[ucid] = { ...cur, itemCount: cur.itemCount + addCount };
      }
      if (loadedItems.length === 0) return;
      this.rawState = applyOp(this.rawState, { ...op, payload: { ...p, items: loadedItems } });
      return;
    }

    if (op.type === 'CHANNEL_UPSERT') {
      const ch = (op.payload as { channel?: { id?: string } })?.channel;
      if (ch?.id && !this.rawState.channels[ch.id]) {
        this.loadedChannels.add(ch.id);
        this.loadedSearchTextChannels.add(ch.id);
      }
    } else if (op.type === 'CHANNEL_DELETE') {
      const delCid = String((op.payload as { channelId?: string })?.channelId ?? '');
      if (delCid) {
        this.loadedChannels.delete(delCid);
        this.loadedSearchTextChannels.delete(delCid);
        delete this.channelStats[delCid];
      }
    }

    this.rawState = applyOp(this.rawState, op);
  }

  public ensureChannelLoaded(channelId: string): void {
    if (!channelId || !this.catalogPath) return;
    if (this.storageFormat !== 'v2_sharded') return;
    if (this.loadedChannels.has(channelId)) return;

    const safeName = this.safeShardFileName(channelId);
    const shardPath = path.join(this.catalogPath, 'channels', `${safeName}.json`);
    if (fs.existsSync(shardPath)) {
      try {
        const shard = this.readCachedShardJson<ChannelShardFile>(shardPath, `ch_${safeName}`);
        if (shard && typeof shard === 'object') {
          const nextRawItems = { ...this.rawState.items };
          const nextHydratedItems = { ...this.state.items };
          const customMap =
            this.readOnly && this.revitCategoryNormVersion < REVIT_CATEGORY_NORM_VERSION
              ? loadTaxonomy(this.catalogPath, this.appRoot).taxonomy.revitCategoryMap
              : undefined;
          for (const [id, rawItem] of Object.entries(shard.items ?? {})) {
            if (!rawItem) continue;
            const stripped = this.extractItemSearchText(rawItem);
            if (this.readOnly && this.revitCategoryNormVersion < REVIT_CATEGORY_NORM_VERSION) {
              normalizeItemRevitCategoryInPlace(stripped, customMap);
            }
            nextRawItems[id] = stripped;
            nextHydratedItems[id] = hydrateItem(stripped, this.catalogPath);
          }
          const nextRawComments = { ...this.rawState.comments, ...(shard.comments ?? {}) };
          const nextStateComments = { ...this.state.comments, ...(shard.comments ?? {}) };
          this.rawState = { ...this.rawState, items: nextRawItems, comments: nextRawComments };
          this.state = { ...this.state, items: nextHydratedItems, comments: nextStateComments };
        }
      } catch {
        // ignore unreadable shard
      }
    }

    this.loadedChannels.add(channelId);
    for (const pOp of this.pendingOps) {
      this.applyOpToLoadedStates(pOp, channelId);
    }
    this.updateChannelStatsForChannel(channelId);
  }

  public ensureSearchTextLoaded(channelId: string): void {
    if (!channelId || !this.catalogPath) return;
    if (this.storageFormat !== 'v2_sharded') return;
    if (this.loadedSearchTextChannels.has(channelId)) return;

    const safeName = this.safeShardFileName(channelId);
    const stPath = path.join(this.catalogPath, 'search-text', `${safeName}.json`);
    if (fs.existsSync(stPath)) {
      try {
        const parsed = this.readCachedShardJson<SearchTextShardFile>(stPath, `st_${safeName}`);
        if (parsed && parsed.texts && typeof parsed.texts === 'object') {
          for (const [iid, entry] of Object.entries(parsed.texts)) {
            if (!this.searchTexts.has(iid) && entry) {
              if (typeof entry === 'string') {
                this.searchTexts.set(iid, { text: entry });
              } else if (typeof entry.text === 'string') {
                this.searchTexts.set(iid, entry);
              }
            }
          }
        }
      } catch {
        // ignore unreadable search-text shard
      }
    }
    this.loadedSearchTextChannels.add(channelId);
  }

  public ensureAllChannelsLoaded(includeSearchText = false): void {
    for (const cid of Object.keys(this.rawState.channels)) {
      this.ensureChannelLoaded(cid);
      if (includeSearchText) {
        this.ensureSearchTextLoaded(cid);
      }
    }
  }

  public getItemExtractedText(itemId: string): {
    itemId: string;
    extractedText: string;
    extractedTextSource?: string;
    extractedTextSignature?: string;
  } | null {
    if (!itemId) return null;
    if (!this.state.items[itemId]) {
      this.ensureAllChannelsLoaded(false);
    }
    const item = this.state.items[itemId];
    if (!item) return null;
    this.ensureSearchTextLoaded(item.channelId);
    const entry = this.searchTexts.get(itemId);
    return {
      itemId,
      extractedText: entry?.text ?? '',
      extractedTextSource: entry?.source ?? item.metadata.extractedTextSource,
      extractedTextSignature: entry?.signature ?? item.metadata.extractedTextSignature,
    };
  }

  private getItemSearchHaystack(item: ContentItem): string {
    if (this.searchHaystackRevision !== this.revision) {
      this.searchHaystackCache.clear();
      this.searchHaystackRevision = this.revision;
    }
    const cached = this.searchHaystackCache.get(item.id);
    if (cached !== undefined) return cached;

    const st = this.searchTexts.get(item.id);
    const parts: string[] = [
      item.displayName,
      item.filePath,
      item.fileExtension,
      item.metadata.revitVersion ?? '',
      item.metadata.revitFamily ?? '',
      item.metadata.revitType ?? '',
      item.metadata.revitSheetNumber ?? '',
      item.metadata.revitSheetName ?? '',
      item.metadata.revitCategory ?? '',
      item.metadata.revitManufacturer ?? '',
      item.metadata.revitModel ?? '',
      item.metadata.revitDescription ?? '',
      item.metadata.revitHostType ?? '',
      item.metadata.revitAssemblyCode ?? '',
      item.metadata.revitKeynote ?? '',
      item.metadata.revitOmniClass ?? '',
      ...(item.metadata.revitTypes ?? []),
      st?.text ?? item.metadata.extractedText ?? '',
      item.metadata.dwgVersion ?? '',
      item.metadata.skpVersion ?? '',
      item.metadata.rhinoVersion ?? '',
    ];
    for (const [k, vals] of Object.entries(item.tags ?? {})) {
      parts.push(k);
      for (const v of vals) parts.push(v);
    }
    const hay = parts.join(' ').toLowerCase();
    this.searchHaystackCache.set(item.id, hay);
    return hay;
  }

  public queryItems(req: ItemQueryRequest): ItemQueryResponse {
    this.sync();

    if (Array.isArray(req.itemIds)) {
      const missing = req.itemIds.some((id) => !this.state.items[id]);
      if (missing) this.ensureAllChannelsLoaded(false);
      const items: ContentItem[] = [];
      const comments: Record<string, CommentItem[]> = {};
      for (const id of req.itemIds) {
        const it = this.state.items[id];
        if (it) {
          items.push(it);
          if (this.state.comments[id]) comments[id] = this.state.comments[id];
        }
      }
      return {
        items,
        comments,
        totalMatched: items.length,
        channelTotal: items.length,
        offset: 0,
        limit: items.length,
        hasMore: false,
        revision: this.revision,
      };
    }

    const channelId = req.channelId || null;
    const groupId = req.groupId || null;
    const rawQuery = (req.query ?? '').trim().toLowerCase();
    const offset = Math.max(0, Number(req.offset ?? 0) || 0);
    const limit = Math.min(50000, Math.max(1, Number(req.limit ?? 120) || 120));

    if (channelId) {
      this.ensureChannelLoaded(channelId);
      if (rawQuery) this.ensureSearchTextLoaded(channelId);
    } else {
      this.ensureAllChannelsLoaded(Boolean(rawQuery));
    }

    let allowedGroupChannels: Set<string> | null = null;
    if (groupId) {
      allowedGroupChannels = new Set<string>();
      for (const ch of Object.values(this.state.channels)) {
        if (ch.groupIds?.includes(groupId)) allowedGroupChannels.add(ch.id);
      }
    }

    const termVariantGroups: string[][] = [];
    if (rawQuery) {
      const { taxonomy } = loadTaxonomy(this.catalogPath);
      const synMap = new Map<string, Set<string>>();
      for (const grp of taxonomy.querySynonyms ?? []) {
        const cleaned = grp.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
        if (cleaned.length < 2) continue;
        for (const entry of cleaned) {
          for (const key of [entry, entry.replace(/[^a-z0-9]+/g, '')]) {
            if (!key) continue;
            let set = synMap.get(key);
            if (!set) {
              set = new Set();
              synMap.set(key, set);
            }
            for (const alt of cleaned) set.add(alt);
          }
        }
      }
      for (const term of rawQuery.split(/\s+/).filter(Boolean)) {
        const noPunct = term.replace(/[^a-z0-9]+/g, '');
        const variants = new Set<string>([term]);
        const hit = synMap.get(term) ?? (noPunct ? synMap.get(noPunct) : undefined);
        if (hit) {
          for (const alt of hit) variants.add(alt);
        }
        termVariantGroups.push(Array.from(variants));
      }
    }

    const activeFilters = Object.entries(req.tagFilters ?? {}).filter(([, vals]) => vals.length > 0);
    const matchModes = req.tagMatchMode ?? {};

    const channelAllItems: ContentItem[] = [];
    const matched: ContentItem[] = [];

    for (const item of Object.values(this.state.items)) {
      if (channelId && item.channelId !== channelId) continue;
      if (allowedGroupChannels && !allowedGroupChannels.has(item.channelId)) continue;
      if (channelId) channelAllItems.push(item);

      if (req.onlyFlagged && !item.isFlagged) continue;
      if (req.onlyBroken && item.status !== 'broken_path') continue;
      if (req.onlyNeedsThumb && item.thumbnailId !== null && !item.thumbnailNeedsReview) continue;
      if (req.onlyNeedsClassification && !item.metadata.needsClassification) continue;

      let passesTags = true;
      for (const [k, reqVals] of activeFilters) {
        const itemValsLower = (item.tags[k] ?? []).map((v) => v.toLowerCase());
        const mode = matchModes[k] ?? 'OR';
        if (mode === 'AND') {
          if (
            !reqVals.every((rv) => {
              const rvLow = rv.toLowerCase();
              return itemValsLower.some((ivLow) => tagValueMatchesHierarchical(ivLow, rvLow));
            })
          ) {
            passesTags = false;
            break;
          }
        } else {
          if (
            !reqVals.some((rv) => {
              const rvLow = rv.toLowerCase();
              return itemValsLower.some((ivLow) => tagValueMatchesHierarchical(ivLow, rvLow));
            })
          ) {
            passesTags = false;
            break;
          }
        }
      }
      if (!passesTags) continue;

      if (termVariantGroups.length > 0) {
        const hay = this.getItemSearchHaystack(item);
        let allHit = true;
        for (const group of termVariantGroups) {
          if (!group.some((v) => hay.includes(v))) {
            allHit = false;
            break;
          }
        }
        if (!allHit) continue;
      }

      matched.push(item);
    }

    const sorted = sortItems(matched, req.sortBy ?? 'name', req.sortDir ?? 'asc');
    const pageItems = sorted.slice(offset, offset + limit);
    const comments: Record<string, CommentItem[]> = {};
    for (const it of pageItems) {
      if (this.state.comments[it.id]) comments[it.id] = this.state.comments[it.id];
    }

    const resp: ItemQueryResponse = {
      items: pageItems,
      comments,
      totalMatched: sorted.length,
      channelTotal: channelId ? channelAllItems.length : sorted.length,
      offset,
      limit,
      hasMore: offset + pageItems.length < sorted.length,
      revision: this.revision,
    };

    if (req.includeMatchedIds) {
      resp.matchedIds = sorted.map((it) => it.id);
    }

    if (req.includeFacets) {
      const chObj = channelId ? this.state.channels[channelId] : undefined;
      const pool = sorted.length > 0 ? sorted : channelAllItems;
      resp.facets = collectChannelFacets(
        pool,
        chObj?.tagOrder ?? [],
        chObj?.hiddenTagKeys ?? []
      ) as QueryFacetGroup[];
    }

    if (req.includeKeyCards && req.keyCardKey) {
      const prefix = (req.keyCardPrefix ?? '').trim();
      const prefixLow = prefix.toLowerCase();
      const prefixSep = prefixLow ? `${prefixLow} > ` : '';
      const buckets = new Map<string, { label: string; count: number; hasChildren: boolean }>();

      for (const it of sorted) {
        const seenForItem = new Set<string>();
        for (const rawV of it.tags?.[req.keyCardKey] ?? []) {
          const v = String(rawV ?? '').trim();
          if (!v) continue;
          let seg = '';
          let bucketVal = '';
          let hasChildren = false;
          if (!prefixLow) {
            const sepIdx = v.indexOf(' > ');
            if (sepIdx >= 0) {
              seg = v.slice(0, sepIdx).trim();
              bucketVal = seg;
              hasChildren = true;
            } else {
              seg = v;
              bucketVal = v;
              hasChildren = false;
            }
          } else {
            if (!v.toLowerCase().startsWith(prefixSep)) continue;
            const rem = v.slice(prefix.length + 3).trim();
            if (!rem) continue;
            const sepIdx = rem.indexOf(' > ');
            if (sepIdx >= 0) {
              seg = rem.slice(0, sepIdx).trim();
              bucketVal = `${prefix} > ${seg}`;
              hasChildren = true;
            } else {
              seg = rem;
              bucketVal = `${prefix} > ${rem}`;
              hasChildren = false;
            }
          }
          if (!bucketVal) continue;
          let b = buckets.get(bucketVal);
          if (!b) {
            b = { label: seg, count: 0, hasChildren };
            buckets.set(bucketVal, b);
          } else if (hasChildren) {
            b.hasChildren = true;
          }
          if (!seenForItem.has(bucketVal)) {
            seenForItem.add(bucketVal);
            b.count += 1;
          }
        }
      }
      resp.keyCardStats = Array.from(buckets.entries())
        .map(([value, b]): KeyCardStatBucket => ({
          value,
          label: b.label,
          count: b.count,
          hasChildren: b.hasChildren,
        }))
        .sort((a, b) =>
          (a.label ?? a.value).localeCompare(b.label ?? b.value, undefined, {
            numeric: true,
            sensitivity: 'base',
          })
        );
    }

    return resp;
  }

  public sync(forceReset = false): boolean {
    if (!this.connected || !this.catalogPath) return false;

    const metaFile = path.join(this.catalogPath, 'catalog.meta.json');
    const manifestFile = path.join(this.catalogPath, 'manifest.json');
    const snapshotFile = path.join(this.catalogPath, 'snapshot.json');
    const opsDir = path.join(this.catalogPath, 'ops');

    let changed = forceReset;
    let didFullReset = false;

    const useV2 = fs.existsSync(manifestFile);
    let snapshotSig = 'none';
    if (useV2) {
      try {
        const st = fs.statSync(manifestFile);
        snapshotSig = `v2:${Math.floor(st.mtimeMs)}:${st.size}`;
      } catch {
        snapshotSig = 'none';
      }
    } else if (fs.existsSync(snapshotFile)) {
      try {
        const st = fs.statSync(snapshotFile);
        snapshotSig = `v1:${Math.floor(st.mtimeMs)}:${st.size}`;
      } catch {
        snapshotSig = 'none';
      }
    }

    if (forceReset || snapshotSig !== this.lastSnapshotSignature) {
      this.loadedChannels.clear();
      this.loadedSearchTextChannels.clear();
      this.searchTexts.clear();
      this.channelStats = {};
      this.revitCategoryNormVersion = 0;
      this.pendingOps = [];
      this.appliedOpIds.clear();
      this.processedFiles.clear();
      this.lastFilenameApplied = '';

      if (useV2) {
        this.storageFormat = 'v2_sharded';
        try {
          const parsed = this.readCachedShardJson<ManifestFile>(manifestFile, 'manifest');
          if (parsed) {
            const base = createEmptyCatalogState(
              parsed.catalogId || 'default',
              parsed.catalogName || 'UCLAssets Shared Catalog'
            );
            base.channels = parsed.channels ?? {};
            base.channelGroups = parsed.channelGroups ?? {};
            base.palettes = parsed.palettes ?? {};
            base.relatedCategories = Array.isArray(parsed.relatedCategories) ? parsed.relatedCategories : [];
            base.relatedLinks = parsed.relatedLinks ?? {};
            base.streamRules = parsed.streamRules ?? {};
            this.rawState = base;
            this.appliedOpIds = new Set(parsed.appliedOpIds ?? []);
            this.channelStats = parsed.channelStats ?? {};
            this.revitCategoryNormVersion = Number(parsed.revitCategoryNormVersion ?? 0) || 0;
            if (parsed.portabilityStats) {
              this.portabilityStatsCache = { ...parsed.portabilityStats };
            }
          } else {
            this.rawState = createEmptyCatalogState();
          }
        } catch {
          this.rawState = createEmptyCatalogState();
        }
      } else {
        this.storageFormat = 'v1_snapshot';
        if (fs.existsSync(snapshotFile)) {
          try {
            const parsed = this.readCachedShardJson<SnapshotFile>(snapshotFile, 'snapshot_v1');
            if (parsed && parsed.state) {
              this.rawState = parsed.state;
              this.appliedOpIds = new Set(parsed.appliedOpIds ?? []);
            } else {
              this.rawState = createEmptyCatalogState();
            }
          } catch {
            this.rawState = createEmptyCatalogState();
          }
        } else {
          let metaName = 'UCLAssets Shared Catalog';
          let metaId = 'default';
          if (fs.existsSync(metaFile)) {
            try {
              const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as CatalogMetaFile;
              metaName = meta.catalogName || metaName;
              metaId = meta.catalogId || metaId;
            } catch {
              // ignore
            }
          }
          this.rawState = createEmptyCatalogState(metaId, metaName);
        }

        const strippedItems: Record<string, ContentItem> = {};
        for (const [id, it] of Object.entries(this.rawState.items ?? {})) {
          strippedItems[id] = this.extractItemSearchText(it);
        }
        this.rawState = { ...this.rawState, items: strippedItems };
        for (const cid of Object.keys(this.rawState.channels ?? {})) {
          this.loadedChannels.add(cid);
          this.loadedSearchTextChannels.add(cid);
        }
      }

      this.lastSnapshotSignature = snapshotSig;
      changed = true;
      didFullReset = true;
    }

    // 2. Scan ops directory
    let opFiles: string[] = [];
    if (fs.existsSync(opsDir)) {
      try {
        opFiles = fs
          .readdirSync(opsDir)
          .filter((f) => f.endsWith('.json') && !f.startsWith('.tmp_'))
          .sort();
      } catch {
        opFiles = [];
      }
    }
    this.lastOpCount = opFiles.length;

    let needsFullReplay = false;
    const unseenFiles: string[] = [];
    for (const file of opFiles) {
      if (!this.processedFiles.has(file)) {
        unseenFiles.push(file);
        if (this.lastFilenameApplied && file < this.lastFilenameApplied) {
          needsFullReplay = true;
        }
      }
    }

    if (needsFullReplay && !didFullReset) {
      return this.sync(true);
    }

    if (unseenFiles.length > 0) {
      for (const file of unseenFiles) {
        const applied = this.applyOpFileIfUnseen(opsDir, file);
        if (applied) changed = true;
      }
    }

    this.lastSyncedAt = new Date().toISOString();
    if (changed) {
      this.state = hydrateCatalogState(this.rawState, this.catalogPath);
      this.updateAllLoadedChannelStats();
      if (this.areAllChannelsLoaded()) {
        this.portabilityStatsCache = computePortabilityStats(this.rawState);
      }
      this.revision += 1;
      this.emit('updated', this.getStatus());
    }
    if (
      !this.inCategoryMigration &&
      this.connected &&
      this.revitCategoryNormVersion < REVIT_CATEGORY_NORM_VERSION
    ) {
      const migrated = this.runRevitCategoryMigrationIfNeeded();
      if (migrated) changed = true;
    }
    return changed;
  }

  private runRevitCategoryMigrationIfNeeded(): boolean {
    if (this.inCategoryMigration || !this.connected || !this.catalogPath) return false;
    if (this.revitCategoryNormVersion >= REVIT_CATEGORY_NORM_VERSION) return false;

    this.inCategoryMigration = true;
    try {
      const { taxonomy } = loadTaxonomy(this.catalogPath, this.appRoot);
      const customMap = taxonomy.revitCategoryMap;

      if (this.readOnly) {
        // Read-only fallback: normalize any currently loaded items in memory without writing to disk
        let anyChanged = false;
        for (const it of Object.values(this.rawState.items)) {
          if (normalizeItemRevitCategoryInPlace(it, customMap)) anyChanged = true;
        }
        if (anyChanged) {
          this.state = hydrateCatalogState(this.rawState, this.catalogPath);
          this.updateAllLoadedChannelStats();
          this.revision += 1;
        }
        return anyChanged;
      }

      this.ensureAllChannelsLoaded(true);
      let migratedCount = 0;
      for (const it of Object.values(this.rawState.items)) {
        if (normalizeItemRevitCategoryInPlace(it, customMap)) {
          migratedCount += 1;
        }
      }
      this.state = hydrateCatalogState(this.rawState, this.catalogPath);
      this.updateAllLoadedChannelStats();
      this.revitCategoryNormVersion = REVIT_CATEGORY_NORM_VERSION;
      const shouldCompact = this.storageFormat === 'v2_sharded' || migratedCount > 0;
      if (shouldCompact) {
        this.compact(true, true);
      }
      if (migratedCount > 0) {
        console.log(`[MIGRATE] Normalized Revit categories on ${migratedCount} item(s).`);
      }
      this.revision += 1;
      this.emit('updated', this.getStatus());
      return migratedCount > 0;
    } catch {
      return false;
    } finally {
      this.inCategoryMigration = false;
    }
  }

  private applyOpFileIfUnseen(opsDir: string, filename: string): boolean {
    const full = path.join(opsDir, filename);
    let raw: string;
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      this.processedFiles.add(filename);
      return false;
    }

    let op: CatalogOp;
    try {
      op = JSON.parse(raw) as CatalogOp;
    } catch {
      return false;
    }

    this.processedFiles.add(filename);
    if (filename > this.lastFilenameApplied) {
      this.lastFilenameApplied = filename;
    }
    if (!op || !op.opId || this.appliedOpIds.has(op.opId)) {
      return false;
    }
    if (this.storageFormat === 'v2_sharded') {
      this.pendingOps.push(op);
    }
    this.applyOpToLoadedStates(op);
    this.appliedOpIds.add(op.opId);
    return true;
  }

  private dehydratePathForStorage(rawPath: string, allowSibling = false): string {
    if (!rawPath || !this.catalogPath) return rawPath;
    if (isPortableToken(rawPath)) return rawPath;
    return toPortablePath(resolveMappedDriveToUnc(rawPath), this.catalogPath, allowSibling);
  }

  private dehydrateOpPayload<T>(type: CatalogOpType, payload: T): T {
    if (!this.catalogPath || !payload || typeof payload !== 'object') return payload;
    const p = payload as Record<string, unknown>;

    if (type === 'ITEMS_UPSERT' && Array.isArray(p.items)) {
      const nextItems = (p.items as ContentItem[]).map((item) => {
        if (!item || item.itemType !== 'file') return item;
        const existingRaw = this.rawState.items[item.id];
        const allowSibling = Boolean(
          existingRaw && isPortableToken(existingRaw.filePath) && existingRaw.filePath.includes('..')
        );
        return dehydrateItem(item, this.catalogPath, allowSibling);
      });
      return { ...p, items: nextItems } as T;
    }

    if (type === 'ITEM_PATCH' && p.patch && typeof p.patch === 'object') {
      const itemId = String(p.itemId ?? '');
      const patch = { ...(p.patch as Record<string, unknown>) };
      const hasPathChange =
        typeof patch.filePath === 'string' ||
        (patch.metadata &&
          typeof patch.metadata === 'object' &&
          (typeof (patch.metadata as Record<string, unknown>).sidecarPath === 'string' ||
            typeof (patch.metadata as Record<string, unknown>).sidecarPdfPath === 'string'));
      if (hasPathChange && itemId && !this.rawState.items[itemId]) {
        this.ensureAllChannelsLoaded(false);
      }
      const existingRaw = this.rawState.items[itemId];
      const allowSibling = Boolean(
        existingRaw && isPortableToken(existingRaw.filePath) && existingRaw.filePath.includes('..')
      );
      if (typeof patch.filePath === 'string') {
        patch.filePath = this.dehydratePathForStorage(patch.filePath, allowSibling);
      }
      if (patch.metadata && typeof patch.metadata === 'object') {
        const meta = { ...(patch.metadata as Record<string, unknown>) };
        if (typeof meta.sidecarPath === 'string') {
          meta.sidecarPath = this.dehydratePathForStorage(meta.sidecarPath, allowSibling);
        }
        if (typeof meta.sidecarPdfPath === 'string') {
          meta.sidecarPdfPath = this.dehydratePathForStorage(meta.sidecarPdfPath, allowSibling);
        }
        patch.metadata = meta;
      }
      return { ...p, patch } as T;
    }

    if (type === 'STREAM_RULE_UPSERT' && p.rule && typeof p.rule === 'object') {
      const rule = p.rule as StreamRule;
      const existingRaw = this.rawState.streamRules[rule.id];
      const allowSibling = Boolean(
        existingRaw && isPortableToken(existingRaw.rootPath) && existingRaw.rootPath.includes('..')
      );
      return {
        ...p,
        rule: dehydrateStreamRule(rule, this.catalogPath, allowSibling),
      } as T;
    }

    if (type === 'PATHS_BULK_REPLACE') {
      const nextPayload: Record<string, unknown> = { ...p };
      if (Array.isArray(p.updates)) {
        nextPayload.updates = (
          p.updates as Array<{
            itemId: string;
            newPath?: string;
            status?: string;
            sidecarPath?: string;
            sidecarPdfPath?: string;
          }>
        ).map((u) => {
          const out = { ...u };
          if (typeof out.newPath === 'string') {
            out.newPath = this.dehydratePathForStorage(out.newPath, false);
          }
          if (typeof out.sidecarPath === 'string') {
            out.sidecarPath = this.dehydratePathForStorage(out.sidecarPath, false);
          }
          if (typeof out.sidecarPdfPath === 'string') {
            out.sidecarPdfPath = this.dehydratePathForStorage(out.sidecarPdfPath, false);
          }
          return out;
        });
      }
      if (Array.isArray(p.streamRuleUpdates)) {
        nextPayload.streamRuleUpdates = (
          p.streamRuleUpdates as Array<{ ruleId: string; rootPath: string }>
        ).map((ru) => ({
          ...ru,
          rootPath: this.dehydratePathForStorage(ru.rootPath, false),
        }));
      }
      return nextPayload as T;
    }

    return payload;
  }

  public appendOp<T = Record<string, unknown>>(
    type: CatalogOpType,
    payload: T,
    author = this.getUsername(),
    skipAutoCompact = false
  ): CatalogOp<T> {
    if (!this.connected || !this.catalogPath) {
      throw new Error('No shared catalog is currently connected.');
    }
    if (this.readOnly) {
      throw new ReadOnlyCatalogError();
    }

    const nowMs = Math.max(Date.now(), this.lastOpMs);
    if (nowMs === this.lastOpMs) {
      this.sameMsSeq += 1;
    } else {
      this.lastOpMs = nowMs;
      this.sameMsSeq = 0;
    }
    const opIso = new Date(nowMs).toISOString();

    const storedPayload = this.dehydrateOpPayload(type, payload);
    const op: CatalogOp<T> = {
      opId: uuidv4(),
      timestamp: opIso,
      author,
      type,
      payload: storedPayload,
    };

    const opsDir = path.join(this.catalogPath, 'ops');
    fs.mkdirSync(opsDir, { recursive: true });
    const seqStr = String(this.sameMsSeq).padStart(6, '0');
    const filename = `${compactUtcTimestamp(op.timestamp)}_${seqStr}_${sanitizeUser(author)}_${op.opId.slice(0, 8)}.json`;
    const tmpPath = path.join(opsDir, `.tmp_${op.opId}.json`);
    const finalPath = path.join(opsDir, filename);

    try {
      fs.writeFileSync(tmpPath, JSON.stringify(op), 'utf8');
      fs.renameSync(tmpPath, finalPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        this.readOnly = true;
        throw new ReadOnlyCatalogError();
      }
      throw err;
    }

    this.sync();
    if (!skipAutoCompact) {
      this.compactIfNeeded();
    }
    return op;
  }

  public compactIfNeeded(): boolean {
    if (!this.connected || !this.catalogPath || this.readOnly) return false;
    if (this.lastOpCount <= AUTO_COMPACT_THRESHOLD) return false;
    const res = this.compact(false);
    return res.compacted;
  }

  public compact(force = false, skipReset = false): { compacted: boolean; compactedOps: number; remainingOps: number; reason?: string } {
    if (!this.connected || !this.catalogPath) {
      return { compacted: false, compactedOps: 0, remainingOps: 0, reason: 'not_connected' };
    }
    if (this.readOnly) {
      return { compacted: false, compactedOps: 0, remainingOps: this.lastOpCount, reason: 'read_only' };
    }

    const locksDir = path.join(this.catalogPath, 'locks');
    const lockFile = path.join(locksDir, 'compact.lock');
    fs.mkdirSync(locksDir, { recursive: true });

    let lockFd: number | null = null;
    try {
      lockFd = fs.openSync(lockFile, 'wx');
      fs.writeSync(lockFd, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() }));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') {
        try {
          const st = fs.statSync(lockFile);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            fs.unlinkSync(lockFile);
            lockFd = fs.openSync(lockFile, 'wx');
            fs.writeSync(lockFd, JSON.stringify({ pid: process.pid, staleReaped: true }));
          } else {
            return { compacted: false, compactedOps: 0, remainingOps: this.lastOpCount, reason: 'locked' };
          }
        } catch {
          return { compacted: false, compactedOps: 0, remainingOps: this.lastOpCount, reason: 'locked' };
        }
      } else {
        return { compacted: false, compactedOps: 0, remainingOps: this.lastOpCount, reason: String(err) };
      }
    } finally {
      if (lockFd !== null) {
        try {
          fs.closeSync(lockFd);
        } catch {
          // ignore
        }
      }
    }

    try {
      if (!skipReset) {
        this.sync(true);
      }
      this.ensureAllChannelsLoaded(true);

      const opsDir = path.join(this.catalogPath, 'ops');
      const channelsDir = path.join(this.catalogPath, 'channels');
      const searchTextDir = path.join(this.catalogPath, 'search-text');
      const manifestFile = path.join(this.catalogPath, 'manifest.json');
      const legacySnapshotFile = path.join(this.catalogPath, 'snapshot.json');
      fs.mkdirSync(channelsDir, { recursive: true });
      fs.mkdirSync(searchTextDir, { recursive: true });

      const opFiles = fs.existsSync(opsDir)
        ? fs.readdirSync(opsDir).filter((f) => f.endsWith('.json') && !f.startsWith('.tmp_')).sort()
        : [];

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const graceMs = force ? 1000 : OP_GRACE_WINDOW_MS;
      const compactedState = this.rawState;
      const compactedAppliedIds = Array.from(this.appliedOpIds);

      // Bucket items, comments, and search text by channelId
      const itemsByChannel = new Map<string, Record<string, ContentItem>>();
      const commentsByChannel = new Map<string, Record<string, CommentItem[]>>();
      const searchTextsByChannel = new Map<string, Record<string, SearchTextEntry>>();

      for (const cid of Object.keys(compactedState.channels)) {
        itemsByChannel.set(cid, {});
        commentsByChannel.set(cid, {});
        searchTextsByChannel.set(cid, {});
      }

      for (const [id, rawItem] of Object.entries(compactedState.items)) {
        if (!rawItem) continue;
        const cid = rawItem.channelId;
        if (!itemsByChannel.has(cid)) continue;
        const stripped = this.extractItemSearchText(rawItem);
        itemsByChannel.get(cid)![id] = stripped;

        const cmts = compactedState.comments[id];
        if (cmts && cmts.length > 0) {
          commentsByChannel.get(cid)![id] = cmts;
        }
        const stEntry = this.searchTexts.get(id);
        if (stEntry && stEntry.text) {
          searchTextsByChannel.get(cid)![id] = stEntry;
        }
      }

      const activeSafeFiles = new Set<string>();
      const activeSearchFiles = new Set<string>();
      const nextChannelStats: Record<string, ChannelStats> = {};

      // 1. Write per-channel shards and search-text shards first (before manifest commit)
      for (const cid of Object.keys(compactedState.channels)) {
        const safeName = this.safeShardFileName(cid);
        const shardFileName = `${safeName}.json`;
        activeSafeFiles.add(shardFileName);

        const chItems = itemsByChannel.get(cid) ?? {};
        const chComments = commentsByChannel.get(cid) ?? {};
        const shardPayload: ChannelShardFile = {
          schemaVersion: 2,
          channelId: cid,
          compactedAt: nowIso,
          items: chItems,
          comments: chComments,
        };
        const shardPath = path.join(channelsDir, shardFileName);
        const shardJson = JSON.stringify(shardPayload);
        this.writeAtomicText(shardPath, shardJson);
        this.writeLocalShardCache(shardPath, `ch_${safeName}`, shardJson);

        const chSearchTexts = searchTextsByChannel.get(cid) ?? {};
        const stPath = path.join(searchTextDir, shardFileName);
        if (Object.keys(chSearchTexts).length > 0) {
          activeSearchFiles.add(shardFileName);
          const stPayload: SearchTextShardFile = {
            schemaVersion: 2,
            channelId: cid,
            compactedAt: nowIso,
            texts: chSearchTexts,
          };
          const stJson = JSON.stringify(stPayload);
          this.writeAtomicText(stPath, stJson);
          this.writeLocalShardCache(stPath, `st_${safeName}`, stJson);
        } else if (fs.existsSync(stPath)) {
          try {
            fs.unlinkSync(stPath);
          } catch {
            // ignore
          }
        }

        // Compute channel stats
        let itemCount = 0;
        let brokenCount = 0;
        let flaggedCount = 0;
        const chMeta = compactedState.channels[cid];
        let lastModifiedAt = chMeta?.updatedAt || chMeta?.createdAt || '';
        const tagKeys = new Set<string>();
        for (const it of Object.values(chItems)) {
          itemCount += 1;
          if (it.status === 'broken_path') brokenCount += 1;
          if (it.isFlagged) flaggedCount += 1;
          if (it.updatedAt && it.updatedAt > lastModifiedAt) lastModifiedAt = it.updatedAt;
          for (const [k, vals] of Object.entries(it.tags ?? {})) {
            if (vals && vals.length > 0) tagKeys.add(k);
          }
        }
        nextChannelStats[cid] = {
          itemCount,
          tagKeys: Array.from(tagKeys).sort((a, b) => a.localeCompare(b)),
          brokenCount,
          flaggedCount,
          ...(lastModifiedAt ? { lastModifiedAt } : {}),
        };
      }

      const portabilityStats = computePortabilityStats(compactedState);

      // 2. Commit manifest.json LAST atomically so concurrent SMB readers never observe torn shards
      const manifest: ManifestFile = {
        schemaVersion: 2,
        compactedAt: nowIso,
        appliedOpIds: compactedAppliedIds,
        catalogId: compactedState.catalogId,
        catalogName: compactedState.catalogName,
        channels: compactedState.channels,
        channelGroups: compactedState.channelGroups,
        palettes: compactedState.palettes,
        relatedCategories: compactedState.relatedCategories,
        relatedLinks: compactedState.relatedLinks,
        streamRules: compactedState.streamRules,
        channelStats: nextChannelStats,
        portabilityStats,
        revitCategoryNormVersion: REVIT_CATEGORY_NORM_VERSION,
      };
      this.revitCategoryNormVersion = REVIT_CATEGORY_NORM_VERSION;
      const manifestJson = JSON.stringify(manifest, null, 2);
      this.writeAtomicText(manifestFile, manifestJson);
      this.writeLocalShardCache(manifestFile, 'manifest', manifestJson);

      // 3. Clean up orphaned channel/search-text shards & superseded legacy v1 snapshot.json
      try {
        for (const f of fs.readdirSync(channelsDir)) {
          if (f.endsWith('.json') && !f.startsWith('.tmp_') && !activeSafeFiles.has(f)) {
            try {
              fs.unlinkSync(path.join(channelsDir, f));
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
      try {
        for (const f of fs.readdirSync(searchTextDir)) {
          if (f.endsWith('.json') && !f.startsWith('.tmp_') && !activeSearchFiles.has(f)) {
            try {
              fs.unlinkSync(path.join(searchTextDir, f));
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
      if (fs.existsSync(legacySnapshotFile)) {
        try {
          fs.unlinkSync(legacySnapshotFile);
        } catch {
          // ignore
        }
      }

      // 4. Delete op files past grace window
      let removed = 0;
      let remaining = 0;
      for (const file of opFiles) {
        const full = path.join(opsDir, file);
        try {
          const st = fs.statSync(full);
          if (now - st.mtimeMs >= graceMs) {
            fs.unlinkSync(full);
            removed += 1;
          } else {
            remaining += 1;
          }
        } catch {
          // ignore
        }
      }

      this.sync(true);
      return { compacted: true, compactedOps: removed, remainingOps: remaining };
    } finally {
      try {
        if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
      } catch {
        // ignore
      }
    }
  }

  public saveThumbJpeg(jpegBuffer: Buffer): string {
    const hash = crypto.createHash('sha256').update(jpegBuffer).digest('hex');
    const localThumb = path.join(this.config.localCacheDir, 'thumbs', `${hash}.jpg`);
    if (!fs.existsSync(localThumb)) {
      this.writeAtomicBuffer(localThumb, jpegBuffer);
    }

    if (this.connected && this.catalogPath && !this.readOnly) {
      const sharedThumb = path.join(this.catalogPath, 'thumbs', `${hash}.jpg`);
      if (!fs.existsSync(sharedThumb)) {
        try {
          this.writeAtomicBuffer(sharedThumb, jpegBuffer);
        } catch {
          // non-fatal if share rejects write
        }
      }
    }
    return hash;
  }

  public getThumbBuffer(thumbId: string): Buffer | null {
    if (!/^[a-f0-9]{64}$/i.test(thumbId)) return null;
    const localThumb = path.join(this.config.localCacheDir, 'thumbs', `${thumbId}.jpg`);
    if (fs.existsSync(localThumb)) {
      try {
        return fs.readFileSync(localThumb);
      } catch {
        // fall through
      }
    }
    if (this.connected && this.catalogPath) {
      const sharedThumb = path.join(this.catalogPath, 'thumbs', `${thumbId}.jpg`);
      if (fs.existsSync(sharedThumb)) {
        try {
          const buf = fs.readFileSync(sharedThumb);
          try {
            this.writeAtomicBuffer(localThumb, buf);
          } catch {
            // ignore cache error
          }
          return buf;
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  public getPersonalPalettes(): Palette[] {
    if (!fs.existsSync(this.personalPalettesFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.personalPalettesFile, 'utf8')) as Palette[];
      return Array.isArray(parsed)
        ? parsed.map((p) => ({ ...p, scope: 'personal' as const, itemIds: (p.itemIds ?? []).slice(0, 200) }))
        : [];
    } catch {
      return [];
    }
  }

  public savePersonalPalettes(palettes: Palette[]): Palette[] {
    const normalized = palettes.map((p) => ({
      ...p,
      scope: 'personal' as const,
      itemIds: Array.from(new Set(p.itemIds ?? [])).slice(0, 200),
    }));
    this.writeAtomicText(this.personalPalettesFile, JSON.stringify(normalized, null, 2));
    return normalized;
  }

  public exportBackup(): { exportedAt: string; catalogState: CatalogState; personalPalettes: Palette[] } {
    this.sync();
    this.ensureAllChannelsLoaded(true);
    const itemsWithText: Record<string, ContentItem> = {};
    for (const [id, item] of Object.entries(this.rawState.items)) {
      const st = this.searchTexts.get(id);
      if (st && st.text) {
        itemsWithText[id] = {
          ...item,
          metadata: {
            ...item.metadata,
            extractedText: st.text,
            ...(st.source ? { extractedTextSource: st.source } : {}),
            ...(st.signature ? { extractedTextSignature: st.signature } : {}),
          },
        };
      } else {
        itemsWithText[id] = item;
      }
    }
    return {
      exportedAt: new Date().toISOString(),
      catalogState: {
        ...this.rawState,
        items: itemsWithText,
      },
      personalPalettes: this.getPersonalPalettes(),
    };
  }

  public importBackup(backup: { catalogState?: CatalogState; personalPalettes?: Palette[] }): void {
    if (!this.connected || !this.catalogPath) {
      throw new Error('No shared catalog connected.');
    }
    if (this.readOnly) {
      throw new ReadOnlyCatalogError();
    }
    if (backup.catalogState) {
      const incoming = backup.catalogState;
      const manifestFile = path.join(this.catalogPath, 'manifest.json');
      const snapshotFile = path.join(this.catalogPath, 'snapshot.json');
      const opsDir = path.join(this.catalogPath, 'ops');

      // Clear existing ops and stale v2 manifest, write snapshot, sync, and compact directly to v2 sharded
      if (fs.existsSync(opsDir)) {
        for (const f of fs.readdirSync(opsDir)) {
          if (f.endsWith('.json')) {
            try {
              fs.unlinkSync(path.join(opsDir, f));
            } catch {
              // ignore
            }
          }
        }
      }
      if (fs.existsSync(manifestFile)) {
        try {
          fs.unlinkSync(manifestFile);
        } catch {
          // ignore
        }
      }

      const snap: SnapshotFile = {
        schemaVersion: 1,
        compactedAt: new Date().toISOString(),
        appliedOpIds: [],
        state: {
          ...createEmptyCatalogState(incoming.catalogId || this.state.catalogId, incoming.catalogName || this.state.catalogName),
          ...incoming,
        },
      };
      this.writeAtomicText(snapshotFile, JSON.stringify(snap, null, 2));
      this.sync(true);
      this.compact(true);
    }
    if (Array.isArray(backup.personalPalettes)) {
      this.savePersonalPalettes(backup.personalPalettes);
    }
  }
}

function uuid4Short(): string {
  return uuidv4().slice(0, 8);
}
