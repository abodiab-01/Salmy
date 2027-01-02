import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Camera,
  Check,
  ChevronLeft,
  Clock,
  Copy,
  Eye,
  Globe,
  Headphones,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  Newspaper,
  Palette,
  Pencil,
  Plus,
  QrCode,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiError,
  ApiFeedMedia,
  ApiFeedPost,
  ApiUser,
  AvatarPrivacySetting,
  CallPrivacySetting,
  deleteFeedPost,
  fetchAttachmentBlob,
  fetchFeedPosts,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { getThemeMode, subscribeThemeChange, ThemeMode } from '../lib/theme';
import { getSoundPreferences } from '../lib/sounds';
import type { RealtimeSupportEvent } from '../lib/useRealtime';
import { SoundSettingsSection } from './SoundSettingsSection';
import { SecuritySection } from './SecuritySection';
import { PrivacySection } from './PrivacySection';
import { AppearanceSection } from './AppearanceSection';
import { LanguageSection } from './LanguageSection';
import { VerifiedBadge } from './VerifiedBadge';
import { NumioLogo } from './NumioLogo';
import { UserAvatar } from './UserAvatar';
import { AvatarEditorModal } from './AvatarEditorModal';
import { CreateFeedPostModal } from './CreateFeedPostModal';
import { SupportChatView } from './SupportChatView';

type AccountSubPage =
  | 'root'
  | 'settings'
  | 'language'
  | 'appearance'
  | 'privacy'
  | 'password'
  | '2fa'
  | 'sounds'
  | 'support';

interface AccountViewProps {
  token: string;
  user: ApiUser;
  connected: boolean;
  supportUnreadCount?: number;
  supportEvent?: { seq: number; event: RealtimeSupportEvent } | null;
  onSupportUnreadCleared?: () => void;
  onSupportOpenChange?: (open: boolean) => void;
  onActivity?: (payload: {
    category: 'navigation' | 'media' | 'feed' | 'account' | 'ui' | 'support';
    action: string;
    actionEn: string;
    detail?: string;
    level?: 'info' | 'action' | 'warn';
  }) => void;
  onUserUpdated: (user: ApiUser) => void;
  onOpenQrModal: () => void;
  onOpenAdmin?: () => void;
  onLogout: () => void;
  onNotify: (message: string) => void;
}

const myMediaBlobCache = new Map<string, string>();

function splitNumioGroups(num: string): [string, string, string] | null {
  const digits = num.replace(/\D/g, '');
  if (digits.length !== 11) return null;
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7, 11)];
}

function formatRemaining(expiresAtIso: string, nowMs: number, isEn: boolean): string {
  const diffMs = new Date(expiresAtIso).getTime() - nowMs;
  if (diffMs <= 0) return isEn ? 'Expired' : 'منتهي';
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin <= 1) return isEn ? 'Disappears in < 1m' : 'يختفي خلال أقل من دقيقة';
  if (totalMin < 60) return isEn ? `Disappears in ${totalMin}m` : `يختفي خلال ${totalMin} د`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    if (remMin > 0 && totalHours < 6) {
      return isEn
        ? `Disappears in ${totalHours}h ${remMin}m`
        : `يختفي خلال ${totalHours}س ${remMin}د`;
    }
    return isEn ? `Disappears in ${totalHours}h` : `يختفي خلال ${totalHours} س`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (remHours > 0 && days < 5) {
    return isEn ? `Disappears in ${days}d ${remHours}h` : `يختفي خلال ${days}ي ${remHours}س`;
  }
  return isEn ? `Disappears in ${days}d` : `يختفي خلال ${days} ي`;
}

function formatTimeAgo(createdAtIso: string, nowMs: number, isEn: boolean): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(createdAtIso).getTime()) / 1000));
  if (diffSec < 45) return isEn ? 'Just now' : 'الآن';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return isEn ? `${min}m ago` : `منذ ${min} د`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return isEn ? `${hrs}h ago` : `منذ ${hrs} س`;
  const days = Math.floor(hrs / 24);
  return isEn ? `${days}d ago` : `منذ ${days} ي`;
}

