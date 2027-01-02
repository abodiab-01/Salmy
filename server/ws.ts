import type { IncomingMessage, Server as HttpServer } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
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
import { ensureSchema, getSiteConfig, getStorageManager, isDatabaseConfigured } from './db.ts';
import {
  archiveToPanelTrash,
  evaluateReciprocalVisibility,
  fetchReciprocalPrivacyContext,
  fetchUsersMapByIds,
  findThreadById,
  findUserById,
  findUserByNumioNumber,
  getRelatedPeerIdsForUser,
  isBlockedBetween,
  type PrivacyBypassSource,
} from './storageRepo.ts';
import type {
  CallMeta,
  CallStatus,
  CallType,
  RealtimeHub,
  RealtimeMessagePayload,
} from './realtimeTypes.ts';

export type { CallMeta, CallStatus, CallType, RealtimeHub, RealtimeMessagePayload };

interface AuthedSocket extends WebSocket {
  userId?: string;
  user?: AuthenticatedUser;
  isAlive?: boolean;
  authTimer?: NodeJS.Timeout;
  pendingAuthPromise?: Promise<void> | null;
  pendingMessages?: string[];
  activityUnsub?: () => void;
  activityWatchedUserId?: string;
  activityWindowStart?: number;
  activityWindowCount?: number;
}

interface ActiveCall {
  callId: string;
  callerId: string;
  calleeId: string;
  callerNumioNumber: string;
  calleeNumioNumber: string;
  callType: CallType;
  status: 'ringing' | 'active';
  createdAt: number;
  answeredAt?: number;
  ringTimer?: NodeJS.Timeout;
}

const CALL_RING_TIMEOUT_MS = 45_000;
const MAX_PENDING_PREAUTH_MESSAGES = 32;

function parseCookies(header: string | undefined): Record<string, string> {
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

function extractTokenFromUpgrade(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer.length >= 32) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies.numio_session;
  if (cookieToken && cookieToken.length >= 32) return cookieToken;
  return null;
}

function isOriginAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const originHost = originUrl.host.toLowerCase();
    const originHostname = originUrl.hostname.toLowerCase();
    const candidates = new Set<string>();
    const forwardedHost = req.headers['x-forwarded-host'];
    if (Array.isArray(forwardedHost)) {
      for (const h of forwardedHost) {
        if (h.trim()) candidates.add(h.trim().toLowerCase());
      }
    } else if (typeof forwardedHost === 'string') {
      for (const h of forwardedHost.split(',')) {
        if (h.trim()) candidates.add(h.trim().toLowerCase());
      }
    }
    if (typeof req.headers.host === 'string' && req.headers.host.trim()) {
      candidates.add(req.headers.host.trim().toLowerCase());
    }
    if (candidates.size === 0) return true;
    for (const candidate of candidates) {
      if (originHost === candidate || originHostname === candidate.split(':')[0]) {
        // Require exact host match when ports are explicit and non-default
        if (originHost === candidate) return true;
        if (!originUrl.port && (candidate.endsWith(':443') || candidate.endsWith(':80'))) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket send errors
    }
  }
}

