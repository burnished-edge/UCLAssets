import React, { useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  FolderSync,
  Home,
  Plus,
  Power,
  Settings,
  User,
  Users,
  X,
} from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { useAppStore } from '../store/useAppStore';
import type { Palette } from '../types/catalog';

export const LeftNavRail: React.FC = () => {
  const navCollapsed = useAppStore((s) => s.navCollapsed);
  const toggleNavCollapsed = useAppStore((s) => s.toggleNavCollapsed);
  const route = useAppStore((s) => s.route);
  const setRoute = useAppStore((s) => s.setRoute);
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const personalPalettes = useAppStore((s) => s.personalPalettes);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const savePersonalPalettes = useAppStore((s) => s.savePersonalPalettes);
  const quitApp = useAppStore((s) => s.quitApp);
  const addToast = useAppStore((s) => s.addToast);

  const [showNewPalette, setShowNewPalette] = useState(false);
  const [palName, setPalName] = useState('');
  const [palDesc, setPalDesc] = useState('');
  const [palScope, setPalScope] = useState<'shared' | 'personal'>(
    status?.readOnly ? 'personal' : 'shared'
  );

  const brokenCount = Object.values(catalog.items).filter((i) => i.status === 'broken_path').length;
  const activeStreamCount = Object.values(catalog.streamRules).filter((r) => r.enabled).length;
  const sharedPalettes = Object.values(catalog.palettes).sort((a, b) => a.name.localeCompare(b.name));
  const sortedPersonal = [...personalPalettes].sort((a, b) => a.name.localeCompare(b.name));

  const handleCreatePalette = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = palName.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const id = uuidv4();
    const effectiveScope = status?.readOnly ? 'personal' : palScope;
    const palette: Palette = {
      id,
      name,
      description: palDesc.trim(),
      scope: effectiveScope,
      itemIds: [],
      createdAt: now,
      updatedAt: now,
    };

    try {
      if (effectiveScope === 'personal') {
        await savePersonalPalettes([...personalPalettes, palette]);
      } else {
        await dispatchOp('PALETTE_UPSERT', { palette });
      }
      setShowNewPalette(false);
      setPalName('');
      setPalDesc('');
      setRoute({ kind: 'palette', paletteId: id, scope: effectiveScope });
      addToast(`Created palette "${name}"`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <>
      <aside className={`nav-rail ${navCollapsed ? 'collapsed' : ''}`}>
        <div className="nav-brand">
          <div className="brand-mark">
            <img src="./favicon.svg" alt="UCLAssets" className="brand-badge-img" />
            {!navCollapsed && (
              <div className="brand-text">
                <span className="brand-name">UCLAssets</span>
                <span className="brand-sub">AEC Content Hub</span>
              </div>
            )}
          </div>
          <button
            className="icon-btn"
            onClick={toggleNavCollapsed}
            title={navCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={navCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {navCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        <div className="nav-scroll">
          <div>
            {!navCollapsed && <div className="nav-section-header"><span>Library</span></div>}
            <button
              className={`nav-item ${route.kind === 'home' || route.kind === 'channel' ? 'active' : ''}`}
              onClick={() => setRoute({ kind: 'home' })}
              title="Home (Channels)"
            >
              <Home size={16} />
              {!navCollapsed && <span className="nav-item-label">Home</span>}
              {!navCollapsed && (
                <span className="nav-count">{Object.keys(catalog.channels).length}</span>
              )}
            </button>

            <button
              className={`nav-item ${route.kind === 'stream' ? 'active' : ''}`}
              onClick={() => setRoute({ kind: 'stream' })}
              title="Stream Watchers"
            >
              <FolderSync size={16} />
              {!navCollapsed && <span className="nav-item-label">Stream Watchers</span>}
              {!navCollapsed && activeStreamCount > 0 && (
                <span className="nav-count">{activeStreamCount}</span>
              )}
            </button>

            <button
              className={`nav-item ${route.kind === 'broken-paths' ? 'active' : ''}`}
              onClick={() => setRoute({ kind: 'broken-paths' })}
              title="Broken Paths Monitor"
            >
              <AlertTriangle size={16} />
              {!navCollapsed && <span className="nav-item-label">Broken Paths</span>}
              {!navCollapsed && brokenCount > 0 && (
                <span className="nav-count warn">{brokenCount}</span>
              )}
            </button>
          </div>

          <div>
            <div className="nav-section-header">
              {!navCollapsed && <span>Palettes</span>}
              <button
                className="icon-btn"
                style={{ width: 22, height: 22 }}
                onClick={() => {
                  setPalScope(status?.readOnly ? 'personal' : 'shared');
                  setShowNewPalette(true);
                }}
                title="Create Palette"
                aria-label="Create Palette"
              >
                <Plus size={14} />
              </button>
            </div>

            {sharedPalettes.map((pal) => (
              <button
                key={pal.id}
                className={`nav-item ${
                  route.kind === 'palette' && route.paletteId === pal.id ? 'active' : ''
                }`}
                onClick={() => setRoute({ kind: 'palette', paletteId: pal.id, scope: 'shared' })}
                title={`${pal.name} (Shared Team Palette)`}
              >
                <Users size={15} />
                {!navCollapsed && <span className="nav-item-label">{pal.name}</span>}
                {!navCollapsed && <span className="nav-count">{pal.itemIds.length}</span>}
              </button>
            ))}

            {sortedPersonal.map((pal) => (
              <button
                key={pal.id}
                className={`nav-item ${
                  route.kind === 'palette' && route.paletteId === pal.id ? 'active' : ''
                }`}
                onClick={() => setRoute({ kind: 'palette', paletteId: pal.id, scope: 'personal' })}
                title={`${pal.name} (Personal Palette)`}
              >
                <User size={15} />
                {!navCollapsed && <span className="nav-item-label">{pal.name}</span>}
                {!navCollapsed && <span className="nav-count">{pal.itemIds.length}</span>}
              </button>
            ))}

            {!navCollapsed && sharedPalettes.length === 0 && sortedPersonal.length === 0 && (
              <div style={{ padding: '4px 10px', fontSize: 11.5, color: 'var(--text-muted)' }}>
                No palettes yet. Click + to group project assets.
              </div>
            )}
          </div>
        </div>

        <div className="nav-footer">
          <button
            className={`nav-item ${route.kind === 'settings' ? 'active' : ''}`}
            onClick={() => setRoute({ kind: 'settings' })}
            title="Settings & Shared Catalog"
          >
            <Settings size={16} />
            {!navCollapsed && <span className="nav-item-label">Settings</span>}
          </button>
          <button
            className="nav-item"
            onClick={() => void quitApp()}
            title="Quit UCLAssets background service and close app"
          >
            <Power size={16} />
            {!navCollapsed && <span className="nav-item-label">Quit App</span>}
          </button>
        </div>
      </aside>

      {showNewPalette && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleCreatePalette}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Bookmark size={16} color="var(--accent-primary)" />
                <strong>Create Palette</strong>
              </div>
              <button type="button" className="icon-btn" onClick={() => setShowNewPalette(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-field">
                <label htmlFor="new-palette-name">Palette Name</label>
                <input
                  id="new-palette-name"
                  className="input"
                  autoFocus
                  required
                  value={palName}
                  onChange={(e) => setPalName(e.target.value)}
                  placeholder="e.g. Luskin Center — Envelope Details"
                />
              </div>
              <div className="form-field">
                <label htmlFor="new-palette-desc">Description (optional)</label>
                <textarea
                  id="new-palette-desc"
                  className="textarea"
                  rows={2}
                  value={palDesc}
                  onChange={(e) => setPalDesc(e.target.value)}
                  placeholder="Project notes or submittal package scope"
                />
              </div>
              <div className="form-field">
                <label>Visibility Scope</label>
                <div style={{ display: 'flex', gap: 10 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                    <input
                      type="radio"
                      name="palScope"
                      checked={palScope === 'shared'}
                      disabled={Boolean(status?.readOnly)}
                      onChange={() => setPalScope('shared')}
                    />
                    Shared Team Palette
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                    <input
                      type="radio"
                      name="palScope"
                      checked={palScope === 'personal'}
                      onChange={() => setPalScope('personal')}
                    />
                    Personal (This PC)
                  </label>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setShowNewPalette(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create Palette
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
