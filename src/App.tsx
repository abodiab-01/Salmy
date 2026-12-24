import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpLeft, Smartphone, Wrench } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal, AuthMode, AuthSessionResult } from './components/AuthModal';
import { ForgotPasswordView } from './components/ForgotPasswordView';
import { InfoModal } from './components/InfoModal';
import { NumioAppShell } from './components/NumioAppShell';
import { NumioLogo } from './components/NumioLogo';
import {
  AUTH_EDITORIAL_IMAGE,
  HERO_MONOLITH_IMAGE,
  InfoModalType,
  LIFESTYLE_IMAGE,
} from './data/numioData';
import { ApiUser, SiteConfig, fetchSiteConfig, logoutWithApi, restoreSession } from './lib/api';
import { clearAttachmentBlobCache } from './components/MessageAttachment';

const NUMBER_SEGMENTS = [
  {
    id: 'prefix',
    digits: '011',
    label: 'البادئة الرقمية',
    detail: 'تميّز شبكة Numio وتمنحك هوية منظّمة بدلاً من كشف رقم هاتفك الشخصي.',
  },
  {
    id: 'routing',
    digits: '8826',
    label: 'معرّف التوجيه',
    detail: 'يوصل رسائلك ومكالماتك الصوتية والمرئية مباشرة إلى أجهزتك المتصلة لحظياً.',
  },
  {
    id: 'signature',
    digits: '5411',
    label: 'البصمة الفريدة',
    detail: 'يضمن فرادة رقمك بالكامل ويسمح بإضافتك فوراً عبر مسح رمز QR أو لوحة الأرقام.',
  },
] as const;

const SECURITY_LINES = [
  { title: 'كلمة مرور اختيارية', meta: 'أضفها أثناء التسجيل أو لاحقاً من حسابك' },
  { title: 'تحقق ثنائي TOTP', meta: 'حماية إضافية متوافقة مع تطبيقات المصادقة' },
  { title: 'استرداد عبر البريد', meta: 'ربط اختياري لإرسال كود إعادة التعيين عند الحاجة' },
  { title: 'حظر وتحكم فوري', meta: 'إدارة كاملة لمن يستطيع مراسلتك أو الاتصال بك' },
];

const COMPARISON_ROWS = [
  { label: 'الهوية', value: 'رقم Numio من 11 رقماً بدون شريحة SIM' },
  { label: 'البداية', value: 'حساب فارغ تماماً بلا محادثات تجريبية أو إعلانات' },
  { label: 'الوصول', value: 'الويب · الهاتف · سطح المكتب بمزامنة مباشرة' },
];

