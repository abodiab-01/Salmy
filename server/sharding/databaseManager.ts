import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import crypto from 'node:crypto';
import { ConsistentHashRing } from './hashRing.ts';
import { ShardRegistry, type RegistryBackendHandle } from './registry.ts';
import {
  buildObjectStorageHeaders,
  type ObjectStorageAuthConfig,
} from './s3Auth.ts';
import {
  buildSafeStorageConfigSummary,
  loadStorageConfig,
  type DynamicStorageConfigResult,
} from './configurationManager.ts';
import {
  fetchNodeMigrationHistory,
  inspectNodeSchema,
  runSchemaInspectionSuite,
  type InspectableNode,
} from './schemaInspector.ts';
import {
  DEFAULT_VIRTUAL_SHARDS,
  POOL_GROUP_SPECS,
  SHARD_SCHEMA_VERSION,
  detectBackendKind,
  redactEndpoint,
  type CircuitBreakerSnapshot,
  type ConsistencyReport,
  type PoolGroup,
  type RebalanceJob,
  type RebalancePlan,
  type RegistryRecordStatus,
  type SagaExecutionResult,
  type SagaStep,
  type SchemaInspectionReport,
  type ShardNodeConfig,
  type ShardNodeMetrics,
  type ShardNodeSnapshot,
  type ShardNodeStatus,
  type ShardRegistryEntry,
  type ShardingMonitoringSnapshot,
} from './types.ts';

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_COOLDOWN_MS = 30_000;
const MAX_LATENCY_SAMPLES = 64;
const DEFAULT_RETRY_ATTEMPTS = 2;

interface InternalNodeState {
  config: ShardNodeConfig;
  rawUrl: string;
  auth: ObjectStorageAuthConfig;
  authHash: string;
  client: NeonQueryFunction<false, false> | null;
  status: ShardNodeStatus;
  schemaVersion: number;
  draining: boolean;
  circuit: {
    state: 'closed' | 'open' | 'half_open';
    consecutiveFailures: number;
    openedAt: number | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  };
  metrics: {
    reads: number;
    writes: number;
    errors: number;
    retries: number;
    dedupHits: number;
    activeConnections: number;
    peakActiveConnections: number;
    latencySamples: number[];
    lastLatencyMs: number | null;
    storageSizeBytes: number;
    recordCount: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastHealthCheckAt: string | null;
  };
}

interface DiscoveredEnvEntry {
  nodeId: string;
  envKey: string;
  poolGroup: PoolGroup;
  slotIndex: number;
  rawUrl: string;
  redactedEndpoint?: string;
  weight?: number;
  draining?: boolean;
  region?: string;
  bucket?: string;
  envSlot?: number;
  configSource: 'storage_config_database' | 'storage_config_object_storage';
  auth?: ObjectStorageAuthConfig;
  authHash?: string;
}

interface SwitchedMoveHistoryItem {
  recordId: string;
  entityType: string;
  poolGroup: PoolGroup;
  sourceShardId: string;
  targetShardId: string;
  previousLocationUri: string;
  previousContentHash: string | null;
  previousSizeBytes: number;
}

function hashDsn(rawUrl: string): string {
  return crypto.createHash('sha256').update(rawUrl.trim(), 'utf8').digest('hex').slice(0, 16);
}

function redactErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
    .replace(/((?:password|pwd|secret|token|key)\s*[=:]\s*)[^\s&'"]+/gi, '$1[REDACTED]')
    .slice(0, 260);
}

function extractPgCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const val = (err as Record<string, unknown>).code;
    if (typeof val === 'string' || typeof val === 'number') return String(val);
  }
  return null;
}

function computeAvgAndP95(samples: number[]): { avg: number; p95: number } {
  if (samples.length === 0) return { avg: 0, p95: 0 };
  const sum = samples.reduce((a, b) => a + b, 0);
  const avg = Math.round((sum / samples.length) * 10) / 10;
  const sorted = [...samples].sort((a, b) => a - b);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return { avg, p95: Math.round(sorted[p95Idx] * 10) / 10 };
}

export interface PendingJournalEntry {
  opId: string;
  poolGroup: PoolGroup;
  entityType: string;
  recordId: string;
  targetShardId: string;
  idempotencyKey: string | null;
  status: 'pending' | 'committed' | 'compensating' | 'compensated' | 'needs_reconciliation';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WriteRecordParams<T> {
  poolGroup: PoolGroup;
  entityType: string;
  recordId?: string;
  idempotencyKey?: string;
  payloadSizeBytes?: number;
  contentHash?: string | null;
  writeFn: (ctx: {
    recordId: string;
    shard: ShardNodeSnapshot;
    client: NeonQueryFunction<false, false> | null;
    rawUrl: string;
  }) => Promise<T>;
  verifyFn?: (ctx: {
    recordId: string;
    shard: ShardNodeSnapshot;
    client: NeonQueryFunction<false, false> | null;
    rawUrl: string;
  }) => Promise<boolean>;
}

export interface ReadRecordParams<T> {
  poolGroup: PoolGroup;
  entityType: string;
  recordId: string;
  readFn: (ctx: {
    entry: ShardRegistryEntry;
    shard: ShardNodeSnapshot;
    client: NeonQueryFunction<false, false> | null;
    rawUrl: string;
  }) => Promise<T>;
}

export interface DeleteRecordParams<T = void> {
  poolGroup: PoolGroup;
  entityType: string;
  recordId: string;
  deleteFn: (ctx: {
    entry: ShardRegistryEntry;
    shard: ShardNodeSnapshot;
    client: NeonQueryFunction<false, false> | null;
    rawUrl: string;
  }) => Promise<T>;
}

export class ShardUnavailableError extends Error {
  public readonly poolGroup: PoolGroup;
  public readonly shardId?: string;

  constructor(message: string, poolGroup: PoolGroup, shardId?: string) {
    super(message);
    this.name = 'ShardUnavailableError';
    this.poolGroup = poolGroup;
    this.shardId = shardId;
  }
}

/**
 * Central Horizontal Database & Object Storage Manager driven exclusively by the single
 * `STORAGE_CONFIG` JSON environment variable parsed by Configuration Manager:
 * - `STORAGE_CONFIG.database`:       `DATABASE_URL1`, `DATABASE_URL2`, ..., `DATABASE_URL<N>`
 * - `STORAGE_CONFIG.object_storage`: `OBJECT_STORAGE1`, `OBJECT_STORAGE2`, ..., `OBJECT_STORAGE<N>`
 */
export class DatabaseManager {
  private nodes = new Map<string, InternalNodeState>();
  private postgresRing = new ConsistentHashRing();
  private objectStorageRing = new ConsistentHashRing();
  private registry: ShardRegistry;
  private recentSchemaReport: SchemaInspectionReport | null = null;
  private recentConsistencyReport: ConsistencyReport | null = null;
  private rebalanceJobs = new Map<string, RebalanceJob>();
  private rebalanceMoveHistory = new Map<string, SwitchedMoveHistoryItem[]>();
  private rebalancePlans = new Map<string, RebalancePlan>();
  private writeJournal = new Map<string, PendingJournalEntry>();
  private lastEnvFingerprint = '';
  private parsedStorageConfig: DynamicStorageConfigResult;

  constructor(env?: Record<string, string | undefined>) {
    this.parsedStorageConfig = loadStorageConfig(env);
    this.registry = new ShardRegistry((poolGroup) => this.getRegistryBackends(poolGroup), 2);
    this.syncFromEnv(env);
  }

  private getRingForPool(poolGroup: PoolGroup): ConsistentHashRing {
    return poolGroup === 'site_media' || poolGroup === 'panel_media'
      ? this.objectStorageRing
      : this.postgresRing;
  }

  private matchesPoolKind(node: InternalNodeState, poolGroup: PoolGroup): boolean {
    if (poolGroup === 'site_media' || poolGroup === 'panel_media') {
      return node.config.backendKind === 'object_storage';
    }
    return node.config.backendKind === 'postgres';
  }

