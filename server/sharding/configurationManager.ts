import crypto from 'node:crypto';
import type { ObjectStorageAuthConfig } from './s3Auth.ts';
import {
  redactEndpoint,
  type NodeBackendKind,
  type ObjectStorageEnvSlotSummary,
  type PostgresEnvSlotSummary,
} from './types.ts';

/**
 * Sole authorized storage configuration environment variable.
 * All PostgreSQL URLs and Object Storage repositories MUST live inside this single JSON variable:
 *
 * {
 *   "database": {
 *     "DATABASE_URL1": "postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require",
 *     "DATABASE_URL2": "postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require"
 *   },
 *   "object_storage": {
 *     "OBJECT_STORAGE1": {
 *       "AWS_ENDPOINT_URL_S3": "https://endpoint.example.com",
 *       "AWS_ACCESS_KEY_ID": "ACCESS_KEY",
 *       "AWS_SECRET_ACCESS_KEY": "SECRET_KEY",
 *       "AWS_REGION": "eu-west-1",
 *       "S3_BUCKET": "site-media-01"
 *     }
 *   }
 * }
 */
export const STORAGE_CONFIG_ENV_KEY = 'STORAGE_CONFIG' as const;

export const POSTGRES_KEY_REGEX = /^DATABASE_URL([1-9]\d*)$/;
export const OBJECT_STORAGE_KEY_REGEX = /^OBJECT_STORAGE([1-9]\d*)$/;

export const REQUIRED_OBJECT_STORAGE_FIELDS = [
  'AWS_ENDPOINT_URL_S3',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_REGION',
  'S3_BUCKET',
] as const;

export type RequiredObjectStorageField = (typeof REQUIRED_OBJECT_STORAGE_FIELDS)[number];

const REQUIRED_OS_FIELD_SET: ReadonlySet<string> = new Set(REQUIRED_OBJECT_STORAGE_FIELDS);
const ALLOWED_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(['database', 'object_storage']);

export type StorageDiagnosticGroup = 'postgres' | 'object_storage' | 'root';

export interface StorageConfigDiagnostic {
  level: 'error' | 'warning';
  group: StorageDiagnosticGroup;
  messageAr: string;
}

export interface DiscoveredStorageResource {
  id: string;
  envKey: string;
  configSource: 'storage_config_database' | 'storage_config_object_storage';
  backendKind: Exclude<NodeBackendKind, 'unconfigured'>;
  rawUrl: string;
  dsnHash: string;
  redactedEndpoint: string;
  slotIndex: number;
  weight: number;
  enabled: boolean;
  region?: string;
  bucket?: string;
  envSlot?: number;
  auth: ObjectStorageAuthConfig;
  authHash: string;
}

export interface DynamicStorageConfigResult {
  present: boolean;
  valid: boolean;
  parsedAt: string;
  fingerprint: string;
  postgresNodes: DiscoveredStorageResource[];
  objectStorageNodes: DiscoveredStorageResource[];
  postgresSlots: PostgresEnvSlotSummary[];
  objectStorageSlots: ObjectStorageEnvSlotSummary[];
  diagnostics: StorageConfigDiagnostic[];
  counts: {
    postgres: number;
    objectStorage: number;
  };
  groupValid: {
    postgres: boolean;
    objectStorage: boolean;
  };
}

