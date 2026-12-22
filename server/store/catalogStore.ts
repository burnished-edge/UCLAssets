import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type {
  AppConfig,
  CatalogOp,
  CatalogOpType,
  CatalogState,
  CatalogStatus,
  Palette,
} from '../../src/types/catalog.js';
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

export class CatalogStore extends EventEmitter {
  private readonly configDir: string;
  private readonly configFile: string;
  private readonly personalPalettesFile: string;
  private readonly appRoot: string;

  private config: AppConfig;
  private state: CatalogState = createEmptyCatalogState();
  private snapshotState: CatalogState = createEmptyCatalogState();
  private snapshotAppliedOpIds = new Set<string>();
  private appliedOpIds = new Set<string>();
  private processedFiles = new Set<string>();
  private lastFilenameApplied = '';
  private lastSnapshotSignature = '';
  private lastOpCount = 0;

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
    this.configDir = opts?.configDir ? path.resolve(opts.configDir) : resolveConfigDir();
    this.appRoot = opts?.appRoot ? path.resolve(opts.appRoot) : resolveAppRoot();
    fs.mkdirSync(this.configDir, { recursive: true });
    this.configFile = path.join(this.configDir, 'config.json');
    this.personalPalettesFile = path.join(this.configDir, 'personal_palettes.json');
    this.config = this.loadOrInitConfig();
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

