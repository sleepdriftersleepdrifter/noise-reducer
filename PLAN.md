# Noise Reducer: Plan

Status: **draft, awaiting answers to the open questions**. No app code written yet.

## Goal

A web app that, once loaded, runs entirely on the user's device:

1. Select a video file.
2. Reduce background noise in its audio.
3. Optionally amplify the cleaned audio, 1x (default) to 5x, without clipping.
4. Export a new video file.

The video is never uploaded. There is no backend.

## Processing pipeline

    file -> demux -+-> video packets ---------- copied, not re-encoded --------+-> mux -> new file
                   +-> audio -> decode -> 48 kHz -> denoise -> gain -> limiter -> encode -+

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
| Noise reduction | Depends on question 1 | See below |
| App | TypeScript + Vite, no UI framework | One small screen; builds to static files |

All libraries, WASM and model files are served from the app itself, with no
third-party CDN requests at runtime.

### Noise reduction options

| Option | Good for | Trade-off |
|---|---|---|
| **DeepFilterNet3** (neural) | Speech over almost any noise | Larger download, slower; treats music and ambience as noise |
| **RNNoise** (small neural) | Speech, on slow devices | Lower quality; same speech-only limitation |
| **Spectral reduction** (classic DSP) | Steady hiss/hum/fan under any content, including music | Weak on changing noise; can sound "watery" if pushed |

## Amplification and peaks

Peaks do matter: digital audio has a hard ceiling (0 dBFS), and anything pushed
past it is clipped, which sounds harsh. 5x is about +14 dB, enough to clip most
recordings.

- Gain is applied after noise reduction, so less noise is amplified.
- A look-ahead limiter follows it, briefly turning down only the peaks that would
  exceed a ceiling of about -1 dBTP. The margin allows for AAC encoding overshoot.
- Consequence: on already-loud audio, 5x will not sound five times louder. The
  limiter works harder and the sound gets more compressed. The UI will say when
  limiting is significant.
- At 1x the limiter is effectively idle unless the audio already exceeds the ceiling.

## User interface

One page: choose or drop a file -> settings (amplification slider) -> process with
progress and cancel -> download. Clear errors for no audio track, unsupported
codec, or unsupported browser.

## Build steps

1. **Prototype the risky parts:** chosen denoiser running in a worker, and a
   video-copy/audio-replace round trip. Measure speed, memory and quality.
2. **Pipeline:** decode, resample, denoise, gain, limiter, encode, mux.
3. **Interface.**
4. **Offline support and deployment**, per the answers below.
5. **Tests**
   - Unit: gain and limiter never exceed the ceiling at any setting from 1x to 5x.
   - End to end in Chromium: noisy speech in, measurable noise reduction out,
     video packets byte-identical, A/V sync kept.
   - Edge cases: no audio, mono/stereo, 44.1 kHz, long files.
   - Real iPhone/Safari testing needs a physical device.

## Known risks

- **Browser support varies**, mostly on older Safari. Exact minimum versions will be
  confirmed in step 1.
- **Large files:** writing directly to disk is not available in every browser. Others
  must hold or temporarily store the output, which limits file size on phones.
- **Surround audio** may need downmixing to stereo.
- **Denoiser packaging:** third-party browser builds of DeepFilterNet vary in
  maturity; provenance, license and network behaviour are checked before adopting one.

## Open questions

1. What is mainly in the videos: speech, or music/ambience too?
2. Which devices and browsers must work?
3. Which file formats, and how long/large are typical files?
4. Should noise reduction have a strength control or be a single fixed setting?
5. Is a before/after preview needed prior to export?
6. Where will it be hosted, and must it reopen with no internet?
