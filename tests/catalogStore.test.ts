import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogStore, ReadOnlyCatalogError } from '../server/store/catalogStore.js';

describe('Serverless Shared CatalogStore: Multi-User Sync, Compaction & Read-Only Fallback', () => {
  it('converges concurrent edits from two separate users without lock corruption', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-multi-'));
    const sharedCat = path.join(tmp, 'shared_catalog');
    const userACfg = path.join(tmp, 'userA_cfg');
    const userBCfg = path.join(tmp, 'userB_cfg');

    const storeA = new CatalogStore({ configDir: userACfg });
    storeA.initializeOrConnect(sharedCat, true, 'UCLA Shared BIM');

    const storeB = new CatalogStore({ configDir: userBCfg });
    storeB.initializeOrConnect(sharedCat, false);

    // Concurrent edits from User A and User B before syncing
    storeA.appendOp(
      'CHANNEL_UPSERT',
      {
        channel: {
          id: 'ch-1',
          title: 'Revit Details',
          description: 'Standard details',
          cardColor: '#2774AE',
          cardImageThumbId: null,
          groupIds: [],
          keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
          tagOrder: [],
          hiddenTagKeys: [],
        },
      },
      'alice'
    );

    storeB.appendOp(
      'PALETTE_UPSERT',
      {
        palette: {
          id: 'pal-1',
          name: 'Luskin Package',
          description: '',
          scope: 'shared',
          itemIds: [],
        },
      },
      'bob'
    );

    storeA.appendOp(
      'ITEMS_UPSERT',
      {
        items: [
          {
            id: 'item-1',
            channelId: 'ch-1',
            displayName: 'Roof Hatch',
            filePath: '\\\\Server\\Details\\RoofHatch.rvt',
            fileExtension: 'rvt',
            fileSize: 1024,
            fileModifiedAt: '2026-01-01T00:00:00Z',
            itemType: 'file',
            thumbnailId: null,
            thumbnailSource: 'fallback',
            thumbnailNeedsReview: true,
            status: 'valid',
            isFlagged: false,
            tags: { 'Revit Version': ['2020'] },
            metadata: { revitVersion: '2020' },
          },
        ],
      },
      'alice'
    );

    storeB.appendOp(
      'COMMENT_ADD',
      {
        comment: {
          id: 'c-1',
          itemId: 'item-1',
          author: 'bob',
          text: 'Verified detail scale',
          createdAt: '2026-01-02T00:00:00Z',
        },
      },
      'bob'
    );

    storeA.sync();
    storeB.sync();

    expect(storeA.getState().channels['ch-1']?.title).toBe('Revit Details');
    expect(storeB.getState().channels['ch-1']?.title).toBe('Revit Details');
    expect(storeA.getState().palettes['pal-1']?.name).toBe('Luskin Package');
    expect(storeB.getState().palettes['pal-1']?.name).toBe('Luskin Package');
    expect(storeA.getState().items['item-1']?.displayName).toBe('Roof Hatch');
    expect(storeB.getState().items['item-1']?.displayName).toBe('Roof Hatch');
    expect(storeA.getState().comments['item-1']?.[0]?.text).toBe('Verified detail scale');
    expect(storeB.getState().comments['item-1']?.[0]?.text).toBe('Verified detail scale');

    // Test compaction & stale lock reaping
    const lockFile = path.join(sharedCat, 'locks', 'compact.lock');
    fs.writeFileSync(lockFile, 'stale');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockFile, oldTime, oldTime);

    const comp = storeA.compact(true);
    expect(comp.compacted).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'manifest.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedCat, 'channels', 'ch-1.json'))).toBe(true);

    // Test backup export and import
    const backup = storeA.exportBackup();
    expect(Object.keys(backup.catalogState.items)).toContain('item-1');

    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('supports read-only fallback with local Personal Palettes and switches catalog path cleanly', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-ro-'));
    const catA = path.join(tmp, 'catA');
    const catB = path.join(tmp, 'catB');
    const cfgDir = path.join(tmp, 'cfg');

    const store = new CatalogStore({ configDir: cfgDir });
    store.initializeOrConnect(catA, true, 'Catalog A');

    // Switch to Catalog B and back
    store.initializeOrConnect(catB, true, 'Catalog B');
    expect(store.getStatus().catalogName).toBe('Catalog B');
    expect(store.getConfig().recentCatalogs.length).toBe(2);

    // Make ops/ read-only (note: skipped if running as root, check uid)
    const opsDir = path.join(catA, 'ops');
    fs.chmodSync(opsDir, 0o555);
    if (process.getuid && process.getuid() !== 0) {
      store.initializeOrConnect(catA, false);
      expect(store.getStatus().readOnly).toBe(true);
      expect(() =>
        store.appendOp('CHANNEL_UPSERT', { channel: { id: 'x', title: 'Fail' } })
      ).toThrow(ReadOnlyCatalogError);

      // Personal palettes still persist locally even when shared catalog is read-only
      const saved = store.savePersonalPalettes([
        {
          id: 'p-local',
          name: 'My Local List',
          description: '',
          scope: 'personal',
          itemIds: [],
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ]);
      expect(saved.length).toBe(1);
      expect(store.getPersonalPalettes()[0].name).toBe('My Local List');
    }

    fs.chmodSync(opsDir, 0o755);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
