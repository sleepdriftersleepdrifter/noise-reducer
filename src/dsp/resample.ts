import type { Channels } from './types.ts';

const HALF = 24;
const STEPS = 512;

/** Windowed-sinc resampling. Returns the input itself if the rates match. */
export function resample(audio: Channels, from: number, to: number): Channels {
  if (from === to) return audio;
  const ratio = from / to;
  // When reducing the rate, lower the cutoff to avoid aliasing.
  const cutoff = Math.min(1, to / from) * 0.95;
  const reach = Math.ceil(HALF / cutoff);
  const table = new Float32Array(reach * STEPS + 2);
  for (let i = 0; i <= reach * STEPS; i++) {
    const x = i / STEPS;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / reach);
    const a = Math.PI * x * cutoff;
    table[i] = cutoff * (x === 0 ? 1 : Math.sin(a) / a) * window;
  }
  return audio.map((input) => {
    const out = new Float32Array(Math.round(input.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const center = i * ratio;
      const first = Math.max(0, Math.ceil(center - reach));
      const last = Math.min(input.length - 1, Math.floor(center + reach));
      let sum = 0;
      for (let j = first; j <= last; j++) {
        const t = Math.abs(j - center) * STEPS;
        const k = t | 0;
        sum += input[j] * (table[k] + (table[k + 1] - table[k]) * (t - k));
      }
      out[i] = sum;
    }
    return out;
  });
}
