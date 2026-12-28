import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clipboard,
  Copy,
  ExternalLink,
  Flag,
  FolderOpen,
  GripVertical,
  Maximize2,
  MessageSquarePlus,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import { api, withTokenQuery } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ExtractedTextSource } from '../types/catalog';
import { PatManagerPanel } from './PatManagerPanel';

const EXTRACTED_SOURCE_LABELS: Record<ExtractedTextSource, string> = {
  dynamo_sidecar: 'Dynamo Sidecar',
  part_atom: 'PartAtom XML',
  type_catalog: 'Type Catalog',
  pdf_text: 'PDF Text',
  dxf_text: 'DXF Text',
  windows_ocr: 'Windows OCR',
  filename: 'Filename',
};

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export const InspectorLens: React.FC = () => {
  const focusedItemId = useAppStore((s) => s.focusedItemId);
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const capabilities = useAppStore((s) => s.capabilities);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const cacheItemExtractedText = useAppStore((s) => s.cacheItemExtractedText);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const addToast = useAppStore((s) => s.addToast);

  const [newTagKey, setNewTagKey] = useState('');
  const [newTagVal, setNewTagVal] = useState('');
  const [commentText, setCommentText] = useState('');
  const [showExtractedText, setShowExtractedText] = useState(false);
  const [loadingExtractedText, setLoadingExtractedText] = useState(false);

  const item = focusedItemId ? catalog.items[focusedItemId] : null;
  const uploadFnRef = useRef<(dataUrl: string) => Promise<void>>(async () => {});

  useEffect(() => {
    setShowExtractedText(false);
    setLoadingExtractedText(false);
  }, [focusedItemId]);

  useEffect(() => {
    if (!showExtractedText || !item) return;
    if (item.metadata.extractedText) return;
    if (!item.metadata.hasExtractedText && !item.metadata.extractedTextSource) return;
    let cancelled = false;
    setLoadingExtractedText(true);
    void api
      .getItemExtractedText(item.id)
      .then((res) => {
        if (!cancelled && res) {
          cacheItemExtractedText(
            item.id,
            res.extractedText ?? '',
            res.extractedTextSource,
            res.extractedTextSignature
          );
        }
      })
      .catch(() => {
        // ignore transient error
      })
      .finally(() => {
        if (!cancelled) setLoadingExtractedText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [showExtractedText, item, cacheItemExtractedText]);

  const uploadImageDataUrl = async (dataUrl: string) => {
    if (!item || status?.readOnly) return;
    try {
      await api.uploadThumb({
        dataUrl,
        targetType: 'item',
        targetId: item.id,
      });
      await refreshCatalog();
      addToast('Saved custom JPEG thumbnail', 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  uploadFnRef.current = uploadImageDataUrl;

  const hasWritableItem = Boolean(item && !status?.readOnly);

  useEffect(() => {
    if (!hasWritableItem) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const clip of items) {
        if (clip.type.startsWith('image/')) {
          const blob = clip.getAsFile();
          if (!blob) continue;
          const reader = new FileReader();
          reader.onload = () => void uploadFnRef.current(String(reader.result));
          reader.readAsDataURL(blob);
          e.preventDefault();
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [hasWritableItem]);

  if (!item) {
    return (
      <div className="empty-state" style={{ padding: 24 }}>
        Select any content item to inspect compatibility metadata, tags, flags, and comments.
      </div>
    );
  }

  const comments = catalog.comments[item.id] ?? [];

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const k = newTagKey.trim();
    const v = newTagVal.trim();
    if (!k || !v || status?.readOnly) return;
    const existing = item.tags[k] ?? [];
    if (existing.some((x) => x.toLowerCase() === v.toLowerCase())) {
      setNewTagVal('');
      return;
    }
    const patch: Record<string, unknown> = {
      tags: { ...item.tags, [k]: [...existing, v] },
    };
    // If manually re-adding a previously suppressed auto-tag, unsuppress it
    if (item.suppressedAutoTags) {
      const nextSuppressed: Record<string, string[]> = { ...item.suppressedAutoTags };
      const matchKey = Object.keys(nextSuppressed).find((sk) => sk.toLowerCase() === k.toLowerCase());
      if (matchKey) {
        const filtered = nextSuppressed[matchKey].filter((sv) => sv.toLowerCase() !== v.toLowerCase());
        if (filtered.length === 0) delete nextSuppressed[matchKey];
        else nextSuppressed[matchKey] = filtered;
        patch.suppressedAutoTags = nextSuppressed;
      }
    }
    await dispatchOp('ITEM_PATCH', {
      itemId: item.id,
      patch,
    });
    setNewTagVal('');
  };

  const handleRemoveTagVal = async (key: string, val: string) => {
    if (status?.readOnly) return;
    const nextList = (item.tags[key] ?? []).filter((v) => v !== val);
    const nextTags = { ...item.tags };
    if (nextList.length === 0) delete nextTags[key];
    else nextTags[key] = nextList;

    // Guardrail #4: record removed tag in suppressedAutoTags so re-indexing/re-tagging never resurrects it
    const nextSuppressed: Record<string, string[]> = { ...(item.suppressedAutoTags ?? {}) };
    const existingSup = nextSuppressed[key] ?? [];
    if (!existingSup.some((s) => s.toLowerCase() === val.toLowerCase())) {
      nextSuppressed[key] = [...existingSup, val];
    }

    await dispatchOp('ITEM_PATCH', {
      itemId: item.id,
      patch: {
        tags: nextTags,
        suppressedAutoTags: nextSuppressed,
      },
    });
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = commentText.trim();
    if (!text || status?.readOnly) return;
    await dispatchOp('COMMENT_ADD', {
      comment: {
        id: uuidv4(),
        itemId: item.id,
        author: capabilities?.username || 'user',
        text,
        createdAt: new Date().toISOString(),
      },
    });
    setCommentText('');
  };

  const metaRows: Array<[string, string | undefined]> = [
    ['Revit Version', item.metadata.revitVersion],
    ['Revit Build', item.metadata.revitBuild],
    [
      'Revit Category',
      item.metadata.revitCategory
        ? (() => {
            const raw = item.metadata.revitRawCategory?.trim();
            const cat = item.metadata.revitCategory.trim();
            if (!raw) return cat;
            const lastSeg = cat.split(' > ').pop()?.trim() ?? cat;
            return lastSeg.toLowerCase() === raw.toLowerCase() ? cat : `${cat} (${raw})`;
          })()
        : undefined,
    ],
    ['Revit Family', item.metadata.revitFamily],
    ['Revit Type', item.metadata.revitType],
    ['Revit Types', item.metadata.revitTypes && item.metadata.revitTypes.length > 0 ? item.metadata.revitTypes.join(', ') : undefined],
    ['Manufacturer', item.metadata.revitManufacturer],
    ['Model', item.metadata.revitModel],
    ['Host / Placement', item.metadata.revitHostType],
    ['Assembly Code', item.metadata.revitAssemblyCode],
    ['Keynote', item.metadata.revitKeynote],
    ['OmniClass', item.metadata.revitOmniClass],
    ['Sheet Number', item.metadata.revitSheetNumber],
    ['Sheet Name', item.metadata.revitSheetName],
    ['Detail Number', item.metadata.revitDetailNumber],
    ['Classification', item.metadata.revitClassification],
    ['Worksharing', item.metadata.worksharing],
    ['AutoCAD Version', item.metadata.dwgVersion],
    ['SketchUp Version', item.metadata.skpVersion],
    ['Rhino Version', item.metadata.rhinoVersion],
    ['Pattern Name', item.metadata.patPatternName],
    ['Pattern Type', item.metadata.patType && item.metadata.patType !== 'UNKNOWN' ? item.metadata.patType : undefined],
    ['Pattern Units', item.metadata.patUnits && item.metadata.patUnits !== 'UNKNOWN' ? item.metadata.patUnits : undefined],
    ['Patterns in File', item.metadata.patPatternCount ? String(item.metadata.patPatternCount) : undefined],
    ['Dimensions', item.metadata.imageWidth && item.metadata.imageHeight ? `${item.metadata.imageWidth} × ${item.metadata.imageHeight}` : undefined],
    ['Color Mode', item.metadata.colorMode],
    ['Format', item.metadata.formatVersion],
    ['Target URL', item.metadata.targetUrl],
    ['File Type', item.fileExtension.toUpperCase()],
    ['Size', item.itemType === 'file' ? formatBytes(item.fileSize) : 'Web URL'],
    ['Modified', item.fileModifiedAt ? new Date(item.fileModifiedAt).toLocaleDateString() : undefined],
  ];

  const canExpandPreview = Boolean(
    item.thumbnailId ||
      item.fileExtension === 'pdf' ||
      item.fileExtension === 'pat' ||
      item.metadata?.sidecarPath ||
      item.metadata?.sidecarPdfPath
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Preview Box with Click-to-Pop-Out + Drag-Drop + Ctrl+V */}
      <div
        className="lens-section"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDrop={(e) => {
          const f = e.dataTransfer.files?.[0];
          if (f && f.type.startsWith('image/')) {
            e.preventDefault();
            const r = new FileReader();
            r.onload = () => void uploadImageDataUrl(String(r.result));
            r.readAsDataURL(f);
          }
        }}
      >
        <div
          className={`inspector-preview-box ${canExpandPreview ? 'clickable' : ''}`}
          style={{
            background: item.thumbnailId ? 'var(--card-thumb-bg)' : 'var(--bg-surface-elevated)',
          }}
          onClick={() => {
            if (canExpandPreview) openLightbox(item.id);
          }}
          role={canExpandPreview ? 'button' : undefined}
          tabIndex={canExpandPreview ? 0 : undefined}
          onKeyDown={(e) => {
            if (canExpandPreview && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              openLightbox(item.id);
            }
          }}
          title={canExpandPreview ? 'Click to pop out a larger scalable preview window' : undefined}
        >
          {item.thumbnailId ? (
            <img
              src={withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`)}
              alt={item.displayName}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          ) : (
            <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-secondary)' }}>
              <div style={{ fontWeight: 700, marginBottom: 4, color: 'var(--text-primary)' }}>
                No Rasterized Preview
              </div>
              <div style={{ fontSize: 11.5 }}>
                Drop an image here or press <kbd>Ctrl+V</kbd> to attach a screenshot
              </div>
            </div>
          )}
          {canExpandPreview && (
            <span className="inspector-expand-badge">
              <Maximize2 size={12} /> Pop Out
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 14, wordBreak: 'break-word' }}>{item.displayName}</strong>
          {!status?.readOnly && (
            <label
              className="btn btn-sm"
              style={{ cursor: 'pointer', flexShrink: 0 }}
              title="Upload a custom image file to replace this item's thumbnail"
            >
              <Upload size={12} /> Replace Thumb
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    const r = new FileReader();
                    r.onload = () => void uploadImageDataUrl(String(r.result));
                    r.readAsDataURL(f);
                  }
                }}
              />
            </label>
          )}
        </div>

        {!status?.readOnly && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Clipboard size={11} /> Click preview to pop out · Ctrl+V pastes a screenshot thumb.
          </div>
        )}
      </div>

      {item.itemType === 'file' && item.fileExtension.toLowerCase() === 'pat' && (
        <PatManagerPanel item={item} />
      )}

      {/* Actions & Path */}
      <div className="lens-section">
        <span className="lens-label">Source Location &amp; Actions</span>
        <div
          className="mono"
          style={{
            padding: '7px 9px',
            borderRadius: 6,
            background: 'var(--bg-input)',
            border: '1px solid var(--border-subtle)',
            wordBreak: 'break-all',
            fontSize: 11,
          }}
        >
          {item.filePath}
        </div>
        {(() => {
          const extLower = item.fileExtension.toLowerCase();
          const preferDragTray = item.itemType === 'file' && (extLower === 'rfa' || extLower === 'dwg');
          return (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  className={`btn btn-sm ${preferDragTray ? '' : 'btn-primary'}`}
                  onClick={() =>
                    item.itemType === 'url'
                      ? window.open(item.filePath, '_blank', 'noopener')
                      : item.metadata.targetUrl
                      ? window.open(item.metadata.targetUrl, '_blank', 'noopener')
                      : void api.openFile(item.filePath)
                  }
                  title={
                    item.itemType === 'url' || item.metadata.targetUrl
                      ? 'Open this URL in your web browser'
                      : extLower === 'rfa'
                      ? 'Opens the family in the Revit Family Editor. To load it into your open project, use Drag Tray or Copy Path -> Revit Insert -> Load Family.'
                      : 'Open this file in its default Windows application'
                  }
                >
                  <ExternalLink size={12} /> Open
                </button>
                {item.itemType === 'file' && (
                  <button
                    className="btn btn-sm"
                    onClick={() => void api.revealFile(item.filePath)}
                    title="Open Windows Explorer and highlight this source file"
                  >
                    <FolderOpen size={12} /> Reveal
                  </button>
                )}
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard?.writeText(item.filePath);
                    } catch {
                      // ignore
                    }
                    await api.copyPath(item.filePath);
                    addToast('Copied path', 'success');
                  }}
                  title="Copy the full local or UNC file path to your clipboard"
                >
                  <Copy size={12} /> Copy Path
                </button>
                {item.itemType === 'file' && (
                  <button
                    className={`btn btn-sm ${preferDragTray ? 'btn-primary' : ''}`}
                    onClick={() => void sendToDragTray([item.id], true)}
                    title={
                      extLower === 'rfa'
                        ? 'Pin this Revit family to the Drag Tray to drag directly into your open Revit project'
                        : 'Pin this file to the Windows Drag-to-Revit/CAD Tray'
                    }
                  >
                    <GripVertical size={12} /> Drag Tray
                  </button>
                )}
              </div>
              {extLower === 'rfa' && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                  To load a Revit Family (<code className="mono">.rfa</code>) into your open project,
                  use <strong>Drag Tray</strong> or <strong>Copy Path</strong> → Revit{' '}
                  <em>Insert → Load Family</em>. <strong>Open</strong> launches it in the Family Editor.
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* Compatibility Metadata */}
      <div className="lens-section">
        <span className="lens-label">Compatibility &amp; File Metadata</span>
        <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '5px 10px', fontSize: 12 }}>
          {metaRows
            .filter(([, val]) => Boolean(val))
            .map(([label, val]) => (
              <React.Fragment key={label}>
                <span style={{ color: 'var(--text-muted)' }}>{label}</span>
                <span style={{ fontWeight: label.includes('Version') ? 600 : 400 }}>{val}</span>
              </React.Fragment>
            ))}
        </div>
      </div>

      {/* Collapsible Extracted Search Text */}
      {(item.metadata.extractedText || item.metadata.hasExtractedText || item.metadata.extractedTextSource) && (
        <div className="lens-section">
          <button
            type="button"
            onClick={() => setShowExtractedText((v) => !v)}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              color: 'inherit',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {showExtractedText ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span className="lens-label" style={{ margin: 0 }}>
                Extracted Search Text
              </span>
            </span>
            <span
              className="badge"
              style={{ fontSize: 10, padding: '2px 6px' }}
            >
              {EXTRACTED_SOURCE_LABELS[item.metadata.extractedTextSource ?? 'filename'] ?? 'Extracted'}
            </span>
          </button>
          {showExtractedText && (
            <pre
              className="mono"
              style={{
                margin: '6px 0 0',
                padding: '8px 10px',
                maxHeight: 200,
                overflowY: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontSize: 11,
                borderRadius: 6,
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              {loadingExtractedText
                ? 'Loading extracted text...'
                : item.metadata.extractedText || '(No extracted text saved)'}
            </pre>
          )}
        </div>
      )}

      {/* Tags Editor */}
      <div className="lens-section">
        <span className="lens-label">Tags (Key: Value)</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {Object.entries(item.tags).map(([k, vals]) =>
            vals.map((v) => (
              <span key={`${k}:${v}`} className="tag-chip">
                <span className="tag-chip-key">{k}:</span>
                <span>{v}</span>
                {!status?.readOnly && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveTagVal(k, v)}
                    title="Remove tag"
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            ))
          )}
          {Object.keys(item.tags).length === 0 && (
            <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>No tags yet.</span>
          )}
        </div>

        {!status?.readOnly && (
          <form onSubmit={handleAddTag} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <input
              className="input"
              style={{ flex: 1 }}
              value={newTagKey}
              onChange={(e) => setNewTagKey(e.target.value)}
              placeholder="Key"
            />
            <input
              className="input"
              style={{ flex: 1 }}
              value={newTagVal}
              onChange={(e) => setNewTagVal(e.target.value)}
              placeholder="Value"
            />
            <button type="submit" className="btn btn-sm btn-primary" title="Add tag">
              <Plus size={14} />
            </button>
          </form>
        )}
      </div>

      {/* QA/QC Flag & Comments */}
      <div className="lens-section">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span className="lens-label">BIM QA/QC Flag &amp; Comments</span>
          {!status?.readOnly && (
            <button
              className={`btn btn-sm ${item.isFlagged ? 'btn-primary' : ''}`}
              style={
                item.isFlagged
                  ? { background: 'var(--accent-gold)', borderColor: 'var(--accent-gold)', color: '#14171c' }
                  : undefined
              }
              onClick={() =>
                void dispatchOp('ITEM_PATCH', {
                  itemId: item.id,
                  patch: { isFlagged: !item.isFlagged },
                })
              }
            >
              <Flag size={12} /> {item.isFlagged ? 'Flagged' : 'Flag Item'}
            </button>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {comments.map((c) => (
            <div
              key={c.id}
              style={{
                padding: '8px 10px',
                borderRadius: 6,
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
                <strong>{c.author}</strong>
                <span>
                  {new Date(c.createdAt).toLocaleDateString()}
                  {!status?.readOnly && (
                    <button
                      type="button"
                      style={{ marginLeft: 8, color: 'var(--accent-danger)' }}
                      onClick={() =>
                        void dispatchOp('COMMENT_DELETE', {
                          itemId: item.id,
                          commentId: c.id,
                        })
                      }
                      title="Delete comment"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </span>
              </div>
              <div style={{ marginTop: 4, fontSize: 12 }}>{c.text}</div>
            </div>
          ))}
        </div>

        {!status?.readOnly && (
          <form onSubmit={handleAddComment} style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Add BIM QA/QC note..."
            />
            <button type="submit" className="btn btn-sm btn-primary">
              <MessageSquarePlus size={14} />
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
