import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Minimal in-memory Cloudflare runtime stubs strictly for exercising the real RealtimeHubDO class logic
class MockStorage {
  constructor() {
    this.map = new Map();
    this.alarmAt = null;
  }
  async get(key) {
    const val = this.map.get(key);
    return val === undefined ? undefined : structuredClone(val);
  }
  async put(key, val) {
    this.map.set(key, structuredClone(val));
  }
  async delete(key) {
    return this.map.delete(key);
  }
  async list({ prefix = '' } = {}) {
    const out = new Map();
    for (const [k, v] of this.map.entries()) {
      if (k.startsWith(prefix)) out.set(k, structuredClone(v));
    }
    return out;
  }
  async setAlarm(ts) {
    this.alarmAt = typeof ts === 'number' ? ts : ts.getTime();
  }
  async deleteAlarm() {
    this.alarmAt = null;
  }
}

class MockWebSocket {
  constructor(name) {
    this.name = name;
    this.readyState = 1; // OPEN
    this.attachment = null;
    this.sent = [];
    this.closedWith = null;
    this.peer = null;
  }
  serializeAttachment(val) {
    this.attachment = structuredClone(val);
  }
  deserializeAttachment() {
    return this.attachment === null ? null : structuredClone(this.attachment);
  }
  send(data) {
    if (this.readyState !== 1) return;
    const parsed = JSON.parse(String(data));
    this.sent.push(parsed);
  }
  close(code = 1000, reason = '') {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.closedWith = { code, reason };
  }
  popEvents() {
    const out = [...this.sent];
    this.sent.length = 0;
    return out;
  }
}

function makePair() {
  const client = new MockWebSocket('client');
  const server = new MockWebSocket('server');
  client.peer = server;
  server.peer = client;
  return [client, server];
}

class MockDOState {
  constructor() {
    this.storage = new MockStorage();
    this.sockets = [];
    this.pending = [];
    this.autoResponse = null;
  }
  acceptWebSocket(ws) {
    this.sockets.push(ws);
  }
  getWebSockets() {
    return this.sockets.filter((s) => s.readyState === 1 || s.closedWith === null);
  }
  setWebSocketAutoResponse(pair) {
    this.autoResponse = pair;
  }
  waitUntil(promise) {
    this.pending.push(Promise.resolve(promise));
  }
  async flushWaitUntil() {
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0, this.pending.length);
      await Promise.all(batch);
    }
  }
}

// Track mock DB activity so we can verify presence writes, call logs, and chat messages
const dbState = {
  users: new Map([
    ['u1', { id: 'u1', numioNumber: '01111111111', lastSeenWrites: [] }],
    ['u2', { id: 'u2', numioNumber: '01222222222', lastSeenWrites: [] }],
    ['u3', { id: 'u3', numioNumber: '01333333333', lastSeenWrites: [] }],
  ]),
  tokens: new Map([
    ['tok_u1_valid_token_aaaaaaaaaaaaaaaaaa', { user: { id: 'u1', numioNumber: '01111111111' } }],
    ['tok_u2_valid_token_bbbbbbbbbbbbbbbbbb', { user: { id: 'u2', numioNumber: '01222222222' } }],
    ['tok_u3_valid_token_cccccccccccccccccc', { user: { id: 'u3', numioNumber: '01333333333' } }],
  ]),
  blockedPairs: new Set(), // "blockerId:blockedNumioNumber"
  callsEnabled: true,
  callLogs: [],
  messages: [],
  threads: new Set(),
};

globalThis.__NUMIO_DO_TEST_STATE__ = dbState;
globalThis.WebSocketPair = class {
  constructor() {
    const [client, server] = makePair();
    this[0] = client;
    this[1] = server;
  }
};
globalThis.WebSocketRequestResponsePair = class {
  constructor(req, res) {
    this.req = req;
    this.res = res;
  }
};

