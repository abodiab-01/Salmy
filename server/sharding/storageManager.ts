import type { NeonQueryFunction } from '@neondatabase/serverless';
import {
  DatabaseManager,
  getDatabaseManager,
  type DeleteRecordParams,
  type ReadRecordParams,
  type WriteRecordParams,
} from './databaseManager.ts';
import {
  deleteDeduplicatedMedia,
  readDeduplicatedMedia,
  storeDeduplicatedMedia,
  type DeleteMediaResult,
  type MediaPoolGroup,
  type ReadMediaResult,
  type StoredMediaResult,
} from './mediaStorage.ts';
import {
  buildSafeStorageConfigSummary,
  loadStorageConfig,
  parseStorageConfigJson,
} from './configurationManager.ts';
import type {
  PoolGroup,
  RebalancePlan,
  SagaExecutionResult,
  SagaStep,
  ShardingMonitoringSnapshot,
} from './types.ts';

/**
 * Central StorageManager facade — the SOLE entry point for all database connections,
 * horizontal sharding, deduplicated media storage, health monitoring, schema inspection,
 * and gradual rebalancing driven exclusively by the single `STORAGE_CONFIG` JSON env var:
 *
 * - `STORAGE_CONFIG.database`:       `DATABASE_URL1`, `DATABASE_URL2`, ..., `DATABASE_URL<N>`
 * - `STORAGE_CONFIG.object_storage`: `OBJECT_STORAGE1`, `OBJECT_STORAGE2`, ..., `OBJECT_STORAGE<N>`
 *   each containing strictly the 5 required fields.
 */
export class StorageManager {
  public readonly dbManager: DatabaseManager;
  private readonly usesExplicitEnv: boolean;

  constructor(env?: Record<string, string | undefined>) {
    this.usesExplicitEnv = env !== undefined;
    this.dbManager = new DatabaseManager(env);
  }

  static fromSingleton(): StorageManager {
    const wrapper = Object.create(StorageManager.prototype) as StorageManager;
    (wrapper as unknown as { dbManager: DatabaseManager }).dbManager = getDatabaseManager();
    (wrapper as unknown as { usesExplicitEnv: boolean }).usesExplicitEnv = false;
    return wrapper;
  }

  reloadFromEnv(env?: Record<string, string | undefined>) {
    return this.dbManager.syncFromEnv(env);
  }

  validateEnv(env?: Record<string, string | undefined>) {
    return buildSafeStorageConfigSummary(loadStorageConfig(env));
  }

  validateRawConfig(rawJson: string) {
    return buildSafeStorageConfigSummary(parseStorageConfigJson(rawJson));
  }

  isConfigured(): boolean {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.isConfigured();
  }

  isPoolConfigured(poolGroup: PoolGroup): boolean {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.isPoolConfigured(poolGroup);
  }

  getConfigError(poolGroup?: PoolGroup): string | null {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.getConfigErrorMessage(poolGroup);
  }

  getPrimaryNode(poolGroup: 'site_data' | 'panel_data') {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.getPrimaryPostgresNode(poolGroup);
  }

  getPostgresNodes(poolGroup: 'site_data' | 'panel_data') {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.getPostgresNodes(poolGroup);
  }

  executeOnNode<T>(
    poolGroup: 'site_data' | 'panel_data',
    nodeId: string,
    kind: 'read' | 'write',
    fn: (client: NeonQueryFunction<false, false>, nodeId: string) => Promise<T>
  ): Promise<T> {
    return this.dbManager.executeOnNode(poolGroup, nodeId, kind, fn);
  }

  resolveNodeForRecord(
    poolGroup: 'site_data' | 'panel_data',
    entityType: string,
    recordId: string,
    options?: { registerIfMissing?: boolean; sizeBytes?: number }
  ) {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.resolvePostgresNodeForRecord(poolGroup, entityType, recordId, options);
  }

  queryAll<T>(
    poolGroup: 'site_data' | 'panel_data',
    fn: (client: NeonQueryFunction<false, false>, nodeId: string) => Promise<T>,
    options?: { strict?: boolean; kind?: 'read' | 'write' }
  ) {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.queryAllNodes(poolGroup, fn, options);
  }

  executeSaga(steps: SagaStep[]): Promise<SagaExecutionResult> {
    return this.dbManager.executeCrossShardSaga(steps);
  }

  getOverview(): ShardingMonitoringSnapshot {
    if (!this.usesExplicitEnv) {
      this.dbManager.syncFromEnv();
    }
    return this.dbManager.getMonitoringSnapshot();
  }

  write<T>(params: WriteRecordParams<T>) {
    return this.dbManager.writeRecord(params);
  }

  read<T>(params: ReadRecordParams<T>) {
    return this.dbManager.readRecord(params);
  }

  delete<T = void>(params: DeleteRecordParams<T>) {
    return this.dbManager.deleteRecord(params);
  }

  storeMedia(params: {
    poolGroup: MediaPoolGroup;
    buffer: Buffer;
    fileName: string;
    mimeType: string;
    objectId?: string;
  }): Promise<StoredMediaResult> {
    return storeDeduplicatedMedia(this.dbManager, params);
  }

  readMedia(params: {
    poolGroup: MediaPoolGroup;
    objectId: string;
  }): Promise<ReadMediaResult | null> {
    return readDeduplicatedMedia(this.dbManager, params);
  }

  deleteMedia(params: {
    poolGroup: MediaPoolGroup;
    objectId: string;
    force?: boolean;
  }): Promise<DeleteMediaResult | null> {
    return deleteDeduplicatedMedia(this.dbManager, params);
  }

  probe(nodeId?: string) {
    return this.dbManager.probeNodes(nodeId);
  }

  inspectSchemas(mode: 'dry_run' | 'apply_missing' = 'dry_run') {
    return this.dbManager.inspectAllSchemas(mode);
  }

  checkConsistency(poolGroups?: PoolGroup[]) {
    return this.dbManager.runConsistencyCheck(poolGroups);
  }

  planRebalance(poolGroup: PoolGroup, maxMoves = 500) {
    return this.dbManager.planRebalance(poolGroup, maxMoves);
  }

  executeRebalancePlan(params: {
    planId: string;
    copyAndVerifyFn?: (move: RebalancePlan['proposedMoves'][number]) => Promise<boolean>;
  }) {
    return this.dbManager.executeRebalancePlan(params);
  }

  rollbackRebalanceJob(jobId: string) {
    return this.dbManager.rollbackRebalanceJob(jobId);
  }

  setDraining(nodeId: string, draining: boolean) {
    return this.dbManager.setNodeDraining(nodeId, draining);
  }

  getRegistry() {
    return this.dbManager.getRegistry();
  }
}

export function getStorageManager(): StorageManager {
  return StorageManager.fromSingleton();
}
