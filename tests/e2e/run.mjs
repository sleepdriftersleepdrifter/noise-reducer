// Drives the built app in Chromium. Needs ffmpeg, ffprobe and Playwright.
// Usage: npm run build && npm run test:e2e [-- /path/to/another/video.mp4]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.env.E2E_DIR ?? mkdtempSync(join(tmpdir(), 'noise-e2e-'));
const run = (cmd, ...args) => execFileSync(cmd, args, { maxBuffer: 2 ** 30, stdio: ['ignore', 'pipe', 'pipe'] });
const ffmpeg = (...args) => run('ffmpeg', '-v', 'error', '-y', ...args);

// Clicks and bursts of tone over hiss: easy to line up, so timing errors show.
const sound = (rate) =>
  `aevalsrc='0.02*sin(2*PI*(300+100*floor(t))*t)*exp(-5*mod(t\\,0.5))*gt(t\\,1)|0.02*sin(2*PI*(300+100*floor(t))*t)*exp(-5*mod(t\\,0.5))*gt(t\\,1)':s=${rate}:d=8[m];anoisesrc=a=0.004:r=${rate}:d=8:seed=3,pan=stereo|c0=c0|c1=c0[n];[m][n]amix=normalize=0`;
const make = (name, rate, ...options) => {
  const out = join(dir, name);
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=30:d=8', '-filter_complex', sound(rate), ...options, out);
  return out;
};
const h264 = ['-c:v', 'libx264', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac'];
const plain = make('plain.mp4', 48000, ...h264);
const rotated = join(dir, 'rotated.mov');
ffmpeg('-display_rotation', '90', '-i', make('cd.mp4', 44100, ...h264, '-ac', '1'), '-c', 'copy', rotated);
const webm = make('clip.webm', 48000, '-c:v', 'libvpx', '-c:a', 'libopus');
const surround = make('surround.mp4', 48000, ...h264, '-ac', '6');
const silent = join(dir, 'silent.mp4');
ffmpeg('-i', plain, '-an', '-c', 'copy', silent);

const pictures = (f) => run('ffmpeg', '-v', 'error', '-i', f, '-map', '0:v:0', '-c', 'copy', '-f', 'framehash', '-').toString()
  .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(',').at(-1).trim());
const times = (f) => run('ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', f)
  .toString().trim().split('\n').map(parseFloat);
const rotation = (f) => run('ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream_side_data=rotation', '-of', 'csv=p=0', f).toString().trim();
const decode = (f, ...mixing) => {
  const raw = run('ffmpeg', '-v', 'error', '-i', f, '-map', '0:a:0', ...mixing, '-ar', '48000', '-f', 'f32le', '-');
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~3)));
};
const db = (x) => 10 * Math.log10(x.reduce((s, v) => s + v * v, 0) / x.length + 1e-20);
/** Samples by which b is later than a. */
function lag(a, b, from) {
  let best = -Infinity;
  let at = 0;
  for (let d = -3000; d <= 3000; d++) {
    let sum = 0;
    for (let i = from; i < from + 48000; i++) sum += a[i] * b[i + d];
    if (sum > best) [best, at] = [sum, d];
  }
  return at;
}

const server = await preview({ preview: { port: +(process.env.PORT ?? 4179) }, logLevel: 'error' });
const url = `http://localhost:${process.env.PORT ?? 4179}/`;
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, acceptDownloads: true });
const page = await context.newPage();
const problems = [];
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
page.on('pageerror', (e) => problems.push(String(e)));
const outside = [];
page.on('request', (r) => !/^(blob:|data:)/.test(r.url()) && !r.url().startsWith(url) && outside.push(r.url()));

