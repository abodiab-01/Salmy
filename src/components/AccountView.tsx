import { useState } from 'react';
import {
  Check,
  Copy,
  LogOut,
  QrCode,
  ScanLine,
  Share2,
  ShieldCheck,
} from 'lucide-react';
import { ApiUser } from '../lib/api';
import { SoundSettingsSection } from './SoundSettingsSection';
import { SecuritySection } from './SecuritySection';
import { PrivacySection } from './PrivacySection';
import { AppearanceSection } from './AppearanceSection';
import { VerifiedBadge } from './VerifiedBadge';
import { NumioLogo } from './NumioLogo';

interface AccountViewProps {
  token: string;
  user: ApiUser;
  connected: boolean;
  onUserUpdated: (user: ApiUser) => void;
  onOpenQrModal: () => void;
  onOpenGroupQrScanner?: () => void;
  onOpenAdmin?: () => void;
  onLogout: () => void;
  onNotify: (message: string) => void;
}

function splitNumioGroups(num: string): [string, string, string] | null {
  const digits = num.replace(/\D/g, '');
  if (digits.length !== 11) return null;
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7, 11)];
}

export function AccountView({
  token,
  user,
  connected,
  onUserUpdated,
  onOpenQrModal,
  onOpenGroupQrScanner,
  onOpenAdmin,
  onLogout,
  onNotify,
}: AccountViewProps) {
  const [copiedNum, setCopiedNum] = useState(false);

  const handleCopyNumber = async () => {
    try {
      await navigator.clipboard.writeText(user.numioNumber);
      setCopiedNum(true);
      onNotify('تم نسخ رقم Salmy');
      window.setTimeout(() => setCopiedNum(false), 1600);
    } catch {
      onNotify('تعذر نسخ الرقم');
    }
  };

  const handleShareNumber = async () => {
    const shareText = `تواصل معي على Salmy عبر رقمي: ${user.numioNumber}`;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'رقمي على Salmy',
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

  const groups = splitNumioGroups(user.numioNumber);

  return (
    <div className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24">
      {/* Unified Identity Banner */}
      <header className="numio-unified-bar relative w-full overflow-hidden border-b">
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-l from-transparent via-[#1D63ED]/40 to-transparent"
          aria-hidden="true"
        />

        <div className="relative flex w-full flex-col gap-6 px-4 py-7 sm:px-8 sm:py-9 md:flex-row md:items-center md:justify-between lg:px-12">
          {/* Monogram, Fixed Laser-Etched Numio Number & Live Connection */}
          <div className="flex min-w-0 items-center gap-4">
            <div className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#1D63ED] text-[22px] font-bold text-white shadow-[0_8px_22px_-8px_rgba(29,99,237,0.55)] sm:h-16 sm:w-16 sm:text-[24px]">
              S
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-white dark:border-[#0F141F] ${
                  connected ? 'bg-[#10B981]' : 'bg-[#64748B]'
                }`}
                aria-hidden="true"
              />
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-[11.5px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                رقم هويتك في Salmy
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h2
                  dir="ltr"
                  className="font-id flex flex-wrap items-center justify-end gap-2 text-[22px] font-semibold tracking-[0.05em] sm:text-[27px] md:justify-end"
                >
                  {groups ? (
                    <>
                      <span className="text-[#1D63ED] dark:text-[#60A5FA]">{groups[0]}</span>
                      <span className="h-4 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                      <span className="text-[#0D1117] dark:text-white">{groups[1]}</span>
                      <span className="h-4 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                      <span className="text-[#0D1117] dark:text-white">{groups[2]}</span>
                    </>
                  ) : (
                    <span className="text-[#1D63ED] dark:text-[#60A5FA]">{user.numioNumber}</span>
                  )}
                </h2>
                {user.isVerified && <VerifiedBadge size="md" />}
              </div>

              <p
                className={`mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-medium ${
                  connected
                    ? 'text-[#059669] dark:text-[#6EE7B7]'
                    : 'text-[#64748B] dark:text-white/60'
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

          {/* Direct Action Controls */}
          <div className="flex flex-wrap items-center gap-2 md:shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyNumber()}
              className={`inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 text-[12.5px] font-medium transition-colors ${
                copiedNum
                  ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#059669] dark:text-[#6EE7B7]'
                  : 'border-[#DCE0E7] bg-[#F4F6FA] text-[#0D1117] hover:border-[#1D63ED]/40 hover:bg-[#EEF4FF] dark:border-white/15 dark:bg-white/[0.06] dark:text-white dark:hover:bg-white/[0.12]'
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
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>رمز QR</span>
            </button>

            {onOpenGroupQrScanner && (
              <button
                type="button"
                onClick={onOpenGroupQrScanner}
                className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DCE6FA] bg-[#EFF4FF] px-4 text-[12.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] dark:border-[#1D63ED]/35 dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]"
              >
                <ScanLine className="h-4 w-4" aria-hidden="true" />
                <span>عرض مجموعة بواسطة QR</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleShareNumber()}
              className="inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DCE0E7] bg-[#F4F6FA] px-4 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EEF4FF] dark:border-white/15 dark:bg-white/[0.06] dark:text-white dark:hover:bg-white/[0.12]"
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>مشاركة</span>
            </button>
          </div>
        </div>
      </header>

      {/* Architectural Hairline Settings Planes */}
      <div className="w-full divide-y divide-[#DCE0E7] bg-white">
        <div className="w-full px-4 py-6 sm:px-8 lg:px-12">
          <SecuritySection
            token={token}
            user={user}
            onUserUpdated={onUserUpdated}
          />
        </div>

        <div className="w-full px-4 py-6 sm:px-8 lg:px-12">
          <PrivacySection
            token={token}
            user={user}
            onUserUpdated={onUserUpdated}
            onNotify={onNotify}
          />
        </div>

        <div className="w-full px-4 py-6 sm:px-8 lg:px-12 [&>section]:mt-0">
          <AppearanceSection onNotify={onNotify} />
        </div>

        <div className="w-full px-4 py-6 sm:px-8 lg:px-12 [&>section]:mt-0">
          <SoundSettingsSection />
        </div>

        {/* Footer Session Controls */}
        <div className="flex w-full flex-wrap items-center justify-between gap-3 bg-[#F4F5F7] px-4 py-6 sm:px-8 lg:px-12">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#EBC7C3] bg-white px-5 text-[13px] font-semibold text-[#C0362C] transition-colors hover:bg-[#FFF5F4]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>تسجيل الخروج</span>
          </button>

          {user.isAdmin && onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#080B12] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1D63ED]"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>لوحة التحكم</span>
            </button>
          )}
        </div>

        {/* Minimal Brand Footer */}
        <footer className="flex w-full flex-col items-center justify-center gap-2 bg-[#F4F5F7] px-4 py-8 text-center sm:px-8 lg:px-12">
          <div className="inline-flex items-center gap-2.5">
            <NumioLogo size="sm" showWordmark={false} />
            <div className="flex items-center gap-1.5 text-[15px] leading-none">
              <span
                dir="ltr"
                className="font-brand font-bold tracking-[-0.04em] text-[#0D1117] dark:text-[#F1F5F9]"
              >
                Salmy
              </span>
              <span className="text-[#94A3B8] dark:text-[#64748B]" aria-hidden="true">
                -
              </span>
              <span className="font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                سالمي
              </span>
            </div>
          </div>
          <p className="text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
            رسائلك، بسرعة وببساطة
          </p>
        </footer>
      </div>
    </div>
  );
}
