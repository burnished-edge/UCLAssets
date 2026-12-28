import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { api, withTokenQuery } from '../api/client';
import type {
  AppConfig,
  CatalogManifestPayload,
  CatalogOpType,
  CatalogState,
  CatalogStatus,
  Channel,
  ChannelStats,
  CommentItem,
  ContentItem,
  HostCapabilities,
  Palette,
} from '../types/catalog';
import { enqueuePdfThumbnails } from '../utils/pdfThumbRenderer';
import { CatalogSearchEngine, type SortDirection, type SortField } from '../utils/searchEngine';

export type MainViewRoute =
  | { kind: 'home' }
  | { kind: 'channel'; channelId: string }
  | { kind: 'palette'; paletteId: string; scope: 'shared' | 'personal' }
  | { kind: 'stream' }
  | { kind: 'broken-paths' }
  | { kind: 'settings' };

export type RightLensTab = 'inspector' | 'related' | 'channel-tools' | 'palette-exporter' | null;

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'info' | 'success' | 'error';
}

const EMPTY_CATALOG: CatalogState = {
  schemaVersion: 2,
  catalogId: 'default',
  catalogName: 'UCLAssets Shared Catalog',
  channels: {},
  channelGroups: {},
  items: {},
  comments: {},
  palettes: {},
  relatedCategories: [],
  relatedLinks: {},
  streamRules: {},
};

const searchEngine = new CatalogSearchEngine();

interface AppStoreState {
  loading: boolean;
  capabilities: HostCapabilities | null;
  config: AppConfig | null;
  status: CatalogStatus | null;
  catalog: CatalogState;
  channelStats: Record<string, ChannelStats>;
  totalItemCount: number;
  brokenItemCount: number;
  catalogVersion: number;
  personalPalettes: Palette[];
  theme: 'dark' | 'light';
  showTooltips: boolean;
  navCollapsed: boolean;

  route: MainViewRoute;
  activeGroupId: string | null;
  searchQuery: string;
  searchScopeChannelId: string | null;

  keyCardPath: Array<{ key: string; value: string }>;
  tagFilters: Record<string, string[]>;
  tagMatchMode: Record<string, 'OR' | 'AND'>;
  onlyFlagged: boolean;
  onlyBroken: boolean;
  onlyNeedsThumb: boolean;
  onlyNeedsClassification: boolean;
  sortBy: SortField;
  sortDir: SortDirection;
  gridZoom: number;

  selectedItemIds: string[];
  focusedItemId: string | null;
  lightboxItemId: string | null;
  rightLens: RightLensTab;
  showSetupModal: boolean;
  dragTrayCount: number;
  toasts: ToastMessage[];
  pendingIndexFolder: { channelId: string; folderPath: string } | null;
  appStopped: boolean;

  init: () => Promise<void>;
  refreshCatalog: () => Promise<void>;
  mergeItemsIntoCache: (items: ContentItem[], comments?: Record<string, CommentItem[]>) => void;
  ensureItemsLoaded: (itemIds: string[]) => Promise<void>;
  cacheItemExtractedText: (
    itemId: string,
    extractedText: string,
    source?: string,
    signature?: string
  ) => void;
  setTheme: (theme: 'dark' | 'light') => Promise<void>;
  setShowTooltips: (show: boolean) => Promise<void>;
  toggleNavCollapsed: () => void;
  setRoute: (route: MainViewRoute) => void;
  setActiveGroupId: (groupId: string | null) => void;
  setSearchQuery: (q: string) => void;
  setSearchScopeChannelId: (channelId: string | null) => void;
  pushKeyCardFilter: (key: string, value: string) => void;
  popKeyCardTo: (index: number) => void;
  toggleTagFilter: (key: string, value: string) => void;
  toggleKeyMatchMode: (key: string) => void;
  clearFilters: () => void;
  setQuickFilter: (flag: 'flagged' | 'broken' | 'needsThumb' | 'needsClassification', val: boolean) => void;
  setSort: (sortBy: SortField, sortDir?: SortDirection) => void;
  setGridZoom: (zoom: number) => void;
  selectItem: (itemId: string, multi?: boolean, rangeItems?: ContentItem[]) => void;
  setSelectedItemIds: (ids: string[]) => void;
  clearSelection: () => void;
  openLightbox: (itemId: string | null) => void;
  setRightLens: (lens: RightLensTab) => void;
  setShowSetupModal: (show: boolean) => void;
  setPendingIndexFolder: (pending: { channelId: string; folderPath: string } | null) => void;
  quitApp: () => Promise<void>;

