import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ContentItem } from '../types/catalog';
import { ContentCard } from './ContentCard';

const GRID_GAP = 14;
const LIST_ROW_HEIGHT = 56;
const OVERSCAN_ROWS = 3;

const ZOOM_MIN_CARD_WIDTH: Record<number, number> = {
  2: 150,
  3: 205,
  4: 260,
  5: 330,
};

const CARD_BODY_EXTRA_HEIGHT = 96;

interface VirtualizedContentGridProps {
  items: ContentItem[];
  gridZoom: number;
  selectedItemIds: string[];
  getChannelTitle?: (item: ContentItem) => string | undefined;
  onSelect: (item: ContentItem, e: React.MouseEvent) => void;
  onDoubleClick: (item: ContentItem) => void;
  onContextMenu: (item: ContentItem, e: React.MouseEvent) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export const VirtualizedContentGrid: React.FC<VirtualizedContentGridProps> = ({
  items,
  gridZoom,
  selectedItemIds,
  getChannelTitle,
  onSelect,
  onDoubleClick,
  onContextMenu,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(960);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 800, containerTop: 0 });

  const selectedSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);

  const isList = gridZoom === 1;
  const minCardW = ZOOM_MIN_CARD_WIDTH[gridZoom] ?? 205;

  const colCount = useMemo(() => {
    if (isList) return 1;
    return Math.max(1, Math.floor((containerWidth + GRID_GAP) / (minCardW + GRID_GAP)));
  }, [isList, containerWidth, minCardW]);

  const rowHeight = useMemo(() => {
    if (isList) return LIST_ROW_HEIGHT;
    const cardWidth = Math.max(120, (containerWidth - GRID_GAP * (colCount - 1)) / colCount);
    const thumbHeight = Math.round(cardWidth * 0.75);
    return thumbHeight + CARD_BODY_EXTRA_HEIGHT + GRID_GAP;
  }, [isList, containerWidth, colCount]);

  const totalRows = Math.ceil(items.length / colCount);
  const totalHeight = totalRows * rowHeight;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const scrollParent = (el.closest('.canvas-scroll') as HTMLElement | null) ?? document.documentElement;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const parentRect =
        scrollParent === document.documentElement
          ? { top: 0, height: window.innerHeight }
          : scrollParent.getBoundingClientRect();
      const sTop =
        scrollParent === document.documentElement ? window.scrollY : scrollParent.scrollTop;
      const offsetInScroll = rect.top - parentRect.top + sTop;
      setContainerWidth(Math.max(240, Math.floor(rect.width)));
      setViewport({
        scrollTop: sTop,
        height: Math.max(300, Math.floor(parentRect.height)),
        containerTop: offsetInScroll,
      });
    };

    measure();

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };

    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    if (scrollParent !== document.documentElement) {
      ro.observe(scrollParent);
    }

    const scrollTarget: EventTarget =
      scrollParent === document.documentElement ? window : scrollParent;
    scrollTarget.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      scrollTarget.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  const relScrollTop = Math.max(0, viewport.scrollTop - viewport.containerTop);
  const startRow = Math.max(0, Math.floor(relScrollTop / rowHeight) - OVERSCAN_ROWS);
  const endRow = Math.min(
    totalRows,
    Math.ceil((relScrollTop + viewport.height) / rowHeight) + OVERSCAN_ROWS
  );

  useEffect(() => {
    if (!hasMore || loadingMore || !onLoadMore) return;
    if (totalRows > 0 && endRow >= totalRows - 2) {
      onLoadMore();
    }
  }, [hasMore, loadingMore, onLoadMore, endRow, totalRows]);

  const startIndex = startRow * colCount;
  const endIndex = Math.min(items.length, endRow * colCount);
  const visibleItems = items.slice(startIndex, endIndex);
  const topOffset = startRow * rowHeight;

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%' }}>
      <div style={{ height: Math.max(0, totalHeight), position: 'relative', width: '100%' }}>
        <div
          style={{
            position: 'absolute',
            top: topOffset,
            left: 0,
            right: 0,
          }}
        >
          {isList ? (
            <div className="content-list">
              {visibleItems.map((item) => (
                <ContentCard
                  key={item.id}
                  item={item}
                  channelTitle={getChannelTitle ? getChannelTitle(item) : undefined}
                  compactList
                  selected={selectedSet.has(item.id)}
                  onSelect={(e) => onSelect(item, e)}
                  onDoubleClick={() => onDoubleClick(item)}
                  onContextMenu={(e) => onContextMenu(item, e)}
                />
              ))}
            </div>
          ) : (
            <div
              className={`content-grid zoom-${gridZoom}`}
              style={{
                gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
              }}
            >
              {visibleItems.map((item) => (
                <ContentCard
                  key={item.id}
                  item={item}
                  channelTitle={getChannelTitle ? getChannelTitle(item) : undefined}
                  selected={selectedSet.has(item.id)}
                  onSelect={(e) => onSelect(item, e)}
                  onDoubleClick={() => onDoubleClick(item)}
                  onContextMenu={(e) => onContextMenu(item, e)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {hasMore && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: '16px 0 8px',
          }}
        >
          <button
            type="button"
            className="btn btn-sm"
            disabled={loadingMore}
            onClick={() => onLoadMore && onLoadMore()}
          >
            {loadingMore ? 'Loading more assets...' : 'Load More Assets'}
          </button>
        </div>
      )}
    </div>
  );
};
