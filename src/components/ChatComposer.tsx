import { useEffect, useRef, useState } from 'react';
import {
  FileAudio,
  FileText,
  Image as ImageIcon,
  Mic,
  Plus,
  SendHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { AttachmentKind } from '../lib/api';
import { formatDuration, formatFileSize } from './MessageAttachment';

const MAX_CLIENT_FILE_BYTES = 4 * 1024 * 1024; // 4 MB

export interface OutgoingAttachmentPayload {
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  dataBase64: string;
  caption?: string;
  durationSec?: number;
}

interface PendingAttachment {
  kind: AttachmentKind;
  file: File;
  previewUrl: string | null;
}

interface ChatComposerProps {
  draft: string;
  onDraftChange: (value: string) => void;
  sending: boolean;
  onSendText: () => Promise<void>;
  onSendAttachment: (payload: OutgoingAttachmentPayload) => Promise<void>;
  onError: (message: string) => void;
  onInputFocus?: () => void;
  compact?: boolean;
}

function readBlobAsBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الملف.'));
    reader.readAsDataURL(blob);
  });
}

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function extForAudioMime(mime: string): string {
  const base = mime.split(';')[0].trim().toLowerCase();
  if (base === 'audio/ogg') return 'ogg';
  if (base === 'audio/mp4') return 'm4a';
  if (base === 'audio/mpeg') return 'mp3';
  if (base === 'audio/wav') return 'wav';
  return 'webm';
}

