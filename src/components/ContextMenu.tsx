import React, { useEffect } from 'react';
import {
  BookmarkPlus,
  Copy,
  ExternalLink,
  Flag,
  FolderOpen,
  GripVertical,
  Link2,
  Tags,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem } from '../types/catalog';

export interface ContextMenuState {
  x: number;
  y: number;
  item: ContentItem;
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  selectedIds: string[];
  onClose: () => void;
  onAddToPalette: (itemIds: string[]) => void;
  onRemoveItems: (itemIds: string[]) => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  menu,
  selectedIds,
  onClose,
  onAddToPalette,
  onRemoveItems,
}) => {
  const status = useAppStore((s) => s.status);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const setRightLens = useAppStore((s) => s.setRightLens);
  const selectItem = useAppStore((s) => s.selectItem);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const addToast = useAppStore((s) => s.addToast);

  useEffect(() => {
    if (!menu) return;
    const handleDown = () => onClose();
    window.addEventListener('click', handleDown);
    return () => window.removeEventListener('click', handleDown);
  }, [menu, onClose]);

  if (!menu) return null;

  const targetIds = selectedIds.includes(menu.item.id) ? selectedIds : [menu.item.id];
  const left = Math.min(menu.x, window.innerWidth - 235);
  const top = Math.min(menu.y, window.innerHeight - 330);

  return (
    <div
      className="context-menu"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        className="context-item"
        onClick={async () => {
          onClose();
          if (menu.item.itemType === 'url') {
            window.open(menu.item.filePath, '_blank', 'noopener');
          } else if (menu.item.metadata?.targetUrl) {
            window.open(menu.item.metadata.targetUrl, '_blank', 'noopener');
          } else {
            await api.openFile(menu.item.filePath);
          }
        }}
      >
        <ExternalLink size={14} />{' '}
        {menu.item.fileExtension.toLowerCase() === 'rfa'
          ? 'Open in Default App (Family Editor)'
          : 'Open in Default App'}
      </button>

      {menu.item.itemType === 'file' && (
        <button
          className="context-item"
          onClick={async () => {
            onClose();
            await api.revealFile(menu.item.filePath);
          }}
        >
          <FolderOpen size={14} /> Reveal in File Explorer
        </button>
      )}

      <button
        className="context-item"
        onClick={async () => {
          onClose();
          try {
            await navigator.clipboard?.writeText(menu.item.filePath);
          } catch {
            // ignore
          }
          await api.copyPath(menu.item.filePath);
          addToast('Copied file path', 'success');
        }}
      >
        <Copy size={14} /> Copy File Path
      </button>

      {menu.item.itemType === 'file' && (
        <button
          className="context-item"
          onClick={async () => {
            onClose();
            await sendToDragTray(targetIds, true);
          }}
        >
          <GripVertical size={14} /> Send to Drag Tray ({targetIds.length})
        </button>
      )}

      <div className="context-sep" />

      <button
        className="context-item"
        onClick={() => {
          onClose();
          onAddToPalette(targetIds);
        }}
      >
        <BookmarkPlus size={14} /> Add to Palette...
      </button>

      <button
        className="context-item"
        onClick={() => {
          onClose();
          selectItem(menu.item.id, false);
          setRightLens('inspector');
        }}
      >
        <Tags size={14} /> Edit Tags &amp; Thumbnail
      </button>

      <button
        className="context-item"
        onClick={() => {
          onClose();
          selectItem(menu.item.id, false);
          setRightLens('related');
        }}
      >
        <Link2 size={14} /> Link Related Content
      </button>

      {!status?.readOnly && (
        <button
          className="context-item"
          onClick={async () => {
            onClose();
            await dispatchOp('ITEM_PATCH', {
              itemId: menu.item.id,
              patch: { isFlagged: !menu.item.isFlagged },
            });
          }}
        >
          <Flag size={14} /> {menu.item.isFlagged ? 'Clear QA/QC Flag' : 'Flag for Review'}
        </button>
      )}

      {!status?.readOnly && (
        <>
          <div className="context-sep" />
          <button
            className="context-item danger"
            onClick={() => {
              onClose();
              onRemoveItems(targetIds);
            }}
          >
            <Trash2 size={14} /> Remove from Channel ({targetIds.length})
          </button>
        </>
      )}
    </div>
  );
};
