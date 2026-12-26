import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { writeAdminAuditLog } from '../db.ts';
import { getDatabaseManager } from './databaseManager.ts';
import { getStorageManager } from './storageManager.ts';
import type { PoolGroup, RegistryRecordStatus } from './types.ts';

const poolGroupEnum = z.enum(['site_data', 'site_media', 'panel_data', 'panel_media']);
const registryStatusEnum = z.enum(['active', 'migrating', 'deleted', 'tombstoned']);

const inspectSchema = z.object({
  applyMissing: z.boolean().optional(),
});

const probeSchema = z.object({
  nodeId: z.string().trim().max(120).optional(),
});

const consistencySchema = z.object({
  poolGroups: z.array(poolGroupEnum).optional(),
});

const rebalancePlanSchema = z.object({
  poolGroup: poolGroupEnum,
  maxMoves: z.number().int().min(1).max(2000).optional(),
});

const drainSchema = z.object({
  draining: z.boolean(),
});

const rollbackSchema = z.object({
  jobId: z.string().trim().min(1).max(80),
});

export interface ShardingRouteDeps {
  requireAdmin: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  adminActorLabel: (req: Request) => string;
}

/**
 * Registers internal horizontal database sharding management & monitoring routes.
 * Every route is strictly gated behind `requireAdmin` and never exposes secrets or DSNs.
 */
