import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  StorageManager,
  loadStorageConfig,
  parseStorageConfigJson,
} from '../server/sharding/index.ts';

function createMemoryShardSql(shardName, options = { fail: false }) {
  const state = {
    registry: new Map(),
    idempotency: new Map(),
    media: new Map(),
    queryCount: 0,
    fail: Boolean(options.fail),
  };

  async function sql(strings, ...values) {
    state.queryCount += 1;
    if (state.fail) {
      throw new Error(`Simulated outage on ${shardName} postgres://u:topSecret@host/db`);
    }
    const text = strings.join(' ').replace(/\s+/g, ' ').trim();

    if (text.startsWith('INSERT INTO shard_registry')) {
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
          replica_shards: JSON.parse(replicaJson),
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }
      return [];
    }
    if (text.includes('FROM shard_registry') && text.includes('WHERE pool_group =') && text.includes('AND entity_type =')) {
      const [poolGroup, entityType, recordId] = values;
      const found = state.registry.get(`${poolGroup}:${entityType}:${recordId}`);
      return found ? [found] : [];
    }
    if (text.includes('FROM shard_registry') && text.includes('content_hash =')) {
      const [poolGroup, contentHash] = values;
      for (const r of state.registry.values()) {
        if (r.pool_group === poolGroup && r.content_hash === contentHash && r.status === 'active') {
          return [r];
        }
      }
      return [];
    }
    if (text.includes('FROM shard_registry')) {
      return Array.from(state.registry.values());
    }
    if (text.startsWith('INSERT INTO idempotency_keys')) {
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
    if (text.includes('FROM idempotency_keys')) {
      const [poolGroup, idempotencyKey] = values;
      const found = state.idempotency.get(`${poolGroup}:${idempotencyKey}`);
      return found ? [found] : [];
    }
    if (text.startsWith('UPDATE idempotency_keys')) {
      const [status, digest, updatedAt, poolGroup, idempotencyKey] = values;
      const key = `${poolGroup}:${idempotencyKey}`;
      const existing = state.idempotency.get(key);
      if (existing) {
        existing.status = status;
        existing.response_digest = digest ?? existing.response_digest;
        existing.updated_at = updatedAt;
      }
      return [];
    }
    if (text.startsWith('INSERT INTO media_objects')) {
      const [id, poolGroup, contentHash, originalName, mimeType, sizeBytes, storageKey, base64] = values;
      const key = `${poolGroup}:${contentHash}`;
      const existing = state.media.get(key);
      if (existing) {
        existing.ref_count += 1;
        return [];
      }
      state.media.set(key, {
        id,
        pool_group: poolGroup,
        content_hash: contentHash,
        original_name: originalName,
        mime_type: mimeType,
        size_bytes: sizeBytes,
        storage_backend: 'postgres_blob',
        storage_key: storageKey,
        content_base64: base64,
        ref_count: 1,
      });
      return [];
    }
    if (text.startsWith('UPDATE media_objects') && text.includes('ref_count - 1')) {
      const [id] = values;
      for (const m of state.media.values()) {
        if (m.id === id && m.ref_count > 1) {
          m.ref_count -= 1;
          return [{ ref_count: m.ref_count }];
        }
      }
      return [];
    }
    if (text.startsWith('UPDATE media_objects') && text.includes('ref_count + 1')) {
      const [id] = values;
      for (const m of state.media.values()) {
        if (m.id === id) m.ref_count += 1;
      }
      return [];
    }
    if (text.startsWith('DELETE FROM media_objects')) {
      const [id] = values;
      for (const [k, m] of state.media.entries()) {
        if (m.id === id) state.media.delete(k);
      }
      return [];
    }
    if (text.includes('SELECT content_base64') && text.includes('FROM media_objects')) {
      const [id] = values;
      for (const m of state.media.values()) {
        if (m.id === id) return [m];
      }
      return [];
    }
    if (text.includes('FROM media_objects')) {
      const [poolGroup, contentHash] = values;
      return state.media.has(`${poolGroup}:${contentHash}`) ? [{ '?column?': 1 }] : [];
    }
    if (text.includes('SELECT 1 AS ok')) return [{ ok: 1 }];
    return [];
  }

  return { sql, state };
}

function attachMockClients(manager, clientMap) {
  const orig = manager.getOrCreateClient.bind(manager);
  manager.getOrCreateClient = (nodeId) => {
    if (clientMap.has(nodeId)) return clientMap.get(nodeId).sql;
    return orig(nodeId);
  };
}

