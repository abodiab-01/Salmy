import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiCallLogItem,
  ApiMessage,
  ApiSupportChat,
  ApiSupportMessage,
} from './api';

export interface RealtimeSupportEvent {
  type: 'support:message' | 'support:ended' | 'support:archived' | 'support:updated';
  chatId?: string;
  action?: string;
  senderRole?: 'user' | 'admin';
  chat?: ApiSupportChat;
  message?: ApiSupportMessage;
  endedAt?: string;
}

export interface RealtimeActivityEvent {
  id: string;
  userId: string;
  numioNumber: string;
  category:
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
  source: 'server' | 'ws' | 'client';
  level: 'info' | 'action' | 'warn' | 'error';
  action: string;
  actionEn: string;
  detail?: string;
  meta?: {
    method?: string;
    path?: string;
    status?: number;
    durationMs?: number;
  };
  createdAt: string;
}

export interface AdminActivitySubscribedUser {
  id: string;
  numioNumber: string;
  displayName: string;
  isOnline: boolean;
  recording: boolean;
}

export type AdminActivityMessage =
  | { type: 'admin:activity:subscribed'; user: AdminActivitySubscribedUser }
  | { type: 'admin:activity:unsubscribed' }
  | { type: 'admin:activity:event'; event: RealtimeActivityEvent }
  | { type: 'admin:activity:error'; error: string };

export type CallType = 'audio' | 'video';

export interface RealtimeIncomingMessage {
  threadId: string;
  message: ApiMessage;
  senderUserId: string;
  senderNumioNumber: string;
}

export interface RealtimeReadReceipt {
  threadId: string;
  messageIds: string[];
  readAt: string;
}

export interface RealtimeCallEvent {
  type:
    | 'call:incoming'
    | 'call:ringing'
    | 'call:unavailable'
    | 'call:accepted'
    | 'call:accepted_elsewhere'
    | 'call:rejected'
    | 'call:ended'
    | 'call:offer'
    | 'call:answer'
    | 'call:ice'
    | 'call:ice_restart'
    | 'call:media_state';
  callId: string;
  fromUserId?: string;
  fromNumioNumber?: string;
  fromName?: string;
  threadId?: string;
  callType?: CallType;
  reason?: string;
  peerUserId?: string;
  peerOnline?: boolean;
  muted?: boolean;
  cameraOff?: boolean;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface UseRealtimeOptions {
  token: string;
  enabled: boolean;
  onNewMessage?: (event: RealtimeIncomingMessage) => void;
  onMessagesRead?: (event: RealtimeReadReceipt) => void;
  onUnreadChanged?: (event: { threadId: string; unreadCount: number }) => void;
  onMessageDeleted?: (event: {
    threadId: string;
    messageId: string;
    mode: 'me' | 'everyone';
  }) => void;
  onPinChanged?: (event: { threadId: string; pinnedMessageId: string | null }) => void;
  onThreadDeleted?: (event: { threadId: string }) => void;
  onBlockChanged?: (event: { blockedNumioNumber: string; blocked: boolean }) => void;
  onCallLogUpdated?: (entry: ApiCallLogItem) => void;
  onCallEvent?: (event: RealtimeCallEvent) => void;
  onGroupUpdated?: (event: { groupId: string }) => void;
  onViewOnceOpened?: (event: { attachmentId: string; openedAt: string }) => void;
  onSupportEvent?: (event: RealtimeSupportEvent) => void;
  onSessionRevoked?: (reason: 'deleted' | 'banned' | 'revoked') => void;
  onAdminActivityMessage?: (msg: AdminActivityMessage) => void;
}

export function useRealtime({
  token,
  enabled,
  onNewMessage,
  onMessagesRead,
  onUnreadChanged,
  onMessageDeleted,
  onPinChanged,
  onThreadDeleted,
  onBlockChanged,
  onCallLogUpdated,
  onCallEvent,
  onGroupUpdated,
  onViewOnceOpened,
  onSupportEvent,
  onSessionRevoked,
  onAdminActivityMessage,
}: UseRealtimeOptions) {
  const wsRef = useRef<WebSocket | null>(null);
  const authenticatedRef = useRef(false);
  const outboundQueueRef = useRef<Array<{ payload: Record<string, unknown>; enqueuedAt: number }>>([]);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const triggerConnectRef = useRef<(() => void) | null>(null);
  const [connected, setConnected] = useState(false);
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(() => new Set());
  const [lastSeenMap, setLastSeenMap] = useState<Record<string, string>>({});
  const [typingUserIds, setTypingUserIds] = useState<Set<string>>(() => new Set());
  const [onlineBypassMap, setOnlineBypassMap] = useState<Record<string, 'vip1' | 'vip2'>>({});
  const [lastSeenBypassMap, setLastSeenBypassMap] = useState<Record<string, 'vip1' | 'vip2'>>({});
  const [typingBypassMap, setTypingBypassMap] = useState<Record<string, 'vip1' | 'vip2'>>({});
  const typingTimersRef = useRef<Map<string, number>>(new Map());

  const callbacksRef = useRef({
    onNewMessage,
    onMessagesRead,
    onUnreadChanged,
    onMessageDeleted,
    onPinChanged,
    onThreadDeleted,
    onBlockChanged,
    onCallLogUpdated,
    onCallEvent,
    onGroupUpdated,
    onViewOnceOpened,
    onSupportEvent,
    onSessionRevoked,
    onAdminActivityMessage,
  });
  callbacksRef.current = {
    onNewMessage,
    onMessagesRead,
    onUnreadChanged,
    onMessageDeleted,
    onPinChanged,
    onThreadDeleted,
    onBlockChanged,
    onCallLogUpdated,
    onCallEvent,
    onGroupUpdated,
    onViewOnceOpened,
    onSupportEvent,
    onSessionRevoked,
    onAdminActivityMessage,
  };

  const sendEvent = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && authenticatedRef.current) {
      try {
        ws.send(JSON.stringify(payload));
        return true;
      } catch {
        // Fall through to queue/reconnect below
      }
    }

