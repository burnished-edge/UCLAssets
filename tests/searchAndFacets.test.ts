import { describe, expect, it } from 'vitest';
import { createEmptyCatalogState } from '../server/store/stateReducer.js';
import type { ContentItem } from '../src/types/catalog.js';
import { CatalogSearchEngine } from '../src/utils/searchEngine.js';

describe('Cross-Channel Search (<100ms) & Multi-Faceted Filtering', () => {
  it('searches 1,200 items across channels and tags in under 100ms and handles AND/OR facets', () => {
    const catalog = createEmptyCatalogState('bench', 'Benchmark');
    catalog.channelGroups['grp-revit'] = {
      id: 'grp-revit',
      name: 'Revit',
      order: 0,
      createdAt: '2026-01-01T00:00:00Z',
    };
    catalog.channelGroups['grp-cad'] = {
      id: 'grp-cad',
      name: 'AutoCAD',
      order: 1,
      createdAt: '2026-01-01T00:00:00Z',
    };

    for (let c = 0; c < 4; c++) {
      const chId = `ch-${c}`;
      catalog.channels[chId] = {
        id: chId,
        title: `Channel ${c}`,
        description: '',
        cardColor: '#2774AE',
        cardImageThumbId: null,
        groupIds: [c < 2 ? 'grp-revit' : 'grp-cad'],
        keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
        tagOrder: [],
        hiddenTagKeys: [],
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
    }

    const categories = ['Doors', 'Windows', 'Roofing', 'Furniture', 'Lighting'];
    for (let i = 0; i < 1200; i++) {
      const id = `item-${i}`;
      const chId = `ch-${i % 4}`;
      const cat = categories[i % categories.length];
      const isSpecial = i === 777;
      const item: ContentItem = {
        id,
        channelId: chId,
        displayName: isSpecial ? 'B3010.SD0171 - ROOF HATCH' : `Detail_${cat}_${i}`,
        filePath: `\\\\Server\\Lib\\${cat}\\File_${i}.rvt`,
        fileExtension: i % 2 === 0 ? 'rvt' : 'dwg',
        fileSize: 10000 + i,
        fileModifiedAt: '2026-01-01T00:00:00Z',
        itemType: 'file',
        thumbnailId: null,
        thumbnailSource: 'fallback',
        thumbnailNeedsReview: true,
        status: i === 500 ? 'broken_path' : 'valid',
        isFlagged: i % 10 === 0,
        tags: {
          Category: isSpecial ? ['Roofing', 'Exterior'] : [cat],
          'Revit Version': [isSpecial || i % 2 === 0 ? '2020' : '2025'],
        },
        metadata: { revitVersion: isSpecial || i % 2 === 0 ? '2020' : '2025' },
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      catalog.items[id] = item;
    }

    const engine = new CatalogSearchEngine();
    engine.rebuild(catalog);

    const t0 = performance.now();
    const hits = engine.search({ query: 'roof hatch 2020' });
    const elapsedMs = performance.now() - t0;

    expect(hits.length).toBe(1);
    expect(hits[0].id).toBe('item-777');
    expect(elapsedMs).toBeLessThan(100);

    // Channel Group scoped search
    const revitGroupHits = engine.search({ groupId: 'grp-revit', tagFilters: { Category: ['Doors'] } });
    expect(revitGroupHits.every((i) => i.channelId === 'ch-0' || i.channelId === 'ch-1')).toBe(true);

    // Intra-key OR vs AND toggle
    const orHits = engine.search({
      tagFilters: { Category: ['Roofing', 'Exterior'] },
      tagMatchMode: { Category: 'OR' },
    });
    const andHits = engine.search({
      tagFilters: { Category: ['Roofing', 'Exterior'] },
      tagMatchMode: { Category: 'AND' },
    });
    expect(orHits.length).toBeGreaterThan(1);
    expect(andHits.length).toBe(1);
    expect(andHits[0].id).toBe('item-777');
  });
});
