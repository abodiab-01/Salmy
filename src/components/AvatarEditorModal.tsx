import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Check,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  ApiError,
  ApiUser,
  deleteAccountAvatar,
  uploadAccountAvatar,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { UserAvatar, clearUserAvatarCache } from './UserAvatar';

const MAX_INPUT_BYTES = 3 * 1024 * 1024; // 3 MB
const OUTPUT_SIZE_PX = 400;
const ALLOWED_INPUT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const VIEWPORT_SIZE = 280;

type Stage = 'choose' | 'camera' | 'crop';

interface AvatarEditorModalProps {
  open: boolean;
  token: string;
  user: ApiUser;
  initials: string;
  onClose: () => void;
  onUserUpdated: (user: ApiUser) => void;
  onNotify?: (message: string) => void;
}

function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Invalid data URL'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function compressCroppedAvatar(
  sourceImage: HTMLImageElement,
  cropRect: { sx: number; sy: number; sSize: number }
): Promise<{ blob: Blob; mimeType: string; dataBase64: string }> {
  const out = document.createElement('canvas');
  out.width = OUTPUT_SIZE_PX;
  out.height = OUTPUT_SIZE_PX;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Clean neutral fill for transparent PNG corners when encoded as JPEG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, OUTPUT_SIZE_PX, OUTPUT_SIZE_PX);
  ctx.drawImage(
    sourceImage,
    cropRect.sx,
    cropRect.sy,
    cropRect.sSize,
    cropRect.sSize,
    0,
    0,
    OUTPUT_SIZE_PX,
    OUTPUT_SIZE_PX
  );

  const preferredOrder: ReadonlyArray<'image/webp' | 'image/jpeg'> = [
    'image/webp',
    'image/jpeg',
  ];
  const qualities = [0.84, 0.74, 0.62, 0.5];

  let bestBlob: Blob | null = null;
  let bestMime: 'image/webp' | 'image/jpeg' = 'image/jpeg';

  for (const mime of preferredOrder) {
    for (const q of qualities) {
      const candidate = await canvasToBlob(out, mime, q);
      if (!candidate) break;
      // Browsers that don't support WebP encoding return image/png — skip and use JPEG
      if (mime === 'image/webp' && candidate.type !== 'image/webp') {
        break;
      }
      bestBlob = candidate;
      bestMime = mime;
      if (candidate.size <= 220 * 1024) {
        break;
      }
    }
    if (bestBlob && bestBlob.size <= 220 * 1024) break;
  }

  if (!bestBlob) {
    throw new Error('Image compression failed');
  }
  const dataBase64 = await blobToBase64(bestBlob);
  return { blob: bestBlob, mimeType: bestMime, dataBase64 };
}

