import { memo, useEffect, useRef, useState } from 'react';
import {
  CheckCheck,
  Download,
  EyeOff,
  FileAudio,
  FileText,
  Pause,
  Play,
  RotateCw,
  ShieldCheck,
  Video as VideoIcon,
  X,
} from 'lucide-react';
import { ApiAttachment, ApiError, fetchAttachmentBlob, openViewOnceAttachmentBlob } from '../lib/api';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

const blobUrlCache = new Map<string, string>();

export function clearAttachmentBlobCache(): void {
  for (const url of blobUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  blobUrlCache.clear();
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.floor(seconds ?? 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getAttachmentPreviewLabel(attachment: ApiAttachment): string {
  if (attachment.isViewOnce) {
    if (attachment.kind === 'video') return txGlobal('فيديو لمرة واحدة', 'View-once video');
    if (attachment.kind === 'audio') return txGlobal('رسالة صوتية لمرة واحدة', 'View-once voice note');
    return txGlobal('صورة لمرة واحدة', 'View-once photo');
  }
  if (attachment.kind === 'image') return txGlobal('صورة', 'Image');
  if (attachment.kind === 'video') return txGlobal('فيديو', 'Video');
  if (attachment.kind === 'audio') return txGlobal('رسالة صوتية', 'Voice message');
  return txGlobal(`ملف: ${attachment.name}`, `File: ${attachment.name}`);
}

export function triggerBlobDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useAuthorizedBlobUrl(token: string, url: string, enabled: boolean) {
  const cacheKey = `${token ? token.slice(0, 40) : 'cookie'}:${url}`;
  const [objectUrl, setObjectUrl] = useState<string | null>(() =>
    enabled ? (blobUrlCache.get(cacheKey) ?? null) : null
  );
  const [loading, setLoading] = useState(() => enabled && !blobUrlCache.has(cacheKey));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const cached = blobUrlCache.get(cacheKey);
    if (cached) {
      setObjectUrl(cached);
      setLoading(false);
      setFailed(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setFailed(false);

    fetchAttachmentBlob(token, url)
      .then((blob) => {
        if (cancelled) return;
        const created = URL.createObjectURL(blob);
        blobUrlCache.set(cacheKey, created);
        setObjectUrl(created);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, url, cacheKey, enabled]);

  return { objectUrl, loading, failed };
}

function AudioAttachmentPlayer({
  token,
  attachment,
  isMe,
}: {
  token: string;
  attachment: ApiAttachment;
  isMe: boolean;
}) {
  const { tx } = useLanguage();
  const { objectUrl, loading, failed } = useAuthorizedBlobUrl(token, attachment.url, true);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(attachment.durationSec ?? 0);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el || !objectUrl) return;
    if (el.paused) {
      void el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = audioRef.current;
    const next = Number(e.target.value);
    if (!el || !Number.isFinite(next)) return;
    el.currentTime = next;
    setCurrentTime(next);
  };

  const totalDuration = duration > 0 ? duration : attachment.durationSec ?? 0;
  const progressMax = totalDuration > 0 ? totalDuration : 1;

  return (
    <div className="flex min-w-[230px] max-w-[300px] items-center gap-2.5" dir="ltr">
      {objectUrl && (
        <audio
          ref={audioRef}
          src={objectUrl}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCurrentTime(0);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
              setDuration(e.currentTarget.duration);
            }
          }}
        />
      )}

      <button
        type="button"
        onClick={togglePlay}
        disabled={loading || failed || !objectUrl}
        aria-label={playing ? tx('إيقاف الصوت', 'Pause audio') : tx('تشغيل الصوت', 'Play audio')}
        className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50 ${
          isMe
            ? 'bg-white/20 text-white hover:bg-white/30'
            : 'bg-[#EEF4FF] text-[#1D63ED] hover:bg-[#DFEAFE]'
        }`}
      >
        {playing ? (
          <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
        ) : (
          <Play className="h-4 w-4 translate-x-[1px] fill-current" aria-hidden="true" />
        )}
      </button>

      <div className="min-w-0 flex-1">
        <input
          type="range"
          min={0}
          max={progressMax}
          step={0.1}
          value={Math.min(currentTime, progressMax)}
          onChange={handleSeek}
          disabled={!objectUrl}
          aria-label={tx('التحكم في موضع الصوت', 'Seek audio')}
          className={`h-1.5 w-full cursor-pointer appearance-none rounded-full ${
            isMe ? 'bg-white/30 accent-white' : 'bg-[#DCE2EA] accent-[#1D63ED]'
          }`}
        />
        <div
          className={`mt-1 flex items-center justify-between gap-2 text-[11px] tabular-nums ${
            isMe ? 'text-white/80' : 'text-[#687382]'
          }`}
        >
          <span>{playing || currentTime > 0 ? formatDuration(currentTime) : formatDuration(totalDuration)}</span>
          <span className="flex items-center gap-1 truncate">
            <FileAudio className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{failed ? tx('تعذر التحميل', 'Failed to load') : loading ? '...' : formatFileSize(attachment.sizeBytes)}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function ImageAttachmentView({
  token,
  attachment,
  isMe,
  onPreviewImage,
}: {
  token: string;
  attachment: ApiAttachment;
  isMe: boolean;
  onPreviewImage: (src: string, name: string) => void;
}) {
  const { tx } = useLanguage();
  const { objectUrl, loading, failed } = useAuthorizedBlobUrl(token, attachment.url, true);

  if (loading) {
    return (
      <div
        className={`flex h-44 w-56 items-center justify-center rounded-xl text-[12px] ${
          isMe ? 'bg-white/15 text-white/80' : 'bg-[#F5F7FA] text-[#687382]'
        }`}
      >
        {tx('جاري تحميل الصورة...', 'Loading image...')}
      </div>
    );
  }

  if (failed || !objectUrl) {
    return (
      <div
        className={`flex h-28 w-52 items-center justify-center rounded-xl text-[12px] ${
          isMe ? 'bg-white/15 text-white/85' : 'bg-[#F5F7FA] text-[#C0362C]'
        }`}
      >
        {tx('تعذر عرض الصورة', 'Could not load image')}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreviewImage(objectUrl, attachment.name)}
      className="block overflow-hidden rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/40"
      aria-label={tx(`عرض الصورة ${attachment.name}`, `View image ${attachment.name}`)}
    >
      <img
        src={objectUrl}
        alt={attachment.name}
        className="max-h-[300px] w-auto max-w-[min(280px,65vw)] rounded-xl object-cover"
      />
    </button>
  );
}

function FileAttachmentView({
  token,
  attachment,
  isMe,
}: {
  token: string;
  attachment: ApiAttachment;
  isMe: boolean;
}) {
  const { tx } = useLanguage();
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const blob = await fetchAttachmentBlob(token, attachment.url);
      triggerBlobDownload(blob, attachment.name);
    } catch {
      // Ignore silent failure
    } finally {
      setDownloading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleDownload()}
      disabled={downloading}
      className={`flex min-w-[210px] max-w-[290px] items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors disabled:opacity-60 ${
        isMe
          ? 'bg-white/15 text-white hover:bg-white/25'
          : 'bg-[#F5F7FA] text-[#0D1117] hover:bg-[#EEF4FF]'
      }`}
    >
      <span
        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
          isMe ? 'bg-white/20 text-white' : 'bg-white text-[#1D63ED]'
        }`}
      >
        <FileText className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold" dir="auto">
          {attachment.name}
        </span>
        <span
          className={`mt-0.5 block text-[11px] tabular-nums ${
            isMe ? 'text-white/80' : 'text-[#687382]'
          }`}
          dir="ltr"
        >
          {downloading ? tx('جاري التحميل...', 'Downloading...') : formatFileSize(attachment.sizeBytes)}
        </span>
      </span>
      <Download className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
    </button>
  );
}

