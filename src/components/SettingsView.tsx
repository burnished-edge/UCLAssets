import React, { useEffect, useState } from 'react';
import {
  AppWindow,
  Download,
  FileCode2,
  HardDrive,
  HelpCircle,
  Layers,
  Loader2,
  Power,
  RotateCcw,
  Save,
  Sparkles,
  Tags,
  Upload,
  Usb,
} from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ConvertPortableResult } from '../types/catalog';

export const SettingsView: React.FC = () => {
  const status = useAppStore((s) => s.status);
  const config = useAppStore((s) => s.config);
  const capabilities = useAppStore((s) => s.capabilities);
  const showTooltips = useAppStore((s) => s.showTooltips);
  const setShowTooltips = useAppStore((s) => s.setShowTooltips);
  const setShowSetupModal = useAppStore((s) => s.setShowSetupModal);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const getSearchEngine = useAppStore((s) => s.getSearchEngine);
  const quitApp = useAppStore((s) => s.quitApp);
  const addToast = useAppStore((s) => s.addToast);

  const [compacting, setCompacting] = useState(false);
  const [installingShortcut, setInstallingShortcut] = useState(false);

  const [allowSiblingFolders, setAllowSiblingFolders] = useState(false);
  const [convertMappedToUnc, setConvertMappedToUnc] = useState(true);
  const [portabilityBusy, setPortabilityBusy] = useState(false);
  const [portablePreview, setPortablePreview] = useState<ConvertPortableResult | null>(null);
  const [writingPortableCfg, setWritingPortableCfg] = useState(false);

  const [taxonomyText, setTaxonomyText] = useState('');
  const [taxonomyIsOverride, setTaxonomyIsOverride] = useState(false);
  const [taxonomyLoading, setTaxonomyLoading] = useState(false);
  const [taxonomySaving, setTaxonomySaving] = useState(false);
  const [taxonomyError, setTaxonomyError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setTaxonomyLoading(true);
    api
      .getTaxonomy()
      .then((res) => {
        if (!active) return;
        setTaxonomyText(JSON.stringify(res.taxonomy, null, 2));
        setTaxonomyIsOverride(Boolean(res.isOverride));
        setTaxonomyError(null);
      })
      .catch((err) => {
        if (!active) return;
        setTaxonomyError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setTaxonomyLoading(false);
      });
    return () => {
      active = false;
    };
  }, [status?.catalogPath]);

  const handleSaveTaxonomy = async () => {
    if (status?.readOnly) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(taxonomyText);
    } catch (err) {
      setTaxonomyError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setTaxonomySaving(true);
    setTaxonomyError(null);
    try {
      const res = await api.saveTaxonomy(parsed as import('../types/catalog').AecTaxonomyConfig);
      setTaxonomyText(JSON.stringify(res.taxonomy, null, 2));
      setTaxonomyIsOverride(true);
      getSearchEngine().setQuerySynonyms(res.taxonomy.querySynonyms ?? []);
      addToast('Saved AEC Auto-Tag Taxonomy override', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTaxonomyError(msg);
      addToast(msg, 'error');
    } finally {
      setTaxonomySaving(false);
    }
  };

  const handleResetTaxonomy = async () => {
    if (status?.readOnly) return;
    const confirmed = window.confirm(
      'Reset the catalog taxonomy override back to the built-in UCLAssets default?'
    );
    if (!confirmed) return;
    setTaxonomySaving(true);
    setTaxonomyError(null);
    try {
      const res = await api.resetTaxonomy();
      setTaxonomyText(JSON.stringify(res.taxonomy, null, 2));
      setTaxonomyIsOverride(false);
      getSearchEngine().setQuerySynonyms(res.taxonomy.querySynonyms ?? []);
      addToast('Reset taxonomy to bundled default', 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTaxonomyError(msg);
      addToast(msg, 'error');
    } finally {
      setTaxonomySaving(false);
    }
  };

  const handleInstallShortcut = async () => {
    setInstallingShortcut(true);
    try {
      const res = await api.installShortcut();
      if (res.supported && res.ok) {
        addToast(
          `Created ${res.shortcuts.length} branded UCLAssets shortcut(s) on Desktop & Start Menu`,
          'success'
        );
      } else {
        addToast(res.message || 'Shortcut installer is available on Windows.', 'info');
      }
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setInstallingShortcut(false);
    }
  };

  const handleCompact = async () => {
    setCompacting(true);
    try {
      const res = await api.compact(true);
      await refreshCatalog();
      addToast(
        res.compacted
          ? `Compacted ${res.compactedOps} delta op(s) into snapshot.json`
          : 'Compaction skipped',
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setCompacting(false);
    }
  };

  const handleExportBackup = async () => {
    try {
      const backup = await api.exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `uclassets_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      addToast('Downloaded full catalog JSON backup', 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleImportBackup = (file: File) => {
    const confirmed = window.confirm(
      `Restore from "${file.name}"?\n\nThis will overwrite the entire shared catalog (Channels, Tags, Palettes, and Stream Rules) for all teammates.`
    );
    if (!confirmed) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        await api.importBackup(parsed);
        await refreshCatalog();
        addToast('Restored catalog from JSON backup', 'success');
      } catch (err) {
        addToast(err instanceof Error ? err.message : String(err), 'error');
      }
    };
    reader.readAsText(file);
  };

  const handlePreviewPortable = async () => {
    setPortabilityBusy(true);
    try {
      const res = await api.convertCatalogToPortable({
        dryRun: true,
        allowSiblingFolders,
        convertMappedToUnc,
        compactAfter: false,
      });
      setPortablePreview(res);
      if (res.convertedItems === 0 && res.convertedSidecars === 0 && res.convertedStreamRules === 0 && res.uncConverted === 0) {
        addToast('No additional paths can be converted with the current options.', 'info');
      }
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPortabilityBusy(false);
    }
  };

  const handleConvertPortable = async () => {
    if (status?.readOnly) return;
    setPortabilityBusy(true);
    try {
      const res = await api.convertCatalogToPortable({
        dryRun: false,
        allowSiblingFolders,
        convertMappedToUnc,
        compactAfter: true,
      });
      setPortablePreview(null);
      await refreshCatalog();
      const total = res.convertedItems + res.convertedSidecars + res.convertedStreamRules;
      addToast(
        total > 0 || res.uncConverted > 0
          ? `Converted ${res.convertedItems} item(s), ${res.convertedSidecars} sidecar(s), ${res.convertedStreamRules} stream rule(s) to portable paths${res.compacted ? ' and compacted snapshot' : ''}`
          : 'Catalog paths are already portable.',
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPortabilityBusy(false);
    }
  };

  const handleWritePortableConfig = async () => {
    setWritingPortableCfg(true);
    try {
      const res = await api.writePortableConfig();
      await refreshCatalog();
      addToast(
        `Created portable uclassets.config.json pointing to ${res.sharedCatalogPath}. Relaunch UCLAssets from the drive to use Portable Mode.`,
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setWritingPortableCfg(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 820 }}>
      <div className="section-header">
        <div>
          <h1 className="page-title">Settings &amp; Shared Network Storage</h1>
          <p className="page-subtitle">
            Configure the shared catalog folder, optimize sync files, or prepare portable USB &amp; network libraries.
          </p>
        </div>
      </div>

      {/* Shared Catalog Folder */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <HardDrive size={18} color="var(--accent-primary)" />
            <div>
              <strong>Shared Catalog Location</strong>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                {status?.catalogPath || 'Not configured'}
              </div>
            </div>
          </div>

          <button className="btn btn-primary" onClick={() => setShowSetupModal(true)}>
            Change / Set Catalog Path
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Access Mode</div>
            <div style={{ fontWeight: 600 }}>
              {status?.readOnly ? 'Read-Only (Shared)' : 'Read & Write (Shared)'}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Uncompacted Delta Ops</div>
            <div className="mono" style={{ fontWeight: 600 }}>{status?.opCount ?? 0}</div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Host Runtime</div>
            <div className="mono" style={{ fontWeight: 600 }}>
              {capabilities?.hostType === 'powershell' ? 'Windows PowerShell (Zero-.exe)' : 'Node.js Host'}
            </div>
          </div>
        </div>

        <p style={{ margin: '10px 0 0', fontSize: 11.5, color: 'var(--text-secondary)' }}>
          Pending team edits waiting to be merged into the main snapshot — UCLAssets compacts
          automatically, or click below to optimize startup speed now.
        </p>

        {!status?.readOnly && (
          <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
            <button className="btn" onClick={() => void handleCompact()} disabled={compacting}>
              <Layers size={14} /> {compacting ? 'Compacting...' : 'Compact Delta Log Now'}
            </button>
          </div>
        )}
      </div>

      {/* Library Portability & Network Paths */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Usb size={18} color="var(--accent-primary)" />
            <div>
              <strong>Library Portability &amp; Network Paths</strong>
              <p style={{ color: 'var(--text-secondary)', fontSize: 12, margin: '2px 0 0' }}>
                Files inside your catalog&rsquo;s library folder are stored as portable{' '}
                <code className="mono">@lib/</code> paths automatically, and mapped network drives (e.g.{' '}
                <code className="mono">Z:\</code>) are resolved to UNC paths (<code className="mono">\\Server\Share</code>).
              </p>
            </div>
          </div>
          <span className="badge" style={{ flexShrink: 0 }}>
            {status?.portableMode ? 'Portable Mode' : 'Standard Mode'}
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gap: 12,
            marginTop: 12,
            paddingTop: 12,
            borderTop: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Portable Item Paths (@lib/)</div>
            <div className="mono" style={{ fontWeight: 600, color: 'var(--accent-success)' }}>
              {status?.portableItems ?? 0}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Absolute Item Paths</div>
            <div className="mono" style={{ fontWeight: 600 }}>
              {status?.absoluteItems ?? 0}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Stream Rules (Portable / Abs)</div>
            <div className="mono" style={{ fontWeight: 600 }}>
              {status?.portableStreamRules ?? 0} / {status?.absoluteStreamRules ?? 0}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={allowSiblingFolders}
              onChange={(e) => {
                setAllowSiblingFolders(e.target.checked);
                setPortablePreview(null);
              }}
            />
            Also relativize sibling folders on the same drive/share (e.g.{' '}
            <code className="mono">@lib/../RevitLibrary</code>)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={convertMappedToUnc}
              onChange={(e) => {
                setConvertMappedToUnc(e.target.checked);
                setPortablePreview(null);
              }}
            />
            Resolve mapped network drive letters to UNC paths (<code className="mono">\\Server\Share</code>)
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          <button
            className="btn"
            onClick={() => void handlePreviewPortable()}
            disabled={portabilityBusy || !status?.connected}
          >
            {portabilityBusy ? <Loader2 size={14} className="spin" /> : null}
            Preview Conversion
          </button>
          {!status?.readOnly && (
            <button
              className="btn btn-primary"
              onClick={() => void handleConvertPortable()}
              disabled={portabilityBusy || !status?.connected}
            >
              Convert Existing Catalog to Portable Paths
            </button>
          )}
          <button
            className="btn"
            onClick={() => void handleWritePortableConfig()}
            disabled={writingPortableCfg || !status?.connected}
          >
            <FileCode2 size={14} />{' '}
            {writingPortableCfg ? 'Writing...' : 'Create Portable uclassets.config.json'}
          </button>
        </div>

        {portablePreview && (
          <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 12, marginBottom: 6 }}>
              <strong>Preview:</strong> {portablePreview.convertedItems} item(s),{' '}
              {portablePreview.convertedSidecars} sidecar(s), {portablePreview.convertedStreamRules} stream rule(s)
              will become portable
              {portablePreview.uncConverted > 0 ? ` (${portablePreview.uncConverted} mapped drive -> UNC)` : ''};{' '}
              {portablePreview.alreadyPortable} already portable; {portablePreview.externalAbsolute} external/unchanged.
            </div>
            {portablePreview.sampleChanges.length > 0 && (
              <div
                style={{
                  maxHeight: 180,
                  overflowY: 'auto',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                }}
              >
                <table className="data-table" style={{ tableLayout: 'fixed' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '20%' }}>Target</th>
                      <th style={{ width: '40%' }}>Current Stored Path</th>
                      <th style={{ width: '40%' }}>Portable Path</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portablePreview.sampleChanges.map((c, idx) => (
                      <tr key={`${c.kind}-${idx}`}>
                        <td style={{ wordBreak: 'break-word' }}>{c.name}</td>
                        <td className="mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                          {c.from}
                        </td>
                        <td className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--accent-success)' }}>
                          {c.to}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Portability Backup */}
      <div className="panel-card">
        <strong>Portable JSON Backup &amp; Restore</strong>
        <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, margin: '6px 0 12px' }}>
          Export the entire shared catalog (Channels, Key Cards, Tags, Related Links, Stream Rules)
          plus your Personal Palettes to a portable <code className="mono">.json</code> snapshot.
          Pre-seed a default network catalog for all teammates by copying{' '}
          <code className="mono">uclassets.config.example.json</code> to{' '}
          <code className="mono">uclassets.config.json</code> in the root UCLAssets folder (next to{' '}
          <code className="mono">UCLAssets.vbs</code>).
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={() => void handleExportBackup()}>
            <Download size={14} /> Export JSON Backup
          </button>
          {!status?.readOnly && (
            <label className="btn" style={{ cursor: 'pointer' }}>
              <Upload size={14} /> Restore from JSON
              <input
                type="file"
                accept=".json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleImportBackup(f);
                  e.target.value = '';
                }}
              />
            </label>
          )}
        </div>
        {config?.localCacheDir && (
          <div className="mono" style={{ marginTop: 10, fontSize: 11, color: 'var(--text-muted)' }}>
            Local JPEG Thumb Cache: {config.localCacheDir}
          </div>
        )}
      </div>

      {/* High-Res Revit Thumbnails via Dynamo */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <Sparkles size={16} color="var(--accent-gold)" />
          <strong>High-Resolution Revit Thumbnails (Optional Dynamo Script)</strong>
        </div>
        <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, margin: 0 }}>
          Some Revit detail <code className="mono">.rvt</code> files do not contain an embedded
          preview image. UCLAssets automatically matches any <code className="mono">.jpg</code>,{' '}
          <code className="mono">.png</code>, or <code className="mono">.pdf</code> with the same
          filename sitting next to your Revit file. To batch-export sharp 1024px previews without
          installing any Revit add-in, run the bundled script in{' '}
          <code className="mono">tools/revit-dynamo/Export-UCLAssetsThumbnails.py</code> inside
          Revit&rsquo;s built-in Dynamo.
        </p>
      </div>

      {/* AEC Auto-Tag Taxonomy */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Tags size={18} color="var(--accent-primary)" />
            <div>
              <strong>AEC Auto-Tag Taxonomy</strong>
              <p style={{ color: 'var(--text-secondary)', fontSize: 12, margin: '2px 0 0' }}>
                Shared dictionary for materials, systems, conditions, vendors, ignore phrases, and
                search synonyms ({taxonomyIsOverride ? 'using catalog override aec-taxonomy.json' : 'using built-in default'}).
              </p>
            </div>
          </div>
          <span className="badge" style={{ flexShrink: 0 }}>
            {taxonomyIsOverride ? 'Override Active' : 'Default'}
          </span>
        </div>

        {taxonomyLoading ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Loading taxonomy...</div>
        ) : (
          <>
            <textarea
              className="input mono"
              value={taxonomyText}
              onChange={(e) => {
                setTaxonomyText(e.target.value);
                if (taxonomyError) setTaxonomyError(null);
              }}
              readOnly={Boolean(status?.readOnly)}
              spellCheck={false}
              rows={12}
              style={{ width: '100%', fontSize: 11.5, lineHeight: 1.4, resize: 'vertical' }}
            />
            {taxonomyError && (
              <div style={{ marginTop: 6, fontSize: 12, color: 'var(--accent-danger)' }}>
                {taxonomyError}
              </div>
            )}
            {!status?.readOnly && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  className="btn btn-primary"
                  onClick={() => void handleSaveTaxonomy()}
                  disabled={taxonomySaving || !status?.catalogPath}
                >
                  {taxonomySaving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
                  Save Taxonomy
                </button>
                <button
                  className="btn"
                  onClick={() => void handleResetTaxonomy()}
                  disabled={taxonomySaving || !taxonomyIsOverride}
                >
                  <RotateCcw size={14} /> Reset to Default
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* UI Preferences */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <HelpCircle size={18} color="var(--accent-primary)" />
            <div>
              <strong>Hover Tooltips</strong>
              <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, margin: '2px 0 0' }}>
                Show helpful descriptions when hovering the cursor over buttons, filters, and controls.
              </p>
            </div>
          </div>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            <input
              type="checkbox"
              checked={showTooltips}
              onChange={(e) => void setShowTooltips(e.target.checked)}
            />
            {showTooltips ? 'Enabled' : 'Disabled'}
          </label>
        </div>
      </div>

      {/* Desktop & Start Menu Shortcuts */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <AppWindow size={18} color="var(--accent-primary)" />
            <div>
              <strong>Desktop &amp; Start Menu Shortcuts</strong>
              <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, margin: '2px 0 0' }}>
                Creates branded <code className="mono">UCLAssets</code> shortcuts on your Desktop and
                Start Menu (with zero admin rights and no network security popups). Safe when running
                from a shared network drive.
              </p>
            </div>
          </div>
          <button
            className="btn btn-primary"
            onClick={() => void handleInstallShortcut()}
            disabled={installingShortcut}
            style={{ flexShrink: 0 }}
            title="Create UCLAssets shortcuts on your Windows Desktop and Start Menu"
          >
            {installingShortcut ? <Loader2 size={14} className="spin" /> : <AppWindow size={14} />}
            {installingShortcut ? 'Creating...' : 'Create Shortcuts'}
          </button>
        </div>
      </div>

      {/* App Lifecycle / Quit */}
      <div className="panel-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <strong>Quit UCLAssets</strong>
            <p style={{ color: 'var(--text-secondary)', fontSize: 12.5, margin: '4px 0 0' }}>
              Closing the app window automatically shuts down the local UCLAssets background service
              within a few seconds. You can also click <strong>Quit UCLAssets</strong> to stop it immediately.
            </p>
          </div>
          <button
            className="btn btn-danger"
            onClick={() => void quitApp()}
            style={{ flexShrink: 0 }}
            title="Stop the local UCLAssets service immediately"
          >
            <Power size={14} /> Quit UCLAssets
          </button>
        </div>
      </div>
    </div>
  );
};