function hashValue(raw: string): string {
  return crypto.createHash('sha256').update(raw.trim(), 'utf8').digest('hex').slice(0, 16);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Redacts potential secrets from arbitrary JSON parse error messages so raw credentials
 * inside STORAGE_CONFIG can never leak into logs, API responses, or UI diagnostics.
 */
function redactJsonError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'صيغة JSON غير صالحة.';
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
    .replace(/https?:\/\/[^\s'"]+/gi, 'https://[REDACTED]')
    .replace(/"[^"]{12,}"/g, '"[REDACTED]"')
    .slice(0, 180);
}

/**
 * Strict PostgreSQL DSN validation (never prints or returns the raw DSN or password).
 */
export function validatePostgresDsn(rawUrl: string):
  | { ok: true; url: string; redactedEndpoint: string }
  | { ok: false; errorAr: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, errorAr: 'قيمة الرابط فارغة.' };
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('postgres://') && !lower.startsWith('postgresql://')) {
    return {
      ok: false,
      errorAr: 'يجب أن يبدأ رابط قاعدة البيانات بـ postgresql:// أو postgres://.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, errorAr: 'صيغة رابط PostgreSQL غير صالحة.' };
  }
  if (!parsed.hostname) {
    return { ok: false, errorAr: 'رابط PostgreSQL يفتقد اسم المضيف (host).' };
  }
  return {
    ok: true,
    url: trimmed,
    redactedEndpoint: redactEndpoint(trimmed),
  };
}

/**
 * Validates and constructs a canonical Path-Style Object Storage base URL without duplicating
 * the bucket name inside the path. Compatible with AWS S3, Neon Object Storage, R2, MinIO, etc.
 */
export function buildObjectStorageUrl(
  rawEndpoint: string,
  rawBucket: string
):
  | { ok: true; baseUrl: string; endpointOrigin: string; bucket: string }
  | { ok: false; errorAr: string } {
  const endpoint = rawEndpoint.trim();
  const bucket = rawBucket.trim();

  if (
    !bucket ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(bucket) ||
    bucket.includes('..') ||
    bucket.includes('/')
  ) {
    return {
      ok: false,
      errorAr: 'اسم S3 Bucket غير صالح (يجب أن يكون 3..63 حرفاً دون مسافات أو شرطات مائلة).',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return {
      ok: false,
      errorAr: 'صيغة رابط AWS_ENDPOINT_URL_S3 غير صالحة.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      errorAr:
        'بروتوكول AWS_ENDPOINT_URL_S3 يجب أن يكون https:// (أو http:// في الاختبارات المحلية فقط).',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorAr: 'لا يُسمح بتضمين اسم مستخدم أو كلمة مرور داخل AWS_ENDPOINT_URL_S3.',
    };
  }

  if (!parsed.hostname) {
    return {
      ok: false,
      errorAr: 'رابط AWS_ENDPOINT_URL_S3 يفتقد اسم المضيف.',
    };
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  const bucketSuffix = `/${bucket}`;
  const finalPath =
    trimmedPath === bucketSuffix || trimmedPath.endsWith(bucketSuffix)
      ? trimmedPath
      : `${trimmedPath}${bucketSuffix}`;

  const baseUrl = `${parsed.origin}${finalPath}`;
  return {
    ok: true,
    baseUrl,
    endpointOrigin: parsed.origin,
    bucket,
  };
}

/**
 * Discovers and validates all PostgreSQL databases declared inside `STORAGE_CONFIG.database`.
 * Strictly accepts keys matching `DATABASE_URL1`, `DATABASE_URL2`, ..., `DATABASE_URL<N>`
 * with no fixed upper bound and gaps allowed (e.g., `DATABASE_URL100` works standalone).
 */
function parseDatabaseSection(rawSection: unknown): {
  nodes: DiscoveredStorageResource[];
  slots: PostgresEnvSlotSummary[];
  diagnostics: StorageConfigDiagnostic[];
  hasErrors: boolean;
} {
  const nodes: DiscoveredStorageResource[] = [];
  const slots: PostgresEnvSlotSummary[] = [];
  const diagnostics: StorageConfigDiagnostic[] = [];
  let hasErrors = false;

  if (rawSection === undefined) {
    return { nodes, slots, diagnostics, hasErrors };
  }

  if (!isPlainObject(rawSection)) {
    hasErrors = true;
    diagnostics.push({
      level: 'error',
      group: 'postgres',
      messageAr: 'القسم "database" داخل STORAGE_CONFIG يجب أن يكون كائن JSON (Object) بمفاتيح مثل DATABASE_URL1.',
    });
    return { nodes, slots, diagnostics, hasErrors };
  }

  const validKeyEntries: Array<{ slot: number; key: string; rawValue: unknown }> = [];

  for (const [key, rawValue] of Object.entries(rawSection)) {
    const match = POSTGRES_KEY_REGEX.exec(key);
    if (!match) {
      hasErrors = true;
      diagnostics.push({
        level: 'error',
        group: 'postgres',
        messageAr: `المفتاح "${key}" داخل STORAGE_CONFIG.database غير صالح. يجب أن يطابق النمط DATABASE_URL1, DATABASE_URL2, ... دون أصفار بادئة.`,
      });
      continue;
    }
    const slot = Number(match[1]);
    if (!Number.isSafeInteger(slot) || slot < 1) {
      hasErrors = true;
      diagnostics.push({
        level: 'error',
        group: 'postgres',
        messageAr: `رقم قاعدة البيانات في "${key}" غير صالح.`,
      });
      continue;
    }
    validKeyEntries.push({ slot, key, rawValue });
  }

  validKeyEntries.sort((a, b) => a.slot - b.slot);
  const seenHashes = new Set<string>();

  for (const { slot, key, rawValue } of validKeyEntries) {
    const id = `db-${slot}`;

    if (typeof rawValue !== 'string') {
      hasErrors = true;
      const errorAr = `قيمة ${key} داخل STORAGE_CONFIG.database يجب أن تكون نص رابط PostgreSQL فقط.`;
      diagnostics.push({ level: 'error', group: 'postgres', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        configured: false,
        valid: false,
        duplicate: false,
        redactedEndpoint: 'غير صالح',
        errorAr,
      });
      continue;
    }

    const trimmed = rawValue.trim();
    if (!trimmed) {
      hasErrors = true;
      const errorAr = `قيمة ${key} داخل STORAGE_CONFIG.database فارغة.`;
      diagnostics.push({ level: 'error', group: 'postgres', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        configured: false,
        valid: false,
        duplicate: false,
        redactedEndpoint: 'غير مُعد',
        errorAr,
      });
      continue;
    }

    const validated = validatePostgresDsn(trimmed);
    if (!validated.ok) {
      hasErrors = true;
      const errorAr = `رابط قاعدة البيانات ${key} غير صالح: ${validated.errorAr}`;
      diagnostics.push({ level: 'error', group: 'postgres', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        configured: true,
        valid: false,
        duplicate: false,
        redactedEndpoint: redactEndpoint(trimmed),
        errorAr,
      });
      continue;
    }

    const dsnHash = hashValue(validated.url);
    if (seenHashes.has(dsnHash)) {
      const warnAr = `تم تجاهل ${key} لأنه يطابق رابط قاعدة بيانات أخرى داخل STORAGE_CONFIG.database منعاً للتكرار.`;
      diagnostics.push({ level: 'warning', group: 'postgres', messageAr: warnAr });
      slots.push({
        slot,
        envKey: key,
        id,
        configured: true,
        valid: false,
        duplicate: true,
        redactedEndpoint: validated.redactedEndpoint,
        errorAr: warnAr,
      });
      continue;
    }
    seenHashes.add(dsnHash);

    const auth: ObjectStorageAuthConfig = { type: 'none' };
    nodes.push({
      id,
      envKey: key,
      configSource: 'storage_config_database',
      backendKind: 'postgres',
      rawUrl: validated.url,
      dsnHash,
      redactedEndpoint: validated.redactedEndpoint,
      slotIndex: slot,
      weight: 1,
      enabled: true,
      auth,
      authHash: hashValue(JSON.stringify(auth)),
    });

    slots.push({
      slot,
      envKey: key,
      id,
      configured: true,
      valid: true,
      duplicate: false,
      redactedEndpoint: validated.redactedEndpoint,
      errorAr: null,
    });
  }

  return { nodes, slots, diagnostics, hasErrors };
}

/**
 * Discovers and validates all Object Storage repositories declared inside `STORAGE_CONFIG.object_storage`.
 * Strictly accepts keys matching `OBJECT_STORAGE1`, `OBJECT_STORAGE2`, ..., `OBJECT_STORAGE<N>`
 * with no fixed upper bound and gaps allowed (e.g., `OBJECT_STORAGE100` works standalone).
 * Each repository MUST contain exclusively the 5 required fields and NEVER borrows from
 * external environment variables or from another repository.
 */
function parseObjectStorageSection(rawSection: unknown): {
  nodes: DiscoveredStorageResource[];
  slots: ObjectStorageEnvSlotSummary[];
  diagnostics: StorageConfigDiagnostic[];
  hasErrors: boolean;
} {
  const nodes: DiscoveredStorageResource[] = [];
  const slots: ObjectStorageEnvSlotSummary[] = [];
  const diagnostics: StorageConfigDiagnostic[] = [];
  let hasErrors = false;

  if (rawSection === undefined) {
    return { nodes, slots, diagnostics, hasErrors };
  }

  if (!isPlainObject(rawSection)) {
    hasErrors = true;
    diagnostics.push({
      level: 'error',
      group: 'object_storage',
      messageAr:
        'القسم "object_storage" داخل STORAGE_CONFIG يجب أن يكون كائن JSON (Object) بمفاتيح مثل OBJECT_STORAGE1.',
    });
    return { nodes, slots, diagnostics, hasErrors };
  }

  const validKeyEntries: Array<{ slot: number; key: string; rawValue: unknown }> = [];

  for (const [key, rawValue] of Object.entries(rawSection)) {
    const match = OBJECT_STORAGE_KEY_REGEX.exec(key);
    if (!match) {
      hasErrors = true;
      diagnostics.push({
        level: 'error',
        group: 'object_storage',
        messageAr: `المفتاح "${key}" داخل STORAGE_CONFIG.object_storage غير صالح. يجب أن يطابق النمط OBJECT_STORAGE1, OBJECT_STORAGE2, ... دون أصفار بادئة.`,
      });
      continue;
    }
    const slot = Number(match[1]);
    if (!Number.isSafeInteger(slot) || slot < 1) {
      hasErrors = true;
      diagnostics.push({
        level: 'error',
        group: 'object_storage',
        messageAr: `رقم المستودع في "${key}" غير صالح.`,
      });
      continue;
    }
    validKeyEntries.push({ slot, key, rawValue });
  }

  validKeyEntries.sort((a, b) => a.slot - b.slot);
  const seenUrls = new Set<string>();

  for (const { slot, key, rawValue } of validKeyEntries) {
    const id = `object-storage-${slot}`;

    if (!isPlainObject(rawValue)) {
      hasErrors = true;
      const errorAr = `إعداد المستودع ${key} داخل STORAGE_CONFIG.object_storage يجب أن يكون كائن JSON يحتوي الحقول الخمسة المطلوبة.`;
      diagnostics.push({ level: 'error', group: 'object_storage', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: false,
        valid: false,
        duplicate: false,
        bucket: null,
        region: null,
        redactedEndpoint: 'غير صالح',
        missingKeys: [...REQUIRED_OBJECT_STORAGE_FIELDS],
        errorAr,
      });
      continue;
    }

    const extraKeys = Object.keys(rawValue).filter((field) => !REQUIRED_OS_FIELD_SET.has(field));
    if (extraKeys.length > 0) {
      hasErrors = true;
      const errorAr = `المستودع ${key} يحتوي على حقول غير مسموح بها: ${extraKeys.join(', ')}. المسموح فقط: ${REQUIRED_OBJECT_STORAGE_FIELDS.join(', ')}.`;
      diagnostics.push({ level: 'error', group: 'object_storage', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: true,
        valid: false,
        duplicate: false,
        bucket: typeof rawValue.S3_BUCKET === 'string' ? rawValue.S3_BUCKET.trim() || null : null,
        region: typeof rawValue.AWS_REGION === 'string' ? rawValue.AWS_REGION.trim() || null : null,
        redactedEndpoint:
          typeof rawValue.AWS_ENDPOINT_URL_S3 === 'string' && rawValue.AWS_ENDPOINT_URL_S3.trim()
            ? redactEndpoint(rawValue.AWS_ENDPOINT_URL_S3)
            : 'غير صالح',
        missingKeys: [],
        errorAr,
      });
      continue;
    }

    const getStr = (field: RequiredObjectStorageField): string => {
      const val = rawValue[field];
      return typeof val === 'string' ? val.trim() : '';
    };

    const endpoint = getStr('AWS_ENDPOINT_URL_S3');
    const accessKeyId = getStr('AWS_ACCESS_KEY_ID');
    const secretAccessKey = getStr('AWS_SECRET_ACCESS_KEY');
    const region = getStr('AWS_REGION');
    const bucket = getStr('S3_BUCKET');

    const missingKeys = REQUIRED_OBJECT_STORAGE_FIELDS.filter((field) => !getStr(field));
    if (missingKeys.length > 0) {
      hasErrors = true;
      const errorAr = `إعداد المستودع ${key} غير مكتمل داخل STORAGE_CONFIG. الحقول الناقصة أو الفارغة: ${missingKeys.join(', ')}. لا يتم استكمالها من متغيرات البيئة الخارجية.`;
      diagnostics.push({ level: 'error', group: 'object_storage', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: true,
        valid: false,
        duplicate: false,
        bucket: bucket || null,
        region: region || null,
        redactedEndpoint: endpoint ? redactEndpoint(endpoint) : 'غير مُعد',
        missingKeys,
        errorAr,
      });
      continue;
    }

    if (region.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(region)) {
      hasErrors = true;
      const errorAr = `قيمة AWS_REGION للمستودع ${key} غير صالحة.`;
      diagnostics.push({ level: 'error', group: 'object_storage', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: true,
        valid: false,
        duplicate: false,
        bucket,
        region: null,
        redactedEndpoint: redactEndpoint(endpoint),
        missingKeys: [],
        errorAr,
      });
      continue;
    }

    const builtUrl = buildObjectStorageUrl(endpoint, bucket);
    if (!builtUrl.ok) {
      hasErrors = true;
      const errorAr = `خطأ في المستودع ${key}: ${builtUrl.errorAr}`;
      diagnostics.push({ level: 'error', group: 'object_storage', messageAr: errorAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: true,
        valid: false,
        duplicate: false,
        bucket,
        region,
        redactedEndpoint: redactEndpoint(endpoint),
        missingKeys: [],
        errorAr,
      });
      continue;
    }

    const urlHash = hashValue(builtUrl.baseUrl);
    if (seenUrls.has(urlHash)) {
      const warnAr = `تم تجاهل مستودع مكرر ${key} لأنه يطابق نفس Endpoint وBucket لمستودع آخر نشط.`;
      diagnostics.push({ level: 'warning', group: 'object_storage', messageAr: warnAr });
      slots.push({
        slot,
        envKey: key,
        id,
        enabled: true,
        configured: true,
        valid: false,
        duplicate: true,
        bucket: builtUrl.bucket,
        region,
        redactedEndpoint: `${builtUrl.endpointOrigin}/${builtUrl.bucket}`,
        missingKeys: [],
        errorAr: warnAr,
      });
      continue;
    }
    seenUrls.add(urlHash);

    const auth: ObjectStorageAuthConfig = {
      type: 's3_sigv4',
      accessKeyId,
      secretAccessKey,
      region,
      service: 's3',
    };
    const redactedEp = `${builtUrl.endpointOrigin}/${builtUrl.bucket}`;

    nodes.push({
      id,
      envKey: key,
      configSource: 'storage_config_object_storage',
      backendKind: 'object_storage',
      rawUrl: builtUrl.baseUrl,
      dsnHash: urlHash,
      redactedEndpoint: redactedEp,
      slotIndex: slot,
      weight: 1,
      enabled: true,
      region,
      bucket: builtUrl.bucket,
      envSlot: slot,
      auth,
      authHash: hashValue(JSON.stringify(auth)),
    });

    slots.push({
      slot,
      envKey: key,
      id,
      enabled: true,
      configured: true,
      valid: true,
      duplicate: false,
      bucket: builtUrl.bucket,
      region,
      redactedEndpoint: redactedEp,
      missingKeys: [],
      errorAr: null,
    });
  }

  return { nodes, slots, diagnostics, hasErrors };
}

/**
 * Pure parser for a raw `STORAGE_CONFIG` JSON string.
 * Never reads external environment variables and never leaks credentials in diagnostics.
 */
export function parseStorageConfigJson(rawConfig: string | undefined): DynamicStorageConfigResult {
  const parsedAt = new Date().toISOString();
  const trimmed = typeof rawConfig === 'string' ? rawConfig.trim() : '';

  if (!trimmed) {
    return {
      present: false,
      valid: false,
      parsedAt,
      fingerprint: 'none',
      postgresNodes: [],
      objectStorageNodes: [],
      postgresSlots: [],
      objectStorageSlots: [],
      diagnostics: [
        {
          level: 'warning',
          group: 'root',
          messageAr:
            'متغير البيئة STORAGE_CONFIG غير مضبوط بعد. يجب وضع جميع روابط PostgreSQL ومستودعات Object Storage داخل متغير STORAGE_CONFIG بصيغة JSON.',
        },
      ],
      counts: { postgres: 0, objectStorage: 0 },
      groupValid: { postgres: true, objectStorage: true },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      present: true,
      valid: false,
      parsedAt,
      fingerprint: `invalid:${hashValue(trimmed)}`,
      postgresNodes: [],
      objectStorageNodes: [],
      postgresSlots: [],
      objectStorageSlots: [],
      diagnostics: [
        {
          level: 'error',
          group: 'root',
          messageAr: `تعذر تحليل JSON داخل متغير STORAGE_CONFIG: ${redactJsonError(err)}`,
        },
      ],
      counts: { postgres: 0, objectStorage: 0 },
      groupValid: { postgres: false, objectStorage: false },
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      present: true,
      valid: false,
      parsedAt,
      fingerprint: `invalid:${hashValue(trimmed)}`,
      postgresNodes: [],
      objectStorageNodes: [],
      postgresSlots: [],
      objectStorageSlots: [],
      diagnostics: [
        {
          level: 'error',
          group: 'root',
          messageAr:
            'بنية STORAGE_CONFIG غير صالحة: يجب أن يكون الجذر كائن JSON يحتوي القسمين "database" و"object_storage".',
        },
      ],
      counts: { postgres: 0, objectStorage: 0 },
      groupValid: { postgres: false, objectStorage: false },
    };
  }

  const rootDiagnostics: StorageConfigDiagnostic[] = [];
  let rootHasErrors = false;
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      rootHasErrors = true;
      rootDiagnostics.push({
        level: 'error',
        group: 'root',
        messageAr: `مفتاح جذر غير معروف داخل STORAGE_CONFIG: "${key}". الأقسام المسموحة فقط: database وobject_storage.`,
      });
    }
  }

  const pg = parseDatabaseSection(parsed.database);
  const os = parseObjectStorageSection(parsed.object_storage);
  const diagnostics: StorageConfigDiagnostic[] = [
    ...rootDiagnostics,
    ...pg.diagnostics,
    ...os.diagnostics,
  ];

  if (pg.nodes.length === 0 && !pg.hasErrors) {
    diagnostics.push({
      level: 'warning',
      group: 'postgres',
      messageAr:
        'لم يتم تعريف أي قاعدة بيانات صالحة داخل STORAGE_CONFIG.database (مثل DATABASE_URL1، DATABASE_URL2، ...).',
    });
  }

  const fpParts = [
    ...pg.nodes.map((n) => `pg:${n.slotIndex}:${n.dsnHash}`),
    ...os.nodes.map((n) => `os:${n.slotIndex}:${n.dsnHash}:${n.authHash}:${n.region ?? ''}`),
  ];

  const hasAnyError = rootHasErrors || pg.hasErrors || os.hasErrors;
  const valid = !hasAnyError && pg.nodes.length > 0;

  return {
    present: true,
    valid,
    parsedAt,
    fingerprint: fpParts.length > 0 ? hashValue(fpParts.join('|')) : 'empty',
    postgresNodes: pg.nodes,
    objectStorageNodes: os.nodes,
    postgresSlots: pg.slots,
    objectStorageSlots: os.slots,
    diagnostics,
    counts: {
      postgres: pg.nodes.length,
      objectStorage: os.nodes.length,
    },
    groupValid: {
      postgres: !pg.hasErrors,
      objectStorage: !os.hasErrors,
    },
  };
}

/**
 * Central Configuration Manager — the SOLE reader of `process.env.STORAGE_CONFIG` in the entire application.
 *
 * Strictly ignores any standalone `DATABASE_URL*`, `OBJECT_STORAGE*`, `AWS_*`, `S3_BUCKET*`,
 * or legacy storage variables outside `STORAGE_CONFIG`.
 */
export function loadStorageConfig(
  env?: Record<string, string | undefined>
): DynamicStorageConfigResult {
  const sourceEnv = env ?? process.env;
  return parseStorageConfigJson(sourceEnv.STORAGE_CONFIG);
}

/**
 * Generates a safe, redacted summary for logs, APIs, and the Admin Dashboard.
 * Never returns raw DSNs, passwords, access keys, or secret keys.
 */
export function buildSafeStorageConfigSummary(result: DynamicStorageConfigResult) {
  return {
    present: result.present,
    valid: result.valid,
    parsedAt: result.parsedAt,
    totalEndpoints: result.counts.postgres + result.counts.objectStorage,
    counts: {
      postgres: result.counts.postgres,
      objectStorage: result.counts.objectStorage,
      database: result.counts.postgres,
      images: result.counts.objectStorage,
      panel: result.counts.postgres,
      panel_images: result.counts.objectStorage,
    },
    groupValid: { ...result.groupValid },
    diagnostics: result.diagnostics.slice(0, 30),
  };
}
