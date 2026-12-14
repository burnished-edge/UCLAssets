import type { ContentItem } from '../types/catalog';

export interface TsvItemDiff {
  itemId: string;
  displayName: string;
  added: Array<{ key: string; value: string }>;
  removed: Array<{ key: string; value: string }>;
  nextTags: Record<string, string[]>;
}

export interface TsvDiffPreview {
  totalRows: number;
  matchedCount: number;
  unmatchedRowIndices: number[];
  newKeys: string[];
  addedTagCount: number;
  removedTagCount: number;
  changes: TsvItemDiff[];
}

export interface TagImportSourceRecord {
  filename: string;
  tags: Record<string, string[]>;
}

export interface TagImportPreview {
  mode: 'append' | 'replace';
  matchedCount: number;
  unmatchedCount: number;
  addedTagCount: number;
  removedTagCount: number;
  changes: TsvItemDiff[];
}

function cleanCell(v: string): string {
  return v.replace(/[\t\r\n]+/g, ' ').trim();
}

export function exportChannelToTsv(items: ContentItem[], tagOrder: string[] = []): string {
  const keySet = new Set<string>();
  for (const item of items) {
    for (const k of Object.keys(item.tags)) {
      keySet.add(k);
    }
  }
  const orderIdx = new Map(tagOrder.map((k, i) => [k, i]));
  const sortedKeys = Array.from(keySet).sort((a, b) => {
    const ia = orderIdx.get(a);
    const ib = orderIdx.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return a.localeCompare(b);
  });

  const header = ['Id', 'Filepath', 'Name', ...sortedKeys.map(cleanCell)].join('\t');
  const rows = items.map((item) => {
    const baseCols = [
      cleanCell(item.id),
      cleanCell(item.filePath),
      cleanCell(item.displayName),
    ];
    const tagCols = sortedKeys.map((k) => {
      const vals = item.tags[k] ?? [];
      return vals.map((v) => cleanCell(v).replace(/\|/g, '/')).join('|');
    });
    return [...baseCols, ...tagCols].join('\t');
  });

  return [header, ...rows].join('\n');
}

export function parseDelimitedText(text: string, delimiter?: '\t' | ','): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const delim = delimiter ?? (lines[0].includes('\t') ? '\t' : ',');

  if (delim === '\t') {
    return lines.map((line) => line.split('\t').map((c) => c.trim()));
  }

  // RFC-4180 minimal CSV line parser
  return lines.map((line) => {
    const cols: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cols.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur.trim());
    return cols;
  });
}

function diffTagMaps(
  oldTags: Record<string, string[]>,
  nextTags: Record<string, string[]>
): { added: Array<{ key: string; value: string }>; removed: Array<{ key: string; value: string }> } {
  const added: Array<{ key: string; value: string }> = [];
  const removed: Array<{ key: string; value: string }> = [];
  const allKeys = new Set([...Object.keys(oldTags), ...Object.keys(nextTags)]);

  for (const key of allKeys) {
    const prevVals = oldTags[key] ?? [];
    const currVals = nextTags[key] ?? [];
    const prevLower = new Set(prevVals.map((v) => v.toLowerCase()));
    const currLower = new Set(currVals.map((v) => v.toLowerCase()));

    for (const v of currVals) {
      if (!prevLower.has(v.toLowerCase())) added.push({ key, value: v });
    }
    for (const v of prevVals) {
      if (!currLower.has(v.toLowerCase())) removed.push({ key, value: v });
    }
  }
  return { added, removed };
}

export function parseAndDiffTsv(tsvText: string, channelItems: ContentItem[]): TsvDiffPreview {
  const table = parseDelimitedText(tsvText, '\t');
  if (table.length < 2) {
    return {
      totalRows: 0,
      matchedCount: 0,
      unmatchedRowIndices: [],
      newKeys: [],
      addedTagCount: 0,
      removedTagCount: 0,
      changes: [],
    };
  }

  const header = table[0];
  if (
    header.length < 3 ||
    header[0].toLowerCase() !== 'id' ||
    header[1].toLowerCase() !== 'filepath' ||
    header[2].toLowerCase() !== 'name'
  ) {
    throw new Error('Invalid Tag IO TSV format: Columns A–C must be Id, Filepath, Name.');
  }

  const tagKeys = header.slice(3).map((k) => k.trim());
  const existingKeys = new Set<string>();
  const byId = new Map<string, ContentItem>();
  const byPath = new Map<string, ContentItem>();
  for (const item of channelItems) {
    byId.set(item.id, item);
    byPath.set(item.filePath.trim().toLowerCase(), item);
    for (const k of Object.keys(item.tags)) existingKeys.add(k);
  }

  const newKeys = tagKeys.filter((k) => k && !existingKeys.has(k));
  const unmatchedRowIndices: number[] = [];
  const changes: TsvItemDiff[] = [];
  let matchedCount = 0;
  let addedTagCount = 0;
  let removedTagCount = 0;

  for (let r = 1; r < table.length; r++) {
    const row = table[r];
    const idCol = row[0] ?? '';
    const pathCol = (row[1] ?? '').trim().toLowerCase();
    const item = byId.get(idCol) ?? byPath.get(pathCol);
    if (!item) {
      unmatchedRowIndices.push(r + 1);
      continue;
    }
    matchedCount++;

    const nextTags: Record<string, string[]> = {};
    // Preserve any keys on item that were NOT columns in the TSV? In Tag IO full round-trip, columns D+ represent all exported keys; preserve unexported keys only if any existed outside TSV, or replace keys present in TSV + keep unmentioned? Wait: if a user deletes a column in TSV, usually they intend to keep or clear? Standard AVAIL Tag IO treats Columns D+ as the Channel's tag schema! Let's still keep keys not in header only if empty? Actually replacing the item's tag map from TSV columns D+ makes column deletion/editing predictable!
    for (let c = 0; c < tagKeys.length; c++) {
      const key = tagKeys[c];
      if (!key) continue;
      const cell = row[3 + c] ?? '';
      if (!cell) continue;
      const vals = cell
        .split('|')
        .map((v) => v.trim())
        .filter(Boolean);
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const v of vals) {
        const low = v.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          deduped.push(v);
        }
      }
      if (deduped.length > 0) {
        nextTags[key] = deduped;
      }
    }

    const { added, removed } = diffTagMaps(item.tags, nextTags);
    if (added.length > 0 || removed.length > 0) {
      addedTagCount += added.length;
      removedTagCount += removed.length;
      changes.push({
        itemId: item.id,
        displayName: item.displayName,
        added,
        removed,
        nextTags,
      });
    }
  }

  return {
    totalRows: table.length - 1,
    matchedCount,
    unmatchedRowIndices,
    newKeys,
    addedTagCount,
    removedTagCount,
    changes,
  };
}

