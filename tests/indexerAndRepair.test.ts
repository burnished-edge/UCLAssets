import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyBulkPathReplace,
  indexPathsIntoChannel,
  previewBulkPathReplace,
  verifyAllPaths,
} from '../server/services/indexer.js';
import { CatalogStore } from '../server/store/catalogStore.js';

describe('Non-Destructive Indexing (500+ Files), Palette Safety & Bulk Path Repair', () => {
  it('indexes 520 nested mixed files without modifying source files, handles Palettes safely, and repairs moved paths', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uclassets-idx-'));
    const catDir = path.join(tmp, 'catalog');
    const cfgDir = path.join(tmp, 'cfg');
    const libRoot = path.join(tmp, 'BIM_Library');

    const folders = [
      path.join(libRoot, 'Architecture', 'Doors'),
      path.join(libRoot, 'Architecture', 'Walls'),
      path.join(libRoot, 'MEP', 'Lighting'),
      path.join(libRoot, 'Specs', 'PDF'),
    ];
    for (const d of folders) fs.mkdirSync(d, { recursive: true });

    const beforeStats = new Map<string, { size: number; mtimeMs: number }>();
    for (let i = 0; i < 520; i++) {
      const dir = folders[i % folders.length];
      const ext = i % 3 === 0 ? 'rfa' : i % 3 === 1 ? 'dwg' : 'txt';
      const fp = path.join(dir, `Asset_${String(i).padStart(4, '0')}.${ext}`);
      const content = ext === 'dwg' ? Buffer.from('AC1032_DWG_STUB_' + i) : Buffer.from('SAMPLE_ASSET_' + i);
      fs.writeFileSync(fp, content);
      const st = fs.statSync(fp);
      beforeStats.set(fp, { size: st.size, mtimeMs: st.mtimeMs });
    }

    const store = new CatalogStore({ configDir: cfgDir });
    store.initializeOrConnect(catDir, true);
    store.appendOp('CHANNEL_UPSERT', {
      channel: {
        id: 'ch-lib',
        title: 'Main Library',
        description: '',
        cardColor: '#2774AE',
        cardImageThumbId: null,
        groupIds: [],
        keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
        tagOrder: [],
        hiddenTagKeys: [],
      },
    });

    const scanRes = await indexPathsIntoChannel(store, {
      channelId: 'ch-lib',
      paths: [libRoot],
      folderTagMode: 'depth_map',
      depthKeyMap: ['Discipline', 'Category'],
      skipDuplicates: true,
    });

    expect(scanRes.added).toBe(520);
    expect(scanRes.errors).toEqual([]);

    // Verify ZERO source files were moved, modified, or locked
    for (const [fp, orig] of beforeStats.entries()) {
      expect(fs.existsSync(fp)).toBe(true);
      const after = fs.statSync(fp);
      expect(after.size).toBe(orig.size);
      expect(after.mtimeMs).toBe(orig.mtimeMs);
    }

    // Check folder-to-tag generation & DWG compatibility tags
    const items = Object.values(store.getState().items);
    expect(items.length).toBe(520);
    const dwgItem = items.find((i) => i.fileExtension === 'dwg')!;
    expect(dwgItem.tags['AutoCAD Version']).toEqual(['AutoCAD 2018–2026']);
    expect(dwgItem.tags['Discipline']?.length).toBeGreaterThan(0);

    // Duplicate skip on re-scan
    const rescan = await indexPathsIntoChannel(store, {
      channelId: 'ch-lib',
      paths: [libRoot],
      skipDuplicates: true,
    });
    expect(rescan.added).toBe(0);
    expect(rescan.skippedDuplicates).toBe(520);

    // Palette deletion must leave source Channel items completely intact
    const palItemIds = items.slice(0, 10).map((i) => i.id);
    store.appendOp('PALETTE_UPSERT', {
      palette: {
        id: 'pal-test',
        name: 'Submittal Test',
        description: '',
        scope: 'shared',
        itemIds: palItemIds,
      },
    });
    expect(store.getState().palettes['pal-test'].itemIds.length).toBe(10);
    store.appendOp('PALETTE_DELETE', { paletteId: 'pal-test' });
    expect(store.getState().palettes['pal-test']).toBeUndefined();
    expect(Object.keys(store.getState().items).length).toBe(520);

    // Simulate server migration (rename root folder -> broken_path -> bulk Find & Replace repair)
    const movedRoot = path.join(tmp, 'BIM_Library_V2');
    fs.renameSync(libRoot, movedRoot);

    const verify1 = verifyAllPaths(store);
    expect(verify1.brokenCount).toBe(520);

    const preview = previewBulkPathReplace(store, {
      find: libRoot,
      replace: movedRoot,
      onlyBroken: true,
    });
    expect(preview.length).toBe(520);
    expect(preview.every((r) => r.targetExistsOnDisk)).toBe(true);

    const applied = applyBulkPathReplace(store, {
      find: libRoot,
      replace: movedRoot,
      onlyBroken: true,
    });
    expect(applied.updatedCount).toBe(520);
    expect(applied.validCount).toBe(520);

    const verify2 = verifyAllPaths(store);
    expect(verify2.brokenCount).toBe(0);

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
