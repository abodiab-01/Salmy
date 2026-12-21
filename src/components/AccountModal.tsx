import { useEffect, useState } from 'react';
import { Check, Copy, Eye, EyeOff, X } from 'lucide-react';
import { ApiError, ApiUser, updateAccountSettings } from '../lib/api';

interface AccountModalProps {
  isOpen: boolean;
  token: string | null;
  user: ApiUser | null;
  onClose: () => void;
  onUserUpdated: (user: ApiUser) => void;
}

export function AccountModal({
  isOpen,
  token,
  user,
  onClose,
  onUserUpdated,
}: AccountModalProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');

  useEffect(() => {
    if (isOpen && user) {
      setEmail(user.email ?? '');
      setPassword('');
      setError('');
      setSavedMessage('');
      setCopied(false);
    }
  }, [isOpen, user]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen || !user || !token) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(user.numioNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const trimmedEmail = email.trim();
    const payload: { email?: string; password?: string } = {};

    if (trimmedEmail && trimmedEmail.toLowerCase() !== (user.email ?? '').toLowerCase()) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setError('يرجى إدخال بريد إلكتروني صحيح.');
        return;
      }
      payload.email = trimmedEmail;
    }

    if (password) {
      if (password.length < 6) {
        setError('كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.');
        return;
      }
      payload.password = password;
    }

    if (!payload.email && !payload.password) {
      setError('لم تقم بإدخال أي تغيير لحفظه.');
      return;
    }

    setError('');
    setSavedMessage('');
    setSaving(true);

    try {
      const updated = await updateAccountSettings(token, payload);
      onUserUpdated(updated);
      setPassword('');
      setSavedMessage('تم حفظ إعدادات حسابك في قاعدة البيانات.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحديث الحساب حالياً.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-account-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter w-full max-w-[420px] rounded-[24px] border border-[#E4E8EE] bg-white p-6 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)] sm:p-7">
        <div className="flex items-center justify-between gap-4">
          <h2 id="numio-account-title" className="text-[19px] font-semibold text-[#0D1117]">
            إعدادات حسابك
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[#E4E8EE] bg-[#F5F7FA] px-4 py-3">
          <div>
            <p className="text-[12px] text-[#687382]">رقمك في Numio</p>
            <p
              className="mt-0.5 text-[18px] font-bold tracking-[0.04em] text-[#0D1117] tabular-nums"
              dir="ltr"
            >
              {user.numioNumber}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-3 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC]"
          >
            {copied ? (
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

        <form onSubmit={handleSave} className="mt-5 space-y-4" noValidate>
          <div>
            <label
              htmlFor="account-password"
              className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
            >
              {user.hasPassword ? 'تغيير كلمة المرور' : 'تعيين كلمة مرور'}
            </label>
            <div className="relative" dir="ltr">
              <input
                id="account-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="6 أحرف على الأقل"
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
            {!user.hasPassword && (
              <p className="mt-1 text-[12px] text-[#687382]">
                لم تعيّن كلمة مرور بعد — عيّنها الآن لتتمكن من الدخول لاحقاً.
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="account-email"
              className="mb-1.5 block text-[13px] font-medium text-[#0D1117]"
            >
              ربط بريد إلكتروني (للاسترداد)
            </label>
            <input
              id="account-email"
              type="email"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              autoComplete="email"
              maxLength={120}
              className="h-11 w-full rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-left text-[14px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
            />
          </div>

          {error && (
            <p className="text-[13px] font-medium text-[#C0362C]" role="alert">
              {error}
            </p>
          )}
          {savedMessage && (
            <p className="text-[13px] font-medium text-[#1D63ED]" role="status">
              {savedMessage}
            </p>
          )}

          <button
            type="submit"
            disabled={saving}
            className="h-11 w-full rounded-xl bg-[#1D63ED] px-5 text-[14px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
          >
            {saving ? 'جاري الحفظ...' : 'حفظ التغييرات'}
          </button>
        </form>
      </div>
    </div>
  );
}