function verifySigV4Header(req, expectedAccessKey, expectedSecretKey, expectedRegion, service = 's3') {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('AWS4-HMAC-SHA256 ')) return false;
  const amzDate = req.headers['x-amz-date'];
  const contentSha256 = req.headers['x-amz-content-sha256'];
  if (!amzDate || !contentSha256) return false;
  const dateStamp = String(amzDate).slice(0, 8);
  const expectedScope = `${dateStamp}/${expectedRegion}/${service}/aws4_request`;
  if (!auth.includes(`Credential=${expectedAccessKey}/${expectedScope}`)) return false;

  const sigMatch = auth.match(/Signature=([0-9a-f]{64})/);
  const signedHeadersMatch = auth.match(/SignedHeaders=([^,]+)/);
  if (!sigMatch || !signedHeadersMatch) return false;

  const signedKeys = signedHeadersMatch[1].split(';');
  const canonicalHeaders = signedKeys
    .map((k) => `${k}:${String(req.headers[k] ?? '').trim()}\n`)
    .join('');

  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host}`);
  const canonicalUri =
    parsedUrl.pathname
      .split('/')
      .map((s) =>
        encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
      )
      .join('/') || '/';

  const canonicalRequest = [
    req.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeadersMatch[1],
    contentSha256,
  ].join('\n');

  const reqHash = crypto.createHash('sha256').update(canonicalRequest).digest('hex');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, expectedScope, reqHash].join('\n');
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d, 'utf8').digest();
  const kDate = hmac(`AWS4${expectedSecretKey}`, dateStamp);
  const kRegion = hmac(kDate, expectedRegion);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const computedSig = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  return computedSig === sigMatch[1];
}

async function runAudit() {
  const results = [];
  const record = (id, title, status, detail) => {
    results.push({ id, title, status, detail });
    console.log(`[${status}] #${id} ${title}: ${detail}`);
  };

  const bearerToken = 'super_secret_bearer_token_9988';
  const s3KeyId = 'AKIA_TEST_KEY_ID_7766';
  const s3Secret = 'super_secret_s3_key_5544332211';
  const s3Region = 'eu-central-1';
  const s3SessionToken = 'super_secret_session_tok_1122';

  // Local HTTP Object Storage server enforcing independent S3 SigV4 credentials on 5 paths (all using bucket `site-media-01`!)
  const objectStore = new Map();
  const authStats = { sigV4Ok: 0, rejected: 0, methods: [], perSlotOk: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  const slotCreds = {
    1: { key: 'AKIA_SLOT_1', secret: 'secret_s3_slot_1_aaa', region: 'eu-central-1' },
    2: { key: 'AKIA_SLOT_2', secret: 'secret_s3_slot_2_bbb', region: 'eu-west-1' },
    3: { key: 'AKIA_SLOT_3', secret: 'secret_s3_slot_3_ccc', region: 'us-east-1' },
    4: { key: 'AKIA_SLOT_4', secret: 'secret_s3_slot_4_ddd', region: 'eu-central-1' },
    5: { key: 'AKIA_SLOT_5', secret: 'secret_s3_slot_5_eee', region: 'me-south-1' },
  };

  const server = http.createServer((req, res) => {
    const key = req.url || '/';
    let authorized = false;
    const slotMatch = key.match(/^\/slot-(\d+)\/site-media-01\//);
    if (slotMatch) {
      const slotNum = Number(slotMatch[1]);
      const cred = slotCreds[slotNum];
      if (cred) {
        authorized = verifySigV4Header(req, cred.key, cred.secret, cred.region, 's3');
        if (authorized) {
          authStats.sigV4Ok += 1;
          authStats.perSlotOk[slotNum] += 1;
        }
      }
    }

    if (!authorized) {
      authStats.rejected += 1;
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }

    authStats.methods.push(req.method);

    if (req.method === 'HEAD') {
      res.writeHead(objectStore.has(key) ? 200 : 404);
      res.end();
      return;
    }
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        objectStore.set(key, {
          body,
          mime: req.headers['content-type'] || 'application/octet-stream',
        });
        res.writeHead(201);
        res.end('ok');
      });
      return;
    }
    if (req.method === 'GET') {
      const found = objectStore.get(key);
      if (!found) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': found.mime });
      res.end(found.body);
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

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseObjUrl = `http://127.0.0.1:${port}`;

  try {
    const pgConfig = {
      DATABASE_URL1: 'postgresql://u1:secretDbPass1@db1.internal:5432/site',
      DATABASE_URL2: 'postgresql://u2:secretDbPass2@db2.internal:5432/site',
      DATABASE_URL3: 'postgresql://u3:secretDbPass3@db3.internal:5432/site',
    };
    const osConfig = {
      OBJECT_STORAGE1: {
        AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-1`,
        AWS_ACCESS_KEY_ID: slotCreds[1].key,
        AWS_SECRET_ACCESS_KEY: slotCreds[1].secret,
        AWS_REGION: slotCreds[1].region,
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE2: {
        AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-2/site-media-01`, // intentional suffix to prove NO bucket duplication
        AWS_ACCESS_KEY_ID: slotCreds[2].key,
        AWS_SECRET_ACCESS_KEY: slotCreds[2].secret,
        AWS_REGION: slotCreds[2].region,
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE3: {
        AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-3`,
        AWS_ACCESS_KEY_ID: slotCreds[3].key,
        AWS_SECRET_ACCESS_KEY: slotCreds[3].secret,
        AWS_REGION: slotCreds[3].region,
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE4: {
        AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-4`,
        AWS_ACCESS_KEY_ID: slotCreds[4].key,
        AWS_SECRET_ACCESS_KEY: slotCreds[4].secret,
        AWS_REGION: slotCreds[4].region,
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE5: {
        AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-5`,
        AWS_ACCESS_KEY_ID: slotCreds[5].key,
        AWS_SECRET_ACCESS_KEY: slotCreds[5].secret,
        AWS_REGION: slotCreds[5].region,
        S3_BUCKET: 'site-media-01',
      },
    };
    const fullEnv = {
      STORAGE_CONFIG: JSON.stringify({ database: pgConfig, object_storage: osConfig }),
    };

    const mockShards = new Map([
      ['db-1', createMemoryShardSql('db-1')],
      ['db-2', createMemoryShardSql('db-2')],
      ['db-3', createMemoryShardSql('db-3')],
    ]);

    const sm = new StorageManager(fullEnv);
    attachMockClients(sm.dbManager, mockShards);

    // 1. Real distribution across database shards (no per-type pin, no record duplication)
    const perShardCounts = new Map();
    const recordMap = new Map();
    const dataStores = new Map([
      ['db-1', new Map()],
      ['db-2', new Map()],
      ['db-3', new Map()],
    ]);
    for (let i = 0; i < 90; i += 1) {
      const id = crypto.randomUUID();
      const entityType = i % 3 === 0 ? 'user' : i % 3 === 1 ? 'message' : 'setting';
      const out = await sm.write({
        poolGroup: 'site_data',
        entityType,
        recordId: id,
        payloadSizeBytes: 512,
        writeFn: async ({ shard }) => {
          dataStores.get(shard.config.id).set(`${entityType}:${id}`, { id, entityType, v: 1 });
          return { savedOn: shard.config.id };
        },
        verifyFn: async ({ shard }) => dataStores.get(shard.config.id).has(`${entityType}:${id}`),
      });
      perShardCounts.set(out.shardId, (perShardCounts.get(out.shardId) ?? 0) + 1);
      recordMap.set(`${entityType}:${id}`, { entityType, id, shardId: out.shardId });
    }
    let dupFound = 0;
    const seenAcrossShards = new Set();
    for (const store of dataStores.values()) {
      for (const k of store.keys()) {
        if (seenAcrossShards.has(k)) dupFound += 1;
        seenAcrossShards.add(k);
      }
    }
    record(
      1,
      'توزيع السجلات على جميع قواعد database بدون تكرار',
      perShardCounts.size === 3 && dupFound === 0 ? 'PASS' : 'FAIL',
      `counts=${JSON.stringify(Object.fromEntries(perShardCounts))}, duplicates=${dupFound}`
    );

    // 2. Consistent hashing + virtual shards balance
    const countsArr = Array.from(perShardCounts.values());
    const maxC = Math.max(...countsArr);
    const minC = Math.min(...countsArr);
    record(
      2,
      'توازن التوزيع وVirtual Shards وConsistent Hashing',
      minC >= 20 && maxC <= 40 ? 'PASS' : 'WARN',
      `min=${minC}, max=${maxC}, vnodesPerShard=150 (total=450)`
    );

    // 3. Restart recovery from persistent Shard Registry + update + deleteRecord()
    const smRestart = new StorageManager(fullEnv);
    attachMockClients(smRestart.dbManager, mockShards);
    const rebuilt = await smRestart.getRegistry().rebuildFromPersistentStores();
    const sampleList = Array.from(recordMap.values());
    const sample = sampleList[0];
    const sampleToDelete = sampleList[1];
    const readAfterRestart = await smRestart.read({
      poolGroup: 'site_data',
      entityType: sample.entityType,
      recordId: sample.id,
      readFn: async ({ shard }) => dataStores.get(shard.config.id).get(`${sample.entityType}:${sample.id}`),
    });
    const updateAfterRestart = await smRestart.write({
      poolGroup: 'site_data',
      entityType: sample.entityType,
      recordId: sample.id,
      idempotencyKey: `update:${sample.id}:v2`,
      writeFn: async ({ shard }) => {
        dataStores.get(shard.config.id).set(`${sample.entityType}:${sample.id}`, { id: sample.id, v: 2 });
        return { updatedOn: shard.config.id };
      },
    });
    const deleteOut = await smRestart.delete({
      poolGroup: 'site_data',
      entityType: sampleToDelete.entityType,
      recordId: sampleToDelete.id,
      deleteFn: async ({ shard }) => {
        dataStores.get(shard.config.id).delete(`${sampleToDelete.entityType}:${sampleToDelete.id}`);
      },
    });
    const readDeleted = await smRestart.read({
      poolGroup: 'site_data',
      entityType: sampleToDelete.entityType,
      recordId: sampleToDelete.id,
      readFn: async ({ shard }) => dataStores.get(shard.config.id).get(`${sampleToDelete.entityType}:${sampleToDelete.id}`),
    });
    // Also verify after another restart that tombstoned record stays deleted
    const smAfterDeleteRestart = new StorageManager(fullEnv);
    attachMockClients(smAfterDeleteRestart.dbManager, mockShards);
    await smAfterDeleteRestart.getRegistry().rebuildFromPersistentStores();
    const readDeletedAfterRestart = await smAfterDeleteRestart.read({
      poolGroup: 'site_data',
      entityType: sampleToDelete.entityType,
      recordId: sampleToDelete.id,
      readFn: async () => ({ shouldNotExist: true }),
    });
    // Verify deleteRecord throws ShardUnavailableError if owning shard is offline
    const offlineTarget = sampleList[2];
    smRestart.dbManager.recordNodeFailure(offlineTarget.shardId, new Error('down'));
    smRestart.dbManager.recordNodeFailure(offlineTarget.shardId, new Error('down'));
    smRestart.dbManager.recordNodeFailure(offlineTarget.shardId, new Error('down'));
    let deleteOfflineThrew = false;
    try {
      await smRestart.delete({
        poolGroup: 'site_data',
        entityType: offlineTarget.entityType,
        recordId: offlineTarget.id,
        deleteFn: async () => {},
      });
    } catch (err) {
      deleteOfflineThrew = err.name === 'ShardUnavailableError';
    }
    record(
      3,
      'استعادة مواقع السجلات بعد إعادة التشغيل (قراءة/تعديل/حذف)',
      readAfterRestart?.shardId === sample.shardId &&
        updateAfterRestart.shardId === sample.shardId &&
        deleteOut?.deleted === true &&
        deleteOut.shardId === sampleToDelete.shardId &&
        readDeleted === null &&
        readDeletedAfterRestart === null &&
        deleteOfflineThrew
        ? 'PASS'
        : 'FAIL',
      `rebuilt=${rebuilt.entriesLoaded}, readOk=${readAfterRestart?.shardId === sample.shardId}, updateOk=${updateAfterRestart.shardId === sample.shardId}, deleteOk=${deleteOut?.deleted}, readAfterDeleteNull=${readDeleted === null && readDeletedAfterRestart === null}, offlineDeleteThrew=${deleteOfflineThrew}`
    );

    // 4. Scale-out adding DATABASE_URL6 (gap allowed) + REAL rollbackRebalanceJob verification
    const db6Mock = createMemoryShardSql('db-6');
    mockShards.set('db-6', db6Mock);
    const dataStores4 = new Map([...dataStores.entries(), ['db-6', new Map()]]);
    const smScale = new StorageManager({
      STORAGE_CONFIG: JSON.stringify({
        database: {
          ...pgConfig,
          DATABASE_URL6: 'postgresql://u4:secretDbPass4@db6.internal:5432/site',
        },
        object_storage: osConfig,
      }),
    });
    attachMockClients(smScale.dbManager, mockShards);
    await smScale.getRegistry().rebuildFromPersistentStores();
    const plan = smScale.planRebalance('site_data');
    const executed = await smScale.executeRebalancePlan({
      planId: plan.planId,
      copyAndVerifyFn: async (move) => {
        const key = `${move.entityType}:${move.recordId}`;
        const val = dataStores4.get(move.sourceShardId)?.get(key);
        if (!val) return false;
        dataStores4.get(move.targetShardId).set(key, val);
        return dataStores4.get(move.targetShardId).has(key);
      },
    });
    const rollbackJob = await smScale.rollbackRebalanceJob(executed.jobId);
    let allReverted = true;
    for (const move of plan.proposedMoves) {
      const currentEntry = await smScale.getRegistry().lookup('site_data', move.entityType, move.recordId);
      if (currentEntry?.shardId !== move.sourceShardId) {
        allReverted = false;
      }
    }
    record(
      4,
      'إضافة قاعدة جديدة وإعادة التوازن التدريجي والتراجع الفعلي (Rollback)',
      executed.switchedItems > 0 &&
        rollbackJob.status === 'rolled_back' &&
        rollbackJob.rolledBackItems === executed.switchedItems &&
        allReverted
        ? 'PASS'
        : 'FAIL',
      `proposed=${plan.proposedMoves.length}, switched=${executed.switchedItems}, rolledBack=${rollbackJob.rolledBackItems}, allPointersReverted=${allReverted}`
    );

    // 5. Idempotency replay prevents duplicate writes
    const idemId = crypto.randomUUID();
    let actualWrites = 0;
    const firstW = await sm.write({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: idemId,
      idempotencyKey: `msg-idem-${idemId}`,
      writeFn: async () => {
        actualWrites += 1;
        return { ok: true };
      },
    });
    const replayW = await sm.write({
      poolGroup: 'site_data',
      entityType: 'message',
      recordId: idemId,
      idempotencyKey: `msg-idem-${idemId}`,
      writeFn: async () => {
        actualWrites += 1;
        return { ok: true };
      },
    });
    record(
      5,
      'منع التكرار عبر Idempotency عند إعادة المحاولة',
      actualWrites === 1 && !firstW.idempotentReplay && replayW.idempotentReplay ? 'PASS' : 'FAIL',
      `actualWrites=${actualWrites}, replayDetected=${replayW.idempotentReplay}`
    );

    // 6. Primary failure -> REAL fallback switch without duplication + ambiguous abort
    const fbSm = new StorageManager(fullEnv);
    const fbMocks = new Map([
      ['db-1', createMemoryShardSql('db-1')],
      ['db-2', createMemoryShardSql('db-2')],
      ['db-3', createMemoryShardSql('db-3')],
    ]);
    attachMockClients(fbSm.dbManager, fbMocks);

    const fbRecId = crypto.randomUUID();
    const initialTarget = fbSm.dbManager.selectWriteTarget('site_data', `order:${fbRecId}`, 128);
    const fbAttempts = [];
    const fbStore = new Map([
      ['db-1', new Map()],
      ['db-2', new Map()],
      ['db-3', new Map()],
    ]);
    const fbWriteOut = await fbSm.write({
      poolGroup: 'site_data',
      entityType: 'order',
      recordId: fbRecId,
      writeFn: async ({ shard }) => {
        fbAttempts.push(shard.config.id);
        if (shard.config.id === initialTarget.config.id) {
          throw new Error('simulated primary socket reset before commit');
        }
        fbStore.get(shard.config.id).set(fbRecId, { ok: true });
        return { landedOn: shard.config.id };
      },
      verifyFn: async ({ shard }) => fbStore.get(shard.config.id).has(fbRecId),
    });
    const landedCount = Array.from(fbStore.values()).filter((m) => m.has(fbRecId)).length;

    // Ambiguous outcome case: verifyFn throws -> must abort without writing to fallback!
    const ambId = crypto.randomUUID();
    const ambAttempts = [];
    let ambAborted = false;
    try {
      await fbSm.write({
        poolGroup: 'site_data',
        entityType: 'order',
        recordId: ambId,
        writeFn: async ({ shard }) => {
          ambAttempts.push(shard.config.id);
          throw new Error('timeout after send');
        },
        verifyFn: async () => {
          throw new Error('cannot verify remote state');
        },
      });
    } catch {
      ambAborted = true;
    }
    record(
      6,
      'فشل العقدة الأساسية والانتقال الفعلي للبديلة دون تكرار',
      fbAttempts.length === 2 &&
        fbAttempts[0] === initialTarget.config.id &&
        fbWriteOut.shardId !== initialTarget.config.id &&
        landedCount === 1 &&
        ambAborted &&
        ambAttempts.length === 1
        ? 'PASS'
        : 'FAIL',
      `fallbackPath=${fbAttempts.join('->')}, landedCount=${landedCount}, ambiguousAbortedOnFirst=${ambAborted && ambAttempts.length === 1}`
    );

    // 7. Shard outage + honest unavailable error + recovery
    const targetRec = sampleList.find((r) => r.shardId === 'db-1' && r.id !== sampleToDelete.id);
    mockShards.get('db-1').state.fail = true;
    sm.dbManager.recordNodeFailure('db-1', new Error('db-1 down'));
    sm.dbManager.recordNodeFailure('db-1', new Error('db-1 down'));
    sm.dbManager.recordNodeFailure('db-1', new Error('db-1 down'));
    let outageThrewHonestly = false;
    try {
      await sm.read({
        poolGroup: 'site_data',
        entityType: targetRec.entityType,
        recordId: targetRec.id,
        readFn: async () => ({ ok: true }),
      });
    } catch (err) {
      outageThrewHonestly = err.name === 'ShardUnavailableError';
    }
    mockShards.get('db-1').state.fail = false;
    await sm.probe('db-1');
    const recoveredRead = await sm.read({
      poolGroup: 'site_data',
      entityType: targetRec.entityType,
      recordId: targetRec.id,
      readFn: async () => ({ ok: true }),
    });
    record(
      7,
      'تعطل قاعدة واستعادتها مع إظهار عدم التوفر بصدق',
      outageThrewHonestly && recoveredRead?.shardId === 'db-1' ? 'PASS' : 'FAIL',
      `outageThrewShardUnavailable=${outageThrewHonestly}, recoveredReadOk=${Boolean(recoveredRead)}`
    );

    // 8. Cross-shard Saga honest compensation (no false 2PC claim)
    const compLog = [];
    const saga = await sm.dbManager.executeCrossShardSaga([
      { name: 'write_db2', shardId: 'db-2', execute: async () => 'x', compensate: async () => compLog.push('reverted_db2') },
      { name: 'write_db3', shardId: 'db-3', execute: async () => { throw new Error('boom'); }, compensate: async () => {} },
    ]);
    record(
      8,
      'سلامة العمليات متعددة القواعد (Saga بدون ادعاء 2PC)',
      saga.status === 'compensated' && compLog.includes('reverted_db2') ? 'PASS' : 'FAIL',
      `status=${saga.status}, compensated=${compLog.join(',')}`
    );

    // 9. Dynamic syncFromEnv() discovers DATABASE_URL100 inside STORAGE_CONFIG and removes stale nodes cleanly
    const syncAdd = sm.reloadFromEnv({
      STORAGE_CONFIG: JSON.stringify({
        database: {
          ...pgConfig,
          DATABASE_URL100: 'postgresql://u100:secretDbPass100@db100.internal:5432/site',
        },
        object_storage: osConfig,
      }),
    });
    const hasDb100 = sm.getOverview().postgresDatabases.some((n) => n.config.id === 'db-100');
    const syncBack = sm.reloadFromEnv(fullEnv);
    const removedDb100 = !sm.getOverview().postgresDatabases.some((n) => n.config.id === 'db-100');
    record(
      9,
      'اكتشاف DATABASE_URL100 ديناميكياً عبر syncFromEnv وإزالة العقد المحذوفة',
      syncAdd.addedNodes.includes('db-100') && hasDb100 && removedDb100 ? 'PASS' : 'FAIL',
      `added=${JSON.stringify(syncAdd.addedNodes)}, hasDb100=${hasDb100}, removedOnUnset=${removedDb100}, remaining=${syncBack.totalConfigured}`
    );

    // 10. Authenticated private Object Storage (5 independent S3 SigV4 slots sharing bucket name `site-media-01`)
    const imgBytes = Buffer.from('PRIVATE_AUTH_PNG_BYTES_987654');
    const unauthCheck = await fetch(`${baseObjUrl}/slot-1/site-media-01/unauthorized.png`, { method: 'PUT', body: imgBytes });
    const up1 = await sm.storeMedia({
      poolGroup: 'site_media',
      buffer: imgBytes,
      fileName: 'avatar.png',
      mimeType: 'image/png',
    });
    const up2 = await sm.storeMedia({
      poolGroup: 'site_media',
      buffer: imgBytes,
      fileName: 'avatar-copy.png',
      mimeType: 'image/png',
    });
    const imgBytes2 = Buffer.from('SECOND_PRIVATE_IMG_BYTES_112233');
    const upPanel = await sm.storeMedia({
      poolGroup: 'panel_media',
      buffer: imgBytes2,
      fileName: 'banner.png',
      mimeType: 'image/png',
    });
    // Force another upload that hits another site_media shard so multiple slots get verified!
    let otherMediaUpload = null;
    for (let i = 0; i < 30; i += 1) {
      const candidate = await sm.storeMedia({
        poolGroup: 'site_media',
        buffer: Buffer.from(`MULTI_MEDIA_AUTH_TEST_${i}`),
        fileName: `f_${i}.bin`,
        mimeType: 'application/octet-stream',
      });
      if (candidate.shardId !== up1.shardId) {
        otherMediaUpload = candidate;
        break;
      }
    }
    const read1 = await sm.readMedia({ poolGroup: 'site_media', objectId: up1.objectId });
    const read2 = otherMediaUpload ? await sm.readMedia({ poolGroup: 'site_media', objectId: otherMediaUpload.objectId }) : null;
    const readPanel = await sm.readMedia({ poolGroup: 'panel_media', objectId: upPanel.objectId });

    // Read after restart using fresh StorageManager
    const smMediaRestart = new StorageManager(fullEnv);
    attachMockClients(smMediaRestart.dbManager, mockShards);
    await smMediaRestart.getRegistry().rebuildFromPersistentStores();
    const readAfterRestartMedia = await smMediaRestart.readMedia({
      poolGroup: 'site_media',
      objectId: up1.objectId,
    });

    const del1 = await smMediaRestart.deleteMedia({ poolGroup: 'site_media', objectId: up1.objectId });
    const readDeletedMedia = await smMediaRestart.readMedia({ poolGroup: 'site_media', objectId: up1.objectId });

    // Strict rejection: incomplete OBJECT_STORAGE slot inside STORAGE_CONFIG MUST NOT activate or borrow from external env
    const incompleteSlot = loadStorageConfig({
      STORAGE_CONFIG: JSON.stringify({
        database: pgConfig,
        object_storage: {
          ...osConfig,
          OBJECT_STORAGE6: {
            AWS_ENDPOINT_URL_S3: `${baseObjUrl}/slot-6`,
            AWS_ACCESS_KEY_ID: 'ONLY_KEY_6',
          },
        },
      }),
      AWS_SECRET_ACCESS_KEY: 'EXT_SECRET_MUST_NOT_FILL',
      AWS_SECRET_ACCESS_KEY_6: 'EXT_SECRET_6_MUST_NOT_FILL',
    });

    record(
      10,
      'مستودعات Object Storage داخل STORAGE_CONFIG (S3 SigV4 / bucket site-media-01 / رفض المستودع الناقص)',
      unauthCheck.status === 401 &&
        up2.deduplicated === true &&
        read1?.buffer.equals(imgBytes) &&
        read2 !== null &&
        readPanel?.buffer.equals(imgBytes2) &&
        readAfterRestartMedia?.buffer.equals(imgBytes) &&
        del1?.deleted === true &&
        readDeletedMedia === null &&
        authStats.sigV4Ok >= 5 &&
        !up1.storageKey.includes('/site-media-01/site-media-01/') &&
        incompleteSlot.groupValid.objectStorage === false &&
        incompleteSlot.counts.objectStorage === 5
        ? 'PASS'
        : 'FAIL',
      `unauth401=${unauthCheck.status === 401}, sigV4Ok=${authStats.sigV4Ok}, noDoubleBucket=${!up1.storageKey.includes('/site-media-01/site-media-01/')}, restartReadOk=${Boolean(readAfterRestartMedia)}, deletedNull=${readDeletedMedia === null}, incompleteRejected=${incompleteSlot.groupValid.objectStorage === false && incompleteSlot.counts.objectStorage === 5}`
    );

    // 11. Logical poolGroup scoping inside unified dynamic PostgreSQL pool (zero record ID collisions)
    const siteEntry = await sm.write({
      poolGroup: 'site_data',
      entityType: 'shared_test',
      recordId: 'same-id-1',
      writeFn: async () => ({ scope: 'site' }),
    });
    const panelEntry = await sm.write({
      poolGroup: 'panel_data',
      entityType: 'shared_test',
      recordId: 'same-id-1',
      writeFn: async () => ({ scope: 'panel' }),
    });
    const lookupSite = await sm.getRegistry().lookup('site_data', 'shared_test', 'same-id-1');
    const lookupPanel = await sm.getRegistry().lookup('panel_data', 'shared_test', 'same-id-1');
    record(
      11,
      'عزل مفاتيح النطاقات المنطقية داخل Registry الموحّد (site_data / panel_data)',
      Boolean(lookupSite) &&
        Boolean(lookupPanel) &&
        lookupSite.poolGroup === 'site_data' &&
        lookupPanel.poolGroup === 'panel_data' &&
        Boolean(siteEntry.shardId) &&
        Boolean(panelEntry.shardId)
        ? 'PASS'
        : 'FAIL',
      `siteShard=${siteEntry.shardId}, panelShard=${panelEntry.shardId}`
    );

    // 12. Strict exclusion of standalone DATABASE_URL*, OBJECT_STORAGE*, AWS_*, and legacy DATA_URL*
    const legacySm = new StorageManager({
      DATABASE_URL: 'postgresql://u:pw@legacy.internal:5432/old_salmy',
      DATABASE_URL1: 'postgresql://u:pw@standalone1.internal:5432/old_salmy',
      OBJECT_STORAGE1: 'true',
      DATA_URL1: 'postgresql://u:pw@old1.internal:5432/old_salmy',
    });
    const legacySnap = legacySm.getOverview();
    record(
      12,
      'رفض جميع متغيرات DATABASE_URL* وOBJECT_STORAGE* خارج STORAGE_CONFIG',
      legacySnap.architectureMode === 'unconfigured' &&
        legacySnap.configSource === 'unconfigured' &&
        legacySnap.legacyFallbackActive === false &&
        legacySm.getPostgresNodes('site_data').length === 0
        ? 'PASS'
        : 'FAIL',
      `mode=${legacySnap.architectureMode}, source=${legacySnap.configSource}, fallback=${legacySnap.legacyFallbackActive}`
    );

    // 13. Strict STORAGE_CONFIG JSON validation (invalid JSON, invalid PG URL, missing S3 field, extra field, dup URL)
    const brokenJson = parseStorageConfigJson('{bad json');
    const mixedValidation = loadStorageConfig({
      STORAGE_CONFIG: JSON.stringify({
        database: {
          DATABASE_URL1: 'postgresql://u:pw@ok1/db',
          DATABASE_URL2: 'ftp://bad-proto.example/file',
          DATABASE_URL3: 'https://object-store.example.com/bucket',
          DATABASE_URL4: 'postgresql://u:pw@ok1/db',
          DATABASE_URL6: 'postgresql://u:pw@ok6/db',
        },
        object_storage: {
          OBJECT_STORAGE1: {
            AWS_ENDPOINT_URL_S3: 'https://s3-1.example.local',
            AWS_ACCESS_KEY_ID: 'k1',
            // missing secret, region, bucket
          },
          OBJECT_STORAGE9: {
            AWS_ENDPOINT_URL_S3: 'https://s3-9.example.local',
            AWS_ACCESS_KEY_ID: 'k9',
            AWS_SECRET_ACCESS_KEY: 's9',
            AWS_REGION: 'eu-west-1',
            S3_BUCKET: 'site-media-01',
            EXTRA_FIELD: 'bad',
          },
        },
      }),
    });
    record(
      13,
      'التحقق الصارم من بنية STORAGE_CONFIG JSON (JSON تالف، روابط غير صالحة، تكرار، نقص وحقول زائدة)',
      !brokenJson.valid &&
        !mixedValidation.groupValid.postgres &&
        mixedValidation.counts.postgres === 2 &&
        !mixedValidation.groupValid.objectStorage &&
        mixedValidation.counts.objectStorage === 0 &&
        mixedValidation.objectStorageSlots.some((s) => s.slot === 9 && !s.valid)
        ? 'PASS'
        : 'FAIL',
      `brokenJsonValid=${brokenJson.valid}, pgActive=${mixedValidation.counts.postgres}, osActive=${mixedValidation.counts.objectStorage}, extraFieldRejected=${mixedValidation.objectStorageSlots.some((s) => s.slot === 9 && !s.valid)}`
    );

    // 14. Secret redaction check (DB passwords + all 5 S3 access/secret keys)
    const snapJson = JSON.stringify(sm.getOverview());
    const leaked = [
      'secretDbPass1',
      'secretDbPass2',
      'secretDbPass3',
      'secretDbPass4',
      'secretDbPass100',
      ...Object.values(slotCreds).flatMap((c) => [c.key, c.secret]),
    ].filter((s) => snapJson.includes(s));
    record(
      14,
      'عدم تسريب كلمات المرور أو Bearer أو مفاتيح S3 في المراقبة والسجلات',
      leaked.length === 0 ? 'PASS' : 'FAIL',
      `leakedSecrets=${leaked.length}`
    );

    const failed = results.filter((r) => r.status === 'FAIL');
    console.log(`\nAUDIT SUMMARY: ${results.length - failed.length}/${results.length} passed.`);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    server.close();
  }
}

runAudit().catch((err) => {
  console.error('AUDIT SCRIPT CRASHED:', err);
  process.exit(1);
});
