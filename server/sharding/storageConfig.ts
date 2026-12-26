import crypto from 'node:crypto';
import { z } from 'zod';
import type { ObjectStorageAuthConfig } from './s3Auth.ts';
import {
  detectBackendKind,
  redactEndpoint,
  type NodeBackendKind,
  type ObjectStorageEnvSlotSummary,
  type PoolGroup,
} from './types.ts';

export type StorageConfigGroupKey = 'database' | 'images' | 'panel' | 'panel_images';

export type PoolConfigSource = 'storage_config' | 's3_env' | 'unconfigured';

export const POOL_TO_STORAGE_KEY: Record<PoolGroup, StorageConfigGroupKey> = {
  site_data: 'database',
  site_media: 'images',
  panel_data: 'panel',
  panel_media: 'panel_images',
};

export interface ObjectStorageSlotSpec {
  slot: 1 | 2 | 3 | 4 | 5;
  poolGroup: Extract<PoolGroup, 'site_media' | 'panel_media'>;
  configKey: 'images' | 'panel_images';
  defaultId: string;
  defaultLabel: string;
  endpointKey: string;
  accessKeyIdKey: string;
  secretAccessKeyKey: string;
  regionKey: string;
  bucketKey: string;
}

/**
 * Single authoritative mapping for all 5 independent Object Storage repositories (25 env vars):
 * - Slots 1, 2, 3 -> `images` (`site_media`)
 * - Slots 4, 5    -> `panel_images` (`panel_media`)
 *
 * All 5 repositories may share the same bucket name (e.g. `site-media-01`) because each
 * repository has its own independent endpoint, region, and SigV4 credentials.
 */
export const OBJECT_STORAGE_ENV_SLOTS: ReadonlyArray<ObjectStorageSlotSpec> = [
  {
    slot: 1,
    poolGroup: 'site_media',
    configKey: 'images',
    defaultId: 'site-images-1',
    defaultLabel: 'Site Images 1 (site-images-1)',
    endpointKey: 'AWS_ENDPOINT_URL_S3_1',
    accessKeyIdKey: 'AWS_ACCESS_KEY_ID_1',
    secretAccessKeyKey: 'AWS_SECRET_ACCESS_KEY_1',
    regionKey: 'AWS_REGION_1',
    bucketKey: 'S3_BUCKET_1',
  },
  {
    slot: 2,
    poolGroup: 'site_media',
    configKey: 'images',
    defaultId: 'site-images-2',
    defaultLabel: 'Site Images 2 (site-images-2)',
    endpointKey: 'AWS_ENDPOINT_URL_S3_2',
    accessKeyIdKey: 'AWS_ACCESS_KEY_ID_2',
    secretAccessKeyKey: 'AWS_SECRET_ACCESS_KEY_2',
    regionKey: 'AWS_REGION_2',
    bucketKey: 'S3_BUCKET_2',
  },
  {
    slot: 3,
    poolGroup: 'site_media',
    configKey: 'images',
    defaultId: 'site-images-3',
    defaultLabel: 'Site Images 3 (site-images-3)',
    endpointKey: 'AWS_ENDPOINT_URL_S3_3',
    accessKeyIdKey: 'AWS_ACCESS_KEY_ID_3',
    secretAccessKeyKey: 'AWS_SECRET_ACCESS_KEY_3',
    regionKey: 'AWS_REGION_3',
    bucketKey: 'S3_BUCKET_3',
  },
  {
    slot: 4,
    poolGroup: 'panel_media',
    configKey: 'panel_images',
    defaultId: 'panel-images-1',
    defaultLabel: 'Panel Images 1 (panel-images-1)',
    endpointKey: 'AWS_ENDPOINT_URL_S3_4',
    accessKeyIdKey: 'AWS_ACCESS_KEY_ID_4',
    secretAccessKeyKey: 'AWS_SECRET_ACCESS_KEY_4',
    regionKey: 'AWS_REGION_4',
    bucketKey: 'S3_BUCKET_4',
  },
  {
    slot: 5,
    poolGroup: 'panel_media',
    configKey: 'panel_images',
    defaultId: 'panel-images-2',
    defaultLabel: 'Panel Images 2 (panel-images-2)',
    endpointKey: 'AWS_ENDPOINT_URL_S3_5',
    accessKeyIdKey: 'AWS_ACCESS_KEY_ID_5',
    secretAccessKeyKey: 'AWS_SECRET_ACCESS_KEY_5',
    regionKey: 'AWS_REGION_5',
    bucketKey: 'S3_BUCKET_5',
  },
];

