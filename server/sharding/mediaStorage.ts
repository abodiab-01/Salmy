import crypto from 'node:crypto';
import { ShardUnavailableError, type DatabaseManager } from './databaseManager.ts';
import { buildObjectStorageHeaders } from './s3Auth.ts';
import type { PoolGroup } from './types.ts';

export type MediaPoolGroup = Extract<PoolGroup, 'site_media' | 'panel_media'>;

export interface StoredMediaResult {
  objectId: string;
  poolGroup: MediaPoolGroup;
  shardId: string;
  contentHash: string;
  sizeBytes: number;
  mimeType: string;
  storageBackend: 'object_storage' | 'postgres_blob';
  storageKey: string;
  deduplicated: boolean;
}

export interface ReadMediaResult {
  objectId: string;
  poolGroup: MediaPoolGroup;
  shardId: string;
  buffer: Buffer;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  storageBackend: 'object_storage' | 'postgres_blob';
  storageKey: string;
}

export interface DeleteMediaResult {
  objectId: string;
  poolGroup: MediaPoolGroup;
  shardId: string;
  deleted: boolean;
  remainingRefs: number;
  storageBackend: 'object_storage' | 'postgres_blob';
}

export function computeContentSha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function assertSameOriginHttpUrl(locationUri: string, configuredBaseUrl: string): URL {
  const target = new URL(locationUri);
  const base = new URL(configuredBaseUrl);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('بروتوكول رابط الوسائط غير مسموح به.');
  }
  if (target.origin !== base.origin) {
    throw new Error('نطاق رابط الوسائط لا يطابق المستودع المهيأ.');
  }
  const basePath = base.pathname.replace(/\/+$/, '');
  if (basePath && !(target.pathname === basePath || target.pathname.startsWith(`${basePath}/`))) {
    throw new Error('مسار الـ Bucket داخل رابط الوسائط لا يطابق المستودع المهيأ.');
  }
  return target;
}

/**
 * Content-addressed, deduplicated media storage router across all repositories declared inside
 * `STORAGE_CONFIG.object_storage` (AWS S3 / Neon Object Storage / R2 / S3-compatible).
 *
 * Strictly prevents duplicate file uploads across shards using SHA-256 content hashes.
 * Always records the exact owning repository in Shard Registry (never assumes buckets share files).
 * Uses Path-Style HTTP requests signed with AWS Signature Version 4 (S3 SigV4).
 */
