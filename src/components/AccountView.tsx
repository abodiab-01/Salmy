import { useEffect, useState } from 'react';
import {
  Check,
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
  onUserUpdated: (user: ApiUser) => void;
  onOpenQrModal: () => void;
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
  onUserUpdated,
  onOpenQrModal,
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

  return (
    <div className="h-full w-full overflow-y-auto bg-white pb-24">
      {/* Full-Width Profile Identity Band */}
      <header className="w-full border-b border-[#EEF1F5] bg-gradient-to-b from-[#F2F6FF] via-[#F9FBFF] to-white">
        <div className="flex w-full flex-col gap-5 px-4 py-6 sm:px-8 sm:py-7 md:flex-row md:items-center md:justify-between lg:px-12">
          {/* Avatar, Name & Live Connection */}
          <div className="flex min-w-0 items-center gap-4">
            <div className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#2B70F5] to-[#1652C9] text-[25px] font-bold text-white shadow-[0_10px_24px_-10px_rgba(29,99,237,0.55)] ring-4 ring-white">
              {getInitial(user)}
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white ${
                  connected ? 'bg-[#10B981]' : 'bg-[#CBD5E1]'
                }`}
                aria-hidden="true"
              />
            </div>

            <div className="min-w-0 flex-1">
              {!editingName ? (
                <div className="flex items-center gap-1.5">
                  <h2 className="truncate text-[19px] font-bold text-[#0D1117]">
                    {user.displayName || 'عضو Numio'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setNameDraft(user.displayName ?? '');
                      setNameError('');
                      setEditingName(true);
                    }}
                    aria-label="تعديل الاسم المعروض"
                    title="تعديل الاسم"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-white/90 hover:text-[#1D63ED]"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={handleSaveName}
                  className="flex flex-wrap items-center gap-2"
                  noValidate
                >
                  <input
                    id="account-display-name"
                    type="text"
                    value={nameDraft}
                    onChange={(e) => {
                      setNameDraft(e.target.value.slice(0, 40));
                      setNameError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setEditingName(false);
                        setNameError('');
                      }
                    }}
                    placeholder="اكتب اسمك..."
                    aria-label="الاسم المعروض"
                    maxLength={40}
                    autoFocus
                    className="h-9 w-52 max-w-full rounded-lg border border-[#C9DCFF] bg-white px-3 text-[13.5px] text-[#0D1117] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15"
                  />
                  <button
                    type="submit"
                    disabled={savingName}
                    className="inline-flex h-9 items-center justify-center rounded-lg bg-[#1D63ED] px-3.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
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
                  {nameError && (
                    <p className="w-full text-[11.5px] font-medium text-[#DC2626]" role="alert">
                      {nameError}
                    </p>
                  )}
                </form>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                <p
                  className="text-[15.5px] font-bold tracking-[0.03em] text-[#334155] tabular-nums"
                  dir="ltr"
                >
                  {formatNumioNumber(user.numioNumber)}
                </p>
                <span className="hidden h-3 w-px bg-[#DCE2EA] sm:inline-block" aria-hidden="true" />
                <p
                  className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${
                    connected ? 'text-[#059669]' : 'text-[#64748B]'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      connected ? 'bg-[#10B981]' : 'animate-pulse bg-[#94A3B8]'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{connected ? 'متصل الآن' : 'جاري الاتصال...'}</span>
                </p>
              </div>
            </div>
          </div>

          {/* Direct Action Controls */}
          <div className="flex flex-wrap items-center gap-2 md:shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyNumber()}
              className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 text-[12.5px] font-semibold transition-all ${
                copiedNum
                  ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]'
                  : 'border-[#DCE2EA] bg-white text-[#0D1117] hover:border-[#C9DCFF] hover:bg-[#EFF4FF] hover:text-[#1D63ED]'
              }`}
            >
              {copiedNum ? (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>نُسخ</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>نسخ الرقم</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenQrModal}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#EFF4FF] px-3.5 text-[12.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DFE9FF]"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>رمز QR</span>
            </button>

            <button
              type="button"
              onClick={() => void handleShareNumber()}
              className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[12.5px] font-semibold text-[#0D1117] transition-colors hover:border-[#C9DCFF] hover:bg-[#F8FAFC]"
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>مشاركة</span>
            </button>
          </div>
        </div>
      </header>

      {/* Full-Width Flat Settings Sections */}
      <div className="w-full divide-y divide-[#EEF1F5]">
        <div className="w-full px-4 py-6 sm:px-8 lg:px-12">
          <SecuritySection
            token={token}
            user={user}
            onUserUpdated={onUserUpdated}
          />
        </div>

        <div className="w-full px-4 py-6 sm:px-8 lg:px-12 [&>section]:mt-0">
          <SoundSettingsSection />
        </div>

        {/* Footer Session Controls */}
        <div className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-6 sm:px-8 lg:px-12">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-[#F3D3CF] bg-[#FFF8F7] px-5 text-[13px] font-semibold text-[#DC2626] transition-colors hover:bg-[#FEECE9]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>تسجيل الخروج</span>
          </button>

          {user.isAdmin && onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>لوحة التحكم</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
