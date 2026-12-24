import React, { useEffect, useMemo, useState } from 'react';
import { Copy, ExternalLink, GripVertical, Link2, Plus, Trash2 } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem } from '../types/catalog';

export const RelatedContentLens: React.FC = () => {
  const focusedItemId = useAppStore((s) => s.focusedItemId);
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const ensureItemsLoaded = useAppStore((s) => s.ensureItemsLoaded);
  const mergeItemsIntoCache = useAppStore((s) => s.mergeItemsIntoCache);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const selectItem = useAppStore((s) => s.selectItem);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const addToast = useAppStore((s) => s.addToast);

  const [selectedCat, setSelectedCat] = useState(
    catalog.relatedCategories[0]?.name || 'Specifications'
  );
  const [linkQuery, setLinkQuery] = useState('');
  const [candidateTargets, setCandidateTargets] = useState<ContentItem[]>([]);
  const [newCategoryName, setNewCategoryName] = useState('');

  const item = focusedItemId ? catalog.items[focusedItemId] : null;

  const groupedLinks = useMemo(() => {
    if (!item) return [];
    const byCat = new Map<string, Array<{ linkId: string; otherId: string }>>();
    for (const link of Object.values(catalog.relatedLinks)) {
      if (link.sourceItemId === item.id) {
        const list = byCat.get(link.categoryName) ?? [];
        list.push({ linkId: link.id, otherId: link.targetItemId });
        byCat.set(link.categoryName, list);
      } else if (link.targetItemId === item.id) {
        const list = byCat.get(link.categoryName) ?? [];
        list.push({ linkId: link.id, otherId: link.sourceItemId });
        byCat.set(link.categoryName, list);
      }
    }
    return Array.from(byCat.entries());
  }, [catalog.relatedLinks, item]);

  useEffect(() => {
    const otherIds = groupedLinks.flatMap(([, entries]) => entries.map((e) => e.otherId));
    if (otherIds.length > 0) void ensureItemsLoaded(otherIds);
  }, [groupedLinks, ensureItemsLoaded]);

  useEffect(() => {
    if (!item || !linkQuery.trim()) {
      setCandidateTargets([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.queryItems({ query: linkQuery.trim(), limit: 15 });
        if (cancelled) return;
        mergeItemsIntoCache(res.items, res.comments);
        setCandidateTargets(res.items.filter((c) => c.id !== item.id).slice(0, 12));
      } catch {
        // ignore
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [item, linkQuery, mergeItemsIntoCache]);

  if (!item) {
    return (
      <div className="empty-state" style={{ padding: 24 }}>
        Select a Content Item to view or link related Specifications, Details, or Schedules across Channels.
      </div>
    );
  }

  const handleLink = async (targetItemId: string) => {
    await dispatchOp('RELATED_LINK_UPSERT', {
      link: {
        id: uuidv4(),
        sourceItemId: item.id,
        targetItemId,
        categoryName: selectedCat || 'Related',
        createdAt: new Date().toISOString(),
      },
    });
    setLinkQuery('');
    addToast('Linked related item', 'success');
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCategoryName.trim();
    if (!name) return;
    await dispatchOp('RELATED_CATEGORY_UPSERT', {
      category: {
        id: uuidv4(),
        name,
        order: catalog.relatedCategories.length,
      },
    });
    setSelectedCat(name);
    setNewCategoryName('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="lens-section">
        <span className="lens-label">Related Content for {item.displayName}</span>

        {groupedLinks.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            No linked assets yet. Search below to link a PDF spec, DWG detail, or Revit schedule.
          </div>
        ) : (
          groupedLinks.map(([catName, entries]) => (
            <div key={catName} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent-primary)' }}>
                {catName} ({entries.length})
              </div>
              {entries.map(({ linkId, otherId }) => {
                const other = catalog.items[otherId];
                if (!other) return null;
                const chName = catalog.channels[other.channelId]?.title ?? '';
                return (
                  <div
                    key={linkId}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <button
                        type="button"
                        style={{ fontWeight: 600, textAlign: 'left', color: 'var(--text-primary)' }}
                        onClick={() => selectItem(other.id, false)}
                      >
                        {other.displayName}
                      </button>
                      <span className={`ext-badge ${other.fileExtension}`}>
                        {other.fileExtension.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>in {chName}</div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="btn btn-sm"
                        onClick={() =>
                          other.itemType === 'url'
                            ? window.open(other.filePath, '_blank', 'noopener')
                            : void api.openFile(other.filePath)
                        }
                      >
                        <ExternalLink size={11} /> Open
                      </button>
                      <button
                        className="btn btn-sm"
                        onClick={async () => {
                          await api.copyPath(other.filePath);
                          addToast('Copied related path', 'success');
                        }}
                      >
                        <Copy size={11} /> Copy
                      </button>
                      {other.itemType === 'file' && (
                        <button
                          className="btn btn-sm"
                          onClick={() => void sendToDragTray([other.id], true)}
                        >
                          <GripVertical size={11} />
                        </button>
                      )}
                      {!status?.readOnly && (
                        <button
                          className="btn btn-sm btn-danger"
                          style={{ marginLeft: 'auto' }}
                          onClick={() => void dispatchOp('RELATED_LINK_DELETE', { linkId })}
                          title="Unlink"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {!status?.readOnly && (
        <div className="lens-section">
          <span className="lens-label">Link New Related Item</span>
          <div className="form-field">
            <label>Category</label>
            <select
              className="select"
              value={selectedCat}
              onChange={(e) => setSelectedCat(e.target.value)}
            >
              {catalog.relatedCategories.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="form-field">
            <label>Search Any Channel</label>
            <input
              className="input"
              value={linkQuery}
              onChange={(e) => setLinkQuery(e.target.value)}
              placeholder="Type filename, spec, or detail..."
            />
          </div>

          {candidateTargets.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {candidateTargets.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  className="btn btn-sm"
                  style={{ justifyContent: 'space-between' }}
                  onClick={() => void handleLink(cand.id)}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {cand.displayName}.{cand.fileExtension}
                  </span>
                  <Link2 size={12} />
                </button>
              ))}
            </div>
          )}

          <form onSubmit={handleAddCategory} style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <input
              className="input"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="New global category..."
            />
            <button type="submit" className="btn btn-sm" title="Add category">
              <Plus size={13} />
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
