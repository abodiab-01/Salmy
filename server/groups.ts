import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { normalizeNumioNumber, requireAuth } from './auth.ts';
import { DatabaseConfigError, ensureSchema, formatDatabaseError, getSql } from './db.ts';
import type { RealtimeHub } from './realtimeTypes.ts';

export type GroupRole = 'owner' | 'admin' | 'member';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVITE_CODE_REGEX = /^[A-Za-z0-9_-]{8,64}$/;

const MISSING_DB_MESSAGE =
  'لم يتم إعداد DATABASE_URL بعد. أضف رابط قاعدة بيانات Neon في Secrets ثم أعد المحاولة.';

const createGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'اسم المجموعة يجب أن يتكون من حرفين على الأقل.')
    .max(60, 'اسم المجموعة طويل جداً.'),
  description: z.string().trim().max(240, 'الوصف طويل جداً.').optional(),
  memberNumbers: z.array(z.string().trim().max(24)).max(100).optional(),
});

const updateGroupSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'اسم المجموعة يجب أن يتكون من حرفين على الأقل.')
      .max(60, 'اسم المجموعة طويل جداً.')
      .optional(),
    description: z.string().trim().max(240, 'الوصف طويل جداً.').optional(),
  })
  .refine(
    (d) => d.name !== undefined || d.description !== undefined,
    'يرجى إدخال قيمة واحدة على الأقل للتحديث.'
  );

const addMemberSchema = z.object({
  numioNumber: z
    .string()
    .transform(normalizeNumioNumber)
    .refine((v) => /^\d{1,20}$/.test(v), 'أدخل رقم Numio صحيحاً.'),
});

const updateMemberRoleSchema = z.object({
  role: z.enum(['admin', 'member']),
});

const transferOwnershipSchema = z.object({
  newOwnerUserId: z.string().trim().refine((v) => UUID_REGEX.test(v), 'معرّف العضو غير صالح.'),
});

export function generateGroupInviteCode(): string {
  return crypto.randomBytes(16).toString('base64url');
}

export function getGroupInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return 'م';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`;
  }
  return clean.slice(0, 2);
}

export function formatGroupMessageTime(value: unknown): string {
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
    res.status(409).json({ error: 'تعارض في البيانات، يرجى المحاولة مرة أخرى.' });
    return;
  }
  console.error('Group route error:', JSON.stringify(info));
  res.status(500).json({ error: fallbackMessage });
}

export function resolveDisplayLabel(params: {
  numioNumber: string;
  displayName?: string | null;
  isNamedAccount?: boolean;
  nickname?: string | null;
}): string {
  const nick = (params.nickname ?? '').trim();
  if (nick) return nick;
  if (params.isNamedAccount) {
    const name = (params.displayName ?? '').trim();
    if (name) return name;
  }
  return params.numioNumber || 'عضو';
}

export async function getGroupMemberIds(groupId: string): Promise<string[]> {
  const sql = getSql();
  const rows = await sql`
    SELECT user_id FROM group_members WHERE group_id = ${groupId}
  `;
  return rows.map((r) => String(r.user_id));
}

export async function getGroupMembership(
  groupId: string,
  userId: string
): Promise<{ role: GroupRole; name: string; ownerId: string | null } | null> {
  const sql = getSql();
  const rows = await sql`
    SELECT gm.role, t.name, t.group_owner_id
    FROM group_members gm
    INNER JOIN threads t ON t.id = gm.group_id
    WHERE gm.group_id = ${groupId}
      AND gm.user_id = ${userId}
      AND COALESCE(t.is_group, FALSE) = TRUE
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const rawRole = String(rows[0].role);
  const role: GroupRole =
    rawRole === 'owner' || rawRole === 'admin' ? rawRole : 'member';
  return {
    role,
    name: String(rows[0].name ?? ''),
    ownerId: rows[0].group_owner_id ? String(rows[0].group_owner_id) : null,
  };
}

export async function insertAndBroadcastGroupSystemMessage(params: {
  groupId: string;
  actorUserId: string | null;
  actorNumioNumber?: string;
  text: string;
  realtime: RealtimeHub;
  memberIds?: string[];
}): Promise<void> {
  const sql = getSql();
  const msgId = crypto.randomUUID();
  const inserted = await sql`
    INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
    VALUES (${msgId}, ${params.groupId}, ${params.actorUserId}, ${params.actorUserId}, 'them', ${params.text}, TRUE, TRUE)
    RETURNING id, body, created_at
  `;
  const row = inserted[0];
  const createdAtIso =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  const timeStr = formatGroupMessageTime(row.created_at);

  const memberIds = params.memberIds ?? (await getGroupMemberIds(params.groupId));
  for (const uid of memberIds) {
    params.realtime.notifyNewMessage({
      userId: uid,
      threadId: params.groupId,
      senderUserId: params.actorUserId ?? '',
      senderNumioNumber: params.actorNumioNumber ?? '',
      message: {
        id: String(row.id),
        sender: 'them',
        text: String(row.body),
        time: timeStr,
        read: true,
        createdAt: createdAtIso,
        attachment: null,
        isSystem: true,
      },
    });
  }
}

