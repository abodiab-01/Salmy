import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Headphones,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  ApiSupportChat,
  ApiSupportCounts,
  ApiSupportMessage,
  deleteAdminSupportChat,
  endAdminSupportChat,
  fetchAdminSupportChats,
  fetchAdminSupportMessages,
  permanentlyDeleteAdminSupportChat,
  sendAdminSupportMessage,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { RealtimeSupportEvent } from '../lib/useRealtime';
import { VerifiedBadge } from './VerifiedBadge';

interface AdminSupportSectionProps {
  authToken: string;
  incomingEvent?: { seq: number; event: RealtimeSupportEvent } | null;
  onCountsChanged?: (counts: ApiSupportCounts) => void;
  onToast: (message: string, kind?: 'ok' | 'err') => void;
  onRequestConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  }) => void;
}

function formatSimpleNumber(num: string): string {
  const digits = num.replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)}`;
  }
  return num;
}

function formatShortTime(iso: string, isEn: boolean): string {
  try {
    const d = new Date(iso);
    const now = Date.now();
    const diffMs = now - d.getTime();
    if (diffMs < 60_000) return isEn ? 'Now' : 'الآن';
    if (diffMs < 24 * 60 * 60_000) {
      return new Intl.DateTimeFormat(isEn ? 'en-US' : 'ar', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(d);
    }
    return new Intl.DateTimeFormat(isEn ? 'en-US' : 'ar', {
      day: 'numeric',
      month: 'short',
    }).format(d);
  } catch {
    return '';
  }
}

function formatMessageTime(iso: string, isEn: boolean): string {
  try {
    return new Intl.DateTimeFormat(isEn ? 'en-US' : 'ar', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function AdminSupportSection({
  authToken,
  incomingEvent,
  onCountsChanged,
  onToast,
  onRequestConfirm,
}: AdminSupportSectionProps) {
  const { isEn, tx } = useLanguage();
  const [bucket, setBucket] = useState<'active' | 'deleted'>('active');
  const [chats, setChats] = useState<ApiSupportChat[]>([]);
  const [counts, setCounts] = useState<ApiSupportCounts>({
    openCount: 0,
    endedCount: 0,
    deletedCount: 0,
    unreadTotal: 0,
  });
  const [loadingList, setLoadingList] = useState(true);
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null);
  const [selectedChat, setSelectedChat] = useState<ApiSupportChat | null>(null);
  const [messages, setMessages] = useState<ApiSupportMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const listEndRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedChatId;

  const scrollToBottom = useCallback((smooth = true) => {
    requestAnimationFrame(() => {
      listEndRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'end' });
    });
  }, []);

  const loadList = useCallback(
    async (targetBucket: 'active' | 'deleted' = bucket, silent = false) => {
      if (!silent) setLoadingList(true);
      try {
        const res = await fetchAdminSupportChats(authToken, targetBucket);
        setChats(res.chats);
        setCounts(res.counts);
        onCountsChanged?.(res.counts);
      } catch (err) {
        if (!silent) {
          onToast(
            err instanceof ApiError
              ? err.message
              : tx('تعذر تحميل محادثات الدعم.', 'Could not load support chats.'),
            'err'
          );
        }
      } finally {
        if (!silent) setLoadingList(false);
      }
    },
    [authToken, bucket, onCountsChanged, onToast, tx]
  );

  useEffect(() => {
    void loadList(bucket);
  }, [bucket, loadList]);

  const openChat = useCallback(
    async (chatId: string) => {
      setSelectedChatId(chatId);
      setLoadingMessages(true);
      try {
        const res = await fetchAdminSupportMessages(authToken, chatId);
        if (selectedIdRef.current !== chatId) return;
        setSelectedChat(res.chat);
        setMessages(res.messages);
        setChats((prev) =>
          prev.map((c) => (c.id === chatId ? { ...c, unreadForAdmin: 0 } : c))
        );
        scrollToBottom(false);
      } catch (err) {
        onToast(
          err instanceof ApiError
            ? err.message
            : tx('تعذر تحميل رسائل المحادثة.', 'Could not load chat messages.'),
          'err'
        );
      } finally {
        if (selectedIdRef.current === chatId) setLoadingMessages(false);
      }
    },
    [authToken, onToast, scrollToBottom, tx]
  );

  // Live WebSocket updates
  useEffect(() => {
    if (!incomingEvent) return;
    const { event } = incomingEvent;
    if (event.type !== 'support:updated') return;

    if (event.action === 'message' && event.message && event.chatId) {
      if (selectedIdRef.current === event.chatId) {
        const incomingMsg = event.message;
        setMessages((prev) =>
          prev.some((m) => m.id === incomingMsg.id) ? prev : [...prev, incomingMsg]
        );
        if (event.chat) {
          setSelectedChat(event.chat);
        }
        scrollToBottom(true);
        // Clear unread count in DB silently when admin is actively viewing this chat
        if (event.senderRole === 'user') {
          void fetchAdminSupportMessages(authToken, event.chatId).catch(() => {});
        }
      }
    }

    if (event.action === 'ended' && event.chatId && selectedIdRef.current === event.chatId) {
      setSelectedChat((prev) => (prev ? { ...prev, status: 'ended' } : prev));
    }

    if (
      (event.action === 'moved_to_deleted' || event.action === 'permanent_delete') &&
      event.chatId &&
      selectedIdRef.current === event.chatId &&
      (bucket === 'active' || event.action === 'permanent_delete')
    ) {
      setSelectedChatId(null);
      setSelectedChat(null);
      setMessages([]);
    }

    void loadList(bucket, true);
  }, [authToken, bucket, incomingEvent, loadList, scrollToBottom]);

  const handleSendReply = async () => {
    const clean = replyText.trim();
    if (!clean || !selectedChat || selectedChat.status !== 'open' || sending) return;
    setSending(true);
    try {
      const res = await sendAdminSupportMessage(authToken, selectedChat.id, clean);
      setSelectedChat(res.chat);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
      setReplyText('');
      setChats((prev) =>
        prev.map((c) => (c.id === res.chat.id ? res.chat : c))
      );
      scrollToBottom(true);
    } catch (err) {
      onToast(
        err instanceof ApiError
          ? err.message
          : tx('تعذر إرسال الرد.', 'Could not send reply.'),
        'err'
      );
    } finally {
      setSending(false);
    }
  };

  const handleEndChat = async (chat: ApiSupportChat) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      const res = await endAdminSupportChat(authToken, chat.id);
      setSelectedChat(res.chat);
      setChats((prev) => prev.map((c) => (c.id === chat.id ? res.chat : c)));
      onToast(tx('تم إنهاء الدردشة بنجاح.', 'Support chat ended.'));
      void loadList(bucket, true);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : tx('تعذر إنهاء الدردشة.', 'Could not end chat.'),
        'err'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleMoveToDeleted = (chat: ApiSupportChat) => {
    onRequestConfirm({
      title: tx('نقل إلى دردشات الدعم المحذوفة', 'Move to deleted support chats'),
      description: tx(
        'سيتم إخفاء هذه المحادثة من المستخدم ونقلها إلى قسم دردشات الدعم المحذوفة حتى يتم حذفها نهائياً.',
        'This chat will be hidden from the user and moved to deleted support chats until permanently deleted.'
      ),
      confirmLabel: tx('نقل للمحذوفة', 'Move to deleted'),
      danger: true,
      onConfirm: async () => {
        await deleteAdminSupportChat(authToken, chat.id);
        if (selectedIdRef.current === chat.id) {
          setSelectedChatId(null);
          setSelectedChat(null);
          setMessages([]);
        }
        onToast(tx('تم نقل المحادثة إلى دردشات الدعم المحذوفة.', 'Moved to deleted support chats.'));
        await loadList(bucket, true);
      },
    });
  };

  const handlePermanentDelete = (chat: ApiSupportChat) => {
    onRequestConfirm({
      title: tx('حذف محادثة الدعم نهائياً', 'Permanently delete support chat'),
      description: tx(
        'سيتم حذف هذه المحادثة وجميع رسائلها بشكل نهائي ولا يمكن استرجاعها.',
        'This chat and all its messages will be permanently deleted and cannot be recovered.'
      ),
      confirmLabel: tx('حذف نهائي', 'Delete permanently'),
      danger: true,
      onConfirm: async () => {
        await permanentlyDeleteAdminSupportChat(authToken, chat.id);
        if (selectedIdRef.current === chat.id) {
          setSelectedChatId(null);
          setSelectedChat(null);
          setMessages([]);
        }
        onToast(tx('تم حذف محادثة الدعم نهائياً.', 'Support chat permanently deleted.'));
        await loadList(bucket, true);
      },
    });
  };

  const activeCount = counts.openCount + counts.endedCount;

  return (
    <div className="flex flex-col gap-3">
      {/* Top bucket switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E4E8EE] bg-white p-2.5">
        <div className="flex items-center gap-1 rounded-lg bg-[#F4F6FA] p-1">
          <button
            type="button"
            onClick={() => {
              setBucket('active');
              setSelectedChatId(null);
              setSelectedChat(null);
              setMessages([]);
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12px] font-semibold whitespace-nowrap transition-colors ${
              bucket === 'active'
                ? 'bg-white text-[#1D63ED] shadow-xs'
                : 'text-[#525D6A] hover:text-[#0D1117]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{tx('المحادثات الحالية', 'Active chats')}</span>
            <span className="font-id text-[11px] opacity-80 tabular-nums">{activeCount}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setBucket('deleted');
              setSelectedChatId(null);
              setSelectedChat(null);
              setMessages([]);
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[12px] font-semibold whitespace-nowrap transition-colors ${
              bucket === 'deleted'
                ? 'bg-white text-[#DC2626] shadow-xs'
                : 'text-[#525D6A] hover:text-[#0D1117]'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{tx('دردشات الدعم المحذوفة', 'Deleted support chats')}</span>
            <span className="font-id text-[11px] opacity-80 tabular-nums">{counts.deletedCount}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => void loadList(bucket)}
          disabled={loadingList}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[12px] font-medium text-[#334155] hover:bg-[#F1F5F9] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{tx('تحديث', 'Refresh')}</span>
        </button>
      </div>

      {/* Split master-detail panel */}
      <div className="grid min-h-[540px] grid-cols-1 overflow-hidden rounded-xl border border-[#E4E8EE] bg-white lg:grid-cols-[320px_1fr]">
        {/* Chat List */}
        <aside
          className={`flex flex-col border-b border-[#E4E8EE] lg:border-b-0 lg:border-e ${
            selectedChatId ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="border-b border-[#EEF1F5] px-3.5 py-2.5 text-[12px] font-semibold text-[#525D6A]">
            {bucket === 'deleted'
              ? tx('دردشات الدعم المحذوفة', 'Deleted support chats')
              : tx('الرسائل الواردة من المستخدمين', 'Incoming user chats')}
          </div>

          <div className="flex-1 divide-y divide-[#EEF1F5] overflow-y-auto">
            {loadingList ? (
              <div className="flex items-center justify-center py-14 text-[#64748B]">
                <Loader2 className="h-5 w-5 animate-spin text-[#1D63ED]" />
              </div>
            ) : chats.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-14 text-center text-[#64748B]">
                <Headphones className="h-7 w-7 opacity-40" aria-hidden="true" />
                <p className="mt-2.5 text-[12.5px] font-medium">
                  {bucket === 'deleted'
                    ? tx('لا توجد دردشات دعم محذوفة حالياً.', 'No deleted support chats.')
                    : tx('لا توجد محادثات دعم نشطة حالياً.', 'No active support chats yet.')}
                </p>
              </div>
            ) : (
              chats.map((c) => {
                const active = selectedChatId === c.id;
                const displayLabel =
                  c.userIsNamed && c.userDisplayName
                    ? c.userDisplayName
                    : formatSimpleNumber(c.userNumioNumber);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void openChat(c.id)}
                    className={`flex w-full items-start gap-2.5 px-3.5 py-3 text-start transition-colors ${
                      active ? 'bg-[#EEF4FF]' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1">
                          <span
                            dir={c.userIsNamed ? undefined : 'ltr'}
                            className={`truncate text-[13px] font-bold text-[#0D1117] ${
                              c.userIsNamed ? '' : 'font-id tabular-nums'
                            }`}
                          >
                            {displayLabel}
                          </span>
                          {c.userIsVerified && <VerifiedBadge size="xs" />}
                        </div>
                        <span className="shrink-0 text-[10.5px] text-[#64748B] tabular-nums">
                          {formatShortTime(
                            bucket === 'deleted' ? c.deletedAt ?? c.lastMessageAt : c.lastMessageAt,
                            isEn
                          )}
                        </span>
                      </div>

                      {c.userIsNamed && (
                        <p dir="ltr" className="font-id text-[11px] text-[#64748B] tabular-nums text-start">
                          {formatSimpleNumber(c.userNumioNumber)}
                        </p>
                      )}

                      <div className="mt-1 flex items-center justify-between gap-2">
                        <p className="truncate text-[12px] text-[#525D6A]">
                          {c.lastMessageText || tx('محادثة جديدة', 'New chat')}
                        </p>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {c.status === 'ended' && (
                            <span className="text-[10.5px] font-semibold text-[#B45309]">
                              {tx('منتهية', 'Ended')}
                            </span>
                          )}
                          {c.status === 'deleted' && (
                            <span className="text-[10.5px] font-semibold text-[#DC2626]">
                              {tx('محذوفة', 'Deleted')}
                            </span>
                          )}
                          {c.unreadForAdmin > 0 && c.status === 'open' && (
                            <span className="inline-flex h-4.5 min-w-[18px] items-center justify-center rounded-full bg-[#1D63ED] px-1 text-[10px] font-bold text-white tabular-nums">
                              {c.unreadForAdmin}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Detail Conversation View */}
        <section
          className={`flex flex-col ${!selectedChatId ? 'hidden lg:flex' : 'flex'}`}
        >
          {!selectedChat ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center text-[#64748B]">
              <MessageSquare className="h-9 w-9 opacity-30" aria-hidden="true" />
              <p className="mt-3 text-[13.5px] font-medium">
                {tx('اختر محادثة لعرض الرسائل والرد عليها مباشرة.', 'Select a chat to read and reply.')}
              </p>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF1F5] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedChatId(null);
                      setSelectedChat(null);
                      setMessages([]);
                    }}
                    aria-label={tx('رجوع', 'Back')}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#525D6A] hover:bg-[#F1F5F9] lg:hidden"
                  >
                    <ArrowRight className="h-4 w-4 ltr:rotate-180" aria-hidden="true" />
                  </button>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p
                        dir={selectedChat.userIsNamed ? undefined : 'ltr'}
                        className={`truncate text-[14px] font-bold text-[#0D1117] ${
                          selectedChat.userIsNamed ? '' : 'font-id tabular-nums'
                        }`}
                      >
                        {selectedChat.userIsNamed && selectedChat.userDisplayName
                          ? selectedChat.userDisplayName
                          : formatSimpleNumber(selectedChat.userNumioNumber)}
                      </p>
                      {selectedChat.userIsVerified && <VerifiedBadge size="xs" />}
                    </div>
                    <p className="text-[11.5px] text-[#64748B]">
                      {selectedChat.userIsNamed && (
                        <>
                          <span dir="ltr" className="font-id tabular-nums">
                            {formatSimpleNumber(selectedChat.userNumioNumber)}
                          </span>
                          <span className="mx-1.5">·</span>
                        </>
                      )}
                      {selectedChat.status === 'open'
                        ? tx('نشطة', 'Open')
                        : selectedChat.status === 'ended'
                          ? tx('منتهية', 'Ended')
                          : tx('في المحذوفة', 'Deleted')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {selectedChat.status === 'open' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleEndChat(selectedChat)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-[#FFFBEB] px-3 text-[12px] font-semibold text-[#B45309] hover:bg-[#FEF3C7] disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('إنهاء الدردشة', 'End chat')}</span>
                    </button>
                  )}

                  {selectedChat.status !== 'deleted' ? (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handleMoveToDeleted(selectedChat)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[12px] font-medium text-[#525D6A] hover:border-[#FCA5A5] hover:bg-[#FEF2F2] hover:text-[#DC2626] disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('نقل للمحذوفة', 'Archive')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handlePermanentDelete(selectedChat)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#DC2626] px-3 text-[12px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('حذف نهائي', 'Delete permanently')}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Messages List */}
              <div className="flex-1 overflow-y-auto bg-[#F8FAFC] px-4 py-4">
                {loadingMessages ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-5 w-5 animate-spin text-[#1D63ED]" />
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {messages.map((m) => {
                      const isAdmin = m.senderRole === 'admin';
                      return (
                        <div
                          key={m.id}
                          className={`flex ${isAdmin ? 'justify-end' : 'justify-start'}`}
                        >
                          <div
                            className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed sm:max-w-[70%] ${
                              isAdmin
                                ? 'rounded-ee-md bg-[#1D63ED] text-white'
                                : 'rounded-es-md border border-[#E2E8F0] bg-white text-[#0D1117]'
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">{m.body}</p>
                            <p
                              className={`mt-1 text-[10px] tabular-nums text-end ${
                                isAdmin ? 'text-white/75' : 'text-[#64748B]'
                              }`}
                            >
                              {formatMessageTime(m.createdAt, isEn)}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                    <div ref={listEndRef} />
                  </div>
                )}
              </div>

              {/* Bottom Composer / Status Strip */}
              <div className="border-t border-[#EEF1F5] bg-white p-3">
                {selectedChat.status === 'open' ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendReply();
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value.slice(0, 2000))}
                      placeholder={tx('اكتب ردك للمستخدم...', 'Write your reply to the user...')}
                      className="h-10 flex-1 rounded-xl border border-[#DCE3EC] bg-[#F8FAFC] px-3.5 text-[13px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={sending || !replyText.trim()}
                      className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[12.5px] font-semibold text-white hover:bg-[#1652C9] disabled:opacity-45"
                    >
                      {sending ? (
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                      )}
                      <span>{tx('إرسال', 'Send')}</span>
                    </button>
                  </form>
                ) : selectedChat.status === 'ended' ? (
                  <p className="py-1 text-center text-[12.5px] text-[#64748B]">
                    {tx(
                      'تم إنهاء هذه الدردشة. عند فتح المستخدم لدردشة جديدة ستنتقل تلقائياً إلى دردشات الدعم المحذوفة.',
                      'This chat is ended. When the user starts a new chat, it moves automatically to deleted support chats.'
                    )}
                  </p>
                ) : (
                  <p className="py-1 text-center text-[12.5px] text-[#DC2626]">
                    {tx(
                      'هذه الدردشة في قسم دردشات الدعم المحذوفة — يمكنك حذفها نهائياً من الزر أعلاه.',
                      'This chat is in deleted support chats — use the button above to delete it permanently.'
                    )}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
