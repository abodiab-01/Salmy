export interface CallRecordingResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
}

function pickSupportedMimeType(candidates: string[]): string {
  if (typeof MediaRecorder === 'undefined') return '';
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // ignore unsupported query
    }
  }
  return '';
}

function getBaseMimeType(mime: string, callType: 'audio' | 'video'): string {
  const clean = mime.split(';')[0].trim().toLowerCase();
  if (clean) return clean;
  return callType === 'video' ? 'video/webm' : 'audio/webm';
}

function drawContainedOrCovered(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  mode: 'contain' | 'cover'
): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;
  const videoRatio = vw / vh;
  const targetRatio = dw / dh;

  if (mode === 'cover') {
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (videoRatio > targetRatio) {
      sw = vh * targetRatio;
      sx = (vw - sw) / 2;
    } else {
      sh = vw / targetRatio;
      sy = (vh - sh) / 2;
    }
    ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }

  let rw = dw;
  let rh = dh;
  if (videoRatio > targetRatio) {
    rh = dw / videoRatio;
  } else {
    rw = dh * videoRatio;
  }
  const rx = dx + (dw - rw) / 2;
  const ry = dy + (dh - rh) / 2;
  ctx.drawImage(video, rx, ry, rw, rh);
}

export class ActiveCallRecorder {
  private readonly callType: 'audio' | 'video';
  private audioCtx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private silenceOsc: OscillatorNode | null = null;
  private silenceGain: GainNode | null = null;
  private audioSources = new Map<
    string,
    { track: MediaStreamTrack; source: MediaStreamAudioSourceNode }
  >();
  private canvas: HTMLCanvasElement | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private drawTimer: number | null = null;
  private localVideoEl: HTMLVideoElement | null = null;
  private remoteVideoEl: HTMLVideoElement | null = null;
  private localVideoTrackId: string | null = null;
  private remoteVideoTrackId: string | null = null;
  private canvasStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private selectedMime = '';
  private startedAtMs = 0;
  private stopped = false;
  private stopPromise: Promise<CallRecordingResult | null> | null = null;

  constructor(callType: 'audio' | 'video') {
    this.callType = callType;
  }

  start(localStream: MediaStream | null, remoteStream: MediaStream | null): boolean {
    if (this.recorder || this.stopped) return false;
    if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
      return false;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return false;

    try {
      const audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }
      const dest = audioCtx.createMediaStreamDestination();

      // Keep the destination audio track continuously active even when mic/remote mute
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = 1;
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();

      this.audioCtx = audioCtx;
      this.dest = dest;
      this.silenceOsc = osc;
      this.silenceGain = gain;

      this.syncAudioTracks(localStream, remoteStream);

      let combinedStream: MediaStream;
      if (this.callType === 'video') {
        const canvas = document.createElement('canvas');
        canvas.width = 960;
        canvas.height = 540;
        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) {
          this.cleanupResources();
          return false;
        }
        this.canvas = canvas;
        this.ctx2d = ctx2d;

        const remoteEl = document.createElement('video');
        remoteEl.muted = true;
        remoteEl.playsInline = true;
        remoteEl.autoplay = true;
        this.remoteVideoEl = remoteEl;

        const localEl = document.createElement('video');
        localEl.muted = true;
        localEl.playsInline = true;
        localEl.autoplay = true;
        this.localVideoEl = localEl;

        this.syncVideoElements(localStream, remoteStream);
        this.drawVideoFrame();
        this.drawTimer = window.setInterval(() => {
          this.drawVideoFrame();
        }, Math.round(1000 / 24));

        const canvasStream = canvas.captureStream(24);
        this.canvasStream = canvasStream;
        combinedStream = new MediaStream([
          ...canvasStream.getVideoTracks(),
          ...dest.stream.getAudioTracks(),
        ]);
        this.selectedMime = pickSupportedMimeType([
          'video/webm;codecs=vp8,opus',
          'video/webm;codecs=vp9,opus',
          'video/webm',
          'video/mp4',
        ]);
      } else {
        combinedStream = dest.stream;
        this.selectedMime = pickSupportedMimeType([
          'audio/webm;codecs=opus',
          'audio/webm',
          'audio/ogg;codecs=opus',
          'audio/ogg',
          'audio/mp4',
        ]);
      }

      let recorder: MediaRecorder;
      try {
        recorder = this.selectedMime
          ? new MediaRecorder(combinedStream, {
              mimeType: this.selectedMime,
              ...(this.callType === 'video'
                ? { videoBitsPerSecond: 700_000, audioBitsPerSecond: 64_000 }
                : { audioBitsPerSecond: 64_000 }),
            })
          : new MediaRecorder(combinedStream);
      } catch {
        recorder = new MediaRecorder(combinedStream);
      }

