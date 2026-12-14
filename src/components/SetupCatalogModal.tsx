import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, HardDrive, Loader2, ShieldAlert, X } from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';

export const SetupCatalogModal: React.FC = () => {
  const showSetupModal = useAppStore((s) => s.showSetupModal);
  const setShowSetupModal = useAppStore((s) => s.setShowSetupModal);
  const config = useAppStore((s) => s.config);
  const status = useAppStore((s) => s.status);
  const capabilities = useAppStore((s) => s.capabilities);
  const connectCatalog = useAppStore((s) => s.connectCatalog);
  const addToast = useAppStore((s) => s.addToast);

  const [pathInput, setPathInput] = useState(config?.sharedCatalogPath ?? '');
  const [catalogName, setCatalogName] = useState('UCLAssets Shared Catalog');
  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [testResult, setTestResult] = useState<{
    valid: boolean;
    exists: boolean;
    initialized: boolean;
    writable: boolean;
    catalogName?: string;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (showSetupModal) {
      setPathInput(config?.sharedCatalogPath ?? '');
      setTestResult(null);
    }
  }, [showSetupModal, config?.sharedCatalogPath]);

  if (!showSetupModal) return null;

  const handleBrowse = async () => {
    try {
      const res = await api.pickFolder();
      if (res.supported && res.path) {
        setPathInput(res.path);
        setTestResult(null);
      } else if (!res.supported) {
        addToast('Native folder picker runs on Windows PowerShell host; paste a folder or UNC path.', 'info');
      }
    } catch (err) {
      addToast(String(err), 'error');
    }
  };

  const handleTest = async () => {
    if (!pathInput.trim()) return;
    setTesting(true);
    try {
      const res = await api.testCatalogPath(pathInput.trim());
      setTestResult(res);
      if (res.catalogName) setCatalogName(res.catalogName);
    } catch (err) {
      addToast(String(err), 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async () => {
    if (!pathInput.trim()) return;
    setConnecting(true);
    try {
      await connectCatalog(pathInput.trim(), true, catalogName.trim() || 'UCLAssets Shared Catalog');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" role="dialog" aria-labelledby="setup-catalog-title">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <HardDrive size={18} color="var(--accent-primary)" />
            <strong id="setup-catalog-title">Shared Catalog Folder</strong>
          </div>
          {status?.connected && (
            <button className="icon-btn" onClick={() => setShowSetupModal(false)} title="Close">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="modal-body">
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 12.5 }}>
            Point UCLAssets to a shared network folder (e.g.{' '}
            <code className="mono">\\Server\BIM-Library\.uclassets</code>) or local directory.
            Multiple users can browse and edit simultaneously using conflict-free delta files — no
            database server or admin rights required.
          </p>

          <div className="form-field">
            <label htmlFor="catalog-path-input">Shared Catalog Folder Path</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="catalog-path-input"
                className="input mono"
                value={pathInput}
                onChange={(e) => {
                  setPathInput(e.target.value);
                  setTestResult(null);
                }}
                placeholder="\\Server\Share\.uclassets or C:\BIM\.uclassets"
              />
              <button
                type="button"
                className="btn"
                onClick={handleBrowse}
                title={
                  capabilities?.supportsNativeDialogs
                    ? 'Open Windows folder picker'
                    : 'Browse (Windows host)'
                }
              >
                <FolderOpen size={14} /> Browse
              </button>
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="catalog-name-input">Catalog Name (used when creating a new catalog)</label>
            <input
              id="catalog-name-input"
              className="input"
              value={catalogName}
              onChange={(e) => setCatalogName(e.target.value)}
              placeholder="UCLA Architecture & BIM Library"
            />
          </div>

          {config?.recentCatalogs && config.recentCatalogs.length > 0 && (
            <div className="form-field">
              <label>Recent Locations</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {config.recentCatalogs.map((rp) => (
                  <button
                    key={rp}
                    type="button"
                    className="btn btn-sm mono"
                    onClick={() => {
                      setPathInput(rp);
                      setTestResult(null);
                    }}
                  >
                    {rp}
                  </button>
                ))}
              </div>
            </div>
          )}

          {testResult && (
            <div
              className="panel-card"
              style={{
                padding: '10px 12px',
                borderColor: testResult.valid ? 'var(--accent-success)' : 'var(--accent-danger)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                {testResult.valid ? (
                  <CheckCircle2 size={15} color="var(--accent-success)" />
                ) : (
                  <ShieldAlert size={15} color="var(--accent-danger)" />
                )}
                <span>
                  {testResult.initialized
                    ? `Existing catalog found${testResult.catalogName ? `: ${testResult.catalogName}` : ''}`
                    : testResult.exists
                      ? 'Folder exists — will initialize new UCLAssets catalog here'
                      : testResult.valid
                        ? 'Folder will be created and initialized'
                        : testResult.error || 'Path is not reachable'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                Access mode: {testResult.writable ? 'Read & Write' : 'Read-Only (browsing + Personal Palettes)'}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn"
            onClick={handleTest}
            disabled={!pathInput.trim() || testing}
          >
            {testing && <Loader2 size={13} className="spin" />} Test Path
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleConnect}
            disabled={!pathInput.trim() || connecting}
          >
            {connecting ? 'Connecting...' : 'Connect & Open Catalog'}
          </button>
        </div>
      </div>
    </div>
  );
};
