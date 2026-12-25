import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Maximize2,
  MessageSquare,
  MessagesSquare,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  AdminTrashAttachmentMeta,
  AdminTrashItem,
  AdminTrashItemType,
  AdminTrashThreadMessage,
  AdminTrashUserSummary,
} from '../lib/api';

interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

interface AdminTrashSectionProps {
  authToken: string;
  items: AdminTrashItem[];
  users: AdminTrashUserSummary[];
  counts: {
    total: number;
    messages: number;
    threads: number;
    calls: number;
    usersCount: number;
  };
  loading: boolean;
  ownerFilter: string;
  typeFilter: 'all' | AdminTrashItemType;
  searchQuery: string;
  onOwnerFilterChange: (owner: string) => void;
  onTypeFilterChange: (type: 'all' | AdminTrashItemType) => void;
  onSearchQueryChange: (q: string) => void;
  onRefresh: () => void;
  onDeleteItem: (id: string) => Promise<void>;
  onClearUser: (ownerNumioNumber: string) => Promise<number>;
  onClearAll: () => Promise<number>;
  onRequestConfirm: (state: ConfirmRequest) => void;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

type ExportFormat = 'txt' | 'csv' | 'json';

interface LightboxMedia {
  url: string;
  name: string;
  sizeBytes?: number;
  ownerLabel: string;
  peerLabel: string;
  timestamp: string;
  attachmentId: string;
}

interface DeletedImageEntry {
  key: string;
  attachment: AdminTrashAttachmentMeta;
  ownerLabel: string;
  ownerNumioNumber: string;
  peerLabel: string;
  timestamp: string;
  caption: string;
}

// Simple in-memory object URL cache per attachment ID so scrolling/toggling never re-fetches
const attachmentBlobCache = new Map<string, string>();
const attachmentFailedSet = new Set<string>();

function useAdminAttachmentUrl(attachmentId: string | undefined, authToken: string) {
  const [url, setUrl] = useState<string | null>(() =>
    attachmentId ? attachmentBlobCache.get(attachmentId) ?? null : null
  );
  const [failed, setFailed] = useState<boolean>(() =>
    attachmentId ? attachmentFailedSet.has(attachmentId) : false
  );
  const [loading, setLoading] = useState<boolean>(
    () => Boolean(attachmentId) && !attachmentBlobCache.has(attachmentId ?? '') && !attachmentFailedSet.has(attachmentId ?? '')
  );

  useEffect(() => {
    if (!attachmentId) {
      setUrl(null);
      setFailed(false);
      setLoading(false);
      return;
    }

    const cached = attachmentBlobCache.get(attachmentId);
    if (cached) {
      setUrl(cached);
      setFailed(false);
      setLoading(false);
      return;
    }
    if (attachmentFailedSet.has(attachmentId)) {
      setUrl(null);
      setFailed(true);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setFailed(false);

    const headers: Record<string, string> = {};
    if (authToken && authToken.length >= 32) {
      headers.Authorization = `Bearer ${authToken}`;
    }

    fetch(`/api/admin/attachments/${encodeURIComponent(attachmentId)}/preview`, {
      credentials: 'include',
      headers,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('not found');
        const blob = await res.blob();
        if (blob.size === 0) throw new Error('empty');
        return URL.createObjectURL(blob);
      })
      .then((objectUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        attachmentBlobCache.set(attachmentId, objectUrl);
        setUrl(objectUrl);
        setFailed(false);
      })
      .catch(() => {
        if (cancelled) return;
        attachmentFailedSet.add(attachmentId);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [attachmentId, authToken]);

  return { url, failed, loading };
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ar-EG', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'N';
  if (/^\d+$/.test(trimmed)) return trimmed.slice(-2);
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`;
  return trimmed.slice(0, 2);
}

function itemTypeLabel(type: AdminTrashItemType): string {
  if (type === 'thread') return 'محادثة';
  if (type === 'call') return 'مكالمة';
  return 'رسالة';
}

function callStatusText(status: string | undefined): { text: string; tone: string } {
  switch (status) {
    case 'completed':
      return { text: 'مكتملة', tone: 'bg-[#EEF6F0] text-[#17693E] border-[#CBE5D3]' };
    case 'missed':
      return { text: 'فائتة', tone: 'bg-[#FFF5E8] text-[#9A5800] border-[#F3D9B3]' };
    case 'declined':
    case 'rejected':
      return { text: 'مرفوضة', tone: 'bg-[#FFF2F0] text-[#B42318] border-[#F0C7C3]' };
    case 'cancelled':
      return { text: 'ملغاة', tone: 'bg-[#F3F5F8] text-[#525D6A] border-[#E4E8EE]' };
    case 'busy':
      return { text: 'مشغول', tone: 'bg-[#F3F5F8] text-[#525D6A] border-[#E4E8EE]' };
    default:
      return { text: status || 'غير معروفة', tone: 'bg-[#F3F5F8] text-[#525D6A] border-[#E4E8EE]' };
  }
}

function attachmentLabel(
  att: { kind: string; name: string; sizeBytes?: number; durationSec?: number | null } | null | undefined
): string {
  if (!att) return '';
  if (att.kind === 'image') {
    return `صورة: ${att.name || 'image'}${att.sizeBytes ? ` (${formatBytes(att.sizeBytes)})` : ''}`;
  }
  if (att.kind === 'audio') {
    return `رسالة صوتية${att.durationSec ? ` (${formatDuration(att.durationSec)})` : ''}`;
  }
  return `ملف: ${att.name || 'file'}${att.sizeBytes ? ` (${formatBytes(att.sizeBytes)})` : ''}`;
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadFromObjectUrl(url: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'attachment';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function TrashAttachmentView({
  attachment,
  authToken,
  ownerLabel,
  peerLabel,
  timestamp,
  compact = false,
  onOpenLightbox,
}: {
  attachment: AdminTrashAttachmentMeta;
  authToken: string;
  ownerLabel: string;
  peerLabel: string;
  timestamp: string;
  compact?: boolean;
  onOpenLightbox: (media: LightboxMedia) => void;
}) {
  const { url, failed, loading } = useAdminAttachmentUrl(attachment.id, authToken);

  if (attachment.kind === 'image') {
    return (
      <div className="mt-2">
        {loading ? (
          <div
            className={`flex items-center justify-center rounded-xl border border-[#DCE2EA] bg-[#F1F5F9] text-[#687382] ${
              compact ? 'h-32 w-44' : 'h-44 w-60'
            }`}
          >
            <div className="flex flex-col items-center gap-1.5 text-[11px]">
              <ImageIcon className="h-5 w-5 animate-pulse" aria-hidden="true" />
              <span>جاري عرض الصورة...</span>
            </div>
          </div>
        ) : failed || !url ? (
          <div className="inline-flex items-center gap-2 rounded-xl border border-dashed border-[#DCE2EA] bg-[#F8FAFC] px-3 py-2 text-[11.5px] text-[#687382]">
            <ImageIcon className="h-4 w-4 shrink-0 text-[#94A3B8]" aria-hidden="true" />
            <span>{attachment.name || 'صورة'} — غير متاحة في التخزين</span>
          </div>
        ) : (
          <div className="group relative inline-block overflow-hidden rounded-xl border border-[#DCE2EA] bg-[#0D1117]/5 shadow-xs">
            <button
              type="button"
              onClick={() =>
                onOpenLightbox({
                  url,
                  name: attachment.name || 'image',
                  sizeBytes: attachment.sizeBytes,
                  ownerLabel,
                  peerLabel,
                  timestamp,
                  attachmentId: attachment.id,
                })
              }
              className="block cursor-zoom-in overflow-hidden focus:outline-none focus:ring-2 focus:ring-[#1D63ED]"
              aria-label={`تكبير الصورة ${attachment.name}`}
            >
              <img
                src={url}
                alt={attachment.name || 'صورة محذوفة'}
                className={`block object-cover transition-transform duration-200 group-hover:scale-[1.03] ${
                  compact ? 'max-h-44 max-w-[230px]' : 'max-h-60 max-w-[320px]'
                }`}
              />
            </button>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-[#0D1117]/75 via-[#0D1117]/35 to-transparent px-2.5 py-2 text-[10.5px] text-white opacity-95">
              <span className="truncate" dir="auto">
                {attachment.name || 'صورة'}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 backdrop-blur-xs">
                <Maximize2 className="h-2.5 w-2.5" aria-hidden="true" />
                {attachment.sizeBytes ? formatBytes(attachment.sizeBytes) : 'عرض'}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (attachment.kind === 'audio') {
    return (
      <div className="mt-2 max-w-[340px] rounded-xl border border-[#DCE2EA] bg-white p-2.5 shadow-2xs">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[#475569]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#0D1117]">
            <FileAudio className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
            <span>رسالة صوتية</span>
          </span>
          <span className="tabular-nums text-[#687382]" dir="ltr">
            {attachment.durationSec ? formatDuration(attachment.durationSec) : formatBytes(attachment.sizeBytes)}
          </span>
        </div>
        {loading ? (
          <div className="h-8 rounded-lg bg-[#F1F5F9]" />
        ) : failed || !url ? (
          <p className="text-[11px] text-[#94A3B8]">الملف الصوتي غير متاح في التخزين</p>
        ) : (
          <audio controls preload="metadata" src={url} className="h-9 w-full" />
        )}
      </div>
    );
  }

  return (
    <div className="mt-2 inline-flex max-w-full items-center gap-2.5 rounded-xl border border-[#DCE2EA] bg-white px-3 py-2 shadow-2xs">
      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EFF4FF] text-[#1D63ED]">
        <FileText className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="truncate text-[12px] font-semibold text-[#0D1117]" dir="auto">
          {attachment.name || 'ملف'}
        </p>
        <p className="text-[10.5px] text-[#687382] tabular-nums" dir="ltr">
          {formatBytes(attachment.sizeBytes)}
        </p>
      </div>
      {url && !failed ? (
        <button
          type="button"
          onClick={() => downloadFromObjectUrl(url, attachment.name || 'file')}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[#EFF4FF] px-2 text-[11px] font-semibold text-[#1D63ED] hover:bg-[#DFEAFE]"
        >
          <Download className="h-3 w-3" aria-hidden="true" />
          <span>تحميل</span>
        </button>
      ) : loading ? (
        <span className="text-[10.5px] text-[#94A3B8]">...</span>
      ) : (
        <span className="text-[10.5px] text-[#94A3B8]">محذوف</span>
      )}
    </div>
  );
}

function DeletedGalleryThumb({
  entry,
  authToken,
  onOpenLightbox,
}: {
  entry: DeletedImageEntry;
  authToken: string;
  onOpenLightbox: (media: LightboxMedia) => void;
}) {
  const { url, failed, loading } = useAdminAttachmentUrl(entry.attachment.id, authToken);

  if (failed) return null;

  return (
    <button
      type="button"
      disabled={loading || !url}
      onClick={() => {
        if (!url) return;
        onOpenLightbox({
          url,
          name: entry.attachment.name || 'image',
          sizeBytes: entry.attachment.sizeBytes,
          ownerLabel: entry.ownerLabel,
          peerLabel: entry.peerLabel,
          timestamp: entry.timestamp,
          attachmentId: entry.attachment.id,
        });
      }}
      className="group relative aspect-square w-20 shrink-0 overflow-hidden rounded-xl border border-[#DCE2EA] bg-[#F1F5F9] text-right transition-all hover:border-[#1D63ED] hover:shadow-md sm:w-24"
    >
      {loading || !url ? (
        <div className="flex h-full w-full items-center justify-center text-[#94A3B8]">
          <ImageIcon className="h-5 w-5 animate-pulse" aria-hidden="true" />
        </div>
      ) : (
        <>
          <img
            src={url}
            alt={entry.attachment.name || 'صورة محذوفة'}
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
          />
          <div className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-[#0D1117]/80 to-transparent px-1.5 py-1 text-[9.5px] font-medium text-white">
            {entry.ownerLabel}
          </div>
        </>
      )}
    </button>
  );
}

interface UserTrashGroup {
  ownerNumioNumber: string;
  ownerDisplayName: string;
  threads: AdminTrashItem[];
  messages: AdminTrashItem[];
  calls: AdminTrashItem[];
  allItems: AdminTrashItem[];
  latestDeletedAt: string;
}

function groupAndSortTrashItems(items: AdminTrashItem[]): UserTrashGroup[] {
  const map = new Map<string, UserTrashGroup>();
  for (const item of items) {
    const key = item.ownerNumioNumber || 'unknown';
    let group = map.get(key);
    if (!group) {
      group = {
        ownerNumioNumber: item.ownerNumioNumber,
        ownerDisplayName: item.ownerDisplayName || item.ownerNumioNumber,
        threads: [],
        messages: [],
        calls: [],
        allItems: [],
        latestDeletedAt: item.deletedAt,
      };
      map.set(key, group);
    }
    if (
      item.ownerDisplayName &&
      item.ownerDisplayName !== item.ownerNumioNumber &&
      group.ownerDisplayName === group.ownerNumioNumber
    ) {
      group.ownerDisplayName = item.ownerDisplayName;
    }
    if (new Date(item.deletedAt).getTime() > new Date(group.latestDeletedAt).getTime()) {
      group.latestDeletedAt = item.deletedAt;
    }
    group.allItems.push(item);
    if (item.itemType === 'thread') group.threads.push(item);
    else if (item.itemType === 'call') group.calls.push(item);
    else group.messages.push(item);
  }

  const byNewest = (a: AdminTrashItem, b: AdminTrashItem) =>
    new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime();

  const groups = Array.from(map.values());
  for (const g of groups) {
    g.threads.sort(byNewest);
    g.messages.sort(byNewest);
    g.calls.sort(byNewest);
    g.allItems.sort(byNewest);
  }

  groups.sort(
    (a, b) => new Date(b.latestDeletedAt).getTime() - new Date(a.latestDeletedAt).getTime()
  );
  return groups;
}

function buildTrashJson(groups: UserTrashGroup[], scopeLabel: string): string {
  const totalThreads = groups.reduce((acc, g) => acc + g.threads.length, 0);
  const totalMessages = groups.reduce((acc, g) => acc + g.messages.length, 0);
  const totalCalls = groups.reduce((acc, g) => acc + g.calls.length, 0);
  const data = {
    exportedAt: new Date().toISOString(),
    scope: scopeLabel,
    summary: {
      usersCount: groups.length,
      totalItems: totalThreads + totalMessages + totalCalls,
      threads: totalThreads,
      messages: totalMessages,
      calls: totalCalls,
    },
    users: groups.map((g) => ({
      ownerNumioNumber: g.ownerNumioNumber,
      ownerDisplayName: g.ownerDisplayName,
      counts: {
        total: g.allItems.length,
        threads: g.threads.length,
        messages: g.messages.length,
        calls: g.calls.length,
      },
      threads: g.threads.map((t) => ({
        id: t.id,
        title: t.title,
        peerName: t.peerName,
        peerNumioNumber: t.peerNumioNumber,
        deletedAt: t.deletedAt,
        messageCount: Number(t.payload.messageCount ?? t.payload.messages?.length ?? 0),
        messages: Array.isArray(t.payload.messages) ? t.payload.messages : [],
      })),
      messages: g.messages.map((m) => ({
        id: m.id,
        scope: m.payload.scope ?? 'me',
        sender: m.payload.sender ?? 'me',
        peerName: m.peerName,
        peerNumioNumber: m.peerNumioNumber,
        body: m.payload.body ?? '',
        attachment: m.payload.attachment ?? null,
        callMeta: m.payload.callMeta ?? null,
        createdAt: m.payload.createdAt ?? null,
        deletedAt: m.deletedAt,
      })),
      calls: g.calls.map((c) => ({
        id: c.id,
        callType: c.payload.callType ?? 'audio',
        direction: c.payload.direction ?? 'outgoing',
        status: c.payload.status ?? 'missed',
        durationSec: Number(c.payload.durationSec ?? 0),
        peerName: c.peerName,
        peerNumioNumber: c.peerNumioNumber,
        createdAt: c.payload.createdAt ?? null,
        deletedAt: c.deletedAt,
      })),
    })),
  };
  return JSON.stringify(data, null, 2);
}

function buildTrashCsv(groups: UserTrashGroup[]): string {
  const headers = [
    'اسم المستخدم',
    'رقم المستخدم',
    'نوع العنصر',
    'نطاق الحذف',
    'الطرف الآخر',
    'رقم الطرف الآخر',
    'المرسل / الاتجاه',
    'العنوان / المحتوى',
    'المرفق',
    'نوع المكالمة',
    'حالة المكالمة',
    'مدة المكالمة (ثانية)',
    'تاريخ العنصر',
    'تاريخ الحذف',
  ];

  const rows: string[] = [headers.map(csvCell).join(',')];

  for (const g of groups) {
    for (const t of g.threads) {
      const msgs = Array.isArray(t.payload.messages) ? t.payload.messages : [];
      if (msgs.length === 0) {
        rows.push(
          [
            g.ownerDisplayName,
            g.ownerNumioNumber,
            'محادثة (فارغة)',
            'محادثة كاملة',
            t.peerName ?? '',
            t.peerNumioNumber ?? '',
            '',
            t.title,
            '',
            '',
            '',
            '',
            '',
            formatDateTime(t.deletedAt),
          ]
            .map(csvCell)
            .join(',')
        );
      } else {
        for (const m of msgs) {
          rows.push(
            [
              g.ownerDisplayName,
              g.ownerNumioNumber,
              'محادثة (رسالة)',
              'محادثة كاملة',
              t.peerName ?? '',
              t.peerNumioNumber ?? '',
              m.sender === 'me' ? 'صادرة' : 'واردة',
              m.deletedForAll ? '[تم حذفها لدى الجميع]' : m.body,
              attachmentLabel(m.attachment),
              m.callMeta ? (m.callMeta.callType === 'video' ? 'فيديو' : 'صوتية') : '',
              m.callMeta ? callStatusText(m.callMeta.status).text : '',
              m.callMeta ? m.callMeta.durationSec : '',
              formatDateTime(m.createdAt),
              formatDateTime(t.deletedAt),
            ]
              .map(csvCell)
              .join(',')
          );
        }
      }
    }

    for (const m of g.messages) {
      rows.push(
        [
          g.ownerDisplayName,
          g.ownerNumioNumber,
          'رسالة',
          m.payload.scope === 'everyone' ? 'لدى الجميع' : 'لدي فقط',
          m.peerName ?? '',
          m.peerNumioNumber ?? '',
          m.payload.sender === 'them' ? 'واردة' : 'صادرة',
          m.payload.body ?? m.title,
          attachmentLabel(m.payload.attachment),
          m.payload.callMeta ? (m.payload.callMeta.callType === 'video' ? 'فيديو' : 'صوتية') : '',
          m.payload.callMeta ? callStatusText(m.payload.callMeta.status).text : '',
          m.payload.callMeta ? m.payload.callMeta.durationSec : '',
          formatDateTime(m.payload.createdAt),
          formatDateTime(m.deletedAt),
        ]
          .map(csvCell)
          .join(',')
      );
    }

    for (const c of g.calls) {
      rows.push(
        [
          g.ownerDisplayName,
          g.ownerNumioNumber,
          'مكالمة',
          'سجل المكالمات',
          c.peerName ?? '',
          c.peerNumioNumber ?? '',
          c.payload.direction === 'incoming' ? 'واردة' : 'صادرة',
          c.title,
          '',
          c.payload.callType === 'video' ? 'فيديو' : 'صوتية',
          callStatusText(c.payload.status).text,
          Number(c.payload.durationSec ?? 0),
          formatDateTime(c.payload.createdAt),
          formatDateTime(c.deletedAt),
        ]
          .map(csvCell)
          .join(',')
      );
    }
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

function buildTrashTextReport(groups: UserTrashGroup[], scopeLabel: string): string {
  const lines: string[] = [];
  const divider = '════════════════════════════════════════════════════════';
  const subDivider = '────────────────────────────────────────────────────────';

  const totalThreads = groups.reduce((acc, g) => acc + g.threads.length, 0);
  const totalMessages = groups.reduce((acc, g) => acc + g.messages.length, 0);
  const totalCalls = groups.reduce((acc, g) => acc + g.calls.length, 0);

  lines.push(divider);
  lines.push('تقرير أرشيف المهملات — Salmy');
  lines.push(`النطاق: ${scopeLabel}`);
  lines.push(`تاريخ التصدير: ${formatDateTime(new Date().toISOString())}`);
  lines.push(
    `الإحصاءات: ${groups.length} مستخدم | ${totalThreads} محادثة | ${totalMessages} رسالة | ${totalCalls} مكالمة`
  );
  lines.push(divider);
  lines.push('');

  for (const g of groups) {
    lines.push(
      `المستخدم: ${g.ownerDisplayName} (${g.ownerNumioNumber}) — إجمالي: ${g.allItems.length} عنصر`
    );
    lines.push(subDivider);

    if (g.threads.length > 0) {
      lines.push(`[المحادثات المحذوفة: ${g.threads.length}]`);
      g.threads.forEach((t, idx) => {
        const msgs = Array.isArray(t.payload.messages) ? t.payload.messages : [];
        lines.push(
          `  ${idx + 1}. ${t.title} | عدد الرسائل: ${msgs.length} | حُذفت: ${formatDateTime(t.deletedAt)}`
        );
        msgs.forEach((m: AdminTrashThreadMessage) => {
          const who = m.sender === 'me' ? g.ownerDisplayName : t.peerName || t.peerNumioNumber || 'الطرف الآخر';
          const att = attachmentLabel(m.attachment);
          const content = m.deletedForAll
            ? '[تم حذفها لدى الجميع]'
            : [m.body, att ? `[${att}]` : ''].filter(Boolean).join(' ') || '—';
          lines.push(`     • [${formatDateTime(m.createdAt)}] ${who}: ${content}`);
        });
        lines.push('');
      });
    }

    if (g.messages.length > 0) {
      lines.push(`[الرسائل المحذوفة: ${g.messages.length}]`);
      g.messages.forEach((m, idx) => {
        const scope = m.payload.scope === 'everyone' ? 'لدى الجميع' : 'لدي فقط';
        const dir = m.payload.sender === 'them' ? 'واردة' : 'صادرة';
        const peer = m.peerName || m.peerNumioNumber || '—';
        const att = attachmentLabel(m.payload.attachment);
        const content = [m.payload.body, att ? `[${att}]` : ''].filter(Boolean).join(' ') || m.title;
        lines.push(
          `  ${idx + 1}. (${dir} | ${scope}) مع: ${peer} | أُرسلت: ${formatDateTime(m.payload.createdAt)} | حُذفت: ${formatDateTime(m.deletedAt)}`
        );
        lines.push(`     ${content}`);
      });
      lines.push('');
    }

    if (g.calls.length > 0) {
      lines.push(`[سجلات المكالمات المحذوفة: ${g.calls.length}]`);
      g.calls.forEach((c, idx) => {
        const cType = c.payload.callType === 'video' ? 'فيديو' : 'صوتية';
        const dir = c.payload.direction === 'incoming' ? 'واردة' : 'صادرة';
        const status = callStatusText(c.payload.status).text;
        const dur = formatDuration(Number(c.payload.durationSec ?? 0));
        const peer = c.peerName || c.peerNumioNumber || '—';
        lines.push(
          `  ${idx + 1}. مكالمة ${cType} (${dir}) — ${peer} | الحالة: ${status} | المدة: ${dur} | وقت المكالمة: ${formatDateTime(c.payload.createdAt)} | حُذفت: ${formatDateTime(c.deletedAt)}`
        );
      });
      lines.push('');
    }

    lines.push(divider);
    lines.push('');
  }

  return lines.join('\r\n');
}

function triggerDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AdminTrashSection({
  authToken,
  items,
  users,
  counts,
  loading,
  ownerFilter,
  typeFilter,
  searchQuery,
  onOwnerFilterChange,
  onTypeFilterChange,
  onSearchQueryChange,
  onRefresh,
  onDeleteItem,
  onClearUser,
  onClearAll,
  onRequestConfirm,
  onToast,
}: AdminTrashSectionProps) {
  // Threads are EXPANDED immediately by default; users can manually collapse any thread.
  const [collapsedThreads, setCollapsedThreads] = useState<Record<string, boolean>>({});
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [userExportMenu, setUserExportMenu] = useState<string | null>(null);
  const [copiedNum, setCopiedNum] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxMedia | null>(null);

  const grouped = useMemo(() => groupAndSortTrashItems(items), [items]);

  // Collect all deleted images across currently loaded items for instant gallery strip
  const deletedImages = useMemo<DeletedImageEntry[]>(() => {
    const out: DeletedImageEntry[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const ownerLabel = item.ownerDisplayName || item.ownerNumioNumber;
      const peerLabel = item.peerName || item.peerNumioNumber || '—';
      if (item.itemType === 'message' && item.payload.attachment?.kind === 'image') {
        const att = item.payload.attachment;
        if (att.id && !seen.has(att.id)) {
          seen.add(att.id);
          out.push({
            key: `${item.id}-${att.id}`,
            attachment: att,
            ownerLabel,
            ownerNumioNumber: item.ownerNumioNumber,
            peerLabel,
            timestamp: item.payload.createdAt || item.deletedAt,
            caption: item.payload.body || '',
          });
        }
      } else if (item.itemType === 'thread' && Array.isArray(item.payload.messages)) {
        for (const m of item.payload.messages) {
          if (m.attachment?.kind === 'image' && m.attachment.id && !seen.has(m.attachment.id)) {
            seen.add(m.attachment.id);
            out.push({
              key: `${item.id}-${m.id}-${m.attachment.id}`,
              attachment: m.attachment,
              ownerLabel: m.sender === 'me' ? ownerLabel : peerLabel,
              ownerNumioNumber: item.ownerNumioNumber,
              peerLabel: m.sender === 'me' ? peerLabel : ownerLabel,
              timestamp: m.createdAt || item.deletedAt,
              caption: m.body || '',
            });
          }
        }
      }
    }
    return out;
  }, [items]);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  const toggleThread = (id: string) => {
    setCollapsedThreads((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyNumber = (num: string) => {
    void navigator.clipboard.writeText(num).catch(() => {});
    setCopiedNum(num);
    onToast('تم نسخ رقم المستخدم.');
    window.setTimeout(() => {
      setCopiedNum((prev) => (prev === num ? null : prev));
    }, 1600);
  };

  const handleExport = (
    format: ExportFormat,
    targetGroups: UserTrashGroup[],
    scopeSlug: string,
    scopeLabel: string
  ) => {
    setExportMenuOpen(false);
    setUserExportMenu(null);
    if (targetGroups.length === 0) {
      onToast('لا توجد بيانات للتصدير في النطاق المحدد.', 'err');
      return;
    }
    const dateStamp = new Date().toISOString().slice(0, 10);
    const safeSlug = scopeSlug.replace(/[^a-zA-Z0-9_-]/g, '') || 'all';
    if (format === 'json') {
      triggerDownload(
        buildTrashJson(targetGroups, scopeLabel),
        `salmy-trash-${safeSlug}-${dateStamp}.json`,
        'application/json;charset=utf-8'
      );
      onToast('تم تحميل ملف JSON بنجاح.');
    } else if (format === 'csv') {
      triggerDownload(
        buildTrashCsv(targetGroups),
        `salmy-trash-${safeSlug}-${dateStamp}.csv`,
        'text/csv;charset=utf-8'
      );
      onToast('تم تحميل جدول CSV بنجاح.');
    } else {
      triggerDownload(
        buildTrashTextReport(targetGroups, scopeLabel),
        `salmy-trash-${safeSlug}-${dateStamp}.txt`,
        'text/plain;charset=utf-8'
      );
      onToast('تم تحميل التقرير النصي بنجاح.');
    }
  };

  const confirmDeleteSingle = (item: AdminTrashItem) => {
    onRequestConfirm({
      title: 'حذف العنصر نهائياً',
      description: `سيتم حذف هذا ال${itemTypeLabel(item.itemType)} نهائياً من المهملات ولن يمكن استرجاعه.`,
      confirmLabel: 'حذف نهائي',
      danger: true,
      onConfirm: async () => {
        await onDeleteItem(item.id);
      },
    });
  };

  const confirmClearUser = (ownerNum: string, displayName: string, totalCount: number) => {
    onRequestConfirm({
      title: 'حذف جميع مهملات المستخدم نهائياً',
      description: `سيتم حذف جميع العناصر (${totalCount}) الخاصة بالمستخدم ${displayName} (${ownerNum}) نهائياً دون إمكانية الاسترجاع.`,
      confirmLabel: 'حذف نهائي',
      danger: true,
      onConfirm: async () => {
        await onClearUser(ownerNum);
      },
    });
  };

  const confirmClearAll = () => {
    onRequestConfirm({
      title: 'إفراغ سلة المهملات بالكامل',
      description: `سيتم حذف جميع العناصر المؤرشفة (${counts.total}) لجميع المستخدمين بشكل نهائي لا رجعة فيه.`,
      confirmLabel: 'إفراغ بالكامل',
      danger: true,
      onConfirm: async () => {
        await onClearAll();
      },
    });
  };

  const currentScopeSlug = ownerFilter !== 'all' ? ownerFilter : 'all';
  const currentScopeLabel =
    ownerFilter !== 'all'
      ? users.find((u) => u.ownerNumioNumber === ownerFilter)?.ownerDisplayName || ownerFilter
      : 'جميع المستخدمين';

  return (
    <div className="space-y-4">
      {/* Executive Header & KPI Strip */}
      <div className="rounded-2xl border border-[#E4E8EE] bg-white p-4 sm:p-5">
        <div className="flex flex-col gap-3 border-b border-[#EEF1F5] pb-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FFF2F0] text-[#C0362C] ring-1 ring-[#F5D0CC]">
              <Trash2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[16.5px] font-bold text-[#0D1117]">أرشيف المهملات والوسائط المحذوفة</h2>
              <p className="text-[12.5px] text-[#687382]">
                عرض فوري للرسائل والمحادثات والصور والمكالمات المحذوفة مفروزة حسب كل مستخدم
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>تحديث</span>
            </button>

            <div className="relative">
              <button
                type="button"
                disabled={grouped.length === 0}
                onClick={() => {
                  setUserExportMenu(null);
                  setExportMenuOpen((v) => !v);
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-semibold text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>تحميل البيانات</span>
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {exportMenuOpen && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setExportMenuOpen(false)} />
                  <div className="absolute left-0 top-10 z-30 w-56 overflow-hidden rounded-xl border border-[#E4E8EE] bg-white p-1.5 shadow-xl">
                    <button
                      type="button"
                      onClick={() => handleExport('txt', grouped, currentScopeSlug, currentScopeLabel)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-right text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <FileText className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                      <div>
                        <p className="font-semibold">تقرير نصي منسق (.txt)</p>
                        <p className="text-[11px] text-[#687382]">مفروز حسب المستخدم</p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport('csv', grouped, currentScopeSlug, currentScopeLabel)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-right text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <FileSpreadsheet className="h-4 w-4 text-[#17693E]" aria-hidden="true" />
                      <div>
                        <p className="font-semibold">جدول بيانات (.csv)</p>
                        <p className="text-[11px] text-[#687382]">يدعم العربية في Excel</p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleExport('json', grouped, currentScopeSlug, currentScopeLabel)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-right text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                    >
                      <FileCode2 className="h-4 w-4 text-[#7C3AED]" aria-hidden="true" />
                      <div>
                        <p className="font-semibold">ملف بيانات (.json)</p>
                        <p className="text-[11px] text-[#687382]">بنية كاملة ومنظمة</p>
                      </div>
                    </button>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              disabled={counts.total === 0}
              onClick={confirmClearAll}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#C0362C] px-3 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#A62D24] disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>إفراغ المهملات</span>
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] p-3">
            <div className="flex items-center justify-between text-[#687382]">
              <span className="text-[11.5px] font-medium">الإجمالي</span>
              <Trash2 className="h-3.5 w-3.5 text-[#C0362C]" aria-hidden="true" />
            </div>
            <p className="mt-1 text-[21px] font-bold text-[#0D1117] tabular-nums">{counts.total}</p>
            <p className="text-[10.5px] text-[#687382] tabular-nums">{counts.usersCount} مستخدم</p>
          </div>

          <div className="rounded-xl border border-[#E6EEFE] bg-[#F4F8FF] p-3">
            <div className="flex items-center justify-between text-[#1D4ED8]">
              <span className="text-[11.5px] font-medium">الرسائل</span>
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <p className="mt-1 text-[21px] font-bold text-[#0D1117] tabular-nums">{counts.messages}</p>
            <p className="text-[10.5px] text-[#525D6A]">رسائل فردية</p>
          </div>

          <div className="rounded-xl border border-[#D4EFF4] bg-[#F2FCFD] p-3">
            <div className="flex items-center justify-between text-[#0E7490]">
              <span className="text-[11.5px] font-medium">المحادثات</span>
              <MessagesSquare className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <p className="mt-1 text-[21px] font-bold text-[#0D1117] tabular-nums">{counts.threads}</p>
            <p className="text-[10.5px] text-[#525D6A]">محادثات كاملة</p>
          </div>

          <div className="rounded-xl border border-[#F2E2CC] bg-[#FFFBF2] p-3">
            <div className="flex items-center justify-between text-[#B45309]">
              <span className="text-[11.5px] font-medium">الصور المعروضة</span>
              <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <p className="mt-1 text-[21px] font-bold text-[#0D1117] tabular-nums">
              {deletedImages.length}
            </p>
            <p className="text-[10.5px] text-[#525D6A]">جاهزة للمعاينة الفورية</p>
          </div>

          <div className="rounded-xl border border-[#E6DCFB] bg-[#F8F5FF] p-3">
            <div className="flex items-center justify-between text-[#6D28D9]">
              <span className="text-[11.5px] font-medium">المكالمات</span>
              <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <p className="mt-1 text-[21px] font-bold text-[#0D1117] tabular-nums">{counts.calls}</p>
            <p className="text-[10.5px] text-[#525D6A]">سجلات محذوفة</p>
          </div>
        </div>
      </div>

      {/* Instant Deleted Images Gallery Strip */}
      {deletedImages.length > 0 && (
        <div className="rounded-2xl border border-[#E4E8EE] bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-[13.5px] font-bold text-[#0D1117]">
              <ImageIcon className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
              <span>أحدث الصور المحذوفة (معاينة فورية)</span>
              <span className="rounded-md bg-[#FFF5E8] px-1.5 py-0.5 text-[11px] font-semibold text-[#9A5800] tabular-nums">
                {deletedImages.length}
              </span>
            </h3>
            <span className="text-[11px] text-[#687382]">اضغط على أي صورة للتكبير أو التحميل</span>
          </div>
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {deletedImages.slice(0, 20).map((entry) => (
              <DeletedGalleryThumb
                key={entry.key}
                entry={entry}
                authToken={authToken}
                onOpenLightbox={setLightbox}
              />
            ))}
          </div>
        </div>
      )}

      {/* Search & Type Filter Bar */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-[#E4E8EE] bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative min-w-[220px] flex-1 max-w-[420px]">
          <Search
            className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="ابحث بالاسم أو رقم Salmy أو نص الرسالة أو اسم الملف..."
            className="h-9.5 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pl-8 pr-9 text-[12.5px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchQueryChange('')}
              aria-label="مسح البحث"
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#475569]"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#F1F5F9] p-1">
          {(
            [
              { id: 'all', label: 'الكل', count: counts.total },
              { id: 'message', label: 'الرسائل', count: counts.messages },
              { id: 'thread', label: 'المحادثات', count: counts.threads },
              { id: 'call', label: 'المكالمات', count: counts.calls },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onTypeFilterChange(opt.id)}
              className={`inline-flex h-7.5 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium transition-colors ${
                typeFilter === opt.id
                  ? 'bg-white text-[#0D1117] shadow-xs'
                  : 'text-[#525D6A] hover:text-[#0D1117]'
              }`}
            >
              <span>{opt.label}</span>
              <span className="rounded bg-[#E9EEF5] px-1 text-[10.5px] text-[#475569] tabular-nums">
                {opt.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Main Two-Column Content */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Sticky Users Directory */}
        <div className="lg:col-span-4 xl:col-span-3">
          <div className="rounded-2xl border border-[#E4E8EE] bg-white p-3 lg:sticky lg:top-4">
            <div className="mb-2.5 flex items-center justify-between px-1">
              <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-[#0D1117]">
                <Users className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                <span>المستخدمون</span>
              </h3>
              <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-semibold text-[#475569] tabular-nums">
                {users.length}
              </span>
            </div>

            <div className="max-h-[620px] space-y-1.5 overflow-y-auto pl-0.5">
              <button
                type="button"
                onClick={() => onOwnerFilterChange('all')}
                className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-right transition-colors ${
                  ownerFilter === 'all'
                    ? 'border-[#1D63ED] bg-[#EFF4FF] text-[#1D4ED8]'
                    : 'border-transparent bg-[#F8FAFC] text-[#0D1117] hover:bg-[#F1F5F9]'
                }`}
              >
                <span className="text-[12.5px] font-semibold">جميع المستخدمين</span>
                <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-[#0D1117] tabular-nums shadow-xs">
                  {counts.total}
                </span>
              </button>

              {users.length === 0 && (
                <p className="px-2 py-8 text-center text-[12px] text-[#687382]">
                  لا توجد بيانات محذوفة حالياً
                </p>
              )}

              {users.map((u) => {
                const active = ownerFilter === u.ownerNumioNumber;
                return (
                  <div
                    key={u.ownerNumioNumber}
                    className={`rounded-xl border p-2.5 transition-colors ${
                      active
                        ? 'border-[#1D63ED] bg-[#EFF4FF]/70 shadow-2xs'
                        : 'border-[#EEF1F5] bg-white hover:border-[#DCE2EA]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOwnerFilterChange(u.ownerNumioNumber)}
                      className="w-full text-right"
                    >
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-lg text-[11.5px] font-bold ${
                            active
                              ? 'bg-[#1D63ED] text-white'
                              : 'bg-[#F1F5F9] text-[#0D1117]'
                          }`}
                        >
                          {getInitials(u.ownerDisplayName || u.ownerNumioNumber)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12.5px] font-semibold text-[#0D1117]">
                            {u.ownerDisplayName || u.ownerNumioNumber}
                          </p>
                          <p
                            dir="ltr"
                            className="text-right text-[11px] text-[#687382] tabular-nums"
                          >
                            {u.ownerNumioNumber}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[11px] font-bold text-[#0D1117] tabular-nums ring-1 ring-[#E4E8EE]">
                          {u.total}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1 text-[10.5px]">
                        {u.threads > 0 && (
                          <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 font-medium text-[#0E7490] tabular-nums">
                            {u.threads} محادثة
                          </span>
                        )}
                        {u.messages > 0 && (
                          <span className="rounded bg-[#EFF4FF] px-1.5 py-0.5 font-medium text-[#1D4ED8] tabular-nums">
                            {u.messages} رسالة
                          </span>
                        )}
                        {u.calls > 0 && (
                          <span className="rounded bg-[#F5F3FF] px-1.5 py-0.5 font-medium text-[#6D28D9] tabular-nums">
                            {u.calls} مكالمة
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="mt-2 flex items-center justify-between border-t border-[#EEF1F5] pt-1.5">
                      <span className="text-[10.5px] text-[#94A3B8]">
                        {formatShortTime(u.latestDeletedAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          confirmClearUser(u.ownerNumioNumber, u.ownerDisplayName, u.total)
                        }
                        title="حذف جميع مهملات هذا المستخدم"
                        className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[10.5px] font-medium text-[#B42318] hover:bg-[#FFF0EE]"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        <span>مسح</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Grouped Items with Immediate Display */}
        <div className="space-y-4 lg:col-span-8 xl:col-span-9">
          {loading ? (
            <div className="rounded-2xl border border-[#E4E8EE] bg-white p-12 text-center text-[13px] text-[#687382]">
              <RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin text-[#1D63ED]" aria-hidden="true" />
              <span>جاري تحميل الرسائل والصور المحذوفة...</span>
            </div>
          ) : grouped.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#DCE2EA] bg-white px-6 py-16 text-center">
              <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F1F5F9] text-[#687382]">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <h3 className="text-[15px] font-bold text-[#0D1117]">سلة المهملات فارغة</h3>
              <p className="mt-1 max-w-[380px] text-[12.5px] leading-relaxed text-[#687382]">
                عند قيام أي مستخدم بحذف رسالة أو صورة أو محادثة أو سجل مكالمات ستظهر هنا فوراً مفروزة باسمه ورقمه.
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <section
                key={group.ownerNumioNumber}
                className="overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-2xs"
              >
                {/* User Group Header */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E6EAF0] bg-[#F8FAFC] px-4 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0D1117] text-[13px] font-bold text-white">
                      {getInitials(group.ownerDisplayName)}
                    </span>
                    <div className="min-w-0">
                      <h4 className="truncate text-[14.5px] font-bold text-[#0D1117]">
                        {group.ownerDisplayName}
                      </h4>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[#687382]">
                        <button
                          type="button"
                          onClick={() => handleCopyNumber(group.ownerNumioNumber)}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-[#E9EEF5]"
                          title="نسخ الرقم"
                        >
                          <span dir="ltr" className="font-medium tabular-nums">
                            {group.ownerNumioNumber}
                          </span>
                          {copiedNum === group.ownerNumioNumber ? (
                            <Check className="h-3 w-3 text-[#17693E]" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3 w-3 text-[#94A3B8]" aria-hidden="true" />
                          )}
                        </button>
                        <span>•</span>
                        <span className="tabular-nums font-medium">{group.allItems.length} عنصر</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          setUserExportMenu((prev) =>
                            prev === group.ownerNumioNumber ? null : group.ownerNumioNumber
                          );
                        }}
                        className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12px] font-semibold text-[#0D1117] hover:border-[#1D63ED]/40 hover:text-[#1D63ED]"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>تحميل</span>
                      </button>

                      {userExportMenu === group.ownerNumioNumber && (
                        <>
                          <div className="fixed inset-0 z-20" onClick={() => setUserExportMenu(null)} />
                          <div className="absolute left-0 top-9.5 z-30 w-44 overflow-hidden rounded-xl border border-[#E4E8EE] bg-white p-1 shadow-xl">
                            <button
                              type="button"
                              onClick={() =>
                                handleExport(
                                  'txt',
                                  [group],
                                  group.ownerNumioNumber,
                                  `${group.ownerDisplayName} (${group.ownerNumioNumber})`
                                )
                              }
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-right text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                            >
                              <FileText className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                              <span>تقرير TXT</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleExport(
                                  'csv',
                                  [group],
                                  group.ownerNumioNumber,
                                  `${group.ownerDisplayName} (${group.ownerNumioNumber})`
                                )
                              }
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-right text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                            >
                              <FileSpreadsheet className="h-3.5 w-3.5 text-[#17693E]" aria-hidden="true" />
                              <span>جدول CSV</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleExport(
                                  'json',
                                  [group],
                                  group.ownerNumioNumber,
                                  `${group.ownerDisplayName} (${group.ownerNumioNumber})`
                                )
                              }
                              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-right text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                            >
                              <FileCode2 className="h-3.5 w-3.5 text-[#7C3AED]" aria-hidden="true" />
                              <span>ملف JSON</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        confirmClearUser(
                          group.ownerNumioNumber,
                          group.ownerDisplayName,
                          users.find((u) => u.ownerNumioNumber === group.ownerNumioNumber)?.total ??
                            group.allItems.length
                        )
                      }
                      className="inline-flex h-8.5 items-center gap-1 rounded-lg border border-[#F0C7C3] bg-white px-2.5 text-[12px] font-semibold text-[#B42318] hover:bg-[#FFF5F4]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>حذف الكل</span>
                    </button>
                  </div>
                </div>

                {/* User Items Stream */}
                <div className="divide-y divide-[#EEF1F5]">
                  {group.allItems.map((item) => {
                    if (item.itemType === 'thread') {
                      const msgs = Array.isArray(item.payload.messages)
                        ? item.payload.messages
                        : [];
                      const isExpanded = !collapsedThreads[item.id];
                      const peerLabel = item.peerName || item.peerNumioNumber || 'الطرف الآخر';
                      return (
                        <div key={item.id} className="p-4">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                              <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#ECFEFF] text-[#0E7490] ring-1 ring-[#C6EFF5]">
                                <MessagesSquare className="h-4 w-4" aria-hidden="true" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded-md bg-[#ECFEFF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#0E7490]">
                                    محادثة محذوفة
                                  </span>
                                  <span className="text-[13.5px] font-bold text-[#0D1117]">
                                    {item.title}
                                  </span>
                                  <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#525D6A] tabular-nums">
                                    {msgs.length} رسالة
                                  </span>
                                </div>
                                <p className="mt-1 text-[11px] text-[#687382]">
                                  تاريخ الحذف: {formatDateTime(item.deletedAt)}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {msgs.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => toggleThread(item.id)}
                                  className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] px-2.5 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#EFF4FF]"
                                >
                                  {isExpanded ? (
                                    <>
                                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>طي</span>
                                    </>
                                  ) : (
                                    <>
                                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>إظهار ({msgs.length})</span>
                                    </>
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => confirmDeleteSingle(item)}
                                className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-[#F0C7C3] bg-white px-2.5 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>حذف نهائي</span>
                              </button>
                            </div>
                          </div>

                          {/* Immediate Chat Transcript Preview */}
                          {isExpanded && msgs.length > 0 && (
                            <div className="numio-chat-canvas mt-3 max-h-[460px] space-y-2.5 overflow-y-auto rounded-xl border border-[#DCE2EA] p-3.5">
                              {msgs.map((m) => {
                                const isOwnerMsg = m.sender === 'me';
                                const senderName = isOwnerMsg ? group.ownerDisplayName : peerLabel;
                                return (
                                  <div
                                    key={m.id}
                                    className={`flex ${isOwnerMsg ? 'justify-start' : 'justify-end'}`}
                                  >
                                    <div
                                      className={`max-w-[88%] rounded-2xl border px-3.5 py-2.5 sm:max-w-[78%] ${
                                        isOwnerMsg
                                          ? 'rounded-tr-sm border-[#C7DCFD] bg-[#EFF4FF]'
                                          : 'rounded-tl-sm border-[#E4E8EE] bg-white shadow-2xs'
                                      }`}
                                    >
                                      <div className="mb-1 flex items-center justify-between gap-3 text-[10.5px]">
                                        <span
                                          className={`font-bold ${
                                            isOwnerMsg ? 'text-[#1D4ED8]' : 'text-[#0D1117]'
                                          }`}
                                        >
                                          {senderName}
                                        </span>
                                        <span className="text-[#687382] tabular-nums">
                                          {formatShortTime(m.createdAt)}
                                        </span>
                                      </div>

                                      {m.deletedForAll ? (
                                        <p className="text-[12px] italic text-[#94A3B8]">
                                          تم حذف هذه الرسالة لدى الجميع
                                        </p>
                                      ) : (
                                        <>
                                          {m.body && (
                                            <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#0D1117]">
                                              {m.body}
                                            </p>
                                          )}
                                          {m.attachment && (
                                            <TrashAttachmentView
                                              attachment={m.attachment}
                                              authToken={authToken}
                                              ownerLabel={senderName}
                                              peerLabel={
                                                isOwnerMsg ? peerLabel : group.ownerDisplayName
                                              }
                                              timestamp={m.createdAt}
                                              compact
                                              onOpenLightbox={setLightbox}
                                            />
                                          )}
                                          {m.callMeta && (
                                            <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-[#F5F3FF] px-2 py-0.5 text-[11px] font-medium text-[#6D28D9]">
                                              <Phone className="h-3 w-3" aria-hidden="true" />
                                              <span>
                                                {m.callMeta.callType === 'video'
                                                  ? 'مكالمة فيديو'
                                                  : 'مكالمة صوتية'}{' '}
                                                • {callStatusText(m.callMeta.status).text} •{' '}
                                                {formatDuration(m.callMeta.durationSec)}
                                              </span>
                                            </p>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    }

                    if (item.itemType === 'call') {
                      const isVideo = item.payload.callType === 'video';
                      const isIncoming = item.payload.direction === 'incoming';
                      const statusInfo = callStatusText(item.payload.status);
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-[#FAFBFD]"
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F5F3FF] text-[#7C3AED] ring-1 ring-[#E6DCFB]">
                              {isVideo ? (
                                <Video className="h-4 w-4" aria-hidden="true" />
                              ) : isIncoming ? (
                                <PhoneIncoming className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <PhoneOutgoing className="h-4 w-4" aria-hidden="true" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-md bg-[#F5F3FF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#6D28D9]">
                                  {isVideo ? 'مكالمة فيديو' : 'مكالمة صوتية'}
                                </span>
                                <span className="text-[13px] font-semibold text-[#0D1117]">
                                  {isIncoming ? 'واردة من' : 'صادرة إلى'}{' '}
                                  {item.peerName || item.peerNumioNumber || 'مستخدم Salmy'}
                                </span>
                                {item.peerNumioNumber && item.peerName !== item.peerNumioNumber && (
                                  <span dir="ltr" className="text-[11px] text-[#687382] tabular-nums">
                                    ({item.peerNumioNumber})
                                  </span>
                                )}
                                <span
                                  className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold ${statusInfo.tone}`}
                                >
                                  {statusInfo.text}
                                </span>
                                <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-medium text-[#475569] tabular-nums">
                                  {formatDuration(Number(item.payload.durationSec ?? 0))}
                                </span>
                              </div>
                              <p className="mt-1 text-[11px] text-[#687382]">
                                وقت المكالمة: {formatDateTime(item.payload.createdAt)} • حُذفت:{' '}
                                {formatDateTime(item.deletedAt)}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => confirmDeleteSingle(item)}
                            className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-[#F0C7C3] bg-white px-2.5 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>حذف نهائي</span>
                          </button>
                        </div>
                      );
                    }

                    // Individual Message Card with immediate text + media preview
                    const scopeLabel =
                      item.payload.scope === 'everyone' ? 'حُذفت لدى الجميع' : 'حُذفت لدى المستخدم';
                    const isIncoming = item.payload.sender === 'them';
                    const peerLabel = item.peerName || item.peerNumioNumber || '—';
                    return (
                      <div key={item.id} className="p-4 hover:bg-[#FAFBFD]">
                        <div className="flex flex-wrap items-start justify-between gap-2.5">
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EFF4FF] text-[#1D63ED] ring-1 ring-[#D8E5FD]">
                              <MessageSquare className="h-4 w-4" aria-hidden="true" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-md bg-[#EFF4FF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#1D4ED8]">
                                  رسالة {isIncoming ? 'واردة' : 'صادرة'}
                                </span>
                                <span
                                  className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold ${
                                    item.payload.scope === 'everyone'
                                      ? 'bg-[#FFF2F0] text-[#B42318]'
                                      : 'bg-[#F1F5F9] text-[#475569]'
                                  }`}
                                >
                                  {scopeLabel}
                                </span>
                                <span className="text-[12px] text-[#525D6A]">
                                  مع: <strong className="font-semibold text-[#0D1117]">{peerLabel}</strong>
                                </span>
                                {item.peerNumioNumber && item.peerName !== item.peerNumioNumber && (
                                  <span dir="ltr" className="text-[11px] text-[#687382] tabular-nums">
                                    ({item.peerNumioNumber})
                                  </span>
                                )}
                              </div>

                              {item.payload.body && (
                                <div className="mt-2 max-w-[680px] rounded-xl border border-[#E4E8EE] bg-[#F8FAFC] px-3.5 py-2.5">
                                  <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[#0D1117]">
                                    {item.payload.body}
                                  </p>
                                </div>
                              )}

                              {item.payload.attachment && (
                                <TrashAttachmentView
                                  attachment={item.payload.attachment}
                                  authToken={authToken}
                                  ownerLabel={group.ownerDisplayName}
                                  peerLabel={peerLabel}
                                  timestamp={item.payload.createdAt || item.deletedAt}
                                  onOpenLightbox={setLightbox}
                                />
                              )}

                              {item.payload.callMeta && (
                                <p className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-[#F5F3FF] px-2 py-0.5 text-[11.5px] font-medium text-[#6D28D9]">
                                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>
                                    {item.payload.callMeta.callType === 'video'
                                      ? 'مكالمة فيديو'
                                      : 'مكالمة صوتية'}{' '}
                                    • {callStatusText(item.payload.callMeta.status).text} •{' '}
                                    {formatDuration(item.payload.callMeta.durationSec)}
                                  </span>
                                </p>
                              )}

                              <p className="mt-2 text-[11px] text-[#687382]">
                                أُرسلت: {formatDateTime(item.payload.createdAt)} • حُذفت:{' '}
                                {formatDateTime(item.deletedAt)}
                              </p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => confirmDeleteSingle(item)}
                            className="inline-flex h-7.5 items-center gap-1 rounded-lg border border-[#F0C7C3] bg-white px-2.5 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>حذف نهائي</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>

      {/* Fullscreen Image Lightbox Modal */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="معاينة الصورة المحذوفة"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightbox(null);
          }}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-[#080B12]/85 p-4 backdrop-blur-xs"
        >
          <div className="relative flex max-h-[92vh] w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0D1117] text-white shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-semibold" dir="auto">
                  {lightbox.name}
                </p>
                <p className="text-[11.5px] text-white/65">
                  {lightbox.ownerLabel} ↔ {lightbox.peerLabel} • {formatDateTime(lightbox.timestamp)}
                  {lightbox.sizeBytes ? ` • ${formatBytes(lightbox.sizeBytes)}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => downloadFromObjectUrl(lightbox.url, lightbox.name)}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 text-[12px] font-semibold text-white hover:bg-[#1652C9]"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>تحميل الصورة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  aria-label="إغلاق"
                  className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-black/40 p-4">
              <img
                src={lightbox.url}
                alt={lightbox.name}
                className="max-h-[75vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
