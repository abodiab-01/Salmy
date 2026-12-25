import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  Plus,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ApiContact, ApiError, ApiGroupDetails, createGroup } from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { VerifiedBadge } from './VerifiedBadge';

interface CreateGroupModalProps {
  isOpen: boolean;
  token: string;
  ownNumioNumber: string;
  contacts: ApiContact[];
  onClose: () => void;
  onGroupCreated: (group: ApiGroupDetails, skippedNumbers: string[]) => void;
}

export function CreateGroupModal({
  isOpen,
  token,
  ownNumioNumber,
  contacts,
  onClose,
  onGroupCreated,
}: CreateGroupModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const [selectedNumbers, setSelectedNumbers] = useState<string[]>([]);
  const [manualNumber, setManualNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // After creation, show the generated unique QR code immediately
  const [createdGroup, setCreatedGroup] = useState<ApiGroupDetails | null>(null);
  const [skippedList, setSkippedList] = useState<string[]>([]);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName('');
    setDescription('');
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
      width: 480,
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

  const filteredContacts = useMemo(() => {
    const q = contactSearch.trim().toLowerCase();
    const qDigits = toEnglishDigits(q).replace(/\D/g, '');
    return contacts.filter((c) => {
      if (!c.numioNumber || c.numioNumber === ownNumioNumber) return false;
      if (!q) return true;
      return (
        c.nickname.toLowerCase().includes(q) ||
        c.numioNumber.includes(qDigits || q)
      );
    });
  }, [contacts, contactSearch, ownNumioNumber]);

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

  const handleAddManualNumber = () => {
    setError('');
    const digits = toEnglishDigits(manualNumber).replace(/\D/g, '');
    if (!digits) {
      setError('أدخل رقم Salmy صحيحاً.');
      return;
    }
    if (digits === ownNumioNumber) {
      setError('أنت المشرف الأساسي ومضاف تلقائياً إلى المجموعة.');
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
      setError('اسم المجموعة يجب أن يتكون من حرفين على الأقل.');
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
        memberNumbers: allNumbers,
      });
      setCreatedGroup(result.group);
      setSkippedList(result.skippedNumbers);
      onGroupCreated(result.group, result.skippedNumbers);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إنشاء المجموعة.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdGroup?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(`salmy://group/${createdGroup.inviteCode}`);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore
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

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#080B12]/60 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-group-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative flex max-h-[90dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.45)]">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E5E9F0] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED]">
              <Users className="h-4.5 w-4.5" aria-hidden="true" />
            </span>
            <div>
              <h2 id="create-group-title" className="text-[16px] font-bold text-[#0D1117]">
                {createdGroup ? 'تم إنشاء المجموعة' : 'إنشاء مجموعة جديدة'}
              </h2>
              <p className="text-[11.5px] text-[#64748B]">
                {createdGroup
                  ? 'تم إنشاء رمز QR فريد لدعوة الأعضاء إلى المجموعة'
                  : 'اختر اسماً وأضف الأعضاء من جهات الاتصال أو عبر رقم Salmy'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {createdGroup ? (
          <div className="overflow-y-auto p-5">
            <div className="rounded-xl border border-[#DCE6FA] bg-[#080B12] p-5 text-center text-white">
              <p className="text-[16px] font-bold">{createdGroup.name}</p>
              <p className="mt-1 text-[12px] text-white/65">
                {createdGroup.memberCount}{' '}
                {createdGroup.memberCount === 1 ? 'عضو' : 'أعضاء'} · أنت المشرف الأساسي
              </p>
              <div className="mx-auto mt-4 flex h-[200px] w-[200px] items-center justify-center overflow-hidden rounded-xl bg-white p-2.5">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`رمز QR لمجموعة ${createdGroup.name}`}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-[12.5px] text-[#64748B]">جاري إنشاء QR...</span>
                )}
              </div>
              <p
                dir="ltr"
                className="font-id mt-3 truncate rounded-lg bg-white/[0.08] px-3 py-1.5 text-[11px] text-[#93C5FD]"
              >
                salmy://group/{createdGroup.inviteCode}
              </p>
            </div>

            {skippedList.length > 0 && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
                تعذر إضافة الأرقام غير المسجلة:{' '}
                <span className="font-id" dir="ltr">
                  {skippedList.join(', ')}
                </span>
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopyInvite()}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                {copiedCode ? (
                  <>
                    <Check className="h-4 w-4 text-[#059669]" aria-hidden="true" />
                    <span>تم النسخ</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>نسخ رمز الدعوة</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadQr}
                disabled={!qrDataUrl}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA] disabled:opacity-50"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>حفظ QR</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="mt-3 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#1D63ED] px-4 text-[13.5px] font-semibold text-white hover:bg-[#1652C9]"
            >
              فتح محادثة المجموعة
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div>
                <label htmlFor="grp-name" className="block text-[12.5px] font-semibold text-[#0D1117]">
                  اسم المجموعة *
                </label>
                <input
                  id="grp-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  placeholder="مثال: فريق العمل"
                  className="mt-1.5 h-10.5 w-full rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-3.5 text-[13.5px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
                />
              </div>

              <div>
                <label htmlFor="grp-desc" className="block text-[12.5px] font-semibold text-[#0D1117]">
                  وصف المجموعة <span className="font-normal text-[#64748B]">(اختياري)</span>
                </label>
                <input
                  id="grp-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={240}
                  placeholder="وصف مختصر يظهر عند مسح رمز QR"
                  className="mt-1.5 h-10 w-full rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-3.5 text-[13px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
                />
              </div>

              {/* Add arbitrary Numio number not in contacts */}
              <div>
                <label htmlFor="grp-manual-num" className="block text-[12.5px] font-semibold text-[#0D1117]">
                  إضافة رقم غير موجود في جهات الاتصال
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    id="grp-manual-num"
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    value={manualNumber}
                    onChange={(e) => setManualNumber(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, ''))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddManualNumber();
                      }
                    }}
                    placeholder="011XXXXXXXX"
                    className="font-id h-10 flex-1 rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-3.5 text-left text-[13px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
                  />
                  <button
                    type="button"
                    onClick={handleAddManualNumber}
                    className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-[#DCE2EA] bg-white px-3 text-[12.5px] font-semibold text-[#1D63ED] hover:bg-[#EFF4FF]"
                  >
                    <UserPlus className="h-4 w-4" aria-hidden="true" />
                    <span>إضافة</span>
                  </button>
                </div>
              </div>

              {/* Selected chips */}
              {selectedNumbers.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11.5px] font-medium text-[#64748B]">
                    الأعضاء المختارون ({selectedNumbers.length})
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedNumbers.map((num) => {
                      const c = contactByNumber.get(num);
                      return (
                        <span
                          key={num}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#EFF4FF] px-2.5 py-1 text-[12px] font-medium text-[#1D63ED]"
                        >
                          <span dir={c ? undefined : 'ltr'} className={c ? '' : 'font-id'}>
                            {c ? c.nickname : num}
                          </span>
                          <button
                            type="button"
                            onClick={() => toggleNumber(num)}
                            aria-label={`إزالة ${num}`}
                            className="rounded-full p-0.5 hover:bg-[#DCE9FF]"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Contacts picker */}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#0D1117]">
                    جهات الاتصال
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    {contacts.length} جهة
                  </span>
                </div>
                {contacts.length > 0 && (
                  <div className="relative mt-1.5">
                    <Search
                      className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      placeholder="ابحث في جهات الاتصال..."
                      className="h-9 w-full rounded-xl border border-[#E5E9F0] bg-[#F8FAFC] pl-3 pr-8.5 text-[12.5px] focus:border-[#1D63ED] focus:bg-white focus:outline-none"
                    />
                  </div>
                )}

                <div className="mt-2 max-h-[190px] space-y-1 overflow-y-auto rounded-xl border border-[#E5E9F0] p-1.5">
                  {filteredContacts.length === 0 ? (
                    <p className="py-6 text-center text-[12px] text-[#64748B]">
                      {contacts.length === 0
                        ? 'لا توجد جهات اتصال محفوظة. يمكنك إضافة الأرقام بالأعلى أو دعوة الأعضاء عبر رمز QR.'
                        : 'لا توجد نتائج مطابقة.'}
                    </p>
                  ) : (
                    filteredContacts.map((contact) => {
                      const checked = selectedNumbers.includes(contact.numioNumber);
                      return (
                        <button
                          key={contact.id}
                          type="button"
                          onClick={() => toggleNumber(contact.numioNumber)}
                          className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-right transition-colors ${
                            checked ? 'bg-[#EFF4FF]' : 'hover:bg-[#F5F7FA]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="flex items-center gap-1 truncate text-[13px] font-semibold text-[#0D1117]">
                              <span className="truncate">{contact.nickname}</span>
                              {contact.isVerified && <VerifiedBadge size="xs" />}
                            </p>
                            <p className="font-id truncate text-[11px] text-[#64748B]" dir="ltr">
                              {contact.numioNumber}
                            </p>
                          </div>
                          <span
                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                              checked
                                ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                                : 'border-[#CBD5E1] bg-white'
                            }`}
                          >
                            {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {error && (
                <p className="text-[12.5px] font-medium text-[#DC2626]" role="alert">
                  {error}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2 border-t border-[#E5E9F0] px-5 py-3.5">
              <button
                type="submit"
                disabled={submitting || name.trim().length < 2}
                className="inline-flex h-10.5 flex-1 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-4 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-50"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{submitting ? 'جاري الإنشاء...' : 'إنشاء المجموعة وإنشاء QR'}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-10.5 items-center justify-center rounded-xl bg-[#F5F7FA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#E5E9F0]"
              >
                إلغاء
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
