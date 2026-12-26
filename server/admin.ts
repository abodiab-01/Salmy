import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  authenticateSessionToken,
  hashToken,
  isAdminNumber,
  timingSafeHashEquals,
  verifyPassword,
} from './auth.ts';
import {
  DatabaseConfigError,
  MISSING_PANEL_STORAGE_MESSAGE,
  ensurePanelSchema,
  formatDatabaseError,
  getStorageManager,
  isPanelDatabaseConfigured,
} from './db.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
import {
  buildRequestContextHashes,
  clearSessionCookie,
  decryptSessionMetadata,
  encryptSessionMetadata,
  ensureSessionVaultReady,
  extractTokenWithSource,
  getSessionKeyVersion,
  mintSignedSessionToken,
  setSessionCookie,
  verifyAndHashSessionToken,
  verifyCookieCsrf,
} from './sessionVault.ts';

const ADMIN_SESSION_TTL_HOURS = 12;
const ADMIN_SESSION_TTL_SECONDS = ADMIN_SESSION_TTL_HOURS * 60 * 60;
const ADMIN_IDLE_MS = 2 * 60 * 60 * 1000; // 2-hour idle expiry
const ADMIN_REFRESH_INTERVAL_MS = 2 * 60 * 1000;
const MAX_ACTIVE_ADMIN_SESSIONS = 5;
const ADMIN_OWNER_AAD = 'numio-admin';

declare global {
  namespace Express {
    interface Request {
      adminSessionId?: string;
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
  if (!isPanelDatabaseConfigured()) {
    return { configured: false, source: 'none' };
  }
  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'read', (sql) =>
    sql`SELECT 1 FROM admin_credentials WHERE id = 1 LIMIT 1`
  );
  if (rows.length > 0) {
    return { configured: true, source: 'database' };
  }
  return { configured: false, source: 'none' };
}

export async function verifyAdminPasscode(passcode: string): Promise<boolean> {
  const envPasscode = getEnvAdminPasscode();
  if (envPasscode) {
    return timingSafeHashEquals(hashToken(passcode), hashToken(envPasscode));
  }

  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'read', (sql) =>
    sql`SELECT password_hash FROM admin_credentials WHERE id = 1 LIMIT 1`
  );
  if (rows.length === 0) {
    return false;
  }
  return verifyPassword(passcode, String(rows[0].password_hash));
}