export const OBJECT_STORAGE_ENV_KEYS: ReadonlyArray<string> = OBJECT_STORAGE_ENV_SLOTS.flatMap(
  (s) => [s.endpointKey, s.accessKeyIdKey, s.secretAccessKeyKey, s.regionKey, s.bucketKey]
);

const postgresEntryObjectSchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    url: z.string().trim().min(1),
    label: z.string().trim().max(80).optional(),
    region: z.string().trim().max(40).optional(),
    weight: z.number().finite().min(0.1).max(100).optional(),
    enabled: z.boolean().optional(),
    auth: z.unknown().optional(),
  })
  .strict();

const postgresEntrySchema = z.union([z.string().trim().min(1), postgresEntryObjectSchema]);

/**
 * Media entries inside `STORAGE_CONFIG` are METADATA-ONLY (zero credentials or secret keys).
 * Connection endpoints and SigV4 credentials come exclusively from env vars `AWS_*_1..5` + `S3_BUCKET_1..5`.
 */
const mediaMetadataEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    envSlot: z.number().int().min(1).max(5).optional(),
    label: z.string().trim().max(80).optional(),
    region: z.string().trim().max(40).optional(),
    weight: z.number().finite().min(0.1).max(100).optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const storageConfigJsonSchema = z
  .object({
    database: z.array(postgresEntrySchema).optional(),
    panel: z.array(postgresEntrySchema).optional(),
    images: z.array(mediaMetadataEntrySchema).optional(),
    panel_images: z.array(mediaMetadataEntrySchema).optional(),
  })
  .strict();

