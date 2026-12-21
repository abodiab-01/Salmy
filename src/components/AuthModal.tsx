import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Mail,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  ApiError,
  ApiUser,
  generateNumioNumber,
  loginWithApi,
  signupWithApi,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { ForgotPasswordView } from './ForgotPasswordView';
import { NumioLogo } from './NumioLogo';

export type AuthMode = 'login' | 'signup' | 'forgot';

export interface AuthSessionResult {
  mode: 'login' | 'signup';
  token: string;
  user: ApiUser;
}

interface AuthModalProps {
  isOpen: boolean;
  initialMode: AuthMode;
  onClose: () => void;
  onSuccess: (session: AuthSessionResult) => void;
}

export function AuthModal({ isOpen, initialMode, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);

  // Signup state
  const [generatedNumber, setGeneratedNumber] = useState('');
  const [allowedPrefixes, setAllowedPrefixes] = useState<string[]>(['01']);
  const [loadingNumber, setLoadingNumber] = useState(false);
  const [copiedNumber, setCopiedNumber] = useState(false);
  const [signupPassword, setSignupPassword] = useState('');
  const [skipPassword, setSkipPassword] = useState(false);
  const [showEmailField, setShowEmailField] = useState(false);
  const [optionalEmail, setOptionalEmail] = useState('');

  // Login state
  const [loginNumber, setLoginNumber] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  // Shared UI state
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const fetchNewNumber = useCallback(async () => {
    setLoadingNumber(true);
    setCopiedNumber(false);
    setError('');
    try {
      const data = await generateNumioNumber();
      if (Array.isArray(data.allowedPrefixes) && data.allowedPrefixes.length > 0) {
        setAllowedPrefixes(data.allowedPrefixes);
      }
      setGeneratedNumber(data.numioNumber);
    } catch {
      const pool = allowedPrefixes.length > 0 ? allowedPrefixes : ['01'];
      const prefix = pool[Math.floor(Math.random() * pool.length)];
      const fallback = `${prefix}${Math.floor(Math.random() * 1_000_000_000)
        .toString()
        .padStart(9, '0')}`;
      setGeneratedNumber(fallback);
    } finally {
      setLoadingNumber(false);
    }
  }, [allowedPrefixes]);

  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    setError('');
    setSubmitting(false);
    setShowPassword(false);
    setRequiresTwoFactor(false);
    setTotpCode('');
    if (initialMode === 'signup' && !generatedNumber) {
      void fetchNewNumber();
    }
  }, [isOpen, initialMode, generatedNumber, fetchNewNumber]);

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
    if (next === 'signup' && !generatedNumber) {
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
      setError('انتظر توليد رقم Numio أو اضغط تغيير الرقم.');
      return;
    }

    if (allowedPrefixes.length > 0 && !allowedPrefixes.includes(generatedNumber.slice(0, 2))) {
      setError('بداية الرقم تغيّرت. اضغط "تغيير الرقم" للحصول على رقم جديد.');
      return;
    }

    if (!skipPassword && signupPassword.length < 6) {
      setError('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل، أو اضغط "تخطي".');
      return;
    }

    const trimmedEmail = optionalEmail.trim();
    if (showEmailField && trimmedEmail) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setError('يرجى إدخال بريد إلكتروني صحيح أو ترك الخانة فارغة.');
        return;
      }
    }

    setError('');
    setSubmitting(true);

    try {
      const result = await signupWithApi({
        numioNumber: generatedNumber,
        password: skipPassword ? undefined : signupPassword,
        email: showEmailField && trimmedEmail ? trimmedEmail : undefined,
      });

      setSignupPassword('');
      setOptionalEmail('');
      onSuccess({ mode: 'signup', token: result.token, user: result.user });
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'تعذر إنشاء الحساب حالياً. حاول مرة أخرى.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const cleanNum = toEnglishDigits(loginNumber).replace(/\D/g, '');
    if (!/^\d{11}$/.test(cleanNum)) {
      setError('يرجى إدخال رقم Numio صحيح مكون من 11 رقماً.');
      return;
    }

    if (!loginPassword) {
      setError('يرجى إدخال كلمة المرور.');
      return;
    }

    const cleanTotp = toEnglishDigits(totpCode).replace(/\D/g, '');
    if (requiresTwoFactor && !/^\d{6}$/.test(cleanTotp)) {
      setError('أدخل رمز التحقق المكون من 6 أرقام.');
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
        throw new Error('استجابة غير مكتملة من الخادم.');
      }

      setLoginPassword('');
      setTotpCode('');
      setRequiresTwoFactor(false);
      onSuccess({ mode: 'login', token: result.token, user: result.user });
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'تعذر تسجيل الدخول حالياً. حاول مرة أخرى.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-auth-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[400px] rounded-[20px] border border-[#E4E8EE] bg-white p-5 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)]">
        <div className="flex items-center justify-between gap-4">
          <NumioLogo size="sm" />
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق النافذة"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {mode === 'forgot' ? (
          <ForgotPasswordView
            initialNumber={loginNumber}
            onBackToLogin={(prefill) => switchMode('login', prefill)}
            onOpenSignup={() => switchMode('signup')}
          />
        ) : (
          <div className="mt-6">
            {/* Segmented Mode Switch */}
            <div
              className="grid grid-cols-2 gap-1 rounded-xl bg-[#F5F7FA] p-1"
              role="tablist"
              aria-label="نوع العملية"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => switchMode('login')}
                className={`h-9 whitespace-nowrap rounded-lg text-[14px] font-medium transition-colors duration-150 ${
                  mode === 'login'
                    ? 'bg-white text-[#0D1117] shadow-[0_1px_2px_rgba(13,17,23,0.08)]'
                    : 'text-[#525D6A] hover:text-[#0D1117]'
                }`}
              >
                دخول
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
                className={`h-9 whitespace-nowrap rounded-lg text-[14px] font-medium transition-colors duration-150 ${
                  mode === 'signup'
                    ? 'bg-white text-[#0D1117] shadow-[0_1px_2px_rgba(13,17,23,0.08)]'
                    : 'text-[#525D6A] hover:text-[#0D1117]'
                }`}
              >
                اشتراك
              </button>
            </div>

            {mode === 'signup' ? (
              <form onSubmit={handleSignup} className="mt-5 space-y-4" noValidate>
                {/* Generated Unique Number Box */}
                <div className="rounded-2xl border border-[#E4E8EE] bg-[#F5F7FA] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[#525D6A]">رقمك هو</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyNumber()}
                      disabled={!generatedNumber || loadingNumber}
                      className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] font-medium text-[#525D6A] transition-colors hover:text-[#0D1117] disabled:opacity-50"
                    >
                      {copiedNumber ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                          <span>تم النسخ</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>نسخ</span>
                        </>
                      )}
                    </button>
                  </div>

                  <p
                    className="mt-1.5 text-center text-[22px] font-bold tracking-[0.06em] text-[#0D1117] tabular-nums"
                    dir="ltr"
                  >
                    {loadingNumber ? '•••••••••••' : generatedNumber || '01188265411'}
                  </p>

                  {allowedPrefixes.length > 0 && (
                    <p className="mt-1.5 text-center text-[12px] text-[#687382]">
                      البدايات المتاحة:{' '}
                      <span dir="ltr" className="font-medium text-[#525D6A] tabular-nums">
                        {allowedPrefixes.slice(0, 6).join(' · ')}
                        {allowedPrefixes.length > 6 ? ' …' : ''}
                      </span>
                    </p>
                  )}

                  <button
                    type="button"
                    onClick={() => void fetchNewNumber()}
                    disabled={loadingNumber}
                    className="mt-3 inline-flex h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC] disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 text-[#1D63ED] ${loadingNumber ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>تغيير الرقم</span>
                  </button>
                </div>

                {/* Password with Skip option */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="signup-password"
                      className="text-[13px] font-medium text-[#0D1117]"
                    >
                      كلمة المرور
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setSkipPassword((prev) => !prev);
                        setError('');
                      }}
                      className="whitespace-nowrap text-[12px] font-medium text-[#1D63ED] hover:underline"
                    >
                      {skipPassword ? 'تعيين كلمة مرور' : 'تخطي'}
                    </button>
                  </div>

                  {skipPassword ? (
                    <p className="rounded-xl bg-[#F5F7FA] px-3.5 py-2.5 text-[13px] text-[#525D6A]">
                      تم تخطي كلمة المرور حالياً. يمكنك تعيينها لاحقاً من إعدادات الحساب.
                    </p>
                  ) : (
                    <div className="relative" dir="ltr">
                      <input
                        id="signup-password"
                        type={showPassword ? 'text' : 'password'}
                        value={signupPassword}
                        onChange={(e) => setSignupPassword(e.target.value)}
                        placeholder="6 أحرف على الأقل"
                        autoComplete="new-password"
                        maxLength={128}
                        className="h-10 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[13.5px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#687382] hover:text-[#0D1117]"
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

                {/* Optional Link Email button & expandable field */}
                <div>
                  {!showEmailField ? (
                    <button
                      type="button"
                      onClick={() => setShowEmailField(true)}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                    >
                      <Mail className="h-4 w-4 text-[#525D6A]" aria-hidden="true" />
                      <span>ربط بريد إلكتروني (اختياري)</span>
                    </button>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="signup-email"
                          className="text-[13px] font-medium text-[#0D1117]"
                        >
                          البريد الإلكتروني (اختياري)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setShowEmailField(false);
                            setOptionalEmail('');
                            setError('');
                          }}
                          className="whitespace-nowrap text-[12px] font-medium text-[#525D6A] hover:text-[#0D1117]"
                        >
                          إلغاء الربط
                        </button>
                      </div>
                      <input
                        id="signup-email"
                        type="email"
                        dir="ltr"
                        value={optionalEmail}
                        onChange={(e) => setOptionalEmail(e.target.value)}
                        placeholder="name@example.com"
                        autoComplete="email"
                        maxLength={120}
                        className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                      <p className="text-[12px] text-[#687382]">
                        يفيدك البريد في استرداد حسابك إذا نسيت كلمة المرور.
                      </p>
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
                  className="h-10 w-full rounded-xl bg-[#1D63ED] px-5 text-[13.5px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                >
                  {submitting ? 'جاري الإنشاء...' : 'إنشاء حساب'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleLogin} className="mt-5 space-y-4" noValidate>
                {requiresTwoFactor ? (
                  <>
                    <div className="flex items-start gap-3">
                      <ShieldCheck
                        className="mt-0.5 h-5 w-5 shrink-0 text-[#1D63ED]"
                        aria-hidden="true"
                      />
                      <div>
                        <h2
                          id="numio-auth-title"
                          className="text-[20px] font-semibold text-[#0D1117]"
                        >
                          التحقق الثنائي
                        </h2>
                        <p className="mt-1 text-[14px] text-[#525D6A]">
                          أدخل الرمز المكون من 6 أرقام من تطبيق المصادقة الخاص بك.
                        </p>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="login-totp-code"
                        className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                      >
                        رمز التحقق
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
                        className="h-12 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-center text-[20px] font-semibold tracking-[0.26em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-[0.14em] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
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
                      className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                    >
                      {submitting ? 'جاري التحقق...' : 'تأكيد الدخول'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRequiresTwoFactor(false);
                        setTotpCode('');
                        setError('');
                      }}
                      className="h-10 w-full rounded-xl text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                    >
                      العودة لتعديل الرقم أو كلمة المرور
                    </button>
                  </>
                ) : (
                  <>
                    <div>
                      <h2
                        id="numio-auth-title"
                        className="text-[20px] font-semibold text-[#0D1117]"
                      >
                        مرحباً بعودتك
                      </h2>
                      <p className="mt-1 text-[14px] text-[#525D6A]">
                        سجّل دخولك باستخدام رقم Numio وكلمة المرور.
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="login-numio-number"
                        className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                      >
                        رقم Numio
                      </label>
                      <input
                        id="login-numio-number"
                        type="text"
                        inputMode="numeric"
                        dir="ltr"
                        value={loginNumber}
                        onChange={(e) =>
                          setLoginNumber(
                            toEnglishDigits(e.target.value).replace(/[^\d\s]/g, '').slice(0, 14)
                          )
                        }
                        placeholder="01188265411"
                        autoComplete="username"
                        className="h-10 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                    </div>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label
                          htmlFor="login-password"
                          className="text-[13px] font-medium text-[#0D1117]"
                        >
                          كلمة المرور
                        </label>
                        <button
                          type="button"
                          onClick={() => switchMode('forgot')}
                          className="whitespace-nowrap text-[12px] font-medium text-[#1D63ED] hover:underline"
                        >
                          نسيت كلمة المرور؟
                        </button>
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
                          className="h-10 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[13.5px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-[#687382] hover:text-[#0D1117]"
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
                      className="h-10 w-full rounded-xl bg-[#1D63ED] px-5 text-[13.5px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                    >
                      {submitting ? 'جاري الدخول...' : 'دخول'}
                    </button>
                  </>
                )}
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
