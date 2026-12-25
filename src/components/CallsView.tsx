import { useEffect, useMemo, useState } from 'react';
import {
  MessageSquare,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { ApiCallLogItem, ApiError } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { CallType } from '../lib/useRealtime';
import { VerifiedBadge } from './VerifiedBadge';

type CallFilter = 'all' | 'missed' | 'outgoing' | 'incoming';

interface CallPeerTarget {
  threadId?: string;
  peerUserId?: string | null;
  name: string;
  number: string | null;
  initials: string;
}

interface CallsViewProps {
  calls: ApiCallLogItem[];
  onlineUserIds: Set<string>;
  blockedNumbers: Set<string>;
  loading: boolean;
  error: string;
  onStartCall: (type: CallType, peer: CallPeerTarget) => void;
  onOpenChat: (entry: ApiCallLogItem) => void;
  onRetry: () => void;
  onClearAll: () => Promise<void>;
}

const AVATAR_TONES = [
  'bg-[#EBF2FF] text-[#1D63ED]',
  'bg-[#ECFDF5] text-[#047857]',
  'bg-[#F1F5F9] text-[#334155]',
  'bg-[#FEF3C7] text-[#B45309]',
  'bg-[#F3E8FF] text-[#6D28D9]',
  'bg-[#E0F2FE] text-[#0369A1]',
];

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function getPeerInitials(name: string, number: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed === number) return 'N';
  return trimmed.slice(0, 1).toUpperCase() || 'N';
}

function formatNumioNumber(num: string): string {
  const digits = num.replace(/\D/g, '');
  if (digits.length !== 11) return num;
  return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatCallTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function getDayGroupLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'مكالمات سابقة';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfEntry = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfEntry) / 86_400_000);
  if (diffDays <= 0) return 'اليوم';
  if (diffDays === 1) return 'أمس';
  try {
    return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
  } catch {
    return 'مكالمات سابقة';
  }
}

function isMissedLike(entry: ApiCallLogItem): boolean {
  return (
    entry.direction === 'incoming' &&
    (entry.status === 'missed' || entry.status === 'busy' || entry.status === 'cancelled')
  );
}

function getStatusLabel(entry: ApiCallLogItem): string {
  const typeLabel = entry.callType === 'video' ? 'مكالمة فيديو' : 'مكالمة صوتية';
  if (entry.status === 'completed') {
    return `${typeLabel} · ${formatDuration(entry.durationSec)}`;
  }
  if (entry.status === 'missed') {
    return entry.direction === 'incoming' ? `${typeLabel} فائتة` : 'لم يتم الرد';
  }
  if (entry.status === 'declined') {
    return entry.direction === 'incoming' ? 'مكالمة مرفوضة' : 'تم رفض المكالمة';
  }
  if (entry.status === 'busy') {
    return 'الخط مشغول';
  }
  return entry.direction === 'outgoing' ? 'مكالمة ملغاة' : `${typeLabel} فائتة`;
}

