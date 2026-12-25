import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  MessageSquare,
  MoreVertical,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { ApiBlockedUser, ApiContact, ApiError } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { formatLastSeen } from '../lib/presence';
import { CallType } from '../lib/useRealtime';
import { VerifiedBadge } from './VerifiedBadge';

type ContactsFilter = 'all' | 'online' | 'registered' | 'blocked';

interface CallPeerTarget {
  peerUserId?: string | null;
  name: string;
  number: string;
  initials: string;
}

interface ContactsViewProps {
  contacts: ApiContact[];
  blockedUsers: ApiBlockedUser[];
  onlineUserIds: Set<string>;
  lastSeenMap?: Record<string, string>;
  typingUserIds?: Set<string>;
  presenceNowMs?: number;
  loadingContacts: boolean;
  loadingBlocks: boolean;
  contactsError: string;
  openingChatId: string | null;
  onOpenAddContact: () => void;
  onMessageContact: (contactId: string) => void;
  onStartCall: (type: CallType, peer: CallPeerTarget) => void;
  onRequestBlock: (target: { numioNumber: string; label: string }) => void;
  onBlockNumber: (numioNumber: string, label?: string) => Promise<void>;
  onUnblockNumber: (numioNumber: string) => Promise<void>;
  onRequestDeleteContact: (contact: ApiContact) => void;
  onNotify: (message: string) => void;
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

function getContactInitials(contact: ApiContact): string {
  if (contact.nickname === contact.numioNumber) return 'N';
  const trimmed = contact.nickname.trim();
  return trimmed.slice(0, 1).toUpperCase() || 'N';
}

function formatNumioNumber(num: string): string {
  const digits = num.replace(/\D/g, '');
  if (digits.length !== 11) return num;
  return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
}

function formatShortArabicDate(iso: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString('ar-EG', {
      day: 'numeric',
      month: 'short',
    });
  } catch {
    return null;
  }
}

