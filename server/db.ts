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

export const DEFAULT_ALLOWED_PREFIXES = ['01'];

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
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;

    await sql`
      ALTER TABLE messages
      ADD COLUMN IF NOT EXISTS attachment_id UUID REFERENCES message_attachments(id) ON DELETE SET NULL
    `;

    await sql`
      CREATE INDEX IF NOT EXISTS messages_thread_id_created_idx ON messages(thread_id, created_at)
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