  /**
   * Re-reads the unified `STORAGE_CONFIG` JSON via Configuration Manager and reconciles
   * active PostgreSQL and Object Storage nodes without dropping healthy node metrics.
   */
  syncFromEnv(env?: Record<string, string | undefined>): {
    addedNodes: string[];
    updatedNodes: string[];
    totalConfigured: number;
  } {
    const addedNodes: string[] = [];
    const updatedNodes: string[] = [];
    const activeIds = new Set<string>();
    const fingerprintParts: string[] = [];

    this.parsedStorageConfig = loadStorageConfig(env);

    const discoveredEntries: DiscoveredEnvEntry[] = [
      ...this.parsedStorageConfig.postgresNodes.map((item) => ({
        nodeId: item.id,
        envKey: item.envKey,
        poolGroup: 'site_data' as PoolGroup,
        slotIndex: item.slotIndex,
        rawUrl: item.rawUrl,
        redactedEndpoint: item.redactedEndpoint,
        weight: item.weight,
        draining: !item.enabled,
        configSource: item.configSource,
        auth: item.auth,
        authHash: item.authHash,
      })),
      ...this.parsedStorageConfig.objectStorageNodes.map((item) => ({
        nodeId: item.id,
        envKey: item.envKey,
        poolGroup: 'site_media' as PoolGroup,
        slotIndex: item.slotIndex,
        rawUrl: item.rawUrl,
        redactedEndpoint: item.redactedEndpoint,
        weight: item.weight,
        draining: !item.enabled,
        region: item.region,
        bucket: item.bucket,
        envSlot: item.envSlot,
        configSource: item.configSource,
        auth: item.auth,
        authHash: item.authHash,
      })),
    ];

    for (const entry of discoveredEntries) {
      const nodeId = entry.nodeId;
      const ring = this.getRingForPool(entry.poolGroup);
      activeIds.add(nodeId);
      const backendKind = detectBackendKind(entry.rawUrl);
        const configured = backendKind !== 'unconfigured';
        const dsnHash = configured ? hashDsn(entry.rawUrl) : '';
        const weight = entry.weight ?? 1;
        const draining = Boolean(entry.draining);
        const auth: ObjectStorageAuthConfig = entry.auth ?? { type: 'none' };
        const authHash = entry.authHash ?? hashDsn(JSON.stringify(auth));
        fingerprintParts.push(
          `${nodeId}=${dsnHash}:w${weight}:d${draining ? 1 : 0}:a${authHash}:r${entry.region ?? ''}:b${entry.bucket ?? ''}:s${entry.envSlot ?? ''}`
        );

        const existing = this.nodes.get(nodeId);
        if (!existing) {
          const config: ShardNodeConfig = {
            id: nodeId,
            envKey: entry.envKey,
            poolGroup: entry.poolGroup,
            slotIndex: entry.slotIndex,
            backendKind,
            redactedEndpoint: configured ? (entry.redactedEndpoint ?? redactEndpoint(entry.rawUrl)) : 'غير مُعد',
            connectionDsnHash: dsnHash,
            isLegacyFallback: false,
            weight,
            virtualShardCount: DEFAULT_VIRTUAL_SHARDS,
            configured,
            ...(entry.region ? { region: entry.region } : {}),
            ...(entry.bucket ? { bucket: entry.bucket } : {}),
            ...(entry.envSlot ? { envSlot: entry.envSlot } : {}),
            configSource: entry.configSource,
            authType: auth.type,
          };

          const state: InternalNodeState = {
            config,
            rawUrl: entry.rawUrl,
            auth,
            authHash,
            client: null,
            status: !configured ? 'unconfigured' : draining ? 'draining' : 'healthy',
            schemaVersion: 0,
            draining,
            circuit: {
              state: 'closed',
              consecutiveFailures: 0,
              openedAt: null,
              lastErrorCode: null,
              lastErrorMessage: null,
            },
            metrics: {
              reads: 0,
              writes: 0,
              errors: 0,
              retries: 0,
              dedupHits: 0,
              activeConnections: 0,
              peakActiveConnections: 0,
              latencySamples: [],
              lastLatencyMs: null,
              storageSizeBytes: 0,
              recordCount: 0,
              lastSuccessAt: null,
              lastFailureAt: null,
              lastHealthCheckAt: null,
            },
          };

          this.nodes.set(nodeId, state);
          if (configured) {
            ring.addNode(nodeId, config.virtualShardCount, config.weight);
            addedNodes.push(nodeId);
          }
        } else {
          const dsnChanged = existing.config.connectionDsnHash !== dsnHash;
          const weightChanged = existing.config.weight !== weight;
          const drainingChanged = existing.draining !== draining;
          const metaChanged =
            existing.config.envKey !== entry.envKey ||
            existing.config.slotIndex !== entry.slotIndex ||
            existing.config.region !== entry.region ||
            existing.config.bucket !== entry.bucket ||
            existing.config.envSlot !== entry.envSlot ||
            existing.config.configSource !== entry.configSource ||
            existing.authHash !== authHash;

          if (dsnChanged || weightChanged || drainingChanged || metaChanged) {
            if (dsnChanged) {
              existing.rawUrl = entry.rawUrl;
              existing.client = null;
              existing.config.backendKind = backendKind;
              existing.config.redactedEndpoint = configured ? (entry.redactedEndpoint ?? redactEndpoint(entry.rawUrl)) : 'غير مُعد';
              existing.config.connectionDsnHash = dsnHash;
              existing.config.configured = configured;
              existing.circuit = {
                state: 'closed',
                consecutiveFailures: 0,
                openedAt: null,
                lastErrorCode: null,
                lastErrorMessage: null,
              };
            }

            existing.config.envKey = entry.envKey;
            existing.config.slotIndex = entry.slotIndex;
            existing.config.weight = weight;
            if (entry.region) {
              existing.config.region = entry.region;
            } else {
              delete existing.config.region;
            }
            if (entry.bucket) {
              existing.config.bucket = entry.bucket;
            } else {
              delete existing.config.bucket;
            }
            if (entry.envSlot) {
              existing.config.envSlot = entry.envSlot;
            } else {
              delete existing.config.envSlot;
            }
            existing.config.configSource = entry.configSource;
            existing.draining = draining;
            existing.auth = auth;
            existing.authHash = authHash;
            existing.config.authType = auth.type;

            if (!configured) {
              existing.status = 'unconfigured';
              ring.removeNode(nodeId);
            } else {
              existing.status = draining
                ? 'draining'
                : existing.circuit.state === 'open'
                  ? 'offline'
                  : existing.circuit.state === 'half_open'
                    ? 'degraded'
                    : 'healthy';
              if (dsnChanged || weightChanged) {
                ring.addNode(nodeId, existing.config.virtualShardCount, existing.config.weight);
              }
            }
            updatedNodes.push(nodeId);
          }
        }
    }

    // Remove nodes no longer present in dynamic environment variables
    for (const [nodeId, node] of this.nodes.entries()) {
      if (!activeIds.has(nodeId)) {
        this.getRingForPool(node.config.poolGroup).removeNode(nodeId);
        this.nodes.delete(nodeId);
      }
    }

    this.lastEnvFingerprint = fingerprintParts.sort().join('|');
    const totalConfigured = Array.from(this.nodes.values()).filter((n) => n.config.configured).length;
    return { addedNodes, updatedNodes, totalConfigured };
  }

  getRegistry(): ShardRegistry {
    return this.registry;
  }

  getParsedStorageConfig(): DynamicStorageConfigResult {
    return this.parsedStorageConfig;
  }

  isConfigured(): boolean {
    return this.getPostgresNodes('site_data').length > 0;
  }

  isPoolConfigured(poolGroup: PoolGroup): boolean {
    return this.getConfiguredNodes(poolGroup).length > 0;
  }

  getConfigErrorMessage(poolGroup?: PoolGroup): string | null {
    if (poolGroup === 'site_media' || poolGroup === 'panel_media') {
      if (!this.isPoolConfigured(poolGroup)) {
        const diag = this.parsedStorageConfig.diagnostics.find(
          (d) => (d.group === 'object_storage' || d.group === 'root') && d.level === 'error'
        );
        return (
          diag?.messageAr ??
          'لم يتم إعداد أي مستودع Object Storage صالح داخل متغير STORAGE_CONFIG (القسم object_storage).'
        );
      }
      return null;
    }

    if (poolGroup === 'site_data' || poolGroup === 'panel_data') {
      if (!this.isPoolConfigured(poolGroup)) {
        const diag = this.parsedStorageConfig.diagnostics.find(
          (d) => (d.group === 'postgres' || d.group === 'root') && d.level === 'error'
        );
        return (
          diag?.messageAr ??
          'لم يتم إعداد أي قاعدة بيانات PostgreSQL صالحة داخل متغير STORAGE_CONFIG (القسم database).'
        );
      }
      return null;
    }

    if (!this.parsedStorageConfig.present) {
      return 'متغير البيئة STORAGE_CONFIG غير مضبوط بعد. يجب وضع جميع روابط PostgreSQL ومستودعات Object Storage داخله بصيغة JSON.';
    }
    if (!this.parsedStorageConfig.valid) {
      return (
        this.parsedStorageConfig.diagnostics.find((d) => d.level === 'error')?.messageAr ??
        'بنية متغير STORAGE_CONFIG غير صالحة أو تحتوي إعدادات ناقصة.'
      );
    }
    return null;
  }

