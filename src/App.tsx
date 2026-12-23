import DownloadIcon from '@mui/icons-material/Download';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import VideoFileIcon from '@mui/icons-material/VideoFile';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Engine } from './engine.ts';
import { Player } from './player.ts';
import type { Response, Settings } from './protocol.ts';
import { clock, Waveform } from './Waveform.tsx';

const DEFAULTS: Settings = { noise: 0.5, enhance: 0, noiseAt: null };
const LONG_VIDEO_SECONDS = 12 * 60;
const supported = typeof AudioDecoder !== 'undefined';

type Busy = 'load' | 'render' | 'export' | null;

export function App() {
  const video = useRef<HTMLVideoElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const engine = useRef<Engine>(null);
  const player = useRef<Player>(null);

  const [busy, setBusy] = useState<Busy>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState(supported ? '' : 'This browser is too old for this app. Try an up-to-date Chrome.');
  const [url, setUrl] = useState('');
  const [loaded, setLoaded] = useState<{ duration: number; levels: Float32Array } | null>(null);
  const [rendered, setRendered] = useState<{ levels: Float32Array; limited: number } | null>(null);
  const [saved, setSaved] = useState<{ url: string; name: string } | null>(null);
  const [settings, setSettings] = useState(DEFAULTS);
  const [after, setAfter] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [playable, setPlayable] = useState(true);

  const close = (message: string) => {
    video.current?.pause();
    setBusy(null);
    setLoaded(null);
    setError(message);
  };

  const render = (next: Settings) => {
    setSettings(next);
    setSaved(null);
    setBusy('render');
    engine.current!.send({ type: 'render', settings: next });
  };

  const receive = (reply: Response) => {
    switch (reply.type) {
      case 'progress':
        setProgress(reply.fraction);
        break;
      case 'loaded':
        setLoaded(reply);
        render(DEFAULTS);
        break;
      case 'rendered':
        setRendered(reply);
        player.current!.setAudio(reply.audio);
        setBusy(null);
        break;
      case 'exported':
        setSaved({ url: URL.createObjectURL(reply.file), name: reply.file.name });
        setBusy(null);
        break;
      case 'error':
        // Before loading finishes there is nothing to go back to.
        if (loadedRef.current) {
          setBusy(null);
          setError(reply.message);
        } else close(reply.message);
    }
  };
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const receiveRef = useRef(receive);
  receiveRef.current = receive;

  useEffect(() => {
    if (!supported) return;
    player.current = new Player(video.current!);
    engine.current = new Engine(
      (reply) => receiveRef.current(reply),
      () => close('The app ran out of memory or could not start. Try a shorter video.'),
    );
  }, []);

  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  useEffect(() => () => void (saved && URL.revokeObjectURL(saved.url)), [saved]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      setPosition(video.current!.currentTime);
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // Keep the screen on while exporting, since phones pause hidden pages.
  useEffect(() => {
    if (busy !== 'export') return;
    const lock = navigator.wakeLock?.request('screen');
    lock?.catch(() => {});
    return () => void lock?.then((l) => l.release()).catch(() => {});
  }, [busy]);

  const open = (file: File | undefined) => {
    if (!file || !supported) return;
    video.current!.pause();
    player.current!.setAudio(null);
    setError('');
    setLoaded(null);
    setRendered(null);
    setSaved(null);
    setSettings(DEFAULTS);
    setPlayable(true);
    setPosition(0);
    setProgress(0);
    setUrl(URL.createObjectURL(file));
    setBusy('load');
    loadedRef.current = null;
    engine.current!.send({ type: 'load', file });
  };
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      openRef.current(e.dataTransfer?.files[0]);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, []);

  const seek = (time: number) => {
    const t = Math.max(0, Math.min(loaded!.duration, time));
    video.current!.currentTime = t;
    setPosition(t);
  };

  const listen = (next: boolean) => {
    setAfter(next);
    player.current!.setAfter(next);
  };

  const exportVideo = () => {
    setError('');
    setProgress(0);
    setBusy('export');
    engine.current!.send({ type: 'export', settings });
  };

  const toggle = () => void player.current!.toggle().catch(() => {});
  const exporting = busy === 'export';

  return (
    <>
      <AppBar position="static" color="transparent" elevation={0}>
        <Toolbar sx={{ width: '100%', maxWidth: 'sm', mx: 'auto' }}>
          <Typography variant="h6" component="h1" sx={{ flex: 1 }}>
            Noise Reducer
          </Typography>
          {loaded && (
            <Button onClick={() => picker.current!.click()} disabled={exporting}>
              Change video
            </Button>
          )}
        </Toolbar>
      </AppBar>

      <Container component="main" maxWidth="sm" sx={{ pb: 'calc(24px + env(safe-area-inset-bottom))' }}>
        <input
          ref={picker}
          id="file"
          type="file"
          accept="video/*,.mkv,.mov"
          hidden
          onChange={(e) => {
            open(e.target.files?.[0]);
            e.target.value = ''; // so the same file can be chosen again
          }}
        />
        {error && (
          <Alert id="error" severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}

        {!loaded && busy !== 'load' && (
          <Stack spacing={2} sx={{ minHeight: '65dvh', justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
            <VideoFileIcon color="primary" sx={{ fontSize: 72 }} />
            <Typography>Removes steady hiss, hum and fan noise from recorded music.</Typography>
            <Button
              id="choose"
              variant="contained"
              size="large"
              disabled={!supported}
              onClick={() => picker.current!.click()}
            >
              Choose a video
            </Button>
            <Typography variant="body2" color="text.secondary">
              Your video stays on this device. Nothing is uploaded.
            </Typography>
          </Stack>
        )}

        {busy === 'load' && (
          <Stack id="loading" spacing={2} sx={{ minHeight: '65dvh', justifyContent: 'center' }}>
            <Typography>Reading the sound…</Typography>
            <LinearProgress variant="determinate" value={progress * 100} aria-label="Reading the sound" />
          </Stack>
        )}

        {/* Always present, because the player holds on to the video element. */}
        <Stack spacing={2} sx={{ display: loaded ? 'flex' : 'none' }}>
          <Box
            component="video"
            ref={video}
            id="video"
            src={url || undefined}
            playsInline
            preload="auto"
            onClick={toggle}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onSeeked={() => setPosition(video.current!.currentTime)}
            onError={() => setPlayable(false)}
            sx={{
              display: playable ? 'block' : 'none',
              width: 1,
              maxHeight: '42dvh',
              borderRadius: 1,
              bgcolor: 'common.black',
            }}
          />
          {!playable && (
            <Alert severity="info">
              This browser cannot play this video, so there is no preview. Exporting still works.
            </Alert>
          )}

          {loaded && (
            <>
              {playable && (
                <>
                  <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                    <IconButton id="play" color="primary" size="large" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>
                      {playing ? <PauseIcon /> : <PlayArrowIcon />}
                    </IconButton>
                    <Waveform
                      levels={after && rendered ? rendered.levels : loaded.levels}
                      duration={loaded.duration}
                      position={Math.min(position, loaded.duration)}
                      mark={settings.noiseAt}
                      highlighted={after}
                      onSeek={seek}
                    />
                    <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                      {clock(position)} / {clock(loaded.duration)}
                    </Typography>
                  </Stack>
                  <ToggleButtonGroup
                    exclusive
                    fullWidth
                    color="primary"
                    aria-label="Listen to"
                    value={after}
                    onChange={(_, value: boolean | null) => value !== null && listen(value)}
                  >
                    <ToggleButton id="before" value={false}>
                      Before
                    </ToggleButton>
                    <ToggleButton id="after" value={true}>
                      After
                    </ToggleButton>
                  </ToggleButtonGroup>
                </>
              )}
              {loaded.duration > LONG_VIDEO_SECONDS && (
                <Alert severity="warning">This is a long video. It may run out of memory on a phone.</Alert>
              )}

              <Control
                id="noise"
                label="Noise reduction"
                value={settings.noise}
                disabled={exporting}
                onChange={(noise) => setSettings({ ...settings, noise })}
                onCommit={(noise) => render({ ...settings, noise })}
                note="Too much can dull soft notes."
              >
                <Stack
                  direction="row"
                  sx={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 1 }}
                >
                  <Typography id="sample-text" variant="body2" color="text.secondary">
                    {settings.noiseAt === null
                      ? 'Noise is detected automatically.'
                      : `Using the noise at ${clock(settings.noiseAt)}.`}
                  </Typography>
                  {(playable || settings.noiseAt !== null) && (
                    <Button
                      id="sample"
                      size="small"
                      sx={{ ml: -0.625 }}
                      disabled={exporting}
                      onClick={() =>
                        render({
                          ...settings,
                          noiseAt:
                            settings.noiseAt === null
                              ? Math.max(0, Math.min(video.current!.currentTime, loaded.duration - 1))
                              : null,
                        })
                      }
                    >
                      {settings.noiseAt === null ? 'Use the current second instead' : 'Back to automatic'}
                    </Button>
                  )}
                </Stack>
              </Control>

              <Control
                id="enhance"
                label="Enhance"
                value={settings.enhance}
                disabled={exporting}
                onChange={(enhance) => setSettings({ ...settings, enhance })}
                onCommit={(enhance) => render({ ...settings, enhance })}
                note={
                  rendered && rendered.limited > 0.05
                    ? 'Loud peaks are being held down a lot. Lower this if it sounds squashed.'
                    : 'Lifts quiet parts and makes the sound fuller.'
                }
              />

              {exporting ? (
                <Stack spacing={1}>
                  <LinearProgress variant="determinate" value={progress * 100} aria-label="Exporting" />
                  <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
                    <Typography variant="body2" color="text.secondary">
                      Exporting. Keep this page open.
                    </Typography>
                    <Button
                      id="cancel"
                      onClick={() => {
                        engine.current!.send({ type: 'cancel' });
                        setBusy(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </Stack>
                </Stack>
              ) : saved ? (
                <Button
                  id="save"
                  variant="contained"
                  size="large"
                  startIcon={<DownloadIcon />}
                  href={saved.url}
                  download={saved.name}
                >
                  Save video
                </Button>
              ) : (
                <Button id="export" variant="contained" size="large" loading={busy === 'render'} loadingPosition="start" startIcon={<VideoFileIcon />} onClick={exportVideo}>
                  {busy === 'render' ? 'Updating the preview…' : 'Export video'}
                </Button>
              )}
            </>
          )}
        </Stack>
      </Container>
    </>
  );
}

interface ControlProps {
  id: string;
  label: string;
  value: number;
  note: string;
  disabled: boolean;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  children?: ReactNode;
}

function Control({ id, label, value, note, disabled, onChange, onCommit, children }: ControlProps) {
  const percent = Math.round(value * 100);
  return (
    <Paper variant="outlined" sx={{ px: 2, py: 1.5 }}>
      <Stack direction="row" sx={{ justifyContent: 'space-between' }}>
        <Typography id={`${id}-label`} sx={{ fontWeight: 500 }}>
          {label}
        </Typography>
        <Typography sx={{ fontVariantNumeric: 'tabular-nums' }}>{percent ? `${percent}%` : 'Off'}</Typography>
      </Stack>
      <Box sx={{ px: 1.25 }}>
        <Slider
          id={id}
          aria-labelledby={`${id}-label`}
          value={percent}
          step={5}
          disabled={disabled}
          onChange={(_, v) => onChange((v as number) / 100)}
          onChangeCommitted={(_, v) => onCommit((v as number) / 100)}
        />
      </Box>
      <Typography variant="body2" color="text.secondary">
        {note}
      </Typography>
      {children}
    </Paper>
  );
}
