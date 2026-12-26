import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import {
  StorageManager,
  parseStorageConfig,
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
    const baseCfg = {
      database: [
        { id: 'db1', url: 'postgresql://u1:secretDbPass1@db1.internal:5432/site' },
        { id: 'db2', url: 'postgresql://u2:secretDbPass2@db2.internal:5432/site' },
        { id: 'db3', url: 'postgresql://u3:secretDbPass3@db3.internal:5432/site' },
      ],
      panel: [
        { id: 'p1', url: 'postgresql://p1:secretPanelPass1@panel1.internal:5432/panel' },
        { id: 'p2', url: 'postgresql://p2:secretPanelPass2@panel2.internal:5432/panel' },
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
    const cfgJson = JSON.stringify(baseCfg);
    const s3Env = {
      AWS_ENDPOINT_URL_S3_1: `${baseObjUrl}/slot-1`,
      AWS_ACCESS_KEY_ID_1: slotCreds[1].key,
      AWS_SECRET_ACCESS_KEY_1: slotCreds[1].secret,
      AWS_REGION_1: slotCreds[1].region,
      S3_BUCKET_1: 'site-media-01',
      AWS_ENDPOINT_URL_S3_2: `${baseObjUrl}/slot-2/site-media-01`, // intentional suffix to prove NO bucket duplication
      AWS_ACCESS_KEY_ID_2: slotCreds[2].key,
      AWS_SECRET_ACCESS_KEY_2: slotCreds[2].secret,
      AWS_REGION_2: slotCreds[2].region,
      S3_BUCKET_2: 'site-media-01',
      AWS_ENDPOINT_URL_S3_3: `${baseObjUrl}/slot-3`,
      AWS_ACCESS_KEY_ID_3: slotCreds[3].key,
      AWS_SECRET_ACCESS_KEY_3: slotCreds[3].secret,
      AWS_REGION_3: slotCreds[3].region,
      S3_BUCKET_3: 'site-media-01',
      AWS_ENDPOINT_URL_S3_4: `${baseObjUrl}/slot-4`,
      AWS_ACCESS_KEY_ID_4: slotCreds[4].key,
      AWS_SECRET_ACCESS_KEY_4: slotCreds[4].secret,
      AWS_REGION_4: slotCreds[4].region,
      S3_BUCKET_4: 'site-media-01',
      AWS_ENDPOINT_URL_S3_5: `${baseObjUrl}/slot-5`,
      AWS_ACCESS_KEY_ID_5: slotCreds[5].key,
      AWS_SECRET_ACCESS_KEY_5: slotCreds[5].secret,
      AWS_REGION_5: slotCreds[5].region,
      S3_BUCKET_5: 'site-media-01',
    };
    const fullEnv = { STORAGE_CONFIG: cfgJson, ...s3Env };

    const mockShards = new Map([
      ['site_data:db1', createMemoryShardSql('db1')],
      ['site_data:db2', createMemoryShardSql('db2')],
      ['site_data:db3', createMemoryShardSql('db3')],
      ['panel_data:p1', createMemoryShardSql('p1')],
      ['panel_data:p2', createMemoryShardSql('p2')],
    ]);

    const sm = new StorageManager(fullEnv);
    attachMockClients(sm.dbManager, mockShards);

    // 1. Real distribution across database shards (no per-type pin, no record duplication)
    const perShardCounts = new Map();
    const recordMap = new Map();
    const dataStores = new Map([
      ['site_data:db1', new Map()],
      ['site_data:db2', new Map()],
      ['site_data:db3', new Map()],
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

    // 4. Scale-out adding db4 + REAL rollbackRebalanceJob verification
    const cfg4Json = JSON.stringify({
      ...baseCfg,
      database: [
        ...baseCfg.database,
        { id: 'db4', url: 'postgresql://u4:secretDbPass4@db4.internal:5432/site' },
      ],
    });
    const db4Mock = createMemoryShardSql('db4');
    mockShards.set('site_data:db4', db4Mock);
    const dataStores4 = new Map([...dataStores.entries(), ['site_data:db4', new Map()]]);
    const smScale = new StorageManager({ STORAGE_CONFIG: cfg4Json, ...s3Env });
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
      ['site_data:db1', createMemoryShardSql('db1')],
      ['site_data:db2', createMemoryShardSql('db2')],
      ['site_data:db3', createMemoryShardSql('db3')],
      ['panel_data:p1', createMemoryShardSql('p1')],
      ['panel_data:p2', createMemoryShardSql('p2')],
    ]);
    attachMockClients(fbSm.dbManager, fbMocks);

    const fbRecId = crypto.randomUUID();
    const initialTarget = fbSm.dbManager.selectWriteTarget('site_data', `order:${fbRecId}`, 128);
    const fbAttempts = [];
    const fbStore = new Map([
      ['site_data:db1', new Map()],
      ['site_data:db2', new Map()],
      ['site_data:db3', new Map()],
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
    const targetRec = sampleList.find((r) => r.shardId === 'site_data:db1' && r.id !== sampleToDelete.id);
    mockShards.get('site_data:db1').state.fail = true;
    sm.dbManager.recordNodeFailure('site_data:db1', new Error('db1 down'));
    sm.dbManager.recordNodeFailure('site_data:db1', new Error('db1 down'));
    sm.dbManager.recordNodeFailure('site_data:db1', new Error('db1 down'));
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
    mockShards.get('site_data:db1').state.fail = false;
    await sm.probe('site_data:db1');
    const recoveredRead = await sm.read({
      poolGroup: 'site_data',
      entityType: targetRec.entityType,
      recordId: targetRec.id,
      readFn: async () => ({ ok: true }),
    });
    record(
      7,
      'تعطل قاعدة واستعادتها مع إظهار عدم التوفر بصدق',
      outageThrewHonestly && recoveredRead?.shardId === 'site_data:db1' ? 'PASS' : 'FAIL',
      `outageThrewShardUnavailable=${outageThrewHonestly}, recoveredReadOk=${Boolean(recoveredRead)}`
    );

    // 8. Cross-shard Saga honest compensation (no false 2PC claim)
    const compLog = [];
    const saga = await sm.dbManager.executeCrossShardSaga([
      { name: 'write_db2', shardId: 'site_data:db2', execute: async () => 'x', compensate: async () => compLog.push('reverted_db2') },
      { name: 'write_db3', shardId: 'site_data:db3', execute: async () => { throw new Error('boom'); }, compensate: async () => {} },
    ]);
    record(
      8,
      'سلامة العمليات متعددة القواعد (Saga بدون ادعاء 2PC)',
      saga.status === 'compensated' && compLog.includes('reverted_db2') ? 'PASS' : 'FAIL',
      `status=${saga.status}, compensated=${compLog.join(',')}`
    );

    // 9. syncFromEnv() updates weight & enabled (draining) even when DSN does NOT change
    const updatedCfg = {
      ...baseCfg,
      database: [
        { id: 'db1', url: baseCfg.database[0].url, weight: 5, enabled: false },
        { id: 'db2', url: baseCfg.database[1].url, weight: 3, enabled: true },
        { id: 'db3', url: baseCfg.database[2].url, weight: 1, enabled: true },
      ],
    };
    const syncOut = sm.reloadFromEnv({ STORAGE_CONFIG: JSON.stringify(updatedCfg), ...s3Env });
    const siteNodesAfter = sm.getOverview().pools.find((p) => p.spec.id === 'site_data').nodes;
    const db1Snap = siteNodesAfter.find((n) => n.config.id === 'site_data:db1');
    const db2Snap = siteNodesAfter.find((n) => n.config.id === 'site_data:db2');
    record(
      9,
      'تحديث weight وenabled عبر syncFromEnv دون تغيير DSN',
      syncOut.updatedNodes.includes('site_data:db1') &&
        syncOut.updatedNodes.includes('site_data:db2') &&
        db1Snap.config.weight === 5 &&
        db1Snap.draining === true &&
        db2Snap.config.weight === 3 &&
        db2Snap.draining === false
        ? 'PASS'
        : 'FAIL',
      `updated=${JSON.stringify(syncOut.updatedNodes)}, db1Weight=${db1Snap.config.weight}, db1Draining=${db1Snap.draining}, db2Weight=${db2Snap.config.weight}`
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

    // Strict rejection: inline URLs / credentials inside `images` / `panel_images` in JSON MUST be rejected
    const inlineInJson = parseStorageConfig(
      JSON.stringify({
        database: [baseCfg.database[0]],
        images: [{ url: 'https://forbidden-in-json.example/site-media-01', auth: { type: 's3_sigv4', accessKeyId: 'a', secretAccessKey: 'b', region: 'r' } }],
        panel: [baseCfg.panel[0]],
        panel_images: [{ url: 'postgresql://u:p@forbidden/db' }],
      })
    );

    record(
      10,
      'مستودعات Object Storage الـ 5 المستقلة (S3 SigV4 / bucket site-media-01 / منع الأسرار داخل JSON)',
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
        inlineInJson.valid === false &&
        inlineInJson.groupValid.images === false &&
        inlineInJson.groupValid.panel_images === false
        ? 'PASS'
        : 'FAIL',
      `unauth401=${unauthCheck.status === 401}, sigV4Ok=${authStats.sigV4Ok}, noDoubleBucket=${!up1.storageKey.includes('/site-media-01/site-media-01/')}, restartReadOk=${Boolean(readAfterRestartMedia)}, deletedNull=${readDeletedMedia === null}, inlineJsonRejected=${!inlineInJson.groupValid.images && !inlineInJson.groupValid.panel_images}`
    );

    // 11. Strict domain isolation: 1 writable site_data node + 2 panel_data nodes MUST NEVER leak site_data into panel_data
    const isoCfg = JSON.stringify({
      database: [{ id: 'only_db1', url: 'postgresql://u:pw@db1.iso:5432/site' }],
      panel: [
        { id: 'iso_p1', url: 'postgresql://p:pw@p1.iso:5432/panel' },
        { id: 'iso_p2', url: 'postgresql://p:pw@p2.iso:5432/panel' },
      ],
    });
    const isoSm = new StorageManager({ STORAGE_CONFIG: isoCfg, ...s3Env });
    const isoMocks = new Map([
      ['site_data:only_db1', createMemoryShardSql('only_db1')],
      ['panel_data:iso_p1', createMemoryShardSql('iso_p1')],
      ['panel_data:iso_p2', createMemoryShardSql('iso_p2')],
    ]);
    attachMockClients(isoSm.dbManager, isoMocks);
    await isoSm.write({
      poolGroup: 'site_data',
      entityType: 'user',
      recordId: crypto.randomUUID(),
      writeFn: async () => ({ ok: true }),
    });
    await isoSm.storeMedia({
      poolGroup: 'site_media',
      buffer: Buffer.from('ISO_SITE_MEDIA'),
      fileName: 'iso.png',
      mimeType: 'image/png',
    });
    await isoSm.write({
      poolGroup: 'panel_data',
      entityType: 'audit',
      recordId: crypto.randomUUID(),
      writeFn: async () => ({ ok: true }),
    });
    const p1HasSite = Array.from(isoMocks.get('panel_data:iso_p1').state.registry.values()).some(
      (r) => r.pool_group === 'site_data' || r.pool_group === 'site_media'
    );
    const p2HasSite = Array.from(isoMocks.get('panel_data:iso_p2').state.registry.values()).some(
      (r) => r.pool_group === 'site_data' || r.pool_group === 'site_media'
    );
    const db1HasPanel = Array.from(isoMocks.get('site_data:only_db1').state.registry.values()).some(
      (r) => r.pool_group === 'panel_data' || r.pool_group === 'panel_media'
    );
    record(
      11,
      'العزل الصارم بين site_data/site_media وpanel_data/panel_media حتى مع عقدة واحدة',
      !p1HasSite && !p2HasSite && !db1HasPanel ? 'PASS' : 'FAIL',
      `p1HasSite=${p1HasSite}, p2HasSite=${p2HasSite}, db1HasPanel=${db1HasPanel}`
    );

    // 12. Strict exclusion of legacy DATABASE_URL fallback
    const legacySm = new StorageManager({
      DATABASE_URL: 'postgresql://u:pw@legacy.internal:5432/old_salmy',
      DATA_URL1: 'postgresql://u:pw@old1.internal:5432/old_salmy',
    });
    const legacySnap = legacySm.getOverview();
    record(
      12,
      'رفض DATABASE_URL والمتغيرات القديمة نهائياً (اعتماد STORAGE_CONFIG حصرياً)',
      legacySnap.architectureMode === 'unconfigured' &&
        legacySnap.configSource === 'unconfigured' &&
        legacySnap.legacyFallbackActive === false &&
        legacySm.getPostgresNodes('site_data').length === 0
        ? 'PASS'
        : 'FAIL',
      `mode=${legacySnap.architectureMode}, source=${legacySnap.configSource}, fallback=${legacySnap.legacyFallbackActive}`
    );

    // 13. Strict parseStorageConfig validation (mixed valid + invalid URL MUST fail group & overall)
    const badJson = parseStorageConfig('{not valid');
    const badWeight = parseStorageConfig(JSON.stringify({ database: [{ url: 'postgresql://u:pw@h/db', weight: -5 }] }));
    const mixedValidAndBad = parseStorageConfig(
      JSON.stringify({
        database: ['postgresql://u:pw@ok/db', 'ftp://bad-proto.example/file'],
      })
    );
    const authOnPostgres = parseStorageConfig(
      JSON.stringify({
        database: [{ url: 'postgresql://u:pw@ok/db', auth: { type: 'bearer', token: 'nope' } }],
      })
    );
    const httpInDatabase = parseStorageConfig(
      JSON.stringify({
        database: ['https://object-store.example.com/bucket'],
      })
    );
    const dupUrls = parseStorageConfig(
      JSON.stringify({
        database: ['postgresql://u:pw@dup/db', 'postgresql://u:pw@dup/db'],
      })
    );
    record(
      13,
      'التحقق الصارم من STORAGE_CONFIG (JSON تالف، مدخلات مختلطة، منع HTTP في database، auth على Postgres، تكرار)',
      !badJson.valid &&
        !badWeight.valid &&
        !mixedValidAndBad.valid &&
        mixedValidAndBad.groupValid.database === false &&
        mixedValidAndBad.counts.database === 0 &&
        !httpInDatabase.valid &&
        httpInDatabase.groupValid.database === false &&
        !authOnPostgres.valid &&
        dupUrls.counts.database === 1
        ? 'PASS'
        : 'FAIL',
      `badJson=${!badJson.valid}, badWeight=${!badWeight.valid}, mixedRejected=${!mixedValidAndBad.valid && !mixedValidAndBad.groupValid.database && mixedValidAndBad.counts.database === 0}, httpInDbRejected=${!httpInDatabase.valid}, authOnPgRejected=${!authOnPostgres.valid}, dupDeduped=${dupUrls.counts.database}`
    );

    // 14. Secret redaction check (DB passwords + all 5 S3 access/secret keys)
    const snapJson = JSON.stringify(sm.getOverview());
    const leaked = [
      'secretDbPass1',
      'secretDbPass2',
      'secretDbPass3',
      'secretPanelPass1',
      'secretPanelPass2',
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
