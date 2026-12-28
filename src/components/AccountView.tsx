import { useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  LogOut,
  QrCode,
  ScanLine,
  Share2,
  ShieldCheck,
} from 'lucide-react';
import { ApiUser } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { SoundSettingsSection } from './SoundSettingsSection';
import { SecuritySection } from './SecuritySection';
import { PrivacySection } from './PrivacySection';
import { AppearanceSection } from './AppearanceSection';
import { LanguageSection } from './LanguageSection';
import { VerifiedBadge } from './VerifiedBadge';
import { NumioLogo } from './NumioLogo';
import { UserAvatar } from './UserAvatar';
import { AvatarEditorModal } from './AvatarEditorModal';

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
  const { tx } = useLanguage();
  const [copiedNum, setCopiedNum] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);

  const handleCopyNumber = async () => {
    try {
      await navigator.clipboard.writeText(user.numioNumber);
      setCopiedNum(true);
      onNotify(tx('تم نسخ رقم Salmy', 'Salmy number copied'));
      window.setTimeout(() => setCopiedNum(false), 1600);
    } catch {
      onNotify(tx('تعذر نسخ الرقم', 'Could not copy number'));
    }
  };

  const handleShareNumber = async () => {
    const shareText = tx(
      `تواصل معي على Salmy عبر رقمي: ${user.numioNumber}`,
      `Reach me on Salmy using my number: ${user.numioNumber}`
    );
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: tx('رقمي على Salmy', 'My Salmy number'),
          text: shareText,
        });
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareText);
      onNotify(tx('تم نسخ رسالة مشاركة رقمك', 'Share message copied'));
    } catch {
      onNotify(tx('تعذر مشاركة الرقم', 'Could not share number'));
    }
  };

  const groups = splitNumioGroups(user.numioNumber);
  const trimmedName = user.displayName?.trim() || '';
  const showNamedIdentity = Boolean(
    user.isNamedAccount && trimmedName && trimmedName !== user.numioNumber
  );
  const avatarLabel = showNamedIdentity ? trimmedName.slice(0, 1).toUpperCase() : 'S';

  const accountKindLabel = showNamedIdentity
    ? tx('حساب رسمي بالاسم', 'Named account')
    : tx('رقم Salmy', 'Salmy number');

  const securityMetaLabel = user.totpEnabled
    ? tx('مصادقة ثنائية مفعّلة', '2FA enabled')
    : user.hasPassword
      ? tx('محمي بكلمة مرور', 'Password protected')
      : tx('بدون كلمة مرور', 'No password');

  return (
    <div className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24 dark:bg-[#0A0E17]">
      <div className="mx-auto w-full max-w-[1040px] px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
        {/* Clean Editorial Page Heading */}
        <header className="mb-5 flex flex-col gap-0.5 sm:mb-6">
          <h1 className="text-[20px] font-bold tracking-[-0.02em] text-[#0D1117] dark:text-[#F1F5F9] sm:text-[22px]">
            {tx('حسابي', 'My Account')}
          </h1>
          <p className="text-[12.5px] text-[#525D6A] dark:text-[#94A3B8]">
            {tx(
              'هويتك الرقمية وإعدادات التفضيلات والأمان والخصوصية',
              'Your digital identity, preferences, security, and privacy'
            )}
          </p>
        </header>

        {/* Two-Column Architectural Layout */}
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[310px_minmax(0,1fr)] lg:gap-6">
          {/* START RAIL: Sticky Identity Card */}
          <aside className="lg:sticky lg:top-6">
            <section
              aria-label={tx('بطاقة الهوية', 'Identity card')}
              className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.09] dark:bg-[#0F141F]"
            >
              {/* Identity Header */}
              <div className="p-5">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setAvatarModalOpen(true)}
                    aria-label={tx('تغيير صورة الملف الشخصي', 'Change profile photo')}
                    title={tx('تغيير صورة الملف الشخصي', 'Change profile photo')}
                    className="group relative shrink-0 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D63ED]"
                  >
                    <UserAvatar
                      token={token}
                      src={user.avatarUrl}
                      alt={user.displayName || user.numioNumber}
                      initials={avatarLabel}
                      sizeClass="h-14 w-14"
                      roundedClass="rounded-xl"
                      textClass="text-[22px]"
                      toneClass="bg-[#0D1117] text-white dark:bg-[#1D63ED]"
                    />
                    <span
                      className="absolute -bottom-1 -end-1 inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-[#1D63ED] text-white shadow-sm transition-transform group-hover:scale-105 dark:border-[#0F141F]"
                      aria-hidden="true"
                    >
                      <Camera className="h-3 w-3" />
                    </span>
                  </button>

                  {/* Live connection state (real WebSocket telemetry) */}
                  <div
                    className={`mt-1 inline-flex items-center gap-1.5 text-[11.5px] font-medium ${
                      connected
                        ? 'text-[#059669] dark:text-[#6EE7B7]'
                        : 'text-[#64748B] dark:text-[#94A3B8]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        connected ? 'bg-[#10B981]' : 'bg-[#94A3B8]'
                      }`}
                      aria-hidden="true"
                    />
                    <span>{connected ? tx('متصل الآن', 'Online') : tx('جاري الاتصال', 'Connecting')}</span>
                  </div>
                </div>

                {/* Primary Name / Number Hierarchy */}
                <div className="mt-4 min-w-0">
                  {showNamedIdentity ? (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h2 className="truncate text-[19px] font-bold leading-snug text-[#0D1117] dark:text-white">
                          {trimmedName}
                        </h2>
                        {user.isVerified && <VerifiedBadge size="sm" />}
                      </div>
                      <p
                        dir="ltr"
                        className="font-id mt-1 inline-flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium tracking-[0.04em] tabular-nums"
                      >
                        {groups ? (
                          <>
                            <span className="text-[#1D63ED] dark:text-[#60A5FA]">{groups[0]}</span>
                            <span className="h-3 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                            <span className="text-[#475569] dark:text-[#CBD5E1]">{groups[1]}</span>
                            <span className="h-3 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                            <span className="text-[#475569] dark:text-[#CBD5E1]">{groups[2]}</span>
                          </>
                        ) : (
                          <span className="text-[#1D63ED] dark:text-[#60A5FA]">{user.numioNumber}</span>
                        )}
                      </p>
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2
                        dir="ltr"
                        className="font-id inline-flex flex-wrap items-center gap-1.5 text-[21px] font-semibold tracking-[0.03em] tabular-nums"
                      >
                        {groups ? (
                          <>
                            <span className="text-[#1D63ED] dark:text-[#60A5FA]">{groups[0]}</span>
                            <span className="h-3.5 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                            <span className="text-[#0D1117] dark:text-white">{groups[1]}</span>
                            <span className="h-3.5 w-px bg-[#CBD5E1] dark:bg-white/20" aria-hidden="true" />
                            <span className="text-[#0D1117] dark:text-white">{groups[2]}</span>
                          </>
                        ) : (
                          <span className="text-[#1D63ED] dark:text-[#60A5FA]">{user.numioNumber}</span>
                        )}
                      </h2>
                      {user.isVerified && <VerifiedBadge size="sm" />}
                    </div>
                  )}

                  {/* Unboxed subtle metadata line */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                    <span>{accountKindLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>{securityMetaLabel}</span>
                  </div>
                </div>
              </div>

              {/* Direct Quick Actions */}
              <div className="space-y-2 border-t border-[#EEF1F5] p-4 dark:border-white/[0.07]">
                <button
                  type="button"
                  onClick={onOpenQrModal}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
                >
                  <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tx('عرض رمز QR', 'Show QR code')}</span>
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyNumber()}
                    className={`inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-[12px] font-medium transition-colors ${
                      copiedNum
                        ? 'border-[#10B981]/40 bg-[#ECFDF5] text-[#059669] dark:border-[#10B981]/35 dark:bg-[#10B981]/15 dark:text-[#6EE7B7]'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0D1117] hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {copiedNum ? (
                      <>
                        <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{tx('نُسخ', 'Copied')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{tx('نسخ الرقم', 'Copy')}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareNumber()}
                    className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-[12px] font-medium text-[#0D1117] transition-colors hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
                  >
                    <Share2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{tx('مشاركة', 'Share')}</span>
                  </button>
                </div>

                {onOpenGroupQrScanner && (
                  <button
                    type="button"
                    onClick={onOpenGroupQrScanner}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#EEF4FF] px-3 text-[12px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA] dark:hover:bg-[#1D63ED]/25"
                  >
                    <ScanLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{tx('مسح QR لمجموعة', 'Scan group QR')}</span>
                  </button>
                )}
              </div>

              {/* Desktop Account Actions inside Sticky Rail */}
              <div className="hidden flex-col gap-1 border-t border-[#EEF1F5] p-3 dark:border-white/[0.07] lg:flex">
                {user.isAdmin && onOpenAdmin && (
                  <button
                    type="button"
                    onClick={onOpenAdmin}
                    className="inline-flex h-9 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#0D1117] px-3 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1D63ED] dark:bg-white/[0.08] dark:text-white dark:hover:bg-[#1D63ED]"
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{tx('لوحة التحكم', 'Admin dashboard')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex h-9 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3 text-[12.5px] font-medium text-[#C0362C] transition-colors hover:bg-[#FFF5F4] dark:text-[#FCA5A5] dark:hover:bg-[#C0362C]/15"
                >
                  <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tx('تسجيل الخروج', 'Log out')}</span>
                </button>
              </div>
            </section>
          </aside>

          {/* MAIN COLUMN: Cleanly Grouped Settings Planes */}
          <div className="min-w-0 space-y-5">
            {/* Group 1: Preferences (Language + Appearance) */}
            <div>
              <h2 className="mb-2 px-1 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]">
                {tx('التفضيلات', 'Preferences')}
              </h2>
              <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.09] dark:bg-[#0F141F]">
                <LanguageSection onNotify={onNotify} />
                <AppearanceSection onNotify={onNotify} />
              </div>
            </div>

            {/* Group 2: Security */}
            <div>
              <h2 className="mb-2 px-1 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]">
                {tx('الأمان والحماية', 'Security')}
              </h2>
              <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.09] dark:bg-[#0F141F]">
                <SecuritySection
                  token={token}
                  user={user}
                  onUserUpdated={onUserUpdated}
                />
              </div>
            </div>

            {/* Group 3: Privacy */}
            <div>
              <h2 className="mb-2 px-1 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]">
                {tx('الخصوصية', 'Privacy')}
              </h2>
              <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.09] dark:bg-[#0F141F]">
                <PrivacySection
                  token={token}
                  user={user}
                  onUserUpdated={onUserUpdated}
                  onNotify={onNotify}
                />
              </div>
            </div>

            {/* Group 4: Notifications & Sounds */}
            <div>
              <h2 className="mb-2 px-1 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]">
                {tx('الإشعارات والأصوات', 'Notifications & sounds')}
              </h2>
              <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.09] dark:bg-[#0F141F]">
                <SoundSettingsSection />
              </div>
            </div>

            {/* Mobile Session Controls */}
            <div className="space-y-2 lg:hidden">
              {user.isAdmin && onOpenAdmin && (
                <button
                  type="button"
                  onClick={onOpenAdmin}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-[#0D1117] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1D63ED] dark:bg-white/[0.08] dark:hover:bg-[#1D63ED]"
                >
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tx('لوحة التحكم', 'Admin dashboard')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onLogout}
                className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl border border-[#EBC7C3] bg-white px-4 text-[13px] font-semibold text-[#C0362C] transition-colors hover:bg-[#FFF5F4] dark:border-[#C0362C]/35 dark:bg-[#0F141F] dark:text-[#FCA5A5] dark:hover:bg-[#C0362C]/15"
              >
                <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{tx('تسجيل الخروج', 'Log out')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Minimal Brand Footer */}
        <footer className="mt-8 flex flex-col items-center justify-center gap-1.5 border-t border-[#E4E8EE] pt-6 text-center dark:border-white/[0.07]">
          <div className="inline-flex items-center gap-2">
            <NumioLogo size="sm" showWordmark={false} />
            <div className="flex items-center gap-1.5 text-[13.5px] leading-none">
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
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
            {tx('رسائلك، بسرعة وببساطة', 'Your messages, fast and simple')}
          </p>
        </footer>
      </div>

      <AvatarEditorModal
        open={avatarModalOpen}
        token={token}
        user={user}
        initials={avatarLabel}
        onClose={() => setAvatarModalOpen(false)}
        onUserUpdated={onUserUpdated}
        onNotify={onNotify}
      />
    </div>
  );
}
