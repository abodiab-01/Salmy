import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCheck,
  Copy,
  Eye,
  EyeOff,
  Info,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  ScanLine,
  Search,
  SendHorizontal,
  ShieldCheck,
  Trash2,
  UserRound,
  Users,
  X,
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
import { toEnglishDigits } from '../lib/digits';
import { NumioLogo } from './NumioLogo';
import { QrCodeModal } from './QrCodeModal';
import { QrScannerModal } from './QrScannerModal';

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
  const [showThreadInfo, setShowThreadInfo] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [copiedWelcome, setCopiedWelcome] = useState(false);
  const [copiedPeerNumber, setCopiedPeerNumber] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Contacts state
  const [contacts, setContacts] = useState<ApiContact[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [newContactNumber, setNewContactNumber] = useState('');
  const [newContactName, setNewContactName] = useState('');
  const [addingContact, setAddingContact] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const [addContactOpen, setAddContactOpen] = useState(false);
  const [addContactError, setAddContactError] = useState('');
  const [qrScannedNote, setQrScannedNote] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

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

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) => c.nickname.toLowerCase().includes(q) || c.numioNumber.includes(q)
    );
  }, [contacts, contactSearch]);

  const registeredContactsCount = useMemo(
    () => contacts.filter((c) => c.registered).length,
    [contacts]
  );

  const totalMessagesCount = useMemo(
    () => threads.reduce((acc, t) => acc + t.messages.length, 0),
    [threads]
  );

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
    setCopiedPeerNumber(false);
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

  const openAddContactModal = () => {
    setAddContactError('');
    setQrScannedNote(false);
    setAddContactOpen(true);
  };

  const closeAddContactModal = () => {
    setAddContactOpen(false);
    setAddContactError('');
    setQrScannedNote(false);
  };

  const handleQrScanned = (scannedNumber: string) => {
    setNewContactNumber(scannedNumber);
    setQrScannerOpen(false);
    setAddContactError('');
    setQrScannedNote(true);
    setAddContactOpen(true);
  };

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingContact) return;
    const cleanNum = toEnglishDigits(newContactNumber).replace(/\D/g, '');
    if (!/^\d{11}$/.test(cleanNum)) {
      setAddContactError('أدخل رقم Numio صحيحاً مكوناً من 11 رقماً.');
      return;
    }
    setAddContactError('');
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
      setQrScannedNote(false);
      setAddContactOpen(false);
    } catch (err) {
      setAddContactError(err instanceof ApiError ? err.message : 'تعذر إضافة جهة الاتصال.');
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
    <div className="flex h-[100dvh] w-full flex-col bg-[#F5F7FA] text-[#0D1117]">
      {/* Full-Width Edge-to-Edge Top Header */}
      <header
        className={`shrink-0 border-b border-[#E4E8EE] bg-white ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
      >
        <div className="flex h-14 w-full items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <NumioLogo size="sm" />
            <span aria-hidden="true" className="text-[#D4DBE5]">
              /
            </span>
            <h1 className="truncate text-[16px] font-semibold text-[#0D1117]">{tabTitle}</h1>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span
              className="hidden text-[13px] font-medium text-[#525D6A] tabular-nums md:inline"
              dir="ltr"
            >
              {user.numioNumber}
            </span>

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
                  onClick={() => setActiveTab('contacts')}
                  className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">محادثة جديدة</span>
                </button>
              </>
            )}

            {activeTab === 'contacts' && (
              <button
                type="button"
                onClick={() => void loadContacts()}
                aria-label="تحديث جهات الاتصال"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
              >
                <RefreshCw
                  className={`h-4 w-4 ${loadingContacts ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Full-Screen Workspace Area */}
      <main
        className={`w-full flex-1 overflow-hidden ${hideBottomBarOnMobileThread ? 'pb-0' : 'pb-16'}`}
      >
        {/* CHATS TAB — Full-Viewport 2/3-Column Split */}
        {activeTab === 'chats' && (
          <div
            className={`grid h-full w-full grid-cols-1 bg-white ${
              showThreadInfo && activeThread
                ? 'lg:grid-cols-[340px_1fr] xl:grid-cols-[360px_1fr_300px]'
                : 'lg:grid-cols-[340px_1fr] xl:grid-cols-[360px_1fr]'
            }`}
          >
            {/* Column 1: Conversations List */}
            <aside
              className={`flex h-full min-h-0 flex-col border-l border-[#E4E8EE] bg-white ${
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
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#DCE6FA] bg-white px-2.5 text-[12px] font-medium text-[#1D63ED] hover:bg-[#EEF4FF]"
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

              {/* Search + Compact Count */}
              <div className="border-b border-[#F1F3F7] p-3">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687382]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ابحث بالاسم أو الرقم..."
                    aria-label="ابحث في الدردشات"
                    className="h-10 w-full rounded-xl bg-[#F5F7FA] pl-3 pr-9 text-[14px] text-[#0D1117] placeholder:text-[#6B7685] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>
                <div className="mt-2 flex items-center justify-between px-1 text-[12px] text-[#687382] tabular-nums">
                  <span>{filteredThreads.length} محادثة</span>
                  <span>{totalMessagesCount} رسالة محفوظة</span>
                </div>
              </div>

              {threadsError && (
                <p className="px-4 py-2 text-[13px] font-medium text-[#C0362C]" role="alert">
                  {threadsError}
                </p>
              )}

              <div className="flex-1 divide-y divide-[#F2F4F7] overflow-y-auto">
                {loadingThreads && threads.length === 0 ? (
                  <p className="px-4 py-12 text-center text-[14px] text-[#687382]">
                    جاري تحميل الدردشات...
                  </p>
                ) : filteredThreads.length === 0 ? (
                  <div className="px-5 py-14 text-center">
                    <p className="text-[14px] font-medium text-[#0D1117]">لا توجد محادثات</p>
                    <p className="mt-1 text-[13px] text-[#687382]">
                      أضف رقم جهة اتصال لبدء محادثة جديدة.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('contacts')}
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

            {/* Column 2: Full-Height Active Conversation */}
            <section
              className={`flex h-full min-h-0 flex-col bg-[#FAFBFD] ${
                mobileThreadOpen ? 'flex' : 'hidden lg:flex'
              }`}
              aria-label="المحادثة النشطة"
            >
              {activeThread ? (
                <>
                  <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#E4E8EE] bg-white px-4 sm:px-6">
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

                    <button
                      type="button"
                      onClick={() => setShowThreadInfo((prev) => !prev)}
                      aria-label={showThreadInfo ? 'إخفاء تفاصيل المحادثة' : 'عرض تفاصيل المحادثة'}
                      className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors xl:inline-flex ${
                        showThreadInfo
                          ? 'bg-[#EEF4FF] text-[#1D63ED]'
                          : 'text-[#525D6A] hover:bg-[#F5F7FA] hover:text-[#0D1117]'
                      }`}
                    >
                      <Info className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Full-width fluid messages stream */}
                  <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8 lg:px-10">
                    <div className="flex w-full flex-col gap-3">
                      {activeThread.messages.length === 0 ? (
                        <p className="my-16 text-center text-[14px] text-[#687382]">
                          ابدأ المحادثة بكتابة أول رسالة بالأسفل.
                        </p>
                      ) : (
                        activeThread.messages.map((msg) => {
                          const isMe = msg.sender === 'me';
                          return (
                            <div
                              key={msg.id}
                              className={`animate-msg-enter flex max-w-[min(78%,640px)] flex-col ${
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
                      className="border-t border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2 text-[12px] font-medium text-[#C0362C] sm:px-8"
                      role="alert"
                    >
                      {sendError}
                    </p>
                  )}

                  {/* Full-width Composer */}
                  <form
                    onSubmit={handleSendMessage}
                    className="shrink-0 border-t border-[#E4E8EE] bg-white px-4 py-3 sm:px-8"
                  >
                    <div className="flex w-full items-center gap-2.5">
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
                        className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#DCE3ED] disabled:text-[#7D8896]"
                      >
                        <SendHorizontal className="h-4 w-4 scale-x-[-1]" aria-hidden="true" />
                        <span className="hidden sm:inline">إرسال</span>
                      </button>
                    </div>
                  </form>
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                  <MessageSquare className="h-10 w-10 text-[#9AA8BF]" aria-hidden="true" />
                  <p className="mt-3 text-[16px] font-semibold text-[#0D1117]">
                    اختر محادثة للبدء
                  </p>
                  <p className="mt-1 text-[14px] text-[#687382]">
                    جميع رسائلك محفوظة ومزامنة مباشرة عبر حسابك في Numio.
                  </p>
                </div>
              )}
            </section>

            {/* Column 3: Contextual Chat Details Pane on Wide Screens */}
            {showThreadInfo && activeThread && (
              <aside
                className="hidden h-full min-h-0 flex-col border-r border-[#E4E8EE] bg-white xl:flex"
                aria-label="تفاصيل المحادثة"
              >
                <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#E4E8EE] px-5">
                  <h2 className="text-[14px] font-semibold text-[#0D1117]">تفاصيل المحادثة</h2>
                  <button
                    type="button"
                    onClick={() => setShowThreadInfo(false)}
                    aria-label="إغلاق التفاصيل"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#687382] hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  <div className="flex flex-col items-center text-center">
                    <Avatar
                      src={activeThread.avatar}
                      alt={activeThread.name}
                      initials={activeThread.initials}
                      sizeClass="h-16 w-16"
                    />
                    <h3 className="mt-3 text-[17px] font-semibold text-[#0D1117]">
                      {activeThread.name}
                    </h3>
                    <p
                      className="mt-1 text-[13px] text-[#687382] tabular-nums"
                      dir={activeThread.peerNumioNumber ? 'ltr' : undefined}
                    >
                      {activeThread.peerNumioNumber ?? activeThread.subtitle}
                    </p>

                    {activeThread.peerNumioNumber && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(activeThread.peerNumioNumber!, setCopiedPeerNumber)
                        }
                        className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                      >
                        {copiedPeerNumber ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                            <span>تم نسخ الرقم</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>نسخ الرقم</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="mt-6 divide-y divide-[#EEF1F5] border-t border-[#EEF1F5] text-[13px]">
                    <div className="flex items-center justify-between py-3">
                      <span className="text-[#687382]">عدد الرسائل</span>
                      <span className="font-semibold text-[#0D1117] tabular-nums">
                        {activeThread.messages.length}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <span className="text-[#687382]">الخصوصية</span>
                      <span className="font-medium text-[#0D1117]">محادثة محمية</span>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <span className="text-[#687382]">آخر رسالة</span>
                      <span className="font-medium text-[#0D1117] tabular-nums">
                        {activeThread.messages[activeThread.messages.length - 1]?.time ?? '—'}
                      </span>
                    </div>
                  </div>
                </div>
              </aside>
            )}
          </div>
        )}

        {/* CONTACTS TAB — Full-Screen Grid + Floating + Action Button */}
        {activeTab === 'contacts' && (
          <div className="relative h-full w-full overflow-y-auto px-4 py-6 pb-24 sm:px-6 lg:px-8">
            <div className="w-full space-y-5">
              {/* Top Search & Compact Summary Row */}
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="relative flex-1 md:max-w-[460px]">
                  <Search
                    className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687382]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder="ابحث في جهات إتصالك بالاسم أو الرقم..."
                    aria-label="ابحث في جهات إتصالك"
                    className="h-11 w-full rounded-2xl border border-[#E4E8EE] bg-white pl-4 pr-10 text-[14px] text-[#0D1117] placeholder:text-[#6B7685] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[13px] text-[#687382] tabular-nums">
                  <span>
                    إجمالي الجهات:{' '}
                    <strong className="font-semibold text-[#0D1117]">{contacts.length}</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    مستخدمون مسجلون:{' '}
                    <strong className="font-semibold text-[#1D63ED]">
                      {registeredContactsCount}
                    </strong>
                  </span>
                </div>
              </div>

              {contactsError && (
                <p
                  className="rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2.5 text-[13px] font-medium text-[#C0362C]"
                  role="alert"
                >
                  {contactsError}
                </p>
              )}

              {loadingContacts ? (
                <div className="rounded-[20px] border border-[#E4E8EE] bg-white px-6 py-16 text-center text-[14px] text-[#687382]">
                  جاري تحميل جهات الاتصال...
                </div>
              ) : filteredContacts.length === 0 ? (
                <div className="rounded-[20px] border border-[#E4E8EE] bg-white px-6 py-16 text-center">
                  <Users className="mx-auto h-10 w-10 text-[#9AA8BF]" aria-hidden="true" />
                  <p className="mt-3 text-[16px] font-semibold text-[#0D1117]">
                    {contacts.length === 0 ? 'لا توجد جهات اتصال بعد' : 'لا توجد نتائج مطابقة'}
                  </p>
                  <p className="mx-auto mt-1 max-w-[40ch] text-[14px] text-[#525D6A]">
                    {contacts.length === 0
                      ? 'اضغط زر + العائم لإضافة رقم Numio أو مسح رمز QR الخاص بأصدقائك.'
                      : 'جرّب البحث باسم أو رقم آخر.'}
                  </p>
                  {contacts.length === 0 && (
                    <button
                      type="button"
                      onClick={openAddContactModal}
                      className="mt-5 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>إضافة جهة اتصال</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {filteredContacts.map((contact) => (
                    <div
                      key={contact.id}
                      className="flex flex-col justify-between gap-4 rounded-[20px] border border-[#E4E8EE] bg-white p-5 transition-colors hover:border-[#D0D8E4]"
                    >
                      <div className="flex items-start justify-between gap-3">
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
                            <p
                              className="mt-0.5 text-[13px] text-[#525D6A] tabular-nums"
                              dir="ltr"
                            >
                              {contact.numioNumber}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleDeleteContact(contact.id)}
                          aria-label={`حذف ${contact.nickname}`}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#687382] transition-colors hover:bg-[#FFF5F4] hover:text-[#C0362C]"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[#F1F3F7] pt-3.5">
                        <span className="text-[12px] text-[#687382]">
                          {contact.registered ? 'مستخدم مسجل' : 'غير مسجل بعد'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleMessageContact(contact.id)}
                          disabled={openingChatId === contact.id}
                          className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#EEF4FF] px-3.5 text-[13px] font-medium text-[#1D63ED] transition-colors hover:bg-[#DFEAFE] disabled:opacity-60"
                        >
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>مراسلة</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Floating + Action Button */}
            <button
              type="button"
              onClick={openAddContactModal}
              aria-label="إضافة جهة اتصال"
              className="fixed bottom-20 left-5 z-30 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[#1D63ED] text-white shadow-[0_12px_28px_-6px_rgba(29,99,237,0.5)] transition-transform duration-150 hover:scale-[1.03] hover:bg-[#1652C9] active:scale-95 sm:left-8"
            >
              <Plus className="h-6 w-6" strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* ACCOUNT TAB — Full-Screen 2-Column Smart Profile Layout */}
        {activeTab === 'account' && (
          <div className="h-full w-full overflow-y-auto px-4 py-6 sm:px-6 lg:px-8">
            <div className="grid w-full grid-cols-1 gap-6 lg:grid-cols-[380px_1fr] xl:grid-cols-[420px_1fr]">
              {/* Identity & Security Summary Card */}
              <div className="space-y-4">
                <div className="rounded-[24px] border border-[#E4E8EE] bg-white p-6">
                  <div className="flex items-center gap-3.5">
                    <Avatar
                      initials={user.displayName.slice(0, 1) || 'N'}
                      alt={user.displayName}
                      sizeClass="h-14 w-14"
                    />
                    <div className="min-w-0">
                      <h2 className="truncate text-[18px] font-semibold text-[#0D1117]">
                        {user.displayName}
                      </h2>
                      <p className="text-[13px] text-[#687382]">عضو Numio</p>
                    </div>
                  </div>

                  <div className="mt-5 rounded-2xl border border-[#E4E8EE] bg-[#F5F7FA] p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[12px] text-[#687382]">رقمك الشخصي</p>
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

                    <button
                      type="button"
                      onClick={() => setQrModalOpen(true)}
                      className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EEF4FF] hover:text-[#1D63ED]"
                    >
                      <QrCode className="h-4 w-4" aria-hidden="true" />
                      <span>رمز QR Code</span>
                    </button>
                  </div>

                  <div className="mt-5 divide-y divide-[#EEF1F5] border-t border-[#EEF1F5] text-[13px]">
                    <div className="flex items-center justify-between py-3">
                      <span className="flex items-center gap-2 text-[#687382]">
                        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                        <span>كلمة المرور</span>
                      </span>
                      <span className="font-medium text-[#0D1117]">
                        {user.hasPassword ? 'مفعّلة' : 'غير معيّنة'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-3">
                      <span className="flex items-center gap-2 text-[#687382]">
                        <Mail className="h-4 w-4" aria-hidden="true" />
                        <span>بريد الاسترداد</span>
                      </span>
                      <span className="font-medium text-[#0D1117]" dir="ltr">
                        {user.email ?? 'غير مربوط'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-5 grid grid-cols-2 gap-3 rounded-2xl bg-[#F5F7FA] p-4">
                    <div>
                      <p className="text-[12px] text-[#687382]">الدردشات</p>
                      <p className="mt-0.5 text-[20px] font-bold text-[#0D1117] tabular-nums">
                        {threads.length}
                      </p>
                    </div>
                    <div>
                      <p className="text-[12px] text-[#687382]">جهات الاتصال</p>
                      <p className="mt-0.5 text-[20px] font-bold text-[#0D1117] tabular-nums">
                        {contacts.length}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onLogout}
                    className="mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#F0D4D1] bg-white px-5 text-[14px] font-medium text-[#C0362C] transition-colors hover:bg-[#FFF6F5]"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    <span>تسجيل الخروج</span>
                  </button>
                </div>
              </div>

              {/* Wide Edit Form Panel */}
              <div className="rounded-[24px] border border-[#E4E8EE] bg-white p-6 sm:p-8">
                <div>
                  <h2 className="text-[18px] font-semibold text-[#0D1117]">إعدادات الحساب</h2>
                  <p className="mt-1 text-[14px] text-[#525D6A]">
                    حدّث اسمك الظاهر، أو عيّن كلمة مرور لحسابك، أو اربط بريداً إلكترونياً للاسترداد.
                  </p>
                </div>

                <form onSubmit={handleSaveAccount} className="mt-6 space-y-5" noValidate>
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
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
                        البريد الإلكتروني (اختياري للاسترداد)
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
                  </div>

                  <div className="max-w-md">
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
                      <p className="mt-1.5 text-[12px] text-[#687382]">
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

                  <div className="border-t border-[#EEF1F5] pt-5">
                    <button
                      type="submit"
                      disabled={savingAccount}
                      className="h-11 min-w-[180px] rounded-xl bg-[#1D63ED] px-6 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                    >
                      {savingAccount ? 'جاري الحفظ...' : 'حفظ التغييرات'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Fixed Full-Width Bottom Navigation Bar: الدردشات - جهات إتصالي - حسابي */}
      <nav
        className={`fixed bottom-0 left-0 right-0 z-40 w-full border-t border-[#E4E8EE] bg-white/95 backdrop-blur-md ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
        aria-label="التنقل السفلي"
      >
        <div className="mx-auto grid h-16 w-full max-w-[960px] grid-cols-3 items-center px-3">
          <button
            type="button"
            onClick={() => {
              setActiveTab('chats');
              setMobileThreadOpen(false);
            }}
            aria-current={activeTab === 'chats' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 sm:flex-row sm:gap-2 ${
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
            <span className="whitespace-nowrap text-[11px] font-medium sm:text-[13px]">
              الدردشات
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('contacts')}
            aria-current={activeTab === 'contacts' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 sm:flex-row sm:gap-2 ${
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
            <span className="whitespace-nowrap text-[11px] font-medium sm:text-[13px]">
              جهات إتصالي
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('account')}
            aria-current={activeTab === 'account' ? 'page' : undefined}
            className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-150 sm:flex-row sm:gap-2 ${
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
            <span className="whitespace-nowrap text-[11px] font-medium sm:text-[13px]">
              حسابي
            </span>
          </button>
        </div>
      </nav>

      {/* Add Contact Modal triggered by Floating + Button */}
      {addContactOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-contact-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeAddContactModal();
          }}
        >
          <div className="animate-modal-enter relative w-full max-w-[400px] rounded-[24px] border border-[#E4E8EE] bg-white p-6 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)]">
            <div className="flex items-center justify-between gap-4">
              <h2
                id="add-contact-modal-title"
                className="text-[18px] font-semibold text-[#0D1117]"
              >
                إضافة جهة اتصال
              </h2>
              <button
                type="button"
                onClick={closeAddContactModal}
                aria-label="إغلاق النافذة"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleAddContact} className="mt-5 space-y-4" noValidate>
              <div>
                <label
                  htmlFor="modal-contact-number"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  رقم الهاتف / Numio
                </label>
                <input
                  id="modal-contact-number"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={newContactNumber}
                  onChange={(e) => {
                    setNewContactNumber(
                      toEnglishDigits(e.target.value).replace(/[^\d\s]/g, '').slice(0, 14)
                    );
                    setQrScannedNote(false);
                    setAddContactError('');
                  }}
                  placeholder="01188265411"
                  autoFocus
                  className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[15px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                />
                {qrScannedNote && (
                  <p className="mt-1.5 flex items-center gap-1 text-[12px] font-medium text-[#1D63ED]">
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>تم مسح الرقم بنجاح من رمز QR.</span>
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="modal-contact-name"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  الاسم (اختياري)
                </label>
                <input
                  id="modal-contact-name"
                  type="text"
                  value={newContactName}
                  onChange={(e) => setNewContactName(e.target.value)}
                  placeholder="مثال: خالد"
                  maxLength={50}
                  className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                />
              </div>

              <button
                type="button"
                onClick={() => setQrScannerOpen(true)}
                className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-[#F5F7FA] px-4 text-[14px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EEF4FF] hover:text-[#1D63ED]"
              >
                <ScanLine className="h-4 w-4" aria-hidden="true" />
                <span>مسح QR</span>
              </button>

              {addContactError && (
                <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                  {addContactError}
                </p>
              )}

              <button
                type="submit"
                disabled={addingContact}
                className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{addingContact ? 'جاري الحفظ...' : 'حفظ جهة الاتصال'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* User's Personal QR Code Modal (opened from Account tab) */}
      <QrCodeModal
        isOpen={qrModalOpen}
        numioNumber={user.numioNumber}
        displayName={user.displayName}
        onClose={() => setQrModalOpen(false)}
      />

      {/* Camera / Image QR Scanner Modal (opened from Add Contact modal) */}
      <QrScannerModal
        isOpen={qrScannerOpen}
        onScan={handleQrScanned}
        onClose={() => setQrScannerOpen(false)}
      />
    </div>
  );
}