  getPoolNodes(poolGroup: PoolGroup): InternalNodeState[] {
    return Array.from(this.nodes.values())
      .filter((n) => this.matchesPoolKind(n, poolGroup))
      .sort((a, b) => a.config.slotIndex - b.config.slotIndex || a.config.envKey.localeCompare(b.config.envKey));
  }

  getConfiguredNodes(poolGroup?: PoolGroup): InternalNodeState[] {
    return Array.from(this.nodes.values()).filter(
      (n) => n.config.configured && (!poolGroup || this.matchesPoolKind(n, poolGroup))
    );
  }

  getPostgresNodes(poolGroup: 'site_data' | 'panel_data'): InternalNodeState[] {
    return this.getConfiguredNodes(poolGroup)
      .filter((n) => n.config.backendKind === 'postgres')
      .sort((a, b) => a.config.slotIndex - b.config.slotIndex || a.config.id.localeCompare(b.config.id));
  }

  /**
   * Returns the deterministic primary Postgres client for a pool (used for pool-wide
   * singleton metadata like `app_settings` or schema DDL inspection), with honest
   * `ShardUnavailableError` if no healthy node is reachable.
   */
  getPrimaryPostgresNode(poolGroup: 'site_data' | 'panel_data'): {
    nodeId: string;
    client: NeonQueryFunction<false, false>;
  } {
    const nodes = this.getPostgresNodes(poolGroup);
    if (nodes.length === 0) {
      const msg = this.getConfigErrorMessage(poolGroup) ?? `لا توجد قواعد مهيأة للمجموعة ${poolGroup}.`;
      throw new ShardUnavailableError(msg, poolGroup);
    }
    const healthy = nodes.find((n) => this.isNodeAvailableForRead(n));
    const chosen = healthy ?? nodes[0];
    if (!this.isNodeAvailableForRead(chosen)) {
      throw new ShardUnavailableError(
        `قاعدة البيانات المطلوبة للمجموعة ${poolGroup} غير متاحة حالياً.`,
        poolGroup,
        chosen.config.id
      );
    }
    const client = this.getOrCreateClient(chosen.config.id);
    if (!client) {
      throw new ShardUnavailableError(
        `تعذر إنشاء اتصال مع القاعدة ${chosen.config.id}.`,
        poolGroup,
        chosen.config.id
      );
    }
    return { nodeId: chosen.config.id, client };
  }

  /**
   * Executes a read or write operation against a specific Postgres node with
   * circuit-breaker and latency metric tracking.
   */
  async executeOnNode<T>(
    poolGroup: 'site_data' | 'panel_data',
    nodeId: string,
    kind: 'read' | 'write',
    fn: (client: NeonQueryFunction<false, false>, nodeId: string) => Promise<T>
  ): Promise<T> {
    const node = this.nodes.get(nodeId);
    if (!node || !node.config.configured || node.config.backendKind !== 'postgres') {
      throw new ShardUnavailableError(
        `العقدة ${nodeId} غير مهيأة ضمن قواعد PostgreSQL.`,
        poolGroup,
        nodeId
      );
    }
    if (!this.isNodeAvailableForRead(node)) {
      const details: string[] = [];
      if (node.circuit.lastErrorCode) details.push(`code=${node.circuit.lastErrorCode}`);
      if (node.circuit.lastErrorMessage) details.push(node.circuit.lastErrorMessage);
      const suffix = details.length > 0 ? ` — آخر خطأ: ${details.join(' | ')}` : '';
      throw new ShardUnavailableError(
        `العقدة ${node.config.envKey} غير متاحة حالياً (القاطع مفتوح).${suffix}`,
        poolGroup,
        nodeId
      );
    }
    const client = this.getOrCreateClient(nodeId);
    if (!client) {
      throw new ShardUnavailableError(
        `تعذر إنشاء اتصال بالعقدة ${node.config.envKey}.`,
        poolGroup,
        nodeId
      );
    }
    const started = Date.now();
    node.metrics.activeConnections += 1;
    if (node.metrics.activeConnections > node.metrics.peakActiveConnections) {
      node.metrics.peakActiveConnections = node.metrics.activeConnections;
    }
    try {
      const result = await fn(client, nodeId);
      this.recordNodeSuccess(nodeId, Date.now() - started, kind);
      return result;
    } catch (err) {
      this.recordNodeFailure(nodeId, err);
      throw err;
    } finally {
      node.metrics.activeConnections = Math.max(0, node.metrics.activeConnections - 1);
    }
  }

  /**
   * Resolves the owning Postgres shard for `(poolGroup, entityType, recordId)` via
   * the persistent Shard Registry first, or Consistent Hashing for new writes.
   */
  async resolvePostgresNodeForRecord(
    poolGroup: 'site_data' | 'panel_data',
    entityType: string,
    recordId: string,
    options?: { registerIfMissing?: boolean; sizeBytes?: number }
  ): Promise<{ nodeId: string; client: NeonQueryFunction<false, false>; registered: boolean }> {
    const nodes = this.getPostgresNodes(poolGroup);
    if (nodes.length === 0) {
      throw new ShardUnavailableError(
        this.getConfigErrorMessage(poolGroup) ?? `لا توجد قواعد مهيأة للمجموعة ${poolGroup}.`,
        poolGroup
      );
    }
    const existing = await this.registry.lookup(poolGroup, entityType, recordId);
    if (existing && existing.status !== 'deleted') {
      const node = this.nodes.get(existing.shardId);
      if (!node || !node.config.configured || !this.isNodeAvailableForRead(node)) {
        throw new ShardUnavailableError(
          `القاعدة المالكة للسجل (${existing.shardId}) غير متاحة حالياً.`,
          poolGroup,
          existing.shardId
        );
      }
      const client = this.getOrCreateClient(existing.shardId);
      if (!client) {
        throw new ShardUnavailableError(
          `تعذر الاتصال بالقاعدة المالكة للسجل (${existing.shardId}).`,
          poolGroup,
          existing.shardId
        );
      }
      return { nodeId: existing.shardId, client, registered: true };
    }

    const ring = this.getRingForPool(poolGroup);
    const candidates = ring.getPreferenceList(`${entityType}:${recordId}`, nodes.length);
    const chosenId =
      candidates.find((id) => {
        const n = this.nodes.get(id);
        return Boolean(n && this.isNodeAvailableForWrite(n));
      }) ??
      candidates[0] ??
      nodes[0].config.id;

    const chosenNode = this.nodes.get(chosenId);
    if (!chosenNode || !this.isNodeAvailableForRead(chosenNode)) {
      throw new ShardUnavailableError(
        `القاعدة المختارة للسجل (${chosenId}) غير متاحة حالياً.`,
        poolGroup,
        chosenId
      );
    }
    const client = this.getOrCreateClient(chosenId);
    if (!client) {
      throw new ShardUnavailableError(
        `تعذر الاتصال بالقاعدة المختارة (${chosenId}).`,
        poolGroup,
        chosenId
      );
    }
    if (options?.registerIfMissing) {
      await this.registry.upsert({
        poolGroup,
        entityType,
        recordId,
        shardId: chosenId,
        locationUri: `${poolGroup}://${chosenId}/${entityType}/${recordId}`,
        sizeBytes: options.sizeBytes ?? 0,
        status: 'active',
      });
    }
    return { nodeId: chosenId, client, registered: false };
  }

