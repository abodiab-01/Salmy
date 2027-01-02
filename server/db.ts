import crypto from 'node:crypto';
import type { NeonQueryFunction } from '@neondatabase/serverless';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
import { getStorageManager } from './sharding/storageManager.ts';

export const MISSING_STORAGE_CONFIG_MESSAGE =
  'لم يتم إعداد قواعد البيانات بعد. أضف متغير STORAGE_CONFIG بصيغة JSON متضمناً القسم "database" (DATABASE_URL1، DATABASE_URL2، ...).';

export const MISSING_PANEL_STORAGE_MESSAGE =
  'لم يتم إعداد قواعد البيانات بعد. أضف متغير STORAGE_CONFIG بصيغة JSON متضمناً القسم "database" لتشغيل لوحة التحكم.';

export class DatabaseConfigError extends Error {
  constructor(message = MISSING_STORAGE_CONFIG_MESSAGE) {
    super(message);
    this.name = 'DatabaseConfigError';
  }
}

export class DatabaseQueryError extends Error {
  constructor(message = 'Database operation failed', options?: ErrorOptions) {
    super(message, options);
    this.name = 'DatabaseQueryError';
  }
}

export interface FormattedDatabaseError {
  name: string;
  message: string;
  code: string;
  detail?: string;
  hint?: string;
  causeName?: string;
  causeMessage?: string;
  causeCode?: string;
}

function redactDatabaseErrorText(raw: unknown): string {
  const str = typeof raw === 'string' ? raw : '';
  if (!str) return '';
  return str
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
    .replace(/((?:password|pwd|secret|token|api[_-]?key|accesskeyid|secretaccesskey)\s*[=:]\s*)[^\s&'",}]+/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[^\s'"]+/gi, 'Bearer [REDACTED]')
    .slice(0, 400);
}

/**
 * Extracts diagnostic metadata (name, redacted message, PG code/detail/hint, cause)
 * without ever exposing database credentials, passwords, AWS keys, or session tokens in logs.
 */
export function formatDatabaseError(err: unknown): FormattedDatabaseError {
  const obj = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : null;
  const name = err instanceof Error ? err.name : typeof obj?.name === 'string' ? obj.name : 'UnknownError';
  const message = redactDatabaseErrorText(err instanceof Error ? err.message : obj?.message ?? String(err ?? ''));
  const code = typeof obj?.code === 'string' || typeof obj?.code === 'number' ? String(obj.code) : '';
  const detail = typeof obj?.detail === 'string' ? redactDatabaseErrorText(obj.detail) : undefined;
  const hint = typeof obj?.hint === 'string' ? redactDatabaseErrorText(obj.hint) : undefined;

  const cause =
    obj && 'cause' in obj && typeof obj.cause === 'object' && obj.cause !== null
      ? (obj.cause as Record<string, unknown>)
      : null;
  const causeName = cause
    ? cause instanceof Error
      ? cause.name
      : typeof cause.name === 'string'
        ? cause.name
        : 'UnknownCause'
    : undefined;
  const causeMessage = cause
    ? redactDatabaseErrorText(cause instanceof Error ? cause.message : cause.message ?? '')
    : undefined;
  const causeCode =
    cause && (typeof cause.code === 'string' || typeof cause.code === 'number')
      ? String(cause.code)
      : undefined;

  return {
    name,
    message,
    code,
    ...(detail ? { detail } : {}),
    ...(hint ? { hint } : {}),
    ...(causeName ? { causeName } : {}),
    ...(causeMessage ? { causeMessage } : {}),
    ...(causeCode ? { causeCode } : {}),
  };
}

export const DEFAULT_ALLOWED_PREFIXES = [
  '01',
  '02',
  '03',
  '04',
  '05',
  '06',
  '07',
  '08',
  '09',
  '10',
  '11',
  '12',
  '15',
  '20',
  '25',
  '30',
  '35',
  '40',
  '45',
  '50',
];

export interface SiteConfig {
  registrationOpen: boolean;
  maintenanceMode: boolean;
  callsEnabled: boolean;
  attachmentsEnabled: boolean;
  requirePasswordOnSignup: boolean;
  siteNotice: string;
}

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  registrationOpen: true,
  maintenanceMode: false,
  callsEnabled: true,
  attachmentsEnabled: true,
  requirePasswordOnSignup: false,
  siteNotice: '',
};

export function sanitizeSiteConfig(input: unknown): SiteConfig {
  let parsed = input;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  const src = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  return {
    registrationOpen:
      typeof src.registrationOpen === 'boolean'
        ? src.registrationOpen
        : DEFAULT_SITE_CONFIG.registrationOpen,
    maintenanceMode:
      typeof src.maintenanceMode === 'boolean'
        ? src.maintenanceMode
        : DEFAULT_SITE_CONFIG.maintenanceMode,
    callsEnabled:
      typeof src.callsEnabled === 'boolean'
        ? src.callsEnabled
        : DEFAULT_SITE_CONFIG.callsEnabled,
    attachmentsEnabled:
      typeof src.attachmentsEnabled === 'boolean'
        ? src.attachmentsEnabled
        : DEFAULT_SITE_CONFIG.attachmentsEnabled,
    requirePasswordOnSignup:
      typeof src.requirePasswordOnSignup === 'boolean'
        ? src.requirePasswordOnSignup
        : DEFAULT_SITE_CONFIG.requirePasswordOnSignup,
    siteNotice: typeof src.siteNotice === 'string' ? src.siteNotice.trim().slice(0, 280) : '',
  };
}

// Track initialized schema fingerprint per pool & node (never cache across config changes)
let readySiteFingerprint: string | null = null;
let readyPanelFingerprint: string | null = null;
let seededAdminFingerprint: string | null = null;
const readySiteNodeKeys = new Set<string>();
const readyPanelNodeKeys = new Set<string>();
let siteInitPromise: { fp: string; promise: Promise<void> } | null = null;
let panelInitPromise: { fp: string; promise: Promise<void> } | null = null;

export function resetSchemaReadyCache(): void {
  readySiteFingerprint = null;
  readyPanelFingerprint = null;
  seededAdminFingerprint = null;
  readySiteNodeKeys.clear();
  readyPanelNodeKeys.clear();
  siteInitPromise = null;
  panelInitPromise = null;
}

export function isDatabaseConfigured(): boolean {
  return getStorageManager().isPoolConfigured('site_data');
}

export function isPanelDatabaseConfigured(): boolean {
  return getStorageManager().isPoolConfigured('panel_data');
}

export function sanitizePrefixes(input: unknown): string[] {
  let parsed = input;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  if (!Array.isArray(parsed)) return [...DEFAULT_ALLOWED_PREFIXES];
  const unique = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (/^\d{1,3}$/.test(clean)) {
      unique.add(clean);
    }
  }
  const list = Array.from(unique).sort((a, b) => a.length - b.length || a.localeCompare(b));
  return list.length > 0 ? list : [...DEFAULT_ALLOWED_PREFIXES];
}

