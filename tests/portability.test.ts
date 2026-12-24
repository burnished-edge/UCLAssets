import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyBulkPathReplace,
  convertCatalogToPortable,
  indexPathsIntoChannel,
  previewBulkPathReplaceDetailed,
  verifyAllPaths,
} from '../server/services/indexer.js';
import { CatalogStore, type SnapshotFile } from '../server/store/catalogStore.js';
import { createEmptyCatalogState } from '../server/store/stateReducer.js';
import {
  computePortableRelativeDir,
  isPortableToken,
  resolveMappedDriveToUnc,
  resolvePortablePath,
  setMappedDriveMapForTesting,
  toPortablePath,
} from '../server/utils/pathPortability.js';
import type { ContentItem, StreamRule } from '../src/types/catalog.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  setMappedDriveMapForTesting(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe('Path Portability & Network Share Hardening', () => {
  it('converts and resolves Windows drive, drive-root, UNC, and sibling paths without crossing volumes', () => {
    // 1. Standard library root: E:\MyLibrary\.uclassets
    const winCat = 'E:\\MyLibrary\\.uclassets';
    const tok1 = toPortablePath('E:\\MyLibrary\\Casework\\Base_Cabinet.rfa', winCat);
    expect(tok1).toBe('@lib/Casework/Base_Cabinet.rfa');
    expect(isPortableToken(tok1)).toBe(true);
    // Resolves cleanly when plugged in as F:\
    expect(resolvePortablePath(tok1, 'F:\\MyLibrary\\.uclassets')).toBe(
      'F:\\MyLibrary\\Casework\\Base_Cabinet.rfa'
    );

    // 2. Drive root catalog: E:\.uclassets
    const rootTok = toPortablePath('E:\\Details\\Roof.rvt', 'E:\\.uclassets');
    expect(rootTok).toBe('@lib/Details/Roof.rvt');
    expect(resolvePortablePath(rootTok, 'G:\\.uclassets')).toBe('G:\\Details\\Roof.rvt');

    // 3. Library root exact match (e.g. Stream Rule pointing at library root)
    expect(toPortablePath('E:\\MyLibrary', winCat)).toBe('@lib');
    expect(resolvePortablePath('@lib', 'F:\\MyLibrary\\.uclassets')).toBe('F:\\MyLibrary');

    // 4. UNC share catalog: \\OldServer\BIM\.uclassets -> \\NewServer\BIM_V2\.uclassets
    const uncTok = toPortablePath('\\\\OldServer\\BIM\\Doors\\Single.rfa', '\\\\OldServer\\BIM\\.uclassets');
    expect(uncTok).toBe('@lib/Doors/Single.rfa');
    expect(resolvePortablePath(uncTok, '\\\\NewServer\\BIM_V2\\.uclassets')).toBe(
      '\\\\NewServer\\BIM_V2\\Doors\\Single.rfa'
    );

    // 5. Sibling folder on same drive: blocked by default, allowed when allowSibling=true
    const sibCat = 'E:\\Catalog\\.uclassets';
    const sibFile = 'E:\\RevitLibrary\\Wall.rfa';
    expect(toPortablePath(sibFile, sibCat, false)).toBe(sibFile);
    const sibTok = toPortablePath(sibFile, sibCat, true);
    expect(sibTok).toBe('@lib/../RevitLibrary/Wall.rfa');
    expect(resolvePortablePath(sibTok, 'H:\\Catalog\\.uclassets')).toBe('H:\\RevitLibrary\\Wall.rfa');

    // 6. Cross-drive and cross-share paths are NEVER relativized
    expect(toPortablePath('C:\\Users\\Me\\Temp.rfa', winCat, true)).toBe('C:\\Users\\Me\\Temp.rfa');
    expect(
      toPortablePath('\\\\ServerA\\Share2\\File.rfa', '\\\\ServerA\\Share1\\.uclassets', true)
    ).toBe('\\\\ServerA\\Share2\\File.rfa');

    // 7. Relative config path helper
    expect(computePortableRelativeDir('E:\\UCLAssets', 'E:\\UCLAssets\\Library\\.uclassets')).toBe(
      '.\\Library\\.uclassets'
    );
    expect(computePortableRelativeDir('E:\\UCLAssets', 'E:\\Library\\.uclassets')).toBe(
      '..\\Library\\.uclassets'
    );
    expect(computePortableRelativeDir('C:\\UCLAssets', 'E:\\Library\\.uclassets')).toBeNull();

    // 8. Mapped drive -> UNC resolution
    setMappedDriveMapForTesting({ Z: '\\\\FileServer01\\BIM-Share' });
    expect(resolveMappedDriveToUnc('Z:\\Families\\Door.rfa')).toBe(
      '\\\\FileServer01\\BIM-Share\\Families\\Door.rfa'
    );
    expect(resolveMappedDriveToUnc('C:\\Local\\Door.rfa')).toBe('C:\\Local\\Door.rfa');
  });

  it('auto-stores @lib/ paths for files, sidecars, and stream rules and survives moving the entire library folder', async () => {
    const base = makeTempDir('uclassets-port-move-');
    const hostCfgDir = path.join(base, 'host-appdata');
    const driveE = path.join(base, 'drive_E');
    const driveF = path.join(base, 'drive_F');
    const libE = path.join(driveE, 'BIM_Library');
    const catE = path.join(libE, '.uclassets');
    const assetsDir = path.join(libE, 'Casework');
    fs.mkdirSync(assetsDir, { recursive: true });

    const assetFile = path.join(assetsDir, 'Base_Cabinet.rfa');
    const sidecarImg = path.join(assetsDir, 'Base_Cabinet.jpg');
    fs.writeFileSync(assetFile, Buffer.from('mock rfa content'));
    const validJpeg = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 240, g: 240, b: 240 } },
    })
      .jpeg()
      .toBuffer();
    fs.writeFileSync(sidecarImg, validJpeg);

    const storeA = new CatalogStore({ configDir: hostCfgDir, appRoot: base });
    storeA.initializeOrConnect(catE, true, 'Portable Test Catalog');
    storeA.appendOp('CHANNEL_UPSERT', {
      channel: {
        id: 'ch-1',
        title: 'Casework',
        description: '',
        cardColor: '#2563EB',
        cardImageThumbId: null,
        groupIds: [],
        keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
        tagOrder: [],
        hiddenTagKeys: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    const scanRes = await indexPathsIntoChannel(storeA, {
      channelId: 'ch-1',
      paths: [assetsDir],
    });
    expect(scanRes.added).toBe(1);

    const rule: StreamRule = {
      id: 'rule-1',
      channelId: 'ch-1',
      name: 'Casework Stream',
      rootPath: assetsDir,
      includeGlobs: [],
      excludeGlobs: [],
      folderTagMode: 'folder_key',
      depthKeyMap: [],
      staticTags: {},
      enabled: true,
      lastSyncedAt: null,
    };
    storeA.appendOp('STREAM_RULE_UPSERT', { rule });
    storeA.compact(true);

    // On-disk v2 manifest & channel shard must store @lib/ tokens (NOT drive_E!)
    const manifest = JSON.parse(fs.readFileSync(path.join(catE, 'manifest.json'), 'utf8')) as {
      streamRules: Record<string, StreamRule>;
    };
    const chShard = JSON.parse(fs.readFileSync(path.join(catE, 'channels', 'ch-1.json'), 'utf8')) as {
      items: Record<string, ContentItem>;
    };
    const rawItems = Object.values(chShard.items);
    expect(rawItems.length).toBe(1);
    expect(rawItems[0].filePath).toBe('@lib/Casework/Base_Cabinet.rfa');
    expect(rawItems[0].metadata.sidecarPath).toBe('@lib/Casework/Base_Cabinet.jpg');
    expect(manifest.streamRules['rule-1'].rootPath).toBe('@lib/Casework');

    // Hydrated state in memory exposes live drive_E paths
    const liveItemE = Object.values(storeA.getState().items)[0];
    expect(liveItemE.filePath).toBe(assetFile);
    expect(liveItemE.metadata.sidecarPath).toBe(sidecarImg);
    expect(storeA.getState().streamRules['rule-1'].rootPath).toBe(assetsDir);
    expect(storeA.getStatus().portableItems).toBe(1);
    expect(storeA.getStatus().absoluteItems).toBe(0);

    // Move entire drive_E -> drive_F (simulating USB plugged into another PC with a new drive letter)
    fs.renameSync(driveE, driveF);
    const catF = path.join(driveF, 'BIM_Library', '.uclassets');
    const expectedAssetF = path.join(driveF, 'BIM_Library', 'Casework', 'Base_Cabinet.rfa');
    const expectedSidecarF = path.join(driveF, 'BIM_Library', 'Casework', 'Base_Cabinet.jpg');

    const storeB = new CatalogStore({ configDir: makeTempDir('uclassets-hostB-'), appRoot: base });
    storeB.initializeOrConnect(catF, false);

    const liveItemF = Object.values(storeB.getState().items)[0];
    expect(liveItemF.filePath).toBe(expectedAssetF);
    expect(liveItemF.metadata.sidecarPath).toBe(expectedSidecarF);
    expect(storeB.getState().streamRules['rule-1'].rootPath).toBe(
      path.join(driveF, 'BIM_Library', 'Casework')
    );

    const verify = verifyAllPaths(storeB);
    expect(verify.checked).toBe(1);
    expect(verify.brokenCount).toBe(0);
  });

  it('honors portable uclassets.config.json over host %LOCALAPPDATA% and survives moving the USB root', () => {
    const base = makeTempDir('uclassets-portable-mode-');
    const hostAppData = path.join(base, 'host-localappdata');
    const hostCatalog = path.join(base, 'host-network-catalog');
    fs.mkdirSync(hostAppData, { recursive: true });

    // Pre-populate host PC's %LOCALAPPDATA% with a DIFFERENT catalog to verify USB takes precedence
    const hostStore = new CatalogStore({ configDir: hostAppData, appRoot: base });
    hostStore.initializeOrConnect(hostCatalog, true, 'Host Office Catalog');
    expect(fs.existsSync(path.join(hostAppData, 'config.json'))).toBe(true);

    // Create self-contained USB drive folder: usb_E/UCLAssets + usb_E/Library/.uclassets
    const usbE = path.join(base, 'usb_E');
    const appDirE = path.join(usbE, 'UCLAssets');
    const usbCatE = path.join(usbE, 'Library', '.uclassets');
    fs.mkdirSync(appDirE, { recursive: true });

    // Initialize catalog on USB
    const initStore = new CatalogStore({ configDir: makeTempDir('uclassets-init-'), appRoot: appDirE });
    initStore.initializeOrConnect(usbCatE, true, 'USB Field Catalog');
    const writeRes = initStore.writePortableConfig();
    expect(writeRes.ok).toBe(true);
    expect(fs.existsSync(path.join(appDirE, 'uclassets.config.json'))).toBe(true);

    // Launch portable store on the host PC (passing hostAppData as configDir!)
    const portableStoreE = new CatalogStore({ configDir: hostAppData, appRoot: appDirE });
    expect(portableStoreE.isPortableMode()).toBe(true);
    expect(portableStoreE.getStatus().portableMode).toBe(true);
    expect(portableStoreE.getStatus().connected).toBe(true);
    expect(portableStoreE.getStatus().catalogName).toBe('USB Field Catalog');
    expect(portableStoreE.getStatus().catalogPath).toBe(usbCatE);

    // Save a personal palette on USB and confirm it stays in portable data dir (not hostAppData)
    portableStoreE.savePersonalPalettes([
      {
        id: 'pal-usb',
        name: 'Field Kit',
        description: '',
        scope: 'personal',
        itemIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);
    expect(fs.existsSync(path.join(appDirE, '.uclassets-local', 'personal_palettes.json'))).toBe(true);
    expect(fs.existsSync(path.join(hostAppData, 'personal_palettes.json'))).toBe(false);

    // Move USB folder to a new mount point usb_F and relaunch — still auto-connects with palettes intact!
    const usbF = path.join(base, 'usb_F');
    fs.renameSync(usbE, usbF);
    const appDirF = path.join(usbF, 'UCLAssets');
    const usbCatF = path.join(usbF, 'Library', '.uclassets');

    const portableStoreF = new CatalogStore({ configDir: hostAppData, appRoot: appDirF });
    expect(portableStoreF.isPortableMode()).toBe(true);
    expect(portableStoreF.getStatus().connected).toBe(true);
    expect(portableStoreF.getStatus().catalogPath).toBe(usbCatF);
    expect(portableStoreF.getStatus().catalogName).toBe('USB Field Catalog');
    expect(portableStoreF.getPersonalPalettes().map((p) => p.id)).toEqual(['pal-usb']);
  });

  it('updates sidecars and streamRules in Bulk Find & Replace and converts legacy absolute catalogs to portable later on', () => {
    const base = makeTempDir('uclassets-legacy-migrate-');
    const libRoot = path.join(base, 'SharedLib');
    const catDir = path.join(libRoot, '.uclassets');
    const siblingDir = path.join(base, 'SiblingLib');
    const subDir = path.join(libRoot, 'Details');
    fs.mkdirSync(subDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });

    const detailFile = path.join(subDir, 'Parapet.rvt');
    const detailSidecar = path.join(subDir, 'Parapet.jpg');
    const detailPdf = path.join(subDir, 'Parapet.pdf');
    const siblingFile = path.join(siblingDir, 'Louvers.rfa');
    fs.writeFileSync(detailFile, 'rvt');
    fs.writeFileSync(detailSidecar, 'jpg');
    fs.writeFileSync(detailPdf, 'pdf');
    fs.writeFileSync(siblingFile, 'rfa');

    // Create a legacy catalog whose snapshot.json was written BEFORE portability existed (raw absolute paths)
    const store = new CatalogStore({ configDir: makeTempDir('uclassets-leg-cfg-'), appRoot: libRoot });
    store.initializeOrConnect(catDir, true, 'Legacy Catalog');
    const now = new Date().toISOString();
    const legacyState = createEmptyCatalogState('cat-legacy', 'Legacy Catalog');
    legacyState.channels['ch-1'] = {
      id: 'ch-1',
      title: 'Details',
      description: '',
      cardColor: '#2563EB',
      cardImageThumbId: null,
      groupIds: [],
      keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
      tagOrder: [],
      hiddenTagKeys: [],
      createdAt: now,
      updatedAt: now,
    };
    const itemInside: ContentItem = {
      id: 'item-1',
      channelId: 'ch-1',
      displayName: 'Parapet',
      filePath: detailFile,
      fileExtension: 'rvt',
      fileSize: 3,
      fileModifiedAt: now,
      itemType: 'file',
      thumbnailId: null,
      thumbnailSource: 'fallback',
      thumbnailNeedsReview: false,
      status: 'valid',
      isFlagged: false,
      tags: {},
      metadata: {
        sidecarPath: detailSidecar,
        sidecarPdfPath: detailPdf,
      },
      createdAt: now,
      updatedAt: now,
    };
    const itemSibling: ContentItem = {
      ...itemInside,
      id: 'item-2',
      displayName: 'Louvers',
      filePath: siblingFile,
      fileExtension: 'rfa',
      metadata: {},
    };
    const itemOldPrefix: ContentItem = {
      ...itemInside,
      id: 'item-3',
      displayName: 'OldDriveAsset',
      filePath: path.join(base, 'OLD_DRIVE', 'Details', 'Parapet.rvt'),
      status: 'broken_path',
      metadata: {
        sidecarPath: path.join(base, 'OLD_DRIVE', 'Details', 'Parapet.jpg'),
        sidecarPdfPath: path.join(base, 'OLD_DRIVE', 'Details', 'Parapet.pdf'),
      },
    };
    legacyState.items['item-1'] = itemInside;
    legacyState.items['item-2'] = itemSibling;
    legacyState.items['item-3'] = itemOldPrefix;
    legacyState.streamRules['rule-old'] = {
      id: 'rule-old',
      channelId: 'ch-1',
      name: 'Old Stream',
      rootPath: path.join(base, 'OLD_DRIVE', 'Details'),
      includeGlobs: [],
      excludeGlobs: [],
      folderTagMode: 'folder_key',
      depthKeyMap: [],
      staticTags: {},
      enabled: true,
      lastSyncedAt: null,
    };
    legacyState.streamRules['rule-inside'] = {
      id: 'rule-inside',
      channelId: 'ch-1',
      name: 'Inside Stream',
      rootPath: subDir,
      includeGlobs: [],
      excludeGlobs: [],
      folderTagMode: 'folder_key',
      depthKeyMap: [],
      staticTags: {},
      enabled: true,
      lastSyncedAt: null,
    };

    const legacySnap: SnapshotFile = {
      schemaVersion: 1,
      compactedAt: now,
      appliedOpIds: [],
      state: legacyState,
    };
    const legacyManifestPath = path.join(catDir, 'manifest.json');
    if (fs.existsSync(legacyManifestPath)) fs.unlinkSync(legacyManifestPath);
    fs.writeFileSync(path.join(catDir, 'snapshot.json'), JSON.stringify(legacySnap, null, 2), 'utf8');
    store.sync(true);

    // Before migration, all 3 items are absolute
    expect(store.getStatus().portableItems).toBe(0);
    expect(store.getStatus().absoluteItems).toBe(3);

    // 1. Test Complete Bulk Find & Replace on item-3 + its sidecars + rule-old
    const oldPrefix = path.join(base, 'OLD_DRIVE');
    const preview = previewBulkPathReplaceDetailed(store, {
      find: oldPrefix,
      replace: libRoot,
      onlyBroken: true,
    });
    expect(preview.rows.length).toBe(1);
    expect(preview.sidecarMatchCount).toBe(2);
    expect(preview.streamRuleMatches.length).toBe(1);

    const applyRes = applyBulkPathReplace(store, {
      find: oldPrefix,
      replace: libRoot,
      onlyBroken: true,
    });
    expect(applyRes.updatedCount).toBe(1);
    expect(applyRes.validCount).toBe(1);
    expect(applyRes.sidecarsUpdatedCount).toBe(2);
    expect(applyRes.streamRulesUpdatedCount).toBe(1);

    // Replaced paths landed inside libRoot so they automatically became @lib/ in rawState!
    expect(store.getRawState().items['item-3'].filePath).toBe('@lib/Details/Parapet.rvt');
    expect(store.getRawState().items['item-3'].metadata.sidecarPath).toBe('@lib/Details/Parapet.jpg');
    expect(store.getRawState().items['item-3'].metadata.sidecarPdfPath).toBe('@lib/Details/Parapet.pdf');
    expect(store.getRawState().streamRules['rule-old'].rootPath).toBe('@lib/Details');

    // 2. Test Dry-Run + Apply "Convert Existing Catalog to Portable Paths" (with sibling folders enabled)
    const dryRes = convertCatalogToPortable(store, {
      dryRun: true,
      allowSiblingFolders: true,
      convertMappedToUnc: true,
      compactAfter: false,
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.alreadyPortable).toBe(1); // item-3
    expect(dryRes.convertedItems).toBe(2); // item-1 (inside) + item-2 (sibling)
    expect(dryRes.convertedSidecars).toBe(2); // item-1 sidecarPath + sidecarPdfPath
    expect(dryRes.convertedStreamRules).toBe(1); // rule-inside

    const realRes = convertCatalogToPortable(store, {
      dryRun: false,
      allowSiblingFolders: true,
      convertMappedToUnc: true,
      compactAfter: true,
    });
    expect(realRes.compacted).toBe(true);
    expect(realRes.convertedItems).toBe(2);
    expect(store.getStatus().portableItems).toBe(3);
    expect(store.getStatus().absoluteItems).toBe(0);
    expect(store.getStatus().portableStreamRules).toBe(2);
    expect(store.getStatus().absoluteStreamRules).toBe(0);

    // Verify upgraded v2 manifest.json & channel shard on disk have portable tokens everywhere
    expect(fs.existsSync(path.join(catDir, 'snapshot.json'))).toBe(false);
    const finalManifest = JSON.parse(fs.readFileSync(path.join(catDir, 'manifest.json'), 'utf8')) as {
      streamRules: Record<string, StreamRule>;
    };
    const finalShard = JSON.parse(fs.readFileSync(path.join(catDir, 'channels', 'ch-1.json'), 'utf8')) as {
      items: Record<string, ContentItem>;
    };
    expect(finalShard.items['item-1'].filePath).toBe('@lib/Details/Parapet.rvt');
    expect(finalShard.items['item-1'].metadata.sidecarPath).toBe('@lib/Details/Parapet.jpg');
    expect(finalShard.items['item-2'].filePath).toBe('@lib/../SiblingLib/Louvers.rfa');
    expect(finalManifest.streamRules['rule-inside'].rootPath).toBe('@lib/Details');
  });
});
