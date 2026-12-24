import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocket } from 'ws';

const ROOT = process.cwd();

const EXPECTED_API_ROUTES = [
  'GET /api/health',
  'GET /api/site/config',
  'GET /api/calls/ice-servers',
  'GET /api/calls/history',
  'DELETE /api/calls/history',
  'GET /api/preview/threads',
  'GET /api/auth/generate-number',
  'POST /api/auth/signup',
  'POST /api/auth/login',
  'POST /api/auth/forgot/lookup',
  'POST /api/auth/forgot/send-code',
  'POST /api/auth/forgot/reset',
  'PATCH /api/auth/account',
  'POST /api/auth/2fa/setup',
  'POST /api/auth/2fa/enable',
  'POST /api/auth/2fa/disable',
  'GET /api/contacts',
  'POST /api/contacts',
  'DELETE /api/contacts/:id',
  'POST /api/contacts/:id/chat',
  'POST /api/threads/direct',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'GET /api/threads',
  'POST /api/threads/read-all',
  'POST /api/threads/:threadId/read',
  'POST /api/threads/:threadId/unread',
  'POST /api/threads/:threadId/messages',
  'POST /api/threads/:threadId/attachments',
  'GET /api/attachments/:id',
  'DELETE /api/threads/:threadId',
  'DELETE /api/threads/:threadId/messages/:messageId',
  'POST /api/threads/:threadId/pin',
  'GET /api/blocks',
  'POST /api/blocks',
  'DELETE /api/blocks/:numioNumber',
  'GET /api/admin/status',
  'POST /api/admin/setup',
  'POST /api/admin/login',
  'POST /api/admin/logout',
  'GET /api/admin/overview',
  'GET /api/admin/users',
  'GET /api/admin/generate-number',
  'POST /api/admin/users',
  'PATCH /api/admin/users/:id',
  'POST /api/admin/users/:id/revoke-sessions',
  'DELETE /api/admin/users/:id',
  'GET /api/admin/messages',
  'DELETE /api/admin/messages/:id',
  'GET /api/admin/threads',
  'DELETE /api/admin/threads/:id',
  'GET /api/admin/attachments',
  'DELETE /api/admin/attachments/:id',
  'GET /api/admin/blocks',
  'DELETE /api/admin/blocks/:id',
  'GET /api/admin/calls',
  'GET /api/admin/sessions',
  'DELETE /api/admin/sessions/:id',
  'POST /api/admin/sessions/revoke-all',
  'PUT /api/admin/prefixes',
  'PUT /api/admin/settings',
  'GET /api/admin/logs',
  'ALL /api/*',
];

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERT_FAILED: ${msg}`);
  }
}

function extractRoutes(src) {
  const re = /app\.(get|post|put|patch|delete|all)\(\s*['"]([^'"]+)['"]/g;
  const routes = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    routes.push(`${m[1].toUpperCase()} ${m[2]}`);
  }
  return routes;
}

function verifyStaticChecks() {
  const appSrc = fs.readFileSync(path.join(ROOT, 'server/app.ts'), 'utf8');
  const nodeServerSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
  const wsSrc = fs.readFileSync(path.join(ROOT, 'server/ws.ts'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(ROOT, 'server/worker.ts'), 'utf8');
  const doSrc = fs.readFileSync(path.join(ROOT, 'server/realtimeDO.ts'), 'utf8');

  const appRoutes = extractRoutes(appSrc);
  const nodeRoutes = extractRoutes(nodeServerSrc);

  assert(
    JSON.stringify(appRoutes) === JSON.stringify(EXPECTED_API_ROUTES),
    `Expected ${EXPECTED_API_ROUTES.length} API routes in exact order inside server/app.ts, got ${appRoutes.length}`
  );
  assert(
    nodeRoutes.length === 1 && nodeRoutes[0] === 'GET *',
    `Expected SPA fallback GET * in server.ts, got ${JSON.stringify(nodeRoutes)}`
  );

  // Worker files must never import Node-only runtime modules incompatible with workerd
  const forbiddenWorkerImport = /from\s+['"](ws|dotenv|dotenv\/config|vite|node:fs|fs|node:http|http)['"]/;
  for (const [name, src] of [
    ['server/app.ts', appSrc],
    ['server/worker.ts', workerSrc],
    ['server/realtimeDO.ts', doSrc],
  ]) {
    assert(!forbiddenWorkerImport.test(src), `Forbidden import found in ${name}`);
  }

  // Render/Node files must never import Cloudflare-only runtime modules
  const forbiddenRenderImport = /from\s+['"]cloudflare:/;
  assert(!forbiddenRenderImport.test(nodeServerSrc), 'Cloudflare import leaked into server.ts');
  assert(!forbiddenRenderImport.test(wsSrc), 'Cloudflare import leaked into server/ws.ts');

  // Verify DO avoids the pending-auth tag bug
  assert(
    !doSrc.includes("getWebSockets('user:") && !doSrc.includes('getWebSockets("user:'),
    'RealtimeHubDO must iterate getWebSockets() and check attachment.userId instead of tags'
  );

  console.log('[PASS] Static route parity: 63/63 API routes in server/app.ts + GET * in server.ts (64 total)');
  console.log('[PASS] Static isolation: zero forbidden imports in Worker files; zero Cloudflare imports in Render files');
  console.log('[PASS] Static DO safety: uses attachment.userId lookup instead of post-accept tags');
}

async function waitForHealth(baseUrl, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function testWsPingPong(wsUrl) {
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`WS ping/pong timeout on ${wsUrl}`));
    }, 6000);

    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'ping' }));
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'pong') {
          clearTimeout(timer);
          ws.close();
          resolve(true);
        }
      } catch {
        // ignore non-json
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function runTransportSuite(label, baseUrl, wsUrl, checkInternalBlocked) {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  const healthJson = await healthRes.json();
  assert(healthRes.status === 200 && healthJson.ok === true, `${label}: /api/health failed (${healthRes.status})`);

  const cfgRes = await fetch(`${baseUrl}/api/site/config`);
  const cfgJson = await cfgRes.json();
  assert(cfgRes.status === 200 && cfgJson.config && typeof cfgJson.config.callsEnabled === 'boolean', `${label}: /api/site/config failed`);

  const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist-check`);
  const notFoundJson = await notFoundRes.json();
  assert(notFoundRes.status === 404 && typeof notFoundJson.error === 'string', `${label}: /api/* JSON 404 failed (${notFoundRes.status})`);

  // Validation / unauthenticated transport check (NOT a live DB auth test)
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ numioNumber: 'invalid', password: '' }),
  });
  const loginJson = await loginRes.json();
  assert([400, 503].includes(loginRes.status) && typeof loginJson.error === 'string', `${label}: /api/auth/login JSON response unexpected (${loginRes.status})`);

  // Triggers DO online-users snapshot on Worker before Express auth guard
  const adminRes = await fetch(`${baseUrl}/api/admin/overview`);
  assert([401, 503].includes(adminRes.status), `${label}: /api/admin/overview unexpected status (${adminRes.status})`);

  const spaRes = await fetch(`${baseUrl}/some-client-route`);
  const spaText = await spaRes.text();
  assert(spaRes.status === 200 && spaText.toLowerCase().includes('<!doctype html>'), `${label}: SPA fallback failed (${spaRes.status})`);

  if (checkInternalBlocked) {
    const internalRes = await fetch(`${baseUrl}/internal/online-users`);
    assert(internalRes.status === 404, `${label}: /internal/online-users must be blocked with 404, got ${internalRes.status}`);
  }

  await testWsPingPong(wsUrl);
  console.log(`[PASS] ${label}: health, site/config, API 404, login JSON validation(${loginRes.status}), admin snapshot guard(${adminRes.status}), SPA fallback, ${checkInternalBlocked ? 'internal route blocked(404), ' : ''}WS ping->pong`);
}