function VideoAttachmentView({
  token,
  attachment,
  isMe,
}: {
  token: string;
  attachment: ApiAttachment;
  isMe: boolean;
}) {
  const { tx } = useLanguage();
  const { objectUrl, loading, failed } = useAuthorizedBlobUrl(token, attachment.url, true);

  if (loading) {
    return (
      <div
        className={`flex h-44 w-56 items-center justify-center rounded-xl text-[12px] ${
          isMe ? 'bg-white/15 text-white/80' : 'bg-[#F5F7FA] text-[#687382]'
        }`}
      >
        {tx('جاري تحميل الفيديو...', 'Loading video...')}
      </div>
    );
  }

  if (failed || !objectUrl) {
    return (
      <div
        className={`flex h-28 w-52 items-center justify-center rounded-xl text-[12px] ${
          isMe ? 'bg-white/15 text-white/85' : 'bg-[#F5F7FA] text-[#C0362C]'
        }`}
      >
        {tx('تعذر تشغيل الفيديو', 'Could not load video')}
      </div>
    );
  }

  return (
    <video
      src={objectUrl}
      controls
      playsInline
      preload="metadata"
      className="max-h-[300px] w-full max-w-[min(300px,70vw)] rounded-xl bg-black"
    />
  );
}

function ViewOnceAttachmentCard({
  attachment,
  isMe,
  onOpenViewOnce,
}: {
  attachment: ApiAttachment;
  isMe: boolean;
  onOpenViewOnce?: (attachment: ApiAttachment) => void;
}) {
  const { tx } = useLanguage();
  const opened = Boolean(attachment.viewOnceOpened);
  const canOpen = !isMe && !opened && Boolean(onOpenViewOnce);

  const kindLabel =
    attachment.kind === 'video'
      ? tx('فيديو', 'Video')
      : attachment.kind === 'audio'
        ? tx('تسجيل صوتي', 'Voice note')
        : tx('صورة', 'Photo');

  const statusLabel = opened
    ? tx('تم الفتح', 'Opened')
    : isMe
      ? tx('لم يُفتح بعد', 'Not opened yet')
      : attachment.kind === 'audio'
        ? tx('اضغط للاستماع مرة واحدة', 'Tap to play once')
        : tx('اضغط للعرض مرة واحدة', 'Tap to view once');

  const className = `flex min-w-[205px] max-w-[270px] items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors ${
    isMe
      ? opened
        ? 'bg-white/10 text-white/75'
        : 'bg-white/18 text-white'
      : opened
        ? 'bg-[#F1F5F9] text-[#64748B]'
        : 'bg-[#EFF4FF] text-[#0D1117] hover:bg-[#DFEAFE]'
  } ${canOpen ? 'cursor-pointer active:scale-[0.985]' : 'cursor-default'}`;

  const inner = (
    <>
      <span
        className={`relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 ${
          opened
            ? isMe
              ? 'border-white/35 text-white/70'
              : 'border-[#CBD5E1] text-[#94A3B8]'
            : isMe
              ? 'border-white/80 text-white'
              : 'border-[#1D63ED] text-[#1D63ED]'
        }`}
      >
        {opened ? (
          <CheckCheck className="h-4 w-4" aria-hidden="true" />
        ) : (
          <span className="text-[14px] font-bold leading-none tabular-nums">1</span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-[13px] font-semibold">
          {attachment.kind === 'video' && (
            <VideoIcon className="h-3.5 w-3.5 shrink-0 opacity-85" aria-hidden="true" />
          )}
          {attachment.kind === 'audio' && (
            <FileAudio className="h-3.5 w-3.5 shrink-0 opacity-85" aria-hidden="true" />
          )}
          <span className="truncate">{kindLabel}</span>
        </span>
        <span
          className={`mt-0.5 block text-[11px] ${
            isMe ? 'text-white/80' : opened ? 'text-[#64748B]' : 'text-[#1D63ED]'
          }`}
        >
          {statusLabel}
        </span>
      </span>
    </>
  );

  if (canOpen) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenViewOnce?.(attachment);
        }}
        className={className}
      >
        {inner}
      </button>
    );
  }

  return <div className={className}>{inner}</div>;
}

