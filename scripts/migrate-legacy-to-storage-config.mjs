#!/usr/bin/env node
/**
 * Safe, standalone, idempotent migration tool from a legacy single PostgreSQL database
 * into the exclusive STORAGE_CONFIG multi-shard architecture.
 *
 * SAFETY GUARANTEES:
 * - Never modifies, updates, deletes, drops, or truncates the source database.
 * - Default mode is --dry-run. Actual writes require --execute.
 * - Refuses --execute when STORAGE_CONFIG or --source-url is missing/invalid.
 * - Never imported or called by the running web application.
 * - Deduplicates attachment blobs by SHA-256 when uploading into `images` Object Storage.
 * - Strictly routes site tables -> `database` (site_data), attachment bytes -> `images` (site_media),
 *   and admin panel tables -> `panel` (panel_data).
 *
 * Usage:
 *   node scripts/migrate-legacy-to-storage-config.mjs --source-url "postgres://..." --dry-run
 *   node scripts/migrate-legacy-to-storage-config.mjs --source-url "postgres://..." --execute --verify --report migration-report.json
 */

import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { neon } from '@neondatabase/serverless';
import {
  StorageManager,
  computeContentSha256,
  detectBackendKind,
  redactEndpoint,
} from '../server/sharding/index.ts';

const SITE_TABLES = [
  { name: 'users', entityType: 'user', idColumn: 'id' },
  { name: 'user_sessions', entityType: 'session', idColumn: 'id' },
  { name: 'contacts', entityType: 'contact', idColumn: 'id' },
  { name: 'threads', entityType: 'thread', idColumn: 'id' },
  { name: 'group_members', entityType: 'group_member', idColumn: 'id' },
  { name: 'messages', entityType: 'message', idColumn: 'id' },
  { name: 'attachments', entityType: 'attachment', idColumn: 'id' },
  { name: 'calls', entityType: 'call', idColumn: 'id' },
  { name: 'user_blocks', entityType: 'block', idColumn: 'id' },
  { name: 'site_config', entityType: 'setting', idColumn: 'key' },
  { name: 'allowed_prefixes', entityType: 'setting', idColumn: 'prefix' },
];

const PANEL_TABLES = [
  { name: 'admin_credentials', entityType: 'admin_credential', idColumn: 'id' },
  { name: 'admin_sessions', entityType: 'admin_session', idColumn: 'id' },
  { name: 'admin_audit_logs', entityType: 'audit', idColumn: 'id' },
  { name: 'admin_trash_items', entityType: 'trash', idColumn: 'id' },
];

function parseArgs(argv) {
  const opts = {
    sourceUrl: process.env.LEGACY_SOURCE_DATABASE_URL || '',
    dryRun: true,
    execute: false,
    verify: false,
    reportPath: '',
    batchSize: 100,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--execute') {
      opts.execute = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
      opts.execute = false;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--source-url' && argv[i + 1]) {
      opts.sourceUrl = argv[++i];
    } else if (arg === '--report' && argv[i + 1]) {
      opts.reportPath = argv[++i];
    } else if (arg === '--batch-size' && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0 && n <= 1000) opts.batchSize = n;
    }
  }
  return opts;
}

function sha256Json(value) {
  const stable = JSON.stringify(value ?? null, Object.keys(value ?? {}).sort());
  return crypto.createHash('sha256').update(stable).digest('hex');
}

