import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  CircleDot,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Mic,
  Plus,
  SendHorizontal,
  Trash2,
  Video as VideoIcon,
  X,
} from 'lucide-react';
import { AttachmentKind } from '../lib/api';
import { formatDuration, formatFileSize } from './MessageAttachment';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

const MAX_CLIENT_FILE_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_CLIENT_VIDEO_BYTES = 6 * 1024 * 1024; // 6 MB
const HOLD_THRESHOLD_MS = 320;
const CANCEL_SLIDE_THRESHOLD_PX = 76;

type RecordMode = 'idle' | 'holding' | 'locked';

export interface OutgoingAttachmentPayload {
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  dataBase64: string;
  caption?: string;
  durationSec?: number;
  viewOnce?: boolean;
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
    reader.onerror = () => reject(new Error(txGlobal('تعذر قراءة الملف.', 'Could not read file.')));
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

function slideTranslateClass(dragPx: number, isEn: boolean): string {
  if (isEn) {
    if (dragPx >= 76) return 'translate-x-10';
    if (dragPx >= 56) return 'translate-x-7';
    if (dragPx >= 36) return 'translate-x-4';
    if (dragPx >= 16) return 'translate-x-2';
    return 'translate-x-0';
  }
  if (dragPx >= 76) return '-translate-x-10';
  if (dragPx >= 56) return '-translate-x-7';
  if (dragPx >= 36) return '-translate-x-4';
  if (dragPx >= 16) return '-translate-x-2';
  return 'translate-x-0';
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
  const { isEn, tx } = useLanguage();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pending, setPending] = useState<PendingAttachment | null>(null);
  const [viewOnce, setViewOnce] = useState(false);
  const viewOnceRef = useRef(false);
  const [uploading, setUploading] = useState(false);

  const setViewOnceSync = (next: boolean) => {
    viewOnceRef.current = next;
    setViewOnce(next);
  };

  // Voice recording state
  const [recordMode, setRecordMode] = useState<RecordMode>('idle');
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [dragLeftPx, setDragLeftPx] = useState(0);
  const [cancelArmed, setCancelArmed] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const sendOnStopRef = useRef<boolean>(false);
  const startGenRef = useRef<number>(0);

  // Pointer gesture tracking refs (keeps pointer events synchronous & race-free)
  const pointerDownRef = useRef<boolean>(false);
  const activePointerIdRef = useRef<number | null>(null);
  const startXRef = useRef<number>(0);
  const pointerDownAtRef = useRef<number>(0);
  const cancelArmedRef = useRef<boolean>(false);
  const pendingActionOnStartRef = useRef<'lock' | 'cancel' | null>(null);
  const micButtonRef = useRef<HTMLButtonElement>(null);

  const menuContainerRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const isRecording = recordMode !== 'idle';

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

  const resetGestureState = () => {
    pointerDownRef.current = false;
    activePointerIdRef.current = null;
    cancelArmedRef.current = false;
    pendingActionOnStartRef.current = null;
    setDragLeftPx(0);
    setCancelArmed(false);
  };

  const clearPending = () => {
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setViewOnceSync(false);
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
      startGenRef.current += 1;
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
      onError(tx('الملف المختار فارغ.', 'The selected file is empty.'));
      return;
    }
    const maxBytes = kind === 'video' ? MAX_CLIENT_VIDEO_BYTES : MAX_CLIENT_FILE_BYTES;
    const maxLabel = kind === 'video' ? '6 MB' : '4 MB';
    if (file.size > maxBytes) {
      onError(
        tx(
          `الحد الأقصى لحجم المرفق هو ${maxLabel}.`,
          `Maximum attachment size is ${maxLabel}.`
        )
      );
      return;
    }

