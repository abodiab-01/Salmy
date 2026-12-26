export type PoolGroup = 'site_data' | 'site_media' | 'panel_data' | 'panel_media';

export type NodeBackendKind = 'postgres' | 'object_storage' | 'unconfigured';

export type ShardNodeStatus =
  | 'healthy'
  | 'degraded'
  | 'offline'
  | 'draining'
  | 'unconfigured';

export type CircuitState = 'closed' | 'open' | 'half_open';

export type RegistryRecordStatus = 'active' | 'migrating' | 'deleted' | 'tombstoned';

export type ConfigSourceKind =
  | 'storage_config_database'
  | 'storage_config_object_storage'
  | 'storage_config'
  | 'unconfigured';

export interface PoolGroupSpec {
  id: PoolGroup;
  labelAr: string;
  descriptionAr: string;
  envPrefixes: string[];
  requiredSlotNames: string[];
  supportsObjectStorage: boolean;
}

export const POOL_GROUP_SPECS: ReadonlyArray<PoolGroupSpec> = [
  {
    id: 'site_data',
    labelAr: 'بيانات الموقع العامة',
    descriptionAr:
      'توزيع المستخدمين والمحادثات والرسائل والإعدادات أفقياً عبر جميع قواعد PostgreSQL المعرّفة داخل STORAGE_CONFIG.database.',
    envPrefixes: ['STORAGE_CONFIG.database'],
    requiredSlotNames: [],
    supportsObjectStorage: false,
  },
  {
    id: 'site_media',
    labelAr: 'صور الملفات والوسائط',
    descriptionAr:
      'توزيع صور الملفات ومرفقات الموقع عبر جميع مستودعات Object Storage المعرّفة داخل STORAGE_CONFIG.object_storage مع تتبع الموقع في Registry وبصمة SHA-256.',
    envPrefixes: ['STORAGE_CONFIG.object_storage'],
    requiredSlotNames: [],
    supportsObjectStorage: true,
  },
  {
    id: 'panel_data',
    labelAr: 'بيانات لوحة التحكم',
    descriptionAr:
      'توزيع بيانات لوحة التحكم وسجل التدقيق وسلة المحذوفات أفقياً عبر نفس مجموعة قواعد PostgreSQL داخل STORAGE_CONFIG.database دون تخصيص قاعدة لنوع واحد من البيانات.',
    envPrefixes: ['STORAGE_CONFIG.database'],
    requiredSlotNames: [],
    supportsObjectStorage: false,
  },
  {
    id: 'panel_media',
    labelAr: 'صور ومرفقات لوحة التحكم',
    descriptionAr:
      'توزيع ملفات ومرفقات لوحة التحكم عبر نفس مجموعة مستودعات Object Storage داخل STORAGE_CONFIG.object_storage مع تتبع موقع كل ملف في Registry.',
    envPrefixes: ['STORAGE_CONFIG.object_storage'],
    requiredSlotNames: [],
    supportsObjectStorage: true,
  },
];

export const SHARD_SCHEMA_VERSION = 1;
export const DEFAULT_VIRTUAL_SHARDS = 150;

export interface ShardNodeConfig {
  id: string;
  envKey: string;
  poolGroup: PoolGroup;
  slotIndex: number;
  backendKind: NodeBackendKind;
  redactedEndpoint: string;
  connectionDsnHash: string;
  isLegacyFallback: boolean;
  weight: number;
  virtualShardCount: number;
  configured: boolean;
  region?: string;
  bucket?: string;
  envSlot?: number;
  configSource?: 'storage_config_database' | 'storage_config_object_storage';
  authType?: 'none' | 'bearer' | 's3_sigv4';
}

export interface CircuitBreakerSnapshot {
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextProbeAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}

export interface ShardNodeMetrics {
  reads: number;
  writes: number;
  errors: number;
  retries: number;
  dedupHits: number;
  activeConnections: number;
  peakActiveConnections: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastLatencyMs: number | null;
  storageSizeBytes: number;
  recordCount: number;
  distributionPercent: number;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastHealthCheckAt: string | null;
}

