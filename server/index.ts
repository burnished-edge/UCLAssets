import http from 'node:http';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { createRequestHandler, type ServerContext } from './api/routes.js';
import { StreamWatcherManager } from './services/streamWatcher.js';
import { CatalogStore } from './store/catalogStore.js';

export interface StartedServer {
  server: http.Server;
  port: number;
  token: string;
  url: string;
  store: CatalogStore;
  streamWatcher: StreamWatcherManager;
  close: () => Promise<void>;
}

export async function startServer(opts?: {
  port?: number;
  token?: string;
  configDir?: string;
  appRoot?: string;
  staticDir?: string;
}): Promise<StartedServer> {
  const store = new CatalogStore({
    configDir: opts?.configDir,
    appRoot: opts?.appRoot,
  });
  const streamWatcher = new StreamWatcherManager(store);
  streamWatcher.refreshWatchers();

  const token = opts?.token ?? process.env.UCLASSETS_TOKEN ?? uuidv4();
  const staticDir =
    opts?.staticDir ?? path.resolve(opts?.appRoot ?? process.cwd(), 'windows', 'web');

  const ctx: ServerContext = {
    store,
    streamWatcher,
    token,
    staticDir,
    dragTrayItemIds: [],
  };

  const server = http.createServer(createRequestHandler(ctx));
  const listenPort = opts?.port ?? Number(process.env.UCLASSETS_PORT ?? 4173);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  const url = `http://127.0.0.1:${actualPort}/?token=${encodeURIComponent(token)}`;

  const pollTimer = setInterval(() => {
    try {
      store.sync();
    } catch {
      // ignore transient poll errors
    }
  }, 3000);

  return {
    server,
    port: actualPort,
    token,
    url,
    store,
    streamWatcher,
    async close() {
      clearInterval(pollTimer);
      streamWatcher.stopAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// Run when executed directly as CLI entry point
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('server/index.ts') || process.argv[1].endsWith('server/index.js'));

if (isMain) {
  startServer()
    .then((started) => {
      console.log(`UCLAssets server listening at ${started.url}`);
    })
    .catch((err) => {
      console.error('Failed to start UCLAssets server:', err);
      process.exit(1);
    });
}
