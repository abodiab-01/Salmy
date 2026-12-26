import crypto from 'node:crypto';
import { z } from 'zod';
import type { ObjectStorageAuthConfig } from './s3Auth.ts';
import {
  detectBackendKind,
  redactEndpoint,
  type NodeBackendKind,
  type PoolGroup,
} from './types.ts';

export type StorageConfigGroupKey = 'database' | 'images' | 'panel' | 'panel_images';

export type PoolConfigSource = 'storage_config' | 'unconfigured';

export const POOL_TO_STORAGE_KEY: Record<PoolGroup, StorageConfigGroupKey> = {
  site_data: 'database',
  site_media: 'images',
  panel_data: 'panel',
  panel_media: 'panel_images',
};

const authNoneSchema = z.object({ type: z.literal('none') });
const authBearerSchema = z.object({
  type: z.literal('bearer'),
  token: z.string().min(1),
});
const authS3SigV4Schema = z.object({
  type: z.literal('s3_sigv4'),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  region: z.string().min(1),
  service: z.string().min(1).optional(),
  sessionToken: z.string().min(1).optional(),
});
const authSchema = z.discriminatedUnion('type', [
  authNoneSchema,
  authBearerSchema,
  authS3SigV4Schema,
]);

const entryObjectSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  url: z.string().trim().min(1),
  label: z.string().trim().max(80).optional(),
  region: z.string().trim().max(40).optional(),
  weight: z.number().finite().min(0.1).max(100).optional(),
  enabled: z.boolean().optional(),
  auth: authSchema.optional(),
});

const entrySchema = z.union([z.string().trim().min(1), entryObjectSchema]);

const storageConfigJsonSchema = z.object({
  database: z.array(entrySchema).optional(),
  images: z.array(entrySchema).optional(),
  panel: z.array(entrySchema).optional(),
  panel_images: z.array(entrySchema).optional(),
});

export interface ParsedStorageEndpoint {
  poolGroup: PoolGroup;
  configKey: StorageConfigGroupKey;
  id: string;
  label: string;
  rawUrl: string;
  dsnHash: string;
  backendKind: NodeBackendKind;
  redactedEndpoint: string;
  slotIndex: number;
  weight: number;
  enabled: boolean;
  region?: string;
  auth: ObjectStorageAuthConfig;
  authHash: string;
}

export interface StorageConfigDiagnostic {
  level: 'error' | 'warning';
  group: StorageConfigGroupKey | 'root';
  messageAr: string;
}

export interface ParsedStorageConfigResult {
  present: boolean;
  valid: boolean;
  parsedAt: string;
  fingerprint: string;
  groups: Record<PoolGroup, ParsedStorageEndpoint[]>;
  groupValid: Record<StorageConfigGroupKey, boolean>;
  diagnostics: StorageConfigDiagnostic[];
  counts: Record<StorageConfigGroupKey, number>;
}

function hashValue(raw: string): string {
  return crypto.createHash('sha256').update(raw.trim(), 'utf8').digest('hex').slice(0, 16);
}

function sanitizeSafeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function redactErrorDetail(msg: string): string {
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgres://[REDACTED]')
    .replace(/https?:\/\/[^@\s'"]+@/gi, 'https://[REDACTED]@')
    .replace(/((?:password|pwd|secret|token|key|accesskeyid|secretaccesskey)\s*[=:]\s*)[^\s&'",}]+/gi, '$1[REDACTED]')
    .slice(0, 220);
}

function emptyGroups(): Record<PoolGroup, ParsedStorageEndpoint[]> {
  return {
    site_data: [],
    site_media: [],
    panel_data: [],
    panel_media: [],
  };
}

/**
 * Safely parses and STRICTLY validates the central `STORAGE_CONFIG` JSON environment variable.
 * - Any invalid URL/protocol/item marks BOTH its group (`groupValid[key] = false`) AND the
 *   overall config (`valid = false`) as invalid — never silently accepting partial bad configs.
 * - Supports unlimited entries per group (`database`, `images`, `panel`, `panel_images`).
 * - Supports optional `auth` (`none` | `bearer` | `s3_sigv4`) for private object storage.
 * - Deduplicates identical URLs within the same group automatically with a warning.
 * - Redacts ALL sensitive credentials from every diagnostic message.
 */
export function parseStorageConfig(
  rawConfig: string | undefined | null
): ParsedStorageConfigResult {
  const parsedAt = new Date().toISOString();
  const trimmed = typeof rawConfig === 'string' ? rawConfig.trim() : '';
  const groups = emptyGroups();
  const diagnostics: StorageConfigDiagnostic[] = [];
  const counts: Record<StorageConfigGroupKey, number> = {
    database: 0,
    images: 0,
    panel: 0,
    panel_images: 0,
  };
  const groupValid: Record<StorageConfigGroupKey, boolean> = {
    database: true,
    images: true,
    panel: true,
    panel_images: true,
  };

  if (!trimmed) {
    diagnostics.push({
      level: 'error',
      group: 'root',
      messageAr:
        'متغير STORAGE_CONFIG غير مضبوط. هو المصدر الوحيد لقواعد البيانات ومستودعات الملفات (تم إلغاء الرجوع التلقائي إلى DATABASE_URL).',
    });
    return {
      present: false,
      valid: false,
      parsedAt,
      fingerprint: 'none',
      groups,
      groupValid: { database: false, images: false, panel: false, panel_images: false },
      diagnostics,
      counts,
    };
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? redactErrorDetail(err.message) : 'صيغة JSON غير صالحة';
    diagnostics.push({
      level: 'error',
      group: 'root',
      messageAr: `تعذر تحليل JSON داخل متغير STORAGE_CONFIG (${detail}). تم رفض الإعداد بالكامل ولا يوجد رجوع تلقائي إلى DATABASE_URL.`,
    });
    return {
      present: true,
      valid: false,
      parsedAt,
      fingerprint: `invalid:${hashValue(trimmed)}`,
      groups,
      groupValid: { database: false, images: false, panel: false, panel_images: false },
      diagnostics,
      counts,
    };
  }

  const validated = storageConfigJsonSchema.safeParse(rawJson);
  if (!validated.success) {
    for (const issue of validated.error.issues.slice(0, 12)) {
      const top = String(issue.path[0] ?? 'root');
      const group: StorageConfigGroupKey | 'root' =
        top === 'database' || top === 'images' || top === 'panel' || top === 'panel_images'
          ? top
          : 'root';
      if (group !== 'root') {
        groupValid[group] = false;
      } else {
        groupValid.database = false;
        groupValid.images = false;
        groupValid.panel = false;
        groupValid.panel_images = false;
      }
      diagnostics.push({
        level: 'error',
        group,
        messageAr: `بنية غير صالحة في STORAGE_CONFIG عند (${issue.path.join('.') || 'root'}): ${redactErrorDetail(issue.message)}`,
      });
    }
    return {
      present: true,
      valid: false,
      parsedAt,
      fingerprint: `invalid:${hashValue(trimmed)}`,
      groups,
      groupValid,
      diagnostics,
      counts,
    };
  }

  const mapping: ReadonlyArray<{
    poolGroup: PoolGroup;
    configKey: StorageConfigGroupKey;
    allowObjectStorage: boolean;
  }> = [
    { poolGroup: 'site_data', configKey: 'database', allowObjectStorage: false },
    { poolGroup: 'site_media', configKey: 'images', allowObjectStorage: true },
    { poolGroup: 'panel_data', configKey: 'panel', allowObjectStorage: false },
    { poolGroup: 'panel_media', configKey: 'panel_images', allowObjectStorage: true },
  ];

  let hasFatalError = false;

  for (const { poolGroup, configKey, allowObjectStorage } of mapping) {
    const rawList = validated.data[configKey] ?? [];
    const seenHashes = new Set<string>();
    const seenIds = new Set<string>();
    let slot = 1;

    for (let idx = 0; idx < rawList.length; idx += 1) {
      const item = rawList[idx];
      const url = (typeof item === 'string' ? item : item.url).trim();
      const weight = typeof item === 'string' ? 1 : (item.weight ?? 1);
      const enabled = typeof item === 'string' ? true : (item.enabled ?? true);
      const region = typeof item === 'string' ? undefined : item.region;
      const customId = typeof item === 'string' ? undefined : item.id;
      const customLabel = typeof item === 'string' ? undefined : item.label;
      const auth: ObjectStorageAuthConfig =
        typeof item === 'string' ? { type: 'none' } : (item.auth ?? { type: 'none' });

      const backendKind = detectBackendKind(url);
      if (backendKind === 'unconfigured') {
        hasFatalError = true;
        groupValid[configKey] = false;
        diagnostics.push({
          level: 'error',
          group: configKey,
          messageAr: `العنصر رقم ${idx + 1} في مجموعة ${configKey} يحتوي بروتوكولاً غير مدعوم (المتوقع postgres:// أو https:// للمستودعات).`,
        });
        continue;
      }

      if (!allowObjectStorage && backendKind !== 'postgres') {
        hasFatalError = true;
        groupValid[configKey] = false;
        diagnostics.push({
          level: 'error',
          group: configKey,
          messageAr: `العنصر رقم ${idx + 1} في مجموعة ${configKey} يجب أن يكون رابط PostgreSQL فقط (postgres:// أو postgresql://).`,
        });
        continue;
      }

      if (allowObjectStorage && backendKind !== 'object_storage') {
        hasFatalError = true;
        groupValid[configKey] = false;
        diagnostics.push({
          level: 'error',
          group: configKey,
          messageAr: `العنصر رقم ${idx + 1} في مجموعة ${configKey} يجب أن يكون رابط Object Storage (https:// أو http:// أو s3:// أو r2://) ولا يُسمح بروابط PostgreSQL داخل مجموعات الوسائط.`,
        });
        continue;
      }

      if (!allowObjectStorage && auth.type !== 'none') {
        hasFatalError = true;
        groupValid[configKey] = false;
        diagnostics.push({
          level: 'error',
          group: configKey,
          messageAr: `إعداد auth في العنصر رقم ${idx + 1} غير مسموح لقواعد PostgreSQL (يُستخدم فقط مع مستودعات الصور والملفات).`,
        });
        continue;
      }

      const dsnHash = hashValue(url);
      if (seenHashes.has(dsnHash)) {
        diagnostics.push({
          level: 'warning',
          group: configKey,
          messageAr: `تم تجاهل رابط مكرر في مجموعة ${configKey} (العنصر رقم ${idx + 1}) منعاً لازدواجية التوزيع.`,
        });
        continue;
      }
      seenHashes.add(dsnHash);

      let entryId = customId ? sanitizeSafeId(customId) : `${configKey}_${slot}`;
      if (seenIds.has(entryId)) {
        entryId = `${entryId}_${slot}`;
      }
      seenIds.add(entryId);

      const authHash = hashValue(JSON.stringify(auth));
      const label = customLabel || `${configKey}[${slot}]`;
      groups[poolGroup].push({
        poolGroup,
        configKey,
        id: entryId,
        label,
        rawUrl: url,
        dsnHash,
        backendKind,
        redactedEndpoint: redactEndpoint(url),
        slotIndex: slot,
        weight,
        enabled,
        ...(region ? { region } : {}),
        auth,
        authHash,
      });
      slot += 1;
    }

    counts[configKey] = groups[poolGroup].length;
  }

  // Strictly invalidate any group that failed validation (do not partially accept bad group)
  for (const { poolGroup, configKey } of mapping) {
    if (!groupValid[configKey]) {
      groups[poolGroup] = [];
      counts[configKey] = 0;
    }
  }

  return {
    present: true,
    valid: !hasFatalError,
    parsedAt,
    fingerprint: hashValue(trimmed),
    groups,
    groupValid,
    diagnostics,
    counts,
  };
}

/**
 * Generates a safe, redacted summary of the parsed STORAGE_CONFIG for logs & Admin UI.
 * Never returns raw URLs, credentials, auth tokens, or JSON content.
 */
export function buildSafeStorageConfigSummary(result: ParsedStorageConfigResult) {
  return {
    present: result.present,
    valid: result.valid,
    parsedAt: result.parsedAt,
    counts: { ...result.counts },
    groupValid: { ...result.groupValid },
    diagnostics: result.diagnostics.slice(0, 20),
    totalEndpoints:
      result.counts.database +
      result.counts.images +
      result.counts.panel +
      result.counts.panel_images,
  };
}
