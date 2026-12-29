import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  ApiError,
  ShardingRegistryEntry,
  fetchAdminShardRegistry,
} from '../../lib/api';
import { tx as txGlobal, useLanguage } from '../../lib/i18n';
import {
  POOL_GROUP_META,
  REGISTRY_STATUS_META,
  copyToClipboard,
  formatBytes,
  formatDateTime,
} from './shardingHelpers';

interface RegistryExplorerTabProps {
  authToken: string;
  availableNodeIds: string[];
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

export function RegistryExplorerTab({
  authToken,
  availableNodeIds,
  onToast,
}: RegistryExplorerTabProps) {
  const { isEn, tx } = useLanguage();
  const [poolFilter, setPoolFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [shardFilter, setShardFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);

  const [items, setItems] = useState<ShardingRegistryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedEntry, setSelectedEntry] = useState<ShardingRegistryEntry | null>(null);

  // Debounce search input & reset to page 0 on change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchAdminShardRegistry(authToken, {
        poolGroup: poolFilter,
        status: statusFilter,
        shardId: shardFilter,
        search: debouncedSearch || undefined,
        limit: pageSize,
        offset: page * pageSize,
      });
      setItems(data.items);
      setTotal(data.total);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : txGlobal('تعذر جلب سجل مواقع البيانات.', 'Could not load shard registry entries.')
      );
    } finally {
      setLoading(false);
    }
  }, [authToken, poolFilter, statusFilter, shardFilter, debouncedSearch, pageSize, page]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleCopy = async (text: string, label?: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(text);
      window.setTimeout(() => setCopiedId((prev) => (prev === text ? null : prev)), 1600);
      const fallback = tx('المعرّف', 'ID');
      onToast(tx(`تم نسخ ${label ?? fallback}.`, `${label ?? fallback} copied.`));
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = Math.min(total, (page + 1) * pageSize);

  const hasActiveFilters =
    poolFilter !== 'all' ||
    statusFilter !== 'all' ||
    shardFilter !== 'all' ||
    searchInput.trim() !== '';

  const resetFilters = () => {
    setPoolFilter('all');
    setStatusFilter('all');
    setShardFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setPage(0);
  };

  return (
    <section className="rounded-xl border border-[#E4E8EE] bg-white p-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF1F5] pb-3.5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF4FF] text-[#1D63ED]">
            <Activity className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-[14px] font-bold text-[#0D1117]">
                {tx('مستكشف سجل مواقع البيانات (Shard Registry)', 'Shard Registry Explorer')}
              </h3>
              <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 text-[11px] font-semibold text-[#525D6A] tabular-nums">
                {total.toLocaleString('en-US')} {tx('سجل', 'entries')}
              </span>
            </div>
            <p className="text-[11.5px] text-[#687382]">
              {tx(
                'استعلام مباشر مع تصفية حسب المجموعة والحالة والعقدة المالكة ومراجعة النسخ الاحتياطية لكل سجل.',
                'Live query with filtering by pool group, status, and owner shard, plus replica inspection for each record.'
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadEntries()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E8EE] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#0D1117] transition hover:bg-[#F5F7FA] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          {tx('تحديث', 'Refresh')}
        </button>
      </div>

      {/* Filters */}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] max-w-[300px] flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-2.5 h-3.5 w-3.5 text-[#687382]" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={tx('بحث بالـ UUID أو النوع أو العقدة...', 'Search by UUID, entity type, or shard...')}
            className="w-full rounded-lg border border-[#E4E8EE] bg-white py-1.5 pe-2.5 ps-8 text-[12px] text-[#0D1117]"
          />
        </div>

        <select
          value={poolFilter}
          onChange={(e) => {
            setPoolFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
        >
          <option value="all">{tx('جميع النطاقات', 'All scopes')}</option>
          <option value="site_data">{tx('بيانات الموقع (site_data)', 'Site data (site_data)')}</option>
          <option value="site_media">{tx('وسائط الموقع (site_media)', 'Site media (site_media)')}</option>
          <option value="panel_data">{tx('لوحة التحكم (panel_data)', 'Panel data (panel_data)')}</option>
          <option value="panel_media">{tx('مرفقات اللوحة (panel_media)', 'Panel media (panel_media)')}</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
        >
          <option value="all">{tx('جميع الحالات', 'All statuses')}</option>
          <option value="active">{tx('نشط', 'Active')}</option>
          <option value="migrating">{tx('قيد النقل', 'Migrating')}</option>
          <option value="deleted">{tx('محذوف', 'Deleted')}</option>
          <option value="tombstoned">{tx('موسوم للإزالة', 'Tombstoned')}</option>
        </select>

        {availableNodeIds.length > 0 && (
          <select
            value={shardFilter}
            onChange={(e) => {
              setShardFilter(e.target.value);
              setPage(0);
            }}
            className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-[#0D1117]"
          >
            <option value="all">{tx('جميع العقد', 'All nodes')}</option>
            {availableNodeIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        )}

        <select
          value={pageSize}
          onChange={(e) => {
            setPageSize(Number(e.target.value));
            setPage(0);
          }}
          className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
        >
          <option value={25}>{tx('25 / صفحة', '25 / page')}</option>
          <option value={50}>{tx('50 / صفحة', '50 / page')}</option>
          <option value={100}>{tx('100 / صفحة', '100 / page')}</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[#1D63ED] hover:bg-[#EEF4FF]"
          >
            {tx('مسح التصفية', 'Clear filters')}
          </button>
        )}
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-[#F5C7C2] bg-[#FFF2F0] px-3 py-2 text-[12px] text-[#B42318]">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[760px] text-start text-[12px]">
          <thead>
            <tr className="border-b border-[#EEF1F5] text-[#687382]">
              <th className="py-2 ps-2 text-start font-medium">{tx('المعرّف (UUID)', 'ID (UUID)')}</th>
              <th className="py-2 text-start font-medium">{tx('النوع', 'Type')}</th>
              <th className="py-2 text-start font-medium">{tx('المجموعة', 'Pool')}</th>
              <th className="py-2 text-start font-medium">{tx('العقدة المالكة', 'Owner shard')}</th>
              <th className="py-2 text-start font-medium">{tx('الحجم', 'Size')}</th>
              <th className="py-2 text-start font-medium">{tx('الإصدار', 'Version')}</th>
              <th className="py-2 text-start font-medium">{tx('الحالة', 'Status')}</th>
              <th className="py-2 pe-2 text-start font-medium">{tx('تفاصيل', 'Details')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((entry) => {
              const st = REGISTRY_STATUS_META[entry.status] ?? {
                label: entry.status,
                labelEn: entry.status,
                className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
              };
              const poolMeta = POOL_GROUP_META[entry.poolGroup];
              return (
                <tr
                  key={`${entry.poolGroup}-${entry.entityType}-${entry.recordId}`}
                  className="border-b border-[#F5F7FA] transition hover:bg-[#F8FAFC]"
                >
                  <td className="py-2.5 ps-2">
                    <button
                      type="button"
                      onClick={() => void handleCopy(entry.recordId)}
                      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#0D1117] hover:text-[#1D63ED]"
                      title={tx('نسخ المعرّف بالكامل', 'Copy full ID')}
                    >
                      <span>{entry.recordId.length > 18 ? `${entry.recordId.slice(0, 18)}…` : entry.recordId}</span>
                      {copiedId === entry.recordId ? (
                        <Check className="h-3 w-3 text-[#17693E]" />
                      ) : (
                        <Copy className="h-3 w-3 text-[#94A3B8]" />
                      )}
                    </button>
                  </td>
                  <td className="py-2.5 text-[#525D6A]">{entry.entityType}</td>
                  <td className="py-2.5 text-[#525D6A]">
                    {poolMeta ? (isEn ? poolMeta.shortLabelEn : poolMeta.shortLabel) : entry.poolGroup}
                  </td>
                  <td className="py-2.5 font-mono text-[11px] font-semibold text-[#1D63ED]">
                    {entry.shardId}
                  </td>
                  <td className="py-2.5 tabular-nums text-[#525D6A]">{formatBytes(entry.sizeBytes)}</td>
                  <td className="py-2.5 font-mono text-[11px] tabular-nums text-[#525D6A]">
                    v{entry.version}
                  </td>
                  <td className="py-2.5">
                    <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${st.className}`}>
                      {isEn ? st.labelEn : st.label}
                    </span>
                  </td>
                  <td className="py-2.5 pe-2">
                    <button
                      type="button"
                      onClick={() => setSelectedEntry(entry)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 py-1 text-[11px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <Eye className="h-3 w-3" />
                      {tx('عرض', 'View')}
                    </button>
                  </td>
                </tr>
              );
            })}

            {loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[#687382]">
                  {tx('جاري تحميل سجلات المواقع...', 'Loading registry entries...')}
                </td>
              </tr>
            )}

            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[#687382]">
                  {hasActiveFilters
                    ? tx(
                        'لا توجد نتائج مطابقة لشروط التصفية الحالية.',
                        'No entries match the current filters.'
                      )
                    : tx(
                        'لا توجد سجلات موزعة مسجلة بعد — عند تفعيل روابط Shards ستظهر مواقع جميع السجلات هنا لحظياً.',
                        'No distributed entries recorded yet — once shards are active, all record locations will appear here live.'
                      )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      {total > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF1F5] pt-3 text-[12px] text-[#525D6A]">
          <span className="tabular-nums">
            {tx(
              `عرض ${rangeStart.toLocaleString('en-US')}–${rangeEnd.toLocaleString('en-US')} من أصل ${total.toLocaleString('en-US')} سجل`,
              `Showing ${rangeStart.toLocaleString('en-US')}–${rangeEnd.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} entries`
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page === 0 || loading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[12px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA] disabled:opacity-40"
            >
              {isEn ? <ChevronLeft className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              {tx('السابق', 'Previous')}
            </button>
            <span className="font-mono text-[11.5px] tabular-nums">
              {page + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page + 1 >= totalPages || loading}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[12px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA] disabled:opacity-40"
            >
              {tx('التالي', 'Next')}
              {isEn ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>
      )}

      {/* Entry Detail Modal */}
      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/55 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedEntry(null);
          }}
          role="dialog"
          aria-modal="true"
        >
          <div className="animate-modal-enter w-full max-w-[560px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#EEF1F5] px-5 py-3.5">
              <h4 className="text-[14px] font-bold text-[#0D1117]">
                {tx('تفاصيل سجل الموقع', 'Registry entry details')}
              </h4>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label={tx('إغلاق', 'Close')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-[12px]">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#687382]">{tx('المعرّف الكامل (recordId)', 'Full ID (recordId)')}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(selectedEntry.recordId, tx('المعرّف', 'ID'))}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1D63ED]"
                  >
                    <Copy className="h-3 w-3" />
                    {tx('نسخ', 'Copy')}
                  </button>
                </div>
                <p className="mt-1 break-all font-mono text-[11.5px] font-semibold text-[#0D1117]" dir="ltr">
                  {selectedEntry.recordId}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">{tx('نوع الكيان', 'Entity type')}</span>
                  <span className="font-mono font-semibold text-[#0D1117]">{selectedEntry.entityType}</span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">{tx('المجموعة', 'Pool group')}</span>
                  <span className="font-semibold text-[#0D1117]">
                    {POOL_GROUP_META[selectedEntry.poolGroup]
                      ? isEn
                        ? POOL_GROUP_META[selectedEntry.poolGroup].labelEn
                        : POOL_GROUP_META[selectedEntry.poolGroup].label
                      : selectedEntry.poolGroup}
                  </span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">{tx('العقدة المالكة', 'Owner shard')}</span>
                  <span className="font-mono font-semibold text-[#1D63ED]">{selectedEntry.shardId}</span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">{tx('الحجم / الإصدار', 'Size / Version')}</span>
                  <span className="font-semibold text-[#0D1117] tabular-nums">
                    {formatBytes(selectedEntry.sizeBytes)} · v{selectedEntry.version} (schema v{selectedEntry.schemaVersion})
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <span className="block text-[10.5px] text-[#687382]">{tx('مسار الموقع (locationUri)', 'Location URI')}</span>
                <p className="mt-1 break-all font-mono text-[11px] text-[#0D1117]" dir="ltr">
                  {selectedEntry.locationUri}
                </p>
              </div>

              {selectedEntry.contentHash && (
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                  <span className="block text-[10.5px] text-[#687382]">{tx('بصمة المحتوى (SHA-256)', 'Content hash (SHA-256)')}</span>
                  <p className="mt-1 break-all font-mono text-[11px] text-[#0D1117]" dir="ltr">
                    {selectedEntry.contentHash}
                  </p>
                </div>
              )}

              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <span className="block text-[10.5px] text-[#687382]">{tx('النسخ الاحتياطية (replicaShards)', 'Replica shards')}</span>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {selectedEntry.replicaShards.length > 0 ? (
                    selectedEntry.replicaShards.map((r) => (
                      <span
                        key={r}
                        className="rounded border border-[#C8DAFC] bg-[#EEF4FF] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[#1D63ED]"
                      >
                        {r}
                      </span>
                    ))
                  ) : (
                    <span className="text-[#687382]">{tx('لا توجد نسخ مسجّلة', 'No replicas recorded')}</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap justify-between gap-2 pt-1 text-[11px] text-[#687382]">
                <span>{tx('الإنشاء:', 'Created:')} {formatDateTime(selectedEntry.createdAt)}</span>
                <span>{tx('آخر تحديث:', 'Updated:')} {formatDateTime(selectedEntry.updatedAt)}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