const ready = () => page.waitForFunction(() => {
  const b = document.querySelector('#export');
  return b && !b.disabled;
}, null, { timeout: 120000 });
const slide = (id, value) => page.locator(`${id} input`).fill(String(value));
async function exportTo(name) {
  await page.click('#export');
  await page.waitForSelector('#save', { timeout: 180000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  const path = join(dir, name + '-' + download.suggestedFilename());
  await download.saveAs(path);
  return path;
}

async function check(input, { noise = 50, enhance = 0, shot } = {}) {
  const started = Date.now();
  await page.setInputFiles('#file', input);
  await page.waitForSelector('#loading');
  await ready();
  await slide('#noise', noise);
  await slide('#enhance', enhance);
  await ready();
  if (shot) await page.screenshot({ path: join(dir, shot), fullPage: true });
  const out = await exportTo(`${noise}-${enhance}`);
  assert.deepEqual(pictures(out), pictures(input), 'picture data changed');
  times(out).forEach((t, i) => assert.ok(Math.abs(t - times0[i]) < 0.002, `frame ${i} moved`));
  assert.equal(rotation(out), rotation(input), 'rotation lost');
  const [a, b] = [decode(input, '-ac', '1'), decode(out, '-ac', '1')];
  assert.ok(Math.abs(a.length - b.length) < 3000, `sound length ${a.length} -> ${b.length}`);
  // Measured per channel; mixing to mono would add the channels together.
  const peak = decode(out).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak < 1, `peak ${peak}`);
  console.log(`ok  ${input.split('/').at(-1)} noise=${noise} enhance=${enhance}: ${Date.now() - started} ms, peak ${peak.toFixed(2)}, ${out}`);
  return { a, b, out };
}
let times0;
const using = (f) => (times0 = times(f), f);

try {
  await page.goto(url);
  await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true));
  await page.screenshot({ path: join(dir, 'start.png') });

  if (process.argv[2]) {
    await check(using(process.argv[2]), { noise: 70, enhance: 100, shot: 'editor.png' });
  } else {
    const same = await check(using(plain), { noise: 0 });
    const shift = lag(same.a, same.b, 3 * 48000);
    assert.ok(Math.abs(shift) <= 48, `sound moved by ${shift} samples`);
    console.log(`ok  sound shift ${shift} samples`);

    const { a, b } = await check(using(plain), { noise: 50, shot: 'editor.png' });
    const drop = db(a.subarray(5000, 43000)) - db(b.subarray(5000, 43000));
    assert.ok(drop > 10, `noise dropped only ${drop} dB`);
    console.log(`ok  noise dropped ${drop.toFixed(1)} dB`);

    // Preview: cleaned sound keeps pace with the picture, and switching works.
    await page.click('#play');
    await page.waitForTimeout(1500);
    assert.deepEqual(await page.$eval('#video', (v) => [v.paused, v.muted]), [false, true]);
    await page.click('#before');
    assert.equal(await page.$eval('#video', (v) => v.muted), false);
    await page.click('#after');
    await page.click('#play');
    assert.equal(await page.$eval('#video', (v) => v.paused), true);
    // Learning the noise from a chosen moment.
    await page.$eval('#video', (v) => (v.currentTime = 0.05));
    await page.click('#sample');
    await ready();
    assert.match(await page.textContent('#sample-text'), /0:00/);
    console.log('ok  preview controls');

    // Changing a slider withdraws an outdated export; cancelling recovers.
    await page.click('#export');
    await page.click('#cancel');
    await ready();
    await exportTo('again');
    await slide('#noise', 20);
    await ready();
    assert.equal(await page.isVisible('#save'), false);
    console.log('ok  cancel and re-export');

    await check(using(rotated), { noise: 100, enhance: 100 });
    await check(using(webm), { enhance: 50 });
    await check(using(surround), { enhance: 50 });

    await page.setInputFiles('#file', silent);
    await page.waitForSelector('#error');
    assert.match(await page.textContent('#error'), /no sound/);
    console.log('ok  video without sound is explained');

    await context.setOffline(true);
    await page.reload();
    await check(using(plain), { enhance: 30 });
    await context.setOffline(false);
    console.log('ok  works without internet');
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(outside, [], 'contacted another site');
  console.log('all passed; files in', dir);
} finally {
  await browser.close();
  await server.close();
}
