import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Download, Loader2, Save, Scissors, Wrench } from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem } from '../types/catalog';
import {
  PAT_SCALE_PRESETS,
  parsePatText,
  renderPatToSvg,
  type PatParseResult,
  type PatPatternType,
  type PatUnits,
} from '../utils/patEngine';

interface PatManagerPanelProps {
  item: ContentItem;
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const PatManagerPanel: React.FC<PatManagerPanelProps> = ({ item }) => {
  const status = useAppStore((s) => s.status);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const addToast = useAppStore((s) => s.addToast);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [parsed, setParsed] = useState<PatParseResult | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  // Editable metadata for primary pattern
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editType, setEditType] = useState<PatPatternType>('DRAFTING');
  const [editUnits, setEditUnits] = useState<PatUnits>('INCH');
  const [testScale, setTestScale] = useState(1);
  const [organizeByType, setOrganizeByType] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setActiveIdx(0);
    setTestScale(1);
    api
      .inspectPat(item.id)
      .then((res) => {
        if (cancelled) return;
        const nextParsed =
          typeof res.rawText === 'string' && res.rawText.length > 0
            ? parsePatText(res.rawText)
            : res.parsed ?? null;
        setParsed(nextParsed);
        const first = nextParsed?.patterns[0];
        if (first) {
          setEditName(first.name);
          setEditDesc(first.description);
          setEditType(first.type);
          setEditUnits(first.units);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setParsed(null);
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, reloadNonce]);

  const activeDef = parsed?.patterns[activeIdx] ?? parsed?.patterns[0] ?? null;

  const liveSvgDataUri = useMemo(() => {
    if (!activeDef || activeDef.families.length === 0) return null;
    const svg = renderPatToSvg(activeDef, { sizePx: 320, scale: testScale });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [activeDef, testScale]);

  const handleSave = async (mode: 'inplace' | 'copy', autoFix = false) => {
    if (status?.readOnly) return;
    if (mode === 'inplace') {
      const ok = window.confirm(
        `Overwrite "${item.displayName}" on disk with your updated pattern metadata${autoFix ? ' and auto-fixes' : ''}?`
      );
      if (!ok) return;
    }
    setSaving(true);
    try {
      const res = await api.savePat({
        itemId: item.id,
        mode,
        name: editName.trim(),
        description: editDesc.trim(),
        type: editType,
        units: editUnits,
        autoFix,
      });
      setParsed(res.parsed);
      await refreshCatalog();
      addToast(
        mode === 'copy'
          ? `Saved copy to ${res.savedPath}`
          : autoFix
          ? 'Auto-fixed & saved .pat file'
          : 'Saved .pat changes',
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSplit = async () => {
    if (status?.readOnly || !parsed || parsed.patterns.length < 2) return;
    const ok = window.confirm(
      `Split ${parsed.patterns.length} patterns into individual .pat files${organizeByType ? ' under drafting/ and model/ subfolders' : ''}?`
    );
    if (!ok) return;
    setSplitting(true);
    try {
      const res = await api.splitPat({
        itemId: item.id,
        organizeByType,
        autoFix: true,
      });
      await refreshCatalog();
      addToast(`Split into ${res.createdCount} individual .pat file(s) and indexed`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSplitting(false);
    }
  };

  const handleQuickExport = async (target: 'revit-drafting' | 'revit-model' | 'bluebeam-bhx') => {
    try {
      const res = await api.exportPatBundle({
        itemIds: [item.id],
        target,
        units: editUnits === 'MM' ? 'MM' : 'INCH',
        scaleFactor: testScale,
        bundleName: editName || item.displayName,
      });
      downloadTextFile(res.filename, res.content, res.mimeType);
      addToast(`Exported ${res.filename} (${res.count} pattern${res.count === 1 ? '' : 's'})`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  if (loading) {
    return (
      <div className="lens-section">
        <span className="lens-label">PAT Hatch Manager</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
          <Loader2 size={13} className="spin" /> Parsing .pat geometry &amp; lint checks...
        </div>
      </div>
    );
  }

  if (!parsed) {
    return (
      <div className="lens-section" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span className="lens-label">PAT Hatch Manager</span>
        <div style={{ fontSize: 12, color: '#f59e0b' }}>
          Could not load .pat details{loadError ? `: ${loadError}` : '.'}
        </div>
        <button className="btn btn-sm" onClick={() => setReloadNonce((n) => n + 1)}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="lens-section" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span className="lens-label" style={{ marginBottom: 0 }}>PAT Hatch Manager</span>
        <span className="badge" style={{ fontSize: 10.5 }}>
          {parsed.patterns.length} pattern{parsed.patterns.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Multi-pattern selector + Split tool */}
      {parsed.patterns.length > 1 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, borderRadius: 6, background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)' }}>
          <select
            className="input"
            value={activeIdx}
            onChange={(e) => setActiveIdx(Number(e.target.value))}
            style={{ fontSize: 12 }}
          >
            {parsed.patterns.map((p, idx) => (
              <option key={`${p.name}-${idx}`} value={idx}>
                *{p.name} ({p.type}, {p.families.length} lines)
              </option>
            ))}
          </select>
          {!status?.readOnly && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={organizeByType}
                  onChange={(e) => setOrganizeByType(e.target.checked)}
                />
                Sort into drafting/ &amp; model/
              </label>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => void handleSplit()}
                disabled={splitting}
                title="Split this multi-pattern .pat file into individual 1-pattern-per-file .pat assets"
              >
                {splitting ? <Loader2 size={12} className="spin" /> : <Scissors size={12} />}
                Split ({parsed.patterns.length})
              </button>
            </div>
          )}
        </div>
      )}

      {/* Live Vector Tile Preview + Scale Tester */}
      {liveSvgDataUri && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Live Vector Scale Tester</span>
            <select
              className="input"
              value={String(testScale)}
              onChange={(e) => setTestScale(Number(e.target.value) || 1)}
              style={{ width: 'auto', fontSize: 11, padding: '2px 6px' }}
            >
              {PAT_SCALE_PRESETS.map((p) => (
                <option key={p.label} value={String(p.factor)}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div
            style={{
              height: 150,
              borderRadius: 6,
              overflow: 'hidden',
              border: '1px solid var(--border-subtle)',
              background: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <img src={liveSvgDataUri} alt="Live PAT tile" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          </div>
        </div>
      )}

      {/* Lint Results */}
      {parsed.warnings.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: 8, borderRadius: 6, background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.35)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5, color: '#f59e0b' }}>
              <AlertTriangle size={12} /> {parsed.warnings.length} Lint Warning{parsed.warnings.length === 1 ? '' : 's'}
            </span>
            {!status?.readOnly && (
              <button
                className="btn btn-sm"
                onClick={() => void handleSave('inplace', true)}
                disabled={saving}
                title="Sanitize pattern name, wrap lines <=80 chars, ensure <=6 dashes and trailing blank line"
              >
                <Wrench size={11} /> Auto-Fix
              </button>
            )}
          </div>
          <ul style={{ margin: '2px 0 0 16px', padding: 0, fontSize: 11, color: 'var(--text-secondary)' }}>
            {parsed.warnings.slice(0, 5).map((w, idx) => (
              <li key={idx}>{w.message}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div style={{ fontSize: 11.5, color: '#10b981', display: 'flex', alignItems: 'center', gap: 5 }}>
          <CheckCircle2 size={13} /> Revit 2024.1+ &amp; AutoCAD syntax checks passed
        </div>
      )}

      {/* Inline Metadata Editor (Primary Pattern) */}
      {parsed.patterns.length > 1 && !status?.readOnly && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic' }}>
          Split this multi-pattern file to edit individual pattern metadata inline.
        </div>
      )}
      {parsed.patterns.length === 1 && !status?.readOnly && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            className="input"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="Pattern *Name (<=31 chars)"
            style={{ fontSize: 12 }}
          />
          <input
            className="input"
            value={editDesc}
            onChange={(e) => setEditDesc(e.target.value)}
            placeholder="Description"
            style={{ fontSize: 12 }}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <select
              className="input"
              value={editType}
              onChange={(e) => setEditType(e.target.value as PatPatternType)}
              style={{ fontSize: 12 }}
            >
              <option value="DRAFTING">Drafting</option>
              <option value="MODEL">Model</option>
              <option value="UNKNOWN">Unspecified</option>
            </select>
            <select
              className="input"
              value={editUnits}
              onChange={(e) => setEditUnits(e.target.value as PatUnits)}
              style={{ fontSize: 12 }}
            >
              <option value="INCH">Imperial (INCH)</option>
              <option value="MM">Metric (MM)</option>
              <option value="UNKNOWN">Unspecified</option>
            </select>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn btn-sm btn-primary"
              style={{ flex: 1 }}
              onClick={() => void handleSave('inplace', false)}
              disabled={saving}
              title="Overwrite this .pat file on disk and re-index"
            >
              <Save size={12} /> Save in Place
            </button>
            <button
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => void handleSave('copy', false)}
              disabled={saving}
              title="Save as a new .pat file alongside the original"
            >
              <Copy size={12} /> Save as Copy
            </button>
          </div>
        </div>
      )}

      {/* Quick Export */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          className="btn btn-sm"
          onClick={() => void handleQuickExport(editType === 'MODEL' ? 'revit-model' : 'revit-drafting')}
          title="Download clean Revit-ready .pat file"
        >
          <Download size={11} /> Revit .pat
        </button>
        <button
          className="btn btn-sm"
          onClick={() => void handleQuickExport('bluebeam-bhx')}
          title="Download native Bluebeam Revu .bhx hatch set"
        >
          <Download size={11} /> Bluebeam .bhx
        </button>
      </div>
    </div>
  );
};
