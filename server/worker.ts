import { AsyncLocalStorage } from 'node:async_hooks';
import { httpServerHandler } from 'cloudflare:node';
import { createExpressApp } from './app.ts';
import { RealtimeHubDO, type InternalRealtimeEvent } from './realtimeDO.ts';
import type { RealtimeHub } from './realtimeTypes.ts';
import { getStorageManager } from './sharding/storageManager.ts';
import { syncWorkerEnv, type WorkerEnv } from './workerEnv.ts';

export { RealtimeHubDO };

interface RequestRealtimeContext {
  env: WorkerEnv;
  ctx: ExecutionContext;
  onlineUserIds: Set<string>;
}

const DO_HUB_NAME = 'global';
const INTERNAL_HUB_ORIGIN = 'https://hub';
const WORKER_EXPRESS_PORT = 3000;

const ONLINE_SNAPSHOT_PATHS = new Set([
  '/api/admin/overview',
  '/api/admin/users',
  '/api/admin/sessions',
]);

const realtimeContext = new AsyncLocalStorage<RequestRealtimeContext>();

function getHubStub(env: WorkerEnv): DurableObjectStub | null {
  if (!env.REALTIME_HUB) return null;
  const id = env.REALTIME_HUB.idFromName(DO_HUB_NAME);
  return env.REALTIME_HUB.get(id);
}

function dispatchRealtimeEvent(payload: InternalRealtimeEvent): boolean {
  const store = realtimeContext.getStore();
  if (!store) {
    console.warn(`realtimeContext missing while dispatching ${payload.action}`);
    return false;
  }
  const stub = getHubStub(store.env);
  if (!stub) {
    console.warn(`REALTIME_HUB binding missing while dispatching ${payload.action}`);
    return false;
  }
  const task = stub
    .fetch(`${INTERNAL_HUB_ORIGIN}/internal/event`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    .then(() => undefined)
    .catch(() => undefined);
  store.ctx.waitUntil(task);
  return true;
}

async function fetchOnlineUserIdsSnapshot(env: WorkerEnv): Promise<Set<string>> {
  try {
    const stub = getHubStub(env);
    if (!stub) return new Set();
    const res = await stub.fetch(`${INTERNAL_HUB_ORIGIN}/internal/online-users`, {
      method: 'GET',
    });
    if (!res.ok) return new Set();
    const data = (await res.json()) as { onlineUserIds?: unknown };
    if (Array.isArray(data.onlineUserIds)) {
      return new Set(data.onlineUserIds.filter((id): id is string => typeof id === 'string'));
    }
  } catch {
    // Non-fatal snapshot failure; fall back to empty set
  }
  return new Set();
}

const workerRealtimeHub: RealtimeHub = {
  isUserOnline: (userId) => realtimeContext.getStore()?.onlineUserIds.has(userId) ?? false,
  getOnlineUsers: (userIds) => {
    const online = realtimeContext.getStore()?.onlineUserIds;
    if (!online) return [];
    const result: string[] = [];
    for (const id of userIds) {
      if (id && online.has(id)) result.push(id);
    }
    return result;
  },
  getOnlineUserCount: () => realtimeContext.getStore()?.onlineUserIds.size ?? 0,
  sendToUser: (userId, event) =>
    dispatchRealtimeEvent({ action: 'sendToUser', userId, event }),
  notifyNewMessage: (params) => {
    dispatchRealtimeEvent({ action: 'notifyNewMessage', ...params });
  },
  broadcastReadReceipt: (params) => {
    if (params.messageIds.length === 0) return;
    dispatchRealtimeEvent({ action: 'broadcastReadReceipt', ...params });
  },
  broadcastUnreadChanged: (params) => {
    dispatchRealtimeEvent({ action: 'broadcastUnreadChanged', ...params });
  },
  broadcastMessageDeleted: (params) => {
    dispatchRealtimeEvent({ action: 'broadcastMessageDeleted', ...params });
  },
  broadcastPinChanged: (params) => {
    dispatchRealtimeEvent({ action: 'broadcastPinChanged', ...params });
  },
  broadcastThreadDeleted: (params) => {
    dispatchRealtimeEvent({ action: 'broadcastThreadDeleted', ...params });
  },
  broadcastBlockChanged: (params) => {
    dispatchRealtimeEvent({ action: 'broadcastBlockChanged', ...params });
  },
  disconnectUser: (userId) => {
    dispatchRealtimeEvent({ action: 'disconnectUser', userId });
  },
  scheduleBackground: (task) => {
    const safeTask = task.then(() => undefined).catch((err) => {
      console.error('Background task failed:', err instanceof Error ? err.message : err);
    });
    const store = realtimeContext.getStore();
    if (store) {
      store.ctx.waitUntil(safeTask);
    }
  },
};

const app = createExpressApp(workerRealtimeHub);
app.listen(WORKER_EXPRESS_PORT);
const expressHandler = httpServerHandler({ port: WORKER_EXPRESS_PORT });

export default {
  async fetch(
    request: Request<unknown, IncomingRequestCfProperties>,
    env: WorkerEnv,
    ctx: ExecutionContext
  ): Promise<Response> {
    syncWorkerEnv(env);
    getStorageManager().reloadFromEnv();
    const url = new URL(request.url);
    const normalizedPath = url.pathname.replace(/\/+$/, '') || '/';

    // Never expose internal Durable Object control endpoints publicly
    if (normalizedPath === '/internal' || normalizedPath.startsWith('/internal/')) {
      return new Response('Not found', { status: 404 });
    }

    // Route WebSocket upgrades directly to the global RealtimeHub Durable Object
    if (normalizedPath === '/ws') {
      const stub = getHubStub(env);
      if (!stub) {
        return new Response('Realtime hub unavailable', { status: 503 });
      }
      return stub.fetch(request);
    }

    // Route all API traffic through Express via cloudflare:node httpServerHandler
    if (normalizedPath === '/api' || normalizedPath.startsWith('/api/')) {
      const needsOnlineSnapshot =
        request.method === 'GET' && ONLINE_SNAPSHOT_PATHS.has(normalizedPath);
      const onlineUserIds = needsOnlineSnapshot
        ? await fetchOnlineUserIdsSnapshot(env)
        : new Set<string>();

      const handleExpressFetch = expressHandler.fetch;
      if (!handleExpressFetch) {
        return Response.json({ error: 'تعذر تشغيل خادم API حالياً.' }, { status: 500 });
      }

      try {
        return await realtimeContext.run({ env, ctx, onlineUserIds }, () =>
          handleExpressFetch(request, env, ctx)
        );
      } catch (err) {
        console.error('Worker Express handler error:', err instanceof Error ? err.name : 'UnknownError');
        return Response.json({ error: 'حدث خطأ داخلي في الخادم.' }, { status: 500 });
      }
    }

    // Static assets + SPA fallback
    if (!env.ASSETS) {
      return new Response('Not found', { status: 404 });
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
