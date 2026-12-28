import { useEffect, useMemo, useState } from 'react';
import {
  MessageSquare,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { ApiCallLogItem, ApiError } from '../lib/api';
import { Language, useLanguage } from '../lib/i18n';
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

function formatCallTime(iso: string, lang: Language): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleTimeString(lang === 'en' ? 'en-US' : 'ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function getDayGroupLabel(iso: string, lang: Language): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return lang === 'en' ? 'Earlier calls' : 'مكالمات سابقة';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfEntry = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfEntry) / 86_400_000);
  if (diffDays <= 0) return lang === 'en' ? 'Today' : 'اليوم';
  if (diffDays === 1) return lang === 'en' ? 'Yesterday' : 'أمس';
  try {
    return d.toLocaleDateString(lang === 'en' ? 'en-US' : 'ar-EG', {
      day: 'numeric',
      month: 'long',
    });
  } catch {
    return lang === 'en' ? 'Earlier calls' : 'مكالمات سابقة';
  }
}

function isMissedLike(entry: ApiCallLogItem): boolean {
  return (
    entry.direction === 'incoming' &&
    (entry.status === 'missed' || entry.status === 'busy' || entry.status === 'cancelled')
  );
}

function getStatusLabel(entry: ApiCallLogItem, lang: Language): string {
  const isEn = lang === 'en';
  const typeLabel =
    entry.callType === 'video'
      ? isEn
        ? 'Video call'
        : 'مكالمة فيديو'
      : isEn
        ? 'Voice call'
        : 'مكالمة صوتية';
  if (entry.status === 'completed') {
    return `${typeLabel} · ${formatDuration(entry.durationSec)}`;
  }
  if (entry.status === 'missed') {
    return entry.direction === 'incoming'
      ? isEn
        ? `Missed ${entry.callType === 'video' ? 'video' : 'voice'} call`
        : `${typeLabel} فائتة`
      : isEn
        ? 'No answer'
        : 'لم يتم الرد';
  }
  if (entry.status === 'declined') {
    return entry.direction === 'incoming'
      ? isEn
        ? 'Declined call'
        : 'مكالمة مرفوضة'
      : isEn
        ? 'Call declined'
        : 'تم رفض المكالمة';
  }
  if (entry.status === 'busy') {
    return isEn ? 'Line busy' : 'الخط مشغول';
  }
  return entry.direction === 'outgoing'
    ? isEn
      ? 'Cancelled call'
      : 'مكالمة ملغاة'
    : isEn
      ? `Missed ${entry.callType === 'video' ? 'video' : 'voice'} call`
      : `${typeLabel} فائتة`;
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
  const { lang, tx } = useLanguage();
  const [filter, setFilter] = useState<CallFilter>('all');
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
        err instanceof ApiError
          ? err.message
          : tx('تعذر مسح سجل المكالمات، حاول مجدداً.', 'Could not clear call log. Please try again.')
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
    return calls.filter((entry) => {
      if (filter === 'missed' && !isMissedLike(entry)) return false;
      if (filter === 'outgoing' && entry.direction !== 'outgoing') return false;
      if (filter === 'incoming' && entry.direction !== 'incoming') return false;
      return true;
    });
  }, [calls, filter]);

  const groupedCalls = useMemo(() => {
    const groups: Array<{ label: string; items: ApiCallLogItem[] }> = [];
    for (const item of filteredCalls) {
      const label = getDayGroupLabel(item.createdAt, lang);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.items.push(item);
      } else {
        groups.push({ label, items: [item] });
      }
    }
    return groups;
  }, [filteredCalls, lang]);

  const filterTabs: Array<{ id: CallFilter; label: string; count: number }> = [
    { id: 'all', label: tx('الكل', 'All'), count: counts.all },
    { id: 'missed', label: tx('فائتة', 'Missed'), count: counts.missed },
    { id: 'outgoing', label: tx('صادرة', 'Outgoing'), count: counts.outgoing },
    { id: 'incoming', label: tx('واردة', 'Incoming'), count: counts.incoming },
  ];

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[#F4F5F7]">
      {/* Fixed Compact Header, Clear Action & Underline Tabs */}
      <div className="z-20 shrink-0 border-b border-[#DCE0E7] bg-white">
        <div className="mx-auto w-full max-w-[820px] px-3 sm:px-5">
          {calls.length > 0 && (
            <div className="flex items-center justify-between gap-2 pt-2 pb-0.5">
              <span className="text-[12px] font-semibold text-[#080B12]">
                {tx('سجل المكالمات', 'Call log')}
              </span>
              <button
                type="button"
                onClick={() => {
                  setClearError('');
                  setConfirmClearOpen(true);
                }}
                aria-label={tx('مسح سجل المكالمات بالكامل', 'Clear entire call log')}
                title={tx('مسح سجل المكالمات بالكامل', 'Clear entire call log')}
                className="inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-[#DCE0E7] bg-white px-2 text-[11px] font-medium text-[#525D6A] transition-colors hover:border-[#F3D3CF] hover:bg-[#FFF5F4] hover:text-[#DC2626] active:bg-[#FEE2E2]"
              >
                <Trash2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{tx('مسح الكل', 'Clear all')}</span>
              </button>
            </div>
          )}

          <div
            className="grid grid-cols-4 gap-1"
            role="tablist"
            aria-label={tx('تصفية سجل المكالمات', 'Filter call log')}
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
                  className={`relative -mb-px flex h-9 items-center justify-center gap-1.5 border-b-2 px-1.5 text-[12px] transition-colors ${
                    active
                      ? isMissedTab
                        ? 'border-[#DC2626] font-semibold text-[#DC2626]'
                        : 'border-[#1D63ED] font-semibold text-[#080B12]'
                      : 'border-transparent font-medium text-[#64748B] hover:text-[#080B12]'
                  }`}
                >
                  <span className="truncate">{tab.label}</span>
                  <span
                    className={`font-id text-[10px] ${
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
        <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col px-3 pb-8 pt-2.5 sm:px-5">
        {error && (
          <div className="mb-2.5 flex items-center justify-between gap-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] text-[#B91C1C]">
            <span>{error}</span>
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 rounded-md bg-white px-2 py-0.5 text-[11.5px] font-semibold text-[#B91C1C] ring-1 ring-[#FECACA] transition hover:bg-[#FEE2E2]"
            >
              {tx('إعادة المحاولة', 'Retry')}
            </button>
          </div>
        )}

        {loading && calls.length === 0 ? (
          <div className="space-y-1.5">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="flex h-[54px] animate-pulse items-center gap-2.5 rounded-xl border border-[#E5E9F0] bg-white px-3"
              >
                <div className="h-9 w-9 shrink-0 rounded-full bg-[#E5E9F0]" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-3 w-28 rounded bg-[#E5E9F0]" />
                  <div className="h-2.5 w-36 rounded bg-[#F1F5F9]" />
                </div>
              </div>
            ))}
          </div>
        ) : groupedCalls.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center py-12 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED]">
              {filter === 'missed' ? (
                <PhoneMissed className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Phone className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <p className="mt-3 text-[13px] font-semibold text-[#0D1117]">
              {filter === 'missed'
                ? tx('لا توجد مكالمات فائتة', 'No missed calls')
                : filter === 'outgoing'
                  ? tx('لا توجد مكالمات صادرة بعد', 'No outgoing calls yet')
                  : filter === 'incoming'
                    ? tx('لا توجد مكالمات واردة بعد', 'No incoming calls yet')
                    : tx('سجل المكالمات فارغ', 'Call log is empty')}
            </p>
            <p className="mt-1 max-w-[240px] text-[12px] leading-relaxed text-[#64748B]">
              {tx(
                'ستظهر هنا جميع المكالمات الصوتية ومكالمات الفيديو فور انتهائها.',
                'All voice and video calls will appear here once completed.'
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {groupedCalls.map((group) => (
              <section key={group.label}>
                <h2 className="mb-1 px-1 text-[11px] font-semibold text-[#64748B]">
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
                        className="flex items-center gap-2.5 px-2.5 py-2 transition-colors hover:bg-[#F8FAFC] sm:px-3"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenChat(entry)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                        >
                          <span className="relative shrink-0">
                            <span
                              className={`flex h-9 w-9 items-center justify-center rounded-full text-[13px] font-semibold ${getAvatarTone(
                                entry.peerNumioNumber || entry.peerName
                              )}`}
                            >
                              {initials}
                            </span>
                            {isOnline && !isBlocked && (
                              <span
                                className="absolute bottom-0 end-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#10B981]"
                                aria-label={tx('متصل الآن', 'Online')}
                              />
                            )}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`flex min-w-0 items-center gap-1 text-[13px] font-semibold ${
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
                              <span className="font-id shrink-0 text-[10.5px] text-[#7A8699]">
                                {formatCallTime(entry.createdAt, lang)}
                              </span>
                            </div>

                            <div className="mt-0.5 flex items-center gap-1 text-[11.5px]">
                              <StatusIcon
                                className={`h-3 w-3 shrink-0 ${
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
                                {getStatusLabel(entry, lang)}
                              </span>
                              {!isUnnamedNumber && !entry.isNamedAccount && entry.peerNumioNumber && (
                                <span
                                  dir="ltr"
                                  className="font-id hidden shrink-0 text-[10.5px] text-[#94A3B8] sm:inline"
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
                            aria-label={tx(`فتح المحادثة مع ${entry.peerName}`, `Open chat with ${entry.peerName}`)}
                            title={tx('فتح المحادثة', 'Open chat')}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#64748B] transition hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
                          >
                            <MessageSquare className="h-4 w-4" aria-hidden="true" />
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
                              entry.callType === 'video'
                                ? tx('إعادة مكالمة فيديو', 'Call back (video)')
                                : tx('إعادة مكالمة صوتية', 'Call back (voice)')
                            }
                            title={
                              isBlocked
                                ? tx('هذا الرقم محظور', 'This number is blocked')
                                : entry.callType === 'video'
                                  ? tx('مكالمة فيديو', 'Video call')
                                  : tx('مكالمة صوتية', 'Voice call')
                            }
                            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition ${
                              isBlocked || !entry.peerUserId
                                ? 'cursor-not-allowed text-[#CBD5E1]'
                                : missed
                                  ? 'bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]'
                                  : 'bg-[#EFF4FF] text-[#1D63ED] hover:bg-[#DCE7FF]'
                            }`}
                          >
                            {entry.callType === 'video' ? (
                              <Video className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Phone className="h-4 w-4" aria-hidden="true" />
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
                    {tx('مسح سجل المكالمات بالكامل', 'Clear entire call log')}
                  </h2>
                  <p className="font-id text-[11px] text-white/60">
                    {tx(`${calls.length} سجل`, `${calls.length} ${calls.length === 1 ? 'record' : 'records'}`)}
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
                aria-label={tx('إغلاق', 'Close')}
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
                {tx(
                  'هل تريد حذف جميع المكالمات الصادرة والواردة والفائتة من سجلك؟ لن يؤثر ذلك على سجل الطرف الآخر ولا يمكن التراجع عن هذا الإجراء.',
                  'Delete all outgoing, incoming, and missed calls from your log? This will not affect the other party and cannot be undone.'
                )}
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
                {tx('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleConfirmClearAll()}
                className="inline-flex h-9.5 items-center justify-center gap-1.5 rounded-lg bg-[#DC2626] px-4 text-[13px] font-semibold text-white transition hover:bg-[#B91C1C] disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{clearing ? tx('جاري المسح...', 'Clearing...') : tx('مسح السجل بالكامل', 'Clear call log')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
