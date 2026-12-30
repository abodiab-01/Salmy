import type { NeonQueryFunction } from '@neondatabase/serverless';
import crypto from 'node:crypto';
import {
  SHARD_SCHEMA_VERSION,
  type ConsistencyIssue,
  type ConsistencyReport,
  type IdempotencyRecord,
  type PoolGroup,
  type RegistryRecordStatus,
  type ShardRegistryEntry,
} from './types.ts';

export interface RegistryBackendHandle {
  nodeId: string;
  poolGroup: PoolGroup;
  getClient: () => NeonQueryFunction<false, false>;
  isAvailableForRead: () => boolean;
  isAvailableForWrite: () => boolean;
  markFailure: (err: unknown) => void;
  markSuccess: (latencyMs: number) => void;
}

function registryCacheKey(poolGroup: PoolGroup, entityType: string, recordId: string): string {
  return `${poolGroup}:${entityType}:${recordId}`;
}

function idempotencyCacheKey(poolGroup: PoolGroup, key: string): string {
  return `${poolGroup}:${key}`;
}

function mapRegistryRow(row: Record<string, unknown>): ShardRegistryEntry {
  const replicasRaw = row.replica_shards;
  const replicaShards = Array.isArray(replicasRaw)
    ? replicasRaw.map((item) => String(item))
    : typeof replicasRaw === 'string'
      ? (() => {
          try {
            const parsed = JSON.parse(replicasRaw);
            return Array.isArray(parsed) ? parsed.map(String) : [];
          } catch {
            return [];
          }
        })()
      : [];

  return {
    recordId: String(row.record_id),
    entityType: String(row.entity_type),
    poolGroup: String(row.pool_group) as PoolGroup,
    shardId: String(row.shard_id),
    locationUri: String(row.location_uri ?? ''),
    schemaVersion: Number(row.schema_version ?? SHARD_SCHEMA_VERSION),
    contentHash: row.content_hash ? String(row.content_hash) : null,
    sizeBytes: Number(row.size_bytes ?? 0),
    status: String(row.status ?? 'active') as RegistryRecordStatus,
    version: Number(row.version ?? 1),
    replicaShards,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

function mapIdempotencyRow(row: Record<string, unknown>): IdempotencyRecord {
  return {
    idempotencyKey: String(row.idempotency_key),
    poolGroup: String(row.pool_group) as PoolGroup,
    entityType: String(row.entity_type),
    recordId: String(row.record_id),
    shardId: String(row.shard_id),
    status: String(row.status ?? 'pending') as IdempotencyRecord['status'],
    responseDigest: row.response_digest ? String(row.response_digest) : null,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
    expiresAt: row.expires_at ? new Date(String(row.expires_at)).toISOString() : new Date().toISOString(),
  };
}

/**
 * Persistent, multi-node replicated Shard Registry.
 * - Never relies on in-memory state alone: writes persist to `shard_registry` across
 *   multiple healthy Postgres backends (replication factor >= 2 when available) so no
 *   single node failure destroys record location metadata.
 * - On restart, `rebuildFromPersistentStores()` hydrates the read-through cache using
 *   the highest-version entry across surviving replicas.
 */
export class ShardRegistry {
  private entries = new Map<string, ShardRegistryEntry>();
  private contentHashIndex = new Map<string, ShardRegistryEntry>(); // key: `${poolGroup}:${contentHash}`
  private idempotencyCache = new Map<string, IdempotencyRecord>();
  private rebuiltAt: string | null = null;
  private lastRebuildAtMs = 0;
  private rebuildInFlight: Promise<{
    nodesScanned: number;
    entriesLoaded: number;
    conflictsResolved: number;
  }> | null = null;
  private replicationTarget = 2;

  private backendsProvider: (poolGroup?: PoolGroup) => RegistryBackendHandle[];

  constructor(
    backendsProvider: (poolGroup?: PoolGroup) => RegistryBackendHandle[],
    replicationTarget = 2
  ) {
    this.backendsProvider = backendsProvider;
    this.replicationTarget = Math.max(1, replicationTarget);
  }

  private getWriteBackends(poolGroup?: PoolGroup): RegistryBackendHandle[] {
    return this.backendsProvider(poolGroup).filter((b) => b.isAvailableForWrite());
  }

  private getReadBackends(poolGroup?: PoolGroup): RegistryBackendHandle[] {
    return this.backendsProvider(poolGroup).filter((b) => b.isAvailableForRead());
  }

  getStats(): {
    cachedEntries: number;
    persistentBackendNodes: number;
    replicationFactor: number;
    rebuiltFromDiskAt: string | null;
  } {
    const readNodes = this.getReadBackends();
    return {
      cachedEntries: this.entries.size,
      persistentBackendNodes: readNodes.length,
      replicationFactor: Math.min(this.replicationTarget, Math.max(0, readNodes.length)),
      rebuiltFromDiskAt: this.rebuiltAt,
    };
  }

  private indexEntry(entry: ShardRegistryEntry): void {
    const key = registryCacheKey(entry.poolGroup, entry.entityType, entry.recordId);
    const existing = this.entries.get(key);
    if (existing && existing.version > entry.version) {
      return;
    }
    this.entries.set(key, entry);
    if (entry.contentHash && entry.status === 'active') {
      this.contentHashIndex.set(`${entry.poolGroup}:${entry.contentHash}`, entry);
    } else if (entry.contentHash && entry.status !== 'active') {
      const hKey = `${entry.poolGroup}:${entry.contentHash}`;
      if (this.contentHashIndex.get(hKey)?.recordId === entry.recordId) {
        this.contentHashIndex.delete(hKey);
      }
    }
  }

  /**
   * Rebuilds the in-memory read-through cache from all reachable persistent registry
   * tables after a process restart or failover event.
   */
  async rebuildFromPersistentStores(limitPerNode = 10_000): Promise<{
    nodesScanned: number;
    entriesLoaded: number;
    conflictsResolved: number;
  }> {
    if (this.rebuildInFlight) {
      return this.rebuildInFlight;
    }
    if (this.lastRebuildAtMs > 0 && Date.now() - this.lastRebuildAtMs < 30_000) {
      return { nodesScanned: 0, entriesLoaded: 0, conflictsResolved: 0 };
    }

    const task = (async () => {
      const backends = this.getReadBackends();
      let nodesScanned = 0;
      let entriesLoaded = 0;
      let conflictsResolved = 0;

      for (const backend of backends) {
        const started = Date.now();
        try {
          const sql = backend.getClient();
          const rows = (await sql`
            SELECT
              record_id, entity_type, pool_group, shard_id, location_uri,
              schema_version, content_hash, size_bytes, status, version,
              replica_shards, created_at, updated_at
            FROM shard_registry
            ORDER BY updated_at DESC
            LIMIT ${limitPerNode}
          `) as Array<Record<string, unknown>>;

          backend.markSuccess(Date.now() - started);
          nodesScanned += 1;

          for (const row of rows) {
            const incoming = mapRegistryRow(row);
            const key = registryCacheKey(incoming.poolGroup, incoming.entityType, incoming.recordId);
            const current = this.entries.get(key);
            if (current) {
              if (current.shardId !== incoming.shardId || current.version !== incoming.version) {
                conflictsResolved += 1;
              }
              if (
                incoming.version > current.version ||
                (incoming.version === current.version && incoming.updatedAt > current.updatedAt)
              ) {
                this.indexEntry(incoming);
              }
            } else {
              this.indexEntry(incoming);
              entriesLoaded += 1;
            }
          }
        } catch (err) {
          backend.markFailure(err);
        }
      }

      this.rebuiltAt = new Date().toISOString();
      this.lastRebuildAtMs = Date.now();
      return { nodesScanned, entriesLoaded, conflictsResolved };
    })().finally(() => {
      this.rebuildInFlight = null;
    });

    this.rebuildInFlight = task;
    return task;
  }

  /**
   * Looks up a record's owning shard using cache first, then querying persistent replicas
   * in parallel/fallback order so lookups survive restarts and single-node outages.
   */
  async lookup(
    poolGroup: PoolGroup,
    entityType: string,
    recordId: string
  ): Promise<ShardRegistryEntry | null> {
    const key = registryCacheKey(poolGroup, entityType, recordId);
    const cached = this.entries.get(key);
    if (cached) {
      return cached;
    }

    const backends = this.getReadBackends(poolGroup);
    let best: ShardRegistryEntry | null = null;

    for (const backend of backends) {
      const started = Date.now();
      try {
        const sql = backend.getClient();
        const rows = (await sql`
          SELECT
            record_id, entity_type, pool_group, shard_id, location_uri,
            schema_version, content_hash, size_bytes, status, version,
            replica_shards, created_at, updated_at
          FROM shard_registry
          WHERE pool_group = ${poolGroup}
            AND entity_type = ${entityType}
            AND record_id = ${recordId}
          LIMIT 1
        `) as Array<Record<string, unknown>>;

        backend.markSuccess(Date.now() - started);
        if (rows.length > 0) {
          const entry = mapRegistryRow(rows[0]);
          if (
            !best ||
            entry.version > best.version ||
            (entry.version === best.version && entry.updatedAt > best.updatedAt)
          ) {
            best = entry;
          }
        }
      } catch (err) {
        backend.markFailure(err);
      }
    }

    if (best) {
      this.indexEntry(best);
    }
    return best;
  }

  /**
   * Finds an existing active record/media item by its SHA-256 content hash inside a pool
   * to guarantee zero duplicate storage across shards.
   */
  async findByContentHash(
    poolGroup: PoolGroup,
    contentHash: string
  ): Promise<ShardRegistryEntry | null> {
    const hKey = `${poolGroup}:${contentHash}`;
    const cached = this.contentHashIndex.get(hKey);
    if (cached && cached.status === 'active') {
      return cached;
    }

    const backends = this.getReadBackends(poolGroup);
    for (const backend of backends) {
      const started = Date.now();
      try {
        const sql = backend.getClient();
        const rows = (await sql`
          SELECT
            record_id, entity_type, pool_group, shard_id, location_uri,
            schema_version, content_hash, size_bytes, status, version,
            replica_shards, created_at, updated_at
          FROM shard_registry
          WHERE pool_group = ${poolGroup}
            AND content_hash = ${contentHash}
            AND status = 'active'
          ORDER BY version DESC, updated_at DESC
          LIMIT 1
        `) as Array<Record<string, unknown>>;

        backend.markSuccess(Date.now() - started);
        if (rows.length > 0) {
          const entry = mapRegistryRow(rows[0]);
          this.indexEntry(entry);
          return entry;
        }
      } catch (err) {
        backend.markFailure(err);
      }
    }
    return null;
  }

  /**
   * Persists a registry entry with optimistic version control and replicates it to
   * up to `replicationTarget` healthy backends (avoiding a single point of failure).
   */
  async upsert(input: {
    recordId: string;
    entityType: string;
    poolGroup: PoolGroup;
    shardId: string;
    locationUri?: string;
    schemaVersion?: number;
    contentHash?: string | null;
    sizeBytes?: number;
    status?: RegistryRecordStatus;
    expectedVersion?: number;
  }): Promise<{ entry: ShardRegistryEntry; replicatedTo: string[]; degradedWrite: boolean }> {
    const key = registryCacheKey(input.poolGroup, input.entityType, input.recordId);
    const prev = this.entries.get(key);
    const nextVersion = input.expectedVersion
      ? input.expectedVersion + 1
      : prev
        ? prev.version + 1
        : 1;
    const nowIso = new Date().toISOString();

    const backends = this.getWriteBackends(input.poolGroup);
    const targetBackends = backends.slice(0, Math.max(this.replicationTarget, 1));
    const replicatedTo: string[] = [];

    const entry: ShardRegistryEntry = {
      recordId: input.recordId,
      entityType: input.entityType,
      poolGroup: input.poolGroup,
      shardId: input.shardId,
      locationUri: input.locationUri ?? `shard://${input.poolGroup}/${input.shardId}/${input.entityType}/${input.recordId}`,
      schemaVersion: input.schemaVersion ?? SHARD_SCHEMA_VERSION,
      contentHash: input.contentHash ?? prev?.contentHash ?? null,
      sizeBytes: Math.max(0, Math.round(input.sizeBytes ?? prev?.sizeBytes ?? 0)),
      status: input.status ?? 'active',
      version: nextVersion,
      replicaShards: [],
      createdAt: prev?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    const replicaJson = JSON.stringify(targetBackends.map((b) => b.nodeId));

    for (const backend of targetBackends) {
      const started = Date.now();
      try {
        const sql = backend.getClient();
        await sql`
          INSERT INTO shard_registry (
            record_id, entity_type, pool_group, shard_id, location_uri,
            schema_version, content_hash, size_bytes, status, version,
            replica_shards, created_at, updated_at
          )
          VALUES (
            ${entry.recordId},
            ${entry.entityType},
            ${entry.poolGroup},
            ${entry.shardId},
            ${entry.locationUri},
            ${entry.schemaVersion},
            ${entry.contentHash},
            ${entry.sizeBytes},
            ${entry.status},
            ${entry.version},
            ${replicaJson}::jsonb,
            ${entry.createdAt}::timestamptz,
            ${entry.updatedAt}::timestamptz
          )
          ON CONFLICT (pool_group, entity_type, record_id) DO UPDATE
          SET shard_id = EXCLUDED.shard_id,
              location_uri = EXCLUDED.location_uri,
              schema_version = EXCLUDED.schema_version,
              content_hash = COALESCE(EXCLUDED.content_hash, shard_registry.content_hash),
              size_bytes = EXCLUDED.size_bytes,
              status = EXCLUDED.status,
              version = EXCLUDED.version,
              replica_shards = EXCLUDED.replica_shards,
              updated_at = EXCLUDED.updated_at
          WHERE EXCLUDED.version >= shard_registry.version
        `;
        backend.markSuccess(Date.now() - started);
        replicatedTo.push(backend.nodeId);
      } catch (err) {
        backend.markFailure(err);
      }
    }

    entry.replicaShards = replicatedTo;
    this.indexEntry(entry);

    return {
      entry,
      replicatedTo,
      degradedWrite: replicatedTo.length === 0 || (backends.length >= 2 && replicatedTo.length < 2),
    };
  }

  /**
   * Marks an existing registry entry as deleted (preserving shard metadata and replication)
   * without discarding history or colliding with active deduplication indexes.
   */
  async markDeleted(
    poolGroup: PoolGroup,
    entityType: string,
    recordId: string
  ): Promise<ShardRegistryEntry | null> {
    const existing = await this.lookup(poolGroup, entityType, recordId);
    if (!existing) return null;
    const { entry } = await this.upsert({
      recordId: existing.recordId,
      entityType: existing.entityType,
      poolGroup: existing.poolGroup,
      shardId: existing.shardId,
      locationUri: existing.locationUri,
      schemaVersion: existing.schemaVersion,
      contentHash: existing.contentHash,
      sizeBytes: 0,
      status: 'deleted',
      expectedVersion: existing.version,
    });
    return entry;
  }

  /**
   * Checks or reserves an idempotency key to prevent duplicate writes across retries
   * or transient network disconnects.
   */
  async reserveIdempotencyKey(params: {
    poolGroup: PoolGroup;
    idempotencyKey: string;
    entityType: string;
    recordId: string;
    shardId: string;
    ttlHours?: number;
  }): Promise<{ acquired: boolean; existing: IdempotencyRecord | null }> {
    const cacheKey = idempotencyCacheKey(params.poolGroup, params.idempotencyKey);
    const cached = this.idempotencyCache.get(cacheKey);
    if (cached && new Date(cached.expiresAt).getTime() > Date.now()) {
      return { acquired: false, existing: cached };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + (params.ttlHours ?? 24) * 3600 * 1000).toISOString();
    const nowIso = now.toISOString();

    const record: IdempotencyRecord = {
      idempotencyKey: params.idempotencyKey,
      poolGroup: params.poolGroup,
      entityType: params.entityType,
      recordId: params.recordId,
      shardId: params.shardId,
      status: 'pending',
      responseDigest: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt,
    };

    const backends = this.getWriteBackends(params.poolGroup).slice(0, this.replicationTarget);
    if (backends.length === 0) {
      // Cache locally only when no persistent backend is configured (e.g. unit test / dry-run)
      this.idempotencyCache.set(cacheKey, record);
      return { acquired: true, existing: null };
    }

    const primary = backends[0];
    const started = Date.now();
    try {
      const sql = primary.getClient();
      const inserted = (await sql`
        INSERT INTO idempotency_keys (
          idempotency_key, pool_group, entity_type, record_id, shard_id,
          status, response_digest, created_at, updated_at, expires_at
        )
        VALUES (
          ${params.idempotencyKey},
          ${params.poolGroup},
          ${params.entityType},
          ${params.recordId},
          ${params.shardId},
          'pending',
          NULL,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz,
          ${expiresAt}::timestamptz
        )
        ON CONFLICT (pool_group, idempotency_key) DO NOTHING
        RETURNING *
      `) as Array<Record<string, unknown>>;

      primary.markSuccess(Date.now() - started);

      if (inserted.length === 0) {
        const existingRows = (await sql`
          SELECT * FROM idempotency_keys
          WHERE pool_group = ${params.poolGroup}
            AND idempotency_key = ${params.idempotencyKey}
          LIMIT 1
        `) as Array<Record<string, unknown>>;
        if (existingRows.length > 0) {
          const existing = mapIdempotencyRow(existingRows[0]);
          this.idempotencyCache.set(cacheKey, existing);
          return { acquired: false, existing };
        }
      }

      this.idempotencyCache.set(cacheKey, record);
      return { acquired: true, existing: null };
    } catch (err) {
      primary.markFailure(err);
      throw err;
    }
  }

  async finalizeIdempotencyKey(params: {
    poolGroup: PoolGroup;
    idempotencyKey: string;
    status: 'committed' | 'failed';
    responsePayload?: unknown;
  }): Promise<void> {
    const cacheKey = idempotencyCacheKey(params.poolGroup, params.idempotencyKey);
    const digest =
      params.responsePayload !== undefined
        ? crypto
            .createHash('sha256')
            .update(JSON.stringify(params.responsePayload))
            .digest('hex')
        : null;
    const nowIso = new Date().toISOString();
    const cached = this.idempotencyCache.get(cacheKey);
    if (cached) {
      this.idempotencyCache.set(cacheKey, {
        ...cached,
        status: params.status,
        responseDigest: digest,
        updatedAt: nowIso,
      });
    }

    const backends = this.getWriteBackends(params.poolGroup).slice(0, this.replicationTarget);
    for (const backend of backends) {
      const started = Date.now();
      try {
        const sql = backend.getClient();
        await sql`
          UPDATE idempotency_keys
          SET status = ${params.status},
              response_digest = COALESCE(${digest}, response_digest),
              updated_at = ${nowIso}::timestamptz
          WHERE pool_group = ${params.poolGroup}
            AND idempotency_key = ${params.idempotencyKey}
        `;
        backend.markSuccess(Date.now() - started);
      } catch (err) {
        backend.markFailure(err);
      }
    }
  }

  /**
   * Lists cached registry entries with optional filtering & pagination for the Admin panel.
   */
  listEntries(filter: {
    poolGroup?: PoolGroup;
    shardId?: string;
    entityType?: string;
    status?: RegistryRecordStatus;
    search?: string;
    limit?: number;
    offset?: number;
  }): { items: ShardRegistryEntry[]; total: number } {
    const q = (filter.search ?? '').trim().toLowerCase();
    const matched: ShardRegistryEntry[] = [];

    for (const entry of this.entries.values()) {
      if (filter.poolGroup && entry.poolGroup !== filter.poolGroup) continue;
      if (filter.shardId && entry.shardId !== filter.shardId) continue;
      if (filter.entityType && entry.entityType !== filter.entityType) continue;
      if (filter.status && entry.status !== filter.status) continue;
      if (
        q &&
        !entry.recordId.toLowerCase().includes(q) &&
        !entry.entityType.toLowerCase().includes(q) &&
        !entry.shardId.toLowerCase().includes(q)
      ) {
        continue;
      }
      matched.push(entry);
    }

    matched.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
    };
  }

  /**
   * Cross-checks registry metadata across all reachable replicas to detect missing
   * replicas, shard pointer mismatches, or optimistic version conflicts.
   */
  async checkConsistency(poolGroups?: PoolGroup[]): Promise<ConsistencyReport> {
    const groups = poolGroups && poolGroups.length > 0
      ? poolGroups
      : (['site_data', 'site_media', 'panel_data', 'panel_media'] as PoolGroup[]);
    const issues: ConsistencyIssue[] = [];
    const nowIso = new Date().toISOString();

    const perNodeMaps = new Map<string, Map<string, ShardRegistryEntry>>();
    const groupNodesMap = new Map<PoolGroup, Set<string>>();
    let scannedCount = 0;

    const scannedBackends = new Map<string, RegistryBackendHandle>();
    for (const g of groups) {
      const gBackends = this.getReadBackends(g);
      groupNodesMap.set(g, new Set(gBackends.map((b) => b.nodeId)));
      for (const b of gBackends) scannedBackends.set(b.nodeId, b);
    }
    const backends = Array.from(scannedBackends.values());

    for (const backend of backends) {
      const started = Date.now();
      try {
        const sql = backend.getClient();
        const rows = (await sql`
          SELECT
            record_id, entity_type, pool_group, shard_id, location_uri,
            schema_version, content_hash, size_bytes, status, version,
            replica_shards, created_at, updated_at
          FROM shard_registry
          ORDER BY updated_at DESC
          LIMIT 5000
        `) as Array<Record<string, unknown>>;
        backend.markSuccess(Date.now() - started);

        const nodeMap = new Map<string, ShardRegistryEntry>();
        for (const row of rows) {
          const entry = mapRegistryRow(row);
          if (!groups.includes(entry.poolGroup)) continue;
          nodeMap.set(registryCacheKey(entry.poolGroup, entry.entityType, entry.recordId), entry);
        }
        perNodeMaps.set(backend.nodeId, nodeMap);
      } catch (err) {
        backend.markFailure(err);
      }
    }

    const allKeys = new Set<string>(
      Array.from(this.entries.values())
        .filter((e) => groups.includes(e.poolGroup))
        .map((e) => registryCacheKey(e.poolGroup, e.entityType, e.recordId))
    );
    for (const map of perNodeMaps.values()) {
      for (const k of map.keys()) allKeys.add(k);
    }

    const nodeIds = Array.from(perNodeMaps.keys());

    for (const key of allKeys) {
      scannedCount += 1;
      const observations: Array<{ nodeId: string; entry: ShardRegistryEntry }> = [];
      for (const nodeId of nodeIds) {
        const found = perNodeMaps.get(nodeId)?.get(key);
        if (found) observations.push({ nodeId, entry: found });
      }
      if (observations.length === 0) continue;

      observations.sort(
        (a, b) =>
          b.entry.version - a.entry.version ||
          b.entry.updatedAt.localeCompare(a.entry.updatedAt)
      );
      const canonical = observations[0].entry;
      const domainNodes = groupNodesMap.get(canonical.poolGroup)?.size ?? nodeIds.length;
      const minReplicas = Math.min(this.replicationTarget, Math.max(1, domainNodes));

      if (observations.length < minReplicas) {
        issues.push({
          recordId: canonical.recordId,
          entityType: canonical.entityType,
          poolGroup: canonical.poolGroup,
          issueType: 'missing_replica',
          expectedShardId: canonical.shardId,
          actualShardId: null,
          detail: `السجل منسوخ في ${observations.length} من أصل ${minReplicas} عقدة مطلوبة.`,
          detectedAt: nowIso,
        });
      }

      for (const obs of observations.slice(1)) {
        if (obs.entry.shardId !== canonical.shardId) {
          issues.push({
            recordId: canonical.recordId,
            entityType: canonical.entityType,
            poolGroup: canonical.poolGroup,
            issueType: 'shard_mismatch',
            expectedShardId: canonical.shardId,
            actualShardId: obs.entry.shardId,
            detail: `اختلاف موقع السجل بين ${observations[0].nodeId} (${canonical.shardId}) و${obs.nodeId} (${obs.entry.shardId}).`,
            detectedAt: nowIso,
          });
        } else if (obs.entry.version !== canonical.version) {
          issues.push({
            recordId: canonical.recordId,
            entityType: canonical.entityType,
            poolGroup: canonical.poolGroup,
            issueType: 'version_conflict',
            expectedShardId: canonical.shardId,
            actualShardId: obs.entry.shardId,
            detail: `اختلاف إصدار السجل (${canonical.version} مقابل ${obs.entry.version}) على العقدة ${obs.nodeId}.`,
            detectedAt: nowIso,
          });
        }
      }
    }

    return {
      checkedAt: nowIso,
      poolGroupsChecked: groups,
      recordsScanned: scannedCount,
      issueCount: issues.length,
      issues: issues.slice(0, 200),
      healthy: issues.length === 0,
    };
  }
}
