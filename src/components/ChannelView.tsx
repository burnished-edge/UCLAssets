import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Flag,
  FolderPlus,
  Globe,
  GripVertical,
  SlidersHorizontal,
  Tags,
  Trash2,
  Wrench,
} from 'lucide-react';
import { api } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import type { ContentItem, KeyCardStatBucket, QueryFacetGroup, QueryFacetValue } from '../types/catalog';
import type { SortField } from '../utils/searchEngine';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import {
  AddToPaletteModal,
  AddUrlModal,
  BulkTagModal,
  IndexFolderModal,
} from './IndexAndUrlModals';
import { KeyCardsSection, type ActiveKeyCardTarget } from './KeyCardsSection';
import { VirtualizedContentGrid } from './VirtualizedContentGrid';

const PAGE_LIMIT = 120;

interface FacetTreeNode {
  fullPath: string;
  label: string;
  depth: number;
  directCount: number;
  totalCount: number;
  children: FacetTreeNode[];
}

function buildFacetTree(
  values: QueryFacetValue[],
  sortMode: 'alpha' | 'count'
): FacetTreeNode[] {
  const nodeMap = new Map<string, FacetTreeNode>();
  const roots: FacetTreeNode[] = [];

  for (const item of values) {
    const parts = item.value.split(' > ').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    let currentPath = '';
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      currentPath = i === 0 ? seg : `${currentPath} > ${seg}`;
      let node = nodeMap.get(currentPath);
      if (!node) {
        node = {
          fullPath: currentPath,
          label: seg,
          depth: i,
          directCount: 0,
          totalCount: 0,
          children: [],
        };
        nodeMap.set(currentPath, node);
        if (i === 0) {
          roots.push(node);
        } else {
          const parentPath = parts.slice(0, i).join(' > ');
          nodeMap.get(parentPath)?.children.push(node);
        }
      }
      node.totalCount += item.count;
      if (i === parts.length - 1) {
        node.directCount += item.count;
      }
    }
  }

  const sortNodes = (nodes: FacetTreeNode[]) => {
    nodes.sort((a, b) => {
      if (sortMode === 'count') {
        const diff = b.totalCount - a.totalCount;
        if (diff !== 0) return diff;
      }
      return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' });
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortNodes(n.children);
    }
  };
  sortNodes(roots);
  return roots;
}

function filterFacetTree(nodes: FacetTreeNode[], queryLow: string): FacetTreeNode[] {
  if (!queryLow) return nodes;
  const out: FacetTreeNode[] = [];
  for (const n of nodes) {
    const filteredChildren = filterFacetTree(n.children, queryLow);
    if (
      n.label.toLowerCase().includes(queryLow) ||
      n.fullPath.toLowerCase().includes(queryLow) ||
      filteredChildren.length > 0
    ) {
      out.push({ ...n, children: filteredChildren });
    }
  }
  return out;
}

