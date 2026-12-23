import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  WebMOutputFormat,
  type InputAudioTrack,
  type InputVideoTrack,
  type StreamTargetChunk,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { resample } from './dsp/resample.ts';
import type { Channels, Progress } from './dsp/types.ts';
import { RATE } from './protocol.ts';

// Always use the bundled encoder, even where the browser has its own. Built-in ones
// differ in how much silence they add at the start, which would shift the sound.
registerAacEncoder();

/** An error whose message is written for the user. */
export class UserError extends Error {}

export interface OpenVideo {
  file: File;
  input: Input;
  video: InputVideoTrack;
  audio: InputAudioTrack;
}

export async function openVideo(file: File): Promise<OpenVideo> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  if (!(await input.canRead())) throw new UserError('This file is not a video format the app can read.');
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw new UserError('This file has no video track.');
  const audio = await input.getPrimaryAudioTrack();
  if (!audio) throw new UserError('This video has no sound, so there is nothing to clean up.');
  if (!(await video.getCodec())) throw new UserError('The app does not support the picture format in this video.');
  if (!(await audio.canDecode())) throw new UserError('This browser cannot decode the sound in this video.');
  return { file, input, video, audio };
}

/** Decodes the whole soundtrack to 48 kHz mono or stereo, with time 0 at index 0. */
export async function decodeAudio({ audio }: OpenVideo, progress: Progress): Promise<Channels> {
  const rate = await audio.getSampleRate();
  const end = await audio.computeDuration();
  let pcm: Channels = [];
  let length = 0;
  for await (const sample of new AudioSampleSink(audio).samples()) {
    try {
      if (pcm.length === 0) {
        const count = Math.min(2, sample.numberOfChannels);
        const capacity = Math.ceil((end + 0.5) * rate);
        pcm = Array.from({ length: count }, () => new Float32Array(capacity));
      }
      const start = Math.round(sample.timestamp * rate);
      const skip = Math.max(0, -start);
      const count = Math.min(sample.numberOfFrames, pcm[0].length - start) - skip;
      if (count <= 0) continue;
      const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
        const plane = new Float32Array(sample.numberOfFrames);
        sample.copyTo(plane, { planeIndex, format: 'f32-planar' });
        return plane.subarray(skip, skip + count);
      });
      downmix(planes).forEach((plane, c) => pcm[c].set(plane, start + skip));
      length = Math.max(length, start + skip + count);
    } finally {
      sample.close();
    }
    await progress(Math.min(1, length / rate / end));
  }
  if (length === 0) throw new UserError('The sound in this video is empty.');
  return resample(
    pcm.map((c) => c.slice(0, length)),
    rate,
    RATE,
  );
}

/** Surround to stereo; order is L, R, C, LFE, then surrounds. */
function downmix(planes: Float32Array[]): Float32Array[] {
  if (planes.length <= 2) return planes;
  const [left, right] = [planes[0].slice(), planes[1].slice()];
  const add = (to: Float32Array, from: Float32Array | undefined) => {
    if (from) for (let i = 0; i < to.length; i++) to[i] += from[i] * 0.707;
  };
  add(left, planes[2]);
  add(right, planes[2]);
  for (let c = 4; c < planes.length; c++) add(c % 2 === 0 ? left : right, planes[c]);
  return [left, right];
}

