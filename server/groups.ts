import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { normalizeNumioNumber, requireAuth } from './auth.ts';
import {
  DatabaseConfigError,
  MISSING_STORAGE_CONFIG_MESSAGE,
  ensureSchema,
  formatDatabaseError,
  getStorageManager,
} from './db.ts';
import type { RealtimeHub } from './realtimeTypes.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
import {
  fetchUsersMapByIds,
  fetchUsersMapByNumbers,
  findThreadById,
  findUserByNumioNumber,
} from './storageRepo.ts';

export type GroupRole = 'owner' | 'admin' | 'member';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVITE_CODE_REGEX = /^[A-Za-z0-9_-]{6,64}$/;
const CUSTOM_GROUP_CODE_REGEX = /^[A-Z0-9](?:[A-Z0-9-]{4,30})[A-Z0-9]$/;
const GROUP_CODE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function normalizeGroupInviteInput(raw: string): { raw: string; upper: string } {
  const cleaned = raw
    .trim()
    .replace(/^(?:(?:salmy|numio):\/\/group\/|(?:salmy|numio)-group:|(?:salmy|numio):group:)/i, '')
    .trim();
  return { raw: cleaned, upper: cleaned.toUpperCase() };
}

function normalizeCustomGroupCode(raw: string): string {
  return normalizeGroupInviteInput(raw).upper.replace(/\s+/g, '');
}

const createGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'اسم المجموعة يجب أن يتكون من حرفين على الأقل.')
    .max(60, 'اسم المجموعة طويل جداً.'),
  description: z.string().trim().max(240, 'الوصف طويل جداً.').optional(),
  inviteCode: z.string().trim().max(80).optional(),
  memberNumbers: z.array(z.string().trim().max(24)).max(100).optional(),
});

const regenerateInviteSchema = z.object({
  inviteCode: z.string().trim().max(80).optional(),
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
    .refine((v) => /^\d{1,20}$/.test(v), 'أدخل رقم Salmy صحيحاً.'),
});

const updateMemberRoleSchema = z.object({
  role: z.enum(['admin', 'member']),
});

const transferOwnershipSchema = z.object({
  newOwnerUserId: z.string().trim().refine((v) => UUID_REGEX.test(v), 'معرّف العضو غير صالح.'),
});

export function generateGroupInviteCode(): string {
  let digits = '';
  for (let i = 0; i < 7; i += 1) {
    digits += String(crypto.randomInt(0, 10));
  }
  let letters = '';
  for (let i = 0; i < 3; i += 1) {
    letters += GROUP_CODE_LETTERS[crypto.randomInt(0, GROUP_CODE_LETTERS.length)];
  }
  return `S-GR${digits}${letters}`;
}

async function isGroupInviteCodeTaken(code: string, excludeGroupId?: string): Promise<boolean> {
  const upper = code.toUpperCase();
  const { results } = await getStorageManager().queryAll(
    'site_data',
    (sql) => sql`
      SELECT id FROM threads
      WHERE COALESCE(is_group, FALSE) = TRUE
        AND UPPER(group_invite_code) = ${upper}
      LIMIT 1
    `,
    { strict: true }
  );
  for (const r of results) {
    for (const row of r.value) {
      if (!excludeGroupId || String(row.id) !== excludeGroupId) {
        return true;
      }
    }
  }
  return false;
}

