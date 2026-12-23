import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import crypto from 'node:crypto';

export class DatabaseConfigError extends Error {
  constructor(message = 'DATABASE_URL is not configured') {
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

export interface ThreadSeedItem {
  slug: string;
  name: string;
  initials: string;
  avatar: string;
  subtitle: string;
  sortOrder: number;
  messages: Array<{ sender: 'them' | 'me'; body: string; isRead?: boolean }>;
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
  const src = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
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
    siteNotice:
      typeof src.siteNotice === 'string' ? src.siteNotice.trim().slice(0, 280) : '',
  };
}

export const STARTER_THREADS: ThreadSeedItem[] = [
  {
    slug: 'sara',
    name: 'سارة',
    initials: 'س',
    avatar: '/src/assets/images/hero_avatar_sara_1797821576823.jpg',
    subtitle: 'محادثة خاصة',
    sortOrder: 1,
    messages: [
      { sender: 'them', body: 'صباح الخير، هل التصميم النهائي جاهز للمراجعة؟' },
      { sender: 'me', body: 'صباح النور، نعم أرسلته الآن بنسخته الخفيفة.', isRead: true },
      { sender: 'them', body: 'واضح وسريع جداً، أحببت بساطة الواجهة.' },
    ],
  },
  {
    slug: 'omar',
    name: 'عمر',
    initials: 'ع',
    avatar: '/src/assets/images/hero_avatar_omar_1797821575033.jpg',
    subtitle: 'فريق المنتج',
    sortOrder: 2,
    messages: [
      { sender: 'me', body: 'أضفت ملاحظات الاجتماع القادم هنا حتى يراها الجميع.', isRead: true },
      { sender: 'them', body: 'ممتاز، سأراجعها قبل الساعة الثانية عشرة.' },
      { sender: 'them', body: 'هل نبدأ بمكالمة سريعة اليوم؟' },
    ],
  },
  {
    slug: 'nadia',
    name: 'نادية',
    initials: 'ن',
    avatar: '/src/assets/images/hero_avatar_nadia_1797821574896.jpg',
    subtitle: 'محادثة خاصة',
    sortOrder: 3,
    messages: [
      { sender: 'them', body: 'جربت التطبيق على الكمبيوتر والهاتف معاً.' },
      { sender: 'me', body: 'كيف كانت المزامنة بين الجهازين؟', isRead: true },
      { sender: 'them', body: 'لحظية تماماً بدون أي إعادة تحميل.' },
    ],
  },
];

let cachedSql: NeonQueryFunction<false, false> | null = null;
let cachedUrl: string | null = null;
let schemaReadyPromise: Promise<void> | null = null;

export function isDatabaseConfigured(): boolean {
  const url = process.env.DATABASE_URL?.trim();
  return Boolean(url && (url.startsWith('postgres://') || url.startsWith('postgresql://')));
}

export function getSql(): NeonQueryFunction<false, false> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || (!url.startsWith('postgres://') && !url.startsWith('postgresql://'))) {
    throw new DatabaseConfigError();
  }
  if (!cachedSql || cachedUrl !== url) {
    cachedSql = neon(url);
    cachedUrl = url;
    schemaReadyPromise = null;
  }
  return cachedSql;
}

export function sanitizePrefixes(input: unknown): string[] {
  if (!Array.isArray(input)) return [...DEFAULT_ALLOWED_PREFIXES];
  const unique = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (/^\d{2}$/.test(clean)) {
      unique.add(clean);
    }
  }
  const list = Array.from(unique).sort();
  return list.length > 0 ? list : [...DEFAULT_ALLOWED_PREFIXES];
}

export function generateRandomNumioNumber(prefixes: string[]): string {
  const pool = prefixes.length > 0 ? prefixes : DEFAULT_ALLOWED_PREFIXES;
  const prefix = pool[crypto.randomInt(0, pool.length)];
  const suffix = crypto.randomInt(0, 1_000_000_000).toString().padStart(9, '0');
  return `${prefix}${suffix}`;
}

export async function getAllowedPrefixes(): Promise<string[]> {
  if (!isDatabaseConfigured()) {
    return [...DEFAULT_ALLOWED_PREFIXES];
  }
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT value FROM app_settings WHERE key = 'allowed_prefixes' LIMIT 1
  `;
  if (rows.length === 0) {
    return [...DEFAULT_ALLOWED_PREFIXES];
  }
  return sanitizePrefixes(rows[0].value);
}

export async function saveAllowedPrefixes(prefixes: string[]): Promise<string[]> {
  const clean = Array.from(
    new Set(prefixes.map((p) => p.trim()).filter((p) => /^\d{2}$/.test(p)))
  ).sort();
  if (clean.length === 0) {
    throw new Error('يجب تحديد خانة واحدة على الأقل.');
  }
  await ensureSchema();
  const sql = getSql();
  const jsonValue = JSON.stringify(clean);
  await sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ('allowed_prefixes', ${jsonValue}::jsonb, NOW())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = NOW()
  `;
  return clean;
}

