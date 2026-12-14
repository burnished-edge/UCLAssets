import React from 'react';
import {
  AlertTriangle,
  Copy,
  Flag,
  Globe,
  GripVertical,
} from 'lucide-react';
import { api, withTokenQuery } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem } from '../types/catalog';

interface ContentCardProps {
  item: ContentItem;
  channelTitle?: string;
  compactList?: boolean;
  selected: boolean;
  onSelect: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

function getVersionBadge(item: ContentItem): string | null {
  if (item.metadata.revitVersion) return `RVT ${item.metadata.revitVersion}`;
  if (item.metadata.dwgVersion) return item.metadata.dwgVersion.replace('AutoCAD ', 'CAD ');
  if (item.metadata.skpVersion) return item.metadata.skpVersion;
  if (item.metadata.rhinoVersion) return item.metadata.rhinoVersion;
  return null;
}

export const ContentCard: React.FC<ContentCardProps> = ({
  item,
  channelTitle,
  compactList = false,
  selected,
  onSelect,
  onDoubleClick,
  onContextMenu,
}) => {
  const status = useAppStore((s) => s.status);
  const addToast = useAppStore((s) => s.addToast);
  const refreshCatalog = useAppStore((s) => s.refreshCatalog);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);

  const verBadge = getVersionBadge(item);
  const extUpper = (item.fileExtension || (item.itemType === 'url' ? 'URL' : 'FILE')).toUpperCase();

  const handleCopyPath = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard?.writeText(item.filePath);
    } catch {
      // fallback via backend
    }
    try {
      await api.copyPath(item.filePath);
      addToast('Copied path to clipboard', 'success');
    } catch {
      addToast('Copied path', 'success');
    }
  };

  const handleDropImage = async (e: React.DragEvent) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file || !file.type.startsWith('image/')) return;
    e.preventDefault();
    e.stopPropagation();
    if (status?.readOnly) {
      addToast('Read-only catalog: cannot override thumbnail.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await api.uploadThumb({
          dataUrl: String(reader.result),
          targetType: 'item',
          targetId: item.id,
        });
        await refreshCatalog();
        addToast(`Updated custom JPEG thumbnail for ${item.displayName}`, 'success');
      } catch (err) {
        addToast(err instanceof Error ? err.message : String(err), 'error');
      }
    };
    reader.readAsDataURL(file);
  };

  if (compactList) {
    return (
      <div
        className={`content-list-row ${selected ? 'selected' : ''}`}
        onClick={onSelect}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      >
        <div
          style={{
            width: 36,
            height: 28,
            borderRadius: 4,
            overflow: 'hidden',
            background: 'var(--card-thumb-bg)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {item.thumbnailId ? (
            <img
              src={withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`)}
              alt=""
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          ) : (
            <span className={`ext-badge ${item.fileExtension}`} style={{ fontSize: 9, padding: '1px 4px' }}>
              {extUpper.slice(0, 4)}
            </span>
          )}
        </div>

        <div style={{ minWidth: 0 }}>
          <div className="card-title">{item.displayName}</div>
        </div>

        <div>
          <span className={`ext-badge ${item.fileExtension}`}>{extUpper}</span>
        </div>

        <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {verBadge || '—'}
        </div>

        <div
          className="mono"
          style={{
            fontSize: 11,
            color: 'var(--text-muted)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={item.filePath}
        >
          {item.filePath}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
          {item.status === 'broken_path' && (
            <span className="status-badge-broken">Broken</span>
          )}
          {item.isFlagged && <Flag size={13} color="var(--accent-gold)" />}
          <button
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={handleCopyPath}
            title="Copy UNC/file path"
          >
            <Copy size={13} />
          </button>
          {item.itemType === 'file' && (
            <button
              className="icon-btn"
              style={{ width: 24, height: 24 }}
              onClick={(e) => {
                e.stopPropagation();
                void sendToDragTray([item.id], false);
              }}
              title="Pin to Drag-to-Revit Tray"
            >
              <GripVertical size={13} />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`content-card ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => void handleDropImage(e)}
    >
      <div className="thumb-box">
        {item.thumbnailId ? (
          <img
            src={withTokenQuery(`/api/thumbs/${item.thumbnailId}.jpg`)}
            alt={item.displayName}
            loading="lazy"
          />
        ) : (
          <div className="metadata-fallback-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingRight: 44 }}>
              <span className={`ext-badge ${item.fileExtension}`}>{extUpper}</span>
              {verBadge && <span className="version-pill">{verBadge}</span>}
            </div>

            <div style={{ margin: 'auto 0' }}>
              {item.itemType === 'url' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)' }}>
                  <Globe size={18} color="var(--accent-primary)" />
                  <span style={{ fontSize: 11.5, wordBreak: 'break-all' }}>
                    {item.metadata.urlTitle || item.filePath}
                  </span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {item.metadata.revitFamily && (
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {item.metadata.revitFamily}
                    </div>
                  )}
                  {item.metadata.revitType && (
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                      {item.metadata.revitType}
                    </div>
                  )}
                  {(item.metadata.revitSheetNumber || item.metadata.revitDetailNumber) && (
                    <div className="mono" style={{ fontSize: 10.5, color: 'var(--accent-primary)' }}>
                      {[
                        item.metadata.revitSheetNumber && `Sheet ${item.metadata.revitSheetNumber}`,
                        item.metadata.revitDetailNumber && `Detail ${item.metadata.revitDetailNumber}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  )}
                  {!item.metadata.revitFamily && !item.metadata.revitSheetNumber && (
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      No embedded preview — drop or paste image in Inspector
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
              {Object.keys(item.tags).length} tag(s)
            </div>
          </div>
        )}

        <div className="thumb-overlay-top">
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {item.thumbnailId && (
              <span className={`ext-badge ${item.fileExtension}`}>{extUpper}</span>
            )}
            {item.thumbnailId && verBadge && <span className="version-pill">{verBadge}</span>}
          </div>

          <div style={{ display: 'flex', gap: 4 }}>
            {item.status === 'broken_path' && (
              <span className="status-badge-broken" title="Source path missing on disk">
                <AlertTriangle size={10} /> Missing
              </span>
            )}
            {item.isFlagged && (
              <span className="flag-pill" title="Flagged for QA/QC">
                <Flag size={10} />
              </span>
            )}
          </div>
        </div>

        <div className="card-hover-actions">
          <button
            className="hover-action-btn"
            onClick={handleCopyPath}
            title="Copy UNC/file path"
          >
            <Copy size={13} />
          </button>
          {item.itemType === 'file' && (
            <button
              className="hover-action-btn"
              onClick={(e) => {
                e.stopPropagation();
                void sendToDragTray([item.id], false);
              }}
              title="Pin to Drag-to-Revit Tray"
            >
              <GripVertical size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="card-body">
        <div className="card-title" title={item.displayName}>
          {item.displayName}
        </div>
        <div className="card-sub">
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {channelTitle
              ? channelTitle
              : Object.entries(item.tags)
                  .slice(0, 2)
                  .map(([k, v]) => `${k}: ${v[0]}`)
                  .join(' · ') || item.fileExtension.toUpperCase()}
          </span>
          {item.thumbnailNeedsReview && item.itemType === 'file' && (
            <span
              title="Needs thumbnail preview"
              style={{ color: 'var(--accent-gold)', whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              No thumb
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