  private loadOrInitConfig(): AppConfig {
    const defaultCache = path.join(this.configDir, 'cache');
    let loaded: Partial<AppConfig> = {};
    if (fs.existsSync(this.configFile)) {
      try {
        loaded = JSON.parse(fs.readFileSync(this.configFile, 'utf8')) as Partial<AppConfig>;
      } catch {
        loaded = {};
      }
    }

    // Fallback to <appRoot>/uclassets.config.json (plus legacy windows/ or app/ subdirs) if user hasn't configured one yet
    if (!loaded.sharedCatalogPath) {
      const seedCandidates = [
        path.join(this.appRoot, 'uclassets.config.json'),
        path.join(this.appRoot, 'windows', 'uclassets.config.json'),
        path.join(this.appRoot, 'app', 'uclassets.config.json'),
      ];
      for (const seedFile of seedCandidates) {
        if (fs.existsSync(seedFile)) {
          try {
            const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8')) as { sharedCatalogPath?: string };
            if (seed.sharedCatalogPath && typeof seed.sharedCatalogPath === 'string') {
              loaded.sharedCatalogPath = seed.sharedCatalogPath;
              break;
            }
          } catch {
            // ignore malformed seed file
          }
        }
      }
    }

    const cfg: AppConfig = {
      sharedCatalogPath: loaded.sharedCatalogPath ?? null,
      localCacheDir: loaded.localCacheDir || defaultCache,
      theme: loaded.theme === 'light' ? 'light' : 'dark',
      showTooltips: loaded.showTooltips !== false,
      recentCatalogs: Array.isArray(loaded.recentCatalogs) ? loaded.recentCatalogs : [],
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
    return { ...this.config };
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

  public getStatus(): CatalogStatus {
    return {
      connected: this.connected,
      catalogPath: this.catalogPath,
      catalogName: this.state.catalogName,
      readOnly: this.readOnly,
      revision: this.revision,
      opCount: this.lastOpCount,
      lastSyncedAt: this.lastSyncedAt,
      error: this.lastError,
    };
  }

  public getState(): CatalogState {
    return this.state;
  }

  public testCatalogPath(rawPath: string): TestPathResult {
    const trimmed = String(rawPath ?? '').trim();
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
    const targetPath = path.resolve(String(rawPath ?? '').trim());
    if (!targetPath) {
      throw new Error('Catalog path cannot be empty.');
    }

    const metaFile = path.join(targetPath, 'catalog.meta.json');
    const opsDir = path.join(targetPath, 'ops');
    const thumbsDir = path.join(targetPath, 'thumbs');
    const locksDir = path.join(targetPath, 'locks');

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
      const catalogId = uuidv4();
      const meta: CatalogMetaFile = {
        schemaVersion: 1,
        catalogId,
        catalogName,
        createdAt: new Date().toISOString(),
      };
      if (!fs.existsSync(metaFile)) {
        this.writeAtomicText(metaFile, JSON.stringify(meta, null, 2));
      }
      const snapshotPath = path.join(targetPath, 'snapshot.json');
      if (!fs.existsSync(snapshotPath)) {
        const empty = createEmptyCatalogState(catalogId, catalogName);
        const snap: SnapshotFile = {
          schemaVersion: 1,
          compactedAt: new Date().toISOString(),
          appliedOpIds: [],
          state: empty,
        };
        this.writeAtomicText(snapshotPath, JSON.stringify(snap, null, 2));
      }
    } else {
      // Ensure subdirs exist if writable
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

  public sync(forceReset = false): boolean {
    if (!this.connected || !this.catalogPath) return false;

    const metaFile = path.join(this.catalogPath, 'catalog.meta.json');
    const snapshotFile = path.join(this.catalogPath, 'snapshot.json');
    const opsDir = path.join(this.catalogPath, 'ops');

    let changed = forceReset;

    // 1. Check snapshot signature
    let snapshotSig = 'none';
    if (fs.existsSync(snapshotFile)) {
      try {
        const st = fs.statSync(snapshotFile);
        snapshotSig = `${st.mtimeMs}:${st.size}`;
      } catch {
        snapshotSig = 'none';
      }
    }

    if (forceReset || snapshotSig !== this.lastSnapshotSignature) {
      if (fs.existsSync(snapshotFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as SnapshotFile;
          if (parsed && parsed.state) {
            this.snapshotState = parsed.state;
            this.snapshotAppliedOpIds = new Set(parsed.appliedOpIds ?? []);
          }
        } catch {
          // If snapshot is mid-write or invalid, keep existing snapshotState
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
        this.snapshotState = createEmptyCatalogState(metaId, metaName);
        this.snapshotAppliedOpIds = new Set();
      }

      this.state = this.snapshotState;
      this.appliedOpIds = new Set(this.snapshotAppliedOpIds);
      this.processedFiles.clear();
      this.lastFilenameApplied = '';
      this.lastSnapshotSignature = snapshotSig;
      changed = true;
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

    // Detect if any unseen op sorts BEFORE an already-applied op (clock skew / delayed upload)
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

    if (needsFullReplay) {
      this.state = this.snapshotState;
      this.appliedOpIds = new Set(this.snapshotAppliedOpIds);
      this.processedFiles.clear();
      this.lastFilenameApplied = '';
      for (const file of opFiles) {
        this.applyOpFileIfUnseen(opsDir, file);
      }
      changed = true;
    } else if (unseenFiles.length > 0) {
      for (const file of unseenFiles) {
        const applied = this.applyOpFileIfUnseen(opsDir, file);
        if (applied) changed = true;
      }
    }

    this.lastSyncedAt = new Date().toISOString();
    if (changed) {
      this.revision += 1;
      this.emit('updated', this.getStatus());
    }
    return changed;
  }

  private applyOpFileIfUnseen(opsDir: string, filename: string): boolean {
    const full = path.join(opsDir, filename);
    let raw: string;
    try {
      raw = fs.readFileSync(full, 'utf8');
    } catch {
      // May have been compacted away by another peer; ignore gracefully
      this.processedFiles.add(filename);
      return false;
    }

    let op: CatalogOp;
    try {
      op = JSON.parse(raw) as CatalogOp;
    } catch {
      // Ignore corrupt/incomplete op file
      return false;
    }

    this.processedFiles.add(filename);
    if (filename > this.lastFilenameApplied) {
      this.lastFilenameApplied = filename;
    }
    if (!op || !op.opId || this.appliedOpIds.has(op.opId)) {
      return false;
    }
    this.state = applyOp(this.state, op);
    this.appliedOpIds.add(op.opId);
    return true;
  }

  public appendOp<T = Record<string, unknown>>(
    type: CatalogOpType,
    payload: T,
    author = this.getUsername()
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

    const op: CatalogOp<T> = {
      opId: uuidv4(),
      timestamp: opIso,
      author,
      type,
      payload,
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
    this.compactIfNeeded();
    return op;
  }

  public compactIfNeeded(): boolean {
    if (!this.connected || !this.catalogPath || this.readOnly) return false;
    if (this.lastOpCount <= AUTO_COMPACT_THRESHOLD) return false;
    const res = this.compact(false);
    return res.compacted;
  }

  public compact(force = false): { compacted: boolean; compactedOps: number; remainingOps: number; reason?: string } {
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
      this.sync(true);
      const opsDir = path.join(this.catalogPath, 'ops');
      const snapshotFile = path.join(this.catalogPath, 'snapshot.json');
      const opFiles = fs.existsSync(opsDir)
        ? fs.readdirSync(opsDir).filter((f) => f.endsWith('.json') && !f.startsWith('.tmp_')).sort()
        : [];

      const now = Date.now();
      const graceMs = force ? 1000 : OP_GRACE_WINDOW_MS;
      const compactedState = this.state;
      const compactedAppliedIds = Array.from(this.appliedOpIds);

      const snapshot: SnapshotFile = {
        schemaVersion: 1,
        compactedAt: new Date().toISOString(),
        appliedOpIds: compactedAppliedIds,
        state: compactedState,
      };
      this.writeAtomicText(snapshotFile, JSON.stringify(snapshot, null, 2));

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
    return {
      exportedAt: new Date().toISOString(),
      catalogState: this.state,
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
      const snapshotFile = path.join(this.catalogPath, 'snapshot.json');
      const opsDir = path.join(this.catalogPath, 'ops');

      // Clear existing ops and replace snapshot atomically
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
    }
    if (Array.isArray(backup.personalPalettes)) {
      this.savePersonalPalettes(backup.personalPalettes);
    }
  }
}

function uuid4Short(): string {
  return uuidv4().slice(0, 8);
}
