import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { CallMeta, RealtimeHub } from './realtimeTypes.ts';
import {
  createSession,
  hashPassword,
  isAdminNumber,
  normalizeCallPrivacy,
  normalizeNumioNumber,
  requireAuth,
  revokeOtherUserSessions,
  revokeSessionByHash,
  verifyPassword,
} from './auth.ts';
import {
  createAdminSession,
  getAdminSetupStatus,
  getEnvAdminPasscode,
  requireAdmin,
  revokeAdminSessionByHash,
  verifyAdminPasscode,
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
import { ensureSessionVaultReady } from './sessionVault.ts';
import {
  DatabaseConfigError,
  ensureSchema,
  formatDatabaseError,
  generateUniqueNumioNumber,
  getAllowedPrefixes,
  getSiteConfig,
  getSql,
  isDatabaseConfigured,
  matchesAllowedPrefix,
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


const MISSING_DB_MESSAGE =
  'لم يتم إعداد DATABASE_URL بعد. أضف رابط قاعدة بيانات Neon في Secrets ثم أعد المحاولة.';

const numioNumberSchema = z
  .string()
  .transform(normalizeNumioNumber)
  .refine((val) => /^\d{11}$/.test(val), 'رقم Numio يجب أن يتكون من 11 رقماً.');

const accountNumberSchema = z
  .string()
  .transform(normalizeNumioNumber)
  .refine(
    (val) => /^\d{1,20}$/.test(val),
    'يجب إدخال أرقام فقط (0-9) بطول خانة واحدة على الأقل.'
  );

const adminPasscodeSchema = z.object({
  passcode: z.string().min(6, 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.').max(128),
});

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
  })
  .refine(
    (data) => Boolean(data.displayName || data.password || data.email || data.whoCanCall),
    'يرجى إدخال قيمة واحدة على الأقل للتحديث.'
  );

const createContactSchema = z
  .object({
    numioNumber: z.string().trim().max(24).optional(),
    identifier: z.string().trim().max(60).optional(),
    nickname: z.string().trim().max(50, 'الاسم طويل جداً.').optional(),
  })
  .refine(
    (data) => Boolean((data.numioNumber && data.numioNumber.trim()) || (data.identifier && data.identifier.trim())),
    'أدخل رقم Numio أو اسم الحساب.'
  );

const directThreadSchema = z.object({
  numioNumber: accountNumberSchema,
  ensureThread: z.boolean().optional(),
});

const createMessageSchema = z.object({
  text: z.string().trim().min(1, 'لا يمكن إرسال رسالة فارغة.').max(1000, 'الرسالة طويلة جداً.'),
});

const createAttachmentSchema = z.object({
  kind: z.enum(['image', 'file', 'audio']),
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().max(120).default(''),
  dataBase64: z.string().min(4).max(7_000_000),
  caption: z.string().trim().max(500, 'التعليق طويل جداً.').optional(),
  durationSec: z.number().finite().min(0).max(3600).optional(),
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
    res.status(503).json({ error: MISSING_DB_MESSAGE });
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
  kind: 'image' | 'file' | 'audio';
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  url: string;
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

async function fetchThreadsWithMessages(ownerUserId: string | null) {
  if (ownerUserId === null) {
    return [];
  }
  const sql = getSql();

  const threadRows = (await sql`
          SELECT t.id,
                 CASE
                   WHEN t.peer_numio_number IS NOT NULL AND COALESCE(u.is_named_account, FALSE) = TRUE
                     THEN COALESCE(NULLIF(BTRIM(u.display_name), ''), t.peer_numio_number)
                   WHEN t.peer_numio_number IS NOT NULL
                     THEN COALESCE(NULLIF(BTRIM(c.nickname), ''), t.peer_numio_number)
                   ELSE t.name
                 END AS name,
                 t.initials,
                 t.avatar,
                 CASE
                   WHEN t.peer_numio_number IS NOT NULL AND COALESCE(u.is_named_account, FALSE) = TRUE
                     THEN 'حساب بالاسم'
                   ELSE t.subtitle
                 END AS subtitle,
                 COALESCE(t.peer_user_id, u.id) AS peer_user_id,
                 t.peer_numio_number,
                 COALESCE(u.is_named_account, FALSE) AS peer_is_named,
                 COALESCE(u.is_verified, FALSE) AS peer_is_verified,
                 t.pinned_message_id,
                 t.sort_order
          FROM threads t
          LEFT JOIN contacts c
            ON c.owner_user_id = t.owner_user_id
           AND t.peer_numio_number IS NOT NULL
           AND c.contact_numio_number = t.peer_numio_number
          LEFT JOIN users u
            ON t.peer_numio_number IS NOT NULL
           AND u.numio_number = t.peer_numio_number
          WHERE t.owner_user_id = ${ownerUserId}
            AND COALESCE(t.is_group, FALSE) = FALSE
          ORDER BY t.sort_order ASC, t.created_at DESC
        `) as ThreadRow[];

  const groupRows = (await sql`
          SELECT t.id,
                 t.name,
                 t.initials,
                 t.avatar,
                 COALESCE(t.group_description, '') AS group_description,
                 t.group_invite_code,
                 t.group_owner_id,
                 t.pinned_message_id,
                 t.created_at,
                 gm.role AS my_role,
                 gm.last_read_at,
                 (SELECT COUNT(*)::int FROM group_members gm2 WHERE gm2.group_id = t.id) AS member_count
          FROM threads t
          INNER JOIN group_members gm
            ON gm.group_id = t.id
           AND gm.user_id = ${ownerUserId}
          WHERE COALESCE(t.is_group, FALSE) = TRUE
          ORDER BY t.created_at DESC
        `) as Array<Record<string, unknown>>;

  if (threadRows.length === 0 && groupRows.length === 0) {
    return [];
  }

  const mapped: Array<{
    id: string;
    name: string;
    initials: string;
    avatar: string;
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

  if (threadRows.length > 0) {
    const threadIds = threadRows.map((row) => String(row.id));
    const messageRows = (await sql`
      SELECT m.id, m.thread_id, m.sender, m.body, m.is_read, m.deleted_for_all, m.created_at,
             m.attachment_id,
             m.call_meta,
             a.kind AS att_kind,
             a.original_name AS att_name,
             a.mime_type AS att_mime,
             a.size_bytes AS att_size,
             a.duration_sec AS att_duration
      FROM messages m
      LEFT JOIN message_attachments a ON a.id = m.attachment_id
      WHERE m.thread_id = ANY(${threadIds}::text[])
      ORDER BY m.created_at ASC
    `) as MessageRow[];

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

    for (const row of messageRows) {
      const tid = String(row.thread_id);
      const list = messagesByThread.get(tid) ?? [];
      const createdAtDate =
        row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
      const deletedForAll = Boolean(row.deleted_for_all);
      const attachment: MessageAttachmentMeta | null =
        !deletedForAll && row.attachment_id && row.att_kind && row.att_name && row.att_mime
          ? {
              id: String(row.attachment_id),
              kind:
                row.att_kind === 'image' || row.att_kind === 'audio' ? row.att_kind : 'file',
              name: String(row.att_name),
              mimeType: String(row.att_mime),
              sizeBytes: Number(row.att_size ?? 0),
              durationSec: row.att_duration !== null ? Number(row.att_duration) : null,
              url: `/api/attachments/${String(row.attachment_id)}`,
            }
          : null;
      const callMeta = !deletedForAll ? parseCallMeta(row.call_meta) : null;
      list.push({
        id: String(row.id),
        sender: row.sender === 'me' ? 'me' : 'them',
        text: deletedForAll ? '' : String(row.body),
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

    for (const thread of threadRows) {
      const messages = messagesByThread.get(String(thread.id)) ?? [];
      const peerNum = thread.peer_numio_number ? String(thread.peer_numio_number) : null;
      const peerUserId = thread.peer_user_id ? String(thread.peer_user_id) : null;
      const rawPinnedId = thread.pinned_message_id ? String(thread.pinned_message_id) : null;
      const pinnedMessageId =
        rawPinnedId && messages.some((m) => m.id === rawPinnedId && !m.deletedForAll)
          ? rawPinnedId
          : null;
      const resolvedName = String(thread.name);
      const resolvedInitials =
        peerNum && resolvedName === peerNum
          ? 'N'
          : peerNum
            ? resolvedName.trim().slice(0, 1) || 'N'
            : String(thread.initials);
      const unreadCount = messages.reduce(
        (acc, m) => (m.sender === 'them' && !m.read && !m.deletedForAll ? acc + 1 : acc),
        0
      );
      mapped.push({
        id: String(thread.id),
        name: resolvedName,
        initials: resolvedInitials,
        avatar: String(thread.avatar),
        subtitle: String(thread.subtitle),
        peerUserId,
        peerNumioNumber: peerNum,
        isNamedAccount: Boolean(thread.peer_is_named),
        isVerified: Boolean(thread.peer_is_verified),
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

  if (groupRows.length > 0) {
    const groupIds = groupRows.map((g) => String(g.id));
    const groupMsgRows = (await sql`
      SELECT m.id, m.thread_id, m.sender_user_id, m.body, m.is_read, m.deleted_for_all,
             COALESCE(m.is_system, FALSE) AS is_system,
             m.created_at, m.attachment_id,
             a.kind AS att_kind, a.original_name AS att_name, a.mime_type AS att_mime,
             a.size_bytes AS att_size, a.duration_sec AS att_duration,
             u.numio_number AS sender_num, u.display_name AS sender_display_name,
             COALESCE(u.is_named_account, FALSE) AS sender_is_named,
             COALESCE(u.is_verified, FALSE) AS sender_is_verified,
             c.nickname AS sender_nickname
      FROM messages m
      LEFT JOIN message_attachments a ON a.id = m.attachment_id
      LEFT JOIN users u ON u.id = m.sender_user_id
      LEFT JOIN contacts c
        ON c.owner_user_id = ${ownerUserId}
       AND u.numio_number IS NOT NULL
       AND c.contact_numio_number = u.numio_number
      WHERE m.thread_id = ANY(${groupIds}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM group_message_deletions d
          WHERE d.message_id = m.id AND d.user_id = ${ownerUserId}
        )
      ORDER BY m.created_at ASC
    `) as Array<Record<string, unknown>>;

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
      const senderNum = row.sender_num ? String(row.sender_num) : '';
      const senderName = resolveDisplayLabel({
        numioNumber: senderNum,
        displayName: row.sender_display_name ? String(row.sender_display_name) : null,
        isNamedAccount: Boolean(row.sender_is_named),
        nickname: row.sender_nickname ? String(row.sender_nickname) : null,
      });
      const attachment: MessageAttachmentMeta | null =
        !deletedForAll && row.attachment_id && row.att_kind && row.att_name && row.att_mime
          ? {
              id: String(row.attachment_id),
              kind:
                row.att_kind === 'image' || row.att_kind === 'audio' ? row.att_kind : 'file',
              name: String(row.att_name),
              mimeType: String(row.att_mime),
              sizeBytes: Number(row.att_size ?? 0),
              durationSec: row.att_duration !== null ? Number(row.att_duration) : null,
              url: `/api/attachments/${String(row.attachment_id)}`,
            }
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
        senderIsVerified: Boolean(row.sender_is_verified),
        isSystem,
      });
      msgsByGroup.set(tid, list);
    }

    for (const g of groupRows) {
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

  if (ownerUserId !== null) {
    mapped.sort((a, b) => b.lastTs - a.lastTs);
  }

  return mapped.map(({ lastTs: _lastTs, ...rest }) => rest);
}

export function createExpressApp(realtime: RealtimeHub): express.Express {
  const app = express();
  app.disable('x-powered-by');
  // Allow larger JSON body strictly for attachment upload route
  app.use('/api/threads/:threadId/attachments', express.json({ limit: '7mb' }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, databaseConfigured: isDatabaseConfigured() });
  });

  registerGroupRoutes(app, realtime);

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

  const parseConfiguredIceUrlList = (raw: string): string[] => {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    let candidates: string[] = [];
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          candidates = parsed.filter((item): item is string => typeof item === 'string');
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as { urls?: unknown; url?: unknown };
          if (Array.isArray(obj.urls)) {
            candidates = obj.urls.filter((item): item is string => typeof item === 'string');
          } else if (typeof obj.urls === 'string') {
            candidates = obj.urls.split(/[\n,;\s]+/);
          } else if (typeof obj.url === 'string') {
            candidates = obj.url.split(/[\n,;\s]+/);
          }
        }
      } catch {
        candidates = trimmed.replace(/^\s*\[|\]\s*$/g, '').split(/[\n,;\s]+/);
      }
    } else {
      candidates = trimmed.split(/[\n,;\s]+/);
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

  app.get('/api/calls/ice-servers', requireAuth, (_req: Request, res: Response) => {
    const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ];
    const rawTurnUrl = process.env.TURN_URL?.trim() ?? '';
    const turnUsername = process.env.TURN_USERNAME?.trim() ?? '';
    const turnCredential = process.env.TURN_CREDENTIAL?.trim() ?? '';
    let turnConfigured = false;
    if (rawTurnUrl) {
      const parsedUrls = parseConfiguredIceUrlList(rawTurnUrl);
      const stunUrls = parsedUrls.filter((u) => /^stuns?:/i.test(u));
      const turnUrls = parsedUrls.filter((u) => /^turns?:/i.test(u));

      if (stunUrls.length > 0) {
        iceServers.push({
          urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls,
        });
      }
      if (turnUrls.length > 0 && turnUsername && turnCredential) {
        iceServers.push({
          urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
          username: turnUsername,
          credential: turnCredential,
        });
        turnConfigured = true;
      } else if (turnUrls.length === 0) {
        console.warn('TURN_URL is set but yielded no valid turn:/turns: URLs.');
      } else {
        console.warn('TURN_URL is set but TURN_USERNAME or TURN_CREDENTIAL is missing.');
      }
    }
    res.json({ iceServers, turnConfigured });
  });

  app.get('/api/calls/history', requireAuth, async (req: Request, res: Response) => {
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }
    const userId = req.user!.id;
    try {
      await ensureSchema();
      const sql = getSql();
      const rows = (await sql`
        SELECT cl.id,
               cl.caller_user_id,
               cl.callee_user_id,
               cl.call_type,
               cl.status,
               cl.duration_sec,
               cl.created_at,
               u.numio_number AS peer_numio_number,
               u.display_name AS peer_display_name,
               COALESCE(u.is_named_account, FALSE) AS peer_is_named,
               COALESCE(u.is_verified, FALSE) AS peer_is_verified,
               c.nickname AS peer_nickname
        FROM call_logs cl
        LEFT JOIN users u
          ON u.id = CASE
            WHEN cl.caller_user_id = ${userId} THEN cl.callee_user_id
            ELSE cl.caller_user_id
          END
        LEFT JOIN contacts c
          ON c.owner_user_id = ${userId}
         AND u.numio_number IS NOT NULL
         AND c.contact_numio_number = u.numio_number
        WHERE (cl.caller_user_id = ${userId} AND cl.caller_deleted = FALSE)
           OR (cl.callee_user_id = ${userId} AND cl.callee_deleted = FALSE)
        ORDER BY cl.created_at DESC
        LIMIT 100
      `) as Array<Record<string, unknown>>;

      const calls = rows.map((row) => {
        const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
        const calleeId = row.callee_user_id ? String(row.callee_user_id) : '';
        const isOutgoing = callerId === userId;
        const peerUserId = isOutgoing ? calleeId || null : callerId || null;
        const peerNumioNumber = row.peer_numio_number ? String(row.peer_numio_number) : '';
        const peerIsNamed = Boolean(row.peer_is_named);
        const peerDisplayName = row.peer_display_name ? String(row.peer_display_name).trim() : '';
        const nickname = row.peer_nickname ? String(row.peer_nickname).trim() : '';
        const peerName = peerIsNamed
          ? peerDisplayName || peerNumioNumber || 'حساب Numio'
          : nickname || peerNumioNumber || 'مستخدم Numio';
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
          isVerified: Boolean(row.peer_is_verified),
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
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }
    const userId = req.user!.id;
    const ownerNumioNumber = req.user!.numioNumber;
    const ownerDisplayName = req.user!.displayName || ownerNumioNumber;
    try {
      await ensureSchema();
      const sql = getSql();
      const existingCalls = (await sql`
        SELECT cl.id,
               cl.caller_user_id,
               cl.callee_user_id,
               cl.call_type,
               cl.status,
               cl.duration_sec,
               cl.created_at,
               u.numio_number AS peer_numio_number,
               u.display_name AS peer_display_name,
               c.nickname AS peer_nickname
        FROM call_logs cl
        LEFT JOIN users u
          ON u.id = CASE
            WHEN cl.caller_user_id = ${userId} THEN cl.callee_user_id
            ELSE cl.caller_user_id
          END
        LEFT JOIN contacts c
          ON c.owner_user_id = ${userId}
         AND u.numio_number IS NOT NULL
         AND c.contact_numio_number = u.numio_number
        WHERE (cl.caller_user_id = ${userId} AND cl.caller_deleted = FALSE)
           OR (cl.callee_user_id = ${userId} AND cl.callee_deleted = FALSE)
        ORDER BY cl.created_at DESC
        LIMIT 500
      `) as Array<Record<string, unknown>>;

      const trashInserts = existingCalls.map((row) => {
        const callerId = row.caller_user_id ? String(row.caller_user_id) : '';
        const isOutgoing = callerId === userId;
        const direction: 'outgoing' | 'incoming' = isOutgoing ? 'outgoing' : 'incoming';
        const callType: 'audio' | 'video' = String(row.call_type) === 'video' ? 'video' : 'audio';
        const status = String(row.status ?? 'missed');
        const durationSec = Number(row.duration_sec ?? 0);
        const peerNumioNumber = row.peer_numio_number ? String(row.peer_numio_number) : null;
        const peerNickname = row.peer_nickname ? String(row.peer_nickname).trim() : '';
        const peerDisplay = row.peer_display_name ? String(row.peer_display_name).trim() : '';
        const peerName = peerNickname || peerDisplay || peerNumioNumber || 'مستخدم Numio';
        const payload = {
          callId: String(row.id),
          callType,
          status,
          direction,
          durationSec,
          createdAt: toIsoTimestamp(row.created_at),
        };
        return sql`
          INSERT INTO admin_trash (
            id, owner_user_id, owner_numio_number, owner_display_name,
            item_type, title, peer_numio_number, peer_name, payload, deleted_at
          ) VALUES (
            ${crypto.randomUUID()},
            ${userId},
            ${ownerNumioNumber},
            ${ownerDisplayName},
            'call',
            ${buildCallTrashTitle(callType, direction, peerName)},
            ${peerNumioNumber},
            ${peerName},
            ${JSON.stringify(payload)}::jsonb,
            NOW()
          )
        `;
      });

      await sql.transaction([
        ...trashInserts,
        sql`
          UPDATE call_logs
          SET caller_deleted = TRUE
          WHERE caller_user_id = ${userId} AND caller_deleted = FALSE
        `,
        sql`
          UPDATE call_logs
          SET callee_deleted = TRUE
          WHERE callee_user_id = ${userId} AND callee_deleted = FALSE
        `,
        sql`
          DELETE FROM call_logs
          WHERE (caller_deleted = TRUE OR caller_user_id IS NULL)
            AND (callee_deleted = TRUE OR callee_user_id IS NULL)
        `,
      ]);
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر مسح سجل المكالمات.');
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
      res.status(503).json({ error: MISSING_DB_MESSAGE });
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

      const sql = getSql();

      const existingNumber = await sql`
        SELECT 1 FROM users WHERE numio_number = ${numioNumber} LIMIT 1
      `;
      if (existingNumber.length > 0) {
        res.status(409).json({
          error: 'هذا الرقم تم حجزه للتو، اضغط "تغيير الرقم" للحصول على رقم جديد.',
        });
        return;
      }

      if (normalizedEmail) {
        const existingEmail = await sql`
          SELECT 1 FROM users WHERE email = ${normalizedEmail} LIMIT 1
        `;
        if (existingEmail.length > 0) {
          res.status(409).json({ error: 'هذا البريد الإلكتروني مربوط برقم آخر بالفعل.' });
          return;
        }
      }

      const userId = crypto.randomUUID();
      const passwordHash = password ? await hashPassword(password) : null;
      const displayName = numioNumber;

      await sql`
        INSERT INTO users (id, numio_number, display_name, email, password_hash)
        VALUES (${userId}, ${numioNumber}, ${displayName}, ${normalizedEmail}, ${passwordHash})
      `;

      const token = await createSession(userId, req, res);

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
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    const { numioNumber, password } = parsed.data;

    try {
      await ensureSchema();
      const sql = getSql();

      const rows = await sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled, totp_secret_encrypted, who_can_call, is_named_account, is_verified, is_banned, ban_reason
        FROM users
        WHERE numio_number = ${numioNumber}
        LIMIT 1
      `;

      if (rows.length === 0) {
        res.status(401).json({ error: 'الرقم أو كلمة المرور غير صحيحة.' });
        return;
      }

      const userRow = rows[0];
      if (userRow.is_banned) {
        const reason = userRow.ban_reason ? ` السبب: ${String(userRow.ban_reason)}` : '';
        res.status(403).json({ error: `تم إيقاف هذا الحساب من قبل الإدارة.${reason}` });
        return;
      }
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
      const sql = getSql();
      const userId = req.user!.id;

      if (parsed.data.displayName && !req.user!.isNamedAccount) {
        await sql`UPDATE users SET display_name = ${parsed.data.displayName} WHERE id = ${userId}`;
      }

      if (parsed.data.email) {
        const normalizedEmail = parsed.data.email.toLowerCase();
        const taken = await sql`
          SELECT 1 FROM users WHERE email = ${normalizedEmail} AND id <> ${userId} LIMIT 1
        `;
        if (taken.length > 0) {
          res.status(409).json({ error: 'هذا البريد الإلكتروني مربوط برقم آخر بالفعل.' });
          return;
        }
        await sql`UPDATE users SET email = ${normalizedEmail} WHERE id = ${userId}`;
      }

      if (parsed.data.password) {
        const newHash = await hashPassword(parsed.data.password);
        await sql`UPDATE users SET password_hash = ${newHash} WHERE id = ${userId}`;
        // Immediately revoke all other active sessions for this user when password changes
        await revokeOtherUserSessions(userId, req.sessionTokenHash);
      }

      if (parsed.data.whoCanCall) {
        await sql`UPDATE users SET who_can_call = ${parsed.data.whoCanCall} WHERE id = ${userId}`;
      }

      const updatedRows = await sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled, who_can_call, is_named_account, is_verified
        FROM users WHERE id = ${userId} LIMIT 1
      `;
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
          isNamedAccount: Boolean(row.is_named_account),
          isVerified: Boolean(row.is_verified),
          isAdmin: isAdminNumber(String(row.numio_number)),
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث بيانات الحساب.');
    }
  });

  // Two-Factor Authentication (TOTP) endpoints
  app.post('/api/auth/2fa/setup', requireAuth, async (req: Request, res: Response) => {
    try {
      const sql = getSql();
      const userId = req.user!.id;
      const secret = generateTotpSecret();
      const encryptedPending = encryptTotpSecret(userId, secret);

      await sql`
        UPDATE users
        SET totp_pending_secret_encrypted = ${encryptedPending}
        WHERE id = ${userId}
      `;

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
      const sql = getSql();
      const userId = req.user!.id;
      const rows = await sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_pending_secret_encrypted, who_can_call
        FROM users
        WHERE id = ${userId}
        LIMIT 1
      `;
      const row = rows[0];
      if (!row?.totp_pending_secret_encrypted) {
        res.status(400).json({ error: 'ابدأ إعداد المصادقة الثنائية أولاً.' });
        return;
      }

      const secret = decryptTotpSecret(userId, String(row.totp_pending_secret_encrypted));
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        res.status(400).json({ error: 'الرمز المدخل غير صحيح. تأكد من تطبيق المصادقة.' });
        return;
      }

      const activeEncrypted = encryptTotpSecret(userId, secret);
      await sql`
        UPDATE users
        SET totp_enabled = TRUE,
            totp_secret_encrypted = ${activeEncrypted},
            totp_pending_secret_encrypted = NULL
        WHERE id = ${userId}
      `;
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
      const sql = getSql();
      const userId = req.user!.id;
      const rows = await sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_secret_encrypted, who_can_call
        FROM users
        WHERE id = ${userId}
        LIMIT 1
      `;
      const row = rows[0];
      const secret = decryptTotpSecret(
        userId,
        row?.totp_secret_encrypted ? String(row.totp_secret_encrypted) : null
      );
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        res.status(400).json({ error: 'الرمز المدخل غير صحيح.' });
        return;
      }

      await sql`
        UPDATE users
        SET totp_enabled = FALSE,
            totp_secret_encrypted = NULL,
            totp_pending_secret_encrypted = NULL
        WHERE id = ${userId}
      `;

      res.json({
        user: {
          id: String(row.id),
          numioNumber: String(row.numio_number),
          displayName: String(row.display_name),
          email: row.email ? String(row.email) : null,
          hasPassword: Boolean(row.password_hash),
          totpEnabled: false,
          whoCanCall: normalizeCallPrivacy(row.who_can_call),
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
      const sql = getSql();
      const digitsOnly = normalizeNumioNumber(raw);
      const isNumberLookup = /^\d{1,20}$/.test(digitsOnly) && /^[\d\s]+$/.test(raw);

      if (isNumberLookup) {
        const rows = await sql`
          SELECT id, numio_number, display_name,
                 COALESCE(is_named_account, FALSE) AS is_named_account,
                 COALESCE(is_verified, FALSE) AS is_verified
          FROM users
          WHERE numio_number = ${digitsOnly}
          LIMIT 1
        `;
        if (rows.length === 0) {
          res.json({ found: false, registered: false, isNamedAccount: false, isVerified: false });
          return;
        }
        const peer = rows[0];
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

      const rows = await sql`
        SELECT id, numio_number, display_name, is_named_account,
               COALESCE(is_verified, FALSE) AS is_verified
        FROM users
        WHERE is_named_account = TRUE
          AND LOWER(BTRIM(display_name)) = LOWER(BTRIM(${raw}))
        LIMIT 1
      `;
      if (rows.length === 0) {
        res.json({ found: false, registered: false, isNamedAccount: false, isVerified: false });
        return;
      }
      const peer = rows[0];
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
      const sql = getSql();
      const rows = await sql`
        SELECT c.id, c.contact_numio_number, c.nickname, c.contact_user_id, c.created_at,
               u.id AS live_user_id,
               u.display_name AS peer_display_name,
               COALESCE(u.is_named_account, FALSE) AS peer_is_named,
               COALESCE(u.is_verified, FALSE) AS peer_is_verified
        FROM contacts c
        LEFT JOIN users u ON u.numio_number = c.contact_numio_number
        WHERE c.owner_user_id = ${req.user!.id}
        ORDER BY c.created_at DESC
      `;

      res.json({
        contacts: rows.map((row) => {
          const isNamed = Boolean(row.peer_is_named);
          const officialName = row.peer_display_name ? String(row.peer_display_name).trim() : '';
          return {
            id: String(row.id),
            numioNumber: String(row.contact_numio_number),
            nickname: isNamed && officialName ? officialName : String(row.nickname),
            isNamedAccount: isNamed,
            isVerified: Boolean(row.peer_is_verified),
            peerUserId: row.live_user_id
              ? String(row.live_user_id)
              : row.contact_user_id
                ? String(row.contact_user_id)
                : null,
            registered: Boolean(row.live_user_id || row.contact_user_id),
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
      const sql = getSql();
      const digitsOnly = normalizeNumioNumber(rawInput);
      const isDirectNumber = /^\d{1,20}$/.test(digitsOnly) && /^[\d\s]+$/.test(rawInput);

      let resolvedNumber = '';
      let peerRow: Record<string, unknown> | null = null;

      if (isDirectNumber) {
        resolvedNumber = digitsOnly;
        const peerRows = await sql`
          SELECT id, numio_number, display_name,
                 COALESCE(is_named_account, FALSE) AS is_named_account,
                 COALESCE(is_verified, FALSE) AS is_verified
          FROM users
          WHERE numio_number = ${resolvedNumber}
          LIMIT 1
        `;
        peerRow = (peerRows[0] as Record<string, unknown>) ?? null;
      } else {
        // Resolve exact official name of an admin-created named account
        const peerRows = await sql`
          SELECT id, numio_number, display_name, is_named_account,
                 COALESCE(is_verified, FALSE) AS is_verified
          FROM users
          WHERE is_named_account = TRUE
            AND LOWER(BTRIM(display_name)) = LOWER(BTRIM(${rawInput}))
          LIMIT 1
        `;
        if (peerRows.length === 0) {
          res.status(400).json({
            error: 'أدخل رقم Numio صحيحاً (أرقام 0-9) أو اسماً رسمياً مطابقاً لحساب معتمد.',
          });
          return;
        }
        peerRow = peerRows[0] as Record<string, unknown>;
        resolvedNumber = String(peerRow.numio_number);
      }

      if (resolvedNumber === req.user!.numioNumber) {
        res.status(400).json({ error: 'لا يمكنك إضافة حسابك الشخصي إلى جهات الاتصال.' });
        return;
      }

      const peerId = peerRow?.id ? String(peerRow.id) : null;
      const isNamedAccount = Boolean(peerRow?.is_named_account);
      const officialName = peerRow?.display_name ? String(peerRow.display_name).trim() : '';

      // Server strictly locks the official name for named accounts (cannot be overridden by other party)
      const finalName = isNamedAccount
        ? officialName || resolvedNumber
        : nickname && nickname.length > 0
          ? nickname
          : resolvedNumber;

      const existing = await sql`
        SELECT id FROM contacts
        WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${resolvedNumber}
        LIMIT 1
      `;
      if (existing.length > 0) {
        res.status(409).json({
          error: isNamedAccount
            ? 'هذا الحساب مضاف بالفعل إلى جهات اتصالك.'
            : 'هذا الرقم مضاف بالفعل إلى جهات اتصالك.',
        });
        return;
      }

      const id = crypto.randomUUID();
      const inserted = await sql`
        INSERT INTO contacts (id, owner_user_id, contact_user_id, contact_numio_number, nickname)
        VALUES (${id}, ${req.user!.id}, ${peerId}, ${resolvedNumber}, ${finalName})
        RETURNING id, contact_numio_number, nickname, created_at
      `;
      const row = inserted[0];

      res.status(201).json({
        contact: {
          id: String(row.id),
          numioNumber: String(row.contact_numio_number),
          nickname: String(row.nickname),
          isNamedAccount,
          isVerified: Boolean(peerRow?.is_verified),
          peerUserId: peerId,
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
      const sql = getSql();
      const deleted = await sql`
        DELETE FROM contacts
        WHERE id = ${contactId} AND owner_user_id = ${req.user!.id}
        RETURNING id
      `;
      if (deleted.length === 0) {
        res.status(404).json({ error: 'جهة الاتصال غير موجودة.' });
        return;
      }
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
      const sql = getSql();
      const contactRows = await sql`
        SELECT c.id, c.contact_numio_number, c.nickname,
               u.id AS peer_id,
               u.display_name AS peer_display_name,
               COALESCE(u.is_named_account, FALSE) AS peer_is_named
        FROM contacts c
        LEFT JOIN users u ON u.numio_number = c.contact_numio_number
        WHERE c.id = ${contactId} AND c.owner_user_id = ${req.user!.id}
        LIMIT 1
      `;

      if (contactRows.length === 0) {
        res.status(404).json({ error: 'جهة الاتصال غير موجودة.' });
        return;
      }

      const contact = contactRows[0];
      const peerNumber = String(contact.contact_numio_number);
      const peerIsNamed = Boolean(contact.peer_is_named);
      const peerDisplayName = contact.peer_display_name
        ? String(contact.peer_display_name).trim()
        : '';
      const nickname =
        peerIsNamed && peerDisplayName ? peerDisplayName : String(contact.nickname);
      const peerSubtitle = peerIsNamed ? 'حساب بالاسم' : peerNumber;
      const peerId = contact.peer_id ? String(contact.peer_id) : null;
      const threadId = `${req.user!.id}-num-${peerNumber}`;
      const initials = nickname.trim().slice(0, 1) || 'N';

      await sql`
        INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
        VALUES (${threadId}, ${req.user!.id}, ${peerId}, ${peerNumber}, ${nickname}, ${initials}, '', ${peerSubtitle}, 0)
        ON CONFLICT (id) DO UPDATE
        SET name = EXCLUDED.name,
            initials = EXCLUDED.initials,
            subtitle = EXCLUDED.subtitle,
            peer_user_id = COALESCE(EXCLUDED.peer_user_id, threads.peer_user_id)
      `;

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
      const sql = getSql();
      const [peerRows, contactRows, blockedByMeRows] = await Promise.all([
        sql`
          SELECT id, display_name,
                 COALESCE(is_named_account, FALSE) AS is_named_account,
                 COALESCE(is_verified, FALSE) AS is_verified
          FROM users WHERE numio_number = ${peerNumber} LIMIT 1
        `,
        sql`
          SELECT nickname FROM contacts
          WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${peerNumber}
          LIMIT 1
        `,
        sql`
          SELECT 1 FROM blocked_users
          WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${peerNumber}
          LIMIT 1
        `,
      ]);

      const peerUserId = peerRows[0]?.id ? String(peerRows[0].id) : null;
      const peerIsNamed = Boolean(peerRows[0]?.is_named_account);
      const peerOfficialName = peerRows[0]?.display_name
        ? String(peerRows[0].display_name).trim()
        : '';
      const registered = Boolean(peerUserId);
      const savedNickname = contactRows[0]?.nickname ? String(contactRows[0].nickname).trim() : '';
      const nickname = peerIsNamed
        ? peerOfficialName || peerNumber
        : savedNickname || peerNumber;
      const peerSubtitle = peerIsNamed ? 'حساب بالاسم' : peerNumber;
      const blockedByMe = blockedByMeRows.length > 0;

      let blockedByPeer = false;
      if (peerUserId) {
        const blockedByPeerRows = await sql`
          SELECT 1 FROM blocked_users
          WHERE blocker_user_id = ${peerUserId} AND blocked_numio_number = ${req.user!.numioNumber}
          LIMIT 1
        `;
        blockedByPeer = blockedByPeerRows.length > 0;
      }

      const candidateThreadId = `${req.user!.id}-num-${peerNumber}`;
      let threadId: string | null = null;

      if (ensureThread) {
        const initials = nickname.trim().slice(0, 1) || 'N';
        await sql`
          INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
          VALUES (${candidateThreadId}, ${req.user!.id}, ${peerUserId}, ${peerNumber}, ${nickname}, ${initials}, '', ${peerSubtitle}, 0)
          ON CONFLICT (id) DO UPDATE
          SET name = EXCLUDED.name,
              initials = EXCLUDED.initials,
              subtitle = EXCLUDED.subtitle,
              peer_user_id = COALESCE(EXCLUDED.peer_user_id, threads.peer_user_id)
        `;
        threadId = candidateThreadId;
      } else {
        const existingThread = await sql`
          SELECT id FROM threads
          WHERE id = ${candidateThreadId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `;
        threadId = existingThread[0]?.id ? String(existingThread[0].id) : null;
      }

      res.json({
        threadId,
        peerUserId,
        numioNumber: peerNumber,
        nickname,
        isNamedAccount: peerIsNamed,
        isVerified: Boolean(peerRows[0]?.is_verified),
        registered,
        blockedByMe,
        blockedByPeer,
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
      const threads = await fetchThreadsWithMessages(req.user!.id);
      res.json({ threads });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المحادثات.');
    }
  });

  // Mark all unread incoming messages across all threads as read
  app.post('/api/threads/read-all', requireAuth, async (req: Request, res: Response) => {
    try {
      const sql = getSql();
      const updated = await sql`
        UPDATE messages m
        SET is_read = TRUE
        FROM threads t
        WHERE m.thread_id = t.id
          AND t.owner_user_id = ${req.user!.id}
          AND m.sender = 'them'
          AND m.is_read = FALSE
        RETURNING m.id, m.thread_id, m.source_message_id, t.peer_user_id
      `;

      const sourceIds = updated
        .map((r) => (r.source_message_id ? String(r.source_message_id) : null))
        .filter((id): id is string => Boolean(id));

      if (sourceIds.length > 0) {
        const senderRows = await sql`
          UPDATE messages
          SET is_read = TRUE
          WHERE id = ANY(${sourceIds}::uuid[])
          RETURNING id, thread_id, user_id
        `;
        const grouped = new Map<string, { senderUserId: string; threadId: string; ids: string[] }>();
        for (const r of senderRows) {
          const senderUserId = String(r.user_id ?? '');
          const senderThreadId = String(r.thread_id ?? '');
          if (!senderUserId || !senderThreadId) continue;
          const key = `${senderUserId}:${senderThreadId}`;
          const entry = grouped.get(key) ?? { senderUserId, threadId: senderThreadId, ids: [] };
          entry.ids.push(String(r.id));
          grouped.set(key, entry);
        }
        for (const entry of grouped.values()) {
          realtime.broadcastReadReceipt({
            senderUserId: entry.senderUserId,
            senderThreadId: entry.threadId,
            messageIds: entry.ids,
          });
        }
      }

      const touchedGroups = await sql`
        UPDATE group_members
        SET last_read_at = NOW()
        WHERE user_id = ${req.user!.id}
        RETURNING group_id
      `;
      for (const gr of touchedGroups) {
        realtime.broadcastUnreadChanged({
          userId: req.user!.id,
          threadId: String(gr.group_id),
          unreadCount: 0,
        });
      }

      const touchedThreads = new Set(updated.map((r) => String(r.thread_id)));
      for (const tid of touchedThreads) {
        realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId: tid, unreadCount: 0 });
      }

      res.json({ ok: true, updatedCount: updated.length + touchedGroups.length });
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
      const sql = getSql();
      const groupCheck = await sql`
        SELECT group_id FROM group_members
        WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
        LIMIT 1
      `;
      if (groupCheck.length > 0) {
        await sql`
          UPDATE group_members
          SET last_read_at = NOW()
          WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
        `;
        realtime.broadcastUnreadChanged({ userId: req.user!.id, threadId, unreadCount: 0 });
        res.json({ ok: true, readCount: 0, unreadCount: 0 });
        return;
      }

      const ownership = await sql`
        SELECT id FROM threads
        WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
        LIMIT 1
      `;
      if (ownership.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const updated = await sql`
        UPDATE messages
        SET is_read = TRUE
        WHERE thread_id = ${threadId}
          AND sender = 'them'
          AND is_read = FALSE
        RETURNING id, source_message_id
      `;

      const sourceIds = updated
        .map((r) => (r.source_message_id ? String(r.source_message_id) : null))
        .filter((id): id is string => Boolean(id));

      if (sourceIds.length > 0) {
        const senderRows = await sql`
          UPDATE messages
          SET is_read = TRUE
          WHERE id = ANY(${sourceIds}::uuid[])
          RETURNING id, thread_id, user_id
        `;
        const grouped = new Map<string, { senderUserId: string; threadId: string; ids: string[] }>();
        for (const r of senderRows) {
          const senderUserId = String(r.user_id ?? '');
          const senderThreadId = String(r.thread_id ?? '');
          if (!senderUserId || !senderThreadId) continue;
          const key = `${senderUserId}:${senderThreadId}`;
          const entry = grouped.get(key) ?? { senderUserId, threadId: senderThreadId, ids: [] };
          entry.ids.push(String(r.id));
          grouped.set(key, entry);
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
      const sql = getSql();
      const ownership = await sql`
        SELECT id FROM threads
        WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
        LIMIT 1
      `;
      if (ownership.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const latest = await sql`
        SELECT id FROM messages
        WHERE thread_id = ${threadId} AND sender = 'them'
        ORDER BY created_at DESC
        LIMIT 1
      `;

      if (latest.length === 0) {
        res.status(400).json({ error: 'لا توجد رسائل واردة لتحديدها كغير مقروءة.' });
        return;
      }

      await sql`
        UPDATE messages SET is_read = FALSE WHERE id = ${String(latest[0].id)}
      `;

      const countRows = await sql`
        SELECT COUNT(*)::int AS cnt FROM messages
        WHERE thread_id = ${threadId} AND sender = 'them' AND is_read = FALSE
      `;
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
        const sql = getSql();
        const groupMembership = await getGroupMembership(threadId, req.user!.id);
        if (groupMembership) {
          const msgId = crypto.randomUUID();
          const inserted = await sql`
            INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
            VALUES (${msgId}, ${threadId}, ${req.user!.id}, ${req.user!.id}, 'me', ${parsed.data.text}, TRUE, FALSE)
            RETURNING id, body, created_at
          `;
          await sql`
            UPDATE group_members SET last_read_at = NOW()
            WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
          `;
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

        const ownership = await sql`
          SELECT id, peer_user_id, peer_numio_number FROM threads
          WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `;

        if (ownership.length === 0) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }

        const peerNum = ownership[0].peer_numio_number ? String(ownership[0].peer_numio_number) : '';
        const peerUserIdCheck = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
        if (peerNum) {
          const blockedByMe = await sql`
            SELECT 1 FROM blocked_users
            WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${peerNum}
            LIMIT 1
          `;
          if (blockedByMe.length > 0) {
            res.status(403).json({ error: 'لا يمكنك إرسال رسالة لأن هذا المستخدم محظور. قم بإلغاء الحظر أولاً.' });
            return;
          }
          if (peerUserIdCheck) {
            const blockedByPeer = await sql`
              SELECT 1 FROM blocked_users
              WHERE blocker_user_id = ${peerUserIdCheck} AND blocked_numio_number = ${req.user!.numioNumber}
              LIMIT 1
            `;
            if (blockedByPeer.length > 0) {
              res.status(403).json({ error: 'لا يمكن تسليم رسالتك إلى هذا المستخدم حالياً.' });
              return;
            }
          }
        }

        const msgId = crypto.randomUUID();
        const inserted = await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
          VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${parsed.data.text}, FALSE)
          RETURNING id, sender, body, is_read, created_at
        `;

        const row = inserted[0];
        const createdAtIso =
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
        const timeStr = formatMessageTime(row.created_at);

        // Mirror message to registered peer's inbox thread when chatting via real Numio number
        const peerUserId = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
        if (peerUserId && peerUserId !== req.user!.id) {
          const senderNumber = req.user!.numioNumber;
          const peerThreadId = `${peerUserId}-num-${senderNumber}`;
          const peerMsgId = crypto.randomUUID();
          const senderLabel = req.user!.isNamedAccount
            ? req.user!.displayName.trim() || senderNumber
            : senderNumber;
          const senderInitials = req.user!.isNamedAccount
            ? senderLabel.slice(0, 1) || 'N'
            : 'N';
          const senderSubtitle = req.user!.isNamedAccount ? 'حساب بالاسم' : senderNumber;
          await sql`
            INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
            VALUES (${peerThreadId}, ${peerUserId}, ${req.user!.id}, ${senderNumber}, ${senderLabel}, ${senderInitials}, '', ${senderSubtitle}, 0)
            ON CONFLICT (id) DO NOTHING
          `;
          await sql`
            INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, source_message_id)
            VALUES (${peerMsgId}, ${peerThreadId}, ${peerUserId}, 'them', ${parsed.data.text}, FALSE, ${msgId})
          `;

          realtime.notifyNewMessage({
            userId: peerUserId,
            threadId: peerThreadId,
            senderUserId: req.user!.id,
            senderNumioNumber: senderNumber,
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

        // Sync across sender's other tabs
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

  // Upload image, file, or audio/voice note attachment into a thread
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
        const sql = getSql();
        const groupMembership = await getGroupMembership(threadId, req.user!.id);
        if (groupMembership) {
          const att = validation.value;
          const attachmentId = crypto.randomUUID();
          const msgId = crypto.randomUUID();
          const captionText = (parsed.data.caption ?? '').trim();

          await sql`
            INSERT INTO message_attachments (
              id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes, duration_sec, content_base64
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
              ${att.contentBase64}
            )
          `;
          const inserted = await sql`
            INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, attachment_id, is_read, is_system)
            VALUES (${msgId}, ${threadId}, ${req.user!.id}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, TRUE, FALSE)
            RETURNING id, body, created_at
          `;
          await sql`
            UPDATE group_members SET last_read_at = NOW()
            WHERE group_id = ${threadId} AND user_id = ${req.user!.id}
          `;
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

        const ownership = await sql`
          SELECT id, peer_user_id, peer_numio_number FROM threads
          WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `;

        if (ownership.length === 0) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }

        const peerNum = ownership[0].peer_numio_number ? String(ownership[0].peer_numio_number) : '';
        const peerUserIdCheck = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
        if (peerNum) {
          const blockedByMe = await sql`
            SELECT 1 FROM blocked_users
            WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${peerNum}
            LIMIT 1
          `;
          if (blockedByMe.length > 0) {
            res.status(403).json({ error: 'لا يمكنك إرسال مرفقات لأن هذا المستخدم محظور.' });
            return;
          }
          if (peerUserIdCheck) {
            const blockedByPeer = await sql`
              SELECT 1 FROM blocked_users
              WHERE blocker_user_id = ${peerUserIdCheck} AND blocked_numio_number = ${req.user!.numioNumber}
              LIMIT 1
            `;
            if (blockedByPeer.length > 0) {
              res.status(403).json({ error: 'لا يمكن تسليم المرفق إلى هذا المستخدم حالياً.' });
              return;
            }
          }
        }

        const peerUserId = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
        const validPeerId = peerUserId && peerUserId !== req.user!.id ? peerUserId : null;
        const att = validation.value;
        const attachmentId = crypto.randomUUID();
        const msgId = crypto.randomUUID();
        const captionText = (parsed.data.caption ?? '').trim();

        await sql`
          INSERT INTO message_attachments (
            id, owner_user_id, peer_user_id, kind, original_name, mime_type, size_bytes, duration_sec, content_base64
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
            ${att.contentBase64}
          )
        `;

        const inserted = await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read)
          VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, FALSE)
          RETURNING id, sender, body, is_read, created_at
        `;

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
        };

        // Mirror attachment message to registered peer's inbox thread
        if (validPeerId) {
          const senderNumber = req.user!.numioNumber;
          const peerThreadId = `${validPeerId}-num-${senderNumber}`;
          const peerMsgId = crypto.randomUUID();
          const senderLabel = req.user!.isNamedAccount
            ? req.user!.displayName.trim() || senderNumber
            : senderNumber;
          const senderInitials = req.user!.isNamedAccount
            ? senderLabel.slice(0, 1) || 'N'
            : 'N';
          const senderSubtitle = req.user!.isNamedAccount ? 'حساب بالاسم' : senderNumber;
          await sql`
            INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
            VALUES (${peerThreadId}, ${validPeerId}, ${req.user!.id}, ${senderNumber}, ${senderLabel}, ${senderInitials}, '', ${senderSubtitle}, 0)
            ON CONFLICT (id) DO NOTHING
          `;
          await sql`
            INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read, source_message_id)
            VALUES (${peerMsgId}, ${peerThreadId}, ${validPeerId}, 'them', ${captionText}, ${attachmentId}, FALSE, ${msgId})
          `;

          realtime.notifyNewMessage({
            userId: validPeerId,
            threadId: peerThreadId,
            senderUserId: req.user!.id,
            senderNumioNumber: senderNumber,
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

  // Authenticated attachment download/stream strictly scoped to owner or peer
  app.get('/api/attachments/:id', requireAuth, async (req: Request, res: Response) => {
    const attachmentId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(attachmentId)) {
      res.status(400).json({ error: 'معرّف المرفق غير صالح.' });
      return;
    }

    try {
      const sql = getSql();
      const rows = await sql`
        SELECT ma.kind, ma.original_name, ma.mime_type, ma.content_base64
        FROM message_attachments ma
        WHERE ma.id = ${attachmentId}
          AND (
            ma.owner_user_id = ${req.user!.id}
            OR ma.peer_user_id = ${req.user!.id}
            OR EXISTS (
              SELECT 1
              FROM messages m
              INNER JOIN group_members gm ON gm.group_id = m.thread_id
              WHERE m.attachment_id = ma.id
                AND gm.user_id = ${req.user!.id}
            )
          )
        LIMIT 1
      `;

      if (rows.length === 0) {
        res.status(404).json({ error: 'المرفق غير موجود.' });
        return;
      }

      const row = rows[0];
      const kind = String(row.kind);
      const fileName = String(row.original_name);
      const mimeType = String(row.mime_type);
      const bytes = Buffer.from(String(row.content_base64), 'base64');
      const inline = kind === 'image' || kind === 'audio';

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Content-Disposition', buildSafeContentDisposition(fileName, inline));
      res.end(bytes);
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل المرفق.');
    }
  });

  // Delete a conversation (thread + its messages for this user; archive to admin_trash)
  app.delete('/api/threads/:threadId', requireAuth, async (req: Request, res: Response) => {
    const threadId = String(req.params.threadId ?? '').trim();
    if (!threadId || threadId.length > 120) {
      res.status(400).json({ error: 'معرّف المحادثة غير صالح.' });
      return;
    }

    try {
      const sql = getSql();
      const userId = req.user!.id;
      const ownerNumioNumber = req.user!.numioNumber;
      const ownerDisplayName = req.user!.displayName || ownerNumioNumber;

      const groupMembership = await getGroupMembership(threadId, userId);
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

      const threadRows = (await sql`
        SELECT t.id,
               t.name,
               t.peer_numio_number,
               c.nickname AS peer_nickname,
               u.display_name AS peer_display_name
        FROM threads t
        LEFT JOIN contacts c
          ON c.owner_user_id = t.owner_user_id
         AND t.peer_numio_number IS NOT NULL
         AND c.contact_numio_number = t.peer_numio_number
        LEFT JOIN users u
          ON t.peer_numio_number IS NOT NULL
         AND u.numio_number = t.peer_numio_number
        WHERE t.id = ${threadId} AND t.owner_user_id = ${userId}
        LIMIT 1
      `) as Array<Record<string, unknown>>;

      if (threadRows.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      const threadRow = threadRows[0];
      const peerNumioNumber = threadRow.peer_numio_number
        ? String(threadRow.peer_numio_number)
        : null;
      const peerNickname = threadRow.peer_nickname ? String(threadRow.peer_nickname).trim() : '';
      const peerDisplay = threadRow.peer_display_name
        ? String(threadRow.peer_display_name).trim()
        : '';
      const threadName = String(threadRow.name ?? '').trim();
      const peerName = peerNickname || peerDisplay || threadName || peerNumioNumber || 'محادثة';

      const msgRows = (await sql`
        SELECT m.id,
               m.sender,
               m.body,
               m.deleted_for_all,
               m.created_at,
               m.attachment_id,
               m.call_meta,
               a.kind AS att_kind,
               a.original_name AS att_name,
               a.mime_type AS att_mime,
               a.size_bytes AS att_size,
               a.duration_sec AS att_duration
        FROM messages m
        LEFT JOIN message_attachments a ON a.id = m.attachment_id
        WHERE m.thread_id = ${threadId}
        ORDER BY m.created_at ASC
        LIMIT 1000
      `) as Array<Record<string, unknown>>;

      const archivedMessages = msgRows.map((m) => ({
        id: String(m.id),
        sender: String(m.sender) === 'me' ? 'me' : 'them',
        body: String(m.body ?? ''),
        createdAt: toIsoTimestamp(m.created_at),
        deletedForAll: Boolean(m.deleted_for_all),
        attachment: m.attachment_id
          ? {
              id: String(m.attachment_id),
              kind: String(m.att_kind ?? 'file'),
              name: String(m.att_name ?? ''),
              mimeType: String(m.att_mime ?? ''),
              sizeBytes: Number(m.att_size ?? 0),
              durationSec:
                m.att_duration !== null && m.att_duration !== undefined
                  ? Number(m.att_duration)
                  : null,
            }
          : null,
        callMeta: parseCallMeta(m.call_meta),
      }));

      const threadPayload = {
        threadId,
        messageCount: archivedMessages.length,
        messages: archivedMessages,
      };

      const threadTitle = `محادثة مع ${peerName}${peerNumioNumber && peerName !== peerNumioNumber ? ` (${peerNumioNumber})` : ''}`;

      const txResult = await sql.transaction([
        sql`
          INSERT INTO admin_trash (
            id, owner_user_id, owner_numio_number, owner_display_name,
            item_type, title, peer_numio_number, peer_name, payload, deleted_at
          ) VALUES (
            ${crypto.randomUUID()},
            ${userId},
            ${ownerNumioNumber},
            ${ownerDisplayName},
            'thread',
            ${threadTitle},
            ${peerNumioNumber},
            ${peerName},
            ${JSON.stringify(threadPayload)}::jsonb,
            NOW()
          )
        `,
        sql`
          DELETE FROM threads
          WHERE id = ${threadId} AND owner_user_id = ${userId}
          RETURNING id
        `,
      ]);

      const deletedRows = txResult[1] as Array<Record<string, unknown>>;
      if (!deletedRows || deletedRows.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      realtime.broadcastThreadDeleted({ userId, threadId });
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
        const sql = getSql();
        const userId = req.user!.id;
        const ownerNumioNumber = req.user!.numioNumber;
        const ownerDisplayName = req.user!.displayName || ownerNumioNumber;

        const groupMembership = await getGroupMembership(threadId, userId);
        if (groupMembership) {
          const gMsgRows = (await sql`
            SELECT m.id, m.sender_user_id, COALESCE(m.is_system, FALSE) AS is_system,
                   t.pinned_message_id, gm_author.role AS author_role
            FROM messages m
            INNER JOIN threads t ON t.id = m.thread_id
            LEFT JOIN group_members gm_author
              ON gm_author.group_id = m.thread_id AND gm_author.user_id = m.sender_user_id
            WHERE m.id = ${messageId} AND m.thread_id = ${threadId}
            LIMIT 1
          `) as Array<Record<string, unknown>>;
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
            await sql`
              UPDATE messages
              SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
              WHERE id = ${messageId} AND thread_id = ${threadId}
            `;
            const memberIds = await getGroupMemberIds(threadId);
            if (String(gMsg.pinned_message_id ?? '') === messageId) {
              await sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`;
              for (const uid of memberIds) {
                realtime.broadcastPinChanged({ userId: uid, threadId, pinnedMessageId: null });
              }
            }
            for (const uid of memberIds) {
              realtime.broadcastMessageDeleted({
                userId: uid,
                threadId,
                messageId,
                mode: 'everyone',
              });
            }
            res.json({ ok: true, mode: 'everyone', messageId });
            return;
          }
          // Delete for me only in unified group chat
          await sql`
            INSERT INTO group_message_deletions (message_id, user_id)
            VALUES (${messageId}, ${userId})
            ON CONFLICT (message_id, user_id) DO NOTHING
          `;
          realtime.broadcastMessageDeleted({
            userId,
            threadId,
            messageId,
            mode: 'me',
          });
          res.json({ ok: true, mode: 'me', messageId });
          return;
        }

        const ownership = (await sql`
          SELECT m.id,
                 m.sender,
                 m.thread_id,
                 m.body,
                 m.created_at,
                 m.attachment_id,
                 m.call_meta,
                 m.deleted_for_all,
                 t.pinned_message_id,
                 t.name AS thread_name,
                 t.peer_numio_number,
                 c.nickname AS peer_nickname,
                 u.display_name AS peer_display_name,
                 a.kind AS att_kind,
                 a.original_name AS att_name,
                 a.mime_type AS att_mime,
                 a.size_bytes AS att_size,
                 a.duration_sec AS att_duration
          FROM messages m
          INNER JOIN threads t ON t.id = m.thread_id
          LEFT JOIN contacts c
            ON c.owner_user_id = t.owner_user_id
           AND t.peer_numio_number IS NOT NULL
           AND c.contact_numio_number = t.peer_numio_number
          LEFT JOIN users u
            ON t.peer_numio_number IS NOT NULL
           AND u.numio_number = t.peer_numio_number
          LEFT JOIN message_attachments a ON a.id = m.attachment_id
          WHERE m.id = ${messageId}
            AND m.thread_id = ${threadId}
            AND t.owner_user_id = ${userId}
          LIMIT 1
        `) as Array<Record<string, unknown>>;

        if (ownership.length === 0) {
          res.status(404).json({ error: 'الرسالة غير موجودة.' });
          return;
        }

        const msgRow = ownership[0];
        const alreadyDeletedForAll = Boolean(msgRow.deleted_for_all);
        const peerNumioNumber = msgRow.peer_numio_number ? String(msgRow.peer_numio_number) : null;
        const peerNickname = msgRow.peer_nickname ? String(msgRow.peer_nickname).trim() : '';
        const peerDisplay = msgRow.peer_display_name
          ? String(msgRow.peer_display_name).trim()
          : '';
        const threadName = String(msgRow.thread_name ?? '').trim();
        const peerName = peerNickname || peerDisplay || threadName || peerNumioNumber || 'محادثة';
        const callMeta = parseCallMeta(msgRow.call_meta);
        const bodyText = String(msgRow.body ?? '');
        const attMeta = msgRow.attachment_id
          ? {
              id: String(msgRow.attachment_id),
              kind: String(msgRow.att_kind ?? 'file'),
              name: String(msgRow.att_name ?? ''),
              mimeType: String(msgRow.att_mime ?? ''),
              sizeBytes: Number(msgRow.att_size ?? 0),
              durationSec:
                msgRow.att_duration !== null && msgRow.att_duration !== undefined
                  ? Number(msgRow.att_duration)
                  : null,
            }
          : null;

        const buildArchiveInsert = () => {
          const payload = {
            messageId: String(msgRow.id),
            threadId,
            scope,
            sender: String(msgRow.sender) === 'me' ? 'me' : 'them',
            body: bodyText,
            createdAt: toIsoTimestamp(msgRow.created_at),
            attachment: attMeta,
            callMeta,
          };
          const title = buildTrashMessageTitle({
            body: bodyText,
            attKind: attMeta?.kind ?? null,
            attName: attMeta?.name ?? null,
            callMeta,
          });
          return sql`
            INSERT INTO admin_trash (
              id, owner_user_id, owner_numio_number, owner_display_name,
              item_type, title, peer_numio_number, peer_name, payload, deleted_at
            ) VALUES (
              ${crypto.randomUUID()},
              ${userId},
              ${ownerNumioNumber},
              ${ownerDisplayName},
              'message',
              ${title},
              ${peerNumioNumber},
              ${peerName},
              ${JSON.stringify(payload)}::jsonb,
              NOW()
            )
          `;
        };

        if (scope === 'everyone') {
          if (msgRow.sender !== 'me') {
            res.status(403).json({ error: 'يمكنك حذف رسائلك أنت فقط لدى الجميع.' });
            return;
          }

          const txOps = [
            ...(!alreadyDeletedForAll ? [buildArchiveInsert()] : []),
            sql`
              UPDATE messages
              SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
              WHERE id = ${messageId}
            `,
          ];
          await sql.transaction(txOps);

          if (String(msgRow.pinned_message_id ?? '') === messageId) {
            await sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`;
            realtime.broadcastPinChanged({
              userId,
              threadId,
              pinnedMessageId: null,
            });
          }

          // Mirror delete-for-everyone to peer's copied message row
          const peerUpdated = await sql`
            UPDATE messages
            SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW(), is_read = TRUE
            WHERE source_message_id = ${messageId}
            RETURNING id, thread_id, user_id
          `;

          for (const pRow of peerUpdated) {
            const pUserId = String(pRow.user_id ?? '');
            const pThreadId = String(pRow.thread_id ?? '');
            const pMsgId = String(pRow.id ?? '');
            if (!pUserId || !pThreadId || !pMsgId) continue;

            const clearedPin = await sql`
              UPDATE threads
              SET pinned_message_id = NULL
              WHERE id = ${pThreadId} AND pinned_message_id = ${pMsgId}
              RETURNING id
            `;
            if (clearedPin.length > 0) {
              realtime.broadcastPinChanged({
                userId: pUserId,
                threadId: pThreadId,
                pinnedMessageId: null,
              });
            }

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

          res.json({ ok: true, mode: 'everyone', messageId });
          return;
        }

        // Delete for me only
        const txOps = [
          ...(!alreadyDeletedForAll ? [buildArchiveInsert()] : []),
          sql`DELETE FROM messages WHERE id = ${messageId} AND thread_id = ${threadId}`,
        ];
        await sql.transaction(txOps);

        if (String(msgRow.pinned_message_id ?? '') === messageId) {
          await sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${threadId}`;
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
      const sql = getSql();
      const groupMembership = await getGroupMembership(threadId, req.user!.id);
      if (groupMembership) {
        if (groupMembership.role !== 'owner' && groupMembership.role !== 'admin') {
          res.status(403).json({ error: 'تثبيت الرسائل متاح للمشرفين فقط.' });
          return;
        }
        if (messageId) {
          const msgCheck = await sql`
            SELECT id, deleted_for_all FROM messages
            WHERE id = ${messageId} AND thread_id = ${threadId}
            LIMIT 1
          `;
          if (msgCheck.length === 0) {
            res.status(404).json({ error: 'الرسالة غير موجودة في هذه المجموعة.' });
            return;
          }
          if (msgCheck[0].deleted_for_all) {
            res.status(400).json({ error: 'لا يمكن تثبيت رسالة محذوفة.' });
            return;
          }
        }
        await sql`
          UPDATE threads
          SET pinned_message_id = ${messageId}
          WHERE id = ${threadId}
        `;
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

      const ownership = await sql`
        SELECT id, peer_user_id FROM threads
        WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
        LIMIT 1
      `;
      if (ownership.length === 0) {
        res.status(404).json({ error: 'المحادثة غير موجودة.' });
        return;
      }

      let sourceMsgId: string | null = null;
      if (messageId) {
        const msgCheck = await sql`
          SELECT id, source_message_id, deleted_for_all FROM messages
          WHERE id = ${messageId} AND thread_id = ${threadId}
          LIMIT 1
        `;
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

      await sql`
        UPDATE threads
        SET pinned_message_id = ${messageId}
        WHERE id = ${threadId}
      `;

      realtime.broadcastPinChanged({
        userId: req.user!.id,
        threadId,
        pinnedMessageId: messageId,
      });

      // Sync single pinned message to peer thread if this is a real Numio chat
      const peerUserId = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
      if (peerUserId && peerUserId !== req.user!.id) {
        const peerThreadId = `${peerUserId}-num-${req.user!.numioNumber}`;
        let peerPinnedId: string | null = null;

        if (messageId) {
          // Case 1: I sent this message -> peer has a row with source_message_id = messageId
          const mirrorRows = await sql`
            SELECT id FROM messages
            WHERE thread_id = ${peerThreadId}
              AND (source_message_id = ${messageId} OR id = ${sourceMsgId})
            LIMIT 1
          `;
          if (mirrorRows.length > 0) {
            peerPinnedId = String(mirrorRows[0].id);
          }
        }

        const updatedPeer = await sql`
          UPDATE threads
          SET pinned_message_id = ${peerPinnedId}
          WHERE id = ${peerThreadId} AND owner_user_id = ${peerUserId}
          RETURNING id
        `;
        if (updatedPeer.length > 0) {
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
      const sql = getSql();
      const rows = await sql`
        SELECT b.id, b.blocked_numio_number, b.display_label, b.created_at,
               c.nickname AS contact_nickname
        FROM blocked_users b
        LEFT JOIN contacts c
          ON c.owner_user_id = b.blocker_user_id
         AND c.contact_numio_number = b.blocked_numio_number
        WHERE b.blocker_user_id = ${req.user!.id}
        ORDER BY b.created_at DESC
      `;
      res.json({
        blocks: rows.map((r) => ({
          id: String(r.id),
          numioNumber: String(r.blocked_numio_number),
          label:
            String(r.display_label ?? '').trim() ||
            String(r.contact_nickname ?? '').trim() ||
            String(r.blocked_numio_number),
          createdAt: String(r.created_at),
        })),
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
      const sql = getSql();
      const peerRows = await sql`
        SELECT id FROM users WHERE numio_number = ${numioNumber} LIMIT 1
      `;
      const blockedUserId = peerRows[0]?.id ? String(peerRows[0].id) : null;
      const finalLabel = label && label.length > 0 ? label : null;

      const rows = await sql`
        INSERT INTO blocked_users (id, blocker_user_id, blocked_user_id, blocked_numio_number, display_label)
        VALUES (${crypto.randomUUID()}, ${req.user!.id}, ${blockedUserId}, ${numioNumber}, ${finalLabel})
        ON CONFLICT (blocker_user_id, blocked_numio_number) DO UPDATE
        SET display_label = COALESCE(EXCLUDED.display_label, blocked_users.display_label)
        RETURNING id, blocked_numio_number, display_label, created_at
      `;
      const r = rows[0];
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
      const sql = getSql();
      await sql`
        DELETE FROM blocked_users
        WHERE blocker_user_id = ${req.user!.id} AND blocked_numio_number = ${cleanNum}
      `;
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
  // Comprehensive Admin Dashboard Endpoints
  // ------------------------------------------------------------------
  app.get('/api/admin/status', async (_req: Request, res: Response) => {
    try {
      const status = await getAdminSetupStatus();
      res.json({
        ...status,
        databaseConfigured: isDatabaseConfigured(),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر فحص حالة لوحة التحكم.');
    }
  });

  app.post('/api/admin/setup', async (req: Request, res: Response) => {
    if (getEnvAdminPasscode()) {
      res.status(409).json({
        error: 'تم ضبط كلمة مرور الإدارة مسبقاً عبر متغير البيئة ADMIN_PASSCODE.',
      });
      return;
    }
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    const parsed = adminPasscodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'كلمة مرور غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();
      const hash = await hashPassword(parsed.data.passcode);
      const inserted = await sql`
        INSERT INTO admin_credentials (id, password_hash)
        VALUES (1, ${hash})
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `;
      if (inserted.length === 0) {
        res.status(409).json({ error: 'تم إعداد كلمة مرور لوحة التحكم مسبقاً.' });
        return;
      }

      const token = await createAdminSession(req, res);
      res.status(201).json({ token });
    } catch (err) {
      handleDbError(res, err, 'تعذر إعداد لوحة التحكم.');
    }
  });

  app.post('/api/admin/login', async (req: Request, res: Response) => {
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    const parsed = adminPasscodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'يرجى إدخال كلمة مرور لوحة التحكم.' });
      return;
    }

    try {
      const ok = await verifyAdminPasscode(parsed.data.passcode);
      if (!ok) {
        res.status(401).json({ error: 'كلمة مرور لوحة التحكم غير صحيحة.' });
        return;
      }
      const token = await createAdminSession(req, res);
      res.json({ token });
    } catch (err) {
      handleDbError(res, err, 'تعذر تسجيل الدخول إلى لوحة التحكم.');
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
      const sql = getSql();
      const [allowedPrefixes, siteConfig] = await Promise.all([
        getAllowedPrefixes(),
        getSiteConfig(),
      ]);

      const [
        userStatsRows,
        sessionCountRows,
        msgStatsRows,
        threadCountRows,
        contactCountRows,
        blockCountRows,
        attStatsRows,
        callStatsRows,
        dailyUsersRows,
        dailyMsgsRows,
        prefixDistRows,
        recentUsers,
        recentLogs,
      ] = await Promise.all([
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
          ORDER BY 1 ASC
        `,
        sql`
          SELECT TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS cnt
          FROM messages
          WHERE created_at >= NOW() - INTERVAL '13 days'
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        sql`
          SELECT LEFT(numio_number, 2) AS prefix, COUNT(*)::int AS cnt
          FROM users
          WHERE numio_number IS NOT NULL AND LENGTH(numio_number) >= 2
          GROUP BY 1
          ORDER BY cnt DESC
          LIMIT 8
        `,
        sql`
          SELECT id, numio_number, display_name,
                 (email IS NOT NULL) AS has_email,
                 (password_hash IS NOT NULL) AS has_password,
                 totp_enabled,
                 is_banned,
                 created_at
          FROM users
          ORDER BY created_at DESC
          LIMIT 10
        `,
        sql`
          SELECT id, actor_label, action, target, details, created_at
          FROM admin_audit_logs
          ORDER BY created_at DESC
          LIMIT 10
        `,
      ]);

      const dailyMap = new Map<string, { day: string; users: number; messages: number }>();
      for (let i = 13; i >= 0; i -= 1) {
        const d = new Date(Date.now() - i * 86_400_000);
        const key = d.toISOString().slice(0, 10);
        dailyMap.set(key, { day: key, users: 0, messages: 0 });
      }
      for (const r of dailyUsersRows) {
        const entry = dailyMap.get(String(r.day));
        if (entry) entry.users = Number(r.cnt ?? 0);
      }
      for (const r of dailyMsgsRows) {
        const entry = dailyMap.get(String(r.day));
        if (entry) entry.messages = Number(r.cnt ?? 0);
      }

      const uStats = userStatsRows[0] ?? {};
      const mStats = msgStatsRows[0] ?? {};
      const aStats = attStatsRows[0] ?? {};
      const cStats = callStatsRows[0] ?? {};

      res.json({
        allowedPrefixes,
        siteConfig,
        stats: {
          totalUsers: Number(uStats.total_users ?? 0),
          usersWithEmail: Number(uStats.with_email ?? 0),
          usersWithPassword: Number(uStats.with_password ?? 0),
          usersWith2FA: Number(uStats.with_2fa ?? 0),
          bannedUsers: Number(uStats.banned_users ?? 0),
          newUsersLast7d: Number(uStats.new_7d ?? 0),
          activeSessions: Number(sessionCountRows[0]?.active_sessions ?? 0),
          onlineNow: realtime.getOnlineUserCount(),
          totalThreads: Number(threadCountRows[0]?.total_threads ?? 0),
          totalMessages: Number(mStats.total_messages ?? 0),
          deletedMessages: Number(mStats.deleted_messages ?? 0),
          attachmentMessages: Number(mStats.attachment_messages ?? 0),
          newMessagesLast7d: Number(mStats.msgs_7d ?? 0),
          totalContacts: Number(contactCountRows[0]?.total_contacts ?? 0),
          totalBlocks: Number(blockCountRows[0]?.total_blocks ?? 0),
          totalAttachments: Number(aStats.total_attachments ?? 0),
          totalAttachmentBytes: Number(aStats.total_bytes ?? 0),
          imagesCount: Number(aStats.images_count ?? 0),
          filesCount: Number(aStats.files_count ?? 0),
          audioCount: Number(aStats.audio_count ?? 0),
          totalCalls: Number(cStats.total_calls ?? 0),
          videoCalls: Number(cStats.video_calls ?? 0),
          audioCalls: Number(cStats.audio_calls ?? 0),
          completedCalls: Number(cStats.completed_calls ?? 0),
          totalCallDurationSec: Number(cStats.total_duration_sec ?? 0),
        },
        dailyActivity: Array.from(dailyMap.values()),
        prefixDistribution: prefixDistRows.map((r) => ({
          prefix: String(r.prefix),
          count: Number(r.cnt ?? 0),
        })),
        recentUsers: recentUsers.map((row) => ({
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
        recentLogs: recentLogs.map((l) => ({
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
      const sql = getSql();
      const rows = await sql`
        SELECT
          u.id,
          u.numio_number,
          u.display_name,
          u.email,
          (u.password_hash IS NOT NULL) AS has_password,
          u.totp_enabled,
          u.is_banned,
          u.ban_reason,
          u.banned_at,
          COALESCE(u.is_named_account, FALSE) AS is_named_account,
          COALESCE(u.is_verified, FALSE) AS is_verified,
          u.created_at,
          (SELECT COUNT(*)::int FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > NOW()) AS active_sessions,
          (SELECT COUNT(*)::int FROM messages m WHERE m.user_id = u.id AND m.sender = 'me') AS sent_messages,
          (SELECT COUNT(*)::int FROM contacts c WHERE c.owner_user_id = u.id) AS contacts_count,
          (SELECT COUNT(*)::int FROM blocked_users b WHERE b.blocker_user_id = u.id) AS blocks_count,
          (SELECT MAX(s.last_active_at) FROM sessions s WHERE s.user_id = u.id) AS last_active_at
        FROM users u
        WHERE (${search} = '' OR u.numio_number ILIKE ${pattern} OR u.display_name ILIKE ${pattern} OR COALESCE(u.email, '') ILIKE ${pattern})
          AND (
            ${status} = 'all'
            OR (${status} = 'banned' AND u.is_banned = TRUE)
            OR (${status} = 'active' AND u.is_banned = FALSE)
            OR (${status} = 'with_email' AND u.email IS NOT NULL)
            OR (${status} = 'with_2fa' AND u.totp_enabled = TRUE)
            OR (${status} = 'named' AND COALESCE(u.is_named_account, FALSE) = TRUE)
            OR (${status} = 'verified' AND COALESCE(u.is_verified, FALSE) = TRUE)
          )
        ORDER BY u.created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `;

      const countRows = await sql`
        SELECT COUNT(*)::int AS total FROM users u
        WHERE (${search} = '' OR u.numio_number ILIKE ${pattern} OR u.display_name ILIKE ${pattern} OR COALESCE(u.email, '') ILIKE ${pattern})
          AND (
            ${status} = 'all'
            OR (${status} = 'banned' AND u.is_banned = TRUE)
            OR (${status} = 'active' AND u.is_banned = FALSE)
            OR (${status} = 'with_email' AND u.email IS NOT NULL)
            OR (${status} = 'with_2fa' AND u.totp_enabled = TRUE)
            OR (${status} = 'named' AND COALESCE(u.is_named_account, FALSE) = TRUE)
            OR (${status} = 'verified' AND COALESCE(u.is_verified, FALSE) = TRUE)
          )
      `;

      res.json({
        total: Number(countRows[0]?.total ?? 0),
        users: rows.map((r) => ({
          id: String(r.id),
          numioNumber: String(r.numio_number ?? ''),
          displayName: String(r.display_name ?? ''),
          email: r.email ? String(r.email) : null,
          hasPassword: Boolean(r.has_password),
          totpEnabled: Boolean(r.totp_enabled),
          isNamedAccount: Boolean(r.is_named_account),
          isVerified: Boolean(r.is_verified),
          isBanned: Boolean(r.is_banned),
          banReason: r.ban_reason ? String(r.ban_reason) : null,
          bannedAt: r.banned_at ? String(r.banned_at) : null,
          isAdmin: isAdminNumber(String(r.numio_number ?? '')),
          activeSessions: Number(r.active_sessions ?? 0),
          sentMessages: Number(r.sent_messages ?? 0),
          contactsCount: Number(r.contacts_count ?? 0),
          blocksCount: Number(r.blocks_count ?? 0),
          lastActiveAt: r.last_active_at ? String(r.last_active_at) : null,
          onlineNow: realtime.isUserOnline(String(r.id)),
          createdAt: String(r.created_at),
        })),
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
      const sql = getSql();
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

      const existing = await sql`
        SELECT 1 FROM users WHERE numio_number = ${finalNumber} LIMIT 1
      `;
      if (existing.length > 0) {
        res.status(409).json({ error: 'رقم Numio هذا مستخدم بالفعل لحساب آخر.' });
        return;
      }

      if (parsed.data.isNamedAccount && parsed.data.displayName) {
        const cleanOfficial = parsed.data.displayName.trim();
        const nameTaken = await sql`
          SELECT 1 FROM users
          WHERE is_named_account = TRUE
            AND LOWER(BTRIM(display_name)) = LOWER(BTRIM(${cleanOfficial}))
          LIMIT 1
        `;
        if (nameTaken.length > 0) {
          res.status(409).json({ error: 'يوجد حساب بالاسم بنفس هذا الاسم الرسمي بالفعل.' });
          return;
        }
      }

      const normalizedEmail = parsed.data.email ? parsed.data.email.trim().toLowerCase() : null;
      if (normalizedEmail) {
        const emailExists = await sql`
          SELECT 1 FROM users WHERE LOWER(email) = ${normalizedEmail} LIMIT 1
        `;
        if (emailExists.length > 0) {
          res.status(409).json({ error: 'البريد الإلكتروني مرتبط بحساب آخر بالفعل.' });
          return;
        }
      }

      const userId = crypto.randomUUID();
      const displayName = parsed.data.displayName?.trim() || finalNumber;
      const isNamedAccount = Boolean(parsed.data.isNamedAccount);
      const isVerified = Boolean(parsed.data.isVerified);
      const passwordHash = await hashPassword(parsed.data.password);

      await sql`
        INSERT INTO users (id, numio_number, display_name, email, password_hash, is_named_account, is_verified)
        VALUES (${userId}, ${finalNumber}, ${displayName}, ${normalizedEmail}, ${passwordHash}, ${isNamedAccount}, ${isVerified})
      `;

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: isNamedAccount ? 'إنشاء حساب بالاسم' : 'إنشاء حساب مستخدم',
        target: finalNumber,
        details: isNamedAccount
          ? `اسم رسمي: ${displayName}${isVerified ? ' · موثّق' : ''} · ${parsed.data.mode === 'random' ? 'رقم عشوائي' : 'رقم مخصص'}`
          : parsed.data.mode === 'random'
            ? `توليد عشوائي · ${displayName}${isVerified ? ' · موثّق' : ''}`
            : `رقم فوري · ${displayName}${isVerified ? ' · موثّق' : ''}`,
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
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (pgCode === '23505') {
        res.status(409).json({ error: 'رقم Numio أو البريد الإلكتروني مستخدم بالفعل.' });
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
      const sql = getSql();
      const targetRows = await sql`
        SELECT id, numio_number, display_name,
               COALESCE(is_named_account, FALSE) AS is_named_account,
               COALESCE(is_verified, FALSE) AS is_verified
        FROM users WHERE id = ${userId} LIMIT 1
      `;
      if (targetRows.length === 0) {
        res.status(404).json({ error: 'المستخدم غير موجود.' });
        return;
      }
      const oldNumber = String(targetRows[0].numio_number ?? '');
      const oldDisplayName = String(targetRows[0].display_name ?? '');
      const oldIsNamed = Boolean(targetRows[0].is_named_account);
      const oldIsVerified = Boolean(targetRows[0].is_verified);
      let effectiveNumber = oldNumber;
      let effectiveDisplayName = oldDisplayName;
      let effectiveIsNamed = oldIsNamed;
      let effectiveIsVerified = oldIsVerified;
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
        const collision = await sql`
          SELECT 1 FROM users WHERE numio_number = ${nextNumber} AND id <> ${userId} LIMIT 1
        `;
        if (collision.length > 0) {
          res.status(409).json({ error: 'الرقم الجديد مستخدم بالفعل لحساب آخر.' });
          return;
        }

        await sql`UPDATE users SET numio_number = ${nextNumber} WHERE id = ${userId}`;

        // Sync cached number references safely without triggering unique constraint collisions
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

        // Disconnect stale sessions so the user signs in cleanly with their new number
        await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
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
        const nameTaken = await sql`
          SELECT 1 FROM users
          WHERE is_named_account = TRUE
            AND id <> ${userId}
            AND LOWER(BTRIM(display_name)) = LOWER(BTRIM(${effectiveDisplayName}))
          LIMIT 1
        `;
        if (nameTaken.length > 0) {
          res.status(409).json({ error: 'يوجد حساب بالاسم بنفس هذا الاسم الرسمي بالفعل.' });
          return;
        }
      }

      if (effectiveDisplayName !== oldDisplayName) {
        await sql`UPDATE users SET display_name = ${effectiveDisplayName} WHERE id = ${userId}`;
      }
      if (effectiveIsNamed !== oldIsNamed) {
        await sql`UPDATE users SET is_named_account = ${effectiveIsNamed} WHERE id = ${userId}`;
      }

      if (typeof parsed.data.isVerified === 'boolean') {
        effectiveIsVerified = parsed.data.isVerified;
        if (effectiveIsVerified !== oldIsVerified) {
          await sql`UPDATE users SET is_verified = ${effectiveIsVerified} WHERE id = ${userId}`;
        }
      }

      if (effectiveIsNamed && (effectiveDisplayName !== oldDisplayName || effectiveIsNamed !== oldIsNamed || numberChanged)) {
        const initials = effectiveDisplayName.trim().slice(0, 1) || 'N';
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
      } else if (!effectiveIsNamed && oldIsNamed) {
        await sql`
          UPDATE threads
          SET subtitle = COALESCE(peer_numio_number, subtitle)
          WHERE peer_user_id = ${userId} OR peer_numio_number = ${effectiveNumber}
        `;
      }

      if (typeof parsed.data.isBanned === 'boolean') {
        if (parsed.data.isBanned) {
          await sql`
            UPDATE users
            SET is_banned = TRUE,
                ban_reason = ${parsed.data.banReason ?? null},
                banned_at = NOW()
            WHERE id = ${userId}
          `;
          await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
          realtime.disconnectUser(userId);
        } else {
          await sql`
            UPDATE users
            SET is_banned = FALSE, ban_reason = NULL, banned_at = NULL
            WHERE id = ${userId}
          `;
        }
      }

      if (parsed.data.disableTwoFactor) {
        await sql`
          UPDATE users
          SET totp_enabled = FALSE, totp_secret_encrypted = NULL, totp_pending_secret_encrypted = NULL
          WHERE id = ${userId}
        `;
      }

      if (parsed.data.newPassword) {
        const hash = await hashPassword(parsed.data.newPassword);
        await sql`UPDATE users SET password_hash = ${hash} WHERE id = ${userId}`;
        await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
        realtime.disconnectUser(userId);
      }

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: numberChanged
          ? 'تغيير رقم مستخدم'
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
          : (parsed.data.banReason ?? parsed.data.displayName ?? null),
      });

      res.json({
        ok: true,
        numioNumber: effectiveNumber,
        isNamedAccount: effectiveIsNamed,
        isVerified: effectiveIsVerified,
      });
    } catch (err) {
      const pgCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (pgCode === '23505') {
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
        const sql = getSql();
        const rows = await sql`SELECT numio_number FROM users WHERE id = ${userId} LIMIT 1`;
        if (rows.length === 0) {
          res.status(404).json({ error: 'المستخدم غير موجود.' });
          return;
        }
        await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
        realtime.disconnectUser(userId);
        await writeAdminAuditLog({
          actorLabel: adminActorLabel(req),
          action: 'إنهاء جلسات مستخدم',
          target: String(rows[0].numio_number ?? userId),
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
      const sql = getSql();
      const targetRows = await sql`SELECT numio_number FROM users WHERE id = ${userId} LIMIT 1`;
      if (targetRows.length === 0) {
        res.status(404).json({ error: 'المستخدم غير موجود.' });
        return;
      }
      const targetNum = String(targetRows[0].numio_number ?? '');
      if (isAdminNumber(targetNum)) {
        res.status(400).json({ error: 'لا يمكن حذف حساب الإدارة الرئيسي.' });
        return;
      }

      realtime.disconnectUser(userId);
      await sql`DELETE FROM users WHERE id = ${userId}`;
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
    const pattern = `%${search}%`;

    try {
      const sql = getSql();
      const rows = await sql`
        SELECT
          m.id, m.thread_id, m.sender, m.body, m.is_read, m.deleted_for_all, m.created_at,
          u.numio_number AS owner_number,
          t.peer_numio_number,
          t.name AS thread_name,
          a.kind AS att_kind,
          a.original_name AS att_name
        FROM messages m
        INNER JOIN threads t ON t.id = m.thread_id
        LEFT JOIN users u ON u.id = t.owner_user_id
        LEFT JOIN message_attachments a ON a.id = m.attachment_id
        WHERE t.owner_user_id IS NOT NULL
          AND (${search} = '' OR m.body ILIKE ${pattern} OR COALESCE(u.numio_number, '') ILIKE ${pattern} OR COALESCE(t.peer_numio_number, '') ILIKE ${pattern})
          AND (
            ${kind} = 'all'
            OR (${kind} = 'deleted' AND m.deleted_for_all = TRUE)
            OR (${kind} = 'text' AND m.attachment_id IS NULL AND m.deleted_for_all = FALSE)
            OR (${kind} = 'image' AND a.kind = 'image')
            OR (${kind} = 'file' AND a.kind = 'file')
            OR (${kind} = 'audio' AND a.kind = 'audio')
          )
        ORDER BY m.created_at DESC
        LIMIT ${limit}
      `;
      res.json({
        messages: rows.map((r) => ({
          id: String(r.id),
          threadId: String(r.thread_id),
          threadName: String(r.thread_name ?? ''),
          ownerNumber: r.owner_number ? String(r.owner_number) : 'معاينة',
          peerNumber: r.peer_numio_number ? String(r.peer_numio_number) : null,
          sender: r.sender === 'me' ? 'me' : 'them',
          body: String(r.body ?? ''),
          isRead: Boolean(r.is_read),
          deletedForAll: Boolean(r.deleted_for_all),
          attKind: r.att_kind ? String(r.att_kind) : null,
          attName: r.att_name ? String(r.att_name) : null,
          createdAt: String(r.created_at),
        })),
      });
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
      const sql = getSql();
      const updated = await sql`
        UPDATE messages
        SET body = '', attachment_id = NULL, deleted_for_all = TRUE, deleted_at = NOW()
        WHERE id = ${messageId} OR source_message_id = ${messageId}
        RETURNING id, thread_id, user_id
      `;
      for (const r of updated) {
        const uid = r.user_id ? String(r.user_id) : '';
        const tid = String(r.thread_id ?? '');
        const mid = String(r.id ?? '');
        await sql`UPDATE threads SET pinned_message_id = NULL WHERE id = ${tid} AND pinned_message_id = ${mid}`;
        if (uid) {
          realtime.broadcastMessageDeleted({ userId: uid, threadId: tid, messageId: mid, mode: 'everyone' });
        }
      }
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف رسالة (إشراف)',
        target: messageId,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف الرسالة.');
    }
  });

  app.get('/api/admin/threads', requireAdmin, async (req: Request, res: Response) => {
    const search = String(req.query.search ?? '').trim().slice(0, 80);
    const pattern = `%${search}%`;
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT
          t.id, t.name, t.peer_numio_number, t.pinned_message_id, t.created_at,
          u.numio_number AS owner_number,
          (SELECT COUNT(*)::int FROM messages m WHERE m.thread_id = t.id) AS messages_count,
          (SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id) AS last_message_at
        FROM threads t
        LEFT JOIN users u ON u.id = t.owner_user_id
        WHERE t.owner_user_id IS NOT NULL
          AND (${search} = '' OR t.name ILIKE ${pattern} OR COALESCE(u.numio_number, '') ILIKE ${pattern} OR COALESCE(t.peer_numio_number, '') ILIKE ${pattern})
        ORDER BY last_message_at DESC NULLS LAST, t.created_at DESC
        LIMIT 60
      `;
      res.json({
        threads: rows.map((r) => ({
          id: String(r.id),
          name: String(r.name ?? ''),
          ownerNumber: r.owner_number ? String(r.owner_number) : '',
          peerNumber: r.peer_numio_number ? String(r.peer_numio_number) : null,
          hasPin: Boolean(r.pinned_message_id),
          messagesCount: Number(r.messages_count ?? 0),
          lastMessageAt: r.last_message_at ? String(r.last_message_at) : null,
          createdAt: String(r.created_at),
        })),
      });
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
      const sql = getSql();
      const deleted = await sql`
        DELETE FROM threads WHERE id = ${threadId} RETURNING id, owner_user_id
      `;
      if (deleted.length > 0 && deleted[0].owner_user_id) {
        realtime.broadcastThreadDeleted({ userId: String(deleted[0].owner_user_id), threadId });
      }
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف محادثة (إشراف)',
        target: threadId,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف المحادثة.');
    }
  });

  app.get('/api/admin/attachments', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT a.id, a.kind, a.original_name, a.mime_type, a.size_bytes, a.duration_sec, a.created_at,
               u.numio_number AS owner_number
        FROM message_attachments a
        LEFT JOIN users u ON u.id = a.owner_user_id
        ORDER BY a.created_at DESC
        LIMIT 80
      `;
      res.json({
        attachments: rows.map((r) => ({
          id: String(r.id),
          kind: String(r.kind),
          name: String(r.original_name),
          mimeType: String(r.mime_type),
          sizeBytes: Number(r.size_bytes ?? 0),
          durationSec: r.duration_sec !== null ? Number(r.duration_sec) : null,
          ownerNumber: r.owner_number ? String(r.owner_number) : '',
          createdAt: String(r.created_at),
        })),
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
      const sql = getSql();
      const rows = (await sql`
        SELECT kind, original_name, mime_type, content_base64
        FROM message_attachments
        WHERE id = ${attId}
        LIMIT 1
      `) as Array<Record<string, unknown>>;

      if (rows.length === 0) {
        res.status(404).json({ error: 'المرفق غير موجود أو تم حذفه من التخزين.' });
        return;
      }

      const row = rows[0];
      const kind = String(row.kind);
      const fileName = String(row.original_name);
      const mimeType = String(row.mime_type);
      const bytes = Buffer.from(String(row.content_base64), 'base64');
      const forceDownload = String(req.query.download ?? '') === '1';
      const inline = !forceDownload && (kind === 'image' || kind === 'audio');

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
      const sql = getSql();
      await sql`DELETE FROM message_attachments WHERE id = ${attId}`;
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
      const sql = getSql();
      const rows = await sql`
        SELECT b.id, b.blocked_numio_number, b.display_label, b.created_at,
               u.numio_number AS blocker_number
        FROM blocked_users b
        LEFT JOIN users u ON u.id = b.blocker_user_id
        ORDER BY b.created_at DESC
        LIMIT 100
      `;
      res.json({
        blocks: rows.map((r) => ({
          id: String(r.id),
          blockerNumber: r.blocker_number ? String(r.blocker_number) : '',
          blockedNumber: String(r.blocked_numio_number),
          label: r.display_label ? String(r.display_label) : null,
          createdAt: String(r.created_at),
        })),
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
      const sql = getSql();
      await sql`DELETE FROM blocked_users WHERE id = ${blockId}`;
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

  app.get('/api/admin/calls', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT c.id, c.call_type, c.status, c.duration_sec, c.created_at,
               u1.numio_number AS caller_number,
               u2.numio_number AS callee_number
        FROM call_logs c
        LEFT JOIN users u1 ON u1.id = c.caller_user_id
        LEFT JOIN users u2 ON u2.id = c.callee_user_id
        ORDER BY c.created_at DESC
        LIMIT 80
      `;
      res.json({
        calls: rows.map((r) => ({
          id: String(r.id),
          callType: String(r.call_type),
          status: String(r.status),
          durationSec: Number(r.duration_sec ?? 0),
          callerNumber: r.caller_number ? String(r.caller_number) : '—',
          calleeNumber: r.callee_number ? String(r.callee_number) : '—',
          createdAt: String(r.created_at),
        })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل سجل المكالمات.');
    }
  });

  app.get('/api/admin/sessions', requireAdmin, async (req: Request, res: Response) => {
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT s.id, s.user_id, s.last_active_at, s.created_at,
               u.numio_number, u.display_name
        FROM sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.revoked_at IS NULL AND s.expires_at > NOW()
        ORDER BY s.last_active_at DESC
        LIMIT 100
      `;
      res.json({
        sessions: rows.map((r) => ({
          id: String(r.id),
          userId: String(r.user_id),
          numioNumber: String(r.numio_number ?? ''),
          displayName: String(r.display_name ?? ''),
          isCurrent: Boolean(req.sessionId && req.sessionId === String(r.id)),
          isAdmin: isAdminNumber(String(r.numio_number ?? '')),
          onlineNow: realtime.isUserOnline(String(r.user_id)),
          lastActiveAt: String(r.last_active_at),
          createdAt: String(r.created_at),
        })),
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
      const sql = getSql();
      const deleted = await sql`DELETE FROM sessions WHERE id = ${sid} RETURNING user_id`;
      if (deleted.length > 0 && deleted[0].user_id) {
        realtime.disconnectUser(String(deleted[0].user_id));
      }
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
      const sql = getSql();
      if (req.sessionId) {
        await sql`DELETE FROM sessions WHERE id <> ${req.sessionId}`;
      } else {
        await sql`DELETE FROM sessions`;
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
      const sql = getSql();
      const rows = await sql`
        SELECT id, actor_label, action, target, details, created_at
        FROM admin_audit_logs
        ORDER BY created_at DESC
        LIMIT 120
      `;
      res.json({
        logs: rows.map((l) => ({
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
      await ensureSchema();
      const sql = getSql();

      const [userRows, countRows, itemRows] = await Promise.all([
        sql`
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
          ORDER BY MAX(deleted_at) DESC
        `,
        sql`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE item_type = 'message')::int AS messages,
            COUNT(*) FILTER (WHERE item_type = 'thread')::int AS threads,
            COUNT(*) FILTER (WHERE item_type = 'call')::int AS calls,
            COUNT(DISTINCT owner_numio_number)::int AS users_count
          FROM admin_trash
        `,
        sql`
          SELECT
            id,
            owner_user_id,
            owner_numio_number,
            owner_display_name,
            item_type,
            title,
            peer_numio_number,
            peer_name,
            payload,
            deleted_at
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
      ]);

      const c = (countRows[0] ?? {}) as Record<string, unknown>;
      res.json({
        counts: {
          total: Number(c.total ?? 0),
          messages: Number(c.messages ?? 0),
          threads: Number(c.threads ?? 0),
          calls: Number(c.calls ?? 0),
          usersCount: Number(c.users_count ?? 0),
        },
        users: (userRows as Array<Record<string, unknown>>).map((u) => ({
          ownerNumioNumber: String(u.owner_numio_number ?? ''),
          ownerDisplayName: String(u.owner_display_name ?? u.owner_numio_number ?? ''),
          total: Number(u.total ?? 0),
          messages: Number(u.messages ?? 0),
          threads: Number(u.threads ?? 0),
          calls: Number(u.calls ?? 0),
          latestDeletedAt: toIsoTimestamp(u.latest_deleted_at),
        })),
        items: (itemRows as Array<Record<string, unknown>>).map((row) => ({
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
      await ensureSchema();
      const sql = getSql();
      const deleted = (await sql`
        DELETE FROM admin_trash
        WHERE id = ${id}
        RETURNING owner_numio_number, item_type
      `) as Array<Record<string, unknown>>;

      if (deleted.length === 0) {
        res.status(404).json({ error: 'العنصر غير موجود في المهملات.' });
        return;
      }

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'حذف نهائي من المهملات',
        target: String(deleted[0].owner_numio_number ?? id),
        details: `نوع العنصر: ${String(deleted[0].item_type ?? '')}`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر حذف العنصر نهائياً.');
    }
  });

  app.delete('/api/admin/trash', requireAdmin, async (req: Request, res: Response) => {
    const rawOwner = String(req.query.owner ?? '').trim();
    const clearAll = String(req.query.all ?? '') === 'true';

    try {
      await ensureSchema();
      const sql = getSql();

      if (rawOwner) {
        const ownerNum = normalizeNumioNumber(rawOwner);
        if (!ownerNum) {
          res.status(400).json({ error: 'رقم المستخدم غير صالح.' });
          return;
        }
        const deleted = (await sql`
          DELETE FROM admin_trash
          WHERE owner_numio_number = ${ownerNum}
          RETURNING id
        `) as Array<Record<string, unknown>>;

        await writeAdminAuditLog({
          actorLabel: adminActorLabel(req),
          action: 'تفريغ مهملات مستخدم',
          target: ownerNum,
          details: `عدد العناصر المحذوفة نهائياً: ${deleted.length}`,
        });
        res.json({ ok: true, deletedCount: deleted.length });
        return;
      }

      if (clearAll) {
        const deleted = (await sql`
          DELETE FROM admin_trash
          RETURNING id
        `) as Array<Record<string, unknown>>;

        await writeAdminAuditLog({
          actorLabel: adminActorLabel(req),
          action: 'إفراغ سلة المهملات بالكامل',
          target: 'all',
          details: `عدد العناصر المحذوفة نهائياً: ${deleted.length}`,
        });
        res.json({ ok: true, deletedCount: deleted.length });
        return;
      }

      res.status(400).json({ error: 'يرجى تحديد المستخدم أو اختيار إفراغ المهملات بالكامل.' });
    } catch (err) {
      handleDbError(res, err, 'تعذر تفريغ المهملات.');
    }
  });

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });

  return app;
}
