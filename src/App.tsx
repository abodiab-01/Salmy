import { useEffect, useState } from 'react';
import { ArrowUpLeft, Smartphone, Wrench } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal, AuthMode, AuthSessionResult } from './components/AuthModal';
import { ChatPreview } from './components/ChatPreview';
import { ForgotPasswordView } from './components/ForgotPasswordView';
import { InfoModal } from './components/InfoModal';
import { NumioAppShell } from './components/NumioAppShell';
import { NumioLogo } from './components/NumioLogo';
import { CORE_FEATURES, InfoModalType, LIFESTYLE_IMAGE } from './data/numioData';
import { ApiUser, SiteConfig, fetchSiteConfig, logoutWithApi, restoreSession } from './lib/api';
import { clearAttachmentBlobCache } from './components/MessageAttachment';

export default function App() {
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signup');
  const [infoModal, setInfoModal] = useState<InfoModalType | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activeUser, setActiveUser] = useState<ApiUser | null>(null);
  const [siteConfig, setSiteConfig] = useState<SiteConfig | null>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [justSignedUp, setJustSignedUp] = useState(false);
  const [lifestyleFailed, setLifestyleFailed] = useState(false);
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
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-3 bg-white text-[#0D1117]">
        <NumioLogo />
        <p className="text-[12.5px] text-[#687382]">جاري استعادة جلستك...</p>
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
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center bg-[#F5F7FA] px-5 text-center text-[#0D1117]">
        <div className="w-full max-w-[440px] rounded-2xl border border-[#E4E8EE] bg-white p-8">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-[#FFF5E8] text-[#9A5800]">
            <Wrench className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="mt-5 flex justify-center">
            <NumioLogo size="sm" />
          </div>
          <h1 className="mt-4 text-[20px] font-bold text-[#0D1117]">الموقع قيد الصيانة مؤقتاً</h1>
          <p className="mt-2 text-[13.5px] leading-[1.7] text-[#525D6A]">
            {siteConfig.siteNotice?.trim() ||
              'نجري حالياً تحسينات سريعة على الخدمة. يرجى العودة خلال لحظات.'}
          </p>
          <div className="mt-6 flex items-center justify-center gap-2.5">
            {activeUser ? (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="h-9.5 rounded-xl border border-[#DCE2EA] px-5 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                تسجيل الخروج
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openAuth('login')}
                className="h-9.5 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-medium text-white hover:bg-[#1652C9]"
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

  // Dedicated full-screen Forgot Password page view when visiting #forgot
  if (isForgotRoute) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-white text-[#0D1117]">
        <header className="w-full border-b border-[#EEF1F5] bg-white">
          <div className="flex h-14 w-full items-center justify-between gap-6 px-5 sm:px-8 lg:px-12">
            <button
              type="button"
              onClick={() => exitForgotPage(false)}
              className="shrink-0 whitespace-nowrap"
              aria-label="العودة إلى الرئيسية"
            >
              <NumioLogo size="sm" />
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              اشتراك
            </button>
          </div>
        </header>

        <main className="grid w-full flex-1 grid-cols-1 lg:grid-cols-2">
          <div className="flex items-center justify-center px-5 py-10 sm:px-10 lg:px-14">
            <div className="w-full max-w-[400px]">
              <NumioLogo size="sm" />
              <ForgotPasswordView
                onBackToLogin={() => exitForgotPage(true)}
                onOpenSignup={() => {
                  exitForgotPage(false);
                  openAuth('signup');
                }}
              />
            </div>
          </div>

          <div className="hidden flex-col justify-center border-r border-[#EEF1F5] bg-[#F5F7FA] px-10 py-14 lg:flex xl:px-16">
            <div className="max-w-[420px]">
              <h2 className="text-balance text-[26px] font-bold leading-[1.3] tracking-[-0.02em] text-[#0D1117]">
                استرداد سريع وآمن لحسابك في Numio.
              </h2>
              <p className="mt-3 text-[14px] leading-[1.7] text-[#525D6A]">
                إذا ربطت بريدك الإلكتروني برقمك أثناء التسجيل أو من صفحة «حسابي»، نرسل لك كود تحقق
                لتعيين كلمة مرور جديدة خلال ثوانٍ.
              </p>
              <div className="mt-6 space-y-3 border-t border-[#E4E8EE] pt-5 text-[13px] text-[#525D6A]">
                <p>01. أدخل رقمك الشخصي المكون من 11 رقماً.</p>
                <p>02. نتحقق مما إذا كان الرقم مربوطاً ببريد إلكتروني.</p>
                <p>03. أدخل كود التحقق وعيّن كلمة المرور الجديدة.</p>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full flex-col bg-white text-[#0D1117]">
      {/* Compact Full-Width Top Bar */}
      <header className="sticky top-0 z-30 w-full border-b border-[#E4E8EE] bg-white/95 backdrop-blur-sm">
        <div className="flex h-14 w-full items-center justify-between gap-6 px-5 sm:px-8 lg:px-12">
          <a
            href="#top"
            className="shrink-0 whitespace-nowrap focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label="Numio الرئيسية"
          >
            <NumioLogo size="sm" />
          </a>

          <nav
            className="hidden items-center gap-7 text-[13px] font-medium text-[#525D6A] md:flex"
            aria-label="التنقل الرئيسي"
          >
            <a
              href="#features"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              المزايا
            </a>
            <a
              href="#privacy"
              className="shrink-0 whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              الخصوصية
            </a>
            <button
              type="button"
              onClick={() => setInfoModal('download')}
              className="shrink-0 whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              التحميل
            </button>
            <button
              type="button"
              onClick={() => openAuth('forgot')}
              className="shrink-0 whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              استرداد الحساب
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="hidden h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl px-3.5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] sm:inline-flex"
            >
              دخول
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              اشتراك
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="w-full flex-1">
        {/* Compact Full-Bleed Split Hero */}
        <section className="grid min-h-[calc(100dvh-56px)] w-full grid-cols-1 border-b border-[#E4E8EE] bg-white lg:grid-cols-12">
          <div className="flex flex-col justify-center px-5 py-10 sm:px-9 lg:col-span-6 lg:px-12 xl:px-16">
            <p className="text-[12.5px] font-semibold text-[#1D63ED]">
              مراسلة ومكالمات فورية بدون رقم هاتف
            </p>
            <h1 className="mt-3 text-balance text-[clamp(2rem,3.8vw,3.3rem)] font-bold leading-[1.16] tracking-[-0.025em] text-[#0D1117]">
              رسائلك ومكالماتك، بسرعة وببساطة.
            </h1>

            <p className="mt-4 max-w-[48ch] text-[14.5px] leading-[1.75] text-[#525D6A] sm:text-[15.5px]">
              احصل على رقم Numio فريد خلال ثوانٍ وتواصل مع أصدقائك وفريقك عبر الرسائل والمكالمات
              الصوتية والمرئية أو مسح رمز QR في مساحة هادئة وسريعة.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => openAuth('signup')}
                className="inline-flex h-10.5 min-w-[132px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-6 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
              >
                اشتراك
              </button>
              <button
                type="button"
                onClick={() => openAuth('login')}
                className="inline-flex h-10.5 min-w-[132px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-6 text-[14px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#B9C3D1] hover:bg-[#F5F7FA]"
              >
                دخول
              </button>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#EEF1F5] pt-5 text-[12.5px] text-[#687382] tabular-nums">
              <span>رقم فريد من 11 رقماً</span>
              <span aria-hidden="true">·</span>
              <span>مكالمات صوتية وفيديو</span>
              <span aria-hidden="true">·</span>
              <span>إضافة عبر QR Code</span>
            </div>
          </div>

          <div className="flex min-h-[420px] border-t border-[#E4E8EE] lg:col-span-6 lg:border-r lg:border-t-0">
            <ChatPreview
              onStartSignup={() => openAuth('signup')}
              onStartLogin={() => openAuth('login')}
            />
          </div>
        </section>

        {/* Compact 3-Column Feature Band */}
        <section
          id="features"
          className="w-full border-b border-[#E4E8EE] bg-white"
          aria-labelledby="features-heading"
        >
          <h2 id="features-heading" className="sr-only">
            مزايا Numio
          </h2>
          <div className="grid w-full grid-cols-1 divide-y divide-[#EEF1F5] md:grid-cols-3 md:divide-x md:divide-x-reverse md:divide-y-0">
            {CORE_FEATURES.map((feature) => (
              <div
                key={feature.index}
                className="flex flex-col justify-between px-5 py-9 sm:px-9 lg:px-12 lg:py-11"
              >
                <p className="font-brand text-[12px] font-semibold text-[#1D63ED] tabular-nums">
                  {feature.index}
                </p>
                <div className="mt-4 space-y-2">
                  <h3 className="text-[17px] font-semibold text-[#0D1117]">{feature.title}</h3>
                  <p className="max-w-[40ch] text-[13.5px] leading-[1.7] text-[#525D6A]">
                    {feature.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Privacy & Download Band */}
        <section
          id="privacy"
          className="grid w-full grid-cols-1 bg-[#F5F7FA] lg:grid-cols-12"
        >
          <div className="overflow-hidden bg-[#E8EDF3] lg:col-span-7">
            {lifestyleFailed ? (
              <div className="flex aspect-[16/9] h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#EEF4FF] to-[#E6ECF5] p-8 text-center">
                <Smartphone className="h-7 w-7 text-[#1D63ED]" aria-hidden="true" />
                <p className="text-[13.5px] font-medium text-[#0D1117]">
                  Numio على جميع أجهزتك
                </p>
              </div>
            ) : (
              <img
                src={LIFESTYLE_IMAGE}
                alt="استخدام تطبيق Numio على الهاتف بهدوء في ضوء النهار"
                referrerPolicy="no-referrer"
                onError={() => setLifestyleFailed(true)}
                className="aspect-[16/9] h-full w-full object-cover"
              />
            )}
          </div>

          <div className="flex flex-col justify-center px-5 py-10 sm:px-9 lg:col-span-5 lg:border-r lg:border-[#E4E8EE] lg:px-12 lg:py-14">
            <h2 className="text-balance text-[24px] font-bold leading-[1.3] tracking-[-0.015em] text-[#0D1117] sm:text-[28px]">
              محادثاتك لك وحدك، أينما كنت.
            </h2>
            <p className="mt-3 max-w-[44ch] text-[13.5px] leading-[1.75] text-[#525D6A]">
              لا إعلانات ولا تتبع. يمكنك التبديل بين هاتفك وحاسوبك بسلاسة تامة مع بقاء جميع
              رسائلك وجهات اتصالك محفوظة ومزامنة مباشرة.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-[#E4E8EE] pt-5">
              {(['iOS', 'Android', 'سطح المكتب', 'الويب'] as const).map((platform) => (
                <button
                  key={platform}
                  type="button"
                  onClick={() => setInfoModal('download')}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[13px] font-medium text-[#0D1117] transition-colors hover:text-[#1D63ED]"
                >
                  <span>{platform}</span>
                  <ArrowUpLeft className="h-3.5 w-3.5 text-[#687382]" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Minimal Footer (Admin link intentionally removed everywhere except Admin account tab) */}
      <footer className="w-full border-t border-[#EEF1F5] bg-white">
        <div className="flex w-full flex-col items-start justify-between gap-3 px-5 py-5 sm:flex-row sm:items-center sm:px-9 lg:px-12">
          <div className="flex items-center gap-3.5">
            <NumioLogo size="sm" />
            <span className="text-[12.5px] text-[#687382] tabular-nums">© 2026 Numio</span>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-[12.5px] font-medium text-[#525D6A]">
            <button
              type="button"
              onClick={() => openAuth('forgot')}
              className="whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              نسيت كلمة المرور
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('privacy')}
              className="whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              الخصوصية
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('terms')}
              className="whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              الشروط
            </button>
            <button
              type="button"
              onClick={() => setInfoModal('help')}
              className="whitespace-nowrap transition-colors hover:text-[#0D1117]"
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
