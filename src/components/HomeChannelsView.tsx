import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, FolderPlus, Layers, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api, withTokenQuery } from '../api/client';
import { getSortedChannels, useAppStore, type ChannelSortField } from '../store/useAppStore';
import type { Channel, ContentItem } from '../types/catalog';
import { VirtualizedContentGrid } from './VirtualizedContentGrid';

const CHANNEL_SORT_STORAGE_BY = 'uclassets.channelSortBy';
const CHANNEL_SORT_STORAGE_DIR = 'uclassets.channelSortDir';
const VALID_CHANNEL_SORTS = new Set<ChannelSortField>([
  'name',
  'modified',
  'count',
  'created',
  'attention',
]);

function readInitialChannelSort(): { by: ChannelSortField; dir: 'asc' | 'desc' } {
  try {
    const rawBy = localStorage.getItem(CHANNEL_SORT_STORAGE_BY) as ChannelSortField | null;
    const rawDir = localStorage.getItem(CHANNEL_SORT_STORAGE_DIR);
    const by: ChannelSortField = rawBy && VALID_CHANNEL_SORTS.has(rawBy) ? rawBy : 'name';
    const dir: 'asc' | 'desc' = rawDir === 'asc' || rawDir === 'desc' ? rawDir : (by === 'name' ? 'asc' : 'desc');
    return { by, dir };
  } catch {
    return { by: 'name', dir: 'asc' };
  }
}

const CHANNEL_COLORS = [
  '#2774AE',
  '#1E4E79',
  '#2F6F5E',
  '#8C4A32',
  '#4B5563',
  '#8A6A1E',
  '#2D5A7B',
];

