import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCheck,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SendHorizontal,
  Trash2,
  UserRound,
  Users,
} from 'lucide-react';
import {
  ApiContact,
  ApiError,
  ApiMessage,
  ApiThread,
  ApiUser,
  addContact,
  deleteContact,
  fetchContacts,
  fetchUserThreads,
  sendThreadMessage,
  startChatWithContact,
  updateAccountSettings,
} from '../lib/api';
import { NumioLogo } from './NumioLogo';

type AppTab = 'chats' | 'contacts' | 'account';

interface NumioAppShellProps {
  token: string;
  user: ApiUser;
  justSignedUp: boolean;
  onDismissWelcome: () => void;
  onUserUpdated: (user: ApiUser) => void;
  onLogout: () => void;
}

function Avatar({
  src,
  alt,
  initials,
  sizeClass = 'h-10 w-10',
}: {
  src?: string;
  alt: string;
  initials: string;
  sizeClass?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <span
        className={`${sizeClass} inline-flex shrink-0 items-center justify-center rounded-full bg-[#EEF4FF] text-[14px] font-semibold text-[#1D63ED]`}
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

export function NumioAppShell({
  token,
  user,
  justSignedUp,
  onDismissWelcome,
  onUserUpdated,
  onLogout,
}: NumioAppShellProps) {
  const [activeTab, setActiveTab] = useState<AppTab>('chats');

  // Chats state
  const [threads, setThreads] = useState<ApiThread[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [threadsError, setThreadsError] = useState('');
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [copiedWelcome, setCopiedWelcome] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Contacts state
  const [contacts, setContacts] = useState<ApiContact[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [showAddContact, setShowAddContact] = useState(false);
  const [newContactNumber, setNewContactNumber] = useState('');
  const [newContactName, setNewContactName] = useState('');
  const [addingContact, setAddingContact] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);

  // Account state
  const [displayName, setDisplayName] = useState(user.displayName);
  const [email, setEmail] = useState(user.email ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copiedAccountNum, setCopiedAccountNum] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [accountSaved, setAccountSaved] = useState('');

  useEffect(() => {
    setDisplayName(user.displayName);
    setEmail(user.email ?? '');
  }, [user.displayName, user.email]);

  const loadThreads = useCallback(
    async (preferredThreadId?: string) => {
      setLoadingThreads(true);
      setThreadsError('');
      try {
        const list = await fetchUserThreads(token);
        setThreads(list);
        setActiveThreadId((prev) => {
          if (preferredThreadId && list.some((t) => t.id === preferredThreadId)) {
            return preferredThreadId;
          }
          if (prev && list.some((t) => t.id === prev)) {
            return prev;
          }
          return list[0]?.id ?? null;
        });
      } catch (err) {
        setThreadsError(err instanceof ApiError ? err.message : 'تعذر تحميل الدردشات.');
      } finally {
        setLoadingThreads(false);
      }
    },
    [token]
  );

  const loadContacts = useCallback(async () => {
    setLoadingContacts(true);
    setContactsError('');
    try {
      const list = await fetchContacts(token);
      setContacts(list);
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : 'تعذر تحميل جهات الاتصال.');
    } finally {
      setLoadingContacts(false);
    }
  }, [token]);

  useEffect(() => {
    void loadThreads();
    void loadContacts();
  }, [loadThreads, loadContacts]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter((t) => {
      const lastMsg = t.messages[t.messages.length - 1]?.text ?? '';
      return (
        t.name.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        (t.peerNumioNumber ?? '').includes(q) ||
        lastMsg.toLowerCase().includes(q)
      );
    });
  }, [threads, searchQuery]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  useEffect(() => {
    if (activeTab === 'chats' && activeThread) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeTab, activeThread?.id, activeThread?.messages.length]);

  const copyText = async (text: string, onDone: (state: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      window.setTimeout(() => onDone(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts.
    }
  };

  const handleSelectThread = (threadId: string) => {
    setActiveThreadId(threadId);
    setMobileThreadOpen(true);
    setSendError('');
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !activeThread || sending) return;

    const targetId = activeThread.id;
    setSending(true);
    setSendError('');
    try {
      const saved: ApiMessage = await sendThreadMessage(token, targetId, text);
      setThreads((prev) => {
        const updated = prev.map((t) =>
          t.id === targetId ? { ...t, messages: [...t.messages, saved] } : t
        );
        const idx = updated.findIndex((t) => t.id === targetId);
        if (idx > 0) {
          const [moved] = updated.splice(idx, 1);
          updated.unshift(moved);
        }
        return updated;
      });
      setDraft('');
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : 'تعذر إرسال الرسالة.');
    } finally {
      setSending(false);
    }
  };

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingContact) return;
    const cleanNum = newContactNumber.replace(/\D/g, '');
    if (!/^011\d{8}$/.test(cleanNum)) {
      setContactsError('أدخل رقم Numio صحيحاً مكوناً من 11 رقماً ويبدأ بـ 011.');
      return;
    }
    setContactsError('');
    setAddingContact(true);
    try {
      const created = await addContact(token, {
        numioNumber: cleanNum,
        nickname: newContactName.trim() || undefined,
      });
      setContacts((prev) => [created, ...prev]);
      setNewContactNumber('');
      setNewContactName('');
      setShowAddContact(false);
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : 'تعذر إضافة جهة الاتصال.');
    } finally {
      setAddingContact(false);
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    setContactsError('');
    try {
      await deleteContact(token, contactId);
      setContacts((prev) => prev.filter((c) => c.id !== contactId));
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : 'تعذر حذف جهة الاتصال.');
    }
  };

  const handleMessageContact = async (contactId: string) => {
    setOpeningChatId(contactId);
    setContactsError('');
    try {
      const threadId = await startChatWithContact(token, contactId);
      await loadThreads(threadId);
      setActiveTab('chats');
      setMobileThreadOpen(true);
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : 'تعذر فتح المحادثة.');
    } finally {
      setOpeningChatId(null);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingAccount) return;

    const payload: { displayName?: string; email?: string; password?: string } = {};
    const trimmedName = displayName.trim();
    const trimmedEmail = email.trim();

    if (trimmedName && trimmedName !== user.displayName) {
      if (trimmedName.length < 2) {
        setAccountError('الاسم يجب أن يتكون من حرفين على الأقل.');
        return;
      }
      payload.displayName = trimmedName;
    }

    if (trimmedEmail && trimmedEmail.toLowerCase() !== (user.email ?? '').toLowerCase()) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setAccountError('يرجى إدخال بريد إلكتروني صحيح.');
        return;
      }
      payload.email = trimmedEmail;
    }

    if (newPassword) {
      if (newPassword.length < 6) {
        setAccountError('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.');
        return;
      }
      payload.password = newPassword;
    }

    if (!payload.displayName && !payload.email && !payload.password) {
      setAccountError('لم تقم بإدخال أي تغيير لحفظه.');
      return;
    }

    setAccountError('');
    setAccountSaved('');
    setSavingAccount(true);
    try {
      const updated = await updateAccountSettings(token, payload);
      onUserUpdated(updated);
      setNewPassword('');
      setAccountSaved('تم حفظ تحديثات حسابك بنجاح.');
    } catch (err) {
      setAccountError(err instanceof ApiError ? err.message : 'تعذر حفظ التغييرات.');
    } finally {
      setSavingAccount(false);
    }
  };

  const tabTitle =
    activeTab === 'chats'
      ? 'الدردشات'
      : activeTab === 'contacts'
        ? 'جهات إتصالي'
        : 'حسابي';

  const hideBottomBarOnMobileThread = activeTab === 'chats' && mobileThreadOpen;

  return (
    <div className="flex h-[100dvh] flex-col bg-[#F5F7FA] text-[#0D1117]">
      {/* Compact Sticky Top Header */}
      <header
        className={`shrink-0 border-b border-[#E4E8EE] bg-white ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
      >
        <div className="mx-auto flex h-14 max-w-[1160px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <NumioLogo size="sm" />
            <span aria-hidden="true" className="text-[#D4DBE5]">
              /
            </span>
            <h1 className="truncate text-[16px] font-semibold text-[#0D1117]">{tabTitle}</h1>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {activeTab === 'chats' && (
              <>
                <button
                  type="button"
                  onClick={() => void loadThreads(activeThreadId ?? undefined)}
                  aria-label="تحديث الدردشات"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${loadingThreads ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('contacts');
                    setShowAddContact(true);
                  }}
                  className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">محادثة جديدة</span>
                </button>
              </>
            )}
            {activeTab === 'contacts' && (
              <button
                type="button"
                onClick={() => setShowAddContact((prev) => !prev)}
                className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>إضافة رقم</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main
        className={`flex-1 overflow-hidden ${hideBottomBarOnMobileThread ? 'pb-0' : 'pb-16'}`}
      >
        {/* CHATS TAB */}
        {activeTab === 'chats' && (
          <div className="mx-auto flex h-full max-w-[1160px] flex-col lg:grid lg:grid-cols-[340px_1fr] lg:border-x lg:border-[#E4E8EE] lg:bg-white">
            {/* Thread List Column */}
            <aside
              className={`flex h-full flex-col border-l border-[#EEF1F5] bg-white ${
                mobileThreadOpen ? 'hidden lg:flex' : 'flex'
              }`}
              aria-label="قائمة الدردشات"
            >
              {justSignedUp && (
                <div className="mx-3 mt-3 flex items-center justify-between gap-2 rounded-2xl border border-[#DCE6FA] bg-[#F4F8FF] px-3.5 py-2.5 text-[12px] text-[#0D1117]">
                  <div className="min-w-0">
                    <p className="text-[#525D6A]">تم إنشاء رقمك بنجاح</p>
                    <p
                      className="font-bold tracking-[0.04em] text-[#0D1117] tabular-nums"
                      dir="ltr"
                    >
                      {user.numioNumber}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(user.numioNumber, setCopiedWelcome)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-white px-2.5 text-[12px] font-medium text-[#1D63ED] border border-[#DCE6FA] hover:bg-[#EEF4FF]"
                    >
                      {copiedWelcome ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{copiedWelcome ? 'نُسخ' : 'نسخ'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onDismissWelcome}
                      className="px-1.5 py-1 text-[12px] text-[#687382] hover:text-[#0D1117]"
                    >
                      إخفاء
                    </button>
                  </div>
                </div>
              )}

              {/* Search */}
              <div className="p-3">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687382]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث في الدردشات..."
                    aria-label="ابحث في الدردشات"
                    className="h-10 w-full rounded-xl bg-[#F5F7FA] pl-3 pr-9 text-[14px] text-[#0D1117] placeholder:text-[#6B7685] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>
              </div>

              {threadsError && (
                <p className="px-4 pb-2 text-[13px] font-medium text-[#C0362C]" role="alert">
                  {threadsError}
                </p>
              )}

              {/* Scrollable List */}
              <div className="flex-1 overflow-y-auto divide-y divide-[#F2F4F7]">
                {loadingThreads && threads.length === 0 ? (
                  <p className="px-4 py-10 text-center text-[14px] text-[#687382]">
                    جاري تحميل الدردشات...
                  </p>
                ) : filteredThreads.length === 0 ? (
                  <div className="px-5 py-12 text-center">
                    <p className="text-[14px] font-medium text-[#0D1117]">لا توجد محادثات</p>
                    <p className="mt-1 text-[13px] text-[#687382]">
                      أضف رقم جهة اتصال لبدء محادثة جديدة.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('contacts');
                        setShowAddContact(true);
                      }}
                      className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-[#EEF4FF] px-4 text-[13px] font-medium text-[#1D63ED] hover:bg-[#DFEAFE]"
                    >
                      إضافة جهة اتصال
                    </button>
                  </div>
                ) : (
                  filteredThreads.map((thread) => {
                    const lastMsg = thread.messages[thread.messages.length - 1];
                    const selected = thread.id === activeThreadId;
                    return (
                      <button
                        key={thread.id}
                        type="button"
                        onClick={() => handleSelectThread(thread.id)}
                        className={`flex w-full items-center gap-3 px-4 py-3.5 text-right transition-colors duration-150 ${
                          selected ? 'bg-[#EEF4FF]' : 'hover:bg-[#F8FAFC]'
                        }`}
                      >
                        <Avatar
                          src={thread.avatar}
                          alt={thread.name}
                          initials={thread.initials}
                          sizeClass="h-11 w-11"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-[15px] font-semibold text-[#0D1117]">
                              {thread.name}
                            </p>
                            {lastMsg && (
                              <span className="shrink-0 text-[12px] text-[#687382] tabular-nums">
                                {lastMsg.time}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate text-[13px] text-[#525D6A]">
                            {lastMsg ? lastMsg.text : thread.subtitle}
                          </p>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Active Conversation Column */}
            <section
              className={`flex h-full flex-col bg-[#FAFBFD] ${
                mobileThreadOpen ? 'flex' : 'hidden lg:flex'
              }`}
              aria-label="المحادثة النشطة"
            >
              {activeThread ? (
                <>
                  {/* Conversation Top Bar */}
                  <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#E4E8EE] bg-white px-4">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setMobileThreadOpen(false)}
                        aria-label="العودة إلى الدردشات"
                        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#0D1117] hover:bg-[#F5F7FA] lg:hidden"
                      >
                        <ArrowRight className="h-5 w-5" aria-hidden="true" />
                      </button>
                      <Avatar
                        src={activeThread.avatar}
                        alt={activeThread.name}
                        initials={activeThread.initials}
                        sizeClass="h-9 w-9"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-semibold leading-tight text-[#0D1117]">
                          {activeThread.name}
                        </p>
                        <p className="mt-0.5 flex items-center gap-1 truncate text-[12px] leading-tight text-[#687382]">
                          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span dir={activeThread.peerNumioNumber ? 'ltr' : undefined}>
                            {activeThread.peerNumioNumber ?? activeThread.subtitle}
                          </span>
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Messages Feed */}
                  <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
                    <div className="mx-auto flex max-w-[740px] flex-col gap-2.5">
                      {activeThread.messages.length === 0 ? (
                        <p className="my-12 text-center text-[14px] text-[#687382]">
                          ابدأ المحادثة بكتابة أول رسالة بالأسفل.
                        </p>
                      ) : (
                        activeThread.messages.map((msg) => {
                          const isMe = msg.sender === 'me';
                          return (
                            <div
                              key={msg.id}
                              className={`animate-msg-enter flex max-w-[80%] flex-col ${
                                isMe ? 'self-start items-start' : 'self-end items-end'
                              }`}
                            >
                              <div
                                className={`rounded-2xl px-4 py-2.5 text-[14px] leading-[1.6] ${
                                  isMe
                                    ? 'rounded-tr-md bg-[#1D63ED] text-white'
                                    : 'rounded-tl-md border border-[#E4E8EE] bg-white text-[#0D1117]'
                                }`}
                              >
                                {msg.text}
                              </div>
                              <div className="mt-1 flex items-center gap-1 px-1 text-[11px] text-[#687382] tabular-nums">
                                <span>{msg.time}</span>
                                {isMe && msg.read && (
                                  <CheckCheck
                                    className="h-3.5 w-3.5 text-[#1D63ED]"
                                    aria-label="تم الإرسال"
                                  />
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                      <div ref={messagesEndRef} />
                    </div>
                  </div>

                  {sendError && (
                    <p
                      className="border-t border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2 text-[12px] font-medium text-[#C0362C]"
                      role="alert"
                    >
                      {sendError}
                    </p>
                  )}

                  {/* Message Composer */}
                  <form
                    onSubmit={handleSendMessage}
                    className="shrink-0 border-t border-[#E4E8EE] bg-white px-4 py-3"
                  >
                    <div className="mx-auto flex max-w-[740px] items-center gap-2">
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder="اكتب رسالة..."
                        aria-label="اكتب رسالة"
                        maxLength={1000}
                        className="h-11 min-w-0 flex-1 rounded-xl bg-[#F5F7FA] px-4 text-[14px] text-[#0D1117] placeholder:text-[#6B7685] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/25"
                      />
                      <button
                        type="submit"
                        aria-label="إرسال"
                        disabled={!draft.trim() || sending}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#1D63ED] text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#DCE3ED] disabled:text-[#7D8896]"
                      >
                        <SendHorizontal className="h-4 w-4 scale-x-[-1]" aria-hidden="true" />
                      </button>
                    </div>
                  </form>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                  <MessageSquare className="h-9 w-9 text-[#9AA8BF]" aria-hidden="true" />
                  <p className="mt-3 text-[15px] font-medium text-[#0D1117]">
                    اختر محادثة للبدء
                  </p>
                  <p className="mt-1 text-[13px] text-[#687382]">
                    جميع رسائلك محفوظة ومزامنة مباشرة عبر حسابك في Numio.
                  </p>
                </div>
              )}
            </section>
          </div>
        )}

        {/* CONTACTS TAB */}
        {activeTab === 'contacts' && (
          <div className="mx-auto h-full max-w-[760px] overflow-y-auto px-4 py-5 sm:px-6">
            {showAddContact && (
              <form
                onSubmit={handleAddContact}
                className="mb-5 rounded-[20px] border border-[#E4E8EE] bg-white p-5 space-y-3.5"
                noValidate
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-[16px] font-semibold text-[#0D1117]">
                    إضافة جهة اتصال جديدة
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowAddContact(false)}
                    className="text-[13px] text-[#687382] hover:text-[#0D1117]"
                  >
                    إلغاء
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="contact-number"
                      className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                    >
                      رقم Numio
                    </label>
                    <input
                      id="contact-number"
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      value={newContactNumber}
                      onChange={(e) =>
                        setNewContactNumber(e.target.value.replace(/[^\d\s]/g, '').slice(0, 14))
                      }
                      placeholder="01188265411"
                      className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] font-medium text-[#0D1117] tabular-nums placeholder:font-normal placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="contact-name"
                      className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                    >
                      الاسم (اختياري)
                    </label>
                    <input
                      id="contact-name"
                      type="text"
                      value={newContactName}
                      onChange={(e) => setNewContactName(e.target.value)}
                      placeholder="مثال: خالد"
                      maxLength={50}
                      className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={addingContact}
                  className="h-10 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6] sm:w-auto"
                >
                  {addingContact ? 'جاري الحفظ...' : 'حفظ جهة الاتصال'}
                </button>
              </form>
            )}

            {contactsError && (
              <p
                className="mb-4 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2.5 text-[13px] font-medium text-[#C0362C]"
                role="alert"
              >
                {contactsError}
              </p>
            )}

            <div className="overflow-hidden rounded-[20px] border border-[#E4E8EE] bg-white">
              {loadingContacts ? (
                <p className="px-4 py-12 text-center text-[14px] text-[#687382]">
                  جاري تحميل جهات الاتصال...
                </p>
              ) : contacts.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <Users className="mx-auto h-9 w-9 text-[#9AA8BF]" aria-hidden="true" />
                  <p className="mt-3 text-[16px] font-semibold text-[#0D1117]">
                    لا توجد جهات اتصال بعد
                  </p>
                  <p className="mx-auto mt-1 max-w-[36ch] text-[14px] text-[#525D6A]">
                    أضف رقم Numio الخاص بأصدقائك (مثل 01188265411) لبدء مراسلتهم مباشرة.
                  </p>
                  {!showAddContact && (
                    <button
                      type="button"
                      onClick={() => setShowAddContact(true)}
                      className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>إضافة جهة اتصال</span>
                    </button>
                  )}
                </div>
              ) : (
                <ul className="divide-y divide-[#EEF1F5]">
                  {contacts.map((contact) => (
                    <li
                      key={contact.id}
                      className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar
                          initials={contact.nickname.slice(0, 1) || 'N'}
                          alt={contact.nickname}
                          sizeClass="h-11 w-11"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-[15px] font-semibold text-[#0D1117]">
                            {contact.nickname}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-[#687382]">
                            <span className="tabular-nums" dir="ltr">
                              {contact.numioNumber}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{contact.registered ? 'مستخدم مسجل' : 'غير مسجل بعد'}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleMessageContact(contact.id)}
                          disabled={openingChatId === contact.id}
                          className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#EEF4FF] px-3.5 text-[13px] font-medium text-[#1D63ED] transition-colors hover:bg-[#DFEAFE] disabled:opacity-60"
                        >
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>مراسلة</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteContact(contact.id)}
                          aria-label={`حذف ${contact.nickname}`}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-[#687382] transition-colors hover:bg-[#FFF5F4] hover:text-[#C0362C]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* ACCOUNT TAB */}
        {activeTab === 'account' && (
          <div className="mx-auto h-full max-w-[540px] overflow-y-auto px-4 py-5 sm:px-6">
            <div className="rounded-[24px] border border-[#E4E8EE] bg-white p-6">
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E4E8EE] bg-[#F5F7FA] px-4 py-3.5">
                <div>
                  <p className="text-[12px] text-[#687382]">رقمك الشخصي في Numio</p>
                  <p
                    className="mt-0.5 text-[22px] font-bold tracking-[0.05em] text-[#0D1117] tabular-nums"
                    dir="ltr"
                  >
                    {user.numioNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText(user.numioNumber, setCopiedAccountNum)}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC]"
                >
                  {copiedAccountNum ? (
                    <>
                      <Check className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                      <span>تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>نسخ</span>
                    </>
                  )}
                </button>
              </div>

              <form onSubmit={handleSaveAccount} className="mt-5 space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="profile-name"
                    className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                  >
                    الاسم الظاهر
                  </label>
                  <input
                    id="profile-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={50}
                    className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[14px] text-[#0D1117] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-email"
                    className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                  >
                    البريد الإلكتروني (اختياري لاسترداد الحساب)
                  </label>
                  <input
                    id="profile-email"
                    type="email"
                    dir="ltr"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    maxLength={120}
                    className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="profile-password"
                    className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                  >
                    {user.hasPassword ? 'تغيير كلمة المرور' : 'تعيين كلمة مرور'}
                  </label>
                  <div className="relative" dir="ltr">
                    <input
                      id="profile-password"
                      type={showPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="6 أحرف على الأقل"
                      autoComplete="new-password"
                      maxLength={128}
                      className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                      className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#687382] hover:text-[#0D1117]"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {!user.hasPassword && (
                    <p className="mt-1 text-[12px] text-[#687382]">
                      تم تخطي كلمة المرور عند التسجيل — يفضّل تعيينها الآن للتمكن من الدخول لاحقاً.
                    </p>
                  )}
                </div>

                {accountError && (
                  <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                    {accountError}
                  </p>
                )}
                {accountSaved && (
                  <p className="text-[13px] font-medium text-[#1D63ED]" role="status">
                    {accountSaved}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={savingAccount}
                  className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                >
                  {savingAccount ? 'جاري الحفظ...' : 'حفظ التغييرات'}
                </button>
              </form>

              <div className="mt-5 border-t border-[#EEF1F5] pt-4">
                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#F0D4D1] bg-white px-5 text-[14px] font-medium text-[#C0362C] transition-colors hover:bg-[#FFF6F5]"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                  <span>تسجيل الخروج</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Fixed Bottom Navigation Bar: الدردشات - جهات إتصالي - حسابي */}
      <nav
        className={`fixed bottom-0 left-0 right-0 z-40 border-t border-[#E4E8EE] bg-white/95 backdrop-blur-md ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
        aria-label="التنقل السفلي"
      >
        <div className="mx-auto grid h-16 max-w-[640px] grid-cols-3 items-center px-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('chats');
              setMobileThreadOpen(false);
            }}
            aria-current={activeTab === 'chats' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 ${
              activeTab === 'chats'
                ? 'text-[#1D63ED]'
                : 'text-[#687382] hover:text-[#0D1117]'
            }`}
          >
            <MessageSquare
              className="h-5 w-5"
              strokeWidth={activeTab === 'chats' ? 2.3 : 1.8}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap text-[11px] font-medium">الدردشات</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('contacts')}
            aria-current={activeTab === 'contacts' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 ${
              activeTab === 'contacts'
                ? 'text-[#1D63ED]'
                : 'text-[#687382] hover:text-[#0D1117]'
            }`}
          >
            <Users
              className="h-5 w-5"
              strokeWidth={activeTab === 'contacts' ? 2.3 : 1.8}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap text-[11px] font-medium">جهات إتصالي</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('account')}
            aria-current={activeTab === 'account' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 ${
              activeTab === 'account'
                ? 'text-[#1D63ED]'
                : 'text-[#687382] hover:text-[#0D1117]'
            }`}
          >
            <UserRound
              className="h-5 w-5"
              strokeWidth={activeTab === 'account' ? 2.3 : 1.8}
              aria-hidden="true"
            />
            <span className="whitespace-nowrap text-[11px] font-medium">حسابي</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
