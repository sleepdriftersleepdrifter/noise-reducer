import type { Channels } from './dsp/types.ts';
import { RATE } from './protocol.ts';

/** Largest gap between picture and cleaned sound before it is corrected, in seconds. */
const MAX_DRIFT = 0.05;

/**
 * Plays the video with either its own sound ("before") or the cleaned sound
 * ("after"). The video is always the clock; the cleaned sound follows it.
 */
export class Player {
  private readonly video: HTMLVideoElement;
  private context: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private node: { source: AudioBufferSourceNode; gain: GainNode; startedAt: number; offset: number } | null = null;
  private after = true;

  constructor(video: HTMLVideoElement) {
    this.video = video;
    video.addEventListener('playing', () => this.sync(true));
    video.addEventListener('seeked', () => this.sync(true));
    for (const event of ['pause', 'waiting', 'seeking', 'ended']) {
      video.addEventListener(event, () => this.stop());
    }
    setInterval(() => this.sync(false), 500);
  }

  /** Must be called from a tap, or the browser will not allow sound. */
  async toggle(): Promise<void> {
    this.context ??= new AudioContext({ sampleRate: RATE, latencyHint: 'playback' });
    void this.context.resume();
    if (!this.video.paused) this.video.pause();
    else await this.video.play();
  }

  setAudio(audio: Channels | null): void {
    this.buffer = null;
    if (audio) {
      this.buffer = new AudioBuffer({ length: audio[0].length, numberOfChannels: audio.length, sampleRate: RATE });
      audio.forEach((c, i) => this.buffer!.copyToChannel(c, i));
    }
    this.apply();
  }

  setAfter(after: boolean): void {
    this.after = after;
    this.apply();
  }

  private apply(): void {
    this.video.muted = this.after && this.buffer !== null;
    this.sync(true);
  }

  private sync(restart: boolean): void {
    const { video, context, buffer } = this;
    const wanted = this.after && buffer && context && !video.paused && !video.seeking && video.readyState >= 3;
    if (!wanted) return this.stop();
    const latency = context.outputLatency || context.baseLatency || 0;
    if (this.node && !restart) {
      const heard = this.node.offset + context.currentTime - this.node.startedAt - latency;
      if (Math.abs(heard - video.currentTime) < MAX_DRIFT) return;
    }
    this.stop();
    const lead = 0.02;
    const offset = video.currentTime + latency + lead;
    if (offset >= buffer.duration) return;
    const source = new AudioBufferSourceNode(context, { buffer });
    const gain = new GainNode(context, { gain: 0 });
    const startedAt = context.currentTime + lead;
    gain.gain.setValueAtTime(0, startedAt);
    gain.gain.linearRampToValueAtTime(1, startedAt + 0.015);
    source.connect(gain).connect(context.destination);
    source.start(startedAt, offset);
    this.node = { source, gain, startedAt, offset };
  }

  private stop(): void {
    if (!this.node || !this.context) return;
    const { source, gain } = this.node;
    const now = this.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, 0.005);
    source.stop(now + 0.03);
    this.node = null;
  }
}
