import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileDown, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PAT_SCALE_PRESETS } from '../utils/patEngine';
import { exportPaletteToPdf } from '../utils/palettePdfExporter';

export const PaletteExporterLens: React.FC = () => {
  const route = useAppStore((s) => s.route);
  const catalog = useAppStore((s) => s.catalog);
  const ensureItemsLoaded = useAppStore((s) => s.ensureItemsLoaded);
  const personalPalettes = useAppStore((s) => s.personalPalettes);
  const addToast = useAppStore((s) => s.addToast);

  const palette =
    route.kind === 'palette'
      ? route.scope === 'personal'
        ? personalPalettes.find((p) => p.id === route.paletteId)
        : catalog.palettes[route.paletteId]
      : undefined;

  useEffect(() => {
    if (palette && palette.itemIds.length > 0) {
      void ensureItemsLoaded(palette.itemIds);
    }
  }, [palette, ensureItemsLoaded]);

  const items = useMemo(() => {
    if (!palette) return [];
    return palette.itemIds.map((id) => catalog.items[id]).filter(Boolean);
  }, [palette, catalog.items]);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);

  // Batch .pat / .bhx compiler state
  const [patTarget, setPatTarget] = useState<'revit-drafting' | 'revit-model' | 'bluebeam-pat' | 'bluebeam-bhx'>('revit-drafting');
  const [patUnits, setPatUnits] = useState<'INCH' | 'MM'>('INCH');
  const [patScale, setPatScale] = useState<number>(1);
  const [patExporting, setPatExporting] = useState(false);
  const [patWarnings, setPatWarnings] = useState<string[]>([]);

  useEffect(() => {
    setSelectedIds(items.map((i) => i.id));
  }, [palette?.id, items.length]);

  const selectedPatIds = useMemo(
    () =>
      items
        .filter((i) => selectedIds.includes(i.id) && i.fileExtension.toLowerCase() === 'pat')
        .map((i) => i.id),
    [items, selectedIds]
  );

  if (!palette) {
    return (
      <div className="empty-state" style={{ padding: 24 }}>
        Open a Palette to compile selected assets into a multi-page PDF package or a Revit/Bluebeam hatch bundle.
      </div>
    );
  }

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleCompilePdf = async () => {
    const chosen = items.filter((i) => selectedIds.includes(i.id));
    if (chosen.length === 0) return;

    setExporting(true);
    try {
      const channelNames: Record<string, string> = {};
      for (const ch of Object.values(catalog.channels)) {
        channelNames[ch.id] = ch.title;
      }
      const pdfBytes = await exportPaletteToPdf({
        paletteName: palette.name,
        items: chosen,
        commentsByItem: catalog.comments,
        channelNames,
      });

      const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${palette.name.replace(/[^a-z0-9_-]/gi, '_')}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      addToast(`Compiled ${chosen.length} item(s) to PDF`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleCompilePatBundle = async () => {
    if (selectedPatIds.length === 0) return;
    setPatExporting(true);
    setPatWarnings([]);
    try {
      const res = await api.exportPatBundle({
        itemIds: selectedPatIds,
        target: patTarget,
        units: patUnits,
        scaleFactor: patScale,
        bundleName: palette.name,
      });
      setPatWarnings(res.warnings ?? []);
      const blob = new Blob([res.content], { type: res.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      addToast(`Exported ${res.count} hatch pattern(s) to ${res.filename}`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPatExporting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="lens-section">
        <span className="lens-label">Palette PDF Exporter</span>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
          PDFs merge native pages; images export full-page; CAD/Revit files (
          <code className="mono">.rvt</code>, <code className="mono">.rfa</code>,{' '}
          <code className="mono">.dwg</code>) compile as{' '}
          <strong>Thumbnail + Metadata</strong> contact sheets.
        </p>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            className="btn btn-sm"
            onClick={() => setSelectedIds(items.map((i) => i.id))}
          >
            Select All
          </button>
          <button className="btn btn-sm" onClick={() => setSelectedIds([])}>
            Clear
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 340, overflowY: 'auto' }}>
          {items.map((item) => (
            <label
              key={item.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid var(--border-subtle)',
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <input
                  type="checkbox"
                  checked={selectedIds.includes(item.id)}
                  onChange={() => toggleId(item.id)}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.displayName}
                </span>
              </span>
              <span className={`ext-badge ${item.fileExtension}`}>
                {item.fileExtension.toUpperCase()}
              </span>
            </label>
          ))}
        </div>

        <button
          className="btn btn-primary"
          disabled={selectedIds.length === 0 || exporting}
          onClick={() => void handleCompilePdf()}
        >
          {exporting ? <Loader2 size={14} /> : <FileDown size={14} />}
          {exporting
            ? 'Compiling PDF...'
            : `Export ${selectedIds.length} Item(s) to PDF`}
        </button>
      </div>

      {selectedPatIds.length > 0 && (
        <div className="lens-section" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span className="lens-label">PAT / Bluebeam Hatch Bundle Compiler</span>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
            Compile {selectedPatIds.length} selected <code className="mono">.pat</code> asset(s) into a Revit 2024.1+ combined <code className="mono">.pat</code> or a Bluebeam Revu <code className="mono">.bhx</code> hatch set.
          </p>

          <select
            className="input"
            value={patTarget}
            onChange={(e) => setPatTarget(e.target.value as typeof patTarget)}
            style={{ fontSize: 12 }}
          >
            <option value="revit-drafting">Revit Combined Drafting (.pat)</option>
            <option value="revit-model">Revit Combined Model (.pat)</option>
            <option value="bluebeam-pat">Bluebeam Revu Scaled (.pat)</option>
            <option value="bluebeam-bhx">Bluebeam Revu Native Hatch Set (.bhx)</option>
          </select>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <select
              className="input"
              value={patUnits}
              onChange={(e) => setPatUnits(e.target.value as 'INCH' | 'MM')}
              style={{ fontSize: 12 }}
            >
              <option value="INCH">Imperial (INCH)</option>
              <option value="MM">Metric (MM)</option>
            </select>
            <select
              className="input"
              value={String(patScale)}
              onChange={(e) => setPatScale(Number(e.target.value) || 1)}
              style={{ fontSize: 12 }}
            >
              {PAT_SCALE_PRESETS.map((p) => (
                <option key={p.label} value={String(p.factor)}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <button
            className="btn btn-primary"
            disabled={patExporting}
            onClick={() => void handleCompilePatBundle()}
          >
            {patExporting ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
            {patExporting
              ? 'Compiling Hatch Bundle...'
              : `Export ${selectedPatIds.length} .PAT Asset(s)`}
          </button>

          {patWarnings.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: '#f59e0b' }}>
              {patWarnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
