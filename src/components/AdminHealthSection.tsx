import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Database,
  Download,
  HeartPulse,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import {
  AdminActivityEventItem,
  AdminActivityTargetUser,
  AdminSavedActivitySummary,
  AdminActivityWatchItem,
  ApiError,
  deleteAdminActivityLogs,
  downloadAdminActivityLogsTxt,
  fetchAdminActivityLogs,
  fetchAdminActivityWatches,
  resolveAdminActivityUser,
  setAdminActivityWatch,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { useLanguage } from '../lib/i18n';
import type { AdminActivityMessage } from '../lib/useRealtime';

interface AdminHealthSectionProps {
  authToken: string;
  wsConnected: boolean;
  sendWsEvent: (payload: Record<string, unknown>) => boolean;
  subscribeActivityMessage: (listener: (msg: AdminActivityMessage) => void) => () => void;
  onNotify: (text: string, tone?: 'ok' | 'err') => void;
}

type CategoryFilter = 'all' | 'nav_ui' | 'messaging' | 'calls' | 'system';

const CATEGORY_LABELS: Record<string, { ar: string; en: string; color: string }> = {
  auth: { ar: 'دخول', en: 'AUTH', color: 'text-[#60A5FA] bg-[#1E3A8A]/40 border-[#3B82F6]/30' },
  navigation: { ar: 'تنقل', en: 'NAV', color: 'text-[#38BDF8] bg-[#0C4A6E]/40 border-[#0EA5E9]/30' },
  message: { ar: 'رسالة', en: 'MSG', color: 'text-[#34D399] bg-[#064E3B]/45 border-[#10B981]/30' },
  call: { ar: 'مكالمة', en: 'CALL', color: 'text-[#FBBF24] bg-[#78350F]/45 border-[#F59E0B]/30' },
  media: { ar: 'وسائط', en: 'MEDIA', color: 'text-[#C084FC] bg-[#581C87]/40 border-[#A855F7]/30' },
  contact: { ar: 'جهات', en: 'CONTACT', color: 'text-[#2DD4BF] bg-[#134E4A]/45 border-[#14B8A6]/30' },
  group: { ar: 'مجموعة', en: 'GROUP', color: 'text-[#818CF8] bg-[#312E81]/45 border-[#6366F1]/30' },
  feed: { ar: 'يوميات', en: 'FEED', color: 'text-[#FB923C] bg-[#7C2D12]/40 border-[#F97316]/30' },
  support: { ar: 'دعم', en: 'SUPPORT', color: 'text-[#F472B6] bg-[#831843]/40 border-[#EC4899]/30' },
  account: { ar: 'حساب', en: 'ACCOUNT', color: 'text-[#93C5FD] bg-[#1E293B]/70 border-[#60A5FA]/30' },
  ui: { ar: 'واجهة', en: 'UI', color: 'text-[#CBD5E1] bg-[#1E293B]/70 border-[#475569]/40' },
  connection: { ar: 'اتصال', en: 'CONN', color: 'text-[#4ADE80] bg-[#14532D]/45 border-[#22C55E]/30' },
  api: { ar: 'خادم', en: 'API', color: 'text-[#94A3B8] bg-[#1E293B]/70 border-[#475569]/40' },
};

const MAX_LIVE_EVENTS = 1500;

function formatExactTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function buildTxtFromEvents(params: {
  numioNumber: string;
  displayName?: string;
  events: AdminActivityEventItem[];
  modeLabel: string;
}): string {
  const header = [
    '============================================================',
    'Salmy Live Activity Monitor Log',
    `Account Number : ${params.numioNumber}`,
    `Display Name   : ${params.displayName || '-'}`,
    `Mode           : ${params.modeLabel}`,
    `Exported At    : ${new Date().toISOString()}`,
    `Total Events   : ${params.events.length}`,
    '============================================================',
    '',
  ];
  const lines = params.events.map((ev) => {
    const ts = formatExactTimestamp(ev.createdAt);
    const detail = ev.detail ? ` | ${ev.detail}` : '';
    return `[${ts}] [${ev.level.toUpperCase()}] [${ev.category.toUpperCase()}] [${ev.source.toUpperCase()}] ${ev.action}${detail}`;
  });
  if (lines.length === 0) {
    lines.push('(لا توجد أحداث مسجلة)');
  }
  return `\uFEFF${header.join('\n')}${lines.join('\n')}\n`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function matchesCategoryFilter(category: string, filter: CategoryFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'nav_ui') return category === 'navigation' || category === 'ui' || category === 'feed';
  if (filter === 'messaging') {
    return category === 'message' || category === 'media' || category === 'group' || category === 'support';
  }
  if (filter === 'calls') return category === 'call';
  if (filter === 'system') {
    return category === 'auth' || category === 'connection' || category === 'account' || category === 'contact' || category === 'api';
  }
  return true;
}

export function AdminHealthSection({
  authToken,
  wsConnected,
  sendWsEvent,
  subscribeActivityMessage,
  onNotify,
}: AdminHealthSectionProps) {
  const { isEn, tx } = useLanguage();
  const [inputNumber, setInputNumber] = useState('');
  const [targetUser, setTargetUser] = useState<AdminActivityTargetUser | null>(null);
  const [watching, setWatching] = useState(false);
  const [busyResolve, setBusyResolve] = useState(false);
  const [busyToggleSave, setBusyToggleSave] = useState(false);
  const [busySavedOps, setBusySavedOps] = useState<string | null>(null);
  const [error, setError] = useState('');

  const [events, setEvents] = useState<AdminActivityEventItem[]>([]);
  const [showingSaved, setShowingSaved] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [logSearch, setLogSearch] = useState('');

  const [watches, setWatches] = useState<AdminActivityWatchItem[]>([]);
  const [savedLogs, setSavedLogs] = useState<AdminSavedActivitySummary[]>([]);
  const [loadingWatches, setLoadingWatches] = useState(false);

  const consoleScrollRef = useRef<HTMLDivElement | null>(null);
  const watchingRef = useRef(false);
  const desiredWatchNumberRef = useRef<string | null>(null);
  const targetUserRef = useRef<AdminActivityTargetUser | null>(null);
  const localStatusSeqRef = useRef(0);
  watchingRef.current = watching;
  targetUserRef.current = targetUser;

  const appendEventImmediate = useCallback((incoming: AdminActivityEventItem) => {
    setEvents((prev) => {
      if (prev.some((e) => e.id === incoming.id)) return prev;
      const next = [...prev, incoming];
      return next.length > MAX_LIVE_EVENTS ? next.slice(next.length - MAX_LIVE_EVENTS) : next;
    });
  }, []);

  const appendLocalStatusEvent = useCallback(
    (params: { action: string; actionEn: string; detail?: string; level?: 'info' | 'warn' | 'error' }) => {
      const target = targetUserRef.current;
      localStatusSeqRef.current += 1;
      appendEventImmediate({
        id: `local-status-${Date.now()}-${localStatusSeqRef.current}`,
        userId: target?.id ?? 'system',
        numioNumber: target?.numioNumber ?? '',
        category: 'connection',
        source: 'server',
        level: params.level ?? 'info',
        action: params.action,
        actionEn: params.actionEn,
        detail: params.detail,
        createdAt: new Date().toISOString(),
      });
    },
    [appendEventImmediate]
  );

  const loadWatches = useCallback(async () => {
    setLoadingWatches(true);
    try {
      const data = await fetchAdminActivityWatches(authToken);
      setWatches(data.watches);
      setSavedLogs(data.savedLogs);
      if (targetUserRef.current) {
        const hit = data.watches.find((w) => w.userId === targetUserRef.current?.id);
        const savedHit = data.savedLogs.find((s) => s.userId === targetUserRef.current?.id);
        setTargetUser((prev) =>
          prev
            ? {
                ...prev,
                recording: Boolean(hit),
                savedLogCount: savedHit?.logCount ?? hit?.logCount ?? prev.savedLogCount ?? 0,
              }
            : prev
        );
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingWatches(false);
    }
  }, [authToken]);

  useEffect(() => {
    void loadWatches();
  }, [loadWatches]);

  // Unsubscribe cleanly when leaving System Health tab (background recording keeps running on server!)
  useEffect(() => {
    return () => {
      desiredWatchNumberRef.current = null;
      sendWsEvent({ type: 'admin:activity:unsubscribe' });
    };
  }, [sendWsEvent]);

  // Re-subscribe automatically whenever the WebSocket connects/reconnects while watching
  useEffect(() => {
    const numberToWatch = desiredWatchNumberRef.current ?? targetUserRef.current?.numioNumber ?? null;
    if (wsConnected && (watchingRef.current || desiredWatchNumberRef.current) && numberToWatch) {
      sendWsEvent({
        type: 'admin:activity:subscribe',
        numioNumber: numberToWatch,
      });
    }
  }, [wsConnected, sendWsEvent]);

  // Handle EVERY incoming live WS message synchronously (no dropped events in React batching)
  useEffect(() => {
    return subscribeActivityMessage((msg) => {
      if (msg.type === 'admin:activity:error') {
        setError(msg.error);
        setWatching(false);
        desiredWatchNumberRef.current = null;
        appendLocalStatusEvent({
          action: 'تعذر تفعيل البث المباشر',
          actionEn: 'Live stream error',
          detail: msg.error,
          level: 'error',
        });
        return;
      }
      if (msg.type === 'admin:activity:subscribed') {
        setError('');
        setWatching(true);
        desiredWatchNumberRef.current = msg.user.numioNumber;
        const nextTarget: AdminActivityTargetUser = {
          id: msg.user.id,
          numioNumber: msg.user.numioNumber,
          displayName: msg.user.displayName,
          isOnline: msg.user.isOnline,
          recording: msg.user.recording,
          isVerified: targetUserRef.current?.id === msg.user.id ? targetUserRef.current.isVerified : undefined,
          vipTier: targetUserRef.current?.id === msg.user.id ? targetUserRef.current.vipTier : undefined,
          isVip: targetUserRef.current?.id === msg.user.id ? targetUserRef.current.isVip : undefined,
          isBanned: targetUserRef.current?.id === msg.user.id ? targetUserRef.current.isBanned : undefined,
          savedLogCount: targetUserRef.current?.id === msg.user.id ? targetUserRef.current.savedLogCount : 0,
        };
        targetUserRef.current = nextTarget;
        setTargetUser(nextTarget);
        appendLocalStatusEvent({
          action: `بدأ البث المباشر — ${msg.user.isOnline ? 'المستخدم متصل الآن' : 'المستخدم غير متصل حالياً'}`,
          actionEn: `Live stream active — ${msg.user.isOnline ? 'user is online' : 'user is currently offline'}`,
          detail: `${msg.user.displayName || msg.user.numioNumber} (${msg.user.numioNumber})`,
          level: 'info',
        });
        return;
      }
      if (msg.type === 'admin:activity:unsubscribed') {
        setWatching(false);
        return;
      }
      if (msg.type === 'admin:activity:event') {
        const incoming = msg.event;
        appendEventImmediate(incoming);
        if (incoming.category === 'connection') {
          if (incoming.actionEn.startsWith('Connected')) {
            setTargetUser((prev) => (prev && prev.id === incoming.userId ? { ...prev, isOnline: true } : prev));
          } else if (incoming.actionEn.startsWith('Disconnected')) {
            setTargetUser((prev) => (prev && prev.id === incoming.userId ? { ...prev, isOnline: false } : prev));
          }
        }
        if (targetUserRef.current?.id === incoming.userId && targetUserRef.current.recording) {
          setTargetUser((prev) =>
            prev ? { ...prev, savedLogCount: (prev.savedLogCount ?? 0) + 1 } : prev
          );
        }
      }
    });
  }, [subscribeActivityMessage, appendEventImmediate, appendLocalStatusEvent]);

  useEffect(() => {
    if (autoScroll && consoleScrollRef.current) {
      consoleScrollRef.current.scrollTop = consoleScrollRef.current.scrollHeight;
    }
  }, [events.length, autoScroll]);

  const startWatchingNumber = async (rawNumber: string, loadSavedFirst = false) => {
    const clean = toEnglishDigits(rawNumber).replace(/\D/g, '');
    if (!clean) {
      setError(tx('يرجى إدخال رقم المستخدم أولاً.', 'Please enter a user number first.'));
      return;
    }
    setError('');
    setBusyResolve(true);
    try {
      const res = await resolveAdminActivityUser(authToken, clean);
      setInputNumber(res.user.numioNumber);
      targetUserRef.current = res.user;
      setTargetUser(res.user);
      desiredWatchNumberRef.current = res.user.numioNumber;
      if (loadSavedFirst) {
        const saved = await fetchAdminActivityLogs(authToken, res.user.numioNumber, 1000);
        setEvents(saved.events);
        setShowingSaved(true);
      } else {
        setEvents([]);
        setShowingSaved(false);
      }
      const sent = sendWsEvent({
        type: 'admin:activity:subscribe',
        numioNumber: res.user.numioNumber,
      });
      setWatching(true);
      watchingRef.current = true;
      if (!sent) {
        appendLocalStatusEvent({
          action: 'جاري الاتصال بقناة البث المباشر...',
          actionEn: 'Connecting to live stream channel...',
          detail: res.user.numioNumber,
          level: 'warn',
        });
        onNotify(
          tx('جاري الاتصال المباشر بالخادم وسيبدأ البث تلقائياً...', 'Connecting live; stream will start automatically...'),
          'ok'
        );
      }
    } catch (err) {
      desiredWatchNumberRef.current = null;
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر العثور على المستخدم المطلوب.', 'Could not find the requested user.')
      );
    } finally {
      setBusyResolve(false);
    }
  };

  const handleStopWatching = () => {
    desiredWatchNumberRef.current = null;
    sendWsEvent({ type: 'admin:activity:unsubscribe' });
    setWatching(false);
    watchingRef.current = false;
    appendLocalStatusEvent({
      action: 'تم إيقاف العرض المباشر',
      actionEn: 'Live view stopped',
      level: 'info',
    });
  };

  const handleToggleBackgroundSave = async (numioNumber?: string, nextEnabled?: boolean) => {
    const targetNum = numioNumber ?? targetUser?.numioNumber ?? '';
    const enable = typeof nextEnabled === 'boolean' ? nextEnabled : !targetUser?.recording;
    if (!targetNum) return;
    setBusyToggleSave(true);
    setError('');
    try {
      await setAdminActivityWatch(authToken, targetNum, enable);
      if (targetUser && targetUser.numioNumber === targetNum) {
        setTargetUser((prev) => (prev ? { ...prev, recording: enable } : prev));
      }
      onNotify(
        enable
          ? tx('تم تفعيل حفظ السجل في الخلفية داخل قسم سلامة الأنظمة.', 'Background recording enabled inside System Health.')
          : tx('تم إيقاف حفظ السجل في الخلفية.', 'Background recording stopped.'),
        'ok'
      );
      await loadWatches();
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحديث حالة الحفظ في الخلفية.', 'Could not update background recording.'),
        'err'
      );
    } finally {
      setBusyToggleSave(false);
    }
  };

  const handleDownloadCurrentTxt = () => {
    if (!targetUser) return;
    const content = buildTxtFromEvents({
      numioNumber: targetUser.numioNumber,
      displayName: targetUser.displayName,
      events,
      modeLabel: targetUser.recording
        ? 'Live + Background Saved Log'
        : showingSaved
          ? 'Saved Log View'
          : 'Live Stream (Not Saved)',
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, `salmy-activity-${targetUser.numioNumber}-${stamp}.txt`);
    onNotify(tx('تم تحميل ملف السجل بصيغة TXT.', 'Activity log downloaded as TXT.'), 'ok');
  };

  const handleDownloadSavedTxt = async (numioNumber: string) => {
    setBusySavedOps(`dl:${numioNumber}`);
    try {
      const { blob, filename } = await downloadAdminActivityLogsTxt(authToken, numioNumber);
      triggerBlobDownload(blob, filename);
      onNotify(tx('تم تحميل السجل المحفوظ بصيغة TXT.', 'Saved log downloaded as TXT.'), 'ok');
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحميل السجل المحفوظ.', 'Could not download saved log.'),
        'err'
      );
    } finally {
      setBusySavedOps(null);
    }
  };

  const handleClearScreenLog = () => {
    setEvents([]);
    setShowingSaved(false);
    onNotify(tx('تم مسح الشاشة المباشرة.', 'Live screen cleared.'), 'ok');
  };

  const handleDeleteSavedLogs = async (numioNumber: string) => {
    setBusySavedOps(`del:${numioNumber}`);
    try {
      const res = await deleteAdminActivityLogs(authToken, numioNumber);
      if (targetUser && targetUser.numioNumber === numioNumber) {
        setTargetUser((prev) => (prev ? { ...prev, savedLogCount: 0 } : prev));
        if (showingSaved) setEvents([]);
      }
      onNotify(
        tx(`تم حذف ${res.deletedCount} سجل محفوظ.`, `Deleted ${res.deletedCount} saved entries.`),
        'ok'
      );
      await loadWatches();
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف السجل المحفوظ.', 'Could not delete saved log.'),
        'err'
      );
    } finally {
      setBusySavedOps(null);
    }
  };

  const filteredEvents = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return events.filter((ev) => {
      if (!matchesCategoryFilter(ev.category, categoryFilter)) return false;
      if (!q) return true;
      return (
        ev.action.toLowerCase().includes(q) ||
        ev.actionEn.toLowerCase().includes(q) ||
        (ev.detail ?? '').toLowerCase().includes(q) ||
        ev.category.toLowerCase().includes(q) ||
        ev.source.toLowerCase().includes(q)
      );
    });
  }, [events, categoryFilter, logSearch]);

  const combinedRecords = useMemo(() => {
    const map = new Map<
      string,
      {
        userId: string;
        numioNumber: string;
        displayName: string;
        recording: boolean;
        isOnline: boolean;
        logCount: number;
        lastEventAt: string | null;
      }
    >();
    for (const w of watches) {
      map.set(w.userId, {
        userId: w.userId,
        numioNumber: w.numioNumber,
        displayName: w.displayName,
        recording: true,
        isOnline: w.isOnline,
        logCount: w.logCount ?? 0,
        lastEventAt: w.lastEventAt ?? w.startedAt,
      });
    }
    for (const s of savedLogs) {
      const existing = map.get(s.userId);
      if (existing) {
        existing.logCount = Math.max(existing.logCount, s.logCount);
        existing.lastEventAt = s.lastEventAt || existing.lastEventAt;
        existing.isOnline = s.isOnline || existing.isOnline;
        if (!existing.displayName && s.displayName) existing.displayName = s.displayName;
      } else {
        map.set(s.userId, {
          userId: s.userId,
          numioNumber: s.numioNumber,
          displayName: s.displayName,
          recording: s.recording,
          isOnline: s.isOnline,
          logCount: s.logCount,
          lastEventAt: s.lastEventAt,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.recording !== b.recording) return a.recording ? -1 : 1;
      return (b.lastEventAt ?? '').localeCompare(a.lastEventAt ?? '');
    });
  }, [watches, savedLogs]);

  return (
    <div className="space-y-4">
      {/* Control Card */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#EEF1F5] pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#DCE6FA] bg-[#F4F8FF] text-[#1D63ED]">
              <HeartPulse className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-[15.5px] font-bold text-[#0D1117]">
                {tx('سلامة الأنظمة ومراقبة النشاط المباشر', 'System Health & Live Activity Monitor')}
              </h2>
              <p className="mt-0.5 text-[12px] text-[#687382]">
                {tx(
                  'أدخل رقم أي مستخدم لمتابعة كل حركة له داخل التطبيق مباشرةً لحظة بلحظة دون حفظ السجل افتراضياً، مع خيار التفعيل للحفظ في الخلفية.',
                  'Enter any user number to stream every in-app action live without saving logs by default, with optional background recording.'
                )}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold ${
              wsConnected
                ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                : 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                wsConnected ? 'bg-[#22C55E] animate-pulse' : 'bg-[#F59E0B]'
              }`}
            />
            {wsConnected
              ? tx('البث المباشر جاهز', 'Live channel ready')
              : tx('جاري الاتصال المباشر...', 'Connecting live...')}
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void startWatchingNumber(inputNumber, false);
          }}
          className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
              aria-hidden="true"
            />
            <input
              type="text"
              inputMode="numeric"
              dir="ltr"
              maxLength={20}
              value={inputNumber}
              onChange={(e) => {
                setInputNumber(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 20));
                if (error) setError('');
              }}
              placeholder={tx('مثال: 01012345678', 'e.g. 01012345678')}
              className="font-id h-10 w-full rounded-lg border border-[#DCE2EA] bg-[#F8FAFC] ps-9 pe-3 text-left text-[14px] font-semibold tracking-[0.06em] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {watching ? (
              <button
                type="button"
                onClick={handleStopWatching}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#F5C6C2] bg-[#FFF5F4] px-4 text-[12.5px] font-semibold text-[#B42318] transition-colors hover:bg-[#FEE4E2]"
              >
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>{tx('إيقاف العرض المباشر', 'Stop live view')}</span>
              </button>
            ) : null}

            <button
              type="submit"
              disabled={busyResolve}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#1D63ED] px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              <span>
                {busyResolve
                  ? tx('جاري التحقق...', 'Resolving...')
                  : watching
                    ? tx('مراقبة رقم آخر', 'Watch another')
                    : tx('بدء المراقبة Live', 'Start Live Monitor')}
              </span>
            </button>
          </div>
        </form>

        {error && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 rounded-lg border border-[#F0D4D1] bg-[#FFF5F4] px-3 py-2 text-[12.5px] font-medium text-[#B42318]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* Active target bar */}
        {targetUser && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E4E8EE] bg-[#F8FAFC] px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`inline-flex h-2.5 w-2.5 rounded-full ${
                  targetUser.isOnline ? 'bg-[#22C55E] ring-4 ring-[#22C55E]/20' : 'bg-[#94A3B8]'
                }`}
              />
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13.5px] font-bold text-[#0D1117]">
                    {targetUser.displayName || targetUser.numioNumber}
                  </span>
                  <span dir="ltr" className="font-id text-[12px] font-medium text-[#525D6A]">
                    {targetUser.numioNumber}
                  </span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-bold ${
                      targetUser.isOnline
                        ? 'bg-[#DCFCE7] text-[#15803D]'
                        : 'bg-[#E2E8F0] text-[#475569]'
                    }`}
                  >
                    {targetUser.isOnline ? tx('متصل الآن', 'Online') : tx('غير متصل', 'Offline')}
                  </span>
                  {watching && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-[#DBEAFE] px-1.5 py-0.5 text-[10.5px] font-bold text-[#1D4ED8]">
                      <Radio className="h-3 w-3 animate-pulse" aria-hidden="true" />
                      {tx('بث مباشر', 'LIVE')}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[#687382]">
                  {targetUser.recording
                    ? tx(
                        'الحفظ في الخلفية مفعّل — يتم تخزين كل حدث داخل سلامة الأنظمة حتى الإيقاف أو الحذف.',
                        'Background recording is ON — events are stored until stopped or deleted.'
                      )
                    : tx(
                        'وضع العرض المباشر فقط — لا يتم حفظ أي سجل في قاعدة البيانات.',
                        'Live-only mode — nothing is stored in the database.'
                      )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyToggleSave}
                onClick={() => void handleToggleBackgroundSave()}
                className={`inline-flex h-8.5 items-center gap-1.5 rounded-lg border px-3 text-[12px] font-semibold transition-colors disabled:opacity-50 ${
                  targetUser.recording
                    ? 'border-[#F59E0B]/40 bg-[#FEF3C7] text-[#B45309] hover:bg-[#FDE68A]'
                    : 'border-[#DCE2EA] bg-white text-[#0D1117] hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED]'
                }`}
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {targetUser.recording
                    ? tx('إيقاف الحفظ في الخلفية', 'Stop background save')
                    : tx('تفعيل الحفظ في الخلفية', 'Save in background')}
                </span>
              </button>

              <button
                type="button"
                onClick={handleDownloadCurrentTxt}
                disabled={events.length === 0}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-semibold text-[#0D1117] transition-colors hover:bg-[#F1F5F9] disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('تحميل TXT', 'Download TXT')}</span>
              </button>

              <button
                type="button"
                onClick={handleClearScreenLog}
                disabled={events.length === 0}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#F0D4D1] bg-white px-3 text-[12px] font-semibold text-[#B42318] transition-colors hover:bg-[#FFF5F4] disabled:opacity-45"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('حذف العرض', 'Clear view')}</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Live Terminal Console */}
      <section className="overflow-hidden rounded-xl border border-[#1E293B] bg-[#0B0F17] text-white shadow-sm">
        {/* Console toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/10 bg-[#0F1623] px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Activity className="h-4 w-4 text-[#60A5FA]" aria-hidden="true" />
            <span className="text-[12px] font-bold text-white">
              {tx('شاشة البث المباشر', 'Live Stream Console')}
            </span>
            <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] text-white/75 tabular-nums">
              {filteredEvents.length} / {events.length}
            </span>
            {targetUser?.recording && (
              <span className="inline-flex items-center gap-1 rounded bg-[#DC2626]/20 px-1.5 py-0.5 text-[10.5px] font-bold text-[#FCA5A5] ring-1 ring-[#EF4444]/30">
                <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444] animate-pulse" />
                REC
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/40"
                aria-hidden="true"
              />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={tx('تصفية السجل...', 'Filter log...')}
                className="h-7.5 w-36 rounded-md border border-white/15 bg-white/5 ps-7 pe-2 text-[11.5px] text-white placeholder:text-white/35 focus:border-[#60A5FA] focus:outline-none sm:w-44"
              />
            </div>

            <button
              type="button"
              onClick={() => setAutoScroll((v) => !v)}
              className={`inline-flex h-7.5 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${
                autoScroll
                  ? 'border-[#3B82F6]/40 bg-[#1D4ED8]/25 text-[#93C5FD]'
                  : 'border-white/15 bg-white/5 text-white/65 hover:text-white'
              }`}
            >
              {autoScroll ? (
                <Pause className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Play className="h-3 w-3" aria-hidden="true" />
              )}
              <span>{autoScroll ? tx('تمرير تلقائي', 'Auto-scroll') : tx('مجمّد', 'Paused')}</span>
            </button>
          </div>
        </div>

        {/* Category Filter Strip */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/10 bg-[#0D131F] px-3.5 py-2">
          {(
            [
              { id: 'all', label: tx('الكل', 'All') },
              { id: 'nav_ui', label: tx('التنقل والواجهة', 'Nav & UI') },
              { id: 'messaging', label: tx('الرسائل والمجموعات', 'Messaging') },
              { id: 'calls', label: tx('المكالمات', 'Calls') },
              { id: 'system', label: tx('الاتصال والحساب', 'System & Account') },
            ] as Array<{ id: CategoryFilter; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setCategoryFilter(f.id)}
              className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                categoryFilter === f.id
                  ? 'bg-[#1D63ED] text-white'
                  : 'bg-white/5 text-white/65 hover:bg-white/10 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Stream Body */}
        <div
          ref={consoleScrollRef}
          className="h-[420px] overflow-y-auto px-3 py-2 font-mono text-[11.5px] leading-relaxed"
        >
          {filteredEvents.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-4 text-center">
              <Radio className="h-8 w-8 text-white/20" aria-hidden="true" />
              <p className="mt-3 text-[13px] font-medium text-white/65">
                {watching
                  ? tx(
                      'بانتظار أي نشاط من المستخدم... ستظهر كل عملية هنا لحظياً مع التاريخ والوقت.',
                      'Waiting for user activity... every event will print live with date and time.'
                    )
                  : tx(
                      'أدخل رقم مستخدم واضغط «بدء المراقبة Live» لعرض نشاطه المباشر هنا.',
                      'Enter a user number and click "Start Live Monitor" to stream activity here.'
                    )}
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {filteredEvents.map((ev) => {
                const cat = CATEGORY_LABELS[ev.category] ?? CATEGORY_LABELS.api;
                const levelColor =
                  ev.level === 'error'
                    ? 'text-[#FCA5A5]'
                    : ev.level === 'warn'
                      ? 'text-[#FCD34D]'
                      : ev.level === 'action'
                        ? 'text-white font-semibold'
                        : 'text-white/85';
                return (
                  <div
                    key={ev.id}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded px-2 py-1 hover:bg-white/[0.04]"
                  >
                    <span dir="ltr" className="shrink-0 text-[10.5px] text-white/45 tabular-nums">
                      [{formatExactTimestamp(ev.createdAt)}]
                    </span>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-px text-[10px] font-bold ${cat.color}`}
                    >
                      {isEn ? cat.en : cat.ar}
                    </span>
                    <span className="shrink-0 rounded bg-white/10 px-1 py-px text-[9.5px] font-semibold uppercase text-white/60">
                      {ev.source}
                    </span>
                    <span className={levelColor}>{isEn ? ev.actionEn : ev.action}</span>
                    {ev.detail && (
                      <span dir="auto" className="break-all text-[11px] text-white/55">
                        — {ev.detail}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Saved Background Logs & Active Watches */}
      <section className="rounded-xl border border-[#E4E8EE] bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] pb-3.5">
          <div>
            <h3 className="flex items-center gap-2 text-[14px] font-bold text-[#0D1117]">
              <Database className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
              <span>{tx('السجلات المحفوظة في الخلفية', 'Background Saved Logs')}</span>
              <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[11px] font-bold text-[#475569] tabular-nums">
                {combinedRecords.length}
              </span>
            </h3>
            <p className="mt-0.5 text-[11.5px] text-[#687382]">
              {tx(
                'كل مستخدم مفعّل له «الحفظ في الخلفية» أو لديه سجل محفوظ يظهر هنا لإدارته أو إيقافه أو تحميله أو حذفه.',
                'Users with background recording enabled or saved logs appear here to view, stop, download, or delete.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadWatches()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingWatches ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{tx('تحديث', 'Refresh')}</span>
          </button>
        </div>

        {combinedRecords.length === 0 ? (
          <p className="py-8 text-center text-[12.5px] text-[#687382]">
            {tx(
              'لا توجد سجلات محفوظة في الخلفية حالياً. المراقبة المباشرة لا تحفظ أي بيانات ما لم تفعّل خيار الحفظ.',
              'No background logs saved yet. Live monitoring stores nothing unless background recording is enabled.'
            )}
          </p>
        ) : (
          <div className="mt-3 divide-y divide-[#EEF1F5]">
            {combinedRecords.map((item) => (
              <div
                key={item.userId}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        item.isOnline ? 'bg-[#22C55E]' : 'bg-[#CBD5E1]'
                      }`}
                    />
                    <span className="truncate text-[13px] font-bold text-[#0D1117]">
                      {item.displayName || item.numioNumber}
                    </span>
                    <span dir="ltr" className="font-id text-[12px] text-[#687382]">
                      {item.numioNumber}
                    </span>
                    {item.recording ? (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10.5px] font-bold text-[#B45309]">
                        {tx('جاري الحفظ', 'Recording')}
                      </span>
                    ) : (
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 text-[10.5px] font-bold text-[#64748B]">
                        {tx('متوقف', 'Stopped')}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#687382] tabular-nums">
                    {tx(
                      `${item.logCount} حدث محفوظ`,
                      `${item.logCount} saved events`
                    )}
                    {item.lastEventAt
                      ? ` • ${formatExactTimestamp(item.lastEventAt)}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void startWatchingNumber(item.numioNumber, true)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DCE6FA] bg-[#F4F8FF] px-2.5 text-[11.5px] font-semibold text-[#1D63ED] hover:bg-[#E0ECFF]"
                  >
                    <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{tx('عرض ومباشر', 'View & Live')}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyToggleSave}
                    onClick={() => void handleToggleBackgroundSave(item.numioNumber, !item.recording)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[11.5px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA]"
                  >
                    {item.recording
                      ? tx('إيقاف الحفظ', 'Stop')
                      : tx('استئناف الحفظ', 'Resume')}
                  </button>

                  <button
                    type="button"
                    disabled={item.logCount === 0 || busySavedOps === `dl:${item.numioNumber}`}
                    onClick={() => void handleDownloadSavedTxt(item.numioNumber)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[11.5px] font-semibold text-[#0D1117] hover:bg-[#F5F7FA] disabled:opacity-45"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>TXT</span>
                  </button>

                  <button
                    type="button"
                    disabled={item.logCount === 0 || busySavedOps === `del:${item.numioNumber}`}
                    onClick={() => void handleDeleteSavedLogs(item.numioNumber)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#F0D4D1] bg-white px-2.5 text-[11.5px] font-semibold text-[#B42318] hover:bg-[#FFF5F4] disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{tx('حذف', 'Delete')}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