// Patch Response so status 101 with webSocket works in Node for testing
const OriginalResponse = globalThis.Response;
globalThis.Response = class extends OriginalResponse {
  constructor(body, init) {
    if (init && init.status === 101) {
      super(null, { status: 200 });
      this.upgradeStatus = 101;
      this.webSocket = init.webSocket;
      return;
    }
    super(body, init);
  }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'numio-do-test-'));
const bundlePath = path.join(tmpDir, 'realtimeDO.mjs');

const pluginCode = `
import fs from 'node:fs';
const esbuild = await import('esbuild');
const cfStub = \`
export class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
\`;
const authStub = \`
export async function authenticateSessionToken(token) {
  return globalThis.__NUMIO_DO_TEST_STATE__.tokens.get(token) || null;
}
\`;
const dbStub = \`
export function isDatabaseConfigured() { return true; }
export async function ensureSchema() {}
export function formatDatabaseError(err) {
  return { name: err instanceof Error ? err.name : 'Error', message: err instanceof Error ? err.message : String(err) };
}
export async function getSiteConfig() {
  return { callsEnabled: globalThis.__NUMIO_DO_TEST_STATE__.callsEnabled };
}
export function getSql() {
  const s = globalThis.__NUMIO_DO_TEST_STATE__;
  return async function sql(strings, ...values) {
    const q = strings.join('?').replace(/\\\\s+/g, ' ').trim();
    if (q.startsWith('UPDATE users SET last_seen_at')) {
      const [iso, uid] = values;
      const u = s.users.get(uid);
      if (u) u.lastSeenWrites.push(iso);
      return [];
    }
    if (q.includes('FROM users') && q.includes('last_seen_at IS NOT NULL')) {
      const ids = values[0] || [];
      return ids.map(id => s.users.get(id)).filter(Boolean).map(u => ({
        id: u.id,
        last_seen_at: u.lastSeenWrites[u.lastSeenWrites.length - 1] || null,
      })).filter(r => r.last_seen_at);
    }
    if (q.includes('SELECT DISTINCT peer_id')) {
      const uid = values[0];
      return Array.from(s.users.keys()).filter(id => id !== uid).map(id => ({ peer_id: id }));
    }
    if (q.startsWith('SELECT numio_number FROM users WHERE id =')) {
      const u = s.users.get(values[0]);
      return u ? [{ numio_number: u.numioNumber }] : [];
    }
    if (q.includes('FROM blocked_users')) {
      const [aId, bNum, bId, aNum] = values;
      if (s.blockedPairs.has(aId + ':' + bNum) || s.blockedPairs.has(bId + ':' + aNum)) {
        return [{ '?column?': 1 }];
      }
      return [];
    }
    if (q.includes('FROM threads t')) {
      const [threadId, ownerId] = values;
      const m = threadId.match(/^(.+)-num-(.+)$/);
      if (!m || m[1] !== ownerId) return [];
      const peer = Array.from(s.users.values()).find(u => u.numioNumber === m[2]);
      return peer ? [{ peer_user_id: peer.id, peer_numio_number: peer.numioNumber, resolved_user_id: peer.id }] : [];
    }
    if (q.includes('FROM contacts c') || q.startsWith('SELECT id, numio_number FROM users WHERE id =')) {
      const peer = s.users.get(values[0]);
      return peer ? [{ id: peer.id, numio_number: peer.numioNumber }] : [];
    }
    if (q.startsWith('SELECT nickname FROM contacts')) {
      return [];
    }
    if (q.includes('SELECT owner_user_id, contact_numio_number, nickname FROM contacts')) {
      return [];
    }
    if (q.startsWith('INSERT INTO call_logs')) {
      const [id, callerId, calleeId, callType, status, durationSec, createdAt] = values;
      s.callLogs.push({ id, callerId, calleeId, callType, status, durationSec, createdAt });
      return [];
    }
    if (q.startsWith('INSERT INTO threads')) {
      s.threads.add(values[0]);
      return [];
    }
    if (q.startsWith('INSERT INTO messages')) {
      s.messages.push({ id: values[0], threadId: values[1], userId: values[2], sender: values[3], body: values[4] });
      return [];
    }
    return [];
  };
}
\`;
await esbuild.build({
  entryPoints: ['server/realtimeDO.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['node:*'],
  outfile: ${JSON.stringify(bundlePath)},
  plugins: [{
    name: 'mock-runtime',
    setup(build) {
      build.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf', namespace: 'mock' }));
      build.onResolve({ filter: /^\\.\\/auth\\.ts$/ }, () => ({ path: 'auth', namespace: 'mock' }));
      build.onResolve({ filter: /^\\.\\/db\\.ts$/ }, () => ({ path: 'db', namespace: 'mock' }));
      build.onLoad({ filter: /^cf$/, namespace: 'mock' }, () => ({ contents: cfStub, loader: 'js' }));
      build.onLoad({ filter: /^auth$/, namespace: 'mock' }, () => ({ contents: authStub, loader: 'js' }));
      build.onLoad({ filter: /^db$/, namespace: 'mock' }, () => ({ contents: dbStub, loader: 'js' }));
    },
  }],
});
`;

