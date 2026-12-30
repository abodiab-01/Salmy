import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crop,
  FlipHorizontal2,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { formatDuration, formatFileSize } from './MessageAttachment';
import { useLanguage } from '../lib/i18n';

const MAX_OUTPUT_IMAGE_BYTES = 3.9 * 1024 * 1024;
const MAX_OUTPUT_VIDEO_BYTES = 5.9 * 1024 * 1024;
const MAX_EXPORT_IMAGE_DIM = 1600;
const MAX_EXPORT_VIDEO_DIM = 960;

type AspectPresetId = 'original' | '1:1' | '4:5' | '16:9' | '9:16';
type FilterPresetId = 'none' | 'vivid' | 'warm' | 'cool' | 'mono';
type EditorTool = 'crop' | 'adjust';

interface CropBox {
  /** Normalized coordinates [0..1] relative to the rotated/displayed media box */
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FilterPreset {
  id: FilterPresetId;
  ar: string;
  en: string;
  brightness: number;
  contrast: number;
  saturate: number;
  sepia: number;
  hueRotate: number;
}

const FILTER_PRESETS: ReadonlyArray<FilterPreset> = [
  { id: 'none', ar: 'أصلي', en: 'Original', brightness: 100, contrast: 100, saturate: 100, sepia: 0, hueRotate: 0 },
  { id: 'vivid', ar: 'زاهي', en: 'Vivid', brightness: 105, contrast: 112, saturate: 132, sepia: 0, hueRotate: 0 },
  { id: 'warm', ar: 'دافئ', en: 'Warm', brightness: 104, contrast: 105, saturate: 115, sepia: 22, hueRotate: -6 },
  { id: 'cool', ar: 'بارد', en: 'Cool', brightness: 102, contrast: 106, saturate: 96, sepia: 0, hueRotate: 12 },
  { id: 'mono', ar: 'أبيض وأسود', en: 'B&W', brightness: 103, contrast: 118, saturate: 0, sepia: 0, hueRotate: 0 },
];

const ASPECT_PRESETS: ReadonlyArray<{ id: AspectPresetId; ar: string; en: string; ratio: number | null }> = [
  { id: 'original', ar: 'أصلي', en: 'Original', ratio: null },
  { id: '1:1', ar: '1:1', en: '1:1', ratio: 1 },
  { id: '4:5', ar: '4:5', en: '4:5', ratio: 4 / 5 },
  { id: '16:9', ar: '16:9', en: '16:9', ratio: 16 / 9 },
  { id: '9:16', ar: '9:16', en: '9:16', ratio: 9 / 16 },
];

export interface MediaEditorTarget {
  id: string;
  kind: 'image' | 'video';
  file: File;
  previewUrl: string;
}

interface MediaEditorModalProps {
  target: MediaEditorTarget | null;
  onClose: () => void;
  onSave: (id: string, editedFile: File, durationSec?: number) => void;
}

function buildCssFilter(
  presetId: FilterPresetId,
  brightnessDelta: number,
  contrastDelta: number
): string {
  const preset = FILTER_PRESETS.find((p) => p.id === presetId) ?? FILTER_PRESETS[0];
  const brightness = Math.max(40, Math.min(180, preset.brightness + brightnessDelta));
  const contrast = Math.max(40, Math.min(180, preset.contrast + contrastDelta));
  const parts: string[] = [];
  if (brightness !== 100) parts.push(`brightness(${brightness}%)`);
  if (contrast !== 100) parts.push(`contrast(${contrast}%)`);
  if (preset.saturate !== 100) parts.push(`saturate(${preset.saturate}%)`);
  if (preset.sepia > 0) parts.push(`sepia(${preset.sepia}%)`);
  if (preset.hueRotate !== 0) parts.push(`hue-rotate(${preset.hueRotate}deg)`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function computeCenteredCropForAspect(mediaRatio: number, targetRatio: number | null): CropBox {
  if (!targetRatio || !Number.isFinite(mediaRatio) || mediaRatio <= 0) {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  if (mediaRatio > targetRatio) {
    const w = Math.min(1, targetRatio / mediaRatio);
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = Math.min(1, mediaRatio / targetRatio);
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

function clampCropBox(box: CropBox): CropBox {
  const minSize = 0.14;
  const w = Math.min(1, Math.max(minSize, box.w));
  const h = Math.min(1, Math.max(minSize, box.h));
  const x = Math.min(1 - w, Math.max(0, box.x));
  const y = Math.min(1 - h, Math.max(0, box.y));
  return { x, y, w, h };
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));
}

function replaceFileExt(fileName: string, nextExt: string): string {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  return `${base}.${nextExt}`;
}

function pickVideoRecorderMime(): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') return { mimeType: 'video/webm', ext: 'webm' };
  const candidates = [
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
    { mimeType: 'video/mp4', ext: 'mp4' },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: '', ext: 'webm' };
}

export function MediaEditorModal({ target, onClose, onSave }: MediaEditorModalProps) {
  const { tx } = useLanguage();
  const [tool, setTool] = useState<EditorTool>('crop');
  const [aspect, setAspect] = useState<AspectPresetId>('original');
  const [crop, setCrop] = useState<CropBox>({ x: 0, y: 0, w: 1, h: 1 });
  const [rotation, setRotation] = useState<number>(0); // 0 | 90 | 180 | 270
  const [flipX, setFlipX] = useState<boolean>(false);
  const [filterId, setFilterId] = useState<FilterPresetId>('none');
  const [brightnessDelta, setBrightnessDelta] = useState<number>(0);
  const [contrastDelta, setContrastDelta] = useState<number>(0);

  // Media natural dimensions
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [saving, setSaving] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [error, setError] = useState('');

  // Video specific state
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [muteVideo, setMuteVideo] = useState(false);
  const cancelVideoExportRef = useRef(false);

  // Loaded HTMLImageElement for instant image export
  const imageElRef = useRef<HTMLImageElement | null>(null);
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se';
    pointerId: number;
    startX: number;
    startY: number;
    origin: CropBox;
    boxWidth: number;
    boxHeight: number;
  } | null>(null);

  // Reset editor whenever a new target opens
  useEffect(() => {
    if (!target) {
      cancelVideoExportRef.current = true;
      return;
    }
    cancelVideoExportRef.current = false;
    setTool('crop');
    setAspect('original');
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    setRotation(0);
    setFlipX(false);
    setFilterId('none');
    setBrightnessDelta(0);
    setContrastDelta(0);
    setNaturalSize({ w: 0, h: 0 });
    setSaving(false);
    setExportProgress(0);
    setError('');
    setVideoDuration(0);
    setTrimStart(0);
    setTrimEnd(0);
    setVideoPlaying(false);
    setVideoCurrentTime(0);
    setMuteVideo(false);
    imageElRef.current = null;

    if (target.kind === 'image') {
      const img = new Image();
      img.onload = () => {
        imageElRef.current = img;
        setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
      };
      img.onerror = () => {
        setError(tx('تعذر تحميل الصورة للتعديل.', 'Could not load image for editing.'));
      };
      img.src = target.previewUrl;
    }
  }, [target, tx]);

  // Close on Escape
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, saving, onClose]);

