import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  FileDown,
  GripVertical,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { ContentCard } from './ContentCard';

export const PaletteView: React.FC<{
  paletteId: string;
  scope: 'shared' | 'personal';
}> = ({ paletteId, scope }) => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const ensureItemsLoaded = useAppStore((s) => s.ensureItemsLoaded);
  const personalPalettes = useAppStore((s) => s.personalPalettes);
  const savePersonalPalettes = useAppStore((s) => s.savePersonalPalettes);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const setRoute = useAppStore((s) => s.setRoute);
  const rightLens = useAppStore((s) => s.rightLens);
  const setRightLens = useAppStore((s) => s.setRightLens);
  const selectedItemIds = useAppStore((s) => s.selectedItemIds);
  const selectItem = useAppStore((s) => s.selectItem);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const addToast = useAppStore((s) => s.addToast);

  const [editingMeta, setEditingMeta] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [descInput, setDescInput] = useState('');

  const palette =
    scope === 'personal'
      ? personalPalettes.find((p) => p.id === paletteId)
      : catalog.palettes[paletteId];

  useEffect(() => {
    if (palette && palette.itemIds.length > 0) {
      void ensureItemsLoaded(palette.itemIds);
    }
  }, [palette, ensureItemsLoaded]);

  const items = useMemo(() => {
    if (!palette) return [];
    return palette.itemIds.map((id) => catalog.items[id]).filter(Boolean);
  }, [palette, catalog.items]);

  if (!palette) {
    return (
      <div className="empty-state">
        <p>Palette not found.</p>
        <button className="btn" onClick={() => setRoute({ kind: 'home' })}>
          Return Home
        </button>
      </div>
    );
  }

  const canEdit = scope === 'personal' || !status?.readOnly;

  const handleRemoveFromPalette = async (itemId: string) => {
    if (scope === 'personal') {
      const next = personalPalettes.map((p) =>
        p.id === palette.id
          ? { ...p, itemIds: p.itemIds.filter((x) => x !== itemId), updatedAt: new Date().toISOString() }
          : p
      );
      await savePersonalPalettes(next);
    } else {
      await dispatchOp('PALETTE_ITEMS_UPDATE', {
        paletteId: palette.id,
        removeIds: [itemId],
      });
    }
    addToast('Removed item from palette (source channel untouched)', 'info');
  };

  const handleDeletePalette = async () => {
    if (!window.confirm(`Delete palette "${palette.name}"? Source items in Channels remain completely untouched.`)) {
      return;
    }
    if (scope === 'personal') {
      await savePersonalPalettes(personalPalettes.filter((p) => p.id !== palette.id));
    } else {
      await dispatchOp('PALETTE_DELETE', { paletteId: palette.id });
    }
    setRoute({ kind: 'home' });
    addToast(`Deleted palette "${palette.name}"`, 'info');
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim()) return;
    const now = new Date().toISOString();
    if (scope === 'personal') {
      await savePersonalPalettes(
        personalPalettes.map((p) =>
          p.id === palette.id
            ? { ...p, name: nameInput.trim(), description: descInput.trim(), updatedAt: now }
            : p
        )
      );
    } else {
      await dispatchOp('PALETTE_UPSERT', {
        palette: { ...palette, name: nameInput.trim(), description: descInput.trim(), updatedAt: now },
      });
    }
    setEditingMeta(false);
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="page-title">{palette.name}</h1>
          <p className="page-subtitle">
            {scope === 'personal' ? 'Personal Palette' : 'Shared Team Palette'} ·{' '}
            {items.length}/200 item(s)
            {palette.description ? ` · ${palette.description}` : ''}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className={`btn ${rightLens === 'palette-exporter' ? 'btn-primary' : ''}`}
            onClick={() =>
              setRightLens(rightLens === 'palette-exporter' ? null : 'palette-exporter')
            }
          >
            <FileDown size={14} /> PDF Exporter
          </button>

          {items.length > 0 && (
            <button
              className="btn"
              onClick={() => void sendToDragTray(items.map((i) => i.id), true)}
            >
              <GripVertical size={14} /> Drag All to Tray
            </button>
          )}

          {canEdit && (
            <>
              <button
                className="btn"
                onClick={() => {
                  setNameInput(palette.name);
                  setDescInput(palette.description);
                  setEditingMeta(true);
                }}
              >
                <Pencil size={14} /> Rename
              </button>
              <button className="btn btn-danger" onClick={() => void handleDeletePalette()}>
                <Trash2 size={14} /> Delete Palette
              </button>
            </>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-state">
          <p>
            This Palette is empty. Right-click or select items in any Channel and choose{' '}
            <strong>Add to Palette</strong>.
          </p>
        </div>
      ) : (
        <div className="content-grid zoom-3">
          {items.map((item) => {
            const sourceChannel = catalog.channels[item.channelId];
            return (
              <div key={item.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <ContentCard
                  item={item}
                  channelTitle={sourceChannel?.title}
                  selected={selectedItemIds.includes(item.id)}
                  onSelect={(e) =>
                    selectItem(item.id, e.ctrlKey || e.metaKey, e.shiftKey ? items : undefined)
                  }
                  onDoubleClick={() => {
                    selectItem(item.id);
                    if (item.itemType === 'url' && !item.thumbnailId) {
                      window.open(item.filePath, '_blank', 'noopener');
                    } else {
                      useAppStore.getState().openLightbox(item.id);
                    }
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, padding: '0 2px' }}>
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => setRoute({ kind: 'channel', channelId: item.channelId })}
                    title="Jump to source Channel"
                  >
                    <ArrowUpRight size={12} /> {sourceChannel?.title || 'Source Channel'}
                  </button>
                  {canEdit && (
                    <button
                      className="btn btn-sm btn-ghost"
                      style={{ color: 'var(--accent-danger)' }}
                      onClick={() => void handleRemoveFromPalette(item.id)}
                      title="Remove from palette (does not affect source channel)"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editingMeta && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSaveMeta}>
            <div className="modal-header">
              <strong>Edit Palette</strong>
              <button type="button" className="icon-btn" onClick={() => setEditingMeta(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-field">
                <label>Name</label>
                <input
                  className="input"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label>Description</label>
                <textarea
                  className="textarea"
                  rows={2}
                  value={descInput}
                  onChange={(e) => setDescInput(e.target.value)}
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setEditingMeta(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
