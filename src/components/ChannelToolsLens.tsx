import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  ScanText,
  Sparkles,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { AutoTagProfile, ContentItem } from '../types/catalog';
import { scanChannelPdfTexts } from '../utils/pdfThumbRenderer';
import {
  computeTagImportDiff,
  exportChannelToTsv,
  extractFilenameKey,
  parseAndDiffTsv,
  parseCsvOrTsvForTagImport,
  type TagImportPreview,
  type TsvDiffPreview,
} from '../utils/tsvTagIO';

type ToolSubTab = 'auto-tag' | 'tag-io' | 'tag-import' | 'key-cards' | 'tags-filters';

const AUTO_TAG_PROFILE_OPTIONS: Array<{ value: AutoTagProfile; label: string; desc: string }> = [
  {
    value: 'general',
    label: 'General / Auto-Detect',
    desc: 'Selects rule scope per file extension (.rfa -> families, .rvt/.dwg/.dxf -> details, .pdf/Office -> documents, .pat/.bhx -> materials).',
  },
  {
    value: 'details',
    label: 'Details & Assemblies',
    desc: 'Runs Material / Finish, System, Condition (incl. Material Transition), Manufacturer, and Attributes.',
  },
  {
    value: 'families',
    label: 'Families & Products',
    desc: 'Prioritizes Revit Category, Manufacturer, Material / Finish (stoplist-filtered), Host / Placement, and Attributes. Skips detail-only System/Condition rules.',
  },
  {
    value: 'materials_hatches',
    label: 'Materials & Hatches',
    desc: 'Runs Material / Finish and Manufacturer rules only.',
  },
  {
    value: 'documents',
    label: 'Documents & Cut Sheets',
    desc: 'Runs Manufacturer, System, and Material / Finish strictly on filename, folder, and Page 1 (<=2,000 chars).',
  },
  {
    value: 'off',
    label: 'Off',
    desc: 'Disables taxonomy auto-tagging (keeps basic file type & version metadata).',
  },
];

