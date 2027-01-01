import { useEffect, useRef, useState } from 'react';
import { Clock, Image as ImageIcon, Loader2, Save, Send, Trash2, Type, Video, X } from 'lucide-react';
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
  { minutes: 15, ar: '15 د', en: '15m' },
  { minutes: 60, ar: '60 د', en: '1h' },
  { minutes: 360, ar: '6 س', en: '6h' },
  { minutes: 1440, ar: '24 س', en: '1d' },
  { minutes: 10080, ar: '7 أيام', en: '7d' },
  { minutes: 20160, ar: '14 يوم', en: '14d' },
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

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setSubmitting(false);
    setDurationTouched(false);
    setMediaFile(null);
    setRemovedExistingMedia(false);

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

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, submitting]);

  if (!isOpen) return null;

  const hasAnyMedia = Boolean(mediaFile || keepingExistingMedia);
  const parsedDuration = Number(toEnglishDigits(durationInput).replace(/[^\d]/g, ''));
  const durationValid =
    Number.isFinite(parsedDuration) &&
    parsedDuration >= MIN_FEED_DURATION_MINUTES &&
    parsedDuration <= MAX_FEED_DURATION_MINUTES;

  const handleRemoveMedia = () => {
    if (mediaPreviewUrl && mediaFile) URL.revokeObjectURL(mediaPreviewUrl);
    setMediaFile(null);
    setMediaKind(null);
    setMediaPreviewUrl(null);
    if (editingPost?.media) {
      setKeepingExistingMedia(false);
      setRemovedExistingMedia(true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleSelectFile = (file: File | undefined) => {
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
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[#080B12]/65 px-4 py-6 backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-feed-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="animate-modal-enter relative flex max-h-[90vh] w-full max-w-[490px] flex-col overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white shadow-[0_28px_70px_-24px_rgba(13,17,23,0.5)] dark:border-white/10 dark:bg-[#0F141F]">
        <div className="flex items-center justify-between border-b border-[#E5E9F0] px-5 py-3.5 dark:border-white/10">
          <h2 id="create-feed-title" className="text-[15.5px] font-bold text-[#0D1117] dark:text-white">
            {isEditing ? tx('تعديل المستجد', 'Edit update') : tx('نشر مستجد جديد', 'New update')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label={tx('إغلاق', 'Close')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] disabled:opacity-50 dark:text-[#94A3B8] dark:hover:bg-white/[0.08] dark:hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-1 flex-col overflow-y-auto">
          <div className="space-y-4 p-5">
            {/* Post type selector */}
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#F4F6FA] p-1 dark:bg-white/[0.05]">
              <button
                type="button"
                onClick={() => {
                  setMode('text');
                  handleRemoveMedia();
                }}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-all ${
                  mode === 'text'
                    ? 'bg-white text-[#1D63ED] shadow-xs dark:bg-[#182032] dark:text-[#60A5FA]'
                    : 'text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
                }`}
              >
                <Type className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('كتابي فقط', 'Text only')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('media');
                  if (!hasAnyMedia) fileInputRef.current?.click();
                }}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-semibold transition-all ${
                  mode === 'media'
                    ? 'bg-white text-[#1D63ED] shadow-xs dark:bg-[#182032] dark:text-[#60A5FA]'
                    : 'text-[#64748B] hover:text-[#0D1117] dark:text-[#94A3B8] dark:hover:text-white'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('صورة أو فيديو', 'Photo or video')}</span>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
              className="hidden"
              onChange={(e) => handleSelectFile(e.target.files?.[0])}
            />

            {/* Media picker / preview */}
            {mode === 'media' && (
              <div>
                {loadingExistingMedia ? (
                  <div className="flex h-40 w-full items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] dark:border-white/10 dark:bg-white/[0.03]">
                    <Loader2 className="h-5 w-5 animate-spin text-[#1D63ED] dark:text-[#60A5FA]" />
                  </div>
                ) : mediaPreviewUrl && mediaKind ? (
                  <div className="relative overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0B0F17] dark:border-white/10">
                    {mediaKind === 'image' ? (
                      <img
                        src={mediaPreviewUrl}
                        alt={tx('معاينة الصورة', 'Image preview')}
                        className="max-h-[260px] w-full object-contain"
                      />
                    ) : (
                      <video
                        src={mediaPreviewUrl}
                        controls
                        className="max-h-[260px] w-full object-contain"
                      />
                    )}
                    <button
                      type="button"
                      onClick={handleRemoveMedia}
                      aria-label={tx('إزالة الوسائط', 'Remove media')}
                      className="absolute top-2.5 end-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white transition-colors hover:bg-black/85"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute bottom-2.5 start-2.5 rounded-lg bg-black/65 px-2.5 py-1 text-[11.5px] font-medium text-white backdrop-blur-xs transition-colors hover:bg-black/85"
                    >
                      {tx('تغيير', 'Replace')}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-7 text-center transition-colors hover:border-[#1D63ED] hover:bg-[#EFF4FF]/60 dark:border-white/15 dark:bg-white/[0.03] dark:hover:border-[#60A5FA]"
                  >
                    <div className="flex items-center gap-2 text-[#1D63ED] dark:text-[#60A5FA]">
                      <ImageIcon className="h-5 w-5" aria-hidden="true" />
                      <Video className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <p className="text-[13px] font-semibold text-[#0D1117] dark:text-white">
                      {tx('اضغط لاختيار صورة أو فيديو', 'Click to choose a photo or video')}
                    </p>
                    <p className="text-[11.5px] text-[#64748B] dark:text-[#94A3B8]">
                      {tx(
                        'صورة حتى 4 MB · فيديو حتى 6 MB (مع أو بدون نص)',
                        'Image up to 4 MB · Video up to 6 MB (caption optional)'
                      )}
                    </p>
                  </button>
                )}
              </div>
            )}

            {/* Caption / text input */}
            <div>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value.slice(0, MAX_TEXT_LEN))}
                rows={mode === 'media' ? 3 : 5}
                placeholder={
                  mode === 'media'
                    ? tx('أضف تعليقاً أو وصفاً اختيارياً...', 'Add an optional caption...')
                    : tx('شارك مستجداً أو فكرة مع الجميع...', 'Share an update or thought...')
                }
                className="w-full resize-none rounded-xl border border-[#DCE3EC] bg-[#F9FBFD] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-white dark:focus:border-[#60A5FA] dark:focus:bg-[#131926]"
              />
              <div className="mt-1 flex items-center justify-between text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                <span>
                  {mode === 'media'
                    ? tx('الكتابة اختيارية مع الصورة أو الفيديو', 'Text is optional with media')
                    : tx('منشور كتابي فقط', 'Text-only post')}
                </span>
                <span className="tabular-nums">
                  {text.length} / {MAX_TEXT_LEN}
                </span>
              </div>
            </div>

            {/* Expiration duration in minutes (1 min to 14 days) */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#FAFBFD] p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="feed-duration-input"
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0D1117] dark:text-white"
                >
                  <Clock className="h-3.5 w-3.5 text-[#1D63ED] dark:text-[#60A5FA]" aria-hidden="true" />
                  <span>
                    {isEditing
                      ? tx('تحديث مدة الظهور (بالدقائق)', 'Update visibility duration (min)')
                      : tx('مدة الظهور (بالدقائق)', 'Visibility duration (minutes)')}
                  </span>
                </label>
                {durationValid && (
                  <span className="rounded-md bg-[#EFF4FF] px-2 py-0.5 text-[11px] font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
                    {isEditing && !durationTouched
                      ? tx(
                          `متبقي ~${formatDurationLabel(parsedDuration, false)}`,
                          `~${formatDurationLabel(parsedDuration, true)} left`
                        )
                      : tx(
                          `يحذف بعد ${formatDurationLabel(parsedDuration, false)}`,
                          `Deletes after ${formatDurationLabel(parsedDuration, true)}`
                        )}
                  </span>
                )}
              </div>

              <div className="mt-2.5 flex items-center gap-2">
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
                  className="h-9 w-28 rounded-lg border border-[#DCE3EC] bg-white px-3 text-center text-[13.5px] font-semibold text-[#0D1117] tabular-nums focus:border-[#1D63ED] focus:outline-none dark:border-white/10 dark:bg-[#111722] dark:text-white dark:focus:border-[#60A5FA]"
                />
                <span className="text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                  {tx('دقيقة (1 – 20,160)', 'minutes (1 – 20,160)')}
                </span>
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1.5">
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
                      className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                        active
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-[#E2E8F0] bg-white text-[#475569] hover:border-[#BFD3FA] hover:text-[#1D63ED] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:border-[#60A5FA]/50'
                      }`}
                    >
                      {isEn ? preset.en : preset.ar}
                    </button>
                  );
                })}
              </div>

              <p className="mt-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                {isEditing
                  ? tx(
                      'اترك المدة كما هي للحفاظ على موعد الحذف الحالي، أو غيّرها لإعادة احتساب الوقت من الآن.',
                      'Leave the duration unchanged to keep the current expiry time, or edit it to reset from now.'
                    )
                  : tx(
                      'أقل مدة دقيقة واحدة وأقصى مدة 14 يوماً. يُحذف المنشور تلقائياً وبشكل نهائي فور انتهاء الوقت.',
                      'Min 1 minute, max 14 days. The post is permanently deleted automatically when time expires.'
                    )}
              </p>
            </div>

            {error && (
              <p
                className="rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-3.5 py-2 text-[12px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                role="alert"
              >
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[#E5E9F0] bg-[#FAFBFD] px-5 py-3.5 dark:border-white/10 dark:bg-white/[0.02]">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="inline-flex h-10 items-center justify-center rounded-xl border border-[#E2E8F0] bg-white px-4 text-[13px] font-medium text-[#475569] transition-colors hover:bg-[#F1F5F9] disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.05] dark:text-[#CBD5E1] dark:hover:bg-white/[0.1]"
            >
              {tx('إلغاء', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={
                submitting ||
                (!text.trim() && !hasAnyMedia) ||
                ((!isEditing || durationTouched) && !durationValid)
              }
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-5 text-[13px] font-semibold text-white shadow-[0_8px_20px_-10px_rgba(29,99,237,0.65)] transition-colors hover:bg-[#1755CF] disabled:opacity-55"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : isEditing ? (
                <Save className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {submitting
                  ? isEditing
                    ? tx('جاري الحفظ...', 'Saving...')
                    : tx('جاري النشر...', 'Publishing...')
                  : isEditing
                    ? tx('حفظ التعديلات', 'Save changes')
                    : tx('نشر الآن', 'Publish')}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
