/** Planar audio, one array per channel, all the same length. */
export type Channels = Float32Array<ArrayBuffer>[];

export type Progress = (fraction: number) => void | Promise<void>;

export const dbToGain = (db: number) => 10 ** (db / 20);
export const powerToDb = (power: number) => 10 * Math.log10(power + 1e-20);
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Value at quantile q (0..1). Sorts `values` in place. */
export function quantileInPlace(values: Float32Array | Float64Array, q: number): number {
  if (values.length === 0) return 0;
  values.sort();
  return values[Math.min(values.length - 1, Math.floor(q * values.length))];
}
