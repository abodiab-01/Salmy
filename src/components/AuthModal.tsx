import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { AUTH_EDITORIAL_IMAGE } from '../data/numioData';
import {
  ApiError,
  ApiUser,
  generateNumioNumber,
  loginWithApi,
  signupWithApi,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { NumioLogo } from './NumioLogo';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

export type AuthMode = 'login' | 'signup';

export interface AuthSessionResult {
  mode: 'login' | 'signup';
  token: string;
  user: ApiUser;
}

interface AuthModalProps {
  isOpen: boolean;
  initialMode: AuthMode;
  initialNumber?: string;
  onClose: () => void;
  onSuccess: (session: AuthSessionResult) => void;
}

function splitGroups(raw: string): [string, string, string] {
  const digits = raw.replace(/\D/g, '').slice(0, 11).padEnd(11, '•');
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7, 11)];
}

export function AuthModal({
  isOpen,
  initialMode,
  initialNumber,
  onClose,
  onSuccess,
}: AuthModalProps) {
  const { isEn, tx } = useLanguage();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [editorialFailed, setEditorialFailed] = useState(false);

  // Signup state
  const [generatedNumber, setGeneratedNumber] = useState('');
  const [loadingNumber, setLoadingNumber] = useState(false);
  const [copiedNumber, setCopiedNumber] = useState(false);
  const [signupPassword, setSignupPassword] = useState('');
  const [skipPassword, setSkipPassword] = useState(false);

  // Login state
  const [loginNumber, setLoginNumber] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  // Shared UI state
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const generatedNumberRef = useRef('');
  generatedNumberRef.current = generatedNumber;

  const fetchNewNumber = useCallback(async () => {
    setLoadingNumber(true);
    setCopiedNumber(false);
    setError('');
    try {
      const data = await generateNumioNumber();
      setGeneratedNumber(data.numioNumber);
    } catch (err) {
      setGeneratedNumber('');
      setError(
        err instanceof ApiError
          ? err.message
          : txGlobal(
              'تعذر توليد رقم من البادئات المسموحة حالياً. اضغط «توليد رقم آخر».',
              'Unable to generate a number from allowed prefixes right now. Tap "Generate another".'
            )
      );
    } finally {
      setLoadingNumber(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    setError('');
    setSubmitting(false);
    setShowPassword(false);
    setRequiresTwoFactor(false);
    setTotpCode('');
    if (initialMode === 'signup') {
      if (initialNumber && /^\d{11}$/.test(initialNumber)) {
        setGeneratedNumber(initialNumber);
        setLoadingNumber(false);
      } else {
        void fetchNewNumber();
      }
    }
  }, [isOpen, initialMode, initialNumber, fetchNewNumber]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const switchMode = (next: AuthMode, prefillLoginNumber?: string) => {
    setMode(next);
    setError('');
    setShowPassword(false);
    setRequiresTwoFactor(false);
    setTotpCode('');
    if (prefillLoginNumber) {
      setLoginNumber(prefillLoginNumber);
    }
    if (next === 'signup') {
      void fetchNewNumber();
    }
  };

  const handleCopyNumber = async () => {
    if (!generatedNumber) return;
    try {
      await navigator.clipboard.writeText(generatedNumber);
      setCopiedNumber(true);
      window.setTimeout(() => setCopiedNumber(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || loadingNumber) return;

    if (!/^\d{11}$/.test(generatedNumber)) {
      setError(tx('انتظر توليد رقم Salmy أو اضغط تغيير الرقم.', 'Wait for a Salmy number to generate or tap Generate another.'));
      return;
    }

    if (!skipPassword && signupPassword.length < 6) {
      setError(tx('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل، أو اضغط "تخطي".', 'Password must be at least 6 characters, or tap "Skip".'));
      return;
    }

    setError('');
    setSubmitting(true);

    try {
      const result = await signupWithApi({
        numioNumber: generatedNumber,
        password: skipPassword ? undefined : signupPassword,
      });

      setSignupPassword('');
      onSuccess({ mode: 'signup', token: result.token, user: result.user });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : tx('تعذر إنشاء الحساب حالياً. حاول مرة أخرى.', 'Could not create your account right now. Please try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const cleanNum = toEnglishDigits(loginNumber).replace(/\D/g, '');
    if (!/^\d{1,20}$/.test(cleanNum)) {
      setError(tx('يرجى إدخال رقم Salmy صحيح (أرقام 0-9).', 'Please enter a valid Salmy number (digits 0-9).'));
      return;
    }

    if (!loginPassword) {
      setError(tx('يرجى إدخال كلمة المرور.', 'Please enter your password.'));
      return;
    }

    const cleanTotp = toEnglishDigits(totpCode).replace(/\D/g, '');
    if (requiresTwoFactor && !/^\d{6}$/.test(cleanTotp)) {
      setError(tx('أدخل رمز التحقق المكون من 6 أرقام.', 'Enter the 6-digit verification code.'));
      return;
    }

    setError('');
    setSubmitting(true);

    try {
      const result = await loginWithApi({
        numioNumber: cleanNum,
        password: loginPassword,
        totpCode: requiresTwoFactor ? cleanTotp : undefined,
      });

      if (result.requiresTwoFactor) {
        setRequiresTwoFactor(true);
        setTotpCode('');
        return;
      }

      if (!result.token || !result.user) {
        throw new Error(tx('استجابة غير مكتملة من الخادم.', 'Incomplete response from server.'));
      }

      setLoginPassword('');
      setTotpCode('');
      setRequiresTwoFactor(false);
      onSuccess({ mode: 'login', token: result.token, user: result.user });
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : tx('تعذر تسجيل الدخول حالياً. حاول مرة أخرى.', 'Unable to sign in right now. Please try again.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const cleanLoginDigits = toEnglishDigits(loginNumber).replace(/\D/g, '');
  const livePlateNumber =
    mode === 'signup' ? (loadingNumber ? '' : generatedNumber) : cleanLoginDigits;
  const [pg1, pg2, pg3] = splitGroups(livePlateNumber);

  const sidePanelContent =
    mode === 'signup'
      ? {
          kicker: tx('هوية رقمية مستقلة', 'Independent digital ID'),
          title: tx('رقم واحد يبدأ منه كل تواصلك.', 'One number where every conversation starts.'),
          description: tx(
            'بدون رقم هاتف حقيقي وبدون محادثات افتراضية. حساب نظيف تماماً جاهز لإضافة جهات اتصالك عبر الرقم أو رمز QR.',
            'No real phone number and no demo chats. A clean account ready to add contacts via number or QR code.'
          ),
        }
      : {
          kicker: tx('العودة إلى المساحة الخاصة', 'Back to your private space'),
          title: tx('محادثاتك ومكالماتك في انتظارك.', 'Your chats and calls are waiting.'),
          description: tx(
            'سجّل دخولك برقم Salmy وكلمة المرور للوصول الفوري إلى رسائلك وجهات اتصالك بمزامنة مباشرة.',
            'Sign in with your Salmy number and password for instant access to your messages and contacts in real time.'
          ),
        };

  return (
    <div className="grid min-h-[100dvh] w-full grid-cols-1 bg-white text-[#080B12] lg:grid-cols-12">
      {/* Desktop Obsidian Editorial Plane */}
      <aside className="relative hidden overflow-hidden bg-[#080B12] text-white lg:col-span-5 lg:flex lg:flex-col lg:justify-between">
        {!editorialFailed && (
          <img
            src={AUTH_EDITORIAL_IMAGE}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setEditorialFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-center opacity-75"
          />
        )}
        <div
          className="absolute inset-0 bg-gradient-to-b from-[#080B12]/80 via-[#080B12]/58 to-[#080B12]/94"
          aria-hidden="true"
        />
        <div className="numio-obsidian-grid absolute inset-0 opacity-40" aria-hidden="true" />

        {/* Top brand zone */}
        <div className="relative z-10 flex items-center justify-between px-10 pt-9 xl:px-12">
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 whitespace-nowrap focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4"
            aria-label={tx('العودة إلى الرئيسية', 'Back to home')}
          >
            <NumioLogo size="sm" variant="light" />
          </button>
        </div>

        {/* Bottom editorial headline + live laser-etched plate */}
        <div className="relative z-10 space-y-8 px-10 pb-10 xl:px-12 xl:pb-12">
          <div className="max-w-[380px]">
            <p className="text-[12.5px] font-medium text-[#60A5FA]">{sidePanelContent.kicker}</p>
            <h2 className="mt-2.5 text-balance text-[30px] font-bold leading-[1.18] tracking-[-0.02em] text-white xl:text-[34px]">
              {sidePanelContent.title}
            </h2>
            <p className="mt-3 text-[14px] leading-[1.75] text-white/70">
              {sidePanelContent.description}
            </p>
          </div>

          {/* Live synchronized identity plate */}
          <div className="border-t border-white/15 pt-5">
            <p className="text-[11.5px] text-white/50">
              {mode === 'signup'
                ? tx('الرقم الجاري حجزه', 'Number being reserved')
                : tx('معاينة رقم الهوية', 'Identity number preview')}
            </p>
            <div
              dir="ltr"
              className="font-id mt-2 flex items-center justify-start gap-2.5 text-[22px] font-medium tracking-[0.06em] xl:text-[25px]"
              aria-hidden="true"
            >
              <span className="text-[#60A5FA]">{pg1}</span>
              <span className="h-4 w-px bg-white/20" />
              <span className="text-white">{pg2}</span>
              <span className="h-4 w-px bg-white/20" />
              <span className="text-white">{pg3}</span>
            </div>
          </div>
        </div>
      </aside>

      {/* Primary Form Plane */}
      <div className="flex min-h-[100dvh] w-full flex-col bg-white lg:col-span-7">
        {/* Compact mobile obsidian header bar */}
        <header className="flex h-14 w-full shrink-0 items-center justify-between gap-4 bg-[#080B12] px-5 text-white lg:bg-transparent lg:px-10 lg:pt-4 lg:text-[#080B12] xl:px-14">
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 whitespace-nowrap lg:invisible"
            aria-label={tx('العودة إلى الرئيسية', 'Back to home')}
          >
            <NumioLogo size="sm" variant="light" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium text-white/85 transition-colors hover:bg-white/10 hover:text-white lg:text-[#525D6A] lg:hover:bg-[#F4F5F7] lg:hover:text-[#080B12]"
          >
            <ArrowRight className={`h-4 w-4 ${isEn ? 'rotate-180' : ''}`} aria-hidden="true" />
            <span>{tx('الرئيسية', 'Home')}</span>
          </button>
        </header>

        <main className="flex w-full flex-1 items-center justify-center px-5 py-9 sm:px-10 lg:px-14">
          <div className="w-full max-w-[430px]">
            <div>
                {/* Clean Architectural Underline Mode Switch */}
                <div
                  className="grid grid-cols-2 border-b border-[#E2E6EC]"
                  role="tablist"
                  aria-label={tx('نوع العملية', 'Authentication mode')}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'login'}
                    onClick={() => switchMode('login')}
                    className={`relative -mb-px h-11 whitespace-nowrap border-b-2 text-[14.5px] font-semibold transition-colors duration-150 ${
                      mode === 'login'
                        ? 'border-[#1D63ED] text-[#080B12]'
                        : 'border-transparent text-[#687382] hover:text-[#080B12]'
                    }`}
                  >
                    {tx('تسجيل الدخول', 'Sign in')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'signup'}
                    onClick={() => switchMode('signup')}
                    className={`relative -mb-px h-11 whitespace-nowrap border-b-2 text-[14.5px] font-semibold transition-colors duration-150 ${
                      mode === 'signup'
                        ? 'border-[#1D63ED] text-[#080B12]'
                        : 'border-transparent text-[#687382] hover:text-[#080B12]'
                    }`}
                  >
                    {tx('إنشاء حساب', 'Create account')}
                  </button>
                </div>

                {mode === 'signup' ? (
                  <form onSubmit={handleSignup} className="mt-7 space-y-5" noValidate>
                    <div>
                      <h1
                        id="numio-auth-title"
                        className="text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
                      >
                        {tx('احجز رقمك الشخصي', 'Claim your personal number')}
                      </h1>
                      <p className="mt-1.5 text-[14px] text-[#525D6A]">
                        {tx('تم تخصيص رقم Salmy فريد لك، ويمكنك تغييره قبل إنشاء الحساب.', 'A unique Salmy number has been assigned to you. You can change it before signing up.')}
                      </p>
                    </div>

                    {/* Obsidian Identity Ticket Plate */}
                    <div className="numio-ticket-surface overflow-hidden rounded-xl border border-[#1E2738] p-5 text-white">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-white/60">
                          {tx('رقم Salmy المخصص لك', 'Your assigned Salmy number')}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyNumber()}
                          disabled={!generatedNumber || loadingNumber}
                          className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] font-medium text-white/75 transition-colors hover:text-white disabled:opacity-45"
                        >
                          {copiedNumber ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[#60A5FA]" aria-hidden="true" />
                              <span>{tx('تم النسخ', 'Copied')}</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{tx('نسخ', 'Copy')}</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div
                        dir="ltr"
                        className={`font-id mt-4 flex items-center justify-center gap-2.5 text-[26px] font-medium tracking-[0.06em] sm:text-[30px] transition-opacity ${
                          loadingNumber ? 'opacity-40' : 'opacity-100'
                        }`}
                      >
                        <span className="text-[#60A5FA]">{pg1}</span>
                        <span className="h-5 w-px bg-white/20" aria-hidden="true" />
                        <span className="text-white">{pg2}</span>
                        <span className="h-5 w-px bg-white/20" aria-hidden="true" />
                        <span className="text-white">{pg3}</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => void fetchNewNumber()}
                        disabled={loadingNumber}
                        className="mt-5 inline-flex h-10 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/[0.05] px-3 text-[12.5px] font-medium text-white transition-colors hover:border-white/30 hover:bg-white/[0.1] disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-[#60A5FA] ${loadingNumber ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{tx('توليد رقم آخر', 'Generate another number')}</span>
                      </button>
                    </div>

                    {/* Password with Skip option */}
                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label
                          htmlFor="signup-password"
                          className="text-[13px] font-semibold text-[#080B12]"
                        >
                          {tx('كلمة المرور', 'Password')}
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setSkipPassword((prev) => !prev);
                            setError('');
                          }}
                          className="whitespace-nowrap text-[12.5px] font-medium text-[#1D63ED] hover:underline"
                        >
                          {skipPassword ? tx('تعيين كلمة مرور', 'Set password') : tx('تخطي', 'Skip')}
                        </button>
                      </div>

                      {skipPassword ? (
                        <p className="rounded-lg border border-[#E2E6EC] bg-[#F6F7F9] px-3.5 py-3 text-[13px] text-[#525D6A]">
                          {tx('تم تخطي كلمة المرور مؤقتاً. يمكنك تعيينها لاحقاً من تبويب «حسابي».', 'Password skipped for now. You can set one later in the My Account tab.')}
                        </p>
                      ) : (
                        <div className="relative" dir="ltr">
                          <input
                            id="signup-password"
                            type={showPassword ? 'text' : 'password'}
                            value={signupPassword}
                            onChange={(e) => setSignupPassword(e.target.value)}
                            placeholder={tx('6 أحرف على الأقل', 'At least 6 characters')}
                            autoComplete="new-password"
                            maxLength={128}
                            className="h-12 w-full rounded-lg border border-[#CFD6E0] bg-white pl-4 pr-11 text-left text-[14px] text-[#080B12] placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? tx('إخفاء كلمة المرور', 'Hide password') : tx('إظهار كلمة المرور', 'Show password')}
                            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-[#687382] hover:text-[#080B12]"
                          >
                            {showPassword ? (
                              <EyeOff className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    {error && (
                      <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                        {error}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={submitting || loadingNumber}
                      className="h-12 w-full rounded-lg bg-[#1D63ED] px-5 text-[14.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:opacity-55"
                    >
                      {submitting ? tx('جاري الإنشاء...', 'Creating...') : tx('إنشاء الحساب والدخول', 'Create account & sign in')}
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleLogin} className="mt-7 space-y-5" noValidate>
                    {requiresTwoFactor ? (
                      <>
                        <div className="flex items-start gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#DCE5F5] bg-[#EFF4FF] text-[#1D63ED]">
                            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                          </div>
                          <div>
                            <h1
                              id="numio-auth-title"
                              className="text-[26px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
                            >
                              {tx('التحقق الثنائي', 'Two-factor verification')}
                            </h1>
                            <p className="mt-1.5 text-[14px] text-[#525D6A]">
                              {tx('أدخل الرمز المكون من 6 أرقام من تطبيق المصادقة الخاص بك.', 'Enter the 6-digit code from your authenticator app.')}
                            </p>
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="login-totp-code"
                            className="mb-1.5 block text-[13px] font-semibold text-[#080B12]"
                          >
                            {tx('رمز التحقق', 'Verification code')}
                          </label>
                          <input
                            id="login-totp-code"
                            type="text"
                            inputMode="numeric"
                            dir="ltr"
                            maxLength={6}
                            autoComplete="one-time-code"
                            autoFocus
                            value={totpCode}
                            onChange={(e) => {
                              setTotpCode(
                                toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 6)
                              );
                              setError('');
                            }}
                            placeholder="123456"
                            className="font-id h-13 w-full rounded-lg border border-[#CFD6E0] bg-white px-4 text-center text-[22px] font-semibold tracking-[0.28em] text-[#080B12] placeholder:font-normal placeholder:tracking-[0.16em] placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                          />
                        </div>

                        {error && (
                          <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                            {error}
                          </p>
                        )}

                        <button
                          type="submit"
                          disabled={submitting}
                          className="h-12 w-full rounded-lg bg-[#1D63ED] px-5 text-[14.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:opacity-55"
                        >
                          {submitting ? tx('جاري التحقق...', 'Verifying...') : tx('تأكيد الدخول', 'Verify & sign in')}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setRequiresTwoFactor(false);
                            setTotpCode('');
                            setError('');
                          }}
                          className="h-10 w-full rounded-lg text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F6F7F9] hover:text-[#080B12]"
                        >
                          {tx('العودة لتعديل الرقم أو كلمة المرور', 'Back to edit number or password')}
                        </button>
                      </>
                    ) : (
                      <>
                        <div>
                          <h1
                            id="numio-auth-title"
                            className="text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
                          >
                            {tx('مرحباً بعودتك', 'Welcome back')}
                          </h1>
                          <p className="mt-1.5 text-[14px] text-[#525D6A]">
                            {tx('أدخل رقم Salmy وكلمة المرور للوصول إلى حسابك.', 'Enter your Salmy number and password to access your account.')}
                          </p>
                        </div>

                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <label
                              htmlFor="login-numio-number"
                              className="text-[13px] font-semibold text-[#080B12]"
                            >
                              {tx('رقم Salmy', 'Salmy number')}
                            </label>
                            <span
                              dir="ltr"
                              className="font-id text-[11.5px] text-[#687382]"
                            >
                              {cleanLoginDigits.length > 0
                                ? tx(`${cleanLoginDigits.length} خانة`, `${cleanLoginDigits.length} digits`)
                                : '0-9'}
                            </span>
                          </div>
                          <input
                            id="login-numio-number"
                            type="text"
                            inputMode="numeric"
                            dir="ltr"
                            value={loginNumber}
                            onChange={(e) => {
                              setLoginNumber(
                                toEnglishDigits(e.target.value)
                                  .replace(/[^\d\s]/g, '')
                                  .slice(0, 24)
                              );
                              setError('');
                            }}
                            placeholder="01188265411"
                            autoComplete="username"
                            className="font-id h-12 w-full rounded-lg border border-[#CFD6E0] bg-white px-4 text-left text-[16px] font-medium tracking-[0.06em] text-[#080B12] placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                          />
                          <div className="mt-2 flex items-center gap-1" dir="ltr" aria-hidden="true">
                            {Array.from({ length: 11 }).map((_, idx) => (
                              <span
                                key={idx}
                                className={`h-[2px] flex-1 transition-colors duration-150 ${
                                  idx < Math.min(cleanLoginDigits.length, 11) ? 'bg-[#1D63ED]' : 'bg-[#E4E8EE]'
                                }`}
                              />
                            ))}
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5">
                            <label
                              htmlFor="login-password"
                              className="text-[13px] font-semibold text-[#080B12]"
                            >
                              {tx('كلمة المرور', 'Password')}
                            </label>
                          </div>
                          <div className="relative" dir="ltr">
                            <input
                              id="login-password"
                              type={showPassword ? 'text' : 'password'}
                              value={loginPassword}
                              onChange={(e) => setLoginPassword(e.target.value)}
                              placeholder="••••••••"
                              autoComplete="current-password"
                              maxLength={128}
                              className="h-12 w-full rounded-lg border border-[#CFD6E0] bg-white pl-4 pr-11 text-left text-[14px] text-[#080B12] placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((prev) => !prev)}
                              aria-label={showPassword ? tx('إخفاء كلمة المرور', 'Hide password') : tx('إظهار كلمة المرور', 'Show password')}
                              className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-[#687382] hover:text-[#080B12]"
                            >
                              {showPassword ? (
                                <EyeOff className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <Eye className="h-4 w-4" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        {error && (
                          <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                            {error}
                          </p>
                        )}

                        <button
                          type="submit"
                          disabled={submitting}
                          className="h-12 w-full rounded-lg bg-[#080B12] px-5 text-[14.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1D63ED] disabled:opacity-55"
                        >
                          {submitting ? tx('جاري الدخول...', 'Signing in...') : tx('دخول', 'Sign in')}
                        </button>
                      </>
                    )}
                  </form>
                )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
