import type {
  CatalogOp,
  CatalogState,
  Channel,
  ChannelGroup,
  CommentItem,
  ContentItem,
  ItemStatus,
  Palette,
  RelatedCategory,
  RelatedLink,
  StreamRule,
} from '../../src/types/catalog.js';

export const DEFAULT_RELATED_CATEGORIES: RelatedCategory[] = [
  { id: 'cat-specs', name: 'Specifications', order: 0 },
  { id: 'cat-details', name: 'Details', order: 1 },
  { id: 'cat-install', name: 'Installation Guides', order: 2 },
  { id: 'cat-schedules', name: 'Schedules', order: 3 },
];

export function createEmptyCatalogState(
  catalogId = 'default',
  catalogName = 'UCLAssets Shared Catalog'
): CatalogState {
  return {
    schemaVersion: 1,
    catalogId,
    catalogName,
    channels: {},
    channelGroups: {},
    items: {},
    comments: {},
    palettes: {},
    relatedCategories: DEFAULT_RELATED_CATEGORIES.map((c) => ({ ...c })),
    relatedLinks: {},
    streamRules: {},
  };
}

export function normalizeTags(tags: Record<string, string[]> | undefined): Record<string, string[]> {
  if (!tags || typeof tags !== 'object') return {};
  const result: Record<string, string[]> = {};
  for (const [rawKey, rawVals] of Object.entries(tags)) {
    const key = String(rawKey).trim();
    if (!key) continue;
    const vals = Array.isArray(rawVals) ? rawVals : [String(rawVals)];
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const v of vals) {
      const clean = String(v).trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        deduped.push(clean);
      }
    }
    if (deduped.length > 0) {
      result[key] = deduped;
    }
  }
  return result;
}

