import crypto from 'node:crypto';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import {
  DatabaseConfigError,
  MISSING_PANEL_STORAGE_MESSAGE,
  MISSING_STORAGE_CONFIG_MESSAGE,
  ensurePanelSchema,
  ensureSchema,
  getStorageManager,
  isPanelDatabaseConfigured,
} from './db.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';

export type DbRow = Record<string, unknown>;

export interface NodeSqlHandle {
  nodeId: string;
  client: NeonQueryFunction<false, false>;
  registered: boolean;
}

/**
 * Resolves the owning `site_data` shard for an entity using the persistent Shard Registry
 * (falling back to Consistent Hashing only for new/unregistered records).
 */
export async function resolveSiteNode(
  entityType: string,
  recordId: string,
  options?: { registerIfMissing?: boolean; sizeBytes?: number }
): Promise<NodeSqlHandle> {
  await ensureSchema();
  return getStorageManager().resolveNodeForRecord('site_data', entityType, recordId, options);
}

/**
 * Resolves the owning `panel_data` shard strictly inside the isolated admin panel pool.
 */
export async function resolvePanelNode(
  entityType: string,
  recordId: string,
  options?: { registerIfMissing?: boolean; sizeBytes?: number }
): Promise<NodeSqlHandle> {
  await ensurePanelSchema();
  return getStorageManager().resolveNodeForRecord('panel_data', entityType, recordId, options);
}

export async function sitePrimaryNode(): Promise<{ nodeId: string; client: NeonQueryFunction<false, false> }> {
  await ensureSchema();
  return getStorageManager().getPrimaryNode('site_data');
}

export async function panelPrimaryNode(): Promise<{ nodeId: string; client: NeonQueryFunction<false, false> }> {
  await ensurePanelSchema();
  return getStorageManager().getPrimaryNode('panel_data');
}

/**
 * Finds a user strictly by `id` via Shard Registry first (or strict scatter-gather if unregistered).
 */
export async function findUserById(
  userId: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  const resolved = await storage.resolveNodeForRecord('site_data', 'user', userId);
  const rows = await storage.executeOnNode('site_data', resolved.nodeId, 'read', (sql) => sql`
    SELECT * FROM users WHERE id = ${userId} LIMIT 1
  `);
  if (rows.length > 0) {
    return { nodeId: resolved.nodeId, row: rows[0] as DbRow };
  }
  if (!resolved.registered) {
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`SELECT * FROM users WHERE id = ${userId} LIMIT 1`,
      { strict: true }
    );
    const hit = results.find((r) => r.value.length > 0);
    if (hit) return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
  }
  return null;
}

/**
 * Finds a user by `numio_number` across ALL `site_data` shards with `strict: true`
 * so an offline shard never causes a false "not found" or duplicate account.
 */
export async function findUserByNumioNumber(
  numioNumber: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`SELECT * FROM users WHERE numio_number = ${numioNumber} LIMIT 1`,
    { strict: true }
  );
  const hit = results.find((r) => r.value.length > 0);
  if (!hit) return null;
  return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
}

/**
 * Finds a user by email across ALL `site_data` shards with `strict: true`.
 */
export async function findUserByEmail(
  email: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  const normalized = email.trim().toLowerCase();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`SELECT * FROM users WHERE LOWER(email) = ${normalized} LIMIT 1`,
    { strict: true }
  );
  const hit = results.find((r) => r.value.length > 0);
  if (!hit) return null;
  return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
}

/**
 * Finds an admin-created named account by exact official display name across ALL `site_data` shards.
 */
