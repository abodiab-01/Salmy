import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, X } from 'lucide-react';
import { NumioLogo } from './NumioLogo';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

interface QrCodeModalProps {
  isOpen: boolean;
  numioNumber: string;
  displayName: string;
  onClose: () => void;
}

function splitNumio(raw: string): [string, string, string] | null {
  const clean = raw.replace(/\D/g, '');
  if (clean.length !== 11) return null;
  return [clean.slice(0, 3), clean.slice(3, 7), clean.slice(7, 11)];
}

export function QrCodeModal({ isOpen, numioNumber, displayName, onClose }: QrCodeModalProps) {
  const { tx } = useLanguage();
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setError('');

    const payload = `salmy:${numioNumber}`;
    QRCode.toDataURL(payload, {
      width: 560,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#080B12',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setError(txGlobal('تعذر إنشاء رمز QR حالياً.', 'Unable to generate QR code right now.'));
      });

    return () => {
      active = false;
    };
  }, [isOpen, numioNumber]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const groups = splitNumio(numioNumber);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(numioNumber);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  };

  const handleDownload = () => {
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `salmy-${numioNumber}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B12]/60 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-qr-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[380px] overflow-hidden rounded-xl border border-white/14 bg-[#080B12] text-white shadow-[0_32px_70px_-24px_rgba(0,0,0,0.65)]">
        <div className="numio-obsidian-grid pointer-events-none absolute inset-0 opacity-35" aria-hidden="true" />
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-l from-transparent via-[#3B82FF]/70 to-transparent"
          aria-hidden="true"
        />

        <div className="relative p-6">
          <div className="flex items-center justify-between gap-4">
            <NumioLogo size="sm" variant="light" />
            <button
              type="button"
              onClick={onClose}
              aria-label={tx('إغلاق النافذة', 'Close modal')}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/14 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-5 text-center">
            <h2 id="numio-qr-title" className="text-[19px] font-bold text-white">
              {tx('رمز QR الشخصي', 'Personal QR code')}
            </h2>
            <p className="mt-1 text-[13px] text-white/65">
              {tx('امسح هذا الرمز لإضافتك إلى جهات الاتصال فوراً.', 'Scan this code to add you to contacts instantly.')}
            </p>
          </div>

          <div className="mt-5 flex flex-col items-center rounded-xl border border-white/12 bg-white/[0.04] p-5">
            <div className="flex h-[214px] w-[214px] items-center justify-center overflow-hidden rounded-lg bg-white p-2.5">
              {error ? (
                <p className="px-3 text-center text-[13px] text-[#C0362C]">{error}</p>
              ) : dataUrl ? (
                <img
                  src={dataUrl}
                  alt={tx(`رمز QR للرقم ${numioNumber}`, `QR code for ${numioNumber}`)}
                  className="h-full w-full object-contain"
                />
              ) : (
                <span className="text-[13px] text-[#687382]">{tx('جاري التجهيز...', 'Generating...')}</span>
              )}
            </div>

            {displayName && displayName !== numioNumber && (
              <p className="mt-4 text-[14.5px] font-semibold text-white">{displayName}</p>
            )}
            <div
              dir="ltr"
              className={`${
                displayName && displayName !== numioNumber ? 'mt-1' : 'mt-4'
              } font-id flex items-center justify-center gap-2 text-[20px] font-medium tracking-[0.06em]`}
            >
              {groups ? (
                <>
                  <span className="text-[#60A5FA]">{groups[0]}</span>
                  <span className="h-4 w-px bg-white/20" aria-hidden="true" />
                  <span className="text-white">{groups[1]}</span>
                  <span className="h-4 w-px bg-white/20" aria-hidden="true" />
                  <span className="text-white">{groups[2]}</span>
                </>
              ) : (
                <span className="text-[#60A5FA]">{numioNumber}</span>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-white/16 bg-white/[0.04] px-4 text-[13px] font-medium text-white transition-colors hover:bg-white/[0.1]"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4 text-[#60A5FA]" aria-hidden="true" />
                  <span>{tx('تم النسخ', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('نسخ الرقم', 'Copy number')}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDownload}
              disabled={!dataUrl}
              className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{tx('حفظ الصورة', 'Save image')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
