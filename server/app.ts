import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { CallMeta, RealtimeHub } from './realtimeTypes.ts';
import {
  buildAvatarUrl,
  createSession,
  formatBannedAccountError,
  hashPassword,
  isAdminNumber,
  normalizeAvatarPrivacy,
  normalizeCallPrivacy,
  normalizeFeedPrivacy,
  normalizeNumioNumber,
  normalizePrivacyAudience,
  requireAuth,
  revokeOtherUserSessions,
  mapUserRowToAuthenticatedUser,
  revokeSessionByHash,
  verifyPassword,
} from './auth.ts';
import {
  requireAdmin,
  revokeAdminSessionByHash,
} from './admin.ts';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from './totp.ts';
import {
  buildSafeContentDisposition,
  validateIncomingAttachment,
} from './attachments.ts';
import { ensureSessionVaultReady, mintPortalToken } from './sessionVault.ts';
import {
  activityHttpMiddleware,
  deleteSavedActivityLogs,
  emitUserActivity,
  fetchSavedActivityLogs,
  formatActivityEventsToTxt,
  isUserRecordingInBackground,
  listBackgroundActivityWatches,
  listSavedActivityLogsSummary,
  setBackgroundActivityWatch,
} from './activityMonitor.ts';
import {
  DEFAULT_ALLOWED_PREFIXES,
  DEFAULT_SITE_CONFIG,
  DatabaseConfigError,
  MISSING_PANEL_STORAGE_MESSAGE,
  MISSING_STORAGE_CONFIG_MESSAGE,
  ensurePanelSchema,
  ensureSchema,
  formatDatabaseError,
  generateUniqueNumioNumber,
  getAllowedPrefixes,
  getSiteConfig,
  getStorageManager,
  isDatabaseConfigured,
  isPanelDatabaseConfigured,
  matchesAllowedPrefix,
  sanitizePrefixes,
  sanitizeSiteConfig,
  saveAllowedPrefixes,
  saveSiteConfig,
  writeAdminAuditLog,
} from './db.ts';
import {
  getGroupMemberIds,
  getGroupMembership,
  performLeaveGroup,
  registerGroupRoutes,
  resolveDisplayLabel,
  type GroupRole,
} from './groups.ts';
import { registerFeedRoutes } from './feed.ts';
import { registerSupportRoutes } from './support.ts';
import { registerShardingAdminRoutes } from './sharding/index.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
import {
  archiveToPanelTrash,
  cleanupPanelAttachmentsByTrashPayloads,
  fetchUsersMapByIds,
  fetchUsersMapByNumbers,
  findNamedAccountByName,
  findPanelAttachmentById,
  findThreadById,
  findUserByEmail,
  findUserById,
  findUserByNumioNumber,
  getRelatedPeerIdsForUser,
  getStorageUnavailableMessage,
  isBlockedBetween,
  migrateSiteMediaToPanelIfNeeded,
  moveAttachmentsToPanelIfUnreferenced,
  normalizeVipTier,
  saveCallRecordingToPanelTrash,
  type DbRow,
  type VipTier,
} from './storageRepo.ts';

const numioNumberSchema = z
  .string()
  .transform(normalizeNumioNumber)
  .refine((val) => /^\d{11}$/.test(val), 'رقم Salmy يجب أن يتكون من 11 رقماً.');

const accountNumberSchema = z
  .string()
  .transform(normalizeNumioNumber)
  .refine(
    (val) => /^\d{1,20}$/.test(val),
    'يجب إدخال أرقام فقط (0-9) بطول خانة واحدة على الأقل.'
  );

const adminPrefixesSchema = z.object({
  prefixes: z
    .array(
      z
        .string()
        .trim()
        .regex(
          /^\d{1,3}$/,
          'كل بادئة يجب أن تتكون من خانة واحدة إلى 3 خانات فقط (مثال: 5 أو 01 أو 550).'
        )
    )
    .min(1, 'يجب تحديد بادئة واحدة مسموحة على الأقل.')
    .max(50, 'الحد الأقصى هو 50 بادئة مسموحة.'),
});

const signupSchema = z.object({
  numioNumber: numioNumberSchema,
  password: z
    .string()
    .min(6, 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.')
    .max(128)
    .optional(),
  email: z
    .string()
    .trim()
    .email('يرجى إدخال بريد إلكتروني صحيح.')
    .max(120)
    .optional(),
});

const loginSchema = z.object({
  numioNumber: accountNumberSchema,
  password: z.string().min(1, 'يرجى إدخال كلمة المرور.').max(128),
  totpCode: z.string().max(16).optional(),
});

const totpCodeSchema = z.object({
  code: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^\d{6}$/.test(v), 'أدخل رمز المصادقة الثنائية المكون من 6 أرقام.'),
});

const updateAccountSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(2, 'الاسم يجب أن يتكون من حرفين على الأقل.')
      .max(50, 'الاسم طويل جداً.')
      .optional(),
    password: z
      .string()
      .min(6, 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.')
      .max(128)
      .optional(),
    email: z
      .string()
      .trim()
      .email('يرجى إدخال بريد إلكتروني صحيح.')
      .max(120)
      .optional(),
    whoCanCall: z.enum(['nobody', 'contacts', 'everyone']).optional(),
    whoCanSeeAvatar: z.enum(['contacts', 'everyone']).optional(),
    whoCanSeeOnline: z.enum(['nobody', 'contacts', 'everyone']).optional(),
    whoCanSeeLastSeen: z.enum(['nobody', 'contacts', 'everyone']).optional(),
    whoCanSeeTyping: z.enum(['nobody', 'contacts', 'everyone']).optional(),
    whoCanSeeFeed: z.enum(['contacts', 'everyone']).optional(),
  })
  .refine(
    (data) =>
      Boolean(
        data.displayName ||
          data.password ||
          data.email ||
          data.whoCanCall ||
          data.whoCanSeeAvatar ||
          data.whoCanSeeOnline ||
          data.whoCanSeeLastSeen ||
          data.whoCanSeeTyping ||
          data.whoCanSeeFeed
      ),
    'يرجى إدخال قيمة واحدة على الأقل للتحديث.'
  );

const MAX_AVATAR_BYTES = 3 * 1024 * 1024; // 3 MB
const ALLOWED_AVATAR_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const avatarUploadSchema = z.object({
  mimeType: z.string().trim().min(1).max(64),
  dataBase64: z.string().min(16).max(5_200_000),
});

const createContactSchema = z
  .object({
    numioNumber: z.string().trim().max(24).optional(),
    identifier: z.string().trim().max(60).optional(),
    nickname: z.string().trim().max(50, 'الاسم طويل جداً.').optional(),
  })
  .refine(
    (data) => Boolean((data.numioNumber && data.numioNumber.trim()) || (data.identifier && data.identifier.trim())),
    'أدخل رقم Salmy أو اسم الحساب.'
  );

const directThreadSchema = z.object({
  numioNumber: accountNumberSchema,
  ensureThread: z.boolean().optional(),
});

const createMessageSchema = z.object({
  text: z.string().trim().min(1, 'لا يمكن إرسال رسالة فارغة.').max(1000, 'الرسالة طويلة جداً.'),
});

const createAttachmentSchema = z.object({
  kind: z.enum(['image', 'file', 'audio', 'video']),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(120).default(''),
  dataBase64: z.string().min(4).max(9_500_000),
  caption: z.string().trim().max(500, 'التعليق طويل جداً.').optional(),
  durationSec: z.number().finite().min(0).max(3600).optional(),
  viewOnce: z.boolean().optional(),
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatMessageTime(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '00:00';
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function handleDbError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof DatabaseConfigError) {
    res.status(503).json({ error: err.message || MISSING_STORAGE_CONFIG_MESSAGE });
    return;
  }
  if (err instanceof ShardUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  const info = formatDatabaseError(err);
  if (info.code === '23505' || info.causeCode === '23505') {
    res.status(409).json({ error: 'هذه البيانات مستخدمة مسبقاً لحساب آخر.' });
    return;
  }
  console.error('Database route error:', JSON.stringify(info));
  res.status(500).json({ error: fallbackMessage });
}

async function fetchAttachmentMetaMap(attachmentIds: string[]): Promise<Map<string, DbRow>> {
  const unique = Array.from(new Set(attachmentIds.filter((id) => Boolean(id) && UUID_REGEX.test(id))));
  const map = new Map<string, DbRow>();
  if (unique.length === 0) return map;
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes, duration_sec,
             media_object_id, media_shard_id, is_view_once, view_once_opened_at, view_once_opened_by,
             view_once_deleted_at, created_at
      FROM message_attachments
      WHERE id = ANY(${unique}::uuid[])
    `,
    { strict: false }
  );
  for (const r of results) {
    for (const row of r.value) {
      map.set(String(row.id), row as DbRow);
    }
  }
  return map;
}

async function fetchUserContactsMap(ownerUserId: string): Promise<Map<string, string>> {
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT contact_numio_number, nickname
      FROM contacts
      WHERE owner_user_id = ${ownerUserId}
    `,
    { strict: false }
  );
  const map = new Map<string, string>();
  for (const r of results) {
    for (const row of r.value) {
      if (row.contact_numio_number) {
        map.set(String(row.contact_numio_number), String(row.nickname ?? '').trim());
      }
    }
  }
  return map;
}

async function findAttachmentById(attachmentId: string): Promise<{ nodeId: string; row: DbRow } | null> {
  const storage = getStorageManager();
  await ensureSchema();
  const resolved = await storage.resolveNodeForRecord('site_data', 'attachment', attachmentId);
  const rows = await storage.executeOnNode('site_data', resolved.nodeId, 'read', (sql) => sql`
    SELECT * FROM message_attachments WHERE id = ${attachmentId} LIMIT 1
  `);
  if (rows.length > 0) {
    return { nodeId: resolved.nodeId, row: rows[0] as DbRow };
  }
  if (!resolved.registered) {
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`SELECT * FROM message_attachments WHERE id = ${attachmentId} LIMIT 1`,
      { strict: true }
    );
    const hit = results.find((r) => r.value.length > 0);
    if (hit) return { nodeId: hit.nodeId, row: hit.value[0] as DbRow };
  }
  return null;
}

async function ensureDirectThread(params: {
  threadId: string;
  ownerUserId: string;
  peerUserId: string | null;
  peerNumioNumber: string;
  name: string;
  initials: string;
  subtitle: string;
  updateOnConflict?: boolean;
}): Promise<{ nodeId: string }> {
  const storage = getStorageManager();
  const existing = await findThreadById(params.threadId);
  if (existing) {
    if (params.updateOnConflict) {
      await storage.executeOnNode('site_data', existing.nodeId, 'write', (sql) => sql`
        UPDATE threads
        SET name = ${params.name},
            initials = ${params.initials},
            subtitle = ${params.subtitle},
            peer_user_id = COALESCE(${params.peerUserId}, peer_user_id)
        WHERE id = ${params.threadId}
      `);
    }
    return { nodeId: existing.nodeId };
  }
  const written = await storage.write({
    poolGroup: 'site_data',
    entityType: 'thread',
    recordId: params.threadId,
    idempotencyKey: `thread:${params.threadId}`,
    payloadSizeBytes: 256,
    writeFn: async ({ client }) => {
      if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
      await client`
        INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
        VALUES (${params.threadId}, ${params.ownerUserId}, ${params.peerUserId}, ${params.peerNumioNumber}, ${params.name}, ${params.initials}, '', ${params.subtitle}, 0)
        ON CONFLICT (id) DO NOTHING
      `;
      return params.threadId;
    },
  });
  return { nodeId: written.shardId };
}

function getSafePgCode(err: unknown): string {
  const info = formatDatabaseError(err);
  return info.code ?? info.causeCode ?? '';
}

interface ThreadRow {
  id: string;
  name: string;
  initials: string;
  avatar: string;
  subtitle: string;
  peer_user_id: string | null;
  peer_numio_number: string | null;
  peer_is_named?: boolean;
  peer_is_verified?: boolean;
  pinned_message_id: string | null;
  sort_order: number;
}

interface MessageAttachmentMeta {
  id: string;
  kind: 'image' | 'file' | 'audio' | 'video';
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  url: string;
  isViewOnce?: boolean;
  viewOnceOpened?: boolean;
  viewOnceOpenedAt?: string | null;
}

function buildMessageAttachmentMeta(id: string, attRow: DbRow): MessageAttachmentMeta {
  const rawKind = String(attRow.kind);
  const kind: MessageAttachmentMeta['kind'] =
    rawKind === 'image' || rawKind === 'audio' || rawKind === 'video' ? rawKind : 'file';
  const isViewOnce = Boolean(attRow.is_view_once);
  const openedAtRaw = attRow.view_once_opened_at;
  const viewOnceOpenedAt = openedAtRaw
    ? openedAtRaw instanceof Date
      ? openedAtRaw.toISOString()
      : String(openedAtRaw)
    : null;
  return {
    id,
    kind,
    name: String(attRow.original_name),
    mimeType: String(attRow.mime_type),
    sizeBytes: Number(attRow.size_bytes ?? 0),
    durationSec:
      attRow.duration_sec !== null && attRow.duration_sec !== undefined
        ? Number(attRow.duration_sec)
        : null,
    url: `/api/attachments/${id}`,
    isViewOnce,
    viewOnceOpened: isViewOnce ? Boolean(viewOnceOpenedAt) : false,
    viewOnceOpenedAt,
  };
}

async function markViewOnceAttachmentsDeleted(attachmentIds: string[]): Promise<void> {
  const unique = Array.from(new Set(attachmentIds.filter((id) => UUID_REGEX.test(id))));
  if (unique.length === 0) return;
  const storage = getStorageManager();
  await storage
    .queryAll(
      'site_data',
      (sql) => sql`
        UPDATE message_attachments
        SET view_once_deleted_at = COALESCE(view_once_deleted_at, NOW())
        WHERE id = ANY(${unique}::uuid[]) AND is_view_once = TRUE
      `,
      { strict: false, kind: 'write' }
    )
    .catch(() => {});
}

interface MessageRow {
  id: string;
  thread_id: string;
  sender: string;
  body: string;
  is_read: boolean;
  deleted_for_all: boolean;
  created_at: string | Date;
  attachment_id: string | null;
  att_kind: string | null;
  att_name: string | null;
  att_mime: string | null;
  att_size: number | null;
  att_duration: number | null;
  call_meta: unknown;
}

function parseCallMeta(raw: unknown): CallMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const callType = obj.callType === 'video' ? 'video' : obj.callType === 'audio' ? 'audio' : null;
  const status =
    obj.status === 'completed' ||
    obj.status === 'missed' ||
    obj.status === 'declined' ||
    obj.status === 'cancelled' ||
    obj.status === 'busy'
      ? obj.status
      : null;
  const direction =
    obj.direction === 'outgoing' || obj.direction === 'incoming' ? obj.direction : null;
  const durationSec =
    typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec)
      ? Math.max(0, Math.round(obj.durationSec))
      : 0;
  if (!callType || !status || !direction) return null;
  return { callType, status, direction, durationSec };
}

type AdminTrashItemType = 'message' | 'thread' | 'call';

function toIsoTimestamp(value: unknown): string {
  const d = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function buildTrashMessageTitle(input: {
  body: string;
  attKind?: string | null;
  attName?: string | null;
  callMeta?: CallMeta | null;
}): string {
  const trimmed = input.body.trim();
  if (trimmed) {
    return trimmed.length > 90 ? `${trimmed.slice(0, 90)}…` : trimmed;
  }
  if (input.attKind) {
    if (input.attKind === 'image') return `صورة${input.attName ? `: ${input.attName}` : ''}`;
    if (input.attKind === 'audio') return 'رسالة صوتية';
    return `ملف${input.attName ? `: ${input.attName}` : ''}`;
  }
  if (input.callMeta) {
    return input.callMeta.callType === 'video' ? 'مكالمة فيديو' : 'مكالمة صوتية';
  }
  return 'رسالة';
}

function buildCallTrashTitle(callType: 'audio' | 'video', direction: 'outgoing' | 'incoming', peerLabel: string): string {
  const typeLabel = callType === 'video' ? 'مكالمة فيديو' : 'مكالمة صوتية';
  const dirLabel = direction === 'outgoing' ? 'صادرة' : 'واردة';
  return peerLabel ? `${typeLabel} ${dirLabel} — ${peerLabel}` : `${typeLabel} ${dirLabel}`;
}

async function resolveVisibleAvatarUrlMap(
  viewerUserId: string,
  viewerNumioNumber: string | null | undefined,
  peerRows: Iterable<DbRow>
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const contactsCheckIds: string[] = [];
  const candidateRows = new Map<string, DbRow>();

  for (const row of peerRows) {
    const id = row?.id ? String(row.id) : '';
    if (!id || candidateRows.has(id)) continue;
    candidateRows.set(id, row);

    const url = buildAvatarUrl(id, row.avatar_version);
    if (!url) {
      result.set(id, null);
      continue;
    }
    if (id === viewerUserId) {
      result.set(id, url);
      continue;
    }
    const privacy = normalizeAvatarPrivacy(row.who_can_see_avatar);
    if (privacy === 'everyone') {
      result.set(id, url);
    } else {
      contactsCheckIds.push(id);
    }
  }

  const validContactsCheckIds = contactsCheckIds.filter((id) => UUID_REGEX.test(id));
  if (validContactsCheckIds.length > 0 && viewerNumioNumber && UUID_REGEX.test(viewerUserId)) {
    try {
      const storage = getStorageManager();
      const [viewerRes, contactsRes] = await Promise.all([
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT COALESCE(is_vip, FALSE) AS is_vip,
                   COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) AS vip_tier
            FROM users
            WHERE id = ${viewerUserId}
            LIMIT 1
          `,
          { strict: false }
        ),
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT DISTINCT owner_user_id
            FROM contacts
            WHERE owner_user_id = ANY(${validContactsCheckIds}::uuid[])
              AND contact_numio_number = ${viewerNumioNumber}
          `,
          { strict: false }
        ),
      ]);
      const viewerHit = viewerRes.results.find((r) => r.value.length > 0)?.value[0];
      const viewerVipTier = viewerHit
        ? normalizeVipTier(viewerHit.vip_tier, viewerHit.is_vip)
        : 'none';
      if (viewerVipTier === 'vip2') {
        for (const id of contactsCheckIds) {
          const peerRow = candidateRows.get(id);
          result.set(id, peerRow ? buildAvatarUrl(id, peerRow.avatar_version) : null);
        }
        return result;
      }

      const allowedOwners = new Set<string>();
      for (const r of contactsRes.results) {
        for (const row of r.value) {
          if (row.owner_user_id) allowedOwners.add(String(row.owner_user_id));
        }
      }
      for (const id of contactsCheckIds) {
        const peerRow = candidateRows.get(id);
        result.set(
          id,
          allowedOwners.has(id) && peerRow ? buildAvatarUrl(id, peerRow.avatar_version) : null
        );
      }
    } catch {
      for (const id of contactsCheckIds) {
        result.set(id, null);
      }
    }
  } else {
    for (const id of contactsCheckIds) {
      result.set(id, null);
    }
  }

  return result;
}

async function canViewerSeeUserAvatar(
  viewerUserId: string,
  viewerNumioNumber: string | null | undefined,
  targetRow: DbRow
): Promise<boolean> {
  const targetId = targetRow.id ? String(targetRow.id) : '';
  if (!targetId) return false;
  if (Number(targetRow.avatar_version ?? 0) <= 0) return false;
  if (targetId === viewerUserId) return true;
  const privacy = normalizeAvatarPrivacy(targetRow.who_can_see_avatar);
  if (privacy === 'everyone') return true;
  if (!viewerNumioNumber) return false;

  const storage = getStorageManager();
  const [viewerRes, check] = await Promise.all([
    storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT COALESCE(is_vip, FALSE) AS is_vip,
               COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) AS vip_tier
        FROM users
        WHERE id = ${viewerUserId}
        LIMIT 1
      `,
      { strict: false }
    ),
    storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT 1
        FROM contacts
        WHERE owner_user_id = ${targetId}
          AND contact_numio_number = ${viewerNumioNumber}
        LIMIT 1
      `,
      { strict: false }
    ),
  ]);
  const viewerHit = viewerRes.results.find((r) => r.value.length > 0)?.value[0];
  if (viewerHit && normalizeVipTier(viewerHit.vip_tier, viewerHit.is_vip) === 'vip2') {
    return true;
  }
  return check.results.some((r) => r.value.length > 0);
}

