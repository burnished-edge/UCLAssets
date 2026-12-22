import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { api, withTokenQuery } from '../api/client';
import type {
  AppConfig,
  CatalogOpType,
  CatalogState,
  CatalogStatus,
  Channel,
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
  schemaVersion: 1,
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

function normalizeCatalogState(raw: CatalogState): CatalogState {
  const channels: Record<string, Channel> = {};
  for (const [id, ch] of Object.entries(raw?.channels ?? {})) {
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
        valueOverrides:
          rawKcc?.valueOverrides && typeof rawKcc.valueOverrides === 'object'
            ? rawKcc.valueOverrides
            : {},
      },
    };
  }
  const items: Record<string, ContentItem> = {};
  for (const [id, item] of Object.entries(raw?.items ?? {})) {
    if (!item) continue;
    items[id] = {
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

export const useAppStore = create<AppStoreState>((set, get) => {
  const applyCatalogSnapshot = (
    rawCatalog: CatalogState,
    status: CatalogStatus,
    personalPalettes?: Palette[]
  ) => {
    const catalog = normalizeCatalogState(rawCatalog);
    searchEngine.rebuild(catalog);
    set((prev) => ({
      catalog,
      status,
      personalPalettes: personalPalettes ?? prev.personalPalettes,
    }));

    enqueuePdfThumbnails(Object.values(catalog.items), status.readOnly, (itemId, thumbId) => {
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
        searchEngine.rebuild(nextCatalog);
        return { catalog: nextCatalog };
      });
    });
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

        try {
          const taxRes = await api.getTaxonomy();
          if (taxRes?.taxonomy?.querySynonyms) {
            searchEngine.setQuerySynonyms(taxRes.taxonomy.querySynonyms);
          }
        } catch {
          // Non-fatal: continue without query synonyms if unavailable
        }

        if (cfgRes.status.connected) {
          const catRes = await api.getCatalog();
          applyCatalogSnapshot(catRes.catalog, catRes.status, catRes.personalPalettes);
        } else {
          set({ showSetupModal: true });
        }

        startLiveSync(caps);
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
        const res = await api.getCatalog();
        applyCatalogSnapshot(res.catalog, res.status, res.personalPalettes);
      } catch {
        // ignore
      }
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
        const nextPath = [...s.keyCardPath.filter((k) => k.key !== key), { key, value }];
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
        for (const step of dropped) delete nextFilters[step.key];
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
      const res = await api.postOp(type, payload);
      applyCatalogSnapshot(res.catalog, res.status);
    },

    connectCatalog: async (catalogPath, createIfMissing = true, catalogName) => {
      const res = await api.connectCatalog(catalogPath, createIfMissing, catalogName);
      set({ config: res.config, showSetupModal: false });
      applyCatalogSnapshot(res.catalog, res.status, res.personalPalettes);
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

export function getSortedChannels(catalog: CatalogState, groupId?: string | null): Channel[] {
  return Object.values(catalog.channels)
    .filter((ch) => !groupId || ch.groupIds.includes(groupId))
    .sort((a, b) => a.title.localeCompare(b.title));
}
