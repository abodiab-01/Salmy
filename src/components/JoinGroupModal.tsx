import { useEffect, useState } from 'react';
import { ArrowLeft, Hash, QrCode, X } from 'lucide-react';
import { useLanguage } from '../lib/i18n';

interface JoinGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitCode: (code: string) => void;
  onScanQr: () => void;
}

function normalizeInviteCodeInput(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:(?:salmy|numio):\/\/group\/|(?:salmy|numio)-group:|(?:salmy|numio):group:)/i, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

export function JoinGroupModal({
  isOpen,
  onClose,
  onSubmitCode,
  onScanQr,
}: JoinGroupModalProps) {
  const { isEn, tx } = useLanguage();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setCode('');
    setError('');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim().replace(
      /^(?:(?:salmy|numio):\/\/group\/|(?:salmy|numio)-group:|(?:salmy|numio):group:)/i,
      ''
    ).replace(/\s+/g, '');
    if (trimmed.length < 6 || !/^[A-Za-z0-9_-]{6,64}$/.test(trimmed)) {
      setError(
        tx(
          'أدخل كود مجموعة صحيحاً (مثال: S-GR0001777HHJ).',
          'Enter a valid group code (e.g. S-GR0001777HHJ).'
        )
      );
      return;
    }
    setError('');
    onSubmitCode(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-[#080B12]/65 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="join-group-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[400px] overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.48)] dark:border-white/12 dark:bg-[#0F1626]">
        <div className="flex items-center justify-between border-b border-[#E5E9F0] px-5 py-4 dark:border-white/10">
          <h2
            id="join-group-modal-title"
            className="text-[15.5px] font-bold text-[#0D1117] dark:text-white"
          >
            {tx('انضمام إلى مجموعة', 'Join a group')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('إغلاق', 'Close')}
            className="inline-flex h-8.5 w-8.5 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div>
            <label
              htmlFor="join-group-code-input"
              className="block text-[13px] font-semibold text-[#0D1117] dark:text-white"
            >
              {tx('كود المجموعة', 'Group code')}
            </label>
            <p className="mt-1 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
              {tx(
                'أدخل كود المجموعة (أرقام وأحرف) لمعاينة تفاصيلها قبل الانضمام.',
                'Enter the group code (letters and numbers) to preview before joining.'
              )}
            </p>
            <div className="relative mt-2.5">
              <Hash
                className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]"
                aria-hidden="true"
              />
              <input
                id="join-group-code-input"
                type="text"
                dir="ltr"
                autoFocus
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                value={code}
                onChange={(e) => {
                  const raw = e.target.value;
                  // Keep lowercase intact if user pastes a legacy base64url code (>20 chars with _ or lowercase), otherwise uppercase
                  const stripped = raw.replace(
                    /^(?:(?:salmy|numio):\/\/group\/|(?:salmy|numio)-group:|(?:salmy|numio):group:)/i,
                    ''
                  );
                  const next = stripped.includes('_') ? stripped.replace(/\s+/g, '') : normalizeInviteCodeInput(raw);
                  setCode(next);
                  if (error) setError('');
                }}
                placeholder="S-GR0001777HHJ"
                className="font-id h-11.5 w-full rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] pe-4 ps-10 text-left text-[14px] font-semibold tracking-[0.06em] text-[#0D1117] placeholder:font-normal placeholder:tracking-normal placeholder:text-[#94A3B8] transition-colors focus:border-[#1D63ED] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/15 dark:bg-[#0B0F19] dark:text-white dark:focus:bg-[#0B0F19]"
              />
            </div>
            {error && (
              <p className="mt-2 text-[12px] font-medium text-[#DC2626] dark:text-red-400" role="alert">
                {error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={code.trim().length < 6}
            className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] disabled:opacity-50"
          >
            <span>{tx('متابعة للانضمام', 'Continue to join')}</span>
            <ArrowLeft className={`h-4 w-4 ${isEn ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>

          <div className="flex items-center gap-3 py-0.5">
            <span className="h-px flex-1 bg-[#E5E9F0] dark:bg-white/10" aria-hidden="true" />
            <span className="text-[11.5px] font-medium text-[#94A3B8]">
              {tx('أو', 'OR')}
            </span>
            <span className="h-px flex-1 bg-[#E5E9F0] dark:bg-white/10" aria-hidden="true" />
          </div>

          <button
            type="button"
            onClick={onScanQr}
            className="inline-flex h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-4 text-[13.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] dark:border-[#1D63ED]/35 dark:bg-[#1D63ED]/15 dark:text-[#93C5FD] dark:hover:bg-[#1D63ED]/25"
          >
            <QrCode className="h-4.5 w-4.5" aria-hidden="true" />
            <span>{tx('مسح رمز QR', 'Scan QR code')}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
