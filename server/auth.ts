import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { DatabaseConfigError, ensureSchema, formatDatabaseError, getSql } from './db.ts';
import {
  PERSISTENT_COOKIE_MAX_AGE_SECONDS,
  buildRequestContextHashes,
  clearSessionCookie,
  decryptSessionMetadata,
  encryptSessionMetadata,
  ensureSessionVaultReady,
  extractTokenFromRequest,
  extractTokenWithSource,
  getSessionKeyVersion,
  mintSignedSessionToken,
  setSessionCookie,
  verifyAndHashSessionToken,
  verifyCookieCsrf,
} from './sessionVault.ts';

const SCRYPT_KEY_LENGTH = 64;
const PERMANENT_SESSION_EXPIRES_AT = '2099-12-31T23:59:59.000Z';
const SESSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // throttle sliding DB writes to once per 5 min
const MAX_ACTIVE_SESSIONS_PER_USER = 25;

export interface AuthenticatedUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled: boolean;
  isAdmin: boolean;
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

const DEFAULT_ADMIN_NUMBER = '00100200300';

export function getAdminNumber(): string {
  const configured = process.env.ADMIN_NUMBER?.trim();
  if (configured) {
    const clean = normalizeNumioNumber(configured);
    if (clean.length > 0) return clean;
  }
  return DEFAULT_ADMIN_NUMBER;
}

export function isAdminNumber(numioNumber: string | null | undefined): boolean {
  if (!numioNumber) return false;
  return normalizeNumioNumber(numioNumber) === getAdminNumber();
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
  await ensureSessionVaultReady();
  const sql = getSql();
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = PERMANENT_SESSION_EXPIRES_AT;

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
    setSessionCookie(req, res, 'user', rawToken, PERSISTENT_COOKIE_MAX_AGE_SECONDS);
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

export async function authenticateSessionToken(
  token: string
): Promise<{ user: AuthenticatedUser; sessionId: string; tokenHash: string } | null> {
  if (!token || token.length < 32) return null;

  await ensureSchema();
  await ensureSessionVaultReady();

  const verified = verifyAndHashSessionToken(token, 'user');
  if (!verified) return null;

  const sql = getSql();
  const rows = await sql`
    SELECT
      s.id AS session_id,
      s.encrypted_payload,
      s.token_hash,
      u.id,
      u.numio_number,
      u.display_name,
      u.email,
      u.password_hash,
      u.totp_enabled,
      u.is_banned
    FROM sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.id = ${verified.sessionId}
      AND s.token_hash = ${verified.tokenHash}
      AND s.revoked_at IS NULL
      AND s.expires_at > NOW()
    LIMIT 1
  `;

  if (rows.length === 0) return null;
  const row = rows[0];
  if (row.is_banned) return null;
  const sessionId = String(row.session_id);
  const userId = String(row.id);

  if (!timingSafeHashEquals(String(row.token_hash), verified.tokenHash)) {
    return null;
  }

  const metadata = decryptSessionMetadata(
    row.encrypted_payload ? String(row.encrypted_payload) : null,
    sessionId,
    userId,
    'user'
  );
  if (!metadata) return null;

  return {
    user: {
      id: userId,
      numioNumber: String(row.numio_number ?? ''),
      displayName: String(row.display_name),
      email: row.email ? String(row.email) : null,
      hasPassword: Boolean(row.password_hash),
      totpEnabled: Boolean(row.totp_enabled),
      isAdmin: isAdminNumber(String(row.numio_number ?? '')),
    },
    sessionId,
    tokenHash: verified.tokenHash,
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const extracted = extractTokenWithSource(req, 'user');
  if (!extracted) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول للمتابعة.' });
    return;
  }

  if (extracted.source === 'cookie' && !verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'تم رفض الطلب لأسباب أمنية.' });
    return;
  }

  const token = extracted.token;

  try {
    await ensureSchema();
    await ensureSessionVaultReady();

    // Verify token signature before querying the session row
    const verified = verifyAndHashSessionToken(token, 'user');
    if (!verified) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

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
        u.totp_enabled,
        u.is_banned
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
    if (row.is_banned) {
      clearSessionCookie(req, res, 'user');
      res.status(403).json({ error: 'تم إيقاف هذا الحساب من قبل الإدارة.' });
      return;
    }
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

    // Keep session alive permanently until explicit logout; refresh activity & cookie periodically
    const lastActiveMs = new Date(String(row.last_active_at)).getTime();
    const nowMs = Date.now();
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
      if (extracted.source === 'cookie') {
        setSessionCookie(req, res, 'user', token, PERSISTENT_COOKIE_MAX_AGE_SECONDS);
      }
    }

    req.user = {
      id: userId,
      numioNumber: String(row.numio_number ?? ''),
      displayName: String(row.display_name),
      email: row.email ? String(row.email) : null,
      hasPassword: Boolean(row.password_hash),
      totpEnabled: Boolean(row.totp_enabled),
      isAdmin: isAdminNumber(String(row.numio_number ?? '')),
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
    console.error('Authentication check failed:', JSON.stringify(formatDatabaseError(err)));
    res.status(500).json({ error: 'تعذر التحقق من الجلسة حالياً.' });
  }
}
