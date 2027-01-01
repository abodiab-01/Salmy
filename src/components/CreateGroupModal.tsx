import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ApiContact, ApiError, ApiGroupDetails, createGroup } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { VerifiedBadge } from './VerifiedBadge';
import { useLanguage } from '../lib/i18n';

interface CreateGroupModalProps {
  isOpen: boolean;
  token: string;
  ownNumioNumber: string;
  contacts: ApiContact[];
  onClose: () => void;
  onGroupCreated: (group: ApiGroupDetails, skippedNumbers: string[]) => void;
}

function getPreviewInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return 'م';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 1)}${parts[1].slice(0, 1)}`;
  }
  return clean.slice(0, 2);
}

function generatePreviewGroupCode(): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let digits = '';
  for (let i = 0; i < 7; i += 1) {
    digits += String(Math.floor(Math.random() * 10));
  }
  let suffix = '';
  for (let i = 0; i < 3; i += 1) {
    suffix += letters[Math.floor(Math.random() * letters.length)];
  }
  return `S-GR${digits}${suffix}`;
}

const CUSTOM_GROUP_CODE_REGEX = /^[A-Z0-9](?:[A-Z0-9-]{4,30})[A-Z0-9]$/;

export function CreateGroupModal({
  isOpen,
  token,
  ownNumioNumber,
  contacts,
  onClose,
  onGroupCreated,
}: CreateGroupModalProps) {
  const { isEn, tx } = useLanguage();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [customInviteCode, setCustomInviteCode] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [selectedNumbers, setSelectedNumbers] = useState<string[]>([]);
  const [manualNumber, setManualNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // After creation, display full-screen confirmation + unique QR code
  const [createdGroup, setCreatedGroup] = useState<ApiGroupDetails | null>(null);
  const [skippedList, setSkippedList] = useState<string[]>([]);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName('');
    setDescription('');
    setCustomInviteCode('');
    setContactSearch('');
    setSelectedNumbers([]);
    setManualNumber('');
    setSubmitting(false);
    setError('');
    setCreatedGroup(null);
    setSkippedList([]);
    setQrDataUrl('');
    setCopiedCode(false);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!createdGroup?.inviteCode) return;
    let active = true;
    QRCode.toDataURL(`salmy://group/${createdGroup.inviteCode}`, {
      width: 560,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#080B12', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [createdGroup?.inviteCode]);

  const availableContacts = useMemo(
    () => contacts.filter((c) => Boolean(c.numioNumber && c.numioNumber !== ownNumioNumber)),
    [contacts, ownNumioNumber]
  );

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    const qDigits = toEnglishDigits(q).replace(/\D/g, '');
    return availableContacts.filter((c) => {
      if (!q) return true;
      return (
        c.nickname.toLowerCase().includes(q) ||
        c.numioNumber.includes(qDigits || q)
      );
    });
  }, [availableContacts, contactSearch]);

  const contactByNumber = useMemo(() => {
    const map = new Map<string, ApiContact>();
    for (const c of contacts) map.set(c.numioNumber, c);
    return map;
  }, [contacts]);

  if (!isOpen) return null;

  const toggleNumber = (num: string) => {
    setSelectedNumbers((prev) =>
      prev.includes(num) ? prev.filter((n) => n !== num) : [...prev, num]
    );
  };

  const allFilteredSelected =
    filteredContacts.length > 0 &&
    filteredContacts.every((c) => selectedNumbers.includes(c.numioNumber));

  const handleToggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const removeSet = new Set(filteredContacts.map((c) => c.numioNumber));
      setSelectedNumbers((prev) => prev.filter((n) => !removeSet.has(n)));
    } else {
      const additions = filteredContacts.map((c) => c.numioNumber);
      setSelectedNumbers((prev) => Array.from(new Set([...prev, ...additions])));
    }
  };

  const handleAddManualNumber = () => {
    setError('');
    const digits = toEnglishDigits(manualNumber).replace(/\D/g, '');
    if (!digits) {
      setError(tx('أدخل رقم Salmy صحيحاً.', 'Enter a valid Salmy number.'));
      return;
    }
    if (digits === ownNumioNumber) {
      setError(tx('أنت المشرف الأساسي ومضاف تلقائياً إلى المجموعة.', 'You are the owner and already added to the group.'));
      return;
    }
    if (selectedNumbers.includes(digits)) {
      setManualNumber('');
      return;
    }
    setSelectedNumbers((prev) => [...prev, digits]);
    setManualNumber('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError(tx('اسم المجموعة يجب أن يتكون من حرفين على الأقل.', 'Group name must be at least 2 characters.'));
      return;
    }
    const cleanCode = customInviteCode.trim().toUpperCase().replace(/\s+/g, '');
    if (cleanCode && !CUSTOM_GROUP_CODE_REGEX.test(cleanCode)) {
      setError(
        tx(
          'كود المجموعة يجب أن يكون من 6 إلى 32 خانة (أحرف إنجليزية وأرقام وشرطة - فقط، مثال: S-GR0001777HHJ).',
          'Group code must be 6–32 characters (letters, numbers, and - only, e.g. S-GR0001777HHJ).'
        )
      );
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const pendingManual = toEnglishDigits(manualNumber).replace(/\D/g, '');
      const allNumbers =
        pendingManual && pendingManual !== ownNumioNumber
          ? Array.from(new Set([...selectedNumbers, pendingManual]))
          : selectedNumbers;

      const result = await createGroup(token, {
        name: cleanName,
        description: description.trim() || undefined,
        inviteCode: cleanCode || undefined,
        memberNumbers: allNumbers,
      });
      setCreatedGroup(result.group);
      setSkippedList(result.skippedNumbers);
      onGroupCreated(result.group, result.skippedNumbers);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tx('تعذر إنشاء المجموعة.', 'Could not create group.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdGroup?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(createdGroup.inviteCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard API may be unavailable
    }
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl || !createdGroup) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    link.download = `salmy-group-${createdGroup.id.slice(0, 12)}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const previewInitials = getPreviewInitials(name);

  return (
    <div
      className="fixed inset-x-0 top-[var(--app-vv-top,0px)] z-[55] flex h-[var(--app-vv-height,100dvh)] w-full flex-col overflow-hidden bg-[#F6F8FB] text-[#0D1117] dark:bg-[#0B0F19] dark:text-[#F1F5F9]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-page-title"
    >
      {/* Full-Screen Top Navigation Bar */}
      <header className="relative shrink-0 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md dark:border-white/10 dark:bg-[#0C1220]/95">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-l from-transparent via-[#1D63ED]/60 to-transparent"
          aria-hidden="true"
        />
        <div className="mx-auto flex h-14 w-full max-w-[1160px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              aria-label={tx('العودة', 'Back')}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-[13px] font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-white"
            >
              <ArrowRight className={`h-4.5 w-4.5 ${isEn ? 'rotate-180' : ''}`} aria-hidden="true" />
              <span className="hidden sm:inline">{tx('رجوع', 'Back')}</span>
            </button>
            <span aria-hidden="true" className="h-4 w-px bg-[#E2E8F0] dark:bg-white/15" />
            <h1
              id="create-group-page-title"
              className="truncate text-[15px] font-bold tracking-[-0.01em] text-[#0D1117] dark:text-white sm:text-[16px]"
            >
              {createdGroup ? tx('تم إنشاء المجموعة', 'Group created') : tx('إنشاء مجموعة جديدة', 'Create new group')}
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            {!createdGroup && (
              <span className="whitespace-nowrap text-[12.5px] font-medium text-[#64748B] tabular-nums dark:text-[#94A3B8]">
                {selectedNumbers.length === 0
                  ? tx('أنت فقط حالياً', 'Just you for now')
                  : tx(`${selectedNumbers.length + 1} أعضاء`, `${selectedNumbers.length + 1} members`)}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={tx('إغلاق الصفحة', 'Close page')}
              className="inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-white"
            >
              <X className="h-4.5 w-4.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Full-Screen Content */}
      {createdGroup ? (
        <div className="flex flex-1 flex-col overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center px-4 py-8 sm:px-8 sm:py-12">
            <div className="grid grid-cols-1 items-center gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
              {/* Confirmation & Actions */}
              <div className="space-y-5">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1D63ED] text-white shadow-[0_12px_28px_-10px_rgba(29,99,237,0.55)]">
                  <Check className="h-6 w-6" aria-hidden="true" />
                </div>

                <div>
                  <h2 className="text-[24px] font-bold leading-tight tracking-[-0.02em] text-[#0D1117] text-balance dark:text-white sm:text-[28px]">
                    {createdGroup.name}
                  </h2>
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-[13.5px] text-[#525D6A] dark:text-[#94A3B8]">
                    <span className="tabular-nums">
                      {createdGroup.memberCount}{' '}
                      {createdGroup.memberCount === 1 ? tx('عضو', 'member') : tx('أعضاء', 'members')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{tx('أنت المشرف الأساسي', 'You are the owner')}</span>
                    <span aria-hidden="true">·</span>
                    <span>{tx('جاهزة للمراسلة', 'Ready to chat')}</span>
                  </p>
                  {createdGroup.description && (
                    <p className="mt-3 text-[13.5px] leading-relaxed text-[#475569] dark:text-[#CBD5E1]">
                      {createdGroup.description}
                    </p>
                  )}
                </div>

                {skippedList.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                    {tx('تعذر إضافة بعض الأرقام غير المسجلة:', 'Some unregistered numbers could not be added:')}{' '}
                    <span className="font-id" dir="ltr">
                      {skippedList.join(', ')}
                    </span>
                  </div>
                )}

                <div className="flex flex-col gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex h-11.5 w-full items-center justify-center rounded-xl bg-[#1D63ED] px-5 text-[14px] font-semibold text-white transition-colors hover:bg-[#1652C9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED]"
                  >
                    {tx('فتح محادثة المجموعة', 'Open group chat')}
                  </button>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite()}
                      className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F1F5F9] dark:border-white/15 dark:bg-white/[0.05] dark:text-white dark:hover:bg-white/[0.1]"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="h-4 w-4 text-[#10B981]" aria-hidden="true" />
                          <span>{tx('تم النسخ', 'Copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" aria-hidden="true" />
                          <span>{tx('نسخ الكود', 'Copy code')}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadQr}
                      disabled={!qrDataUrl}
                      className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F1F5F9] disabled:opacity-50 dark:border-white/15 dark:bg-white/[0.05] dark:text-white dark:hover:bg-white/[0.1]"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>{tx('حفظ QR', 'Save QR')}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Obsidian QR Stage */}
              <div className="relative overflow-hidden rounded-2xl border border-white/12 bg-[#080B12] p-6 text-center text-white shadow-[0_28px_60px_-24px_rgba(8,11,18,0.55)] sm:p-7">
                <div
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-l from-transparent via-[#3B82FF]/70 to-transparent"
                  aria-hidden="true"
                />
                <p className="text-[12.5px] font-medium text-white/65">
                  {tx('رمز QR فريد للدعوة', 'Unique invite QR code')}
                </p>
                <div className="mx-auto mt-4 flex h-[220px] w-[220px] items-center justify-center overflow-hidden rounded-xl bg-white p-3">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={tx(`رمز QR لمجموعة ${createdGroup.name}`, `QR code for ${createdGroup.name}`)}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="text-[12.5px] text-[#64748B]">{tx('جاري إنشاء QR...', 'Generating QR...')}</span>
                  )}
                </div>
                <p
                  dir="ltr"
                  className="font-id mt-4 truncate rounded-lg bg-white/[0.08] px-3 py-2 text-[14px] font-bold tracking-[0.08em] text-[#93C5FD]"
                >
                  {createdGroup.inviteCode}
                </p>
                <p className="mt-3 text-[12px] leading-relaxed text-white/55">
                  {tx(
                    'يمكن لأي مستخدم مسح رمز QR أو إدخال الكود أعلاه من زر «انضمام إلى مجموعة» في صفحة الدردشات.',
                    'Anyone can scan this QR code or enter the code above from "Join group" in Chats.'
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[1160px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-start lg:gap-12">
                {/* Column 1: Group Identity + Add Non-Contact Number + Selected Members */}
                <section className="space-y-6" aria-label={tx('بيانات المجموعة', 'Group details')}>
                  {/* Live Group Identity Preview */}
                  <div className="flex items-center gap-4 border-b border-[#E2E8F0] pb-6 dark:border-white/10">
                    <span className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#3B82FF] via-[#1D63ED] to-[#1242B8] text-[22px] font-bold text-white shadow-[0_12px_26px_-10px_rgba(29,99,237,0.55)]">
                      {previewInitials}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[18px] font-bold text-[#0D1117] dark:text-white">
                        {name.trim() || tx('اسم المجموعة', 'Group name')}
                      </p>
                      <p className="mt-1 text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                        {tx('سيتم إنشاء رمز QR فريد للمجموعة تلقائياً · أنت المشرف الأساسي', 'A unique QR invite will be generated automatically · You are the owner')}
                      </p>
                    </div>
                  </div>

                  {/* Group Name */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="grp-page-name"
                        className="text-[13px] font-semibold text-[#0D1117] dark:text-white"
                      >
                        {tx('اسم المجموعة *', 'Group name *')}
                      </label>
                      <span className="font-id text-[11.5px] text-[#94A3B8]">
                        {name.length}/60
                      </span>
                    </div>
                    <input
                      id="grp-page-name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={60}
                      autoFocus
                      placeholder={tx('مثال: فريق العمل', 'e.g. Project team')}
                      className="mt-2 h-11.5 w-full rounded-xl border border-[#DCE2EA] bg-white px-4 text-[14px] text-[#0D1117] placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/15 dark:bg-[#0F1626] dark:text-white"
                    />
                  </div>

                  {/* Group Description */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="grp-page-desc"
                        className="text-[13px] font-semibold text-[#0D1117] dark:text-white"
                      >
                        {tx('وصف المجموعة', 'Description')}{' '}
                        <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">
                          {tx('(اختياري)', '(optional)')}
                        </span>
                      </label>
                      <span className="font-id text-[11.5px] text-[#94A3B8]">
                        {description.length}/240
                      </span>
                    </div>
                    <textarea
                      id="grp-page-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      maxLength={240}
                      rows={3}
                      placeholder={tx('وصف مختصر يظهر للمستخدمين عند مسح رمز QR قبل الانضمام', 'Short description shown when users scan the QR code before joining')}
                      className="mt-2 w-full resize-none rounded-xl border border-[#DCE2EA] bg-white px-4 py-3 text-[13.5px] leading-relaxed text-[#0D1117] placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/15 dark:bg-[#0F1626] dark:text-white"
                    />
                  </div>

                  {/* Optional Custom Group Code */}
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="grp-page-code"
                        className="text-[13px] font-semibold text-[#0D1117] dark:text-white"
                      >
                        {tx('كود المجموعة', 'Group code')}{' '}
                        <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">
                          {tx('(اختياري)', '(optional)')}
                        </span>
                      </label>
                      <span className="font-id text-[11.5px] text-[#94A3B8]">
                        {customInviteCode.length}/32
                      </span>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        id="grp-page-code"
                        type="text"
                        dir="ltr"
                        maxLength={32}
                        autoCapitalize="characters"
                        autoCorrect="off"
                        spellCheck={false}
                        value={customInviteCode}
                        onChange={(e) =>
                          setCustomInviteCode(
                            e.target.value
                              .toUpperCase()
                              .replace(/[^A-Z0-9-]/g, '')
                              .slice(0, 32)
                          )
                        }
                        placeholder="S-GR0001777HHJ"
                        className="font-id h-11 flex-1 rounded-xl border border-[#DCE2EA] bg-white px-4 text-left text-[13.5px] font-semibold tracking-[0.06em] text-[#0D1117] placeholder:font-normal placeholder:tracking-normal placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/15 dark:bg-[#0F1626] dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => setCustomInviteCode(generatePreviewGroupCode())}
                        className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-3.5 text-[12.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] dark:border-[#1D63ED]/35 dark:bg-[#1D63ED]/15 dark:text-[#93C5FD]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{tx('توليد', 'Generate')}</span>
                      </button>
                    </div>
                    <p className="mt-1.5 text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                      {tx(
                        'يمكنك تخصيص كود أرقام وأحرف، أو تركه فارغاً ليتم التوليد تلقائياً.',
                        'Customize an alphanumeric code, or leave blank to generate one automatically.'
                      )}
                    </p>
                  </div>

                  {/* Add Arbitrary Salmy Number Not in Contacts */}
                  <div className="border-t border-[#E2E8F0] pt-6 dark:border-white/10">
                    <label
                      htmlFor="grp-page-manual-num"
                      className="block text-[13px] font-semibold text-[#0D1117] dark:text-white"
                    >
                      {tx('إضافة رقم غير موجود في جهات الاتصال', 'Add a number not in contacts')}
                    </label>
                    <p className="mt-1 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                      {tx('أدخل رقم Salmy لإضافته مباشرة إلى قائمة الأعضاء.', 'Enter a Salmy number to add it directly to the member list.')}
                    </p>
                    <div className="mt-3 flex items-center gap-2.5">
                      <input
                        id="grp-page-manual-num"
                        type="text"
                        inputMode="numeric"
                        dir="ltr"
                        value={manualNumber}
                        onChange={(e) =>
                          setManualNumber(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, ''))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddManualNumber();
                          }
                        }}
                        placeholder="011XXXXXXXX"
                        className="font-id h-11 flex-1 rounded-xl border border-[#DCE2EA] bg-white px-4 text-left text-[13.5px] text-[#0D1117] placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/15 dark:bg-[#0F1626] dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={handleAddManualNumber}
                        className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-4 text-[13px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] dark:border-[#1D63ED]/35 dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]"
                      >
                        <UserPlus className="h-4 w-4" aria-hidden="true" />
                        <span>{tx('إضافة', 'Add')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Selected Members Summary */}
                  {selectedNumbers.length > 0 && (
                    <div className="border-t border-[#E2E8F0] pt-5 dark:border-white/10">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <p className="text-[12.5px] font-semibold text-[#0D1117] dark:text-white">
                          {tx(`الأعضاء المختارون (${selectedNumbers.length})`, `Selected members (${selectedNumbers.length})`)}
                        </p>
                        <button
                          type="button"
                          onClick={() => setSelectedNumbers([])}
                          className="text-[12px] font-medium text-[#64748B] hover:text-[#DC2626] dark:text-[#94A3B8]"
                        >
                          {tx('مسح الكل', 'Clear all')}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {selectedNumbers.map((num) => {
                          const c = contactByNumber.get(num);
                          return (
                            <span
                              key={num}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-3 py-1.5 text-[12.5px] font-medium text-[#1D63ED] dark:border-[#1D63ED]/30 dark:bg-[#1D63ED]/15 dark:text-[#93C5FD]"
                            >
                              <span dir={c ? undefined : 'ltr'} className={c ? '' : 'font-id'}>
                                {c ? c.nickname : num}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleNumber(num)}
                                aria-label={tx(`إزالة ${num}`, `Remove ${num}`)}
                                className="rounded-full p-0.5 hover:bg-[#DCE9FF] dark:hover:bg-white/10"
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {error && (
                    <p
                      className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-[13px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                      role="alert"
                    >
                      {error}
                    </p>
                  )}
                </section>

                {/* Column 2: Full-Height Contacts Picker */}
                <section
                  className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/10 dark:bg-[#0F1626]"
                  aria-label={tx('اختيار من جهات الاتصال', 'Pick from contacts')}
                >
                  <div className="border-b border-[#E2E8F0] px-5 py-4 dark:border-white/10">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Users className="h-4.5 w-4.5 text-[#1D63ED]" aria-hidden="true" />
                        <h2 className="text-[14.5px] font-bold text-[#0D1117] dark:text-white">
                          {tx('جهات الاتصال', 'Contacts')}
                        </h2>
                        <span className="text-[12px] text-[#64748B] tabular-nums dark:text-[#94A3B8]">
                          · {availableContacts.length}
                        </span>
                      </div>
                      {filteredContacts.length > 0 && (
                        <button
                          type="button"
                          onClick={handleToggleSelectAllFiltered}
                          className="whitespace-nowrap text-[12px] font-semibold text-[#1D63ED] hover:underline dark:text-[#60A5FA]"
                        >
                          {allFilteredSelected ? tx('إلغاء تحديد الكل', 'Deselect all') : tx('تحديد الكل', 'Select all')}
                        </button>
                      )}
                    </div>

                    {availableContacts.length > 0 && (
                      <div className="relative mt-3">
                        <Search
                          className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={contactSearch}
                          onChange={(e) => setContactSearch(e.target.value)}
                          placeholder={tx('ابحث بالاسم أو رقم Salmy...', 'Search by name or Salmy number...')}
                          className="h-10.5 w-full rounded-xl border border-[#E2E8F0] bg-[#F6F8FB] pe-9 ps-10 text-[13px] text-[#0D1117] placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/12 dark:bg-[#0B0F19] dark:text-white"
                        />
                        {contactSearch && (
                          <button
                            type="button"
                            onClick={() => setContactSearch('')}
                            aria-label={tx('مسح البحث', 'Clear search')}
                            className="absolute end-2 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#E2E8F0] dark:hover:bg-white/10"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="max-h-[420px] divide-y divide-[#EEF1F5] overflow-y-auto dark:divide-white/[0.06] lg:max-h-[calc(var(--app-vv-height,100dvh)-270px)]">
                    {filteredContacts.length === 0 ? (
                      <div className="px-6 py-14 text-center">
                        <Users
                          className="mx-auto h-8 w-8 text-[#CBD5E1] dark:text-white/25"
                          aria-hidden="true"
                        />
                        <p className="mt-3 text-[13.5px] font-semibold text-[#0D1117] dark:text-white">
                          {availableContacts.length === 0
                            ? tx('لا توجد جهات اتصال محفوظة', 'No saved contacts')
                            : tx('لا توجد نتائج مطابقة', 'No matching results')}
                        </p>
                        <p className="mx-auto mt-1 max-w-[34ch] text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                          {availableContacts.length === 0
                            ? tx('يمكنك إضافة الأعضاء بإدخال أرقامهم مباشرة أو مشاركة رمز QR بعد إنشاء المجموعة.', 'You can add members by entering their numbers or sharing the QR code after creating the group.')
                            : tx('جرّب البحث باسم أو رقم آخر.', 'Try searching with a different name or number.')}
                        </p>
                      </div>
                    ) : (
                      filteredContacts.map((contact) => {
                        const checked = selectedNumbers.includes(contact.numioNumber);
                        return (
                          <button
                            key={contact.id}
                            type="button"
                            onClick={() => toggleNumber(contact.numioNumber)}
                            className={`flex min-h-[60px] w-full items-center justify-between gap-3 px-5 py-3 text-start transition-colors ${
                              checked
                                ? 'bg-[#EFF4FF]/80 dark:bg-[#1D63ED]/15'
                                : 'hover:bg-[#F8FAFC] dark:hover:bg-white/[0.03]'
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#EFF4FF] text-[14px] font-bold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#93C5FD]">
                                {contact.nickname.trim().slice(0, 1) || 'S'}
                              </span>
                              <div className="min-w-0">
                                <p className="flex items-center gap-1 truncate text-[13.5px] font-semibold text-[#0D1117] dark:text-white">
                                  <span className="truncate">{contact.nickname}</span>
                                  {contact.isVerified && <VerifiedBadge size="xs" />}
                                </p>
                                <p
                                  className="font-id mt-0.5 truncate text-[12px] text-[#64748B] dark:text-[#94A3B8]"
                                  dir="ltr"
                                >
                                  {contact.numioNumber}
                                </p>
                              </div>
                            </div>
                            <span
                              className={`inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                                checked
                                  ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                                  : 'border-[#CBD5E1] bg-white dark:border-white/25 dark:bg-transparent'
                              }`}
                            >
                              {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>
            </div>
          </div>

          {/* Full-Screen Sticky Bottom Action Bar */}
          <footer className="shrink-0 border-t border-[#E2E8F0] bg-white/95 backdrop-blur-md pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 dark:border-white/10 dark:bg-[#0C1220]/95">
            <div className="mx-auto flex w-full max-w-[1160px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
              <p className="hidden text-[12.5px] text-[#64748B] dark:text-[#94A3B8] sm:block">
                {name.trim().length < 2
                  ? tx('أدخل اسم المجموعة (حرفان على الأقل) للمتابعة.', 'Enter a group name (at least 2 characters) to continue.')
                  : selectedNumbers.length === 0
                    ? tx('يمكنك إنشاء المجموعة الآن ودعوة الأعضاء لاحقاً عبر QR.', 'You can create the group now and invite members later via QR.')
                    : tx(`جاهز لإنشاء "${name.trim()}" مع ${selectedNumbers.length} عضو.`, `Ready to create "${name.trim()}" with ${selectedNumbers.length} member(s).`)}
              </p>

              <div className="flex w-full items-center gap-2.5 sm:w-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-5 text-[13.5px] font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] dark:border-white/15 dark:bg-white/[0.05] dark:text-[#CBD5E1] dark:hover:bg-white/[0.1]"
                >
                  {tx('إلغاء', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || name.trim().length < 2}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#1D63ED] px-6 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] disabled:opacity-50 sm:flex-none"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? tx('جاري الإنشاء...', 'Creating...') : tx('إنشاء المجموعة وإنشاء QR', 'Create group & QR')}</span>
                </button>
              </div>
            </div>
          </footer>
        </form>
      )}
    </div>
  );
}