export default function App() {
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
  const [forgotImgFailed, setForgotImgFailed] = useState(false);
  const [activeSegment, setActiveSegment] = useState<(typeof NUMBER_SEGMENTS)[number]['id']>('prefix');

  const [isForgotRoute, setIsForgotRoute] = useState(
    () => typeof window !== 'undefined' && window.location.hash === '#forgot'
  );
  const [isAdminRoute, setIsAdminRoute] = useState(
    () => typeof window !== 'undefined' && window.location.hash === '#admin'
  );

  useEffect(() => {
    const syncHash = () => {
      setIsForgotRoute(window.location.hash === '#forgot');
      setIsAdminRoute(window.location.hash === '#admin');
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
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

  // Silently clear #admin hash for non-admin visitors after session restore completes.
  useEffect(() => {
    if (!restoringSession && isAdminRoute && !activeUser?.isAdmin) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsAdminRoute(false);
    }
  }, [restoringSession, isAdminRoute, activeUser]);

  const openAdminPage = () => {
    if (!activeUser?.isAdmin) return;
    window.location.hash = '#admin';
    setIsAdminRoute(true);
    setIsForgotRoute(false);
    setAuthOpen(false);
  };

  const exitAdminPage = () => {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setIsAdminRoute(false);
  };

  const openAuth = (mode: AuthMode) => {
    if (mode === 'forgot') {
      window.location.hash = '#forgot';
      setIsForgotRoute(true);
      setIsAdminRoute(false);
      setAuthOpen(false);
      return;
    }
    if (window.location.hash === '#forgot' || window.location.hash === '#admin') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsForgotRoute(false);
      setIsAdminRoute(false);
    }
    setAuthMode(mode);
    setAuthOpen(true);
  };

  const exitForgotPage = (openLogin = false) => {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setIsForgotRoute(false);
    if (openLogin) {
      setAuthMode('login');
      setAuthOpen(true);
    }
  };

  const handleAuthSuccess = (session: AuthSessionResult) => {
    setAuthToken(session.token);
    setActiveUser(session.user);
    setJustSignedUp(session.mode === 'signup');
    setAuthOpen(false);
    if (window.location.hash === '#forgot' || window.location.hash === '#admin') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsForgotRoute(false);
      setIsAdminRoute(false);
    }
  };

  const handleLogout = async () => {
    const token = authToken;
    setAuthToken(null);
    setActiveUser(null);
    setJustSignedUp(false);
    setIsAdminRoute(false);
    clearAttachmentBlobCache();
    await logoutWithApi(token).catch(() => {
      // Session cleared locally even if network disconnects.
    });
  };

  // Wait briefly for server HttpOnly session restore to avoid flashing the landing page
  if (restoringSession && !isForgotRoute) {
    return (
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-[#080B12] text-white">
        <NumioLogo variant="light" />
        <p className="text-[12.5px] text-white/60">جاري استعادة جلستك...</p>
      </div>
    );
  }

  // Dedicated full-screen Admin Dashboard strictly gated to ADMIN_NUMBER account
  if (isAdminRoute && activeUser?.isAdmin) {
    return (
      <AdminDashboard
        sessionAuthenticated
        authToken={authToken ?? ''}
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
          <h1 className="mt-4 text-[20px] font-bold text-white">الموقع قيد الصيانة مؤقتاً</h1>
          <p className="mt-2 text-[13.5px] leading-[1.7] text-white/70">
            {siteConfig.siteNotice?.trim() ||
              'نجري حالياً تحسينات سريعة على الخدمة. يرجى العودة خلال لحظات.'}
          </p>
          <div className="mt-6 flex items-center justify-center gap-2.5">
            {activeUser ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="h-10 rounded-lg border border-white/20 px-5 text-[13px] font-medium text-white hover:bg-white/10"
              >
                تسجيل الخروج
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openAuth('login')}
                className="h-10 rounded-lg bg-[#1D63ED] px-5 text-[13px] font-semibold text-white hover:bg-[#1652C9]"
              >
                تسجيل الدخول
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Immediately show the main Chats app screen after Login, Signup, or restored session
  if (activeUser) {
    return (
      <NumioAppShell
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

  // Dedicated full-screen Forgot Password page view matching the obsidian-and-paper split frame
  if (isForgotRoute) {
    return (
      <div className="grid min-h-[100dvh] w-full grid-cols-1 bg-white text-[#080B12] lg:grid-cols-12">
        <aside className="relative hidden overflow-hidden bg-[#080B12] text-white lg:col-span-5 lg:flex lg:flex-col lg:justify-between">
          {!forgotImgFailed && (
            <img
              src={AUTH_EDITORIAL_IMAGE}
              alt=""
              aria-hidden="true"
              referrerPolicy="no-referrer"
              onError={() => setForgotImgFailed(true)}
              className="absolute inset-0 h-full w-full object-cover object-center opacity-75"
            />
          )}
          <div
            className="absolute inset-0 bg-gradient-to-b from-[#080B12]/80 via-[#080B12]/58 to-[#080B12]/94"
            aria-hidden="true"
          />
          <div className="numio-obsidian-grid absolute inset-0 opacity-40" aria-hidden="true" />
          <div className="relative z-10 px-10 pt-9 xl:px-12">
            <button
              type="button"
              onClick={() => exitForgotPage(false)}
              className="shrink-0 whitespace-nowrap"
              aria-label="العودة إلى الرئيسية"
            >
              <NumioLogo size="sm" variant="light" />
            </button>
          </div>
          <div className="relative z-10 max-w-[380px] px-10 pb-12 xl:px-12">
            <p className="text-[12.5px] font-medium text-[#60A5FA]">استرداد الحساب</p>
            <h2 className="mt-2.5 text-balance text-[30px] font-bold leading-[1.18] tracking-[-0.02em] text-white">
              استعد وصولك خلال لحظات.
            </h2>
            <p className="mt-3 text-[14px] leading-[1.75] text-white/70">
              إذا ربطت بريداً إلكترونياً برقمك، نرسل لك كود تحقق من 6 أرقام لتعيين كلمة مرور جديدة
              بأمان.
            </p>
          </div>
        </aside>

        <div className="flex min-h-[100dvh] w-full flex-col bg-white lg:col-span-7">
          <header className="flex h-14 w-full shrink-0 items-center justify-between gap-4 bg-[#080B12] px-5 text-white lg:bg-transparent lg:px-10 lg:pt-4 lg:text-[#080B12] xl:px-14">
            <button
              type="button"
              onClick={() => exitForgotPage(false)}
              className="shrink-0 whitespace-nowrap lg:invisible"
              aria-label="العودة إلى الرئيسية"
            >
              <NumioLogo size="sm" variant="light" />
            </button>
            <button
              type="button"
              onClick={() => exitForgotPage(false)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium text-white/85 transition-colors hover:bg-white/10 lg:text-[#525D6A] lg:hover:bg-[#F4F5F7] lg:hover:text-[#080B12]"
            >
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              <span>الرئيسية</span>
            </button>
          </header>

          <main className="flex w-full flex-1 items-center justify-center px-5 py-10 sm:px-10 lg:px-14">
            <div className="w-full max-w-[430px]">
              <ForgotPasswordView
                onBackToLogin={() => exitForgotPage(true)}
                onOpenSignup={() => {
                  exitForgotPage(false);
                  openAuth('signup');
                }}
              />
            </div>
          </main>
        </div>
      </div>
    );
  }

  const selectedSegment =
    NUMBER_SEGMENTS.find((s) => s.id === activeSegment) ?? NUMBER_SEGMENTS[0];

  return (
    <div className="flex min-h-screen w-full flex-col bg-[#080B12] text-[#080B12]">
      {/* Refined Obsidian 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 w-full border-b border-white/10 bg-[#080B12]/92 backdrop-blur-md">
        <div className="flex h-16 w-full items-center justify-between gap-6 px-5 sm:px-8 lg:gap-8 lg:px-12 xl:px-16">
          {/* Zone 1: Single clean wordmark */}
          <a
            href="#top"
            className="shrink-0 whitespace-nowrap focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label="Numio الرئيسية"
          >
            <NumioLogo size="sm" variant="light" />
          </a>

          {/* Zone 2: Concise single-line navigation links with crisp underline hover */}
          <nav
            className="hidden items-center gap-8 text-[13.5px] font-medium text-white/70 md:flex"
            aria-label="التنقل الرئيسي"
          >
            <a
              href="#identity"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              الهوية
            </a>
            <a
              href="#capabilities"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              القدرات
            </a>
            <a
              href="#privacy"
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              الخصوصية
            </a>
            <button
              type="button"
              onClick={() => setInfoModal('download')}
              className="relative shrink-0 whitespace-nowrap py-1 transition-colors hover:text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-center after:scale-x-0 after:bg-[#3B82FF] after:transition-transform after:duration-150 hover:after:scale-x-100"
            >
              التحميل
            </button>
          </nav>

          {/* Zone 3: Crisp single-line primary actions */}
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="hidden h-9.5 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/14 px-4 text-[13px] font-medium text-white/88 transition-colors duration-150 hover:border-white/32 hover:bg-white/[0.08] hover:text-white sm:inline-flex"
            >
              دخول
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-9.5 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-[#1D63ED] px-4.5 text-[13px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              ابدأ الآن
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="w-full flex-1">
        {/* 1. MONUMENTAL OBSIDIAN HERO */}
        <section className="relative flex min-h-[calc(100dvh-60px)] w-full items-center overflow-hidden border-b border-white/10 bg-[#080B12] text-white">
          {!heroImgFailed && (
            <img
              src={HERO_MONOLITH_IMAGE}
              alt="هاتف Numio على حجر بازلتي داكن بإضاءة زرقاء هادئة"
              referrerPolicy="no-referrer"
              onError={() => setHeroImgFailed(true)}
              className="absolute inset-0 h-full w-full object-cover object-left opacity-80 sm:opacity-90"
            />
          )}
          {/* Measured directional scrim ensuring sharp legibility on RTL right side */}
          <div
            className="absolute inset-0 bg-gradient-to-l from-[#080B12] via-[#080B12]/88 to-[#080B12]/30"
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 bg-gradient-to-t from-[#080B12] via-transparent to-[#080B12]/40"
            aria-hidden="true"
          />
          <div className="numio-obsidian-grid absolute inset-0 opacity-35" aria-hidden="true" />

          <div className="relative z-10 w-full px-5 py-16 sm:px-8 lg:px-12 lg:py-24 xl:px-16">
            <div className="max-w-[680px]">
              <p className="text-[13px] font-medium text-[#60A5FA]">
                تواصل فوري بدون رقم هاتف حقيقي
              </p>

              <h1 className="mt-4 max-w-[15ch] text-balance text-[clamp(2.5rem,5.5vw,4.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-white">
                تواصلك بهوية واحدة من 11 رقماً.
              </h1>

              <p className="mt-6 max-w-[46ch] text-[15.5px] leading-[1.8] text-white/74 sm:text-[17px]">
                رسائل لحظية، مكالمات صوتية ومرئية، وإضافة جهات الاتصال عبر مسح QR — بدون شريحة
                SIM وبدون إعلانات أو محادثات افتراضية.
              </p>

              <div className="mt-9 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => openAuth('signup')}
                  className="inline-flex h-12 min-w-[168px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#1D63ED] px-6 text-[14.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
                >
                  <span>أنشئ رقمك مجاناً</span>
                  <ArrowUpLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => openAuth('login')}
                  className="inline-flex h-12 min-w-[144px] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/22 bg-white/[0.04] px-6 text-[14.5px] font-medium text-white transition-colors duration-150 hover:border-white/40 hover:bg-white/[0.1]"
                >
                  تسجيل الدخول
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 2. ASYMMETRIC SWISS ARCHITECTURAL BENTO */}
        <section
          id="identity"
          className="w-full border-b border-[#DCE0E7] bg-[#F4F5F7] text-[#080B12]"
          aria-labelledby="identity-heading"
        >
          <div className="grid w-full grid-cols-1 lg:grid-cols-12">
            {/* Large Primary Anatomy Panel */}
            <div className="flex flex-col justify-between border-b border-[#DCE0E7] px-5 py-12 sm:px-8 lg:col-span-7 lg:border-b-0 lg:border-l lg:px-12 lg:py-16 xl:px-16">
              <div>
                <p className="font-id text-[12.5px] font-medium text-[#1D63ED]">01.</p>
                <h2
                  id="identity-heading"
                  className="mt-3 max-w-[20ch] text-balance text-[clamp(1.75rem,3vw,2.6rem)] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
                >
                  هوية رقمية صُممت لتحل مكان شريحة الهاتف.
                </h2>
                <p className="mt-3 max-w-[50ch] text-[14.5px] leading-[1.8] text-[#525D6A]">
                  كل رقم Numio يتكون من ثلاثة مقاطع واضحة يسهل قراءتها ومشاركتها. اضغط على أي
                  مقطع لاستكشاف دوره.
                </p>
              </div>

              {/* Interactive 11-digit anatomy diagram */}
              <div className="mt-10 rounded-xl border border-[#D4DAE3] bg-white p-5 sm:p-7">
                <div
                  dir="ltr"
                  className="grid grid-cols-3 gap-2 sm:gap-3"
                  role="tablist"
                  aria-label="أقسام رقم Numio"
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
                        className={`flex flex-col items-center justify-center rounded-lg border px-2 py-5 transition-colors duration-150 sm:py-6 ${
                          active
                            ? 'border-[#1D63ED] bg-[#080B12] text-white'
                            : 'border-[#E2E6EC] bg-[#F6F7F9] text-[#080B12] hover:border-[#B9C3D1]'
                        }`}
                      >
                        <span
                          className={`font-id text-[clamp(1.25rem,2.4vw,2rem)] font-semibold tracking-[0.06em] ${
                            active ? 'text-[#60A5FA]' : 'text-[#080B12]'
                          }`}
                        >
                          {seg.digits}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-5 flex flex-col gap-1 border-t border-[#E6EAF0] pt-4 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                  <p className="shrink-0 text-[14px] font-bold text-[#080B12]">
                    {selectedSegment.label}
                  </p>
                  <p className="text-[13.5px] leading-[1.7] text-[#525D6A]">
                    {selectedSegment.detail}
                  </p>
                </div>
              </div>
            </div>

            {/* Stacked Capability Panels */}
            <div
              id="capabilities"
              className="flex flex-col divide-y divide-[#DCE0E7] lg:col-span-5"
            >
              <div className="flex flex-1 flex-col justify-between px-5 py-11 sm:px-8 lg:px-10 xl:px-12">
                <div>
                  <p className="font-id text-[12.5px] font-medium text-[#1D63ED]">02.</p>
                  <h3 className="mt-3 text-[21px] font-bold leading-[1.3] text-[#080B12]">
                    رسائل ومكالمات صوتية وفيديو
                  </h3>
                  <p className="mt-2.5 max-w-[40ch] text-[14px] leading-[1.75] text-[#525D6A]">
                    ابدأ محادثة نصية أو مكالمة مباشرة من نفس الواجهة، مع مزامنة فورية للرسائل
                    وحالة التواجد بين أجهزتك.
                  </p>
                </div>

                {/* Minimal sculptural acoustic cadence motif */}
                <div
                  className="mt-8 flex h-12 items-end gap-1.5"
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

              <div className="flex flex-1 flex-col justify-between px-5 py-11 sm:px-8 lg:px-10 xl:px-12">
                <div>
                  <p className="font-id text-[12.5px] font-medium text-[#1D63ED]">03.</p>
                  <h3 className="mt-3 text-[21px] font-bold leading-[1.3] text-[#080B12]">
                    لوحة أرقام ذكية ورمز QR
                  </h3>
                  <p className="mt-2.5 max-w-[40ch] text-[14px] leading-[1.75] text-[#525D6A]">
                    أدخل أي رقم من 11 رقماً أو امسح رمز QR للاتصال المباشر أو المراسلة الفورية أو
                    الحفظ في جهات اتصالك.
                  </p>
                </div>

                {/* Crisp minimalist architectural dial matrix */}
                <div
                  dir="ltr"
                  className="mt-8 grid max-w-[260px] grid-cols-6 gap-1.5"
                  aria-hidden="true"
                >
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'QR', '→'].map((key) => (
                    <span
                      key={key}
                      className={`font-id flex h-9 items-center justify-center rounded-md border text-[12px] font-medium ${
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
            <div className="border-b border-[#DCE0E7] px-5 py-8 sm:px-8 lg:col-span-4 lg:border-b-0 lg:border-l lg:px-12 xl:px-16">
              <p className="font-id text-[12.5px] font-medium text-[#1D63ED]">04.</p>
              <h3 className="mt-2 text-[19px] font-bold text-[#080B12]">صفر ضوضاء منذ اللحظة الأولى</h3>
            </div>
            <div className="grid grid-cols-1 divide-y divide-[#E6EAF0] sm:grid-cols-3 sm:divide-x sm:divide-x-reverse sm:divide-y-0 lg:col-span-8">
              {COMPARISON_ROWS.map((row) => (
                <div key={row.label} className="px-5 py-7 sm:px-7">
                  <p className="text-[12px] font-semibold text-[#687382]">{row.label}</p>
                  <p className="mt-1.5 text-[14px] font-medium leading-[1.6] text-[#080B12]">
                    {row.value}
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
              <div className="flex aspect-[4/3] h-full w-full flex-col items-center justify-center gap-3 bg-[#EDEFF3] p-8 text-center lg:aspect-auto">
                <Smartphone className="h-7 w-7 text-[#1D63ED]" aria-hidden="true" />
                <p className="text-[14px] font-medium text-[#080B12]">Numio على جميع أجهزتك</p>
              </div>
            ) : (
              <img
                src={LIFESTYLE_IMAGE}
                alt="استخدام هادئ لتطبيق Numio في مساحة معمارية مضاءة بنور النهار"
                referrerPolicy="no-referrer"
                onError={() => setLifestyleFailed(true)}
                className="aspect-[4/3] h-full w-full object-cover lg:aspect-auto"
              />
            )}
          </div>

          <div className="flex flex-col justify-center px-5 py-14 sm:px-8 lg:col-span-6 lg:border-r lg:border-[#E2E6EC] lg:px-14 lg:py-20 xl:px-20">
            <h2 className="max-w-[18ch] text-balance text-[clamp(1.8rem,3vw,2.65rem)] font-bold leading-[1.18] tracking-[-0.02em] text-[#080B12]">
              مساحة تواصل صُممت لتكون هادئة.
            </h2>
            <p className="mt-4 max-w-[46ch] text-[14.5px] leading-[1.8] text-[#525D6A]">
              أدوات حماية واضحة تتحكم فيها بالكامل من إعدادات حسابك دون تعقيد أو جمع بيانات غير
              لازمة.
            </p>

            <div className="mt-8 divide-y divide-[#E6EAF0] border-y border-[#E6EAF0]">
              {SECURITY_LINES.map((item) => (
                <div
                  key={item.title}
                  className="flex flex-col gap-0.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                >
                  <span className="text-[14px] font-semibold text-[#080B12]">{item.title}</span>
                  <span className="text-[13px] text-[#525D6A]">{item.meta}</span>
                </div>
              ))}
            </div>

            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2.5">
              {(['iOS', 'Android', 'سطح المكتب', 'الويب'] as const).map((platform) => (
                <button
                  key={platform}
                  type="button"
                  onClick={() => setInfoModal('download')}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[13.5px] font-semibold text-[#080B12] transition-colors hover:text-[#1D63ED]"
                >
                  <span>{platform}</span>
                  <ArrowUpLeft className="h-3.5 w-3.5 text-[#687382]" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* 4. BOLD OBSIDIAN CLOSING CONVERSION BAND */}
        <section className="w-full border-t border-white/10 bg-[#080B12] text-white">
          <div className="flex w-full flex-col items-start justify-between gap-8 px-5 py-16 sm:px-8 lg:flex-row lg:items-end lg:px-12 lg:py-20 xl:px-16">
            <div>
              <h2 className="text-balance text-[clamp(2rem,4vw,3.4rem)] font-bold leading-[1.12] tracking-[-0.025em] text-white">
                رقمك الجديد بانتظارك.
              </h2>
              <p className="mt-3 max-w-[46ch] text-[15px] leading-[1.7] text-white/65">
                احصل على رقم فريد وابدأ تواصلك الخاص خلال أقل من دقيقة.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => openAuth('signup')}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#1D63ED] px-7 text-[14.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9]"
              >
                <span>إنشاء حساب مجاني</span>
                <ArrowUpLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => openAuth('forgot')}
                className="whitespace-nowrap text-[13.5px] font-medium text-white/75 underline-offset-4 transition-colors hover:text-white hover:underline"
              >
                استرداد حساب موجود
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Minimal Footer (Admin link intentionally excluded everywhere except Admin account tab) */}
      <footer className="w-full border-t border-white/10 bg-[#080B12] text-white">
        <div className="flex w-full flex-col items-start justify-between gap-4 px-5 py-6 sm:flex-row sm:items-center sm:px-8 lg:px-12 xl:px-16">
          <div className="flex items-center gap-4">
            <NumioLogo size="sm" variant="light" />
            <span className="font-id text-[12px] text-white/50">© 2026 Numio</span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-[13px] font-medium text-white/65">
            <button
              type="button"
              onClick={() => openAuth('forgot')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              نسيت كلمة المرور
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('privacy')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              الخصوصية
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('terms')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              الشروط
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('help')}
              className="whitespace-nowrap transition-colors hover:text-white"
            >
              المساعدة
            </button>
          </div>
        </div>
      </footer>

      <InfoModal type={infoModal} onClose={() => setInfoModal(null)} />
    </div>
  );
}
