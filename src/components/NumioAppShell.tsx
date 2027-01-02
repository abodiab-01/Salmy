import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Ban,
  BellOff,
  Check,
  CheckCheck,
  ClipboardPaste,
  Clock,
  Copy,
  Lock,
  LogOut,
  Megaphone,
  MessageSquare,
  Newspaper,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Pin,
  PinOff,
  Plus,
  QrCode,
  ScanLine,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserRound,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  ApiBlockedUser,
  ApiCallLogItem,
  ApiContact,
  ApiError,
  ApiGroupDetails,
  ApiAttachment,
  ApiGroupInvitePreview,
  ApiMessage,
  ApiThread,
  ApiUser,
  SiteConfig,
  addContact,
  blockUser,
  deleteContact,
  deleteMessage,
  deleteThread,
  fetchAttachmentBlob,
  fetchBlockedUsers,
  clearCallHistory,
  fetchCallHistory,
  fetchContacts,
  fetchGroupInvitePreview,
  fetchIceServersWithMeta,
  fetchSupportUnread,
  fetchUserThreads,
  lookupContact,
  markAllThreadsRead,
  markThreadRead,
  markThreadUnread,
  notifyAuthInvalidated,
  pinThreadMessage,
  sendThreadMessage,
  startChatWithContact,
  startOrResolveDirectThread,
  unblockUser,
  uploadCallRecording,
  uploadThreadAttachment,
} from '../lib/api';
import { ActiveCallRecorder } from '../lib/callRecorder';
import { toEnglishDigits } from '../lib/digits';
import {
  playCallConnected,
  playCallEnded,
  playMessageNotification,
  playMessageSent,
  startIncomingRingtone,
  startOutgoingRingback,
  stopCallTones,
  unlockAudio,
} from '../lib/sounds';
import {
  CallType,
  RealtimeCallEvent,
  RealtimeIncomingMessage,
  RealtimeReadReceipt,
  RealtimeSupportEvent,
  useRealtime,
} from '../lib/useRealtime';
import { AccountView } from './AccountView';
import { CallsView } from './CallsView';
import { ContactsView } from './ContactsView';
import { DialpadModal } from './DialpadModal';
import { ActiveCallSession, CallOverlay } from './CallOverlay';
import { ChatComposer, type OutgoingAttachmentItem } from './ChatComposer';
import { VerifiedBadge } from './VerifiedBadge';
import { UserAvatar } from './UserAvatar';
import {
  ImageLightbox,
  MessageAttachmentView,
  ViewOnceViewerModal,
  getAttachmentPreviewLabel,
  triggerBlobDownload,
} from './MessageAttachment';
import { MessageContextMenu } from './MessageContextMenu';
import { ThreadContextMenu } from './ThreadContextMenu';
import { NumioLogo } from './NumioLogo';
import { QrCodeModal } from './QrCodeModal';
import { QrScannerModal } from './QrScannerModal';
import { CreateGroupModal } from './CreateGroupModal';
import { JoinGroupModal } from './JoinGroupModal';
import { GroupInfoModal } from './GroupInfoModal';
import { GroupInvitePreviewModal } from './GroupInvitePreviewModal';
import { SecurityNotesModal } from './SecurityNotesModal';
import { FeedView } from './FeedView';
import { formatLastSeen } from '../lib/presence';
import { tx as txGlobal, useLanguage } from '../lib/i18n';

type AppTab = 'chats' | 'calls' | 'feed' | 'contacts' | 'account';
type ChatFilter = 'all' | 'unread';

function formatInlineCallDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

interface NumioAppShellProps {
  token: string;
  user: ApiUser;
  justSignedUp: boolean;
  siteConfig?: SiteConfig | null;
  onDismissWelcome: () => void;
  onUserUpdated: (user: ApiUser) => void;
  onOpenAdmin?: () => void;
  onExitPortal?: () => void;
  onLogout: () => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 10,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

type CallQualityTier = 'excellent' | 'good' | 'fair' | 'poor';

function applyTrackHints(stream: MediaStream): void {
  for (const track of stream.getAudioTracks()) {
    try {
      if ('contentHint' in track) track.contentHint = 'speech';
    } catch {
      // ignore unsupported contentHint
    }
  }
  for (const track of stream.getVideoTracks()) {
    try {
      if ('contentHint' in track) track.contentHint = 'motion';
    } catch {
      // ignore unsupported contentHint
    }
  }
}

/** Enable Opus FEC + DTX and wideband mono voice for crisp audio & lower loss/bandwidth. */
function tuneOpusSdp(sdp?: string): string | undefined {
  if (!sdp) return sdp;
  const lines = sdp.split('\r\n');
  let opusPayload: string | null = null;
  for (const line of lines) {
    const match = /^a=rtpmap:(\d+)\s+opus\/48000/i.exec(line);
    if (match) {
      opusPayload = match[1];
      break;
    }
  }
  if (!opusPayload) return sdp;

  const fmtpPrefix = `a=fmtp:${opusPayload} `;
  let updated = false;
  const out = lines.map((line) => {
    if (!line.startsWith(fmtpPrefix)) return line;
    updated = true;
    const params = line
      .slice(fmtpPrefix.length)
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    const map = new Map<string, string>();
    for (const p of params) {
      const idx = p.indexOf('=');
      if (idx > 0) map.set(p.slice(0, idx).toLowerCase(), p.slice(idx + 1));
    }
    map.set('useinbandfec', '1');
    map.set('usedtx', '1');
    map.set('stereo', '0');
    map.set('maxaveragebitrate', '40000');
    const serialized = Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    return `${fmtpPrefix}${serialized}`;
  });
  return updated ? out.join('\r\n') : sdp;
}

async function applyLocalDescription(
  pc: RTCPeerConnection,
  desc: RTCSessionDescriptionInit
): Promise<void> {
  const tunedSdp = tuneOpusSdp(desc.sdp);
  if (tunedSdp && tunedSdp !== desc.sdp) {
    try {
      await pc.setLocalDescription({ type: desc.type, sdp: tunedSdp });
      return;
    } catch {
      // Browser rejected tuned SDP; fall back to unmodified browser-generated SDP
    }
  }
  await pc.setLocalDescription(desc);
}

const SMART_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 48000 },
};

async function acquireCallMedia(
  callType: CallType,
  facingMode: 'user' | 'environment' = 'user'
): Promise<{ stream: MediaStream; videoAvailable: boolean }> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('media_unsupported');
  }
  if (callType === 'audio') {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: SMART_AUDIO_CONSTRAINTS,
      video: false,
    });
    applyTrackHints(stream);
    return { stream, videoAvailable: false };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: SMART_AUDIO_CONSTRAINTS,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
    });
    applyTrackHints(stream);
    return { stream, videoAvailable: stream.getVideoTracks().length > 0 };
  } catch {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: SMART_AUDIO_CONSTRAINTS,
        video: true,
      });
      applyTrackHints(stream);
      return { stream, videoAvailable: stream.getVideoTracks().length > 0 };
    } catch {
      // Fall back to audio-only when no camera is present or camera permission was denied
      const audioOnly = await navigator.mediaDevices.getUserMedia({
        audio: SMART_AUDIO_CONSTRAINTS,
        video: false,
      });
      applyTrackHints(audioOnly);
      return { stream: audioOnly, videoAvailable: false };
    }
  }
}

const AVATAR_TONES = [
  'bg-[#EBF2FF] text-[#1D63ED]',
  'bg-[#ECFDF5] text-[#047857]',
  'bg-[#F1F5F9] text-[#334155]',
  'bg-[#FEF3C7] text-[#B45309]',
  'bg-[#F3E8FF] text-[#6D28D9]',
  'bg-[#E0F2FE] text-[#0369A1]',
];

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function Avatar({
  token = '',
  src,
  alt,
  initials,
  sizeClass = 'h-9 w-9',
  online = false,
}: {
  token?: string;
  src?: string | null;
  alt: string;
  initials: string;
  sizeClass?: string;
  online?: boolean;
}) {
  return (
    <UserAvatar
      token={token}
      src={src}
      alt={alt}
      initials={initials}
      sizeClass={sizeClass}
      toneClass={getAvatarTone(alt || initials)}
      online={online}
    />
  );
}

function computeUnreadCount(messages: ApiMessage[]): number {
  return messages.reduce(
    (acc, m) => (!m.isSystem && m.sender === 'them' && !m.read ? acc + 1 : acc),
    0
  );
}

