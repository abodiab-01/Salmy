import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DatabaseConfigError, ensureSchema, getSql } from './db.ts';

const SCRYPT_KEY_LENGTH = 64;
const SESSION_TTL_DAYS = 14;

export interface AuthenticatedUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      sessionTokenHash?: string;
    }
  }
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, SCRYPT_KEY_LENGTH, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      resolve(false);
      return;
    }
    const [, salt, hashHex] = parts;
    const expected = Buffer.from(hashHex, 'hex');
    crypto.scrypt(password, salt, expected.length, (err, derivedKey) => {
      if (err || derivedKey.length !== expected.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derivedKey, expected));
    });
  });
}

export function hashToken(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeHashEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeNumioNumber(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function maskEmailAddress(email: string): string {
  const [localPart = '', domain = ''] = email.split('@');
  if (!domain) return '***';
  if (localPart.length <= 2) {
    return `${localPart[0] ?? '*'}***@${domain}`;
  }
  return `${localPart.slice(0, 2)}***${localPart.slice(-1)}@${domain}`;
}

export async function sendResetCodeEmail(
  toEmail: string,
  numioNumber: string,
  code: string
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) {
    return false;
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: 'رمز استرداد حساب Numio',
      text: `رمز التحقق لاستعادة كلمة المرور لرقم ${numioNumber} هو: ${code}\nصالح لمدة 10 دقائق.`,
    }),
  });

  if (!response.ok) {
    console.error('Failed to send reset email via provider:', response.status);
    return false;
  }
  return true;
}

export async function createSession(userId: string): Promise<string> {
  const sql = getSql();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();

  await sql`
    INSERT INTO sessions (id, user_id, token_hash, expires_at)
    VALUES (${crypto.randomUUID()}, ${userId}, ${tokenHash}, ${expiresAt})
  `;

  return rawToken;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length >= 32 ? token : null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة.' });
    return;
  }

  try {
    await ensureSchema();
    const sql = getSql();
    const tokenHash = hashToken(token);

    const rows = await sql`
      SELECT u.id, u.numio_number, u.display_name, u.email, u.password_hash
      FROM sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ${tokenHash}
        AND s.expires_at > NOW()
      LIMIT 1
    `;

    if (rows.length === 0) {
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    const row = rows[0];
    req.user = {
      id: String(row.id),
      numioNumber: String(row.numio_number ?? ''),
      displayName: String(row.display_name),
      email: row.email ? String(row.email) : null,
      hasPassword: Boolean(row.password_hash),
    };
    req.sessionTokenHash = tokenHash;
    next();
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      res.status(503).json({
        error: 'لم يتم إعداد DATABASE_URL بعد. أضف رابط قاعدة بيانات Neon في Secrets ثم أعد المحاولة.',
      });
      return;
    }
    console.error('Authentication check failed');
    res.status(500).json({ error: 'تعذر التحقق من الجلسة حالياً.' });
  }
}
