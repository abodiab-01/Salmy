import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { ensurePanelSchema, getStorageManager, isPanelDatabaseConfigured } from './db.ts';

export type ActivityCategory =
  | 'auth'
  | 'navigation'
  | 'message'
  | 'call'
  | 'media'
  | 'contact'
  | 'group'
  | 'feed'
  | 'support'
  | 'account'
  | 'ui'
  | 'connection'
  | 'api';

export type ActivitySource = 'server' | 'ws' | 'client';
export type ActivityLevel = 'info' | 'action' | 'warn' | 'error';

export interface ActivityEventMeta {
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
}

export interface ActivityEvent {
  id: string;
  userId: string;
  numioNumber: string;
  category: ActivityCategory;
  source: ActivitySource;
  level: ActivityLevel;
  action: string;
  actionEn: string;
  detail?: string;
  meta?: ActivityEventMeta;
  createdAt: string;
}

export interface ActivityWatchInfo {
  userId: string;
  numioNumber: string;
  displayName: string;
  startedAt: string;
  startedBy?: string | null;
  logCount?: number;
  lastEventAt?: string | null;
}

type ActivityListener = (event: ActivityEvent) => void;

const VALID_CATEGORIES = new Set<ActivityCategory>([
  'auth',
  'navigation',
  'message',
  'call',
  'media',
  'contact',
  'group',
  'feed',
  'support',
  'account',
  'ui',
  'connection',
  'api',
]);

const VALID_LEVELS = new Set<ActivityLevel>(['info', 'action', 'warn', 'error']);

const watchersByUserId = new Map<string, Set<ActivityListener>>();
const recordingTargets = new Map<string, ActivityWatchInfo>();
let recordingHydrated = false;
let hydratePromise: Promise<void> | null = null;

function sanitizeControlChars(value: string, maxLen: number): string {
  // Strip ASCII control characters except standard space, trim and clamp length
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function sanitizeActivityText(raw: unknown, maxLen = 220): string {
  if (typeof raw !== 'string') return '';
  return sanitizeControlChars(raw, maxLen);
}

export function normalizeActivityCategory(raw: unknown, fallback: ActivityCategory = 'ui'): ActivityCategory {
  if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as ActivityCategory)) {
    return raw as ActivityCategory;
  }
  return fallback;
}

export function normalizeActivityLevel(raw: unknown, fallback: ActivityLevel = 'info'): ActivityLevel {
  if (typeof raw === 'string' && VALID_LEVELS.has(raw as ActivityLevel)) {
    return raw as ActivityLevel;
  }
  return fallback;
}

export async function ensureActivityWatchesHydrated(): Promise<void> {
  if (recordingHydrated || !isPanelDatabaseConfigured()) return;
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      await ensurePanelSchema();
      const storage = getStorageManager();
      const primary = storage.getPrimaryNode('panel_data');
      const rows = await storage.executeOnNode(
        'panel_data',
        primary.nodeId,
        'read',
        (sql) => sql`
          SELECT user_id, numio_number, display_name, started_at, started_by
          FROM admin_activity_watches
          WHERE enabled = TRUE
        `
      );
      recordingTargets.clear();
      for (const row of rows) {
        const userId = String(row.user_id);
        recordingTargets.set(userId, {
          userId,
          numioNumber: String(row.numio_number ?? ''),
          displayName: String(row.display_name ?? ''),
          startedAt: row.started_at ? new Date(String(row.started_at)).toISOString() : new Date().toISOString(),
          startedBy: row.started_by ? String(row.started_by) : null,
        });
      }
      recordingHydrated = true;
    } catch {
      // Non-fatal: will retry on next explicit request
    } finally {
      hydratePromise = null;
    }
  })();
  return hydratePromise;
}

export function isUserWatchedLive(userId: string): boolean {
  const set = watchersByUserId.get(userId);
  return Boolean(set && set.size > 0);
}

export function isUserRecordingInBackground(userId: string): boolean {
  return recordingTargets.has(userId);
}

export function isUserMonitored(userId: string): boolean {
  return isUserWatchedLive(userId) || isUserRecordingInBackground(userId);
}

