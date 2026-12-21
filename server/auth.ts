import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DatabaseConfigError, ensureSchema, getSql } from './db.ts';
import {
  buildRequestContextHashes,
  clearSessionCookie,
  decryptSessionMetadata,
  encryptSessionMetadata,
  extractTokenFromRequest,
  getSessionKeyVersion,
  mintSignedSessionToken,
  setSessionCookie,
  verifyAndHashSessionToken,
} from './sessionVault.ts';

const SCRYPT_KEY_LENGTH = 64;
const SESSION_TTL_DAYS = 14;
const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;
const SESSION_IDLE_MS = 3 * 24 * 60 * 60 * 1000; // 3-day inactivity expiry
const SESSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // throttle sliding DB writes to once per 5 min
const MAX_ACTIVE_SESSIONS_PER_USER = 10;

export interface AuthenticatedUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      sessionId?: string;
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

/**
 * Creates a cryptographically signed, HMAC-indexed, AES-256-GCM encrypted user session.
 * Also sets a hardened HttpOnly cookie when req & res are provided while returning the token
 * for seamless compatibility with existing API clients.
 */
export async function createSession(
  userId: string,
  req?: Request,
  res?: Response
): Promise<string> {
  await ensureSchema();
  const sql = getSql();
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  const { rawToken, tokenHash } = mintSignedSessionToken(sessionId, 'user');
  const { uaHash, ipHash } = buildRequestContextHashes(req);
  const encryptedPayload = encryptSessionMetadata(sessionId, userId, {
    scope: 'user',
    uaHash,
    ipHash,
    createdAt: nowIso,
    lastActiveAt: nowIso,
    rotationCount: 0,
  });

  // Prune expired/revoked sessions for this user and cap concurrent active sessions
  await sql`
    DELETE FROM sessions
    WHERE user_id = ${userId}
      AND (expires_at <= NOW() OR revoked_at IS NOT NULL)
  `;

  await sql`
    DELETE FROM sessions
    WHERE user_id = ${userId}
      AND id NOT IN (
        SELECT id FROM sessions
        WHERE user_id = ${userId}
        ORDER BY last_active_at DESC
        LIMIT ${MAX_ACTIVE_SESSIONS_PER_USER - 1}
      )
  `;

  await sql`
    INSERT INTO sessions (
      id,
      user_id,
      token_hash,
      encrypted_payload,
      key_version,
      last_active_at,
      expires_at
    )
    VALUES (
      ${sessionId},
      ${userId},
      ${tokenHash},
      ${encryptedPayload},
      ${getSessionKeyVersion()},
      ${nowIso},
      ${expiresAt}
    )
  `;

  // Lightweight probabilistic global garbage collection for expired sessions
  if (crypto.randomInt(0, 20) === 0) {
    void sql`DELETE FROM sessions WHERE expires_at <= NOW() OR revoked_at IS NOT NULL`.catch(
      () => {}
    );
  }

  if (req && res) {
    setSessionCookie(req, res, 'user', rawToken, SESSION_TTL_SECONDS);
  }

  return rawToken;
}

export async function revokeSessionByHash(
  tokenHash: string | undefined,
  req?: Request,
  res?: Response
): Promise<void> {
  if (tokenHash) {
    const sql = getSql();
    await sql`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
  }
  if (req && res) {
    clearSessionCookie(req, res, 'user');
  }
}

export async function revokeOtherUserSessions(
  userId: string,
  keepTokenHash?: string
): Promise<void> {
  const sql = getSql();
  if (keepTokenHash) {
    await sql`
      DELETE FROM sessions
      WHERE user_id = ${userId} AND token_hash <> ${keepTokenHash}
    `;
  } else {
    await sql`DELETE FROM sessions WHERE user_id = ${userId}`;
  }
}

export function extractBearerToken(req: Request): string | null {
  return extractTokenFromRequest(req, 'user');
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractTokenFromRequest(req, 'user');
  if (!token) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة.' });
    return;
  }

  // Verify token signature before touching the database
  const verified = verifyAndHashSessionToken(token, 'user');
  if (!verified) {
    clearSessionCookie(req, res, 'user');
    res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
    return;
  }

  try {
    await ensureSchema();
    const sql = getSql();

    const rows = await sql`
      SELECT
        s.id AS session_id,
        s.encrypted_payload,
        s.last_active_at,
        s.token_hash,
        u.id,
        u.numio_number,
        u.display_name,
        u.email,
        u.password_hash,
        u.totp_enabled
      FROM sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.id = ${verified.sessionId}
        AND s.token_hash = ${verified.tokenHash}
        AND s.revoked_at IS NULL
        AND s.expires_at > NOW()
      LIMIT 1
    `;

    if (rows.length === 0) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    const row = rows[0];
    const sessionId = String(row.session_id);
    const userId = String(row.id);

    // Extra constant-time comparison of the HMAC digest
    if (!timingSafeHashEquals(String(row.token_hash), verified.tokenHash)) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    // Decrypt & verify AAD-bound encrypted session envelope
    const metadata = decryptSessionMetadata(
      row.encrypted_payload ? String(row.encrypted_payload) : null,
      sessionId,
      userId,
      'user'
    );
    if (!metadata) {
      await sql`DELETE FROM sessions WHERE id = ${sessionId}`.catch(() => {});
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    // Enforce idle inactivity expiration
    const lastActiveMs = new Date(String(row.last_active_at)).getTime();
    const nowMs = Date.now();
    if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > SESSION_IDLE_MS) {
      await sql`DELETE FROM sessions WHERE id = ${sessionId}`.catch(() => {});
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة بسبب عدم النشاط، يرجى تسجيل الدخول مجدداً.' });
      return;
    }

    // Throttled sliding activity refresh (re-encrypts envelope with fresh IV)
    if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs >= SESSION_REFRESH_INTERVAL_MS) {
      const nowIso = new Date(nowMs).toISOString();
      const { uaHash, ipHash } = buildRequestContextHashes(req);
      const refreshedEnvelope = encryptSessionMetadata(sessionId, userId, {
        ...metadata,
        uaHash: uaHash || metadata.uaHash,
        ipHash: ipHash || metadata.ipHash,
        lastActiveAt: nowIso,
      });
      void sql`
        UPDATE sessions
        SET last_active_at = ${nowIso},
            encrypted_payload = ${refreshedEnvelope}
        WHERE id = ${sessionId}
      `.catch(() => {});
    }

    req.user = {
      id: userId,
      numioNumber: String(row.numio_number ?? ''),
      displayName: String(row.display_name),
      email: row.email ? String(row.email) : null,
      hasPassword: Boolean(row.password_hash),
      totpEnabled: Boolean(row.totp_enabled),
    };
    req.sessionId = sessionId;
    req.sessionTokenHash = verified.tokenHash;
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
