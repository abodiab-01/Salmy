import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  MessagesSquare,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  Search,
  Trash2,
  User,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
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
  onDeleteItem: (id: string) => Promise<void>;
  onClearUser: (ownerNumioNumber: string) => Promise<number>;
  onClearAll: () => Promise<number>;
  onRequestConfirm: (state: ConfirmRequest) => void;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

type ExportFormat = 'txt' | 'csv' | 'json';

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

function itemTypeLabel(type: AdminTrashItemType): string {
  if (type === 'thread') return 'محادثة';
  if (type === 'call') return 'مكالمة';
  return 'رسالة';
}

function callStatusText(status: string | undefined): { text: string; tone: string } {
  switch (status) {
    case 'completed':
      return { text: 'مكتملة', tone: 'bg-[#EEF6F0] text-[#17693E]' };
    case 'missed':
      return { text: 'فائتة', tone: 'bg-[#FFF5E8] text-[#9A5800]' };
    case 'declined':
    case 'rejected':
      return { text: 'مرفوضة', tone: 'bg-[#FFF2F0] text-[#B42318]' };
    case 'cancelled':
      return { text: 'ملغاة', tone: 'bg-[#F3F5F8] text-[#525D6A]' };
    case 'busy':
      return { text: 'مشغول', tone: 'bg-[#F3F5F8] text-[#525D6A]' };
    default:
      return { text: status || 'غير معروفة', tone: 'bg-[#F3F5F8] text-[#525D6A]' };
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
  lines.push('تقرير أرشيف المهملات — Numio');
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
  onDeleteItem,
  onClearUser,
  onClearAll,
  onRequestConfirm,
  onToast,
}: AdminTrashSectionProps) {
  const [expandedThreads, setExpandedThreads] = useState<Record<string, boolean>>({});
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [userExportMenu, setUserExportMenu] = useState<string | null>(null);

  const grouped = useMemo(() => groupAndSortTrashItems(items), [items]);

  const toggleThread = (id: string) => {
    setExpandedThreads((prev) => ({ ...prev, [id]: !prev[id] }));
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
        `numio-trash-${safeSlug}-${dateStamp}.json`,
        'application/json;charset=utf-8'
      );
      onToast('تم تحميل ملف JSON بنجاح.');
    } else if (format === 'csv') {
      triggerDownload(
        buildTrashCsv(targetGroups),
        `numio-trash-${safeSlug}-${dateStamp}.csv`,
        'text/csv;charset=utf-8'
      );
      onToast('تم تحميل جدول CSV بنجاح.');
    } else {
      triggerDownload(
        buildTrashTextReport(targetGroups, scopeLabel),
        `numio-trash-${safeSlug}-${dateStamp}.txt`,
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
      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E4E8EE] bg-white p-3.5">
          <div className="flex items-center justify-between text-[#687382]">
            <span className="text-[12px] font-medium">إجمالي المهملات</span>
            <Trash2 className="h-4 w-4 text-[#C0362C]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-[22px] font-bold text-[#0D1117] tabular-nums">
            {counts.total}
          </p>
          <p className="text-[11px] text-[#687382] tabular-nums">
            موزعة على {counts.usersCount} مستخدم
          </p>
        </div>

        <div className="rounded-xl border border-[#E4E8EE] bg-white p-3.5">
          <div className="flex items-center justify-between text-[#687382]">
            <span className="text-[12px] font-medium">الرسائل</span>
            <MessageSquare className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-[22px] font-bold text-[#0D1117] tabular-nums">
            {counts.messages}
          </p>
          <p className="text-[11px] text-[#687382]">رسائل فردية محذوفة</p>
        </div>

        <div className="rounded-xl border border-[#E4E8EE] bg-white p-3.5">
          <div className="flex items-center justify-between text-[#687382]">
            <span className="text-[12px] font-medium">المحادثات</span>
            <MessagesSquare className="h-4 w-4 text-[#0E7490]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-[22px] font-bold text-[#0D1117] tabular-nums">
            {counts.threads}
          </p>
          <p className="text-[11px] text-[#687382]">محادثات كاملة مؤرشَفة</p>
        </div>

        <div className="rounded-xl border border-[#E4E8EE] bg-white p-3.5">
          <div className="flex items-center justify-between text-[#687382]">
            <span className="text-[12px] font-medium">سجل المكالمات</span>
            <Phone className="h-4 w-4 text-[#7C3AED]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-[22px] font-bold text-[#0D1117] tabular-nums">
            {counts.calls}
          </p>
          <p className="text-[11px] text-[#687382]">مكالمات محذوفة من السجل</p>
        </div>
      </div>

      {/* Filter & Actions Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#E4E8EE] bg-white p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[210px] flex-1 max-w-[340px]">
            <Search
              className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder="بحث برقم المستخدم، الاسم، النص..."
              className="h-9 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] pl-8 pr-8 text-[12.5px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                aria-label="مسح البحث"
                className="absolute left-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#475569]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-[#F1F5F9] p-1">
            {(
              [
                { id: 'all', label: 'الكل' },
                { id: 'message', label: 'الرسائل' },
                { id: 'thread', label: 'المحادثات' },
                { id: 'call', label: 'المكالمات' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onTypeFilterChange(opt.id)}
                className={`h-7 rounded-md px-2.5 text-[12px] font-medium transition-colors ${
                  typeFilter === opt.id
                    ? 'bg-white text-[#0D1117] shadow-xs'
                    : 'text-[#525D6A] hover:text-[#0D1117]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Export Dropdown */}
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
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setExportMenuOpen(false)}
                />
                <div className="absolute left-0 top-10 z-30 w-56 overflow-hidden rounded-xl border border-[#E4E8EE] bg-white p-1.5 shadow-xl">
                  <button
                    type="button"
                    onClick={() =>
                      handleExport('txt', grouped, currentScopeSlug, currentScopeLabel)
                    }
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
                    onClick={() =>
                      handleExport('csv', grouped, currentScopeSlug, currentScopeLabel)
                    }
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
                    onClick={() =>
                      handleExport('json', grouped, currentScopeSlug, currentScopeLabel)
                    }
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
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#F0C7C3] bg-[#FFF5F4] px-3 text-[12.5px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE8E6] disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>إفراغ المهملات</span>
          </button>
        </div>
      </div>

      {/* Main Two-Column Content */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Users Directory Sidebar (Sorted by User) */}
        <div className="space-y-2.5 lg:col-span-4 xl:col-span-3">
          <div className="rounded-xl border border-[#E4E8EE] bg-white p-3">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-[#0D1117]">
                <Users className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                <span>فرز حسب المستخدم</span>
              </h3>
              <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-semibold text-[#475569] tabular-nums">
                {users.length}
              </span>
            </div>

            <div className="space-y-1.5 max-h-[540px] overflow-y-auto pl-0.5">
              <button
                type="button"
                onClick={() => onOwnerFilterChange('all')}
                className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-right transition-colors ${
                  ownerFilter === 'all'
                    ? 'border-[#1D63ED] bg-[#EFF4FF] text-[#1D4ED8]'
                    : 'border-transparent bg-[#F8FAFC] text-[#0D1117] hover:bg-[#F1F5F9]'
                }`}
              >
                <span className="text-[12.5px] font-semibold">جميع المستخدمين</span>
                <span className="rounded-md bg-white px-1.5 py-0.5 text-[11px] font-bold text-[#0D1117] tabular-nums shadow-xs">
                  {counts.total}
                </span>
              </button>

              {users.length === 0 && (
                <p className="px-2 py-6 text-center text-[12px] text-[#687382]">
                  لا توجد بيانات محذوفة حالياً
                </p>
              )}

              {users.map((u) => {
                const active = ownerFilter === u.ownerNumioNumber;
                return (
                  <div
                    key={u.ownerNumioNumber}
                    className={`rounded-lg border p-2.5 transition-colors ${
                      active
                        ? 'border-[#1D63ED] bg-[#EFF4FF]/70'
                        : 'border-[#EEF1F5] bg-white hover:border-[#DCE2EA]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOwnerFilterChange(u.ownerNumioNumber)}
                      className="w-full text-right"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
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
                        <span className="shrink-0 rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-bold text-[#0D1117] tabular-nums">
                          {u.total}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1 text-[10.5px] text-[#525D6A]">
                        {u.threads > 0 && (
                          <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[#0E7490] tabular-nums">
                            {u.threads} محادثة
                          </span>
                        )}
                        {u.messages > 0 && (
                          <span className="rounded bg-[#EFF4FF] px-1.5 py-0.5 text-[#1D4ED8] tabular-nums">
                            {u.messages} رسالة
                          </span>
                        )}
                        {u.calls > 0 && (
                          <span className="rounded bg-[#F5F3FF] px-1.5 py-0.5 text-[#6D28D9] tabular-nums">
                            {u.calls} مكالمة
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="mt-2 flex items-center justify-between border-t border-[#EEF1F5] pt-1.5">
                      <span className="text-[10.5px] text-[#94A3B8]">
                        {formatDateTime(u.latestDeletedAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          confirmClearUser(u.ownerNumioNumber, u.ownerDisplayName, u.total)
                        }
                        title="حذف جميع مهملات هذا المستخدم"
                        className="inline-flex h-6 w-6 items-center justify-center rounded text-[#B42318] hover:bg-[#FFF0EE]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Grouped Items List */}
        <div className="space-y-4 lg:col-span-8 xl:col-span-9">
          {loading ? (
            <div className="rounded-xl border border-[#E4E8EE] bg-white p-10 text-center text-[13px] text-[#687382]">
              جاري تحميل قسم المهملات...
            </div>
          ) : grouped.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[#DCE2EA] bg-white px-6 py-14 text-center">
              <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-full bg-[#F1F5F9] text-[#687382]">
                <Trash2 className="h-5 w-5" aria-hidden="true" />
              </span>
              <h3 className="text-[14.5px] font-bold text-[#0D1117]">
                سلة المهملات فارغة
              </h3>
              <p className="mt-1 max-w-[360px] text-[12.5px] text-[#687382]">
                عند قيام أي مستخدم بحذف رسالة أو محادثة أو سجل مكالمات ستُحذف لديه نهائياً وتظهر نسخة مرتبة هنا.
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <section
                key={group.ownerNumioNumber}
                className="overflow-hidden rounded-xl border border-[#E4E8EE] bg-white"
              >
                {/* User Group Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] bg-[#F8FAFC] px-4 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EFF4FF] text-[#1D63ED]">
                      <User className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h4 className="truncate text-[14px] font-bold text-[#0D1117]">
                        {group.ownerDisplayName}
                      </h4>
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#687382]">
                        <span dir="ltr" className="tabular-nums">
                          {group.ownerNumioNumber}
                        </span>
                        <span>•</span>
                        <span className="tabular-nums">{group.allItems.length} عنصر</span>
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
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[11.5px] font-semibold text-[#0D1117] hover:border-[#1D63ED]/40 hover:text-[#1D63ED]"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>تحميل</span>
                      </button>

                      {userExportMenu === group.ownerNumioNumber && (
                        <>
                          <div
                            className="fixed inset-0 z-20"
                            onClick={() => setUserExportMenu(null)}
                          />
                          <div className="absolute left-0 top-9 z-30 w-44 overflow-hidden rounded-xl border border-[#E4E8EE] bg-white p-1 shadow-xl">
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
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#F0C7C3] bg-white px-2.5 text-[11.5px] font-semibold text-[#B42318] hover:bg-[#FFF5F4]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>حذف الكل</span>
                    </button>
                  </div>
                </div>

                {/* Items sorted inside user group */}
                <div className="divide-y divide-[#EEF1F5]">
                  {group.allItems.map((item) => {
                    if (item.itemType === 'thread') {
                      const msgs = Array.isArray(item.payload.messages)
                        ? item.payload.messages
                        : [];
                      const expanded = Boolean(expandedThreads[item.id]);
                      return (
                        <div key={item.id} className="p-3.5">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0 flex-1">
                              <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#ECFEFF] text-[#0E7490]">
                                <MessagesSquare className="h-3.5 w-3.5" aria-hidden="true" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#0E7490]">
                                    محادثة كاملة
                                  </span>
                                  <span className="text-[13px] font-semibold text-[#0D1117]">
                                    {item.title}
                                  </span>
                                  <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10.5px] font-medium text-[#525D6A] tabular-nums">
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
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#DCE2EA] bg-[#F8FAFC] px-2 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#EFF4FF]"
                                >
                                  {expanded ? (
                                    <>
                                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>إخفاء الرسائل</span>
                                    </>
                                  ) : (
                                    <>
                                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>عرض الرسائل</span>
                                    </>
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => confirmDeleteSingle(item)}
                                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#F0C7C3] bg-white px-2 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>حذف نهائي</span>
                              </button>
                            </div>
                          </div>

                          {expanded && msgs.length > 0 && (
                            <div className="mt-3 max-h-80 space-y-1.5 overflow-y-auto rounded-lg border border-[#E4E8EE] bg-[#F8FAFC] p-3">
                              {msgs.map((m) => (
                                <div
                                  key={m.id}
                                  className={`rounded-lg border px-3 py-2 text-[12px] ${
                                    m.sender === 'me'
                                      ? 'border-[#D3E2FE] bg-[#EFF4FF]'
                                      : 'border-[#E4E8EE] bg-white'
                                  }`}
                                >
                                  <div className="mb-0.5 flex items-center justify-between gap-2 text-[10.5px] text-[#687382]">
                                    <span className="font-semibold text-[#0D1117]">
                                      {m.sender === 'me'
                                        ? group.ownerDisplayName
                                        : item.peerName || item.peerNumioNumber || 'الطرف الآخر'}
                                    </span>
                                    <span>{formatDateTime(m.createdAt)}</span>
                                  </div>
                                  {m.deletedForAll ? (
                                    <p className="italic text-[#94A3B8]">
                                      تم حذف هذه الرسالة لدى الجميع
                                    </p>
                                  ) : (
                                    <>
                                      {m.body && (
                                        <p className="whitespace-pre-wrap break-words text-[#0D1117]">
                                          {m.body}
                                        </p>
                                      )}
                                      {m.attachment && (
                                        <p className="mt-1 inline-flex items-center gap-1 rounded bg-white/80 px-1.5 py-0.5 text-[11px] text-[#475569]">
                                          {m.attachment.kind === 'image' ? (
                                            <ImageIcon className="h-3 w-3" aria-hidden="true" />
                                          ) : m.attachment.kind === 'audio' ? (
                                            <FileAudio className="h-3 w-3" aria-hidden="true" />
                                          ) : (
                                            <FileText className="h-3 w-3" aria-hidden="true" />
                                          )}
                                          <span>{attachmentLabel(m.attachment)}</span>
                                        </p>
                                      )}
                                      {m.callMeta && (
                                        <p className="mt-1 text-[11px] text-[#6D28D9]">
                                          {m.callMeta.callType === 'video'
                                            ? 'مكالمة فيديو'
                                            : 'مكالمة صوتية'}{' '}
                                          • {callStatusText(m.callMeta.status).text} •{' '}
                                          {formatDuration(m.callMeta.durationSec)}
                                        </p>
                                      )}
                                    </>
                                  )}
                                </div>
                              ))}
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
                          className="flex flex-wrap items-start justify-between gap-2 p-3.5"
                        >
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#F5F3FF] text-[#7C3AED]">
                              {isVideo ? (
                                <Video className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : isIncoming ? (
                                <PhoneIncoming className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <PhoneOutgoing className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded bg-[#F5F3FF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#6D28D9]">
                                  {isVideo ? 'مكالمة فيديو' : 'مكالمة صوتية'}
                                </span>
                                <span className="text-[12.5px] font-semibold text-[#0D1117]">
                                  {isIncoming ? 'واردة من' : 'صادرة إلى'}{' '}
                                  {item.peerName || item.peerNumioNumber || 'مستخدم Numio'}
                                </span>
                                {item.peerNumioNumber &&
                                  item.peerName !== item.peerNumioNumber && (
                                    <span
                                      dir="ltr"
                                      className="text-[11px] text-[#687382] tabular-nums"
                                    >
                                      ({item.peerNumioNumber})
                                    </span>
                                  )}
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${statusInfo.tone}`}
                                >
                                  {statusInfo.text}
                                </span>
                                <span className="text-[11px] font-medium text-[#525D6A] tabular-nums">
                                  المدة: {formatDuration(Number(item.payload.durationSec ?? 0))}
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
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#F0C7C3] bg-white px-2 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            <span>حذف نهائي</span>
                          </button>
                        </div>
                      );
                    }

                    // Message item
                    const scopeLabel =
                      item.payload.scope === 'everyone' ? 'حُذفت لدى الجميع' : 'حُذفت لدى المستخدم';
                    const isIncoming = item.payload.sender === 'them';
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-start justify-between gap-2 p-3.5"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#EFF4FF] text-[#1D63ED]">
                            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-[#EFF4FF] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#1D4ED8]">
                                رسالة {isIncoming ? 'واردة' : 'صادرة'}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                                  item.payload.scope === 'everyone'
                                    ? 'bg-[#FFF2F0] text-[#B42318]'
                                    : 'bg-[#F1F5F9] text-[#475569]'
                                }`}
                              >
                                {scopeLabel}
                              </span>
                              <span className="text-[11.5px] text-[#525D6A]">
                                الطرف الآخر: {item.peerName || item.peerNumioNumber || '—'}
                              </span>
                              {item.peerNumioNumber &&
                                item.peerName !== item.peerNumioNumber && (
                                  <span
                                    dir="ltr"
                                    className="text-[11px] text-[#687382] tabular-nums"
                                  >
                                    ({item.peerNumioNumber})
                                  </span>
                                )}
                            </div>
                            {item.payload.body && (
                              <p className="mt-1.5 whitespace-pre-wrap break-words rounded-lg bg-[#F8FAFC] px-2.5 py-1.5 text-[12.5px] text-[#0D1117]">
                                {item.payload.body}
                              </p>
                            )}
                            {item.payload.attachment && (
                              <p className="mt-1 inline-flex items-center gap-1 rounded bg-[#F1F5F9] px-2 py-0.5 text-[11px] text-[#475569]">
                                {item.payload.attachment.kind === 'image' ? (
                                  <ImageIcon className="h-3 w-3" aria-hidden="true" />
                                ) : item.payload.attachment.kind === 'audio' ? (
                                  <FileAudio className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <FileText className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>{attachmentLabel(item.payload.attachment)}</span>
                              </p>
                            )}
                            {item.payload.callMeta && (
                              <p className="mt-1 text-[11.5px] text-[#6D28D9]">
                                {item.payload.callMeta.callType === 'video'
                                  ? 'مكالمة فيديو'
                                  : 'مكالمة صوتية'}{' '}
                                • {callStatusText(item.payload.callMeta.status).text} •{' '}
                                {formatDuration(item.payload.callMeta.durationSec)}
                              </p>
                            )}
                            <p className="mt-1 text-[11px] text-[#687382]">
                              تاريخ الإرسال: {formatDateTime(item.payload.createdAt)} • حُذفت:{' '}
                              {formatDateTime(item.deletedAt)}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => confirmDeleteSingle(item)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-[#F0C7C3] bg-white px-2 text-[11.5px] font-medium text-[#B42318] hover:bg-[#FFF5F4]"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          <span>حذف نهائي</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
