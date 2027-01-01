import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import type { RealtimeHub } from './realtimeTypes.ts';
import { getAdminNumber, requireAuth } from './auth.ts';
import { requireAdmin } from './admin.ts';
import {
  DatabaseConfigError,
  MISSING_PANEL_STORAGE_MESSAGE,
  ensurePanelSchema,
  ensureSchema,
  formatDatabaseError,
  getStorageManager,
  isPanelDatabaseConfigured,
  writeAdminAuditLog,
} from './db.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';

const MAX_SUPPORT_MESSAGE_LEN = 2000;

const messageBodySchema = z.object({
  text: z
    .string()
    .transform((v) => v.trim())
    .refine((v) => v.length >= 1, 'اكتب رسالتك قبل الإرسال.')
    .refine(
      (v) => v.length <= MAX_SUPPORT_MESSAGE_LEN,
      `الرسالة طويلة جداً (الحد الأقصى ${MAX_SUPPORT_MESSAGE_LEN} حرف).`
    ),
});

const uuidParamSchema = z.string().uuid('معرّف المحادثة غير صالح.');

export type SupportChatStatus = 'open' | 'ended' | 'deleted';

interface SupportChatDto {
  id: string;
  userId: string;
  userNumioNumber: string;
  userDisplayName: string;
  userIsNamed: boolean;
  userIsVerified: boolean;
  status: SupportChatStatus;
  unreadForAdmin: number;
  unreadForUser: number;
  lastMessageText: string;
  lastMessageSender: 'user' | 'admin' | null;
  lastMessageAt: string;
  endedAt: string | null;
  endedByNumio: string | null;
  deletedAt: string | null;
  deletedByNumio: string | null;
  createdAt: string;
}

interface SupportMessageDto {
  id: string;
  chatId: string;
  senderRole: 'user' | 'admin';
  body: string;
  createdAt: string;
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function mapChatRow(row: Record<string, unknown>): SupportChatDto {
  const rawStatus = String(row.status ?? 'open');
  const status: SupportChatStatus =
    rawStatus === 'ended' || rawStatus === 'deleted' ? rawStatus : 'open';
  const rawSender = row.last_message_sender ? String(row.last_message_sender) : null;
  return {
    id: String(row.id),
    userId: String(row.user_id),
    userNumioNumber: String(row.user_numio_number ?? ''),
    userDisplayName: String(row.user_display_name ?? ''),
    userIsNamed: Boolean(row.user_is_named),
    userIsVerified: Boolean(row.user_is_verified),
    status,
    unreadForAdmin: Number(row.unread_for_admin ?? 0),
    unreadForUser: Number(row.unread_for_user ?? 0),
    lastMessageText: String(row.last_message_text ?? ''),
    lastMessageSender: rawSender === 'user' || rawSender === 'admin' ? rawSender : null,
    lastMessageAt: toIso(row.last_message_at),
    endedAt: row.ended_at ? toIso(row.ended_at) : null,
    endedByNumio: row.ended_by_numio ? String(row.ended_by_numio) : null,
    deletedAt: row.deleted_at ? toIso(row.deleted_at) : null,
    deletedByNumio: row.deleted_by_numio ? String(row.deleted_by_numio) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): SupportMessageDto {
  return {
    id: String(row.id),
    chatId: String(row.chat_id),
    senderRole: String(row.sender_role) === 'admin' ? 'admin' : 'user',
    body: String(row.body ?? ''),
    createdAt: toIso(row.created_at),
  };
}

function handleSupportRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof DatabaseConfigError) {
    res.status(503).json({ error: err.message || MISSING_PANEL_STORAGE_MESSAGE });
    return;
  }
  if (err instanceof ShardUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  console.error('Support route error:', JSON.stringify(formatDatabaseError(err)));
  res.status(500).json({ error: fallbackMessage });
}

async function getAdminUserIds(): Promise<string[]> {
  try {
    await ensureSchema();
    const adminNumber = getAdminNumber();
    const storage = getStorageManager();
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`SELECT id FROM users WHERE numio_number = ${adminNumber} LIMIT 5`,
      { strict: false }
    );
    const ids = new Set<string>();
    for (const r of results) {
      for (const row of r.value) {
        if (row.id) ids.add(String(row.id));
      }
    }
    return Array.from(ids);
  } catch {
    return [];
  }
}

async function notifyAdmins(
  realtime: RealtimeHub,
  payload: Record<string, unknown>
): Promise<void> {
  const adminIds = await getAdminUserIds();
  for (const adminId of adminIds) {
    realtime.sendToUser(adminId, payload);
  }
}

