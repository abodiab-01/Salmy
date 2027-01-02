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
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const unique = Array.from(new Set(userIds.filter((id) => Boolean(id) && UUID_REGEX.test(id))));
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
 * Upserts a call record privately in `panel_data.admin_trash` keyed by `(ownerUserId, callSessionId)`.
 * Preserves any attached `recording` object if the client upload arrived first.
 */
export async function upsertCallArchiveInPanelTrash(entry: {
  ownerUserId: string;
  ownerNumioNumber: string;
  ownerDisplayName?: string;
  title: string;
  peerNumioNumber?: string | null;
  peerName?: string | null;
  callId: string;
  callSessionId: string;
  callType: 'audio' | 'video';
  status: string;
  direction: 'outgoing' | 'incoming';
  durationSec: number;
  createdAt: string;
}): Promise<string | null> {
  if (!isPanelDatabaseConfigured()) return null;
  await ensurePanelSchema();
  const storage = getStorageManager();

  const existingRes = await storage.queryAll(
    'panel_data',
    (sql) => sql`
      SELECT id, payload
      FROM admin_trash
      WHERE item_type = 'call'
        AND owner_user_id = ${entry.ownerUserId}::uuid
        AND (
          payload->>'callSessionId' = ${entry.callSessionId}
          OR payload->>'callId' = ${entry.callId}
        )
      ORDER BY deleted_at DESC
      LIMIT 1
    `,
    { strict: false }
  );

  const hit = existingRes.results.find((r) => r.value.length > 0);
  if (hit) {
    const existingRow = hit.value[0] as DbRow;
    const existingId = String(existingRow.id);
    const existingPayload =
      existingRow.payload && typeof existingRow.payload === 'object'
        ? (existingRow.payload as Record<string, unknown>)
        : {};
    const mergedPayload: Record<string, unknown> = {
      ...existingPayload,
      callId: entry.callId,
      callSessionId: entry.callSessionId,
      callType: entry.callType,
      status: entry.status,
      direction: entry.direction,
      durationSec: Math.max(Number(existingPayload.durationSec ?? 0), entry.durationSec),
      createdAt:
        typeof existingPayload.createdAt === 'string' && existingPayload.createdAt
          ? existingPayload.createdAt
          : entry.createdAt,
    };
    await storage.executeOnNode('panel_data', hit.nodeId, 'write', (sql) => sql`
      UPDATE admin_trash
      SET title = ${entry.title.slice(0, 200)},
          peer_numio_number = COALESCE(${entry.peerNumioNumber ?? null}, peer_numio_number),
          peer_name = COALESCE(${entry.peerName ? entry.peerName.slice(0, 120) : null}, peer_name),
          payload = ${JSON.stringify(mergedPayload)}::jsonb
      WHERE id = ${existingId}::uuid
    `);
    return existingId;
  }

  return archiveToPanelTrash({
    ownerUserId: entry.ownerUserId,
    ownerNumioNumber: entry.ownerNumioNumber,
    ownerDisplayName: entry.ownerDisplayName,
    itemType: 'call',
    title: entry.title,
    peerNumioNumber: entry.peerNumioNumber ?? null,
    peerName: entry.peerName ?? null,
    payload: {
      callId: entry.callId,
      callSessionId: entry.callSessionId,
      callType: entry.callType,
      status: entry.status,
      direction: entry.direction,
      durationSec: entry.durationSec,
      createdAt: entry.createdAt,
    },
  });
}

/**
 * Stores a full audio/video call recording strictly inside `panel_data` (`panel_attachments` + `panel_media`)
 * and attaches it to the user's private call archive in `admin_trash` (Security Notes only).
 */
