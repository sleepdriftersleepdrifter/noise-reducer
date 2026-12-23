import type { Channels } from './types.ts';

/** -1 dB below full scale, leaving room for AAC encoding to overshoot. */
export const CEILING = 10 ** (-1 / 20);

const TAPS = 16;
/** Interpolates 3 points between samples (4x), where analogue peaks can hide. */
const PHASES = [0.25, 0.5, 0.75].map((offset) => {
  const h = new Float32Array(TAPS);
  let sum = 0;
  for (let i = 0; i < TAPS; i++) {
    const x = i - (TAPS / 2 - 1) - offset;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2));
    h[i] = (Math.sin(Math.PI * x) / (Math.PI * x)) * window;
    sum += h[i];
  }
  return h.map((v) => v / sum);
});

/** Largest value the waveform reaches between sample i and i + 1. */
function peakAt(x: Float32Array, i: number): number {
  let peak = Math.abs(x[i]);
  const start = i - (TAPS / 2 - 1);
  for (const h of PHASES) {
    let y = 0;
    for (let t = 0; t < TAPS; t++) y += h[t] * (x[start + t] ?? 0);
    peak = Math.max(peak, Math.abs(y));
  }
  return peak;
}

export function truePeak(audio: Channels): number {
  let peak = 0;
  for (const c of audio) for (let i = 0; i < c.length; i++) peak = Math.max(peak, peakAt(c, i));
  return peak;
}

/**
 * Look-ahead limiter, in place. Eases the level down just before a peak arrives
 * instead of clipping it. Audio already under the ceiling is left untouched.
 * Returns the fraction of time it was reducing by more than 3 dB.
 */
export function limit(audio: Channels, rate = 48000): number {
  const length = audio[0].length;
  const ahead = Math.round(rate * 0.004);
  const release = Math.exp(-1 / (rate * 0.12));

  const needed = new Float32Array(length).fill(1);
  let active = false;
  for (const c of audio) {
    for (let i = 0; i < length; i++) {
      // Quiet samples cannot hide a peak near the ceiling; skip the costly check.
      if (Math.abs(c[i]) < 0.35 && Math.abs(c[i + 1] ?? 0) < 0.35) continue;
      const peak = peakAt(c, i);
      if (peak <= CEILING) continue;
      active = true;
      const g = CEILING / peak;
      if (g < needed[i]) needed[i] = g;
      if (i + 1 < length && g < needed[i + 1]) needed[i + 1] = g;
    }
  }
  if (!active) return 0;

  // Minimum over the next `ahead` samples, using a monotonic queue.
  const queue = new Int32Array(length);
  let head = 0;
  let tail = 0;
  // Averaging that minimum over the same span gives a smooth ramp that is
  // guaranteed to have reached the needed gain by the time the peak arrives.
  const history = new Float32Array(ahead + 1).fill(1);
  let sum = ahead + 1;
  let held = 1;
  let reduced = 0;
  for (let i = -ahead; i < length; i++) {
    const incoming = i + ahead;
    if (incoming < length) {
      while (tail > head && needed[queue[tail - 1]] >= needed[incoming]) tail--;
      queue[tail++] = incoming;
    }
    while (head < tail && queue[head] < i) head++;
    const minimum = head < tail ? needed[queue[head]] : 1;
    held = Math.min(minimum, 1 - (1 - held) * release);
    const slot = (i + ahead) % (ahead + 1);
    sum += held - history[slot];
    history[slot] = held;
    if (i < 0) continue;
    const g = Math.min(1, sum / (ahead + 1));
    if (g < 0.708) reduced++;
    for (const c of audio) c[i] *= g;
  }
  // Rounding and fast gain changes can leave a hair over; make it exact.
  for (const c of audio) {
    for (let i = 0; i < length; i++) c[i] = Math.max(-CEILING, Math.min(CEILING, c[i]));
  }
  return reduced / length;
}
