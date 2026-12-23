# Noise Reducer

A web app that removes steady background noise (hiss, hum, fans) from music videos.
It runs entirely on your device: videos are never uploaded, and it works without
internet after the first visit.

- **Noise reduction:** strength slider, with automatic or hand-picked noise detection
- **Enhance:** optional one-knob mastering that lifts quiet parts without clipping
- **Before/after preview**, then export. The picture is copied untouched.

See [PLAN.md](PLAN.md) for how it works and why.

## Develop

```sh
npm install
npm run dev        # local server
npm test           # audio processing tests
npm run build
npm run test:e2e   # browser tests on the build; needs ffmpeg and Playwright
```

## Deploy

Every push to `main` is tested and published by GitHub Actions. This needs
**Settings > Pages > Source** set to **GitHub Actions** once.
