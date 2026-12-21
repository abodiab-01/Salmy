import { useEffect, useState } from 'react';
import { ArrowUpLeft, Smartphone } from 'lucide-react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal, AuthMode, AuthSessionResult } from './components/AuthModal';
import { ChatPreview } from './components/ChatPreview';
import { ForgotPasswordView } from './components/ForgotPasswordView';
import { InfoModal } from './components/InfoModal';
import { NumioAppShell } from './components/NumioAppShell';
import { NumioLogo } from './components/NumioLogo';
import { CORE_FEATURES, InfoModalType, LIFESTYLE_IMAGE } from './data/numioData';
import { ApiUser, logoutWithApi, restoreSession } from './lib/api';
import { clearAttachmentBlobCache } from './components/MessageAttachment';

export default function App() {
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signup');
  const [infoModal, setInfoModal] = useState<InfoModalType | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activeUser, setActiveUser] = useState<ApiUser | null>(null);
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

  const openAdminPage = () => {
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
    clearAttachmentBlobCache();
    await logoutWithApi(token).catch(() => {
      // Session cleared locally even if network disconnects.
    });
  };

  // Dedicated full-screen Admin Dashboard when visiting #admin
  if (isAdminRoute) {
    return <AdminDashboard onBackToApp={exitAdminPage} />;
  }

  // Wait briefly for server HttpOnly session restore to avoid flashing the landing page
  if (restoringSession && !isForgotRoute) {
    return (
      <div className="flex min-h-[100dvh] w-full flex-col items-center justify-center gap-4 bg-white text-[#0D1117]">
        <NumioLogo />
        <p className="text-[13px] text-[#687382]">جاري استعادة جلستك...</p>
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
        onDismissWelcome={() => setJustSignedUp(false)}
        onUserUpdated={(updated) => setActiveUser(updated)}
        onLogout={() => void handleLogout()}
      />
    );
  }

  // Dedicated full-screen Forgot Password page view when visiting #forgot
  if (isForgotRoute) {
    return (
      <div className="min-h-screen w-full bg-white text-[#0D1117] flex flex-col">
        <header className="w-full border-b border-[#EEF1F5] bg-white">
          <div className="flex h-16 w-full items-center justify-between gap-8 px-5 sm:px-10 lg:px-14">
            <button
              type="button"
              onClick={() => exitForgotPage(false)}
              className="whitespace-nowrap shrink-0"
              aria-label="العودة إلى الرئيسية"
            >
              <NumioLogo />
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              اشتراك
            </button>
          </div>
        </header>

        <main className="grid w-full flex-1 grid-cols-1 lg:grid-cols-2">
          <div className="flex items-center justify-center px-5 py-12 sm:px-12 lg:px-16">
            <div className="w-full max-w-[440px]">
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

          <div className="hidden flex-col justify-center border-r border-[#EEF1F5] bg-[#F5F7FA] px-12 py-16 lg:flex xl:px-20">
            <div className="max-w-[460px]">
              <h2 className="text-balance text-[30px] font-bold leading-[1.3] tracking-[-0.02em] text-[#0D1117]">
                استرداد سريع وآمن لحسابك في Numio.
              </h2>
              <p className="mt-4 text-[15px] leading-[1.75] text-[#525D6A]">
                إذا ربطت بريدك الإلكتروني برقمك أثناء التسجيل أو من صفحة «حسابي»، نرسل لك كود تحقق
                لتعيين كلمة مرور جديدة خلال ثوانٍ.
              </p>
              <div className="mt-8 space-y-4 border-t border-[#E4E8EE] pt-6 text-[14px] text-[#525D6A]">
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
    <div className="min-h-screen w-full bg-white text-[#0D1117] flex flex-col">
      {/* Full-Width Top Bar */}
      <header className="sticky top-0 z-30 w-full border-b border-[#E4E8EE] bg-white/95 backdrop-blur-sm">
        <div className="flex h-16 w-full items-center justify-between gap-6 px-5 sm:px-8 lg:px-12">
          <a
            href="#top"
            className="whitespace-nowrap shrink-0 focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label="Numio الرئيسية"
          >
            <NumioLogo />
          </a>

          <nav
            className="hidden items-center gap-8 text-[14px] font-medium text-[#525D6A] md:flex"
            aria-label="التنقل الرئيسي"
          >
            <a
              href="#features"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0D1117]"
            >
              المزايا
            </a>
            <a
              href="#privacy"
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0D1117]"
            >
              الخصوصية
            </a>
            <button
              type="button"
              onClick={() => setInfoModal('download')}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0D1117]"
            >
              التحميل
            </button>
            <button
              type="button"
              onClick={() => openAuth('forgot')}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-[#0D1117]"
            >
              استرداد الحساب
            </button>
          </nav>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => openAuth('login')}
              className="hidden h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl px-4 text-[14px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA] sm:inline-flex"
            >
              دخول
            </button>
            <button
              type="button"
              onClick={() => openAuth('signup')}
              className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
            >
              اشتراك
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="w-full flex-1">
        {/* Full-Bleed Edge-to-Edge Split Hero (Zero Cards) */}
        <section className="grid min-h-[calc(100dvh-64px)] w-full grid-cols-1 border-b border-[#E4E8EE] bg-white lg:grid-cols-12">
          {/* Primary Copy & Dual Actions */}
          <div className="flex flex-col justify-center px-5 py-14 sm:px-10 lg:col-span-6 lg:px-14 xl:px-20">
            <p className="text-[13px] font-semibold text-[#1D63ED]">
              مراسلة فورية بدون رقم هاتف
            </p>
            <h1 className="mt-4 text-balance text-[clamp(2.5rem,5vw,4.35rem)] font-bold leading-[1.12] tracking-[-0.025em] text-[#0D1117]">
              رسائلك، بسرعة وببساطة.
            </h1>

            <p className="mt-5 max-w-[50ch] text-[16px] leading-[1.8] text-[#525D6A] sm:text-[18px]">
              احصل على رقم Numio فريد خلال ثوانٍ وتواصل مع أصدقائك وفريقك عبر المحادثة أو مسح
              رمز QR في مساحة هادئة وسريعة.
            </p>

            {/* Compact Primary Dual Actions: Signup & Login */}
            <div className="mt-9 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => openAuth('signup')}
                className="inline-flex h-12 min-w-[148px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-7 text-[15px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
              >
                اشتراك
              </button>
              <button
                type="button"
                onClick={() => openAuth('login')}
                className="inline-flex h-12 min-w-[148px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-7 text-[15px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#B9C3D1] hover:bg-[#F5F7FA]"
              >
                دخول
              </button>
            </div>

            {/* Clean Unboxed Specs */}
            <div className="mt-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[#EEF1F5] pt-6 text-[13px] text-[#687382] tabular-nums">
              <span>رقم فريد من 11 رقماً</span>
              <span aria-hidden="true">·</span>
              <span>إضافة عبر QR Code</span>
              <span aria-hidden="true">·</span>
              <span>iOS · Android · الويب</span>
            </div>
          </div>

          {/* Flat Full-Height Interactive Chat Pane */}
          <div className="flex min-h-[460px] border-t border-[#E4E8EE] lg:col-span-6 lg:border-r lg:border-t-0">
            <ChatPreview authToken={null} />
          </div>
        </section>

        {/* Full-Width 3-Column Feature Band with Hairline Dividers (Zero Cards) */}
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
                className="flex flex-col justify-between px-5 py-12 sm:px-10 lg:px-14 lg:py-16"
              >
                <p className="font-brand text-[13px] font-semibold text-[#1D63ED] tabular-nums">
                  {feature.index}
                </p>
                <div className="mt-6 space-y-2.5">
                  <h3 className="text-[20px] font-semibold text-[#0D1117]">{feature.title}</h3>
                  <p className="max-w-[40ch] text-[15px] leading-[1.75] text-[#525D6A]">
                    {feature.description}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Full-Bleed Edge-to-Edge Privacy & Download Band (Zero Cards) */}
        <section
          id="privacy"
          className="grid w-full grid-cols-1 bg-[#F5F7FA] lg:grid-cols-12"
        >
          <div className="overflow-hidden bg-[#E8EDF3] lg:col-span-7">
            {lifestyleFailed ? (
              <div className="flex aspect-[16/9] h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#EEF4FF] to-[#E6ECF5] p-8 text-center">
                <Smartphone className="h-8 w-8 text-[#1D63ED]" aria-hidden="true" />
                <p className="text-[14px] font-medium text-[#0D1117]">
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

          <div className="flex flex-col justify-center px-5 py-14 sm:px-10 lg:col-span-5 lg:border-r lg:border-[#E4E8EE] lg:px-14 lg:py-20">
            <h2 className="text-balance text-[28px] font-bold leading-[1.28] tracking-[-0.015em] text-[#0D1117] sm:text-[34px]">
              محادثاتك لك وحدك، أينما كنت.
            </h2>
            <p className="mt-4 max-w-[46ch] text-[15px] leading-[1.8] text-[#525D6A]">
              لا إعلانات ولا تتبع. يمكنك التبديل بين هاتفك وحاسوبك بسلاسة تامة مع بقاء جميع
              رسائلك وجهات اتصالك محفوظة ومزامنة مباشرة.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[#E4E8EE] pt-6">
              {(['iOS', 'Android', 'سطح المكتب', 'الويب'] as const).map((platform) => (
                <button
                  key={platform}
                  type="button"
                  onClick={() => setInfoModal('download')}
                  className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-[14px] font-medium text-[#0D1117] transition-colors hover:text-[#1D63ED]"
                >
                  <span>{platform}</span>
                  <ArrowUpLeft className="h-3.5 w-3.5 text-[#687382]" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Full-Width Quiet Minimal Footer */}
      <footer className="w-full border-t border-[#EEF1F5] bg-white">
        <div className="flex w-full flex-col items-start justify-between gap-4 px-5 py-7 sm:flex-row sm:items-center sm:px-10 lg:px-14">
          <div className="flex items-center gap-4">
            <NumioLogo size="sm" />
            <span className="text-[13px] text-[#687382] tabular-nums">© 2026 Numio</span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-[13px] font-medium text-[#525D6A]">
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
            <button
              type="button"
              onClick={openAdminPage}
              className="whitespace-nowrap transition-colors hover:text-[#0D1117]"
            >
              لوحة التحكم
            </button>
          </div>
        </div>
      </footer>

      <AuthModal
        isOpen={authOpen}
        initialMode={authMode}
        onClose={() => setAuthOpen(false)}
        onSuccess={handleAuthSuccess}
      />
      <InfoModal type={infoModal} onClose={() => setInfoModal(null)} />
    </div>
  );
}
