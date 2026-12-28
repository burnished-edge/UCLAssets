import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isSystemFamilyRvt,
  normalizeRevitCategory,
  REVIT_CATEGORY_NORM_VERSION,
} from '../server/parsers/revitCategoryNormalizer.js';
import { CatalogStore, normalizeItemRevitCategoryInPlace } from '../server/store/catalogStore.js';
import { getSortedChannels } from '../src/store/useAppStore.js';
import type { CatalogState, Channel, ContentItem } from '../src/types/catalog.js';
import { CatalogSearchEngine, collectChannelFacets } from '../src/utils/searchEngine.js';

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function makeItem(overrides: Partial<ContentItem> & { id: string; channelId: string }): ContentItem {
  const now = '2026-12-01T00:00:00.000Z';
  return {
    displayName: overrides.id,
    filePath: `/lib/${overrides.id}.rfa`,
    fileExtension: 'rfa',
    fileSize: 1024,
    fileModifiedAt: now,
    itemType: 'file',
    thumbnailId: null,
    thumbnailSource: 'fallback',
    thumbnailNeedsReview: false,
    status: 'valid',
    isFlagged: false,
    tags: {},
    metadata: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeChannel(overrides: Partial<Channel> & { id: string; title: string }): Channel {
  const now = '2026-12-01T00:00:00.000Z';
  return {
    description: '',
    cardColor: '#2774AE',
    cardImageThumbId: null,
    groupIds: [],
    keyCardConfig: { enabled: false, layout: 'grid', keys: [], treeDepthByKey: {}, valueOverrides: {} },
    tagOrder: [],
    hiddenTagKeys: [],
    autoTagProfile: 'families',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('normalizeRevitCategory & isSystemFamilyRvt', () => {
  it('maps tag categories hierarchically under Annotation Symbols > Tags', () => {
    expect(normalizeRevitCategory('Door Tags', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Tags > Door Tags'
    );
    expect(normalizeRevitCategory('Door Tag', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Tags > Door Tags'
    );
    expect(normalizeRevitCategory('Electrical Fixture Tags', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Tags > Electrical Fixture Tags'
    );
    expect(normalizeRevitCategory('door tags', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Tags > Door Tags'
    );
  });

  it('maps annotation symbols, heads, and marks hierarchically', () => {
    expect(normalizeRevitCategory('Callout Heads', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Callout Heads'
    );
    expect(normalizeRevitCategory('Section Marks', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Section Marks'
    );
    expect(normalizeRevitCategory('Generic Annotations', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Generic Annotations'
    );
    expect(normalizeRevitCategory('Level Head', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Level Heads'
    );
    expect(normalizeRevitCategory('View Title', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > View Titles'
    );
    expect(normalizeRevitCategory('Spot Elevation Symbols', { fileExtension: 'rfa' })).toBe(
      'Annotation Symbols > Spot Symbols'
    );
  });

  it('keeps Title Blocks as its own top-level category', () => {
    expect(normalizeRevitCategory('Titleblocks', { fileExtension: 'rfa' })).toBe('Title Blocks');
    expect(normalizeRevitCategory('Title Blocks', { fileExtension: 'rfa' })).toBe('Title Blocks');
  });

  it('maps Railings, Curtain Panels, and Structural Rebar subcategories', () => {
    expect(normalizeRevitCategory('Balusters', { fileExtension: 'rfa' })).toBe(
      'Railings > Balusters'
    );
    expect(normalizeRevitCategory('Railing Supports', { fileExtension: 'rfa' })).toBe(
      'Railings > Supports'
    );
    expect(normalizeRevitCategory('Curtain Wall Panels', { fileExtension: 'rfa' })).toBe(
      'Curtain Panels > Curtain Wall Panels'
    );
    expect(normalizeRevitCategory('Structural Rebar Shapes', { fileExtension: 'rfa' })).toBe(
      'Structural Rebar > Structural Rebar Shapes'
    );
    expect(normalizeRevitCategory('Structural Rebar Couplers', { fileExtension: 'rfa' })).toBe(
      'Structural Rebar Couplers'
    );
  });

  it('normalizes canonical model categories and gates non-family extensions', () => {
    expect(normalizeRevitCategory('furniture system', { fileExtension: 'rfa' })).toBe(
      'Furniture Systems'
    );
    expect(normalizeRevitCategory('Doors', { fileExtension: 'rfa' })).toBe('Doors');
    expect(normalizeRevitCategory('Doors', { fileExtension: 'dwg' })).toBeUndefined();
    expect(normalizeRevitCategory('Doors', { fileExtension: 'pdf' })).toBeUndefined();
  });

  it('detects System Families for .rvt files by folder or filename and excludes regular .rvt projects', () => {
    expect(isSystemFamilyRvt('C:/Lib/System Families/Wall Types.rvt')).toBe(true);
    expect(isSystemFamilyRvt('C:/Lib/Templates/All System Family Library.rvt')).toBe(true);
    expect(isSystemFamilyRvt('C:/Projects/School_Main.rvt')).toBe(false);
    expect(
      normalizeRevitCategory('Walls', {
        fileExtension: 'rvt',
        filePath: 'C:/Lib/System Families/Walls.rvt',
      })
    ).toBe('System Families');
    expect(
      normalizeRevitCategory('Doors', {
        fileExtension: 'rvt',
        filePath: 'C:/Projects/Hospital.rvt',
      })
    ).toBeUndefined();
  });
});

describe('Natural alphabetical facets & hierarchical search', () => {
  it('sorts facet values naturally A-Z regardless of count', () => {
    const items: ContentItem[] = [
      makeItem({ id: 'a', channelId: 'c1', tags: { Ver: ['2025', 'Zeta', 'Alpha 10', 'Alpha 2'] } }),
      makeItem({ id: 'b', channelId: 'c1', tags: { Ver: ['Zeta'] } }),
      makeItem({ id: 'c', channelId: 'c1', tags: { Ver: ['Zeta'] } }),
    ];
    const facets = collectChannelFacets(items, [], []);
    expect(facets[0].values.map((v) => v.value)).toEqual([
      '2025',
      'Alpha 2',
      'Alpha 10',
      'Zeta',
    ]);
  });

  it('matches descendant hierarchical tags when filtering by parent prefix in CatalogSearchEngine', () => {
    const ch = makeChannel({ id: 'c1', title: 'Families' });
    const items: Record<string, ContentItem> = {
      i1: makeItem({
        id: 'i1',
        channelId: 'c1',
        tags: { 'Revit Category': ['Annotation Symbols > Tags > Door Tags'] },
        metadata: { revitCategory: 'Annotation Symbols > Tags > Door Tags', revitRawCategory: 'Door Tags' },
      }),
      i2: makeItem({
        id: 'i2',
        channelId: 'c1',
        tags: { 'Revit Category': ['Annotation Symbols > Callout Heads'] },
      }),
      i3: makeItem({
        id: 'i3',
        channelId: 'c1',
        tags: { 'Revit Category': ['Doors'] },
      }),
    };
    const eng = new CatalogSearchEngine();
    eng.rebuild({
      schemaVersion: 2,
      catalogId: 't',
      catalogName: 'T',
      channels: { c1: ch },
      channelGroups: {},
      items,
      comments: {},
      palettes: {},
      relatedCategories: [],
      relatedLinks: {},
      streamRules: {},
    });

    expect(
      eng.search({ channelId: 'c1', tagFilters: { 'Revit Category': ['Annotation Symbols'] } }).map((i) => i.id).sort()
    ).toEqual(['i1', 'i2']);
    expect(
      eng.search({ channelId: 'c1', tagFilters: { 'Revit Category': ['Annotation Symbols > Tags'] } }).map((i) => i.id)
    ).toEqual(['i1']);
    expect(
      eng.search({ channelId: 'c1', query: 'door tags' }).map((i) => i.id)
    ).toEqual(['i1']);
  });
});

describe('Established-library migration & hierarchical Key Cards in CatalogStore', () => {
  it('migrates legacy v2 catalog items, respects suppressedAutoTags, and aggregates hierarchical Key Cards', () => {
    const cfgDir = makeTmpDir('uclassets-cfg-');
    const catDir = makeTmpDir('uclassets-cat-');
    const store = new CatalogStore(cfgDir);
    store.initializeOrConnect(catDir, true, 'Migration Test');

    const ch = makeChannel({
      id: 'ch1',
      title: 'Revit Families',
      keyCardConfig: {
        enabled: true,
        layout: 'grid',
        keys: ['Revit Category'],
        treeDepthByKey: { 'Revit Category': 3 },
        valueOverrides: {},
      },
    });
    store.appendOp('CHANNEL_UPSERT', { channel: ch });
    store.appendOp('ITEMS_UPSERT', {
      items: [
        makeItem({
          id: 'tag-door',
          channelId: 'ch1',
          filePath: path.join(catDir, 'Door Tag.rfa'),
          tags: { 'Revit Category': ['Door Tags'] },
          autoAppliedTags: { 'Revit Category': ['Door Tags'] },
          metadata: { revitCategory: 'Door Tags' },
        }),
        makeItem({
          id: 'tag-win',
          channelId: 'ch1',
          filePath: path.join(catDir, 'Window Tag.rfa'),
          tags: { 'Revit Category': ['Window Tags', 'Door Tags'] },
          autoAppliedTags: { 'Revit Category': ['Window Tags', 'Door Tags'] },
          metadata: { revitCategory: 'Window Tags' },
        }),
        makeItem({
          id: 'sys-fam',
          channelId: 'ch1',
          fileExtension: 'rvt',
          filePath: path.join(catDir, 'System Families', 'Wall Pack.rvt'),
          tags: {},
          metadata: {},
        }),
        makeItem({
          id: 'proj-rvt',
          channelId: 'ch1',
          fileExtension: 'rvt',
          filePath: path.join(catDir, 'Office.rvt'),
          tags: { 'Revit Category': ['Walls'] },
          autoAppliedTags: { 'Revit Category': ['Walls'] },
          metadata: { revitCategory: 'Walls' },
        }),
        makeItem({
          id: 'suppressed-sf',
          channelId: 'ch1',
          fileExtension: 'rvt',
          filePath: path.join(catDir, 'System Families', 'Hidden.rvt'),
          suppressedAutoTags: { 'Revit Category': ['System Families'] },
          tags: {},
          metadata: {},
        }),
      ],
    });
    store.compact(true);

    // Simulate legacy un-migrated manifest (revitCategoryNormVersion: 0) with updated mtime
    const manifestPath = path.join(catDir, 'manifest.json');
    const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifestObj.revitCategoryNormVersion = 0;
    fs.writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(manifestPath, future, future);

    // Reopen store with fresh cache — should auto-migrate once and stamp revitCategoryNormVersion = 1
    const reopenedCfgDir = makeTmpDir('uclassets-cfg-reopen-');
    const reopened = new CatalogStore(reopenedCfgDir);
    reopened.initializeOrConnect(catDir, false);
    const updatedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(updatedManifest.revitCategoryNormVersion).toBe(REVIT_CATEGORY_NORM_VERSION);

    const doorRes = reopened.queryItems({
      channelId: 'ch1',
      tagFilters: { 'Revit Category': ['Annotation Symbols'] },
      includeKeyCards: true,
      keyCardKey: 'Revit Category',
      keyCardPrefix: '',
    });
    // Both tag-door and tag-win match Annotation Symbols (and tag-win isn't double counted!)
    expect(doorRes.totalMatched).toBe(2);

    const lvl1 = reopened.queryItems({
      channelId: 'ch1',
      includeKeyCards: true,
      keyCardKey: 'Revit Category',
      keyCardPrefix: '',
    });
    expect(lvl1.keyCardStats).toEqual([
      { value: 'Annotation Symbols', label: 'Annotation Symbols', count: 2, hasChildren: true },
      { value: 'System Families', label: 'System Families', count: 1, hasChildren: false },
    ]);

    const lvl2 = reopened.queryItems({
      channelId: 'ch1',
      tagFilters: { 'Revit Category': ['Annotation Symbols'] },
      includeKeyCards: true,
      keyCardKey: 'Revit Category',
      keyCardPrefix: 'Annotation Symbols',
    });
    expect(lvl2.keyCardStats).toEqual([
      { value: 'Annotation Symbols > Tags', label: 'Tags', count: 2, hasChildren: true },
    ]);

    const lvl3 = reopened.queryItems({
      channelId: 'ch1',
      tagFilters: { 'Revit Category': ['Annotation Symbols > Tags'] },
      includeKeyCards: true,
      keyCardKey: 'Revit Category',
      keyCardPrefix: 'Annotation Symbols > Tags',
    });
    expect(lvl3.keyCardStats).toEqual([
      { value: 'Annotation Symbols > Tags > Door Tags', label: 'Door Tags', count: 2, hasChildren: false },
      { value: 'Annotation Symbols > Tags > Window Tags', label: 'Window Tags', count: 1, hasChildren: false },
    ]);

    const state = reopened.getState();
    expect(state.items['tag-door'].metadata.revitRawCategory).toBe('Door Tags');
    expect(state.items['proj-rvt'].metadata.revitCategory).toBeUndefined();
    expect(state.items['proj-rvt'].tags['Revit Category']).toBeUndefined();
    expect(state.items['suppressed-sf'].tags['Revit Category']).toBeUndefined();
  });

  it('normalizes an already-structured item idempotently', () => {
    const it = makeItem({
      id: 'x',
      channelId: 'c',
      metadata: { revitCategory: 'Annotation Symbols > Tags > Room Tags', revitRawCategory: 'Room Tags' },
      tags: { 'Revit Category': ['Annotation Symbols > Tags > Room Tags'] },
    });
    expect(normalizeItemRevitCategoryInPlace(it)).toBe(false);
  });
});

describe('getSortedChannels', () => {
  const chA = makeChannel({
    id: 'a',
    title: 'Beta 2',
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  const chB = makeChannel({
    id: 'b',
    title: 'Alpha',
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
  });
  const chC = makeChannel({
    id: 'c',
    title: 'Beta 10',
    createdAt: '2026-02-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
  });
  const catalog: CatalogState = {
    schemaVersion: 2,
    catalogId: 't',
    catalogName: 'T',
    channels: { a: chA, b: chB, c: chC },
    channelGroups: {},
    items: {},
    comments: {},
    palettes: {},
    relatedCategories: [],
    relatedLinks: {},
    streamRules: {},
  };
  const stats = {
    a: { itemCount: 50, tagKeys: [], brokenCount: 2, flaggedCount: 1, lastModifiedAt: '2026-12-20T00:00:00.000Z' },
    b: { itemCount: 10, tagKeys: [], brokenCount: 0, flaggedCount: 0, lastModifiedAt: '2026-05-01T00:00:00.000Z' },
    c: { itemCount: 100, tagKeys: [], brokenCount: 5, flaggedCount: 0, lastModifiedAt: '2026-08-01T00:00:00.000Z' },
  };

  it('sorts naturally by name, modified, count, created, and attention', () => {
    expect(getSortedChannels(catalog, null, 'name', 'asc', stats).map((c) => c.id)).toEqual(['b', 'a', 'c']);
    expect(getSortedChannels(catalog, null, 'name', 'desc', stats).map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(getSortedChannels(catalog, null, 'modified', 'desc', stats).map((c) => c.id)).toEqual(['a', 'c', 'b']);
    expect(getSortedChannels(catalog, null, 'count', 'desc', stats).map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(getSortedChannels(catalog, null, 'created', 'desc', stats).map((c) => c.id)).toEqual(['b', 'c', 'a']);
    expect(getSortedChannels(catalog, null, 'attention', 'desc', stats).map((c) => c.id)).toEqual(['c', 'a', 'b']);
  });
});
