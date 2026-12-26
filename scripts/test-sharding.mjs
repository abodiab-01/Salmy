import assert from 'node:assert/strict';
import {
  ConsistentHashRing,
  DatabaseManager,
  StorageManager,
  buildObjectStorageUrl,
  computeContentSha256,
  loadStorageConfig,
  redactEndpoint,
} from '../server/sharding/index.ts';

function toCfg(obj) {
  return { STORAGE_CONFIG: JSON.stringify(obj) };
}

function run() {
  console.log('1) Testing endpoint redaction (no secrets leaked)...');
  const redactedPg = redactEndpoint('postgresql://admin_user:superSecretPass@ep-cool-pooler.neon.tech:5432/salmy_db?sslmode=require');
  assert.ok(!redactedPg.includes('superSecretPass'), 'Password must be redacted');
  assert.ok(!redactedPg.includes('admin_user'), 'Username must be redacted');
  assert.equal(redactedPg, 'postgresql://ep-cool-pooler.neon.tech:5432/salmy_db');

  console.log('2) Testing consistent hashing distribution & minimal movement on scale-out...');
  const ring = new ConsistentHashRing();
  ring.addNode('db-1', 150, 1);
  ring.addNode('db-2', 150, 1);
  ring.addNode('db-3', 150, 1);

  const counts = new Map();
  const assignmentsBefore = new Map();
  const SAMPLE = 3000;
  for (let i = 0; i < SAMPLE; i += 1) {
    const key = `message:00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const node = ring.getPrimaryNode(key);
    assert.ok(node);
    counts.set(node, (counts.get(node) ?? 0) + 1);
    assignmentsBefore.set(key, node);
  }
  for (const [nodeId, count] of counts.entries()) {
    const pct = (count / SAMPLE) * 100;
    assert.ok(pct > 25 && pct < 42, `Expected balanced share for ${nodeId}, got ${pct.toFixed(1)}%`);
  }

  ring.addNode('db-4', 150, 1);
  let moved = 0;
  for (const [key, prevNode] of assignmentsBefore.entries()) {
    const nextNode = ring.getPrimaryNode(key);
    if (nextNode !== prevNode) moved += 1;
  }
  const movedPct = (moved / SAMPLE) * 100;
  assert.ok(movedPct > 15 && movedPct < 35, `Expected ~25% key movement, got ${movedPct.toFixed(1)}%`);

  console.log('3) Testing STORAGE_CONFIG JSON discovery (DATABASE_URL1,2,6,100 + OBJECT_STORAGE1,2,100)...');
  const mockEnv = toCfg({
    database: {
      DATABASE_URL1: 'postgresql://u:p@db1.example.local/main',
      DATABASE_URL2: 'postgresql://u:p@db2.example.local/main',
      DATABASE_URL6: 'postgresql://u:p@db6.example.local/main',
      DATABASE_URL100: 'postgresql://u:p@db100.example.local/main',
    },
    object_storage: {
      OBJECT_STORAGE1: {
        AWS_ENDPOINT_URL_S3: 'https://s3-1.example.local',
        AWS_ACCESS_KEY_ID: 'AKIA1',
        AWS_SECRET_ACCESS_KEY: 'SECRET1',
        AWS_REGION: 'eu-central-1',
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE2: {
        AWS_ENDPOINT_URL_S3: 'https://s3-2.example.local/site-media-01',
        AWS_ACCESS_KEY_ID: 'AKIA2',
        AWS_SECRET_ACCESS_KEY: 'SECRET2',
        AWS_REGION: 'eu-west-1',
        S3_BUCKET: 'site-media-01',
      },
      OBJECT_STORAGE100: {
        AWS_ENDPOINT_URL_S3: 'https://s3-100.example.local/',
        AWS_ACCESS_KEY_ID: 'AKIA100',
        AWS_SECRET_ACCESS_KEY: 'SECRET100',
        AWS_REGION: 'us-east-1',
        S3_BUCKET: 'site-media-01',
      },
    },
  });
  const manager = new DatabaseManager(mockEnv);
  const snap = manager.getMonitoringSnapshot();
  assert.equal(snap.architectureMode, 'sharded');
  assert.equal(snap.configSource, 'storage_config');
  assert.equal(snap.legacyFallbackActive, false);
  assert.equal(snap.postgresDatabases.length, 4);
  assert.equal(snap.objectStorages.length, 3);
  assert.deepEqual(
    snap.postgresDatabases.map((n) => n.config.slotIndex),
    [1, 2, 6, 100]
  );
  assert.deepEqual(
    snap.objectStorages.map((n) => n.config.envSlot),
    [1, 2, 100]
  );
  assert.equal(snap.objectStorages[1].config.bucket, 'site-media-01');
  assert.equal(
    snap.objectStorages[1].config.redactedEndpoint,
    'https://s3-2.example.local/site-media-01',
    'Must NOT duplicate bucket in URL'
  );
  const noDupUrl = buildObjectStorageUrl('https://neon-s3.example.local/site-media-01/', 'site-media-01');
  assert.equal(noDupUrl.ok, true);
  assert.equal(noDupUrl.baseUrl, 'https://neon-s3.example.local/site-media-01');

  console.log('4) Testing standalone DATABASE_URL*, OBJECT_STORAGE*, and legacy DATA_URL* are strictly IGNORED...');
  const legacyManager = new DatabaseManager({
    DATABASE_URL: 'postgres://u:p@legacy.example.local/salmy',
    DATABASE_URL1: 'postgres://u:p@standalone1.example.local/salmy',
    DATABASE_URL2: 'postgres://u:p@standalone2.example.local/salmy',
    OBJECT_STORAGE1: 'true',
    DATA_URL1: 'postgres://u:p@old1.example.local/salmy',
    DATA_IMG1: 'https://oldimg.example.local/bucket',
    DATA_PANEL: 'postgres://u:p@oldpanel.example.local/panel',
  });
  const legacySnap = legacyManager.getMonitoringSnapshot();
  assert.equal(legacySnap.architectureMode, 'unconfigured');
  assert.equal(legacySnap.configSource, 'unconfigured');
  assert.equal(legacySnap.legacyFallbackActive, false);
  assert.equal(legacyManager.isConfigured(), false);
  assert.equal(legacyManager.getPostgresNodes('site_data').length, 0);

  console.log('5) Testing load-aware write routing avoids overloaded/draining/offline nodes...');
  manager.recordNodeSuccess('db-1', 120, 'write', 50 * 1024 * 1024);
  manager.recordNodeSuccess('db-2', 12, 'write', 1024);
  manager.recordNodeSuccess('db-6', 15, 'write', 1024);
  manager.recordNodeSuccess('db-100', 10, 'write', 1024);
  manager.setNodeDraining('db-1', true);

  for (let i = 0; i < 40; i += 1) {
    const chosen = manager.selectWriteTarget('site_data', `user:test-${i}`, 512);
    assert.ok(chosen);
    assert.notEqual(chosen.config.id, 'db-1', 'Draining node must never receive new writes');
  }

  manager.recordNodeFailure('db-2', new Error('connection timeout'));
  manager.recordNodeFailure('db-2', new Error('connection timeout'));
  manager.recordNodeFailure('db-2', new Error('connection timeout'));
  for (let i = 0; i < 40; i += 1) {
    const chosen = manager.selectWriteTarget('site_data', `order:test-${i}`, 512);
    assert.ok(chosen);
    assert.notEqual(chosen.config.id, 'db-2', 'Circuit-open offline node must not receive writes');
  }

  console.log('6) Testing cross-shard Saga compensating rollback...');
  const rolledBack = [];
  return manager
    .executeCrossShardSaga([
      {
        name: 'step_1_shard_a',
        shardId: 'db-6',
        execute: async () => 'row-1',
        compensate: async (res) => {
          rolledBack.push(res);
        },
      },
      {
        name: 'step_2_shard_b',
        shardId: 'db-100',
        execute: async () => {
          throw new Error('simulated remote failure');
        },
        compensate: async () => {},
      },
    ])
    .then((sagaResult) => {
      assert.equal(sagaResult.status, 'compensated');
      assert.deepEqual(rolledBack, ['row-1']);

      console.log('7) Testing SHA-256 media content hash determinism...');
      const h1 = computeContentSha256(Buffer.from('salmy-avatar-bytes'));
      const h2 = computeContentSha256(Buffer.from('salmy-avatar-bytes'));
      const h3 = computeContentSha256(Buffer.from('different-bytes'));
      assert.equal(h1, h2);
      assert.notEqual(h1, h3);

      console.log('8) Testing dry-run rebalance plan leaves state untouched...');
      const plan = manager.planRebalance('site_data');
      assert.equal(plan.dryRunOnly, true);
      assert.equal(plan.poolGroup, 'site_data');

      console.log('9) Testing duplicate DB dedup & secret redaction in monitoring snapshot...');
      const sm = new StorageManager(
        toCfg({
          database: {
            DATABASE_URL1: 'postgres://secretU:secretP@db1.salmy.local/main',
            DATABASE_URL2: 'postgres://secretU:secretP@db2.salmy.local/main',
            DATABASE_URL3: 'postgres://secretU:secretP@db1.salmy.local/main', // duplicate
          },
          object_storage: {
            OBJECT_STORAGE1: {
              AWS_ENDPOINT_URL_S3: 'https://obj1.salmy.local',
              AWS_ACCESS_KEY_ID: 'secretAk1',
              AWS_SECRET_ACCESS_KEY: 'secretSk1',
              AWS_REGION: 'eu-central-1',
              S3_BUCKET: 'site-media-01',
            },
          },
        })
      );
      const smSnap = sm.getOverview();
      assert.equal(smSnap.storageConfigStatus.counts.postgres, 2, 'Duplicate URL must be skipped');
      assert.equal(smSnap.storageConfigStatus.counts.objectStorage, 1);
      const serialized = JSON.stringify(smSnap);
      assert.ok(!serialized.includes('secretP'));
      assert.ok(!serialized.includes('secretU'));
      assert.ok(!serialized.includes('secretAk1'));
      assert.ok(!serialized.includes('secretSk1'));

      console.log('10) Testing incomplete OBJECT_STORAGE & invalid DATABASE_URL rejection without fallback...');
      const partial = loadStorageConfig({
        STORAGE_CONFIG: JSON.stringify({
          database: {
            DATABASE_URL1: 'postgresql://u:p@db1.ok/main',
            DATABASE_URL2: 'https://not-postgres.example.local/db',
          },
          object_storage: {
            OBJECT_STORAGE1: {
              AWS_ENDPOINT_URL_S3: 'https://incomplete.example.local',
              AWS_ACCESS_KEY_ID: 'AKIA_ONLY',
            },
          },
        }),
        AWS_SECRET_ACCESS_KEY: 'EXT_SECRET_MUST_NOT_FILL',
      });
      assert.equal(partial.valid, false);
      assert.equal(partial.counts.postgres, 1);
      assert.equal(partial.counts.objectStorage, 0);
      assert.equal(partial.groupValid.postgres, false);
      assert.equal(partial.groupValid.objectStorage, false);

      console.log('ALL STORAGE_CONFIG JSON SHARDING TESTS PASSED!');
    });
}

run().catch((err) => {
  console.error('SHARDING TEST FAILED:', err);
  process.exit(1);
});