export function broadcastGroupUpdated(
  realtime: RealtimeHub,
  memberIds: string[],
  groupId: string
): void {
  for (const uid of memberIds) {
    realtime.sendToUser(uid, {
      type: 'group:updated',
      groupId,
    });
  }
}

/**
 * Shared leave-group logic used by both POST /api/groups/:groupId/leave
 * and DELETE /api/threads/:threadId when targeting a group.
 * Automatically promotes a random remaining member to owner when the primary admin leaves.
 */
export async function performLeaveGroup(params: {
  groupId: string;
  userId: string;
  userNumioNumber: string;
  userDisplayName: string;
  userIsNamedAccount?: boolean;
  realtime: RealtimeHub;
}): Promise<{
  ok: true;
  groupDeleted: boolean;
  newOwnerUserId: string | null;
  newOwnerLabel: string | null;
} | { ok: false; status: number; error: string }> {
  const sql = getSql();
  const membership = await getGroupMembership(params.groupId, params.userId);
  if (!membership) {
    return { ok: false, status: 404, error: 'المجموعة غير موجودة أو لست عضواً فيها.' };
  }

  const actorLabel = resolveDisplayLabel({
    numioNumber: params.userNumioNumber,
    displayName: params.userDisplayName,
    isNamedAccount: params.userIsNamedAccount,
  });

  if (membership.role !== 'owner') {
    await sql`
      DELETE FROM group_members
      WHERE group_id = ${params.groupId} AND user_id = ${params.userId}
    `;
    const remainingIds = await getGroupMemberIds(params.groupId);
    params.realtime.broadcastThreadDeleted({ userId: params.userId, threadId: params.groupId });
    await insertAndBroadcastGroupSystemMessage({
      groupId: params.groupId,
      actorUserId: params.userId,
      actorNumioNumber: params.userNumioNumber,
      text: `غادر ${actorLabel} المجموعة`,
      realtime: params.realtime,
      memberIds: remainingIds,
    });
    broadcastGroupUpdated(params.realtime, remainingIds, params.groupId);
    return { ok: true, groupDeleted: false, newOwnerUserId: null, newOwnerLabel: null };
  }

  // Primary admin (owner) is leaving — find remaining members
  const remainingRows = await sql`
    SELECT gm.user_id, u.numio_number, u.display_name, COALESCE(u.is_named_account, FALSE) AS is_named_account
    FROM group_members gm
    INNER JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = ${params.groupId}
      AND gm.user_id <> ${params.userId}
  `;

  if (remainingRows.length === 0) {
    // Owner is the last member — remove group cleanly
    await sql`DELETE FROM threads WHERE id = ${params.groupId} AND COALESCE(is_group, FALSE) = TRUE`;
    params.realtime.broadcastThreadDeleted({ userId: params.userId, threadId: params.groupId });
    return { ok: true, groupDeleted: true, newOwnerUserId: null, newOwnerLabel: null };
  }

  // Randomly select another member and promote them to primary admin (owner)
  const chosenIndex = crypto.randomInt(0, remainingRows.length);
  const chosen = remainingRows[chosenIndex];
  const newOwnerId = String(chosen.user_id);
  const newOwnerNum = String(chosen.numio_number ?? '');
  const newOwnerLabel = resolveDisplayLabel({
    numioNumber: newOwnerNum,
    displayName: chosen.display_name ? String(chosen.display_name) : null,
    isNamedAccount: Boolean(chosen.is_named_account),
  });

  await sql.transaction([
    sql`
      UPDATE group_members
      SET role = 'owner'
      WHERE group_id = ${params.groupId} AND user_id = ${newOwnerId}
    `,
    sql`
      UPDATE threads
      SET group_owner_id = ${newOwnerId}
      WHERE id = ${params.groupId} AND COALESCE(is_group, FALSE) = TRUE
    `,
    sql`
      DELETE FROM group_members
      WHERE group_id = ${params.groupId} AND user_id = ${params.userId}
    `,
  ]);

  const remainingIds = remainingRows.map((r) => String(r.user_id));
  params.realtime.broadcastThreadDeleted({ userId: params.userId, threadId: params.groupId });

  await insertAndBroadcastGroupSystemMessage({
    groupId: params.groupId,
    actorUserId: newOwnerId,
    actorNumioNumber: newOwnerNum,
    text: `غادر المشرف الأساسي ${actorLabel} المجموعة، وتم نقل الملكية تلقائياً إلى ${newOwnerLabel}`,
    realtime: params.realtime,
    memberIds: remainingIds,
  });
  broadcastGroupUpdated(params.realtime, remainingIds, params.groupId);

  return {
    ok: true,
    groupDeleted: false,
    newOwnerUserId: newOwnerId,
    newOwnerLabel,
  };
}

