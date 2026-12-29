import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  History,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import {
  ApiError,
  ShardingMigrationHistoryNode,
  ShardingSchemaReport,
  fetchAdminShardingMigrations,
} from '../../lib/api';
import { tx as txGlobal, useLanguage } from '../../lib/i18n';
import {
  POOL_GROUP_META,
  SCHEMA_ACTION_META,
  SCHEMA_CATEGORY_LABEL,
  formatDateTime,
  formatTime,
} from './shardingHelpers';

interface SchemaMigrationsTabProps {
  authToken: string;
  schemaReport: ShardingSchemaReport | null;
  inspecting: boolean;
  onRunInspect: (applyMissing: boolean) => void;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

export function SchemaMigrationsTab({
  authToken,
  schemaReport,
  inspecting,
  onRunInspect,
  onToast,
}: SchemaMigrationsTabProps) {
  const { isEn, tx } = useLanguage();
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [showOnlyIssues, setShowOnlyIssues] = useState(false);
  const [expandedNodes, setExpandedNodes] = useState<Record<string, boolean>>({});

  const [migrations, setMigrations] = useState<ShardingMigrationHistoryNode[]>([]);
  const [migrationsLoading, setMigrationsLoading] = useState(false);
  const [migrationsLoaded, setMigrationsLoaded] = useState(false);
  const [migrationsError, setMigrationsError] = useState('');

  const loadMigrations = useCallback(async () => {
    setMigrationsLoading(true);
    setMigrationsError('');
    try {
      const res = await fetchAdminShardingMigrations(authToken);
      setMigrations(res.nodes);
      setMigrationsLoaded(true);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : txGlobal('تعذر جلب سجل الترحيلات البنيوية.', 'Could not load schema migration history.');
      setMigrationsError(msg);
      onToast(msg, 'err');
    } finally {
      setMigrationsLoading(false);
    }
  }, [authToken, onToast]);

  useEffect(() => {
    if (!migrationsLoaded) {
      void loadMigrations();
    }
  }, [migrationsLoaded, loadMigrations]);

  const toggleNodeExpand = (nodeId: string) => {
    setExpandedNodes((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  };

  const filteredReportNodes = (schemaReport?.nodes ?? []).filter((n) => {
    if (!showOnlyIssues) return true;
    return !n.reachable || Boolean(n.error) || n.missingItems.length > 0 || n.warnings.length > 0;
  });

  const totalMigrationsCount = migrations.reduce((sum, n) => sum + n.migrations.length, 0);

  return (
    <div className="space-y-5">
      {/* Action & Summary Card */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF1F5] pb-3.5">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF4FF] text-[#1D63ED]">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <h3 className="text-[14px] font-bold text-[#0D1117]">
                {tx('فحص بنية قواعد البيانات (Schema Inspector)', 'Database Schema Inspector')}
              </h3>
            </div>
            <p className="mt-1 text-[12px] text-[#525D6A]">
              {tx(
                'يقارن جداول البيانات الافتراضية والفهارس المطلوبة عبر جميع عقد PostgreSQL بدون حذف أو تعديل أي أعمدة قائمة.',
                'Compares required tables and indexes across all PostgreSQL nodes without dropping or altering existing columns.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={inspecting}
              onClick={() => onRunInspect(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${inspecting ? 'animate-spin' : ''}`} />
              {tx('فحص تجريبي (Dry-Run)', 'Dry-run inspect')}
            </button>
            <button
              type="button"
              disabled={inspecting}
              onClick={() => setConfirmApplyOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white transition hover:bg-[#1652C9] disabled:opacity-50"
            >
              <Wrench className="h-3.5 w-3.5" />
              {tx('إنشاء العناصر المفقودة فقط', 'Create missing items only')}
            </button>
          </div>
        </div>

        {/* Inline Safe Confirmation Banner */}
        {confirmApplyOpen && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C8DAFC] bg-[#EEF4FF] p-3.5">
            <div className="flex items-start gap-2.5 text-[12px] text-[#0D1117]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#1D63ED]" />
              <div>
                <p className="font-bold">
                  {tx('تأكيد إنشاء الجداول والفهارس المفقودة', 'Confirm creating missing tables & indexes')}
                </p>
                <p className="mt-0.5 text-[#525D6A]">
                  {isEn ? (
                    <>
                      Only safe additive operations (<span className="font-mono">CREATE IF NOT EXISTS</span>) will run on PostgreSQL nodes without deleting or modifying existing data.
                    </>
                  ) : (
                    <>
                      سيتم تنفيذ عمليات إضافية آمنة فقط (<span className="font-mono">CREATE IF NOT EXISTS</span>) على عقد PostgreSQL دون حذف أو تغيير أي بيانات حالية.
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmApplyOpen(false)}
                className="rounded-lg border border-[#DCE2EA] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#525D6A] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={inspecting}
                onClick={() => {
                  setConfirmApplyOpen(false);
                  onRunInspect(true);
                }}
                className="rounded-lg bg-[#1D63ED] px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-50"
              >
                {tx('تنفيذ التحديث الآمن', 'Run safe update')}
              </button>
            </div>
          </div>
        )}

        {/* Latest Inspection Report */}
        {schemaReport ? (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('نوع الفحص', 'Inspection mode')}</span>
                <p className="mt-0.5 text-[12.5px] font-bold text-[#0D1117]">
                  {schemaReport.mode === 'apply_missing'
                    ? tx('تحديث إضافي آمن', 'Safe additive apply')
                    : tx('فحص تجريبي', 'Dry-run')}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('عناصر مفقودة', 'Missing items')}</span>
                <p
                  className={`mt-0.5 text-[16px] font-bold tabular-nums ${
                    schemaReport.totalMissing > 0 ? 'text-[#9A5800]' : 'text-[#17693E]'
                  }`}
                >
                  {schemaReport.totalMissing}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('عناصر مُنشأة', 'Created items')}</span>
                <p className="mt-0.5 text-[16px] font-bold text-[#1D63ED] tabular-nums">
                  {schemaReport.totalCreated}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('تحذيرات', 'Warnings')}</span>
                <p
                  className={`mt-0.5 text-[16px] font-bold tabular-nums ${
                    schemaReport.totalWarnings > 0 ? 'text-[#9A5800]' : 'text-[#17693E]'
                  }`}
                >
                  {schemaReport.totalWarnings}
                </p>
              </div>
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                <span className="text-[10.5px] text-[#687382]">{tx('وقت التنفيذ', 'Finished at')}</span>
                <p className="mt-0.5 text-[12.5px] font-bold text-[#0D1117]">
                  {formatTime(schemaReport.finishedAt)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#687382]">
              <span>
                {tx('الإصدار المستهدف:', 'Target version:')}{' '}
                <strong className="font-mono text-[#0D1117]">v{schemaReport.targetSchemaVersion}</strong> ·{' '}
                {tx('التطبيق:', 'App:')}{' '}
                <strong className="font-mono text-[#0D1117]">{schemaReport.appVersion}</strong>
              </span>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[#525D6A]">
                <input
                  type="checkbox"
                  checked={showOnlyIssues}
                  onChange={(e) => setShowOnlyIssues(e.target.checked)}
                  className="rounded border-[#CBD5E1] text-[#1D63ED]"
                />
                {tx('إظهار العقد التي تحتوي ملاحظات فقط', 'Show nodes with issues only')}
              </label>
            </div>

            <div className="space-y-2.5">
              {filteredReportNodes.map((n) => {
                const hasDetails = n.missingItems.length > 0 || n.warnings.length > 0 || Boolean(n.error);
                const isExpanded = expandedNodes[n.nodeId] ?? hasDetails;
                const poolMeta = POOL_GROUP_META[n.poolGroup];
                return (
                  <div
                    key={n.nodeId}
                    className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-[#FCFDFE]"
                  >
                    <button
                      type="button"
                      onClick={() => toggleNodeExpand(n.nodeId)}
                      className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-start transition hover:bg-[#F5F7FA]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Database className="h-4 w-4 text-[#525D6A]" />
                        <span className="font-mono text-[13px] font-bold text-[#0D1117]">{n.envKey}</span>
                        <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 text-[10.5px] font-medium text-[#525D6A]">
                          {isEn ? poolMeta.shortLabelEn : poolMeta.shortLabel}
                        </span>
                        <span className="font-mono text-[11px] text-[#687382]">
                          v{n.appliedVersion} / v{n.targetVersion}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {n.reachable ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#C6E3D0] bg-[#EEF6F0] px-2 py-0.5 text-[10.5px] font-semibold text-[#17693E]">
                            <CheckCircle2 className="h-3 w-3" />
                            {tx(`متصلة (${n.latencyMs}ms)`, `Connected (${n.latencyMs}ms)`)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#F5C7C2] bg-[#FFF2F0] px-2 py-0.5 text-[10.5px] font-semibold text-[#B42318]">
                            {tx('غير قابلة للوصول', 'Unreachable')}
                          </span>
                        )}
                        {n.missingItems.length > 0 && (
                          <span className="rounded-md border border-[#F4D9A6] bg-[#FFF5E8] px-2 py-0.5 text-[10.5px] font-semibold text-[#9A5800] tabular-nums">
                            {tx(`${n.missingItems.length} عنصر`, `${n.missingItems.length} items`)}
                          </span>
                        )}
                        {n.warnings.length > 0 && (
                          <span className="rounded-md border border-[#F4D9A6] bg-[#FFF5E8] px-2 py-0.5 text-[10.5px] font-semibold text-[#9A5800] tabular-nums">
                            {tx(`${n.warnings.length} تحذير`, `${n.warnings.length} warnings`)}
                          </span>
                        )}
                        {isExpanded ? (
                          <ChevronUp className="h-4 w-4 text-[#687382]" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-[#687382]" />
                        )}
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="space-y-3 border-t border-[#EEF1F5] bg-white px-4 py-3">
                        {n.error && (
                          <div className="rounded-lg border border-[#F5C7C2] bg-[#FFF2F0] px-3 py-2 text-[11.5px] text-[#B42318]">
                            {n.error}
                          </div>
                        )}

                        {n.warnings.length > 0 && (
                          <div className="space-y-1 rounded-lg border border-[#F4D9A6] bg-[#FFFDF7] px-3 py-2 text-[11.5px] text-[#9A5800]">
                            {n.warnings.map((w, idx) => (
                              <p key={idx}>• {w}</p>
                            ))}
                          </div>
                        )}

                        {n.missingItems.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-[520px] text-start text-[11.5px]">
                              <thead>
                                <tr className="border-b border-[#EEF1F5] text-[#687382]">
                                  <th className="py-1.5 text-start font-medium">{tx('النوع', 'Type')}</th>
                                  <th className="py-1.5 text-start font-medium">{tx('الجدول', 'Table')}</th>
                                  <th className="py-1.5 text-start font-medium">{tx('العنصر', 'Item')}</th>
                                  <th className="py-1.5 text-start font-medium">{tx('الحالة', 'Status')}</th>
                                  <th className="py-1.5 text-start font-medium">{tx('التفاصيل', 'Details')}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {n.missingItems.map((item, idx) => {
                                  const act = SCHEMA_ACTION_META[item.action] ?? {
                                    label: item.action,
                                    labelEn: item.action,
                                    className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
                                  };
                                  const cat = SCHEMA_CATEGORY_LABEL[item.category];
                                  return (
                                    <tr key={`${item.tableName}-${item.name}-${idx}`} className="border-b border-[#F5F7FA]">
                                      <td className="py-1.5 text-[#525D6A]">
                                        {cat ? (isEn ? cat.en : cat.ar) : item.category}
                                      </td>
                                      <td className="py-1.5 font-mono text-[#0D1117]">{item.tableName}</td>
                                      <td className="py-1.5 font-mono font-semibold text-[#1D63ED]">
                                        {item.name}
                                      </td>
                                      <td className="py-1.5">
                                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${act.className}`}>
                                          {isEn ? act.labelEn : act.label}
                                        </span>
                                      </td>
                                      <td className="py-1.5 text-[#525D6A]">{item.detail}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {!n.error && n.warnings.length === 0 && n.missingItems.length === 0 && (
                          <p className="text-[12px] text-[#17693E]">
                            {tx(
                              'البنية متوافقة بالكامل ولا توجد جداول أو فهارس مفقودة.',
                              'Schema matches completely with no missing tables or indexes.'
                            )}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {filteredReportNodes.length === 0 && (
                <div className="rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
                  {showOnlyIssues
                    ? tx(
                        'جميع العقد المفحوصة سليمة ولا تحتوي على أي ملاحظات.',
                        'All inspected nodes are healthy with no warnings or issues.'
                      )
                    : tx(
                        'لا توجد عقد PostgreSQL مشمولة في التقرير.',
                        'No PostgreSQL nodes are included in this report.'
                      )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-8 text-center text-[12.5px] text-[#687382]">
            {tx(
              'لم يتم تشغيل فحص البنية في هذه الجلسة بعد. اضغط على «فحص تجريبي (Dry-Run)» لمعاينة حالة الجداول والفهارس بأمان.',
              'Schema inspection has not run in this session yet. Click "Dry-run inspect" to safely preview table and index status.'
            )}
          </div>
        )}
      </section>

      {/* Migration History Section */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF1F5] pb-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F7FA] text-[#0D1117]">
              <History className="h-4 w-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-[14px] font-bold text-[#0D1117]">
                  {tx('سجل الترحيلات البنيوية (schema_migrations)', 'Schema Migrations Log (schema_migrations)')}
                </h3>
                <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 text-[11px] font-semibold text-[#525D6A] tabular-nums">
                  {tx(`${totalMigrationsCount} ترحيل`, `${totalMigrationsCount} migrations`)}
                </span>
              </div>
              <p className="text-[11.5px] text-[#687382]">
                {tx(
                  'يعرض آخر الترحيلات المسجّلة فعلياً داخل كل قاعدة PostgreSQL مع بصمة التحقق وملاحظة التراجع.',
                  'Displays the latest migrations recorded inside each PostgreSQL database along with checksums and rollback notes.'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={migrationsLoading}
            onClick={() => void loadMigrations()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${migrationsLoading ? 'animate-spin' : ''}`} />
            {tx('تحديث السجل', 'Refresh log')}
          </button>
        </div>

        {migrationsError && (
          <div className="mt-3 rounded-lg border border-[#F5C7C2] bg-[#FFF2F0] px-3 py-2 text-[12px] text-[#B42318]">
            {migrationsError}
          </div>
        )}

        <div className="mt-3 space-y-3">
          {migrationsLoading && migrations.length === 0 ? (
            <div className="rounded-lg bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
              {tx('جاري جلب سجل الترحيلات من عقد PostgreSQL...', 'Loading migration history from PostgreSQL nodes...')}
            </div>
          ) : migrations.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#D7DEE8] bg-[#F8FAFC] p-6 text-center text-[12px] text-[#687382]">
              {tx(
                'لا توجد عقد PostgreSQL متاحة حالياً لقراءة سجل الترحيلات.',
                'No PostgreSQL nodes are currently available to read migration history.'
              )}
            </div>
          ) : (
            migrations.map((node) => (
              <div key={node.nodeId} className="overflow-hidden rounded-xl border border-[#E4E8EE]">
                <div className="flex items-center justify-between bg-[#F8FAFC] px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12.5px] font-bold text-[#0D1117]">{node.envKey}</span>
                    <span className="text-[11px] text-[#687382]">
                      {isEn ? POOL_GROUP_META[node.poolGroup].shortLabelEn : POOL_GROUP_META[node.poolGroup].shortLabel}
                    </span>
                  </div>
                  <span className="text-[11px] font-medium text-[#525D6A] tabular-nums">
                    {tx(`${node.migrations.length} سجل`, `${node.migrations.length} records`)}
                  </span>
                </div>
                {node.migrations.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-start text-[11.5px]">
                      <thead>
                        <tr className="border-b border-[#EEF1F5] text-[#687382]">
                          <th className="py-2 ps-4 text-start font-medium">{tx('المعرّف', 'ID')}</th>
                          <th className="py-2 text-start font-medium">{tx('الإصدار', 'Version')}</th>
                          <th className="py-2 text-start font-medium">{tx('الوصف', 'Description')}</th>
                          <th className="py-2 text-start font-medium">{tx('البصمة', 'Checksum')}</th>
                          <th className="py-2 pe-4 text-start font-medium">{tx('تاريخ التطبيق', 'Applied at')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {node.migrations.map((m) => (
                          <tr key={m.id} className="border-b border-[#F5F7FA] last:border-b-0">
                            <td className="py-2 ps-4 font-mono font-semibold text-[#0D1117]">{m.id}</td>
                            <td className="py-2 font-mono text-[#1D63ED] tabular-nums">v{m.version}</td>
                            <td className="py-2 text-[#525D6A]">
                              <p>{m.description}</p>
                              {m.rollbackNote && (
                                <p className="mt-0.5 text-[10.5px] text-[#687382]">
                                  {tx('التراجع:', 'Rollback:')} {m.rollbackNote}
                                </p>
                              )}
                            </td>
                            <td className="py-2 font-mono text-[10.5px] text-[#687382]">{m.checksum}</td>
                            <td className="py-2 pe-4 text-[#687382]">{formatDateTime(m.appliedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="px-4 py-3 text-[11.5px] text-[#687382]">
                    {isEn ? (
                      <>
                        No recorded migrations on this node yet (or <span className="font-mono">schema_migrations</span> has not been created yet).
                      </>
                    ) : (
                      <>
                        لم يتم تطبيق ترحيلات مسجّلة على هذه العقدة بعد (أو جدول <span className="font-mono">schema_migrations</span> غير منشأ بعد).
                      </>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
