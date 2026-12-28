import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type {
  AecTaxonomyConfig,
  CatalogOpType,
  ContentItem,
  ExtractedTextSource,
  Palette,
  ScanOptions,
  ThumbnailSource,
} from '../../src/types/catalog.js';
import {
  applyAutoTagsWithSuppression,
  computeTaxonomyAutoTags,
  loadDefaultTaxonomy,
  loadTaxonomy,
  resetTaxonomyOverride,
  saveTaxonomyOverride,
  validateTaxonomy,
} from '../parsers/aecTaxonomy.js';
import {
  applyBulkPathReplace,
  convertCatalogToPortable,
  discoverIndexableFiles,
  indexPathsIntoChannel,
  normalizeComparePath,
  previewBulkPathReplaceDetailed,
  verifyAllPaths,
} from '../services/indexer.js';
import type { StreamWatcherManager } from '../services/streamWatcher.js';
import { decodeDataUrl, rasterizeToJpeg } from '../services/thumbnailService.js';
import { fetchUrlMetadata } from '../services/urlMetadata.js';
import { extractMetadataAndThumbnail } from '../parsers/metadataExtractor.js';
import { exportDefsToBhx } from '../parsers/patParser.js';
import {
  compilePatBundle,
  formatPatDefinition,
  parsePatText,
  sanitizePatName,
  type PatDefinition,
  type PatPatternType,
  type PatUnits,
} from '../../src/utils/patEngine.js';
import { CatalogStore, ReadOnlyCatalogError } from '../store/catalogStore.js';

export interface ServerContext {
  store: CatalogStore;
  streamWatcher: StreamWatcherManager;
  token: string;
  staticDir: string;
  dragTrayItemIds: string[];
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jpe': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 64 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request payload exceeds 64MB limit.');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

function isAuthorized(req: http.IncomingMessage, url: URL, expectedToken: string): boolean {
  if (!expectedToken) return true;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader === `Bearer ${expectedToken}`) return true;
  const queryToken = url.searchParams.get('token');
  if (queryToken && queryToken === expectedToken) return true;
  return false;
}