  const effectiveRatio = useMemo(() => {
    if (naturalSize.w <= 0 || naturalSize.h <= 0) return 1;
    const rotated = rotation % 180 !== 0;
    return rotated ? naturalSize.h / naturalSize.w : naturalSize.w / naturalSize.h;
  }, [naturalSize, rotation]);

  const cssFilter = useMemo(
    () => buildCssFilter(filterId, brightnessDelta, contrastDelta),
    [filterId, brightnessDelta, contrastDelta]
  );

  const handleSelectAspect = (presetId: AspectPresetId) => {
    setAspect(presetId);
    const preset = ASPECT_PRESETS.find((p) => p.id === presetId);
    setCrop(computeCenteredCropForAspect(effectiveRatio, preset?.ratio ?? null));
  };

  const handleRotate = () => {
    const nextRot = (rotation + 90) % 360;
    setRotation(nextRot);
    const rotated = nextRot % 180 !== 0;
    const nextRatio =
      naturalSize.w > 0 && naturalSize.h > 0
        ? rotated
          ? naturalSize.h / naturalSize.w
          : naturalSize.w / naturalSize.h
        : 1;
    const preset = ASPECT_PRESETS.find((p) => p.id === aspect);
    setCrop(computeCenteredCropForAspect(nextRatio, preset?.ratio ?? null));
  };