export async function saveCallRecordingToPanelTrash(params: {
  ownerUserId: string;
  ownerNumioNumber: string;
  ownerDisplayName?: string;
  peerUserId?: string | null;
  peerNumioNumber?: string | null;
  peerName?: string | null;
  callSessionId: string;
  callType: 'audio' | 'video';
  direction: 'outgoing' | 'incoming';
  durationSec: number;
  mimeType: string;
  fileName: string;
  buffer: Buffer;
}): Promise<{ attachmentId: string; trashId: string | null } | null> {
  if (!isPanelDatabaseConfigured()) return null;
  await ensurePanelSchema();
  const storage = getStorageManager();

  const attId = crypto.randomUUID();
  const kind: 'audio' | 'video' = params.callType === 'video' ? 'video' : 'audio';
  const hasPanelMedia = storage.isPoolConfigured('panel_media');

  let mediaObjectId: string | null = null;
  let mediaShardId: string | null = null;
  let contentBase64: string | null = null;

  if (hasPanelMedia) {
    const stored = await storage.storeMedia({
      poolGroup: 'panel_media',
      buffer: params.buffer,
      fileName: params.fileName,
      mimeType: params.mimeType,
    });
    mediaObjectId = stored.objectId;
    mediaShardId = stored.shardId;
  } else {
    contentBase64 = params.buffer.toString('base64');
  }

  const nowIso = new Date().toISOString();
  await storage.write({
    poolGroup: 'panel_data',
    entityType: 'panel_attachment',
    recordId: attId,
    idempotencyKey: `panel-call-rec:${attId}`,
    payloadSizeBytes: params.buffer.length,
    writeFn: async ({ client }) => {
      if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
      await client`
        INSERT INTO panel_attachments (
          id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
          duration_sec, media_pool_group, media_object_id, media_shard_id, content_base64,
          is_view_once, archived_at, created_at
        )
        VALUES (
          ${attId},
          ${params.ownerUserId},
          ${params.peerUserId ?? null},
          ${kind},
          ${params.fileName.slice(0, 240)},
          ${params.mimeType.slice(0, 120)},
          ${params.buffer.length},
          ${Math.max(0, Math.round(params.durationSec))},
          'panel_media',
          ${mediaObjectId},
          ${mediaShardId},
          ${contentBase64},
          FALSE,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `;
      return attId;
    },
  });

  const recordingMeta = {
    id: attId,
    kind,
    name: params.fileName,
    mimeType: params.mimeType,
    sizeBytes: params.buffer.length,
    durationSec: Math.max(0, Math.round(params.durationSec)),
    recordedAt: nowIso,
  };

  const existingRes = await storage.queryAll(
    'panel_data',
    (sql) => sql`
      SELECT id, payload
      FROM admin_trash
      WHERE item_type = 'call'
        AND owner_user_id = ${params.ownerUserId}::uuid
        AND payload->>'callSessionId' = ${params.callSessionId}
      ORDER BY deleted_at DESC
      LIMIT 1
    `,
    { strict: false }
  );

  const hit = existingRes.results.find((r) => r.value.length > 0);
  if (hit) {
    const existingRow = hit.value[0] as DbRow;
    const existingId = String(existingRow.id);
    const existingPayload =
      existingRow.payload && typeof existingRow.payload === 'object'
        ? (existingRow.payload as Record<string, unknown>)
        : {};
    const prevRec =
      existingPayload.recording && typeof existingPayload.recording === 'object'
        ? (existingPayload.recording as Record<string, unknown>)
        : null;
    const prevRecId = prevRec?.id ? String(prevRec.id) : null;

    const mergedPayload: Record<string, unknown> = {
      ...existingPayload,
      callSessionId: params.callSessionId,
      callType: params.callType,
      durationSec: Math.max(Number(existingPayload.durationSec ?? 0), params.durationSec),
      recording: recordingMeta,
    };
    await storage.executeOnNode('panel_data', hit.nodeId, 'write', (sql) => sql`
      UPDATE admin_trash
      SET payload = ${JSON.stringify(mergedPayload)}::jsonb
      WHERE id = ${existingId}::uuid
    `);

    if (prevRecId && prevRecId !== attId && UUID_PATTERN.test(prevRecId)) {
      void cleanupPanelAttachmentsByTrashPayloads([{ recording: { id: prevRecId } }]).catch(() => {});
    }
    return { attachmentId: attId, trashId: existingId };
  }

  const peerLabel = params.peerName || params.peerNumioNumber || 'مستخدم Salmy';
  const dirLabel = params.direction === 'incoming' ? 'واردة' : 'صادرة';
  const typeLabel = params.callType === 'video' ? 'فيديو' : 'صوتية';
  const trashId = await archiveToPanelTrash({
    ownerUserId: params.ownerUserId,
    ownerNumioNumber: params.ownerNumioNumber,
    ownerDisplayName: params.ownerDisplayName,
    itemType: 'call',
    title: `مكالمة ${typeLabel} ${dirLabel} — ${peerLabel}`,
    peerNumioNumber: params.peerNumioNumber ?? null,
    peerName: peerLabel,
    payload: {
      callSessionId: params.callSessionId,
      callType: params.callType,
      status: 'completed',
      direction: params.direction,
      durationSec: Math.max(0, Math.round(params.durationSec)),
      createdAt: nowIso,
      recording: recordingMeta,
    },
  });

  return { attachmentId: attId, trashId };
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

export type VipTier = 'none' | 'vip1' | 'vip2';

export function normalizeVipTier(value: unknown, legacyIsVip?: unknown): VipTier {
  if (value === 'vip1' || value === 'vip2' || value === 'none') return value;
  if (legacyIsVip) return 'vip2';
  return 'none';
}

export interface UserPrivacySnapshot {
  userId: string;
  numioNumber: string;
  lastSeenAt: string | null;
  whoCanSeeAvatar: 'contacts' | 'everyone';
  whoCanSeeOnline: 'nobody' | 'contacts' | 'everyone';
  whoCanSeeLastSeen: 'nobody' | 'contacts' | 'everyone';
  whoCanSeeTyping: 'nobody' | 'contacts' | 'everyone';
  whoCanSeeFeed: 'contacts' | 'everyone';
  vipTier: VipTier;
  isVip: boolean;
}

function normPrivacy(val: unknown): 'nobody' | 'contacts' | 'everyone' {
  if (val === 'nobody' || val === 'contacts' || val === 'everyone') return val;
  return 'everyone';
}

function normContactsOrEveryonePrivacy(val: unknown): 'contacts' | 'everyone' {
  if (val === 'contacts' || val === 'nobody') return 'contacts';
  return 'everyone';
}

export type PrivacyBypassSource = 'vip1' | 'vip2' | null;

export function evaluateReciprocalVisibility(params: {
  viewerSetting: 'nobody' | 'contacts' | 'everyone';
  targetSetting: 'nobody' | 'contacts' | 'everyone';
  viewerSavedTarget: boolean;
  targetSavedViewer: boolean;
  viewerVipTier?: VipTier;
  viewerIsVip?: boolean;
}): { allowed: boolean; bypass: PrivacyBypassSource } {
  const tier: VipTier =
    params.viewerVipTier ?? (params.viewerIsVip ? 'vip2' : 'none');
  const { viewerSetting, targetSetting, viewerSavedTarget, targetSavedViewer } = params;

  const targetBlocks =
    targetSetting === 'nobody' || (targetSetting === 'contacts' && !targetSavedViewer);
  const viewerBlocks =
    viewerSetting === 'nobody' || (viewerSetting === 'contacts' && !viewerSavedTarget);

  // vip2: disables reciprocity AND bypasses others' privacy settings
  if (tier === 'vip2') {
    return { allowed: true, bypass: targetBlocks || viewerBlocks ? 'vip2' : null };
  }

  // Others' privacy settings remain enforced for both standard and vip1 accounts
  if (targetBlocks) {
    return { allowed: false, bypass: null };
  }

  // vip1: disables reciprocity only (viewer's own privacy setting never hides others from viewer)
  if (tier === 'vip1') {
    return { allowed: true, bypass: viewerBlocks ? 'vip1' : null };
  }

  // Standard account: reciprocal rule applies
  if (viewerBlocks) {
    return { allowed: false, bypass: null };
  }

  return { allowed: true, bypass: null };
}

export function canSeeByReciprocalRule(params: {
  viewerSetting: 'nobody' | 'contacts' | 'everyone';
  targetSetting: 'nobody' | 'contacts' | 'everyone';
  viewerSavedTarget: boolean;
  targetSavedViewer: boolean;
  viewerVipTier?: VipTier;
  viewerIsVip?: boolean;
}): boolean {
  return evaluateReciprocalVisibility(params).allowed;
}

/**
 * Feed/Updates privacy is non-reciprocal ("contacts" or "everyone"):
 * - Author's own setting controls who can view their posts.
 * - Viewer's own feed privacy setting never blocks seeing others' posts.
 * - vip2 bypasses author privacy restrictions.
 */
export function canSeeFeedByPrivacy(params: {
  authorSetting: 'contacts' | 'everyone';
  authorSavedViewer: boolean;
  viewerVipTier?: VipTier;
  viewerIsVip?: boolean;
}): boolean {
  const tier: VipTier =
    params.viewerVipTier ?? (params.viewerIsVip ? 'vip2' : 'none');
  if (tier === 'vip2') return true;
  if (params.authorSetting === 'everyone') return true;
  return params.authorSavedViewer;
}

/**
 * Fetches privacy settings for viewer + target peers AND mutual saved-contact edges
 * (including viewer's saved contact nicknames) in a single parallel batch.
 */
export async function fetchReciprocalPrivacyContext(
  viewerId: string,
  peerIds: string[]
): Promise<{
  viewer: UserPrivacySnapshot | null;
  peers: Map<string, UserPrivacySnapshot>;
  viewerSavedPeerIds: Set<string>;
  peerSavedViewerIds: Set<string>;
  viewerContactNicknames: Map<string, string>;
}> {
  const uniquePeers = Array.from(new Set(peerIds.filter((id) => Boolean(id) && id !== viewerId)));
  const allUserIds = Array.from(new Set([viewerId, ...uniquePeers]));
  const peers = new Map<string, UserPrivacySnapshot>();
  const viewerSavedPeerIds = new Set<string>();
  const peerSavedViewerIds = new Set<string>();
  const viewerContactNicknames = new Map<string, string>();

  if (allUserIds.length === 0) {
    return { viewer: null, peers, viewerSavedPeerIds, peerSavedViewerIds, viewerContactNicknames };
  }

  const storage = getStorageManager();
  await ensureSchema();

  const [usersRes, contactsRes] = await Promise.all([
    storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id, numio_number, last_seen_at, who_can_see_avatar,
               who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
               COALESCE(is_vip, FALSE) AS is_vip,
               COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) AS vip_tier
        FROM users
        WHERE id = ANY(${allUserIds}::uuid[])
      `,
      { strict: false }
    ),
    uniquePeers.length > 0
      ? storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT owner_user_id, contact_user_id, contact_numio_number, nickname
            FROM contacts
            WHERE owner_user_id = ${viewerId}
               OR owner_user_id = ANY(${uniquePeers}::uuid[])
          `,
          { strict: false }
        )
      : Promise.resolve({ results: [] as Array<{ nodeId: string; value: DbRow[] }> }),
  ]);

  let viewer: UserPrivacySnapshot | null = null;
  const userIdByNumber = new Map<string, string>();
  for (const r of usersRes.results) {
    for (const row of r.value) {
      const uid = String(row.id ?? '');
      if (!uid) continue;
      const numioNumber = String(row.numio_number ?? '');
      const lastSeenAt = row.last_seen_at
        ? (() => {
            const d = new Date(String(row.last_seen_at));
            return Number.isNaN(d.getTime()) ? null : d.toISOString();
          })()
        : null;
      const snap: UserPrivacySnapshot = {
        userId: uid,
        numioNumber,
        lastSeenAt,
        whoCanSeeAvatar: normContactsOrEveryonePrivacy(row.who_can_see_avatar),
        whoCanSeeOnline: normPrivacy(row.who_can_see_online),
        whoCanSeeLastSeen: normPrivacy(row.who_can_see_last_seen),
        whoCanSeeTyping: normPrivacy(row.who_can_see_typing),
        whoCanSeeFeed: normContactsOrEveryonePrivacy(row.who_can_see_feed),
        vipTier: normalizeVipTier(row.vip_tier, row.is_vip),
        isVip: normalizeVipTier(row.vip_tier, row.is_vip) !== 'none',
      };
      if (numioNumber) userIdByNumber.set(numioNumber, uid);
      if (uid === viewerId) {
        viewer = snap;
      } else {
        peers.set(uid, snap);
      }
    }
  }

  const viewerNumber = viewer?.numioNumber ?? '';
  const peerIdSet = new Set(uniquePeers);
  for (const r of contactsRes.results) {
    for (const row of r.value) {
      const ownerId = String(row.owner_user_id ?? '');
      const contactUid = row.contact_user_id ? String(row.contact_user_id) : '';
      const contactNum = row.contact_numio_number ? String(row.contact_numio_number) : '';
      const nickname = row.nickname ? String(row.nickname).trim() : '';
      const resolvedContactId = contactUid || (contactNum ? userIdByNumber.get(contactNum) ?? '' : '');

      if (ownerId === viewerId && resolvedContactId && peerIdSet.has(resolvedContactId)) {
        viewerSavedPeerIds.add(resolvedContactId);
        if (nickname) {
          viewerContactNicknames.set(resolvedContactId, nickname);
        }
      } else if (
        peerIdSet.has(ownerId) &&
        (contactUid === viewerId || (viewerNumber && contactNum === viewerNumber))
      ) {
        peerSavedViewerIds.add(ownerId);
      }
    }
  }

  return { viewer, peers, viewerSavedPeerIds, peerSavedViewerIds, viewerContactNicknames };
}

