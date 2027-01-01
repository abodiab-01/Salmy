import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImageUp, X } from 'lucide-react';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

interface QrScannerModalProps {
  isOpen: boolean;
  mode?: 'auto' | 'contact' | 'group';
  onScan: (numioNumber: string) => void;
  onScanGroupInvite?: (inviteCode: string) => void;
  onClose: () => void;
}

/**
 * Strictly parses a Salmy QR payload: accepts `salmy:<digits>` (or legacy `numio:<digits>`) or bare digits.
 * Never executes, redirects, or renders arbitrary URLs from scanned QR codes.
 */
function extractNumioNumber(raw: string): string | null {
  const trimmed = raw.trim();
  const prefixed = trimmed.match(/^(?:salmy|numio):(\d{1,20})$/i);
  if (prefixed) return prefixed[1];

  const digitsOnly = trimmed.replace(/\s+/g, '');
  if (/^\d{1,20}$/.test(digitsOnly)) return digitsOnly;

  return null;
}

function extractGroupInviteCode(raw: string, mode: 'auto' | 'contact' | 'group'): string | null {
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^(?:(?:salmy|numio):\/\/group\/|(?:salmy|numio)-group:|(?:salmy|numio):group:)([A-Za-z0-9_-]{6,64})$/i
  );
  if (match) return match[1];
  if (/^S-GR[A-Za-z0-9-]{3,28}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (mode === 'group' && /^[A-Za-z0-9_-]{6,64}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function QrScannerModal({
  isOpen,
  mode = 'auto',
  onScan,
  onScanGroupInvite,
  onClose,
}: QrScannerModalProps) {
  const { tx } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handledRef = useRef(false);

  const [cameraStatus, setCameraStatus] = useState<'starting' | 'active' | 'error'>('starting');
  const [error, setError] = useState('');

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleDecoded = useCallback(
    (payload: string) => {
      if (handledRef.current) return;

      const groupCode = extractGroupInviteCode(payload, mode);
      if (groupCode && onScanGroupInvite && mode !== 'contact') {
        handledRef.current = true;
        stopCamera();
        onScanGroupInvite(groupCode);
        return;
      }

      if (mode === 'group') {
        setError(txGlobal('هذا الرمز ليس رمز دعوة لمجموعة Salmy صالحة.', 'This code is not a valid Salmy group invite QR code.'));
        return;
      }

      const number = extractNumioNumber(payload);
      if (!number) {
        setError(txGlobal('هذا الرمز لا يحتوي على رقم Salmy أو رمز مجموعة صالح.', 'This code does not contain a valid Salmy number or group invite.'));
        return;
      }
      handledRef.current = true;
      stopCamera();
      onScan(number);
    },
    [mode, onScan, onScanGroupInvite, stopCamera]
  );

  useEffect(() => {
    if (!isOpen) return;
    handledRef.current = false;
    setError('');
    setCameraStatus('starting');

    let cancelled = false;

    const scanLoop = () => {
      if (cancelled || handledRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState >= video.HAVE_ENOUGH_DATA) {
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (width > 0 && height > 0) {
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, width, height);
            const imageData = ctx.getImageData(0, 0, width, height);
            const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: 'dontInvert',
            });
            if (decoded?.data) {
              handleDecoded(decoded.data);
              if (handledRef.current) return;
            }
          }
        }
      }
      rafRef.current = window.requestAnimationFrame(scanLoop);
    };

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) {
          setCameraStatus('error');
          setError(txGlobal('الكاميرا غير متوفرة في هذا المتصفح. يمكنك اختيار صورة للرمز بدلاً من ذلك.', 'Camera is unavailable in this browser. You can choose a QR image instead.'));
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraStatus('active');
        rafRef.current = window.requestAnimationFrame(scanLoop);
      } catch {
        if (!cancelled) {
          setCameraStatus('error');
          setError(txGlobal('تعذر الوصول إلى الكاميرا. اسمح بإذن الكاميرا أو اختر صورة رمز QR.', 'Unable to access camera. Allow camera permission or choose a QR image.'));
        }
      }
    };

    void startCamera();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopCamera();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', handleKey);
      stopCamera();
    };
  }, [isOpen, handleDecoded, onClose, stopCamera]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError('');
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = canvasRef.current ?? document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          setError(txGlobal('تعذر قراءة الصورة.', 'Could not read image.'));
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (!decoded?.data) {
          setError(txGlobal('لم يتم العثور على رمز QR واضح في هذه الصورة.', 'No clear QR code was found in this image.'));
          return;
        }
        handleDecoded(decoded.data);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setError(txGlobal('تعذر فتح ملف الصورة المختار.', 'Could not open the selected image file.'));
    };
    img.src = objectUrl;
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0D1117]/60 px-4 py-6 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-scanner-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          stopCamera();
          onClose();
        }
      }}
    >
      <div className="animate-modal-enter relative w-full max-w-[400px] rounded-[24px] border border-[#E4E8EE] bg-white p-5 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.38)] sm:p-6">
        <div className="flex items-center justify-between gap-4">
          <h2 id="qr-scanner-title" className="text-[18px] font-semibold text-[#0D1117]">
            {mode === 'group' ? tx('عرض مجموعة بواسطة QR', 'View group via QR') : tx('مسح رمز QR', 'Scan QR code')}
          </h2>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label={tx('إغلاق الماسح', 'Close scanner')}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#525D6A] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-1.5 text-[13px] text-[#525D6A]">
          {mode === 'group'
            ? tx('وجّه الكاميرا نحو رمز QR الخاص بالمجموعة أو اختر صورته لعرض تفاصيلها والانضمام.', 'Point your camera at a group QR code or choose its image to preview and join.')
            : tx('وجّه الكاميرا نحو رمز QR الخاص برقم Salmy أو مجموعة، أو اختر صورة من جهازك.', 'Point your camera at a Salmy number or group QR code, or choose an image from your device.')}
        </p>

        {/* Camera viewfinder */}
        <div className="relative mt-4 aspect-square w-full overflow-hidden rounded-[20px] bg-[#0D1117]">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`h-full w-full object-cover ${cameraStatus === 'active' ? 'opacity-100' : 'opacity-0'}`}
          />

          {/* Subtle corner reticle frame when camera active */}
          {cameraStatus === 'active' && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative h-56 w-56 rounded-2xl border-2 border-white/80 shadow-[0_0_0_999px_rgba(13,17,23,0.35)]" />
            </div>
          )}

          {cameraStatus === 'starting' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/85">
              <Camera className="h-8 w-8" aria-hidden="true" />
              <span className="text-[13px]">{tx('جاري تشغيل الكاميرا...', 'Starting camera...')}</span>
            </div>
          )}

          {cameraStatus === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center text-white/90">
              <Camera className="h-8 w-8 text-white/60" aria-hidden="true" />
              <span className="text-[13px] leading-relaxed">
                {tx('الكاميرا غير متاحة حالياً. يمكنك رفع صورة رمز QR بالأسفل.', 'Camera is currently unavailable. You can upload a QR image below.')}
              </span>
            </div>
          )}
        </div>

        <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

        {error && (
          <p className="mt-3 text-[13px] font-medium text-[#C0362C]" role="alert">
            {error}
          </p>
        )}

        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleImageUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-4 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
          >
            <ImageUp className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
            <span>{tx('اختيار صورة QR', 'Choose QR image')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl bg-[#F5F7FA] px-5 text-[13px] font-medium text-[#0D1117] transition-colors hover:bg-[#E8EDF3]"
          >
            {tx('إلغاء', 'Cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
