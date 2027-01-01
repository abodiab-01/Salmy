import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Clock,
  Image as ImageIcon,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Trash2,
  Type,
  Upload,
  X,
} from 'lucide-react';
import {
  ApiError,
  ApiFeedPost,
  MAX_FEED_DURATION_MINUTES,
  MIN_FEED_DURATION_MINUTES,
  createFeedPost,
  fetchAttachmentBlob,
  updateFeedPost,
} from '../lib/api';
import { toEnglishDigits } from '../lib/digits';
import { useLanguage } from '../lib/i18n';

interface CreateFeedPostModalProps {
  isOpen: boolean;
  token: string;
  editingPost?: ApiFeedPost | null;
  onClose: () => void;
  onPostCreated?: (post: ApiFeedPost) => void;
  onPostUpdated?: (post: ApiFeedPost) => void;
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_VIDEO_BYTES = 6 * 1024 * 1024;
const MAX_TEXT_LEN = 2000;

const DURATION_PRESETS = [
  { minutes: 15, ar: '15 دقيقة', en: '15 min' },
  { minutes: 60, ar: 'ساعة', en: '1 hour' },
  { minutes: 360, ar: '6 ساعات', en: '6 hours' },
  { minutes: 1440, ar: 'يوم', en: '1 day' },
  { minutes: 10080, ar: '7 أيام', en: '7 days' },
  { minutes: 20160, ar: '14 يوم', en: '14 days' },
];

export function formatDurationLabel(minutes: number, isEn: boolean): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) {
    return isEn
      ? `${m} min`
      : m === 1
        ? 'دقيقة واحدة'
        : m === 2
          ? 'دقيقتين'
          : m <= 10
            ? `${m} دقائق`
            : `${m} دقيقة`;
  }
  const hours = m / 60;
  if (m < 1440 && Number.isInteger(hours)) {
    return isEn
      ? `${hours} hr${hours === 1 ? '' : 's'}`
      : hours === 1
        ? 'ساعة واحدة'
        : hours === 2
          ? 'ساعتين'
          : hours <= 10
            ? `${hours} ساعات`
            : `${hours} ساعة`;
  }
  const days = m / 1440;
  if (Number.isInteger(days)) {
    return isEn
      ? `${days} day${days === 1 ? '' : 's'}`
      : days === 1
        ? 'يوم واحد'
        : days === 2
          ? 'يومين'
          : days <= 10
            ? `${days} أيام`
            : `${days} يوماً`;
  }
  const d = Math.floor(m / 1440);
  const remH = Math.floor((m % 1440) / 60);
  const remM = m % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(isEn ? `${d}d` : `${d}ي`);
  if (remH > 0) parts.push(isEn ? `${remH}h` : `${remH}س`);
  if (remM > 0) parts.push(isEn ? `${remM}m` : `${remM}د`);
  return parts.join(' ');
}

function formatExpiryTime(minutes: number, isEn: boolean): string {
  const target = new Date(Date.now() + minutes * 60_000);
  try {
    return new Intl.DateTimeFormat(isEn ? 'en-US' : 'ar', {
      hour: '2-digit',
      minute: '2-digit',
      ...(minutes >= 1440 ? { day: 'numeric', month: 'short' } : {}),
    }).format(target);
  } catch {
    return '';
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('read_error'));
    reader.readAsDataURL(file);
  });
}

function stepDuration(current: number, direction: 1 | -1): number {
  const base = Number.isFinite(current) && current >= 1 ? Math.round(current) : 60;
  let step = 1;
  if (direction === 1) {
    if (base >= 1440) step = 1440;
    else if (base >= 120) step = 60;
    else if (base >= 60) step = 30;
    else if (base >= 15) step = 15;
    else if (base >= 5) step = 5;
    else step = 1;
  } else {
    if (base > 1440) step = 1440;
    else if (base > 120) step = 60;
    else if (base > 60) step = 30;
    else if (base > 15) step = 15;
    else if (base > 5) step = 5;
    else step = 1;
  }
  return Math.max(MIN_FEED_DURATION_MINUTES, Math.min(MAX_FEED_DURATION_MINUTES, base + direction * step));
}

