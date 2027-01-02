import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  EyeOff,
  Loader2,
  MessageCircle,
  Newspaper,
  Pencil,
  Plus,
  Search,
  Send,
  SmilePlus,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiError,
  ApiFeedComment,
  ApiFeedMedia,
  ApiFeedPost,
  FEED_REACTION_EMOJIS,
  addFeedComment,
  deleteFeedComment,
  deleteFeedPost,
  fetchAttachmentBlob,
  fetchFeedComments,
  fetchFeedPosts,
  toggleFeedReaction,
} from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { CreateFeedPostModal } from './CreateFeedPostModal';
import { UserAvatar } from './UserAvatar';
import { VerifiedBadge } from './VerifiedBadge';

interface FeedViewProps {
  token: string;
  whoCanSeeFeed?: 'nobody' | 'contacts' | 'everyone';
  onNotify: (msg: string) => void;
  onActivity?: (payload: {
    category: 'feed' | 'media' | 'ui';
    action: string;
    actionEn: string;
    detail?: string;
    level?: 'info' | 'action' | 'warn';
  }) => void;
}

const mediaBlobCache = new Map<string, string>();

function formatSimpleNumber(num: string): string {
  const digits = (num || '').replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)} ${digits.slice(3, 7)} ${digits.slice(7, 11)}`;
  }
  return num;
}

function formatRemaining(expiresAtIso: string, nowMs: number, isEn: boolean): string {
  const diffMs = new Date(expiresAtIso).getTime() - nowMs;
  if (diffMs <= 0) return isEn ? 'Expired' : 'منتهي';
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin <= 1) return isEn ? 'Disappears in < 1m' : 'يختفي خلال أقل من دقيقة';
  if (totalMin < 60) return isEn ? `Disappears in ${totalMin}m` : `يختفي خلال ${totalMin} د`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    if (remMin > 0 && totalHours < 6) {
      return isEn
        ? `Disappears in ${totalHours}h ${remMin}m`
        : `يختفي خلال ${totalHours}س ${remMin}د`;
    }
    return isEn ? `Disappears in ${totalHours}h` : `يختفي خلال ${totalHours} س`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  if (remHours > 0 && days < 5) {
    return isEn ? `Disappears in ${days}d ${remHours}h` : `يختفي خلال ${days}ي ${remHours}س`;
  }
  return isEn ? `Disappears in ${days}d` : `يختفي خلال ${days} ي`;
}

function formatTimeAgo(createdAtIso: string, nowMs: number, isEn: boolean): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(createdAtIso).getTime()) / 1000));
  if (diffSec < 45) return isEn ? 'Just now' : 'الآن';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return isEn ? `${min}m ago` : `منذ ${min} د`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return isEn ? `${hr}h ago` : `منذ ${hr} س`;
  const days = Math.floor(hr / 24);
  return isEn ? `${days}d ago` : `منذ ${days} ي`;
}

function FeedMedia({
  token,
  media,
  onPreviewImage,
}: {
  token: string;
  media: ApiFeedMedia;
  onPreviewImage: (url: string, alt: string) => void;
}) {
  const { tx } = useLanguage();
  const [objectUrl, setObjectUrl] = useState<string | null>(() => mediaBlobCache.get(media.url) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const cached = mediaBlobCache.get(media.url);
    if (cached) {
      setObjectUrl(cached);
      setFailed(false);
      return;
    }
    setFailed(false);
    fetchAttachmentBlob(token, media.url)
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        if (mediaBlobCache.size > 120) {
          const oldest = mediaBlobCache.keys().next().value;
          if (oldest) {
            const oldUrl = mediaBlobCache.get(oldest);
            if (oldUrl) URL.revokeObjectURL(oldUrl);
            mediaBlobCache.delete(oldest);
          }
        }
        mediaBlobCache.set(media.url, url);
        setObjectUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token, media.url]);

  if (failed) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[12px] text-[#64748B] dark:border-white/10 dark:bg-white/[0.03] dark:text-[#94A3B8]">
        {tx('تعذر تحميل الوسائط أو انتهت مدة المنشور.', 'Media unavailable or post expired.')}
      </div>
    );
  }

  if (!objectUrl) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl bg-[#F1F5F9] dark:bg-white/[0.05]">
        <Loader2 className="h-5 w-5 animate-spin text-[#64748B]" aria-hidden="true" />
      </div>
    );
  }

  if (media.kind === 'video') {
    return (
      <div className="overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0B0F17] dark:border-white/10">
        <video
          src={objectUrl}
          controls
          playsInline
          preload="metadata"
          className="max-h-[420px] w-full object-contain"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onPreviewImage(objectUrl, media.fileName || tx('صورة', 'Image'))}
      className="block w-full overflow-hidden rounded-xl border border-[#E2E8F0] bg-[#0B0F17] dark:border-white/10"
    >
      <img
        src={objectUrl}
        alt={media.fileName || tx('صورة المستجد', 'Update image')}
        loading="lazy"
        className="max-h-[440px] w-full object-contain transition-transform duration-200 hover:scale-[1.01]"
      />
    </button>
  );
}

export function FeedView({ token, whoCanSeeFeed = 'everyone', onNotify, onActivity }: FeedViewProps) {
  const { isEn, tx } = useLanguage();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [posts, setPosts] = useState<ApiFeedPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<ApiFeedPost | null>(null);

  const [reactionPickerPostId, setReactionPickerPostId] = useState<string | null>(null);
  const [openCommentsPostId, setOpenCommentsPostId] = useState<string | null>(null);
  const [commentsByPost, setCommentsByPost] = useState<Record<string, ApiFeedComment[]>>({});
  const [loadingComments, setLoadingComments] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [sendingComment, setSendingComment] = useState<Record<string, boolean>>({});
  const [confirmDeletePostId, setConfirmDeletePostId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; alt: string } | null>(null);

  const prevFeedUiRef = useRef({
    searchOpen: false,
    createOpen: false,
    editing: false,
    commentsPostId: null as string | null,
    reactionPostId: null as string | null,
    preview: false,
  });
  useEffect(() => {
    const prev = prevFeedUiRef.current;
    if (prev.searchOpen !== searchOpen) {
      onActivity?.({
        category: 'feed',
        action: searchOpen ? 'فتح البحث في اليوميات' : 'إغلاق البحث في اليوميات',
        actionEn: searchOpen ? 'Opened feed search' : 'Closed feed search',
        level: 'info',
      });
    }
    if (prev.createOpen !== createOpen) {
      onActivity?.({
        category: 'feed',
        action: createOpen ? 'فتح نافذة إنشاء منشور جديد' : 'إغلاق نافذة إنشاء منشور',
        actionEn: createOpen ? 'Opened create post modal' : 'Closed create post modal',
        level: 'info',
      });
    }
    const editing = Boolean(editingPost);
    if (prev.editing !== editing) {
      onActivity?.({
        category: 'feed',
        action: editing ? 'فتح تعديل منشور' : 'إغلاق تعديل منشور',
        actionEn: editing ? 'Opened edit post modal' : 'Closed edit post modal',
        level: 'info',
      });
    }
    if (prev.commentsPostId !== openCommentsPostId) {
      onActivity?.({
        category: 'feed',
        action: openCommentsPostId ? 'فتح تعليقات منشور' : 'إغلاق تعليقات منشور',
        actionEn: openCommentsPostId ? 'Opened post comments' : 'Closed post comments',
        level: 'info',
      });
    }
    if (prev.reactionPostId !== reactionPickerPostId && reactionPickerPostId) {
      onActivity?.({
        category: 'feed',
        action: 'فتح قائمة التفاعلات على منشور',
        actionEn: 'Opened reaction picker',
        level: 'info',
      });
    }
    const hasPreview = Boolean(previewImage);
    if (prev.preview !== hasPreview) {
      onActivity?.({
        category: 'media',
        action: hasPreview ? 'معاينة صورة منشور في اليوميات' : 'إغلاق معاينة صورة',
        actionEn: hasPreview ? 'Previewed feed image' : 'Closed image preview',
        level: 'info',
      });
    }
    prevFeedUiRef.current = {
      searchOpen,
      createOpen,
      editing,
      commentsPostId: openCommentsPostId,
      reactionPostId: reactionPickerPostId,
      preview: hasPreview,
    };
  }, [searchOpen, createOpen, editingPost, openCommentsPostId, reactionPickerPostId, previewImage, onActivity]);

  const loadPosts = useCallback(
    async (query?: string, silent = false) => {
      if (!silent) setLoading(true);
      setError('');
      try {
        const list = await fetchFeedPosts(token, query);
        setPosts(list);
        setNowMs(Date.now());
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : tx('تعذر تحميل المستجدات.', 'Could not load updates.')
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [token, tx]
  );

  // Initial load + debounced search reload
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPosts(searchQuery, posts.length > 0 && Boolean(searchQuery));
    }, searchQuery ? 250 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, token, whoCanSeeFeed]);

  // Live expiry tick every 10s — immediately hides posts that reach 0
  useEffect(() => {
    const interval = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setPosts((prev) => {
        const next = prev.filter((p) => new Date(p.expiresAt).getTime() > now);
        return next.length === prev.length ? prev : next;
      });
    }, 10_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!reactionPickerPostId) return;
    const onDocClick = () => setReactionPickerPostId(null);
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [reactionPickerPostId]);

  const visiblePosts = useMemo(
    () => posts.filter((p) => new Date(p.expiresAt).getTime() > nowMs),
    [posts, nowMs]
  );

  const handleToggleComments = async (postId: string) => {
    if (openCommentsPostId === postId) {
      setOpenCommentsPostId(null);
      return;
    }
    setOpenCommentsPostId(postId);
    if (commentsByPost[postId]) return;
    setLoadingComments((prev) => ({ ...prev, [postId]: true }));
    try {
      const list = await fetchFeedComments(token, postId);
      setCommentsByPost((prev) => ({ ...prev, [postId]: list }));
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر تحميل التعليقات.', 'Could not load comments.')
      );
    } finally {
      setLoadingComments((prev) => ({ ...prev, [postId]: false }));
    }
  };

  const handleReact = async (postId: string, emoji: string) => {
    setReactionPickerPostId(null);
    const snapshot = posts;
    setPosts((prev) =>
      prev.map((p) => {
        if (p.id !== postId) return p;
        const counts = { ...p.reactionCounts };
        let nextMy: string | null = emoji;
        let nextTotal = p.totalReactions;
        if (p.myReaction === emoji) {
          counts[emoji] = Math.max(0, (counts[emoji] ?? 1) - 1);
          if (counts[emoji] === 0) delete counts[emoji];
          nextMy = null;
          nextTotal = Math.max(0, nextTotal - 1);
        } else {
          if (p.myReaction) {
            counts[p.myReaction] = Math.max(0, (counts[p.myReaction] ?? 1) - 1);
            if (counts[p.myReaction] === 0) delete counts[p.myReaction];
          } else {
            nextTotal += 1;
          }
          counts[emoji] = (counts[emoji] ?? 0) + 1;
        }
        return { ...p, reactionCounts: counts, myReaction: nextMy, totalReactions: nextTotal };
      })
    );
    try {
      const res = await toggleFeedReaction(token, postId, emoji);
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId
            ? {
                ...p,
                reactionCounts: res.reactionCounts,
                totalReactions: res.totalReactions,
                myReaction: res.myReaction,
              }
            : p
        )
      );
    } catch (err) {
      setPosts(snapshot);
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حفظ التفاعل.', 'Could not save reaction.')
      );
    }
  };

  const handleAddComment = async (postId: string) => {
    const text = (commentDrafts[postId] ?? '').trim();
    if (!text || sendingComment[postId]) return;
    setSendingComment((prev) => ({ ...prev, [postId]: true }));
    setCommentDrafts((prev) => ({ ...prev, [postId]: '' }));
    try {
      const created = await addFeedComment(token, postId, text);
      setCommentsByPost((prev) => ({
        ...prev,
        [postId]: [...(prev[postId] ?? []), created],
      }));
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId ? { ...p, commentsCount: p.commentsCount + 1 } : p
        )
      );
    } catch (err) {
      setCommentDrafts((prev) => ({ ...prev, [postId]: text }));
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر إضافة التعليق.', 'Could not add comment.')
      );
    } finally {
      setSendingComment((prev) => ({ ...prev, [postId]: false }));
    }
  };

  const handleDeleteComment = async (postId: string, commentId: string) => {
    const prevComments = commentsByPost[postId] ?? [];
    setCommentsByPost((prev) => ({
      ...prev,
      [postId]: prevComments.filter((c) => c.id !== commentId),
    }));
    setPosts((prev) =>
      prev.map((p) =>
        p.id === postId ? { ...p, commentsCount: Math.max(0, p.commentsCount - 1) } : p
      )
    );
    try {
      await deleteFeedComment(token, postId, commentId);
    } catch (err) {
      setCommentsByPost((prev) => ({ ...prev, [postId]: prevComments }));
      setPosts((prev) =>
        prev.map((p) =>
          p.id === postId ? { ...p, commentsCount: p.commentsCount + 1 } : p
        )
      );
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف التعليق.', 'Could not delete comment.')
      );
    }
  };

  const handleDeletePost = async (postId: string) => {
    const snapshot = posts;
    setConfirmDeletePostId(null);
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    try {
      await deleteFeedPost(token, postId);
      onNotify(tx('تم حذف المستجد نهائياً.', 'Update permanently deleted.'));
    } catch (err) {
      setPosts(snapshot);
      onNotify(
        err instanceof ApiError
          ? err.message
          : tx('تعذر حذف المستجد.', 'Could not delete update.')
      );
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#F6F8FB] dark:bg-[#080B12]">
      {/* Sticky Header with Title, Search button, and + Create button */}
      <header className="shrink-0 border-b border-[#E5E9F0] bg-white px-4 py-3 dark:border-white/10 dark:bg-[#0F141F] sm:px-6">
        <div className="mx-auto flex max-w-[680px] items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
              <Newspaper className="h-4.5 w-4.5" aria-hidden="true" />
            </span>
            <div className="flex items-center gap-2">
              <h2 className="text-[16.5px] font-bold text-[#080B12] dark:text-white">
                {tx('المستجدات', 'Feed')}
              </h2>
              {visiblePosts.length > 0 && (
                <span className="font-id inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#EFF4FF] px-1.5 text-[11px] font-semibold text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
                  {visiblePosts.length}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSearchOpen((prev) => {
                  if (prev) setSearchQuery('');
                  return !prev;
                });
              }}
              aria-label={tx('بحث في المستجدات', 'Search updates')}
              title={tx('بحث', 'Search')}
              className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border transition-colors ${
                searchOpen
                  ? 'border-[#1D63ED] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#60A5FA]/60 dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#080B12] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:bg-white/[0.08]'
              }`}
            >
              {searchOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Search className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              aria-label={tx('نشر مستجد جديد', 'Create new update')}
              title={tx('نشر مستجد جديد', 'Create new update')}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#1D63ED] text-white shadow-[0_6px_16px_-8px_rgba(29,99,237,0.7)] transition-colors hover:bg-[#1755CF]"
            >
              <Plus className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {searchOpen && (
          <div className="mx-auto mt-3 max-w-[680px]">
            <div className="relative">
              <Search
                className={`pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8] ${
                  isEn ? 'left-3' : 'right-3'
                }`}
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tx('ابحث في المنشورات أو أسماء الناشرين...', 'Search posts or authors...')}
                className={`h-10 w-full rounded-xl border border-[#DCE3EC] bg-[#F8FAFC] text-[13px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:bg-white focus:outline-none dark:border-white/10 dark:bg-white/[0.05] dark:text-white dark:focus:border-[#60A5FA] ${
                  isEn ? 'pl-9 pr-9' : 'pr-9 pl-9'
                }`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={tx('مسح البحث', 'Clear search')}
                  className={`absolute top-1/2 -translate-y-1/2 rounded-md p-1 text-[#94A3B8] hover:text-[#0D1117] dark:hover:text-white ${
                    isEn ? 'right-2' : 'left-2'
                  }`}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Scrollable feed stream */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-[680px] space-y-3.5 pb-6">
          {whoCanSeeFeed === 'nobody' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FEF3C7]/70 px-3.5 py-2.5 text-[12px] text-[#92400E] dark:border-[#92400E]/40 dark:bg-[#78350F]/25 dark:text-[#FCD34D]">
              <EyeOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {tx(
                  'خصوصية المستجدات مضبوطة على «لا أحد» — لا يرى الآخرون منشوراتك ولا تظهر لك مستجدات المستخدمين الآخرين (تظهر منشوراتك أنت فقط). يمكنك تعديل ذلك من حسابي ← الخصوصية.',
                  'Updates privacy is set to Nobody — others cannot see your posts and you cannot see theirs (only your own posts appear). You can change this in My account > Privacy.'
                )}
              </span>
            </div>
          )}

          {error && (
            <div
              className="flex items-center justify-between gap-3 rounded-xl border border-[#F3D3CF] bg-[#FFF6F5] px-4 py-3 text-[12.5px] font-medium text-[#DC2626] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
              role="alert"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadPosts(searchQuery)}
                className="shrink-0 rounded-lg bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#DC2626] shadow-xs hover:bg-[#FEE2E2] dark:bg-white/10 dark:text-red-200"
              >
                {tx('إعادة المحاولة', 'Retry')}
              </button>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 text-[#64748B] dark:text-[#94A3B8]">
              <Loader2 className="h-6 w-6 animate-spin text-[#1D63ED]" aria-hidden="true" />
              <p className="mt-2.5 text-[13px]">{tx('جاري تحميل المستجدات...', 'Loading updates...')}</p>
            </div>
          ) : visiblePosts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E5E9F0] bg-white px-6 py-14 text-center dark:border-white/10 dark:bg-[#0F141F]">
              <span className="inline-flex h-13 w-13 items-center justify-center rounded-2xl bg-[#EFF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]">
                <Newspaper className="h-6 w-6" aria-hidden="true" />
              </span>
              <h3 className="mt-3.5 text-[15.5px] font-bold text-[#080B12] dark:text-white">
                {searchQuery
                  ? tx('لا توجد مستجدات مطابقة للبحث', 'No matching updates')
                  : tx('لا توجد مستجدات حالياً', 'No updates yet')}
              </h3>
              <p className="mt-1 max-w-[300px] text-[12.5px] leading-relaxed text-[#64748B] dark:text-[#94A3B8]">
                {searchQuery
                  ? tx('جرّب كلمة بحث أخرى أو امسح البحث لعرض الكل.', 'Try another keyword or clear search to view all.')
                  : tx(
                      'انشر أول مستجد كتابي أو صورة أو فيديو مع تحديد مدة ظهوره التلقائي.',
                      'Share a text update, photo, or video with automatic expiry duration.'
                    )}
              </p>
              {!searchQuery && (
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="mt-4 inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[13px] font-semibold text-white shadow-[0_8px_20px_-10px_rgba(29,99,237,0.65)] transition-colors hover:bg-[#1755CF]"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('نشر مستجد جديد', 'Create update')}</span>
                </button>
              )}
            </div>
          ) : (
            visiblePosts.map((post) => {
              const activeReactionEntries = Object.entries(post.reactionCounts)
                .filter(([, count]) => count > 0)
                .sort((a, b) => b[1] - a[1]);
              const isCommentsOpen = openCommentsPostId === post.id;
              const postComments = commentsByPost[post.id] ?? [];
              const commentsLoading = Boolean(loadingComments[post.id]);
              const draftComment = commentDrafts[post.id] ?? '';
              const isSendingComment = Boolean(sendingComment[post.id]);
              const remainingMs = new Date(post.expiresAt).getTime() - nowMs;
              const urgent = remainingMs <= 5 * 60_000;

              return (
                <article
                  key={post.id}
                  className="overflow-hidden rounded-2xl border border-[#E5E9F0] bg-white shadow-[0_2px_10px_-6px_rgba(13,17,23,0.08)] dark:border-white/10 dark:bg-[#0F141F]"
                >
                  {/* Author Header */}
                  <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-2.5">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <UserAvatar
                        token={token}
                        src={post.author.avatarUrl}
                        alt={post.author.displayName}
                        initials={post.author.initials}
                        sizeClass="h-10 w-10"
                      />
                      <div className="min-w-0">
                        {post.author.showSecondaryNumber ? (
                          <>
                            <div className="flex items-center gap-1">
                              <span className="truncate text-[13.5px] font-bold leading-snug text-[#0D1117] dark:text-white">
                                {post.author.displayName}
                              </span>
                              {post.author.isVerified && <VerifiedBadge size="xs" />}
                            </div>
                            {post.author.numioNumber && (
                              <p
                                dir="ltr"
                                className="font-id w-fit text-[11.5px] font-medium leading-tight tracking-[0.02em] text-[#64748B] tabular-nums dark:text-[#94A3B8]"
                              >
                                {formatSimpleNumber(post.author.numioNumber)}
                              </p>
                            )}
                          </>
                        ) : (
                          <div className="flex items-center gap-1">
                            <span
                              dir="ltr"
                              className="font-id truncate text-[13.5px] font-bold leading-snug tracking-[0.02em] text-[#0D1117] tabular-nums dark:text-white"
                            >
                              {formatSimpleNumber(post.author.numioNumber || post.author.displayName)}
                            </span>
                            {post.author.isVerified && <VerifiedBadge size="xs" />}
                          </div>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                          <span>{formatTimeAgo(post.createdAt, nowMs, isEn)}</span>
                          <span>•</span>
                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              urgent
                                ? 'text-[#DC2626] dark:text-red-400'
                                : 'text-[#1D63ED] dark:text-[#60A5FA]'
                            }`}
                          >
                            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{formatRemaining(post.expiresAt, nowMs, isEn)}</span>
                          </span>
                        </div>
                      </div>
                    </div>

                    {post.author.isMe && (
                      <div className="relative shrink-0">
                        {confirmDeletePostId === post.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeletePost(post.id)}
                              className="rounded-lg bg-[#DC2626] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#B91C1C]"
                            >
                              {tx('حذف', 'Delete')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePostId(null)}
                              className="rounded-lg bg-[#F1F5F9] px-2 py-1 text-[11px] font-medium text-[#475569] hover:bg-[#E2E8F0] dark:bg-white/10 dark:text-[#CBD5E1]"
                            >
                              {tx('إلغاء', 'Cancel')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setEditingPost(post)}
                              aria-label={tx('تعديل المستجد', 'Edit update')}
                              title={tx('تعديل المستجد', 'Edit update')}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#94A3B8] transition-colors hover:bg-[#EFF4FF] hover:text-[#1D63ED] dark:hover:bg-[#1D63ED]/15 dark:hover:text-[#60A5FA]"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePostId(post.id)}
                              aria-label={tx('حذف المستجد', 'Delete update')}
                              title={tx('حذف المستجد', 'Delete update')}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[#94A3B8] transition-colors hover:bg-[#FFF5F4] hover:text-[#DC2626] dark:hover:bg-red-500/10 dark:hover:text-red-400"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Body text & Media */}
                  <div className="space-y-3 px-4 pb-3">
                    {post.text && (
                      <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[#0D1117] dark:text-[#F1F5F9]">
                        {post.text}
                      </p>
                    )}
                    {post.media && (
                      <FeedMedia
                        token={token}
                        media={post.media}
                        onPreviewImage={(url, alt) => setPreviewImage({ url, alt })}
                      />
                    )}
                  </div>

                  {/* Reactions & Comments Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EEF1F5] px-4 py-2.5 dark:border-white/[0.08]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {activeReactionEntries.map(([emoji, count]) => {
                        const isMine = post.myReaction === emoji;
                        return (
                          <button
                            key={emoji}
                            type="button"
                            onClick={() => void handleReact(post.id, emoji)}
                            className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12px] font-semibold transition-colors ${
                              isMine
                                ? 'border-[#BFD3FA] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#60A5FA]/50 dark:bg-[#1D63ED]/25 dark:text-[#93C5FD]'
                                : 'border-[#E5E9F0] bg-[#F8FAFC] text-[#475569] hover:bg-[#F1F5F9] dark:border-white/10 dark:bg-white/[0.04] dark:text-[#CBD5E1] dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            <span>{emoji}</span>
                            <span className="tabular-nums text-[11px]">{count}</span>
                          </button>
                        );
                      })}

                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() =>
                            setReactionPickerPostId((prev) => (prev === post.id ? null : post.id))
                          }
                          aria-label={tx('تفاعل', 'React')}
                          className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors ${
                            reactionPickerPostId === post.id
                              ? 'border-[#1D63ED] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#60A5FA]/60 dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                              : 'border-[#E5E9F0] bg-white text-[#64748B] hover:border-[#CBD5E1] hover:text-[#0D1117] dark:border-white/10 dark:bg-white/[0.03] dark:text-[#94A3B8] dark:hover:text-white'
                          }`}
                        >
                          <SmilePlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{tx('تفاعل', 'React')}</span>
                        </button>

                        {reactionPickerPostId === post.id && (
                          <div
                            className={`absolute bottom-9 z-20 flex items-center gap-1 rounded-full border border-[#E2E8F0] bg-white p-1.5 shadow-[0_12px_30px_-10px_rgba(13,17,23,0.3)] dark:border-white/15 dark:bg-[#182032] ${
                              isEn ? 'left-0' : 'right-0'
                            }`}
                          >
                            {FEED_REACTION_EMOJIS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => void handleReact(post.id, emoji)}
                                className={`inline-flex h-8 w-8 items-center justify-center rounded-full text-[17px] transition-transform hover:scale-125 ${
                                  post.myReaction === emoji
                                    ? 'bg-[#EFF4FF] dark:bg-[#1D63ED]/30'
                                    : 'hover:bg-[#F1F5F9] dark:hover:bg-white/10'
                                }`}
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleToggleComments(post.id)}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors ${
                        isCommentsOpen
                          ? 'border-[#BFD3FA] bg-[#EFF4FF] text-[#1D63ED] dark:border-[#60A5FA]/50 dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                          : 'border-[#E5E9F0] bg-white text-[#64748B] hover:border-[#CBD5E1] hover:text-[#0D1117] dark:border-white/10 dark:bg-white/[0.03] dark:text-[#94A3B8] dark:hover:text-white'
                      }`}
                    >
                      <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('تعليق', 'Comment')}</span>
                      {post.commentsCount > 0 && (
                        <span className="tabular-nums font-semibold">{post.commentsCount}</span>
                      )}
                    </button>
                  </div>

                  {/* Expandable Comments Section */}
                  {isCommentsOpen && (
                    <div className="border-t border-[#EEF1F5] bg-[#FAFBFD] px-4 py-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
                      {commentsLoading ? (
                        <div className="flex items-center justify-center py-4 text-[12px] text-[#64748B]">
                          <Loader2 className="me-2 h-4 w-4 animate-spin text-[#1D63ED]" aria-hidden="true" />
                          <span>{tx('جاري تحميل التعليقات...', 'Loading comments...')}</span>
                        </div>
                      ) : postComments.length === 0 ? (
                        <p className="py-2 text-center text-[12px] text-[#64748B] dark:text-[#94A3B8]">
                          {tx('لا توجد تعليقات بعد. كن أول من يعلّق!', 'No comments yet. Be the first to comment!')}
                        </p>
                      ) : (
                        <div className="mb-3 max-h-60 space-y-2 overflow-y-auto">
                          {postComments.map((c) => (
                            <div key={c.id} className="flex items-start gap-2">
                              <UserAvatar
                                token={token}
                                src={c.author.avatarUrl}
                                alt={c.author.displayName}
                                initials={c.author.initials}
                                sizeClass="h-7 w-7"
                                textClass="text-[11px]"
                              />
                              <div className="min-w-0 flex-1 rounded-xl border border-[#E6EAF0] bg-white px-3 py-2 dark:border-white/10 dark:bg-[#111722]">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                                      <span
                                        dir={c.author.showSecondaryNumber ? undefined : 'ltr'}
                                        className={`truncate text-[12px] font-bold text-[#0D1117] dark:text-white ${
                                          c.author.showSecondaryNumber ? '' : 'font-id tabular-nums'
                                        }`}
                                      >
                                        {c.author.showSecondaryNumber
                                          ? c.author.displayName
                                          : formatSimpleNumber(c.author.numioNumber || c.author.displayName)}
                                      </span>
                                      {c.author.isVerified && <VerifiedBadge size="xs" />}
                                      <span className="text-[10.5px] text-[#94A3B8]">
                                        • {formatTimeAgo(c.createdAt, nowMs, isEn)}
                                      </span>
                                    </div>
                                    {c.author.showSecondaryNumber && c.author.numioNumber && (
                                      <p
                                        dir="ltr"
                                        className="font-id w-fit text-[10.5px] leading-tight text-[#64748B] tabular-nums dark:text-[#94A3B8]"
                                      >
                                        {formatSimpleNumber(c.author.numioNumber)}
                                      </p>
                                    )}
                                  </div>
                                  {c.canDelete && (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteComment(post.id, c.id)}
                                      aria-label={tx('حذف التعليق', 'Delete comment')}
                                      className="rounded-md p-0.5 text-[#94A3B8] hover:text-[#DC2626]"
                                    >
                                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  )}
                                </div>
                                <p className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[#334155] dark:text-[#E2E8F0]">
                                  {c.text}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleAddComment(post.id);
                        }}
                        className="flex items-center gap-2"
                      >
                        <input
                          type="text"
                          value={draftComment}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({
                              ...prev,
                              [post.id]: e.target.value.slice(0, 600),
                            }))
                          }
                          placeholder={tx('اكتب تعليقاً...', 'Write a comment...')}
                          className="h-9 flex-1 rounded-xl border border-[#DCE3EC] bg-white px-3 text-[12.5px] text-[#0D1117] placeholder:text-[#94A3B8] focus:border-[#1D63ED] focus:outline-none dark:border-white/10 dark:bg-[#111722] dark:text-white dark:focus:border-[#60A5FA]"
                        />
                        <button
                          type="submit"
                          disabled={!draftComment.trim() || isSendingComment}
                          aria-label={tx('إرسال التعليق', 'Send comment')}
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1D63ED] text-white transition-colors hover:bg-[#1755CF] disabled:opacity-50"
                        >
                          {isSendingComment ? (
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          ) : (
                            <Send className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </form>
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Create / Edit Post Modal */}
      <CreateFeedPostModal
        isOpen={createOpen || Boolean(editingPost)}
        token={token}
        editingPost={editingPost}
        onClose={() => {
          setCreateOpen(false);
          setEditingPost(null);
        }}
        onPostCreated={(newPost) => {
          setPosts((prev) => [newPost, ...prev.filter((p) => p.id !== newPost.id)]);
          setNowMs(Date.now());
          onNotify(tx('تم نشر المستجد بنجاح.', 'Update published successfully.'));
        }}
        onPostUpdated={(updatedPost) => {
          setPosts((prev) => prev.map((p) => (p.id === updatedPost.id ? updatedPost : p)));
          setNowMs(Date.now());
          onNotify(tx('تم تحديث المستجد بنجاح.', 'Update saved successfully.'));
        }}
      />

      {/* Image Lightbox */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/85 p-4"
          onClick={() => setPreviewImage(null)}
        >
          <button
            type="button"
            onClick={() => setPreviewImage(null)}
            aria-label={tx('إغلاق', 'Close')}
            className="absolute top-4 end-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
          <img
            src={previewImage.url}
            alt={previewImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[92vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