  dispatchOp: (type: CatalogOpType, payload: Record<string, unknown>) => Promise<void>;
  connectCatalog: (path: string, createIfMissing?: boolean, catalogName?: string) => Promise<void>;
  savePersonalPalettes: (palettes: Palette[]) => Promise<void>;
  addItemsToPalette: (paletteId: string, scope: 'shared' | 'personal', itemIds: string[]) => Promise<void>;
  sendToDragTray: (itemIds: string[], openTray?: boolean) => Promise<void>;
  addToast: (text: string, tone?: 'info' | 'success' | 'error') => void;
  dismissToast: (id: string) => void;
  getSearchEngine: () => CatalogSearchEngine;
}

let syncStarted = false;

function normalizeChannelsMap(rawChannels?: Record<string, Channel>): Record<string, Channel> {
  const channels: Record<string, Channel> = {};
  for (const [id, ch] of Object.entries(rawChannels ?? {})) {
    if (!ch) continue;
    const rawKcc = ch.keyCardConfig as Partial<Channel['keyCardConfig']> | undefined;
    channels[id] = {
      ...ch,
      autoTagProfile: ch.autoTagProfile || 'general',
      groupIds: Array.isArray(ch.groupIds) ? ch.groupIds : [],
      tagOrder: Array.isArray(ch.tagOrder) ? ch.tagOrder : [],
      hiddenTagKeys: Array.isArray(ch.hiddenTagKeys) ? ch.hiddenTagKeys : [],
      keyCardConfig: {
        enabled: Boolean(rawKcc?.enabled),
        layout: rawKcc?.layout === 'banner' ? 'banner' : 'grid',
        keys: Array.isArray(rawKcc?.keys) ? rawKcc.keys : [],
        treeDepthByKey:
          rawKcc?.treeDepthByKey && typeof rawKcc.treeDepthByKey === 'object'
            ? rawKcc.treeDepthByKey
            : {},
        valueOverrides:
          rawKcc?.valueOverrides && typeof rawKcc.valueOverrides === 'object'
            ? rawKcc.valueOverrides
            : {},
      },
    };
  }
  return channels;
}

function normalizeItem(item: ContentItem): ContentItem {
  return {
    ...item,
    tags: item.tags && typeof item.tags === 'object' ? item.tags : {},
    autoAppliedTags:
      item.autoAppliedTags && typeof item.autoAppliedTags === 'object'
        ? item.autoAppliedTags
        : undefined,
    suppressedAutoTags:
      item.suppressedAutoTags && typeof item.suppressedAutoTags === 'object'
        ? item.suppressedAutoTags
        : undefined,
    metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
  };
}

function normalizeCatalogState(raw: CatalogState): CatalogState {
  const channels = normalizeChannelsMap(raw?.channels);
  const items: Record<string, ContentItem> = {};
  for (const [id, item] of Object.entries(raw?.items ?? {})) {
    if (!item) continue;
    items[id] = normalizeItem(item);
  }
  return {
    ...raw,
    channels,
    channelGroups: raw?.channelGroups ?? {},
    items,
    comments: raw?.comments ?? {},
    palettes: raw?.palettes ?? {},
    relatedCategories: Array.isArray(raw?.relatedCategories) ? raw.relatedCategories : [],
    relatedLinks: raw?.relatedLinks ?? {},
    streamRules: raw?.streamRules ?? {},
  };
}