async function fetchThreadsWithMessages(
  ownerUserId: string | null,
  ownerNumioNumber?: string | null
) {
  if (ownerUserId === null) {
    return [];
  }
  await ensureSchema();
  const storage = getStorageManager();

  const [directQuery, groupQuery, contactsMap] = await Promise.all([
    storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id, name, initials, avatar, subtitle, peer_user_id, peer_numio_number,
               pinned_message_id, sort_order, created_at
        FROM threads
        WHERE owner_user_id = ${ownerUserId}
          AND COALESCE(is_group, FALSE) = FALSE
        ORDER BY sort_order ASC, created_at DESC
      `,
      { strict: false }
    ),
    storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT t.id, t.name, t.initials, t.avatar,
               COALESCE(t.group_description, '') AS group_description,
               t.group_invite_code, t.group_owner_id, t.pinned_message_id, t.created_at,
               gm.role AS my_role, gm.last_read_at,
               (SELECT COUNT(*)::int FROM group_members gm2 WHERE gm2.group_id = t.id) AS member_count
        FROM threads t
        INNER JOIN group_members gm
          ON gm.group_id = t.id
         AND gm.user_id = ${ownerUserId}
        WHERE COALESCE(t.is_group, FALSE) = TRUE
        ORDER BY t.created_at DESC
      `,
      { strict: false }
    ),
    fetchUserContactsMap(ownerUserId),
  ]);

  const threadEntries: Array<{ nodeId: string; row: DbRow }> = [];
  const seenThreads = new Set<string>();
  for (const r of directQuery.results) {
    for (const row of r.value) {
      const id = String(row.id);
      if (seenThreads.has(id)) continue;
      seenThreads.add(id);
      threadEntries.push({ nodeId: r.nodeId, row: row as DbRow });
    }
  }

  const groupEntries: Array<{ nodeId: string; row: DbRow }> = [];
  const seenGroups = new Set<string>();
  for (const r of groupQuery.results) {
    for (const row of r.value) {
      const id = String(row.id);
      if (seenGroups.has(id)) continue;
      seenGroups.add(id);
      groupEntries.push({ nodeId: r.nodeId, row: row as DbRow });
    }
  }

  if (threadEntries.length === 0 && groupEntries.length === 0) {
    return [];
  }

  const peerNumbers = threadEntries
    .map((e) => (e.row.peer_numio_number ? String(e.row.peer_numio_number) : ''))
    .filter(Boolean);
  const peersByNumber = await fetchUsersMapByNumbers(peerNumbers);
  const visibleAvatarMap = await resolveVisibleAvatarUrlMap(
    ownerUserId,
    ownerNumioNumber,
    peersByNumber.values()
  );

  const mapped: Array<{
    id: string;
    name: string;
    initials: string;
    avatar: string;
    avatarUrl?: string | null;
    subtitle: string;
    peerUserId: string | null;
    peerNumioNumber: string | null;
    isNamedAccount: boolean;
    isVerified: boolean;
    isGroup: boolean;
    groupInviteCode: string | null;
    groupOwnerId: string | null;
    groupDescription: string;
    myGroupRole: GroupRole | null;
    memberCount: number;
    pinnedMessageId: string | null;
    unreadCount: number;
    messages: Array<{
      id: string;
      sender: 'me' | 'them';
      text: string;
      time: string;
      read: boolean;
      deletedForAll: boolean;
      createdAt: string;
      attachment: MessageAttachmentMeta | null;
      callMeta: CallMeta | null;
      senderUserId?: string | null;
      senderNumioNumber?: string | null;
      senderName?: string | null;
      senderIsVerified?: boolean;
      isSystem?: boolean;
    }>;
    lastTs: number;
  }> = [];

  if (threadEntries.length > 0) {
    const byNode = new Map<string, string[]>();
    for (const entry of threadEntries) {
      const list = byNode.get(entry.nodeId) ?? [];
      list.push(String(entry.row.id));
      byNode.set(entry.nodeId, list);
    }

    const allMessageRows: DbRow[] = [];
    const seenMessageIds = new Set<string>();
    const pushMessageRows = (rows: readonly unknown[]) => {
      for (const r of rows) {
        const row = r as DbRow;
        const mid = String(row.id ?? '');
        if (mid && seenMessageIds.has(mid)) continue;
        if (mid) seenMessageIds.add(mid);
        allMessageRows.push(row);
      }
    };

    await Promise.all(
      Array.from(byNode.entries()).map(async ([nodeId, threadIds]) => {
        try {
          const rows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
            SELECT id, thread_id, sender, body, is_read, deleted_for_all, created_at,
                   attachment_id, call_meta
            FROM messages
            WHERE thread_id = ANY(${threadIds}::text[])
            ORDER BY created_at ASC
          `);
          pushMessageRows(rows);
        } catch (nodeErr) {
          console.warn(
            `[threads] Node ${nodeId} direct message read failed, falling back across shards:`,
            formatDatabaseError(nodeErr).message
          );
          try {
            const fallback = await storage.queryAll(
              'site_data',
              (sql) => sql`
                SELECT id, thread_id, sender, body, is_read, deleted_for_all, created_at,
                       attachment_id, call_meta
                FROM messages
                WHERE thread_id = ANY(${threadIds}::text[])
                ORDER BY created_at ASC
              `,
              { strict: false }
            );
            for (const rs of fallback.results) {
              pushMessageRows(rs.value);
            }
          } catch (fallbackErr) {
            console.warn(
              `[threads] Fallback direct message read skipped for ${nodeId}:`,
              formatDatabaseError(fallbackErr).message
            );
          }
        }
      })
    );

    const attIds = allMessageRows
      .map((r) => (r.attachment_id ? String(r.attachment_id) : ''))
      .filter(Boolean);
    const attMap = await fetchAttachmentMetaMap(attIds);

    const messagesByThread = new Map<
      string,
      Array<{
        id: string;
        sender: 'me' | 'them';
        text: string;
        time: string;
        read: boolean;
        deletedForAll: boolean;
        createdAt: string;
        attachment: MessageAttachmentMeta | null;
        callMeta: CallMeta | null;
      }>
    >();

    allMessageRows.sort(
      (a, b) => new Date(String(a.created_at)).getTime() - new Date(String(b.created_at)).getTime()
    );

    for (const row of allMessageRows) {
      const tid = String(row.thread_id);
      const list = messagesByThread.get(tid) ?? [];
      const createdAtDate =
        row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
      const deletedForAll = Boolean(row.deleted_for_all);
      const attRow = !deletedForAll && row.attachment_id ? attMap.get(String(row.attachment_id)) : undefined;
      const attachment: MessageAttachmentMeta | null =
        attRow && attRow.kind && attRow.original_name && attRow.mime_type
          ? buildMessageAttachmentMeta(String(row.attachment_id), attRow)
          : null;
      const callMeta = !deletedForAll ? parseCallMeta(row.call_meta) : null;
      list.push({
        id: String(row.id),
        sender: row.sender === 'me' ? 'me' : 'them',
        text: deletedForAll ? '' : String(row.body ?? ''),
        time: formatMessageTime(createdAtDate),
        read: Boolean(row.is_read),
        deletedForAll,
        createdAt: Number.isNaN(createdAtDate.getTime())
          ? new Date().toISOString()
          : createdAtDate.toISOString(),
        attachment,
        callMeta,
      });
      messagesByThread.set(tid, list);
    }

    for (const { row: thread } of threadEntries) {
      const messages = messagesByThread.get(String(thread.id)) ?? [];
      const peerNum = thread.peer_numio_number ? String(thread.peer_numio_number) : null;
      const peerUser = peerNum ? peersByNumber.get(peerNum) : undefined;
      const peerIsNamed = Boolean(peerUser?.is_named_account);
      const peerDisplayName = peerUser?.display_name ? String(peerUser.display_name).trim() : '';
      const contactNick = peerNum ? (contactsMap.get(peerNum) ?? '') : '';
      const resolvedName =
        peerNum && peerIsNamed
          ? peerDisplayName || peerNum
          : peerNum
            ? contactNick || peerNum
            : String(thread.name ?? '');
      const resolvedSubtitle =
        peerNum && peerIsNamed ? 'حساب بالاسم' : String(thread.subtitle ?? '');
      const peerUserId = thread.peer_user_id
        ? String(thread.peer_user_id)
        : peerUser?.id
          ? String(peerUser.id)
          : null;
      const rawPinnedId = thread.pinned_message_id ? String(thread.pinned_message_id) : null;
      const pinnedMessageId =
        rawPinnedId && messages.some((m) => m.id === rawPinnedId && !m.deletedForAll)
          ? rawPinnedId
          : null;
      const resolvedInitials =
        peerNum && resolvedName === peerNum
          ? 'N'
          : peerNum
            ? resolvedName.trim().slice(0, 1) || 'N'
            : String(thread.initials ?? 'N');
      const unreadCount = messages.reduce(
        (acc, m) => (m.sender === 'them' && !m.read && !m.deletedForAll ? acc + 1 : acc),
        0
      );
      mapped.push({
        id: String(thread.id),
        name: resolvedName,
        initials: resolvedInitials,
        avatar: String(thread.avatar ?? ''),
        avatarUrl: peerUserId ? (visibleAvatarMap.get(peerUserId) ?? null) : null,
        subtitle: resolvedSubtitle,
        peerUserId,
        peerNumioNumber: peerNum,
        isNamedAccount: peerIsNamed,
        isVerified: Boolean(peerUser?.is_verified),
        isGroup: false,
        groupInviteCode: null,
        groupOwnerId: null,
        groupDescription: '',
        myGroupRole: null,
        memberCount: 0,
        pinnedMessageId,
        unreadCount,
        messages,
        lastTs: messages.length > 0 ? new Date(messages[messages.length - 1].createdAt).getTime() : 0,
      });
    }
  }

  if (groupEntries.length > 0) {
    const byNode = new Map<string, string[]>();
    for (const entry of groupEntries) {
      const list = byNode.get(entry.nodeId) ?? [];
      list.push(String(entry.row.id));
      byNode.set(entry.nodeId, list);
    }

    const groupMsgRows: DbRow[] = [];
    const seenGroupMessageIds = new Set<string>();
    const pushGroupMessageRows = (rows: readonly unknown[]) => {
      for (const r of rows) {
        const row = r as DbRow;
        const mid = String(row.id ?? '');
        if (mid && seenGroupMessageIds.has(mid)) continue;
        if (mid) seenGroupMessageIds.add(mid);
        groupMsgRows.push(row);
      }
    };

    await Promise.all(
      Array.from(byNode.entries()).map(async ([nodeId, groupIds]) => {
        try {
          const rows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
            SELECT m.id, m.thread_id, m.sender_user_id, m.body, m.is_read, m.deleted_for_all,
                   COALESCE(m.is_system, FALSE) AS is_system,
                   m.created_at, m.attachment_id
            FROM messages m
            WHERE m.thread_id = ANY(${groupIds}::text[])
              AND NOT EXISTS (
                SELECT 1 FROM group_message_deletions d
                WHERE d.message_id = m.id AND d.user_id = ${ownerUserId}
              )
            ORDER BY m.created_at ASC
          `);
          pushGroupMessageRows(rows);
        } catch (nodeErr) {
          console.warn(
            `[threads] Node ${nodeId} group message read failed, falling back across shards:`,
            formatDatabaseError(nodeErr).message
          );
          try {
            const fallback = await storage.queryAll(
              'site_data',
              (sql) => sql`
                SELECT m.id, m.thread_id, m.sender_user_id, m.body, m.is_read, m.deleted_for_all,
                       COALESCE(m.is_system, FALSE) AS is_system,
                       m.created_at, m.attachment_id
                FROM messages m
                WHERE m.thread_id = ANY(${groupIds}::text[])
                  AND NOT EXISTS (
                    SELECT 1 FROM group_message_deletions d
                    WHERE d.message_id = m.id AND d.user_id = ${ownerUserId}
                  )
                ORDER BY m.created_at ASC
              `,
              { strict: false }
            );
            for (const rs of fallback.results) {
              pushGroupMessageRows(rs.value);
            }
          } catch (fallbackErr) {
            console.warn(
              `[threads] Fallback group message read skipped for ${nodeId}:`,
              formatDatabaseError(fallbackErr).message
            );
          }
        }
      })
    );

    const senderIds = groupMsgRows
      .map((r) => (r.sender_user_id ? String(r.sender_user_id) : ''))
      .filter(Boolean);
    const attIds = groupMsgRows
      .map((r) => (r.attachment_id ? String(r.attachment_id) : ''))
      .filter(Boolean);
    const [sendersMap, attMap] = await Promise.all([
      fetchUsersMapByIds(senderIds),
      fetchAttachmentMetaMap(attIds),
    ]);

    groupMsgRows.sort(
      (a, b) => new Date(String(a.created_at)).getTime() - new Date(String(b.created_at)).getTime()
    );

    const msgsByGroup = new Map<string, Array<(typeof mapped)[number]['messages'][number]>>();
    for (const row of groupMsgRows) {
      const tid = String(row.thread_id);
      const list = msgsByGroup.get(tid) ?? [];
      const createdAtDate =
        row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
      const deletedForAll = Boolean(row.deleted_for_all);
      const isSystem = Boolean(row.is_system);
      const senderUserId = row.sender_user_id ? String(row.sender_user_id) : null;
      const isMe = !isSystem && senderUserId === ownerUserId;
      const senderUser = senderUserId ? sendersMap.get(senderUserId) : undefined;
      const senderNum = senderUser?.numio_number ? String(senderUser.numio_number) : '';
      const senderName = resolveDisplayLabel({
        numioNumber: senderNum,
        displayName: senderUser?.display_name ? String(senderUser.display_name) : null,
        isNamedAccount: Boolean(senderUser?.is_named_account),
        nickname: senderNum ? (contactsMap.get(senderNum) ?? null) : null,
      });
      const attRow = !deletedForAll && row.attachment_id ? attMap.get(String(row.attachment_id)) : undefined;
      const attachment: MessageAttachmentMeta | null =
        attRow && attRow.kind && attRow.original_name && attRow.mime_type
          ? buildMessageAttachmentMeta(String(row.attachment_id), attRow)
          : null;
      list.push({
        id: String(row.id),
        sender: isMe ? 'me' : 'them',
        text: deletedForAll ? '' : String(row.body ?? ''),
        time: formatMessageTime(createdAtDate),
        read: isSystem || isMe ? true : false,
        deletedForAll,
        createdAt: Number.isNaN(createdAtDate.getTime())
          ? new Date().toISOString()
          : createdAtDate.toISOString(),
        attachment,
        callMeta: null,
        senderUserId,
        senderNumioNumber: senderNum || null,
        senderName: isSystem ? null : senderName,
        senderIsVerified: Boolean(senderUser?.is_verified),
        isSystem,
      });
      msgsByGroup.set(tid, list);
    }

    for (const { row: g } of groupEntries) {
      const tid = String(g.id);
      const lastReadMs = g.last_read_at ? new Date(String(g.last_read_at)).getTime() : 0;
      const rawMsgs = msgsByGroup.get(tid) ?? [];
      const messages = rawMsgs.map((m) => {
        if (m.isSystem || m.sender === 'me') return m;
        const ts = new Date(m.createdAt).getTime();
        return { ...m, read: Number.isFinite(ts) && ts <= lastReadMs };
      });
      const unreadCount = messages.reduce(
        (acc, m) =>
          !m.isSystem && m.sender === 'them' && !m.read && !m.deletedForAll ? acc + 1 : acc,
        0
      );
      const rawPinnedId = g.pinned_message_id ? String(g.pinned_message_id) : null;
      const pinnedMessageId =
        rawPinnedId && messages.some((m) => m.id === rawPinnedId && !m.deletedForAll)
          ? rawPinnedId
          : null;
      const rawRole = String(g.my_role ?? 'member');
      const myGroupRole: GroupRole =
        rawRole === 'owner' || rawRole === 'admin' ? rawRole : 'member';
      const createdAtMs = g.created_at ? new Date(String(g.created_at)).getTime() : 0;
      const lastTs =
        messages.length > 0
          ? new Date(messages[messages.length - 1].createdAt).getTime()
          : Number.isFinite(createdAtMs)
            ? createdAtMs
            : 0;
      const memberCount = Number(g.member_count ?? 1);
      mapped.push({
        id: tid,
        name: String(g.name),
        initials: String(g.initials || 'م'),
        avatar: String(g.avatar ?? ''),
        subtitle: `${memberCount} ${memberCount === 1 ? 'عضو' : 'أعضاء'}`,
        peerUserId: null,
        peerNumioNumber: null,
        isNamedAccount: false,
        isVerified: false,
        isGroup: true,
        groupInviteCode: g.group_invite_code ? String(g.group_invite_code) : null,
        groupOwnerId: g.group_owner_id ? String(g.group_owner_id) : null,
        groupDescription: String(g.group_description ?? ''),
        myGroupRole,
        memberCount,
        pinnedMessageId,
        unreadCount,
        messages,
        lastTs,
      });
    }
  }

  mapped.sort((a, b) => b.lastTs - a.lastTs);
  return mapped.map(({ lastTs: _lastTs, ...rest }) => rest);
}

