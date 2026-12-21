import crypto from 'node:crypto';
import type { Request, Response } from 'express';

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

// Derive dedicated cryptographic sub-keys via HKDF-SHA256.
// When SESSION_SECRET is set in environment, keys stay stable across restarts
// and encrypted payloads remain isolated from the database itself.
let cachedKeys: {
  source: 'env' | 'ephemeral';
  encKey: Buffer;
  macKey: Buffer;
  tokenSigKey: Buffer;
} | null = null;

function getKeyRing() {
  if (cachedKeys) return cachedKeys;

  const envSecret = process.env.SESSION_SECRET?.trim();
  const hasEnvSecret = Boolean(envSecret && envSecret.length >= 16);
  const masterMaterial = hasEnvSecret
    ? Buffer.from(envSecret!, 'utf8')
    : crypto.randomBytes(32);

  if (!hasEnvSecret) {
    console.warn(
      'SESSION_SECRET is not set or too short (min 16 chars). Using an ephemeral in-memory session key for this server process.'
    );
  }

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

  cachedKeys = {
    source: hasEnvSecret ? 'env' : 'ephemeral',
    encKey,
    macKey,
    tokenSigKey,
  };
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
 * Signature validation rejects forged tokens BEFORE querying the database.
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
 * Returns the parsed sessionId and keyed HMAC lookup hash, or null if tampered/invalid.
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

/**
 * Builds privacy-preserving keyed digests for request context (no raw IP or User-Agent stored).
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

/**
 * Encrypts session metadata with AES-256-GCM bound to scope + sessionId + ownerId via AAD
 * so encrypted rows cannot be copied or replayed across sessions or users.
 */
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

/**
 * Decrypts and authenticates an AES-256-GCM session metadata envelope.
 * Returns null if the ciphertext or AAD binding fails verification.
 */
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
  const sameSite = scope === 'admin' ? 'Strict' : 'Lax';
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';

  res.append(
    'Set-Cookie',
    `${name}=${encodeURIComponent(rawToken)}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAgeSeconds}${secureAttr}`
  );
}

export function clearSessionCookie(req: Request, res: Response, scope: SessionScope): void {
  const name = scope === 'admin' ? ADMIN_COOKIE_NAME : USER_COOKIE_NAME;
  const path = scope === 'admin' ? '/api/admin' : '/';
  const sameSite = scope === 'admin' ? 'Strict' : 'Lax';
  const secureAttr = isSecureRequest(req) ? '; Secure' : '';

  res.append(
    'Set-Cookie',
    `${name}=; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=0${secureAttr}`
  );
}

export function extractTokenFromRequest(req: Request, scope: SessionScope): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (token.length >= 32) {
      return token;
    }
  }

  const cookies = parseCookieHeader(req.headers.cookie);
  const name = scope === 'admin' ? ADMIN_COOKIE_NAME : USER_COOKIE_NAME;
  const cookieToken = cookies[name];
  if (cookieToken && cookieToken.length >= 32) {
    return cookieToken;
  }

  return null;
}
