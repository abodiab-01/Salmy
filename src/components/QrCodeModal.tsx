import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, X } from 'lucide-react';
import { NumioLogo } from './NumioLogo';

interface QrCodeModalProps {
  isOpen: boolean;
  numioNumber: string;
  displayName: string;
  onClose: () => void;
}

export function QrCodeModal({ isOpen, numioNumber, displayName, onClose }: QrCodeModalProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setError('');

    const payload = `numio:${numioNumber}`;
    QRCode.toDataURL(payload, {
      width: 560,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0D1117',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setError('تعذر إنشاء رمز QR حالياً.');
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
    link.download = `numio-${numioNumber}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/45 px-4 py-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="numio-qr-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[380px] rounded-[24px] border border-[#E4E8EE] bg-white p-6 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)]">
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

        <div className="mt-5 text-center">
          <h2 id="numio-qr-title" className="text-[19px] font-semibold text-[#0D1117]">
            رمز QR الخاص بك
          </h2>
          <p className="mt-1 text-[13px] text-[#525D6A]">
            امسح هذا الرمز من تطبيق Numio لإضافتك إلى جهات الاتصال فوراً.
          </p>
        </div>

        <div className="mt-5 flex flex-col items-center rounded-[20px] border border-[#E4E8EE] bg-[#F5F7FA] p-5">
          <div className="flex h-[220px] w-[220px] items-center justify-center overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white p-2">
            {error ? (
              <p className="px-3 text-center text-[13px] text-[#C0362C]">{error}</p>
            ) : dataUrl ? (
              <img
                src={dataUrl}
                alt={`رمز QR للرقم ${numioNumber}`}
                className="h-full w-full object-contain"
              />
            ) : (
              <span className="text-[13px] text-[#687382]">جاري التجهيز...</span>
            )}
          </div>

          {displayName && displayName !== numioNumber && (
            <p className="mt-4 text-[15px] font-semibold text-[#0D1117]">{displayName}</p>
          )}
          <p
            className={`${displayName && displayName !== numioNumber ? 'mt-0.5' : 'mt-4'} text-[21px] font-bold tracking-[0.06em] text-[#1D63ED] tabular-nums`}
            dir="ltr"
          >
            {numioNumber}
          </p>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                <span>تم النسخ</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>نسخ الرقم</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            disabled={!dataUrl}
            className="inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>حفظ الصورة</span>
          </button>
        </div>
      </div>
    </div>
  );
}
