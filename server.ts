import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  createSession,
  hashPassword,
  hashToken,
  maskEmailAddress,
  normalizeNumioNumber,
  requireAuth,
  revokeOtherUserSessions,
  revokeSessionByHash,
  sendResetCodeEmail,
  timingSafeHashEquals,
  verifyPassword,
} from './server/auth.ts';
import {
  createAdminSession,
  getAdminSetupStatus,
  getEnvAdminPasscode,
  requireAdmin,
  revokeAdminSessionByHash,
  verifyAdminPasscode,
} from './server/admin.ts';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  verifyTotpCode,
} from './server/totp.ts';
import {
  buildSafeContentDisposition,
  validateIncomingAttachment,
} from './server/attachments.ts';
import { ensureSessionVaultReady } from './server/sessionVault.ts';
import {
  DatabaseConfigError,
  ensureSchema,
  generateUniqueNumioNumber,
  getAllowedPrefixes,
  getSql,
  isDatabaseConfigured,
  saveAllowedPrefixes,
  seedStarterThreadsForUser,
} from './server/db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_RESET_ATTEMPTS = 5;
const RESET_TTL_MINUTES = 10;

const MISSING_DB_MESSAGE =
  'لم يتم إعداد DATABASE_URL بعد. أضف رابط قاعدة بيانات Neon في Secrets ثم أعد المحاولة.';

const numioNumberSchema = z
  .string()
  .transform(normalizeNumioNumber)
  .refine((val) => /^\d{11}$/.test(val), 'رقم Numio يجب أن يتكون من 11 رقماً.');

const adminPasscodeSchema = z.object({
  passcode: z.string().min(6, 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.').max(128),
});

const adminPrefixesSchema = z.object({
  prefixes: z
    .array(z.string().trim().regex(/^\d{2}$/, 'كل خانة يجب أن تتكون من رقمين فقط (مثال: 01 أو 55).'))
    .min(1, 'يجب تحديد خانة واحدة مسموحة على الأقل.')
    .max(50, 'الحد الأقصى هو 50 خانة مسموحة.'),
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
  numioNumber: numioNumberSchema,
  password: z.string().min(1, 'يرجى إدخال كلمة المرور.').max(128),
  totpCode: z.string().max(16).optional(),
});

const totpCodeSchema = z.object({
  code: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^\d{6}$/.test(v), 'أدخل رمز المصادقة الثنائية المكون من 6 أرقام.'),
});

const lookupSchema = z.object({
  numioNumber: numioNumberSchema,
});

const resetPasswordSchema = z.object({
  numioNumber: numioNumberSchema,
  code: z
    .string()
    .transform((v) => v.replace(/\D/g, ''))
    .refine((v) => /^\d{6}$/.test(v), 'رمز التحقق يجب أن يتكون من 6 أرقام.'),
  newPassword: z
    .string()
    .min(6, 'كلمة المرور الجديدة يجب أن تتكون من 6 أحرف على الأقل.')
    .max(128),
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
  })
  .refine(
    (data) => Boolean(data.displayName || data.password || data.email),
    'يرجى إدخال قيمة واحدة على الأقل للتحديث.'
  );

