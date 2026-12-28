// Pure Web Audio API sound engine for Salmy notifications and call ringtones.
// Zero external MP3 dependencies — warm, clean, modern acoustic chimes.

export type NotificationToneId =
  | 'glass'
  | 'droplet'
  | 'aurora'
  | 'bell'
  | 'pulse'
  | 'whisper'
  | 'crystal'
  | 'breeze';

export type RingtoneId =
  | 'horizon'
  | 'classic'
  | 'marimba'
  | 'midnight'
  | 'sunrise';

export interface ToneOption<T extends string> {
  id: T;
  label: string;
  description: string;
  labelEn: string;
  descriptionEn: string;
}

export const NOTIFICATION_TONES: ReadonlyArray<ToneOption<NotificationToneId>> = [
  { id: 'glass', label: 'زجاجي', description: 'نغمة ثنائية دافئة وواضحة', labelEn: 'Glass', descriptionEn: 'Warm, crisp two-note chime' },
  { id: 'droplet', label: 'قطرة', description: 'صوت قطرة ماء ناعم وصاعد', labelEn: 'Droplet', descriptionEn: 'Soft rising water droplet' },
  { id: 'aurora', label: 'شفق', description: 'ثلاث نغمات متناغمة ومشرقة', labelEn: 'Aurora', descriptionEn: 'Bright three-note harmony' },
  { id: 'bell', label: 'جرس', description: 'رنين جرس خفيف ونقي', labelEn: 'Bell', descriptionEn: 'Light, clear bell ring' },
  { id: 'pulse', label: 'نبضة', description: 'نقرة عصرية مزدوجة سريعة', labelEn: 'Pulse', descriptionEn: 'Modern quick double tap' },
  { id: 'whisper', label: 'همسة', description: 'ماريمبا هادئة بطبقة منخفضة', labelEn: 'Whisper', descriptionEn: 'Calm low-tone marimba' },
  { id: 'crystal', label: 'بلور', description: 'تتابع متلألئ بنبرة عالية', labelEn: 'Crystal', descriptionEn: 'Sparkling high sequence' },
  { id: 'breeze', label: 'نسيم', description: 'نغمة هابطة لطيفة ومريحة', labelEn: 'Breeze', descriptionEn: 'Gentle descending tone' },
];

export const RINGTONE_OPTIONS: ReadonlyArray<ToneOption<RingtoneId>> = [
  { id: 'horizon', label: 'أفق', description: 'تتابع بلوري دافئ ومميز', labelEn: 'Horizon', descriptionEn: 'Warm, distinct crystal loop' },
  { id: 'classic', label: 'كلاسيك', description: 'رنة هاتف عصرية هادئة', labelEn: 'Classic', descriptionEn: 'Calm modern phone ring' },
  { id: 'marimba', label: 'ماريمبا', description: 'لحن إيقاعي لطيف ومتجدد', labelEn: 'Marimba', descriptionEn: 'Upbeat rhythmic melody' },
  { id: 'midnight', label: 'سكون', description: 'أوتار ليلية ناعمة ومريحة', labelEn: 'Midnight', descriptionEn: 'Soft relaxing night chords' },
  { id: 'sunrise', label: 'إشراق', description: 'نغمات تصاعدية مشرقة', labelEn: 'Sunrise', descriptionEn: 'Bright ascending chimes' },
];

export interface SoundPreferences {
  notificationsEnabled: boolean;
  ringtoneEnabled: boolean;
  notificationTone: NotificationToneId;
  ringtone: RingtoneId;
}

const PREFS_STORAGE_KEY = 'numio_sound_prefs_v1';

const VALID_NOTIFICATION_TONES = new Set<string>(NOTIFICATION_TONES.map((t) => t.id));
const VALID_RINGTONES = new Set<string>(RINGTONE_OPTIONS.map((t) => t.id));

