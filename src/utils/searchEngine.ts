import type { CatalogState, ContentItem } from '../types/catalog';

export type SortField = 'name' | 'modified' | 'ext' | 'version' | 'flagged';
export type SortDirection = 'asc' | 'desc';

export interface SearchQueryOptions {
  query?: string;
  channelId?: string | null;
  groupId?: string | null;
  tagFilters?: Record<string, string[]>;
  tagMatchMode?: Record<string, 'OR' | 'AND'>;
  onlyFlagged?: boolean;
  onlyBroken?: boolean;
  onlyNeedsThumb?: boolean;
  sortBy?: SortField;
  sortDir?: SortDirection;
}

export class CatalogSearchEngine {
  private tokenIndex = new Map<string, Set<string>>();
  private itemsById: Record<string, ContentItem> = {};
  private searchableTextById = new Map<string, string>();
  private channelToGroupIds = new Map<string, Set<string>>();

  public rebuild(catalog: CatalogState): void {
    this.tokenIndex.clear();
    this.searchableTextById.clear();
    this.channelToGroupIds.clear();
    this.itemsById = catalog.items;

    for (const ch of Object.values(catalog.channels)) {
      this.channelToGroupIds.set(ch.id, new Set(ch.groupIds));
    }

    for (const item of Object.values(catalog.items)) {
      const parts: string[] = [
        item.displayName,
        item.filePath,
        item.fileExtension,
        item.metadata.revitVersion ?? '',
        item.metadata.revitFamily ?? '',
        item.metadata.revitType ?? '',
        item.metadata.revitSheetNumber ?? '',
        item.metadata.revitSheetName ?? '',
        item.metadata.dwgVersion ?? '',
        item.metadata.skpVersion ?? '',
        item.metadata.rhinoVersion ?? '',
      ];
      for (const [k, vals] of Object.entries(item.tags)) {
        parts.push(k);
        for (const v of vals) parts.push(v);
      }

      const fullLower = parts.join(' ').toLowerCase();
      this.searchableTextById.set(item.id, fullLower);

      const tokens = tokenize(fullLower);
      for (const tok of tokens) {
        let bucket = this.tokenIndex.get(tok);
        if (!bucket) {
          bucket = new Set();
          this.tokenIndex.set(tok, bucket);
        }
        bucket.add(item.id);
        // Add 3+ char prefixes for rapid prefix hits
        if (tok.length > 3) {
          for (let len = 3; len < Math.min(tok.length, 10); len++) {
            const pref = tok.slice(0, len);
            let pBucket = this.tokenIndex.get(pref);
            if (!pBucket) {
              pBucket = new Set();
              this.tokenIndex.set(pref, pBucket);
            }
            pBucket.add(item.id);
          }
        }
      }
    }
  }

