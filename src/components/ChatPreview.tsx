import { useEffect, useRef, useState } from 'react';
import { CheckCheck, Lock, SendHorizontal } from 'lucide-react';
import { INITIAL_THREADS } from '../data/numioData';
import {
  ApiError,
  ApiMessage,
  ApiThread,
  fetchPreviewThreads,
  fetchUserThreads,
  sendThreadMessage,
} from '../lib/api';

interface ChatPreviewProps {
  authToken: string | null;
}

function Avatar({
  src,
  alt,
  initials,
  sizeClass = 'h-8 w-8',
}: {
  src: string;
  alt: string;
  initials: string;
  sizeClass?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <span
        className={`${sizeClass} inline-flex shrink-0 items-center justify-center rounded-full bg-[#EEF4FF] text-xs font-semibold text-[#1D63ED]`}
        aria-hidden="true"
      >
        {initials}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} shrink-0 rounded-full object-cover object-top`}
    />
  );
}

function getCurrentTime(): string {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export function ChatPreview({ authToken }: ChatPreviewProps) {
  const [threads, setThreads] = useState<ApiThread[]>(INITIAL_THREADS);
  const [activeId, setActiveId] = useState<string>(INITIAL_THREADS[0].id);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [replyCounts, setReplyCounts] = useState<Record<string, number>>({});
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setSendError('');

    const load = async () => {
      try {
        const fetched = authToken
          ? await fetchUserThreads(authToken)
          : await fetchPreviewThreads();
        if (cancelled || fetched.length === 0) return;
        setThreads(fetched);
        setActiveId((prev) => (fetched.some((t) => t.id === prev) ? prev : fetched[0].id));
      } catch {
        // Keep bundled starter preview threads if DATABASE_URL is not yet configured.
        if (!cancelled && !authToken) {
          setThreads(INITIAL_THREADS);
          setActiveId((prev) =>
            INITIAL_THREADS.some((t) => t.id === prev) ? prev : INITIAL_THREADS[0].id
          );
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const activeThread = threads.find((t) => t.id === activeId) ?? threads[0];

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeThread.id, activeThread.messages.length]);

  const appendMessage = (threadId: string, message: ApiMessage) => {
    setThreads((prev) =>
      prev.map((thread) =>
        thread.id === threadId
          ? { ...thread, messages: [...thread.messages, message] }
          : thread
      )
    );
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;

    const targetId = activeThread.id;
    setSendError('');

    if (authToken) {
      setSending(true);
      try {
        const saved = await sendThreadMessage(authToken, targetId, text);
        appendMessage(targetId, saved);
        setDraft('');
      } catch (err) {
        setSendError(
          err instanceof ApiError ? err.message : 'تعذر حفظ الرسالة في قاعدة البيانات.'
        );
      } finally {
        setSending(false);
      }
      return;
    }

    // Signed-out interactive landing preview
    const timestamp = getCurrentTime();
    appendMessage(targetId, {
      id: `me-${Date.now()}`,
      sender: 'me',
      text,
      time: timestamp,
      read: true,
    });
    setDraft('');

    const localMatch =
      INITIAL_THREADS.find((t) => t.name === activeThread.name) ?? INITIAL_THREADS[0];
    const replyIndex = replyCounts[targetId] ?? 0;
    const replyText = localMatch.replyPool[replyIndex % localMatch.replyPool.length];
    setReplyCounts((prev) => ({ ...prev, [targetId]: replyIndex + 1 }));

    window.setTimeout(() => {
      appendMessage(targetId, {
        id: `them-${Date.now()}`,
        sender: 'them',
        text: replyText,
        time: getCurrentTime(),
      });
    }, 650);
  };

  return (
    <div
      className="mx-auto flex w-full max-w-[460px] flex-col overflow-hidden rounded-[24px] border border-[#E4E8EE] bg-white shadow-[0_20px_50px_-28px_rgba(13,17,23,0.18)] lg:mx-0 lg:ms-auto lg:max-w-[560px]"
      aria-label="معاينة تفاعلية لمحادثات Numio"
    >
      {/* Thread Switcher Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[#EEF1F5] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar
            src={activeThread.avatar}
            alt={activeThread.name}
            initials={activeThread.initials}
            sizeClass="h-9 w-9"
          />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[#0D1117] leading-tight">
              {activeThread.name}
            </p>
            <p className="mt-0.5 flex items-center gap-1 text-[12px] text-[#525D6A] leading-tight">
              <Lock className="h-3 w-3 shrink-0 text-[#525D6A]" aria-hidden="true" />
              <span className="truncate">{activeThread.subtitle}</span>
            </p>
          </div>
        </div>

        <div
          className="flex shrink-0 items-center gap-1 rounded-xl bg-[#F5F7FA] p-1"
          role="tablist"
          aria-label="اختيار محادثة"
        >
          {threads.map((thread) => {
            const selected = thread.id === activeThread.id;
            return (
              <button
                key={thread.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveId(thread.id)}
                className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors duration-150 ${
                  selected
                    ? 'bg-white text-[#0D1117] shadow-[0_1px_2px_rgba(13,17,23,0.08)]'
                    : 'text-[#525D6A] hover:text-[#0D1117]'
                }`}
              >
                {thread.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* Messages Area */}
      <div
        ref={scrollRef}
        className="flex h-[280px] flex-col gap-2.5 overflow-y-auto bg-[#FAFBFD] px-4 py-4 sm:h-[300px]"
      >
        <p className="mx-auto mb-1 text-[12px] text-[#687382]">اليوم</p>

        {activeThread.messages.map((msg) => {
          const isMe = msg.sender === 'me';
          return (
            <div
              key={msg.id}
              className={`animate-msg-enter flex max-w-[82%] flex-col ${
                isMe ? 'self-start items-start' : 'self-end items-end'
              }`}
            >
              <div
                className={`rounded-2xl px-3.5 py-2.5 text-[14px] leading-[1.55] ${
                  isMe
                    ? 'rounded-tr-md bg-[#1D63ED] text-white'
                    : 'rounded-tl-md bg-white text-[#0D1117] border border-[#E8ECF2]'
                }`}
              >
                {msg.text}
              </div>
              <div className="mt-1 flex items-center gap-1 px-1 text-[11px] text-[#687382] tabular-nums">
                <span>{msg.time}</span>
                {isMe && msg.read && (
                  <CheckCheck
                    className="h-3.5 w-3.5 text-[#1D63ED]"
                    aria-label="مقروءة"
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {sendError && (
        <p
          className="border-t border-[#F6D6D3] bg-[#FFF5F4] px-4 py-2 text-[12px] font-medium text-[#B42318]"
          role="alert"
        >
          {sendError}
        </p>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSend}
        className="flex items-center gap-2 border-t border-[#EEF1F5] bg-white px-3 py-2.5"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={authToken ? 'اكتب رسالة لحفظها...' : 'جرّب كتابة رسالة...'}
          aria-label="كتابة رسالة في المحادثة"
          maxLength={1000}
          className="h-10 min-w-0 flex-1 rounded-xl bg-[#F5F7FA] px-3.5 text-[14px] text-[#0D1117] placeholder:text-[#6B7685] transition-colors focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/25"
        />
        <button
          type="submit"
          aria-label="إرسال الرسالة"
          disabled={!draft.trim() || sending}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1D63ED] text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#DCE3ED] disabled:text-[#7D8896]"
        >
          <SendHorizontal className="h-4 w-4 scale-x-[-1]" aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
