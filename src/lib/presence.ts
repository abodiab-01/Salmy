import { Language, getLanguage } from './i18n';

/**
 * Formats an ISO timestamp into a concise, natural Arabic or English "last seen" string.
 */
export function formatLastSeen(
  iso?: string | null,
  nowMs: number = Date.now(),
  lang: Language = getLanguage()
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return null;

  const isEn = lang === 'en';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) {
    return isEn ? 'Last seen just now' : 'آخر ظهور منذ لحظات';
  }

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    if (isEn) {
      return diffMin === 1 ? 'Last seen 1m ago' : `Last seen ${diffMin}m ago`;
    }
    if (diffMin === 1) return 'آخر ظهور منذ دقيقة';
    if (diffMin === 2) return 'آخر ظهور منذ دقيقتين';
    if (diffMin <= 10) return `آخر ظهور منذ ${diffMin} دقائق`;
    return `آخر ظهور منذ ${diffMin} دقيقة`;
  }

  const now = new Date(nowMs);
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  let timeStr = '';
  try {
    timeStr = date.toLocaleTimeString(isEn ? 'en-US' : 'ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      numberingSystem: 'latn',
    });
  } catch {
    timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  if (isSameDay) {
    return isEn ? `Last seen today at ${timeStr}` : `آخر ظهور اليوم ${timeStr}`;
  }

  const yesterday = new Date(nowMs);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return isEn ? `Last seen yesterday at ${timeStr}` : `آخر ظهور أمس ${timeStr}`;
  }

  let dateStr = '';
  try {
    dateStr = date.toLocaleDateString(isEn ? 'en-US' : 'ar-EG', {
      day: 'numeric',
      month: 'short',
      numberingSystem: 'latn',
    });
  } catch {
    dateStr = `${date.getDate()}/${date.getMonth() + 1}`;
  }

  return isEn ? `Last seen ${dateStr}` : `آخر ظهور ${dateStr}`;
}