export async function storeDeduplicatedMedia(
  manager: DatabaseManager,
  params: {
    poolGroup: MediaPoolGroup;
    buffer: Buffer;
    fileName: string;
    mimeType: string;
    objectId?: string;
  }
): Promise<StoredMediaResult> {
  const contentHash = computeContentSha256(params.buffer);
  const registry = manager.getRegistry();

  // 1. Strict deduplication check inside the same logical media pool
  const existing = await registry.findByContentHash(params.poolGroup, contentHash);
  if (existing && existing.status === 'active') {
    manager.recordDedupHit(existing.shardId);

    // Best-effort ref_count increment if stored in Postgres
    const existingClient = manager.getOrCreateClient(existing.shardId);
    if (existingClient) {
      await existingClient`
        UPDATE media_objects
        SET ref_count = ref_count + 1,
            updated_at = NOW()
        WHERE id = ${existing.recordId}
      `.catch(() => {});
    }

    return {
      objectId: existing.recordId,
      poolGroup: params.poolGroup,
      shardId: existing.shardId,
      contentHash,
      sizeBytes: existing.sizeBytes,
      mimeType: params.mimeType,
      storageBackend: existing.locationUri.startsWith('http') ? 'object_storage' : 'postgres_blob',
      storageKey: existing.locationUri,
      deduplicated: true,
    };
  }

  // 2. Write new unique object using load-aware consistent hashing + idempotency
  const objectId = params.objectId ?? crypto.randomUUID();
  const safeExt =
    params.fileName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/\.{2,}/g, '_')
      .slice(-40) || 'blob';
  const storageKey = `${params.poolGroup}/${contentHash.slice(0, 2)}/${contentHash.slice(2, 4)}/${contentHash}_${safeExt}`;
  const base64Payload = params.buffer.toString('base64');

  let usedBackend: 'object_storage' | 'postgres_blob' = 'postgres_blob';
  let resolvedLocationUri = '';

  const written = await manager.writeRecord({
    poolGroup: params.poolGroup,
    entityType: 'media_object',
    recordId: objectId,
    idempotencyKey: `media:${params.poolGroup}:${contentHash}`,
    payloadSizeBytes: params.buffer.length,
    contentHash,
    writeFn: async ({ shard, client, rawUrl }) => {
      if (shard.config.backendKind === 'object_storage') {
        usedBackend = 'object_storage';
        const endpoint = rawUrl.replace(/\/+$/, '');
        const uploadUrl = `${endpoint}/${storageKey}`;
        const headers = buildObjectStorageHeaders({
          method: 'PUT',
          url: uploadUrl,
          body: params.buffer,
          contentType: params.mimeType,
          contentSha256: contentHash,
          auth: manager.getNodeAuth(shard.config.id),
        });
        const res = await fetch(uploadUrl, {
          method: 'PUT',
          headers,
          body: new Uint8Array(params.buffer),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`Object storage upload failed with HTTP ${res.status}`);
        }
        resolvedLocationUri = uploadUrl;
        return { storageKey: uploadUrl, backend: 'object_storage' as const };
      }

      if (!client) {
        throw new Error(`لا يتوفر اتصال تخزين صالح للعقدة (${shard.config.id}).`);
      }

      usedBackend = 'postgres_blob';
      resolvedLocationUri = `pg://${shard.config.id}/media_objects/${objectId}`;
      await client`
        INSERT INTO media_objects (
          id, pool_group, content_hash, original_name, mime_type,
          size_bytes, storage_backend, storage_key, content_base64, ref_count
        )
        VALUES (
          ${objectId},
          ${params.poolGroup},
          ${contentHash},
          ${params.fileName.slice(0, 200)},
          ${params.mimeType.slice(0, 120)},
          ${params.buffer.length},
          'postgres_blob',
          ${storageKey},
          ${base64Payload},
          1
        )
        ON CONFLICT (pool_group, content_hash) DO UPDATE
        SET ref_count = media_objects.ref_count + 1,
            updated_at = NOW()
      `;
      return { storageKey, backend: 'postgres_blob' as const };
    },
    verifyFn: async ({ shard, client, rawUrl }) => {
      if (shard.config.backendKind === 'object_storage') {
        const endpoint = rawUrl.replace(/\/+$/, '');
        const headUrl = `${endpoint}/${storageKey}`;
        const headers = buildObjectStorageHeaders({
          method: 'HEAD',
          url: headUrl,
          auth: manager.getNodeAuth(shard.config.id),
        });
        const res = await fetch(headUrl, {
          method: 'HEAD',
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 200) return true;
        if (res.status === 404) return false;
        throw new Error(`Object storage HEAD verification returned HTTP ${res.status}`);
      }
      if (!client) return false;
      const rows = (await client`
        SELECT 1 FROM media_objects
        WHERE pool_group = ${params.poolGroup} AND content_hash = ${contentHash}
        LIMIT 1
      `) as Array<Record<string, unknown>>;
      return rows.length > 0;
    },
  });

  if (resolvedLocationUri && written.registryEntry.locationUri !== resolvedLocationUri) {
    await registry.upsert({
      recordId: written.recordId,
      entityType: 'media_object',
      poolGroup: params.poolGroup,
      shardId: written.shardId,
      locationUri: resolvedLocationUri,
      contentHash,
      sizeBytes: params.buffer.length,
      status: 'active',
      expectedVersion: written.registryEntry.version,
    });
  }

  return {
    objectId: written.recordId,
    poolGroup: params.poolGroup,
    shardId: written.shardId,
    contentHash,
    sizeBytes: params.buffer.length,
    mimeType: params.mimeType,
    storageBackend: usedBackend,
    storageKey: resolvedLocationUri || storageKey,
    deduplicated: written.idempotentReplay,
  };
}

/**
 * Reads a stored media object directly from its owning shard recorded in Shard Registry.
 * Supports authenticated private Object Storage (S3 SigV4 / Bearer) and PostgreSQL blobs.
 * Throws `ShardUnavailableError` honestly if the owning shard is offline.
 */
