import { FFT } from './fft.ts';
import { clamp, dbToGain, quantileInPlace, type Channels, type Progress } from './types.ts';

/**
 * Spectral noise reduction for music.
 *
 * Everything is offline, so gains can look both ways in time. A tone is easiest to
 * tell from noise by averaging along time; a note attack by averaging across
 * frequency. We measure both and keep whatever either one says is music.
 */

const FFT_SIZE = 4096;
const HOP = FFT_SIZE / 4;
const BINS = FFT_SIZE / 2 + 1;

/** Frames either side used when averaging along time (~100 ms each way). */
const TIME_REACH = 4;
/** Bins either side used when averaging across frequency (~120 Hz each way). */
const FREQ_REACH = 10;

/** Frames per noise-estimation block (~0.5 s). */
const BLOCK_FRAMES = 24;
/** Blocks either side considered when tracking the noise floor (~5 s each way). */
const BLOCK_REACH = 10;

/** Noise power per bin, either constant or changing block by block. */
export interface NoiseProfile {
  blocks: Float32Array[];
}

function makeWindow(): Float32Array {
  // Square-root Hann, used for both analysis and synthesis.
  const w = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) w[i] = Math.sin((Math.PI * i) / FFT_SIZE);
  return w;
}
const WINDOW = makeWindow();
/** Sum of the squared window over 4 overlapping frames. */
const OVERLAP_GAIN = 2;

const frameCount = (length: number) => Math.ceil(length / HOP) + 3;
/** Frame f starts here; the first frames begin before the audio does. */
const frameStart = (f: number) => (f - 3) * HOP;

/** Transforms two real signals at once by packing them into one complex FFT. */
class PairSpectrum {
  private readonly fft = new FFT(FFT_SIZE);
  readonly re = new Float32Array(FFT_SIZE);
  readonly im = new Float32Array(FFT_SIZE);

  analyze(a: Float32Array, b: Float32Array | undefined, start: number): void {
    const { re, im } = this;
    for (let i = 0; i < FFT_SIZE; i++) {
      const p = start + i;
      const inside = p >= 0 && p < a.length;
      re[i] = inside ? a[p] * WINDOW[i] : 0;
      im[i] = inside && b ? b[p] * WINDOW[i] : 0;
    }
    this.fft.forward(re, im);
  }

  /** Combined power of both signals. Accumulates into `out`. */
  addPower(out: Float32Array): void {
    const { re, im } = this;
    for (let k = 0; k < BINS; k++) {
      const m = (FFT_SIZE - k) & (FFT_SIZE - 1);
      out[k] += 0.5 * (re[k] * re[k] + im[k] * im[k] + re[m] * re[m] + im[m] * im[m]);
    }
  }

  synthesize(): void {
    this.fft.inverse(this.re, this.im);
  }
}

function framePower(spectrum: PairSpectrum, audio: Channels, start: number, out: Float32Array) {
  out.fill(0);
  for (let c = 0; c < audio.length; c += 2) {
    spectrum.analyze(audio[c], audio[c + 1], start);
    spectrum.addPower(out);
  }
}

/** Slides a quantile across frequency, which ignores narrow peaks such as notes. */
function acrossFrequency(input: Float32Array, q: number): Float32Array {
  const out = new Float32Array(BINS);
  let previousAt = 0;
  let previous = 0;
  for (let k = 0; k < BINS; ) {
    const reach = Math.round(clamp(k * 0.25, 4, 40));
    const value = quantileInPlace(
      input.slice(Math.max(0, k - reach), Math.min(BINS, k + reach + 1)),
      q,
    );
    if (k === 0) out[0] = value;
    for (let j = previousAt + 1; j <= k; j++) {
      out[j] = previous + ((value - previous) * (j - previousAt)) / (k - previousAt);
    }
    previousAt = k;
    previous = value;
    if (k === BINS - 1) break;
    k = Math.min(BINS - 1, k + Math.max(1, reach >> 2));
  }
  return out;
}