function computeStatsFromItems(
  channels: Record<string, Channel>,
  items: Record<string, ContentItem>
): { channelStats: Record<string, ChannelStats>; totalItemCount: number; brokenItemCount: number } {
  const stats: Record<string, ChannelStats> = {};
  const tagKeySets: Record<string, Set<string>> = {};
  for (const [cid, ch] of Object.entries(channels)) {
    stats[cid] = {
      itemCount: 0,
      tagKeys: [],
      brokenCount: 0,
      flaggedCount: 0,
      lastModifiedAt: ch.updatedAt || ch.createdAt || undefined,
    };
    tagKeySets[cid] = new Set();
  }
  let totalItemCount = 0;
  let brokenItemCount = 0;
  for (const it of Object.values(items)) {
    totalItemCount += 1;
    if (it.status === 'broken_path') brokenItemCount += 1;
    if (!stats[it.channelId]) {
      stats[it.channelId] = { itemCount: 0, tagKeys: [], brokenCount: 0, flaggedCount: 0 };
      tagKeySets[it.channelId] = new Set();
    }
    stats[it.channelId].itemCount += 1;
    if (it.status === 'broken_path') stats[it.channelId].brokenCount += 1;
    if (it.isFlagged) stats[it.channelId].flaggedCount += 1;
    if (
      it.updatedAt &&
      (!stats[it.channelId].lastModifiedAt || it.updatedAt > stats[it.channelId].lastModifiedAt!)
    ) {
      stats[it.channelId].lastModifiedAt = it.updatedAt;
    }
    for (const k of Object.keys(it.tags ?? {})) tagKeySets[it.channelId].add(k);
  }
  for (const cid of Object.keys(stats)) {
    stats[cid].tagKeys = Array.from(tagKeySets[cid] ?? []);
  }
  return { channelStats: stats, totalItemCount, brokenItemCount };
}