export function subscribeUserActivity(userId: string, listener: ActivityListener): () => void {
  let set = watchersByUserId.get(userId);
  if (!set) {
    set = new Set();
    watchersByUserId.set(userId, set);
  }
  set.add(listener);
  return () => {
    const existing = watchersByUserId.get(userId);
    if (!existing) return;
    existing.delete(listener);
    if (existing.size === 0) {
      watchersByUserId.delete(userId);
    }
  };
}

export async function setBackgroundActivityWatch(params: {
  userId: string;
  numioNumber: string;
  displayName: string;
  enabled: boolean;
  startedBy?: string | null;
}): Promise<ActivityWatchInfo | null> {
  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const nowIso = new Date().toISOString();

  if (params.enabled) {
    await storage.executeOnNode('panel_data', primary.nodeId, 'write', (sql) => sql`
      INSERT INTO admin_activity_watches (user_id, numio_number, display_name, enabled, started_by, started_at, updated_at)
      VALUES (${params.userId}, ${params.numioNumber}, ${params.displayName}, TRUE, ${params.startedBy ?? null}, ${nowIso}, ${nowIso})
      ON CONFLICT (user_id) DO UPDATE SET
        numio_number = EXCLUDED.numio_number,
        display_name = EXCLUDED.display_name,
        enabled = TRUE,
        started_by = EXCLUDED.started_by,
        started_at = CASE WHEN admin_activity_watches.enabled THEN admin_activity_watches.started_at ELSE EXCLUDED.started_at END,
        updated_at = EXCLUDED.updated_at
    `);
    const info: ActivityWatchInfo = {
      userId: params.userId,
      numioNumber: params.numioNumber,
      displayName: params.displayName,
      startedAt: recordingTargets.get(params.userId)?.startedAt ?? nowIso,
      startedBy: params.startedBy ?? null,
    };
    recordingTargets.set(params.userId, info);
    recordingHydrated = true;
    return info;
  }

  await storage.executeOnNode('panel_data', primary.nodeId, 'write', (sql) => sql`
    UPDATE admin_activity_watches
    SET enabled = FALSE, updated_at = ${nowIso}
    WHERE user_id = ${params.userId}
  `);
  recordingTargets.delete(params.userId);
  recordingHydrated = true;
  return null;
}

export async function listBackgroundActivityWatches(): Promise<ActivityWatchInfo[]> {
  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'read', (sql) => sql`
    SELECT
      w.user_id,
      w.numio_number,
      w.display_name,
      w.started_at,
      w.started_by,
      COUNT(l.id)::int AS log_count,
      MAX(l.created_at) AS last_event_at
    FROM admin_activity_watches w
    LEFT JOIN admin_activity_logs l ON l.user_id = w.user_id
    WHERE w.enabled = TRUE
    GROUP BY w.user_id, w.numio_number, w.display_name, w.started_at, w.started_by
    ORDER BY w.started_at DESC
  `);

  const watches: ActivityWatchInfo[] = [];
  for (const row of rows) {
    const info: ActivityWatchInfo = {
      userId: String(row.user_id),
      numioNumber: String(row.numio_number ?? ''),
      displayName: String(row.display_name ?? ''),
      startedAt: row.started_at ? new Date(String(row.started_at)).toISOString() : new Date().toISOString(),
      startedBy: row.started_by ? String(row.started_by) : null,
      logCount: Number(row.log_count ?? 0),
      lastEventAt: row.last_event_at ? new Date(String(row.last_event_at)).toISOString() : null,
    };
    watches.push(info);
    recordingTargets.set(info.userId, info);
  }
  recordingHydrated = true;
  return watches;
}

export async function listSavedActivityLogsSummary(): Promise<
  Array<{ userId: string; numioNumber: string; displayName: string; logCount: number; lastEventAt: string; recording: boolean }>
