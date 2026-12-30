import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  CircleDot,
  Crop,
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
import { MediaEditorModal, MediaEditorTarget } from './MediaEditorModal';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

const MAX_CLIENT_FILE_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_CLIENT_VIDEO_BYTES = 6 * 1024 * 1024; // 6 MB
const MAX_PENDING_ATTACHMENTS = 10;
const HOLD_THRESHOLD_MS = 320;
const CANCEL_SLIDE_THRESHOLD_PX = 76;

type RecordMode = 'idle' | 'holding' | 'locked';

export interface OutgoingAttachmentItem {
  id: string;
  kind: AttachmentKind;
  file: Blob;
  fileName: string;
  mimeType: string;
  /** Caller owns revoking this URL once server replaces the optimistic message (or on removal) */
  previewUrl: string | null;
  caption?: string;
  durationSec?: number;
  viewOnce?: boolean;
}

interface PendingAttachment {
  id: string;
  kind: AttachmentKind;
  file: File;
  previewUrl: string | null;
  viewOnce: boolean;
  durationSec?: number;
}

interface ChatComposerProps {
  threadId: string;
  sending: boolean;
  onTypingActivity: (hasText: boolean) => void;
  onSendText: (text: string) => Promise<void>;
  onSendAttachments: (items: OutgoingAttachmentItem[]) => void;
  onError: (message: string) => void;
  onInputFocus?: () => void;
  compact?: boolean;
}

function makeLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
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