export async function getSiteConfig(): Promise<SiteConfig> {
  if (!isDatabaseConfigured()) {
    return { ...DEFAULT_SITE_CONFIG };
  }
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT value FROM app_settings WHERE key = 'site_config' LIMIT 1
  `;
  if (rows.length === 0) {
    return { ...DEFAULT_SITE_CONFIG };
  }
  return sanitizeSiteConfig(rows[0].value);
}

export async function saveSiteConfig(patch: Partial<SiteConfig>): Promise<SiteConfig> {
  await ensureSchema();
  const current = await getSiteConfig();
  const next = sanitizeSiteConfig({ ...current, ...patch });
  const sql = getSql();
  await sql`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ('site_config', ${JSON.stringify(next)}::jsonb, NOW())
    ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = NOW()
  `;
  return next;
}

export async function writeAdminAuditLog(params: {
  actorLabel: string;
  action: string;
  target?: string | null;
  details?: string | null;
}): Promise<void> {
  if (!isDatabaseConfigured()) return;
  try {
    await ensureSchema();
    const sql = getSql();
    await sql`
      INSERT INTO admin_audit_logs (id, actor_label, action, target, details)
      VALUES (
        ${crypto.randomUUID()},
        ${params.actorLabel.slice(0, 80)},
        ${params.action.slice(0, 80)},
        ${params.target ? params.target.slice(0, 120) : null},
        ${params.details ? params.details.slice(0, 320) : null}
      )
    `;
  } catch {
    // Non-fatal audit write
  }
}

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
  const sql = getSql();
  const allowedPrefixes = await getAllowedPrefixes();
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const candidate = generateRandomNumioNumber(allowedPrefixes);
    const existing = await sql`
      SELECT 1 FROM users WHERE numio_number = ${candidate} LIMIT 1
    `;
    if (existing.length === 0) {
      return { numioNumber: candidate, allowedPrefixes, verifiedUnique: true };
    }
  }
  throw new DatabaseQueryError('Unable to allocate unique Numio number');
}

export async function ensureSchema(): Promise<void> {
  const sql = getSql();
  if (schemaReadyPromise) {
    return schemaReadyPromise;
  }

  schemaReadyPromise = (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        numio_number TEXT UNIQUE,
        display_name TEXT NOT NULL DEFAULT 'عضو Numio',
        email TEXT UNIQUE,
        password_hash TEXT,
        contact_method TEXT,
        contact_value TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    // Safe idempotent migrations for databases created under the earlier schema
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS numio_number TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_encrypted TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_secret_encrypted TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason TEXT`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ`;
    await sql`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`;
    await sql`ALTER TABLE users ALTER COLUMN contact_method DROP NOT NULL`;
    await sql`ALTER TABLE users ALTER COLUMN contact_value DROP NOT NULL`;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS users_numio_number_idx
      ON users(numio_number)
      WHERE numio_number IS NOT NULL
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx
      ON users(email)
      WHERE email IS NOT NULL
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS sessions (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        encrypted_payload TEXT,
        key_version INT NOT NULL DEFAULT 1,
        last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    // Safe idempotent migrations for existing Neon databases
    await sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS encrypted_payload TEXT`;
    await sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS key_version INT NOT NULL DEFAULT 1`;
    await sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
    await sql`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ`;

    await sql`
      CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS password_reset_codes (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        attempts INT NOT NULL DEFAULT 0,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS password_reset_codes_user_idx
      ON password_reset_codes(user_id, created_at DESC)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      INSERT INTO app_settings (key, value)
      VALUES ('allowed_prefixes', ${JSON.stringify(DEFAULT_ALLOWED_PREFIXES)}::jsonb)
      ON CONFLICT (key) DO NOTHING
    `;

    // One-time upgrade from legacy single-prefix default ["01"] to random multi-prefix pool
    const migratedRows = await sql`
      SELECT 1 FROM app_settings WHERE key = 'random_prefixes_migrated_v1' LIMIT 1
    `;
    if (migratedRows.length === 0) {
      const currentPrefixRows = await sql`
        SELECT value FROM app_settings WHERE key = 'allowed_prefixes' LIMIT 1
      `;
      const currentPrefixes = sanitizePrefixes(currentPrefixRows[0]?.value);
      if (currentPrefixes.length === 1 && currentPrefixes[0] === '01') {
        await sql`
          UPDATE app_settings
          SET value = ${JSON.stringify(DEFAULT_ALLOWED_PREFIXES)}::jsonb,
              updated_at = NOW()
          WHERE key = 'allowed_prefixes'
        `;
      }
      await sql`
        INSERT INTO app_settings (key, value)
        VALUES ('random_prefixes_migrated_v1', 'true'::jsonb)
        ON CONFLICT (key) DO NOTHING
      `;
    }

    await sql`
      INSERT INTO app_settings (key, value)
      VALUES ('site_config', ${JSON.stringify(DEFAULT_SITE_CONFIG)}::jsonb)
      ON CONFLICT (key) DO NOTHING
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS admin_credentials (
        id INT PRIMARY KEY CHECK (id = 1),
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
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
    `;

    await sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS encrypted_payload TEXT`;
    await sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS key_version INT NOT NULL DEFAULT 1`;
    await sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
    await sql`ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ`;
    await sql`
      CREATE INDEX IF NOT EXISTS admin_sessions_expires_at_idx ON admin_sessions(expires_at)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS threads (
        id TEXT PRIMARY KEY,
        owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        peer_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        peer_numio_number TEXT,
        name TEXT NOT NULL,
        initials TEXT NOT NULL,
        avatar TEXT NOT NULL,
        subtitle TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS peer_user_id UUID REFERENCES users(id) ON DELETE SET NULL`;
    await sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS peer_numio_number TEXT`;
    await sql`ALTER TABLE threads ADD COLUMN IF NOT EXISTS pinned_message_id UUID`;

    await sql`
      CREATE INDEX IF NOT EXISTS threads_owner_idx ON threads(owner_user_id)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS contacts (
        id UUID PRIMARY KEY,
        owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        contact_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        contact_numio_number TEXT NOT NULL,
        nickname TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (owner_user_id, contact_numio_number)
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS contacts_owner_idx ON contacts(owner_user_id)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS message_attachments (
        id UUID PRIMARY KEY,
        owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        peer_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('image', 'file', 'audio')),
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INT NOT NULL,
        duration_sec INT,
        content_base64 TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS message_attachments_owner_idx
      ON message_attachments(owner_user_id)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS messages (
        id UUID PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        sender TEXT NOT NULL CHECK (sender IN ('me', 'them')),
        body TEXT NOT NULL,
        attachment_id UUID REFERENCES message_attachments(id) ON DELETE SET NULL,
        source_message_id UUID,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS attachment_id UUID REFERENCES message_attachments(id) ON DELETE SET NULL
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS source_message_id UUID
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS deleted_for_all BOOLEAN NOT NULL DEFAULT FALSE
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS call_meta JSONB
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS messages_thread_id_created_idx ON messages(thread_id, created_at)
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS messages_source_message_id_idx
      ON messages(source_message_id)
      WHERE source_message_id IS NOT NULL
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS blocked_users (
        id UUID PRIMARY KEY,
        blocker_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        blocked_numio_number TEXT NOT NULL,
        display_label TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (blocker_user_id, blocked_numio_number)
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS blocked_users_blocker_idx ON blocked_users(blocker_user_id)
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS blocked_users_blocked_number_idx ON blocked_users(blocked_numio_number)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS call_logs (
        id UUID PRIMARY KEY,
        caller_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        callee_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
        status TEXT NOT NULL,
        duration_sec INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS call_logs_created_idx ON call_logs(created_at DESC)
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS call_logs_caller_idx ON call_logs(caller_user_id, created_at DESC)
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS call_logs_callee_idx ON call_logs(callee_user_id, created_at DESC)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id UUID PRIMARY KEY,
        actor_label TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        details TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS admin_audit_logs_created_idx ON admin_audit_logs(created_at DESC)
    `;

    const existingPreview = await sql`
      SELECT COUNT(*)::int AS count FROM threads WHERE owner_user_id IS NULL
    `;
    const previewCount = Number(existingPreview[0]?.count ?? 0);

    if (previewCount === 0) {
      const baseTime = Date.now() - 1000 * 60 * 60;
      for (const item of STARTER_THREADS) {
        const threadId = `preview-${item.slug}`;
        await sql`
          INSERT INTO threads (id, owner_user_id, name, initials, avatar, subtitle, sort_order)
          VALUES (${threadId}, NULL, ${item.name}, ${item.initials}, ${item.avatar}, ${item.subtitle}, ${item.sortOrder})
          ON CONFLICT (id) DO NOTHING
        `;

        for (let i = 0; i < item.messages.length; i += 1) {
          const msg = item.messages[i];
          const createdAt = new Date(baseTime + item.sortOrder * 600000 + i * 60000).toISOString();
          await sql`
            INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, created_at)
            VALUES (${crypto.randomUUID()}, ${threadId}, NULL, ${msg.sender}, ${msg.body}, ${Boolean(msg.isRead)}, ${createdAt})
          `;
        }
      }
    }

    // Seed default ADMIN_NUMBER account idempotently when database initializes.
    // Avoid ON CONFLICT (numio_number) because older schemas may only have a partial unique index.
    const rawAdminNumber = (process.env.ADMIN_NUMBER?.trim() || '00100200300').replace(/\D/g, '');
    if (rawAdminNumber.length > 0) {
      try {
        const buildInitialAdminHash = () => {
          const envAdminPassword = process.env.ADMIN_ACCOUNT_PASSWORD?.trim();
          if (envAdminPassword && envAdminPassword.length >= 6) {
            const salt = crypto.randomBytes(16).toString('hex');
            const derived = crypto.scryptSync(envAdminPassword, salt, 64).toString('hex');
            return `scrypt$${salt}$${derived}`;
          }
          // Pre-hashed bootstrap digest for the requested initial admin account
          return 'scrypt$9028ca1d90d1eb5917138a30afb725f9$36ea6447420a9b24ebce3b840494a9231fe72a378beb7d7576be5885d75481ba9aa095656f526420d2e6be47605be78d7fc3ae83d269c149aaac7fe952d450b4';
        };

        const existingAdmin = await sql`
          SELECT id, password_hash, is_banned FROM users WHERE numio_number = ${rawAdminNumber} LIMIT 1
        `;
        if (existingAdmin.length === 0) {
          const adminUserId = crypto.randomUUID();
          const passwordHash = buildInitialAdminHash();
          await sql`
            INSERT INTO users (id, numio_number, display_name, email, password_hash)
            VALUES (${adminUserId}, ${rawAdminNumber}, 'إدارة Numio', NULL, ${passwordHash})
          `;
        } else {
          const adminRow = existingAdmin[0];
          const adminId = String(adminRow.id);
          if (!adminRow.password_hash) {
            const passwordHash = buildInitialAdminHash();
            await sql`
              UPDATE users
              SET password_hash = ${passwordHash},
                  is_banned = FALSE,
                  ban_reason = NULL,
                  banned_at = NULL
              WHERE id = ${adminId}
            `;
          } else if (adminRow.is_banned) {
            await sql`
              UPDATE users
              SET is_banned = FALSE,
                  ban_reason = NULL,
                  banned_at = NULL
              WHERE id = ${adminId}
            `;
          }
        }
      } catch (seedErr) {
        const pgCode =
          typeof seedErr === 'object' && seedErr !== null && 'code' in seedErr
            ? String((seedErr as { code?: unknown }).code)
            : '';
        // Ignore concurrent duplicate insert races; do not block schema initialization.
        if (pgCode !== '23505') {
          console.error('Admin seed skipped due to DB error:', pgCode || 'unknown');
        }
      }
    }
  })().catch((err) => {
    schemaReadyPromise = null;
    throw new DatabaseQueryError('Failed to initialize database schema', { cause: err });
  });

  return schemaReadyPromise;
}

export async function seedStarterThreadsForUser(userId: string): Promise<void> {
  const sql = getSql();
  const baseTime = Date.now() - 1000 * 60 * 45;

  for (const item of STARTER_THREADS) {
    const threadId = `${userId}-${item.slug}`;
    await sql`
      INSERT INTO threads (id, owner_user_id, name, initials, avatar, subtitle, sort_order)
      VALUES (${threadId}, ${userId}, ${item.name}, ${item.initials}, ${item.avatar}, ${item.subtitle}, ${item.sortOrder})
      ON CONFLICT (id) DO NOTHING
    `;

    for (let i = 0; i < item.messages.length; i += 1) {
      const msg = item.messages[i];
      const createdAt = new Date(baseTime + item.sortOrder * 300000 + i * 60000).toISOString();
      await sql`
        INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, created_at)
        VALUES (${crypto.randomUUID()}, ${threadId}, ${userId}, ${msg.sender}, ${msg.body}, ${Boolean(msg.isRead)}, ${createdAt})
      `;
    }
  }
}
