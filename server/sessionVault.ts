import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { ensureSchema, getStorageManager, isDatabaseConfigured } from './db.ts';

export type SessionScope = 'user' | 'admin';

export interface EncryptedSessionMetadata {
  scope: SessionScope;
  uaHash: string;
  ipHash: string;
  createdAt: string;
  lastActiveAt: string;
  rotationCount: number;
}

const KEY_VERSION = 1;
const TOKEN_PREFIX = 'nv1';
const USER_COOKIE_NAME = 'numio_session';
const ADMIN_COOKIE_NAME = 'numio_admin_session';
const VAULT_SETTING_KEY = 'session_vault_master_key';

// Maximum persistent cookie Max-Age accepted by modern browsers (400 days)
export const PERSISTENT_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

interface KeyRing {
  source: 'env' | 'database' | 'ephemeral';
  encKey: Buffer;
  macKey: Buffer;
  tokenSigKey: Buffer;
}

let cachedKeys: KeyRing | null = null;
let readyPromise: Promise<void> | null = null;

function deriveKeyRing(masterMaterial: Buffer, source: KeyRing['source']): KeyRing {
  const salt = Buffer.from('numio-session-vault-salt-v1', 'utf8');
  const encKey = Buffer.from(
    crypto.hkdfSync('sha256', masterMaterial, salt, Buffer.from('aes-256-gcm-payload', 'utf8'), 32)
  );
  const macKey = Buffer.from(
    crypto.hkdfSync('sha256', masterMaterial, salt, Buffer.from('session-token-index', 'utf8'), 32)
  );
  const tokenSigKey = Buffer.from(
    crypto.hkdfSync('sha256', masterMaterial, salt, Buffer.from('session-token-sig', 'utf8'), 32)
  );

  return { source, encKey, macKey, tokenSigKey };
}

/**
 * Ensures the session vault master key is initialized and stable across server
 * restarts and redeploys:
 * 1) Uses SESSION_SECRET env var when configured (>= 16 chars) — highest priority.
 * 2) Otherwise atomically generates & persists a CSPRNG 32-byte key in PostgreSQL
 *    (app_settings) so sessions and encrypted 2FA secrets survive every redeploy.
 * 3) Falls back to ephemeral memory only when PostgreSQL storage env vars are not configured yet.
 */
export async function ensureSessionVaultReady(): Promise<void> {
  if (cachedKeys && cachedKeys.source !== 'ephemeral') {
    return;
  }

  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    cachedKeys = deriveKeyRing(Buffer.from(envSecret, 'utf8'), 'env');
    return;
  }

  if (!isDatabaseConfigured()) {
    if (!cachedKeys) {
      cachedKeys = deriveKeyRing(crypto.randomBytes(32), 'ephemeral');
    }
    return;
  }

  if (readyPromise) {
    return readyPromise;
  }

  readyPromise = (async () => {
    await ensureSchema();
    const storage = getStorageManager();
    const primary = storage.getPrimaryNode('site_data');
    const generatedHex = crypto.randomBytes(32).toString('hex');
    const jsonVal = JSON.stringify(generatedHex);

    await storage.executeOnNode('site_data', primary.nodeId, 'write', (sql) => sql`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (${VAULT_SETTING_KEY}, ${jsonVal}::jsonb, NOW())
      ON CONFLICT (key) DO NOTHING
    `);

    const rows = await storage.executeOnNode('site_data', primary.nodeId, 'read', (sql) => sql`
      SELECT value FROM app_settings WHERE key = ${VAULT_SETTING_KEY} LIMIT 1
    `);
    const storedVal = rows[0]?.value;
    const hexKey = typeof storedVal === 'string' ? storedVal.trim() : '';

    if (/^[0-9a-f]{64}$/i.test(hexKey)) {
      cachedKeys = deriveKeyRing(Buffer.from(hexKey, 'hex'), 'database');
    } else {
      cachedKeys = deriveKeyRing(Buffer.from(generatedHex, 'hex'), 'database');
    }
  })()
    .catch((err) => {
      readyPromise = null;
      throw err;
    })
    .finally(() => {
      if (cachedKeys?.source === 'database') {
        readyPromise = null;
      }
    });

  return readyPromise;
}

function getKeyRing(): KeyRing {
  if (cachedKeys) return cachedKeys;

  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    cachedKeys = deriveKeyRing(Buffer.from(envSecret, 'utf8'), 'env');
    return cachedKeys;
  }

  cachedKeys = deriveKeyRing(crypto.randomBytes(32), 'ephemeral');
  return cachedKeys;
}

