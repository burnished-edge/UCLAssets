import type {
  AppConfig,
  CatalogManifestPayload,
  CatalogOpType,
  CatalogState,
  CatalogStatus,
  DiscoverResult,
  HostCapabilities,
  ItemQueryRequest,
  ItemQueryResponse,
  Palette,
  PathReplacePreviewRow,
  ScanOptions,
  ScanResult,
  ThumbnailSource,
} from '../types/catalog';

let cachedToken: string | null = null;

export function getSessionToken(): string {
  if (cachedToken !== null) return cachedToken;
  const params = new URLSearchParams(window.location.search);
  const urlToken = params.get('token');
  if (urlToken) {
    cachedToken = urlToken;
    try {
      sessionStorage.setItem('uclassets_token', urlToken);
    } catch {
      // ignore
    }
    return cachedToken;
  }
  try {
    cachedToken = sessionStorage.getItem('uclassets_token') || '';
  } catch {
    cachedToken = '';
  }
  return cachedToken;
}

export function withTokenQuery(url: string): string {
  const token = getSessionToken();
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSessionToken();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg = (parsed as { error?: string })?.error || `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

export const api = {
  health: () => apiRequest<HostCapabilities>('/api/health'),
  getConfig: () => apiRequest<{ config: AppConfig; status: CatalogStatus }>('/api/config'),
  setTheme: (theme: 'dark' | 'light') =>
    apiRequest<{ config: AppConfig }>('/api/config/theme', {
      method: 'POST',
      body: JSON.stringify({ theme }),
    }),
  testCatalogPath: (path: string) =>
    apiRequest<{
      valid: boolean;
      exists: boolean;
      initialized: boolean;
      writable: boolean;
      catalogName?: string;
      error?: string;
    }>('/api/config/test-path', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  connectCatalog: (path: string, createIfMissing = true, catalogName?: string) =>
    apiRequest<{
      config: AppConfig;
      status: CatalogStatus;
      catalog?: CatalogState;
      manifest?: CatalogManifestPayload;
      personalPalettes: Palette[];
    }>('/api/config/catalog', {
      method: 'POST',
      body: JSON.stringify({ path, createIfMissing, catalogName }),
    }),
  getManifest: () =>
    apiRequest<{
      status: CatalogStatus;
      manifest: CatalogManifestPayload;
      personalPalettes: Palette[];
    }>('/api/catalog/manifest'),
  queryItems: (req: ItemQueryRequest) =>
    apiRequest<ItemQueryResponse>('/api/items/query', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  getItemExtractedText: (itemId: string) =>
    apiRequest<{
      itemId: string;
      extractedText: string;
      extractedTextSource?: string;
      extractedTextSignature?: string;
    }>(`/api/items/${encodeURIComponent(itemId)}/extracted-text`),
  getCatalog: () =>
    apiRequest<{ status: CatalogStatus; catalog: CatalogState; personalPalettes: Palette[] }>(
      '/api/catalog'
    ),
  syncStatus: (since: number) =>
    apiRequest<CatalogStatus & { changed: boolean; dragTrayCount?: number }>(`/api/sync/status?since=${since}`),
  postOp: (type: CatalogOpType, payload: Record<string, unknown>, returnCatalog = false) =>
    apiRequest<{
      ok: boolean;
      status: CatalogStatus;
      manifest?: CatalogManifestPayload;
      catalog?: CatalogState;
    }>('/api/ops', {
      method: 'POST',
      body: JSON.stringify({ type, payload, returnCatalog }),
    }),
  savePersonalPalettes: (palettes: Palette[]) =>
    apiRequest<{ palettes: Palette[] }>('/api/personal-palettes', {
      method: 'POST',
      body: JSON.stringify({ palettes }),
    }),
  scanPaths: (options: ScanOptions) =>
    apiRequest<
      Omit<ScanResult, 'items'> & { items?: ScanResult['items']; status: CatalogStatus; catalog?: CatalogState }
    >('/api/index/scan', {
      method: 'POST',
      body: JSON.stringify(options),
    }),
  uploadThumb: (payload: {
    dataUrl: string;
    targetType?: 'item' | 'channel' | 'keycard';
    targetId?: string;
    key?: string;
    value?: string;
  }) =>
    apiRequest<{ thumbnailId: string; status: CatalogStatus }>('/api/thumbs/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveItemThumb: (itemId: string, dataUrl: string, source: ThumbnailSource = 'pdf') =>
    apiRequest<{ thumbnailId: string; status: CatalogStatus }>(
      `/api/thumbs/item/${encodeURIComponent(itemId)}`,
      {
        method: 'POST',
        body: JSON.stringify({ dataUrl, source }),
      }
    ),
  openFile: (path: string) =>
    apiRequest<{ ok: boolean }>('/api/files/open', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  revealFile: (path: string) =>
    apiRequest<{ ok: boolean }>('/api/files/reveal', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  copyPath: (path: string) =>
    apiRequest<{ ok: boolean; path: string }>('/api/files/copy-path', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  pickFolder: () =>
    apiRequest<{ supported: boolean; path: string | null }>('/api/files/pick-folder', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  pickFiles: () =>
    apiRequest<{ supported: boolean; paths: string[] }>('/api/files/pick-files', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  verifyPaths: (channelId?: string) =>
    apiRequest<{
      checked: number;
      brokenCount: number;
      repairedCount: number;
      status: CatalogStatus;
      catalog: CatalogState;
    }>('/api/files/verify-paths', {
      method: 'POST',
      body: JSON.stringify({ channelId }),
    }),
  previewPathReplace: (params: {
    find: string;
    replace: string;
    caseInsensitive?: boolean;
    channelId?: string;
    onlyBroken?: boolean;
  }) =>
    apiRequest<{
      rows: PathReplacePreviewRow[];
      streamRuleMatches?: import('../types/catalog').StreamRuleReplacePreviewRow[];
      sidecarMatchCount?: number;
    }>('/api/paths/replace-preview', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  applyPathReplace: (params: {
    find: string;
    replace: string;
    caseInsensitive?: boolean;
    channelId?: string;
    onlyBroken?: boolean;
    itemIds?: string[];
  }) =>
    apiRequest<{
      updatedCount: number;
      validCount: number;
      sidecarsUpdatedCount?: number;
      streamRulesUpdatedCount?: number;
      status: CatalogStatus;
      catalog: CatalogState;
    }>('/api/paths/replace-apply', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  convertCatalogToPortable: (params?: {
    dryRun?: boolean;
    allowSiblingFolders?: boolean;
    convertMappedToUnc?: boolean;
    compactAfter?: boolean;
  }) =>
    apiRequest<
      import('../types/catalog').ConvertPortableResult & {
        status: CatalogStatus;
        catalog: CatalogState;
      }
    >('/api/paths/convert-portable', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    }),
  writePortableConfig: (params?: { portableDataDir?: string }) =>
    apiRequest<
      import('../types/catalog').WritePortableConfigResult & {
        config: AppConfig;
        status: CatalogStatus;
      }
    >('/api/config/write-portable-config', {
      method: 'POST',
      body: JSON.stringify(params ?? {}),
    }),
  fetchUrlMetadata: (url: string) =>
    apiRequest<{
      url: string;
      title: string;
      faviconUrl: string | null;
      thumbnailId: string | null;
    }>('/api/url/metadata', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  syncStreamRule: (ruleId: string) =>
    apiRequest<{
      summary: { added: number; updated: number; broken: number };
      status: CatalogStatus;
      catalog: CatalogState;
    }>(`/api/stream/sync/${encodeURIComponent(ruleId)}`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  updateDragTray: (itemIds: string[], mode: 'replace' | 'add' | 'remove' = 'add') =>
    apiRequest<{ itemIds: string[] }>('/api/drag-tray/items', {
      method: 'POST',
      body: JSON.stringify({ itemIds, mode }),
    }),
  openDragTray: (itemIds?: string[]) =>
    apiRequest<{ ok: boolean; supported: boolean; itemIds: string[]; message?: string }>(
      '/api/drag-tray/open',
      {
        method: 'POST',
        body: JSON.stringify({ itemIds }),
      }
    ),
  compact: (force = false) =>
    apiRequest<{ compacted: boolean; compactedOps: number; remainingOps: number }>(
      '/api/compact',
      {
        method: 'POST',
        body: JSON.stringify({ force }),
      }
    ),
  exportBackup: () =>
    apiRequest<{ exportedAt: string; catalogState: CatalogState; personalPalettes: Palette[] }>(
      '/api/backup/export'
    ),
  importBackup: (backup: { catalogState?: CatalogState; personalPalettes?: Palette[] }) =>
    apiRequest<{
      ok: boolean;
      status: CatalogStatus;
      catalog: CatalogState;
      personalPalettes: Palette[];
    }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(backup),
    }),
  discoverPaths: (options: {
    paths: string[];
    includeGlobs?: string[];
    excludeGlobs?: string[];
  }) =>
    apiRequest<DiscoverResult>('/api/index/discover', {
      method: 'POST',
      body: JSON.stringify(options),
    }),
  quitApp: () =>
    apiRequest<{ ok: boolean; hostType: string }>('/api/app/quit', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  heartbeat: () =>
    apiRequest<{ ok: boolean }>('/api/app/heartbeat', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  setPreferences: (prefs: { theme?: 'dark' | 'light'; showTooltips?: boolean }) =>
    apiRequest<{ config: AppConfig }>('/api/config/preferences', {
      method: 'POST',
      body: JSON.stringify(prefs),
    }),
  installShortcut: () =>
    apiRequest<{
      ok: boolean;
      supported: boolean;
      shortcuts: string[];
      targetPath?: string;
      message?: string;
    }>('/api/app/install-shortcut', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  inspectPat: (itemId: string) =>
    apiRequest<{
      itemId: string;
      filePath: string;
      rawText: string;
      parsed?: import('../utils/patEngine').PatParseResult;
    }>(`/api/pat/inspect?itemId=${encodeURIComponent(itemId)}`),
  savePat: (payload: {
    itemId: string;
    mode?: 'inplace' | 'copy';
    rawText?: string;
    name?: string;
    description?: string;
    type?: import('../utils/patEngine').PatPatternType;
    units?: import('../utils/patEngine').PatUnits;
    autoFix?: boolean;
  }) =>
    apiRequest<{
      ok: boolean;
      savedPath: string;
      parsed: import('../utils/patEngine').PatParseResult;
      status: CatalogStatus;
      catalog: CatalogState;
    }>('/api/pat/save', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  splitPat: (payload: { itemId: string; organizeByType?: boolean; autoFix?: boolean }) =>
    apiRequest<{
      ok: boolean;
      createdCount: number;
      createdPaths: string[];
      status: CatalogStatus;
      catalog: CatalogState;
    }>('/api/pat/split', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportPatBundle: (payload: {
    itemIds: string[];
    target: 'revit-drafting' | 'revit-model' | 'bluebeam-pat' | 'bluebeam-bhx';
    units?: 'INCH' | 'MM';
    scaleFactor?: number;
    bundleName?: string;
  }) =>
    apiRequest<{
      filename: string;
      mimeType: string;
      content: string;
      warnings: string[];
      count: number;
    }>('/api/pat/export', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getTaxonomy: () =>
    apiRequest<{
      taxonomy: import('../types/catalog').AecTaxonomyConfig;
      isOverride: boolean;
    }>('/api/taxonomy'),
  saveTaxonomy: (taxonomy: import('../types/catalog').AecTaxonomyConfig) =>
    apiRequest<{
      ok: boolean;
      taxonomy: import('../types/catalog').AecTaxonomyConfig;
      isOverride: boolean;
    }>('/api/taxonomy', {
      method: 'PUT',
      body: JSON.stringify({ taxonomy }),
    }),
  resetTaxonomy: () =>
    apiRequest<{
      ok: boolean;
      taxonomy: import('../types/catalog').AecTaxonomyConfig;
      isOverride: boolean;
    }>('/api/taxonomy', {
      method: 'PUT',
      body: JSON.stringify({ reset: true }),
    }),
  retagChannel: (
    channelId: string,
    opts:
      | boolean
      | {
          runOcr?: boolean;
          itemIds?: string[];
          returnCatalog?: boolean;
          deferCompact?: boolean;
          forceReparse?: boolean;
        } = false
  ) => {
    const payload = typeof opts === 'boolean' ? { runOcr: opts } : opts;
    return apiRequest<{
      ok: boolean;
      itemsUpdated: number;
      tagsAdded: number;
      needsClassificationCount: number;
      ocrScanned: number;
      status: CatalogStatus;
      catalog?: CatalogState;
    }>(`/api/channels/${encodeURIComponent(channelId)}/retag`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  saveItemExtractedText: (
    itemId: string,
    payload: {
      text: string;
      source?: import('../types/catalog').ExtractedTextSource;
      signature?: string;
    }
  ) =>
    apiRequest<{
      ok: boolean;
      skipped?: boolean;
      item?: import('../types/catalog').ContentItem;
      status: CatalogStatus;
      catalog: CatalogState;
    }>(`/api/items/${encodeURIComponent(itemId)}/extracted-text`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
