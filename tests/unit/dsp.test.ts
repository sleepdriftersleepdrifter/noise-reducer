import assert from 'node:assert/strict';
import { test } from 'node:test';
import { denoise, estimateNoise, noiseFromSelection } from '../../src/dsp/denoise.ts';
import { CEILING, limit, truePeak } from '../../src/dsp/limiter.ts';
import { musicLoudness } from '../../src/dsp/loudness.ts';
import { master } from '../../src/dsp/master.ts';
import { resample } from '../../src/dsp/resample.ts';
import type { Channels } from '../../src/dsp/types.ts';

const RATE = 48000;

function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
function hiss(seconds: number, level: number, seed: number, hum = 0): Float32Array<ArrayBuffer> {
  const next = random(seed);
  return Float32Array.from(
    { length: seconds * RATE },
    (_, i) => (next() * 2 - 1) * level + hum * Math.sin((2 * Math.PI * 120 * i) / RATE),
  );
}
/** Plucked notes, two a second, after one second of silence. */
function notes(seconds: number, level: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(seconds * RATE);
  const pitches = [196, 247, 294, 330, 392, 494, 220, 262];
  for (let n = 0; 1 + n / 2 < seconds; n++) {
    const start = (1 + n / 2) * RATE;
    const f = pitches[(n * 3) % pitches.length];
    for (let i = 0; i < 1.5 * RATE && start + i < out.length; i++) {
      const t = i / RATE;
      for (let h = 1; h <= 6; h++) {
        out[start + i] += ((level / h) * Math.sin(2 * Math.PI * f * h * t) * Math.exp(-t * (2 + h / 2)));
      }
    }
  }
  return out;
}
const mix = (a: Float32Array, b: Float32Array) => Float32Array.from(a, (x, i) => x + b[i]);
function db(x: Float32Array, from = 0, to = x.length / RATE): number {
  const part = x.subarray(from * RATE, to * RATE);
  return 10 * Math.log10(part.reduce((s, v) => s + v * v, 0) / part.length + 1e-20);
}
const difference = (a: Float32Array, b: Float32Array) => a.map((x, i) => x - b[i]);

test('noise reduction at 0 returns the sound unchanged', async () => {
  const audio = [hiss(2, 0.1, 1)];
  const out = await denoise(audio, await estimateNoise(audio), 0);
  assert.deepEqual(out[0], audio[0]);
});

test('with no noise to remove, sound passes through intact and in time', async () => {
  const audio = [notes(4, 0.2), notes(4, 0.1)];
  const out = await denoise(audio, { blocks: [new Float32Array(2049)] }, 1);
  for (const c of [0, 1]) assert.ok(db(difference(out[c], audio[c])) < db(audio[c]) - 90);
});

for (const mode of ['automatic', 'chosen'] as const) {
  test(`${mode} noise: hiss and hum drop while music survives`, async () => {
    const music = notes(16, 0.01);
    const audio = [mix(music, hiss(16, 0.002, 2, 0.001)), mix(music, hiss(16, 0.002, 3, 0.001))];
    const profile = mode === 'automatic' ? await estimateNoise(audio) : noiseFromSelection(audio, 0, 0.9 * RATE);
    const gentle = await denoise(audio, profile, 0.5);
    const strong = await denoise(audio, profile, 1);
    const drop = (out: Channels) => db(audio[0], 0.1, 0.8) - db(out[0], 0.1, 0.8);
    assert.ok(drop(gentle) > 10, `gentle ${drop(gentle)}`);
    assert.ok(drop(strong) > drop(gentle) + 8, `strong ${drop(strong)}`);
    assert.ok(Math.abs(db(gentle[0], 1) - db(music, 1)) < 1.5, 'music level changed');
    const errorBefore = db(difference(audio[0], music));
    assert.ok(db(difference(gentle[0], music)) < errorBefore - 2, 'not closer to the clean music');
  });
}

