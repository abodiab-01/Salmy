import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  GitBranch,
  HardDrive,
  Info,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import {
  ApiError,
  ShardNodeStatus,
  ShardPoolGroup,
  ShardingConsistencyReport,
  ShardingOverviewResponse,
  ShardingRebalancePlan,
  ShardingRegistryEntry,
  ShardingSchemaReport,
  checkAdminShardingConsistency,
  fetchAdminShardRegistry,
  fetchAdminShardingOverview,
  inspectAdminShardingSchemas,
  planAdminShardingRebalance,
  probeAdminShardingNodes,
  toggleAdminShardDrain,
} from '../lib/api';

interface AdminShardingSectionProps {
  authToken: string;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const STATUS_META: Record<
  ShardNodeStatus,
  { label: string; badgeClass: string; icon: typeof CheckCircle2 }
> = {
  healthy: {
    label: 'صحية ومتاحة',
    badgeClass: 'bg-[#EEF6F0] text-[#17693E] border-[#C6E3D0]',
    icon: CheckCircle2,
  },
  degraded: {
    label: 'أداء متراجع',
    badgeClass: 'bg-[#FFF5E8] text-[#9A5800] border-[#F4D9A6]',
    icon: AlertTriangle,
  },
  offline: {
    label: 'متوقفة / قاطع مفتوح',
    badgeClass: 'bg-[#FFF2F0] text-[#B42318] border-[#F5C7C2]',
    icon: WifiOff,
  },
  draining: {
    label: 'وضع التفريغ (للقراءة فقط)',
    badgeClass: 'bg-[#EEF4FF] text-[#1D63ED] border-[#C8DAFC]',
    icon: PauseCircle,
  },
  unconfigured: {
    label: 'غير مُعدة بعد',
    badgeClass: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
    icon: Info,
  },
};

export function AdminShardingSection({ authToken, onToast }: AdminShardingSectionProps) {
  const [overview, setOverview] = useState<ShardingOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [checkingConsistency, setCheckingConsistency] = useState(false);
  const [planningPool, setPlanningPool] = useState<ShardPoolGroup | null>(null);
  const [drainingNodeId, setDrainingNodeId] = useState<string | null>(null);

  const [schemaReport, setSchemaReport] = useState<ShardingSchemaReport | null>(null);
  const [consistencyReport, setConsistencyReport] = useState<ShardingConsistencyReport | null>(null);
  const [rebalancePlan, setRebalancePlan] = useState<ShardingRebalancePlan | null>(null);

  const [registryPool, setRegistryPool] = useState<string>('all');
  const [registrySearch, setRegistrySearch] = useState('');
  const [registryItems, setRegistryItems] = useState<ShardingRegistryEntry[]>([]);
  const [registryTotal, setRegistryTotal] = useState(0);
  const [registryLoading, setRegistryLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminShardingOverview(authToken);
      setOverview(data);
      if (data.recentSchemaReport) setSchemaReport(data.recentSchemaReport);
      if (data.recentConsistencyReport) setConsistencyReport(data.recentConsistencyReport);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر جلب بيانات التوزيع الأفقي.', 'err');
    } finally {
      setLoading(false);
    }
  }, [authToken, onToast]);

  const loadRegistry = useCallback(async () => {
    setRegistryLoading(true);
    try {
      const data = await fetchAdminShardRegistry(authToken, {
        poolGroup: registryPool,
        search: registrySearch.trim() || undefined,
        limit: 25,
      });
      setRegistryItems(data.items);
      setRegistryTotal(data.total);
    } catch {
      // Non-fatal preview error
    } finally {
      setRegistryLoading(false);
    }
  }, [authToken, registryPool, registrySearch]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  const handleProbeAll = async () => {
    setProbing(true);
    try {
      const res = await probeAdminShardingNodes(authToken);
      setOverview(res.snapshot);
      onToast(`تم فحص اتصال ${res.nodes.length} عقدة بنجاح.`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'فشل فحص الاتصال بالعقد.', 'err');
    } finally {
      setProbing(false);
    }
  };

  const handleInspect = async (applyMissing: boolean) => {
    setInspecting(true);
    try {
      const report = await inspectAdminShardingSchemas(authToken, applyMissing);
      setSchemaReport(report);
      await loadOverview();
      onToast(
        applyMissing
          ? `اكتمل الفحص الإضافي الآمن: أُنشئ ${report.totalCreated} عنصر مفقود.`
          : `اكتمل الفحص التجريبي: ${report.totalMissing} عنصر ناقص، ${report.totalWarnings} تحذير.`
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر فحص بنية قواعد البيانات.', 'err');
    } finally {
      setInspecting(false);
    }
  };

  const handleConsistencyCheck = async () => {
    setCheckingConsistency(true);
    try {
      const report = await checkAdminShardingConsistency(authToken);
      setConsistencyReport(report);
      await loadOverview();
      onToast(
        report.healthy
          ? `سجل المواقع متسق بالكامل (${report.recordsScanned} سجل).`
          : `تم رصد ${report.issueCount} اختلاف اتساق يحتاج مراجعة.`,
        report.healthy ? 'ok' : 'err'
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر فحص اتساق سجل المواقع.', 'err');
    } finally {
      setCheckingConsistency(false);
    }
  };

  const handlePlanRebalance = async (poolGroup: ShardPoolGroup) => {
    setPlanningPool(poolGroup);
    try {
      const plan = await planAdminShardingRebalance(authToken, poolGroup);
      setRebalancePlan(plan);
      onToast(`تم إنشاء خطة توزيع تجريبية آمنة (${plan.proposedMoves.length} سجل مقترح).`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر إنشاء خطة إعادة التوزيع.', 'err');
    } finally {
      setPlanningPool(null);
    }
  };

  const handleToggleDrain = async (nodeId: string, nextDraining: boolean) => {
    setDrainingNodeId(nodeId);
    try {
      await toggleAdminShardDrain(authToken, nodeId, nextDraining);
      await loadOverview();
      onToast(nextDraining ? 'تم تفعيل وضع التفريغ (تم إيقاف الكتابة الجديدة للعقدة).' : 'تمت إعادة تفعيل الكتابة للعقدة.');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر تحديث حالة العقدة.', 'err');
    } finally {
      setDrainingNodeId(null);
    }
  };

  const modeLabel =
    overview?.architectureMode === 'sharded'
      ? 'وضع التوزيع الأفقي نشط (حصري)'
      : overview?.architectureMode === 'invalid_config'
        ? 'إعداد STORAGE_CONFIG غير صالح'
        : 'STORAGE_CONFIG غير مُعد';

  const sourceBadgeLabel = (src?: string) => {
    if (src === 'hybrid') return 'مصدر: STORAGE_CONFIG + متغيرات S3';
    if (src === 'storage_config') return 'مصدر: STORAGE_CONFIG (PostgreSQL)';
    if (src === 's3_env') return 'مصدر: متغيرات بيئة S3 (1..5)';
    return 'غير مُعد';
  };

  const authTypeLabel = (authType?: string) => {
    if (authType === 's3_sigv4') return 'S3 SigV4';
    if (authType === 'bearer') return 'Bearer Token';
    if (authType === 'none') return 'بدون مصادقة';
    return null;
  };

  return (
    <div className="space-y-5">
      {/* Top Status Banner & Quick Controls */}
      <div className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF4FF] text-[#1D63ED]">
                <Database className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 className="text-[15px] font-bold text-[#0D1117]">
                منظومة التخزين والتوزيع الأفقي (Storage Manager)
              </h2>
              <span
                className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                  overview?.architectureMode === 'sharded'
                    ? 'border-[#C6E3D0] bg-[#EEF6F0] text-[#17693E]'
                    : overview?.architectureMode === 'invalid_config'
                      ? 'border-[#F5C7C2] bg-[#FFF2F0] text-[#B42318]'
                      : 'border-[#E4E8EE] bg-[#F5F7FA] text-[#525D6A]'
                }`}
              >
                {loading && !overview ? 'جاري الفحص...' : modeLabel}
              </span>
              {overview && (
                <span className="rounded-md border border-[#C8DAFC] bg-[#EEF4FF] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#1D63ED]">
                  {sourceBadgeLabel(overview.configSource)}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[12px] text-[#525D6A]">
              قواعد PostgreSQL (<span className="font-mono">database · panel</span>) تُقرأ حصرياً من <span className="font-mono font-semibold text-[#0D1117]">STORAGE_CONFIG</span>، ومستودعات Object Storage (<span className="font-mono">images: 1..3 · panel_images: 4..5</span>) تُقرأ من متغيرات البيئة المستقلة دون أي أسرار داخل JSON.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleProbeAll()}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} aria-hidden="true" />
              فحص الاتصال
            </button>
            <button
              type="button"
              onClick={() => void handleInspect(false)}
              disabled={inspecting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
              فحص البنية (تجريبي)
            </button>
            <button
              type="button"
              onClick={() => void handleInspect(true)}
              disabled={inspecting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1652C9] disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" aria-hidden="true" />
              إنشاء العناصر المفقودة فقط
            </button>
            <button
              type="button"
              onClick={() => void handleConsistencyCheck()}
              disabled={checkingConsistency}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <Scale className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              فحص الاتساق
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <span className="text-[11px] font-medium text-[#525D6A]">السجلات في Shard Registry</span>
            <p className="mt-1 text-[18px] font-bold text-[#0D1117] tabular-nums">
              {(overview?.registryStats.cachedEntries ?? 0).toLocaleString('en-US')}
            </p>
            <p className="text-[10.5px] text-[#687382]">
              معامل النسخ: {overview?.registryStats.replicationFactor ?? 0} عقدة
            </p>
          </div>
          <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <span className="text-[11px] font-medium text-[#525D6A]">العقد المتاحة لـ Registry</span>
            <p className="mt-1 text-[18px] font-bold text-[#0D1117] tabular-nums">
              {overview?.registryStats.persistentBackendNodes ?? 0}
            </p>
            <p className="text-[10.5px] text-[#687382]">
              آخر استعادة: {formatTime(overview?.registryStats.rebuiltFromDiskAt)}
            </p>
          </div>
          <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <span className="text-[11px] font-medium text-[#525D6A]">عمليات معلقة في Journal</span>
            <p className="mt-1 text-[18px] font-bold text-[#0D1117] tabular-nums">
              {overview?.pendingJournalOps ?? 0}
            </p>
            <p className="text-[10.5px] text-[#687382]">تتطلب مراجعة أو إعادة محاولة آمنة</p>
          </div>
          <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <span className="text-[11px] font-medium text-[#525D6A]">مهام إعادة التوزيع</span>
            <p className="mt-1 text-[18px] font-bold text-[#0D1117] tabular-nums">
              {overview?.rebalanceJobs.length ?? 0}
            </p>
            <p className="text-[10.5px] text-[#687382]">نقل تدريجي مع تحقق وتراجع</p>
          </div>
        </div>

        {/* Honest Architectural Safeguard Notices */}
        {overview && (
          <div className="mt-3 grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            <div className="flex items-start gap-2 rounded-lg border border-[#E4E8EE] bg-[#F8FAFC] px-3 py-2 text-[11.5px] text-[#525D6A]">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
              <span>{overview.consistencyDisclaimerAr}</span>
            </div>
            <div className="flex items-start gap-2 rounded-lg border border-[#F4D9A6] bg-[#FFFDF7] px-3 py-2 text-[11.5px] text-[#7A4B00]">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9A5800]" aria-hidden="true" />
              <span>{overview.availabilityDisclaimerAr}</span>
            </div>
          </div>
        )}

        {/* STORAGE_CONFIG Validation Diagnostics */}
        {overview?.storageConfigStatus && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2.5 text-[11.5px] ${
              !overview.storageConfigStatus.present
                ? 'border-[#E4E8EE] bg-[#F8FAFC] text-[#525D6A]'
                : overview.storageConfigStatus.valid
                  ? 'border-[#C6E3D0] bg-[#F4FBF6] text-[#17693E]'
                  : 'border-[#F5C7C2] bg-[#FFF2F0] text-[#B42318]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
              <span>
                {!overview.storageConfigStatus.present
                  ? 'حالة STORAGE_CONFIG: غير مضبوط في متغيرات البيئة'
                  : `حالة STORAGE_CONFIG: ${overview.storageConfigStatus.valid ? 'صالح بالكامل' : 'فشل التحقق'} (${overview.storageConfigStatus.totalEndpoints} عقدة)`}
              </span>
              <span className="font-mono text-[10.5px]">
                database:{overview.storageConfigStatus.counts.database} · images:{overview.storageConfigStatus.counts.images} · panel:{overview.storageConfigStatus.counts.panel} · panel_images:{overview.storageConfigStatus.counts.panel_images}
              </span>
            </div>
            {overview.storageConfigStatus.diagnostics.map((d, idx) => (
              <p key={idx} className="mt-1 text-[11px]">
                • [{d.group}] {d.messageAr}
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Pool Groups Grid */}
      <div className="space-y-4">
        {(overview?.pools ?? []).map((pool) => {
          const isMedia = pool.spec.supportsObjectStorage;
          return (
            <section
              key={pool.spec.id}
              className="rounded-xl border border-[#E4E8EE] bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
                    {isMedia ? (
                      <HardDrive className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <GitBranch className="h-4 w-4" aria-hidden="true" />
                    )}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[14px] font-bold text-[#0D1117]">{pool.spec.labelAr}</h3>
                      <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                        {pool.spec.id === 'site_data'
                          ? 'database'
                          : pool.spec.id === 'site_media'
                            ? 'images'
                            : pool.spec.id === 'panel_data'
                              ? 'panel'
                              : 'panel_images'}
                      </span>
                      <span className="rounded border border-[#E4E8EE] bg-[#FCFDFE] px-1.5 py-0.5 text-[10px] font-medium text-[#525D6A]">
                        {sourceBadgeLabel(pool.configSource)}
                      </span>
                      <span className="text-[11px] text-[#687382] tabular-nums">
                        {pool.healthyNodes}/{pool.totalConfiguredNodes} صحية · {pool.virtualShardsTotal} Virtual Shard
                      </span>
                    </div>
                    <p className="text-[11.5px] text-[#687382]">{pool.spec.descriptionAr}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-[11.5px]">
                  <span className="rounded-md border border-[#E4E8EE] bg-[#F8FAFC] px-2 py-1 text-[#525D6A] tabular-nums">
                    {formatBytes(pool.totalBytes)} · {pool.totalRecords.toLocaleString('en-US')} سجل
                  </span>
                  <button
                    type="button"
                    onClick={() => void handlePlanRebalance(pool.spec.id)}
                    disabled={planningPool === pool.spec.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
                  >
                    <Scale className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                    خطة توزيع تجريبية
                  </button>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {pool.nodes.map((node) => {
                  const meta = STATUS_META[node.status];
                  const StatusIcon = meta.icon;
                  return (
                    <div
                      key={node.config.id}
                      className={`rounded-lg border p-3.5 transition ${
                        node.config.configured
                          ? 'border-[#E4E8EE] bg-[#FCFDFE]'
                          : 'border-dashed border-[#D7DEE8] bg-[#F8FAFC]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[13px] font-bold text-[#0D1117]">
                              {node.config.envKey}
                            </span>
                            {node.config.region && (
                              <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#525D6A]">
                                {node.config.region}
                              </span>
                            )}
                            {node.config.bucket && (
                              <span className="rounded bg-[#EEF6F0] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#17693E]">
                                {node.config.bucket}
                              </span>
                            )}
                            {node.config.envSlot && (
                              <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#525D6A]">
                                slot #{node.config.envSlot}
                              </span>
                            )}
                            {authTypeLabel(node.config.authType) && (
                              <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#1D63ED]">
                                {authTypeLabel(node.config.authType)}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[10.5px] text-[#687382]" dir="ltr">
                            {node.config.redactedEndpoint}
                          </p>
                        </div>
                        <span
                          className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${meta.badgeClass}`}
                        >
                          <StatusIcon className="h-3 w-3" aria-hidden="true" />
                          {meta.label}
                        </span>
                      </div>

                      {/* Distribution Bar */}
                      <div className="mt-3">
                        <div className="flex items-center justify-between text-[11px] text-[#525D6A]">
                          <span>نسبة التوزيع</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.metrics.distributionPercent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF1F5]">
                          <div
                            className={`h-full rounded-full transition-all ${
                              node.status === 'offline'
                                ? 'bg-[#B42318]'
                                : node.status === 'degraded'
                                  ? 'bg-[#D97706]'
                                  : 'bg-[#1D63ED]'
                            }`}
                            style={{ width: `${Math.min(100, Math.max(0, node.metrics.distributionPercent))}%` }}
                          />
                        </div>
                      </div>

                      {/* Metrics Grid */}
                      <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                        <div>
                          <span className="block text-[#687382]">السجلات / الحجم</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.metrics.recordCount.toLocaleString('en-US')} / {formatBytes(node.metrics.storageSizeBytes)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[#687382]">قراءة / كتابة</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.metrics.reads}/{node.metrics.writes}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[#687382]">الاستجابة</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.metrics.avgLatencyMs > 0 ? `${node.metrics.avgLatencyMs}ms` : '—'}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[#687382]">الوزن / VNodes</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.config.weight} / {node.config.virtualShardCount}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[#687382]">أخطاء / إزالة تكرار</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.metrics.errors}/{node.metrics.dedupHits}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[#687382]">إصدار المخطط</span>
                          <span className="font-semibold text-[#0D1117] tabular-nums">
                            {node.schemaVersion > 0 ? `v${node.schemaVersion}` : '—'}
                          </span>
                        </div>
                      </div>

                      {node.circuitBreaker.lastErrorMessage && (
                        <p className="mt-2.5 truncate rounded bg-[#FFF2F0] px-2 py-1 text-[10.5px] text-[#B42318]">
                          آخر خطأ: {node.circuitBreaker.lastErrorMessage}
                        </p>
                      )}

                      {node.config.configured && (
                        <div className="mt-3 flex items-center justify-between border-t border-[#EEF1F5] pt-2.5">
                          <span className="text-[10.5px] text-[#687382]">
                            القاطع: {node.circuitBreaker.state} · {node.draining ? 'مُعطّلة للكتابة (Draining)' : 'مفعّلة'}
                          </span>
                          <button
                            type="button"
                            disabled={drainingNodeId === node.config.id}
                            onClick={() => void handleToggleDrain(node.config.id, !node.draining)}
                            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-semibold text-[#1D63ED] transition hover:bg-[#EEF4FF] disabled:opacity-50"
                          >
                            {node.draining ? (
                              <>
                                <PlayCircle className="h-3 w-3" aria-hidden="true" />
                                تفعيل الكتابة
                              </>
                            ) : (
                              <>
                                <PauseCircle className="h-3 w-3" aria-hidden="true" />
                                وضع التفريغ
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {/* Reports Row: Schema Inspection & Consistency & Rebalance Plan */}
      {(schemaReport || consistencyReport || rebalancePlan) && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {schemaReport && (
            <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
              <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-2.5">
                <h3 className="text-[13.5px] font-bold text-[#0D1117]">
                  تقرير فحص بنية قواعد البيانات ({schemaReport.mode === 'apply_missing' ? 'تحديث إضافي آمن' : 'فحص تجريبي'})
                </h3>
                <span className="text-[11px] text-[#687382]">{formatTime(schemaReport.finishedAt)}</span>
              </div>
              <div className="mt-3 space-y-2 text-[12px]">
                <p className="text-[#525D6A]">
                  العناصر المفقودة: <strong className="text-[#0D1117]">{schemaReport.totalMissing}</strong> ·
                  المُنشأة: <strong className="text-[#17693E]">{schemaReport.totalCreated}</strong> ·
                  التحذيرات: <strong className="text-[#9A5800]">{schemaReport.totalWarnings}</strong>
                </p>
                {schemaReport.nodes.map((n) => (
                  <div key={n.nodeId} className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[12px] font-semibold text-[#0D1117]">{n.envKey}</span>
                      <span className={n.reachable ? 'text-[#17693E]' : 'text-[#B42318]'}>
                        {n.reachable ? `متصل (${n.latencyMs}ms)` : 'غير قابل للوصول'}
                      </span>
                    </div>
                    {n.error && <p className="mt-1 text-[11px] text-[#B42318]">{n.error}</p>}
                    {n.warnings.map((w, idx) => (
                      <p key={idx} className="mt-1 text-[11px] text-[#9A5800]">• {w}</p>
                    ))}
                  </div>
                ))}
              </div>
            </section>
          )}

          {consistencyReport && (
            <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
              <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-2.5">
                <h3 className="text-[13.5px] font-bold text-[#0D1117]">تقرير اتساق سجل المواقع</h3>
                <span className="text-[11px] text-[#687382]">{formatTime(consistencyReport.checkedAt)}</span>
              </div>
              <p className="mt-3 text-[12px] text-[#525D6A]">
                السجلات المفحوصة: <strong className="text-[#0D1117]">{consistencyReport.recordsScanned}</strong> ·
                الاختلافات: <strong className={consistencyReport.healthy ? 'text-[#17693E]' : 'text-[#B42318]'}>{consistencyReport.issueCount}</strong>
              </p>
              {consistencyReport.issues.length > 0 && (
                <div className="mt-2.5 max-h-48 space-y-1.5 overflow-y-auto">
                  {consistencyReport.issues.map((issue, idx) => (
                    <div key={`${issue.recordId}-${idx}`} className="rounded border border-[#F5C7C2] bg-[#FFF2F0] px-2.5 py-1.5 text-[11px] text-[#B42318]">
                      <span className="font-mono font-semibold">{issue.recordId.slice(0, 12)}</span>: {issue.detail}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {rebalancePlan && (
            <section className="rounded-xl border border-[#E4E8EE] bg-white p-4 xl:col-span-2">
              <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-2.5">
                <h3 className="text-[13.5px] font-bold text-[#0D1117]">
                  خطة إعادة التوزيع التجريبية (Dry-Run) — {rebalancePlan.poolGroup}
                </h3>
                <span className="rounded bg-[#EEF4FF] px-2 py-0.5 text-[10.5px] font-semibold text-[#1D63ED]">
                  بدون أي تعديل فعلي
                </span>
              </div>
              <p className="mt-2.5 text-[12px] text-[#525D6A]">
                تحليل <strong>{rebalancePlan.totalRecordsAnalyzed}</strong> سجل · المقترح نقلها:{' '}
                <strong>{rebalancePlan.proposedMoves.length}</strong> ({formatBytes(rebalancePlan.totalBytesToMove)})
              </p>
              {rebalancePlan.warnings.map((w, i) => (
                <p key={i} className="mt-1 text-[11.5px] text-[#9A5800]">• {w}</p>
              ))}
            </section>
          )}
        </div>
      )}

      {/* Rebalance Jobs Table */}
      {(overview?.rebalanceJobs?.length ?? 0) > 0 && (
        <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
          <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-2.5">
            <h3 className="text-[13.5px] font-bold text-[#0D1117]">
              سجل مهام إعادة التوزيع (Rebalance Jobs)
            </h3>
            <span className="text-[11px] text-[#687382] tabular-nums">
              {overview?.rebalanceJobs.length ?? 0} مهمة
            </span>
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] text-right text-[12px]">
              <thead>
                <tr className="border-b border-[#EEF1F5] text-[#687382]">
                  <th className="py-2 pr-2 font-medium">المهمة</th>
                  <th className="py-2 font-medium">المجموعة</th>
                  <th className="py-2 font-medium">الحالة</th>
                  <th className="py-2 font-medium">منقول / متحقق / مُحوَّل</th>
                  <th className="py-2 font-medium">تاريخ البدء</th>
                </tr>
              </thead>
              <tbody>
                {(overview?.rebalanceJobs ?? []).map((job) => (
                  <tr key={job.jobId} className="border-b border-[#F5F7FA]">
                    <td className="py-2 pr-2 font-mono text-[11px] text-[#0D1117]">{job.jobId.slice(0, 12)}…</td>
                    <td className="py-2 font-mono text-[11px] text-[#525D6A]">{job.poolGroup}</td>
                    <td className="py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                          job.status === 'completed'
                            ? 'bg-[#EEF6F0] text-[#17693E]'
                            : job.status === 'rolled_back'
                              ? 'bg-[#FFF5E8] text-[#9A5800]'
                              : job.status === 'failed'
                                ? 'bg-[#FFF2F0] text-[#B42318]'
                                : 'bg-[#EEF4FF] text-[#1D63ED]'
                        }`}
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="py-2 tabular-nums text-[#525D6A]">
                      {job.copiedItems}/{job.verifiedItems}/{job.switchedItems} من {job.totalItems}
                    </td>
                    <td className="py-2 text-[#687382]">{formatTime(job.startedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Shard Registry Explorer */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF1F5] pb-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
            <h3 className="text-[14px] font-bold text-[#0D1117]">
              مستكشف سجل مواقع البيانات (Shard Registry)
            </h3>
            <span className="text-[11.5px] text-[#687382] tabular-nums">({registryTotal})</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={registryPool}
              onChange={(e) => setRegistryPool(e.target.value)}
              className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
            >
              <option value="all">جميع المجموعات</option>
              <option value="site_data">بيانات الموقع (database)</option>
              <option value="site_media">الوسائط (images)</option>
              <option value="panel_data">لوحة التحكم (panel)</option>
              <option value="panel_media">مرفقات اللوحة (panel_images)</option>
            </select>
            <div className="relative">
              <Search className="pointer-events-none absolute right-2.5 top-2 h-3.5 w-3.5 text-[#687382]" aria-hidden="true" />
              <input
                type="text"
                value={registrySearch}
                onChange={(e) => setRegistrySearch(e.target.value)}
                placeholder="بحث بالـ UUID أو العقدة..."
                className="w-48 rounded-lg border border-[#E4E8EE] bg-white py-1.5 pr-8 pl-2.5 text-[12px] text-[#0D1117]"
              />
            </div>
          </div>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[680px] text-right text-[12px]">
            <thead>
              <tr className="border-b border-[#EEF1F5] text-[#687382]">
                <th className="py-2 pr-2 font-medium">المعرف (UUID)</th>
                <th className="py-2 font-medium">النوع</th>
                <th className="py-2 font-medium">المجموعة</th>
                <th className="py-2 font-medium">القاعدة المالكة</th>
                <th className="py-2 font-medium">الحجم</th>
                <th className="py-2 font-medium">الإصدار</th>
                <th className="py-2 font-medium">الحالة</th>
              </tr>
            </thead>
            <tbody>
              {registryItems.map((entry) => (
                <tr key={`${entry.poolGroup}-${entry.entityType}-${entry.recordId}`} className="border-b border-[#F5F7FA]">
                  <td className="py-2 pr-2 font-mono text-[11px] text-[#0D1117]">{entry.recordId.slice(0, 18)}…</td>
                  <td className="py-2 text-[#525D6A]">{entry.entityType}</td>
                  <td className="py-2 font-mono text-[11px] text-[#525D6A]">{entry.poolGroup}</td>
                  <td className="py-2 font-mono text-[11px] font-semibold text-[#1D63ED]">{entry.shardId}</td>
                  <td className="py-2 tabular-nums text-[#525D6A]">{formatBytes(entry.sizeBytes)}</td>
                  <td className="py-2 tabular-nums text-[#525D6A]">v{entry.version}</td>
                  <td className="py-2">
                    <span className="rounded bg-[#EEF6F0] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#17693E]">
                      {entry.status}
                    </span>
                  </td>
                </tr>
              ))}
              {!registryLoading && registryItems.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#687382]">
                    لا توجد سجلات موزعة مسجلة بعد — عند تفعيل روابط Shards ستظهر مواقع جميع السجلات هنا لحظياً.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
