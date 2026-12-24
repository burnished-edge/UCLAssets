import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FolderOpen, Globe, Loader2, Square, Tags, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem, FolderTagMode } from '../types/catalog';

const SCAN_BATCH_SIZE = 200;

function fileBaseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export const IndexFolderModal: React.FC<{
  channelId: string;
  onClose: () => void;
  initialPath?: string;
  autoStart?: boolean;
}> = ({ channelId, onClose, initialPath, autoStart }) => {
  const capabilities = useAppStore((s) => s.capabilities);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const addToast = useAppStore((s) => s.addToast);

  const [pathsText, setPathsText] = useState(initialPath ?? '');
  const [includeGlobs, setIncludeGlobs] = useState('');
  const [excludeGlobs, setExcludeGlobs] = useState('');
  const [folderTagMode, setFolderTagMode] = useState<FolderTagMode>('folder_key');
  const [depthMapText, setDepthMapText] = useState('Discipline, Category, Subcategory');
  const [staticTagsText, setStaticTagsText] = useState('');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [phase, setPhase] = useState<'idle' | 'discovering' | 'scanning' | 'empty' | 'done'>('idle');
  const [discoverInfo, setDiscoverInfo] = useState<{
    totalFiles: number;
    subfolderCount: number;
    skippedBackups: number;
    errors: string[];
  } | null>(null);
  const [progress, setProgress] = useState<{
    processed: number;
    total: number;
    added: number;
    updated: number;
    skippedDuplicates: number;
    currentFile: string;
    ratePerSec?: number;
    errors: string[];
  } | null>(null);

  const cancelRequestedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelRequestedRef.current = true;
    };
  }, []);

  const isBusy = phase === 'discovering' || phase === 'scanning';

  const handleBrowse = async () => {
    try {
      const res = await api.pickFolder();
      if (res.supported && res.path) {
        setPathsText((prev) => (prev.trim() ? `${prev.trim()}\n${res.path}` : res.path!));
      } else {
        addToast('Paste the UNC or local folder path(s) below.', 'info');
      }
    } catch (err) {
      addToast(String(err), 'error');
    }
  };

  const runScan = useCallback(
    async (overridePaths?: string[]) => {
      const paths = (
        overridePaths ??
        pathsText
          .split(/\r?\n/)
          .map((p) => p.trim())
          .filter(Boolean)
      ).filter(Boolean);
      if (paths.length === 0) return;

      const staticTags: Record<string, string[]> = {};
      for (const part of staticTagsText.split(',')) {
        const idx = part.indexOf(':');
        if (idx > 0) {
          const k = part.slice(0, idx).trim();
          const v = part.slice(idx + 1).trim();
          if (k && v) {
            staticTags[k] = [...(staticTags[k] ?? []), v];
          }
        }
      }

      const incList = includeGlobs
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean);
      const excList = excludeGlobs
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean);
      const depthKeys = depthMapText
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);

      cancelRequestedRef.current = false;
      setPhase('discovering');
      setDiscoverInfo(null);
      setProgress(null);

      try {
        const disc = await api.discoverPaths({
          paths,
          includeGlobs: incList,
          excludeGlobs: excList,
        });
        if (!mountedRef.current || cancelRequestedRef.current) return;

        setDiscoverInfo({
          totalFiles: disc.totalFiles,
          subfolderCount: disc.subfolderCount,
          skippedBackups: disc.skippedBackups,
          errors: disc.errors,
        });

        if (disc.totalFiles === 0) {
          setPhase('empty');
          return;
        }

        setPhase('scanning');
        let totalAdded = 0;
        let totalUpdated = 0;
        let totalSkipped = 0;
        let lastOpCount = 0;
        const allErrors: string[] = [...disc.errors];
        const scanStartMs = Date.now();

        setProgress({
          processed: 0,
          total: disc.totalFiles,
          added: 0,
          updated: 0,
          skippedDuplicates: 0,
          currentFile: fileBaseName(disc.entries[0].filePath),
          errors: [...allErrors],
        });

        let processed = 0;
        for (let i = 0; i < disc.entries.length; i += SCAN_BATCH_SIZE) {
          if (!mountedRef.current || cancelRequestedRef.current) break;
          const batch = disc.entries.slice(i, i + SCAN_BATCH_SIZE);
          setProgress((prev) =>
            prev ? { ...prev, currentFile: fileBaseName(batch[0].filePath) } : prev
          );

          const res = await api.scanPaths({
            channelId,
            paths,
            includeGlobs: incList,
            excludeGlobs: excList,
            folderTagMode,
            depthKeyMap: depthKeys,
            staticTags,
            skipDuplicates,
            discoveredEntries: batch,
            returnCatalog: false,
            deferCompact: true,
          });
          if (!mountedRef.current) return;

          totalAdded += res.added;
          totalUpdated += res.updated;
          totalSkipped += res.skippedDuplicates;
          lastOpCount = res.status?.opCount ?? lastOpCount;
          if (res.errors?.length) allErrors.push(...res.errors);
          processed = Math.min(disc.totalFiles, i + batch.length);
          const elapsedSec = Math.max(0.1, (Date.now() - scanStartMs) / 1000);
          const ratePerSec = Math.round((processed / elapsedSec) * 10) / 10;

          setProgress({
            processed,
            total: disc.totalFiles,
            added: totalAdded,
            updated: totalUpdated,
            skippedDuplicates: totalSkipped,
            currentFile: fileBaseName(batch[batch.length - 1].filePath),
            ratePerSec,
            errors: [...allErrors],
          });
        }

        if (!mountedRef.current) return;

        // Fold new ops into sharded v2 snapshots & refresh manifest ONCE after all batches complete
        if (totalAdded > 0 || totalUpdated > 0) {
          if (lastOpCount > 0 || totalAdded + totalUpdated >= 10) {
            try {
              await api.compact(false);
            } catch {
              // non-fatal if another peer holds compact lock
            }
          }
          await refreshCatalog();
        }

        if (!mountedRef.current) return;

        if (cancelRequestedRef.current) {
          addToast(
            `Stopped after indexing ${processed} of ${disc.totalFiles} file(s) (${totalAdded} added` +
              (totalSkipped ? `, ${totalSkipped} skipped` : '') +
              ')',
            'info'
          );
          setPhase('done');
        } else {
          addToast(
            `Indexed ${totalAdded} file(s) across ${disc.subfolderCount} subfolder(s)` +
              (totalSkipped ? `, skipped ${totalSkipped} duplicate(s)` : '') +
              (allErrors.length ? ` (${allErrors.length} error)` : ''),
            allErrors.length && totalAdded === 0 ? 'error' : 'success'
          );
          if (allErrors.length === 0) {
            onClose();
          } else {
            setPhase('done');
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        await refreshCatalog().catch(() => {});
        addToast(err instanceof Error ? err.message : String(err), 'error');
        setPhase('idle');
      }
    },
    [
      pathsText,
      staticTagsText,
      includeGlobs,
      excludeGlobs,
      depthMapText,
      channelId,
      folderTagMode,
      skipDuplicates,
      refreshCatalog,
      addToast,
      onClose,
    ]
  );

  useEffect(() => {
    if (autoStart && initialPath?.trim() && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void runScan([initialPath.trim()]);
    }
  }, [autoStart, initialPath, runScan]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (phase === 'done') {
      onClose();
      return;
    }
    await runScan();
  };

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <strong>Index Folders or Files (Non-Destructive)</strong>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              cancelRequestedRef.current = true;
              onClose();
            }}
          >
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="info-callout">
            Recursively scans the folder(s) below and <strong>all nested subfolders</strong> in
            place without moving or modifying any Revit/CAD files.
          </div>

          <div className="form-field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="index-paths-input">Folder / File Paths (one per line)</label>
              <button type="button" className="btn btn-sm" onClick={handleBrowse} disabled={isBusy}>
                <FolderOpen size={13} />{' '}
                {capabilities?.supportsNativeDialogs ? 'Browse Folder' : 'Pick Folder'}
              </button>
            </div>
            <textarea
              id="index-paths-input"
              className="textarea mono"
              rows={3}
              required
              disabled={isBusy}
              value={pathsText}
              onChange={(e) => setPathsText(e.target.value)}
              placeholder={'\\\\Server01\\BIM_Library\\Revit_Details\nZ:\\CAD_Standards'}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="form-field">
              <label>Include Patterns (optional)</label>
              <input
                className="input mono"
                disabled={isBusy}
                value={includeGlobs}
                onChange={(e) => setIncludeGlobs(e.target.value)}
                placeholder="*.rvt, *.rfa, *.dwg, *.pdf"
              />
            </div>
            <div className="form-field">
              <label>Exclude Patterns (optional)</label>
              <input
                className="input mono"
                disabled={isBusy}
                value={excludeGlobs}
                onChange={(e) => setExcludeGlobs(e.target.value)}
                placeholder="*Archive*, *.bak"
              />
            </div>
          </div>

          <div className="form-field">
            <label>Folder Hierarchy Auto-Tagging</label>
            <select
              className="select"
              disabled={isBusy}
              value={folderTagMode}
              onChange={(e) => setFolderTagMode(e.target.value as FolderTagMode)}
            >
              <option value="folder_key">Store folder segments under "Folder" tag</option>
              <option value="depth_map">Map folder depth levels to custom Tag Keys</option>
              <option value="none">Do not generate folder tags</option>
            </select>
          </div>

          {folderTagMode === 'depth_map' && (
            <div className="form-field">
              <label>Depth Key Mapping (comma-separated, outer → inner)</label>
              <input
                className="input"
                disabled={isBusy}
                value={depthMapText}
                onChange={(e) => setDepthMapText(e.target.value)}
                placeholder="Discipline, Category, Subcategory"
              />
            </div>
          )}

          <div className="form-field">
            <label>Additional Static Tags (optional, Key: Value comma-separated)</label>
            <input
              className="input"
              disabled={isBusy}
              value={staticTagsText}
              onChange={(e) => setStaticTagsText(e.target.value)}
              placeholder="Library: UCLA Campus Standards, Unit: Imperial"
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              disabled={isBusy}
              checked={skipDuplicates}
              onChange={(e) => setSkipDuplicates(e.target.checked)}
            />
            Skip duplicate file paths already indexed in this Channel
          </label>

          {phase === 'discovering' && (
            <div className="info-callout" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Loader2 size={15} className="spin" />
              <span>Discovering files across folders and subfolders...</span>
            </div>
          )}

          {phase === 'empty' && discoverInfo && (
            <div className="panel-card" style={{ borderColor: 'var(--accent-gold)', padding: '10px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                <AlertTriangle size={15} color="var(--accent-gold)" />
                <span>
                  0 matching files found across {discoverInfo.subfolderCount} subfolder(s)
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                {discoverInfo.skippedBackups > 0 && (
                  <div>
                    Skipped {discoverInfo.skippedBackups} Revit backup file(s) (e.g. <code className="mono">.0001.rvt</code>).
                  </div>
                )}
                {discoverInfo.errors.length > 0 ? (
                  <div style={{ color: 'var(--accent-danger)', marginTop: 4 }}>
                    {discoverInfo.errors.slice(0, 4).map((er, idx) => (
                      <div key={idx} className="mono">
                        {er}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div>
                    Check that the folder path is reachable from Windows Explorer and verify Include/Exclude filters.
                  </div>
                )}
              </div>
            </div>
          )}

          {(phase === 'scanning' || phase === 'done') && progress && (
            <div
              className="panel-card"
              style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12.5,
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 600 }}>
                  {phase === 'scanning' ? (
                    <Loader2 size={14} className="spin" color="var(--accent-primary)" />
                  ) : (
                    <CheckCircle2 size={14} color="var(--accent-success)" />
                  )}
                  <span>
                    Indexed {progress.processed} / {progress.total} file(s)
                    {discoverInfo ? ` across ${discoverInfo.subfolderCount} subfolder(s)` : ''}
                  </span>
                </span>
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {progress.ratePerSec && progress.ratePerSec > 0 ? `${progress.ratePerSec} files/s · ` : ''}
                  {Math.round((progress.processed / Math.max(1, progress.total)) * 100)}%
                </span>
              </div>

              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${Math.round((progress.processed / Math.max(1, progress.total)) * 100)}%`,
                  }}
                />
              </div>

              {phase === 'scanning' && progress.currentFile && (
                <div
                  className="mono"
                  style={{
                    fontSize: 11,
                    color: 'var(--text-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Processing: {progress.currentFile}
                </div>
              )}

              {phase === 'done' && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Added {progress.added}, skipped {progress.skippedDuplicates} duplicate(s)
                  {progress.errors.length > 0 ? `, ${progress.errors.length} error(s)` : ''}.
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            onClick={() => {
              cancelRequestedRef.current = true;
              onClose();
            }}
          >
            {phase === 'done' ? 'Close' : 'Cancel'}
          </button>
          {phase === 'scanning' ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                cancelRequestedRef.current = true;
              }}
            >
              <Square size={12} /> Stop
            </button>
          ) : (
            phase !== 'done' && (
              <button type="submit" className="btn btn-primary" disabled={isBusy}>
                {isBusy && <Loader2 size={13} className="spin" />}{' '}
                {phase === 'discovering' ? 'Scanning Subfolders...' : 'Index in Place'}
              </button>
            )
          )}
        </div>
      </form>
    </div>
  );
};

export const AddUrlModal: React.FC<{
  channelId: string;
  onClose: () => void;
}> = ({ channelId, onClose }) => {
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const addToast = useAppStore((s) => s.addToast);

  const [urlInput, setUrlInput] = useState('');
  const [title, setTitle] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [fetching, setFetching] = useState(false);
  const [thumbId, setThumbId] = useState<string | null>(null);
  const [faviconUrl, setFaviconUrl] = useState<string | null>(null);

  const handleFetchMeta = async () => {
    if (!urlInput.trim()) return;
    setFetching(true);
    try {
      const meta = await api.fetchUrlMetadata(urlInput.trim());
      setUrlInput(meta.url);
      if (!title.trim()) setTitle(meta.title);
      setThumbId(meta.thumbnailId);
      setFaviconUrl(meta.faviconUrl);
    } catch {
      // ignore offline
    } finally {
      setFetching(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlInput.trim();
    if (!raw) return;

    let finalUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    let finalTitle = title.trim();
    let finalThumbId = thumbId;
    let finalFavicon = faviconUrl;

    if (!finalTitle) {
      setFetching(true);
      try {
        const meta = await api.fetchUrlMetadata(finalUrl);
        finalUrl = meta.url;
        finalTitle = meta.title;
        finalThumbId = finalThumbId ?? meta.thumbnailId;
        finalFavicon = finalFavicon ?? meta.faviconUrl;
      } catch {
        finalTitle = finalUrl;
      } finally {
        setFetching(false);
      }
    }

    const tags: Record<string, string[]> = { 'File Type': ['URL'] };
    for (const part of tagsText.split(',')) {
      const idx = part.indexOf(':');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k && v) tags[k] = [...(tags[k] ?? []), v];
      }
    }

    const now = new Date().toISOString();
    const item: ContentItem = {
      id: uuidv4(),
      channelId,
      displayName: finalTitle || finalUrl,
      filePath: finalUrl,
      fileExtension: 'url',
      fileSize: 0,
      fileModifiedAt: now,
      itemType: 'url',
      thumbnailId: finalThumbId,
      thumbnailSource: finalThumbId ? 'favicon' : 'fallback',
      thumbnailNeedsReview: !finalThumbId,
      status: 'valid',
      isFlagged: false,
      tags,
      metadata: {
        urlTitle: finalTitle,
        faviconUrl: finalFavicon ?? undefined,
      },
      createdAt: now,
      updatedAt: now,
    };

    try {
      await dispatchOp('ITEMS_UPSERT', { items: [item] });
      addToast(`Indexed URL "${item.displayName}"`, 'success');
      onClose();
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Globe size={16} color="var(--accent-primary)" />
            <strong>Add Web URL Asset</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-field">
            <label>Web URL</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="input mono"
                required
                autoFocus
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://docs.google.com/... or manufacturer spec portal"
              />
              <button
                type="button"
                className="btn"
                onClick={() => void handleFetchMeta()}
                disabled={!urlInput.trim() || fetching}
              >
                {fetching ? 'Fetching...' : 'Fetch Title'}
              </button>
            </div>
          </div>

          <div className="form-field">
            <label>Display Name (auto-filled from page title when available)</label>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="UCLA Campus Design Guidelines"
            />
          </div>

          <div className="form-field">
            <label>Tags (optional, Key: Value comma-separated)</label>
            <input
              className="input"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="Category: Standards, Source: Manufacturer"
            />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={fetching}>
            Add URL
          </button>
        </div>
      </form>
    </div>
  );
};

export const AddToPaletteModal: React.FC<{
  itemIds: string[];
  onClose: () => void;
}> = ({ itemIds, onClose }) => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const personalPalettes = useAppStore((s) => s.personalPalettes);
  const addItemsToPalette = useAppStore((s) => s.addItemsToPalette);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const savePersonalPalettes = useAppStore((s) => s.savePersonalPalettes);
  const addToast = useAppStore((s) => s.addToast);

  const [newName, setNewName] = useState('');

  const allPalettes = [
    ...Object.values(catalog.palettes),
    ...personalPalettes,
  ];

  const handleQuickCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const scope = status?.readOnly ? 'personal' : 'shared';
    const id = uuidv4();
    const palette = {
      id,
      name,
      description: '',
      scope: scope as 'shared' | 'personal',
      itemIds: itemIds.slice(0, 200),
      createdAt: now,
      updatedAt: now,
    };

    try {
      if (scope === 'personal') {
        await savePersonalPalettes([...personalPalettes, palette]);
      } else {
        await dispatchOp('PALETTE_UPSERT', { palette });
      }
      addToast(`Created "${name}" with ${palette.itemIds.length} item(s)`, 'success');
      onClose();
    } catch (err) {
      addToast(String(err), 'error');
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-header">
          <strong>Add {itemIds.length} Item(s) to Palette</strong>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          {allPalettes.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {allPalettes.map((pal) => (
                <button
                  key={pal.id}
                  className="btn"
                  style={{ justifyContent: 'space-between' }}
                  onClick={async () => {
                    await addItemsToPalette(pal.id, pal.scope, itemIds);
                    onClose();
                  }}
                >
                  <span>
                    {pal.name}{' '}
                    <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                      ({pal.scope === 'personal' ? 'Personal' : 'Shared'})
                    </span>
                  </span>
                  <span className="mono" style={{ fontSize: 11 }}>
                    {pal.itemIds.length}/200
                  </span>
                </button>
              ))}
            </div>
          )}

          <form onSubmit={handleQuickCreateAndAdd} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input
              className="input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Or create a new palette..."
            />
            <button type="submit" className="btn btn-primary" disabled={!newName.trim()}>
              Create &amp; Add
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

export const BulkTagModal: React.FC<{
  itemIds: string[];
  onClose: () => void;
}> = ({ itemIds, onClose }) => {
  const catalog = useAppStore((s) => s.catalog);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const addToast = useAppStore((s) => s.addToast);

  const [keyName, setKeyName] = useState('');
  const [valText, setValText] = useState('');

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = keyName.trim();
    const vals = valText
      .split('|')
      .map((v) => v.trim())
      .filter(Boolean);
    if (!k || vals.length === 0) return;

    const updates = itemIds
      .map((id) => catalog.items[id])
      .filter(Boolean)
      .map((item) => {
        const existing = item.tags[k] ?? [];
        const merged = Array.from(new Set([...existing, ...vals]));
        return {
          itemId: item.id,
          tags: { ...item.tags, [k]: merged },
        };
      });

    try {
      await dispatchOp('TAGS_BULK_APPLY', { updates });
      addToast(`Tagged ${updates.length} item(s) with ${k}`, 'success');
      onClose();
    } catch (err) {
      addToast(String(err), 'error');
    }
  };

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={handleApply}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tags size={16} color="var(--accent-primary)" />
            <strong>Bulk Tag {itemIds.length} Item(s)</strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-field">
            <label>Tag Key</label>
            <input
              className="input"
              required
              autoFocus
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="e.g. Discipline, CSI Division, Project"
            />
          </div>
          <div className="form-field">
            <label>Tag Value(s) — separate multiple with |</label>
            <input
              className="input"
              required
              value={valText}
              onChange={(e) => setValText(e.target.value)}
              placeholder="e.g. Exterior | Envelope"
            />
          </div>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Apply Tags
          </button>
        </div>
      </form>
    </div>
  );
};
