/**
 * Isolated Neon + HTTP + WebSocket Integration Test Suite for Numio.
 *
 * SAFETY:
 * - Refuses to run unless TEST_DATABASE_URL and ALLOW_TEST_DB_WRITES=1 are explicitly set.
 * - Refuses to run if TEST_DATABASE_URL matches any DATABASE_URL<N> env var (protects production).
 * - Never logs secret values or database URLs.
 * - Deletes all synthetic users/threads/messages/call_logs it created in finally().
 *
 * Usage (local Node/Render entrypoint against a separate Neon test branch):
 *   TEST_DATABASE_URL="postgres://..." ALLOW_TEST_DB_WRITES=1 node scripts/test-neon-integration.mjs
 *
 * Usage (against a deployed staging Cloudflare Worker URL, with staging Neon DB):
 *   TARGET_BASE_URL="https://numio-staging.<subdomain>.workers.dev" TEST_DATABASE_URL="postgres://..." ALLOW_TEST_DB_WRITES=1 node scripts/test-neon-integration.mjs
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { WebSocket } from 'ws';

const testDbUrl = process.env.TEST_DATABASE_URL?.trim() || '';
const allowWrites = process.env.ALLOW_TEST_DB_WRITES === '1';
const externalBaseUrl = process.env.TARGET_BASE_URL?.trim().replace(/\/+$/, '') || '';

if (!testDbUrl || !allowWrites) {
  console.log('[SKIP] Neon integration suite requires TEST_DATABASE_URL and ALLOW_TEST_DB_WRITES=1 (separate test DB).');
  process.exit(0);
}

let prodUrls = [];
try {
  const parsedCfg = process.env.STORAGE_CONFIG ? JSON.parse(process.env.STORAGE_CONFIG) : null;
  if (parsedCfg && parsedCfg.database && typeof parsedCfg.database === 'object') {
    prodUrls = Object.values(parsedCfg.database).filter((v) => typeof v === 'string');
  }
} catch {
  // ignore parse errors
}
if (prodUrls.some((v) => v.trim() === testDbUrl)) {
  console.error('[ABORT] TEST_DATABASE_URL matches a database inside STORAGE_CONFIG. Refusing to write to production database.');
  process.exit(1);
}

function getCookieFromResponse(res, name) {
  const headers = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  for (const h of headers) {
    const match = h.match(new RegExp(`${name}=([^;]+)`));
    if (match) return `${name}=${match[1]}`;
  }
  return '';
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        const json = await res.json();
        if (json.databaseConfigured === true) return true;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function connectWs(wsUrl, cookie, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, {
      headers: cookie ? { Cookie: cookie } : undefined,
    });
    const events = [];
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('WebSocket auth timeout'));
    }, 10000);

    ws.on('open', () => {
      if (!cookie && token) {
        ws.send(JSON.stringify({ type: 'auth', token }));
      }
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        events.push(msg);
        if (msg.type === 'auth:ok') {
          clearTimeout(timer);
          resolve({ ws, events });
        }
      } catch {
        // ignore
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function waitForEvent(events, predicate, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for expected WebSocket event');
}

async function cleanupTestUsers(sql, userIds, numbers) {
  if (userIds.length === 0 && numbers.length === 0) return;
  try {
    if (userIds.length > 0) {
      await sql`DELETE FROM call_logs WHERE caller_user_id = ANY(${userIds}::text[]) OR callee_user_id = ANY(${userIds}::text[])`;
      await sql`DELETE FROM messages WHERE user_id = ANY(${userIds}::text[])`;
      await sql`DELETE FROM threads WHERE owner_user_id = ANY(${userIds}::text[]) OR peer_user_id = ANY(${userIds}::text[])`;
      await sql`DELETE FROM contacts WHERE owner_user_id = ANY(${userIds}::text[]) OR contact_user_id = ANY(${userIds}::text[])`;
      await sql`DELETE FROM sessions WHERE user_id = ANY(${userIds}::text[])`;
      await sql`DELETE FROM users WHERE id = ANY(${userIds}::text[])`;
    }
  } catch (err) {
    console.warn('[WARN] Cleanup incomplete:', err instanceof Error ? err.name : 'UnknownError');
  }
}

async function run() {
  const sql = neon(testDbUrl);
  let child = null;
  let baseUrl = externalBaseUrl;
  const createdUserIds = [];
  const createdNumbers = [];
  let ws1 = null;
  let ws2 = null;

  try {
    if (!baseUrl) {
      const port = 4011;
      baseUrl = `http://127.0.0.1:${port}`;
      child = spawn('npx', ['tsx', 'server.ts'], {
        env: {
          ...process.env,
          NODE_ENV: 'development',
          PORT: String(port),
          STORAGE_CONFIG: JSON.stringify({ database: { DATABASE_URL1: testDbUrl } }),
          SESSION_SECRET: process.env.TEST_SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }

    const ready = await waitForHealth(baseUrl);
    assert.ok(ready, 'Target server did not report databaseConfigured=true');

    const wsBase = baseUrl.replace(/^http/, 'ws') + '/ws';
    const testPassword = `Test-${crypto.randomBytes(9).toString('base64url')}`;

    // 1. Generate & signup 2 synthetic users
    const gen1 = await (await fetch(`${baseUrl}/api/auth/generate-number`)).json();
    const gen2 = await (await fetch(`${baseUrl}/api/auth/generate-number`)).json();
    const num1 = gen1.numioNumber;
    const num2 = gen2.numioNumber;
    assert.match(num1, /^\d{11}$/);
    assert.match(num2, /^\d{11}$/);
    createdNumbers.push(num1, num2);

    const signup1Res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ numioNumber: num1, password: testPassword }),
    });
    assert.equal(signup1Res.status, 201, `signup1 failed: ${signup1Res.status}`);
    const signup1 = await signup1Res.json();
    createdUserIds.push(signup1.user.id);

    const signup2Res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ numioNumber: num2, password: testPassword }),
    });
    assert.equal(signup2Res.status, 201, `signup2 failed: ${signup2Res.status}`);
    const signup2 = await signup2Res.json();
    createdUserIds.push(signup2.user.id);
    console.log('[PASS] User signup (2 synthetic accounts)');

    // 2. Duplicate signup rejected
    const dupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ numioNumber: num1, password: testPassword }),
    });
    assert.equal(dupRes.status, 409);

    // 3. Login & cookie session verification
    const login1Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ numioNumber: num1, password: testPassword }),
    });
    assert.equal(login1Res.status, 200);
    const cookie1 = getCookieFromResponse(login1Res, 'numio_session');
    const login1 = await login1Res.json();
    assert.ok(cookie1 || login1.token, 'expected session cookie or token');

    const login2Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ numioNumber: num2, password: testPassword }),
    });
    assert.equal(login2Res.status, 200);
    const cookie2 = getCookieFromResponse(login2Res, 'numio_session');
    const login2 = await login2Res.json();

    const authHeaders1 = cookie1 ? { Cookie: cookie1 } : { Authorization: `Bearer ${login1.token}` };
    const authHeaders2 = cookie2 ? { Cookie: cookie2 } : { Authorization: `Bearer ${login2.token}` };

    const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders1 });
    assert.equal(meRes.status, 200);
    console.log('[PASS] Login & /api/auth/me session verification');

    // 4. Contacts + create chat thread + send/read message
    const contactRes = await fetch(`${baseUrl}/api/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders1 },
      body: JSON.stringify({ numioNumber: num2, nickname: 'اختبار مؤقت' }),
    });
    assert.equal(contactRes.status, 201);
    const contactJson = await contactRes.json();

    const chatRes = await fetch(`${baseUrl}/api/contacts/${contactJson.contact.id}/chat`, {
      method: 'POST',
      headers: { ...authHeaders1 },
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    const thread1Id = chatJson.threadId;

    // 5. WebSocket: user1 via Cookie, user2 via explicit auth message
    const conn1 = await connectWs(wsBase, cookie1, login1.token);
    ws1 = conn1.ws;
    const conn2 = await connectWs(wsBase, '', login2.token);
    ws2 = conn2.ws;
    console.log('[PASS] WebSocket auth (cookie + message-based)');

    // 6. Send message & verify realtime delivery + DB read
    const sendRes = await fetch(`${baseUrl}/api/threads/${encodeURIComponent(thread1Id)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders1 },
      body: JSON.stringify({ text: 'رسالة اختبار تكامل' }),
    });
    assert.equal(sendRes.status, 201);
    await waitForEvent(conn2.events, (e) => e.type === 'message:new' && e.message?.text === 'رسالة اختبار تكامل');
    const threads2 = await (await fetch(`${baseUrl}/api/threads`, { headers: authHeaders2 })).json();
    assert.ok(threads2.threads.length >= 1);
    console.log('[PASS] Send/read message + realtime delivery');

    // 7. Call invite -> accept -> end -> verify call_logs history
    const callId = `it-${crypto.randomUUID().slice(0, 12)}`;
    ws1.send(JSON.stringify({ type: 'call:invite', callId, callType: 'audio', threadId: thread1Id }));
    await waitForEvent(conn2.events, (e) => e.type === 'call:incoming' && e.callId === callId);
    ws2.send(JSON.stringify({ type: 'call:accept', callId }));
    await waitForEvent(conn1.events, (e) => e.type === 'call:accepted' && e.callId === callId);
    ws1.send(JSON.stringify({ type: 'call:end', callId }));
    await waitForEvent(conn2.events, (e) => e.type === 'call:log_updated');
    const historyRes = await fetch(`${baseUrl}/api/calls/history`, { headers: authHeaders1 });
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.ok(historyJson.calls.some((c) => c.peerNumioNumber === num2));
    console.log('[PASS] Call signaling + call_logs persistence + history API');

    // 8. Logout & revoked session check
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { ...authHeaders1 },
    });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders1 });
    assert.equal(meAfterLogout.status, 401);
    console.log('[PASS] Logout & session revocation');

    console.log('[DONE] All Neon integration checks passed.');
  } finally {
    if (ws1) ws1.terminate();
    if (ws2) ws2.terminate();
    if (child && !child.killed) child.kill('SIGTERM');
    await cleanupTestUsers(sql, createdUserIds, createdNumbers);
  }
}

run().catch((err) => {
  console.error('[FAIL]', err instanceof Error ? err.message : err);
  process.exit(1);
});
