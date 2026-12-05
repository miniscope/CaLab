/**
 * The factors inspector of a saved result ("Show factors" in the Result tab's Advanced section;
 * docs/projects.md, "View results"): the session's frames as re-read from the recording by the
 * replay path (raw; `replay-frames.ts`, or the compress input samples kept beside the factors when
 * the recording cannot be replayed), rebuilt from the factors, and their difference in units of
 * Discover's noise;
 * the leftover-structure map; the two offset tile grids with each tile's rank or explained
 * variance; a window timeline; and, for a clicked tile, its spectrum and components. Every image
 * and chart is on a declared range: fixed, or for Raw, Rebuilt and Difference levels the user
 * types (starting at the declared ones); nothing is fitted from the data.
 */
import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  type JSX,
} from 'solid-js';
import { createThemeVersion, HelpTip, resolveCssColor, SegmentedControl } from '@calab/ui';
import { ORANGE_PURPLE_LUT, VIRIDIS_LUT } from '@calab/ui/chart';
import {
  droppedNorm,
  explainedOf,
  finiteMean,
  GREY_LUT,
  LeftoverMean,
  leftoverOf,
  lutToRgba,
  meanRank,
  SAMPLE_EVERY,
  sampleFramesIn,
  sigmaDiff,
  singularValues,
  tileAt,
  windowAt,
  windowsIn,
  type TileStat,
} from '../lib/factor-inspect.ts';
import {
  keptInputFrames,
  playNext,
  type FactorSource,
  type InspectedWindow,
  type RawFrames,
} from '../lib/factor-source.ts';
import {
  chooseRawFrames,
  measureReplayGap,
  type RawChoice,
  type ReplayGap,
  type ReplayInputs,
} from '../lib/replay-frames.ts';
import { FALLBACK_PLAYBACK_FPS, startPlayback } from '../lib/viewer-store.ts';
import { createHeldRange, RangeControl } from './RangeControl.tsx';
import { Transport } from './Transport.tsx';
import type { CellGeometry } from '../lib/cell-overlay.ts';
import type { DisplayRange } from '../lib/frame-display.ts';
import { errMsg } from '../lib/errors.ts';

/** The difference view's declared range, where its levels start: ± this many σ of Discover's noise map. */
export const DIFF_LIMIT = 3;
/** The leftover map's fixed range: ± this much excess of `(difference / σ)²` over noise. */
export const LEFTOVER_LIMIT = 3;
/** Rank shading's fixed range, components (a tile with more is drawn as this). */
export const RANK_SCALE_MAX = 64;
/** The spectrum's floor: a log axis from this share of the tile's energy up to 1. */
export const SPECTRUM_FLOOR = 1e-4;
/** The highest playback speed the speed field takes, frames per second. */
export const MAX_PLAY_FPS = 240;
/** Components drawn per clicked tile. */
const SHOW_COMPONENTS = 6;

/** The FOV overlay's colours: fixed, like the cell overlay's (they do not follow the theme). */
const GRID_COLOR = ['rgba(255,255,255,0.75)', 'rgba(255,255,255,0.45)'] as const;
const CELL_COLOR = 'rgba(255,255,255,0.9)';
const MISSING_RGBA = [40, 40, 40, 255] as const;

type Mode = 'raw' | 'rebuilt' | 'diff' | 'leftover';
type Shade = 'none' | 'rank' | 'explained';
type Scope = 'window' | 'run';

/** The session the result holds, on the run's frame axis. */
export interface InspectedSession {
  /** The session's first frame on the run's axis (`meta_json.session.start_frame`; 0: one session). */
  start: number;
  frames: number;
  /** The session's index in the run (its noise map). */
  index: number;
}

/** What a scan over every window of the session found. */
interface Scan {
  /** Per window index: its mean rank and mean leftover. */
  windows: Map<number, { rank: number; leftover: number }>;
  /** The frame-weighted mean leftover map of the session. */
  leftover: Float32Array | null;
}

function lutColor(lut: Uint8Array, t: number, alpha = 1): string {
  const i = Math.max(0, Math.min(255, Math.round(t * 255))) * 3;
  return `rgba(${lut[i]},${lut[i + 1]},${lut[i + 2]},${alpha})`;
}

/** CSS gradient of a 256-entry lookup table, for a range control's colour bar. */
function lutGradient(lut: Uint8Array): string {
  const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => lutColor(lut, t));
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

/** A display value for a legend: integers as is, others to three significant digits. */
const fmtLevel = (v: number): string => (Number.isInteger(v) ? String(v) : v.toPrecision(3));
/** A signed legend value: "+3", "−1.5". */
const fmtSigned = (v: number): string => (v < 0 ? `−${fmtLevel(-v)}` : `+${fmtLevel(v)}`);

/** Updates of the played rate readout, ms apart (live figures update at most at 2 Hz). */
const RATE_READOUT_MS = 500;

/** What the inspector is drawn from (see `FactorsInspector`). */
export interface FactorsInspectorProps {
  source: FactorSource;
  width: number;
  height: number;
  session: InspectedSession;
  /** The fixed range of raw and rebuilt frames (the export's `fov_max` range: the same domain). */
  range: DisplayRange | null;
  /** Cell outlines, drawn over a clicked tile (null: none). */
  geometry: CellGeometry | null;
  /** What read the rebuilt frames (Extract and the settle, or neither), for the timeline's caption. */
  rebuiltNote: string;
  /** The recording's frame rate, Hz (NaN: unknown): play's default speed and its real-time multiple. */
  fps: number;
}

