import { Biquad, type Coefficients } from './biquad.ts';
import { powerToDb, quantileInPlace, type Channels } from './types.ts';

// K-weighting from ITU-R BS.1770, defined at 48 kHz.
const SHELF: Coefficients = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};
const HIGH_PASS: Coefficients = { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };

/** K-weighted power in consecutive windows of `size` samples. */
export function weightedPower(audio: Channels, size: number): Float64Array {
  const windows = Math.max(1, Math.ceil(audio[0].length / size));
  const out = new Float64Array(windows);
  for (const channel of audio) {
    const shelf = new Biquad(SHELF);
    const high = new Biquad(HIGH_PASS);
    for (let w = 0; w < windows; w++) {
      const end = Math.min(channel.length, (w + 1) * size);
      let sum = 0;
      for (let i = w * size; i < end; i++) {
        const y = high.next(shelf.next(channel[i]));
        sum += y * y;
      }
      out[w] += sum / Math.max(1, end - w * size);
    }
  }
  return out;
}

export const toLufs = (power: number) => powerToDb(power) - 0.691;

/**
 * Loudness of the music in LUFS, or null for silence.
 *
 * The standard "integrated" figure is an average, so one bump of the phone can
 * dominate a quiet recording. A quantile over the non-silent parts ignores it.
 */
export function musicLoudness(audio: Channels, rate = 48000): number | null {
  const power = weightedPower(audio, Math.round(rate * 0.4));
  const levels = Float64Array.from(power, toLufs);
  const loud = quantileInPlace(levels.slice(), 0.9);
  if (loud < -110) return null;
  return quantileInPlace(levels.filter((l) => l > loud - 20), 0.65);
}
