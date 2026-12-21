import { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Mail,
} from 'lucide-react';
import {
  ApiError,
  lookupForgotPassword,
  resetPasswordWithCode,
  sendForgotResetCode,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';

interface ForgotPasswordViewProps {
  initialNumber?: string;
  onBackToLogin: (prefillNumber?: string) => void;
  onOpenSignup: () => void;
}

type ForgotStep = 'lookup' | 'unrecoverable' | 'email_found' | 'enter_code' | 'done';

export function ForgotPasswordView({
  initialNumber = '',
  onBackToLogin,
  onOpenSignup,
}: ForgotPasswordViewProps) {
  const [step, setStep] = useState<ForgotStep>('lookup');
  const [numioNumber, setNumioNumber] = useState(initialNumber);
  const [maskedEmail, setMaskedEmail] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [deliveryConfigured, setDeliveryConfigured] = useState<boolean | null>(null);
  const [expiresInMinutes, setExpiresInMinutes] = useState(10);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const cleanedNumber = toEnglishDigits(numioNumber).replace(/\D/g, '');

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (!/^\d{11}$/.test(cleanedNumber)) {
      setError('أدخل رقم Numio صحيحاً مكوناً من 11 رقماً.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const result = await lookupForgotPassword(cleanedNumber);
      if (!result.hasEmail) {
        setStep('unrecoverable');
      } else {
        setMaskedEmail(result.maskedEmail ?? '');
        setStep('email_found');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر التحقق من الرقم حالياً.');
    } finally {
      setLoading(false);
    }
  };

  const handleSendCode = async () => {
    if (loading) return;
    setError('');
    setLoading(true);
    try {
      const result = await sendForgotResetCode(cleanedNumber);
      setMaskedEmail(result.maskedEmail);
      setExpiresInMinutes(result.expiresInMinutes);
      setDeliveryConfigured(result.deliveryConfigured);
      setStep('enter_code');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إرسال كود التحقق حالياً.');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const cleanCode = toEnglishDigits(code).replace(/\D/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setError('أدخل كود التحقق المكون من 6 أرقام.');
      return;
    }
    if (newPassword.length < 6) {
      setError('كلمة المرور الجديدة يجب أن تتكون من 6 أحرف على الأقل.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await resetPasswordWithCode({
        numioNumber: cleanedNumber,
        code: cleanCode,
        newPassword,
      });
      setStep('done');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر إعادة تعيين كلمة المرور.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-6">
      <button
        type="button"
        onClick={() => onBackToLogin(cleanedNumber || undefined)}
        className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-[#525D6A] transition-colors hover:text-[#0D1117]"
      >
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
        <span>العودة إلى الدخول</span>
      </button>

      {step === 'lookup' && (
        <form onSubmit={handleLookup} className="space-y-4" noValidate>
          <div>
            <h2 id="numio-auth-title" className="text-[20px] font-semibold text-[#0D1117]">
              نسيت كلمة المرور
            </h2>
            <p className="mt-1 text-[14px] leading-relaxed text-[#525D6A]">
              أدخل رقم Numio الخاص بك للتحقق مما إذا كان مربوطاً ببريد إلكتروني للاسترداد.
            </p>
          </div>

          <div>
            <label
              htmlFor="forgot-numio-number"
              className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
            >
              رقم Numio
            </label>
            <input
              id="forgot-numio-number"
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={numioNumber}
              onChange={(e) =>
                setNumioNumber(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, '').slice(0, 14))
              }
              placeholder="01188265411"
              className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[15px] font-medium tracking-[0.04em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              autoFocus
            />
          </div>

          {error && (
            <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
          >
            {loading ? 'جاري التحقق...' : 'تحقق من الرقم'}
          </button>
        </form>
      )}

      {step === 'unrecoverable' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-[#F3D3CF] bg-[#FFF6F5] p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#C0362C]" aria-hidden="true" />
              <div>
                <h2 id="numio-auth-title" className="text-[16px] font-semibold text-[#0D1117]">
                  هذا الرقم غير مربوط بالبريد ولا يمكن استرداده
                </h2>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#525D6A]">
                  الرقم{' '}
                  <span className="font-semibold text-[#0D1117] tabular-nums" dir="ltr">
                    {cleanedNumber}
                  </span>{' '}
                  غير مربوط بأي بريد إلكتروني، لذلك لا يمكن إرسال كود تحقق لاستعادة كلمة المرور.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              onClick={() => {
                setStep('lookup');
                setError('');
              }}
              className="h-10 flex-1 whitespace-nowrap rounded-xl border border-[#D4DBE5] bg-white px-4 text-[14px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              تجربة رقم آخر
            </button>
            <button
              type="button"
              onClick={onOpenSignup}
              className="h-10 flex-1 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9]"
            >
              إنشاء حساب جديد
            </button>
          </div>
        </div>
      )}

      {step === 'email_found' && (
        <div className="space-y-4">
          <div>
            <h2 id="numio-auth-title" className="text-[20px] font-semibold text-[#0D1117]">
              تم العثور على بريد مربوط
            </h2>
            <p className="mt-1 text-[14px] text-[#525D6A]">
              يمكنك استرداد كلمة المرور للرقم{' '}
              <span className="font-medium text-[#0D1117] tabular-nums" dir="ltr">
                {cleanedNumber}
              </span>{' '}
              عبر البريد المربوط أدناه.
            </p>
          </div>

          <div className="flex items-center gap-3 rounded-2xl border border-[#E4E8EE] bg-[#F5F7FA] px-4 py-3.5">
            <Mail className="h-5 w-5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[12px] text-[#687382]">البريد الإلكتروني المربوط</p>
              <p
                className="truncate text-[15px] font-semibold text-[#0D1117]"
                dir="ltr"
              >
                {maskedEmail}
              </p>
            </div>
          </div>

          {error && (
            <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={() => void handleSendCode()}
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
          >
            {loading ? 'جاري الإرسال...' : 'إرسال كود التحقق'}
          </button>
        </div>
      )}

      {step === 'enter_code' && (
        <form onSubmit={handleReset} className="space-y-4" noValidate>
          <div>
            <h2 id="numio-auth-title" className="text-[20px] font-semibold text-[#0D1117]">
              أدخل كود التحقق
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[#525D6A]">
              {deliveryConfigured ? (
                <>
                  أُرسل كود مكون من 6 أرقام إلى{' '}
                  <span className="font-medium text-[#0D1117]" dir="ltr">
                    {maskedEmail}
                  </span>{' '}
                  (صالح لمدة {expiresInMinutes} دقائق).
                </>
              ) : (
                <>
                  تم إنشاء وحفظ كود التحقق في قاعدة البيانات للبريد{' '}
                  <span className="font-medium text-[#0D1117]" dir="ltr">
                    {maskedEmail}
                  </span>
                  . لتوصيله إلى البريد الفعلي، أضف{' '}
                  <span className="font-medium text-[#0D1117]" dir="ltr">
                    RESEND_API_KEY
                  </span>{' '}
                  و{' '}
                  <span className="font-medium text-[#0D1117]" dir="ltr">
                    EMAIL_FROM
                  </span>{' '}
                  في إعدادات Secrets.
                </>
              )}
            </p>
          </div>

          <div>
            <label
              htmlFor="forgot-code"
              className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
            >
              كود التحقق
            </label>
            <input
              id="forgot-code"
              type="text"
              inputMode="numeric"
              dir="ltr"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-4 text-center text-[18px] font-semibold tracking-[0.35em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-normal placeholder:text-[#98A2B3] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              autoFocus
            />
          </div>

          <div>
            <label
              htmlFor="forgot-new-password"
              className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
            >
              كلمة المرور الجديدة
            </label>
            <div className="relative" dir="ltr">
              <input
                id="forgot-new-password"
                type={showPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="new-password"
                maxLength={128}
                className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white pl-3.5 pr-10 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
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
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
          >
            {loading ? 'جاري التحديث...' : 'حفظ كلمة المرور الجديدة'}
          </button>

          <button
            type="button"
            onClick={() => void handleSendCode()}
            disabled={loading}
            className="w-full text-center text-[13px] font-medium text-[#525D6A] transition-colors hover:text-[#1D63ED]"
          >
            إعادة إرسال كود جديد
          </button>
        </form>
      )}

      {step === 'done' && (
        <div className="space-y-4 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF4FF] text-[#1D63ED]">
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h2 id="numio-auth-title" className="text-[20px] font-semibold text-[#0D1117]">
              تم تحديث كلمة المرور
            </h2>
            <p className="mt-1.5 text-[14px] text-[#525D6A]">
              يمكنك الآن تسجيل الدخول برقمك{' '}
              <span className="font-medium text-[#0D1117] tabular-nums" dir="ltr">
                {cleanedNumber}
              </span>{' '}
              وكلمة المرور الجديدة.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onBackToLogin(cleanedNumber)}
            className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9]"
          >
            تسجيل الدخول الآن
          </button>
        </div>
      )}
    </div>
  );
}