async function findChatById(chatId: string): Promise<{
  nodeId: string;
  row: Record<string, unknown>;
} | null> {
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'panel_data',
    (sql) => sql`SELECT * FROM support_chats WHERE id = ${chatId} LIMIT 1`,
    { strict: false }
  );
  for (const r of results) {
    if (r.value.length > 0) {
      return { nodeId: r.nodeId, row: r.value[0] };
    }
  }
  return null;
}

async function findLatestVisibleUserChat(userId: string): Promise<{
  nodeId: string;
  row: Record<string, unknown>;
} | null> {
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'panel_data',
    (sql) => sql`
      SELECT * FROM support_chats
      WHERE user_id = ${userId}
        AND user_hidden_at IS NULL
        AND status IN ('open', 'ended')
      ORDER BY last_message_at DESC, created_at DESC
      LIMIT 1
    `,
    { strict: false }
  );
  const candidates: Array<{ nodeId: string; row: Record<string, unknown>; ts: number }> = [];
  for (const r of results) {
    for (const row of r.value) {
      const ts = new Date(String(row.last_message_at ?? row.created_at ?? 0)).getTime();
      candidates.push({ nodeId: r.nodeId, row, ts: Number.isFinite(ts) ? ts : 0 });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.ts - a.ts);
  return { nodeId: candidates[0].nodeId, row: candidates[0].row };
}

async function fetchMessagesForChat(
  nodeId: string,
  chatId: string
): Promise<SupportMessageDto[]> {
  const storage = getStorageManager();
  const rows = await storage.executeOnNode('panel_data', nodeId, 'read', (sql) =>
    sql`
      SELECT id, chat_id, sender_role, body, created_at
      FROM support_messages
      WHERE chat_id = ${chatId}
      ORDER BY created_at ASC
      LIMIT 500
    `
  );
  return rows.map(mapMessageRow);
}

async function computeSupportCounts(): Promise<{
  openCount: number;
  endedCount: number;
  deletedCount: number;
  unreadTotal: number;
}> {
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'panel_data',
    (sql) => sql`
      SELECT
        COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
        COUNT(*) FILTER (WHERE status = 'ended')::int AS ended_count,
        COUNT(*) FILTER (WHERE status = 'deleted')::int AS deleted_count,
        COALESCE(SUM(unread_for_admin) FILTER (WHERE status = 'open'), 0)::int AS unread_total
      FROM support_chats
    `,
    { strict: false }
  );
  let openCount = 0;
  let endedCount = 0;
  let deletedCount = 0;
  let unreadTotal = 0;
  for (const r of results) {
    const row = r.value[0];
    if (!row) continue;
    openCount += Number(row.open_count ?? 0);
    endedCount += Number(row.ended_count ?? 0);
    deletedCount += Number(row.deleted_count ?? 0);
    unreadTotal += Number(row.unread_total ?? 0);
  }
  return { openCount, endedCount, deletedCount, unreadTotal };
}

