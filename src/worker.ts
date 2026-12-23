import { denoise, estimateNoise, noiseFromSelection, type NoiseProfile } from './dsp/denoise.ts';
import { master } from './dsp/master.ts';
import { powerToDb, type Channels, type Progress } from './dsp/types.ts';
import { decodeAudio, openVideo, removeOldExports, UserError, writeVideo, type OpenVideo } from './media.ts';
import { RATE, type Request, type Response, type Settings } from './protocol.ts';

const post = (message: Response, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

class Cancelled extends Error {}

let latest = 0;
let queue: Promise<void> = Promise.resolve();

let source: OpenVideo | null = null;
let original: Channels = [];
let automatic: NoiseProfile | null = null;
/** Noise reduction is the slow part, so keep the last result for Enhance changes. */
let cleaned: { key: string; audio: Channels } | null = null;

self.onmessage = ({ data }: MessageEvent<Request>) => {
  // A newer request always replaces whatever is running.
  latest = data.job;
  if (data.type === 'cancel') return;
  queue = queue.then(() => run(data));
};

async function run(request: Exclude<Request, { type: 'cancel' }>): Promise<void> {
  const { job } = request;
  try {
    await checkpoint(job);
    if (request.type === 'load') await load(job, request.file);
    else if (request.type === 'render') {
      const { audio, limited } = await render(job, request.settings, reporter(job, 0, 1));
      await checkpoint(job);
      post({ type: 'rendered', job, audio, limited, levels: levels(audio) }, audio.map((c) => c.buffer));
    } else {
      const { audio } = await render(job, request.settings, reporter(job, 0, 0.3));
      const file = await writeVideo(source!, audio, reporter(job, 0.3, 1));
      post({ type: 'exported', job, file });
    }
  } catch (error) {
    if (error instanceof Cancelled || job !== latest) return;
    let message = 'Something went wrong while processing this video.';
    if (error instanceof UserError) message = error.message;
    else console.error(error);
    if (error instanceof RangeError) message = 'This video is too long for the memory available on this device.';
    post({ type: 'error', job, message });
  }
}

/** Lets waiting messages in, then stops if one of them replaced this job. */
async function checkpoint(job: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
  if (job !== latest) throw new Cancelled();
}

function reporter(job: number, from: number, to: number): Progress {
  let last = 0;
  return async (fraction) => {
    const now = performance.now();
    if (now - last < 80) return;
    last = now;
    post({ type: 'progress', job, fraction: from + fraction * (to - from) });
    await checkpoint(job);
  };
}

async function load(job: number, file: File): Promise<void> {
  source?.input.dispose();
  source = null;
  original = [];
  automatic = null;
  cleaned = null;
  const opened = await openVideo(file);
  original = await decodeAudio(opened, reporter(job, 0, 0.7));
  automatic = await estimateNoise(original, reporter(job, 0.7, 1));
  source = opened;
  post({ type: 'loaded', job, duration: original[0].length / RATE, levels: levels(original) });
}

async function render(job: number, settings: Settings, progress: Progress) {
  const key = `${settings.noise}/${settings.noiseAt}`;
  if (cleaned?.key !== key) {
    cleaned = null;
    const profile =
      settings.noiseAt === null
        ? automatic!
        : noiseFromSelection(original, settings.noiseAt * RATE, (settings.noiseAt + 1) * RATE);
    cleaned = { key, audio: await denoise(original, profile, settings.noise, progress) };
  }
  await checkpoint(job);
  const audio = cleaned.audio.map((c) => c.slice());
  const { limited } = master(audio, settings.enhance, RATE);
  return { audio, limited };
}

/** Loudness in dB for each bar of the on-screen waveform. */
function levels(audio: Channels): Float32Array {
  const bars = 160;
  const out = new Float32Array(bars);
  const length = audio[0].length;
  for (let b = 0; b < bars; b++) {
    const start = Math.floor((b * length) / bars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * length) / bars));
    let sum = 0;
    for (const c of audio) for (let i = start; i < end; i++) sum += (c[i] ?? 0) ** 2;
    out[b] = powerToDb(sum / (end - start) / audio.length);
  }
  return out;
}

void removeOldExports();
