import { useEffect, useRef, useState } from 'react';
import {
  Lock,
  Maximize,
  Maximize2,
  Mic,
  MicOff,
  Minimize,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  SwitchCamera,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  X,
} from 'lucide-react';
import type { CallType } from '../lib/useRealtime';
import { useLanguage } from '../lib/i18n';

export type CallPhase =
  | 'idle'
  | 'calling'
  | 'ringing'
  | 'incoming'
  | 'connecting'
  | 'active'
  | 'unavailable'
  | 'ended';

export interface ActiveCallSession {
  callId: string;
  phase: CallPhase;
  callType: CallType;
  direction: 'outgoing' | 'incoming';
  peerName: string;
  peerNumber: string | null;
  peerAvatar?: string;
  peerInitials: string;
  statusMessage?: string;
  durationSec: number;
  muted: boolean;
  cameraOff: boolean;
  speakerOn?: boolean;
  networkQuality?: 'excellent' | 'good' | 'fair' | 'poor';
  peerMuted?: boolean;
  peerCameraOff?: boolean;
  minimized: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  remoteStreamVersion?: number;
  hasRemoteVideoTrack?: boolean;
  facingMode?: 'user' | 'environment';
}

interface CallOverlayProps {
  session: ActiveCallSession | null;
  onAccept: () => void;
  onReject: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onToggleSpeaker?: () => void;
  onSwitchCamera?: () => void;
  onToggleMinimize: () => void;
  onDismissNotice: () => void;
}

function formatCallDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function SignalQualityBars({
  quality,
}: {
  quality: 'excellent' | 'good' | 'fair' | 'poor';
}) {
  const { tx } = useLanguage();
  const activeBars =
    quality === 'excellent' ? 4 : quality === 'good' ? 3 : quality === 'fair' ? 2 : 1;
  const colorClass =
    quality === 'excellent' || quality === 'good'
      ? 'bg-[#34D399]'
      : quality === 'fair'
        ? 'bg-[#FBBF24]'
        : 'bg-[#F87171]';
  const label =
    quality === 'excellent'
      ? tx('جودة الاتصال ممتازة', 'Excellent connection')
      : quality === 'good'
        ? tx('جودة الاتصال جيدة', 'Good connection')
        : quality === 'fair'
          ? tx('جودة الاتصال متوسطة — تم التكييف تلقائياً', 'Fair connection — auto-adapted')
          : tx('الشبكة ضعيفة — وضع توفير البيانات نشط', 'Weak network — data saver active');

  return (
    <span
      className="inline-flex items-end gap-[2px] px-1"
      title={label}
      aria-label={label}
    >
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          className={`w-[3px] rounded-full transition-colors duration-300 ${
            bar === 1 ? 'h-[5px]' : bar === 2 ? 'h-[8px]' : bar === 3 ? 'h-[11px]' : 'h-[14px]'
          } ${bar <= activeBars ? colorClass : 'bg-white/25'}`}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

function CallAvatar({
  src,
  initials,
  name,
  sizeClass = 'h-28 w-28 sm:h-32 sm:w-32',
  pulse = false,
}: {
  src?: string;
  initials: string;
  name: string;
  sizeClass?: string;
  pulse?: boolean;
}) {
  return (
    <div className="relative inline-flex items-center justify-center">
      {pulse && (
        <>
          <span
            className="animate-call-ring pointer-events-none absolute -inset-4 rounded-full border border-[#3B82FF]/50"
            aria-hidden="true"
          />
          <span
            className="animate-call-ring-delayed pointer-events-none absolute -inset-9 rounded-full border border-[#3B82FF]/25"
            aria-hidden="true"
          />
        </>
      )}
      {src ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          className={`${sizeClass} relative z-10 rounded-full border-2 border-white/20 object-cover object-top shadow-2xl`}
        />
      ) : (
        <span
          className={`${sizeClass} relative z-10 inline-flex items-center justify-center rounded-full border-2 border-white/20 bg-gradient-to-br from-[#2563EB] to-[#1E3A8A] text-[36px] font-bold text-white shadow-2xl sm:text-[42px]`}
          aria-hidden="true"
        >
          {initials}
        </span>
      )}
    </div>
  );
}

export function CallOverlay({
  session,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
  onToggleCamera,
  onToggleSpeaker,
  onSwitchCamera,
  onToggleMinimize,
  onDismissNotice,
}: CallOverlayProps) {
  const { tx } = useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const isVideo = session?.callType === 'video';
  const hasRemoteVideo = Boolean(
    isVideo &&
      !session?.peerCameraOff &&
      session?.remoteStream &&
      (session.hasRemoteVideoTrack ||
        session.remoteStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled))
  );
  const hasLocalVideo = Boolean(
    isVideo &&
      !session?.cameraOff &&
      session?.localStream &&
      session.localStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  );

  // Keep browser fullscreen state in sync
  useEffect(() => {
    const handleFsChange = () => {
      setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Attach & play remote audio stream reliably across phase / minimize / track updates
  useEffect(() => {
    const stream = session?.remoteStream ?? null;
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;
    if (audioEl.srcObject !== stream) {
      audioEl.srcObject = stream;
    }
    if (stream && stream.getAudioTracks().length > 0) {
      audioEl.muted = false;
      audioEl.volume = session?.speakerOn === false ? 0.85 : 1.0;
      void audioEl
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => setAutoplayBlocked(true));
    }
  }, [
    session?.remoteStream,
    session?.remoteStreamVersion,
    session?.minimized,
    session?.phase,
    session?.speakerOn,
  ]);

  // Route remote audio output between speakerphone and earpiece/default when supported
  useEffect(() => {
    const audioEl = remoteAudioRef.current as (HTMLAudioElement & {
      setSinkId?: (id: string) => Promise<void>;
    }) | null;
    if (!audioEl || !session || typeof audioEl.setSinkId !== 'function') return;
    const wantSpeaker = Boolean(session.speakerOn ?? session.callType === 'video');
    let cancelled = false;
    void (async () => {
      try {
        if (!wantSpeaker) {
          await audioEl.setSinkId?.('');
          return;
        }
        const devices = await navigator.mediaDevices?.enumerateDevices?.();
        if (cancelled || !devices) return;
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        const speakerDev = outputs.find((d) =>
          /speaker|loudspeaker|مكبر|سماعة خارجية/i.test(d.label)
        );
        const targetId = speakerDev?.deviceId ?? 'default';
        await audioEl.setSinkId?.(targetId);
      } catch {
        // Browsers may restrict output switching without user gesture or HTTPS
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [session?.speakerOn, session?.callType, session?.callId]);

  const handleResumeAudio = () => {
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;
    audioEl.muted = false;
    void audioEl
      .play()
      .then(() => setAutoplayBlocked(false))
      .catch(() => {});
  };

  // Attach & play remote video stream whenever video element mounts or tracks update
  useEffect(() => {
    const stream = session?.remoteStream ?? null;
    const videoEl = remoteVideoRef.current;
    if (!videoEl || !hasRemoteVideo) return;
    if (videoEl.srcObject !== stream) {
      videoEl.srcObject = stream;
    }
    if (stream) {
      void videoEl.play().catch(() => {});
    }
  }, [
    hasRemoteVideo,
    session?.remoteStream,
    session?.remoteStreamVersion,
    session?.minimized,
    session?.phase,
  ]);

  // Attach & play local video preview (works while ringing too!)
  useEffect(() => {
    const stream = session?.localStream ?? null;
    const videoEl = localVideoRef.current;
    if (!videoEl || !hasLocalVideo) return;
    if (videoEl.srcObject !== stream) {
      videoEl.srcObject = stream;
    }
    if (stream) {
      void videoEl.play().catch(() => {});
    }
  }, [
    hasLocalVideo,
    hasRemoteVideo,
    session?.localStream,
    session?.minimized,
    session?.cameraOff,
    session?.phase,
  ]);

  const toggleBrowserFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      }
    } catch {
      // Fullscreen API may be restricted inside some sandboxed contexts
    }
  };

  if (!session || session.phase === 'idle') return null;

  // Full-screen Incoming Call View
  if (session.phase === 'incoming') {
    return (
      <div
        className="fixed inset-0 z-[70] flex h-[100dvh] w-[100dvw] flex-col justify-between overflow-hidden bg-gradient-to-b from-[#0A1324] via-[#0D1A33] to-[#060B16] px-6 py-10 text-white"
        role="alertdialog"
        aria-modal="true"
        aria-label={tx('مكالمة واردة', 'Incoming call')}
      >
        {/* Subtle ambient radial glow */}
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_38%,rgba(29,99,237,0.28),transparent_58%)]"
          aria-hidden="true"
        />

        {/* Top indicator */}
        <div className="relative z-10 flex flex-col items-center gap-2 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/8 px-3.5 py-1.5 text-[12px] font-medium text-[#93C5FD] backdrop-blur-md">
            {isVideo ? (
              <Video className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <PhoneIncoming className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{isVideo ? tx('مكالمة فيديو واردة', 'Incoming video call') : tx('مكالمة صوتية واردة', 'Incoming voice call')}</span>
          </div>
        </div>

        {/* Centered caller identity */}
        <div className="relative z-10 flex flex-col items-center text-center">
          <CallAvatar
            src={session.peerAvatar}
            initials={session.peerInitials}
            name={session.peerName}
            pulse
          />
          <h2
            className="mt-8 max-w-[90vw] truncate text-[28px] font-bold tracking-[-0.02em] text-white sm:text-[34px]"
            dir={session.peerNumber && session.peerName === session.peerNumber ? 'ltr' : undefined}
          >
            {session.peerName}
          </h2>
          {session.peerNumber && session.peerName !== session.peerNumber && (
            <p className="mt-1.5 text-[15px] text-white/65 tabular-nums" dir="ltr">
              {session.peerNumber}
            </p>
          )}
          <p className="mt-3 text-[14px] font-medium text-[#93C5FD]">
            {isVideo ? tx('يرغب في بدء مكالمة فيديو معك...', 'Wants to start a video call...') : tx('يتصل بك الآن...', 'Calling you now...')}
          </p>
        </div>

        {/* Bottom Accept / Decline Controls */}
        <div className="relative z-10 flex items-center justify-center gap-12 pb-6 sm:gap-16">
          <div className="flex flex-col items-center gap-2.5">
            <button
              type="button"
              onClick={onReject}
              aria-label={tx('رفض المكالمة', 'Decline call')}
              className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-[#DC2626] text-white shadow-[0_12px_32px_rgba(220,38,38,0.45)] transition-transform hover:scale-105 hover:bg-[#B91C1C] active:scale-95 sm:h-[70px] sm:w-[70px]"
            >
              <PhoneOff className="h-7 w-7" aria-hidden="true" />
            </button>
            <span className="text-[13px] font-medium text-white/75">{tx('رفض', 'Decline')}</span>
          </div>

          <div className="flex flex-col items-center gap-2.5">
            <button
              type="button"
              onClick={onAccept}
              aria-label={tx('الرد على المكالمة', 'Answer call')}
              className="inline-flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-[#10B981] text-white shadow-[0_12px_32px_rgba(16,185,129,0.45)] transition-transform hover:scale-105 hover:bg-[#059669] active:scale-95 sm:h-[70px] sm:w-[70px]"
            >
              {isVideo ? (
                <Video className="h-7 w-7" aria-hidden="true" />
              ) : (
                <Phone className="h-7 w-7" aria-hidden="true" />
              )}
            </button>
            <span className="text-[13px] font-medium text-white/75">{tx('رد', 'Answer')}</span>
          </div>
        </div>
      </div>
    );
  }

  // Minimized floating dock so users can still read messages during an active call
  if (
    session.minimized &&
    (session.phase === 'active' ||
      session.phase === 'connecting' ||
      session.phase === 'ringing' ||
      session.phase === 'calling')
  ) {
    return (
      <>
        <audio
          ref={remoteAudioRef}
          autoPlay
          playsInline
          aria-hidden="true"
          className="pointer-events-none absolute h-0 w-0 opacity-0"
        />
        <div
          className="fixed end-4 top-14 z-[70] flex items-center gap-3 rounded-full border border-white/15 bg-[#0D1526]/95 py-1.5 pe-2 ps-3 text-white shadow-[0_16px_38px_-10px_rgba(7,12,24,0.6)] backdrop-blur-xl"
          role="region"
          aria-label={tx('مكالمة نشطة', 'Active call')}
        >
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              session.phase === 'active' ? 'bg-[#10B981]' : 'animate-pulse bg-[#60A5FA]'
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0 max-w-[140px]">
            <p className="truncate text-[12px] font-semibold leading-tight">{session.peerName}</p>
            <p className="text-[11px] leading-tight text-white/70 tabular-nums">
              {session.phase === 'active'
                ? formatCallDuration(session.durationSec)
                : session.phase === 'ringing'
                  ? tx('يرن...', 'Ringing...')
                  : tx('جاري الاتصال...', 'Connecting...')}
            </p>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={session.muted ? tx('إلغاء كتم الصوت', 'Unmute') : tx('كتم الصوت', 'Mute')}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                session.muted ? 'bg-white text-[#0D1117]' : 'bg-white/10 text-white/90 hover:bg-white/20'
              }`}
            >
              {session.muted ? (
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onToggleMinimize}
              aria-label={tx('العودة لملء الشاشة', 'Expand call')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/90 hover:bg-white/20"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onEnd}
              aria-label={tx('إنهاء المكالمة', 'End call')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#DC2626] text-white hover:bg-[#B91C1C]"
            >
              <PhoneOff className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </>
    );
  }

  const statusLabel =
    session.statusMessage ||
    (session.phase === 'calling'
      ? tx('جاري بدء المكالمة...', 'Calling...')
      : session.phase === 'ringing'
        ? tx('يرن الآن...', 'Ringing...')
        : session.phase === 'connecting'
          ? tx('جاري ربط الصوت والفيديو...', 'Connecting audio and video...')
          : session.phase === 'active'
            ? formatCallDuration(session.durationSec)
            : session.phase === 'unavailable'
              ? tx('تعذر إتمام المكالمة', 'Call unavailable')
              : tx('انتهت المكالمة', 'Call ended'));

  const isFinished = session.phase === 'unavailable' || session.phase === 'ended';

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[70] flex h-[100dvh] w-[100dvw] flex-col overflow-hidden bg-gradient-to-b from-[#0A1222] via-[#0D172B] to-[#060B16] text-white"
      role="dialog"
      aria-modal="true"
      aria-label={isVideo ? tx('مكالمة فيديو', 'Video call') : tx('مكالمة صوتية', 'Voice call')}
    >
      {/* Off-layout audio element ensures remote voice always plays cleanly across browsers including Safari */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        aria-hidden="true"
        className="pointer-events-none absolute h-0 w-0 opacity-0"
      />

      {/* Full-viewport Remote Video (or soft local preview backdrop before remote connects) */}
      {hasRemoteVideo ? (
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          muted
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : !hasRemoteVideo && isVideo && hasLocalVideo && (session.phase === 'calling' || session.phase === 'ringing' || session.phase === 'connecting') ? (
        <video
          ref={localVideoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 h-full w-full object-cover opacity-80 ${
            session.facingMode !== 'environment' ? 'scale-x-[-1]' : ''
          }`}
        />
      ) : (
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(29,99,237,0.22),transparent_62%)]"
          aria-hidden="true"
        />
      )}

      {/* Subtle scrim gradients so top bar, identity, and controls remain super legible */}
      {(hasRemoteVideo || (isVideo && hasLocalVideo && session.phase !== 'active')) && (
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#060B16]/75 via-[#060B16]/15 to-[#060B16]/85"
          aria-hidden="true"
        />
      )}

      {/* Top Floating Bar */}
      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/30 px-3 py-1 text-[12px] font-medium text-white/90 backdrop-blur-md">
            <Lock className="h-3 w-3 text-[#60A5FA]" aria-hidden="true" />
            <span className="truncate">
              {isVideo ? tx('مكالمة فيديو مشفرة', 'Encrypted video call') : tx('مكالمة صوتية مشفرة', 'Encrypted voice call')}
            </span>
          </div>

          {hasRemoteVideo && (
            <div className="hidden items-center gap-2 rounded-full border border-white/15 bg-black/30 px-3 py-1 text-[12px] backdrop-blur-md sm:inline-flex">
              <span className="font-semibold text-white">{session.peerName}</span>
              <span className="text-white/40">·</span>
              <span className="font-medium text-[#34D399] tabular-nums">{statusLabel}</span>
            </div>
          )}

          {session.phase === 'active' && session.networkQuality && (
            <div className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/30 px-2.5 py-1 backdrop-blur-md">
              <SignalQualityBars quality={session.networkQuality} />
            </div>
          )}

          {session.peerMuted && session.phase === 'active' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-black/40 px-2.5 py-1 text-[11px] font-medium text-[#FCD34D] backdrop-blur-md">
              <MicOff className="h-3 w-3" aria-hidden="true" />
              <span>{tx('صوت الطرف مكتوم', 'Peer muted')}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!isFinished && (
            <>
              <button
                type="button"
                onClick={() => void toggleBrowserFullscreen()}
                aria-label={isBrowserFullscreen ? tx('إنهاء ملء الشاشة', 'Exit fullscreen') : tx('ملء الشاشة الكامل', 'Fullscreen')}
                title={isBrowserFullscreen ? tx('إنهاء ملء الشاشة', 'Exit fullscreen') : tx('ملء الشاشة الكامل', 'Fullscreen')}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/30 text-white/85 backdrop-blur-md transition-colors hover:bg-white/20 hover:text-white"
              >
                {isBrowserFullscreen ? (
                  <Minimize className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Maximize className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={onToggleMinimize}
                aria-label={tx('تصغير للعودة للمحادثة', 'Minimize to chat')}
                title={tx('تصغير للعودة للمحادثة', 'Minimize to chat')}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/30 text-white/85 backdrop-blur-md transition-colors hover:bg-white/20 hover:text-white"
              >
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
          {isFinished && (
            <button
              type="button"
              onClick={onDismissNotice}
              aria-label={tx('إغلاق', 'Close')}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/30 text-white/85 backdrop-blur-md transition-colors hover:bg-white/20 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Center Stage */}
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
        {!hasRemoteVideo && (
          <>
            <CallAvatar
              src={session.peerAvatar}
              initials={session.peerInitials}
              name={session.peerName}
              pulse={session.phase === 'calling' || session.phase === 'ringing'}
            />

            <h2
              className={`mt-7 max-w-[90vw] truncate text-[26px] font-bold tracking-[-0.02em] text-white sm:text-[32px] ${
                session.peerNumber && session.peerName === session.peerNumber ? 'tabular-nums' : ''
              }`}
              dir={session.peerNumber && session.peerName === session.peerNumber ? 'ltr' : undefined}
            >
              {session.peerName}
            </h2>

            {session.peerNumber && session.peerName !== session.peerNumber && (
              <p className="mt-1 text-[14px] text-white/65 tabular-nums" dir="ltr">
                {session.peerNumber}
              </p>
            )}

            <p
              className={`mt-3 text-[15px] font-medium tabular-nums ${
                session.phase === 'active'
                  ? 'text-[#34D399]'
                  : session.phase === 'unavailable'
                    ? 'text-[#FCA5A5]'
                    : 'text-[#93C5FD]'
              }`}
            >
              {statusLabel}
            </p>

            {session.peerCameraOff && isVideo && session.phase === 'active' && (
              <p className="mt-2 text-[12.5px] text-white/60">{tx('أوقف الطرف الآخر الكاميرا مؤقتاً', 'Camera turned off by peer')}</p>
            )}

            {autoplayBlocked && session.phase === 'active' && (
              <button
                type="button"
                onClick={handleResumeAudio}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-[#1D63ED] px-4 py-2 text-[12.5px] font-semibold text-white shadow-lg hover:bg-[#1652C9]"
              >
                <Volume2 className="h-4 w-4" aria-hidden="true" />
                <span>{tx('اضغط لتشغيل الصوت', 'Tap to enable audio')}</span>
              </button>
            )}
          </>
        )}

        {/* Mobile peer name + timer overlay when remote video fills viewport */}
        {hasRemoteVideo && (
          <div className="mt-auto mb-3 flex flex-col items-center sm:hidden">
            <h2 className="text-[18px] font-bold text-white drop-shadow">{session.peerName}</h2>
            <p className="text-[13px] font-medium text-[#34D399] tabular-nums drop-shadow">
              {statusLabel}
            </p>
          </div>
        )}

        {/* Floating Local PiP Video Preview when remote video is active */}
        {hasLocalVideo && (hasRemoteVideo || session.phase === 'active') && (
          <div className="absolute bottom-4 end-4 z-20 h-36 w-24 overflow-hidden rounded-2xl border-2 border-white/25 bg-[#0B1220] shadow-2xl sm:bottom-6 sm:end-6 sm:h-48 sm:w-36">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full object-cover ${
                session.facingMode !== 'environment' ? 'scale-x-[-1]' : ''
              }`}
            />
          </div>
        )}
      </div>

      {/* Bottom Floating Control Dock */}
      <footer className="relative z-20 flex shrink-0 items-center justify-center px-4 pb-8 pt-4 sm:pb-10">
        {isFinished ? (
          <button
            type="button"
            onClick={onDismissNotice}
            className="inline-flex h-11 items-center justify-center rounded-full border border-white/20 bg-white/15 px-8 text-[14px] font-semibold text-white backdrop-blur-md transition-colors hover:bg-white/25"
          >
            {tx('إغلاق', 'Close')}
          </button>
        ) : (
          <div className="inline-flex items-center gap-3 rounded-full border border-white/15 bg-black/40 px-4 py-2.5 backdrop-blur-xl sm:gap-4 sm:px-5 sm:py-3">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={session.muted ? tx('إلغاء كتم الصوت', 'Unmute') : tx('كتم الصوت', 'Mute')}
              title={session.muted ? tx('إلغاء كتم الصوت', 'Unmute') : tx('كتم الصوت', 'Mute')}
              className={`inline-flex h-13 w-13 items-center justify-center rounded-full transition-all sm:h-14 sm:w-14 ${
                session.muted
                  ? 'bg-white text-[#0D1117] hover:bg-white/90'
                  : 'bg-white/15 text-white hover:bg-white/25'
              }`}
            >
              {session.muted ? (
                <MicOff className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
              ) : (
                <Mic className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
              )}
            </button>

            {!isVideo && onToggleSpeaker && (
              <button
                type="button"
                onClick={() => {
                  handleResumeAudio();
                  onToggleSpeaker();
                }}
                aria-label={session.speakerOn ? tx('إيقاف مكبر الصوت', 'Turn off speaker') : tx('تشغيل مكبر الصوت', 'Turn on speaker')}
                title={session.speakerOn ? tx('مكبر الصوت مفعّل', 'Speaker on') : tx('تشغيل مكبر الصوت', 'Turn on speaker')}
                className={`inline-flex h-13 w-13 items-center justify-center rounded-full transition-all sm:h-14 sm:w-14 ${
                  session.speakerOn
                    ? 'bg-white text-[#0D1117] hover:bg-white/90'
                    : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                {session.speakerOn ? (
                  <Volume2 className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
                ) : (
                  <Volume1 className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
                )}
              </button>
            )}

            {isVideo && (
              <button
                type="button"
                onClick={onToggleCamera}
                aria-label={session.cameraOff ? tx('تشغيل الكاميرا', 'Turn on camera') : tx('إيقاف الكاميرا', 'Turn off camera')}
                title={session.cameraOff ? tx('تشغيل الكاميرا', 'Turn on camera') : tx('إيقاف الكاميرا', 'Turn off camera')}
                className={`inline-flex h-13 w-13 items-center justify-center rounded-full transition-all sm:h-14 sm:w-14 ${
                  session.cameraOff
                    ? 'bg-white text-[#0D1117] hover:bg-white/90'
                    : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                {session.cameraOff ? (
                  <VideoOff className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
                ) : (
                  <Video className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
                )}
              </button>
            )}

            {isVideo && onSwitchCamera && hasLocalVideo && (
              <button
                type="button"
                onClick={onSwitchCamera}
                aria-label={tx('تبديل الكاميرا', 'Switch camera')}
                title={tx('تبديل الكاميرا', 'Switch camera')}
                className="inline-flex h-13 w-13 items-center justify-center rounded-full bg-white/15 text-white transition-all hover:bg-white/25 sm:h-14 sm:w-14"
              >
                <SwitchCamera className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={onEnd}
              aria-label={tx('إنهاء المكالمة', 'End call')}
              title={tx('إنهاء المكالمة', 'End call')}
              className="inline-flex h-13 w-16 items-center justify-center rounded-full bg-[#DC2626] text-white shadow-[0_8px_24px_rgba(220,38,38,0.45)] transition-all hover:scale-[1.03] hover:bg-[#B91C1C] active:scale-95 sm:h-14 sm:w-[72px]"
            >
              <PhoneOff className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden="true" />
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}
