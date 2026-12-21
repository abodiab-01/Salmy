// Pure Web Audio API sound engine for Numio notifications and call ringtones.
// Zero external MP3 dependencies — warm, clean, modern acoustic chimes.

export interface SoundPreferences {
  notificationsEnabled: boolean;
  ringtoneEnabled: boolean;
  sendSoundEnabled: boolean;
}

const PREFS_STORAGE_KEY = 'numio_sound_prefs_v1';

const DEFAULT_PREFS: SoundPreferences = {
  notificationsEnabled: true,
  ringtoneEnabled: true,
  sendSoundEnabled: true,
};

let audioCtx: AudioContext | null = null;
let ringInterval: number | null = null;
let ringbackInterval: number | null = null;

export function getSoundPreferences(): SoundPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<SoundPreferences>;
    return {
      notificationsEnabled:
        typeof parsed.notificationsEnabled === 'boolean'
          ? parsed.notificationsEnabled
          : DEFAULT_PREFS.notificationsEnabled,
      ringtoneEnabled:
        typeof parsed.ringtoneEnabled === 'boolean'
          ? parsed.ringtoneEnabled
          : DEFAULT_PREFS.ringtoneEnabled,
      sendSoundEnabled:
        typeof parsed.sendSoundEnabled === 'boolean'
          ? parsed.sendSoundEnabled
          : DEFAULT_PREFS.sendSoundEnabled,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveSoundPreferences(prefs: SoundPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function unlockAudio(): void {
  getContext();
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startTime: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine',
  detuneCents = 0
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);
  if (detuneCents !== 0) {
    osc.detune.setValueAtTime(detuneCents, startTime);
  }

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(Math.min(4800, freq * 4.5), startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(gainPeak, startTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.03);
}

/**
 * Clean, modern two-note glass/marimba notification chime for incoming messages.
 */
export function playMessageNotification(force = false): void {
  if (!force && !getSoundPreferences().notificationsEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime + 0.01;
  // Soft harmonic two-note chime (E5 -> B5)
  playTone(ctx, 659.25, now, 0.28, 0.11, 'sine');
  playTone(ctx, 1318.5, now, 0.18, 0.035, 'triangle');
  playTone(ctx, 987.77, now + 0.095, 0.36, 0.12, 'sine');
  playTone(ctx, 1975.53, now + 0.095, 0.22, 0.025, 'triangle');
}

/**
 * Ultra-subtle tactile pop when sending a message.
 */
export function playMessageSent(force = false): void {
  if (!force && !getSoundPreferences().sendSoundEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime + 0.005;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(420, now);
  osc.frequency.exponentialRampToValueAtTime(620, now + 0.065);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.045, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.095);
}

function playRingMotif(ctx: AudioContext): void {
  const now = ctx.currentTime + 0.02;
  // Warm crystalline melodic ringtone arpeggio (C5 - E5 - G5 - B5 - D6 shimmer)
  const notes: Array<[number, number, number, number]> = [
    [523.25, 0.0, 0.42, 0.1],
    [659.25, 0.14, 0.44, 0.11],
    [783.99, 0.28, 0.5, 0.12],
    [987.77, 0.42, 0.58, 0.11],
    // Subtle echo motif
    [783.99, 0.85, 0.38, 0.085],
    [1046.5, 0.99, 0.65, 0.12],
  ];

  for (const [freq, offset, dur, peak] of notes) {
    playTone(ctx, freq, now + offset, dur, peak, 'sine');
    playTone(ctx, freq * 2, now + offset, dur * 0.65, peak * 0.24, 'triangle', 4);
  }
}

export function playRingtonePreview(): void {
  const ctx = getContext();
  if (!ctx) return;
  playRingMotif(ctx);
}

/**
 * Loops the melodic incoming call ringtone until stopCallTones() is called.
 */
export function startIncomingRingtone(): void {
  stopCallTones();
  if (!getSoundPreferences().ringtoneEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  playRingMotif(ctx);
  ringInterval = window.setInterval(() => {
    const activeCtx = getContext();
    if (activeCtx) playRingMotif(activeCtx);
  }, 2400);
}

function playRingbackPulse(ctx: AudioContext): void {
  const now = ctx.currentTime + 0.02;
  playTone(ctx, 440, now, 0.75, 0.045, 'sine');
  playTone(ctx, 554.37, now, 0.75, 0.032, 'sine');
}

/**
 * Soft modern outgoing ringback pulse while waiting for the peer to answer.
 */
export function startOutgoingRingback(): void {
  stopCallTones();
  if (!getSoundPreferences().ringtoneEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  playRingbackPulse(ctx);
  ringbackInterval = window.setInterval(() => {
    const activeCtx = getContext();
    if (activeCtx) playRingbackPulse(activeCtx);
  }, 2800);
}

export function stopCallTones(): void {
  if (ringInterval !== null) {
    window.clearInterval(ringInterval);
    ringInterval = null;
  }
  if (ringbackInterval !== null) {
    window.clearInterval(ringbackInterval);
    ringbackInterval = null;
  }
}

/**
 * Bright chime when a voice/video call connects.
 */
export function playCallConnected(): void {
  stopCallTones();
  const ctx = getContext();
  if (!ctx) return;
  const now = ctx.currentTime + 0.01;
  playTone(ctx, 523.25, now, 0.18, 0.08, 'sine');
  playTone(ctx, 783.99, now + 0.08, 0.28, 0.09, 'sine');
}

/**
 * Soft descending chime when a call ends or is declined.
 */
export function playCallEnded(): void {
  stopCallTones();
  const ctx = getContext();
  if (!ctx) return;
  const now = ctx.currentTime + 0.01;
  playTone(ctx, 523.25, now, 0.16, 0.075, 'sine');
  playTone(ctx, 392.0, now + 0.09, 0.24, 0.07, 'sine');
}
