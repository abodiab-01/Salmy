import type { Express, Request, Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { buildAvatarUrl, requireAuth } from './auth.ts';
import { buildSafeContentDisposition, validateIncomingAttachment } from './attachments.ts';
import {
  DatabaseConfigError,
  MISSING_STORAGE_CONFIG_MESSAGE,
  ensureSchema,
  formatDatabaseError,
  getStorageManager,
} from './db.ts';
import type { RealtimeHub } from './realtimeTypes.ts';
import { ShardUnavailableError } from './sharding/databaseManager.ts';
import {
  canSeeByReciprocalRule,
  fetchReciprocalPrivacyContext,
  fetchUsersMapByIds,
  getStorageUnavailableMessage,
  type DbRow,
} from './storageRepo.ts';

export const MIN_FEED_DURATION_MINUTES = 1;
export const MAX_FEED_DURATION_MINUTES = 14 * 24 * 60; // 20,160 minutes (14 days)
const MAX_FEED_TEXT_LENGTH = 2000;
const MAX_FEED_COMMENT_LENGTH = 600;
const ALLOWED_REACTIONS = ['❤️', '👍', '🔥', '😂', '😮', '👏'] as const;
const ALLOWED_REACTION_SET = new Set<string>(ALLOWED_REACTIONS);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createPostSchema = z.object({
  text: z.string().max(MAX_FEED_TEXT_LENGTH, 'النص طويل جداً (الحد الأقصى 2000 حرف).').optional().default(''),
  durationMinutes: z
    .number({ error: 'يرجى تحديد مدة الظهور بالدقائق.' })
    .finite('مدة الظهور غير صالحة.')
    .transform((v) => Math.round(v))
    .refine(
      (v) => v >= MIN_FEED_DURATION_MINUTES && v <= MAX_FEED_DURATION_MINUTES,
      'مدة الظهور يجب أن تكون بين 1 دقيقة و14 يوماً (20160 دقيقة).'
    ),
  media: z
    .object({
      kind: z.enum(['image', 'video']),
      fileName: z.string().min(1).max(160),
      mimeType: z.string().max(120).optional().default(''),
      dataBase64: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const updatePostSchema = z.object({
  text: z.string().max(MAX_FEED_TEXT_LENGTH, 'النص طويل جداً (الحد الأقصى 2000 حرف).').optional(),
  durationMinutes: z
    .number({ error: 'يرجى تحديد مدة الظهور بالدقائق.' })
    .finite('مدة الظهور غير صالحة.')
    .transform((v) => Math.round(v))
    .refine(
      (v) => v >= MIN_FEED_DURATION_MINUTES && v <= MAX_FEED_DURATION_MINUTES,
      'مدة الظهور يجب أن تكون بين 1 دقيقة و14 يوماً (20160 دقيقة).'
    )
    .optional(),
  removeMedia: z.boolean().optional(),
  media: z
    .object({
      kind: z.enum(['image', 'video']),
      fileName: z.string().min(1).max(160),
      mimeType: z.string().max(120).optional().default(''),
      dataBase64: z.string().min(1),
    })
    .nullable()
    .optional(),
});

const reactSchema = z.object({
  emoji: z.string().min(1).max(16),
});

const commentSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'اكتب نص التعليق أولاً.')
    .max(MAX_FEED_COMMENT_LENGTH, 'التعليق طويل جداً (الحد الأقصى 600 حرف).'),
});

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  const str = String(val ?? '');
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function resolveAuthorInfo(
  authorId: string,
  currentUserId: string,
  usersMap: Map<string, DbRow>,
  options?: {
    contactNicknames?: Map<string, string>;
    peerSavedViewerIds?: Set<string>;
    viewerVipTier?: 'none' | 'vip1' | 'vip2';
  }
) {
  const u = usersMap.get(authorId);
  const isMe = authorId === currentUserId;
  const numioNumber = u?.numio_number ? String(u.numio_number) : '';
  const rawDisplayName = u?.display_name ? String(u.display_name).trim() : '';
  const isNamedAccount = Boolean(u?.is_named_account);
  const contactNickname = !isMe ? (options?.contactNicknames?.get(authorId)?.trim() ?? '') : '';
  const isSavedContact = !isMe && Boolean(contactNickname);

  const hasOfficialName = isNamedAccount && Boolean(rawDisplayName) && rawDisplayName !== numioNumber;
  const showSecondaryNumber = isSavedContact || hasOfficialName;
  const primaryName = isSavedContact
    ? contactNickname
    : hasOfficialName
      ? rawDisplayName
      : numioNumber || 'مستخدم';

  const avatarPrivacy =
    u?.who_can_see_avatar === 'contacts' || u?.who_can_see_avatar === 'nobody'
      ? 'contacts'
      : 'everyone';
  const canSeeAvatar =
    isMe ||
    options?.viewerVipTier === 'vip2' ||
    avatarPrivacy === 'everyone' ||
    (avatarPrivacy === 'contacts' && Boolean(options?.peerSavedViewerIds?.has(authorId)));
  const avatarUrl =
    canSeeAvatar && u?.avatar_version ? buildAvatarUrl(authorId, u.avatar_version) : null;

  return {
    id: authorId,
    numioNumber,
    displayName: primaryName,
    initials: showSecondaryNumber ? primaryName.slice(0, 1).toUpperCase() || 'S' : 'S',
    isVerified: Boolean(u?.is_verified),
    isNamedAccount,
    isSavedContact,
    showSecondaryNumber,
    avatarUrl,
    isMe,
  };
}

function handleFeedError(res: Response, err: unknown, fallback: string) {
  if (err instanceof DatabaseConfigError) {
    res.status(503).json({ error: err.message });
    return;
  }
  if (err instanceof ShardUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  const info = formatDatabaseError(err);
  console.error('[Feed Error]', JSON.stringify(info));
  res.status(500).json({ error: fallback });
}

/**
 * Permanently deletes all expired feed posts (along with their reactions, comments, and media blobs).
 */
async function purgeExpiredFeedPosts(): Promise<void> {
  const storage = getStorageManager();
  const delRes = await storage.queryAll(
    'site_data',
    (sql) => sql`
      DELETE FROM feed_posts
      WHERE expires_at <= NOW()
      RETURNING id, media_object_id
    `,
    { strict: false, kind: 'write' }
  );
  const expiredIds = new Set<string>();
  const expiredMediaIds = new Set<string>();
  for (const r of delRes.results) {
    for (const row of r.value) {
      const id = String(row.id ?? '');
      if (id) expiredIds.add(id);
      if (row.media_object_id) expiredMediaIds.add(String(row.media_object_id));
    }
  }
  if (expiredIds.size === 0) return;

  const idsArr = Array.from(expiredIds);
  const tasks: Promise<unknown>[] = [
    storage
      .queryAll(
        'site_data',
        (sql) => sql`DELETE FROM feed_reactions WHERE post_id = ANY(${idsArr}::uuid[])`,
        { strict: false, kind: 'write' }
      )
      .catch(() => {}),
    storage
      .queryAll(
        'site_data',
        (sql) => sql`DELETE FROM feed_comments WHERE post_id = ANY(${idsArr}::uuid[])`,
        { strict: false, kind: 'write' }
      )
      .catch(() => {}),
    ...idsArr.map((id) =>
      storage.getRegistry().markDeleted('site_data', 'feed_post', id).catch(() => {})
    ),
  ];

  if (expiredMediaIds.size > 0 && storage.isPoolConfigured('site_media')) {
    for (const mediaObjectId of expiredMediaIds) {
      tasks.push(
        (async () => {
          const [attRef, feedRef] = await Promise.all([
            storage.queryAll(
              'site_data',
              (sql) =>
                sql`SELECT 1 FROM message_attachments WHERE media_object_id = ${mediaObjectId} LIMIT 1`,
              { strict: false }
            ),
            storage.queryAll(
              'site_data',
              (sql) =>
                sql`SELECT 1 FROM feed_posts WHERE media_object_id = ${mediaObjectId} LIMIT 1`,
              { strict: false }
            ),
          ]);
          const stillUsed =
            attRef.results.some((r) => r.value.length > 0) ||
            feedRef.results.some((r) => r.value.length > 0);
          if (!stillUsed) {
            await storage
              .deleteMedia({ poolGroup: 'site_media', objectId: mediaObjectId })
              .catch(() => {});
          }
        })()
      );
    }
  }
  await Promise.all(tasks);
}

async function deleteFeedPostCascade(postId: string, nodeId: string, mediaObjectId: string | null) {
  const storage = getStorageManager();
  await storage.executeOnNode('site_data', nodeId, 'write', (sql) =>
    sql.transaction([
      sql`DELETE FROM feed_reactions WHERE post_id = ${postId}`,
      sql`DELETE FROM feed_comments WHERE post_id = ${postId}`,
      sql`DELETE FROM feed_posts WHERE id = ${postId}`,
    ])
  );
  await Promise.all([
    storage
      .queryAll(
        'site_data',
        (sql) => sql`DELETE FROM feed_reactions WHERE post_id = ${postId}`,
        { strict: false, kind: 'write' }
      )
      .catch(() => {}),
    storage
      .queryAll(
        'site_data',
        (sql) => sql`DELETE FROM feed_comments WHERE post_id = ${postId}`,
        { strict: false, kind: 'write' }
      )
      .catch(() => {}),
    storage.getRegistry().markDeleted('site_data', 'feed_post', postId).catch(() => {}),
    mediaObjectId && storage.isPoolConfigured('site_media')
      ? (async () => {
          const [attRef, feedRef] = await Promise.all([
            storage.queryAll(
              'site_data',
              (sql) =>
                sql`SELECT 1 FROM message_attachments WHERE media_object_id = ${mediaObjectId} LIMIT 1`,
              { strict: false }
            ),
            storage.queryAll(
              'site_data',
              (sql) =>
                sql`SELECT 1 FROM feed_posts WHERE media_object_id = ${mediaObjectId} LIMIT 1`,
              { strict: false }
            ),
          ]);
          const stillUsed =
            attRef.results.some((r) => r.value.length > 0) ||
            feedRef.results.some((r) => r.value.length > 0);
          if (!stillUsed) {
            await storage
              .deleteMedia({ poolGroup: 'site_media', objectId: mediaObjectId })
              .catch(() => {});
          }
        })()
      : Promise.resolve(),
  ]);
}

async function findActiveFeedPost(
  postId: string
): Promise<{ nodeId: string; row: DbRow; expired: boolean } | null> {
  const storage = getStorageManager();
  const resolved = await storage.resolveNodeForRecord('site_data', 'feed_post', postId);
  let rows = (await storage.executeOnNode(
    'site_data',
    resolved.nodeId,
    'read',
    (sql) => sql`
      SELECT id, author_user_id, body, media_kind, media_mime_type, media_file_name,
             media_size_bytes, media_object_id, media_shard_id, media_base64,
             duration_minutes, expires_at, created_at,
             (expires_at <= NOW()) AS is_expired
      FROM feed_posts
      WHERE id = ${postId}
      LIMIT 1
    `
  )) as DbRow[];
  let nodeId = resolved.nodeId;
  if (rows.length === 0 && !resolved.registered) {
    const searchRes = await storage.queryAll(
      'site_data',
      (sql) => sql`
        SELECT id, author_user_id, body, media_kind, media_mime_type, media_file_name,
               media_size_bytes, media_object_id, media_shard_id, media_base64,
               duration_minutes, expires_at, created_at,
               (expires_at <= NOW()) AS is_expired
        FROM feed_posts
        WHERE id = ${postId}
        LIMIT 1
      `,
      { strict: false }
    );
    const hit = searchRes.results.find((r) => r.value.length > 0);
    if (hit) {
      nodeId = hit.nodeId;
      rows = hit.value as DbRow[];
    }
  }
  if (rows.length === 0) return null;
  const row = rows[0];
  return { nodeId, row, expired: Boolean(row.is_expired) };
}

async function canViewerAccessFeedAuthor(viewerId: string, authorId: string): Promise<boolean> {
  if (!viewerId || !authorId) return false;
  if (viewerId === authorId) return true;
  const ctx = await fetchReciprocalPrivacyContext(viewerId, [authorId]);
  const peerSnap = ctx.peers.get(authorId);
  return canSeeByReciprocalRule({
    viewerSetting: ctx.viewer?.whoCanSeeFeed ?? 'everyone',
    targetSetting: peerSnap?.whoCanSeeFeed ?? 'everyone',
    viewerSavedTarget: ctx.viewerSavedPeerIds.has(authorId),
    targetSavedViewer: ctx.peerSavedViewerIds.has(authorId),
    viewerVipTier: ctx.viewer?.vipTier ?? 'none',
  });
}

export function registerFeedRoutes(
  app: Express,
  realtime: RealtimeHub,
  runInBackground: (task: Promise<unknown>) => void
) {
  // List active feed posts (supports ?mine=1 for current user's own posts; excludes expired posts)
  app.get('/api/feed/posts', requireAuth, async (req: Request, res: Response) => {
    const search = String(req.query.search ?? '').trim().slice(0, 80);
    const searchLower = search.toLowerCase();
    const mineOnly = req.query.mine === '1' || req.query.mine === 'true';
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.round(rawLimit))) : 50;
    const currentUserId = req.user!.id;

    try {
      await ensureSchema();
      const storage = getStorageManager();
      if (!storage.isPoolConfigured('site_data')) {
        res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
        return;
      }

      const postsRes = await storage.queryAll(
        'site_data',
        (sql) =>
          mineOnly
            ? sql`
                SELECT id, author_user_id, body, media_kind, media_mime_type, media_file_name,
                       media_size_bytes, (media_object_id IS NOT NULL OR media_base64 IS NOT NULL) AS has_media,
                       duration_minutes, expires_at, created_at
                FROM feed_posts
                WHERE expires_at > NOW()
                  AND author_user_id = ${currentUserId}
                ORDER BY created_at DESC
                LIMIT ${limit}
              `
            : sql`
                SELECT id, author_user_id, body, media_kind, media_mime_type, media_file_name,
                       media_size_bytes, (media_object_id IS NOT NULL OR media_base64 IS NOT NULL) AS has_media,
                       duration_minutes, expires_at, created_at
                FROM feed_posts
                WHERE expires_at > NOW()
                ORDER BY created_at DESC
                LIMIT ${limit * 2}
              `,
        { strict: false }
      );

      const seen = new Set<string>();
      const rawPosts: DbRow[] = [];
      for (const rs of postsRes.results) {
        for (const r of rs.value) {
          const id = String(r.id ?? '');
          if (!id || seen.has(id)) continue;
          seen.add(id);
          rawPosts.push(r as DbRow);
        }
      }

      // Kick off permanent purge of any expired posts in the background
      runInBackground(purgeExpiredFeedPosts());

      if (rawPosts.length === 0) {
        res.json({ posts: [] });
        return;
      }

      rawPosts.sort(
        (a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime()
      );

      let visiblePosts: DbRow[];
      let privacyCtx: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>> | null = null;
      if (mineOnly) {
        visiblePosts = rawPosts;
      } else {
        const authorIds = Array.from(
          new Set(rawPosts.map((p) => String(p.author_user_id ?? '')).filter(Boolean))
        );

        // Apply strict reciprocal feed privacy before fetching reactions/comments
        privacyCtx = await fetchReciprocalPrivacyContext(currentUserId, authorIds);
        const viewerFeedSetting = privacyCtx.viewer?.whoCanSeeFeed ?? 'everyone';
        const viewerVipTier = privacyCtx.viewer?.vipTier ?? 'none';
        visiblePosts = rawPosts.filter((p) => {
          const authorId = String(p.author_user_id ?? '');
          if (!authorId) return false;
          if (authorId === currentUserId) return true;
          const peerSnap = privacyCtx!.peers.get(authorId);
          return canSeeByReciprocalRule({
            viewerSetting: viewerFeedSetting,
            targetSetting: peerSnap?.whoCanSeeFeed ?? 'everyone',
            viewerSavedTarget: privacyCtx!.viewerSavedPeerIds.has(authorId),
            targetSavedViewer: privacyCtx!.peerSavedViewerIds.has(authorId),
            viewerVipTier,
          });
        });
      }

      if (visiblePosts.length === 0) {
        res.json({ posts: [] });
        return;
      }

      const postIds = visiblePosts.map((p) => String(p.id));
      const visibleAuthorIds = Array.from(
        new Set(visiblePosts.map((p) => String(p.author_user_id ?? '')).filter(Boolean))
      );

      const [usersMap, reactionsRes, commentCountsRes] = await Promise.all([
        fetchUsersMapByIds(visibleAuthorIds),
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT post_id, user_id, emoji
            FROM feed_reactions
            WHERE post_id = ANY(${postIds}::uuid[])
          `,
          { strict: false }
        ),
        storage.queryAll(
          'site_data',
          (sql) => sql`
            SELECT post_id, COUNT(*)::int AS cnt
            FROM feed_comments
            WHERE post_id = ANY(${postIds}::uuid[])
            GROUP BY post_id
          `,
          { strict: false }
        ),
      ]);

      // Aggregate reactions cleanly (deduplicated by post_id:user_id across shards)
      const reactionByPostUser = new Map<string, { postId: string; userId: string; emoji: string }>();
      for (const rs of reactionsRes.results) {
        for (const r of rs.value) {
          const postId = String(r.post_id ?? '');
          const userId = String(r.user_id ?? '');
          const emoji = String(r.emoji ?? '');
          if (!postId || !userId || !ALLOWED_REACTION_SET.has(emoji)) continue;
          reactionByPostUser.set(`${postId}:${userId}`, { postId, userId, emoji });
        }
      }

      const reactionCountsMap = new Map<string, Record<string, number>>();
      const myReactionMap = new Map<string, string>();
      const totalReactionsMap = new Map<string, number>();

      for (const entry of reactionByPostUser.values()) {
        const counts = reactionCountsMap.get(entry.postId) ?? {};
        counts[entry.emoji] = (counts[entry.emoji] ?? 0) + 1;
        reactionCountsMap.set(entry.postId, counts);
        totalReactionsMap.set(entry.postId, (totalReactionsMap.get(entry.postId) ?? 0) + 1);
        if (entry.userId === currentUserId) {
          myReactionMap.set(entry.postId, entry.emoji);
        }
      }

      const commentCountsMap = new Map<string, number>();
      for (const rs of commentCountsRes.results) {
        for (const r of rs.value) {
          const postId = String(r.post_id ?? '');
          const cnt = Number(r.cnt ?? 0);
          commentCountsMap.set(postId, (commentCountsMap.get(postId) ?? 0) + cnt);
        }
      }

      const authorResolveOptions = privacyCtx
        ? {
            contactNicknames: privacyCtx.viewerContactNicknames,
            peerSavedViewerIds: privacyCtx.peerSavedViewerIds,
            viewerVipTier: privacyCtx.viewer?.vipTier ?? 'none',
          }
        : undefined;

      const posts = visiblePosts
        .map((p) => {
          const id = String(p.id);
          const authorId = String(p.author_user_id ?? '');
          const author = resolveAuthorInfo(authorId, currentUserId, usersMap, authorResolveOptions);
          const hasMedia = Boolean(p.has_media && (p.media_kind === 'image' || p.media_kind === 'video'));
          return {
            id,
            text: String(p.body ?? ''),
            media: hasMedia
              ? {
                  kind: p.media_kind as 'image' | 'video',
                  mimeType: String(p.media_mime_type ?? ''),
                  fileName: String(p.media_file_name ?? ''),
                  sizeBytes: Number(p.media_size_bytes ?? 0),
                  url: `/api/feed/posts/${id}/media`,
                }
              : null,
            durationMinutes: Number(p.duration_minutes ?? 60),
            expiresAt: toIso(p.expires_at),
            createdAt: toIso(p.created_at),
            author,
            reactionCounts: reactionCountsMap.get(id) ?? {},
            totalReactions: totalReactionsMap.get(id) ?? 0,
            myReaction: myReactionMap.get(id) ?? null,
            commentsCount: commentCountsMap.get(id) ?? 0,
          };
        })
        .filter((post) => {
          if (!searchLower) return true;
          return (
            post.text.toLowerCase().includes(searchLower) ||
            post.author.displayName.toLowerCase().includes(searchLower) ||
            post.author.numioNumber.toLowerCase().includes(searchLower)
          );
        })
        .slice(0, limit);

      res.json({ posts });
    } catch (err) {
      handleFeedError(res, err, 'تعذر تحميل المستجدات.');
    }
  });

  // Create a new feed post (text only, or image/video with or without text, 1 min to 14 days)
  app.post('/api/feed/posts', requireAuth, async (req: Request, res: Response) => {
    const parsed = createPostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات المنشور غير صالحة.' });
      return;
    }

    const cleanText = parsed.data.text.trim();
    const mediaInput = parsed.data.media ?? null;
    if (!cleanText && !mediaInput) {
      res.status(400).json({ error: 'أضف نصاً أو صورة أو فيديو لنشر المستجد.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      if (!storage.isPoolConfigured('site_data')) {
        res.status(503).json({ error: getStorageUnavailableMessage('site_data') });
        return;
      }

      let mediaKind: 'image' | 'video' | null = null;
      let mediaMimeType: string | null = null;
      let mediaFileName: string | null = null;
      let mediaSizeBytes: number | null = null;
      let mediaObjectId: string | null = null;
      let mediaShardId: string | null = null;
      let mediaBase64: string | null = null;

      if (mediaInput) {
        const validated = validateIncomingAttachment({
          kind: mediaInput.kind,
          fileName: mediaInput.fileName,
          mimeType: mediaInput.mimeType,
          dataBase64: mediaInput.dataBase64,
        });
        if (!validated.ok) {
          res.status(400).json({ error: validated.error });
          return;
        }
        const v = validated.value;
        mediaKind = mediaInput.kind;
        mediaMimeType = v.mimeType;
        mediaFileName = v.fileName;
        mediaSizeBytes = v.sizeBytes;

        if (storage.isPoolConfigured('site_media')) {
          const buffer = Buffer.from(v.contentBase64, 'base64');
          const stored = await storage.storeMedia({
            poolGroup: 'site_media',
            buffer,
            fileName: v.fileName,
            mimeType: v.mimeType,
          });
          mediaObjectId = stored.objectId;
          mediaShardId = stored.shardId;
        } else {
          mediaBase64 = v.contentBase64;
        }
      }

      const postId = crypto.randomUUID();
      const durationMinutes = parsed.data.durationMinutes;
      const nowMs = Date.now();
      const createdAtIso = new Date(nowMs).toISOString();
      const expiresAtIso = new Date(nowMs + durationMinutes * 60_000).toISOString();
      const authorId = req.user!.id;

      await storage.write({
        poolGroup: 'site_data',
        entityType: 'feed_post',
        recordId: postId,
        idempotencyKey: `feed-post:${postId}`,
        payloadSizeBytes: Buffer.byteLength(cleanText, 'utf8') + (mediaBase64?.length ?? 256),
        writeFn: async ({ client }) => {
          if (!client) throw new DatabaseConfigError(MISSING_STORAGE_CONFIG_MESSAGE);
          await client`
            INSERT INTO feed_posts (
              id, author_user_id, body, media_kind, media_mime_type, media_file_name,
              media_size_bytes, media_object_id, media_shard_id, media_base64,
              duration_minutes, expires_at, created_at
            )
            VALUES (
              ${postId}, ${authorId}, ${cleanText}, ${mediaKind}, ${mediaMimeType}, ${mediaFileName},
              ${mediaSizeBytes}, ${mediaObjectId}, ${mediaShardId}, ${mediaBase64},
              ${durationMinutes}, ${expiresAtIso}::timestamptz, ${createdAtIso}::timestamptz
            )
          `;
          return postId;
        },
      });

      const rawAuthorName = req.user!.displayName.trim();
      const isNamedSelf =
        Boolean(req.user!.isNamedAccount) &&
        Boolean(rawAuthorName) &&
        rawAuthorName !== req.user!.numioNumber;
      const authorLabel = isNamedSelf ? rawAuthorName : req.user!.numioNumber;
      res.status(201).json({
        post: {
          id: postId,
          text: cleanText,
          media: mediaKind
            ? {
                kind: mediaKind,
                mimeType: mediaMimeType ?? '',
                fileName: mediaFileName ?? '',
                sizeBytes: mediaSizeBytes ?? 0,
                url: `/api/feed/posts/${postId}/media`,
              }
            : null,
          durationMinutes,
          expiresAt: expiresAtIso,
          createdAt: createdAtIso,
          author: {
            id: authorId,
            numioNumber: req.user!.numioNumber,
            displayName: authorLabel,
            initials: isNamedSelf ? authorLabel.slice(0, 1).toUpperCase() || 'S' : 'S',
            isVerified: Boolean(req.user!.isVerified),
            isNamedAccount: Boolean(req.user!.isNamedAccount),
            isSavedContact: false,
            showSecondaryNumber: isNamedSelf,
            avatarUrl: req.user!.avatarUrl ?? null,
            isMe: true,
          },
          reactionCounts: {},
          totalReactions: 0,
          myReaction: null,
          commentsCount: 0,
        },
      });

      // Keep DB clean of expired posts asynchronously
      runInBackground(purgeExpiredFeedPosts());
    } catch (err) {
      handleFeedError(res, err, 'تعذر نشر المستجد.');
    }
  });

  // Stream feed post media (rejects and purges expired posts)
  app.get('/api/feed/posts/:id/media', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const found = await findActiveFeedPost(postId);
      if (!found) {
        res.status(404).json({ error: 'المنشور غير موجود.' });
        return;
      }
      if (found.expired) {
        runInBackground(
          deleteFeedPostCascade(
            postId,
            found.nodeId,
            found.row.media_object_id ? String(found.row.media_object_id) : null
          )
        );
        res.status(404).json({ error: 'انتهت مدة هذا المنشور وتم حذفه.' });
        return;
      }

      const row = found.row;
      const allowed = await canViewerAccessFeedAuthor(req.user!.id, String(row.author_user_id ?? ''));
      if (!allowed) {
        res.status(403).json({ error: 'لا يمكنك عرض هذا المنشور بسبب إعدادات خصوصية المستجدات.' });
        return;
      }
      if (!row.media_kind) {
        res.status(404).json({ error: 'لا يوجد مرفق لهذا المنشور.' });
        return;
      }

      let bytes: Buffer;
      if (row.media_object_id) {
        const media = await getStorageManager().readMedia({
          poolGroup: 'site_media',
          objectId: String(row.media_object_id),
        });
        if (!media) {
          res.status(404).json({ error: 'ملف الوسائط غير متوفر.' });
          return;
        }
        bytes = media.buffer;
      } else if (row.media_base64) {
        bytes = Buffer.from(String(row.media_base64), 'base64');
      } else {
        res.status(404).json({ error: 'ملف الوسائط غير متوفر.' });
        return;
      }

      const mimeType = String(row.media_mime_type || 'application/octet-stream');
      const fileName = String(row.media_file_name || 'media');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(bytes.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('Content-Disposition', buildSafeContentDisposition(fileName, true));
      res.end(bytes);
    } catch (err) {
      handleFeedError(res, err, 'تعذر تحميل وسائط المنشور.');
    }
  });

  // Update an active feed post (author only: text, durationMinutes, and/or media)
  app.patch('/api/feed/posts/:id', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }
    const parsed = updatePostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'بيانات التعديل غير صالحة.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findActiveFeedPost(postId);
      if (!found || found.expired) {
        if (found?.expired) {
          runInBackground(
            deleteFeedPostCascade(
              postId,
              found.nodeId,
              found.row.media_object_id ? String(found.row.media_object_id) : null
            )
          );
        }
        res.status(404).json({ error: 'المنشور غير موجود أو انتهت مدته.' });
        return;
      }

      const row = found.row;
      const currentUserId = req.user!.id;
      if (String(row.author_user_id) !== currentUserId) {
        res.status(403).json({ error: 'يمكنك تعديل منشوراتك أنت فقط.' });
        return;
      }

      const oldMediaObjectId = row.media_object_id ? String(row.media_object_id) : null;
      let nextText = parsed.data.text !== undefined ? parsed.data.text.trim() : String(row.body ?? '').trim();
      let nextMediaKind: 'image' | 'video' | null =
        row.media_kind === 'image' || row.media_kind === 'video' ? row.media_kind : null;
      let nextMediaMimeType: string | null = row.media_mime_type ? String(row.media_mime_type) : null;
      let nextMediaFileName: string | null = row.media_file_name ? String(row.media_file_name) : null;
      let nextMediaSizeBytes: number | null =
        row.media_size_bytes != null ? Number(row.media_size_bytes) : null;
      let nextMediaObjectId: string | null = oldMediaObjectId;
      let nextMediaShardId: string | null = row.media_shard_id ? String(row.media_shard_id) : null;
      let nextMediaBase64: string | null = row.media_base64 ? String(row.media_base64) : null;
      let replacedOrRemovedOldMediaId: string | null = null;

      if (parsed.data.media) {
        const validated = validateIncomingAttachment({
          kind: parsed.data.media.kind,
          fileName: parsed.data.media.fileName,
          mimeType: parsed.data.media.mimeType,
          dataBase64: parsed.data.media.dataBase64,
        });
        if (!validated.ok) {
          res.status(400).json({ error: validated.error });
          return;
        }
        const v = validated.value;
        nextMediaKind = parsed.data.media.kind;
        nextMediaMimeType = v.mimeType;
        nextMediaFileName = v.fileName;
        nextMediaSizeBytes = v.sizeBytes;
        if (oldMediaObjectId) replacedOrRemovedOldMediaId = oldMediaObjectId;
        if (storage.isPoolConfigured('site_media')) {
          const buffer = Buffer.from(v.contentBase64, 'base64');
          const stored = await storage.storeMedia({
            poolGroup: 'site_media',
            buffer,
            fileName: v.fileName,
            mimeType: v.mimeType,
          });
          nextMediaObjectId = stored.objectId;
          nextMediaShardId = stored.shardId;
          nextMediaBase64 = null;
        } else {
          nextMediaObjectId = null;
          nextMediaShardId = null;
          nextMediaBase64 = v.contentBase64;
        }
      } else if (parsed.data.removeMedia || parsed.data.media === null) {
        if (oldMediaObjectId) replacedOrRemovedOldMediaId = oldMediaObjectId;
        nextMediaKind = null;
        nextMediaMimeType = null;
        nextMediaFileName = null;
        nextMediaSizeBytes = null;
        nextMediaObjectId = null;
        nextMediaShardId = null;
        nextMediaBase64 = null;
      }

      if (!nextText && !nextMediaKind) {
        res.status(400).json({ error: 'أضف نصاً أو صورة أو فيديو للمستجد.' });
        return;
      }

      const nextDurationMinutes =
        parsed.data.durationMinutes !== undefined
          ? parsed.data.durationMinutes
          : Number(row.duration_minutes ?? 60);
      const nextExpiresAtIso =
        parsed.data.durationMinutes !== undefined
          ? new Date(Date.now() + parsed.data.durationMinutes * 60_000).toISOString()
          : toIso(row.expires_at);

      await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        UPDATE feed_posts
        SET body = ${nextText},
            media_kind = ${nextMediaKind},
            media_mime_type = ${nextMediaMimeType},
            media_file_name = ${nextMediaFileName},
            media_size_bytes = ${nextMediaSizeBytes},
            media_object_id = ${nextMediaObjectId},
            media_shard_id = ${nextMediaShardId},
            media_base64 = ${nextMediaBase64},
            duration_minutes = ${nextDurationMinutes},
            expires_at = ${nextExpiresAtIso}::timestamptz
        WHERE id = ${postId}
      `);

      if (replacedOrRemovedOldMediaId && storage.isPoolConfigured('site_media')) {
        const oldId = replacedOrRemovedOldMediaId;
        runInBackground(
          (async () => {
            const [attRef, feedRef] = await Promise.all([
              storage.queryAll(
                'site_data',
                (sql) =>
                  sql`SELECT 1 FROM message_attachments WHERE media_object_id = ${oldId} LIMIT 1`,
                { strict: false }
              ),
              storage.queryAll(
                'site_data',
                (sql) =>
                  sql`SELECT 1 FROM feed_posts WHERE media_object_id = ${oldId} LIMIT 1`,
                { strict: false }
              ),
            ]);
            const stillUsed =
              attRef.results.some((r) => r.value.length > 0) ||
              feedRef.results.some((r) => r.value.length > 0);
            if (!stillUsed) {
              await storage
                .deleteMedia({ poolGroup: 'site_media', objectId: oldId })
                .catch(() => {});
            }
          })()
        );
      }

      const [reactionsRows, commentCountRows] = await Promise.all([
        storage.executeOnNode(
          'site_data',
          found.nodeId,
          'read',
          (sql) => sql`SELECT user_id, emoji FROM feed_reactions WHERE post_id = ${postId}`
        ),
        storage.executeOnNode(
          'site_data',
          found.nodeId,
          'read',
          (sql) => sql`SELECT COUNT(*)::int AS cnt FROM feed_comments WHERE post_id = ${postId}`
        ),
      ]);

      const reactionCounts: Record<string, number> = {};
      let totalReactions = 0;
      let myReaction: string | null = null;
      for (const r of reactionsRows as DbRow[]) {
        const e = String(r.emoji ?? '');
        if (!ALLOWED_REACTION_SET.has(e)) continue;
        reactionCounts[e] = (reactionCounts[e] ?? 0) + 1;
        totalReactions += 1;
        if (String(r.user_id ?? '') === currentUserId) {
          myReaction = e;
        }
      }
      const commentsCount = Number((commentCountRows[0] as DbRow | undefined)?.cnt ?? 0);
      const rawAuthorName = req.user!.displayName.trim();
      const isNamedSelf =
        Boolean(req.user!.isNamedAccount) &&
        Boolean(rawAuthorName) &&
        rawAuthorName !== req.user!.numioNumber;
      const authorLabel = isNamedSelf ? rawAuthorName : req.user!.numioNumber;

      res.json({
        post: {
          id: postId,
          text: nextText,
          media: nextMediaKind
            ? {
                kind: nextMediaKind,
                mimeType: nextMediaMimeType ?? '',
                fileName: nextMediaFileName ?? '',
                sizeBytes: nextMediaSizeBytes ?? 0,
                url: `/api/feed/posts/${postId}/media?t=${Date.now()}`,
              }
            : null,
          durationMinutes: nextDurationMinutes,
          expiresAt: nextExpiresAtIso,
          createdAt: toIso(row.created_at),
          author: {
            id: currentUserId,
            numioNumber: req.user!.numioNumber,
            displayName: authorLabel,
            initials: isNamedSelf ? authorLabel.slice(0, 1).toUpperCase() || 'S' : 'S',
            isVerified: Boolean(req.user!.isVerified),
            isNamedAccount: Boolean(req.user!.isNamedAccount),
            isSavedContact: false,
            showSecondaryNumber: isNamedSelf,
            avatarUrl: req.user!.avatarUrl ?? null,
            isMe: true,
          },
          reactionCounts,
          totalReactions,
          myReaction,
          commentsCount,
        },
      });
    } catch (err) {
      handleFeedError(res, err, 'تعذر تعديل المستجد.');
    }
  });

  // Delete a feed post permanently (author only)
  app.delete('/api/feed/posts/:id', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const found = await findActiveFeedPost(postId);
      if (!found) {
        res.status(404).json({ error: 'المنشور غير موجود.' });
        return;
      }
      if (String(found.row.author_user_id) !== req.user!.id) {
        res.status(403).json({ error: 'يمكنك حذف منشوراتك أنت فقط.' });
        return;
      }
      const mediaObjectId = found.row.media_object_id ? String(found.row.media_object_id) : null;
      await deleteFeedPostCascade(postId, found.nodeId, mediaObjectId);
      res.json({ ok: true });
    } catch (err) {
      handleFeedError(res, err, 'تعذر حذف المنشور.');
    }
  });

  // Toggle or switch reaction on a feed post
  app.post('/api/feed/posts/:id/react', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }
    const parsed = reactSchema.safeParse(req.body);
    if (!parsed.success || !ALLOWED_REACTION_SET.has(parsed.data.emoji)) {
      res.status(400).json({ error: 'رمز التفاعل غير مدعوم.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findActiveFeedPost(postId);
      if (!found || found.expired) {
        if (found?.expired) {
          runInBackground(
            deleteFeedPostCascade(
              postId,
              found.nodeId,
              found.row.media_object_id ? String(found.row.media_object_id) : null
            )
          );
        }
        res.status(404).json({ error: 'المنشور غير موجود أو انتهت مدته.' });
        return;
      }

      const userId = req.user!.id;
      const allowed = await canViewerAccessFeedAuthor(userId, String(found.row.author_user_id ?? ''));
      if (!allowed) {
        res.status(403).json({ error: 'لا يمكنك التفاعل مع هذا المنشور بسبب إعدادات خصوصية المستجدات.' });
        return;
      }
      const emoji = parsed.data.emoji;
      const existingRows = (await storage.executeOnNode(
        'site_data',
        found.nodeId,
        'read',
        (sql) => sql`
          SELECT emoji FROM feed_reactions
          WHERE post_id = ${postId} AND user_id = ${userId}
          LIMIT 1
        `
      )) as DbRow[];

      const prevEmoji = existingRows[0]?.emoji ? String(existingRows[0].emoji) : null;
      let myReaction: string | null = emoji;

      if (prevEmoji === emoji) {
        await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          DELETE FROM feed_reactions WHERE post_id = ${postId} AND user_id = ${userId}
        `);
        myReaction = null;
      } else {
        await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          INSERT INTO feed_reactions (post_id, user_id, emoji, created_at)
          VALUES (${postId}, ${userId}, ${emoji}, NOW())
          ON CONFLICT (post_id, user_id) DO UPDATE
          SET emoji = EXCLUDED.emoji, created_at = NOW()
        `);
      }

      const countsRows = (await storage.executeOnNode(
        'site_data',
        found.nodeId,
        'read',
        (sql) => sql`
          SELECT emoji, COUNT(*)::int AS cnt
          FROM feed_reactions
          WHERE post_id = ${postId}
          GROUP BY emoji
        `
      )) as DbRow[];

      const reactionCounts: Record<string, number> = {};
      let totalReactions = 0;
      for (const r of countsRows) {
        const e = String(r.emoji ?? '');
        const cnt = Number(r.cnt ?? 0);
        if (!ALLOWED_REACTION_SET.has(e) || cnt <= 0) continue;
        reactionCounts[e] = cnt;
        totalReactions += cnt;
      }

      res.json({ reactionCounts, totalReactions, myReaction });
    } catch (err) {
      handleFeedError(res, err, 'تعذر حفظ التفاعل.');
    }
  });

  // List comments for an active post
  app.get('/api/feed/posts/:id/comments', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findActiveFeedPost(postId);
      if (!found || found.expired) {
        res.status(404).json({ error: 'المنشور غير موجود أو انتهت مدته.' });
        return;
      }
      const allowed = await canViewerAccessFeedAuthor(
        req.user!.id,
        String(found.row.author_user_id ?? '')
      );
      if (!allowed) {
        res.status(403).json({ error: 'لا يمكنك عرض تعليقات هذا المنشور بسبب إعدادات خصوصية المستجدات.' });
        return;
      }

      const rows = (await storage.executeOnNode(
        'site_data',
        found.nodeId,
        'read',
        (sql) => sql`
          SELECT id, post_id, author_user_id, body, created_at
          FROM feed_comments
          WHERE post_id = ${postId}
          ORDER BY created_at ASC
          LIMIT 200
        `
      )) as DbRow[];

      const currentUserId = req.user!.id;
      const authorIds = Array.from(
        new Set(rows.map((r) => String(r.author_user_id ?? '')).filter(Boolean))
      );
      const [usersMap, commentsPrivacyCtx] = await Promise.all([
        fetchUsersMapByIds(authorIds),
        fetchReciprocalPrivacyContext(currentUserId, authorIds),
      ]);
      const postAuthorId = String(found.row.author_user_id ?? '');

      res.json({
        comments: rows.map((r) => {
          const authorId = String(r.author_user_id ?? '');
          return {
            id: String(r.id),
            postId,
            text: String(r.body ?? ''),
            createdAt: toIso(r.created_at),
            canDelete: authorId === currentUserId || postAuthorId === currentUserId,
            author: resolveAuthorInfo(authorId, currentUserId, usersMap, {
              contactNicknames: commentsPrivacyCtx.viewerContactNicknames,
              peerSavedViewerIds: commentsPrivacyCtx.peerSavedViewerIds,
              viewerVipTier: commentsPrivacyCtx.viewer?.vipTier ?? 'none',
            }),
          };
        }),
      });
    } catch (err) {
      handleFeedError(res, err, 'تعذر تحميل التعليقات.');
    }
  });

  // Add a comment to an active post
  app.post('/api/feed/posts/:id/comments', requireAuth, async (req: Request, res: Response) => {
    const postId = String(req.params.id ?? '').trim();
    if (!UUID_REGEX.test(postId)) {
      res.status(400).json({ error: 'معرّف المنشور غير صالح.' });
      return;
    }
    const parsed = commentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'نص التعليق غير صالح.' });
      return;
    }

    try {
      await ensureSchema();
      const storage = getStorageManager();
      const found = await findActiveFeedPost(postId);
      if (!found || found.expired) {
        if (found?.expired) {
          runInBackground(
            deleteFeedPostCascade(
              postId,
              found.nodeId,
              found.row.media_object_id ? String(found.row.media_object_id) : null
            )
          );
        }
        res.status(404).json({ error: 'المنشور غير موجود أو انتهت مدته.' });
        return;
      }
      const allowed = await canViewerAccessFeedAuthor(
        req.user!.id,
        String(found.row.author_user_id ?? '')
      );
      if (!allowed) {
        res.status(403).json({ error: 'لا يمكنك التعليق على هذا المنشور بسبب إعدادات خصوصية المستجدات.' });
        return;
      }

      const commentId = crypto.randomUUID();
      const authorId = req.user!.id;
      const inserted = await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
        INSERT INTO feed_comments (id, post_id, author_user_id, body, created_at)
        VALUES (${commentId}, ${postId}, ${authorId}, ${parsed.data.text}, NOW())
        RETURNING id, post_id, body, created_at
      `);
      const row = inserted[0];
      const rawAuthorName = req.user!.displayName.trim();
      const isNamedSelf =
        Boolean(req.user!.isNamedAccount) &&
        Boolean(rawAuthorName) &&
        rawAuthorName !== req.user!.numioNumber;
      const authorLabel = isNamedSelf ? rawAuthorName : req.user!.numioNumber;

      res.status(201).json({
        comment: {
          id: String(row.id),
          postId,
          text: String(row.body ?? ''),
          createdAt: toIso(row.created_at),
          canDelete: true,
          author: {
            id: authorId,
            numioNumber: req.user!.numioNumber,
            displayName: authorLabel,
            initials: isNamedSelf ? authorLabel.slice(0, 1).toUpperCase() || 'S' : 'S',
            isVerified: Boolean(req.user!.isVerified),
            isNamedAccount: Boolean(req.user!.isNamedAccount),
            isSavedContact: false,
            showSecondaryNumber: isNamedSelf,
            avatarUrl: req.user!.avatarUrl ?? null,
            isMe: true,
          },
        },
      });
    } catch (err) {
      handleFeedError(res, err, 'تعذر إضافة التعليق.');
    }
  });

  // Delete a comment (comment author or post author)
  app.delete(
    '/api/feed/posts/:postId/comments/:commentId',
    requireAuth,
    async (req: Request, res: Response) => {
      const postId = String(req.params.postId ?? '').trim();
      const commentId = String(req.params.commentId ?? '').trim();
      if (!UUID_REGEX.test(postId) || !UUID_REGEX.test(commentId)) {
        res.status(400).json({ error: 'معرّف غير صالح.' });
        return;
      }

      try {
        await ensureSchema();
        const storage = getStorageManager();
        const found = await findActiveFeedPost(postId);
        if (!found) {
          res.status(404).json({ error: 'المنشور غير موجود.' });
          return;
        }

        const cRows = (await storage.executeOnNode(
          'site_data',
          found.nodeId,
          'read',
          (sql) => sql`
            SELECT id, author_user_id FROM feed_comments
            WHERE id = ${commentId} AND post_id = ${postId}
            LIMIT 1
          `
        )) as DbRow[];
        if (cRows.length === 0) {
          res.status(404).json({ error: 'التعليق غير موجود.' });
          return;
        }

        const currentUserId = req.user!.id;
        const isCommentAuthor = String(cRows[0].author_user_id) === currentUserId;
        const isPostAuthor = String(found.row.author_user_id) === currentUserId;
        if (!isCommentAuthor && !isPostAuthor) {
          res.status(403).json({ error: 'لا تملك صلاحية حذف هذا التعليق.' });
          return;
        }

        await storage.executeOnNode('site_data', found.nodeId, 'write', (sql) => sql`
          DELETE FROM feed_comments WHERE id = ${commentId} AND post_id = ${postId}
        `);
        res.json({ ok: true });
      } catch (err) {
        handleFeedError(res, err, 'تعذر حذف التعليق.');
      }
    }
  );

  // Suppress unused param lint warning while keeping signature aligned with registerGroupRoutes
  void realtime;
}