export function ContactsView({
  contacts,
  blockedUsers,
  onlineUserIds,
  lastSeenMap,
  typingUserIds,
  presenceNowMs,
  loadingContacts,
  loadingBlocks,
  contactsError,
  openingChatId,
  onOpenAddContact,
  onMessageContact,
  onStartCall,
  onRequestBlock,
  onBlockNumber,
  onUnblockNumber,
  onRequestDeleteContact,
  onNotify,
}: ContactsViewProps) {
  const [filter, setFilter] = useState<ContactsFilter>('all');
  const [search, setSearch] = useState('');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Manual block form inside Blocked list
  const [blockFormOpen, setBlockFormOpen] = useState(false);
  const [blockNumberInput, setBlockNumberInput] = useState('');
  const [blockError, setBlockError] = useState('');
  const [blockingManual, setBlockingManual] = useState(false);
  const [unblockingNum, setUnblockingNum] = useState<string | null>(null);

  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  const blockedNumbersSet = useMemo(
    () => new Set(blockedUsers.map((b) => b.numioNumber)),
    [blockedUsers]
  );

  const contactByNumber = useMemo(() => {
    const map = new Map<string, ApiContact>();
    for (const c of contacts) map.set(c.numioNumber, c);
    return map;
  }, [contacts]);

  // Active (non-blocked) contacts sorted smartly: online → registered → alphabetical
  const activeContacts = useMemo(() => {
    return contacts
      .filter((c) => !blockedNumbersSet.has(c.numioNumber))
      .sort((a, b) => {
        const aOnline = Boolean(a.peerUserId && onlineUserIds.has(a.peerUserId));
        const bOnline = Boolean(b.peerUserId && onlineUserIds.has(b.peerUserId));
        if (aOnline !== bOnline) return aOnline ? -1 : 1;
        if (a.registered !== b.registered) return a.registered ? -1 : 1;
        return a.nickname.localeCompare(b.nickname, 'ar');
      });
  }, [contacts, blockedNumbersSet, onlineUserIds]);

  const onlineContacts = useMemo(
    () =>
      activeContacts.filter((c) =>
        Boolean(c.peerUserId && onlineUserIds.has(c.peerUserId))
      ),
    [activeContacts, onlineUserIds]
  );

  const registeredContactsCount = useMemo(
    () => activeContacts.filter((c) => c.registered).length,
    [activeContacts]
  );

  const normalizedQuery = useMemo(() => search.trim().toLowerCase(), [search]);
  const digitQuery = useMemo(
    () => toEnglishDigits(search).replace(/\D/g, ''),
    [search]
  );

  const matchesContact = (c: ApiContact): boolean => {
    if (!normalizedQuery) return true;
    if (c.nickname.toLowerCase().includes(normalizedQuery)) return true;
    if (digitQuery && c.numioNumber.includes(digitQuery)) return true;
    return c.numioNumber.includes(normalizedQuery);
  };

  const visibleContacts = useMemo(() => {
    let base = activeContacts;
    if (filter === 'online') base = onlineContacts;
    else if (filter === 'registered') base = activeContacts.filter((c) => c.registered);
    return base.filter(matchesContact);
  }, [activeContacts, onlineContacts, filter, normalizedQuery, digitQuery]);

  const visibleBlocked = useMemo(() => {
    if (!normalizedQuery) return blockedUsers;
    return blockedUsers.filter((b) => {
      const savedName = contactByNumber.get(b.numioNumber)?.nickname ?? '';
      if (b.label.toLowerCase().includes(normalizedQuery)) return true;
      if (savedName.toLowerCase().includes(normalizedQuery)) return true;
      if (digitQuery && b.numioNumber.includes(digitQuery)) return true;
      return b.numioNumber.includes(normalizedQuery);
    });
  }, [blockedUsers, contactByNumber, normalizedQuery, digitQuery]);

  // Group contacts by presence/registration when viewing "All" without search
  const contactGroups = useMemo(() => {
    if (filter !== 'all' || normalizedQuery) {
      return [{ id: 'flat', title: null as string | null, items: visibleContacts }];
    }
    const online: ApiContact[] = [];
    const registered: ApiContact[] = [];
    const unregistered: ApiContact[] = [];
    for (const c of visibleContacts) {
      const isOnline = Boolean(c.peerUserId && onlineUserIds.has(c.peerUserId));
      if (isOnline) online.push(c);
      else if (c.registered) registered.push(c);
      else unregistered.push(c);
    }
    const groups: Array<{ id: string; title: string | null; items: ApiContact[] }> = [];
    if (online.length > 0) {
      groups.push({ id: 'online', title: 'متصلون الآن', items: online });
    }
    if (registered.length > 0) {
      groups.push({ id: 'registered', title: 'جهات مسجلة', items: registered });
    }
    if (unregistered.length > 0) {
      groups.push({
        id: 'unregistered',
        title: 'أرقام غير مسجلة بعد',
        items: unregistered,
      });
    }
    if (groups.length === 1) {
      return [{ ...groups[0], title: null }];
    }
    return groups;
  }, [filter, normalizedQuery, visibleContacts, onlineUserIds]);

  const handleCopyNumber = async (numioNumber: string, id: string) => {
    try {
      await navigator.clipboard.writeText(numioNumber);
      setCopiedId(id);
      onNotify('تم نسخ الرقم');
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1500);
    } catch {
      onNotify('تعذر نسخ الرقم');
    }
  };

  const handleManualBlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockingManual) return;
    const clean = toEnglishDigits(blockNumberInput).replace(/\D/g, '');
    if (!/^\d{11}$/.test(clean)) {
      setBlockError('أدخل رقم Numio صحيحاً مكوناً من 11 رقماً.');
      return;
    }
    setBlockError('');
    setBlockingManual(true);
    try {
      const matched = contactByNumber.get(clean);
      await onBlockNumber(clean, matched?.nickname);
      setBlockNumberInput('');
      setBlockFormOpen(false);
      onNotify('تم حظر الرقم بنجاح');
    } catch (err) {
      setBlockError(err instanceof ApiError ? err.message : 'تعذر حظر الرقم.');
    } finally {
      setBlockingManual(false);
    }
  };

  const handleUnblock = async (numioNumber: string) => {
    setUnblockingNum(numioNumber);
    setBlockError('');
    try {
      await onUnblockNumber(numioNumber);
      onNotify('تم إلغاء الحظر');
    } catch (err) {
      setBlockError(err instanceof ApiError ? err.message : 'تعذر إلغاء الحظر.');
    } finally {
      setUnblockingNum(null);
    }
  };

  const tabs: Array<{
    id: ContactsFilter;
    label: string;
    count: number;
    danger?: boolean;
  }> = [
    { id: 'all', label: 'الكل', count: activeContacts.length },
    { id: 'online', label: 'متصل الآن', count: onlineContacts.length },
    { id: 'registered', label: 'مسجلون', count: registeredContactsCount },
    {
      id: 'blocked',
      label: 'المحظورون',
      count: blockedUsers.length,
      danger: true,
    },
  ];

  const renderContactRow = (contact: ApiContact) => {
    const isOnline = Boolean(
      contact.peerUserId && onlineUserIds.has(contact.peerUserId)
    );
    const isTyping = Boolean(
      contact.peerUserId && typingUserIds?.has(contact.peerUserId)
    );
    const lastSeenText =
      !isOnline && contact.peerUserId
        ? formatLastSeen(lastSeenMap?.[contact.peerUserId], presenceNowMs)
        : null;
    const initials = getContactInitials(contact);
    const isNumberAsName = contact.nickname === contact.numioNumber;
    const isMenuOpen = openMenuId === contact.id;
    const isCopied = copiedId === contact.id;

    return (
      <div
        key={contact.id}
        className="group relative flex items-center justify-between gap-2.5 border-b border-[#EEF1F5] py-3 transition-colors hover:bg-[#F8FAFC] sm:px-2"
      >
        {/* Identity */}
        <button
          type="button"
          onClick={() => onMessageContact(contact.id)}
          disabled={openingChatId === contact.id}
          className="flex min-w-0 flex-1 items-center gap-3 text-right focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D63ED]/30 rounded-lg disabled:opacity-60"
        >
          <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full">
            <span
              className={`inline-flex h-11 w-11 items-center justify-center rounded-full text-[15px] font-semibold ${getAvatarTone(
                contact.numioNumber
              )}`}
            >
              {initials}
            </span>
            {isOnline && (
              <span
                className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-[#10B981]"
                aria-label="متصل الآن"
              />
            )}
          </span>

          <div className="min-w-0 flex-1">
            <p
              className={`flex min-w-0 items-center gap-1 text-[14px] font-semibold text-[#080B12] ${
                isNumberAsName ? 'font-id tracking-[0.03em]' : ''
              }`}
              dir={isNumberAsName ? 'ltr' : undefined}
            >
              <span className="truncate">
                {isNumberAsName
                  ? formatNumioNumber(contact.numioNumber)
                  : contact.nickname}
              </span>
              {contact.isVerified && <VerifiedBadge size="xs" />}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0 text-[12px] text-[#64748B]">
              {contact.isNamedAccount ? (
                <>
                  <span className="rounded bg-[#F5F3FF] px-1.5 py-0.5 text-[10.5px] font-medium text-[#6D28D9]">
                    حساب بالاسم
                  </span>
                  {(isTyping || isOnline || lastSeenText) && <span aria-hidden="true">·</span>}
                </>
              ) : (
                !isNumberAsName &&
                !isTyping &&
                !lastSeenText && (
                  <>
                    <span className="font-id" dir="ltr">
                      {formatNumioNumber(contact.numioNumber)}
                    </span>
                    <span aria-hidden="true">·</span>
                  </>
                )
              )}
              <span
                className={
                  isTyping
                    ? 'font-medium text-[#1D63ED]'
                    : isOnline
                      ? 'font-medium text-[#059669]'
                      : lastSeenText
                        ? 'text-[#64748B] tabular-nums'
                        : contact.registered
                          ? 'text-[#525D6A]'
                          : 'text-[#94A3B8]'
                }
              >
                {isTyping
                  ? 'يكتب الآن...'
                  : isOnline
                    ? 'متصل الآن'
                    : lastSeenText
                      ? lastSeenText
                      : contact.registered
                        ? 'مسجل'
                        : 'غير مسجل'}
              </span>
            </div>
          </div>
        </button>

        {/* Quick Actions */}
        <div className="flex shrink-0 items-center gap-1">
          {contact.registered && (
            <>
              <button
                type="button"
                onClick={() =>
                  onStartCall('audio', {
                    peerUserId: contact.peerUserId,
                    name: contact.nickname,
                    number: contact.numioNumber,
                    initials,
                  })
                }
                aria-label={`اتصال صوتي مع ${contact.nickname}`}
                title="مكالمة صوتية"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#1D63ED] transition-colors hover:bg-[#EFF4FF] active:bg-[#DCE9FF] sm:h-9 sm:w-9"
              >
                <Phone className="h-[17px] w-[17px]" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  onStartCall('video', {
                    peerUserId: contact.peerUserId,
                    name: contact.nickname,
                    number: contact.numioNumber,
                    initials,
                  })
                }
                aria-label={`مكالمة فيديو مع ${contact.nickname}`}
                title="مكالمة فيديو"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#1D63ED] transition-colors hover:bg-[#EFF4FF] active:bg-[#DCE9FF] sm:h-9 sm:w-9"
              >
                <Video className="h-[18px] w-[18px]" aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => onMessageContact(contact.id)}
            disabled={openingChatId === contact.id}
            aria-label={`مراسلة ${contact.nickname}`}
            title="مراسلة"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#475569] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50 sm:h-9 sm:w-auto sm:gap-1.5 sm:px-2.5 sm:text-[12px] sm:font-medium"
          >
            <MessageSquare className="h-[17px] w-[17px]" aria-hidden="true" />
            <span className="hidden whitespace-nowrap sm:inline">مراسلة</span>
          </button>

          {/* Compact Overflow Menu */}
          <div className="relative" ref={isMenuOpen ? menuContainerRef : undefined}>
            <button
              type="button"
              onClick={() => setOpenMenuId((curr) => (curr === contact.id ? null : contact.id))}
              aria-label={`خيارات ${contact.nickname}`}
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              className="inline-flex h-10 w-9 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] sm:h-9 sm:w-8"
            >
              <MoreVertical className="h-[17px] w-[17px]" aria-hidden="true" />
            </button>

            {isMenuOpen && (
              <div
                role="menu"
                className="animate-modal-enter absolute left-0 top-full z-30 mt-1 w-44 overflow-hidden rounded-xl border border-[#E5E9F0] bg-white py-1 shadow-[0_14px_32px_-12px_rgba(13,17,23,0.2)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    void handleCopyNumber(
                      contact.isNamedAccount ? contact.nickname : contact.numioNumber,
                      contact.id
                    );
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-right text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC]"
                >
                  {isCopied ? (
                    <Check className="h-4 w-4 text-[#059669]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4 text-[#64748B]" aria-hidden="true" />
                  )}
                  <span>
                    {isCopied ? 'تم النسخ' : contact.isNamedAccount ? 'نسخ الاسم' : 'نسخ الرقم'}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    onRequestBlock({
                      numioNumber: contact.numioNumber,
                      label: contact.nickname,
                    });
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-right text-[12.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
                >
                  <Ban className="h-4 w-4" aria-hidden="true" />
                  <span>حظر جهة الاتصال</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    onRequestDeleteContact(contact);
                  }}
                  className="flex w-full items-center gap-2.5 border-t border-[#F1F5F9] px-3 py-2.5 text-right text-[12.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>حذف جهة الاتصال</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-white">
      {/* Fixed Editorial Toolbar: Search + Underline Filter Tabs */}
      <div className="z-20 shrink-0 border-b border-[#DCE0E7] bg-white">
        <div className="mx-auto w-full max-w-[1040px] px-4 pt-3 sm:px-6 lg:px-8">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                filter === 'blocked'
                  ? 'ابحث في المحظورين...'
                  : 'ابحث بالاسم أو رقم Numio...'
              }
              aria-label="ابحث في جهات إتصالك"
              className="h-10 w-full rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] pl-9 pr-10 text-[13.5px] text-[#080B12] placeholder:text-[#7A8699] transition-colors focus:border-[#080B12] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="مسح البحث"
                className="absolute left-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[#64748B] hover:bg-[#E2E6EC] hover:text-[#080B12]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Crisp Underline Filter Bar */}
          <div
            className="mt-2 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="tablist"
            aria-label="تصفية جهات الاتصال"
          >
            {tabs.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setFilter(tab.id);
                    setOpenMenuId(null);
                  }}
                  className={`relative -mb-px inline-flex min-h-[40px] flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-[12.5px] transition-colors duration-150 ${
                    active
                      ? tab.danger
                        ? 'border-[#DC2626] font-semibold text-[#DC2626]'
                        : 'border-[#1D63ED] font-semibold text-[#080B12]'
                      : tab.danger && tab.count > 0
                        ? 'border-transparent font-medium text-[#B91C1C]/80 hover:text-[#DC2626]'
                        : 'border-transparent font-medium text-[#64748B] hover:text-[#080B12]'
                  }`}
                >
                  {tab.danger && (
                    <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{tab.label}</span>
                  <span
                    className={`font-id text-[11px] ${
                      active
                        ? tab.danger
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

      {/* Dedicated Scrollable Directory Pane */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-24 [-webkit-overflow-scrolling:touch]">
      {contactsError && filter !== 'blocked' && (
        <div
          className="border-b border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2.5 text-[12.5px] font-medium text-[#DC2626]"
          role="alert"
        >
          <div className="mx-auto max-w-[1040px] sm:px-2 lg:px-4">{contactsError}</div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="mx-auto w-full max-w-[1040px] px-4 py-4 sm:px-6 lg:px-8">
        {filter === 'blocked' ? (
          /* SEPARATE BLOCKED CONTACTS LIST */
          <section aria-labelledby="blocked-contacts-heading">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF1F5] pb-4">
              <div>
                <h2
                  id="blocked-contacts-heading"
                  className="text-[16px] font-semibold text-[#0D1117]"
                >
                  جهات الاتصال المحظورة
                </h2>
                <p className="mt-0.5 text-[12.5px] text-[#64748B]">
                  لن يتمكن الأشخاص في هذه القائمة من مراسلتك أو الاتصال بك حتى تلغي حظرهم.
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setBlockFormOpen((prev) => !prev);
                  setBlockError('');
                }}
                className="inline-flex h-9.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#F3D3CF] bg-white px-3.5 text-[12.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
              >
                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{blockFormOpen ? 'إغلاق' : 'حظر رقم'}</span>
              </button>
            </div>

            {blockFormOpen && (
              <form
                onSubmit={handleManualBlockSubmit}
                className="mt-3 flex flex-col gap-2.5 rounded-xl bg-[#FAFBFD] p-3.5 ring-1 ring-[#E5E9F0] sm:flex-row sm:items-center"
                noValidate
              >
                <input
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  value={blockNumberInput}
                  onChange={(e) => {
                    setBlockNumberInput(
                      toEnglishDigits(e.target.value)
                        .replace(/[^\d\s]/g, '')
                        .slice(0, 14)
                    );
                    setBlockError('');
                  }}
                  placeholder="01188265411"
                  aria-label="رقم Numio المراد حظره"
                  className="h-10 flex-1 rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[13.5px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums focus:border-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20"
                />
                <button
                  type="submit"
                  disabled={blockingManual}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#DC2626] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
                >
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{blockingManual ? 'جاري الحظر...' : 'تأكيد الحظر'}</span>
                </button>
              </form>
            )}

            {blockError && (
              <p className="mt-3 text-[12.5px] font-medium text-[#DC2626]" role="alert">
                {blockError}
              </p>
            )}

            {loadingBlocks ? (
              <div className="py-16 text-center text-[13px] text-[#64748B]">
                جاري تحميل قائمة المحظورين...
              </div>
            ) : visibleBlocked.length === 0 ? (
              <div className="px-4 py-16 text-center">
                <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F3F5F8] text-[#64748B]">
                  <ShieldCheck className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-3 text-[15px] font-semibold text-[#0D1117]">
                  {blockedUsers.length === 0
                    ? 'قائمة المحظورين فارغة'
                    : 'لا توجد نتائج مطابقة'}
                </p>
                <p className="mx-auto mt-1 max-w-[38ch] text-[13px] text-[#64748B]">
                  {blockedUsers.length === 0
                    ? 'عند حظر أي رقم أو جهة اتصال ستظهر هنا مع إمكانية فك الحظر في أي وقت.'
                    : 'جرّب البحث باسم أو رقم آخر.'}
                </p>
              </div>
            ) : (
              <div className="mt-1 grid grid-cols-1 lg:grid-cols-2 lg:gap-x-8">
                {visibleBlocked.map((item) => {
                  const savedContact = contactByNumber.get(item.numioNumber);
                  const displayName = savedContact?.nickname || item.label;
                  const showSubtitleNumber = displayName !== item.numioNumber;
                  const dateText = formatShortArabicDate(item.createdAt);

                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 border-b border-[#EEF1F5] py-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#FFF1F2] text-[#DC2626]">
                          <Ban className="h-[18px] w-[18px]" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p
                            className={`truncate text-[14px] font-semibold text-[#0D1117] ${
                              !showSubtitleNumber ? 'tabular-nums' : ''
                            }`}
                            dir={!showSubtitleNumber ? 'ltr' : undefined}
                          >
                            {showSubtitleNumber
                              ? displayName
                              : formatNumioNumber(item.numioNumber)}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-[#64748B]">
                            {showSubtitleNumber && (
                              <span className="tabular-nums" dir="ltr">
                                {formatNumioNumber(item.numioNumber)}
                              </span>
                            )}
                            {showSubtitleNumber && dateText && (
                              <span aria-hidden="true">·</span>
                            )}
                            {dateText && <span>محظور منذ {dateText}</span>}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleUnblock(item.numioNumber)}
                        disabled={unblockingNum === item.numioNumber}
                        className="inline-flex h-9.5 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-60"
                      >
                        {unblockingNum === item.numioNumber
                          ? 'جاري...'
                          : 'إلغاء الحظر'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          /* ACTIVE CONTACTS LIST */
          <>
            {/* Quick-Reach Online Strip */}
            {filter === 'all' && !normalizedQuery && onlineContacts.length > 0 && (
              <section className="mb-5 border-b border-[#EEF1F5] pb-4" aria-label="متصلون الآن">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <h2 className="text-[12.5px] font-semibold text-[#525D6A]">
                    وصول سريع <span aria-hidden="true">·</span>{' '}
                    <span className="text-[#059669] tabular-nums">
                      {onlineContacts.length} متصل
                    </span>
                  </h2>
                </div>
                <div className="flex items-start gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {onlineContacts.slice(0, 12).map((contact) => {
                    const initials = getContactInitials(contact);
                    const firstName =
                      contact.nickname === contact.numioNumber
                        ? contact.numioNumber.slice(-4)
                        : contact.nickname.split(/\s+/)[0] || contact.nickname;
                    return (
                      <button
                        key={contact.id}
                        type="button"
                        onClick={() => onMessageContact(contact.id)}
                        disabled={openingChatId === contact.id}
                        className="group flex w-16 shrink-0 flex-col items-center gap-1.5 rounded-xl py-1 transition-colors hover:bg-[#F8FAFC] disabled:opacity-60"
                      >
                        <span className="relative inline-flex h-12 w-12 items-center justify-center rounded-full ring-2 ring-[#10B981]/25 transition-transform duration-150 group-hover:scale-[1.04]">
                          <span
                            className={`inline-flex h-12 w-12 items-center justify-center rounded-full text-[16px] font-semibold ${getAvatarTone(
                              contact.numioNumber
                            )}`}
                          >
                            {initials}
                          </span>
                          <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-[#10B981]" />
                        </span>
                        <span className="w-full truncate text-center text-[11.5px] font-medium text-[#0D1117]">
                          {firstName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {loadingContacts ? (
              <div className="py-16 text-center text-[13px] text-[#64748B]">
                جاري تحميل جهات الاتصال...
              </div>
            ) : visibleContacts.length === 0 ? (
              <div className="px-4 py-16 text-center">
                <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F3F5F8] text-[#64748B]">
                  <Users className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-3 text-[15px] font-semibold text-[#0D1117]">
                  {contacts.length === 0
                    ? 'لا توجد جهات اتصال بعد'
                    : filter === 'online' && !normalizedQuery
                      ? 'لا توجد جهات متصلة حالياً'
                      : 'لا توجد نتائج مطابقة'}
                </p>
                <p className="mx-auto mt-1 max-w-[38ch] text-[13px] text-[#64748B]">
                  {contacts.length === 0
                    ? 'اضغط زر + بالأسفل لإدخال رقم Numio أو مسح رمز QR للتواصل السريع والمكالمات.'
                    : filter === 'online' && !normalizedQuery
                      ? 'ستظهر هنا الجهات المتصلة فور دخولها إلى Numio.'
                      : 'جرّب البحث باسم أو رقم آخر.'}
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                {contactGroups.map((group) => (
                  <section key={group.id}>
                    {group.title && (
                      <div className="mb-1 flex items-center justify-between border-b border-[#E5E9F0] pb-2">
                        <h2 className="text-[12.5px] font-semibold text-[#525D6A]">
                          {group.title}
                        </h2>
                        <span className="text-[12px] text-[#94A3B8] tabular-nums">
                          {group.items.length}
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 lg:grid-cols-2 lg:gap-x-8">
                      {group.items.map(renderContactRow)}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      </div>

      {/* Floating Add Button (Dialpad Launcher) */}
      {filter !== 'blocked' && (
        <button
          type="button"
          onClick={onOpenAddContact}
          aria-label="إضافة جهة اتصال"
          title="لوحة الأرقام وإضافة جهة اتصال"
          className="absolute bottom-4 left-4 z-30 inline-flex h-14 w-14 items-center justify-center rounded-xl bg-[#080B12] text-white shadow-[0_14px_30px_-8px_rgba(8,11,18,0.48)] transition-all duration-150 hover:scale-[1.04] hover:bg-[#1D63ED] active:scale-95 sm:bottom-6 sm:left-8"
        >
          <Plus className="h-6 w-6" strokeWidth={2.25} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