function safeIdent(name) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier blocked: ${name}`);
  }
  return `"${name}"`;
}

function formatPgPlaceholderList(count) {
  return Array.from({ length: count }, (_, idx) => `$${idx + 1}`).join(', ');
}

function buildInsertSql(tableName, columns) {
  const safeTable = safeIdent(tableName);
  const colList = columns.map(safeIdent).join(', ');
  const placeholders = formatPgPlaceholderList(columns.length);
  return `INSERT INTO ${safeTable} (${colList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
}

async function queryRaw(sqlClient, queryText, params = []) {
  if (typeof sqlClient.query === 'function') {
    const res = await sqlClient.query(queryText, params);
    return Array.isArray(res) ? res : (res?.rows ?? []);
  }
  // Fallback for mocked clients that only expose tagged template calls
  return sqlClient([queryText], ...params);
}

async function inspectSourceDatabase(sourceSql) {
  const tables = await sourceSql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `;

  const columns = await sourceSql`
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position
  `;

  const indexes = await sourceSql`
    SELECT tablename, indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname
  `;

  const constraints = await sourceSql`
    SELECT
      tc.table_name,
      tc.constraint_name,
      tc.constraint_type
    FROM information_schema.table_constraints tc
    WHERE tc.table_schema = 'public'
    ORDER BY tc.table_name, tc.constraint_name
  `;

  const tableNames = tables.map((t) => String(t.table_name));
  const rowCounts = {};
  for (const name of tableNames) {
    const countRows = await queryRaw(sourceSql, `SELECT COUNT(*)::int AS c FROM ${safeIdent(name)}`);
    rowCounts[name] = Number(countRows[0]?.c ?? 0);
  }

  return {
    tableNames,
    columnsByTable: columns.reduce((acc, col) => {
      const t = String(col.table_name);
      acc[t] = acc[t] ?? [];
      acc[t].push({
        name: String(col.column_name),
        dataType: String(col.data_type),
        nullable: col.is_nullable === 'YES',
      });
      return acc;
    }, {}),
    indexesCount: indexes.length,
    constraintsCount: constraints.length,
    rowCounts,
  };
}

function resolveLogicalId(tableDef, row, indexFallback) {
  const raw = row[tableDef.idColumn];
  if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
    return String(raw);
  }
  if (row.id !== undefined && row.id !== null) return String(row.id);
  return `${tableDef.name}:${indexFallback}:${sha256Json(row).slice(0, 12)}`;
}

async function migrateTableRows({
  sourceSql,
  storageManager,
  poolGroup,
  tableDef,
  columns,
  opts,
  stats,
  mediaDedupCache,
  groupByThreadId,
}) {
  const tableName = tableDef.name;
  const colNames = columns.map((c) => c.name);
  const selectCols = colNames.map(safeIdent).join(', ');
  const orderCol = colNames.includes(tableDef.idColumn)
    ? safeIdent(tableDef.idColumn)
    : safeIdent(colNames[0]);

  const sourceCountRows = await queryRaw(sourceSql, `SELECT COUNT(*)::int AS c FROM ${safeIdent(tableName)}`);
  const totalSourceRows = Number(sourceCountRows[0]?.c ?? 0);
  const tableReport = {
    table: tableName,
    targetPool: poolGroup,
    sourceRows: totalSourceRows,
    migratedRows: 0,
    skippedDuplicates: 0,
    mediaBlobsExtracted: 0,
    mediaBlobsDeduplicated: 0,
    sourceChecksumPreview: '',
    targetErrors: [],
  };

  const checksumHash = crypto.createHash('sha256');
  let offset = 0;

  while (offset < totalSourceRows) {
    const rows = await queryRaw(
      sourceSql,
      `SELECT ${selectCols} FROM ${safeIdent(tableName)} ORDER BY ${orderCol} LIMIT $1 OFFSET $2`,
      [opts.batchSize, offset]
    );
    if (!rows.length) break;

    for (let idx = 0; idx < rows.length; idx += 1) {
      const row = rows[idx];
      const logicalId = resolveLogicalId(tableDef, row, offset + idx);
      checksumHash.update(`${logicalId}:${sha256Json(row)}\n`);

      if (opts.dryRun) {
        if (tableName === 'attachments' && row.content_base64) {
          const buf = Buffer.from(String(row.content_base64), 'base64');
          const hash = computeContentSha256(buf);
          if (mediaDedupCache.has(hash)) {
            tableReport.mediaBlobsDeduplicated += 1;
          } else {
            mediaDedupCache.set(hash, `dry-run:${hash.slice(0, 12)}`);
            tableReport.mediaBlobsExtracted += 1;
          }
        }
        tableReport.migratedRows += 1;
        continue;
      }

      try {
        const targetRow = { ...row };

        // For attachments with legacy base64 blobs, move binary data into `images` (site_media)
        if (tableName === 'attachments' && targetRow.content_base64) {
          if (!storageManager.isPoolConfigured('site_media')) {
            throw new Error('مجموعة images في STORAGE_CONFIG غير مُعدة لترحيل مرفقات content_base64.');
          }
          const rawBuf = Buffer.from(String(targetRow.content_base64), 'base64');
          const contentHash = computeContentSha256(rawBuf);
          const stored = await storageManager.storeMedia({
            poolGroup: 'site_media',
            buffer: rawBuf,
            fileName: String(targetRow.file_name || `attachment-${logicalId}.bin`),
            mimeType: String(targetRow.mime_type || 'application/octet-stream'),
            idempotencyKey: `migrate-media:${logicalId}:${contentHash.slice(0, 16)}`,
          });

          if (stored.deduplicated || mediaDedupCache.has(contentHash)) {
            tableReport.mediaBlobsDeduplicated += 1;
          } else {
            tableReport.mediaBlobsExtracted += 1;
          }
          mediaDedupCache.set(contentHash, stored.objectId);

          if (colNames.includes('media_object_id')) targetRow.media_object_id = stored.objectId;
          if (colNames.includes('media_shard_id')) targetRow.media_shard_id = stored.shardId;
          if (colNames.includes('content_base64')) targetRow.content_base64 = null;
        }

        // Preserve co-location for group_members & group messages on their thread/group shard
        const groupShardId =
          (tableName === 'group_members' || tableName === 'messages') &&
          targetRow.thread_id &&
          groupByThreadId.has(String(targetRow.thread_id))
            ? groupByThreadId.get(String(targetRow.thread_id))
            : null;

        const insertCols = Object.keys(targetRow);
        const insertValues = insertCols.map((c) => targetRow[c]);
        const insertSql = buildInsertSql(tableName, insertCols);

        if (groupShardId) {
          await storageManager.executeOnNode(poolGroup, groupShardId, 'write', async (client) => {
            await queryRaw(client, insertSql, insertValues);
          });
          await storageManager.getRegistry().upsert({
            recordId: logicalId,
            entityType: tableDef.entityType,
            poolGroup,
            shardId: groupShardId,
            sizeBytes: Buffer.byteLength(JSON.stringify(targetRow), 'utf8'),
          });
          tableReport.migratedRows += 1;
        } else {
          const writeOut = await storageManager.write({
            poolGroup,
            entityType: tableDef.entityType,
            recordId: logicalId,
            idempotencyKey: `migrate:${poolGroup}:${tableName}:${logicalId}`,
            payloadSizeBytes: Buffer.byteLength(JSON.stringify(targetRow), 'utf8'),
            writeFn: async ({ client }) => {
              if (!client) throw new Error(`لا يوجد عميل SQL صالح للعقدة في مجموعة ${poolGroup}.`);
              await queryRaw(client, insertSql, insertValues);
              return { migrated: true };
            },
          });

          if (writeOut.idempotentReplay) {
            tableReport.skippedDuplicates += 1;
          } else {
            tableReport.migratedRows += 1;
          }

          if (tableName === 'threads' && targetRow.is_group) {
            groupByThreadId.set(logicalId, writeOut.shardId);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        tableReport.targetErrors.push({ id: logicalId, error: msg });
        stats.errors.push(`[${tableName}:${logicalId}] ${msg}`);
      }
    }

    offset += rows.length;
  }

  tableReport.sourceChecksumPreview = checksumHash.digest('hex');

  if (opts.verify && opts.execute && storageManager.isPoolConfigured(poolGroup)) {
    const pgNodes = storageManager.getPostgresNodes(poolGroup);
    let targetTotal = 0;
    for (const node of pgNodes) {
      try {
        const res = await storageManager.executeOnNode(poolGroup, node.config.id, 'read', (client) =>
          queryRaw(client, `SELECT COUNT(*)::int AS c FROM ${safeIdent(tableName)}`)
        );
        targetTotal += Number(res[0]?.c ?? 0);
      } catch (err) {
        tableReport.targetErrors.push({
          id: `verify:${node.config.id}`,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    tableReport.verifiedTargetRows = targetTotal;
    tableReport.countMatched = targetTotal >= tableReport.sourceRows;
  }

  return tableReport;
}

export async function runMigration(opts, overrides = {}) {
  const report = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    mode: opts.execute ? 'execute' : 'dry_run',
    sourceEndpoint: opts.sourceUrl ? redactEndpoint(opts.sourceUrl) : 'غير محدد',
    sourceReadOnlyEnforced: true,
    storageConfigValid: false,
    inspection: null,
    tables: [],
    summaryAr: '',
    errors: [],
    exitCode: 0,
  };

  if (!opts.sourceUrl) {
    report.errors.push('لم يتم تمرير رابط قاعدة المصدر القديمة عبر --source-url أو LEGACY_SOURCE_DATABASE_URL.');
    report.exitCode = 1;
    report.finishedAt = new Date().toISOString();
    report.summaryAr = 'فشل التشغيل: رابط قاعدة البيانات المصدر مفقود (لم يتم إجراء أي تعديل).';
    return report;
  }

  if (detectBackendKind(opts.sourceUrl) !== 'postgres') {
    report.errors.push('رابط قاعدة المصدر يجب أن يكون PostgreSQL (postgres:// أو postgresql://).');
    report.exitCode = 1;
    report.finishedAt = new Date().toISOString();
    report.summaryAr = 'فشل التشغيل: صيغة رابط قاعدة المصدر غير صالحة.';
    return report;
  }

  const envObj = overrides.env ?? process.env;
  const storageManager = overrides.storageManager ?? new StorageManager(envObj);
  const overview = storageManager.getOverview();
  report.storageConfigValid = Boolean(overview.storageConfigStatus.present && overview.storageConfigStatus.valid);

  if (opts.execute) {
    if (!report.storageConfigValid) {
      report.errors.push('يرفض التنفيذ الفعلي (--execute) بدون STORAGE_CONFIG صالح يحتوي على قواعد الهدف.');
      report.exitCode = 1;
      report.finishedAt = new Date().toISOString();
      report.summaryAr = 'تم إيقاف الترحيل بأمان: STORAGE_CONFIG غير مُعد أو غير صالح.';
      return report;
    }
    if (!storageManager.isPoolConfigured('site_data')) {
      report.errors.push('مجموعة database في STORAGE_CONFIG غير مُعدة.');
      report.exitCode = 1;
      report.finishedAt = new Date().toISOString();
      report.summaryAr = 'تم إيقاف الترحيل بأمان: لا توجد قواعد في مجموعة database.';
      return report;
    }
  }

  const sourceSql = overrides.sourceSql ?? neon(opts.sourceUrl);
  const inspection = await inspectSourceDatabase(sourceSql);
  report.inspection = inspection;

  const mediaDedupCache = new Map();
  const groupByThreadId = new Map();

  const plan = [
    ...SITE_TABLES.map((def) => ({ def, poolGroup: 'site_data' })),
    ...PANEL_TABLES.map((def) => ({ def, poolGroup: 'panel_data' })),
  ];

  for (const item of plan) {
    if (!inspection.tableNames.includes(item.def.name)) continue;
    const cols = inspection.columnsByTable[item.def.name] ?? [];
    if (!cols.length) continue;

    if (opts.execute && !storageManager.isPoolConfigured(item.poolGroup)) {
      report.errors.push(`تخطي الجدول ${item.def.name}: مجموعة ${item.poolGroup} غير مُعدة في STORAGE_CONFIG.`);
      continue;
    }

    const tableReport = await migrateTableRows({
      sourceSql,
      storageManager,
      poolGroup: item.poolGroup,
      tableDef: item.def,
      columns: cols,
      opts,
      stats: report,
      mediaDedupCache,
      groupByThreadId,
    });
    report.tables.push(tableReport);
  }

  const totalSource = report.tables.reduce((s, t) => s + t.sourceRows, 0);
  const totalMigrated = report.tables.reduce((s, t) => s + t.migratedRows, 0);
  const totalDedup = report.tables.reduce((s, t) => s + t.mediaBlobsDeduplicated, 0);
  const totalMedia = report.tables.reduce((s, t) => s + t.mediaBlobsExtracted, 0);

  report.finishedAt = new Date().toISOString();
  if (report.errors.length > 0) {
    report.exitCode = 1;
    report.summaryAr = `انتهى الوضع (${opts.execute ? 'تنفيذ' : 'فحص تجريبي'}) مع ${report.errors.length} خطأ. المصدر لم يُعدَّل.`;
  } else if (opts.dryRun) {
    report.summaryAr = `نجح الفحص التجريبي (Dry-Run) على ${report.tables.length} جدول (${totalSource} سجل، ${totalMedia} ملف وسائط فريد، ${totalDedup} مكرر مُتخطى). لم يُعدَّل المصدر ولم تُكتب أي بيانات بعد.`;
  } else {
    report.summaryAr = `اكتمل الترحيل الآمن بنجاح: ${totalMigrated}/${totalSource} سجل موزّعة على STORAGE_CONFIG (${totalMedia} ملف وسائط مرفوع، ${totalDedup} مكرر مُتخطى). قاعدة المصدر لم تُعدَّل أو تُحذف.`;
  }

  return report;
}

function printHelp() {
  console.log(`
Usage:
  node scripts/migrate-legacy-to-storage-config.mjs [options]

Options:
  --source-url <url>   Legacy source PostgreSQL URL (or set LEGACY_SOURCE_DATABASE_URL)
  --dry-run            Inspect source and simulate migration without writing (DEFAULT)
  --execute            Execute idempotent migration into STORAGE_CONFIG targets
  --verify             Compare source and target row counts after --execute
  --batch-size <n>     Batch size per SELECT (default: 100, max: 1000)
  --report <path>      Save full JSON report to file path
  --help               Show this message
`);
}

const isCli =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  runMigration(opts)
    .then(async (report) => {
      if (opts.reportPath) {
        await fs.writeFile(opts.reportPath, JSON.stringify(report, null, 2), 'utf8');
      }
      console.log(report.summaryAr);
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.exitCode);
    })
    .catch((err) => {
      console.error('فشل غير متوقع في أداة الترحيل (المصدر لم يُعدَّل):', err?.message || err);
      process.exit(1);
    });
}
