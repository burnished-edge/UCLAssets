import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Channel, ContentItem, SnapshotFile } from '../src/types/catalog.js';
import { CatalogStore } from '../server/store/catalogStore.js';
import { createEmptyCatalogState } from '../server/store/stateReducer.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeChannel(id: string, title: string, groupIds: string[] = []): Channel {
  const now = '2026-06-01T00:00:00.000Z';
  return {
    id,
    title,
    description: '',
    cardColor: '#2563EB',
    cardImageThumbId: null,
    groupIds,
    keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
    tagOrder: [],
    hiddenTagKeys: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makeItem(overrides: Partial<ContentItem> & { id: string; channelId: string; displayName: string }): ContentItem {
  const now = '2026-06-01T00:00:00.000Z';
  return {
    filePath: `\\\\Server\\BIM\\${overrides.displayName}.rfa`,
    fileExtension: 'rfa',
    fileSize: 4096,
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

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('V2 Sharded Storage, Local SSD Cache, Lazy Loading & Backend Query Engine', () => {
  it('shards channels and search-text on compact, loads zero channels on manifest open, and lazy-loads per channel', () => {
    const base = makeTempDir('uclassets-sharded-');
    const sharedCat = path.join(base, 'lib', '.uclassets');
    const cfgA = path.join(base, 'cfgA');
    const cfgB = path.join(base, 'cfgB');

    const writer = new CatalogStore({ configDir: cfgA, appRoot: base });
    writer.initializeOrConnect(sharedCat, true, 'Sharded Library');
    expect(writer.getStorageFormat()).toBe('v2_sharded');

    writer.appendOp('CHANNEL_UPSERT', { channel: makeChannel('ch-doors', 'Doors') });
    writer.appendOp('CHANNEL_UPSERT', { channel: makeChannel('ch-walls', 'Walls') });

    writer.appendOp('ITEMS_UPSERT', {
      items: [
        makeItem({
          id: 'door-1',
          channelId: 'ch-doors',
          displayName: 'Flush Wood Door 36x84',
          fileSize: 2048,
          tags: { 'Material / Finish': ['Wood'], 'Revit Version': ['2024'], Condition: ['Fire Rated'] },
          metadata: {
            revitVersion: '2024',
            extractedText: '90-minute fire rated solid core oak door with stainless steel mortise lockset',
            extractedTextSource: 'dynamo_sidecar',
          },
        }),
        makeItem({
          id: 'door-2',
          channelId: 'ch-doors',
          displayName: 'Aluminum Storefront Door',
          fileSize: 8192,
          isFlagged: true,
          tags: { 'Material / Finish': ['Aluminum', 'Glass'], 'Revit Version': ['2025'] },
          metadata: { revitVersion: '2025' },
        }),
        makeItem({
          id: 'wall-1',
          channelId: 'ch-walls',
          displayName: 'CMU Partition Wall 8in',
          fileSize: 1024,
          status: 'broken_path',
          tags: { 'Material / Finish': ['CMU'], 'Revit Version': ['2024'] },
          metadata: {
            revitVersion: '2024',
            extractedText: 'Concrete masonry unit acoustic partition STC 54',
            extractedTextSource: 'pdf_text',
          },
        }),
      ],
    });

    const compactRes = writer.compact(true);
    expect(compactRes.compacted).toBe(true);

    // Verify v2 shard files exist on disk and extractedText is stripped from hot channel shards
    expect(fs.existsSync(path.join(sharedCat, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'snapshot.json'))).toBe(false);
    expect(fs.existsSync(path.join(sharedCat, 'channels', 'ch-doors.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'channels', 'ch-walls.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'search-text', 'ch-doors.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'search-text', 'ch-walls.json'))).toBe(true);

    const rawDoorsShard = JSON.parse(
      fs.readFileSync(path.join(sharedCat, 'channels', 'ch-doors.json'), 'utf8')
    ) as { items: Record<string, ContentItem> };
    expect(rawDoorsShard.items['door-1'].metadata.extractedText).toBeUndefined();
    expect(rawDoorsShard.items['door-1'].metadata.hasExtractedText).toBe(true);

    // Open from a brand-new client (simulating cold startup on another workstation)
    const reader = new CatalogStore({ configDir: cfgB, appRoot: base });
    reader.initializeOrConnect(sharedCat, false);

    // Manifest open loads ZERO channel shards!
    expect(reader.getLoadedChannelIds()).toEqual([]);
    expect(reader.getLoadedSearchTextChannelIds()).toEqual([]);

    const manifest = reader.getManifest();
    expect(manifest.totalItemCount).toBe(3);
    expect(manifest.brokenItemCount).toBe(1);
    expect(manifest.channelStats['ch-doors']?.itemCount).toBe(2);
    expect(manifest.channelStats['ch-doors']?.flaggedCount).toBe(1);
    expect(manifest.channelStats['ch-walls']?.itemCount).toBe(1);
    expect(manifest.channelStats['ch-walls']?.brokenCount).toBe(1);

    // Querying ch-doors WITHOUT a search query loads ONLY ch-doors, NOT ch-walls and NOT search-text!
    const browseDoors = reader.queryItems({
      channelId: 'ch-doors',
      sortBy: 'version',
      sortDir: 'desc',
      includeFacets: true,
      includeKeyCards: true,
      keyCardKey: 'Revit Version',
      includeMatchedIds: true,
      offset: 0,
      limit: 1,
    });
    expect(reader.getLoadedChannelIds()).toEqual(['ch-doors']);
    expect(reader.getLoadedSearchTextChannelIds()).toEqual([]);
    expect(browseDoors.totalMatched).toBe(2);
    expect(browseDoors.channelTotal).toBe(2);
    expect(browseDoors.items.length).toBe(1);
    expect(browseDoors.items[0].id).toBe('door-2'); // newest version first (2025 > 2024)
    expect(browseDoors.hasMore).toBe(true);
    expect(browseDoors.matchedIds).toEqual(['door-2', 'door-1']);
    expect(browseDoors.facets?.some((f) => f.key === 'Material / Finish')).toBe(true);
    expect(browseDoors.keyCardStats).toEqual([
      { value: '2024', label: '2024', count: 1, hasChildren: false },
      { value: '2025', label: '2025', count: 1, hasChildren: false },
    ]);

    // Text search in ch-doors lazily loads search-text/ch-doors.json and matches extractedText
    const searchDoors = reader.queryItems({
      channelId: 'ch-doors',
      query: 'mortise lockset',
    });
    expect(reader.getLoadedChannelIds()).toEqual(['ch-doors']); // ch-walls still untouched!
    expect(reader.getLoadedSearchTextChannelIds()).toEqual(['ch-doors']);
    expect(searchDoors.items.map((i) => i.id)).toEqual(['door-1']);

    // Tag AND/OR filter + quick filter
    const filteredAnd = reader.queryItems({
      channelId: 'ch-doors',
      tagFilters: { 'Material / Finish': ['Aluminum', 'Glass'] },
      tagMatchMode: { 'Material / Finish': 'AND' },
      onlyFlagged: true,
    });
    expect(filteredAnd.items.map((i) => i.id)).toEqual(['door-2']);

    // On-demand extractedText fetch works for door-1
    const fetchedText = reader.getItemExtractedText('door-1');
    expect(fetchedText?.extractedText).toContain('90-minute fire rated');

    // Local SSD shard cache was populated for reader
    const cacheRoot = path.join(reader.getConfig().localCacheDir, 'catalog-cache');
    expect(fs.existsSync(cacheRoot)).toBe(true);
    const cacheDirs = fs.readdirSync(cacheRoot);
    expect(cacheDirs.length).toBe(1);
    const cachedFiles = fs.readdirSync(path.join(cacheRoot, cacheDirs[0]));
    expect(cachedFiles.some((f) => f.startsWith('manifest'))).toBe(true);
    expect(cachedFiles.some((f) => f.startsWith('ch_ch-doors'))).toBe(true);
    expect(cachedFiles.some((f) => f.startsWith('st_ch-doors'))).toBe(true);
  });

  it('replays pending ops written to an unloaded channel accurately when that channel is lazily loaded', () => {
    const base = makeTempDir('uclassets-pending-ops-');
    const sharedCat = path.join(base, 'lib', '.uclassets');

    const writer = new CatalogStore({ configDir: path.join(base, 'cfgW'), appRoot: base });
    writer.initializeOrConnect(sharedCat, true, 'Pending Ops Test');
    writer.appendOp('CHANNEL_UPSERT', { channel: makeChannel('ch-a', 'Channel A') });
    writer.appendOp('CHANNEL_UPSERT', { channel: makeChannel('ch-b', 'Channel B') });
    writer.appendOp('ITEMS_UPSERT', {
      items: [
        makeItem({ id: 'a-1', channelId: 'ch-a', displayName: 'Alpha' }),
        makeItem({ id: 'b-1', channelId: 'ch-b', displayName: 'Beta' }),
      ],
    });
    writer.compact(true);

    // Reader opens manifest only (neither channel loaded yet)
    const reader = new CatalogStore({ configDir: path.join(base, 'cfgR'), appRoot: base });
    reader.initializeOrConnect(sharedCat, false);
    expect(reader.getLoadedChannelIds()).toEqual([]);

    // Writer adds a new item and patches b-1 in ch-b WITHOUT compacting
    writer.appendOp('ITEMS_UPSERT', {
      items: [makeItem({ id: 'b-2', channelId: 'ch-b', displayName: 'Beta Two' })],
    });
    writer.appendOp('ITEM_PATCH', {
      itemId: 'b-1',
      patch: { displayName: 'Beta Updated', isFlagged: true },
    });

    // Reader syncs (still hasn't loaded ch-b)
    reader.sync();
    expect(reader.getLoadedChannelIds()).toEqual([]);

    // Now reader queries ch-b -> shard loads + pending ops replay onto ch-b!
    const resB = reader.queryItems({ channelId: 'ch-b', sortBy: 'name', sortDir: 'asc' });
    expect(resB.items.map((i) => `${i.id}:${i.displayName}:${i.isFlagged}`)).toEqual([
      'b-2:Beta Two:false',
      'b-1:Beta Updated:true',
    ]);
  });

  it('transparently reads legacy v1 snapshot.json and upgrades cleanly to v2 sharded on compact', () => {
    const base = makeTempDir('uclassets-v1-upgrade-');
    const sharedCat = path.join(base, 'legacy_cat');
    fs.mkdirSync(path.join(sharedCat, 'ops'), { recursive: true });
    fs.mkdirSync(path.join(sharedCat, 'thumbs'), { recursive: true });
    fs.mkdirSync(path.join(sharedCat, 'locks'), { recursive: true });
    fs.writeFileSync(
      path.join(sharedCat, 'catalog.meta.json'),
      JSON.stringify({ schemaVersion: 1, catalogId: 'legacy-1', catalogName: 'Legacy V1' }),
      'utf8'
    );

    const legacyState = createEmptyCatalogState('legacy-1', 'Legacy V1');
    legacyState.channels['ch-1'] = makeChannel('ch-1', 'Legacy Details');
    legacyState.items['leg-1'] = makeItem({
      id: 'leg-1',
      channelId: 'ch-1',
      displayName: 'Parapet Coping Detail',
      metadata: {
        extractedText: 'EPDM membrane parapet flashing with galvanized cleat',
        extractedTextSource: 'pdf_text',
      },
    });
    const legacySnap: SnapshotFile = {
      schemaVersion: 1,
      compactedAt: '2026-01-01T00:00:00.000Z',
      appliedOpIds: [],
      state: legacyState,
    };
    fs.writeFileSync(path.join(sharedCat, 'snapshot.json'), JSON.stringify(legacySnap), 'utf8');

    const store = new CatalogStore({ configDir: path.join(base, 'cfg'), appRoot: base });
    store.initializeOrConnect(sharedCat, false);

    expect(store.getStorageFormat()).toBe('v1_snapshot');
    expect(store.getStatus().storageFormat).toBe('v1_snapshot');
    const q1 = store.queryItems({ channelId: 'ch-1', query: 'galvanized cleat' });
    expect(q1.items.map((i) => i.id)).toEqual(['leg-1']);

    // Compact upgrades legacy v1 -> v2 sharded and removes snapshot.json
    const cRes = store.compact(true);
    expect(cRes.compacted).toBe(true);
    expect(store.getStorageFormat()).toBe('v2_sharded');
    expect(fs.existsSync(path.join(sharedCat, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'snapshot.json'))).toBe(false);
    expect(fs.existsSync(path.join(sharedCat, 'channels', 'ch-1.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'search-text', 'ch-1.json'))).toBe(true);

    // Backup export preserves extractedText across sharded storage
    const backup = store.exportBackup();
    expect(backup.catalogState.items['leg-1']?.metadata.extractedText).toContain('galvanized cleat');
  });
});
