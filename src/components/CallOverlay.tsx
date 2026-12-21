import { useEffect, useRef } from 'react';
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type { CallType } from '../lib/useRealtime';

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
  minimized: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
}

interface CallOverlayProps {
  session: ActiveCallSession | null;
  onAccept: () => void;
  onReject: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onToggleMinimize: () => void;
  onDismissNotice: () => void;
}

function formatCallDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function CallAvatar({
  src,
  initials,
  name,
  sizeClass = 'h-20 w-20',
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
            className="animate-call-ring pointer-events-none absolute -inset-3 rounded-full border border-[#3B82FF]/45"
            aria-hidden="true"
          />
          <span
            className="animate-call-ring-delayed pointer-events-none absolute -inset-7 rounded-full border border-[#3B82FF]/25"
            aria-hidden="true"
          />
        </>
      )}
      {src ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          className={`${sizeClass} relative z-10 rounded-full border-2 border-white/15 object-cover object-top shadow-xl`}
        />
      ) : (
        <span
          className={`${sizeClass} relative z-10 inline-flex items-center justify-center rounded-full border-2 border-white/15 bg-gradient-to-br from-[#2563EB] to-[#1E3A8A] text-[24px] font-bold text-white shadow-xl`}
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
  onToggleMinimize,
  onDismissNotice,
}: CallOverlayProps) {
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const stream = session?.remoteStream ?? null;
    if (remoteAudioRef.current) {
      if (remoteAudioRef.current.srcObject !== stream) {
        remoteAudioRef.current.srcObject = stream;
      }
      if (stream) {
        void remoteAudioRef.current.play().catch(() => {});
      }
    }
    if (remoteVideoRef.current) {
      if (remoteVideoRef.current.srcObject !== stream) {
        remoteVideoRef.current.srcObject = stream;
      }
      if (stream) {
        void remoteVideoRef.current.play().catch(() => {});
      }
    }
  }, [session?.remoteStream, session?.minimized, session?.callType]);

  useEffect(() => {
    const stream = session?.localStream ?? null;
    if (localVideoRef.current) {
      if (localVideoRef.current.srcObject !== stream) {
        localVideoRef.current.srcObject = stream;
      }
      if (stream) {
        void localVideoRef.current.play().catch(() => {});
      }
    }
  }, [session?.localStream, session?.minimized, session?.cameraOff]);

  if (!session || session.phase === 'idle') return null;

  const isVideo = session.callType === 'video';
  const hasRemoteVideo =
    isVideo &&
    Boolean(
      session.remoteStream &&
        session.remoteStream.getVideoTracks().some((t) => t.readyState === 'live')
    );
  const hasLocalVideo =
    isVideo &&
    !session.cameraOff &&
    Boolean(
      session.localStream &&
        session.localStream.getVideoTracks().some((t) => t.readyState === 'live')
    );

  // Incoming call floating prompt (compact, sleek, unmistakable)
  if (session.phase === 'incoming') {
    return (
      <div
        className="fixed inset-x-0 top-4 z-[60] flex justify-center px-4"
        role="alertdialog"
        aria-modal="false"
        aria-label="مكالمة واردة"
      >
        <div className="animate-modal-enter flex w-full max-w-[390px] items-center justify-between gap-3 rounded-2xl border border-white/15 bg-[#0D1526]/95 p-3.5 text-white shadow-[0_24px_56px_-12px_rgba(7,12,24,0.65)] backdrop-blur-xl">
          <div className="flex min-w-0 items-center gap-3">
            <CallAvatar
              src={session.peerAvatar}
              initials={session.peerInitials}
              name={session.peerName}
              sizeClass="h-11 w-11"
              pulse
            />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-[#7EB0FF]">
                {isVideo ? (
                  <Video className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <PhoneIncoming className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{isVideo ? 'مكالمة فيديو واردة' : 'مكالمة صوتية واردة'}</span>
              </p>
              <p
                className="mt-0.5 truncate text-[14px] font-semibold text-white"
                dir={session.peerNumber && session.peerName === session.peerNumber ? 'ltr' : undefined}
              >
                {session.peerName}
              </p>
              {session.peerNumber && session.peerName !== session.peerNumber && (
                <p className="text-[11px] text-white/60 tabular-nums" dir="ltr">
                  {session.peerNumber}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onReject}
              aria-label="رفض المكالمة"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#DC2626] text-white transition-transform hover:scale-105 hover:bg-[#B91C1C] active:scale-95"
            >
              <PhoneOff className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onAccept}
              aria-label="الرد على المكالمة"
              className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#10B981] text-white transition-transform hover:scale-105 hover:bg-[#059669] active:scale-95"
            >
              {isVideo ? (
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

  // Minimized active call floating dock
  if (session.minimized && (session.phase === 'active' || session.phase === 'connecting' || session.phase === 'ringing' || session.phase === 'calling')) {
    return (
      <>
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
        <div
          className="fixed left-4 top-14 z-[60] flex items-center gap-3 rounded-full border border-white/15 bg-[#0D1526]/95 py-1.5 pl-2 pr-3 text-white shadow-[0_16px_38px_-10px_rgba(7,12,24,0.55)] backdrop-blur-xl"
          role="region"
          aria-label="مكالمة نشطة"
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              session.phase === 'active' ? 'bg-[#10B981]' : 'animate-pulse bg-[#60A5FA]'
            }`}
            aria-hidden="true"
          />
          <div className="min-w-0 max-w-[140px]">
            <p className="truncate text-[12px] font-semibold leading-tight">{session.peerName}</p>
            <p className="text-[11px] leading-tight text-white/65 tabular-nums">
              {session.phase === 'active'
                ? formatCallDuration(session.durationSec)
                : session.phase === 'ringing'
                  ? 'يرن...'
                  : 'جاري الاتصال...'}
            </p>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={session.muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                session.muted ? 'bg-white/25 text-white' : 'bg-white/10 text-white/85 hover:bg-white/20'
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
              aria-label="توسيع شاشة المكالمة"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/85 hover:bg-white/20"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onEnd}
              aria-label="إنهاء المكالمة"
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
      ? 'جاري بدء المكالمة...'
      : session.phase === 'ringing'
        ? 'يرن الآن...'
        : session.phase === 'connecting'
          ? 'جاري ربط الصوت والفيديو...'
          : session.phase === 'active'
            ? formatCallDuration(session.durationSec)
            : session.phase === 'unavailable'
              ? 'تعذر إتمام المكالمة'
              : 'انتهت المكالمة');

  const isFinished = session.phase === 'unavailable' || session.phase === 'ended';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#070D19]/80 p-3 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={isVideo ? 'مكالمة فيديو' : 'مكالمة صوتية'}
    >
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      <div className="animate-modal-enter relative flex h-full max-h-[620px] w-full max-w-[820px] flex-col overflow-hidden rounded-[24px] border border-white/12 bg-gradient-to-b from-[#0E182B] to-[#080E1B] text-white shadow-[0_32px_90px_-20px_rgba(0,0,0,0.75)]">
        {/* Top bar */}
        <div className="relative z-20 flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2 text-[12px] text-white/75">
            {isVideo ? (
              <Video className="h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
            ) : (
              <Phone className="h-4 w-4 shrink-0 text-[#60A5FA]" aria-hidden="true" />
            )}
            <span className="truncate font-medium">
              {isVideo ? 'مكالمة فيديو مشفرة' : 'مكالمة صوتية مشفرة'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {!isFinished && (
              <button
                type="button"
                onClick={onToggleMinimize}
                aria-label="تصغير نافذة المكالمة"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
              >
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            {isFinished && (
              <button
                type="button"
                onClick={onDismissNotice}
                aria-label="إغلاق"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Center Stage */}
        <div className="relative flex flex-1 flex-col items-center justify-center overflow-hidden px-5 py-6">
          {/* Remote Video Stream (fills stage when active) */}
          {hasRemoteVideo && (
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}

          {/* Subtle scrim when remote video is playing so overlay text stays crisp */}
          {hasRemoteVideo && (
            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#080E1B]/85 via-transparent to-[#080E1B]/55"
              aria-hidden="true"
            />
          )}

          {/* Caller Avatar & Status */}
          <div
            className={`relative z-10 flex flex-col items-center text-center ${
              hasRemoteVideo ? 'mt-auto mb-4' : ''
            }`}
          >
            {!hasRemoteVideo && (
              <div className="mb-6">
                <CallAvatar
                  src={session.peerAvatar}
                  initials={session.peerInitials}
                  name={session.peerName}
                  sizeClass="h-24 w-24"
                  pulse={session.phase === 'calling' || session.phase === 'ringing'}
                />
              </div>
            )}

            <h2
              className={`text-[20px] font-bold tracking-[-0.01em] text-white sm:text-[22px] ${
                session.peerNumber && session.peerName === session.peerNumber ? 'tabular-nums' : ''
              }`}
              dir={session.peerNumber && session.peerName === session.peerNumber ? 'ltr' : undefined}
            >
              {session.peerName}
            </h2>

            {session.peerNumber && session.peerName !== session.peerNumber && (
              <p className="mt-0.5 text-[12px] text-white/60 tabular-nums" dir="ltr">
                {session.peerNumber}
              </p>
            )}

            <p
              className={`mt-2 text-[13px] font-medium tabular-nums ${
                session.phase === 'active'
                  ? 'text-[#34D399]'
                  : session.phase === 'unavailable'
                    ? 'text-[#FCA5A5]'
                    : 'text-[#93C5FD]'
              }`}
            >
              {statusLabel}
            </p>
          </div>

          {/* Local PiP Video Preview */}
          {hasLocalVideo && (
            <div className="absolute bottom-4 left-4 z-20 h-28 w-20 overflow-hidden rounded-xl border border-white/20 bg-[#0B1220] shadow-2xl sm:h-36 sm:w-28">
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full scale-x-[-1] object-cover"
              />
            </div>
          )}
        </div>

        {/* Bottom Controls */}
        <div className="relative z-20 flex items-center justify-center gap-3 px-5 py-5">
          {isFinished ? (
            <button
              type="button"
              onClick={onDismissNotice}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-white/15 px-6 text-[13px] font-medium text-white transition-colors hover:bg-white/25"
            >
              إغلاق
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={session.muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
                title={session.muted ? 'إلغاء كتم الصوت' : 'كتم الصوت'}
                className={`inline-flex h-12 w-12 items-center justify-center rounded-full transition-all ${
                  session.muted
                    ? 'bg-white text-[#0D1117] hover:bg-white/90'
                    : 'bg-white/12 text-white hover:bg-white/22'
                }`}
              >
                {session.muted ? (
                  <MicOff className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Mic className="h-5 w-5" aria-hidden="true" />
                )}
              </button>

              {isVideo && (
                <button
                  type="button"
                  onClick={onToggleCamera}
                  aria-label={session.cameraOff ? 'تشغيل الكاميرا' : 'إيقاف الكاميرا'}
                  title={session.cameraOff ? 'تشغيل الكاميرا' : 'إيقاف الكاميرا'}
                  className={`inline-flex h-12 w-12 items-center justify-center rounded-full transition-all ${
                    session.cameraOff
                      ? 'bg-white text-[#0D1117] hover:bg-white/90'
                      : 'bg-white/12 text-white hover:bg-white/22'
                  }`}
                >
                  {session.cameraOff ? (
                    <VideoOff className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Video className="h-5 w-5" aria-hidden="true" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onEnd}
                aria-label="إنهاء المكالمة"
                title="إنهاء المكالمة"
                className="inline-flex h-12 w-14 items-center justify-center rounded-full bg-[#DC2626] text-white shadow-lg transition-all hover:scale-[1.03] hover:bg-[#B91C1C] active:scale-95"
              >
                <PhoneOff className="h-5 w-5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