/**
 * The inspector, once its Raw source is chosen (`chooseRawFrames`): the replay frames of the
 * session when the run left what they need (`replay`) and the recording opens, else the kept
 * input samples. The replay worker ends with the inspector.
 */
export function FactorsInspector(
  props: FactorsInspectorProps & { replay: ReplayInputs | null },
): JSX.Element {
  /* eslint-disable solid/reactivity */
  const span = { start: props.session.start, frames: props.session.frames };
  const samples = keptInputFrames(props.source, props.width * props.height);
  /* eslint-enable solid/reactivity */
  let disposed = false;
  let opened: RawChoice | null = null;
  const [choice] = createResource(async () => {
    const c = await chooseRawFrames({ inputs: props.replay, span, samples });
    if (c.kind === 'replay' && disposed) c.frames.dispose();
    else opened = c;
    return c;
  });
  onCleanup(() => {
    disposed = true;
    if (opened?.kind === 'replay') opened.frames.dispose();
  });
  return (
    <Show
      when={choice()}
      fallback={
        <p class="cala-muted" data-testid="factors-opening">
          Opening the recording for the Raw view…
        </p>
      }
    >
      {(c) => <InspectorBody {...props} raw={c()} />}
    </Show>
  );
}

function InspectorBody(props: FactorsInspectorProps & { raw: RawChoice }): JSX.Element {
  /* eslint-disable solid/reactivity */
  const src = props.source;
  const raw = props.raw;
  const { width, height } = props;
  const px = width * height;
  const sess = props.session;
  const declared = props.range;
  const recordingFps = props.fps;
  /* eslint-enable solid/reactivity */
  const end = sess.start + sess.frames;
  const windows = windowsIn(src.info.windows, sess.start, sess.frames);
  const rawFrames: RawFrames = raw.frames;
  const marks = rawFrames.marks(sess.start, end);
  const hasRaw = rawFrames.everyFrame || marks.length > 0;
  const theme = createThemeVersion();

  const [mode, setModeSignal] = createSignal<Mode>(hasRaw ? 'diff' : 'rebuilt');
  const [frame, setFrame] = createSignal(
    hasRaw ? (rawFrames.nearest(sess.start, sess.start, end) ?? sess.start) : sess.start,
  );
  const [grids, setGrids] = createSignal<[boolean, boolean]>([true, false]);
  const [shade, setShade] = createSignal<Shade>('none');
  const [shadeGrid, setShadeGrid] = createSignal<0 | 1>(0);
  const [scope, setScope] = createSignal<Scope>('window');
  const [picked, setPicked] = createSignal<TileStat | null>(null);
  const [scan, setScan] = createSignal<Scan | null>(null);
  const [scanning, setScanning] = createSignal<number | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [playing, setPlaying] = createSignal(false);
  /**
   * Playback speed, frames per second: frames of the recording in Rebuilt, frames with a raw view
   * in Raw and Difference. Above the display's refresh rate frames are skipped, not slowed.
   */
  const [speed, setSpeed] = createSignal(
    Number.isFinite(recordingFps) && recordingFps > 0 ? recordingFps : FALLBACK_PLAYBACK_FPS,
  );
  const [loop, setLoop] = createSignal(true);
  /** Frames advanced and drawn in the last second of play (null: not playing). */
  const [rate, setRate] = createSignal<{ advanced: number; drawn: number } | null>(null);
  /** When each step of play was taken and how many frames it advanced, ms (the last second's). */
  const steps: { t: number; n: number }[] = [];
  /** When each frame of play was drawn, ms (the last second's). */
  const draws: number[] = [];

  const needsRaw = (m: Mode = mode()) => m === 'raw' || m === 'diff';
  /** In raw and difference views the frame snaps to the nearest frame with a raw view. */
  const snap = (f: number, m: Mode = mode()): number =>
    needsRaw(m) ? (rawFrames.nearest(f, sess.start, end) ?? f) : f;
  // The frame snaps with the mode, in one update: no render shows the new mode on an unsnapped frame.
  const setMode = (m: Mode) =>
    batch(() => {
      setModeSignal(m);
      setFrame((f) => snap(f, m));
      if (m === 'leftover') pause();
    });

  // Display levels: held by hand from the declared ranges, never fitted from the data.
  const grey = createHeldRange();
  if (declared) grey.setManual({ ...declared });
  const DIFF_DECLARED = { lo: -DIFF_LIMIT, hi: DIFF_LIMIT };
  const diff = createHeldRange();
  diff.setManual({ ...DIFF_DECLARED });

  const current = () => windowAt(windows, frame());
  /**
   * The newest decoded window delivered for the window the slider asks for. Reads may overlap
   * and resolve out of order: a result is taken only if no newer request was made after it.
   */
  const [shown, setShown] = createSignal<InspectedWindow | null>(null);
  let windowToken = 0;
  createEffect(
    on(current, (w) => {
      if (!w) return;
      // The token moves first: a read still pending for another window is dropped when it lands.
      const token = ++windowToken;
      const now = src.windowNow(w);
      if (now) {
        setShown(now);
        return;
      }
      src.window(w).then(
        (v) => {
          if (token !== windowToken) return;
          setError(null);
          setShown(v);
        },
        (err: unknown) => {
          if (token === windowToken) setError(errMsg(err));
        },
      );
    }),
  );
  /** The shown window, if it holds the frame the slider asks for (else: still reading it). */
  const ready = (): InspectedWindow | null => {
    const w = shown();
    const c = current();
    return w && c && w.window.index === c.index ? w : null;
  };
  // Read ahead: the window after the shown one (the first again when play loops).
  createEffect(
    on(shown, (w) => {
      if (!w) return;
      const i = windows.findIndex((x) => x.index === w.window.index);
      const next = windows[i + 1] ?? (loop() ? windows[0] : undefined);
      if (next && next.index !== w.window.index) src.prefetch(next);
    }),
  );

  const [sigma] = createResource(() => src.noiseMap(sess.index, px));

  /**
   * Replay frames: how far they are from the compressor's input at the kept samples of the
   * session, measured one frame at a time behind the frames on screen (null: not measured yet).
   */
  const [gap, setGap] = createSignal<ReplayGap | null>(null);
  const [gapDone, setGapDone] = createSignal(false);
  let gapStopped = false;
  onCleanup(() => (gapStopped = true));
  createEffect(
    on(sigma, (s) => {
      if (raw.kind !== 'replay' || !s) return;
      const replay = raw.frames;
      void measureReplayGap({
        frames: sampleFramesIn(sess.start, end),
        replay: (f) => replay.readOnce(f),
        sample: (f) => src.sample(f, px),
        sigma: s,
        width,
        height,
        onFrame: setGap,
        stopped: () => gapStopped,
      }).then(() => setGapDone(true));
    }),
  );

  /** The raw view of the newest frame asked for (`values` null: its file is missing). */
  const [rawShown, setRawShown] = createSignal<{
    frame: number;
    values: Float32Array | null;
  } | null>(null);
  let rawToken = 0;
  let rawAhead: { frame: number; read: Promise<Float32Array | null> } | null = null;
  const readRaw = (f: number) => (rawAhead?.frame === f ? rawAhead.read : rawFrames.read(f));
  createEffect(
    on(
      () => (needsRaw() && rawFrames.has(frame()) ? frame() : null),
      (f) => {
        const token = ++rawToken;
        if (f === null || rawShown()?.frame === f) return;
        readRaw(f).then(
          (values) => {
            if (token !== rawToken) return;
            setRawShown({ frame: f, values });
            const n = playing() ? rawFrames.next(f, end) : null;
            rawAhead = n === null ? null : { frame: n, read: rawFrames.read(n) };
          },
          (err: unknown) => {
            if (token === rawToken) setError(errMsg(err));
          },
        );
      },
    ),
  );

  const leftoverMap = createMemo(() => {
    const w = ready();
    const s = sigma();
    return w && s && mode() === 'leftover' ? leftoverOf(w.discarded(), s) : null;
  });

  const rebuildBuf = new Float32Array(px);
  const diffBuf = new Float32Array(px);
  /**
   * What the image shows for the frame and view asked for: a picture, `'wait'` while its data is
   * read (the last picture stays up), or why there is none.
   */
  const picture = ():
    { values: Float32Array; lo: number; hi: number; lut: Uint8Array } | 'wait' | string => {
    const m = mode();
    const f = frame();
    const s = sigma();
    if (m === 'leftover') {
      if (sigma.loading) return 'wait';
      if (!s) return "Discover's noise map was not kept for this session.";
      if (scope() === 'run') {
        const l = scan()?.leftover;
        return l
          ? { values: l, lo: -LEFTOVER_LIMIT, hi: LEFTOVER_LIMIT, lut: ORANGE_PURPLE_LUT }
          : 'Scan the windows for the leftover map of the whole session.';
      }
      const l = leftoverMap();
      return l
        ? { values: l, lo: -LEFTOVER_LIMIT, hi: LEFTOVER_LIMIT, lut: ORANGE_PURPLE_LUT }
        : 'wait';
    }
    const g = grey.range();
    if (m === 'rebuilt') {
      if (!g) return 'This export holds no display range for frames.';
      const w = ready();
      return w ? { values: w.rebuild(f, rebuildBuf), lo: g.lo, hi: g.hi, lut: GREY_LUT } : 'wait';
    }
    if (!rawFrames.has(f))
      return 'This frame has no raw view: the run keeps one input frame in 300.';
    const r = rawShown();
    if (!r || r.frame !== f) return 'wait';
    if (!r.values)
      return raw.kind === 'replay'
        ? 'This frame could not be re-read from the recording.'
        : 'The kept input frame could not be read.';
    if (m === 'raw') {
      if (!g) return 'This export holds no display range for frames.';
      return { values: r.values, lo: g.lo, hi: g.hi, lut: GREY_LUT };
    }
    if (sigma.loading) return 'wait';
    if (!s) return "Discover's noise map was not kept for this session.";
    const w = ready();
    if (!w) return 'wait';
    const d = diff.range() ?? DIFF_DECLARED;
    return {
      values: sigmaDiff(r.values, w.rebuild(f, rebuildBuf), s, diffBuf),
      lo: d.lo,
      hi: d.hi,
      lut: ORANGE_PURPLE_LUT,
    };
  };

  let image!: HTMLCanvasElement;
  let overlay!: HTMLCanvasElement;
  const [empty, setEmpty] = createSignal<string | null>(null);
  /** The mode and frame the image shows (null: none yet, or a message). */
  const [drawn, setDrawn] = createSignal<string | null>(null);
  const rgba = new Uint8ClampedArray(px * 4);
  const imageData = new ImageData(rgba, width, height);
  createEffect(() => {
    grey.revision();
    diff.revision();
    const v = picture();
    const ctx = image?.getContext('2d');
    if (!ctx) return;
    if (v === 'wait') {
      // The last picture stays up until the asked frame is ready; nothing is cleared.
      if (untrack(drawn) === null) setEmpty('Reading…');
      return;
    }
    if (typeof v === 'string') {
      // A message is no frame to play on: play stops rather than wait for a frame that never comes.
      if (untrack(playing)) pause();
      setEmpty(v);
      setDrawn(null);
      ctx.clearRect(0, 0, width, height);
      return;
    }
    setEmpty(null);
    lutToRgba(v.values, v.lo, v.hi, v.lut, MISSING_RGBA, rgba);
    ctx.putImageData(imageData, 0, 0);
    setDrawn(`${untrack(mode)}:${untrack(frame)}`);
    if (untrack(playing)) draws.push(performance.now());
  });

  createEffect(() => {
    theme();
    const ctx = overlay?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const w = shown();
    if (!w) return;
    const sh = shade();
    const sg = shadeGrid();
    ctx.font = `${Math.max(9, Math.round(w.tile / 5))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of w.tiles) {
      if (sh !== 'none' && t.grid === sg) {
        const v = sh === 'rank' ? t.rank / RANK_SCALE_MAX : explainedOf(t);
        if (Number.isFinite(v)) {
          ctx.fillStyle = lutColor(VIRIDIS_LUT, v, 0.35);
          ctx.fillRect(t.x0, t.y0, t.w, t.h);
          ctx.fillStyle = CELL_COLOR;
          const label = sh === 'rank' ? String(t.rank) : `${Math.round(100 * explainedOf(t))}%`;
          ctx.fillText(label, t.x0 + t.w / 2, t.y0 + t.h / 2);
        }
      }
    }
    ctx.lineWidth = 1;
    for (const g of [0, 1] as const) {
      if (!grids()[g]) continue;
      ctx.strokeStyle = GRID_COLOR[g];
      ctx.setLineDash(g === 1 ? [4, 3] : []);
      for (const t of w.tiles)
        if (t.grid === g) ctx.strokeRect(t.x0 + 0.5, t.y0 + 0.5, t.w - 1, t.h - 1);
    }
    ctx.setLineDash([]);
    const p = picked();
    if (p) {
      const geo = props.geometry;
      if (geo) {
        ctx.fillStyle = CELL_COLOR;
        for (const c of geo.shapes) {
          if (c.x1 <= p.x0 || c.x0 >= p.x0 + p.w || c.y1 <= p.y0 || c.y0 >= p.y0 + p.h) continue;
          for (const q of c.contour) ctx.fillRect(q % width, Math.floor(q / width), 1, 1);
        }
      }
      ctx.strokeStyle = resolveCssColor(overlay, 'var(--accent)');
      ctx.lineWidth = 2;
      ctx.strokeRect(p.x0 + 1, p.y0 + 1, p.w - 2, p.h - 2);
    }
  });

  // A picked tile follows the window: the same place on the same grid.
  createEffect(
    on(shown, (w) => {
      const p = untrack(picked);
      if (!w || !p) return;
      setPicked(w.tiles.find((t) => t.grid === p.grid && t.x0 === p.x0 && t.y0 === p.y0) ?? null);
    }),
  );

  const pick = (e: MouseEvent) => {
    const w = shown();
    if (!w) return;
    const r = overlay.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * width);
    const y = Math.floor(((e.clientY - r.top) / r.height) * height);
    setPicked(tileAt(w.tiles, shadeGrid(), x, y));
  };

  // Play: steps the frame at `speed` frames per second, each step only once the last is drawn.
  let stopPlayback: (() => void) | null = null;
  let rateTimer: ReturnType<typeof setInterval> | undefined;
  const canPlay = () => mode() !== 'leftover' && (!needsRaw() || hasRaw);
  function pause(): void {
    stopPlayback?.();
    stopPlayback = null;
    clearInterval(rateTimer);
    setPlaying(false);
    setRate(null);
  }
  function play(): void {
    if (playing() || !canPlay()) return;
    const raw = needsRaw() ? rawFrames : null;
    if (playNext(frame(), sess.start, end, raw, false) === null) {
      const first = playNext(frame(), sess.start, end, raw, true);
      if (first !== null) setFrame(first);
    }
    setPlaying(true);
    steps.length = 0;
    draws.length = 0;
    rateTimer = setInterval(() => {
      const since = performance.now() - 1000;
      while (steps.length && steps[0].t < since) steps.shift();
      while (draws.length && draws[0] < since) draws.shift();
      setRate({ advanced: steps.reduce((a, x) => a + x.n, 0), drawn: draws.length });
    }, RATE_READOUT_MS);
    stopPlayback = startPlayback({
      fps: () => speed(),
      busy: () => drawn() !== `${mode()}:${frame()}`,
      step: (n) => {
        const raw = needsRaw() ? rawFrames : null;
        let f = frame();
        for (let i = 0; i < n; i++) {
          const next = playNext(f, sess.start, end, raw, loop());
          if (next === null) {
            if (i === 0) return false;
            break;
          }
          f = next;
        }
        steps.push({ t: performance.now(), n });
        setFrame(f);
        return true;
      },
      onEnd: pause,
      keepRate: true,
    });
  }
  onCleanup(pause);
  const scrubTo = (f: number) => {
    pause();
    setFrame(snap(Math.max(sess.start, Math.min(end - 1, f))));
  };

  async function runScan(): Promise<void> {
    const s = sigma();
    const acc = s ? new LeftoverMean(px) : null;
    const out = new Map<number, { rank: number; leftover: number }>();
    setScanning(0);
    try {
      for (const [i, w] of windows.entries()) {
        const { tiles, discarded } = await src.summary(w);
        const frames = Math.min(w.start + w.frames, end) - Math.max(w.start, sess.start);
        const left = s ? leftoverOf(discarded, s) : null;
        if (left && acc) acc.add(left, frames);
        out.set(w.index, { rank: meanRank(tiles), leftover: left ? finiteMean(left) : NaN });
        setScanning(i + 1);
      }
      setScan({ windows: out, leftover: acc?.result() ?? null });
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setScanning(null);
    }
  }

  // The window timeline: the session's windows, its frames with a raw view and the current frame.
  type Colour = 'none' | 'rank' | 'leftover';
  const [colour, setColour] = createSignal<Colour>('none');
  let timeline!: HTMLCanvasElement;
  const TL_H = 28;
  createEffect(() => {
    theme();
    const ctx = timeline?.getContext('2d');
    if (!ctx) return;
    const W = timeline.clientWidth || 600;
    if (timeline.width !== W) timeline.width = W;
    const xOf = (f: number) => ((f - sess.start) / Math.max(1, sess.frames)) * W;
    const c = colour();
    const sc = scan();
    const a = resolveCssColor(timeline, 'var(--border-default)');
    const b = resolveCssColor(timeline, 'var(--border-subtle)');
    ctx.clearRect(0, 0, W, TL_H);
    windows.forEach((w, i) => {
      const x0 = xOf(Math.max(w.start, sess.start));
      const x1 = xOf(Math.min(w.start + w.frames, end));
      const st = sc?.windows.get(w.index);
      ctx.fillStyle =
        c === 'rank' && st && Number.isFinite(st.rank)
          ? lutColor(VIRIDIS_LUT, st.rank / RANK_SCALE_MAX)
          : c === 'leftover' && st && Number.isFinite(st.leftover)
            ? lutColor(ORANGE_PURPLE_LUT, (st.leftover / LEFTOVER_LIMIT + 1) / 2)
            : i % 2
              ? a
              : b;
      ctx.fillRect(x0, 6, Math.max(1, x1 - x0 - 1), TL_H - 12);
    });
    ctx.fillStyle = resolveCssColor(timeline, 'var(--text-secondary)');
    for (const f of marks) ctx.fillRect(Math.round(xOf(f)), TL_H - 5, 1, 5);
    ctx.fillRect(0, 0, 2, TL_H);
    ctx.fillStyle = resolveCssColor(timeline, 'var(--accent)');
    ctx.fillRect(Math.round(xOf(frame())) - 1, 0, 2, TL_H);
  });
  const timelinePick = (e: MouseEvent) => {
    const r = timeline.getBoundingClientRect();
    scrubTo(sess.start + Math.round(((e.clientX - r.left) / r.width) * (sess.frames - 1)));
  };

  const legend = () => {
    switch (mode()) {
      case 'raw':
      case 'rebuilt': {
        const g = grey.range();
        if (!g || !declared) return '';
        const atDeclared = g.lo === declared.lo && g.hi === declared.hi;
        return atDeclared
          ? `Grey ${declared.lo} (black) to ${declared.hi} (white), the export's fixed max-image range.`
          : `Grey ${fmtLevel(g.lo)} (black) to ${fmtLevel(g.hi)} (white), set by hand; the export's fixed range is ${declared.lo} to ${declared.hi}.`;
      }
      case 'diff': {
        const d = diff.range() ?? DIFF_DECLARED;
        return `(raw − rebuilt) / σ, purple ${fmtSigned(d.lo)} to orange ${fmtSigned(d.hi)}${d.lo === -DIFF_LIMIT && d.hi === DIFF_LIMIT ? ', fixed' : ', set by hand'}. σ: Discover's per-pixel noise map, the newest of this session.`;
      }
      default:
        return `mean of (difference / σ)² − 1 over the ${scope() === 'run' ? 'session' : 'window'}: 0 is noise only, orange is signal the rank cut dropped (fixed ±${LEFTOVER_LIMIT}).`;
    }
  };

  const kept = sampleFramesIn(sess.start, end).length;
  /** The Raw source line: where Raw comes from and, for replay frames, the measured gap. */
  const rawSource = (): string => {
    if (raw.kind === 'samples') return `Raw: the kept compress input, one frame in ${SAMPLE_EVERY}`;
    const g = gap();
    if (kept === 0) return 'Raw: replay frames · no kept input frame to compare';
    if (!g || g.frames.length === 0)
      return gapDone()
        ? 'Raw: replay frames · vs the compress input: not measured'
        : 'Raw: replay frames · vs the compress input: —';
    return `Raw: replay frames · vs the compress input ${fmtLevel(g.median)} σ median (${g.frames.length}/${kept} kept frames)`;
  };
  const misaligned = () =>
    (gap()?.frames ?? [])
      .filter((f) => f.shift[0] !== 0 || f.shift[1] !== 0)
      .map((f) => `${f.frame - sess.start} (${f.shift[0]}, ${f.shift[1]})`);

  const playTitle = () =>
    mode() === 'leftover'
      ? 'The leftover map is one image per window: nothing to play.'
      : needsRaw() && !rawFrames.everyFrame
        ? `Plays the frames with a raw view only (one in ${SAMPLE_EVERY}), at the set speed.`
        : 'Plays the rebuilt frames of the session at the set speed.';

  return (
    <div class="cala-factors" data-testid="factors-inspector">
      <div class="cala-factors__bar">
        <SegmentedControl
          options={[
            {
              value: 'raw',
              label: 'Raw',
              title:
                raw.kind === 'replay'
                  ? 'The frame re-read from the recording and preprocessed by the replay path, as the Final settle reads the file: registered, flat field and background floor applied as they stand at the end of the run.'
                  : 'The compress input as kept beside the factors: the frame Discover solved (registered, flat field, background floor removed). One frame in 300 is kept.',
            },
            { value: 'rebuilt', label: 'Rebuilt', title: 'The frame rebuilt from the factors.' },
            {
              value: 'diff',
              label: 'Difference',
              title: "(raw − rebuilt) / σ with Discover's noise map, on ±3σ unless set by hand.",
            },
            {
              value: 'leftover',
              label: 'Leftover',
              title:
                'Per pixel, the variance the rank cut removed over σ², minus 1: where compression drops real signal.',
            },
          ]}
          value={mode()}
          onChange={setMode}
          aria-label="Factors view"
          size="sm"
          testid="factors-mode"
        />
        <span
          class="cala-factors__scope"
          classList={{ 'cala-factors__hidden': mode() !== 'leftover' }}
          aria-hidden={mode() !== 'leftover'}
        >
          <SegmentedControl
            options={[
              { value: 'window', label: 'Window', title: 'The current window' },
              {
                value: 'run',
                label: 'Session',
                title: 'Every window of the session, weighted by frames (needs a scan)',
              },
            ]}
            value={scope()}
            onChange={setScope}
            aria-label="Leftover scope"
            size="sm"
          />
        </span>
      </div>
      <div class="cala-factors__bar cala-factors__source">
        <span class="cala-muted cala-factors__source-text" data-testid="factors-raw-source">
          {rawSource()}
        </span>
        <HelpTip label="About the Raw view" testid="factors-raw-help" popClass="cala-factors__help">
          <Show
            when={raw.kind === 'replay'}
            fallback={
              <p>
                Raw is the compressor&apos;s input kept beside the factors, one frame in{' '}
                {SAMPLE_EVERY}, so Raw and Difference exist on those frames only. The recording is
                not re-read: {raw.kind === 'samples' ? raw.why : ''} Folder access cannot fix this
                here: the factors live only in the page that ran the run, which keeps the files it
                read.
              </p>
            }
          >
            <p>
              Raw is the frame re-read from the recording and preprocessed by the replay path (the
              Final settle&apos;s reading of the file), with the corrections as they stand at the
              end of the run: the newest flat field, the recorded motion and each session&apos;s
              final background floor. The compressor read each frame with the corrections of its
              time.
            </p>
            <p data-testid="factors-raw-gap">
              {(() => {
                const g = gap();
                if (kept === 0) return 'The session has no kept input frame to compare with.';
                if (!g || g.frames.length === 0) return 'Comparing with the kept input frames…';
                return `At ${g.frames.length} of the ${kept} kept input frames the replay frame differs from the compressor's input by ${fmtLevel(g.median)} σ (median over pixels), ${fmtLevel(g.p99)} σ at the 99th percentile (medians over the frames).`;
              })()}{' '}
              <Show when={gap()}>
                {misaligned().length === 0
                  ? 'Each lines up best with its input unshifted (of shifts up to 1 px).'
                  : `Closer with a 1-px shift (frame (dy, dx)): ${misaligned().join(', ')}.`}
              </Show>
            </p>
          </Show>
        </HelpTip>
      </div>
      <div class="cala-factors__bar">
        <label>
          <input
            type="checkbox"
            checked={grids()[0]}
            onChange={(e) => setGrids([e.currentTarget.checked, grids()[1]])}
          />{' '}
          Grid A
        </label>
        <label>
          <input
            type="checkbox"
            checked={grids()[1]}
            onChange={(e) => setGrids([grids()[0], e.currentTarget.checked])}
          />{' '}
          Grid B (offset half a tile, dashed)
        </label>
        <SegmentedControl
          options={[
            { value: 'none', label: 'No shade' },
            { value: 'rank', label: 'Rank', title: `Components kept, 0 to ${RANK_SCALE_MAX}` },
            {
              value: 'explained',
              label: 'Explained',
              title: "Share of the tile's mean-removed energy the kept components carry, 0 to 100%",
            },
          ]}
          value={shade()}
          onChange={setShade}
          aria-label="Tile shading"
          size="sm"
          testid="factors-shade"
        />
        <SegmentedControl
          options={[
            { value: '0', label: 'A', title: 'Shade and click the tiles of grid A' },
            { value: '1', label: 'B', title: 'Shade and click the tiles of grid B' },
          ]}
          value={String(shadeGrid())}
          onChange={(v) => {
            setShadeGrid(v === '1' ? 1 : 0);
            setPicked(null);
          }}
          aria-label="Tile grid"
          size="sm"
        />
      </div>
      <div class="cala-factors__stage">
        <div
          class="cala-factors__image"
          style={{ '--fi-aspect': `${width / height}`, 'aspect-ratio': `${width} / ${height}` }}
          data-testid="factors-image"
        >
          <canvas ref={image} width={width} height={height} class="cala-factors__canvas" />
          <canvas
            ref={overlay}
            width={width}
            height={height}
            class="cala-factors__canvas cala-factors__overlay"
            onClick={pick}
            aria-label="Factor tiles: click one for its spectrum and components"
            data-testid="factors-overlay"
          />
          <Show when={empty()}>
            {(t) => (
              <p class="cala-factors__empty cala-muted" data-testid="factors-empty">
                {t()}
              </p>
            )}
          </Show>
          <Show when={error()}>
            {(e) => (
              <p class="cala-warning cala-factors__error" role="alert">
                {e()}
              </p>
            )}
          </Show>
        </div>
      </div>
      <div class="cala-factors__levels">
        <Switch>
          <Match when={mode() === 'raw' || mode() === 'rebuilt'}>
            <Show when={declared}>
              {(d) => (
                <RangeControl held={grey} label="Frame" declared={d()} testid="factors-levels" />
              )}
            </Show>
          </Match>
          <Match when={mode() === 'diff'}>
            <RangeControl
              held={diff}
              label="Difference"
              declared={DIFF_DECLARED}
              ramp={lutGradient(ORANGE_PURPLE_LUT)}
              testid="factors-diff-levels"
            />
          </Match>
        </Switch>
        <p class="cala-muted cala-factors__legend" data-testid="factors-legend" title={legend()}>
          {legend()}
        </p>
      </div>
      <Transport
        class="cala-factors__time"
        playing={playing()}
        onToggle={() => (playing() ? pause() : play())}
        playDisabled={!canPlay()}
        playTitle={playTitle()}
        min={sess.start}
        max={end - 1}
        value={frame()}
        onScrub={scrubTo}
        playTestid="factors-play"
        sliderTestid="factors-frame"
      >
        <span class="cala-readout cala-factors__readout" data-testid="factors-readout">
          frame {frame() - sess.start}
          <Show when={current()}>
            {(w) => (
              <>
                {' '}
                · window {w().index} ({w().start - sess.start}–
                {w().start - sess.start + w().frames - 1})
                <Show when={ready()} fallback={<> · reading</>}>
                  {(v) => <> · mean rank {meanRank(v().tiles).toFixed(1)}</>}
                </Show>
              </>
            )}
          </Show>
        </span>
      </Transport>
      <div class="cala-factors__bar">
        <label
          class="cala-factors__speed"
          title="Playback speed, frames per second: of the recording in Rebuilt, of the frames with a raw view in Raw and Difference. Above the display's refresh rate frames are skipped."
        >
          Speed{' '}
          <input
            type="number"
            class="num"
            min={1}
            max={MAX_PLAY_FPS}
            step={1}
            value={speed()}
            onChange={(e) => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v) && v > 0) setSpeed(Math.min(MAX_PLAY_FPS, v));
              else e.currentTarget.value = String(speed());
            }}
            aria-label="Playback speed, frames per second"
            data-testid="factors-speed"
          />{' '}
          <span class="unit">frames/s</span>
        </label>
        <span class="cala-muted num" data-testid="factors-speed-multiple">
          {needsRaw() && !rawFrames.everyFrame
            ? `frames with a raw view only (one in ${SAMPLE_EVERY})`
            : Number.isFinite(recordingFps) && recordingFps > 0
              ? `${String(Number((speed() / recordingFps).toFixed(2)))}× real time (${fmtLevel(recordingFps)} Hz)`
              : 'recording rate unknown'}
        </span>
        <label>
          <input
            type="checkbox"
            checked={loop()}
            onChange={(e) => setLoop(e.currentTarget.checked)}
            data-testid="factors-loop"
          />{' '}
          Loop the session
        </label>
        <span class="cala-muted num" data-testid="factors-play-rate">
          {(() => {
            const r = rate();
            if (!r) return '';
            return r.drawn < r.advanced
              ? `playing ${r.advanced} frames/s, ${r.drawn} drawn`
              : `playing ${r.advanced} frames/s`;
          })()}
        </span>
      </div>
      <canvas
        ref={timeline}
        class="cala-factors__timeline"
        height={TL_H}
        onClick={timelinePick}
        aria-label="Window timeline"
        data-testid="factors-timeline"
      />
      <div class="cala-factors__bar">
        <span class="cala-muted">Windows coloured by</span>
        <SegmentedControl
          options={[
            { value: 'none', label: 'None' },
            { value: 'rank', label: 'Mean rank', title: `0 to ${RANK_SCALE_MAX}` },
            {
              value: 'leftover',
              label: 'Leftover',
              title: `mean over the pixels, ±${LEFTOVER_LIMIT}`,
            },
          ]}
          value={colour()}
          onChange={setColour}
          aria-label="Timeline colour"
          size="sm"
        />
        <button
          type="button"
          class="btn-secondary btn-small"
          disabled={scanning() !== null}
          onClick={() => void runScan()}
          data-testid="factors-scan"
        >
          {scanning() !== null
            ? `Scanning ${scanning()} / ${windows.length}`
            : scan()
              ? 'Scan again'
              : `Scan ${windows.length} windows`}
        </button>
      </div>
      <p class="cala-muted cala-factors__caption">
        {windows.length} window{windows.length === 1 ? '' : 's'} of up to{' '}
        {Math.max(0, ...windows.map((w) => w.frames))} frames, cut at the session start
        {rawFrames.everyFrame ? '' : '; ticks are the frames with a raw view'}. {props.rebuiltNote}
      </p>
      <div class="cala-factors__tile">
        <Show
          when={picked() && shown() ? { t: picked()!, w: shown()! } : null}
          fallback={
            <p class="cala-muted cala-factors__tile-empty">
              Click a tile for its spectrum and components.
            </p>
          }
        >
          {(p) => <TileDetail tile={p().t} window={p().w} frame={frame()} />}
        </Show>
      </div>
    </div>
  );
}

