/**
 * Formats an ISO timestamp into a concise, natural Arabic "آخر ظهور" string.
 */
export function formatLastSeen(iso?: string | null, nowMs: number = Date.now()): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return null;

  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) {
    return 'آخر ظهور منذ لحظات';
  }

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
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
    timeStr = date.toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      numberingSystem: 'latn',
    });
  } catch {
    timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  if (isSameDay) {
    return `آخر ظهور اليوم ${timeStr}`;
  }

  const yesterday = new Date(nowMs);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return `آخر ظهور أمس ${timeStr}`;
  }

  let dateStr = '';
  try {
    dateStr = date.toLocaleDateString('ar-EG', {
      day: 'numeric',
      month: 'short',
      numberingSystem: 'latn',
    });
  } catch {
    dateStr = `${date.getDate()}/${date.getMonth() + 1}`;
  }

  return `آخر ظهور ${dateStr}`;
}
