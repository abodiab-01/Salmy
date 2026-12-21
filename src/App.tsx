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
import { ApiUser, logoutWithApi } from './lib/api';

export default function App() {
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signup');
  const [infoModal, setInfoModal] = useState<InfoModalType | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activeUser, setActiveUser] = useState<ApiUser | null>(null);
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
    if (token) {
      await logoutWithApi(token).catch(() => {
        // Session cleared locally even if network disconnects.
      });
    }
  };

  // Dedicated full-screen Admin Dashboard when visiting #admin
  if (isAdminRoute) {
    return <AdminDashboard onBackToApp={exitAdminPage} />;
  }

  // Immediately show the main Chats app screen after Login or Signup
  if (authToken && activeUser) {
    return (
      <NumioAppShell
        token={authToken}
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
      {/* Full-Width Top Bar — 3-Zone Contract */}
      <header className="sticky top-0 z-30 w-full border-b border-[#EEF1F5] bg-white/95 backdrop-blur-sm">
        <div className="flex h-16 w-full items-center justify-between gap-8 px-5 sm:px-10 lg:px-14">
          <a
            href="#top"
            className="whitespace-nowrap shrink-0 focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label="Numio الرئيسية"
          >
            <NumioLogo />
          </a>

          <nav
            className="hidden items-center gap-7 text-[14px] font-medium text-[#525D6A] md:flex"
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

          <button
            type="button"
            onClick={() => openAuth('signup')}
            className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
          >
            اشتراك
          </button>
        </div>
      </header>

      <main id="top" className="w-full flex-1">
        {/* Full-Screen Fluid Hero Split */}
        <section className="flex min-h-[calc(100dvh-64px)] w-full items-center px-5 py-12 sm:px-10 lg:px-14">
          <div className="grid w-full grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-14">
            {/* Primary Copy & Dual Actions (Login + Signup) */}
            <div className="lg:col-span-6">
              <h1 className="text-balance text-[clamp(2.35rem,4.6vw,4rem)] font-bold leading-[1.16] tracking-[-0.02em] text-[#0D1117]">
                رسائلك، بسرعة وببساطة.
              </h1>

              <p className="mt-5 max-w-[52ch] text-[16px] leading-[1.75] text-[#525D6A] sm:text-[17px]">
                احصل على رقم خاص بك في Numio خلال ثوانٍ وتواصل مع أصدقائك وفريقك في مساحة واحدة
                هادئة وسريعة دون مشاركة رقم هاتفك.
              </p>

              {/* Two Requested Compact Buttons: Signup & Login */}
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => openAuth('signup')}
                  className="inline-flex h-12 min-w-[144px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-7 text-[15px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
                >
                  اشتراك
                </button>
                <button
                  type="button"
                  onClick={() => openAuth('login')}
                  className="inline-flex h-12 min-w-[144px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-7 text-[15px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#B9C3D1] hover:bg-[#F5F7FA]"
                >
                  دخول
                </button>
              </div>

              {/* Clean unboxed metadata (zero pills) */}
              <div className="mt-7 flex flex-wrap items-center gap-2 text-[13px] text-[#687382]">
                <span>رقم فريد لكل مستخدم</span>
                <span aria-hidden="true">·</span>
                <span>iOS · Android · الويب</span>
                <span aria-hidden="true">·</span>
                <span>تشفير كامل</span>
              </div>
            </div>

            {/* Interactive Chat Preview */}
            <div className="lg:col-span-6">
              <ChatPreview authToken={null} />
            </div>
          </div>
        </section>

        {/* Full-Width 3-Column Feature Strip */}
        <section
          id="features"
          className="w-full border-t border-[#EEF1F5] bg-white"
          aria-labelledby="features-heading"
        >
          <div className="w-full px-5 py-16 sm:px-10 lg:px-14">
            <h2 id="features-heading" className="sr-only">
              مزايا Numio
            </h2>
            <div className="grid w-full grid-cols-1 gap-8 md:grid-cols-3 md:gap-12">
              {CORE_FEATURES.map((feature) => (
                <div key={feature.index} className="space-y-2">
                  <p className="font-brand text-[13px] font-semibold text-[#1D63ED] tabular-nums">
                    {feature.index}
                  </p>
                  <h3 className="text-[19px] font-semibold text-[#0D1117]">{feature.title}</h3>
                  <p className="max-w-[40ch] text-[15px] leading-[1.7] text-[#525D6A]">
                    {feature.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Full-Width Calm Privacy & Download Band */}
        <section id="privacy" className="w-full border-t border-[#EEF1F5] bg-[#F5F7FA]">
          <div className="w-full px-5 py-16 sm:px-10 lg:px-14 lg:py-20">
            <div className="grid w-full grid-cols-1 items-stretch gap-10 lg:grid-cols-12 lg:gap-14">
              <div className="overflow-hidden rounded-[22px] bg-[#E8EDF3] lg:col-span-7">
                {lifestyleFailed ? (
                  <div className="flex aspect-[16/9] h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#EEF4FF] to-[#E6ECF5] p-6 text-center">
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

              <div className="flex flex-col justify-center lg:col-span-5">
                <h2 className="text-balance text-[26px] font-bold leading-[1.3] tracking-[-0.015em] text-[#0D1117] sm:text-[32px]">
                  محادثاتك لك وحدك، أينما كنت.
                </h2>
                <p className="mt-4 max-w-[46ch] text-[15px] leading-[1.75] text-[#525D6A]">
                  لا إعلانات ولا تتبع. يمكنك التبديل بين هاتفك وحاسوبك بسلاسة تامة مع بقاء جميع
                  رسائلك محفوظة ومحمية.
                </p>

                <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[#E4E8EE] pt-5">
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