export const ChannelView: React.FC<{ channelId: string }> = ({ channelId }) => {
  const catalog = useAppStore((s) => s.catalog);
  const status = useAppStore((s) => s.status);
  const storeChannelStats = useAppStore((s) => s.channelStats);
  const catalogVersion = useAppStore((s) => s.catalogVersion);
  const mergeItemsIntoCache = useAppStore((s) => s.mergeItemsIntoCache);
  const setRoute = useAppStore((s) => s.setRoute);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const keyCardPath = useAppStore((s) => s.keyCardPath);
  const tagFilters = useAppStore((s) => s.tagFilters);
  const tagMatchMode = useAppStore((s) => s.tagMatchMode);
  const toggleTagFilter = useAppStore((s) => s.toggleTagFilter);
  const toggleKeyMatchMode = useAppStore((s) => s.toggleKeyMatchMode);
  const onlyFlagged = useAppStore((s) => s.onlyFlagged);
  const onlyBroken = useAppStore((s) => s.onlyBroken);
  const onlyNeedsThumb = useAppStore((s) => s.onlyNeedsThumb);
  const onlyNeedsClassification = useAppStore((s) => s.onlyNeedsClassification);
  const setQuickFilter = useAppStore((s) => s.setQuickFilter);
  const sortBy = useAppStore((s) => s.sortBy);
  const sortDir = useAppStore((s) => s.sortDir);
  const setSort = useAppStore((s) => s.setSort);
  const gridZoom = useAppStore((s) => s.gridZoom);
  const setGridZoom = useAppStore((s) => s.setGridZoom);
  const selectedItemIds = useAppStore((s) => s.selectedItemIds);
  const selectItem = useAppStore((s) => s.selectItem);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const setSelectedItemIds = useAppStore((s) => s.setSelectedItemIds);
  const rightLens = useAppStore((s) => s.rightLens);
  const setRightLens = useAppStore((s) => s.setRightLens);
  const dispatchOp = useAppStore((s) => s.dispatchOp);
  const sendToDragTray = useAppStore((s) => s.sendToDragTray);
  const addToast = useAppStore((s) => s.addToast);

  const pendingIndexFolder = useAppStore((s) => s.pendingIndexFolder);
  const setPendingIndexFolder = useAppStore((s) => s.setPendingIndexFolder);

  const [openFacetKey, setOpenFacetKey] = useState<string | null>(null);
  const [facetSortMode, setFacetSortMode] = useState<'alpha' | 'count'>('alpha');
  const [facetSearch, setFacetSearch] = useState('');
  const [expandedTreeNodes, setExpandedTreeNodes] = useState<Record<string, boolean>>({});
  const [exhaustedKeyPrefixes, setExhaustedKeyPrefixes] = useState<Record<string, boolean>>({});
  const [showAllFacets, setShowAllFacets] = useState(false);
  const [showIndexModal, setShowIndexModal] = useState(false);
  const [autoIndexConfig, setAutoIndexConfig] = useState<{ initialPath: string; autoStart: boolean } | null>(null);
  const [showUrlModal, setShowUrlModal] = useState(false);
  const [paletteTargetIds, setPaletteTargetIds] = useState<string[] | null>(null);
  const [bulkTagIds, setBulkTagIds] = useState<string[] | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const [loadedItems, setLoadedItems] = useState<ContentItem[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [channelTotal, setChannelTotal] = useState<number>(storeChannelStats[channelId]?.itemCount ?? 0);
  const [hasMore, setHasMore] = useState(false);
  const [matchedIds, setMatchedIds] = useState<string[]>([]);
  const [facets, setFacets] = useState<QueryFacetGroup[]>([]);
  const [keyCardStats, setKeyCardStats] = useState<KeyCardStatBucket[] | undefined>(undefined);
  const [queryLoading, setQueryLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const querySeqRef = useRef(0);

  const channel = catalog.channels[channelId];

  useEffect(() => {
    setExhaustedKeyPrefixes({});
  }, [channelId, catalogVersion]);

  useEffect(() => {
    setFacetSearch('');
  }, [openFacetKey]);

  useEffect(() => {
    if (pendingIndexFolder && pendingIndexFolder.channelId === channelId) {
      setAutoIndexConfig({ initialPath: pendingIndexFolder.folderPath, autoStart: true });
      setShowIndexModal(true);
      setPendingIndexFolder(null);
    }
  }, [pendingIndexFolder, channelId, setPendingIndexFolder]);

  useEffect(() => {
    const closeDropdown = () => setOpenFacetKey(null);
    if (openFacetKey) window.addEventListener('click', closeDropdown);
    return () => window.removeEventListener('click', closeDropdown);
  }, [openFacetKey]);

  const searchScopeChannelId = useAppStore((s) => s.searchScopeChannelId);
  const setSearchScopeChannelId = useAppStore((s) => s.setSearchScopeChannelId);
  const isCrossChannelSearch = Boolean(searchQuery.trim()) && searchScopeChannelId === null;

  const activeKeyCard: ActiveKeyCardTarget | null = useMemo(() => {
    if (!channel?.keyCardConfig?.enabled) return null;
    const keys = Array.isArray(channel.keyCardConfig.keys) ? channel.keyCardConfig.keys : [];
    const depths = channel.keyCardConfig.treeDepthByKey ?? {};
    for (const k of keys) {
      const maxDepth = Math.max(1, Math.min(5, Number(depths[k] ?? 1) || 1));
      const stepsForKey = keyCardPath.filter((p) => p.key === k);
      if (stepsForKey.length === 0) {
        return { key: k, prefix: '', depth: 1, maxDepth };
      }
      if (stepsForKey.length < maxDepth) {
        const lastPrefix = stepsForKey[stepsForKey.length - 1].value;
        const exhKey = `${k}|${lastPrefix}`;
        if (!exhaustedKeyPrefixes[exhKey]) {
          return { key: k, prefix: lastPrefix, depth: stepsForKey.length + 1, maxDepth };
        }
      }
    }
    return null;
  }, [channel, keyCardPath, exhaustedKeyPrefixes]);

  const activeKeyCardKey = activeKeyCard?.key ?? null;
  const activeKeyCardPrefix = activeKeyCard?.prefix ?? '';

  const buildQueryPayload = useCallback(
    (offset: number, firstPage: boolean) => ({
      channelId: isCrossChannelSearch ? null : channelId,
      query: searchQuery,
      tagFilters,
      tagMatchMode,
      onlyFlagged,
      onlyBroken,
      onlyNeedsThumb,
      onlyNeedsClassification,
      sortBy,
      sortDir,
      offset,
      limit: PAGE_LIMIT,
      includeFacets: firstPage,
      includeKeyCards: firstPage && Boolean(activeKeyCardKey),
      keyCardKey: activeKeyCardKey,
      keyCardPrefix: activeKeyCardPrefix || undefined,
      includeMatchedIds: firstPage,
    }),
    [
      isCrossChannelSearch,
      channelId,
      searchQuery,
      tagFilters,
      tagMatchMode,
      onlyFlagged,
      onlyBroken,
      onlyNeedsThumb,
      onlyNeedsClassification,
      sortBy,
      sortDir,
      activeKeyCardKey,
      activeKeyCardPrefix,
    ]
  );

  useEffect(() => {
    if (!channel) return;
    const seq = ++querySeqRef.current;
    setQueryLoading(true);
    const delay = searchQuery.trim() ? 140 : 0;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.queryItems(buildQueryPayload(0, true));
        if (seq !== querySeqRef.current) return;
        mergeItemsIntoCache(res.items, res.comments);
        setLoadedItems(res.items);
        setTotalMatched(res.totalMatched);
        setChannelTotal(res.channelTotal);
        setHasMore(res.hasMore);
        setMatchedIds(res.matchedIds ?? res.items.map((i) => i.id));
        if (res.facets) setFacets(res.facets);
        if (
          activeKeyCardKey &&
          activeKeyCardPrefix &&
          Array.isArray(res.keyCardStats) &&
          res.keyCardStats.length === 0
        ) {
          const exhKey = `${activeKeyCardKey}|${activeKeyCardPrefix}`;
          setExhaustedKeyPrefixes((prev) => (prev[exhKey] ? prev : { ...prev, [exhKey]: true }));
        }
        setKeyCardStats(res.keyCardStats);
      } catch (err) {
        if (seq === querySeqRef.current) {
          addToast(`Query failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
        }
      } finally {
        if (seq === querySeqRef.current) setQueryLoading(false);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [channel, catalogVersion, buildQueryPayload, searchQuery, mergeItemsIntoCache, activeKeyCardKey, activeKeyCardPrefix, addToast]);

  const loadMore = useCallback(async () => {
    if (!channel || !hasMore || loadingMore) return;
    const seq = querySeqRef.current;
    setLoadingMore(true);
    try {
      const res = await api.queryItems(buildQueryPayload(loadedItems.length, false));
      if (seq !== querySeqRef.current) return;
      mergeItemsIntoCache(res.items, res.comments);
      setLoadedItems((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const appended = res.items.filter((it) => !seen.has(it.id));
        return [...prev, ...appended];
      });
      setTotalMatched(res.totalMatched);
      setHasMore(res.hasMore);
    } catch {
      // ignore
    } finally {
      if (seq === querySeqRef.current) setLoadingMore(false);
    }
  }, [channel, hasMore, loadingMore, buildQueryPayload, loadedItems.length, mergeItemsIntoCache]);

  // Overlay latest cached item mutations (e.g. PDF thumb updates, flag/tag edits) onto queried page items
  const filteredItems = useMemo(
    () => loadedItems.map((it) => catalog.items[it.id] ?? it),
    [loadedItems, catalog.items]
  );

  if (!channel) {
    return (
      <div className="empty-state">
        <p>Channel not found.</p>
        <button className="btn" onClick={() => setRoute({ kind: 'home' })}>
          Back to Home
        </button>
      </div>
    );
  }

  const handleRemoveItems = async (ids: string[]) => {
    if (!window.confirm(`Remove ${ids.length} item(s) from "${channel.title}"? (Source files on disk are never deleted.)`)) {
      return;
    }
    try {
      await dispatchOp('ITEMS_DELETE', { itemIds: ids });
      setSelectedItemIds([]);
      addToast(`Removed ${ids.length} item(s) from channel`, 'info');
    } catch (err) {
      addToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div>
      {/* Channel Header */}
      <div className="section-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button className="icon-btn" onClick={() => setRoute({ kind: 'home' })} title="Back to Channels">
            <ArrowLeft size={18} />
          </button>
          <div>
            <h1 className="page-title">
              {isCrossChannelSearch ? `Cross-Channel Search (${totalMatched})` : channel.title}
            </h1>
            <p className="page-subtitle">
              {isCrossChannelSearch ? (
                <>
                  Showing matches across all channels for &ldquo;{searchQuery}&rdquo; ·{' '}
                  <button
                    type="button"
                    style={{ color: 'var(--accent-primary)', fontWeight: 600 }}
                    onClick={() => setSearchScopeChannelId(channelId)}
                  >
                    Scope to {channel.title}
                  </button>
                </>
              ) : (
                <>
                  {totalMatched} of {channelTotal} asset(s)
                  {channel.description ? ` · ${channel.description}` : ''}
                </>
              )}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {!status?.readOnly && (
            <>
              <button
                className="btn btn-primary"
                onClick={() => setShowIndexModal(true)}
                title="Scan a local or network folder (including all nested subfolders) into this channel without moving files"
              >
                <FolderPlus size={14} /> Index Folder
              </button>
              <button
                className="btn"
                onClick={() => setShowUrlModal(true)}
                title="Bookmark a web resource or manufacturer spec page inside this channel"
              >
                <Globe size={14} /> Add URL
              </button>
            </>
          )}

          <button
            className={`btn ${rightLens === 'channel-tools' ? 'btn-primary' : ''}`}
            onClick={() =>
              setRightLens(rightLens === 'channel-tools' ? null : 'channel-tools')
            }
            title="Open Tag IO (.tsv export/import), Tag Import, Key Cards, and filter visibility tools"
          >
            <Wrench size={14} /> Channel Tools
          </button>
        </div>
      </div>

      {/* Dynamic 16:9 Key Cards Drill-Down */}
      <KeyCardsSection
        channel={channel}
        scopedItems={filteredItems}
        keyCardStats={keyCardStats}
        activeKeyCard={activeKeyCard}
      />

      {/* Faceted Filter Bar + View Controls */}
      <div className="facets-bar">
        <SlidersHorizontal size={14} color="var(--text-muted)" />

        {(showAllFacets ? facets : facets.slice(0, 8)).map((facet) => {
          const activeVals = tagFilters[facet.key] ?? [];
          const mode = tagMatchMode[facet.key] ?? 'OR';
          const isHierarchical = facet.values.some((v) => v.value.includes(' > '));
          const showSearch = isHierarchical || facet.values.length >= 10;
          const qLow = facetSearch.trim().toLowerCase();

          const flatValues = (() => {
            const base = qLow
              ? facet.values.filter((v) => v.value.toLowerCase().includes(qLow))
              : facet.values;
            return [...base].sort((a, b) => {
              if (facetSortMode === 'count') {
                const diff = b.count - a.count;
                if (diff !== 0) return diff;
              }
              return a.value.localeCompare(b.value, undefined, { numeric: true, sensitivity: 'base' });
            });
          })();

          const treeRoots = isHierarchical
            ? filterFacetTree(buildFacetTree(facet.values, facetSortMode), qLow)
            : [];

          const activeValsLow = activeVals.map((av) => av.toLowerCase());
          const renderTreeNodes = (nodes: FacetTreeNode[]): React.ReactNode =>
            nodes.map((node) => {
              const hasChildren = node.children.length > 0;
              const nodeKey = `${facet.key}::${node.fullPath}`;
              const nodeLow = node.fullPath.toLowerCase();
              const hasActiveDescendant = activeValsLow.some((av) =>
                av.startsWith(`${nodeLow} > `)
              );
              const isExpanded =
                Boolean(expandedTreeNodes[nodeKey]) ||
                Boolean(qLow) ||
                hasActiveDescendant;
              const checked = activeVals.includes(node.fullPath);

              return (
                <React.Fragment key={node.fullPath}>
                  <div
                    className="facet-tree-row"
                    style={{ paddingLeft: node.depth * 14 }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        className="facet-tree-chevron"
                        aria-label={isExpanded ? `Collapse ${node.label}` : `Expand ${node.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedTreeNodes((prev) => ({
                            ...prev,
                            [nodeKey]: !isExpanded,
                          }));
                        }}
                      >
                        {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>
                    ) : (
                      <span className="facet-tree-spacer" />
                    )}
                    <button
                      type="button"
                      className="facet-option"
                      onClick={() => toggleTagFilter(facet.key, node.fullPath)}
                      title={node.fullPath}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          style={{
                            width: 14,
                            height: 14,
                            flexShrink: 0,
                            borderRadius: 3,
                            border: '1px solid var(--border-strong)',
                            background: checked
                              ? 'var(--accent-primary)'
                              : hasActiveDescendant
                                ? 'var(--accent-primary-soft)'
                                : 'transparent',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#fff',
                          }}
                        >
                          {checked && <Check size={10} />}
                        </span>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {node.label}
                        </span>
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11, flexShrink: 0 }}>
                        {node.totalCount}
                      </span>
                    </button>
                  </div>
                  {hasChildren && isExpanded && renderTreeNodes(node.children)}
                </React.Fragment>
              );
            });

          return (
            <div
              key={facet.key}
              className="facet-dropdown-wrap"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className={`btn btn-sm ${activeVals.length > 0 ? 'btn-primary' : ''}`}
                onClick={() =>
                  setOpenFacetKey(openFacetKey === facet.key ? null : facet.key)
                }
              >
                {facet.key}
                {activeVals.length > 0 ? ` (${activeVals.length})` : ''}
                <ChevronDown size={12} />
              </button>

              {openFacetKey === facet.key && (
                <div className="facet-menu" style={isHierarchical ? { minWidth: 270 } : undefined}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      padding: '4px 6px 6px',
                      borderBottom: '1px solid var(--border-subtle)',
                      marginBottom: 6,
                      fontSize: 11,
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => toggleKeyMatchMode(facet.key)}
                      title="Toggle OR / AND matching within this filter key"
                    >
                      Mode: {mode}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setFacetSortMode((m) => (m === 'alpha' ? 'count' : 'alpha'))
                      }
                      title="Switch between alphabetical (A-Z) and item-count sorting"
                    >
                      Sort: {facetSortMode === 'alpha' ? 'A–Z' : 'Count'}
                    </button>
                  </div>

                  {showSearch && (
                    <input
                      type="text"
                      className="facet-menu-search"
                      placeholder={`Filter ${facet.key}...`}
                      value={facetSearch}
                      onChange={(e) => setFacetSearch(e.target.value)}
                      autoFocus
                    />
                  )}

                  {isHierarchical ? (
                    treeRoots.length > 0 ? (
                      renderTreeNodes(treeRoots)
                    ) : (
                      <div style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--text-muted)' }}>
                        No matching categories
                      </div>
                    )
                  ) : flatValues.length > 0 ? (
                    flatValues.map((v) => {
                      const checked = activeVals.includes(v.value);
                      return (
                        <button
                          key={v.value}
                          type="button"
                          className="facet-option"
                          onClick={() => toggleTagFilter(facet.key, v.value)}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span
                              style={{
                                width: 14,
                                height: 14,
                                flexShrink: 0,
                                borderRadius: 3,
                                border: '1px solid var(--border-strong)',
                                background: checked ? 'var(--accent-primary)' : 'transparent',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: '#fff',
                              }}
                            >
                              {checked && <Check size={10} />}
                            </span>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {v.value}
                            </span>
                          </span>
                          <span style={{ color: 'var(--text-muted)', fontSize: 11, flexShrink: 0 }}>
                            {v.count}
                          </span>
                        </button>
                      );
                    })
                  ) : (
                    <div style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--text-muted)' }}>
                      No matching values
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {facets.length > 8 && (
          <div className="facet-dropdown-wrap" onClick={(e) => e.stopPropagation()}>
            <button
              className="btn btn-sm"
              onClick={() =>
                showAllFacets
                  ? setShowAllFacets(false)
                  : setOpenFacetKey(openFacetKey === '__more__' ? null : '__more__')
              }
              title="Show additional tag filter keys (customize order & visibility in Channel Tools -> Filters)"
            >
              {showAllFacets ? 'Fewer Keys' : `+${facets.length - 8} More`}
              {!showAllFacets && <ChevronDown size={12} />}
            </button>
            {!showAllFacets && openFacetKey === '__more__' && (
              <div className="facet-menu" style={{ minWidth: 220 }}>
                <div
                  style={{
                    padding: '4px 6px 6px',
                    fontSize: 10.5,
                    color: 'var(--text-muted)',
                    borderBottom: '1px solid var(--border-subtle)',
                    marginBottom: 4,
                  }}
                >
                  Customize order &amp; visibility in Channel Tools → Filters
                </div>
                {facets.slice(8).map((f) => {
                  const activeCount = (tagFilters[f.key] ?? []).length;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      className="facet-option"
                      onClick={() => {
                        setShowAllFacets(true);
                        setOpenFacetKey(f.key);
                      }}
                    >
                      <span>
                        {f.key}
                        {activeCount > 0 ? ` (${activeCount})` : ''}
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                        {f.values.length}
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="facet-option"
                  style={{
                    marginTop: 4,
                    borderTop: '1px solid var(--border-subtle)',
                    paddingTop: 6,
                    color: 'var(--accent-primary)',
                    fontWeight: 600,
                  }}
                  onClick={() => {
                    setShowAllFacets(true);
                    setOpenFacetKey(null);
                  }}
                >
                  Show all {facets.length} filter keys
                </button>
              </div>
            )}
          </div>
        )}

        <button
          className={`btn btn-sm ${onlyFlagged ? 'btn-primary' : ''}`}
          onClick={() => setQuickFilter('flagged', !onlyFlagged)}
          title="Show only flagged items"
        >
          <Flag size={12} /> Flagged
        </button>

        <button
          className={`btn btn-sm ${onlyBroken ? 'btn-primary' : ''}`}
          onClick={() => setQuickFilter('broken', !onlyBroken)}
          title="Show broken path items"
        >
          <AlertTriangle size={12} /> Broken
        </button>

        <button
          className={`btn btn-sm ${onlyNeedsThumb ? 'btn-primary' : ''}`}
          onClick={() => setQuickFilter('needsThumb', !onlyNeedsThumb)}
          title="Show items missing a preview thumbnail"
        >
          Missing Preview
        </button>

        <button
          className={`btn btn-sm ${onlyNeedsClassification ? 'btn-primary' : ''}`}
          onClick={() => setQuickFilter('needsClassification', !onlyNeedsClassification)}
          title="Show details, CAD files, or families where no Material / Finish or Manufacturer could be auto-detected"
        >
          Needs Classification
        </button>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)' }}>
            Size
            <input
              type="range"
              min={1}
              max={5}
              value={gridZoom}
              onChange={(e) => setGridZoom(Number(e.target.value))}
              style={{ width: 76 }}
              aria-label="Grid zoom level"
            />
          </label>

          <select
            className="select"
            style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
            value={sortBy}
            onChange={(e) => setSort(e.target.value as SortField, 'asc')}
            aria-label="Sort items"
          >
            <option value="name">Sort: Name</option>
            <option value="modified">Sort: Date Modified</option>
            <option value="ext">Sort: File Type</option>
            <option value="version">Sort: Software Version</option>
            <option value="flagged">Sort: Flagged</option>
          </select>

          <button
            className="btn btn-sm"
            onClick={() => setSort(sortBy, sortDir === 'asc' ? 'desc' : 'asc')}
            title="Toggle sort direction"
          >
            {sortDir === 'asc' ? '↑ Asc' : '↓ Desc'}
          </button>
        </div>
      </div>

      {/* Multi-select Bulk Actions Bar */}
      {selectedItemIds.length > 0 && (
        <div
          className="facets-bar"
          style={{
            borderColor: 'var(--accent-primary)',
            background: 'var(--accent-primary-soft)',
          }}
        >
          <strong>{selectedItemIds.length} selected</strong>
          <button
            className="btn btn-sm"
            onClick={() => setSelectedItemIds(matchedIds.length > 0 ? matchedIds : filteredItems.map((i) => i.id))}
          >
            Select All ({totalMatched})
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setPaletteTargetIds(selectedItemIds)}
          >
            <BookmarkPlus size={13} /> Add to Palette
          </button>
          <button
            className="btn btn-sm"
            onClick={() => void sendToDragTray(selectedItemIds, true)}
          >
            <GripVertical size={13} /> Drag Tray
          </button>
          {selectedItemIds.some(
            (id) => catalog.items[id]?.fileExtension.toLowerCase() === 'pat'
          ) && (
            <>
              <button
                className="btn btn-sm"
                title="Compile selected .pat files into a combined Revit .pat bundle"
                onClick={async () => {
                  const patIds = selectedItemIds.filter(
                    (id) => catalog.items[id]?.fileExtension.toLowerCase() === 'pat'
                  );
                  try {
                    const res = await api.exportPatBundle({
                      itemIds: patIds,
                      target: 'revit-drafting',
                      units: 'INCH',
                      scaleFactor: 1,
                      bundleName: channel.title,
                    });
                    const blob = new Blob([res.content], { type: res.mimeType });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = res.filename;
                    a.click();
                    URL.revokeObjectURL(url);
                    addToast(`Exported ${res.count} pattern(s) to ${res.filename}`, 'success');
                  } catch (err) {
                    addToast(err instanceof Error ? err.message : String(err), 'error');
                  }
                }}
              >
                <Download size={13} /> Export .pat
              </button>
              <button
                className="btn btn-sm"
                title="Compile selected .pat files into a native Bluebeam Revu .bhx hatch set"
                onClick={async () => {
                  const patIds = selectedItemIds.filter(
                    (id) => catalog.items[id]?.fileExtension.toLowerCase() === 'pat'
                  );
                  try {
                    const res = await api.exportPatBundle({
                      itemIds: patIds,
                      target: 'bluebeam-bhx',
                      units: 'INCH',
                      scaleFactor: 1,
                      bundleName: channel.title,
                    });
                    const blob = new Blob([res.content], { type: res.mimeType });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = res.filename;
                    a.click();
                    URL.revokeObjectURL(url);
                    addToast(`Exported ${res.count} hatch(es) to ${res.filename}`, 'success');
                  } catch (err) {
                    addToast(err instanceof Error ? err.message : String(err), 'error');
                  }
                }}
              >
                <Download size={13} /> Export .bhx
              </button>
            </>
          )}
          {!status?.readOnly && (
            <>
              <button
                className="btn btn-sm"
                onClick={() => setBulkTagIds(selectedItemIds)}
              >
                <Tags size={13} /> Bulk Tag
              </button>
              <button
                className="btn btn-sm btn-danger"
                onClick={() => void handleRemoveItems(selectedItemIds)}
              >
                <Trash2 size={13} /> Remove
              </button>
            </>
          )}
          <button
            className="btn btn-sm btn-ghost"
            style={{ marginLeft: 'auto' }}
            onClick={() => setSelectedItemIds([])}
          >
            Clear Selection
          </button>
        </div>
      )}

      {/* Main Virtualized Grid or List */}
      {queryLoading && filteredItems.length === 0 ? (
        <div className="empty-state">Loading assets...</div>
      ) : filteredItems.length === 0 ? (
        <div className="empty-state">
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>
            {channelTotal === 0 ? 'Channel is Empty' : 'No Matching Assets'}
          </div>
          <p style={{ margin: '0 0 14px' }}>
            {channelTotal === 0
              ? 'Click "Index Folder" to scan a local or network library folder in place.'
              : 'Try clearing some active tag filters or changing your search query.'}
          </p>
          {channelTotal === 0 && !status?.readOnly && (
            <button className="btn btn-primary" onClick={() => setShowIndexModal(true)}>
              <FolderPlus size={14} /> Index Folder Now
            </button>
          )}
        </div>
      ) : (
        <VirtualizedContentGrid
          items={filteredItems}
          gridZoom={gridZoom}
          selectedItemIds={selectedItemIds}
          getChannelTitle={
            isCrossChannelSearch ? (item) => catalog.channels[item.channelId]?.title : undefined
          }
          onSelect={(item, e) =>
            selectItem(item.id, e.ctrlKey || e.metaKey, e.shiftKey ? filteredItems : undefined)
          }
          onDoubleClick={(item) => {
            selectItem(item.id);
            if (item.itemType === 'url' && !item.thumbnailId) {
              window.open(item.filePath, '_blank', 'noopener');
            } else {
              openLightbox(item.id);
            }
          }}
          onContextMenu={(item, e) => {
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, item });
          }}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onLoadMore={() => void loadMore()}
        />
      )}

      <ContextMenu
        menu={contextMenu}
        selectedIds={selectedItemIds}
        onClose={() => setContextMenu(null)}
        onAddToPalette={(ids) => setPaletteTargetIds(ids)}
        onRemoveItems={(ids) => void handleRemoveItems(ids)}
      />

      {showIndexModal && (
        <IndexFolderModal
          channelId={channelId}
          initialPath={autoIndexConfig?.initialPath}
          autoStart={autoIndexConfig?.autoStart}
          onClose={() => {
            setShowIndexModal(false);
            setAutoIndexConfig(null);
          }}
        />
      )}
      {showUrlModal && (
        <AddUrlModal channelId={channelId} onClose={() => setShowUrlModal(false)} />
      )}
      {paletteTargetIds && (
        <AddToPaletteModal itemIds={paletteTargetIds} onClose={() => setPaletteTargetIds(null)} />
      )}
      {bulkTagIds && (
        <BulkTagModal itemIds={bulkTagIds} onClose={() => setBulkTagIds(null)} />
      )}
    </div>
  );
};
