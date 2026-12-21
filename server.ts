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
  sendResetCodeEmail,
  timingSafeHashEquals,
  verifyPassword,
} from './server/auth.ts';
import {
  DatabaseConfigError,
  ensureSchema,
  generateUniqueNumioNumber,
  getSql,
  isDatabaseConfigured,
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
  .refine((val) => /^011\d{8}$/.test(val), 'رقم Numio يجب أن يتكون من 11 رقماً ويبدأ بـ 011.');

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
  .refine((data) => Boolean(data.password || data.email), 'يرجى إدخال قيمة واحدة على الأقل للتحديث.');

const createMessageSchema = z.object({
  text: z.string().trim().min(1, 'لا يمكن إرسال رسالة فارغة.').max(1000, 'الرسالة طويلة جداً.'),
});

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
  sort_order: number;
}

interface MessageRow {
  id: string;
  thread_id: string;
  sender: string;
  body: string;
  is_read: boolean;
  created_at: string | Date;
}

async function fetchThreadsWithMessages(ownerUserId: string | null) {
  const sql = getSql();

  const threadRows = (
    ownerUserId === null
      ? await sql`
          SELECT id, name, initials, avatar, subtitle, sort_order
          FROM threads
          WHERE owner_user_id IS NULL
          ORDER BY sort_order ASC, created_at ASC
        `
      : await sql`
          SELECT id, name, initials, avatar, subtitle, sort_order
          FROM threads
          WHERE owner_user_id = ${ownerUserId}
          ORDER BY sort_order ASC, created_at ASC
        `
  ) as ThreadRow[];

  if (threadRows.length === 0) {
    return [];
  }

  const threadIds = threadRows.map((row) => String(row.id));
  const messageRows = (await sql`
    SELECT id, thread_id, sender, body, is_read, created_at
    FROM messages
    WHERE thread_id = ANY(${threadIds}::text[])
    ORDER BY created_at ASC
  `) as MessageRow[];

  const messagesByThread = new Map<
    string,
    Array<{ id: string; sender: 'me' | 'them'; text: string; time: string; read: boolean }>
  >();

  for (const row of messageRows) {
    const tid = String(row.thread_id);
    const list = messagesByThread.get(tid) ?? [];
    list.push({
      id: String(row.id),
      sender: row.sender === 'me' ? 'me' : 'them',
      text: String(row.body),
      time: formatMessageTime(row.created_at),
      read: Boolean(row.is_read),
    });
    messagesByThread.set(tid, list);
  }

  return threadRows.map((thread) => ({
    id: String(thread.id),
    name: String(thread.name),
    initials: String(thread.initials),
    avatar: String(thread.avatar),
    subtitle: String(thread.subtitle),
    messages: messagesByThread.get(String(thread.id)) ?? [],
  }));
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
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

  // Generate a unique 11-digit Numio number (e.g. 01188265411)
  app.get('/api/auth/generate-number', async (_req: Request, res: Response) => {
    try {
      const numioNumber = await generateUniqueNumioNumber();
      res.json({
        numioNumber,
        verifiedUnique: isDatabaseConfigured(),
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
      const displayName = `Numio ${numioNumber.slice(-4)}`;

      await sql`
        INSERT INTO users (id, numio_number, display_name, email, password_hash)
        VALUES (${userId}, ${numioNumber}, ${displayName}, ${normalizedEmail}, ${passwordHash})
      `;

      await seedStarterThreadsForUser(userId);
      const token = await createSession(userId);

      res.status(201).json({
        token,
        user: {
          id: userId,
          numioNumber,
          displayName,
          email: normalizedEmail,
          hasPassword: Boolean(passwordHash),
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
        SELECT id, numio_number, display_name, email, password_hash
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
      const token = await createSession(userId);

      res.json({
        token,
        user: {
          id: userId,
          numioNumber: String(userRow.numio_number),
          displayName: String(userRow.display_name),
          email: userRow.email ? String(userRow.email) : null,
          hasPassword: true,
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
      }

      const updatedRows = await sql`
        SELECT id, numio_number, display_name, email, password_hash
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
        },
      });
    } catch (err) {
      handleDbError(res, err, 'تعذر تحديث بيانات الحساب.');
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req: Request, res: Response) => {
    try {
      const sql = getSql();
      if (req.sessionTokenHash) {
        await sql`DELETE FROM sessions WHERE token_hash = ${req.sessionTokenHash}`;
      }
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
          SELECT id FROM threads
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

        const row = inserted[0];
        res.status(201).json({
          message: {
            id: String(row.id),
            sender: 'me',
            text: String(row.body),
            time: formatMessageTime(row.created_at),
            read: Boolean(row.is_read),
          },
        });
      } catch (err) {
        handleDbError(res, err, 'تعذر حفظ الرسالة.');
      }
    }
  );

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