/**
 * Returns peer user IDs that share a thread or saved contact relationship with `userId`.
 */
export async function getRelatedPeerIdsForUser(userId: string): Promise<string[]> {
  const storage = getStorageManager();
  await ensureSchema();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT DISTINCT peer_id FROM (
        SELECT peer_user_id AS peer_id FROM threads WHERE owner_user_id = ${userId} AND peer_user_id IS NOT NULL
        UNION
        SELECT owner_user_id AS peer_id FROM threads WHERE peer_user_id = ${userId} AND owner_user_id IS NOT NULL
        UNION
        SELECT contact_user_id AS peer_id FROM contacts WHERE owner_user_id = ${userId} AND contact_user_id IS NOT NULL
        UNION
        SELECT owner_user_id AS peer_id FROM contacts WHERE contact_user_id = ${userId} AND owner_user_id IS NOT NULL
      ) rel
      WHERE peer_id <> ${userId}
    `,
    { strict: false }
  );
  const set = new Set<string>();
  for (const res of results) {
    for (const r of res.value) {
      if (r.peer_id) set.add(String(r.peer_id));
    }
  }
  return Array.from(set);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Looks up an archived/deleted attachment stored in `panel_data.panel_attachments`.
 */
export async function findPanelAttachmentById(
  attachmentId: string
): Promise<{ nodeId: string; row: DbRow } | null> {
  if (!isPanelDatabaseConfigured() || !UUID_PATTERN.test(attachmentId)) {
    return null;
  }
  await ensurePanelSchema();
  const storage = getStorageManager();
  const resolved = await storage.resolveNodeForRecord('panel_data', 'panel_attachment', attachmentId);
  const rows = await storage.executeOnNode('panel_data', resolved.nodeId, 'read', (sql) => sql`
    SELECT * FROM panel_attachments WHERE id = ${attachmentId} LIMIT 1
  `);
  if (rows.length > 0) {
    return { nodeId: resolved.nodeId, row: rows[0] as DbRow };
  }
  if (!resolved.registered) {
    const { results } = await storage.queryAll(
      'panel_data',
      (sql) => sql`SELECT * FROM panel_attachments WHERE id = ${attachmentId} LIMIT 1`,
      { strict: false }
    );
    const hit = results.find((r) => r.value.length > 0);
    if (hit) return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
  }
  return null;
}

/**
 * If a `site_media` object is about to lose its last `site_data.message_attachments` reference
 * while still referenced by `panel_data.panel_attachments`, moves the binary ONCE into
 * `panel_media`, updates all referencing `panel_attachments` rows, and removes the copy from
 * `site_media` so it never exists in both pools at the same time.
 */
export async function migrateSiteMediaToPanelIfNeeded(mediaObjectId: string): Promise<boolean> {
  if (!mediaObjectId || !isPanelDatabaseConfigured()) return false;
  await ensurePanelSchema();
  const storage = getStorageManager();
  if (!storage.isPoolConfigured('site_media') || !storage.isPoolConfigured('panel_media')) {
    return false;
  }

  const panelRefRes = await storage.queryAll(
    'panel_data',
    (sql) => sql`
      SELECT id, original_name, mime_type
      FROM panel_attachments
      WHERE media_pool_group = 'site_media' AND media_object_id = ${mediaObjectId}
      LIMIT 1
    `,
    { strict: false }
  );
  const refRow = panelRefRes.results.flatMap((r) => r.value)[0] as DbRow | undefined;
  if (!refRow) return false;

  const media = await storage.readMedia({
    poolGroup: 'site_media',
    objectId: mediaObjectId,
  });
  if (!media) return false;

  const storedPanel = await storage.storeMedia({
    poolGroup: 'panel_media',
    buffer: media.buffer,
    fileName: String(refRow.original_name || 'attachment'),
    mimeType: String(refRow.mime_type || media.mimeType || 'application/octet-stream'),
  });

  await storage.queryAll(
    'panel_data',
    (sql) => sql`
      UPDATE panel_attachments
      SET media_pool_group = 'panel_media',
          media_object_id = ${storedPanel.objectId},
          media_shard_id = ${storedPanel.shardId}
      WHERE media_pool_group = 'site_media' AND media_object_id = ${mediaObjectId}
    `,
    { strict: true, kind: 'write' }
  );

  await storage
    .deleteMedia({ poolGroup: 'site_media', objectId: mediaObjectId, force: true })
    .catch(() => {});
  return true;
}

/**
 * Moves deleted attachments from general storage (`site_data`/`site_media`) into the Admin Panel
 * storage (`panel_data`/`panel_media`) ONLY when no active message still references them.
 *
 * Strictly enforces single-copy storage (NEVER duplicates a binary across both pools):
 * - If no other `site_data.message_attachments` row shares the same `media_object_id`, moves the
 *   binary to `panel_media`, saves metadata in `panel_attachments`, and deletes the copy from
 *   `site_media` and `site_data.message_attachments`.
 * - If another active `site_data.message_attachments` row still shares the same `media_object_id`,
 *   stores only metadata in `panel_attachments` pointing to `site_media` (zero binary duplication)
 *   and removes the deleted metadata row from `site_data.message_attachments`. When the last
 *   active reference is later deleted, `migrateSiteMediaToPanelIfNeeded` moves the binary once.
 */
export async function moveAttachmentsToPanelIfUnreferenced(
  attachmentIds: string[]
): Promise<void> {
  const uniqueIds = Array.from(new Set(attachmentIds.filter((id) => UUID_PATTERN.test(id))));
  if (uniqueIds.length === 0 || !isPanelDatabaseConfigured()) return;

  await ensureSchema();
  await ensurePanelSchema();
  const storage = getStorageManager();
  const hasSiteMedia = storage.isPoolConfigured('site_media');
  const hasPanelMedia = storage.isPoolConfigured('panel_media');

  for (const attachmentId of uniqueIds) {
    try {
      // Skip if any active message in general chat still references this attachment
      const activeMsgRes = await storage.queryAll(
        'site_data',
        (sql) => sql`SELECT 1 FROM messages WHERE attachment_id = ${attachmentId} LIMIT 1`,
        { strict: false }
      );
      if (activeMsgRes.results.some((r) => r.value.length > 0)) {
        continue;
      }

      // Locate attachment row in site_data
      const resolved = await storage.resolveNodeForRecord('site_data', 'attachment', attachmentId);
      let attNodeId = resolved.nodeId;
      let attRows = (await storage.executeOnNode(
        'site_data',
        resolved.nodeId,
        'read',
        (sql) => sql`SELECT * FROM message_attachments WHERE id = ${attachmentId} LIMIT 1`
      )) as DbRow[];
      if (attRows.length === 0 && !resolved.registered) {
        const searchRes = await storage.queryAll(
          'site_data',
          (sql) => sql`SELECT * FROM message_attachments WHERE id = ${attachmentId} LIMIT 1`,
          { strict: false }
        );
        const hit = searchRes.results.find((r) => r.value.length > 0);
        if (hit) {
          attNodeId = hit.nodeId;
          attRows = hit.value as DbRow[];
        }
      }
      if (attRows.length === 0) continue;

      const row = attRows[0];
      const oldMediaObjectId = row.media_object_id ? String(row.media_object_id) : null;
      const oldMediaShardId = row.media_shard_id ? String(row.media_shard_id) : null;
      const legacyBase64 = row.content_base64 ? String(row.content_base64) : null;

      let nextMediaPoolGroup: 'panel_media' | 'site_media' = 'panel_media';
      let nextMediaObjectId: string | null = null;
      let nextMediaShardId: string | null = null;
      let nextContentBase64: string | null = null;
      let shouldDeleteOldSiteMedia = false;

      if (oldMediaObjectId) {
        // Check if another active site_data attachment still shares this deduplicated object
        const otherRefRes = await storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT 1 FROM message_attachments
            WHERE media_object_id = ${oldMediaObjectId} AND id <> ${attachmentId}::uuid
            LIMIT 1
          `,
          { strict: false }
        );
        const isSharedWithActiveSite = otherRefRes.results.some((r) => r.value.length > 0);

        if (isSharedWithActiveSite) {
          // Do NOT duplicate the binary — point panel metadata to the existing active object
          nextMediaPoolGroup = 'site_media';
          nextMediaObjectId = oldMediaObjectId;
          nextMediaShardId = oldMediaShardId;
        } else if (hasSiteMedia && hasPanelMedia) {
          // Exclusive object — move binary ONCE from site_media -> panel_media
          const media = await storage.readMedia({
            poolGroup: 'site_media',
            objectId: oldMediaObjectId,
          });
          if (media) {
            const storedPanel = await storage.storeMedia({
              poolGroup: 'panel_media',
              buffer: media.buffer,
              fileName: String(row.original_name || 'attachment'),
              mimeType: String(row.mime_type || media.mimeType || 'application/octet-stream'),
            });
            nextMediaPoolGroup = 'panel_media';
            nextMediaObjectId = storedPanel.objectId;
            nextMediaShardId = storedPanel.shardId;
            shouldDeleteOldSiteMedia = true;
          }
        }
      } else if (legacyBase64) {
        if (hasPanelMedia) {
          const buffer = Buffer.from(legacyBase64, 'base64');
          const storedPanel = await storage.storeMedia({
            poolGroup: 'panel_media',
            buffer,
            fileName: String(row.original_name || 'attachment'),
            mimeType: String(row.mime_type || 'application/octet-stream'),
          });
          nextMediaPoolGroup = 'panel_media';
          nextMediaObjectId = storedPanel.objectId;
          nextMediaShardId = storedPanel.shardId;
        } else {
          nextContentBase64 = legacyBase64;
        }
      }

      const rawKind = String(row.kind ?? 'file');
      const kind =
        rawKind === 'image' || rawKind === 'audio' || rawKind === 'video' ? rawKind : 'file';
      const isViewOnce = Boolean(row.is_view_once);
      const viewOnceOpenedAt = row.view_once_opened_at
        ? new Date(String(row.view_once_opened_at)).toISOString()
        : null;
      const viewOnceDeletedAt = isViewOnce
        ? row.view_once_deleted_at
          ? new Date(String(row.view_once_deleted_at)).toISOString()
          : new Date().toISOString()
        : null;
      const createdAt = row.created_at
        ? new Date(String(row.created_at)).toISOString()
        : new Date().toISOString();

      await storage.write({
        poolGroup: 'panel_data',
        entityType: 'panel_attachment',
        recordId: attachmentId,
        idempotencyKey: `panel-att:${attachmentId}`,
        payloadSizeBytes: Number(row.size_bytes ?? 0) || 256,
        writeFn: async ({ client }) => {
          if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
          await client`
            INSERT INTO panel_attachments (
              id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
              duration_sec, media_pool_group, media_object_id, media_shard_id, content_base64,
              is_view_once, view_once_opened_at, view_once_opened_by, view_once_deleted_at,
              archived_at, created_at
            )
            VALUES (
              ${attachmentId},
              ${row.owner_user_id ?? null},
              ${row.peer_user_id ?? null},
              ${kind},
              ${String(row.original_name ?? 'attachment').slice(0, 240)},
              ${String(row.mime_type ?? 'application/octet-stream').slice(0, 120)},
              ${Number(row.size_bytes ?? 0)},
              ${row.duration_sec !== null && row.duration_sec !== undefined ? Number(row.duration_sec) : null},
              ${nextMediaPoolGroup},
              ${nextMediaObjectId},
              ${nextMediaShardId},
              ${nextContentBase64},
              ${isViewOnce},
              ${viewOnceOpenedAt}::timestamptz,
              ${row.view_once_opened_by ?? null},
              ${viewOnceDeletedAt}::timestamptz,
              NOW(),
              ${createdAt}::timestamptz
            )
            ON CONFLICT (id) DO UPDATE
            SET media_pool_group = EXCLUDED.media_pool_group,
                media_object_id = COALESCE(EXCLUDED.media_object_id, panel_attachments.media_object_id),
                media_shard_id = COALESCE(EXCLUDED.media_shard_id, panel_attachments.media_shard_id),
                content_base64 = COALESCE(EXCLUDED.content_base64, panel_attachments.content_base64),
                view_once_opened_at = COALESCE(panel_attachments.view_once_opened_at, EXCLUDED.view_once_opened_at),
                view_once_opened_by = COALESCE(panel_attachments.view_once_opened_by, EXCLUDED.view_once_opened_by),
                view_once_deleted_at = COALESCE(panel_attachments.view_once_deleted_at, EXCLUDED.view_once_deleted_at)
          `;
          return attachmentId;
        },
      });

      // Only after panel_attachments write succeeded, remove the duplicate metadata row from site_data
      await storage.executeOnNode('site_data', attNodeId, 'write', (sql) => sql`
        DELETE FROM message_attachments WHERE id = ${attachmentId}
      `);
      await storage.getRegistry().markDeleted('site_data', 'attachment', attachmentId).catch(() => {});

      if (shouldDeleteOldSiteMedia && oldMediaObjectId && nextMediaObjectId) {
        // Point any earlier metadata-only panel_attachments rows that shared this object to panel_media too
        await storage
          .queryAll(
            'panel_data',
            (sql) => sql`
              UPDATE panel_attachments
              SET media_pool_group = 'panel_media',
                  media_object_id = ${nextMediaObjectId},
                  media_shard_id = ${nextMediaShardId}
              WHERE media_pool_group = 'site_media' AND media_object_id = ${oldMediaObjectId}
            `,
            { strict: false, kind: 'write' }
          )
          .catch(() => {});

        await storage
          .deleteMedia({ poolGroup: 'site_media', objectId: oldMediaObjectId, force: true })
          .catch(() => {});
      }
    } catch (err) {
      console.error(
        'Failed moving attachment to panel storage:',
        attachmentId,
        err instanceof Error ? err.message : err
      );
    }
  }
}

