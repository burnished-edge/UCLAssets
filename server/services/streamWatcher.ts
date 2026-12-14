import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { StreamRule } from '../../src/types/catalog.js';
import type { CatalogStore } from '../store/catalogStore.js';
import { indexPathsIntoChannel, normalizeComparePath } from './indexer.js';

export class StreamWatcherManager {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly store: CatalogStore;

  constructor(store: CatalogStore) {
    this.store = store;
  }

  public refreshWatchers(): void {
    const status = this.store.getStatus();
    if (!status.connected || status.readOnly) {
      this.stopAll();
      return;
    }

    const rules = this.store.getState().streamRules;
    const activeIds = new Set<string>();

    for (const rule of Object.values(rules)) {
      if (!rule.enabled || !rule.rootPath || !fs.existsSync(rule.rootPath)) continue;
      activeIds.add(rule.id);
      if (!this.watchers.has(rule.id)) {
        this.startWatcherForRule(rule);
      }
    }

    for (const [id, watcher] of this.watchers.entries()) {
      if (!activeIds.has(id)) {
        void watcher.close();
        this.watchers.delete(id);
      }
    }
  }

  public stopAll(): void {
    for (const watcher of this.watchers.values()) {
      void watcher.close();
    }
    this.watchers.clear();
  }

  public async syncRule(ruleId: string): Promise<{ added: number; updated: number; broken: number }> {
    this.store.sync();
    const rule = this.store.getState().streamRules[ruleId];
    if (!rule) throw new Error(`Stream rule not found: ${ruleId}`);
    if (!fs.existsSync(rule.rootPath)) {
      throw new Error(`Stream root folder does not exist: ${rule.rootPath}`);
    }

    const res = await indexPathsIntoChannel(this.store, {
      channelId: rule.channelId,
      paths: [rule.rootPath],
      includeGlobs: rule.includeGlobs,
      excludeGlobs: rule.excludeGlobs,
      folderTagMode: rule.folderTagMode,
      depthKeyMap: rule.depthKeyMap,
      staticTags: rule.staticTags,
      skipDuplicates: true,
      updateExisting: false,
    });

    // Mark any previously indexed items under this rule's rootPath that were deleted as broken_path
    const rootNorm = normalizeComparePath(path.resolve(rule.rootPath));
    const state = this.store.getState();
    const brokenUpdates: Array<{ itemId: string; status: 'valid' | 'broken_path' }> = [];
    for (const item of Object.values(state.items)) {
      if (item.channelId !== rule.channelId || item.itemType !== 'file') continue;
      const itemNorm = normalizeComparePath(item.filePath);
      if (!itemNorm.startsWith(rootNorm)) continue;
      const exists = fs.existsSync(item.filePath);
      if (!exists && item.status !== 'broken_path') {
        brokenUpdates.push({ itemId: item.id, status: 'broken_path' });
      } else if (exists && item.status === 'broken_path') {
        brokenUpdates.push({ itemId: item.id, status: 'valid' });
      }
    }

    if (brokenUpdates.length > 0) {
      this.store.appendOp('STATUS_BULK_UPDATE', { updates: brokenUpdates });
    }

    const brokenCount = brokenUpdates.filter((u) => u.status === 'broken_path').length;
    const summary = { added: res.added, updated: res.updated, broken: brokenCount };

    this.store.appendOp('STREAM_RULE_UPSERT', {
      rule: {
        ...rule,
        lastSyncedAt: new Date().toISOString(),
        lastResult: summary,
      },
    });

    return summary;
  }

  private startWatcherForRule(rule: StreamRule): void {
    const watcher = chokidar.watch(rule.rootPath, {
      ignoreInitial: true,
      persistent: true,
      awaitWriteFinish: { stabilityThreshold: 600, pollInterval: 150 },
      depth: 8,
    });

    watcher.on('add', (filePath) => {
      if (this.store.getStatus().readOnly) return;
      void indexPathsIntoChannel(this.store, {
        channelId: rule.channelId,
        paths: [filePath],
        includeGlobs: rule.includeGlobs,
        excludeGlobs: rule.excludeGlobs,
        folderTagMode: rule.folderTagMode,
        depthKeyMap: rule.depthKeyMap,
        staticTags: rule.staticTags,
        skipDuplicates: true,
      }).catch(() => {});
    });

    watcher.on('change', (filePath) => {
      if (this.store.getStatus().readOnly) return;
      void indexPathsIntoChannel(this.store, {
        channelId: rule.channelId,
        paths: [filePath],
        includeGlobs: rule.includeGlobs,
        excludeGlobs: rule.excludeGlobs,
        folderTagMode: rule.folderTagMode,
        depthKeyMap: rule.depthKeyMap,
        staticTags: rule.staticTags,
        skipDuplicates: false,
        updateExisting: true,
      }).catch(() => {});
    });

    watcher.on('unlink', (filePath) => {
      if (this.store.getStatus().readOnly) return;
      const targetNorm = normalizeComparePath(filePath);
      const state = this.store.getState();
      const hit = Object.values(state.items).find(
        (i) => i.channelId === rule.channelId && i.itemType === 'file' && normalizeComparePath(i.filePath) === targetNorm
      );
      if (hit && hit.status !== 'broken_path') {
        try {
          this.store.appendOp('STATUS_BULK_UPDATE', {
            updates: [{ itemId: hit.id, status: 'broken_path' }],
          });
        } catch {
          // ignore if read-only
        }
      }
    });

    watcher.on('error', () => {
      // Network share watcher errors are non-fatal
    });

    this.watchers.set(rule.id, watcher);
  }
}