function UploadProgressBar({
  progress,
  isMe,
  error,
  onCancel,
  onRetry,
}: {
  progress: number;
  isMe: boolean;
  error?: string;
  onCancel?: () => void;
  onRetry?: () => void;
}) {
  const { tx } = useLanguage();
  const clamped = Math.max(2, Math.min(100, Math.round(progress)));

  if (error) {
    return (
      <div
        className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[11px] font-medium ${
          isMe ? 'bg-black/20 text-white' : 'bg-[#FFF5F4] text-[#C0362C]'
        }`}
      >
        <span className="truncate">{error}</span>
        <div className="flex shrink-0 items-center gap-1">
          {onRetry && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRetry();
              }}
              className="inline-flex h-6 items-center gap-1 rounded-md bg-white/20 px-2 text-[10.5px] font-semibold hover:bg-white/30"
            >
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              <span>{tx('إعادة', 'Retry')}</span>
            </button>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onCancel();
              }}
              aria-label={tx('إزالة', 'Remove')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-white/15 hover:bg-white/25"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-2 flex items-center gap-2">
      <div className={`h-1.5 flex-1 overflow-hidden rounded-full ${isMe ? 'bg-white/25' : 'bg-[#DCE2EA]'}`}>
        <div
          className={`h-full rounded-full transition-all duration-150 ${isMe ? 'bg-white' : 'bg-[#1D63ED]'}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span className={`text-[10.5px] font-semibold tabular-nums ${isMe ? 'text-white/90' : 'text-[#475569]'}`} dir="ltr">
        {clamped}%
      </span>
      {onCancel && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCancel();
          }}
          aria-label={tx('إلغاء الرفع', 'Cancel upload')}
          title={tx('إلغاء الإرسال', 'Cancel upload')}
          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors ${
            isMe ? 'bg-white/20 text-white hover:bg-white/35' : 'bg-[#E2E8F0] text-[#334155] hover:bg-[#CBD5E1]'
          }`}
        >
          <X className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function OptimisticMediaPreview({
  attachment,
  isMe,
  localPreviewUrl,
  uploadState,
  uploadProgress = 0,
  uploadError,
  onCancelUpload,
  onRetryUpload,
}: {
  attachment: ApiAttachment;
  isMe: boolean;
  localPreviewUrl?: string | null;
  uploadState: 'uploading' | 'error';
  uploadProgress?: number;
  uploadError?: string;
  onCancelUpload?: () => void;
  onRetryUpload?: () => void;
}) {
  const { tx } = useLanguage();
  const isError = uploadState === 'error';
  const clamped = Math.max(2, Math.min(100, Math.round(uploadProgress)));
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  if ((attachment.kind === 'image' || attachment.kind === 'video') && localPreviewUrl && !attachment.isViewOnce) {
    return (
      <div className="relative overflow-hidden rounded-xl bg-black/10">
        {attachment.kind === 'video' ? (
          <video
            src={localPreviewUrl}
            muted
            playsInline
            preload="metadata"
            className="block max-h-[300px] w-full max-w-[min(300px,70vw)] rounded-xl bg-black object-cover opacity-90"
          />
        ) : (
          <img
            src={localPreviewUrl}
            alt={attachment.name}
            className="block max-h-[300px] w-auto max-w-[min(280px,65vw)] rounded-xl object-cover opacity-90"
          />
        )}

        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#06090F]/45 px-3 text-white backdrop-blur-[1px]">
          {isError ? (
            <>
              <p className="text-center text-[11.5px] font-semibold text-[#FCA5A5]">
                {uploadError || tx('فشل الرفع', 'Upload failed')}
              </p>
              <div className="flex items-center gap-1.5">
                {onRetryUpload && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRetryUpload();
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#1D63ED] px-3 text-[11.5px] font-semibold text-white hover:bg-[#1652C9]"
                  >
                    <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{tx('إعادة', 'Retry')}</span>
                  </button>
                )}
                {onCancelUpload && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCancelUpload();
                    }}
                    aria-label={tx('إزالة', 'Remove')}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/20 text-white hover:bg-white/30"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="relative flex h-12 w-12 items-center justify-center">
              <svg className="h-12 w-12 -rotate-90" viewBox="0 0 46 46" aria-hidden="true">
                <circle
                  cx="23"
                  cy="23"
                  r={radius}
                  fill="rgba(6,9,15,0.45)"
                  stroke="rgba(255,255,255,0.28)"
                  strokeWidth="3.5"
                />
                <circle
                  cx="23"
                  cy="23"
                  r={radius}
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="transition-all duration-150"
                />
              </svg>
              {onCancelUpload ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancelUpload();
                  }}
                  aria-label={tx('إلغاء الإرسال', 'Cancel upload')}
                  title={tx('إلغاء الإرسال', 'Cancel upload')}
                  className="absolute inset-0 flex items-center justify-center rounded-full text-white transition-transform active:scale-90"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : (
                <span className="absolute text-[10px] font-bold tabular-nums">{clamped}%</span>
              )}
            </div>
          )}
          {!isError && (
            <span className="rounded-full bg-black/55 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums" dir="ltr">
              {tx(`جاري الإرسال ${clamped}%`, `Sending ${clamped}%`)}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-[205px] max-w-[280px]">
      <div className="flex items-center gap-2.5">
        <span
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
            attachment.isViewOnce
              ? isMe
                ? 'border-2 border-white/80 text-white'
                : 'border-2 border-[#1D63ED] text-[#1D63ED]'
              : isMe
                ? 'bg-white/20 text-white'
                : 'bg-[#EEF4FF] text-[#1D63ED]'
          }`}
        >
          {attachment.isViewOnce ? (
            <span className="text-[13px] font-bold leading-none tabular-nums">1</span>
          ) : attachment.kind === 'audio' ? (
            <FileAudio className="h-4.5 w-4.5" aria-hidden="true" />
          ) : attachment.kind === 'video' ? (
            <VideoIcon className="h-4.5 w-4.5" aria-hidden="true" />
          ) : (
            <FileText className="h-4.5 w-4.5" aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-semibold" dir="auto">
            {attachment.isViewOnce ? getAttachmentPreviewLabel(attachment) : attachment.name}
          </p>
          <p className={`text-[11px] tabular-nums ${isMe ? 'text-white/80' : 'text-[#64748B]'}`} dir="ltr">
            {formatFileSize(attachment.sizeBytes)}
            {attachment.durationSec ? ` · ${formatDuration(attachment.durationSec)}` : ''}
          </p>
        </div>
      </div>

      <UploadProgressBar
        progress={clamped}
        isMe={isMe}
        error={isError ? uploadError || tx('فشل الرفع', 'Upload failed') : undefined}
        onCancel={onCancelUpload}
        onRetry={onRetryUpload}
      />
    </div>
  );
}

function MessageAttachmentViewImpl({
  token,
  attachment,
  isMe,
  onPreviewImage,
  onOpenViewOnce,
  uploadState,
  uploadProgress,
  localPreviewUrl,
  uploadError,
  onCancelUpload,
  onRetryUpload,
}: {
  token: string;
  attachment: ApiAttachment;
  isMe: boolean;
  onPreviewImage: (src: string, name: string) => void;
  onOpenViewOnce?: (attachment: ApiAttachment) => void;
  uploadState?: 'uploading' | 'error';
  uploadProgress?: number;
  localPreviewUrl?: string | null;
  uploadError?: string;
  onCancelUpload?: () => void;
  onRetryUpload?: () => void;
}) {
  if (uploadState === 'uploading' || uploadState === 'error') {
    return (
      <OptimisticMediaPreview
        attachment={attachment}
        isMe={isMe}
        localPreviewUrl={localPreviewUrl}
        uploadState={uploadState}
        uploadProgress={uploadProgress}
        uploadError={uploadError}
        onCancelUpload={onCancelUpload}
        onRetryUpload={onRetryUpload}
      />
    );
  }
  if (attachment.isViewOnce) {
    return (
      <ViewOnceAttachmentCard
        attachment={attachment}
        isMe={isMe}
        onOpenViewOnce={onOpenViewOnce}
      />
    );
  }
  if (attachment.kind === 'image') {
    return (
      <ImageAttachmentView
        token={token}
        attachment={attachment}
        isMe={isMe}
        onPreviewImage={onPreviewImage}
      />
    );
  }
  if (attachment.kind === 'video') {
    return <VideoAttachmentView token={token} attachment={attachment} isMe={isMe} />;
  }
  if (attachment.kind === 'audio') {
    return <AudioAttachmentPlayer token={token} attachment={attachment} isMe={isMe} />;
  }
  return <FileAttachmentView token={token} attachment={attachment} isMe={isMe} />;
}

export const MessageAttachmentView = memo(MessageAttachmentViewImpl);

export function ImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; name: string } | null;
  onClose: () => void;
}) {
  const { tx } = useLanguage();

  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, onClose]);

  if (!image) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#0D1117]/88 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={tx('عرض الصورة', 'Image preview')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mb-3 flex w-full max-w-[960px] items-center justify-between gap-4 text-white">
        <p className="truncate text-[14px] font-medium" dir="auto">
          {image.name}
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <a
            href={image.src}
            download={image.name}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-white/15 px-3 text-[13px] font-medium text-white hover:bg-white/25"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{tx('تحميل', 'Download')}</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label={tx('إغلاق الصورة', 'Close image')}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <img
        src={image.src}
        alt={image.name}
        className="max-h-[82vh] max-w-full rounded-xl object-contain"
      />
    </div>
  );
}