function ChatComposerImpl({
  threadId,
  sending,
  onTypingActivity,
  onSendText,
  onSendAttachments,
  onError,
  onInputFocus,
  compact = false,
}: ChatComposerProps) {
  const { isEn, tx } = useLanguage();
  // Local draft keeps keystrokes blazing fast without re-rendering the entire app shell
  const [draft, setDraft] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingList, setPendingList] = useState<PendingAttachment[]>([]);
  const [voiceViewOnce, setVoiceViewOnce] = useState(false);
  const voiceViewOnceRef = useRef(false);
  const [editingTarget, setEditingTarget] = useState<MediaEditorTarget | null>(null);

  const setVoiceViewOnceSync = (next: boolean) => {
    voiceViewOnceRef.current = next;
    setVoiceViewOnce(next);
  };

  // Voice recording state
  const [recordMode, setRecordMode] = useState<RecordMode>('idle');
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [dragLeftPx, setDragLeftPx] = useState(0);
  const [cancelArmed, setCancelArmed] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingListRef = useRef<PendingAttachment[]>([]);
  pendingListRef.current = pendingList;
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
  const hasPending = pendingList.length > 0;

  // Auto-resize textarea smoothly up to 5 lines
  const syncTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(120, Math.max(38, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, []);

  useEffect(() => {
    syncTextareaHeight();
  }, [draft, hasPending, recordMode, syncTextareaHeight]);

  // Clear local draft & pending queue when switching to a different chat thread
  useEffect(() => {
    setDraft('');
    setPendingList((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
    setEditingTarget(null);
    setMenuOpen(false);
    setVoiceViewOnceSync(false);
  }, [threadId]);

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

  const clearPendingAll = (revoke = true) => {
    setPendingList((prev) => {
      if (revoke) {
        for (const item of prev) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
      }
      return [];
    });
    setEditingTarget(null);
  };

  const removePendingItem = (id: string) => {
    setPendingList((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
    setEditingTarget((curr) => (curr?.id === id ? null : curr));
  };

  const toggleItemViewOnce = (id: string) => {
    setPendingList((prev) =>
      prev.map((item) => (item.id === id ? { ...item, viewOnce: !item.viewOnce } : item))
    );
  };

  const handleApplyMediaEdit = useCallback(
    (id: string, editedFile: File, durationSec?: number) => {
      setPendingList((prev) =>
        prev.map((item) => {
          if (item.id !== id) return item;
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
          return {
            ...item,
            file: editedFile,
            previewUrl: URL.createObjectURL(editedFile),
            durationSec: durationSec ?? item.durationSec,
          };
        })
      );
    },
    []
  );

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

  // Cleanup recorder & leftover preview URLs on unmount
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
      for (const item of pendingListRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  const handleFilesPicked = (kind: AttachmentKind, e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    setMenuOpen(false);
    if (picked.length === 0) return;

    const currentCount = pendingListRef.current.length;
    const remainingSlots = Math.max(0, MAX_PENDING_ATTACHMENTS - currentCount);
    if (remainingSlots === 0) {
      onError(
        tx(
          `يمكنك إرسال حتى ${MAX_PENDING_ATTACHMENTS} مرفقات في المرة الواحدة.`,
          `You can attach up to ${MAX_PENDING_ATTACHMENTS} files at once.`
        )
      );
      return;
    }

    const maxBytes = kind === 'video' ? MAX_CLIENT_VIDEO_BYTES : MAX_CLIENT_FILE_BYTES;
    const maxLabel = kind === 'video' ? '6 MB' : '4 MB';
    const nextItems: PendingAttachment[] = [];
    let skippedOversize = 0;
    let skippedEmpty = 0;

    for (const file of picked.slice(0, remainingSlots)) {
      if (file.size === 0) {
        skippedEmpty += 1;
        continue;
      }
      // Allow slightly oversized images/videos ONLY if user picks them? No, allow images up to 15 MB so editor can compress them, OR reject non-media over max
      const isEditableOversizeMedia =
        (kind === 'image' && file.size <= 16 * 1024 * 1024) ||
        (kind === 'video' && file.size <= 25 * 1024 * 1024);
      if (file.size > maxBytes && !isEditableOversizeMedia) {
        skippedOversize += 1;
        continue;
      }
      nextItems.push({
        id: makeLocalId(),
        kind,
        file,
        previewUrl:
          kind === 'image' || kind === 'video' ? URL.createObjectURL(file) : null,
        viewOnce: false,
      });
    }

    if (skippedOversize > 0) {
      onError(
        tx(
          `تم تجاوز ${skippedOversize} ملف لتجاوز الحد الأقصى (${maxLabel}).`,
          `Skipped ${skippedOversize} file(s) exceeding the ${maxLabel} limit.`
        )
      );
    } else if (skippedEmpty > 0) {
      onError(tx('تم تجاهل ملف فارغ.', 'Empty file was skipped.'));
    } else if (picked.length > remainingSlots) {
      onError(
        tx(
          `تمت إضافة أول ${remainingSlots} ملفات (الحد الأقصى ${MAX_PENDING_ATTACHMENTS}).`,
          `Added first ${remainingSlots} file(s) (max ${MAX_PENDING_ATTACHMENTS}).`
        )
      );
    } else {
      onError('');
    }

    if (nextItems.length > 0) {
      setPendingList((prev) => [...prev, ...nextItems]);
      // When user picks a single oversized image/video, open editor immediately so they can crop/trim/compress it!
      if (
        picked.length === 1 &&
        nextItems.length === 1 &&
        (kind === 'image' || kind === 'video') &&
        nextItems[0].file.size > maxBytes &&
        nextItems[0].previewUrl
      ) {
        setEditingTarget({
          id: nextItems[0].id,
          kind,
          file: nextItems[0].file,
          previewUrl: nextItems[0].previewUrl,
        });
      }
    }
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

    clearPendingAll(true);
    const myGen = ++startGenRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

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
        const sendAsViewOnce = voiceViewOnceRef.current;
        setVoiceViewOnceSync(false);

        const localAudioUrl = URL.createObjectURL(blob);
        onSendAttachments([
          {
            id: makeLocalId(),
            kind: 'audio',
            file: blob,
            fileName,
            mimeType: recordedType.split(';')[0],
            previewUrl: localAudioUrl,
            durationSec,
            viewOnce: sendAsViewOnce,
          },
        ]);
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
    setVoiceViewOnceSync(false);
  };

  const handleSendRecording = () => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === 'inactive') return;
    resetGestureState();
    sendOnStopRef.current = true;
    mediaRecorderRef.current.stop();
  };

  const handleMicPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (sending || recordMode === 'locked') return;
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
      // Ignore synthetic events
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
      // Ignore released capture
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

    if (heldMs < HOLD_THRESHOLD_MS) {
      if (recorderActive) {
        setRecordMode('locked');
      } else {
        pendingActionOnStartRef.current = 'lock';
      }
      return;
    }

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
      if (!sending && recordMode === 'idle') {
        void handleStartRecording('locked');
      }
    }
  };

  const submitCurrent = async () => {
    if (isRecording) return;

    if (pendingList.length > 0) {
      // Validate sizes before dispatching optimistic uploads
      const oversizeItem = pendingList.find((item) => {
        const limit = item.kind === 'video' ? MAX_CLIENT_VIDEO_BYTES : MAX_CLIENT_FILE_BYTES;
        return item.file.size > limit;
      });
      if (oversizeItem) {
        const limitLabel = oversizeItem.kind === 'video' ? '6 MB' : '4 MB';
        onError(
          tx(
            `«${oversizeItem.file.name}» أكبر من ${limitLabel}. افتح التعديل لقصّه وضغطه قبل الإرسال.`,
            `"${oversizeItem.file.name}" exceeds ${limitLabel}. Edit/crop to compress it before sending.`
          )
        );
        if ((oversizeItem.kind === 'image' || oversizeItem.kind === 'video') && oversizeItem.previewUrl) {
          setEditingTarget({
            id: oversizeItem.id,
            kind: oversizeItem.kind,
            file: oversizeItem.file,
            previewUrl: oversizeItem.previewUrl,
          });
        }
        return;
      }

      onError('');
      const caption = draft.trim() || undefined;
      const outgoing: OutgoingAttachmentItem[] = pendingList.map((item, index) => {
        const supportsViewOnce =
          item.kind === 'image' || item.kind === 'video' || item.kind === 'audio';
        return {
          id: item.id,
          kind: item.kind,
          file: item.file,
          fileName: item.file.name,
          mimeType: item.file.type,
          previewUrl:
            item.previewUrl ?? (item.kind === 'audio' ? URL.createObjectURL(item.file) : null),
          caption: index === pendingList.length - 1 ? caption : undefined,
          durationSec: item.durationSec,
          viewOnce: supportsViewOnce ? item.viewOnce : false,
        };
      });

      // Clear composer IMMEDIATELY without revoking preview URLs (now owned by optimistic chat messages!)
      setPendingList([]);
      setDraft('');
      setEditingTarget(null);
      onTypingActivity(false);
      onSendAttachments(outgoing);
      return;
    }

    const text = draft.trim();
    if (!text || sending) return;
    setDraft('');
    onTypingActivity(false);
    try {
      await onSendText(text);
    } catch {
      // Restore draft if sending failed
      setDraft(text);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitCurrent();
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setDraft(val);
    onTypingActivity(val.trim().length > 0);
  };

  const handleTextKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      // Desktop-style Enter sends; Shift+Enter inserts newline
      const isTouchOnly = typeof window !== 'undefined' && window.innerWidth < 768;
      if (!isTouchOnly) {
        e.preventDefault();
        void submitCurrent();
      }
    }
  };

  const allViewOnceActive =
    pendingList.some((p) => p.kind === 'image' || p.kind === 'video' || p.kind === 'audio') &&
    pendingList
      .filter((p) => p.kind === 'image' || p.kind === 'video' || p.kind === 'audio')
      .every((p) => p.viewOnce);

  const toggleAllViewOnce = () => {
    const next = !allViewOnceActive;
    setPendingList((prev) =>
      prev.map((item) =>
        item.kind === 'image' || item.kind === 'video' || item.kind === 'audio'
          ? { ...item, viewOnce: next }
          : item
      )
    );
  };

  return (
    <div
      className={`numio-unified-bar shrink-0 border-t px-3 sm:px-5 ${
        compact ? 'py-1.5' : 'pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Hidden Multi-File Inputs */}
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="hidden"
        onChange={(e) => handleFilesPicked('image', e)}
      />
      <input
        ref={videoInputRef}
        type="file"
        multiple
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
        className="hidden"
        onChange={(e) => handleFilesPicked('video', e)}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
        className="hidden"
        onChange={(e) => handleFilesPicked('file', e)}
      />
      <input
        ref={audioInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac"
        className="hidden"
        onChange={(e) => handleFilesPicked('audio', e)}
      />

      {/* Multi-Attachment Queue Preview Strip */}
      {hasPending && !isRecording && (
        <div className="mb-2 border-b border-[#EEF1F5] pb-2">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px]">
            <span className="font-semibold text-[#0D1117]">
              {tx(
                `${pendingList.length} مرفق محدد`,
                `${pendingList.length} selected`
              )}
              <span className="mx-1.5 text-[#94A3B8]">·</span>
              <span className="font-normal text-[#64748B]">
                {tx('اضغط على الصورة أو الفيديو للقص والتعديل', 'Tap photo/video to crop & edit')}
              </span>
            </span>

            <div className="flex shrink-0 items-center gap-1.5">
              {pendingList.some((p) => p.kind === 'image' || p.kind === 'video' || p.kind === 'audio') && (
                <button
                  type="button"
                  onClick={toggleAllViewOnce}
                  aria-pressed={allViewOnceActive}
                  title={tx('عرض مرة واحدة للكل', 'Toggle view-once for all')}
                  className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors ${
                    allViewOnceActive
                      ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                      : 'border-[#DCE2EA] bg-white text-[#475569] hover:border-[#1D63ED]/50 hover:text-[#1D63ED]'
                  }`}
                >
                  <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-current text-[9.5px] font-bold leading-none tabular-nums">
                    1
                  </span>
                  <span className="hidden sm:inline">{tx('مرة واحدة للكل', 'View once')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => clearPendingAll(true)}
                className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#DC2626]"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tx('مسح الكل', 'Clear')}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
            {pendingList.map((item) => {
              const isMedia = item.kind === 'image' || item.kind === 'video';
              const supportsViewOnce = isMedia || item.kind === 'audio';
              const maxBytes = item.kind === 'video' ? MAX_CLIENT_VIDEO_BYTES : MAX_CLIENT_FILE_BYTES;
              const isOverLimit = item.file.size > maxBytes;

              return (
                <div
                  key={item.id}
                  className={`group relative flex h-[76px] w-[76px] shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl border transition-colors ${
                    isOverLimit
                      ? 'border-[#DC2626] bg-[#FFF5F4]'
                      : 'border-[#E2E8F0] bg-[#F8FAFC]'
                  }`}
                >
                  {item.kind === 'image' && item.previewUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingTarget({
                          id: item.id,
                          kind: 'image',
                          file: item.file,
                          previewUrl: item.previewUrl!,
                        })
                      }
                      aria-label={tx('قص وتعديل الصورة', 'Crop & edit image')}
                      className="h-full w-full focus:outline-none"
                    >
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        className="h-full w-full object-cover"
                      />
                    </button>
                  ) : item.kind === 'video' && item.previewUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingTarget({
                          id: item.id,
                          kind: 'video',
                          file: item.file,
                          previewUrl: item.previewUrl!,
                        })
                      }
                      aria-label={tx('قص وتعديل الفيديو', 'Crop & edit video')}
                      className="relative h-full w-full bg-black focus:outline-none"
                    >
                      <video
                        src={item.previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        className="h-full w-full object-cover"
                      />
                      <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25">
                        <VideoIcon className="h-4 w-4 text-white drop-shadow" aria-hidden="true" />
                      </span>
                    </button>
                  ) : (
                    <div className="flex flex-col items-center justify-center px-1.5 text-center">
                      {item.kind === 'audio' ? (
                        <FileAudio className="h-5 w-5 text-[#1D63ED]" aria-hidden="true" />
                      ) : (
                        <FileText className="h-5 w-5 text-[#1D63ED]" aria-hidden="true" />
                      )}
                      <span className="mt-1 max-w-[66px] truncate text-[9.5px] font-medium text-[#334155]">
                        {item.file.name}
                      </span>
                      <span className="text-[9px] text-[#64748B] tabular-nums" dir="ltr">
                        {formatFileSize(item.file.size)}
                      </span>
                    </div>
                  )}

                  {/* Remove Button */}
                  <button
                    type="button"
                    onClick={() => removePendingItem(item.id)}
                    aria-label={tx('إزالة المرفق', 'Remove attachment')}
                    className="absolute end-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0D1117]/75 text-white transition-colors hover:bg-[#DC2626]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>

                  {/* Edit/Crop Badge for Images & Videos */}
                  {isMedia && item.previewUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditingTarget({
                          id: item.id,
                          kind: item.kind as 'image' | 'video',
                          file: item.file,
                          previewUrl: item.previewUrl!,
                        })
                      }
                      title={tx('قص وتعديل', 'Crop & edit')}
                      aria-label={tx('قص وتعديل', 'Crop & edit')}
                      className="absolute start-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#0D1117]/75 text-white transition-colors hover:bg-[#1D63ED]"
                    >
                      <Crop className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}

                  {/* Per-item View-Once toggle */}
                  {supportsViewOnce && (
                    <button
                      type="button"
                      onClick={() => toggleItemViewOnce(item.id)}
                      aria-pressed={item.viewOnce}
                      title={tx('عرض مرة واحدة فقط', 'View once only')}
                      className={`absolute bottom-1 end-1 inline-flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-bold leading-none tabular-nums transition-colors ${
                        item.viewOnce
                          ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                          : 'border-white/70 bg-[#0D1117]/65 text-white hover:bg-[#1D63ED]/90'
                      }`}
                    >
                      1
                    </button>
                  )}

                  {/* Oversize warning indicator */}
                  {isOverLimit && (
                    <span className="pointer-events-none absolute bottom-1 start-1 rounded bg-[#DC2626] px-1 py-px text-[8.5px] font-bold text-white">
                      {tx('كبير', 'Big')}
                    </span>
                  )}
                </div>
              );
            })}

            {/* Add More Button */}
            {pendingList.length < MAX_PENDING_ATTACHMENTS && (
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                title={tx('إضافة صور أخرى', 'Add more photos')}
                aria-label={tx('إضافة مرفقات أخرى', 'Add more attachments')}
                className="flex h-[76px] w-[62px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] transition-colors hover:border-[#1D63ED] hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
              >
                <Plus className="h-4.5 w-4.5" aria-hidden="true" />
                <span className="text-[10px] font-medium">{tx('إضافة', 'Add')}</span>
              </button>
            )}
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
            onClick={() => setVoiceViewOnceSync(!voiceViewOnce)}
            aria-pressed={voiceViewOnce}
            title={tx('الاستماع مرة واحدة فقط', 'Play once only')}
            aria-label={tx('تفعيل الاستماع مرة واحدة للتسجيل الصوتي', 'Toggle view-once voice note')}
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-[12px] font-bold transition-colors ${
              voiceViewOnce
                ? 'border-[#1D63ED] bg-[#1D63ED] text-white'
                : 'border-[#DCE2EA] bg-white text-[#475569] hover:border-[#1D63ED]/50 hover:text-[#1D63ED]'
            }`}
          >
            {voiceViewOnce ? (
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
          className={`flex w-full items-end gap-1.5 rounded-2xl p-1.5 ring-1 transition-shadow duration-150 ${
            recordMode === 'holding'
              ? cancelArmed
                ? 'bg-[#FEE8E6] ring-[#F0B4AE]'
                : 'bg-[#FFF6F5] ring-[#F0D4D1]'
              : 'bg-[#F4F6FA] ring-[#E6EAF0]/80 focus-within:bg-white focus-within:ring-[#1D63ED]/30 focus-within:shadow-[0_6px_20px_-10px_rgba(29,99,237,0.28)]'
          }`}
        >
          {/* + Attachment Popover Trigger */}
          {recordMode === 'idle' && (
            <div className="relative shrink-0" ref={menuContainerRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-label={tx('إرفاق صورة أو فيديو أو ملف أو صوت', 'Attach image, video, file, or audio')}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className={`inline-flex h-9.5 w-9.5 items-center justify-center rounded-xl transition-transform duration-150 active:scale-95 ${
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
                    <span>{tx('صور', 'Photos')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => videoInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <VideoIcon className="h-4 w-4 text-[#7C3AED]" aria-hidden="true" />
                    <span>{tx('فيديو', 'Videos')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <FileText className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('ملفات', 'Files')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => audioInputRef.current?.click()}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-[13.5px] font-medium text-[#0D1117] transition-colors hover:bg-[#F5F7FA]"
                  >
                    <FileAudio className="h-4 w-4 text-[#1D63ED]" aria-hidden="true" />
                    <span>{tx('مستندات صوتية', 'Audio files')}</span>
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

          {/* Dedicated Mic Button */}
          <button
            ref={micButtonRef}
            type="button"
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
            className={`inline-flex h-9.5 w-9.5 shrink-0 touch-none select-none items-center justify-center rounded-xl transition-transform duration-150 ${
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
                className={`flex min-w-0 items-center gap-1 text-[12px] font-medium transition-transform duration-100 ${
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
              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={handleTextChange}
                onKeyDown={handleTextKeyDown}
                onFocus={() => onInputFocus?.()}
                dir="auto"
                enterKeyHint="send"
                placeholder={
                  hasPending
                    ? tx('اكتب تعليقاً اختيارياً...', 'Add an optional caption...')
                    : tx('اكتب رسالة...', 'Type a message...')
                }
                aria-label={
                  hasPending
                    ? tx('اكتب تعليقاً اختيارياً', 'Add an optional caption')
                    : tx('اكتب رسالة', 'Type a message')
                }
                maxLength={hasPending ? 500 : 1000}
                className="max-h-[120px] min-h-[38px] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2 py-2 text-[16px] leading-[1.4] text-[#0D1117] placeholder:text-[#7A8699] focus:outline-none sm:text-[13.5px]"
              />

              <button
                type="submit"
                aria-label={tx('إرسال', 'Send')}
                disabled={(!draft.trim() && !hasPending) || (sending && !hasPending)}
                className="inline-flex h-9.5 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-3.5 text-[13px] font-medium text-white shadow-[0_2px_8px_-3px_rgba(29,99,237,0.45)] transition-transform duration-100 hover:bg-[#1652C9] active:scale-95 disabled:bg-[#DCE3ED] disabled:text-[#7D8896] disabled:shadow-none"
              >
                <SendHorizontal className={`h-4 w-4 ${isEn ? '' : 'scale-x-[-1]'}`} aria-hidden="true" />
                <span className="hidden sm:inline">
                  {hasPending && pendingList.length > 1
                    ? tx(`إرسال (${pendingList.length})`, `Send (${pendingList.length})`)
                    : tx('إرسال', 'Send')}
                </span>
              </button>
            </>
          )}
        </form>
      )}

      {/* Image & Video Crop/Edit Studio Modal */}
      <MediaEditorModal
        target={editingTarget}
        onClose={() => setEditingTarget(null)}
        onSave={handleApplyMediaEdit}
      />
    </div>
  );
}

export const ChatComposer = memo(ChatComposerImpl);
