/**
 * Tactile Web Audio API sound synthesizer for the Frosted Lens dock,
 * Google Gemini AI bloom transitions & UI interactions.
 * Zero external audio files, zero latency, works offline across Web / Electron / Android WebView.
 */

const SOUND_PREF_KEY = 'gts_ui_sound_v1';
// Pentatonic crystal notes (D5, E5, G5, A5) for smooth musical progression across the dock tabs
const TAB_FREQS = [587.33, 659.25, 783.99, 880.0];

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function isUiSoundEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setUiSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_PREF_KEY, enabled ? 'on' : 'off');
  } catch {
    // ignore
  }
}

function triggerHaptic(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore
  }
}

/**
 * Crisp frosted-glass tick when the sliding lens glides over a tab icon.
 */
export function playLensSlideTick(tabIndex: number): void {
  triggerHaptic(8);
  if (!isUiSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const baseFreq = TAB_FREQS[Math.max(0, Math.min(TAB_FREQS.length - 1, tabIndex))] || 659.25;

    // Primary crystal sine transient
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 1.18, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.42, now + 0.036);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.048);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.052);

    // Subtle glass harmonic shimmer
    const overtone = ctx.createOscillator();
    const overGain = ctx.createGain();
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(baseFreq * 2.5, now);
    overGain.gain.setValueAtTime(0.0001, now);
    overGain.gain.linearRampToValueAtTime(0.032, now + 0.003);
    overGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);

    overtone.connect(overGain);
    overGain.connect(ctx.destination);
    overtone.start(now);
    overtone.stop(now + 0.028);
  } catch {
    // ignore audio synthesis failures
  }
}

/**
 * Liquid-glass droplet settle sound when tapping a tab or releasing the lens onto its slot.
 */
export function playLensSettleSound(tabIndex: number): void {
  triggerHaptic(12);
  if (!isUiSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const baseFreq = TAB_FREQS[Math.max(0, Math.min(TAB_FREQS.length - 1, tabIndex))] || 659.25;

    // Warm upward liquid pitch bend (classic glass droplet acoustic signature)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(baseFreq * 0.82, now);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq * 1.04, now + 0.042);
    osc1.frequency.exponentialRampToValueAtTime(baseFreq, now + 0.088);

    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.linearRampToValueAtTime(0.14, now + 0.006);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.1);

    // Soft upper octave bell air
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(baseFreq * 2.0, now + 0.006);
    gain2.gain.setValueAtTime(0.0001, now + 0.006);
    gain2.gain.linearRampToValueAtTime(0.042, now + 0.012);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.006);
    osc2.stop(now + 0.082);
  } catch {
    // ignore
  }
}

/**
 * Special Google Gemini-inspired ethereal crystalline bloom chime when entering AI.
 * Combines a warm upward harmonic swell with a sparkling Cadd9 crystal arpeggio (C5-E5-G5-D6)
 * plus a soft high-octave shimmer tail so entering AI feels distinct and alive.
 */
export function playAiEnterSound(): void {
  triggerHaptic([10, 28, 16]);
  if (!isUiSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    // 1. Warm luminous swell matching the expanding blue star bloom
    const swellOsc = ctx.createOscillator();
    const swellFilter = ctx.createBiquadFilter();
    const swellGain = ctx.createGain();
    swellOsc.type = 'triangle';
    swellOsc.frequency.setValueAtTime(329.63, now); // E4
    swellOsc.frequency.exponentialRampToValueAtTime(523.25, now + 0.22); // -> C5
    swellFilter.type = 'lowpass';
    swellFilter.frequency.setValueAtTime(900, now);
    swellFilter.frequency.exponentialRampToValueAtTime(2400, now + 0.22);

    swellGain.gain.setValueAtTime(0.0001, now);
    swellGain.gain.linearRampToValueAtTime(0.068, now + 0.055);
    swellGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

    swellOsc.connect(swellFilter);
    swellFilter.connect(swellGain);
    swellGain.connect(ctx.destination);
    swellOsc.start(now);
    swellOsc.stop(now + 0.36);

    // 2. Ascending crystalline Cadd9 star chime (C5 -> E5 -> G5 -> D6)
    const notes: Array<{ freq: number; delay: number; peak: number; dur: number }> = [
      { freq: 523.25, delay: 0.0, peak: 0.095, dur: 0.22 },
      { freq: 659.25, delay: 0.036, peak: 0.09, dur: 0.24 },
      { freq: 783.99, delay: 0.072, peak: 0.085, dur: 0.28 },
      { freq: 1174.66, delay: 0.112, peak: 0.09, dur: 0.36 },
    ];

    for (const n of notes) {
      const start = now + n.delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq * 0.992, start);
      osc.frequency.exponentialRampToValueAtTime(n.freq, start + 0.032);

      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(n.peak, start + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, start + n.dur);

      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + n.dur + 0.02);
    }

    // 3. Delicate starlight high-harmonic sparkle on the final bloom peak
    const sparkleStart = now + 0.125;
    const sparkleOsc = ctx.createOscillator();
    const sparkleGain = ctx.createGain();
    sparkleOsc.type = 'sine';
    sparkleOsc.frequency.setValueAtTime(2349.32, sparkleStart); // D7
    sparkleGain.gain.setValueAtTime(0.0001, sparkleStart);
    sparkleGain.gain.linearRampToValueAtTime(0.026, sparkleStart + 0.014);
    sparkleGain.gain.exponentialRampToValueAtTime(0.0001, sparkleStart + 0.28);

    sparkleOsc.connect(sparkleGain);
    sparkleGain.connect(ctx.destination);
    sparkleOsc.start(sparkleStart);
    sparkleOsc.stop(sparkleStart + 0.3);
  } catch {
    // ignore
  }
}

/**
 * Reverse gentle crystalline fold-back sound when exiting AI back to the main screen.
 */
export function playAiExitSound(): void {
  triggerHaptic(8);
  if (!isUiSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const notes: Array<{ freq: number; delay: number; peak: number; dur: number }> = [
      { freq: 1046.5, delay: 0.0, peak: 0.062, dur: 0.14 }, // C6
      { freq: 783.99, delay: 0.042, peak: 0.068, dur: 0.16 }, // G5
      { freq: 523.25, delay: 0.088, peak: 0.082, dur: 0.22 }, // C5
    ];

    for (const n of notes) {
      const start = now + n.delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, start);
      osc.frequency.exponentialRampToValueAtTime(n.freq * 0.985, start + n.dur);

      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(n.peak, start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, start + n.dur);

      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + n.dur + 0.02);
    }
  } catch {
    // ignore
  }
}

/**
 * Light tactile pop for inline segmented switches (今日 / 全部 / 星标).
 */
export function playSoftSwitchTick(): void {
  triggerHaptic(6);
  if (!isUiSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.032);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.085, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  } catch {
    // ignore
  }
}
