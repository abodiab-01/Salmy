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
    <div className="space-y-6">
      <button
        type="button"
        onClick={() => onBackToLogin(cleanedNumber || undefined)}
        className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#525D6A] transition-colors hover:text-[#080B12]"
      >
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
        <span>العودة إلى تسجيل الدخول</span>
      </button>

      {step === 'lookup' && (
        <form onSubmit={handleLookup} className="space-y-5" noValidate>
          <div>
            <h1
              id="numio-auth-title"
              className="text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
            >
              استرداد الحساب
            </h1>
            <p className="mt-2 text-[14px] leading-[1.7] text-[#525D6A]">
              أدخل رقم Numio الخاص بك للتحقق مما إذا كان مربوطاً ببريد إلكتروني للاسترداد.
            </p>
          </div>

          <div>
            <label
              htmlFor="forgot-numio-number"
              className="mb-1.5 block text-[13px] font-semibold text-[#080B12]"
            >
              رقم Numio
            </label>
            <input
              id="forgot-numio-number"
              type="text"
              inputMode="numeric"
              dir="ltr"
              value={numioNumber}
              onChange={(e) => {
                setNumioNumber(toEnglishDigits(e.target.value).replace(/[^\d\s]/g, '').slice(0, 14));
                setError('');
              }}
              placeholder="01188265411"
              className="font-id h-12 w-full rounded-lg border border-[#CFD6E0] bg-white px-4 text-left text-[16px] font-medium tracking-[0.06em] text-[#080B12] placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              autoFocus
            />
            <div className="mt-2 flex items-center gap-1" dir="ltr" aria-hidden="true">
              {Array.from({ length: 11 }).map((_, idx) => (
                <span
                  key={idx}
                  className={`h-[2px] flex-1 transition-colors duration-150 ${
                    idx < cleanedNumber.length ? 'bg-[#1D63ED]' : 'bg-[#E4E8EE]'
                  }`}
                />
              ))}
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
            className="h-12 w-full rounded-lg bg-[#080B12] px-5 text-[14px] font-semibold text-white transition-colors duration-150 hover:bg-[#1D63ED] disabled:opacity-55"
          >
            {loading ? 'جاري التحقق...' : 'تحقق من الرقم'}
          </button>
        </form>
      )}

      {step === 'unrecoverable' && (
        <div className="space-y-5">
          <div className="rounded-lg border border-[#EBC7C3] bg-[#FFF7F6] p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#C0362C]" aria-hidden="true" />
              <div>
                <h1 id="numio-auth-title" className="text-[16px] font-semibold text-[#080B12]">
                  هذا الرقم غير مربوط ببريد للاسترداد
                </h1>
                <p className="mt-1.5 text-[13.5px] leading-[1.65] text-[#525D6A]">
                  الرقم{' '}
                  <span className="font-id font-semibold text-[#080B12]" dir="ltr">
                    {cleanedNumber}
                  </span>{' '}
                  لا يملك بريداً إلكترونياً مربوطاً، لذلك لا يمكن إرسال كود تحقق لاستعادة كلمة
                  المرور.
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
              className="h-11 flex-1 whitespace-nowrap rounded-lg border border-[#CFD6E0] bg-white px-4 text-[13.5px] font-medium text-[#080B12] transition-colors hover:bg-[#F4F5F7]"
            >
              تجربة رقم آخر
            </button>
            <button
              type="button"
              onClick={onOpenSignup}
              className="h-11 flex-1 whitespace-nowrap rounded-lg bg-[#1D63ED] px-4 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
            >
              إنشاء حساب جديد
            </button>
          </div>
        </div>
      )}

      {step === 'email_found' && (
        <div className="space-y-5">
          <div>
            <h1
              id="numio-auth-title"
              className="text-[26px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
            >
              تم العثور على بريد مربوط
            </h1>
            <p className="mt-2 text-[14px] text-[#525D6A]">
              يمكنك استرداد كلمة المرور للرقم{' '}
              <span className="font-id font-semibold text-[#080B12]" dir="ltr">
                {cleanedNumber}
              </span>{' '}
              عبر البريد الموضح أدناه.
            </p>
          </div>

          <div className="flex items-center gap-3 rounded-lg border border-[#DCE0E7] bg-[#F6F7F9] px-4 py-3.5">
            <Mail className="h-5 w-5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[11.5px] text-[#687382]">البريد الإلكتروني المربوط</p>
              <p className="font-id truncate text-[14.5px] font-semibold text-[#080B12]" dir="ltr">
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
            className="h-12 w-full rounded-lg bg-[#1D63ED] px-5 text-[14px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:opacity-55"
          >
            {loading ? 'جاري الإرسال...' : 'إرسال كود التحقق'}
          </button>
        </div>
      )}

      {step === 'enter_code' && (
        <form onSubmit={handleReset} className="space-y-5" noValidate>
          <div>
            <h1
              id="numio-auth-title"
              className="text-[26px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
            >
              أدخل كود التحقق
            </h1>
            <p className="mt-2 text-[13.5px] leading-[1.7] text-[#525D6A]">
              {deliveryConfigured ? (
                <>
                  أُرسل كود مكون من 6 أرقام إلى{' '}
                  <span className="font-id font-medium text-[#080B12]" dir="ltr">
                    {maskedEmail}
                  </span>{' '}
                  (صالح لمدة {expiresInMinutes} دقائق).
                </>
              ) : (
                <>
                  تم إنشاء وحفظ كود التحقق للبريد{' '}
                  <span className="font-id font-medium text-[#080B12]" dir="ltr">
                    {maskedEmail}
                  </span>
                  . لتوصيله إلى البريد الفعلي، أضف{' '}
                  <span className="font-id font-medium text-[#080B12]" dir="ltr">
                    RESEND_API_KEY
                  </span>{' '}
                  و{' '}
                  <span className="font-id font-medium text-[#080B12]" dir="ltr">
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
              className="mb-1.5 block text-[13px] font-semibold text-[#080B12]"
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
              className="font-id h-12 w-full rounded-lg border border-[#CFD6E0] bg-white px-4 text-center text-[20px] font-semibold tracking-[0.34em] text-[#080B12] placeholder:font-normal placeholder:tracking-[0.2em] placeholder:text-[#98A2B3] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              autoFocus
            />
          </div>

          <div>
            <label
              htmlFor="forgot-new-password"
              className="mb-1.5 block text-[13px] font-semibold text-[#080B12]"
            >
              كلمة المرور الجديدة
            </label>
            <div className="relative" dir="ltr">
              <input
                id="forgot-new-password"
                type={showPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="6 أحرف على الأقل"
                autoComplete="new-password"
                maxLength={128}
                className="h-12 w-full rounded-lg border border-[#CFD6E0] bg-white pl-4 pr-11 text-left text-[14px] text-[#080B12] placeholder:text-[#8E99A8] transition-colors focus:border-[#080B12] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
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
            disabled={loading}
            className="h-12 w-full rounded-lg bg-[#1D63ED] px-5 text-[14px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:opacity-55"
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
        <div className="space-y-5">
          <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#DCE5F5] bg-[#EFF4FF] text-[#1D63ED]">
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <h1
              id="numio-auth-title"
              className="text-[26px] font-bold leading-[1.2] tracking-[-0.02em] text-[#080B12]"
            >
              تم تحديث كلمة المرور
            </h1>
            <p className="mt-2 text-[14px] text-[#525D6A]">
              يمكنك الآن تسجيل الدخول برقمك{' '}
              <span className="font-id font-semibold text-[#080B12]" dir="ltr">
                {cleanedNumber}
              </span>{' '}
              وكلمة المرور الجديدة.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onBackToLogin(cleanedNumber)}
            className="h-12 w-full rounded-lg bg-[#1D63ED] px-5 text-[14px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
          >
            تسجيل الدخول الآن
          </button>
        </div>
      )}
    </div>
  );
}
