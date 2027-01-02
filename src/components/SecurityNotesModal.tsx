import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Eye,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {
  AdminTrashItem,
  AdminViewOnceItem,
  ApiError,
  clearAdminTrash,
  deleteAdminAttachment,
  deleteAdminTrashItem,
  fetchAdminTrash,
  fetchAdminViewOnceAttachments,
  fetchAttachmentBlob,
} from '../lib/api';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

interface SecurityNotesModalProps {
  isOpen: boolean;
  authToken: string;
  targetNumioNumber: string;
  targetDisplayName: string;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

type SecurityNotesTab = 'deleted' | 'viewOnce' | 'calls';
type ScopeFilter = 'all' | 'everyone' | 'me';
type ViewOnceFilter = 'all' | 'opened' | 'unopened' | 'deleted';
type CallFilter = 'all' | 'audio' | 'video' | 'missed';

interface DeletedAttachmentMeta {
  id?: string;
  kind?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number | null;
}

interface DeletedCallMeta {
  type?: string;
  status?: string;
  durationSec?: number;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '0:00';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function formatDateTime(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function DeletedAttachmentPreview({
  authToken,
  attachment,
}: {
  authToken: string;
  attachment: DeletedAttachmentMeta;
}) {
  const { tx } = useLanguage();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const isImage =
    attachment.kind === 'image' ||
    Boolean(attachment.mimeType?.toLowerCase().startsWith('image/'));
  const isAudio =
    attachment.kind === 'audio' ||
    Boolean(attachment.mimeType?.toLowerCase().startsWith('audio/'));
  const isVideo =
    attachment.kind === 'video' ||
    Boolean(attachment.mimeType?.toLowerCase().startsWith('video/'));

  useEffect(() => {
    if (!attachment.id) return;
    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setFailed(false);

    fetchAttachmentBlob(
      authToken,
      `/api/admin/attachments/${encodeURIComponent(attachment.id)}/preview`
    )
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [authToken, attachment.id]);

  const handleDownload = () => {
    if (!blobUrl) return;
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = attachment.name || 'attachment';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 dark:border-white/10 dark:bg-white/[0.04]">
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#475569] dark:text-[#CBD5E1]">
        <div className="flex min-w-0 items-center gap-1.5">
          {isImage ? (
            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
          ) : isAudio ? (
            <FileAudio className="h-3.5 w-3.5 shrink-0 text-[#047857]" aria-hidden="true" />
          ) : isVideo ? (
            <Video className="h-3.5 w-3.5 shrink-0 text-[#7C3AED]" aria-hidden="true" />
          ) : (
            <FileText className="h-3.5 w-3.5 shrink-0 text-[#64748B]" aria-hidden="true" />
          )}
          <span className="truncate font-medium">
            {attachment.name || tx('مرفق', 'Attachment')}
          </span>
          {attachment.sizeBytes ? (
            <span className="font-id shrink-0 text-[10.5px] text-[#94A3B8]">
              ({formatBytes(attachment.sizeBytes)})
            </span>
          ) : null}
        </div>

        {blobUrl && (
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-[#DCE2EA] bg-white px-2 text-[11px] font-medium text-[#334155] hover:bg-[#F1F5F9] dark:border-white/12 dark:bg-white/[0.06] dark:text-white dark:hover:bg-white/[0.1]"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>{tx('حفظ', 'Save')}</span>
          </button>
        )}
      </div>

      {loading && (
        <p className="mt-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          {tx('جاري تحميل المرفق...', 'Loading attachment...')}
        </p>
      )}

      {failed && (
        <p className="mt-2 text-[11px] text-[#B42318] dark:text-[#FCA5A5]">
          {tx('المرفق غير متوفر في التخزين.', 'Attachment is no longer available in storage.')}
        </p>
      )}

      {blobUrl && isImage && (
        <img
          src={blobUrl}
          alt={attachment.name || tx('صورة محذوفة', 'Deleted image')}
          className="mt-2 max-h-60 w-auto rounded-md border border-[#E2E8F0] object-contain dark:border-white/10"
        />
      )}

      {blobUrl && isVideo && (
        <video
          src={blobUrl}
          controls
          className="mt-2 max-h-60 w-full rounded-md border border-[#E2E8F0] bg-black dark:border-white/10"
        />
      )}

      {blobUrl && isAudio && (
        <audio src={blobUrl} controls className="mt-2 h-9 w-full" />
      )}
    </div>
  );
}

export function SecurityNotesModal({
  isOpen,
  authToken,
  targetNumioNumber,
  targetDisplayName,
  onClose,
  onNotify,
}: SecurityNotesModalProps) {
  const { locale, tx } = useLanguage();
  const [tab, setTab] = useState<SecurityNotesTab>('deleted');
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all');
  const [viewOnceFilter, setViewOnceFilter] = useState<ViewOnceFilter>('all');
  const [callFilter, setCallFilter] = useState<CallFilter>('all');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<AdminTrashItem[]>([]);
  const [viewOnceItems, setViewOnceItems] = useState<AdminViewOnceItem[]>([]);
  const [deletedCalls, setDeletedCalls] = useState<AdminTrashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingViewOnceId, setDeletingViewOnceId] = useState<string | null>(null);
  const [clearingCalls, setClearingCalls] = useState(false);
  const [confirmClearCalls, setConfirmClearCalls] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [trashRes, callsRes, viewOnceRes] = await Promise.all([
        fetchAdminTrash(authToken, {
          owner: targetNumioNumber,
          type: 'message',
        }),
        fetchAdminTrash(authToken, {
          owner: targetNumioNumber,
          type: 'call',
        }),
        fetchAdminViewOnceAttachments(authToken, targetNumioNumber),
      ]);
      setItems(trashRes.items);
      setDeletedCalls(callsRes.items);
      setViewOnceItems(viewOnceRes);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : txGlobal('تعذر تحميل الملاحظات الأمنية.', 'Could not load security notes.')
      );
    } finally {
      setLoading(false);
    }
  }, [authToken, targetNumioNumber]);