export async function findNamedAccountByName(
  name: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT * FROM users
      WHERE is_named_account = TRUE
        AND LOWER(BTRIM(display_name)) = LOWER(BTRIM(${name}))
      LIMIT 1
    `,
    { strict: true }
  );
  const hit = results.find((r) => r.value.length > 0);
  if (!hit) return null;
  return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
}

/**
 * Fetches multiple users by UUID across `site_data` shards without relying on cross-shard SQL JOINs.
 */
export async function fetchUsersMapByIds(userIds: string[]): Promise<Map<string, DbRow>> {
  const unique = Array.from(new Set(userIds.filter((id) => Boolean(id))));
  const map = new Map<string, DbRow>();
  if (unique.length === 0) return map;

  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`SELECT * FROM users WHERE id = ANY(${unique}::uuid[])`,
    { strict: false }
  );
  for (const r of results) {
    for (const row of r.value) {
      map.set(String(row.id), row as DbRow);
    }
  }
  return map;
}

/**
 * Fetches multiple users by numio_number across `site_data` shards.
 */
export async function fetchUsersMapByNumbers(numbers: string[]): Promise<Map<string, DbRow>> {
  const unique = Array.from(new Set(numbers.filter((n) => Boolean(n))));
  const map = new Map<string, DbRow>();
  if (unique.length === 0) return map;

  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`SELECT * FROM users WHERE numio_number = ANY(${unique}::text[])`,
    { strict: false }
  );
  for (const r of results) {
    for (const row of r.value) {
      if (row.numio_number) {
        map.set(String(row.numio_number), row as DbRow);
      }
    }
  }
  return map;
}

/**
 * Finds the owning shard of a thread or group by `id`.
 */
export async function findThreadById(
  threadId: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  for (const entityType of ['thread', 'group'] as const) {
    const existing = await storage.getRegistry().lookup('site_data', entityType, threadId);
    if (existing && existing.status !== 'deleted') {
      const rows = await storage.executeOnNode('site_data', existing.shardId, 'read', (sql) => sql`
        SELECT * FROM threads WHERE id = ${threadId} LIMIT 1
      `);
      if (rows.length > 0) return { nodeId: existing.shardId, row: rows[0] as DbRow };
      throw new ShardUnavailableError(
        `المحادثة (${threadId}) مسجلة على العقدة ${existing.shardId} لكنها غير موجودة عليها.`,
        'site_data',
        existing.shardId
      );
    }
  }

  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`SELECT * FROM threads WHERE id = ${threadId} LIMIT 1`,
    { strict: true }
  );
  const hit = results.find((r) => r.value.length > 0);
  if (!hit) return null;
  return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
}

/**
 * Archives a deleted message, thread, or call STRICTLY into the isolated `panel_data` pool (`admin_trash`).
 * Never writes trash records into `site_data`.
 */
export async function archiveToPanelTrash(entry: {
  ownerUserId?: string | null;
  ownerNumioNumber: string;
  ownerDisplayName?: string;
  itemType: 'message' | 'thread' | 'call';
  title?: string;
  peerNumioNumber?: string | null;
  peerName?: string | null;
  payload: Record<string, unknown>;
}): Promise<string | null> {
  if (!isPanelDatabaseConfigured()) {
    return null;
  }
  await ensurePanelSchema();
  const storage = getStorageManager();
  const trashId = crypto.randomUUID();
  const payloadJson = JSON.stringify(entry.payload ?? {});
  await storage.write({
    poolGroup: 'panel_data',
    entityType: 'admin_trash',
    recordId: trashId,
    idempotencyKey: `trash:${trashId}`,
    payloadSizeBytes: Buffer.byteLength(payloadJson, 'utf8'),
    writeFn: async ({ client }) => {
      if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
      await client`
        INSERT INTO admin_trash (
          id, owner_user_id, owner_numio_number, owner_display_name,
          item_type, title, peer_numio_number, peer_name, payload
        )
        VALUES (
          ${trashId},
          ${entry.ownerUserId ?? null},
          ${entry.ownerNumioNumber},
          ${(entry.ownerDisplayName ?? '').slice(0, 120)},
          ${entry.itemType},
          ${(entry.title ?? '').slice(0, 200)},
          ${entry.peerNumioNumber ?? null},
          ${entry.peerName ? entry.peerName.slice(0, 120) : null},
          ${payloadJson}::jsonb
        )
      `;
      return trashId;
    },
  });
  return trashId;
}

/**
 * Checks whether a block exists in either direction between two users across `site_data` shards.
 */
export async function isBlockedBetween(
  userAId: string,
  userANumber: string,
  userBId: string | null,
  userBNumber: string
): Promise<{ aBlockedB: boolean; bBlockedA: boolean }> {
  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT blocker_user_id, blocked_numio_number
      FROM blocked_users
      WHERE (blocker_user_id = ${userAId} AND blocked_numio_number = ${userBNumber})
         OR (${userBId}::uuid IS NOT NULL AND blocker_user_id = ${userBId}::uuid AND blocked_numio_number = ${userANumber})
    `,
    { strict: false }
  );
  let aBlockedB = false;
  let bBlockedA = false;
  for (const r of results) {
    for (const row of r.value) {
      if (String(row.blocker_user_id) === userAId && String(row.blocked_numio_number) === userBNumber) {
        aBlockedB = true;
      }
      if (userBId && String(row.blocker_user_id) === userBId && String(row.blocked_numio_number) === userANumber) {
        bBlockedA = true;
      }
    }
  }
  return { aBlockedB, bBlockedA };
}

/**
 * Returns the error message appropriate for an unconfigured dynamic storage pool.
 */
export function getStorageUnavailableMessage(poolGroup: 'site_data' | 'panel_data' = 'site_data'): string {
  return (
    getStorageManager().getConfigError(poolGroup) ??
    (poolGroup === 'panel_data' ? MISSING_PANEL_STORAGE_MESSAGE : MISSING_STORAGE_CONFIG_MESSAGE)
  );
}
