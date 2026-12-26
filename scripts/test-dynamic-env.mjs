import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import {
  StorageManager,
  loadStorageConfig,
  parseStorageConfigJson,
} from '../server/sharding/index.ts';
import { syncWorkerEnv } from '../server/workerEnv.ts';

function toStorageConfigEnv(obj) {
  return { STORAGE_CONFIG: JSON.stringify(obj) };
}

function createMemoryShardSql(shardName) {
  const state = {
    registry: new Map(),
    idempotency: new Map(),
    records: new Map(),
    fail: false,
  };

  async function sql(strings, ...values) {
    if (state.fail) {
      throw new Error(`Simulated failure on ${shardName}`);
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
          replica_shards: JSON.parse(replicaJson || '[]'),
          created_at: createdAt,
          updated_at: updatedAt,
        });
      }
      return [];
    }
    if (
      text.includes('FROM shard_registry') &&
      text.includes('WHERE pool_group =') &&
      text.includes('AND entity_type =')
    ) {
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
      const existing = state.idempotency.get(`${poolGroup}:${idempotencyKey}`);
      if (existing) {
        existing.status = status;
        existing.response_digest = digest ?? existing.response_digest;
        existing.updated_at = updatedAt;
      }
      return [];
    }
    if (text.includes('SELECT 1 AS ok')) return [{ ok: 1 }];
    return [];
  }

  return { sql, state };
}

function attachMocks(sm, mocks) {
  const orig = sm.dbManager.getOrCreateClient.bind(sm.dbManager);
  sm.dbManager.getOrCreateClient = (nodeId) => {
    if (mocks.has(nodeId)) return mocks.get(nodeId).sql;
    return orig(nodeId);
  };
}

function verifySigV4(req, accessKey, secretKey, region, service = 's3') {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('AWS4-HMAC-SHA256 ')) return false;
  const amzDate = req.headers['x-amz-date'];
  const contentSha256 = req.headers['x-amz-content-sha256'];
  if (!amzDate || !contentSha256) return false;
  const dateStamp = String(amzDate).slice(0, 8);
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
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
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), service), 'aws4_request');
  return crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex') === sigMatch[1];
}