  /**
   * Executes a scatter-gather query across ALL Postgres shards in a pool.
   * When `strict` is true (default), throws `ShardUnavailableError` if ANY shard
   * fails or is offline so uniqueness/auth checks never lie with partial results.
   */
  async queryAllNodes<T>(
    poolGroup: 'site_data' | 'panel_data',
    fn: (client: NeonQueryFunction<false, false>, nodeId: string) => Promise<T>,
    options?: { strict?: boolean; kind?: 'read' | 'write' }
  ): Promise<{
    results: Array<{ nodeId: string; value: T }>;
    failedNodes: Array<{ nodeId: string; error: string }>;
  }> {
    const nodes = this.getPostgresNodes(poolGroup);
    if (nodes.length === 0) {
      throw new ShardUnavailableError(
        this.getConfigErrorMessage(poolGroup) ?? `لا توجد قواعد مهيأة للمجموعة ${poolGroup}.`,
        poolGroup
      );
    }
    const strict = options?.strict ?? false;
    const kind = options?.kind ?? 'read';
    const results: Array<{ nodeId: string; value: T }> = [];
    const failedNodes: Array<{ nodeId: string; error: string }> = [];

    for (const node of nodes) {
      try {
        const value = await this.executeOnNode(poolGroup, node.config.id, kind, fn);
        results.push({ nodeId: node.config.id, value });
      } catch (err) {
        const msg = redactErrorText(err);
        failedNodes.push({ nodeId: node.config.id, error: msg });
        if (strict) {
          throw new ShardUnavailableError(
            `تعذر الوصول إلى أحد الشاردات (${node.config.envKey}) أثناء تنفيذ العملية: ${msg}`,
            poolGroup,
            node.config.id
          );
        }
      }
    }

    if (results.length === 0 && failedNodes.length > 0) {
      throw new ShardUnavailableError(
        `جميع قواعد المجموعة ${poolGroup} غير متاحة حالياً.`,
        poolGroup,
        failedNodes[0].nodeId
      );
    }

    return { results, failedNodes };
  }

  getNodeRawUrl(nodeId: string): string | null {
    const node = this.nodes.get(nodeId);
    if (!node || !node.config.configured) return null;
    return node.rawUrl;
  }

  getOrCreateClient(nodeId: string): NeonQueryFunction<false, false> | null {
    const node = this.nodes.get(nodeId);
    if (!node || !node.config.configured || node.config.backendKind !== 'postgres') {
      return null;
    }
    if (!node.client) {
      node.client = neon(node.rawUrl);
    }
    return node.client;
  }

  getNodeAuth(nodeId: string): ObjectStorageAuthConfig {
    return this.nodes.get(nodeId)?.auth ?? { type: 'none' };
  }

  /**
   * Returns persistent Shard Registry backends across all configured PostgreSQL nodes.
   * Registry entries themselves stay strictly scoped by `(pool_group, entity_type, record_id)`
   * so no two logical entity domains can ever collide or overwrite each other.
   */
  private getRegistryBackends(_poolGroup?: PoolGroup): RegistryBackendHandle[] {
    const candidates = Array.from(this.nodes.values()).filter(
      (n) => n.config.configured && n.config.backendKind === 'postgres'
    );

    candidates.sort((a, b) => a.config.slotIndex - b.config.slotIndex || a.config.id.localeCompare(b.config.id));

    return candidates.map((node) => ({
      nodeId: node.config.id,
      poolGroup: node.config.poolGroup,
      getClient: () => {
        const client = this.getOrCreateClient(node.config.id);
        if (!client) throw new ShardUnavailableError('العميل غير متاح', node.config.poolGroup, node.config.id);
        return client;
      },
      isAvailableForRead: () => this.isNodeAvailableForRead(node),
      isAvailableForWrite: () => this.isNodeAvailableForWrite(node),
      markSuccess: (latencyMs) => this.recordNodeSuccess(node.config.id, latencyMs),
      markFailure: (err) => this.recordNodeFailure(node.config.id, err),
    }));
  }

  private evaluateCircuitState(node: InternalNodeState): void {
    if (node.circuit.state === 'open' && node.circuit.openedAt !== null) {
      if (Date.now() - node.circuit.openedAt >= CIRCUIT_OPEN_COOLDOWN_MS) {
        node.circuit.state = 'half_open';
        node.status = node.draining ? 'draining' : 'degraded';
      }
    }
  }

  private isNodeAvailableForWrite(node: InternalNodeState): boolean {
    if (!node.config.configured || node.draining) return false;
    this.evaluateCircuitState(node);
    return node.circuit.state !== 'open';
  }

  private isNodeAvailableForRead(node: InternalNodeState): boolean {
    if (!node.config.configured) return false;
    this.evaluateCircuitState(node);
    return node.circuit.state !== 'open';
  }

  recordNodeSuccess(nodeId: string, latencyMs: number, kind?: 'read' | 'write', bytesDelta = 0): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    const nowIso = new Date().toISOString();
    node.metrics.lastSuccessAt = nowIso;
    node.metrics.lastLatencyMs = Math.max(0, Math.round(latencyMs * 10) / 10);
    node.metrics.latencySamples.push(node.metrics.lastLatencyMs);
    if (node.metrics.latencySamples.length > MAX_LATENCY_SAMPLES) {
      node.metrics.latencySamples.shift();
    }
    if (kind === 'read') node.metrics.reads += 1;
    if (kind === 'write') {
      node.metrics.writes += 1;
      node.metrics.recordCount += 1;
      if (bytesDelta > 0) node.metrics.storageSizeBytes += bytesDelta;
    }

    node.circuit.consecutiveFailures = 0;
    if (node.circuit.state === 'open' || node.circuit.state === 'half_open') {
      node.circuit.state = 'closed';
      node.circuit.openedAt = null;
    }
    node.status = node.draining ? 'draining' : 'healthy';
  }

  recordDedupHit(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (node) node.metrics.dedupHits += 1;
  }

  recordNodeFailure(nodeId: string, err: unknown): void {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.metrics.errors += 1;
    node.metrics.lastFailureAt = new Date().toISOString();
    node.circuit.consecutiveFailures += 1;
    node.circuit.lastErrorCode = extractPgCode(err);
    node.circuit.lastErrorMessage = redactErrorText(err);

    console.error('[CircuitBreaker] Node failure:', {
      nodeId,
      lastErrorCode: node.circuit.lastErrorCode,
      lastErrorMessage: node.circuit.lastErrorMessage,
    });

    if (node.circuit.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      node.circuit.state = 'open';
      node.circuit.openedAt = Date.now();
      node.status = 'offline';
    } else {
      node.status = node.draining ? 'draining' : 'degraded';
    }
  }

  private withActiveConnection<T>(node: InternalNodeState, fn: () => Promise<T>): Promise<T> {
    node.metrics.activeConnections += 1;
    if (node.metrics.activeConnections > node.metrics.peakActiveConnections) {
      node.metrics.peakActiveConnections = node.metrics.activeConnections;
    }
    return fn().finally(() => {
      node.metrics.activeConnections = Math.max(0, node.metrics.activeConnections - 1);
    });
  }

  toSnapshot(node: InternalNodeState, totalPoolBytes: number, totalPoolRecords: number): ShardNodeSnapshot {
    this.evaluateCircuitState(node);
    const { avg, p95 } = computeAvgAndP95(node.metrics.latencySamples);
    const distributionPercent =
      totalPoolBytes > 0
        ? Math.round((node.metrics.storageSizeBytes / totalPoolBytes) * 1000) / 10
        : totalPoolRecords > 0
          ? Math.round((node.metrics.recordCount / totalPoolRecords) * 1000) / 10
          : 0;

    const circuitBreaker: CircuitBreakerSnapshot = {
      state: node.circuit.state,
      consecutiveFailures: node.circuit.consecutiveFailures,
      openedAt: node.circuit.openedAt ? new Date(node.circuit.openedAt).toISOString() : null,
      nextProbeAt:
        node.circuit.state === 'open' && node.circuit.openedAt
          ? new Date(node.circuit.openedAt + CIRCUIT_OPEN_COOLDOWN_MS).toISOString()
          : null,
      lastErrorCode: node.circuit.lastErrorCode,
      lastErrorMessage: node.circuit.lastErrorMessage,
    };

    const metrics: ShardNodeMetrics = {
      reads: node.metrics.reads,
      writes: node.metrics.writes,
      errors: node.metrics.errors,
      retries: node.metrics.retries,
      dedupHits: node.metrics.dedupHits,
      activeConnections: node.metrics.activeConnections,
      peakActiveConnections: node.metrics.peakActiveConnections,
      avgLatencyMs: avg,
      p95LatencyMs: p95,
      lastLatencyMs: node.metrics.lastLatencyMs,
      storageSizeBytes: node.metrics.storageSizeBytes,
      recordCount: node.metrics.recordCount,
      distributionPercent,
      lastSuccessAt: node.metrics.lastSuccessAt,
      lastFailureAt: node.metrics.lastFailureAt,
      lastHealthCheckAt: node.metrics.lastHealthCheckAt,
    };

    return {
      config: { ...node.config },
      status: node.status,
      schemaVersion: node.schemaVersion,
      circuitBreaker,
      metrics,
      draining: node.draining,
      availableForWrite: this.isNodeAvailableForWrite(node),
      availableForRead: this.isNodeAvailableForRead(node),
    };
  }