const createContactSchema = z.object({
  numioNumber: numioNumberSchema,
  nickname: z.string().trim().max(50, 'الاسم طويل جداً.').optional(),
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
  const pgCode =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  if (pgCode === '23505') {
    res.status(409).json({ error: 'هذه البيانات مستخدمة مسبقاً لحساب آخر.' });
    return;
  }
  console.error('Database route error:', err instanceof Error ? err.name : 'UnknownError');
  res.status(500).json({ error: fallbackMessage });
}

interface ThreadRow {
  id: string;
  name: string;
  initials: string;
  avatar: string;
  subtitle: string;
  peer_numio_number: string | null;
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
  created_at: string | Date;
  attachment_id: string | null;
  att_kind: string | null;
  att_name: string | null;
  att_mime: string | null;
  att_size: number | null;
  att_duration: number | null;
}

async function fetchThreadsWithMessages(ownerUserId: string | null) {
  const sql = getSql();

  const threadRows = (
    ownerUserId === null
      ? await sql`
          SELECT id, name, initials, avatar, subtitle, peer_numio_number, sort_order
          FROM threads
          WHERE owner_user_id IS NULL
          ORDER BY sort_order ASC, created_at ASC
        `
      : await sql`
          SELECT t.id,
                 CASE
                   WHEN t.peer_numio_number IS NOT NULL THEN COALESCE(NULLIF(BTRIM(c.nickname), ''), t.peer_numio_number)
                   ELSE t.name
                 END AS name,
                 t.initials,
                 t.avatar,
                 t.subtitle,
                 t.peer_numio_number,
                 t.sort_order
          FROM threads t
          LEFT JOIN contacts c
            ON c.owner_user_id = t.owner_user_id
           AND t.peer_numio_number IS NOT NULL
           AND c.contact_numio_number = t.peer_numio_number
          WHERE t.owner_user_id = ${ownerUserId}
          ORDER BY t.sort_order ASC, t.created_at DESC
        `
  ) as ThreadRow[];

  if (threadRows.length === 0) {
    return [];
  }

  const threadIds = threadRows.map((row) => String(row.id));
  const messageRows = (await sql`
    SELECT m.id, m.thread_id, m.sender, m.body, m.is_read, m.created_at,
           m.attachment_id,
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
      createdAt: string;
      attachment: MessageAttachmentMeta | null;
    }>
  >();

  for (const row of messageRows) {
    const tid = String(row.thread_id);
    const list = messagesByThread.get(tid) ?? [];
    const createdAtDate =
      row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
    const attachment: MessageAttachmentMeta | null =
      row.attachment_id && row.att_kind && row.att_name && row.att_mime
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
      sender: row.sender === 'me' ? 'me' : 'them',
      text: String(row.body),
      time: formatMessageTime(createdAtDate),
      read: Boolean(row.is_read),
      createdAt: Number.isNaN(createdAtDate.getTime())
        ? new Date().toISOString()
        : createdAtDate.toISOString(),
      attachment,
    });
    messagesByThread.set(tid, list);
  }

  const mapped = threadRows.map((thread) => {
    const messages = messagesByThread.get(String(thread.id)) ?? [];
    const peerNum = thread.peer_numio_number ? String(thread.peer_numio_number) : null;
    const resolvedName = String(thread.name);
    const resolvedInitials =
      peerNum && resolvedName === peerNum
        ? 'N'
        : peerNum
          ? resolvedName.trim().slice(0, 1) || 'N'
          : String(thread.initials);
    return {
      id: String(thread.id),
      name: resolvedName,
      initials: resolvedInitials,
      avatar: String(thread.avatar),
      subtitle: String(thread.subtitle),
      peerNumioNumber: peerNum,
      messages,
      lastTs: messages.length > 0 ? new Date(messages[messages.length - 1].createdAt).getTime() : 0,
    };
  });

  if (ownerUserId !== null) {
    mapped.sort((a, b) => b.lastTs - a.lastTs);
  }

  return mapped.map(({ lastTs: _lastTs, ...rest }) => rest);
}

async function createApp() {
  if (isDatabaseConfigured()) {
    await ensureSessionVaultReady().catch((err) => {
      console.warn('Deferred session vault init:', err instanceof Error ? err.name : 'Error');
    });
  }

  const app = express();
  app.disable('x-powered-by');
  // Allow larger JSON body strictly for attachment upload route
  app.use('/api/threads/:threadId/attachments', express.json({ limit: '7mb' }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, databaseConfigured: isDatabaseConfigured() });
  });

  app.get('/api/preview/threads', async (_req: Request, res: Response) => {
    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }
    try {
      await ensureSchema();
      const threads = await fetchThreadsWithMessages(null);
      res.json({ threads });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل محادثات المعاينة.');
    }
  });

  // Generate a unique 11-digit Numio number using admin-configured allowed 2-digit prefixes
  app.get('/api/auth/generate-number', async (_req: Request, res: Response) => {
    try {
      const result = await generateUniqueNumioNumber();
      res.json(result);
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
      const allowedPrefixes = await getAllowedPrefixes();
      const prefix = numioNumber.slice(0, 2);
      if (!allowedPrefixes.includes(prefix)) {
        res.status(400).json({
          error: `بداية الرقم (${prefix}) غير ضمن الخانات المسموحة حالياً. اضغط "تغيير الرقم" لتوليد رقم مسموح.`,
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

      await seedStarterThreadsForUser(userId);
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
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled, totp_secret_encrypted
        FROM users
        WHERE numio_number = ${numioNumber}
        LIMIT 1
      `;

      if (rows.length === 0) {
        res.status(401).json({ error: 'الرقم أو كلمة المرور غير صحيحة.' });
        return;
      }

      const userRow = rows[0];
      if (!userRow.password_hash) {
        res.status(401).json({
          error: 'لم يتم تعيين كلمة مرور لهذا الرقم. يمكنك استخدام "نسيت كلمة المرور" إذا كان مربوطاً ببريد.',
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
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تسجيل الدخول حالياً.');
    }
  });

  // Forgot Password Step 1: check if number exists and whether an email is linked
  app.post('/api/auth/forgot/lookup', async (req: Request, res: Response) => {
    const parsed = lookupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رقم غير صالح.' });
      return;
    }

    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();

      const rows = await sql`
        SELECT email FROM users WHERE numio_number = ${parsed.data.numioNumber} LIMIT 1
      `;

      if (rows.length === 0) {
        res.status(404).json({
          found: false,
          hasEmail: false,
          error: 'هذا الرقم غير مسجل في Numio.',
        });
        return;
      }

      const email = rows[0].email ? String(rows[0].email) : null;
      if (!email) {
        res.json({
          found: true,
          hasEmail: false,
        });
        return;
      }

      res.json({
        found: true,
        hasEmail: true,
        maskedEmail: maskEmailAddress(email),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر التحقق من الرقم حالياً.');
    }
  });

  // Forgot Password Step 2: create hashed 6-digit code in DB & send via Resend if configured
  app.post('/api/auth/forgot/send-code', async (req: Request, res: Response) => {
    const parsed = lookupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'رقم غير صالح.' });
      return;
    }

    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    try {
      await ensureSchema();
      const sql = getSql();

      const rows = await sql`
        SELECT id, email FROM users WHERE numio_number = ${parsed.data.numioNumber} LIMIT 1
      `;

      if (rows.length === 0 || !rows[0].email) {
        res.status(400).json({
          error: 'هذا الرقم غير مربوط ببريد إلكتروني ولا يمكن استرداده.',
        });
        return;
      }

      const userId = String(rows[0].id);
      const email = String(rows[0].email);
      const code = crypto.randomInt(100_000, 1_000_000).toString();
      const codeHash = hashToken(code);
      const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000).toISOString();

      await sql`
        UPDATE password_reset_codes
        SET used_at = NOW()
        WHERE user_id = ${userId} AND used_at IS NULL
      `;

      await sql`
        INSERT INTO password_reset_codes (id, user_id, code_hash, expires_at)
        VALUES (${crypto.randomUUID()}, ${userId}, ${codeHash}, ${expiresAt})
      `;

      const delivered = await sendResetCodeEmail(email, parsed.data.numioNumber, code);

      res.json({
        ok: true,
        maskedEmail: maskEmailAddress(email),
        expiresInMinutes: RESET_TTL_MINUTES,
        deliveryConfigured: delivered,
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر إنشاء كود التحقق حالياً.');
    }
  });

  // Forgot Password Step 3: verify code & set new password
  app.post('/api/auth/forgot/reset', async (req: Request, res: Response) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات غير صالحة.' });
      return;
    }

    if (!isDatabaseConfigured()) {
      res.status(503).json({ error: MISSING_DB_MESSAGE });
      return;
    }

    const { numioNumber, code, newPassword } = parsed.data;

    try {
      await ensureSchema();
      const sql = getSql();

      const users = await sql`
        SELECT id FROM users WHERE numio_number = ${numioNumber} LIMIT 1
      `;
      if (users.length === 0) {
        res.status(400).json({ error: 'بيانات التحقق غير صحيحة.' });
        return;
      }

      const userId = String(users[0].id);
      const codes = await sql`
        SELECT id, code_hash, attempts
        FROM password_reset_codes
        WHERE user_id = ${userId}
          AND used_at IS NULL
          AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1
      `;

      if (codes.length === 0) {
        res.status(400).json({ error: 'انتهت صلاحية كود التحقق، اطلب كوداً جديداً.' });
        return;
      }

      const codeRow = codes[0];
      const attempts = Number(codeRow.attempts ?? 0);
      if (attempts >= MAX_RESET_ATTEMPTS) {
        await sql`
          UPDATE password_reset_codes SET used_at = NOW() WHERE id = ${String(codeRow.id)}
        `;
        res.status(429).json({ error: 'تجاوزت عدد المحاولات المسموح بها، اطلب كوداً جديداً.' });
        return;
      }

      const providedHash = hashToken(code);
      if (!timingSafeHashEquals(providedHash, String(codeRow.code_hash))) {
        await sql`
          UPDATE password_reset_codes
          SET attempts = attempts + 1
          WHERE id = ${String(codeRow.id)}
        `;
        res.status(400).json({ error: 'كود التحقق غير صحيح.' });
        return;
      }

      const newHash = await hashPassword(newPassword);
      await sql`UPDATE users SET password_hash = ${newHash} WHERE id = ${userId}`;
      await sql`UPDATE password_reset_codes SET used_at = NOW() WHERE id = ${String(codeRow.id)}`;
      await sql`DELETE FROM sessions WHERE user_id = ${userId}`;

      res.json({ ok: true });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث كلمة المرور حالياً.');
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

      if (parsed.data.displayName) {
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

      const updatedRows = await sql`
        SELECT id, numio_number, display_name, email, password_hash, totp_enabled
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
        SELECT id, numio_number, display_name, email, password_hash, totp_pending_secret_encrypted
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
        SELECT id, numio_number, display_name, email, password_hash, totp_secret_encrypted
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
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تعطيل المصادقة الثنائية حالياً.');
    }
  });

  // Contacts endpoints (authenticated, strictly scoped to owner_user_id)
  app.get('/api/contacts', requireAuth, async (req: Request, res: Response) => {
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT c.id, c.contact_numio_number, c.nickname, c.contact_user_id, c.created_at,
               u.id AS live_user_id
        FROM contacts c
        LEFT JOIN users u ON u.numio_number = c.contact_numio_number
        WHERE c.owner_user_id = ${req.user!.id}
        ORDER BY c.created_at DESC
      `;

      res.json({
        contacts: rows.map((row) => ({
          id: String(row.id),
          numioNumber: String(row.contact_numio_number),
          nickname: String(row.nickname),
          registered: Boolean(row.live_user_id || row.contact_user_id),
          createdAt: String(row.created_at),
        })),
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

    const { numioNumber, nickname } = parsed.data;
    if (numioNumber === req.user!.numioNumber) {
      res.status(400).json({ error: 'لا يمكنك إضافة رقمك الشخصي إلى جهات الاتصال.' });
      return;
    }

    try {
      const sql = getSql();
      const peerRows = await sql`
        SELECT id FROM users WHERE numio_number = ${numioNumber} LIMIT 1
      `;
      const peerId = peerRows[0]?.id ? String(peerRows[0].id) : null;
      const finalName = nickname && nickname.length > 0 ? nickname : numioNumber;

      const existing = await sql`
        SELECT id FROM contacts
        WHERE owner_user_id = ${req.user!.id} AND contact_numio_number = ${numioNumber}
        LIMIT 1
      `;
      if (existing.length > 0) {
        res.status(409).json({ error: 'هذا الرقم مضاف بالفعل إلى جهات اتصالك.' });
        return;
      }

      const id = crypto.randomUUID();
      const inserted = await sql`
        INSERT INTO contacts (id, owner_user_id, contact_user_id, contact_numio_number, nickname)
        VALUES (${id}, ${req.user!.id}, ${peerId}, ${numioNumber}, ${finalName})
        RETURNING id, contact_numio_number, nickname, created_at
      `;
      const row = inserted[0];

      res.status(201).json({
        contact: {
          id: String(row.id),
          numioNumber: String(row.contact_numio_number),
          nickname: String(row.nickname),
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
        SELECT c.id, c.contact_numio_number, c.nickname, u.id AS peer_id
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
      const nickname = String(contact.nickname);
      const peerId = contact.peer_id ? String(contact.peer_id) : null;
      const threadId = `${req.user!.id}-num-${peerNumber}`;
      const initials = nickname.trim().slice(0, 1) || 'N';

      await sql`
        INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
        VALUES (${threadId}, ${req.user!.id}, ${peerId}, ${peerNumber}, ${nickname}, ${initials}, '', ${peerNumber}, 0)
        ON CONFLICT (id) DO UPDATE
        SET name = EXCLUDED.name,
            initials = EXCLUDED.initials,
            peer_user_id = COALESCE(EXCLUDED.peer_user_id, threads.peer_user_id)
      `;

      res.json({ threadId });
    } catch (err) {
      handleDbError(res, err, 'تعذر فتح المحادثة.');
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
        const ownership = await sql`
          SELECT id, peer_user_id, peer_numio_number FROM threads
          WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `;

        if (ownership.length === 0) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
        }

        const msgId = crypto.randomUUID();
        const inserted = await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
          VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${parsed.data.text}, TRUE)
          RETURNING id, sender, body, is_read, created_at
        `;

        // Mirror message to registered peer's inbox thread when chatting via real Numio number
        const peerUserId = ownership[0].peer_user_id ? String(ownership[0].peer_user_id) : null;
        if (peerUserId && peerUserId !== req.user!.id) {
          const senderNumber = req.user!.numioNumber;
          const peerThreadId = `${peerUserId}-num-${senderNumber}`;
          await sql`
            INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
            VALUES (${peerThreadId}, ${peerUserId}, ${req.user!.id}, ${senderNumber}, ${senderNumber}, 'N', '', ${senderNumber}, 0)
            ON CONFLICT (id) DO NOTHING
          `;
          await sql`
            INSERT INTO messages (id, thread_id, user_id, sender, body, is_read)
            VALUES (${crypto.randomUUID()}, ${peerThreadId}, ${peerUserId}, 'them', ${parsed.data.text}, FALSE)
          `;
        }

        const row = inserted[0];
        res.status(201).json({
          message: {
            id: String(row.id),
            sender: 'me',
            text: String(row.body),
            time: formatMessageTime(row.created_at),
            read: Boolean(row.is_read),
            createdAt:
              row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
          },
        });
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
        const sql = getSql();
        const ownership = await sql`
          SELECT id, peer_user_id, peer_numio_number FROM threads
          WHERE id = ${threadId} AND owner_user_id = ${req.user!.id}
          LIMIT 1
        `;

        if (ownership.length === 0) {
          res.status(404).json({ error: 'المحادثة غير موجودة.' });
          return;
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
          VALUES (${msgId}, ${threadId}, ${req.user!.id}, 'me', ${captionText}, ${attachmentId}, TRUE)
          RETURNING id, sender, body, is_read, created_at
        `;

        // Mirror attachment message to registered peer's inbox thread
        if (validPeerId) {
          const senderNumber = req.user!.numioNumber;
          const peerThreadId = `${validPeerId}-num-${senderNumber}`;
          await sql`
            INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
            VALUES (${peerThreadId}, ${validPeerId}, ${req.user!.id}, ${senderNumber}, ${senderNumber}, 'N', '', ${senderNumber}, 0)
            ON CONFLICT (id) DO NOTHING
          `;
          await sql`
            INSERT INTO messages (id, thread_id, user_id, sender, body, attachment_id, is_read)
            VALUES (${crypto.randomUUID()}, ${peerThreadId}, ${validPeerId}, 'them', ${captionText}, ${attachmentId}, FALSE)
          `;
        }

        const row = inserted[0];
        res.status(201).json({
          message: {
            id: String(row.id),
            sender: 'me',
            text: String(row.body),
            time: formatMessageTime(row.created_at),
            read: Boolean(row.is_read),
            createdAt:
              row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
            attachment: {
              id: attachmentId,
              kind: att.kind,
              name: att.fileName,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              durationSec: att.durationSec,
              url: `/api/attachments/${attachmentId}`,
            },
          },
        });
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
        SELECT kind, original_name, mime_type, content_base64
        FROM message_attachments
        WHERE id = ${attachmentId}
          AND (owner_user_id = ${req.user!.id} OR peer_user_id = ${req.user!.id})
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

  // Admin dashboard endpoints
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

  app.get('/api/admin/overview', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const sql = getSql();
      const allowedPrefixes = await getAllowedPrefixes();
      const [userStatsRows, msgCountRows, contactCountRows, recentUsers] = await Promise.all([
        sql`
          SELECT
            COUNT(*)::int AS total_users,
            COUNT(*) FILTER (WHERE email IS NOT NULL)::int AS with_email,
            COUNT(*) FILTER (WHERE password_hash IS NOT NULL)::int AS with_password
          FROM users
        `,
        sql`SELECT COUNT(*)::int AS total_messages FROM messages`,
        sql`SELECT COUNT(*)::int AS total_contacts FROM contacts`,
        sql`
          SELECT id, numio_number, display_name,
                 (email IS NOT NULL) AS has_email,
                 (password_hash IS NOT NULL) AS has_password,
                 created_at
          FROM users
          ORDER BY created_at DESC
          LIMIT 25
        `,
      ]);

      const uStats = userStatsRows[0] ?? {};
      res.json({
        allowedPrefixes,
        stats: {
          totalUsers: Number(uStats.total_users ?? 0),
          usersWithEmail: Number(uStats.with_email ?? 0),
          usersWithPassword: Number(uStats.with_password ?? 0),
          totalMessages: Number(msgCountRows[0]?.total_messages ?? 0),
          totalContacts: Number(contactCountRows[0]?.total_contacts ?? 0),
        },
        recentUsers: recentUsers.map((row) => ({
          id: String(row.id),
          numioNumber: String(row.numio_number ?? ''),
          displayName: String(row.display_name ?? ''),
          hasEmail: Boolean(row.has_email),
          hasPassword: Boolean(row.has_password),
          createdAt: String(row.created_at),
        })),
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحميل بيانات لوحة التحكم.');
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
      res.json({ allowedPrefixes });
    } catch (err) {
      handleDbError(res, err, 'تعذر حفظ الخانات المسموحة.');
    }
  });

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'المسار غير موجود.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Numio server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start Numio server:', err instanceof Error ? err.message : err);
  process.exit(1);
});