export interface ShardNodeSnapshot {
  config: ShardNodeConfig;
  status: ShardNodeStatus;
  schemaVersion: number;
  circuitBreaker: CircuitBreakerSnapshot;
  metrics: ShardNodeMetrics;
  draining: boolean;
  availableForWrite: boolean;
  availableForRead: boolean;
}

export interface ShardRegistryEntry {
  recordId: string;
  entityType: string;
  poolGroup: PoolGroup;
  shardId: string;
  locationUri: string;
  schemaVersion: number;
  contentHash: string | null;
  sizeBytes: number;
  status: RegistryRecordStatus;
  version: number;
  replicaShards: string[];
  createdAt: string;
  updatedAt: string;
}

export interface IdempotencyRecord {
  idempotencyKey: string;
  poolGroup: PoolGroup;
  entityType: string;
  recordId: string;
  shardId: string;
  status: 'pending' | 'committed' | 'failed';
  responseDigest: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface SchemaObjectDiff {
  category: 'table' | 'column' | 'index' | 'constraint';
  name: string;
  tableName: string;
  action: 'ok' | 'missing' | 'created' | 'type_mismatch' | 'skipped_destructive';
  detail: string;
}

export interface NodeSchemaInspection {
  nodeId: string;
  envKey: string;
  poolGroup: PoolGroup;
  checkedAt: string;
  reachable: boolean;
  latencyMs: number;
  appliedVersion: number;
  targetVersion: number;
  appliedMigrations: string[];
  missingItems: SchemaObjectDiff[];
  warnings: string[];
  error: string | null;
}

export interface SchemaInspectionReport {
  runId: string;
  mode: 'dry_run' | 'apply_missing';
  startedAt: string;
  finishedAt: string;
  appVersion: string;
  targetSchemaVersion: number;
  nodes: NodeSchemaInspection[];
  totalMissing: number;
  totalCreated: number;
  totalWarnings: number;
}

export interface ConsistencyIssue {
  recordId: string;
  entityType: string;
  poolGroup: PoolGroup;
  issueType: 'missing_replica' | 'shard_mismatch' | 'version_conflict' | 'orphaned_entry';
  expectedShardId: string;
  actualShardId: string | null;
  detail: string;
  detectedAt: string;
}

export interface ConsistencyReport {
  checkedAt: string;
  poolGroupsChecked: PoolGroup[];
  recordsScanned: number;
  issueCount: number;
  issues: ConsistencyIssue[];
  healthy: boolean;
}

export interface RebalanceMoveItem {
  recordId: string;
  entityType: string;
  sourceShardId: string;
  targetShardId: string;
  sizeBytes: number;
  reason: string;
}

export interface RebalancePlan {
  planId: string;
  poolGroup: PoolGroup;
  createdAt: string;
  totalRecordsAnalyzed: number;
  proposedMoves: RebalanceMoveItem[];
  totalBytesToMove: number;
  currentDistribution: Record<string, { records: number; bytes: number; percent: number }>;
  projectedDistribution: Record<string, { records: number; bytes: number; percent: number }>;
  dryRunOnly: boolean;
  warnings: string[];
}

export type RebalanceJobStatus =
  | 'planned'
  | 'running'
  | 'verifying'
  | 'completed'
  | 'rolled_back'
  | 'failed';

export interface RebalanceJob {
  jobId: string;
  poolGroup: PoolGroup;
  status: RebalanceJobStatus;
  totalItems: number;
  copiedItems: number;
  verifiedItems: number;
  switchedItems: number;
  rolledBackItems?: number;
  failedItems: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  sourceShards: string[];
  targetShards: string[];
  lastError: string | null;
  canRollback: boolean;
}

export interface SagaStep<T = unknown> {
  name: string;
  shardId: string;
  execute: () => Promise<T>;
  compensate: (result: T | undefined) => Promise<void>;
}

export interface SagaExecutionResult {
  sagaId: string;
  status: 'committed' | 'compensated' | 'needs_reconciliation';
  completedSteps: string[];
  failedStep: string | null;
  compensationErrors: Array<{ step: string; error: string }>;
  note: string;
}

export interface PostgresEnvSlotSummary {
  slot: number;
  envKey: string;
  id: string;
  configured: boolean;
  valid: boolean;
  duplicate: boolean;
  redactedEndpoint: string;
  errorAr: string | null;
}

export interface ObjectStorageEnvSlotSummary {
  slot: number;
  envKey: string;
  id: string;
  enabled: boolean;
  configured: boolean;
  valid: boolean;
  duplicate: boolean;
  bucket: string | null;
  region: string | null;
  redactedEndpoint: string;
  missingKeys: string[];
  errorAr: string | null;
}

export interface ShardingMonitoringSnapshot {
  generatedAt: string;
  architectureMode: 'sharded' | 'invalid_config' | 'unconfigured';
  legacyFallbackActive: boolean;
  configSource: 'storage_config' | 'unconfigured';
  storageConfigStatus: {
    present: boolean;
    valid: boolean;
    parsedAt: string;
    totalEndpoints: number;
    counts: {
      postgres: number;
      objectStorage: number;
      database: number;
      images: number;
      panel: number;
      panel_images: number;
    };
    groupValid: {
      postgres: boolean;
      objectStorage: boolean;
    };
    diagnostics: Array<{
      level: 'error' | 'warning';
      group: 'postgres' | 'object_storage' | 'root';
      messageAr: string;
    }>;
  };
  postgresDatabases: ShardNodeSnapshot[];
  objectStorages: ShardNodeSnapshot[];
  postgresEnvStatus: PostgresEnvSlotSummary[];
  objectStorageEnvStatus: ObjectStorageEnvSlotSummary[];
  consistencyDisclaimerAr: string;
  availabilityDisclaimerAr: string;
  pools: Array<{
    spec: PoolGroupSpec;
    configSource: 'storage_config_database' | 'storage_config_object_storage' | 'unconfigured';
    nodes: ShardNodeSnapshot[];
    totalConfiguredNodes: number;
    healthyNodes: number;
    degradedNodes: number;
    offlineNodes: number;
    totalRecords: number;
    totalBytes: number;
    totalReads: number;
    totalWrites: number;
    virtualShardsTotal: number;
  }>;
  registryStats: {
    cachedEntries: number;
    persistentBackendNodes: number;
    replicationFactor: number;
    rebuiltFromDiskAt: string | null;
  };
  pendingJournalOps: number;
  recentSchemaReport: SchemaInspectionReport | null;
  recentConsistencyReport: ConsistencyReport | null;
  rebalanceJobs: RebalanceJob[];
}

export function redactEndpoint(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'غير مُعد';
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol;
    const host = parsed.hostname || 'unknown-host';
    const port = parsed.port ? `:${parsed.port}` : '';
    const dbName =
      protocol.startsWith('postgres') && parsed.pathname && parsed.pathname !== '/'
        ? `/${parsed.pathname.replace(/^\//, '').slice(0, 24)}`
        : '';
    return `${protocol}//${host}${port}${dbName}`;
  } catch {
    return trimmed
      .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
      .replace(/https?:\/\/[^@\s'"]+@/gi, 'https://[REDACTED]@')
      .slice(0, 48);
  }
}

export function detectBackendKind(rawUrl: string): NodeBackendKind {
  const trimmed = rawUrl.trim().toLowerCase();
  if (!trimmed) return 'unconfigured';
  if (trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://')) {
    return 'postgres';
  }
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('s3://') ||
    trimmed.startsWith('r2://')
  ) {
    return 'object_storage';
  }
  return 'unconfigured';
}