function AccountPostMedia({
  token,
  media,
  onPreviewImage,
}: {
  token: string;
  media: ApiFeedMedia;
  onPreviewImage: (url: string, alt: string) => void;
}) {
  const { tx } = useLanguage();
  const [objectUrl, setObjectUrl] = useState<string | null>(
    () => myMediaBlobCache.get(media.url) ?? null
  );
  const [loading, setLoading] = useState(() => !myMediaBlobCache.has(media.url));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cached = myMediaBlobCache.get(media.url);
    if (cached) {
      setObjectUrl(cached);
      setLoading(false);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    fetchAttachmentBlob(token, media.url)
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        myMediaBlobCache.set(media.url, url);
        setObjectUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, media.url]);

  if (loading) {
    return (
      <div className="flex h-44 w-full items-center justify-center rounded-xl bg-[#F1F5F9] dark:bg-white/[0.04]">
        <Loader2 className="h-5 w-5 animate-spin text-[#1D63ED] dark:text-[#60A5FA]" />
      </div>
    );
  }

  if (failed || !objectUrl) {
    return (
      <div className="flex h-24 w-full items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B] dark:border-white/10 dark:bg-white/[0.03] dark:text-[#94A3B8]">
        {tx('تعذر تحميل الوسائط.', 'Could not load media.')}
      </div>
    );
  }

  if (media.kind === 'video') {
    return (
      <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-black dark:border-white/10">
        <video src={objectUrl} controls playsInline preload="metadata" className="max-h-[380px] w-full object-contain" />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreviewImage(objectUrl, media.fileName || tx('صورة', 'Image'))}
      className="block w-full overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0B0F17] dark:border-white/10"
    >
      <img
        src={objectUrl}
        alt={media.fileName || tx('صورة المستجد', 'Update image')}
        loading="lazy"
        className="max-h-[380px] w-full object-contain transition-transform duration-200 hover:scale-[1.01]"
      />
    </button>
  );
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
  supportUnreadCount = 0,
  supportEvent = null,
  onSupportUnreadCleared,
  onSupportOpenChange,
  onActivity,
  onUserUpdated,
  onOpenQrModal,
  onOpenAdmin,
  onLogout,
  onNotify,
}: AccountViewProps) {
  const { lang, isEn, tx } = useLanguage();
  const [activePage, setActivePage] = useState<AccountSubPage>('root');
  const [supportBackTarget, setSupportBackTarget] = useState<'root' | 'settings'>('root');

  useEffect(() => {
    onSupportOpenChange?.(activePage === 'support');
    return () => {
      onSupportOpenChange?.(false);
    };
  }, [activePage, onSupportOpenChange]);
  const [copiedNum, setCopiedNum] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getThemeMode());
  const [soundSummaryVersion, setSoundSummaryVersion] = useState(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // My Updates (User's own feed posts)
  const [myPosts, setMyPosts] = useState<ApiFeedPost[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(true);
  const [postsError, setPostsError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [createPostOpen, setCreatePostOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<ApiFeedPost | null>(null);
  const [confirmDeletePostId, setConfirmDeletePostId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; alt: string } | null>(null);

  const prevAccountModalsRef = useRef({ avatar: false, createPost: false, editPost: false, preview: false });
  useEffect(() => {
    const prev = prevAccountModalsRef.current;
    if (prev.avatar !== avatarModalOpen) {
      onActivity?.({
        category: 'media',
        action: avatarModalOpen ? 'فتح محرر الصورة الشخصية' : 'إغلاق محرر الصورة الشخصية',
        actionEn: avatarModalOpen ? 'Opened avatar editor' : 'Closed avatar editor',
        level: 'info',
      });
    }
    if (prev.createPost !== createPostOpen) {
      onActivity?.({
        category: 'feed',
        action: createPostOpen ? 'فتح نافذة إنشاء منشور' : 'إغلاق نافذة إنشاء منشور',
        actionEn: createPostOpen ? 'Opened create post modal' : 'Closed create post modal',
        level: 'info',
      });
    }
    const hasEdit = Boolean(editingPost);
    if (prev.editPost !== hasEdit) {
      onActivity?.({
        category: 'feed',
        action: hasEdit ? 'فتح نافذة تعديل منشور' : 'إغلاق نافذة تعديل منشور',
        actionEn: hasEdit ? 'Opened edit post modal' : 'Closed edit post modal',
        level: 'info',
      });
    }
    const hasPrev = Boolean(previewImage);
    if (prev.preview !== hasPrev) {
      onActivity?.({
        category: 'media',
        action: hasPrev ? 'معاينة صورة منشور' : 'إغلاق معاينة صورة',
        actionEn: hasPrev ? 'Previewed post image' : 'Closed image preview',
        level: 'info',
      });
    }
    prevAccountModalsRef.current = {
      avatar: avatarModalOpen,
      createPost: createPostOpen,
      editPost: hasEdit,
      preview: hasPrev,
    };
  }, [avatarModalOpen, createPostOpen, editingPost, previewImage, onActivity]);

  useEffect(() => {
    return subscribeThemeChange((nextMode) => {
      setThemeMode(nextMode);
    });
  }, []);

  const loadMyPosts = useCallback(async () => {
    setLoadingPosts(true);
    setPostsError('');
    try {
      const list = await fetchFeedPosts(token, undefined, 50, { mine: true });
      setMyPosts(list);
      setNowMs(Date.now());
    } catch (err) {
      setPostsError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحميل مستجداتك حالياً.', 'Could not load your updates right now.')
      );
    } finally {
      setLoadingPosts(false);
    }
  }, [token, tx]);

  useEffect(() => {
    void loadMyPosts();
  }, [loadMyPosts]);

  // Live expiry tick every 10s so expired posts disappear automatically
  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setMyPosts((prev) => {
        const next = prev.filter((p) => new Date(p.expiresAt).getTime() > now);
        return next.length === prev.length ? prev : next;
      });
    }, 10_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (activePage === 'root') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !avatarModalOpen && !createPostOpen && !editingPost && !previewImage) {
        setActivePage((prev) =>
          prev === 'settings' ? 'root' : prev === 'support' ? supportBackTarget : 'settings'
        );
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [activePage, avatarModalOpen, createPostOpen, editingPost, previewImage, supportBackTarget]);

  const navigateTo = (page: AccountSubPage) => {
    const labels: Record<AccountSubPage, { ar: string; en: string }> = {
      root: { ar: 'صفحة حسابي الرئيسية', en: 'Account root' },
      settings: { ar: 'إعدادات الحساب', en: 'Account settings' },
      language: { ar: 'إعدادات اللغة', en: 'Language settings' },
      appearance: { ar: 'إعدادات المظهر', en: 'Appearance settings' },
      privacy: { ar: 'إعدادات الخصوصية', en: 'Privacy settings' },
      password: { ar: 'إعدادات كلمة المرور', en: 'Password settings' },
      '2fa': { ar: 'المصادقة الثنائية (2FA)', en: 'Two-factor authentication' },
      sounds: { ar: 'إعدادات الصوت والتنبيهات', en: 'Sound settings' },
      support: { ar: 'الدعم الفني', en: 'Support chat' },
    };
    const next = labels[page];
    onActivity?.({
      category: page === 'support' ? 'support' : 'account',
      action: `الانتقال إلى ${next.ar}`,
      actionEn: `Opened ${next.en}`,
      level: 'info',
    });
    setActivePage(page);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  };

  const handleCopyNumber = async () => {
    try {
      await navigator.clipboard.writeText(user.numioNumber);
      setCopiedNum(true);
      onActivity?.({
        category: 'account',
        action: 'نسخ رقم الحساب الشخصي',
        actionEn: 'Copied account number',
        level: 'info',
      });
      onNotify(tx('تم نسخ رقم Salmy', 'Salmy number copied'));
      window.setTimeout(() => setCopiedNum(false), 1600);
    } catch {
      onNotify(tx('تعذر نسخ الرقم', 'Could not copy number'));
    }
  };

  const handleDeletePost = async (postId: string) => {
    const snapshot = myPosts;
    setConfirmDeletePostId(null);
    setMyPosts((prev) => prev.filter((p) => p.id !== postId));
    try {
      await deleteFeedPost(token, postId);
      onNotify(tx('تم حذف المستجد.', 'Update deleted.'));
    } catch (err) {
      setMyPosts(snapshot);
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف المستجد.', 'Could not delete update.')
      );
    }
  };

  const visibleMyPosts = useMemo(
    () => myPosts.filter((p) => new Date(p.expiresAt).getTime() > nowMs),
    [myPosts, nowMs]
  );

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
    (user.whoCanSeeAvatar as string) === 'nobody' || user.whoCanSeeAvatar === 'contacts'
      ? 'contacts'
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

  // Dedicated Settings Hub Page (opened via "الإعدادات" button on Account root)
  if (activePage === 'settings') {
    return (
      <div
        ref={scrollContainerRef}
        className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24 dark:bg-[#0A0E17]"
      >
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
              {tx('الإعدادات', 'Settings')}
            </h1>
          </div>
        </header>

        <div className="mx-auto w-full max-w-[820px] space-y-5 px-4 py-5 sm:px-6 sm:py-7">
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
                  `الاتصال، آخر ظهور، الكتابة، المستجدات · المكالمات: ${privacyLabel(callPrivacy)} · الصورة: ${privacyLabel(avatarPrivacy)}`,
                  `Online, last seen, typing, updates · Calls: ${privacyLabel(callPrivacy)} · Photo: ${privacyLabel(avatarPrivacy)}`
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

          {/* 3.5. Help & Live Support */}
          <section aria-labelledby="group-support-heading">
            <h2
              id="group-support-heading"
              className="mb-2 px-2 text-[12px] font-semibold text-[#525D6A] dark:text-[#94A3B8]"
            >
              {tx('المساعدة والدعم', 'Help & support')}
            </h2>
            <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.08] dark:bg-[#0F141F]">
              <AccountMenuRow
                icon={Headphones}
                iconBoxClass="bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]"
                title={tx('الدعم الفني المباشر', 'Live support chat')}
                subtitle={tx('تواصل مباشر مع فريق الدعم داخل التطبيق', 'Direct chat with the support team')}
                value={
                  supportUnreadCount > 0
                    ? tx(`${supportUnreadCount} جديد`, `${supportUnreadCount} new`)
                    : undefined
                }
                valueClass="text-[#1D63ED] dark:text-[#60A5FA] font-semibold"
                onClick={() => {
                  setSupportBackTarget('settings');
                  navigateTo('support');
                }}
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

          {/* Minimal Brand Footer */}
          <footer className="flex flex-col items-center justify-center gap-1.5 border-t border-[#E4E8EE] pt-6 text-center dark:border-white/[0.07]">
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
                <span className="font-semibold text-[#0D1117] dark:text-[#F1F5F9]">سالمي</span>
              </div>
            </div>
            <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
              {tx('رسائلك، بسرعة وببساطة', 'Your messages, fast and simple')}
            </p>
          </footer>
        </div>
      </div>
    );
  }

  // Live Support Chat Full Page
  if (activePage === 'support') {
    return (
      <SupportChatView
        token={token}
        incomingEvent={supportEvent}
        onBack={() => navigateTo(supportBackTarget)}
        onUnreadCleared={onSupportUnreadCleared}
        onNotify={onNotify}
      />
    );
  }

  // Dedicated Individual Setting Detail Page
  const pageMeta: Record<
    Exclude<AccountSubPage, 'root' | 'settings' | 'support'>,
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
        'التحكم في حالات الاتصال وآخر ظهور والكتابة والمستجدات والمكالمات والصورة الشخصية',
        'Control online status, last seen, typing, updates, calls, and profile photo'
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
        <header className="sticky top-0 z-20 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md dark:border-white/[0.08] dark:bg-[#0F141F]/95">
          <div className="mx-auto flex h-14 w-full max-w-[820px] items-center gap-2.5 px-3 sm:px-6">
            <button
              type="button"
              onClick={() => navigateTo('settings')}
              aria-label={tx('العودة إلى الإعدادات', 'Back to Settings')}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F1F5F9] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
            >
              <ArrowRight className="h-[18px] w-[18px] ltr:rotate-180" aria-hidden="true" />
              <span className="hidden sm:inline">{tx('الإعدادات', 'Settings')}</span>
            </button>

            <span className="h-4 w-px bg-[#E2E8F0] dark:bg-white/[0.1]" aria-hidden="true" />

            <h1 className="min-w-0 flex-1 truncate text-[15.5px] font-bold tracking-[-0.01em] text-[#0D1117] dark:text-white">
              {meta.title}
            </h1>
          </div>
        </header>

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

  // Root Account View: Profile Hero Card + Quick Actions (incl. Settings button) + My Updates
  return (
    <div
      ref={scrollContainerRef}
      className="h-full w-full overflow-y-auto bg-[#F4F5F7] pb-24 dark:bg-[#0A0E17]"
    >
      <div className="mx-auto w-full max-w-[820px] px-4 py-5 sm:px-6 sm:py-8">
        {/* Centered Profile Hero Card */}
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

          {/* Symmetrical Quick Actions Bar (QR, Copy, Settings -> separate page) */}
          <div className="mx-auto mt-6 grid max-w-[460px] grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={onOpenQrModal}
              className="flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl bg-[#1D63ED] px-2.5 py-2.5 text-[12px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              <QrCode className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">{tx('رمز QR', 'QR code')}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyNumber()}
              className={`flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl border px-2.5 py-2.5 text-[12px] font-medium transition-colors duration-150 ${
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
                  <Copy
                    className="h-[18px] w-[18px] shrink-0 text-[#475569] dark:text-[#CBD5E1]"
                    aria-hidden="true"
                  />
                  <span className="whitespace-nowrap">{tx('نسخ الرقم', 'Copy')}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => navigateTo('settings')}
              className="flex min-h-[60px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2.5 text-[12px] font-semibold text-[#0D1117] transition-colors duration-150 hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
            >
              <Settings
                className="h-[18px] w-[18px] shrink-0 text-[#475569] dark:text-[#CBD5E1]"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">{tx('الإعدادات', 'Settings')}</span>
            </button>
          </div>
        </section>

        {/* Direct Live Support Chat entry card */}
        <section className="mt-4">
          <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.08] dark:bg-[#0F141F]">
            <AccountMenuRow
              icon={Headphones}
              iconBoxClass="bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]"
              title={tx('الدعم الفني المباشر', 'Live support')}
              subtitle={tx('تواصل مباشر مع فريق دعم Salmy', 'Chat directly with Salmy support')}
              value={
                supportUnreadCount > 0
                  ? tx(`${supportUnreadCount} جديد`, `${supportUnreadCount} new`)
                  : undefined
              }
              valueClass="text-[#1D63ED] dark:text-[#60A5FA] font-semibold"
              onClick={() => {
                setSupportBackTarget('root');
                navigateTo('support');
              }}
            />
          </div>
        </section>

        {/* User's Own Updates (مستجداتي) with Edit & Delete */}
        <section aria-labelledby="my-updates-heading" className="mt-6">
          <div className="mb-3 flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <Newspaper className="h-4 w-4 text-[#1D63ED] dark:text-[#60A5FA]" aria-hidden="true" />
              <h2
                id="my-updates-heading"
                className="text-[14.5px] font-bold text-[#0D1117] dark:text-white"
              >
                {tx('مستجداتي', 'My updates')}
              </h2>
              {!loadingPosts && (
                <span className="rounded-md bg-[#E2E8F0]/70 px-1.5 py-0.5 text-[11px] font-semibold text-[#475569] tabular-nums dark:bg-white/[0.08] dark:text-[#CBD5E1]">
                  {visibleMyPosts.length}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setCreatePostOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#1D63ED] px-3 text-[12px] font-semibold text-white transition-colors hover:bg-[#1755CF]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tx('نشر مستجد', 'New update')}</span>
            </button>
          </div>

          {postsError && (
            <div
              className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-3 text-[12.5px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
              role="alert"
            >
              <span>{postsError}</span>
              <button
                type="button"
                onClick={() => void loadMyPosts()}
                className="shrink-0 rounded-lg bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#DC2626] shadow-xs hover:bg-[#FEE2E2] dark:bg-white/10 dark:text-red-200"
              >
                {tx('إعادة المحاولة', 'Retry')}
              </button>
            </div>
          )}

          {loadingPosts ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E2E8F0] bg-white py-14 text-[#64748B] dark:border-white/[0.08] dark:bg-[#0F141F] dark:text-[#94A3B8]">
              <Loader2 className="h-6 w-6 animate-spin text-[#1D63ED] dark:text-[#60A5FA]" />
              <p className="mt-2.5 text-[12.5px]">{tx('جاري تحميل مستجداتك...', 'Loading your updates...')}</p>
            </div>
          ) : visibleMyPosts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#CBD5E1] bg-white/80 px-5 py-12 text-center dark:border-white/15 dark:bg-[#0F141F]/60">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EFF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]">
                <Newspaper className="h-6 w-6" aria-hidden="true" />
              </div>
              <p className="mt-3 text-[14px] font-bold text-[#0D1117] dark:text-white">
                {tx('لا توجد مستجدات نشطة حالياً', 'No active updates yet')}
              </p>
              <p className="mt-1 max-w-[300px] text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                {tx(
                  'شارك نصاً أو صورة أو فيديو لمدة محددة وستظهر هنا مع إمكانية التعديل أو الحذف.',
                  'Share text, a photo, or a video with a timer and manage it right here.'
                )}
              </p>
              <button
                type="button"
                onClick={() => setCreatePostOpen(true)}
                className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1755CF]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{tx('انشر أول مستجد', 'Publish first update')}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleMyPosts.map((post) => {
                const msLeft = new Date(post.expiresAt).getTime() - nowMs;
                const urgent = msLeft > 0 && msLeft <= 10 * 60_000;
                const topEmojis = Object.entries(post.reactionCounts)
                  .filter(([, count]) => count > 0)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 3);

                return (
                  <article
                    key={post.id}
                    className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white dark:border-white/[0.08] dark:bg-[#0F141F]"
                  >
                    {/* Header with timing & Edit/Delete actions */}
                    <div className="flex items-start justify-between gap-3 px-4 pb-2.5 pt-3.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                          <span>{formatTimeAgo(post.createdAt, nowMs, isEn)}</span>
                          <span>•</span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              urgent
                                ? 'text-[#DC2626] dark:text-red-400'
                                : 'text-[#1D63ED] dark:text-[#60A5FA]'
                            }`}
                          >
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            <span>{formatRemaining(post.expiresAt, nowMs, isEn)}</span>
                          </span>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {confirmDeletePostId === post.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeletePost(post.id)}
                              className="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B91C1C]"
                            >
                              {tx('تأكيد الحذف', 'Delete')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePostId(null)}
                              className="rounded-lg bg-[#F1F5F9] px-2 py-1 text-[11px] font-medium text-[#475569] hover:bg-[#E2E8F0] dark:bg-white/10 dark:text-[#CBD5E1]"
                            >
                              {tx('إلغاء', 'Cancel')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingPost(post)}
                              aria-label={tx('تعديل المستجد', 'Edit update')}
                              title={tx('تعديل المستجد', 'Edit update')}
                              className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-[11.5px] font-medium text-[#475569] transition-colors hover:border-[#BFD3FA] hover:bg-[#EFF4FF] hover:text-[#1D63ED] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:bg-[#1D63ED]/15 dark:hover:text-[#60A5FA]"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{tx('تعديل', 'Edit')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePostId(post.id)}
                              aria-label={tx('حذف المستجد', 'Delete update')}
                              title={tx('حذف المستجد', 'Delete update')}
                              className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 text-[11.5px] font-medium text-[#64748B] transition-colors hover:border-[#F3D3CF] hover:bg-[#FFF5F4] hover:text-[#DC2626] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#94A3B8] dark:hover:bg-red-500/10 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{tx('حذف', 'Delete')}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Text & Media */}
                    <div className="space-y-3 px-4 pb-3.5">
                      {post.text && (
                        <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[#0D1117] dark:text-[#F1F5F9]">
                          {post.text}
                        </p>
                      )}
                      {post.media && (
                        <AccountPostMedia
                          token={token}
                          media={post.media}
                          onPreviewImage={(url, alt) => setPreviewImage({ url, alt })}
                        />
                      )}
                    </div>

                    {/* Quiet engagement summary */}
                    {(post.totalReactions > 0 || post.commentsCount > 0) && (
                      <div className="flex items-center gap-4 border-t border-[#EEF1F5] px-4 py-2 text-[11.5px] text-[#64748B] dark:border-white/[0.06] dark:text-[#94A3B8]">
                        {post.totalReactions > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <span>{topEmojis.map(([emoji]) => emoji).join('')}</span>
                            <span className="tabular-nums">{post.totalReactions}</span>
                          </span>
                        )}
                        {post.commentsCount > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span className="tabular-nums">{post.commentsCount}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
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

      <CreateFeedPostModal
        isOpen={createPostOpen || Boolean(editingPost)}
        token={token}
        editingPost={editingPost}
        onClose={() => {
          setCreatePostOpen(false);
          setEditingPost(null);
        }}
        onPostCreated={(newPost) => {
          setMyPosts((prev) => [newPost, ...prev.filter((p) => p.id !== newPost.id)]);
          setNowMs(Date.now());
          onNotify(tx('تم نشر المستجد بنجاح.', 'Update published successfully.'));
        }}
        onPostUpdated={(updatedPost) => {
          setMyPosts((prev) => prev.map((p) => (p.id === updatedPost.id ? updatedPost : p)));
          setNowMs(Date.now());
          onNotify(tx('تم تحديث المستجد بنجاح.', 'Update saved successfully.'));
        }}
      />

      {previewImage && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-4"
          onClick={() => setPreviewImage(null)}
        >
          <button
            type="button"
            onClick={() => setPreviewImage(null)}
            aria-label={tx('إغلاق', 'Close')}
            className="absolute top-4 end-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
          <img
            src={previewImage.url}
            alt={previewImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[92vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
