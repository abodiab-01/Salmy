import type { IncomingMessage, Server as HttpServer } from 'node:http';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { authenticateSessionToken, type AuthenticatedUser } from './auth.ts';
import { ensureSchema, getSiteConfig, getSql, isDatabaseConfigured } from './db.ts';

export type CallType = 'audio' | 'video';

export type CallStatus = 'completed' | 'missed' | 'declined' | 'cancelled' | 'busy';

export interface CallMeta {
  callType: CallType;
  status: CallStatus;
  direction: 'outgoing' | 'incoming';
  durationSec: number;
}

export interface RealtimeMessagePayload {
  id: string;
  sender: 'me' | 'them';
  text: string;
  time: string;
  read: boolean;
  createdAt: string;
  deletedForAll?: boolean;
  attachment?: {
    id: string;
    kind: 'image' | 'file' | 'audio';
    name: string;
    mimeType: string;
    sizeBytes: number;
    durationSec: number | null;
    url: string;
  } | null;
  callMeta?: CallMeta | null;
}

interface AuthedSocket extends WebSocket {
  userId?: string;
  user?: AuthenticatedUser;
  isAlive?: boolean;
  authTimer?: NodeJS.Timeout;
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

export interface RealtimeHub {
  isUserOnline: (userId: string) => boolean;
  getOnlineUsers: (userIds: string[]) => string[];
  sendToUser: (userId: string, event: Record<string, unknown>) => boolean;
  notifyNewMessage: (params: {
    userId: string;
    threadId: string;
    message: RealtimeMessagePayload;
    senderUserId: string;
    senderNumioNumber: string;
  }) => void;
  broadcastReadReceipt: (params: {
    senderUserId: string;
    senderThreadId: string;
    messageIds: string[];
  }) => void;
  broadcastUnreadChanged: (params: {
    userId: string;
    threadId: string;
    unreadCount: number;
  }) => void;
  broadcastMessageDeleted: (params: {
    userId: string;
    threadId: string;
    messageId: string;
    mode: 'me' | 'everyone';
  }) => void;
  broadcastPinChanged: (params: {
    userId: string;
    threadId: string;
    pinnedMessageId: string | null;
  }) => void;
  broadcastThreadDeleted: (params: {
    userId: string;
    threadId: string;
  }) => void;
  broadcastBlockChanged: (params: {
    userId: string;
    blockedNumioNumber: string;
    blocked: boolean;
  }) => void;
  disconnectUser: (userId: string) => void;
  getOnlineUserCount: () => number;
}

const CALL_RING_TIMEOUT_MS = 45_000;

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
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostHeader = Array.isArray(forwardedHost)
      ? forwardedHost[0]
      : typeof forwardedHost === 'string'
        ? forwardedHost.split(',')[0]
        : req.headers.host;
    if (!hostHeader) return true;
    return originHost === hostHeader.trim().toLowerCase();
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
        const sql = getSql();
        await sql`
          INSERT INTO call_logs (id, caller_user_id, callee_user_id, call_type, status, duration_sec, created_at)
          VALUES (${logId}, ${call.callerId}, ${call.calleeId}, ${call.callType}, ${status}, ${durationSec}, ${createdAtIso}::timestamptz)
        `;

        // Resolve contact nicknames for both participants
        const nicknameRows = await sql`
          SELECT owner_user_id, contact_numio_number, nickname
          FROM contacts
          WHERE (owner_user_id = ${call.callerId} AND contact_numio_number = ${call.calleeNumioNumber})
             OR (owner_user_id = ${call.calleeId} AND contact_numio_number = ${call.callerNumioNumber})
        `;
        let calleeLabelForCaller = call.calleeNumioNumber;
        let callerLabelForCallee = call.callerNumioNumber;
        for (const r of nicknameRows) {
          const nick = String(r.nickname ?? '').trim();
          if (!nick) continue;
          if (String(r.owner_user_id) === call.callerId && String(r.contact_numio_number) === call.calleeNumioNumber) {
            calleeLabelForCaller = nick;
          } else if (String(r.owner_user_id) === call.calleeId && String(r.contact_numio_number) === call.callerNumioNumber) {
            callerLabelForCallee = nick;
          }
        }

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

        // Ensure threads exist for both sides and insert real call event messages
        const callerInitials = calleeLabelForCaller === call.calleeNumioNumber ? 'N' : calleeLabelForCaller.slice(0, 1) || 'N';
        const calleeInitials = callerLabelForCallee === call.callerNumioNumber ? 'N' : callerLabelForCallee.slice(0, 1) || 'N';

        await sql`
          INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
          VALUES (${callerThreadId}, ${call.callerId}, ${call.calleeId}, ${call.calleeNumioNumber}, ${calleeLabelForCaller}, ${callerInitials}, '', ${call.calleeNumioNumber}, 0)
          ON CONFLICT (id) DO NOTHING
        `;
        await sql`
          INSERT INTO threads (id, owner_user_id, peer_user_id, peer_numio_number, name, initials, avatar, subtitle, sort_order)
          VALUES (${calleeThreadId}, ${call.calleeId}, ${call.callerId}, ${call.callerNumioNumber}, ${callerLabelForCallee}, ${calleeInitials}, '', ${call.callerNumioNumber}, 0)
          ON CONFLICT (id) DO NOTHING
        `;