export function extractFilenameKey(filePathOrName: string): string {
  const parts = filePathOrName.trim().split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

export function extractStemKey(filePathOrName: string): string {
  const base = extractFilenameKey(filePathOrName);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function parseCsvOrTsvForTagImport(text: string): TagImportSourceRecord[] {
  const table = parseDelimitedText(text);
  if (table.length < 2) return [];
  const header = table[0];
  const fnColIdx = header.findIndex((h) =>
    /^(filename|file\s*name|name|file)$/i.test(h.trim())
  );
  if (fnColIdx === -1) {
    throw new Error('Source CSV/TSV must include a "Filename" (or "Name") column.');
  }

  const records: TagImportSourceRecord[] = [];
  for (let r = 1; r < table.length; r++) {
    const row = table[r];
    const filename = (row[fnColIdx] ?? '').trim();
    if (!filename) continue;
    const tags: Record<string, string[]> = {};
    for (let c = 0; c < header.length; c++) {
      if (c === fnColIdx) continue;
      const key = header[c].trim();
      if (!key || /^(id|filepath)$/i.test(key)) continue;
      const cell = row[c] ?? '';
      if (!cell) continue;
      const vals = cell
        .split('|')
        .map((v) => v.trim())
        .filter(Boolean);
      if (vals.length > 0) tags[key] = vals;
    }
    records.push({ filename, tags });
  }
  return records;
}

export function computeTagImportDiff(
  sourceRecords: TagImportSourceRecord[],
  targetItems: ContentItem[],
  mode: 'append' | 'replace'
): TagImportPreview {
  const byExactName = new Map<string, Record<string, string[]>>();
  const byStem = new Map<string, Record<string, string[]>>();

  for (const rec of sourceRecords) {
    const exact = extractFilenameKey(rec.filename);
    const stem = extractStemKey(rec.filename);
    if (exact && !byExactName.has(exact)) byExactName.set(exact, rec.tags);
    if (stem && !byStem.has(stem)) byStem.set(stem, rec.tags);
  }

  let matchedCount = 0;
  let unmatchedCount = 0;
  let addedTagCount = 0;
  let removedTagCount = 0;
  const changes: TsvItemDiff[] = [];

  for (const item of targetItems) {
    const exact = extractFilenameKey(item.filePath);
    const stem = extractStemKey(item.filePath);
    const srcTags = byExactName.get(exact) ?? byStem.get(stem);
    if (!srcTags) {
      unmatchedCount++;
      continue;
    }
    matchedCount++;

    const nextTags: Record<string, string[]> = {};
    if (mode === 'append') {
      for (const [k, vals] of Object.entries(item.tags)) {
        nextTags[k] = [...vals];
      }
      for (const [k, vals] of Object.entries(srcTags)) {
        const cur = nextTags[k] ?? [];
        const seen = new Set(cur.map((v) => v.toLowerCase()));
        for (const v of vals) {
          if (!seen.has(v.toLowerCase())) {
            seen.add(v.toLowerCase());
            cur.push(v);
          }
        }
        if (cur.length > 0) nextTags[k] = cur;
      }
    } else {
      for (const [k, vals] of Object.entries(srcTags)) {
        nextTags[k] = [...vals];
      }
    }

    const { added, removed } = diffTagMaps(item.tags, nextTags);
    if (added.length > 0 || removed.length > 0) {
      addedTagCount += added.length;
      removedTagCount += removed.length;
      changes.push({
        itemId: item.id,
        displayName: item.displayName,
        added,
        removed,
        nextTags,
      });
    }
  }

  return {
    mode,
    matchedCount,
    unmatchedCount,
    addedTagCount,
    removedTagCount,
    changes,
  };
}
