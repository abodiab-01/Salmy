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
import { Language, useLanguage } from '../lib/i18n';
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

function formatShortDate(iso: string, lang: Language): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString(lang === 'en' ? 'en-US' : 'ar-EG', {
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
  const { lang, locale, tx } = useLanguage();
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
        return a.nickname.localeCompare(b.nickname, locale);
      });
  }, [contacts, blockedNumbersSet, onlineUserIds, locale]);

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
      groups.push({ id: 'online', title: tx('متصلون الآن', 'Online now'), items: online });
    }
    if (registered.length > 0) {
      groups.push({ id: 'registered', title: tx('جهات مسجلة', 'Registered contacts'), items: registered });
    }
    if (unregistered.length > 0) {
      groups.push({
        id: 'unregistered',
        title: tx('أرقام غير مسجلة بعد', 'Not registered yet'),
        items: unregistered,
      });
    }
    if (groups.length === 1) {
      return [{ ...groups[0], title: null }];
    }
    return groups;
  }, [filter, normalizedQuery, visibleContacts, onlineUserIds, lang]);

  const handleCopyNumber = async (numioNumber: string, id: string) => {
    try {
      await navigator.clipboard.writeText(numioNumber);
      setCopiedId(id);
      onNotify(tx('تم نسخ الرقم', 'Copied'));
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1500);
    } catch {
      onNotify(tx('تعذر نسخ الرقم', 'Could not copy'));
    }
  };

  const handleManualBlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (blockingManual) return;
    const clean = toEnglishDigits(blockNumberInput).replace(/\D/g, '');
    if (!/^\d{1,20}$/.test(clean)) {
      setBlockError(tx('أدخل رقم Salmy صحيحاً (أرقام 0-9).', 'Enter a valid Salmy number (digits 0-9).'));
      return;
    }
    setBlockError('');
    setBlockingManual(true);
    try {
      const matched = contactByNumber.get(clean);
      await onBlockNumber(clean, matched?.nickname);
      setBlockNumberInput('');
      setBlockFormOpen(false);
      onNotify(tx('تم حظر الرقم بنجاح', 'Number blocked'));
    } catch (err) {
      setBlockError(err instanceof ApiError ? err.message : tx('تعذر حظر الرقم.', 'Could not block number.'));
    } finally {
      setBlockingManual(false);
    }
  };

  const handleUnblock = async (numioNumber: string) => {
    setUnblockingNum(numioNumber);
    setBlockError('');
    try {
      await onUnblockNumber(numioNumber);
      onNotify(tx('تم إلغاء الحظر', 'Unblocked'));
    } catch (err) {
      setBlockError(err instanceof ApiError ? err.message : tx('تعذر إلغاء الحظر.', 'Could not unblock.'));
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
    { id: 'all', label: tx('الكل', 'All'), count: activeContacts.length },
    { id: 'online', label: tx('متصل الآن', 'Online'), count: onlineContacts.length },
    { id: 'registered', label: tx('مسجلون', 'Registered'), count: registeredContactsCount },
    {
      id: 'blocked',
      label: tx('المحظورون', 'Blocked'),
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
        ? formatLastSeen(lastSeenMap?.[contact.peerUserId], presenceNowMs, lang)
        : null;
    const initials = getContactInitials(contact);
    const isNumberAsName = contact.nickname === contact.numioNumber;
    const isMenuOpen = openMenuId === contact.id;
    const isCopied = copiedId === contact.id;

    return (
      <div
        key={contact.id}
        className="group relative flex items-center justify-between gap-2 border-b border-[#EEF1F5] py-2 transition-colors hover:bg-[#F8FAFC] sm:px-2"
      >
        {/* Identity */}
        <button
          type="button"
          onClick={() => onMessageContact(contact.id)}
          disabled={openingChatId === contact.id}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-start focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D63ED]/30 rounded-lg disabled:opacity-60"
        >
          <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
            <span
              className={`inline-flex h-9 w-9 items-center justify-center rounded-full text-[13px] font-semibold ${getAvatarTone(
                contact.numioNumber
              )}`}
            >
              {initials}
            </span>
            {isOnline && (
              <span
                className="absolute bottom-0 end-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#10B981]"
                aria-label={tx('متصل الآن', 'Online')}
              />
            )}
          </span>

          <div className="min-w-0 flex-1">
            <p
              className={`flex min-w-0 items-center gap-1 text-[13px] font-semibold text-[#080B12] ${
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
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0 text-[11.5px] text-[#64748B]">
              {contact.isNamedAccount ? (
                <>
                  <span className="rounded bg-[#F5F3FF] px-1 py-px text-[10px] font-medium text-[#6D28D9]">
                    {tx('حساب بالاسم', 'Named account')}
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
                  ? tx('يكتب الآن...', 'Typing...')
                  : isOnline
                    ? tx('متصل الآن', 'Online')
                    : lastSeenText
                      ? lastSeenText
                      : contact.registered
                        ? tx('مسجل', 'Registered')
                        : tx('غير مسجل', 'Not registered')}
              </span>
            </div>
          </div>
        </button>

        {/* Quick Actions */}
        <div className="flex shrink-0 items-center gap-0.5">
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
                aria-label={tx(`اتصال صوتي مع ${contact.nickname}`, `Voice call ${contact.nickname}`)}
                title={tx('مكالمة صوتية', 'Voice call')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#1D63ED] transition-colors hover:bg-[#EFF4FF] active:bg-[#DCE9FF]"
              >
                <Phone className="h-4 w-4" aria-hidden="true" />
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
                aria-label={tx(`مكالمة فيديو مع ${contact.nickname}`, `Video call ${contact.nickname}`)}
                title={tx('مكالمة فيديو', 'Video call')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#1D63ED] transition-colors hover:bg-[#EFF4FF] active:bg-[#DCE9FF]"
              >
                <Video className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => onMessageContact(contact.id)}
            disabled={openingChatId === contact.id}
            aria-label={tx(`مراسلة ${contact.nickname}`, `Message ${contact.nickname}`)}
            title={tx('مراسلة', 'Message')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#475569] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-50 sm:w-auto sm:gap-1 sm:px-2 sm:text-[11.5px] sm:font-medium"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span className="hidden whitespace-nowrap sm:inline">{tx('مراسلة', 'Message')}</span>
          </button>

          {/* Compact Overflow Menu */}
          <div className="relative" ref={isMenuOpen ? menuContainerRef : undefined}>
            <button
              type="button"
              onClick={() => setOpenMenuId((curr) => (curr === contact.id ? null : contact.id))}
              aria-label={tx(`خيارات ${contact.nickname}`, `Options for ${contact.nickname}`)}
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              className="inline-flex h-8 w-7 items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117]"
            >
              <MoreVertical className="h-4 w-4" aria-hidden="true" />
            </button>

            {isMenuOpen && (
              <div
                role="menu"
                className="animate-modal-enter absolute end-0 top-full z-30 mt-1 w-44 overflow-hidden rounded-xl border border-[#E5E9F0] bg-white py-1 shadow-[0_14px_32px_-12px_rgba(13,17,23,0.2)]"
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
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-start text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC]"
                >
                  {isCopied ? (
                    <Check className="h-4 w-4 text-[#059669]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4 text-[#64748B]" aria-hidden="true" />
                  )}
                  <span>
                    {isCopied
                      ? tx('تم النسخ', 'Copied')
                      : contact.isNamedAccount
                        ? tx('نسخ الاسم', 'Copy name')
                        : tx('نسخ الرقم', 'Copy number')}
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
                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-start text-[12.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
                >
                  <Ban className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('حظر جهة الاتصال', 'Block contact')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpenMenuId(null);
                    onRequestDeleteContact(contact);
                  }}
                  className="flex w-full items-center gap-2.5 border-t border-[#F1F5F9] px-3 py-2.5 text-start text-[12.5px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('حذف جهة الاتصال', 'Delete contact')}</span>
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
      {/* Fixed Compact Toolbar: Search + Underline Filter Tabs */}
      <div className="z-20 shrink-0 border-b border-[#DCE0E7] bg-white">
        <div className="mx-auto w-full max-w-[1040px] px-3 pt-2.5 sm:px-5 lg:px-6">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                filter === 'blocked'
                  ? tx('ابحث في المحظورين...', 'Search blocked...')
                  : tx('ابحث بالاسم أو رقم Salmy...', 'Search by name or Salmy number...')
              }
              aria-label={tx('ابحث في جهات إتصالك', 'Search your contacts')}
              className="h-9 w-full rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] pe-8 ps-8 text-[12.5px] text-[#080B12] placeholder:text-[#7A8699] transition-colors focus:border-[#080B12] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label={tx('مسح البحث', 'Clear search')}
                className="absolute end-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[#64748B] hover:bg-[#E2E6EC] hover:text-[#080B12]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Crisp Underline Filter Bar */}
          <div
            className="mt-1 flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="tablist"
            aria-label={tx('تصفية جهات الاتصال', 'Filter contacts')}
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
                  className={`relative -mb-px inline-flex min-h-[36px] flex-1 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap border-b-2 px-2 text-[12px] transition-colors duration-150 ${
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
                    <Ban className="h-3 w-3 shrink-0" aria-hidden="true" />
                  )}
                  <span>{tab.label}</span>
                  <span
                    className={`font-id text-[10px] ${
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
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain pb-20 [-webkit-overflow-scrolling:touch]">
      {contactsError && filter !== 'blocked' && (
        <div
          className="border-b border-[#F3D3CF] bg-[#FFF6F5] px-3 py-2 text-[12px] font-medium text-[#DC2626]"
          role="alert"
        >
          <div className="mx-auto max-w-[1040px] sm:px-2 lg:px-4">{contactsError}</div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="mx-auto w-full max-w-[1040px] px-3 py-3 sm:px-5 lg:px-6">
        {filter === 'blocked' ? (
          /* SEPARATE BLOCKED CONTACTS LIST */
          <section aria-labelledby="blocked-contacts-heading">
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#EEF1F5] pb-3">
              <div>
                <h2
                  id="blocked-contacts-heading"
                  className="text-[14px] font-semibold text-[#0D1117]"
                >
                  {tx('جهات الاتصال المحظورة', 'Blocked contacts')}
                </h2>
                <p className="mt-0.5 text-[11.5px] text-[#64748B]">
                  {tx(
                    'لن يتمكن الأشخاص في هذه القائمة من مراسلتك أو الاتصال بك حتى تلغي حظرهم.',
                    'People on this list cannot message or call you until you unblock them.'
                  )}
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setBlockFormOpen((prev) => !prev);
                  setBlockError('');
                }}
                className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#F3D3CF] bg-white px-2.5 text-[12px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF5F4]"
              >
                <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{blockFormOpen ? tx('إغلاق', 'Close') : tx('حظر رقم', 'Block number')}</span>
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
                        .slice(0, 24)
                    );
                    setBlockError('');
                  }}
                  placeholder="01188265411"
                  aria-label={tx('رقم Salmy المراد حظره', 'Salmy number to block')}
                  className="h-10 flex-1 rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[13.5px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums focus:border-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20"
                />
                <button
                  type="submit"
                  disabled={blockingManual}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#DC2626] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
                >
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{blockingManual ? tx('جاري الحظر...', 'Blocking...') : tx('تأكيد الحظر', 'Confirm block')}</span>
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
                {tx('جاري تحميل قائمة المحظورين...', 'Loading blocked list...')}
              </div>
            ) : visibleBlocked.length === 0 ? (
              <div className="px-4 py-16 text-center">
                <span className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F3F5F8] text-[#64748B]">
                  <ShieldCheck className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-3 text-[15px] font-semibold text-[#0D1117]">
                  {blockedUsers.length === 0
                    ? tx('قائمة المحظورين فارغة', 'No blocked contacts')
                    : tx('لا توجد نتائج مطابقة', 'No matching results')}
                </p>
                <p className="mx-auto mt-1 max-w-[38ch] text-[13px] text-[#64748B]">
                  {blockedUsers.length === 0
                    ? tx(
                        'عند حظر أي رقم أو جهة اتصال ستظهر هنا مع إمكانية فك الحظر في أي وقت.',
                        'Any blocked number or contact will appear here so you can unblock it anytime.'
                      )
                    : tx('جرّب البحث باسم أو رقم آخر.', 'Try searching for another name or number.')}
                </p>
              </div>
            ) : (
              <div className="mt-1 grid grid-cols-1 lg:grid-cols-2 lg:gap-x-8">
                {visibleBlocked.map((item) => {
                  const savedContact = contactByNumber.get(item.numioNumber);
                  const displayName = savedContact?.nickname || item.label;
                  const showSubtitleNumber = displayName !== item.numioNumber;
                  const dateText = formatShortDate(item.createdAt, lang);

                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2.5 border-b border-[#EEF1F5] py-2"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FFF1F2] text-[#DC2626]">
                          <Ban className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <p
                            className={`truncate text-[13px] font-semibold text-[#0D1117] ${
                              !showSubtitleNumber ? 'tabular-nums' : ''
                            }`}
                            dir={!showSubtitleNumber ? 'ltr' : undefined}
                          >
                            {showSubtitleNumber
                              ? displayName
                              : formatNumioNumber(item.numioNumber)}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-[#64748B]">
                            {showSubtitleNumber && (
                              <span className="tabular-nums" dir="ltr">
                                {formatNumioNumber(item.numioNumber)}
                              </span>
                            )}
                            {showSubtitleNumber && dateText && (
                              <span aria-hidden="true">·</span>
                            )}
                            {dateText && (
                              <span>{tx(`محظور منذ ${dateText}`, `Blocked ${dateText}`)}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleUnblock(item.numioNumber)}
                        disabled={unblockingNum === item.numioNumber}
                        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-[#DCE2EA] bg-white px-3 text-[11.5px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED] disabled:opacity-60"
                      >
                        {unblockingNum === item.numioNumber
                          ? tx('جاري...', 'Working...')
                          : tx('إلغاء الحظر', 'Unblock')}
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
              <section className="mb-3 border-b border-[#EEF1F5] pb-2.5" aria-label={tx('متصلون الآن', 'Online now')}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 className="text-[11.5px] font-semibold text-[#525D6A]">
                    {tx('وصول سريع', 'Quick reach')} <span aria-hidden="true">·</span>{' '}
                    <span className="text-[#059669] tabular-nums">
                      {tx(`${onlineContacts.length} متصل`, `${onlineContacts.length} online`)}
                    </span>
                  </h2>
                </div>
                <div className="flex items-start gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
                        className="group flex w-14 shrink-0 flex-col items-center gap-1 rounded-lg py-0.5 transition-colors hover:bg-[#F8FAFC] disabled:opacity-60"
                      >
                        <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full ring-2 ring-[#10B981]/25 transition-transform duration-150 group-hover:scale-[1.04]">
                          <span
                            className={`inline-flex h-10 w-10 items-center justify-center rounded-full text-[13.5px] font-semibold ${getAvatarTone(
                              contact.numioNumber
                            )}`}
                          >
                            {initials}
                          </span>
                          <span className="absolute bottom-0 end-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#10B981]" />
                        </span>
                        <span className="w-full truncate text-center text-[10.5px] font-medium text-[#0D1117]">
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
                {tx('جاري تحميل جهات الاتصال...', 'Loading contacts...')}
              </div>
            ) : visibleContacts.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[#F3F5F8] text-[#64748B]">
                  <Users className="h-5 w-5" aria-hidden="true" />
                </span>
                <p className="mt-2.5 text-[13px] font-semibold text-[#0D1117]">
                  {contacts.length === 0
                    ? tx('لا توجد جهات اتصال بعد', 'No contacts yet')
                    : filter === 'online' && !normalizedQuery
                      ? tx('لا توجد جهات متصلة حالياً', 'No contacts online right now')
                      : tx('لا توجد نتائج مطابقة', 'No matching results')}
                </p>
                <p className="mx-auto mt-1 max-w-[36ch] text-[12px] text-[#64748B]">
                  {contacts.length === 0
                    ? tx(
                        'اضغط زر + بالأسفل لإدخال رقم Salmy أو مسح رمز QR للتواصل السريع والمكالمات.',
                        'Tap the + button below to enter a Salmy number or scan a QR code for quick messaging and calls.'
                      )
                    : filter === 'online' && !normalizedQuery
                      ? tx(
                          'ستظهر هنا الجهات المتصلة فور دخولها إلى Salmy.',
                          'Contacts will appear here as soon as they come online on Salmy.'
                        )
                      : tx('جرّب البحث باسم أو رقم آخر.', 'Try searching for another name or number.')}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {contactGroups.map((group) => (
                  <section key={group.id}>
                    {group.title && (
                      <div className="mb-0.5 flex items-center justify-between border-b border-[#E5E9F0] pb-1.5">
                        <h2 className="text-[11.5px] font-semibold text-[#525D6A]">
                          {group.title}
                        </h2>
                        <span className="text-[11px] text-[#94A3B8] tabular-nums">
                          {group.items.length}
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 lg:grid-cols-2 lg:gap-x-6">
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
          aria-label={tx('إضافة جهة اتصال', 'Add contact')}
          title={tx('لوحة الأرقام وإضافة جهة اتصال', 'Dialpad & add contact')}
          className="absolute bottom-3 end-3 z-30 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[#080B12] text-white shadow-[0_12px_24px_-8px_rgba(8,11,18,0.45)] transition-all duration-150 hover:scale-[1.04] hover:bg-[#1D63ED] active:scale-95 sm:bottom-5 sm:end-6"
        >
          <Plus className="h-5 w-5" strokeWidth={2.25} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
