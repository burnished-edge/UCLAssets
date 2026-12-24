import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(process.cwd());

function getAllPs1Files(): string[] {
  const dirs = [path.join(ROOT, 'windows'), path.join(ROOT, 'windows', 'lib')];
  const files: string[] = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const ent of fs.readdirSync(d)) {
      if (ent.endsWith('.ps1')) files.push(path.join(d, ent));
    }
  }
  return files;
}

describe('Windows Zero-.exe PowerShell 5.1 Compatibility & API Parity', () => {
  it('contains no .exe compilation, Add-Type -TypeDefinition, HttpListener, or PS7-only operators', () => {
    const psFiles = getAllPs1Files();
    expect(psFiles.length).toBeGreaterThanOrEqual(6);

    for (const file of psFiles) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).not.toMatch(/Add-Type\s+[^\r\n]*-TypeDefinition/i);
      expect(text).not.toMatch(/\bcsc\.exe\b/i);
      expect(text).not.toMatch(/System\.Net\.HttpListener/i);
      // Check no PowerShell 7 ternary (? ... :) or null-coalescing (??)
      expect(text).not.toMatch(/\$\w+\s+\?\s+[^:\r\n]+\s+:\s+/);
      expect(text).not.toMatch(/\?\?=/);

      // Basic brace balance check (excluding strings/here-strings roughly by counting lines)
      const openBraces = (text.match(/\{/g) || []).length;
      const closeBraces = (text.match(/\}/g) || []).length;
      expect(openBraces).toBe(closeBraces);
    }
  });

  it('implements all core REST endpoints matching server/api/routes.ts and includes prebuilt windows/web', () => {
    const psHttp = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'HttpServer.ps1'), 'utf8');
    const requiredRoutes = [
      '/api/health',
      '/api/config',
      '/api/config/theme',
      '/api/config/preferences',
      '/api/config/test-path',
      '/api/config/catalog',
      '/api/catalog',
      '/api/catalog/manifest',
      '/api/items/query',
      '/api/sync/status',
      '/api/ops',
      '/api/personal-palettes',
      '/api/index/scan',
      '/api/index/discover',
      '/api/app/quit',
      '/api/app/heartbeat',
      '/api/app/closing',
      '/api/app/install-shortcut',
      '/api/thumbs/',
      '/api/thumbs/upload',
      '/api/thumbs/item/',
      '/api/files/raw',
      '/api/files/open',
      '/api/files/reveal',
      '/api/files/copy-path',
      '/api/files/pick-folder',
      '/api/files/pick-files',
      '/api/files/verify-paths',
      '/api/paths/replace-preview',
      '/api/paths/replace-apply',
      '/api/paths/convert-portable',
      '/api/config/write-portable-config',
      '/api/url/metadata',
      '/api/stream/sync/',
      '/api/drag-tray/items',
      '/api/drag-tray/open',
      '/api/compact',
      '/api/backup/export',
      '/api/backup/import',
      '/api/taxonomy',
      '/retag',
      '/extracted-text',
    ];

    for (const route of requiredRoutes) {
      expect(psHttp).toContain(route);
    }

    // Modern Explorer folder picker (OpenFileDialog with ValidateNames = $false, no legacy FolderBrowserDialog)
    expect(psHttp).not.toContain('FolderBrowserDialog');
    expect(psHttp).toContain('ValidateNames = $false');

    const vbsPath = path.join(ROOT, 'windows', 'Launch-UCLAssets.vbs');
    expect(fs.existsSync(vbsPath)).toBe(true);
    const vbs = fs.readFileSync(vbsPath, 'utf8');
    expect(vbs).toContain('launcher_');
    expect(vbs).not.toMatch(/CreateTextFile\s*\(\s*launcherLog/i);

    const startPs1 = fs.readFileSync(path.join(ROOT, 'windows', 'Start-UCLAssets.ps1'), 'utf8');
    expect(startPs1).toContain('running.json');
    expect(startPs1).toContain('ClosingRequestedUtc');
    expect(startPs1).toContain('PathPortability.ps1');
    expect(startPs1).toContain('ParallelWorker.ps1');
    expect(startPs1).toContain('Close-WorkerPool');
    expect(startPs1).toContain('AecTaxonomy.ps1');
    expect(startPs1).toContain('CatalogQuery.ps1');
    expect(startPs1).toContain('-DeferConnect $true');

    const parallelPs1 = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'ParallelWorker.ps1'), 'utf8');
    expect(parallelPs1).toContain('CreateRunspacePool');
    expect(parallelPs1).toContain('ConcurrentQueue');
    expect(parallelPs1).toContain('ConcurrentBag');
    expect(parallelPs1).toContain('ConcurrentDictionary');
    expect(parallelPs1).toContain('AddScript($workerScriptText, $false)');
    expect(parallelPs1).toContain('CachedTaxRef');
    expect(parallelPs1).toContain('Invoke-ParallelAssetExtraction');
    expect(parallelPs1).toContain('Get-IndexingWorkerCount');

    const pathPort = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'PathPortability.ps1'), 'utf8');
    expect(pathPort).toContain('Resolve-MappedDriveToUnc');
    expect(pathPort).toContain('Get-PSDrive');
    expect(pathPort).toContain('ConvertTo-PortablePath');
    expect(pathPort).toContain('Resolve-PortablePath');
    expect(pathPort).toContain('ConvertTo-HydratedState');
    expect(pathPort).toContain('ConvertTo-HydratedItem');
    expect(pathPort).toContain('ConvertTo-HydratedOp');
    expect(pathPort).toContain('Copy-ShallowDict');
    expect(pathPort).toContain('Copy-DeepCatalogValue');
    expect(pathPort).toContain('Get-PortabilityStats');

    const catalogStorePs1 = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'CatalogStore.ps1'), 'utf8');
    expect(catalogStorePs1).toContain('ConvertTo-DehydratedOpPayload');
    expect(catalogStorePs1).toContain('Write-PortableConfigFile');
    expect(catalogStorePs1).toContain('streamRuleUpdates');
    expect(catalogStorePs1).toContain('IncrementalHydrate');
    expect(catalogStorePs1).toContain('PreloadedOps');
    expect(catalogStorePs1).toContain('SkipAutoCompact');
    expect(catalogStorePs1).toContain('Write-ContentAddressedBytes');
    expect(catalogStorePs1).toContain('Ensure-CatalogConnected');
    expect(catalogStorePs1).toContain('Get-CatalogManifest');
    expect(catalogStorePs1).toContain('Ensure-ChannelLoaded');
    expect(catalogStorePs1).toContain('Ensure-SearchTextLoaded');
    expect(catalogStorePs1).toContain('Read-CachedShardJson');
    expect(catalogStorePs1).toContain('Get-ItemExtractedText');
    expect(catalogStorePs1).toContain('manifest.json');
    expect(catalogStorePs1).toContain('search-text');

    const catalogQueryPs1 = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'CatalogQuery.ps1'), 'utf8');
    expect(catalogQueryPs1).toContain('Invoke-QueryCatalogItems');
    expect(catalogQueryPs1).toContain('Get-ChannelFacetsFromItems');
    expect(catalogQueryPs1).toContain('Get-ItemSearchHaystack');

    const aecParsers = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'AecParsers.ps1'), 'utf8');
    expect(aecParsers).toContain('Array]::IndexOf');
    expect(aecParsers).toContain('Buffer]::BlockCopy');
    expect(aecParsers).toContain('BufferedStream');
    expect(aecParsers).toContain('System.Xml.XmlReader');
    expect(aecParsers).toContain('FromStream($msIn, $false, $false)');
    expect(aecParsers).toContain('Set-SharedParserCaches');
    expect(aecParsers).toContain('Get-DirFileMap');
    expect(aecParsers).toContain('Get-AncestorDbPathsForDir');
    expect(aecParsers).toContain('Find-SidecarsForFile');
    expect(aecParsers).toContain('SkipThumbnail');
    expect(aecParsers).not.toContain('Get-Command Invoke-TaxonomyAutoTagging');
    expect(aecParsers).toContain('Invoke-WindowsOcrOnImage');
    expect(aecParsers).toContain('Parse-TypeCatalogTxt');
    expect(aecParsers).toContain('Parse-DynamoSidecarJson');
    expect(aecParsers).toContain('uclassets-metadata.json');
    expect(aecParsers).toContain('Get-ConsolidatedMetadataDb');

    const aecTax = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'AecTaxonomy.ps1'), 'utf8');
    expect(aecTax).toContain('Get-AecTaxonomy');
    expect(aecTax).toContain('Save-AecTaxonomyOverride');
    expect(aecTax).toContain('Reset-AecTaxonomyOverride');
    expect(aecTax).toContain('Invoke-TaxonomyAutoTagging');
    expect(aecTax).toContain('Merge-AutoTagsWithSuppression');
    expect(aecTax).toContain('New-CompiledTaxonomy');
    expect(aecTax).toContain('Test-CompiledTaxonomyRule');
    expect(aecTax).toContain('New-NormalizedSearchText');
    expect(aecTax).not.toContain('RegexOptions]::Compiled');

    const psIndexer = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'IndexerAndStream.ps1'), 'utf8');
    expect(psIndexer).toContain('.uclassets.json');
    expect(psIndexer).toContain('uclassets-metadata.json');
    expect(psIndexer).toContain('_uclassets_export_log.txt');
    expect(psIndexer).toContain('Test-IsRevitTypeCatalogTxt');
    expect(psIndexer).toContain('Merge-AutoTagsWithSuppression');
    expect(psIndexer).toContain('Get-PathReplacePreviewDetailed');
    expect(psIndexer).toContain('Invoke-ConvertCatalogToPortable');
    expect(psIndexer).toContain('Invoke-ParallelAssetExtraction');
    expect(psIndexer).toContain('Invoke-RetagChannelItems');

    expect(fs.existsSync(path.join(ROOT, 'data', 'aec-taxonomy.default.json'))).toBe(true);

    expect(fs.existsSync(path.join(ROOT, 'UCLAssets.vbs'))).toBe(true);
    const rootVbs = fs.readFileSync(path.join(ROOT, 'UCLAssets.vbs'), 'utf8');
    expect(rootVbs).toContain('shell.CurrentDirectory = logDir');
    expect(vbs).toContain('shell.CurrentDirectory = logDir');
    expect(fs.existsSync(path.join(ROOT, 'UCLAssets.cmd'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'Install-UCLAssets-Shortcut.cmd'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'Install-Shortcut.ps1'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'lib', 'ShortcutInstaller.ps1'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'Launch-UCLAssets.cmd'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'web', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'web', 'favicon.svg'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'windows', 'web', 'favicon.ico'))).toBe(true);
  });

  it('prevents PowerShell 5.1 parser traps, $pid conflicts, $env:Name( bugs, and non-ASCII encoding hazards', () => {
    const psFiles = getAllPs1Files();

    for (const file of psFiles) {
      const text = fs.readFileSync(file, 'utf8');
      const lines = text.split(/\r?\n/);

      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('#')) continue;

        // Disallow bare control-flow expressions as hashtable literal values without $(...)
        expect(
          line,
          `${path.basename(file)}: bare control-flow hashtable value: ${trimmed}`
        ).not.toMatch(/(?:^|[{;])[ \t]*['"]?[A-Za-z_][\w.-]*['"]?[ \t]*=[ \t]*(?:if|switch|foreach|try)\b/i);
      }

      // Disallow overwriting read-only automatic variable $PID
      expect(text, `${path.basename(file)}: $pid assignment`).not.toMatch(/(?:^|[^A-Za-z0-9_])\$pid\s*=(?!=)/i);
      expect(text, `${path.basename(file)}: foreach ($pid ...)`).not.toMatch(/\bforeach\s*\(\s*\$pid\b/i);

      // Disallow unbraced $env:Name(x86) expansion
      expect(text, `${path.basename(file)}: unbraced $env:Name(`).not.toMatch(/\$env:[A-Za-z_][A-Za-z0-9_]*\(/i);

      // Disallow invalid New-Object Type(, $x) syntax
      expect(text, `${path.basename(file)}: New-Object Type(,)`).not.toMatch(/\bNew-Object\b[^\r\n;]*\(\s*,/i);

      // Disallow unparenthesized bitwise operators inside multi-arg New-Object Type(a, b -bor c) (comma binds tighter than -bor in PS 5.1)
      expect(text, `${path.basename(file)}: New-Object with bare bitwise operator`).not.toMatch(
        /\bNew-Object\b[^\r\n;]*,[^\r\n;]*-(?:bor|band|bxor|shl|shr)\b/i
      );

      // Disallow signed Int32 CFBF constants that become negative in PS 5.1
      expect(text, `${path.basename(file)}: signed hex CFBF constant`).not.toMatch(/\b0xFFFFFFF[AE]\b/i);

      // Enforce pure ASCII in .ps1 files (BOM-less UTF-8 can be read as Windows-1252 by PS 5.1)
      expect(text, `${path.basename(file)}: non-ASCII character`).not.toMatch(/[^\x00-\x7F]/);

      // Disallow unguarded JavaScriptSerializer.Serialize outside ConvertTo-SafeJson (fails with circular PSParameterizedProperty on PSObjects if unguarded)
      if (path.basename(file) !== 'CatalogStore.ps1') {
        expect(text, `${path.basename(file)}: forbidden .Serialize(`).not.toMatch(/\.Serialize\s*\(/i);
      } else {
        const serMatches = text.match(/\.Serialize\s*\(/gi) || [];
        expect(serMatches.length).toBeLessThanOrEqual(1);
      }

      // Disallow raw .Keys/.Values on hashtables/dictionaries (keys named 'keys'/'values' shadow Hashtable.Keys in PS)
      expect(text, `${path.basename(file)}: raw .Keys/.Values without .psbase`).not.toMatch(
        /(?<!\.psbase)\.(?:Keys|Values)\b/
      );
    }
  });

  it('preserves collection types with unary comma return and safe PSObject JSON handling in PowerShell helpers', () => {
    const extractFn = (source: string, fnName: string): string => {
      const startRe = new RegExp(`function\\s+${fnName}\\b[^{]*\\{`);
      const m = startRe.exec(source);
      expect(m, `Missing function ${fnName}`).not.toBeNull();
      let depth = 0;
      const startIdx = m!.index;
      for (let i = startIdx + m![0].length - 1; i < source.length; i++) {
        const ch = source[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) return source.slice(startIdx, i + 1);
        }
      }
      throw new Error(`Unclosed function ${fnName}`);
    };

    const catalogStore = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'CatalogStore.ps1'), 'utf8');
    const indexer = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'IndexerAndStream.ps1'), 'utf8');
    const dragTray = fs.readFileSync(path.join(ROOT, 'windows', 'DragTray.ps1'), 'utf8');
    const pathPort = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'PathPortability.ps1'), 'utf8');
    const parallelPs1 = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'ParallelWorker.ps1'), 'utf8');
    const queryPs1 = fs.readFileSync(path.join(ROOT, 'windows', 'lib', 'CatalogQuery.ps1'), 'utf8');

    const convertMutable = extractFn(catalogStore, 'ConvertTo-MutablePsObject');
    expect(convertMutable).toMatch(/return\s+,\$list\b/);
    expect(convertMutable).toContain('.psbase.Keys');
    const convertFromJson = extractFn(catalogStore, 'ConvertFrom-SafeJson');
    expect(convertFromJson).toMatch(/return\s+,\$res\b/);
    expect(convertFromJson).toContain('DeserializeObject');
    expect(convertFromJson).not.toContain('ConvertTo-MutablePsObject');

    const ensureArrayList = extractFn(catalogStore, 'Ensure-ArrayList');
    expect(ensureArrayList).toMatch(/return\s+,\$list\b/);
    expect(ensureArrayList).toContain('System.Collections.IDictionary');

    expect(extractFn(catalogStore, 'Append-JsonString')).toContain('System.Text.StringBuilder');
    const writeJson = extractFn(catalogStore, 'Write-JsonValue');
    expect(writeJson).toContain('System.Collections.IDictionary');
    expect(writeJson).toContain('PSParameterizedProperty');
    expect(writeJson).toContain('.psbase.Keys');
    const convertToJson = extractFn(catalogStore, 'ConvertTo-SafeJson');
    expect(convertToJson).toContain('System.Text.StringBuilder');
    expect(convertToJson).toContain('try');
    expect(convertToJson).toContain('catch');
    expect(convertToJson).toContain('Write-JsonValue');

    // Verify channel-load & bulk-indexing fast-paths
    expect(pathPort).toContain('DriveResolutionCache');
    expect(pathPort).toContain('LibRootInfoCache');
    expect(pathPort).toContain('$Dict.Clone()');
    expect(parallelPs1).toContain('Build-IndexedItemPair');
    expect(parallelPs1).toContain('writtenThumbIds');
    expect(catalogStore).toContain('PreDehydrated');
    expect(catalogStore).toContain('PreHydratedItems');
    expect(catalogStore).toContain('DeferStats');
    expect(catalogStore).toContain('[PERF] LoadChannel');
    expect(queryPs1).toContain('[PERF] Query');

    const personalGet = extractFn(catalogStore, 'Get-PersonalPalettesList');
    const personalGetReturns = personalGet.match(/return\b[^\r\n;]*/g) || [];
    expect(personalGetReturns.length).toBeGreaterThanOrEqual(3);
    for (const ret of personalGetReturns) {
      expect(ret).toMatch(/^return\s+,\(/);
    }

    expect(extractFn(catalogStore, 'Save-PersonalPalettesList')).toMatch(/return\s+,\$list\b/);

    const replacePreview = extractFn(indexer, 'Get-PathReplacePreview');
    const replaceReturns = replacePreview.match(/return\b[^\r\n;]*/g) || [];
    expect(replaceReturns.length).toBeGreaterThanOrEqual(2);
    for (const ret of replaceReturns) {
      expect(ret).toMatch(/^return\s+,\$rows\b/);
    }

    expect(dragTray).toContain('CatalogStore.ps1');
    expect(dragTray).toContain('ConvertTo-SafeJson');
    expect(dragTray).toContain('ConvertFrom-SafeJson');
    expect(dragTray).toContain('SetFileDropList');
  });

  it('ships a valid Dynamo .dyn graph with GUID IDs and exact embedded Export-UCLAssetsThumbnails.py', () => {
    const dynPath = path.join(ROOT, 'tools', 'revit-dynamo', 'UCLAssets_BatchThumbnails.dyn');
    const pyPath = path.join(ROOT, 'tools', 'revit-dynamo', 'Export-UCLAssetsThumbnails.py');
    const dyn = JSON.parse(fs.readFileSync(dynPath, 'utf8'));
    const pySource = fs.readFileSync(pyPath, 'utf8').replace(/\r\n/g, '\n');

    const guidRe = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    expect(dyn.View?.Dynamo?.RunType).toBe('Manual');
    expect(dyn.View?.Camera).toBeTruthy();
    expect(Array.isArray(dyn.View?.ConnectorPins)).toBe(true);
    expect(Array.isArray(dyn.View?.Annotations)).toBe(true);
    expect(Array.isArray(dyn.Bindings)).toBe(true);
    expect(Array.isArray(dyn.NodeLibraryDependencies)).toBe(true);

    const outputPortIds = new Set<string>();
    const inputPortIds = new Set<string>();
    const nodeIds = new Set<string>();

    for (const node of dyn.Nodes) {
      expect(node.Id, `Invalid node Id: ${node.Id}`).toMatch(guidRe);
      nodeIds.add(node.Id);
      for (const p of node.Inputs ?? []) {
        expect(p.Id, `Invalid input port Id: ${p.Id}`).toMatch(guidRe);
        inputPortIds.add(p.Id);
      }
      for (const p of node.Outputs ?? []) {
        expect(p.Id, `Invalid output port Id: ${p.Id}`).toMatch(guidRe);
        outputPortIds.add(p.Id);
      }
    }

    for (const nv of dyn.View.NodeViews) {
      expect(nv.Id, `Invalid NodeView Id: ${nv.Id}`).toMatch(guidRe);
      expect(nodeIds.has(nv.Id), `NodeView references unknown node: ${nv.Id}`).toBe(true);
    }

    for (const conn of dyn.Connectors) {
      expect(conn.Id, `Invalid connector Id: ${conn.Id}`).toMatch(guidRe);
      expect(outputPortIds.has(conn.Start), `Connector Start not an output port: ${conn.Start}`).toBe(true);
      expect(inputPortIds.has(conn.End), `Connector End not an input port: ${conn.End}`).toBe(true);
      expect(conn.IsHidden).toBe('False');
    }

    const pyNode = dyn.Nodes.find((n: { NodeType?: string }) => n.NodeType === 'PythonScriptNode');
    expect(pyNode).toBeTruthy();
    expect(String(pyNode.Code).replace(/\r\n/g, '\n')).toBe(pySource);
  });
});