export function getSessionKeyVersion(): number {
  return KEY_VERSION;
}

function hmacHex(key: Buffer, value: string): string {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

function hmacBase64Url(key: Buffer, value: string): string {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest('base64url');
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates a high-entropy opaque signed session token:
 * `nv1.<sessionId>.<32-byte-csprng>.<hmac-signature>`
 */
export function mintSignedSessionToken(
  sessionId: string,
  scope: SessionScope
): { rawToken: string; tokenHash: string } {
  const { macKey, tokenSigKey } = getKeyRing();
  const nonce = crypto.randomBytes(32).toString('base64url');
  const body = `${TOKEN_PREFIX}.${sessionId}.${nonce}`;
  const sig = hmacBase64Url(tokenSigKey, `${scope}:${body}`);
  const rawToken = `${body}.${sig}`;
  const tokenHash = hmacHex(macKey, `${scope}:${rawToken}`);
  return { rawToken, tokenHash };
}

/**
 * Verifies the cryptographic signature and structural integrity of a raw session token.
 */
export function verifyAndHashSessionToken(
  rawToken: string,
  scope: SessionScope
): { sessionId: string; tokenHash: string } | null {
  const parts = rawToken.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) {
    return null;
  }

  const [, sessionId, nonce, sig] = parts;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId) ||
    nonce.length < 32 ||
    sig.length < 32
  ) {
    return null;
  }

  const { macKey, tokenSigKey } = getKeyRing();
  const body = `${TOKEN_PREFIX}.${sessionId}.${nonce}`;
  const expectedSig = hmacBase64Url(tokenSigKey, `${scope}:${body}`);
  if (!safeEqualStrings(sig, expectedSig)) {
    return null;
  }

  const tokenHash = hmacHex(macKey, `${scope}:${rawToken}`);
  return { sessionId, tokenHash };
}

const PORTAL_TOKEN_PREFIX = 'np1';
const PORTAL_TOKEN_TTL_SECONDS = 30 * 60; // 30 minutes

/**
 * Mints a short-lived HMAC-signed token allowing an authenticated admin session
 * to view an existing user account without creating a session for that user.
 */
export function mintPortalToken(
  targetUserId: string,
  adminSessionId: string
): string {
  const { tokenSigKey } = getKeyRing();
  const exp = Math.floor(Date.now() / 1000) + PORTAL_TOKEN_TTL_SECONDS;
  const body = `${PORTAL_TOKEN_PREFIX}.${targetUserId}.${adminSessionId}.${exp}`;
  const sig = hmacBase64Url(tokenSigKey, `portal:${body}`);
  return `${body}.${sig}`;
}

/**
 * Verifies a portal token's signature, structure, expiration, and binding to the live admin session.
 */
export function verifyPortalToken(
  rawToken: string,
  liveAdminSessionId: string
): { targetUserId: string } | null {
  const parts = rawToken.trim().split('.');
  if (parts.length !== 5 || parts[0] !== PORTAL_TOKEN_PREFIX) {
    return null;
  }
  const [, targetUserId, adminSessionId, expStr, sig] = parts;
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    !uuidRe.test(targetUserId) ||
    !uuidRe.test(adminSessionId) ||
    !/^\d{10,12}$/.test(expStr) ||
    sig.length < 32
  ) {
    return null;
  }
  if (!safeEqualStrings(adminSessionId, liveAdminSessionId)) {
    return null;
  }
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return null;
  }
  const { tokenSigKey } = getKeyRing();
  const body = `${PORTAL_TOKEN_PREFIX}.${targetUserId}.${adminSessionId}.${expStr}`;
  const expectedSig = hmacBase64Url(tokenSigKey, `portal:${body}`);
  if (!safeEqualStrings(sig, expectedSig)) {
    return null;
  }
  return { targetUserId };
}

/**
 * Builds privacy-preserving keyed digests for request context.
 */
export function buildRequestContextHashes(req?: Request): { uaHash: string; ipHash: string } {
  const { macKey } = getKeyRing();
  const ua = (req?.headers['user-agent'] ?? '').toString().slice(0, 256).trim();
  const forwarded = req?.headers['x-forwarded-for'];
  const firstIp = Array.isArray(forwarded)
    ? forwarded[0]
    : typeof forwarded === 'string'
      ? forwarded.split(',')[0]
      : '';
  const ip = (firstIp || req?.socket?.remoteAddress || '').toString().trim();

  return {
    uaHash: ua ? hmacHex(macKey, `ua:${ua}`).slice(0, 32) : '',
    ipHash: ip ? hmacHex(macKey, `ip:${ip}`).slice(0, 32) : '',
  };
}

