import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  DatabaseConfigError,
  MISSING_STORAGE_CONFIG_MESSAGE,
  ensureSchema,
  formatDatabaseError,
  getStorageManager,
} from './db.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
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
  verifyPortalToken,
} from './sessionVault.ts';

const SCRYPT_KEY_LENGTH = 64;
const PERMANENT_SESSION_EXPIRES_AT = '2099-12-31T23:59:59.000Z';
const SESSION_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // throttle sliding DB writes to once per 5 min
const MAX_ACTIVE_SESSIONS_PER_USER = 25;

export type PrivacyAudience = 'nobody' | 'contacts' | 'everyone';
export type CallPrivacySetting = PrivacyAudience;
export type AvatarPrivacySetting = 'contacts' | 'everyone';
export type OnlinePrivacySetting = PrivacyAudience;
export type LastSeenPrivacySetting = PrivacyAudience;
export type TypingPrivacySetting = PrivacyAudience;
export type FeedPrivacySetting = 'contacts' | 'everyone';

export function normalizePrivacyAudience(
  value: unknown,
  fallback: PrivacyAudience = 'everyone'
): PrivacyAudience {
  if (value === 'nobody' || value === 'contacts' || value === 'everyone') {
    return value;
  }
  return fallback;
}

export function normalizeCallPrivacy(value: unknown): CallPrivacySetting {
  return normalizePrivacyAudience(value, 'contacts');
}

export function normalizeAvatarPrivacy(value: unknown): AvatarPrivacySetting {
  if (value === 'contacts' || value === 'nobody') return 'contacts';
  return 'everyone';
}

export function normalizeFeedPrivacy(value: unknown): FeedPrivacySetting {
  if (value === 'contacts' || value === 'nobody') return 'contacts';
  return 'everyone';
}

/**
 * Enforces strict reciprocal privacy between a viewer and a target user:
 * - If EITHER user chose 'nobody', neither side can see it.
 * - If target chose 'contacts', target must have saved viewer.
 * - If viewer chose 'contacts', viewer must have saved target.
 */
export function evaluateReciprocalPrivacy(params: {
  viewerSetting: PrivacyAudience;
  targetSetting: PrivacyAudience;
  viewerSavedTarget: boolean;
  targetSavedViewer: boolean;
}): boolean {
  const { viewerSetting, targetSetting, viewerSavedTarget, targetSavedViewer } = params;
  if (viewerSetting === 'nobody' || targetSetting === 'nobody') return false;
  if (targetSetting === 'contacts' && !targetSavedViewer) return false;
  if (viewerSetting === 'contacts' && !viewerSavedTarget) return false;
  return true;
}

export function buildAvatarUrl(userId: string, avatarVersion: unknown): string | null {
  const version = Number(avatarVersion ?? 0);
  if (!userId || !Number.isFinite(version) || version <= 0) return null;
  return `/api/users/${encodeURIComponent(userId)}/avatar?v=${Math.trunc(version)}`;
}

