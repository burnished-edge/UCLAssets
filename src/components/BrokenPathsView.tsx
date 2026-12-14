import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Replace } from 'lucide-react';
import { api } from '../api/client';
import { getSortedChannels, useAppStore } from '../store/useAppStore';
import type { PathReplacePreviewRow } from '../types/catalog';

export const BrokenPathsView: React.FC = () => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const selectItem = useAppStore((s) => s.selectItem);
  const addToast = useAppStore((s) => s.addToast);

  const [verifying, setVerifying] = useState(false);
  const [findPrefix, setFindPrefix] = useState('');
  const [replacePrefix, setReplacePrefix] = useState('');
  const [channelScope, setChannelScope] = useState('');
  const [onlyBroken, setOnlyBroken] = useState(true);
  const [previewRows, setPreviewRows] = useState<PathReplacePreviewRow[] | null>(null);
  const [applying, setApplying] = useState(false);

  const channels = getSortedChannels(catalog);
  const brokenItems = useMemo(
    () =>
      Object.values(catalog.items)
        .filter((i) => i.status === 'broken_path')
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [catalog.items]
  );

  const handleVerifyAll = async () => {
    setVerifying(true);
    try {
      const res = await api.verifyPaths();
      await refreshCatalog();
      addToast(
        `Checked ${res.checked} file(s): ${res.brokenCount} missing, ${res.repairedCount} recovered`,
        res.brokenCount > 0 ? 'info' : 'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setVerifying(false);
    }
  };

  const handlePreviewReplace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!findPrefix) return;
    try {
      const res = await api.previewPathReplace({
        find: findPrefix,
        replace: replacePrefix,
        caseInsensitive: true,
        channelId: channelScope || undefined,
        onlyBroken,
      });
      setPreviewRows(res.rows);
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleApplyReplace = async () => {
    if (!previewRows || previewRows.length === 0) return;
    setApplying(true);
    try {
      const res = await api.applyPathReplace({
        find: findPrefix,
        replace: replacePrefix,
        caseInsensitive: true,
        channelId: channelScope || undefined,
        onlyBroken,
      });
      await refreshCatalog();
      setPreviewRows(null);
      addToast(
        `Updated ${res.updatedCount} path(s); ${res.validCount} now resolve cleanly on disk`,
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="section-header">
        <div>
          <h1 className="page-title">Broken Paths Monitor &amp; Bulk Path Repair</h1>
          <p className="page-subtitle">
            Detect missing files after drive migrations and repair path prefixes in bulk.
          </p>
        </div>

        <button
          className="btn btn-primary"
          disabled={verifying || Boolean(status?.readOnly)}
          onClick={() => void handleVerifyAll()}
        >
          <RefreshCw size={14} /> {verifying ? 'Checking Disk...' : 'Verify All Paths Now'}
        </button>
      </div>

      {/* Find & Replace Path Utility */}
      <form className="panel-card" onSubmit={handlePreviewReplace}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <Replace size={16} color="var(--accent-primary)" />
          <strong>Bulk Find &amp; Replace Path</strong>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 200px', gap: 10 }}>
          <div className="form-field">
            <label>Find Prefix / Segment</label>
            <input
              className="input mono"
              required
              value={findPrefix}
              onChange={(e) => {
                setFindPrefix(e.target.value);
                setPreviewRows(null);
              }}
              placeholder="Z:\BIM_Lib\"
            />
          </div>
          <div className="form-field">
            <label>Replace With</label>
            <input
              className="input mono"
              value={replacePrefix}
              onChange={(e) => {
                setReplacePrefix(e.target.value);
                setPreviewRows(null);
              }}
              placeholder="\\Server01\BIM_Lib\"
            />
          </div>
          <div className="form-field">
            <label>Channel Scope</label>
            <select
              className="select"
              value={channelScope}
              onChange={(e) => {
                setChannelScope(e.target.value);
                setPreviewRows(null);
              }}
            >
              <option value="">All Channels</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={onlyBroken}
              onChange={(e) => setOnlyBroken(e.target.checked)}
            />
            Match only items flagged as <code className="mono">broken_path</code>
          </label>
          <button type="submit" className="btn" disabled={Boolean(status?.readOnly)}>
            Preview Replacements
          </button>
        </div>

        {previewRows && (
          <div style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <strong>
                Preview ({previewRows.length} match(es),{' '}
                {previewRows.filter((r) => r.targetExistsOnDisk).length} verified on disk)
              </strong>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={previewRows.length === 0 || applying}
                onClick={() => void handleApplyReplace()}
              >
                {applying ? 'Applying...' : `Apply to ${previewRows.length} Item(s)`}
              </button>
            </div>
            {previewRows.length > 0 && (
              <div
                style={{
                  maxHeight: 240,
                  overflowY: 'auto',
                  overflowX: 'auto',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                }}
              >
                <table className="data-table" style={{ tableLayout: 'fixed' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '18%' }}>Asset</th>
                      <th style={{ width: '35%' }}>Old Path</th>
                      <th style={{ width: '35%' }}>New Path</th>
                      <th style={{ width: '12%' }}>Disk Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((r) => (
                      <tr key={r.itemId}>
                        <td style={{ wordBreak: 'break-word' }}>{r.displayName}</td>
                        <td className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                          {r.oldPath}
                        </td>
                        <td className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                          {r.newPath}
                        </td>
                        <td>
                          {r.targetExistsOnDisk ? (
                            <span style={{ color: 'var(--accent-success)', fontWeight: 600 }}>
                              Found
                            </span>
                          ) : (
                            <span style={{ color: 'var(--accent-danger)' }}>Missing</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </form>

      {/* Broken Items List */}
      <div className="panel-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', gap: 8 }}>
          {brokenItems.length > 0 ? (
            <AlertTriangle size={16} color="var(--accent-gold)" />
          ) : (
            <CheckCircle2 size={16} color="var(--accent-success)" />
          )}
          <strong>
            {brokenItems.length === 0
              ? 'All indexed file paths are currently valid'
              : `${brokenItems.length} Broken Path Item(s)`}
          </strong>
        </div>

        {brokenItems.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Channel</th>
                <th>Recorded Path</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {brokenItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <button
                      type="button"
                      style={{ fontWeight: 600, color: 'var(--accent-primary)' }}
                      onClick={() => selectItem(item.id, false)}
                    >
                      {item.displayName}.{item.fileExtension}
                    </button>
                  </td>
                  <td>{catalog.channels[item.channelId]?.title ?? item.channelId}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{item.filePath}</td>
                  <td>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        const lastSlash = Math.max(
                          item.filePath.lastIndexOf('\\'),
                          item.filePath.lastIndexOf('/')
                        );
                        setFindPrefix(
                          lastSlash > 0 ? item.filePath.slice(0, lastSlash + 1) : item.filePath
                        );
                      }}
                    >
                      Copy Prefix to Find
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
