import type { NeonQueryFunction } from '@neondatabase/serverless';
import crypto from 'node:crypto';
import {
  SHARD_SCHEMA_VERSION,
  type NodeSchemaInspection,
  type PoolGroup,
  type SchemaInspectionReport,
  type SchemaObjectDiff,
} from './types.ts';

export const APP_SCHEMA_VERSION_TAG = 'sharding-v1.0.0';

/**
 * Strictly additive, non-destructive sharding metadata tables.
 * NEVER drops, truncates, renames, or alters existing Salmy user tables destructively.
 */
const SHARDING_METADATA_TABLES: ReadonlyArray<{
  name: string;
  requiredColumns: Array<{ name: string; typePrefix: string }>;
  requiredIndexes: string[];
  createStatements: (sql: NeonQueryFunction<false, false>) => Array<ReturnType<NeonQueryFunction<false, false>>>;
}> = [
  {
    name: 'schema_migrations',
    requiredColumns: [
      { name: 'id', typePrefix: 'text' },
      { name: 'version', typePrefix: 'integer' },
      { name: 'checksum', typePrefix: 'text' },
      { name: 'app_version', typePrefix: 'text' },
      { name: 'rollback_note', typePrefix: 'text' },
      { name: 'applied_at', typePrefix: 'timestamp' },
    ],
    requiredIndexes: ['schema_migrations_pkey'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          id TEXT PRIMARY KEY,
          version INT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          checksum TEXT NOT NULL,
          app_version TEXT NOT NULL,
          rollback_note TEXT NOT NULL DEFAULT '',
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `,
    ],
  },
  {
    name: 'shard_registry',
    requiredColumns: [
      { name: 'record_id', typePrefix: 'text' },
      { name: 'entity_type', typePrefix: 'text' },
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'shard_id', typePrefix: 'text' },
      { name: 'location_uri', typePrefix: 'text' },
      { name: 'schema_version', typePrefix: 'integer' },
      { name: 'content_hash', typePrefix: 'text' },
      { name: 'size_bytes', typePrefix: 'bigint' },
      { name: 'status', typePrefix: 'text' },
      { name: 'version', typePrefix: 'integer' },
      { name: 'replica_shards', typePrefix: 'jsonb' },
      { name: 'created_at', typePrefix: 'timestamp' },
      { name: 'updated_at', typePrefix: 'timestamp' },
    ],
    requiredIndexes: ['shard_registry_shard_idx', 'shard_registry_hash_idx'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS shard_registry (
          pool_group TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          record_id TEXT NOT NULL,
          shard_id TEXT NOT NULL,
          location_uri TEXT NOT NULL DEFAULT '',
          schema_version INT NOT NULL DEFAULT 1,
          content_hash TEXT,
          size_bytes BIGINT NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'migrating', 'deleted', 'tombstoned')),
          version INT NOT NULL DEFAULT 1,
          replica_shards JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (pool_group, entity_type, record_id)
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS shard_registry_shard_idx ON shard_registry(pool_group, shard_id, status)`,
      sql`
        CREATE INDEX IF NOT EXISTS shard_registry_hash_idx
        ON shard_registry(pool_group, content_hash)
        WHERE content_hash IS NOT NULL AND status = 'active'
      `,
    ],
  },
  {
    name: 'idempotency_keys',
    requiredColumns: [
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'idempotency_key', typePrefix: 'text' },
      { name: 'entity_type', typePrefix: 'text' },
      { name: 'record_id', typePrefix: 'text' },
      { name: 'shard_id', typePrefix: 'text' },
      { name: 'status', typePrefix: 'text' },
      { name: 'response_digest', typePrefix: 'text' },
      { name: 'expires_at', typePrefix: 'timestamp' },
    ],
    requiredIndexes: ['idempotency_keys_expires_idx'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS idempotency_keys (
          pool_group TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          record_id TEXT NOT NULL,
          shard_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'committed', 'failed')),
          response_digest TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          expires_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (pool_group, idempotency_key)
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS idempotency_keys_expires_idx ON idempotency_keys(expires_at)`,
    ],
  },
  {
    name: 'media_objects',
    requiredColumns: [
      { name: 'id', typePrefix: 'text' },
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'content_hash', typePrefix: 'text' },
      { name: 'mime_type', typePrefix: 'text' },
      { name: 'size_bytes', typePrefix: 'bigint' },
      { name: 'storage_backend', typePrefix: 'text' },
      { name: 'storage_key', typePrefix: 'text' },
      { name: 'ref_count', typePrefix: 'integer' },
    ],
    requiredIndexes: ['media_objects_pool_hash_uidx'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS media_objects (
          id TEXT PRIMARY KEY,
          pool_group TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          original_name TEXT NOT NULL DEFAULT '',
          mime_type TEXT NOT NULL,
          size_bytes BIGINT NOT NULL,
          storage_backend TEXT NOT NULL CHECK (storage_backend IN ('object_storage', 'postgres_blob')),
          storage_key TEXT NOT NULL,
          content_base64 TEXT,
          ref_count INT NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (pool_group, content_hash)
        )
      `,
      sql`
        CREATE UNIQUE INDEX IF NOT EXISTS media_objects_pool_hash_uidx
        ON media_objects(pool_group, content_hash)
      `,
    ],
  },
  {
    name: 'shard_write_journal',
    requiredColumns: [
      { name: 'op_id', typePrefix: 'text' },
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'entity_type', typePrefix: 'text' },
      { name: 'record_id', typePrefix: 'text' },
      { name: 'target_shard_id', typePrefix: 'text' },
      { name: 'status', typePrefix: 'text' },
    ],
    requiredIndexes: ['shard_write_journal_status_idx'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS shard_write_journal (
          op_id TEXT PRIMARY KEY,
          pool_group TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          record_id TEXT NOT NULL,
          target_shard_id TEXT NOT NULL,
          idempotency_key TEXT,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'committed', 'compensating', 'compensated', 'needs_reconciliation')),
          attempts INT NOT NULL DEFAULT 0,
          last_error TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `,
      sql`CREATE INDEX IF NOT EXISTS shard_write_journal_status_idx ON shard_write_journal(status, updated_at)`,
    ],
  },
  {
    name: 'shard_rebalance_jobs',
    requiredColumns: [
      { name: 'job_id', typePrefix: 'text' },
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'status', typePrefix: 'text' },
      { name: 'total_items', typePrefix: 'integer' },
      { name: 'plan_json', typePrefix: 'jsonb' },
    ],
    requiredIndexes: ['shard_rebalance_jobs_pkey'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS shard_rebalance_jobs (
          job_id TEXT PRIMARY KEY,
          pool_group TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('planned', 'running', 'verifying', 'completed', 'rolled_back', 'failed')),
          total_items INT NOT NULL DEFAULT 0,
          copied_items INT NOT NULL DEFAULT 0,
          verified_items INT NOT NULL DEFAULT 0,
          switched_items INT NOT NULL DEFAULT 0,
          failed_items INT NOT NULL DEFAULT 0,
          plan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          last_error TEXT,
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          completed_at TIMESTAMPTZ
        )
      `,
    ],
  },
  {
    name: 'shard_node_metadata',
    requiredColumns: [
      { name: 'node_id', typePrefix: 'text' },
      { name: 'pool_group', typePrefix: 'text' },
      { name: 'env_key', typePrefix: 'text' },
      { name: 'schema_version', typePrefix: 'integer' },
      { name: 'draining', typePrefix: 'boolean' },
    ],
    requiredIndexes: ['shard_node_metadata_pkey'],
    createStatements: (sql) => [
      sql`
        CREATE TABLE IF NOT EXISTS shard_node_metadata (
          node_id TEXT PRIMARY KEY,
          pool_group TEXT NOT NULL,
          env_key TEXT NOT NULL,
          schema_version INT NOT NULL DEFAULT 1,
          draining BOOLEAN NOT NULL DEFAULT FALSE,
          last_inspected_at TIMESTAMPTZ,
          last_size_bytes BIGINT NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `,
    ],
  },
];

