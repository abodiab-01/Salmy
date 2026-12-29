import path from 'node:path';

export type AttachmentKind = 'image' | 'file' | 'audio' | 'video';

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB
export const MAX_VIDEO_BYTES = 6 * 1024 * 1024; // 6 MB
export const MAX_AUDIO_DURATION_SEC = 3600;

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const VIDEO_MIME_ALIASES = new Map<string, string>([
  ['video/mp4', 'video/mp4'],
  ['video/x-m4v', 'video/mp4'],
  ['video/webm', 'video/webm'],
  ['video/quicktime', 'video/quicktime'],
]);

const AUDIO_MIME_ALIASES = new Map<string, string>([
  ['audio/webm', 'audio/webm'],
  ['audio/ogg', 'audio/ogg'],
  ['audio/mpeg', 'audio/mpeg'],
  ['audio/mp3', 'audio/mpeg'],
  ['audio/mp4', 'audio/mp4'],
  ['audio/x-m4a', 'audio/mp4'],
  ['audio/m4a', 'audio/mp4'],
  ['audio/aac', 'audio/aac'],
  ['audio/wav', 'audio/wav'],
  ['audio/x-wav', 'audio/wav'],
  ['audio/wave', 'audio/wav'],
]);

const FILE_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/x-zip-compressed',
]);

const EXT_TO_FILE_MIME = new Map<string, string>([
  ['.pdf', 'application/pdf'],
  ['.txt', 'text/plain'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.zip', 'application/zip'],
]);

const EXT_TO_AUDIO_MIME = new Map<string, string>([
  ['.webm', 'audio/webm'],
  ['.ogg', 'audio/ogg'],
  ['.opus', 'audio/ogg'],
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'audio/mp4'],
  ['.aac', 'audio/aac'],
  ['.wav', 'audio/wav'],
]);

const EXT_TO_IMAGE_MIME = new Map<string, string>([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

const EXT_TO_VIDEO_MIME = new Map<string, string>([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
]);

export function sanitizeFileName(rawName: string, kind: AttachmentKind): string {
  const base = path.basename(String(rawName ?? '')).replace(/[\u0000-\u001f\u007f"\\/:*?<>|]/g, '_').trim();
  if (!base) {
    return kind === 'image'
      ? 'image'
      : kind === 'audio'
        ? 'voice-note.webm'
        : kind === 'video'
          ? 'video.mp4'
          : 'file';
  }
  return base.slice(0, 120);
}

export function normalizeBaseMime(rawMime: string): string {
  return String(rawMime ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

export function buildSafeContentDisposition(fileName: string, inline: boolean): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'download';
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  const type = inline ? 'inline' : 'attachment';
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buf[offset + i] !== bytes[i]) return false;
  }
  return true;
}

function hasValidImageMagic(buf: Buffer, mime: string): boolean {
  if (mime === 'image/jpeg') {
    return startsWith(buf, [0xff, 0xd8, 0xff]);
  }
  if (mime === 'image/png') {
    return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  if (mime === 'image/gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (mime === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function hasValidAudioMagic(buf: Buffer, mime: string): boolean {
  if (buf.length < 4) return false;
  if (mime === 'audio/wav') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WAVE'
    );
  }
  if (mime === 'audio/ogg') {
    return buf.subarray(0, 4).toString('ascii') === 'OggS';
  }
  if (mime === 'audio/webm') {
    return startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3]);
  }
  if (mime === 'audio/mpeg') {
    return (
      buf.subarray(0, 3).toString('ascii') === 'ID3' ||
      (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
    );
  }
  if (mime === 'audio/mp4') {
    return buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mime === 'audio/aac') {
    return (
      (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) ||
      (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp')
    );
  }
  return false;
}

function hasValidVideoMagic(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'video/mp4' || mime === 'video/quicktime') {
    return buf.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mime === 'video/webm') {
    return startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3]);
  }
  return false;
}

function hasValidFileMagic(buf: Buffer, mime: string): boolean {
  if (mime === 'application/pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed' ||
    mime.startsWith('application/vnd.openxmlformats-officedocument.')
  ) {
    return (
      startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) ||
      startsWith(buf, [0x50, 0x4b, 0x05, 0x06]) ||
      startsWith(buf, [0x50, 0x4b, 0x07, 0x08])
    );
  }
  if (
    mime === 'application/msword' ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.ms-powerpoint'
  ) {
    return startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  }
  if (mime === 'text/plain') {
    // Reject obvious binary payloads containing null bytes
    const sample = buf.subarray(0, Math.min(buf.length, 4096));
    return !sample.includes(0);
  }
  return false;
}

export interface ValidatedAttachment {
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  durationSec: number | null;
}