export async function createAdminSession(req?: Request, res?: Response): Promise<string> {
  await ensurePanelSchema();
  await ensureSessionVaultReady();
  const storage = getStorageManager();
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000).toISOString();

  const { rawToken, tokenHash } = mintSignedSessionToken(sessionId, 'admin');
  const { uaHash, ipHash } = buildRequestContextHashes(req);
  const encryptedPayload = encryptSessionMetadata(sessionId, ADMIN_OWNER_AAD, {
    scope: 'admin',
    uaHash,
    ipHash,
    createdAt: nowIso,
    lastActiveAt: nowIso,
    rotationCount: 0,
  });

  await storage
    .queryAll(
      'panel_data',
      (sql) => sql`
        DELETE FROM admin_sessions
        WHERE expires_at <= NOW() OR revoked_at IS NOT NULL
      `,
      { strict: false, kind: 'write' }
    )
    .catch(() => {});

  try {
    const { results } = await storage.queryAll(
      'panel_data',
      (sql) => sql`
        SELECT id, last_active_at FROM admin_sessions
        ORDER BY last_active_at DESC
        LIMIT ${MAX_ACTIVE_ADMIN_SESSIONS + 5}
      `,
      { strict: false }
    );
    const list = results
      .flatMap((r) =>
        r.value.map((row) => ({
          id: String(row.id),
          nodeId: r.nodeId,
          lastActiveAt: new Date(String(row.last_active_at)).getTime(),
        }))
      )
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);

    for (const old of list.slice(MAX_ACTIVE_ADMIN_SESSIONS - 1)) {
      await storage
        .executeOnNode('panel_data', old.nodeId, 'write', (sql) =>
          sql`DELETE FROM admin_sessions WHERE id = ${old.id}`
        )
        .catch(() => {});
      await storage.getRegistry().markDeleted('panel_data', 'admin_session', old.id).catch(() => {});
    }
  } catch {
    // Non-fatal pruning
  }

  await storage.write({
    poolGroup: 'panel_data',
    entityType: 'admin_session',
    recordId: sessionId,
    idempotencyKey: `admin-session:${sessionId}`,
    payloadSizeBytes: Buffer.byteLength(encryptedPayload, 'utf8'),
    writeFn: async ({ client }) => {
      if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
      await client`
        INSERT INTO admin_sessions (
          id,
          token_hash,
          encrypted_payload,
          key_version,
          last_active_at,
          expires_at
        )
        VALUES (
          ${sessionId},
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
    setSessionCookie(req, res, 'admin', rawToken, ADMIN_SESSION_TTL_SECONDS);
  }

  return rawToken;
}

export async function revokeAdminSessionByHash(
  tokenHash: string | undefined,
  req?: Request,
  res?: Response
): Promise<void> {
  if (tokenHash && isPanelDatabaseConfigured()) {
    const storage = getStorageManager();
    const { results } = await storage.queryAll(
      'panel_data',
      (sql) => sql`DELETE FROM admin_sessions WHERE token_hash = ${tokenHash} RETURNING id`,
      { strict: false, kind: 'write' }
    );
    for (const r of results) {
      for (const row of r.value) {
        await storage
          .getRegistry()
          .markDeleted('panel_data', 'admin_session', String(row.id))
          .catch(() => {});
      }
    }
  }
  if (req && res) {
    clearSessionCookie(req, res, 'admin');
  }
}

export async function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // First check if an authenticated regular user session belongs to ADMIN_NUMBER
  const userExtracted = extractTokenWithSource(req, 'user');
  if (userExtracted) {
    if (userExtracted.source === 'cookie' && !verifyCookieCsrf(req)) {
      res.status(403).json({ error: 'تم رفض الطلب لأسباب أمنية.' });
      return;
    }
    try {
      const userAuth = await authenticateSessionToken(userExtracted.token);
      if (userAuth && isAdminNumber(userAuth.user.numioNumber)) {
        req.user = userAuth.user;
        req.sessionId = userAuth.sessionId;
        req.sessionTokenHash = userAuth.tokenHash;
        next();
        return;
      }
    } catch {
      // Fall through to admin session check
    }
  }

  const extracted = extractTokenWithSource(req, 'admin');
  if (!extracted) {
    res.status(401).json({ error: 'غير مصرح لك بالوصول إلى لوحة التحكم.' });
    return;
  }

  if (extracted.source === 'cookie' && !verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'تم رفض الطلب لأسباب أمنية.' });
    return;
  }

  const token = extracted.token;

  try {
    await ensurePanelSchema();
    await ensureSessionVaultReady();

    const verified = verifyAndHashSessionToken(token, 'admin');
    if (!verified) {
      clearSessionCookie(req, res, 'admin');
      res.status(401).json({ error: 'انتهت جلسة لوحة التحكم، يرجى الدخول مجدداً.' });
      return;
    }

    const storage = getStorageManager();
    const resolved = await storage.resolveNodeForRecord(
      'panel_data',
      'admin_session',
      verified.sessionId
    );
    let sessionNodeId = resolved.nodeId;
    let rows = await storage.executeOnNode('panel_data', resolved.nodeId, 'read', (sql) => sql`
      SELECT id, token_hash, encrypted_payload, last_active_at
      FROM admin_sessions
      WHERE id = ${verified.sessionId}
        AND token_hash = ${verified.tokenHash}
        AND revoked_at IS NULL
        AND expires_at > NOW()
      LIMIT 1
    `);

    if (rows.length === 0 && !resolved.registered) {
      const { results } = await storage.queryAll(
        'panel_data',
        (sql) => sql`
          SELECT id, token_hash, encrypted_payload, last_active_at
          FROM admin_sessions
          WHERE id = ${verified.sessionId}
            AND token_hash = ${verified.tokenHash}
            AND revoked_at IS NULL
            AND expires_at > NOW()
          LIMIT 1
        `,
        { strict: true }
      );
      const hit = results.find((r) => r.value.length > 0);
      if (hit) {
        sessionNodeId = hit.nodeId;
        rows = hit.value;
      }
    }

    if (rows.length === 0) {
      clearSessionCookie(req, res, 'admin');
      res.status(401).json({ error: 'انتهت جلسة لوحة التحكم، يرجى الدخول مجدداً.' });
      return;
    }

    const row = rows[0];
    const sessionId = String(row.id);

    if (!timingSafeHashEquals(String(row.token_hash), verified.tokenHash)) {
      clearSessionCookie(req, res, 'admin');
      res.status(401).json({ error: 'انتهت جلسة لوحة التحكم، يرجى الدخول مجدداً.' });
      return;
    }

    const metadata = decryptSessionMetadata(
      row.encrypted_payload ? String(row.encrypted_payload) : null,
      sessionId,
      ADMIN_OWNER_AAD,
      'admin'
    );
    if (!metadata) {
      await storage
        .executeOnNode('panel_data', sessionNodeId, 'write', (sql) =>
          sql`DELETE FROM admin_sessions WHERE id = ${sessionId}`
        )
        .catch(() => {});
      clearSessionCookie(req, res, 'admin');
      res.status(401).json({ error: 'انتهت جلسة لوحة التحكم، يرجى الدخول مجدداً.' });
      return;
    }

    const lastActiveMs = new Date(String(row.last_active_at)).getTime();
    const nowMs = Date.now();
    if (Number.isFinite(lastActiveMs) && nowMs - lastActiveMs > ADMIN_IDLE_MS) {
      await storage
        .executeOnNode('panel_data', sessionNodeId, 'write', (sql) =>
          sql`DELETE FROM admin_sessions WHERE id = ${sessionId}`
        )
        .catch(() => {});
      clearSessionCookie(req, res, 'admin');
      res.status(401).json({ error: 'انتهت جلسة الإدارة بسبب عدم النشاط.' });
      return;
    }

    if (!Number.isFinite(lastActiveMs) || nowMs - lastActiveMs >= ADMIN_REFRESH_INTERVAL_MS) {
      const nowIso = new Date(nowMs).toISOString();
      const { uaHash, ipHash } = buildRequestContextHashes(req);
      const refreshedEnvelope = encryptSessionMetadata(sessionId, ADMIN_OWNER_AAD, {
        ...metadata,
        uaHash: uaHash || metadata.uaHash,
        ipHash: ipHash || metadata.ipHash,
        lastActiveAt: nowIso,
      });
      void storage
        .executeOnNode('panel_data', sessionNodeId, 'write', (sql) => sql`
          UPDATE admin_sessions
          SET last_active_at = ${nowIso},
              encrypted_payload = ${refreshedEnvelope}
          WHERE id = ${sessionId}
        `)
        .catch(() => {});
    }

    req.adminSessionId = sessionId;
    req.adminSessionTokenHash = verified.tokenHash;
    next();
  } catch (err) {
    if (err instanceof DatabaseConfigError) {
      res.status(503).json({ error: err.message || MISSING_PANEL_STORAGE_MESSAGE });
      return;
    }
    if (err instanceof ShardUnavailableError) {
      res.status(503).json({ error: err.message });
      return;
    }
    console.error('Admin session verification failed:', JSON.stringify(formatDatabaseError(err)));
    res.status(500).json({ error: 'تعذر التحقق من جلسة الإدارة.' });
  }
}