export const ChannelToolsLens: React.FC<{ channelId: string }> = ({ channelId }) => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const capabilities = useAppStore((s) => s.capabilities);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const mergeItemsIntoCache = useAppStore((s) => s.mergeItemsIntoCache);
  const storeChannelStats = useAppStore((s) => s.channelStats);
  const catalogVersion = useAppStore((s) => s.catalogVersion);
  const addToast = useAppStore((s) => s.addToast);

  const [tab, setTab] = useState<ToolSubTab>('auto-tag');
  const [retagging, setRetagging] = useState(false);
  const [scanningText, setScanningText] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);

  // Tag IO state
  const [tsvDiff, setTsvDiff] = useState<TsvDiffPreview | null>(null);

  // Tag Import state
  const [sourceKind, setSourceKind] = useState<'channel' | 'file'>('channel');
  const [sourceChannelId, setSourceChannelId] = useState<string>('');
  const [importMode, setImportMode] = useState<'append' | 'replace'>('append');
  const [uploadedCsvRecords, setUploadedCsvRecords] = useState<
    Array<{ filename: string; tags: Record<string, string[]> }> | null
  >(null);
  const [tagImportPreview, setTagImportPreview] = useState<TagImportPreview | null>(null);

  // Key Card override editing state
  const [overrideKey, setOverrideKey] = useState('');
  const [overrideVal, setOverrideVal] = useState('');

  const channel = catalog.channels[channelId];
  const channelItems = useMemo(
    () => Object.values(catalog.items).filter((i) => i.channelId === channelId),
    [catalog.items, channelId]
  );

  React.useEffect(() => {
    const expected = storeChannelStats[channelId]?.itemCount ?? 0;
    if (expected === 0 || channelItems.length >= expected) return;
    let cancelled = false;
    void api
      .queryItems({ channelId, offset: 0, limit: 50000 })
      .then((res) => {
        if (!cancelled) mergeItemsIntoCache(res.items, res.comments);
      })
      .catch(() => {
        // ignore
      });
    return () => {
      cancelled = true;
    };
  }, [channelId, catalogVersion, storeChannelStats, channelItems.length, mergeItemsIntoCache]);

  const allTagKeys = useMemo(() => {
    const keys = new Set<string>(storeChannelStats[channelId]?.tagKeys ?? []);
    for (const item of channelItems) {
      for (const k of Object.keys(item.tags)) keys.add(k);
    }
    const ordered = channel?.tagOrder ?? [];
    const idx = new Map(ordered.map((k, i) => [k, i]));
    return Array.from(keys).sort((a, b) => {
      const ia = idx.get(a);
      const ib = idx.get(b);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return a.localeCompare(b);
    });
  }, [channelItems, channel?.tagOrder]);

  if (!channel) return null;

  // --- TAG IO ---
  const handleExportTsv = () => {
    const tsv = exportChannelToTsv(channelItems, channel.tagOrder);
    const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${channel.title.replace(/[^a-z0-9_-]/gi, '_')}_tags.tsv`;
    a.click();
    URL.revokeObjectURL(url);
    addToast(`Exported ${channelItems.length} item(s) to TSV`, 'success');
  };

  const handleLoadTsvFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const diff = parseAndDiffTsv(String(reader.result), channelItems);
        setTsvDiff(diff);
      } catch (err) {
        addToast(err instanceof Error ? err.message : String(err), 'error');
      }
    };
    reader.readAsText(file);
  };

  const handleApplyTsvDiff = async () => {
    if (!tsvDiff || tsvDiff.changes.length === 0) return;
    const updates = tsvDiff.changes.map((c) => ({
      itemId: c.itemId,
      tags: c.nextTags,
    }));
    await dispatchOp('TAGS_BULK_APPLY', { updates });
    addToast(`Applied Tag IO updates to ${updates.length} item(s)`, 'success');
    setTsvDiff(null);
  };

  // --- TAG IMPORT ---
  const otherChannels = Object.values(catalog.channels).filter((c) => c.id !== channelId);

  const handlePreviewTagImport = () => {
    let records: Array<{ filename: string; tags: Record<string, string[]> }> = [];
    if (sourceKind === 'channel') {
      const srcId = sourceChannelId || otherChannels[0]?.id;
      if (!srcId) return;
      records = Object.values(catalog.items)
        .filter((i: ContentItem) => i.channelId === srcId)
        .map((i) => ({
          filename: extractFilenameKey(i.filePath) || i.displayName,
          tags: i.tags,
        }));
    } else if (uploadedCsvRecords) {
      records = uploadedCsvRecords;
    }

    const preview = computeTagImportDiff(records, channelItems, importMode);
    setTagImportPreview(preview);
  };

  const handleApplyTagImport = async () => {
    if (!tagImportPreview || tagImportPreview.changes.length === 0) return;
    const updates = tagImportPreview.changes.map((c) => ({
      itemId: c.itemId,
      tags: c.nextTags,
    }));
    await dispatchOp('TAGS_BULK_APPLY', { updates });
    addToast(`Imported tags to ${updates.length} matching item(s)`, 'success');
    setTagImportPreview(null);
  };

  // --- KEY CARDS & TAG ORDER ---
  const rawKc = channel.keyCardConfig;
  const kc = {
    enabled: Boolean(rawKc?.enabled),
    layout: (rawKc?.layout === 'banner' ? 'banner' : 'grid') as 'grid' | 'banner',
    keys: Array.isArray(rawKc?.keys) ? rawKc.keys : [],
    treeDepthByKey:
      rawKc?.treeDepthByKey && typeof rawKc.treeDepthByKey === 'object'
        ? rawKc.treeDepthByKey
        : {},
    valueOverrides:
      rawKc?.valueOverrides && typeof rawKc.valueOverrides === 'object'
        ? rawKc.valueOverrides
        : {},
  };
  const safeHiddenTagKeys = Array.isArray(channel.hiddenTagKeys) ? channel.hiddenTagKeys : [];
  const toggleKeyCardKey = async (key: string) => {
    const exists = kc.keys.includes(key);
    const nextKeys = exists ? kc.keys.filter((k) => k !== key) : [...kc.keys, key];
    await dispatchOp('CHANNEL_UPSERT', {
      channel: {
        ...channel,
        keyCardConfig: { ...kc, enabled: nextKeys.length > 0 ? true : kc.enabled, keys: nextKeys },
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const setKeyCardTreeDepth = async (key: string, depth: number) => {
    const nextDepths = { ...kc.treeDepthByKey, [key]: depth };
    await dispatchOp('CHANNEL_UPSERT', {
      channel: {
        ...channel,
        keyCardConfig: { ...kc, treeDepthByKey: nextDepths },
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const moveTagKey = async (key: string, delta: -1 | 1) => {
    const list = [...allTagKeys];
    const idx = list.indexOf(key);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return;
    [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
    await dispatchOp('CHANNEL_UPSERT', {
      channel: { ...channel, tagOrder: list, updatedAt: new Date().toISOString() },
    });
  };

  const toggleHideTagKey = async (key: string) => {
    const hidden = new Set(safeHiddenTagKeys);
    if (hidden.has(key)) hidden.delete(key);
    else hidden.add(key);
    await dispatchOp('CHANNEL_UPSERT', {
      channel: {
        ...channel,
        hiddenTagKeys: Array.from(hidden),
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const overrideValuesForSelectedKey = useMemo(() => {
    const k = overrideKey || kc.keys[0];
    if (!k) return [];
    const vals = new Set<string>();
    for (const item of channelItems) {
      for (const v of item.tags?.[k] ?? []) vals.add(v);
    }
    return Array.from(vals).sort();
  }, [overrideKey, kc.keys, channelItems]);

  const handleProfileChange = async (profile: AutoTagProfile) => {
    if (status?.readOnly) return;
    try {
      await dispatchOp('CHANNEL_UPSERT', {
        channel: {
          ...channel,
          autoTagProfile: profile,
          updatedAt: new Date().toISOString(),
        },
      });
      addToast(`Updated Auto-Tag Profile to ${AUTO_TAG_PROFILE_OPTIONS.find((o) => o.value === profile)?.label ?? profile}`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const [retagProgress, setRetagProgress] = useState<{ done: number; total: number } | null>(null);

  const handleRetag = async () => {
    if (status?.readOnly) return;
    setRetagging(true);
    const fileItems = channelItems.filter((i) => i.itemType === 'file');
    const BATCH = 250;
    setRetagProgress({ done: 0, total: fileItems.length });
    try {
      let totalUpdated = 0;
      let totalTagsAdded = 0;
      let totalNeedsCls = 0;
      if (fileItems.length <= BATCH) {
        const res = await api.retagChannel(channelId, { runOcr: false, returnCatalog: false });
        totalUpdated = res.itemsUpdated;
        totalTagsAdded = res.tagsAdded;
        totalNeedsCls = res.needsClassificationCount;
        setRetagProgress({ done: fileItems.length, total: fileItems.length });
      } else {
        for (let i = 0; i < fileItems.length; i += BATCH) {
          const chunkIds = fileItems.slice(i, i + BATCH).map((x) => x.id);
          const res = await api.retagChannel(channelId, {
            runOcr: false,
            itemIds: chunkIds,
            returnCatalog: false,
            deferCompact: true,
          });
          totalUpdated += res.itemsUpdated;
          totalTagsAdded += res.tagsAdded;
          totalNeedsCls += res.needsClassificationCount;
          setRetagProgress({ done: Math.min(fileItems.length, i + chunkIds.length), total: fileItems.length });
        }
      }
      await refreshCatalog();
      addToast(
        `Re-tagged ${totalUpdated} item(s): +${totalTagsAdded} tag(s), ${totalNeedsCls} needing classification`,
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRetagging(false);
      setRetagProgress(null);
    }
  };

  const handleScanText = async () => {
    if (status?.readOnly) return;
    setScanningText(true);
    setScanProgress({ done: 0, total: 0 });
    try {
      const pdfRes = await scanChannelPdfTexts(channelItems, (done, total) => {
        setScanProgress({ done, total });
      });
      let ocrMsg = '';
      if (capabilities?.hostType === 'powershell') {
        const fileItems = channelItems.filter((i) => i.itemType === 'file');
        const OCR_BATCH = 100;
        let totalOcr = 0;
        setScanProgress({ done: 0, total: fileItems.length });
        for (let i = 0; i < fileItems.length; i += OCR_BATCH) {
          const chunkIds = fileItems.slice(i, i + OCR_BATCH).map((x) => x.id);
          const ocrRes = await api.retagChannel(channelId, {
            runOcr: true,
            itemIds: chunkIds,
            returnCatalog: false,
            deferCompact: true,
          });
          totalOcr += ocrRes.ocrScanned;
          setScanProgress({ done: Math.min(fileItems.length, i + chunkIds.length), total: fileItems.length });
        }
        ocrMsg = totalOcr > 0 ? `, OCR scanned ${totalOcr} sidecar(s)` : '';
      }
      await refreshCatalog();
      addToast(
        `Scanned ${pdfRes.scanned} PDF(s), updated ${pdfRes.updated}${ocrMsg}`,
        'success'
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setScanningText(false);
      setScanProgress(null);
    }
  };

  const activeProfile: AutoTagProfile = channel.autoTagProfile ?? 'general';
  const activeProfileDesc =
    AUTO_TAG_PROFILE_OPTIONS.find((o) => o.value === activeProfile)?.desc ?? '';
  const needsClsCount = channelItems.filter((i) => i.metadata?.needsClassification).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="tabs-row">
        <button
          className={`tab-pill ${tab === 'auto-tag' ? 'active' : ''}`}
          onClick={() => setTab('auto-tag')}
        >
          Auto-Tag
        </button>
        <button
          className={`tab-pill ${tab === 'tag-io' ? 'active' : ''}`}
          onClick={() => setTab('tag-io')}
        >
          Tag IO
        </button>
        <button
          className={`tab-pill ${tab === 'tag-import' ? 'active' : ''}`}
          onClick={() => setTab('tag-import')}
        >
          Tag Import
        </button>
        <button
          className={`tab-pill ${tab === 'key-cards' ? 'active' : ''}`}
          onClick={() => setTab('key-cards')}
        >
          Key Cards
        </button>
        <button
          className={`tab-pill ${tab === 'tags-filters' ? 'active' : ''}`}
          onClick={() => setTab('tags-filters')}
        >
          Filters
        </button>
      </div>

      {tab === 'auto-tag' && (
        <div className="lens-section" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Sparkles size={14} color="var(--accent-primary)" />
            <span className="lens-label" style={{ margin: 0 }}>
              AEC Auto-Tagging &amp; Deep Search
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 600 }}>
              Auto-Tag Profile
            </label>
            <select
              className="input"
              value={activeProfile}
              disabled={Boolean(status?.readOnly)}
              onChange={(e) => void handleProfileChange(e.target.value as AutoTagProfile)}
            >
              {AUTO_TAG_PROFILE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              {activeProfileDesc}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: 6,
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              fontSize: 12,
            }}
          >
            <span style={{ color: 'var(--text-secondary)' }}>Needs Classification</span>
            <strong className="mono">{needsClsCount}</strong>
          </div>

          {!status?.readOnly && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                className="btn btn-primary"
                onClick={() => void handleRetag()}
                disabled={retagging || scanningText}
                title="Re-run taxonomy auto-tagging on all items in this channel while preserving manual tags and respecting deleted (suppressed) tags"
              >
                {retagging ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                {retagging
                  ? retagProgress && retagProgress.total > 0
                    ? `Re-tagging (${retagProgress.done}/${retagProgress.total})...`
                    : 'Re-running Auto-Tagging...'
                  : 'Re-run Auto-Tagging'}
              </button>

              <button
                className="btn"
                onClick={() => void handleScanText()}
                disabled={scanningText || retagging}
                title="Extract Page 1 text from PDFs/sidecars (and run Windows OCR on sidecar images on Windows PowerShell host)"
              >
                {scanningText ? <Loader2 size={14} className="spin" /> : <ScanText size={14} />}
                {scanningText
                  ? scanProgress && scanProgress.total > 0
                    ? `Scanning PDF Text (${scanProgress.done}/${scanProgress.total})...`
                    : 'Scanning PDF / OCR Text...'
                  : 'Scan PDF / OCR Text'}
              </button>
            </div>
          )}

          <p style={{ margin: 0, fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
            Tags you manually remove in the Inspector are suppressed and will never be re-applied.
            Edit the shared dictionary in <strong>Settings → AEC Auto-Tag Taxonomy</strong>.
          </p>
        </div>
      )}

      {tab === 'tag-io' && (
        <div className="lens-section">
          <span className="lens-label">Bulk Tag IO (.TSV Round-Trip)</span>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
            Edit this channel&rsquo;s tags in Excel and re-import. Exports a spreadsheet (
            <code className="mono">.tsv</code>) with Columns A–C as Id, Filepath, and Name; separate
            multiple tag values with <code className="mono">|</code>.
          </p>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={handleExportTsv}>
              <Download size={14} /> Export Channel .TSV
            </button>

            {!status?.readOnly && (
              <label className="btn" style={{ cursor: 'pointer' }}>
                <Upload size={14} /> Import Edited .TSV
                <input
                  type="file"
                  accept=".tsv,.txt"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleLoadTsvFile(f);
                  }}
                />
              </label>
            )}
          </div>

          {tsvDiff && (
            <div className="panel-card" style={{ padding: 12 }}>
              <strong>Tag IO Diff Preview</strong>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '6px 0' }}>
                Matched {tsvDiff.matchedCount}/{tsvDiff.totalRows} rows ·{' '}
                <strong style={{ color: 'var(--accent-success)' }}>+{tsvDiff.addedTagCount}</strong>{' '}
                added ·{' '}
                <strong style={{ color: 'var(--accent-danger)' }}>-{tsvDiff.removedTagCount}</strong>{' '}
                removed
                {tsvDiff.newKeys.length > 0 && ` · New Keys: ${tsvDiff.newKeys.join(', ')}`}
              </div>

              <div style={{ maxHeight: 170, overflowY: 'auto', fontSize: 11.5 }}>
                {tsvDiff.changes.map((c) => (
                  <div key={c.itemId} style={{ padding: '4px 0', borderBottom: '1px solid var(--border-subtle)' }}>
                    <strong>{c.displayName}</strong>:{' '}
                    {c.added.map((a) => `+${a.key}:${a.value}`).join(', ')}{' '}
                    {c.removed.map((r) => `-${r.key}:${r.value}`).join(', ')}
                  </div>
                ))}
                {tsvDiff.changes.length === 0 && (
                  <div style={{ color: 'var(--text-muted)' }}>No tag differences detected.</div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={tsvDiff.changes.length === 0}
                  onClick={() => void handleApplyTsvDiff()}
                >
                  Apply Changes ({tsvDiff.changes.length} items)
                </button>
                <button className="btn btn-sm" onClick={() => setTsvDiff(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'tag-import' && (
        <div className="lens-section">
          <span className="lens-label">Tag Import (Filename-Based Migration)</span>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
            Copy tags from another channel or spreadsheet by matching filenames (useful when
            upgrading e.g. Revit 2024 → 2025).
          </p>

          <div className="form-field">
            <label>Source Type</label>
            <select
              className="select"
              value={sourceKind}
              onChange={(e) => {
                setSourceKind(e.target.value as 'channel' | 'file');
                setTagImportPreview(null);
              }}
            >
              <option value="channel">Another Channel</option>
              <option value="file">CSV / TSV File (with Filename column)</option>
            </select>
          </div>

          {sourceKind === 'channel' ? (
            <div className="form-field">
              <label>Source Channel</label>
              <select
                className="select"
                value={sourceChannelId || otherChannels[0]?.id || ''}
                onChange={(e) => setSourceChannelId(e.target.value)}
              >
                {otherChannels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <label className="btn" style={{ cursor: 'pointer' }}>
              <FileSpreadsheet size={14} /> Select CSV/TSV File
              <input
                type="file"
                accept=".csv,.tsv,.txt"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const r = new FileReader();
                  r.onload = () => {
                    try {
                      setUploadedCsvRecords(parseCsvOrTsvForTagImport(String(r.result)));
                      addToast(`Loaded ${f.name}`, 'info');
                    } catch (err) {
                      addToast(err instanceof Error ? err.message : String(err), 'error');
                    }
                  };
                  r.readAsText(f);
                }}
              />
            </label>
          )}

          <div className="form-field">
            <label>Merge Mode</label>
            <select
              className="select"
              value={importMode}
              onChange={(e) => setImportMode(e.target.value as 'append' | 'replace')}
            >
              <option value="append">Append (keep existing tags + add matched)</option>
              <option value="replace">Purge &amp; Replace (overwrite tags on matched files)</option>
            </select>
          </div>

          <button
            className="btn btn-primary"
            disabled={status?.readOnly}
            onClick={handlePreviewTagImport}
          >
            Preview Filename Matches
          </button>

          {tagImportPreview && (
            <div className="panel-card" style={{ padding: 12 }}>
              <strong>
                Matched {tagImportPreview.matchedCount} item(s) ({tagImportPreview.unmatchedCount}{' '}
                unmatched)
              </strong>
              <div style={{ fontSize: 12, margin: '6px 0', color: 'var(--text-secondary)' }}>
                +{tagImportPreview.addedTagCount} added · -{tagImportPreview.removedTagCount} removed
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={tagImportPreview.changes.length === 0}
                  onClick={() => void handleApplyTagImport()}
                >
                  Apply to {tagImportPreview.changes.length} Item(s)
                </button>
                <button className="btn btn-sm" onClick={() => setTagImportPreview(null)}>
                  Clear
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'key-cards' && (
        <div className="lens-section">
          <span className="lens-label">Key Card Editor</span>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
            Visual category tiles at the top of a Channel so teammates can click through
            folders/disciplines like a visual menu.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className={`btn btn-sm ${kc.enabled ? 'btn-primary' : ''}`}
              disabled={status?.readOnly}
              onClick={() =>
                void dispatchOp('CHANNEL_UPSERT', {
                  channel: {
                    ...channel,
                    keyCardConfig: { ...kc, enabled: !kc.enabled },
                    updatedAt: new Date().toISOString(),
                  },
                })
              }
            >
              {kc.enabled ? 'Enabled' : 'Disabled'}
            </button>
            <select
              className="select"
              style={{ width: 'auto', padding: '4px 8px' }}
              value={kc.layout}
              disabled={status?.readOnly}
              onChange={(e) =>
                void dispatchOp('CHANNEL_UPSERT', {
                  channel: {
                    ...channel,
                    keyCardConfig: { ...kc, layout: e.target.value as 'grid' | 'banner' },
                    updatedAt: new Date().toISOString(),
                  },
                })
              }
            >
              <option value="grid">Grid Layout</option>
              <option value="banner">Banner Layout</option>
            </select>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 12, fontWeight: 600 }}>Active Drill-Down Keys</label>
            {allTagKeys.map((k) => {
              const checked = kc.keys.includes(k);
              const depth = kc.treeDepthByKey[k] ?? 1;
              return (
                <div
                  key={k}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                >
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={status?.readOnly}
                      onChange={() => void toggleKeyCardKey(k)}
                    />
                    <span>{k}</span>
                    {checked && (
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        L{kc.keys.indexOf(k) + 1}
                      </span>
                    )}
                  </label>
                  {checked && (
                    <select
                      className="select"
                      style={{ width: 'auto', padding: '2px 6px', fontSize: 11 }}
                      value={depth}
                      disabled={status?.readOnly}
                      title="Maximum hierarchy depth shown in Key Cards (for ' > ' categories such as Revit Category)"
                      onChange={(e) => void setKeyCardTreeDepth(k, Number(e.target.value))}
                    >
                      <option value={1}>Depth 1 (Top Level)</option>
                      <option value={2}>Depth 2 (+ Subcategories)</option>
                      <option value={3}>Depth 3 (Full Tree)</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>

          {kc.keys.length > 0 && !status?.readOnly && (
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
              <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 6 }}>
                Customize Value Card Style
              </label>
              <select
                className="select"
                style={{ marginBottom: 6 }}
                value={overrideKey || kc.keys[0]}
                onChange={(e) => {
                  setOverrideKey(e.target.value);
                  setOverrideVal('');
                }}
              >
                {kc.keys.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>

              <select
                className="select"
                style={{ marginBottom: 8 }}
                value={overrideVal || overrideValuesForSelectedKey[0] || ''}
                onChange={(e) => setOverrideVal(e.target.value)}
              >
                {overrideValuesForSelectedKey.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>

              {(overrideVal || overrideValuesForSelectedKey[0]) && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    defaultValue="#2774AE"
                    onChange={(e) => {
                      const k = overrideKey || kc.keys[0];
                      const v = overrideVal || overrideValuesForSelectedKey[0];
                      const curKeyMap = kc.valueOverrides[k] ?? {};
                      void dispatchOp('CHANNEL_UPSERT', {
                        channel: {
                          ...channel,
                          keyCardConfig: {
                            ...kc,
                            valueOverrides: {
                              ...kc.valueOverrides,
                              [k]: {
                                ...curKeyMap,
                                [v]: { ...(curKeyMap[v] ?? {}), bgColor: e.target.value },
                              },
                            },
                          },
                          updatedAt: new Date().toISOString(),
                        },
                      });
                    }}
                  />
                  <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                    <Upload size={12} /> 16:9 Art
                    <input
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        const k = overrideKey || kc.keys[0];
                        const v = overrideVal || overrideValuesForSelectedKey[0];
                        const r = new FileReader();
                        r.onload = async () => {
                          await api.uploadThumb({
                            dataUrl: String(r.result),
                            targetType: 'keycard',
                            targetId: channel.id,
                            key: k,
                            value: v,
                          });
                          await refreshCatalog();
                          addToast(`Updated Key Card artwork for ${v}`, 'success');
                        };
                        r.readAsDataURL(f);
                      }}
                    />
                  </label>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'tags-filters' && (
        <div className="lens-section">
          <span className="lens-label">Tags &amp; Filters Order / Visibility</span>
          {allTagKeys.map((key, idx) => {
            const isHidden = safeHiddenTagKeys.includes(key);
            return (
              <div
                key={key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 8px',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 6,
                  opacity: isHidden ? 0.55 : 1,
                }}
              >
                <span>{key}</span>
                {!status?.readOnly && (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className="icon-btn"
                      disabled={idx === 0}
                      onClick={() => void moveTagKey(key, -1)}
                      title="Move up"
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={idx === allTagKeys.length - 1}
                      onClick={() => void moveTagKey(key, 1)}
                      title="Move down"
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => void toggleHideTagKey(key)}
                      title={isHidden ? 'Show in filter bar' : 'Hide from filter bar'}
                    >
                      {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