export function validateIncomingAttachment(input: {
  kind: AttachmentKind;
  fileName: string;
  mimeType: string;
  dataBase64: string;
  durationSec?: number | null;
}): { ok: true; value: ValidatedAttachment } | { ok: false; error: string } {
  const { kind, dataBase64 } = input;
  const cleanName = sanitizeFileName(input.fileName, kind);
  const ext = path.extname(cleanName).toLowerCase();
  const rawMime = normalizeBaseMime(input.mimeType);

  let canonicalMime = '';
  if (kind === 'image') {
    if (IMAGE_MIMES.has(rawMime)) {
      canonicalMime = rawMime;
    } else if (EXT_TO_IMAGE_MIME.has(ext)) {
      canonicalMime = EXT_TO_IMAGE_MIME.get(ext)!;
    } else {
      return { ok: false, error: 'صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP أو GIF.' };
    }
  } else if (kind === 'video') {
    if (VIDEO_MIME_ALIASES.has(rawMime)) {
      canonicalMime = VIDEO_MIME_ALIASES.get(rawMime)!;
    } else if (EXT_TO_VIDEO_MIME.has(ext)) {
      canonicalMime = EXT_TO_VIDEO_MIME.get(ext)!;
    } else {
      return { ok: false, error: 'صيغة الفيديو غير مدعومة. استخدم MP4 أو WebM أو MOV.' };
    }
  } else if (kind === 'audio') {
    if (AUDIO_MIME_ALIASES.has(rawMime)) {
      canonicalMime = AUDIO_MIME_ALIASES.get(rawMime)!;
    } else if (EXT_TO_AUDIO_MIME.has(ext)) {
      canonicalMime = EXT_TO_AUDIO_MIME.get(ext)!;
    } else {
      return { ok: false, error: 'صيغة الملف الصوتي غير مدعومة.' };
    }
  } else if (kind === 'file') {
    if (FILE_MIMES.has(rawMime)) {
      canonicalMime = rawMime === 'application/x-zip-compressed' ? 'application/zip' : rawMime;
    } else if (EXT_TO_FILE_MIME.has(ext)) {
      canonicalMime = EXT_TO_FILE_MIME.get(ext)!;
    } else {
      return {
        ok: false,
        error: 'نوع الملف غير مدعوم. يمكنك إرسال PDF أو Word أو Excel أو PowerPoint أو TXT أو ZIP.',
      };
    }
  } else {
    return { ok: false, error: 'نوع المرفق غير صالح.' };
  }

  // Strip optional data URL prefix if present
  const commaIdx = dataBase64.indexOf(',');
  const pureBase64 = (
    dataBase64.startsWith('data:') && commaIdx !== -1 ? dataBase64.slice(commaIdx + 1) : dataBase64
  ).replace(/\s+/g, '');

  if (!pureBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(pureBase64)) {
    return { ok: false, error: 'بيانات الملف غير صالحة.' };
  }

  const maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_ATTACHMENT_BYTES;
  const maxLabel = kind === 'video' ? '6 MB' : '4 MB';

  const approxBytes = Math.floor((pureBase64.length * 3) / 4);
  if (approxBytes <= 0) {
    return { ok: false, error: 'الملف فارغ.' };
  }
  if (approxBytes > maxBytes + 4) {
    return { ok: false, error: `الحد الأقصى لحجم المرفق هو ${maxLabel}.` };
  }

  const buffer = Buffer.from(pureBase64, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'الملف فارغ.' };
  }
  if (buffer.length > maxBytes) {
    return { ok: false, error: `الحد الأقصى لحجم المرفق هو ${maxLabel}.` };
  }

  if (kind === 'image' && !hasValidImageMagic(buffer, canonicalMime)) {
    return { ok: false, error: 'محتوى الصورة لا يطابق الصيغة المحددة.' };
  }
  if (kind === 'video' && !hasValidVideoMagic(buffer, canonicalMime)) {
    return { ok: false, error: 'محتوى الفيديو لا يطابق الصيغة المحددة.' };
  }
  if (kind === 'audio' && !hasValidAudioMagic(buffer, canonicalMime)) {
    return { ok: false, error: 'محتوى الملف الصوتي غير صالح.' };
  }
  if (kind === 'file' && !hasValidFileMagic(buffer, canonicalMime)) {
    return { ok: false, error: 'محتوى الملف لا يطابق نوعه المحدد.' };
  }

  let durationSec: number | null = null;
  if ((kind === 'audio' || kind === 'video') && typeof input.durationSec === 'number' && Number.isFinite(input.durationSec)) {
    durationSec = Math.max(0, Math.min(MAX_AUDIO_DURATION_SEC, Math.round(input.durationSec)));
  }

  return {
    ok: true,
    value: {
      kind,
      fileName: cleanName,
      mimeType: canonicalMime,
      sizeBytes: buffer.length,
      contentBase64: buffer.toString('base64'),
      durationSec,
    },
  };
}