export function ViewOnceViewerModal({
  token,
  attachment,
  onConsumed,
  onClose,
}: {
  token: string;
  attachment: ApiAttachment | null;
  onConsumed: (attachmentId: string) => void;
  onClose: () => void;
}) {
  const { tx } = useLanguage();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [shieldActive, setShieldActive] = useState(false);
  const consumedRef = useRef<string | null>(null);
  const onConsumedRef = useRef(onConsumed);
  onConsumedRef.current = onConsumed;
  const txRef = useRef(tx);
  txRef.current = tx;

  useEffect(() => {
    if (!attachment) return;
    let active = true;
    let createdUrl: string | null = null;
    consumedRef.current = null;
    setObjectUrl(null);
    setError('');
    setLoading(true);
    setShieldActive(false);

    openViewOnceAttachmentBlob(token, attachment.url)
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
        if (consumedRef.current !== attachment.id) {
          consumedRef.current = attachment.id;
          onConsumedRef.current(attachment.id);
        }
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 410 && consumedRef.current !== attachment.id) {
          consumedRef.current = attachment.id;
          onConsumedRef.current(attachment.id);
        }
        setError(
          err instanceof ApiError
            ? err.message
            : txRef.current('تعذر فتح المرفق.', 'Could not open attachment.')
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [token, attachment?.id, attachment?.url]);

  useEffect(() => {
    if (!attachment) return;

    const triggerTemporaryShield = () => {
      setShieldActive(true);
      try {
        void navigator.clipboard?.writeText('');
      } catch {
        // Ignore clipboard errors
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const key = e.key.toLowerCase();
      if (
        e.key === 'PrintScreen' ||
        key === 'snapshot' ||
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) && (key === 's' || key === 'p' || key === 'u')) ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && (key === 's' || key === 'i' || key === 'j' || key === 'c'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        triggerTemporaryShield();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        triggerTemporaryShield();
      }
    };

    const onVisibility = () => {
      setShieldActive(document.visibilityState !== 'visible');
    };

    const onBlur = () => setShieldActive(true);
    const onFocus = () => setShieldActive(false);

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [attachment, onClose]);

  if (!attachment) return null;

  const isVideo = attachment.kind === 'video';
  const isAudio = attachment.kind === 'audio';

  return (
    <div
      className="fixed inset-0 z-[80] flex select-none flex-col items-center justify-center bg-[#06090F]/96 p-4 [-webkit-touch-callout:none]"
      role="dialog"
      aria-modal="true"
      aria-label={tx('عرض لمرة واحدة', 'View once')}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mb-4 flex w-full max-w-[900px] items-center justify-between gap-3 text-white">
        <div className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-white/85">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
          <span className="truncate">
            {tx('عرض لمرة واحدة — التحميل والتصوير محظوران', 'View once — downloads and captures restricted')}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={tx('إغلاق', 'Close')}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15 text-white transition-colors hover:bg-white/25"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>

      <div className="relative flex max-h-[82vh] w-full max-w-[900px] items-center justify-center overflow-hidden rounded-2xl bg-black/50 p-3">
        {loading && (
          <p className="py-16 text-[13px] text-white/75">
            {tx('جاري فتح المرفق...', 'Opening attachment...')}
          </p>
        )}

        {!loading && error && (
          <p className="py-16 text-center text-[13px] font-medium text-[#FCA5A5]">{error}</p>
        )}

        {!loading && !error && objectUrl && (
          <div
            className={`flex w-full items-center justify-center transition duration-150 ${
              shieldActive ? 'pointer-events-none opacity-0 blur-2xl' : 'opacity-100'
            }`}
          >
            {isVideo ? (
              <video
                src={objectUrl}
                controls
                autoPlay
                playsInline
                controlsList="nodownload noplaybackrate"
                disablePictureInPicture
                onContextMenu={(e) => e.preventDefault()}
                onEnded={() => onClose()}
                className="max-h-[76vh] w-full max-w-full rounded-xl bg-black"
              />
            ) : isAudio ? (
              <div className="flex w-full max-w-[420px] flex-col items-center gap-4 rounded-2xl border border-white/12 bg-white/8 px-6 py-8 text-white">
                <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#1D63ED]/25 text-[#93C5FD]">
                  <FileAudio className="h-7 w-7" aria-hidden="true" />
                </span>
                <p className="text-[13.5px] font-semibold">
                  {tx('تسجيل صوتي لمرة واحدة', 'View-once voice note')}
                </p>
                <audio
                  src={objectUrl}
                  controls
                  autoPlay
                  controlsList="nodownload noplaybackrate"
                  onContextMenu={(e) => e.preventDefault()}
                  onEnded={() => onClose()}
                  className="w-full"
                />
              </div>
            ) : (
              <img
                src={objectUrl}
                alt={tx('صورة لمرة واحدة', 'View-once photo')}
                draggable={false}
                onContextMenu={(e) => e.preventDefault()}
                onDragStart={(e) => e.preventDefault()}
                className="max-h-[76vh] max-w-full select-none rounded-xl object-contain"
              />
            )}
          </div>
        )}

        {shieldActive && !loading && !error && objectUrl && (
          <button
            type="button"
            onClick={() => setShieldActive(false)}
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#06090F]/95 px-6 text-center text-white"
          >
            <EyeOff className="h-8 w-8 text-[#93C5FD]" aria-hidden="true" />
            <p className="text-[14px] font-semibold">
              {tx('تم إخفاء المحتوى للحماية', 'Content hidden for privacy')}
            </p>
            <p className="text-[12px] text-white/70">
              {tx('اضغط للمتابعة', 'Tap to resume viewing')}
            </p>
          </button>
        )}
      </div>

      <p className="mt-3 text-center text-[11.5px] text-white/55">
        {tx(
          'سيتم إغلاق هذا المرفق ولن يمكن فتحه مرة أخرى بعد المغادرة.',
          'This media cannot be reopened once you close this view.'
        )}
      </p>
    </div>
  );
}