export function registerShardingAdminRoutes(app: Express, deps: ShardingRouteDeps): void {
  const { requireAdmin, adminActorLabel } = deps;

  // Full monitoring snapshot for the Admin Dashboard
  app.get('/api/admin/sharding/overview', requireAdmin, (_req: Request, res: Response) => {
    const storage = getStorageManager();
    res.json(storage.getOverview());
  });

  // Safe non-persisting validator for admins testing a STORAGE_CONFIG JSON payload
  app.post('/api/admin/sharding/validate-config', requireAdmin, (req: Request, res: Response) => {
    const raw = typeof req.body?.rawJson === 'string' ? req.body.rawJson : '';
    const storage = getStorageManager();
    res.json(storage.validateRawConfig(raw));
  });

  // Safe non-destructive schema inspection (dry_run by default; apply_missing creates only missing metadata tables/indexes)
  app.post('/api/admin/sharding/inspect', requireAdmin, async (req: Request, res: Response) => {
    const parsed = inspectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات طلب الفحص غير صالحة.' });
      return;
    }

    const mode = parsed.data.applyMissing ? 'apply_missing' : 'dry_run';
    try {
      const manager = getDatabaseManager();
      manager.syncFromEnv(process.env);
      const report = await manager.inspectAllSchemas(mode);

      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: mode === 'apply_missing' ? 'فحص وتحديث بنية الشاردات (إضافي آمن)' : 'فحص بنية الشاردات (تجريبي)',
        target: `${report.nodes.length} عقدة`,
        details: `ناقص: ${report.totalMissing} | أُنشئ: ${report.totalCreated} | تحذيرات: ${report.totalWarnings}`,
      });

      res.json(report);
    } catch {
      res.status(500).json({ error: 'تعذر إتمام فحص بنية قواعد البيانات حالياً.' });
    }
  });

  // Live health probe (also recovers nodes after outages once verified healthy)
  app.post('/api/admin/sharding/probe', requireAdmin, async (req: Request, res: Response) => {
    const parsed = probeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'معرّف العقدة غير صالح.' });
      return;
    }
    try {
      const manager = getDatabaseManager();
      manager.syncFromEnv(process.env);
      const nodes = await manager.probeNodes(parsed.data.nodeId);
      res.json({ ok: true, nodes, snapshot: manager.getMonitoringSnapshot() });
    } catch {
      res.status(500).json({ error: 'تعذر فحص حالة الاتصال بقواعد البيانات.' });
    }
  });

  // Toggle draining mode on a specific shard node before maintenance
  app.post('/api/admin/sharding/nodes/:nodeId/drain', requireAdmin, async (req: Request, res: Response) => {
    const nodeId = decodeURIComponent(String(req.params.nodeId ?? '').trim());
    const parsed = drainSchema.safeParse(req.body ?? {});
    if (!nodeId || !parsed.success) {
      res.status(400).json({ error: 'بيانات تبديل وضع التفريغ غير صالحة.' });
      return;
    }

    const manager = getDatabaseManager();
    const updated = manager.setNodeDraining(nodeId, parsed.data.draining);
    if (!updated) {
      res.status(404).json({ error: 'العقدة المطلوبة غير موجودة.' });
      return;
    }

    await writeAdminAuditLog({
      actorLabel: adminActorLabel(req),
      action: parsed.data.draining ? 'تفعيل وضع التفريغ لعقدة' : 'إعادة تفعيل الكتابة لعقدة',
      target: nodeId,
      details: updated.config.envKey,
    });

    res.json({ ok: true, node: updated });
  });

  // Cross-replica consistency audit on the persistent Shard Registry
  app.post('/api/admin/sharding/consistency', requireAdmin, async (req: Request, res: Response) => {
    const parsed = consistencySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'مجموعة الفحص غير صالحة.' });
      return;
    }
    try {
      const manager = getDatabaseManager();
      const report = await manager.runConsistencyCheck(parsed.data.poolGroups as PoolGroup[] | undefined);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'فحص اتساق سجل المواقع',
        target: `${report.recordsScanned} سجل`,
        details: report.healthy ? 'متسق بالكامل' : `عدد الاختلافات: ${report.issueCount}`,
      });
      res.json(report);
    } catch {
      res.status(500).json({ error: 'تعذر فحص اتساق سجل المواقع.' });
    }
  });

  // Safe dry-run rebalance planner (never moves or deletes data)
  app.post('/api/admin/sharding/rebalance/plan', requireAdmin, (req: Request, res: Response) => {
    const parsed = rebalancePlanSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'بيانات تخطيط إعادة التوزيع غير صالحة.' });
      return;
    }
    const manager = getDatabaseManager();
    manager.syncFromEnv(process.env);
    const plan = manager.planRebalance(parsed.data.poolGroup as PoolGroup, parsed.data.maxMoves ?? 500);
    res.json(plan);
  });

  // Rollback pointer for a rebalance job
  app.post('/api/admin/sharding/rebalance/rollback', requireAdmin, async (req: Request, res: Response) => {
    const parsed = rollbackSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'معرّف المهمة غير صالح.' });
      return;
    }
    try {
      const manager = getDatabaseManager();
      const job = await manager.rollbackRebalanceJob(parsed.data.jobId);
      await writeAdminAuditLog({
        actorLabel: adminActorLabel(req),
        action: 'تراجع عن مهمة إعادة توزيع',
        target: job.jobId,
        details: job.poolGroup,
      });
      res.json({ ok: true, job });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'المهمة غير موجودة.' });
    }
  });

  // Paginated Shard Registry explorer
  app.get('/api/admin/sharding/registry', requireAdmin, (req: Request, res: Response) => {
    const manager = getDatabaseManager();
    const rawPool = String(req.query.poolGroup ?? '').trim();
    const rawStatus = String(req.query.status ?? '').trim();
    const shardId = String(req.query.shardId ?? '').trim() || undefined;
    const entityType = String(req.query.entityType ?? '').trim() || undefined;
    const search = String(req.query.search ?? '').trim() || undefined;
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);

    const poolParsed = rawPool ? poolGroupEnum.safeParse(rawPool) : null;
    const statusParsed = rawStatus ? registryStatusEnum.safeParse(rawStatus) : null;

    const result = manager.getRegistry().listEntries({
      poolGroup: poolParsed?.success ? (poolParsed.data as PoolGroup) : undefined,
      status: statusParsed?.success ? (statusParsed.data as RegistryRecordStatus) : undefined,
      shardId,
      entityType,
      search,
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });

    res.json({
      ...result,
      stats: manager.getRegistry().getStats(),
    });
  });

  // Migration history across all configured Postgres nodes
  app.get('/api/admin/sharding/migrations', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const manager = getDatabaseManager();
      const history = await manager.getMigrationHistory();
      res.json({ nodes: history });
    } catch {
      res.status(500).json({ error: 'تعذر جلب سجل الترحيلات البنيوية.' });
    }
  });
}