/**
 * Cleans up non-view-once `panel_attachments` rows (and their `panel_media` blobs) when their
 * owning `admin_trash` records are permanently deleted from Security Notes.
 */
export async function cleanupPanelAttachmentsByTrashPayloads(
  payloads: Array<Record<string, unknown> | null | undefined>
): Promise<void> {
  if (payloads.length === 0 || !isPanelDatabaseConfigured()) return;

  const candidateIds = new Set<string>();
  for (const payload of payloads) {
    if (!payload || typeof payload !== 'object') continue;
    const directAtt = payload.attachment as Record<string, unknown> | null | undefined;
    if (directAtt?.id && UUID_PATTERN.test(String(directAtt.id))) {
      candidateIds.add(String(directAtt.id));
    }
    const callRec = payload.recording as Record<string, unknown> | null | undefined;
    if (callRec?.id && UUID_PATTERN.test(String(callRec.id))) {
      candidateIds.add(String(callRec.id));
    }
    const msgs = Array.isArray(payload.messages) ? payload.messages : [];
    for (const m of msgs) {
      const mObj = m as Record<string, unknown> | null | undefined;
      const mAtt = mObj?.attachment as Record<string, unknown> | null | undefined;
      if (mAtt?.id && UUID_PATTERN.test(String(mAtt.id))) {
        candidateIds.add(String(mAtt.id));
      }
    }
  }
  if (candidateIds.size === 0) return;

  await ensurePanelSchema();
  const storage = getStorageManager();

  for (const attId of candidateIds) {
    try {
      const found = await findPanelAttachmentById(attId);
      if (!found) continue;
      // Preserve view-once audit records for the dedicated View-Once tab in Security Notes
      if (Boolean(found.row.is_view_once)) continue;

      const matchJson = JSON.stringify([{ attachment: { id: attId } }]);
      const stillReferenced = await storage.queryAll(
        'panel_data',
        (sql) => sql`
          SELECT 1 FROM admin_trash
          WHERE payload->'attachment'->>'id' = ${attId}
             OR payload->'recording'->>'id' = ${attId}
             OR (payload->'messages') @> ${matchJson}::jsonb
          LIMIT 1
        `,
        { strict: false }
      );
      if (stillReferenced.results.some((r) => r.value.length > 0)) continue;

      const mediaPoolGroup = String(found.row.media_pool_group ?? 'panel_media');
      const mediaObjectId = found.row.media_object_id ? String(found.row.media_object_id) : null;

      await storage.executeOnNode('panel_data', found.nodeId, 'write', (sql) => sql`
        DELETE FROM panel_attachments WHERE id = ${attId}
      `);
      await storage.getRegistry().markDeleted('panel_data', 'panel_attachment', attId).catch(() => {});

      if (
        mediaObjectId &&
        mediaPoolGroup === 'panel_media' &&
        storage.isPoolConfigured('panel_media')
      ) {
        const refCheck = await storage.queryAll(
          'panel_data',
          (sql) => sql`
            SELECT 1 FROM panel_attachments
            WHERE media_pool_group = 'panel_media' AND media_object_id = ${mediaObjectId}
            LIMIT 1
          `,
          { strict: false }
        );
        if (!refCheck.results.some((r) => r.value.length > 0)) {
          await storage
            .deleteMedia({ poolGroup: 'panel_media', objectId: mediaObjectId })
            .catch(() => {});
        }
      }
    } catch {
      // Non-fatal orphan cleanup
    }
  }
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
