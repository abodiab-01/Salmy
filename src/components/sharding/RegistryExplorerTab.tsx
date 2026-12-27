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
      setError(err instanceof ApiError ? err.message : 'تعذر جلب سجل مواقع البيانات.');
    } finally {
      setLoading(false);
    }
  }, [authToken, poolFilter, statusFilter, shardFilter, debouncedSearch, pageSize, page]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const handleCopy = async (text: string, label = 'المعرّف') => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(text);
      window.setTimeout(() => setCopiedId((prev) => (prev === text ? null : prev)), 1600);
      onToast(`تم نسخ ${label}.`);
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
                مستكشف سجل مواقع البيانات (Shard Registry)
              </h3>
              <span className="rounded bg-[#F5F7FA] px-1.5 py-0.5 text-[11px] font-semibold text-[#525D6A] tabular-nums">
                {total.toLocaleString('en-US')} سجل
              </span>
            </div>
            <p className="text-[11.5px] text-[#687382]">
              استعلام مباشر مع تصفية حسب المجموعة والحالة والعقدة المالكة ومراجعة النسخ الاحتياطية لكل سجل.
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
          تحديث
        </button>
      </div>

      {/* Filters */}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-[300px]">
          <Search className="pointer-events-none absolute right-2.5 top-2.5 h-3.5 w-3.5 text-[#687382]" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="بحث بالـ UUID أو النوع أو العقدة..."
            className="w-full rounded-lg border border-[#E4E8EE] bg-white py-1.5 pr-8 pl-2.5 text-[12px] text-[#0D1117]"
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
          <option value="all">جميع النطاقات</option>
          <option value="site_data">بيانات الموقع (site_data)</option>
          <option value="site_media">وسائط الموقع (site_media)</option>
          <option value="panel_data">لوحة التحكم (panel_data)</option>
          <option value="panel_media">مرفقات اللوحة (panel_media)</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1.5 text-[12px] text-[#0D1117]"
        >
          <option value="all">جميع الحالات</option>
          <option value="active">نشط</option>
          <option value="migrating">قيد النقل</option>
          <option value="deleted">محذوف</option>
          <option value="tombstoned">موسوم للإزالة</option>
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
            <option value="all">جميع العقد</option>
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
          <option value={25}>25 / صفحة</option>
          <option value={50}>50 / صفحة</option>
          <option value={100}>100 / صفحة</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={resetFilters}
            className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[#1D63ED] hover:bg-[#EEF4FF]"
          >
            مسح التصفية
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
        <table className="w-full min-w-[760px] text-right text-[12px]">
          <thead>
            <tr className="border-b border-[#EEF1F5] text-[#687382]">
              <th className="py-2 pr-2 font-medium">المعرّف (UUID)</th>
              <th className="py-2 font-medium">النوع</th>
              <th className="py-2 font-medium">المجموعة</th>
              <th className="py-2 font-medium">العقدة المالكة</th>
              <th className="py-2 font-medium">الحجم</th>
              <th className="py-2 font-medium">الإصدار</th>
              <th className="py-2 font-medium">الحالة</th>
              <th className="py-2 pl-2 font-medium">تفاصيل</th>
            </tr>
          </thead>
          <tbody>
            {items.map((entry) => {
              const st = REGISTRY_STATUS_META[entry.status] ?? {
                label: entry.status,
                className: 'bg-[#F5F7FA] text-[#525D6A] border-[#E4E8EE]',
              };
              return (
                <tr
                  key={`${entry.poolGroup}-${entry.entityType}-${entry.recordId}`}
                  className="border-b border-[#F5F7FA] transition hover:bg-[#F8FAFC]"
                >
                  <td className="py-2.5 pr-2">
                    <button
                      type="button"
                      onClick={() => void handleCopy(entry.recordId)}
                      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#0D1117] hover:text-[#1D63ED]"
                      title="نسخ المعرّف بالكامل"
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
                    {POOL_GROUP_META[entry.poolGroup]?.shortLabel ?? entry.poolGroup}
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
                      {st.label}
                    </span>
                  </td>
                  <td className="py-2.5 pl-2">
                    <button
                      type="button"
                      onClick={() => setSelectedEntry(entry)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E4E8EE] bg-white px-2 py-1 text-[11px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <Eye className="h-3 w-3" />
                      عرض
                    </button>
                  </td>
                </tr>
              );
            })}

            {loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[#687382]">
                  جاري تحميل سجلات المواقع...
                </td>
              </tr>
            )}

            {!loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[#687382]">
                  {hasActiveFilters
                    ? 'لا توجد نتائج مطابقة لشروط التصفية الحالية.'
                    : 'لا توجد سجلات موزعة مسجلة بعد — عند تفعيل روابط Shards ستظهر مواقع جميع السجلات هنا لحظياً.'}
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
            عرض {rangeStart.toLocaleString('en-US')}–{rangeEnd.toLocaleString('en-US')} من أصل{' '}
            {total.toLocaleString('en-US')} سجل
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page === 0 || loading}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E4E8EE] bg-white px-2.5 py-1 text-[12px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA] disabled:opacity-40"
            >
              <ChevronRight className="h-3.5 w-3.5" />
              السابق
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
              التالي
              <ChevronLeft className="h-3.5 w-3.5" />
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
              <h4 className="text-[14px] font-bold text-[#0D1117]">تفاصيل سجل الموقع</h4>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label="إغلاق"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-[12px]">
              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#687382]">المعرّف الكامل (recordId)</span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(selectedEntry.recordId, 'المعرّف')}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1D63ED]"
                  >
                    <Copy className="h-3 w-3" />
                    نسخ
                  </button>
                </div>
                <p className="mt-1 break-all font-mono text-[11.5px] font-semibold text-[#0D1117]" dir="ltr">
                  {selectedEntry.recordId}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">نوع الكيان</span>
                  <span className="font-mono font-semibold text-[#0D1117]">{selectedEntry.entityType}</span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">المجموعة</span>
                  <span className="font-semibold text-[#0D1117]">
                    {POOL_GROUP_META[selectedEntry.poolGroup]?.label ?? selectedEntry.poolGroup}
                  </span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">العقدة المالكة</span>
                  <span className="font-mono font-semibold text-[#1D63ED]">{selectedEntry.shardId}</span>
                </div>
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-2.5">
                  <span className="block text-[10.5px] text-[#687382]">الحجم / الإصدار</span>
                  <span className="font-semibold text-[#0D1117] tabular-nums">
                    {formatBytes(selectedEntry.sizeBytes)} · v{selectedEntry.version} (schema v{selectedEntry.schemaVersion})
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <span className="block text-[10.5px] text-[#687382]">مسار الموقع (locationUri)</span>
                <p className="mt-1 break-all font-mono text-[11px] text-[#0D1117]" dir="ltr">
                  {selectedEntry.locationUri}
                </p>
              </div>

              {selectedEntry.contentHash && (
                <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                  <span className="block text-[10.5px] text-[#687382]">بصمة المحتوى (SHA-256)</span>
                  <p className="mt-1 break-all font-mono text-[11px] text-[#0D1117]" dir="ltr">
                    {selectedEntry.contentHash}
                  </p>
                </div>
              )}

              <div className="rounded-lg border border-[#EEF1F5] bg-[#F8FAFC] p-3">
                <span className="block text-[10.5px] text-[#687382]">النسخ الاحتياطية (replicaShards)</span>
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
                    <span className="text-[#687382]">لا توجد نسخ مسجّلة</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap justify-between gap-2 pt-1 text-[11px] text-[#687382]">
                <span>الإنشاء: {formatDateTime(selectedEntry.createdAt)}</span>
                <span>آخر تحديث: {formatDateTime(selectedEntry.updatedAt)}</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
