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
    kind: 'image' | 'file' | 'audio' | 'video';
    name: string;
    mimeType: string;
    sizeBytes: number;
    durationSec: number | null;
    url: string;
    isViewOnce?: boolean;
    viewOnceOpened?: boolean;
    viewOnceOpenedAt?: string | null;
  } | null;
  callMeta?: CallMeta | null;
  senderUserId?: string | null;
  senderNumioNumber?: string | null;
  senderName?: string | null;
  senderIsVerified?: boolean;
  isSystem?: boolean;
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
  disconnectUser: (userId: string, reason?: 'deleted' | 'banned' | 'revoked') => void;
  getOnlineUserCount: () => number;
  /** Runs non-critical post-commit tasks (cleanup, audit logs, fan-out) after response without blocking latency */
  scheduleBackground?: (task: Promise<unknown>) => void;
}