function openExternalTarget(targetPath: string, revealOnly = false): void {
  if (process.platform === 'win32') {
    if (revealOnly) {
      spawn('explorer.exe', [`/select,${targetPath}`], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('cmd.exe', ['/c', 'start', '""', targetPath], { detached: true, stdio: 'ignore' }).unref();
    }
  } else if (process.platform === 'darwin') {
    const args = revealOnly ? ['-R', targetPath] : [targetPath];
    spawn('open', args, { detached: true, stdio: 'ignore' }).unref();
  } else {
    const dirOrTarget = revealOnly ? path.dirname(targetPath) : targetPath;
    spawn('xdg-open', [dirOrTarget], { detached: true, stdio: 'ignore' }).unref();
  }
}

export function createRequestHandler(ctx: ServerContext): http.RequestListener {
  const sseClients = new Set<http.ServerResponse>();

  ctx.store.on('updated', (status) => {
    const payload = `event: catalog_updated\ndata: ${JSON.stringify(status)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  return async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const hostHeader = req.headers.host || '127.0.0.1';
    const url = new URL(req.url || '/', `http://${hostHeader}`);
    const pathname = url.pathname;

    try {
      // Static web assets (unauthenticated local UI bundle; API remains token-protected)
      if (!pathname.startsWith('/api/')) {
        serveStaticFile(ctx.staticDir, pathname, res);
        return;
      }

      if (pathname === '/api/health' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          hostType: 'node',
          supportsSse: true,
          supportsDragTray: false,
          supportsNativeDialogs: false,
          version: '1.0.0',
          username: ctx.store.getUsername(),
        });
        return;
      }

      if (!isAuthorized(req, url, ctx.token)) {
        sendJson(res, 401, { error: 'Unauthorized: invalid or missing session token.' });
        return;
      }

      if (pathname === '/api/config' && method === 'GET') {
        sendJson(res, 200, {
          config: ctx.store.getConfig(),
          status: ctx.store.getStatus(),
        });
        return;
      }

      if (pathname === '/api/config/theme' && method === 'POST') {
        const body = await readJsonBody<{ theme: 'dark' | 'light' }>(req);
        const config = ctx.store.updateTheme(body.theme === 'light' ? 'light' : 'dark');
        sendJson(res, 200, { config });
        return;
      }

      if (pathname === '/api/config/preferences' && method === 'POST') {
        const body = await readJsonBody<{ theme?: 'dark' | 'light'; showTooltips?: boolean }>(req);
        const config = ctx.store.updatePreferences(body);
        sendJson(res, 200, { config });
        return;
      }

      if (pathname === '/api/config/test-path' && method === 'POST') {
        const body = await readJsonBody<{ path: string }>(req);
        sendJson(res, 200, ctx.store.testCatalogPath(body.path));
        return;
      }

      if (pathname === '/api/config/catalog' && method === 'POST') {
        const body = await readJsonBody<{
          path: string;
          createIfMissing?: boolean;
          catalogName?: string;
        }>(req);
        const status = ctx.store.initializeOrConnect(
          body.path,
          body.createIfMissing !== false,
          body.catalogName || 'UCLAssets Shared Catalog'
        );
        ctx.streamWatcher.refreshWatchers();
        sendJson(res, 200, {
          config: ctx.store.getConfig(),
          status,
          manifest: ctx.store.getManifest(),
          catalog: ctx.store.getState(),
          personalPalettes: ctx.store.getPersonalPalettes(),
        });
        return;
      }

      if (pathname === '/api/config/write-portable-config' && method === 'POST') {
        const body = await readJsonBody<{ portableDataDir?: string }>(req);
        const resWrite = ctx.store.writePortableConfig(body);
        sendJson(res, 200, {
          ...resWrite,
          config: ctx.store.getConfig(),
          status: ctx.store.getStatus(),
        });
        return;
      }

      if (pathname === '/api/catalog/manifest' && method === 'GET') {
        ctx.store.sync();
        sendJson(res, 200, {
          status: ctx.store.getStatus(),
          manifest: ctx.store.getManifest(),
          personalPalettes: ctx.store.getPersonalPalettes(),
        });
        return;
      }

      if (pathname === '/api/items/query' && method === 'POST') {
        const body = await readJsonBody<import('../../src/types/catalog.js').ItemQueryRequest>(req);
        sendJson(res, 200, ctx.store.queryItems(body));
        return;
      }

      if (pathname === '/api/catalog' && method === 'GET') {
        ctx.store.sync();
        sendJson(res, 200, {
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
          personalPalettes: ctx.store.getPersonalPalettes(),
        });
        return;
      }

      if (pathname === '/api/sync/status' && method === 'GET') {
        ctx.store.sync();
        const since = Number(url.searchParams.get('since') ?? -1);
        const status = ctx.store.getStatus();
        sendJson(res, 200, {
          ...status,
          changed: Number.isFinite(since) ? status.revision !== since : true,
          dragTrayCount: ctx.dragTrayItemIds.length,
        });
        return;
      }

      if (pathname === '/api/events' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify(ctx.store.getStatus())}\n\n`);
        sseClients.add(res);
        req.on('close', () => {
          sseClients.delete(res);
        });
        return;
      }

      if (pathname === '/api/ops' && method === 'POST') {
        const body = await readJsonBody<{
          type: CatalogOpType;
          payload: Record<string, unknown>;
          returnCatalog?: boolean;
        }>(req);
        const op = ctx.store.appendOp(body.type, body.payload);
        if (body.type === 'STREAM_RULE_UPSERT' || body.type === 'STREAM_RULE_DELETE' || body.type === 'CHANNEL_DELETE') {
          ctx.streamWatcher.refreshWatchers();
        }
        const wantCatalog = body.returnCatalog !== false;
        sendJson(res, 200, {
          ok: true,
          op,
          status: ctx.store.getStatus(),
          manifest: ctx.store.getManifest(),
          ...(wantCatalog ? { catalog: ctx.store.getState() } : {}),
        });
        return;
      }

      if (pathname === '/api/personal-palettes' && method === 'POST') {
        const body = await readJsonBody<{ palettes: Palette[] }>(req);
        const palettes = ctx.store.savePersonalPalettes(body.palettes ?? []);
        sendJson(res, 200, { palettes });
        return;
      }

      if (pathname === '/api/index/scan' && method === 'POST') {
        const body = await readJsonBody<ScanOptions>(req);
        const result = await indexPathsIntoChannel(ctx.store, body);
        const wantCatalog = body.returnCatalog !== false;
        sendJson(res, 200, {
          added: result.added,
          updated: result.updated,
          skippedDuplicates: result.skippedDuplicates,
          errors: result.errors,
          ...(wantCatalog ? { items: result.items, catalog: ctx.store.getState() } : {}),
          status: ctx.store.getStatus(),
        });
        return;
      }

      if (pathname === '/api/index/discover' && method === 'POST') {
        const body = await readJsonBody<{
          paths: string[];
          includeGlobs?: string[];
          excludeGlobs?: string[];
        }>(req);
        sendJson(res, 200, discoverIndexableFiles(body));
        return;
      }

      if (pathname === '/api/app/quit' && method === 'POST') {
        sendJson(res, 200, { ok: true, hostType: 'node' });
        return;
      }

      if ((pathname === '/api/app/heartbeat' || pathname === '/api/app/closing') && method === 'POST') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/app/install-shortcut' && method === 'POST') {
        sendJson(res, 200, {
          ok: false,
          supported: false,
          shortcuts: [],
          message: 'Desktop & Start Menu shortcut installation is available on the Windows PowerShell host.',
        });
        return;
      }

      if (pathname.startsWith('/api/thumbs/') && method === 'GET') {
        const thumbId = pathname.slice('/api/thumbs/'.length).replace(/\.jpg$/i, '');
        const buf = ctx.store.getThumbBuffer(thumbId);
        if (!buf) {
          sendJson(res, 404, { error: 'Thumbnail not found.' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end(buf);
        return;
      }

      if (pathname === '/api/thumbs/upload' && method === 'POST') {
        const body = await readJsonBody<{
          dataUrl: string;
          targetType?: 'item' | 'channel' | 'keycard';
          targetId?: string;
          key?: string;
          value?: string;
        }>(req);
        const raw = decodeDataUrl(body.dataUrl);
        const rast = await rasterizeToJpeg(raw);
        const thumbnailId = ctx.store.saveThumbJpeg(rast.jpegBuffer);

        if (body.targetType === 'item' && body.targetId) {
          ctx.store.appendOp('ITEM_PATCH', {
            itemId: body.targetId,
            patch: {
              thumbnailId,
              thumbnailSource: 'custom' as ThumbnailSource,
              thumbnailNeedsReview: false,
            },
          });
        } else if (body.targetType === 'channel' && body.targetId) {
          const ch = ctx.store.getState().channels[body.targetId];
          if (ch) {
            ctx.store.appendOp('CHANNEL_UPSERT', {
              channel: {
                ...ch,
                cardImageThumbId: thumbnailId,
                updatedAt: new Date().toISOString(),
              },
            });
          }
        } else if (body.targetType === 'keycard' && body.targetId && body.key && body.value) {
          const ch = ctx.store.getState().channels[body.targetId];
          if (ch) {
            const existingKeyMap = ch.keyCardConfig.valueOverrides[body.key] ?? {};
            const existingOverride = existingKeyMap[body.value] ?? {};
            ctx.store.appendOp('CHANNEL_UPSERT', {
              channel: {
                ...ch,
                keyCardConfig: {
                  ...ch.keyCardConfig,
                  valueOverrides: {
                    ...ch.keyCardConfig.valueOverrides,
                    [body.key]: {
                      ...existingKeyMap,
                      [body.value]: {
                        ...existingOverride,
                        thumbId: thumbnailId,
                      },
                    },
                  },
                },
                updatedAt: new Date().toISOString(),
              },
            });
          }
        }

        sendJson(res, 200, { thumbnailId, status: ctx.store.getStatus() });
        return;
      }

      if (pathname.startsWith('/api/thumbs/item/') && method === 'POST') {
        const itemId = decodeURIComponent(pathname.slice('/api/thumbs/item/'.length));
        const body = await readJsonBody<{ dataUrl: string; source?: ThumbnailSource }>(req);
        const raw = decodeDataUrl(body.dataUrl);
        const rast = await rasterizeToJpeg(raw);
        const thumbnailId = ctx.store.saveThumbJpeg(rast.jpegBuffer);

        if (!ctx.store.getStatus().readOnly) {
          ctx.store.appendOp('ITEM_PATCH', {
            itemId,
            patch: {
              thumbnailId,
              thumbnailSource: body.source ?? 'pdf',
              thumbnailNeedsReview: false,
              metadata: { needsPdfThumb: false },
            },
          });
        }
        sendJson(res, 200, { thumbnailId, status: ctx.store.getStatus() });
        return;
      }

      if (pathname === '/api/files/raw' && method === 'GET') {
        const targetPath = url.searchParams.get('path') || '';
        if (!targetPath) {
          sendJson(res, 400, { error: 'Missing path parameter.' });
          return;
        }
        // Only serve files that belong to an indexed ContentItem (or its sidecar PDF/image)
        const normTarget = normalizeComparePath(targetPath);
        const allowed = Object.values(ctx.store.getState().items).some(
          (i) =>
            normalizeComparePath(i.filePath) === normTarget ||
            (i.metadata.sidecarPdfPath && normalizeComparePath(i.metadata.sidecarPdfPath) === normTarget) ||
            (i.metadata.sidecarPath && normalizeComparePath(i.metadata.sidecarPath) === normTarget)
        );
        if (!allowed) {
          sendJson(res, 403, { error: 'File is not in the indexed catalog.' });
          return;
        }
        if (!fs.existsSync(targetPath)) {
          sendJson(res, 404, { error: 'File not found on disk.' });
          return;
        }
        const ext = path.extname(targetPath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const data = fs.readFileSync(targetPath);
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': data.length,
          'Cache-Control': 'no-store',
        });
        res.end(data);
        return;
      }

      if (pathname === '/api/files/open' && method === 'POST') {
        const body = await readJsonBody<{ path: string }>(req);
        if (body.path) openExternalTarget(body.path, false);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/files/reveal' && method === 'POST') {
        const body = await readJsonBody<{ path: string }>(req);
        if (body.path) openExternalTarget(body.path, true);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/files/copy-path' && method === 'POST') {
        const body = await readJsonBody<{ path: string }>(req);
        sendJson(res, 200, { ok: true, path: body.path });
        return;
      }

      if (pathname === '/api/files/pick-folder' && method === 'POST') {
        sendJson(res, 200, { supported: false, path: null });
        return;
      }

      if (pathname === '/api/files/pick-files' && method === 'POST') {
        sendJson(res, 200, { supported: false, paths: [] });
        return;
      }

      if (pathname === '/api/files/verify-paths' && method === 'POST') {
        const body = await readJsonBody<{ channelId?: string }>(req);
        const result = verifyAllPaths(ctx.store, body.channelId);
        sendJson(res, 200, {
          ...result,
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/paths/replace-preview' && method === 'POST') {
        const body = await readJsonBody<{
          find: string;
          replace: string;
          caseInsensitive?: boolean;
          channelId?: string;
          onlyBroken?: boolean;
        }>(req);
        const preview = previewBulkPathReplaceDetailed(ctx.store, body);
        sendJson(res, 200, preview);
        return;
      }

      if (pathname === '/api/paths/replace-apply' && method === 'POST') {
        const body = await readJsonBody<{
          find: string;
          replace: string;
          caseInsensitive?: boolean;
          channelId?: string;
          onlyBroken?: boolean;
          itemIds?: string[];
        }>(req);
        const resApply = applyBulkPathReplace(ctx.store, body);
        if (resApply.streamRulesUpdatedCount > 0) {
          ctx.streamWatcher.refreshWatchers();
        }
        sendJson(res, 200, {
          ...resApply,
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/paths/convert-portable' && method === 'POST') {
        const body = await readJsonBody<{
          dryRun?: boolean;
          allowSiblingFolders?: boolean;
          convertMappedToUnc?: boolean;
          compactAfter?: boolean;
        }>(req);
        const resConvert = convertCatalogToPortable(ctx.store, body);
        if (!resConvert.dryRun && resConvert.convertedStreamRules > 0) {
          ctx.streamWatcher.refreshWatchers();
        }
        sendJson(res, 200, {
          ...resConvert,
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/url/metadata' && method === 'POST') {
        const body = await readJsonBody<{ url: string }>(req);
        const meta = await fetchUrlMetadata(body.url, ctx.store);
        sendJson(res, 200, meta);
        return;
      }

      if (pathname.startsWith('/api/stream/sync/') && method === 'POST') {
        const ruleId = decodeURIComponent(pathname.slice('/api/stream/sync/'.length));
        const summary = await ctx.streamWatcher.syncRule(ruleId);
        sendJson(res, 200, {
          summary,
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/drag-tray/items' && method === 'GET') {
        const items = ctx.dragTrayItemIds
          .map((id) => ctx.store.getState().items[id])
          .filter(Boolean);
        sendJson(res, 200, { itemIds: ctx.dragTrayItemIds, items });
        return;
      }

      if (pathname === '/api/drag-tray/items' && method === 'POST') {
        const body = await readJsonBody<{
          itemIds?: string[];
          mode?: 'replace' | 'add' | 'remove';
        }>(req);
        const incoming = body.itemIds ?? [];
        const mode = body.mode ?? 'replace';
        if (mode === 'replace') {
          ctx.dragTrayItemIds = Array.from(new Set(incoming));
        } else if (mode === 'add') {
          ctx.dragTrayItemIds = Array.from(new Set([...ctx.dragTrayItemIds, ...incoming]));
        } else if (mode === 'remove') {
          const rm = new Set(incoming);
          ctx.dragTrayItemIds = ctx.dragTrayItemIds.filter((id) => !rm.has(id));
        }
        const items = ctx.dragTrayItemIds
          .map((id) => ctx.store.getState().items[id])
          .filter(Boolean);
        sendJson(res, 200, { itemIds: ctx.dragTrayItemIds, items });
        return;
      }

      if (pathname === '/api/drag-tray/open' && method === 'POST') {
        const body = await readJsonBody<{ itemIds?: string[] }>(req);
        if (Array.isArray(body.itemIds)) {
          ctx.dragTrayItemIds = Array.from(new Set(body.itemIds));
        }
        sendJson(res, 200, {
          ok: true,
          supported: false,
          itemIds: ctx.dragTrayItemIds,
          message: 'Native Windows Drag-to-Revit Tray requires the Windows PowerShell launcher.',
        });
        return;
      }

      if (pathname === '/api/compact' && method === 'POST') {
        const body = await readJsonBody<{ force?: boolean }>(req);
        const resCompact = ctx.store.compact(Boolean(body.force));
        sendJson(res, 200, { ...resCompact, status: ctx.store.getStatus() });
        return;
      }

      if (pathname === '/api/backup/export' && method === 'GET') {
        sendJson(res, 200, ctx.store.exportBackup());
        return;
      }

      if (pathname === '/api/backup/import' && method === 'POST') {
        const body = await readJsonBody<{ catalogState?: never; personalPalettes?: never }>(req);
        ctx.store.importBackup(body);
        ctx.streamWatcher.refreshWatchers();
        sendJson(res, 200, {
          ok: true,
          status: ctx.store.getStatus(),
          manifest: ctx.store.getManifest(),
          catalog: ctx.store.getState(),
          personalPalettes: ctx.store.getPersonalPalettes(),
        });
        return;
      }

      // --- .PAT Hatch Manager Endpoints ---
      if (pathname === '/api/pat/inspect' && method === 'GET') {
        const itemId = url.searchParams.get('itemId') || '';
        const item = ctx.store.getState().items[itemId];
        if (!item || item.itemType !== 'file') {
          sendJson(res, 404, { error: 'Pattern item not found.' });
          return;
        }
        if (!fs.existsSync(item.filePath)) {
          sendJson(res, 404, { error: `File not found on disk: ${item.filePath}` });
          return;
        }
        const rawText = fs.readFileSync(item.filePath, 'utf8');
        const parsed = parsePatText(rawText);
        sendJson(res, 200, {
          itemId: item.id,
          filePath: item.filePath,
          rawText,
          parsed,
        });
        return;
      }

      if (pathname === '/api/pat/save' && method === 'POST') {
        if (ctx.store.getStatus().readOnly) {
          throw new ReadOnlyCatalogError('Catalog is read-only; cannot save .pat changes.');
        }
        const body = await readJsonBody<{
          itemId?: string;
          mode?: 'inplace' | 'copy';
          rawText?: string;
          name?: string;
          description?: string;
          type?: PatPatternType;
          units?: PatUnits;
          autoFix?: boolean;
        }>(req);
        const item = body.itemId ? ctx.store.getState().items[body.itemId] : undefined;
        if (!item || item.itemType !== 'file') {
          sendJson(res, 404, { error: 'Pattern item not found.' });
          return;
        }
        if (!fs.existsSync(item.filePath)) {
          sendJson(res, 404, { error: `File not found on disk: ${item.filePath}` });
          return;
        }

        let nextText = body.rawText;
        if (typeof nextText !== 'string') {
          const existingText = fs.readFileSync(item.filePath, 'utf8');
          const parsed = parsePatText(existingText);
          if (parsed.patterns.length === 0) {
            sendJson(res, 400, { error: 'No valid pattern definitions found to update.' });
            return;
          }
          const updatedDefs = parsed.patterns.map((def, idx) => {
            if (idx !== 0) return def;
            return {
              ...def,
              name: body.name !== undefined ? body.name : def.name,
              description: body.description !== undefined ? body.description : def.description,
              type: body.type ?? def.type,
              units: body.units ?? def.units,
            };
          });
          nextText = updatedDefs
            .map((d) => formatPatDefinition(d, { includeRevitHeader: true, autoFix: Boolean(body.autoFix) }))
            .join('\r\n');
        } else if (body.autoFix) {
          const parsed = parsePatText(nextText);
          if (parsed.patterns.length > 0) {
            nextText = parsed.patterns
              .map((d) => formatPatDefinition(d, { includeRevitHeader: true, autoFix: true }))
              .join('\r\n');
          }
        }

        const mode = body.mode === 'copy' ? 'copy' : 'inplace';
        let targetPath = item.filePath;
        if (mode === 'copy') {
          const dir = path.dirname(item.filePath);
          const stem = path.basename(item.filePath, path.extname(item.filePath));
          const parsedNew = parsePatText(nextText);
          const baseName = sanitizePatName(parsedNew.patterns[0]?.name || `${stem}_copy`);
          targetPath = path.join(dir, `${baseName}.pat`);
          let counter = 2;
          while (fs.existsSync(targetPath)) {
            targetPath = path.join(dir, `${baseName}_${counter}.pat`);
            counter++;
          }
        }

        fs.writeFileSync(targetPath, nextText, 'utf8');

        if (mode === 'copy') {
          await indexPathsIntoChannel(ctx.store, {
            channelId: item.channelId,
            paths: [targetPath],
            folderTagMode: 'none',
          });
        } else {
          const extracted = await extractMetadataAndThumbnail(targetPath, ctx.store);
          const st = fs.statSync(targetPath);
          const mergedTags = { ...item.tags, ...extracted.autoTags };
          ctx.store.appendOp('ITEM_PATCH', {
            itemId: item.id,
            patch: {
              fileSize: st.size,
              fileModifiedAt: st.mtime.toISOString(),
              metadata: { ...item.metadata, ...extracted.metadata },
              tags: mergedTags,
              thumbnailId: extracted.thumbnailId ?? item.thumbnailId,
              thumbnailSource: extracted.thumbnailId ? extracted.thumbnailSource : item.thumbnailSource,
              thumbnailNeedsReview: extracted.thumbnailNeedsReview,
            },
          });
        }

        sendJson(res, 200, {
          ok: true,
          savedPath: targetPath,
          parsed: parsePatText(nextText),
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/pat/split' && method === 'POST') {
        if (ctx.store.getStatus().readOnly) {
          throw new ReadOnlyCatalogError('Catalog is read-only; cannot split .pat files.');
        }
        const body = await readJsonBody<{
          itemId?: string;
          organizeByType?: boolean;
          autoFix?: boolean;
        }>(req);
        const item = body.itemId ? ctx.store.getState().items[body.itemId] : undefined;
        if (!item || item.itemType !== 'file') {
          sendJson(res, 404, { error: 'Pattern item not found.' });
          return;
        }
        if (!fs.existsSync(item.filePath)) {
          sendJson(res, 404, { error: `File not found on disk: ${item.filePath}` });
          return;
        }

        const rawText = fs.readFileSync(item.filePath, 'utf8');
        const parsed = parsePatText(rawText);
        if (parsed.patterns.length < 2) {
          sendJson(res, 400, { error: 'This .pat file contains fewer than 2 patterns.' });
          return;
        }

        const baseDir = path.dirname(item.filePath);
        const organizeByType = body.organizeByType !== false;
        const createdPaths: string[] = [];

        for (const def of parsed.patterns) {
          const safeName = sanitizePatName(def.name);
          const subDir = organizeByType
            ? path.join(baseDir, def.type === 'MODEL' ? 'model' : 'drafting')
            : baseDir;
          fs.mkdirSync(subDir, { recursive: true });
          let outPath = path.join(subDir, `${safeName}.pat`);
          let n = 2;
          while (fs.existsSync(outPath) && normalizeComparePath(outPath) !== normalizeComparePath(item.filePath)) {
            outPath = path.join(subDir, `${safeName}_${n}.pat`);
            n++;
          }
          const content = formatPatDefinition(def, {
            includeRevitHeader: true,
            autoFix: body.autoFix !== false,
          });
          fs.writeFileSync(outPath, content, 'utf8');
          createdPaths.push(outPath);
        }

        await indexPathsIntoChannel(ctx.store, {
          channelId: item.channelId,
          paths: createdPaths,
          folderTagMode: organizeByType ? 'folder_key' : 'none',
        });

        sendJson(res, 200, {
          ok: true,
          createdCount: createdPaths.length,
          createdPaths,
          status: ctx.store.getStatus(),
          catalog: ctx.store.getState(),
        });
        return;
      }

      if (pathname === '/api/pat/export' && method === 'POST') {
        const body = await readJsonBody<{
          itemIds?: string[];
          target?: 'revit-drafting' | 'revit-model' | 'bluebeam-pat' | 'bluebeam-bhx';
          units?: 'INCH' | 'MM';
          scaleFactor?: number;
          bundleName?: string;
        }>(req);

        const state = ctx.store.getState();
        const itemIds = Array.isArray(body.itemIds) ? body.itemIds : [];
        const defs: PatDefinition[] = [];
        const warnings: string[] = [];

        for (const id of itemIds) {
          const item = state.items[id];
          if (!item || item.itemType !== 'file' || item.fileExtension.toLowerCase() !== 'pat') continue;
          if (!fs.existsSync(item.filePath)) {
            warnings.push(`Skipped missing file: ${item.displayName}`);
            continue;
          }
          try {
            const parsed = parsePatText(fs.readFileSync(item.filePath, 'utf8'));
            defs.push(...parsed.patterns);
          } catch (err) {
            warnings.push(`Failed to parse ${item.displayName}: ${String(err)}`);
          }
        }

        if (defs.length === 0) {
          sendJson(res, 400, { error: 'No valid .pat items selected for export.' });
          return;
        }

        const target = body.target ?? 'revit-drafting';
        const safeBundle = (body.bundleName || 'UCLAssets_Hatches').replace(/[^A-Za-z0-9_-]+/g, '_');

        if (target === 'bluebeam-bhx') {
          const resBhx = exportDefsToBhx(defs, {
            title: body.bundleName || 'UCLAssets Hatch Patterns',
            scaleFactor: body.scaleFactor ?? 1,
            units: body.units ?? 'INCH',
          });
          sendJson(res, 200, {
            filename: `${safeBundle}.bhx`,
            mimeType: 'application/xml; charset=utf-8',
            content: resBhx.content,
            warnings: [...warnings, ...resBhx.warnings],
            count: resBhx.hatchCount,
          });
          return;
        }

        const resPat = compilePatBundle(defs, {
          target,
          units: body.units ?? 'INCH',
          scaleFactor: body.scaleFactor ?? 1,
          headerComment: body.bundleName || 'UCLAssets Compiled Hatch Bundle',
        });
        sendJson(res, 200, {
          filename: `${safeBundle}_${target}.pat`,
          mimeType: 'text/plain; charset=utf-8',
          content: resPat.content,
          warnings: [...warnings, ...resPat.warnings],
          count: resPat.patternCount,
        });
        return;
      }

      // --- AEC Auto-Tag Taxonomy & Deep Search Endpoints ---
      const TAXONOMY_TAG_KEYS = new Set([
        'material / finish',
        'system',
        'condition',
        'manufacturer',
        'revit category',
        'host / placement',
        'attributes',
      ]);
      const MANAGED_AUTO_KEYS = new Set([
        ...TAXONOMY_TAG_KEYS,
        'file type',
        'revit version',
        'revit family',
        'revit type',
        'classification',
        'sheet number',
        'autocad version',
        'sketchup version',
        'rhino version',
        'pattern type',
        'pattern units',
        'multi-pattern',
        'format',
      ]);

      if (pathname === '/api/taxonomy' && method === 'GET') {
        const result = loadTaxonomy(ctx.store.getStatus().catalogPath);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/taxonomy' && method === 'PUT') {
        if (ctx.store.getStatus().readOnly) {
          throw new ReadOnlyCatalogError('Catalog is read-only; cannot update taxonomy.');
        }
        const catalogPath = ctx.store.getStatus().catalogPath;
        if (!catalogPath) {
          sendJson(res, 400, { error: 'No shared catalog connected.' });
          return;
        }
        const body = await readJsonBody<{ reset?: boolean; taxonomy?: AecTaxonomyConfig } & Record<string, unknown>>(req);
        if (body.reset) {
          resetTaxonomyOverride(catalogPath);
          const taxonomy = loadDefaultTaxonomy();
          sendJson(res, 200, { ok: true, taxonomy, isOverride: false });
          return;
        }
        try {
          const candidate = validateTaxonomy(body.taxonomy ?? body);
          const taxonomy = saveTaxonomyOverride(catalogPath, candidate);
          sendJson(res, 200, { ok: true, taxonomy, isOverride: true });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      const retagMatch = pathname.match(/^\/api\/channels\/([^/]+)\/retag$/);
      if (retagMatch && method === 'POST') {
        if (ctx.store.getStatus().readOnly) {
          throw new ReadOnlyCatalogError('Catalog is read-only; cannot re-run auto-tagging.');
        }
        const channelId = decodeURIComponent(retagMatch[1]);
        const body = await readJsonBody<{
          runOcr?: boolean;
          itemIds?: string[];
          returnCatalog?: boolean;
          deferCompact?: boolean;
          forceReparse?: boolean;
        }>(req);
        ctx.store.sync();
        ctx.store.ensureChannelLoaded(channelId);
        ctx.store.ensureSearchTextLoaded(channelId);
        const state = ctx.store.getState();
        const channel = state.channels[channelId];
        if (!channel) {
          sendJson(res, 404, { error: `Channel not found: ${channelId}` });
          return;
        }
        const profile = channel.autoTagProfile ?? 'general';
        const { taxonomy } = loadTaxonomy(ctx.store.getStatus().catalogPath);
        const now = new Date().toISOString();
        const idFilter = Array.isArray(body.itemIds) ? new Set(body.itemIds) : null;
        const toUpsert: ContentItem[] = [];
        let tagsAdded = 0;
        let needsClassificationCount = 0;

        for (const item of Object.values(state.items)) {
          if (item.channelId !== channelId || item.itemType !== 'file') continue;
          if (idFilter && !idFilter.has(item.id)) continue;
          const dirName = path.basename(path.dirname(item.filePath));
          const folderSegments = item.tags.Folder?.length ? item.tags.Folder : (dirName ? [dirName] : []);

          const cachedText = ctx.store.getItemExtractedText(item.id);
          const existingMeta = {
            ...item.metadata,
            ...(cachedText?.extractedText ? { extractedText: cachedText.extractedText } : {}),
          };
          let freshMeta = { ...existingMeta };
          let freshAutoTags: Record<string, string[]> = {};

          if (fs.existsSync(item.filePath)) {
            const extracted = await extractMetadataAndThumbnail(item.filePath, ctx.store, {
              profile,
              taxonomy,
              folderSegments,
              existingMeta,
              runOcr: Boolean(body.runOcr),
              skipThumbnail: true,
            });
            freshMeta = { ...existingMeta, ...extracted.metadata };
            freshAutoTags = extracted.autoTags;
          } else {
            const extLow = (item.fileExtension || '').trim().toLowerCase().replace(/^\./, '');
            if (extLow === 'rfa' || extLow === 'rft') {
              const rawCat = freshMeta.revitRawCategory || freshMeta.revitCategory;
              if (rawCat) {
                const { normalizeRevitCategory: normFn } = await import('../parsers/revitCategoryNormalizer.js');
                const normCat = normFn(rawCat, {
                  fileExtension: extLow,
                  filePath: item.filePath,
                  customMap: taxonomy.revitCategoryMap,
                });
                if (normCat && normCat !== rawCat) {
                  freshMeta.revitRawCategory = rawCat;
                  freshMeta.revitCategory = normCat;
                } else if (normCat) {
                  freshMeta.revitCategory = normCat;
                }
              }
            }
            const taxOut = computeTaxonomyAutoTags({
              filePath: item.filePath,
              displayName: item.displayName,
              fileExtension: item.fileExtension,
              folderSegments,
              metadata: freshMeta,
              profile,
              taxonomy,
            });
            freshMeta.needsClassification = taxOut.needsClassification;
            freshAutoTags = taxOut.taxonomyTags;
          }

          if (freshMeta.needsClassification) needsClassificationCount += 1;

          // Scope replacement strictly to managed auto-tag keys so Folder/depth_map and manual tags remain untouched
          const prevManagedAuto: Record<string, string[]> = {};
          const keptUnmanagedAuto: Record<string, string[]> = {};
          for (const [k, vals] of Object.entries(item.autoAppliedTags ?? {})) {
            if (MANAGED_AUTO_KEYS.has(k.toLowerCase())) {
              prevManagedAuto[k] = vals;
            } else {
              keptUnmanagedAuto[k] = vals;
            }
          }

          const { mergedTags, appliedAutoTags } = applyAutoTagsWithSuppression(
            item.tags,
            prevManagedAuto,
            item.suppressedAutoTags,
            freshAutoTags
          );

          const nextAutoApplied: Record<string, string[]> = { ...keptUnmanagedAuto, ...appliedAutoTags };

          // Count newly added tag values
          for (const [k, vals] of Object.entries(mergedTags)) {
            const prevLow = new Set((item.tags[k] ?? []).map((v) => v.toLowerCase()));
            for (const v of vals) {
              if (!prevLow.has(v.toLowerCase())) tagsAdded += 1;
            }
          }

          toUpsert.push({
            ...item,
            tags: mergedTags,
            autoAppliedTags: nextAutoApplied,
            metadata: freshMeta,
            updatedAt: now,
          });
        }

        const skipAutoCompact = Boolean(body.deferCompact);
        for (let i = 0; i < toUpsert.length; i += 250) {
          ctx.store.appendOp('ITEMS_UPSERT', { items: toUpsert.slice(i, i + 250) }, undefined, skipAutoCompact);
        }

        const wantCatalog = body.returnCatalog !== false;
        sendJson(res, 200, {
          ok: true,
          itemsUpdated: toUpsert.length,
          tagsAdded,
          needsClassificationCount,
          ocrScanned: 0,
          status: ctx.store.getStatus(),
          ...(wantCatalog ? { catalog: ctx.store.getState() } : {}),
        });
        return;
      }

      const extractedTextMatch = pathname.match(/^\/api\/items\/([^/]+)\/extracted-text$/);
      if (extractedTextMatch && method === 'GET') {
        ctx.store.sync();
        const itemId = decodeURIComponent(extractedTextMatch[1]);
        const result = ctx.store.getItemExtractedText(itemId);
        if (!result) {
          sendJson(res, 404, { error: `Item not found: ${itemId}` });
          return;
        }
        sendJson(res, 200, result);
        return;
      }
      if (extractedTextMatch && method === 'POST') {
        if (ctx.store.getStatus().readOnly) {
          throw new ReadOnlyCatalogError('Catalog is read-only; cannot save extracted text.');
        }
        const itemId = decodeURIComponent(extractedTextMatch[1]);
        const body = await readJsonBody<{
          text?: string;
          source?: ExtractedTextSource;
          signature?: string;
          force?: boolean;
        }>(req);
        ctx.store.sync();
        const state = ctx.store.getState();
        const item = state.items[itemId];
        if (!item) {
          sendJson(res, 404, { error: `Item not found: ${itemId}` });
          return;
        }
        // Preserve Tier 1 Dynamo sidecar text unless explicitly forced
        if (item.metadata.extractedTextSource === 'dynamo_sidecar' && !body.force) {
          sendJson(res, 200, {
            ok: true,
            skipped: true,
            item,
            status: ctx.store.getStatus(),
            catalog: state,
          });
          return;
        }

        const rawText = String(body.text ?? '').trim();
        const capped = rawText.length > 16384 ? rawText.slice(0, 16384) : rawText;
        const source: ExtractedTextSource = body.source ?? 'pdf_text';
        const signature = body.signature ?? `${item.fileSize}:${item.fileModifiedAt}`;
        const nextMeta = {
          ...item.metadata,
          extractedText: capped,
          extractedTextSource: source,
          extractedTextSignature: signature,
        };

        const channel = state.channels[item.channelId];
        const profile = channel?.autoTagProfile ?? 'general';
        const { taxonomy } = loadTaxonomy(ctx.store.getStatus().catalogPath);
        const dirName = path.basename(path.dirname(item.filePath || ''));
        const folderSegments = item.tags.Folder?.length ? item.tags.Folder : (dirName ? [dirName] : []);

        const taxOut = computeTaxonomyAutoTags({
          filePath: item.filePath,
          displayName: item.displayName,
          fileExtension: item.fileExtension,
          folderSegments,
          metadata: nextMeta,
          profile,
          taxonomy,
        });
        nextMeta.needsClassification = taxOut.needsClassification;

        const prevTaxAuto: Record<string, string[]> = {};
        const keptAuto: Record<string, string[]> = {};
        for (const [k, vals] of Object.entries(item.autoAppliedTags ?? {})) {
          if (TAXONOMY_TAG_KEYS.has(k.toLowerCase())) {
            prevTaxAuto[k] = vals;
          } else {
            keptAuto[k] = vals;
          }
        }

        const { mergedTags, appliedAutoTags } = applyAutoTagsWithSuppression(
          item.tags,
          prevTaxAuto,
          item.suppressedAutoTags,
          taxOut.taxonomyTags
        );
        const nextAutoApplied = { ...keptAuto, ...appliedAutoTags };

        ctx.store.appendOp('ITEM_PATCH', {
          itemId: item.id,
          patch: {
            metadata: nextMeta,
            tags: mergedTags,
            autoAppliedTags: nextAutoApplied,
          },
        });

        const updatedState = ctx.store.getState();
        sendJson(res, 200, {
          ok: true,
          item: updatedState.items[item.id],
          status: ctx.store.getStatus(),
          catalog: updatedState,
        });
        return;
      }

      sendJson(res, 404, { error: `Unknown endpoint: ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof ReadOnlyCatalogError) {
        sendJson(res, 403, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

function serveStaticFile(staticDir: string, pathname: string, res: http.ServerResponse): void {
  const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = path.resolve(staticDir, safeRel);
  const resolvedRoot = path.resolve(staticDir);
  if (!target.startsWith(resolvedRoot)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const fallback = path.join(resolvedRoot, 'index.html');
    if (fs.existsSync(fallback)) {
      target = fallback;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('UI bundle not built yet. Run "npm run build" first.');
      return;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(target);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': buf.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
  });
  res.end(buf);
}