export interface AuthenticatedUser {
  id: string;
  numioNumber: string;
  displayName: string;
  email: string | null;
  hasPassword: boolean;
  totpEnabled: boolean;
  whoCanCall: CallPrivacySetting;
  whoCanSeeAvatar: AvatarPrivacySetting;
  whoCanSeeOnline: OnlinePrivacySetting;
  whoCanSeeLastSeen: LastSeenPrivacySetting;
  whoCanSeeTyping: TypingPrivacySetting;
  whoCanSeeFeed: FeedPrivacySetting;
  avatarUrl: string | null;
  isNamedAccount?: boolean;
  isVerified?: boolean;
  isAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      sessionId?: string;
      sessionTokenHash?: string;
      isAdminPortalSession?: boolean;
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

export function formatBannedAccountError(banReason: unknown): string {
  const reason = typeof banReason === 'string' ? banReason.trim() : '';
  return reason ? `حسابك محظور. السبب: ${reason}` : 'حسابك محظور.';
}

async function findSessionAndUser(
  sessionId: string,
  tokenHash: string
): Promise<
  | {
      status: 'ok';
      sessionNodeId: string;
      sessionRow: Record<string, unknown>;
      userRow: Record<string, unknown>;
    }
  | {
      status: 'user_deleted';
      sessionNodeId: string;
      sessionId: string;
    }
  | null
> {
  const storage = getStorageManager();

  // 1. Resolve session strictly via Shard Registry / owning shard first
  let sessionNodeId = '';
  let sessionRow: Record<string, unknown> | null = null;
  const sessionResolved = await storage.resolveNodeForRecord('site_data', 'session', sessionId);
  const ownedSessionRows = await storage.executeOnNode(
    'site_data',
    sessionResolved.nodeId,
    'read',
    (sql) => sql`
      SELECT id AS session_id, user_id, encrypted_payload, last_active_at, token_hash
      FROM sessions
      WHERE id = ${sessionId}
        AND token_hash = ${tokenHash}
        AND revoked_at IS NULL
        AND expires_at > NOW()
      LIMIT 1
    `
  );
  if (ownedSessionRows.length > 0) {
    sessionNodeId = sessionResolved.nodeId;
    sessionRow = ownedSessionRows[0] as Record<string, unknown>;
  } else if (!sessionResolved.registered) {
    // Only scatter-gather if unregistered in Shard Registry (legacy rows)
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id AS session_id, user_id, encrypted_payload, last_active_at, token_hash
        FROM sessions
        WHERE id = ${sessionId}
          AND token_hash = ${tokenHash}
          AND revoked_at IS NULL
          AND expires_at > NOW()
        LIMIT 1
      `,
      { strict: true }
    );
    const hit = results.find((r) => r.value.length > 0);
    if (hit) {
      sessionNodeId = hit.nodeId;
      sessionRow = hit.value[0] as Record<string, unknown>;
    }
  }

  if (!sessionRow) return null;

  const userId = String(sessionRow.user_id);

  // 2. Resolve user independently from its owning shard (zero cross-shard SQL JOINs)
  const userRow = await findUserRowById(userId);
  if (!userRow) {
    return { status: 'user_deleted', sessionNodeId, sessionId: String(sessionRow.session_id) };
  }

  return { status: 'ok', sessionNodeId, sessionRow, userRow };
}

export async function findUserRowById(
  userId: string
): Promise<Record<string, unknown> | null> {
  const storage = getStorageManager();
  const userResolved = await storage.resolveNodeForRecord('site_data', 'user', userId);
  const ownedUserRows = await storage.executeOnNode(
    'site_data',
    userResolved.nodeId,
    'read',
    (sql) => sql`
      SELECT id, numio_number, display_name, email, password_hash,
             totp_enabled, who_can_call, who_can_see_avatar,
             who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
             avatar_version, is_named_account, is_verified, is_vip, is_banned, ban_reason
      FROM users
      WHERE id = ${userId}
      LIMIT 1
    `
  );
  if (ownedUserRows.length > 0) {
    return ownedUserRows[0] as Record<string, unknown>;
  }
  if (!userResolved.registered) {
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id, numio_number, display_name, email, password_hash,
               totp_enabled, who_can_call, who_can_see_avatar,
               who_can_see_online, who_can_see_last_seen, who_can_see_typing, who_can_see_feed,
               avatar_version, is_named_account, is_verified, is_vip, is_banned, ban_reason
        FROM users
        WHERE id = ${userId}
        LIMIT 1
      `,
      { strict: true }
    );
    const hit = results.find((r) => r.value.length > 0);
    if (hit) {
      return hit.value[0] as Record<string, unknown>;
    }
  }
  return null;
}

export function mapUserRowToAuthenticatedUser(
  userRow: Record<string, unknown>
): AuthenticatedUser {
  const userId = String(userRow.id);
  const numioNumber = String(userRow.numio_number ?? '');
  return {
    id: userId,
    numioNumber,
    displayName: String(userRow.display_name),
    email: userRow.email ? String(userRow.email) : null,
    hasPassword: Boolean(userRow.password_hash),
    totpEnabled: Boolean(userRow.totp_enabled),
    whoCanCall: normalizeCallPrivacy(userRow.who_can_call),
    whoCanSeeAvatar: normalizeAvatarPrivacy(userRow.who_can_see_avatar),
    whoCanSeeOnline: normalizePrivacyAudience(userRow.who_can_see_online, 'everyone'),
    whoCanSeeLastSeen: normalizePrivacyAudience(userRow.who_can_see_last_seen, 'everyone'),
    whoCanSeeTyping: normalizePrivacyAudience(userRow.who_can_see_typing, 'everyone'),
    whoCanSeeFeed: normalizeFeedPrivacy(userRow.who_can_see_feed),
    avatarUrl: buildAvatarUrl(userId, userRow.avatar_version),
    isNamedAccount: Boolean(userRow.is_named_account),
    isVerified: Boolean(userRow.is_verified),
    isAdmin: isAdminNumber(numioNumber),
  };
}

/**
 * Creates a cryptographically signed, HMAC-indexed, AES-256-GCM encrypted user session
 * routed horizontally via StorageManager and tracked in the persistent Shard Registry.
 */