    const eventType = typeof payload.type === 'string' ? payload.type : '';
    const isCriticalSignal =
      eventType.startsWith('call:') || eventType === 'presence:sync';
    const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (enabledRef.current && isCriticalSignal && browserOnline) {
      const now = Date.now();
      const filtered = outboundQueueRef.current.filter((item) => now - item.enqueuedAt < 12_000);
      if (filtered.length < 40) {
        filtered.push({ payload, enqueuedAt: now });
      }
      outboundQueueRef.current = filtered;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        triggerConnectRef.current?.();
      }
      return true;
    }
    return false;
  }, []);

  const requestPresenceSync = useCallback((): boolean => {
    return sendEvent({ type: 'presence:sync' });
  }, [sendEvent]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let closed = false;
    let revokedNotified = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let pongWatchdogTimer: number | null = null;
    let attempt = 0;

    const clearHeartbeatTimers = () => {
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (pongWatchdogTimer !== null) {
        window.clearTimeout(pongWatchdogTimer);
        pongWatchdogTimer = null;
      }
    };

    const triggerRevoked = (reason: 'deleted' | 'banned' | 'revoked') => {
      closed = true;
      authenticatedRef.current = false;
      outboundQueueRef.current = [];
      if (revokedNotified) return;
      revokedNotified = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearHeartbeatTimers();
      callbacksRef.current.onSessionRevoked?.(reason);
    };

    const connect = () => {
      if (closed) return;
      const existing = wsRef.current;
      if (
        existing &&
        (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN)
      ) {
        return;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const envWsBase =
        typeof import.meta !== 'undefined' &&
        typeof (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_WS_URL === 'string'
          ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_WS_URL?.trim()
          : '';
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = envWsBase || `${protocol}//${window.location.host}/ws`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;
      authenticatedRef.current = false;

      ws.onopen = () => {
        attempt = 0;
        // Fallback explicit auth message if cookie wasn't attached on upgrade
        if (token && token.length >= 32) {
          ws.send(JSON.stringify({ type: 'auth', token }));
        }
        clearHeartbeatTimers();
        pingTimer = window.setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
            if (pongWatchdogTimer !== null) {
              window.clearTimeout(pongWatchdogTimer);
            }
            pongWatchdogTimer = window.setTimeout(() => {
              pongWatchdogTimer = null;
              if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
                try {
                  ws.close(4000, 'Heartbeat timeout');
                } catch {
                  // onclose handles reconnect
                }
              }
            }, 8_000);
          } catch {
            // ignore send failure
          }
        }, 15_000);
      };

      ws.onmessage = (event) => {
        if (pongWatchdogTimer !== null) {
          window.clearTimeout(pongWatchdogTimer);
          pongWatchdogTimer = null;
        }
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = typeof data.type === 'string' ? data.type : '';
        if (type === 'pong') {
          return;
        }
        if (type === 'auth:ok' || type === 'presence:sync_ok') {
          if (type === 'auth:ok') {
            authenticatedRef.current = true;
            setConnected(true);
            if (outboundQueueRef.current.length > 0 && ws.readyState === WebSocket.OPEN) {
              const now = Date.now();
              const pending = outboundQueueRef.current.splice(0, outboundQueueRef.current.length);
              for (const item of pending) {
                if (now - item.enqueuedAt >= 12_000) continue;
                try {
                  ws.send(JSON.stringify(item.payload));
                } catch {
                  // ignore individual flush error
                }
              }
            }
          }
          if (Array.isArray(data.onlinePeerIds)) {
            setOnlineUserIds(
              new Set(data.onlinePeerIds.filter((id): id is string => typeof id === 'string'))
            );
          }
          if (data.lastSeenByPeerId && typeof data.lastSeenByPeerId === 'object') {
            const incoming: Record<string, string> = {};
            for (const [k, v] of Object.entries(data.lastSeenByPeerId as Record<string, unknown>)) {
              if (typeof v === 'string' && v) incoming[k] = v;
            }
            setLastSeenMap(incoming);
          }
          const parseBypassMap = (raw: unknown): Record<string, 'vip1' | 'vip2'> => {
            const out: Record<string, 'vip1' | 'vip2'> = {};
            if (raw && typeof raw === 'object') {
              for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
                if (v === 'vip1' || v === 'vip2') out[k] = v;
              }
            }
            return out;
          };
          setOnlineBypassMap(parseBypassMap(data.onlineBypassByPeerId));
          setLastSeenBypassMap(parseBypassMap(data.lastSeenBypassByPeerId));
          return;
        }

        if (type === 'presence:refresh_required') {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'presence:sync' }));
          }
          return;
        }

        if (type === 'account:deleted') {
          triggerRevoked('deleted');
          try {
            ws.close(4004, 'Account deleted');
          } catch {
            // ignore
          }
          return;
        }

        if (type === 'session:revoked') {
          const reason =
            data.reason === 'deleted'
              ? 'deleted'
              : data.reason === 'banned'
                ? 'banned'
                : 'revoked';
          triggerRevoked(reason);
          try {
            ws.close(reason === 'deleted' ? 4004 : reason === 'banned' ? 4005 : 4003, 'Session revoked');
          } catch {
            // ignore
          }
          return;
        }

        if (type === 'presence:update') {
          const uid = typeof data.userId === 'string' ? data.userId : '';
          const online = Boolean(data.online);
          const lastSeenAt = typeof data.lastSeenAt === 'string' ? data.lastSeenAt : '';
          const onlineBypass =
            data.onlineBypass === 'vip1' || data.onlineBypass === 'vip2'
              ? data.onlineBypass
              : null;
          const lastSeenBypass =
            data.lastSeenBypass === 'vip1' || data.lastSeenBypass === 'vip2'
              ? data.lastSeenBypass
              : null;
          if (uid) {
            setOnlineUserIds((prev) => {
              const next = new Set(prev);
              if (online) next.add(uid);
              else next.delete(uid);
              return next;
            });
            setOnlineBypassMap((prev) => {
              if (online && onlineBypass) {
                if (prev[uid] === onlineBypass) return prev;
                return { ...prev, [uid]: onlineBypass };
              }
              if (!(uid in prev)) return prev;
              const next = { ...prev };
              delete next[uid];
              return next;
            });
            if (lastSeenAt) {
              setLastSeenMap((prev) => ({ ...prev, [uid]: lastSeenAt }));
              setLastSeenBypassMap((prev) => {
                if (lastSeenBypass) {
                  if (prev[uid] === lastSeenBypass) return prev;
                  return { ...prev, [uid]: lastSeenBypass };
                }
                if (!(uid in prev)) return prev;
                const next = { ...prev };
                delete next[uid];
                return next;
              });
            }
            if (!online) {
              const timer = typingTimersRef.current.get(uid);
              if (timer !== undefined) {
                window.clearTimeout(timer);
                typingTimersRef.current.delete(uid);
              }
              setTypingUserIds((prev) => {
                if (!prev.has(uid)) return prev;
                const next = new Set(prev);
                next.delete(uid);
                return next;
              });
              setTypingBypassMap((prev) => {
                if (!(uid in prev)) return prev;
                const next = { ...prev };
                delete next[uid];
                return next;
              });
            }
          }
          return;
        }

        if (type === 'typing:update') {
          const uid = typeof data.fromUserId === 'string' ? data.fromUserId : '';
          const isTyping = Boolean(data.typing);
          const typingBypass =
            data.typingBypass === 'vip1' || data.typingBypass === 'vip2'
              ? data.typingBypass
              : null;
          if (uid) {
            const prevTimer = typingTimersRef.current.get(uid);
            if (prevTimer !== undefined) {
              window.clearTimeout(prevTimer);
              typingTimersRef.current.delete(uid);
            }
            setTypingUserIds((prev) => {
              const has = prev.has(uid);
              if (isTyping === has) return prev;
              const next = new Set(prev);
              if (isTyping) next.add(uid);
              else next.delete(uid);
              return next;
            });
            setTypingBypassMap((prev) => {
              if (isTyping && typingBypass) {
                if (prev[uid] === typingBypass) return prev;
                return { ...prev, [uid]: typingBypass };
              }
              if (!(uid in prev)) return prev;
              const next = { ...prev };
              delete next[uid];
              return next;
            });
            if (isTyping) {
              const expireTimer = window.setTimeout(() => {
                typingTimersRef.current.delete(uid);
                setTypingUserIds((prev) => {
                  if (!prev.has(uid)) return prev;
                  const next = new Set(prev);
                  next.delete(uid);
                  return next;
                });
                setTypingBypassMap((prev) => {
                  if (!(uid in prev)) return prev;
                  const next = { ...prev };
                  delete next[uid];
                  return next;
                });
              }, 6000);
              typingTimersRef.current.set(uid, expireTimer);
            }
          }
          return;
        }

        if (type === 'message:new') {
          const senderUid = typeof data.senderUserId === 'string' ? data.senderUserId : '';
          if (senderUid) {
            const prevTimer = typingTimersRef.current.get(senderUid);
            if (prevTimer !== undefined) {
              window.clearTimeout(prevTimer);
              typingTimersRef.current.delete(senderUid);
            }
            setTypingUserIds((prev) => {
              if (!prev.has(senderUid)) return prev;
              const next = new Set(prev);
              next.delete(senderUid);
              return next;
            });
            setTypingBypassMap((prev) => {
              if (!(senderUid in prev)) return prev;
              const next = { ...prev };
              delete next[senderUid];
              return next;
            });
          }
          callbacksRef.current.onNewMessage?.(data as unknown as RealtimeIncomingMessage);
          return;
        }

        if (type === 'messages:read') {
          callbacksRef.current.onMessagesRead?.(data as unknown as RealtimeReadReceipt);
          return;
        }

        if (type === 'thread:unread_changed') {
          if (typeof data.threadId === 'string' && typeof data.unreadCount === 'number') {
            callbacksRef.current.onUnreadChanged?.({
              threadId: data.threadId,
              unreadCount: data.unreadCount,
            });
          }
          return;
        }

        if (type === 'message:deleted') {
          if (typeof data.threadId === 'string' && typeof data.messageId === 'string') {
            callbacksRef.current.onMessageDeleted?.({
              threadId: data.threadId,
              messageId: data.messageId,
              mode: data.mode === 'everyone' ? 'everyone' : 'me',
            });
          }
          return;
        }

        if (type === 'attachment:view_once_opened') {
          if (typeof data.attachmentId === 'string') {
            callbacksRef.current.onViewOnceOpened?.({
              attachmentId: data.attachmentId,
              openedAt: typeof data.openedAt === 'string' ? data.openedAt : new Date().toISOString(),
            });
          }
          return;
        }

        if (type === 'thread:pin_changed') {
          if (typeof data.threadId === 'string') {
            callbacksRef.current.onPinChanged?.({
              threadId: data.threadId,
              pinnedMessageId:
                typeof data.pinnedMessageId === 'string' ? data.pinnedMessageId : null,
            });
          }
          return;
        }

        if (type === 'thread:deleted') {
          if (typeof data.threadId === 'string') {
            callbacksRef.current.onThreadDeleted?.({ threadId: data.threadId });
          }
          return;
        }

        if (type === 'block:changed') {
          if (typeof data.blockedNumioNumber === 'string') {
            callbacksRef.current.onBlockChanged?.({
              blockedNumioNumber: data.blockedNumioNumber,
              blocked: Boolean(data.blocked),
            });
          }
          return;
        }

        if (type === 'call:log_updated') {
          if (data.entry && typeof data.entry === 'object') {
            callbacksRef.current.onCallLogUpdated?.(data.entry as ApiCallLogItem);
          }
          return;
        }

        if (type === 'group:updated') {
          if (typeof data.groupId === 'string') {
            callbacksRef.current.onGroupUpdated?.({ groupId: data.groupId });
          }
          return;
        }

        if (
          type === 'support:message' ||
          type === 'support:ended' ||
          type === 'support:archived' ||
          type === 'support:updated'
        ) {
          callbacksRef.current.onSupportEvent?.(data as unknown as RealtimeSupportEvent);
          return;
        }

        if (
          type === 'admin:activity:subscribed' ||
          type === 'admin:activity:unsubscribed' ||
          type === 'admin:activity:event' ||
          type === 'admin:activity:error'
        ) {
          callbacksRef.current.onAdminActivityMessage?.(data as unknown as AdminActivityMessage);
          return;
        }

        if (type.startsWith('call:')) {
          callbacksRef.current.onCallEvent?.(data as unknown as RealtimeCallEvent);
        }
      };

      ws.onclose = (event) => {
        authenticatedRef.current = false;
        setConnected(false);
        clearHeartbeatTimers();
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (event.code === 4003 || event.code === 4004 || event.code === 4005) {
          const reason =
            event.code === 4004 ? 'deleted' : event.code === 4005 ? 'banned' : 'revoked';
          triggerRevoked(reason);
          return;
        }
        if (!closed) {
          scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };
    };

    triggerConnectRef.current = connect;

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = Math.min(12_000, 1200 * Math.pow(1.5, attempt));
      attempt += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    };

    const handleSyncTrigger = () => {
      if (document.visibilityState === 'visible') {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN && authenticatedRef.current) {
          try {
            ws.send(JSON.stringify({ type: 'presence:sync' }));
          } catch {
            // ignore
          }
        } else if (!closed) {
          connect();
        }
      }
    };

    const handleOnline = () => {
      attempt = 0;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && authenticatedRef.current) {
        try {
          ws.send(JSON.stringify({ type: 'presence:sync' }));
        } catch {
          // ignore
        }
      } else if (!closed) {
        connect();
      }
    };

    document.addEventListener('visibilitychange', handleSyncTrigger);
    window.addEventListener('online', handleOnline);

    connect();

    return () => {
      closed = true;
      authenticatedRef.current = false;
      triggerConnectRef.current = null;
      outboundQueueRef.current = [];
      document.removeEventListener('visibilitychange', handleSyncTrigger);
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      clearHeartbeatTimers();
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      for (const t of typingTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      typingTimersRef.current.clear();
      setTypingUserIds(new Set());
      setTypingBypassMap({});
      setOnlineBypassMap({});
      setLastSeenBypassMap({});
      setConnected(false);
    };
  }, [enabled, token]);

  return {
    connected,
    onlineUserIds,
    lastSeenMap,
    typingUserIds,
    onlineBypassMap,
    lastSeenBypassMap,
    typingBypassMap,
    sendEvent,
    requestPresenceSync,
  };
}