export interface ParsedStorageEndpoint {
  poolGroup: PoolGroup;
  configKey: StorageConfigGroupKey;
  configSource: Exclude<PoolConfigSource, 'unconfigured'>;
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
  bucket?: string;
  envSlot?: number;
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
  objectStorageSlots: ObjectStorageEnvSlotSummary[];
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
    .replace(
      /((?:password|pwd|secret|token|key|accesskeyid|secretaccesskey)\s*[=:]\s*)[^\s&'",}]+/gi,
      '$1[REDACTED]'
    )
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
 * Validates and constructs a canonical Path-Style Object Storage base URL without duplicating
 * the bucket name inside the path. Compatible with Neon Object Storage, AWS S3, Cloudflare R2,
 * MinIO, and other S3-compatible HTTP APIs.
 */
export function buildObjectStorageUrl(
  rawEndpoint: string,
  rawBucket: string
):
  | { ok: true; baseUrl: string; endpointOrigin: string; bucket: string }
  | { ok: false; errorAr: string } {
  const endpoint = rawEndpoint.trim();
  const bucket = rawBucket.trim();

  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/i.test(bucket) || bucket.includes('..') || bucket.includes('/')) {
    return {
      ok: false,
      errorAr: 'اسم S3 Bucket غير صالح (يجب أن يكون 3..63 حرفاً دون شرطات مائلة أو مسافات).',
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
      errorAr: 'بروتوكول AWS_ENDPOINT_URL_S3 يجب أن يكون https:// (أو http:// في الاختبارات المحلية فقط).',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      errorAr: 'لا يُسمح بتضمين بيانات الاعتماد داخل AWS_ENDPOINT_URL_S3.',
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

interface MediaMetaOverride {
  id?: string;
  envSlot?: number;
  label?: string;
  region?: string;
  weight?: number;
  enabled?: boolean;
}

/**
 * Parses and strictly validates the 5 independent Object Storage repositories from env vars
 * `AWS_ENDPOINT_URL_S3_{1..5}`, `AWS_ACCESS_KEY_ID_{1..5}`, `AWS_SECRET_ACCESS_KEY_{1..5}`,
 * `AWS_REGION_{1..5}`, and `S3_BUCKET_{1..5}`.
 *
 * - All 5 env vars unset for a slot -> slot unconfigured (no error).
 * - Partial env vars (1..4 set) -> fatal validation error on that group.
 * - All 5 set -> validates endpoint, bucket, region, keys and builds canonical Path-Style URL.
 * - Never leaks access keys or secret keys in diagnostics or summaries.
 */
export function parseObjectStorageEnv(
  env: Record<string, string | undefined>,
  metadataOverrides: Record<'images' | 'panel_images', MediaMetaOverride[]> = {
    images: [],
    panel_images: [],
  }
): {
  entries: Record<'site_media' | 'panel_media', ParsedStorageEndpoint[]>;
  slots: ObjectStorageEnvSlotSummary[];
  diagnostics: StorageConfigDiagnostic[];
  groupValid: Record<'images' | 'panel_images', boolean>;
} {
  const entries: Record<'site_media' | 'panel_media', ParsedStorageEndpoint[]> = {
    site_media: [],
    panel_media: [],
  };
  const slots: ObjectStorageEnvSlotSummary[] = [];
  const diagnostics: StorageConfigDiagnostic[] = [];
  const groupValid: Record<'images' | 'panel_images', boolean> = {
    images: true,
    panel_images: true,
  };
  const seenUrlsByGroup: Record<'images' | 'panel_images', Set<string>> = {
    images: new Set(),
    panel_images: new Set(),
  };
  const slotCounter: Record<'images' | 'panel_images', number> = {
    images: 1,
    panel_images: 1,
  };

  for (const spec of OBJECT_STORAGE_ENV_SLOTS) {
    const endpoint = env[spec.endpointKey]?.trim() ?? '';
    const accessKeyId = env[spec.accessKeyIdKey]?.trim() ?? '';
    const secretAccessKey = env[spec.secretAccessKeyKey]?.trim() ?? '';
    const region = env[spec.regionKey]?.trim() ?? '';
    const bucket = env[spec.bucketKey]?.trim() ?? '';

    const pairs: Array<[string, string]> = [
      [spec.endpointKey, endpoint],
      [spec.accessKeyIdKey, accessKeyId],
      [spec.secretAccessKeyKey, secretAccessKey],
      [spec.regionKey, region],
      [spec.bucketKey, bucket],
    ];
    const presentCount = pairs.filter(([, v]) => Boolean(v)).length;
    const missingKeys = pairs.filter(([, v]) => !v).map(([k]) => k);

    const overridesList = metadataOverrides[spec.configKey] ?? [];
    const matchedOverride =
      overridesList.find((o) => o.envSlot === spec.slot) ??
      overridesList.find((o) => o.id && sanitizeSafeId(o.id) === spec.defaultId);

    const effectiveId = matchedOverride?.id ? sanitizeSafeId(matchedOverride.id) : spec.defaultId;

    if (presentCount === 0) {
      slots.push({
        slot: spec.slot,
        poolGroup: spec.poolGroup,
        configKey: spec.configKey,
        id: effectiveId,
        configured: false,
        valid: true,
        bucket: null,
        region: null,
        redactedEndpoint: 'غير مُعد',
        missingKeys: [],
      });
      continue;
    }

    if (missingKeys.length > 0) {
      groupValid[spec.configKey] = false;
      diagnostics.push({
        level: 'error',
        group: spec.configKey,
        messageAr: `إعداد مستودع Object Storage رقم ${spec.slot} (${effectiveId}) غير مكتمل. المتغيرات الناقصة: ${missingKeys.join(', ')}.`,
      });
      slots.push({
        slot: spec.slot,
        poolGroup: spec.poolGroup,
        configKey: spec.configKey,
        id: effectiveId,
        configured: true,
        valid: false,
        bucket: bucket || null,
        region: region || null,
        redactedEndpoint: endpoint ? redactEndpoint(endpoint) : 'غير مُعد',
        missingKeys,
      });
      continue;
    }

    if (region.length > 40 || !/^[a-zA-Z0-9._-]+$/.test(region)) {
      groupValid[spec.configKey] = false;
      diagnostics.push({
        level: 'error',
        group: spec.configKey,
        messageAr: `قيمة ${spec.regionKey} لمستودع Object Storage رقم ${spec.slot} (${effectiveId}) غير صالحة.`,
      });
      slots.push({
        slot: spec.slot,
        poolGroup: spec.poolGroup,
        configKey: spec.configKey,
        id: effectiveId,
        configured: true,
        valid: false,
        bucket,
        region: null,
        redactedEndpoint: redactEndpoint(endpoint),
        missingKeys: [],
      });
      continue;
    }

    const builtUrl = buildObjectStorageUrl(endpoint, bucket);
    if (!builtUrl.ok) {
      groupValid[spec.configKey] = false;
      diagnostics.push({
        level: 'error',
        group: spec.configKey,
        messageAr: `خطأ في مستودع Object Storage رقم ${spec.slot} (${effectiveId}): ${builtUrl.errorAr}`,
      });
      slots.push({
        slot: spec.slot,
        poolGroup: spec.poolGroup,
        configKey: spec.configKey,
        id: effectiveId,
        configured: true,
        valid: false,
        bucket,
        region,
        redactedEndpoint: redactEndpoint(endpoint),
        missingKeys: [],
      });
      continue;
    }

    const urlHash = hashValue(builtUrl.baseUrl);
    if (seenUrlsByGroup[spec.configKey].has(urlHash)) {
      diagnostics.push({
        level: 'warning',
        group: spec.configKey,
        messageAr: `تم تجاهل مستودع مكرر رقم ${spec.slot} (${effectiveId}) لأنه يطابق نفس Endpoint والـ Bucket داخل مجموعة ${spec.configKey}.`,
      });
      slots.push({
        slot: spec.slot,
        poolGroup: spec.poolGroup,
        configKey: spec.configKey,
        id: effectiveId,
        configured: true,
        valid: false,
        bucket: builtUrl.bucket,
        region,
        redactedEndpoint: `${builtUrl.endpointOrigin}/${builtUrl.bucket}`,
        missingKeys: [],
      });
      continue;
    }
    seenUrlsByGroup[spec.configKey].add(urlHash);

    const auth: ObjectStorageAuthConfig = {
      type: 's3_sigv4',
      accessKeyId,
      secretAccessKey,
      region,
      service: 's3',
    };
    const authHash = hashValue(JSON.stringify(auth));
    const localIdx = slotCounter[spec.configKey]++;
    const label = matchedOverride?.label || spec.defaultLabel;
    const weight = matchedOverride?.weight ?? 1;
    const enabled = matchedOverride?.enabled ?? true;
    const redactedEp = `${builtUrl.endpointOrigin}/${builtUrl.bucket}`;

    entries[spec.poolGroup].push({
      poolGroup: spec.poolGroup,
      configKey: spec.configKey,
      configSource: 's3_env',
      id: effectiveId,
      label,
      rawUrl: builtUrl.baseUrl,
      dsnHash: urlHash,
      backendKind: 'object_storage',
      redactedEndpoint: redactedEp,
      slotIndex: localIdx,
      weight,
      enabled,
      region,
      bucket: builtUrl.bucket,
      envSlot: spec.slot,
      auth,
      authHash,
    });

    slots.push({
      slot: spec.slot,
      poolGroup: spec.poolGroup,
      configKey: spec.configKey,
      id: effectiveId,
      configured: true,
      valid: true,
      bucket: builtUrl.bucket,
      region,
      redactedEndpoint: redactedEp,
      missingKeys: [],
    });
  }

  // Strictly clear any media group that failed validation (no partial silently-accepted bad group)
  if (!groupValid.images) {
    entries.site_media = [];
  }
  if (!groupValid.panel_images) {
    entries.panel_media = [];
  }

  return { entries, slots, diagnostics, groupValid };
}

/**
 * Centralized Storage Config Builder combining the two authoritative sources:
 * 1. `env.STORAGE_CONFIG` (JSON) — EXCLUSIVE source for PostgreSQL (`database`, `panel`)
 *    and optional non-secret metadata (`id`, `label`, `weight`, `enabled`, `envSlot`) for media groups.
 * 2. `AWS_*_1..5` + `S3_BUCKET_1..5` env vars — EXCLUSIVE source for all 5 Object Storage repositories:
 *    - Slots 1, 2, 3 -> `images` (`site_media`)
 *    - Slots 4, 5    -> `panel_images` (`panel_media`)
 *
 * Strictly rejects any inline credentials/URLs inside media groups of `STORAGE_CONFIG`.
 * Strictly ignores any legacy database env vars (`DATABASE_URL`, `DATABASE_URL_1..5`, `DATA_URL*`).
 */
export function buildStorageConfig(
  env: Record<string, string | undefined> = process.env
): ParsedStorageConfigResult {
  const parsedAt = new Date().toISOString();
  const rawConfig = env.STORAGE_CONFIG;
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
  const mediaOverrides: Record<'images' | 'panel_images', MediaMetaOverride[]> = {
    images: [],
    panel_images: [],
  };

  let hasFatalError = false;
  let jsonPresent = Boolean(trimmed);

  if (!trimmed) {
    groupValid.database = false;
    groupValid.panel = false;
    diagnostics.push({
      level: 'error',
      group: 'root',
      messageAr:
        'متغير STORAGE_CONFIG غير مضبوط. هو المصدر الوحيد لقواعد PostgreSQL (database وpanel) ولا يوجد أي رجوع إلى متغيرات أخرى.',
    });
  } else {
    let rawJson: unknown;
    let jsonOk = false;
    try {
      rawJson = JSON.parse(trimmed);
      jsonOk = true;
    } catch (err) {
      hasFatalError = true;
      groupValid.database = false;
      groupValid.panel = false;
      groupValid.images = false;
      groupValid.panel_images = false;
      const detail = err instanceof Error ? redactErrorDetail(err.message) : 'صيغة JSON غير صالحة';
      diagnostics.push({
        level: 'error',
        group: 'root',
        messageAr: `تعذر تحليل JSON داخل متغير STORAGE_CONFIG (${detail}). تم رفض الإعداد بالكامل.`,
      });
    }

    if (jsonOk) {
      const validated = storageConfigJsonSchema.safeParse(rawJson);
      if (!validated.success) {
        hasFatalError = true;
        groupValid.database = false;
        groupValid.panel = false;
        groupValid.images = false;
        groupValid.panel_images = false;
        for (const issue of validated.error.issues.slice(0, 12)) {
          const top = String(issue.path[0] ?? 'root');
          const group: StorageConfigGroupKey | 'root' =
            top === 'database' || top === 'images' || top === 'panel' || top === 'panel_images'
              ? top
              : 'root';
          const isMediaCredError =
            (group === 'images' || group === 'panel_images') &&
            issue.code === 'unrecognized_keys';
          diagnostics.push({
            level: 'error',
            group,
            messageAr: isMediaCredError
              ? `يُمنع وضع روابط أو مفاتيح مصادقة Object Storage داخل STORAGE_CONFIG (${group}). ضعها في متغيرات البيئة AWS_*_1..5 وS3_BUCKET_1..5.`
              : `بنية غير صالحة في STORAGE_CONFIG عند (${issue.path.join('.') || 'root'}): ${redactErrorDetail(issue.message)}`,
          });
        }
      } else {
        // Parse PostgreSQL groups exclusively from STORAGE_CONFIG
        const pgGroups: ReadonlyArray<{
          poolGroup: 'site_data' | 'panel_data';
          configKey: 'database' | 'panel';
        }> = [
          { poolGroup: 'site_data', configKey: 'database' },
          { poolGroup: 'panel_data', configKey: 'panel' },
        ];

        for (const { poolGroup, configKey } of pgGroups) {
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
            const hasAuthProp = typeof item === 'object' && item !== null && item.auth !== undefined;

            if (hasAuthProp) {
              hasFatalError = true;
              groupValid[configKey] = false;
              diagnostics.push({
                level: 'error',
                group: configKey,
                messageAr: `إعداد auth غير مسموح في العنصر رقم ${idx + 1} من مجموعة ${configKey} (خاص بقواعد PostgreSQL فقط).`,
              });
              continue;
            }

            const backendKind = detectBackendKind(url);
            if (backendKind !== 'postgres') {
              hasFatalError = true;
              groupValid[configKey] = false;
              diagnostics.push({
                level: 'error',
                group: configKey,
                messageAr: `العنصر رقم ${idx + 1} في مجموعة ${configKey} يجب أن يكون رابط PostgreSQL فقط (postgres:// أو postgresql://).`,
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

            const auth: ObjectStorageAuthConfig = { type: 'none' };
            groups[poolGroup].push({
              poolGroup,
              configKey,
              configSource: 'storage_config',
              id: entryId,
              label: customLabel || `${configKey}[${slot}]`,
              rawUrl: url,
              dsnHash,
              backendKind: 'postgres',
              redactedEndpoint: redactEndpoint(url),
              slotIndex: slot,
              weight,
              enabled,
              ...(region ? { region } : {}),
              auth,
              authHash: hashValue(JSON.stringify(auth)),
            });
            slot += 1;
          }
        }

        // Capture validated non-secret metadata overrides for Object Storage slots 1..5
        const rawImages = validated.data.images ?? [];
        const rawPanelImages = validated.data.panel_images ?? [];
        for (const item of rawImages) {
          if (item.envSlot && ![1, 2, 3].includes(item.envSlot)) {
            hasFatalError = true;
            groupValid.images = false;
            diagnostics.push({
              level: 'error',
              group: 'images',
              messageAr: `الحقل envSlot داخل images يجب أن يكون 1 أو 2 أو 3 فقط (تم العثور على ${item.envSlot}).`,
            });
            continue;
          }
          mediaOverrides.images.push(item);
        }
        for (const item of rawPanelImages) {
          if (item.envSlot && ![4, 5].includes(item.envSlot)) {
            hasFatalError = true;
            groupValid.panel_images = false;
            diagnostics.push({
              level: 'error',
              group: 'panel_images',
              messageAr: `الحقل envSlot داخل panel_images يجب أن يكون 4 أو 5 فقط (تم العثور على ${item.envSlot}).`,
            });
            continue;
          }
          mediaOverrides.panel_images.push(item);
        }
      }
    }
  }

  // Build Object Storage repositories exclusively from AWS_*_1..5 + S3_BUCKET_1..5
  const s3Parsed = parseObjectStorageEnv(env, mediaOverrides);
  diagnostics.push(...s3Parsed.diagnostics);
  if (!s3Parsed.groupValid.images) {
    hasFatalError = true;
    groupValid.images = false;
  }
  if (!s3Parsed.groupValid.panel_images) {
    hasFatalError = true;
    groupValid.panel_images = false;
  }
  if (groupValid.images) {
    groups.site_media = s3Parsed.entries.site_media;
  }
  if (groupValid.panel_images) {
    groups.panel_media = s3Parsed.entries.panel_media;
  }

  // Strictly invalidate any group that failed validation
  if (!groupValid.database) groups.site_data = [];
  if (!groupValid.panel) groups.panel_data = [];
  if (!groupValid.images) groups.site_media = [];
  if (!groupValid.panel_images) groups.panel_media = [];

  counts.database = groups.site_data.length;
  counts.panel = groups.panel_data.length;
  counts.images = groups.site_media.length;
  counts.panel_images = groups.panel_media.length;

  const anyS3EnvPresent = s3Parsed.slots.some((s) => s.configured);
  const overallPresent = jsonPresent || anyS3EnvPresent;

  // Compute combined safe fingerprint (hashes only, never raw secrets)
  const fpSource = [
    trimmed ? hashValue(trimmed) : 'no-json',
    ...OBJECT_STORAGE_ENV_SLOTS.map((s) => {
      const vals = [
        env[s.endpointKey] ?? '',
        env[s.accessKeyIdKey] ?? '',
        env[s.secretAccessKeyKey] ?? '',
        env[s.regionKey] ?? '',
        env[s.bucketKey] ?? '',
      ].join('|');
      return `${s.slot}:${hashValue(vals)}`;
    }),
  ].join(':');

  // If JSON is absent and no S3 vars are present, valid=false
  const isValid = overallPresent && !hasFatalError && (jsonPresent || counts.images + counts.panel_images > 0);
  if (!jsonPresent) {
    // Missing STORAGE_CONFIG is always an invalid/incomplete overall configuration for PostgreSQL
    hasFatalError = true;
  }

  return {
    present: overallPresent,
    valid: isValid && !hasFatalError,
    parsedAt,
    fingerprint: overallPresent ? hashValue(fpSource) : 'none',
    groups,
    groupValid,
    diagnostics,
    counts,
    objectStorageSlots: s3Parsed.slots,
  };
}

/**
 * Convenience wrapper matching the historical signature.
 * Combines `rawConfig` (`STORAGE_CONFIG`) with optional `env` for Object Storage slots 1..5.
 */
export function parseStorageConfig(
  rawConfig: string | undefined | null,
  env?: Record<string, string | undefined>
): ParsedStorageConfigResult {
  const mergedEnv: Record<string, string | undefined> = env
    ? { ...env, STORAGE_CONFIG: rawConfig ?? undefined }
    : { STORAGE_CONFIG: rawConfig ?? undefined };
  return buildStorageConfig(mergedEnv);
}

/**
 * Generates a safe, redacted summary of the parsed storage configuration for logs & Admin UI.
 * Never returns raw URLs, credentials, auth tokens, S3 keys, or JSON content.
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
