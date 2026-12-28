import { useCallback, useEffect, useState } from 'react';
import { ArrowUpLeft, ArrowUpRight, Check, Copy, RefreshCw } from 'lucide-react';
import { generateNumioNumber } from '../lib/api';
import { useLanguage } from '../lib/i18n';

interface ChatPreviewProps {
  onReserveNumber: (numioNumber: string) => void;
  onStartLogin: () => void;
}

function splitNumioGroups(raw: string): [string, string, string] {
  const clean = raw.replace(/\D/g, '').padEnd(11, '•').slice(0, 11);
  return [clean.slice(0, 3), clean.slice(3, 7), clean.slice(7, 11)];
}

export function ChatPreview({ onReserveNumber, onStartLogin }: ChatPreviewProps) {
  const { isEn, tx } = useLanguage();
  const [candidateNumber, setCandidateNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  const rollNumber = useCallback(async () => {
    setLoading(true);
    setCopied(false);
    try {
      const data = await generateNumioNumber();
      setCandidateNumber(data.numioNumber);
    } catch {
      setCandidateNumber('');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void rollNumber();
  }, [rollNumber]);

  const handleCopy = async () => {
    if (!candidateNumber || loading) return;
    try {
      await navigator.clipboard.writeText(candidateNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const [g1, g2, g3] = splitNumioGroups(loading ? '' : candidateNumber);

  return (
    <div
      className="numio-ticket-surface relative w-full overflow-hidden rounded-2xl border border-white/14 p-6 text-white shadow-[0_32px_80px_-28px_rgba(0,0,0,0.8)] backdrop-blur-md sm:p-7"
      aria-label={tx('حجز رقم Salmy فريد', 'Reserve a unique Salmy number')}
    >
      {/* Subtle architectural corner hairlines */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-l from-transparent via-[#3B82FF]/60 to-transparent"
        aria-hidden="true"
      />

      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-4">
        <div className="min-w-0">
          <p className="text-[12px] font-medium text-white/60">
            {tx('هوية رقمية متاحة الآن', 'Available digital identity')}
          </p>
          <p className="mt-0.5 text-[14px] font-semibold text-white">
            {tx('بطاقة رقم Salmy', 'Salmy Number Card')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void rollNumber()}
          disabled={loading}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/14 bg-white/[0.04] px-3 text-[12px] font-medium text-white/90 transition-colors duration-150 hover:border-white/28 hover:bg-white/[0.09] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-[#60A5FA] ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{tx('توليد رقم آخر', 'Generate another')}</span>
        </button>
      </div>

      {/* Laser-etched 11-digit monospace identity plate */}
      <div className="py-7 sm:py-8">
        <div
          dir="ltr"
          className={`flex items-center justify-center gap-2.5 sm:gap-3.5 font-id text-[clamp(1.75rem,3.1vw,2.6rem)] font-medium tracking-[0.06em] transition-opacity duration-200 ${
            loading ? 'opacity-45' : 'opacity-100'
          }`}
          aria-live="polite"
        >
          <span className="text-[#60A5FA]">{g1}</span>
          <span className="h-5 w-px bg-white/18" aria-hidden="true" />
          <span className="text-white">{g2}</span>
          <span className="h-5 w-px bg-white/18" aria-hidden="true" />
          <span className="text-white">{g3}</span>
        </div>

        <div className="mt-5 flex items-center justify-center gap-3 text-[12px] text-white/55">
          <span>{tx('بدون شريحة SIM', 'No SIM card')}</span>
          <span aria-hidden="true">·</span>
          <span>{tx('11 رقماً', '11 digits')}</span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={loading || !candidateNumber}
            className="inline-flex items-center gap-1 text-white/80 transition-colors hover:text-white disabled:opacity-40"
          >
            {copied ? (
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
      </div>

      {/* Ticket action bar */}
      <div className="flex flex-col gap-2.5 border-t border-white/10 pt-4 sm:flex-row">
        <button
          type="button"
          onClick={() => onReserveNumber(candidateNumber)}
          disabled={loading || !/^\d{11}$/.test(candidateNumber)}
          className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-5 text-[13.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1652C9] disabled:opacity-50"
        >
          <span>{tx('احجز هذا الرقم', 'Reserve this number')}</span>
          {isEn ? (
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          ) : (
            <ArrowUpLeft className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          onClick={onStartLogin}
          className="inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/14 px-5 text-[13.5px] font-medium text-white/85 transition-colors duration-150 hover:border-white/30 hover:bg-white/[0.06] hover:text-white"
        >
          {tx('لدي رقم بالفعل', 'I already have a number')}
        </button>
      </div>
    </div>
  );
}
