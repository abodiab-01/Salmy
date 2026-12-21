import { useEffect, useRef, useState } from 'react';
import { Download, FileAudio, FileText, Pause, Play, X } from 'lucide-react';
import { ApiAttachment, fetchAttachmentBlob } from '../lib/api';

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
  if (attachment.kind === 'image') return 'صورة';
  if (attachment.kind === 'audio') return 'رسالة صوتية';
  return `ملف: ${attachment.name}`;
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
  const { objectUrl, loading, failed } = useAuthorizedBlobUrl(token, attachment.url, true);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(attachment.durationSec ?? 0);
  const [downloading, setDownloading] = useState(false);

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

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const blob = await fetchAttachmentBlob(token, attachment.url);
      triggerBlobDownload(blob, attachment.name);
    } catch {
      // Ignore silent download failure
    } finally {
      setDownloading(false);
    }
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
        aria-label={playing ? 'إيقاف الصوت' : 'تشغيل الصوت'}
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
          aria-label="التحكم في موضع الصوت"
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
            <span>{failed ? 'تعذر التحميل' : loading ? '...' : formatFileSize(attachment.sizeBytes)}</span>
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={() => void handleDownload()}
        disabled={downloading}
        aria-label="تحميل الملف الصوتي"
        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
          isMe
            ? 'text-white/80 hover:bg-white/15 hover:text-white'
            : 'text-[#687382] hover:bg-[#F5F7FA] hover:text-[#0D1117]'
        }`}
      >
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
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
  const { objectUrl, loading, failed } = useAuthorizedBlobUrl(token, attachment.url, true);

  if (loading) {
    return (
      <div
        className={`flex h-44 w-56 items-center justify-center rounded-xl text-[12px] ${
          isMe ? 'bg-white/15 text-white/80' : 'bg-[#F5F7FA] text-[#687382]'
        }`}
      >
        جاري تحميل الصورة...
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
        تعذر عرض الصورة
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreviewImage(objectUrl, attachment.name)}
      className="block overflow-hidden rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/40"
      aria-label={`عرض الصورة ${attachment.name}`}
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
      className={`flex min-w-[210px] max-w-[290px] items-center gap-3 rounded-xl px-3 py-2.5 text-right transition-colors disabled:opacity-60 ${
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
          {downloading ? 'Downloading...' : formatFileSize(attachment.sizeBytes)}
        </span>
      </span>
      <Download className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
    </button>
  );
}

export function MessageAttachmentView({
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
  if (attachment.kind === 'audio') {
    return <AudioAttachmentPlayer token={token} attachment={attachment} isMe={isMe} />;
  }
  return <FileAttachmentView token={token} attachment={attachment} isMe={isMe} />;
}

export function ImageLightbox({
  image,
  onClose,
}: {
  image: { src: string; name: string } | null;
  onClose: () => void;
}) {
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
      aria-label="عرض الصورة"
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
            <span>تحميل</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق الصورة"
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
