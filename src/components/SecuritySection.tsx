import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  ApiError,
  ApiUser,
  disableTwoFactor,
  enableTwoFactor,
  setupTwoFactor,
  updateAccountSettings,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { useLanguage } from '../lib/i18n';

interface SecuritySectionProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
  mode?: 'all' | 'password' | '2fa';
  onNotify?: (message: string) => void;
}

type OpenSecurityItem = 'password' | '2fa' | null;

export function SecuritySection({
  token,
  user,
  onUserUpdated,
  mode = 'all',
  onNotify,
}: SecuritySectionProps) {
  const { tx } = useLanguage();
  const [openItem, setOpenItem] = useState<OpenSecurityItem>(null);
  const autoSetupStartedRef = useRef(false);

  // Password state
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSaved, setPasswordSaved] = useState('');

  // 2FA state
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQrDataUrl, setTotpQrDataUrl] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpSubmitting, setTotpSubmitting] = useState(false);
  const [totpError, setTotpError] = useState('');
  const [totpSaved, setTotpSaved] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  const isStandalonePassword = mode === 'password';
  const isStandalone2fa = mode === '2fa';

  const clearTotpSetup = () => {
    setTotpSecret('');
    setTotpQrDataUrl('');
    setTotpCode('');
    setTotpError('');
    setCopiedSecret(false);
  };

  const startTwoFactorSetup = async () => {
    setTotpLoading(true);
    setTotpError('');
    setTotpSaved('');
    setTotpCode('');
    setCopiedSecret(false);
    try {
      const setup = await setupTwoFactor(token);
      const dataUrl = await QRCode.toDataURL(setup.otpauthUri, {
        width: 184,
        margin: 1,
        color: {
          dark: '#0D1117',
          light: '#FFFFFF',
        },
      });
      setTotpSecret(setup.secret);
      setTotpQrDataUrl(dataUrl);
    } catch (err) {
      setTotpError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تجهيز المصادقة الثنائية حالياً.', 'Could not set up two-factor authentication right now.')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  // Auto-start 2FA QR setup when opening the dedicated 2FA page with 2FA disabled
  useEffect(() => {
    if (!isStandalone2fa) return;
    if (user.totpEnabled) {
      autoSetupStartedRef.current = false;
      return;
    }
    if (autoSetupStartedRef.current || totpQrDataUrl || totpLoading) return;
    autoSetupStartedRef.current = true;
    void startTwoFactorSetup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStandalone2fa, user.totpEnabled]);

  const toggleItem = (item: Exclude<OpenSecurityItem, null>) => {
    if (openItem === item) {
      setOpenItem(null);
      if (item === '2fa') {
        clearTotpSetup();
      }
      return;
    }

    setOpenItem(item);
    if (item === 'password') {
      setPasswordError('');
      setPasswordSaved('');
      setNewPassword('');
      setShowPassword(false);
    } else if (item === '2fa') {
      setTotpError('');
      setTotpSaved('');
      setTotpCode('');
      if (!user.totpEnabled) {
        void startTwoFactorSetup();
      }
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPassword) return;

    if (newPassword.length < 6) {
      setPasswordError(
        tx('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.', 'Password must be at least 6 characters long.')
      );
      return;
    }

    setPasswordError('');
    setPasswordSaved('');
    setSavingPassword(true);
    try {
      const updated = await updateAccountSettings(token, { password: newPassword });
      onUserUpdated(updated);
      setNewPassword('');
      setShowPassword(false);
      const msg = tx(
        'تم تحديث كلمة المرور وتسجيل الخروج من الأجهزة الأخرى.',
        'Password updated and signed out of other devices.'
      );
      setPasswordSaved(msg);
      onNotify?.(tx('تم تحديث كلمة المرور بنجاح', 'Password updated successfully'));
      if (!isStandalonePassword) {
        setOpenItem(null);
      }
    } catch (err) {
      setPasswordError(
        err instanceof ApiError ? err.message : tx('تعذر تحديث كلمة المرور.', 'Could not update password.')
      );
    } finally {
      setSavingPassword(false);
    }
  };

  const handleCopySecret = async () => {
    if (!totpSecret) return;
    try {
      await navigator.clipboard.writeText(totpSecret);
      setCopiedSecret(true);
      onNotify?.(tx('تم نسخ مفتاح المصادقة', 'Authenticator key copied'));
      window.setTimeout(() => setCopiedSecret(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts.
    }
  };

  const handleEnableTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (totpSubmitting) return;

    const cleanCode = toEnglishDigits(totpCode).replace(/\D/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setTotpError(tx('أدخل رمز التحقق المكون من 6 أرقام.', 'Enter the 6-digit verification code.'));
      return;
    }

    setTotpError('');
    setTotpSaved('');
    setTotpSubmitting(true);
    try {
      const updated = await enableTwoFactor(token, cleanCode);
      onUserUpdated(updated);
      clearTotpSetup();
      if (!isStandalone2fa) {
        setOpenItem(null);
      }
      setTotpSaved(
        tx('تم تفعيل المصادقة الثنائية لحسابك بنجاح.', 'Two-factor authentication has been enabled.')
      );
      onNotify?.(tx('تم تفعيل المصادقة الثنائية', 'Two-factor authentication enabled'));
    } catch (err) {
      setTotpError(
        err instanceof ApiError
          ? err.message
          : tx('رمز التحقق غير صحيح. حاول مرة أخرى.', 'Invalid verification code. Please try again.')
      );
    } finally {
      setTotpSubmitting(false);
    }
  };

  const handleDisableTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (totpSubmitting) return;

    const cleanCode = toEnglishDigits(totpCode).replace(/\D/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setTotpError(
        tx(
          'أدخل رمز التحقق المكون من 6 أرقام لتأكيد التعطيل.',
          'Enter the 6-digit verification code to confirm disabling.'
        )
      );
      return;
    }

    setTotpError('');
    setTotpSaved('');
    setTotpSubmitting(true);
    try {
      const updated = await disableTwoFactor(token, cleanCode);
      onUserUpdated(updated);
      clearTotpSetup();
      autoSetupStartedRef.current = false;
      if (!isStandalone2fa) {
        setOpenItem(null);
      }
      setTotpSaved(tx('تم تعطيل المصادقة الثنائية لحسابك.', 'Two-factor authentication has been disabled.'));
      onNotify?.(tx('تم تعطيل المصادقة الثنائية', 'Two-factor authentication disabled'));
    } catch (err) {
      setTotpError(
        err instanceof ApiError
          ? err.message
          : tx('رمز التحقق غير صحيح. حاول مرة أخرى.', 'Invalid verification code. Please try again.')
      );
    } finally {
      setTotpSubmitting(false);
    }
  };

  const isPasswordOpen = isStandalonePassword || openItem === 'password';
  const isTwoFactorOpen = isStandalone2fa || openItem === '2fa';

  const showPasswordBlock = mode === 'all' || mode === 'password';
  const show2faBlock = mode === 'all' || mode === '2fa';

  return (
    <>
      {/* Password Section */}
      {showPasswordBlock && (
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  user.hasPassword
                    ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/15 dark:text-[#60A5FA]'
                    : 'bg-[#F1F5F9] text-[#525D6A] dark:bg-white/[0.07] dark:text-[#94A3B8]'
                }`}
              >
                <Lock className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                  {user.hasPassword
                    ? tx('كلمة المرور', 'Password')
                    : tx('تعيين كلمة مرور', 'Set password')}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {user.hasPassword ? (
                    <>
                      <span className="font-medium text-[#059669] dark:text-[#6EE7B7]">
                        {tx('مفعّلة', 'Active')}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {tx(
                          'ينصح باستخدام كلمة مرور قوية وفريدة',
                          'Use a strong, unique password'
                        )}
                      </span>
                    </>
                  ) : (
                    tx(
                      'غير معيّنة — أضف كلمة مرور لتأمين الدخول',
                      'Not set — add a password to protect sign-in'
                    )
                  )}
                </p>
              </div>
            </div>

            {!isStandalonePassword && (
              <button
                type="button"
                onClick={() => toggleItem('password')}
                aria-expanded={isPasswordOpen}
                className={`inline-flex h-8.5 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border px-3.5 text-[12px] font-medium transition-colors ${
                  isPasswordOpen
                    ? 'border-[#CBD5E1] bg-[#F1F5F9] text-[#0D1117] dark:border-white/20 dark:bg-white/10 dark:text-white'
                    : 'border-[#E2E8F0] bg-[#FAFBFD] text-[#0D1117] hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]'
                }`}
              >
                {isPasswordOpen
                  ? tx('إغلاق', 'Close')
                  : user.hasPassword
                    ? tx('تغيير', 'Change')
                    : tx('تعيين', 'Set')}
              </button>
            )}
          </div>

          {!isPasswordOpen && passwordSaved && (
            <p className="mt-2.5 ps-13 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
              {passwordSaved}
            </p>
          )}

          {isPasswordOpen && (
            <form
              onSubmit={handleSavePassword}
              className="mt-5 max-w-md space-y-4 border-t border-[#EEF1F5] pt-5 dark:border-white/[0.07]"
              noValidate
            >
              <div>
                <label
                  htmlFor="security-password"
                  className="mb-1.5 block text-[12.5px] font-medium text-[#0D1117] dark:text-[#F1F5F9]"
                >
                  {user.hasPassword
                    ? tx('كلمة المرور الجديدة', 'New password')
                    : tx('كلمة المرور', 'Password')}
                </label>
                <div className="relative" dir="ltr">
                  <input
                    id="security-password"
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setPasswordError('');
                      setPasswordSaved('');
                    }}
                    placeholder={tx('6 أحرف على الأقل', 'At least 6 characters')}
                    autoComplete="new-password"
                    maxLength={128}
                    className="h-11 w-full rounded-xl border border-[#CFD6E0] bg-white pl-3.5 pr-11 text-left text-[13.5px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20 dark:border-white/[0.14] dark:bg-[#0A0E17] dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={
                      showPassword
                        ? tx('إخفاء كلمة المرور', 'Hide password')
                        : tx('إظهار كلمة المرور', 'Show password')
                    }
                    className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-[#687382] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <p className="mt-2 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx(
                    'عند الحفظ سيتم تسجيل الخروج من الأجهزة الأخرى تلقائياً.',
                    'Saving will automatically sign out active sessions on other devices.'
                  )}
                </p>
              </div>

              {passwordError && (
                <p className="text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
                  {passwordError}
                </p>
              )}

              {passwordSaved && (
                <p className="text-[12px] font-medium text-[#059669] dark:text-[#6EE7B7]" role="status">
                  {passwordSaved}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="h-10 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-55"
                >
                  {savingPassword
                    ? tx('جاري الحفظ...', 'Saving...')
                    : user.hasPassword
                      ? tx('تحديث كلمة المرور', 'Update password')
                      : tx('حفظ كلمة المرور', 'Save password')}
                </button>
                {!isStandalonePassword && (
                  <button
                    type="button"
                    onClick={() => toggleItem('password')}
                    className="h-10 rounded-xl px-4 text-[12.5px] font-medium text-[#525D6A] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-white"
                  >
                    {tx('إلغاء', 'Cancel')}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {/* Two-Factor Authentication (2FA) Section */}
      {show2faBlock && (
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  user.totpEnabled
                    ? 'bg-[#ECFDF5] text-[#059669] dark:bg-[#10B981]/15 dark:text-[#6EE7B7]'
                    : 'bg-[#F1F5F9] text-[#525D6A] dark:bg-white/[0.07] dark:text-[#94A3B8]'
                }`}
              >
                <ShieldCheck className="h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h3 className="text-[14px] font-semibold text-[#0D1117] dark:text-[#F1F5F9]">
                  {tx('المصادقة الثنائية (2FA)', 'Two-factor authentication')}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {user.totpEnabled ? (
                    <>
                      <span className="font-medium text-[#059669] dark:text-[#6EE7B7]">
                        {tx('مفعّلة', 'Enabled')}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {tx('حماية إضافية برمز تطبيق المصادقة', 'Protected by authenticator code')}
                      </span>
                    </>
                  ) : (
                    <>
                      <span>{tx('غير مفعّلة', 'Disabled')}</span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {tx('أضف رمز تحقق عند تسجيل الدخول', 'Require a code at sign-in')}
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            {!isStandalone2fa && (
              <button
                type="button"
                onClick={() => toggleItem('2fa')}
                aria-expanded={isTwoFactorOpen}
                className={`inline-flex h-8.5 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border px-3.5 text-[12px] font-medium transition-colors ${
                  isTwoFactorOpen
                    ? 'border-[#CBD5E1] bg-[#F1F5F9] text-[#0D1117] dark:border-white/20 dark:bg-white/10 dark:text-white'
                    : user.totpEnabled
                      ? 'border-[#EBC7C3] bg-white text-[#C0362C] hover:bg-[#FFF5F4] dark:border-[#C0362C]/35 dark:bg-transparent dark:text-[#FCA5A5] dark:hover:bg-[#C0362C]/15'
                      : 'border-[#E2E8F0] bg-[#FAFBFD] text-[#0D1117] hover:border-[#CBD5E1] hover:bg-[#F1F5F9] dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]'
                }`}
              >
                {isTwoFactorOpen
                  ? tx('إغلاق', 'Close')
                  : user.totpEnabled
                    ? tx('تعطيل', 'Disable')
                    : tx('تفعيل', 'Enable')}
              </button>
            )}
          </div>

          {!isTwoFactorOpen && totpSaved && (
            <p className="mt-2.5 ps-13 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
              {totpSaved}
            </p>
          )}

          {isTwoFactorOpen && !user.totpEnabled && (
            <div className="mt-5 max-w-xl border-t border-[#EEF1F5] pt-5 dark:border-white/[0.07]">
              {totpSaved && (
                <p className="mb-3 text-[12px] font-medium text-[#1D63ED] dark:text-[#60A5FA]" role="status">
                  {totpSaved}
                </p>
              )}

              {totpLoading ? (
                <p className="text-[12.5px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx('جاري إنشاء رمز الإعداد...', 'Generating setup code...')}
                </p>
              ) : totpQrDataUrl ? (
                <div className="space-y-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <img
                      src={totpQrDataUrl}
                      alt={tx('رمز QR لتفعيل المصادقة الثنائية', 'QR code for enabling two-factor authentication')}
                      width={168}
                      height={168}
                      className="h-[168px] w-[168px] shrink-0 self-center rounded-xl border border-[#E2E8F0] bg-white p-2 sm:self-start"
                    />
                    <div className="min-w-0 flex-1 space-y-3 text-[12.5px] text-[#525D6A] dark:text-[#94A3B8]">
                      <p className="leading-[1.6]">
                        {tx(
                          '1. امسح رمز QR باستخدام تطبيق مثل Google Authenticator أو Authy.',
                          '1. Scan this QR code with Google Authenticator or Authy.'
                        )}
                      </p>
                      <div>
                        <p className="mb-1 text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                          {tx('أو أدخل المفتاح يدوياً:', 'Or enter the key manually:')}
                        </p>
                        <div className="flex items-center gap-2">
                          <code
                            dir="ltr"
                            className="min-w-0 flex-1 truncate rounded-lg bg-[#F4F5F7] px-2.5 py-2 font-mono text-[12.5px] font-semibold tracking-[0.06em] text-[#0D1117] tabular-nums dark:bg-[#0A0E17] dark:text-[#F1F5F9]"
                          >
                            {totpSecret}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopySecret()}
                            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-3 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA] dark:border-white/[0.12] dark:bg-white/[0.05] dark:text-white dark:hover:bg-white/[0.1]"
                          >
                            {copiedSecret ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                                <span>{tx('نُسخ', 'Copied')}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{tx('نسخ', 'Copy')}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                      <p className="leading-[1.6]">
                        {tx(
                          '2. أدخل الرمز المكون من 6 أرقام لإتمام التفعيل.',
                          '2. Enter the 6-digit code shown in the app to finish.'
                        )}
                      </p>
                    </div>
                  </div>

                  <form onSubmit={handleEnableTwoFactor} className="max-w-xs space-y-3" noValidate>
                    <div>
                      <label
                        htmlFor="totp-enable-code"
                        className="mb-1.5 block text-[12.5px] font-medium text-[#0D1117] dark:text-[#F1F5F9]"
                      >
                        {tx('رمز التحقق (6 أرقام)', 'Verification code (6 digits)')}
                      </label>
                      <input
                        id="totp-enable-code"
                        type="text"
                        inputMode="numeric"
                        dir="ltr"
                        maxLength={6}
                        autoComplete="one-time-code"
                        value={totpCode}
                        onChange={(e) => {
                          setTotpCode(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 6));
                          setTotpError('');
                        }}
                        placeholder="123456"
                        className="font-id h-11 w-full rounded-xl border border-[#CFD6E0] bg-white px-3.5 text-center text-[18px] font-semibold tracking-[0.24em] text-[#0D1117] placeholder:font-normal placeholder:tracking-[0.14em] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20 dark:border-white/[0.14] dark:bg-[#0A0E17] dark:text-white"
                      />
                    </div>

                    {totpError && (
                      <p className="text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
                        {totpError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={totpSubmitting}
                        className="h-10 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-55"
                      >
                        {totpSubmitting
                          ? tx('جاري التحقق...', 'Verifying...')
                          : tx('تأكيد التفعيل', 'Confirm enable')}
                      </button>
                      {!isStandalone2fa && (
                        <button
                          type="button"
                          onClick={() => toggleItem('2fa')}
                          className="h-10 rounded-xl px-4 text-[12.5px] font-medium text-[#525D6A] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-white"
                        >
                          {tx('إلغاء', 'Cancel')}
                        </button>
                      )}
                    </div>
                  </form>
                </div>
              ) : (
                <div className="space-y-3">
                  {totpError && (
                    <p className="text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
                      {totpError}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      autoSetupStartedRef.current = true;
                      void startTwoFactorSetup();
                    }}
                    className="h-10 rounded-xl border border-[#E2E8F0] bg-white px-4 text-[12.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA] dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-white"
                  >
                    {tx('إعادة المحاولة', 'Retry')}
                  </button>
                </div>
              )}
            </div>
          )}

          {isTwoFactorOpen && user.totpEnabled && (
            <form
              onSubmit={handleDisableTwoFactor}
              className="mt-5 max-w-md space-y-4 border-t border-[#EEF1F5] pt-5 dark:border-white/[0.07]"
              noValidate
            >
              {totpSaved && (
                <p className="text-[12px] font-medium text-[#059669] dark:text-[#6EE7B7]" role="status">
                  {totpSaved}
                </p>
              )}

              <p className="text-[12.5px] leading-[1.6] text-[#525D6A] dark:text-[#94A3B8]">
                {tx(
                  'لتعطيل المصادقة الثنائية، أدخل رمز التحقق الحالي المكون من 6 أرقام من تطبيق المصادقة.',
                  'To disable two-factor authentication, enter the current 6-digit code from your authenticator app.'
                )}
              </p>

              <div className="max-w-xs">
                <label
                  htmlFor="totp-disable-code"
                  className="mb-1.5 block text-[12.5px] font-medium text-[#0D1117] dark:text-[#F1F5F9]"
                >
                  {tx('رمز التحقق (6 أرقام)', 'Verification code (6 digits)')}
                </label>
                <input
                  id="totp-disable-code"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  maxLength={6}
                  autoComplete="one-time-code"
                  value={totpCode}
                  onChange={(e) => {
                    setTotpCode(toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 6));
                    setTotpError('');
                  }}
                  placeholder="123456"
                  className="font-id h-11 w-full rounded-xl border border-[#CFD6E0] bg-white px-3.5 text-center text-[18px] font-semibold tracking-[0.24em] text-[#0D1117] placeholder:font-normal placeholder:tracking-[0.14em] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20 dark:border-white/[0.14] dark:bg-[#0A0E17] dark:text-white"
                />
              </div>

              {totpError && (
                <p className="text-[12px] font-medium text-[#C0362C] dark:text-[#FCA5A5]" role="alert">
                  {totpError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={totpSubmitting}
                  className="h-10 rounded-xl bg-[#C0362C] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#A62D24] disabled:opacity-60"
                >
                  {totpSubmitting
                    ? tx('جاري التعطيل...', 'Disabling...')
                    : tx('تأكيد التعطيل', 'Confirm disable')}
                </button>
                {!isStandalone2fa && (
                  <button
                    type="button"
                    onClick={() => toggleItem('2fa')}
                    className="h-10 rounded-xl px-4 text-[12.5px] font-medium text-[#525D6A] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-white"
                  >
                    {tx('إلغاء', 'Cancel')}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </>
  );
}