  useEffect(() => {
    if (!isOpen) return;
    setConfirmClearCalls(false);
    void loadAll();
  }, [isOpen, loadAll]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await deleteAdminTrashItem(authToken, id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      onNotify?.(tx('تم حذف الرسالة من الملاحظات الأمنية نهائياً.', 'Deleted note permanently removed.'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف العنصر.', 'Could not delete item.')
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteCallItem = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    try {
      await deleteAdminTrashItem(authToken, id);
      setDeletedCalls((prev) => prev.filter((item) => item.id !== id));
      onNotify?.(tx('تم حذف سجل المكالمة نهائياً.', 'Deleted call record removed.'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف سجل المكالمة.', 'Could not delete call record.')
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearDeletedCalls = async () => {
    if (clearingCalls || deletedCalls.length === 0) return;
    setClearingCalls(true);
    setError('');
    try {
      const { deletedCount } = await clearAdminTrash(authToken, {
        owner: targetNumioNumber,
        type: 'call',
      });
      setDeletedCalls([]);
      setConfirmClearCalls(false);
      onNotify?.(
        tx(
          `تم إفراغ سجل المكالمات والتسجيلات (${deletedCount}).`,
          `Calls and recordings log cleared (${deletedCount}).`
        )
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر إفراغ سجل المكالمات والتسجيلات.', 'Could not clear calls and recordings list.')
      );
    } finally {
      setClearingCalls(false);
    }
  };

  const handleDeleteViewOnce = async (id: string) => {
    if (deletingViewOnceId) return;
    setDeletingViewOnceId(id);
    try {
      await deleteAdminAttachment(authToken, id);
      setViewOnceItems((prev) => prev.filter((item) => item.id !== id));
      onNotify?.(tx('تم حذف المرفق نهائياً.', 'View-once attachment permanently deleted.'));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف المرفق.', 'Could not delete attachment.')
      );
    } finally {
      setDeletingViewOnceId(null);
    }
  };

  const counts = useMemo(() => {
    let everyone = 0;
    let me = 0;
    for (const item of items) {
      const scope = String(item.payload?.scope ?? 'me');
      if (scope === 'everyone') everyone += 1;
      else me += 1;
    }
    return { total: items.length, everyone, me };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      const scope = String(item.payload?.scope ?? 'me') === 'everyone' ? 'everyone' : 'me';
      if (scopeFilter !== 'all' && scope !== scopeFilter) return false;
      if (!q) return true;
      const body = String(item.payload?.body ?? '');
      const att = item.payload?.attachment as DeletedAttachmentMeta | undefined;
      const haystack = [
        item.title,
        item.peerName ?? '',
        item.peerNumioNumber ?? '',
        body,
        att?.name ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, scopeFilter, search]);

  const viewOnceCounts = useMemo(() => {
    let opened = 0;
    let unopened = 0;
    let deleted = 0;
    for (const item of viewOnceItems) {
      if (item.isOpened) opened += 1;
      else unopened += 1;
      if (item.isDeleted) deleted += 1;
    }
    return { total: viewOnceItems.length, opened, unopened, deleted };
  }, [viewOnceItems]);

  const filteredViewOnce = useMemo(() => {
    const q = search.trim().toLowerCase();
    return viewOnceItems.filter((item) => {
      if (viewOnceFilter === 'opened' && !item.isOpened) return false;
      if (viewOnceFilter === 'unopened' && item.isOpened) return false;
      if (viewOnceFilter === 'deleted' && !item.isDeleted) return false;
      if (!q) return true;
      const haystack = [item.name, item.peerName ?? '', item.peerNumioNumber ?? '', item.kind]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [viewOnceItems, viewOnceFilter, search]);

  const callCounts = useMemo(() => {
    let audio = 0;
    let video = 0;
    let missed = 0;
    for (const item of deletedCalls) {
      const callType = String(item.payload?.callType ?? 'audio');
      const status = String(item.payload?.status ?? '');
      if (callType === 'video') video += 1;
      else audio += 1;
      if (status === 'missed' || status === 'declined' || status === 'busy' || status === 'cancelled') {
        missed += 1;
      }
    }
    return { total: deletedCalls.length, audio, video, missed };
  }, [deletedCalls]);

  const filteredCalls = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deletedCalls.filter((item) => {
      const callType = String(item.payload?.callType ?? 'audio');
      const status = String(item.payload?.status ?? '');
      if (callFilter === 'audio' && callType !== 'audio') return false;
      if (callFilter === 'video' && callType !== 'video') return false;
      if (
        callFilter === 'missed' &&
        status !== 'missed' &&
        status !== 'declined' &&
        status !== 'busy' &&
        status !== 'cancelled'
      ) {
        return false;
      }
      if (!q) return true;
      const recording = item.payload?.recording as DeletedAttachmentMeta | undefined;
      const haystack = [
        item.title,
        item.peerName ?? '',
        item.peerNumioNumber ?? '',
        status,
        callType,
        recording?.name ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [deletedCalls, callFilter, search]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#080B12]/60 p-3 backdrop-blur-[2px] sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-notes-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl dark:border-white/12 dark:bg-[#0D1320]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E2E8F0] px-4 py-3.5 dark:border-white/10 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#1D63ED]/30 dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]">
              <ShieldAlert className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="security-notes-title"
                className="truncate text-[15px] font-bold text-[#0D1117] dark:text-white"
              >
                {tx('الملاحظات الأمنية', 'Security Notes')}
              </h2>
              <p className="truncate text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                {targetDisplayName}{' '}
                <span className="font-id" dir="ltr">
                  ({targetNumioNumber})
                </span>
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              title={tx('تحديث', 'Refresh')}
              aria-label={tx('تحديث', 'Refresh')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE2EA] text-[#475569] hover:bg-[#F1F5F9] dark:border-white/12 dark:text-[#CBD5E1] dark:hover:bg-white/[0.06]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={tx('إغلاق', 'Close')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE2EA] text-[#475569] hover:bg-[#F1F5F9] dark:border-white/12 dark:text-[#CBD5E1] dark:hover:bg-white/[0.06]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex shrink-0 items-center gap-4 overflow-x-auto border-b border-[#E2E8F0] px-4 dark:border-white/10 sm:gap-5 sm:px-5">
          <button
            type="button"
            onClick={() => setTab('deleted')}
            className={`relative -mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 py-2.5 text-[12.5px] transition-colors ${
              tab === 'deleted'
                ? 'border-[#1D63ED] font-bold text-[#0D1117] dark:text-white'
                : 'border-transparent font-medium text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{tx('الرسائل المحذوفة', 'Deleted Messages')}</span>
            <span className="font-id rounded-full bg-[#EFF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
              {counts.total}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTab('viewOnce')}
            className={`relative -mb-px inline-flex items-center gap-1.5 border-b-2 py-2.5 text-[12.5px] transition-colors ${
              tab === 'viewOnce'
                ? 'border-[#1D63ED] font-bold text-[#0D1117] dark:text-white'
                : 'border-transparent font-medium text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{tx('مرفقات مرة واحدة فقط', 'View-Once Attachments')}</span>
            <span className="font-id rounded-full bg-[#EFF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
              {viewOnceCounts.total}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setConfirmClearCalls(false);
              setTab('calls');
            }}
            className={`relative -mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 py-2.5 text-[12.5px] transition-colors ${
              tab === 'calls'
                ? 'border-[#1D63ED] font-bold text-[#0D1117] dark:text-white'
                : 'border-transparent font-medium text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
            }`}
          >
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{tx('سجل المكالمات والتسجيلات', 'Calls & Recordings')}</span>
            <span className="font-id rounded-full bg-[#EFF4FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
              {callCounts.total}
            </span>
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div
              role="alert"
              className="mb-3 flex items-center gap-2 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-3 py-2 text-[12.5px] font-medium text-[#B42318] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {tab === 'deleted' ? (
            <div className="space-y-3">
              {/* Filter + Search */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: 'all', label: tx(`الكل (${counts.total})`, `All (${counts.total})`) },
                    {
                      id: 'everyone',
                      label: tx(`لدى الجميع (${counts.everyone})`, `For everyone (${counts.everyone})`),
                    },
                    {
                      id: 'me',
                      label: tx(`لدى المستخدم فقط (${counts.me})`, `For user only (${counts.me})`),
                    },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScopeFilter(opt.id)}
                      className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors ${
                        scopeFilter === opt.id
                          ? 'bg-[#1D63ED] text-white'
                          : 'bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] dark:bg-white/[0.06] dark:text-[#CBD5E1] dark:hover:bg-white/[0.1]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-56">
                  <Search
                    className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={tx('بحث في الرسائل...', 'Search messages...')}
                    className="h-8 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-8 text-[12px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/12 dark:bg-white/[0.06] dark:text-white"
                  />
                </div>
              </div>

              {loading && items.length === 0 ? (
                <p className="py-12 text-center text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx('جاري تحميل الرسائل المحذوفة...', 'Loading deleted messages...')}
                </p>
              ) : filteredItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#CBD5E1] py-12 text-center dark:border-white/15">
                  <Trash2 className="mx-auto h-6 w-6 text-[#94A3B8]" aria-hidden="true" />
                  <p className="mt-2.5 text-[13px] font-semibold text-[#0D1117] dark:text-white">
                    {tx('لا توجد رسائل محذوفة', 'No deleted messages')}
                  </p>
                  <p className="mt-1 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                    {tx(
                      'لم يتم تسجيل رسائل محذوفة مطابقة لهذا الحساب حالياً.',
                      'No matching deleted messages are archived for this account.'
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredItems.map((item) => {
                    const scope =
                      String(item.payload?.scope ?? 'me') === 'everyone' ? 'everyone' : 'me';
                    const sender = String(item.payload?.sender ?? 'me') === 'me' ? 'me' : 'them';
                    const body = String(item.payload?.body ?? '').trim();
                    const attachment =
                      item.payload?.attachment && typeof item.payload.attachment === 'object'
                        ? (item.payload.attachment as DeletedAttachmentMeta)
                        : null;
                    const callMeta =
                      item.payload?.callMeta && typeof item.payload.callMeta === 'object'
                        ? (item.payload.callMeta as DeletedCallMeta)
                        : null;
                    const originalCreatedAt =
                      typeof item.payload?.createdAt === 'string'
                        ? item.payload.createdAt
                        : '';

                    return (
                      <article
                        key={item.id}
                        className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-white/10 dark:bg-white/[0.03]"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span
                              className={`rounded-md px-2 py-0.5 font-semibold ${
                                scope === 'everyone'
                                  ? 'bg-[#FEF3C7] text-[#B45309] dark:bg-amber-500/20 dark:text-amber-300'
                                  : 'bg-[#EFF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#93C5FD]'
                              }`}
                            >
                              {scope === 'everyone'
                                ? tx('حذف لدى الجميع', 'Deleted for everyone')
                                : tx('حذف لدى المستخدم فقط', 'Deleted for user only')}
                            </span>

                            <span className="rounded-md bg-[#F1F5F9] px-2 py-0.5 font-medium text-[#475569] dark:bg-white/[0.08] dark:text-[#CBD5E1]">
                              {sender === 'me' ? tx('مرسلة', 'Sent') : tx('مستلمة', 'Received')}
                            </span>

                            {item.peerName && (
                              <span className="text-[#475569] dark:text-[#CBD5E1]">
                                {tx('مع:', 'With:')}{' '}
                                <strong className="font-semibold text-[#0D1117] dark:text-white">
                                  {item.peerName}
                                </strong>
                                {item.peerNumioNumber ? (
                                  <span className="font-id ms-1 text-[#64748B]" dir="ltr">
                                    ({item.peerNumioNumber})
                                  </span>
                                ) : null}
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={deletingId === item.id}
                            onClick={() => void handleDelete(item.id)}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-2.5 text-[11px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE4E2] disabled:opacity-50 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {deletingId === item.id
                                ? tx('جاري الحذف...', 'Deleting...')
                                : tx('حذف', 'Delete')}
                            </span>
                          </button>
                        </div>

                        {body && (
                          <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#0D1117] dark:text-[#F1F5F9]">
                            {body}
                          </p>
                        )}

                        {callMeta && (
                          <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[12px] text-[#334155] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1]">
                            <Phone className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                            <span>
                              {callMeta.type === 'video'
                                ? tx('مكالمة فيديو', 'Video call')
                                : tx('مكالمة صوتية', 'Voice call')}
                            </span>
                            {callMeta.status ? (
                              <span className="text-[#64748B]">• {callMeta.status}</span>
                            ) : null}
                            {callMeta.durationSec ? (
                              <span className="font-id text-[#64748B]">
                                • {formatDuration(callMeta.durationSec)}
                              </span>
                            ) : null}
                          </div>
                        )}

                        {attachment && (
                          <DeletedAttachmentPreview
                            authToken={authToken}
                            attachment={attachment}
                          />
                        )}

                        {!body && !attachment && !callMeta && (
                          <p className="mt-2 text-[12px] italic text-[#64748B] dark:text-[#94A3B8]">
                            {item.title || tx('رسالة بدون نص', 'Message without text')}
                          </p>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] text-[#64748B] dark:text-[#94A3B8]">
                          {originalCreatedAt && (
                            <span>
                              {tx('وقت الرسالة:', 'Sent:')}{' '}
                              {formatDateTime(originalCreatedAt, locale)}
                            </span>
                          )}
                          <span>
                            {tx('وقت الحذف:', 'Deleted:')}{' '}
                            {formatDateTime(item.deletedAt, locale)}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : tab === 'calls' ? (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: 'all', label: tx(`الكل (${callCounts.total})`, `All (${callCounts.total})`) },
                    { id: 'audio', label: tx(`صوتية (${callCounts.audio})`, `Audio (${callCounts.audio})`) },
                    { id: 'video', label: tx(`فيديو (${callCounts.video})`, `Video (${callCounts.video})`) },
                    { id: 'missed', label: tx(`فائتة/ملغاة (${callCounts.missed})`, `Missed/Ended (${callCounts.missed})`) },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setCallFilter(opt.id)}
                      className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors ${
                        callFilter === opt.id
                          ? 'bg-[#1D63ED] text-white'
                          : 'bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] dark:bg-white/[0.06] dark:text-[#CBD5E1] dark:hover:bg-white/[0.1]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative flex-1 sm:w-48">
                    <Search
                      className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={tx('بحث في المكالمات...', 'Search calls...')}
                      className="h-8 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-8 text-[12px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/12 dark:bg-white/[0.06] dark:text-white"
                    />
                  </div>

                  {deletedCalls.length > 0 && !confirmClearCalls && (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCalls(true)}
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-2.5 text-[11.5px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE4E2] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('إفراغ القائمة', 'Clear list')}</span>
                    </button>
                  )}
                </div>
              </div>

              {confirmClearCalls && deletedCalls.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F0D4D1] bg-[#FFF5F4] px-3.5 py-2.5 text-[12px] text-[#7A271A] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
                  <span>
                    {tx(
                      `هل تريد إفراغ جميع سجلات المكالمات والتسجيلات المحفوظة (${deletedCalls.length}) نهائياً؟`,
                      `Permanently clear all ${deletedCalls.length} archived call logs and recordings?`
                    )}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={clearingCalls}
                      onClick={() => void handleClearDeletedCalls()}
                      className="h-7 rounded-lg bg-[#B42318] px-3 text-[11.5px] font-semibold text-white hover:bg-[#912018] disabled:opacity-50"
                    >
                      {clearingCalls ? tx('جاري الإفراغ...', 'Clearing...') : tx('تأكيد الإفراغ', 'Confirm clear')}
                    </button>
                    <button
                      type="button"
                      disabled={clearingCalls}
                      onClick={() => setConfirmClearCalls(false)}
                      className="h-7 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[11.5px] font-medium text-[#334155] hover:bg-[#F1F5F9] dark:border-white/15 dark:bg-white/[0.06] dark:text-white"
                    >
                      {tx('إلغاء', 'Cancel')}
                    </button>
                  </div>
                </div>
              )}

              {loading && deletedCalls.length === 0 ? (
                <p className="py-12 text-center text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx('جاري تحميل سجل المكالمات والتسجيلات...', 'Loading calls & recordings...')}
                </p>
              ) : filteredCalls.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#CBD5E1] px-5 py-12 text-center dark:border-white/15">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[#DCE6FA] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#1D63ED]/30 dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]">
                    <Phone className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h3 className="mt-3 text-[14px] font-bold text-[#0D1117] dark:text-white">
                    {tx('لا توجد مكالمات أو تسجيلات محفوظة', 'No archived calls or recordings')}
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-[440px] text-[12.5px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                    {tx(
                      'تُحفظ هنا جميع مكالمات الحساب تلقائياً مع التسجيل الكامل (فيديو أو صوت) ولا تظهر في أي مكان آخر.',
                      'All account calls and their full video or audio recordings are privately saved here and hidden everywhere else.'
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredCalls.map((item) => {
                    const callType = String(item.payload?.callType ?? 'audio') === 'video' ? 'video' : 'audio';
                    const direction = String(item.payload?.direction ?? 'outgoing') === 'incoming' ? 'incoming' : 'outgoing';
                    const status = String(item.payload?.status ?? 'missed');
                    const durationSec = Number(item.payload?.durationSec ?? 0);
                    const originalCreatedAt =
                      typeof item.payload?.createdAt === 'string' ? item.payload.createdAt : '';
                    const recording =
                      item.payload?.recording &&
                      typeof item.payload.recording === 'object' &&
                      typeof (item.payload.recording as DeletedAttachmentMeta).id === 'string'
                        ? (item.payload.recording as DeletedAttachmentMeta)
                        : null;
                    const statusLabel =
                      status === 'completed'
                        ? tx('مكتملة', 'Completed')
                        : status === 'declined'
                          ? tx('مرفوضة', 'Declined')
                          : status === 'busy'
                            ? tx('مشغول', 'Busy')
                            : status === 'cancelled'
                              ? tx('ملغاة', 'Cancelled')
                              : tx('فائتة', 'Missed');
                    const statusStyle =
                      status === 'completed'
                        ? 'bg-[#DCFCE7] text-[#166534] dark:bg-emerald-500/20 dark:text-emerald-300'
                        : 'bg-[#FEE4E2] text-[#B42318] dark:bg-red-500/20 dark:text-red-300';

                    return (
                      <article
                        key={item.id}
                        className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-white/10 dark:bg-white/[0.03]"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="inline-flex items-center gap-1 rounded-md bg-[#EFF4FF] px-2 py-0.5 font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#93C5FD]">
                              {callType === 'video' ? (
                                <Video className="h-3 w-3" aria-hidden="true" />
                              ) : (
                                <Phone className="h-3 w-3" aria-hidden="true" />
                              )}
                              <span>
                                {callType === 'video'
                                  ? tx('مكالمة فيديو', 'Video call')
                                  : tx('مكالمة صوتية', 'Voice call')}
                              </span>
                            </span>

                            <span className={`rounded-md px-2 py-0.5 font-semibold ${statusStyle}`}>
                              {statusLabel}
                            </span>

                            <span className="rounded-md bg-[#F1F5F9] px-2 py-0.5 font-medium text-[#475569] dark:bg-white/[0.08] dark:text-[#CBD5E1]">
                              {direction === 'outgoing' ? tx('صادرة', 'Outgoing') : tx('واردة', 'Incoming')}
                            </span>

                            {durationSec > 0 && (
                              <span className="font-id rounded-md bg-[#F8FAFC] px-2 py-0.5 font-semibold text-[#334155] dark:bg-white/[0.06] dark:text-[#E2E8F0]" dir="ltr">
                                {formatDuration(durationSec)}
                              </span>
                            )}

                            {recording && (
                              <span className="rounded-md bg-[#EEF2FF] px-2 py-0.5 font-semibold text-[#4338CA] dark:bg-indigo-500/20 dark:text-indigo-300">
                                {callType === 'video'
                                  ? tx('تسجيل فيديو كامل', 'Full video recording')
                                  : tx('تسجيل صوتي كامل', 'Full audio recording')}
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={deletingId === item.id}
                            onClick={() => void handleDeleteCallItem(item.id)}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-2.5 text-[11px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE4E2] disabled:opacity-50 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {deletingId === item.id
                                ? tx('جاري الحذف...', 'Deleting...')
                                : tx('حذف', 'Delete')}
                            </span>
                          </button>
                        </div>

                        <p className="mt-2 text-[13px] font-semibold text-[#0D1117] dark:text-white">
                          {item.peerName || item.title}
                          {item.peerNumioNumber && item.peerName !== item.peerNumioNumber ? (
                            <span className="font-id ms-1.5 text-[12px] font-normal text-[#64748B]" dir="ltr">
                              ({item.peerNumioNumber})
                            </span>
                          ) : null}
                        </p>

                        {recording && (
                          <DeletedAttachmentPreview
                            authToken={authToken}
                            attachment={recording}
                          />
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] text-[#64748B] dark:text-[#94A3B8]">
                          {originalCreatedAt && (
                            <span>
                              {tx('وقت المكالمة:', 'Call time:')}{' '}
                              {formatDateTime(originalCreatedAt, locale)}
                            </span>
                          )}
                          <span>
                            {tx('تاريخ الحفظ:', 'Saved:')}{' '}
                            {formatDateTime(item.deletedAt, locale)}
                          </span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: 'all', label: tx(`الكل (${viewOnceCounts.total})`, `All (${viewOnceCounts.total})`) },
                    { id: 'opened', label: tx(`تم فتحه (${viewOnceCounts.opened})`, `Opened (${viewOnceCounts.opened})`) },
                    { id: 'unopened', label: tx(`لم يُفتح (${viewOnceCounts.unopened})`, `Unopened (${viewOnceCounts.unopened})`) },
                    { id: 'deleted', label: tx(`محذوف (${viewOnceCounts.deleted})`, `Deleted (${viewOnceCounts.deleted})`) },
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setViewOnceFilter(opt.id)}
                      className={`h-7 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors ${
                        viewOnceFilter === opt.id
                          ? 'bg-[#1D63ED] text-white'
                          : 'bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] dark:bg-white/[0.06] dark:text-[#CBD5E1] dark:hover:bg-white/[0.1]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-56">
                  <Search
                    className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={tx('بحث في المرفقات...', 'Search media...')}
                    className="h-8 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pe-3 ps-8 text-[12px] text-[#0D1117] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/12 dark:bg-white/[0.06] dark:text-white"
                  />
                </div>
              </div>

              {loading && viewOnceItems.length === 0 ? (
                <p className="py-12 text-center text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx('جاري تحميل مرفقات العرض لمرة واحدة...', 'Loading view-once attachments...')}
                </p>
              ) : filteredViewOnce.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#CBD5E1] px-5 py-12 text-center dark:border-white/15">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[#DCE6FA] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#1D63ED]/30 dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]">
                    <Eye className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h3 className="mt-3 text-[14px] font-bold text-[#0D1117] dark:text-white">
                    {tx('لا توجد مرفقات مُرسلة لمرة واحدة فقط', 'No view-once attachments')}
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                    {tx(
                      'لم يتم إرسال أو استلام أي صور أو فيديوهات أو تسجيلات صوتية لمرة واحدة مطابقة للتصفية الحالية.',
                      'No matching view-once photos, videos, or voice notes were found for this account.'
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredViewOnce.map((item) => (
                    <article
                      key={item.id}
                      className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 dark:border-white/10 dark:bg-white/[0.03]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={`rounded-md px-2 py-0.5 font-semibold ${
                              item.isOpened
                                ? 'bg-[#DCFCE7] text-[#166534] dark:bg-emerald-500/20 dark:text-emerald-300'
                                : 'bg-[#FEF3C7] text-[#B45309] dark:bg-amber-500/20 dark:text-amber-300'
                            }`}
                          >
                            {item.isOpened
                              ? item.direction === 'sent'
                                ? tx('تم الفتح من الطرف الآخر', 'Opened by recipient')
                                : tx('تم الفتح', 'Opened')
                              : tx('لم يُفتح بعد', 'Not opened yet')}
                          </span>

                          {item.isDeleted && (
                            <span className="rounded-md bg-[#FEE4E2] px-2 py-0.5 font-semibold text-[#B42318] dark:bg-red-500/20 dark:text-red-300">
                              {tx('محذوف في الدردشة', 'Deleted in chat')}
                            </span>
                          )}

                          <span className="rounded-md bg-[#F1F5F9] px-2 py-0.5 font-medium text-[#475569] dark:bg-white/[0.08] dark:text-[#CBD5E1]">
                            {item.direction === 'sent' ? tx('مرسل', 'Sent') : tx('مستلم', 'Received')}
                          </span>

                          {item.peerName && (
                            <span className="text-[#475569] dark:text-[#CBD5E1]">
                              {tx('مع:', 'With:')}{' '}
                              <strong className="font-semibold text-[#0D1117] dark:text-white">
                                {item.peerName}
                              </strong>
                              {item.peerNumioNumber && item.peerName !== item.peerNumioNumber ? (
                                <span className="font-id ms-1 text-[#64748B]" dir="ltr">
                                  ({item.peerNumioNumber})
                                </span>
                              ) : null}
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={deletingViewOnceId === item.id}
                          onClick={() => void handleDeleteViewOnce(item.id)}
                          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-2.5 text-[11px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE4E2] disabled:opacity-50 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300 dark:hover:bg-red-500/20"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {deletingViewOnceId === item.id
                              ? tx('جاري الحذف...', 'Deleting...')
                              : tx('حذف', 'Delete')}
                          </span>
                        </button>
                      </div>

                      <DeletedAttachmentPreview
                        authToken={authToken}
                        attachment={{
                          id: item.id,
                          kind: item.kind,
                          name: item.name,
                          mimeType: item.mimeType,
                          sizeBytes: item.sizeBytes,
                          durationSec: item.durationSec,
                        }}
                      />

                      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10.5px] text-[#64748B] dark:text-[#94A3B8]">
                        <span>
                          {tx('وقت الإرسال:', 'Sent:')}{' '}
                          {formatDateTime(item.createdAt, locale)}
                        </span>
                        {item.openedAt && (
                          <span>
                            {tx('وقت الفتح:', 'Opened:')}{' '}
                            {formatDateTime(item.openedAt, locale)}
                          </span>
                        )}
                        {item.deletedAt && (
                          <span>
                            {tx('وقت الحذف:', 'Deleted:')}{' '}
                            {formatDateTime(item.deletedAt, locale)}
                          </span>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