> {
  await ensurePanelSchema();
  await ensureActivityWatchesHydrated();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'read', (sql) => sql`
    SELECT
      l.user_id,
      MAX(l.numio_number) AS numio_number,
      COALESCE(MAX(w.display_name), '') AS display_name,
      COUNT(l.id)::int AS log_count,
      MAX(l.created_at) AS last_event_at,
      COALESCE(BOOL_OR(w.enabled), FALSE) AS recording
    FROM admin_activity_logs l
    LEFT JOIN admin_activity_watches w ON w.user_id = l.user_id
    GROUP BY l.user_id
    ORDER BY MAX(l.created_at) DESC
    LIMIT 100
  `);
  return rows.map((row) => ({
    userId: String(row.user_id),
    numioNumber: String(row.numio_number ?? ''),
    displayName: String(row.display_name ?? ''),
    logCount: Number(row.log_count ?? 0),
    lastEventAt: row.last_event_at ? new Date(String(row.last_event_at)).toISOString() : new Date().toISOString(),
    recording: Boolean(row.recording),
  }));
}

export async function fetchSavedActivityLogs(params: {
  userId: string;
  limit?: number;
}): Promise<ActivityEvent[]> {
  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const safeLimit = Math.min(2000, Math.max(1, Math.floor(params.limit ?? 500)));

  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'read', (sql) => sql`
    SELECT id, user_id, numio_number, category, source, level, action, action_en, detail, meta, created_at
    FROM (
      SELECT id, user_id, numio_number, category, source, level, action, action_en, detail, meta, created_at
      FROM admin_activity_logs
      WHERE user_id = ${params.userId}
      ORDER BY created_at DESC
      LIMIT ${safeLimit}
    ) recent
    ORDER BY created_at ASC
  `);

  return rows.map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    numioNumber: String(row.numio_number ?? ''),
    category: normalizeActivityCategory(row.category, 'api'),
    source: (row.source === 'ws' || row.source === 'client' ? row.source : 'server') as ActivitySource,
    level: normalizeActivityLevel(row.level, 'info'),
    action: String(row.action ?? ''),
    actionEn: String(row.action_en ?? row.action ?? ''),
    detail: row.detail ? String(row.detail) : undefined,
    meta: row.meta && typeof row.meta === 'object' ? (row.meta as ActivityEventMeta) : undefined,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
  }));
}

export async function deleteSavedActivityLogs(userId: string): Promise<number> {
  await ensurePanelSchema();
  const storage = getStorageManager();
  const primary = storage.getPrimaryNode('panel_data');
  const rows = await storage.executeOnNode('panel_data', primary.nodeId, 'write', (sql) => sql`
    DELETE FROM admin_activity_logs WHERE user_id = ${userId} RETURNING id
  `);
  return rows.length;
}

function persistEventInBackground(event: ActivityEvent): void {
  if (!isPanelDatabaseConfigured()) return;
  const metaJson = JSON.stringify(event.meta ?? {});
  const detailVal = event.detail ?? null;

  void (async () => {
    try {
      await ensurePanelSchema();
      const storage = getStorageManager();
      const primary = storage.getPrimaryNode('panel_data');
      await storage.executeOnNode('panel_data', primary.nodeId, 'write', (sql) => sql`
        INSERT INTO admin_activity_logs (
          id, user_id, numio_number, category, source, level, action, action_en, detail, meta, created_at
        )
        VALUES (
          ${event.id},
          ${event.userId},
          ${event.numioNumber},
          ${event.category},
          ${event.source},
          ${event.level},
          ${event.action},
          ${event.actionEn},
          ${detailVal},
          ${metaJson}::jsonb,
          ${event.createdAt}
        )
      `);
    } catch {
      // Never break user traffic if background telemetry write fails
    }
  })();
}

