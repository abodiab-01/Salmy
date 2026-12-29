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
import { tx as txGlobal, useLanguage } from '../lib/i18n';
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

const SUB_TABS: Array<{ id: ShardingSubTab; label: string; labelEn: string; icon: typeof Server }> = [
  { id: 'nodes', label: 'العقد والمجموعات', labelEn: 'Nodes & Pools', icon: Server },
  { id: 'schema', label: 'البنية والترحيلات', labelEn: 'Schema & Migrations', icon: ShieldCheck },
  { id: 'consistency', label: 'الاتساق وإعادة التوزيع', labelEn: 'Consistency & Rebalance', icon: Scale },
  { id: 'registry', label: 'مستكشف السجل', labelEn: 'Registry Explorer', icon: Activity },
];

export function AdminShardingSection({ authToken, onToast }: AdminShardingSectionProps) {
  const { isEn, tx } = useLanguage();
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
      const msg =
        err instanceof ApiError
          ? err.message
          : txGlobal('تعذر جلب بيانات منظومة قواعد البيانات والتخزين.', 'Could not load database & storage cluster data.');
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
          ? tx(
              `إعدادات STORAGE_CONFIG صالحة (${result.totalEndpoints} مورد نشط).`,
              `STORAGE_CONFIG is valid (${result.totalEndpoints} active endpoints).`
            )
          : tx(
              'توجد أخطاء أو تحذيرات في STORAGE_CONFIG — راجع التفاصيل.',
              'STORAGE_CONFIG has errors or warnings — review details below.'
            ),
        result.valid ? 'ok' : 'err'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر التحقق من إعدادات STORAGE_CONFIG.', 'Could not validate STORAGE_CONFIG.'),
        'err'
      );
    } finally {
      setValidatingConfig(false);
    }
  };

  const handleProbeAll = async () => {
    setProbingAll(true);
    try {
      const res = await probeAdminShardingNodes(authToken);
      setOverview(res.snapshot);
      onToast(
        tx(
          `تم فحص اتصال ${res.nodes.length} عقدة بنجاح.`,
          `Successfully probed ${res.nodes.length} nodes.`
        )
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('فشل فحص الاتصال بالعقد.', 'Failed to probe nodes.'),
        'err'
      );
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
          ? tx(
              `تم فحص ${probed.config.envKey}: ${STATUS_META[probed.status].shortLabel}`,
              `Probed ${probed.config.envKey}: ${STATUS_META[probed.status].shortLabelEn}`
            )
          : tx('تم فحص العقدة بنجاح.', 'Node probed successfully.')
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('فشل فحص اتصال العقدة.', 'Failed to probe node.'),
        'err'
      );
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
          ? tx(
              `اكتمل التحديث الآمن: أُنشئ ${report.totalCreated} عنصر مفقود.`,
              `Safe update complete: created ${report.totalCreated} missing items.`
            )
          : tx(
              `اكتمل الفحص التجريبي: ${report.totalMissing} عنصر ناقص، ${report.totalWarnings} تحذير.`,
              `Dry-run complete: ${report.totalMissing} missing, ${report.totalWarnings} warnings.`
            )
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر فحص بنية قواعد البيانات.', 'Could not inspect database schemas.'),
        'err'
      );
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
          ? tx(
              `سجل المواقع متسق بالكامل (${report.recordsScanned} سجل).`,
              `Shard registry is fully consistent (${report.recordsScanned} entries).`
            )
          : tx(
              `تم رصد ${report.issueCount} اختلاف اتساق يحتاج مراجعة.`,
              `Found ${report.issueCount} consistency issues to review.`
            ),
        report.healthy ? 'ok' : 'err'
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر فحص اتساق سجل المواقع.', 'Could not run consistency check.'),
        'err'
      );
    } finally {
      setCheckingConsistency(false);
    }
  };

  const handlePlanRebalance = async (poolGroup: ShardPoolGroup, maxMoves = 500) => {
    setPlanningPool(poolGroup);
    try {
      const plan = await planAdminShardingRebalance(authToken, poolGroup, maxMoves);
      setRebalancePlan(plan);
      onToast(
        tx(
          `تم إنشاء خطة توزيع تجريبية آمنة (${plan.proposedMoves.length} سجل مقترح).`,
          `Created safe dry-run plan (${plan.proposedMoves.length} proposed moves).`
        )
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر إنشاء خطة إعادة التوزيع.', 'Could not create rebalance plan.'),
        'err'
      );
    } finally {
      setPlanningPool(null);
    }
  };

  const handleRollbackJob = async (jobId: string) => {
    setRollingBackJobId(jobId);
    try {
      await rollbackAdminRebalanceJob(authToken, jobId);
      await loadOverview();
      onToast(
        tx(
          'تم التراجع عن مؤشرات السجلات وإعادتها إلى العقد المصدرية.',
          'Registry pointers rolled back to source shards.'
        )
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر التراجع عن المهمة.', 'Could not roll back job.'),
        'err'
      );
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
          ? tx(
              `تم تفعيل وضع التفريغ لـ ${node.config.envKey} (توقفت الكتابة الجديدة).`,
              `Drain mode enabled for ${node.config.envKey} (new writes paused).`
            )
          : tx(
              `تمت إعادة تفعيل الكتابة لـ ${node.config.envKey}.`,
              `Writes resumed for ${node.config.envKey}.`
            )
      );
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحديث حالة العقدة.', 'Could not update node status.'),
        'err'
      );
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
          label: tx('وضع التوزيع الأفقي نشط', 'Sharding active'),
          className: 'border-[#C6E3D0] bg-[#EEF6F0] text-[#17693E]',
        }
      : overview?.architectureMode === 'invalid_config'
        ? {
            label: tx('خطأ في بنية STORAGE_CONFIG', 'Invalid STORAGE_CONFIG'),
            className: 'border-[#F5C7C2] bg-[#FFF2F0] text-[#B42318]',
          }
        : {
            label: tx('STORAGE_CONFIG غير مضبوط', 'STORAGE_CONFIG not set'),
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
            {isEn ? meta.shortLabelEn : meta.shortLabel}
          </span>
        </div>

        {/* Distribution bar */}
        <div className="mt-3">
          <div className="flex items-center justify-between text-[11px] text-[#525D6A]">
            <span>{tx('نسبة التوزيع', 'Distribution')}</span>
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
                <span className="block text-[#687382]">{tx('السجلات', 'Records')}</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.recordCount.toLocaleString('en-US')}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">{tx('الحجم', 'Size')}</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.storageSizeBytes > 0 ? formatBytes(node.metrics.storageSizeBytes) : '—'}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">{tx('الاستجابة', 'Latency')}</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.avgLatencyMs > 0 ? `${node.metrics.avgLatencyMs}ms` : '—'}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">{tx('قراءة / كتابة', 'R / W')}</span>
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
                <span className="block text-[#687382]">{tx('المخطط', 'Schema')}</span>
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
                <span className="block text-[#687382]">{tx('الملفات', 'Files')}</span>
                <span className="font-semibold text-[#0D1117] tabular-nums">
                  {node.metrics.recordCount.toLocaleString('en-US')}
                </span>
              </div>
              <div>
                <span className="block text-[#687382]">{tx('الحجم', 'Size')}</span>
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
                  ? tx('قاطع مغلق', 'Breaker closed')
                  : node.circuitBreaker.state === 'open'
                    ? tx('قاطع مفتوح', 'Breaker open')
                    : tx('تعافي تجريبي', 'Half-open')}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isProbingThis}
                onClick={() => void handleProbeSingle(node.config.id)}
                title={tx('فحص اتصال هذه العقدة', 'Probe this node')}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E4E8EE] bg-white text-[#525D6A] transition hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isProbingThis ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setSelectedNodeId(node.config.id)}
                title={tx('عرض كافة المؤشرات', 'View all metrics')}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 text-[10.5px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA]"
              >
                <Eye className="h-3 w-3" />
                {tx('التفاصيل', 'Details')}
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
                    {tx('تفعيل', 'Resume')}
                  </>
                ) : (
                  <>
                    <PauseCircle className="h-3 w-3" />
                    {tx('تفريغ', 'Drain')}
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
        <table className="w-full min-w-[780px] text-start text-[12px]">
          <thead className="bg-[#F8FAFC] text-[#687382]">
            <tr className="border-b border-[#EEF1F5]">
              <th className="py-2.5 ps-3 text-start font-medium">{tx('العقدة', 'Node')}</th>
              <th className="py-2.5 text-start font-medium">{tx('الحالة', 'Status')}</th>
              <th className="py-2.5 text-start font-medium">
                {isPg ? tx('السجلات', 'Records') : tx('الملفات', 'Files')}
              </th>
              <th className="py-2.5 text-start font-medium">{tx('الحجم', 'Size')}</th>
              <th className="py-2.5 text-start font-medium">{tx('التوزيع', 'Distribution')}</th>
              <th className="py-2.5 text-start font-medium">
                {isPg ? tx('الاستجابة (متوسط/P95)', 'Latency (Avg/P95)') : 'Bucket / Region'}
              </th>
              <th className="py-2.5 text-start font-medium">{tx('القاطع', 'Breaker')}</th>
              <th className="py-2.5 pe-3 text-start font-medium">{tx('إجراءات', 'Actions')}</th>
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
                  <td className="py-2.5 ps-3">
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
                      {isEn ? meta.shortLabelEn : meta.shortLabel}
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
                        ? tx('مغلق', 'Closed')
                        : node.circuitBreaker.state === 'open'
                          ? tx('مفتوح', 'Open')
                          : tx('تعافي', 'Probing')}
                    </span>
                  </td>
                  <td className="py-2.5 pe-3">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isProbingThis}
                        onClick={() => void handleProbeSingle(node.config.id)}
                        title={tx('فحص الاتصال', 'Probe connection')}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E4E8EE] bg-white text-[#525D6A] hover:bg-[#F5F7FA] disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${isProbingThis ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedNodeId(node.config.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 text-[10.5px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA]"
                      >
                        {tx('تفاصيل', 'Details')}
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
                        {node.draining ? tx('تفعيل', 'Resume') : tx('تفريغ', 'Drain')}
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
                {tx('إدارة قواعد البيانات والتوزيع الأفقي', 'Database & Sharding Management')}
              </h2>
              <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${modeMeta.className}`}>
                {loading && !overview ? tx('جاري التحقق...', 'Checking...') : modeMeta.label}
              </span>
              {overview && (
                <span className="rounded-md border border-[#C8DAFC] bg-[#EEF4FF] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#1D63ED]">
                  {overview.configSource === 'storage_config'
                    ? 'STORAGE_CONFIG (JSON)'
                    : tx('غير مُعد', 'Not configured')}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[12px] text-[#525D6A]">
              {isEn ? (
                <>
                  Unified monitoring for all PostgreSQL databases and Object Storage buckets loaded from{' '}
                  <span className="font-mono font-semibold text-[#0D1117]">STORAGE_CONFIG</span>{' '}
                  without exposing credentials.
                </>
              ) : (
                <>
                  مراقبة موحّدة لجميع قواعد PostgreSQL ومستودعات Object Storage المقروءة حصرياً من{' '}
                  <span className="font-mono font-semibold text-[#0D1117]">STORAGE_CONFIG</span>{' '}
                  دون عرض أي كلمات مرور أو مفاتيح سرية.
                </>
              )}
              {overview?.generatedAt && (
                <span className="ms-2 text-[11px] text-[#687382]">
                  ({tx('آخر تحديث:', 'Updated:')} {formatTime(overview.generatedAt)})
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
              {tx('التحقق من الإعدادات', 'Validate config')}
            </button>
            <button
              type="button"
              onClick={() => void handleProbeAll()}
              disabled={probingAll}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1652C9] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probingAll ? 'animate-spin' : ''}`} />
              {tx('فحص الاتصال الشامل', 'Probe all nodes')}
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              aria-label={tx('تحديث البيانات', 'Refresh data')}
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
              {tx('إعادة المحاولة', 'Retry')}
            </button>
          </div>
        )}

        {/* Executive KPI Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">
                {tx('قواعد PostgreSQL', 'PostgreSQL DBs')}
              </span>
              <GitBranch className="h-3.5 w-3.5 text-[#1D63ED]" />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {pgHealthyCount}
              <span className="text-[13px] font-medium text-[#687382]"> / {pgNodes.length}</span>
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              {formatBytes(pgTotalBytes)} · {pgTotalRecords.toLocaleString('en-US')} {tx('سجل', 'records')}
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
              {formatBytes(osTotalBytes)} · {osTotalFiles.toLocaleString('en-US')} {tx('ملف', 'files')}
            </p>
          </div>

          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">
                {tx('سجل المواقع (Registry)', 'Shard Registry')}
              </span>
              <Activity className="h-3.5 w-3.5 text-[#1D63ED]" />
            </div>
            <p className="mt-1 text-[20px] font-bold text-[#0D1117] tabular-nums">
              {(overview?.registryStats.cachedEntries ?? 0).toLocaleString('en-US')}
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              {tx('نسخ:', 'Replicas:')} {overview?.registryStats.replicationFactor ?? 0} ·{' '}
              {tx('عقد:', 'Nodes:')} {overview?.registryStats.persistentBackendNodes ?? 0}
            </p>
          </div>

          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#525D6A]">
                {tx('صحة التشغيل', 'Runtime health')}
              </span>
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
                ? tx('مستقرة', 'Healthy')
                : tx(
                    `${openCircuitCount + (overview?.pendingJournalOps ?? 0)} تنبيه`,
                    `${openCircuitCount + (overview?.pendingJournalOps ?? 0)} alerts`
                  )}
            </p>
            <p className="mt-0.5 text-[10.5px] text-[#687382] tabular-nums">
              {tx('Journal معلق:', 'Pending journal:')} {overview?.pendingJournalOps ?? 0} ·{' '}
              {tx('قواطع مفتوحة:', 'Open breakers:')} {openCircuitCount}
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
              className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-start font-semibold"
            >
              <div className="flex items-center gap-2">
                <Info className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {!activeConfigStatus.present
                    ? tx('STORAGE_CONFIG غير مضبوط بعد', 'STORAGE_CONFIG is not configured yet')
                    : activeConfigStatus.valid
                      ? tx(
                          `التحقق من STORAGE_CONFIG: صالح (${activeConfigStatus.totalEndpoints} مورد نشط)`,
                          `STORAGE_CONFIG validation: valid (${activeConfigStatus.totalEndpoints} active endpoints)`
                        )
                      : tx(
                          'التحقق من STORAGE_CONFIG: توجد أخطاء أو إعدادات ناقصة',
                          'STORAGE_CONFIG validation: errors or missing settings found'
                        )}
                  {activeConfigStatus.diagnostics.length > 0 &&
                    tx(
                      ` · ${activeConfigStatus.diagnostics.length} ملاحظة`,
                      ` · ${activeConfigStatus.diagnostics.length} notes`
                    )}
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
        aria-label={tx('أقسام إدارة قواعد البيانات', 'Database management sections')}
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
              <span>{isEn ? tab.labelEn : tab.label}</span>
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
                        {meta ? (isEn ? meta.labelEn : meta.label) : pool.spec.labelAr}
                      </span>
                      <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#525D6A]">
                        {pool.healthyNodes}/{pool.totalConfiguredNodes} {tx('صحية', 'healthy')}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#687382] tabular-nums">
                      <span>
                        {pool.totalRecords.toLocaleString('en-US')} {tx('سجل', 'records')}
                      </span>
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
                <Search className="pointer-events-none absolute start-2.5 top-2 h-3.5 w-3.5 text-[#687382]" />
                <input
                  type="text"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder={tx('بحث باسم العقدة أو النطاق أو Bucket...', 'Search by node, host, or bucket...')}
                  className="w-60 rounded-lg border border-[#E4E8EE] bg-white py-1.5 pe-2.5 ps-8 text-[12px] text-[#0D1117]"
                />
              </div>
              <select
                value={nodeStatusFilter}
                onChange={(e) =>
                  setNodeStatusFilter(e.target.value as 'all' | ShardNodeSnapshot['status'])
                }
                className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
              >
                <option value="all">{tx('جميع الحالات', 'All statuses')}</option>
                <option value="healthy">{tx('صحية ومتاحة', 'Healthy & online')}</option>
                <option value="degraded">{tx('أداء متراجع', 'Degraded')}</option>
                <option value="draining">{tx('وضع التفريغ', 'Draining')}</option>
                <option value="offline">{tx('متوقفة / قاطع مفتوح', 'Offline / Breaker open')}</option>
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
                {tx('بطاقات', 'Cards')}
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
                {tx('جدول', 'Table')}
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
                      {tx('قواعد بيانات PostgreSQL', 'PostgreSQL Databases')}
                    </h3>
                    <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                      STORAGE_CONFIG.database
                    </span>
                    <span className="text-[11px] text-[#687382] tabular-nums">
                      {tx(`${pgWritableCount} متاحة للكتابة`, `${pgWritableCount} writable`)}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#687382]">
                    {tx(
                      'تشارك أفقياً في حفظ بيانات الموقع ولوحة التحكم مع عزل النطاقات عبر Shard Registry.',
                      'Horizontally shards site and admin panel data with domain isolation via Shard Registry.'
                    )}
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
                {tx('خطة توزيع تجريبية', 'Dry-run rebalance')}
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
                  ? tx(
                      'لا توجد قواعد PostgreSQL مطابقة لعوامل التصفية الحالية.',
                      'No PostgreSQL nodes match the current filters.'
                    )
                  : tx(
                      'لم يتم اكتشاف أي قاعدة PostgreSQL نشطة داخل STORAGE_CONFIG.database. أضف DATABASE_URL1 وDATABASE_URL2 داخل JSON ثم أعد التشغيل.',
                      'No active PostgreSQL database found in STORAGE_CONFIG.database. Add DATABASE_URL1 / DATABASE_URL2 and restart.'
                    )}
              </div>
            )}

            {inactivePgSlots.length > 0 && (
              <div className="mt-3 space-y-1.5 rounded-lg border border-[#F5C7C2] bg-[#FFF8F7] p-3 text-[11px] text-[#B42318]">
                {inactivePgSlots.map((slot) => (
                  <p key={slot.envKey}>
                    • <strong>#{slot.slot} ({slot.envKey})</strong>: {slot.errorAr ?? tx('غير صالح', 'Invalid')}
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
                      {tx('مستودعات Object Storage', 'Object Storage Buckets')}
                    </h3>
                    <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[10.5px] text-[#525D6A]">
                      STORAGE_CONFIG.object_storage
                    </span>
                    <span className="text-[11px] text-[#687382] tabular-nums">
                      {tx(`${osWritableCount} متاحة للرفع`, `${osWritableCount} writable`)}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#687382]">
                    {tx(
                      'كل مستودع مستقل بحقوله الخمسة ويتم تتبع موقع كل ملف مع إزالة التكرار ببصمة SHA-256.',
                      'Each bucket is configured independently with SHA-256 deduplication and location tracking.'
                    )}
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
                {tx('خطة توزيع تجريبية', 'Dry-run rebalance')}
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
                  ? tx(
                      'لا توجد مستودعات Object Storage مطابقة لعوامل التصفية الحالية.',
                      'No Object Storage buckets match the current filters.'
                    )
                  : tx(
                      'لم يتم اكتشاف أي مستودع Object Storage نشط داخل STORAGE_CONFIG.object_storage. أضف OBJECT_STORAGE1 بحقوله الخمسة داخل JSON ثم أعد التشغيل.',
                      'No active Object Storage bucket found in STORAGE_CONFIG.object_storage. Add OBJECT_STORAGE1 and restart.'
                    )}
              </div>
            )}

            {inactiveOsSlots.length > 0 && (
              <div className="mt-3 space-y-1.5 rounded-lg border border-[#F4D9A6] bg-[#FFFDF7] p-3 text-[11px] text-[#7A4B00]">
                {inactiveOsSlots.map((slot) => (
                  <p key={slot.envKey}>
                    • <strong>#{slot.slot} ({slot.envKey})</strong>:{' '}
                    {slot.errorAr ?? (slot.enabled ? tx('غير مكتمل', 'Incomplete') : tx('معطّل يدوياً (false)', 'Manually disabled (false)'))}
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
                  {tx('تحذير: آخر عقدة متاحة للكتابة', 'Warning: last writable node')}
                </h4>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#525D6A]">
                  {isEn ? (
                    <>
                      Node <span className="font-mono font-bold text-[#0D1117]">{pendingDrainNode.config.envKey}</span> is the last available node for{' '}
                      {pendingDrainNode.config.backendKind === 'postgres'
                        ? 'PostgreSQL writes'
                        : 'Object Storage uploads'}
                      . Enabling drain mode will pause new writes until it is resumed or another node is added.
                    </>
                  ) : (
                    <>
                      العقدة <span className="font-mono font-bold text-[#0D1117]">{pendingDrainNode.config.envKey}</span> هي آخر عقدة متاحة حالياً لاستقبال{' '}
                      {pendingDrainNode.config.backendKind === 'postgres'
                        ? 'الكتابة في قواعد PostgreSQL'
                        : 'رفع الملفات إلى Object Storage'}
                      . تفعيل وضع التفريغ سيوقف عمليات الكتابة الجديدة مؤقتاً حتى إعادة تفعيلها أو إضافة عقدة أخرى.
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDrainNode(null)}
                className="rounded-lg border border-[#E4E8EE] bg-white px-3.5 py-1.5 text-[12px] font-semibold text-[#525D6A] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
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
                {tx('متابعة وتفعيل التفريغ', 'Continue & drain')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
