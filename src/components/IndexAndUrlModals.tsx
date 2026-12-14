import React, { useState } from 'react';
import { FolderOpen, Globe, Loader2, Tags, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem, FolderTagMode } from '../types/catalog';

export const IndexFolderModal: React.FC<{
  channelId: string;
  onClose: () => void;
}> = ({ channelId, onClose }) => {
  const capabilities = useAppStore((s) => s.capabilities);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const addToast = useAppStore((s) => s.addToast);

  const [pathsText, setPathsText] = useState('');
  const [includeGlobs, setIncludeGlobs] = useState('');
  const [excludeGlobs, setExcludeGlobs] = useState('');
  const [folderTagMode, setFolderTagMode] = useState<FolderTagMode>('folder_key');
  const [depthMapText, setDepthMapText] = useState('Discipline, Category, Subcategory');
  const [staticTagsText, setStaticTagsText] = useState('');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [scanning, setScanning] = useState(false);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const paths = pathsText
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);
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

    setScanning(true);
    try {
      const res = await api.scanPaths({
        channelId,
        paths,
        includeGlobs: includeGlobs
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean),
        excludeGlobs: excludeGlobs
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean),
        folderTagMode,
        depthKeyMap: depthMapText
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
        staticTags,
        skipDuplicates,
      });
      await refreshCatalog();
      addToast(
        `Indexed ${res.added} file(s)` +
          (res.skippedDuplicates ? `, skipped ${res.skippedDuplicates} duplicate(s)` : '') +
          (res.errors.length ? ` (${res.errors.length} path error)` : ''),
        res.errors.length && res.added === 0 ? 'error' : 'success'
      );
      onClose();
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-header">
          <strong>Index Folders or Files (Non-Destructive)</strong>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="form-field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="index-paths-input">Folder / File Paths (one per line)</label>
              <button type="button" className="btn btn-sm" onClick={handleBrowse}>
                <FolderOpen size={13} />{' '}
                {capabilities?.supportsNativeDialogs ? 'Browse Folder' : 'Pick Folder'}
              </button>
            </div>
            <textarea
              id="index-paths-input"
              className="textarea mono"
              rows={3}
              required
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
                value={includeGlobs}
                onChange={(e) => setIncludeGlobs(e.target.value)}
                placeholder="*.rvt, *.rfa, *.dwg, *.pdf"
              />
            </div>
            <div className="form-field">
              <label>Exclude Patterns (optional)</label>
              <input
                className="input mono"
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
              value={staticTagsText}
              onChange={(e) => setStaticTagsText(e.target.value)}
              placeholder="Library: UCLA Campus Standards, Unit: Imperial"
            />
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={skipDuplicates}
              onChange={(e) => setSkipDuplicates(e.target.checked)}
            />
            Skip duplicate file paths already indexed in this Channel
          </label>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={scanning}>
            {scanning && <Loader2 size={13} />} {scanning ? 'Indexing...' : 'Index in Place'}
          </button>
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
