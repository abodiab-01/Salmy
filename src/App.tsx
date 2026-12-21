import { useEffect, useState } from 'react';
import { ArrowUpLeft, Check, CheckCircle2, Copy, Settings, Smartphone } from 'lucide-react';
import { AccountModal } from './components/AccountModal';
import { AuthModal, AuthMode, AuthSessionResult } from './components/AuthModal';
import { ChatPreview } from './components/ChatPreview';
import { ForgotPasswordView } from './components/ForgotPasswordView';
import { InfoModal } from './components/InfoModal';
import { NumioLogo } from './components/NumioLogo';
import { CORE_FEATURES, InfoModalType, LIFESTYLE_IMAGE } from './data/numioData';
import { ApiUser, logoutWithApi } from './lib/api';

export default function App() {
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signup');
  const [accountOpen, setAccountOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<InfoModalType | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [activeUser, setActiveUser] = useState<ApiUser | null>(null);
  const [copiedBannerNumber, setCopiedBannerNumber] = useState(false);
  const [lifestyleFailed, setLifestyleFailed] = useState(false);
  const [isForgotRoute, setIsForgotRoute] = useState(
    () => typeof window !== 'undefined' && window.location.hash === '#forgot'
  );

  useEffect(() => {
    const syncHash = () => {
      setIsForgotRoute(window.location.hash === '#forgot');
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);

  const openAuth = (mode: AuthMode) => {
    if (mode === 'forgot') {
      window.location.hash = '#forgot';
      setIsForgotRoute(true);
      setAuthOpen(false);
      return;
    }
    if (window.location.hash === '#forgot') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsForgotRoute(false);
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
  };

  const handleLogout = async () => {
    const token = authToken;
    setAuthToken(null);
    setActiveUser(null);
    setAccountOpen(false);
    if (token) {
      await logoutWithApi(token).catch(() => {
        // Session cleared locally even if network disconnects.
      });
    }
  };

  const handleCopyBannerNumber = async () => {
    if (!activeUser) return;
    try {
      await navigator.clipboard.writeText(activeUser.numioNumber);
      setCopiedBannerNumber(true);
      window.setTimeout(() => setCopiedBannerNumber(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  // Dedicated Forgot Password page view when visiting #forgot
  if (isForgotRoute) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] text-[#0D1117] flex flex-col">
        <header className="border-b border-[#E4E8EE] bg-white">
          <div className="mx-auto flex h-16 max-w-[1080px] items-center justify-between gap-8 px-5 sm:px-8">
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

        <main className="flex flex-1 items-center justify-center px-5 py-12">
          <div className="w-full max-w-[440px] rounded-[24px] border border-[#E4E8EE] bg-white p-6 shadow-[0_20px_50px_-28px_rgba(13,17,23,0.16)] sm:p-7">
            <NumioLogo size="sm" />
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
    );
  }

  return (
    <div className="min-h-screen bg-white text-[#0D1117] flex flex-col">
      {/* Top Bar — 3-Zone Contract: Brand Wordmark · Concise Links · 1 Primary Action */}
      <header className="sticky top-0 z-30 border-b border-[#EEF1F5] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1080px] items-center justify-between gap-8 px-5 sm:px-8">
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
            onClick={() => (activeUser ? void handleLogout() : openAuth('signup'))}
            className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
          >
            {activeUser ? 'خروج' : 'اشتراك'}
          </button>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Compact Messaging-Style Hero Split */}
        <section className="mx-auto max-w-[1080px] px-5 pt-12 pb-16 sm:px-8 lg:pt-16 lg:pb-20">
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12 lg:gap-10">
            {/* Primary Copy & Dual Actions (Login + Signup) */}
            <div className="lg:col-span-6">
              {activeUser && (
                <div className="mb-5 flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-2xl border border-[#DCE6FA] bg-[#F4F8FF] px-3.5 py-2.5 text-[13px] text-[#0D1117]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
                  <span>رقمك:</span>
                  <span className="font-bold tracking-[0.03em] tabular-nums" dir="ltr">
                    {activeUser.numioNumber}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyBannerNumber()}
                    aria-label="نسخ رقم Numio"
                    className="inline-flex items-center gap-1 text-[#525D6A] hover:text-[#0D1117]"
                  >
                    {copiedBannerNumber ? (
                      <Check className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                  <span aria-hidden="true" className="text-[#BCC8DC]">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => setAccountOpen(true)}
                    className="inline-flex items-center gap-1 whitespace-nowrap font-medium text-[#1D63ED] hover:underline"
                  >
                    <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>الحساب</span>
                  </button>
                </div>
              )}

              <h1 className="text-balance text-[clamp(2.25rem,4.4vw,3.5rem)] font-bold leading-[1.18] tracking-[-0.02em] text-[#0D1117]">
                رسائلك، بسرعة وببساطة.
              </h1>

              <p className="mt-4 max-w-[46ch] text-[16px] leading-[1.7] text-[#525D6A]">
                احصل على رقم خاص بك في Numio خلال ثوانٍ وتواصل مع أصدقائك وفريقك في مساحة واحدة
                هادئة وسريعة دون مشاركة رقم هاتفك.
              </p>

              {/* Two Requested Compact Buttons: Signup & Login */}
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => openAuth('signup')}
                  className="inline-flex h-11 min-w-[132px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-[#1D63ED] px-6 text-[15px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9]"
                >
                  اشتراك
                </button>
                <button
                  type="button"
                  onClick={() => openAuth('login')}
                  className="inline-flex h-11 min-w-[132px] shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-6 text-[15px] font-medium text-[#0D1117] transition-colors duration-150 hover:border-[#B9C3D1] hover:bg-[#F5F7FA]"
                >
                  دخول
                </button>
              </div>

              {/* Clean unboxed metadata (zero pills) */}
              <div className="mt-6 flex flex-wrap items-center gap-2 text-[13px] text-[#687382]">
                <span>رقم فريد لكل مستخدم</span>
                <span aria-hidden="true">·</span>
                <span>iOS · Android · الويب</span>
                <span aria-hidden="true">·</span>
                <span>تشفير كامل</span>
              </div>
            </div>

            {/* Interactive Compact Chat Preview */}
            <div className="lg:col-span-6">
              <ChatPreview authToken={authToken} />
            </div>
          </div>
        </section>

        {/* Compact 3-Column Feature Strip */}
        <section
          id="features"
          className="border-t border-[#EEF1F5] bg-white"
          aria-labelledby="features-heading"
        >
          <div className="mx-auto max-w-[1080px] px-5 py-14 sm:px-8">
            <h2 id="features-heading" className="sr-only">
              مزايا Numio
            </h2>
            <div className="grid grid-cols-1 gap-8 md:grid-cols-3 md:gap-10">
              {CORE_FEATURES.map((feature) => (
                <div key={feature.index} className="space-y-2">
                  <p className="font-brand text-[13px] font-semibold text-[#1D63ED] tabular-nums">
                    {feature.index}
                  </p>
                  <h3 className="text-[18px] font-semibold text-[#0D1117]">{feature.title}</h3>
                  <p className="max-w-[34ch] text-[14px] leading-[1.7] text-[#525D6A]">
                    {feature.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Calm Privacy & Download Band */}
        <section id="privacy" className="border-t border-[#EEF1F5] bg-[#F5F7FA]">
          <div className="mx-auto max-w-[1080px] px-5 py-14 sm:px-8 lg:py-16">
            <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-12">
              <div className="overflow-hidden rounded-[20px] bg-[#E8EDF3] lg:col-span-6">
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

              <div className="flex flex-col justify-center lg:col-span-6">
                <h2 className="text-balance text-[24px] font-bold leading-[1.3] tracking-[-0.015em] text-[#0D1117] sm:text-[28px]">
                  محادثاتك لك وحدك، أينما كنت.
                </h2>
                <p className="mt-3 max-w-[44ch] text-[15px] leading-[1.7] text-[#525D6A]">
                  لا إعلانات ولا تتبع. يمكنك التبديل بين هاتفك وحاسوبك بسلاسة تامة مع بقاء جميع
                  رسائلك محفوظة ومحمية.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[#E4E8EE] pt-5">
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

      {/* Quiet Minimal Footer */}
      <footer className="border-t border-[#EEF1F5] bg-white">
        <div className="mx-auto flex max-w-[1080px] flex-col items-start justify-between gap-4 px-5 py-7 sm:flex-row sm:items-center sm:px-8">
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
          </div>
        </div>
      </footer>

      <AuthModal
        isOpen={authOpen}
        initialMode={authMode}
        onClose={() => setAuthOpen(false)}
        onSuccess={handleAuthSuccess}
      />
      <AccountModal
        isOpen={accountOpen}
        token={authToken}
        user={activeUser}
        onClose={() => setAccountOpen(false)}
        onUserUpdated={(updated) => setActiveUser(updated)}
      />
      <InfoModal type={infoModal} onClose={() => setInfoModal(null)} />
    </div>
  );
}