    onError('');
    setViewOnceSync(false);
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return {
        kind,
        file,
        previewUrl:
          kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : null,
      };
    });
  };

  const handleStartRecording = async (initialMode: 'holding' | 'locked') => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      return;
    }

    setMenuOpen(false);
    onError('');

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      resetGestureState();
      onError(tx('التسجيل الصوتي غير مدعوم في هذا المتصفح.', 'Voice recording is not supported in this browser.'));
      return;
    }

    clearPending();
    const myGen = ++startGenRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // If user already cancelled or unmounted while waiting for mic permission
      if (
        myGen !== startGenRef.current ||
        (initialMode === 'holding' && pendingActionOnStartRef.current === 'cancel')
      ) {
        for (const track of stream.getTracks()) track.stop();
        resetGestureState();
        return;
      }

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

      // Determine mode after async permission resolves
      const nextMode: RecordMode =
        initialMode === 'holding' && !pointerDownRef.current ? 'locked' : initialMode;
      pendingActionOnStartRef.current = null;
      setRecordMode(nextMode);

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
        mediaRecorderRef.current = null;
        stopTimer();
        stopStream();
        resetGestureState();
        setRecordMode('idle');
        setRecordSeconds(0);

        if (!shouldSend || chunks.length === 0) return;

        const blob = new Blob(chunks, { type: recordedType });
        if (blob.size < 100) return;
        if (blob.size > MAX_CLIENT_FILE_BYTES) {
          onError(txGlobal('التسجيل الصوتي أكبر من الحد المسموح (4 MB).', 'Voice recording exceeds the 4 MB limit.'));
          return;
        }

        const ext = extForAudioMime(recordedType);
        const fileName = `voice-${Date.now()}.${ext}`;
        const sendAsViewOnce = viewOnceRef.current;
        setViewOnceSync(false);

        setUploading(true);
        readBlobAsBase64(blob)
          .then((dataBase64) =>
            onSendAttachment({
              kind: 'audio',
              fileName,
              mimeType: recordedType.split(';')[0],
              dataBase64,
              durationSec,
              viewOnce: sendAsViewOnce,
            })
          )
          .catch((err) => {
            onError(err instanceof Error ? err.message : txGlobal('تعذر إرسال التسجيل الصوتي.', 'Could not send voice note.'));
          })
          .finally(() => {
            setUploading(false);
          });
      };

      recorder.start(250);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 300);
    } catch {
      stopStream();
      resetGestureState();
      setRecordMode('idle');
      onError(txGlobal('يرجى السماح بالوصول إلى الميكروفون لتسجيل رسالة صوتية.', 'Please allow microphone access to record a voice note.'));
    }
  };

  const handleCancelRecording = () => {
    startGenRef.current += 1;
    sendOnStopRef.current = false;
    stopTimer();
    resetGestureState();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopStream();
      setRecordMode('idle');
      setRecordSeconds(0);
    }
    setViewOnceSync(false);
  };

  const handleSendRecording = () => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') return;
    resetGestureState();
    sendOnStopRef.current = true;
    mediaRecorderRef.current.stop();
  };

  const handleMicPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (sending || uploading || recordMode === 'locked') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    pointerDownRef.current = true;
    activePointerIdRef.current = e.pointerId;
    startXRef.current = e.clientX;
    pointerDownAtRef.current = Date.now();
    cancelArmedRef.current = false;
    pendingActionOnStartRef.current = null;
    setDragLeftPx(0);
    setCancelArmed(false);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Some browsers may throw on synthetic events
    }

    void handleStartRecording('holding');
  };

  const handleMicPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!pointerDownRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;

    const deltaCancel = Math.max(0, isEn ? e.clientX - startXRef.current : startXRef.current - e.clientX);
    setDragLeftPx(deltaCancel);
    const armed = deltaCancel >= CANCEL_SLIDE_THRESHOLD_PX;
    if (armed !== cancelArmedRef.current) {
      cancelArmedRef.current = armed;
      setCancelArmed(armed);
    }
  };

  const finishMicGesture = (pointerId: number, cancelledBySystem = false) => {
    if (!pointerDownRef.current) return;
    if (activePointerIdRef.current !== null && pointerId !== activePointerIdRef.current) return;

    const heldMs = Date.now() - pointerDownAtRef.current;
    const shouldCancel = cancelledBySystem || cancelArmedRef.current;
    const recorderActive =
      mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive';

    try {
      micButtonRef.current?.releasePointerCapture(pointerId);
    } catch {
      // Ignore if capture was already released
    }

    pointerDownRef.current = false;
    activePointerIdRef.current = null;
    cancelArmedRef.current = false;
    setDragLeftPx(0);
    setCancelArmed(false);

    if (shouldCancel) {
      if (recorderActive) {
        handleCancelRecording();
      } else {
        pendingActionOnStartRef.current = 'cancel';
      }
      return;
    }

    // Quick tap (< HOLD_THRESHOLD_MS) -> lock hands-free recording so user can speak & press Send
    if (heldMs < HOLD_THRESHOLD_MS) {
      if (recorderActive) {
        setRecordMode('locked');
      } else {
        pendingActionOnStartRef.current = 'lock';
      }
      return;
    }

    // Held press released -> send immediately if recorder is running
    if (recorderActive) {
      const recordedMs = Date.now() - startedAtRef.current;
      if (recordedMs < 350) {
        setRecordMode('locked');
      } else {
        handleSendRecording();
      }
    } else {
      pendingActionOnStartRef.current = 'lock';
    }
  };

  const handleMicPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    finishMicGesture(e.pointerId, false);
  };

  const handleMicPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    finishMicGesture(e.pointerId, true);
  };

  const handleMicKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!sending && !uploading && recordMode === 'idle') {
        void handleStartRecording('locked');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || uploading || isRecording) return;

    if (pending) {
      setUploading(true);
      onError('');
      try {
        const dataBase64 = await readBlobAsBase64(pending.file);
        const supportsViewOnce =
          pending.kind === 'image' || pending.kind === 'video' || pending.kind === 'audio';
        await onSendAttachment({
          kind: pending.kind,
          fileName: pending.file.name,
          mimeType: pending.file.type,
          dataBase64,
          caption: draft.trim() || undefined,
          viewOnce: supportsViewOnce ? viewOnceRef.current : false,
        });
        clearPending();
      } catch (err) {
        onError(err instanceof Error ? err.message : tx('تعذر إرسال المرفق.', 'Could not send attachment.'));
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
      className={`numio-unified-bar shrink-0 border-t px-3 sm:px-5 ${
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
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
        className="hidden"
        onChange={(e) => handleFilePicked('video', e)}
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
        <div className="mb-2.5 flex items-center justify-between gap-2.5 border-b border-[#EEF1F5] pb-2.5">
          <div className="flex min-w-0 items-center gap-3">
            {pending.kind === 'image' && pending.previewUrl ? (
              <img
                src={pending.previewUrl}
                alt={pending.file.name}
                className="h-12 w-12 shrink-0 rounded-lg border border-[#E4E8EE] object-cover"
              />
            ) : pending.kind === 'video' && pending.previewUrl ? (
              <video
                src={pending.previewUrl}
                muted
                playsInline
                className="h-12 w-12 shrink-0 rounded-lg border border-[#E4E8EE] bg-black object-cover"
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

          <div className="flex shrink-0 items-center gap-1.5">
            {(pending.kind === 'image' || pending.kind === 'video' || pending.kind === 'audio') && (
              <button
                type="button"
                onClick={() => setViewOnceSync(!viewOnce)}
                disabled={uploading}
                aria-pressed={viewOnce}
                title={tx('إرسال للعرض مرة واحدة فقط', 'Send as view-once')}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors disabled:opacity-50 ${
                  viewOnce
                    ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                    : 'border-[#DCE2EA] bg-white text-[#475569] hover:border-[#1D63ED]/50 hover:text-[#1D63ED]'
                }`}
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-current text-[10px] font-bold leading-none tabular-nums">
                  1
                </span>
                <span className="hidden sm:inline">
                  {viewOnce ? tx('مرة واحدة', 'View once') : tx('مرة واحدة', 'View once')}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={clearPending}
              disabled={uploading}
              aria-label={tx('إزالة المرفق', 'Remove attachment')}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#687382] transition-colors hover:bg-[#F5F7FA] hover:text-[#0D1117] disabled:opacity-50"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Hands-Free Locked Voice Recording Bar */}
      {recordMode === 'locked' ? (
        <div className="flex w-full items-center gap-2">
          <button
            type="button"
            onClick={handleCancelRecording}
            aria-label={tx('إلغاء التسجيل', 'Cancel recording')}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#F0D4D1] bg-white px-2.5 text-[12.5px] font-medium text-[#C0362C] transition-colors hover:bg-[#FFF6F5]"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{tx('إلغاء', 'Cancel')}</span>
          </button>

          <div className="flex h-10 min-w-0 flex-1 items-center justify-between gap-3 rounded-xl bg-[#FFF6F5] px-3.5 ring-1 ring-[#F0D4D1]">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-[#C0362C]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#C0362C]" aria-hidden="true" />
              <span className="truncate">{tx('جاري التسجيل...', 'Recording...')}</span>
            </div>
            <span className="text-[13px] font-semibold text-[#0D1117] tabular-nums" dir="ltr">
              {formatDuration(recordSeconds)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setViewOnceSync(!viewOnce)}
            aria-pressed={viewOnce}
            title={tx('الاستماع مرة واحدة فقط', 'Play once only')}
            aria-label={tx('تفعيل الاستماع مرة واحدة للتسجيل الصوتي', 'Toggle view-once voice note')}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-[12px] font-bold transition-colors ${
              viewOnce
                ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                : 'border-[#DCE2EA] bg-white text-[#475569] hover:border-[#1D63ED]/50 hover:text-[#1D63ED]'
            }`}
          >
            {viewOnce ? (
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-white text-[11px] font-bold tabular-nums">
                1
              </span>
            ) : (
              <CircleDot className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={handleSendRecording}
            aria-label={tx('إرسال التسجيل الصوتي', 'Send voice note')}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white shadow-[0_2px_8px_-3px_rgba(29,99,237,0.45)] transition-colors hover:bg-[#1652C9] active:scale-95"
          >
            <SendHorizontal className={`h-4 w-4 ${isEn ? '' : 'scale-x-[-1]'}`} aria-hidden="true" />
            <span className="hidden sm:inline">{tx('إرسال', 'Send')}</span>
          </button>
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className={`flex w-full items-center gap-1.5 rounded-2xl p-1.5 ring-1 transition-all duration-150 ${
            recordMode === 'holding'
              ? cancelArmed
                ? 'bg-[#FEE8E6] ring-[#F0B4AE]'
                : 'bg-[#FFF6F5] ring-[#F0D4D1]'
              : 'bg-[#F4F6FA] ring-[#E6EAF0]/80 focus-within:bg-white focus-within:ring-[#1D63ED]/30 focus-within:shadow-[0_6px_20px_-10px_rgba(29,99,237,0.28)]'
          }`}
        >
          {/* + Attachment Popover Trigger (hidden smoothly during hold-to-record) */}
          {recordMode === 'idle' && (
            <div className="relative shrink-0" ref={menuContainerRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                disabled={busy}
                aria-label={tx('إرفاق صورة أو ملف أو صوت', 'Attach image, file, or audio')}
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
                  aria-label={tx('خيارات الإرفاق', 'Attachment options')}
                  className="animate-modal-enter absolute bottom-13 start-0 z-30 w-52 overflow-hidden rounded-2xl border border-[#E4E8EE] bg-white py-1.5 shadow-[0_18px_40px_-16px_rgba(13,17,23,0.22)]"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => imageInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <ImageIcon className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('صورة', 'Image')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => videoInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <VideoIcon className="h-4 w-4 text-[#7C3AED]" aria-hidden="true" />
                    <span>{tx('فيديو', 'Video')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <FileText className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('ملف', 'File')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => audioInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <FileAudio className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('مستند صوتي', 'Audio file')}</span>
                  </button>
                  <div className="my-1 border-t border-[#EEF1F5]" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleStartRecording('locked')}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <Mic className="h-4 w-4 text-[#C0362C]" aria-hidden="true" />
                    <span>{tx('تسجيل صوت', 'Record voice')}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Dedicated Mic Button next to + (stays mounted across idle -> holding to keep pointer capture) */}
          <button
            ref={micButtonRef}
            type="button"
            disabled={busy}
            onPointerDown={handleMicPointerDown}
            onPointerMove={handleMicPointerMove}
            onPointerUp={handleMicPointerUp}
            onPointerCancel={handleMicPointerCancel}
            onKeyDown={handleMicKeyDown}
            onContextMenu={(e) => e.preventDefault()}
            title={tx('اضغط للتسجيل أو اضغط مطولاً واسحب لليسار للإلغاء', 'Tap to record or hold and slide to cancel')}
            aria-label={
              recordMode === 'holding'
                ? cancelArmed
                  ? tx('أفلت لإلغاء التسجيل', 'Release to cancel recording')
                  : tx('أفلت لإرسال التسجيل أو اسحب لليسار للإلغاء', 'Release to send or slide to cancel')
                : tx('تسجيل رسالة صوتية', 'Record voice message')
            }
            className={`inline-flex h-9.5 w-9.5 shrink-0 touch-none select-none items-center justify-center rounded-xl transition-all duration-150 disabled:opacity-50 ${
              recordMode === 'holding'
                ? cancelArmed
                  ? 'scale-110 bg-[#B42318] text-white shadow-[0_4px_14px_-4px_rgba(180,35,24,0.65)]'
                  : 'scale-110 bg-[#C0362C] text-white shadow-[0_4px_14px_-4px_rgba(192,54,44,0.55)] ring-4 ring-[#C0362C]/20'
                : 'bg-white text-[#525D6A] shadow-[0_1px_2px_rgba(13,17,23,0.06)] hover:text-[#C0362C] active:scale-95'
            }`}
          >
            {recordMode === 'holding' && cancelArmed ? (
              <Trash2 className="h-[18px] w-[18px]" aria-hidden="true" />
            ) : (
              <Mic className="h-[18px] w-[18px]" aria-hidden="true" />
            )}
          </button>

          {recordMode === 'holding' ? (
            <div className="flex h-9.5 min-w-0 flex-1 items-center justify-between gap-2 overflow-hidden px-2">
              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    cancelArmed ? 'bg-[#B42318]' : 'animate-pulse bg-[#C0362C]'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-[13px] font-semibold text-[#0D1117] tabular-nums" dir="ltr">
                  {formatDuration(recordSeconds)}
                </span>
              </div>

              <div
                className={`flex min-w-0 items-center gap-1 text-[12px] font-medium transition-all duration-100 ${
                  cancelArmed ? 'font-semibold text-[#B42318]' : 'text-[#687382]'
                } ${slideTranslateClass(dragLeftPx, isEn)}`}
              >
                <span className="truncate">
                  {cancelArmed
                    ? tx('أفلت للإلغاء', 'Release to cancel')
                    : tx('اسحب لليسار للإلغاء', 'Slide to cancel')}
                </span>
                <ChevronLeft
                  className={`h-4 w-4 shrink-0 ${isEn ? 'rotate-180' : ''} ${cancelArmed ? 'text-[#B42318]' : 'animate-pulse text-[#94A3B8]'}`}
                  aria-hidden="true"
                />
              </div>
            </div>
          ) : (
            <>
              <input
                type="text"
                value={draft}
                onChange={(e) => onDraftChange(e.target.value)}
                onFocus={() => onInputFocus?.()}
                enterKeyHint="send"
                placeholder={pending ? tx('اكتب تعليقاً اختيارياً...', 'Add an optional caption...') : tx('اكتب رسالة...', 'Type a message...')}
                aria-label={pending ? tx('اكتب تعليقاً اختيارياً', 'Add an optional caption') : tx('اكتب رسالة', 'Type a message')}
                maxLength={pending ? 500 : 1000}
                className="h-9.5 min-w-0 flex-1 bg-transparent px-2 text-[16px] text-[#0D1117] placeholder:text-[#7A8699] focus:outline-none sm:text-[13.5px]"
              />

              <button
                type="submit"
                aria-label={tx('إرسال', 'Send')}
                disabled={(!draft.trim() && !pending) || busy}
                className="inline-flex h-9.5 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white shadow-[0_2px_8px_-3px_rgba(29,99,237,0.45)] transition-all duration-150 hover:bg-[#1652C9] active:scale-95 disabled:bg-[#DCE3ED] disabled:text-[#7D8896] disabled:shadow-none"
              >
                <SendHorizontal className={`h-4 w-4 ${isEn ? '' : 'scale-x-[-1]'}`} aria-hidden="true" />
                <span className="hidden sm:inline">{uploading ? tx('جاري الرفع...', 'Uploading...') : tx('إرسال', 'Send')}</span>
              </button>
            </>
          )}
        </form>
      )}
    </div>
  );
}
