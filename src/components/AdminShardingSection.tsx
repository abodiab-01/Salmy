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
      ? 'وضع التوزيع الأفقي نشط (STORAGE_CONFIG)'
      : overview?.architectureMode === 'invalid_config'
        ? 'خطأ في بنية STORAGE_CONFIG'
        : 'متغير STORAGE_CONFIG غير مضبوط';

  const sourceBadgeLabel = (src?: string) => {
    if (src === 'storage_config') return 'مصدر: STORAGE_CONFIG (JSON)';
    if (src === 'storage_config_database') return 'STORAGE_CONFIG.database';
    if (src === 'storage_config_object_storage') return 'STORAGE_CONFIG.object_storage';
    return 'غير مُعد';
  };

  const authTypeLabel = (authType?: string) => {
    if (authType === 's3_sigv4') return 'S3 SigV4';
    if (authType === 'bearer') return 'Bearer Token';
    if (authType === 'none') return 'بدون مصادقة';
    return null;
  };

  const pgNodes = overview?.postgresDatabases ?? [];
  const osNodes = overview?.objectStorages ?? [];
  const inactivePgSlots = (overview?.postgresEnvStatus ?? []).filter((s) => !s.valid);
  const inactiveOsSlots = (overview?.objectStorageEnvStatus ?? []).filter((s) => !s.valid || !s.enabled);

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
              يقرأ النظام جميع قواعد PostgreSQL ومستودعات Object Storage حصرياً من متغير بيئة واحد فقط هو{' '}
              <span className="font-mono font-semibold text-[#0D1117]">STORAGE_CONFIG</span>{' '}
              بصيغة JSON، دون قراءة أي متغير تخزين مستقل خارج JSON ودون إظهار كلمات المرور أو مفاتيح AWS.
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

        {/* Dynamic Environment Validation Diagnostics */}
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
                  ? 'حالة STORAGE_CONFIG: غير مضبوط بعد'
                  : `حالة التحقق من STORAGE_CONFIG: ${overview.storageConfigStatus.valid ? 'صالحة بالكامل' : 'توجد أخطاء أو إعدادات ناقصة'} (${overview.storageConfigStatus.totalEndpoints} مورد نشط)`}
              </span>
              <span className="font-mono text-[10.5px]">
                PostgreSQL:{overview.storageConfigStatus.counts.postgres} · ObjectStorage:{overview.storageConfigStatus.counts.objectStorage}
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

      {/* Unified PostgreSQL Databases Section */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
              <GitBranch className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[14px] font-bold text-[#0D1117]">
                  قواعد بيانات PostgreSQL المكتشفة تلقائياً
                </h3>
                <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                  STORAGE_CONFIG.database
                </span>
                <span className="text-[11px] text-[#687382] tabular-nums">
                  {pgNodes.filter((n) => n.status === 'healthy').length}/{pgNodes.length} صحية
                </span>
              </div>
              <p className="text-[11.5px] text-[#687382]">
                تشارك جميع القواعد المكتشفة أفقياً في حفظ بيانات الموقع ولوحة التحكم دون تخصيص قاعدة لنوع واحد أو تكرار السجلات.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11.5px]">
            <span className="rounded-md border border-[#E4E8EE] bg-[#F8FAFC] px-2 py-1 text-[#525D6A] tabular-nums">
              {formatBytes(pgNodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0))} ·{' '}
              {pgNodes.reduce((s, n) => s + n.metrics.recordCount, 0).toLocaleString('en-US')} سجل
            </span>
            <button
              type="button"
              onClick={() => void handlePlanRebalance('site_data')}
              disabled={planningPool === 'site_data'}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <Scale className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
              خطة توزيع تجريبية
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {pgNodes.map((node) => {
            const meta = STATUS_META[node.status];
            const StatusIcon = meta.icon;
            return (
              <div
                key={node.config.id}
                className="rounded-lg border border-[#E4E8EE] bg-[#FCFDFE] p-3.5 transition"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[#1D63ED]">
                        #{node.config.slotIndex}
                      </span>
                      <span className="font-mono text-[13px] font-bold text-[#0D1117]">
                        {node.config.envKey}
                      </span>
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

                <div className="mt-3">
                  <div className="flex items-center justify-between text-[11px] text-[#525D6A]">
                    <span>حالة Sharding / نسبة التوزيع</span>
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

                <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="block text-[#687382]">السجلات</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.recordCount.toLocaleString('en-US')}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">حجم البيانات</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">الاستجابة</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.avgLatencyMs > 0 ? `${node.metrics.avgLatencyMs}ms` : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">قراءة / كتابة</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.reads}/{node.metrics.writes}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">VNodes</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.config.virtualShardCount}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">المخطط</span>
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

                <div className="mt-3 flex items-center justify-between border-t border-[#EEF1F5] pt-2.5">
                  <span className="text-[10.5px] text-[#687382]">
                    القاطع: {node.circuitBreaker.state} · {node.draining ? 'تفريغ (Draining)' : 'نشط'}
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
              </div>
            );
          })}

          {pgNodes.length === 0 && (
            <div className="col-span-full rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
              لم يتم اكتشاف أي قاعدة PostgreSQL نشطة داخل <span className="font-mono font-semibold">STORAGE_CONFIG.database</span>. أضف <span className="font-mono font-semibold">DATABASE_URL1</span> و<span className="font-mono font-semibold">DATABASE_URL2</span> (أو أي رقم آخر) داخل JSON ثم أعد تشغيل التطبيق.
            </div>
          )}
        </div>

        {inactivePgSlots.length > 0 && (
          <div className="mt-3 space-y-1.5 rounded-lg border border-[#F5C7C2] bg-[#FFF8F7] p-3 text-[11px] text-[#B42318]">
            {inactivePgSlots.map((slot) => (
              <p key={slot.envKey}>
                • <strong>#{slot.slot} ({slot.envKey})</strong>: {slot.errorAr ?? 'غير صالح'}
              </p>
            ))}
          </div>
        )}
      </section>

      {/* Unified Object Storage Repositories Section */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
              <HardDrive className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-[14px] font-bold text-[#0D1117]">
                  مستودعات Object Storage المكتشفة تلقائياً
                </h3>
                <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                  STORAGE_CONFIG.object_storage
                </span>
                <span className="text-[11px] text-[#687382] tabular-nums">
                  {osNodes.filter((n) => n.status === 'healthy').length}/{osNodes.length} صحية
                </span>
              </div>
              <p className="text-[11.5px] text-[#687382]">
                كل مستودع مستقل ببياناته الخمسة ويتم تتبع موقع كل ملف في Shard Registry دون افتراض مشاركة الملفات بين المستودعات.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11.5px]">
            <span className="rounded-md border border-[#E4E8EE] bg-[#F8FAFC] px-2 py-1 text-[#525D6A] tabular-nums">
              {formatBytes(osNodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0))} ·{' '}
              {osNodes.reduce((s, n) => s + n.metrics.recordCount, 0).toLocaleString('en-US')} ملف
            </span>
            <button
              type="button"
              onClick={() => void handlePlanRebalance('site_media')}
              disabled={planningPool === 'site_media'}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <Scale className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
              خطة توزيع تجريبية
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {osNodes.map((node) => {
            const meta = STATUS_META[node.status];
            const StatusIcon = meta.icon;
            return (
              <div
                key={node.config.id}
                className="rounded-lg border border-[#E4E8EE] bg-[#FCFDFE] p-3.5 transition"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[#1D63ED]">
                        #{node.config.envSlot ?? node.config.slotIndex}
                      </span>
                      <span className="font-mono text-[13px] font-bold text-[#0D1117]">
                        {node.config.envKey}
                      </span>
                      {authTypeLabel(node.config.authType) && (
                        <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#1D63ED]">
                          {authTypeLabel(node.config.authType)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 truncate font-mono text-[10.5px] text-[#687382]" dir="ltr">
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

                <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="block text-[#687382]">Bucket</span>
                    <span className="font-mono font-semibold text-[#17693E]">
                      {node.config.bucket ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">Region</span>
                    <span className="font-mono font-semibold text-[#0D1117]">
                      {node.config.region ?? '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">عدد الملفات</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.recordCount.toLocaleString('en-US')}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">حجم الملفات</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">نسبة التوزيع</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.distributionPercent.toFixed(1)}%
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#687382]">إزالة التكرار</span>
                    <span className="font-semibold text-[#0D1117] tabular-nums">
                      {node.metrics.dedupHits}
                    </span>
                  </div>
                </div>

                {node.circuitBreaker.lastErrorMessage && (
                  <p className="mt-2.5 truncate rounded bg-[#FFF2F0] px-2 py-1 text-[10.5px] text-[#B42318]">
                    آخر خطأ: {node.circuitBreaker.lastErrorMessage}
                  </p>
                )}

                <div className="mt-3 flex items-center justify-between border-t border-[#EEF1F5] pt-2.5">
                  <span className="text-[10.5px] text-[#687382]">
                    القاطع: {node.circuitBreaker.state} · {node.draining ? 'تفريغ (Draining)' : 'نشط'}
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
                        تفعيل الرفع
                      </>
                    ) : (
                      <>
                        <PauseCircle className="h-3 w-3" aria-hidden="true" />
                        وضع التفريغ
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}

          {osNodes.length === 0 && (
            <div className="col-span-full rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
              لم يتم اكتشاف أي مستودع Object Storage نشط داخل <span className="font-mono font-semibold">STORAGE_CONFIG.object_storage</span>. أضف <span className="font-mono font-semibold">OBJECT_STORAGE1</span> بحقوله الخمسة داخل JSON ثم أعد تشغيل التطبيق.
            </div>
          )}
        </div>

        {inactiveOsSlots.length > 0 && (
          <div className="mt-3 space-y-1.5 rounded-lg border border-[#F4D9A6] bg-[#FFFDF7] p-3 text-[11px] text-[#7A4B00]">
            {inactiveOsSlots.map((slot) => (
              <p key={slot.envKey}>
                • <strong>#{slot.slot} ({slot.envKey})</strong>:{' '}
                {slot.errorAr ?? (slot.enabled ? 'غير مكتمل' : 'معطّل يدوياً (false)')}
              </p>
            ))}
          </div>
        )}
      </section>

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
              <option value="all">جميع النطاقات</option>
              <option value="site_data">بيانات الموقع (site_data)</option>
              <option value="site_media">وسائط الموقع (site_media)</option>
              <option value="panel_data">لوحة التحكم (panel_data)</option>
              <option value="panel_media">مرفقات اللوحة (panel_media)</option>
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
