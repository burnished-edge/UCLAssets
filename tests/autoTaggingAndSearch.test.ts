import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CatalogState, Channel, ContentItem } from '../src/types/catalog.js';
import {
  applyAutoTagsWithSuppression,
  computeTaxonomyAutoTags,
  loadDefaultTaxonomy,
  loadTaxonomy,
  resetTaxonomyOverride,
  saveTaxonomyOverride,
} from '../server/parsers/aecTaxonomy.js';
import {
  parseDynamoSidecarJson,
  parseProjectXml,
  parseTypeCatalogTxt,
} from '../server/parsers/revitParser.js';
import { discoverIndexableFiles, indexPathsIntoChannel } from '../server/services/indexer.js';
import { CatalogStore } from '../server/store/catalogStore.js';
import { CatalogSearchEngine } from '../src/utils/searchEngine.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'uclassets-autotag-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

function makeEmptyChannel(id = 'ch-1', autoTagProfile: Channel['autoTagProfile'] = 'general'): Channel {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Test Channel',
    description: '',
    groupIds: [],
    autoTagProfile,
    keyCardConfig: { enabled: false, layout: 'grid', keys: [], valueOverrides: {} },
    tagOrder: [],
    hiddenTagKeys: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe('AEC Auto-Tagging & Deep Search', () => {
  const taxonomy = loadDefaultTaxonomy();

  it('tags detail .rvt from <stem>.uclassets.json Dynamo sidecar with waterproofing + plaster callouts', () => {
    const dir = makeTempDir();
    const rvtPath = path.join(dir, 'A5.02_Detail-04.rvt');
    fs.writeFileSync(rvtPath, 'dummy');
    const sidecarPath = path.join(dir, 'A5.02_Detail-04.uclassets.json');
    fs.writeFileSync(
      sidecarPath,
      JSON.stringify({
        viewName: 'WATERPROOFING WALL TRANSITION',
        titleOnSheet: 'A5.02 / 04',
        textNotes: [
          'FLUID-APPLIED WATERPROOFING MEMBRANE',
          '3-COAT PORTLAND CEMENT PLASTER',
        ],
        tagTexts: ['METAL LATH'],
        filledRegions: ['Rigid Insulation'],
        detailItems: ['WEEP SCREED : 7/8"'],
      }),
      'utf8'
    );

    const dynamo = parseDynamoSidecarJson(rvtPath);
    expect(dynamo).not.toBeNull();
    expect(dynamo!.extractedText).toContain('FLUID-APPLIED WATERPROOFING MEMBRANE');

    const res = computeTaxonomyAutoTags({
      filePath: rvtPath,
      displayName: 'A5.02_Detail-04',
      fileExtension: 'rvt',
      folderSegments: ['Details'],
      metadata: {
        extractedText: dynamo!.extractedText,
        extractedTextSource: 'dynamo_sidecar',
      },
      profile: 'details',
      taxonomy,
    });

    expect(res.taxonomyTags['System']).toContain('Waterproofing');
    expect(res.taxonomyTags['Material / Finish']).toContain('Plaster / Stucco');
    expect(res.needsClassification).toBe(false);
  });

  it('tags 2-material interface details with Condition: Material Transition and supports AND filter + multi-token search', () => {
    const res = computeTaxonomyAutoTags({
      filePath: '/lib/Details/Floor_Transition.rvt',
      displayName: 'Floor_Transition',
      fileExtension: 'rvt',
      folderSegments: ['Details'],
      metadata: {
        extractedText: 'PORCELAIN TILE OVER THIN-SET ON CAST-IN-PLACE CONCRETE SLAB',
        extractedTextSource: 'dynamo_sidecar',
      },
      profile: 'details',
      taxonomy,
    });

    expect(res.taxonomyTags['Material / Finish']).toContain('Tile');
    expect(res.taxonomyTags['Material / Finish']).toContain('Concrete');
    expect(res.taxonomyTags['Condition']).toContain('Material Transition');

    const item: ContentItem = {
      id: 'item-1',
      channelId: 'ch-1',
      displayName: 'Floor_Transition',
      filePath: '/lib/Details/Floor_Transition.rvt',
      fileExtension: 'rvt',
      fileSize: 100,
      fileModifiedAt: new Date().toISOString(),
      itemType: 'file',
      thumbnailId: null,
      thumbnailSource: 'fallback',
      thumbnailNeedsReview: true,
      status: 'valid',
      isFlagged: false,
      tags: res.taxonomyTags,
      metadata: {
        extractedText: 'PORCELAIN TILE OVER THIN-SET ON CAST-IN-PLACE CONCRETE SLAB',
        extractedTextSource: 'dynamo_sidecar',
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const state: CatalogState = {
      schemaVersion: 1,
      catalogId: 't',
      catalogName: 't',
      channels: { 'ch-1': makeEmptyChannel('ch-1', 'details') },
      channelGroups: {},
      items: { 'item-1': item },
      comments: {},
      palettes: {},
      relatedCategories: [],
      relatedLinks: {},
      streamRules: {},
    };

    const engine = new CatalogSearchEngine();
    engine.setQuerySynonyms(taxonomy.querySynonyms);
    engine.rebuild(state);

    expect(engine.search({ query: 'tile concrete' }).map((i) => i.id)).toEqual(['item-1']);
    expect(
      engine.search({
        tagFilters: { 'Material / Finish': ['Tile', 'Concrete'] },
        tagMatchMode: { 'Material / Finish': 'AND' },
      }).map((i) => i.id)
    ).toEqual(['item-1']);
  });

  it('enforces all guardrails: Page-1 cap, cross-ref stripping, excludePhrases, family scope, and tag suppression', () => {
    // 1. Multi-page PDF document profile only tags Page 1 (first 2,000 chars), ignores Page 2+ materials
    const page1 = 'Specification Cut Sheet - Waterproofing Membrane Overview. ';
    const padding = 'General project requirements and submittal instructions. '.repeat(45);
    expect((page1 + padding).length).toBeGreaterThan(2000);
    const page2 = ' APPENDIX: CERAMIC TILE, GRANITE, PLYWOOD, STANDING SEAM COPPER';

    const docRes = computeTaxonomyAutoTags({
      filePath: '/lib/Specs/Membrane_Submittal.pdf',
      displayName: 'Membrane_Submittal',
      fileExtension: 'pdf',
      folderSegments: ['Specs'],
      metadata: {
        extractedText: page1 + padding + page2,
        extractedTextSource: 'pdf_text',
      },
      profile: 'documents',
      taxonomy,
    });
    expect(docRes.taxonomyTags['System']).toContain('Waterproofing');
    expect(docRes.taxonomyTags['Material / Finish']).toBeUndefined();

    // 2. Cross-reference & negative-mention stripping
    const xrefRes = computeTaxonomyAutoTags({
      filePath: '/lib/Details/A1.01_Generic.rvt',
      displayName: 'A1.01_Generic',
      fileExtension: 'rvt',
      folderSegments: ['Details'],
      metadata: {
        extractedText:
          'REFER TO WATERPROOFING DETAILS ON A5.01\nEXISTING CONCRETE BY OTHERS\nSEE STRUCTURAL FOR REBAR',
        extractedTextSource: 'dynamo_sidecar',
      },
      profile: 'details',
      taxonomy,
    });
    expect(xrefRes.taxonomyTags['System']).toBeUndefined();
    expect(xrefRes.taxonomyTags['Material / Finish']).toBeUndefined();
    expect(xrefRes.needsClassification).toBe(true);

    // 3. excludePhrases ("Plaster Ring" must not trigger Plaster / Stucco)
    const exclRes = computeTaxonomyAutoTags({
      filePath: '/lib/Details/Electrical_Box.rvt',
      displayName: 'Electrical_Box',
      fileExtension: 'rvt',
      folderSegments: ['Details'],
      metadata: {
        extractedText: '4" SQUARE JUNCTION BOX WITH SINGLE-GANG PLASTER RING',
        extractedTextSource: 'dynamo_sidecar',
      },
      profile: 'details',
      taxonomy,
    });
    expect(exclRes.taxonomyTags['Material / Finish']).toBeUndefined();

    // 4. Per-channel 'families' profile skips detail-only System / Condition rules
    const famRes = computeTaxonomyAutoTags({
      filePath: '/lib/Families/Door_Hardware.rfa',
      displayName: 'Door_Hardware',
      fileExtension: 'rfa',
      folderSegments: ['Families'],
      metadata: {
        revitCategory: 'Doors',
        revitHostType: 'Wall-Hosted',
        extractedText: 'FIRE-RATED 90 MIN ACOUSTIC PARAPET FLASHING WATERPROOFING TRANSITION',
        extractedTextSource: 'part_atom',
      },
      profile: 'families',
      taxonomy,
    });
    expect(famRes.taxonomyTags['Revit Category']).toEqual(['Doors']);
    expect(famRes.taxonomyTags['Host / Placement']).toEqual(['Wall-Hosted']);
    expect(famRes.taxonomyTags['Attributes']).toContain('Fire-Rated');
    expect(famRes.taxonomyTags['System']).toBeUndefined();
    expect(famRes.taxonomyTags['Condition']).toBeUndefined();

    // 5. Suppressed auto-tags are never resurrected and manual tags are preserved
    const merged = applyAutoTagsWithSuppression(
      { 'Material / Finish': ['Tile', 'Custom Manual'], System: ['Waterproofing'] },
      { 'Material / Finish': ['Tile'], System: ['Waterproofing'] },
      { 'Material / Finish': ['Tile'] },
      { 'Material / Finish': ['Tile', 'Concrete'], System: ['Acoustic'] }
    );
    expect(merged.mergedTags['Material / Finish']).toEqual(['Custom Manual', 'Concrete']);
    expect(merged.mergedTags['System']).toEqual(['Acoustic']);
    expect(merged.appliedAutoTags['Material / Finish']).toEqual(['Concrete']);
  });

  it('parses .rfa PartAtom XML and <stem>.txt Type Catalog sidecars and filters material stoplist', () => {
    const dir = makeTempDir();
    const rfaPath = path.join(dir, 'Acoustic_Wall_Panel.rfa');
    fs.writeFileSync(rfaPath, 'dummy');
    const tcPath = path.join(dir, 'Acoustic_Wall_Panel.txt');
    fs.writeFileSync(
      tcPath,
      [
        ',Width##length##inches,Manufacturer##other##,Model##other##,Material##other##,Description##other##',
        '24x48 Panel,24,Armstrong Ceilings,OPT-2448,Mineral Wool,Acoustic ceiling tile',
        '48x48 Panel,48,Armstrong Ceilings,OPT-4848,Default,Large format panel',
      ].join('\r\n'),
      'utf8'
    );

    const xml = `<?xml version="1.0" encoding="utf-8"?>
      <entry xmlns="http://www.w3.org/2005/Atom" xmlns:A="urn:schemas-autodesk-com:partatom">
        <category><term>Specialty Equipment</term></category>
        <A:features>
          <A:feature>
            <Manufacturer>Armstrong</Manufacturer>
            <Model>OPT-Series</Model>
            <Description>High-performance acoustic wall panel</Description>
            <Assembly_Code>C3020</Assembly_Code>
            <Keynote>09 84 00</Keynote>
            <OmniClass_Number>23.30.10.00</OmniClass_Number>
            <Finish_Material>Default</Finish_Material>
            <Panel_Material>Mineral Wool</Panel_Material>
            <URL>https://www.armstrongworldindustries.com/optima</URL>
          </A:feature>
        </A:features>
        <A:part><A:title>24x48 Panel</A:title></A:part>
        <A:part><A:title>24x24 Panel</A:title></A:part>
      </entry>`;

    const pa = parseProjectXml(xml);
    expect(pa.metadata.revitCategory).toBe('Specialty Equipment');
    expect(pa.metadata.revitManufacturer).toBe('Armstrong');
    expect(pa.metadata.revitModel).toBe('OPT-Series');
    expect(pa.metadata.revitAssemblyCode).toBe('C3020');
    expect(pa.metadata.revitKeynote).toBe('09 84 00');
    expect(pa.metadata.revitOmniClass).toBe('23.30.10.00');
    expect(pa.metadata.revitTypes).toEqual(['24x48 Panel', '24x24 Panel']);
    expect(pa.materials).toContain('Mineral Wool');

    const tc = parseTypeCatalogTxt(rfaPath);
    expect(tc).not.toBeNull();
    expect(tc!.revitTypes).toEqual(['24x48 Panel', '48x48 Panel']);
    expect(tc!.extractedText).toContain('OPT-2448');

    // discoverIndexableFiles must skip both *.uclassets.json and Type Catalog <stem>.txt
    fs.writeFileSync(path.join(dir, 'Acoustic_Wall_Panel.uclassets.json'), '{}');
    fs.writeFileSync(path.join(dir, 'Notes.txt'), 'Just a regular readme text file');
    const disc = discoverIndexableFiles({ paths: [dir] });
    const names = disc.entries.map((e) => path.basename(e.filePath)).sort();
    expect(names).toEqual(['Acoustic_Wall_Panel.rfa', 'Notes.txt']);
  });

  it('normalizes vendor CAD manufacturers from filename prefixes and parent folders (incl. Schlüter-Systems)', () => {
    const kerdi = computeTaxonomyAutoTags({
      filePath: '/lib/Vendor_CAD/KERDI-SHOWER-01.dwg',
      displayName: 'KERDI-SHOWER-01',
      fileExtension: 'dwg',
      folderSegments: ['Vendor_CAD'],
      metadata: {},
      profile: 'general',
      taxonomy,
    });
    expect(kerdi.taxonomyTags['Manufacturer']).toEqual(['Schlüter-Systems']);
    expect(kerdi.needsClassification).toBe(false);

    const folderRes = computeTaxonomyAutoTags({
      filePath: '/lib/Schluter_Details/D-101.dwg',
      displayName: 'D-101',
      fileExtension: 'dwg',
      folderSegments: ['Schluter_Details'],
      metadata: {},
      profile: 'general',
      taxonomy,
    });
    expect(folderRes.taxonomyTags['Manufacturer']).toEqual(['Schlüter-Systems']);
  });

  it('supports query-time synonym expansion across plaster/stucco, gwb/gypsum, and waterproofing/membrane', () => {
    const now = new Date().toISOString();
    const state: CatalogState = {
      schemaVersion: 1,
      catalogId: 'syn',
      catalogName: 'syn',
      channels: { 'ch-1': makeEmptyChannel('ch-1', 'details') },
      channelGroups: {},
      items: {
        'i-plaster': {
          id: 'i-plaster',
          channelId: 'ch-1',
          displayName: 'Exterior_Wall_01',
          filePath: '/lib/Exterior_Wall_01.rvt',
          fileExtension: 'rvt',
          fileSize: 10,
          fileModifiedAt: now,
          itemType: 'file',
          thumbnailId: null,
          thumbnailSource: 'fallback',
          thumbnailNeedsReview: true,
          status: 'valid',
          isFlagged: false,
          tags: {},
          metadata: { extractedText: '3-coat portland cement plaster over fluid-applied membrane' },
          createdAt: now,
          updatedAt: now,
        },
        'i-gyp': {
          id: 'i-gyp',
          channelId: 'ch-1',
          displayName: 'Partition_Type_A',
          filePath: '/lib/Partition_Type_A.rvt',
          fileExtension: 'rvt',
          fileSize: 10,
          fileModifiedAt: now,
          itemType: 'file',
          thumbnailId: null,
          thumbnailSource: 'fallback',
          thumbnailNeedsReview: true,
          status: 'valid',
          isFlagged: false,
          tags: {},
          metadata: { extractedText: '5/8 inch Type X gypsum wall board on metal studs' },
          createdAt: now,
          updatedAt: now,
        },
      },
      comments: {},
      palettes: {},
      relatedCategories: [],
      relatedLinks: {},
      streamRules: {},
    };

    const engine = new CatalogSearchEngine();
    engine.setQuerySynonyms(taxonomy.querySynonyms);
    engine.rebuild(state);

    expect(engine.search({ query: 'stucco' }).map((i) => i.id)).toEqual(['i-plaster']);
    expect(engine.search({ query: 'gwb' }).map((i) => i.id)).toEqual(['i-gyp']);
    expect(engine.search({ query: 'waterproofing stucco' }).map((i) => i.id)).toEqual(['i-plaster']);
    expect(engine.search({ query: 'w.p. stucco' }).map((i) => i.id)).toEqual(['i-plaster']);
  });

  it('persists taxonomy overrides and respects suppressedAutoTags across re-indexing via CatalogStore', async () => {
    const configDir = makeTempDir('uclassets-cfg-');
    const catalogDir = makeTempDir('uclassets-cat-');
    const libDir = makeTempDir('uclassets-lib-');

    const store = new CatalogStore({ configDir });
    store.initializeOrConnect(catalogDir, true, 'Test');

    const customTax = { ...taxonomy, version: 2 };
    saveTaxonomyOverride(catalogDir, customTax);
    expect(loadTaxonomy(catalogDir).isOverride).toBe(true);
    expect(loadTaxonomy(catalogDir).taxonomy.version).toBe(2);

    const ch = makeEmptyChannel('ch-1', 'details');
    store.appendOp('CHANNEL_UPSERT', { channel: ch });

    const dwgPath = path.join(libDir, 'KERDI-SHOWER-01.dwg');
    fs.writeFileSync(dwgPath, 'AC1032');

    const res1 = await indexPathsIntoChannel(store, {
      channelId: 'ch-1',
      paths: [libDir],
      skipDuplicates: false,
      updateExisting: true,
    });
    expect(res1.added).toBe(1);
    const item = res1.items[0];
    expect(item.tags['Manufacturer']).toEqual(['Schlüter-Systems']);

    // Simulate user removing Manufacturer tag -> recorded in suppressedAutoTags
    store.appendOp('ITEM_PATCH', {
      itemId: item.id,
      patch: {
        tags: { 'File Type': ['DWG'] },
        suppressedAutoTags: { Manufacturer: ['Schlüter-Systems'] },
      },
    });

    // Re-index with updateExisting: true -> must NOT resurrect Schlüter-Systems
    const res2 = await indexPathsIntoChannel(store, {
      channelId: 'ch-1',
      paths: [libDir],
      skipDuplicates: false,
      updateExisting: true,
    });
    expect(res2.updated).toBe(1);
    expect(store.getState().items[item.id].tags['Manufacturer']).toBeUndefined();

    resetTaxonomyOverride(catalogDir);
    expect(loadTaxonomy(catalogDir).isOverride).toBe(false);
  });

  it('reads consolidated uclassets-metadata.json for nested Revit files, filters system materials, and skips helper files', () => {
    const libDir = makeTempDir('uclassets-db-');
    const nestedDir = path.join(libDir, 'Electrical', 'CableTray');
    fs.mkdirSync(nestedDir, { recursive: true });

    const rfaPath = path.join(nestedDir, 'Ladder_Union.rfa');
    const rvtPath = path.join(nestedDir, 'WP_Detail.rvt');
    fs.writeFileSync(rfaPath, 'dummy');
    fs.writeFileSync(rvtPath, 'dummy');

    // Legacy per-file sidecar and log file should also be skipped during discovery
    fs.writeFileSync(path.join(nestedDir, 'Ladder_Union.uclassets.json'), '{}');
    fs.writeFileSync(path.join(libDir, '_uclassets_export_log.txt'), 'log');

    const dbPath = path.join(libDir, 'uclassets-metadata.json');
    fs.writeFileSync(
      dbPath,
      JSON.stringify({
        schemaVersion: 2,
        sourceRoot: libDir,
        entries: {
          'electrical/cabletray/ladder_union.rfa': {
            schemaVersion: 2,
            isFamily: true,
            category: 'Cable Tray Fittings',
            hostType: 'Freestanding',
            materials: ['Analytical Panels', 'Glass', 'Phase - Demo', 'Phase - Exist', 'Poche'],
            types: ['Standard'],
          },
          'electrical/cabletray/wp_detail.rvt': {
            schemaVersion: 2,
            isFamily: false,
            viewName: 'WATERPROOFING DETAIL',
            textNotes: ['FLUID-APPLIED WATERPROOFING MEMBRANE'],
          },
        },
      }),
      'utf8'
    );

    // Consolidated lookup works for nested files and filters Revit system/phase materials
    const parsedRfa = parseDynamoSidecarJson(rfaPath);
    expect(parsedRfa).not.toBeNull();
    expect(parsedRfa!.revitCategory).toBe('Cable Tray Fittings');
    expect(parsedRfa!.revitHostType).toBe('Freestanding');
    expect(parsedRfa!.materials).toEqual(['Glass']);
    expect(parsedRfa!.extractedText).not.toContain('Analytical Panels');
    expect(parsedRfa!.extractedText).not.toContain('Phase - Demo');
    expect(parsedRfa!.extractedText).not.toContain('Poche');

    const parsedRvt = parseDynamoSidecarJson(rvtPath);
    expect(parsedRvt).not.toBeNull();
    expect(parsedRvt!.extractedText).toContain('FLUID-APPLIED WATERPROOFING MEMBRANE');

    // discoverIndexableFiles must skip uclassets-metadata.json, legacy *.uclassets.json, and _uclassets_export_log.txt
    const disc = discoverIndexableFiles({ paths: [libDir] });
    const names = disc.entries.map((e) => path.basename(e.filePath)).sort();
    expect(names).toEqual(['Ladder_Union.rfa', 'WP_Detail.rvt']);
  });
});