export function ChatComposer({
  draft,
  onDraftChange,
  sending,
  onSendText,
  onSendAttachment,
  onError,
  onInputFocus,
  compact = false,
}: ChatComposerProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState<PendingAttachment | null>(null);
  const [uploading, setUploading] = useState(false);

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const sendOnStopRef = useRef<boolean>(false);

  const menuContainerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopStream = () => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  };

  const clearPending = () => {
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Cleanup recorder & preview URLs on unmount
  useEffect(() => {
    return () => {
      stopTimer();
      sendOnStopRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore cleanup errors
        }
      }
      stopStream();
    };
  }, []);

  const handleFilePicked = (kind: AttachmentKind, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setMenuOpen(false);
    if (!file) return;

    if (file.size === 0) {
      onError('الملف المختار فارغ.');
      return;
    }
    if (file.size > MAX_CLIENT_FILE_BYTES) {
      onError('الحد الأقصى لحجم المرفق هو 4 MB.');
      return;
    }

    onError('');
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return {
        kind,
        file,
        previewUrl: kind === 'image' ? URL.createObjectURL(file) : null,
      };
    });
  };

  const handleStartRecording = async () => {
    setMenuOpen(false);
    onError('');

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      onError('التسجيل الصوتي غير مدعوم في هذا المتصفح.');
      return;
    }

    clearPending();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = pickSupportedAudioMime();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      sendOnStopRef.current = false;
      startedAtRef.current = Date.now();
      setRecordSeconds(0);
      setIsRecording(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const shouldSend = sendOnStopRef.current;
        const durationSec = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const recordedType = recorder.mimeType || preferredMime || 'audio/webm';
        const chunks = [...chunksRef.current];
        chunksRef.current = [];
        sendOnStopRef.current = false;
        stopTimer();
        stopStream();
        setIsRecording(false);
        setRecordSeconds(0);

        if (!shouldSend || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: recordedType });
        if (blob.size > MAX_CLIENT_FILE_BYTES) {
          onError('التسجيل الصوتي أكبر من الحد المسموح (4 MB).');
          return;
        }

        const ext = extForAudioMime(recordedType);
        const fileName = `voice-${Date.now()}.${ext}`;

        setUploading(true);
        readBlobAsBase64(blob)
          .then((dataBase64) =>
            onSendAttachment({
              kind: 'audio',
              fileName,
              mimeType: recordedType.split(';')[0],
              dataBase64,
              durationSec,
            })
          )
          .catch((err) => {
            onError(err instanceof Error ? err.message : 'تعذر إرسال التسجيل الصوتي.');
          })
          .finally(() => {
            setUploading(false);
          });
      };

      recorder.start(250);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 500);
    } catch {
      stopStream();
      setIsRecording(false);
      onError('يرجى السماح بالوصول إلى الميكروفون لتسجيل رسالة صوتية.');
    }
  };

  const handleCancelRecording = () => {
    sendOnStopRef.current = false;
    stopTimer();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopStream();
      setIsRecording(false);
      setRecordSeconds(0);
    }
  };

  const handleSendRecording = () => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') return;
    sendOnStopRef.current = true;
    mediaRecorderRef.current.stop();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || uploading) return;

    if (pending) {
      setUploading(true);
      onError('');
      try {
        const dataBase64 = await readBlobAsBase64(pending.file);
        await onSendAttachment({
          kind: pending.kind,
          fileName: pending.file.name,
          mimeType: pending.file.type,
          dataBase64,
          caption: draft.trim() || undefined,
        });
        clearPending();
      } catch (err) {
        onError(err instanceof Error ? err.message : 'تعذر إرسال المرفق.');
      } finally {
        setUploading(false);
      }
      return;
    }

    if (!draft.trim()) return;
    await onSendText();
  };

  const busy = sending || uploading;

  return (
    <div
      className={`shrink-0 border-t border-[#E5E9F0] bg-white px-3 sm:px-5 ${
        compact ? 'py-1.5' : 'pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Hidden File Inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="hidden"
        onChange={(e) => handleFilePicked('image', e)}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
        className="hidden"
        onChange={(e) => handleFilePicked('file', e)}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac"
        className="hidden"
        onChange={(e) => handleFilePicked('audio', e)}
      />

      {/* Selected Attachment Preview Strip */}
      {pending && !isRecording && (
        <div className="mb-2.5 flex items-center justify-between gap-3 border-b border-[#EEF1F5] pb-2.5">
          <div className="flex min-w-0 items-center gap-3">
            {pending.kind === 'image' && pending.previewUrl ? (
              <img
                src={pending.previewUrl}
                alt={pending.file.name}
                className="h-12 w-12 shrink-0 rounded-lg border border-[#E4E8EE] object-cover"
              />
            ) : (
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#1D63ED]">
                {pending.kind === 'audio' ? (
                  <FileAudio className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <FileText className="h-5 w-5" aria-hidden="true" />
                )}
              </span>
            )}
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-[#0D1117]" dir="auto">
                {pending.file.name}
              </p>
              <p className="text-[12px] text-[#687382] tabular-nums" dir="ltr">
                {formatFileSize(pending.file.size)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={clearPending}
            disabled={uploading}
            aria-label="إزالة المرفق"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#687382] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Live Voice Recording Bar */}
      {isRecording ? (
        <div className="flex w-full items-center gap-3">
          <button
            type="button"
            onClick={handleCancelRecording}
            aria-label="إلغاء التسجيل"
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#F0D4D1] bg-white px-3 text-[12.5px] font-medium text-[#C0362C] transition-colors hover:bg-[#FFF6F5]"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">إلغاء</span>
          </button>

          <div className="flex h-10 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl bg-[#FFF6F5] px-3.5">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-[#C0362C]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#C0362C]" aria-hidden="true" />
              <span>جاري التسجيل...</span>
            </div>
            <span className="text-[13px] font-semibold text-[#0D1117] tabular-nums" dir="ltr">
              {formatDuration(recordSeconds)}
            </span>
          </div>

          <button
            type="button"
            onClick={handleSendRecording}
            aria-label="إرسال التسجيل الصوتي"
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
          >
            <SendHorizontal className="h-4 w-4 scale-x-[-1]" aria-hidden="true" />
            <span className="hidden sm:inline">إرسال</span>
          </button>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="flex w-full items-center gap-2 rounded-2xl bg-[#F4F6FA] p-1.5 ring-1 ring-[#E6EAF0]/80 transition-all duration-150 focus-within:bg-white focus-within:ring-[#1D63ED]/30 focus-within:shadow-[0_6px_20px_-10px_rgba(29,99,237,0.28)]"
        >
          {/* + Attachment Popover Trigger */}
          <div className="relative shrink-0" ref={menuContainerRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              disabled={busy}
              aria-label="إرفاق صورة أو ملف أو صوت"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className={`inline-flex h-9.5 w-9.5 items-center justify-center rounded-xl transition-all duration-150 active:scale-95 disabled:opacity-50 ${
                menuOpen
                  ? 'bg-[#1D63ED] text-white'
                  : 'bg-white text-[#525D6A] shadow-[0_1px_2px_rgba(13,17,23,0.06)] hover:text-[#1D63ED]'
              }`}
            >
              <Plus
                className={`h-[19px] w-[19px] transition-transform duration-150 ${menuOpen ? 'rotate-45' : ''}`}
                aria-hidden="true"
              />
            </button>

            {menuOpen && (
              <div
                role="menu"
                aria-label="خيارات الإرفاق"
                className="animate-modal-enter absolute bottom-13 right-0 z-30 w-52 overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white py-1.5 shadow-[0_18px_40px_-16px_rgba(13,17,23,0.22)]"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => imageInputRef.current?.click()}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-right text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                >
                  <ImageIcon className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                  <span>صورة</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-right text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                >
                  <FileText className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                  <span>ملف</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => audioInputRef.current?.click()}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-right text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                >
                  <FileAudio className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                  <span>مستند صوتي</span>
                </button>
                <div className="my-1 border-t border-[#EEF1F5]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleStartRecording()}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-right text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                >
                  <Mic className="h-4 w-4 text-[#C0362C]" aria-hidden="true" />
                  <span>تسجيل صوت</span>
                </button>
              </div>
            )}
          </div>

          <input
            type="text"
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            onFocus={() => onInputFocus?.()}
            enterKeyHint="send"
            placeholder={pending ? 'اكتب تعليقاً اختيارياً...' : 'اكتب رسالة...'}
            aria-label={pending ? 'اكتب تعليقاً اختيارياً' : 'اكتب رسالة'}
            maxLength={pending ? 500 : 1000}
            className="h-9.5 min-w-0 flex-1 bg-transparent px-2 text-[16px] text-[#0D1117] placeholder:text-[#7A8699] focus:outline-none sm:text-[13.5px]"
          />

          <button
            type="submit"
            aria-label="إرسال"
            disabled={(!draft.trim() && !pending) || busy}
            className="inline-flex h-9.5 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white shadow-[0_2px_8px_-3px_rgba(29,99,237,0.45)] transition-all duration-150 hover:bg-[#1652C9] active:scale-95 disabled:bg-[#DCE3ED] disabled:text-[#7D8896] disabled:shadow-none"
          >
            <SendHorizontal className="h-4 w-4 scale-x-[-1]" aria-hidden="true" />
            <span className="hidden sm:inline">{uploading ? 'جاري الرفع...' : 'إرسال'}</span>
          </button>
        </form>
      )}
    </div>
  );
}
