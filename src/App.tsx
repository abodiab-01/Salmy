import { useEffect, useState } from 'react';
import { ArrowUpLeft, Smartphone, Wrench } from 'lucide-react';
import { AdminDashboard, AdminTab } from './components/AdminDashboard';
import { AuthModal, AuthMode, AuthSessionResult } from './components/AuthModal';
import { InfoModal } from './components/InfoModal';
import { NumioAppShell } from './components/NumioAppShell';
import { NumioLogo } from './components/NumioLogo';
import {
  HERO_MONOLITH_IMAGE,
  InfoModalType,
  LIFESTYLE_IMAGE,
} from './data/numioData';
import {
  ApiUser,
  SiteConfig,
  fetchSiteConfig,
  logoutWithApi,
  restoreSession,
  setAdminPortalToken,
  subscribeAuthInvalidated,
} from './lib/api';
import { clearAttachmentBlobCache } from './components/MessageAttachment';
import { clearUserAvatarCache } from './components/UserAvatar';
import { useLanguage } from './lib/i18n';

const NUMBER_SEGMENTS = [
  {
    id: 'prefix',
    digits: '011',
    label: 'البادئة الرقمية',
    labelEn: 'Network prefix',
    detail: 'تميّز شبكة Salmy وتمنحك هوية منظّمة بدلاً من كشف رقم هاتفك الشخصي.',
    detailEn: 'Identifies the Salmy network and gives you a structured ID instead of exposing your personal phone number.',
  },
  {
    id: 'routing',
    digits: '8826',
    label: 'معرّف التوجيه',
    labelEn: 'Routing ID',
    detail: 'يوصل رسائلك ومكالماتك الصوتية والمرئية مباشرة إلى أجهزتك المتصلة لحظياً.',
    detailEn: 'Routes your messages and voice/video calls straight to your connected devices in real time.',
  },
  {
    id: 'signature',
    digits: '5411',
    label: 'البصمة الفريدة',
    labelEn: 'Unique signature',
    detail: 'يضمن فرادة رقمك بالكامل ويسمح بإضافتك فوراً عبر مسح رمز QR أو لوحة الأرقام.',
    detailEn: 'Guarantees your number is unique and lets others add you instantly via QR scan or dialpad.',
  },
] as const;

const SECURITY_LINES = [
  {
    title: 'كلمة مرور اختيارية',
    titleEn: 'Optional password',
    meta: 'أضفها أثناء التسجيل أو لاحقاً من حسابك',
    metaEn: 'Add it during signup or later from your account',
  },
  {
    title: 'تحقق ثنائي TOTP',
    titleEn: 'TOTP two-factor auth',
    meta: 'حماية إضافية متوافقة مع تطبيقات المصادقة',
    metaEn: 'Extra protection compatible with authenticator apps',
  },
  {
    title: 'حظر وتحكم فوري',
    titleEn: 'Instant block & control',
    meta: 'إدارة كاملة لمن يستطيع مراسلتك أو الاتصال بك',
    metaEn: 'Full control over who can message or call you',
  },
];

const COMPARISON_ROWS = [
  {
    label: 'الهوية',
    labelEn: 'Identity',
    value: 'رقم Salmy من 11 رقماً بدون شريحة SIM',
    valueEn: '11-digit Salmy number with no SIM card',
  },
  {
    label: 'البداية',
    labelEn: 'Fresh start',
    value: 'حساب فارغ تماماً بلا محادثات تجريبية أو إعلانات',
    valueEn: 'A clean account with no demo chats or ads',
  },
  {
    label: 'الوصول',
    labelEn: 'Access',
    value: 'الويب · الهاتف · سطح المكتب بمزامنة مباشرة',
    valueEn: 'Web · Mobile · Desktop with live sync',
  },
];