export function encryptSessionMetadata(
  sessionId: string,
  ownerId: string,
  payload: EncryptedSessionMetadata
): string {
  const { encKey } = getKeyRing();
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`${payload.scope}:${sessionId}:${ownerId}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(aad);

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v${KEY_VERSION}.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptSessionMetadata(
  envelope: string | null | undefined,
  sessionId: string,
  ownerId: string,
  scope: SessionScope
): EncryptedSessionMetadata | null {
  if (!envelope) return null;
  const parts = envelope.split('.');
  if (parts.length !== 4 || !parts[0].startsWith('v')) return null;

  try {
    const { encKey } = getKeyRing();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return null;
    }

    const aad = Buffer.from(`${scope}:${sessionId}:${ownerId}`, 'utf8');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      'utf8'
    );
    const parsed = JSON.parse(plaintext) as EncryptedSessionMetadata;
    if (parsed.scope !== scope) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function encryptScopedSecret(aadContext: string, plaintext: string): string {
  const { encKey } = getKeyRing();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  cipher.setAAD(Buffer.from(aadContext, 'utf8'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(plaintext, 'utf8')),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `v${KEY_VERSION}.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

export function decryptScopedSecret(
  aadContext: string,
  envelope: string | null | undefined
): string | null {
  if (!envelope) return null;
  const parts = envelope.split('.');
  if (parts.length !== 4 || !parts[0].startsWith('v')) return null;

  try {
    const { encKey } = getKeyRing();
    const iv = Buffer.from(parts[1], 'base64url');
    const authTag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return null;
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
    decipher.setAAD(Buffer.from(aadContext, 'utf8'));
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return process.env.NODE_ENV === 'production';
}

export function setSessionCookie(
  req: Request,
  res: Response,
  scope: SessionScope,
  rawToken: string,
  maxAgeSeconds: number
): void {
  const name = scope === 'admin' ? ADMIN_COOKIE_NAME : USER_COOKIE_NAME;
  const path = scope === 'admin' ? '/api/admin' : '/';
  const secure = isSecureRequest(req);
  const safeMaxAge = Math.max(0, Math.floor(maxAgeSeconds));
  const expiresAt = new Date(Date.now() + safeMaxAge * 1000).toUTCString();
  const attrs = secure
    ? `HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${safeMaxAge}; Expires=${expiresAt}`
    : `HttpOnly; SameSite=Lax; Max-Age=${safeMaxAge}; Expires=${expiresAt}`;

  res.append('Set-Cookie', `${name}=${encodeURIComponent(rawToken)}; Path=${path}; ${attrs}`);
}

export function clearSessionCookie(req: Request, res: Response, scope: SessionScope): void {
  const name = scope === 'admin' ? ADMIN_COOKIE_NAME : USER_COOKIE_NAME;
  const path = scope === 'admin' ? '/api/admin' : '/';
  const secure = isSecureRequest(req);
  const expired = 'Thu, 01 Jan 1970 00:00:00 GMT';
  const attrs = secure
    ? `HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0; Expires=${expired}`
    : `HttpOnly; SameSite=Lax; Max-Age=0; Expires=${expired}`;

  res.append('Set-Cookie', `${name}=; Path=${path}; ${attrs}`);
}

export function extractTokenWithSource(
  req: Request,
  scope: SessionScope
): { token: string; source: 'bearer' | 'cookie' } | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token.length >= 32) {
      return { token, source: 'bearer' };
    }
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const name = scope === 'admin' ? ADMIN_COOKIE_NAME : USER_COOKIE_NAME;
  const cookieToken = cookies[name];
  if (cookieToken && cookieToken.length >= 32) {
    return { token: cookieToken, source: 'cookie' };
  }

  return null;
}

export function extractTokenFromRequest(req: Request, scope: SessionScope): string | null {
  return extractTokenWithSource(req, scope)?.token ?? null;
}

/**
 * Verifies CSRF safety on cookie-authenticated state-changing requests.
 * Passes when either X-Requested-With header is present OR Origin matches Host / X-Forwarded-Host.
 */
export function verifyCookieCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const requestedWith = req.headers['x-requested-with'];
  if (typeof requestedWith === 'string' && requestedWith.trim().length > 0) {
    return true;
  }

  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim().length > 0) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const forwardedHost = req.headers['x-forwarded-host'];
      const hostHeader = Array.isArray(forwardedHost)
        ? forwardedHost[0]
        : typeof forwardedHost === 'string'
          ? forwardedHost.split(',')[0]
          : req.headers.host;
      if (hostHeader && originHost === hostHeader.trim().toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}
