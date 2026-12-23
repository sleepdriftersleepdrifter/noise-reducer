import type { Channels } from './dsp/types.ts';

export const RATE = 48000;

export interface Settings {
  /** 0 to 1 */
  noise: number;
  /** 0 to 1 */
  enhance: number;
  /** Start of a noise-only second chosen by the user, or null for automatic. */
  noiseAt: number | null;
}

export type Request =
  | { type: 'load'; job: number; file: File }
  | { type: 'render'; job: number; settings: Settings }
  | { type: 'export'; job: number; settings: Settings }
  | { type: 'cancel'; job: number };

export type Response =
  | { type: 'progress'; job: number; fraction: number }
  | { type: 'loaded'; job: number; duration: number; levels: Float32Array }
  | { type: 'rendered'; job: number; audio: Channels; levels: Float32Array; limited: number }
  | { type: 'exported'; job: number; file: File }
  | { type: 'error'; job: number; message: string };