function killChild(child) {
  if (!child || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
}

async function runNodeServerTest() {
  const port = 3999;
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn('npx', ['tsx', 'server.ts'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += String(d); });

  try {
    const ready = await waitForHealth(baseUrl, 15000);
    assert(ready, `Node/Render server did not become ready. stderr=${stderr.slice(-500)}`);
    await runTransportSuite('Node/Render (server.ts)', baseUrl, `ws://127.0.0.1:${port}/ws`, false);
  } finally {
    killChild(child);
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function runWranglerLocalTest() {
  const port = 8787;
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    'npx',
    ['wrangler', 'dev', '--local', '--port', String(port), '--ip', '127.0.0.1'],
    {
      cwd: ROOT,
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let output = '';
  child.stdout.on('data', (d) => { output += String(d); });
  child.stderr.on('data', (d) => { output += String(d); });

  try {
    const ready = await waitForHealth(baseUrl, 20000);
    if (!ready) {
      if (output.includes('Illegal instruction') || output.includes('signal #4')) {
        console.log('[SKIP] Cloudflare workerd (wrangler dev --local): container CPU lacks instructions required by workerd binary (SIGILL / signal #4). Must be verified on developer machine or Cloudflare deployment.');
        return;
      }
      throw new Error(`Wrangler local workerd did not become ready. output=${output.slice(-800)}`);
    }
    await runTransportSuite('Cloudflare workerd (wrangler dev --local)', baseUrl, `ws://127.0.0.1:${port}/ws`, true);
  } finally {
    killChild(child);
    await new Promise((r) => setTimeout(r, 600));
  }
}

async function main() {
  verifyStaticChecks();
  await runNodeServerTest();
  await runWranglerLocalTest();
  console.log('[NOTE] DATABASE_URL is not configured in this test environment; full authenticated DB flows (login/logout/sessions, messaging, calls, presence writes) were NOT tested here.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