      this.chunks = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
        }
      };

      recorder.start(1000);
      this.recorder = recorder;
      this.startedAtMs = Date.now();
      return true;
    } catch {
      this.cleanupResources();
      return false;
    }
  }

  updateStreams(localStream: MediaStream | null, remoteStream: MediaStream | null): void {
    if (!this.recorder || this.stopped) return;
    this.syncAudioTracks(localStream, remoteStream);
    if (this.callType === 'video') {
      this.syncVideoElements(localStream, remoteStream);
    }
  }

  stop(): Promise<CallRecordingResult | null> {
    if (this.stopPromise) return this.stopPromise;
    this.stopped = true;

    const recorder = this.recorder;
    if (!recorder) {
      this.cleanupResources();
      this.stopPromise = Promise.resolve(null);
      return this.stopPromise;
    }

    const durationSec = Math.max(1, Math.round((Date.now() - this.startedAtMs) / 1000));
    const chosenMime = this.selectedMime || recorder.mimeType || '';

    this.stopPromise = new Promise<CallRecordingResult | null>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        const mimeType = getBaseMimeType(recorder.mimeType || chosenMime, this.callType);
        const blob = new Blob(this.chunks, { type: mimeType });
        this.chunks = [];
        this.recorder = null;
        this.cleanupResources();
        if (blob.size < 16) {
          resolve(null);
          return;
        }
        resolve({ blob, mimeType, durationSec });
      };

      const timeoutId = window.setTimeout(finish, 2500);

      if (recorder.state === 'inactive') {
        finish();
        return;
      }

      recorder.onstop = finish;
      try {
        recorder.requestData();
      } catch {
        // ignore if unsupported in current state
      }
      try {
        recorder.stop();
      } catch {
        finish();
      }
    });

    return this.stopPromise;
  }

  private syncAudioTracks(localStream: MediaStream | null, remoteStream: MediaStream | null): void {
    if (!this.audioCtx || !this.dest) return;
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => {});
    }

    const liveTrackIds = new Set<string>();
    const allTracks: MediaStreamTrack[] = [
      ...(localStream ? localStream.getAudioTracks() : []),
      ...(remoteStream ? remoteStream.getAudioTracks() : []),
    ];

    for (const track of allTracks) {
      if (track.readyState !== 'live') continue;
      liveTrackIds.add(track.id);
      if (this.audioSources.has(track.id)) continue;
      try {
        const singleStream = new MediaStream([track]);
        const source = this.audioCtx.createMediaStreamSource(singleStream);
        source.connect(this.dest);
        this.audioSources.set(track.id, { track, source });
      } catch {
        // ignore transient track attach errors
      }
    }

    for (const [trackId, entry] of this.audioSources.entries()) {
      if (!liveTrackIds.has(trackId) || entry.track.readyState !== 'live') {
        try {
          entry.source.disconnect();
        } catch {
          // ignore
        }
        this.audioSources.delete(trackId);
      }
    }
  }

  private syncVideoElements(localStream: MediaStream | null, remoteStream: MediaStream | null): void {
    const remoteTrack = remoteStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
    if (this.remoteVideoEl) {
      const nextId = remoteTrack?.id ?? null;
      if (nextId !== this.remoteVideoTrackId) {
        this.remoteVideoTrackId = nextId;
        this.remoteVideoEl.srcObject = remoteTrack ? new MediaStream([remoteTrack]) : null;
        if (remoteTrack) {
          void this.remoteVideoEl.play().catch(() => {});
        }
      }
    }

    const localTrack = localStream?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
    if (this.localVideoEl) {
      const nextId = localTrack?.id ?? null;
      if (nextId !== this.localVideoTrackId) {
        this.localVideoTrackId = nextId;
        this.localVideoEl.srcObject = localTrack ? new MediaStream([localTrack]) : null;
        if (localTrack) {
          void this.localVideoEl.play().catch(() => {});
        }
      }
    }
  }

  private drawVideoFrame(): void {
    const ctx = this.ctx2d;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.fillStyle = '#0B1220';
    ctx.fillRect(0, 0, width, height);

    const remoteEl = this.remoteVideoEl;
    const remoteTrack =
      remoteEl?.srcObject instanceof MediaStream ? remoteEl.srcObject.getVideoTracks()[0] : null;
    if (
      remoteEl &&
      remoteTrack &&
      remoteTrack.readyState === 'live' &&
      remoteTrack.enabled &&
      remoteEl.readyState >= 2 &&
      remoteEl.videoWidth > 0
    ) {
      drawContainedOrCovered(ctx, remoteEl, 0, 0, width, height, 'contain');
    } else {
      ctx.fillStyle = '#1E293B';
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, 46, 0, Math.PI * 2);
      ctx.fill();
    }

    const localEl = this.localVideoEl;
    const localTrack =
      localEl?.srcObject instanceof MediaStream ? localEl.srcObject.getVideoTracks()[0] : null;
    if (
      localEl &&
      localTrack &&
      localTrack.readyState === 'live' &&
      localTrack.enabled &&
      localEl.readyState >= 2 &&
      localEl.videoWidth > 0
    ) {
      const pipW = 224;
      const pipH = 126;
      const pipX = width - pipW - 20;
      const pipY = height - pipH - 20;
      ctx.fillStyle = '#020617';
      ctx.fillRect(pipX - 2, pipY - 2, pipW + 4, pipH + 4);
      drawContainedOrCovered(ctx, localEl, pipX, pipY, pipW, pipH, 'cover');
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.strokeRect(pipX, pipY, pipW, pipH);
    }
  }

  private cleanupResources(): void {
    if (this.drawTimer !== null) {
      window.clearInterval(this.drawTimer);
      this.drawTimer = null;
    }
    if (this.canvasStream) {
      for (const track of this.canvasStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.canvasStream = null;
    }
    if (this.localVideoEl) {
      this.localVideoEl.srcObject = null;
      this.localVideoEl = null;
    }
    if (this.remoteVideoEl) {
      this.remoteVideoEl.srcObject = null;
      this.remoteVideoEl = null;
    }
    this.localVideoTrackId = null;
    this.remoteVideoTrackId = null;
    this.canvas = null;
    this.ctx2d = null;

    for (const entry of this.audioSources.values()) {
      try {
        entry.source.disconnect();
      } catch {
        // ignore
      }
    }
    this.audioSources.clear();

    if (this.silenceOsc) {
      try {
        this.silenceOsc.stop();
        this.silenceOsc.disconnect();
      } catch {
        // ignore
      }
      this.silenceOsc = null;
    }
    if (this.silenceGain) {
      try {
        this.silenceGain.disconnect();
      } catch {
        // ignore
      }
      this.silenceGain = null;
    }
    if (this.dest) {
      for (const track of this.dest.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.dest = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