export function registerSupportRoutes(
  app: Express,
  realtime: RealtimeHub,
  runInBackground: (task: Promise<unknown>) => void
): void {
  // ── User-facing Support Chat routes ──────────────────────────────────────

  // Lightweight unread count for Account / Settings badge
  app.get('/api/support/unread', requireAuth, async (req: Request, res: Response) => {
    try {
      if (!isPanelDatabaseConfigured()) {
        res.json({ unreadCount: 0, status: null });
        return;
      }
      await ensurePanelSchema();
      const found = await findLatestVisibleUserChat(req.user!.id);
      if (!found) {
        res.json({ unreadCount: 0, status: null });
        return;
      }
      const chat = mapChatRow(found.row);
      res.json({
        unreadCount: chat.unreadForUser,
        status: chat.status,
      });
    } catch {
      res.json({ unreadCount: 0, status: null });
    }
  });

  // Load current visible support chat for authenticated user (or null if none)
  app.get('/api/support/chat', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensurePanelSchema();
      const found = await findLatestVisibleUserChat(req.user!.id);
      if (!found) {
        res.json({ chat: null, messages: [] });
        return;
      }
      const chat = mapChatRow(found.row);
      const messages = await fetchMessagesForChat(found.nodeId, chat.id);

      if (chat.unreadForUser > 0) {
        const storage = getStorageManager();
        await storage
          .executeOnNode('panel_data', found.nodeId, 'write', (sql) => sql`
            UPDATE support_chats
            SET unread_for_user = 0
            WHERE id = ${chat.id}
          `)
          .catch(() => {});
        chat.unreadForUser = 0;
      }

      res.json({ chat, messages });
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر تحميل محادثة الدعم الفني.');
    }
  });

  // Send a message to live support (creates a new chat automatically if none is visible)
  app.post('/api/support/chat/messages', requireAuth, async (req: Request, res: Response) => {
    const parsed = messageBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رسالة غير صالحة.' });
      return;
    }

    try {
      await ensurePanelSchema();
      const user = req.user!;
      const bodyText = parsed.data.text;
      const previewText = bodyText.slice(0, 180);
      const storage = getStorageManager();
      const existing = await findLatestVisibleUserChat(user.id);

      let chatDto: SupportChatDto;
      let messageDto: SupportMessageDto;

      if (existing) {
        const existingChat = mapChatRow(existing.row);
        if (existingChat.status === 'ended') {
          res.status(409).json({
            error: 'هذه الدردشة منتهية. افتح دردشة جديدة للتواصل مع الدعم الفني.',
            ended: true,
          });
          return;
        }

        const msgId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const updatedRows = await storage.executeOnNode('panel_data', existing.nodeId, 'write', (sql) =>
          sql.transaction([
            sql`
              INSERT INTO support_messages (id, chat_id, sender_role, sender_user_id, body, created_at)
              VALUES (${msgId}, ${existingChat.id}, 'user', ${user.id}, ${bodyText}, ${nowIso})
            `,
            sql`
              UPDATE support_chats
              SET last_message_text = ${previewText},
                  last_message_sender = 'user',
                  last_message_at = ${nowIso},
                  unread_for_admin = unread_for_admin + 1,
                  user_display_name = ${user.displayName ?? ''},
                  user_is_named = ${Boolean(user.isNamedAccount)},
                  user_is_verified = ${Boolean(user.isVerified)}
              WHERE id = ${existingChat.id}
              RETURNING *
            `,
          ])
        );
        const returningRows = updatedRows[1] as Record<string, unknown>[];
        chatDto = mapChatRow(returningRows[0] ?? existing.row);
        messageDto = {
          id: msgId,
          chatId: existingChat.id,
          senderRole: 'user',
          body: bodyText,
          createdAt: nowIso,
        };
      } else {
        const chatId = crypto.randomUUID();
        const msgId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        await storage.write({
          poolGroup: 'panel_data',
          entityType: 'support_chat',
          recordId: chatId,
          idempotencyKey: `support-chat:${chatId}`,
          payloadSizeBytes: Buffer.byteLength(bodyText, 'utf8'),
          writeFn: async ({ client }) => {
            if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
            await client.transaction([
              client`
                INSERT INTO support_chats (
                  id,
                  user_id,
                  user_numio_number,
                  user_display_name,
                  user_is_named,
                  user_is_verified,
                  status,
                  unread_for_admin,
                  unread_for_user,
                  last_message_text,
                  last_message_sender,
                  last_message_at,
                  created_at
                )
                VALUES (
                  ${chatId},
                  ${user.id},
                  ${user.numioNumber},
                  ${user.displayName ?? ''},
                  ${Boolean(user.isNamedAccount)},
                  ${Boolean(user.isVerified)},
                  'open',
                  1,
                  0,
                  ${previewText},
                  'user',
                  ${nowIso},
                  ${nowIso}
                )
              `,
              client`
                INSERT INTO support_messages (id, chat_id, sender_role, sender_user_id, body, created_at)
                VALUES (${msgId}, ${chatId}, 'user', ${user.id}, ${bodyText}, ${nowIso})
              `,
            ]);
            return chatId;
          },
        });
        chatDto = {
          id: chatId,
          userId: user.id,
          userNumioNumber: user.numioNumber,
          userDisplayName: user.displayName ?? '',
          userIsNamed: Boolean(user.isNamedAccount),
          userIsVerified: Boolean(user.isVerified),
          status: 'open',
          unreadForAdmin: 1,
          unreadForUser: 0,
          lastMessageText: previewText,
          lastMessageSender: 'user',
          lastMessageAt: nowIso,
          endedAt: null,
          endedByNumio: null,
          deletedAt: null,
          deletedByNumio: null,
          createdAt: nowIso,
        };
        messageDto = {
          id: msgId,
          chatId,
          senderRole: 'user',
          body: bodyText,
          createdAt: nowIso,
        };
      }

      runInBackground(
        notifyAdmins(realtime, {
          type: 'support:updated',
          action: 'message',
          senderRole: 'user',
          chatId: chatDto.id,
          chat: chatDto,
          message: messageDto,
        })
      );

      res.status(201).json({ chat: chatDto, message: messageDto });
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر إرسال الرسالة إلى الدعم الفني.');
    }
  });

  // Dismiss an ended chat from the user's side and move it to Admin "Deleted Support Chats"
  app.post('/api/support/chat/start-new', requireAuth, async (req: Request, res: Response) => {
    try {
      await ensurePanelSchema();
      const user = req.user!;
      const storage = getStorageManager();
      const existing = await findLatestVisibleUserChat(user.id);

      if (!existing) {
        res.json({ ok: true, movedChatId: null });
        return;
      }

      const existingChat = mapChatRow(existing.row);
      if (existingChat.status !== 'ended') {
        res.status(409).json({
          error: 'المحادثة الحالية لا تزال مفتوحة. يمكنك المتابعة فيها مباشرة.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      await storage.executeOnNode('panel_data', existing.nodeId, 'write', (sql) => sql`
        UPDATE support_chats
        SET status = 'deleted',
            user_hidden_at = ${nowIso},
            deleted_at = ${nowIso},
            deleted_by_numio = ${user.numioNumber},
            unread_for_user = 0,
            unread_for_admin = 0
        WHERE id = ${existingChat.id}
      `);

      runInBackground(
        notifyAdmins(realtime, {
          type: 'support:updated',
          action: 'moved_to_deleted',
          chatId: existingChat.id,
        })
      );

      res.json({ ok: true, movedChatId: existingChat.id });
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر فتح محادثة دعم جديدة.');
    }
  });

  // ── Admin Control Panel Support routes ───────────────────────────────────

  app.get('/api/admin/support/summary', requireAdmin, async (_req: Request, res: Response) => {
    try {
      if (!isPanelDatabaseConfigured()) {
        res.json({ openCount: 0, endedCount: 0, deletedCount: 0, unreadTotal: 0 });
        return;
      }
      await ensurePanelSchema();
      const counts = await computeSupportCounts();
      res.json(counts);
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر تحميل ملخص الدعم الفني.');
    }
  });

  app.get('/api/admin/support/chats', requireAdmin, async (req: Request, res: Response) => {
    try {
      await ensurePanelSchema();
      const bucket = req.query.bucket === 'deleted' ? 'deleted' : 'active';
      const storage = getStorageManager();

      const [{ results }, counts] = await Promise.all([
        storage.queryAll(
          'panel_data',
          (sql) =>
            bucket === 'deleted'
              ? sql`
                  SELECT * FROM support_chats
                  WHERE status = 'deleted'
                  ORDER BY deleted_at DESC NULLS LAST, last_message_at DESC
                  LIMIT 150
                `
              : sql`
                  SELECT * FROM support_chats
                  WHERE status IN ('open', 'ended')
                  ORDER BY
                    CASE WHEN status = 'open' THEN 0 ELSE 1 END,
                    unread_for_admin DESC,
                    last_message_at DESC
                  LIMIT 150
                `,
          { strict: false }
        ),
        computeSupportCounts(),
      ]);

      const chats = results.flatMap((r) => r.value.map(mapChatRow));
      if (bucket === 'deleted') {
        chats.sort(
          (a, b) =>
            new Date(b.deletedAt ?? b.lastMessageAt).getTime() -
            new Date(a.deletedAt ?? a.lastMessageAt).getTime()
        );
      } else {
        chats.sort((a, b) => {
          if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
          return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
        });
      }

      res.json({ chats: chats.slice(0, 150), counts });
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر تحميل محادثات الدعم الفني.');
    }
  });

  app.get(
    '/api/admin/support/chats/:id/messages',
    requireAdmin,
    async (req: Request, res: Response) => {
      const idParsed = uuidParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'معرّف غير صالح.' });
        return;
      }

      try {
        await ensurePanelSchema();
        const found = await findChatById(idParsed.data);
        if (!found) {
          res.status(404).json({ error: 'لم يتم العثور على المحادثة.' });
          return;
        }
        const chat = mapChatRow(found.row);
        const messages = await fetchMessagesForChat(found.nodeId, chat.id);

        if (chat.unreadForAdmin > 0) {
          const storage = getStorageManager();
          await storage
            .executeOnNode('panel_data', found.nodeId, 'write', (sql) => sql`
              UPDATE support_chats
              SET unread_for_admin = 0
              WHERE id = ${chat.id}
            `)
            .catch(() => {});
          chat.unreadForAdmin = 0;
          runInBackground(
            notifyAdmins(realtime, {
              type: 'support:updated',
              action: 'read',
              chatId: chat.id,
            })
          );
        }

        res.json({ chat, messages });
      } catch (err) {
        handleSupportRouteError(res, err, 'تعذر تحميل رسائل الدعم الفني.');
      }
    }
  );

  app.post(
    '/api/admin/support/chats/:id/messages',
    requireAdmin,
    async (req: Request, res: Response) => {
      const idParsed = uuidParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'معرّف غير صالح.' });
        return;
      }
      const parsed = messageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رسالة غير صالحة.' });
        return;
      }

      try {
        await ensurePanelSchema();
        const found = await findChatById(idParsed.data);
        if (!found) {
          res.status(404).json({ error: 'لم يتم العثور على المحادثة.' });
          return;
        }
        const existingChat = mapChatRow(found.row);
        if (existingChat.status !== 'open') {
          res.status(409).json({
            error: 'لا يمكن إرسال رسائل في محادثة منتهية أو محذوفة.',
          });
          return;
        }

        const storage = getStorageManager();
        const msgId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const bodyText = parsed.data.text;
        const previewText = bodyText.slice(0, 180);

        const txRes = await storage.executeOnNode('panel_data', found.nodeId, 'write', (sql) =>
          sql.transaction([
            sql`
              INSERT INTO support_messages (id, chat_id, sender_role, sender_user_id, body, created_at)
              VALUES (${msgId}, ${existingChat.id}, 'admin', ${req.user!.id}, ${bodyText}, ${nowIso})
            `,
            sql`
              UPDATE support_chats
              SET last_message_text = ${previewText},
                  last_message_sender = 'admin',
                  last_message_at = ${nowIso},
                  unread_for_admin = 0,
                  unread_for_user = unread_for_user + 1
              WHERE id = ${existingChat.id}
              RETURNING *
            `,
          ])
        );
        const returningRows = txRes[1] as Record<string, unknown>[];
        const chatDto = mapChatRow(returningRows[0] ?? found.row);
        const messageDto: SupportMessageDto = {
          id: msgId,
          chatId: existingChat.id,
          senderRole: 'admin',
          body: bodyText,
          createdAt: nowIso,
        };

        // Push directly to user & sync other open admin tabs
        realtime.sendToUser(chatDto.userId, {
          type: 'support:message',
          chatId: chatDto.id,
          chat: chatDto,
          message: messageDto,
        });
        runInBackground(
          notifyAdmins(realtime, {
            type: 'support:updated',
            action: 'message',
            senderRole: 'admin',
            chatId: chatDto.id,
            chat: chatDto,
            message: messageDto,
          })
        );

        res.status(201).json({ chat: chatDto, message: messageDto });
      } catch (err) {
        handleSupportRouteError(res, err, 'تعذر إرسال رد الدعم الفني.');
      }
    }
  );

  // End an active support chat from Admin Control Panel
  app.post(
    '/api/admin/support/chats/:id/end',
    requireAdmin,
    async (req: Request, res: Response) => {
      const idParsed = uuidParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'معرّف غير صالح.' });
        return;
      }

      try {
        await ensurePanelSchema();
        const found = await findChatById(idParsed.data);
        if (!found) {
          res.status(404).json({ error: 'لم يتم العثور على المحادثة.' });
          return;
        }
        const existingChat = mapChatRow(found.row);
        if (existingChat.status === 'deleted') {
          res.status(409).json({ error: 'هذه المحادثة موجودة بالفعل في قائمة المحذوفة.' });
          return;
        }

        const storage = getStorageManager();
        const nowIso = new Date().toISOString();
        const rows = await storage.executeOnNode('panel_data', found.nodeId, 'write', (sql) => sql`
          UPDATE support_chats
          SET status = 'ended',
              ended_at = COALESCE(ended_at, ${nowIso}),
              ended_by_numio = COALESCE(ended_by_numio, ${req.user!.numioNumber}),
              unread_for_admin = 0
          WHERE id = ${existingChat.id}
          RETURNING *
        `);
        const updatedChat = mapChatRow(rows[0] ?? found.row);

        realtime.sendToUser(updatedChat.userId, {
          type: 'support:ended',
          chatId: updatedChat.id,
          endedAt: updatedChat.endedAt ?? nowIso,
        });
        runInBackground(
          notifyAdmins(realtime, {
            type: 'support:updated',
            action: 'ended',
            chatId: updatedChat.id,
            chat: updatedChat,
          })
        );
        runInBackground(
          writeAdminAuditLog({
            actorLabel: req.user!.numioNumber,
            action: 'support_chat_ended',
            target: updatedChat.userNumioNumber,
            details: `Ended support chat ${updatedChat.id}`,
          })
        );

        res.json({ chat: updatedChat });
      } catch (err) {
        handleSupportRouteError(res, err, 'تعذر إنهاء محادثة الدعم الفني.');
      }
    }
  );

  // Move chat to Admin "Deleted Support Chats" (and hide from user)
  app.delete('/api/admin/support/chats/:id', requireAdmin, async (req: Request, res: Response) => {
    const idParsed = uuidParamSchema.safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'معرّف غير صالح.' });
      return;
    }

    try {
      await ensurePanelSchema();
      const found = await findChatById(idParsed.data);
      if (!found) {
        res.status(404).json({ error: 'لم يتم العثور على المحادثة.' });
        return;
      }
      const existingChat = mapChatRow(found.row);
      const storage = getStorageManager();
      const nowIso = new Date().toISOString();

      const rows = await storage.executeOnNode('panel_data', found.nodeId, 'write', (sql) => sql`
        UPDATE support_chats
        SET status = 'deleted',
            ended_at = COALESCE(ended_at, ${nowIso}),
            user_hidden_at = COALESCE(user_hidden_at, ${nowIso}),
            deleted_at = ${nowIso},
            deleted_by_numio = ${req.user!.numioNumber},
            unread_for_admin = 0,
            unread_for_user = 0
        WHERE id = ${existingChat.id}
        RETURNING *
      `);
      const updatedChat = mapChatRow(rows[0] ?? found.row);

      realtime.sendToUser(updatedChat.userId, {
        type: 'support:archived',
        chatId: updatedChat.id,
      });
      runInBackground(
        notifyAdmins(realtime, {
          type: 'support:updated',
          action: 'moved_to_deleted',
          chatId: updatedChat.id,
        })
      );
      runInBackground(
        writeAdminAuditLog({
          actorLabel: req.user!.numioNumber,
          action: 'support_chat_moved_to_deleted',
          target: updatedChat.userNumioNumber,
          details: `Moved support chat ${updatedChat.id} to deleted archive`,
        })
      );

      res.json({ ok: true, chat: updatedChat });
    } catch (err) {
      handleSupportRouteError(res, err, 'تعذر نقل المحادثة إلى المحذوفة.');
    }
  });

  // Permanently delete a chat from Admin "Deleted Support Chats"
  app.delete(
    '/api/admin/support/chats/:id/permanent',
    requireAdmin,
    async (req: Request, res: Response) => {
      const idParsed = uuidParamSchema.safeParse(req.params.id);
      if (!idParsed.success) {
        res.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'معرّف غير صالح.' });
        return;
      }

      try {
        await ensurePanelSchema();
        const found = await findChatById(idParsed.data);
        if (!found) {
          res.status(404).json({ error: 'لم يتم العثور على المحادثة.' });
          return;
        }
        const existingChat = mapChatRow(found.row);
        if (existingChat.status !== 'deleted') {
          res.status(409).json({
            error: 'انقل المحادثة إلى دردشات الدعم المحذوفة أولاً قبل الحذف النهائي.',
          });
          return;
        }

        const storage = getStorageManager();
        await storage.executeOnNode('panel_data', found.nodeId, 'write', (sql) =>
          sql.transaction([
            sql`DELETE FROM support_messages WHERE chat_id = ${existingChat.id}`,
            sql`DELETE FROM support_chats WHERE id = ${existingChat.id}`,
          ])
        );
        await storage
          .getRegistry()
          .markDeleted('panel_data', 'support_chat', existingChat.id)
          .catch(() => {});

        runInBackground(
          notifyAdmins(realtime, {
            type: 'support:updated',
            action: 'permanent_delete',
            chatId: existingChat.id,
          })
        );
        runInBackground(
          writeAdminAuditLog({
            actorLabel: req.user!.numioNumber,
            action: 'support_chat_deleted_permanently',
            target: existingChat.userNumioNumber,
            details: `Permanently deleted support chat ${existingChat.id}`,
          })
        );

        res.json({ ok: true, id: existingChat.id });
      } catch (err) {
        handleSupportRouteError(res, err, 'تعذر الحذف النهائي للمحادثة.');
      }
    }
  );
}