function createS3Server(cred) {
  const store = new Map();
  let okCount = 0;
  let badAuthCount = 0;

  const server = http.createServer((req, res) => {
    if (!verifySigV4(req, cred.accessKeyId, cred.secretAccessKey, cred.region, 's3')) {
      badAuthCount += 1;
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }
    okCount += 1;
    const key = req.url || '/';
    if (req.method === 'HEAD') {
      res.writeHead(store.has(key) ? 200 : 404);
      res.end();
      return;
    }
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        store.set(key, {
          body: Buffer.concat(chunks),
          mime: req.headers['content-type'] || 'application/octet-stream',
        });
        res.writeHead(201);
        res.end('ok');
      });
      return;
    }
    if (req.method === 'GET') {
      const item = store.get(key);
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
      store.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });

  return {
    store,
    stats: () => ({ okCount, badAuthCount, size: store.size }),
    start: () =>
      new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () => {
          resolve(`http://127.0.0.1:${server.address().port}`);
        })
      ),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function run() {
  let passed = 0;
  const pass = (num, title, detail = '') => {
    passed += 1;
    console.log(`[PASS] #${num} ${title}${detail ? `: ${detail}` : ''}`);
  };

  // 1. Parse STORAGE_CONFIG and discover DATABASE_URL1 & DATABASE_URL2
  const t1 = loadStorageConfig(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u1:p1@db1.example.local/app?sslmode=require',
        DATABASE_URL2: 'postgresql://u2:p2@db2.example.local/app?sslmode=require',
      },
    })
  );
  assert.equal(t1.present, true);
  assert.equal(t1.valid, true);
  assert.deepEqual(
    t1.postgresNodes.map((n) => n.envKey),
    ['DATABASE_URL1', 'DATABASE_URL2']
  );
  pass(1, 'قراءة وتحليل STORAGE_CONFIG واكتشاف DATABASE_URL1 وDATABASE_URL2');

  // 2. Discover non-sequential keys (DATABASE_URL1, DATABASE_URL2, DATABASE_URL6)
  const t2 = loadStorageConfig(
    toStorageConfigEnv({
      database: {
        DATABASE_URL6: 'postgresql://u6:p6@db6.example.local/app',
        DATABASE_URL1: 'postgresql://u1:p1@db1.example.local/app',
        DATABASE_URL2: 'postgresql://u2:p2@db2.example.local/app',
      },
    })
  );
  assert.equal(t2.valid, true);
  assert.deepEqual(
    t2.postgresNodes.map((n) => n.slotIndex),
    [1, 2, 6]
  );
  pass(2, 'دعم الأرقام غير المتسلسلة داخل STORAGE_CONFIG.database', 'slots=[1,2,6]');

  // 3. Discover DATABASE_URL100 standalone without preceding keys
  const t3 = loadStorageConfig(
    toStorageConfigEnv({
      database: {
        DATABASE_URL100: 'postgresql://u100:p100@db100.example.local/app',
      },
    })
  );
  assert.equal(t3.valid, true);
  assert.equal(t3.postgresNodes.length, 1);
  assert.equal(t3.postgresNodes[0].id, 'db-100');
  assert.equal(t3.postgresNodes[0].envKey, 'DATABASE_URL100');
  pass(3, 'اكتشاف DATABASE_URL100 وحده دون الحاجة للمفاتيح السابقة', 'id=db-100');

  // 4. Discover OBJECT_STORAGE1, OBJECT_STORAGE2, and OBJECT_STORAGE100 (gaps allowed, no double bucket)
  const t4 = loadStorageConfig(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u1:p1@db1.example.local/app',
      },
      object_storage: {
        OBJECT_STORAGE1: {
          AWS_ENDPOINT_URL_S3: 'https://s3-1.example.local',
          AWS_ACCESS_KEY_ID: 'AK1',
          AWS_SECRET_ACCESS_KEY: 'SK1',
          AWS_REGION: 'eu-west-1',
          S3_BUCKET: 'site-media-01',
        },
        OBJECT_STORAGE2: {
          AWS_ENDPOINT_URL_S3: 'https://s3-2.example.local/site-media-01',
          AWS_ACCESS_KEY_ID: 'AK2',
          AWS_SECRET_ACCESS_KEY: 'SK2',
          AWS_REGION: 'eu-central-1',
          S3_BUCKET: 'site-media-01',
        },
        OBJECT_STORAGE100: {
          AWS_ENDPOINT_URL_S3: 'https://s3-100.example.local/',
          AWS_ACCESS_KEY_ID: 'AK100',
          AWS_SECRET_ACCESS_KEY: 'SK100',
          AWS_REGION: 'us-east-1',
          S3_BUCKET: 'site-media-01',
        },
      },
    })
  );
  assert.equal(t4.valid, true);
  assert.deepEqual(
    t4.objectStorageNodes.map((n) => n.envKey),
    ['OBJECT_STORAGE1', 'OBJECT_STORAGE2', 'OBJECT_STORAGE100']
  );
  assert.equal(t4.objectStorageNodes[1].rawUrl, 'https://s3-2.example.local/site-media-01');
  pass(4, 'اكتشاف OBJECT_STORAGE1 وOBJECT_STORAGE2 وOBJECT_STORAGE100 داخل JSON', 'slots=[1,2,100], noDoubleBucket=true');

  // 5. Reject invalid JSON without leaking secrets
  const secretToken = 'SUPER_SECRET_PASSWORD_IN_BROKEN_JSON_999';
  const t5 = parseStorageConfigJson(`{"database":{"DATABASE_URL1":"postgresql://u:${secretToken}@host/db"`);
  assert.equal(t5.present, true);
  assert.equal(t5.valid, false);
  assert.equal(t5.postgresNodes.length, 0);
  assert.ok(!JSON.stringify(t5).includes(secretToken));
  pass(5, 'رفض JSON غير صالح مع عدم تسريب أي أسرار');

  // 6. Reject invalid PostgreSQL URL & invalid keys while keeping valid peers active
  const t6 = loadStorageConfig(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u:p@db1.example.local/app',
        DATABASE_URL2: 'https://not-postgres.example.local/db',
        DATABASE_URL0: 'postgresql://u:p@zero.example.local/app',
        DATABASE_URL01: 'postgresql://u:p@leadingzero.example.local/app',
        DATABASE_URL6: 'postgresql://u:p@db6.example.local/app',
      },
    })
  );
  assert.equal(t6.valid, false);
  assert.equal(t6.groupValid.postgres, false);
  assert.deepEqual(
    t6.postgresNodes.map((n) => n.slotIndex),
    [1, 6]
  );
  pass(6, 'رفض رابط PostgreSQL والمفاتيح غير الصالحة مع إبقاء القواعد الصالحة نشطة', 'active=[1,6]');

  // 7. Reject incomplete Object Storage repo & NEVER borrow from external env vars or another repo
  const t7 = loadStorageConfig({
    STORAGE_CONFIG: JSON.stringify({
      database: { DATABASE_URL1: 'postgresql://u:p@db1.example.local/app' },
      object_storage: {
        OBJECT_STORAGE1: {
          AWS_ENDPOINT_URL_S3: 'https://s3-1.example.local',
          AWS_ACCESS_KEY_ID: 'AK1',
          AWS_SECRET_ACCESS_KEY: 'SK1',
          AWS_REGION: 'eu-west-1',
          S3_BUCKET: 'site-media-01',
        },
        OBJECT_STORAGE2: {
          AWS_ENDPOINT_URL_S3: 'https://s3-2.example.local',
          AWS_ACCESS_KEY_ID: 'AK2',
          // AWS_SECRET_ACCESS_KEY intentionally missing!
          AWS_REGION: 'eu-west-1',
          S3_BUCKET: 'site-media-01',
        },
        OBJECT_STORAGE3: {
          AWS_ENDPOINT_URL_S3: 'https://s3-3.example.local',
          AWS_ACCESS_KEY_ID: 'AK3',
          AWS_SECRET_ACCESS_KEY: 'SK3',
          AWS_REGION: 'eu-west-1',
          S3_BUCKET: 'site-media-01',
          EXTRA_UNSUPPORTED: 'bad',
        },
      },
    }),
    // External env vars that MUST be strictly ignored
    AWS_SECRET_ACCESS_KEY: 'EXTERNAL_SECRET_MUST_NOT_BE_USED',
    AWS_SECRET_ACCESS_KEY_2: 'EXTERNAL_SLOT_2_MUST_NOT_BE_USED',
    DATABASE_URL2: 'postgresql://u:p@external-db2.example.local/app',
  });
  assert.equal(t7.valid, false);
  assert.equal(t7.groupValid.objectStorage, false);
  assert.deepEqual(
    t7.postgresNodes.map((n) => n.envKey),
    ['DATABASE_URL1']
  );
  assert.deepEqual(
    t7.objectStorageNodes.map((n) => n.envKey),
    ['OBJECT_STORAGE1']
  );
  const slot2 = t7.objectStorageSlots.find((s) => s.slot === 2);
  assert.deepEqual(slot2.missingKeys, ['AWS_SECRET_ACCESS_KEY']);
  pass(7, 'رفض المستودع الناقص أو ذي الحقول الزائدة وعدم استخدام أي متغيرات خارجية');

  // 8. Strictly ignore standalone DATABASE_URL*, OBJECT_STORAGE*, AWS_* when STORAGE_CONFIG is absent
  const t8 = loadStorageConfig({
    DATABASE_URL: 'postgresql://u:p@legacy.example.local/app',
    DATABASE_URL1: 'postgresql://u:p@standalone1.example.local/app',
    DATABASE_URL2: 'postgresql://u:p@standalone2.example.local/app',
    OBJECT_STORAGE1: 'true',
    AWS_ENDPOINT_URL_S3_1: 'https://s3-ext.example.local',
    AWS_ACCESS_KEY_ID_1: 'AK_EXT',
    AWS_SECRET_ACCESS_KEY_1: 'SK_EXT',
    AWS_REGION_1: 'eu-west-1',
    S3_BUCKET_1: 'site-media-01',
  });
  assert.equal(t8.present, false);
  assert.equal(t8.valid, false);
  assert.equal(t8.postgresNodes.length, 0);
  assert.equal(t8.objectStorageNodes.length, 0);
  pass(8, 'تجاهل كافة متغيرات DATABASE_URL* وOBJECT_STORAGE* وAWS_* خارج STORAGE_CONFIG');

  // 9. Scale-out across varying DB counts via STORAGE_CONFIG JSON (2 -> 3 -> 4)
  const scaleMocks = new Map([
    ['db-1', createMemoryShardSql('db-1')],
    ['db-2', createMemoryShardSql('db-2')],
    ['db-6', createMemoryShardSql('db-6')],
    ['db-100', createMemoryShardSql('db-100')],
  ]);
  const smScale = new StorageManager(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u:pw1@h1.example.local/app',
        DATABASE_URL2: 'postgresql://u:pw2@h2.example.local/app',
      },
    })
  );
  attachMocks(smScale, scaleMocks);
  smScale.reloadFromEnv(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u:pw1@h1.example.local/app',
        DATABASE_URL2: 'postgresql://u:pw2@h2.example.local/app',
        DATABASE_URL6: 'postgresql://u:pw6@h6.example.local/app',
      },
    })
  );
  smScale.reloadFromEnv(
    toStorageConfigEnv({
      database: {
        DATABASE_URL1: 'postgresql://u:pw1@h1.example.local/app',
        DATABASE_URL2: 'postgresql://u:pw2@h2.example.local/app',
        DATABASE_URL6: 'postgresql://u:pw6@h6.example.local/app',
        DATABASE_URL100: 'postgresql://u:pw100@h100.example.local/app',
      },
    })
  );
  const shardCounts = {};
  for (let i = 0; i < 120; i += 1) {
    const out = await smScale.write({
      poolGroup: 'site_data',
      entityType: 'record',
      recordId: crypto.randomUUID(),
      writeFn: async ({ shard }) => shard.config.id,
    });
    shardCounts[out.shardId] = (shardCounts[out.shardId] ?? 0) + 1;
  }
  assert.equal(Object.keys(shardCounts).length, 4);
  pass(9, 'التوسع الديناميكي داخل STORAGE_CONFIG.database (2 -> 3 -> 4)', JSON.stringify(shardCounts));

  // 10. Two isolated S3 SigV4 servers sharing identical bucket name `site-media-01` + secret redaction
  const cred1 = { accessKeyId: 'AKIA_JSON_1', secretAccessKey: 'SECRET_JSON_1_XXX', region: 'eu-west-1' };
  const cred2 = { accessKeyId: 'AKIA_JSON_2', secretAccessKey: 'SECRET_JSON_2_YYY', region: 'eu-central-1' };
  const s3One = createS3Server(cred1);
  const s3Two = createS3Server(cred2);
  const s3OneUrl = await s3One.start();
  const s3TwoUrl = await s3Two.start();
  try {
    const smMedia = new StorageManager(
      toStorageConfigEnv({
        database: {
          DATABASE_URL1: 'postgresql://u:SUPER_SECRET_PG_PASS@h1.example.local/app',
        },
        object_storage: {
          OBJECT_STORAGE1: {
            AWS_ENDPOINT_URL_S3: s3OneUrl,
            AWS_ACCESS_KEY_ID: cred1.accessKeyId,
            AWS_SECRET_ACCESS_KEY: cred1.secretAccessKey,
            AWS_REGION: cred1.region,
            S3_BUCKET: 'site-media-01',
          },
          OBJECT_STORAGE2: {
            AWS_ENDPOINT_URL_S3: `${s3TwoUrl}/site-media-01`,
            AWS_ACCESS_KEY_ID: cred2.accessKeyId,
            AWS_SECRET_ACCESS_KEY: cred2.secretAccessKey,
            AWS_REGION: cred2.region,
            S3_BUCKET: 'site-media-01',
          },
        },
      })
    );
    attachMocks(smMedia, new Map([['db-1', createMemoryShardSql('db-1')]]));

    for (let i = 0; i < 20; i += 1) {
      const buf = Buffer.from(`JSON_MEDIA_PAYLOAD_${i}`);
      const uploaded = await smMedia.storeMedia({
        poolGroup: 'site_media',
        buffer: buf,
        fileName: `f-${i}.bin`,
        mimeType: 'application/octet-stream',
      });
      const fetched = await smMedia.readMedia({
        poolGroup: 'site_media',
        objectId: uploaded.objectId,
      });
      assert.ok(fetched?.buffer.equals(buf));
    }

    const st1 = s3One.stats();
    const st2 = s3Two.stats();
    assert.ok(st1.size > 0 && st2.size > 0);
    assert.equal(st1.badAuthCount, 0);
    assert.equal(st2.badAuthCount, 0);

    const overviewJson = JSON.stringify(smMedia.getOverview());
    const leaked = [
      'SUPER_SECRET_PG_PASS',
      cred1.accessKeyId,
      cred1.secretAccessKey,
      cred2.accessKeyId,
      cred2.secretAccessKey,
    ].filter((s) => overviewJson.includes(s));
    assert.equal(leaked.length, 0);
    pass(10, 'عزل مستودعين بنفس اسم Bucket عبر STORAGE_CONFIG + عدم تسريب الأسرار', `repo1=${st1.size}, repo2=${st2.size}, leaks=0`);
  } finally {
    await s3One.stop();
    await s3Two.stop();
  }

  // 11. Worker env sync mirrors ONLY STORAGE_CONFIG and ignores standalone storage vars
  const savedEnv = { ...process.env };
  try {
    delete process.env.STORAGE_CONFIG;
    delete process.env.DATABASE_URL1;
    delete process.env.OBJECT_STORAGE1;
    delete process.env.AWS_ACCESS_KEY_ID_1;
    const sampleCfg = JSON.stringify({
      database: { DATABASE_URL1: 'postgresql://u:p@w1.local/db' },
    });
    syncWorkerEnv({
      STORAGE_CONFIG: sampleCfg,
      DATABASE_URL: 'postgresql://should-ignore@x/db',
      DATABASE_URL1: 'postgresql://should-ignore-1@x/db',
      OBJECT_STORAGE1: 'true',
      AWS_ACCESS_KEY_ID_1: 'AK_IGNORE',
      AWS_SECRET_ACCESS_KEY_1: 'SK_IGNORE',
      SESSION_SECRET: 'worker-test-secret-1234',
    });
    assert.equal(process.env.STORAGE_CONFIG, sampleCfg);
    assert.equal(process.env.DATABASE_URL1, undefined);
    assert.equal(process.env.OBJECT_STORAGE1, undefined);
    assert.equal(process.env.AWS_ACCESS_KEY_ID_1, undefined);
    pass(11, 'مزامنة Worker تنقل STORAGE_CONFIG فقط وتتجاهل كافة متغيرات التخزين المستقلة');
  } finally {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
  }

  console.log(`\nSTORAGE_CONFIG JSON TEST SUMMARY: ${passed}/11 passed.`);
}

run().catch((err) => {
  console.error('STORAGE_CONFIG JSON TEST FAILED:', err);
  process.exit(1);
});
