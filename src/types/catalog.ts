export type ItemType = 'file' | 'url';

export type ItemStatus = 'valid' | 'broken_path';

export type ThumbnailSource =
  | 'sidecar'
  | 'embedded'
  | 'pdf'
  | 'custom'
  | 'favicon'
  | 'fallback';

export interface KeyCardValueOverride {
  bgColor?: string;
  textColor?: string;
  textAlign?: 'left' | 'center' | 'right';
  thumbId?: string | null;
}

export interface KeyCardConfig {
  enabled: boolean;
  layout: 'grid' | 'banner';
  keys: string[];
  treeDepthByKey?: Record<string, number>;
  valueOverrides: Record<string, Record<string, KeyCardValueOverride>>;
}

export type AutoTagProfile =
  | 'general'
  | 'details'
  | 'families'
  | 'materials_hatches'
  | 'documents'
  | 'off';

export type ExtractedTextSource =
  | 'dynamo_sidecar'
  | 'part_atom'
  | 'type_catalog'
  | 'pdf_text'
  | 'dxf_text'
  | 'windows_ocr'
  | 'filename';

export interface AecTaxonomyRule {
  canonical: string;
  aliases: string[];
  excludePhrases?: string[];
}

export interface AecTaxonomyConfig {
  version: number;
  ignorePhrases: string[];
  materialStoplist: string[];
  querySynonyms: string[][];
  materials: AecTaxonomyRule[];
  systems: AecTaxonomyRule[];
  conditions: AecTaxonomyRule[];
  attributes: AecTaxonomyRule[];
  vendors: AecTaxonomyRule[];
  revitCategoryMap?: Record<string, string>;
}

