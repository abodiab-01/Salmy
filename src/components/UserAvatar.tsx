import { useEffect, useState } from 'react';
import { fetchAttachmentBlob } from '../lib/api';
import { tx as txGlobal } from '../lib/i18n';

const MAX_CACHE_ENTRIES = 240;
const FAILED_RETRY_TTL_MS = 20_000;
const avatarBlobCache = new Map<string, string>();
const failedAvatarCache = new Map<string, number>();
const inflightRequests = new Map<string, Promise<string>>();

function isRecentlyFailed(key: string): boolean {
  const ts = failedAvatarCache.get(key);
  if (ts === undefined) return false;
  if (Date.now() - ts >= FAILED_RETRY_TTL_MS) {
    failedAvatarCache.delete(key);
    return false;
  }
  return true;
}

function setBoundedCache(key: string, objectUrl: string): void {
  if (avatarBlobCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = avatarBlobCache.keys().next().value;
    if (oldestKey) {
      const oldUrl = avatarBlobCache.get(oldestKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      avatarBlobCache.delete(oldestKey);
    }
  }
  avatarBlobCache.set(key, objectUrl);
}

export function clearUserAvatarCache(urlPrefix?: string): void {
  if (!urlPrefix) {
    for (const url of avatarBlobCache.values()) {
      URL.revokeObjectURL(url);
    }
    avatarBlobCache.clear();
    failedAvatarCache.clear();
    return;
  }
  for (const [key, url] of Array.from(avatarBlobCache.entries())) {
    if (key.includes(urlPrefix)) {
      URL.revokeObjectURL(url);
      avatarBlobCache.delete(key);
    }
  }
  for (const key of Array.from(failedAvatarCache.keys())) {
    if (key.includes(urlPrefix)) failedAvatarCache.delete(key);
  }
}

const DEFAULT_TONES = [
  'bg-[#EBF2FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]',
  'bg-[#ECFDF5] text-[#047857] dark:bg-[#059669]/20 dark:text-[#6EE7B7]',
  'bg-[#F1F5F9] text-[#334155] dark:bg-white/[0.08] dark:text-[#CBD5E1]',
  'bg-[#FEF3C7] text-[#B45309] dark:bg-[#D97706]/20 dark:text-[#FCD34D]',
  'bg-[#F3E8FF] text-[#6D28D9] dark:bg-[#7C3AED]/20 dark:text-[#C4B5FD]',
  'bg-[#E0F2FE] text-[#0369A1] dark:bg-[#0284C7]/20 dark:text-[#7DD3FC]',
];

function getTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_TONES[hash % DEFAULT_TONES.length];
}

function isProtectedApiUrl(url: string): boolean {
  return url.startsWith('/api/');
}

interface UserAvatarProps {
  token?: string;
  src?: string | null;
  alt: string;
  initials: string;
  sizeClass?: string;
  roundedClass?: string;
  toneClass?: string;
  textClass?: string;
  online?: boolean;
  onlineBorderClass?: string;
}

export function UserAvatar({
  token = '',
  src,
  alt,
  initials,
  sizeClass = 'h-9 w-9',
  roundedClass = 'rounded-full',
  toneClass,
  textClass = 'text-[13px]',
  online = false,
  onlineBorderClass = 'border-white dark:border-[#0F141F]',
}: UserAvatarProps) {
  const cleanSrc = typeof src === 'string' && src.trim() ? src.trim() : null;
  const needsAuthFetch = Boolean(cleanSrc && isProtectedApiUrl(cleanSrc));
  const cacheKey = cleanSrc
    ? `${needsAuthFetch && token ? token.slice(0, 32) : 'direct'}:${cleanSrc}`
    : '';

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    if (!cleanSrc) return null;
    if (!needsAuthFetch) return cleanSrc;
    return avatarBlobCache.get(cacheKey) ?? null;
  });
  const [failed, setFailed] = useState<boolean>(() =>
    Boolean(cleanSrc && needsAuthFetch && isRecentlyFailed(cacheKey))
  );

  useEffect(() => {
    if (!cleanSrc) {
      setResolvedUrl(null);
      setFailed(false);
      return;
    }

    if (!needsAuthFetch) {
      setResolvedUrl(cleanSrc);
      setFailed(false);
      return;
    }

    const cached = avatarBlobCache.get(cacheKey);
    if (cached) {
      setResolvedUrl(cached);
      setFailed(false);
      return;
    }
    if (isRecentlyFailed(cacheKey)) {
      setResolvedUrl(null);
      setFailed(true);
      return;
    }

    let cancelled = false;
    let promise = inflightRequests.get(cacheKey);
    if (!promise) {
      promise = fetchAttachmentBlob(token, cleanSrc)
        .then((blob) => {
          const objectUrl = URL.createObjectURL(blob);
          setBoundedCache(cacheKey, objectUrl);
          return objectUrl;
        })
        .catch((err) => {
          failedAvatarCache.set(cacheKey, Date.now());
          throw err;
        })
        .finally(() => {
          inflightRequests.delete(cacheKey);
        });
      inflightRequests.set(cacheKey, promise);
    }

    promise
      .then((objectUrl) => {
        if (!cancelled) {
          setResolvedUrl(objectUrl);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedUrl(null);
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, cleanSrc, needsAuthFetch, cacheKey]);

  const fallbackTone = toneClass ?? getTone(alt || initials);

  const node =
    !resolvedUrl || failed ? (
      <span
        className={`${sizeClass} ${roundedClass} ${textClass} inline-flex shrink-0 items-center justify-center font-semibold ${fallbackTone}`}
        aria-hidden="true"
      >
        {initials}
      </span>
    ) : (
      <img
        src={resolvedUrl}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => {
          if (needsAuthFetch && cacheKey) {
            failedAvatarCache.set(cacheKey, Date.now());
          }
          setFailed(true);
        }}
        className={`${sizeClass} ${roundedClass} shrink-0 object-cover object-center`}
      />
    );

  if (!online) return node;

  return (
    <span className="relative inline-flex shrink-0">
      {node}
      <span
        className={`absolute bottom-0 end-0 h-2.5 w-2.5 rounded-full border-2 bg-[#10B981] ${onlineBorderClass}`}
        title={txGlobal('متصل الآن', 'Online')}
        aria-label={txGlobal('متصل الآن', 'Online')}
      />
    </span>
  );
}
