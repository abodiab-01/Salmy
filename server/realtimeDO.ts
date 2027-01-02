import { DurableObject } from 'cloudflare:workers';
import crypto from 'node:crypto';
import {
  authenticateSessionToken,
  isAdminNumber,
  normalizeCallPrivacy,
  type AuthenticatedUser,
} from './auth.ts';
import {
  emitUserActivity,
  isUserRecordingInBackground,
  normalizeActivityCategory,
  normalizeActivityLevel,
  sanitizeActivityText,
  subscribeUserActivity,
} from './activityMonitor.ts';
import { ensureSchema, formatDatabaseError, getSiteConfig, getStorageManager, isDatabaseConfigured } from './db.ts';
import {
  evaluateReciprocalVisibility,
  fetchReciprocalPrivacyContext,
  fetchUsersMapByIds,
  findThreadById,
  findUserById,
  findUserByNumioNumber,
  getRelatedPeerIdsForUser,
  isBlockedBetween,
  upsertCallArchiveInPanelTrash,
  type PrivacyBypassSource,
} from './storageRepo.ts';
import type { CallMeta, CallStatus, CallType, RealtimeMessagePayload } from './realtimeTypes.ts';
import { syncWorkerEnv, type WorkerEnv } from './workerEnv.ts';

interface SocketAttachment {
  userId?: string;
  numioNumber?: string;
  authDeadline?: number;
  closed?: boolean;
  activityWatchedUserId?: string;
}

interface StoredCall {
  callId: string;
  callerId: string;
  calleeId: string;
  callerNumioNumber: string;
  calleeNumioNumber: string;
  callType: CallType;
  status: 'ringing' | 'active';
  createdAt: number;
  answeredAt?: number;
  ringDeadline?: number;
}

export type InternalRealtimeEvent =
  | {
      action: 'sendToUser';
      userId: string;
      event: Record<string, unknown>;
    }
  | {
      action: 'notifyNewMessage';
      userId: string;
      threadId: string;
      message: RealtimeMessagePayload;
      senderUserId: string;
      senderNumioNumber: string;
    }
  | {
      action: 'broadcastReadReceipt';
      senderUserId: string;
      senderThreadId: string;
      messageIds: string[];
    }
  | {
      action: 'broadcastUnreadChanged';
      userId: string;
      threadId: string;
      unreadCount: number;
    }
  | {
      action: 'broadcastMessageDeleted';
      userId: string;
      threadId: string;
      messageId: string;
      mode: 'me' | 'everyone';
    }
  | {
      action: 'broadcastPinChanged';
      userId: string;
      threadId: string;
      pinnedMessageId: string | null;
    }
  | {
      action: 'broadcastThreadDeleted';
      userId: string;
      threadId: string;
    }
  | {
      action: 'broadcastBlockChanged';
      userId: string;
      blockedNumioNumber: string;
      blocked: boolean;
    }
  | {
      action: 'disconnectUser';
      userId: string;
      reason?: 'deleted' | 'banned' | 'revoked';
    };

const CALL_PREFIX = 'call:';
const CALL_RING_TIMEOUT_MS = 45_000;
const AUTH_TIMEOUT_MS = 15_000;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_PENDING_PREAUTH_MESSAGES = 32;
const WS_OPEN_STATE = 1;

function parseCookies(header: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function extractTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer.length >= 32) return bearer;
  }
  const cookies = parseCookies(request.headers.get('cookie'));
  const cookieToken = cookies.numio_session;
  if (cookieToken && cookieToken.length >= 32) return cookieToken;
  return null;
}

function isSocketOpen(ws: WebSocket): boolean {
  return ws.readyState === WS_OPEN_STATE;
}

function normalizeHostPort(host: string, defaultPort: string): string {
  const lower = host.trim().toLowerCase();
  if (lower.endsWith(`:${defaultPort}`)) {
    return lower.slice(0, -(defaultPort.length + 1));
  }
  return lower;
}

function isOriginAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const originOrigin = originUrl.origin.toLowerCase();
    const allowedRaw = process.env.ALLOWED_ORIGINS?.trim() ?? '';
    if (allowedRaw) {
      const allowedSet = new Set(
        allowedRaw
          .split(/[\s,;]+/)
          .map((item) => item.trim().toLowerCase().replace(/\/+$/, ''))
          .filter(Boolean)
      );
      if (allowedSet.has('*') || allowedSet.has(originOrigin)) {
        return true;
      }
    }

    const defaultPort = originUrl.protocol === 'https:' ? '443' : '80';
    const originHost = normalizeHostPort(originUrl.host, defaultPort);
    const requestUrl = new URL(request.url);
    const reqDefaultPort = requestUrl.protocol === 'https:' ? '443' : '80';
    const requestUrlHost = normalizeHostPort(requestUrl.host, reqDefaultPort);
    if (originHost === requestUrlHost) return true;

    const forwardedHost = request.headers.get('x-forwarded-host');
    const hostHeader = forwardedHost
      ? forwardedHost.split(',')[0]
      : request.headers.get('host');
    if (!hostHeader) return true;
    return originHost === normalizeHostPort(hostHeader, defaultPort);
  } catch {
    return false;
  }
}

function readAttachment(ws: WebSocket): SocketAttachment {
  try {
    const raw = ws.deserializeAttachment() as SocketAttachment | null;
    if (raw && typeof raw === 'object') return { ...raw };
  } catch {
    // Fallback to empty attachment if corrupted/missing
  }
  return {};
}

function writeAttachment(ws: WebSocket, att: SocketAttachment): void {
  try {
    ws.serializeAttachment(att);
  } catch {
    // Socket may already be closed
  }
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (isSocketOpen(ws)) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket send errors
    }
  }
}

function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Socket may already be closed
  }
}