export default function App() {
  const { isEn, tx } = useLanguage();
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signup');
  const [infoModal, setInfoModal] = useState<InfoModalType | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activeUser, setActiveUser] = useState<ApiUser | null>(null);
  const [siteConfig, setSiteConfig] = useState<SiteConfig | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [justSignedUp, setJustSignedUp] = useState(false);

  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [lifestyleFailed, setLifestyleFailed] = useState(false);
  const [activeSegment, setActiveSegment] = useState<(typeof NUMBER_SEGMENTS)[number]['id']>('prefix');

  const [adminOpen, setAdminOpen] = useState(false);
  const [adminInitialTab, setAdminInitialTab] = useState<AdminTab>('overview');
  const [portalAdminUser, setPortalAdminUser] = useState<ApiUser | null>(null);
  const [portalTargetUser, setPortalTargetUser] = useState<ApiUser | null>(null);

  // Strip any legacy #admin hash or /admin path silently without opening the dashboard.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hasAdminHash = window.location.hash.toLowerCase() === '#admin';
    const hasAdminPath = /^\/admin(?:\/|$)/i.test(window.location.pathname);
    if (hasAdminHash || hasAdminPath) {
      const nextPath = hasAdminPath ? '/' : window.location.pathname;
      window.history.replaceState(null, '', nextPath + window.location.search);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchSiteConfig()
      .then((cfg) => {
        if (active) setSiteConfig(cfg);
      })
      .catch(() => {
        // Ignore if database is not yet configured.
      });

    restoreSession()
      .then((user) => {
        if (!active) return;
        if (user) {
          setActiveUser(user);
          setAuthToken('');
        }
      })
      .catch(() => {
        // Leave user signed out cleanly if session restore fails.
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Ensure admin panel state is always closed if session is not an admin account.
  useEffect(() => {
    if (!restoringSession && adminOpen && !activeUser?.isAdmin) {
      setAdminOpen(false);
    }
  }, [restoringSession, adminOpen, activeUser]);

  // Immediately return to the landing page if the session is revoked, banned, or the account is deleted.
  useEffect(() => {
    return subscribeAuthInvalidated(() => {
      setAdminPortalToken(null);
      setPortalAdminUser(null);
      setPortalTargetUser(null);
      setAuthToken(null);
      setActiveUser(null);
      setJustSignedUp(false);
      setAdminOpen(false);
      setAuthOpen(false);
      clearAttachmentBlobCache();
      clearUserAvatarCache();
    });
  }, []);

  const openAdminPage = () => {
    if (!activeUser?.isAdmin) return;
    setAdminInitialTab('overview');
    setAdminOpen(true);
    setAuthOpen(false);
  };

  const exitAdminPage = () => {
    setAdminOpen(false);
  };

  const handleEnterPortal = (targetUser: ApiUser, portalToken: string) => {
    if (!activeUser?.isAdmin) return;
    clearAttachmentBlobCache();
    clearUserAvatarCache();
    setAdminPortalToken(portalToken);
    setPortalAdminUser(activeUser);
    setPortalTargetUser(targetUser);
    setAdminOpen(false);
  };

  const handleExitPortal = () => {
    setAdminPortalToken(null);
    clearAttachmentBlobCache();
    clearUserAvatarCache();
    if (portalAdminUser) {
      setActiveUser(portalAdminUser);
    }
    setPortalAdminUser(null);
    setPortalTargetUser(null);
    setAdminInitialTab('portal');
    setAdminOpen(true);
  };

  const openAuth = (mode: AuthMode) => {
    setAuthMode(mode);
    setAuthOpen(true);
  };

  const handleAuthSuccess = (session: AuthSessionResult) => {
    setAdminPortalToken(null);
    setPortalAdminUser(null);
    setPortalTargetUser(null);
    setAuthToken(session.token);
    setActiveUser(session.user);
    setJustSignedUp(session.mode === 'signup');
    setAuthOpen(false);
    setAdminOpen(false);
  };

  const handleLogout = async () => {
    if (portalTargetUser) {
      handleExitPortal();
      return;
    }
    const token = authToken;
    setAdminPortalToken(null);
    setPortalAdminUser(null);
    setPortalTargetUser(null);
    setAuthToken(null);
    setActiveUser(null);
    setJustSignedUp(false);
    setAdminOpen(false);
    clearAttachmentBlobCache();
    clearUserAvatarCache();
    await logoutWithApi(token).catch(() => {
      // Session cleared locally even if network disconnects.
    });
  };

  // Wait briefly for server HttpOnly session restore to avoid flashing the landing page
  if (restoringSession) {
    return (
      <div
        role="status"
        aria-label={tx('جاري التحقق من الجلسة', 'Checking session')}
        className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[#080B12] text-white"
      >
        <NumioLogo variant="light" />
        <div
          dir="ltr"
          aria-hidden="true"
          className="mt-6 flex items-center justify-center gap-2"
        >
          <span className="h-2 w-2 rounded-full bg-[#3B82F6] animate-session-dot [animation-delay:0ms]" />
          <span className="h-2 w-2 rounded-full bg-[#3B82F6] animate-session-dot [animation-delay:140ms]" />
          <span className="h-2 w-2 rounded-full bg-[#3B82F6] animate-session-dot [animation-delay:280ms]" />
          <span className="h-2 w-2 rounded-full bg-[#3B82F6] animate-session-dot [animation-delay:420ms]" />
        </div>
      </div>
    );
  }

  // Dedicated full-screen Admin Dashboard strictly gated to authenticated ADMIN_NUMBER account
  if (adminOpen && activeUser?.isAdmin && !portalTargetUser) {
    return (
      <AdminDashboard
        sessionAuthenticated
        authToken={authToken ?? ''}
        initialTab={adminInitialTab}
        onEnterPortal={handleEnterPortal}
        onBackToApp={exitAdminPage}
      />
    );
  }

  // Dedicated full-screen Signup / Login view (also usable during maintenance for Admin login)
  if (authOpen && (!activeUser || (siteConfig?.maintenanceMode && !activeUser.isAdmin))) {
    return (
      <AuthModal
        isOpen={authOpen}
        initialMode={authMode}
        onClose={() => setAuthOpen(false)}
        onSuccess={handleAuthSuccess}
      />
    );
  }

  // Maintenance mode blocks non-admin visitors while still allowing Admin sign-in
  if (siteConfig?.maintenanceMode && !activeUser?.isAdmin) {
    return (
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[#080B12] px-5 text-center text-white">
        <div className="w-full max-w-[440px] rounded-xl border border-white/14 bg-[#0D121D] p-8">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-500/10 text-amber-300">
            <Wrench className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="mt-5 flex justify-center">
            <NumioLogo size="sm" variant="light" />
          </div>
          <h1 className="mt-4 text-[20px] font-bold text-white">
            {tx('الموقع قيد الصيانة مؤقتاً', 'Temporarily under maintenance')}
          </h1>
          <p className="mt-2 text-[13.5px] leading-[1.7] text-white/70">
            {siteConfig.siteNotice?.trim() ||
              tx(
                'نجري حالياً تحسينات سريعة على الخدمة. يرجى العودة خلال لحظات.',
                'We are making quick improvements to the service. Please check back shortly.'
              )}
          </p>
          <div className="mt-6 flex items-center justify-center gap-2.5">
            {activeUser ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="h-10 rounded-lg border border-white/20 px-5 text-[13px] font-medium text-white hover:bg-white/10"
              >
                {tx('تسجيل الخروج', 'Sign out')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openAuth('login')}
                className="h-10 rounded-lg bg-[#1D63ED] px-5 text-[13px] font-semibold text-white hover:bg-[#1652C9]"
              >
                {tx('تسجيل الدخول', 'Sign in')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Portal view: remount app cleanly with target account data and no login session created
  if (portalTargetUser && portalAdminUser?.isAdmin) {
    return (
      <NumioAppShell
        key={`portal-${portalTargetUser.id}`}
        token={authToken ?? ''}
        user={portalTargetUser}
        justSignedUp={false}
        siteConfig={siteConfig}
        onDismissWelcome={() => {}}
        onUserUpdated={(updated) => setPortalTargetUser(updated)}
        onExitPortal={handleExitPortal}
        onLogout={handleExitPortal}
      />
    );
  }

  // Immediately show the main Chats app screen after Login, Signup, or restored session
  if (activeUser) {
    return (
      <NumioAppShell
        key={activeUser.id}
        token={authToken ?? ''}
        user={activeUser}
        justSignedUp={justSignedUp}
        siteConfig={siteConfig}
        onDismissWelcome={() => setJustSignedUp(false)}
        onUserUpdated={(updated) => setActiveUser(updated)}
        onOpenAdmin={activeUser.isAdmin ? openAdminPage : undefined}
        onLogout={() => void handleLogout()}
      />
    );
  }

  const selectedSegment =
    NUMBER_SEGMENTS.find((s) => s.id === activeSegment) ?? NUMBER_SEGMENTS[0];

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#080B12] text-[#080B12]">
      {/* Refined Compact Obsidian 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 w-full border-b border-white/10 bg-[#080B12]/92 backdrop-blur-md">
        <div className="flex h-12 w-full items-center justify-between gap-4 px-4 sm:px-6 lg:gap-6 lg:px-10 xl:px-12">
          {/* Zone 1: Single clean wordmark */}
          <a
            href="#top"
            className="shrink-0 whitespace-nowrap focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label={tx('Salmy الرئيسية', 'Salmy Home')}
          >
            <NumioLogo size="sm" variant="light" />
          </a>

          {/* Zone 2: Concise single-line navigation links with crisp underline hover */}
          <nav
            className="hidden items-center gap-6 text-[12.5px] font-medium text-white/70 md:flex"
            aria-label={tx('التنقل الرئيسي', 'Main navigation')}
          >
            <a
              href="#identity"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              {tx('الهوية', 'Identity')}
            </a>
            <a
              href="#capabilities"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              {tx('القدرات', 'Features')}
            </a>
            <a
              href="#privacy"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              {tx('الخصوصية', 'Privacy')}
            </a>
            <button
              type="button"
              onClick={() => setInfoModal('download')}
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              {tx('التحميل', 'Download')}
            </button>
          </nav>

          {/* Zone 3: Crisp single-line primary actions */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="hidden h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/14 px-3 text-[12px] font-medium text-white/88 transition-colors duration-150 hover:border-white/32 hover:bg-white/[0.08] hover:text-white sm:inline-flex"
            >
              {tx('دخول', 'Sign in')}
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-[#1D63ED] px-3.5 text-[12px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              {tx('ابدأ الآن', 'Get started')}
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="w-full flex-1">
        {/* 1. COMPACT OBSIDIAN HERO */}
        <section className="relative flex min-h-[calc(82dvh-48px)] w-full items-center overflow-hidden border-b border-white/10 bg-[#080B12] text-white">
          {!heroImgFailed && (
            <img
              src={HERO_MONOLITH_IMAGE}
              alt={tx('هاتف Salmy على حجر بازلتي داكن بإضاءة زرقاء هادئة', 'Salmy phone resting on dark basalt stone with soft blue lighting')}
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className={`absolute inset-0 h-full w-full object-cover opacity-80 sm:opacity-90 ${isEn ? 'object-right' : 'object-left'}`}
            />
          )}
          {/* Measured directional scrim ensuring sharp legibility on start side */}
          <div
            className={`absolute inset-0 ${isEn ? 'bg-gradient-to-r' : 'bg-gradient-to-l'} from-[#080B12] via-[#080B12]/88 to-[#080B12]/30`}
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 bg-gradient-to-t from-[#080B12] via-transparent to-[#080B12]/40"
            aria-hidden="true"
          />
          <div className="numio-obsidian-grid absolute inset-0 opacity-35" aria-hidden="true" />

          <div className="relative z-10 w-full px-4 py-12 sm:px-6 lg:px-10 lg:py-16 xl:px-12">
            <div className="max-w-[580px]">
              <p className="text-[12px] font-medium text-[#60A5FA]">
                {tx('تواصل فوري بدون رقم هاتف حقيقي', 'Instant messaging with no real phone number')}
              </p>

              <h1 className="mt-3 max-w-[16ch] text-balance text-[clamp(1.9rem,4vw,3.35rem)] font-bold leading-[1.12] tracking-[-0.025em] text-white">
                {tx('تواصلك بهوية واحدة من 11 رقماً.', 'One 11-digit identity for every conversation.')}
              </h1>

              <p className="mt-4 max-w-[46ch] text-[13.5px] leading-[1.7] text-white/74 sm:text-[14.5px]">
                {tx(
                  'رسائل لحظية، مكالمات صوتية ومرئية، وإضافة جهات الاتصال عبر مسح QR — بدون شريحة SIM وبدون إعلانات أو محادثات افتراضية.',
                  'Real-time messages, voice and video calls, and instant QR contact adding — no SIM card, no ads, and no demo chats.'
                )}
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => openAuth('signup')}
                  className="inline-flex h-10 min-w-[148px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-4.5 text-[13px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
                >
                  <span>{tx('أنشئ رقمك مجاناً', 'Claim your free number')}</span>
                  <ArrowUpLeft className={`h-3.5 w-3.5 ${isEn ? 'rotate-90' : ''}`} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => openAuth('login')}
                  className="inline-flex h-10 min-w-[126px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/22 bg-white/[0.04] px-4.5 text-[13px] font-medium text-white transition-colors duration-150 hover:border-white/40 hover:bg-white/[0.1]"
                >
                  {tx('تسجيل الدخول', 'Sign in')}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 2. COMPACT SWISS ARCHITECTURAL BENTO */}
        <section
          id="identity"
          className="w-full border-b border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]"
          aria-labelledby="identity-heading"
        >
          <div className="grid w-full grid-cols-1 lg:grid-cols-12">
            {/* Large Primary Anatomy Panel */}
            <div className="flex flex-col justify-between border-b border-[#DCE0E7] px-4 py-8 sm:px-6 lg:col-span-7 lg:border-b-0 lg:border-e lg:px-10 lg:py-10 xl:px-12">
              <div>
                <p className="font-id text-[11.5px] font-medium text-[#1D63ED]">01.</p>
                <h2
                  id="identity-heading"
                  className="mt-2 max-w-[22ch] text-balance text-[clamp(1.35rem,2.3vw,1.95rem)] font-bold leading-[1.22] tracking-[-0.02em] text-[#080B12]"
                >
                  {tx('هوية رقمية صُممت لتحل مكان شريحة الهاتف.', 'A digital identity built to replace your SIM card.')}
                </h2>
                <p className="mt-2 max-w-[50ch] text-[13px] leading-[1.7] text-[#525D6A]">
                  {tx(
                    'كل رقم Salmy يتكون من ثلاثة مقاطع واضحة يسهل قراءتها ومشاركتها. اضغط على أي مقطع لاستكشاف دوره.',
                    'Every Salmy number has three clear segments that are easy to read and share. Tap any segment to explore its role.'
                  )}
                </p>
              </div>

              {/* Interactive 11-digit anatomy diagram */}
              <div className="mt-6 rounded-lg border border-[#D4DAE3] bg-white p-4 sm:p-5">
                <div
                  dir="ltr"
                  className="grid grid-cols-3 gap-2"
                  role="tablist"
                  aria-label={tx('أقسام رقم Salmy', 'Salmy number segments')}
                >
                  {NUMBER_SEGMENTS.map((seg) => {
                    const active = seg.id === activeSegment;
                    return (
                      <button
                        key={seg.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveSegment(seg.id)}
                        className={`flex flex-col items-center justify-center rounded-lg border px-2 py-3.5 transition-colors duration-150 sm:py-4 ${
                          active
                            ? 'border-[#1D63ED] bg-[#080B12] text-white'
                            : 'border-[#E2E6EC] bg-[#F6F7F9] text-[#080B12] hover:border-[#B9C3D1]'
                        }`}
                      >
                        <span
                          className={`font-id text-[clamp(1.1rem,2vw,1.55rem)] font-semibold tracking-[0.06em] ${
                            active ? 'text-[#60A5FA]' : 'text-[#080B12]'
                          }`}
                        >
                          {seg.digits}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-3.5 flex flex-col gap-1 border-t border-[#E6EAF0] pt-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                  <p className="shrink-0 text-[12.5px] font-bold text-[#080B12]">
                    {isEn ? selectedSegment.labelEn : selectedSegment.label}
                  </p>
                  <p className="text-[12px] leading-[1.6] text-[#525D6A]">
                    {isEn ? selectedSegment.detailEn : selectedSegment.detail}
                  </p>
                </div>
              </div>
            </div>

            {/* Stacked Capability Panels */}
            <div
              id="capabilities"
              className="flex flex-col divide-y divide-[#DCE0E7] lg:col-span-5"
            >
              <div className="flex flex-1 flex-col justify-between px-4 py-7 sm:px-6 lg:px-8">
                <div>
                  <p className="font-id text-[11.5px] font-medium text-[#1D63ED]">02.</p>
                  <h3 className="mt-2 text-[17px] font-bold leading-[1.3] text-[#080B12]">
                    {tx('رسائل ومكالمات صوتية وفيديو', 'Messaging, voice & video calls')}
                  </h3>
                  <p className="mt-1.5 max-w-[40ch] text-[12.5px] leading-[1.65] text-[#525D6A]">
                    {tx(
                      'ابدأ محادثة نصية أو مكالمة مباشرة من نفس الواجهة، مع مزامنة فورية للرسائل وحالة التواجد بين أجهزتك.',
                      'Start a chat or direct call from the same screen, with real-time sync for messages and presence across devices.'
                    )}
                  </p>
                </div>

                {/* Minimal sculptural acoustic cadence motif */}
                <div
                  className="mt-5 flex h-9 items-end gap-1"
                  aria-hidden="true"
                >
                  {[22, 42, 68, 36, 92, 58, 76, 30, 84, 48, 64, 28, 52, 74, 38, 90, 44, 26].map(
                    (h, i) => (
                      <span
                        key={i}
                        className={`flex-1 rounded-[2px] ${
                          i === 4 || i === 15 ? 'bg-[#1D63ED]' : 'bg-[#CBD2DC]'
                        }`}
                        style={{ height: `${h}%` }}
                      />
                    )
                  )}
                </div>
              </div>

              <div className="flex flex-1 flex-col justify-between px-4 py-7 sm:px-6 lg:px-8">
                <div>
                  <p className="font-id text-[11.5px] font-medium text-[#1D63ED]">03.</p>
                  <h3 className="mt-2 text-[17px] font-bold leading-[1.3] text-[#080B12]">
                    {tx('لوحة أرقام ذكية ورمز QR', 'Smart dialpad & QR code')}
                  </h3>
                  <p className="mt-1.5 max-w-[40ch] text-[12.5px] leading-[1.65] text-[#525D6A]">
                    {tx(
                      'أدخل أي رقم من 11 رقماً أو امسح رمز QR للاتصال المباشر أو المراسلة الفورية أو الحفظ في جهات اتصالك.',
                      'Dial any 11-digit number or scan a QR code to call, message immediately, or save to your contacts.'
                    )}
                  </p>
                </div>

                {/* Crisp minimalist architectural dial matrix */}
                <div
                  dir="ltr"
                  className="mt-5 grid max-w-[230px] grid-cols-6 gap-1"
                  aria-hidden="true"
                >
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'QR', '→'].map((key) => (
                    <span
                      key={key}
                      className={`font-id flex h-7.5 items-center justify-center rounded-md border text-[11px] font-medium ${
                        key === '→'
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#D4DAE3] bg-white text-[#080B12]'
                      }`}
                    >
                      {key}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Full-width bottom unboxed comparison strip */}
          <div className="grid w-full grid-cols-1 border-t border-[#DCE0E7] bg-white lg:grid-cols-12">
            <div className="border-b border-[#DCE0E7] px-4 py-5 sm:px-6 lg:col-span-4 lg:border-b-0 lg:border-e lg:px-10 xl:px-12">
              <p className="font-id text-[11.5px] font-medium text-[#1D63ED]">04.</p>
              <h3 className="mt-1.5 text-[15.5px] font-bold text-[#080B12]">
                {tx('صفر ضوضاء منذ اللحظة الأولى', 'Zero noise from day one')}
              </h3>
            </div>
            <div className={`grid grid-cols-1 divide-y divide-[#E6EAF0] sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:col-span-8 ${isEn ? '' : 'sm:divide-x-reverse'}`}>
              {COMPARISON_ROWS.map((row) => (
                <div key={row.label} className="px-4 py-4.5 sm:px-5">
                  <p className="text-[11px] font-semibold text-[#687382]">{isEn ? row.labelEn : row.label}</p>
                  <p className="mt-1 text-[12.5px] font-medium leading-[1.55] text-[#080B12]">
                    {isEn ? row.valueEn : row.value}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 3. DAYLIGHT EDITORIAL PRIVACY SPLIT */}
        <section
          id="privacy"
          className="grid w-full grid-cols-1 items-stretch bg-white text-[#080B12] lg:grid-cols-12"
        >
          <div className="relative overflow-hidden bg-[#E5E8EE] lg:col-span-6">
            {lifestyleFailed ? (
              <div className="flex aspect-[4/3] h-full w-full flex-col items-center justify-center gap-2.5 bg-[#EDEFF3] p-6 text-center lg:aspect-auto">
                <Smartphone className="h-6 w-6 text-[#1D63ED]" aria-hidden="true" />
                <p className="text-[13px] font-medium text-[#080B12]">{tx('Salmy على جميع أجهزتك', 'Salmy on all your devices')}</p>
              </div>
            ) : (
              <img
                src={LIFESTYLE_IMAGE}
                alt={tx('استخدام هادئ لتطبيق Salmy في مساحة معمارية مضاءة بنور النهار', 'Using Salmy calmly in a sunlit architectural space')}
                referrerPolicy="no-referrer"
                onError={() => setLifestyleFailed(true)}
                className="aspect-[4/3] h-full w-full object-cover lg:aspect-auto"
              />
            )}
          </div>

          <div className="flex flex-col justify-center px-4 py-9 sm:px-6 lg:col-span-6 lg:border-s lg:border-[#E2E6EC] lg:px-10 lg:py-12 xl:px-14">
            <h2 className="max-w-[20ch] text-balance text-[clamp(1.4rem,2.3vw,2rem)] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]">
              {tx('مساحة تواصل صُممت لتكون هادئة.', 'A communication space built to stay calm.')}
            </h2>
            <p className="mt-2.5 max-w-[46ch] text-[13px] leading-[1.7] text-[#525D6A]">
              {tx(
                'أدوات حماية واضحة تتحكم فيها بالكامل من إعدادات حسابك دون تعقيد أو جمع بيانات غير لازمة.',
                'Clear protection tools you control directly from your account settings, with zero clutter or unnecessary tracking.'
              )}
            </p>

            <div className="mt-5 divide-y divide-[#E6EAF0] border-y border-[#E6EAF0]">
              {SECURITY_LINES.map((item) => (
                <div
                  key={item.title}
                  className="flex flex-col gap-0.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                >
                  <span className="text-[12.5px] font-semibold text-[#080B12]">{isEn ? item.titleEn : item.title}</span>
                  <span className="text-[12px] text-[#525D6A]">{isEn ? item.metaEn : item.meta}</span>
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
              {([
                { ar: 'iOS', en: 'iOS' },
                { ar: 'Android', en: 'Android' },
                { ar: 'سطح المكتب', en: 'Desktop' },
                { ar: 'الويب', en: 'Web' },
              ] as const).map((platform) => (
                <button
                  key={platform.en}
                  type="button"
                  onClick={() => setInfoModal('download')}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[12.5px] font-semibold text-[#080B12] transition-colors hover:text-[#1D63ED]"
                >
                  <span>{isEn ? platform.en : platform.ar}</span>
                  <ArrowUpLeft className={`h-3 w-3 text-[#687382] ${isEn ? 'rotate-90' : ''}`} aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 4. BOLD OBSIDIAN CLOSING CONVERSION BAND */}
        <section className="w-full border-t border-white/10 bg-[#080B12] text-white">
          <div className="flex w-full flex-col items-start justify-between gap-5 px-4 py-10 sm:px-6 lg:flex-row lg:items-end lg:px-10 lg:py-12 xl:px-12">
            <div>
              <h2 className="text-balance text-[clamp(1.5rem,3vw,2.45rem)] font-bold leading-[1.15] tracking-[-0.025em] text-white">
                {tx('رقمك الجديد بانتظارك.', 'Your new number is waiting.')}
              </h2>
              <p className="mt-2 max-w-[46ch] text-[13.5px] leading-[1.65] text-white/65">
                {tx(
                  'احصل على رقم فريد وابدأ تواصلك الخاص خلال أقل من دقيقة.',
                  'Get a unique number and start private conversations in under a minute.'
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => openAuth('signup')}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-5 text-[13px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
              >
                <span>{tx('إنشاء حساب مجاني', 'Create free account')}</span>
                <ArrowUpLeft className={`h-3.5 w-3.5 ${isEn ? 'rotate-90' : ''}`} aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Minimal Footer (Admin link intentionally excluded everywhere except Admin account tab) */}
      <footer className="w-full border-t border-white/10 bg-[#080B12] text-white">
        <div className="flex w-full flex-col items-start justify-between gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-6 lg:px-10 xl:px-12">
          <div className="flex items-center gap-3">
            <NumioLogo size="sm" variant="light" />
            <span className="font-id text-[11px] text-white/50">© 2026 Salmy</span>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-[12px] font-medium text-white/65">
            <button
              type="button"
              onClick={() => setInfoModal('privacy')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              {tx('الخصوصية', 'Privacy')}
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('terms')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              {tx('الشروط', 'Terms')}
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('help')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              {tx('المساعدة', 'Help')}
            </button>
          </div>
        </div>
      </footer>

      <InfoModal type={infoModal} onClose={() => setInfoModal(null)} />
    </div>
  );
}
