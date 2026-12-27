import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Database,
  Eye,
  GitBranch,
  HardDrive,
  Info,
  LayoutGrid,
  List,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Scale,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  ApiError,
  ShardNodeSnapshot,
  ShardPoolGroup,
  ShardingConfigValidationResponse,
  ShardingConsistencyReport,
  ShardingOverviewResponse,
  ShardingRebalancePlan,
  ShardingSchemaReport,
  checkAdminShardingConsistency,
  fetchAdminShardingOverview,
  inspectAdminShardingSchemas,
  planAdminShardingRebalance,
  probeAdminShardingNodes,
  rollbackAdminRebalanceJob,
  toggleAdminShardDrain,
  validateAdminShardingConfig,
} from '../lib/api';
import { ConsistencyRebalanceTab } from './sharding/ConsistencyRebalanceTab';
import { NodeDetailModal } from './sharding/NodeDetailModal';
import { RegistryExplorerTab } from './sharding/RegistryExplorerTab';
import { SchemaMigrationsTab } from './sharding/SchemaMigrationsTab';
import {
  CIRCUIT_STATE_META,
  POOL_GROUP_META,
  STATUS_META,
  authTypeLabel,
  formatBytes,
  formatTime,
} from './sharding/shardingHelpers';

interface AdminShardingSectionProps {
  authToken: string;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

type ShardingSubTab = 'nodes' | 'schema' | 'consistency' | 'registry';
type NodeViewMode = 'cards' | 'table';

const SUB_TABS: Array<{ id: ShardingSubTab; label: string; icon: typeof Server }> = [
  { id: 'nodes', label: 'العقد والمجموعات', icon: Server },
  { id: 'schema', label: 'البنية والترحيلات', icon: ShieldCheck },
  { id: 'consistency', label: 'الاتساق وإعادة التوزيع', icon: Scale },
  { id: 'registry', label: 'مستكشف السجل', icon: Activity },
];

export function AdminShardingSection({ authToken, onToast }: AdminShardingSectionProps) {
  const [activeSubTab, setActiveSubTab] = useState<ShardingSubTab>('nodes');
  const [viewMode, setViewMode] = useState<NodeViewMode>('cards');
  const [nodeSearch, setNodeSearch] = useState('');
  const [nodeStatusFilter, setNodeStatusFilter] = useState<'all' | ShardNodeSnapshot['status']>('all');

  const [overview, setOverview] = useState<ShardingOverviewResponse | null>(null);
  const [validationOverride, setValidationOverride] = useState<ShardingConfigValidationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState<boolean | null>(null);

  const [probingAll, setProbingAll] = useState(false);
  const [probingNodeId, setProbingNodeId] = useState<string | null>(null);
  const [validatingConfig, setValidatingConfig] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [checkingConsistency, setCheckingConsistency] = useState(false);
  const [planningPool, setPlanningPool] = useState<ShardPoolGroup | null>(null);
  const [rollingBackJobId, setRollingBackJobId] = useState<string | null>(null);
  const [drainingNodeId, setDrainingNodeId] = useState<string | null>(null);

  const [schemaReport, setSchemaReport] = useState<ShardingSchemaReport | null>(null);
  const [consistencyReport, setConsistencyReport] = useState<ShardingConsistencyReport | null>(null);
  const [rebalancePlan, setRebalancePlan] = useState<ShardingRebalancePlan | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [pendingDrainNode, setPendingDrainNode] = useState<ShardNodeSnapshot | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await fetchAdminShardingOverview(authToken);
      setOverview(data);
      setValidationOverride(null);
      if (data.recentSchemaReport) setSchemaReport(data.recentSchemaReport);
      if (data.recentConsistencyReport) setConsistencyReport(data.recentConsistencyReport);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'تعذر جلب بيانات منظومة قواعد البيانات والتخزين.';
      setLoadError(msg);
      onToast(msg, 'err');
    } finally {
      setLoading(false);
    }
  }, [authToken, onToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const activeConfigStatus = validationOverride ?? overview?.storageConfigStatus ?? null;
  const pgNodes = overview?.postgresDatabases ?? [];
  const osNodes = overview?.objectStorages ?? [];
  const allNodes = useMemo(() => [...pgNodes, ...osNodes], [pgNodes, osNodes]);
  const selectedNode = useMemo(
    () => (selectedNodeId ? allNodes.find((n) => n.config.id === selectedNodeId) ?? null : null),
    [allNodes, selectedNodeId]
  );

  const hasConfigIssues = Boolean(
    activeConfigStatus &&
      (!activeConfigStatus.present ||
        !activeConfigStatus.valid ||
        activeConfigStatus.diagnostics.length > 0)
  );
  const showDiagnostics = diagnosticsExpanded ?? hasConfigIssues;

  const pgWritableCount = pgNodes.filter((n) => n.availableForWrite).length;
  const osWritableCount = osNodes.filter((n) => n.availableForWrite).length;
  const openCircuitCount = allNodes.filter((n) => n.circuitBreaker.state === 'open').length;

  const isLastWritableNode = useCallback(
    (node: ShardNodeSnapshot) => {
      if (!node.availableForWrite) return false;
      return node.config.backendKind === 'postgres' ? pgWritableCount <= 1 : osWritableCount <= 1;
    },
    [pgWritableCount, osWritableCount]
  );

  const filteredNodes = useCallback(
    (nodes: ShardNodeSnapshot[]) => {
      const q = nodeSearch.trim().toLowerCase();
      return nodes.filter((node) => {
        if (nodeStatusFilter !== 'all' && node.status !== nodeStatusFilter) return false;
        if (!q) return true;
        return (
          node.config.envKey.toLowerCase().includes(q) ||
          node.config.id.toLowerCase().includes(q) ||
          node.config.redactedEndpoint.toLowerCase().includes(q) ||
          (node.config.bucket ?? '').toLowerCase().includes(q) ||
          (node.config.region ?? '').toLowerCase().includes(q)
        );
      });
    },
    [nodeSearch, nodeStatusFilter]
  );

  const filteredPgNodes = useMemo(() => filteredNodes(pgNodes), [filteredNodes, pgNodes]);
  const filteredOsNodes = useMemo(() => filteredNodes(osNodes), [filteredNodes, osNodes]);

  const inactivePgSlots = (overview?.postgresEnvStatus ?? []).filter((s) => !s.valid);
  const inactiveOsSlots = (overview?.objectStorageEnvStatus ?? []).filter((s) => !s.valid || !s.enabled);

  const handleValidateConfig = async () => {
    setValidatingConfig(true);
    try {
      const result = await validateAdminShardingConfig(authToken);
      setValidationOverride(result);
      setDiagnosticsExpanded(true);
      onToast(
        result.valid
          ? `إعدادات STORAGE_CONFIG صالحة (${result.totalEndpoints} مورد نشط).`
          : 'توجد أخطاء أو تحذيرات في STORAGE_CONFIG — راجع التفاصيل.',
        result.valid ? 'ok' : 'err'
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر التحقق من إعدادات STORAGE_CONFIG.', 'err');
    } finally {
      setValidatingConfig(false);
    }
  };

  const handleProbeAll = async () => {
    setProbingAll(true);
    try {
      const res = await probeAdminShardingNodes(authToken);
      setOverview(res.snapshot);
      onToast(`تم فحص اتصال ${res.nodes.length} عقدة بنجاح.`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'فشل فحص الاتصال بالعقد.', 'err');
    } finally {
      setProbingAll(false);
    }
  };

  const handleProbeSingle = async (nodeId: string) => {
    setProbingNodeId(nodeId);
    try {
      const res = await probeAdminShardingNodes(authToken, nodeId);
      setOverview(res.snapshot);
      const probed = res.nodes[0];
      onToast(
        probed
          ? `تم فحص ${probed.config.envKey}: ${STATUS_META[probed.status].shortLabel}`
          : 'تم فحص العقدة بنجاح.'
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'فشل فحص اتصال العقدة.', 'err');
    } finally {
      setProbingNodeId(null);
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
          ? `اكتمل التحديث الآمن: أُنشئ ${report.totalCreated} عنصر مفقود.`
          : `اكتمل الفحص التجريبي: ${report.totalMissing} عنصر ناقص، ${report.totalWarnings} تحذير.`
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر فحص بنية قواعد البيانات.', 'err');
    } finally {
      setInspecting(false);
    }
  };

  const handleConsistencyCheck = async (poolGroups?: ShardPoolGroup[]) => {
    setCheckingConsistency(true);
    try {
      const report = await checkAdminShardingConsistency(authToken, poolGroups);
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

  const handlePlanRebalance = async (poolGroup: ShardPoolGroup, maxMoves = 500) => {
    setPlanningPool(poolGroup);
    try {
      const plan = await planAdminShardingRebalance(authToken, poolGroup, maxMoves);
      setRebalancePlan(plan);
      onToast(`تم إنشاء خطة توزيع تجريبية آمنة (${plan.proposedMoves.length} سجل مقترح).`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر إنشاء خطة إعادة التوزيع.', 'err');
    } finally {
      setPlanningPool(null);
    }
  };

  const handleRollbackJob = async (jobId: string) => {
    setRollingBackJobId(jobId);
    try {
      await rollbackAdminRebalanceJob(authToken, jobId);
      await loadOverview();
      onToast('تم التراجع عن مؤشرات السجلات وإعادتها إلى العقد المصدرية.');
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر التراجع عن المهمة.', 'err');
    } finally {
      setRollingBackJobId(null);
    }
  };

  const executeToggleDrain = async (node: ShardNodeSnapshot, nextDraining: boolean) => {
    setDrainingNodeId(node.config.id);
    try {
      await toggleAdminShardDrain(authToken, node.config.id, nextDraining);
      await loadOverview();
      onToast(
        nextDraining
          ? `تم تفعيل وضع التفريغ لـ ${node.config.envKey} (توقفت الكتابة الجديدة).`
          : `تمت إعادة تفعيل الكتابة لـ ${node.config.envKey}.`
      );
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'تعذر تحديث حالة العقدة.', 'err');
    } finally {
      setDrainingNodeId(null);
    }
  };

  const handleRequestToggleDrain = (node: ShardNodeSnapshot) => {
    if (!node.draining && isLastWritableNode(node)) {
      setPendingDrainNode(node);
      return;
    }
    void executeToggleDrain(node, !node.draining);
  };

  const modeMeta =
    overview?.architectureMode === 'sharded'
      ? {
          label: 'وضع التوزيع الأفقي نشط',
          className: 'border-[#C6E3D0] bg-[#EEF6F0] text-[#17693E]',
        }
      : overview?.architectureMode === 'invalid_config'
        ? {
            label: 'خطأ في بنية STORAGE_CONFIG',
            className: 'border-[#F5C7C2] bg-[#FFF2F0] text-[#B42318]',
          }
        : {
            label: 'STORAGE_CONFIG غير مضبوط',
            className: 'border-[#E4E8EE] bg-[#F5F7FA] text-[#525D6A]',
          };

  const pgHealthyCount = pgNodes.filter((n) => n.status === 'healthy').length;
  const pgTotalRecords = pgNodes.reduce((s, n) => s + n.metrics.recordCount, 0);
  const pgTotalBytes = pgNodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0);

  const osHealthyCount = osNodes.filter((n) => n.status === 'healthy').length;
  const osTotalFiles = osNodes.reduce((s, n) => s + n.metrics.recordCount, 0);
  const osTotalBytes = osNodes.reduce((s, n) => s + n.metrics.storageSizeBytes, 0);

  const schemaIssuesCount = schemaReport
    ? schemaReport.totalMissing + schemaReport.totalWarnings
    : 0;
  const consistencyIssuesCount = consistencyReport?.issueCount ?? 0;

  const renderNodeCard = (node: ShardNodeSnapshot) => {
    const isPg = node.config.backendKind === 'postgres';
    const meta = STATUS_META[node.status];
    const StatusIcon = meta.icon;
    const isProbingThis = probingNodeId === node.config.id;
    const isDrainingThis = drainingNodeId === node.config.id;
    const authLabel = authTypeLabel(node.config.authType);

    return (
      <div
        key={node.config.id}
        className="flex flex-col rounded-xl border border-[#E4E8EE] bg-[#FCFDFE] p-3.5 transition hover:border-[#CBD5E1]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[#1D63ED]">
                #{node.config.envSlot ?? node.config.slotIndex}
              </span>
              <span className="font-mono text-[13px] font-bold text-[#0D1117]">
                {node.config.envKey}
              </span>
              {!isPg && authLabel && (
                <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#525D6A]">
                  {authLabel}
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
            <StatusIcon className="h-3 w-3" />
            {meta.shortLabel}
          </span>
        </div>

        {/* Distribution bar */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px] text-[#525D6A]">
            <span>نسبة التوزيع</span>
            <span className="font-semibold text-[#0D1117] tabular-nums">
              {node.metrics.distributionPercent.toFixed(1)}%
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#EEF1F5]">
            <div
              className={`h-full rounded-full transition-all ${meta.barClass}`}
              style={{ width: `${Math.min(100, Math.max(0, node.metrics.distributionPercent))}%` }}
            />
          </div>
        </div>

        {/* Key metrics grid */}
        <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
          {isPg ? (
            <>
              <div>
                <span className="block text-[#687382]">السجلات</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.recordCount.toLocaleString('en-US')}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">الحجم</span>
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
            </>
          ) : (
            <>
              <div className="col-span-2">
                <span className="block text-[#687382]">Bucket</span>
                <span className="block truncate font-mono font-semibold text-[#17693E]">
                  {node.config.bucket ?? '—'}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">Region</span>
                <span className="block truncate font-mono font-semibold text-[#0D1117]">
                  {node.config.region ?? '—'}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">الملفات</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.recordCount.toLocaleString('en-US')}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">الحجم</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—'}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">Dedup</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.dedupHits}
                </span>
              </div>
            </>
          )}
        </div>

        {node.circuitBreaker.lastErrorMessage && (
          <p className="mt-2.5 truncate rounded-md border border-[#F5C7C2] bg-[#FFF2F0] px-2 py-1 text-[10.5px] text-[#B42318]">
            {node.circuitBreaker.lastErrorMessage}
          </p>
        )}

        {/* Footer actions */}
        <div className="mt-auto pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF1F5] pt-2.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-[#687382]">
            <span
              className={`rounded border px-1.5 py-0.5 font-medium ${CIRCUIT_STATE_META[node.circuitBreaker.state].className}`}
            >
              {node.circuitBreaker.state === 'closed'
                ? 'قاطع مغلق'
                : node.circuitBreaker.state === 'open'
                  ? 'قاطع مفتوح'
                  : 'تعافي تجريبي'}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isProbingThis}
              onClick={() => void handleProbeSingle(node.config.id)}
              title="فحص اتصال هذه العقدة"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E4E8EE] bg-white text-[#525D6A] transition hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isProbingThis ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setSelectedNodeId(node.config.id)}
              title="عرض كافة المؤشرات"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 text-[10.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA]"
            >
              <Eye className="h-3 w-3" />
              التفاصيل
            </button>
            <button
              type="button"
              disabled={isDrainingThis}
              onClick={() => handleRequestToggleDrain(node)}
              className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[10.5px] font-semibold transition disabled:opacity-50 ${
                node.draining
                  ? 'bg-[#1D63ED] text-white hover:bg-[#1652C9]'
                  : 'text-[#1D63ED] hover:bg-[#EEF4FF]'
              }`}
            >
              {node.draining ? (
                <>
                  <PlayCircle className="h-3 w-3" />
                  تفعيل
                </>
              ) : (
                <>
                  <PauseCircle className="h-3 w-3" />
                  تفريغ
                </>
              )}
            </button>
          </div>
          </div>
        </div>
      </div>
    );
  };

  const renderNodesTable = (nodes: ShardNodeSnapshot[], kind: 'postgres' | 'object_storage') => {
    const isPg = kind === 'postgres';
    return (
      <div className="mt-3 overflow-x-auto rounded-xl border border-[#E4E8EE]">
        <table className="w-full min-w-[780px] text-right text-[12px]">
          <thead className="bg-[#F8FAFC] text-[#687382]">
            <tr className="border-b border-[#EEF1F5]">
              <th className="py-2.5 pr-3 font-medium">العقدة</th>
              <th className="py-2.5 font-medium">الحالة</th>
              <th className="py-2.5 font-medium">{isPg ? 'السجلات' : 'الملفات'}</th>
              <th className="py-2.5 font-medium">الحجم</th>
              <th className="py-2.5 font-medium">التوزيع</th>
              <th className="py-2.5 font-medium">{isPg ? 'الاستجابة (متوسط/P95)' : 'Bucket / Region'}</th>
              <th className="py-2.5 font-medium">القاطع</th>
              <th className="py-2.5 pl-3 font-medium">إجراءات</th>
            </tr>
          </thead>
          <tbody className="bg-white">
            {nodes.map((node) => {
              const meta = STATUS_META[node.status];
              const StatusIcon = meta.icon;
              const isProbingThis = probingNodeId === node.config.id;
              const isDrainingThis = drainingNodeId === node.config.id;
              return (
                <tr key={node.config.id} className="border-b border-[#F5F7FA] last:border-b-0 hover:bg-[#F8FAFC]">
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-[#EEF4FF] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#1D63ED]">
                        #{node.config.envSlot ?? node.config.slotIndex}
                      </span>
                      <span className="font-mono font-bold text-[#0D1117]">{node.config.envKey}</span>
                    </div>
                    <p className="mt-0.5 max-w-[210px] truncate font-mono text-[10.5px] text-[#687382]" dir="ltr">
                      {node.config.redactedEndpoint}
                    </p>
                  </td>
                  <td className="py-2.5">
                    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-semibold ${meta.badgeClass}`}>
                      <StatusIcon className="h-3 w-3" />
                      {meta.shortLabel}
                    </span>
                  </td>
                  <td className="py-2.5 font-semibold text-[#0D1117] tabular-nums">
                    {node.metrics.recordCount.toLocaleString('en-US')}
                  </td>
                  <td className="py-2.5 text-[#525D6A] tabular-nums">
                    {node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—'}
                  </td>
                  <td className="py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#EEF1F5]">
                        <div
                          className={`h-full rounded-full ${meta.barClass}`}
                          style={{ width: `${Math.min(100, Math.max(0, node.metrics.distributionPercent))}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-semibold text-[#0D1117] tabular-nums">
                        {node.metrics.distributionPercent.toFixed(1)}%
                      </span>
                    </div>
                  </td>
                  <td className="py-2.5 font-mono text-[11px] text-[#525D6A] tabular-nums">
                    {isPg
                      ? node.metrics.avgLatencyMs > 0
                        ? `${node.metrics.avgLatencyMs} / ${node.metrics.p95LatencyMs} ms`
                        : '—'
                      : `${node.config.bucket ?? '—'} · ${node.config.region ?? '—'}`}
                  </td>
                  <td className="py-2.5">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${CIRCUIT_STATE_META[node.circuitBreaker.state].className}`}>
                      {node.circuitBreaker.state === 'closed'
                        ? 'مغلق'
                        : node.circuitBreaker.state === 'open'
                          ? 'مفتوح'
                          : 'تعافي'}
                    </span>
                  </td>
                  <td className="py-2.5 pl-3">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isProbingThis}
                        onClick={() => void handleProbeSingle(node.config.id)}
                        title="فحص الاتصال"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E4E8EE] bg-white text-[#525D6A] hover:bg-[#F5F7FA] disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isProbingThis ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(node.config.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 text-[10.5px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA]"
                      >
                        تفاصيل
                      </button>
                      <button
                        type="button"
                        disabled={isDrainingThis}
                        onClick={() => handleRequestToggleDrain(node)}
                        className={`inline-flex h-7 items-center rounded-md px-2 text-[10.5px] font-semibold disabled:opacity-50 ${
                          node.draining
                            ? 'bg-[#1D63ED] text-white'
                            : 'text-[#1D63ED] hover:bg-[#EEF4FF]'
                        }`}
                      >
                        {node.draining ? 'تفعيل' : 'تفريغ'}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* 1. Command Header & Global KPIs */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF4FF] text-[#1D63ED]">
                <Database className="h-4 w-4" />
              </span>
              <h2 className="text-[15px] font-bold text-[#0D1117]">
                إدارة قواعد البيانات والتوزيع الأفقي
              </h2>
              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${modeMeta.className}`}>
                {loading && !overview ? 'جاري التحقق...' : modeMeta.label}
              </span>
              {overview && (
                <span className="rounded-md border border-[#C8DAFC] bg-[#EEF4FF] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#1D63ED]">
                  {overview.configSource === 'storage_config' ? 'STORAGE_CONFIG (JSON)' : 'غير مُعد'}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[12px] text-[#525D6A]">
              مراقبة موحّدة لجميع قواعد PostgreSQL ومستودعات Object Storage المقروءة حصرياً من{' '}
              <span className="font-mono font-semibold text-[#0D1117]">STORAGE_CONFIG</span>{' '}
              دون عرض أي كلمات مرور أو مفاتيح سرية.
              {overview?.generatedAt && (
                <span className="mr-2 text-[11px] text-[#687382]">
                  (آخر تحديث: {formatTime(overview.generatedAt)})
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleValidateConfig()}
              disabled={validatingConfig}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <ShieldCheck className={`h-3.5 w-3.5 text-[#1D63ED] ${validatingConfig ? 'animate-pulse' : ''}`} />
              التحقق من الإعدادات
            </button>
            <button
              type="button"
              onClick={() => void handleProbeAll()}
              disabled={probingAll}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1652C9] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probingAll ? 'animate-spin' : ''}`} />
              فحص الاتصال الشامل
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              aria-label="تحديث البيانات"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E4E8EE] bg-white text-[#525D6A] transition hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Dedicated Load Error State */}
        {loadError && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#F5C7C2] bg-[#FFF2F0] px-3 py-2.5 text-[12px] text-[#B42318]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{loadError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="rounded-md border border-[#E5B8B3] bg-white px-2.5 py-1 text-[11.5px] font-semibold hover:bg-[#FFF8F7]"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        {/* Executive KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">قواعد PostgreSQL</span>
              <GitBranch className="h-3.5 w-3.5 text-[#1D63ED]" />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {pgHealthyCount}
              <span className="text-[13px] font-medium text-[#687382]"> / {pgNodes.length}</span>
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              {formatBytes(pgTotalBytes)} · {pgTotalRecords.toLocaleString('en-US')} سجل
            </p>
          </div>

          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">Object Storage</span>
              <HardDrive className="h-3.5 w-3.5 text-[#0F766E]" />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {osHealthyCount}
              <span className="text-[13px] font-medium text-[#687382]"> / {osNodes.length}</span>
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              {formatBytes(osTotalBytes)} · {osTotalFiles.toLocaleString('en-US')} ملف
            </p>
          </div>

          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">سجل المواقع (Registry)</span>
              <Activity className="h-3.5 w-3.5 text-[#1D63ED]" />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {(overview?.registryStats.cachedEntries ?? 0).toLocaleString('en-US')}
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              نسخ: {overview?.registryStats.replicationFactor ?? 0} · عقد: {overview?.registryStats.persistentBackendNodes ?? 0}
            </p>
          </div>

          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">صحة التشغيل</span>
              <ShieldAlert
                className={`h-3.5 w-3.5 ${
                  openCircuitCount > 0 || (overview?.pendingJournalOps ?? 0) > 0
                    ? 'text-[#B42318]'
                    : 'text-[#17693E]'
                }`}
              />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {openCircuitCount === 0 && (overview?.pendingJournalOps ?? 0) === 0
                ? 'مستقرة'
                : `${openCircuitCount + (overview?.pendingJournalOps ?? 0)} تنبيه`}
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              Journal معلق: {overview?.pendingJournalOps ?? 0} · قواطع مفتوحة: {openCircuitCount}
            </p>
          </div>
        </div>

        {/* Collapsible STORAGE_CONFIG Diagnostics & Notices */}
        {activeConfigStatus && (
          <div
            className={`mt-3 overflow-hidden rounded-xl border text-[11.5px] ${
              !activeConfigStatus.present
                ? 'border-[#E4E8EE] bg-[#F8FAFC] text-[#525D6A]'
                : activeConfigStatus.valid && activeConfigStatus.diagnostics.length === 0
                  ? 'border-[#C6E3D0] bg-[#F4FBF6] text-[#17693E]'
                  : activeConfigStatus.valid
                    ? 'border-[#F4D9A6] bg-[#FFFDF7] text-[#7A4B00]'
                    : 'border-[#F5C7C2] bg-[#FFF2F0] text-[#B42318]'
            }`}
          >
            <button
              type="button"
              onClick={() => setDiagnosticsExpanded(!showDiagnostics)}
              className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-right font-semibold"
            >
              <div className="flex items-center gap-2">
                <Info className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {!activeConfigStatus.present
                    ? 'STORAGE_CONFIG غير مضبوط بعد'
                    : activeConfigStatus.valid
                      ? `التحقق من STORAGE_CONFIG: صالح (${activeConfigStatus.totalEndpoints} مورد نشط)`
                      : 'التحقق من STORAGE_CONFIG: توجد أخطاء أو إعدادات ناقصة'}
                  {activeConfigStatus.diagnostics.length > 0 &&
                    ` · ${activeConfigStatus.diagnostics.length} ملاحظة`}
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono text-[10.5px]">
                <span>
                  PG:{activeConfigStatus.counts.postgres} · OS:{activeConfigStatus.counts.objectStorage}
                </span>
                {showDiagnostics ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </div>
            </button>

            {showDiagnostics && (
              <div className="space-y-2 border-t border-black/5 px-3.5 py-2.5">
                {activeConfigStatus.diagnostics.map((d, idx) => (
                  <p key={idx} className="text-[11px]">
                    • <strong className="font-mono">[{d.group}]</strong> {d.messageAr}
                  </p>
                ))}
                {overview && (
                  <div className="grid grid-cols-1 gap-2 pt-1 lg:grid-cols-2">
                    <div className="rounded-lg border border-[#E4E8EE] bg-white/80 px-2.5 py-2 text-[11px] text-[#525D6A]">
                      {overview.consistencyDisclaimerAr}
                    </div>
                    <div className="rounded-lg border border-[#F4D9A6] bg-white/80 px-2.5 py-2 text-[11px] text-[#7A4B00]">
                      {overview.availabilityDisclaimerAr}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 2. Clean Sub-Tab Navigation */}
      <nav
        className="flex items-center gap-1 overflow-x-auto rounded-xl border border-[#E4E8EE] bg-white p-1.5"
        aria-label="أقسام إدارة قواعد البيانات"
      >
        {SUB_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSubTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-2 text-[12.5px] font-semibold transition ${
                active
                  ? 'bg-[#1D63ED] text-white shadow-xs'
                  : 'text-[#525D6A] hover:bg-[#F5F7FA] hover:text-[#0D1117]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              {tab.id === 'nodes' && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-[#F5F7FA] text-[#525D6A]'
                  }`}
                >
                  {allNodes.length}
                </span>
              )}
              {tab.id === 'schema' && schemaIssuesCount > 0 && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-[#FFF5E8] text-[#9A5800]'
                  }`}
                >
                  {schemaIssuesCount}
                </span>
              )}
              {tab.id === 'consistency' && consistencyIssuesCount > 0 && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-[#FFF2F0] text-[#B42318]'
                  }`}
                >
                  {consistencyIssuesCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* 3. Active Sub-Tab Content */}
      {activeSubTab === 'nodes' && (
        <div className="space-y-4">
          {/* Pool Group Overview Strip */}
          {overview && overview.pools.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {overview.pools.map((pool) => {
                const meta = POOL_GROUP_META[pool.spec.id];
                return (
                  <div
                    key={pool.spec.id}
                    className="rounded-xl border border-[#E4E8EE] bg-white px-3.5 py-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-bold text-[#0D1117]">
                        {meta?.label ?? pool.spec.labelAr}
                      </span>
                      <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#525D6A]">
                        {pool.healthyNodes}/{pool.totalConfiguredNodes} صحية
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#687382] tabular-nums">
                      <span>{pool.totalRecords.toLocaleString('en-US')} سجل</span>
                      <span>{formatBytes(pool.totalBytes)}</span>
                      <span>VNodes: {pool.virtualShardsTotal}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Shared Filter & View Mode Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E4E8EE] bg-white px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute right-2.5 top-2 h-3.5 w-3.5 text-[#687382]" />
                <input
                  type="text"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder="بحث باسم العقدة أو النطاق أو Bucket..."
                  className="w-60 rounded-lg border border-[#E4E8EE] bg-white py-1.5 pr-8 pl-2.5 text-[12px] text-[#0D1117]"
                />
              </div>
              <select
                value={nodeStatusFilter}
                onChange={(e) =>
                  setNodeStatusFilter(e.target.value as 'all' | ShardNodeSnapshot['status'])
                }
                className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
              >
                <option value="all">جميع الحالات</option>
                <option value="healthy">صحية ومتاحة</option>
                <option value="degraded">أداء متراجع</option>
                <option value="draining">وضع التفريغ</option>
                <option value="offline">متوقفة / قاطع مفتوح</option>
              </select>
            </div>

            <div className="inline-flex rounded-lg border border-[#E4E8EE] bg-[#F8FAFC] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                  viewMode === 'cards'
                    ? 'bg-white text-[#0D1117] shadow-2xs'
                    : 'text-[#687382] hover:text-[#0D1117]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                بطاقات
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                  viewMode === 'table'
                    ? 'bg-white text-[#0D1117] shadow-2xs'
                    : 'text-[#687382] hover:text-[#0D1117]'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                جدول
              </button>
            </div>
          </div>

          {/* PostgreSQL Section */}
          <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
                  <GitBranch className="h-4 w-4" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-bold text-[#0D1117]">
                      قواعد بيانات PostgreSQL
                    </h3>
                    <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                      STORAGE_CONFIG.database
                    </span>
                    <span className="text-[11px] text-[#687382] tabular-nums">
                      {pgWritableCount} متاحة للكتابة
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#687382]">
                    تشارك أفقياً في حفظ بيانات الموقع ولوحة التحكم مع عزل النطاقات عبر Shard Registry.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={planningPool === 'site_data'}
                onClick={() => {
                  setActiveSubTab('consistency');
                  void handlePlanRebalance('site_data');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
              >
                <Scale className="h-3.5 w-3.5 text-[#1D63ED]" />
                خطة توزيع تجريبية
              </button>
            </div>

            {filteredPgNodes.length > 0 ? (
              viewMode === 'cards' ? (
                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {filteredPgNodes.map(renderNodeCard)}
                </div>
              ) : (
                renderNodesTable(filteredPgNodes, 'postgres')
              )
            ) : (
              <div className="mt-3 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
                {pgNodes.length > 0
                  ? 'لا توجد قواعد PostgreSQL مطابقة لعوامل التصفية الحالية.'
                  : 'لم يتم اكتشاف أي قاعدة PostgreSQL نشطة داخل STORAGE_CONFIG.database. أضف DATABASE_URL1 وDATABASE_URL2 داخل JSON ثم أعد التشغيل.'}
              </div>
            )}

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

          {/* Object Storage Section */}
          <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
                  <HardDrive className="h-4 w-4" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-bold text-[#0D1117]">
                      مستودعات Object Storage
                    </h3>
                    <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                      STORAGE_CONFIG.object_storage
                    </span>
                    <span className="text-[11px] text-[#687382] tabular-nums">
                      {osWritableCount} متاحة للرفع
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#687382]">
                    كل مستودع مستقل بحقوله الخمسة ويتم تتبع موقع كل ملف مع إزالة التكرار ببصمة SHA-256.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={planningPool === 'site_media'}
                onClick={() => {
                  setActiveSubTab('consistency');
                  void handlePlanRebalance('site_media');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
              >
                <Scale className="h-3.5 w-3.5 text-[#1D63ED]" />
                خطة توزيع تجريبية
              </button>
            </div>

            {filteredOsNodes.length > 0 ? (
              viewMode === 'cards' ? (
                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {filteredOsNodes.map(renderNodeCard)}
                </div>
              ) : (
                renderNodesTable(filteredOsNodes, 'object_storage')
              )
            ) : (
              <div className="mt-3 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
                {osNodes.length > 0
                  ? 'لا توجد مستودعات Object Storage مطابقة لعوامل التصفية الحالية.'
                  : 'لم يتم اكتشاف أي مستودع Object Storage نشط داخل STORAGE_CONFIG.object_storage. أضف OBJECT_STORAGE1 بحقوله الخمسة داخل JSON ثم أعد التشغيل.'}
              </div>
            )}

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
        </div>
      )}

      {activeSubTab === 'schema' && (
        <SchemaMigrationsTab
          authToken={authToken}
          schemaReport={schemaReport}
          inspecting={inspecting}
          onRunInspect={(apply) => void handleInspect(apply)}
          onToast={onToast}
        />
      )}

      {activeSubTab === 'consistency' && (
        <ConsistencyRebalanceTab
          consistencyReport={consistencyReport}
          checkingConsistency={checkingConsistency}
          rebalancePlan={rebalancePlan}
          planningPool={planningPool}
          rebalanceJobs={overview?.rebalanceJobs ?? []}
          rollingBackJobId={rollingBackJobId}
          onRunConsistency={(pools) => void handleConsistencyCheck(pools)}
          onPlanRebalance={(pool, max) => void handlePlanRebalance(pool, max)}
          onRollbackJob={(jobId) => void handleRollbackJob(jobId)}
          onToast={onToast}
        />
      )}

      {activeSubTab === 'registry' && (
        <RegistryExplorerTab
          authToken={authToken}
          availableNodeIds={allNodes.map((n) => n.config.id)}
          onToast={onToast}
        />
      )}

      {/* Node Details Modal */}
      <NodeDetailModal
        node={selectedNode}
        probing={selectedNode ? probingNodeId === selectedNode.config.id : false}
        drainingBusy={selectedNode ? drainingNodeId === selectedNode.config.id : false}
        isLastWritable={selectedNode ? isLastWritableNode(selectedNode) : false}
        onClose={() => setSelectedNodeId(null)}
        onProbe={(nodeId) => void handleProbeSingle(nodeId)}
        onRequestToggleDrain={handleRequestToggleDrain}
      />

      {/* Last Writable Node Drain Safeguard Modal */}
      {pendingDrainNode && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0D1117]/60 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingDrainNode(null);
          }}
          role="dialog"
          aria-modal="true"
        >
          <div className="animate-modal-enter w-full max-w-[460px] rounded-2xl border border-[#F4D9A6] bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FFF5E8] text-[#9A5800]">
                <AlertTriangle className="h-5 w-5" />
              </span>
              <div>
                <h4 className="text-[14.5px] font-bold text-[#0D1117]">
                  تحذير: آخر عقدة متاحة للكتابة
                </h4>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#525D6A]">
                  العقدة <span className="font-mono font-bold text-[#0D1117]">{pendingDrainNode.config.envKey}</span> هي آخر عقدة متاحة حالياً لاستقبال{' '}
                  {pendingDrainNode.config.backendKind === 'postgres' ? 'الكتابة في قواعد PostgreSQL' : 'رفع الملفات إلى Object Storage'}.
                  تفعيل وضع التفريغ سيوقف عمليات الكتابة الجديدة مؤقتاً حتى إعادة تفعيلها أو إضافة عقدة أخرى.
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDrainNode(null)}
                className="rounded-lg border border-[#E4E8EE] bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#525D6A] hover:bg-[#F5F7FA]"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingDrainNode;
                  setPendingDrainNode(null);
                  void executeToggleDrain(target, true);
                }}
                className="rounded-lg bg-[#B45309] px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-[#92400E]"
              >
                متابعة وتفعيل التفريغ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
