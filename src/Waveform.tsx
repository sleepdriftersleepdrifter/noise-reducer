import Box from '@mui/material/Box';
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';

interface Props {
  levels: Float32Array;
  duration: number;
  position: number;
  /** Start of the chosen noise sample, if any. */
  mark: number | null;
  highlighted: boolean;
  onSeek: (time: number) => void;
}

export const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** Loudness over time, doubling as the seek bar. */
export function Waveform({ levels, duration, position, mark, highlighted, onSeek }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const draw = () => {
      const scale = devicePixelRatio;
      const width = Math.round(canvas.clientWidth * scale);
      const height = Math.round(canvas.clientHeight * scale);
      if (!width) return;
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      const g = canvas.getContext('2d')!;
      g.clearRect(0, 0, width, height);
      const style = getComputedStyle(canvas);
      const color = (name: string) => style.getPropertyValue(`--mui-palette-${name}`);
      const played = color(highlighted ? 'primary-main' : 'text-primary');
      const ahead = color('text-disabled');
      const bars = Math.min(levels.length, Math.floor(width / (4 * scale)));
      for (let b = 0; b < bars; b++) {
        const from = Math.floor((b * levels.length) / bars);
        const to = Math.max(from + 1, Math.floor(((b + 1) * levels.length) / bars));
        const level = Math.max(...levels.subarray(from, to));
        // From -85 dB (nothing) to -5 dB (full height).
        const h = Math.max(2 * scale, Math.min(1, (level + 85) / 80) * height);
        g.fillStyle = b / bars < position / duration ? played : ahead;
        g.fillRect((b * width) / bars, (height - h) / 2, width / bars - 1.5 * scale, h);
      }
      if (mark !== null) {
        g.fillStyle = color('warning-main');
        const size = 3 * scale;
        g.fillRect((mark / duration) * width, height - size, Math.max(4 * scale, width / duration), size);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    const redraw = () => requestAnimationFrame(draw);
    scheme.addEventListener('change', redraw);
    return () => {
      observer.disconnect();
      scheme.removeEventListener('change', redraw);
    };
  }, [levels, duration, position, mark, highlighted]);

  const seek = (e: PointerEvent<HTMLCanvasElement>) =>
    onSeek((e.nativeEvent.offsetX / e.currentTarget.clientWidth) * duration);

  return (
    <Box
      component="canvas"
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label="Position"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(position)}
      aria-valuetext={clock(position)}
      onPointerDown={(e: PointerEvent<HTMLCanvasElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        seek(e);
      }}
      onPointerMove={(e: PointerEvent<HTMLCanvasElement>) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
        if (step) onSeek(position + step);
      }}
      sx={{ flex: 1, minWidth: 0, height: 48, touchAction: 'none', cursor: 'pointer' }}
    />
  );
}
