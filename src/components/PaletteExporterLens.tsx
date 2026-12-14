import React, { useEffect, useMemo, useState } from 'react';
import { FileDown, Loader2 } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { exportPaletteToPdf } from '../utils/palettePdfExporter';

export const PaletteExporterLens: React.FC = () => {
  const route = useAppStore((s) => s.route);
  const catalog = useAppStore((s) => s.catalog);
  const personalPalettes = useAppStore((s) => s.personalPalettes);
  const addToast = useAppStore((s) => s.addToast);

  const palette =
    route.kind === 'palette'
      ? route.scope === 'personal'
        ? personalPalettes.find((p) => p.id === route.paletteId)
        : catalog.palettes[route.paletteId]
      : undefined;

  const items = useMemo(() => {
    if (!palette) return [];
    return palette.itemIds.map((id) => catalog.items[id]).filter(Boolean);
  }, [palette, catalog.items]);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setSelectedIds(items.map((i) => i.id));
  }, [palette?.id, items.length]);

  if (!palette) {
    return (
      <div className="empty-state" style={{ padding: 24 }}>
        Open a Palette to compile selected assets into a multi-page PDF package.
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
    </div>
  );
};