export function emitUserActivity(params: {
  userId: string;
  numioNumber: string;
  category: ActivityCategory;
  source: ActivitySource;
  level?: ActivityLevel;
  action: string;
  actionEn?: string;
  detail?: string;
  meta?: ActivityEventMeta;
}): void {
  if (!params.userId) return;
  if (!recordingHydrated && isPanelDatabaseConfigured() && !hydratePromise) {
    void ensureActivityWatchesHydrated();
  }

  const liveWatchers = watchersByUserId.get(params.userId);
  const shouldPersist = recordingTargets.has(params.userId);
  if ((!liveWatchers || liveWatchers.size === 0) && !shouldPersist) {
    return;
  }

  const action = sanitizeActivityText(params.action, 140);
  if (!action) return;
  const actionEn = sanitizeActivityText(params.actionEn || params.action, 140);
  const detail = params.detail ? sanitizeActivityText(params.detail, 260) : undefined;

  const event: ActivityEvent = {
    id: crypto.randomUUID(),
    userId: params.userId,
    numioNumber: sanitizeActivityText(params.numioNumber, 24),
    category: normalizeActivityCategory(params.category, 'api'),
    source: params.source,
    level: normalizeActivityLevel(params.level, 'info'),
    action,
    actionEn,
    ...(detail ? { detail } : {}),
    ...(params.meta ? { meta: params.meta } : {}),
    createdAt: new Date().toISOString(),
  };

  if (liveWatchers && liveWatchers.size > 0) {
    for (const listener of Array.from(liveWatchers)) {
      try {
        listener(event);
      } catch {
        // Ignore broken listener
      }
    }
  }

  if (shouldPersist) {
    persistEventInBackground(event);
  }
}