/**
 * Works out the noise without being told where it is.
 *
 * The broad hiss is tracked over time, because phones raise and lower it as they
 * adjust to the sound. Steady narrow lines (mains hum) are taken from the whole
 * recording, since over a few seconds a held note looks just like hum.
 */
export async function estimateNoise(audio: Channels, progress?: Progress): Promise<NoiseProfile> {
  const frames = frameCount(audio[0].length);
  const spectrum = new PairSpectrum();
  const power = new Float32Array(BINS);
  const averages: Float32Array[] = [];

  // Skip partly empty frames at the ends; they would look like silence.
  const first = Math.min(3, frames - 1);
  const last = Math.max(first + 1, frames - 4);
  for (let f = first; f < last; f += BLOCK_FRAMES) {
    const end = Math.min(f + BLOCK_FRAMES, last);
    // A short leftover block is too erratic to use, unless it is all there is.
    if (end - f < BLOCK_FRAMES / 2 && averages.length > 0) break;
    const sum = new Float32Array(BINS);
    for (let g = f; g < end; g++) {
      framePower(spectrum, audio, frameStart(g), power);
      for (let k = 0; k < BINS; k++) sum[k] += power[k] / (end - f);
    }
    averages.push(sum);
    await progress?.((end - first) / (last - first));
  }

  // Digital silence says nothing about the noise, so leave it out.
  const total = (b: Float32Array) => b.reduce((s, x) => s + x, 0);
  const audible = averages.filter((b) => total(b) > 1e-9);
  if (audible.length === 0) return { blocks: [new Float32Array(BINS)] };

  const column = new Float32Array(audible.length);
  const overall = new Float32Array(BINS);
  for (let k = 0; k < BINS; k++) {
    for (let b = 0; b < audible.length; b++) column[b] = audible[b][k];
    overall[k] = quantileInPlace(column, 0.1);
  }
  const overallBroad = acrossFrequency(overall, 0.4);

  const blocks: Float32Array[] = [];
  const local = new Float32Array(BINS);
  for (let b = 0; b < averages.length; b++) {
    const near = averages
      .slice(Math.max(0, b - BLOCK_REACH), b + BLOCK_REACH + 1)
      .filter((x) => total(x) > 1e-9);
    if (near.length === 0) {
      blocks.push(new Float32Array(BINS));
      continue;
    }
    const nearColumn = new Float32Array(near.length);
    for (let k = 0; k < BINS; k++) {
      for (let i = 0; i < near.length; i++) nearColumn[i] = near[i][k];
      local[k] = quantileInPlace(nearColumn, 0.3);
    }
    const broad = acrossFrequency(local, 0.4);
    const noise = new Float32Array(BINS);
    for (let k = 0; k < BINS; k++) {
      // Limit how far it can rise, so dense music is not mistaken for noise.
      const floor = Math.min(broad[k], overallBroad[k] * 10);
      const line = overall[k] / (overallBroad[k] + 1e-20);
      // Low quantiles sit below the average, hence the correction.
      noise[k] = 1.25 * floor * (line > 2 ? line : 1);
    }
    blocks.push(noise);
  }
  return { blocks };
}

/** Learns the noise from a stretch the user says contains nothing else. */
export function noiseFromSelection(audio: Channels, from: number, to: number): NoiseProfile {
  const spectrum = new PairSpectrum();
  const power = new Float32Array(BINS);
  const noise = new Float32Array(BINS);
  const start = clamp(Math.floor(from), 0, Math.max(0, audio[0].length - FFT_SIZE));
  let count = 0;
  for (let p = start; count === 0 || p + FFT_SIZE <= Math.min(to, audio[0].length); p += HOP) {
    framePower(spectrum, audio, p, power);
    for (let k = 0; k < BINS; k++) noise[k] += power[k];
    count++;
  }
  for (let k = 0; k < BINS; k++) noise[k] /= count;
  return { blocks: [noise] };
}

/**
 * Removes the noise. `strength` runs from 0 (returns an exact copy) to 1.
 * All channels share one set of gains so the stereo image stays put.
 */
