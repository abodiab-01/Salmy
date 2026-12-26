import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExpressApp } from './server/app.ts';
import {
  ensurePanelSchema,
  ensureSchema,
  isDatabaseConfigured,
  isPanelDatabaseConfigured,
} from './server/db.ts';
import { ensureSessionVaultReady } from './server/sessionVault.ts';
import { getStorageManager, runStartupShardingInit } from './server/sharding/index.ts';
import { attachRealtimeServer, type RealtimeHub } from './server/ws.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

async function createApp() {
  if (isDatabaseConfigured()) {
    await ensureSessionVaultReady().catch((err) => {
      console.warn('Deferred session vault init:', err instanceof Error ? err.name : 'Error');
    });
  }

  const httpServer = http.createServer();
  const realtime: RealtimeHub = attachRealtimeServer(httpServer);
  const app = createExpressApp(realtime);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Not found');
      }
    });
  }

  httpServer.on('request', app);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Numio server listening on http://0.0.0.0:${PORT}`);
    const storageError = getStorageManager().getConfigError();
    if (storageError) {
      console.warn(`[STORAGE_CONFIG] ${storageError}`);
    }
    if (isDatabaseConfigured()) {
      void ensureSchema().catch((err) => {
        console.error('Startup site_data schema init failed:', err instanceof Error ? err.name : 'UnknownError');
      });
    }
    if (isPanelDatabaseConfigured()) {
      void ensurePanelSchema().catch((err) => {
        console.error('Startup panel_data schema init failed:', err instanceof Error ? err.name : 'UnknownError');
      });
    }
    void runStartupShardingInit().catch((err) => {
      console.warn('Startup sharding inspection deferred:', err instanceof Error ? err.name : 'UnknownError');
    });
  });
}

createApp().catch((err) => {
  console.error('Failed to start Numio server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