export function describeHttpActivity(
  method: string,
  rawPath: string,
  status: number
): { category: ActivityCategory; action: string; actionEn: string; level: ActivityLevel } | null {
  const path = rawPath.split('?')[0] || rawPath;
  if (!path.startsWith('/api/')) return null;
  if (path === '/api/health' || path === '/api/site/config') return null;
  if (path.startsWith('/api/admin/')) return null;

  const upper = method.toUpperCase();
  const level: ActivityLevel =
    status >= 500
      ? 'error'
      : status >= 400
        ? 'warn'
        : upper === 'GET' || upper === 'HEAD'
          ? 'info'
          : 'action';

  if (path === '/api/auth/me' && upper === 'GET') {
    return { category: 'auth', action: 'التحقق من الجلسة النشطة', actionEn: 'Verified active session', level };
  }
  if (path === '/api/auth/logout' && upper === 'POST') {
    return { category: 'auth', action: 'تسجيل الخروج من الحساب', actionEn: 'Signed out', level };
  }
  if (path === '/api/auth/account' && upper === 'PATCH') {
    return { category: 'account', action: 'تحديث إعدادات الحساب والخصوصية', actionEn: 'Updated account & privacy settings', level };
  }
  if (path === '/api/auth/avatar' && upper === 'PUT') {
    return { category: 'media', action: 'تحديث الصورة الشخصية', actionEn: 'Updated profile avatar', level };
  }
  if (path === '/api/auth/avatar' && upper === 'DELETE') {
    return { category: 'media', action: 'حذف الصورة الشخصية', actionEn: 'Deleted profile avatar', level };
  }
  if (path.startsWith('/api/auth/2fa/')) {
    return { category: 'account', action: 'إجراء متعلق بالمصادقة الثنائية (2FA)', actionEn: 'Two-factor authentication action', level };
  }
  if (path === '/api/threads' && upper === 'GET') {
    return { category: 'navigation', action: 'تحديث قائمة المحادثات', actionEn: 'Loaded chats list', level };
  }
  if (path === '/api/threads/direct' && upper === 'POST') {
    return { category: 'message', action: 'بدء أو فتح محادثة مباشرة', actionEn: 'Started or opened direct chat', level };
  }
  if (path === '/api/threads/mark-all-read' && upper === 'POST') {
    return { category: 'message', action: 'تحديد جميع المحادثات كمقروءة', actionEn: 'Marked all chats as read', level };
  }
  if (/^\/api\/threads\/[^/]+\/messages$/.test(path) && upper === 'POST') {
    return { category: 'message', action: 'إرسال رسالة في محادثة', actionEn: 'Sent a message', level };
  }
  if (/^\/api\/threads\/[^/]+\/attachments$/.test(path) && upper === 'POST') {
    return { category: 'media', action: 'رفع وإرسال مرفق', actionEn: 'Uploaded & sent attachment', level };
  }
  if (/^\/api\/threads\/[^/]+\/read$/.test(path)) {
    return { category: 'message', action: 'قراءة رسائل محادثة', actionEn: 'Marked chat messages as read', level };
  }
  if (/^\/api\/threads\/[^/]+\/unread$/.test(path)) {
    return { category: 'message', action: 'تحديد محادثة كغير مقروءة', actionEn: 'Marked chat as unread', level };
  }
  if (/^\/api\/threads\/[^/]+\/pin$/.test(path)) {
    return { category: 'message', action: 'تثبيت أو إلغاء تثبيت رسالة', actionEn: 'Pinned or unpinned a message', level };
  }
  if (/^\/api\/threads\/[^/]+\/messages\/[^/]+$/.test(path) && upper === 'DELETE') {
    return { category: 'message', action: 'حذف رسالة', actionEn: 'Deleted a message', level };
  }
  if (/^\/api\/threads\/[^/]+\/messages\/[^/]+$/.test(path) && upper === 'PATCH') {
    return { category: 'message', action: 'تعديل رسالة', actionEn: 'Edited a message', level };
  }
  if (/^\/api\/threads\/[^/]+\/messages$/.test(path) && upper === 'GET') {
    return { category: 'navigation', action: 'تحميل رسائل محادثة', actionEn: 'Loaded chat messages', level };
  }
  if (/^\/api\/threads\/[^/]+$/.test(path) && upper === 'DELETE') {
    return { category: 'message', action: 'حذف محادثة', actionEn: 'Deleted a conversation', level };
  }
  if (path.startsWith('/api/attachments/')) {
    const isViewOnce = rawPath.includes('openViewOnce=1');
    return {
      category: 'media',
      action: isViewOnce ? 'فتح مرفق عرض لمرة واحدة' : 'تحميل أو عرض مرفق',
      actionEn: isViewOnce ? 'Opened view-once attachment' : 'Fetched attachment',
      level,
    };
  }
  if (path === '/api/contacts' && upper === 'GET') {
    return { category: 'contact', action: 'عرض قائمة جهات الاتصال', actionEn: 'Loaded contacts list', level };
  }
  if (path === '/api/contacts' && upper === 'POST') {
    return { category: 'contact', action: 'إضافة أو تحديث جهة اتصال', actionEn: 'Added or updated contact', level };
  }
  if (path.startsWith('/api/contacts/lookup')) {
    return { category: 'contact', action: 'البحث عن رقم مستخدم', actionEn: 'Looked up a user number', level };
  }
  if (path.startsWith('/api/contacts/') && upper === 'DELETE') {
    return { category: 'contact', action: 'حذف جهة اتصال', actionEn: 'Deleted a contact', level };
  }
  if (path.startsWith('/api/blocks')) {
    return {
      category: 'contact',
      action: upper === 'POST' ? 'حظر مستخدم' : upper === 'DELETE' ? 'إلغاء حظر مستخدم' : 'عرض قائمة المحظورين',
      actionEn: upper === 'POST' ? 'Blocked a user' : upper === 'DELETE' ? 'Unblocked a user' : 'Loaded blocked list',
      level,
    };
  }
  if (path.startsWith('/api/calls')) {
    return {
      category: 'call',
      action: upper === 'DELETE' ? 'مسح سجل المكالمات' : 'عرض سجل المكالمات',
      actionEn: upper === 'DELETE' ? 'Cleared call history' : 'Loaded call history',
      level,
    };
  }
  if (path.startsWith('/api/groups')) {
    if (upper === 'POST' && path === '/api/groups') {
      return { category: 'group', action: 'إنشاء مجموعة جديدة', actionEn: 'Created a group', level };
    }
    if (path.includes('/join')) {
      return { category: 'group', action: 'الانضمام إلى مجموعة', actionEn: 'Joined a group', level };
    }
    if (path.includes('/leave')) {
      return { category: 'group', action: 'مغادرة مجموعة', actionEn: 'Left a group', level };
    }
    if (path.includes('/members')) {
      return { category: 'group', action: 'إدارة أعضاء المجموعة', actionEn: 'Managed group members', level };
    }
    return { category: 'group', action: 'استعراض أو تحديث مجموعة', actionEn: 'Viewed or updated group', level };
  }
  if (path.startsWith('/api/feed')) {
    if (path === '/api/feed/posts' && upper === 'POST') {
      return { category: 'feed', action: 'نشر منشور جديد في اليوميات', actionEn: 'Published a feed post', level };
    }
    if (path.includes('/comments')) {
      return { category: 'feed', action: upper === 'POST' ? 'إضافة تعليق على منشور' : 'عرض تعليقات منشور', actionEn: 'Feed comment action', level };
    }
    if (path.includes('/like') || path.includes('/react')) {
      return { category: 'feed', action: 'التفاعل مع منشور', actionEn: 'Reacted to a feed post', level };
    }
    if (upper === 'DELETE') {
      return { category: 'feed', action: 'حذف منشور من اليوميات', actionEn: 'Deleted a feed post', level };
    }
    return { category: 'feed', action: 'تصفح صفحة اليوميات', actionEn: 'Browsed feed', level };
  }
  if (path.startsWith('/api/support')) {
    if (path.includes('/messages') && upper === 'POST') {
      return { category: 'support', action: 'إرسال رسالة للدعم الفني', actionEn: 'Sent support message', level };
    }
    if (path.includes('/unread')) {
      return null; // ignore periodic unread poll noise
    }
    return { category: 'support', action: 'فتح أو تحديث محادثة الدعم الفني', actionEn: 'Accessed support chat', level };
  }
  if (path.startsWith('/api/users/') && path.endsWith('/avatar')) {
    return null; // skip high-frequency avatar image fetches
  }
  if (path === '/api/rtc/ice-servers') {
    return { category: 'call', action: 'تجهيز خوادم الاتصال للمكالمة', actionEn: 'Fetched WebRTC ICE servers', level };
  }

  return {
    category: 'api',
    action: `طلب ${upper} إلى ${path}`,
    actionEn: `${upper} ${path}`,
    level,
  };
}