export async function fetchGroupDetailsForUser(groupId: string, viewerUserId: string) {
  const sql = getSql();
  const groupRows = await sql`
    SELECT t.id,
           t.name,
           t.initials,
           COALESCE(t.group_description, '') AS description,
           t.group_invite_code,
           t.group_owner_id,
           gm.role AS my_role
    FROM threads t
    INNER JOIN group_members gm ON gm.group_id = t.id AND gm.user_id = ${viewerUserId}
    WHERE t.id = ${groupId}
      AND COALESCE(t.is_group, FALSE) = TRUE
    LIMIT 1
  `;
  if (groupRows.length === 0) return null;

  const g = groupRows[0];
  const memberRows = await sql`
    SELECT gm.user_id,
           gm.role,
           gm.joined_at,
           u.numio_number,
           u.display_name,
           COALESCE(u.is_named_account, FALSE) AS is_named_account,
           COALESCE(u.is_verified, FALSE) AS is_verified,
           c.nickname AS contact_nickname
    FROM group_members gm
    INNER JOIN users u ON u.id = gm.user_id
    LEFT JOIN contacts c
      ON c.owner_user_id = ${viewerUserId}
     AND c.contact_numio_number = u.numio_number
    WHERE gm.group_id = ${groupId}
    ORDER BY
      CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
      gm.joined_at ASC
  `;

  const members = memberRows.map((m) => {
    const numioNumber = String(m.numio_number ?? '');
    const isNamedAccount = Boolean(m.is_named_account);
    const label = resolveDisplayLabel({
      numioNumber,
      displayName: m.display_name ? String(m.display_name) : null,
      isNamedAccount,
      nickname: m.contact_nickname ? String(m.contact_nickname) : null,
    });
    const rawRole = String(m.role);
    const role: GroupRole = rawRole === 'owner' || rawRole === 'admin' ? rawRole : 'member';
    return {
      userId: String(m.user_id),
      numioNumber,
      label,
      isNamedAccount,
      isVerified: Boolean(m.is_verified),
      role,
      joinedAt:
        m.joined_at instanceof Date ? m.joined_at.toISOString() : String(m.joined_at),
    };
  });

  const rawMyRole = String(g.my_role);
  const myRole: GroupRole =
    rawMyRole === 'owner' || rawMyRole === 'admin' ? rawMyRole : 'member';

  return {
    id: String(g.id),
    name: String(g.name),
    initials: String(g.initials || getGroupInitials(String(g.name))),
    description: String(g.description ?? ''),
    inviteCode: String(g.group_invite_code ?? ''),
    ownerId: g.group_owner_id ? String(g.group_owner_id) : null,
    myRole,
    memberCount: members.length,
    members,
  };
}

