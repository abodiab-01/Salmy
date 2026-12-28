import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import type {
  ShardPoolGroup,
  ShardingConsistencyReport,
  ShardingRebalanceJob,
  ShardingRebalancePlan,
} from '../../lib/api';
import { useLanguage } from '../../lib/i18n';
import {
  CONSISTENCY_ISSUE_LABEL,
  JOB_STATUS_META,
  POOL_GROUP_META,
  copyToClipboard,
  formatBytes,
  formatDateTime,
  formatTime,
} from './shardingHelpers';

interface ConsistencyRebalanceTabProps {
  consistencyReport: ShardingConsistencyReport | null;
  checkingConsistency: boolean;
  rebalancePlan: ShardingRebalancePlan | null;
  planningPool: ShardPoolGroup | null;
  rebalanceJobs: ShardingRebalanceJob[];
  rollingBackJobId: string | null;
  onRunConsistency: (poolGroups?: ShardPoolGroup[]) => void;
  onPlanRebalance: (poolGroup: ShardPoolGroup, maxMoves: number) => void;
  onRollbackJob: (jobId: string) => void;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

const POOL_OPTIONS: ShardPoolGroup[] = ['site_data', 'site_media', 'panel_data', 'panel_media'];

export function ConsistencyRebalanceTab({
  consistencyReport,
  checkingConsistency,
  rebalancePlan,
  planningPool,
  rebalanceJobs,
  rollingBackJobId,
  onRunConsistency,
  onPlanRebalance,
  onRollbackJob,
  onToast,
}: ConsistencyRebalanceTabProps) {
  const { isEn, tx } = useLanguage();
  const [auditScope, setAuditScope] = useState<'all' | ShardPoolGroup>('all');
  const [planPool, setPlanPool] = useState<ShardPoolGroup>('site_data');
  const [maxMoves, setMaxMoves] = useState<number>(500);
  const [confirmRollbackJob, setConfirmRollbackJob] = useState<ShardingRebalanceJob | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string) => {
    const ok = await copyToClipboard(id);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
      onToast(tx('تم نسخ المعرّف.', 'ID copied.'));
    }
  };

  const distributionNodeIds = rebalancePlan
    ? Array.from(
        new Set([
          ...Object.keys(rebalancePlan.currentDistribution ?? {}),
          ...Object.keys(rebalancePlan.projectedDistribution ?? {}),
        ])
      )
    : [];

  return (
    <div className="space-y-5">
      {/* Consistency Audit Card */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF1F5] pb-3.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#ECFDF5] text-[#0F766E]">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[#0D1117]">
                {tx('فحص اتساق سجل المواقع (Shard Registry Consistency)', 'Shard Registry Consistency Audit')}
              </h3>
            </div>
            <p className="mt-1 text-[12px] text-[#525D6A]">
              {tx(
                'يدقّق النسخ الاحتياطية لـ Shard Registry ويكتشف أي تعارض في الإصدارات أو العقد المالكة.',
                'Verifies Shard Registry replicas and detects version or shard ownership conflicts.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={auditScope}
              onChange={(e) => setAuditScope(e.target.value as 'all' | ShardPoolGroup)}
              className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
            >
              <option value="all">{tx('جميع المجموعات', 'All pool groups')}</option>
              {POOL_OPTIONS.map((p) => (
                <option key={p} value={p}>
                  {isEn ? POOL_GROUP_META[p].labelEn : POOL_GROUP_META[p].label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={checkingConsistency}
              onClick={() => onRunConsistency(auditScope === 'all' ? undefined : [auditScope])}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F766E] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#0D625C] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingConsistency ? 'animate-spin' : ''}`} />
              {tx('تشغيل فحص الاتساق', 'Run consistency check')}
            </button>
          </div>
        </div>

        {consistencyReport ? (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('الحالة العامة', 'Overall status')}</span>
                <p
                  className={`mt-0.5 flex items-center gap-1 text-[12.5px] font-bold ${
                    consistencyReport.healthy ? 'text-[#17693E]' : 'text-[#B42318]'
                  }`}
                >
                  {consistencyReport.healthy ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {tx('متسق بالكامل', 'Fully consistent')}
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {tx('توجد اختلافات', 'Issues found')}
                    </>
                  )}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('السجلات المفحوصة', 'Records scanned')}</span>
                <p className="mt-0.5 text-[16px] font-bold text-[#0D1117] tabular-nums">
                  {consistencyReport.recordsScanned.toLocaleString('en-US')}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('عدد الاختلافات', 'Issues count')}</span>
                <p
                  className={`mt-0.5 text-[16px] font-bold tabular-nums ${
                    consistencyReport.issueCount > 0 ? 'text-[#B42318]' : 'text-[#17693E]'
                  }`}
                >
                  {consistencyReport.issueCount}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('آخر فحص', 'Last checked')}</span>
                <p className="mt-0.5 text-[12.5px] font-bold text-[#0D1117]">
                  {formatTime(consistencyReport.checkedAt)}
                </p>
              </div>
            </div>

            {consistencyReport.issues.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-[#F5C7C2]">
                <table className="w-full min-w-[660px] text-start text-[11.5px]">
                  <thead className="bg-[#FFF2F0] text-[#B42318]">
                    <tr>
                      <th className="py-2 ps-3 text-start font-medium">{tx('المعرّف', 'ID')}</th>
                      <th className="py-2 text-start font-medium">{tx('نوع المشكلة', 'Issue type')}</th>
                      <th className="py-2 text-start font-medium">{tx('المجموعة', 'Pool')}</th>
                      <th className="py-2 text-start font-medium">{tx('المتوقع ← الفعلي', 'Expected → Actual')}</th>
                      <th className="py-2 pe-3 text-start font-medium">{tx('التفاصيل', 'Details')}</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white">
                    {consistencyReport.issues.map((issue, idx) => {
                      const labelObj = CONSISTENCY_ISSUE_LABEL[issue.issueType];
                      const poolMeta = POOL_GROUP_META[issue.poolGroup];
                      return (
                        <tr key={`${issue.recordId}-${idx}`} className="border-t border-[#F5F7FA]">
                          <td className="py-2 ps-3">
                            <button
                              type="button"
                              onClick={() => void handleCopy(issue.recordId)}
                              className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[#0D1117] hover:text-[#1D63ED]"
                              title={tx('نسخ المعرّف', 'Copy ID')}
                            >
                              {issue.recordId.slice(0, 12)}…
                              {copiedId === issue.recordId ? (
                                <Check className="h-3 w-3 text-[#17693E]" />
                              ) : (
                                <Copy className="h-3 w-3 text-[#687382]" />
                              )}
                            </button>
                          </td>
                          <td className="py-2 font-medium text-[#B42318]">
                            {labelObj ? (isEn ? labelObj.en : labelObj.ar) : issue.issueType}
                          </td>
                          <td className="py-2 text-[#525D6A]">
                            {poolMeta ? (isEn ? poolMeta.shortLabelEn : poolMeta.shortLabel) : issue.poolGroup}
                          </td>
                          <td className="py-2 font-mono text-[10.5px] text-[#525D6A]" dir="ltr">
                            {issue.expectedShardId} → {issue.actualShardId ?? 'NULL'}
                          </td>
                          <td className="py-2 pe-3 text-[#525D6A]">{issue.detail}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
            {tx(
              'لم يتم تشغيل فحص الاتساق بعد. اختر النطاق واضغط «تشغيل فحص الاتساق».',
              'Consistency audit has not run yet. Choose a scope and click "Run consistency check".'
            )}
          </div>
        )}
      </section>

      {/* Dry-Run Rebalance Planner */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF1F5] pb-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF4FF] text-[#1D63ED]">
                <Scale className="h-4 w-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[#0D1117]">
                {tx('مخطط إعادة التوزيع التجريبي (Dry-Run Planner)', 'Dry-Run Rebalance Planner')}
              </h3>
              <span className="rounded-md border border-[#C8DAFC] bg-[#EEF4FF] px-2 py-0.5 text-[10.5px] font-semibold text-[#1D63ED]">
                {tx('بدون تعديل أو نقل فعلي', 'Read-only simulation')}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-[#525D6A]">
              {tx(
                'يحاكي إعادة توزيع السجلات وفق حلقة Consistent Hashing الحالية ويعرض المقارنة بين التوزيع الحالي والمتوقع.',
                'Simulates record rebalancing using the current Consistent Hashing ring and compares current vs projected distribution.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={planPool}
              onChange={(e) => setPlanPool(e.target.value as ShardPoolGroup)}
              className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
            >
              {POOL_OPTIONS.map((p) => (
                <option key={p} value={p}>
                  {isEn ? POOL_GROUP_META[p].labelEn : POOL_GROUP_META[p].label}
                </option>
              ))}
            </select>
            <select
              value={maxMoves}
              onChange={(e) => setMaxMoves(Number(e.target.value))}
              className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
            >
              <option value={100}>{tx('حد: 100 سجل', 'Limit: 100 records')}</option>
              <option value={250}>{tx('حد: 250 سجل', 'Limit: 250 records')}</option>
              <option value={500}>{tx('حد: 500 سجل', 'Limit: 500 records')}</option>
              <option value={1000}>{tx('حد: 1000 سجل', 'Limit: 1000 records')}</option>
            </select>
            <button
              type="button"
              disabled={planningPool !== null}
              onClick={() => onPlanRebalance(planPool, maxMoves)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1652C9] disabled:opacity-50"
            >
              <Scale className="h-3.5 w-3.5" />
              {planningPool ? tx('جاري التحليل...', 'Analyzing...') : tx('إنشاء خطة تجريبية', 'Create dry-run plan')}
            </button>
          </div>
        </div>

        {rebalancePlan ? (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('المجموعة', 'Pool')}</span>
                <p className="mt-0.5 text-[12.5px] font-bold text-[#0D1117]">
                  {isEn
                    ? POOL_GROUP_META[rebalancePlan.poolGroup].shortLabelEn
                    : POOL_GROUP_META[rebalancePlan.poolGroup].shortLabel}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('سجلات محلَّلة', 'Records analyzed')}</span>
                <p className="mt-0.5 text-[16px] font-bold text-[#0D1117] tabular-nums">
                  {rebalancePlan.totalRecordsAnalyzed.toLocaleString('en-US')}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('مقترح نقلها', 'Proposed moves')}</span>
                <p className="mt-0.5 text-[16px] font-bold text-[#1D63ED] tabular-nums">
                  {rebalancePlan.proposedMoves.length.toLocaleString('en-US')}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('الحجم المقترح نقله', 'Total bytes to move')}</span>
                <p className="mt-0.5 text-[16px] font-bold text-[#0D1117] tabular-nums">
                  {formatBytes(rebalancePlan.totalBytesToMove)}
                </p>
              </div>
            </div>

            {rebalancePlan.warnings.length > 0 && (
              <div className="space-y-1 rounded-lg border border-[#F4D9A6] bg-[#FFFDF7] px-3 py-2 text-[11.5px] text-[#9A5800]">
                {rebalancePlan.warnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            {/* Current vs Projected Distribution Comparison */}
            {distributionNodeIds.length > 0 && (
              <div className="rounded-xl border border-[#E4E8EE] bg-[#FCFDFE] p-3.5">
                <h4 className="mb-3 text-[12.5px] font-bold text-[#0D1117]">
                  {tx(
                    'مقارنة التوزيع: الحالي مقابل المتوقع بعد إعادة التوازن',
                    'Distribution comparison: current vs projected'
                  )}
                </h4>
                <div className="space-y-3">
                  {distributionNodeIds.map((nodeId) => {
                    const curr = rebalancePlan.currentDistribution[nodeId] ?? { records: 0, bytes: 0, percent: 0 };
                    const proj = rebalancePlan.projectedDistribution[nodeId] ?? { records: 0, bytes: 0, percent: 0 };
                    const delta = proj.records - curr.records;
                    return (
                      <div key={nodeId} className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                          <span className="font-mono font-bold text-[#0D1117]">{nodeId}</span>
                          <div className="flex items-center gap-3 tabular-nums">
                            <span className="text-[#525D6A]">
                              {tx('الحالي:', 'Current:')} {curr.records} ({curr.percent.toFixed(1)}%)
                            </span>
                            {isEn ? (
                              <ArrowRight className="h-3 w-3 text-[#687382]" />
                            ) : (
                              <ArrowLeft className="h-3 w-3 text-[#687382]" />
                            )}
                            <span className="font-semibold text-[#1D63ED]">
                              {tx('المتوقع:', 'Projected:')} {proj.records} ({proj.percent.toFixed(1)}%)
                            </span>
                            {delta !== 0 && (
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  delta > 0
                                    ? 'bg-[#EEF4FF] text-[#1D63ED]'
                                    : 'bg-[#FFF5E8] text-[#9A5800]'
                                }`}
                              >
                                {delta > 0 ? `+${delta}` : delta}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                          <div className="h-2 overflow-hidden rounded-full bg-[#EEF1F5]">
                            <div
                              className="h-full rounded-full bg-[#94A3B8]"
                              style={{ width: `${Math.min(100, Math.max(0, curr.percent))}%` }}
                              title={`${tx('الحالي', 'Current')} ${curr.percent}%`}
                            />
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-[#EEF1F5]">
                            <div
                              className="h-full rounded-full bg-[#1D63ED]"
                              style={{ width: `${Math.min(100, Math.max(0, proj.percent))}%` }}
                              title={`${tx('المتوقع', 'Projected')} ${proj.percent}%`}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Proposed Moves Preview */}
            {rebalancePlan.proposedMoves.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-[#E4E8EE]">
                <div className="flex items-center justify-between bg-[#F8FAFC] px-4 py-2 text-[12px] font-bold text-[#0D1117]">
                  <span>{tx('معاينة السجلات المقترح نقلها', 'Proposed record moves preview')}</span>
                  <span className="text-[11px] font-medium text-[#687382] tabular-nums">
                    {tx(
                      `عرض أول ${Math.min(50, rebalancePlan.proposedMoves.length)} من ${rebalancePlan.proposedMoves.length}`,
                      `Showing first ${Math.min(50, rebalancePlan.proposedMoves.length)} of ${rebalancePlan.proposedMoves.length}`
                    )}
                  </span>
                </div>
                <div className="max-h-64 overflow-auto">
                  <table className="w-full min-w-[600px] text-start text-[11.5px]">
                    <thead className="sticky top-0 bg-white text-[#687382]">
                      <tr className="border-b border-[#EEF1F5]">
                        <th className="py-2 ps-4 text-start font-medium">{tx('المعرّف', 'ID')}</th>
                        <th className="py-2 text-start font-medium">{tx('النوع', 'Type')}</th>
                        <th className="py-2 text-start font-medium">{tx('المصدر ← الهدف', 'Source → Target')}</th>
                        <th className="py-2 pe-4 text-start font-medium">{tx('الحجم', 'Size')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rebalancePlan.proposedMoves.slice(0, 50).map((mv) => (
                        <tr key={`${mv.entityType}-${mv.recordId}`} className="border-b border-[#F5F7FA]">
                          <td className="py-2 ps-4 font-mono text-[11px] text-[#0D1117]">
                            {mv.recordId.slice(0, 16)}…
                          </td>
                          <td className="py-2 text-[#525D6A]">{mv.entityType}</td>
                          <td className="py-2 font-mono text-[11px]" dir="ltr">
                            <span className="text-[#687382]">{mv.sourceShardId}</span>
                            <span className="mx-1.5 text-[#94A3B8]">→</span>
                            <span className="font-semibold text-[#1D63ED]">{mv.targetShardId}</span>
                          </td>
                          <td className="py-2 pe-4 tabular-nums text-[#525D6A]">
                            {formatBytes(mv.sizeBytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
            {tx(
              'اختر مجموعة البيانات واضغط «إنشاء خطة تجريبية» لمحاكاة التوازن بين العقد دون أي تأثير فعلي على البيانات.',
              'Select a pool group and click "Create dry-run plan" to simulate rebalancing without affecting live data.'
            )}
          </div>
        )}
      </section>

      {/* Rebalance Jobs Table */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex items-center justify-between border-b border-[#EEF1F5] pb-3">
          <div>
            <h3 className="text-[14px] font-bold text-[#0D1117]">
              {tx('سجل مهام إعادة التوزيع (Rebalance Jobs)', 'Rebalance Jobs History')}
            </h3>
            <p className="text-[11.5px] text-[#687382]">
              {tx(
                'يمكن التراجع عن مؤشرات السجلات للمهام المكتملة التي لا تزال قابلة للاستعادة.',
                'Completed jobs that are still recoverable can have their registry pointers rolled back.'
              )}
            </p>
          </div>
          <span className="rounded bg-[#F5F7FA] px-2 py-0.5 text-[11px] font-semibold text-[#525D6A] tabular-nums">
            {tx(`${rebalanceJobs.length} مهمة`, `${rebalanceJobs.length} jobs`)}
          </span>
        </div>

        {confirmRollbackJob && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F4D9A6] bg-[#FFF5E8] p-3.5 text-[12px]">
            <div className="flex items-start gap-2 text-[#7A4B00]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-bold">
                  {tx(
                    `تأكيد التراجع عن المهمة ${confirmRollbackJob.jobId.slice(0, 10)}…`,
                    `Confirm rollback for job ${confirmRollbackJob.jobId.slice(0, 10)}…`
                  )}
                </p>
                <p className="mt-0.5">
                  {tx(
                    `سيتم إعادة جميع مؤشرات السجلات المحوّلة (${confirmRollbackJob.switchedItems}) في Shard Registry إلى العقد المصدرية الأصلية.`,
                    `All switched registry pointers (${confirmRollbackJob.switchedItems}) will be reverted to their original source shards.`
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmRollbackJob(null)}
                className="rounded-lg border border-[#E4C99A] bg-white px-3 py-1.5 font-semibold text-[#525D6A] hover:bg-[#FAFBFD]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={rollingBackJobId === confirmRollbackJob.jobId}
                onClick={() => {
                  const id = confirmRollbackJob.jobId;
                  setConfirmRollbackJob(null);
                  onRollbackJob(id);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#B45309] px-3 py-1.5 font-semibold text-white hover:bg-[#92400E] disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {tx('تنفيذ التراجع', 'Run rollback')}
              </button>
            </div>
          </div>
        )}

        {rebalanceJobs.length > 0 ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[700px] text-start text-[12px]">
              <thead>
                <tr className="border-b border-[#EEF1F5] text-[#687382]">
                  <th className="py-2 ps-2 text-start font-medium">{tx('المهمة', 'Job')}</th>
                  <th className="py-2 text-start font-medium">{tx('المجموعة', 'Pool')}</th>
                  <th className="py-2 text-start font-medium">{tx('الحالة', 'Status')}</th>
                  <th className="py-2 text-start font-medium">
                    {tx('التقدم (منقول / متحقق / مُحوَّل)', 'Progress (copied / verified / switched)')}
                  </th>
                  <th className="py-2 text-start font-medium">{tx('وقت البدء', 'Started at')}</th>
                  <th className="py-2 pe-2 text-start font-medium">{tx('إجراء', 'Action')}</th>
                </tr>
              </thead>
              <tbody>
                {rebalanceJobs.map((job) => {
                  const meta = JOB_STATUS_META[job.status];
                  const poolMeta = POOL_GROUP_META[job.poolGroup];
                  const pct = job.totalItems > 0 ? Math.round((job.switchedItems / job.totalItems) * 100) : 0;
                  return (
                    <tr key={job.jobId} className="border-b border-[#F5F7FA] last:border-b-0">
                      <td className="py-2.5 ps-2 font-mono text-[11px] font-semibold text-[#0D1117]">
                        {job.jobId.slice(0, 12)}…
                      </td>
                      <td className="py-2.5 text-[#525D6A]">
                        {poolMeta ? (isEn ? poolMeta.shortLabelEn : poolMeta.shortLabel) : job.poolGroup}
                      </td>
                      <td className="py-2.5">
                        <span className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold ${meta.className}`}>
                          {isEn ? meta.labelEn : meta.label}
                        </span>
                      </td>
                      <td className="py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[#EEF1F5]">
                            <div
                              className={`h-full rounded-full ${
                                job.status === 'failed'
                                  ? 'bg-[#B42318]'
                                  : job.status === 'rolled_back'
                                    ? 'bg-[#D97706]'
                                    : 'bg-[#1D63ED]'
                              }`}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                          <span className="text-[11px] text-[#525D6A] tabular-nums">
                            {job.copiedItems}/{job.verifiedItems}/{job.switchedItems} {tx('من', 'of')} {job.totalItems}
                          </span>
                        </div>
                        {job.lastError && (
                          <p className="mt-1 max-w-[260px] truncate text-[10.5px] text-[#B42318]">
                            {job.lastError}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 text-[11.5px] text-[#687382]">
                        {formatDateTime(job.startedAt)}
                      </td>
                      <td className="py-2.5 pe-2">
                        {job.canRollback ? (
                          <button
                            type="button"
                            disabled={rollingBackJobId === job.jobId}
                            onClick={() => setConfirmRollbackJob(job)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#F4D9A6] bg-[#FFF5E8] px-2 py-1 text-[11px] font-semibold text-[#9A5800] hover:bg-[#FEECC8] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            {tx('تراجع', 'Rollback')}
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#94A3B8]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="mt-3 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
            {tx(
              'لا توجد مهام إعادة توزيع مسجّلة في هذه الجلسة بعد.',
              'No rebalance jobs recorded in this session yet.'
            )}
          </div>
        )}
      </section>
    </div>
  );
}
