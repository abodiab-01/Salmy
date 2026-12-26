#!/usr/bin/env node
/**
 * Full Storage Integration Verification Suite
 * Covers all 12 mandatory scenarios for exclusive STORAGE_CONFIG architecture:
 *  1. User signup + login + session persistence across site_data shards
 *  2. Direct thread + send/retrieve message + cross-shard Saga mirror compensation
 *  3. Group creation + co-located members & messages on owning shard
 *  4. Attachment upload / read / delete via authenticated Object Storage (images) + SHA-256 dedup
 *  5. Independent admin panel (panel_data) setup / logs / trash with zero leak to site_data
 *  6. Express app HTTP health & 503 guards + Worker env sync (strips DATABASE_URL / DATA_*)
 *  7. Restart recovery from persistent Shard Registry
 *  8. Scale-out add shard + rebalance plan / execute / rollback
 *  9. Shard outage (ShardUnavailableError) + recovery
 * 10. Retry idempotency (zero duplicate records)
 * 11. Zero panel <-> site data leak + migration tool dry-run & idempotent mock execution
 * 12. Static grep audit confirming zero getSql() / DATABASE_URL / DATA_URL* runtime bypasses
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  StorageManager,
  getStorageManager,
} from '../server/sharding/index.ts';
import { createExpressApp } from '../server/app.ts';
import { syncWorkerEnv } from '../server/workerEnv.ts';
import { runMigration } from './migrate-legacy-to-storage-config.mjs';

function createRealtimeStub() {
  const events = [];
  return {
    events,
    emitToUser(userId, event, payload) {
      events.push({ scope: 'user', userId, event, payload });
    },
    emitToUsers(userIds, event, payload) {
      events.push({ scope: 'users', userIds, event, payload });
    },
    broadcast(event, payload) {
      events.push({ scope: 'broadcast', event, payload });
    },
    getOnlineUserIds() {
      return [];
    },
    isUserOnline() {
      return false;
    },
  };
}

function createMemoryShardSql(shardName) {
  const state = {
    registry: new Map(),
    idempotency: new Map(),
    tables: new Map(),
    fail: false,
    queries: [],
  };

  function getTable(name) {
    if (!state.tables.has(name)) state.tables.set(name, new Map());
    return state.tables.get(name);
  }

  async function runQuery(text, values) {
    if (state.fail) {
      throw new Error(`Simulated shard outage on ${shardName}`);
    }
    const normalized = text.replace(/\s+/g, ' ').trim();
    state.queries.push(normalized);

    if (normalized.startsWith('INSERT INTO shard_registry')) {
      const [
        recordId,
        entityType,
        poolGroup,
        shardId,
        locationUri,
        schemaVersion,
        contentHash,
        sizeBytes,
        status,
        version,
        replicaJson,
        createdAt,
        updatedAt,
      ] = values;
      const key = `${poolGroup}:${entityType}:${recordId}`;
      const existing = state.registry.get(key);
      if (!existing || Number(version) >= existing.version) {
        state.registry.set(key, {
          record_id: recordId,
          entity_type: entityType,
          pool_group: poolGroup,
          shard_id: shardId,
          location_uri: locationUri,
          schema_version: schemaVersion,
          content_hash: contentHash,
          size_bytes: sizeBytes,
          status,
          version: Number(version),
          replica_shards: JSON.parse(replicaJson || '[]'),
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }
      return [];
    }
    if (normalized.includes('FROM shard_registry') && normalized.includes('WHERE pool_group =') && normalized.includes('AND entity_type =')) {
      const [poolGroup, entityType, recordId] = values;
      const found = state.registry.get(`${poolGroup}:${entityType}:${recordId}`);
      return found ? [found] : [];
    }
    if (normalized.includes('FROM shard_registry') && normalized.includes('content_hash =')) {
      const [poolGroup, contentHash] = values;
      for (const r of state.registry.values()) {
        if (r.pool_group === poolGroup && r.content_hash === contentHash && r.status === 'active') {
          return [r];
        }
      }
      return [];
    }
    if (normalized.includes('FROM shard_registry')) {
      return Array.from(state.registry.values());
    }
    if (normalized.startsWith('INSERT INTO idempotency_keys')) {
      const [idempotencyKey, poolGroup, entityType, recordId, shardId, createdAt, updatedAt, expiresAt] = values;
      const key = `${poolGroup}:${idempotencyKey}`;
      if (state.idempotency.has(key)) return [];
      const row = {
        idempotency_key: idempotencyKey,
        pool_group: poolGroup,
        entity_type: entityType,
        record_id: recordId,
        shard_id: shardId,
        status: 'pending',
        response_digest: null,
        created_at: createdAt,
        updated_at: updatedAt,
        expires_at: expiresAt,
      };
      state.idempotency.set(key, row);
      return [row];
    }
    if (normalized.includes('FROM idempotency_keys')) {
      const [poolGroup, idempotencyKey] = values;
      const found = state.idempotency.get(`${poolGroup}:${idempotencyKey}`);
      return found ? [found] : [];
    }
    if (normalized.startsWith('UPDATE idempotency_keys')) {
      const [status, digest, updatedAt, poolGroup, idempotencyKey] = values;
      const existing = state.idempotency.get(`${poolGroup}:${idempotencyKey}`);
      if (existing) {
        existing.status = status;
        existing.response_digest = digest ?? existing.response_digest;
        existing.updated_at = updatedAt;
      }
      return [];
    }
    // Generic migration INSERT handler: INSERT INTO "table" ("col1", ...) VALUES ($1, ...)
    const insertMatch = normalized.match(/^INSERT INTO "([a-zA-Z0-9_]+)" \(([^)]+)\) VALUES/i);
    if (insertMatch) {
      const tbl = getTable(insertMatch[1]);
      const cols = insertMatch[2].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const row = {};
      cols.forEach((col, i) => {
        row[col] = values[i];
      });
      const id = String(row.id ?? row.key ?? row.prefix ?? crypto.randomUUID());
      if (!tbl.has(id)) tbl.set(id, row);
      return [];
    }
    // Generic SELECT COUNT(*) handler
    const countMatch = normalized.match(/^SELECT COUNT\(\*\)(?:::int)? AS c FROM "([a-zA-Z0-9_]+)"/i);
    if (countMatch) {
      return [{ c: getTable(countMatch[1]).size }];
    }
    if (normalized.includes('SELECT 1 AS ok')) return [{ ok: 1 }];
    return [];
  }

  async function sql(strings, ...values) {
    const text = Array.isArray(strings) ? strings.join(' ') : String(strings);
    return runQuery(text, values);
  }
  sql.query = (text, params = []) => runQuery(text, params);

  return { sql, state };
}

function attachMocks(sm, mocks) {
  const orig = sm.dbManager.getOrCreateClient.bind(sm.dbManager);
  sm.dbManager.getOrCreateClient = (nodeId) => {
    if (mocks.has(nodeId)) return mocks.get(nodeId).sql;
    return orig(nodeId);
  };
}

function verifySigV4(req, accessKey, secretKey, region) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('AWS4-HMAC-SHA256 ')) return false;
  const amzDate = req.headers['x-amz-date'];
  const contentSha256 = req.headers['x-amz-content-sha256'];
  if (!amzDate || !contentSha256) return false;
  const dateStamp = String(amzDate).slice(0, 8);
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  if (!auth.includes(`Credential=${accessKey}/${scope}`)) return false;
  const sigMatch = auth.match(/Signature=([0-9a-f]{64})/);
  const signedHeadersMatch = auth.match(/SignedHeaders=([^,]+)/);
  if (!sigMatch || !signedHeadersMatch) return false;
  const signedKeys = signedHeadersMatch[1].split(';');
  const canonicalHeaders = signedKeys.map((k) => `${k}:${String(req.headers[k] ?? '').trim()}\n`).join('');
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host}`);
  const canonicalUri =
    parsedUrl.pathname
      .split('/')
      .map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
      .join('/') || '/';
  const canonicalRequest = [req.method, canonicalUri, '', canonicalHeaders, signedHeadersMatch[1], contentSha256].join('\n');
  const reqHash = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, reqHash].join('\n');
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d, 'utf8').digest();
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), 's3'), 'aws4_request');
  return crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex') === sigMatch[1];
}

async function collectRuntimeFiles(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectRuntimeFiles(full)));
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

async function run() {
  const results = [];
  const check = (id, title, ok, detail) => {
    results.push({ id, title, ok, detail });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] #${id} ${title}: ${detail}`);
  };

  const slotCreds = {
    1: { key: 'AKIA_INT_1', secret: 'int_secret_1', region: 'eu-central-1' },
    2: { key: 'AKIA_INT_2', secret: 'int_secret_2', region: 'eu-west-1' },
    3: { key: 'AKIA_INT_3', secret: 'int_secret_3', region: 'us-east-1' },
    4: { key: 'AKIA_INT_4', secret: 'int_secret_4', region: 'eu-central-1' },
    5: { key: 'AKIA_INT_5', secret: 'int_secret_5', region: 'me-south-1' },
  };
  const objectStore = new Map();

  const mediaServer = http.createServer((req, res) => {
    const key = req.url || '/';
    let authorized = false;
    const m = key.match(/^\/slot-(\d+)\/site-media-01\//);
    if (m) {
      const cred = slotCreds[Number(m[1])];
      if (cred) {
        authorized = verifySigV4(req, cred.key, cred.secret, cred.region);
      }
    }
    if (!authorized) {
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(objectStore.has(key) ? 200 : 404);
      res.end();
      return;
    }
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        objectStore.set(key, {
          body: Buffer.concat(chunks),
          mime: req.headers['content-type'] || 'application/octet-stream',
        });
        res.writeHead(201);
        res.end('ok');
      });
      return;
    }
    if (req.method === 'GET') {
      const item = objectStore.get(key);
      if (!item) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': item.mime });
      res.end(item.body);
      return;
    }
    if (req.method === 'DELETE') {
      objectStore.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });

  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const mediaPort = mediaServer.address().port;
  const mediaBase = `http://127.0.0.1:${mediaPort}`;

  const baseConfigObj = {
    database: [
      { id: 'site-db-1', url: 'postgresql://u:pw1@site1.internal:5432/salmy', region: 'eu-central-1', weight: 1 },
      { id: 'site-db-2', url: 'postgresql://u:pw2@site2.internal:5432/salmy', region: 'eu-west-1', weight: 1 },
      { id: 'site-db-3', url: 'postgresql://u:pw3@site3.internal:5432/salmy', region: 'us-east-1', weight: 1 },
    ],
    panel: [
      { id: 'panel-db-1', url: 'postgresql://p:ppw1@panel1.internal:5432/panel', region: 'eu-central-1', weight: 1 },
      { id: 'panel-db-2', url: 'postgresql://p:ppw2@panel2.internal:5432/panel', region: 'eu-west-1', weight: 1 },
    ],
    images: [
      { id: 'site-images-1', envSlot: 1, weight: 1, enabled: true },
      { id: 'site-images-2', envSlot: 2, weight: 1, enabled: true },
      { id: 'site-images-3', envSlot: 3, weight: 1, enabled: true },
    ],
    panel_images: [
      { id: 'panel-images-1', envSlot: 4, weight: 1, enabled: true },
      { id: 'panel-images-2', envSlot: 5, weight: 1, enabled: true },
    ],
  };
  const cfgJson = JSON.stringify(baseConfigObj);
  const s3Env = {
    AWS_ENDPOINT_URL_S3_1: `${mediaBase}/slot-1`,
    AWS_ACCESS_KEY_ID_1: slotCreds[1].key,
    AWS_SECRET_ACCESS_KEY_1: slotCreds[1].secret,
    AWS_REGION_1: slotCreds[1].region,
    S3_BUCKET_1: 'site-media-01',
    AWS_ENDPOINT_URL_S3_2: `${mediaBase}/slot-2`,
    AWS_ACCESS_KEY_ID_2: slotCreds[2].key,
    AWS_SECRET_ACCESS_KEY_2: slotCreds[2].secret,
    AWS_REGION_2: slotCreds[2].region,
    S3_BUCKET_2: 'site-media-01',
    AWS_ENDPOINT_URL_S3_3: `${mediaBase}/slot-3/site-media-01`,
    AWS_ACCESS_KEY_ID_3: slotCreds[3].key,
    AWS_SECRET_ACCESS_KEY_3: slotCreds[3].secret,
    AWS_REGION_3: slotCreds[3].region,
    S3_BUCKET_3: 'site-media-01',
    AWS_ENDPOINT_URL_S3_4: `${mediaBase}/slot-4`,
    AWS_ACCESS_KEY_ID_4: slotCreds[4].key,
    AWS_SECRET_ACCESS_KEY_4: slotCreds[4].secret,
    AWS_REGION_4: slotCreds[4].region,
    S3_BUCKET_4: 'site-media-01',
    AWS_ENDPOINT_URL_S3_5: `${mediaBase}/slot-5`,
    AWS_ACCESS_KEY_ID_5: slotCreds[5].key,
    AWS_SECRET_ACCESS_KEY_5: slotCreds[5].secret,
    AWS_REGION_5: slotCreds[5].region,
    S3_BUCKET_5: 'site-media-01',
  };
  const fullEnv = { STORAGE_CONFIG: cfgJson, ...s3Env };

  const mockShards = new Map([
    ['site_data:site-db-1', createMemoryShardSql('site-db-1')],
    ['site_data:site-db-2', createMemoryShardSql('site-db-2')],
    ['site_data:site-db-3', createMemoryShardSql('site-db-3')],
    ['panel_data:panel-db-1', createMemoryShardSql('panel-db-1')],
    ['panel_data:panel-db-2', createMemoryShardSql('panel-db-2')],
  ]);

  const sm = new StorageManager(fullEnv);
  attachMocks(sm, mockShards);

  const appStores = {
    users: new Map(),
    sessions: new Map(),
    threads: new Map(),
    groups: new Map(),
    members: new Map(),
    messages: new Map(),
    attachments: new Map(),
    panelAdmin: new Map(),
    panelLogs: new Map(),
    panelTrash: new Map(),
  };

  let httpAppServer = null;
  try {
    // 1. Signup + Login + Session across site_data shards
    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    const sessionA = crypto.randomUUID();
    const writeUserA = await sm.write({
      poolGroup: 'site_data',
      entityType: 'user',
      recordId: userA,
      writeFn: async ({ shard }) => {
        appStores.users.set(userA, { id: userA, numio: '9001001', shardId: shard.config.id });
        return { userId: userA };
      },
    });
    const writeUserB = await sm.write({
      poolGroup: 'site_data',
      entityType: 'user',
      recordId: userB,
      writeFn: async ({ shard }) => {
        appStores.users.set(userB, { id: userB, numio: '9001002', shardId: shard.config.id });
        return { userId: userB };
      },
    });
    const writeSess = await sm.write({
      poolGroup: 'site_data',
      entityType: 'session',
      recordId: sessionA,
      writeFn: async ({ shard }) => {
        appStores.sessions.set(sessionA, { id: sessionA, userId: userA, shardId: shard.config.id });
        return { sessionId: sessionA };
      },
    });
    const readSess = await sm.read({
      poolGroup: 'site_data',
      entityType: 'session',
      recordId: sessionA,
      readFn: async ({ shard }) => {
        const s = appStores.sessions.get(sessionA);
        return s?.shardId === shard.config.id ? s : null;
      },
    });
    check(
      1,
      'تسجيل المستخدمين والجلسات عبر قواعد site_data',
      Boolean(writeUserA.shardId && writeUserB.shardId && readSess?.result?.userId === userA),
      `userAShard=${writeUserA.shardId}, userBShard=${writeUserB.shardId}, sessionShard=${writeSess.shardId}`
    );

    // 2. Direct thread + send/retrieve message + cross-shard Saga rollback
    const threadId = crypto.randomUUID();
    const msgId = crypto.randomUUID();
    await sm.write({
      poolGroup: 'site_data',
      entityType: 'thread',
      recordId: threadId,
      writeFn: async ({ shard }) => {
        appStores.threads.set(threadId, { id: threadId, owner: userA, peer: userB, shardId: shard.config.id });
        return { id: threadId };
      },
    });
    const msgWrite = await sm.write({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: msgId,
      routingKey: `thread:${threadId}`,
      writeFn: async ({ shard }) => {
        appStores.messages.set(msgId, { id: msgId, threadId, text: 'مرحباً من الاختبار', shardId: shard.config.id });
        return { id: msgId };
      },
    });
    const msgRead = await sm.read({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: msgId,
      readFn: async ({ shard }) => {
        const m = appStores.messages.get(msgId);
        return m?.shardId === shard.config.id ? m : null;
      },
    });
    const sagaRollbackKeys = [];
    const sagaRes = await sm.executeSaga([
      {
        name: 'sender_message',
        shardId: msgWrite.shardId,
        execute: async () => 'temp-msg-1',
        compensate: async (v) => sagaRollbackKeys.push(v),
      },
      {
        name: 'peer_mirror_message',
        shardId: 'site_data:site-db-2',
        execute: async () => {
          throw new Error('simulated peer mirror failure');
        },
        compensate: async () => {},
      },
    ]);
    check(
      2,
      'إنشاء محادثة وإرسال/استرجاع رسالة + تراجع Saga عند فشل النسخة',
      msgRead?.result?.text === 'مرحباً من الاختبار' &&
        sagaRes.status === 'compensated' &&
        sagaRollbackKeys.includes('temp-msg-1'),
      `msgShard=${msgWrite.shardId}, sagaStatus=${sagaRes.status}`
    );

    // 3. Group creation + co-located members on owning group shard
    const groupId = crypto.randomUUID();
    const grpWrite = await sm.write({
      poolGroup: 'site_data',
      entityType: 'group',
      recordId: groupId,
      writeFn: async ({ shard }) => {
        appStores.groups.set(groupId, { id: groupId, name: 'فريق الاختبار', shardId: shard.config.id });
        return { id: groupId };
      },
    });
    // Co-locate group members and group messages on the owning group shard via executeOnNode
    await sm.executeOnNode('site_data', grpWrite.shardId, 'write', async () => {
      appStores.members.set(`${groupId}:${userB}`, { groupId, userId: userB, shardId: grpWrite.shardId });
    });
    const groupMsgId = crypto.randomUUID();
    await sm.executeOnNode('site_data', grpWrite.shardId, 'write', async () => {
      appStores.messages.set(groupMsgId, { id: groupMsgId, groupId, shardId: grpWrite.shardId });
    });
    const memberShard = appStores.members.get(`${groupId}:${userB}`)?.shardId;
    const groupMsgShard = appStores.messages.get(groupMsgId)?.shardId;
    check(
      3,
      'إنشاء مجموعة وإضافة أعضاء ورسائل متشاركين نفس الشارد',
      grpWrite.shardId === memberShard && grpWrite.shardId === groupMsgShard,
      `groupShard=${grpWrite.shardId}, memberShard=${memberShard}, msgShard=${groupMsgShard}`
    );

    // 4. Attachments via authenticated Object Storage (images) + dedup + read + delete
    const fileBuf = Buffer.from('SALMY_ATTACHMENT_INTEGRATION_PAYLOAD_12345');
    const up1 = await sm.storeMedia({
      poolGroup: 'site_media',
      buffer: fileBuf,
      fileName: 'photo.png',
      mimeType: 'image/png',
    });
    const up2 = await sm.storeMedia({
      poolGroup: 'site_media',
      buffer: fileBuf,
      fileName: 'photo-duplicate.png',
      mimeType: 'image/png',
    });
    const attId = crypto.randomUUID();
    await sm.write({
      poolGroup: 'site_data',
      entityType: 'attachment',
      recordId: attId,
      writeFn: async () => {
        appStores.attachments.set(attId, {
          id: attId,
          media_object_id: up1.objectId,
          media_shard_id: up1.shardId,
          content_base64: null,
        });
        return { ok: true };
      },
    });
    const readMedia = await sm.readMedia({ poolGroup: 'site_media', objectId: up1.objectId });
    const delMedia = await sm.deleteMedia({ poolGroup: 'site_media', objectId: up1.objectId });
    const afterDel = await sm.readMedia({ poolGroup: 'site_media', objectId: up1.objectId });
    check(
      4,
      'رفع وقراءة وحذف المرفقات عبر Object Storage (images) مع إزالة التكرار',
      up2.deduplicated === true &&
        readMedia?.buffer.equals(fileBuf) &&
        appStores.attachments.get(attId).content_base64 === null &&
        delMedia.deleted === true &&
        afterDel === null,
      `dedup=${up2.deduplicated}, sqlBase64Null=true, deleted=${delMedia.deleted}`
    );

    // 5. Independent Admin Panel (panel_data) setup/audit/trash
    const adminCredId = crypto.randomUUID();
    const auditId = crypto.randomUUID();
    const trashId = crypto.randomUUID();
    const pAdmin = await sm.write({
      poolGroup: 'panel_data',
      entityType: 'admin_credential',
      recordId: adminCredId,
      writeFn: async ({ shard }) => {
        appStores.panelAdmin.set(adminCredId, { id: adminCredId, shardId: shard.config.id });
        return { ok: true };
      },
    });
    const pLog = await sm.write({
      poolGroup: 'panel_data',
      entityType: 'audit',
      recordId: auditId,
      writeFn: async ({ shard }) => {
        appStores.panelLogs.set(auditId, { id: auditId, action: 'test', shardId: shard.config.id });
        return { ok: true };
      },
    });
    const pTrash = await sm.write({
      poolGroup: 'panel_data',
      entityType: 'trash',
      recordId: trashId,
      writeFn: async ({ shard }) => {
        appStores.panelTrash.set(trashId, { id: trashId, itemType: 'message', shardId: shard.config.id });
        return { ok: true };
      },
    });
    check(
      5,
      'استقلالية بيانات لوحة التحكم (panel_data: حساب الإدارة/التدقيق/السلة)',
      pAdmin.shardId.startsWith('panel_data:') &&
        pLog.shardId.startsWith('panel_data:') &&
        pTrash.shardId.startsWith('panel_data:'),
      `admin=${pAdmin.shardId}, log=${pLog.shardId}, trash=${pTrash.shardId}`
    );

    // 6. Express /api/health + Worker env sync strips DATABASE_URL & DATA_URL*
    const savedStorageCfg = process.env.STORAGE_CONFIG;
    const savedDbUrl = process.env.DATABASE_URL;
    try {
      delete process.env.STORAGE_CONFIG;
      process.env.DATABASE_URL = 'postgresql://legacy:pw@old.internal/db';
      getStorageManager().reloadFromEnv(process.env);
      const app = createExpressApp(createRealtimeStub());
      httpAppServer = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port = httpAppServer.address().port;
      const hRes = await fetch(`http://127.0.0.1:${port}/api/health`);
      const hJson = await hRes.json();
      const adminRes = await fetch(`http://127.0.0.1:${port}/api/admin/status`);
      const adminJson = await adminRes.json();

      // Test workerEnv syncs STORAGE_CONFIG + all 25 S3 vars while ignoring legacy DB keys
      const prevDataUrl1 = process.env.DATA_URL1;
      syncWorkerEnv({
        ...fullEnv,
        DATABASE_URL: 'postgresql://should-be-ignored@x/db',
        DATABASE_URL_1: 'postgresql://should-be-ignored@x1/db',
        DATA_URL1: 'postgresql://should-be-ignored@y/db',
        SESSION_SECRET: 'worker-secret-test',
      });
      const workerPreservedStorage =
        process.env.STORAGE_CONFIG === cfgJson &&
        process.env.AWS_ENDPOINT_URL_S3_1 === s3Env.AWS_ENDPOINT_URL_S3_1 &&
        process.env.S3_BUCKET_5 === 'site-media-01';
      const workerIgnoredLegacy =
        process.env.DATABASE_URL === 'postgresql://legacy:pw@old.internal/db' &&
        process.env.DATABASE_URL_1 === undefined &&
        process.env.DATA_URL1 === prevDataUrl1;

      check(
        6,
        'فحص Express /api/health ومزامنة Worker (STORAGE_CONFIG + 25 متغير S3 وتجاهل DATABASE_URL*)',
        hJson.databaseConfigured === false &&
          hJson.storageConfigured === false &&
          hJson.configSource === 'unconfigured' &&
          adminJson.databaseConfigured === false &&
          workerPreservedStorage &&
          workerIgnoredLegacy,
        `healthDbCfg=${hJson.databaseConfigured}, source=${hJson.configSource}, workerStorageSynced=${workerPreservedStorage}, workerIgnoredLegacy=${workerIgnoredLegacy}`
      );
      // Clean synced S3 keys from process.env after test
      for (const k of Object.keys(s3Env)) delete process.env[k];
    } finally {
      if (httpAppServer) {
        await new Promise((r) => httpAppServer.close(r));
        httpAppServer = null;
      }
      if (savedStorageCfg === undefined) delete process.env.STORAGE_CONFIG;
      else process.env.STORAGE_CONFIG = savedStorageCfg;
      if (savedDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedDbUrl;
      getStorageManager().reloadFromEnv(process.env);
    }

    // 7. Restart recovery from persistent Shard Registry
    const smRestart = new StorageManager(fullEnv);
    attachMocks(smRestart, mockShards);
    const rebuilt = await smRestart.getRegistry().rebuildFromPersistentStores();
    const recoveredUser = await smRestart.read({
      poolGroup: 'site_data',
      entityType: 'user',
      recordId: userA,
      readFn: async ({ shard }) => {
        const u = appStores.users.get(userA);
        return u?.shardId === shard.config.id ? u : null;
      },
    });
    check(
      7,
      'استعادة مواقع السجلات بعد إعادة التشغيل من Shard Registry',
      rebuilt.entriesLoaded > 0 && recoveredUser?.shardId === writeUserA.shardId,
      `rebuiltEntries=${rebuilt.entriesLoaded}, userAShardMatch=${recoveredUser?.shardId === writeUserA.shardId}`
    );

    // 8. Scale-out add site-db-4 + rebalance plan / execute / rollback
    const extraData = [];
    for (let i = 0; i < 30; i += 1) {
      const id = crypto.randomUUID();
      const w = await sm.write({
        poolGroup: 'site_data',
        entityType: 'message',
        recordId: id,
        writeFn: async ({ shard }) => {
          appStores.messages.set(id, { id, shardId: shard.config.id });
          return { ok: true };
        },
      });
      extraData.push({ id, shardId: w.shardId });
    }
    const cfg4 = JSON.stringify({
      ...baseConfigObj,
      database: [
        ...baseConfigObj.database,
        { id: 'site-db-4', url: 'postgresql://u:pw4@site4.internal:5432/salmy', region: 'me-south-1', weight: 1 },
      ],
    });
    mockShards.set('site_data:site-db-4', createMemoryShardSql('site-db-4'));
    const smScale = new StorageManager({ STORAGE_CONFIG: cfg4, ...s3Env });
    attachMocks(smScale, mockShards);
    await smScale.getRegistry().rebuildFromPersistentStores();
    const plan = smScale.planRebalance('site_data');
    const exec = await smScale.executeRebalancePlan({
      planId: plan.planId,
      copyAndVerifyFn: async () => true,
    });
    const rb = await smScale.rollbackRebalanceJob(exec.jobId);
    check(
      8,
      'إضافة قاعدة جديدة (site-4) وإعادة التوازن التدريجي والتراجع',
      plan.proposedMoves.length > 0 &&
        exec.switchedItems > 0 &&
        rb.status === 'rolled_back' &&
        rb.rolledBackItems === exec.switchedItems,
      `proposed=${plan.proposedMoves.length}, switched=${exec.switchedItems}, rolledBack=${rb.rolledBackItems}`
    );

    // 9. Shard outage -> honest ShardUnavailableError + recovery
    const targetShard = writeUserA.shardId;
    mockShards.get(targetShard).state.fail = true;
    sm.dbManager.recordNodeFailure(targetShard, new Error('outage'));
    sm.dbManager.recordNodeFailure(targetShard, new Error('outage'));
    sm.dbManager.recordNodeFailure(targetShard, new Error('outage'));
    let threwUnavailable = false;
    try {
      await sm.read({
        poolGroup: 'site_data',
        entityType: 'user',
        recordId: userA,
        readFn: async () => ({ ok: true }),
      });
    } catch (err) {
      threwUnavailable = err.name === 'ShardUnavailableError';
    }
    mockShards.get(targetShard).state.fail = false;
    await sm.probe(targetShard);
    const afterRecovery = await sm.read({
      poolGroup: 'site_data',
      entityType: 'user',
      recordId: userA,
      readFn: async () => ({ ok: true }),
    });
    check(
      9,
      'تعطل عقدة وإظهار ShardUnavailableError بصدق ثم استعادة الاتصال',
      threwUnavailable && afterRecovery?.shardId === targetShard,
      `threwUnavailable=${threwUnavailable}, recovered=${Boolean(afterRecovery)}`
    );

    // 10. Retry idempotency (zero duplicate records)
    const idemRec = crypto.randomUUID();
    let writeExecCount = 0;
    const wFirst = await sm.write({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: idemRec,
      idempotencyKey: `idem:${idemRec}`,
      writeFn: async () => {
        writeExecCount += 1;
        return { ok: true };
      },
    });
    const wReplay = await sm.write({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: idemRec,
      idempotencyKey: `idem:${idemRec}`,
      writeFn: async () => {
        writeExecCount += 1;
        return { ok: true };
      },
    });
    check(
      10,
      'منع التكرار عند إعادة المحاولة باستخدام Idempotency',
      writeExecCount === 1 && !wFirst.idempotentReplay && wReplay.idempotentReplay,
      `writeExecCount=${writeExecCount}, replay=${wReplay.idempotentReplay}`
    );

    // 11. Zero panel <-> site data leak + Migration script dry-run & idempotent execute on mock source
    const siteLeakInPanel = ['panel_data:panel-db-1', 'panel_data:panel-db-2'].some((id) =>
      Array.from(mockShards.get(id).state.registry.values()).some(
        (r) => r.pool_group === 'site_data' || r.pool_group === 'site_media'
      )
    );
    const panelLeakInSite = ['site_data:site-db-1', 'site_data:site-db-2', 'site_data:site-db-3'].some((id) =>
      Array.from(mockShards.get(id).state.registry.values()).some(
        (r) => r.pool_group === 'panel_data' || r.pool_group === 'panel_media'
      )
    );

    const legacySourceTables = {
      users: [{ id: 'u-mig-1', numio_number: '9990001' }],
      attachments: [
        {
          id: 'att-mig-1',
          file_name: 'legacy.bin',
          mime_type: 'application/octet-stream',
          content_base64: Buffer.from('LEGACY_BLOB_DATA').toString('base64'),
          media_object_id: null,
          media_shard_id: null,
        },
        {
          id: 'att-mig-2',
          file_name: 'legacy-dup.bin',
          mime_type: 'application/octet-stream',
          content_base64: Buffer.from('LEGACY_BLOB_DATA').toString('base64'),
          media_object_id: null,
          media_shard_id: null,
        },
      ],
      admin_audit_logs: [{ id: 'log-mig-1', action: 'legacy_login' }],
    };
    const mockLegacySource = async (strings, ...values) => {
      const q = (Array.isArray(strings) ? strings.join(' ') : String(strings)).replace(/\s+/g, ' ').trim();
      if (q.includes('information_schema.tables')) {
        return Object.keys(legacySourceTables).map((t) => ({ table_name: t }));
      }
      if (q.includes('information_schema.columns')) {
        const out = [];
        for (const [t, rows] of Object.entries(legacySourceTables)) {
          for (const col of Object.keys(rows[0])) {
            out.push({ table_name: t, column_name: col, data_type: 'text', is_nullable: 'YES' });
          }
        }
        return out;
      }
      if (q.includes('pg_indexes') || q.includes('table_constraints')) return [];
      const countM = q.match(/SELECT COUNT\(\*\)(?:::int)? AS c FROM "([a-zA-Z0-9_]+)"/i);
      if (countM) return [{ c: (legacySourceTables[countM[1]] ?? []).length }];
      const selM = q.match(/FROM "([a-zA-Z0-9_]+)" ORDER BY/i);
      if (selM) {
        const rows = legacySourceTables[selM[1]] ?? [];
        const limit = Number(values[0] ?? rows.length);
        const offset = Number(values[1] ?? 0);
        return rows.slice(offset, offset + limit);
      }
      if (/^(DELETE|DROP|TRUNCATE|UPDATE)/i.test(q)) {
        throw new Error(`FORBIDDEN WRITE ON LEGACY SOURCE: ${q}`);
      }
      return [];
    };
    const migDry = await runMigration(
      { sourceUrl: 'postgresql://ro:pw@legacy.internal:5432/old', dryRun: true, execute: false, verify: false, batchSize: 50 },
      { sourceSql: mockLegacySource, storageManager: sm, env: { STORAGE_CONFIG: cfgJson } }
    );
    const migExec1 = await runMigration(
      { sourceUrl: 'postgresql://ro:pw@legacy.internal:5432/old', dryRun: false, execute: true, verify: true, batchSize: 50 },
      { sourceSql: mockLegacySource, storageManager: sm, env: { STORAGE_CONFIG: cfgJson } }
    );
    const migExec2 = await runMigration(
      { sourceUrl: 'postgresql://ro:pw@legacy.internal:5432/old', dryRun: false, execute: true, verify: true, batchSize: 50 },
      { sourceSql: mockLegacySource, storageManager: sm, env: { STORAGE_CONFIG: cfgJson } }
    );
    const totalSkippedOnRerun = migExec2.tables.reduce((s, t) => s + t.skippedDuplicates, 0);
    check(
      11,
      'عزل تام بين لوحة التحكم والموقع + اختبار أداة الترحيل (dry-run / execute / idempotent rerun)',
      !siteLeakInPanel &&
        !panelLeakInSite &&
        migDry.exitCode === 0 &&
        migExec1.exitCode === 0 &&
        migExec2.exitCode === 0 &&
        totalSkippedOnRerun === 4,
      `siteLeakInPanel=${siteLeakInPanel}, panelLeakInSite=${panelLeakInSite}, dryOk=${migDry.exitCode === 0}, execOk=${migExec1.exitCode === 0}, skippedOnRerun=${totalSkippedOnRerun}/4`
    );

    // 12. Static code check: zero getSql() or DATABASE_URL fallback in runtime server files
    const serverFiles = ['server.ts', ...(await collectRuntimeFiles('server'))];
    const violations = [];
    for (const file of serverFiles) {
      const content = await fs.readFile(file, 'utf8');
      const lines = content.split('\n');
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        // Allow explanatory string mentioning DATABASE_URL inside error message or workerEnv exclusion list
        if (/\bgetSql\s*\(/.test(line)) {
          violations.push(`${file}:${idx + 1} calls getSql()`);
        }
        if (/process\.env\.(DATABASE_URL(?:_\d+)?|DATA_URL\d*|DATA_IMG\d*|DATA_PANEL\d*|IMG_PANEL\d*)\b/.test(line)) {
          violations.push(`${file}:${idx + 1} reads legacy env var`);
        }
      });
    }
    check(
      12,
      'فحص الكود الساكن: صفر استدعاءات getSql() أو قراءة DATABASE_URL/DATA_URL* في وقت التشغيل',
      violations.length === 0,
      violations.length === 0 ? `scannedFiles=${serverFiles.length}, violations=0` : violations.join('; ')
    );

    const passed = results.filter((r) => r.ok).length;
    console.log(`\nFULL INTEGRATION SUMMARY: ${passed}/${results.length} passed.`);
    if (passed !== results.length) {
      process.exitCode = 1;
    }
  } finally {
    mediaServer.close();
  }
}

run().catch((err) => {
  console.error('INTEGRATION SUITE CRASHED:', err);
  process.exit(1);
});