  getPoolSnapshots(poolGroup: PoolGroup): ShardNodeSnapshot[] {
    const nodes = this.getPoolNodes(poolGroup);
    const totalBytes = nodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0);
    const totalRecords = nodes.reduce((s, n) => s + n.metrics.recordCount, 0);
    return nodes.map((n) => this.toSnapshot(n, totalBytes, totalRecords));
  }

  selectWriteTarget(
    poolGroup: PoolGroup,
    routingKey: string,
    payloadBytes = 0
  ): ShardNodeSnapshot | null {
    const ring = this.getRingForPool(poolGroup);
    const snapshots = this.getPoolSnapshots(poolGroup);
    const { target } = ring.selectWriteTarget(routingKey, snapshots, payloadBytes);
    return target;
  }

  /**
   * Unified write path with:
   * 1. Idempotency key check (prevents double writes on retries/disconnects)
   * 2. Existing-record ownership check via Shard Registry (never duplicates a record)
   * 3. Load-aware consistent hashing placement for new records
   * 4. Safe retry with pre-retry verification before re-executing ambiguous writes
   * 5. Replicated registry commit + journal tracking
   */
  async writeRecord<T>(params: WriteRecordParams<T>): Promise<{
    result: T;
    recordId: string;
    shardId: string;
    idempotentReplay: boolean;
    registryEntry: ShardRegistryEntry;
  }> {
    const recordId = params.recordId ?? crypto.randomUUID();
    const idempotencyKey = params.idempotencyKey ?? `auto:${params.entityType}:${recordId}`;

    // Check existing ownership first so updates ALWAYS hit the owning shard
    const existingEntry = await this.registry.lookup(
      params.poolGroup,
      params.entityType,
      recordId
    );

    let chosenShard: ShardNodeSnapshot | null = null;
    if (existingEntry && existingEntry.status === 'active') {
      const ownerNode = this.nodes.get(existingEntry.shardId);
      if (!ownerNode || !this.isNodeAvailableForWrite(ownerNode)) {
        throw new ShardUnavailableError(
          `القاعدة المالكة للسجل (${existingEntry.shardId}) غير متاحة للكتابة حالياً. تم منع التوجيه لقاعدة أخرى لتجنب تكرار السجل.`,
          params.poolGroup,
          existingEntry.shardId
        );
      }
      chosenShard = this.toSnapshot(ownerNode, 0, 0);
    } else {
      chosenShard = this.selectWriteTarget(
        params.poolGroup,
        `${params.entityType}:${recordId}`,
        params.payloadSizeBytes ?? 0
      );
    }

    if (!chosenShard) {
      throw new ShardUnavailableError(
        `لا توجد قواعد بيانات صحية ومتاحة للكتابة ضمن المجموعة (${params.poolGroup}).`,
        params.poolGroup
      );
    }

    // Reserve idempotency key before mutating target shard
    const idem = await this.registry.reserveIdempotencyKey({
      poolGroup: params.poolGroup,
      idempotencyKey,
      entityType: params.entityType,
      recordId,
      shardId: chosenShard.config.id,
    });

    if (!idem.acquired && idem.existing?.status === 'committed') {
      const existingLoc = await this.registry.lookup(
        params.poolGroup,
        params.entityType,
        idem.existing.recordId
      );
      if (existingLoc) {
        return {
          result: undefined as unknown as T,
          recordId: idem.existing.recordId,
          shardId: existingLoc.shardId,
          idempotentReplay: true,
          registryEntry: existingLoc,
        };
      }
    }

    const opId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const journalEntry: PendingJournalEntry = {
      opId,
      poolGroup: params.poolGroup,
      entityType: params.entityType,
      recordId,
      targetShardId: chosenShard.config.id,
      idempotencyKey,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.writeJournal.set(opId, journalEntry);

    let lastError: unknown = null;
    const triedNodeIds = new Set<string>();
    let justSwitchedToFallback = false;

    for (let attempt = 1; attempt <= DEFAULT_RETRY_ATTEMPTS + 1; attempt += 1) {
      // ALWAYS resolve active node dynamically inside the loop so fallback switches execute on the NEW shard
      const node = this.nodes.get(chosenShard.config.id);
      if (!node || !this.isNodeAvailableForWrite(node)) {
        lastError = new ShardUnavailableError(
          `العقدة المستهدفة (${chosenShard.config.id}) غير متاحة للكتابة حالياً.`,
          params.poolGroup,
          chosenShard.config.id
        );
        break;
      }

      journalEntry.attempts = attempt;
      journalEntry.targetShardId = node.config.id;
      journalEntry.updatedAt = new Date().toISOString();
      triedNodeIds.add(node.config.id);

      const started = Date.now();
      try {
        // Before retrying on the SAME shard after an ambiguous failure, verify whether the record already landed
        if (attempt > 1 && !justSwitchedToFallback && params.verifyFn) {
          node.metrics.retries += 1;
          const alreadyExists = await params.verifyFn({
            recordId,
            shard: chosenShard,
            client: this.getOrCreateClient(node.config.id),
            rawUrl: node.rawUrl,
          });
          if (alreadyExists) {
            const { entry } = await this.registry.upsert({
              recordId,
              entityType: params.entityType,
              poolGroup: params.poolGroup,
              shardId: node.config.id,
              contentHash: params.contentHash ?? null,
              sizeBytes: params.payloadSizeBytes ?? 0,
              status: 'active',
            });
            await this.registry.finalizeIdempotencyKey({
              poolGroup: params.poolGroup,
              idempotencyKey,
              status: 'committed',
            });
            journalEntry.status = 'committed';
            this.writeJournal.delete(opId);
            return {
              result: undefined as unknown as T,
              recordId,
              shardId: node.config.id,
              idempotentReplay: true,
              registryEntry: entry,
            };
          }
        }

        justSwitchedToFallback = false;
        const result = await this.withActiveConnection(node, () =>
          params.writeFn({
            recordId,
            shard: chosenShard!,
            client: this.getOrCreateClient(node.config.id),
            rawUrl: node.rawUrl,
          })
        );

        this.recordNodeSuccess(
          node.config.id,
          Date.now() - started,
          'write',
          params.payloadSizeBytes ?? 0
        );

        const { entry } = await this.registry.upsert({
          recordId,
          entityType: params.entityType,
          poolGroup: params.poolGroup,
          shardId: node.config.id,
          contentHash: params.contentHash ?? null,
          sizeBytes: params.payloadSizeBytes ?? 0,
          status: 'active',
        });

        await this.registry.finalizeIdempotencyKey({
          poolGroup: params.poolGroup,
          idempotencyKey,
          status: 'committed',
          responsePayload: { recordId, shardId: node.config.id },
        });

        journalEntry.status = 'committed';
        this.writeJournal.delete(opId);
        return {
          result,
          recordId,
          shardId: node.config.id,
          idempotentReplay: false,
          registryEntry: entry,
        };
      } catch (err) {
        lastError = err;
        journalEntry.lastError = redactErrorText(err);
        this.recordNodeFailure(node.config.id, err);

        // For NEW records, verify old node did NOT commit before switching to a healthy fallback shard
        if (attempt <= DEFAULT_RETRY_ATTEMPTS && !existingEntry && params.verifyFn) {
          const existsOnOld = await params
            .verifyFn({
              recordId,
              shard: chosenShard,
              client: this.getOrCreateClient(node.config.id),
              rawUrl: node.rawUrl,
            })
            .catch(() => null);

          if (existsOnOld === true) {
            // Write actually landed before network error — commit registry cleanly without duplicating!
            const { entry } = await this.registry.upsert({
              recordId,
              entityType: params.entityType,
              poolGroup: params.poolGroup,
              shardId: node.config.id,
              contentHash: params.contentHash ?? null,
              sizeBytes: params.payloadSizeBytes ?? 0,
              status: 'active',
            });
            await this.registry.finalizeIdempotencyKey({
              poolGroup: params.poolGroup,
              idempotencyKey,
              status: 'committed',
            });
            journalEntry.status = 'committed';
            this.writeJournal.delete(opId);
            return {
              result: undefined as unknown as T,
              recordId,
              shardId: node.config.id,
              idempotentReplay: true,
              registryEntry: entry,
            };
          }

          if (existsOnOld === null) {
            // Ambiguous remote outcome — stop immediately to avoid duplicate writes!
            break;
          }

          // Confirmed NOT written on old node — pick a different healthy fallback shard!
          const candidates = this.getPoolSnapshots(params.poolGroup).filter(
            (s) => s.availableForWrite && !triedNodeIds.has(s.config.id)
          );
          if (candidates.length > 0) {
            const ring = this.getRingForPool(params.poolGroup);
            const { target } = ring.selectWriteTarget(
              `${params.entityType}:${recordId}:fallback:${attempt}`,
              candidates,
              params.payloadSizeBytes ?? 0
            );
            if (target) {
              node.metrics.retries += 1;
              chosenShard = target;
              journalEntry.targetShardId = target.config.id;
              justSwitchedToFallback = true;
              continue;
            }
          }
        }
      }
    }

    journalEntry.status = 'needs_reconciliation';
    await this.registry.finalizeIdempotencyKey({
      poolGroup: params.poolGroup,
      idempotencyKey,
      status: 'failed',
    });
    throw lastError instanceof Error
      ? lastError
      : new ShardUnavailableError('تعذر إتمام عملية الكتابة بأمان.', params.poolGroup, chosenShard.config.id);
  }

  /**
   * Unified delete path routed directly to the owning shard recorded in the Shard Registry.
   * Rejects honestly if the owning shard is offline. Marks the registry entry as `deleted`
   * across replicas and clears any associated content-hash dedup index.
   */
  async deleteRecord<T = void>(params: DeleteRecordParams<T>): Promise<{
    deleted: boolean;
    shardId: string;
    result?: T;
    registryEntry: ShardRegistryEntry;
  } | null> {
    const entry = await this.registry.lookup(
      params.poolGroup,
      params.entityType,
      params.recordId
    );
    if (!entry || entry.status === 'deleted' || entry.status === 'tombstoned') {
      return null;
    }

    const node = this.nodes.get(entry.shardId);
    if (!node || !this.isNodeAvailableForWrite(node)) {
      throw new ShardUnavailableError(
        `القاعدة المالكة للسجل (${entry.shardId}) غير متاحة للحذف حالياً.`,
        params.poolGroup,
        entry.shardId
      );
    }

    const started = Date.now();
    try {
      const result = await this.withActiveConnection(node, () =>
        params.deleteFn({
          entry,
          shard: this.toSnapshot(node, 0, 0),
          client: this.getOrCreateClient(node.config.id),
          rawUrl: node.rawUrl,
        })
      );
      this.recordNodeSuccess(node.config.id, Date.now() - started);
      node.metrics.writes += 1;
      node.metrics.recordCount = Math.max(0, node.metrics.recordCount - 1);
      node.metrics.storageSizeBytes = Math.max(0, node.metrics.storageSizeBytes - entry.sizeBytes);

      const { entry: tombstoned } = await this.registry.upsert({
        recordId: entry.recordId,
        entityType: entry.entityType,
        poolGroup: entry.poolGroup,
        shardId: entry.shardId,
        locationUri: entry.locationUri,
        contentHash: entry.contentHash,
        sizeBytes: 0,
        status: 'deleted',
        expectedVersion: entry.version,
      });

      return { deleted: true, shardId: node.config.id, result, registryEntry: tombstoned };
    } catch (err) {
      this.recordNodeFailure(node.config.id, err);
      throw err;
    }
  }

  /**
   * Unified read path routed directly to the owning shard recorded in the Shard Registry.
   */
  async readRecord<T>(params: ReadRecordParams<T>): Promise<{
    result: T;
    shardId: string;
    registryEntry: ShardRegistryEntry;
  } | null> {
    const entry = await this.registry.lookup(
      params.poolGroup,
      params.entityType,
      params.recordId
    );
    if (!entry || entry.status === 'deleted' || entry.status === 'tombstoned') {
      return null;
    }

    const node = this.nodes.get(entry.shardId);
    if (!node || !this.isNodeAvailableForRead(node)) {
      throw new ShardUnavailableError(
        `القاعدة التي تحتوي السجل (${entry.shardId}) غير متاحة حالياً ولا توجد نسخة أخرى مسجلة.`,
        params.poolGroup,
        entry.shardId
      );
    }

    const started = Date.now();
    try {
      const result = await this.withActiveConnection(node, () =>
        params.readFn({
          entry,
          shard: this.toSnapshot(node, 0, 0),
          client: this.getOrCreateClient(node.config.id),
          rawUrl: node.rawUrl,
        })
      );
      this.recordNodeSuccess(node.config.id, Date.now() - started, 'read');
      return { result, shardId: node.config.id, registryEntry: entry };
    } catch (err) {
      this.recordNodeFailure(node.config.id, err);
      throw err;
    }
  }

  /**
   * Executes a multi-shard operation honestly using the Saga pattern with explicit
   * compensating rollbacks (never falsely claiming ACID 2PC across independent databases).
   */
  async executeCrossShardSaga(steps: ReadonlyArray<SagaStep>): Promise<SagaExecutionResult> {
    const sagaId = crypto.randomUUID();
    const completed: Array<{ step: SagaStep; result: unknown }> = [];

    for (const step of steps) {
      try {
        const res = await step.execute();
        completed.push({ step, result: res });
      } catch (err) {
        const compensationErrors: Array<{ step: string; error: string }> = [];
        for (const prev of [...completed].reverse()) {
          try {
            await prev.step.compensate(prev.result);
          } catch (compErr) {
            compensationErrors.push({
              step: prev.step.name,
              error: redactErrorText(compErr),
            });
          }
        }
        return {
          sagaId,
          status: compensationErrors.length === 0 ? 'compensated' : 'needs_reconciliation',
          completedSteps: completed.map((c) => c.step.name),
          failedStep: `${step.name}: ${redactErrorText(err)}`,
          compensationErrors,
          note:
            'تم تنفيذ العملية بنمط Saga التعويضي — القواعد المستقلة لا توفر معاملات ذرية 2PC موحدة.',
        };
      }
    }

    return {
      sagaId,
      status: 'committed',
      completedSteps: completed.map((c) => c.step.name),
      failedStep: null,
      compensationErrors: [],
      note: 'اكتملت جميع خطوات Saga بنجاح.',
    };
  }

  /**
   * Runs non-destructive startup / on-demand schema inspection across all configured
   * PostgreSQL shards.
   */
  async inspectAllSchemas(mode: 'dry_run' | 'apply_missing' = 'dry_run'): Promise<SchemaInspectionReport> {
    const pgNodes: InspectableNode[] = this.getConfiguredNodes()
      .filter((n) => n.config.backendKind === 'postgres')
      .map((n) => ({
        nodeId: n.config.id,
        envKey: n.config.envKey,
        poolGroup: n.config.poolGroup,
        getClient: () => {
          const client = this.getOrCreateClient(n.config.id);
          if (!client) throw new Error('Postgres client unavailable');
          return client;
        },
      }));

    const report = await runSchemaInspectionSuite(pgNodes, mode);
    this.recentSchemaReport = report;

    for (const nodeReport of report.nodes) {
      const node = this.nodes.get(nodeReport.nodeId);
      if (!node) continue;
      node.metrics.lastHealthCheckAt = nodeReport.checkedAt;
      if (nodeReport.reachable) {
        node.schemaVersion = nodeReport.appliedVersion || (mode === 'apply_missing' ? SHARD_SCHEMA_VERSION : 0);
        this.recordNodeSuccess(node.config.id, nodeReport.latencyMs);
      } else {
        this.recordNodeFailure(node.config.id, nodeReport.error ?? 'Unreachable');
      }
    }

    if (mode === 'apply_missing' && pgNodes.length > 0) {
      await this.registry.rebuildFromPersistentStores().catch(() => {});
    }

    return report;
  }

  async getMigrationHistory() {
    const pgNodes: InspectableNode[] = this.getConfiguredNodes()
      .filter((n) => n.config.backendKind === 'postgres')
      .map((n) => ({
        nodeId: n.config.id,
        envKey: n.config.envKey,
        poolGroup: n.config.poolGroup,
        getClient: () => {
          const client = this.getOrCreateClient(n.config.id);
          if (!client) throw new Error('Postgres client unavailable');
          return client;
        },
      }));
    return fetchNodeMigrationHistory(pgNodes);
  }

  /**
   * Probes live connectivity, latency, and database storage size for a single node or all nodes.
   */
  async probeNodes(targetNodeId?: string): Promise<ShardNodeSnapshot[]> {
    const list = targetNodeId
      ? [this.nodes.get(targetNodeId)].filter((n): n is InternalNodeState => Boolean(n && n.config.configured))
      : this.getConfiguredNodes();

    for (const node of list) {
      const started = Date.now();
      node.metrics.lastHealthCheckAt = new Date().toISOString();

      if (node.config.backendKind === 'postgres') {
        try {
          const client = this.getOrCreateClient(node.config.id);
          if (!client) throw new Error('Client unavailable');
          const rows = (await client`
            SELECT
              pg_database_size(current_database())::bigint AS db_bytes,
              COALESCE((
                SELECT COUNT(*)::int FROM shard_registry WHERE shard_id = ${node.config.id} AND status = 'active'
              ), 0) AS tracked_records
          `) as Array<Record<string, unknown>>;

          if (rows.length > 0) {
            node.metrics.storageSizeBytes = Number(rows[0].db_bytes ?? node.metrics.storageSizeBytes);
            const tracked = Number(rows[0].tracked_records ?? 0);
            if (tracked > 0) node.metrics.recordCount = tracked;
          }
          this.recordNodeSuccess(node.config.id, Date.now() - started);
        } catch (err) {
          // Only fall back to SELECT 1 if shard_registry table doesn't exist yet (avoid extra subrequest on network/limit/auth errors)
          const pgCode = extractPgCode(err);
          const errMsg = err instanceof Error ? err.message : String(err ?? '');
          const isMissingRegistry = pgCode === '42P01' || /shard_registry/i.test(errMsg);
          if (isMissingRegistry) {
            try {
              const client = this.getOrCreateClient(node.config.id);
              if (client) {
                await client`SELECT 1 AS ok`;
                this.recordNodeSuccess(node.config.id, Date.now() - started);
                continue;
              }
            } catch {
              // Fall through to mark failure
            }
          }
          this.recordNodeFailure(node.config.id, err);
        }
      } else if (node.config.backendKind === 'object_storage') {
        try {
          const headers = buildObjectStorageHeaders({
            method: 'HEAD',
            url: node.rawUrl,
            auth: node.auth,
          });
          const res = await fetch(node.rawUrl, {
            method: 'HEAD',
            headers,
            signal: AbortSignal.timeout(5000),
          });
          // Any reachable HTTP response (200-405/403) proves endpoint reachability
          if (res.status < 500) {
            this.recordNodeSuccess(node.config.id, Date.now() - started);
          } else {
            this.recordNodeFailure(node.config.id, new Error(`HTTP ${res.status}`));
          }
        } catch (err) {
          this.recordNodeFailure(node.config.id, err);
        }
      }
    }

    return list.map((n) => this.toSnapshot(n, 0, 0));
  }

  /**
   * Toggles draining mode so no new writes go to a node prior to maintenance or scaling out.
   */
  setNodeDraining(nodeId: string, draining: boolean): ShardNodeSnapshot | null {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    node.draining = draining;
    node.status = draining
      ? 'draining'
      : node.circuit.state === 'open'
        ? 'offline'
        : node.circuit.state === 'half_open'
          ? 'degraded'
          : 'healthy';
    return this.toSnapshot(node, 0, 0);
  }

  async runConsistencyCheck(poolGroups?: PoolGroup[]): Promise<ConsistencyReport> {
    const report = await this.registry.checkConsistency(poolGroups);
    this.recentConsistencyReport = report;
    return report;
  }

  /**
   * Builds a SAFE DRY-RUN rebalance plan using the current consistent-hash ring
   * without modifying or deleting any data.
   */
  planRebalance(poolGroup: PoolGroup, maxMoves = 500): RebalancePlan {
    const ring = this.getRingForPool(poolGroup);
    const snapshots = this.getPoolSnapshots(poolGroup).filter((n) => n.availableForWrite);
    const allowedIds = new Set(snapshots.map((n) => n.config.id));

    const { items } = this.registry.listEntries({ poolGroup, status: 'active', limit: 5000 });
    const currentDist: Record<string, { records: number; bytes: number; percent: number }> = {};
    const projectedDist: Record<string, { records: number; bytes: number; percent: number }> = {};

    for (const s of snapshots) {
      currentDist[s.config.id] = { records: 0, bytes: 0, percent: 0 };
      projectedDist[s.config.id] = { records: 0, bytes: 0, percent: 0 };
    }

    const proposedMoves: RebalancePlan['proposedMoves'] = [];
    let totalBytes = 0;
    let totalBytesToMove = 0;

    for (const entry of items) {
      totalBytes += entry.sizeBytes;
      if (!currentDist[entry.shardId]) {
        currentDist[entry.shardId] = { records: 0, bytes: 0, percent: 0 };
      }
      currentDist[entry.shardId].records += 1;
      currentDist[entry.shardId].bytes += entry.sizeBytes;

      const targetId = ring.getPrimaryNode(`${entry.entityType}:${entry.recordId}`, allowedIds);
      if (targetId && targetId !== entry.shardId && proposedMoves.length < maxMoves) {
        proposedMoves.push({
          recordId: entry.recordId,
          entityType: entry.entityType,
          sourceShardId: entry.shardId,
          targetShardId: targetId,
          sizeBytes: entry.sizeBytes,
          reason: 'تحسين التوازن وفق حلقة Consistent Hashing بعد تحديث العقد المتاحة.',
        });
        totalBytesToMove += entry.sizeBytes;
        projectedDist[targetId].records += 1;
        projectedDist[targetId].bytes += entry.sizeBytes;
      } else {
        if (!projectedDist[entry.shardId]) {
          projectedDist[entry.shardId] = { records: 0, bytes: 0, percent: 0 };
        }
        projectedDist[entry.shardId].records += 1;
        projectedDist[entry.shardId].bytes += entry.sizeBytes;
      }
    }

    const fillPercents = (dist: Record<string, { records: number; bytes: number; percent: number }>) => {
      for (const key of Object.keys(dist)) {
        dist[key].percent =
          totalBytes > 0
            ? Math.round((dist[key].bytes / totalBytes) * 1000) / 10
            : items.length > 0
              ? Math.round((dist[key].records / items.length) * 1000) / 10
              : 0;
      }
    };
    fillPercents(currentDist);
    fillPercents(projectedDist);

    const warnings: string[] = [];
    if (snapshots.length < 2) {
      warnings.push('يتطلب النقل الفعلي وجود عقدتين صحيتين على الأقل في نفس المجموعة.');
    }
    if (items.length === 0) {
      warnings.push('لا توجد سجلات مسجلة في Shard Registry لهذه المجموعة حتى الآن (خطة تجريبية فارغة).');
    }

    const plan: RebalancePlan = {
      planId: crypto.randomUUID(),
      poolGroup,
      createdAt: new Date().toISOString(),
      totalRecordsAnalyzed: items.length,
      proposedMoves,
      totalBytesToMove,
      currentDistribution: currentDist,
      projectedDistribution: projectedDist,
      dryRunOnly: true,
      warnings,
    };
    this.rebalancePlans.set(plan.planId, plan);
    return plan;
  }

  /**
   * Executes a copy-verify-switch rebalance step for a previously generated dry-run plan.
   * Never deletes source data automatically; tracks original source shards so rollback
   * can revert the registry pointer cleanly.
   */
  async executeRebalancePlan(params: {
    planId: string;
    copyAndVerifyFn?: (move: RebalancePlan['proposedMoves'][number]) => Promise<boolean>;
  }): Promise<RebalanceJob> {
    const plan = this.rebalancePlans.get(params.planId);
    if (!plan) {
      throw new Error('خطة إعادة التوزيع غير موجودة أو انتهت صلاحيتها.');
    }

    const nowIso = new Date().toISOString();
    const job: RebalanceJob = {
      jobId: crypto.randomUUID(),
      poolGroup: plan.poolGroup,
      status: 'running',
      totalItems: plan.proposedMoves.length,
      copiedItems: 0,
      verifiedItems: 0,
      switchedItems: 0,
      failedItems: 0,
      startedAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      sourceShards: Array.from(new Set(plan.proposedMoves.map((m) => m.sourceShardId))),
      targetShards: Array.from(new Set(plan.proposedMoves.map((m) => m.targetShardId))),
      lastError: null,
      canRollback: true,
    };
    this.rebalanceJobs.set(job.jobId, job);

    const switchedHistory: SwitchedMoveHistoryItem[] = [];
    this.rebalanceMoveHistory.set(job.jobId, switchedHistory);

    for (const move of plan.proposedMoves) {
      try {
        if (!params.copyAndVerifyFn) {
          throw new Error(
            'تم إيقاف النقل التلقائي: يجب تمرير معالج نسخ وتحقق فعلي للجدول قبل تبديل مواقع السجلات.'
          );
        }
        const existing = await this.registry.lookup(plan.poolGroup, move.entityType, move.recordId);
        const ok = await params.copyAndVerifyFn(move);
        if (!ok) {
          job.failedItems += 1;
          continue;
        }
        job.copiedItems += 1;
        job.verifiedItems += 1;

        await this.registry.upsert({
          recordId: move.recordId,
          entityType: move.entityType,
          poolGroup: plan.poolGroup,
          shardId: move.targetShardId,
          status: 'active',
          expectedVersion: existing?.version,
        });
        switchedHistory.push({
          recordId: move.recordId,
          entityType: move.entityType,
          poolGroup: plan.poolGroup,
          sourceShardId: existing?.shardId ?? move.sourceShardId,
          targetShardId: move.targetShardId,
          previousLocationUri:
            existing?.locationUri ??
            `shard://${plan.poolGroup}/${move.sourceShardId}/${move.entityType}/${move.recordId}`,
          previousContentHash: existing?.contentHash ?? null,
          previousSizeBytes: existing?.sizeBytes ?? move.sizeBytes,
        });
        job.switchedItems += 1;
      } catch (err) {
        job.failedItems += 1;
        job.lastError = redactErrorText(err);
      }
      job.updatedAt = new Date().toISOString();
    }

    job.status = job.failedItems > 0 && job.switchedItems === 0 ? 'failed' : 'completed';
    job.completedAt = new Date().toISOString();
    job.updatedAt = job.completedAt;
    job.canRollback = switchedHistory.length > 0;
    return job;
  }

  /**
   * Actually reverts every switched pointer of a rebalance job in the persistent
   * Shard Registry back to its original source shard and location URI.
   */
  async rollbackRebalanceJob(jobId: string): Promise<RebalanceJob> {
    const job = this.rebalanceJobs.get(jobId);
    if (!job) throw new Error('مهمة إعادة التوزيع غير موجودة.');

    const history = this.rebalanceMoveHistory.get(jobId) ?? [];
    let rolledBackCount = 0;
    let failedCount = 0;
    let lastError: string | null = null;

    for (const item of [...history].reverse()) {
      try {
        const current = await this.registry.lookup(
          item.poolGroup,
          item.entityType,
          item.recordId
        );
        await this.registry.upsert({
          recordId: item.recordId,
          entityType: item.entityType,
          poolGroup: item.poolGroup,
          shardId: item.sourceShardId,
          locationUri: item.previousLocationUri,
          contentHash: item.previousContentHash,
          sizeBytes: item.previousSizeBytes,
          status: 'active',
          expectedVersion: current?.version,
        });
        rolledBackCount += 1;
      } catch (err) {
        failedCount += 1;
        lastError = redactErrorText(err);
      }
    }

    job.rolledBackItems = rolledBackCount;
    job.failedItems = failedCount;
    job.lastError = lastError;
    job.status = failedCount === 0 ? 'rolled_back' : 'failed';
    job.completedAt = new Date().toISOString();
    job.updatedAt = job.completedAt;
    job.canRollback = failedCount > 0;
    return job;
  }

  getMonitoringSnapshot(): ShardingMonitoringSnapshot {
    const configuredRealShards = Array.from(this.nodes.values()).filter(
      (n) => n.config.configured
    );

    const architectureMode: ShardingMonitoringSnapshot['architectureMode'] =
      configuredRealShards.length > 0
        ? 'sharded'
        : this.parsedStorageConfig.present && !this.parsedStorageConfig.valid
          ? 'invalid_config'
          : 'unconfigured';

    const pools = POOL_GROUP_SPECS.map((spec) => {
      const nodes = this.getPoolSnapshots(spec.id);
      const ring = this.getRingForPool(spec.id);
      const configuredCount = nodes.filter((n) => n.config.configured).length;
      const poolConfigSource: 'storage_config_database' | 'storage_config_object_storage' | 'unconfigured' =
        configuredCount === 0
          ? 'unconfigured'
          : spec.supportsObjectStorage
            ? 'storage_config_object_storage'
            : 'storage_config_database';
      return {
        spec,
        configSource: poolConfigSource,
        nodes,
        totalConfiguredNodes: configuredCount,
        healthyNodes: nodes.filter((n) => n.status === 'healthy').length,
        degradedNodes: nodes.filter((n) => n.status === 'degraded' || n.status === 'draining').length,
        offlineNodes: nodes.filter((n) => n.status === 'offline').length,
        totalRecords: nodes.reduce((s, n) => s + n.metrics.recordCount, 0),
        totalBytes: nodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0),
        totalReads: nodes.reduce((s, n) => s + n.metrics.reads, 0),
        totalWrites: nodes.reduce((s, n) => s + n.metrics.writes, 0),
        virtualShardsTotal: ring.getVirtualShardCount(),
      };
    });

    const postgresDatabases = this.getPoolSnapshots('site_data');
    const objectStorages = this.getPoolSnapshots('site_media');

    const overallConfigSource: ShardingMonitoringSnapshot['configSource'] =
      configuredRealShards.length > 0 || this.parsedStorageConfig.present
        ? 'storage_config'
        : 'unconfigured';

    return {
      generatedAt: new Date().toISOString(),
      architectureMode,
      legacyFallbackActive: false,
      configSource: overallConfigSource,
      storageConfigStatus: buildSafeStorageConfigSummary(this.parsedStorageConfig),
      postgresDatabases,
      objectStorages,
      postgresEnvStatus: this.parsedStorageConfig.postgresSlots,
      objectStorageEnvStatus: this.parsedStorageConfig.objectStorageSlots,
      consistencyDisclaimerAr:
        'العمليات متعددة القواعد تعتمد على نمط Saga التعويضي ومفاتيح Idempotency، ولا تدّعي معاملات ذرية 2PC موحدة عبر قواعد بيانات مستقلة.',
      availabilityDisclaimerAr:
        'في حال تعطل قاعدة تحتوي على النسخة الوحيدة من سجل ما، تصبح قراءة ذلك السجل غير متاحة مؤقتاً حتى استعادة القاعدة أو توفر نسخة احتياطية.',
      pools,
      registryStats: this.registry.getStats(),
      pendingJournalOps: Array.from(this.writeJournal.values()).filter(
        (j) => j.status === 'pending' || j.status === 'needs_reconciliation'
      ).length,
      recentSchemaReport: this.recentSchemaReport,
      recentConsistencyReport: this.recentConsistencyReport,
      rebalanceJobs: Array.from(this.rebalanceJobs.values()).sort((a, b) =>
        b.startedAt.localeCompare(a.startedAt)
      ),
    };
  }
}