/** Writes a new video: original picture data untouched, new sound. */
export async function writeVideo(source: OpenVideo, pcm: Channels, progress: Progress): Promise<File> {
  const { input, video, audio, file } = source;
  const codec = (await video.getCodec())!;
  const isWebm = /\.webm$/i.test(file.name) || file.type === 'video/webm';
  const webm = new WebMOutputFormat();
  const format =
    isWebm && webm.getSupportedVideoCodecs().includes(codec) ? webm : new Mp4OutputFormat({ fastStart: false });
  if (!format.getSupportedVideoCodecs().includes(codec)) {
    throw new UserError('The picture format in this video cannot be saved as MP4.');
  }

  const name = file.name.replace(/\.[^.]*$/, '') + '-clean' + format.fileExtension;
  const store = await createStore(name, format.mimeType);
  const output = new Output({ format, target: store.target });
  try {
    const pictures = new EncodedVideoPacketSource(codec);
    output.addVideoTrack(pictures, {
      rotation: await video.getRotation(),
      languageCode: await video.getLanguageCode(),
    });
    const sound = new AudioSampleSource({ codec: format === webm ? 'opus' : 'aac', bitrate: 256_000 });
    output.addAudioTrack(sound, { languageCode: await audio.getLanguageCode() });
    // Keeps details such as the recording date. Raw tags only suit the same container.
    const tags = await input.getMetadataTags();
    if ((await input.getMimeType()).split(';')[0] !== format.mimeType) delete tags.raw;
    output.setMetadataTags(tags);
    await output.start();

    const length = pcm[0].length;
    const duration = length / RATE;
    let written = 0;
    const writeSoundUntil = async (time: number) => {
      while (written < length && written / RATE < time) {
        const size = Math.min(RATE / 4, length - written);
        const data = new Float32Array(size * pcm.length);
        pcm.forEach((c, i) => data.set(c.subarray(written, written + size), i * size));
        const sample = new AudioSample({
          data,
          format: 'f32-planar',
          numberOfChannels: pcm.length,
          sampleRate: RATE,
          timestamp: written / RATE,
        });
        await sound.add(sample);
        sample.close();
        written += size;
      }
    };

    const decoderConfig = (await video.getDecoderConfig()) ?? undefined;
    for await (const packet of new EncodedPacketSink(video).packets()) {
      await writeSoundUntil(packet.timestamp + 0.5);
      await pictures.add(packet, { decoderConfig });
      await progress(Math.min(1, packet.timestamp / duration));
    }
    await writeSoundUntil(Infinity);
    await output.finalize();
    return await store.finish();
  } catch (error) {
    if (output.state !== 'finalized') await output.cancel().catch(() => {});
    await store.discard();
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new UserError('There is not enough free storage on this device to save the video.');
    }
    throw error;
  }
}

/** Worker-only API, missing from TypeScript's page typings. */
interface SyncFile {
  createSyncAccessHandle(): Promise<{
    write(data: Uint8Array, options: { at: number }): number;
    flush(): void;
    close(): void;
  }>;
}

const FOLDER = 'exports';
let previousExport: string | null = null;

/** Stores the result on disk in the browser's private storage, or in memory without it. */
async function createStore(name: string, type: string) {
  try {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(FOLDER, { create: true });
    if (previousExport) await folder.removeEntry(previousExport).catch(() => {});
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const handle = await folder.getFileHandle(id, { create: true });
    const access = await (handle as unknown as SyncFile).createSyncAccessHandle();
    previousExport = id;
    let open = true;
    const close = () => {
      if (open) access.close();
      open = false;
    };
    const writable = new WritableStream<StreamTargetChunk>({
      write(chunk) {
        const count = access.write(chunk.data, { at: chunk.position });
        if (count < chunk.data.byteLength) throw new DOMException('Disk full', 'QuotaExceededError');
      },
    });
    return {
      target: new StreamTarget(writable, { chunked: true, chunkSize: 4 * 2 ** 20 }),
      finish: async () => {
        access.flush();
        close();
        return new File([await handle.getFile()], name, { type });
      },
      discard: async () => {
        close();
        await folder.removeEntry(id).catch(() => {});
      },
    };
  } catch {
    const target = new BufferTarget();
    return {
      target,
      finish: async () => new File([target.buffer!], name, { type }),
      discard: async () => {},
    };
  }
}

/** Clears out videos left behind by earlier visits. */
export async function removeOldExports(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(FOLDER);
    const names: string[] = [];
    for await (const name of folder.keys()) names.push(name);
    for (const name of names) {
      // Recent ones may belong to another open tab.
      if (Date.now() - parseInt(name) > 6 * 3600_000) await folder.removeEntry(name).catch(() => {});
    }
  } catch {
    // Nothing stored, or storage is unavailable.
  }
}
