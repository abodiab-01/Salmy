import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Camera,
  Check,
  ChevronLeft,
  Copy,
  Eye,
  Globe,
  Lock,
  LogOut,
  Palette,
  QrCode,
  ScanLine,
  Share2,
  ShieldCheck,
} from 'lucide-react';
import { ApiUser, AvatarPrivacySetting, CallPrivacySetting } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { getThemeMode, subscribeThemeChange, ThemeMode } from '../lib/theme';
import { getSoundPreferences } from '../lib/sounds';
import { SoundSettingsSection } from './SoundSettingsSection';
import { SecuritySection } from './SecuritySection';
import { PrivacySection } from './PrivacySection';
import { AppearanceSection } from './AppearanceSection';
import { LanguageSection } from './LanguageSection';
import { VerifiedBadge } from './VerifiedBadge';
import { NumioLogo } from './NumioLogo';
import { UserAvatar } from './UserAvatar';
import { AvatarEditorModal } from './AvatarEditorModal';

type AccountSubPage =
  | 'root'
  | 'language'
  | 'appearance'
  | 'privacy'
  | 'password'
  | '2fa'
  | 'sounds';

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

interface MenuRowProps {
  icon: typeof Globe;
  iconBoxClass?: string;
  title: string;
  subtitle?: string;
  value?: string;
  valueClass?: string;
  danger?: boolean;
  onClick: () => void;
}

