# Noise Reducer: Plan

Status: **nearly final, one open question**. No app code written yet.

## Goal

A web app that, once loaded, runs entirely on the user's device:

1. Select a video file.
2. Reduce background noise in its audio.
3. Optionally enhance the cleaned audio with a one-knob mastering stage that lifts
   quiet parts and adds fullness, without clipping.
4. Export a new video file.

The video is never uploaded. There is no backend.

## Decisions

| Topic | Decision |
|---|---|
| Content | Music |
| Must work on | Pixel 9 (Android, Chrome assumed). Other browsers are best effort |
| Length | Short clips up to a full song |
| Noise reduction | Strength slider |
| Enhance | Knob, starts at 0; the user decides whether to apply any |
| Preview | Before/after, prior to export |
| Hosting | GitHub Pages |

## Processing pipeline

    file -> demux -+-> video packets ---------- copied, not re-encoded -+-> mux -> new file
                   +-> audio -> decode -> 48 kHz -> denoise -> master -> encode -+

- **Video is copied untouched.** No quality loss, and much faster than re-encoding.
- **Only audio is decoded and re-encoded**, since it is the only thing that changes.
- **Streaming.** Work happens in chunks in a Web Worker, so the page stays
  responsive and the whole file is not held in memory.
- **Sync.** The denoiser's delay is compensated, and original timestamps
  (including a non-zero audio start) are preserved.

## Proposed technology

| Part | Proposal | Why |
|---|---|---|
| Read/write video | Mediabunny (MPL-2.0) + browser WebCodecs | Built for in-browser media conversion; far lighter than ffmpeg.wasm, whose core is GPL |
| AAC fallback | `@mediabunny/aac-encoder` | For browsers that cannot encode AAC themselves; loaded only if needed |
| Noise reduction | Our own spectral reduction (DSP, no AI model) | Speech models remove music; see below |
| App | TypeScript + Vite, no UI framework | One small screen; builds to static files |

All libraries and WASM files are served from the app itself, with no
third-party CDN requests at runtime.

## Noise reduction for music

AI speech denoisers (DeepFilterNet, RNNoise) are ruled out: they are trained to keep
voices and would treat instruments as noise. Instead:

1. **Learn the noise.** Find the quietest part of the recording, ideally a moment
   before or after the music, and measure its noise at each frequency. The user can
   optionally mark a noise-only moment themselves, which is more reliable.
2. **Turn the noise down** at each frequency by an amount set by the strength slider,
   with smoothing to limit "watery" artifacts.
3. **Protect the music.** Note attacks are preserved, and stereo channels are treated
   together so the stereo image does not wander.

Works well on steady noise: hiss, hum, fans, air conditioning. It cannot cleanly
remove changing sounds such as talking, crowd noise, traffic or wind. Quiet
tails and cymbals can lose some detail at high strength, so the slider and
preview matter.

## Mastering ("Enhance")

Replaces the earlier 1x to 5x amplification slider. Inspired by one-knob enhancers
such as FL Studio's Soundgoodizer; this is our own implementation, not a copy of its
sound or presets.

One **Enhance** knob, 0 to 100%, drives this chain:

1. **Auto level:** measure the loudness of the whole file and bring it to a sensible
   target. A one-knob compressor alone reacts to input level, so a very quiet
   recording would otherwise barely be affected.
2. **Leveler:** slowly raises quiet passages, such as a soft verse. Kept gentle so the
   music's natural dynamics are not flattened.
3. **Multiband compression:** low, mid and high bands are evened out separately,
   giving the fuller, "finished" sound.
4. **Limiter:** look-ahead, with a ceiling of about -1 dBTP so nothing clips. The
   margin allows for AAC encoding overshoot.

Safeguards:

- **Leftover noise:** lifting quiet parts also lifts remaining noise. The leveler does
  not boost pauses below a noise threshold, and its maximum boost is capped.
- **0% bypasses the whole stage**, except the limiter as a clipping safety net.
- **The knob starts at 0.** Nothing is applied unless the user chooses it.
- Loudness must be measured first, so the audio is processed in two passes.

## User interface

One page: choose or drop a file -> adjust Noise reduction and Enhance ->
preview with a before/after switch -> export with progress and cancel -> save.
Designed for a phone screen first. In the preview, before and after are matched in
position so switching does not lose your place. Clear errors for no audio track, unsupported
codec, or unsupported browser.

## Build steps

1. **Prototype the risky parts:** spectral denoiser on real music, and a
   video-copy/audio-replace round trip. Measure speed, memory and quality.
2. **Pipeline:** decode, resample, denoise, master, encode, mux.
3. **Interface.**
4. **Deployment** to GitHub Pages with a GitHub Actions workflow that publishes from
   `main`, so no extra branch is needed. Pages must be enabled once in the repo settings.
   The app is also cached on the device so it can open without internet.
5. **Tests**
   - Unit: output never exceeds the ceiling at any Enhance setting; quiet passages are
     raised; pauses are not.
   - End to end in Chromium: noisy music in, measurable noise reduction out,
     video packets byte-identical, A/V sync kept.
   - Edge cases: no audio, mono/stereo, 44.1 kHz, long files.
   - Final check on the Pixel 9 itself, by the user; it cannot be tested from here.

## Known risks

- **Large files on a phone:** a full song in 4K can exceed 1 GB. Output is written to
  the browser's on-device storage rather than memory where possible.
- **Android may stop background tabs**, so the app should stay open during export.
- **Surround audio** may need downmixing to stereo.
- **Denoising music is a trade-off.** Quality depends heavily on the type of noise.

## Open question

What is the noise in the recordings: steady (hiss, hum, fan) or changing (crowd,
talking, wind)? Steady noise suits this plan; changing noise would need a rethink.
