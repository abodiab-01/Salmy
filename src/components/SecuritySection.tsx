import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Mail,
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

interface SecuritySectionProps {
  token: string;
  user: ApiUser;
  onUserUpdated: (user: ApiUser) => void;
}

type OpenSecurityItem = 'email' | 'password' | '2fa' | null;

export function SecuritySection({ token, user, onUserUpdated }: SecuritySectionProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [openItem, setOpenItem] = useState<OpenSecurityItem>(null);

  // Email state
  const [emailInput, setEmailInput] = useState(user.email ?? '');
  const [savingEmail, setSavingEmail] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [emailSaved, setEmailSaved] = useState('');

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

  useEffect(() => {
    setEmailInput(user.email ?? '');
  }, [user.email]);

  const clearTotpSetup = () => {
    setTotpSecret('');
    setTotpQrDataUrl('');
    setTotpCode('');
    setTotpError('');
    setCopiedSecret(false);
  };

  const toggleItem = (item: Exclude<OpenSecurityItem, null>) => {
    if (openItem === item) {
      setOpenItem(null);
      if (item === '2fa') {
        clearTotpSetup();
      }
      return;
    }

    setOpenItem(item);
    if (item === 'email') {
      setEmailError('');
      setEmailSaved('');
      setEmailInput(user.email ?? '');
    } else if (item === 'password') {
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

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingEmail) return;

    const trimmed = emailInput.trim();
    if (!trimmed) {
      setEmailError('يرجى إدخال بريد إلكتروني صحيح.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailError('صيغة البريد الإلكتروني غير صحيحة.');
      return;
    }
    if (trimmed.toLowerCase() === (user.email ?? '').toLowerCase()) {
      setEmailError('هذا البريد مربوط بحسابك بالفعل.');
      return;
    }

    setEmailError('');
    setEmailSaved('');
    setSavingEmail(true);
    try {
      const updated = await updateAccountSettings(token, { email: trimmed });
      onUserUpdated(updated);
      setEmailSaved('تم حفظ بريد الاسترداد بنجاح.');
      setOpenItem(null);
    } catch (err) {
      setEmailError(err instanceof ApiError ? err.message : 'تعذر حفظ البريد الإلكتروني.');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPassword) return;

    if (newPassword.length < 6) {
      setPasswordError('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.');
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
      setPasswordSaved('تم تحديث كلمة المرور بنجاح وتسجيل الخروج من الأجهزة الأخرى.');
      setOpenItem(null);
    } catch (err) {
      setPasswordError(err instanceof ApiError ? err.message : 'تعذر تحديث كلمة المرور.');
    } finally {
      setSavingPassword(false);
    }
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
        width: 192,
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
        err instanceof ApiError ? err.message : 'تعذر تجهيز المصادقة الثنائية حالياً.'
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleCopySecret = async () => {
    if (!totpSecret) return;
    try {
      await navigator.clipboard.writeText(totpSecret);
      setCopiedSecret(true);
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
      setTotpError('أدخل رمز التحقق المكون من 6 أرقام.');
      return;
    }

    setTotpError('');
    setTotpSaved('');
    setTotpSubmitting(true);
    try {
      const updated = await enableTwoFactor(token, cleanCode);
      onUserUpdated(updated);
      clearTotpSetup();
      setOpenItem(null);
      setTotpSaved('تم تفعيل المصادقة الثنائية لحسابك بنجاح.');
    } catch (err) {
      setTotpError(
        err instanceof ApiError ? err.message : 'رمز التحقق غير صحيح. حاول مرة أخرى.'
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
      setTotpError('أدخل رمز التحقق المكون من 6 أرقام لتأكيد التعطيل.');
      return;
    }

    setTotpError('');
    setTotpSaved('');
    setTotpSubmitting(true);
    try {
      const updated = await disableTwoFactor(token, cleanCode);
      onUserUpdated(updated);
      clearTotpSetup();
      setOpenItem(null);
      setTotpSaved('تم تعطيل المصادقة الثنائية لحسابك.');
    } catch (err) {
      setTotpError(
        err instanceof ApiError ? err.message : 'رمز التحقق غير صحيح. حاول مرة أخرى.'
      );
    } finally {
      setTotpSubmitting(false);
    }
  };

  const isEmailOpen = openItem === 'email';
  const isPasswordOpen = openItem === 'password';
  const isTwoFactorOpen = openItem === '2fa';

  const toggleMenu = () => {
    setMenuOpen((prev) => {
      if (prev) {
        setOpenItem(null);
        clearTotpSetup();
      }
      return !prev;
    });
  };

  return (
    <section aria-labelledby="security-heading">
      <button
        type="button"
        onClick={toggleMenu}
        aria-expanded={menuOpen}
        aria-controls="security-settings-panel"
        className="flex w-full items-center justify-between gap-4 rounded-xl border border-[#E4E8EE] bg-white px-4 py-3.5 text-right transition-colors hover:border-[#C9DCFF] hover:bg-[#FAFBFD]"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED]">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="security-heading" className="text-[15.5px] font-semibold text-[#0D1117]">
              إعدادات الأمان
            </h2>
            <p className="mt-0.5 truncate text-[12.5px] text-[#525D6A]">
              البريد الإلكتروني، كلمة المرور، والمصادقة الثنائية
            </p>
          </div>
        </div>

        <ChevronDown
          className={`h-5 w-5 shrink-0 text-[#64748B] transition-transform duration-150 ${
            menuOpen ? 'rotate-180 text-[#1D63ED]' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {menuOpen && (
        <div
          id="security-settings-panel"
          className="mt-3 divide-y divide-[#EEF1F5] rounded-xl border border-[#EEF1F5] bg-white px-4"
        >
        {/* Row 1: Link Recovery Email */}
        <div className="py-3.5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Mail className="mt-0.5 h-5 w-5 shrink-0 text-[#525D6A]" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#0D1117]">ربط البريد الإلكتروني</h3>
                <p className="mt-0.5 text-[13px] text-[#687382]">
                  {user.email ? (
                    <>
                      مربوط:{' '}
                      <span dir="ltr" className="font-medium text-[#0D1117]">
                        {user.email}
                      </span>
                    </>
                  ) : (
                    'غير مربوط — يُستخدم لاسترداد الحساب عند نسيان كلمة المرور.'
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => toggleItem('email')}
              aria-expanded={isEmailOpen}
              className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              {isEmailOpen ? 'إغلاق' : user.email ? 'تغيير' : 'ربط'}
            </button>
          </div>

          {!isEmailOpen && emailSaved && (
            <p className="mt-2.5 pr-8 text-[13px] font-medium text-[#1D63ED]" role="status">
              {emailSaved}
            </p>
          )}

          {isEmailOpen && (
            <form onSubmit={handleSaveEmail} className="mt-4 max-w-md space-y-3 pr-8" noValidate>
              <div>
                <label
                  htmlFor="security-email"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  البريد الإلكتروني للاسترداد
                </label>
                <input
                  id="security-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  value={emailInput}
                  onChange={(e) => {
                    setEmailInput(e.target.value);
                    setEmailError('');
                  }}
                  placeholder="name@example.com"
                  maxLength={120}
                  className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                />
              </div>

              {emailError && (
                <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                  {emailError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingEmail}
                  className="h-10 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                >
                  {savingEmail ? 'جاري الحفظ...' : 'حفظ البريد'}
                </button>
                <button
                  type="button"
                  onClick={() => toggleItem('email')}
                  className="h-10 rounded-xl px-4 text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Row 2: Change / Set Password */}
        <div className="py-3.5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[#525D6A]" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#0D1117]">
                  {user.hasPassword ? 'تغيير كلمة المرور' : 'تعيين كلمة مرور'}
                </h3>
                <p className="mt-0.5 text-[13px] text-[#687382]">
                  {user.hasPassword
                    ? 'مفعّلة — يُنصح باستخدام كلمة مرور قوية وفريدة لحسابك.'
                    : 'غير معيّنة — عيّن كلمة مرور الآن لتأمين الدخول إلى حسابك.'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => toggleItem('password')}
              aria-expanded={isPasswordOpen}
              className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
            >
              {isPasswordOpen ? 'إغلاق' : user.hasPassword ? 'تغيير' : 'تعيين'}
            </button>
          </div>

          {!isPasswordOpen && passwordSaved && (
            <p className="mt-2.5 pr-8 text-[13px] font-medium text-[#1D63ED]" role="status">
              {passwordSaved}
            </p>
          )}

          {isPasswordOpen && (
            <form onSubmit={handleSavePassword} className="mt-4 max-w-md space-y-3 pr-8" noValidate>
              <div>
                <label
                  htmlFor="security-password"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  {user.hasPassword ? 'كلمة المرور الجديدة' : 'كلمة المرور'}
                </label>
                <div className="relative" dir="ltr">
                  <input
                    id="security-password"
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setPasswordError('');
                    }}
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
                <p className="mt-1.5 text-[12px] text-[#687382]">
                  عند الحفظ سيتم إنهاء الجلسات المفتوحة على الأجهزة الأخرى تلقائياً.
                </p>
              </div>

              {passwordError && (
                <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                  {passwordError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="h-10 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                >
                  {savingPassword
                    ? 'جاري الحفظ...'
                    : user.hasPassword
                      ? 'تحديث كلمة المرور'
                      : 'حفظ كلمة المرور'}
                </button>
                <button
                  type="button"
                  onClick={() => toggleItem('password')}
                  className="h-10 rounded-xl px-4 text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Row 3: Two-Factor Authentication (TOTP) */}
        <div className="py-3.5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <ShieldCheck
                className={`mt-0.5 h-5 w-5 shrink-0 ${
                  user.totpEnabled ? 'text-[#1D63ED]' : 'text-[#525D6A]'
                }`}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-[#0D1117]">
                  المصادقة الثنائية (2FA)
                </h3>
                <p className="mt-0.5 text-[13px] text-[#687382]">
                  {user.totpEnabled ? (
                    <span className="font-medium text-[#1D63ED]">مفعّلة</span>
                  ) : (
                    'غير مفعّلة'
                  )}{' '}
                  — إضافة رمز تحقق من تطبيق المصادقة عند تسجيل الدخول.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => toggleItem('2fa')}
              aria-expanded={isTwoFactorOpen}
              className={`inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl border px-4 text-[13px] font-medium transition-colors ${
                user.totpEnabled
                  ? 'border-[#F0D4D1] bg-white text-[#C0362C] hover:bg-[#FFF6F5]'
                  : 'border-[#DCE2EA] bg-white text-[#0D1117] hover:bg-[#F5F7FA]'
              }`}
            >
              {isTwoFactorOpen ? 'إغلاق' : user.totpEnabled ? 'تعطيل' : 'تفعيل'}
            </button>
          </div>

          {!isTwoFactorOpen && totpSaved && (
            <p className="mt-2.5 pr-8 text-[13px] font-medium text-[#1D63ED]" role="status">
              {totpSaved}
            </p>
          )}

          {isTwoFactorOpen && !user.totpEnabled && (
            <div className="mt-5 max-w-xl pr-8">
              {totpLoading ? (
                <p className="text-[13px] text-[#687382]">جاري إنشاء رمز الإعداد...</p>
              ) : totpQrDataUrl ? (
                <div className="space-y-5">
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                    <img
                      src={totpQrDataUrl}
                      alt="رمز QR لتفعيل المصادقة الثنائية"
                      width={168}
                      height={168}
                      className="h-[168px] w-[168px] shrink-0 rounded-xl border border-[#E4E8EE] bg-white p-2"
                    />
                    <div className="min-w-0 flex-1 space-y-3 text-[13px] text-[#525D6A]">
                      <p className="leading-[1.65]">
                        1. امسح رمز QR باستخدام تطبيق المصادقة مثل Google Authenticator أو Authy.
                      </p>
                      <div>
                        <p className="mb-1.5 text-[12px] text-[#687382]">
                          أو أدخل المفتاح يدوياً:
                        </p>
                        <div className="flex items-center gap-2">
                          <code
                            dir="ltr"
                            className="min-w-0 flex-1 truncate rounded-lg bg-[#F5F7FA] px-3 py-2 font-mono text-[13px] font-semibold tracking-[0.06em] text-[#0D1117] tabular-nums"
                          >
                            {totpSecret}
                          </code>
                          <button
                            type="button"
                            onClick={() => void handleCopySecret()}
                            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-[#DCE2EA] bg-white px-2.5 text-[12px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                          >
                            {copiedSecret ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-[#1D63ED]" aria-hidden="true" />
                                <span>نُسخ</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>نسخ</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                      <p className="leading-[1.65]">
                        2. أدخل رمز التحقق المكون من 6 أرقام الذي يظهر في التطبيق لإتمام التفعيل.
                      </p>
                    </div>
                  </div>

                  <form onSubmit={handleEnableTwoFactor} className="max-w-xs space-y-3" noValidate>
                    <div>
                      <label
                        htmlFor="totp-enable-code"
                        className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                      >
                        رمز التحقق (6 أرقام)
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
                        className="h-10 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-center text-[17px] font-semibold tracking-[0.22em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-[0.12em] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                      />
                    </div>

                    {totpError && (
                      <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                        {totpError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="submit"
                        disabled={totpSubmitting}
                        className="h-10 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
                      >
                        {totpSubmitting ? 'جاري التحقق...' : 'تأكيد التفعيل'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleItem('2fa')}
                        className="h-10 rounded-xl px-4 text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                      >
                        إلغاء
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <div className="space-y-3">
                  {totpError && (
                    <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                      {totpError}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => void startTwoFactorSetup()}
                    className="h-10 rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                  >
                    إعادة المحاولة
                  </button>
                </div>
              )}
            </div>
          )}

          {isTwoFactorOpen && user.totpEnabled && (
            <form
              onSubmit={handleDisableTwoFactor}
              className="mt-4 max-w-md space-y-3 pr-8"
              noValidate
            >
              <p className="text-[13px] leading-[1.6] text-[#525D6A]">
                لتعطيل المصادقة الثنائية، أدخل رمز التحقق الحالي المكون من 6 أرقام من تطبيق
                المصادقة.
              </p>

              <div className="max-w-xs">
                <label
                  htmlFor="totp-disable-code"
                  className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
                >
                  رمز التحقق (6 أرقام)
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
                  className="h-10 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-center text-[17px] font-semibold tracking-[0.22em] text-[#0D1117] tabular-nums placeholder:font-normal placeholder:tracking-[0.12em] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                />
              </div>

              {totpError && (
                <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
                  {totpError}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={totpSubmitting}
                  className="h-10 rounded-xl bg-[#C0362C] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[#A62D24] disabled:opacity-60"
                >
                  {totpSubmitting ? 'جاري التعطيل...' : 'تأكيد التعطيل'}
                </button>
                <button
                  type="button"
                  onClick={() => toggleItem('2fa')}
                  className="h-10 rounded-xl px-4 text-[13px] font-medium text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </div>
        </div>
      )}
    </section>
  );
}