export const useAppStore = create<AppStoreState>((set, get) => {
  const schedulePdfThumbs = (items: ContentItem[], readOnly: boolean) => {
    if (items.length === 0) return;
    enqueuePdfThumbnails(items, readOnly, (itemId, thumbId) => {
      set((prev) => {
        const existing = prev.catalog.items[itemId];
        if (!existing) return prev;
        const nextItems = {
          ...prev.catalog.items,
          [itemId]: {
            ...existing,
            thumbnailId: thumbId,
            thumbnailSource: existing.fileExtension === 'pdf' ? ('pdf' as const) : ('sidecar' as const),
            thumbnailNeedsReview: false,
          },
        };
        const nextCatalog = { ...prev.catalog, items: nextItems };
        return { catalog: nextCatalog };
      });
    });
  };

  const applyManifestSnapshot = (
    manifest: CatalogManifestPayload,
    status: CatalogStatus,
    personalPalettes?: Palette[],
    clearItemCache = false
  ) => {
    const channels = normalizeChannelsMap(manifest?.channels);
    set((prev) => {
      const nextItems: Record<string, ContentItem> = {};
      if (!clearItemCache && prev.catalog.catalogId === manifest.catalogId) {
        for (const [id, it] of Object.entries(prev.catalog.items)) {
          if (channels[it.channelId]) nextItems[id] = it;
        }
      }
      const nextComments =
        !clearItemCache && prev.catalog.catalogId === manifest.catalogId ? prev.catalog.comments : {};

      const nextCatalog: CatalogState = {
        schemaVersion: manifest.schemaVersion ?? 2,
        catalogId: manifest.catalogId ?? 'default',
        catalogName: manifest.catalogName ?? status.catalogName ?? 'UCLAssets Shared Catalog',
        channels,
        channelGroups: manifest.channelGroups ?? {},
        items: nextItems,
        comments: nextComments,
        palettes: manifest.palettes ?? {},
        relatedCategories: Array.isArray(manifest.relatedCategories) ? manifest.relatedCategories : [],
        relatedLinks: manifest.relatedLinks ?? {},
        streamRules: manifest.streamRules ?? {},
      };

      const rawStats = manifest.channelStats ?? {};
      const normalizedStats: Record<string, ChannelStats> = {};
      for (const [cid, ch] of Object.entries(channels)) {
        const st = rawStats[cid];
        const lm = st?.lastModifiedAt || ch.updatedAt || ch.createdAt || undefined;
        normalizedStats[cid] = {
          itemCount: Number(st?.itemCount ?? 0),
          tagKeys: Array.isArray(st?.tagKeys) ? st.tagKeys : [],
          brokenCount: Number(st?.brokenCount ?? 0),
          flaggedCount: Number(st?.flaggedCount ?? 0),
          ...(lm ? { lastModifiedAt: lm } : {}),
        };
      }

      return {
        catalog: nextCatalog,
        status,
        channelStats: normalizedStats,
        totalItemCount: Number(manifest.totalItemCount ?? 0),
        brokenItemCount: Number(manifest.brokenItemCount ?? 0),
        catalogVersion: prev.catalogVersion + 1,
        personalPalettes: personalPalettes ?? prev.personalPalettes,
      };
    });
  };

  const applyCatalogSnapshot = (
    rawCatalog: CatalogState,
    status: CatalogStatus,
    personalPalettes?: Palette[]
  ) => {
    const catalog = normalizeCatalogState(rawCatalog);
    const derived = computeStatsFromItems(catalog.channels, catalog.items);
    set((prev) => ({
      catalog,
      status,
      channelStats: derived.channelStats,
      totalItemCount: derived.totalItemCount,
      brokenItemCount: derived.brokenItemCount,
      catalogVersion: prev.catalogVersion + 1,
      personalPalettes: personalPalettes ?? prev.personalPalettes,
    }));
    schedulePdfThumbs(Object.values(catalog.items), status.readOnly);
  };

  const startLiveSync = (caps: HostCapabilities) => {
    if (syncStarted) return;
    syncStarted = true;

    if (caps.supportsSse) {
      try {
        const es = new EventSource(withTokenQuery('/api/events'));
        es.addEventListener('catalog_updated', () => {
          if (!get().appStopped) void get().refreshCatalog();
        });
      } catch {
        // fallback below
      }
    }

    // Periodic sync poll (primary mechanism on PowerShell host; backup on Node host)
    setInterval(async () => {
      if (get().appStopped) return;
      const currentStatus = get().status;
      if (!currentStatus?.connected) return;
      try {
        const res = await api.syncStatus(currentStatus.revision);
        if (typeof res.dragTrayCount === 'number' && res.dragTrayCount !== get().dragTrayCount) {
          set({ dragTrayCount: res.dragTrayCount });
        }
        if (res.changed) {
          await get().refreshCatalog();
        }
      } catch {
        // ignore transient poll error
      }
    }, 2800);

    // Lightweight heartbeat so the Windows host knows this window is still open
    setInterval(() => {
      if (get().appStopped) return;
      void api.heartbeat().catch(() => {
        // ignore transient error
      });
    }, 4000);
  };

  return {
    loading: true,
    capabilities: null,
    config: null,
    status: null,
    catalog: EMPTY_CATALOG,
    channelStats: {},
    totalItemCount: 0,
    brokenItemCount: 0,
    catalogVersion: 0,
    personalPalettes: [],
    theme: 'dark',
    showTooltips: true,
    navCollapsed: false,

    route: { kind: 'home' },
    activeGroupId: null,
    searchQuery: '',
    searchScopeChannelId: null,

    keyCardPath: [],
    tagFilters: {},
    tagMatchMode: {},
    onlyFlagged: false,
    onlyBroken: false,
    onlyNeedsThumb: false,
    onlyNeedsClassification: false,
    sortBy: 'name',
    sortDir: 'asc',
    gridZoom: 3,

    selectedItemIds: [],
    focusedItemId: null,
    lightboxItemId: null,
    rightLens: null,
    showSetupModal: false,
    dragTrayCount: 0,
    toasts: [],
    pendingIndexFolder: null,
    appStopped: false,

    getSearchEngine: () => searchEngine,

    addToast: (text, tone = 'info') => {
      const id = uuidv4();
      set((s) => ({ toasts: [...s.toasts, { id, text, tone }] }));
      setTimeout(() => {
        get().dismissToast(id);
      }, 4200);
    },

    dismissToast: (id) => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    init: async () => {
      try {
        const [caps, cfgRes] = await Promise.all([api.health(), api.getConfig()]);
        const theme = cfgRes.config.theme === 'light' ? 'light' : 'dark';
        const showTooltips = cfgRes.config.showTooltips !== false;
        document.documentElement.setAttribute('data-theme', theme);
        set({
          capabilities: caps,
          config: cfgRes.config,
          status: cfgRes.status,
          theme,
          showTooltips,
        });

        startLiveSync(caps);

        if (cfgRes.status.connected || cfgRes.status.connecting) {
          const mRes = await api.getManifest();
          applyManifestSnapshot(mRes.manifest, mRes.status, mRes.personalPalettes, true);
          if (!mRes.status.connected) {
            set({ showSetupModal: true });
          }
        } else {
          set({ showSetupModal: true });
        }

        // Load taxonomy synonyms lazily in background so startup never blocks on it
        void api
          .getTaxonomy()
          .then((taxRes) => {
            if (taxRes?.taxonomy?.querySynonyms) {
              searchEngine.setQuerySynonyms(taxRes.taxonomy.querySynonyms);
            }
          })
          .catch(() => {
            // non-fatal
          });
      } catch (err) {
        get().addToast(
          `Startup failed: ${err instanceof Error ? err.message : String(err)}`,
          'error'
        );
      } finally {
        set({ loading: false });
      }
    },

    refreshCatalog: async () => {
      try {
        const res = await api.getManifest();
        applyManifestSnapshot(res.manifest, res.status, res.personalPalettes, false);
      } catch {
        // ignore
      }
    },

    mergeItemsIntoCache: (items, comments) => {
      if ((!items || items.length === 0) && (!comments || Object.keys(comments).length === 0)) {
        return;
      }
      const normItems = (items ?? []).map(normalizeItem);
      const readOnly = Boolean(get().status?.readOnly);
      set((prev) => {
        const nextItems = { ...prev.catalog.items };
        for (const it of normItems) {
          const existing = nextItems[it.id];
          // Preserve lazily-fetched extractedText if signature matches
          if (
            existing?.metadata?.extractedText &&
            !it.metadata.extractedText &&
            existing.metadata.extractedTextSignature === it.metadata.extractedTextSignature
          ) {
            it.metadata = {
              ...it.metadata,
              extractedText: existing.metadata.extractedText,
              hasExtractedText: true,
            };
          }
          nextItems[it.id] = it;
        }
        const nextComments =
          comments && Object.keys(comments).length > 0
            ? { ...prev.catalog.comments, ...comments }
            : prev.catalog.comments;
        return {
          catalog: {
            ...prev.catalog,
            items: nextItems,
            comments: nextComments,
          },
        };
      });
      schedulePdfThumbs(normItems, readOnly);
    },

    ensureItemsLoaded: async (itemIds) => {
      if (!itemIds || itemIds.length === 0) return;
      const curItems = get().catalog.items;
      const missing = Array.from(new Set(itemIds)).filter((id) => id && !curItems[id]);
      if (missing.length === 0) return;
      try {
        const res = await api.queryItems({ itemIds: missing });
        get().mergeItemsIntoCache(res.items, res.comments);
      } catch {
        // ignore transient error
      }
    },

    cacheItemExtractedText: (itemId, extractedText, source, signature) => {
      set((prev) => {
        const existing = prev.catalog.items[itemId];
        if (!existing) return prev;
        return {
          catalog: {
            ...prev.catalog,
            items: {
              ...prev.catalog.items,
              [itemId]: {
                ...existing,
                metadata: {
                  ...existing.metadata,
                  extractedText,
                  hasExtractedText: Boolean(extractedText),
                  extractedTextSource: (source || existing.metadata.extractedTextSource) as ContentItem['metadata']['extractedTextSource'],
                  extractedTextSignature: signature || existing.metadata.extractedTextSignature,
                },
              },
            },
          },
        };
      });
    },

    setTheme: async (theme) => {
      document.documentElement.setAttribute('data-theme', theme);
      set({ theme });
      try {
        const res = await api.setTheme(theme);
        set({ config: res.config });
      } catch {
        // ignore
      }
    },

    setShowTooltips: async (show) => {
      set({ showTooltips: show });
      try {
        const res = await api.setPreferences({ showTooltips: show });
        set({ config: res.config });
      } catch {
        // ignore
      }
    },

    toggleNavCollapsed: () => set((s) => ({ navCollapsed: !s.navCollapsed })),

    setRoute: (route) => {
      set((prev) => ({
        route,
        keyCardPath: [],
        tagFilters: {},
        onlyFlagged: false,
        onlyBroken: false,
        onlyNeedsThumb: false,
        onlyNeedsClassification: false,
        selectedItemIds: [],
        focusedItemId: null,
        searchScopeChannelId: route.kind === 'channel' ? route.channelId : null,
        rightLens:
          route.kind === 'palette'
            ? prev.rightLens === 'palette-exporter'
              ? 'palette-exporter'
              : null
            : prev.rightLens === 'palette-exporter'
              ? null
              : prev.rightLens,
      }));
    },

    setActiveGroupId: (groupId) => set({ activeGroupId: groupId }),
    setSearchQuery: (q) => set({ searchQuery: q }),
    setSearchScopeChannelId: (channelId) => set({ searchScopeChannelId: channelId }),

    pushKeyCardFilter: (key, value) => {
      set((s) => {
        const nextFilters = { ...s.tagFilters, [key]: [value] };
        const valueLow = value.toLowerCase();
        // If drilling deeper on the same hierarchical key (value extends the last step for that key), append!
        const existingForKey = s.keyCardPath.filter((k) => k.key === key);
        const lastForKey = existingForKey[existingForKey.length - 1];
        const isDeeperSameKey =
          Boolean(lastForKey) &&
          valueLow.startsWith(`${lastForKey.value.toLowerCase()} > `);
        let nextPath: Array<{ key: string; value: string }>;
        if (isDeeperSameKey) {
          nextPath = [...s.keyCardPath, { key, value }];
        } else {
          nextPath = [...s.keyCardPath.filter((k) => k.key !== key), { key, value }];
        }
        return { tagFilters: nextFilters, keyCardPath: nextPath };
      });
    },

    popKeyCardTo: (index) => {
      set((s) => {
        if (index < 0) {
          const nextFilters = { ...s.tagFilters };
          for (const step of s.keyCardPath) delete nextFilters[step.key];
          return { keyCardPath: [], tagFilters: nextFilters };
        }
        const keep = s.keyCardPath.slice(0, index + 1);
        const dropped = s.keyCardPath.slice(index + 1);
        const nextFilters = { ...s.tagFilters };
        const affectedKeys = new Set(dropped.map((d) => d.key));
        for (const k of affectedKeys) {
          const remainingForKey = keep.filter((st) => st.key === k);
          if (remainingForKey.length > 0) {
            nextFilters[k] = [remainingForKey[remainingForKey.length - 1].value];
          } else {
            delete nextFilters[k];
          }
        }
        return { keyCardPath: keep, tagFilters: nextFilters };
      });
    },

    toggleTagFilter: (key, value) => {
      set((s) => {
        const current = s.tagFilters[key] ?? [];
        const exists = current.includes(value);
        const nextVals = exists ? current.filter((v) => v !== value) : [...current, value];
        const nextFilters = { ...s.tagFilters };
        if (nextVals.length === 0) delete nextFilters[key];
        else nextFilters[key] = nextVals;
        return { tagFilters: nextFilters };
      });
    },

    toggleKeyMatchMode: (key) => {
      set((s) => ({
        tagMatchMode: {
          ...s.tagMatchMode,
          [key]: s.tagMatchMode[key] === 'AND' ? 'OR' : 'AND',
        },
      }));
    },

    clearFilters: () =>
      set({
        tagFilters: {},
        keyCardPath: [],
        onlyFlagged: false,
        onlyBroken: false,
        onlyNeedsThumb: false,
        onlyNeedsClassification: false,
        searchQuery: '',
      }),

    setQuickFilter: (flag, val) => {
      if (flag === 'flagged') set({ onlyFlagged: val });
      else if (flag === 'broken') set({ onlyBroken: val });
      else if (flag === 'needsClassification') set({ onlyNeedsClassification: val });
      else set({ onlyNeedsThumb: val });
    },

    setSort: (sortBy, sortDir) => {
      set((s) => ({
        sortBy,
        sortDir: sortDir ?? (s.sortBy === sortBy && s.sortDir === 'asc' ? 'desc' : 'asc'),
      }));
    },

    setGridZoom: (zoom) => set({ gridZoom: Math.min(5, Math.max(1, zoom)) }),

    selectItem: (itemId, multi = false, rangeItems) => {
      set((s) => {
        if (rangeItems && rangeItems.length > 0 && s.focusedItemId) {
          const anchorIdx = rangeItems.findIndex((it) => it.id === s.focusedItemId);
          const targetIdx = rangeItems.findIndex((it) => it.id === itemId);
          if (anchorIdx !== -1 && targetIdx !== -1) {
            const lo = Math.min(anchorIdx, targetIdx);
            const hi = Math.max(anchorIdx, targetIdx);
            const rangeIds = rangeItems.slice(lo, hi + 1).map((it) => it.id);
            return {
              selectedItemIds: rangeIds,
              focusedItemId: itemId,
              rightLens: s.rightLens ?? 'inspector',
            };
          }
        }
        if (multi) {
          const exists = s.selectedItemIds.includes(itemId);
          const next = exists
            ? s.selectedItemIds.filter((id) => id !== itemId)
            : [...s.selectedItemIds, itemId];
          return {
            selectedItemIds: next,
            focusedItemId: next.length > 0 ? itemId : null,
            rightLens: s.rightLens ?? (next.length > 0 ? 'inspector' : null),
          };
        }
        return {
          selectedItemIds: [itemId],
          focusedItemId: itemId,
          rightLens:
            s.rightLens === 'related' || s.rightLens === 'channel-tools'
              ? s.rightLens
              : 'inspector',
        };
      });
    },

    setSelectedItemIds: (ids) =>
      set({ selectedItemIds: ids, focusedItemId: ids[0] ?? null }),

    clearSelection: () => set({ selectedItemIds: [], focusedItemId: null }),

    openLightbox: (itemId) => set({ lightboxItemId: itemId }),

    setRightLens: (lens) => set({ rightLens: lens }),

    setShowSetupModal: (show) => set({ showSetupModal: show }),

    setPendingIndexFolder: (pending) => set({ pendingIndexFolder: pending }),

    quitApp: async () => {
      try {
        await api.quitApp();
      } catch {
        // server may close socket while responding
      }
      set({ appStopped: true });
      try {
        window.close();
      } catch {
        // browser tab fallback handled by appStopped banner
      }
    },

    dispatchOp: async (type, payload) => {
      const res = await api.postOp(type, payload, false);
      if (res.manifest) {
        applyManifestSnapshot(res.manifest, res.status, undefined, false);
      } else if (res.catalog) {
        applyCatalogSnapshot(res.catalog, res.status);
      }

      // Immediately update locally cached items/comments so Inspector & open cards reflect mutations with zero lag
      if (type === 'ITEM_PATCH') {
        const itemId = String(payload.itemId ?? '');
        const patch = (payload.patch ?? {}) as Partial<ContentItem>;
        if (itemId) {
          set((prev) => {
            const ex = prev.catalog.items[itemId];
            if (!ex) return prev;
            const mergedMeta = patch.metadata ? { ...ex.metadata, ...patch.metadata } : ex.metadata;
            return {
              catalog: {
                ...prev.catalog,
                items: {
                  ...prev.catalog.items,
                  [itemId]: normalizeItem({
                    ...ex,
                    ...patch,
                    metadata: mergedMeta,
                    updatedAt: new Date().toISOString(),
                  }),
                },
              },
            };
          });
        }
      } else if (type === 'ITEMS_DELETE') {
        const ids = Array.isArray(payload.itemIds) ? (payload.itemIds as string[]) : [];
        if (ids.length > 0) {
          set((prev) => {
            const nextItems = { ...prev.catalog.items };
            const nextComments = { ...prev.catalog.comments };
            for (const id of ids) {
              delete nextItems[id];
              delete nextComments[id];
            }
            return { catalog: { ...prev.catalog, items: nextItems, comments: nextComments } };
          });
        }
      } else if (type === 'TAGS_BULK_APPLY') {
        const updates = Array.isArray(payload.updates)
          ? (payload.updates as Array<{ itemId: string; tags: Record<string, string[]> }>)
          : [];
        if (updates.length > 0) {
          set((prev) => {
            const nextItems = { ...prev.catalog.items };
            for (const u of updates) {
              const ex = nextItems[u.itemId];
              if (ex) {
                nextItems[u.itemId] = { ...ex, tags: u.tags, updatedAt: new Date().toISOString() };
              }
            }
            return { catalog: { ...prev.catalog, items: nextItems } };
          });
        }
      } else if (type === 'ITEMS_UPSERT') {
        const items = Array.isArray(payload.items) ? (payload.items as ContentItem[]) : [];
        if (items.length > 0) {
          get().mergeItemsIntoCache(items);
        }
      } else if (type === 'COMMENT_ADD') {
        const comment = payload.comment as CommentItem | undefined;
        if (comment?.id && comment?.itemId) {
          set((prev) => {
            const existingList = prev.catalog.comments[comment.itemId] ?? [];
            if (existingList.some((c) => c.id === comment.id)) return prev;
            return {
              catalog: {
                ...prev.catalog,
                comments: {
                  ...prev.catalog.comments,
                  [comment.itemId]: [...existingList, comment],
                },
              },
            };
          });
        }
      } else if (type === 'COMMENT_DELETE') {
        const itemId = String(payload.itemId ?? '');
        const commentId = String(payload.commentId ?? '');
        if (itemId && commentId) {
          set((prev) => {
            const existingList = prev.catalog.comments[itemId];
            if (!existingList) return prev;
            return {
              catalog: {
                ...prev.catalog,
                comments: {
                  ...prev.catalog.comments,
                  [itemId]: existingList.filter((c) => c.id !== commentId),
                },
              },
            };
          });
        }
      }
    },

    connectCatalog: async (catalogPath, createIfMissing = true, catalogName) => {
      const res = await api.connectCatalog(catalogPath, createIfMissing, catalogName);
      set({ config: res.config, showSetupModal: false });
      if (res.manifest) {
        applyManifestSnapshot(res.manifest, res.status, res.personalPalettes, true);
      } else if (res.catalog) {
        applyCatalogSnapshot(res.catalog, res.status, res.personalPalettes);
      } else {
        const mRes = await api.getManifest();
        applyManifestSnapshot(mRes.manifest, mRes.status, mRes.personalPalettes, true);
      }
      get().addToast(`Connected to ${res.status.catalogName}`, 'success');
    },

    savePersonalPalettes: async (palettes) => {
      const res = await api.savePersonalPalettes(palettes);
      set({ personalPalettes: res.palettes });
    },

    addItemsToPalette: async (paletteId, scope, itemIds) => {
      if (itemIds.length === 0) return;
      if (scope === 'personal') {
        const current = get().personalPalettes;
        const target = current.find((p) => p.id === paletteId);
        if (!target) return;
        const merged = Array.from(new Set([...target.itemIds, ...itemIds])).slice(0, 200);
        const next = current.map((p) =>
          p.id === paletteId ? { ...p, itemIds: merged, updatedAt: new Date().toISOString() } : p
        );
        await get().savePersonalPalettes(next);
        get().addToast(`Added ${itemIds.length} item(s) to ${target.name}`, 'success');
      } else {
        await get().dispatchOp('PALETTE_ITEMS_UPDATE', {
          paletteId,
          addIds: itemIds,
        });
        const palName = get().catalog.palettes[paletteId]?.name ?? 'Palette';
        get().addToast(`Added ${itemIds.length} item(s) to ${palName}`, 'success');
      }
    },

    sendToDragTray: async (itemIds, openTray = false) => {
      if (itemIds.length === 0) {
        if (openTray) {
          const openRes = await api.openDragTray();
          if (Array.isArray(openRes.itemIds)) {
            set({ dragTrayCount: openRes.itemIds.length });
          }
          if (!openRes.supported && openRes.message) {
            get().addToast(openRes.message, 'info');
          }
        }
        return;
      }
      const validIds = itemIds.filter((id) => get().catalog.items[id]?.itemType === 'file');
      if (validIds.length === 0) {
        get().addToast('Only file items can be sent to the Drag Tray.', 'error');
        return;
      }
      const res = await api.updateDragTray(validIds, 'add');
      set({ dragTrayCount: res.itemIds.length });
      if (openTray) {
        const openRes = await api.openDragTray(res.itemIds);
        if (!openRes.supported && openRes.message) {
          get().addToast(openRes.message, 'info');
        }
      } else {
        get().addToast(`Pinned ${validIds.length} file(s) to Drag Tray`, 'success');
      }
    },
  };
});