const DEFAULT_PREFS: SoundPreferences = {
  notificationsEnabled: true,
  ringtoneEnabled: true,
  notificationTone: 'glass',
  ringtone: 'horizon',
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
      notificationTone:
        typeof parsed.notificationTone === 'string' &&
        VALID_NOTIFICATION_TONES.has(parsed.notificationTone)
          ? (parsed.notificationTone as NotificationToneId)
          : DEFAULT_PREFS.notificationTone,
      ringtone:
        typeof parsed.ringtone === 'string' && VALID_RINGTONES.has(parsed.ringtone)
          ? (parsed.ringtone as RingtoneId)
          : DEFAULT_PREFS.ringtone,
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
  filter.frequency.setValueAtTime(Math.min(5200, freq * 4.5), startTime);

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(gainPeak, startTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(startTime + duration + 0.03);
}

function playSlideTone(
  ctx: AudioContext,
  fromFreq: number,
  toFreq: number,
  startTime: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine'
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(fromFreq, startTime);
  osc.frequency.exponentialRampToValueAtTime(toFreq, startTime + duration * 0.72);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(gainPeak, startTime + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + duration + 0.025);
}

function renderNotificationTone(ctx: AudioContext, tone: NotificationToneId): void {
  const now = ctx.currentTime + 0.01;
  switch (tone) {
    case 'droplet':
      playSlideTone(ctx, 480, 1080, now, 0.22, 0.12, 'sine');
      playTone(ctx, 1180, now + 0.04, 0.16, 0.035, 'triangle');
      break;
    case 'aurora':
      playTone(ctx, 698.46, now, 0.28, 0.095, 'sine'); // F5
      playTone(ctx, 880.0, now + 0.085, 0.3, 0.1, 'sine'); // A5
      playTone(ctx, 1046.5, now + 0.17, 0.42, 0.11, 'sine'); // C6
      playTone(ctx, 2093.0, now + 0.17, 0.26, 0.022, 'triangle');
      break;
    case 'bell':
      playTone(ctx, 1046.5, now, 0.52, 0.11, 'sine');
      playTone(ctx, 2093.0, now, 0.32, 0.045, 'sine', 3);
      playTone(ctx, 3139.5, now, 0.18, 0.02, 'triangle', -4);
      break;
    case 'pulse':
      playTone(ctx, 880.0, now, 0.11, 0.1, 'sine');
      playTone(ctx, 1320.0, now, 0.08, 0.03, 'triangle');
      playTone(ctx, 880.0, now + 0.12, 0.16, 0.11, 'sine');
      playTone(ctx, 1760.0, now + 0.12, 0.11, 0.028, 'triangle');
      break;
    case 'whisper':
      playTone(ctx, 587.33, now, 0.24, 0.085, 'sine'); // D5
      playTone(ctx, 783.99, now + 0.08, 0.32, 0.075, 'sine'); // G5
      break;
    case 'crystal':
      playTone(ctx, 783.99, now, 0.22, 0.08, 'sine'); // G5
      playTone(ctx, 1567.98, now, 0.16, 0.028, 'triangle');
      playTone(ctx, 987.77, now + 0.065, 0.26, 0.085, 'sine'); // B5
      playTone(ctx, 1174.66, now + 0.13, 0.38, 0.095, 'sine'); // D6
      playTone(ctx, 2349.32, now + 0.13, 0.22, 0.022, 'triangle');
      break;
    case 'breeze':
      playTone(ctx, 1046.5, now, 0.26, 0.085, 'sine'); // C6
      playTone(ctx, 783.99, now + 0.1, 0.36, 0.095, 'sine'); // G5
      playTone(ctx, 1567.98, now + 0.1, 0.18, 0.02, 'triangle');
      break;
    case 'glass':
    default:
      // Soft harmonic two-note chime (E5 -> B5)
      playTone(ctx, 659.25, now, 0.28, 0.11, 'sine');
      playTone(ctx, 1318.5, now, 0.18, 0.035, 'triangle');
      playTone(ctx, 987.77, now + 0.095, 0.36, 0.12, 'sine');
      playTone(ctx, 1975.53, now + 0.095, 0.22, 0.025, 'triangle');
      break;
  }
}

/**
 * Plays the user's selected notification chime for incoming messages.
 */
export function playMessageNotification(
  force = false,
  toneOverride?: NotificationToneId
): void {
  const prefs = getSoundPreferences();
  if (!force && !prefs.notificationsEnabled) return;
  const ctx = getContext();
  if (!ctx) return;
  renderNotificationTone(ctx, toneOverride ?? prefs.notificationTone);
}

/**
 * Single fixed acoustic swoosh-pop played whenever a message is sent.
 */
export function playMessageSent(): void {
  const ctx = getContext();
  if (!ctx) return;
  const now = ctx.currentTime + 0.004;

  // 1) Crisp, airy swoosh transient (soft bandpass noise burst)
  try {
    const sampleCount = Math.floor(ctx.sampleRate * 0.045);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.6, now);
    filter.frequency.setValueAtTime(950, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + 0.04);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(0.032, now + 0.008);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.044);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.05);
  } catch {
    // Ignore buffer allocation failures on restricted environments
  }

  // 2) Warm rising body pop (tactile, unmistakable, never harsh)
  const bodyOsc = ctx.createOscillator();
  const bodyGain = ctx.createGain();
  bodyOsc.type = 'sine';
  bodyOsc.frequency.setValueAtTime(340, now);
  bodyOsc.frequency.exponentialRampToValueAtTime(760, now + 0.052);
  bodyOsc.frequency.exponentialRampToValueAtTime(860, now + 0.088);
  bodyGain.gain.setValueAtTime(0.0001, now);
  bodyGain.gain.linearRampToValueAtTime(0.075, now + 0.01);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);
  bodyOsc.connect(bodyGain);
  bodyGain.connect(ctx.destination);
  bodyOsc.start(now);
  bodyOsc.stop(now + 0.115);

  // 3) Subtle harmonic tail sparkle for modern polish
  const tailOsc = ctx.createOscillator();
  const tailGain = ctx.createGain();
  tailOsc.type = 'triangle';
  tailOsc.frequency.setValueAtTime(1046.5, now + 0.022);
  tailOsc.frequency.exponentialRampToValueAtTime(1318.5, now + 0.078);
  tailGain.gain.setValueAtTime(0.0001, now + 0.022);
  tailGain.gain.linearRampToValueAtTime(0.018, now + 0.032);
  tailGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.098);
  tailOsc.connect(tailGain);
  tailGain.connect(ctx.destination);
  tailOsc.start(now + 0.022);
  tailOsc.stop(now + 0.11);
}