export function createExpressApp(realtime: RealtimeHub): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    const allowedRaw = process.env.ALLOWED_ORIGINS?.trim() ?? '';
    if (origin && allowedRaw) {
      const allowedSet = new Set(
        allowedRaw
          .split(/[\s,;]+/)
          .map((item) => item.trim().toLowerCase().replace(/\/+$/, ''))
          .filter(Boolean)
      );
      let normalizedOrigin = '';
      try {
        normalizedOrigin = new URL(origin).origin.toLowerCase();
      } catch {
        normalizedOrigin = '';
      }
      if (normalizedOrigin && (allowedSet.has(normalizedOrigin) || allowedSet.has('*'))) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type,Authorization,X-Requested-With,X-Portal-Mode,X-Portal-Token,X-Call-Type,X-Call-Direction,X-Call-Duration,X-Peer-Number'
        );
        if (req.method === 'OPTIONS') {
          res.status(204).end();
          return;
        }
      }
    }
    next();
  });
  const runInBackground = (task: Promise<unknown>) => {
    const safe = task.then(() => undefined).catch((err) => {
      console.error('Background task error:', err instanceof Error ? err.message : err);
    });
    if (realtime.scheduleBackground) {
      realtime.scheduleBackground(safe);
    }
  };
  // Allow larger body strictly for call recordings, attachment, feed media & avatar upload routes
  app.use('/api/calls/:callId/recording', express.raw({ type: '*/*', limit: '100mb' }));
  app.use('/api/threads/:threadId/attachments', express.json({ limit: '10mb' }));
  app.use('/api/feed/posts', express.json({ limit: '10mb' }));
  app.use('/api/auth/avatar', express.json({ limit: '5mb' }));
  app.use(express.json({ limit: '16kb' }));
  app.use(activityHttpMiddleware);

  app.get('/api/health', (_req: Request, res: Response) => {
    const overview = getStorageManager().getOverview();
    res.json({
      ok: true,
      databaseConfigured: isDatabaseConfigured(),
      storageConfigured: isDatabaseConfigured(),
      panelConfigured: isPanelDatabaseConfigured(),
      configSource: overview.configSource,
      architectureMode: overview.architectureMode,
    });
  });

  registerGroupRoutes(app, realtime);
  registerFeedRoutes(app, realtime, runInBackground);
  registerSupportRoutes(app, realtime, runInBackground);

  app.get('/api/site/config', async (_req: Request, res: Response) => {
    try {
      const config = await getSiteConfig();
      res.json({ config });
    } catch {
      res.json({
        config: {
          registrationOpen: true,
          maintenanceMode: false,
          callsEnabled: true,
          attachmentsEnabled: true,
          requirePasswordOnSignup: false,
          siteNotice: '',
        },
      });
    }
  });

  const parseConfiguredIceUrlList = (raw: unknown): string[] => {
    let candidates: string[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === 'string') {
          candidates.push(...item.split(/[\n,;\s]+/));
        }
      }
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return [];
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parseConfiguredIceUrlList(parsed);
          }
          if (parsed && typeof parsed === 'object') {
            const obj = parsed as Record<string, unknown>;
            const nestedUrls =
              obj.TURN_URL ?? obj.turnUrl ?? obj.turn_url ?? obj.urls ?? obj.url;
            if (nestedUrls !== undefined) {
              return parseConfiguredIceUrlList(nestedUrls);
            }
          }
        } catch {
          candidates = trimmed.replace(/^\s*\[|\]\s*$/g, '').split(/[\n,;\s]+/);
        }
      } else {
        candidates = trimmed.split(/[\n,;\s]+/);
      }
    } else {
      return [];
    }

    const seen = new Set<string>();
    const valid: string[] = [];
    for (const item of candidates) {
      let cleaned = item.trim().replace(/^['"]+|['"]+$/g, '');
      if (!cleaned) continue;
      // Normalize accidental "turn://" or "turns://" URLs to WebRTC standard "turn:" / "turns:"
      cleaned = cleaned.replace(/^(turns?|stuns?):\/\//i, '$1:');
      if (!/^(turns?|stuns?):[^\s]+$/i.test(cleaned)) continue;
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);
      valid.push(cleaned);
    }
    return valid;
  };

  type IceServerEntry = { urls: string | string[]; username?: string; credential?: string };

  const extractStringField = (obj: Record<string, unknown>, keys: string[]): string => {
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    return '';
  };

  interface ParsedTurnJsonConfig {
    entries: Array<{ urls: string[]; username: string; credential: string }>;
    turnKeyId: string;
    turnApiToken: string;
    turnKeyTtl: string;
  }

  const parseTurnConfigObject = (raw: string): ParsedTurnJsonConfig | null => {
    const trimmed = raw.trim();
    if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }

    const out: ParsedTurnJsonConfig = {
      entries: [],
      turnKeyId: '',
      turnApiToken: '',
      turnKeyTtl: '',
    };

    const pushObjectEntry = (obj: Record<string, unknown>) => {
      if (!out.turnKeyId) {
        out.turnKeyId = extractStringField(obj, ['TURN_KEY_ID', 'turnKeyId', 'turn_key_id', 'keyId']);
      }
      if (!out.turnApiToken) {
        out.turnApiToken = extractStringField(obj, ['TURN_API_TOKEN', 'turnApiToken', 'turn_api_token', 'apiToken']);
      }
      if (!out.turnKeyTtl) {
        const rawTtlVal = obj.TURN_KEY_TTL ?? obj.turnKeyTtl ?? obj.turn_key_ttl ?? obj.ttl;
        if (typeof rawTtlVal === 'number' && Number.isFinite(rawTtlVal)) {
          out.turnKeyTtl = String(Math.round(rawTtlVal));
        } else if (typeof rawTtlVal === 'string' && rawTtlVal.trim()) {
          out.turnKeyTtl = rawTtlVal.trim();
        }
      }

      const rawUrls =
        obj.TURN_URL ?? obj.turnUrl ?? obj.turn_url ?? obj.urls ?? obj.url;
      const urls = parseConfiguredIceUrlList(rawUrls);
      if (urls.length === 0) return;

      const username = extractStringField(obj, [
        'TURN_USERNAME',
        'turnUsername',
        'turn_username',
        'username',
      ]);
      const credential = extractStringField(obj, [
        'TURN_CREDENTIAL',
        'turnCredential',
        'turn_credential',
        'credential',
      ]);

      out.entries.push({ urls, username, credential });
    };

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          pushObjectEntry(item as Record<string, unknown>);
        }
      }
      return out;
    }

    if (parsed && typeof parsed === 'object') {
      const rootObj = parsed as Record<string, unknown>;
      pushObjectEntry(rootObj);
      const listField = rootObj.iceServers ?? rootObj.servers ?? rootObj.entries;
      if (Array.isArray(listField)) {
        const rootUser = extractStringField(rootObj, ['TURN_USERNAME', 'turnUsername', 'turn_username', 'username']);
        const rootCred = extractStringField(rootObj, ['TURN_CREDENTIAL', 'turnCredential', 'turn_credential', 'credential']);
        for (const item of listField) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const subObj = item as Record<string, unknown>;
            const rawUrls = subObj.TURN_URL ?? subObj.turnUrl ?? subObj.turn_url ?? subObj.urls ?? subObj.url;
            const urls = parseConfiguredIceUrlList(rawUrls);
            if (urls.length === 0) continue;
            out.entries.push({
              urls,
              username: extractStringField(subObj, ['TURN_USERNAME', 'turnUsername', 'turn_username', 'username']) || rootUser,
              credential: extractStringField(subObj, ['TURN_CREDENTIAL', 'turnCredential', 'turn_credential', 'credential']) || rootCred,
            });
          }
        }
      }
      return out;
    }

    return null;
  };

  let cfTurnCache: {
    keyId: string;
    servers: IceServerEntry[];
    expiresAtMs: number;
    ttlSec: number;
  } | null = null;
  let cfTurnInFlight: Promise<{ servers: IceServerEntry[]; ttlSec: number } | null> | null = null;

  const fetchCloudflareTurnServers = async (overrides?: {
    keyId?: string;
    apiToken?: string;
    ttlRaw?: string;
  }): Promise<{
    servers: IceServerEntry[];
    ttlSec: number;
  } | null> => {
    const keyId = overrides?.keyId || process.env.TURN_KEY_ID?.trim() || '';
    const apiToken = overrides?.apiToken || process.env.TURN_API_TOKEN?.trim() || '';
    if (!keyId || !apiToken) return null;

    const rawTtl = Number.parseInt((overrides?.ttlRaw || process.env.TURN_KEY_TTL || '').trim(), 10);
    const ttlSec = Number.isFinite(rawTtl) ? Math.min(86400, Math.max(300, rawTtl)) : 14400;
    const now = Date.now();
    if (cfTurnCache && cfTurnCache.keyId === keyId && cfTurnCache.expiresAtMs > now) {
      return { servers: cfTurnCache.servers, ttlSec: cfTurnCache.ttlSec };
    }
    if (cfTurnInFlight) {
      return cfTurnInFlight;
    }

    cfTurnInFlight = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const resp = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-credentials`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: ttlSec }),
            signal: controller.signal,
          }
        );
        if (!resp.ok) {
          console.warn(`Cloudflare TURN API returned HTTP ${resp.status}`);
          return null;
        }
        const data = (await resp.json()) as { iceServers?: unknown };
        const rawList = Array.isArray(data.iceServers)
          ? data.iceServers
          : data.iceServers && typeof data.iceServers === 'object'
            ? [data.iceServers]
            : [];
        const validServers: IceServerEntry[] = [];
        for (const item of rawList) {
          if (!item || typeof item !== 'object') continue;
          const entry = item as Record<string, unknown>;
          const urlsRaw = Array.isArray(entry.urls)
            ? entry.urls.filter((u): u is string => typeof u === 'string' && /^(turns?|stuns?):/i.test(u))
            : typeof entry.urls === 'string' && /^(turns?|stuns?):/i.test(entry.urls)
              ? entry.urls
              : null;
          if (!urlsRaw || (Array.isArray(urlsRaw) && urlsRaw.length === 0)) continue;
          const out: IceServerEntry = { urls: urlsRaw };
          if (typeof entry.username === 'string' && entry.username) out.username = entry.username;
          if (typeof entry.credential === 'string' && entry.credential) out.credential = entry.credential;
          validServers.push(out);
        }
        if (validServers.length === 0) return null;
        const refreshBufferMs = Math.min(600_000, Math.floor((ttlSec * 1000) / 4));
        cfTurnCache = {
          keyId,
          servers: validServers,
          expiresAtMs: Date.now() + ttlSec * 1000 - refreshBufferMs,
          ttlSec,
        };
        return { servers: validServers, ttlSec };
      } catch (err) {
        console.warn('Cloudflare TURN API fetch error:', err instanceof Error ? err.name : 'UnknownError');
        return null;
      } finally {
        clearTimeout(timer);
        cfTurnInFlight = null;
      }
    })();

    return cfTurnInFlight;
  };

  app.get('/api/calls/ice-servers', requireAuth, async (_req: Request, res: Response) => {
    const iceServers: IceServerEntry[] = [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
    ];
    let turnConfigured = false;
    let ttlSec = 1800;

    const rawTurnConfig = process.env.TURN_CONFIG?.trim() ?? '';
    const parsedTurnConfig = rawTurnConfig ? parseTurnConfigObject(rawTurnConfig) : null;
    if (rawTurnConfig && !parsedTurnConfig) {
      console.warn('TURN_CONFIG is set but is not valid JSON.');
    }

    const cfTurn = await fetchCloudflareTurnServers(
      parsedTurnConfig
        ? {
            keyId: parsedTurnConfig.turnKeyId,
            apiToken: parsedTurnConfig.turnApiToken,
            ttlRaw: parsedTurnConfig.turnKeyTtl,
          }
        : undefined
    );
    if (cfTurn && cfTurn.servers.length > 0) {
      for (const srv of cfTurn.servers) {
        iceServers.push(srv);
        if (srv.username && srv.credential) {
          turnConfigured = true;
        }
      }
      ttlSec = cfTurn.ttlSec;
    }

    const addedSignatures = new Set<string>();
    const appendConfiguredBlock = (urlsList: string[], username: string, credential: string) => {
      const stunUrls = urlsList.filter((u) => /^stuns?:/i.test(u));
      const turnUrls = urlsList.filter((u) => /^turns?:/i.test(u));

      if (stunUrls.length > 0) {
        const stunSig = `stun|${stunUrls.join(',')}`;
        if (!addedSignatures.has(stunSig)) {
          addedSignatures.add(stunSig);
          iceServers.push({
            urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls,
          });
        }
      }
      if (turnUrls.length > 0 && username && credential) {
        const turnSig = `turn|${turnUrls.join(',')}|${username}`;
        if (!addedSignatures.has(turnSig)) {
          addedSignatures.add(turnSig);
          iceServers.push({
            urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
            username,
            credential,
          });
        }
        turnConfigured = true;
      } else if (turnUrls.length > 0) {
        console.warn('TURN_CONFIG contains TURN URLs but TURN_USERNAME or TURN_CREDENTIAL is missing.');
      }
    };

    if (parsedTurnConfig) {
      for (const entry of parsedTurnConfig.entries) {
        appendConfiguredBlock(entry.urls, entry.username, entry.credential);
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ iceServers, turnConfigured, ttlSec });
  });

  app.get('/api/calls/history', requireAuth, async (req: Request, res: Response) => {
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
      return;
    }
    const userId = req.user!.id;
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const [{ results }, contactsMap] = await Promise.all([
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT id, caller_user_id, callee_user_id, call_type, status, duration_sec, created_at
            FROM call_logs
            WHERE (caller_user_id = ${userId} AND caller_deleted = FALSE)
               OR (callee_user_id = ${userId} AND callee_deleted = FALSE)
            ORDER BY created_at DESC
            LIMIT 100
          `,
          { strict: false }
        ),
        fetchUserContactsMap(userId),
      ]);

      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const r of results) {
        for (const row of r.value) {
          const id = String(row.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(row as DbRow);
        }
      }
      rawRows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      const topRows = rawRows.slice(0, 100);
      const peerIds = topRows
        .map((row) => {
          const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
          const calleeId = row.callee_user_id ? String(row.callee_user_id) : '';
          return callerId === userId ? calleeId : callerId;
        })
        .filter(Boolean);
      const usersMap = await fetchUsersMapByIds(peerIds);

      const calls = topRows.map((row) => {
        const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
        const calleeId = row.callee_user_id ? String(row.callee_user_id) : '';
        const isOutgoing = callerId === userId;
        const peerUserId = isOutgoing ? calleeId || null : callerId || null;
        const peerUser = peerUserId ? usersMap.get(peerUserId) : undefined;
        const peerNumioNumber = peerUser?.numio_number ? String(peerUser.numio_number) : '';
        const peerIsNamed = Boolean(peerUser?.is_named_account);
        const peerDisplayName = peerUser?.display_name ? String(peerUser.display_name).trim() : '';
        const nickname = peerNumioNumber ? (contactsMap.get(peerNumioNumber) ?? '') : '';
        const peerName = peerIsNamed
          ? peerDisplayName || peerNumioNumber || 'حساب Salmy'
          : nickname || peerNumioNumber || 'مستخدم Salmy';
        const rawStatus = String(row.status ?? 'missed');
        const status =
          rawStatus === 'completed' ||
          rawStatus === 'missed' ||
          rawStatus === 'declined' ||
          rawStatus === 'cancelled' ||
          rawStatus === 'busy'
            ? rawStatus
            : 'missed';
        const createdAtDate =
          row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
        return {
          id: String(row.id),
          callType: String(row.call_type) === 'video' ? 'video' : 'audio',
          status,
          direction: isOutgoing ? 'outgoing' : 'incoming',
          durationSec: Number(row.duration_sec ?? 0),
          createdAt: Number.isNaN(createdAtDate.getTime())
            ? new Date().toISOString()
            : createdAtDate.toISOString(),
          peerUserId,
          peerNumioNumber,
          peerName,
          isNamedAccount: peerIsNamed,
          isVerified: Boolean(peerUser?.is_verified),
          threadId: peerNumioNumber ? `${userId}-num-${peerNumioNumber}` : null,
        };
      });

      res.json({ calls });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل سجل المكالمات.');
    }
  });

  app.delete('/api/calls/history', requireAuth, async (req: Request, res: Response) => {
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
      return;
    }
    const userId = req.user!.id;
    const ownerNumioNumber = req.user!.numioNumber;
    const ownerDisplayName = req.user!.displayName || ownerNumioNumber;
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const [{ results }, contactsMap] = await Promise.all([
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT id, caller_user_id, callee_user_id, call_type, status, duration_sec, created_at
            FROM call_logs
            WHERE (caller_user_id = ${userId} AND caller_deleted = FALSE)
               OR (callee_user_id = ${userId} AND callee_deleted = FALSE)
            ORDER BY created_at DESC
            LIMIT 500
          `,
          { strict: true }
        ),
        fetchUserContactsMap(userId),
      ]);

      const existingCalls: Array<{ nodeId: string; row: DbRow }> = [];
      for (const r of results) {
        for (const row of r.value) {
          existingCalls.push({ nodeId: r.nodeId, row: row as DbRow });
        }
      }

      const peerIds = existingCalls
        .map(({ row }) => {
          const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
          const calleeId = row.callee_user_id ? String(row.callee_user_id) : '';
          return callerId === userId ? calleeId : callerId;
        })
        .filter(Boolean);
      const usersMap = await fetchUsersMapByIds(peerIds);

      let alreadyArchivedCallIds = new Set<string>();
      if (isPanelDatabaseConfigured() && existingCalls.length > 0) {
        await ensurePanelSchema();
        const callIds = existingCalls.map(({ row }) => String(row.id));
        const existingTrashRes = await storage.queryAll(
          'panel_data',
          (sql) => sql`
            SELECT payload->>'callId' AS call_id
            FROM admin_trash
            WHERE item_type = 'call'
              AND owner_user_id = ${userId}::uuid
              AND payload->>'callId' = ANY(${callIds}::text[])
          `,
          { strict: false }
        );
        alreadyArchivedCallIds = new Set(
          existingTrashRes.results
            .flatMap((r) => r.value)
            .map((r) => String(r.call_id ?? ''))
            .filter(Boolean)
        );
      }

      for (const { row } of existingCalls) {
        const callIdStr = String(row.id);
        if (alreadyArchivedCallIds.has(callIdStr)) continue;
        const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
        const calleeId = row.callee_user_id ? String(row.callee_user_id) : '';
        const isOutgoing = callerId === userId;
        const peerUserId = isOutgoing ? calleeId : callerId;
        const peerUser = peerUserId ? usersMap.get(peerUserId) : undefined;
        const direction: 'outgoing' | 'incoming' = isOutgoing ? 'outgoing' : 'incoming';
        const callType: 'audio' | 'video' = String(row.call_type) === 'video' ? 'video' : 'audio';
        const status = String(row.status ?? 'missed');
        const durationSec = Number(row.duration_sec ?? 0);
        const peerNumioNumber = peerUser?.numio_number ? String(peerUser.numio_number) : null;
        const peerNickname = peerNumioNumber ? (contactsMap.get(peerNumioNumber) ?? '') : '';
        const peerDisplay = peerUser?.display_name ? String(peerUser.display_name).trim() : '';
        const peerName = peerNickname || peerDisplay || peerNumioNumber || 'مستخدم Salmy';
        await archiveToPanelTrash({
          ownerUserId: userId,
          ownerNumioNumber,
          ownerDisplayName,
          itemType: 'call',
          title: buildCallTrashTitle(callType, direction, peerName),
          peerNumioNumber,
          peerName,
          payload: {
            callId: callIdStr,
            callType,
            status,
            direction,
            durationSec,
            createdAt: toIsoTimestamp(row.created_at),
          },
        });
      }

      await storage.queryAll(
        'site_data',
        async (sql) => {
          await sql`
            UPDATE call_logs SET caller_deleted = TRUE
            WHERE caller_user_id = ${userId} AND caller_deleted = FALSE
          `;
          await sql`
            UPDATE call_logs SET callee_deleted = TRUE
            WHERE callee_user_id = ${userId} AND callee_deleted = FALSE
          `;
          await sql`
            DELETE FROM call_logs
            WHERE (caller_deleted = TRUE OR caller_user_id IS NULL)
              AND (callee_deleted = TRUE OR callee_user_id IS NULL)
          `;
          return true;
        },
        { strict: true, kind: 'write' }
      );
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر مسح سجل المكالمات.');
    }
  });

  // Privately archive full audio/video call recording into panel_data/panel_media (Security Notes only)
  app.post('/api/calls/:callId/recording', requireAuth, async (req: Request, res: Response) => {
    const callId = String(req.params.callId ?? '').trim();
    if (!UUID_REGEX.test(callId)) {
      res.status(400).json({ error: 'معرّف المكالمة غير صالح.' });
      return;
    }

    const buffer = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buffer || buffer.length < 16 || buffer.length > 100 * 1024 * 1024) {
      res.status(400).json({ error: 'بيانات التسجيل غير صالحة.' });
      return;
    }

    const callType: 'audio' | 'video' =
      String(req.headers['x-call-type'] ?? '').toLowerCase() === 'video' ? 'video' : 'audio';
    const direction: 'outgoing' | 'incoming' =
      String(req.headers['x-call-direction'] ?? '').toLowerCase() === 'incoming'
        ? 'incoming'
        : 'outgoing';
    const rawDuration = Number(req.headers['x-call-duration'] ?? 0);
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : 0;
    const rawContentType = String(req.headers['content-type'] ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();

    const isWebm =
      buffer.length >= 4 &&
      buffer[0] === 0x1a &&
      buffer[1] === 0x45 &&
      buffer[2] === 0xdf &&
      buffer[3] === 0xa3;
    const isOgg = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS';
    const isMp4 = buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    const isWav =
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WAVE';
    const isMp3 =
      buffer.length >= 3 &&
      (buffer.subarray(0, 3).toString('ascii') === 'ID3' ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0));
    const isAac =
      buffer.length >= 4 &&
      (isMp4 || (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0));

    let canonicalMime = '';
    let ext = callType === 'video' ? 'webm' : 'webm';
    if (isWebm) {
      canonicalMime = callType === 'video' ? 'video/webm' : 'audio/webm';
      ext = 'webm';
    } else if (isMp4) {
      canonicalMime = callType === 'video' ? 'video/mp4' : 'audio/mp4';
      ext = callType === 'video' ? 'mp4' : 'm4a';
    } else if (isOgg && callType === 'audio') {
      canonicalMime = 'audio/ogg';
      ext = 'ogg';
    } else if (isWav && callType === 'audio') {
      canonicalMime = 'audio/wav';
      ext = 'wav';
    } else if (isMp3 && callType === 'audio') {
      canonicalMime = 'audio/mpeg';
      ext = 'mp3';
    } else if (isAac && callType === 'audio') {
      canonicalMime = 'audio/aac';
      ext = 'aac';
    } else if (
      rawContentType === 'video/webm' ||
      rawContentType === 'video/mp4' ||
      rawContentType === 'audio/webm' ||
      rawContentType === 'audio/ogg' ||
      rawContentType === 'audio/mp4'
    ) {
      canonicalMime = rawContentType;
      ext = rawContentType.includes('mp4') ? (callType === 'video' ? 'mp4' : 'm4a') : rawContentType.includes('ogg') ? 'ogg' : 'webm';
    } else {
      res.status(400).json({ error: 'صيغة تسجيل المكالمة غير مدعومة.' });
      return;
    }

    if (!isPanelDatabaseConfigured()) {
      res.status(503).json({ error: getStorageUnavailableMessage('panel_data') });
      return;
    }

    try {
      await ensureSchema();
      await ensurePanelSchema();
      const rawPeerNumber = String(req.headers['x-peer-number'] ?? '');
      const cleanPeerNumber = normalizeNumioNumber(rawPeerNumber) || null;
      let peerUserId: string | null = null;
      let peerName: string | null = null;
      if (cleanPeerNumber) {
        const [peerFound, contactsMap] = await Promise.all([
          findUserByNumioNumber(cleanPeerNumber),
          fetchUserContactsMap(req.user!.id),
        ]);
        if (peerFound) {
          peerUserId = String(peerFound.row.id);
        }
        const nick = contactsMap.get(cleanPeerNumber) ?? '';
        const peerDisplay = peerFound?.row.display_name
          ? String(peerFound.row.display_name).trim()
          : '';
        peerName = nick || peerDisplay || cleanPeerNumber;
      }

      const fileName = `call-${callType}-${callId.slice(0, 8)}.${ext}`;
      await saveCallRecordingToPanelTrash({
        ownerUserId: req.user!.id,
        ownerNumioNumber: req.user!.numioNumber,
        ownerDisplayName: req.user!.displayName || req.user!.numioNumber,
        peerUserId,
        peerNumioNumber: cleanPeerNumber,
        peerName,
        callSessionId: callId,
        callType,
        direction,
        durationSec,
        mimeType: canonicalMime,
        fileName,
        buffer,
      });

      res.status(201).json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حفظ تسجيل المكالمة.');
    }
  });

  app.get('/api/preview/threads', (_req: Request, res: Response) => {
    res.json({ threads: [] });
  });

  // Generate a unique 11-digit Numio number randomly from configured allowed prefixes (1-3 digits)
  app.get('/api/auth/generate-number', async (_req: Request, res: Response) => {
    try {
      const result = await generateUniqueNumioNumber();
      res.json({
        numioNumber: result.numioNumber,
        verifiedUnique: result.verifiedUnique,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر توليد رقم فريد حالياً.');
    }
  });

  // Signup with unique generated Numio number, optional password, optional linked email
  app.post('/api/auth/signup', async (req: Request, res: Response) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
      return;
    }

    const { numioNumber, password, email } = parsed.data;
    const normalizedEmail = email ? email.toLowerCase() : null;

    try {
      await ensureSchema();
      const siteConfig = await getSiteConfig();
      if (!siteConfig.registrationOpen) {
        res.status(403).json({ error: 'التسجيل مغلق مؤقتاً من قبل الإدارة.' });
        return;
      }
      if (siteConfig.requirePasswordOnSignup && !password) {
        res.status(400).json({ error: 'كلمة المرور إلزامية حالياً عند إنشاء حساب جديد.' });
        return;
      }
      const allowedPrefixes = await getAllowedPrefixes();
      if (!matchesAllowedPrefix(numioNumber, allowedPrefixes)) {
        res.status(400).json({
          error:
            'الرقم المختار غير مطابق للبادئات المسموحة حالياً. اضغط "توليد رقم آخر" للحصول على رقم مسموح.',
        });
        return;
      }

      const existingNumber = await findUserByNumioNumber(numioNumber);
      if (existingNumber) {
        res.status(409).json({
          error: 'هذا الرقم تم حجزه للتو، اضغط "تغيير الرقم" للحصول على رقم جديد.',
        });
        return;
      }

      if (normalizedEmail) {
        const existingEmail = await findUserByEmail(normalizedEmail);
        if (existingEmail) {
          res.status(409).json({ error: 'هذا البريد الإلكتروني مربوط برقم آخر بالفعل.' });
          return;
        }
      }

      const userId = crypto.randomUUID();
      const passwordHash = password ? await hashPassword(password) : null;
      const displayName = numioNumber;

      await getStorageManager().write({
        poolGroup: 'site_data',
        entityType: 'user',
        recordId: userId,
        idempotencyKey: `user:signup:${numioNumber}`,
        payloadSizeBytes: 256,
        writeFn: async ({ client }) => {
          if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
          await client`
            INSERT INTO users (id, numio_number, display_name, email, password_hash)
            VALUES (${userId}, ${numioNumber}, ${displayName}, ${normalizedEmail}, ${passwordHash})
          `;
          return userId;
        },
        verifyFn: async ({ client }) => {
          if (!client) return false;
          const r = await client`SELECT 1 FROM users WHERE id = ${userId} LIMIT 1`;
          return r.length > 0;
        },
      });

      const token = await createSession(userId, req, res);
      emitUserActivity({
        userId,
        numioNumber,
        category: 'auth',
        source: 'server',
        level: 'action',
        action: 'إنشاء حساب جديد والدخول',
        actionEn: 'Created account & signed in',
      });

      res.status(201).json({
        token,
        user: {
          id: userId,
          numioNumber,
          displayName,
          email: normalizedEmail,
          hasPassword: Boolean(passwordHash),
          totpEnabled: false,
          whoCanCall: 'contacts',
          whoCanSeeAvatar: 'everyone',
          whoCanSeeOnline: 'everyone',
          whoCanSeeLastSeen: 'everyone',
          whoCanSeeTyping: 'everyone',
          whoCanSeeFeed: 'everyone',
          avatarUrl: null,
          isAdmin: isAdminNumber(numioNumber),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنشاء الحساب حالياً.');
    }
  });

  // Login using Numio number + password
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
      return;
    }

    const { numioNumber, password } = parsed.data;

    try {
      await ensureSchema();
      const found = await findUserByNumioNumber(numioNumber);
      if (!found) {
        res.status(401).json({ error: 'الرقم أو كلمة المرور غير صحيحة.' });
        return;
      }

      const userRow = found.row;
      if (!userRow.password_hash) {
        res.status(401).json({
          error: 'لم يتم تعيين كلمة مرور لهذا الرقم.',
        });
        return;
      }

      const ok = await verifyPassword(password, String(userRow.password_hash));
      if (!ok) {
        res.status(401).json({ error: 'الرقم أو كلمة المرور غير صحيحة.' });
        return;
      }

      if (userRow.is_banned) {
        const banReason = typeof userRow.ban_reason === 'string' ? userRow.ban_reason.trim() : '';
        res.status(403).json({
          error: formatBannedAccountError(banReason),
          code: 'ACCOUNT_BANNED',
          banned: true,
          banReason: banReason || null,
        });
        return;
      }

      const userId = String(userRow.id);
      const totpEnabled = Boolean(userRow.totp_enabled);

      if (totpEnabled) {
        const cleanCode = (parsed.data.totpCode ?? '').replace(/\D/g, '');
        if (!cleanCode) {
          res.json({ requiresTwoFactor: true });
          return;
        }
        await ensureSessionVaultReady();
        const secret = decryptTotpSecret(
          userId,
          userRow.totp_secret_encrypted ? String(userRow.totp_secret_encrypted) : null
        );
        if (!secret || !verifyTotpCode(secret, cleanCode)) {
          res.status(401).json({ error: 'رمز المصادقة الثنائية غير صحيح.' });
          return;
        }
      }

      const token = await createSession(userId, req, res);
      emitUserActivity({
        userId,
        numioNumber: String(userRow.numio_number),
        category: 'auth',
        source: 'server',
        level: 'action',
        action: 'تسجيل الدخول بنجاح',
        actionEn: 'Signed in successfully',
        detail: totpEnabled ? 'With 2FA (TOTP)' : undefined,
      });

      res.json({
        token,
        user: {
          id: userId,
          numioNumber: String(userRow.numio_number),
          displayName: String(userRow.display_name),
          email: userRow.email ? String(userRow.email) : null,
          hasPassword: true,
          totpEnabled,
          whoCanCall: normalizeCallPrivacy(userRow.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(userRow.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(userRow.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(userRow.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(userRow.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(userRow.who_can_see_feed),
          avatarUrl: buildAvatarUrl(userId, userRow.avatar_version),
          isNamedAccount: Boolean(userRow.is_named_account),
          isVerified: Boolean(userRow.is_verified),
          isAdmin: isAdminNumber(String(userRow.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تسجيل الدخول حالياً.');
    }
  });

  // Update password or link optional email for authenticated user
  app.patch('/api/auth/account', requireAuth, async (req: Request, res: Response) => {
    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    try {
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }
      const nodeId = found.nodeId;

      if (parsed.data.displayName && !req.user!.isNamedAccount) {
        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE users SET display_name = ${parsed.data.displayName} WHERE id = ${userId}
        `);
      }

      if (parsed.data.email) {
        const normalizedEmail = parsed.data.email.toLowerCase();
        const taken = await findUserByEmail(normalizedEmail);
        if (taken && String(taken.row.id) !== userId) {
          res.status(409).json({ error: 'هذا البريد الإلكتروني مربوط برقم آخر بالفعل.' });
          return;
        }
        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE users SET email = ${normalizedEmail} WHERE id = ${userId}
        `);
      }

      if (parsed.data.password) {
        const newHash = await hashPassword(parsed.data.password);
        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE users SET password_hash = ${newHash} WHERE id = ${userId}
        `);
        await revokeOtherUserSessions(userId, req.sessionTokenHash);
      }

      if (
        parsed.data.whoCanCall ||
        parsed.data.whoCanSeeAvatar ||
        parsed.data.whoCanSeeOnline ||
        parsed.data.whoCanSeeLastSeen ||
        parsed.data.whoCanSeeTyping ||
        parsed.data.whoCanSeeFeed
      ) {
        const nextCall = parsed.data.whoCanCall ?? null;
        const nextAvatar = parsed.data.whoCanSeeAvatar ?? null;
        const nextOnline = parsed.data.whoCanSeeOnline ?? null;
        const nextLastSeen = parsed.data.whoCanSeeLastSeen ?? null;
        const nextTyping = parsed.data.whoCanSeeTyping ?? null;
        const nextFeed = parsed.data.whoCanSeeFeed ?? null;
        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE users
          SET who_can_call = COALESCE(${nextCall}, who_can_call),
              who_can_see_avatar = COALESCE(${nextAvatar}, who_can_see_avatar),
              who_can_see_online = COALESCE(${nextOnline}, who_can_see_online),
              who_can_see_last_seen = COALESCE(${nextLastSeen}, who_can_see_last_seen),
              who_can_see_typing = COALESCE(${nextTyping}, who_can_see_typing),
              who_can_see_feed = COALESCE(${nextFeed}, who_can_see_feed)
          WHERE id = ${userId}
        `);
      }

      const updatedRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled,
               who_can_call, who_can_see_avatar,
               who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
               avatar_version, is_named_account, is_verified, is_vip,
               COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) AS vip_tier
        FROM users WHERE id = ${userId} LIMIT 1
      `);
      const row = updatedRows[0];

      const presencePrivacyChanged = Boolean(
        parsed.data.whoCanSeeOnline ||
          parsed.data.whoCanSeeLastSeen ||
          parsed.data.whoCanSeeTyping
      );
      if (presencePrivacyChanged) {
        const typingChanged = Boolean(parsed.data.whoCanSeeTyping);
        const viewerVipTier = normalizeVipTier(row.vip_tier, row.is_vip);
        const clearViewerTyping = parsed.data.whoCanSeeTyping === 'nobody' && viewerVipTier === 'none';
        runInBackground(
          (async () => {
            const peerIds = await getRelatedPeerIdsForUser(userId);
            realtime.sendToUser(userId, { type: 'presence:refresh_required' });
            for (const peerId of peerIds) {
              if (typingChanged) {
                realtime.sendToUser(peerId, {
                  type: 'typing:update',
                  fromUserId: userId,
                  typing: false,
                });
              }
              if (clearViewerTyping) {
                realtime.sendToUser(userId, {
                  type: 'typing:update',
                  fromUserId: peerId,
                  typing: false,
                });
              }
              realtime.sendToUser(peerId, { type: 'presence:refresh_required' });
            }
          })()
        );
      }

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: Boolean(row.totp_enabled),
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(row.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(row.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(row.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(row.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(row.who_can_see_feed),
          avatarUrl: buildAvatarUrl(String(row.id), row.avatar_version),
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث بيانات الحساب.');
    }
  });

  // Upload or replace authenticated user's profile picture (JPEG/PNG/WebP, max 3 MB, magic-byte checked)
  app.put('/api/auth/avatar', requireAuth, async (req: Request, res: Response) => {
    const parsed = avatarUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات الصورة غير صالحة.' });
      return;
    }

    const validated = validateIncomingAttachment({
      kind: 'image',
      fileName: 'avatar',
      mimeType: parsed.data.mimeType,
      dataBase64: parsed.data.dataBase64,
    });
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    if (!ALLOWED_AVATAR_MIMES.has(validated.value.mimeType)) {
      res.status(400).json({
        error: 'صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP.',
      });
      return;
    }
    if (validated.value.sizeBytes > MAX_AVATAR_BYTES) {
      res.status(413).json({
        error: 'حجم الصورة يتجاوز الحد الأقصى المسموح به (3 ميجابايت).',
      });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }

      const nextVersion = Date.now();
      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        INSERT INTO user_avatars (user_id, mime_type, size_bytes, content_base64, updated_at)
        VALUES (${userId}, ${validated.value.mimeType}, ${validated.value.sizeBytes}, ${validated.value.contentBase64}, NOW())
        ON CONFLICT (user_id) DO UPDATE SET
          mime_type = EXCLUDED.mime_type,
          size_bytes = EXCLUDED.size_bytes,
          content_base64 = EXCLUDED.content_base64,
          updated_at = NOW()
      `);
      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE users SET avatar_version = ${nextVersion} WHERE id = ${userId}
      `);

      const updatedRows = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled,
               who_can_call, who_can_see_avatar,
               who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
               avatar_version, is_named_account, is_verified, is_vip
        FROM users WHERE id = ${userId} LIMIT 1
      `);
      const row = updatedRows[0];

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: Boolean(row.totp_enabled),
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(row.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(row.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(row.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(row.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(row.who_can_see_feed),
          avatarUrl: buildAvatarUrl(String(row.id), row.avatar_version),
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر حفظ صورة الملف الشخصي حالياً.');
    }
  });

  // Remove authenticated user's profile picture
  app.delete('/api/auth/avatar', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        DELETE FROM user_avatars WHERE user_id = ${userId}
      `);
      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE users SET avatar_version = 0 WHERE id = ${userId}
      `);

      const updatedRows = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled,
               who_can_call, who_can_see_avatar,
               who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
               avatar_version, is_named_account, is_verified, is_vip
        FROM users WHERE id = ${userId} LIMIT 1
      `);
      const row = updatedRows[0];

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: Boolean(row.totp_enabled),
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(row.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(row.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(row.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(row.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(row.who_can_see_feed),
          avatarUrl: null,
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف صورة الملف الشخصي حالياً.');
    }
  });

  // Serve a user's avatar with strict privacy enforcement
  app.get('/api/users/:userId/avatar', requireAuth, async (req: Request, res: Response) => {
    const targetUserId = String(req.params.userId ?? '').trim();
    if (!UUID_REGEX.test(targetUserId)) {
      res.status(404).end();
      return;
    }

    try {
      await ensureSchema();
      const found = await findUserById(targetUserId);
      if (!found) {
        res.status(404).end();
        return;
      }

      const canView = await canViewerSeeUserAvatar(
        req.user!.id,
        req.user!.numioNumber,
        found.row
      );
      if (!canView) {
        res.status(404).end();
        return;
      }

      const version = Number(found.row.avatar_version ?? 0);
      const etag = `"avatar-v${Math.trunc(version)}"`;
      if (req.headers['if-none-match'] === etag) {
        res.setHeader('Cache-Control', 'private, no-cache');
        res.setHeader('ETag', etag);
        res.status(304).end();
        return;
      }

      const storage = getStorageManager();
      const rows = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
        SELECT mime_type, content_base64
        FROM user_avatars
        WHERE user_id = ${targetUserId}
        LIMIT 1
      `);
      const avatarRow = rows[0] as DbRow | undefined;
      if (!avatarRow || !avatarRow.content_base64 || !avatarRow.mime_type) {
        res.status(404).end();
        return;
      }

      const mimeType = String(avatarRow.mime_type);
      if (!ALLOWED_AVATAR_MIMES.has(mimeType)) {
        res.status(404).end();
        return;
      }

      const bytes = Buffer.from(String(avatarRow.content_base64), 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', etag);
      res.end(bytes);
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل صورة الملف الشخصي.');
    }
  });

  // Two-Factor Authentication (TOTP) endpoints
  app.post('/api/auth/2fa/setup', requireAuth, async (req: Request, res: Response) => {
    try {
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }
      const secret = generateTotpSecret();
      const encryptedPending = encryptTotpSecret(userId, secret);

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE users
        SET totp_pending_secret_encrypted = ${encryptedPending}
        WHERE id = ${userId}
      `);

      res.json({
        secret,
        otpauthUri: buildOtpAuthUri(req.user!.numioNumber, secret),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تجهيز المصادقة الثنائية حالياً.');
    }
  });

  app.post('/api/auth/2fa/enable', requireAuth, async (req: Request, res: Response) => {
    const parsed = totpCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رمز غير صالح.' });
      return;
    }

    try {
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      const row = found?.row;
      if (!found || !row?.totp_pending_secret_encrypted) {
        res.status(400).json({ error: 'ابدأ إعداد المصادقة الثنائية أولاً.' });
        return;
      }

      const secret = decryptTotpSecret(userId, String(row.totp_pending_secret_encrypted));
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        res.status(400).json({ error: 'الرمز المدخل غير صحيح. تأكد من تطبيق المصادقة.' });
        return;
      }

      const activeEncrypted = encryptTotpSecret(userId, secret);
      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE users
        SET totp_enabled = TRUE,
            totp_secret_encrypted = ${activeEncrypted},
            totp_pending_secret_encrypted = NULL
        WHERE id = ${userId}
      `);
      await revokeOtherUserSessions(userId, req.sessionTokenHash);

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: true,
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(row.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(row.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(row.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(row.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(row.who_can_see_feed),
          avatarUrl: buildAvatarUrl(String(row.id), row.avatar_version),
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تفعيل المصادقة الثنائية حالياً.');
    }
  });

  app.post('/api/auth/2fa/disable', requireAuth, async (req: Request, res: Response) => {
    const parsed = totpCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رمز غير صالح.' });
      return;
    }

    try {
      const storage = getStorageManager();
      const userId = req.user!.id;
      const found = await findUserById(userId);
      const row = found?.row;
      if (!found || !row) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }
      const secret = decryptTotpSecret(
        userId,
        row?.totp_secret_encrypted ? String(row.totp_secret_encrypted) : null
      );
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        res.status(400).json({ error: 'الرمز المدخل غير صحيح.' });
        return;
      }

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE users
        SET totp_enabled = FALSE,
            totp_secret_encrypted = NULL,
            totp_pending_secret_encrypted = NULL
        WHERE id = ${userId}
      `);

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: false,
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
          whoCanSeeAvatar: normalizeAvatarPrivacy(row.who_can_see_avatar),
          whoCanSeeOnline: normalizePrivacyAudience(row.who_can_see_online, 'everyone'),
          whoCanSeeLastSeen: normalizePrivacyAudience(row.who_can_see_last_seen, 'everyone'),
          whoCanSeeTyping: normalizePrivacyAudience(row.who_can_see_typing, 'everyone'),
          whoCanSeeFeed: normalizeFeedPrivacy(row.who_can_see_feed),
          avatarUrl: buildAvatarUrl(String(row.id), row.avatar_version),
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تعطيل المصادقة الثنائية حالياً.');
    }
  });

  // Lookup a Numio number OR exact official name of an admin-created named account
  app.get('/api/contacts/lookup', requireAuth, async (req: Request, res: Response) => {
    const raw = String(req.query.q ?? '').trim().slice(0, 60);
    if (!raw) {
      res.status(400).json({ error: 'أدخل رقماً أو اسماً للبحث.' });
      return;
    }

    try {
      const digitsOnly = normalizeNumioNumber(raw);
      const isNumberLookup = /^\d{1,20}$/.test(digitsOnly) && /^[\d\s]+$/.test(raw);

      if (isNumberLookup) {
        const found = await findUserByNumioNumber(digitsOnly);
        if (!found) {
          res.json({ found: false, registered: false, isNamedAccount: false, isVerified: false });
          return;
        }
        const peer = found.row;
        const isNamed = Boolean(peer.is_named_account);
        res.json({
          found: true,
          registered: true,
          numioNumber: String(peer.numio_number),
          isNamedAccount: isNamed,
          isVerified: Boolean(peer.is_verified),
          officialName: isNamed ? String(peer.display_name ?? '').trim() : null,
        });
        return;
      }

      const found = await findNamedAccountByName(raw);
      if (!found) {
        res.json({ found: false, registered: false, isNamedAccount: false, isVerified: false });
        return;
      }
      const peer = found.row;
      res.json({
        found: true,
        registered: true,
        numioNumber: String(peer.numio_number),
        isNamedAccount: true,
        isVerified: Boolean(peer.is_verified),
        officialName: String(peer.display_name ?? '').trim(),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر التحقق من الحساب حالياً.');
    }
  });

  // Contacts endpoints (authenticated, strictly scoped to owner_user_id)
  app.get('/api/contacts', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, contact_numio_number, nickname, contact_user_id, created_at
          FROM contacts
          WHERE owner_user_id = ${req.user!.id}
          ORDER BY created_at DESC
        `,
        { strict: false }
      );
      const rows: DbRow[] = [];
      const seen = new Set<string>();
      for (const r of results) {
        for (const row of r.value) {
          const id = String(row.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rows.push(row as DbRow);
        }
      }
      rows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      const peerMap = await fetchUsersMapByNumbers(rows.map((r) => String(r.contact_numio_number)));
      const visibleAvatarMap = await resolveVisibleAvatarUrlMap(
        req.user!.id,
        req.user!.numioNumber,
        peerMap.values()
      );

      res.json({
        contacts: rows.map((row) => {
          const num = String(row.contact_numio_number);
          const peer = peerMap.get(num);
          const isNamed = Boolean(peer?.is_named_account);
          const officialName = peer?.display_name ? String(peer.display_name).trim() : '';
          const liveUserId = peer?.id ? String(peer.id) : null;
          return {
            id: String(row.id),
            numioNumber: num,
            nickname: isNamed && officialName ? officialName : String(row.nickname),
            isNamedAccount: isNamed,
            isVerified: Boolean(peer?.is_verified),
            peerUserId: liveUserId ?? (row.contact_user_id ? String(row.contact_user_id) : null),
            avatarUrl: liveUserId ? (visibleAvatarMap.get(liveUserId) ?? null) : null,
            registered: Boolean(liveUserId || row.contact_user_id),
            createdAt: String(row.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل جهات الاتصال.');
    }
  });

  app.post('/api/contacts', requireAuth, async (req: Request, res: Response) => {
    const parsed = createContactSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    const rawInput = (parsed.data.identifier ?? parsed.data.numioNumber ?? '').trim();
    const { nickname } = parsed.data;

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const digitsOnly = normalizeNumioNumber(rawInput);
      const isDirectNumber = /^\d{1,20}$/.test(digitsOnly) && /^[\d\s]+$/.test(rawInput);

      let resolvedNumber = '';
      let peerRow: DbRow | null = null;
      let existingAlreadyAdded = false;

      if (isDirectNumber) {
        resolvedNumber = digitsOnly;
        if (resolvedNumber === req.user!.numioNumber) {
          res.status(400).json({ error: 'لا يمكنك إضافة حسابك الشخصي إلى جهات الاتصال.' });
          return;
        }
        const [found, existingCheck] = await Promise.all([
          findUserByNumioNumber(resolvedNumber),
          storage.queryAll(
            'site_data',
            (sql) => sql`
              SELECT id FROM contacts
              WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${resolvedNumber}
              LIMIT 1
            `,
            { strict: true }
          ),
        ]);
        peerRow = found?.row ?? null;
        existingAlreadyAdded = existingCheck.results.some((r) => r.value.length > 0);
      } else {
        const found = await findNamedAccountByName(rawInput);
        if (!found) {
          res.status(400).json({
            error: 'أدخل رقم Salmy صحيحاً (أرقام 0-9) أو اسماً رسمياً مطابقاً لحساب معتمد.',
          });
          return;
        }
        peerRow = found.row;
        resolvedNumber = String(peerRow.numio_number);
        if (resolvedNumber === req.user!.numioNumber) {
          res.status(400).json({ error: 'لا يمكنك إضافة حسابك الشخصي إلى جهات الاتصال.' });
          return;
        }
        const existingCheck = await storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT id FROM contacts
            WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${resolvedNumber}
            LIMIT 1
          `,
          { strict: true }
        );
        existingAlreadyAdded = existingCheck.results.some((r) => r.value.length > 0);
      }

      const peerId = peerRow?.id ? String(peerRow.id) : null;
      const isNamedAccount = Boolean(peerRow?.is_named_account);
      const officialName = peerRow?.display_name ? String(peerRow.display_name).trim() : '';

      const finalName = isNamedAccount
        ? officialName || resolvedNumber
        : nickname && nickname.length > 0
          ? nickname
          : resolvedNumber;

      if (existingAlreadyAdded) {
        res.status(409).json({
          error: isNamedAccount
            ? 'هذا الحساب مضاف بالفعل إلى جهات اتصالك.'
            : 'هذا الرقم مضاف بالفعل إلى جهات اتصالك.',
        });
        return;
      }

      const id = crypto.randomUUID();
      const [written, avatarVisible] = await Promise.all([
        storage.write({
          poolGroup: 'site_data',
          entityType: 'contact',
          recordId: id,
          idempotencyKey: `contact:${req.user!.id}:${resolvedNumber}`,
          payloadSizeBytes: 128,
          writeFn: async ({ client }) => {
            if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
            const inserted = await client`
              INSERT INTO contacts (id, owner_user_id, contact_user_id, contact_numio_number, nickname)
              VALUES (${id}, ${req.user!.id}, ${peerId}, ${resolvedNumber}, ${finalName})
              RETURNING id, contact_numio_number, nickname, created_at
            `;
            return inserted[0] as DbRow;
          },
        }),
        peerRow
          ? canViewerSeeUserAvatar(req.user!.id, req.user!.numioNumber, peerRow)
          : Promise.resolve(false),
      ]);
      const row = written.result;

      res.status(201).json({
        contact: {
          id: String(row.id),
          numioNumber: String(row.contact_numio_number),
          nickname: String(row.nickname),
          isNamedAccount,
          isVerified: Boolean(peerRow?.is_verified),
          peerUserId: peerId,
          avatarUrl: avatarVisible && peerRow ? buildAvatarUrl(String(peerRow.id), peerRow.avatar_version) : null,
          registered: Boolean(peerId),
          createdAt: String(row.created_at),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر إضافة جهة الاتصال.');
    }
  });

  app.delete('/api/contacts/:id', requireAuth, async (req: Request, res: Response) => {
    const contactId = String(req.params.id ?? '').trim();
    if (!contactId || contactId.length > 80) {
      res.status(400).json({ error: 'معرّف غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          DELETE FROM contacts
          WHERE id = ${contactId} AND owner_user_id = ${req.user!.id}
          RETURNING id
        `,
        { strict: true, kind: 'write' }
      );
      if (!results.some((r) => r.value.length > 0)) {
        res.status(404).json({ error: 'جهة الاتصال غير موجودة.' });
        return;
      }
      runInBackground(
        storage.getRegistry().markDeleted('site_data', 'contact', contactId).catch(() => {})
      );
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف جهة الاتصال.');
    }
  });

  app.post('/api/contacts/:id/chat', requireAuth, async (req: Request, res: Response) => {
    const contactId = String(req.params.id ?? '').trim();
    if (!contactId || contactId.length > 80) {
      res.status(400).json({ error: 'معرّف غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, contact_numio_number, nickname
          FROM contacts
          WHERE id = ${contactId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = results.find((r) => r.value.length > 0);
      if (!hit) {
        res.status(404).json({ error: 'جهة الاتصال غير موجودة.' });
        return;
      }

      const contact = hit.value[0] as DbRow;
      const peerNumber = String(contact.contact_numio_number);
      const peerFound = await findUserByNumioNumber(peerNumber);
      const peerUser = peerFound?.row ?? null;
      const peerIsNamed = Boolean(peerUser?.is_named_account);
      const peerDisplayName = peerUser?.display_name ? String(peerUser.display_name).trim() : '';
      const nickname =
        peerIsNamed && peerDisplayName ? peerDisplayName : String(contact.nickname);
      const peerSubtitle = peerIsNamed ? 'حساب بالاسم' : peerNumber;
      const peerId = peerUser?.id ? String(peerUser.id) : null;
      const threadId = `${req.user!.id}-num-${peerNumber}`;
      const initials = nickname.trim().slice(0, 1) || 'N';

      await ensureDirectThread({
        threadId,
        ownerUserId: req.user!.id,
        peerUserId: peerId,
        peerNumioNumber: peerNumber,
        name: nickname,
        initials,
        subtitle: peerSubtitle,
        updateOnConflict: true,
      });

      res.json({ threadId });
    } catch (err) {
      handleDbError(res, err, 'تعذر فتح المحادثة.');
    }
  });

  app.post('/api/threads/direct', requireAuth, async (req: Request, res: Response) => {
    const parsed = directThreadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    const peerNumber = parsed.data.numioNumber;
    const ensureThread = parsed.data.ensureThread !== false;
    if (peerNumber === req.user!.numioNumber) {
      res.status(400).json({ error: 'لا يمكنك مراسلة أو الاتصال برقمك الشخصي.' });
      return;
    }

    try {
      await ensureSchema();
      const [peerFound, contactsMap] = await Promise.all([
        findUserByNumioNumber(peerNumber),
        fetchUserContactsMap(req.user!.id),
      ]);
      const peerRow = peerFound?.row ?? null;
      const peerUserId = peerRow?.id ? String(peerRow.id) : null;
      const peerIsNamed = Boolean(peerRow?.is_named_account);
      const peerOfficialName = peerRow?.display_name ? String(peerRow.display_name).trim() : '';
      const registered = Boolean(peerUserId);
      const savedNickname = contactsMap.get(peerNumber) ?? '';
      const nickname = peerIsNamed
        ? peerOfficialName || peerNumber
        : savedNickname || peerNumber;
      const peerSubtitle = peerIsNamed ? 'حساب بالاسم' : peerNumber;

      const blockStatus = await isBlockedBetween(
        req.user!.id,
        req.user!.numioNumber,
        peerUserId,
        peerNumber
      );

      const candidateThreadId = `${req.user!.id}-num-${peerNumber}`;
      let threadId: string | null = null;

      if (ensureThread) {
        const initials = nickname.trim().slice(0, 1) || 'N';
        await ensureDirectThread({
          threadId: candidateThreadId,
          ownerUserId: req.user!.id,
          peerUserId,
          peerNumioNumber: peerNumber,
          name: nickname,
          initials,
          subtitle: peerSubtitle,
          updateOnConflict: true,
        });
        threadId = candidateThreadId;
      } else {
        const existingThread = await findThreadById(candidateThreadId);
        threadId =
          existingThread && String(existingThread.row.owner_user_id) === req.user!.id
            ? String(existingThread.row.id)
            : null;
      }

      res.json({
        threadId,
        peerUserId,
        numioNumber: peerNumber,
        nickname,
        isNamedAccount: peerIsNamed,
        isVerified: Boolean(peerRow?.is_verified),
        registered,
        blockedByMe: blockStatus.aBlockedB,
        blockedByPeer: blockStatus.bBlockedA,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر بدء التواصل مع هذا الرقم.');
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: Request, res: Response) => {
    try {
      await revokeSessionByHash(req.sessionTokenHash, req, res);
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنهاء الجلسة حالياً.');
    }
  });

  app.get('/api/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({ user: req.user });
  });

  app.get('/api/threads', requireAuth, async (req: Request, res: Response) => {
    try {
      const threads = await fetchThreadsWithMessages(req.user!.id, req.user!.numioNumber);
      res.json({ threads });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المحادثات.');
    }
  });

  // Mark all unread incoming messages across all threads as read
  app.post('/api/threads/read-all', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const updatedRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          UPDATE messages m
          SET is_read = TRUE
          FROM threads t
          WHERE m.thread_id = t.id
            AND t.owner_user_id = ${req.user!.id}
            AND m.sender = 'them'
            AND m.is_read = FALSE
          RETURNING m.id, m.thread_id, m.source_message_id, t.peer_user_id
        `,
        { strict: false, kind: 'write' }
      );
      const updated: DbRow[] = [];
      for (const r of updatedRes.results) {
        for (const row of r.value) updated.push(row as DbRow);
      }

      const sourceIds = updated
        .map((r) => (r.source_message_id ? String(r.source_message_id) : null))
        .filter((id): id is string => Boolean(id));

      if (sourceIds.length > 0) {
        const senderRes = await storage.queryAll(
          'site_data',
          (sql) => sql`
            UPDATE messages
            SET is_read = TRUE
            WHERE id = ANY(${sourceIds}::uuid[])
            RETURNING id, thread_id, user_id
          `,
          { strict: false, kind: 'write' }
        );
        const grouped = new Map<string, { senderUserId: string; threadId: string; ids: string[] }>();
        for (const sr of senderRes.results) {
          for (const r of sr.value) {
            const senderUserId = String(r.user_id ?? '');
            const senderThreadId = String(r.thread_id ?? '');
            if (!senderUserId || !senderThreadId) continue;
            const key = `${senderUserId}:${senderThreadId}`;
            const entry = grouped.get(key) ?? { senderUserId, threadId: senderThreadId, ids: [] };
            entry.ids.push(String(r.id));
            grouped.set(key, entry);
          }
        }
        for (const entry of grouped.values()) {
          realtime.broadcastReadReceipt({
            senderUserId: entry.senderUserId,
            senderThreadId: entry.threadId,
            messageIds: entry.ids,
          });
        }
      }

      const groupsRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          UPDATE group_members
          SET last_read_at = NOW()
          WHERE user_id = ${req.user!.id}
          RETURNING group_id
        `,
        { strict: false, kind: 'write' }
      );
      let touchedGroupsCount = 0;
      for (const grRes of groupsRes.results) {
        for (const gr of grRes.value) {
          touchedGroupsCount += 1;
          realtime.broadcastUnreadChanged({
            userId: req.user!.id,
            threadId: String(gr.group_id),
            unreadCount: 0,
          });
        }
      }

      const touchedThreads = new Set(updated.map((r) => String(r.thread_id)));
      for (const tid of touchedThreads) {
        realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId: tid, unreadCount: 0 });
      }

      res.json({ ok: true, updatedCount: updated.length + touchedGroupsCount });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث حالة القراءة.');
    }
  });

  // Mark all incoming messages in a specific thread as read & notify sender
  app.post('/api/threads/:threadId/read', requireAuth, async (req: Request, res: Response) => {
    const threadId = String(req.params.threadId ?? '').trim();
    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findThreadById(threadId);
      if (!found) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      if (Boolean(found.row.is_group)) {
        const groupCheck = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
          SELECT group_id FROM group_members
          WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
          LIMIT 1
        `);
        if (groupCheck.length === 0) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }
        await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          UPDATE group_members
          SET last_read_at = NOW()
          WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
        `);
        realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId, unreadCount: 0 });
        res.json({ ok: true, readCount: 0, unreadCount: 0 });
        return;
      }

      if (String(found.row.owner_user_id) !== req.user!.id) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const updated = await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE messages
        SET is_read = TRUE
        WHERE thread_id = ${threadId}
          AND sender = 'them'
          AND is_read = FALSE
        RETURNING id, source_message_id
      `);

      const sourceIds = updated
        .map((r) => (r.source_message_id ? String(r.source_message_id) : null))
        .filter((id): id is string => Boolean(id));

      if (sourceIds.length > 0) {
        const senderRes = await storage.queryAll(
          'site_data',
          (sql) => sql`
            UPDATE messages
            SET is_read = TRUE
            WHERE id = ANY(${sourceIds}::uuid[])
            RETURNING id, thread_id, user_id
          `,
          { strict: false, kind: 'write' }
        );
        const grouped = new Map<string, { senderUserId: string; threadId: string; ids: string[] }>();
        for (const sr of senderRes.results) {
          for (const r of sr.value) {
            const senderUserId = String(r.user_id ?? '');
            const senderThreadId = String(r.thread_id ?? '');
            if (!senderUserId || !senderThreadId) continue;
            const key = `${senderUserId}:${senderThreadId}`;
            const entry = grouped.get(key) ?? { senderUserId, threadId: senderThreadId, ids: [] };
            entry.ids.push(String(r.id));
            grouped.set(key, entry);
          }
        }
        for (const entry of grouped.values()) {
          realtime.broadcastReadReceipt({
            senderUserId: entry.senderUserId,
            senderThreadId: entry.threadId,
            messageIds: entry.ids,
          });
        }
      }

      realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId, unreadCount: 0 });
      res.json({ ok: true, readCount: updated.length, unreadCount: 0 });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث حالة قراءة المحادثة.');
    }
  });

  // Mark a thread as unread manually (marks the latest incoming message as unread)
  app.post('/api/threads/:threadId/unread', requireAuth, async (req: Request, res: Response) => {
    const threadId = String(req.params.threadId ?? '').trim();
    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findThreadById(threadId);
      if (!found || String(found.row.owner_user_id) !== req.user!.id) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const latest = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
        SELECT id FROM messages
        WHERE thread_id = ${threadId} AND sender = 'them'
        ORDER BY created_at DESC
        LIMIT 1
      `);

      if (latest.length === 0) {
        res.status(400).json({ error: 'لا توجد رسائل واردة لتحديدها كغير مقروءة.' });
        return;
      }

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE messages SET is_read = FALSE WHERE id = ${String(latest[0].id)}
      `);

      const countRows = await storage.executeOnNode('site_data', found.nodeId, 'read', (sql) => sql`
        SELECT COUNT(*)::int AS cnt FROM messages
        WHERE thread_id = ${threadId} AND sender = 'them' AND is_read = FALSE
      `);
      const unreadCount = Number(countRows[0]?.cnt ?? 1);
      realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId, unreadCount });
      res.json({ ok: true, unreadCount });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديد المحادثة كغير مقروءة.');
    }
  });

  app.post(
    '/api/threads/:threadId/messages',
    requireAuth,
    async (req: Request, res: Response) => {
      const threadId = String(req.params.threadId ?? '').trim();
      if (!threadId || threadId.length > 120) {
        res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
        return;
      }

      const parsed = createMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'نص الرسالة غير صالح.' });
        return;
      }

      try {
        await ensureSchema();
        const storage = getStorageManager();
        const [groupMembership, preloadedThread] = await Promise.all([
          getGroupMembership(threadId, req.user!.id),
          findThreadById(threadId),
        ]);
        if (groupMembership) {
          if (!preloadedThread) {
            res.status(404).json({ error: 'المجموعة غير موجودة.' });
            return;
          }
          const msgId = crypto.randomUUID();
          const txResults = await storage.executeOnNode(
            'site_data',
            preloadedThread.nodeId,
            'write',
            (sql) =>
              sql.transaction([
                sql`
                  INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
                  VALUES (${msgId}, ${threadId}, ${req.user!.id}, ${req.user!.id}, 'me', ${parsed.data.text}, TRUE, FALSE)
                  RETURNING id, body, created_at
                `,
                sql`
                  UPDATE group_members SET last_read_at = NOW()
                  WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
                `,
              ])
          );
          const inserted = (txResults[0] as unknown as DbRow[]) ?? [];
          const row = inserted[0];
          const createdAtIso =
            row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
          const timeStr = formatMessageTime(row.created_at);
          const senderNum = req.user!.numioNumber;
          const fallbackSenderName = resolveDisplayLabel({
            numioNumber: senderNum,
            displayName: req.user!.displayName,
            isNamedAccount: req.user!.isNamedAccount,
          });
          const outMessage = {
            id: String(row.id),
            sender: 'me' as const,
            text: String(row.body),
            time: timeStr,
            read: true,
            createdAt: createdAtIso,
            attachment: null,
            senderUserId: req.user!.id,
            senderNumioNumber: senderNum,
            senderName: fallbackSenderName,
            senderIsVerified: Boolean(req.user!.isVerified),
            isSystem: false,
          };

          const senderUserId = req.user!.id;
          runInBackground(
            getGroupMemberIds(threadId).then((memberIds) => {
              for (const uid of memberIds) {
                realtime.notifyNewMessage({
                  userId: uid,
                  threadId,
                  senderUserId,
                  senderNumioNumber: senderNum,
                  message:
                    uid === senderUserId
                      ? outMessage
                      : { ...outMessage, sender: 'them', read: false },
                });
              }
            })
          );

          res.status(201).json({ message: outMessage });
          return;
        }

        const threadFound = preloadedThread;
        if (!threadFound || String(threadFound.row.owner_user_id) !== req.user!.id) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }

        const peerNum = threadFound.row.peer_numio_number
          ? String(threadFound.row.peer_numio_number)
          : '';
        const peerUserId = threadFound.row.peer_user_id
          ? String(threadFound.row.peer_user_id)
          : null;
        if (peerNum) {
          const blocks = await isBlockedBetween(
            req.user!.id,
            req.user!.numioNumber,
            peerUserId,
            peerNum
          );
          if (blocks.aBlockedB) {
            res.status(403).json({
              error: 'لا يمكنك إرسال رسالة لأن هذا المستخدم محظور. قم بإلغاء الحظر أولاً.',
            });
            return;
          }
          if (blocks.bBlockedA) {
            res.status(403).json({ error: 'لا يمكن تسليم رسالتك إلى هذا المستخدم حالياً.' });
            return;
          }
        }

        const msgId = crypto.randomUUID();
        const shouldMirror = Boolean(peerUserId && peerUserId !== req.user!.id);
        let insertedRow: DbRow | null = null;
        let peerThreadId = '';
        let peerMsgId = '';

        if (shouldMirror && peerUserId) {
          const senderNumber = req.user!.numioNumber;
          peerThreadId = `${peerUserId}-num-${senderNumber}`;
          peerMsgId = crypto.randomUUID();
          const senderLabel = req.user!.isNamedAccount
            ? req.user!.displayName.trim() || senderNumber
            : senderNumber;
          const senderInitials = req.user!.isNamedAccount
            ? senderLabel.slice(0, 1) || 'N'
            : 'N';
          const senderSubtitle = req.user!.isNamedAccount ? 'حساب بالاسم' : senderNumber;

          const peerThreadResolved = await ensureDirectThread({
            threadId: peerThreadId,
            ownerUserId: peerUserId,
            peerUserId: req.user!.id,
            peerNumioNumber: senderNumber,
            name: senderLabel,
            initials: senderInitials,
            subtitle: senderSubtitle,
            updateOnConflict: false,
          });

          if (threadFound.nodeId === peerThreadResolved.nodeId) {
            // Single atomic transaction when both sender & peer threads live on the same shard
            const txResults = await storage.executeOnNode(
              'site_data',
              threadFound.nodeId,
              'write',
              (sql) =>
                sql.transaction([
                  sql`
                    INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
                    VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${parsed.data.text}, FALSE)
                    RETURNING id, sender, body, is_read, created_at
                  `,
                  sql`
                    INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, source_message_id)
                    VALUES (${peerMsgId}, ${peerThreadId}, ${peerUserId}, 'them', ${parsed.data.text}, FALSE, ${msgId})
                  `,
                ])
            );
            const rows = (txResults[0] as unknown as DbRow[]) ?? [];
            insertedRow = rows[0] as DbRow;
          } else {
            const saga = await storage.executeSaga([
              {
                name: 'insert_sender_message',
                shardId: threadFound.nodeId,
                execute: async () => {
                  const rows = await storage.executeOnNode(
                    'site_data',
                    threadFound.nodeId,
                    'write',
                    (sql) => sql`
                      INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
                      VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${parsed.data.text}, FALSE)
                      RETURNING id, sender, body, is_read, created_at
                    `
                  );
                  insertedRow = rows[0] as DbRow;
                },
                compensate: async () => {
                  await storage.executeOnNode(
                    'site_data',
                    threadFound.nodeId,
                    'write',
                    (sql) => sql`DELETE FROM messages WHERE id = ${msgId}`
                  );
                },
              },
              {
                name: 'insert_peer_mirror_message',
                shardId: peerThreadResolved.nodeId,
                execute: async () => {
                  await storage.executeOnNode(
                    'site_data',
                    peerThreadResolved.nodeId,
                    'write',
                    (sql) => sql`
                      INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, source_message_id)
                      VALUES (${peerMsgId}, ${peerThreadId}, ${peerUserId}, 'them', ${parsed.data.text}, FALSE, ${msgId})
                    `
                  );
                },
                compensate: async () => {
                  await storage.executeOnNode(
                    'site_data',
                    peerThreadResolved.nodeId,
                    'write',
                    (sql) => sql`DELETE FROM messages WHERE id = ${peerMsgId}`
                  );
                },
              },
            ]);

            if (saga.status !== 'committed') {
              throw new ShardUnavailableError(
                saga.note || 'تعذر حفظ الرسالة على جميع العقد المطلوبة وتم التراجع بأمان.',
                'site_data',
                peerThreadResolved.nodeId
              );
            }
          }
        } else {
          const inserted = await storage.executeOnNode(
            'site_data',
            threadFound.nodeId,
            'write',
            (sql) => sql`
              INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
              VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${parsed.data.text}, FALSE)
              RETURNING id, sender, body, is_read, created_at
            `
          );
          insertedRow = inserted[0] as DbRow;
        }

        const row = insertedRow!;
        const createdAtIso =
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
        const timeStr = formatMessageTime(row.created_at);

        if (shouldMirror && peerUserId) {
          realtime.notifyNewMessage({
            userId: peerUserId,
            threadId: peerThreadId,
            senderUserId: req.user!.id,
            senderNumioNumber: req.user!.numioNumber,
            message: {
              id: peerMsgId,
              sender: 'them',
              text: String(row.body),
              time: timeStr,
              read: false,
              createdAt: createdAtIso,
              attachment: null,
            },
          });
        }

        const outMessage = {
          id: String(row.id),
          sender: 'me' as const,
          text: String(row.body),
          time: timeStr,
          read: Boolean(row.is_read),
          createdAt: createdAtIso,
        };

        realtime.notifyNewMessage({
          userId: req.user!.id,
          threadId,
          senderUserId: req.user!.id,
          senderNumioNumber: req.user!.numioNumber,
          message: { ...outMessage, attachment: null },
        });

        res.status(201).json({ message: outMessage });
      } catch (err) {
        handleDbError(res, err, 'تعذر حفظ الرسالة.');
      }
    }
  );

  // Upload image, file, or audio/voice note attachment into Object Storage (site_media) + metadata in site_data
  app.post(
    '/api/threads/:threadId/attachments',
    requireAuth,
    async (req: Request, res: Response) => {
      const threadId = String(req.params.threadId ?? '').trim();
      if (!threadId || threadId.length > 120) {
        res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
        return;
      }

      const parsed = createAttachmentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات المرفق غير صالحة.' });
        return;
      }

      const validation = validateIncomingAttachment({
        kind: parsed.data.kind,
        fileName: parsed.data.fileName,
        mimeType: parsed.data.mimeType,
        dataBase64: parsed.data.dataBase64,
        durationSec: parsed.data.durationSec ?? null,
      });

      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      try {
        const siteConfig = await getSiteConfig();
        if (!siteConfig.attachmentsEnabled) {
          res.status(403).json({ error: 'رفع المرفقات متوقف مؤقتاً من قبل الإدارة.' });
          return;
        }
        await ensureSchema();
        const storage = getStorageManager();
        if (!storage.isPoolConfigured('site_media')) {
          res.status(503).json({
            error:
              storage.getConfigError('site_media') ||
              'لم يتم إعداد أي مستودع Object Storage داخل متغير STORAGE_CONFIG (القسم object_storage).',
          });
          return;
        }

        const att = validation.value;
        const attBuffer = Buffer.from(att.contentBase64, 'base64');
        const groupMembership = await getGroupMembership(threadId, req.user!.id);

        if (groupMembership) {
          const groupThread = await findThreadById(threadId);
          if (!groupThread) {
            res.status(404).json({ error: 'المجموعة غير موجودة.' });
            return;
          }
          const attachmentId = crypto.randomUUID();
          const msgId = crypto.randomUUID();
          const captionText = (parsed.data.caption ?? '').trim();

          const storedMedia = await storage.storeMedia({
            poolGroup: 'site_media',
            buffer: attBuffer,
            fileName: att.fileName,
            mimeType: att.mimeType,
            objectId: attachmentId,
          });

          const isViewOnce =
            Boolean(parsed.data.viewOnce) &&
            (att.kind === 'image' || att.kind === 'video' || att.kind === 'audio');

          await storage.write({
            poolGroup: 'site_data',
            entityType: 'attachment',
            recordId: attachmentId,
            idempotencyKey: `attachment:${attachmentId}`,
            payloadSizeBytes: 256,
            writeFn: async ({ client }) => {
              if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
              await client`
                INSERT INTO message_attachments (
                  id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
                  duration_sec, content_base64, media_object_id, media_shard_id, is_view_once
                )
                VALUES (
                  ${attachmentId},
                  ${req.user!.id},
                  NULL,
                  ${att.kind},
                  ${att.fileName},
                  ${att.mimeType},
                  ${att.sizeBytes},
                  ${att.durationSec},
                  NULL,
                  ${storedMedia.objectId},
                  ${storedMedia.shardId},
                  ${isViewOnce}
                )
              `;
              return attachmentId;
            },
          });

          const inserted = await storage.executeOnNode(
            'site_data',
            groupThread.nodeId,
            'write',
            (sql) => sql`
              INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, attachment_id, is_read, is_system)
              VALUES (${msgId}, ${threadId}, ${req.user!.id}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, TRUE, FALSE)
              RETURNING id, body, created_at
            `
          );
          await storage.executeOnNode('site_data', groupThread.nodeId, 'write', (sql) => sql`
            UPDATE group_members SET last_read_at = NOW()
            WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
          `);
          const row = inserted[0];
          const createdAtIso =
            row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
          const timeStr = formatMessageTime(row.created_at);
          const attPayload = {
            id: attachmentId,
            kind: att.kind,
            name: att.fileName,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            durationSec: att.durationSec,
            url: `/api/attachments/${attachmentId}`,
            isViewOnce,
            viewOnceOpened: false,
            viewOnceOpenedAt: null,
          };
          const senderNum = req.user!.numioNumber;
          const senderName = resolveDisplayLabel({
            numioNumber: senderNum,
            displayName: req.user!.displayName,
            isNamedAccount: req.user!.isNamedAccount,
          });
          const outMessage = {
            id: String(row.id),
            sender: 'me' as const,
            text: String(row.body),
            time: timeStr,
            read: true,
            createdAt: createdAtIso,
            attachment: attPayload,
            senderUserId: req.user!.id,
            senderNumioNumber: senderNum,
            senderName,
            senderIsVerified: Boolean(req.user!.isVerified),
            isSystem: false,
          };

          const memberIds = await getGroupMemberIds(threadId);
          for (const uid of memberIds) {
            realtime.notifyNewMessage({
              userId: uid,
              threadId,
              senderUserId: req.user!.id,
              senderNumioNumber: senderNum,
              message:
                uid === req.user!.id
                  ? outMessage
                  : { ...outMessage, sender: 'them', read: false },
            });
          }

          res.status(201).json({ message: outMessage });
          return;
        }

        const threadFound = await findThreadById(threadId);
        if (!threadFound || String(threadFound.row.owner_user_id) !== req.user!.id) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }

        const peerNum = threadFound.row.peer_numio_number
          ? String(threadFound.row.peer_numio_number)
          : '';
        const peerUserId = threadFound.row.peer_user_id
          ? String(threadFound.row.peer_user_id)
          : null;
        if (peerNum) {
          const blocks = await isBlockedBetween(
            req.user!.id,
            req.user!.numioNumber,
            peerUserId,
            peerNum
          );
          if (blocks.aBlockedB) {
            res.status(403).json({ error: 'لا يمكنك إرسال مرفقات لأن هذا المستخدم محظور.' });
            return;
          }
          if (blocks.bBlockedA) {
            res.status(403).json({ error: 'لا يمكن تسليم المرفق إلى هذا المستخدم حالياً.' });
            return;
          }
        }

        const validPeerId = peerUserId && peerUserId !== req.user!.id ? peerUserId : null;
        const attachmentId = crypto.randomUUID();
        const msgId = crypto.randomUUID();
        const captionText = (parsed.data.caption ?? '').trim();

        const storedMedia = await storage.storeMedia({
          poolGroup: 'site_media',
          buffer: attBuffer,
          fileName: att.fileName,
          mimeType: att.mimeType,
          objectId: attachmentId,
        });

        const isViewOnce =
          Boolean(parsed.data.viewOnce) &&
          (att.kind === 'image' || att.kind === 'video' || att.kind === 'audio');

        await storage.write({
          poolGroup: 'site_data',
          entityType: 'attachment',
          recordId: attachmentId,
          idempotencyKey: `attachment:${attachmentId}`,
          payloadSizeBytes: 256,
          writeFn: async ({ client }) => {
            if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
            await client`
              INSERT INTO message_attachments (
                id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
                duration_sec, content_base64, media_object_id, media_shard_id, is_view_once
              )
              VALUES (
                ${attachmentId},
                ${req.user!.id},
                ${validPeerId},
                ${att.kind},
                ${att.fileName},
                ${att.mimeType},
                ${att.sizeBytes},
                ${att.durationSec},
                NULL,
                ${storedMedia.objectId},
                ${storedMedia.shardId},
                ${isViewOnce}
              )
            `;
            return attachmentId;
          },
        });

        let insertedRow: DbRow | null = null;
        let peerThreadId = '';
        let peerMsgId = '';

        if (validPeerId) {
          const senderNumber = req.user!.numioNumber;
          peerThreadId = `${validPeerId}-num-${senderNumber}`;
          peerMsgId = crypto.randomUUID();
          const senderLabel = req.user!.isNamedAccount
            ? req.user!.displayName.trim() || senderNumber
            : senderNumber;
          const senderInitials = req.user!.isNamedAccount
            ? senderLabel.slice(0, 1) || 'N'
            : 'N';
          const senderSubtitle = req.user!.isNamedAccount ? 'حساب بالاسم' : senderNumber;

          const peerThreadResolved = await ensureDirectThread({
            threadId: peerThreadId,
            ownerUserId: validPeerId,
            peerUserId: req.user!.id,
            peerNumioNumber: senderNumber,
            name: senderLabel,
            initials: senderInitials,
            subtitle: senderSubtitle,
            updateOnConflict: false,
          });

          const saga = await storage.executeSaga([
            {
              name: 'insert_sender_attachment_msg',
              shardId: threadFound.nodeId,
              execute: async () => {
                const rows = await storage.executeOnNode(
                  'site_data',
                  threadFound.nodeId,
                  'write',
                  (sql) => sql`
                    INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read)
                    VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, FALSE)
                    RETURNING id, sender, body, is_read, created_at
                  `
                );
                insertedRow = rows[0] as DbRow;
              },
              compensate: async () => {
                await storage.executeOnNode(
                  'site_data',
                  threadFound.nodeId,
                  'write',
                  (sql) => sql`DELETE FROM messages WHERE id = ${msgId}`
                );
              },
            },
            {
              name: 'insert_peer_attachment_msg',
              shardId: peerThreadResolved.nodeId,
              execute: async () => {
                await storage.executeOnNode(
                  'site_data',
                  peerThreadResolved.nodeId,
                  'write',
                  (sql) => sql`
                    INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read, source_message_id)
                    VALUES (${peerMsgId}, ${peerThreadId}, ${validPeerId}, 'them', ${captionText}, ${attachmentId}, FALSE, ${msgId})
                  `
                );
              },
              compensate: async () => {
                await storage.executeOnNode(
                  'site_data',
                  peerThreadResolved.nodeId,
                  'write',
                  (sql) => sql`DELETE FROM messages WHERE id = ${peerMsgId}`
                );
              },
            },
          ]);
          if (saga.status !== 'committed') {
            throw new ShardUnavailableError(
              saga.note || 'تعذر حفظ رسالة المرفق على جميع العقد المطلوبة.',
              'site_data',
              peerThreadResolved.nodeId
            );
          }
        } else {
          const inserted = await storage.executeOnNode(
            'site_data',
            threadFound.nodeId,
            'write',
            (sql) => sql`
              INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read)
              VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, FALSE)
              RETURNING id, sender, body, is_read, created_at
            `
          );
          insertedRow = inserted[0] as DbRow;
        }

        const row = insertedRow!;
        const createdAtIso =
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
        const timeStr = formatMessageTime(row.created_at);
        const attPayload = {
          id: attachmentId,
          kind: att.kind,
          name: att.fileName,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          durationSec: att.durationSec,
          url: `/api/attachments/${attachmentId}`,
          isViewOnce,
          viewOnceOpened: false,
          viewOnceOpenedAt: null,
        };

        if (validPeerId) {
          realtime.notifyNewMessage({
            userId: validPeerId,
            threadId: peerThreadId,
            senderUserId: req.user!.id,
            senderNumioNumber: req.user!.numioNumber,
            message: {
              id: peerMsgId,
              sender: 'them',
              text: String(row.body),
              time: timeStr,
              read: false,
              createdAt: createdAtIso,
              attachment: attPayload,
            },
          });
        }

        const outMessage = {
          id: String(row.id),
          sender: 'me' as const,
          text: String(row.body),
          time: timeStr,
          read: Boolean(row.is_read),
          createdAt: createdAtIso,
          attachment: attPayload,
        };

        realtime.notifyNewMessage({
          userId: req.user!.id,
          threadId,
          senderUserId: req.user!.id,
          senderNumioNumber: req.user!.numioNumber,
          message: outMessage,
        });

        res.status(201).json({ message: outMessage });
      } catch (err) {
        handleDbError(res, err, 'تعذر رفع المرفق حالياً.');
      }
    }
  );

  // Authenticated attachment download/stream strictly scoped to owner, peer, or group member
  app.get('/api/attachments/:id', requireAuth, async (req: Request, res: Response) => {
    const attachmentId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(attachmentId)) {
      res.status(400).json({ error: 'معرّف المرفق غير صالح.' });
      return;
    }

    try {
      const found = await findAttachmentById(attachmentId);
      if (!found) {
        res.status(404).json({ error: 'المرفق غير موجود.' });
        return;
      }

      const row = found.row;
      const isDirectParticipant =
        String(row.owner_user_id ?? '') === req.user!.id ||
        String(row.peer_user_id ?? '') === req.user!.id;

      let allowed = isDirectParticipant;
      if (!allowed) {
        const storage = getStorageManager();
        const groupCheck = await storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT 1
            FROM messages m
            INNER JOIN group_members gm ON gm.group_id = m.thread_id
            WHERE m.attachment_id = ${attachmentId}
              AND gm.user_id = ${req.user!.id}
            LIMIT 1
          `,
          { strict: true }
        );
        allowed = groupCheck.results.some((r) => r.value.length > 0);
      }

      if (!allowed) {
        res.status(404).json({ error: 'المرفق غير موجود.' });
        return;
      }

      const kind = String(row.kind);
      const fileName = String(row.original_name);
      const mimeType = String(row.mime_type);
      const isViewOnce = Boolean(row.is_view_once);
      const ownerId = String(row.owner_user_id ?? '');

      if (isViewOnce) {
        if (ownerId === req.user!.id) {
          res.status(403).json({ error: 'لا يمكن فتح مرفق العرض لمرة واحدة بعد إرساله.' });
          return;
        }
        if (row.view_once_opened_at) {
          res.status(410).json({ error: 'تم فتح هذا المرفق مسبقاً وانتهت صلاحيته.' });
          return;
        }
        if (String(req.query.openViewOnce ?? '') !== '1') {
          res.status(403).json({ error: 'يجب الضغط لفتح مرفق العرض لمرة واحدة.' });
          return;
        }
        const storage = getStorageManager();
        const consumedRows = (await storage.executeOnNode(
          'site_data',
          found.nodeId,
          'write',
          (sql) => sql`
            UPDATE message_attachments
            SET view_once_opened_at = NOW(), view_once_opened_by = ${req.user!.id}
            WHERE id = ${attachmentId} AND view_once_opened_at IS NULL
            RETURNING view_once_opened_at
          `
        )) as DbRow[];
        if (consumedRows.length === 0) {
          res.status(410).json({ error: 'تم فتح هذا المرفق مسبقاً وانتهت صلاحيته.' });
          return;
        }
        const openedAtIso = toIsoTimestamp(consumedRows[0].view_once_opened_at);
        if (ownerId) {
          realtime.sendToUser(ownerId, {
            type: 'attachment:view_once_opened',
            attachmentId,
            openedAt: openedAtIso,
          });
        }
        realtime.sendToUser(req.user!.id, {
          type: 'attachment:view_once_opened',
          attachmentId,
          openedAt: openedAtIso,
        });
      }

      let bytes: Buffer;
      if (row.media_object_id) {
        const media = await getStorageManager().readMedia({
          poolGroup: 'site_media',
          objectId: String(row.media_object_id),
        });
        if (!media) {
          res.status(404).json({ error: 'ملف المرفق غير متاح في مستودع الوسائط.' });
          return;
        }
        bytes = media.buffer;
      } else if (row.content_base64) {
        bytes = Buffer.from(String(row.content_base64), 'base64');
      } else {
        res.status(404).json({ error: 'ملف المرفق غير موجود.' });
        return;
      }

      const inline = kind === 'image' || kind === 'audio' || kind === 'video';
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (isViewOnce) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
      } else {
        res.setHeader('Cache-Control', 'private, max-age=3600');
      }
      res.setHeader('Content-Disposition', buildSafeContentDisposition(fileName, inline));
      res.end(bytes);
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المرفق.');
    }
  });

  // Delete a conversation (thread + its messages for this user; archive to panel_data admin_trash)
  app.delete('/api/threads/:threadId', requireAuth, async (req: Request, res: Response) => {
    const threadId = String(req.params.threadId ?? '').trim();
    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const userId = req.user!.id;
      const ownerNumioNumber = req.user!.numioNumber;
      const ownerDisplayName = req.user!.displayName || ownerNumioNumber;

      const [groupMembership, preloadedThread] = await Promise.all([
        getGroupMembership(threadId, userId),
        findThreadById(threadId),
      ]);
      if (groupMembership) {
        const leaveResult = await performLeaveGroup({
          groupId: threadId,
          userId,
          userNumioNumber: ownerNumioNumber,
          userDisplayName: ownerDisplayName,
          userIsNamedAccount: req.user!.isNamedAccount,
          realtime,
        });
        if (!leaveResult.ok) {
          res.status(leaveResult.status).json({ error: leaveResult.error });
          return;
        }
        res.json(leaveResult);
        return;
      }

      const threadFound = preloadedThread;
      if (!threadFound || String(threadFound.row.owner_user_id) !== userId) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const threadRow = threadFound.row;
      const peerNumioNumber = threadRow.peer_numio_number
        ? String(threadRow.peer_numio_number)
        : null;
      const [contactsMap, peerFound, msgRows] = await Promise.all([
        fetchUserContactsMap(userId),
        peerNumioNumber ? findUserByNumioNumber(peerNumioNumber) : Promise.resolve(null),
        storage.executeOnNode(
          'site_data',
          threadFound.nodeId,
          'read',
          (sql) => sql`
            SELECT id, sender, body, deleted_for_all, created_at, attachment_id, call_meta
            FROM messages
            WHERE thread_id = ${threadId}
            ORDER BY created_at ASC
            LIMIT 1000
          `
        ) as Promise<DbRow[]>,
      ]);
      const peerNickname = peerNumioNumber ? (contactsMap.get(peerNumioNumber) ?? '') : '';
      const peerDisplay = peerFound?.row.display_name
        ? String(peerFound.row.display_name).trim()
        : '';
      const threadName = String(threadRow.name ?? '').trim();
      const peerName = peerNickname || peerDisplay || threadName || peerNumioNumber || 'محادثة';

      const attIds = msgRows
        .map((m) => (m.attachment_id ? String(m.attachment_id) : ''))
        .filter(Boolean);
      const attMap =
        attIds.length > 0 ? await fetchAttachmentMetaMap(attIds) : new Map<string, DbRow>();

      const archivedMessages = msgRows.map((m) => {
        const att = m.attachment_id ? attMap.get(String(m.attachment_id)) : undefined;
        return {
          id: String(m.id),
          sender: String(m.sender) === 'me' ? 'me' : 'them',
          body: String(m.body ?? ''),
          createdAt: toIsoTimestamp(m.created_at),
          deletedForAll: Boolean(m.deleted_for_all),
          attachment: m.attachment_id
            ? {
                id: String(m.attachment_id),
                kind: String(att?.kind ?? 'file'),
                name: String(att?.original_name ?? ''),
                mimeType: String(att?.mime_type ?? ''),
                sizeBytes: Number(att?.size_bytes ?? 0),
                durationSec:
                  att?.duration_sec !== null && att?.duration_sec !== undefined
                    ? Number(att.duration_sec)
                    : null,
              }
            : null,
          callMeta: parseCallMeta(m.call_meta),
        };
      });

      const threadPayload = {
        threadId,
        messageCount: archivedMessages.length,
        messages: archivedMessages,
      };
      const threadTitle = `محادثة مع ${peerName}${peerNumioNumber && peerName !== peerNumioNumber ? ` (${peerNumioNumber})` : ''}`;

      const [, deletedRows] = await Promise.all([
        archiveToPanelTrash({
          ownerUserId: userId,
          ownerNumioNumber,
          ownerDisplayName,
          itemType: 'thread',
          title: threadTitle,
          peerNumioNumber,
          peerName,
          payload: threadPayload,
        }),
        storage.executeOnNode(
          'site_data',
          threadFound.nodeId,
          'write',
          (sql) => sql`
            DELETE FROM threads
            WHERE id = ${threadId} AND owner_user_id = ${userId}
            RETURNING id
          `
        ),
      ]);
      if (deletedRows.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      realtime.broadcastThreadDeleted({ userId, threadId });
      runInBackground(
        (async () => {
          await storage.getRegistry().markDeleted('site_data', 'thread', threadId).catch(() => {});
          if (attIds.length > 0) {
            await markViewOnceAttachmentsDeleted(attIds);
            await moveAttachmentsToPanelIfUnreferenced(attIds);
          }
        })()
      );
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف المحادثة.');
    }
  });

  // Delete a message (scope=me removes only for current user; scope=everyone removes for both sides)
  app.delete(
    '/api/threads/:threadId/messages/:messageId',
    requireAuth,
    async (req: Request, res: Response) => {
      const threadId = String(req.params.threadId ?? '').trim();
      const messageId = String(req.params.messageId ?? '').trim();
      const scope = String(req.query.scope ?? 'me') === 'everyone' ? 'everyone' : 'me';

      if (!threadId || threadId.length > 120 || !UUID_REGEX.test(messageId)) {
        res.status(400).json({ error: 'معرّف المحادثة أو الرسالة غير صالح.' });
        return;
      }

      try {
        await ensureSchema();
        const storage = getStorageManager();
        const userId = req.user!.id;
        const ownerNumioNumber = req.user!.numioNumber;
        const ownerDisplayName = req.user!.displayName || ownerNumioNumber;

        const [groupMembership, preloadedThread] = await Promise.all([
          getGroupMembership(threadId, userId),
          findThreadById(threadId),
        ]);
        if (groupMembership) {
          if (!preloadedThread) {
            res.status(404).json({ error: 'المجموعة غير موجودة.' });
            return;
          }
          const gMsgRows = (await storage.executeOnNode(
            'site_data',
            preloadedThread.nodeId,
            'read',
            (sql) => sql`
              SELECT m.id, m.sender_user_id, m.attachment_id, COALESCE(m.is_system, FALSE) AS is_system,
                     t.pinned_message_id, gm_author.role AS author_role
              FROM messages m
              INNER JOIN threads t ON t.id = m.thread_id
              LEFT JOIN group_members gm_author
                ON gm_author.group_id = m.thread_id AND gm_author.user_id = m.sender_user_id
              WHERE m.id = ${messageId} AND m.thread_id = ${threadId}
              LIMIT 1
            `
          )) as DbRow[];
          if (gMsgRows.length === 0) {
            res.status(404).json({ error: 'الرسالة غير موجودة.' });
            return;
          }
          const gMsg = gMsgRows[0];
          const authorId = gMsg.sender_user_id ? String(gMsg.sender_user_id) : '';
          const authorRole = gMsg.author_role ? String(gMsg.author_role) : 'member';
          if (scope === 'everyone') {
            if (Boolean(gMsg.is_system)) {
              res.status(403).json({ error: 'لا يمكن حذف رسائل النظام.' });
              return;
            }
            const isOwnMsg = authorId === userId;
            const canModerate =
              (groupMembership.role === 'owner' && authorId !== userId) ||
              (groupMembership.role === 'admin' && authorRole !== 'owner' && authorRole !== 'admin');
            if (!isOwnMsg && !canModerate) {
              res.status(403).json({ error: 'لا تملك صلاحية حذف هذه الرسالة لدى الجميع.' });
              return;
            }
            const deletedAttId = gMsg.attachment_id ? String(gMsg.attachment_id) : '';
            const wasPinned = String(gMsg.pinned_message_id ?? '') === messageId;
            await storage.executeOnNode('site_data', preloadedThread.nodeId, 'write', (sql) =>
              wasPinned
                ? sql.transaction([
                    sql`
                      UPDATE messages
                      SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
                      WHERE id = ${messageId} AND thread_id = ${threadId}
                    `,
                    sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`,
                  ])
                : sql`
                    UPDATE messages
                    SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
                    WHERE id = ${messageId} AND thread_id = ${threadId}
                  `
            );
            runInBackground(
              (async () => {
                const tasks: Promise<unknown>[] = [
                  getGroupMemberIds(threadId).then((memberIds) => {
                    for (const uid of memberIds) {
                      if (wasPinned) {
                        realtime.broadcastPinChanged({
                          userId: uid,
                          threadId,
                          pinnedMessageId: null,
                        });
                      }
                      realtime.broadcastMessageDeleted({
                        userId: uid,
                        threadId,
                        messageId,
                        mode: 'everyone',
                      });
                    }
                  }),
                ];
                if (deletedAttId) {
                  tasks.push(
                    (async () => {
                      await markViewOnceAttachmentsDeleted([deletedAttId]);
                      await moveAttachmentsToPanelIfUnreferenced([deletedAttId]);
                    })()
                  );
                }
                await Promise.all(tasks);
              })()
            );
            res.json({ ok: true, mode: 'everyone', messageId });
            return;
          }
          await storage.executeOnNode('site_data', preloadedThread.nodeId, 'write', (sql) => sql`
            INSERT INTO group_message_deletions (message_id, user_id)
            VALUES (${messageId}, ${userId})
            ON CONFLICT (message_id, user_id) DO NOTHING
          `);
          realtime.broadcastMessageDeleted({
            userId,
            threadId,
            messageId,
            mode: 'me',
          });
          res.json({ ok: true, mode: 'me', messageId });
          return;
        }

        const threadFound = preloadedThread;
        if (!threadFound || String(threadFound.row.owner_user_id) !== userId) {
          res.status(404).json({ error: 'الرسالة غير موجودة.' });
          return;
        }

        const ownership = (await storage.executeOnNode(
          'site_data',
          threadFound.nodeId,
          'read',
          (sql) => sql`
            SELECT id, sender, thread_id, body, created_at, attachment_id, call_meta, deleted_for_all
            FROM messages
            WHERE id = ${messageId} AND thread_id = ${threadId}
            LIMIT 1
          `
        )) as DbRow[];

        if (ownership.length === 0) {
          res.status(404).json({ error: 'الرسالة غير موجودة.' });
          return;
        }

        const msgRow = ownership[0];
        const alreadyDeletedForAll = Boolean(msgRow.deleted_for_all);
        const peerNumioNumber = threadFound.row.peer_numio_number
          ? String(threadFound.row.peer_numio_number)
          : null;
        const [contactsMap, peerFound, attMap] = await Promise.all([
          fetchUserContactsMap(userId),
          peerNumioNumber ? findUserByNumioNumber(peerNumioNumber) : Promise.resolve(null),
          msgRow.attachment_id
            ? fetchAttachmentMetaMap([String(msgRow.attachment_id)])
            : Promise.resolve(new Map<string, DbRow>()),
        ]);
        const peerNickname = peerNumioNumber ? (contactsMap.get(peerNumioNumber) ?? '') : '';
        const peerDisplay = peerFound?.row.display_name
          ? String(peerFound.row.display_name).trim()
          : '';
        const threadName = String(threadFound.row.name ?? '').trim();
        const peerName = peerNickname || peerDisplay || threadName || peerNumioNumber || 'محادثة';
        const callMeta = parseCallMeta(msgRow.call_meta);
        const bodyText = String(msgRow.body ?? '');
        const att = msgRow.attachment_id ? attMap.get(String(msgRow.attachment_id)) : undefined;
        const attMeta = msgRow.attachment_id
          ? {
              id: String(msgRow.attachment_id),
              kind: String(att?.kind ?? 'file'),
              name: String(att?.original_name ?? ''),
              mimeType: String(att?.mime_type ?? ''),
              sizeBytes: Number(att?.size_bytes ?? 0),
              durationSec:
                att?.duration_sec !== null && att?.duration_sec !== undefined
                  ? Number(att.duration_sec)
                  : null,
            }
          : null;

        const archiveMsg = async () => {
          if (alreadyDeletedForAll) return;
          await archiveToPanelTrash({
            ownerUserId: userId,
            ownerNumioNumber,
            ownerDisplayName,
            itemType: 'message',
            title: buildTrashMessageTitle({
              body: bodyText,
              attKind: attMeta?.kind ?? null,
              attName: attMeta?.name ?? null,
              callMeta,
            }),
            peerNumioNumber,
            peerName,
            payload: {
              messageId: String(msgRow.id),
              threadId,
              scope,
              sender: String(msgRow.sender) === 'me' ? 'me' : 'them',
              body: bodyText,
              createdAt: toIsoTimestamp(msgRow.created_at),
              attachment: attMeta,
              callMeta,
            },
          });
        };

        if (scope === 'everyone') {
          if (msgRow.sender !== 'me') {
            res.status(403).json({ error: 'يمكنك حذف رسائلك أنت فقط لدى الجميع.' });
            return;
          }

          const wasPinned = String(threadFound.row.pinned_message_id ?? '') === messageId;
          const deletedAttId = msgRow.attachment_id ? String(msgRow.attachment_id) : '';
          const [, , peerUpdatedRes] = await Promise.all([
            archiveMsg(),
            storage.executeOnNode('site_data', threadFound.nodeId, 'write', (sql) =>
              wasPinned
                ? sql.transaction([
                    sql`
                      UPDATE messages
                      SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
                      WHERE id = ${messageId}
                    `,
                    sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`,
                  ])
                : sql`
                    UPDATE messages
                    SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
                    WHERE id = ${messageId}
                  `
            ),
            storage.queryAll(
              'site_data',
              (sql) => sql`
                UPDATE messages
                SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW(), is_read = TRUE
                WHERE source_message_id = ${messageId}
                RETURNING id, thread_id, user_id
              `,
              { strict: false, kind: 'write' }
            ),
          ]);

          if (wasPinned) {
            realtime.broadcastPinChanged({
              userId,
              threadId,
              pinnedMessageId: null,
            });
          }

          const peerRows = peerUpdatedRes.results.flatMap((pr) =>
            pr.value.map((pRow) => ({ nodeId: pr.nodeId, pRow }))
          );
          for (const { pRow } of peerRows) {
            const pUserId = String(pRow.user_id ?? '');
            const pThreadId = String(pRow.thread_id ?? '');
            const pMsgId = String(pRow.id ?? '');
            if (!pUserId || !pThreadId || !pMsgId) continue;
            realtime.broadcastMessageDeleted({
              userId: pUserId,
              threadId: pThreadId,
              messageId: pMsgId,
              mode: 'everyone',
            });
          }

          realtime.broadcastMessageDeleted({
            userId,
            threadId,
            messageId,
            mode: 'everyone',
          });

          runInBackground(
            (async () => {
              const tasks: Promise<unknown>[] = peerRows.map(async ({ nodeId, pRow }) => {
                const pUserId = String(pRow.user_id ?? '');
                const pThreadId = String(pRow.thread_id ?? '');
                const pMsgId = String(pRow.id ?? '');
                if (!pUserId || !pThreadId || !pMsgId) return;
                const clearedPin = await storage.executeOnNode(
                  'site_data',
                  nodeId,
                  'write',
                  (sql) => sql`
                    UPDATE threads
                    SET pinned_message_id = NULL
                    WHERE id = ${pThreadId} AND pinned_message_id = ${pMsgId}
                    RETURNING id
                  `
                );
                if (clearedPin.length > 0) {
                  realtime.broadcastPinChanged({
                    userId: pUserId,
                    threadId: pThreadId,
                    pinnedMessageId: null,
                  });
                }
              });
              if (deletedAttId) {
                tasks.push(
                  (async () => {
                    await markViewOnceAttachmentsDeleted([deletedAttId]);
                    await moveAttachmentsToPanelIfUnreferenced([deletedAttId]);
                  })()
                );
              }
              await Promise.all(tasks);
            })()
          );

          res.json({ ok: true, mode: 'everyone', messageId });
          return;
        }

        // Delete for me only
        const wasPinned = String(threadFound.row.pinned_message_id ?? '') === messageId;
        const deletedAttId = msgRow.attachment_id ? String(msgRow.attachment_id) : '';
        await Promise.all([
          archiveMsg(),
          storage.executeOnNode('site_data', threadFound.nodeId, 'write', (sql) =>
            wasPinned
              ? sql.transaction([
                  sql`DELETE FROM messages WHERE id = ${messageId} AND thread_id = ${threadId}`,
                  sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`,
                ])
              : sql`DELETE FROM messages WHERE id = ${messageId} AND thread_id = ${threadId}`
          ),
        ]);

        if (wasPinned) {
          realtime.broadcastPinChanged({
            userId,
            threadId,
            pinnedMessageId: null,
          });
        }
        realtime.broadcastMessageDeleted({
          userId,
          threadId,
          messageId,
          mode: 'me',
        });

        if (deletedAttId) {
          runInBackground(
            (async () => {
              await markViewOnceAttachmentsDeleted([deletedAttId]);
              await moveAttachmentsToPanelIfUnreferenced([deletedAttId]);
            })()
          );
        }

        res.json({ ok: true, mode: 'me', messageId });
      } catch (err) {
        handleDbError(res, err, 'تعذر حذف الرسالة.');
      }
    }
  );

  // Pin or unpin a SINGLE message in a conversation (replaces previous pin automatically)
  app.post('/api/threads/:threadId/pin', requireAuth, async (req: Request, res: Response) => {
    const threadId = String(req.params.threadId ?? '').trim();
    const rawMsgId = req.body?.messageId;
    const messageId =
      typeof rawMsgId === 'string' && rawMsgId.trim() ? rawMsgId.trim() : null;

    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }
    if (messageId && !UUID_REGEX.test(messageId)) {
      res.status(400).json({ error: 'معرّف الرسالة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const groupMembership = await getGroupMembership(threadId, req.user!.id);
      if (groupMembership) {
        const groupThread = await findThreadById(threadId);
        if (!groupThread) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (groupMembership.role !== 'owner' && groupMembership.role !== 'admin') {
          res.status(403).json({ error: 'تثبيت الرسائل متاح للمشرفين فقط.' });
          return;
        }
        if (messageId) {
          const msgCheck = await storage.executeOnNode('site_data', groupThread.nodeId, 'read', (sql) => sql`
            SELECT id, deleted_for_all FROM messages
            WHERE id = ${messageId} AND thread_id = ${threadId}
            LIMIT 1
          `);
          if (msgCheck.length === 0) {
            res.status(404).json({ error: 'الرسالة غير موجودة في هذه المجموعة.' });
            return;
          }
          if (msgCheck[0].deleted_for_all) {
            res.status(400).json({ error: 'لا يمكن تثبيت رسالة محذوفة.' });
            return;
          }
        }
        await storage.executeOnNode('site_data', groupThread.nodeId, 'write', (sql) => sql`
          UPDATE threads SET pinned_message_id = ${messageId} WHERE id = ${threadId}
        `);
        const memberIds = await getGroupMemberIds(threadId);
        for (const uid of memberIds) {
          realtime.broadcastPinChanged({
            userId: uid,
            threadId,
            pinnedMessageId: messageId,
          });
        }
        res.json({ ok: true, pinnedMessageId: messageId });
        return;
      }

      const threadFound = await findThreadById(threadId);
      if (!threadFound || String(threadFound.row.owner_user_id) !== req.user!.id) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      let sourceMsgId: string | null = null;
      if (messageId) {
        const msgCheck = await storage.executeOnNode('site_data', threadFound.nodeId, 'read', (sql) => sql`
          SELECT id, source_message_id, deleted_for_all FROM messages
          WHERE id = ${messageId} AND thread_id = ${threadId}
          LIMIT 1
        `);
        if (msgCheck.length === 0) {
          res.status(404).json({ error: 'الرسالة غير موجودة في هذه المحادثة.' });
          return;
        }
        if (msgCheck[0].deleted_for_all) {
          res.status(400).json({ error: 'لا يمكن تثبيت رسالة محذوفة.' });
          return;
        }
        sourceMsgId = msgCheck[0].source_message_id
          ? String(msgCheck[0].source_message_id)
          : null;
      }

      await storage.executeOnNode('site_data', threadFound.nodeId, 'write', (sql) => sql`
        UPDATE threads SET pinned_message_id = ${messageId} WHERE id = ${threadId}
      `);

      realtime.broadcastPinChanged({
        userId: req.user!.id,
        threadId,
        pinnedMessageId: messageId,
      });

      const peerUserId = threadFound.row.peer_user_id
        ? String(threadFound.row.peer_user_id)
        : null;
      if (peerUserId && peerUserId !== req.user!.id) {
        const peerThreadId = `${peerUserId}-num-${req.user!.numioNumber}`;
        const peerThread = await findThreadById(peerThreadId);
        if (peerThread && String(peerThread.row.owner_user_id) === peerUserId) {
          let peerPinnedId: string | null = null;
          if (messageId) {
            const mirrorRows = await storage.executeOnNode(
              'site_data',
              peerThread.nodeId,
              'read',
              (sql) => sql`
                SELECT id FROM messages
                WHERE thread_id = ${peerThreadId}
                  AND (source_message_id = ${messageId} OR id = ${sourceMsgId})
                LIMIT 1
              `
            );
            if (mirrorRows.length > 0) {
              peerPinnedId = String(mirrorRows[0].id);
            }
          }

          await storage.executeOnNode('site_data', peerThread.nodeId, 'write', (sql) => sql`
            UPDATE threads
            SET pinned_message_id = ${peerPinnedId}
            WHERE id = ${peerThreadId} AND owner_user_id = ${peerUserId}
          `);
          realtime.broadcastPinChanged({
            userId: peerUserId,
            threadId: peerThreadId,
            pinnedMessageId: peerPinnedId,
          });
        }
      }

      res.json({ ok: true, pinnedMessageId: messageId });
    } catch (err) {
      handleDbError(res, err, 'تعذر تثبيت الرسالة.');
    }
  });

  // Blocked users management (Account tab + Chat/Contacts block action)
  app.get('/api/blocks', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const [{ results }, contactsMap] = await Promise.all([
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT id, blocked_numio_number, display_label, created_at
            FROM blocked_users
            WHERE blocker_user_id = ${req.user!.id}
            ORDER BY created_at DESC
          `,
          { strict: false }
        ),
        fetchUserContactsMap(req.user!.id),
      ]);
      const rows: DbRow[] = [];
      const seen = new Set<string>();
      for (const r of results) {
        for (const row of r.value) {
          const id = String(row.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rows.push(row as DbRow);
        }
      }
      rows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      res.json({
        blocks: rows.map((r) => {
          const num = String(r.blocked_numio_number);
          return {
            id: String(r.id),
            numioNumber: num,
            label:
              String(r.display_label ?? '').trim() ||
              (contactsMap.get(num) ?? '').trim() ||
              num,
            createdAt: String(r.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل قائمة المحظورين.');
    }
  });

  app.post('/api/blocks', requireAuth, async (req: Request, res: Response) => {
    const parsed = z
      .object({
        numioNumber: accountNumberSchema,
        label: z.string().trim().max(50).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رقم غير صالح.' });
      return;
    }

    const { numioNumber, label } = parsed.data;
    if (numioNumber === req.user!.numioNumber) {
      res.status(400).json({ error: 'لا يمكنك حظر رقمك الشخصي.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const peerFound = await findUserByNumioNumber(numioNumber);
      const blockedUserId = peerFound?.row.id ? String(peerFound.row.id) : null;
      const finalLabel = label && label.length > 0 ? label : null;

      const existingRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, display_label, created_at FROM blocked_users
          WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${numioNumber}
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = existingRes.results.find((r) => r.value.length > 0);
      let r: DbRow;
      if (hit) {
        const existingRow = hit.value[0] as DbRow;
        const updated = await storage.executeOnNode('site_data', hit.nodeId, 'write', (sql) => sql`
          UPDATE blocked_users
          SET display_label = COALESCE(${finalLabel}, display_label)
          WHERE id = ${String(existingRow.id)}
          RETURNING id, blocked_numio_number, display_label, created_at
        `);
        r = updated[0] as DbRow;
      } else {
        const blockId = crypto.randomUUID();
        const written = await storage.write({
          poolGroup: 'site_data',
          entityType: 'block',
          recordId: blockId,
          idempotencyKey: `block:${req.user!.id}:${numioNumber}`,
          payloadSizeBytes: 128,
          writeFn: async ({ client }) => {
            if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
            const rows = await client`
              INSERT INTO blocked_users (id, blocker_user_id, blocked_user_id, blocked_numio_number, display_label)
              VALUES (${blockId}, ${req.user!.id}, ${blockedUserId}, ${numioNumber}, ${finalLabel})
              RETURNING id, blocked_numio_number, display_label, created_at
            `;
            return rows[0] as DbRow;
          },
        });
        r = written.result;
      }

      realtime.broadcastBlockChanged({
        userId: req.user!.id,
        blockedNumioNumber: numioNumber,
        blocked: true,
      });

      res.status(201).json({
        block: {
          id: String(r.id),
          numioNumber: String(r.blocked_numio_number),
          label: String(r.display_label ?? '').trim() || String(r.blocked_numio_number),
          createdAt: String(r.created_at),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر حظر المستخدم.');
    }
  });

  app.delete('/api/blocks/:numioNumber', requireAuth, async (req: Request, res: Response) => {
    const cleanNum = normalizeNumioNumber(String(req.params.numioNumber ?? ''));
    if (!/^\d{1,20}$/.test(cleanNum)) {
      res.status(400).json({ error: 'رقم غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const delRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          DELETE FROM blocked_users
          WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${cleanNum}
          RETURNING id
        `,
        { strict: true, kind: 'write' }
      );
      for (const dr of delRes.results) {
        for (const row of dr.value) {
          await storage.getRegistry().markDeleted('site_data', 'block', String(row.id)).catch(() => {});
        }
      }
      realtime.broadcastBlockChanged({
        userId: req.user!.id,
        blockedNumioNumber: cleanNum,
        blocked: false,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إلغاء الحظر.');
    }
  });

  // ------------------------------------------------------------------
  // Comprehensive Admin Dashboard Endpoints (control plane -> panel_data)
  // Access strictly via authenticated ADMIN_NUMBER account session.
  // ------------------------------------------------------------------
  app.get(['/admin', '/admin/*'], (_req: Request, res: Response) => {
    res.redirect(302, '/');
  });

  app.post('/api/admin/portal/enter', requireAdmin, async (req: Request, res: Response) => {
    const parsed = z.object({ numioNumber: accountNumberSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'يرجى إدخال رقم صحيح.' });
      return;
    }

    const adminSessionId = req.sessionId;
    if (!adminSessionId) {
      res.status(401).json({ error: 'جلسة الإدارة غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      await ensureSessionVaultReady();
      const targetNum = parsed.data.numioNumber;
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, numio_number, display_name, email, password_hash,
                 totp_enabled, who_can_call, who_can_see_avatar,
                 who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
                 avatar_version, is_named_account, is_verified, is_vip, is_banned
          FROM users
          WHERE numio_number = ${targetNum}
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = results.find((r) => r.value.length > 0);
      if (!hit) {
        res.status(404).json({ error: 'لا يوجد حساب مسجل بهذا الرقم.' });
        return;
      }

      const targetRow = hit.value[0] as Record<string, unknown>;
      const targetUser = mapUserRowToAuthenticatedUser(targetRow);
      if (targetUser.isAdmin) {
        res.status(400).json({ error: 'لا يمكن التبديل إلى حساب الإدارة عبر بوابة الدخول.' });
        return;
      }

      const portalToken = mintPortalToken(targetUser.id, adminSessionId);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'دخول عبر بوابة الحسابات',
        target: targetUser.numioNumber,
        details: `displayName=${targetUser.displayName}`,
      });

      res.json({
        user: targetUser,
        portalToken,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر فتح الحساب عبر بوابة الدخول.');
    }
  });

  app.get('/api/admin/portal/view-once', requireAdmin, async (req: Request, res: Response) => {
    const ownerNumber = String(req.query.owner ?? '').trim();
    if (!ownerNumber || ownerNumber.length > 32) {
      res.status(400).json({ error: 'يرجى تحديد رقم الحساب.' });
      return;
    }

    try {
      await ensureSchema();
      const targetFound = await findUserByNumioNumber(ownerNumber);
      if (!targetFound) {
        res.status(404).json({ error: 'الحساب غير موجود.' });
        return;
      }
      const targetUserId = String(targetFound.row.id);
      const storage = getStorageManager();

      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
                 duration_sec, is_view_once, view_once_opened_at, view_once_opened_by,
                 view_once_deleted_at, created_at
          FROM message_attachments
          WHERE is_view_once = TRUE
            AND (owner_user_id = ${targetUserId} OR peer_user_id = ${targetUserId})
          ORDER BY created_at DESC
          LIMIT 200
        `,
        { strict: false }
      );

      const seen = new Set<string>();
      const rawRows: DbRow[] = [];
      for (const r of results) {
        for (const row of r.value) {
          const id = String(row.id ?? '');
          if (!id || seen.has(id)) continue;
          seen.add(id);
          rawRows.push(row as DbRow);
        }
      }

      if (isPanelDatabaseConfigured()) {
        await ensurePanelSchema();
        const panelRes = await storage.queryAll(
          'panel_data',
          (sql) => sql`
            SELECT id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes,
                   duration_sec, is_view_once, view_once_opened_at, view_once_opened_by,
                   view_once_deleted_at, created_at
            FROM panel_attachments
            WHERE is_view_once = TRUE
              AND (owner_user_id = ${targetUserId} OR peer_user_id = ${targetUserId})
            ORDER BY created_at DESC
            LIMIT 200
          `,
          { strict: false }
        );
        for (const r of panelRes.results) {
          for (const row of r.value) {
            const id = String(row.id ?? '');
            if (!id || seen.has(id)) continue;
            seen.add(id);
            rawRows.push(row as DbRow);
          }
        }
      }
      rawRows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );

      const userIds = Array.from(
        new Set(
          rawRows
            .flatMap((r) => [
              r.owner_user_id ? String(r.owner_user_id) : '',
              r.peer_user_id ? String(r.peer_user_id) : '',
              r.view_once_opened_by ? String(r.view_once_opened_by) : '',
            ])
            .filter(Boolean)
        )
      );
      const usersMap = await fetchUsersMapByIds(userIds);

      const items = rawRows.map((r) => {
        const senderId = String(r.owner_user_id ?? '');
        const peerId = r.peer_user_id ? String(r.peer_user_id) : null;
        const openedById = r.view_once_opened_by ? String(r.view_once_opened_by) : null;
        const isSent = senderId === targetUserId;
        const otherId = isSent ? peerId : senderId;
        const otherUser = otherId ? usersMap.get(otherId) : undefined;
        const openedByUser = openedById ? usersMap.get(openedById) : undefined;
        const openedAt = r.view_once_opened_at ? toIsoTimestamp(r.view_once_opened_at) : null;
        const deletedAt = r.view_once_deleted_at ? toIsoTimestamp(r.view_once_deleted_at) : null;
        return {
          id: String(r.id),
          kind: String(r.kind) as 'image' | 'video' | 'audio' | 'file',
          name: String(r.original_name),
          mimeType: String(r.mime_type),
          sizeBytes: Number(r.size_bytes ?? 0),
          durationSec:
            r.duration_sec !== null && r.duration_sec !== undefined ? Number(r.duration_sec) : null,
          direction: isSent ? ('sent' as const) : ('received' as const),
          peerName: otherUser?.display_name
            ? String(otherUser.display_name)
            : otherUser?.numio_number
              ? String(otherUser.numio_number)
              : null,
          peerNumioNumber: otherUser?.numio_number ? String(otherUser.numio_number) : null,
          isOpened: Boolean(openedAt),
          openedAt,
          openedByNumber: openedByUser?.numio_number ? String(openedByUser.numio_number) : null,
          isDeleted: Boolean(deletedAt),
          deletedAt,
          createdAt: toIsoTimestamp(r.created_at),
        };
      });

      res.json({ items });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل مرفقات العرض لمرة واحدة.');
    }
  });

  app.post('/api/admin/logout', requireAdmin, async (req: Request, res: Response) => {
    try {
      await revokeAdminSessionByHash(req.adminSessionTokenHash, req, res);
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنهاء جلسة الإدارة.');
    }
  });

  const adminActorLabel = (req: Request) => req.user?.numioNumber || 'admin';

  app.get('/api/admin/overview', requireAdmin, async (_req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const primaryNodeId = storage.getPrimaryNode('site_data').nodeId;

      const [siteBatchRes, recentLogsRes] = await Promise.all([
        storage.queryAll(
          'site_data',
          (sql) =>
            sql.transaction([
              sql`
                SELECT
                  COUNT(*)::int AS total_users,
                  COUNT(*) FILTER (WHERE email IS NOT NULL)::int AS with_email,
                  COUNT(*) FILTER (WHERE password_hash IS NOT NULL)::int AS with_password,
                  COUNT(*) FILTER (WHERE totp_enabled = TRUE)::int AS with_2fa,
                  COUNT(*) FILTER (WHERE is_banned = TRUE)::int AS banned_users,
                  COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS new_7d
                FROM users
              `,
              sql`SELECT COUNT(*)::int AS active_sessions FROM sessions WHERE revoked_at IS NULL AND expires_at > NOW()`,
              sql`
                SELECT
                  COUNT(*)::int AS total_messages,
                  COUNT(*) FILTER (WHERE deleted_for_all = TRUE)::int AS deleted_messages,
                  COUNT(*) FILTER (WHERE attachment_id IS NOT NULL)::int AS attachment_messages,
                  COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS msgs_7d
                FROM messages
              `,
              sql`SELECT COUNT(*)::int AS total_threads FROM threads WHERE owner_user_id IS NOT NULL`,
              sql`SELECT COUNT(*)::int AS total_contacts FROM contacts`,
              sql`SELECT COUNT(*)::int AS total_blocks FROM blocked_users`,
              sql`
                SELECT
                  COUNT(*)::int AS total_attachments,
                  COALESCE(SUM(size_bytes), 0)::bigint AS total_bytes,
                  COUNT(*) FILTER (WHERE kind = 'image')::int AS images_count,
                  COUNT(*) FILTER (WHERE kind = 'file')::int AS files_count,
                  COUNT(*) FILTER (WHERE kind = 'audio')::int AS audio_count
                FROM message_attachments
              `,
              sql`
                SELECT
                  COUNT(*)::int AS total_calls,
                  COUNT(*) FILTER (WHERE call_type = 'video')::int AS video_calls,
                  COUNT(*) FILTER (WHERE call_type = 'audio')::int AS audio_calls,
                  COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_calls,
                  COALESCE(SUM(duration_sec), 0)::int AS total_duration_sec
                FROM call_logs
              `,
              sql`
                SELECT TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS cnt
                FROM users
                WHERE created_at >= NOW() - INTERVAL '13 days'
                GROUP BY 1
              `,
              sql`
                SELECT TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS cnt
                FROM messages
                WHERE created_at >= NOW() - INTERVAL '13 days'
                GROUP BY 1
              `,
              sql`
                SELECT LEFT(numio_number, 2) AS prefix, COUNT(*)::int AS cnt
                FROM users
                WHERE numio_number IS NOT NULL AND LENGTH(numio_number) >= 2
                GROUP BY 1
              `,
              sql`
                SELECT id, numio_number, display_name,
                       (email IS NOT NULL) AS has_email,
                       (password_hash IS NOT NULL) AS has_password,
                       totp_enabled, is_banned, created_at
                FROM users
                ORDER BY created_at DESC
                LIMIT 10
              `,
              sql`SELECT key, value FROM app_settings WHERE key IN ('allowed_prefixes', 'site_config')`,
            ]),
          { strict: false }
        ),
        isPanelDatabaseConfigured()
          ? ensurePanelSchema().then(() =>
              storage.queryAll(
                'panel_data',
                (sql) => sql`
                  SELECT id, actor_label, action, target, details, created_at
                  FROM admin_audit_logs
                  ORDER BY created_at DESC
                  LIMIT 10
                `,
                { strict: false }
              )
            )
          : Promise.resolve({ results: [], failedNodes: [] }),
      ]);

      const extractBatch = (idx: number) => ({
        results: siteBatchRes.results.map((r) => ({
          value: ((r.value as Array<Array<Record<string, unknown>>>)[idx] ?? []) as Array<
            Record<string, unknown>
          >,
        })),
      });

      const userStatsRes = extractBatch(0);
      const sessionCountRes = extractBatch(1);
      const msgStatsRes = extractBatch(2);
      const threadCountRes = extractBatch(3);
      const contactCountRes = extractBatch(4);
      const blockCountRes = extractBatch(5);
      const attStatsRes = extractBatch(6);
      const callStatsRes = extractBatch(7);
      const dailyUsersRes = extractBatch(8);
      const dailyMsgsRes = extractBatch(9);
      const prefixDistRes = extractBatch(10);
      const recentUsersRes = extractBatch(11);

      const primaryResult =
        siteBatchRes.results.find((r) => r.nodeId === primaryNodeId) ?? siteBatchRes.results[0];
      const settingsRows = ((primaryResult?.value as Array<Array<Record<string, unknown>>> | undefined)?.[12] ??
        []) as Array<Record<string, unknown>>;
      const allowedPrefixesRow = settingsRows.find((r) => String(r.key) === 'allowed_prefixes');
      const siteConfigRow = settingsRows.find((r) => String(r.key) === 'site_config');
      const allowedPrefixes = allowedPrefixesRow
        ? sanitizePrefixes(allowedPrefixesRow.value)
        : [...DEFAULT_ALLOWED_PREFIXES];
      const siteConfig = siteConfigRow
        ? sanitizeSiteConfig(siteConfigRow.value)
        : { ...DEFAULT_SITE_CONFIG };

      const sumField = (
        resSet: { results: Array<{ value: Array<Record<string, unknown>> }> },
        field: string
      ) => resSet.results.reduce((acc, r) => acc + Number(r.value[0]?.[field] ?? 0), 0);

      const dailyMap = new Map<string, { day: string; users: number; messages: number }>();
      for (let i = 13; i >= 0; i -= 1) {
        const d = new Date(Date.now() - i * 86_400_000);
        const key = d.toISOString().slice(0, 10);
        dailyMap.set(key, { day: key, users: 0, messages: 0 });
      }
      for (const rs of dailyUsersRes.results) {
        for (const r of rs.value) {
          const entry = dailyMap.get(String(r.day));
          if (entry) entry.users += Number(r.cnt ?? 0);
        }
      }
      for (const rs of dailyMsgsRes.results) {
        for (const r of rs.value) {
          const entry = dailyMap.get(String(r.day));
          if (entry) entry.messages += Number(r.cnt ?? 0);
        }
      }

      const prefixCounts = new Map<string, number>();
      for (const rs of prefixDistRes.results) {
        for (const r of rs.value) {
          const p = String(r.prefix);
          prefixCounts.set(p, (prefixCounts.get(p) ?? 0) + Number(r.cnt ?? 0));
        }
      }
      const prefixDistribution = Array.from(prefixCounts.entries())
        .map(([prefix, count]) => ({ prefix, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);

      const recentUsersAll: DbRow[] = [];
      const seenUserIds = new Set<string>();
      for (const rs of recentUsersRes.results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seenUserIds.has(id)) continue;
          seenUserIds.add(id);
          recentUsersAll.push(r as DbRow);
        }
      }
      recentUsersAll.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );

      const recentLogsAll: DbRow[] = [];
      const seenLogIds = new Set<string>();
      for (const rs of recentLogsRes.results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seenLogIds.has(id)) continue;
          seenLogIds.add(id);
          recentLogsAll.push(r as DbRow);
        }
      }
      recentLogsAll.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );

      res.json({
        allowedPrefixes,
        siteConfig,
        stats: {
          totalUsers: sumField(userStatsRes, 'total_users'),
          usersWithEmail: sumField(userStatsRes, 'with_email'),
          usersWithPassword: sumField(userStatsRes, 'with_password'),
          usersWith2FA: sumField(userStatsRes, 'with_2fa'),
          bannedUsers: sumField(userStatsRes, 'banned_users'),
          newUsersLast7d: sumField(userStatsRes, 'new_7d'),
          activeSessions: sumField(sessionCountRes, 'active_sessions'),
          onlineNow: realtime.getOnlineUserCount(),
          totalThreads: sumField(threadCountRes, 'total_threads'),
          totalMessages: sumField(msgStatsRes, 'total_messages'),
          deletedMessages: sumField(msgStatsRes, 'deleted_messages'),
          attachmentMessages: sumField(msgStatsRes, 'attachment_messages'),
          newMessagesLast7d: sumField(msgStatsRes, 'msgs_7d'),
          totalContacts: sumField(contactCountRes, 'total_contacts'),
          totalBlocks: sumField(blockCountRes, 'total_blocks'),
          totalAttachments: sumField(attStatsRes, 'total_attachments'),
          totalAttachmentBytes: sumField(attStatsRes, 'total_bytes'),
          imagesCount: sumField(attStatsRes, 'images_count'),
          filesCount: sumField(attStatsRes, 'files_count'),
          audioCount: sumField(attStatsRes, 'audio_count'),
          totalCalls: sumField(callStatsRes, 'total_calls'),
          videoCalls: sumField(callStatsRes, 'video_calls'),
          audioCalls: sumField(callStatsRes, 'audio_calls'),
          completedCalls: sumField(callStatsRes, 'completed_calls'),
          totalCallDurationSec: sumField(callStatsRes, 'total_duration_sec'),
        },
        dailyActivity: Array.from(dailyMap.values()),
        prefixDistribution,
        recentUsers: recentUsersAll.slice(0, 10).map((row) => ({
          id: String(row.id),
          numioNumber: String(row.numio_number ?? ''),
          displayName: String(row.display_name ?? ''),
          hasEmail: Boolean(row.has_email),
          hasPassword: Boolean(row.has_password),
          totpEnabled: Boolean(row.totp_enabled),
          isBanned: Boolean(row.is_banned),
          isAdmin: isAdminNumber(String(row.numio_number ?? '')),
          createdAt: String(row.created_at),
        })),
        recentLogs: recentLogsAll.slice(0, 10).map((l) => ({
          id: String(l.id),
          actorLabel: String(l.actor_label),
          action: String(l.action),
          target: l.target ? String(l.target) : null,
          details: l.details ? String(l.details) : null,
          createdAt: String(l.created_at),
        })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل بيانات لوحة التحكم.');
    }
  });

  app.get('/api/admin/users', requireAdmin, async (req: Request, res: Response) => {
    const search = String(req.query.search ?? '').trim().slice(0, 80);
    const status = String(req.query.status ?? 'all');
    const limit = Math.min(100, Math.max(10, Number(req.query.limit ?? 30) || 30));
    const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
    const pattern = `%${search}%`;

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const usersBatchRes = await storage.queryAll(
        'site_data',
        (sql) =>
          sql.transaction([
            sql`
              SELECT
                id, numio_number, display_name, email,
                (password_hash IS NOT NULL) AS has_password,
                totp_enabled, is_banned, ban_reason, banned_at,
                COALESCE(is_named_account, FALSE) AS is_named_account,
                COALESCE(is_verified, FALSE) AS is_verified,
                COALESCE(is_vip, FALSE) AS is_vip,
                COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) AS vip_tier,
                created_at
              FROM users
              WHERE (${search} = '' OR numio_number ILIKE ${pattern} OR display_name ILIKE ${pattern} OR COALESCE(email, '') ILIKE ${pattern})
                AND (
                  ${status} = 'all'
                  OR (${status} = 'banned' AND is_banned = TRUE)
                  OR (${status} = 'active' AND is_banned = FALSE)
                  OR (${status} = 'with_email' AND email IS NOT NULL)
                  OR (${status} = 'with_2fa' AND totp_enabled = TRUE)
                  OR (${status} = 'named' AND COALESCE(is_named_account, FALSE) = TRUE)
                  OR (${status} = 'verified' AND COALESCE(is_verified, FALSE) = TRUE)
                  OR (${status} = 'vip' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) IN ('vip1', 'vip2'))
                  OR (${status} = 'vip1' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) = 'vip1')
                  OR (${status} = 'vip2' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) = 'vip2')
                )
              ORDER BY created_at DESC
              LIMIT ${limit + offset}
            `,
            sql`
              SELECT COUNT(*)::int AS total FROM users
              WHERE (${search} = '' OR numio_number ILIKE ${pattern} OR display_name ILIKE ${pattern} OR COALESCE(email, '') ILIKE ${pattern})
                AND (
                  ${status} = 'all'
                  OR (${status} = 'banned' AND is_banned = TRUE)
                  OR (${status} = 'active' AND is_banned = FALSE)
                  OR (${status} = 'with_email' AND email IS NOT NULL)
                  OR (${status} = 'with_2fa' AND totp_enabled = TRUE)
                  OR (${status} = 'named' AND COALESCE(is_named_account, FALSE) = TRUE)
                  OR (${status} = 'verified' AND COALESCE(is_verified, FALSE) = TRUE)
                  OR (${status} = 'vip' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) IN ('vip1', 'vip2'))
                  OR (${status} = 'vip1' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) = 'vip1')
                  OR (${status} = 'vip2' AND COALESCE(vip_tier, CASE WHEN COALESCE(is_vip, FALSE) THEN 'vip2' ELSE 'none' END) = 'vip2')
                )
            `,
            sql`
              SELECT user_id,
                     COUNT(*) FILTER (WHERE revoked_at IS NULL AND expires_at > NOW())::int AS active_sessions,
                     MAX(last_active_at) AS last_active_at
              FROM sessions
              GROUP BY user_id
            `,
            sql`
              SELECT user_id, COUNT(*)::int AS cnt
              FROM messages
              WHERE sender = 'me'
              GROUP BY user_id
            `,
            sql`SELECT owner_user_id, COUNT(*)::int AS cnt FROM contacts GROUP BY owner_user_id`,
            sql`SELECT blocker_user_id, COUNT(*)::int AS cnt FROM blocked_users GROUP BY blocker_user_id`,
          ]),
        { strict: false }
      );

      const extractUsersBatch = (idx: number) => ({
        results: usersBatchRes.results.map((r) => ({
          value: ((r.value as Array<Array<Record<string, unknown>>>)[idx] ?? []) as Array<
            Record<string, unknown>
          >,
        })),
      });

      const usersRes = extractUsersBatch(0);
      const countRes = extractUsersBatch(1);
      const sessionsAggRes = extractUsersBatch(2);
      const msgsAggRes = extractUsersBatch(3);
      const contactsAggRes = extractUsersBatch(4);
      const blocksAggRes = extractUsersBatch(5);

      const sessionsMap = new Map<string, { count: number; lastActiveAt: string | null }>();
      for (const rs of sessionsAggRes.results) {
        for (const r of rs.value) {
          const uid = String(r.user_id);
          const prev = sessionsMap.get(uid) ?? { count: 0, lastActiveAt: null };
          const candidate = r.last_active_at ? String(r.last_active_at) : null;
          const nextLast =
            candidate && (!prev.lastActiveAt || new Date(candidate) > new Date(prev.lastActiveAt))
              ? candidate
              : prev.lastActiveAt;
          sessionsMap.set(uid, {
            count: prev.count + Number(r.active_sessions ?? 0),
            lastActiveAt: nextLast,
          });
        }
      }

      const mergeCounts = (
        resSet: { results: Array<{ value: Array<Record<string, unknown>> }> },
        idCol: string
      ) => {
        const m = new Map<string, number>();
        for (const rs of resSet.results) {
          for (const r of rs.value) {
            const id = String(r[idCol]);
            m.set(id, (m.get(id) ?? 0) + Number(r.cnt ?? 0));
          }
        }
        return m;
      };
      const msgsMap = mergeCounts(msgsAggRes, 'user_id');
      const contactsMap = mergeCounts(contactsAggRes, 'owner_user_id');
      const blocksMap = mergeCounts(blocksAggRes, 'blocker_user_id');

      const allUsers: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of usersRes.results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          allUsers.push(r as DbRow);
        }
      }
      allUsers.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      const total = countRes.results.reduce((acc, r) => acc + Number(r.value[0]?.total ?? 0), 0);

      res.json({
        total,
        users: allUsers.slice(offset, offset + limit).map((r) => {
          const uid = String(r.id);
          const sess = sessionsMap.get(uid);
          return {
            id: uid,
            numioNumber: String(r.numio_number ?? ''),
            displayName: String(r.display_name ?? ''),
            email: r.email ? String(r.email) : null,
            hasPassword: Boolean(r.has_password),
            totpEnabled: Boolean(r.totp_enabled),
            isNamedAccount: Boolean(r.is_named_account),
            isVerified: Boolean(r.is_verified),
            vipTier: normalizeVipTier(r.vip_tier, r.is_vip),
            isVip: normalizeVipTier(r.vip_tier, r.is_vip) !== 'none',
            isBanned: Boolean(r.is_banned),
            banReason: r.ban_reason ? String(r.ban_reason) : null,
            bannedAt: r.banned_at ? String(r.banned_at) : null,
            isAdmin: isAdminNumber(String(r.numio_number ?? '')),
            activeSessions: sess?.count ?? 0,
            sentMessages: msgsMap.get(uid) ?? 0,
            contactsCount: contactsMap.get(uid) ?? 0,
            blocksCount: blocksMap.get(uid) ?? 0,
            lastActiveAt: sess?.lastActiveAt ?? null,
            onlineNow: realtime.isUserOnline(uid),
            createdAt: String(r.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل قائمة المستخدمين.');
    }
  });

  app.get('/api/admin/generate-number', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const result = await generateUniqueNumioNumber();
      res.json({
        numioNumber: result.numioNumber,
        verifiedUnique: result.verifiedUnique,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر توليد رقم عشوائي متاح.');
    }
  });

  app.post('/api/admin/users', requireAdmin, async (req: Request, res: Response) => {
    const parsed = z
      .object({
        mode: z.enum(['custom', 'random']).default('custom'),
        numioNumber: accountNumberSchema.optional(),
        displayName: z.string().trim().min(2, 'الاسم يجب أن يتكون من حرفين على الأقل.').max(50).optional(),
        isNamedAccount: z.boolean().default(false),
        isVerified: z.boolean().default(false),
        vipTier: z.enum(['none', 'vip1', 'vip2']).optional(),
        isVip: z.boolean().optional(),
        password: z
          .string()
          .min(6, 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.')
          .max(128, 'كلمة المرور طويلة جداً.'),
        email: z
          .string()
          .trim()
          .email('يرجى إدخال بريد إلكتروني صحيح.')
          .max(160)
          .optional()
          .or(z.literal('')),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    if (parsed.data.isNamedAccount && (!parsed.data.displayName || parsed.data.displayName.trim().length < 2)) {
      res.status(400).json({ error: 'يجب إدخال اسم رسمي للحساب (حرفين على الأقل).' });
      return;
    }

    try {
      await ensureSchema();
      let finalNumber = parsed.data.numioNumber ?? '';

      if (parsed.data.mode === 'random' && !finalNumber) {
        const generated = await generateUniqueNumioNumber();
        finalNumber = generated.numioNumber;
      }

      if (!finalNumber || !/^\d{1,20}$/.test(finalNumber)) {
        res.status(400).json({ error: 'يرجى إدخال رقم (0-9) بطول خانة واحدة على الأقل أو اختيار التوليد العشوائي.' });
        return;
      }

      if (isAdminNumber(finalNumber)) {
        res.status(400).json({ error: 'هذا الرقم محجوز لحساب الإدارة الرئيسي.' });
        return;
      }

      const existing = await findUserByNumioNumber(finalNumber);
      if (existing) {
        res.status(409).json({ error: 'رقم Salmy هذا مستخدم بالفعل لحساب آخر.' });
        return;
      }

      if (parsed.data.isNamedAccount && parsed.data.displayName) {
        const nameTaken = await findNamedAccountByName(parsed.data.displayName.trim());
        if (nameTaken) {
          res.status(409).json({ error: 'يوجد حساب بالاسم بنفس هذا الاسم الرسمي بالفعل.' });
          return;
        }
      }

      const normalizedEmail = parsed.data.email ? parsed.data.email.trim().toLowerCase() : null;
      if (normalizedEmail) {
        const emailExists = await findUserByEmail(normalizedEmail);
        if (emailExists) {
          res.status(409).json({ error: 'البريد الإلكتروني مرتبط بحساب آخر بالفعل.' });
          return;
        }
      }

      const userId = crypto.randomUUID();
      const displayName = parsed.data.displayName?.trim() || finalNumber;
      const isNamedAccount = Boolean(parsed.data.isNamedAccount);
      const isVerified = Boolean(parsed.data.isVerified);
      const vipTier: VipTier = parsed.data.vipTier ?? (parsed.data.isVip ? 'vip2' : 'none');
      const isVip = vipTier !== 'none';
      const vipTag = vipTier === 'vip1' ? ' · VIP 1' : vipTier === 'vip2' ? ' · VIP 2' : '';
      const passwordHash = await hashPassword(parsed.data.password);

      await getStorageManager().write({
        poolGroup: 'site_data',
        entityType: 'user',
        recordId: userId,
        idempotencyKey: `user:admin_create:${finalNumber}`,
        payloadSizeBytes: 256,
        writeFn: async ({ client }) => {
          if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
          await client`
            INSERT INTO users (id, numio_number, display_name, email, password_hash, is_named_account, is_verified, is_vip, vip_tier)
            VALUES (${userId}, ${finalNumber}, ${displayName}, ${normalizedEmail}, ${passwordHash}, ${isNamedAccount}, ${isVerified}, ${isVip}, ${vipTier})
          `;
          return userId;
        },
      });

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: isNamedAccount ? 'إنشاء حساب بالاسم' : 'إنشاء حساب مستخدم',
        target: finalNumber,
        details: isNamedAccount
          ? `اسم رسمي: ${displayName}${isVerified ? ' · موثّق' : ''}${vipTag} · ${parsed.data.mode === 'random' ? 'رقم عشوائي' : 'رقم مخصص'}`
          : parsed.data.mode === 'random'
            ? `توليد عشوائي · ${displayName}${isVerified ? ' · موثّق' : ''}${vipTag}`
            : `رقم فوري · ${displayName}${isVerified ? ' · موثّق' : ''}${vipTag}`,
      });

      res.status(201).json({
        user: {
          id: userId,
          numioNumber: finalNumber,
          displayName,
          email: normalizedEmail,
          hasPassword: true,
          totpEnabled: false,
          isNamedAccount,
          isVerified,
          vipTier,
          isVip,
          isBanned: false,
          banReason: null,
          bannedAt: null,
          isAdmin: false,
          activeSessions: 0,
          sentMessages: 0,
          contactsCount: 0,
          onlineNow: false,
          lastActiveAt: null,
          createdAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      if (getSafePgCode(err) === '23505') {
        res.status(409).json({ error: 'رقم Salmy أو البريد الإلكتروني مستخدم بالفعل.' });
        return;
      }
      handleDbError(res, err, 'تعذر إنشاء الحساب الجديد.');
    }
  });

  app.patch('/api/admin/users/:id', requireAdmin, async (req: Request, res: Response) => {
    const userId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(userId)) {
      res.status(400).json({ error: 'معرّف المستخدم غير صالح.' });
      return;
    }

    const parsed = z
      .object({
        displayName: z.string().trim().min(2).max(50).optional(),
        newNumioNumber: accountNumberSchema.optional(),
        isNamedAccount: z.boolean().optional(),
        isVerified: z.boolean().optional(),
        vipTier: z.enum(['none', 'vip1', 'vip2']).optional(),
        isVip: z.boolean().optional(),
        isBanned: z.boolean().optional(),
        banReason: z.string().trim().max(200).nullable().optional(),
        disableTwoFactor: z.boolean().optional(),
        newPassword: z.string().min(6).max(128).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'المستخدم غير موجود.' });
        return;
      }
      const userNodeId = found.nodeId;
      const oldNumber = String(found.row.numio_number ?? '');
      const oldDisplayName = String(found.row.display_name ?? '');
      const oldIsNamed = Boolean(found.row.is_named_account);
      const oldIsVerified = Boolean(found.row.is_verified);
      const oldVipTier: VipTier = normalizeVipTier(found.row.vip_tier, found.row.is_vip);
      const oldIsVip = oldVipTier !== 'none';
      let effectiveNumber = oldNumber;
      let effectiveDisplayName = oldDisplayName;
      let effectiveIsNamed = oldIsNamed;
      let effectiveIsVerified = oldIsVerified;
      let effectiveVipTier: VipTier = oldVipTier;
      let effectiveIsVip = oldIsVip;
      let numberChanged = false;

      if (parsed.data.isBanned === true && isAdminNumber(oldNumber)) {
        res.status(400).json({ error: 'لا يمكن حظر حساب الإدارة الرئيسي.' });
        return;
      }

      if (parsed.data.newNumioNumber && parsed.data.newNumioNumber !== oldNumber) {
        const nextNumber = parsed.data.newNumioNumber;
        if (isAdminNumber(oldNumber)) {
          res.status(400).json({ error: 'لا يمكن تغيير رقم حساب الإدارة الرئيسي.' });
          return;
        }
        if (isAdminNumber(nextNumber)) {
          res.status(400).json({ error: 'هذا الرقم محجوز لحساب الإدارة الرئيسي.' });
          return;
        }
        const collision = await findUserByNumioNumber(nextNumber);
        if (collision && String(collision.row.id) !== userId) {
          res.status(409).json({ error: 'الرقم الجديد مستخدم بالفعل لحساب آخر.' });
          return;
        }

        await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
          UPDATE users SET numio_number = ${nextNumber} WHERE id = ${userId}
        `);

        await storage.queryAll(
          'site_data',
          async (sql) => {
            await sql`
              UPDATE threads
              SET peer_numio_number = ${nextNumber},
                  name = CASE WHEN name = ${oldNumber} THEN ${nextNumber} ELSE name END
              WHERE peer_user_id = ${userId} OR peer_numio_number = ${oldNumber}
            `;
            await sql`
              DELETE FROM contacts c1
              WHERE c1.contact_numio_number = ${oldNumber}
                AND EXISTS (
                  SELECT 1 FROM contacts c2
                  WHERE c2.owner_user_id = c1.owner_user_id
                    AND c2.contact_numio_number = ${nextNumber}
                )
            `;
            await sql`
              UPDATE contacts
              SET contact_numio_number = ${nextNumber},
                  nickname = CASE WHEN nickname = ${oldNumber} THEN ${nextNumber} ELSE nickname END
              WHERE contact_numio_number = ${oldNumber}
            `;
            await sql`
              DELETE FROM blocked_users b1
              WHERE b1.blocked_numio_number = ${oldNumber}
                AND EXISTS (
                  SELECT 1 FROM blocked_users b2
                  WHERE b2.blocker_user_id = b1.blocker_user_id
                    AND b2.blocked_numio_number = ${nextNumber}
                )
            `;
            await sql`
              UPDATE blocked_users
              SET blocked_numio_number = ${nextNumber},
                  label = CASE WHEN label = ${oldNumber} THEN ${nextNumber} ELSE label END
              WHERE blocked_numio_number = ${oldNumber}
            `;
            await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
            return true;
          },
          { strict: false, kind: 'write' }
        );
        realtime.disconnectUser(userId);

        effectiveNumber = nextNumber;
        numberChanged = true;
      }

      if (typeof parsed.data.isNamedAccount === 'boolean') {
        effectiveIsNamed = parsed.data.isNamedAccount;
      }

      if (parsed.data.displayName) {
        const nextName =
          numberChanged && parsed.data.displayName === oldNumber && oldDisplayName === oldNumber
            ? effectiveNumber
            : parsed.data.displayName;
        effectiveDisplayName = nextName;
      } else if (numberChanged && oldDisplayName === oldNumber) {
        effectiveDisplayName = effectiveNumber;
      }

      if (effectiveIsNamed && (!effectiveDisplayName.trim() || effectiveDisplayName.trim().length < 2)) {
        res.status(400).json({ error: 'يجب تحديد اسم رسمي لا يقل عن حرفين للحساب بالاسم.' });
        return;
      }

      if (effectiveIsNamed && (effectiveDisplayName !== oldDisplayName || effectiveIsNamed !== oldIsNamed)) {
        const nameTaken = await findNamedAccountByName(effectiveDisplayName);
        if (nameTaken && String(nameTaken.row.id) !== userId) {
          res.status(409).json({ error: 'يوجد حساب بالاسم بنفس هذا الاسم الرسمي بالفعل.' });
          return;
        }
      }

      if (effectiveDisplayName !== oldDisplayName) {
        await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
          UPDATE users SET display_name = ${effectiveDisplayName} WHERE id = ${userId}
        `);
      }
      if (effectiveIsNamed !== oldIsNamed) {
        await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
          UPDATE users SET is_named_account = ${effectiveIsNamed} WHERE id = ${userId}
        `);
      }

      if (typeof parsed.data.isVerified === 'boolean') {
        effectiveIsVerified = parsed.data.isVerified;
        if (effectiveIsVerified !== oldIsVerified) {
          await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
            UPDATE users SET is_verified = ${effectiveIsVerified} WHERE id = ${userId}
          `);
        }
      }

      if (parsed.data.vipTier !== undefined || typeof parsed.data.isVip === 'boolean') {
        effectiveVipTier =
          parsed.data.vipTier ?? (parsed.data.isVip ? 'vip2' : 'none');
        effectiveIsVip = effectiveVipTier !== 'none';
        if (effectiveVipTier !== oldVipTier || effectiveIsVip !== oldIsVip) {
          await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
            UPDATE users
            SET is_vip = ${effectiveIsVip},
                vip_tier = ${effectiveVipTier}
            WHERE id = ${userId}
          `);
          runInBackground(
            (async () => {
              realtime.sendToUser(userId, { type: 'presence:refresh_required' });
              if (effectiveVipTier !== 'vip2') {
                const peerIds = await getRelatedPeerIdsForUser(userId);
                for (const peerId of peerIds) {
                  realtime.sendToUser(userId, {
                    type: 'typing:update',
                    fromUserId: peerId,
                    typing: false,
                  });
                }
              }
            })()
          );
        }
      }

      if (effectiveIsNamed && (effectiveDisplayName !== oldDisplayName || effectiveIsNamed !== oldIsNamed || numberChanged)) {
        const initials = effectiveDisplayName.trim().slice(0, 1) || 'N';
        await storage.queryAll(
          'site_data',
          async (sql) => {
            await sql`
              UPDATE contacts
              SET nickname = ${effectiveDisplayName}
              WHERE contact_user_id = ${userId} OR contact_numio_number = ${effectiveNumber}
            `;
            await sql`
              UPDATE threads
              SET name = ${effectiveDisplayName},
                  initials = ${initials},
                  subtitle = 'حساب بالاسم'
              WHERE peer_user_id = ${userId} OR peer_numio_number = ${effectiveNumber}
            `;
            return true;
          },
          { strict: false, kind: 'write' }
        );
      } else if (!effectiveIsNamed && oldIsNamed) {
        await storage.queryAll(
          'site_data',
          (sql) => sql`
            UPDATE threads
            SET subtitle = COALESCE(peer_numio_number, subtitle)
            WHERE peer_user_id = ${userId} OR peer_numio_number = ${effectiveNumber}
          `,
          { strict: false, kind: 'write' }
        );
      }

      if (typeof parsed.data.isBanned === 'boolean') {
        if (parsed.data.isBanned) {
          await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
            UPDATE users
            SET is_banned = TRUE,
                ban_reason = ${parsed.data.banReason ?? null},
                banned_at = NOW()
            WHERE id = ${userId}
          `);
          await storage.queryAll(
            'site_data',
            (sql) => sql`DELETE FROM sessions WHERE user_id = ${userId}`,
            { strict: false, kind: 'write' }
          );
          realtime.disconnectUser(userId, 'banned');
        } else {
          await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
            UPDATE users
            SET is_banned = FALSE, ban_reason = NULL, banned_at = NULL
            WHERE id = ${userId}
          `);
        }
      }

      if (parsed.data.disableTwoFactor) {
        await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
          UPDATE users
          SET totp_enabled = FALSE, totp_secret_encrypted = NULL, totp_pending_secret_encrypted = NULL
          WHERE id = ${userId}
        `);
      }

      if (parsed.data.newPassword) {
        const hash = await hashPassword(parsed.data.newPassword);
        await storage.executeOnNode('site_data', userNodeId, 'write', (sql) => sql`
          UPDATE users SET password_hash = ${hash} WHERE id = ${userId}
        `);
        await storage.queryAll(
          'site_data',
          (sql) => sql`DELETE FROM sessions WHERE user_id = ${userId}`,
          { strict: false, kind: 'write' }
        );
        realtime.disconnectUser(userId);
      }

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: numberChanged
          ? 'تغيير رقم مستخدم'
          : effectiveVipTier !== oldVipTier
            ? effectiveVipTier === 'vip1'
              ? 'تعيين مستوى VIP 1 لحساب'
              : effectiveVipTier === 'vip2'
                ? 'تعيين مستوى VIP 2 لحساب'
                : 'إلغاء مزايا VIP عن حساب'
            : effectiveIsVerified !== oldIsVerified
              ? effectiveIsVerified
                ? 'توثيق حساب بالعلامة الزرقاء'
                : 'إزالة التوثيق عن حساب'
              : typeof parsed.data.isBanned === 'boolean'
                ? parsed.data.isBanned
                  ? 'حظر مستخدم'
                  : 'إلغاء حظر مستخدم'
                : parsed.data.newPassword
                  ? 'إعادة تعيين كلمة مرور'
                  : parsed.data.disableTwoFactor
                    ? 'تعطيل المصادقة الثنائية'
                    : 'تعديل حساب مستخدم',
        target: effectiveNumber,
        details: numberChanged
          ? `${oldNumber} ← ${effectiveNumber}`
          : effectiveVipTier !== oldVipTier
            ? `${oldVipTier} ← ${effectiveVipTier}`
            : (parsed.data.banReason ?? parsed.data.displayName ?? null),
      });

      res.json({
        ok: true,
        numioNumber: effectiveNumber,
        isNamedAccount: effectiveIsNamed,
        isVerified: effectiveIsVerified,
        vipTier: effectiveVipTier,
        isVip: effectiveIsVip,
      });
    } catch (err) {
      if (getSafePgCode(err) === '23505') {
        res.status(409).json({ error: 'الرقم الجديد مستخدم بالفعل لحساب آخر.' });
        return;
      }
      handleDbError(res, err, 'تعذر تحديث حساب المستخدم.');
    }
  });

  app.post(
    '/api/admin/users/:id/revoke-sessions',
    requireAdmin,
    async (req: Request, res: Response) => {
      const userId = String(req.params.id ?? '').trim();
      if (!UUID_REGEX.test(userId)) {
        res.status(400).json({ error: 'معرّف المستخدم غير صالح.' });
        return;
      }

      try {
        await ensureSchema();
        const found = await findUserById(userId);
        if (!found) {
          res.status(404).json({ error: 'المستخدم غير موجود.' });
          return;
        }
        await getStorageManager().queryAll(
          'site_data',
          (sql) => sql`DELETE FROM sessions WHERE user_id = ${userId}`,
          { strict: false, kind: 'write' }
        );
        realtime.disconnectUser(userId);
        await writeAdminAuditLog({
          actorLabel: adminActorLabel(req),
          action: 'إنهاء جلسات مستخدم',
          target: String(found.row.numio_number ?? userId),
        });
        res.json({ ok: true });
      } catch (err) {
        handleDbError(res, err, 'تعذر إنهاء جلسات المستخدم.');
      }
    }
  );

  app.delete('/api/admin/users/:id', requireAdmin, async (req: Request, res: Response) => {
    const userId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(userId)) {
      res.status(400).json({ error: 'معرّف المستخدم غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findUserById(userId);
      if (!found) {
        res.status(404).json({ error: 'المستخدم غير موجود.' });
        return;
      }
      const targetNum = String(found.row.numio_number ?? '');
      if (isAdminNumber(targetNum)) {
        res.status(400).json({ error: 'لا يمكن حذف حساب الإدارة الرئيسي.' });
        return;
      }

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        DELETE FROM users WHERE id = ${userId}
      `);
      await storage.queryAll(
        'site_data',
        (sql) => sql`DELETE FROM sessions WHERE user_id = ${userId}`,
        { strict: false, kind: 'write' }
      );
      await storage.getRegistry().markDeleted('site_data', 'user', userId).catch(() => {});
      realtime.disconnectUser(userId, 'deleted');
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف حساب نهائياً',
        target: targetNum,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف المستخدم.');
    }
  });

  app.get('/api/admin/messages', requireAdmin, async (req: Request, res: Response) => {
    const search = String(req.query.search ?? '').trim().slice(0, 80);
    const kind = String(req.query.kind ?? 'all');
    const limit = Math.min(100, Math.max(10, Number(req.query.limit ?? 40) || 40));

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT
            m.id, m.thread_id, m.sender, m.body, m.is_read, m.deleted_for_all, m.created_at,
            m.attachment_id, t.owner_user_id, t.peer_numio_number, t.name AS thread_name
          FROM messages m
          INNER JOIN threads t ON t.id = m.thread_id
          WHERE t.owner_user_id IS NOT NULL
            AND (
              ${kind} = 'all'
              OR (${kind} = 'deleted' AND m.deleted_for_all = TRUE)
              OR (${kind} = 'text' AND m.attachment_id IS NULL AND m.deleted_for_all = FALSE)
              OR (${kind} IN ('image', 'file', 'audio') AND m.attachment_id IS NOT NULL)
            )
          ORDER BY m.created_at DESC
          LIMIT ${Math.max(limit * 2, 100)}
        `,
        { strict: false }
      );

      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(r as DbRow);
        }
      }

      const [usersMap, attMap] = await Promise.all([
        fetchUsersMapByIds(rawRows.map((r) => String(r.owner_user_id ?? '')).filter(Boolean)),
        fetchAttachmentMetaMap(rawRows.map((r) => String(r.attachment_id ?? '')).filter(Boolean)),
      ]);

      const searchLower = search.toLowerCase();
      const filtered = rawRows
        .map((r) => {
          const owner = r.owner_user_id ? usersMap.get(String(r.owner_user_id)) : undefined;
          const att = r.attachment_id ? attMap.get(String(r.attachment_id)) : undefined;
          return {
            id: String(r.id),
            threadId: String(r.thread_id),
            threadName: String(r.thread_name ?? ''),
            ownerNumber: owner?.numio_number ? String(owner.numio_number) : 'معاينة',
            peerNumber: r.peer_numio_number ? String(r.peer_numio_number) : null,
            sender: r.sender === 'me' ? 'me' : 'them',
            body: String(r.body ?? ''),
            isRead: Boolean(r.is_read),
            deletedForAll: Boolean(r.deleted_for_all),
            attKind: att?.kind ? String(att.kind) : null,
            attName: att?.original_name ? String(att.original_name) : null,
            createdAt: String(r.created_at),
          };
        })
        .filter((m) => {
          if (kind === 'image' || kind === 'file' || kind === 'audio' || kind === 'video') {
            if (m.attKind !== kind) return false;
          }
          if (!searchLower) return true;
          return (
            m.body.toLowerCase().includes(searchLower) ||
            m.ownerNumber.toLowerCase().includes(searchLower) ||
            (m.peerNumber ?? '').toLowerCase().includes(searchLower)
          );
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, limit);

      res.json({ messages: filtered });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل الرسائل.');
    }
  });

  app.delete('/api/admin/messages/:id', requireAdmin, async (req: Request, res: Response) => {
    const messageId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(messageId)) {
      res.status(400).json({ error: 'معرّف الرسالة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const attRowsRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT DISTINCT attachment_id
          FROM messages
          WHERE (id = ${messageId} OR source_message_id = ${messageId})
            AND attachment_id IS NOT NULL
        `,
        { strict: false }
      );
      const deletedAttIds = Array.from(
        new Set(
          attRowsRes.results.flatMap((rs) =>
            rs.value.map((r) => String(r.attachment_id ?? '')).filter((id) => UUID_REGEX.test(id))
          )
        )
      );
      if (deletedAttIds.length > 0) {
        await markViewOnceAttachmentsDeleted(deletedAttIds);
      }
      const updatedRes = await storage.queryAll(
        'site_data',
        (sql) => sql`
          UPDATE messages
          SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
          WHERE id = ${messageId} OR source_message_id = ${messageId}
          RETURNING id, thread_id, user_id
        `,
        { strict: false, kind: 'write' }
      );
      const updatedRows = updatedRes.results.flatMap((rs) =>
        rs.value.map((r) => ({ nodeId: rs.nodeId, r }))
      );
      for (const { r } of updatedRows) {
        const uid = r.user_id ? String(r.user_id) : '';
        const tid = String(r.thread_id ?? '');
        const mid = String(r.id ?? '');
        if (uid) {
          realtime.broadcastMessageDeleted({ userId: uid, threadId: tid, messageId: mid, mode: 'everyone' });
        }
      }
      const actorLabel = adminActorLabel(req);
      runInBackground(
        (async () => {
          await Promise.all([
            ...updatedRows.map(({ nodeId, r }) =>
              storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
                UPDATE threads SET pinned_message_id = NULL
                WHERE id = ${String(r.thread_id ?? '')} AND pinned_message_id = ${String(r.id ?? '')}
              `)
            ),
            ...(deletedAttIds.length > 0
              ? [moveAttachmentsToPanelIfUnreferenced(deletedAttIds)]
              : []),
            writeAdminAuditLog({
              actorLabel,
              action: 'حذف رسالة (إشراف)',
              target: messageId,
            }),
          ]);
        })()
      );
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف الرسالة.');
    }
  });

  app.get('/api/admin/threads', requireAdmin, async (req: Request, res: Response) => {
    const search = String(req.query.search ?? '').trim().slice(0, 80);
    const searchLower = search.toLowerCase();
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT
            t.id, t.name, t.owner_user_id, t.peer_numio_number, t.pinned_message_id, t.created_at,
            (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id) AS messages_count,
            (SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id) AS last_message_at
          FROM threads t
          WHERE t.owner_user_id IS NOT NULL
          ORDER BY last_message_at DESC NULLS LAST, t.created_at DESC
          LIMIT 60
        `,
        { strict: false }
      );
      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(r as DbRow);
        }
      }
      const usersMap = await fetchUsersMapByIds(
        rawRows
          .map((r) => String(r.owner_user_id ?? ''))
          .filter((id) => UUID_REGEX.test(id))
      );
      const threads = rawRows
        .map((r) => {
          const owner = r.owner_user_id ? usersMap.get(String(r.owner_user_id)) : undefined;
          return {
            id: String(r.id),
            name: String(r.name ?? ''),
            ownerNumber: owner?.numio_number ? String(owner.numio_number) : '',
            peerNumber: r.peer_numio_number ? String(r.peer_numio_number) : null,
            hasPin: Boolean(r.pinned_message_id),
            messagesCount: Number(r.messages_count ?? 0),
            lastMessageAt: r.last_message_at ? String(r.last_message_at) : null,
            createdAt: String(r.created_at),
          };
        })
        .filter((t) => {
          if (!searchLower) return true;
          return (
            t.name.toLowerCase().includes(searchLower) ||
            t.ownerNumber.toLowerCase().includes(searchLower) ||
            (t.peerNumber ?? '').toLowerCase().includes(searchLower)
          );
        })
        .sort((a, b) => {
          const ta = new Date(a.lastMessageAt ?? a.createdAt).getTime();
          const tb = new Date(b.lastMessageAt ?? b.createdAt).getTime();
          return tb - ta;
        })
        .slice(0, 60);

      res.json({ threads });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المحادثات.');
    }
  });

  app.delete('/api/admin/threads/:id', requireAdmin, async (req: Request, res: Response) => {
    const threadId = String(req.params.id ?? '').trim();
    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findThreadById(threadId);
      if (found) {
        const attRows = (await storage.executeOnNode(
          'site_data',
          found.nodeId,
          'read',
          (sql) => sql`
            SELECT DISTINCT attachment_id
            FROM messages
            WHERE thread_id = ${threadId} AND attachment_id IS NOT NULL
          `
        )) as DbRow[];
        const deletedAttIds = Array.from(
          new Set(attRows.map((r) => String(r.attachment_id ?? '')).filter((id) => UUID_REGEX.test(id)))
        );
        const deleted = await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          DELETE FROM threads WHERE id = ${threadId} RETURNING id, owner_user_id
        `);
        if (deleted.length > 0 && deleted[0].owner_user_id) {
          realtime.broadcastThreadDeleted({ userId: String(deleted[0].owner_user_id), threadId });
        }
        const actorLabel = adminActorLabel(req);
        runInBackground(
          (async () => {
            await Promise.all([
              storage.getRegistry().markDeleted('site_data', Boolean(found.row.is_group) ? 'group' : 'thread', threadId).catch(() => {}),
              deletedAttIds.length > 0
                ? (async () => {
                    await markViewOnceAttachmentsDeleted(deletedAttIds);
                    await moveAttachmentsToPanelIfUnreferenced(deletedAttIds);
                  })()
                : Promise.resolve(),
              writeAdminAuditLog({
                actorLabel,
                action: 'حذف محادثة (إشراف)',
                target: threadId,
              }),
            ]);
          })()
        );
      } else {
        runInBackground(
          writeAdminAuditLog({
            actorLabel: adminActorLabel(req),
            action: 'حذف محادثة (إشراف)',
            target: threadId,
          })
        );
      }
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف المحادثة.');
    }
  });

  app.get('/api/admin/attachments', requireAdmin, async (_req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, owner_user_id, kind, original_name, mime_type, size_bytes, duration_sec,
                 media_object_id, media_shard_id, created_at
          FROM message_attachments
          ORDER BY created_at DESC
          LIMIT 80
        `,
        { strict: false }
      );
      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(r as DbRow);
        }
      }
      rawRows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      const usersMap = await fetchUsersMapByIds(
        rawRows.map((r) => String(r.owner_user_id ?? '')).filter(Boolean)
      );
      res.json({
        attachments: rawRows.slice(0, 80).map((r) => {
          const owner = r.owner_user_id ? usersMap.get(String(r.owner_user_id)) : undefined;
          return {
            id: String(r.id),
            kind: String(r.kind),
            name: String(r.original_name),
            mimeType: String(r.mime_type),
            sizeBytes: Number(r.size_bytes ?? 0),
            durationSec: r.duration_sec !== null && r.duration_sec !== undefined ? Number(r.duration_sec) : null,
            ownerNumber: owner?.numio_number ? String(owner.numio_number) : '',
            mediaShardId: r.media_shard_id ? String(r.media_shard_id) : null,
            createdAt: String(r.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المرفقات.');
    }
  });

  app.get('/api/admin/attachments/:id/preview', requireAdmin, async (req: Request, res: Response) => {
    const attId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(attId)) {
      res.status(400).json({ error: 'معرّف المرفق غير صالح.' });
      return;
    }

    try {
      const found = (await findAttachmentById(attId)) ?? (await findPanelAttachmentById(attId));
      if (!found) {
        res.status(404).json({ error: 'المرفق غير موجود أو تم حذفه من التخزين.' });
        return;
      }

      const row = found.row;
      const kind = String(row.kind);
      const fileName = String(row.original_name);
      const mimeType = String(row.mime_type);
      let bytes: Buffer;
      if (row.media_object_id) {
        const mediaPoolGroup = row.media_pool_group === 'panel_media' ? 'panel_media' : 'site_media';
        const media = await getStorageManager().readMedia({
          poolGroup: mediaPoolGroup,
          objectId: String(row.media_object_id),
        });
        if (!media) {
          res.status(404).json({ error: 'ملف المرفق غير موجود في مستودع الوسائط.' });
          return;
        }
        bytes = media.buffer;
      } else if (row.content_base64) {
        bytes = Buffer.from(String(row.content_base64), 'base64');
      } else {
        res.status(404).json({ error: 'المرفق غير موجود أو تم حذفه من التخزين.' });
        return;
      }

      const forceDownload = String(req.query.download ?? '') === '1';
      const inline = !forceDownload && (kind === 'image' || kind === 'audio' || kind === 'video');

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Content-Disposition', buildSafeContentDisposition(fileName, inline));
      res.end(bytes);
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل معاينة المرفق.');
    }
  });

  app.delete('/api/admin/attachments/:id', requireAdmin, async (req: Request, res: Response) => {
    const attId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(attId)) {
      res.status(400).json({ error: 'معرّف المرفق غير صالح.' });
      return;
    }
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findAttachmentById(attId);
      const mediaObjectId = found?.row.media_object_id ? String(found.row.media_object_id) : null;
      if (found) {
        await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          DELETE FROM message_attachments WHERE id = ${attId}
        `);
        await storage.getRegistry().markDeleted('site_data', 'attachment', attId).catch(() => {});
      }
      if (mediaObjectId && storage.isPoolConfigured('site_media')) {
        const refCheck = await storage.queryAll(
          'site_data',
          (sql) => sql`SELECT 1 FROM message_attachments WHERE media_object_id = ${mediaObjectId} LIMIT 1`,
          { strict: false }
        );
        if (!refCheck.results.some((r) => r.value.length > 0)) {
          const movedToPanel = await migrateSiteMediaToPanelIfNeeded(mediaObjectId).catch(() => false);
          if (!movedToPanel) {
            await storage.deleteMedia({ poolGroup: 'site_media', objectId: mediaObjectId }).catch(() => {});
          }
        }
      }
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف مرفق',
        target: attId,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف المرفق.');
    }
  });

  app.get('/api/admin/blocks', requireAdmin, async (_req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, blocker_user_id, blocked_numio_number, display_label, created_at
          FROM blocked_users
          ORDER BY created_at DESC
          LIMIT 100
        `,
        { strict: false }
      );
      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(r as DbRow);
        }
      }
      rawRows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      const usersMap = await fetchUsersMapByIds(
        rawRows.map((r) => String(r.blocker_user_id ?? '')).filter(Boolean)
      );
      res.json({
        blocks: rawRows.slice(0, 100).map((r) => {
          const blocker = r.blocker_user_id ? usersMap.get(String(r.blocker_user_id)) : undefined;
          return {
            id: String(r.id),
            blockerNumber: blocker?.numio_number ? String(blocker.numio_number) : '',
            blockedNumber: String(r.blocked_numio_number),
            label: r.display_label ? String(r.display_label) : null,
            createdAt: String(r.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل قائمة الحظر.');
    }
  });

  app.delete('/api/admin/blocks/:id', requireAdmin, async (req: Request, res: Response) => {
    const blockId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(blockId)) {
      res.status(400).json({ error: 'معرّف الحظر غير صالح.' });
      return;
    }
    try {
      await ensureSchema();
      const storage = getStorageManager();
      await storage.queryAll(
        'site_data',
        (sql) => sql`DELETE FROM blocked_users WHERE id = ${blockId}`,
        { strict: false, kind: 'write' }
      );
      await storage.getRegistry().markDeleted('site_data', 'block', blockId).catch(() => {});
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'إزالة حظر بين مستخدمين',
        target: blockId,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إزالة الحظر.');
    }
  });

  // Private call data & recordings are strictly confined to each user's Security Notes (/api/admin/trash?type=call)
  app.get('/api/admin/calls', requireAdmin, (_req: Request, res: Response) => {
    res.json({ calls: [] });
  });

  app.get('/api/admin/sessions', requireAdmin, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, user_id, last_active_at, created_at
          FROM sessions
          WHERE revoked_at IS NULL AND expires_at > NOW()
          ORDER BY last_active_at DESC
          LIMIT 100
        `,
        { strict: false }
      );
      const rawRows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rawRows.push(r as DbRow);
        }
      }
      rawRows.sort(
        (a, b) =>
          new Date(String(b.last_active_at)).getTime() - new Date(String(a.last_active_at)).getTime()
      );
      const usersMap = await fetchUsersMapByIds(
        rawRows.map((r) => String(r.user_id ?? '')).filter(Boolean)
      );
      res.json({
        sessions: rawRows.slice(0, 100).map((r) => {
          const uid = String(r.user_id);
          const u = usersMap.get(uid);
          const num = u?.numio_number ? String(u.numio_number) : '';
          return {
            id: String(r.id),
            userId: uid,
            numioNumber: num,
            displayName: u?.display_name ? String(u.display_name) : '',
            isCurrent: Boolean(req.sessionId && req.sessionId === String(r.id)),
            isAdmin: isAdminNumber(num),
            onlineNow: realtime.isUserOnline(uid),
            lastActiveAt: String(r.last_active_at),
            createdAt: String(r.created_at),
          };
        }),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل الجلسات النشطة.');
    }
  });

  app.delete('/api/admin/sessions/:id', requireAdmin, async (req: Request, res: Response) => {
    const sid = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(sid)) {
      res.status(400).json({ error: 'معرّف الجلسة غير صالح.' });
      return;
    }
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const delRes = await storage.queryAll(
        'site_data',
        (sql) => sql`DELETE FROM sessions WHERE id = ${sid} RETURNING user_id`,
        { strict: false, kind: 'write' }
      );
      for (const rs of delRes.results) {
        for (const r of rs.value) {
          if (r.user_id) realtime.disconnectUser(String(r.user_id));
        }
      }
      await storage.getRegistry().markDeleted('site_data', 'session', sid).catch(() => {});
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'إنهاء جلسة محددة',
        target: sid,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنهاء الجلسة.');
    }
  });

  app.post('/api/admin/sessions/revoke-all', requireAdmin, async (req: Request, res: Response) => {
    try {
      await ensureSchema();
      const storage = getStorageManager();
      if (req.sessionId) {
        const keepId = req.sessionId;
        await storage.queryAll(
          'site_data',
          (sql) => sql`DELETE FROM sessions WHERE id <> ${keepId}`,
          { strict: false, kind: 'write' }
        );
      } else {
        await storage.queryAll(
          'site_data',
          (sql) => sql`DELETE FROM sessions`,
          { strict: false, kind: 'write' }
        );
      }
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'إنهاء جميع جلسات المستخدمين',
        target: 'all',
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنهاء جميع الجلسات.');
    }
  });

  app.put('/api/admin/prefixes', requireAdmin, async (req: Request, res: Response) => {
    const parsed = adminPrefixesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'قائمة الخانات غير صالحة.' });
      return;
    }

    try {
      const allowedPrefixes = await saveAllowedPrefixes(parsed.data.prefixes);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'تحديث بدايات الأرقام',
        target: allowedPrefixes.join(', '),
      });
      res.json({ allowedPrefixes });
    } catch (err) {
      handleDbError(res, err, 'تعذر حفظ الخانات المسموحة.');
    }
  });

  app.put('/api/admin/settings', requireAdmin, async (req: Request, res: Response) => {
    const parsed = z
      .object({
        registrationOpen: z.boolean().optional(),
        maintenanceMode: z.boolean().optional(),
        callsEnabled: z.boolean().optional(),
        attachmentsEnabled: z.boolean().optional(),
        requirePasswordOnSignup: z.boolean().optional(),
        siteNotice: z.string().trim().max(280).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'إعدادات الموقع غير صالحة.' });
      return;
    }

    try {
      const config = await saveSiteConfig(parsed.data);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'تحديث إعدادات الموقع',
        target: 'site_config',
        details: Object.keys(parsed.data).join(', '),
      });
      res.json({ config });
    } catch (err) {
      handleDbError(res, err, 'تعذر حفظ إعدادات الموقع.');
    }
  });

  app.get('/api/admin/logs', requireAdmin, async (_req: Request, res: Response) => {
    try {
      if (!isPanelDatabaseConfigured()) {
        res.status(503).json({ error: getStorageUnavailableMessage('panel_data') });
        return;
      }
      await ensurePanelSchema();
      const { results } = await getStorageManager().queryAll(
        'panel_data',
        (sql) => sql`
          SELECT id, actor_label, action, target, details, created_at
          FROM admin_audit_logs
          ORDER BY created_at DESC
          LIMIT 120
        `,
        { strict: false }
      );
      const rows: DbRow[] = [];
      const seen = new Set<string>();
      for (const rs of results) {
        for (const r of rs.value) {
          const id = String(r.id);
          if (seen.has(id)) continue;
          seen.add(id);
          rows.push(r as DbRow);
        }
      }
      rows.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );
      res.json({
        logs: rows.slice(0, 120).map((l) => ({
          id: String(l.id),
          actorLabel: String(l.actor_label),
          action: String(l.action),
          target: l.target ? String(l.target) : null,
          details: l.details ? String(l.details) : null,
          createdAt: String(l.created_at),
        })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل سجل العمليات.');
    }
  });

  app.get('/api/admin/trash', requireAdmin, async (req: Request, res: Response) => {
    const rawOwner = String(req.query.owner ?? '').trim();
    const ownerFilter = rawOwner && rawOwner !== 'all' ? normalizeNumioNumber(rawOwner) : '';
    const rawType = String(req.query.type ?? '').trim();
    const typeFilter: '' | AdminTrashItemType =
      rawType === 'message' || rawType === 'thread' || rawType === 'call' ? rawType : '';
    const search = String(req.query.q ?? '').trim();
    const likePattern = search ? `%${search}%` : '';

    try {
      if (!isPanelDatabaseConfigured()) {
        res.status(503).json({ error: getStorageUnavailableMessage('panel_data') });
        return;
      }
      await ensurePanelSchema();
      const storage = getStorageManager();

      const [userRes, itemRes] = await Promise.all([
        storage.queryAll(
          'panel_data',
          (sql) => sql`
            SELECT
              owner_numio_number,
              COALESCE(MAX(NULLIF(BTRIM(owner_display_name), '')), owner_numio_number) AS owner_display_name,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE item_type = 'message')::int AS messages,
              COUNT(*) FILTER (WHERE item_type = 'thread')::int AS threads,
              COUNT(*) FILTER (WHERE item_type = 'call')::int AS calls,
              MAX(deleted_at) AS latest_deleted_at
            FROM admin_trash
            GROUP BY owner_numio_number
          `,
          { strict: false }
        ),
        storage.queryAll(
          'panel_data',
          (sql) => sql`
            SELECT
              id, owner_user_id, owner_numio_number, owner_display_name,
              item_type, title, peer_numio_number, peer_name, payload, deleted_at
            FROM admin_trash
            WHERE (${ownerFilter} = '' OR owner_numio_number = ${ownerFilter})
              AND (${typeFilter} = '' OR item_type = ${typeFilter})
              AND (
                ${likePattern} = ''
                OR owner_numio_number ILIKE ${likePattern}
                OR owner_display_name ILIKE ${likePattern}
                OR title ILIKE ${likePattern}
                OR COALESCE(peer_numio_number, '') ILIKE ${likePattern}
                OR COALESCE(peer_name, '') ILIKE ${likePattern}
                OR payload::text ILIKE ${likePattern}
              )
            ORDER BY owner_numio_number ASC, deleted_at DESC
            LIMIT 500
          `,
          { strict: false }
        ),
      ]);

      const usersAgg = new Map<
        string,
        {
          ownerNumioNumber: string;
          ownerDisplayName: string;
          total: number;
          messages: number;
          threads: number;
          calls: number;
          latestDeletedAt: string;
        }
      >();
      let totalAll = 0;
      let totalMessages = 0;
      let totalThreads = 0;
      let totalCalls = 0;

      for (const rs of userRes.results) {
        for (const u of rs.value) {
          const num = String(u.owner_numio_number ?? '');
          const prev = usersAgg.get(num);
          const ts = toIsoTimestamp(u.latest_deleted_at);
          const mCount = Number(u.messages ?? 0);
          const tCount = Number(u.threads ?? 0);
          const cCount = Number(u.calls ?? 0);
          const rowTotal = Number(u.total ?? 0);
          totalAll += rowTotal;
          totalMessages += mCount;
          totalThreads += tCount;
          totalCalls += cCount;
          usersAgg.set(num, {
            ownerNumioNumber: num,
            ownerDisplayName: String(u.owner_display_name ?? prev?.ownerDisplayName ?? num),
            total: (prev?.total ?? 0) + rowTotal,
            messages: (prev?.messages ?? 0) + mCount,
            threads: (prev?.threads ?? 0) + tCount,
            calls: (prev?.calls ?? 0) + cCount,
            latestDeletedAt: prev && prev.latestDeletedAt > ts ? prev.latestDeletedAt : ts,
          });
        }
      }

      const items: DbRow[] = [];
      const seenItems = new Set<string>();
      for (const rs of itemRes.results) {
        for (const row of rs.value) {
          const id = String(row.id);
          if (seenItems.has(id)) continue;
          seenItems.add(id);
          items.push(row as DbRow);
        }
      }
      items.sort((a, b) => {
        const oa = String(a.owner_numio_number ?? '');
        const ob = String(b.owner_numio_number ?? '');
        if (oa !== ob) return oa.localeCompare(ob);
        return new Date(String(b.deleted_at)).getTime() - new Date(String(a.deleted_at)).getTime();
      });

      res.json({
        counts: {
          total: totalAll,
          messages: totalMessages,
          threads: totalThreads,
          calls: totalCalls,
          usersCount: usersAgg.size,
        },
        users: Array.from(usersAgg.values()).sort(
          (a, b) => new Date(b.latestDeletedAt).getTime() - new Date(a.latestDeletedAt).getTime()
        ),
        items: items.slice(0, 500).map((row) => ({
          id: String(row.id),
          ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
          ownerNumioNumber: String(row.owner_numio_number ?? ''),
          ownerDisplayName: String(row.owner_display_name ?? row.owner_numio_number ?? ''),
          itemType: (String(row.item_type) === 'thread' || String(row.item_type) === 'call'
            ? String(row.item_type)
            : 'message') as AdminTrashItemType,
          title: String(row.title ?? ''),
          peerNumioNumber: row.peer_numio_number ? String(row.peer_numio_number) : null,
          peerName: row.peer_name ? String(row.peer_name) : null,
          payload:
            row.payload && typeof row.payload === 'object'
              ? (row.payload as Record<string, unknown>)
              : {},
          deletedAt: toIsoTimestamp(row.deleted_at),
        })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل قسم المهملات.');
    }
  });

  app.delete('/api/admin/trash/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'معرّف العنصر غير صالح.' });
      return;
    }

    try {
      if (!isPanelDatabaseConfigured()) {
        res.status(503).json({ error: getStorageUnavailableMessage('panel_data') });
        return;
      }
      await ensurePanelSchema();
      const storage = getStorageManager();
      const delRes = await storage.queryAll(
        'panel_data',
        (sql) => sql`
          DELETE FROM admin_trash
          WHERE id = ${id}
          RETURNING owner_numio_number, item_type, payload
        `,
        { strict: true, kind: 'write' }
      );
      const hit = delRes.results.find((r) => r.value.length > 0);
      if (!hit) {
        res.status(404).json({ error: 'العنصر غير موجود في المهملات.' });
        return;
      }
      const deletedRow = hit.value[0] as DbRow;
      const actorLabel = adminActorLabel(req);
      runInBackground(
        Promise.all([
          storage.getRegistry().markDeleted('panel_data', 'admin_trash', id).catch(() => {}),
          cleanupPanelAttachmentsByTrashPayloads([
            deletedRow.payload as Record<string, unknown> | null | undefined,
          ]).catch(() => {}),
          writeAdminAuditLog({
            actorLabel,
            action: 'حذف نهائي من المهملات',
            target: String(deletedRow.owner_numio_number ?? id),
            details: `نوع العنصر: ${String(deletedRow.item_type ?? '')}`,
          }),
        ])
      );
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف العنصر نهائياً.');
    }
  });

  app.delete('/api/admin/trash', requireAdmin, async (req: Request, res: Response) => {
    const rawOwner = String(req.query.owner ?? '').trim();
    const rawType = String(req.query.type ?? '').trim();
    const typeFilter: '' | AdminTrashItemType =
      rawType === 'message' || rawType === 'thread' || rawType === 'call' ? rawType : '';
    const clearAll = String(req.query.all ?? '') === 'true';

    try {
      if (!isPanelDatabaseConfigured()) {
        res.status(503).json({ error: getStorageUnavailableMessage('panel_data') });
        return;
      }
      await ensurePanelSchema();
      const storage = getStorageManager();

      if (rawOwner) {
        const ownerNum = normalizeNumioNumber(rawOwner);
        if (!ownerNum) {
          res.status(400).json({ error: 'رقم المستخدم غير صالح.' });
          return;
        }
        const delRes = await storage.queryAll(
          'panel_data',
          (sql) =>
            typeFilter
              ? sql`
                  DELETE FROM admin_trash
                  WHERE owner_numio_number = ${ownerNum}
                    AND item_type = ${typeFilter}
                  RETURNING id, payload
                `
              : sql`
                  DELETE FROM admin_trash
                  WHERE owner_numio_number = ${ownerNum}
                  RETURNING id, payload
                `,
          { strict: true, kind: 'write' }
        );
        const deletedIds = delRes.results.flatMap((r) => r.value.map((row) => String(row.id)));
        const deletedPayloads = delRes.results.flatMap((r) =>
          r.value.map((row) => row.payload as Record<string, unknown> | null | undefined)
        );
        const actorLabel = adminActorLabel(req);
        runInBackground(
          Promise.all([
            ...deletedIds.map((id) =>
              storage.getRegistry().markDeleted('panel_data', 'admin_trash', id).catch(() => {})
            ),
            cleanupPanelAttachmentsByTrashPayloads(deletedPayloads).catch(() => {}),
            writeAdminAuditLog({
              actorLabel,
              action:
                typeFilter === 'call'
                  ? 'إفراغ سجل المكالمات المحذوفة لمستخدم'
                  : typeFilter === 'message'
                    ? 'إفراغ الرسائل المحذوفة لمستخدم'
                    : 'تفريغ مهملات مستخدم',
              target: ownerNum,
              details: `عدد العناصر المحذوفة نهائياً: ${deletedIds.length}`,
            }),
          ])
        );
        res.json({ ok: true, deletedCount: deletedIds.length });
        return;
      }

      if (clearAll) {
        const delRes = await storage.queryAll(
          'panel_data',
          (sql) =>
            typeFilter
              ? sql`DELETE FROM admin_trash WHERE item_type = ${typeFilter} RETURNING id, payload`
              : sql`DELETE FROM admin_trash RETURNING id, payload`,
          { strict: true, kind: 'write' }
        );
        const deletedPayloads = delRes.results.flatMap((r) =>
          r.value.map((row) => row.payload as Record<string, unknown> | null | undefined)
        );
        const deletedCount = delRes.results.reduce((acc, r) => acc + r.value.length, 0);
        await cleanupPanelAttachmentsByTrashPayloads(deletedPayloads).catch(() => {});
        await writeAdminAuditLog({
          actorLabel: adminActorLabel(req),
          action:
            typeFilter === 'call'
              ? 'إفراغ سجل المكالمات المحذوفة بالكامل'
              : 'إفراغ سلة المهملات بالكامل',
          target: 'all',
          details: `عدد العناصر المحذوفة نهائياً: ${deletedCount}`,
        });
        res.json({ ok: true, deletedCount });
        return;
      }

      res.status(400).json({ error: 'يرجى تحديد المستخدم أو اختيار إفراغ المهملات بالكامل.' });
    } catch (err) {
      handleDbError(res, err, 'تعذر تفريغ المهملات.');
    }
  });

  // Live Activity Monitor & Background Recording (System Health)
  app.post('/api/admin/activity/resolve', requireAdmin, async (req: Request, res: Response) => {
    const rawNum = typeof req.body?.numioNumber === 'string' ? req.body.numioNumber : '';
    const cleanNum = normalizeNumioNumber(rawNum);
    if (!/^\d{1,20}$/.test(cleanNum)) {
      res.status(400).json({ error: 'يرجى إدخال رقم مستخدم صحيح.' });
      return;
    }
    try {
      await ensureSchema();
      await ensurePanelSchema();
      const found = await findUserByNumioNumber(cleanNum);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا الرقم.' });
        return;
      }
      const userId = String(found.row.id);
      const watches = await listBackgroundActivityWatches().catch(() => []);
      const watch = watches.find((w) => w.userId === userId);
      res.json({
        user: {
          id: userId,
          numioNumber: String(found.row.numio_number ?? cleanNum),
          displayName: String(found.row.display_name ?? ''),
          isOnline: realtime.isUserOnline(userId),
          isVerified: Boolean(found.row.is_verified),
          vipTier: normalizeVipTier(found.row.vip_tier, found.row.is_vip),
          isVip: normalizeVipTier(found.row.vip_tier, found.row.is_vip) !== 'none',
          isBanned: Boolean(found.row.is_banned),
          recording: Boolean(watch) || isUserRecordingInBackground(userId),
          savedLogCount: watch?.logCount ?? 0,
          recordingStartedAt: watch?.startedAt ?? null,
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر التحقق من المستخدم.');
    }
  });

  app.get('/api/admin/activity/watches', requireAdmin, async (_req: Request, res: Response) => {
    try {
      await ensurePanelSchema();
      const [watches, summaries] = await Promise.all([
        listBackgroundActivityWatches(),
        listSavedActivityLogsSummary(),
      ]);
      res.json({
        watches: watches.map((w) => ({ ...w, isOnline: realtime.isUserOnline(w.userId) })),
        savedLogs: summaries.map((s) => ({ ...s, isOnline: realtime.isUserOnline(s.userId) })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل قائمة المراقبة المحفوظة.');
    }
  });

  app.post('/api/admin/activity/watches', requireAdmin, async (req: Request, res: Response) => {
    const schema = z.object({
      numioNumber: accountNumberSchema,
      enabled: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }
    try {
      await ensureSchema();
      await ensurePanelSchema();
      const found = await findUserByNumioNumber(parsed.data.numioNumber);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا الرقم.' });
        return;
      }
      const userId = String(found.row.id);
      const numioNumber = String(found.row.numio_number ?? parsed.data.numioNumber);
      const displayName = String(found.row.display_name ?? '');
      const watch = await setBackgroundActivityWatch({
        userId,
        numioNumber,
        displayName,
        enabled: parsed.data.enabled,
        startedBy: adminActorLabel(req),
      });
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: parsed.data.enabled
          ? 'تفعيل حفظ نشاط مستخدم في الخلفية'
          : 'إيقاف حفظ نشاط مستخدم في الخلفية',
        target: numioNumber,
      });
      res.json({ ok: true, recording: Boolean(watch), watch });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث حالة الحفظ في الخلفية.');
    }
  });

  app.get('/api/admin/activity/logs', requireAdmin, async (req: Request, res: Response) => {
    const cleanNum = normalizeNumioNumber(String(req.query.numioNumber ?? ''));
    const limit = Math.min(2000, Math.max(1, Number(req.query.limit ?? 500) || 500));
    if (!/^\d{1,20}$/.test(cleanNum)) {
      res.status(400).json({ error: 'يرجى تحديد رقم مستخدم صحيح.' });
      return;
    }
    try {
      await ensureSchema();
      await ensurePanelSchema();
      const found = await findUserByNumioNumber(cleanNum);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا الرقم.' });
        return;
      }
      const userId = String(found.row.id);
      const events = await fetchSavedActivityLogs({ userId, limit });
      res.json({
        user: {
          id: userId,
          numioNumber: String(found.row.numio_number ?? cleanNum),
          displayName: String(found.row.display_name ?? ''),
          recording: isUserRecordingInBackground(userId),
        },
        events,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر جلب السجل المحفوظ.');
    }
  });

  app.get('/api/admin/activity/logs/download', requireAdmin, async (req: Request, res: Response) => {
    const cleanNum = normalizeNumioNumber(String(req.query.numioNumber ?? ''));
    if (!/^\d{1,20}$/.test(cleanNum)) {
      res.status(400).json({ error: 'يرجى تحديد رقم مستخدم صحيح.' });
      return;
    }
    try {
      await ensureSchema();
      await ensurePanelSchema();
      const found = await findUserByNumioNumber(cleanNum);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا الرقم.' });
        return;
      }
      const userId = String(found.row.id);
      const numioNumber = String(found.row.numio_number ?? cleanNum);
      const displayName = String(found.row.display_name ?? '');
      const events = await fetchSavedActivityLogs({ userId, limit: 2000 });
      const content = formatActivityEventsToTxt({
        numioNumber,
        displayName,
        events,
        modeLabel: 'Saved Background Log',
      });
      const safeStamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `salmy-activity-${numioNumber}-${safeStamp}.txt`;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', buildSafeContentDisposition(filename, true));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(content);
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل ملف السجل.');
    }
  });

  app.delete('/api/admin/activity/logs', requireAdmin, async (req: Request, res: Response) => {
    const cleanNum = normalizeNumioNumber(String(req.query.numioNumber ?? ''));
    if (!/^\d{1,20}$/.test(cleanNum)) {
      res.status(400).json({ error: 'يرجى تحديد رقم مستخدم صحيح.' });
      return;
    }
    try {
      await ensureSchema();
      await ensurePanelSchema();
      const found = await findUserByNumioNumber(cleanNum);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم بهذا الرقم.' });
        return;
      }
      const userId = String(found.row.id);
      const deletedCount = await deleteSavedActivityLogs(userId);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف سجل نشاط مستخدم محفوظ',
        target: String(found.row.numio_number ?? cleanNum),
        details: `عدد السجلات المحذوفة: ${deletedCount}`,
      });
      res.json({ ok: true, deletedCount });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف السجل المحفوظ.');
    }
  });

  registerShardingAdminRoutes(app, { requireAdmin, adminActorLabel });

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });

  return app;
}
