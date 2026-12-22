import React, { useState } from 'react';
import { FolderOpen, FolderSync, Loader2, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api } from '../api/client';
import { getSortedChannels, useAppStore } from '../store/useAppStore';
import type { FolderTagMode, StreamRule } from '../types/catalog';

export const StreamWatchersView: React.FC = () => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const addToast = useAppStore((s) => s.addToast);

  const [editing, setEditing] = useState<Partial<StreamRule> | null>(null);
  const [includeText, setIncludeText] = useState('');
  const [excludeText, setExcludeText] = useState('');
  const [depthMapText, setDepthMapText] = useState('Discipline, Category');
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncAfterSave, setSyncAfterSave] = useState(true);

  const channels = getSortedChannels(catalog);
  const rules = Object.values(catalog.streamRules).sort((a, b) => a.name.localeCompare(b.name));

  const openNew = () => {
    setSyncAfterSave(true);
    setIncludeText('');
    setExcludeText('');
    setDepthMapText('Discipline, Category');
    setEditing({
      name: '',
      channelId: channels[0]?.id || '',
      rootPath: '',
      includeGlobs: [],
      excludeGlobs: [],
      folderTagMode: 'folder_key',
      depthKeyMap: ['Discipline', 'Category'],
      staticTags: {},
      enabled: true,
    });
  };

  const openEdit = (rule: StreamRule) => {
    setSyncAfterSave(false);
    setIncludeText((rule.includeGlobs ?? []).join(', '));
    setExcludeText((rule.excludeGlobs ?? []).join(', '));
    setDepthMapText((rule.depthKeyMap ?? []).join(', '));
    setEditing({ ...rule });
  };

  const handleBrowse = async () => {
    const res = await api.pickFolder();
    if (res.supported && res.path) {
      setEditing((p) => (p ? { ...p, rootPath: res.path! } : p));
    } else {
      addToast('Paste the UNC or local folder path to watch.', 'info');
    }
  };

  const handleSyncNow = async (ruleId: string) => {
    setSyncingId(ruleId);
    try {
      const res = await api.syncStreamRule(ruleId);
      await refreshCatalog();
      addToast(
        `Stream synced: +${res.summary.added} added, ${res.summary.updated} updated, ${res.summary.broken} marked missing`,
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSyncingId(null);
    }
  };

  const splitCsv = (val: string): string[] =>
    val
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.name?.trim() || !editing.channelId || !editing.rootPath?.trim()) return;
    const isNew = !editing.id;
    const rule: StreamRule = {
      id: editing.id || uuidv4(),
      name: editing.name.trim(),
      channelId: editing.channelId,
      rootPath: editing.rootPath.trim(),
      includeGlobs: splitCsv(includeText),
      excludeGlobs: splitCsv(excludeText),
      folderTagMode: editing.folderTagMode ?? 'folder_key',
      depthKeyMap: editing.folderTagMode === 'depth_map' ? splitCsv(depthMapText) : [],
      staticTags: editing.staticTags ?? {},
      enabled: editing.enabled !== false,
      lastSyncedAt: editing.lastSyncedAt ?? null,
      lastResult: editing.lastResult,
    };
    const shouldSyncNow = isNew && syncAfterSave && rule.enabled;
    await dispatchOp('STREAM_RULE_UPSERT', { rule });
    setEditing(null);
    addToast(`Saved Stream watcher "${rule.name}"`, 'success');
    if (shouldSyncNow) {
      await handleSyncNow(rule.id);
    }
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="page-title">Stream Folder Watchers</h1>
          <p className="page-subtitle">
            Monitor local or network folders for new, modified, or deleted assets. Deleted or moved
            files are flagged as <strong>Missing / Broken Path</strong> instead of losing their tags
            and notes.
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
          <button
            className="btn btn-primary"
            disabled={Boolean(status?.readOnly) || channels.length === 0}
            onClick={openNew}
          >
            <Plus size={14} /> New Stream Rule
          </button>
          {channels.length === 0 && (
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              Create a Channel on Home first before adding a folder watcher.
            </span>
          )}
        </div>
      </div>

      {rules.length === 0 ? (
        <div className="empty-state">
          <FolderSync size={30} style={{ opacity: 0.5, marginBottom: 8 }} />
          <div style={{ fontWeight: 600, marginBottom: 4 }}>No Stream Watchers Configured</div>
          <p style={{ margin: 0 }}>
            Add a rule pointing to a shared folder so new families and details auto-index into a Channel.
          </p>
        </div>
      ) : (
        <div className="panel-card" style={{ padding: 0, overflow: 'hidden' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Rule Name</th>
                <th>Channel</th>
                <th>Watched Folder</th>
                <th>Filters</th>
                <th>Last Sync</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <strong>{rule.name}</strong>
                    <div style={{ fontSize: 11, color: rule.enabled ? 'var(--accent-success)' : 'var(--text-muted)' }}>
                      {rule.enabled ? 'Enabled' : 'Paused'}
                    </div>
                  </td>
                  <td>{catalog.channels[rule.channelId]?.title ?? rule.channelId}</td>
                  <td className="mono">{rule.rootPath}</td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    <div>Include: {rule.includeGlobs.join(', ') || 'All files'}</div>
                    {rule.excludeGlobs && rule.excludeGlobs.length > 0 && (
                      <div style={{ color: 'var(--text-muted)' }}>
                        Exclude: {rule.excludeGlobs.join(', ')}
                      </div>
                    )}
                  </td>
                  <td style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    {rule.lastSyncedAt ? (
                      <>
                        {new Date(rule.lastSyncedAt).toLocaleString()}
                        {rule.lastResult && (
                          <div>
                            +{rule.lastResult.added} / {rule.lastResult.broken} missing
                          </div>
                        )}
                      </>
                    ) : (
                      'Never'
                    )}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={Boolean(status?.readOnly) || syncingId === rule.id}
                      onClick={() => void handleSyncNow(rule.id)}
                      style={{ marginRight: 6 }}
                    >
                      {syncingId === rule.id ? <Loader2 size={12} className="spin" /> : <Play size={12} />}{' '}
                      {syncingId === rule.id ? 'Syncing...' : 'Sync Now'}
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={Boolean(status?.readOnly)}
                      onClick={() => openEdit(rule)}
                      style={{ marginRight: 6 }}
                      title="Edit this Stream Watcher rule"
                    >
                      <Pencil size={12} /> Edit
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={Boolean(status?.readOnly)}
                      onClick={() =>
                        void dispatchOp('STREAM_RULE_UPSERT', {
                          rule: { ...rule, enabled: !rule.enabled },
                        })
                      }
                      style={{ marginRight: 6 }}
                    >
                      {rule.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      disabled={Boolean(status?.readOnly)}
                      onClick={() => void dispatchOp('STREAM_RULE_DELETE', { ruleId: rule.id })}
                      title="Delete this Stream Watcher rule"
                    >
                      <Trash2 size={12} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleSave}>
            <div className="modal-header">
              <strong>{editing.id ? 'Edit Stream Rule' : 'New Stream Watcher Rule'}</strong>
              <button type="button" className="icon-btn" onClick={() => setEditing(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-field">
                <label>Rule Name</label>
                <input
                  className="input"
                  required
                  value={editing.name ?? ''}
                  onChange={(e) => setEditing((p) => (p ? { ...p, name: e.target.value } : p))}
                  placeholder="e.g. Watch Revit 2025 Families"
                />
              </div>

              <div className="form-field">
                <label>Target Channel</label>
                <select
                  className="select"
                  value={editing.channelId ?? ''}
                  onChange={(e) => setEditing((p) => (p ? { ...p, channelId: e.target.value } : p))}
                >
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label>Root Folder Path</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input mono"
                    required
                    value={editing.rootPath ?? ''}
                    onChange={(e) => setEditing((p) => (p ? { ...p, rootPath: e.target.value } : p))}
                    placeholder="\\Server\BIM_Lib\Families"
                  />
                  <button type="button" className="btn" onClick={() => void handleBrowse()}>
                    <FolderOpen size={14} />
                  </button>
                </div>
              </div>

              <div className="form-field">
                <label>File Types to Include (optional, comma-separated)</label>
                <input
                  className="input mono"
                  value={includeText}
                  onChange={(e) => setIncludeText(e.target.value)}
                  placeholder="Leave blank for all files, or e.g. *.rvt, *.rfa, *.dwg, *.pdf"
                />
              </div>

              <div className="form-field">
                <label>Exclude Patterns (optional, comma-separated)</label>
                <input
                  className="input mono"
                  value={excludeText}
                  onChange={(e) => setExcludeText(e.target.value)}
                  placeholder="e.g. *backup*, *.tmp, Archive/**"
                />
              </div>

              <div className="form-field">
                <label>Folder Auto-Tagging</label>
                <select
                  className="select"
                  value={editing.folderTagMode ?? 'folder_key'}
                  onChange={(e) =>
                    setEditing((p) =>
                      p ? { ...p, folderTagMode: e.target.value as FolderTagMode } : p
                    )
                  }
                >
                  <option value="folder_key">Store folder names under "Folder" tag</option>
                  <option value="depth_map">Map folder depth to custom Keys</option>
                  <option value="none">None</option>
                </select>
              </div>

              {editing.folderTagMode === 'depth_map' && (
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

              {!editing.id && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    checked={syncAfterSave}
                    onChange={(e) => setSyncAfterSave(e.target.checked)}
                  />
                  Sync folder &amp; subfolders immediately after saving
                </label>
              )}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Rule
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