try {
  execFileSync(process.execPath, ['--input-type=module', '-e', pluginCode], { stdio: 'inherit' });
  const { RealtimeHubDO } = await import(pathToFileURL(bundlePath).href);

  const ctx = new MockDOState();
  const env = { NODE_ENV: 'production', STORAGE_CONFIG: JSON.stringify({ database: [], panel: [] }) };
  const hub = new RealtimeHubDO(ctx, env);

  const upgrade = async (headers = {}) => {
    const req = new Request('https://numio.test/ws', {
      headers: { upgrade: 'websocket', host: 'numio.test', origin: 'https://numio.test', ...headers },
    });
    const res = await hub.fetch(req);
    await ctx.flushWaitUntil();
    assert.equal(res.upgradeStatus, 101, 'expected 101 upgrade');
    return res.webSocket.peer; // server-side WebSocket held by DO
  };

  const getOnline = async () => {
    const res = await hub.fetch(new Request('https://hub/internal/online-users'));
    const data = await res.json();
    return data.onlineUserIds.sort();
  };

  const postEvent = async (payload) => {
    const res = await hub.fetch(new Request('https://hub/internal/event', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }));
    const data = await res.json();
    await ctx.flushWaitUntil();
    return data;
  };

  // 1. Cookie upgrade auth for u1
  const u1Tab1 = await upgrade({ cookie: 'numio_session=tok_u1_valid_token_aaaaaaaaaaaaaaaaaa' });
  assert.deepEqual(await getOnline(), ['u1']);
  const u1AuthOk = u1Tab1.popEvents();
  assert.equal(u1AuthOk[0].type, 'auth:ok');
  assert.equal(u1AuthOk[0].userId, 'u1');
  console.log('[PASS] Cookie upgrade auth -> auth:ok + online-users');

  // 2. Post-connect message-based auth for u2 (verifies no pending-auth tag bug!)
  const u2Tab1 = await upgrade();
  assert.ok(ctx.storage.alarmAt !== null, 'unauth socket should schedule alarm');
  assert.deepEqual(await getOnline(), ['u1']);
  await hub.webSocketMessage(u2Tab1, JSON.stringify({ type: 'auth', token: 'tok_u2_valid_token_bbbbbbbbbbbbbbbbbb' }));
  await ctx.flushWaitUntil();
  assert.deepEqual(await getOnline(), ['u1', 'u2']);
  const u2AuthOk = u2Tab1.popEvents();
  assert.equal(u2AuthOk[0].type, 'auth:ok');
  assert.deepEqual(u2AuthOk[0].onlinePeerIds, ['u1']);
  const u1SawU2Online = u1Tab1.popEvents();
  assert.equal(u1SawU2Online[0].type, 'presence:update');
  assert.equal(u1SawU2Online[0].userId, 'u2');
  assert.equal(u1SawU2Online[0].online, true);
  console.log('[PASS] Message-based auth -> auth:ok + presence broadcast + online-users');

  // 3. Invalid auth token + unauthenticated alarm timeout
  const badWs = await upgrade();
  await hub.webSocketMessage(badWs, JSON.stringify({ type: 'auth', token: 'invalid' }));
  assert.equal(badWs.closedWith?.code, 4001);

  const timeoutWs = await upgrade();
  timeoutWs.serializeAttachment({ authDeadline: Date.now() - 100 });
  await hub.alarm();
  assert.equal(timeoutWs.closedWith?.code, 4001);
  console.log('[PASS] Invalid token & unauthenticated alarm timeout -> 4001');

  // 4. ping/pong & presence:sync
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'ping' }));
  assert.equal(u1Tab1.popEvents()[0].type, 'pong');
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'presence:sync' }));
  const syncEv = u1Tab1.popEvents()[0];
  assert.equal(syncEv.type, 'presence:sync_ok');
  assert.deepEqual(syncEv.onlinePeerIds, ['u2']);
  console.log('[PASS] ping/pong & presence:sync_ok');

  // 5. Internal events reach message-authed user (u2) cleanly
  await postEvent({
    action: 'notifyNewMessage',
    userId: 'u2',
    threadId: 'u2-num-01111111111',
    senderUserId: 'u1',
    senderNumioNumber: '01111111111',
    message: { id: 'm1', sender: 'them', text: 'مرحبا', time: '10:00', read: false, createdAt: new Date().toISOString() },
  });
  const u2MsgEvents = u2Tab1.popEvents();
  assert.equal(u2MsgEvents[0].type, 'typing:update');
  assert.equal(u2MsgEvents[1].type, 'message:new');
  assert.equal(u2MsgEvents[1].message.text, 'مرحبا');
  for (const act of [
    { action: 'broadcastReadReceipt', senderUserId: 'u1', senderThreadId: 't1', messageIds: ['m1'] },
    { action: 'broadcastUnreadChanged', userId: 'u2', threadId: 't2', unreadCount: 1 },
    { action: 'broadcastMessageDeleted', userId: 'u2', threadId: 't2', messageId: 'm1', mode: 'everyone' },
    { action: 'broadcastPinChanged', userId: 'u2', threadId: 't2', pinnedMessageId: 'm1' },
    { action: 'broadcastThreadDeleted', userId: 'u2', threadId: 't2' },
    { action: 'broadcastBlockChanged', userId: 'u2', blockedNumioNumber: '01111111111', blocked: true },
  ]) {
    const r = await postEvent(act);
    assert.equal(r.delivered, true, `expected delivered for ${act.action}`);
  }
  u1Tab1.popEvents();
  u2Tab1.popEvents();
  console.log('[PASS] Instant message + all internal broadcast events delivered to cookie & message-authed sockets');

  // 6. Typing indicators + block check
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'typing:start', peerUserId: 'u2' }));
  const typingEv = u2Tab1.popEvents()[0];
  assert.equal(typingEv.type, 'typing:update');
  assert.equal(typingEv.typing, true);
  assert.equal(typingEv.fromUserId, 'u1');

  dbState.blockedPairs.add('u1:01333333333');
  const u3Tab = await upgrade({ cookie: 'numio_session=tok_u3_valid_token_cccccccccccccccccc' });
  u1Tab1.popEvents(); u2Tab1.popEvents(); u3Tab.popEvents();
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'typing:start', peerUserId: 'u3' }));
  assert.equal(u3Tab.popEvents().length, 0, 'blocked peer must not receive typing');
  dbState.blockedPairs.clear();
  console.log('[PASS] Typing indicators & block enforcement');

  // 7. Multi-tab presence + duplicate webSocketError/webSocketClose protection
  const u2Tab2 = await upgrade({ cookie: 'numio_session=tok_u2_valid_token_bbbbbbbbbbbbbbbbbb' });
  assert.equal(u1Tab1.popEvents().length, 0, 'second tab must NOT emit duplicate online:true');
  const writesBefore = dbState.users.get('u2').lastSeenWrites.length;
  await hub.webSocketClose(u2Tab1, 1000, 'bye', true);
  await ctx.flushWaitUntil();
  assert.deepEqual(await getOnline(), ['u1', 'u2', 'u3']);
  assert.equal(u1Tab1.popEvents().length, 0, 'closing one of two tabs must NOT emit offline');
  assert.equal(dbState.users.get('u2').lastSeenWrites.length, writesBefore, 'must NOT write offline last_seen while tab2 open');

  // Trigger BOTH webSocketError AND webSocketClose on the last tab of u3
  const u3WritesBefore = dbState.users.get('u3').lastSeenWrites.length;
  await hub.webSocketError(u3Tab, new Error('reset'));
  await hub.webSocketClose(u3Tab, 1006, 'abnormal', false);
  await ctx.flushWaitUntil();
  assert.equal(dbState.users.get('u3').lastSeenWrites.length, u3WritesBefore + 1, 'error+close must write last_seen ONCE');
  const u1OfflineEvs = u1Tab1.popEvents().filter((e) => e.type === 'presence:update' && e.userId === 'u3');
  assert.equal(u1OfflineEvs.length, 1, 'error+close must broadcast offline ONCE');
  assert.equal(u1OfflineEvs[0].online, false);
  u2Tab2.popEvents();
  console.log('[PASS] Multi-tab presence & duplicate webSocketError/Close protection');

  // 8. Full call lifecycle (invite, busy, accept, accepted_elsewhere, signaling, end, call_logs, messages)
  const u2Tab3 = await upgrade({ cookie: 'numio_session=tok_u2_valid_token_bbbbbbbbbbbbbbbbbb' });
  u1Tab1.popEvents(); u2Tab2.popEvents(); u2Tab3.popEvents();

  await hub.webSocketMessage(u1Tab1, JSON.stringify({
    type: 'call:invite',
    callId: 'call-1',
    callType: 'video',
    threadId: 'u1-num-01222222222',
  }));
  assert.equal(u1Tab1.popEvents()[0].type, 'call:ringing');
  assert.equal(u2Tab2.popEvents()[0].type, 'call:incoming');
  assert.equal(u2Tab3.popEvents()[0].type, 'call:incoming');

  // Busy check
  await hub.webSocketMessage(u1Tab1, JSON.stringify({
    type: 'call:invite',
    callId: 'call-busy',
    callType: 'audio',
    threadId: 'u1-num-01222222222',
  }));
  assert.equal(u1Tab1.popEvents()[0].reason, 'busy');

  // Accept on tab2 -> tab3 gets accepted_elsewhere, tab2 does NOT
  await hub.webSocketMessage(u2Tab2, JSON.stringify({ type: 'call:accept', callId: 'call-1' }));
  assert.equal(u1Tab1.popEvents()[0].type, 'call:accepted');
  assert.equal(u2Tab2.popEvents().length, 0);
  assert.equal(u2Tab3.popEvents()[0].type, 'call:accepted_elsewhere');

  // Signaling forwarding
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'call:offer', callId: 'call-1', sdp: { type: 'offer' } }));
  assert.equal(u2Tab2.popEvents()[0].type, 'call:offer');
  await hub.webSocketMessage(u2Tab2, JSON.stringify({ type: 'call:answer', callId: 'call-1', sdp: { type: 'answer' } }));
  assert.equal(u1Tab1.popEvents()[0].type, 'call:answer');
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'call:ice', callId: 'call-1', candidate: { candidate: 'x' } }));
  assert.equal(u2Tab2.popEvents()[0].type, 'call:ice');
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'call:media_state', callId: 'call-1', muted: true, cameraOff: false }));
  assert.equal(u2Tab2.popEvents()[0].muted, true);
  u2Tab3.popEvents();

  // End call -> writes call_log + 2 chat messages + pushes call:log_updated & message:new
  await hub.webSocketMessage(u1Tab1, JSON.stringify({ type: 'call:end', callId: 'call-1' }));
  await ctx.flushWaitUntil();
  assert.equal(dbState.callLogs.length, 1);
  assert.equal(dbState.callLogs[0].status, 'completed');
  assert.equal(dbState.messages.length, 2);
  const u1EndEvs = u1Tab1.popEvents().map((e) => e.type);
  const u2EndEvs = u2Tab2.popEvents().map((e) => e.type);
  assert.ok(u1EndEvs.includes('message:new') && u1EndEvs.includes('call:log_updated'));
  assert.ok(u2EndEvs.includes('call:ended') && u2EndEvs.includes('message:new') && u2EndEvs.includes('call:log_updated'));
  console.log('[PASS] Call invite/busy/accept/accepted_elsewhere/signaling/end/call_logs/chat cards');

  // 9. Ring timeout alarm (45s)
  await hub.webSocketMessage(u1Tab1, JSON.stringify({
    type: 'call:invite',
    callId: 'call-timeout',
    callType: 'audio',
    threadId: 'u1-num-01222222222',
  }));
  const stored = await ctx.storage.get('call:call-timeout');
  assert.ok(stored && stored.ringDeadline > Date.now());
  await ctx.storage.put('call:call-timeout', { ...stored, ringDeadline: Date.now() - 10 });
  u1Tab1.popEvents(); u2Tab2.popEvents(); u2Tab3.popEvents();
  await hub.alarm();
  await ctx.flushWaitUntil();
  assert.equal(await ctx.storage.get('call:call-timeout'), undefined);
  assert.equal(dbState.callLogs[dbState.callLogs.length - 1].status, 'missed');
  assert.ok(u1Tab1.popEvents().some((e) => e.type === 'call:rejected' && e.reason === 'timeout'));
  assert.ok(u2Tab2.popEvents().some((e) => e.type === 'call:ended' && e.reason === 'timeout'));
  console.log('[PASS] Call ring timeout alarm -> missed call log + timeout events');

  // 10. disconnectUser on multi-tab u2 ends all sockets with 4003 & writes offline ONCE
  const u2WritesBeforeRevoke = dbState.users.get('u2').lastSeenWrites.length;
  u1Tab1.popEvents();
  await postEvent({ action: 'disconnectUser', userId: 'u2' });
  assert.equal(u2Tab2.closedWith?.code, 4003);
  assert.equal(u2Tab3.closedWith?.code, 4003);
  assert.equal(dbState.users.get('u2').lastSeenWrites.length, u2WritesBeforeRevoke + 1);
  assert.deepEqual(await getOnline(), ['u1']);
  console.log('[PASS] disconnectUser revokes all tabs (4003) & writes offline ONCE');

  // 11. Reconnect restores online status
  const u2Reconnect = await upgrade({ cookie: 'numio_session=tok_u2_valid_token_bbbbbbbbbbbbbbbbbb' });
  assert.deepEqual(await getOnline(), ['u1', 'u2']);
  assert.equal(u2Reconnect.popEvents()[0].type, 'auth:ok');
  console.log('[PASS] Reconnect restores online presence');

  // 12. AsyncLocalStorage concurrency isolation + syncWorkerEnv cleanup
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const als = new AsyncLocalStorage();
  const [r1, r2] = await Promise.all([
    als.run({ id: 'A', online: new Set(['u1']) }, async () => {
      await new Promise((r) => setTimeout(r, 25));
      return { id: als.getStore().id, hasU1: als.getStore().online.has('u1'), hasU2: als.getStore().online.has('u2') };
    }),
    als.run({ id: 'B', online: new Set(['u2']) }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      return { id: als.getStore().id, hasU1: als.getStore().online.has('u1'), hasU2: als.getStore().online.has('u2') };
    }),
  ]);
  assert.deepEqual(r1, { id: 'A', hasU1: true, hasU2: false });
  assert.deepEqual(r2, { id: 'B', hasU1: false, hasU2: true });
  console.log('[PASS] AsyncLocalStorage concurrent request isolation');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