function playRingMotif(ctx: AudioContext, ringtone: RingtoneId): void {
  const now = ctx.currentTime + 0.02;

  if (ringtone === 'classic') {
    for (const offset of [0, 0.48]) {
      playTone(ctx, 440, now + offset, 0.36, 0.075, 'sine');
      playTone(ctx, 480, now + offset, 0.36, 0.07, 'sine');
      playTone(ctx, 920, now + offset, 0.28, 0.022, 'triangle');
    }
    return;
  }

  if (ringtone === 'marimba') {
    const notes: Array<[number, number, number, number]> = [
      [587.33, 0.0, 0.22, 0.11], // D5
      [739.99, 0.13, 0.22, 0.1], // F#5
      [880.0, 0.26, 0.26, 0.12], // A5
      [739.99, 0.42, 0.2, 0.09],
      [987.77, 0.56, 0.32, 0.12], // B5
      [880.0, 0.78, 0.38, 0.1],
    ];
    for (const [freq, offset, dur, peak] of notes) {
      playTone(ctx, freq, now + offset, dur, peak, 'triangle');
      playTone(ctx, freq * 2, now + offset, dur * 0.5, peak * 0.2, 'sine');
    }
    return;
  }

  if (ringtone === 'midnight') {
    const notes: Array<[number, number, number, number]> = [
      [392.0, 0.0, 0.9, 0.08], // G4
      [493.88, 0.0, 0.9, 0.065], // B4
      [587.33, 0.22, 0.85, 0.075], // D5
      [783.99, 0.5, 0.95, 0.07], // G5
    ];
    for (const [freq, offset, dur, peak] of notes) {
      playTone(ctx, freq, now + offset, dur, peak, 'sine');
    }
    return;
  }

  if (ringtone === 'sunrise') {
    const notes: Array<[number, number, number, number]> = [
      [523.25, 0.0, 0.32, 0.09], // C5
      [659.25, 0.12, 0.32, 0.1], // E5
      [783.99, 0.24, 0.34, 0.11], // G5
      [1046.5, 0.36, 0.5, 0.12], // C6
      [987.77, 0.68, 0.3, 0.085], // B5
      [1174.66, 0.82, 0.58, 0.11], // D6
    ];
    for (const [freq, offset, dur, peak] of notes) {
      playTone(ctx, freq, now + offset, dur, peak, 'sine');
      playTone(ctx, freq * 2, now + offset, dur * 0.6, peak * 0.22, 'triangle', 3);
    }
    return;
  }

  // Default 'horizon': warm crystalline melodic arpeggio
  const notes: Array<[number, number, number, number]> = [
    [523.25, 0.0, 0.42, 0.1],
    [659.25, 0.14, 0.44, 0.11],
    [783.99, 0.28, 0.5, 0.12],
    [987.77, 0.42, 0.58, 0.11],
    [783.99, 0.85, 0.38, 0.085],
    [1046.5, 0.99, 0.65, 0.12],
  ];

  for (const [freq, offset, dur, peak] of notes) {
    playTone(ctx, freq, now + offset, dur, peak, 'sine');
    playTone(ctx, freq * 2, now + offset, dur * 0.65, peak * 0.24, 'triangle', 4);
  }
}

export function playRingtonePreview(toneOverride?: RingtoneId): void {
  const ctx = getContext();
  if (!ctx) return;
  const ringtone = toneOverride ?? getSoundPreferences().ringtone;
  playRingMotif(ctx, ringtone);
}

/**
 * Loops the user's selected incoming call ringtone until stopCallTones() is called.
 */
export function startIncomingRingtone(): void {
  stopCallTones();
  const prefs = getSoundPreferences();
  if (!prefs.ringtoneEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  playRingMotif(ctx, prefs.ringtone);
  ringInterval = window.setInterval(() => {
    const activeCtx = getContext();
    if (activeCtx) {
      playRingMotif(activeCtx, getSoundPreferences().ringtone);
    }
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
