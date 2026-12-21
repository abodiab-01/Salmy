import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Copy,
  LogOut,
  Pencil,
  QrCode,
  Share2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ApiError, ApiUser, updateAccountSettings } from '../lib/api';
import { SoundSettingsSection } from './SoundSettingsSection';
import { SecuritySection } from './SecuritySection';

interface AccountViewProps {
  token: string;
  user: ApiUser;
  connected: boolean;
  threadsCount: number;
  contactsCount: number;
  blockedCount: number;
  onUserUpdated: (user: ApiUser) => void;
  onOpenQrModal: () => void;
  onOpenTab: (tab: 'chats' | 'contacts') => void;
  onOpenAdmin?: () => void;
  onLogout: () => void;
  onNotify: (message: string) => void;
}

function formatNumioNumber(num: string): string {
  const digits = num.replace(/\D/g, '');
  if (digits.length !== 11) return num;
  return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7)}`;
}

function getInitial(user: ApiUser): string {
  const name = user.displayName?.trim();
  if (name && name !== 'عضو Numio' && name !== user.numioNumber) {
    return name.slice(0, 1).toUpperCase();
  }
  return 'N';
}

export function AccountView({
  token,
  user,
  connected,
  threadsCount,
  contactsCount,
  blockedCount,
  onUserUpdated,
  onOpenQrModal,
  onOpenTab,
  onOpenAdmin,
  onLogout,
  onNotify,
}: AccountViewProps) {
  const [copiedNum, setCopiedNum] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(user.displayName ?? '');
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState('');

  useEffect(() => {
    if (!editingName) {
      setNameDraft(user.displayName ?? '');
    }
  }, [user.displayName, editingName]);

  const handleCopyNumber = async () => {
    try {
      await navigator.clipboard.writeText(user.numioNumber);
      setCopiedNum(true);
      onNotify('تم نسخ رقم Numio');
      window.setTimeout(() => setCopiedNum(false), 1600);
    } catch {
      onNotify('تعذر نسخ الرقم');
    }
  };

  const handleShareNumber = async () => {
    const shareText = `تواصل معي على Numio عبر رقمي: ${user.numioNumber}`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'رقمي على Numio',
          text: shareText,
        });
        return;
      } catch (err) {
        // Ignore user cancel; fallback to clipboard otherwise
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareText);
      onNotify('تم نسخ رسالة مشاركة رقمك');
    } catch {
      onNotify('تعذر مشاركة الرقم');
    }
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingName) return;
    const trimmed = nameDraft.trim();
    if (trimmed.length < 2) {
      setNameError('أدخل اسماً من حرفين على الأقل.');
      return;
    }
    if (trimmed === (user.displayName ?? '').trim()) {
      setEditingName(false);
      setNameError('');
      return;
    }
    setNameError('');
    setSavingName(true);
    try {
      const updated = await updateAccountSettings(token, { displayName: trimmed });
      onUserUpdated(updated);
      setEditingName(false);
      onNotify('تم تحديث الاسم المعروض');
    } catch (err) {
      setNameError(err instanceof ApiError ? err.message : 'تعذر تحديث الاسم.');
    } finally {
      setSavingName(false);
    }
  };

  const securityChecks = [
    { key: 'email', label: 'ربط بريد الاسترداد', done: Boolean(user.email) },
    { key: 'password', label: 'تعيين كلمة مرور', done: Boolean(user.hasPassword) },
    { key: 'totp', label: 'المصادقة الثنائية', done: Boolean(user.totpEnabled) },
  ];
  const completedChecks = securityChecks.filter((c) => c.done).length;

  return (
    <div className="h-full w-full overflow-y-auto bg-[#F6F8FB] pb-24">
      <div className="mx-auto grid w-full max-w-[1080px] grid-cols-1 gap-5 px-4 py-5 sm:px-6 lg:grid-cols-[340px_1fr] lg:items-start lg:gap-7 lg:px-8 lg:py-7">
        {/* Identity & Quick Actions Column */}
        <aside className="overflow-hidden rounded-2xl border border-[#E5E9F0] bg-white shadow-[0_2px_10px_-6px_rgba(13,17,23,0.08)]">
          <div className="bg-gradient-to-b from-[#F0F5FF] via-[#F7FAFF] to-white px-5 pb-4 pt-6 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="relative flex h-15 w-15 shrink-0 items-center justify-center rounded-2xl bg-[#1D63ED] text-[24px] font-bold text-white shadow-[0_8px_20px_-8px_rgba(29,99,237,0.55)]">
                {getInitial(user)}
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white ${
                    connected ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                  }`}
                  aria-hidden="true"
                />
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h2 className="truncate text-[16.5px] font-bold text-[#0D1117]">
                    {user.displayName || 'عضو Numio'}
                  </h2>
                  {!editingName && (
                    <button
                      type="button"
                      onClick={() => {
                        setNameDraft(user.displayName ?? '');
                        setNameError('');
                        setEditingName(true);
                      }}
                      aria-label="تعديل الاسم المعروض"
                      title="تعديل الاسم"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F3F5F8] hover:text-[#0D1117]"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <p
                  className={`mt-0.5 text-[12.5px] font-medium ${
                    connected ? 'text-[#059669]' : 'text-[#64748B]'
                  }`}
                >
                  {connected ? 'متصل الآن' : 'جاري الاتصال...'}
                </p>
              </div>
            </div>
          </div>
          </div>

          <div className="px-5 pb-5 sm:px-6 sm:pb-6">
          {/* Inline Display Name Editor */}
          {editingName && (
            <form
              onSubmit={handleSaveName}
              className="mt-4 rounded-xl bg-[#F8FAFC] p-3 ring-1 ring-[#E5E9F0]"
              noValidate
            >
              <label
                htmlFor="account-display-name"
                className="mb-1.5 block text-[12px] font-medium text-[#525D6A]"
              >
                الاسم المعروض
              </label>
              <input
                id="account-display-name"
                type="text"
                value={nameDraft}
                onChange={(e) => {
                  setNameDraft(e.target.value.slice(0, 40));
                  setNameError('');
                }}
                placeholder="اكتب اسمك..."
                maxLength={40}
                autoFocus
                className="h-10 w-full rounded-lg border border-[#DCE2EA] bg-white px-3 text-[13.5px] text-[#0D1117] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              />
              {nameError && (
                <p className="mt-1.5 text-[12px] font-medium text-[#DC2626]" role="alert">
                  {nameError}
                </p>
              )}
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="submit"
                  disabled={savingName}
                  className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-[#1D63ED] px-3 text-[12.5px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
                >
                  {savingName ? 'جاري الحفظ...' : 'حفظ'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingName(false);
                    setNameError('');
                  }}
                  aria-label="إلغاء التعديل"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE2EA] bg-white text-[#525D6A] hover:bg-[#F3F5F8] hover:text-[#0D1117]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}

          {/* Personal Numio Number Surface */}
          <div className="mt-5 flex items-center justify-between gap-3 rounded-xl bg-[#F6F8FB] px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-[11.5px] text-[#64748B]">رقم Numio الشخصي</p>
              <p
                className="mt-0.5 truncate text-[18px] font-bold tracking-[0.03em] text-[#0D1117] tabular-nums"
                dir="ltr"
              >
                {formatNumioNumber(user.numioNumber)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyNumber()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DCE2EA] bg-white px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
            >
              {copiedNum ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#059669]" aria-hidden="true" />
                  <span>نُسخ</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>نسخ</span>
                </>
              )}
            </button>
          </div>

          {/* Real Account Summary Row */}
          <div className="mt-4 grid grid-cols-3 divide-x divide-x-reverse divide-[#EEF1F5] border-y border-[#EEF1F5] py-3 text-center">
            <button
              type="button"
              onClick={() => onOpenTab('chats')}
              className="px-1 transition-colors hover:text-[#1D63ED]"
            >
              <span className="block text-[16px] font-bold text-[#0D1117] tabular-nums">
                {threadsCount}
              </span>
              <span className="mt-0.5 block text-[11.5px] text-[#64748B]">المحادثات</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenTab('contacts')}
              className="px-1 transition-colors hover:text-[#1D63ED]"
            >
              <span className="block text-[16px] font-bold text-[#0D1117] tabular-nums">
                {contactsCount}
              </span>
              <span className="mt-0.5 block text-[11.5px] text-[#64748B]">جهات الاتصال</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenTab('contacts')}
              className="px-1 transition-colors hover:text-[#DC2626]"
            >
              <span className="block text-[16px] font-bold text-[#0D1117] tabular-nums">
                {blockedCount}
              </span>
              <span className="mt-0.5 block text-[11.5px] text-[#64748B]">المحظورون</span>
            </button>
          </div>

          {/* Actions */}
          <div className="mt-5 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onOpenQrModal}
                className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#F3F5F8] px-3 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
              >
                <QrCode className="h-4 w-4" aria-hidden="true" />
                <span>رمز QR</span>
              </button>
              <button
                type="button"
                onClick={() => void handleShareNumber()}
                className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#F3F5F8] px-3 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
              >
                <Share2 className="h-4 w-4" aria-hidden="true" />
                <span>مشاركة رقمي</span>
              </button>
            </div>

            {user.isAdmin && onOpenAdmin && (
              <button
                type="button"
                onClick={onOpenAdmin}
                className="inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>لوحة التحكم</span>
              </button>
            )}

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#F0D4D1] bg-white px-4 text-[13px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF6F5]"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
          </div>
        </aside>

        {/* Settings & Account Security Column */}
        <div className="space-y-5">
          {/* Real Account Protection Checklist */}
          <section
            aria-labelledby="protection-checklist-heading"
            className="rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-[0_2px_10px_-6px_rgba(13,17,23,0.08)] sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2
                  id="protection-checklist-heading"
                  className="text-[15.5px] font-semibold text-[#0D1117]"
                >
                  حماية الحساب
                </h2>
                <p className="mt-0.5 text-[12.5px] text-[#64748B]">
                  {completedChecks === securityChecks.length
                    ? 'حسابك محمي بجميع خطوات الأمان المتاحة.'
                    : `أكملت ${completedChecks} من ${securityChecks.length} خطوات حماية موصى بها.`}
                </p>
              </div>
              <span
                className={`text-[13px] font-semibold tabular-nums ${
                  completedChecks === securityChecks.length
                    ? 'text-[#059669]'
                    : 'text-[#1D63ED]'
                }`}
              >
                {completedChecks}/{securityChecks.length}
              </span>
            </div>

            <div className="mt-3.5 grid grid-cols-3 gap-1.5" aria-hidden="true">
              {securityChecks.map((check) => (
                <div
                  key={check.key}
                  className={`h-1.5 rounded-full transition-colors duration-200 ${
                    check.done
                      ? completedChecks === securityChecks.length
                        ? 'bg-[#10B981]'
                        : 'bg-[#1D63ED]'
                      : 'bg-[#EEF1F5]'
                  }`}
                />
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
              {securityChecks.map((check) => (
                <div
                  key={check.key}
                  className="flex items-center gap-2 text-[12.5px]"
                >
                  {check.done ? (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-[#059669]"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="h-4 w-4 shrink-0 text-[#CBD5E1]"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={
                      check.done ? 'font-medium text-[#0D1117]' : 'text-[#64748B]'
                    }
                  >
                    {check.label}
                  </span>
                </div>
              ))}
            </div>
          </section>

          <div className="rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-[0_2px_10px_-6px_rgba(13,17,23,0.08)] sm:p-6">
            <SecuritySection
              token={token}
              user={user}
              onUserUpdated={onUserUpdated}
            />
          </div>

          <div className="rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-[0_2px_10px_-6px_rgba(13,17,23,0.08)] sm:p-6 [&>section]:mt-0">
            <SoundSettingsSection />
          </div>
        </div>
      </div>
    </div>
  );
}