test('very short and silent audio does not break anything', async () => {
  for (const length of [1, 500, 5000, 60000]) {
    const audio = [new Float32Array(length)];
    const out = await denoise(audio, await estimateNoise(audio), 1);
    master(out, 1);
    assert.equal(out[0].length, length);
    assert.ok(out[0].every((x) => x === 0));
  }
});

test('output never exceeds the ceiling at any Enhance setting', () => {
  for (const level of [0.002, 0.3, 1.5]) {
    for (const amount of [0, 0.25, 0.5, 0.75, 1]) {
      const audio = [mix(notes(6, level), hiss(6, level / 50, 4))];
      for (let i = 0; i < 2000; i++) audio[0][3 * RATE + i] += (i % 2 ? 1 : -1) * 0.9;
      master(audio, amount);
      const peak = truePeak(audio);
      assert.ok(peak < 1, `level ${level}, amount ${amount}: ${peak}`);
      assert.ok(audio[0].every((x) => Math.abs(x) <= CEILING + 1e-6));
    }
  }
});

test('Enhance at 0 leaves sound under the ceiling untouched', () => {
  const audio = [notes(4, 0.1)];
  const before = audio[0].slice();
  assert.equal(master(audio, 0).limited, 0);
  assert.deepEqual(audio[0], before);
});

test('the limiter only turns down around the peak', () => {
  const audio = [new Float32Array(2 * RATE).map((_, i) => 0.3 * Math.sin(i / 20))];
  const before = audio[0].slice();
  for (let i = 0; i < 200; i++) audio[0][RATE + i] = 2 * Math.sin(i / 20);
  limit(audio);
  assert.ok(truePeak(audio) < 1);
  assert.deepEqual(audio[0].slice(0, RATE - 300), before.slice(0, RATE - 300));
  assert.ok(Math.abs(db(audio[0], 1.8) - db(before, 1.8)) < 0.1);
});

test('Enhance brings a very quiet recording to normal loudness', () => {
  const audio = [notes(12, 0.0008)];
  assert.ok(musicLoudness(audio)! < -55);
  master(audio, 1);
  assert.ok(Math.abs(musicLoudness(audio)! + 14) < 2.5, String(musicLoudness(audio)));
});

test('Enhance lifts quiet passages but not pauses', () => {
  const music = notes(30, 0.1);
  for (let i = 0; i < music.length; i++) {
    const t = i / RATE;
    if (t > 10 && t < 20) music[i] *= 0.3; // soft verse
    if (t > 24) music[i] = 0; // nothing but leftover noise
  }
  const audio = [mix(music, hiss(30, 0.0002, 5))];
  const before = audio[0].slice();
  master(audio, 1);
  const lift = (a: number, b: number) => db(audio[0], a, b) - db(before, a, b);
  assert.ok(lift(12, 18) > lift(3, 8) + 2, 'soft verse not lifted');
  assert.ok(lift(26, 29) < lift(3, 8) + 2, `pause lifted ${lift(26, 29)} vs ${lift(3, 8)}`);
});

test('a bump does not stop quiet music from being lifted', () => {
  const clean = [notes(20, 0.001)];
  const bumped = [clean[0].slice()];
  const knock = hiss(1, 0.3, 6);
  for (let i = 0; i < RATE / 2; i++) bumped[0][5 * RATE + i] += knock[i];
  master(clean, 1);
  master(bumped, 1);
  assert.ok(Math.abs(db(clean[0], 8) - db(bumped[0], 8)) < 1.5);
});

test('resampling keeps pitch, level and length', () => {
  const input = Float32Array.from({ length: 44100 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 44100));
  const [out] = resample([input], 44100, RATE);
  assert.equal(out.length, RATE);
  const ideal = Float32Array.from({ length: RATE }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / RATE));
  assert.ok(db(difference(out, ideal), 0.1, 0.9) < -60);
});