function AccountMenuRow({
  icon: Icon,
  iconBoxClass,
  title,
  subtitle,
  value,
  valueClass,
  danger = false,
  onClick,
}: MenuRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-[60px] w-full items-center justify-between gap-3 px-4 py-3.5 text-start transition-colors duration-150 sm:px-5 ${
        danger
          ? 'hover:bg-[#FFF5F4] dark:hover:bg-[#C0362C]/10'
          : 'hover:bg-[#F8FAFC] dark:hover:bg-white/[0.03]'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
            iconBoxClass ??
            (danger
              ? 'bg-[#FFF1F0] text-[#C0362C] dark:bg-[#C0362C]/15 dark:text-[#FCA5A5]'
              : 'bg-[#F1F5F9] text-[#0D1117] dark:bg-white/[0.07] dark:text-[#E2E8F0]')
          }`}
        >
          <Icon className="h-[17px] w-[17px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p
            className={`truncate text-[13.5px] font-semibold leading-snug ${
              danger
                ? 'text-[#C0362C] dark:text-[#FCA5A5]'
                : 'text-[#0D1117] dark:text-[#F1F5F9]'
            }`}
          >
            {title}
          </p>
          {subtitle && (
            <p className="mt-0.5 truncate text-[12px] text-[#64748B] dark:text-[#94A3B8]">
              {subtitle}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {value && (
          <span
            className={`max-w-[140px] truncate text-[12px] font-medium ${
              valueClass ?? 'text-[#64748B] dark:text-[#94A3B8]'
            }`}
          >
            {value}
          </span>
        )}
        <ChevronLeft
          className={`h-4 w-4 shrink-0 ltr:rotate-180 ${
            danger
              ? 'text-[#C0362C]/50 dark:text-[#FCA5A5]/50'
              : 'text-[#94A3B8] dark:text-[#64748B]'
          }`}
          aria-hidden="true"
        />
      </div>
    </button>
  );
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
  const { lang, tx } = useLanguage();
  const [activePage, setActivePage] = useState<AccountSubPage>('root');
  const [copiedNum, setCopiedNum] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getThemeMode());
  const [soundSummaryVersion, setSoundSummaryVersion] = useState(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return subscribeThemeChange((nextMode) => {
      setThemeMode(nextMode);
    });
  }, []);

  useEffect(() => {
    if (activePage === 'root') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !avatarModalOpen) {
        setActivePage('root');
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [activePage, avatarModalOpen]);

  const navigateTo = (page: AccountSubPage) => {
    setActivePage(page);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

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

  const themeLabel =
    themeMode === 'dark'
      ? tx('داكن', 'Dark')
      : themeMode === 'light'
        ? tx('فاتح', 'Light')
        : tx('النظام', 'System');

  const callPrivacy: CallPrivacySetting =
    user.whoCanCall === 'nobody' || user.whoCanCall === 'everyone'
      ? user.whoCanCall
      : 'contacts';
  const avatarPrivacy: AvatarPrivacySetting =
    user.whoCanSeeAvatar === 'nobody' || user.whoCanSeeAvatar === 'contacts'
      ? user.whoCanSeeAvatar
      : 'everyone';

  const privacyLabel = (val: CallPrivacySetting | AvatarPrivacySetting) => {
    if (val === 'nobody') return tx('لا أحد', 'Nobody');
    if (val === 'everyone') return tx('الجميع', 'Everyone');
    return tx('جهات اتصالي', 'Contacts');
  };

  const soundPrefs = getSoundPreferences();
  void soundSummaryVersion;
  const soundsSummary =
    soundPrefs.notificationsEnabled && soundPrefs.ringtoneEnabled
      ? tx('الكل مفعّل', 'All enabled')
      : !soundPrefs.notificationsEnabled && !soundPrefs.ringtoneEnabled
        ? tx('مكتومة', 'Muted')
        : soundPrefs.notificationsEnabled
          ? tx('الرسائل فقط', 'Messages only')
          : tx('المكالمات فقط', 'Calls only');

  // Dedicated Sub-page metadata
  const pageMeta: Record<
    Exclude<AccountSubPage, 'root'>,
    { title: string; subtitle: string }
  > = {
    language: {
      title: tx('اللغة', 'Language'),
      subtitle: tx('اختر لغة الواجهة واتجاه العرض', 'Choose app language and text direction'),
    },
    appearance: {
      title: tx('المظهر', 'Appearance'),
      subtitle: tx('اختر الوضع الفاتح أو الداكن أو التلقائي', 'Choose light, dark, or system theme'),
    },
    privacy: {
      title: tx('إعدادات الخصوصية', 'Privacy settings'),
      subtitle: tx(
        'التحكم في المكالمات الواردة ومن يرى صورتك الشخصية',
        'Control incoming calls and who sees your profile photo'
      ),
    },
    password: {
      title: user.hasPassword
        ? tx('تغيير كلمة المرور', 'Change password')
        : tx('تعيين كلمة مرور', 'Set password'),
      subtitle: tx(
        'احمِ حسابك بكلمة مرور قوية وفريدة',
        'Protect your account with a strong, unique password'
      ),
    },
    '2fa': {
      title: tx('المصادقة الثنائية (2FA)', 'Two-factor authentication'),
      subtitle: tx(
        'أضف طبقة أمان إضافية باستخدام تطبيق المصادقة',
        'Add an extra security layer using an authenticator app'
      ),
    },
    sounds: {
      title: tx('الإشعارات والأصوات', 'Notifications & sounds'),
      subtitle: tx(
        'تخصيص نغمات الرسائل والمكالمات الواردة',
        'Customize message notification and ringtone sounds'
      ),
    },
  };

  if (activePage !== 'root') {
    const meta = pageMeta[activePage];
    return (
      <div
        ref={scrollContainerRef}
        className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24 dark:bg-[#0A0E17]"
      >
        {/* Sticky Sub-page Header with Back Button */}
        <header className="sticky top-0 z-20 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0F141F]/95">
          <div className="mx-auto flex h-14 w-full max-w-[820px] items-center gap-2.5 px-3 sm:px-6">
            <button
              type="button"
              onClick={() => navigateTo('root')}
              aria-label={tx('العودة إلى حسابي', 'Back to My Account')}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
            >
              <ArrowRight className="h-[18px] w-[18px] ltr:rotate-180" aria-hidden="true" />
              <span className="hidden sm:inline">{tx('حسابي', 'Account')}</span>
            </button>

            <span className="h-4 w-px bg-[#E2E8F0] dark:bg-white/[0.1]" aria-hidden="true" />

            <h1 className="min-w-0 flex-1 truncate text-[15.5px] font-bold tracking-[-0.01em] text-[#0D1117] dark:text-white">
              {meta.title}
            </h1>
          </div>
        </header>

        {/* Sub-page Body */}
        <div className="mx-auto w-full max-w-[820px] px-4 py-5 sm:px-6 sm:py-7">
          <p className="mb-4 px-1 text-[12.5px] text-[#525D6A] dark:text-[#94A3B8]">
            {meta.subtitle}
          </p>

          <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.08] dark:bg-[#0F141F]">
            {activePage === 'language' && <LanguageSection onNotify={onNotify} />}
            {activePage === 'appearance' && <AppearanceSection onNotify={onNotify} />}
            {activePage === 'privacy' && (
              <PrivacySection
                token={token}
                user={user}
                onUserUpdated={onUserUpdated}
                onNotify={onNotify}
              />
            )}
            {activePage === 'password' && (
              <SecuritySection
                token={token}
                user={user}
                onUserUpdated={onUserUpdated}
                mode="password"
                onNotify={onNotify}
              />
            )}
            {activePage === '2fa' && (
              <SecuritySection
                token={token}
                user={user}
                onUserUpdated={onUserUpdated}
                mode="2fa"
                onNotify={onNotify}
              />
            )}
            {activePage === 'sounds' && (
              <div className="divide-y divide-[#EEF1F5] dark:divide-white/[0.07]">
                <SoundSettingsSection
                  standalone
                  onPrefsChanged={() => setSoundSummaryVersion((v) => v + 1)}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={scrollContainerRef}
      className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24 dark:bg-[#0A0E17]"
    >
      <div className="mx-auto w-full max-w-[820px] px-4 py-5 sm:px-6 sm:py-8">
        {/* Centered Profile Hero Card — Flagship Platform Layout */}
        <section
          aria-label={tx('ملفي الشخصي', 'My profile')}
          className="overflow-hidden rounded-3xl border border-[#E2E8F0] bg-white px-5 pb-6 pt-7 text-center dark:border-white/[0.08] dark:bg-[#0F141F] sm:px-8 sm:pb-7 sm:pt-9"
        >
          {/* Centered Circular Avatar with Camera Trigger */}
          <div className="flex flex-col items-center">
            <button
              type="button"
              onClick={() => setAvatarModalOpen(true)}
              aria-label={tx('تغيير صورة الملف الشخصي', 'Change profile photo')}
              title={tx('تغيير صورة الملف الشخصي', 'Change profile photo')}
              className="group relative inline-flex shrink-0 rounded-full p-1 ring-1 ring-[#E2E8F0] transition-all duration-150 hover:ring-[#1D63ED]/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D63ED] dark:ring-white/[0.12] dark:hover:ring-[#3B82FF]"
            >
              <UserAvatar
                token={token}
                src={user.avatarUrl}
                alt={user.displayName || user.numioNumber}
                initials={avatarLabel}
                sizeClass="h-24 w-24 sm:h-[104px] sm:w-[104px]"
                roundedClass="rounded-full"
                textClass="text-[36px] sm:text-[40px]"
                toneClass="bg-[#0D1117] text-white dark:bg-[#1D63ED]"
              />
              <span
                className="absolute bottom-1 end-1 inline-flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-[#1D63ED] text-white shadow-sm transition-transform duration-150 group-hover:scale-105 dark:border-[#0F141F]"
                aria-hidden="true"
              >
                <Camera className="h-3.5 w-3.5" />
              </span>
            </button>

            <button
              type="button"
              onClick={() => setAvatarModalOpen(true)}
              className="mt-2.5 text-[12px] font-medium text-[#1D63ED] transition-colors hover:text-[#1652C9] dark:text-[#60A5FA] dark:hover:text-[#93C5FD]"
            >
              {user.avatarUrl
                ? tx('تعديل الصورة الشخصية', 'Edit profile photo')
                : tx('إضافة صورة شخصية', 'Add profile photo')}
            </button>
          </div>

          {/* Centered Identity Name & Number */}
          <div className="mt-3.5 flex flex-col items-center">
            {showNamedIdentity ? (
              <>
                <div className="flex max-w-full items-center justify-center gap-1.5">
                  <h1 className="truncate text-[22px] font-bold leading-tight tracking-[-0.02em] text-[#0D1117] dark:text-white sm:text-[24px]">
                    {trimmedName}
                  </h1>
                  {user.isVerified && <VerifiedBadge size="sm" />}
                </div>
                <p
                  dir="ltr"
                  className="font-id mt-1.5 inline-flex items-center justify-center gap-1.5 text-[14px] font-medium tracking-[0.04em] tabular-nums"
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
              <div className="flex max-w-full items-center justify-center gap-1.5">
                <h1
                  dir="ltr"
                  className="font-id inline-flex items-center justify-center gap-2 text-[23px] font-semibold tracking-[0.03em] tabular-nums sm:text-[26px]"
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
                </h1>
                {user.isVerified && <VerifiedBadge size="sm" />}
              </div>
            )}

            {/* Quiet unboxed metadata line */}
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
              <span
                className={`font-medium ${
                  connected
                    ? 'text-[#059669] dark:text-[#6EE7B7]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                {connected ? tx('متصل الآن', 'Online') : tx('جاري الاتصال', 'Connecting')}
              </span>
              <span aria-hidden="true">·</span>
              <span>{accountKindLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{securityMetaLabel}</span>
            </div>
          </div>

          {/* Symmetrical Quick Actions Bar */}
          <div
            className={`mx-auto mt-6 grid max-w-[540px] gap-2 sm:gap-2.5 ${
              onOpenGroupQrScanner ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'
            }`}
          >
            <button
              type="button"
              onClick={onOpenQrModal}
              className="flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl bg-[#1D63ED] px-3 py-2.5 text-[12px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              <QrCode className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">{tx('رمز QR', 'QR code')}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyNumber()}
              className={`flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl border px-3 py-2.5 text-[12px] font-medium transition-colors duration-150 ${
                copiedNum
                  ? 'border-[#10B981]/40 bg-[#ECFDF5] text-[#059669] dark:border-[#10B981]/35 dark:bg-[#10B981]/15 dark:text-[#6EE7B7]'
                  : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0D1117] hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]'
              }`}
            >
              {copiedNum ? (
                <>
                  <Check className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span className="whitespace-nowrap">{tx('تم النسخ', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-[18px] w-[18px] shrink-0 text-[#475569] dark:text-[#CBD5E1]" aria-hidden="true" />
                  <span className="whitespace-nowrap">{tx('نسخ الرقم', 'Copy')}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleShareNumber()}
              className="flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-[12px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
            >
              <Share2 className="h-[18px] w-[18px] shrink-0 text-[#475569] dark:text-[#CBD5E1]" aria-hidden="true" />
              <span className="whitespace-nowrap">{tx('مشاركة', 'Share')}</span>
            </button>

            {onOpenGroupQrScanner && (
              <button
                type="button"
                onClick={onOpenGroupQrScanner}
                className="flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-[12px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#1D63ED]/40 hover:bg-[#EEF4FF] hover:text-[#1D63ED] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-[#1D63ED]/15 dark:hover:text-[#60A5FA]"
              >
                <ScanLine className="h-[18px] w-[18px] shrink-0 text-[#1D63ED] dark:text-[#60A5FA]" aria-hidden="true" />
                <span className="whitespace-nowrap">{tx('مسح QR', 'Scan QR')}</span>
              </button>
            )}
          </div>
        </section>

        {/* Clean Navigable Settings List Groups — Each Row Opens Its Own Page */}
        <div className="mt-6 space-y-5">
          {/* 1. Preferences */}
          <section aria-labelledby="group-preferences-heading">
            <h2
              id="group-preferences-heading"
              className="mb-2 px-2 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]"
            >
              {tx('التفضيلات', 'Preferences')}
            </h2>
            <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.08] dark:bg-[#0F141F]">
              <AccountMenuRow
                icon={Globe}
                title={tx('اللغة', 'Language')}
                subtitle={tx('لغة الواجهة واتجاه العرض', 'Interface language & direction')}
                value={lang === 'en' ? 'English' : 'العربية'}
                onClick={() => navigateTo('language')}
              />
              <AccountMenuRow
                icon={Palette}
                title={tx('المظهر', 'Appearance')}
                subtitle={tx('الوضع الفاتح أو الداكن أو النظام', 'Light, dark, or system mode')}
                value={themeLabel}
                onClick={() => navigateTo('appearance')}
              />
            </div>
          </section>

          {/* 2. Privacy & Security */}
          <section aria-labelledby="group-privacy-security-heading">
            <h2
              id="group-privacy-security-heading"
              className="mb-2 px-2 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]"
            >
              {tx('الخصوصية والأمان', 'Privacy & security')}
            </h2>
            <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.08] dark:bg-[#0F141F]">
              <AccountMenuRow
                icon={Eye}
                title={tx('إعدادات الخصوصية', 'Privacy settings')}
                subtitle={tx(
                  `المكالمات: ${privacyLabel(callPrivacy)} · الصورة: ${privacyLabel(avatarPrivacy)}`,
                  `Calls: ${privacyLabel(callPrivacy)} · Photo: ${privacyLabel(avatarPrivacy)}`
                )}
                onClick={() => navigateTo('privacy')}
              />
              <AccountMenuRow
                icon={Lock}
                iconBoxClass={
                  user.hasPassword
                    ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]'
                    : 'bg-[#F1F5F9] text-[#525D6A] dark:bg-white/[0.07] dark:text-[#94A3B8]'
                }
                title={
                  user.hasPassword
                    ? tx('تغيير كلمة المرور', 'Change password')
                    : tx('تعيين كلمة مرور', 'Set password')
                }
                subtitle={tx('إدارة كلمة مرور تسجيل الدخول', 'Manage your sign-in password')}
                value={user.hasPassword ? tx('مفعّلة', 'Active') : tx('غير معيّنة', 'Not set')}
                valueClass={
                  user.hasPassword
                    ? 'text-[#059669] dark:text-[#6EE7B7]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }
                onClick={() => navigateTo('password')}
              />
              <AccountMenuRow
                icon={ShieldCheck}
                iconBoxClass={
                  user.totpEnabled
                    ? 'bg-[#ECFDF5] text-[#059669] dark:bg-[#10B981]/15 dark:text-[#6EE7B7]'
                    : 'bg-[#F1F5F9] text-[#525D6A] dark:bg-white/[0.07] dark:text-[#94A3B8]'
                }
                title={tx('المصادقة الثنائية (2FA)', 'Two-factor authentication')}
                subtitle={tx('رمز تحقق عبر تطبيق المصادقة', 'Authenticator app verification code')}
                value={user.totpEnabled ? tx('مفعّلة', 'Enabled') : tx('غير مفعّلة', 'Disabled')}
                valueClass={
                  user.totpEnabled
                    ? 'text-[#059669] dark:text-[#6EE7B7]'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }
                onClick={() => navigateTo('2fa')}
              />
            </div>
          </section>

          {/* 3. Notifications & Sounds */}
          <section aria-labelledby="group-notifications-heading">
            <h2
              id="group-notifications-heading"
              className="mb-2 px-2 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]"
            >
              {tx('الإشعارات والأصوات', 'Notifications & sounds')}
            </h2>
            <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.08] dark:bg-[#0F141F]">
              <AccountMenuRow
                icon={Bell}
                title={tx('الإشعارات والأصوات', 'Notifications & sounds')}
                subtitle={tx('نغمات الرسائل والمكالمات الواردة', 'Message and incoming call tones')}
                value={soundsSummary}
                onClick={() => navigateTo('sounds')}
              />
            </div>
          </section>

          {/* 4. Account & Session */}
          <section aria-labelledby="group-account-heading">
            <h2
              id="group-account-heading"
              className="mb-2 px-2 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]"
            >
              {tx('الحساب والجلسة', 'Account & session')}
            </h2>
            <div className="divide-y divide-[#EEF1F5] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:divide-white/[0.07] dark:border-white/[0.08] dark:bg-[#0F141F]">
              {user.isAdmin && onOpenAdmin && (
                <AccountMenuRow
                  icon={ShieldCheck}
                  iconBoxClass="bg-[#0D1117] text-white dark:bg-[#1D63ED]"
                  title={tx('لوحة التحكم', 'Admin dashboard')}
                  subtitle={tx('إدارة المستخدمين والإعدادات العامة', 'Manage users and global settings')}
                  onClick={onOpenAdmin}
                />
              )}

              <AccountMenuRow
                icon={LogOut}
                title={tx('تسجيل الخروج', 'Log out')}
                subtitle={tx('إنهاء الجلسة الحالية على هذا الجهاز', 'Sign out from this device')}
                danger
                onClick={onLogout}
              />
            </div>
          </section>
        </div>

        {/* Minimal Brand Footer */}
        <footer className="mt-9 flex flex-col items-center justify-center gap-1.5 border-t border-[#E4E8EE] pt-6 text-center dark:border-white/[0.07]">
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