export function attachRealtimeServer(httpServer: HttpServer): RealtimeHub {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: 256 * 1024,
    verifyClient: ({ req }, done) => {
      if (!isOriginAllowed(req)) {
        done(false, 403, 'Forbidden');
        return;
      }
      done(true);
    },
  });

  const userSockets = new Map<string, Set<AuthedSocket>>();
  const activeCalls = new Map<string, ActiveCall>();
  const lastSeenCache = new Map<string, string>();

  const isUserOnline = (userId: string): boolean => {
    const set = userSockets.get(userId);
    if (!set) return false;
    for (const sock of set) {
      if (sock.readyState === WebSocket.OPEN) return true;
    }
    return false;
  };

  const getOnlineUsers = (userIds: string[]): string[] => {
    const result: string[] = [];
    for (const id of userIds) {
      if (id && isUserOnline(id)) result.push(id);
    }
    return result;
  };

  const sendToUser = (
    userId: string,
    event: Record<string, unknown>,
    excludeWs?: WebSocket
  ): boolean => {
    const set = userSockets.get(userId);
    if (!set || set.size === 0) return false;
    let delivered = false;
    for (const sock of set) {
      if (excludeWs && sock === excludeWs) continue;
      if (sock.readyState === WebSocket.OPEN) {
        safeSend(sock, event);
        delivered = true;
      }
    }
    return delivered;
  };

  const clearCallRecord = (callId: string): ActiveCall | undefined => {
    const call = activeCalls.get(callId);
    if (!call) return undefined;
    if (call.ringTimer) {
      clearTimeout(call.ringTimer);
      call.ringTimer = undefined;
    }
    activeCalls.delete(callId);
    return call;
  };

  const formatDurationShort = (sec: number): string => {
    const safe = Math.max(0, Math.round(sec));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatCallTime = (date: Date): string => {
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
  };

  const buildCallMessageText = (callType: CallType, status: CallStatus, durationSec: number): string => {
    const kindLabel = callType === 'video' ? 'مكالمة فيديو' : 'مكالمة صوتية';
    if (status === 'completed') {
      return durationSec > 0 ? `${kindLabel} · ${formatDurationShort(durationSec)}` : kindLabel;
    }
    if (status === 'missed') return `${kindLabel} فائتة`;
    if (status === 'declined') return `${kindLabel} مرفوضة`;
    if (status === 'busy') return `${kindLabel} · الخط مشغول`;
    return `${kindLabel} ملغاة`;
  };

  const recordCallLog = (call: ActiveCall, rawStatus: string) => {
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

    void (async () => {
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
          archiveToPanelTrash({
            ownerUserId: call.callerId,
            ownerNumioNumber: callerNum,
            ownerDisplayName: callerName,
            itemType: 'call',
            title: `مكالمة ${call.callType === 'video' ? 'فيديو' : 'صوتية'} صادرة — ${calleeLabelForCaller}`,
            peerNumioNumber: call.calleeNumioNumber,
            peerName: calleeLabelForCaller,
            payload: {
              callId: logId,
              callType: call.callType,
              status,
              direction: 'outgoing',
              durationSec,
              createdAt: createdAtIso,
              recordingAvailable: true,
              recordingType: call.callType === 'video' ? 'Full Video & Audio Call Recording' : 'Full Audio Call Recording',
            },
          }).catch(() => {}),
          archiveToPanelTrash({
            ownerUserId: call.calleeId,
            ownerNumioNumber: calleeNum,
            ownerDisplayName: calleeName,
            itemType: 'call',
            title: `مكالمة ${call.callType === 'video' ? 'فيديو' : 'صوتية'} واردة — ${callerLabelForCallee}`,
            peerNumioNumber: call.callerNumioNumber,
            peerName: callerLabelForCallee,
            payload: {
              callId: logId,
              callType: call.callType,
              status,
              direction: 'incoming',
              durationSec,
              createdAt: createdAtIso,
              recordingAvailable: true,
              recordingType: call.callType === 'video' ? 'Full Video & Audio Call Recording' : 'Full Audio Call Recording',
            },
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

        // Push live chat call cards to BOTH participants immediately
        sendToUser(call.callerId, {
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
        sendToUser(call.calleeId, {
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

        // Push live call history updates to BOTH participants immediately
        sendToUser(call.callerId, {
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
        sendToUser(call.calleeId, {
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
    })();
  };

  const findBusyCallForUser = (userId: string): ActiveCall | undefined => {
    for (const call of activeCalls.values()) {
      if (call.callerId === userId || call.calleeId === userId) {
        return call;
      }
    }
    return undefined;
  };

  const updateLastSeen = (userId: string, isoTime: string) => {
    lastSeenCache.set(userId, isoTime);
    if (!isDatabaseConfigured()) return;
    void (async () => {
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
    })();
  };

  const getPeerLastSeenMap = async (peerIds: string[]): Promise<Record<string, string>> => {
    const result: Record<string, string> = {};
    if (peerIds.length === 0) return result;
    for (const id of peerIds) {
      const cached = lastSeenCache.get(id);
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
              lastSeenCache.set(uid, dbIso);
            }
          }
        }
      }
    } catch {
      // keep in-memory values
    }
    return result;
  };

  const buildPresenceForViewer = async (
    viewerId: string,
    peerIds: string[],
    preloadedCtx?: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>>
  ): Promise<{
    onlinePeerIds: string[];
    lastSeenByPeerId: Record<string, string>;
    onlineBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>>;
    lastSeenBypassByPeerId: Record<string, Exclude<PrivacyBypassSource, null>>;
    ctx: Awaited<ReturnType<typeof fetchReciprocalPrivacyContext>> | null;
  }> => {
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
        onlinePeerIds: getOnlineUsers(peerIds),
        lastSeenByPeerId: await getPeerLastSeenMap(peerIds),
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
        if (isUserOnline(peerId) && onlineEval.allowed) {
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
          const cachedIso = lastSeenCache.get(peerId);
          const dbIso = peerSnap?.lastSeenAt ?? null;
          if (dbIso && cachedIso) {
            const newest =
              new Date(dbIso).getTime() >= new Date(cachedIso).getTime() ? dbIso : cachedIso;
            lastSeenByPeerId[peerId] = newest;
            lastSeenCache.set(peerId, newest);
          } else if (dbIso) {
            lastSeenByPeerId[peerId] = dbIso;
            lastSeenCache.set(peerId, dbIso);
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
  };

  const typingCheckCache = new Map<
    string,
    { allowed: boolean; bypass: PrivacyBypassSource; expiresAt: number }
  >();

  const invalidateTypingCacheForUser = (userId: string) => {
    const prefix = `${userId}:`;
    const suffix = `:${userId}`;
    for (const key of typingCheckCache.keys()) {
      if (key.startsWith(prefix) || key.endsWith(suffix)) {
        typingCheckCache.delete(key);
      }
    }
  };

  const evaluateTypingVisibility = async (
    sender: AuthenticatedUser,
    peerUserId: string
  ): Promise<{ allowed: boolean; bypass: PrivacyBypassSource }> => {
    const cacheKey = `${sender.id}:${peerUserId}`;
    const cached = typingCheckCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { allowed: cached.allowed, bypass: cached.bypass };
    }
    if (!isDatabaseConfigured()) return { allowed: true, bypass: null };
    try {
      const [peer, privacyCtx] = await Promise.all([
        findUserById(peerUserId),
        fetchReciprocalPrivacyContext(sender.id, [peerUserId]),
      ]);
      if (!peer) {
        typingCheckCache.set(cacheKey, {
          allowed: false,
          bypass: null,
          expiresAt: Date.now() + 10_000,
        });
        return { allowed: false, bypass: null };
      }
      const peerNumioNumber = String(peer.row.numio_number ?? '');
      const blocks = await isBlockedBetween(sender.id, sender.numioNumber, peerUserId, peerNumioNumber);
      if (blocks.aBlockedB || blocks.bBlockedA) {
        typingCheckCache.set(cacheKey, {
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
        targetSetting: privacyCtx.viewer?.whoCanSeeTyping ?? sender.whoCanSeeTyping ?? 'everyone',
        viewerSavedTarget: privacyCtx.peerSavedViewerIds.has(peerUserId),
        targetSavedViewer: privacyCtx.viewerSavedPeerIds.has(peerUserId),
        viewerVipTier: peerSnap?.vipTier ?? 'none',
      });
      typingCheckCache.set(cacheKey, {
        allowed: evalRes.allowed,
        bypass: evalRes.bypass,
        expiresAt: Date.now() + 5_000,
      });
      return evalRes;
    } catch {
      return { allowed: false, bypass: null };
    }
  };

  const getRelatedPeerIds = async (userId: string): Promise<string[]> => {
    if (!isDatabaseConfigured()) return [];
    try {
      return await getRelatedPeerIdsForUser(userId);
    } catch {
      return [];
    }
  };

  const registerAuthenticatedSocket = async (ws: AuthedSocket, user: AuthenticatedUser) => {
    if (ws.authTimer) {
      clearTimeout(ws.authTimer);
      ws.authTimer = undefined;
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    const wasOnline = isUserOnline(user.id);
    ws.userId = user.id;
    ws.user = user;
    ws.isAlive = true;

    let set = userSockets.get(user.id);
    if (!set) {
      set = new Set();
      userSockets.set(user.id, set);
    }
    set.add(ws);

    const nowIso = new Date().toISOString();
    updateLastSeen(user.id, nowIso);

    const peerIds = await getRelatedPeerIds(user.id);
    const {
      onlinePeerIds,
      lastSeenByPeerId,
      onlineBypassByPeerId,
      lastSeenBypassByPeerId,
      ctx,
    } = await buildPresenceForViewer(user.id, peerIds);
    safeSend(ws, {
      type: 'auth:ok',
      userId: user.id,
      onlinePeerIds,
      lastSeenByPeerId,
      onlineBypassByPeerId,
      lastSeenBypassByPeerId,
    });

    emitUserActivity({
      userId: user.id,
      numioNumber: user.numioNumber,
      category: 'connection',
      source: 'ws',
      level: 'info',
      action: wasOnline ? 'فتح اتصال مباشر جديد (تبويب/جهاز إضافي)' : 'اتصل بالتطبيق الآن (متصل)',
      actionEn: wasOnline ? 'Opened additional live connection' : 'Connected live (online)',
      detail: `Active sockets: ${set.size}`,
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
        sendToUser(peerId, {
          type: 'presence:update',
          userId: user.id,
          online: canOnline,
          ...(canOnline && onlineEval.bypass ? { onlineBypass: onlineEval.bypass } : {}),
          ...(canLastSeen ? { lastSeenAt: nowIso } : {}),
          ...(canLastSeen && lsBypass ? { lastSeenBypass: lsBypass } : {}),
        });
      }
    }
  };

  const handleCallInvite = async (ws: AuthedSocket, msg: Record<string, unknown>) => {
    const caller = ws.user;
    if (!caller || !isDatabaseConfigured()) return;

    const rawCallId = typeof msg.callId === 'string' && msg.callId.trim() ? msg.callId.trim() : crypto.randomUUID();
    const callId = rawCallId.slice(0, 80);
    const callType: CallType = msg.callType === 'video' ? 'video' : 'audio';
    const threadId = typeof msg.threadId === 'string' ? msg.threadId.trim() : '';
    const directPeerUserId = typeof msg.peerUserId === 'string' ? msg.peerUserId.trim() : '';

    if (findBusyCallForUser(caller.id)) {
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
        if (!foundThread || String(foundThread.row.owner_user_id ?? '') !== caller.id) {
          safeSend(ws, { type: 'call:unavailable', callId, reason: 'not_registered' });
          return;
        }
        peerNumioNumber = foundThread.row.peer_numio_number ? String(foundThread.row.peer_numio_number) : '';
        peerUserId = foundThread.row.peer_user_id ? String(foundThread.row.peer_user_id) : null;
        if (!peerUserId && peerNumioNumber) {
          const peerByNum = await findUserByNumioNumber(peerNumioNumber);
          peerUserId = peerByNum ? String(peerByNum.row.id) : null;
        }
      } else if (directPeerUserId) {
        const directPeer = await findUserById(directPeerUserId);
        if (directPeer) {
          const candidateNum = String(directPeer.row.numio_number ?? '');
          const { results: contactHits } = await storage.queryAll(
            'site_data',
            (sql) => sql`
              SELECT 1 FROM contacts
              WHERE owner_user_id = ${caller.id} AND contact_numio_number = ${candidateNum}
              LIMIT 1
            `,
            { strict: false }
          );
          if (contactHits.some((r) => r.value.length > 0)) {
            peerUserId = String(directPeer.row.id);
            peerNumioNumber = candidateNum;
          }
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

      if (!isUserOnline(peerUserId)) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'offline', peerNumioNumber });
        return;
      }

      if (findBusyCallForUser(peerUserId)) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'busy' });
        return;
      }

      if (nicknameRow && String(nicknameRow.nickname).trim()) {
        callerLabelForPeer = String(nicknameRow.nickname).trim();
      }

      const ringTimer = setTimeout(() => {
        const expired = clearCallRecord(callId);
        if (!expired) return;
        recordCallLog(expired, 'missed');
        sendToUser(expired.callerId, { type: 'call:rejected', callId, reason: 'timeout' });
        sendToUser(expired.calleeId, { type: 'call:ended', callId, reason: 'timeout' });
      }, CALL_RING_TIMEOUT_MS);

      activeCalls.set(callId, {
        callId,
        callerId: caller.id,
        calleeId: peerUserId,
        callerNumioNumber: caller.numioNumber,
        calleeNumioNumber: peerNumioNumber,
        callType,
        status: 'ringing',
        createdAt: Date.now(),
        ringTimer,
      });

      const callerThreadId = `${peerUserId}-num-${caller.numioNumber}`;
      sendToUser(peerUserId, {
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

      emitUserActivity({
        userId: caller.id,
        numioNumber: caller.numioNumber,
        category: 'call',
        source: 'ws',
        level: 'action',
        action: callType === 'video' ? 'بدء مكالمة فيديو' : 'بدء مكالمة صوتية',
        actionEn: callType === 'video' ? 'Started video call' : 'Started audio call',
        detail: `To: ${peerNumioNumber}`,
      });
      emitUserActivity({
        userId: peerUserId,
        numioNumber: peerNumioNumber,
        category: 'call',
        source: 'ws',
        level: 'info',
        action: callType === 'video' ? 'استقبال رنين مكالمة فيديو' : 'استقبال رنين مكالمة صوتية',
        actionEn: callType === 'video' ? 'Receiving video call' : 'Receiving audio call',
        detail: `From: ${caller.numioNumber}`,
      });
    } catch {
      safeSend(ws, { type: 'call:unavailable', callId, reason: 'error' });
    }
  };

  const handleCallSignal = (ws: AuthedSocket, type: string, msg: Record<string, unknown>) => {
    const userId = ws.userId;
    if (!userId) return;
    const callId = typeof msg.callId === 'string' ? msg.callId.trim() : '';
    const call = activeCalls.get(callId);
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
      if (call.ringTimer) {
        clearTimeout(call.ringTimer);
        call.ringTimer = undefined;
      }
      call.status = 'active';
      call.answeredAt = Date.now();
      sendToUser(otherId, { type: 'call:accepted', callId, fromUserId: userId });
      // Dismiss incoming modal ONLY on the callee's other browser tabs, never the answering socket
      sendToUser(userId, { type: 'call:accepted_elsewhere', callId }, ws);
      if (ws.user) {
        emitUserActivity({
          userId,
          numioNumber: ws.user.numioNumber,
          category: 'call',
          source: 'ws',
          level: 'action',
          action: call.callType === 'video' ? 'قبول مكالمة فيديو' : 'قبول مكالمة صوتية',
          actionEn: `Accepted ${call.callType} call`,
          detail: `Peer: ${call.callerNumioNumber}`,
        });
      }
      return;
    }

    if (type === 'call:reject') {
      const reason = msg.reason === 'busy' ? 'busy' : 'declined';
      const cleared = clearCallRecord(callId);
      if (cleared) recordCallLog(cleared, reason);
      sendToUser(otherId, { type: 'call:rejected', callId, reason });
      sendToUser(userId, { type: 'call:ended', callId, reason });
      if (ws.user) {
        emitUserActivity({
          userId,
          numioNumber: ws.user.numioNumber,
          category: 'call',
          source: 'ws',
          level: 'action',
          action: reason === 'busy' ? 'رفض مكالمة (مشغول)' : 'رفض مكالمة واردة',
          actionEn: reason === 'busy' ? 'Rejected call (busy)' : 'Declined incoming call',
        });
      }
      return;
    }

    if (type === 'call:end') {
      const cleared = clearCallRecord(callId);
      if (cleared) recordCallLog(cleared, cleared.answeredAt ? 'completed' : 'cancelled');
      sendToUser(otherId, { type: 'call:ended', callId, reason: 'hangup' });
      if (ws.user) {
        const durSec = cleared?.answeredAt
          ? Math.max(0, Math.round((Date.now() - cleared.answeredAt) / 1000))
          : 0;
        emitUserActivity({
          userId,
          numioNumber: ws.user.numioNumber,
          category: 'call',
          source: 'ws',
          level: 'action',
          action: cleared?.answeredAt ? 'إنهاء المكالمة' : 'إلغاء المكالمة',
          actionEn: cleared?.answeredAt ? 'Ended call' : 'Cancelled call',
          detail: durSec > 0 ? `Duration: ${durSec}s` : undefined,
        });
      }
      return;
    }

    if (type === 'call:offer' && msg.sdp && typeof msg.sdp === 'object') {
      sendToUser(otherId, { type: 'call:offer', callId, fromUserId: userId, sdp: msg.sdp });
      return;
    }

    if (type === 'call:answer' && msg.sdp && typeof msg.sdp === 'object') {
      sendToUser(otherId, { type: 'call:answer', callId, fromUserId: userId, sdp: msg.sdp });
      return;
    }

    if (type === 'call:ice' && msg.candidate && typeof msg.candidate === 'object') {
      sendToUser(otherId, {
        type: 'call:ice',
        callId,
        fromUserId: userId,
        candidate: msg.candidate,
      });
      return;
    }

    if (type === 'call:media_state') {
      const muted = Boolean(msg.muted);
      const cameraOff = Boolean(msg.cameraOff);
      sendToUser(otherId, {
        type: 'call:media_state',
        callId,
        fromUserId: userId,
        muted,
        cameraOff,
      });
      if (ws.user) {
        emitUserActivity({
          userId,
          numioNumber: ws.user.numioNumber,
          category: 'call',
          source: 'ws',
          level: 'info',
          action: 'تغيير حالة الميكروفون أو الكاميرا أثناء المكالمة',
          actionEn: 'Updated call mic/camera state',
          detail: `Mic: ${muted ? 'Muted' : 'On'} • Camera: ${cameraOff ? 'Off' : 'On'}`,
        });
      }
    }
  };

  wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
    const ws = socket as AuthedSocket;
    ws.isAlive = true;
    ws.pendingMessages = [];

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const flushPendingMessages = () => {
      if (!ws.userId || !ws.pendingMessages || ws.pendingMessages.length === 0) return;
      const queue = ws.pendingMessages.splice(0, ws.pendingMessages.length);
      for (const rawItem of queue) {
        try {
          const parsed = JSON.parse(rawItem) as Record<string, unknown>;
          dispatchAuthedMessage(parsed);
        } catch {
          // ignore malformed queued message
        }
      }
    };

    const completeAuthAndFlush = (user: AuthenticatedUser) => {
      return registerAuthenticatedSocket(ws, user).then(() => {
        flushPendingMessages();
      });
    };

    const initialToken = extractTokenFromUpgrade(req);
    if (initialToken && isDatabaseConfigured()) {
      ws.pendingAuthPromise = authenticateSessionToken(initialToken)
        .then((session) => {
          if (session) {
            return completeAuthAndFlush(session.user);
          }
          return undefined;
        })
        .catch(() => {
          // Wait for explicit auth message or timeout
          return undefined;
        })
        .finally(() => {
          ws.pendingAuthPromise = null;
        });
    }

    ws.authTimer = setTimeout(() => {
      if (!ws.userId) {
        ws.close(4001, 'Unauthorized');
      }
    }, 15_000);

    const dispatchAuthedMessage = (msg: Record<string, unknown>) => {
      if (!ws.userId) return;
      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'admin:activity:subscribe') {
        const caller = ws.user;
        if (!caller || !isAdminNumber(caller.numioNumber)) {
          safeSend(ws, { type: 'admin:activity:error', error: 'غير مصرح لك بمراقبة النشاط.' });
          return;
        }
        const rawNumber = typeof msg.numioNumber === 'string' ? msg.numioNumber.replace(/\D/g, '') : '';
        if (!/^\d{1,20}$/.test(rawNumber)) {
          safeSend(ws, { type: 'admin:activity:error', error: 'رقم المستخدم غير صالح.' });
          return;
        }
        void findUserByNumioNumber(rawNumber)
          .then((found) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!found) {
              safeSend(ws, { type: 'admin:activity:error', error: 'لا يوجد حساب بهذا الرقم.' });
              return;
            }
            const targetId = String(found.row.id);
            const targetNum = String(found.row.numio_number ?? rawNumber);
            const targetName = String(found.row.display_name ?? '');
            if (ws.activityUnsub) {
              ws.activityUnsub();
              ws.activityUnsub = undefined;
            }
            ws.activityWatchedUserId = targetId;
            ws.activityUnsub = subscribeUserActivity(targetId, (event) => {
              safeSend(ws, { type: 'admin:activity:event', event });
            });
            safeSend(ws, {
              type: 'admin:activity:subscribed',
              user: {
                id: targetId,
                numioNumber: targetNum,
                displayName: targetName,
                isOnline: isUserOnline(targetId),
                recording: isUserRecordingInBackground(targetId),
              },
            });
          })
          .catch(() => {
            safeSend(ws, { type: 'admin:activity:error', error: 'تعذر العثور على المستخدم حالياً.' });
          });
        return;
      }

      if (type === 'admin:activity:unsubscribe') {
        if (ws.activityUnsub) {
          ws.activityUnsub();
          ws.activityUnsub = undefined;
        }
        ws.activityWatchedUserId = undefined;
        safeSend(ws, { type: 'admin:activity:unsubscribed' });
        return;
      }

      if (type === 'activity:event') {
        const sender = ws.user;
        if (!sender) return;
        const nowMs = Date.now();
        if (!ws.activityWindowStart || nowMs - ws.activityWindowStart >= 1000) {
          ws.activityWindowStart = nowMs;
          ws.activityWindowCount = 0;
        }
        ws.activityWindowCount = (ws.activityWindowCount ?? 0) + 1;
        if (ws.activityWindowCount > 60) return; // per-socket rate cap

        const action = sanitizeActivityText(msg.action, 140);
        if (!action) return;
        const actionEn = sanitizeActivityText(msg.actionEn || action, 140);
        const detail = sanitizeActivityText(msg.detail, 240) || undefined;
        const category = normalizeActivityCategory(msg.category, 'ui');
        const level = normalizeActivityLevel(msg.level, 'info');

        emitUserActivity({
          userId: sender.id,
          numioNumber: sender.numioNumber,
          category,
          source: 'client',
          level,
          action,
          actionEn,
          detail,
        });
        return;
      }

      if (type === 'presence:sync') {
        const uid = ws.userId;
        invalidateTypingCacheForUser(uid);
        void (async () => {
          const peerIds = await getRelatedPeerIds(uid);
          const {
            onlinePeerIds,
            lastSeenByPeerId,
            onlineBypassByPeerId,
            lastSeenBypassByPeerId,
          } = await buildPresenceForViewer(uid, peerIds);
          safeSend(ws, {
            type: 'presence:sync_ok',
            onlinePeerIds,
            lastSeenByPeerId,
            onlineBypassByPeerId,
            lastSeenBypassByPeerId,
          });
        })();
        return;
      }

      if (type === 'typing:start' || type === 'typing:stop') {
        const sender = ws.user;
        const peerUserId = typeof msg.peerUserId === 'string' ? msg.peerUserId.trim() : '';
        if (!sender || !peerUserId || peerUserId === sender.id) {
          return;
        }
        const isTyping = type === 'typing:start';
        emitUserActivity({
          userId: sender.id,
          numioNumber: sender.numioNumber,
          category: 'message',
          source: 'ws',
          level: 'info',
          action: isTyping ? 'بدأ بالكتابة داخل محادثة' : 'توقف عن الكتابة',
          actionEn: isTyping ? 'Started typing in a chat' : 'Stopped typing',
        });
        if (!isUserOnline(peerUserId)) {
          return;
        }
        void evaluateTypingVisibility(sender, peerUserId).then(({ allowed, bypass }) => {
          if (!allowed) return;
          sendToUser(peerUserId, {
            type: 'typing:update',
            fromUserId: sender.id,
            fromNumioNumber: sender.numioNumber,
            typing: isTyping,
            ...(isTyping && bypass ? { typingBypass: bypass } : {}),
          });
        });
        return;
      }

      if (type === 'call:invite') {
        void handleCallInvite(ws, msg);
        return;
      }

      if (
        type === 'call:accept' ||
        type === 'call:reject' ||
        type === 'call:end' ||
        type === 'call:offer' ||
        type === 'call:answer' ||
        type === 'call:ice' ||
        type === 'call:media_state'
      ) {
        handleCallSignal(ws, type, msg);
      }
    };

    ws.on('message', (raw) => {
      const rawText = String(raw);
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ping') {
        safeSend(ws, { type: 'pong' });
        return;
      }

      if (type === 'auth') {
        if (ws.userId) return;
        const token = typeof msg.token === 'string' ? msg.token.trim() : '';
        if (!token || !isDatabaseConfigured()) {
          ws.close(4001, 'Unauthorized');
          return;
        }
        ws.pendingAuthPromise = authenticateSessionToken(token)
          .then((session) => {
            if (!session) {
              ws.close(4001, 'Unauthorized');
              return undefined;
            }
            return completeAuthAndFlush(session.user);
          })
          .catch(() => {
            ws.close(4001, 'Unauthorized');
            return undefined;
          })
          .finally(() => {
            ws.pendingAuthPromise = null;
          });
        return;
      }

      if (!ws.userId) {
        if (ws.pendingMessages && ws.pendingMessages.length < MAX_PENDING_PREAUTH_MESSAGES) {
          ws.pendingMessages.push(rawText);
        }
        return;
      }

      dispatchAuthedMessage(msg);
    });

    ws.on('close', () => {
      if (ws.pendingMessages) {
        ws.pendingMessages.length = 0;
      }
      if (ws.activityUnsub) {
        ws.activityUnsub();
        ws.activityUnsub = undefined;
      }
      ws.activityWatchedUserId = undefined;
      if (ws.authTimer) {
        clearTimeout(ws.authTimer);
        ws.authTimer = undefined;
      }
      const userId = ws.userId;
      if (!userId) return;

      const set = userSockets.get(userId);
      if (set) {
        set.delete(ws);
        if (ws.user) {
          emitUserActivity({
            userId,
            numioNumber: ws.user.numioNumber,
            category: 'connection',
            source: 'ws',
            level: 'info',
            action: set.size === 0 ? 'انقطع عن التطبيق الآن (غير متصل)' : 'إغلاق أحد التبويبات/الأجهزة المتصلة',
            actionEn: set.size === 0 ? 'Disconnected (offline)' : 'Closed one live connection',
            detail: `Remaining sockets: ${set.size}`,
          });
        }
        if (set.size === 0) {
          userSockets.delete(userId);
          const lastSeenAt = new Date().toISOString();
          updateLastSeen(userId, lastSeenAt);
          // End & record any active calls if the user fully disconnected
          for (const [callId, call] of activeCalls.entries()) {
            if (call.callerId === userId || call.calleeId === userId) {
              const otherId = call.callerId === userId ? call.calleeId : call.callerId;
              const cleared = clearCallRecord(callId);
              if (cleared) {
                recordCallLog(
                  cleared,
                  cleared.answeredAt ? 'completed' : cleared.callerId === userId ? 'cancelled' : 'missed'
                );
              }
              sendToUser(otherId, { type: 'call:ended', callId, reason: 'disconnect' });
            }
          }
          invalidateTypingCacheForUser(userId);
          void getRelatedPeerIds(userId).then(async (peerIds) => {
            if (peerIds.length === 0) return;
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
              sendToUser(peerId, {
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
              sendToUser(peerId, {
                type: 'presence:update',
                userId,
                online: false,
                ...(canLastSeen ? { lastSeenAt } : {}),
                ...(canLastSeen && lsBypass ? { lastSeenBypass: lsBypass } : {}),
              });
            }
          });
        }
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const ws = socket as AuthedSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, 15_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
    for (const call of activeCalls.values()) {
      if (call.ringTimer) clearTimeout(call.ringTimer);
    }
    activeCalls.clear();
  });

  return {
    isUserOnline,
    getOnlineUsers,
    sendToUser,
    notifyNewMessage: ({ userId, threadId, message, senderUserId, senderNumioNumber }) => {
      sendToUser(userId, {
        type: 'typing:update',
        fromUserId: senderUserId,
        fromNumioNumber: senderNumioNumber,
        typing: false,
      });
      sendToUser(userId, {
        type: 'message:new',
        threadId,
        message,
        senderUserId,
        senderNumioNumber,
      });
    },
    broadcastReadReceipt: ({ senderUserId, senderThreadId, messageIds }) => {
      if (messageIds.length === 0) return;
      sendToUser(senderUserId, {
        type: 'messages:read',
        threadId: senderThreadId,
        messageIds,
        readAt: new Date().toISOString(),
      });
    },
    broadcastUnreadChanged: ({ userId, threadId, unreadCount }) => {
      sendToUser(userId, {
        type: 'thread:unread_changed',
        threadId,
        unreadCount,
      });
    },
    broadcastMessageDeleted: ({ userId, threadId, messageId, mode }) => {
      sendToUser(userId, {
        type: 'message:deleted',
        threadId,
        messageId,
        mode,
      });
    },
    broadcastPinChanged: ({ userId, threadId, pinnedMessageId }) => {
      sendToUser(userId, {
        type: 'thread:pin_changed',
        threadId,
        pinnedMessageId,
      });
    },
    broadcastThreadDeleted: ({ userId, threadId }) => {
      sendToUser(userId, {
        type: 'thread:deleted',
        threadId,
      });
    },
    broadcastBlockChanged: ({ userId, blockedNumioNumber, blocked }) => {
      sendToUser(userId, {
        type: 'block:changed',
        blockedNumioNumber,
        blocked,
      });
    },
    disconnectUser: (userId, reason) => {
      const set = userSockets.get(userId);
      if (!set) return;
      const effectiveReason = reason ?? 'revoked';
      const eventPayload = JSON.stringify(
        effectiveReason === 'deleted'
          ? { type: 'account:deleted', reason: 'deleted' }
          : { type: 'session:revoked', reason: effectiveReason }
      );
      const closeCode =
        effectiveReason === 'deleted' ? 4004 : effectiveReason === 'banned' ? 4005 : 4003;
      const closeText =
        effectiveReason === 'deleted'
          ? 'Account deleted'
          : effectiveReason === 'banned'
            ? 'Account banned'
            : 'Session revoked';
      for (const sock of Array.from(set)) {
        try {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(eventPayload);
          }
          sock.close(closeCode, closeText);
        } catch {
          sock.terminate();
        }
      }
      userSockets.delete(userId);
    },
    getOnlineUserCount: () => userSockets.size,
  };
}
