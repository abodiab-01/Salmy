import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Headphones,
  Loader2,
  MessageSquarePlus,
  Send,
} from 'lucide-react';
import {
  ApiError,
  ApiSupportChat,
  ApiSupportMessage,
  fetchUserSupportChat,
  sendUserSupportMessage,
  startNewUserSupportChat,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { RealtimeSupportEvent } from '../lib/useRealtime';

interface SupportChatViewProps {
  token: string;
  incomingEvent?: { seq: number; event: RealtimeSupportEvent } | null;
  onBack: () => void;
  onUnreadCleared?: () => void;
  onNotify: (message: string) => void;
}

function formatTime(iso: string, isEn: boolean): string {
  try {
    return new Intl.DateTimeFormat(isEn ? 'en-US' : 'ar', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

export function SupportChatView({
  token,
  incomingEvent,
  onBack,
  onUnreadCleared,
  onNotify,
}: SupportChatViewProps) {
  const { isEn, tx } = useLanguage();
  const [chat, setChat] = useState<ApiSupportChat | null>(null);
  const [messages, setMessages] = useState<ApiSupportMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [startingNew, setStartingNew] = useState(false);

  const listEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const chatRef = useRef<ApiSupportChat | null>(null);
  chatRef.current = chat;
  const onUnreadClearedRef = useRef(onUnreadCleared);
  onUnreadClearedRef.current = onUnreadCleared;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const scrollToBottom = useCallback((smooth = true) => {
    requestAnimationFrame(() => {
      listEndRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'end' });
    });
  }, []);

  const loadChat = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchUserSupportChat(token);
      setChat(data.chat);
      setMessages(data.messages ?? []);
      onUnreadClearedRef.current?.();
      scrollToBottom(false);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحميل محادثة الدعم الفني.', 'Could not load support chat.')
      );
    } finally {
      setLoading(false);
    }
  }, [scrollToBottom, token, tx]);

  useEffect(() => {
    void loadChat();
  }, [loadChat]);

  // Apply real-time support events idempotently
  useEffect(() => {
    if (!incomingEvent) return;
    const { event } = incomingEvent;

    if (event.type === 'support:message' && event.message) {
      const msg = event.message;
      if (event.chat) {
        setChat({ ...event.chat, unreadForUser: 0 });
      }
      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
      onUnreadClearedRef.current?.();
      scrollToBottom(true);
      return;
    }

    if (event.type === 'support:ended') {
      const targetId = event.chatId;
      if (!targetId || chatRef.current?.id === targetId) {
        setChat((prev) =>
          prev
            ? { ...prev, status: 'ended', endedAt: event.endedAt ?? new Date().toISOString() }
            : prev
        );
      }
      return;
    }

    if (event.type === 'support:archived') {
      const targetId = event.chatId;
      if (!targetId || chatRef.current?.id === targetId) {
        setChat(null);
        setMessages([]);
        onNotifyRef.current(
          tx(
            'تم نقل محادثة الدعم السابقة إلى الأرشيف. يمكنك بدء محادثة جديدة الآن.',
            'Previous support chat was archived. You can start a new chat now.'
          )
        );
      }
    }
  }, [incomingEvent, scrollToBottom, tx]);

  // Auto-grow composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  const handleSend = async () => {
    const clean = draft.trim();
    if (!clean || sending || chat?.status === 'ended') return;
    setSending(true);
    setError('');
    try {
      const res = await sendUserSupportMessage(token, clean);
      setChat(res.chat);
      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) return prev;
        return [...prev, res.message];
      });
      setDraft('');
      scrollToBottom(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setChat((prev) => (prev ? { ...prev, status: 'ended' } : prev));
      }
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر إرسال الرسالة. حاول مرة أخرى.', 'Could not send message. Please try again.')
      );
    } finally {
      setSending(false);
    }
  };

  const handleStartNewChat = async () => {
    if (startingNew) return;
    setStartingNew(true);
    setError('');
    try {
      await startNewUserSupportChat(token);
      setChat(null);
      setMessages([]);
      setDraft('');
      onUnreadCleared?.();
      onNotify(
        tx(
          'تم إزالة المحادثة المنتهية وفتح صفحة دردشة جديدة.',
          'Ended chat removed. A new support chat is ready.'
        )
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر فتح محادثة جديدة.', 'Could not open a new support chat.')
      );
    } finally {
      setStartingNew(false);
    }
  };

  const isEnded = chat?.status === 'ended';

  return (
    <div className="flex h-full w-full flex-col bg-[#F4F5F7] dark:bg-[#0A0E17]">
      {/* Sticky Header */}
      <header className="shrink-0 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0F141F]/95">
        <div className="mx-auto flex h-14 w-full max-w-[820px] items-center justify-between gap-3 px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              aria-label={tx('رجوع', 'Back')}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#0D1117] transition-colors hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
            >
              <ArrowRight className="h-[18px] w-[18px] ltr:rotate-180" aria-hidden="true" />
            </button>

            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
              <Headphones className="h-[18px] w-[18px]" aria-hidden="true" />
            </span>

            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-bold leading-tight text-[#0D1117] dark:text-white">
                {tx('الدعم الفني المباشر', 'Live support')}
              </h1>
              <p className="truncate text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                {isEnded
                  ? tx('هذه الدردشة منتهية', 'This chat has ended')
                  : tx('تواصل مباشر مع فريق Salmy', 'Direct chat with Salmy team')}
              </p>
            </div>
          </div>
        </div>
      </header>

      {/* Scrollable Messages Area */}
      <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col">
          {error && (
            <div
              className="mb-4 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2.5 text-[12.5px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
              role="alert"
            >
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex flex-1 flex-col items-center justify-center py-16 text-[#64748B] dark:text-[#94A3B8]">
              <Loader2 className="h-6 w-6 animate-spin text-[#1D63ED] dark:text-[#60A5FA]" />
              <p className="mt-2.5 text-[13px]">{tx('جاري تحميل المحادثة...', 'Loading chat...')}</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]">
                <Headphones className="h-7 w-7" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-[17px] font-bold text-[#0D1117] dark:text-white">
                {tx('كيف يمكننا مساعدتك؟', 'How can we help you?')}
              </h2>
              <p className="mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                {tx(
                  'أرسل رسالتك هنا وستصل مباشرة إلى فريق الدعم الفني للرد عليك بأسرع وقت.',
                  'Send your message here and it goes directly to our support team for a quick reply.'
                )}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 pb-3">
              {messages.map((msg) => {
                const isUser = msg.senderRole === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-relaxed sm:max-w-[70%] ${
                        isUser
                          ? 'rounded-ee-md bg-[#1D63ED] text-white shadow-[0_2px_10px_-4px_rgba(29,99,237,0.45)]'
                          : 'rounded-es-md border border-[#E2E8F0] bg-white text-[#0D1117] dark:border-white/[0.08] dark:bg-[#151C2B] dark:text-[#F1F5F9]'
                      }`}
                    >
                      {!isUser && (
                        <p className="mb-1 text-[11px] font-semibold text-[#1D63ED] dark:text-[#60A5FA]">
                          {tx('الدعم الفني', 'Support team')}
                        </p>
                      )}
                      <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                      <p
                        className={`mt-1 text-[10.5px] tabular-nums ${
                          isUser ? 'text-white/75 text-end' : 'text-[#64748B] dark:text-[#94A3B8] text-end'
                        }`}
                      >
                        {formatTime(msg.createdAt, isEn)}
                      </p>
                    </div>
                  </div>
                );
              })}

              {isEnded && (
                <div className="my-3 flex items-center justify-center">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#059669] dark:text-[#34D399]" aria-hidden="true" />
                    <span>{tx('تم إنهاء هذه المحادثة من قبل الدعم الفني', 'This chat was ended by support')}</span>
                  </span>
                </div>
              )}

              <div ref={listEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Bottom area: either Ended Chat notice + Start New CTA, or active Message Composer */}
      <div className="shrink-0 border-t border-[#E2E8F0] bg-white px-4 py-3 pb-[calc(3.75rem+env(safe-area-inset-bottom))] sm:px-6 dark:border-white/[0.08] dark:bg-[#0F141F]">
        <div className="mx-auto w-full max-w-[820px]">
          {isEnded ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-4 text-center sm:flex-row sm:justify-between sm:text-start dark:border-white/[0.08] dark:bg-white/[0.04]">
              <div className="min-w-0">
                <p className="text-[14.5px] font-bold text-[#0D1117] dark:text-white">
                  {tx('هذه الدردشة منتهية', 'This chat has ended')}
                </p>
                <p className="mt-0.5 text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx(
                    'عند فتح دردشة جديدة سيتم حذف هذه الدردشة من حسابك ونقلها إلى أرشيف الدعم.',
                    'Opening a new chat will remove this ended chat from your view and move it to the support archive.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleStartNewChat()}
                disabled={startingNew}
                className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white whitespace-nowrap transition-colors hover:bg-[#1652C9] disabled:opacity-60"
              >
                {startingNew ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{tx('فتح صفحة دردشة جديدة', 'Open new chat')}</span>
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-end gap-2"
            >
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value.slice(0, 2000))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                rows={1}
                placeholder={tx('اكتب رسالتك للدعم الفني...', 'Write your message to support...')}
                className="max-h-[120px] min-h-[44px] flex-1 resize-none rounded-xl border border-[#DCE3EC] bg-[#F8FAFC] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/10 dark:bg-white/[0.05] dark:text-white dark:focus:border-[#60A5FA] dark:focus:bg-[#131926]"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                aria-label={tx('إرسال', 'Send')}
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1D63ED] text-white transition-colors hover:bg-[#1652C9] disabled:opacity-45"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
                )}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