// Domain-isolated tables monitored for read-only structural health (never modified destructively)
const SITE_DOMAIN_TABLES = [
  'users',
  'sessions',
  'app_settings',
  'threads',
  'group_members',
  'contacts',
  'message_attachments',
  'messages',
  'group_message_deletions',
  'blocked_users',
  'call_logs',
] as const;

const PANEL_DOMAIN_TABLES = [
  'admin_credentials',
  'admin_sessions',
  'admin_audit_logs',
  'admin_trash',
] as const;

export interface InspectableNode {
  nodeId: string;
  envKey: string;
  poolGroup: PoolGroup;
  getClient: () => NeonQueryFunction<false, false>;
}

function migrationChecksum(id: string): string {
  return crypto
    .createHash('sha256')
    .update(`${id}:${SHARD_SCHEMA_VERSION}:${APP_SCHEMA_VERSION_TAG}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Inspects a single Postgres node for missing sharding metadata tables, columns,
 * indexes, and type mismatches. When `mode === 'apply_missing'`, creates ONLY
 * missing additive objects and records the migration inside `schema_migrations`.
 */
export async function inspectNodeSchema(
  node: InspectableNode,
  mode: 'dry_run' | 'apply_missing'
): Promise<NodeSchemaInspection> {
  const started = Date.now();
  const checkedAt = new Date().toISOString();
  const missingItems: SchemaObjectDiff[] = [];
  const appliedMigrations: string[] = [];
  const warnings: string[] = [];

  try {
    const sql = node.getClient();

    const [existingTablesRows, existingColsRows, existingIdxRows] = (await sql.transaction([
      sql`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
      `,
      sql`
        SELECT table_name, column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
      `,
      sql`
        SELECT tablename, indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
      `,
    ])) as [
      Array<Record<string, unknown>>,
      Array<Record<string, unknown>>,
      Array<Record<string, unknown>>,
    ];
    const existingTables = new Set(existingTablesRows.map((r) => String(r.table_name)));
    const colMap = new Map<string, Map<string, string>>();
    for (const row of existingColsRows) {
      const tName = String(row.table_name);
      const cName = String(row.column_name);
      const cType = String(row.data_type).toLowerCase();
      if (!colMap.has(tName)) colMap.set(tName, new Map());
      colMap.get(tName)!.set(cName, cType);
    }
    const existingIndexes = new Set(existingIdxRows.map((r) => String(r.indexname)));

    // Check additive sharding metadata layer
    const pendingStatements: Array<ReturnType<NeonQueryFunction<false, false>>> = [];
    const pendingMigrationIds: string[] = [];

    for (const spec of SHARDING_METADATA_TABLES) {
      if (!existingTables.has(spec.name)) {
        missingItems.push({
          category: 'table',
          name: spec.name,
          tableName: spec.name,
          action: mode === 'apply_missing' ? 'created' : 'missing',
          detail: `جدول بيانات التوزيع المفقود (${spec.name})`,
        });
        if (mode === 'apply_missing') {
          pendingStatements.push(...spec.createStatements(sql));
          pendingMigrationIds.push(`001_create_${spec.name}`);
        }
        continue;
      }

      const tableCols = colMap.get(spec.name) ?? new Map<string, string>();
      for (const reqCol of spec.requiredColumns) {
        const actualType = tableCols.get(reqCol.name);
        if (!actualType) {
          missingItems.push({
            category: 'column',
            name: reqCol.name,
            tableName: spec.name,
            action: 'missing',
            detail: `حقل مفقود في ${spec.name}: يتطلب مراجعة migration آمنة.`,
          });
          warnings.push(`الحقل ${spec.name}.${reqCol.name} مفقود — لم يتم تعديله تلقائياً حرصاً على سلامة البيانات.`);
        } else if (!actualType.startsWith(reqCol.typePrefix)) {
          missingItems.push({
            category: 'column',
            name: reqCol.name,
            tableName: spec.name,
            action: 'type_mismatch',
            detail: `نوع الحقل ${actualType} يختلف عن المتوقع (${reqCol.typePrefix})`,
          });
          warnings.push(
            `تباين نوع البيانات في ${spec.name}.${reqCol.name}: الموجود ${actualType}، المتوقع ${reqCol.typePrefix} (تم تجاهل التعديل التلقائي).`
          );
        }
      }

      for (const reqIdx of spec.requiredIndexes) {
        if (!existingIndexes.has(reqIdx)) {
          missingItems.push({
            category: 'index',
            name: reqIdx,
            tableName: spec.name,
            action: mode === 'apply_missing' ? 'created' : 'missing',
            detail: `فهرس مفقود على ${spec.name}`,
          });
          if (mode === 'apply_missing') {
            pendingStatements.push(...spec.createStatements(sql));
            pendingMigrationIds.push(`001_ensure_idx_${reqIdx}`);
          }
        }
      }
    }

    // Read-only verification of core Salmy site & admin tables across unified STORAGE_CONFIG.database nodes
    if (node.poolGroup === 'site_data' || node.poolGroup === 'panel_data') {
      const missingSite = SITE_DOMAIN_TABLES.filter((t) => !existingTables.has(t));
      if (missingSite.length > 0 && missingSite.length < SITE_DOMAIN_TABLES.length) {
        warnings.push(
          `بعض جداول الموقع غير موجودة على هذه العقدة: ${missingSite.join(', ')}`
        );
      }
      const missingPanel = PANEL_DOMAIN_TABLES.filter((t) => !existingTables.has(t));
      if (missingPanel.length > 0 && missingPanel.length < PANEL_DOMAIN_TABLES.length) {
        warnings.push(
          `بعض جداول لوحة التحكم غير موجودة على هذه العقدة: ${missingPanel.join(', ')}`
        );
      }
    }

    if (mode === 'apply_missing' && pendingStatements.length > 0) {
      const uniqueMigIds = Array.from(new Set(pendingMigrationIds));
      const migrationStatements = uniqueMigIds.map((migId) => {
        const checksum = migrationChecksum(migId);
        return sql`
          INSERT INTO schema_migrations (id, version, description, checksum, app_version, rollback_note)
          VALUES (
            ${migId},
            ${SHARD_SCHEMA_VERSION},
            ${'Additive non-destructive sharding metadata initialization'},
            ${checksum},
            ${APP_SCHEMA_VERSION_TAG},
            ${'Safe additive object; rollback only by disabling sharding routes without dropping data.'}
          )
          ON CONFLICT (id) DO NOTHING
        `;
      });
      await sql.transaction([...pendingStatements, ...migrationStatements]);
      appliedMigrations.push(...uniqueMigIds);
    }

    // Read current applied schema version & record node inspection metadata in a single round-trip
    let appliedVersion = 0;
    const hasMigrationsTable =
      existingTables.has('schema_migrations') || appliedMigrations.length > 0;
    const hasMetadataTable =
      existingTables.has('shard_node_metadata') ||
      appliedMigrations.includes('001_create_shard_node_metadata');

    if (hasMigrationsTable && hasMetadataTable) {
      try {
        const [verRows] = (await sql.transaction([
          sql`SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM schema_migrations`,
          sql`
            INSERT INTO shard_node_metadata (node_id, pool_group, env_key, schema_version, last_inspected_at, updated_at)
            VALUES (
              ${node.nodeId},
              ${node.poolGroup},
              ${node.envKey},
              ${appliedMigrations.length > 0 ? SHARD_SCHEMA_VERSION : 0},
              NOW(),
              NOW()
            )
            ON CONFLICT (node_id) DO UPDATE
            SET schema_version = GREATEST(shard_node_metadata.schema_version, EXCLUDED.schema_version),
                last_inspected_at = NOW(),
                updated_at = NOW()
          `,
        ])) as [Array<Record<string, unknown>>, Array<Record<string, unknown>>];
        appliedVersion = Number(verRows[0]?.max_ver ?? 0);
      } catch {
        appliedVersion = appliedMigrations.length > 0 ? SHARD_SCHEMA_VERSION : 0;
      }
    } else if (hasMigrationsTable) {
      try {
        const verRows = (await sql`
          SELECT COALESCE(MAX(version), 0)::int AS max_ver FROM schema_migrations
        `) as Array<Record<string, unknown>>;
        appliedVersion = Number(verRows[0]?.max_ver ?? 0);
      } catch {
        appliedVersion = appliedMigrations.length > 0 ? SHARD_SCHEMA_VERSION : 0;
      }
    } else if (hasMetadataTable) {
      try {
        await sql`
          INSERT INTO shard_node_metadata (node_id, pool_group, env_key, schema_version, last_inspected_at, updated_at)
          VALUES (
            ${node.nodeId},
            ${node.poolGroup},
            ${node.envKey},
            ${SHARD_SCHEMA_VERSION},
            NOW(),
            NOW()
          )
          ON CONFLICT (node_id) DO UPDATE
          SET last_inspected_at = NOW(),
              updated_at = NOW()
        `;
      } catch {
        // Non-fatal metadata update
      }
    }

    return {
      nodeId: node.nodeId,
      envKey: node.envKey,
      poolGroup: node.poolGroup,
      checkedAt,
      reachable: true,
      latencyMs: Date.now() - started,
      appliedVersion,
      targetVersion: SHARD_SCHEMA_VERSION,
      appliedMigrations,
      missingItems,
      warnings,
      error: null,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown error');
    const redactedError = rawMsg
      .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
      .slice(0, 260);
    return {
      nodeId: node.nodeId,
      envKey: node.envKey,
      poolGroup: node.poolGroup,
      checkedAt,
      reachable: false,
      latencyMs: Date.now() - started,
      appliedVersion: 0,
      targetVersion: SHARD_SCHEMA_VERSION,
      appliedMigrations: [],
      missingItems: [],
      warnings: ['تعذر الاتصال بالعقدة أثناء الفحص البنيوي.'],
      error: redactedError,
    };
  }
}

export async function runSchemaInspectionSuite(
  nodes: InspectableNode[],
  mode: 'dry_run' | 'apply_missing'
): Promise<SchemaInspectionReport> {
  const startedAt = new Date().toISOString();
  const results: NodeSchemaInspection[] = [];

  for (const node of nodes) {
    results.push(await inspectNodeSchema(node, mode));
  }

  let totalMissing = 0;
  let totalCreated = 0;
  let totalWarnings = 0;
  for (const r of results) {
    for (const item of r.missingItems) {
      if (item.action === 'missing' || item.action === 'type_mismatch') totalMissing += 1;
      if (item.action === 'created') totalCreated += 1;
    }
    totalWarnings += r.warnings.length;
  }

  return {
    runId: crypto.randomUUID(),
    mode,
    startedAt,
    finishedAt: new Date().toISOString(),
    appVersion: APP_SCHEMA_VERSION_TAG,
    targetSchemaVersion: SHARD_SCHEMA_VERSION,
    nodes: results,
    totalMissing,
    totalCreated,
    totalWarnings,
  };
}

export async function fetchNodeMigrationHistory(
  nodes: InspectableNode[]
): Promise<
  Array<{
    nodeId: string;
    envKey: string;
    poolGroup: PoolGroup;
    migrations: Array<{
      id: string;
      version: number;
      description: string;
      checksum: string;
      appVersion: string;
      rollbackNote: string;
      appliedAt: string;
    }>;
  }>
> {
  const out: Array<{
    nodeId: string;
    envKey: string;
    poolGroup: PoolGroup;
    migrations: Array<{
      id: string;
      version: number;
      description: string;
      checksum: string;
      appVersion: string;
      rollbackNote: string;
      appliedAt: string;
    }>;
  }> = [];

  for (const node of nodes) {
    try {
      const sql = node.getClient();
      const rows = (await sql`
        SELECT id, version, description, checksum, app_version, rollback_note, applied_at
        FROM schema_migrations
        ORDER BY applied_at DESC
        LIMIT 100
      `) as Array<Record<string, unknown>>;
      out.push({
        nodeId: node.nodeId,
        envKey: node.envKey,
        poolGroup: node.poolGroup,
        migrations: rows.map((r) => ({
          id: String(r.id),
          version: Number(r.version ?? 0),
          description: String(r.description ?? ''),
          checksum: String(r.checksum ?? ''),
          appVersion: String(r.app_version ?? ''),
          rollbackNote: String(r.rollback_note ?? ''),
          appliedAt: r.applied_at ? new Date(String(r.applied_at)).toISOString() : '',
        })),
      });
    } catch {
      out.push({
        nodeId: node.nodeId,
        envKey: node.envKey,
        poolGroup: node.poolGroup,
        migrations: [],
      });
    }
  }
  return out;
}