export async function denoise(
  audio: Channels,
  profile: NoiseProfile,
  strength: number,
  progress?: Progress,
): Promise<Channels> {
  if (strength <= 0) return audio.map((c) => c.slice());

  const s = Math.min(1, strength);
  const floorGain = dbToGain(-36 * s);
  const overSubtract = 0.6 + 1.6 * s;

  const length = audio[0].length;
  const frames = frameCount(length);
  const out: Channels = audio.map(() => new Float32Array(length));
  const spectrum = new PairSpectrum();

  // Rolling window of frame powers around the current frame.
  const span = 2 * TIME_REACH + 1;
  const ring = Array.from({ length: span }, () => new Float32Array(BINS));
  const loadFrame = (f: number) => {
    const slot = ring[f % span];
    if (f < frames) framePower(spectrum, audio, frameStart(f), slot);
    else slot.fill(0);
  };
  for (let f = 0; f < TIME_REACH; f++) loadFrame(f);

  const gain = new Float32Array(BINS);
  const smoothed = new Float32Array(BINS);
  const cumulative = new Float64Array(BINS + 1);
  const cumulativeNoise = new Float64Array(BINS + 1);
  const noise = new Float32Array(BINS);

  for (let f = 0; f < frames; f++) {
    loadFrame(f + TIME_REACH);
    noiseAt(profile, f, noise);

    const now = ring[f % span];
    for (let k = 0; k < BINS; k++) {
      cumulative[k + 1] = cumulative[k] + now[k];
      cumulativeNoise[k + 1] = cumulativeNoise[k] + noise[k];
    }

    const lo = Math.max(0, f - TIME_REACH);
    const hi = Math.min(frames - 1, f + TIME_REACH);
    for (let k = 0; k < BINS; k++) {
      let sum = 0;
      for (let g = lo; g <= hi; g++) sum += ring[g % span][k];
      const n = noise[k] + 1e-20;
      const ratioTime = sum / (hi - lo + 1) / n;

      const a = Math.max(0, k - FREQ_REACH);
      const b = Math.min(BINS, k + FREQ_REACH + 1);
      const ratioFreq = (cumulative[b] - cumulative[a]) / (cumulativeNoise[b] - cumulativeNoise[a] + 1e-20);

      const ratio = Math.max(ratioTime, ratioFreq);
      gain[k] = Math.max(floorGain, 1 - overSubtract / Math.max(ratio, 1e-9));
    }
    // Light smoothing removes isolated flickering bins ("watery" sound).
    for (let k = 0; k < BINS; k++) {
      const left = gain[k > 0 ? k - 1 : 0];
      const right = gain[k < BINS - 1 ? k + 1 : k];
      smoothed[k] = 0.25 * left + 0.5 * gain[k] + 0.25 * right;
    }

    const start = frameStart(f);
    const { re, im } = spectrum;
    for (let c = 0; c < audio.length; c += 2) {
      spectrum.analyze(audio[c], audio[c + 1], start);
      for (let k = 0; k < BINS; k++) {
        re[k] *= smoothed[k];
        im[k] *= smoothed[k];
        const m = FFT_SIZE - k;
        if (k > 0 && m > k) {
          re[m] *= smoothed[k];
          im[m] *= smoothed[k];
        }
      }
      spectrum.synthesize();
      const left = out[c];
      const right = out[c + 1];
      const from = Math.max(0, -start);
      const to = Math.min(FFT_SIZE, length - start);
      for (let i = from; i < to; i++) {
        const w = WINDOW[i] / OVERLAP_GAIN;
        left[start + i] += re[i] * w;
        if (right) right[start + i] += im[i] * w;
      }
    }
    if (f % 64 === 0) await progress?.(f / frames);
  }
  return out;
}

function noiseAt(profile: NoiseProfile, frame: number, out: Float32Array): void {
  const { blocks } = profile;
  const position = clamp((frame - 3) / BLOCK_FRAMES - 0.5, 0, blocks.length - 1);
  const i = Math.floor(position);
  const t = position - i;
  const a = blocks[i];
  const b = blocks[Math.min(i + 1, blocks.length - 1)];
  for (let k = 0; k < BINS; k++) out[k] = a[k] + (b[k] - a[k]) * t;
}