/** A clicked tile: its spectrum with the rank cut, and its spatial and temporal components. */
function TileDetail(props: {
  tile: TileStat;
  window: Awaited<ReturnType<FactorSource['window']>>;
  frame: number;
}): JSX.Element {
  const theme = createThemeVersion();
  const comps = createMemo(() => props.window.components(props.tile.index));
  let spectrum!: HTMLCanvasElement;
  let temporal!: HTMLCanvasElement;
  const SP_W = 280;
  const SP_H = 120;
  createEffect(() => {
    theme();
    const ctx = spectrum?.getContext('2d');
    if (!ctx) return;
    const t = props.tile;
    const c = comps();
    const s = singularValues(c.spatial, t.w * t.h, c.rank);
    const e = t.energy > 0 ? t.energy : 1;
    const bars = [...s].map((v) => (v * v) / e);
    const dropped = droppedNorm(t) ** 2 / e;
    const n = bars.length + 1;
    const bw = SP_W / Math.max(1, n);
    const yOf = (share: number) => {
      const l = Math.log10(Math.max(SPECTRUM_FLOOR, Math.min(1, share)));
      return SP_H - ((l - Math.log10(SPECTRUM_FLOOR)) / -Math.log10(SPECTRUM_FLOOR)) * SP_H;
    };
    ctx.clearRect(0, 0, SP_W, SP_H);
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--stage-discover)');
    bars.forEach((v, i) => ctx.fillRect(i * bw, yOf(v), Math.max(1, bw - 1), SP_H - yOf(v)));
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--text-tertiary)');
    ctx.fillRect(bars.length * bw, yOf(dropped), Math.max(1, bw - 1), SP_H - yOf(dropped));
    ctx.fillStyle = resolveCssColor(spectrum, 'var(--accent)');
    ctx.fillRect(Math.round(bars.length * bw) - 1, 0, 2, SP_H);
  });
  const shown = () => Math.min(SHOW_COMPONENTS, comps().rank);
  const TP_W = 280;
  const TP_ROW = 22;
  createEffect(() => {
    theme();
    const ctx = temporal?.getContext('2d');
    if (!ctx) return;
    const c = comps();
    const k = shown();
    const T = props.window.window.frames;
    const lim = 4 / Math.sqrt(Math.max(1, T));
    ctx.clearRect(0, 0, TP_W, temporal.height);
    ctx.strokeStyle = resolveCssColor(temporal, 'var(--stage-discover)');
    ctx.lineWidth = 1;
    for (let j = 0; j < k; j++) {
      const mid = j * TP_ROW + TP_ROW / 2;
      ctx.beginPath();
      for (let t = 0; t < T; t++) {
        const v = Math.max(-lim, Math.min(lim, c.temporal[t * c.rank + j]));
        const x = (t / Math.max(1, T - 1)) * TP_W;
        const y = mid - (v / lim) * (TP_ROW / 2 - 1);
        if (t === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    const t = props.frame - props.window.window.start;
    if (t < 0 || t >= T) return;
    ctx.fillStyle = resolveCssColor(temporal, 'var(--accent)');
    const x = (t / Math.max(1, T - 1)) * TP_W;
    ctx.fillRect(Math.round(x) - 1, 0, 2, temporal.height);
  });
  return (
    <div class="cala-factors__detail" data-testid="factors-tile">
      <h4 class="panel-label cala-factors__detail-head">
        Tile {props.tile.grid === 0 ? 'A' : 'B'} at ({props.tile.x0}, {props.tile.y0}) px,{' '}
        {props.tile.w} x {props.tile.h}: rank {props.tile.rank} of {props.tile.svdRank} computed,{' '}
        {Math.round(100 * explainedOf(props.tile))}% of the energy kept
      </h4>
      <div class="cala-factors__detail-row">
        <figure
          class="cala-factors__fig"
          title={`Each kept component's share of the tile's mean-removed energy (s² / energy), log axis from ${SPECTRUM_FLOOR} to 1; the grey bar right of the cut (accent line) is everything the rank cut dropped, together.`}
        >
          <canvas
            ref={spectrum}
            width={SP_W}
            height={SP_H}
            class="cala-factors__plot"
            aria-label="Singular-value spectrum"
            data-testid="factors-spectrum"
          />
          <figcaption class="cala-muted">
            Spectrum: s² / energy, log {SPECTRUM_FLOOR} to 1; grey: dropped
          </figcaption>
        </figure>
        <figure
          class="cala-factors__fig"
          title="Spatial components as unit vectors, purple −4 to orange +4 times 1/√pixels (fixed), largest first."
        >
          <div class="cala-factors__comps" data-testid="factors-spatial">
            <For each={Array.from({ length: shown() }, (_, j) => j)}>
              {(j) => <SpatialComponent tile={props.tile} comps={comps()} j={j} />}
            </For>
          </div>
          <figcaption class="cala-muted">Spatial: ±4/√pixels, fixed</figcaption>
        </figure>
        <figure
          class="cala-factors__fig"
          title="Temporal components of the window as unit vectors, ±4/√frames (fixed); the accent line is the current frame."
        >
          <canvas
            ref={temporal}
            width={TP_W}
            height={SHOW_COMPONENTS * TP_ROW}
            class="cala-factors__plot"
            aria-label="Temporal components"
            data-testid="factors-temporal"
          />
          <figcaption class="cala-muted">Temporal: ±4/√frames, fixed; accent: frame</figcaption>
        </figure>
      </div>
    </div>
  );
}

function SpatialComponent(props: {
  tile: TileStat;
  comps: { rank: number; spatial: Float32Array };
  j: number;
}): JSX.Element {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    const { w, h } = props.tile;
    const { rank, spatial } = props.comps;
    const j = props.j;
    const P = w * h;
    let norm = 0;
    for (let p = 0; p < P; p++) norm += spatial[p * rank + j] ** 2;
    norm = Math.sqrt(norm) || 1;
    const unit = new Float32Array(P);
    for (let p = 0; p < P; p++) unit[p] = spatial[p * rank + j] / norm;
    const lim = 4 / Math.sqrt(P);
    ctx.putImageData(new ImageData(lutToRgba(unit, -lim, lim, ORANGE_PURPLE_LUT), w, h), 0, 0);
  });
  return (
    <canvas
      ref={canvas}
      width={props.tile.w}
      height={props.tile.h}
      class="cala-factors__comp"
      aria-label={`Spatial component ${props.j + 1}`}
    />
  );
}