export async function readDeduplicatedMedia(
  manager: DatabaseManager,
  params: {
    poolGroup: MediaPoolGroup;
    objectId: string;
  }
): Promise<ReadMediaResult | null> {
  const readOut = await manager.readRecord({
    poolGroup: params.poolGroup,
    entityType: 'media_object',
    recordId: params.objectId,
    readFn: async ({ entry, shard, client, rawUrl }) => {
      if (shard.config.backendKind === 'object_storage') {
        const targetUrl = assertSameOriginHttpUrl(entry.locationUri, rawUrl);
        const headers = buildObjectStorageHeaders({
          method: 'GET',
          url: targetUrl.toString(),
          auth: manager.getNodeAuth(shard.config.id),
        });
        const res = await fetch(targetUrl.toString(), {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 404) {
          return null;
        }
        if (!res.ok) {
          throw new Error(`Object storage read failed with HTTP ${res.status}`);
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        return {
          buffer,
          mimeType: res.headers.get('content-type') || 'application/octet-stream',
          storageBackend: 'object_storage' as const,
          storageKey: entry.locationUri,
        };
      }

      if (!client) {
        throw new ShardUnavailableError(
          `لا يتوفر اتصال قراءة صالح للعقدة (${shard.config.id}).`,
          params.poolGroup,
          shard.config.id
        );
      }

      const rows = (await client`
        SELECT content_base64, mime_type, size_bytes, content_hash, storage_key
        FROM media_objects
        WHERE id = ${params.objectId}
        LIMIT 1
      `) as Array<Record<string, unknown>>;
      if (rows.length === 0) return null;
      const row = rows[0];
      const buffer = Buffer.from(String(row.content_base64 ?? ''), 'base64');
      return {
        buffer,
        mimeType: String(row.mime_type ?? 'application/octet-stream'),
        storageBackend: 'postgres_blob' as const,
        storageKey: String(row.storage_key ?? entry.locationUri),
      };
    },
  });

  if (!readOut || !readOut.result) return null;

  return {
    objectId: params.objectId,
    poolGroup: params.poolGroup,
    shardId: readOut.shardId,
    buffer: readOut.result.buffer,
    mimeType: readOut.result.mimeType,
    sizeBytes: readOut.result.buffer.length,
    contentHash: readOut.registryEntry.contentHash ?? computeContentSha256(readOut.result.buffer),
    storageBackend: readOut.result.storageBackend,
    storageKey: readOut.result.storageKey,
  };
}

/**
 * Deletes a stored media object from its owning shard and tombstones its registry entry.
 * For `postgres_blob` objects, decrements `ref_count` first and only deletes the blob &
 * registry entry when `ref_count` reaches 0 (unless `force: true`).
 * For `object_storage` objects, sends an authenticated HTTP DELETE (S3 SigV4 / Bearer).
 */
export async function deleteDeduplicatedMedia(
  manager: DatabaseManager,
  params: {
    poolGroup: MediaPoolGroup;
    objectId: string;
    force?: boolean;
  }
): Promise<DeleteMediaResult | null> {
  const entry = await manager.getRegistry().lookup(
    params.poolGroup,
    'media_object',
    params.objectId
  );
  if (!entry || entry.status !== 'active') return null;

  const isPostgresBlob = !entry.locationUri.startsWith('http');

  // For postgres_blob with ref_count > 1 and !force, decrement reference without deleting
  if (isPostgresBlob && !params.force) {
    const check = await manager.readRecord({
      poolGroup: params.poolGroup,
      entityType: 'media_object',
      recordId: params.objectId,
      readFn: async ({ client }) => {
        if (!client) return { decremented: false, remainingRefs: 0 };
        const updated = (await client`
          UPDATE media_objects
          SET ref_count = ref_count - 1,
              updated_at = NOW()
          WHERE id = ${params.objectId} AND ref_count > 1
          RETURNING ref_count
        `) as Array<Record<string, unknown>>;
        if (updated.length > 0) {
          return {
            decremented: true,
            remainingRefs: Number(updated[0].ref_count ?? 1),
          };
        }
        return { decremented: false, remainingRefs: 0 };
      },
    });
    if (check?.result.decremented) {
      return {
        objectId: params.objectId,
        poolGroup: params.poolGroup,
        shardId: check.shardId,
        deleted: false,
        remainingRefs: check.result.remainingRefs,
        storageBackend: 'postgres_blob',
      };
    }
  }

  const delOut = await manager.deleteRecord({
    poolGroup: params.poolGroup,
    entityType: 'media_object',
    recordId: params.objectId,
    deleteFn: async ({ entry: currentEntry, shard, client, rawUrl }) => {
      if (shard.config.backendKind === 'object_storage') {
        const targetUrl = assertSameOriginHttpUrl(currentEntry.locationUri, rawUrl);
        const headers = buildObjectStorageHeaders({
          method: 'DELETE',
          url: targetUrl.toString(),
          auth: manager.getNodeAuth(shard.config.id),
        });
        const res = await fetch(targetUrl.toString(), {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status !== 200 && res.status !== 204 && res.status !== 404) {
          throw new Error(`Object storage delete failed with HTTP ${res.status}`);
        }
        return { storageBackend: 'object_storage' as const };
      }

      if (!client) {
        throw new ShardUnavailableError(
          `لا يتوفر اتصال حذف صالح للعقدة (${shard.config.id}).`,
          params.poolGroup,
          shard.config.id
        );
      }

      await client`
        DELETE FROM media_objects
        WHERE id = ${params.objectId}
      `;
      return { storageBackend: 'postgres_blob' as const };
    },
  });

  if (!delOut) return null;
  return {
    objectId: params.objectId,
    poolGroup: params.poolGroup,
    shardId: delOut.shardId,
    deleted: true,
    remainingRefs: 0,
    storageBackend: delOut.result?.storageBackend ?? (isPostgresBlob ? 'postgres_blob' : 'object_storage'),
  };
}