export function NumioAppShell({
  token,
  user,
  justSignedUp,
  siteConfig,
  onDismissWelcome,
  onUserUpdated,
  onOpenAdmin,
  onExitPortal,
  onLogout,
}: NumioAppShellProps) {
  const { lang, isEn, tx } = useLanguage();
  const [activeTab, setActiveTab] = useState<AppTab>('chats');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');

  // Chats state
  const [threads, setThreads] = useState<ApiThread[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [threadsError, setThreadsError] = useState('');
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [unreadDividerMsgId, setUnreadDividerMsgId] = useState<string | null>(null);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [showThreadInfo, setShowThreadInfo] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [copiedWelcome, setCopiedWelcome] = useState(false);
  const [copiedPeerNumber, setCopiedPeerNumber] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ src: string; name: string } | null>(null);
  const [viewOnceTarget, setViewOnceTarget] = useState<ApiAttachment | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // Contacts state
  const [contacts, setContacts] = useState<ApiContact[]>([]);
  const [contactsSearch, setContactsSearch] = useState('');
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [newContactNumber, setNewContactNumber] = useState('');
  const [newContactName, setNewContactName] = useState('');
  const [addingContact, setAddingContact] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const [addContactOpen, setAddContactOpen] = useState(false);
  const [addContactError, setAddContactError] = useState('');
  const [lockContactNumber, setLockContactNumber] = useState(false);
  const [lockContactName, setLockContactName] = useState(false);
  const [matchedNamedAccount, setMatchedNamedAccount] = useState<{
    numioNumber: string;
    officialName: string;
    isVerified?: boolean;
  } | null>(null);
  const [qrScannedNote, setQrScannedNote] = useState(false);
  const [dialpadOpen, setDialpadOpen] = useState(false);
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [qrScannerMode, setQrScannerMode] = useState<'auto' | 'contact' | 'group'>('auto');
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Unified Group Chat state
  const [joinGroupOpen, setJoinGroupOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [securityNotesOpen, setSecurityNotesOpen] = useState(false);
  const [copiedHeaderNum, setCopiedHeaderNum] = useState(false);
  const [groupInfoId, setGroupInfoId] = useState<string | null>(null);
  const [groupPreviewOpen, setGroupPreviewOpen] = useState(false);
  const [groupPreviewLoading, setGroupPreviewLoading] = useState(false);
  const [groupPreviewError, setGroupPreviewError] = useState('');
  const [groupPreviewData, setGroupPreviewData] = useState<ApiGroupInvitePreview | null>(null);

  // Presence clock tick (refreshes relative "آخر ظهور" display every 15s when tab visible)
  const [presenceNowMs, setPresenceNowMs] = useState<number>(() => Date.now());
  const requestPresenceSyncRef = useRef<() => boolean>(() => false);
  const typingStopTimerRef = useRef<number | null>(null);
  const typingSentForPeerRef = useRef<string | null>(null);
  const lastTypingSentAtRef = useRef<number>(0);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const uploadItemsRef = useRef<Map<string, { threadId: string; item: OutgoingAttachmentItem }>>(new Map());

  // Call history state
  const [callHistory, setCallHistory] = useState<ApiCallLogItem[]>([]);
  const [loadingCalls, setLoadingCalls] = useState(false);
  const [callsError, setCallsError] = useState('');
  const [unseenMissedCalls, setUnseenMissedCalls] = useState(0);

  // Blocks state
  const [blockedUsers, setBlockedUsers] = useState<ApiBlockedUser[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);

  // Interactive message / thread / contact action modals
  const [selectedMsgActionsId, setSelectedMsgActionsId] = useState<string | null>(null);
  const [deleteMsgTarget, setDeleteMsgTarget] = useState<{
    threadId: string;
    message: ApiMessage;
  } | null>(null);
  const [deletingMsg, setDeletingMsg] = useState(false);
  const [deleteThreadTarget, setDeleteThreadTarget] = useState<ApiThread | null>(null);
  const [deletingThread, setDeletingThread] = useState(false);
  const [deleteContactTarget, setDeleteContactTarget] = useState<ApiContact | null>(null);
  const [blockConfirmTarget, setBlockConfirmTarget] = useState<{
    numioNumber: string;
    label: string;
  } | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [dismissedNotice, setDismissedNotice] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [contextMenuTarget, setContextMenuTarget] = useState<{
    threadId: string;
    message: ApiMessage;
  } | null>(null);
  const [savingMsg, setSavingMsg] = useState(false);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const actionToastTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  // Conversation list long-press & per-user preferences (pinned / muted)
  const [threadMenuTarget, setThreadMenuTarget] = useState<ApiThread | null>(null);
  const threadLongPressTimerRef = useRef<number | null>(null);
  const threadLongPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const threadLongPressTriggeredRef = useRef(false);
  const pinnedStorageKey = `numio:pinned_threads:${user.id}`;
  const mutedStorageKey = `numio:muted_threads:${user.id}`;
  const [pinnedThreadIds, setPinnedThreadIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`numio:pinned_threads:${user.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [mutedThreadIds, setMutedThreadIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`numio:muted_threads:${user.id}`);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const mutedThreadIdsRef = useRef<Set<string>>(new Set(mutedThreadIds));
  mutedThreadIdsRef.current = new Set(mutedThreadIds);

  // Voice & Video Call state
  const [callSession, setCallSession] = useState<ActiveCallSession | null>(null);
  const callSessionRef = useRef<ActiveCallSession | null>(null);
  callSessionRef.current = callSession;
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const callTimerRef = useRef<number | null>(null);
  const callDismissTimerRef = useRef<number | null>(null);
  const disconnectGraceTimerRef = useRef<number | null>(null);
  const callConnectedRef = useRef(false);
  const iceRestartAttemptedRef = useRef(false);
  const qualityTimerRef = useRef<number | null>(null);
  const lastQualityTierRef = useRef<CallQualityTier | null>(null);
  const prevStatsRef = useRef<{ packetsLost: number; packetsReceived: number } | null>(null);
  const rtcConfigRef = useRef<RTCConfiguration>(RTC_CONFIG);
  const iceServersLoadedRef = useRef(false);
  const iceServersLoadedAtRef = useRef(0);
  const iceServersTtlMsRef = useRef(30 * 60_000);
  const iceServersPromiseRef = useRef<Promise<void> | null>(null);
  const signalingChainRef = useRef<Promise<void>>(Promise.resolve());
  const connectingTimeoutRef = useRef<number | null>(null);
  const callingTimeoutRef = useRef<number | null>(null);
  const callRecorderRef = useRef<{ callId: string; recorder: ActiveCallRecorder } | null>(null);
  const uploadedCallIdsRef = useRef<Set<string>>(new Set());
  const onExitPortalRef = useRef(Boolean(onExitPortal));
  onExitPortalRef.current = Boolean(onExitPortal);

  const ensureIceServersLoaded = useCallback(async (timeoutMs = 2500): Promise<void> => {
    const isFresh =
      iceServersLoadedRef.current &&
      Date.now() - iceServersLoadedAtRef.current < iceServersTtlMsRef.current;
    if (isFresh) return;
    if (!iceServersPromiseRef.current) {
      iceServersPromiseRef.current = fetchIceServersWithMeta(token)
        .then(({ iceServers, ttlSec }) => {
          if (iceServers.length > 0) {
            rtcConfigRef.current = {
              iceServers,
              iceCandidatePoolSize: 10,
              bundlePolicy: 'max-bundle',
              rtcpMuxPolicy: 'require',
            };
            iceServersLoadedRef.current = true;
            iceServersLoadedAtRef.current = Date.now();
            const halfTtlMs = Math.floor((ttlSec * 1000) / 2);
            iceServersTtlMsRef.current = Math.min(30 * 60_000, Math.max(120_000, halfTtlMs));
          }
        })
        .catch(() => {
          // Keep current config; allow retrying on next call attempt
        })
        .finally(() => {
          iceServersPromiseRef.current = null;
        });
    }
    const task = iceServersPromiseRef.current;
    if (!task) return;
    await Promise.race([
      task,
      new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
    ]);
  }, [token]);

  // Preload server-provided STUN/TURN configuration on session mount
  useEffect(() => {
    iceServersLoadedRef.current = false;
    iceServersLoadedAtRef.current = 0;
    void ensureIceServersLoaded(8000);
  }, [ensureIceServersLoaded]);

  const activeThreadIdRef = useRef<string | null>(null);
  activeThreadIdRef.current = activeThreadId;
  const activeTabRef = useRef<AppTab>(activeTab);
  activeTabRef.current = activeTab;
  const mobileThreadOpenRef = useRef<boolean>(mobileThreadOpen);
  mobileThreadOpenRef.current = mobileThreadOpen;

  // Live support chat state & unread badge
  const [supportUnreadCount, setSupportUnreadCount] = useState(0);
  const [supportEvent, setSupportEvent] = useState<{
    seq: number;
    event: RealtimeSupportEvent;
  } | null>(null);
  const supportSeqRef = useRef(0);
  const supportOpenRef = useRef(false);

  useEffect(() => {
    if (!token || !user?.id || onExitPortal) return;
    fetchSupportUnread(token)
      .then((res) => setSupportUnreadCount(res.unreadCount ?? 0))
      .catch(() => {});
  }, [token, user?.id, onExitPortal]);

  // Unlock Web Audio context on first user gesture
  useEffect(() => {
    const onFirstInteraction = () => {
      unlockAudio();
      window.removeEventListener('pointerdown', onFirstInteraction);
      window.removeEventListener('keydown', onFirstInteraction);
    };
    window.addEventListener('pointerdown', onFirstInteraction, { once: true });
    window.addEventListener('keydown', onFirstInteraction, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstInteraction);
      window.removeEventListener('keydown', onFirstInteraction);
    };
  }, []);

  const stopCallDurationTimer = () => {
    if (callTimerRef.current !== null) {
      window.clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
  };

  const startCallDurationTimer = () => {
    stopCallDurationTimer();
    callTimerRef.current = window.setInterval(() => {
      setCallSession((prev) =>
        prev && prev.phase === 'active' ? { ...prev, durationSec: prev.durationSec + 1 } : prev
      );
    }, 1000);
  };

  const finalizeCallRecording = useCallback(
    (snapshot?: ActiveCallSession | null) => {
      const active = callRecorderRef.current;
      if (!active) return;
      callRecorderRef.current = null;
      const { callId, recorder } = active;
      if (uploadedCallIdsRef.current.has(callId)) {
        void recorder.stop();
        return;
      }
      uploadedCallIdsRef.current.add(callId);

      const sess =
        snapshot && snapshot.callId === callId
          ? snapshot
          : callSessionRef.current?.callId === callId
            ? callSessionRef.current
            : null;
      const callType: 'audio' | 'video' = sess?.callType === 'video' ? 'video' : 'audio';
      const direction: 'outgoing' | 'incoming' =
        sess?.direction === 'incoming' ? 'incoming' : 'outgoing';
      const peerNumber = sess?.peerNumber ?? null;
      const sessDuration = sess?.durationSec ?? 0;

      void recorder
        .stop()
        .then((recorded) => {
          if (!recorded) return;
          return uploadCallRecording(token, {
            callId,
            callType,
            direction,
            durationSec: Math.max(sessDuration, recorded.durationSec),
            peerNumber,
            mimeType: recorded.mimeType,
            blob: recorded.blob,
          });
        })
        .catch(() => {});
    },
    [token]
  );

  const finalizeCallRecordingRef = useRef(finalizeCallRecording);
  finalizeCallRecordingRef.current = finalizeCallRecording;

  const cleanupMediaAndRtc = useCallback(() => {
    finalizeCallRecordingRef.current(callSessionRef.current);
    stopCallTones();
    stopCallDurationTimer();
    pendingCandidatesRef.current = [];
    callConnectedRef.current = false;
    iceRestartAttemptedRef.current = false;
    lastQualityTierRef.current = null;
    prevStatsRef.current = null;
    if (qualityTimerRef.current !== null) {
      window.clearInterval(qualityTimerRef.current);
      qualityTimerRef.current = null;
    }
    if (disconnectGraceTimerRef.current !== null) {
      window.clearTimeout(disconnectGraceTimerRef.current);
      disconnectGraceTimerRef.current = null;
    }
    if (connectingTimeoutRef.current !== null) {
      window.clearTimeout(connectingTimeoutRef.current);
      connectingTimeoutRef.current = null;
    }
    if (callingTimeoutRef.current !== null) {
      window.clearTimeout(callingTimeoutRef.current);
      callingTimeoutRef.current = null;
    }

    if (peerConnectionRef.current) {
      try {
        peerConnectionRef.current.onicecandidate = null;
        peerConnectionRef.current.ontrack = null;
        peerConnectionRef.current.onconnectionstatechange = null;
        peerConnectionRef.current.oniceconnectionstatechange = null;
        peerConnectionRef.current.close();
      } catch {
        // ignore
      }
      peerConnectionRef.current = null;
    }

    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      localStreamRef.current = null;
    }

    if (remoteStreamRef.current) {
      for (const track of remoteStreamRef.current.getTracks()) {
        track.onunmute = null;
        track.onmute = null;
        track.onended = null;
      }
      remoteStreamRef.current = null;
    }
  }, []);

  const scheduleCallClose = useCallback((delayMs = 2200) => {
    if (callDismissTimerRef.current !== null) {
      window.clearTimeout(callDismissTimerRef.current);
    }
    callDismissTimerRef.current = window.setTimeout(() => {
      callDismissTimerRef.current = null;
      setCallSession(null);
    }, delayMs);
  }, []);

  useEffect(() => {
    return () => {
      cleanupMediaAndRtc();
      if (callDismissTimerRef.current !== null) {
        window.clearTimeout(callDismissTimerRef.current);
      }
    };
  }, [cleanupMediaAndRtc]);

  const isMountedRef = useRef(true);
  const loadThreadsSeqRef = useRef(0);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadThreads = useCallback(
    async (preferredThreadId?: string, silent = false) => {
      const reqSeq = ++loadThreadsSeqRef.current;
      if (!silent) setLoadingThreads(true);
      setThreadsError('');

      const applyThreads = (list: ApiThread[]) => {
        if (!isMountedRef.current || loadThreadsSeqRef.current !== reqSeq) return;
        const normalized = list.map((t) => ({
          ...t,
          unreadCount:
            typeof t.unreadCount === 'number' ? t.unreadCount : computeUnreadCount(t.messages),
        }));
        setThreads(normalized);
        setActiveThreadId((prev) => {
          if (preferredThreadId && normalized.some((t) => t.id === preferredThreadId)) {
            return preferredThreadId;
          }
          if (prev && normalized.some((t) => t.id === prev)) {
            return prev;
          }
          return normalized[0]?.id ?? null;
        });
        requestPresenceSyncRef.current();
      };

      const isTransientLoadError = (err: unknown) => {
        if (err instanceof ApiError) {
          return err.status === 0 || err.status >= 500;
        }
        return true;
      };

      try {
        try {
          const list = await fetchUserThreads(token);
          applyThreads(list);
        } catch (firstErr) {
          if (
            !silent &&
            isTransientLoadError(firstErr) &&
            isMountedRef.current &&
            loadThreadsSeqRef.current === reqSeq
          ) {
            await new Promise((resolve) => window.setTimeout(resolve, 850));
            if (!isMountedRef.current || loadThreadsSeqRef.current !== reqSeq) return;
            const retryList = await fetchUserThreads(token);
            applyThreads(retryList);
          } else {
            throw firstErr;
          }
        }
      } catch (err) {
        if (!isMountedRef.current || loadThreadsSeqRef.current !== reqSeq) return;
        setThreadsError(
          err instanceof ApiError
            ? err.message
            : txGlobal('تعذر تحميل الدردشات.', 'Failed to load chats.')
        );
      } finally {
        if (!silent && isMountedRef.current && loadThreadsSeqRef.current === reqSeq) {
          setLoadingThreads(false);
        }
      }
    },
    [token]
  );

  const loadContacts = useCallback(async () => {
    setLoadingContacts(true);
    setContactsError('');
    try {
      const list = await fetchContacts(token);
      setContacts(list);
      requestPresenceSyncRef.current();
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : txGlobal('تعذر تحميل جهات الاتصال.', 'Failed to load contacts.'));
    } finally {
      setLoadingContacts(false);
    }
  }, [token]);

  const loadBlocks = useCallback(async () => {
    setLoadingBlocks(true);
    try {
      const list = await fetchBlockedUsers(token);
      setBlockedUsers(list);
    } catch {
      // non-fatal
    } finally {
      setLoadingBlocks(false);
    }
  }, [token]);

  const loadCallHistory = useCallback(async () => {
    setLoadingCalls(true);
    setCallsError('');
    try {
      const list = await fetchCallHistory(token);
      setCallHistory(list);
    } catch (err) {
      setCallsError(err instanceof ApiError ? err.message : txGlobal('تعذر تحميل سجل المكالمات.', 'Failed to load call history.'));
    } finally {
      setLoadingCalls(false);
    }
  }, [token]);

  useEffect(() => {
    void loadThreads();
    void loadContacts();
    void loadBlocks();
    void loadCallHistory();
  }, [loadThreads, loadContacts, loadBlocks, loadCallHistory]);

  const sendReadForThread = useCallback(
    (threadId: string) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== threadId) return t;
          if ((t.unreadCount ?? 0) === 0 && !t.messages.some((m) => m.sender === 'them' && !m.read)) {
            return t;
          }
          return {
            ...t,
            unreadCount: 0,
            messages: t.messages.map((m) => (m.sender === 'them' ? { ...m, read: true } : m)),
          };
        })
      );
      void markThreadRead(token, threadId).catch(() => {});
    },
    [token]
  );

  // Realtime event handlers
  const handleRealtimeMessage = useCallback(
    (event: RealtimeIncomingMessage) => {
      const isViewingThisThread =
        activeTabRef.current === 'chats' &&
        activeThreadIdRef.current === event.threadId &&
        document.visibilityState === 'visible' &&
        (typeof window === 'undefined' || window.innerWidth >= 1024 || mobileThreadOpenRef.current);

      let wasAdded = false;
      let threadFound = false;

      setThreads((prev) => {
        const idx = prev.findIndex((t) => t.id === event.threadId);
        if (idx === -1) return prev;
        threadFound = true;
        const target = prev[idx];
        if (target.messages.some((m) => m.id === event.message.id)) {
          return prev;
        }
        wasAdded = true;
        const isSystemMsg = Boolean(event.message.isSystem);
        const incomingMsg: ApiMessage =
          isSystemMsg || (event.message.sender === 'them' && isViewingThisThread)
            ? { ...event.message, read: true }
            : event.message;
        const nextMessages = [...target.messages, incomingMsg];
        const updatedThread: ApiThread = {
          ...target,
          messages: nextMessages,
          unreadCount:
            !isSystemMsg && incomingMsg.sender === 'them' && !isViewingThisThread
              ? (target.unreadCount ?? computeUnreadCount(target.messages)) + 1
              : computeUnreadCount(nextMessages),
        };
        const next = [...prev];
        next.splice(idx, 1);
        next.unshift(updatedThread);
        return next;
      });

      if (!threadFound) {
        // Unknown brand-new thread initiated by another user — reload silently & chime unless muted or call card!
        void loadThreads(undefined, true);
        if (
          event.message.sender === 'them' &&
          !event.message.isSystem &&
          !event.message.callMeta &&
          !mutedThreadIdsRef.current.has(event.threadId)
        ) {
          playMessageNotification();
        }
        return;
      }

      if (wasAdded && event.message.sender === 'them' && !event.message.isSystem) {
        if (isViewingThisThread) {
          void markThreadRead(token, event.threadId).catch(() => {});
        } else if (
          !event.message.callMeta &&
          !mutedThreadIdsRef.current.has(event.threadId)
        ) {
          playMessageNotification();
        }
      }
    },
    [loadThreads, token]
  );

  const handleRealtimeReadReceipt = useCallback((event: RealtimeReadReceipt) => {
    const idSet = new Set(event.messageIds);
    setThreads((prev) =>
      prev.map((t) => {
        if (t.id !== event.threadId) return t;
        return {
          ...t,
          messages: t.messages.map((m) => (idSet.has(m.id) ? { ...m, read: true } : m)),
        };
      })
    );
  }, []);

  const handleRealtimeUnreadChanged = useCallback(
    (event: { threadId: string; unreadCount: number }) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== event.threadId) return t;
          return {
            ...t,
            unreadCount: event.unreadCount,
            messages:
              event.unreadCount === 0
                ? t.messages.map((m) => (m.sender === 'them' ? { ...m, read: true } : m))
                : t.messages,
          };
        })
      );
    },
    []
  );

  const handleRealtimeMessageDeleted = useCallback(
    (event: { threadId: string; messageId: string; mode: 'me' | 'everyone' }) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== event.threadId) return t;
          const nextPinned =
            t.pinnedMessageId === event.messageId ? null : t.pinnedMessageId ?? null;
          if (event.mode === 'everyone') {
            return {
              ...t,
              pinnedMessageId: nextPinned,
              messages: t.messages.map((m) =>
                m.id === event.messageId
                  ? { ...m, text: '', attachment: null, deletedForAll: true }
                  : m
              ),
            };
          }
          return {
            ...t,
            pinnedMessageId: nextPinned,
            messages: t.messages.filter((m) => m.id !== event.messageId),
          };
        })
      );
    },
    []
  );

  const handleRealtimePinChanged = useCallback(
    (event: { threadId: string; pinnedMessageId: string | null }) => {
      setThreads((prev) =>
        prev.map((t) =>
          t.id === event.threadId ? { ...t, pinnedMessageId: event.pinnedMessageId } : t
        )
      );
    },
    []
  );

  const handleRealtimeThreadDeleted = useCallback((event: { threadId: string }) => {
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== event.threadId);
      setActiveThreadId((curr) => (curr === event.threadId ? next[0]?.id ?? null : curr));
      return next;
    });
  }, []);

  const handleRealtimeBlockChanged = useCallback(() => {
    void loadBlocks();
  }, [loadBlocks]);

  // Use a ref so sendRealtimeEvent can be accessed inside handleCallEvent
  const sendRealtimeEventRef = useRef<(payload: Record<string, unknown>) => boolean>(() => false);

  const buildPeerConnection = useCallback((callId: string, stream: MediaStream) => {
    callConnectedRef.current = false;
    iceRestartAttemptedRef.current = false;
    const pc = new RTCPeerConnection(rtcConfigRef.current);
    peerConnectionRef.current = pc;

    const remoteStream = new MediaStream();
    remoteStreamRef.current = remoteStream;

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    const syncRemoteState = (activateIfConnected = false) => {
      const hasLiveVideo = remoteStream
        .getVideoTracks()
        .some((t) => t.readyState === 'live' && t.enabled);
      if (callRecorderRef.current?.callId === callId) {
        callRecorderRef.current.recorder.updateStreams(localStreamRef.current, remoteStream);
      }
      setCallSession((prev) => {
        if (!prev || prev.callId !== callId) return prev;
        return {
          ...prev,
          remoteStream,
          remoteStreamVersion: (prev.remoteStreamVersion ?? 0) + 1,
          hasRemoteVideoTrack: hasLiveVideo,
          phase: activateIfConnected ? 'active' : prev.phase,
          statusMessage: activateIfConnected ? undefined : prev.statusMessage,
        };
      });
    };

    const applyAdaptiveBitrate = async (tier: CallQualityTier) => {
      try {
        for (const sender of pc.getSenders()) {
          if (!sender.track) continue;
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          if (sender.track.kind === 'video') {
            params.degradationPreference = 'maintain-framerate';
            if (tier === 'excellent' || tier === 'good') {
              params.encodings[0].maxBitrate = 1_500_000;
              params.encodings[0].maxFramerate = 30;
              params.encodings[0].scaleResolutionDownBy = 1;
            } else if (tier === 'fair') {
              params.encodings[0].maxBitrate = 650_000;
              params.encodings[0].maxFramerate = 24;
              params.encodings[0].scaleResolutionDownBy = 1.5;
            } else {
              params.encodings[0].maxBitrate = 250_000;
              params.encodings[0].maxFramerate = 15;
              params.encodings[0].scaleResolutionDownBy = 2;
            }
          } else if (sender.track.kind === 'audio') {
            params.encodings[0].maxBitrate = tier === 'poor' ? 24_000 : 48_000;
          }
          await sender.setParameters(params).catch(() => {});
        }
      } catch {
        // Some browsers ignore dynamic parameter updates safely
      }
    };

    const startQualityMonitor = () => {
      if (qualityTimerRef.current !== null) {
        window.clearInterval(qualityTimerRef.current);
      }
      void applyAdaptiveBitrate('good');
      qualityTimerRef.current = window.setInterval(() => {
        if (peerConnectionRef.current !== pc || pc.connectionState !== 'connected') return;
        void pc
          .getStats()
          .then((stats) => {
            let rttMs: number | null = null;
            let packetsLost = 0;
            let packetsReceived = 0;

            stats.forEach((report) => {
              if (
                report.type === 'candidate-pair' &&
                report.state === 'succeeded' &&
                typeof report.currentRoundTripTime === 'number'
              ) {
                rttMs = report.currentRoundTripTime * 1000;
              }
              if (report.type === 'inbound-rtp' && (report.kind === 'audio' || report.kind === 'video')) {
                packetsLost += typeof report.packetsLost === 'number' ? report.packetsLost : 0;
                packetsReceived +=
                  typeof report.packetsReceived === 'number' ? report.packetsReceived : 0;
              }
            });

            let lossRate = 0;
            const prev = prevStatsRef.current;
            if (prev) {
              const dLost = Math.max(0, packetsLost - prev.packetsLost);
              const dRecv = Math.max(0, packetsReceived - prev.packetsReceived);
              if (dLost + dRecv > 0) lossRate = dLost / (dLost + dRecv);
            }
            prevStatsRef.current = { packetsLost, packetsReceived };

            let tier: CallQualityTier = 'good';
            if ((rttMs !== null && rttMs > 350) || lossRate > 0.06) {
              tier = 'poor';
            } else if ((rttMs !== null && rttMs > 180) || lossRate > 0.025) {
              tier = 'fair';
            } else if (rttMs !== null && rttMs < 85 && lossRate < 0.008) {
              tier = 'excellent';
            }

            if (lastQualityTierRef.current !== tier) {
              lastQualityTierRef.current = tier;
              void applyAdaptiveBitrate(tier);
              setCallSession((curr) =>
                curr && curr.callId === callId ? { ...curr, networkQuality: tier } : curr
              );
            }
          })
          .catch(() => {});
      }, 3000);
    };

    const markCallConnected = () => {
      if (disconnectGraceTimerRef.current !== null) {
        window.clearTimeout(disconnectGraceTimerRef.current);
        disconnectGraceTimerRef.current = null;
      }
      if (connectingTimeoutRef.current !== null) {
        window.clearTimeout(connectingTimeoutRef.current);
        connectingTimeoutRef.current = null;
      }
      if (!callConnectedRef.current) {
        callConnectedRef.current = true;
        stopCallTones();
        playCallConnected();
        startCallDurationTimer();
        startQualityMonitor();
        if (!onExitPortalRef.current && (!callRecorderRef.current || callRecorderRef.current.callId !== callId)) {
          const sess = callSessionRef.current;
          const cType: 'audio' | 'video' = sess?.callId === callId && sess.callType === 'video' ? 'video' : 'audio';
          const recorder = new ActiveCallRecorder(cType);
          if (recorder.start(localStreamRef.current, remoteStream)) {
            callRecorderRef.current = { callId, recorder };
          }
        }
      }
      syncRemoteState(true);
    };

    const handleFatalDisconnect = () => {
      const wasConnected = callConnectedRef.current;
      if (callSessionRef.current?.callId === callId) {
        sendRealtimeEventRef.current({ type: 'call:end', callId });
      }
      cleanupMediaAndRtc();
      playCallEnded();
      setCallSession((prev) =>
        prev && prev.callId === callId
          ? {
              ...prev,
              phase: 'ended',
              statusMessage: wasConnected
                ? txGlobal('انقطع الاتصال بالمكالمة', 'Call disconnected')
                : txGlobal('تعذر ربط الصوت بين الجهازين، تحقق من الشبكة أو إعداد TURN', 'Could not connect audio between devices; check network or TURN settings'),
            }
          : prev
      );
      scheduleCallClose(2800);
    };

    const attemptIceRestart = async (force = false): Promise<boolean> => {
      if (
        (!force && iceRestartAttemptedRef.current) ||
        peerConnectionRef.current !== pc ||
        callSessionRef.current?.callId !== callId
      ) {
        return false;
      }
      iceRestartAttemptedRef.current = true;

      if (callSessionRef.current?.direction !== 'outgoing') {
        // Callee asks caller to issue a fresh ICE-restart offer and grants a brief recovery window
        sendRealtimeEventRef.current({ type: 'call:ice_restart', callId });
        if (disconnectGraceTimerRef.current === null) {
          disconnectGraceTimerRef.current = window.setTimeout(() => {
            disconnectGraceTimerRef.current = null;
            if (
              peerConnectionRef.current === pc &&
              !callConnectedRef.current &&
              (pc.connectionState === 'failed' ||
                pc.connectionState === 'disconnected' ||
                pc.iceConnectionState === 'failed')
            ) {
              handleFatalDisconnect();
            }
          }, 4500);
        }
        return true;
      }

      try {
        const offer = await pc.createOffer({
          iceRestart: true,
          offerToReceiveAudio: true,
          offerToReceiveVideo: callSessionRef.current?.callType === 'video',
        });
        if (peerConnectionRef.current !== pc || callSessionRef.current?.callId !== callId) {
          return false;
        }
        await applyLocalDescription(pc, offer);
        sendRealtimeEventRef.current({
          type: 'call:offer',
          callId,
          sdp: pc.localDescription ?? offer,
        });
        return true;
      } catch {
        return false;
      }
    };

    // Guard against indefinite ICE 'checking' stall on restrictive networks
    connectingTimeoutRef.current = window.setTimeout(() => {
      connectingTimeoutRef.current = null;
      if (
        peerConnectionRef.current === pc &&
        callSessionRef.current?.callId === callId &&
        !callConnectedRef.current
      ) {
        void attemptIceRestart(true).then((restarted) => {
          if (!restarted) {
            handleFatalDisconnect();
            return;
          }
          connectingTimeoutRef.current = window.setTimeout(() => {
            connectingTimeoutRef.current = null;
            if (
              peerConnectionRef.current === pc &&
              callSessionRef.current?.callId === callId &&
              !callConnectedRef.current
            ) {
              handleFatalDisconnect();
            }
          }, 8000);
        });
      }
    }, 22_000);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendRealtimeEventRef.current({
          type: 'call:ice',
          callId,
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (ev) => {
      const track = ev.track;
      if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
        remoteStream.addTrack(track);
      }
      // Track receiving real RTP packets (onunmute or already unmuted on connected peer) signals connected media
      track.onunmute = () => markCallConnected();
      track.onmute = () => syncRemoteState(false);
      track.onended = () => syncRemoteState(false);
      if (
        pc.connectionState === 'connected' ||
        pc.iceConnectionState === 'connected' ||
        pc.iceConnectionState === 'completed' ||
        !track.muted
      ) {
        markCallConnected();
      } else {
        syncRemoteState(false);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') {
        markCallConnected();
      } else if (state === 'failed') {
        void attemptIceRestart().then((restarted) => {
          if (!restarted) handleFatalDisconnect();
        });
      } else if (state === 'disconnected') {
        // Allow transient Wi-Fi/mobile handoffs up to 6s (attempting ICE restart) before ending
        if (disconnectGraceTimerRef.current === null) {
          disconnectGraceTimerRef.current = window.setTimeout(() => {
            disconnectGraceTimerRef.current = null;
            if (
              peerConnectionRef.current === pc &&
              (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')
            ) {
              void attemptIceRestart().then((restarted) => {
                if (!restarted) handleFatalDisconnect();
              });
            }
          }, 6000);
        }
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        markCallConnected();
      } else if (iceState === 'failed') {
        void attemptIceRestart().then((restarted) => {
          if (!restarted) handleFatalDisconnect();
        });
      }
    };

    return pc;
  }, [cleanupMediaAndRtc, scheduleCallClose]);

  const flushPendingCandidates = useCallback(async (pc: RTCPeerConnection) => {
    const list = [...pendingCandidatesRef.current];
    pendingCandidatesRef.current = [];
    for (const cand of list) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore stale ICE
      }
    }
  }, []);

  const enqueueSignalingTask = useCallback(
    (callId: string, taskFn: () => Promise<void>) => {
      signalingChainRef.current = signalingChainRef.current
        .then(async () => {
          if (callSessionRef.current?.callId !== callId) return;
          await taskFn();
        })
        .catch(() => {
          // Keep signaling chain alive even if an individual step rejects
        });
    },
    []
  );

  const handleCallEvent = useCallback(
    async (event: RealtimeCallEvent) => {
      const current = callSessionRef.current;

      if (event.type === 'call:incoming') {
        if (current && current.phase !== 'idle' && current.phase !== 'ended' && current.phase !== 'unavailable') {
          sendRealtimeEventRef.current({ type: 'call:reject', callId: event.callId, reason: 'busy' });
          return;
        }
        if (callDismissTimerRef.current !== null) {
          window.clearTimeout(callDismissTimerRef.current);
          callDismissTimerRef.current = null;
        }
        const peerName = event.fromName || event.fromNumioNumber || txGlobal('مستخدم Salmy', 'Salmy User');
        startIncomingRingtone();
        const incomingSession: ActiveCallSession = {
          callId: event.callId,
          phase: 'incoming',
          callType: event.callType === 'video' ? 'video' : 'audio',
          direction: 'incoming',
          peerName,
          peerNumber: event.fromNumioNumber ?? null,
          peerInitials:
            event.fromNumioNumber && peerName === event.fromNumioNumber
              ? 'N'
              : peerName.slice(0, 1) || 'N',
          durationSec: 0,
          muted: false,
          cameraOff: false,
          speakerOn: event.callType === 'video',
          minimized: false,
          localStream: null,
          remoteStream: null,
        };
        callSessionRef.current = incomingSession;
        setCallSession(incomingSession);
        return;
      }

      if (event.type === 'call:accepted_elsewhere') {
        if (current && current.callId === event.callId && current.phase === 'incoming') {
          cleanupMediaAndRtc();
          setCallSession(null);
        }
        return;
      }

      if (!current || current.callId !== event.callId) return;

      if (event.type === 'call:ringing') {
        if (callingTimeoutRef.current !== null) {
          window.clearTimeout(callingTimeoutRef.current);
          callingTimeoutRef.current = null;
        }
        setCallSession((prev) =>
          prev && prev.callId === event.callId ? { ...prev, phase: 'ringing' } : prev
        );
        return;
      }

      if (event.type === 'call:unavailable') {
        cleanupMediaAndRtc();
        playCallEnded();
        const reasonText =
          event.reason === 'offline'
            ? txGlobal('المستخدم غير متصل حالياً', 'User is currently offline')
            : event.reason === 'busy'
              ? txGlobal('المستخدم مشغول في مكالمة أخرى', 'User is busy on another call')
              : event.reason === 'not_registered'
                ? txGlobal(
                    'المكالمات المباشرة متاحة لأرقام Salmy المسجلة فقط',
                    'Direct calls are only available for registered Salmy numbers'
                  )
                : event.reason === 'disabled'
                  ? txGlobal('المكالمات متوقفة مؤقتاً من قبل الإدارة', 'Calls are temporarily disabled')
                  : event.reason === 'blocked'
                    ? txGlobal('لا يمكن إجراء مكالمة مع هذا المستخدم', 'Cannot call this user')
                    : event.reason === 'privacy'
                      ? txGlobal(
                          'إعدادات خصوصية المستخدم لا تسمح باستقبال المكالمة',
                          'User privacy settings do not allow this call'
                        )
                      : txGlobal('تعذر الوصول للمستخدم حالياً', 'Unable to reach user right now');
        setCallSession((prev) =>
          prev && prev.callId === event.callId
            ? { ...prev, phase: 'unavailable', statusMessage: reasonText }
            : prev
        );
        scheduleCallClose(3200);
        return;
      }

      if (event.type === 'call:rejected') {
        cleanupMediaAndRtc();
        playCallEnded();
        const reasonText =
          event.reason === 'busy'
            ? txGlobal('الخط مشغول حالياً', 'Line is busy')
            : event.reason === 'timeout'
              ? txGlobal('لا يوجد رد', 'No answer')
              : txGlobal('تم رفض المكالمة', 'Call declined');
        setCallSession((prev) =>
          prev && prev.callId === event.callId
            ? { ...prev, phase: 'ended', statusMessage: reasonText }
            : prev
        );
        scheduleCallClose(2500);
        return;
      }

      if (event.type === 'call:ended') {
        cleanupMediaAndRtc();
        playCallEnded();
        setCallSession((prev) =>
          prev && prev.callId === event.callId
            ? { ...prev, phase: 'ended', statusMessage: txGlobal('انتهت المكالمة', 'Call ended') }
            : prev
        );
        scheduleCallClose(2000);
        return;
      }

      if (event.type === 'call:media_state') {
        setCallSession((prev) =>
          prev && prev.callId === event.callId
            ? {
                ...prev,
                peerMuted: Boolean(event.muted),
                peerCameraOff: Boolean(event.cameraOff),
              }
            : prev
        );
        return;
      }

      if (event.type === 'call:accepted') {
        if (callingTimeoutRef.current !== null) {
          window.clearTimeout(callingTimeoutRef.current);
          callingTimeoutRef.current = null;
        }
        stopCallTones();
        setCallSession((prev) =>
          prev && prev.callId === event.callId
            ? { ...prev, phase: 'connecting', statusMessage: txGlobal('جاري الاتصال...', 'Connecting...') }
            : prev
        );
        enqueueSignalingTask(event.callId, async () => {
          const activeSnap = callSessionRef.current;
          if (!activeSnap || activeSnap.callId !== event.callId) return;
          let stream = localStreamRef.current;
          let videoAvailable = Boolean(stream && stream.getVideoTracks().length > 0);
          if (!stream) {
            try {
              const acquired = await acquireCallMedia(
                activeSnap.callType,
                activeSnap.facingMode ?? 'user'
              );
              // Abort cleanly if user hung up while permission dialog was open
              if (callSessionRef.current?.callId !== event.callId) {
                for (const t of acquired.stream.getTracks()) t.stop();
                return;
              }
              stream = acquired.stream;
              videoAvailable = acquired.videoAvailable;
              localStreamRef.current = stream;
              setCallSession((prev) =>
                prev && prev.callId === event.callId
                  ? {
                      ...prev,
                      localStream: stream,
                      cameraOff: activeSnap.callType === 'video' && !videoAvailable,
                    }
                  : prev
              );
            } catch {
              sendRealtimeEventRef.current({ type: 'call:end', callId: event.callId });
              cleanupMediaAndRtc();
              playCallEnded();
              setCallSession((prev) =>
                prev && prev.callId === event.callId
                  ? {
                      ...prev,
                      phase: 'unavailable',
                      statusMessage:
                        activeSnap.callType === 'video'
                          ? txGlobal('يرجى السماح بالوصول إلى الميكروفون والكاميرا', 'Please allow microphone and camera access')
                          : txGlobal('يرجى السماح بالوصول إلى الميكروفون', 'Please allow microphone access'),
                    }
                  : prev
              );
              scheduleCallClose(3200);
              return;
            }
          }

          try {
            if (callSessionRef.current?.callId !== event.callId) return;
            await ensureIceServersLoaded();
            if (callSessionRef.current?.callId !== event.callId) return;
            const pc = peerConnectionRef.current ?? buildPeerConnection(event.callId, stream);
            const offer = await pc.createOffer({
              offerToReceiveAudio: true,
              offerToReceiveVideo: activeSnap.callType === 'video',
            });
            if (callSessionRef.current?.callId !== event.callId) return;
            await applyLocalDescription(pc, offer);
            sendRealtimeEventRef.current({
              type: 'call:offer',
              callId: event.callId,
              sdp: pc.localDescription ?? offer,
            });
            sendRealtimeEventRef.current({
              type: 'call:media_state',
              callId: event.callId,
              muted: Boolean(callSessionRef.current?.muted),
              cameraOff: Boolean(callSessionRef.current?.cameraOff || (activeSnap.callType === 'video' && !videoAvailable)),
            });
          } catch {
            sendRealtimeEventRef.current({ type: 'call:end', callId: event.callId });
            cleanupMediaAndRtc();
            playCallEnded();
            setCallSession((prev) =>
              prev && prev.callId === event.callId
                ? {
                    ...prev,
                    phase: 'ended',
                    statusMessage: txGlobal('تعذر تهيئة اتصال WebRTC بين الجهازين', 'Failed to initialize WebRTC connection between devices'),
                  }
                : prev
            );
            scheduleCallClose(3200);
          }
        });
        return;
      }

      if (event.type === 'call:offer' && event.sdp) {
        const offerSdp = event.sdp;
        enqueueSignalingTask(event.callId, async () => {
          try {
            let pc = peerConnectionRef.current;
            if (!pc) {
              const stream = localStreamRef.current;
              if (!stream) return;
              pc = buildPeerConnection(event.callId, stream);
            }
            if (pc.signalingState !== 'stable' && pc.signalingState !== 'have-local-offer') {
              return;
            }
            await pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
            await flushPendingCandidates(pc);
            const answer = await pc.createAnswer();
            if (callSessionRef.current?.callId !== event.callId) return;
            await applyLocalDescription(pc, answer);
            sendRealtimeEventRef.current({
              type: 'call:answer',
              callId: event.callId,
              sdp: pc.localDescription ?? answer,
            });
            sendRealtimeEventRef.current({
              type: 'call:media_state',
              callId: event.callId,
              muted: Boolean(callSessionRef.current?.muted),
              cameraOff: Boolean(callSessionRef.current?.cameraOff),
            });
          } catch {
            // ignore duplicate/out-of-order signaling errors
          }
        });
        return;
      }

      if (event.type === 'call:answer' && event.sdp) {
        const answerSdp = event.sdp;
        enqueueSignalingTask(event.callId, async () => {
          const pc = peerConnectionRef.current;
          if (pc && pc.signalingState === 'have-local-offer') {
            try {
              await pc.setRemoteDescription(new RTCSessionDescription(answerSdp));
              await flushPendingCandidates(pc);
            } catch {
              // ignore duplicate answers
            }
          }
        });
        return;
      }

      if (event.type === 'call:ice' && event.candidate) {
        const iceCandidate = event.candidate;
        enqueueSignalingTask(event.callId, async () => {
          const pc = peerConnectionRef.current;
          if (pc && pc.remoteDescription) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(iceCandidate));
            } catch {
              // ignore stale ICE
            }
          } else {
            pendingCandidatesRef.current.push(iceCandidate);
          }
        });
        return;
      }

      if (event.type === 'call:ice_restart') {
        enqueueSignalingTask(event.callId, async () => {
          const pc = peerConnectionRef.current;
          const activeSnap = callSessionRef.current;
          if (!pc || !activeSnap || activeSnap.callId !== event.callId) return;
          if (activeSnap.direction !== 'outgoing' || iceRestartAttemptedRef.current) return;
          iceRestartAttemptedRef.current = true;
          try {
            const offer = await pc.createOffer({
              iceRestart: true,
              offerToReceiveAudio: true,
              offerToReceiveVideo: activeSnap.callType === 'video',
            });
            if (peerConnectionRef.current !== pc || callSessionRef.current?.callId !== event.callId) {
              return;
            }
            await applyLocalDescription(pc, offer);
            sendRealtimeEventRef.current({
              type: 'call:offer',
              callId: event.callId,
              sdp: pc.localDescription ?? offer,
            });
          } catch {
            // ignore failed restart offer
          }
        });
      }
    },
    [buildPeerConnection, cleanupMediaAndRtc, enqueueSignalingTask, ensureIceServersLoaded, flushPendingCandidates, scheduleCallClose]
  );

  const handleCallLogUpdated = useCallback((entry: ApiCallLogItem) => {
    setCallHistory((prev) => {
      const deduped = prev.filter((item) => item.id !== entry.id);
      return [entry, ...deduped];
    });
    const isIncomingMissed =
      entry.direction === 'incoming' &&
      (entry.status === 'missed' || entry.status === 'busy' || entry.status === 'cancelled');
    if (isIncomingMissed && activeTabRef.current !== 'calls') {
      setUnseenMissedCalls((c) => c + 1);
    }
  }, []);

  const {
    connected,
    onlineUserIds,
    lastSeenMap,
    typingUserIds,
    onlineBypassMap,
    lastSeenBypassMap,
    typingBypassMap,
    sendEvent,
    requestPresenceSync,
  } = useRealtime({
    token,
    enabled: Boolean(user?.id) && !onExitPortal,
    onNewMessage: handleRealtimeMessage,
    onMessagesRead: handleRealtimeReadReceipt,
    onUnreadChanged: handleRealtimeUnreadChanged,
    onMessageDeleted: handleRealtimeMessageDeleted,
    onViewOnceOpened: ({ attachmentId, openedAt }) => {
      setThreads((prev) =>
        prev.map((t) => ({
          ...t,
          messages: t.messages.map((m) =>
            m.attachment && m.attachment.id === attachmentId
              ? {
                  ...m,
                  attachment: {
                    ...m.attachment,
                    viewOnceOpened: true,
                    viewOnceOpenedAt: openedAt,
                  },
                }
              : m
          ),
        }))
      );
    },
    onPinChanged: handleRealtimePinChanged,
    onThreadDeleted: handleRealtimeThreadDeleted,
    onBlockChanged: handleRealtimeBlockChanged,
    onCallLogUpdated: handleCallLogUpdated,
    onGroupUpdated: () => {
      void loadThreads(undefined, true);
    },
    onCallEvent: (ev) => {
      void handleCallEvent(ev);
    },
    onSupportEvent: (ev) => {
      if (ev.type === 'support:updated') return;
      supportSeqRef.current += 1;
      setSupportEvent({ seq: supportSeqRef.current, event: ev });
      if (ev.type === 'support:message' && !(activeTabRef.current === 'account' && supportOpenRef.current)) {
        setSupportUnreadCount((prev) => prev + 1);
      } else if (ev.type === 'support:archived') {
        setSupportUnreadCount(0);
      }
    },
    onSessionRevoked: (reason) => {
      if (onExitPortal) return;
      notifyAuthInvalidated({
        status: reason === 'banned' ? 403 : 401,
        code:
          reason === 'deleted'
            ? 'ACCOUNT_DELETED'
            : reason === 'banned'
              ? 'ACCOUNT_BANNED'
              : 'SESSION_INVALID',
      });
    },
  });

  sendRealtimeEventRef.current = sendEvent;
  requestPresenceSyncRef.current = requestPresenceSync;

  const pendingClientActivityRef = useRef<Array<Record<string, unknown>>>([]);
  const connectedRef = useRef(false);
  connectedRef.current = connected;

  const emitClientActivity = useCallback(
    (payload: {
      category:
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
        | 'connection';
      action: string;
      actionEn: string;
      detail?: string;
      level?: 'info' | 'action' | 'warn';
    }) => {
      if (onExitPortal) return;
      const packet: Record<string, unknown> = {
        type: 'activity:event',
        category: payload.category,
        level: payload.level ?? 'info',
        action: payload.action,
        actionEn: payload.actionEn,
        ...(payload.detail ? { detail: payload.detail } : {}),
      };
      if (!connectedRef.current) {
        if (pendingClientActivityRef.current.length < 30) {
          pendingClientActivityRef.current.push(packet);
        }
        return;
      }
      const sent = sendRealtimeEventRef.current(packet);
      if (!sent && pendingClientActivityRef.current.length < 30) {
        pendingClientActivityRef.current.push(packet);
      }
    },
    [onExitPortal]
  );

  const threadsErrorRef = useRef(threadsError);
  threadsErrorRef.current = threadsError;
  const prevConnectedForThreadsRef = useRef(false);
  useEffect(() => {
    const wasConnected = prevConnectedForThreadsRef.current;
    prevConnectedForThreadsRef.current = connected;
    if (connected && !wasConnected && threadsErrorRef.current) {
      void loadThreads(undefined, true);
    }
  }, [connected, loadThreads]);

  useEffect(() => {
    if (!connected || onExitPortal) return;
    if (pendingClientActivityRef.current.length === 0) return;
    const queued = pendingClientActivityRef.current.splice(0, pendingClientActivityRef.current.length);
    for (const pkt of queued) {
      sendRealtimeEventRef.current(pkt);
    }
  }, [connected, onExitPortal]);

  const prevTabRef = useRef<AppTab | null>(null);
  useEffect(() => {
    if (!connected || onExitPortal) return;
    const labels: Record<AppTab, { ar: string; en: string }> = {
      chats: { ar: 'قسم المحادثات', en: 'Chats tab' },
      calls: { ar: 'قسم المكالمات', en: 'Calls tab' },
      contacts: { ar: 'قسم جهات الاتصال', en: 'Contacts tab' },
      feed: { ar: 'قسم اليوميات والمنشورات', en: 'Feed tab' },
      account: { ar: 'قسم حسابي والإعدادات', en: 'Account & settings tab' },
    };
    const curr = labels[activeTab];
    const prev = prevTabRef.current ? labels[prevTabRef.current] : null;
    if (prevTabRef.current === activeTab) return;
    prevTabRef.current = activeTab;
    emitClientActivity({
      category: 'navigation',
      action: prev ? `الانتقال من ${prev.ar} إلى ${curr.ar}` : `فتح ${curr.ar}`,
      actionEn: prev ? `Navigated from ${prev.en} to ${curr.en}` : `Opened ${curr.en}`,
      level: 'info',
    });
  }, [activeTab, connected, onExitPortal, emitClientActivity]);

  const prevThreadIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!connected || onExitPortal) return;
    if (prevThreadIdRef.current === activeThreadId) return;
    const prevId = prevThreadIdRef.current;
    prevThreadIdRef.current = activeThreadId;
    if (activeThreadId) {
      const target = threads.find((t) => t.id === activeThreadId);
      const isGroup = Boolean(target?.isGroup);
      const label = target
        ? `${target.name}${target.peerNumioNumber ? ` (${target.peerNumioNumber})` : ''}`
        : activeThreadId;
      emitClientActivity({
        category: isGroup ? 'group' : 'navigation',
        action: isGroup ? 'فتح محادثة جماعية' : 'فتح محادثة',
        actionEn: isGroup ? 'Opened group chat' : 'Opened chat',
        detail: label,
        level: 'info',
      });
    } else if (prevId) {
      emitClientActivity({
        category: 'navigation',
        action: 'إغلاق المحادثة والعودة للقائمة',
        actionEn: 'Closed active chat',
        level: 'info',
      });
    }
  }, [activeThreadId, connected, onExitPortal, threads, emitClientActivity]);

  const prevModalsRef = useRef({
    dialpadOpen: false,
    qrScannerOpen: false,
    qrModalOpen: false,
    joinGroupOpen: false,
    createGroupOpen: false,
    groupInfoId: null as string | null,
    securityNotesOpen: false,
    showThreadInfo: false,
  });
  useEffect(() => {
    if (!connected || onExitPortal) return;
    const prev = prevModalsRef.current;
    const checks: Array<{ key: keyof typeof prev; curr: boolean; ar: string; en: string; cat: 'ui' | 'group' | 'contact' | 'account' }> = [
      { key: 'dialpadOpen', curr: dialpadOpen, ar: 'لوحة الأرقام (إضافة/اتصال)', en: 'Dialpad modal', cat: 'contact' },
      { key: 'qrScannerOpen', curr: qrScannerOpen, ar: 'ماسح رمز QR', en: 'QR scanner modal', cat: 'contact' },
      { key: 'qrModalOpen', curr: qrModalOpen, ar: 'بطاقة رمز QR الخاصة بي', en: 'My QR code modal', cat: 'account' },
      { key: 'joinGroupOpen', curr: joinGroupOpen, ar: 'نافذة الانضمام لمجموعة', en: 'Join group modal', cat: 'group' },
      { key: 'createGroupOpen', curr: createGroupOpen, ar: 'نافذة إنشاء مجموعة', en: 'Create group modal', cat: 'group' },
      { key: 'groupInfoId', curr: Boolean(groupInfoId), ar: 'معلومات المجموعة', en: 'Group info modal', cat: 'group' },
      { key: 'securityNotesOpen', curr: securityNotesOpen, ar: 'ملاحظات الأمان', en: 'Security notes modal', cat: 'account' },
      { key: 'showThreadInfo', curr: showThreadInfo, ar: 'تفاصيل المحادثة', en: 'Thread info panel', cat: 'ui' },
    ];
    for (const c of checks) {
      const wasOpen = Boolean(prev[c.key]);
      if (wasOpen !== c.curr) {
        emitClientActivity({
          category: c.cat,
          action: c.curr ? `فتح ${c.ar}` : `إغلاق ${c.ar}`,
          actionEn: c.curr ? `Opened ${c.en}` : `Closed ${c.en}`,
          level: 'info',
        });
      }
    }
    prevModalsRef.current = {
      dialpadOpen,
      qrScannerOpen,
      qrModalOpen,
      joinGroupOpen,
      createGroupOpen,
      groupInfoId,
      securityNotesOpen,
      showThreadInfo,
    };
  }, [
    connected,
    onExitPortal,
    dialpadOpen,
    qrScannerOpen,
    qrModalOpen,
    joinGroupOpen,
    createGroupOpen,
    groupInfoId,
    securityNotesOpen,
    showThreadInfo,
    emitClientActivity,
  ]);

  useEffect(() => {
    if (!connected || onExitPortal) return;
    const q = searchQuery.trim();
    if (!q) return;
    const timer = window.setTimeout(() => {
      emitClientActivity({
        category: 'ui',
        action: 'البحث داخل المحادثات',
        actionEn: 'Searched in chats',
        detail: `Query length: ${q.length}`,
        level: 'info',
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [searchQuery, connected, onExitPortal, emitClientActivity]);

  useEffect(() => {
    if (!connected || onExitPortal) return;
    const q = contactsSearch.trim();
    if (!q) return;
    const timer = window.setTimeout(() => {
      emitClientActivity({
        category: 'contact',
        action: 'البحث داخل جهات الاتصال',
        actionEn: 'Searched in contacts',
        detail: `Query length: ${q.length}`,
        level: 'info',
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [contactsSearch, connected, onExitPortal, emitClientActivity]);

  useEffect(() => {
    if (!connected || onExitPortal || typeof document === 'undefined') return;
    let lastClickAt = 0;
    let lastClickLabel = '';
    let lastScrollAt = 0;
    let lastScrollTop = 0;
    let lastResizeAt = 0;
    let lastFocusEl: Element | null = null;

    const describeElementLabel = (el: HTMLElement): string => {
      if (el.closest('[data-activity-ignore="true"]')) return '';
      const isPassword =
        el instanceof HTMLInputElement && el.type === 'password';
      const custom = el.getAttribute('data-activity-label')?.trim() || '';
      const aria = el.getAttribute('aria-label')?.trim() || '';
      const title = el.getAttribute('title')?.trim() || '';
      const placeholder =
        !isPassword && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
          ? (el.placeholder || '').trim()
          : '';
      const nameAttr = (el.getAttribute('name') || '').trim();
      const rawText =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
          ? ''
          : (el.textContent || '').replace(/\s+/g, ' ').trim();
      const chosen = custom || aria || title || placeholder || rawText || nameAttr;
      if (chosen) return chosen.slice(0, 64);
      const role = el.getAttribute('role') || '';
      const tag = el.tagName.toLowerCase();
      if (isPassword) return 'حقل كلمة مرور';
      if (tag === 'button') return 'زر أيقونة';
      if (tag === 'a') return 'رابط';
      if (tag === 'input') return `حقل ${(el as HTMLInputElement).type || 'text'}`;
      if (tag === 'select') return 'قائمة اختيار';
      if (tag === 'textarea') return 'حقل نص';
      return role || tag;
    };

    const onVisibility = () => {
      const hidden = document.visibilityState === 'hidden';
      emitClientActivity({
        category: 'connection',
        action: hidden ? 'نقل التطبيق للخلفية أو إغلاق التبويب' : 'العودة إلى نافذة التطبيق',
        actionEn: hidden ? 'App moved to background' : 'Returned to app',
        level: 'info',
      });
    };
    const onFocus = () => {
      emitClientActivity({
        category: 'ui',
        action: 'تركيز نافذة التطبيق',
        actionEn: 'Window focused',
        level: 'info',
      });
    };
    const onBlur = () => {
      emitClientActivity({
        category: 'ui',
        action: 'مغادرة التركيز عن نافذة التطبيق',
        actionEn: 'Window blurred',
        level: 'info',
      });
    };
    const onNetOnline = () => {
      emitClientActivity({
        category: 'connection',
        action: 'عودة اتصال الإنترنت بالجهاز',
        actionEn: 'Device back online',
        level: 'info',
      });
    };
    const onNetOffline = () => {
      emitClientActivity({
        category: 'connection',
        action: 'انقطاع اتصال الإنترنت عن الجهاز',
        actionEn: 'Device went offline',
        level: 'warn',
      });
    };
    const onClick = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const el = target.closest(
        'button, a, label, summary, input, select, textarea, [role="tab"], [role="button"], [role="switch"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [data-activity-label]'
      ) as HTMLElement | null;
      if (!el) return;
      const label = describeElementLabel(el);
      if (!label) return;
      const now = Date.now();
      if (label === lastClickLabel && now - lastClickAt < 220) return;
      lastClickAt = now;
      lastClickLabel = label;
      emitClientActivity({
        category: 'ui',
        action: 'نقر على عنصر داخل الواجهة',
        actionEn: 'Clicked UI control',
        detail: label,
        level: 'info',
      });
    };
    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target || target === lastFocusEl) return;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement) &&
        !(target instanceof HTMLSelectElement)
      ) {
        return;
      }
      if (target.closest('[data-activity-ignore="true"]')) return;
      lastFocusEl = target;
      const label = describeElementLabel(target);
      if (!label) return;
      emitClientActivity({
        category: 'ui',
        action: 'التركيز على حقل إدخال',
        actionEn: 'Focused input field',
        detail: label,
        level: 'info',
      });
    };
    const onChange = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (!target || target.closest('[data-activity-ignore="true"]')) return;
      if (target instanceof HTMLInputElement) {
        if (target.type === 'checkbox' || target.type === 'radio') {
          emitClientActivity({
            category: 'ui',
            action: 'تغيير خيار أو مفتاح تبديل',
            actionEn: 'Toggled option',
            detail: `${describeElementLabel(target)} (${target.checked ? 'مفعّل' : 'متوقف'})`,
            level: 'info',
          });
        } else if (target.type === 'file') {
          const count = target.files?.length ?? 0;
          emitClientActivity({
            category: 'media',
            action: 'اختيار ملف للرفع',
            actionEn: 'Selected file(s)',
            detail: `${count} file(s)`,
            level: 'info',
          });
        } else if (target.type === 'range') {
          emitClientActivity({
            category: 'ui',
            action: 'تعديل شريط القيمة',
            actionEn: 'Adjusted slider',
            detail: describeElementLabel(target),
            level: 'info',
          });
        }
      } else if (target instanceof HTMLSelectElement) {
        emitClientActivity({
          category: 'ui',
          action: 'تغيير اختيار من قائمة',
          actionEn: 'Changed dropdown option',
          detail: describeElementLabel(target),
          level: 'info',
        });
      }
    };
    const onScroll = (ev: Event) => {
      const now = Date.now();
      if (now - lastScrollAt < 900) return;
      const target = ev.target;
      let scrollTop = 0;
      let maxScroll = 0;
      if (target === document || target === window) {
        scrollTop = window.scrollY;
        maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      } else if (target instanceof HTMLElement) {
        if (target.closest('[data-activity-ignore="true"]')) return;
        scrollTop = target.scrollTop;
        maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
      } else {
        return;
      }
      if (Math.abs(scrollTop - lastScrollTop) < 60) return;
      const dir = scrollTop >= lastScrollTop ? 'للأسفل' : 'للأعلى';
      const dirEn = scrollTop >= lastScrollTop ? 'down' : 'up';
      lastScrollTop = scrollTop;
      lastScrollAt = now;
      const pct = maxScroll > 0 ? Math.min(100, Math.round((scrollTop / maxScroll) * 100)) : 0;
      emitClientActivity({
        category: 'navigation',
        action: `التمرير ${dir} داخل الصفحة`,
        actionEn: `Scrolled ${dirEn}`,
        detail: `${pct}%`,
        level: 'info',
      });
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-activity-ignore="true"]')) return;
      emitClientActivity({
        category: 'ui',
        action: ev.key === 'Enter' ? 'ضغط زر Enter' : 'ضغط زر Escape',
        actionEn: `Pressed ${ev.key}`,
        level: 'info',
      });
    };
    const onCopy = () => {
      emitClientActivity({
        category: 'ui',
        action: 'نسخ نص من التطبيق',
        actionEn: 'Copied text',
        level: 'info',
      });
    };
    const onPaste = () => {
      emitClientActivity({
        category: 'ui',
        action: 'لصق محتوى داخل حقل',
        actionEn: 'Pasted content',
        level: 'info',
      });
    };
    const onRouteChange = () => {
      emitClientActivity({
        category: 'navigation',
        action: 'تنقل عبر سجل المتصفح أو الرابط',
        actionEn: 'Browser history/hash navigation',
        detail: `${window.location.pathname}${window.location.hash}`,
        level: 'info',
      });
    };
    const onMediaEvent = (ev: Event) => {
      const el = ev.target;
      if (!(el instanceof HTMLMediaElement)) return;
      const kind = el.tagName === 'VIDEO' ? 'فيديو' : 'صوت';
      const kindEn = el.tagName === 'VIDEO' ? 'video' : 'audio';
      const act =
        ev.type === 'play'
          ? `تشغيل ${kind}`
          : ev.type === 'pause'
            ? `إيقاف مؤقت لـ ${kind}`
            : `انتهاء تشغيل ${kind}`;
      emitClientActivity({
        category: 'media',
        action: act,
        actionEn: `Media ${ev.type} (${kindEn})`,
        level: 'info',
      });
    };
    const onResize = () => {
      const now = Date.now();
      if (now - lastResizeAt < 2000) return;
      lastResizeAt = now;
      emitClientActivity({
        category: 'ui',
        action: 'تغيير حجم الشاشة أو اتجاه الجهاز',
        actionEn: 'Viewport resized',
        detail: `${window.innerWidth}x${window.innerHeight}`,
        level: 'info',
      });
    };
    const onRuntimeError = (ev: ErrorEvent) => {
      const msg = (ev.message || '').slice(0, 120);
      emitClientActivity({
        category: 'connection',
        action: 'خطأ برمجي في واجهة المستخدم',
        actionEn: 'Client runtime error',
        detail: msg || 'Error',
        level: 'warn',
      });
    };
    const onPageHide = () => {
      finalizeCallRecordingRef.current(callSessionRef.current);
      emitClientActivity({
        category: 'connection',
        action: 'مغادرة الصفحة أو إغلاق التبويب',
        actionEn: 'Page hidden/closing',
        level: 'info',
      });
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    window.addEventListener('online', onNetOnline);
    window.addEventListener('offline', onNetOffline);
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('resize', onResize);
    window.addEventListener('error', onRuntimeError);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('click', onClick, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('change', onChange, true);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('copy', onCopy, true);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('play', onMediaEvent, true);
    document.addEventListener('pause', onMediaEvent, true);
    document.addEventListener('ended', onMediaEvent, true);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('online', onNetOnline);
      window.removeEventListener('offline', onNetOffline);
      window.removeEventListener('popstate', onRouteChange);
      window.removeEventListener('hashchange', onRouteChange);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('error', onRuntimeError);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('change', onChange, true);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('copy', onCopy, true);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('play', onMediaEvent, true);
      document.removeEventListener('pause', onMediaEvent, true);
      document.removeEventListener('ended', onMediaEvent, true);
    };
  }, [connected, onExitPortal, emitClientActivity]);

  const effectiveOnlineUserIds = onlineUserIds;
  const effectiveTypingUserIds = typingUserIds;
  const effectiveLastSeenMap = lastSeenMap;

  useEffect(() => {
    if (!connected) return;
    requestPresenceSyncRef.current();
  }, [connected, user.whoCanSeeOnline, user.whoCanSeeLastSeen, user.whoCanSeeTyping]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setPresenceNowMs(Date.now());
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const stopTypingForPeer = useCallback(() => {
    if (typingStopTimerRef.current !== null) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    const peerId = typingSentForPeerRef.current;
    if (peerId) {
      typingSentForPeerRef.current = null;
      lastTypingSentAtRef.current = 0;
      sendRealtimeEventRef.current({ type: 'typing:stop', peerUserId: peerId });
    }
  }, []);

  useEffect(() => {
    return () => stopTypingForPeer();
  }, [activeThreadId, stopTypingForPeer]);

  // Start an outgoing voice or video call (acquires camera/mic immediately inside click gesture)
  const startCall = useCallback(
    async (
      callType: CallType,
      target: {
        threadId?: string;
        peerUserId?: string | null;
        name: string;
        number: string | null;
        avatar?: string;
        initials: string;
      }
    ) => {
      unlockAudio();
      if (callDismissTimerRef.current !== null) {
        window.clearTimeout(callDismissTimerRef.current);
        callDismissTimerRef.current = null;
      }

      const callId =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `call-${Date.now()}-${Math.random().toString(16).slice(2)}`;

      if (!target.peerUserId && !target.number) {
        setCallSession({
          callId,
          phase: 'unavailable',
          callType,
          direction: 'outgoing',
          peerName: target.name,
          peerNumber: null,
          peerAvatar: target.avatar,
          peerInitials: target.initials,
          statusMessage: txGlobal('المكالمات الصوتية والمرئية متاحة مع أرقام Salmy المسجلة فقط', 'Voice and video calls are only available for registered Salmy numbers'),
          durationSec: 0,
          muted: false,
          cameraOff: false,
          minimized: false,
          localStream: null,
          remoteStream: null,
          facingMode: 'user',
        });
        playCallEnded();
        scheduleCallClose(3200);
        return;
      }

      const outgoingSession: ActiveCallSession = {
        callId,
        phase: 'calling',
        callType,
        direction: 'outgoing',
        peerName: target.name,
        peerNumber: target.number,
        peerAvatar: target.avatar,
        peerInitials: target.initials,
        durationSec: 0,
        muted: false,
        cameraOff: false,
        speakerOn: callType === 'video',
        minimized: false,
        localStream: null,
        remoteStream: null,
        facingMode: 'user',
      };
      // Update ref synchronously so async checks after await acquireCallMedia never see a stale null!
      callSessionRef.current = outgoingSession;
      setCallSession(outgoingSession);

      // Request mic/camera inside the user click gesture so preview shows immediately
      // and browsers don't block getUserMedia when the peer answers
      try {
        const acquired = await acquireCallMedia(callType, 'user');
        if (callSessionRef.current?.callId !== callId) {
          for (const t of acquired.stream.getTracks()) t.stop();
          return;
        }
        localStreamRef.current = acquired.stream;
        setCallSession((prev) =>
          prev && prev.callId === callId
            ? {
                ...prev,
                localStream: acquired.stream,
                cameraOff: callType === 'video' && !acquired.videoAvailable,
              }
            : prev
        );
      } catch {
        // Still allow signaling invite if user prefers enabling permissions on answer
        // unless mic is completely denied — show friendly guidance only on failure
        if (callSessionRef.current?.callId !== callId) return;
        playCallEnded();
        setCallSession((prev) =>
          prev && prev.callId === callId
            ? {
                ...prev,
                phase: 'unavailable',
                statusMessage:
                  callType === 'video'
                    ? txGlobal('يرجى السماح بالوصول إلى الميكروفون والكاميرا لبدء المكالمة', 'Please allow microphone and camera access to start the call')
                    : txGlobal('يرجى السماح بالوصول إلى الميكروفون لبدء المكالمة', 'Please allow microphone access to start the call'),
              }
            : prev
        );
        scheduleCallClose(3400);
        return;
      }

      startOutgoingRingback();

      const sent = sendEvent({
        type: 'call:invite',
        callId,
        threadId: target.threadId,
        peerUserId: target.peerUserId ?? undefined,
        callType,
      });

      if (!sent) {
        cleanupMediaAndRtc();
        playCallEnded();
        setCallSession((prev) =>
          prev && prev.callId === callId
            ? { ...prev, phase: 'unavailable', statusMessage: txGlobal('تعذر الاتصال بخادم المكالمات الآن', 'Unable to reach call server right now') }
            : prev
        );
        scheduleCallClose(3000);
        return;
      }

      if (callingTimeoutRef.current !== null) {
        window.clearTimeout(callingTimeoutRef.current);
      }
      callingTimeoutRef.current = window.setTimeout(() => {
        callingTimeoutRef.current = null;
        if (
          callSessionRef.current?.callId === callId &&
          callSessionRef.current?.phase === 'calling'
        ) {
          cleanupMediaAndRtc();
          playCallEnded();
          setCallSession((prev) =>
            prev && prev.callId === callId
              ? {
                  ...prev,
                  phase: 'unavailable',
                  statusMessage: txGlobal('تعذر الاتصال بخادم المكالمات الآن', 'Unable to reach call server right now'),
                }
              : prev
          );
          scheduleCallClose(3000);
        }
      }, 12_000);
    },
    [cleanupMediaAndRtc, scheduleCallClose, sendEvent]
  );

  const handleAcceptCall = useCallback(async () => {
    const current = callSessionRef.current;
    if (!current || current.phase !== 'incoming') return;
    unlockAudio();
    stopCallTones();

    const connectingSession: ActiveCallSession = {
      ...current,
      phase: 'connecting',
      statusMessage: txGlobal('جاري فتح الميكروفون...', 'Opening microphone...'),
    };
    callSessionRef.current = connectingSession;
    setCallSession(connectingSession);

    try {
      const acquired = await acquireCallMedia(current.callType, current.facingMode ?? 'user');
      if (callSessionRef.current?.callId !== current.callId) {
        for (const t of acquired.stream.getTracks()) t.stop();
        return;
      }
      localStreamRef.current = acquired.stream;
      setCallSession((prev) =>
        prev && prev.callId === current.callId
          ? {
              ...prev,
              localStream: acquired.stream,
              cameraOff: current.callType === 'video' && !acquired.videoAvailable,
              statusMessage: txGlobal('جاري ربط الاتصال...', 'Connecting call...'),
            }
          : prev
      );
      await ensureIceServersLoaded();
      if (callSessionRef.current?.callId !== current.callId) return;
      buildPeerConnection(current.callId, acquired.stream);
      const sent = sendEvent({ type: 'call:accept', callId: current.callId });
      if (!sent) {
        throw new Error('ws_accept_failed');
      }
    } catch {
      sendEvent({ type: 'call:reject', callId: current.callId, reason: 'declined' });
      cleanupMediaAndRtc();
      playCallEnded();
      setCallSession((prev) =>
        prev && prev.callId === current.callId
          ? {
              ...prev,
              phase: 'unavailable',
              statusMessage:
                current.callType === 'video'
                  ? txGlobal('يرجى السماح بالوصول إلى الميكروفون والكاميرا للرد', 'Please allow microphone and camera access to answer')
                  : txGlobal('يرجى السماح بالوصول إلى الميكروفون للرد', 'Please allow microphone access to answer'),
            }
          : prev
      );
      scheduleCallClose(3200);
    }
  }, [buildPeerConnection, cleanupMediaAndRtc, ensureIceServersLoaded, scheduleCallClose, sendEvent]);

  const handleRejectCall = useCallback(() => {
    const current = callSessionRef.current;
    if (!current) return;
    sendEvent({ type: 'call:reject', callId: current.callId, reason: 'declined' });
    cleanupMediaAndRtc();
    playCallEnded();
    setCallSession(null);
  }, [cleanupMediaAndRtc, sendEvent]);

  const handleEndCall = useCallback(() => {
    const current = callSessionRef.current;
    if (!current) return;
    sendEvent({ type: 'call:end', callId: current.callId });
    cleanupMediaAndRtc();
    playCallEnded();
    setCallSession((prev) =>
      prev && prev.callId === current.callId
        ? { ...prev, phase: 'ended', statusMessage: txGlobal('انتهت المكالمة', 'Call ended') }
        : prev
    );
    scheduleCallClose(1800);
  }, [cleanupMediaAndRtc, scheduleCallClose, sendEvent]);

  const handleToggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    setCallSession((prev) => {
      if (!prev) return prev;
      const nextMuted = !prev.muted;
      if (stream) {
        for (const t of stream.getAudioTracks()) {
          t.enabled = !nextMuted;
        }
      }
      sendEvent({
        type: 'call:media_state',
        callId: prev.callId,
        muted: nextMuted,
        cameraOff: prev.cameraOff,
      });
      return { ...prev, muted: nextMuted };
    });
  }, [sendEvent]);

  const handleToggleCamera = useCallback(() => {
    const stream = localStreamRef.current;
    setCallSession((prev) => {
      if (!prev) return prev;
      const nextOff = !prev.cameraOff;
      if (stream) {
        for (const t of stream.getVideoTracks()) {
          t.enabled = !nextOff;
        }
      }
      sendEvent({
        type: 'call:media_state',
        callId: prev.callId,
        muted: prev.muted,
        cameraOff: nextOff,
      });
      return { ...prev, cameraOff: nextOff };
    });
  }, [sendEvent]);

  const handleToggleSpeaker = useCallback(() => {
    setCallSession((prev) => (prev ? { ...prev, speakerOn: !prev.speakerOn } : prev));
  }, []);

  const handleSwitchCamera = useCallback(async () => {
    const current = callSessionRef.current;
    const oldStream = localStreamRef.current;
    if (!current || current.callType !== 'video' || !oldStream) return;
    const nextFacing: 'user' | 'environment' =
      current.facingMode === 'environment' ? 'user' : 'environment';
    try {
      const nextVideoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing } },
        audio: false,
      });
      const newTrack = nextVideoStream.getVideoTracks()[0];
      if (!newTrack) return;
      if (callSessionRef.current?.callId !== current.callId) {
        newTrack.stop();
        return;
      }

      const oldTrack = oldStream.getVideoTracks()[0];
      const pc = peerConnectionRef.current;
      if (pc) {
        const videoSender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newTrack);
        }
      }
      if (oldTrack) {
        oldStream.removeTrack(oldTrack);
        oldTrack.stop();
      }
      oldStream.addTrack(newTrack);
      newTrack.enabled = !current.cameraOff;
      if (callRecorderRef.current?.callId === current.callId) {
        callRecorderRef.current.recorder.updateStreams(oldStream, remoteStreamRef.current);
      }

      setCallSession((prev) =>
        prev && prev.callId === current.callId
          ? {
              ...prev,
              facingMode: nextFacing,
              localStream: new MediaStream(oldStream.getTracks()),
            }
          : prev
      );
    } catch {
      // Single-camera devices ignore switch gracefully
    }
  }, []);

  // Total unread count & document title badge
  const totalUnreadCount = useMemo(
    () => threads.reduce((acc, t) => acc + (t.unreadCount ?? computeUnreadCount(t.messages)), 0),
    [threads]
  );

  useEffect(() => {
    const baseTitle = txGlobal(
      'Salmy — رسائلك، بسرعة وببساطة',
      'Salmy — Your messages, fast and simple'
    );
    document.title = totalUnreadCount > 0 ? `(${totalUnreadCount}) ${baseTitle}` : baseTitle;
    return () => {
      document.title = baseTitle;
    };
  }, [totalUnreadCount, lang]);

  const pinnedSet = useMemo(() => new Set(pinnedThreadIds), [pinnedThreadIds]);
  const mutedSet = useMemo(() => new Set(mutedThreadIds), [mutedThreadIds]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = threads.filter((t) => {
      const unread = t.unreadCount ?? computeUnreadCount(t.messages);
      if (chatFilter === 'unread' && unread === 0) return false;
      if (!q) return true;
      const lastMsg = t.messages[t.messages.length - 1]?.text ?? '';
      return (
        t.name.toLowerCase().includes(q) ||
        t.subtitle.toLowerCase().includes(q) ||
        (t.peerNumioNumber ?? '').includes(q) ||
        (t.groupInviteCode ?? '').toLowerCase().includes(q) ||
        lastMsg.toLowerCase().includes(q)
      );
    });
    // Sort pinned chats to top while preserving relative recency within each group
    return [...list].sort((a, b) => {
      const aPinned = pinnedSet.has(a.id) ? 0 : 1;
      const bPinned = pinnedSet.has(b.id) ? 0 : 1;
      return aPinned - bPinned;
    });
  }, [threads, searchQuery, chatFilter, pinnedSet]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const scrollMessagesToBottom = useCallback((instant = false) => {
    const container = messagesContainerRef.current;
    if (!container) {
      messagesEndRef.current?.scrollIntoView({ behavior: instant ? 'auto' : 'smooth' });
      return;
    }
    if (instant) {
      container.scrollTop = container.scrollHeight;
    } else {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  // Track visualViewport so mobile soft keyboards shrink the space between the
  // top chat bar and the composer without scrolling the top bar off-screen.
  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const prevRootOverflow = root.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevRootOverscroll = root.style.overscrollBehavior;
    const prevBodyOverscroll = body.style.overscrollBehavior;

    root.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    root.style.overscrollBehavior = 'none';
    body.style.overscrollBehavior = 'none';

    const vv = window.visualViewport;
    let baselineHeight = window.innerHeight;
    let lastVvHeight = vv ? vv.height : window.innerHeight;
    let scrollTimer: number | null = null;

    const updateViewport = () => {
      const nextHeight = vv ? Math.round(vv.height) : window.innerHeight;
      const nextOffsetTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;

      // Update baseline when viewport grows (e.g. rotation or keyboard closed)
      if (nextHeight > baselineHeight) {
        baselineHeight = nextHeight;
      } else if (Math.abs(window.innerWidth - root.clientWidth) > 100) {
        baselineHeight = window.innerHeight;
      }

      const isMobileWidth = window.innerWidth < 1024;
      const shrunk = isMobileWidth && nextHeight < baselineHeight - 100;

      root.style.setProperty('--app-vv-height', `${nextHeight}px`);
      root.style.setProperty('--app-vv-top', `${nextOffsetTop}px`);
      setKeyboardOpen(shrunk);

      if (shrunk && (nextOffsetTop > 0 || window.scrollY > 0)) {
        window.scrollTo(0, 0);
      }

      // Whenever viewport height shrinks (keyboard opening), keep latest messages in view
      if (nextHeight < lastVvHeight - 40 && activeTab === 'chats' && activeThreadId) {
        window.requestAnimationFrame(() => scrollMessagesToBottom(true));
        if (scrollTimer !== null) window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => scrollMessagesToBottom(true), 120);
      }

      lastVvHeight = nextHeight;
    };

    const handleOrientation = () => {
      window.setTimeout(() => {
        baselineHeight = window.innerHeight;
        updateViewport();
      }, 200);
    };

    updateViewport();
    vv?.addEventListener('resize', updateViewport);
    vv?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', handleOrientation);

    return () => {
      if (scrollTimer !== null) window.clearTimeout(scrollTimer);
      vv?.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', handleOrientation);
      root.style.removeProperty('--app-vv-height');
      root.style.removeProperty('--app-vv-top');
      root.style.overflow = prevRootOverflow;
      body.style.overflow = prevBodyOverflow;
      root.style.overscrollBehavior = prevRootOverscroll;
      body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, [activeTab, activeThreadId, scrollMessagesToBottom]);

  useEffect(() => {
    if (activeTab === 'chats' && activeThread) {
      const raf = window.requestAnimationFrame(() => scrollMessagesToBottom(false));
      return () => window.cancelAnimationFrame(raf);
    }
  }, [activeTab, activeThread?.id, activeThread?.messages.length, scrollMessagesToBottom]);

  useEffect(() => {
    return () => {
      for (const ctrl of uploadControllersRef.current.values()) {
        ctrl.abort();
      }
      uploadControllersRef.current.clear();
      for (const stored of uploadItemsRef.current.values()) {
        if (stored.item.previewUrl) URL.revokeObjectURL(stored.item.previewUrl);
      }
      uploadItemsRef.current.clear();
    };
  }, []);

  const handleComposerFocus = useCallback(() => {
    if (window.innerWidth >= 1024) return;
    window.scrollTo(0, 0);
    scrollMessagesToBottom(true);
    window.setTimeout(() => {
      window.scrollTo(0, 0);
      scrollMessagesToBottom(true);
    }, 180);
    window.setTimeout(() => {
      window.scrollTo(0, 0);
      scrollMessagesToBottom(true);
    }, 360);
  }, [scrollMessagesToBottom]);

  const copyText = async (text: string, onDone: (state: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      window.setTimeout(() => onDone(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts.
    }
  };

  const handleSelectThread = (thread: ApiThread) => {
    const firstUnread = thread.messages.find((m) => m.sender === 'them' && !m.read);
    setUnreadDividerMsgId(firstUnread?.id ?? null);
    setActiveThreadId(thread.id);
    setMobileThreadOpen(true);
    setSendError('');
    setCopiedPeerNumber(false);
    if ((thread.unreadCount ?? 0) > 0 || firstUnread) {
      sendReadForThread(thread.id);
    }
  };

  const handleDirectSaveNamedContact = async (numioNumber: string) => {
    if (addingContact) return;
    setAddingContact(true);
    setContactsError('');
    setSendError('');
    try {
      const created = await addContact(token, { numioNumber });
      setContacts((prev) => {
        const withoutDup = prev.filter((c) => c.numioNumber !== created.numioNumber);
        return [created, ...withoutDup];
      });
      void loadThreads(activeThreadId ?? undefined, true);
      showActionToast(
        tx(
          `تم حفظ «${created.nickname}» في جهات الاتصال`,
          `Saved "${created.nickname}" to contacts`
        )
      );
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : tx('تعذر حفظ الحساب.', 'Could not save account.'));
    } finally {
      setAddingContact(false);
    }
  };

  const handleOpenSaveContactModal = (
    numioNumber: string,
    suggestedName?: string,
    isNamedAccount = false
  ) => {
    if (isNamedAccount) {
      void handleDirectSaveNamedContact(numioNumber);
      return;
    }
    setNewContactNumber(numioNumber);
    const cleanSuggested =
      suggestedName && suggestedName !== numioNumber ? suggestedName : '';
    setNewContactName(cleanSuggested);
    setAddContactError('');
    setQrScannedNote(false);
    setLockContactNumber(true);
    setLockContactName(false);
    setMatchedNamedAccount(null);
    setAddContactOpen(true);
  };

  const handleMarkAllRead = async () => {
    setThreads((prev) =>
      prev.map((t) => ({
        ...t,
        unreadCount: 0,
        messages: t.messages.map((m) => (m.sender === 'them' ? { ...m, read: true } : m)),
      }))
    );
    setUnreadDividerMsgId(null);
    await markAllThreadsRead(token).catch(() => {});
  };

  const appendMessageToThread = (targetId: string, saved: ApiMessage) => {
    setThreads((prev) => {
      const updated = prev.map((t) => {
        if (t.id !== targetId) return t;
        if (t.messages.some((m) => m.id === saved.id)) return t;
        return { ...t, messages: [...t.messages, saved] };
      });
      const idx = updated.findIndex((t) => t.id === targetId);
      if (idx > 0) {
        const [moved] = updated.splice(idx, 1);
        updated.unshift(moved);
      }
      return updated;
    });
  };

  const handleTypingActivity = useCallback(
    (hasText: boolean) => {
      const peerId = activeThread?.peerUserId;
      const isBlocked = Boolean(
        activeThread?.peerNumioNumber &&
          blockedUsers.some((b) => b.numioNumber === activeThread.peerNumioNumber)
      );
      if (
        !peerId ||
        isBlocked ||
        peerId === user.id ||
        !hasText
      ) {
        stopTypingForPeer();
        return;
      }
      const now = Date.now();
      if (typingSentForPeerRef.current !== peerId || now - lastTypingSentAtRef.current > 2000) {
        typingSentForPeerRef.current = peerId;
        lastTypingSentAtRef.current = now;
        sendRealtimeEventRef.current({ type: 'typing:start', peerUserId: peerId });
      }
      if (typingStopTimerRef.current !== null) {
        window.clearTimeout(typingStopTimerRef.current);
      }
      typingStopTimerRef.current = window.setTimeout(() => {
        stopTypingForPeer();
      }, 2800);
    },
    [
      activeThread?.peerUserId,
      activeThread?.peerNumioNumber,
      blockedUsers,
      user.id,
      stopTypingForPeer,
    ]
  );

  const handleSendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || !activeThread) return;

      const targetId = activeThread.id;
      const isGroupTarget = Boolean(activeThread.isGroup);
      const tempId = `pending-${crypto.randomUUID()}`;
      const nowIso = new Date().toISOString();
      const timeLabel = (() => {
        try {
          return new Date().toLocaleTimeString(lang === 'en' ? 'en-US' : 'ar-EG', {
            hour: '2-digit',
            minute: '2-digit',
          });
        } catch {
          return '';
        }
      })();
      const optimisticMsg: ApiMessage = {
        id: tempId,
        sender: 'me',
        text,
        time: timeLabel,
        read: false,
        createdAt: nowIso,
        pending: true,
        ...(isGroupTarget
          ? {
              senderUserId: user.id,
              senderNumioNumber: user.numioNumber,
              senderName: user.displayName || user.numioNumber,
              senderIsVerified: Boolean(user.isVerified),
            }
          : {}),
      };

      stopTypingForPeer();
      setSendError('');
      setUnreadDividerMsgId(null);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === targetId ? { ...t, messages: [...t.messages, optimisticMsg] } : t
        )
      );

      try {
        const saved: ApiMessage = await sendThreadMessage(token, targetId, text);
        setThreads((prev) =>
          prev.map((t) => {
            if (t.id !== targetId) return t;
            if (t.messages.some((m) => m.id === saved.id)) {
              return { ...t, messages: t.messages.filter((m) => m.id !== tempId) };
            }
            const idx = t.messages.findIndex((m) => m.id === tempId);
            if (idx === -1) return { ...t, messages: [...t.messages, saved] };
            const nextMessages = [...t.messages];
            nextMessages[idx] = saved;
            return { ...t, messages: nextMessages };
          })
        );
        playMessageSent();
      } catch (err) {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === targetId ? { ...t, messages: t.messages.filter((m) => m.id !== tempId) } : t
          )
        );
        setSendError(err instanceof ApiError ? err.message : tx('تعذر إرسال الرسالة.', 'Could not send message.'));
        throw err;
      }
    },
    [activeThread, lang, stopTypingForPeer, token, tx, user.displayName, user.id, user.isVerified, user.numioNumber]
  );

  const readOutgoingBlobAsBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error(txGlobal('تعذر قراءة الملف.', 'Could not read file.')));
      reader.readAsDataURL(blob);
    });

  const formatLocalTimeShort = (): string => {
    try {
      return new Date().toLocaleTimeString(lang === 'en' ? 'en-US' : 'ar-EG', {
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  const updateOptimisticMessage = useCallback(
    (threadId: string, tempId: string, updater: (msg: ApiMessage) => ApiMessage) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== threadId) return t;
          const idx = t.messages.findIndex((m) => m.id === tempId);
          if (idx === -1) return t;
          const nextMessages = [...t.messages];
          nextMessages[idx] = updater(nextMessages[idx]);
          return { ...t, messages: nextMessages };
        })
      );
    },
    []
  );

  const replaceOptimisticWithSaved = useCallback(
    (threadId: string, tempId: string, saved: ApiMessage) => {
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== threadId) return t;
          // If realtime already delivered the saved message, just drop the temp placeholder
          const alreadyExists = t.messages.some((m) => m.id === saved.id);
          if (alreadyExists) {
            return { ...t, messages: t.messages.filter((m) => m.id !== tempId) };
          }
          const idx = t.messages.findIndex((m) => m.id === tempId);
          if (idx === -1) {
            return { ...t, messages: [...t.messages, saved] };
          }
          const nextMessages = [...t.messages];
          nextMessages[idx] = saved;
          return { ...t, messages: nextMessages };
        })
      );
    },
    []
  );

  const startSingleAttachmentUpload = useCallback(
    (targetId: string, tempId: string, item: OutgoingAttachmentItem) => {
      const controller = new AbortController();
      uploadControllersRef.current.set(tempId, controller);
      uploadItemsRef.current.set(tempId, { threadId: targetId, item });

      updateOptimisticMessage(targetId, tempId, (m) => ({
        ...m,
        uploadState: 'uploading',
        uploadProgress: 5,
        uploadError: undefined,
      }));

      void (async () => {
        try {
          const dataBase64 = await readOutgoingBlobAsBase64(item.file);
          if (controller.signal.aborted) return;

          updateOptimisticMessage(targetId, tempId, (m) => ({
            ...m,
            uploadProgress: Math.max(m.uploadProgress ?? 5, 14),
          }));

          const saved = await uploadThreadAttachment(
            token,
            targetId,
            {
              kind: item.kind,
              fileName: item.fileName,
              mimeType: item.mimeType,
              dataBase64,
              caption: item.caption,
              durationSec: item.durationSec,
              viewOnce: item.viewOnce,
            },
            {
              signal: controller.signal,
              onProgress: (pct) => {
                updateOptimisticMessage(targetId, tempId, (m) => ({
                  ...m,
                  uploadState: 'uploading',
                  uploadProgress: Math.max(14, pct),
                }));
              },
            }
          );

          uploadControllersRef.current.delete(tempId);
          uploadItemsRef.current.delete(tempId);
          replaceOptimisticWithSaved(targetId, tempId, saved);
          if (item.previewUrl) {
            window.setTimeout(() => URL.revokeObjectURL(item.previewUrl!), 1500);
          }
          playMessageSent();
        } catch (err) {
          uploadControllersRef.current.delete(tempId);
          if (controller.signal.aborted) {
            return;
          }
          const message =
            err instanceof ApiError
              ? err.message
              : txGlobal('تعذر إرسال المرفق.', 'Could not send attachment.');
          updateOptimisticMessage(targetId, tempId, (m) => ({
            ...m,
            uploadState: 'error',
            uploadError: message,
          }));
        }
      })();
    },
    [token, replaceOptimisticWithSaved, updateOptimisticMessage]
  );

  const handleCancelOptimisticUpload = useCallback((threadId: string, tempId: string) => {
    const ctrl = uploadControllersRef.current.get(tempId);
    if (ctrl) {
      ctrl.abort();
      uploadControllersRef.current.delete(tempId);
    }
    const stored = uploadItemsRef.current.get(tempId);
    if (stored?.item.previewUrl) {
      URL.revokeObjectURL(stored.item.previewUrl);
    }
    uploadItemsRef.current.delete(tempId);
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId ? { ...t, messages: t.messages.filter((m) => m.id !== tempId) } : t
      )
    );
  }, []);

  const handleRetryOptimisticUpload = useCallback(
    (tempId: string) => {
      const stored = uploadItemsRef.current.get(tempId);
      if (!stored) return;
      startSingleAttachmentUpload(stored.threadId, tempId, stored.item);
    },
    [startSingleAttachmentUpload]
  );

  const handleSendAttachments = useCallback(
    (items: OutgoingAttachmentItem[]) => {
      if (!activeThread || items.length === 0) return;
      const targetId = activeThread.id;
      setSendError('');
      setUnreadDividerMsgId(null);

      const nowTime = formatLocalTimeShort();
      const optimisticEntries = items.map((item) => {
        const tempId = `local-upload-${item.id}`;
        const optimisticMsg: ApiMessage = {
          id: tempId,
          sender: 'me',
          text: item.caption ?? '',
          time: nowTime,
          read: false,
          createdAt: new Date().toISOString(),
          attachment: {
            id: tempId,
            kind: item.kind,
            name: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.file.size,
            durationSec: item.durationSec ?? null,
            url: item.previewUrl ?? '',
            isViewOnce: Boolean(item.viewOnce),
            viewOnceOpened: false,
          },
          uploadState: 'uploading',
          uploadProgress: 5,
          localPreviewUrl: item.previewUrl,
        };
        return { tempId, item, optimisticMsg };
      });

      // Immediately insert all optimistic attachments into the active chat stream & promote thread
      setThreads((prev) => {
        const idx = prev.findIndex((t) => t.id === targetId);
        if (idx === -1) return prev;
        const target = prev[idx];
        const updatedThread: ApiThread = {
          ...target,
          messages: [...target.messages, ...optimisticEntries.map((e) => e.optimisticMsg)],
        };
        const next = [...prev];
        next.splice(idx, 1);
        next.unshift(updatedThread);
        return next;
      });

      window.requestAnimationFrame(() => scrollMessagesToBottom(true));

      // Upload each attachment with live byte-level progress
      for (const entry of optimisticEntries) {
        startSingleAttachmentUpload(targetId, entry.tempId, entry.item);
      }
    },
    [activeThread, lang, scrollMessagesToBottom, startSingleAttachmentUpload]
  );

  const openAddContactModal = () => {
    setAddContactError('');
    setQrScannedNote(false);
    setLockContactNumber(false);
    setLockContactName(false);
    setMatchedNamedAccount(null);
    setAddContactOpen(true);
  };

  const closeAddContactModal = () => {
    setAddContactOpen(false);
    setAddContactError('');
    setQrScannedNote(false);
    setLockContactNumber(false);
    setLockContactName(false);
    setMatchedNamedAccount(null);
  };

  const handleQrScanned = (scannedNumber: string) => {
    setNewContactNumber(scannedNumber);
    setQrScannerOpen(false);
    setAddContactError('');
    setQrScannedNote(true);
    setLockContactNumber(true);
    setLockContactName(false);
    setMatchedNamedAccount(null);
    setAddContactOpen(true);
  };

  // Detect official named accounts while typing a number or exact official name in Add Contact modal
  useEffect(() => {
    if (!addContactOpen) return;
    const raw = newContactNumber.trim();
    const digitsOnly = toEnglishDigits(raw).replace(/\D/g, '');
    const isCompleteNum = /^\d{1,20}$/.test(digitsOnly) && /^[\d\s]+$/.test(raw);
    const isNameCandidate = raw.length >= 2 && !/^[\d\s]+$/.test(raw);
    if (!isCompleteNum && !isNameCandidate) {
      setMatchedNamedAccount(null);
      setLockContactName(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      lookupContact(token, isCompleteNum ? digitsOnly : raw)
        .then((res) => {
          if (cancelled) return;
          if (res.isNamedAccount && res.numioNumber && res.officialName) {
            setMatchedNamedAccount({
              numioNumber: res.numioNumber,
              officialName: res.officialName,
              isVerified: Boolean(res.isVerified),
            });
            setLockContactName(true);
          } else {
            setMatchedNamedAccount(null);
            setLockContactName(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMatchedNamedAccount(null);
            setLockContactName(false);
          }
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addContactOpen, newContactNumber, token]);

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingContact) return;
    const rawInput = newContactNumber.trim();
    const cleanNum = toEnglishDigits(rawInput).replace(/\D/g, '');
    const isCompleteNumber = /^\d{1,20}$/.test(cleanNum) && /^[\d\s]+$/.test(rawInput);

    if (!isCompleteNumber && rawInput.length < 2) {
      setAddContactError(
        tx(
          'أدخل رقم Salmy (أرقام 0-9) أو اسم الحساب الرسمي.',
          'Enter a Salmy number (digits 0-9) or official account name.'
        )
      );
      return;
    }

    setAddContactError('');
    setContactsError('');
    setAddingContact(true);
    try {
      const payload = matchedNamedAccount
        ? { numioNumber: matchedNamedAccount.numioNumber }
        : isCompleteNumber
          ? {
              numioNumber: cleanNum,
              nickname: lockContactName ? undefined : newContactName.trim() || undefined,
            }
          : {
              identifier: rawInput,
            };
      const created = await addContact(token, payload);
      setContacts((prev) => {
        const withoutDup = prev.filter((c) => c.numioNumber !== created.numioNumber);
        return [created, ...withoutDup];
      });
      setThreads((prev) =>
        prev.map((t) =>
          !t.isGroup && t.peerNumioNumber === created.numioNumber
            ? {
                ...t,
                name: created.nickname,
                initials: created.nickname.trim().slice(0, 1) || t.initials,
              }
            : t
        )
      );
      setNewContactNumber('');
      setNewContactName('');
      setQrScannedNote(false);
      setLockContactNumber(false);
      setLockContactName(false);
      setMatchedNamedAccount(null);
      setAddContactOpen(false);
      showActionToast(
        created.isNamedAccount
          ? tx(
              `تم حفظ «${created.nickname}» في جهات الاتصال`,
              `Saved "${created.nickname}" to contacts`
            )
          : tx('تم حفظ جهة الاتصال', 'Contact saved')
      );
      void loadThreads(activeThreadId ?? undefined, true);
    } catch (err) {
      setAddContactError(
        err instanceof ApiError ? err.message : tx('تعذر إضافة جهة الاتصال.', 'Could not add contact.')
      );
    } finally {
      setAddingContact(false);
    }
  };

  const handleDeleteContact = async (contactId: string) => {
    setContactsError('');
    const prevContacts = contacts;
    setContacts((prev) => prev.filter((c) => c.id !== contactId));
    setDeleteContactTarget(null);
    try {
      await deleteContact(token, contactId);
      void loadThreads(activeThreadId ?? undefined, true);
    } catch (err) {
      setContacts(prevContacts);
      setContactsError(
        err instanceof ApiError ? err.message : tx('تعذر حذف جهة الاتصال.', 'Could not delete contact.')
      );
    }
  };

  const handleConfirmDeleteThread = async () => {
    if (!deleteThreadTarget || deletingThread) return;
    const targetId = deleteThreadTarget.id;
    const prevThreads = threads;
    const prevActiveId = activeThreadId;
    setDeletingThread(true);
    setSendError('');
    setDeleteThreadTarget(null);
    setMobileThreadOpen(false);
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== targetId);
      setActiveThreadId((curr) => (curr === targetId ? next[0]?.id ?? null : curr));
      return next;
    });
    try {
      await deleteThread(token, targetId);
    } catch (err) {
      setThreads(prevThreads);
      setActiveThreadId(prevActiveId);
      setSendError(
        err instanceof ApiError ? err.message : tx('تعذر حذف المحادثة.', 'Could not delete chat.')
      );
    } finally {
      setDeletingThread(false);
    }
  };

  const handleExecuteDeleteMessage = async (scope: 'me' | 'everyone') => {
    if (!deleteMsgTarget || deletingMsg) return;
    const { threadId, message } = deleteMsgTarget;
    const prevThreads = threads;
    setDeletingMsg(true);
    setSendError('');
    setDeleteMsgTarget(null);
    setSelectedMsgActionsId(null);
    handleRealtimeMessageDeleted({ threadId, messageId: message.id, mode: scope });
    try {
      await deleteMessage(token, threadId, message.id, scope);
    } catch (err) {
      setThreads(prevThreads);
      setSendError(
        err instanceof ApiError ? err.message : tx('تعذر حذف الرسالة.', 'Could not delete message.')
      );
    } finally {
      setDeletingMsg(false);
    }
  };

  const showActionToast = useCallback((text: string) => {
    setActionToast(text);
    if (actionToastTimerRef.current !== null) {
      window.clearTimeout(actionToastTimerRef.current);
    }
    actionToastTimerRef.current = window.setTimeout(() => {
      setActionToast(null);
      actionToastTimerRef.current = null;
    }, 2200);
  }, []);

  const handleClearCallHistory = useCallback(async () => {
    await clearCallHistory(token);
    setCallHistory([]);
    setCallsError('');
    showActionToast(txGlobal('تم مسح سجل المكالمات بالكامل', 'Call log cleared'));
  }, [token, showActionToast]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (actionToastTimerRef.current !== null) {
        window.clearTimeout(actionToastTimerRef.current);
      }
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
      if (threadLongPressTimerRef.current !== null) {
        window.clearTimeout(threadLongPressTimerRef.current);
      }
    };
  }, []);

  const cancelThreadLongPress = useCallback(() => {
    if (threadLongPressTimerRef.current !== null) {
      window.clearTimeout(threadLongPressTimerRef.current);
      threadLongPressTimerRef.current = null;
    }
    threadLongPressStartRef.current = null;
  }, []);

  const handleThreadPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    thread: ApiThread
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelThreadLongPress();
    threadLongPressTriggeredRef.current = false;
    threadLongPressStartRef.current = { x: e.clientX, y: e.clientY };

    threadLongPressTimerRef.current = window.setTimeout(() => {
      threadLongPressTimerRef.current = null;
      threadLongPressStartRef.current = null;
      threadLongPressTriggeredRef.current = true;
      try {
        navigator.vibrate?.(12);
      } catch {
        // Ignore unsupported vibration API.
      }
      setThreadMenuTarget(thread);
    }, 450);
  };

  const handleThreadPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = threadLongPressStartRef.current;
    if (!start) return;
    const dx = Math.abs(e.clientX - start.x);
    const dy = Math.abs(e.clientY - start.y);
    if (dx > 10 || dy > 10) {
      cancelThreadLongPress();
    }
  };

  const handleThreadContextMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    thread: ApiThread
  ) => {
    e.preventDefault();
    cancelThreadLongPress();
    setThreadMenuTarget(thread);
  };

  const handleTogglePinThreadTop = (thread: ApiThread) => {
    const exists = pinnedThreadIds.includes(thread.id);
    const next = exists
      ? pinnedThreadIds.filter((id) => id !== thread.id)
      : [thread.id, ...pinnedThreadIds];
    setPinnedThreadIds(next);
    try {
      localStorage.setItem(pinnedStorageKey, JSON.stringify(next));
    } catch {
      // Ignore storage quota issues.
    }
    showActionToast(
      exists
        ? tx('تم إلغاء تثبيت المحادثة', 'Chat unpinned')
        : tx('تم تثبيت المحادثة بالأعلى', 'Chat pinned to top')
    );
    setThreadMenuTarget(null);
  };

  const handleToggleMuteThread = (thread: ApiThread) => {
    const exists = mutedThreadIds.includes(thread.id);
    const next = exists
      ? mutedThreadIds.filter((id) => id !== thread.id)
      : [...mutedThreadIds, thread.id];
    setMutedThreadIds(next);
    try {
      localStorage.setItem(mutedStorageKey, JSON.stringify(next));
    } catch {
      // Ignore storage quota issues.
    }
    showActionToast(
      exists
        ? tx('تم تفعيل إشعارات المحادثة', 'Chat notifications unmuted')
        : tx('تم كتم إشعارات المحادثة', 'Chat notifications muted')
    );
    setThreadMenuTarget(null);
  };

  const handleToggleReadThreadFromMenu = async (thread: ApiThread) => {
    setThreadMenuTarget(null);
    const unread = thread.unreadCount ?? computeUnreadCount(thread.messages);
    if (unread > 0) {
      sendReadForThread(thread.id);
      showActionToast(tx('تم تمييز المحادثة كمقروءة', 'Marked as read'));
      return;
    }
    try {
      const res = await markThreadUnread(token, thread.id);
      setThreads((prev) =>
        prev.map((t) => {
          if (t.id !== thread.id) return t;
          const lastIncomingIdx = [...t.messages].reverse().findIndex((m) => m.sender === 'them');
          const actualIdx = lastIncomingIdx >= 0 ? t.messages.length - 1 - lastIncomingIdx : -1;
          return {
            ...t,
            unreadCount: res.unreadCount,
            messages:
              actualIdx >= 0
                ? t.messages.map((m, i) => (i === actualIdx ? { ...m, read: false } : m))
                : t.messages,
          };
        })
      );
      showActionToast(tx('تم تمييز المحادثة كغير مقروءة', 'Marked as unread'));
    } catch (err) {
      setSendError(
        err instanceof ApiError ? err.message : tx('تعذر تحديث حالة القراءة.', 'Could not update read status.')
      );
    }
  };

  const handleToggleBlockFromThreadMenu = (thread: ApiThread) => {
    const num = thread.peerNumioNumber;
    if (!num) return;
    setThreadMenuTarget(null);
    if (blockedUsers.some((b) => b.numioNumber === num)) {
      void handleUnblockNumber(num)
        .then(() => showActionToast(tx('تم إلغاء حظر المستخدم', 'User unblocked')))
        .catch((err) =>
          setSendError(
            err instanceof ApiError ? err.message : tx('تعذر إلغاء حظر المستخدم.', 'Could not unblock user.')
          )
        );
      return;
    }
    setBlockConfirmTarget({ numioNumber: num, label: thread.name });
  };

  const handleMsgPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    threadId: string,
    message: ApiMessage
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;

    cancelLongPress();
    longPressTriggeredRef.current = false;
    longPressStartRef.current = { x: e.clientX, y: e.clientY };

    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressStartRef.current = null;
      longPressTriggeredRef.current = true;
      try {
        navigator.vibrate?.(12);
      } catch {
        // Ignore unsupported vibration API.
      }
      setSelectedMsgActionsId(null);
      setContextMenuTarget({ threadId, message });
    }, 450);
  };

  const handleMsgPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = longPressStartRef.current;
    if (!start) return;
    const dx = Math.abs(e.clientX - start.x);
    const dy = Math.abs(e.clientY - start.y);
    if (dx > 10 || dy > 10) {
      cancelLongPress();
    }
  };

  const handleMsgContextMenu = (
    e: React.MouseEvent<HTMLDivElement>,
    threadId: string,
    message: ApiMessage
  ) => {
    e.preventDefault();
    cancelLongPress();
    setSelectedMsgActionsId(null);
    setContextMenuTarget({ threadId, message });
  };

  const handleCopyMessageText = async (msg: ApiMessage) => {
    const text = msg.text?.trim();
    if (!text) return;
    setContextMenuTarget(null);
    try {
      await navigator.clipboard.writeText(msg.text);
      showActionToast(tx('تم نسخ الرسالة', 'Message copied'));
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = msg.text;
        textarea.setAttribute('readonly', 'true');
        textarea.className = 'fixed -left-[9999px] top-0 opacity-0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();
        showActionToast(
          copied ? tx('تم نسخ الرسالة', 'Message copied') : tx('تعذر نسخ الرسالة', 'Could not copy message')
        );
      } catch {
        showActionToast(tx('تعذر نسخ الرسالة', 'Could not copy message'));
      }
    }
  };

  const handleSaveMessage = async (msg: ApiMessage) => {
    if (savingMsg || msg.deletedForAll) return;
    if (msg.attachment?.isViewOnce) {
      showActionToast(tx('لا يمكن حفظ مرفق العرض لمرة واحدة', 'View-once media cannot be saved'));
      return;
    }
    if (msg.attachment) {
      setSavingMsg(true);
      try {
        const blob = await fetchAttachmentBlob(token, msg.attachment.url);
        triggerBlobDownload(blob, msg.attachment.name);
        setContextMenuTarget(null);
        showActionToast(tx('تم حفظ المرفق', 'Attachment saved'));
      } catch {
        showActionToast(tx('تعذر حفظ المرفق', 'Could not save attachment'));
      } finally {
        setSavingMsg(false);
      }
      return;
    }
    const text = msg.text?.trim();
    if (text) {
      const safeStamp = (msg.createdAt ?? new Date().toISOString())
        .replace(/[:.]/g, '-')
        .slice(0, 19);
      const blob = new Blob([msg.text], { type: 'text/plain;charset=utf-8' });
      triggerBlobDownload(blob, `numio-message-${safeStamp}.txt`);
      setContextMenuTarget(null);
      showActionToast(tx('تم حفظ الرسالة', 'Message saved'));
    }
  };

  const handleTogglePinMessage = async (
    threadId: string,
    messageId: string | null,
    showFeedback = false
  ) => {
    if (pinBusy) return;
    setPinBusy(true);
    setSendError('');
    try {
      const res = await pinThreadMessage(token, threadId, messageId);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId ? { ...t, pinnedMessageId: res.pinnedMessageId } : t
        )
      );
      setSelectedMsgActionsId(null);
      setContextMenuTarget(null);
      if (showFeedback) {
        showActionToast(
          res.pinnedMessageId
            ? tx('تم تثبيت الرسالة', 'Message pinned')
            : tx('تم إلغاء تثبيت الرسالة', 'Message unpinned')
        );
      }
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : tx('تعذر تثبيت الرسالة.', 'Could not pin message.'));
    } finally {
      setPinBusy(false);
    }
  };

  const handleBlockNumber = async (numioNumber: string, label?: string) => {
    const block = await blockUser(token, numioNumber, label);
    setBlockedUsers((prev) => {
      const filtered = prev.filter((b) => b.numioNumber !== block.numioNumber);
      return [block, ...filtered];
    });
  };

  const handleUnblockNumber = async (numioNumber: string) => {
    await unblockUser(token, numioNumber);
    setBlockedUsers((prev) => prev.filter((b) => b.numioNumber !== numioNumber));
  };

  const scrollToMessage = (messageId: string) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedMsgId(messageId);
    window.setTimeout(() => {
      setHighlightedMsgId((curr) => (curr === messageId ? null : curr));
    }, 1800);
  };

  const handleMessageContact = async (contactId: string) => {
    setOpeningChatId(contactId);
    setContactsError('');
    try {
      const threadId = await startChatWithContact(token, contactId);
      await loadThreads(threadId, true);
      setActiveTab('chats');
      setMobileThreadOpen(true);
      sendReadForThread(threadId);
    } catch (err) {
      setContactsError(err instanceof ApiError ? err.message : tx('تعذر فتح المحادثة.', 'Could not open chat.'));
    } finally {
      setOpeningChatId(null);
    }
  };

  const handleDialpadSaveContact = async (
    numioNumber: string,
    nickname?: string
  ): Promise<ApiContact> => {
    const created = await addContact(token, {
      numioNumber,
      nickname: nickname?.trim() || undefined,
    });
    setContacts((prev) => {
      const withoutDup = prev.filter((c) => c.numioNumber !== created.numioNumber);
      return [created, ...withoutDup];
    });
    void loadThreads(activeThreadId ?? undefined, true);
    showActionToast(tx('تم حفظ جهة الاتصال', 'Contact saved'));
    return created;
  };

  const handleDialpadDirectMessage = async (numioNumber: string) => {
    const resolved = await startOrResolveDirectThread(token, numioNumber, true);
    if (!resolved.threadId) {
      throw new ApiError(tx('تعذر فتح المحادثة مع هذا الرقم.', 'Could not open chat with this number.'), 500);
    }
    setDialpadOpen(false);
    await loadThreads(resolved.threadId, true);
    setActiveTab('chats');
    setMobileThreadOpen(true);
    sendReadForThread(resolved.threadId);
  };

  const handleDialpadCall = async (numioNumber: string) => {
    const resolved = await startOrResolveDirectThread(token, numioNumber, false);
    if (!resolved.registered || !resolved.peerUserId) {
      throw new ApiError(tx('هذا الرقم غير مسجل في Salmy بعد.', 'This number is not registered on Salmy yet.'), 404);
    }
    if (resolved.blockedByMe) {
      throw new ApiError(
        tx(
          'لا يمكنك الاتصال لأن هذا الرقم محظور. قم بإلغاء الحظر أولاً.',
          'You cannot call this blocked number. Unblock it first.'
        ),
        403
      );
    }
    if (resolved.blockedByPeer) {
      throw new ApiError(tx('لا يمكن الاتصال بهذا الرقم حالياً.', 'Cannot call this number right now.'), 403);
    }
    const initials =
      resolved.nickname === resolved.numioNumber
        ? 'N'
        : resolved.nickname.trim().slice(0, 1).toUpperCase() || 'N';
    setDialpadOpen(false);
    void startCall('audio', {
      threadId: resolved.threadId ?? undefined,
      peerUserId: resolved.peerUserId,
      name: resolved.nickname,
      number: resolved.numioNumber,
      initials,
    });
  };

  const handleOpenChatFromCall = useCallback(
    async (entry: ApiCallLogItem) => {
      const targetThread = threads.find(
        (t) =>
          (entry.threadId && t.id === entry.threadId) ||
          (entry.peerNumioNumber && t.peerNumioNumber === entry.peerNumioNumber) ||
          (entry.peerUserId && t.peerUserId === entry.peerUserId)
      );
      if (targetThread) {
        setActiveTab('chats');
        setActiveThreadId(targetThread.id);
        setMobileThreadOpen(true);
        sendReadForThread(targetThread.id);
        return;
      }
      if (entry.threadId) {
        await loadThreads(entry.threadId, true);
        setActiveTab('chats');
        setMobileThreadOpen(true);
        sendReadForThread(entry.threadId);
        return;
      }
      setActiveTab('chats');
    },
    [loadThreads, sendReadForThread, threads]
  );

  const tabTitle =
    activeTab === 'chats'
      ? tx('الدردشات', 'Chats')
      : activeTab === 'calls'
        ? tx('المكالمات', 'Calls')
        : activeTab === 'feed'
          ? tx('المستجدات', 'Feed')
          : activeTab === 'contacts'
            ? tx('جهات إتصالي', 'Contacts')
            : tx('حسابي', 'My account');

  const hideBottomBarOnMobileThread = activeTab === 'chats' && mobileThreadOpen;
  const activePeerOnline = Boolean(
    activeThread?.peerUserId && effectiveOnlineUserIds.has(activeThread.peerUserId)
  );
  const activePeerTyping = Boolean(
    activeThread?.peerUserId && effectiveTypingUserIds.has(activeThread.peerUserId)
  );
  const handlePreviewImage = useCallback((src: string, name: string) => {
    setPreviewImage({ src, name });
  }, []);
  const handleOpenViewOnce = useCallback((att: ApiAttachment) => {
    setViewOnceTarget(att);
  }, []);
  useEffect(() => {
    if (!activePeerTyping || activeTab !== 'chats') return;
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 180) {
      const raf = window.requestAnimationFrame(() => scrollMessagesToBottom(false));
      return () => window.cancelAnimationFrame(raf);
    }
  }, [activePeerTyping, activeTab, scrollMessagesToBottom]);
  const activePeerLastSeenText =
    !activePeerOnline && activeThread?.peerUserId
      ? formatLastSeen(effectiveLastSeenMap[activeThread.peerUserId], presenceNowMs, lang)
      : null;
  const activePeerTypingBypass: 'vip1' | 'vip2' | null =
    activeThread?.peerUserId && activePeerTyping
      ? (typingBypassMap[activeThread.peerUserId] ?? null)
      : null;
  const activePeerStatusBypass: 'vip1' | 'vip2' | null = activeThread?.peerUserId
    ? activePeerTyping
      ? activePeerTypingBypass
      : activePeerOnline
        ? (onlineBypassMap[activeThread.peerUserId] ?? null)
        : activePeerLastSeenText
          ? (lastSeenBypassMap[activeThread.peerUserId] ?? null)
          : null
    : null;
  const renderVipBypassTag = (source: 'vip1' | 'vip2' | null) =>
    source ? (
      <span
        dir="ltr"
        title={
          source === 'vip1'
            ? tx('تم تعطيل المعاملة بالمثل بسبب vip1', 'Reciprocity disabled by vip1')
            : tx('عرض الحالة الفعلية رغم الخصوصية بسبب vip2', 'Actual status shown via vip2')
        }
        className={`inline-flex shrink-0 items-center rounded px-1 py-px text-[9.5px] font-bold leading-none ring-1 ring-inset ${
          source === 'vip2'
            ? 'bg-[#FEF3C7] text-[#92400E] ring-[#D97706]/40 dark:bg-[#F59E0B]/15 dark:text-[#FCD34D] dark:ring-[#F59E0B]/35'
            : 'bg-[#FFF7ED] text-[#C2410C] ring-[#FB923C]/40 dark:bg-[#F97316]/15 dark:text-[#FDBA74] dark:ring-[#F97316]/35'
        }`}
      >
        {source}
      </span>
    ) : null;
  const blockedNumbersSet = useMemo(
    () => new Set(blockedUsers.map((b) => b.numioNumber)),
    [blockedUsers]
  );
  const contactsNumbersSet = useMemo(
    () => new Set(contacts.map((c) => c.numioNumber)),
    [contacts]
  );
  const activePeerBlocked = Boolean(
    activeThread?.peerNumioNumber && blockedNumbersSet.has(activeThread.peerNumioNumber)
  );
  const activePeerIsUnsaved = Boolean(
    activeThread?.peerNumioNumber &&
      activeThread.peerNumioNumber !== user.numioNumber &&
      !contactsNumbersSet.has(activeThread.peerNumioNumber)
  );
  const activePinnedMessage = useMemo(() => {
    if (!activeThread?.pinnedMessageId) return null;
    return (
      activeThread.messages.find(
        (m) => m.id === activeThread.pinnedMessageId && !m.deletedForAll
      ) ?? null
    );
  }, [activeThread]);

  return (
    <div className="fixed inset-x-0 top-[var(--app-vv-top,0px)] flex h-[var(--app-vv-height,100dvh)] w-full flex-col overflow-hidden overscroll-none bg-[#F6F8FB] text-[#0D1117]">
      {/* Shown strictly when entered via the Admin Dashboard Login Portal */}
      {onExitPortal && (
        <div className="relative z-50 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#1E3A8A] bg-[#0B1221] px-3 py-1.5 text-[12px] text-white sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-2 w-2 shrink-0 rounded-full bg-[#3B82F6]" aria-hidden="true" />
            <span className="truncate font-medium text-white/90">
              {tx('عرض عبر بوابة الدخول:', 'Viewing via Login Portal:')}{' '}
              <span className="font-id font-semibold text-[#93C5FD]" dir="ltr">
                {user.numioNumber}
              </span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSecurityNotesOpen(true)}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/20 bg-white/10 px-2.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-white/18"
            >
              <ShieldAlert className="h-3.5 w-3.5 text-[#93C5FD]" aria-hidden="true" />
              <span>{tx('الملاحظات الأمنية', 'Security Notes')}</span>
            </button>
            <button
              type="button"
              onClick={onExitPortal}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D63ED] px-3 text-[11.5px] font-semibold text-white transition-colors hover:bg-[#1652C9]"
            >
              <ArrowRight className="h-3.5 w-3.5 ltr:rotate-180" aria-hidden="true" />
              <span>{tx('العودة إلى لوحة التحكم', 'Return to Admin Dashboard')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Redesigned Salmy Top Command Bar */}
      <header
        className={`relative shrink-0 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md dark:border-white/10 dark:bg-[#0A0F1C]/95 ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
      >
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-l from-transparent via-[#1D63ED]/60 to-transparent"
          aria-hidden="true"
        />
        <div className="flex h-12 w-full items-center justify-between gap-3 px-3 sm:px-5 lg:gap-6 lg:px-6">
          {/* Zone 1: Brand wordmark + quiet active section context */}
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setActiveTab('chats');
                setMobileThreadOpen(false);
              }}
              aria-label={tx('العودة إلى الدردشات', 'Back to chats')}
              className="shrink-0 whitespace-nowrap rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D63ED]"
            >
              <NumioLogo size="sm" variant="dark" />
            </button>
            <span
              aria-hidden="true"
              className="hidden h-3.5 w-px bg-[#DCE0E7] dark:bg-white/15 sm:block"
            />
            <h1 className="hidden truncate whitespace-nowrap text-[12.5px] font-semibold text-[#475569] dark:text-[#CBD5E1] sm:block">
              {tabTitle}
            </h1>
          </div>

          {/* Zone 2: Contextual search bar for Chats & Contacts */}
          {(activeTab === 'chats' || activeTab === 'contacts') && (
            <div className="relative min-w-0 flex-1 sm:max-w-[340px] lg:max-w-[420px]">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B] dark:text-[#94A3B8]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={activeTab === 'chats' ? searchQuery : contactsSearch}
                onChange={(e) =>
                  activeTab === 'chats'
                    ? setSearchQuery(e.target.value)
                    : setContactsSearch(e.target.value)
                }
                placeholder={
                  activeTab === 'chats'
                    ? tx('ابحث بالاسم أو الرقم...', 'Search by name or number...')
                    : tx('ابحث بالاسم أو رقم Salmy...', 'Search by name or Salmy number...')
                }
                aria-label={
                  activeTab === 'chats'
                    ? tx('ابحث في الدردشات', 'Search chats')
                    : tx('ابحث في جهات إتصالك', 'Search your contacts')
                }
                className="h-8 w-full rounded-lg border border-[#DCE0E7] bg-[#F4F5F7] pe-8 ps-8 text-[12.5px] text-[#080B12] placeholder:text-[#7A8699] transition-colors focus:border-[#080B12] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/15 dark:border-white/12 dark:bg-white/[0.06] dark:text-white dark:placeholder:text-[#94A3B8] dark:focus:border-[#60A5FA]/60 dark:focus:bg-white/[0.1]"
              />
              {(activeTab === 'chats' ? searchQuery : contactsSearch) && (
                <button
                  type="button"
                  onClick={() =>
                    activeTab === 'chats' ? setSearchQuery('') : setContactsSearch('')
                  }
                  aria-label={tx('مسح البحث', 'Clear search')}
                  className="absolute end-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[#64748B] hover:bg-[#E2E6EC] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Zone 3: Click-to-copy identity */}
          <div className="hidden shrink-0 items-center md:flex">
            <button
              type="button"
              onClick={() => void copyText(user.numioNumber, setCopiedHeaderNum)}
              title={tx('نسخ رقم Salmy', 'Copy Salmy number')}
              aria-label={tx(`نسخ رقم Salmy ${user.numioNumber}`, `Copy Salmy number ${user.numioNumber}`)}
              className="font-id inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[11.5px] font-medium tracking-[0.04em] text-[#475569] transition-colors hover:bg-[#F1F5F9] hover:text-[#0D1117] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED] dark:text-[#CBD5E1] dark:hover:bg-white/[0.06] dark:hover:text-white"
              dir="ltr"
            >
              {copiedHeaderNum ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-[#10B981]" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" aria-hidden="true" />
              )}
              <span>
                <span className="text-[#1D63ED] dark:text-[#60A5FA]">
                  {user.numioNumber.slice(0, 3)}
                </span>{' '}
                <span>
                  {user.numioNumber.slice(3, 7)} {user.numioNumber.slice(7)}
                </span>
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Optional Site-Wide Admin Notice */}
      {siteConfig?.siteNotice && !dismissedNotice && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#DCE6FA] bg-[#EFF4FF] px-4 py-1.5 text-[12px] font-medium text-[#1D4ED8] sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{siteConfig.siteNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setDismissedNotice(true)}
            aria-label={tx('إخفاء الإعلان', 'Dismiss notice')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#1D4ED8] hover:bg-[#DCE9FF]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Main Workspace */}
      <main
        className={`w-full min-h-0 flex-1 overflow-hidden ${hideBottomBarOnMobileThread ? 'pb-0' : 'pb-12'}`}
      >
        {/* CHATS TAB — Compact 2/3-Column Split */}
        {activeTab === 'chats' && (
          <div
            className={`grid h-full w-full grid-cols-1 bg-white ${
              showThreadInfo && activeThread
                ? 'lg:grid-cols-[300px_1fr] xl:grid-cols-[312px_1fr_268px]'
                : 'lg:grid-cols-[300px_1fr] xl:grid-cols-[312px_1fr]'
            }`}
          >
            {/* Column 1: Conversations List */}
            <aside
              className={`flex h-full min-h-0 flex-col border-e border-[#E5E9F0] bg-white ${
                mobileThreadOpen ? 'hidden lg:flex' : 'flex'
              }`}
              aria-label={tx('قائمة الدردشات', 'Chat list')}
            >
              {justSignedUp && (
                <div className="mx-2.5 mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#1E2738] bg-[#080B12] px-3 py-2.5 text-[11.5px] text-white">
                  <div className="min-w-0">
                    <p className="text-white/60">{tx('تم إنشاء رقمك', 'Your number is ready')}</p>
                    <p
                      className="font-id font-medium tracking-[0.05em] text-[#60A5FA]"
                      dir="ltr"
                    >
                      {user.numioNumber}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void copyText(user.numioNumber, setCopiedWelcome)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/16 bg-white/[0.06] px-2 text-[11px] font-medium text-white hover:bg-white/[0.12]"
                    >
                      {copiedWelcome ? (
                        <Check className="h-3 w-3 text-[#60A5FA]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{copiedWelcome ? tx('نُسخ', 'Copied') : tx('نسخ', 'Copy')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onDismissWelcome}
                      aria-label={tx('إخفاء', 'Dismiss')}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-white/60 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {/* Compact Filter Bar (search lives in top bar) */}
              <div className="border-b border-[#DCE0E7] px-2.5 py-0">
                {/* All / Unread underline tabs + Mark all read */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => setChatFilter('all')}
                      className={`relative -mb-px whitespace-nowrap border-b-2 py-2 text-[12px] transition-colors ${
                        chatFilter === 'all'
                          ? 'border-[#1D63ED] font-semibold text-[#080B12]'
                          : 'border-transparent font-medium text-[#64748B] hover:text-[#080B12]'
                      }`}
                    >
                      {tx('الكل', 'All')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChatFilter('unread')}
                      className={`relative -mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 py-2 text-[12px] transition-colors ${
                        chatFilter === 'unread'
                          ? 'border-[#1D63ED] font-semibold text-[#080B12]'
                          : 'border-transparent font-medium text-[#64748B] hover:text-[#080B12]'
                      }`}
                    >
                      <span>{tx('غير مقروءة', 'Unread')}</span>
                      {totalUnreadCount > 0 && (
                        <span className="font-id inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#1D63ED] px-1 text-[10px] font-semibold text-white">
                          {totalUnreadCount}
                        </span>
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {totalUnreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleMarkAllRead()}
                        className="whitespace-nowrap py-2 text-[11.5px] font-medium text-[#1D63ED] hover:underline"
                      >
                        {tx('قراءة الكل', 'Mark all read')}
                      </button>
                    )}
                  </div>
                </div>

                {/* Group Actions Row: Join Group + Create Group */}
                <div className="grid grid-cols-2 gap-1.5 border-t border-[#ECEFF4] py-2">
                  <button
                    type="button"
                    onClick={() => setJoinGroupOpen(true)}
                    className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE6FA] bg-[#EFF4FF] px-2.5 text-[11.5px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#DCE9FF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED]"
                  >
                    <QrCode className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{tx('انضمام إلى مجموعة', 'Join group')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateGroupOpen(true)}
                    className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#DCE2EA] bg-white px-2.5 text-[11.5px] font-semibold text-[#0D1117] transition-colors hover:bg-[#F5F7FA] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D63ED]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{tx('إنشاء مجموعة', 'Create group')}</span>
                  </button>
                </div>
              </div>

              {threadsError && (
                <div
                  className="mx-2 mt-2 flex items-center justify-between gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] font-medium text-[#DC2626]"
                  role="alert"
                >
                  <span className="min-w-0 flex-1 leading-snug">{threadsError}</span>
                  <button
                    type="button"
                    onClick={() => void loadThreads()}
                    disabled={loadingThreads}
                    className="shrink-0 rounded-lg border border-[#FCA5A5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#B91C1C] transition-colors hover:bg-[#FEE2E2] disabled:opacity-50"
                  >
                    {loadingThreads ? tx('جاري...', 'Loading...') : tx('إعادة المحاولة', 'Retry')}
                  </button>
                </div>
              )}

              <div className="flex-1 space-y-0.5 overflow-y-auto p-1.5">
                {loadingThreads && threads.length === 0 ? (
                  <p className="px-4 py-10 text-center text-[12.5px] text-[#64748B]">
                    {tx('جاري تحميل الدردشات...', 'Loading chats...')}
                  </p>
                ) : filteredThreads.length === 0 ? (
                  <div className="px-4 py-12 text-center">
                    <p className="text-[13px] font-semibold text-[#0D1117]">
                      {chatFilter === 'unread'
                        ? tx('كل الرسائل مقروءة', 'All caught up')
                        : tx('لا توجد محادثات', 'No chats yet')}
                    </p>
                    <p className="mt-1 text-[12px] text-[#64748B]">
                      {chatFilter === 'unread'
                        ? tx('لا توجد لديك رسائل غير مقروءة حالياً.', 'You have no unread messages right now.')
                        : tx('أضف رقم جهة اتصال لبدء محادثة جديدة.', 'Add a contact number to start a new chat.')}
                    </p>
                    {chatFilter === 'unread' ? (
                      <button
                        type="button"
                        onClick={() => setChatFilter('all')}
                        className="mt-3 inline-flex h-8 items-center justify-center rounded-lg bg-[#EFF4FF] px-3 text-[12px] font-medium text-[#1D63ED] hover:bg-[#DFEAFE]"
                      >
                        {tx('عرض الكل', 'Show all')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActiveTab('contacts')}
                        className="mt-3 inline-flex h-8 items-center justify-center rounded-lg bg-[#EFF4FF] px-3 text-[12px] font-medium text-[#1D63ED] hover:bg-[#DFEAFE]"
                      >
                        {tx('إضافة جهة اتصال', 'Add contact')}
                      </button>
                    )}
                  </div>
                ) : (
                  filteredThreads.map((thread) => {
                    const lastMsg = thread.messages[thread.messages.length - 1];
                    const selected = thread.id === activeThreadId;
                    const unread = thread.unreadCount ?? computeUnreadCount(thread.messages);
                    const isOnline = Boolean(
                      thread.peerUserId && effectiveOnlineUserIds.has(thread.peerUserId)
                    );
                    const isTyping = Boolean(
                      thread.peerUserId && effectiveTypingUserIds.has(thread.peerUserId)
                    );
                    const isPinnedTop = pinnedSet.has(thread.id);
                    const isMutedThread = mutedSet.has(thread.id);
                    return (
                      <button
                        key={thread.id}
                        type="button"
                        onPointerDown={(e) => handleThreadPointerDown(e, thread)}
                        onPointerMove={handleThreadPointerMove}
                        onPointerUp={cancelThreadLongPress}
                        onPointerCancel={cancelThreadLongPress}
                        onPointerLeave={cancelThreadLongPress}
                        onContextMenu={(e) => handleThreadContextMenu(e, thread)}
                        onClickCapture={(e) => {
                          if (threadLongPressTriggeredRef.current) {
                            threadLongPressTriggeredRef.current = false;
                            e.preventDefault();
                            e.stopPropagation();
                          }
                        }}
                        onClick={() => handleSelectThread(thread)}
                        className={`flex w-full select-none [-webkit-touch-callout:none] items-center gap-3 rounded-xl px-2.5 py-2.5 text-start transition-all duration-150 ${
                          selected
                            ? 'bg-[#EFF4FF] shadow-[inset_0_0_0_1px_rgba(29,99,237,0.12)]'
                            : isPinnedTop
                              ? 'bg-[#FAFBFD] hover:bg-[#F3F6FB]'
                              : 'hover:bg-[#F5F7FA]'
                        }`}
                      >
                        <Avatar
                          token={token}
                          src={thread.avatarUrl ?? thread.avatar}
                          alt={thread.name}
                          initials={thread.initials}
                          sizeClass="h-9 w-9"
                          online={isOnline}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p
                              className={`flex min-w-0 items-center gap-1 text-[13px] ${
                                unread > 0
                                  ? 'font-bold text-[#0D1117]'
                                  : 'font-semibold text-[#0D1117]'
                              } ${
                                thread.peerNumioNumber && thread.name === thread.peerNumioNumber
                                  ? 'tabular-nums'
                                  : ''
                              }`}
                              dir={
                                thread.peerNumioNumber && thread.name === thread.peerNumioNumber
                                  ? 'ltr'
                                  : undefined
                              }
                            >
                              {thread.isGroup && (
                                <Users
                                  className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]"
                                  aria-label={tx('مجموعة', 'Group')}
                                />
                              )}
                              <span className="truncate">{thread.name}</span>
                              {thread.isVerified && <VerifiedBadge size="xs" />}
                              {isMutedThread && (
                                <BellOff
                                  className="h-3 w-3 shrink-0 text-[#94A3B8]"
                                  aria-label={tx('الإشعارات مكتومة', 'Notifications muted')}
                                />
                              )}
                            </p>
                            <div className="flex shrink-0 items-center gap-1">
                              {isPinnedTop && (
                                <Pin
                                  className="h-3 w-3 text-[#1D63ED]"
                                  aria-label={tx('محادثة مثبتة', 'Pinned chat')}
                                />
                              )}
                              {lastMsg && (
                                <span
                                  className={`text-[10.5px] tabular-nums ${
                                    unread > 0 ? 'font-semibold text-[#1D63ED]' : 'text-[#7A8699]'
                                  }`}
                                >
                                  {lastMsg.time}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p
                              className={`flex min-w-0 items-center gap-1 truncate text-[12px] ${
                                isTyping
                                  ? 'font-medium text-[#1D63ED]'
                                  : unread > 0
                                    ? 'font-medium text-[#1E293B]'
                                    : 'text-[#64748B]'
                              }`}
                            >
                              {isTyping ? (
                                <span className="inline-flex min-w-0 items-center gap-1">
                                  <span className="truncate">{tx('يكتب الآن...', 'Typing...')}</span>
                                  {renderVipBypassTag(
                                    thread.peerUserId
                                      ? (typingBypassMap[thread.peerUserId] ?? null)
                                      : null
                                  )}
                                </span>
                              ) : (
                                <>
                                  {lastMsg?.sender === 'me' &&
                                    (lastMsg.read ? (
                                      <CheckCheck
                                        className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]"
                                        aria-label={tx('مقروءة', 'Read')}
                                      />
                                    ) : (
                                      <Check
                                        className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]"
                                        aria-label={tx('تم الإرسال', 'Sent')}
                                      />
                                    ))}
                                  <span className="truncate">
                                    {lastMsg
                                      ? lastMsg.text ||
                                        (lastMsg.attachment
                                          ? getAttachmentPreviewLabel(lastMsg.attachment)
                                          : '')
                                      : thread.subtitle}
                                  </span>
                                </>
                              )}
                            </p>

                            {unread > 0 && (
                              <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#1D63ED] px-1 text-[10px] font-bold text-white tabular-nums">
                                {unread}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Column 2: Active Conversation */}
            <section
              className={`numio-chat-canvas flex h-full min-h-0 flex-col ${
                mobileThreadOpen ? 'flex' : 'hidden lg:flex'
              }`}
              aria-label={tx('المحادثة النشطة', 'Active chat')}
            >
              {activeThread ? (
                <>
                  {/* Conversation Top Bar with unified surface */}
                  <div
                    className={`numio-unified-bar flex shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-4 ${
                      keyboardOpen ? 'h-11 sm:h-12' : 'h-12'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setMobileThreadOpen(false)}
                        aria-label={tx('العودة إلى الدردشات', 'Back to chats')}
                        className="inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-xl text-[#0D1117] hover:bg-[#F1F5F9] lg:hidden"
                      >
                        <ArrowRight
                          className={`h-4 w-4 ${isEn ? 'rotate-180' : ''}`}
                          aria-hidden="true"
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (activeThread.isGroup) {
                            setGroupInfoId(activeThread.id);
                          }
                        }}
                        className={`flex min-w-0 items-center gap-2.5 text-start ${
                          activeThread.isGroup ? 'rounded-xl px-1.5 py-1 hover:bg-[#F1F5F9]' : ''
                        }`}
                      >
                        <Avatar
                          token={token}
                          src={activeThread.avatarUrl ?? activeThread.avatar}
                          alt={activeThread.name}
                          initials={activeThread.initials}
                          sizeClass="h-8 w-8"
                          online={!activeThread.isGroup && activePeerOnline}
                        />

                        <div className="min-w-0">
                          <p
                            className={`flex min-w-0 items-center gap-1 text-[14px] font-semibold leading-tight text-[#0D1117] ${
                              activeThread.peerNumioNumber &&
                              activeThread.name === activeThread.peerNumioNumber
                                ? 'tabular-nums'
                                : ''
                            }`}
                            dir={
                              activeThread.peerNumioNumber &&
                              activeThread.name === activeThread.peerNumioNumber
                                ? 'ltr'
                                : undefined
                            }
                          >
                            {activeThread.isGroup && (
                              <Users className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
                            )}
                            <span className="truncate">{activeThread.name}</span>
                            {activeThread.isVerified && <VerifiedBadge size="xs" />}
                          </p>
                          {activeThread.isGroup ? (
                            <p className="mt-0.5 truncate text-[11px] leading-tight text-[#64748B]">
                              {activeThread.memberCount ?? 1}{' '}
                              {(activeThread.memberCount ?? 1) === 1
                                ? tx('عضو', 'member')
                                : tx('أعضاء', 'members')}
                              {activeThread.myGroupRole === 'owner'
                                ? tx(' · أنت المشرف الأساسي', ' · Owner')
                                : activeThread.myGroupRole === 'admin'
                                  ? tx(' · أنت مشرف', ' · Admin')
                                  : ''}
                            </p>
                          ) : (
                            !activePeerBlocked &&
                            (activePeerTyping || activePeerOnline || activePeerLastSeenText) && (
                              <p
                                className={`mt-0.5 flex items-center gap-1 truncate text-[11px] leading-tight ${
                                  activePeerTyping
                                    ? 'font-medium text-[#1D63ED]'
                                    : activePeerOnline
                                      ? 'font-medium text-[#059669]'
                                      : 'text-[#64748B] tabular-nums'
                                }`}
                              >
                                {activePeerTyping ? (
                                  <>
                                    <span>{tx('يكتب الآن', 'Typing')}</span>
                                    <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                                      <span className="h-1 w-1 animate-bounce rounded-full bg-[#1D63ED]" />
                                      <span className="h-1 w-1 animate-bounce rounded-full bg-[#1D63ED] [animation-delay:120ms]" />
                                      <span className="h-1 w-1 animate-bounce rounded-full bg-[#1D63ED] [animation-delay:240ms]" />
                                    </span>
                                  </>
                                ) : activePeerOnline ? (
                                  <span>{tx('متصل الآن', 'Online')}</span>
                                ) : (
                                  <span>{activePeerLastSeenText}</span>
                                )}
                                {renderVipBypassTag(activePeerStatusBypass)}
                              </p>
                            )
                          )}
                        </div>
                      </button>
                    </div>

                    {/* Top chat bar actions: Group Info/QR for groups, Voice/Video Call for 1-to-1 */}
                    <div className="flex shrink-0 items-center gap-1.5">
                      {activeThread.isGroup ? (
                        <button
                          type="button"
                          onClick={() => setGroupInfoId(activeThread.id)}
                          aria-label={tx('إدارة المجموعة ورمز QR', 'Manage group & QR code')}
                          title={tx('إدارة المجموعة ورمز QR', 'Manage group & QR code')}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#EFF4FF] px-3 text-[12px] font-semibold text-[#1D63ED] transition-all duration-150 hover:bg-[#DCE9FF] active:scale-95"
                        >
                          <QrCode className="h-4 w-4" aria-hidden="true" />
                          <span className="hidden sm:inline">{tx('المجموعة و QR', 'Group & QR')}</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void startCall('audio', {
                                threadId: activeThread.id,
                                peerUserId: activeThread.peerUserId,
                                name: activeThread.name,
                                number: activeThread.peerNumioNumber ?? null,
                                avatar: activeThread.avatar,
                                initials: activeThread.initials,
                              })
                            }
                            aria-label={tx('مكالمة صوتية', 'Voice call')}
                            title={tx('مكالمة صوتية', 'Voice call')}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED] transition-all duration-150 hover:bg-[#DCE9FF] active:scale-95"
                          >
                            <Phone className="h-[17px] w-[17px]" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              void startCall('video', {
                                threadId: activeThread.id,
                                peerUserId: activeThread.peerUserId,
                                name: activeThread.name,
                                number: activeThread.peerNumioNumber ?? null,
                                avatar: activeThread.avatar,
                                initials: activeThread.initials,
                              })
                            }
                            aria-label={tx('مكالمة فيديو', 'Video call')}
                            title={tx('مكالمة فيديو', 'Video call')}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF4FF] text-[#1D63ED] transition-all duration-150 hover:bg-[#DCE9FF] active:scale-95"
                          >
                            <Video className="h-[18px] w-[18px]" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Save to Contacts Banner for unsaved senders */}
                  {activePeerIsUnsaved &&
                    !activePeerBlocked &&
                    activeThread.peerNumioNumber &&
                    activeThread.messages.some((m) => m.sender === 'them') && (
                      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E5E9F0] bg-[#FAFBFD] px-3.5 py-2 sm:px-4">
                        <p className="min-w-0 truncate text-[12px] text-[#475569]">
                          {activeThread.isNamedAccount
                            ? tx(
                                `حساب بالاسم غير محفوظ: ${activeThread.name}`,
                                `Unsaved named account: ${activeThread.name}`
                              )
                            : tx(
                                'رسالة من رقم غير مسجل في جهات اتصالك',
                                'Message from a number not in your contacts'
                              )}
                        </p>
                        <button
                          type="button"
                          disabled={addingContact}
                          onClick={() =>
                            handleOpenSaveContactModal(
                              activeThread.peerNumioNumber!,
                              activeThread.name,
                              Boolean(activeThread.isNamedAccount)
                            )
                          }
                          className="inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-lg bg-[#1D63ED] px-3 text-[12px] font-semibold text-white transition-colors hover:bg-[#1652C9] disabled:opacity-60"
                        >
                          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {activeThread.isNamedAccount
                              ? addingContact
                                ? tx('جاري الحفظ...', 'Saving...')
                                : tx('حفظ', 'Save')
                              : tx('حفظ إلى جهات الاتصال', 'Save contact')}
                          </span>
                        </button>
                      </div>
                    )}

                  {/* Single Pinned Message Bar */}
                  {activePinnedMessage && (
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DCE6FA] bg-[#F4F8FF] px-3 py-1.5 sm:px-4">
                      <button
                        type="button"
                        onClick={() => scrollToMessage(activePinnedMessage.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-start"
                      >
                        <Pin className="h-3.5 w-3.5 shrink-0 text-[#1D63ED]" aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-[10.5px] font-semibold leading-tight text-[#1D63ED]">
                            {tx('رسالة مثبتة', 'Pinned message')}
                          </p>
                          <p className="truncate text-[12px] text-[#1E293B]">
                            {activePinnedMessage.text ||
                              (activePinnedMessage.attachment
                                ? getAttachmentPreviewLabel(activePinnedMessage.attachment)
                                : tx('رسالة', 'Message'))}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTogglePinMessage(activeThread.id, null)}
                        aria-label={tx('إلغاء تثبيت الرسالة', 'Unpin message')}
                        title={tx('إلغاء التثبيت', 'Unpin')}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#E0ECFF] hover:text-[#0D1117]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  {/* Messages Stream */}
                  <div
                    ref={messagesContainerRef}
                    className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 sm:px-6 lg:px-8 ${
                      keyboardOpen ? 'py-2.5 sm:py-4' : 'py-4'
                    }`}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedMsgActionsId(null);
                    }}
                  >
                    <div className="flex w-full flex-col gap-1.5">
                      {activeThread.messages.length === 0 ? (
                        <p className="my-14 text-center text-[13px] text-[#64748B]">
                          {tx('ابدأ المحادثة بكتابة أول رسالة بالأسفل.', 'Start the conversation by sending a message below.')}
                        </p>
                      ) : (
                        activeThread.messages.map((msg) => {
                          const isMe = msg.sender === 'me';
                          const showUnreadBar = msg.id === unreadDividerMsgId;
                          const isPinned = activeThread.pinnedMessageId === msg.id;
                          const isHighlighted = highlightedMsgId === msg.id;
                          const showActions = selectedMsgActionsId === msg.id;
                          const isDeleted = Boolean(msg.deletedForAll);
                          const callMeta = !isDeleted ? msg.callMeta ?? null : null;

                          if (msg.isSystem) {
                            return (
                              <div key={msg.id} id={`msg-${msg.id}`} className="my-1.5 flex justify-center">
                                <span className="max-w-[90%] rounded-full border border-[#E2E8F0] bg-white/90 px-3.5 py-1 text-center text-[11.5px] font-medium text-[#525D6A] shadow-[0_1px_2px_rgba(13,17,23,0.03)]">
                                  {msg.text}
                                </span>
                              </div>
                            );
                          }

                          if (callMeta) {
                            const isMissedCall =
                              callMeta.direction === 'incoming' &&
                              (callMeta.status === 'missed' ||
                                callMeta.status === 'busy' ||
                                callMeta.status === 'cancelled');
                            const isDeclinedCall = callMeta.status === 'declined';
                            const isVideoCall = callMeta.callType === 'video';
                            const CallDirIcon = isMissedCall
                              ? PhoneMissed
                              : isDeclinedCall
                                ? PhoneOff
                                : callMeta.direction === 'outgoing'
                                  ? PhoneOutgoing
                                  : PhoneIncoming;
                            const callStatusTitle =
                              callMeta.status === 'completed'
                                ? isVideoCall
                                  ? tx('مكالمة فيديو', 'Video call')
                                  : tx('مكالمة صوتية', 'Voice call')
                                : callMeta.status === 'missed'
                                  ? callMeta.direction === 'incoming'
                                    ? isVideoCall
                                      ? tx('مكالمة فيديو فائتة', 'Missed video call')
                                      : tx('مكالمة صوتية فائتة', 'Missed voice call')
                                    : tx('لم يتم الرد', 'No answer')
                                  : callMeta.status === 'declined'
                                    ? callMeta.direction === 'incoming'
                                      ? tx('مكالمة مرفوضة', 'Declined call')
                                      : tx('تم رفض المكالمة', 'Call declined')
                                    : callMeta.status === 'busy'
                                      ? tx('الخط مشغول', 'Line busy')
                                      : callMeta.direction === 'outgoing'
                                        ? tx('مكالمة ملغاة', 'Cancelled call')
                                        : isVideoCall
                                          ? tx('مكالمة فيديو فائتة', 'Missed video call')
                                          : tx('مكالمة صوتية فائتة', 'Missed voice call');
                            const callSubtext =
                              callMeta.status === 'completed'
                                ? `${formatInlineCallDuration(callMeta.durationSec)} · ${msg.time}`
                                : msg.time;
                            const callAccentClass = isMissedCall || isDeclinedCall
                              ? 'border-[#FECACA] bg-[#FEF2F2]/90'
                              : isMe
                                ? 'border-[#DCE6FA] bg-[#F5F8FF]'
                                : 'border-[#E5E9F0] bg-white';
                            const callIconBoxClass = isMissedCall || isDeclinedCall
                              ? 'bg-[#FEE2E2] text-[#DC2626]'
                              : callMeta.status === 'completed'
                                ? 'bg-[#ECFDF5] text-[#059669]'
                                : 'bg-[#EFF4FF] text-[#1D63ED]';

                            return (
                              <div
                                key={msg.id}
                                id={`msg-${msg.id}`}
                                className={`flex w-full flex-col rounded-xl transition-colors duration-300 ${
                                  isHighlighted ? 'bg-[#1D63ED]/10 px-2 py-1' : ''
                                }`}
                              >
                                {showUnreadBar && (
                                  <div className="my-2.5 flex items-center gap-3 text-[11px] font-medium text-[#1D63ED]">
                                    <span className="h-px flex-1 bg-[#DCE6FA]" aria-hidden="true" />
                                    <span>{tx('رسائل غير مقروءة', 'Unread messages')}</span>
                                    <span className="h-px flex-1 bg-[#DCE6FA]" aria-hidden="true" />
                                  </div>
                                )}
                                <div className="my-1 flex justify-center">
                                  <div
                                    className={`flex w-full max-w-[300px] items-center gap-2.5 rounded-2xl border px-3 py-2 shadow-[0_1px_2px_rgba(13,17,23,0.03)] ${callAccentClass}`}
                                  >
                                    <span
                                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${callIconBoxClass}`}
                                    >
                                      <CallDirIcon className="h-[18px] w-[18px]" aria-hidden="true" />
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <p
                                        className={`truncate text-[12.5px] font-semibold ${
                                          isMissedCall || isDeclinedCall
                                            ? 'text-[#DC2626]'
                                            : 'text-[#0D1117]'
                                        }`}
                                      >
                                        {callStatusTitle}
                                      </p>
                                      <p className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                                        {callSubtext}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={activePeerBlocked || !activeThread.peerUserId}
                                      onClick={() =>
                                        void startCall(callMeta.callType, {
                                          threadId: activeThread.id,
                                          peerUserId: activeThread.peerUserId,
                                          name: activeThread.name,
                                          number: activeThread.peerNumioNumber ?? null,
                                          avatar: activeThread.avatar,
                                          initials: activeThread.initials,
                                        })
                                      }
                                      aria-label={
                                        isVideoCall
                                          ? tx('معاودة مكالمة فيديو', 'Call back (video)')
                                          : tx('معاودة مكالمة صوتية', 'Call back (voice)')
                                      }
                                      title={
                                        activePeerBlocked
                                          ? tx('هذا الرقم محظور', 'This number is blocked')
                                          : isVideoCall
                                            ? tx('معاودة مكالمة فيديو', 'Call back (video)')
                                            : tx('معاودة مكالمة صوتية', 'Call back (voice)')
                                      }
                                      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition ${
                                        activePeerBlocked || !activeThread.peerUserId
                                          ? 'cursor-not-allowed text-[#CBD5E1]'
                                          : isMissedCall || isDeclinedCall
                                            ? 'bg-white text-[#DC2626] ring-1 ring-[#FECACA] hover:bg-[#FEE2E2]'
                                            : 'bg-white text-[#1D63ED] ring-1 ring-[#DCE6FA] hover:bg-[#EFF4FF]'
                                      }`}
                                    >
                                      {isVideoCall ? (
                                        <Video className="h-4 w-4" aria-hidden="true" />
                                      ) : (
                                        <Phone className="h-4 w-4" aria-hidden="true" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={msg.id}
                              id={`msg-${msg.id}`}
                              className={`flex w-full flex-col rounded-xl transition-colors duration-300 ${
                                isHighlighted ? 'bg-[#1D63ED]/10 px-2 py-1' : ''
                              }`}
                            >
                              {showUnreadBar && (
                                <div className="my-2.5 flex items-center gap-3 text-[11px] font-medium text-[#1D63ED]">
                                  <span className="h-px flex-1 bg-[#DCE6FA]" aria-hidden="true" />
                                  <span>{tx('رسائل غير مقروءة', 'Unread messages')}</span>
                                  <span className="h-px flex-1 bg-[#DCE6FA]" aria-hidden="true" />
                                </div>
                              )}
                              <div
                                className={`group animate-msg-enter flex max-w-[min(84%,560px)] flex-col ${
                                  isMe ? 'self-start items-start' : 'self-end items-end'
                                }`}
                              >
                                <div
                                  className={`flex items-center gap-1.5 ${
                                    isMe ? 'flex-row' : 'flex-row-reverse'
                                  }`}
                                >
                                  <div
                                    onPointerDown={(e) =>
                                      handleMsgPointerDown(e, activeThread.id, msg)
                                    }
                                    onPointerMove={handleMsgPointerMove}
                                    onPointerUp={cancelLongPress}
                                    onPointerCancel={cancelLongPress}
                                    onPointerLeave={cancelLongPress}
                                    onContextMenu={(e) =>
                                      handleMsgContextMenu(e, activeThread.id, msg)
                                    }
                                    onClickCapture={(e) => {
                                      if (longPressTriggeredRef.current) {
                                        longPressTriggeredRef.current = false;
                                        e.preventDefault();
                                        e.stopPropagation();
                                      }
                                    }}
                                    onClick={() =>
                                      setSelectedMsgActionsId((curr) =>
                                        curr === msg.id ? null : msg.id
                                      )
                                    }
                                    className={`cursor-pointer select-none sm:select-text [-webkit-touch-callout:none] rounded-2xl text-[13.5px] leading-[1.6] transition-transform active:scale-[0.985] ${
                                      isDeleted
                                        ? 'border border-dashed border-[#CBD5E1] bg-white/80 px-3.5 py-2 italic text-[#64748B]'
                                        : msg.attachment &&
                                            !msg.attachment.isViewOnce &&
                                            (msg.attachment.kind === 'image' || msg.attachment.kind === 'video') &&
                                            !msg.text
                                          ? 'overflow-hidden p-1'
                                          : 'px-4 py-2.5'
                                    } ${
                                      isDeleted
                                        ? ''
                                        : isMe
                                          ? 'numio-bubble-out rounded-se-sm text-white'
                                          : 'numio-bubble-in rounded-ss-sm border border-[#E5E9F0] bg-white text-[#0D1117]'
                                    }`}
                                  >
                                    {isDeleted ? (
                                      <span className="inline-flex items-center gap-1.5 text-[12px]">
                                        <Ban className="h-3 w-3 shrink-0" aria-hidden="true" />
                                        <span>{tx('تم حذف هذه الرسالة', 'This message was deleted')}</span>
                                      </span>
                                    ) : (
                                      <>
                                        {activeThread.isGroup && !isMe && (msg.senderName || msg.senderNumioNumber) && (
                                          <p className="mb-1 flex items-center gap-1 text-[11px] font-bold text-[#1D63ED]">
                                            <span className="truncate">
                                              {msg.senderName || msg.senderNumioNumber}
                                            </span>
                                            {msg.senderIsVerified && <VerifiedBadge size="xs" />}
                                          </p>
                                        )}
                                        {msg.attachment && (
                                          <MessageAttachmentView
                                            token={token}
                                            attachment={msg.attachment}
                                            isMe={isMe}
                                            onPreviewImage={handlePreviewImage}
                                            onOpenViewOnce={handleOpenViewOnce}
                                            uploadState={msg.uploadState}
                                            uploadProgress={msg.uploadProgress}
                                            localPreviewUrl={msg.localPreviewUrl}
                                            uploadError={msg.uploadError}
                                            onCancelUpload={
                                              msg.uploadState
                                                ? () =>
                                                    handleCancelOptimisticUpload(
                                                      activeThread.id,
                                                      msg.id
                                                    )
                                                : undefined
                                            }
                                            onRetryUpload={
                                              msg.uploadState === 'error'
                                                ? () => handleRetryOptimisticUpload(msg.id)
                                                : undefined
                                            }
                                          />
                                        )}
                                        {msg.text && (
                                          <p className={msg.attachment ? 'mt-1.5' : undefined}>
                                            {msg.text}
                                          </p>
                                        )}
                                      </>
                                    )}
                                  </div>

                                  {/* Quick Pin / Delete controls (hover on desktop, tap on mobile) */}
                                  <div
                                    className={`flex shrink-0 items-center gap-0.5 rounded-lg border border-[#E5E9F0] bg-white p-0.5 shadow-xs transition-opacity ${
                                      showActions
                                        ? 'opacity-100'
                                        : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'
                                    }`}
                                  >
                                    {!isDeleted && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleTogglePinMessage(
                                            activeThread.id,
                                            isPinned ? null : msg.id
                                          );
                                        }}
                                        aria-label={
                                          isPinned
                                            ? tx('إلغاء تثبيت الرسالة', 'Unpin message')
                                            : tx('تثبيت الرسالة', 'Pin message')
                                        }
                                        title={
                                          isPinned
                                            ? tx('إلغاء التثبيت', 'Unpin')
                                            : tx('تثبيت الرسالة', 'Pin message')
                                        }
                                        className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                                          isPinned
                                            ? 'bg-[#EFF4FF] text-[#1D63ED]'
                                            : 'text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#1D63ED]'
                                        }`}
                                      >
                                        {isPinned ? (
                                          <PinOff className="h-3 w-3" aria-hidden="true" />
                                        ) : (
                                          <Pin className="h-3 w-3" aria-hidden="true" />
                                        )}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setDeleteMsgTarget({
                                          threadId: activeThread.id,
                                          message: msg,
                                        });
                                      }}
                                      aria-label={tx('حذف الرسالة', 'Delete message')}
                                      title={tx('حذف الرسالة', 'Delete message')}
                                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#64748B] transition-colors hover:bg-[#FFF5F4] hover:text-[#DC2626]"
                                    >
                                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>

                                <div className="mt-0.5 flex items-center gap-1 px-1 text-[10.5px] text-[#7A8699] tabular-nums">
                                  {isPinned && (
                                    <Pin
                                      className="h-2.5 w-2.5 text-[#1D63ED]"
                                      aria-label={tx('رسالة مثبتة', 'Pinned message')}
                                    />
                                  )}
                                  <span>{msg.time}</span>
                                  {isMe &&
                                    !isDeleted &&
                                    (msg.pending ? (
                                      <Clock
                                        className="h-3 w-3 text-[#94A3B8]"
                                        aria-label={tx('جاري الإرسال...', 'Sending...')}
                                      />
                                    ) : msg.read ? (
                                      <CheckCheck
                                        className="h-3.5 w-3.5 text-[#1D63ED]"
                                        aria-label={tx('تمت القراءة', 'Read')}
                                      />
                                    ) : (
                                      <Check
                                        className="h-3.5 w-3.5 text-[#94A3B8]"
                                        aria-label={tx('تم الإرسال', 'Sent')}
                                      />
                                    ))}
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                      {/* Smooth inline typing indicator bubble */}
                      {activePeerTyping && (
                        <div className="animate-msg-enter flex self-end items-center gap-2 rounded-2xl rounded-ss-sm border border-[#E5E9F0] bg-white px-3.5 py-2.5 text-[12px] text-[#64748B] shadow-[0_1px_3px_-1px_rgba(13,17,23,0.06)]">
                          <span className="inline-flex items-center gap-1" aria-hidden="true">
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#1D63ED]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#1D63ED] [animation-delay:120ms]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#1D63ED] [animation-delay:240ms]" />
                          </span>
                          <span className="text-[11.5px] font-medium text-[#1D63ED]">
                            {tx('يكتب الآن...', 'Typing...')}
                          </span>
                          {renderVipBypassTag(activePeerTypingBypass)}
                        </div>
                      )}
                      <div ref={messagesEndRef} />
                    </div>
                  </div>

                  {sendError && (
                    <p
                      className="border-t border-[#F3D3CF] bg-[#FFF6F5] px-4 py-1.5 text-[11.5px] font-medium text-[#DC2626] sm:px-6"
                      role="alert"
                    >
                      {sendError}
                    </p>
                  )}

                  {activePeerBlocked && activeThread.peerNumioNumber ? (
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#F3D3CF] bg-[#FFF6F5] px-4 py-2.5 text-[12.5px] text-[#991B1B] sm:px-6">
                      <div className="flex items-center gap-2 font-medium">
                        <Ban className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>
                          {tx(
                            'لقد قمت بحظر هذا المستخدم. ألغِ الحظر لمواصلة المراسلة.',
                            'You have blocked this user. Unblock them to continue messaging.'
                          )}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleUnblockNumber(activeThread.peerNumioNumber!)}
                        className="inline-flex h-8 items-center justify-center rounded-lg border border-[#F0C8C3] bg-white px-3 text-[12px] font-medium text-[#0D1117] hover:bg-[#FEF2F2]"
                      >
                        {tx('إلغاء الحظر', 'Unblock')}
                      </button>
                    </div>
                  ) : (
                    <ChatComposer
                      threadId={activeThread.id}
                      sending={sending}
                      onTypingActivity={handleTypingActivity}
                      onSendText={handleSendMessage}
                      onSendAttachments={handleSendAttachments}
                      onError={setSendError}
                      onInputFocus={handleComposerFocus}
                      compact={keyboardOpen}
                    />
                  )}
                </>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                  <div className="flex max-w-sm flex-col items-center rounded-3xl border border-[#E5E9F0] bg-white/90 px-8 py-9 shadow-[0_8px_30px_-16px_rgba(13,17,23,0.12)] backdrop-blur-sm">
                    <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EFF4FF] text-[#1D63ED]">
                      <MessageSquare className="h-7 w-7" aria-hidden="true" />
                    </span>
                    <p className="mt-4 text-[16px] font-bold text-[#0D1117]">
                      {tx('ابدأ محادثة جديدة', 'Start a new conversation')}
                    </p>
                    <p className="mt-1.5 text-[13px] leading-[1.6] text-[#64748B]">
                      {tx(
                        'اختر محادثة من القائمة أو افتح جهات الاتصال لبدء مراسلة أو مكالمة فورية.',
                        'Select a chat from the list or open Contacts to start messaging or calling right away.'
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('contacts')}
                      className="mt-5 inline-flex h-9.5 items-center justify-center gap-1.5 rounded-xl bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9]"
                    >
                      <Users className="h-4 w-4" aria-hidden="true" />
                      <span>{tx('جهات الاتصال', 'Contacts')}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Column 3: Contextual Chat Details Pane */}
            {showThreadInfo && activeThread && (
              <aside
                className="hidden h-full min-h-0 flex-col border-s border-[#E5E9F0] bg-white xl:flex"
                aria-label={tx('تفاصيل المحادثة', 'Chat details')}
              >
                <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#E5E9F0] px-4">
                  <h2 className="text-[13px] font-semibold text-[#0D1117]">
                    {tx('تفاصيل المحادثة', 'Chat details')}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowThreadInfo(false)}
                    aria-label={tx('إغلاق التفاصيل', 'Close details')}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0D1117]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4">
                  <div className="flex flex-col items-center text-center">
                    <Avatar
                      token={token}
                      src={activeThread.avatarUrl ?? activeThread.avatar}
                      alt={activeThread.name}
                      initials={activeThread.initials}
                      sizeClass="h-14 w-14"
                      online={activePeerOnline}
                    />
                    <h3 className="mt-2.5 flex items-center justify-center gap-1 text-[15px] font-semibold text-[#0D1117]">
                      <span>{activeThread.name}</span>
                      {activeThread.isVerified && <VerifiedBadge size="sm" />}
                    </h3>
                    <p
                      className={`mt-0.5 text-[12px] ${
                        activeThread.isNamedAccount
                          ? 'rounded bg-[#F5F3FF] px-2 py-0.5 font-medium text-[#6D28D9]'
                          : 'text-[#64748B] tabular-nums'
                      }`}
                      dir={!activeThread.isNamedAccount && activeThread.peerNumioNumber ? 'ltr' : undefined}
                    >
                      {activeThread.isNamedAccount
                        ? tx('حساب بالاسم', 'Named account')
                        : activeThread.peerNumioNumber ?? activeThread.subtitle}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          startCall('audio', {
                            threadId: activeThread.id,
                            peerUserId: activeThread.peerUserId,
                            name: activeThread.name,
                            number: activeThread.peerNumioNumber ?? null,
                            avatar: activeThread.avatar,
                            initials: activeThread.initials,
                          })
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#EFF4FF] px-3 text-[12px] font-medium text-[#1D63ED] hover:bg-[#DCE9FF]"
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{tx('صوت', 'Voice')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          startCall('video', {
                            threadId: activeThread.id,
                            peerUserId: activeThread.peerUserId,
                            name: activeThread.name,
                            number: activeThread.peerNumioNumber ?? null,
                            avatar: activeThread.avatar,
                            initials: activeThread.initials,
                          })
                        }
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#EFF4FF] px-3 text-[12px] font-medium text-[#1D63ED] hover:bg-[#DCE9FF]"
                      >
                        <Video className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{tx('فيديو', 'Video')}</span>
                      </button>
                    </div>

                    {activeThread.peerNumioNumber && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            activeThread.isNamedAccount
                              ? activeThread.name
                              : activeThread.peerNumioNumber!,
                            setCopiedPeerNumber
                          )
                        }
                        className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DCE2EA] bg-white px-3 text-[11.5px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
                      >
                        {copiedPeerNumber ? (
                          <>
                            <Check className="h-3 w-3 text-[#1D63ED]" aria-hidden="true" />
                            <span>{tx('تم النسخ', 'Copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {activeThread.isNamedAccount
                                ? tx('نسخ الاسم', 'Copy name')
                                : tx('نسخ الرقم', 'Copy number')}
                            </span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="mt-5 divide-y divide-[#EEF1F5] border-t border-[#EEF1F5] text-[12px]">
                    <div className="flex items-center justify-between py-2.5">
                      <span className="text-[#64748B]">{tx('الرسائل', 'Messages')}</span>
                      <span className="font-semibold text-[#0D1117] tabular-nums">
                        {activeThread.messages.length}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <span className="text-[#64748B]">{tx('غير المقروءة', 'Unread')}</span>
                      <span className="font-semibold text-[#1D63ED] tabular-nums">
                        {activeThread.unreadCount ?? computeUnreadCount(activeThread.messages)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <span className="text-[#64748B]">{tx('الخصوصية', 'Privacy')}</span>
                      <span className="font-medium text-[#0D1117]">
                        {tx('محادثة محمية', 'Protected chat')}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-2.5">
                      <span className="text-[#64748B]">{tx('آخر رسالة', 'Last message')}</span>
                      <span className="font-medium text-[#0D1117] tabular-nums">
                        {activeThread.messages[activeThread.messages.length - 1]?.time ?? '—'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-5 space-y-2 border-t border-[#EEF1F5] pt-4">
                    {activeThread.peerNumioNumber && (
                      <button
                        type="button"
                        onClick={() => {
                          if (activePeerBlocked) {
                            void handleUnblockNumber(activeThread.peerNumioNumber!);
                          } else {
                            setBlockConfirmTarget({
                              numioNumber: activeThread.peerNumioNumber!,
                              label: activeThread.name,
                            });
                          }
                        }}
                        className={`inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg border px-3 text-[12px] font-medium transition-colors ${
                          activePeerBlocked
                            ? 'border-[#DCE2EA] bg-[#F8FAFC] text-[#0D1117] hover:bg-[#EFF4FF]'
                            : 'border-[#F3D3CF] bg-white text-[#DC2626] hover:bg-[#FFF6F5]'
                        }`}
                      >
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {activePeerBlocked
                            ? tx('إلغاء حظر المستخدم', 'Unblock user')
                            : tx('حظر المستخدم', 'Block user')}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setDeleteThreadTarget(activeThread)}
                      className="inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg border border-[#F3D3CF] bg-white px-3 text-[12px] font-medium text-[#DC2626] transition-colors hover:bg-[#FFF6F5]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{tx('حذف المحادثة', 'Delete chat')}</span>
                    </button>
                  </div>
                </div>
              </aside>
            )}
          </div>
        )}

        {/* CALLS TAB — Call History Log */}
        {activeTab === 'calls' && (
          <CallsView
            calls={callHistory}
            onlineUserIds={effectiveOnlineUserIds}
            blockedNumbers={blockedNumbersSet}
            loading={loadingCalls}
            error={callsError}
            onStartCall={startCall}
            onOpenChat={(entry) => void handleOpenChatFromCall(entry)}
            onRetry={() => void loadCallHistory()}
            onClearAll={handleClearCallHistory}
          />
        )}

        {/* CONTACTS TAB — Modern Smart Directory & Separate Blocked List */}
        {activeTab === 'contacts' && (
          <ContactsView
            token={token}
            contacts={contacts}
            blockedUsers={blockedUsers}
            onlineUserIds={effectiveOnlineUserIds}
            lastSeenMap={effectiveLastSeenMap}
            typingUserIds={effectiveTypingUserIds}
            onlineBypassMap={onlineBypassMap}
            lastSeenBypassMap={lastSeenBypassMap}
            typingBypassMap={typingBypassMap}
            presenceNowMs={presenceNowMs}
            loadingContacts={loadingContacts}
            loadingBlocks={loadingBlocks}
            contactsError={contactsError}
            openingChatId={openingChatId}
            searchQuery={contactsSearch}
            onOpenAddContact={() => setDialpadOpen(true)}
            onMessageContact={(contactId) => void handleMessageContact(contactId)}
            onStartCall={startCall}
            onRequestBlock={setBlockConfirmTarget}
            onBlockNumber={handleBlockNumber}
            onUnblockNumber={handleUnblockNumber}
            onRequestDeleteContact={setDeleteContactTarget}
            onNotify={showActionToast}
          />
        )}

        {/* FEED TAB — Updates with Search, +, expiring text/image/video posts, reactions & comments */}
        {activeTab === 'feed' && (
          <FeedView
            token={token}
            whoCanSeeFeed={user.whoCanSeeFeed}
            onNotify={showActionToast}
            onActivity={emitClientActivity}
          />
        )}

        {/* ACCOUNT TAB — Modernized Profile, Protection Checklist & Settings */}
        {activeTab === 'account' && (
          <AccountView
            token={token}
            user={user}
            connected={connected}
            supportUnreadCount={supportUnreadCount}
            supportEvent={supportEvent}
            onSupportUnreadCleared={() => setSupportUnreadCount(0)}
            onSupportOpenChange={(open) => {
              if (supportOpenRef.current !== open) {
                emitClientActivity({
                  category: 'support',
                  action: open ? 'فتح محادثة الدعم الفني' : 'إغلاق محادثة الدعم الفني',
                  actionEn: open ? 'Opened support chat' : 'Closed support chat',
                  level: 'info',
                });
              }
              supportOpenRef.current = open;
            }}
            onActivity={emitClientActivity}
            onUserUpdated={onUserUpdated}
            onOpenQrModal={() => setQrModalOpen(true)}
            onOpenAdmin={onOpenAdmin}
            onLogout={onLogout}
            onNotify={showActionToast}
          />
        )}
      </main>

      {/* Unified Compact Bottom Navigation Bar */}
      <nav
        className={`numio-unified-bar fixed bottom-0 left-0 right-0 z-40 w-full border-t shadow-[0_-4px_20px_-14px_rgba(13,17,23,0.16)] pb-[env(safe-area-inset-bottom)] ${
          hideBottomBarOnMobileThread ? 'hidden lg:block' : 'block'
        }`}
        aria-label={tx('التنقل السفلي', 'Bottom navigation')}
      >
        <div className="mx-auto grid h-12 w-full max-w-[820px] grid-cols-5 items-center gap-0.5 px-1.5 sm:gap-1 sm:px-3">
          <button
            type="button"
            onClick={() => {
              setActiveTab('chats');
              setMobileThreadOpen(false);
            }}
            aria-current={activeTab === 'chats' ? 'page' : undefined}
            className={`group flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-all duration-150 sm:h-8.5 sm:flex-row sm:gap-1.5 sm:px-1.5 ${
              activeTab === 'chats'
                ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                : 'text-[#64748B] hover:bg-[#F4F6FA] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/[0.05] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <span className="relative inline-flex">
              <MessageSquare
                className="h-4 w-4"
                strokeWidth={activeTab === 'chats' ? 2.25 : 1.75}
                aria-hidden="true"
              />
              {totalUnreadCount > 0 && (
                <span className="font-id absolute -end-2 -top-1.5 inline-flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#1D63ED] px-1 text-[9px] font-bold text-white shadow-xs">
                  {totalUnreadCount > 99 ? '99+' : totalUnreadCount}
                </span>
              )}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] sm:text-[11.5px] ${
                activeTab === 'chats' ? 'font-bold' : 'font-medium'
              }`}
            >
              {tx('الدردشات', 'Chats')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('calls');
              setUnseenMissedCalls(0);
            }}
            aria-current={activeTab === 'calls' ? 'page' : undefined}
            className={`group flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-all duration-150 sm:h-8.5 sm:flex-row sm:gap-1.5 sm:px-1.5 ${
              activeTab === 'calls'
                ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                : 'text-[#64748B] hover:bg-[#F4F6FA] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/[0.05] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <span className="relative inline-flex">
              <Phone
                className="h-4 w-4"
                strokeWidth={activeTab === 'calls' ? 2.25 : 1.75}
                aria-hidden="true"
              />
              {unseenMissedCalls > 0 && (
                <span className="font-id absolute -end-2 -top-1.5 inline-flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#DC2626] px-1 text-[9px] font-bold text-white shadow-xs">
                  {unseenMissedCalls > 99 ? '99+' : unseenMissedCalls}
                </span>
              )}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] sm:text-[11.5px] ${
                activeTab === 'calls' ? 'font-bold' : 'font-medium'
              }`}
            >
              {tx('المكالمات', 'Calls')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('feed')}
            aria-current={activeTab === 'feed' ? 'page' : undefined}
            className={`group flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-all duration-150 sm:h-8.5 sm:flex-row sm:gap-1.5 sm:px-1.5 ${
              activeTab === 'feed'
                ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                : 'text-[#64748B] hover:bg-[#F4F6FA] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/[0.05] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <Newspaper
              className="h-4 w-4"
              strokeWidth={activeTab === 'feed' ? 2.25 : 1.75}
              aria-hidden="true"
            />
            <span
              className={`whitespace-nowrap text-[10px] sm:text-[11.5px] ${
                activeTab === 'feed' ? 'font-bold' : 'font-medium'
              }`}
            >
              {tx('المستجدات', 'Feed')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('contacts')}
            aria-current={activeTab === 'contacts' ? 'page' : undefined}
            className={`group flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-all duration-150 sm:h-8.5 sm:flex-row sm:gap-1.5 sm:px-1.5 ${
              activeTab === 'contacts'
                ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                : 'text-[#64748B] hover:bg-[#F4F6FA] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/[0.05] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <Users
              className="h-4 w-4"
              strokeWidth={activeTab === 'contacts' ? 2.25 : 1.75}
              aria-hidden="true"
            />
            <span
              className={`whitespace-nowrap text-[10px] sm:text-[11.5px] ${
                activeTab === 'contacts' ? 'font-bold' : 'font-medium'
              }`}
            >
              {tx('جهات إتصالي', 'Contacts')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('account')}
            aria-current={activeTab === 'account' ? 'page' : undefined}
            className={`group flex h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1 transition-all duration-150 sm:h-8.5 sm:flex-row sm:gap-1.5 sm:px-1.5 ${
              activeTab === 'account'
                ? 'bg-[#EEF4FF] text-[#1D63ED] dark:bg-[#1D63ED]/20 dark:text-[#60A5FA]'
                : 'text-[#64748B] hover:bg-[#F4F6FA] hover:text-[#080B12] dark:text-[#94A3B8] dark:hover:bg-white/[0.05] dark:hover:text-[#F1F5F9]'
            }`}
          >
            <span className="relative inline-flex">
              <UserRound
                className="h-4 w-4"
                strokeWidth={activeTab === 'account' ? 2.25 : 1.75}
                aria-hidden="true"
              />
              {supportUnreadCount > 0 && (
                <span className="font-id absolute -end-2 -top-1.5 inline-flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[#1D63ED] px-1 text-[9px] font-bold text-white shadow-xs">
                  {supportUnreadCount > 99 ? '99+' : supportUnreadCount}
                </span>
              )}
            </span>
            <span
              className={`whitespace-nowrap text-[10px] sm:text-[11.5px] ${
                activeTab === 'account' ? 'font-bold' : 'font-medium'
              }`}
            >
              {tx('حسابي', 'My account')}
            </span>
          </button>
        </div>
      </nav>

      {/* Add Contact Modal */}
      {addContactOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-contact-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeAddContactModal();
          }}
        >
          <div className="animate-modal-enter relative w-full max-w-[360px] rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-[0_24px_60px_-24px_rgba(13,17,23,0.28)]">
            <div className="flex items-center justify-between gap-4">
              <h2
                id="add-contact-modal-title"
                className="text-[15.5px] font-semibold text-[#0D1117]"
              >
                {tx('إضافة جهة اتصال', 'Add contact')}
              </h2>
              <button
                type="button"
                onClick={closeAddContactModal}
                aria-label={tx('إغلاق النافذة', 'Close dialog')}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#F3F5F8] hover:text-[#0D1117]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleAddContact} className="mt-4 space-y-3" noValidate>
              <div>
                <label
                  htmlFor="modal-contact-number"
                  className="mb-1 block text-[12px] font-medium text-[#0D1117]"
                >
                  {tx('رقم Salmy أو اسم الحساب', 'Salmy number or account name')}
                </label>
                <div className="relative">
                  <input
                    id="modal-contact-number"
                    type="text"
                    dir="auto"
                    readOnly={lockContactNumber}
                    tabIndex={lockContactNumber ? -1 : undefined}
                    value={newContactNumber}
                    onChange={(e) => {
                      if (lockContactNumber) return;
                      setNewContactNumber(e.target.value.slice(0, 60));
                      setQrScannedNote(false);
                      setAddContactError('');
                    }}
                    onPaste={(e) => {
                      if (lockContactNumber) return;
                      const raw = e.clipboardData?.getData('text') ?? '';
                      if (!raw) return;
                      const converted = toEnglishDigits(raw).trim();
                      const cleanedDigits = converted.replace(/[^\d]/g, '');
                      // If pasted text looks like a phone/Salmy number, strip formatting chars cleanly
                      const isNumericLike =
                        cleanedDigits.length > 0 && /^[\d\s+\-().\u200E\u200F\u202A-\u202E]+$/.test(converted);
                      e.preventDefault();
                      setNewContactNumber(
                        (isNumericLike ? cleanedDigits : converted).slice(0, 60)
                      );
                      setQrScannedNote(false);
                      setAddContactError('');
                    }}
                    placeholder={tx('01188265411 أو اسم الحساب', '01188265411 or account name')}
                    autoFocus={!lockContactNumber}
                    className={`h-10 w-full rounded-lg border text-[13.5px] font-medium placeholder:font-normal placeholder:text-[#8E99A8] ${
                      lockContactNumber
                        ? 'cursor-not-allowed border-[#E4E8EE] bg-[#F5F7FA] pe-3 ps-9 text-[#525D6A] select-none focus:outline-none'
                        : 'border-[#DCE2EA] bg-white pe-16 ps-3 text-[#0D1117] select-text [-webkit-touch-callout:default] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20'
                    }`}
                  />
                  {!lockContactNumber && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          ?.readText()
                          .then((raw) => {
                            if (!raw) return;
                            const converted = toEnglishDigits(raw).trim();
                            const cleanedDigits = converted.replace(/[^\d]/g, '');
                            const isNumericLike =
                              cleanedDigits.length > 0 &&
                              /^[\d\s+\-().\u200E\u200F\u202A-\u202E]+$/.test(converted);
                            setNewContactNumber(
                              (isNumericLike ? cleanedDigits : converted).slice(0, 60)
                            );
                            setQrScannedNote(false);
                            setAddContactError('');
                          })
                          .catch(() => {
                            setAddContactError(
                              tx(
                                'اضغط مطولاً داخل خانة الرقم للصق.',
                                'Long-press inside the number field to paste.'
                              )
                            );
                          });
                      }}
                      title={tx('لصق الرقم', 'Paste number')}
                      aria-label={tx('لصق الرقم من الحافظة', 'Paste number from clipboard')}
                      className="absolute end-1.5 top-1/2 inline-flex h-7 -translate-y-1/2 items-center gap-1 rounded-md border border-[#DCE2EA] bg-[#F8FAFC] px-2 text-[11px] font-semibold text-[#1D63ED] transition-colors hover:bg-[#EFF4FF]"
                    >
                      <ClipboardPaste className="h-3 w-3" aria-hidden="true" />
                      <span>{tx('لصق', 'Paste')}</span>
                    </button>
                  )}
                  {lockContactNumber && (
                    <Lock
                      className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
                      aria-hidden="true"
                    />
                  )}
                </div>
                {qrScannedNote && (
                  <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-[#1D63ED]">
                    <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{tx('تم مسح الرقم بنجاح من رمز QR.', 'Number scanned from QR code.')}</span>
                  </p>
                )}
                {lockContactNumber && !qrScannedNote && (
                  <p className="mt-1 text-[11px] text-[#64748B]">
                    {tx('الرقم ثابت ولا يمكن تعديله.', 'This number is locked and cannot be edited.')}
                  </p>
                )}
              </div>

              {matchedNamedAccount ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#DCE6FA] bg-[#F4F8FF] px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-[#1E40AF]">
                      {tx('حساب بالاسم (لا يمكن تعديل الاسم)', 'Named account (name cannot be edited)')}
                    </p>
                    <p className="flex items-center gap-1 truncate text-[14px] font-semibold text-[#0D1117]">
                      <span className="truncate">{matchedNamedAccount.officialName}</span>
                      {matchedNamedAccount.isVerified && <VerifiedBadge size="xs" />}
                    </p>
                  </div>
                  <Lock className="h-4 w-4 shrink-0 text-[#1D63ED]" aria-hidden="true" />
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="modal-contact-name"
                    className="mb-1 block text-[12px] font-medium text-[#0D1117]"
                  >
                    {tx('الاسم (اختياري)', 'Name (optional)')}
                  </label>
                  <input
                    id="modal-contact-name"
                    type="text"
                    value={newContactName}
                    onChange={(e) => setNewContactName(e.target.value)}
                    placeholder={tx('مثال: خالد', 'e.g. Khalid')}
                    autoFocus={lockContactNumber}
                    maxLength={50}
                    className="h-10 w-full rounded-lg border border-[#DCE2EA] bg-white px-3 text-[13px] text-[#0D1117] placeholder:text-[#8E99A8] focus:border-[#1D63ED] focus:outline-none focus:ring-2 focus:ring-[#1D63ED]/20"
                  />
                </div>
              )}

              {!lockContactNumber && (
                <button
                  type="button"
                  onClick={() => setQrScannerOpen(true)}
                  className="inline-flex h-9 w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-[#DCE2EA] bg-[#F5F7FA] px-3 text-[12.5px] font-medium text-[#0D1117] transition-colors hover:border-[#1D63ED]/40 hover:bg-[#EFF4FF] hover:text-[#1D63ED]"
                >
                  <ScanLine className="h-4 w-4" aria-hidden="true" />
                  <span>{tx('مسح QR', 'Scan QR')}</span>
                </button>
              )}

              {addContactError && (
                <p className="text-[12px] font-medium text-[#DC2626]" role="alert">
                  {addContactError}
                </p>
              )}

              <button
                type="submit"
                disabled={addingContact}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg bg-[#1D63ED] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1652C9] disabled:bg-[#8FB2F6]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>
                  {addingContact
                    ? tx('جاري الحفظ...', 'Saving...')
                    : matchedNamedAccount
                      ? tx('حفظ', 'Save')
                      : tx('حفظ جهة الاتصال', 'Save contact')}
                </span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Voice & Video Call Overlay */}
      <CallOverlay
        session={callSession}
        onAccept={() => void handleAcceptCall()}
        onReject={handleRejectCall}
        onEnd={handleEndCall}
        onToggleMute={handleToggleMute}
        onToggleCamera={handleToggleCamera}
        onToggleSpeaker={handleToggleSpeaker}
        onSwitchCamera={() => void handleSwitchCamera()}
        onToggleMinimize={() =>
          setCallSession((prev) => (prev ? { ...prev, minimized: !prev.minimized } : prev))
        }
        onDismissNotice={() => {
          if (callDismissTimerRef.current !== null) {
            window.clearTimeout(callDismissTimerRef.current);
            callDismissTimerRef.current = null;
          }
          cleanupMediaAndRtc();
          setCallSession(null);
        }}
      />

      {/* Delete Message Modal (For Me / For Everyone) */}
      {deleteMsgTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingMsg) setDeleteMsgTarget(null);
          }}
        >
          <div className="animate-modal-enter w-full max-w-[340px] rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-xl">
            <h2 className="text-[15px] font-semibold text-[#0D1117]">
              {tx('حذف الرسالة', 'Delete message')}
            </h2>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-[#525D6A]">
              {tx('اختر طريقة حذف هذه الرسالة:', 'Choose how to delete this message:')}
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {(() => {
                if (deleteMsgTarget.message.deletedForAll || deleteMsgTarget.message.isSystem) {
                  return null;
                }
                const targetThread = threads.find((t) => t.id === deleteMsgTarget.threadId);
                const canDeleteForAll =
                  deleteMsgTarget.message.sender === 'me' ||
                  Boolean(
                    targetThread?.isGroup &&
                      (targetThread.myGroupRole === 'owner' ||
                        targetThread.myGroupRole === 'admin')
                  );
                if (!canDeleteForAll) return null;
                return (
                  <button
                    type="button"
                    disabled={deletingMsg}
                    onClick={() => void handleExecuteDeleteMessage('everyone')}
                    className="inline-flex h-9.5 w-full items-center justify-center rounded-xl bg-[#DC2626] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#B91C1C] disabled:opacity-60"
                  >
                    {tx('حذف لدى الجميع', 'Delete for everyone')}
                  </button>
                );
              })()}
              <button
                type="button"
                disabled={deletingMsg}
                onClick={() => void handleExecuteDeleteMessage('me')}
                className="inline-flex h-9.5 w-full items-center justify-center rounded-xl border border-[#F0D4D1] bg-[#FFF6F5] px-4 text-[13px] font-medium text-[#DC2626] transition-colors hover:bg-[#FEECEC] disabled:opacity-60"
              >
                {tx('حذف لدي فقط', 'Delete for me')}
              </button>
              <button
                type="button"
                disabled={deletingMsg}
                onClick={() => setDeleteMsgTarget(null)}
                className="inline-flex h-9 w-full items-center justify-center rounded-xl text-[12.5px] font-medium text-[#525D6A] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Conversation Modal */}
      {deleteThreadTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deletingThread) setDeleteThreadTarget(null);
          }}
        >
          <div className="animate-modal-enter w-full max-w-[340px] rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-xl">
            <h2 className="text-[15px] font-semibold text-[#0D1117]">
              {deleteThreadTarget.isGroup
                ? tx('مغادرة المجموعة', 'Leave group')
                : tx('حذف المحادثة', 'Delete chat')}
            </h2>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-[#525D6A]">
              {deleteThreadTarget.isGroup ? (
                <>
                  {tx('هل تريد مغادرة مجموعة', 'Do you want to leave')}{' '}
                  <strong className="text-[#0D1117]">{deleteThreadTarget.name}</strong>
                  {tx('؟', '?')}
                  {deleteThreadTarget.myGroupRole === 'owner' && (
                    <span className="mt-1 block text-amber-700">
                      {tx(
                        'بصفتك المشرف الأساسي، سيتم نقل الملكية عشوائياً إلى عضو آخر عند المغادرة.',
                        'As the owner, ownership will be transferred randomly to another member when you leave.'
                      )}
                    </span>
                  )}
                </>
              ) : (
                <>
                  {tx('سيتم حذف محادثة', 'The chat with')}{' '}
                  <strong className="text-[#0D1117]">{deleteThreadTarget.name}</strong>{' '}
                  {tx(
                    'وجميع رسائلها من حسابك نهائياً.',
                    'and all its messages will be permanently deleted from your account.'
                  )}
                </>
              )}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                disabled={deletingThread}
                onClick={() => void handleConfirmDeleteThread()}
                className="inline-flex h-9.5 flex-1 items-center justify-center rounded-xl bg-[#DC2626] px-4 text-[13px] font-medium text-white hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {deletingThread
                  ? tx('جاري التنفيذ...', 'Working...')
                  : deleteThreadTarget.isGroup
                    ? tx('تأكيد المغادرة', 'Leave group')
                    : tx('حذف المحادثة', 'Delete chat')}
              </button>
              <button
                type="button"
                disabled={deletingThread}
                onClick={() => setDeleteThreadTarget(null)}
                className="inline-flex h-9.5 items-center justify-center rounded-xl border border-[#DCE2EA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Contact Confirmation Modal */}
      {deleteContactTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeleteContactTarget(null);
          }}
        >
          <div className="animate-modal-enter w-full max-w-[340px] rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-xl">
            <h2 className="text-[15px] font-semibold text-[#0D1117]">
              {tx('حذف جهة الاتصال', 'Delete contact')}
            </h2>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-[#525D6A]">
              {tx('هل تريد حذف', 'Delete')}{' '}
              <strong className="text-[#0D1117]">{deleteContactTarget.nickname}</strong>{' '}
              {tx('من قائمة جهات الاتصال؟', 'from your contacts?')}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleDeleteContact(deleteContactTarget.id)}
                className="inline-flex h-9.5 flex-1 items-center justify-center rounded-xl bg-[#DC2626] px-4 text-[13px] font-medium text-white hover:bg-[#B91C1C]"
              >
                {tx('حذف', 'Delete')}
              </button>
              <button
                type="button"
                onClick={() => setDeleteContactTarget(null)}
                className="inline-flex h-9.5 items-center justify-center rounded-xl border border-[#DCE2EA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Block User Confirmation Modal */}
      {blockConfirmTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D1117]/40 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setBlockConfirmTarget(null);
          }}
        >
          <div className="animate-modal-enter w-full max-w-[340px] rounded-2xl border border-[#E5E9F0] bg-white p-5 shadow-xl">
            <h2 className="text-[15px] font-semibold text-[#0D1117]">
              {tx('حظر المستخدم', 'Block user')}
            </h2>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-[#525D6A]">
              {tx('هل تريد حظر', 'Block')}{' '}
              <strong className="text-[#0D1117]">{blockConfirmTarget.label}</strong>
              {tx(
                '؟ لن يتمكن من مراسلتك أو الاتصال بك حتى تقوم بإلغاء الحظر من قائمة «المحظورون» في جهات إتصالي.',
                '? They will not be able to message or call you until you unblock them from Blocked contacts.'
              )}
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = blockConfirmTarget;
                  setBlockConfirmTarget(null);
                  void handleBlockNumber(target.numioNumber, target.label)
                    .then(() =>
                      showActionToast(
                        tx(
                          'تم حظر المستخدم ونقله لقائمة المحظورين',
                          'User blocked and moved to Blocked list'
                        )
                      )
                    )
                    .catch((err) => {
                      setSendError(
                        err instanceof ApiError
                          ? err.message
                          : tx('تعذر حظر المستخدم.', 'Could not block user.')
                      );
                    });
                }}
                className="inline-flex h-9.5 flex-1 items-center justify-center rounded-xl bg-[#DC2626] px-4 text-[13px] font-medium text-white hover:bg-[#B91C1C]"
              >
                {tx('تأكيد الحظر', 'Confirm block')}
              </button>
              <button
                type="button"
                onClick={() => setBlockConfirmTarget(null)}
                className="inline-flex h-9.5 items-center justify-center rounded-xl border border-[#DCE2EA] px-4 text-[13px] font-medium text-[#0D1117] hover:bg-[#F5F7FA]"
              >
                {tx('إلغاء', 'Cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      <QrCodeModal
        isOpen={qrModalOpen}
        numioNumber={user.numioNumber}
        displayName={user.numioNumber}
        onClose={() => setQrModalOpen(false)}
      />

      <DialpadModal
        isOpen={dialpadOpen}
        ownNumioNumber={user.numioNumber}
        contacts={contacts}
        onlineUserIds={effectiveOnlineUserIds}
        onClose={() => setDialpadOpen(false)}
        onOpenQrScanner={() => setQrScannerOpen(true)}
        onLookupNumber={(num) => lookupContact(token, num)}
        onSaveContact={handleDialpadSaveContact}
        onDirectMessage={handleDialpadDirectMessage}
        onCall={handleDialpadCall}
      />

      {onExitPortal && (
        <SecurityNotesModal
          isOpen={securityNotesOpen}
          authToken={token}
          targetNumioNumber={user.numioNumber}
          targetDisplayName={user.displayName}
          onClose={() => setSecurityNotesOpen(false)}
          onNotify={showActionToast}
        />
      )}

      <QrScannerModal
        isOpen={qrScannerOpen}
        mode={qrScannerMode}
        onScan={handleQrScanned}
        onScanGroupInvite={(code) => {
          setQrScannerOpen(false);
          setQrScannerMode('auto');
          setGroupPreviewOpen(true);
          setGroupPreviewLoading(true);
          setGroupPreviewError('');
          setGroupPreviewData(null);
          void fetchGroupInvitePreview(token, code)
            .then((preview) => setGroupPreviewData(preview))
            .catch((err) =>
              setGroupPreviewError(
                err instanceof ApiError
                  ? err.message
                  : tx('تعذر قراءة تفاصيل المجموعة.', 'Could not load group details.')
              )
            )
            .finally(() => setGroupPreviewLoading(false));
        }}
        onClose={() => {
          setQrScannerOpen(false);
          setQrScannerMode('auto');
        }}
      />

      <JoinGroupModal
        isOpen={joinGroupOpen}
        onClose={() => setJoinGroupOpen(false)}
        onSubmitCode={(code) => {
          setJoinGroupOpen(false);
          setGroupPreviewOpen(true);
          setGroupPreviewLoading(true);
          setGroupPreviewError('');
          setGroupPreviewData(null);
          void fetchGroupInvitePreview(token, code)
            .then((preview) => setGroupPreviewData(preview))
            .catch((err) =>
              setGroupPreviewError(
                err instanceof ApiError
                  ? err.message
                  : tx('تعذر قراءة تفاصيل المجموعة.', 'Could not load group details.')
              )
            )
            .finally(() => setGroupPreviewLoading(false));
        }}
        onScanQr={() => {
          setJoinGroupOpen(false);
          setQrScannerMode('group');
          setQrScannerOpen(true);
        }}
      />

      <CreateGroupModal
        isOpen={createGroupOpen}
        token={token}
        ownNumioNumber={user.numioNumber}
        contacts={contacts}
        onClose={() => setCreateGroupOpen(false)}
        onGroupCreated={(group: ApiGroupDetails) => {
          void loadThreads(group.id, true);
          setActiveTab('chats');
          setActiveThreadId(group.id);
          setMobileThreadOpen(true);
          showActionToast(tx(`تم إنشاء مجموعة "${group.name}"`, `Created group "${group.name}"`));
        }}
      />

      <GroupInfoModal
        isOpen={Boolean(groupInfoId)}
        groupId={groupInfoId}
        token={token}
        currentUserId={user.id}
        onlineUserIds={effectiveOnlineUserIds}
        onClose={() => setGroupInfoId(null)}
        onGroupUpdated={() => {
          void loadThreads(undefined, true);
        }}
        onLeftGroup={(leftId) => {
          setThreads((prev) => prev.filter((t) => t.id !== leftId));
          if (activeThreadId === leftId) {
            setActiveThreadId(null);
            setMobileThreadOpen(false);
          }
          void loadThreads(undefined, true);
        }}
        onNotify={showActionToast}
      />

      <GroupInvitePreviewModal
        isOpen={groupPreviewOpen}
        token={token}
        preview={groupPreviewData}
        loading={groupPreviewLoading}
        error={groupPreviewError}
        onClose={() => {
          setGroupPreviewOpen(false);
          setGroupPreviewData(null);
          setGroupPreviewError('');
        }}
        onJoined={(groupId, alreadyMember) => {
          setGroupPreviewOpen(false);
          setGroupPreviewData(null);
          setActiveTab('chats');
          setActiveThreadId(groupId);
          setMobileThreadOpen(true);
          void loadThreads(groupId, true);
          showActionToast(
            alreadyMember
              ? tx('تم فتح محادثة المجموعة', 'Group chat opened')
              : tx('تم الانضمام إلى المجموعة', 'Joined group')
          );
        }}
      />

      <ImageLightbox image={previewImage} onClose={() => setPreviewImage(null)} />
      <ViewOnceViewerModal
        token={token}
        attachment={viewOnceTarget}
        onConsumed={(attachmentId) => {
          const openedAt = new Date().toISOString();
          setThreads((prev) =>
            prev.map((t) => ({
              ...t,
              messages: t.messages.map((m) =>
                m.attachment && m.attachment.id === attachmentId
                  ? {
                      ...m,
                      attachment: {
                        ...m.attachment,
                        viewOnceOpened: true,
                        viewOnceOpenedAt: m.attachment.viewOnceOpenedAt ?? openedAt,
                      },
                    }
                  : m
              ),
            }))
          );
        }}
        onClose={() => setViewOnceTarget(null)}
      />

      {/* Long-Press Message Action Sheet */}
      <MessageContextMenu
        message={contextMenuTarget?.message ?? null}
        isPinned={Boolean(
          contextMenuTarget &&
            threads.find((t) => t.id === contextMenuTarget.threadId)?.pinnedMessageId ===
              contextMenuTarget.message.id
        )}
        saving={savingMsg}
        pinBusy={pinBusy}
        onClose={() => setContextMenuTarget(null)}
        onCopy={(msg) => void handleCopyMessageText(msg)}
        onSave={(msg) => void handleSaveMessage(msg)}
        onTogglePin={(msg) => {
          if (!contextMenuTarget) return;
          const targetThread = threads.find((t) => t.id === contextMenuTarget.threadId);
          const currentlyPinned = targetThread?.pinnedMessageId === msg.id;
          void handleTogglePinMessage(
            contextMenuTarget.threadId,
            currentlyPinned ? null : msg.id,
            true
          );
        }}
        onDelete={(msg) => {
          if (!contextMenuTarget) return;
          const targetThreadId = contextMenuTarget.threadId;
          setContextMenuTarget(null);
          setDeleteMsgTarget({ threadId: targetThreadId, message: msg });
        }}
      />

      {/* Long-Press Conversation Action Sheet */}
      <ThreadContextMenu
        thread={threadMenuTarget}
        isPinned={Boolean(threadMenuTarget && pinnedSet.has(threadMenuTarget.id))}
        isMuted={Boolean(threadMenuTarget && mutedSet.has(threadMenuTarget.id))}
        isBlocked={Boolean(
          threadMenuTarget?.peerNumioNumber &&
            blockedNumbersSet.has(threadMenuTarget.peerNumioNumber)
        )}
        isSavedContact={Boolean(
          !threadMenuTarget?.peerNumioNumber ||
            threadMenuTarget.peerNumioNumber === user.numioNumber ||
            contactsNumbersSet.has(threadMenuTarget.peerNumioNumber)
        )}
        hasUnread={Boolean(
          threadMenuTarget &&
            (threadMenuTarget.unreadCount ?? computeUnreadCount(threadMenuTarget.messages)) > 0
        )}
        onClose={() => setThreadMenuTarget(null)}
        onSaveContact={(t) => {
          setThreadMenuTarget(null);
          if (t.peerNumioNumber) {
            handleOpenSaveContactModal(
              t.peerNumioNumber,
              t.name,
              Boolean(t.isNamedAccount)
            );
          }
        }}
        onTogglePin={handleTogglePinThreadTop}
        onToggleMute={handleToggleMuteThread}
        onToggleRead={(t) => void handleToggleReadThreadFromMenu(t)}
        onToggleBlock={handleToggleBlockFromThreadMenu}
        onDelete={(t) => {
          setThreadMenuTarget(null);
          setDeleteThreadTarget(t);
        }}
      />

      {/* Action Feedback Toast */}
      {actionToast && (
        <div
          className="animate-modal-enter pointer-events-none fixed bottom-20 left-1/2 z-[75] -translate-x-1/2 rounded-full bg-[#0D1117]/90 px-4 py-2 text-[12.5px] font-medium text-white shadow-lg backdrop-blur-md"
          role="status"
          aria-live="polite"
        >
          {actionToast}
        </div>
      )}
    </div>
  );
}