export function applyOp(state: CatalogState, op: CatalogOp): CatalogState {
  const payload = (op.payload ?? {}) as Record<string, unknown>;
  const ts = op.timestamp || new Date().toISOString();

  switch (op.type) {
    case 'CHANNEL_UPSERT': {
      const ch = payload.channel as Channel | undefined;
      if (!ch || !ch.id) return state;
      const normalized: Channel = {
        ...ch,
        groupIds: Array.isArray(ch.groupIds) ? ch.groupIds : [],
        tagOrder: Array.isArray(ch.tagOrder) ? ch.tagOrder : [],
        hiddenTagKeys: Array.isArray(ch.hiddenTagKeys) ? ch.hiddenTagKeys : [],
        autoTagProfile: ch.autoTagProfile || 'general',
        keyCardConfig: {
          enabled: Boolean(ch.keyCardConfig?.enabled),
          layout: ch.keyCardConfig?.layout === 'banner' ? 'banner' : 'grid',
          keys: Array.isArray(ch.keyCardConfig?.keys) ? ch.keyCardConfig.keys : [],
          treeDepthByKey:
            ch.keyCardConfig?.treeDepthByKey && typeof ch.keyCardConfig.treeDepthByKey === 'object'
              ? ch.keyCardConfig.treeDepthByKey
              : {},
          valueOverrides:
            ch.keyCardConfig?.valueOverrides && typeof ch.keyCardConfig.valueOverrides === 'object'
              ? ch.keyCardConfig.valueOverrides
              : {},
        },
        createdAt: ch.createdAt || ts,
        updatedAt: ch.updatedAt || ts,
      };
      return {
        ...state,
        channels: { ...state.channels, [normalized.id]: normalized },
      };
    }

    case 'CHANNEL_DELETE': {
      const channelId = String(payload.channelId ?? '');
      if (!channelId || !state.channels[channelId]) return state;

      const nextChannels = { ...state.channels };
      delete nextChannels[channelId];

      const deletedItemIds = new Set<string>();
      const nextItems: Record<string, ContentItem> = {};
      for (const [id, item] of Object.entries(state.items)) {
        if (item.channelId === channelId) {
          deletedItemIds.add(id);
        } else {
          nextItems[id] = item;
        }
      }

      const nextComments = { ...state.comments };
      for (const id of deletedItemIds) {
        delete nextComments[id];
      }

      const nextRelatedLinks: Record<string, RelatedLink> = {};
      for (const [lid, link] of Object.entries(state.relatedLinks)) {
        if (!deletedItemIds.has(link.sourceItemId) && !deletedItemIds.has(link.targetItemId)) {
          nextRelatedLinks[lid] = link;
        }
      }

      const nextPalettes: Record<string, Palette> = {};
      for (const [pid, pal] of Object.entries(state.palettes)) {
        nextPalettes[pid] = {
          ...pal,
          itemIds: pal.itemIds.filter((id) => !deletedItemIds.has(id)),
        };
      }

      const nextRules: Record<string, StreamRule> = {};
      for (const [rid, rule] of Object.entries(state.streamRules)) {
        if (rule.channelId !== channelId) {
          nextRules[rid] = rule;
        }
      }

      return {
        ...state,
        channels: nextChannels,
        items: nextItems,
        comments: nextComments,
        relatedLinks: nextRelatedLinks,
        palettes: nextPalettes,
        streamRules: nextRules,
      };
    }

    case 'CHANNEL_GROUP_UPSERT': {
      const group = payload.group as ChannelGroup | undefined;
      if (!group || !group.id) return state;
      return {
        ...state,
        channelGroups: {
          ...state.channelGroups,
          [group.id]: {
            ...group,
            createdAt: group.createdAt || ts,
          },
        },
      };
    }

    case 'CHANNEL_GROUP_DELETE': {
      const groupId = String(payload.groupId ?? '');
      if (!groupId || !state.channelGroups[groupId]) return state;
      const nextGroups = { ...state.channelGroups };
      delete nextGroups[groupId];
      const nextChannels: Record<string, Channel> = {};
      for (const [cid, ch] of Object.entries(state.channels)) {
        nextChannels[cid] = {
          ...ch,
          groupIds: ch.groupIds.filter((g) => g !== groupId),
        };
      }
      return {
        ...state,
        channelGroups: nextGroups,
        channels: nextChannels,
      };
    }

    case 'ITEMS_UPSERT': {
      const items = (payload.items as ContentItem[] | undefined) ?? [];
      if (items.length === 0) return state;
      const nextItems = { ...state.items };
      for (const item of items) {
        if (!item || !item.id) continue;
        nextItems[item.id] = {
          ...item,
          itemType: item.itemType === 'url' ? 'url' : 'file',
          tags: normalizeTags(item.tags),
          autoAppliedTags: item.autoAppliedTags ? normalizeTags(item.autoAppliedTags) : undefined,
          suppressedAutoTags: item.suppressedAutoTags ? normalizeTags(item.suppressedAutoTags) : undefined,
          metadata: item.metadata ?? {},
          createdAt: item.createdAt || ts,
          updatedAt: item.updatedAt || ts,
        };
      }
      return {
        ...state,
        items: nextItems,
      };
    }

    case 'ITEMS_DELETE': {
      const itemIds = (payload.itemIds as string[] | undefined) ?? [];
      if (itemIds.length === 0) return state;
      const removeSet = new Set(itemIds);
      const nextItems = { ...state.items };
      const nextComments = { ...state.comments };
      for (const id of removeSet) {
        delete nextItems[id];
        delete nextComments[id];
      }
      const nextRelated: Record<string, RelatedLink> = {};
      for (const [lid, link] of Object.entries(state.relatedLinks)) {
        if (!removeSet.has(link.sourceItemId) && !removeSet.has(link.targetItemId)) {
          nextRelated[lid] = link;
        }
      }
      const nextPalettes: Record<string, Palette> = {};
      for (const [pid, pal] of Object.entries(state.palettes)) {
        nextPalettes[pid] = {
          ...pal,
          itemIds: pal.itemIds.filter((id) => !removeSet.has(id)),
        };
      }
      return {
        ...state,
        items: nextItems,
        comments: nextComments,
        relatedLinks: nextRelated,
        palettes: nextPalettes,
      };
    }

    case 'ITEM_PATCH': {
      const itemId = String(payload.itemId ?? '');
      const patch = (payload.patch as Partial<ContentItem> | undefined) ?? {};
      const existing = state.items[itemId];
      if (!existing) return state;
      const updated: ContentItem = {
        ...existing,
        ...patch,
        id: existing.id,
        itemType: (patch.itemType ?? existing.itemType) === 'url' ? 'url' : 'file',
        tags: patch.tags ? normalizeTags(patch.tags) : existing.tags,
        autoAppliedTags:
          patch.autoAppliedTags !== undefined
            ? normalizeTags(patch.autoAppliedTags)
            : existing.autoAppliedTags,
        suppressedAutoTags:
          patch.suppressedAutoTags !== undefined
            ? normalizeTags(patch.suppressedAutoTags)
            : existing.suppressedAutoTags,
        metadata: patch.metadata ? { ...existing.metadata, ...patch.metadata } : existing.metadata,
        updatedAt: patch.updatedAt || ts,
      };
      return {
        ...state,
        items: {
          ...state.items,
          [itemId]: updated,
        },
      };
    }

    case 'TAGS_BULK_APPLY': {
      const updates =
        (payload.updates as Array<{ itemId: string; tags: Record<string, string[]> }> | undefined) ?? [];
      if (updates.length === 0) return state;
      const nextItems = { ...state.items };
      for (const u of updates) {
        const existing = nextItems[u.itemId];
        if (!existing) continue;
        nextItems[u.itemId] = {
          ...existing,
          tags: normalizeTags(u.tags),
          updatedAt: ts,
        };
      }
      return {
        ...state,
        items: nextItems,
      };
    }

    case 'COMMENT_ADD': {
      const comment = payload.comment as CommentItem | undefined;
      if (!comment || !comment.id || !comment.itemId) return state;
      const existing = state.comments[comment.itemId] ?? [];
      if (existing.some((c) => c.id === comment.id)) return state;
      return {
        ...state,
        comments: {
          ...state.comments,
          [comment.itemId]: [...existing, comment],
        },
      };
    }

    case 'COMMENT_DELETE': {
      const itemId = String(payload.itemId ?? '');
      const commentId = String(payload.commentId ?? '');
      const existing = state.comments[itemId];
      if (!existing) return state;
      return {
        ...state,
        comments: {
          ...state.comments,
          [itemId]: existing.filter((c) => c.id !== commentId),
        },
      };
    }

    case 'PALETTE_UPSERT': {
      const palette = payload.palette as Palette | undefined;
      if (!palette || !palette.id) return state;
      const dedupedIds = Array.from(new Set(palette.itemIds ?? [])).slice(0, 200);
      return {
        ...state,
        palettes: {
          ...state.palettes,
          [palette.id]: {
            ...palette,
            scope: 'shared',
            itemIds: dedupedIds,
            createdAt: palette.createdAt || ts,
            updatedAt: palette.updatedAt || ts,
          },
        },
      };
    }

    case 'PALETTE_ITEMS_UPDATE': {
      const paletteId = String(payload.paletteId ?? '');
      const existing = state.palettes[paletteId];
      if (!existing) return state;
      const addIds = (payload.addIds as string[] | undefined) ?? [];
      const removeIds = new Set((payload.removeIds as string[] | undefined) ?? []);
      const replaceIds = payload.itemIds as string[] | undefined;

      let nextIds: string[];
      if (Array.isArray(replaceIds)) {
        nextIds = Array.from(new Set(replaceIds));
      } else {
        const base = existing.itemIds.filter((id) => !removeIds.has(id));
        const seen = new Set(base);
        for (const id of addIds) {
          if (!seen.has(id) && state.items[id]) {
            seen.add(id);
            base.push(id);
          }
        }
        nextIds = base;
      }

      return {
        ...state,
        palettes: {
          ...state.palettes,
          [paletteId]: {
            ...existing,
            itemIds: nextIds.slice(0, 200),
            updatedAt: ts,
          },
        },
      };
    }

    case 'PALETTE_DELETE': {
      // Strictly non-destructive to source ContentItems!
      const paletteId = String(payload.paletteId ?? '');
      if (!paletteId || !state.palettes[paletteId]) return state;
      const nextPalettes = { ...state.palettes };
      delete nextPalettes[paletteId];
      return {
        ...state,
        palettes: nextPalettes,
      };
    }

    case 'RELATED_CATEGORY_UPSERT': {
      const cat = payload.category as RelatedCategory | undefined;
      if (!cat || !cat.id || !cat.name) return state;
      const others = state.relatedCategories.filter((c) => c.id !== cat.id);
      const next = [...others, cat].sort((a, b) => a.order - b.order);
      return {
        ...state,
        relatedCategories: next,
      };
    }

    case 'RELATED_CATEGORY_DELETE': {
      const categoryId = String(payload.categoryId ?? '');
      return {
        ...state,
        relatedCategories: state.relatedCategories.filter((c) => c.id !== categoryId),
      };
    }

    case 'RELATED_LINK_UPSERT': {
      const link = payload.link as RelatedLink | undefined;
      if (!link || !link.id || !link.sourceItemId || !link.targetItemId) return state;
      if (link.sourceItemId === link.targetItemId) return state;
      const dup = Object.values(state.relatedLinks).find(
        (l) =>
          l.id !== link.id &&
          l.sourceItemId === link.sourceItemId &&
          l.targetItemId === link.targetItemId &&
          l.categoryName === link.categoryName
      );
      if (dup) return state;
      return {
        ...state,
        relatedLinks: {
          ...state.relatedLinks,
          [link.id]: {
            ...link,
            createdAt: link.createdAt || ts,
          },
        },
      };
    }

    case 'RELATED_LINK_DELETE': {
      const linkId = String(payload.linkId ?? '');
      if (!linkId || !state.relatedLinks[linkId]) return state;
      const next = { ...state.relatedLinks };
      delete next[linkId];
      return {
        ...state,
        relatedLinks: next,
      };
    }

    case 'STREAM_RULE_UPSERT': {
      const rule = payload.rule as StreamRule | undefined;
      if (!rule || !rule.id) return state;
      return {
        ...state,
        streamRules: {
          ...state.streamRules,
          [rule.id]: rule,
        },
      };
    }

    case 'STREAM_RULE_DELETE': {
      const ruleId = String(payload.ruleId ?? '');
      if (!ruleId || !state.streamRules[ruleId]) return state;
      const next = { ...state.streamRules };
      delete next[ruleId];
      return {
        ...state,
        streamRules: next,
      };
    }

    case 'STATUS_BULK_UPDATE': {
      const updates =
        (payload.updates as Array<{ itemId: string; status: ItemStatus }> | undefined) ?? [];
      if (updates.length === 0) return state;
      const nextItems = { ...state.items };
      for (const u of updates) {
        const existing = nextItems[u.itemId];
        if (!existing || existing.status === u.status) continue;
        nextItems[u.itemId] = {
          ...existing,
          status: u.status,
          updatedAt: ts,
        };
      }
      return {
        ...state,
        items: nextItems,
      };
    }

    case 'PATHS_BULK_REPLACE': {
      const updates =
        (payload.updates as
          | Array<{
              itemId: string;
              newPath?: string;
              status?: ItemStatus;
              sidecarPath?: string;
              sidecarPdfPath?: string;
            }>
          | undefined) ?? [];
      const streamRuleUpdates =
        (payload.streamRuleUpdates as Array<{ ruleId: string; rootPath: string }> | undefined) ?? [];

      if (updates.length === 0 && streamRuleUpdates.length === 0) return state;

      let nextItems = state.items;
      if (updates.length > 0) {
        nextItems = { ...state.items };
        for (const u of updates) {
          const existing = nextItems[u.itemId];
          if (!existing) continue;
          const nextMeta =
            u.sidecarPath !== undefined || u.sidecarPdfPath !== undefined
              ? {
                  ...existing.metadata,
                  ...(u.sidecarPath !== undefined ? { sidecarPath: u.sidecarPath } : {}),
                  ...(u.sidecarPdfPath !== undefined ? { sidecarPdfPath: u.sidecarPdfPath } : {}),
                }
              : existing.metadata;
          nextItems[u.itemId] = {
            ...existing,
            filePath: u.newPath !== undefined ? u.newPath : existing.filePath,
            status: u.status ?? existing.status,
            metadata: nextMeta,
            updatedAt: ts,
          };
        }
      }

      let nextStreamRules = state.streamRules;
      if (streamRuleUpdates.length > 0) {
        nextStreamRules = { ...state.streamRules };
        for (const ru of streamRuleUpdates) {
          const existingRule = nextStreamRules[ru.ruleId];
          if (!existingRule || !ru.rootPath) continue;
          nextStreamRules[ru.ruleId] = {
            ...existingRule,
            rootPath: ru.rootPath,
          };
        }
      }

      return {
        ...state,
        items: nextItems,
        streamRules: nextStreamRules,
      };
    }

    default:
      return state;
  }
}