export function CallsView({
  calls,
  onlineUserIds,
  blockedNumbers,
  loading,
  error,
  onStartCall,
  onOpenChat,
  onRetry,
  onClearAll,
}: CallsViewProps) {
  const [filter, setFilter] = useState<CallFilter>('all');
  const [search, setSearch] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState('');

  useEffect(() => {
    if (!confirmClearOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !clearing) {
        setConfirmClearOpen(false);
        setClearError('');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmClearOpen, clearing]);

  const handleConfirmClearAll = async () => {
    if (clearing) return;
    setClearing(true);
    setClearError('');
    try {
      await onClearAll();
      setConfirmClearOpen(false);
    } catch (err) {
      setClearError(
        err instanceof ApiError ? err.message : 'تعذر مسح سجل المكالمات، حاول مجدداً.'
      );
    } finally {
      setClearing(false);
    }
  };

  const counts = useMemo(() => {
    let missed = 0;
    let outgoing = 0;
    let incoming = 0;
    for (const c of calls) {
      if (isMissedLike(c)) missed += 1;
      if (c.direction === 'outgoing') outgoing += 1;
      else incoming += 1;
    }
    return { all: calls.length, missed, outgoing, incoming };
  }, [calls]);

  const filteredCalls = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = toEnglishDigits(search).replace(/\D/g, '');
    return calls.filter((entry) => {
      if (filter === 'missed' && !isMissedLike(entry)) return false;
      if (filter === 'outgoing' && entry.direction !== 'outgoing') return false;
      if (filter === 'incoming' && entry.direction !== 'incoming') return false;
      if (!q && !qDigits) return true;
      const matchesName = entry.peerName.toLowerCase().includes(q);
      const matchesNum = qDigits ? entry.peerNumioNumber.includes(qDigits) : false;
      return matchesName || matchesNum;
    });
  }, [calls, filter, search]);

  const groupedCalls = useMemo(() => {
    const groups: Array<{ label: string; items: ApiCallLogItem[] }> = [];
    for (const item of filteredCalls) {
      const label = getDayGroupLabel(item.createdAt);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.items.push(item);
      } else {
        groups.push({ label, items: [item] });
      }
    }
    return groups;
  }, [filteredCalls]);

  const filterTabs: Array<{ id: CallFilter; label: string; count: number }> = [
    { id: 'all', label: 'الكل', count: counts.all },
    { id: 'missed', label: 'فائتة', count: counts.missed },
    { id: 'outgoing', label: 'صادرة', count: counts.outgoing },
    { id: 'incoming', label: 'واردة', count: counts.incoming },
  ];

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#F4F5F7]">
      {/* Fixed Architectural Search, Clear Action & Underline Tabs */}
      <div className="z-20 shrink-0 border-b border-[#DCE0E7] bg-white">
        <div className="mx-auto w-full max-w-[820px] px-4 pt-3 sm:px-6">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search
                className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ابحث بالاسم أو رقم Salmy..."
                className="h-10 w-full rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] pl-9 pr-10 text-[13.5px] text-[#080B12] placeholder:text-[#7A8699] transition-colors focus:border-[#080B12] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="مسح البحث"
                  className="absolute left-2.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[#64748B] transition hover:bg-[#E2E6EC] hover:text-[#080B12]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {calls.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setClearError('');
                  setConfirmClearOpen(true);
                }}
                aria-label="مسح سجل المكالمات بالكامل"
                title="مسح سجل المكالمات بالكامل"
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DCE0E7] bg-white px-3 text-[12.5px] font-medium text-[#525D6A] transition-colors hover:border-[#F3D3CF] hover:bg-[#FFF5F4] hover:text-[#DC2626] active:bg-[#FEE2E2]"
              >
                <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>مسح الكل</span>
              </button>
            )}
          </div>

          <div
            className="mt-2 grid grid-cols-4 gap-1"
            role="tablist"
            aria-label="تصفية سجل المكالمات"
          >
            {filterTabs.map((tab) => {
              const active = filter === tab.id;
              const isMissedTab = tab.id === 'missed' && tab.count > 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(tab.id)}
                  className={`relative -mb-px flex h-10 items-center justify-center gap-1.5 border-b-2 px-2 text-[12.5px] transition-colors ${
                    active
                      ? isMissedTab
                        ? 'border-[#DC2626] font-semibold text-[#DC2626]'
                        : 'border-[#1D63ED] font-semibold text-[#080B12]'
                      : 'border-transparent font-medium text-[#64748B] hover:text-[#080B12]'
                  }`}
                >
                  <span className="truncate">{tab.label}</span>
                  <span
                    className={`font-id text-[11px] ${
                      active
                        ? isMissedTab
                          ? 'text-[#DC2626]'
                          : 'text-[#1D63ED]'
                        : 'text-[#94A3B8]'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Dedicated Scrollable Call Log Pane */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [-webkit-overflow-scrolling:touch]">
        <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col px-4 pb-10 pt-4 sm:px-6">
        {error && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12.5px] text-[#B91C1C]">
            <span>{error}</span>
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 rounded-lg bg-white px-2.5 py-1 text-[12px] font-semibold text-[#B91C1C] ring-1 ring-[#FECACA] transition hover:bg-[#FEE2E2]"
            >
              إعادة المحاولة
            </button>
          </div>
        )}

        {loading && calls.length === 0 ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="flex h-[68px] animate-pulse items-center gap-3 rounded-2xl border border-[#E5E9F0] bg-white px-3.5"
              >
                <div className="h-11 w-11 shrink-0 rounded-full bg-[#E5E9F0]" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 rounded bg-[#E5E9F0]" />
                  <div className="h-2.5 w-44 rounded bg-[#F1F5F9]" />
                </div>
              </div>
            ))}
          </div>
        ) : groupedCalls.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EFF4FF] text-[#1D63ED]">
              {filter === 'missed' ? (
                <PhoneMissed className="h-6 w-6" aria-hidden="true" />
              ) : (
                <Phone className="h-6 w-6" aria-hidden="true" />
              )}
            </div>
            <p className="mt-4 text-[14.5px] font-semibold text-[#0D1117]">
              {search
                ? 'لا توجد مكالمات مطابقة للبحث'
                : filter === 'missed'
                  ? 'لا توجد مكالمات فائتة'
                  : filter === 'outgoing'
                    ? 'لا توجد مكالمات صادرة بعد'
                    : filter === 'incoming'
                      ? 'لا توجد مكالمات واردة بعد'
                      : 'سجل المكالمات فارغ'}
            </p>
            <p className="mt-1 max-w-[260px] text-[12.5px] leading-relaxed text-[#64748B]">
              {search
                ? 'جرّب البحث باسم آخر أو رقم مختلف.'
                : 'ستظهر هنا جميع المكالمات الصوتية ومكالمات الفيديو فور انتهائها.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {groupedCalls.map((group) => (
              <section key={group.label}>
                <h2 className="mb-1.5 px-1.5 text-[11.5px] font-semibold text-[#64748B]">
                  {group.label}
                </h2>
                <div className="overflow-hidden rounded-xl border border-[#DCE0E7] bg-white divide-y divide-[#EEF1F5]">
                  {group.items.map((entry) => {
                    const missed = isMissedLike(entry);
                    const declined = entry.status === 'declined';
                    const isOnline = Boolean(entry.peerUserId && onlineUserIds.has(entry.peerUserId));
                    const isBlocked = Boolean(
                      entry.peerNumioNumber && blockedNumbers.has(entry.peerNumioNumber)
                    );
                    const initials = getPeerInitials(entry.peerName, entry.peerNumioNumber);
                    const isUnnamedNumber = entry.peerName === entry.peerNumioNumber;
                    const StatusIcon = missed
                      ? PhoneMissed
                      : declined
                        ? PhoneOff
                        : entry.direction === 'outgoing'
                          ? PhoneOutgoing
                          : PhoneIncoming;

                    return (
                      <div
                        key={entry.id}
                        className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-[#F8FAFC] sm:px-3.5"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenChat(entry)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-right"
                        >
                          <span className="relative shrink-0">
                            <span
                              className={`flex h-11 w-11 items-center justify-center rounded-full text-[15px] font-semibold ${getAvatarTone(
                                entry.peerNumioNumber || entry.peerName
                              )}`}
                            >
                              {initials}
                            </span>
                            {isOnline && !isBlocked && (
                              <span
                                className="absolute bottom-0 left-0 h-3 w-3 rounded-full border-2 border-white bg-[#10B981]"
                                aria-label="متصل الآن"
                              />
                            )}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`flex min-w-0 items-center gap-1 text-[14px] font-semibold ${
                                  isUnnamedNumber ? 'font-id tracking-[0.03em]' : ''
                                } ${missed ? 'text-[#DC2626]' : 'text-[#080B12]'}`}
                                dir={isUnnamedNumber ? 'ltr' : 'auto'}
                              >
                                <span className="truncate">
                                  {isUnnamedNumber
                                    ? formatNumioNumber(entry.peerNumioNumber)
                                    : entry.peerName}
                                </span>
                                {entry.isVerified && <VerifiedBadge size="xs" />}
                              </span>
                              <span className="font-id shrink-0 text-[11px] text-[#7A8699]">
                                {formatCallTime(entry.createdAt)}
                              </span>
                            </div>

                            <div className="mt-0.5 flex items-center gap-1.5 text-[12px]">
                              <StatusIcon
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  missed || declined
                                    ? 'text-[#DC2626]'
                                    : entry.status === 'completed'
                                      ? 'text-[#059669]'
                                      : 'text-[#64748B]'
                                }`}
                                aria-hidden="true"
                              />
                              <span
                                className={`truncate ${
                                  missed ? 'font-medium text-[#DC2626]' : 'text-[#64748B]'
                                }`}
                              >
                                {getStatusLabel(entry)}
                              </span>
                              {!isUnnamedNumber && !entry.isNamedAccount && entry.peerNumioNumber && (
                                <span
                                  dir="ltr"
                                  className="font-id hidden shrink-0 text-[11px] text-[#94A3B8] sm:inline"
                                >
                                  · {formatNumioNumber(entry.peerNumioNumber)}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenChat(entry)}
                            aria-label={`فتح المحادثة مع ${entry.peerName}`}
                            title="فتح المحادثة"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[#64748B] transition hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
                          >
                            <MessageSquare className="h-[17px] w-[17px]" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={isBlocked || !entry.peerUserId}
                            onClick={() =>
                              onStartCall(entry.callType, {
                                threadId: entry.threadId ?? undefined,
                                peerUserId: entry.peerUserId,
                                name: entry.peerName,
                                number: entry.peerNumioNumber || null,
                                initials,
                              })
                            }
                            aria-label={
                              entry.callType === 'video' ? 'إعادة مكالمة فيديو' : 'إعادة مكالمة صوتية'
                            }
                            title={
                              isBlocked
                                ? 'هذا الرقم محظور'
                                : entry.callType === 'video'
                                  ? 'مكالمة فيديو'
                                  : 'مكالمة صوتية'
                            }
                            className={`inline-flex h-9 w-9 items-center justify-center rounded-xl transition ${
                              isBlocked || !entry.peerUserId
                                ? 'cursor-not-allowed text-[#CBD5E1]'
                                : missed
                                  ? 'bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                                  : 'bg-[#EFF4FF] text-[#1D63ED] hover:bg-[#DCE7FF]'
                            }`}
                          >
                            {entry.callType === 'video' ? (
                              <Video className="h-[17px] w-[17px]" aria-hidden="true" />
                            ) : (
                              <Phone className="h-[17px] w-[17px]" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* Obsidian & Paper Clear Call History Confirmation Dialog */}
      {confirmClearOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B12]/65 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-calls-dialog-title"
          onClick={() => {
            if (!clearing) {
              setConfirmClearOpen(false);
              setClearError('');
            }
          }}
        >
          <div
            className="animate-modal-enter w-full max-w-[400px] overflow-hidden rounded-xl border border-[#DCE0E7] bg-white shadow-[0_28px_60px_-20px_rgba(8,11,18,0.45)]"
            role="alertdialog"
            aria-describedby="clear-calls-dialog-desc"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Obsidian Header Strip */}
            <div className="numio-obsidian-grid flex items-center justify-between border-b border-white/10 bg-[#080B12] px-5 py-4 text-white">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/15 text-[#FCA5A5]">
                  <Trash2 className="h-[18px] w-[18px]" aria-hidden="true" />
                </span>
                <div>
                  <h2
                    id="clear-calls-dialog-title"
                    className="text-[15px] font-semibold text-white"
                  >
                    مسح سجل المكالمات بالكامل
                  </h2>
                  <p className="font-id text-[11px] text-white/60">
                    {calls.length} سجل
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={clearing}
                onClick={() => {
                  setConfirmClearOpen(false);
                  setClearError('');
                }}
                aria-label="إغلاق"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-white/65 transition hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Body */}
            <div className="px-5 py-4">
              <p
                id="clear-calls-dialog-desc"
                className="text-[13.5px] leading-relaxed text-[#334155]"
              >
                هل تريد حذف جميع المكالمات الصادرة والواردة والفائتة من سجلك؟ لن يؤثر ذلك على
                سجل الطرف الآخر ولا يمكن التراجع عن هذا الإجراء.
              </p>

              {clearError && (
                <p
                  className="mt-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12.5px] font-medium text-[#B91C1C]"
                  role="alert"
                >
                  {clearError}
                </p>
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 border-t border-[#E6EAF0] bg-[#F4F5F7] px-5 py-3">
              <button
                type="button"
                disabled={clearing}
                onClick={() => {
                  setConfirmClearOpen(false);
                  setClearError('');
                }}
                className="inline-flex h-9.5 items-center justify-center rounded-lg border border-[#CFD6E0] bg-white px-4 text-[13px] font-medium text-[#080B12] transition hover:bg-[#F8FAFC] disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleConfirmClearAll()}
                className="inline-flex h-9.5 items-center justify-center gap-1.5 rounded-lg bg-[#DC2626] px-4 text-[13px] font-semibold text-white transition hover:bg-[#B91C1C] disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{clearing ? 'جاري المسح...' : 'مسح السجل بالكامل'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