export async function createSession(
  userId: string,
  req?: Request,
  res?: Response
): Promise<string> {
  await ensureSchema();
  await ensureSessionVaultReady();
  const storage = getStorageManager();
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

  // Prune expired/revoked sessions for this user across shards (best-effort)
  await storage
    .queryAll(
      'site_data',
      (sql) => sql`
        DELETE FROM sessions
        WHERE user_id = ${userId}
          AND (expires_at <= NOW() OR revoked_at IS NOT NULL)
      `,
      { strict: false, kind: 'write' }
    )
    .catch(() => {});

  // Cap concurrent active sessions globally across shards
  try {
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id, last_active_at FROM sessions
        WHERE user_id = ${userId}
        ORDER BY last_active_at DESC
        LIMIT ${MAX_ACTIVE_SESSIONS_PER_USER + 10}
      `,
      { strict: false }
    );
    const allSessions = results
      .flatMap((r) =>
        r.value.map((row) => ({
          id: String(row.id),
          nodeId: r.nodeId,
          lastActiveAt: new Date(String(row.last_active_at)).getTime(),
        }))
      )
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);

    const excess = allSessions.slice(MAX_ACTIVE_SESSIONS_PER_USER - 1);
    for (const s of excess) {
      await storage
        .executeOnNode('site_data', s.nodeId, 'write', (sql) =>
          sql`DELETE FROM sessions WHERE id = ${s.id}`
        )
        .catch(() => {});
      await storage.getRegistry().markDeleted('site_data', 'session', s.id).catch(() => {});
    }
  } catch {
    // Non-fatal pruning
  }

  await storage.write({
    poolGroup: 'site_data',
    entityType: 'session',
    recordId: sessionId,
    idempotencyKey: `session:${sessionId}`,
    payloadSizeBytes: Buffer.byteLength(encryptedPayload, 'utf8'),
    writeFn: async ({ client }) => {
      if (!client) throw new DatabaseConfigError();
      await client`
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
      return sessionId;
    },
  });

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
    const storage = getStorageManager();
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`DELETE FROM sessions WHERE token_hash = ${tokenHash} RETURNING id`,
      { strict: false, kind: 'write' }
    );
    for (const r of results) {
      for (const row of r.value) {
        await storage
          .getRegistry()
          .markDeleted('site_data', 'session', String(row.id))
          .catch(() => {});
      }
    }
  }
  if (req && res) {
    clearSessionCookie(req, res, 'user');
  }
}