        await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, call_meta, created_at)
          VALUES (${callerMsgId}, ${callerThreadId}, ${call.callerId}, 'me', ${bodyText}, TRUE, ${JSON.stringify(callerMeta)}::jsonb, ${createdAtIso}::timestamptz)
        `;
        await sql`
          INSERT INTO messages (id, thread_id, user_id, sender, body, is_read, source_message_id, call_meta, created_at)
          VALUES (${calleeMsgId}, ${calleeThreadId}, ${call.calleeId}, 'them', ${bodyText}, ${status === 'completed'}, ${callerMsgId}, ${JSON.stringify(calleeMeta)}::jsonb, ${createdAtIso}::timestamptz)
        `;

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
        const sql = getSql();
        await sql`
          UPDATE users SET last_seen_at = ${isoTime}::timestamptz WHERE id = ${userId}
        `;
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
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT id, last_seen_at
        FROM users
        WHERE id::text = ANY(${peerIds}::text[])
          AND last_seen_at IS NOT NULL
      `;
      for (const row of rows) {
        if (row.id && row.last_seen_at) {
          const uid = String(row.id);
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

  const typingCheckCache = new Map<string, { allowed: boolean; expiresAt: number }>();

  const isTypingAllowed = async (sender: AuthenticatedUser, peerUserId: string): Promise<boolean> => {
    const cacheKey = `${sender.id}:${peerUserId}`;
    const cached = typingCheckCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.allowed;
    }
    if (!isDatabaseConfigured()) return true;
    try {
      await ensureSchema();
      const sql = getSql();
      const peerRows = await sql`
        SELECT numio_number FROM users WHERE id = ${peerUserId} LIMIT 1
      `;
      if (peerRows.length === 0) {
        typingCheckCache.set(cacheKey, { allowed: false, expiresAt: Date.now() + 30_000 });
        return false;
      }
      const peerNumioNumber = String(peerRows[0].numio_number ?? '');
      const blockRows = await sql`
        SELECT 1 FROM blocked_users
        WHERE (blocker_user_id = ${sender.id} AND blocked_numio_number = ${peerNumioNumber})
           OR (blocker_user_id = ${peerUserId} AND blocked_numio_number = ${sender.numioNumber})
        LIMIT 1
      `;
      const allowed = blockRows.length === 0;
      typingCheckCache.set(cacheKey, { allowed, expiresAt: Date.now() + 20_000 });
      return allowed;
    } catch {
      return false;
    }
  };

  const getRelatedPeerIds = async (userId: string): Promise<string[]> => {
    if (!isDatabaseConfigured()) return [];
    try {
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT DISTINCT peer_id FROM (
          SELECT peer_user_id AS peer_id FROM threads WHERE owner_user_id = ${userId} AND peer_user_id IS NOT NULL
          UNION
          SELECT owner_user_id AS peer_id FROM threads WHERE peer_user_id = ${userId} AND owner_user_id IS NOT NULL
          UNION
          SELECT contact_user_id AS peer_id FROM contacts WHERE owner_user_id = ${userId} AND contact_user_id IS NOT NULL
          UNION
          SELECT owner_user_id AS peer_id FROM contacts WHERE contact_user_id = ${userId} AND owner_user_id IS NOT NULL
        ) rel
        WHERE peer_id <> ${userId}
      `;
      return rows.map((r) => String(r.peer_id));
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
    const lastSeenByPeerId = await getPeerLastSeenMap(peerIds);
    safeSend(ws, {
      type: 'auth:ok',
      userId: user.id,
      onlinePeerIds: getOnlineUsers(peerIds),
      lastSeenByPeerId,
    });

    if (!wasOnline) {
      for (const peerId of peerIds) {
        sendToUser(peerId, {
          type: 'presence:update',
          userId: user.id,
          online: true,
          lastSeenAt: nowIso,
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
      const sql = getSql();

      let peerUserId: string | null = null;
      let peerNumioNumber = '';
      let callerLabelForPeer = caller.numioNumber;

      if (threadId) {
        const rows = await sql`
          SELECT t.peer_user_id, t.peer_numio_number, u.id AS resolved_user_id
          FROM threads t
          LEFT JOIN users u ON u.numio_number = t.peer_numio_number
          WHERE t.id = ${threadId} AND t.owner_user_id = ${caller.id}
          LIMIT 1
        `;
        if (rows.length === 0) {
          safeSend(ws, { type: 'call:unavailable', callId, reason: 'not_registered' });
          return;
        }
        const row = rows[0];
        peerUserId = row.peer_user_id
          ? String(row.peer_user_id)
          : row.resolved_user_id
            ? String(row.resolved_user_id)
            : null;
        peerNumioNumber = row.peer_numio_number ? String(row.peer_numio_number) : '';
      } else if (directPeerUserId) {
        const rows = await sql`
          SELECT u.id, u.numio_number
          FROM contacts c
          INNER JOIN users u ON u.id = ${directPeerUserId} AND u.numio_number = c.contact_numio_number
          WHERE c.owner_user_id = ${caller.id}
          LIMIT 1
        `;
        if (rows.length > 0) {
          peerUserId = String(rows[0].id);
          peerNumioNumber = String(rows[0].numio_number);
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

      // Enforce block list between caller and callee
      const blockCheck = await sql`
        SELECT 1 FROM blocked_users
        WHERE (blocker_user_id = ${caller.id} AND blocked_numio_number = ${peerNumioNumber})
           OR (blocker_user_id = ${peerUserId} AND blocked_numio_number = ${caller.numioNumber})
        LIMIT 1
      `;
      if (blockCheck.length > 0) {
        safeSend(ws, { type: 'call:unavailable', callId, reason: 'blocked' });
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

      // Resolve how the callee saved the caller's nickname
      const nicknameRows = await sql`
        SELECT nickname FROM contacts
        WHERE owner_user_id = ${peerUserId} AND contact_numio_number = ${caller.numioNumber}
        LIMIT 1
      `;
      if (nicknameRows.length > 0 && String(nicknameRows[0].nickname).trim()) {
        callerLabelForPeer = String(nicknameRows[0].nickname).trim();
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
      return;
    }

    if (type === 'call:reject') {
      const reason = msg.reason === 'busy' ? 'busy' : 'declined';
      const cleared = clearCallRecord(callId);
      if (cleared) recordCallLog(cleared, reason);
      sendToUser(otherId, { type: 'call:rejected', callId, reason });
      sendToUser(userId, { type: 'call:ended', callId, reason });
      return;
    }

    if (type === 'call:end') {
      const cleared = clearCallRecord(callId);
      if (cleared) recordCallLog(cleared, cleared.answeredAt ? 'completed' : 'cancelled');
      sendToUser(otherId, { type: 'call:ended', callId, reason: 'hangup' });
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
      sendToUser(otherId, {
        type: 'call:media_state',
        callId,
        fromUserId: userId,
        muted: Boolean(msg.muted),
        cameraOff: Boolean(msg.cameraOff),
      });
    }
  };

  wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
    const ws = socket as AuthedSocket;
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const initialToken = extractTokenFromUpgrade(req);
    if (initialToken && isDatabaseConfigured()) {
      void authenticateSessionToken(initialToken)
        .then((session) => {
          if (session) {
            void registerAuthenticatedSocket(ws, session.user);
          }
        })
        .catch(() => {
          // Wait for explicit auth message or timeout
        });
    }

    ws.authTimer = setTimeout(() => {
      if (!ws.userId) {
        ws.close(4001, 'Unauthorized');
      }
    }, 15_000);

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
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
        void authenticateSessionToken(token)
          .then((session) => {
            if (!session) {
              ws.close(4001, 'Unauthorized');
              return;
            }
            void registerAuthenticatedSocket(ws, session.user);
          })
          .catch(() => {
            ws.close(4001, 'Unauthorized');
          });
        return;
      }

      if (!ws.userId) return;

      if (type === 'presence:sync') {
        const uid = ws.userId;
        void (async () => {
          const peerIds = await getRelatedPeerIds(uid);
          const lastSeenByPeerId = await getPeerLastSeenMap(peerIds);
          safeSend(ws, {
            type: 'presence:sync_ok',
            onlinePeerIds: getOnlineUsers(peerIds),
            lastSeenByPeerId,
          });
        })();
        return;
      }

      if (type === 'typing:start' || type === 'typing:stop') {
        const sender = ws.user;
        const peerUserId = typeof msg.peerUserId === 'string' ? msg.peerUserId.trim() : '';
        if (!sender || !peerUserId || peerUserId === sender.id || !isUserOnline(peerUserId)) {
          return;
        }
        const isTyping = type === 'typing:start';
        void isTypingAllowed(sender, peerUserId).then((allowed) => {
          if (!allowed) return;
          sendToUser(peerUserId, {
            type: 'typing:update',
            fromUserId: sender.id,
            fromNumioNumber: sender.numioNumber,
            typing: isTyping,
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
    });

    ws.on('close', () => {
      if (ws.authTimer) {
        clearTimeout(ws.authTimer);
        ws.authTimer = undefined;
      }
      const userId = ws.userId;
      if (!userId) return;

      const set = userSockets.get(userId);
      if (set) {
        set.delete(ws);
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
          void getRelatedPeerIds(userId).then((peerIds) => {
            for (const peerId of peerIds) {
              sendToUser(peerId, {
                type: 'typing:update',
                fromUserId: userId,
                typing: false,
              });
              sendToUser(peerId, {
                type: 'presence:update',
                userId,
                online: false,
                lastSeenAt,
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
    disconnectUser: (userId) => {
      const set = userSockets.get(userId);
      if (!set) return;
      for (const sock of Array.from(set)) {
        try {
          sock.close(4003, 'Session revoked');
        } catch {
          sock.terminate();
        }
      }
      userSockets.delete(userId);
    },
    getOnlineUserCount: () => userSockets.size,
  };
}