  public search(opts: SearchQueryOptions): ContentItem[] {
    let candidateIds: Set<string> | null = null;
    const rawQuery = (opts.query ?? '').trim().toLowerCase();

    if (rawQuery) {
      const qTokens = tokenize(rawQuery);
      for (const qTok of qTokens) {
        const directHits = this.tokenIndex.get(qTok);
        if (directHits && directHits.size > 0) {
          if (candidateIds === null) {
            candidateIds = new Set(directHits);
          } else {
            const next = new Set<string>();
            for (const id of candidateIds) {
              if (directHits.has(id)) next.add(id);
            }
            candidateIds = next;
          }
        } else {
          // Substring fallback (e.g. searching "SD0171" or ".rvt" mid-token)
          const subHits = new Set<string>();
          const pool = candidateIds ?? Object.keys(this.itemsById);
          for (const id of pool) {
            const hay = this.searchableTextById.get(id);
            if (hay && hay.includes(qTok)) subHits.add(id);
          }
          candidateIds = subHits;
        }
        if (candidateIds.size === 0) break;
      }

      // Also ensure exact multi-word/punctuation substring tokens match
      if (candidateIds && candidateIds.size > 0 && rawQuery.length >= 2) {
        const terms = rawQuery.split(/\s+/).filter(Boolean);
        if (terms.some((t) => /[^a-z0-9]/.test(t))) {
          const verified = new Set<string>();
          for (const id of candidateIds) {
            const hay = this.searchableTextById.get(id) ?? '';
            if (terms.every((t) => hay.includes(t))) verified.add(id);
          }
          candidateIds = verified;
        }
      }
    }

    const poolItems: ContentItem[] = candidateIds
      ? Array.from(candidateIds, (id) => this.itemsById[id]).filter(Boolean)
      : Object.values(this.itemsById);

    const tagFilters = opts.tagFilters ?? {};
    const activeFilterEntries = Object.entries(tagFilters).filter(([, vals]) => vals.length > 0);
    const matchModes = opts.tagMatchMode ?? {};

    const results: ContentItem[] = [];
    for (const item of poolItems) {
      if (opts.channelId && item.channelId !== opts.channelId) continue;
      if (opts.groupId) {
        const grpSet = this.channelToGroupIds.get(item.channelId);
        if (!grpSet || !grpSet.has(opts.groupId)) continue;
      }
      if (opts.onlyFlagged && !item.isFlagged) continue;
      if (opts.onlyBroken && item.status !== 'broken_path') continue;
      if (opts.onlyNeedsThumb && item.thumbnailId !== null && !item.thumbnailNeedsReview) continue;

      let passesTags = true;
      for (const [key, requiredVals] of activeFilterEntries) {
        const itemVals = item.tags[key] ?? [];
        const itemLower = new Set(itemVals.map((v) => v.toLowerCase()));
        const mode = matchModes[key] ?? 'OR';
        if (mode === 'AND') {
          if (!requiredVals.every((rv) => itemLower.has(rv.toLowerCase()))) {
            passesTags = false;
            break;
          }
        } else {
          if (!requiredVals.some((rv) => itemLower.has(rv.toLowerCase()))) {
            passesTags = false;
            break;
          }
        }
      }
      if (!passesTags) continue;

      results.push(item);
    }

    return sortItems(results, opts.sortBy ?? 'name', opts.sortDir ?? 'asc');
  }
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

export function sortItems(
  items: ContentItem[],
  sortBy: SortField,
  sortDir: SortDirection
): ContentItem[] {
  const factor = sortDir === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    switch (sortBy) {
      case 'modified':
        return a.fileModifiedAt.localeCompare(b.fileModifiedAt) * factor;
      case 'ext':
        return (
          (a.fileExtension.localeCompare(b.fileExtension) ||
            a.displayName.localeCompare(b.displayName)) * factor
        );
      case 'version': {
        const va =
          a.metadata.revitVersion || a.metadata.dwgVersion || a.metadata.skpVersion || '';
        const vb =
          b.metadata.revitVersion || b.metadata.dwgVersion || b.metadata.skpVersion || '';
        return (va.localeCompare(vb) || a.displayName.localeCompare(b.displayName)) * factor;
      }
      case 'flagged':
        return (
          ((a.isFlagged === b.isFlagged ? 0 : a.isFlagged ? -1 : 1) ||
            a.displayName.localeCompare(b.displayName)) * factor
        );
      case 'name':
      default:
        return a.displayName.localeCompare(b.displayName, undefined, { numeric: true }) * factor;
    }
  });
}

export function collectChannelFacets(
  items: ContentItem[],
  tagOrder: string[],
  hiddenKeys: string[]
): Array<{ key: string; values: Array<{ value: string; count: number }> }> {
  const hiddenSet = new Set(hiddenKeys);
  const keyMap = new Map<string, Map<string, number>>();

  for (const item of items) {
    for (const [key, vals] of Object.entries(item.tags)) {
      if (hiddenSet.has(key)) continue;
      let valCounts = keyMap.get(key);
      if (!valCounts) {
        valCounts = new Map();
        keyMap.set(key, valCounts);
      }
      for (const v of vals) {
        valCounts.set(v, (valCounts.get(v) ?? 0) + 1);
      }
    }
  }

  const orderIdx = new Map(tagOrder.map((k, i) => [k, i]));
  const sortedKeys = Array.from(keyMap.keys()).sort((a, b) => {
    const ia = orderIdx.get(a);
    const ib = orderIdx.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return a.localeCompare(b);
  });

  return sortedKeys.map((key) => {
    const entries = Array.from(keyMap.get(key)!.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    return { key, values: entries };
  });
}