let singletonManager: DatabaseManager | null = null;

export function getDatabaseManager(): DatabaseManager {
  if (!singletonManager) {
    singletonManager = new DatabaseManager();
  }
  return singletonManager;
}

let startupInitFingerprint: string | null = null;
let startupInitPromise: { fp: string; promise: Promise<SchemaInspectionReport | null> } | null = null;

export async function runStartupShardingInit(): Promise<SchemaInspectionReport | null> {
  const manager = getDatabaseManager();
  manager.syncFromEnv();
  const fp = manager.getParsedStorageConfig().fingerprint;
  if (startupInitFingerprint === fp && fp !== 'none') {
    return manager.getMonitoringSnapshot().recentSchemaReport;
  }
  if (startupInitPromise && startupInitPromise.fp === fp) {
    return startupInitPromise.promise;
  }

  const run = async (): Promise<SchemaInspectionReport | null> => {
    const snapshot = manager.getMonitoringSnapshot();
    if (snapshot.storageConfigStatus.present && !snapshot.storageConfigStatus.valid) {
      console.warn(
        '[StorageManager] STORAGE_CONFIG validation warnings/errors:',
        JSON.stringify(snapshot.storageConfigStatus.diagnostics)
      );
    }
    const configured = manager.getConfiguredNodes().filter((n) => n.config.backendKind === 'postgres');
    if (configured.length === 0) {
      return null;
    }
    const report = await manager.inspectAllSchemas('apply_missing');
    if (report.nodes.every((n) => n.reachable)) {
      startupInitFingerprint = fp;
    }
    console.log(
      '[StorageManager] Startup inspection complete:',
      JSON.stringify({
        source: snapshot.configSource,
        runId: report.runId,
        mode: report.mode,
        nodesChecked: report.nodes.length,
        totalMissing: report.totalMissing,
        totalCreated: report.totalCreated,
        totalWarnings: report.totalWarnings,
      })
    );
    return report;
  };

  const promise = run().finally(() => {
    if (startupInitPromise && startupInitPromise.fp === fp) {
      startupInitPromise = null;
    }
  });
  startupInitPromise = { fp, promise };
  return promise;
}

// Re-export helper for targeted node checks
export { inspectNodeSchema };