export function AvatarEditorModal({
  open,
  token,
  user,
  initials,
  onClose,
  onUserUpdated,
  onNotify,
}: AvatarEditorModalProps) {
  const { tx } = useLanguage();
  const [stage, setStage] = useState<Stage>('choose');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Selected image source for cropping
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [originalSizeBytes, setOriginalSizeBytes] = useState<number>(0);
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Interactive crop state
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  // Camera state
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraLoading, setCameraLoading] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraFallbackInputRef = useRef<HTMLInputElement>(null);
  const objectUrlRef = useRef<string | null>(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const revokeSourceObjectUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const resetAll = useCallback(() => {
    stopCameraStream();
    revokeSourceObjectUrl();
    setStage('choose');
    setError('');
    setBusy(false);
    setRemoving(false);
    setConfirmRemove(false);
    setImageUrl(null);
    setLoadedImage(null);
    setNaturalSize({ w: 0, h: 0 });
    setOriginalSizeBytes(0);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setCameraLoading(false);
  }, [stopCameraStream, revokeSourceObjectUrl]);

  useEffect(() => {
    if (!open) {
      resetAll();
      return;
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !removing) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
    };
  }, [open, busy, removing, onClose, resetAll]);

  useEffect(() => {
    return () => {
      stopCameraStream();
      revokeSourceObjectUrl();
    };
  }, [stopCameraStream, revokeSourceObjectUrl]);

  // Attach active MediaStream when camera view mounts
  useEffect(() => {
    if (stage !== 'camera' || !streamRef.current || !videoRef.current) return;
    videoRef.current.srcObject = streamRef.current;
    void videoRef.current.play().catch(() => {});
  }, [stage]);

  // Clamp pan offset strictly within image bounds
  const clampOffset = useCallback(
    (rawX: number, rawY: number, z: number, nat: { w: number; h: number }) => {
      if (nat.w <= 0 || nat.h <= 0) return { x: 0, y: 0 };
      const baseScale = Math.max(VIEWPORT_SIZE / nat.w, VIEWPORT_SIZE / nat.h);
      const renderedW = nat.w * baseScale * z;
      const renderedH = nat.h * baseScale * z;
      const maxX = Math.max(0, (renderedW - VIEWPORT_SIZE) / 2);
      const maxY = Math.max(0, (renderedH - VIEWPORT_SIZE) / 2);
      return {
        x: Math.min(maxX, Math.max(-maxX, rawX)),
        y: Math.min(maxY, Math.max(-maxY, rawY)),
      };
    },
    []
  );

  const openCropFromBlob = useCallback(
    (blob: Blob) => {
      setError('');
      revokeSourceObjectUrl();
      const url = URL.createObjectURL(blob);
      objectUrlRef.current = url;

      const img = new Image();
      img.onload = () => {
        setLoadedImage(img);
        setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
        setOriginalSizeBytes(blob.size);
        setImageUrl(url);
        setZoom(1);
        setOffset({ x: 0, y: 0 });
        setStage('crop');
      };
      img.onerror = () => {
        revokeSourceObjectUrl();
        setError(
          tx(
            'تعذر قراءة الصورة المختارة. جرّب صورة أخرى بصيغة JPG أو PNG أو WebP.',
            'Could not read the selected image. Try another JPG, PNG, or WebP file.'
          )
        );
      };
      img.src = url;
    },
    [revokeSourceObjectUrl, tx]
  );

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setConfirmRemove(false);

    if (file.type && !ALLOWED_INPUT_TYPES.has(file.type.toLowerCase())) {
      setError(
        tx(
          'صيغة الصورة غير مدعومة. اختر JPG أو PNG أو WebP.',
          'Unsupported image format. Choose JPG, PNG, or WebP.'
        )
      );
      return;
    }
    if (file.size > MAX_INPUT_BYTES) {
      setError(
        tx(
          `حجم الصورة (${formatKb(file.size)}) يتجاوز الحد الأقصى المسموح به (3 ميجابايت).`,
          `Image size (${formatKb(file.size)}) exceeds the 3 MB limit.`
        )
      );
      return;
    }
    openCropFromBlob(file);
  };

  const startCamera = useCallback(
    async (mode: 'user' | 'environment') => {
      setError('');
      setConfirmRemove(false);
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        cameraFallbackInputRef.current?.click();
        return;
      }

      setCameraLoading(true);
      stopCameraStream();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1080 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        streamRef.current = stream;
        setFacingMode(mode);
        setStage('camera');
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        // Permission denied or unavailable — guide clearly and offer native capture
        setError(
          tx(
            'تعذر تشغيل الكاميرا مباشرة. يمكنك منح الإذن أو التقاط صورة من تطبيق الكاميرا.',
            'Could not open live camera. Allow permission or use the device camera picker.'
          )
        );
        cameraFallbackInputRef.current?.click();
      } finally {
        setCameraLoading(false);
      }
    },
    [stopCameraStream, tx]
  );

  const handleCaptureFrame = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const snap = document.createElement('canvas');
    snap.width = vw;
    snap.height = vh;
    const ctx = snap.getContext('2d');
    if (!ctx) return;

    if (facingMode === 'user') {
      ctx.translate(vw, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, 0, 0, vw, vh);

    snap.toBlob(
      (blob) => {
        if (!blob) {
          setError(tx('تعذر التقاط الصورة.', 'Could not capture photo.'));
          return;
        }
        stopCameraStream();
        openCropFromBlob(blob);
      },
      'image/jpeg',
      0.92
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!loadedImage) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: offset.x,
      originY: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || !drag.active || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setOffset(clampOffset(drag.originX + dx, drag.originY + dy, zoom, naturalSize));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      dragStateRef.current = null;
    }
  };

  const handleZoomChange = (nextZoomRaw: number) => {
    const clampedZ = Math.min(3, Math.max(1, nextZoomRaw));
    setZoom(clampedZ);
    setOffset((prev) => clampOffset(prev.x, prev.y, clampedZ, naturalSize));
  };

  const handleSaveCropped = async () => {
    if (!loadedImage || busy) return;
    setError('');
    setBusy(true);
    try {
      const baseScale = Math.max(
        VIEWPORT_SIZE / naturalSize.w,
        VIEWPORT_SIZE / naturalSize.h
      );
      const totalScale = baseScale * zoom;
      const renderedW = naturalSize.w * totalScale;
      const renderedH = naturalSize.h * totalScale;
      const imgLeft = VIEWPORT_SIZE / 2 - renderedW / 2 + offset.x;
      const imgTop = VIEWPORT_SIZE / 2 - renderedH / 2 + offset.y;

      const sx = Math.max(0, -imgLeft / totalScale);
      const sy = Math.max(0, -imgTop / totalScale);
      const sSize = Math.min(
        naturalSize.w - sx,
        naturalSize.h - sy,
        VIEWPORT_SIZE / totalScale
      );

      const { blob, mimeType, dataBase64 } = await compressCroppedAvatar(
        loadedImage,
        { sx, sy, sSize }
      );

      if (blob.size > MAX_INPUT_BYTES) {
        setError(
          tx(
            'حجم الصورة بعد المعالجة لا يزال يتجاوز 3 ميجابايت.',
            'Processed image still exceeds 3 MB.'
          )
        );
        return;
      }

      const updatedUser = await uploadAccountAvatar(token, {
        mimeType,
        dataBase64,
      });
      clearUserAvatarCache(`/api/users/${encodeURIComponent(user.id)}/avatar`);
      onUserUpdated(updatedUser);
      onNotify?.(
        tx(
          `تم تحديث الصورة الشخصية (${formatKb(blob.size)})`,
          `Profile photo updated (${formatKb(blob.size)})`
        )
      );
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حفظ الصورة حالياً.', 'Could not save profile photo right now.')
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (removing || !user.avatarUrl) return;
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setError('');
    setRemoving(true);
    try {
      const updatedUser = await deleteAccountAvatar(token);
      clearUserAvatarCache(`/api/users/${encodeURIComponent(user.id)}/avatar`);
      onUserUpdated(updatedUser);
      onNotify?.(tx('تمت إزالة الصورة الشخصية', 'Profile photo removed'));
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف الصورة حالياً.', 'Could not remove profile photo right now.')
      );
    } finally {
      setRemoving(false);
    }
  };

  if (!open) return null;

  const baseScale =
    naturalSize.w > 0 && naturalSize.h > 0
      ? Math.max(VIEWPORT_SIZE / naturalSize.w, VIEWPORT_SIZE / naturalSize.h)
      : 1;
  const renderedW = naturalSize.w * baseScale * zoom;
  const renderedH = naturalSize.h * baseScale * zoom;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B12]/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="avatar-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy && !removing) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[420px] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-[0_24px_60px_-20px_rgba(8,11,18,0.45)] dark:border-white/[0.1] dark:bg-[#0F141F]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#EEF1F5] px-4 py-3.5 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-2">
            {stage !== 'choose' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  stopCameraStream();
                  setError('');
                  setStage('choose');
                }}
                aria-label={tx('رجوع', 'Back')}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
              >
                <ArrowRight className="h-4 w-4 ltr:rotate-180" aria-hidden="true" />
              </button>
            )}
            <h2
              id="avatar-modal-title"
              className="truncate text-[14.5px] font-bold text-[#0D1117] dark:text-[#F1F5F9]"
            >
              {stage === 'camera'
                ? tx('التقاط صورة', 'Take photo')
                : stage === 'crop'
                  ? tx('اقتصاص الصورة (1:1)', 'Crop photo (1:1)')
                  : tx('صورة الملف الشخصي', 'Profile photo')}
            </h2>
          </div>

          <button
            type="button"
            disabled={busy || removing}
            onClick={onClose}
            aria-label={tx('إغلاق', 'Close')}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5">
          {/* Hidden file pickers */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleFilePicked}
          />
          <input
            ref={cameraFallbackInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="user"
            className="hidden"
            onChange={handleFilePicked}
          />

          {stage === 'choose' && (
            <div className="space-y-4">
              <div className="flex flex-col items-center py-2 text-center">
                <div className="inline-flex rounded-full p-1 ring-1 ring-[#E2E8F0] dark:ring-white/[0.12]">
                  <UserAvatar
                    token={token}
                    src={user.avatarUrl}
                    alt={user.displayName || user.numioNumber}
                    initials={initials}
                    sizeClass="h-24 w-24"
                    roundedClass="rounded-full"
                    textClass="text-[34px]"
                    toneClass="bg-[#0D1117] text-white dark:bg-[#1D63ED]"
                  />
                </div>
                <p className="mt-3 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx(
                    'الحد الأقصى 3 ميجابايت · يتم القص بنسبة 1:1 والضغط تلقائياً',
                    'Max 3 MB · Automatically cropped 1:1 and compressed'
                  )}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
                >
                  <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{tx('رفع من الجهاز', 'Upload photo')}</span>
                </button>

                <button
                  type="button"
                  disabled={cameraLoading}
                  onClick={() => void startCamera(facingMode)}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] px-4 text-[13px] font-semibold text-[#0D1117] transition-colors hover:border-[#CBD5E1] hover:bg-[#F1F5F9] disabled:opacity-60 dark:border-white/[0.12] dark:bg-white/[0.05] dark:text-[#F1F5F9] dark:hover:bg-white/[0.1]"
                >
                  {cameraLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
                  ) : (
                    <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <span>{tx('تصوير مباشر', 'Take photo')}</span>
                </button>
              </div>

              {user.avatarUrl && (
                <div className="border-t border-[#EEF1F5] pt-3 dark:border-white/[0.08]">
                  <button
                    type="button"
                    disabled={removing}
                    onClick={() => void handleRemoveAvatar()}
                    className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl px-3 text-[12.5px] font-medium transition-colors disabled:opacity-60 ${
                      confirmRemove
                        ? 'bg-[#C0362C] text-white hover:bg-[#A62B22]'
                        : 'text-[#C0362C] hover:bg-[#FFF5F4] dark:text-[#FCA5A5] dark:hover:bg-[#C0362C]/15'
                    }`}
                  >
                    {removing ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {confirmRemove
                        ? tx('اضغط للتأكيد وحذف الصورة', 'Tap again to confirm removal')
                        : tx('إزالة الصورة الحالية', 'Remove current photo')}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {stage === 'camera' && (
            <div className="space-y-4">
              <div className="relative mx-auto h-[280px] w-[280px] overflow-hidden rounded-2xl bg-[#080B12] ring-1 ring-[#E2E8F0] dark:ring-white/10">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={`h-full w-full object-cover ${
                    facingMode === 'user' ? 'scale-x-[-1]' : ''
                  }`}
                />
                {/* Subtle circular alignment ring */}
                <div
                  className="pointer-events-none absolute inset-4 rounded-full border-2 border-dashed border-white/60"
                  aria-hidden="true"
                />
              </div>

              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    void startCamera(facingMode === 'user' ? 'environment' : 'user')
                  }
                  disabled={cameraLoading}
                  aria-label={tx('تبديل الكاميرا', 'Switch camera')}
                  title={tx('تبديل الكاميرا', 'Switch camera')}
                  className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#DCE2EA] bg-[#F8FAFC] text-[#0D1117] transition-colors hover:bg-[#EEF2F6] disabled:opacity-60 dark:border-white/[0.12] dark:bg-white/[0.06] dark:text-[#F1F5F9]"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={handleCaptureFrame}
                  className="inline-flex h-11 flex-1 max-w-[190px] items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('التقاط', 'Capture')}</span>
                </button>
              </div>
            </div>
          )}

          {stage === 'crop' && imageUrl && (
            <div className="space-y-4">
              {/* Interactive 1:1 crop square */}
              <div className="flex flex-col items-center">
                <div
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  onWheel={(e) => {
                    e.preventDefault();
                    handleZoomChange(zoom + (e.deltaY < 0 ? 0.12 : -0.12));
                  }}
                  style={{
                    width: VIEWPORT_SIZE,
                    height: VIEWPORT_SIZE,
                    touchAction: 'none',
                  }}
                  className="relative cursor-grab overflow-hidden rounded-2xl bg-[#080B12] select-none active:cursor-grabbing ring-2 ring-[#1D63ED]/40"
                >
                  <img
                    src={imageUrl}
                    alt={tx('معاينة اقتصاص الصورة', 'Avatar crop preview')}
                    draggable={false}
                    style={{
                      width: renderedW,
                      height: renderedH,
                      maxWidth: 'none',
                      left: `calc(50% + ${offset.x}px)`,
                      top: `calc(50% + ${offset.y}px)`,
                      transform: 'translate(-50%, -50%)',
                    }}
                    className="pointer-events-none absolute"
                  />

                  {/* Rule-of-thirds + circle guide overlay */}
                  <div
                    className="pointer-events-none absolute inset-0 rounded-full border border-white/55 shadow-[0_0_0_999px_rgba(8,11,18,0.34)]"
                    aria-hidden="true"
                  />
                  <div
                    className="pointer-events-none absolute inset-0 border border-white/30"
                    aria-hidden="true"
                  />
                </div>

                <div className="mt-2.5 flex items-center gap-2 text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                  <span>{tx('اسحب لتحريك الصورة', 'Drag to reposition')}</span>
                  {originalSizeBytes > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr" className="tabular-nums">
                        {formatKb(originalSizeBytes)} → 400×400
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Zoom control */}
              <div className="flex items-center gap-2.5 rounded-xl border border-[#EEF1F5] bg-[#F8FAFC] px-3 py-2 dark:border-white/[0.08] dark:bg-white/[0.03]">
                <button
                  type="button"
                  onClick={() => handleZoomChange(zoom - 0.2)}
                  aria-label={tx('تصغير', 'Zoom out')}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#475569] hover:bg-white dark:text-[#CBD5E1] dark:hover:bg-white/[0.08]"
                >
                  <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <input
                  type="range"
                  min={1}
                  max={3}
                  step={0.02}
                  value={zoom}
                  onChange={(e) => handleZoomChange(Number(e.target.value))}
                  aria-label={tx('مستوى التكبير', 'Zoom level')}
                  className="h-1.5 flex-1 cursor-pointer accent-[#1D63ED]"
                />
                <button
                  type="button"
                  onClick={() => handleZoomChange(zoom + 0.2)}
                  aria-label={tx('تكبير', 'Zoom in')}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#475569] hover:bg-white dark:text-[#CBD5E1] dark:hover:bg-white/[0.08]"
                >
                  <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setOffset({ x: 0, y: 0 });
                  }}
                  aria-label={tx('إعادة ضبط', 'Reset crop')}
                  title={tx('إعادة ضبط', 'Reset crop')}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#64748B] hover:bg-white hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {/* Save / Cancel */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl border border-[#DCE2EA] bg-white px-3.5 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F8FAFC] disabled:opacity-60 dark:border-white/[0.12] dark:bg-white/[0.04] dark:text-[#F1F5F9] dark:hover:bg-white/[0.08]"
                >
                  {tx('تغيير', 'Change')}
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveCropped()}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
                >
                  {busy ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>{tx('جاري الضغط والحفظ...', 'Compressing & saving...')}</span>
                    </>
                  ) : (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      <span>{tx('حفظ الصورة', 'Save photo')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {error && (
            <p
              className="mt-3 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-3 py-2 text-[12px] font-medium text-[#C0362C] dark:border-[#C0362C]/35 dark:bg-[#C0362C]/10 dark:text-[#FCA5A5]"
              role="alert"
            >
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