  const handleResetAll = () => {
    setAspect('original');
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    setRotation(0);
    setFlipX(false);
    setFilterId('none');
    setBrightnessDelta(0);
    setContrastDelta(0);
    setMuteVideo(false);
    if (videoDuration > 0) {
      setTrimStart(0);
      setTrimEnd(videoDuration);
    }
    setError('');
  };

  const startCropDrag = (
    e: React.PointerEvent<HTMLElement>,
    mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'
  ) => {
    if (!stageBoxRef.current) return;
    e.stopPropagation();
    const rect = stageBoxRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic capture error
    }
    dragRef.current = {
      mode,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origin: crop,
      boxWidth: rect.width,
      boxHeight: rect.height,
    };
  };

  const moveCropDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = (e.clientX - drag.startX) / drag.boxWidth;
    const dy = (e.clientY - drag.startY) / drag.boxHeight;
    const o = drag.origin;

    if (drag.mode === 'move') {
      setCrop(clampCropBox({ x: o.x + dx, y: o.y + dy, w: o.w, h: o.h }));
      return;
    }

    const minSize = 0.14;
    let x = o.x;
    let y = o.y;
    let w = o.w;
    let h = o.h;

    if (drag.mode === 'nw' || drag.mode === 'sw') {
      const nextX = Math.max(0, Math.min(o.x + o.w - minSize, o.x + dx));
      w = o.x + o.w - nextX;
      x = nextX;
    } else {
      w = Math.max(minSize, Math.min(1 - o.x, o.w + dx));
    }

    if (drag.mode === 'nw' || drag.mode === 'ne') {
      const nextY = Math.max(0, Math.min(o.y + o.h - minSize, o.y + dy));
      h = o.y + o.h - nextY;
      y = nextY;
    } else {
      h = Math.max(minSize, Math.min(1 - o.y, o.h + dy));
    }

    setAspect('original');
    setCrop(clampCropBox({ x, y, w, h }));
  };

  const endCropDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  };

  const hasImageEdits = useMemo(() => {
    return (
      rotation !== 0 ||
      flipX ||
      filterId !== 'none' ||
      brightnessDelta !== 0 ||
      contrastDelta !== 0 ||
      crop.x > 0.005 ||
      crop.y > 0.005 ||
      crop.w < 0.995 ||
      crop.h < 0.995
    );
  }, [rotation, flipX, filterId, brightnessDelta, contrastDelta, crop]);

  const hasVideoEdits = useMemo(() => {
    const trimmed = videoDuration > 0 && (trimStart > 0.08 || trimEnd < videoDuration - 0.08);
    return trimmed || muteVideo || hasImageEdits;
  }, [videoDuration, trimStart, trimEnd, muteVideo, hasImageEdits]);

  const handleTogglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      if (el.currentTime < trimStart || el.currentTime >= trimEnd - 0.05) {
        el.currentTime = trimStart;
      }
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [trimStart, trimEnd]);

  const exportEditedImage = async (): Promise<File> => {
    if (!target) throw new Error('No target');
    const img = imageElRef.current;
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      throw new Error(tx('الصورة غير جاهزة بعد.', 'Image is not ready yet.'));
    }

    if (!hasImageEdits && target.file.size <= MAX_OUTPUT_IMAGE_BYTES) {
      return target.file;
    }

    // 1. Render full rotated + flipped + filtered image
    const swap = rotation % 180 !== 0;
    const baseW = swap ? img.naturalHeight : img.naturalWidth;
    const baseH = swap ? img.naturalWidth : img.naturalHeight;

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = baseW;
    fullCanvas.height = baseH;
    const fctx = fullCanvas.getContext('2d');
    if (!fctx) throw new Error('Canvas unavailable');

    fctx.imageSmoothingEnabled = true;
    fctx.imageSmoothingQuality = 'high';
    fctx.filter = cssFilter;
    fctx.save();
    fctx.translate(baseW / 2, baseH / 2);
    fctx.rotate((rotation * Math.PI) / 180);
    fctx.scale(flipX ? -1 : 1, 1);
    fctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
    fctx.restore();

    // 2. Crop rectangle + cap max output dimensions
    const sx = Math.round(crop.x * baseW);
    const sy = Math.round(crop.y * baseH);
    const sw = Math.max(1, Math.round(crop.w * baseW));
    const sh = Math.max(1, Math.round(crop.h * baseH));

    const scale = Math.min(1, MAX_EXPORT_IMAGE_DIM / Math.max(sw, sh));
    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const octx = outCanvas.getContext('2d');
    if (!octx) throw new Error('Canvas unavailable');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.fillStyle = '#FFFFFF';
    octx.fillRect(0, 0, outW, outH);
    octx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

    // 3. Compress cleanly under server limit
    const preferredOrder: ReadonlyArray<{ mime: string; ext: string }> = [
      { mime: 'image/webp', ext: 'webp' },
      { mime: 'image/jpeg', ext: 'jpg' },
    ];
    const qualities = [0.88, 0.78, 0.66, 0.54];
    let bestBlob: Blob | null = null;
    let bestExt = 'jpg';
    let bestMime = 'image/jpeg';

    for (const candidateType of preferredOrder) {
      for (const q of qualities) {
        const blob = await canvasToBlob(outCanvas, candidateType.mime, q);
        if (!blob) break;
        if (candidateType.mime === 'image/webp' && blob.type !== 'image/webp') break;
        bestBlob = blob;
        bestExt = candidateType.ext;
        bestMime = candidateType.mime;
        if (blob.size <= MAX_OUTPUT_IMAGE_BYTES) break;
      }
      if (bestBlob && bestBlob.size <= MAX_OUTPUT_IMAGE_BYTES) break;
    }

    if (!bestBlob) throw new Error(tx('تعذر حفظ الصورة المعدّلة.', 'Failed to export edited image.'));
    return new File([bestBlob], replaceFileExt(target.file.name, bestExt), { type: bestMime });
  };

  const exportEditedVideo = async (): Promise<{ file: File; durationSec: number }> => {
    if (!target) throw new Error('No target');
    const selectedDuration = Math.max(0.4, trimEnd - trimStart);

    if (!hasVideoEdits && target.file.size <= MAX_OUTPUT_VIDEO_BYTES) {
      return { file: target.file, durationSec: Math.max(1, Math.round(videoDuration || selectedDuration)) };
    }

    const srcVideo = document.createElement('video');
    srcVideo.src = target.previewUrl;
    srcVideo.playsInline = true;
    srcVideo.preload = 'auto';
    srcVideo.muted = muteVideo;

    await new Promise<void>((resolve, reject) => {
      const onLoaded = () => resolve();
      const onErr = () => reject(new Error(tx('تعذر قراءة الفيديو للمعالجة.', 'Could not read video for processing.')));
      srcVideo.addEventListener('loadedmetadata', onLoaded, { once: true });
      srcVideo.addEventListener('error', onErr, { once: true });
    });

    const vw = srcVideo.videoWidth;
    const vh = srcVideo.videoHeight;
    if (!vw || !vh) {
      throw new Error(tx('أبعاد الفيديو غير صالحة.', 'Invalid video dimensions.'));
    }

    const swap = rotation % 180 !== 0;
    const baseW = swap ? vh : vw;
    const baseH = swap ? vw : vh;

    const sx = Math.round(crop.x * baseW);
    const sy = Math.round(crop.y * baseH);
    const sw = Math.max(2, Math.round(crop.w * baseW));
    const sh = Math.max(2, Math.round(crop.h * baseH));

    const scale = Math.min(1, MAX_EXPORT_VIDEO_DIM / Math.max(sw, sh));
    const outW = Math.max(2, Math.round((sw * scale) / 2) * 2);
    const outH = Math.max(2, Math.round((sh * scale) / 2) * 2);

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      throw new Error(
        tx(
          'متصفحك لا يدعم تعديل الفيديو مباشرة. يمكنك إرسال الفيديو الأصلي كما هو.',
          'Your browser does not support direct video editing. You can send the original video.'
        )
      );
    }

    // Offscreen full rotated canvas so crop stays exact
    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = baseW;
    rotCanvas.height = baseH;
    const rctx = rotCanvas.getContext('2d');
    if (!rctx) throw new Error('Canvas unavailable');

    const canvasStream = canvas.captureStream(30);
    const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

    // Preserve audio track if not muted and browser allows captureStream
    let audioElStream: MediaStream | null = null;
    if (!muteVideo) {
      const cap = (srcVideo as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream });
      try {
        audioElStream = cap.captureStream?.() ?? cap.mozCaptureStream?.() ?? null;
        const audioTracks = audioElStream?.getAudioTracks() ?? [];
        if (audioTracks.length > 0) {
          combinedTracks.push(audioTracks[0]);
        }
      } catch {
        audioElStream = null;
      }
    }

    const combinedStream = new MediaStream(combinedTracks);
    const { mimeType, ext } = pickVideoRecorderMime();
    // Calculate safe video bitrate so output reliably stays under 6 MB
    const targetBitsTotal = Math.floor((MAX_OUTPUT_VIDEO_BYTES * 0.88 * 8) / selectedDuration);
    const videoBitsPerSecond = Math.max(300_000, Math.min(1_800_000, targetBitsTotal - 96_000));

    const recorder = new MediaRecorder(
      combinedStream,
      mimeType
        ? { mimeType, videoBitsPerSecond, audioBitsPerSecond: 96_000 }
        : { videoBitsPerSecond }
    );

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const stopPromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        const finalType = recorder.mimeType || mimeType || 'video/webm';
        resolve(new Blob(chunks, { type: finalType.split(';')[0] }));
      };
      recorder.onerror = () => reject(new Error(tx('تعذر ترميز الفيديو المعدّل.', 'Failed to encode edited video.')));
    });

    // Seek to trimStart
    await new Promise<void>((resolve) => {
      if (Math.abs(srcVideo.currentTime - trimStart) < 0.05) {
        resolve();
        return;
      }
      srcVideo.addEventListener('seeked', () => resolve(), { once: true });
      srcVideo.currentTime = trimStart;
    });

    let rafId = 0;
    const drawFrame = () => {
      if (cancelVideoExportRef.current) {
        srcVideo.pause();
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      rctx.save();
      rctx.clearRect(0, 0, baseW, baseH);
      rctx.filter = cssFilter;
      rctx.translate(baseW / 2, baseH / 2);
      rctx.rotate((rotation * Math.PI) / 180);
      rctx.scale(flipX ? -1 : 1, 1);
      rctx.drawImage(srcVideo, -vw / 2, -vh / 2, vw, vh);
      rctx.restore();

      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

      const elapsed = Math.max(0, srcVideo.currentTime - trimStart);
      setExportProgress(Math.min(99, Math.round((elapsed / selectedDuration) * 100)));

      if (srcVideo.currentTime >= trimEnd || srcVideo.ended) {
        srcVideo.pause();
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      rafId = window.requestAnimationFrame(drawFrame);
    };

    // Draw initial frame before starting
    rctx.save();
    rctx.filter = cssFilter;
    rctx.translate(baseW / 2, baseH / 2);
    rctx.rotate((rotation * Math.PI) / 180);
    rctx.scale(flipX ? -1 : 1, 1);
    rctx.drawImage(srcVideo, -vw / 2, -vh / 2, vw, vh);
    rctx.restore();
    ctx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

    // Keep element muted during processing ONLY if user asked for mute (or audioElStream unavailable)
    srcVideo.volume = muteVideo ? 0 : 1;
    srcVideo.muted = muteVideo;

    recorder.start(200);
    await srcVideo.play();
    rafId = window.requestAnimationFrame(drawFrame);

    const outBlob = await stopPromise;
    window.cancelAnimationFrame(rafId);
    for (const track of canvasStream.getTracks()) track.stop();
    if (audioElStream) {
      for (const track of audioElStream.getTracks()) track.stop();
    }
    srcVideo.src = '';

    if (cancelVideoExportRef.current) {
      throw new Error(tx('تم إلغاء التعديل.', 'Editing cancelled.'));
    }
    if (outBlob.size === 0) {
      throw new Error(tx('فشل إنتاج الفيديو المعدّل.', 'Edited video output is empty.'));
    }
    if (outBlob.size > MAX_OUTPUT_VIDEO_BYTES) {
      throw new Error(
        tx(
          'حجم الفيديو المعدّل تجاوز 6 ميجابايت. جرّب تقصير المدة أو قص الإطار.',
          'Edited video exceeds 6 MB. Try trimming it shorter or cropping tighter.'
        )
      );
    }

    const baseType = outBlob.type || (ext === 'mp4' ? 'video/mp4' : 'video/webm');
    return {
      file: new File([outBlob], replaceFileExt(target.file.name, ext), { type: baseType }),
      durationSec: Math.max(1, Math.round(selectedDuration)),
    };
  };

  const handleSave = async () => {
    if (!target || saving) return;
    setError('');
    setSaving(true);
    setExportProgress(0);
    cancelVideoExportRef.current = false;

    try {
      if (target.kind === 'image') {
        const edited = await exportEditedImage();
        onSave(target.id, edited);
      } else {
        const { file, durationSec } = await exportEditedVideo();
        onSave(target.id, file, durationSec);
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : tx('تعذر تطبيق التعديلات.', 'Could not apply edits.')
      );
    } finally {
      setSaving(false);
      setExportProgress(0);
    }
  };

  if (!target) return null;

  const isVideo = target.kind === 'video';
  const trimmedDuration = isVideo ? Math.max(0, trimEnd - trimStart) : 0;
  const displayAspectStyle =
    naturalSize.w > 0 && naturalSize.h > 0
      ? { aspectRatio: `${effectiveRatio}` }
      : undefined;

  return (
    <div
      className="fixed inset-0 z-[85] flex flex-col bg-[#06090F] text-white"
      role="dialog"
      aria-modal="true"
      aria-label={isVideo ? tx('قص وتعديل الفيديو', 'Crop & edit video') : tx('قص وتعديل الصورة', 'Crop & edit image')}
    >
      {/* Top Bar */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-[#0B101B] px-3 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              cancelVideoExportRef.current = true;
              onClose();
            }}
            aria-label={tx('إغلاق المحرر', 'Close editor')}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white transition-colors hover:bg-white/18 disabled:opacity-40"
          >
            <X className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-bold">
              {isVideo ? tx('قص وتعديل الفيديو', 'Crop & edit video') : tx('قص وتعديل الصورة', 'Crop & edit image')}
            </h2>
            <p className="truncate text-[11px] text-white/55 tabular-nums" dir="ltr">
              {formatFileSize(target.file.size)}
              {isVideo && videoDuration > 0 && ` · ${formatDuration(trimmedDuration)} / ${formatDuration(videoDuration)}`}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={handleResetAll}
            title={tx('إعادة ضبط', 'Reset')}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-[12px] font-medium text-white/85 transition-colors hover:bg-white/12 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{tx('إعادة', 'Reset')}</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span className="tabular-nums">
                  {isVideo && exportProgress > 0
                    ? `${exportProgress}%`
                    : tx('جاري التطبيق...', 'Applying...')}
                </span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>{tx('تطبيق', 'Apply')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Main Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4 sm:p-6">
        <div
          ref={stageBoxRef}
          style={displayAspectStyle}
          className="relative max-h-full max-w-full select-none overflow-hidden rounded-lg bg-black shadow-2xl touch-none"
        >
          {isVideo ? (
            <video
              ref={videoRef}
              src={target.previewUrl}
              playsInline
              muted={muteVideo}
              preload="metadata"
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                setNaturalSize({ w: v.videoWidth, h: v.videoHeight });
                const dur = Number.isFinite(v.duration) ? v.duration : 0;
                setVideoDuration(dur);
                setTrimStart(0);
                setTrimEnd(dur);
              }}
              onPlay={() => setVideoPlaying(true)}
              onPause={() => setVideoPlaying(false)}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                setVideoCurrentTime(v.currentTime);
                if (trimEnd > 0 && v.currentTime >= trimEnd) {
                  v.currentTime = trimStart;
                  if (!v.paused) void v.play().catch(() => {});
                }
              }}
              onClick={handleTogglePlay}
              style={{
                filter: cssFilter,
                transform: `rotate(${rotation}deg) scaleX(${flipX ? -1 : 1})`,
              }}
              className="block h-full max-h-[54vh] w-full max-w-[92vw] cursor-pointer object-contain"
            />
          ) : (
            <img
              src={target.previewUrl}
              alt={target.file.name}
              draggable={false}
              style={{
                filter: cssFilter,
                transform: `rotate(${rotation}deg) scaleX(${flipX ? -1 : 1})`,
              }}
              className="block h-full max-h-[54vh] w-full max-w-[92vw] object-contain"
            />
          )}

          {/* Interactive Crop Overlay */}
          {naturalSize.w > 0 && (
            <div
              onPointerDown={(e) => startCropDrag(e, 'move')}
              onPointerMove={moveCropDrag}
              onPointerUp={endCropDrag}
              onPointerCancel={endCropDrag}
              style={{
                left: `${crop.x * 100}%`,
                top: `${crop.y * 100}%`,
                width: `${crop.w * 100}%`,
                height: `${crop.h * 100}%`,
              }}
              className="absolute cursor-move border-2 border-white shadow-[0_0_0_9999px_rgba(6,9,15,0.58)]"
            >
              {/* Rule of thirds guides */}
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-35" aria-hidden="true">
                {Array.from({ length: 9 }).map((_, idx) => (
                  <span key={idx} className="border border-white/40" />
                ))}
              </div>

              {/* 4 Corner Handles */}
              {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => {
                const posClass =
                  corner === 'nw'
                    ? '-top-2 -left-2 cursor-nwse-resize border-t-4 border-l-4 rounded-tl-md'
                    : corner === 'ne'
                      ? '-top-2 -right-2 cursor-nesw-resize border-t-4 border-r-4 rounded-tr-md'
                      : corner === 'sw'
                        ? '-bottom-2 -left-2 cursor-nesw-resize border-b-4 border-l-4 rounded-bl-md'
                        : '-bottom-2 -right-2 cursor-nwse-resize border-b-4 border-r-4 rounded-br-md';
                return (
                  <span
                    key={corner}
                    onPointerDown={(e) => startCropDrag(e, corner)}
                    onPointerMove={moveCropDrag}
                    onPointerUp={endCropDrag}
                    onPointerCancel={endCropDrag}
                    className={`absolute h-5 w-5 border-white ${posClass}`}
                    aria-hidden="true"
                  />
                );
              })}
            </div>
          )}

          {/* Video Play/Pause floating chip */}
          {isVideo && (
            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={videoPlaying ? tx('إيقاف مؤقت', 'Pause') : tx('تشغيل', 'Play')}
              className="absolute bottom-2.5 end-2.5 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white backdrop-blur-sm transition-transform hover:bg-black/80 active:scale-95"
            >
              {videoPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 translate-x-[1px] fill-current" />}
            </button>
          )}
        </div>

        {/* Saving overlay for video re-encoding */}
        {saving && isVideo && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#06090F]/80 backdrop-blur-xs">
            <Loader2 className="h-8 w-8 animate-spin text-[#60A5FA]" aria-hidden="true" />
            <p className="text-[13.5px] font-semibold">
              {tx('جاري معالجة الفيديو وقصّه...', 'Processing & trimming video...')}
            </p>
            <div className="h-1.5 w-52 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-[#3B82F6] transition-all duration-150"
                style={{ width: `${Math.max(4, exportProgress)}%` }}
              />
            </div>
            <span className="text-[12px] text-white/70 tabular-nums">{exportProgress}%</span>
          </div>
        )}
      </div>

      {error && (
        <div className="mx-auto mb-2 max-w-[560px] rounded-xl border border-[#EF4444]/40 bg-[#7F1D1D]/45 px-3.5 py-2 text-center text-[12px] font-medium text-[#FCA5A5]" role="alert">
          {error}
        </div>
      )}

      {/* Bottom Controls Dock */}
      <div className="shrink-0 border-t border-white/10 bg-[#0B101B] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-5">
        <div className="mx-auto w-full max-w-[680px] space-y-3">
          {/* Video Trim Controls (always handy for videos) */}
          {isVideo && videoDuration > 0 && (
            <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5">
              <div className="flex items-center justify-between text-[11.5px] text-white/75">
                <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                  <Scissors className="h-3.5 w-3.5 text-[#60A5FA]" aria-hidden="true" />
                  <span>{tx('قص المدة', 'Trim')}</span>
                </span>
                <span className="tabular-nums" dir="ltr">
                  {formatDuration(trimStart)} → {formatDuration(trimEnd)} ({formatDuration(trimmedDuration)})
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3" dir="ltr">
                <label className="flex items-center gap-2 text-[11px] text-white/60">
                  <span>{tx('بداية', 'Start')}</span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.1, trimEnd - 0.5)}
                    step={0.1}
                    value={trimStart}
                    onChange={(e) => {
                      const next = Math.min(Number(e.target.value), trimEnd - 0.5);
                      setTrimStart(Math.max(0, next));
                      if (videoRef.current) videoRef.current.currentTime = next;
                    }}
                    className="h-1.5 flex-1 cursor-pointer accent-[#3B82F6]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[11px] text-white/60">
                  <span>{tx('نهاية', 'End')}</span>
                  <input
                    type="range"
                    min={Math.min(videoDuration, trimStart + 0.5)}
                    max={videoDuration}
                    step={0.1}
                    value={trimEnd}
                    onChange={(e) => {
                      const next = Math.max(Number(e.target.value), trimStart + 0.5);
                      setTrimEnd(Math.min(videoDuration, next));
                      if (videoRef.current) videoRef.current.currentTime = next;
                    }}
                    className="h-1.5 flex-1 cursor-pointer accent-[#3B82F6]"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-white/45 tabular-nums" dir="ltr">
                <span>{formatDuration(videoCurrentTime)}</span>
                <button
                  type="button"
                  onClick={() => setMuteVideo((prev) => !prev)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    muteVideo
                      ? 'bg-[#DC2626]/25 text-[#FCA5A5]'
                      : 'bg-white/10 text-white/80 hover:bg-white/18'
                  }`}
                >
                  {muteVideo ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                  <span>{muteVideo ? tx('بدون صوت', 'Muted') : tx('الصوت مفعّل', 'Audio on')}</span>
                </button>
              </div>
            </div>
          )}

          {/* Tool Switcher Tabs */}
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setTool('crop')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition-colors ${
                tool === 'crop'
                  ? 'bg-white text-[#06090F]'
                  : 'bg-white/8 text-white/75 hover:bg-white/15'
              }`}
            >
              <Crop className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tx('قص وتدوير', 'Crop & rotate')}</span>
            </button>
            <button
              type="button"
              onClick={() => setTool('adjust')}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition-colors ${
                tool === 'adjust'
                  ? 'bg-white text-[#06090F]'
                  : 'bg-white/8 text-white/75 hover:bg-white/15'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tx('الألوان والفلاتر', 'Adjust & filters')}</span>
            </button>
          </div>

          {tool === 'crop' ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {ASPECT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectAspect(preset.id)}
                    className={`h-8 shrink-0 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors ${
                      aspect === preset.id
                        ? 'border-[#3B82F6] bg-[#1D63ED]/25 text-[#93C5FD]'
                        : 'border-white/12 bg-white/5 text-white/75 hover:bg-white/12'
                    }`}
                  >
                    {tx(preset.ar, preset.en)}
                  </button>
                ))}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleRotate}
                  title={tx('تدوير 90°', 'Rotate 90°')}
                  aria-label={tx('تدوير 90 درجة', 'Rotate 90 degrees')}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/12 bg-white/5 text-white/85 hover:bg-white/15"
                >
                  <RotateCw className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setFlipX((prev) => !prev)}
                  title={tx('قلب أفقي', 'Flip horizontal')}
                  aria-label={tx('قلب أفقي', 'Flip horizontal')}
                  aria-pressed={flipX}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                    flipX
                      ? 'border-[#3B82F6] bg-[#1D63ED]/25 text-[#93C5FD]'
                      : 'border-white/12 bg-white/5 text-white/85 hover:bg-white/15'
                  }`}
                >
                  <FlipHorizontal2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {FILTER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setFilterId(preset.id)}
                    className={`h-8 shrink-0 rounded-lg border px-3 text-[11.5px] font-semibold transition-colors ${
                      filterId === preset.id
                        ? 'border-[#3B82F6] bg-[#1D63ED]/25 text-[#93C5FD]'
                        : 'border-white/12 bg-white/5 text-white/75 hover:bg-white/12'
                    }`}
                  >
                    {tx(preset.ar, preset.en)}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3" dir="ltr">
                <label className="flex items-center gap-2 text-[11px] text-white/70">
                  <span className="w-14 shrink-0">{tx('السطوع', 'Bright')}</span>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    step={2}
                    value={brightnessDelta}
                    onChange={(e) => setBrightnessDelta(Number(e.target.value))}
                    className="h-1.5 flex-1 cursor-pointer accent-[#3B82F6]"
                  />
                </label>
                <label className="flex items-center gap-2 text-[11px] text-white/70">
                  <span className="w-14 shrink-0">{tx('التباين', 'Contrast')}</span>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    step={2}
                    value={contrastDelta}
                    onChange={(e) => setContrastDelta(Number(e.target.value))}
                    className="h-1.5 flex-1 cursor-pointer accent-[#3B82F6]"
                  />
                </label>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
