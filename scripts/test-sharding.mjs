import assert from 'node:assert/strict';
import {
  ConsistentHashRing,
  DatabaseManager,
  StorageManager,
  computeContentSha256,
  parseStorageConfig,
  redactEndpoint,
} from '../server/sharding/index.ts';

function run() {
  console.log('1) Testing endpoint redaction (no secrets leaked)...');
  const redactedPg = redactEndpoint('postgresql://admin_user:superSecretPass@ep-cool-pooler.neon.tech:5432/salmy_db?sslmode=require');
  assert.ok(!redactedPg.includes('superSecretPass'), 'Password must be redacted');
  assert.ok(!redactedPg.includes('admin_user'), 'Username must be redacted');
  assert.equal(redactedPg, 'postgresql://ep-cool-pooler.neon.tech:5432/salmy_db');

  console.log('2) Testing consistent hashing distribution & minimal movement on scale-out...');
  const ring = new ConsistentHashRing();
  ring.addNode('site_data:DATA_URL1', 150, 1);
  ring.addNode('site_data:DATA_URL2', 150, 1);
  ring.addNode('site_data:DATA_URL3', 150, 1);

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

  ring.addNode('site_data:DATA_URL4', 150, 1);
  let moved = 0;
  for (const [key, prevNode] of assignmentsBefore.entries()) {
    const nextNode = ring.getPrimaryNode(key);
    if (nextNode !== prevNode) moved += 1;
  }
  const movedPct = (moved / SAMPLE) * 100;
  assert.ok(movedPct > 15 && movedPct < 35, `Expected ~25% key movement, got ${movedPct.toFixed(1)}%`);

  console.log('3) Testing exclusive STORAGE_CONFIG discovery across all 4 isolated pool groups...');
  const mockEnv = {
    STORAGE_CONFIG: JSON.stringify({
      database: [
        { id: 'db1', url: 'postgres://u:p@db1.example.local/main', region: 'eu-central-1' },
        { id: 'db2', url: 'postgres://u:p@db2.example.local/main', region: 'eu-west-1' },
        { id: 'db3', url: 'postgres://u:p@db3.example.local/main', region: 'us-east-1' },
        { id: 'db4', url: 'postgres://u:p@db4.example.local/main', region: 'me-south-1' },
      ],
      images: [
        'https://img1.example.local/bucket',
        'https://img2.example.local/bucket',
        'https://img3.example.local/bucket',
      ],
      panel: [
        'postgres://u:p@panel1.example.local/panel',
        'postgres://u:p@panel2.example.local/panel',
      ],
      panel_images: [
        'https://pimg1.example.local/bucket',
        'https://pimg2.example.local/bucket',
      ],
    }),
  };
  const manager = new DatabaseManager(mockEnv);
  const snap = manager.getMonitoringSnapshot();
  assert.equal(snap.architectureMode, 'sharded');
  assert.equal(snap.configSource, 'storage_config');
  assert.equal(snap.legacyFallbackActive, false);

  const byPool = new Map(snap.pools.map((p) => [p.spec.id, p]));
  assert.equal(byPool.get('site_data').totalConfiguredNodes, 4, 'Must load all 4 database nodes');
  assert.equal(byPool.get('site_media').totalConfiguredNodes, 3, 'Must load all 3 images nodes');
  assert.equal(byPool.get('panel_data').totalConfiguredNodes, 2, 'Must load both panel nodes');
  assert.equal(byPool.get('panel_media').totalConfiguredNodes, 2, 'Must load both panel_images nodes');
  assert.equal(byPool.get('site_data').nodes[0].config.region, 'eu-central-1');

  console.log('4) Testing DATABASE_URL and legacy DATA_URL* are strictly IGNORED (no fallback)...');
  const legacyManager = new DatabaseManager({
    DATABASE_URL: 'postgres://u:p@legacy.example.local/salmy',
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
  manager.recordNodeSuccess('site_data:db1', 120, 'write', 50 * 1024 * 1024);
  manager.recordNodeSuccess('site_data:db2', 12, 'write', 1024);
  manager.recordNodeSuccess('site_data:db3', 15, 'write', 1024);
  manager.recordNodeSuccess('site_data:db4', 10, 'write', 1024);
  manager.setNodeDraining('site_data:db1', true);

  for (let i = 0; i < 40; i += 1) {
    const chosen = manager.selectWriteTarget('site_data', `user:test-${i}`, 512);
    assert.ok(chosen);
    assert.notEqual(chosen.config.id, 'site_data:db1', 'Draining node must never receive new writes');
  }

  manager.recordNodeFailure('site_data:db2', new Error('connection timeout'));
  manager.recordNodeFailure('site_data:db2', new Error('connection timeout'));
  manager.recordNodeFailure('site_data:db2', new Error('connection timeout'));
  for (let i = 0; i < 40; i += 1) {
    const chosen = manager.selectWriteTarget('site_data', `order:test-${i}`, 512);
    assert.ok(chosen);
    assert.notEqual(chosen.config.id, 'site_data:db2', 'Circuit-open offline node must not receive writes');
  }

  console.log('6) Testing cross-shard Saga compensating rollback...');
  const rolledBack = [];
  return manager
    .executeCrossShardSaga([
      {
        name: 'step_1_shard_a',
        shardId: 'site_data:db3',
        execute: async () => 'row-1',
        compensate: async (res) => {
          rolledBack.push(res);
        },
      },
      {
        name: 'step_2_shard_b',
        shardId: 'site_data:db4',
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

      console.log('9) Testing central STORAGE_CONFIG JSON (unlimited entries, objects + strings, dedup)...');
      const centralJson = JSON.stringify({
        database: [
          'postgres://secretU:secretP@db1.salmy.local/main',
          'postgres://secretU:secretP@db2.salmy.local/main',
          { id: 'eu_west_3', url: 'postgres://secretU:secretP@db3.salmy.local/main', weight: 2 },
          'postgres://secretU:secretP@db4.salmy.local/main',
          'postgres://secretU:secretP@db5.salmy.local/main',
          'postgres://secretU:secretP@db6.salmy.local/main',
          'postgres://secretU:secretP@db1.salmy.local/main', // duplicate — must be deduplicated with warning
        ],
        images: [
          'https://img1.salmy.local/bucket',
          'https://img2.salmy.local/bucket',
          { id: 'r2_media', url: 'https://img3.salmy.local/bucket', enabled: true },
          'https://img4.salmy.local/bucket',
        ],
        panel: [
          'postgres://secretU:secretP@panel1.salmy.local/panel',
          'postgres://secretU:secretP@panel2.salmy.local/panel',
          'postgres://secretU:secretP@panel3.salmy.local/panel',
        ],
        panel_images: [
          'https://pimg1.salmy.local/bucket',
          'https://pimg2.salmy.local/bucket',
        ],
      });
      const sm = new StorageManager({
        STORAGE_CONFIG: centralJson,
        DATABASE_URL: 'postgres://legacy:pw@legacy.salmy.local/main',
      });
      const smSnap = sm.dbManager.getMonitoringSnapshot();
      assert.equal(smSnap.configSource, 'storage_config');
      assert.equal(smSnap.storageConfigStatus.present, true);
      assert.equal(smSnap.storageConfigStatus.valid, true);
      assert.equal(smSnap.storageConfigStatus.counts.database, 6, 'Duplicate URL must be skipped');
      assert.equal(smSnap.storageConfigStatus.counts.images, 4);
      assert.equal(smSnap.storageConfigStatus.counts.panel, 3);
      assert.equal(smSnap.storageConfigStatus.counts.panel_images, 2);
      assert.ok(
        smSnap.storageConfigStatus.diagnostics.some((d) => d.level === 'warning' && d.group === 'database'),
        'Duplicate URL should emit warning'
      );
      const serialized = JSON.stringify(smSnap);
      assert.ok(!serialized.includes('secretP'), 'Secrets must NEVER appear in monitoring snapshot');
      assert.ok(!serialized.includes('secretU'), 'Usernames must NEVER appear in monitoring snapshot');

      console.log('10) Testing malformed STORAGE_CONFIG fails strictly with ZERO DATABASE_URL fallback...');
      const broken = parseStorageConfig('{bad json postgres://user:topSecret@host/db');
      assert.equal(broken.valid, false);
      assert.equal(broken.present, true);
      assert.ok(!JSON.stringify(broken.diagnostics).includes('topSecret'), 'Malformed error must redact secrets');

      const noFallbackManager = new DatabaseManager({
        STORAGE_CONFIG: '{invalid',
        DATABASE_URL: 'postgres://u:p@legacy.salmy.local/main',
      });
      const nfSnap = noFallbackManager.getMonitoringSnapshot();
      assert.equal(nfSnap.architectureMode, 'invalid_config');
      assert.equal(nfSnap.configSource, 'unconfigured');
      assert.equal(nfSnap.legacyFallbackActive, false);
      assert.equal(nfSnap.storageConfigStatus.valid, false);
      assert.equal(noFallbackManager.getPostgresNodes('site_data').length, 0);

      console.log('11) Testing strict DB vs Object Storage URL separation...');
      const mixedTypeCfg = parseStorageConfig(
        JSON.stringify({
          database: ['https://not-a-db.example.com/bucket'],
          images: ['postgresql://u:p@not-object-storage.example.com/db'],
          panel: ['https://not-panel-db.example.com/bucket'],
          panel_images: ['postgresql://u:p@not-panel-media.example.com/db'],
        })
      );
      assert.equal(mixedTypeCfg.valid, false);
      assert.equal(mixedTypeCfg.groupValid.database, false);
      assert.equal(mixedTypeCfg.groupValid.images, false);
      assert.equal(mixedTypeCfg.groupValid.panel, false);
      assert.equal(mixedTypeCfg.groupValid.panel_images, false);
      assert.equal(mixedTypeCfg.counts.database, 0);
      assert.equal(mixedTypeCfg.counts.images, 0);
      assert.equal(mixedTypeCfg.counts.panel, 0);
      assert.equal(mixedTypeCfg.counts.panel_images, 0);

      console.log('ALL EXCLUSIVE STORAGE_CONFIG & SHARDING TESTS PASSED!');
    });
}

run().catch((err) => {
  console.error('SHARDING TEST FAILED:', err);
  process.exit(1);
});