export function registerGroupRoutes(app: Express, realtime: RealtimeHub): void {
  // 1. Create a new unified group
  app.post('/api/groups', requireAuth, async (req: Request, res: Response) => {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات المجموعة غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();
      const creatorId = req.user!.id;
      const creatorNum = req.user!.numioNumber;
      const name = parsed.data.name;
      const description = (parsed.data.description ?? '').trim();
      const initials = getGroupInitials(name);
      const groupId = `grp-${crypto.randomUUID()}`;
      const inviteCode = generateGroupInviteCode();

      const rawNumbers = parsed.data.memberNumbers ?? [];
      const cleanNumbers = Array.from(
        new Set(
          rawNumbers
            .map((n) => normalizeNumioNumber(n))
            .filter((n) => /^\d{1,20}$/.test(n) && n !== creatorNum)
        )
      );

      let matchedUsers: Array<{ id: string; numio_number: string }> = [];
      const skippedNumbers: string[] = [];

      if (cleanNumbers.length > 0) {
        const userRows = await sql`
          SELECT id, numio_number
          FROM users
          WHERE numio_number = ANY(${cleanNumbers}::text[])
            AND COALESCE(is_banned, FALSE) = FALSE
        `;
        matchedUsers = userRows.map((u) => ({
          id: String(u.id),
          numio_number: String(u.numio_number),
        }));
        const matchedSet = new Set(matchedUsers.map((u) => u.numio_number));
        for (const num of cleanNumbers) {
          if (!matchedSet.has(num)) skippedNumbers.push(num);
        }
      }

      const creatorLabel = resolveDisplayLabel({
        numioNumber: creatorNum,
        displayName: req.user!.displayName,
        isNamedAccount: req.user!.isNamedAccount,
      });

      const sysMsgId = crypto.randomUUID();
      const sysBody = `أنشأ ${creatorLabel} المجموعة "${name}"`;

      const txOps = [
        sql`
          INSERT INTO threads (
            id, owner_user_id, peer_user_id, peer_numio_number,
            name, initials, avatar, subtitle, sort_order,
            is_group, group_invite_code, group_owner_id, group_description
          )
          VALUES (
            ${groupId}, NULL, NULL, NULL,
            ${name}, ${initials}, '', 'مجموعة', 0,
            TRUE, ${inviteCode}, ${creatorId}, ${description}
          )
        `,
        sql`
          INSERT INTO group_members (group_id, user_id, role, last_read_at)
          VALUES (${groupId}, ${creatorId}, 'owner', NOW())
        `,
        ...matchedUsers
          .filter((u) => u.id !== creatorId)
          .map(
            (u) => sql`
              INSERT INTO group_members (group_id, user_id, role, last_read_at)
              VALUES (${groupId}, ${u.id}, 'member', NOW())
              ON CONFLICT (group_id, user_id) DO NOTHING
            `
          ),
        sql`
          INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
          VALUES (${sysMsgId}, ${groupId}, ${creatorId}, ${creatorId}, 'them', ${sysBody}, TRUE, TRUE)
        `,
      ];

      await sql.transaction(txOps);

      const allMemberIds = [
        creatorId,
        ...matchedUsers.map((u) => u.id).filter((id) => id !== creatorId),
      ];
      broadcastGroupUpdated(realtime, allMemberIds, groupId);

      const group = await fetchGroupDetailsForUser(groupId, creatorId);
      res.status(201).json({ group, groupId, skippedNumbers });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنشاء المجموعة.');
    }
  });

  // 2. Preview group metadata by QR invite code (STRICTLY NO MESSAGES)
  app.get('/api/groups/invite/:code', requireAuth, async (req: Request, res: Response) => {
    const code = String(req.params.code ?? '').trim();
    if (!INVITE_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'رمز دعوة المجموعة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT t.id,
               t.name,
               t.initials,
               COALESCE(t.group_description, '') AS description,
               t.group_invite_code,
               t.group_owner_id,
               u.numio_number AS owner_numio_number,
               u.display_name AS owner_display_name,
               COALESCE(u.is_named_account, FALSE) AS owner_is_named,
               COALESCE(u.is_verified, FALSE) AS owner_is_verified,
               c.nickname AS owner_nickname,
               (SELECT COUNT(*)::int FROM group_members gm WHERE gm.group_id = t.id) AS member_count,
               (SELECT gm2.role FROM group_members gm2 WHERE gm2.group_id = t.id AND gm2.user_id = ${req.user!.id} LIMIT 1) AS my_role
        FROM threads t
        LEFT JOIN users u ON u.id = t.group_owner_id
        LEFT JOIN contacts c
          ON c.owner_user_id = ${req.user!.id}
         AND u.numio_number IS NOT NULL
         AND c.contact_numio_number = u.numio_number
        WHERE COALESCE(t.is_group, FALSE) = TRUE
          AND t.group_invite_code = ${code}
        LIMIT 1
      `;

      if (rows.length === 0) {
        res.status(404).json({ error: 'لم يتم العثور على مجموعة مطابقة لهذا الرمز.' });
        return;
      }

      const r = rows[0];
      const ownerNum = r.owner_numio_number ? String(r.owner_numio_number) : '';
      const ownerLabel = resolveDisplayLabel({
        numioNumber: ownerNum,
        displayName: r.owner_display_name ? String(r.owner_display_name) : null,
        isNamedAccount: Boolean(r.owner_is_named),
        nickname: r.owner_nickname ? String(r.owner_nickname) : null,
      });
      const myRoleRaw = r.my_role ? String(r.my_role) : null;
      const myRole: GroupRole | null =
        myRoleRaw === 'owner' || myRoleRaw === 'admin' || myRoleRaw === 'member'
          ? myRoleRaw
          : null;

      res.json({
        preview: {
          id: String(r.id),
          name: String(r.name),
          initials: String(r.initials || getGroupInitials(String(r.name))),
          description: String(r.description ?? ''),
          inviteCode: String(r.group_invite_code ?? code),
          memberCount: Number(r.member_count ?? 0),
          ownerLabel,
          ownerNumioNumber: ownerNum || null,
          ownerIsVerified: Boolean(r.owner_is_verified),
          isMember: myRole !== null,
          myRole,
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر جلب تفاصيل المجموعة.');
    }
  });

  // 3. Join group via QR invite code
  app.post('/api/groups/invite/:code/join', requireAuth, async (req: Request, res: Response) => {
    const code = String(req.params.code ?? '').trim();
    if (!INVITE_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'رمز دعوة المجموعة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();
      const userId = req.user!.id;
      const groupRows = await sql`
        SELECT id, name FROM threads
        WHERE COALESCE(is_group, FALSE) = TRUE
          AND group_invite_code = ${code}
        LIMIT 1
      `;
      if (groupRows.length === 0) {
        res.status(404).json({ error: 'لم يتم العثور على مجموعة مطابقة لهذا الرمز.' });
        return;
      }

      const groupId = String(groupRows[0].id);
      const existing = await sql`
        SELECT role FROM group_members
        WHERE group_id = ${groupId} AND user_id = ${userId}
        LIMIT 1
      `;
      if (existing.length > 0) {
        res.json({ ok: true, alreadyMember: true, groupId });
        return;
      }

      await sql`
        INSERT INTO group_members (group_id, user_id, role, last_read_at)
        VALUES (${groupId}, ${userId}, 'member', NOW())
        ON CONFLICT (group_id, user_id) DO NOTHING
      `;

      const joinerLabel = resolveDisplayLabel({
        numioNumber: req.user!.numioNumber,
        displayName: req.user!.displayName,
        isNamedAccount: req.user!.isNamedAccount,
      });
      const memberIds = await getGroupMemberIds(groupId);
      await insertAndBroadcastGroupSystemMessage({
        groupId,
        actorUserId: userId,
        actorNumioNumber: req.user!.numioNumber,
        text: `انضم ${joinerLabel} إلى المجموعة عبر رمز QR`,
        realtime,
        memberIds,
      });
      broadcastGroupUpdated(realtime, memberIds, groupId);

      res.status(201).json({ ok: true, alreadyMember: false, groupId });
    } catch (err) {
      handleDbError(res, err, 'تعذر الانضمام إلى المجموعة.');
    }
  });

  // 4. Get full group details + members list (members only)
  app.get('/api/groups/:groupId', requireAuth, async (req: Request, res: Response) => {
    const groupId = String(req.params.groupId ?? '').trim();
    if (!groupId || groupId.length > 120) {
      res.status(400).json({ error: 'معرّف المجموعة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
      if (!group) {
        res.status(404).json({ error: 'المجموعة غير موجودة أو لست عضواً فيها.' });
        return;
      }
      res.json({ group });
    } catch (err) {
      handleDbError(res, err, 'تعذر جلب تفاصيل المجموعة.');
    }
  });

  // 5. Update group name / description (owner or admin)
  app.patch('/api/groups/:groupId', requireAuth, async (req: Request, res: Response) => {
    const groupId = String(req.params.groupId ?? '').trim();
    const parsed = updateGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    try {
      const membership = await getGroupMembership(groupId, req.user!.id);
      if (!membership) {
        res.status(404).json({ error: 'المجموعة غير موجودة.' });
        return;
      }
      if (membership.role !== 'owner' && membership.role !== 'admin') {
        res.status(403).json({ error: 'تعديل معلومات المجموعة متاح للمشرفين فقط.' });
        return;
      }

      const sql = getSql();
      const nextName = parsed.data.name ?? membership.name;
      const nextInitials = getGroupInitials(nextName);
      if (parsed.data.description !== undefined) {
        await sql`
          UPDATE threads
          SET name = ${nextName},
              initials = ${nextInitials},
              group_description = ${parsed.data.description}
          WHERE id = ${groupId}
        `;
      } else {
        await sql`
          UPDATE threads
          SET name = ${nextName},
              initials = ${nextInitials}
          WHERE id = ${groupId}
        `;
      }

      const memberIds = await getGroupMemberIds(groupId);
      if (parsed.data.name && parsed.data.name !== membership.name) {
        const actorLabel = resolveDisplayLabel({
          numioNumber: req.user!.numioNumber,
          displayName: req.user!.displayName,
          isNamedAccount: req.user!.isNamedAccount,
        });
        await insertAndBroadcastGroupSystemMessage({
          groupId,
          actorUserId: req.user!.id,
          actorNumioNumber: req.user!.numioNumber,
          text: `غيّر ${actorLabel} اسم المجموعة إلى "${nextName}"`,
          realtime,
          memberIds,
        });
      }
      broadcastGroupUpdated(realtime, memberIds, groupId);

      const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
      res.json({ group });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث معلومات المجموعة.');
    }
  });

  // 6. Add a member by Numio number (contacts or unregistered-in-contacts number)
  app.post('/api/groups/:groupId/members', requireAuth, async (req: Request, res: Response) => {
    const groupId = String(req.params.groupId ?? '').trim();
    const parsed = addMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'الرقم غير صالح.' });
      return;
    }

    try {
      const membership = await getGroupMembership(groupId, req.user!.id);
      if (!membership) {
        res.status(404).json({ error: 'المجموعة غير موجودة.' });
        return;
      }
      if (membership.role !== 'owner' && membership.role !== 'admin') {
        res.status(403).json({ error: 'إضافة الأعضاء متاحة للمشرفين فقط.' });
        return;
      }

      const sql = getSql();
      const targetRows = await sql`
        SELECT id, numio_number, display_name, COALESCE(is_named_account, FALSE) AS is_named_account, COALESCE(is_banned, FALSE) AS is_banned
        FROM users
        WHERE numio_number = ${parsed.data.numioNumber}
        LIMIT 1
      `;
      if (targetRows.length === 0 || targetRows[0].is_banned) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم مسجل بهذا الرقم.' });
        return;
      }

      const target = targetRows[0];
      const targetId = String(target.id);
      const targetNum = String(target.numio_number);

      const exists = await sql`
        SELECT 1 FROM group_members WHERE group_id = ${groupId} AND user_id = ${targetId} LIMIT 1
      `;
      if (exists.length > 0) {
        res.status(409).json({ error: 'هذا المستخدم عضو في المجموعة بالفعل.' });
        return;
      }

      await sql`
        INSERT INTO group_members (group_id, user_id, role, last_read_at)
        VALUES (${groupId}, ${targetId}, 'member', NOW())
      `;

      const actorLabel = resolveDisplayLabel({
        numioNumber: req.user!.numioNumber,
        displayName: req.user!.displayName,
        isNamedAccount: req.user!.isNamedAccount,
      });
      const targetLabel = resolveDisplayLabel({
        numioNumber: targetNum,
        displayName: target.display_name ? String(target.display_name) : null,
        isNamedAccount: Boolean(target.is_named_account),
      });

      const memberIds = await getGroupMemberIds(groupId);
      await insertAndBroadcastGroupSystemMessage({
        groupId,
        actorUserId: req.user!.id,
        actorNumioNumber: req.user!.numioNumber,
        text: `أضاف ${actorLabel} العضو ${targetLabel} إلى المجموعة`,
        realtime,
        memberIds,
      });
      broadcastGroupUpdated(realtime, memberIds, groupId);

      const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
      res.status(201).json({ group });
    } catch (err) {
      handleDbError(res, err, 'تعذر إضافة العضو.');
    }
  });

  // 7. Remove a member (with STRICT primary admin / owner protection)
  app.delete(
    '/api/groups/:groupId/members/:targetUserId',
    requireAuth,
    async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId ?? '').trim();
      const targetUserId = String(req.params.targetUserId ?? '').trim();
      if (!UUID_REGEX.test(targetUserId)) {
        res.status(400).json({ error: 'معرّف العضو غير صالح.' });
        return;
      }

      try {
        const membership = await getGroupMembership(groupId, req.user!.id);
        if (!membership) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (targetUserId === req.user!.id) {
          res.status(400).json({ error: 'استخدم خيار مغادرة المجموعة للخروج بنفسك.' });
          return;
        }
        if (membership.role !== 'owner' && membership.role !== 'admin') {
          res.status(403).json({ error: 'إزالة الأعضاء متاحة للمشرفين فقط.' });
          return;
        }

        const sql = getSql();
        const targetRows = await sql`
          SELECT gm.role, u.numio_number, u.display_name, COALESCE(u.is_named_account, FALSE) AS is_named_account
          FROM group_members gm
          INNER JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id = ${groupId} AND gm.user_id = ${targetUserId}
          LIMIT 1
        `;
        if (targetRows.length === 0) {
          res.status(404).json({ error: 'العضو غير موجود في المجموعة.' });
          return;
        }

        const targetRole = String(targetRows[0].role);
        if (targetRole === 'owner') {
          res.status(403).json({ error: 'المشرف الأساسي محمي ولا يمكن إزالته من المجموعة.' });
          return;
        }
        if (membership.role === 'admin' && targetRole === 'admin') {
          res.status(403).json({ error: 'المشرف الأساسي فقط يمكنه إزالة مشرف آخر.' });
          return;
        }

        await sql`
          DELETE FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
        `;

        const actorLabel = resolveDisplayLabel({
          numioNumber: req.user!.numioNumber,
          displayName: req.user!.displayName,
          isNamedAccount: req.user!.isNamedAccount,
        });
        const targetLabel = resolveDisplayLabel({
          numioNumber: String(targetRows[0].numio_number ?? ''),
          displayName: targetRows[0].display_name ? String(targetRows[0].display_name) : null,
          isNamedAccount: Boolean(targetRows[0].is_named_account),
        });

        realtime.broadcastThreadDeleted({ userId: targetUserId, threadId: groupId });
        const memberIds = await getGroupMemberIds(groupId);
        await insertAndBroadcastGroupSystemMessage({
          groupId,
          actorUserId: req.user!.id,
          actorNumioNumber: req.user!.numioNumber,
          text: `أزال ${actorLabel} العضو ${targetLabel} من المجموعة`,
          realtime,
          memberIds,
        });
        broadcastGroupUpdated(realtime, memberIds, groupId);

        const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
        res.json({ group });
      } catch (err) {
        handleDbError(res, err, 'تعذر إزالة العضو.');
      }
    }
  );

  // 8. Assign / revoke admin role (STRICTLY primary admin only, owner is protected)
  app.patch(
    '/api/groups/:groupId/members/:targetUserId/role',
    requireAuth,
    async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId ?? '').trim();
      const targetUserId = String(req.params.targetUserId ?? '').trim();
      if (!UUID_REGEX.test(targetUserId)) {
        res.status(400).json({ error: 'معرّف العضو غير صالح.' });
        return;
      }
      const parsed = updateMemberRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'الصلاحية المطلوبة غير صالحة.' });
        return;
      }

      try {
        const membership = await getGroupMembership(groupId, req.user!.id);
        if (!membership) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (membership.role !== 'owner') {
          res.status(403).json({ error: 'تعيين أو إلغاء المشرفين متاح للمشرف الأساسي فقط.' });
          return;
        }

        const sql = getSql();
        const targetRows = await sql`
          SELECT gm.role, u.numio_number, u.display_name, COALESCE(u.is_named_account, FALSE) AS is_named_account
          FROM group_members gm
          INNER JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id = ${groupId} AND gm.user_id = ${targetUserId}
          LIMIT 1
        `;
        if (targetRows.length === 0) {
          res.status(404).json({ error: 'العضو غير موجود في المجموعة.' });
          return;
        }
        if (String(targetRows[0].role) === 'owner') {
          res.status(403).json({ error: 'المشرف الأساسي محمي ولا يمكن تغيير صلاحيته.' });
          return;
        }

        const nextRole = parsed.data.role;
        await sql`
          UPDATE group_members
          SET role = ${nextRole}
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
        `;

        const targetLabel = resolveDisplayLabel({
          numioNumber: String(targetRows[0].numio_number ?? ''),
          displayName: targetRows[0].display_name ? String(targetRows[0].display_name) : null,
          isNamedAccount: Boolean(targetRows[0].is_named_account),
        });
        const memberIds = await getGroupMemberIds(groupId);
        await insertAndBroadcastGroupSystemMessage({
          groupId,
          actorUserId: req.user!.id,
          actorNumioNumber: req.user!.numioNumber,
          text:
            nextRole === 'admin'
              ? `تم تعيين ${targetLabel} مشرفاً في المجموعة`
              : `تم إلغاء صلاحية الإشراف عن ${targetLabel}`,
          realtime,
          memberIds,
        });
        broadcastGroupUpdated(realtime, memberIds, groupId);

        const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
        res.json({ group });
      } catch (err) {
        handleDbError(res, err, 'تعذر تحديث صلاحية العضو.');
      }
    }
  );

  // 9. Voluntary transfer of primary ownership to another member
  app.post(
    '/api/groups/:groupId/transfer-ownership',
    requireAuth,
    async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId ?? '').trim();
      const parsed = transferOwnershipSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'معرّف العضو غير صالح.' });
        return;
      }

      try {
        const membership = await getGroupMembership(groupId, req.user!.id);
        if (!membership) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (membership.role !== 'owner') {
          res.status(403).json({ error: 'المشرف الأساسي فقط يمكنه نقل ملكية المجموعة.' });
          return;
        }
        const newOwnerId = parsed.data.newOwnerUserId;
        if (newOwnerId === req.user!.id) {
          res.status(400).json({ error: 'أنت المشرف الأساسي بالفعل.' });
          return;
        }

        const sql = getSql();
        const targetRows = await sql`
          SELECT gm.user_id, u.numio_number, u.display_name, COALESCE(u.is_named_account, FALSE) AS is_named_account
          FROM group_members gm
          INNER JOIN users u ON u.id = gm.user_id
          WHERE gm.group_id = ${groupId} AND gm.user_id = ${newOwnerId}
          LIMIT 1
        `;
        if (targetRows.length === 0) {
          res.status(404).json({ error: 'العضو المختار غير موجود في المجموعة.' });
          return;
        }

        await sql.transaction([
          sql`
            UPDATE group_members
            SET role = 'admin'
            WHERE group_id = ${groupId} AND user_id = ${req.user!.id}
          `,
          sql`
            UPDATE group_members
            SET role = 'owner'
            WHERE group_id = ${groupId} AND user_id = ${newOwnerId}
          `,
          sql`
            UPDATE threads
            SET group_owner_id = ${newOwnerId}
            WHERE id = ${groupId} AND COALESCE(is_group, FALSE) = TRUE
          `,
        ]);

        const actorLabel = resolveDisplayLabel({
          numioNumber: req.user!.numioNumber,
          displayName: req.user!.displayName,
          isNamedAccount: req.user!.isNamedAccount,
        });
        const newOwnerLabel = resolveDisplayLabel({
          numioNumber: String(targetRows[0].numio_number ?? ''),
          displayName: targetRows[0].display_name ? String(targetRows[0].display_name) : null,
          isNamedAccount: Boolean(targetRows[0].is_named_account),
        });

        const memberIds = await getGroupMemberIds(groupId);
        await insertAndBroadcastGroupSystemMessage({
          groupId,
          actorUserId: req.user!.id,
          actorNumioNumber: req.user!.numioNumber,
          text: `نقل ${actorLabel} ملكية المجموعة إلى ${newOwnerLabel}`,
          realtime,
          memberIds,
        });
        broadcastGroupUpdated(realtime, memberIds, groupId);

        const group = await fetchGroupDetailsForUser(groupId, req.user!.id);
        res.json({ group });
      } catch (err) {
        handleDbError(res, err, 'تعذر نقل ملكية المجموعة.');
      }
    }
  );

  // 10. Leave group (random ownership transfer when owner leaves)
  app.post('/api/groups/:groupId/leave', requireAuth, async (req: Request, res: Response) => {
    const groupId = String(req.params.groupId ?? '').trim();
    if (!groupId || groupId.length > 120) {
      res.status(400).json({ error: 'معرّف المجموعة غير صالح.' });
      return;
    }

    try {
      const result = await performLeaveGroup({
        groupId,
        userId: req.user!.id,
        userNumioNumber: req.user!.numioNumber,
        userDisplayName: req.user!.displayName,
        userIsNamedAccount: req.user!.isNamedAccount,
        realtime,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      handleDbError(res, err, 'تعذر مغادرة المجموعة.');
    }
  });

  // 11. Regenerate QR invite code (owner only)
  app.post(
    '/api/groups/:groupId/regenerate-invite',
    requireAuth,
    async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId ?? '').trim();
      try {
        const membership = await getGroupMembership(groupId, req.user!.id);
        if (!membership) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (membership.role !== 'owner') {
          res.status(403).json({ error: 'تحديث رمز الدعوة متاح للمشرف الأساسي فقط.' });
          return;
        }

        const sql = getSql();
        const inviteCode = generateGroupInviteCode();
        await sql`
          UPDATE threads
          SET group_invite_code = ${inviteCode}
          WHERE id = ${groupId} AND COALESCE(is_group, FALSE) = TRUE
        `;
        const memberIds = await getGroupMemberIds(groupId);
        broadcastGroupUpdated(realtime, memberIds, groupId);
        res.json({ ok: true, inviteCode });
      } catch (err) {
        handleDbError(res, err, 'تعذر تجديد رمز الدعوة.');
      }
    }
  );
}