export async function revokeOtherUserSessions(
  userId: string,
  keepTokenHash?: string
): Promise<void> {
  const storage = getStorageManager();
  const { results } = await storage.queryAll(
    'site_data',
    (sql) =>
      keepTokenHash
        ? sql`
            DELETE FROM sessions
            WHERE user_id = ${userId} AND token_hash <> ${keepTokenHash}
            RETURNING id
          `
        : sql`DELETE FROM sessions WHERE user_id = ${userId} RETURNING id`,
    { strict: false, kind: 'write' }
  );
  for (const r of results) {
    for (const row of r.value) {
      await storage
        .getRegistry()
        .markDeleted('site_data', 'session', String(row.id))
        .catch(() => {});
    }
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

  const found = await findSessionAndUser(verified.sessionId, verified.tokenHash);
  if (!found || found.status !== 'ok') return null;
  const { sessionRow, userRow } = found;
  if (userRow.is_banned) return null;

  const sessionId = String(sessionRow.session_id);
  const userId = String(userRow.id);

  if (!timingSafeHashEquals(String(sessionRow.token_hash), verified.tokenHash)) {
    return null;
  }

  const metadata = decryptSessionMetadata(
    sessionRow.encrypted_payload ? String(sessionRow.encrypted_payload) : null,
    sessionId,
    userId,
    'user'
  );
  if (!metadata) return null;

  return {
    user: {
      id: userId,
      numioNumber: String(userRow.numio_number ?? ''),
      displayName: String(userRow.display_name),
      email: userRow.email ? String(userRow.email) : null,
      hasPassword: Boolean(userRow.password_hash),
      totpEnabled: Boolean(userRow.totp_enabled),
      whoCanCall: normalizeCallPrivacy(userRow.who_can_call),
      whoCanSeeAvatar: normalizeAvatarPrivacy(userRow.who_can_see_avatar),
      whoCanSeeOnline: normalizePrivacyAudience(userRow.who_can_see_online, 'everyone'),
      whoCanSeeLastSeen: normalizePrivacyAudience(userRow.who_can_see_last_seen, 'everyone'),
      whoCanSeeTyping: normalizePrivacyAudience(userRow.who_can_see_typing, 'everyone'),
      whoCanSeeFeed: normalizeFeedPrivacy(userRow.who_can_see_feed),
      avatarUrl: buildAvatarUrl(userId, userRow.avatar_version),
      isNamedAccount: Boolean(userRow.is_named_account),
      isVerified: Boolean(userRow.is_verified),
      isAdmin: isAdminNumber(String(userRow.numio_number ?? '')),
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

    const verified = verifyAndHashSessionToken(token, 'user');
    if (!verified) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    const found = await findSessionAndUser(verified.sessionId, verified.tokenHash);
    if (!found) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({
        error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.',
        code: 'SESSION_INVALID',
      });
      return;
    }

    if (found.status === 'user_deleted') {
      const storage = getStorageManager();
      await storage
        .executeOnNode('site_data', found.sessionNodeId, 'write', (sql) =>
          sql`DELETE FROM sessions WHERE id = ${found.sessionId}`
        )
        .catch(() => {});
      await storage
        .getRegistry()
        .markDeleted('site_data', 'session', found.sessionId)
        .catch(() => {});
      clearSessionCookie(req, res, 'user');
      res.status(401).json({
        error: 'تم حذف هذا الحساب.',
        code: 'ACCOUNT_DELETED',
      });
      return;
    }

    const { sessionNodeId, sessionRow, userRow } = found;
    if (userRow.is_banned) {
      const banReason = typeof userRow.ban_reason === 'string' ? userRow.ban_reason.trim() : '';
      clearSessionCookie(req, res, 'user');
      res.status(403).json({
        error: formatBannedAccountError(banReason),
        code: 'ACCOUNT_BANNED',
        banned: true,
        banReason: banReason || null,
      });
      return;
    }

    const sessionId = String(sessionRow.session_id);
    const userId = String(userRow.id);

    if (!timingSafeHashEquals(String(sessionRow.token_hash), verified.tokenHash)) {
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    const metadata = decryptSessionMetadata(
      sessionRow.encrypted_payload ? String(sessionRow.encrypted_payload) : null,
      sessionId,
      userId,
      'user'
    );
    const storage = getStorageManager();
    if (!metadata) {
      await storage
        .executeOnNode('site_data', sessionNodeId, 'write', (sql) =>
          sql`DELETE FROM sessions WHERE id = ${sessionId}`
        )
        .catch(() => {});
      clearSessionCookie(req, res, 'user');
      res.status(401).json({ error: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.' });
      return;
    }

    const lastActiveMs = new Date(String(sessionRow.last_active_at)).getTime();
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
      void storage
        .executeOnNode('site_data', sessionNodeId, 'write', (sql) => sql`
          UPDATE sessions
          SET last_active_at = ${nowIso},
              encrypted_payload = ${refreshedEnvelope}
          WHERE id = ${sessionId}
        `)
        .catch(() => {});
      if (extracted.source === 'cookie') {
        setSessionCookie(req, res, 'user', token, PERSISTENT_COOKIE_MAX_AGE_SECONDS);
      }
    }

    const callerIsAdmin = isAdminNumber(String(userRow.numio_number ?? ''));
    const portalHeaderRaw = req.headers['x-admin-portal-token'];
    const portalToken = Array.isArray(portalHeaderRaw)
      ? portalHeaderRaw[0]
      : typeof portalHeaderRaw === 'string'
        ? portalHeaderRaw.trim()
        : '';

    if (portalToken) {
      if (!callerIsAdmin) {
        res.status(403).json({ error: 'غير مصرح لك باستخدام بوابة الدخول.' });
        return;
      }
      const verifiedPortal = verifyPortalToken(portalToken, sessionId);
      if (!verifiedPortal) {
        res.status(401).json({ error: 'انتهت صلاحية جلسة بوابة الدخول، يرجى العودة للوحة التحكم.' });
        return;
      }
      const targetRow = await findUserRowById(verifiedPortal.targetUserId);
      if (!targetRow) {
        res.status(404).json({ error: 'الحساب المطلوب غير موجود.' });
        return;
      }
      req.user = mapUserRowToAuthenticatedUser(targetRow);
      req.sessionId = sessionId;
      req.sessionTokenHash = verified.tokenHash;
      req.isAdminPortalSession = true;
      next();
      return;
    }

    req.user = mapUserRowToAuthenticatedUser(userRow);
    req.sessionId = sessionId;
    req.sessionTokenHash = verified.tokenHash;
    next();
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      res.status(503).json({ error: err.message || MISSING_STORAGE_CONFIG_MESSAGE });
      return;
    }
    if (err instanceof ShardUnavailableError) {
      res.status(503).json({ error: err.message });
      return;
    }
    console.error('Authentication check failed:', JSON.stringify(formatDatabaseError(err)));
    res.status(500).json({ error: 'تعذر التحقق من الجلسة حالياً.' });
  }
}
