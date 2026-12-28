import type { CatalogState, ContentItem } from '../types/catalog.js';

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
  onlyNeedsClassification?: boolean;
  sortBy?: SortField;
  sortDir?: SortDirection;
}

export class CatalogSearchEngine {
  private tokenIndex = new Map<string, Set<string>>();
  private itemsById: Record<string, ContentItem> = {};
  private searchableTextById = new Map<string, string>();
  private channelToGroupIds = new Map<string, Set<string>>();
  private querySynonyms: string[][] = [];
  private synonymLookup = new Map<string, Set<string>>();

  public setQuerySynonyms(groups: string[][]): void {
    this.querySynonyms = [];
    this.synonymLookup.clear();
    for (const rawGrp of groups ?? []) {
      if (!Array.isArray(rawGrp)) continue;
      const cleaned = rawGrp
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean);
      if (cleaned.length < 2) continue;
      this.querySynonyms.push(cleaned);
      for (const entry of cleaned) {
        const keys = new Set<string>([entry, entry.replace(/[^a-z0-9]+/g, '')]);
        for (const k of keys) {
          if (!k) continue;
          let set = this.synonymLookup.get(k);
          if (!set) {
            set = new Set();
            this.synonymLookup.set(k, set);
          }
          for (const alt of cleaned) set.add(alt);
        }
      }
    }
  }

  public getQuerySynonyms(): string[][] {
    return this.querySynonyms;
  }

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
        item.metadata.revitCategory ?? '',
        item.metadata.revitRawCategory ?? '',
        item.metadata.revitManufacturer ?? '',
        item.metadata.revitModel ?? '',
        item.metadata.revitDescription ?? '',
        item.metadata.revitHostType ?? '',
        item.metadata.revitAssemblyCode ?? '',
        item.metadata.revitKeynote ?? '',
        item.metadata.revitOmniClass ?? '',
        ...(item.metadata.revitTypes ?? []),
        item.metadata.extractedText ?? '',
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

  private getTokenMatchesWithSynonyms(qTok: string, pool: Iterable<string> | null): Set<string> {
    const variants = new Set<string>([qTok]);
    const synSet = this.synonymLookup.get(qTok);
    if (synSet) {
      for (const alt of synSet) variants.add(alt);
    }

    const hits = new Set<string>();
    const addId = (id: string) => {
      if (pool === null || (pool instanceof Set && pool.has(id))) {
        hits.add(id);
      } else if (!(pool instanceof Set)) {
        hits.add(id);
      }
    };

    for (const v of variants) {
      const vClean = v.trim().toLowerCase();
      if (!vClean) continue;
      const vTokens = tokenize(vClean);
      if (vTokens.length === 1) {
        const direct = this.tokenIndex.get(vTokens[0]);
        if (direct && direct.size > 0) {
          for (const id of direct) addId(id);
        } else {
          // Substring fallback (e.g. "SD0171" or short acronyms)
          const iter = pool ?? Object.keys(this.itemsById);
          for (const id of iter) {
            const hay = this.searchableTextById.get(id);
            if (hay && hay.includes(vTokens[0])) hits.add(id);
          }
        }
      } else if (vTokens.length > 1) {
        const iter = pool ?? Object.keys(this.itemsById);
        for (const id of iter) {
          const hay = this.searchableTextById.get(id);
          if (hay && hay.includes(vClean)) hits.add(id);
        }
      }
    }

    // If pool wasn't null and we iterated an array fallback, keep strictly within pool
    if (pool instanceof Set) {
      for (const id of Array.from(hits)) {
        if (!pool.has(id)) hits.delete(id);
      }
    }
    return hits;
  }

  public search(opts: SearchQueryOptions): ContentItem[] {
    let candidateIds: Set<string> | null = null;
    const rawQuery = (opts.query ?? '').trim().toLowerCase();

    if (rawQuery) {
      const qTerms = rawQuery.split(/\s+/).filter(Boolean);
      for (const rawTerm of qTerms) {
        const normNoPunct = rawTerm.replace(/[^a-z0-9]+/g, '');
        const hasSyn = this.synonymLookup.has(rawTerm) || this.synonymLookup.has(normNoPunct);
        if (hasSyn) {
          const lookupKey = this.synonymLookup.has(rawTerm) ? rawTerm : normNoPunct;
          candidateIds = this.getTokenMatchesWithSynonyms(lookupKey, candidateIds);
        } else {
          const subTokens = tokenize(rawTerm);
          for (const qTok of subTokens) {
            candidateIds = this.getTokenMatchesWithSynonyms(qTok, candidateIds);
            if (candidateIds.size === 0) break;
          }
          // Preserve exact punctuation check for literal non-synonym terms like "A5.02" or ".rvt"
          if (candidateIds && candidateIds.size > 0 && /[^a-z0-9]/.test(rawTerm)) {
            const verified = new Set<string>();
            for (const id of candidateIds) {
              const hay = this.searchableTextById.get(id) ?? '';
              if (hay.includes(rawTerm)) verified.add(id);
            }
            candidateIds = verified;
          }
        }
        if (candidateIds && candidateIds.size === 0) break;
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
      if (opts.onlyNeedsClassification && !item.metadata.needsClassification) continue;

      let passesTags = true;
      for (const [key, requiredVals] of activeFilterEntries) {
        const itemValsLower = (item.tags[key] ?? []).map((v) => v.toLowerCase());
        const mode = matchModes[key] ?? 'OR';
        if (mode === 'AND') {
          if (
            !requiredVals.every((rv) => {
              const rvLow = rv.toLowerCase();
              return itemValsLower.some((iv) => iv === rvLow || iv.startsWith(`${rvLow} > `));
            })
          ) {
            passesTags = false;
            break;
          }
        } else {
          if (
            !requiredVals.some((rv) => {
              const rvLow = rv.toLowerCase();
              return itemValsLower.some((iv) => iv === rvLow || iv.startsWith(`${rvLow} > `));
            })
          ) {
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
      .sort((a, b) =>
        a.value.localeCompare(b.value, undefined, { numeric: true, sensitivity: 'base' })
      );
    return { key, values: entries };
  });
}