export interface Channel {
  id: string;
  title: string;
  description: string;
  cardColor: string;
  cardImageThumbId: string | null;
  groupIds: string[];
  keyCardConfig: KeyCardConfig;
  tagOrder: string[];
  hiddenTagKeys: string[];
  autoTagProfile?: AutoTagProfile;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelGroup {
  id: string;
  name: string;
  order: number;
  createdAt: string;
}

export interface ContentMetadata {
  revitVersion?: string;
  revitBuild?: string;
  revitFamily?: string;
  revitType?: string;
  revitTypes?: string[];
  revitCategory?: string;
  revitRawCategory?: string;
  revitClassification?: string;
  revitSheetNumber?: string;
  revitSheetName?: string;
  revitDetailNumber?: string;
  revitDesignDimension?: '2d' | '3d';
  revitManufacturer?: string;
  revitModel?: string;
  revitDescription?: string;
  revitAssemblyCode?: string;
  revitKeynote?: string;
  revitOmniClass?: string;
  revitHostType?: string;
  revitUrl?: string;
  worksharing?: string;
  dwgVersion?: string;
  dwgCode?: string;
  skpVersion?: string;
  rhinoVersion?: string;
  sidecarPath?: string;
  sidecarPdfPath?: string;
  needsPdfThumb?: boolean;
  urlTitle?: string;
  faviconUrl?: string;
  targetUrl?: string;
  patPatternName?: string;
  patDescription?: string;
  patType?: 'DRAFTING' | 'MODEL' | 'UNKNOWN';
  patUnits?: 'INCH' | 'MM' | 'UNKNOWN';
  patPatternCount?: number;
  patLineCount?: number;
  patLintWarnings?: string[];
  imageWidth?: number;
  imageHeight?: number;
  colorMode?: string;
  formatVersion?: string;
  extractedText?: string;
  hasExtractedText?: boolean;
  extractedTextSource?: ExtractedTextSource;
  extractedTextSignature?: string;
  needsClassification?: boolean;
  extra?: Record<string, string>;
}

export interface ContentItem {
  id: string;
  channelId: string;
  displayName: string;
  filePath: string;
  fileExtension: string;
  fileSize: number;
  fileModifiedAt: string;
  itemType: ItemType;
  thumbnailId: string | null;
  thumbnailSource: ThumbnailSource;
  thumbnailNeedsReview: boolean;
  status: ItemStatus;
  isFlagged: boolean;
  tags: Record<string, string[]>;
  autoAppliedTags?: Record<string, string[]>;
  suppressedAutoTags?: Record<string, string[]>;
  metadata: ContentMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface CommentItem {
  id: string;
  itemId: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface Palette {
  id: string;
  name: string;
  description: string;
  scope: 'shared' | 'personal';
  itemIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface RelatedCategory {
  id: string;
  name: string;
  order: number;
}

export interface RelatedLink {
  id: string;
  sourceItemId: string;
  targetItemId: string;
  categoryName: string;
  createdAt: string;
}

export type FolderTagMode = 'folder_key' | 'depth_map' | 'none';

export interface StreamRule {
  id: string;
  channelId: string;
  name: string;
  rootPath: string;
  includeGlobs: string[];
  excludeGlobs: string[];
  folderTagMode: FolderTagMode;
  depthKeyMap: string[];
  staticTags: Record<string, string[]>;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastResult?: {
    added: number;
    updated: number;
    broken: number;
  };
}

export interface CatalogState {
  schemaVersion: number;
  catalogId: string;
  catalogName: string;
  channels: Record<string, Channel>;
  channelGroups: Record<string, ChannelGroup>;
  items: Record<string, ContentItem>;
  comments: Record<string, CommentItem[]>;
  palettes: Record<string, Palette>;
  relatedCategories: RelatedCategory[];
  relatedLinks: Record<string, RelatedLink>;
  streamRules: Record<string, StreamRule>;
}

export type CatalogOpType =
  | 'CHANNEL_UPSERT'
  | 'CHANNEL_DELETE'
  | 'CHANNEL_GROUP_UPSERT'
  | 'CHANNEL_GROUP_DELETE'
  | 'ITEMS_UPSERT'
  | 'ITEMS_DELETE'
  | 'ITEM_PATCH'
  | 'TAGS_BULK_APPLY'
  | 'COMMENT_ADD'
  | 'COMMENT_DELETE'
  | 'PALETTE_UPSERT'
  | 'PALETTE_ITEMS_UPDATE'
  | 'PALETTE_DELETE'
  | 'RELATED_CATEGORY_UPSERT'
  | 'RELATED_CATEGORY_DELETE'
  | 'RELATED_LINK_UPSERT'
  | 'RELATED_LINK_DELETE'
  | 'STREAM_RULE_UPSERT'
  | 'STREAM_RULE_DELETE'
  | 'STATUS_BULK_UPDATE'
  | 'PATHS_BULK_REPLACE';

export interface CatalogOp<T = Record<string, unknown>> {
  opId: string;
  timestamp: string;
  author: string;
  type: CatalogOpType;
  payload: T;
}

export interface AppConfig {
  sharedCatalogPath: string | null;
  localCacheDir: string;
  theme: 'dark' | 'light';
  showTooltips?: boolean;
  recentCatalogs: string[];
  portableMode?: boolean;
}

export interface CatalogStatus {
  connected: boolean;
  connecting?: boolean;
  catalogPath: string | null;
  catalogName: string;
  readOnly: boolean;
  revision: number;
  opCount: number;
  lastSyncedAt: string;
  error?: string;
  portableMode?: boolean;
  portableItems?: number;
  absoluteItems?: number;
  portableStreamRules?: number;
  absoluteStreamRules?: number;
  storageFormat?: 'v1_snapshot' | 'v2_sharded';
}

export interface ChannelStats {
  itemCount: number;
  tagKeys: string[];
  brokenCount: number;
  flaggedCount: number;
  lastModifiedAt?: string;
}

export interface CatalogManifestPayload {
  schemaVersion: number;
  catalogId: string;
  catalogName: string;
  channels: Record<string, Channel>;
  channelGroups: Record<string, ChannelGroup>;
  palettes: Record<string, Palette>;
  relatedCategories: RelatedCategory[];
  relatedLinks: Record<string, RelatedLink>;
  streamRules: Record<string, StreamRule>;
  channelStats: Record<string, ChannelStats>;
  totalItemCount: number;
  brokenItemCount: number;
  revitCategoryNormVersion?: number;
}

export interface QueryFacetValue {
  value: string;
  count: number;
}

export interface QueryFacetGroup {
  key: string;
  values: QueryFacetValue[];
}

export interface KeyCardStatBucket {
  value: string;
  label?: string;
  count: number;
  hasChildren?: boolean;
}

export interface ItemQueryRequest {
  channelId?: string | null;
  groupId?: string | null;
  query?: string;
  tagFilters?: Record<string, string[]>;
  tagMatchMode?: Record<string, 'OR' | 'AND'>;
  onlyFlagged?: boolean;
  onlyBroken?: boolean;
  onlyNeedsThumb?: boolean;
  onlyNeedsClassification?: boolean;
  sortBy?: 'name' | 'modified' | 'ext' | 'version' | 'flagged';
  sortDir?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
  includeFacets?: boolean;
  includeKeyCards?: boolean;
  keyCardKey?: string | null;
  keyCardPrefix?: string | null;
  includeMatchedIds?: boolean;
  itemIds?: string[];
}

export interface ItemQueryResponse {
  items: ContentItem[];
  comments?: Record<string, CommentItem[]>;
  totalMatched: number;
  channelTotal: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  matchedIds?: string[];
  facets?: QueryFacetGroup[];
  keyCardStats?: KeyCardStatBucket[];
  revision: number;
}

export interface HostCapabilities {
  ok: boolean;
  hostType: 'node' | 'powershell';
  supportsSse: boolean;
  supportsDragTray: boolean;
  supportsNativeDialogs: boolean;
  version: string;
  username: string;
}

export interface PathReplacePreviewRow {
  itemId: string;
  channelId: string;
  displayName: string;
  oldPath: string;
  newPath: string;
  targetExistsOnDisk: boolean;
}

export interface StreamRuleReplacePreviewRow {
  ruleId: string;
  channelId: string;
  name: string;
  oldPath: string;
  newPath: string;
  targetExistsOnDisk: boolean;
}

export interface ConvertPortableSampleChange {
  kind: 'item' | 'sidecar' | 'streamRule';
  name: string;
  from: string;
  to: string;
}

export interface ConvertPortableResult {
  dryRun: boolean;
  convertedItems: number;
  convertedSidecars: number;
  convertedStreamRules: number;
  uncConverted: number;
  alreadyPortable: number;
  externalAbsolute: number;
  compacted: boolean;
  sampleChanges: ConvertPortableSampleChange[];
}

export interface WritePortableConfigResult {
  ok: boolean;
  configPath: string;
  sharedCatalogPath: string;
  portableDataDir: string;
}

export interface DiscoveredFileEntry {
  filePath: string;
  relSegments: string[];
}

export interface DiscoverResult {
  entries: DiscoveredFileEntry[];
  totalFiles: number;
  subfolderCount: number;
  skippedBackups: number;
  errors: string[];
}

export interface ScanOptions {
  channelId: string;
  paths: string[];
  includeGlobs?: string[];
  excludeGlobs?: string[];
  folderTagMode?: FolderTagMode;
  depthKeyMap?: string[];
  staticTags?: Record<string, string[]>;
  skipDuplicates?: boolean;
  updateExisting?: boolean;
  discoveredEntries?: DiscoveredFileEntry[];
  returnCatalog?: boolean;
  deferCompact?: boolean;
}

export interface ScanResult {
  added: number;
  updated: number;
  skippedDuplicates: number;
  errors: string[];
  items: ContentItem[];
}