export function matchesAllowedPrefix(numioNumber: string, allowedPrefixes: string[]): boolean {
  if (!/^\d{11}$/.test(numioNumber)) return false;
  const pool = allowedPrefixes.length > 0 ? allowedPrefixes : DEFAULT_ALLOWED_PREFIXES;
  return pool.some((prefix) => /^\d{1,3}$/.test(prefix) && numioNumber.startsWith(prefix));
}

export function generateRandomNumioNumber(prefixes: string[]): string {
  const valid = prefixes.map((p) => p.trim()).filter((p) => /^\d{1,3}$/.test(p));
  const pool = valid.length > 0 ? valid : DEFAULT_ALLOWED_PREFIXES;
  const prefix = pool[crypto.randomInt(0, pool.length)];
  const remainingLen = Math.max(0, 11 - prefix.length);
  let suffix = '';
  for (let i = 0; i < remainingLen; i++) {
    suffix += crypto.randomInt(0, 10).toString();
  }
  return `${prefix}${suffix}`;
}

export async function getAllowedPrefixes(): Promise<string[]> {
  if (!isDatabaseConfigured()) {
    return [...DEFAULT_ALLOWED_PREFIXES];
  }
  await ensureSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('site_data');
  const rows = await storage.executeOnNode('site_data', primary.nodeId, 'read', (sql) =>
    sql`SELECT value FROM app_settings WHERE key = 'allowed_prefixes' LIMIT 1`
  );
  if (rows.length === 0) {
    return [...DEFAULT_ALLOWED_PREFIXES];
  }
  return sanitizePrefixes(rows[0].value);
}

