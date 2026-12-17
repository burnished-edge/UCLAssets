import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  Maximize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api, withTokenQuery } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem } from '../types/catalog';

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'jpe', 'png', 'gif', 'webp', 'bmp', 'svg']);

interface PreviewLightboxModalProps {
  item: ContentItem;
  onClose: () => void;
}

export const PreviewLightboxModal: React.FC<PreviewLightboxModalProps> = ({ item, onClose }) => {
  const catalog = useAppStore((s) => s.catalog);
  const selectItem = useAppStore((s) => s.selectItem);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const addToast = useAppStore((s) => s.addToast);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [useThumbFallback, setUseThumbFallback] = useState(false);
  const [viewMode, setViewMode] = useState<'image' | 'pdf'>('image');
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  // Sibling items in the same channel for Previous/Next navigation
  const channelSiblings = useMemo(() => {
    return Object.values(catalog.items)
      .filter((it) => it.channelId === item.channelId)
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { numeric: true }));
  }, [catalog.items, item.channelId]);

  const currentIndex = channelSiblings.findIndex((it) => it.id === item.id);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < channelSiblings.length - 1;

  const pdfPath =
    item.itemType === 'file'
      ? item.fileExtension === 'pdf'
        ? item.filePath
        : item.metadata?.sidecarPdfPath || null
      : null;

  const fullImagePath =
    item.itemType === 'file'
      ? IMAGE_EXTS.has(item.fileExtension.toLowerCase())
        ? item.filePath
        : item.metadata?.sidecarPath || null
      : null;

  const thumbUrl = item.thumbnailId
    ? withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`)
    : null;

  const primaryImageUrl =
    !useThumbFallback && fullImagePath
      ? withTokenQuery(`/api/files/raw?path=${encodeURIComponent(fullImagePath)}`)
      : thumbUrl;

  const pdfUrl = pdfPath
    ? withTokenQuery(`/api/files/raw?path=${encodeURIComponent(pdfPath)}`)
    : null;

  // Reset zoom/pan/fallback ONLY when switching to a different item
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setUseThumbFallback(false);
    setViewMode(!fullImagePath && !thumbUrl && Boolean(pdfUrl) ? 'pdf' : 'image');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  const goPrev = () => {
    if (hasPrev) selectItem(channelSiblings[currentIndex - 1].id);
  };

  const goNext = () => {
    if (hasNext) selectItem(channelSiblings[currentIndex + 1].id);
  };

  const clampZoom = (next: number) => Math.min(5, Math.max(0.25, Math.round(next * 100) / 100));

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        if (hasPrev) {
          e.preventDefault();
          selectItem(channelSiblings[currentIndex - 1].id);
        }
      } else if (e.key === 'ArrowRight') {
        if (hasNext) {
          e.preventDefault();
          selectItem(channelSiblings[currentIndex + 1].id);
        }
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom((z) => clampZoom(z + 0.25));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom((z) => clampZoom(z - 0.25));
      } else if (e.key === '0') {
        e.preventDefault();
        resetView();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, hasPrev, hasNext, channelSiblings, currentIndex, selectItem]);

  const handleWheel = (e: React.WheelEvent) => {
    if (viewMode !== 'image') return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.2 : -0.2;
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (viewMode !== 'image' || e.button !== 0) return;
    e.preventDefault();
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
  };

  const handleMouseUp = () => {
    setDragging(false);
    dragStartRef.current = null;
  };

  const versionTag =
    item.metadata?.revitVersion
      ? `Revit ${item.metadata.revitVersion}`
      : item.metadata?.dwgVersion || item.metadata?.rhinoVersion || item.metadata?.skpVersion || null;

  return (
    <div
      className="modal-backdrop lightbox-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${item.displayName}`}
    >
      <div className="lightbox-shell" onClick={(e) => e.stopPropagation()}>
        {/* Header Bar */}
        <div className="lightbox-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <strong
              style={{
                fontSize: 14.5,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {item.displayName}
            </strong>
            <span className="pill">{item.fileExtension.toUpperCase()}</span>
            {versionTag && <span className="pill pill-accent">{versionTag}</span>}
            {channelSiblings.length > 1 && (
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                {currentIndex + 1} / {channelSiblings.length}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {pdfUrl && primaryImageUrl && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setViewMode(viewMode === 'image' ? 'pdf' : 'image')}
                title={viewMode === 'image' ? 'Switch to embedded PDF viewer' : 'Switch to zoomable image preview'}
              >
                {viewMode === 'image' ? <FileText size={13} /> : <ImageIcon size={13} />}
                {viewMode === 'image' ? 'PDF View' : 'Image View'}
              </button>
            )}

            {viewMode === 'image' && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setZoom((z) => clampZoom(z - 0.25))}
                  title="Zoom out (-)"
                >
                  <ZoomOut size={13} />
                </button>
                <span
                  className="mono"
                  style={{ minWidth: 44, textAlign: 'center', fontSize: 11.5, color: 'var(--text-secondary)' }}
                >
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setZoom((z) => clampZoom(z + 0.25))}
                  title="Zoom in (+)"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={resetView}
                  title="Fit to window (0)"
                >
                  <RotateCcw size={12} /> Fit
                </button>
              </>
            )}

            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              title="Close preview (Esc)"
              aria-label="Close preview"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* Main Scalable Viewport */}
        <div
          className={`lightbox-stage ${dragging ? 'dragging' : ''}`}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onDoubleClick={() => {
            if (viewMode !== 'image') return;
            if (zoom > 1.05) resetView();
            else setZoom(2);
          }}
        >
          {hasPrev && (
            <button
              type="button"
              className="lightbox-nav prev"
              onClick={(e) => {
                e.stopPropagation();
                goPrev();
              }}
              title="Previous item (Left Arrow)"
              aria-label="Previous item"
            >
              <ChevronLeft size={22} />
            </button>
          )}

          {viewMode === 'pdf' && pdfUrl ? (
            <iframe
              src={pdfUrl}
              title={item.displayName}
              style={{ width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
            />
          ) : primaryImageUrl ? (
            <img
              src={primaryImageUrl}
              alt={item.displayName}
              draggable={false}
              onError={() => {
                if (!useThumbFallback && fullImagePath && thumbUrl) {
                  setUseThumbFallback(true);
                }
              }}
              style={{
                maxWidth: '94%',
                maxHeight: '94%',
                objectFit: 'contain',
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                transition: dragging ? 'none' : 'transform 100ms ease-out',
                userSelect: 'none',
                boxShadow: '0 12px 36px rgba(0,0,0,0.45)',
                background: '#ffffff',
                borderRadius: 4,
              }}
            />
          ) : (
            <div style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: 24 }}>
              <Maximize2 size={32} style={{ opacity: 0.4, marginBottom: 10 }} />
              <div style={{ fontWeight: 600 }}>No Preview Available</div>
              <div style={{ fontSize: 12, marginTop: 4 }}>
                Attach a screenshot in the Inspector or run the Dynamo thumbnail exporter.
              </div>
            </div>
          )}

          {hasNext && (
            <button
              type="button"
              className="lightbox-nav next"
              onClick={(e) => {
                e.stopPropagation();
                goNext();
              }}
              title="Next item (Right Arrow)"
              aria-label="Next item"
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>

        {/* Footer Quick Actions & Path */}
        <div className="lightbox-footer">
          <div
            className="mono"
            style={{
              fontSize: 11.5,
              color: 'var(--text-secondary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
            }}
            title={item.filePath}
          >
            {item.filePath}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 6 }}>
              Scroll to zoom · Drag to pan · Double-click to toggle 200%
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() =>
                item.itemType === 'url'
                  ? window.open(item.filePath, '_blank', 'noopener')
                  : void api.openFile(item.filePath)
              }
              title="Open file in its native Windows application"
            >
              <ExternalLink size={12} /> Open
            </button>
            {item.itemType === 'file' && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void api.revealFile(item.filePath)}
                title="Highlight this file in Windows Explorer"
              >
                <FolderOpen size={12} /> Reveal
              </button>
            )}
            <button
              type="button"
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
              title="Copy full file or UNC path to clipboard"
            >
              <Copy size={12} /> Copy Path
            </button>
            {item.itemType === 'file' && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void sendToDragTray([item.id], true)}
                title="Pin file to Drag-to-Revit/CAD Tray"
              >
                <GripVertical size={12} /> Drag Tray
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
