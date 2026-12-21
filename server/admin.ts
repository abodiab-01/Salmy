import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { extractBearerToken, hashToken, timingSafeHashEquals, verifyPassword } from './auth.ts';
import { DatabaseConfigError, ensureSchema, getSql, isDatabaseConfigured } from './db.ts';

const ADMIN_SESSION_TTL_HOURS = 12;

declare global {
  namespace Express {
    interface Request {
      adminSessionTokenHash?: string;
    }
  }
}

export function getEnvAdminPasscode(): string | null {
  const val = process.env.ADMIN_PASSCODE?.trim();
  return val && val.length > 0 ? val : null;
}

export async function getAdminSetupStatus(): Promise<{
  configured: boolean;
  source: 'env' | 'database' | 'none';
}> {
  if (getEnvAdminPasscode()) {
    return { configured: true, source: 'env' };
  }
  if (!isDatabaseConfigured()) {
    return { configured: false, source: 'none' };
  }
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`SELECT 1 FROM admin_credentials WHERE id = 1 LIMIT 1`;
  if (rows.length > 0) {
    return { configured: true, source: 'database' };
  }
  return { configured: false, source: 'none' };
}

export async function verifyAdminPasscode(passcode: string): Promise<boolean> {
  const envPasscode = getEnvAdminPasscode();
  if (envPasscode) {
    // Compare fixed-length SHA-256 digests with timingSafeEqual
    return timingSafeHashEquals(hashToken(passcode), hashToken(envPasscode));
  }

  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT password_hash FROM admin_credentials WHERE id = 1 LIMIT 1
  `;
  if (rows.length === 0) {
    return false;
  }
  return verifyPassword(passcode, String(rows[0].password_hash));
}

export async function createAdminSession(): Promise<string> {
  await ensureSchema();
  const sql = getSql();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_HOURS * 60 * 60 * 1000).toISOString();

  await sql`
    INSERT INTO admin_sessions (id, token_hash, expires_at)
    VALUES (${crypto.randomUUID()}, ${tokenHash}, ${expiresAt})
  `;

  return rawToken;
}

export async function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول إلى لوحة التحكم.' });
    return;
  }

  try {
    await ensureSchema();
    const sql = getSql();
    const tokenHash = hashToken(token);

    const rows = await sql`
      SELECT id FROM admin_sessions
      WHERE token_hash = ${tokenHash} AND expires_at > NOW()
      LIMIT 1
    `;

    if (rows.length === 0) {
      res.status(401).json({ error: 'انتهت جلسة لوحة التحكم، يرجى الدخول مجدداً.' });
      return;
    }

    req.adminSessionTokenHash = tokenHash;
    next();
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      res.status(503).json({
        error: 'لم يتم إعداد DATABASE_URL بعد. أضف رابط قاعدة بيانات Neon في Secrets ثم أعد المحاولة.',
      });
      return;
    }
    console.error('Admin session verification failed');
    res.status(500).json({ error: 'تعذر التحقق من جلسة الإدارة.' });
  }
}