function formatDurationShort(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatCallTime(date: Date): string {
  try {
    return date.toLocaleTimeString('ar-EG', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      numberingSystem: 'latn',
    });
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
}

function buildCallMessageText(callType: CallType, status: CallStatus, durationSec: number): string {
  const kindLabel = callType === 'video' ? 'مكالمة فيديو' : 'مكالمة صوتية';
  if (status === 'completed') {
    return durationSec > 0 ? `${kindLabel} · ${formatDurationShort(durationSec)}` : kindLabel;
  }
  if (status === 'missed') return `${kindLabel} فائتة`;
  if (status === 'declined') return `${kindLabel} مرفوضة`;
  if (status === 'busy') return `${kindLabel} · الخط مشغول`;
  return `${kindLabel} ملغاة`;
}

export class RealtimeHubDO extends DurableObject<WorkerEnv> {
  private lastSeenCache = new Map<string, string>();
  private activityWindowBySocket = new WeakMap<WebSocket, { start: number; count: number }>();
  private activityUnsubs = new WeakMap<WebSocket, () => void>();
  private pendingMessagesBySocket = new WeakMap<WebSocket, string[]>();
  private pendingAuthBySocket = new WeakMap<WebSocket, Promise<void>>();
  private typingCheckCache = new Map<
    string,
    { allowed: boolean; bypass: PrivacyBypassSource; expiresAt: number }
  >();

  private emitAndBroadcastActivity(params: {
    userId: string;
    numioNumber: string;
    category: Parameters<typeof emitUserActivity>[0]['category'];
    source: Parameters<typeof emitUserActivity>[0]['source'];
    level?: Parameters<typeof emitUserActivity>[0]['level'];
    action: string;
    actionEn?: string;
    detail?: string;
  }): void {
    const action = sanitizeActivityText(params.action, 140);
    if (!action) return;
    const actionEn = sanitizeActivityText(params.actionEn || action, 140);
    const detail = params.detail ? sanitizeActivityText(params.detail, 260) : undefined;
    const event = {
      id: crypto.randomUUID(),
      userId: params.userId,
      numioNumber: sanitizeActivityText(params.numioNumber, 24),
      category: normalizeActivityCategory(params.category, 'api'),
      source: params.source,
      level: normalizeActivityLevel(params.level, 'info'),
      action,
      actionEn,
      ...(detail ? { detail } : {}),
      createdAt: new Date().toISOString(),
    };
    for (const sock of this.ctx.getWebSockets()) {
      if (!isSocketOpen(sock)) continue;
      const att = readAttachment(sock);
      if (!att.closed && att.activityWatchedUserId === params.userId && isAdminNumber(att.numioNumber)) {
        safeSend(sock, { type: 'admin:activity:event', event });
      }
    }
    emitUserActivity(params);
  }

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    syncWorkerEnv(env);
    // Hibernation-safe automatic ping/pong handling without waking the DO isolate
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')
    );
  }

  /**
   * Authoritative socket lookup by attachment.userId so sockets authenticated
   * either during upgrade OR via post-connect "auth" message are always found.
   */
  private getUserSockets(userId: string, excludeWs?: WebSocket): WebSocket[] {
    const matches: WebSocket[] = [];
    for (const sock of this.ctx.getWebSockets()) {
      if (excludeWs && sock === excludeWs) continue;
      if (!isSocketOpen(sock)) continue;
      const att = readAttachment(sock);
      if (att.closed) continue;
      if (att.userId === userId) {
        matches.push(sock);
      }
    }
    return matches;
  }

  private getAllOnlineUserIds(): string[] {
    const online = new Set<string>();
    for (const sock of this.ctx.getWebSockets()) {
      if (!isSocketOpen(sock)) continue;
      const att = readAttachment(sock);
      if (!att.closed && att.userId) {
        online.add(att.userId);
      }
    }
    return Array.from(online);
  }

  private isUserOnline(userId: string, excludeWs?: WebSocket): boolean {
    return this.getUserSockets(userId, excludeWs).length > 0;
  }

  private getOnlineUsers(userIds: string[]): string[] {
    const onlineSet = new Set(this.getAllOnlineUserIds());
    const result: string[] = [];
    for (const id of userIds) {
      if (id && onlineSet.has(id)) result.push(id);
    }
    return result;
  }

  private sendToUser(
    userId: string,
    event: Record<string, unknown>,
    excludeWs?: WebSocket
  ): boolean {
    const sockets = this.getUserSockets(userId, excludeWs);
    if (sockets.length === 0) return false;
    for (const sock of sockets) {
      safeSend(sock, event);
    }
    return true;
  }

  private async getCall(callId: string): Promise<StoredCall | undefined> {
    if (!callId) return undefined;
    return await this.ctx.storage.get<StoredCall>(`${CALL_PREFIX}${callId}`);
  }

  private async saveCall(call: StoredCall): Promise<void> {
    await this.ctx.storage.put(`${CALL_PREFIX}${call.callId}`, call);
  }

  private async clearCallRecord(callId: string): Promise<StoredCall | undefined> {
    const key = `${CALL_PREFIX}${callId}`;
    const call = await this.ctx.storage.get<StoredCall>(key);
    if (!call) return undefined;
    await this.ctx.storage.delete(key);
    return call;
  }

  private async listActiveCalls(): Promise<StoredCall[]> {
    const entries = await this.ctx.storage.list<StoredCall>({ prefix: CALL_PREFIX });
    return Array.from(entries.values());
  }

  private async findBusyCallForUser(userId: string): Promise<StoredCall | undefined> {
    const calls = await this.listActiveCalls();
    for (const call of calls) {
      if (call.callerId === userId || call.calleeId === userId) {
        return call;
      }
    }
    return undefined;
  }

  private async scheduleNextAlarm(): Promise<void> {
    let earliest: number | null = null;

    const calls = await this.listActiveCalls();
    for (const call of calls) {
      if (typeof call.ringDeadline === 'number') {
        earliest = earliest === null ? call.ringDeadline : Math.min(earliest, call.ringDeadline);
      }
    }

    for (const sock of this.ctx.getWebSockets()) {
      const att = readAttachment(sock);
      if (!att.closed && !att.userId && typeof att.authDeadline === 'number') {
        earliest = earliest === null ? att.authDeadline : Math.min(earliest, att.authDeadline);
      }
    }

    if (earliest !== null) {
      await this.ctx.storage.setAlarm(Math.max(earliest, Date.now() + 500));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  private async recordCallLog(call: StoredCall, rawStatus: string): Promise<void> {
    if (!isDatabaseConfigured()) return;
    const status: CallStatus =
      rawStatus === 'completed' ||
      rawStatus === 'missed' ||
      rawStatus === 'declined' ||
      rawStatus === 'cancelled' ||
      rawStatus === 'busy'
        ? rawStatus
        : call.answeredAt
          ? 'completed'
          : 'missed';
    const durationSec = call.answeredAt
      ? Math.max(0, Math.round((Date.now() - call.answeredAt) / 1000))
      : 0;
    const logId = crypto.randomUUID();
    const now = new Date();
    const createdAtIso = now.toISOString();
    const timeStr = formatCallTime(now);
    const bodyText = buildCallMessageText(call.callType, status, durationSec);

    try {
      await ensureSchema();
      const storage = getStorageManager();
      await storage.write({
        poolGroup: 'site_data',
        entityType: 'call_log',
        recordId: logId,
        idempotencyKey: `call_log:${logId}`,
        writeFn: async ({ client }) => {
          if (!client) throw new Error('site_data unavailable');
          await client`
            INSERT INTO call_logs (id, caller_user_id, callee_user_id, call_type, status, duration_sec, created_at)
            VALUES (${logId}, ${call.callerId}, ${call.calleeId}, ${call.callType}, ${status}, ${durationSec}, ${createdAtIso}::timestamptz)
          `;
          return logId;
        },
      });

      const { results: nickResults } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT owner_user_id, contact_numio_number, nickname
          FROM contacts
          WHERE (owner_user_id = ${call.callerId} AND contact_numio_number = ${call.calleeNumioNumber})
             OR (owner_user_id = ${call.calleeId} AND contact_numio_number = ${call.callerNumioNumber})
        `,
        { strict: false }
      );
      let calleeLabelForCaller = call.calleeNumioNumber;
      let callerLabelForCallee = call.callerNumioNumber;
      for (const nr of nickResults) {
        for (const r of nr.value) {
          const nick = String(r.nickname ?? '').trim();
          if (!nick) continue;
          if (String(r.owner_user_id) === call.callerId && String(r.contact_numio_number) === call.calleeNumioNumber) {
            calleeLabelForCaller = nick;
          } else if (String(r.owner_user_id) === call.calleeId && String(r.contact_numio_number) === call.callerNumioNumber) {
            callerLabelForCallee = nick;
          }
        }
      }

      const usersMap = await fetchUsersMapByIds([call.callerId, call.calleeId]);
      const callerUser = usersMap.get(call.callerId);
      const calleeUser = usersMap.get(call.calleeId);
      const callerNum = callerUser?.numio_number ? String(callerUser.numio_number) : call.callerNumioNumber;
      const calleeNum = calleeUser?.numio_number ? String(calleeUser.numio_number) : call.calleeNumioNumber;
      const callerName = callerUser?.display_name ? String(callerUser.display_name).trim() : callerNum;
      const calleeName = calleeUser?.display_name ? String(calleeUser.display_name).trim() : calleeNum;

      await Promise.all([
        upsertCallArchiveInPanelTrash({
          ownerUserId: call.callerId,
          ownerNumioNumber: callerNum,
          ownerDisplayName: callerName,
          title: `مكالمة ${call.callType === 'video' ? 'فيديو' : 'صوتية'} صادرة — ${calleeLabelForCaller}`,
          peerNumioNumber: call.calleeNumioNumber,
          peerName: calleeLabelForCaller,
          callId: logId,
          callSessionId: call.callId,
          callType: call.callType,
          status,
          direction: 'outgoing',
          durationSec,
          createdAt: createdAtIso,
        }).catch(() => {}),
        upsertCallArchiveInPanelTrash({
          ownerUserId: call.calleeId,
          ownerNumioNumber: calleeNum,
          ownerDisplayName: calleeName,
          title: `مكالمة ${call.callType === 'video' ? 'فيديو' : 'صوتية'} واردة — ${callerLabelForCallee}`,
          peerNumioNumber: call.callerNumioNumber,
          peerName: callerLabelForCallee,
          callId: logId,
          callSessionId: call.callId,
          callType: call.callType,
          status,
          direction: 'incoming',
          durationSec,
          createdAt: createdAtIso,
        }).catch(() => {}),
      ]);

      const callerThreadId = `${call.callerId}-num-${call.calleeNumioNumber}`;
      const calleeThreadId = `${call.calleeId}-num-${call.callerNumioNumber}`;
      const callerMsgId = crypto.randomUUID();
      const calleeMsgId = crypto.randomUUID();

      const callerMeta: CallMeta = {
        callType: call.callType,
        status,
        direction: 'outgoing',
        durationSec,
      };
      const calleeMeta: CallMeta = {
        callType: call.callType,
        status,
        direction: 'incoming',
        durationSec,
      };

      const callerInitials = calleeLabelForCaller === call.calleeNumioNumber ? 'N' : calleeLabelForCaller.slice(0, 1) || 'N';
      const calleeInitials = callerLabelForCallee === call.callerNumioNumber ? 'N' : callerLabelForCallee.slice(0, 1) || 'N';

      const callerThreadNode = await storage.resolveNodeForRecord('site_data', 'thread', callerThreadId, { registerIfMissing: true });
      await storage.executeOnNode('site_data', callerThreadNode.nodeId, 'write', async (sql) => {
        await sql`
          INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
          VALUES (${callerThreadId}, ${call.callerId}, ${call.calleeId}, ${call.calleeNumioNumber}, ${calleeLabelForCaller}, ${callerInitials}, '', ${call.calleeNumioNumber}, 0)
          ON CONFLICT (id) DO NOTHING
        `;
        await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, call_meta, created_at)
          VALUES (${callerMsgId}, ${callerThreadId}, ${call.callerId}, 'me', ${bodyText}, TRUE, ${JSON.stringify(callerMeta)}::jsonb, ${createdAtIso}::timestamptz)
        `;
      });

      const calleeThreadNode = await storage.resolveNodeForRecord('site_data', 'thread', calleeThreadId, { registerIfMissing: true });
      await storage.executeOnNode('site_data', calleeThreadNode.nodeId, 'write', async (sql) => {
        await sql`
          INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
          VALUES (${calleeThreadId}, ${call.calleeId}, ${call.callerId}, ${call.callerNumioNumber}, ${callerLabelForCallee}, ${calleeInitials}, '', ${call.callerNumioNumber}, 0)
          ON CONFLICT (id) DO NOTHING
        `;
        await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, source_message_id, call_meta, created_at)
          VALUES (${calleeMsgId}, ${calleeThreadId}, ${call.calleeId}, 'them', ${bodyText}, ${status === 'completed'}, ${callerMsgId}, ${JSON.stringify(calleeMeta)}::jsonb, ${createdAtIso}::timestamptz)
        `;
      });

      this.sendToUser(call.callerId, {
        type: 'message:new',
        threadId: callerThreadId,
        senderUserId: call.callerId,
        senderNumioNumber: call.callerNumioNumber,
        message: {
          id: callerMsgId,
          sender: 'me',
          text: bodyText,
          time: timeStr,
          read: true,
          createdAt: createdAtIso,
          attachment: null,
          callMeta: callerMeta,
        },
      });
      this.sendToUser(call.calleeId, {
        type: 'message:new',
        threadId: calleeThreadId,
        senderUserId: call.callerId,
        senderNumioNumber: call.callerNumioNumber,
        message: {
          id: calleeMsgId,
          sender: 'them',
          text: bodyText,
          time: timeStr,
          read: status === 'completed',
          createdAt: createdAtIso,
          attachment: null,
          callMeta: calleeMeta,
        },
      });

      this.sendToUser(call.callerId, {
        type: 'call:log_updated',
        entry: {
          id: logId,
          callType: call.callType,
          status,
          direction: 'outgoing',
          durationSec,
          createdAt: createdAtIso,
          peerUserId: call.calleeId,
          peerNumioNumber: call.calleeNumioNumber,
          peerName: calleeLabelForCaller,
          threadId: callerThreadId,
        },
      });
      this.sendToUser(call.calleeId, {
        type: 'call:log_updated',
        entry: {
          id: logId,
          callType: call.callType,
          status,
          direction: 'incoming',
          durationSec,
          createdAt: createdAtIso,
          peerUserId: call.callerId,
          peerNumioNumber: call.callerNumioNumber,
          peerName: callerLabelForCallee,
          threadId: calleeThreadId,
        },
      });
    } catch {
      // non-fatal
    }
  }

  private async writeLastSeen(userId: string, isoTime: string): Promise<void> {
    this.lastSeenCache.set(userId, isoTime);
    if (!isDatabaseConfigured()) return;
    try {
      await ensureSchema();
      const storage = getStorageManager();
      const resolved = await storage.resolveNodeForRecord('site_data', 'user', userId);
      await storage.executeOnNode('site_data', resolved.nodeId, 'write', (sql) => sql`
        UPDATE users SET last_seen_at = ${isoTime}::timestamptz WHERE id = ${userId}
      `);
    } catch {
      // non-fatal presence write
    }
  }

  private async getPeerLastSeenMap(peerIds: string[]): Promise<Record<string, string>> {
    const result: Record<string, string> = {};
    if (peerIds.length === 0) return result;
    for (const id of peerIds) {
      const cached = this.lastSeenCache.get(id);
      if (cached) result[id] = cached;
    }
    if (!isDatabaseConfigured()) return result;
    try {
      const usersMap = await fetchUsersMapByIds(peerIds);
      for (const [uid, row] of usersMap.entries()) {
        if (row.last_seen_at) {
          const d = new Date(String(row.last_seen_at));
          if (!Number.isNaN(d.getTime())) {
            const dbIso = d.toISOString();
            const existing = result[uid];
            if (!existing || new Date(dbIso).getTime() >= new Date(existing).getTime()) {
              result[uid] = dbIso;
              this.lastSeenCache.set(uid, dbIso);
            }
          }
        }
      }
    } catch {
      // keep in-memory values
    }
    return result;
  }

  private invalidateTypingCacheForUser(userId: string): void {
    const prefix = `${userId}:`;
    const suffix = `:${userId}`;
    for (const key of this.typingCheckCache.keys()) {
      if (key.startsWith(prefix) || key.endsWith(suffix)) {
        this.typingCheckCache.delete(key);
      }
    }
  }

  private async buildPresenceForViewer(
    viewerId: string,
    peerIds: string[],
    preloadedCtx?: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>>
  ): Promise<{
    onlinePeerIds: string[];
    lastSeenByPeerId: Record<string, string>;
    onlineBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>>;
    lastSeenBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>>;
    ctx: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>> | null;
  }> {
    if (peerIds.length === 0) {
      return {
        onlinePeerIds: [],
        lastSeenByPeerId: {},
        onlineBypassByPeerId: {},
        lastSeenBypassByPeerId: {},
        ctx: preloadedCtx ?? null,
      };
    }
    if (!isDatabaseConfigured()) {
      return {
        onlinePeerIds: this.getOnlineUsers(peerIds),
        lastSeenByPeerId: await this.getPeerLastSeenMap(peerIds),
        onlineBypassByPeerId: {},
        lastSeenBypassByPeerId: {},
        ctx: null,
      };
    }
    try {
      const ctx = preloadedCtx ?? (await fetchReciprocalPrivacyContext(viewerId, peerIds));
      const viewerOnline = ctx.viewer?.whoCanSeeOnline ?? 'everyone';
      const viewerLastSeen = ctx.viewer?.whoCanSeeLastSeen ?? 'everyone';
      const viewerVipTier = ctx.viewer?.vipTier ?? 'none';
      const onlinePeerIds: string[] = [];
      const lastSeenByPeerId: Record<string, string> = {};
      const onlineBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>> = {};
      const lastSeenBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>> = {};

      for (const peerId of peerIds) {
        const peerSnap = ctx.peers.get(peerId);
        const viewerSavedTarget = ctx.viewerSavedPeerIds.has(peerId);
        const targetSavedViewer = ctx.peerSavedViewerIds.has(peerId);
        const peerOnline = peerSnap?.whoCanSeeOnline ?? 'everyone';
        const peerLastSeen = peerSnap?.whoCanSeeLastSeen ?? 'everyone';

        const onlineEval = evaluateReciprocalVisibility({
          viewerSetting: viewerOnline,
          targetSetting: peerOnline,
          viewerSavedTarget,
          targetSavedViewer,
          viewerVipTier,
        });
        if (this.isUserOnline(peerId) && onlineEval.allowed) {
          onlinePeerIds.push(peerId);
          if (onlineEval.bypass) {
            onlineBypassByPeerId[peerId] = onlineEval.bypass;
          }
        }

        const lastSeenEval = evaluateReciprocalVisibility({
          viewerSetting: viewerLastSeen,
          targetSetting: peerLastSeen,
          viewerSavedTarget,
          targetSavedViewer,
          viewerVipTier,
        });
        const canSeeLastSeen =
          (viewerVipTier === 'vip2' || onlineEval.allowed) && lastSeenEval.allowed;
        if (canSeeLastSeen) {
          const cachedIso = this.lastSeenCache.get(peerId);
          const dbIso = peerSnap?.lastSeenAt ?? null;
          if (dbIso && cachedIso) {
            const newest =
              new Date(dbIso).getTime() >= new Date(cachedIso).getTime() ? dbIso : cachedIso;
            lastSeenByPeerId[peerId] = newest;
            this.lastSeenCache.set(peerId, newest);
          } else if (dbIso) {
            lastSeenByPeerId[peerId] = dbIso;
            this.lastSeenCache.set(peerId, dbIso);
          } else if (cachedIso) {
            lastSeenByPeerId[peerId] = cachedIso;
          }
          const lsBypass = lastSeenEval.bypass ?? onlineEval.bypass;
          if (lsBypass) {
            lastSeenBypassByPeerId[peerId] = lsBypass;
          }
        }
      }

      return {
        onlinePeerIds,
        lastSeenByPeerId,
        onlineBypassByPeerId,
        lastSeenBypassByPeerId,
        ctx,
      };
    } catch {
      return {
        onlinePeerIds: [],
        lastSeenByPeerId: {},
        onlineBypassByPeerId: {},
        lastSeenBypassByPeerId: {},
        ctx: null,
      };
    }
  }

  private async evaluateTypingVisibility(
    senderId: string,
    senderNumioNumber: string,
    peerUserId: string
  ): Promise<{ allowed: boolean; bypass: PrivacyBypassSource }> {
    const cacheKey = `${senderId}:${peerUserId}`;
    const cached = this.typingCheckCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { allowed: cached.allowed, bypass: cached.bypass };
    }
    if (!isDatabaseConfigured()) return { allowed: true, bypass: null };
    try {
      const [peer, privacyCtx] = await Promise.all([
        findUserById(peerUserId),
        fetchReciprocalPrivacyContext(senderId, [peerUserId]),
      ]);
      if (!peer) {
        this.typingCheckCache.set(cacheKey, {
          allowed: false,
          bypass: null,
          expiresAt: Date.now() + 10_000,
        });
        return { allowed: false, bypass: null };
      }
      const peerNumioNumber = String(peer.row.numio_number ?? '');
      const blocks = await isBlockedBetween(senderId, senderNumioNumber, peerUserId, peerNumioNumber);
      if (blocks.aBlockedB || blocks.bBlockedA) {
        this.typingCheckCache.set(cacheKey, {
          allowed: false,
          bypass: null,
          expiresAt: Date.now() + 10_000,
        });
        return { allowed: false, bypass: null };
      }
      const peerSnap = privacyCtx.peers.get(peerUserId);
      // Recipient (peerUserId) is the viewer; sender is the target whose typing state is shown.
      const evalRes = evaluateReciprocalVisibility({
        viewerSetting: peerSnap?.whoCanSeeTyping ?? 'everyone',
        targetSetting: privacyCtx.viewer?.whoCanSeeTyping ?? 'everyone',
        viewerSavedTarget: privacyCtx.peerSavedViewerIds.has(peerUserId),
        targetSavedViewer: privacyCtx.viewerSavedPeerIds.has(peerUserId),
        viewerVipTier: peerSnap?.vipTier ?? 'none',
      });
      this.typingCheckCache.set(cacheKey, {
        allowed: evalRes.allowed,
        bypass: evalRes.bypass,
        expiresAt: Date.now() + 5_000,
      });
      return evalRes;
    } catch {
      return { allowed: false, bypass: null };
    }
  }

  private async getRelatedPeerIds(userId: string): Promise<string[]> {
    if (!isDatabaseConfigured()) return [];
    try {
      return await getRelatedPeerIdsForUser(userId);
    } catch {
      return [];
    }
  }

  private async registerAuthenticatedSocket(ws: WebSocket, user: AuthenticatedUser): Promise<void> {
    if (!isSocketOpen(ws)) return;
    const current = readAttachment(ws);
    if (current.closed) return;

    const wasOnline = this.isUserOnline(user.id, ws);
    writeAttachment(ws, {
      userId: user.id,
      numioNumber: user.numioNumber,
    });

    const nowIso = new Date().toISOString();
    this.ctx.waitUntil(this.writeLastSeen(user.id, nowIso));

    const peerIds = await this.getRelatedPeerIds(user.id);
    const {
      onlinePeerIds,
      lastSeenByPeerId,
      onlineBypassByPeerId,
      lastSeenBypassByPeerId,
      ctx,
    } = await this.buildPresenceForViewer(user.id, peerIds);
    safeSend(ws, {
      type: 'auth:ok',
      userId: user.id,
      onlinePeerIds,
      lastSeenByPeerId,
      onlineBypassByPeerId,
      lastSeenBypassByPeerId,
    });

    this.emitAndBroadcastActivity({
      userId: user.id,
      numioNumber: user.numioNumber,
      category: 'connection',
      source: 'ws',
      level: 'info',
      action: wasOnline ? 'فتح اتصال مباشر جديد (تبويب/جهاز إضافي)' : 'اتصل بالتطبيق الآن (متصل)',
      actionEn: wasOnline ? 'Opened additional live connection' : 'Connected live (online)',
    });

    if (!wasOnline && peerIds.length > 0) {
      const subjectOnline = ctx?.viewer?.whoCanSeeOnline ?? user.whoCanSeeOnline ?? 'everyone';
      const subjectLastSeen = ctx?.viewer?.whoCanSeeLastSeen ?? user.whoCanSeeLastSeen ?? 'everyone';
      for (const peerId of peerIds) {
        const peerSnap = ctx?.peers.get(peerId);
        const peerSavedSubject = ctx?.peerSavedViewerIds.has(peerId) ?? false;
        const subjectSavedPeer = ctx?.viewerSavedPeerIds.has(peerId) ?? false;
        const peerVipTier = peerSnap?.vipTier ?? 'none';
        const onlineEval = evaluateReciprocalVisibility({
          viewerSetting: peerSnap?.whoCanSeeOnline ?? 'everyone',
          targetSetting: subjectOnline,
          viewerSavedTarget: peerSavedSubject,
          targetSavedViewer: subjectSavedPeer,
          viewerVipTier: peerVipTier,
        });
        const lastSeenEval = evaluateReciprocalVisibility({
          viewerSetting: peerSnap?.whoCanSeeLastSeen ?? 'everyone',
          targetSetting: subjectLastSeen,
          viewerSavedTarget: peerSavedSubject,
          targetSavedViewer: subjectSavedPeer,
          viewerVipTier: peerVipTier,
        });
        const canOnline = onlineEval.allowed;
        const canLastSeen = (peerVipTier === 'vip2' || canOnline) && lastSeenEval.allowed;
        if (!canOnline && !canLastSeen) continue;
        const lsBypass = lastSeenEval.bypass ?? onlineEval.bypass;
        this.sendToUser(peerId, {
          type: 'presence:update',
          userId: user.id,
          online: canOnline,
          ...(canOnline && onlineEval.bypass ? { onlineBypass: onlineEval.bypass } : {}),
          ...(canLastSeen ? { lastSeenAt: nowIso } : {}),
          ...(canLastSeen && lsBypass ? { lastSeenBypass: lsBypass } : {}),
        });
      }
    }

    await this.scheduleNextAlarm();
  }

  private async handleCallInvite(
    ws: WebSocket,
    caller: { id: string; numioNumber: string },
    msg: Record<string, unknown>
  ): Promise<void> {
    const rawCallId = typeof msg.callId === 'string' && msg.callId.trim() ? msg.callId.trim() : crypto.randomUUID();
    const callId = rawCallId.slice(0, 80);
    if (!isDatabaseConfigured()) {
      safeSend(ws, { type: 'call:unavailable', callId, reason: 'error' });
      return;
    }

    const callType: CallType = msg.callType === 'video' ? 'video' : 'audio';
    const threadId = typeof msg.threadId === 'string' ? msg.threadId.trim() : '';
    const directPeerUserId = typeof msg.peerUserId === 'string' ? msg.peerUserId.trim() : '';

    if (await this.findBusyCallForUser(caller.id)) {
      safeSend(ws, { type: 'call:unavailable', callId, reason: 'busy' });
      return;
    }

    try {
      const siteConfig = await getSiteConfig();
      if (!siteConfig.callsEnabled) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'disabled' });
        return;
      }
      await ensureSchema();
      const storage = getStorageManager();

      let peerUserId: string | null = null;
      let peerNumioNumber = '';
      let callerLabelForPeer = caller.numioNumber;

      if (threadId) {
        const foundThread = await findThreadById(threadId);
        if (foundThread && String(foundThread.row.owner_user_id ?? '') === caller.id) {
          peerNumioNumber = foundThread.row.peer_numio_number ? String(foundThread.row.peer_numio_number) : '';
          peerUserId = foundThread.row.peer_user_id ? String(foundThread.row.peer_user_id) : null;
          if (!peerUserId && peerNumioNumber) {
            const peerByNum = await findUserByNumioNumber(peerNumioNumber);
            peerUserId = peerByNum ? String(peerByNum.row.id) : null;
          }
        }
      }

      if (!peerUserId && directPeerUserId) {
        const directPeer = await findUserById(directPeerUserId);
        if (directPeer) {
          peerUserId = String(directPeer.row.id);
          peerNumioNumber = String(directPeer.row.numio_number);
        }
      }

      if (!peerUserId) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'not_registered' });
        return;
      }

      if (peerUserId === caller.id) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'self' });
        return;
      }

      const blocks = await isBlockedBetween(caller.id, caller.numioNumber, peerUserId, peerNumioNumber);
      if (blocks.aBlockedB || blocks.bBlockedA) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'blocked' });
        return;
      }

      const calleeUser = await findUserById(peerUserId);
      const whoCanCall = normalizeCallPrivacy(calleeUser?.row.who_can_call);

      const { results: nickHits } = await storage.queryAll(
        'site_data',
        (sql) => sql`
          SELECT nickname FROM contacts
          WHERE owner_user_id = ${peerUserId} AND contact_numio_number = ${caller.numioNumber}
          LIMIT 1
        `,
        { strict: false }
      );
      const nicknameRow = nickHits.find((r) => r.value.length > 0)?.value[0];

      if (whoCanCall === 'nobody' || (whoCanCall === 'contacts' && !nicknameRow)) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'privacy' });
        return;
      }

      if (!this.isUserOnline(peerUserId)) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'offline', peerNumioNumber });
        return;
      }

      if (await this.findBusyCallForUser(peerUserId)) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'busy' });
        return;
      }

      if (nicknameRow && String(nicknameRow.nickname).trim()) {
        callerLabelForPeer = String(nicknameRow.nickname).trim();
      }

      const now = Date.now();
      const record: StoredCall = {
        callId,
        callerId: caller.id,
        calleeId: peerUserId,
        callerNumioNumber: caller.numioNumber,
        calleeNumioNumber: peerNumioNumber,
        callType,
        status: 'ringing',
        createdAt: now,
        ringDeadline: now + CALL_RING_TIMEOUT_MS,
      };
      await this.saveCall(record);
      await this.scheduleNextAlarm();

      const callerThreadId = `${peerUserId}-num-${caller.numioNumber}`;
      this.sendToUser(peerUserId, {
        type: 'call:incoming',
        callId,
        fromUserId: caller.id,
        fromNumioNumber: caller.numioNumber,
        fromName: callerLabelForPeer,
        threadId: callerThreadId,
        callType,
      });

      safeSend(ws, {
        type: 'call:ringing',
        callId,
        peerUserId,
        peerOnline: true,
      });
    } catch (err) {
      console.error('RealtimeHubDO call:invite error:', JSON.stringify(formatDatabaseError(err)));
      safeSend(ws, { type: 'call:unavailable', callId, reason: 'error' });
    }
  }

  private async handleCallSignal(
    ws: WebSocket,
    userId: string,
    type: string,
    msg: Record<string, unknown>
  ): Promise<void> {
    const callId = typeof msg.callId === 'string' ? msg.callId.trim() : '';
    const call = await this.getCall(callId);
    if (!call) {
      if (type === 'call:accept' || type === 'call:offer') {
        safeSend(ws, { type: 'call:ended', callId, reason: 'not_found' });
      }
      return;
    }

    if (call.callerId !== userId && call.calleeId !== userId) {
      return;
    }

    const otherId = call.callerId === userId ? call.calleeId : call.callerId;

    if (type === 'call:accept') {
      if (call.calleeId !== userId) return;
      call.ringDeadline = undefined;
      call.status = 'active';
      call.answeredAt = Date.now();
      await this.saveCall(call);
      await this.scheduleNextAlarm();
      this.sendToUser(otherId, { type: 'call:accepted', callId, fromUserId: userId });
      // Dismiss incoming modal ONLY on the callee's other browser tabs, never the answering socket
      this.sendToUser(userId, { type: 'call:accepted_elsewhere', callId }, ws);
      return;
    }

    if (type === 'call:reject') {
      const reason = msg.reason === 'busy' ? 'busy' : 'declined';
      const cleared = await this.clearCallRecord(callId);
      if (cleared) {
        this.ctx.waitUntil(this.recordCallLog(cleared, reason));
        await this.scheduleNextAlarm();
      }
      this.sendToUser(otherId, { type: 'call:rejected', callId, reason });
      this.sendToUser(userId, { type: 'call:ended', callId, reason });
      return;
    }

    if (type === 'call:end') {
      const cleared = await this.clearCallRecord(callId);
      if (cleared) {
        this.ctx.waitUntil(this.recordCallLog(cleared, cleared.answeredAt ? 'completed' : 'cancelled'));
        await this.scheduleNextAlarm();
      }
      this.sendToUser(otherId, { type: 'call:ended', callId, reason: 'hangup' });
      return;
    }

    if (type === 'call:offer' && msg.sdp && typeof msg.sdp === 'object') {
      this.sendToUser(otherId, { type: 'call:offer', callId, fromUserId: userId, sdp: msg.sdp });
      return;
    }

    if (type === 'call:answer' && msg.sdp && typeof msg.sdp === 'object') {
      this.sendToUser(otherId, { type: 'call:answer', callId, fromUserId: userId, sdp: msg.sdp });
      return;
    }

    if (type === 'call:ice' && msg.candidate && typeof msg.candidate === 'object') {
      this.sendToUser(otherId, {
        type: 'call:ice',
        callId,
        fromUserId: userId,
        candidate: msg.candidate,
      });
      return;
    }

    if (type === 'call:ice_restart') {
      this.sendToUser(otherId, {
        type: 'call:ice_restart',
        callId,
        fromUserId: userId,
      });
      return;
    }

    if (type === 'call:media_state') {
      this.sendToUser(otherId, {
        type: 'call:media_state',
        callId,
        fromUserId: userId,
        muted: Boolean(msg.muted),
        cameraOff: Boolean(msg.cameraOff),
      });
    }
  }

  private async handleInternalEvent(payload: InternalRealtimeEvent): Promise<boolean> {
    switch (payload.action) {
      case 'sendToUser':
        return this.sendToUser(payload.userId, payload.event);
      case 'notifyNewMessage':
        this.sendToUser(payload.userId, {
          type: 'typing:update',
          fromUserId: payload.senderUserId,
          fromNumioNumber: payload.senderNumioNumber,
          typing: false,
        });
        return this.sendToUser(payload.userId, {
          type: 'message:new',
          threadId: payload.threadId,
          message: payload.message,
          senderUserId: payload.senderUserId,
          senderNumioNumber: payload.senderNumioNumber,
        });
      case 'broadcastReadReceipt':
        if (payload.messageIds.length === 0) return false;
        return this.sendToUser(payload.senderUserId, {
          type: 'messages:read',
          threadId: payload.senderThreadId,
          messageIds: payload.messageIds,
          readAt: new Date().toISOString(),
        });
      case 'broadcastUnreadChanged':
        return this.sendToUser(payload.userId, {
          type: 'thread:unread_changed',
          threadId: payload.threadId,
          unreadCount: payload.unreadCount,
        });
      case 'broadcastMessageDeleted':
        return this.sendToUser(payload.userId, {
          type: 'message:deleted',
          threadId: payload.threadId,
          messageId: payload.messageId,
          mode: payload.mode,
        });
      case 'broadcastPinChanged':
        return this.sendToUser(payload.userId, {
          type: 'thread:pin_changed',
          threadId: payload.threadId,
          pinnedMessageId: payload.pinnedMessageId,
        });
      case 'broadcastThreadDeleted':
        return this.sendToUser(payload.userId, {
          type: 'thread:deleted',
          threadId: payload.threadId,
        });
      case 'broadcastBlockChanged':
        return this.sendToUser(payload.userId, {
          type: 'block:changed',
          blockedNumioNumber: payload.blockedNumioNumber,
          blocked: payload.blocked,
        });
      case 'disconnectUser': {
        const sockets = this.getUserSockets(payload.userId);
        const effectiveReason = payload.reason ?? 'revoked';
        const eventObj =
          effectiveReason === 'deleted'
            ? { type: 'account:deleted', reason: 'deleted' }
            : { type: 'session:revoked', reason: effectiveReason };
        const closeCode =
          effectiveReason === 'deleted' ? 4004 : effectiveReason === 'banned' ? 4005 : 4003;
        const closeText =
          effectiveReason === 'deleted'
            ? 'Account deleted'
            : effectiveReason === 'banned'
              ? 'Account banned'
              : 'Session revoked';
        for (const sock of sockets) {
          safeSend(sock, eventObj);
          await this.handleSocketClose(sock);
          safeClose(sock, closeCode, closeText);
        }
        return sockets.length > 0;
      }
      default:
        return false;
    }
  }

  private async handleSocketClose(ws: WebSocket): Promise<void> {
    this.pendingMessagesBySocket.delete(ws);
    this.pendingAuthBySocket.delete(ws);
    const unsub = this.activityUnsubs.get(ws);
    if (unsub) {
      unsub();
      this.activityUnsubs.delete(ws);
    }
    const att = readAttachment(ws);
    // Guard against duplicate webSocketError + webSocketClose callbacks on the same socket
    if (att.closed) return;
    writeAttachment(ws, { ...att, closed: true, authDeadline: undefined, activityWatchedUserId: undefined });

    const userId = att.userId;
    if (!userId) return;

    const stillOnline = this.isUserOnline(userId, ws);
    if (att.numioNumber) {
      this.emitAndBroadcastActivity({
        userId,
        numioNumber: att.numioNumber,
        category: 'connection',
        source: 'ws',
        level: 'info',
        action: stillOnline ? 'إغلاق أحد التبويبات/الأجهزة المتصلة' : 'انقطع عن التطبيق الآن (غير متصل)',
        actionEn: stillOnline ? 'Closed one live connection' : 'Disconnected (offline)',
      });
    }

    // Only mark offline if the user has NO other active non-closed socket
    if (stillOnline) {
      return;
    }

    const lastSeenAt = new Date().toISOString();
    this.ctx.waitUntil(this.writeLastSeen(userId, lastSeenAt));

    const calls = await this.listActiveCalls();
    let callsChanged = false;
    for (const call of calls) {
      if (call.callerId === userId || call.calleeId === userId) {
        const otherId = call.callerId === userId ? call.calleeId : call.callerId;
        const cleared = await this.clearCallRecord(call.callId);
        if (cleared) {
          callsChanged = true;
          this.ctx.waitUntil(
            this.recordCallLog(
              cleared,
              cleared.answeredAt ? 'completed' : cleared.callerId === userId ? 'cancelled' : 'missed'
            )
          );
        }
        this.sendToUser(otherId, { type: 'call:ended', callId: call.callId, reason: 'disconnect' });
      }
    }

    if (callsChanged) {
      await this.scheduleNextAlarm();
    }

    this.invalidateTypingCacheForUser(userId);
    const peerIds = await this.getRelatedPeerIds(userId);
    if (peerIds.length > 0) {
      let ctx: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>> | null = null;
      if (isDatabaseConfigured()) {
        try {
          ctx = await fetchReciprocalPrivacyContext(userId, peerIds);
        } catch {
          ctx = null;
        }
      }
      const subjectOnline = ctx?.viewer?.whoCanSeeOnline ?? 'everyone';
      const subjectLastSeen = ctx?.viewer?.whoCanSeeLastSeen ?? 'everyone';
      for (const peerId of peerIds) {
        this.sendToUser(peerId, {
          type: 'typing:update',
          fromUserId: userId,
          typing: false,
        });
        const peerSnap = ctx?.peers.get(peerId);
        const peerVipTier = peerSnap?.vipTier ?? 'none';
        const onlineEval =
          !isDatabaseConfigured()
            ? { allowed: true, bypass: null as PrivacyBypassSource }
            : ctx !== null
              ? evaluateReciprocalVisibility({
                  viewerSetting: peerSnap?.whoCanSeeOnline ?? 'everyone',
                  targetSetting: subjectOnline,
                  viewerSavedTarget: ctx.peerSavedViewerIds.has(peerId),
                  targetSavedViewer: ctx.viewerSavedPeerIds.has(peerId),
                  viewerVipTier: peerVipTier,
                })
              : { allowed: false, bypass: null as PrivacyBypassSource };
        const lastSeenEval =
          !isDatabaseConfigured()
            ? { allowed: true, bypass: null as PrivacyBypassSource }
            : ctx !== null
              ? evaluateReciprocalVisibility({
                  viewerSetting: peerSnap?.whoCanSeeLastSeen ?? 'everyone',
                  targetSetting: subjectLastSeen,
                  viewerSavedTarget: ctx.peerSavedViewerIds.has(peerId),
                  targetSavedViewer: ctx.viewerSavedPeerIds.has(peerId),
                  viewerVipTier: peerVipTier,
                })
              : { allowed: false, bypass: null as PrivacyBypassSource };
        const canLastSeen =
          (peerVipTier === 'vip2' || onlineEval.allowed) && lastSeenEval.allowed;
        const lsBypass = lastSeenEval.bypass ?? onlineEval.bypass;
        this.sendToUser(peerId, {
          type: 'presence:update',
          userId,
          online: false,
          ...(canLastSeen ? { lastSeenAt } : {}),
          ...(canLastSeen && lsBypass ? { lastSeenBypass: lsBypass } : {}),
        });
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    syncWorkerEnv(this.env);
    const url = new URL(request.url);

    if (url.pathname === '/internal/online-users' && request.method === 'GET') {
      return Response.json({ onlineUserIds: this.getAllOnlineUserIds() });
    }

    if (url.pathname === '/internal/event' && request.method === 'POST') {
      try {
        const payload = (await request.json()) as InternalRealtimeEvent;
        const delivered = await this.handleInternalEvent(payload);
        return Response.json({ ok: true, delivered });
      } catch {
        return Response.json({ ok: false }, { status: 400 });
      }
    }

    if (url.pathname === '/ws' || url.pathname === '/ws/') {
      const upgradeHeader = request.headers.get('upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      if (!isOriginAllowed(request)) {
        return new Response('Forbidden', { status: 403 });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      // Authenticate upgrade cookie/bearer before accepting when available
      const initialToken = extractTokenFromRequest(request);
      let initialUser: AuthenticatedUser | null = null;
      if (initialToken && isDatabaseConfigured()) {
        try {
          const session = await authenticateSessionToken(initialToken);
          if (session) {
            initialUser = session.user;
          }
        } catch {
          // Allow post-connect auth message fallback before authDeadline
        }
      }

      this.ctx.acceptWebSocket(server);

      if (initialUser) {
        writeAttachment(server, {
          userId: initialUser.id,
          numioNumber: initialUser.numioNumber,
        });
        const regTask = this.registerAuthenticatedSocket(server, initialUser)
          .catch(() => undefined)
          .finally(() => {
            this.pendingAuthBySocket.delete(server);
            void this.flushPendingMessages(server);
          });
        this.pendingAuthBySocket.set(server, regTask);
        this.ctx.waitUntil(regTask);
      } else {
        writeAttachment(server, {
          authDeadline: Date.now() + AUTH_TIMEOUT_MS,
        });
        this.ctx.waitUntil(this.scheduleNextAlarm());
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  private async flushPendingMessages(ws: WebSocket): Promise<void> {
    const queue = this.pendingMessagesBySocket.get(ws);
    if (!queue || queue.length === 0) return;
    this.pendingMessagesBySocket.delete(ws);
    for (const rawItem of queue) {
      const att = readAttachment(ws);
      if (att.closed || !att.userId || !att.numioNumber || !isSocketOpen(ws)) break;
      try {
        const parsed = JSON.parse(rawItem) as Record<string, unknown>;
        await this.dispatchAuthedMessage(ws, { userId: att.userId, numioNumber: att.numioNumber }, parsed);
      } catch {
        // Ignore malformed queued message
      }
    }
  }

  private async dispatchAuthedMessage(
    ws: WebSocket,
    authed: { userId: string; numioNumber: string },
    msg: Record<string, unknown>
  ): Promise<void> {
    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'admin:activity:subscribe') {
      if (!isAdminNumber(authed.numioNumber)) {
        safeSend(ws, { type: 'admin:activity:error', error: 'غير مصرح لك بمراقبة النشاط.' });
        return;
      }
      const rawNumber = typeof msg.numioNumber === 'string' ? msg.numioNumber.replace(/\D/g, '') : '';
      if (!/^\d{1,20}$/.test(rawNumber)) {
        safeSend(ws, { type: 'admin:activity:error', error: 'رقم المستخدم غير صالح.' });
        return;
      }
      try {
        const found = await findUserByNumioNumber(rawNumber);
        if (!found) {
          safeSend(ws, { type: 'admin:activity:error', error: 'لا يوجد حساب بهذا الرقم.' });
          return;
        }
        const targetId = String(found.row.id);
        const targetNum = String(found.row.numio_number ?? rawNumber);
        const targetName = String(found.row.display_name ?? '');
        const prevUnsub = this.activityUnsubs.get(ws);
        if (prevUnsub) {
          prevUnsub();
          this.activityUnsubs.delete(ws);
        }
        const att = readAttachment(ws);
        writeAttachment(ws, { ...att, activityWatchedUserId: targetId });
        const unsub = subscribeUserActivity(targetId, (event) => {
          safeSend(ws, { type: 'admin:activity:event', event });
        });
        this.activityUnsubs.set(ws, unsub);
        safeSend(ws, {
          type: 'admin:activity:subscribed',
          user: {
            id: targetId,
            numioNumber: targetNum,
            displayName: targetName,
            isOnline: this.isUserOnline(targetId),
            recording: isUserRecordingInBackground(targetId),
          },
        });
      } catch {
        safeSend(ws, { type: 'admin:activity:error', error: 'تعذر العثور على المستخدم حالياً.' });
      }
      return;
    }

    if (type === 'admin:activity:unsubscribe') {
      const prevUnsub = this.activityUnsubs.get(ws);
      if (prevUnsub) {
        prevUnsub();
        this.activityUnsubs.delete(ws);
      }
      const att = readAttachment(ws);
      writeAttachment(ws, { ...att, activityWatchedUserId: undefined });
      safeSend(ws, { type: 'admin:activity:unsubscribed' });
      return;
    }

    if (type === 'activity:event') {
      const nowMs = Date.now();
      const win = this.activityWindowBySocket.get(ws);
      if (!win || nowMs - win.start >= 1000) {
        this.activityWindowBySocket.set(ws, { start: nowMs, count: 1 });
      } else {
        win.count += 1;
        if (win.count > 60) return;
      }
      const action = sanitizeActivityText(msg.action, 140);
      if (!action) return;
      this.emitAndBroadcastActivity({
        userId: authed.userId,
        numioNumber: authed.numioNumber,
        category: normalizeActivityCategory(msg.category, 'ui'),
        source: 'client',
        level: normalizeActivityLevel(msg.level, 'info'),
        action,
        actionEn: sanitizeActivityText(msg.actionEn || action, 140),
        detail: sanitizeActivityText(msg.detail, 240) || undefined,
      });
      return;
    }

    if (type === 'presence:sync') {
      this.invalidateTypingCacheForUser(authed.userId);
      const peerIds = await this.getRelatedPeerIds(authed.userId);
      const {
        onlinePeerIds,
        lastSeenByPeerId,
        onlineBypassByPeerId,
        lastSeenBypassByPeerId,
      } = await this.buildPresenceForViewer(authed.userId, peerIds);
      safeSend(ws, {
        type: 'presence:sync_ok',
        onlinePeerIds,
        lastSeenByPeerId,
        onlineBypassByPeerId,
        lastSeenBypassByPeerId,
      });
      return;
    }

    if (type === 'typing:start' || type === 'typing:stop') {
      const peerUserId = typeof msg.peerUserId === 'string' ? msg.peerUserId.trim() : '';
      if (!peerUserId || peerUserId === authed.userId) {
        return;
      }
      const isTyping = type === 'typing:start';
      this.emitAndBroadcastActivity({
        userId: authed.userId,
        numioNumber: authed.numioNumber,
        category: 'message',
        source: 'ws',
        level: 'info',
        action: isTyping ? 'بدأ بالكتابة داخل محادثة' : 'توقف عن الكتابة',
        actionEn: isTyping ? 'Started typing in a chat' : 'Stopped typing',
      });
      if (!this.isUserOnline(peerUserId)) {
        return;
      }
      const { allowed, bypass } = await this.evaluateTypingVisibility(
        authed.userId,
        authed.numioNumber,
        peerUserId
      );
      if (!allowed) return;
      this.sendToUser(peerUserId, {
        type: 'typing:update',
        fromUserId: authed.userId,
        fromNumioNumber: authed.numioNumber,
        typing: isTyping,
        ...(isTyping && bypass ? { typingBypass: bypass } : {}),
      });
      return;
    }

    if (type === 'call:invite') {
      await this.handleCallInvite(ws, { id: authed.userId, numioNumber: authed.numioNumber }, msg);
      return;
    }

    if (
      type === 'call:accept' ||
      type === 'call:reject' ||
      type === 'call:end' ||
      type === 'call:offer' ||
      type === 'call:answer' ||
      type === 'call:ice' ||
      type === 'call:ice_restart' ||
      type === 'call:media_state'
    ) {
      await this.handleCallSignal(ws, authed.userId, type, msg);
    }
  }

  async webSocketMessage(ws: WebSocket, rawMessage: string | ArrayBuffer): Promise<void> {
    syncWorkerEnv(this.env);
    const size = typeof rawMessage === 'string' ? rawMessage.length : rawMessage.byteLength;
    if (size > MAX_WS_PAYLOAD_BYTES) {
      safeClose(ws, 1009, 'Message too big');
      return;
    }

    let text: string;
    if (typeof rawMessage === 'string') {
      text = rawMessage;
    } else {
      text = new TextDecoder().decode(rawMessage);
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'ping') {
      safeSend(ws, { type: 'pong' });
      return;
    }

    const att = readAttachment(ws);
    if (att.closed) return;

    if (type === 'auth') {
      if (att.userId || this.pendingAuthBySocket.has(ws)) return;
      const token = typeof msg.token === 'string' ? msg.token.trim() : '';
      if (!token || !isDatabaseConfigured()) {
        safeClose(ws, 4001, 'Unauthorized');
        return;
      }
      const authTask = (async () => {
        try {
          const session = await authenticateSessionToken(token);
          if (!session) {
            safeClose(ws, 4001, 'Unauthorized');
            return;
          }
          await this.registerAuthenticatedSocket(ws, session.user);
        } catch {
          safeClose(ws, 4001, 'Unauthorized');
        }
      })().finally(() => {
        this.pendingAuthBySocket.delete(ws);
        void this.flushPendingMessages(ws);
      });
      this.pendingAuthBySocket.set(ws, authTask);
      await authTask;
      return;
    }

    // Wait for in-flight upgrade/explicit auth registration before dropping or dispatching messages
    const inFlightAuth = this.pendingAuthBySocket.get(ws);
    if (inFlightAuth) {
      let queue = this.pendingMessagesBySocket.get(ws);
      if (!queue) {
        queue = [];
        this.pendingMessagesBySocket.set(ws, queue);
      }
      if (queue.length < MAX_PENDING_PREAUTH_MESSAGES) {
        queue.push(text);
      }
      return;
    }

    if (!att.userId || !att.numioNumber) {
      let queue = this.pendingMessagesBySocket.get(ws);
      if (!queue) {
        queue = [];
        this.pendingMessagesBySocket.set(ws, queue);
      }
      if (queue.length < MAX_PENDING_PREAUTH_MESSAGES) {
        queue.push(text);
      }
      return;
    }

    await this.dispatchAuthedMessage(ws, { userId: att.userId, numioNumber: att.numioNumber }, msg);
  }

  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    syncWorkerEnv(this.env);
    await this.handleSocketClose(ws);
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    syncWorkerEnv(this.env);
    await this.handleSocketClose(ws);
  }

  async alarm(): Promise<void> {
    syncWorkerEnv(this.env);
    const now = Date.now();

    // 1. Close sockets that never authenticated within 15s
    for (const sock of this.ctx.getWebSockets()) {
      const att = readAttachment(sock);
      if (!att.closed && !att.userId && typeof att.authDeadline === 'number' && att.authDeadline <= now) {
        writeAttachment(sock, { ...att, closed: true, authDeadline: undefined });
        safeClose(sock, 4001, 'Unauthorized');
      }
    }

    // 2. Expire ringing calls past 45s
    const calls = await this.listActiveCalls();
    for (const call of calls) {
      if (call.status === 'ringing' && typeof call.ringDeadline === 'number' && call.ringDeadline <= now) {
        const expired = await this.clearCallRecord(call.callId);
        if (!expired) continue;
        this.ctx.waitUntil(this.recordCallLog(expired, 'missed'));
        this.sendToUser(expired.callerId, { type: 'call:rejected', callId: expired.callId, reason: 'timeout' });
        this.sendToUser(expired.calleeId, { type: 'call:ended', callId: expired.callId, reason: 'timeout' });
      }
    }

    await this.scheduleNextAlarm();
  }
}