export const HomeChannelsView: React.FC = () => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const storeChannelStats = useAppStore((s) => s.channelStats);
  const totalItemCount = useAppStore((s) => s.totalItemCount);
  const catalogVersion = useAppStore((s) => s.catalogVersion);
  const mergeItemsIntoCache = useAppStore((s) => s.mergeItemsIntoCache);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const setActiveGroupId = useAppStore((s) => s.setActiveGroupId);
  const setRoute = useAppStore((s) => s.setRoute);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const setPendingIndexFolder = useAppStore((s) => s.setPendingIndexFolder);
  const addToast = useAppStore((s) => s.addToast);
  const selectedItemIds = useAppStore((s) => s.selectedItemIds);
  const selectItem = useAppStore((s) => s.selectItem);
  const openLightbox = useAppStore((s) => s.openLightbox);

  const [editingChannel, setEditingChannel] = useState<Partial<Channel> | null>(null);
  const [initialIndexPath, setInitialIndexPath] = useState('');
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [channelSortBy, setChannelSortBy] = useState<ChannelSortField>(() => readInitialChannelSort().by);
  const [channelSortDir, setChannelSortDir] = useState<'asc' | 'desc'>(() => readInitialChannelSort().dir);

  const updateChannelSort = useCallback((by: ChannelSortField, dir: 'asc' | 'desc') => {
    setChannelSortBy(by);
    setChannelSortDir(dir);
    try {
      localStorage.setItem(CHANNEL_SORT_STORAGE_BY, by);
      localStorage.setItem(CHANNEL_SORT_STORAGE_DIR, dir);
    } catch {
      // ignore storage errors
    }
  }, []);

  const [crossHits, setCrossHits] = useState<ContentItem[]>([]);
  const [crossTotal, setCrossTotal] = useState(0);
  const [crossHasMore, setCrossHasMore] = useState(false);
  const [crossLoading, setCrossLoading] = useState(false);
  const [crossLoadingMore, setCrossLoadingMore] = useState(false);
  const querySeqRef = useRef(0);

  const groups = useMemo(
    () => Object.values(catalog.channelGroups).sort((a, b) => a.order - b.order),
    [catalog.channelGroups]
  );

  const channels = useMemo(
    () => getSortedChannels(catalog, activeGroupId, channelSortBy, channelSortDir, storeChannelStats),
    [catalog, activeGroupId, channelSortBy, channelSortDir, storeChannelStats]
  );

  const channelStats = useMemo(() => {
    const map: Record<string, { itemCount: number; tagKeys: Set<string> }> = {};
    for (const [cid, st] of Object.entries(storeChannelStats)) {
      map[cid] = { itemCount: st.itemCount, tagKeys: new Set(st.tagKeys ?? []) };
    }
    return map;
  }, [storeChannelStats]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setCrossHits([]);
      setCrossTotal(0);
      setCrossHasMore(false);
      setCrossLoading(false);
      return;
    }
    const seq = ++querySeqRef.current;
    setCrossLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.queryItems({
          query: q,
          groupId: activeGroupId,
          sortBy: 'name',
          sortDir: 'asc',
          offset: 0,
          limit: 120,
        });
        if (seq !== querySeqRef.current) return;
        mergeItemsIntoCache(res.items, res.comments);
        setCrossHits(res.items);
        setCrossTotal(res.totalMatched);
        setCrossHasMore(res.hasMore);
      } catch {
        // ignore transient error
      } finally {
        if (seq === querySeqRef.current) setCrossLoading(false);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchQuery, activeGroupId, catalogVersion, mergeItemsIntoCache]);

  const loadMoreCrossHits = useCallback(async () => {
    const q = searchQuery.trim();
    if (!q || !crossHasMore || crossLoadingMore) return;
    const seq = querySeqRef.current;
    setCrossLoadingMore(true);
    try {
      const res = await api.queryItems({
        query: q,
        groupId: activeGroupId,
        sortBy: 'name',
        sortDir: 'asc',
        offset: crossHits.length,
        limit: 120,
      });
      if (seq !== querySeqRef.current) return;
      mergeItemsIntoCache(res.items, res.comments);
      setCrossHits((prev) => [...prev, ...res.items]);
      setCrossTotal(res.totalMatched);
      setCrossHasMore(res.hasMore);
    } catch {
      // ignore
    } finally {
      if (seq === querySeqRef.current) setCrossLoadingMore(false);
    }
  }, [searchQuery, activeGroupId, crossHasMore, crossLoadingMore, crossHits.length, mergeItemsIntoCache]);

  const crossChannelHits = useMemo(
    () => crossHits.map((it) => catalog.items[it.id] ?? it),
    [crossHits, catalog.items]
  );

  const openNewChannel = () => {
    setInitialIndexPath('');
    setEditingChannel({
      title: '',
      description: '',
      cardColor: CHANNEL_COLORS[Object.keys(catalog.channels).length % CHANNEL_COLORS.length],
      cardImageThumbId: null,
      groupIds: activeGroupId ? [activeGroupId] : [],
    });
  };

  const handleBrowseInitialFolder = async () => {
    try {
      const res = await api.pickFolder();
      if (res.supported && res.path) {
        setInitialIndexPath(res.path);
      } else if (!res.supported) {
        addToast('Paste the folder or UNC path to index below.', 'info');
      }
    } catch (err) {
      addToast(String(err), 'error');
    }
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingChannel || !editingChannel.title?.trim()) return;
    const now = new Date().toISOString();
    const isNew = !editingChannel.id;
    const folderToIndex = isNew ? initialIndexPath.trim() : '';
    const existing = editingChannel.id ? catalog.channels[editingChannel.id] : undefined;

    const ch: Channel = {
      id: editingChannel.id || uuidv4(),
      title: editingChannel.title.trim(),
      description: editingChannel.description?.trim() || '',
      cardColor: editingChannel.cardColor || '#2774AE',
      cardImageThumbId: editingChannel.cardImageThumbId ?? null,
      groupIds: editingChannel.groupIds ?? [],
      keyCardConfig: existing?.keyCardConfig ?? {
        enabled: false,
        layout: 'grid',
        keys: [],
        valueOverrides: {},
      },
      tagOrder: existing?.tagOrder ?? [],
      hiddenTagKeys: existing?.hiddenTagKeys ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    try {
      await dispatchOp('CHANNEL_UPSERT', { channel: ch });
      setEditingChannel(null);
      setInitialIndexPath('');
      addToast(isNew ? `Created channel "${ch.title}"` : `Updated "${ch.title}"`, 'success');
      if (folderToIndex) {
        setPendingIndexFolder({ channelId: ch.id, folderPath: folderToIndex });
        setRoute({ kind: 'channel', channelId: ch.id });
      }
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteChannel = async (ch: Channel, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`Delete channel "${ch.title}" and remove its indexed references from UCLAssets? (Source files on disk are never touched.)`)) {
      return;
    }
    try {
      await dispatchOp('CHANNEL_DELETE', { channelId: ch.id });
      addToast(`Deleted channel "${ch.title}"`, 'info');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleUploadChannelArt = async (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await api.uploadThumb({ dataUrl: String(reader.result) });
        setEditingChannel((prev) => (prev ? { ...prev, cardImageThumbId: res.thumbnailId } : prev));
      } catch (err) {
        addToast(err instanceof Error ? err.message : String(err), 'error');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name) return;
    try {
      await dispatchOp('CHANNEL_GROUP_UPSERT', {
        group: {
          id: uuidv4(),
          name,
          order: groups.length,
          createdAt: new Date().toISOString(),
        },
      });
      setNewGroupName('');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div>
      {/* Channel Groups Navigation Bar */}
      <div className="section-header">
        <div>
          <h1 className="page-title">{status?.catalogName || 'Channels'}</h1>
          <p className="page-subtitle">
            {Object.keys(catalog.channels).length} channel(s) ·{' '}
            {totalItemCount} indexed asset(s)
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className="btn"
            onClick={() => setShowGroupModal(true)}
            disabled={Boolean(status?.readOnly)}
          >
            <Layers size={14} /> Channel Groups
          </button>
          <button
            className="btn btn-primary"
            onClick={openNewChannel}
            disabled={Boolean(status?.readOnly)}
          >
            <Plus size={14} /> New Channel
          </button>
        </div>
      </div>

      <div className="tabs-row" style={{ marginBottom: 18, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            className={`tab-pill ${activeGroupId === null ? 'active' : ''}`}
            onClick={() => setActiveGroupId(null)}
          >
            All Channels
          </button>
          {groups.map((grp) => (
            <button
              key={grp.id}
              className={`tab-pill ${activeGroupId === grp.id ? 'active' : ''}`}
              onClick={() => setActiveGroupId(grp.id)}
            >
              {grp.name}
            </button>
          ))}
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
          <select
            className="select"
            style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
            value={channelSortBy}
            aria-label="Sort channels"
            onChange={(e) => {
              const nextBy = e.target.value as ChannelSortField;
              updateChannelSort(nextBy, nextBy === 'name' ? 'asc' : 'desc');
            }}
          >
            <option value="name">Sort: Name</option>
            <option value="modified">Sort: Date Modified</option>
            <option value="count">Sort: Asset Count</option>
            <option value="created">Sort: Date Created</option>
            <option value="attention">Sort: Needs Attention</option>
          </select>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => updateChannelSort(channelSortBy, channelSortDir === 'asc' ? 'desc' : 'asc')}
            title="Toggle channel sort direction"
          >
            {channelSortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
          </button>
        </div>
      </div>

      {/* Cross-Channel Search Results when typing in global search from Home */}
      {searchQuery.trim() && (
        <div style={{ marginBottom: 28 }}>
          <div className="section-header" style={{ marginBottom: 12 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 15 }}>
                Cross-Channel Results ({crossTotal})
              </h2>
              <p className="page-subtitle">
                Matching &ldquo;{searchQuery}&rdquo; across{' '}
                {activeGroupId ? catalog.channelGroups[activeGroupId]?.name : 'all channels'}
              </p>
            </div>
          </div>
          {crossLoading && crossChannelHits.length === 0 ? (
            <div className="empty-state">Searching across channels...</div>
          ) : crossChannelHits.length === 0 ? (
            <div className="empty-state">No indexed assets matched &ldquo;{searchQuery}&rdquo;.</div>
          ) : (
            <VirtualizedContentGrid
              items={crossChannelHits}
              gridZoom={3}
              selectedItemIds={selectedItemIds}
              getChannelTitle={(item) => catalog.channels[item.channelId]?.title}
              onSelect={(item, e) =>
                selectItem(
                  item.id,
                  e.ctrlKey || e.metaKey,
                  e.shiftKey ? crossChannelHits : undefined
                )
              }
              onDoubleClick={(item) => {
                selectItem(item.id);
                if (item.itemType === 'url' && !item.thumbnailId) {
                  window.open(item.filePath, '_blank', 'noopener');
                } else {
                  openLightbox(item.id);
                }
              }}
              onContextMenu={() => {}}
              hasMore={crossHasMore}
              loadingMore={crossLoadingMore}
              onLoadMore={() => void loadMoreCrossHits()}
            />
          )}
        </div>
      )}

      {/* 16:9 Channel Cards */}
      {channels.length === 0 ? (
        <div className="empty-state">
          <FolderPlus size={32} style={{ opacity: 0.5, marginBottom: 10 }} />
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>No Channels Here Yet</div>
          <p style={{ margin: '0 auto 14px', maxWidth: 520 }}>
            <strong>Step 1:</strong> Create a Channel (e.g. &ldquo;Revit Details&rdquo; or
            &ldquo;BIM Standards&rdquo;). <strong>Step 2:</strong> Point it to a local or network
            folder — UCLAssets automatically scans all nested subfolders without moving files.
          </p>
          {!status?.readOnly && (
            <button className="btn btn-primary" onClick={openNewChannel}>
              <Plus size={14} /> Create First Channel
            </button>
          )}
        </div>
      ) : (
        <div className="channels-grid">
          {channels.map((ch) => {
            const st = channelStats[ch.id];
            const itemCount = st?.itemCount ?? 0;
            const tagCount = st?.tagKeys.size ?? 0;
            return (
              <div
                key={ch.id}
                className="channel-card"
                onClick={() => setRoute({ kind: 'channel', channelId: ch.id })}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setRoute({ kind: 'channel', channelId: ch.id });
                }}
              >
                <div
                  className="channel-art"
                  style={{
                    background: ch.cardImageThumbId
                      ? undefined
                      : `linear-gradient(135deg, ${ch.cardColor} 0%, #141920 100%)`,
                  }}
                >
                  {ch.cardImageThumbId && (
                    <img
                      src={withTokenQuery(`/api/thumbs/${ch.cardImageThumbId}.jpg`)}
                      alt={ch.title}
                    />
                  )}
                  <div className="channel-art-scrim" />
                  <div
                    style={{
                      position: 'relative',
                      zIndex: 2,
                      display: 'flex',
                      width: '100%',
                      alignItems: 'flex-end',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span className="channel-art-title">{ch.title}</span>
                    {!status?.readOnly && (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="hover-action-btn"
                          title="Edit channel"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingChannel(ch);
                          }}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          className="hover-action-btn"
                          title="Delete channel"
                          onClick={(e) => void handleDeleteChannel(ch, e)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="channel-meta">
                  <div className="channel-desc">
                    {ch.description || 'Non-destructive AEC library channel.'}
                  </div>
                  <div className="channel-stats">
                    <span>{itemCount} asset(s)</span>
                    <span>{tagCount} tag key(s)</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Channel Create/Edit Modal */}
      {editingChannel && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveChannel}>
            <div className="modal-header">
              <strong>{editingChannel.id ? 'Edit Channel' : 'Create Channel'}</strong>
              <button type="button" className="icon-btn" onClick={() => setEditingChannel(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-field">
                <label htmlFor="channel-title">Channel Title</label>
                <input
                  id="channel-title"
                  className="input"
                  required
                  autoFocus
                  value={editingChannel.title ?? ''}
                  onChange={(e) =>
                    setEditingChannel((p) => (p ? { ...p, title: e.target.value } : p))
                  }
                  placeholder="e.g. Revit Standard Details"
                />
              </div>

              <div className="form-field">
                <label htmlFor="channel-desc">Description</label>
                <textarea
                  id="channel-desc"
                  className="textarea"
                  rows={2}
                  value={editingChannel.description ?? ''}
                  onChange={(e) =>
                    setEditingChannel((p) => (p ? { ...p, description: e.target.value } : p))
                  }
                  placeholder="Discipline scope, Revit version policy, or source drive info"
                />
              </div>

              <div className="form-field">
                <label>Card Accent Color &amp; 16:9 Artwork</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {CHANNEL_COLORS.map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() =>
                        setEditingChannel((p) => (p ? { ...p, cardColor: col } : p))
                      }
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 6,
                        background: col,
                        border:
                          editingChannel.cardColor === col
                            ? '2px solid var(--text-primary)'
                            : '1px solid transparent',
                      }}
                    />
                  ))}
                  <label className="btn btn-sm" style={{ cursor: 'pointer', marginLeft: 'auto' }}>
                    <Upload size={13} /> Upload 16:9 Image
                    <input
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadChannelArt(f);
                      }}
                    />
                  </label>
                  {editingChannel.cardImageThumbId && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setEditingChannel((p) => (p ? { ...p, cardImageThumbId: null } : p))
                      }
                    >
                      Clear Image
                    </button>
                  )}
                </div>
              </div>

              {groups.length > 0 && (
                <div className="form-field">
                  <label>Channel Groups</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {groups.map((grp) => {
                      const checked = (editingChannel.groupIds ?? []).includes(grp.id);
                      return (
                        <label
                          key={grp.id}
                          style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditingChannel((p) => {
                                if (!p) return p;
                                const cur = p.groupIds ?? [];
                                const next = checked
                                  ? cur.filter((id) => id !== grp.id)
                                  : [...cur, grp.id];
                                return { ...p, groupIds: next };
                              })
                            }
                          />
                          {grp.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {!editingChannel.id && (
                <div className="form-field">
                  <label htmlFor="channel-initial-folder">
                    Folder to Index Immediately (optional, scans all subfolders)
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      id="channel-initial-folder"
                      className="input mono"
                      value={initialIndexPath}
                      onChange={(e) => setInitialIndexPath(e.target.value)}
                      placeholder="\\Server\BIM_Library\Revit_Details"
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleBrowseInitialFolder()}
                    >
                      <FolderOpen size={14} /> Browse
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setEditingChannel(null);
                  setInitialIndexPath('');
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Channel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Channel Groups Manager Modal */}
      {showGroupModal && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="modal-header">
              <strong>Manage Channel Groups</strong>
              <button className="icon-btn" onClick={() => setShowGroupModal(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <form onSubmit={handleCreateGroup} style={{ display: 'flex', gap: 8 }}>
                <input
                  className="input"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="New group name (e.g. Revit, AutoCAD, Standards)"
                />
                <button type="submit" className="btn btn-primary">
                  Add Group
                </button>
              </form>

              {groups.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', margin: 0 }}>No channel groups defined yet.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {groups.map((grp) => (
                    <div
                      key={grp.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 6,
                      }}
                    >
                      <span>{grp.name}</span>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => void dispatchOp('CHANNEL_GROUP_DELETE', { groupId: grp.id })}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setShowGroupModal(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