async function generateUniqueGroupInviteCode(): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateGroupInviteCode();
    if (!(await isGroupInviteCodeTaken(candidate))) {
      return candidate;
    }
  }
  throw new Error('تعذر توليد كود مجموعة فريد، يرجى المحاولة مرة أخرى.');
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
    res.status(503).json({ error: err.message || MISSING_STORAGE_CONFIG_MESSAGE });
    return;
  }
  if (err instanceof ShardUnavailableError) {
    res.status(503).json({ error: err.message });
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

async function resolveGroupNodeId(groupId: string): Promise<string | null> {
  const found = await findThreadById(groupId);
  if (!found || !found.row.is_group) return null;
  return found.nodeId;
}

export async function getGroupMemberIds(groupId: string): Promise<string[]> {
  await ensureSchema();
  const nodeId = await resolveGroupNodeId(groupId);
  if (!nodeId) return [];
  const rows = await getStorageManager().executeOnNode('site_data', nodeId, 'read', (sql) => sql`
    SELECT user_id FROM group_members WHERE group_id = ${groupId}
  `);
  return rows.map((r) => String(r.user_id));
}

export async function getGroupMembership(
  groupId: string,
  userId: string
): Promise<{ role: GroupRole; name: string; ownerId: string | null } | null> {
  await ensureSchema();
  const found = await findThreadById(groupId);
  if (!found || !found.row.is_group) return null;
  const rows = await getStorageManager().executeOnNode(
    'site_data',
    found.nodeId,
    'read',
    (sql) => sql`
      SELECT role FROM group_members
      WHERE group_id = ${groupId} AND user_id = ${userId}
      LIMIT 1
    `
  );
  if (rows.length === 0) return null;
  const rawRole = String(rows[0].role);
  const role: GroupRole = rawRole === 'owner' || rawRole === 'admin' ? rawRole : 'member';
  return {
    role,
    name: String(found.row.name ?? ''),
    ownerId: found.row.group_owner_id ? String(found.row.group_owner_id) : null,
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
  await ensureSchema();
  const nodeId = await resolveGroupNodeId(params.groupId);
  if (!nodeId) return;
  const msgId = crypto.randomUUID();
  const inserted = await getStorageManager().executeOnNode(
    'site_data',
    nodeId,
    'write',
    (sql) => sql`
      INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
      VALUES (${msgId}, ${params.groupId}, ${params.actorUserId}, ${params.actorUserId}, 'them', ${params.text}, TRUE, TRUE)
      RETURNING id, body, created_at
    `
  );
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

export async function performLeaveGroup(params: {
  groupId: string;
  userId: string;
  userNumioNumber: string;
  userDisplayName: string;
  userIsNamedAccount?: boolean;
  realtime: RealtimeHub;
}): Promise<
  | {
      ok: true;
      groupDeleted: boolean;
      newOwnerUserId: string | null;
      newOwnerLabel: string | null;
    }
  | { ok: false; status: number; error: string }
> {
  await ensureSchema();
  const storage = getStorageManager();
  const found = await findThreadById(params.groupId);
  if (!found || !found.row.is_group) {
    return { ok: false, status: 404, error: 'المجموعة غير موجودة أو لست عضواً فيها.' };
  }
  const nodeId = found.nodeId;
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
    await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
      DELETE FROM group_members
      WHERE group_id = ${params.groupId} AND user_id = ${params.userId}
    `);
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

  const remainingRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
    SELECT user_id FROM group_members
    WHERE group_id = ${params.groupId} AND user_id <> ${params.userId}
  `);

  if (remainingRows.length === 0) {
    await storage.executeOnNode('site_data', nodeId, 'write', (sql) =>
      sql.transaction([
        sql`DELETE FROM group_members WHERE group_id = ${params.groupId}`,
        sql`DELETE FROM messages WHERE thread_id = ${params.groupId}`,
        sql`DELETE FROM threads WHERE id = ${params.groupId} AND COALESCE(is_group, FALSE) = TRUE`,
      ])
    );
    await storage.getRegistry().markDeleted('site_data', 'group', params.groupId).catch(() => {});
    params.realtime.broadcastThreadDeleted({ userId: params.userId, threadId: params.groupId });
    return { ok: true, groupDeleted: true, newOwnerUserId: null, newOwnerLabel: null };
  }

  const chosenIndex = crypto.randomInt(0, remainingRows.length);
  const newOwnerId = String(remainingRows[chosenIndex].user_id);
  const usersMap = await fetchUsersMapByIds([newOwnerId]);
  const chosenUser = usersMap.get(newOwnerId);
  const newOwnerNum = chosenUser ? String(chosenUser.numio_number ?? '') : '';
  const newOwnerLabel = resolveDisplayLabel({
    numioNumber: newOwnerNum,
    displayName: chosenUser?.display_name ? String(chosenUser.display_name) : null,
    isNamedAccount: Boolean(chosenUser?.is_named_account),
  });

  await storage.executeOnNode('site_data', nodeId, 'write', (sql) =>
    sql.transaction([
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
    ])
  );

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
  await ensureSchema();
  const storage = getStorageManager();
  const found = await findThreadById(groupId);
  if (!found || !found.row.is_group) return null;
  const g = found.row;
  const nodeId = found.nodeId;

  const memberRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
    SELECT user_id, role, joined_at
    FROM group_members
    WHERE group_id = ${groupId}
    ORDER BY
      CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
      joined_at ASC
  `);

  const viewerMember = memberRows.find((m) => String(m.user_id) === viewerUserId);
  if (!viewerMember) return null;

  const memberUserIds = memberRows.map((m) => String(m.user_id));
  const usersMap = await fetchUsersMapByIds(memberUserIds);

  // Fetch viewer's contact nicknames across shards
  const { results: contactResults } = await storage.queryAll(
    'site_data',
    (sql) => sql`
      SELECT contact_numio_number, nickname
      FROM contacts
      WHERE owner_user_id = ${viewerUserId}
    `,
    { strict: false }
  );
  const nicknameByNum = new Map<string, string>();
  for (const cr of contactResults) {
    for (const c of cr.value) {
      if (c.contact_numio_number && c.nickname) {
        nicknameByNum.set(String(c.contact_numio_number), String(c.nickname));
      }
    }
  }

  const members = memberRows.map((m) => {
    const uid = String(m.user_id);
    const u = usersMap.get(uid);
    const numioNumber = u ? String(u.numio_number ?? '') : '';
    const isNamedAccount = Boolean(u?.is_named_account);
    const label = resolveDisplayLabel({
      numioNumber,
      displayName: u?.display_name ? String(u.display_name) : null,
      isNamedAccount,
      nickname: numioNumber ? nicknameByNum.get(numioNumber) ?? null : null,
    });
    const rawRole = String(m.role);
    const role: GroupRole = rawRole === 'owner' || rawRole === 'admin' ? rawRole : 'member';
    return {
      userId: uid,
      numioNumber,
      label,
      isNamedAccount,
      isVerified: Boolean(u?.is_verified),
      role,
      joinedAt: m.joined_at instanceof Date ? m.joined_at.toISOString() : String(m.joined_at),
    };
  });

  const rawMyRole = String(viewerMember.role);
  const myRole: GroupRole =
    rawMyRole === 'owner' || rawMyRole === 'admin' ? rawMyRole : 'member';

  return {
    id: String(g.id),
    name: String(g.name),
    initials: String(g.initials || getGroupInitials(String(g.name))),
    description: String(g.group_description ?? ''),
    inviteCode: String(g.group_invite_code ?? ''),
    ownerId: g.group_owner_id ? String(g.group_owner_id) : null,
    myRole,
    memberCount: members.length,
    members,
  };
}

export function registerGroupRoutes(app: Express, realtime: RealtimeHub): void {
  // 1. Create a new unified group (sharded horizontally via StorageManager)
  app.post('/api/groups', requireAuth, async (req: Request, res: Response) => {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات المجموعة غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const creatorId = req.user!.id;
      const creatorNum = req.user!.numioNumber;
      const name = parsed.data.name;
      const description = (parsed.data.description ?? '').trim();
      const initials = getGroupInitials(name);
      const groupId = `grp-${crypto.randomUUID()}`;
      const requestedCodeRaw = parsed.data.inviteCode ? normalizeCustomGroupCode(parsed.data.inviteCode) : '';
      let inviteCode: string;
      if (requestedCodeRaw) {
        if (!CUSTOM_GROUP_CODE_REGEX.test(requestedCodeRaw)) {
          res.status(400).json({
            error: 'كود المجموعة يجب أن يكون من 6 إلى 32 خانة (أحرف إنجليزية وأرقام وشرطة - فقط، مثال: S-GR0001777HHJ).',
          });
          return;
        }
        if (await isGroupInviteCodeTaken(requestedCodeRaw)) {
          res.status(409).json({ error: 'هذا الكود مستخدم بالفعل لمجموعة أخرى، اختر كوداً مختلفاً.' });
          return;
        }
        inviteCode = requestedCodeRaw;
      } else {
        inviteCode = await generateUniqueGroupInviteCode();
      }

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
        const usersByNum = await fetchUsersMapByNumbers(cleanNumbers);
        for (const num of cleanNumbers) {
          const u = usersByNum.get(num);
          if (u && !u.is_banned) {
            matchedUsers.push({ id: String(u.id), numio_number: String(u.numio_number) });
          } else {
            skippedNumbers.push(num);
          }
        }
      }

      const creatorLabel = resolveDisplayLabel({
        numioNumber: creatorNum,
        displayName: req.user!.displayName,
        isNamedAccount: req.user!.isNamedAccount,
      });

      const sysMsgId = crypto.randomUUID();
      const sysBody = `أنشأ ${creatorLabel} المجموعة "${name}"`;

      await storage.write({
        poolGroup: 'site_data',
        entityType: 'group',
        recordId: groupId,
        idempotencyKey: `group-create:${groupId}`,
        payloadSizeBytes: Buffer.byteLength(name + description, 'utf8'),
        writeFn: async ({ client }) => {
          if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
          const txOps = [
            client`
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
            client`
              INSERT INTO group_members (group_id, user_id, role, last_read_at)
              VALUES (${groupId}, ${creatorId}, 'owner', NOW())
            `,
            ...matchedUsers
              .filter((u) => u.id !== creatorId)
              .map(
                (u) => client`
                  INSERT INTO group_members (group_id, user_id, role, last_read_at)
                  VALUES (${groupId}, ${u.id}, 'member', NOW())
                  ON CONFLICT (group_id, user_id) DO NOTHING
                `
              ),
            client`
              INSERT INTO messages (id, thread_id, user_id, sender_user_id, sender, body, is_read, is_system)
              VALUES (${sysMsgId}, ${groupId}, ${creatorId}, ${creatorId}, 'them', ${sysBody}, TRUE, TRUE)
            `,
          ];
          await client.transaction(txOps);
          return groupId;
        },
      });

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

  // 2. Preview group metadata by invite code or QR (STRICTLY NO MESSAGES)
  app.get('/api/groups/invite/:code', requireAuth, async (req: Request, res: Response) => {
    const { raw: codeRaw, upper: codeUpper } = normalizeGroupInviteInput(String(req.params.code ?? ''));
    if (!INVITE_CODE_REGEX.test(codeRaw)) {
      res.status(400).json({ error: 'كود دعوة المجموعة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, name, initials, COALESCE(group_description, '') AS description,
                 group_invite_code, group_owner_id,
                 (SELECT COUNT(*)::int FROM group_members gm WHERE gm.group_id = threads.id) AS member_count,
                 (SELECT gm2.role FROM group_members gm2 WHERE gm2.group_id = threads.id AND gm2.user_id = ${req.user!.id} LIMIT 1) AS my_role
          FROM threads
          WHERE COALESCE(is_group, FALSE) = TRUE
            AND (group_invite_code = ${codeRaw} OR UPPER(group_invite_code) = ${codeUpper})
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = results.find((r) => r.value.length > 0);
      if (!hit) {
        res.status(404).json({ error: 'لم يتم العثور على مجموعة مطابقة لهذا الرمز.' });
        return;
      }

      const r = hit.value[0];
      const ownerId = r.group_owner_id ? String(r.group_owner_id) : null;
      const usersMap = ownerId ? await fetchUsersMapByIds([ownerId]) : new Map();
      const owner = ownerId ? usersMap.get(ownerId) : undefined;
      const ownerNum = owner?.numio_number ? String(owner.numio_number) : '';

      let ownerNickname: string | null = null;
      if (ownerNum) {
        const { results: nickRes } = await storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT nickname FROM contacts
            WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${ownerNum}
            LIMIT 1
          `,
          { strict: false }
        );
        const nr = nickRes.find((x) => x.value.length > 0)?.value[0];
        ownerNickname = nr?.nickname ? String(nr.nickname) : null;
      }

      const ownerLabel = resolveDisplayLabel({
        numioNumber: ownerNum,
        displayName: owner?.display_name ? String(owner.display_name) : null,
        isNamedAccount: Boolean(owner?.is_named_account),
        nickname: ownerNickname,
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
          inviteCode: String(r.group_invite_code ?? codeRaw),
          memberCount: Number(r.member_count ?? 0),
          ownerLabel,
          ownerNumioNumber: ownerNum || null,
          ownerIsVerified: Boolean(owner?.is_verified),
          isMember: myRole !== null,
          myRole,
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر جلب تفاصيل المجموعة.');
    }
  });

  // 3. Join group via invite code or QR
  app.post('/api/groups/invite/:code/join', requireAuth, async (req: Request, res: Response) => {
    const { raw: codeRaw, upper: codeUpper } = normalizeGroupInviteInput(String(req.params.code ?? ''));
    if (!INVITE_CODE_REGEX.test(codeRaw)) {
      res.status(400).json({ error: 'كود دعوة المجموعة غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const userId = req.user!.id;
      const { results } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT id, name FROM threads
          WHERE COALESCE(is_group, FALSE) = TRUE
            AND (group_invite_code = ${codeRaw} OR UPPER(group_invite_code) = ${codeUpper})
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = results.find((r) => r.value.length > 0);
      if (!hit) {
        res.status(404).json({ error: 'لم يتم العثور على مجموعة مطابقة لهذا الرمز.' });
        return;
      }

      const groupId = String(hit.value[0].id);
      const nodeId = hit.nodeId;
      const existing = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
        SELECT role FROM group_members
        WHERE group_id = ${groupId} AND user_id = ${userId}
        LIMIT 1
      `);
      if (existing.length > 0) {
        res.json({ ok: true, alreadyMember: true, groupId });
        return;
      }

      await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
        INSERT INTO group_members (group_id, user_id, role, last_read_at)
        VALUES (${groupId}, ${userId}, 'member', NOW())
        ON CONFLICT (group_id, user_id) DO NOTHING
      `);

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
        text: `انضم ${joinerLabel} إلى المجموعة عبر كود الدعوة`,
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

      const nodeId = await resolveGroupNodeId(groupId);
      if (!nodeId) {
        res.status(404).json({ error: 'المجموعة غير موجودة.' });
        return;
      }
      const nextName = parsed.data.name ?? membership.name;
      const nextInitials = getGroupInitials(nextName);
      await getStorageManager().executeOnNode('site_data', nodeId, 'write', (sql) =>
        parsed.data.description !== undefined
          ? sql`
              UPDATE threads
              SET name = ${nextName},
                  initials = ${nextInitials},
                  group_description = ${parsed.data.description}
              WHERE id = ${groupId}
            `
          : sql`
              UPDATE threads
              SET name = ${nextName},
                  initials = ${nextInitials}
              WHERE id = ${groupId}
            `
      );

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

  // 6. Add a member by Salmy number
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

      const nodeId = await resolveGroupNodeId(groupId);
      if (!nodeId) {
        res.status(404).json({ error: 'المجموعة غير موجودة.' });
        return;
      }

      const targetFound = await findUserByNumioNumber(parsed.data.numioNumber);
      if (!targetFound || targetFound.row.is_banned) {
        res.status(404).json({ error: 'لم يتم العثور على مستخدم مسجل بهذا الرقم.' });
        return;
      }

      const target = targetFound.row;
      const targetId = String(target.id);
      const targetNum = String(target.numio_number);

      const storage = getStorageManager();
      const exists = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
        SELECT 1 FROM group_members WHERE group_id = ${groupId} AND user_id = ${targetId} LIMIT 1
      `);
      if (exists.length > 0) {
        res.status(409).json({ error: 'هذا المستخدم عضو في المجموعة بالفعل.' });
        return;
      }

      await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
        INSERT INTO group_members (group_id, user_id, role, last_read_at)
        VALUES (${groupId}, ${targetId}, 'member', NOW())
      `);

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

        const nodeId = await resolveGroupNodeId(groupId);
        if (!nodeId) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        const storage = getStorageManager();
        const targetRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
          SELECT role FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
          LIMIT 1
        `);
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

        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          DELETE FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
        `);

        const usersMap = await fetchUsersMapByIds([targetUserId]);
        const targetUser = usersMap.get(targetUserId);
        const actorLabel = resolveDisplayLabel({
          numioNumber: req.user!.numioNumber,
          displayName: req.user!.displayName,
          isNamedAccount: req.user!.isNamedAccount,
        });
        const targetLabel = resolveDisplayLabel({
          numioNumber: String(targetUser?.numio_number ?? ''),
          displayName: targetUser?.display_name ? String(targetUser.display_name) : null,
          isNamedAccount: Boolean(targetUser?.is_named_account),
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

  // 8. Assign / revoke admin role (STRICTLY primary admin only)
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

        const nodeId = await resolveGroupNodeId(groupId);
        if (!nodeId) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        const storage = getStorageManager();
        const targetRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
          SELECT role FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
          LIMIT 1
        `);
        if (targetRows.length === 0) {
          res.status(404).json({ error: 'العضو غير موجود في المجموعة.' });
          return;
        }
        if (String(targetRows[0].role) === 'owner') {
          res.status(403).json({ error: 'المشرف الأساسي محمي ولا يمكن تغيير صلاحيته.' });
          return;
        }

        const nextRole = parsed.data.role;
        await storage.executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE group_members
          SET role = ${nextRole}
          WHERE group_id = ${groupId} AND user_id = ${targetUserId}
        `);

        const usersMap = await fetchUsersMapByIds([targetUserId]);
        const targetUser = usersMap.get(targetUserId);
        const targetLabel = resolveDisplayLabel({
          numioNumber: String(targetUser?.numio_number ?? ''),
          displayName: targetUser?.display_name ? String(targetUser.display_name) : null,
          isNamedAccount: Boolean(targetUser?.is_named_account),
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

  // 9. Voluntary transfer of primary ownership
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

        const nodeId = await resolveGroupNodeId(groupId);
        if (!nodeId) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        const storage = getStorageManager();
        const targetRows = await storage.executeOnNode('site_data', nodeId, 'read', (sql) => sql`
          SELECT user_id FROM group_members
          WHERE group_id = ${groupId} AND user_id = ${newOwnerId}
          LIMIT 1
        `);
        if (targetRows.length === 0) {
          res.status(404).json({ error: 'العضو المختار غير موجود في المجموعة.' });
          return;
        }

        await storage.executeOnNode('site_data', nodeId, 'write', (sql) =>
          sql.transaction([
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
          ])
        );

        const usersMap = await fetchUsersMapByIds([newOwnerId]);
        const targetUser = usersMap.get(newOwnerId);
        const actorLabel = resolveDisplayLabel({
          numioNumber: req.user!.numioNumber,
          displayName: req.user!.displayName,
          isNamedAccount: req.user!.isNamedAccount,
        });
        const newOwnerLabel = resolveDisplayLabel({
          numioNumber: String(targetUser?.numio_number ?? ''),
          displayName: targetUser?.display_name ? String(targetUser.display_name) : null,
          isNamedAccount: Boolean(targetUser?.is_named_account),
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

  // 10. Leave group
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

  // 11. Regenerate or customize group invite code / QR (owner only)
  app.post(
    '/api/groups/:groupId/regenerate-invite',
    requireAuth,
    async (req: Request, res: Response) => {
      const groupId = String(req.params.groupId ?? '').trim();
      if (!groupId || groupId.length > 120) {
        res.status(400).json({ error: 'معرّف المجموعة غير صالح.' });
        return;
      }
      const parsed = regenerateInviteSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'كود المجموعة غير صالح.' });
        return;
      }

      try {
        const membership = await getGroupMembership(groupId, req.user!.id);
        if (!membership) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }
        if (membership.role !== 'owner') {
          res.status(403).json({ error: 'تحديث كود الدعوة متاح للمشرف الأساسي فقط.' });
          return;
        }

        const nodeId = await resolveGroupNodeId(groupId);
        if (!nodeId) {
          res.status(404).json({ error: 'المجموعة غير موجودة.' });
          return;
        }

        const requestedCodeRaw = parsed.data.inviteCode
          ? normalizeCustomGroupCode(parsed.data.inviteCode)
          : '';
        let inviteCode: string;
        if (requestedCodeRaw) {
          if (!CUSTOM_GROUP_CODE_REGEX.test(requestedCodeRaw)) {
            res.status(400).json({
              error: 'كود المجموعة يجب أن يكون من 6 إلى 32 خانة (أحرف إنجليزية وأرقام وشرطة - فقط، مثال: S-GR0001777HHJ).',
            });
            return;
          }
          if (await isGroupInviteCodeTaken(requestedCodeRaw, groupId)) {
            res.status(409).json({ error: 'هذا الكود مستخدم بالفعل لمجموعة أخرى، اختر كوداً مختلفاً.' });
            return;
          }
          inviteCode = requestedCodeRaw;
        } else {
          inviteCode = await generateUniqueGroupInviteCode();
        }

        await getStorageManager().executeOnNode('site_data', nodeId, 'write', (sql) => sql`
          UPDATE threads
          SET group_invite_code = ${inviteCode}
          WHERE id = ${groupId} AND COALESCE(is_group, FALSE) = TRUE
        `);
        const memberIds = await getGroupMemberIds(groupId);
        broadcastGroupUpdated(realtime, memberIds, groupId);
        res.json({ ok: true, inviteCode });
      } catch (err) {
        handleDbError(res, err, 'تعذر تحديث كود الدعوة.');
      }
    }
  );
}