export function activityHttpMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = Date.now();
  res.on('finish', () => {
    const user = req.user;
    if (!user?.id || req.isAdminPortalSession) return;
    if (!isUserMonitored(user.id)) return;

    const rawPath = req.originalUrl || req.url || '';
    const described = describeHttpActivity(req.method, rawPath, res.statusCode);
    if (!described) return;

    const durationMs = Math.max(0, Date.now() - startedAt);
    const cleanPath = rawPath.split('?')[0] || rawPath;

    emitUserActivity({
      userId: user.id,
      numioNumber: user.numioNumber,
      category: described.category,
      source: 'server',
      level: described.level,
      action: described.action,
      actionEn: described.actionEn,
      detail: `${req.method.toUpperCase()} ${cleanPath} • HTTP ${res.statusCode} • ${durationMs}ms`,
      meta: {
        method: req.method.toUpperCase(),
        path: cleanPath,
        status: res.statusCode,
        durationMs,
      },
    });
  });
  next();
}

export function formatActivityEventsToTxt(params: {
  numioNumber: string;
  displayName?: string;
  events: ActivityEvent[];
  modeLabel?: string;
}): string {
  const exportedAt = new Date().toISOString();
  const headerLines = [
    '============================================================',
    'Salmy Live Activity Monitor Log',
    `Account Number : ${params.numioNumber}`,
    `Display Name   : ${params.displayName || '-'}`,
    `Mode           : ${params.modeLabel || 'Live'}`,
    `Exported At    : ${exportedAt}`,
    `Total Events   : ${params.events.length}`,
    '============================================================',
    '',
  ];

  const bodyLines = params.events.map((ev) => {
    const ts = ev.createdAt.replace('T', ' ').replace('Z', '');
    const cat = ev.category.toUpperCase();
    const src = ev.source.toUpperCase();
    const lvl = ev.level.toUpperCase();
    const detailPart = ev.detail ? ` | ${ev.detail}` : '';
    return `[${ts}] [${lvl}] [${cat}] [${src}] ${ev.action}${detailPart}`;
  });

  if (bodyLines.length === 0) {
    bodyLines.push('(لا توجد أحداث مسجلة حتى الآن)');
  }

  return `\uFEFF${headerLines.join('\n')}${bodyLines.join('\n')}\n`;
}