export type ChannelSortField = 'name' | 'modified' | 'count' | 'created' | 'attention';

export function getSortedChannels(
  catalog: CatalogState,
  groupId?: string | null,
  sortBy: ChannelSortField = 'name',
  sortDir: 'asc' | 'desc' = 'asc',
  channelStats?: Record<string, ChannelStats>
): Channel[] {
  const factor = sortDir === 'desc' ? -1 : 1;
  return Object.values(catalog.channels)
    .filter((ch) => !groupId || ch.groupIds.includes(groupId))
    .sort((a, b) => {
      const tie = a.title.localeCompare(b.title, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      switch (sortBy) {
        case 'modified': {
          const ma = channelStats?.[a.id]?.lastModifiedAt || a.updatedAt || a.createdAt || '';
          const mb = channelStats?.[b.id]?.lastModifiedAt || b.updatedAt || b.createdAt || '';
          return (ma.localeCompare(mb) || tie) * factor;
        }
        case 'created': {
          const ca = a.createdAt || '';
          const cb = b.createdAt || '';
          return (ca.localeCompare(cb) || tie) * factor;
        }
        case 'count': {
          const na = channelStats?.[a.id]?.itemCount ?? 0;
          const nb = channelStats?.[b.id]?.itemCount ?? 0;
          return ((na - nb) || tie) * factor;
        }
        case 'attention': {
          const aa =
            (channelStats?.[a.id]?.brokenCount ?? 0) + (channelStats?.[a.id]?.flaggedCount ?? 0);
          const ab =
            (channelStats?.[b.id]?.brokenCount ?? 0) + (channelStats?.[b.id]?.flaggedCount ?? 0);
          return ((aa - ab) || tie) * factor;
        }
        case 'name':
        default:
          return tie * factor;
      }
    });
}