export async function saveAllowedPrefixes(prefixes: string[]): Promise<string[]> {
  const clean = Array.from(
    new Set(prefixes.map((p) => p.trim()).filter((p) => /^\d{1,3}$/.test(p)))
  ).sort((a, b) => a.length - b.length || a.localeCompare(b));
  if (clean.length === 0) {
    throw new Error('يجب تحديد بادئة واحدة مسموحة على الأقل (من خانة واحدة إلى 3 خانات).');
  }
  await ensureSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('site_data');
  const jsonValue = JSON.stringify(clean);
  await storage.executeOnNode('site_data', primary.nodeId, 'write', (sql) => sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ('allowed_prefixes', ${jsonValue}::jsonb, NOW())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = NOW()
  `);
  return clean;
}

export async function getSiteConfig(): Promise<SiteConfig> {
  if (!isDatabaseConfigured()) {
    return { ...DEFAULT_SITE_CONFIG };
  }
  await ensureSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('site_data');
  const rows = await storage.executeOnNode('site_data', primary.nodeId, 'read', (sql) =>
    sql`SELECT value FROM app_settings WHERE key = 'site_config' LIMIT 1`
  );
  if (rows.length === 0) {
    return { ...DEFAULT_SITE_CONFIG };
  }
  return sanitizeSiteConfig(rows[0].value);
}

export async function saveSiteConfig(patch: Partial<SiteConfig>): Promise<SiteConfig> {
  await ensureSchema();
  const current = await getSiteConfig();
  const next = sanitizeSiteConfig({ ...current, ...patch });
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('site_data');
  await storage.executeOnNode('site_data', primary.nodeId, 'write', (sql) => sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ('site_config', ${JSON.stringify(next)}::jsonb, NOW())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = NOW()
  `);
  return next;
}

/**
 * Writes an admin audit log strictly to the isolated `panel_data` pool via StorageManager.
 * NEVER writes panel audit entries into `site_data`.
 */
export async function writeAdminAuditLog(params: {
  actorLabel: string;
  action: string;
  target?: string | null;
  details?: string | null;
}): Promise<void> {
  if (!isPanelDatabaseConfigured()) return;
  try {
    await ensurePanelSchema();
    const storage = getStorageManager();
    const logId = crypto.randomUUID();
    await storage.write({
      poolGroup: 'panel_data',
      entityType: 'admin_audit_log',
      recordId: logId,
      idempotencyKey: `audit:${logId}`,
      payloadSizeBytes:
        Buffer.byteLength(params.actorLabel, 'utf8') +
        Buffer.byteLength(params.action, 'utf8') +
        Buffer.byteLength(params.target ?? '', 'utf8') +
        Buffer.byteLength(params.details ?? '', 'utf8'),
      writeFn: async ({ client }) => {
        if (!client) throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
        await client`
          INSERT INTO admin_audit_logs (id, actor_label, action, target, details)
          VALUES (
            ${logId},
            ${params.actorLabel.slice(0, 80)},
            ${params.action.slice(0, 80)},
            ${params.target ? params.target.slice(0, 120) : null},
            ${params.details ? params.details.slice(0, 320) : null}
          )
        `;
        return logId;
      },
    });
  } catch {
    // Non-fatal audit write
  }
}

/**
 * Allocates a unique Salmy number checked strictly across ALL `site_data` shards.
 */
export async function generateUniqueNumioNumber(): Promise<{
  numioNumber: string;
  allowedPrefixes: string[];
  verifiedUnique: boolean;
}> {
  if (!isDatabaseConfigured()) {
    const allowedPrefixes = [...DEFAULT_ALLOWED_PREFIXES];
    return {
      numioNumber: generateRandomNumioNumber(allowedPrefixes),
      allowedPrefixes,
      verifiedUnique: false,
    };
  }
  await ensureSchema();
  const storage = getStorageManager();
  const allowedPrefixes = await getAllowedPrefixes();
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const candidate = generateRandomNumioNumber(allowedPrefixes);
    const { results } = await storage.queryAll(
      'site_data',
      (sql) => sql`SELECT 1 FROM users WHERE numio_number = ${candidate} LIMIT 1`,
      { strict: true }
    );
    const existsAnywhere = results.some((r) => r.value.length > 0);
    if (!existsAnywhere) {
      return { numioNumber: candidate, allowedPrefixes, verifiedUnique: true };
    }
  }
  throw new DatabaseQueryError('Unable to allocate unique Salmy number');
}