export function CreateFeedPostModal({
  isOpen,
  token,
  editingPost = null,
  onClose,
  onPostCreated,
  onPostUpdated,
}: CreateFeedPostModalProps) {
  const { isEn, tx } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);
  const isEditing = Boolean(editingPost);

  const [mode, setMode] = useState<'text' | 'media'>('text');
  const [text, setText] = useState('');
  const [durationInput, setDurationInput] = useState('60');
  const [durationTouched, setDurationTouched] = useState(false);

  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaKind, setMediaKind] = useState<'image' | 'video' | null>(null);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [keepingExistingMedia, setKeepingExistingMedia] = useState(false);
  const [loadingExistingMedia, setLoadingExistingMedia] = useState(false);
  const [removedExistingMedia, setRemovedExistingMedia] = useState(false);

  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Reset form state whenever composer opens or editing target changes
  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setSubmitting(false);
    setDurationTouched(false);
    setMediaFile(null);
    setRemovedExistingMedia(false);
    setIsDragging(false);
    dragDepthRef.current = 0;

    if (editingPost) {
      setText(editingPost.text || '');
      const remainingMin = Math.max(
        MIN_FEED_DURATION_MINUTES,
        Math.min(
          MAX_FEED_DURATION_MINUTES,
          Math.ceil((new Date(editingPost.expiresAt).getTime() - Date.now()) / 60_000)
        )
      );
      setDurationInput(String(remainingMin));
      if (editingPost.media) {
        setMode('media');
        setMediaKind(editingPost.media.kind);
        setKeepingExistingMedia(true);
        setMediaPreviewUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return null;
        });
      } else {
        setMode('text');
        setMediaKind(null);
        setKeepingExistingMedia(false);
        setMediaPreviewUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return null;
        });
      }
    } else {
      setMode('text');
      setText('');
      setDurationInput('60');
      setMediaKind(null);
      setKeepingExistingMedia(false);
      setMediaPreviewUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return null;
      });
    }
  }, [isOpen, editingPost]);

  // Lock background scroll while full-screen composer is open
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen]);

  // Smooth auto-focus on desktop viewports
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || window.innerWidth < 768) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isOpen, editingPost]);

  // Fetch authenticated preview of existing media when editing a media post
  useEffect(() => {
    if (!isOpen || !editingPost?.media || !keepingExistingMedia || mediaFile) {
      setLoadingExistingMedia(false);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoadingExistingMedia(true);
    fetchAttachmentBlob(token, editingPost.media.url)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setMediaPreviewUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setMediaPreviewUrl(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingExistingMedia(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [isOpen, editingPost, keepingExistingMedia, mediaFile, token]);

  // Auto-grow textarea smoothly with content
  useEffect(() => {
    if (!isOpen || !textareaRef.current) return;
    const el = textareaRef.current;
    el.style.height = 'auto';
    const minHeight = mode === 'media' ? 96 : 168;
    el.style.height = `${Math.max(minHeight, el.scrollHeight)}px`;
  }, [text, mode, isOpen]);

  const hasAnyMedia = Boolean(mediaFile || keepingExistingMedia);
  const parsedDuration = Number(toEnglishDigits(durationInput).replace(/[^\d]/g, ''));
  const durationValid =
    Number.isFinite(parsedDuration) &&
    parsedDuration >= MIN_FEED_DURATION_MINUTES &&
    parsedDuration <= MAX_FEED_DURATION_MINUTES;
  const canSubmit =
    !submitting &&
    Boolean(text.trim() || hasAnyMedia) &&
    (isEditing && !durationTouched ? true : durationValid);

  const handleRemoveMedia = useCallback(() => {
    if (mediaPreviewUrl && mediaFile) URL.revokeObjectURL(mediaPreviewUrl);
    setMediaFile(null);
    setMediaKind(null);
    setMediaPreviewUrl(null);
    if (editingPost?.media) {
      setKeepingExistingMedia(false);
      setRemovedExistingMedia(true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [editingPost?.media, mediaFile, mediaPreviewUrl]);

  const handleSelectFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      setError('');
      const mime = (file.type || '').toLowerCase();
      const isImage = mime.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(file.name);
      const isVideo = mime.startsWith('video/') || /\.(mp4|m4v|webm|mov)$/i.test(file.name);

      if (!isImage && !isVideo) {
        setError(
          tx(
            'يرجى اختيار صورة (JPG/PNG/WebP/GIF) أو فيديو (MP4/WebM/MOV).',
            'Please pick an image (JPG/PNG/WebP/GIF) or video (MP4/WebM/MOV).'
          )
        );
        return;
      }

      const kind: 'image' | 'video' = isVideo ? 'video' : 'image';
      const maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
      if (file.size > maxBytes) {
        setError(
          kind === 'video'
            ? tx('الحد الأقصى لحجم الفيديو هو 6 MB.', 'Max video size is 6 MB.')
            : tx('الحد الأقصى لحجم الصورة هو 4 MB.', 'Max image size is 4 MB.')
        );
        return;
      }

      if (mediaPreviewUrl && mediaFile) URL.revokeObjectURL(mediaPreviewUrl);
      setMediaFile(file);
      setMediaKind(kind);
      setKeepingExistingMedia(false);
      setRemovedExistingMedia(false);
      setMediaPreviewUrl(URL.createObjectURL(file));
      setMode('media');
    },
    [mediaFile, mediaPreviewUrl, tx]
  );

  const submitPost = useCallback(async () => {
    if (submitting) return;
    setError('');

    const cleanText = text.trim();
    if (!cleanText && !hasAnyMedia) {
      setError(tx('أضف نصاً أو اختر صورة/فيديو للنشر.', 'Add text or attach an image/video.'));
      return;
    }

    if ((!isEditing || durationTouched) && !durationValid) {
      setError(
        tx(
          'مدة الظهور يجب أن تكون بين 1 دقيقة و14 يوماً (20,160 دقيقة).',
          'Duration must be between 1 minute and 14 days (20,160 minutes).'
        )
      );
      return;
    }

    setSubmitting(true);
    try {
      let mediaPayload:
        | {
            kind: 'image' | 'video';
            fileName: string;
            mimeType: string;
            dataBase64: string;
          }
        | undefined;

      if (mediaFile && mediaKind) {
        const dataBase64 = await readFileAsBase64(mediaFile);
        mediaPayload = {
          kind: mediaKind,
          fileName: mediaFile.name || (mediaKind === 'video' ? 'video.mp4' : 'image.jpg'),
          mimeType: mediaFile.type || (mediaKind === 'video' ? 'video/mp4' : 'image/jpeg'),
          dataBase64,
        };
      }

      if (editingPost) {
        const updated = await updateFeedPost(token, editingPost.id, {
          text: cleanText,
          ...(durationTouched ? { durationMinutes: Math.round(parsedDuration) } : {}),
          ...(mediaPayload ? { media: mediaPayload } : removedExistingMedia ? { removeMedia: true } : {}),
        });
        onPostUpdated?.(updated);
      } else {
        const created = await createFeedPost(token, {
          text: cleanText,
          durationMinutes: Math.round(parsedDuration),
          media: mediaPayload ?? null,
        });
        onPostCreated?.(created);
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : isEditing
            ? tx('تعذر تعديل المستجد. حاول مرة أخرى.', 'Could not update post. Please try again.')
            : tx('تعذر نشر المستجد. حاول مرة أخرى.', 'Could not publish update. Please try again.')
      );
    } finally {
      setSubmitting(false);
    }
  }, [
    durationTouched,
    durationValid,
    editingPost,
    hasAnyMedia,
    isEditing,
    mediaFile,
    mediaKind,
    onClose,
    onPostCreated,
    onPostUpdated,
    parsedDuration,
    removedExistingMedia,
    submitting,
    text,
    token,
    tx,
  ]);

  // Escape to close, Ctrl/Cmd + Enter to publish
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
        e.preventDefault();
        void submitPost();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, submitting, canSubmit, submitPost]);

  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    handleSelectFile(e.dataTransfer.files?.[0]);
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const charPercent = Math.min(100, (text.length / MAX_TEXT_LEN) * 100);
  const nearLimit = text.length >= MAX_TEXT_LEN - 150;
  const expiryPreview = durationValid ? formatExpiryTime(Math.round(parsedDuration), isEn) : '';

  const content = (
    <div
      className="animate-composer-enter fixed inset-0 z-[70] flex h-[100dvh] w-full flex-col bg-white text-[#0D1117] dark:bg-[#0B0F19] dark:text-[#F1F5F9]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-feed-title"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden shared file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
        className="hidden"
        onChange={(e) => {
          handleSelectFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Full-screen drag overlay */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-white/85 backdrop-blur-sm dark:bg-[#0B0F19]/85">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-[#1D63ED] px-10 py-8 text-center dark:border-[#60A5FA]">
            <Upload className="h-8 w-8 text-[#1D63ED] dark:text-[#60A5FA]" aria-hidden="true" />
            <p className="text-[16px] font-semibold text-[#0D1117] dark:text-white">
              {tx('أفلت الصورة أو الفيديو هنا', 'Drop your photo or video here')}
            </p>
            <p className="text-[13px] text-[#64748B] dark:text-[#94A3B8]">
              {tx('صورة حتى 4 MB · فيديو حتى 6 MB', 'Image up to 4 MB · Video up to 6 MB')}
            </p>
          </div>
        </div>
      )}

      {/* Minimal sticky top bar (56px + safe-area top) */}
      <header className="flex h-[calc(3.5rem+env(safe-area-inset-top))] shrink-0 items-center justify-between gap-4 border-b border-[#E5E9F0] bg-white/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur-md sm:px-6 dark:border-white/10 dark:bg-[#0B0F19]/95">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          aria-label={tx('إغلاق', 'Close')}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#475569] transition-all duration-150 hover:bg-[#F1F5F9] hover:text-[#0D1117] focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-95 disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <h2
          id="create-feed-title"
          className="truncate text-[15.5px] font-semibold tracking-tight text-[#0D1117] dark:text-white"
        >
          {isEditing ? tx('تعديل المستجد', 'Edit update') : tx('مستجد جديد', 'New update')}
        </h2>

        <button
          type="button"
          onClick={() => void submitPost()}
          disabled={!canSubmit}
          className="inline-flex h-9 min-w-[78px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#1D63ED] px-4 text-[13.5px] font-semibold text-white transition-all duration-150 hover:bg-[#1652C9] focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.97] disabled:bg-[#CBD5E1] disabled:text-white/90 dark:disabled:bg-white/10 dark:disabled:text-white/40"
        >
          {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          <span className="whitespace-nowrap">
            {submitting
              ? isEditing
                ? tx('حفظ...', 'Saving...')
                : tx('نشر...', 'Posting...')
              : isEditing
                ? tx('حفظ', 'Save')
                : tx('نشر', 'Publish')}
          </span>
        </button>
      </header>

      {/* Expansive scrollable body */}
      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[1040px] flex-col lg:flex-row">
          {/* Primary writing & media canvas */}
          <section className="flex flex-1 flex-col px-5 py-6 sm:px-8 sm:py-8 lg:py-10">
            {/* Segmented mode selector */}
            <div className="mb-6 flex items-center justify-between gap-4">
              <div
                className="inline-flex items-center gap-1 rounded-xl bg-[#F4F6FA] p-1 dark:bg-white/[0.06]"
                role="tablist"
                aria-label={tx('نوع المستجد', 'Update type')}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'text'}
                  onClick={() => {
                    setMode('text');
                    if (hasAnyMedia) handleRemoveMedia();
                  }}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium whitespace-nowrap transition-all duration-150 ${
                    mode === 'text'
                      ? 'bg-white text-[#0D1117] shadow-xs dark:bg-[#1A2234] dark:text-white'
                      : 'text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
                  }`}
                >
                  <Type className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('كتابي', 'Text')}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'media'}
                  onClick={() => {
                    setMode('media');
                  }}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium whitespace-nowrap transition-all duration-150 ${
                    mode === 'media'
                      ? 'bg-white text-[#0D1117] shadow-xs dark:bg-[#1A2234] dark:text-white'
                      : 'text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
                  }`}
                >
                  <ImageIcon className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('صورة أو فيديو', 'Photo or video')}</span>
                </button>
              </div>
            </div>

            {/* Inline error banner */}
            {error && (
              <div
                className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-3 text-[13px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                role="alert"
              >
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => setError('')}
                  aria-label={tx('إخفاء التنبيه', 'Dismiss error')}
                  className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Media stage when in media mode */}
            {mode === 'media' && (
              <div className="mb-6">
                {loadingExistingMedia ? (
                  <div className="flex h-64 w-full items-center justify-center rounded-2xl bg-[#F4F6FA] dark:bg-white/[0.04]">
                    <Loader2 className="h-6 w-6 animate-spin text-[#1D63ED] dark:text-[#60A5FA]" />
                  </div>
                ) : mediaPreviewUrl && mediaKind ? (
                  <div className="relative overflow-hidden rounded-2xl bg-[#0A0E17]">
                    {mediaKind === 'image' ? (
                      <img
                        src={mediaPreviewUrl}
                        alt={tx('معاينة الصورة', 'Image preview')}
                        className="max-h-[440px] w-full object-contain"
                      />
                    ) : (
                      <video
                        src={mediaPreviewUrl}
                        controls
                        className="max-h-[440px] w-full object-contain"
                      />
                    )}
                    <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/55 to-transparent pointer-events-none" />
                    <button
                      type="button"
                      onClick={handleRemoveMedia}
                      aria-label={tx('إزالة الوسائط', 'Remove media')}
                      className="absolute top-3 end-3 inline-flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-all duration-150 hover:bg-black/80 active:scale-95"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute bottom-3 start-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-black/60 px-3.5 text-[12.5px] font-medium text-white backdrop-blur-sm transition-all duration-150 hover:bg-black/80 active:scale-95"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('تغيير', 'Replace')}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="group flex min-h-[220px] w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-6 py-10 text-center transition-all duration-150 hover:border-[#1D63ED] hover:bg-[#EFF4FF]/50 focus-visible:outline-2 focus-visible:outline-offset-2 sm:min-h-[260px] dark:border-white/15 dark:bg-white/[0.03] dark:hover:border-[#60A5FA] dark:hover:bg-[#1D63ED]/10"
                  >
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-[#1D63ED] shadow-xs transition-transform duration-150 group-hover:scale-105 dark:bg-white/[0.08] dark:text-[#60A5FA]">
                      <Upload className="h-6 w-6" aria-hidden="true" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-[15px] font-semibold text-[#0D1117] dark:text-white">
                        {tx('اختر صورة أو فيديو', 'Choose a photo or video')}
                      </p>
                      <p className="text-[13px] text-[#64748B] dark:text-[#94A3B8]">
                        {tx(
                          'اضغط للاختيار أو اسحب الملف إلى هنا',
                          'Click to browse or drag and drop here'
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-[12px] text-[#7A8699] dark:text-[#64748B]">
                      <span>{tx('صورة حتى 4 MB', 'Photo up to 4 MB')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{tx('فيديو حتى 6 MB', 'Video up to 6 MB')}</span>
                    </div>
                  </button>
                )}
              </div>
            )}

            {/* Distraction-free borderless editorial textarea */}
            <div className="flex-1">
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => setText(e.target.value.slice(0, MAX_TEXT_LEN))}
                placeholder={
                  mode === 'media'
                    ? tx('أضف تعليقاً اختيارياً...', 'Write an optional caption...')
                    : tx('ما الجديد الذي تود مشاركته؟', 'What would you like to share?')
                }
                aria-label={tx('نص المستجد', 'Update text')}
                className={`w-full resize-none bg-transparent text-[#0D1117] placeholder:text-[#94A3B8] focus:outline-none dark:text-[#F8FAFC] dark:placeholder:text-[#556074] ${
                  mode === 'media'
                    ? 'min-h-[96px] text-[16px] leading-relaxed sm:text-[17px]'
                    : 'min-h-[168px] text-[19px] leading-[1.65] sm:text-[23px] sm:leading-[1.6]'
                }`}
              />
            </div>
          </section>

          {/* Calm visibility duration side panel (desktop) / stacked section (mobile) */}
          <aside className="shrink-0 border-t border-[#E5E9F0] px-5 py-6 sm:px-8 lg:w-[320px] lg:border-t-0 lg:border-s lg:px-7 lg:py-10 dark:border-white/10">
            <div className="space-y-5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[#0D1117] dark:text-white">
                  <Clock className="h-4 w-4 text-[#1D63ED] dark:text-[#60A5FA]" aria-hidden="true" />
                  <h3 className="text-[14px] font-semibold">
                    {isEditing
                      ? tx('تحديث مدة الظهور', 'Update duration')
                      : tx('مدة الظهور', 'Visibility duration')}
                  </h3>
                </div>
                <p className="text-[12.5px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                  {isEditing
                    ? tx(
                        'اتركها كما هي للإبقاء على الموعد الحالي، أو عدّلها لإعادة الضبط من الآن.',
                        'Leave unchanged to keep the current expiry, or adjust to reset from now.'
                      )
                    : tx(
                        'يُحذف المستجد تلقائياً وبشكل نهائي بعد انتهاء المدة.',
                        'The update is permanently deleted when the timer ends.'
                      )}
                </p>
              </div>

              {/* Clean 3x2 tactile presets */}
              <div className="grid grid-cols-3 gap-2">
                {DURATION_PRESETS.map((preset) => {
                  const active = parsedDuration === preset.minutes;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      onClick={() => {
                        setDurationInput(String(preset.minutes));
                        setDurationTouched(true);
                      }}
                      className={`inline-flex min-h-[42px] items-center justify-center rounded-xl border px-2 text-[12.5px] font-medium whitespace-nowrap transition-all duration-150 active:scale-[0.97] ${
                        active
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white shadow-[0_6px_16px_-8px_rgba(29,99,237,0.65)]'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#BFD3FA] hover:text-[#1D63ED] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:border-[#60A5FA]/50 dark:hover:text-[#60A5FA]'
                      }`}
                    >
                      {isEn ? preset.en : preset.ar}
                    </button>
                  );
                })}
              </div>

              {/* Smooth custom minute stepper */}
              <div className="space-y-2">
                <label
                  htmlFor="feed-duration-input"
                  className="block text-[12.5px] font-medium text-[#525D6A] dark:text-[#94A3B8]"
                >
                  {tx('تخصيص بالدقائق', 'Custom minutes')}
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={tx('إنقاص المدة', 'Decrease duration')}
                    onClick={() => {
                      setDurationInput(String(stepDuration(parsedDuration, -1)));
                      setDurationTouched(true);
                    }}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] transition-all duration-150 hover:border-[#BFD3FA] hover:text-[#1D63ED] active:scale-95 dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:border-[#60A5FA]/50"
                  >
                    <Minus className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <input
                    id="feed-duration-input"
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    value={durationInput}
                    onChange={(e) => {
                      const digits = toEnglishDigits(e.target.value).replace(/\D/g, '').slice(0, 5);
                      setDurationInput(digits);
                      setDurationTouched(true);
                    }}
                    placeholder="60"
                    className={`h-11 flex-1 rounded-xl border bg-white px-3 text-center text-[15px] font-semibold tabular-nums transition-colors focus:outline-none dark:bg-[#131926] ${
                      durationValid || (isEditing && !durationTouched)
                        ? 'border-[#DCE3EC] text-[#0D1117] focus:border-[#1D63ED] dark:border-white/12 dark:text-white dark:focus:border-[#60A5FA]'
                        : 'border-[#DC2626] text-[#DC2626] dark:border-red-400 dark:text-red-300'
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={tx('زيادة المدة', 'Increase duration')}
                    onClick={() => {
                      setDurationInput(String(stepDuration(parsedDuration, 1)));
                      setDurationTouched(true);
                    }}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] transition-all duration-150 hover:border-[#BFD3FA] hover:text-[#1D63ED] active:scale-95 dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:border-[#60A5FA]/50"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <p className="text-[12px] text-[#7A8699] tabular-nums dark:text-[#64748B]">
                  {tx('من 1 دقيقة إلى 20,160 دقيقة (14 يوماً)', '1 to 20,160 minutes (14 days)')}
                </p>
              </div>

              {/* Clean unboxed summary line */}
              {durationValid && (
                <div className="border-t border-[#EEF1F5] pt-4 text-[13px] dark:border-white/10">
                  <p className="font-medium text-[#0D1117] dark:text-white">
                    {isEditing && !durationTouched
                      ? tx(
                          `متبقي نحو ${formatDurationLabel(parsedDuration, false)}`,
                          `About ${formatDurationLabel(parsedDuration, true)} left`
                        )
                      : tx(
                          `يختفي بعد ${formatDurationLabel(parsedDuration, false)}`,
                          `Disappears in ${formatDurationLabel(parsedDuration, true)}`
                        )}
                  </p>
                  {expiryPreview && (
                    <p className="mt-0.5 text-[12px] text-[#64748B] tabular-nums dark:text-[#94A3B8]">
                      {tx(`موعد الحذف التلقائي: ${expiryPreview}`, `Auto-deletes around ${expiryPreview}`)}
                    </p>
                  )}
                </div>
              )}
            </div>
          </aside>
        </div>
      </main>

      {/* Slim, fluid bottom utility dock (<= 52px) */}
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[#E5E9F0] bg-white/95 px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:px-6 dark:border-white/10 dark:bg-[#0B0F19]/95">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setMode('media');
              fileInputRef.current?.click();
            }}
            aria-label={tx('إضافة صورة أو فيديو', 'Add photo or video')}
            className="inline-flex h-10 items-center gap-2 rounded-xl px-3 text-[13px] font-medium text-[#475569] transition-colors duration-150 hover:bg-[#F1F5F9] hover:text-[#1D63ED] dark:text-[#94A3B8] dark:hover:bg-white/[0.06] dark:hover:text-[#60A5FA]"
          >
            <ImageIcon className="h-4 w-4" aria-hidden="true" />
            <span className="whitespace-nowrap">
              {hasAnyMedia ? tx('تغيير الوسائط', 'Replace media') : tx('إضافة وسائط', 'Add media')}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-[12px] text-[#64748B] dark:text-[#94A3B8]">
          {durationValid && (
            <span className="hidden sm:inline whitespace-nowrap tabular-nums">
              {isEditing && !durationTouched
                ? tx(`متبقي ~${formatDurationLabel(parsedDuration, false)}`, `~${formatDurationLabel(parsedDuration, true)} left`)
                : tx(`يختفي بعد ${formatDurationLabel(parsedDuration, false)}`, `In ${formatDurationLabel(parsedDuration, true)}`)}
            </span>
          )}
          <span className="hidden sm:inline text-[#CBD5E1] dark:text-white/20" aria-hidden="true">
            ·
          </span>
          <div className="flex items-center gap-2">
            {/* Subtle radial progress ring for character limit */}
            <svg className="h-5 w-5 -rotate-90" viewBox="0 0 24 24" aria-hidden="true">
              <circle
                cx="12"
                cy="12"
                r="9"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                className="text-[#E2E8F0] dark:text-white/15"
              />
              <circle
                cx="12"
                cy="12"
                r="9"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={56.55}
                strokeDashoffset={56.55 - (56.55 * charPercent) / 100}
                className={`transition-all duration-150 ${
                  text.length >= MAX_TEXT_LEN
                    ? 'text-[#DC2626] dark:text-red-400'
                    : nearLimit
                      ? 'text-[#D97706] dark:text-amber-400'
                      : 'text-[#1D63ED] dark:text-[#60A5FA]'
                }`}
              />
            </svg>
            <span
              className={`tabular-nums whitespace-nowrap ${
                text.length >= MAX_TEXT_LEN
                  ? 'font-semibold text-[#DC2626] dark:text-red-400'
                  : nearLimit
                    ? 'font-medium text-[#D97706] dark:text-amber-400'
                    : ''
              }`}
            >
              {text.length} / {MAX_TEXT_LEN}
            </span>
          </div>
        </div>
      </footer>
    </div>
  );

  return createPortal(content, document.body);
}
