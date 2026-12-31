// Gentle, soft Web Audio API sound effects (zero external audio files, offline-ready).
// Tuned for warm kalimba/marimba-like sine+triangle envelopes at very gentle gain so cues
// feel pleasant and never loud or startling during quiet study sessions.

let audioCtx = null;

function getAudioContext(){
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try { audioCtx = new Ctx(); } catch (e) { return null; }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(ctx, freq, startOffset, duration, peakGain = 0.06, type = 'sine'){
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

// Gentle two-note rising chime (C5 -> E5)
export function playCorrectSfx(enabled = true){
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0, 0.16, 0.055, 'sine');
  playTone(ctx, 659.25, 0.075, 0.22, 0.06, 'sine');
}

// Extra-warm 3-note ascending arpeggio for combos (C5 -> E5 -> G5)
export function playComboSfx(enabled = true){
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0, 0.14, 0.05, 'sine');
  playTone(ctx, 659.25, 0.065, 0.16, 0.055, 'sine');
  playTone(ctx, 783.99, 0.13, 0.26, 0.065, 'triangle');
}

// Soft muted low wood-tap for wrong / don't know (gentle, never harsh buzz)
export function playSoftMissSfx(enabled = true){
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 293.66, 0, 0.13, 0.045, 'sine');
  playTone(ctx, 246.94, 0.07, 0.18, 0.04, 'sine');
}

// Soft flip/tap whisper for flashcard flip
export function playFlipSfx(enabled = true){
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 440, 0, 0.09, 0.035, 'sine');
}

// Gentle celebratory chord for round / daily goal completion (C5 -> E5 -> G5 -> C6)
export function playCompleteSfx(enabled = true){
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, 523.25, 0, 0.22, 0.05, 'sine');
  playTone(ctx, 659.25, 0.08, 0.24, 0.055, 'sine');
  playTone(ctx, 783.99, 0.16, 0.26, 0.055, 'sine');
  playTone(ctx, 1046.5, 0.24, 0.36, 0.06, 'triangle');
}
