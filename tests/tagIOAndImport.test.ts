import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogStore } from '../server/store/catalogStore.js';
import type { ContentItem } from '../src/types/catalog.js';
import {
  computeTagImportDiff,
  exportChannelToTsv,
  parseAndDiffTsv,
  parseCsvOrTsvForTagImport,
} from '../src/utils/tsvTagIO.js';

function makeItem(id: string, name: string, tags: Record<string, string[]>): ContentItem {
  return {
    id,
    channelId: 'ch-1',
    displayName: name,
    filePath: `\\\\Server\\Lib\\${name}.rfa`,
    fileExtension: 'rfa',
    fileSize: 2048,
    fileModifiedAt: '2026-01-01T00:00:00Z',
    itemType: 'file',
    thumbnailId: null,
    thumbnailSource: 'fallback',
    thumbnailNeedsReview: true,
    status: 'valid',
    isFlagged: false,
    tags,
    metadata: {},
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('Tag IO (.tsv Round-Trip) & Filename-Based Tag Import', () => {
  it('exports TSV, detects new key + pipe-separated multi-values in diff preview, and updates database cleanly', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-tagio-'));
    const store = new CatalogStore({ configDir: path.join(tmp, 'cfg') });
    store.initializeOrConnect(path.join(tmp, 'cat'), true);
    store.appendOp('CHANNEL_UPSERT', {
      channel: {
        id: 'ch-1',
        title: 'Families',
        description: '',
        cardColor: '#2774AE',
        cardImageThumbId: null,
        groupIds: [],
        keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
        tagOrder: [],
        hiddenTagKeys: [],
      },
    });

    const i1 = makeItem('id-1', 'Chair_Task', { Category: ['Furniture'] });
    const i2 = makeItem('id-2', 'Door_Single', { Category: ['Doors'] });
    store.appendOp('ITEMS_UPSERT', { items: [i1, i2] });

    const tsv = exportChannelToTsv(Object.values(store.getState().items));
    const lines = tsv.split('\n');
    expect(lines[0]).toBe('Id\tFilepath\tName\tCategory');

    // Add a new column "CSI" with pipe-separated multi-values on id-1
    const editedTsv = [
      `${lines[0]}\tCSI`,
      `${lines[1]}\t12 50 00|Furniture`,
      `${lines[2]}\t08 11 00`,
    ].join('\n');

    const diff = parseAndDiffTsv(editedTsv, Object.values(store.getState().items));
    expect(diff.newKeys).toEqual(['CSI']);
    expect(diff.matchedCount).toBe(2);
    expect(diff.addedTagCount).toBe(3);

    store.appendOp('TAGS_BULK_APPLY', {
      updates: diff.changes.map((c) => ({ itemId: c.itemId, tags: c.nextTags })),
    });

    const updated1 = store.getState().items['id-1'];
    expect(updated1.tags['CSI']).toEqual(['12 50 00', 'Furniture']);

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('performs filename-based Tag Import in both Append and Purge & Replace modes', () => {
    const targetItems = [
      makeItem('t-1', 'Chair_Task', { Version: ['2025'], OldTag: ['Legacy'] }),
      makeItem('t-2', 'Unmatched_Desk', { Version: ['2025'] }),
    ];

    const csvText = [
      'Filename,Category,Manufacturer',
      'Chair_Task.rfa,Furniture|Seating,Steelcase',
    ].join('\n');

    const records = parseCsvOrTsvForTagImport(csvText);
    const appendPreview = computeTagImportDiff(records, targetItems, 'append');
    expect(appendPreview.matchedCount).toBe(1);
    expect(appendPreview.unmatchedCount).toBe(1);
    expect(appendPreview.changes[0].nextTags['OldTag']).toEqual(['Legacy']);
    expect(appendPreview.changes[0].nextTags['Category']).toEqual(['Furniture', 'Seating']);

    const replacePreview = computeTagImportDiff(records, targetItems, 'replace');
    expect(replacePreview.changes[0].nextTags['OldTag']).toBeUndefined();
    expect(replacePreview.changes[0].nextTags['Manufacturer']).toEqual(['Steelcase']);
    expect(replacePreview.removedTagCount).toBe(2);
  });
});
