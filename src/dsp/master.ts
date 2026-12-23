import { Biquad, highPass, lowPass } from './biquad.ts';
import { limit } from './limiter.ts';
import { musicLoudness, toLufs, weightedPower } from './loudness.ts';
import { clamp, dbToGain, powerToDb, type Channels } from './types.ts';

/** Loudness aimed for with the knob fully up; typical for music online. */
export const TARGET_LUFS = -14;
/** Phone recordings of soft playing can be 50 dB down, so allow a lot. */
const MAX_LIFT_DB = 60;

const CONTROL_SECONDS = 0.05;
const BLOCK = 32;

export interface MasterResult {
  /** Fraction of the time the limiter was working hard. */
  limited: number;
}

/**
 * One-knob mastering, in place. `amount` runs from 0 to 1.
 * At 0 only the safety limiter runs, and it does nothing unless audio would clip.
 */
export function master(audio: Channels, amount: number, rate = 48000): MasterResult {
  const e = clamp(amount, 0, 1);
  const loudness = e > 0 ? musicLoudness(audio, rate) : null;
  if (loudness !== null) {
    const goal = loudness + e * clamp(TARGET_LUFS - loudness, -12, MAX_LIFT_DB);
    level(audio, loudness, goal, e, rate);
    multiband(audio, goal, e, rate);
    // Levelling and compression shift the loudness a little; land on the goal.
    const after = musicLoudness(audio, rate);
    if (after !== null) {
      const trim = dbToGain(clamp(goal - after, -12, 12));
      for (const c of audio) for (let i = 0; i < c.length; i++) c[i] *= trim;
    }
  }
  return { limited: limit(audio, rate) };
}

/** Whole-file gain, plus slow lifting of quiet passages and quick taming of bumps. */
function level(audio: Channels, loudness: number, goal: number, e: number, rate: number): void {
  const step = Math.round(rate * CONTROL_SECONDS);
  const power = weightedPower(audio, step);
  const slow = smooth(power, Math.round(1.2 / CONTROL_SECONDS));
  const count = power.length;

  const ride = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const below = loudness - toLufs(slow[i]);
    // Full lift down to 14 dB under the music, fading out by 24 dB under, so
    // pauses and leftover noise are not pulled up.
    const isMusic = clamp((24 - below) / 10, 0, 1);
    // Compression turns the music down but not the pauses, so dip those to match.
    const pauseDip = clamp((below - 24) * 0.5, 0, 8);
    ride[i] = below > 0 ? Math.min(10, below * 0.6) * isMusic - pauseDip : Math.max(-6, below * 0.4);
  }
  const smoothRide = smooth(ride, Math.round(0.6 / CONTROL_SECONDS));

  // Knocks and handling noise far above the music are pulled back towards it.
  const duck = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    let above = 0;
    for (let j = Math.max(0, i - 1); j <= Math.min(count - 1, i + 1); j++) {
      above = Math.max(above, toLufs(power[j]) - loudness - 12);
    }
    duck[i] = -above;
  }

  const gains = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    gains[i] = goal - loudness + e * (smoothRide[i] + duck[i]);
  }
  for (let i = 0; i < audio[0].length; i++) {
    const position = clamp(i / step - 0.5, 0, count - 1);
    const a = Math.floor(position);
    const b = Math.min(a + 1, count - 1);
    const g = dbToGain(gains[a] + (gains[b] - gains[a]) * (position - a));
    for (const c of audio) c[i] *= g;
  }
}

/** Centred moving average, applied twice for a soft shape. */
function smooth(values: Float64Array, width: number): Float64Array {
  const reach = Math.max(1, width >> 1);
  let current = values;
  for (let pass = 0; pass < 2; pass++) {
    const sums = new Float64Array(current.length + 1);
    for (let i = 0; i < current.length; i++) sums[i + 1] = sums[i] + current[i];
    const next = new Float64Array(current.length);
    for (let i = 0; i < current.length; i++) {
      const a = Math.max(0, i - reach);
      const b = Math.min(current.length, i + reach + 1);
      next[i] = (sums[b] - sums[a]) / (b - a);
    }
    current = next;
  }
  return current;
}

// Threshold is relative to the loudness goal; boost is at full amount.
const BANDS = [
  { threshold: -8, ratio: 2.5, attack: 0.03, release: 0.2, boost: 1.5 },
  { threshold: -10, ratio: 2, attack: 0.015, release: 0.15, boost: 0 },
  { threshold: -16, ratio: 2, attack: 0.005, release: 0.1, boost: 2 },
];
const LOW_CROSSOVER = 180;
const HIGH_CROSSOVER = 3200;

/** Evens out lows, mids and highs separately, for a fuller sound. */
function multiband(audio: Channels, goal: number, e: number, rate: number): void {
  const pair = (c: ReturnType<typeof lowPass>) => [new Biquad(c), new Biquad(c)] as const;
  const filters = audio.map(() => ({
    low: pair(lowPass(LOW_CROSSOVER, rate)),
    rest: pair(highPass(LOW_CROSSOVER, rate)),
    mid: pair(lowPass(HIGH_CROSSOVER, rate)),
    high: pair(highPass(HIGH_CROSSOVER, rate)),
    // Gives the low band the same phase shift the other two get from their split.
    alignLow: pair(lowPass(HIGH_CROSSOVER, rate)),
    alignHigh: pair(highPass(HIGH_CROSSOVER, rate)),
  }));
  const run = (f: readonly [Biquad, Biquad], x: number) => f[1].next(f[0].next(x));

  const split = audio.map(() => BANDS.map(() => new Float32Array(BLOCK)));
  const state = BANDS.map((b) => ({
    attack: Math.exp(-BLOCK / (rate * b.attack)),
    release: Math.exp(-BLOCK / (rate * b.release)),
    reduction: 0,
    gain: dbToGain(b.boost * e),
  }));

  const length = audio[0].length;
  for (let start = 0; start < length; start += BLOCK) {
    const size = Math.min(BLOCK, length - start);
    for (let c = 0; c < audio.length; c++) {
      const f = filters[c];
      const [low, mid, high] = split[c];
      for (let i = 0; i < size; i++) {
        const x = audio[c][start + i];
        const l = run(f.low, x);
        const r = run(f.rest, x);
        low[i] = run(f.alignLow, l) + run(f.alignHigh, l);
        mid[i] = run(f.mid, r);
        high[i] = run(f.high, r);
        audio[c][start + i] = 0;
      }
    }
    for (let b = 0; b < BANDS.length; b++) {
      const band = BANDS[b];
      const s = state[b];
      let sum = 0;
      for (let c = 0; c < audio.length; c++) {
        const x = split[c][b];
        for (let i = 0; i < size; i++) sum += x[i] * x[i];
      }
      const over = Math.max(0, powerToDb(sum / size) - (goal + band.threshold));
      const wanted = over * (1 - 1 / (1 + (band.ratio - 1) * e));
      const coefficient = wanted > s.reduction ? s.attack : s.release;
      s.reduction = wanted + (s.reduction - wanted) * coefficient;
      const target = dbToGain(band.boost * e - s.reduction);
      const slope = (target - s.gain) / size;
      for (let c = 0; c < audio.length; c++) {
        const x = split[c][b];
        const y = audio[c];
        for (let i = 0; i < size; i++) y[start + i] += x[i] * (s.gain + slope * (i + 1));
      }
      s.gain = target;
    }
  }
}