function buildInitialAdminHash(): string {
  const envAdminPassword = process.env.ADMIN_ACCOUNT_PASSWORD?.trim();
  if (envAdminPassword && envAdminPassword.length >= 6) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(envAdminPassword, salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
  }
  // Pre-hashed bootstrap digest for the requested initial admin account
  return 'scrypt$9028ca1d90d1eb5917138a30afb725f9$36ea6447420a9b24ebce3b840494a9231fe72a378beb7d7576be5885d75481ba9aa095656f526420d2e6be47605be78d7fc3ae83d269c149aaac7fe952d450b4';
}

async function initSiteNodeSchema(sql: NeonQueryFunction<false, false>): Promise<void> {
  // Multi-shard-safe DDL: omits cross-shard FOREIGN KEY constraints so users on db1
  // can communicate seamlessly with users on db2 and attach media stored in images (Object Storage).
  await sql.transaction([
    sql`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        numio_number TEXT UNIQUE,
        display_name TEXT NOT NULL DEFAULT 'عضو Salmy',
        email TEXT UNIQUE,
        password_hash TEXT,
        contact_method TEXT,
        contact_value TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS numio_number TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_method TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_value TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_encrypted TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_secret_encrypted TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_call TEXT NOT NULL DEFAULT 'contacts'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_version BIGINT NOT NULL DEFAULT 0`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_see_avatar TEXT NOT NULL DEFAULT 'everyone'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_see_online TEXT NOT NULL DEFAULT 'everyone'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_see_last_seen TEXT NOT NULL DEFAULT 'everyone'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_see_typing TEXT NOT NULL DEFAULT 'everyone'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_see_feed TEXT NOT NULL DEFAULT 'everyone'`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_named_account BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_vip BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS vip_tier TEXT NOT NULL DEFAULT 'none'`,
    sql`UPDATE users SET vip_tier = 'vip2' WHERE is_vip = TRUE AND (vip_tier IS NULL OR vip_tier = 'none')`,
    sql`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`,
    sql`ALTER TABLE users ALTER COLUMN contact_method DROP NOT NULL`,
    sql`ALTER TABLE users ALTER COLUMN contact_value DROP NOT NULL`,
    sql`
      CREATE TABLE IF NOT EXISTS user_avatars (
        user_id UUID PRIMARY KEY,
        mime_type TEXT NOT NULL,
        size_bytes INT NOT NULL,
        content_base64 TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE UNIQUE INDEX IF NOT EXISTS users_numio_number_idx
      ON users(numio_number)
      WHERE numio_number IS NOT NULL
    `,
    sql`
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx
      ON users(email)
      WHERE email IS NOT NULL
    `,
    sql`
      CREATE TABLE IF NOT EXISTS sessions (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        encrypted_payload TEXT,
        key_version INT NOT NULL DEFAULT 1,
        last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS encrypted_payload TEXT`,
    sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS key_version INT NOT NULL DEFAULT 1`,
    sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
    sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ`,
    sql`CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id)`,
    sql`CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at)`,
    sql`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      INSERT INTO app_settings (key, value)
      VALUES ('allowed_prefixes', ${JSON.stringify(DEFAULT_ALLOWED_PREFIXES)}::jsonb)
      ON CONFLICT (key) DO NOTHING
    `,
    sql`
      INSERT INTO app_settings (key, value)
      VALUES ('site_config', ${JSON.stringify(DEFAULT_SITE_CONFIG)}::jsonb)
      ON CONFLICT (key) DO NOTHING
    `,
    sql`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        owner_user_id UUID,
        peer_user_id UUID,
        peer_numio_number TEXT,
        name TEXT NOT NULL,
        initials TEXT NOT NULL,
        avatar TEXT NOT NULL,
        subtitle TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS peer_user_id UUID`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS peer_numio_number TEXT`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS pinned_message_id UUID`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS is_group BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS group_invite_code TEXT`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS group_owner_id UUID`,
    sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS group_description TEXT NOT NULL DEFAULT ''`,
    sql`CREATE UNIQUE INDEX IF NOT EXISTS threads_group_invite_code_idx ON threads(group_invite_code) WHERE group_invite_code IS NOT NULL`,
    sql`CREATE INDEX IF NOT EXISTS threads_owner_idx ON threads(owner_user_id)`,
    sql`
      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL,
        user_id UUID NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')) DEFAULT 'member',
        last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (group_id, user_id)
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS group_members_user_idx ON group_members(user_id)`,
    sql`
      CREATE TABLE IF NOT EXISTS contacts (
        id UUID PRIMARY KEY,
        owner_user_id UUID NOT NULL,
        contact_user_id UUID,
        contact_numio_number TEXT NOT NULL,
        nickname TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (owner_user_id, contact_numio_number)
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS contacts_owner_idx ON contacts(owner_user_id)`,
    sql`
      CREATE TABLE IF NOT EXISTS message_attachments (
        id UUID PRIMARY KEY,
        owner_user_id UUID NOT NULL,
        peer_user_id UUID,
        kind TEXT NOT NULL CHECK (kind IN ('image', 'file', 'audio', 'video')),
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INT NOT NULL,
        duration_sec INT,
        content_base64 TEXT,
        media_object_id TEXT,
        media_shard_id TEXT,
        is_view_once BOOLEAN NOT NULL DEFAULT FALSE,
        view_once_opened_at TIMESTAMPTZ,
        view_once_opened_by UUID,
        view_once_deleted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS media_object_id TEXT`,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS media_shard_id TEXT`,
    sql`ALTER TABLE message_attachments ALTER COLUMN content_base64 DROP NOT NULL`,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS is_view_once BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS view_once_opened_at TIMESTAMPTZ`,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS view_once_opened_by UUID`,
    sql`ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS view_once_deleted_at TIMESTAMPTZ`,
    sql`ALTER TABLE message_attachments DROP CONSTRAINT IF EXISTS message_attachments_kind_check`,
    sql`ALTER TABLE message_attachments ADD CONSTRAINT message_attachments_kind_check CHECK (kind IN ('image', 'file', 'audio', 'video'))`,
    sql`
      CREATE INDEX IF NOT EXISTS message_attachments_owner_idx
      ON message_attachments(owner_user_id)
    `,
    sql`
      CREATE INDEX IF NOT EXISTS message_attachments_view_once_idx
      ON message_attachments(created_at DESC)
      WHERE is_view_once = TRUE
    `,
    sql`
      CREATE TABLE IF NOT EXISTS messages (
        id UUID PRIMARY KEY,
        thread_id TEXT NOT NULL,
        user_id UUID,
        sender TEXT NOT NULL CHECK (sender IN ('me', 'them')),
        body TEXT NOT NULL,
        attachment_id UUID,
        source_message_id UUID,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_id UUID`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_message_id UUID`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_for_all BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS call_meta JSONB`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_user_id UUID`,
    sql`ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_system BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`CREATE INDEX IF NOT EXISTS messages_thread_id_created_idx ON messages(thread_id, created_at)`,
    sql`
      CREATE INDEX IF NOT EXISTS messages_source_message_id_idx
      ON messages(source_message_id)
      WHERE source_message_id IS NOT NULL
    `,
    sql`
      CREATE TABLE IF NOT EXISTS group_message_deletions (
        message_id UUID NOT NULL,
        user_id UUID NOT NULL,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (message_id, user_id)
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS blocked_users (
        id UUID PRIMARY KEY,
        blocker_user_id UUID NOT NULL,
        blocked_user_id UUID,
        blocked_numio_number TEXT NOT NULL,
        display_label TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (blocker_user_id, blocked_numio_number)
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS blocked_users_blocker_idx ON blocked_users(blocker_user_id)`,
    sql`CREATE INDEX IF NOT EXISTS blocked_users_blocked_number_idx ON blocked_users(blocked_numio_number)`,
    sql`
      CREATE TABLE IF NOT EXISTS call_logs (
        id UUID PRIMARY KEY,
        caller_user_id UUID,
        callee_user_id UUID,
        call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
        status TEXT NOT NULL,
        duration_sec INT NOT NULL DEFAULT 0,
        caller_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        callee_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS caller_deleted BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS callee_deleted BOOLEAN NOT NULL DEFAULT FALSE`,
    sql`CREATE INDEX IF NOT EXISTS call_logs_created_idx ON call_logs(created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS call_logs_caller_idx ON call_logs(caller_user_id, created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS call_logs_callee_idx ON call_logs(callee_user_id, created_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS feed_posts (
        id UUID PRIMARY KEY,
        author_user_id UUID NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        media_kind TEXT CHECK (media_kind IN ('image', 'video')),
        media_mime_type TEXT,
        media_file_name TEXT,
        media_size_bytes INT,
        media_object_id TEXT,
        media_shard_id TEXT,
        media_base64 TEXT,
        duration_minutes INT NOT NULL CHECK (duration_minutes >= 1 AND duration_minutes <= 20160),
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS feed_posts_expires_at_idx ON feed_posts(expires_at)`,
    sql`CREATE INDEX IF NOT EXISTS feed_posts_created_at_idx ON feed_posts(created_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS feed_reactions (
        post_id UUID NOT NULL,
        user_id UUID NOT NULL,
        emoji TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (post_id, user_id)
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS feed_reactions_post_idx ON feed_reactions(post_id)`,
    sql`
      CREATE TABLE IF NOT EXISTS feed_comments (
        id UUID PRIMARY KEY,
        post_id UUID NOT NULL,
        author_user_id UUID NOT NULL,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS feed_comments_post_idx ON feed_comments(post_id, created_at ASC)`,
  ]);
}

async function initPanelNodeSchema(sql: NeonQueryFunction<false, false>): Promise<void> {
  await sql.transaction([
    sql`
      CREATE TABLE IF NOT EXISTS admin_credentials (
        id INT PRIMARY KEY CHECK (id = 1),
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS admin_sessions (
        id UUID PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        encrypted_payload TEXT,
        key_version INT NOT NULL DEFAULT 1,
        last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS encrypted_payload TEXT`,
    sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS key_version INT NOT NULL DEFAULT 1`,
    sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
    sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ`,
    sql`CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at)`,
    sql`
      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id UUID PRIMARY KEY,
        actor_label TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        details TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS admin_audit_logs_created_idx ON admin_audit_logs(created_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS admin_trash (
        id UUID PRIMARY KEY,
        owner_user_id UUID,
        owner_numio_number TEXT NOT NULL,
        owner_display_name TEXT NOT NULL DEFAULT '',
        item_type TEXT NOT NULL CHECK (item_type IN ('message', 'thread', 'call')),
        title TEXT NOT NULL DEFAULT '',
        peer_numio_number TEXT,
        peer_name TEXT,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS admin_trash_owner_idx ON admin_trash(owner_numio_number, deleted_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS admin_trash_type_idx ON admin_trash(item_type, deleted_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS admin_trash_deleted_at_idx ON admin_trash(deleted_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS panel_attachments (
        id UUID PRIMARY KEY,
        owner_user_id UUID,
        peer_user_id UUID,
        kind TEXT NOT NULL CHECK (kind IN ('image', 'file', 'audio', 'video')),
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INT NOT NULL,
        duration_sec INT,
        media_pool_group TEXT NOT NULL CHECK (media_pool_group IN ('panel_media', 'site_media')) DEFAULT 'panel_media',
        media_object_id TEXT,
        media_shard_id TEXT,
        content_base64 TEXT,
        is_view_once BOOLEAN NOT NULL DEFAULT FALSE,
        view_once_opened_at TIMESTAMPTZ,
        view_once_opened_by UUID,
        view_once_deleted_at TIMESTAMPTZ,
        archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS panel_attachments_view_once_idx ON panel_attachments(created_at DESC) WHERE is_view_once = TRUE`,
    sql`CREATE INDEX IF NOT EXISTS panel_attachments_media_object_idx ON panel_attachments(media_pool_group, media_object_id) WHERE media_object_id IS NOT NULL`,
    sql`
      CREATE TABLE IF NOT EXISTS support_chats (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL,
        user_numio_number TEXT NOT NULL,
        user_display_name TEXT NOT NULL DEFAULT '',
        user_is_named BOOLEAN NOT NULL DEFAULT FALSE,
        user_is_verified BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL CHECK (status IN ('open', 'ended', 'deleted')) DEFAULT 'open',
        unread_for_admin INT NOT NULL DEFAULT 0,
        unread_for_user INT NOT NULL DEFAULT 0,
        last_message_text TEXT NOT NULL DEFAULT '',
        last_message_sender TEXT CHECK (last_message_sender IN ('user', 'admin')),
        last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMPTZ,
        ended_by_numio TEXT,
        user_hidden_at TIMESTAMPTZ,
        deleted_at TIMESTAMPTZ,
        deleted_by_numio TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS support_chats_user_idx ON support_chats(user_id, created_at DESC)`,
    sql`CREATE INDEX IF NOT EXISTS support_chats_status_idx ON support_chats(status, last_message_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS support_messages (
        id UUID PRIMARY KEY,
        chat_id UUID NOT NULL,
        sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'admin')),
        sender_user_id UUID,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS support_messages_chat_idx ON support_messages(chat_id, created_at ASC)`,
    sql`
      CREATE TABLE IF NOT EXISTS admin_activity_watches (
        user_id UUID PRIMARY KEY,
        numio_number TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        started_by TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS admin_activity_watches_enabled_idx ON admin_activity_watches(enabled, started_at DESC)`,
    sql`
      CREATE TABLE IF NOT EXISTS admin_activity_logs (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL,
        numio_number TEXT NOT NULL,
        category TEXT NOT NULL,
        source TEXT NOT NULL,
        level TEXT NOT NULL,
        action TEXT NOT NULL,
        action_en TEXT NOT NULL DEFAULT '',
        detail TEXT,
        meta JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`CREATE INDEX IF NOT EXISTS admin_activity_logs_user_created_idx ON admin_activity_logs(user_id, created_at DESC)`,
  ]);
}

/**
 * Ensures all PostgreSQL shards declared in `STORAGE_CONFIG.database` have the site schema initialized.
 * Never reads standalone `DATABASE_URL*` environment variables.
 */
export async function ensureSchema(): Promise<void> {
  const storage = getStorageManager();
  if (!storage.isPoolConfigured('site_data')) {
    throw new DatabaseConfigError(storage.getConfigError('site_data') ?? MISSING_STORAGE_CONFIG_MESSAGE);
  }
  const fp = storage.dbManager.getParsedStorageConfig().fingerprint;
  if (readySiteFingerprint === fp && fp !== 'none') {
    return;
  }

  if (siteInitPromise && siteInitPromise.fp === fp) {
    return siteInitPromise.promise;
  }

  const run = async () => {
    try {
      const nodes = storage.getPostgresNodes('site_data');
      let anyReady = false;
      for (const node of nodes) {
        const nodeKey = `${fp}:${node.config.id}`;
        if (readySiteNodeKeys.has(nodeKey)) {
          anyReady = true;
          continue;
        }
        await storage.executeOnNode('site_data', node.config.id, 'write', async (sql) => {
          await initSiteNodeSchema(sql);
          readySiteNodeKeys.add(nodeKey);
          anyReady = true;
        });
      }
      if (!anyReady) {
        throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
      }

      // Seed default ADMIN_NUMBER account idempotently once per config fingerprint
      if (seededAdminFingerprint !== fp) {
        const rawAdminNumber = (process.env.ADMIN_NUMBER?.trim() || '00100200300').replace(/\D/g, '');
        if (rawAdminNumber.length > 0) {
          try {
            const { results } = await storage.queryAll(
              'site_data',
              (sql) =>
                sql`SELECT id, password_hash, is_banned FROM users WHERE numio_number = ${rawAdminNumber} LIMIT 1`,
              { strict: true }
            );
            const existingMatch = results.find((r) => r.value.length > 0);
            if (!existingMatch) {
              const adminUserId = crypto.randomUUID();
              const passwordHash = buildInitialAdminHash();
              await storage.write({
                poolGroup: 'site_data',
                entityType: 'user',
                recordId: adminUserId,
                idempotencyKey: `seed-admin:${rawAdminNumber}`,
                writeFn: async ({ client }) => {
                  if (!client) throw new DatabaseConfigError();
                  await client`
                    INSERT INTO users (id, numio_number, display_name, email, password_hash)
                    VALUES (${adminUserId}, ${rawAdminNumber}, 'إدارة Salmy', NULL, ${passwordHash})
                  `;
                  return adminUserId;
                },
              });
            } else {
              const adminRow = existingMatch.value[0];
              const adminId = String(adminRow.id);
              if (!adminRow.password_hash) {
                const passwordHash = buildInitialAdminHash();
                await storage.executeOnNode('site_data', existingMatch.nodeId, 'write', (sql) => sql`
                  UPDATE users
                  SET password_hash = ${passwordHash},
                      is_banned = FALSE,
                      ban_reason = NULL,
                      banned_at = NULL
                  WHERE id = ${adminId}
                `);
              } else if (adminRow.is_banned) {
                await storage.executeOnNode('site_data', existingMatch.nodeId, 'write', (sql) => sql`
                  UPDATE users
                  SET is_banned = FALSE,
                      ban_reason = NULL,
                      banned_at = NULL
                  WHERE id = ${adminId}
                `);
              }
            }
            seededAdminFingerprint = fp;
          } catch (seedErr) {
            const info = formatDatabaseError(seedErr);
            if (info.code !== '23505') {
              console.error('Admin seed skipped due to DB error:', JSON.stringify(info));
            } else {
              seededAdminFingerprint = fp;
            }
          }
        } else {
          seededAdminFingerprint = fp;
        }
      }

      readySiteFingerprint = fp;
    } catch (err) {
      readySiteFingerprint = null;
      if (err instanceof DatabaseConfigError || err instanceof ShardUnavailableError) {
        throw err;
      }
      const info = formatDatabaseError(err);
      console.error('Database schema initialization failed:', JSON.stringify(info));
      throw new DatabaseQueryError('Failed to initialize site_data schema', { cause: err });
    } finally {
      if (siteInitPromise && siteInitPromise.fp === fp) {
        siteInitPromise = null;
      }
    }
  };

  const promise = run();
  siteInitPromise = { fp, promise };
  return promise;
}

/**
 * Ensures all PostgreSQL nodes in `STORAGE_CONFIG.database` have the panel schema initialized.
 * Nodes are shared across `site_data` and `panel_data` with logical `pool_group` scoping in Shard Registry.
 */
export async function ensurePanelSchema(): Promise<void> {
  const storage = getStorageManager();
  if (!storage.isPoolConfigured('panel_data')) {
    throw new DatabaseConfigError(
      storage.getConfigError('panel_data') ?? MISSING_PANEL_STORAGE_MESSAGE
    );
  }
  const fp = storage.dbManager.getParsedStorageConfig().fingerprint;
  if (readyPanelFingerprint === fp && fp !== 'none') {
    return;
  }

  if (panelInitPromise && panelInitPromise.fp === fp) {
    return panelInitPromise.promise;
  }

  const run = async () => {
    try {
      const nodes = storage.getPostgresNodes('panel_data');
      let anyReady = false;
      for (const node of nodes) {
        const nodeKey = `${fp}:${node.config.id}`;
        if (readyPanelNodeKeys.has(nodeKey)) {
          anyReady = true;
          continue;
        }
        await storage.executeOnNode('panel_data', node.config.id, 'write', async (sql) => {
          await initPanelNodeSchema(sql);
          readyPanelNodeKeys.add(nodeKey);
          anyReady = true;
        });
      }
      if (!anyReady) {
        throw new DatabaseConfigError(MISSING_PANEL_STORAGE_MESSAGE);
      }
      readyPanelFingerprint = fp;
    } catch (err) {
      readyPanelFingerprint = null;
      if (err instanceof DatabaseConfigError || err instanceof ShardUnavailableError) {
        throw err;
      }
      const info = formatDatabaseError(err);
      console.error('Panel schema initialization failed:', JSON.stringify(info));
      throw new DatabaseQueryError('Failed to initialize panel_data schema', { cause: err });
    } finally {
      if (panelInitPromise && panelInitPromise.fp === fp) {
        panelInitPromise = null;
      }
    }
  };

  const promise = run();
  panelInitPromise = { fp, promise };
  return promise;
}

export { getDatabaseManager } from './sharding/databaseManager.ts';
export { getStorageManager } from './sharding/storageManager.ts';
