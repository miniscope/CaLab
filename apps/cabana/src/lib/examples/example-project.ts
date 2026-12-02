/**
 * A two-session open-field animal project as files below the animal folder: the app's built-in
 * examples (`scenarios.ts`), CaBaNA's tests, the e2e and `scripts/example-project.ts`. Everything
 * is simulated from a fixed seed, so the same options give the same bytes.
 *
 * - Session A has a cala result, CaDecon activity made from it and an imported behaviour
 *   artifact. Its tracking has planted problems (`PLANTED` by default, see `ExampleOptions`).
 * - Session B has a cala result only and behaviour files in its folder that are not imported yet.
 *
 * Positions are 40 x 40 cm; session A's are in camera pixels (10 px per cm, a 40 px margin, image
 * rows downward), which the project's defaults turn into cm (`defaults.cabana`).
 *
 * Node loads this file (the script and the e2e), so it imports package modules by path rather than
 * through the barrels, whose JSON-schema imports Node's loader refuses.
 */
import { zlibSync } from './png-deflate.ts';
import { buildCalaExport } from '../../../../../packages/io/src/cala-export-build.ts';
import { writeCadeconActivity } from '../../../../../packages/io/src/cadecon-activity.ts';
import { memorySink } from '../../../../../packages/io/src/memory-sink.ts';
import { sha256Hex } from '../../../../../packages/io/src/behavior/hash.ts';
import { writeNpy } from '../../../../../packages/io/src/npy-writer.ts';
import { zipFiles } from '../../../../../packages/io/src/zip.ts';
import { parseMiniscopeTimestamps } from '../../../../../packages/io/src/behavior/timestamps.ts';
import {
  parseEpochsCsv,
  parseMarkersCsv,
  parsePositionCsv,
} from '../../../../../packages/io/src/behavior/tables.ts';
import { emptyProject } from '../../../../../packages/project/src/model.ts';
import type {
  BehaviorFile,
  ProjectFile,
  RunFile,
} from '../../../../../packages/project/src/generated/files';
import { behaviorRunFile } from '../behavior-run.ts';

/**
 * Round footprints on a 64 x 64 field (a 6 x 4 grid with jitter, Gaussian weights of 2.5 px s.d.
 * cut at 3 s.d.), and cala QC labels with one cell in six failing: for the rich example only.
 */
function blobFootprints(seed: number): {
  fov: [number, number];
  centroidsYx: Float32Array;
  footprints: { starts: Uint32Array; pixels: Uint32Array; values: Float32Array };
  qcPass: number[];
} {
  const size = 64;
  const n = CELL_IDS.length;
  let r = seed * 7919 + 1;
  const rand = () => (r = (r * 48271) % 2147483647) / 2147483647;
  const centroidsYx = new Float32Array(2 * n);
  const starts = [0];
  const pixels: number[] = [];
  const values: number[] = [];
  for (let i = 0; i < n; i++) {
    const cy = 8 + Math.floor(i / 6) * 15 + rand() * 4;
    const cx = 6 + (i % 6) * 10 + rand() * 3;
    centroidsYx[2 * i] = cy;
    centroidsYx[2 * i + 1] = cx;
    for (let y = Math.floor(cy - 7); y <= Math.ceil(cy + 7); y++)
      for (let x = Math.floor(cx - 7); x <= Math.ceil(cx + 7); x++) {
        const d2 = (y - cy) ** 2 + (x - cx) ** 2;
        if (y < 0 || x < 0 || y >= size || x >= size || d2 > 7.5 ** 2) continue;
        pixels.push(y * size + x);
        values.push((0.5 + 0.5 * rand()) * Math.exp(-d2 / (2 * 2.5 ** 2)));
      }
    starts.push(pixels.length);
  }
  return {
    fov: [size, size],
    centroidsYx,
    footprints: {
      starts: Uint32Array.from(starts),
      pixels: Uint32Array.from(pixels),
      values: Float32Array.from(values),
    },
    qcPass: Array.from({ length: n }, (_, i) => (i % 6 === 5 ? 0 : 1)),
  };
}

/** Session A (cala, CaDecon, imported behaviour). */
export const SESSION_A = '2026_12_01/10_00_00';
/** Session B (cala only, behaviour files not imported). */
export const SESSION_B = '2026_12_02/10_00_00';
export const MINISCOPE = 'My_V4_Miniscope';
export const BEHAV_CAM = 'BehavCam_0';
export const REF_A = `${SESSION_A}/${MINISCOPE}`;
export const REF_B = `${SESSION_B}/${MINISCOPE}`;
export const CALA_RUN_A = '2026-12-01_11-00-00_cala';
export const CALA_RUN_B = '2026-12-02_11-00-00_cala';
export const CADECON_RUN_A = '2026-12-01_12-00-00_cadecon';
export const BEHAVIOR_RUN_A = '2026-12-01_12-30-00_behavior';
/** Cells of both sessions' exports; ids are not 0..N-1. */
export const CELL_IDS = Array.from({ length: 24 }, (_, i) => 3 * i + 1);
/** Neural and camera frame rate, Hz. */
export const FPS = 30;
/** Frames of each session (120 s). */
export const FRAMES = 3600;
/** Camera pixels per cm and margin of session A's positions. */
export const PX_PER_CM = 10;
export const MARGIN_PX = 40;
/** The arena's side, cm. */
export const ARENA_CM = 40;

/** Problems planted in a session's tracking, as camera frame numbers. */
export interface TrackingFaults {
  /** Single lost frames, inside stretches that preprocessing bridges. */
  scattered: readonly number[];
  /** One run of lost frames that stays missing: `[first, last]`. */
  dropout: readonly [number, number];
  /** Frames where the tracker jumps to a corner for two frames and back. */
  jumps: readonly number[];
  /** Camera frames that were never written: one long interval, `[first, last]`. */
  droppedFrames: readonly [number, number];
}

/**
 * What is planted in session A's tracking by default, and what the position checks must find in
 * it with the project's defaults. All of it lies in the first 2 min.
 */
export const PLANTED: TrackingFaults = {
  scattered: [150, 400, 640, 900, 1210, 1900, 2400, 3000],
  /** 4 s. */
  dropout: [1500, 1619],
  jumps: [300, 800, 1100, 2000, 2800],
  droppedFrames: [2200, 2205],
};

/**
 * Tracking that loses the animal often, for a session of at least 10 min: 102 single lost frames
 * (one every 4.6 s outside the dropout), a 70 s dropout from 200 s, ten jumps and 0.5 s of frames
 * never written.
 */
export const HEAVY_TRACKING: TrackingFaults = {
  scattered: Array.from({ length: 120 }, (_, i) => 61 + 137 * i).filter(
    (f) => f < 5900 || f > 8300,
  ),
  dropout: [6000, 8099],
  jumps: [900, 2500, 4100, 5200, 9000, 10600, 12100, 13700, 15300, 16900],
  droppedFrames: [11000, 11014],
};

/**
 * A camera clock that is not the neural clock: camera time = neural time / `scale` + `offset_s`,
 * so neural time = `scale` × (camera time − `offset_s`) as `preprocess.clock` reads it.
 */
export interface CameraClock {
  /** Camera time at neural time zero, s. */
  offset_s: number;
  /** Neural seconds per camera second (ratio). */
  scale: number;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A smooth walk in the arena (cm), one point per frame, mean speed near 8 cm/s. */
function walk(seed: number, n: number): { x: number[]; y: number[] } {
  const r = rng(seed);
  const gauss = () => {
    const u = Math.max(r(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
  };
  let x = 20;
  let y = 20;
  let vx = 0;
  let vy = 0;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < n; i++) {
    vx = 0.97 * vx + 0.45 * gauss();
    vy = 0.97 * vy + 0.45 * gauss();
    x += vx / FPS;
    y += vy / FPS;
    if (x < 2 || x > ARENA_CM - 2) {
      vx = -vx;
      x = Math.min(Math.max(x, 2), ARENA_CM - 2);
    }
    if (y < 2 || y > ARENA_CM - 2) {
      vy = -vy;
      y = Math.min(Math.max(y, 2), ARENA_CM - 2);
    }
    xs.push(x);
    ys.push(y);
  }
  return { x: xs, y: ys };
}

/** Frame times in ms as the Miniscope DAQ writes them (whole milliseconds). */
const stampMs = (frame: number, offsetMs: number) => Math.round((frame * 1000) / FPS) + offsetMs;

function timestampsCsv(frames: number[], offsetMs: number): string {
  return (
    'Frame Number,Time Stamp (ms),Buffer Index\n' +
    frames.map((f) => `${f},${stampMs(f, offsetMs)},0`).join('\n') +
    '\n'
  );
}

/** Activity of place-like cells: counts per frame and a calcium trace per cell, cell after cell. */
function neural(
  seed: number,
  x: number[],
  y: number[],
  nFrames: number = FRAMES,
  tones: readonly number[] | null = null,
) {
  const r = rng(seed);
  const n = CELL_IDS.length;
  const activity = new Float32Array(n * nFrames);
  const traces = new Float32Array(n * nFrames);
  // With tones: cells 8-13 respond for 2 s after a tone, 14-15 are suppressed by it, and 16-19
  // fire more in the center zone, so the PETH and auROC workspaces have something to find.
  const toneAt = (f: number): boolean =>
    tones !== null && tones.some((t) => f / FPS >= t && f / FPS < t + 2);
  const decay = Math.exp(-1 / (FPS * 0.5));
  for (let c = 0; c < n; c++) {
    const place = c < 8;
    const cx = 6 + r() * 28;
    const cy = 6 + r() * 28;
    let a = 0;
    for (let f = 0; f < nFrames; f++) {
      const d2 = (x[f] - cx) ** 2 + (y[f] - cy) ** 2;
      let rate = place ? 0.1 + 15 * Math.exp(-d2 / (2 * 5 * 5)) : 0.3;
      if (tones !== null) {
        const center = Math.abs(x[f] - 20) < 10 && Math.abs(y[f] - 20) < 10;
        if (c >= 8 && c < 14) rate = toneAt(f) ? 4 : 0.3;
        else if (c >= 14 && c < 16) rate = toneAt(f) ? 0.1 : 2;
        else if (c >= 16 && c < 20) rate = center ? 2.5 : 0.4;
      }
      const spike = r() < rate / FPS ? 1 : 0;
      activity[c * nFrames + f] = spike;
      a = a * decay + spike;
      traces[c * nFrames + f] = a + (r() - 0.5) * 0.06;
    }
  }
  return { activity, traces };
}

const runFile = (
  id: string,
  app: string,
  created: string,
  links: RunFile['links'],
  results: RunFile['results'],
): RunFile => ({
  format: 'calab-run',
  version: 2,
  run: {
    id,
    app,
    app_version: 'example',
    engine_version: null,
    git_commit: null,
    project: 'p-7f3a9c21',
    plan: null,
    status: 'finished',
    stopped: null,
    created,
    updated: created,
  },
  inputs: [],
  links,
  config: {
    schema: `${app}-params`,
    params_version: 1,
    requested: {},
    sources: {},
    ignored: [],
    resolved: {},
    fingerprint: null,
  },
  derived: {},
  frame: null,
  stages: [],
  results,
  record: {},
});

const calaRun = (id: string, ref: string, created: string): RunFile =>
  runFile(
    id,
    'cala',
    created,
    [],
    [
      {
        scope: 'stream',
        stream: ref,
        sessions: [],
        status: 'written',
        artifact: 'cala-export',
        path: `${ref}/cala-export.npz`,
        id_space: `cala:${id}`,
        cells: CELL_IDS.length,
        created,
      },
    ],
  );

/** Position and time stamps of a session as the CSV files a lab writes. */
interface SessionCsv {
  timestamps: string;
  position: string;
  zones: string;
  tones: string;
}

/** What is planted in a session's behaviour files. */
interface SessionPlan {
  /** Tracking faults, or null for clean tracking. */
  faults: TrackingFaults | null;
  /** The camera's clock (null: the neural clock's DAQ stamps both). */
  clock: CameraClock | null;
  /** Tone markers added to the tone file only (no cell responds to them), s on the neural clock. */
  extraTones: readonly number[];
}

function sessionCsv(
  seed: number,
  plan: SessionPlan,
  units: 'px' | 'cm',
  nFrames: number = FRAMES,
  toneTimes: readonly number[] | null = null,
): SessionCsv {
  const { x, y } = walk(seed, nFrames);
  const lost = new Set<number>();
  const skipped = new Set<number>();
  const faults = plan.faults;
  if (faults) {
    for (const f of faults.scattered) lost.add(f);
    for (let f = faults.dropout[0]; f <= faults.dropout[1]; f++) lost.add(f);
    for (let f = faults.droppedFrames[0]; f <= faults.droppedFrames[1]; f++) skipped.add(f);
    for (const j of faults.jumps.filter((j) => j + 2 < nFrames))
      for (const k of [j + 1, j + 2]) {
        const far = x[k] + y[k] < ARENA_CM ? ARENA_CM - 4 : 4;
        x[k] = far;
        y[k] = far;
      }
  }
  const frames = Array.from({ length: nFrames }, (_, i) => i).filter((f) => !skipped.has(f));
  const px = (v: number, flip: boolean) =>
    units === 'px'
      ? flip
        ? MARGIN_PX + PX_PER_CM * ARENA_CM - PX_PER_CM * v
        : MARGIN_PX + PX_PER_CM * v
      : v;
  const num = (v: number) => (units === 'px' ? v.toFixed(1) : v.toFixed(3));
  const position =
    'frame,x,y\n' +
    frames
      .map((f) =>
        lost.has(f) ? `${f},-1,-1` : `${f},${num(px(x[f], false))},${num(px(y[f], true))}`,
      )
      .join('\n') +
    '\n';
  const offset = -17;
  const clock = plan.clock;
  // Times on the camera's clock of a neural-clock time, s.
  const cam = (t: number) => (clock ? t / clock.scale + clock.offset_s : t);
  const timestamps = clock
    ? 'Frame Number,Time Stamp (ms),Buffer Index\n' +
      frames
        .map((f) => `${f},${Math.round(1000 * cam((f * 1000) / FPS / 1000 + offset / 1000))},0`)
        .join('\n') +
      '\n'
    : timestampsCsv(frames, offset);
  // Zones: the inner 20 x 20 cm is the center, scored in 10 s stretches by where the animal was.
  const rows: string[] = ['label,start_s,stop_s'];
  let i = 0;
  while (i < nFrames) {
    const inside = (k: number) => Math.abs(x[k] - 20) < 10 && Math.abs(y[k] - 20) < 10;
    let j = i;
    while (j < nFrames && inside(j) === inside(i)) j++;
    if (j - i >= FPS)
      rows.push(
        `${inside(i) ? 'center' : 'periphery'},${cam(i / FPS).toFixed(3)},${cam(j / FPS).toFixed(3)}`,
      );
    i = j;
  }
  const allTones = [...(toneTimes ?? [20, 60, 100]), ...plan.extraTones];
  const tones =
    toneTimes || plan.extraTones.length > 0 || clock
      ? 'label,time_s\n' + allTones.map((t) => `tone,${cam(t).toFixed(3)}`).join('\n') + '\n'
      : 'label,time_s\ntone,20\ntone,60\ntone,100\n';
  return { timestamps, position, zones: rows.join('\n') + '\n', tones };
}

const enc = (s: string) => new TextEncoder().encode(s);

/** The neural frame times of a session, seconds, as the DAQ's time stamps give them. */
function neuralTimes(nFrames: number = FRAMES): Float64Array {
  return Float64Array.from({ length: nFrames }, (_, f) => stampMs(f, -23) / 1000);
}

/**
 * The project file: two sessions, the project's CaBaNA defaults for session A's camera (its arena
 * scale and, given `clock`, its clock as `preprocess.clock`).
 */
export function exampleProject(
  nFrames: number = FRAMES,
  clock: CameraClock | null = null,
): ProjectFile {
  const p = emptyProject('mouse1', new Date('2026-12-01T09:00:00.000Z'), 'p-7f3a9c21');
  const session = (id: string, start: string, label: string) => ({
    id,
    start,
    label,
    streams: [
      { id: MINISCOPE, role: 'miniscope' as const, frames: nFrames, previous_ids: [] },
      { id: BEHAV_CAM, role: 'behavior-camera' as const, frames: null, previous_ids: [] },
    ],
    files: [],
  });
  return {
    ...p,
    sessions: [
      session(SESSION_A, '2026-12-01T10:00:00.000Z', 'open field, day 1'),
      session(SESSION_B, '2026-12-02T10:00:00.000Z', 'open field, day 2'),
    ],
    defaults: {
      cabana: {
        params_version: 1,
        params: {
          // A two-minute session: 10 s blocks give the stability test eight of them.
          place: { stability_block_s: 10 },
          preprocess: {
            arena: {
              cm_per_px: 1 / PX_PER_CM,
              origin_x_px: MARGIN_PX,
              origin_y_px: MARGIN_PX + PX_PER_CM * ARENA_CM,
              flip_y: true,
              width_cm: ARENA_CM,
              height_cm: ARENA_CM,
            },
            ...(clock ? { clock: { offset_s: clock.offset_s, scale: clock.scale } } : {}),
          },
        },
      },
    },
  };
}

/** A grey arena picture (`MARGIN_PX` around a 40 cm square) as PNG bytes, for the arena view. */
export function arenaFramePng(): Uint8Array {
  const size = 2 * MARGIN_PX + PX_PER_CM * ARENA_CM;
  const raw = new Uint8Array(size * (size + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside =
        x >= MARGIN_PX && x < size - MARGIN_PX && y >= MARGIN_PX && y < size - MARGIN_PX;
      raw[y * (size + 1) + 1 + x] = inside ? 200 : 90;
    }
  }
  return pngGrey(size, size, raw);
}

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function pngGrey(w: number, h: number, scanlines: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    out.set(enc(type), 4);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const head = new Uint8Array(13);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  head[8] = 8;
  head[9] = 0;
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk('IHDR', head),
    chunk('IDAT', zlibSync(scanlines)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** What the example animal is made of. */
export interface ExampleOptions {
  /** Neural and camera frames per session (default {@link FRAMES}). */
  frames?: number;
  /**
   * Tones at jittered intervals (15 to 25 s) that some cells respond to, and cells that follow the
   * center zone: a session long enough for place cells, auROC states and PETH events to show
   * results.
   */
  rich?: boolean;
  /** Session A's tracking faults (default {@link PLANTED}; null: clean tracking). */
  tracking?: TrackingFaults | null;
  /**
   * Session A's behaviour camera on its own clock (default: the neural clock's DAQ stamps it). The
   * project's CaBaNA defaults then hold the clock as `preprocess.clock`, as a lab would enter it.
   */
  cameraClock?: CameraClock | null;
  /** Tone markers added to session A's tone file, s on the neural clock (e.g. past its end). */
  extraTones?: readonly number[];
  /** Whether session A's import has a position (default true): false leaves states and events. */
  position?: boolean;
}

/** Tone times, s: intervals of 15 to 25 s from a fixed generator, ending 10 s before the end. */
export function toneSchedule(durationS: number): number[] {
  const r = rng(77);
  const out: number[] = [];
  for (let t = 15 + r() * 10; t < durationS - 10; t += 15 + r() * 10) out.push(t);
  return out;
}

/** The files of the example animal folder, by path below it. */
export async function exampleAnimalFiles(
  options: ExampleOptions = {},
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const nFrames = options.frames ?? FRAMES;
  const tones = options.rich ? toneSchedule(nFrames / FPS) : null;
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const put = (path: string, bytes: Uint8Array) => files.set(path, new Uint8Array(bytes));
  const times = neuralTimes(nFrames);
  const withPosition = options.position ?? true;
  const clock = options.cameraClock ?? null;
  const a = sessionCsv(
    11,
    {
      faults: options.tracking === undefined ? PLANTED : options.tracking,
      clock,
      extraTones: options.extraTones ?? [],
    },
    'px',
    nFrames,
    tones,
  );
  const b = sessionCsv(12, { faults: null, clock: null, extraTones: [] }, 'cm', nFrames, tones);
  const csv = (session: string, name: string, text: string) => put(`${session}/${name}`, enc(text));
  csv(SESSION_A, 'behavior_timestamps.csv', a.timestamps);
  if (withPosition) csv(SESSION_A, 'position.csv', a.position);
  csv(SESSION_A, 'zone_annotations.csv', a.zones);
  csv(SESSION_A, 'tones.csv', a.tones);
  csv(SESSION_B, 'behavior_timestamps.csv', b.timestamps);
  csv(SESSION_B, 'position.csv', b.position);
  csv(SESSION_B, 'zone_annotations.csv', b.zones);

  // Neural data follows each session's own walk (the activity is tuned to where the animal was).
  const writeCala = async (session: string, ref: string, run: RunFile, seed: number) => {
    const w = walk(seed, nFrames);
    const { activity, traces } = neural(seed + 100, w.x, w.y, nFrames, tones);
    const bytes = await buildCalaExport({
      ...(options.rich ? blobFootprints(seed) : {}),
      ids: CELL_IDS,
      frames: nFrames,
      fps: FPS,
      traces,
      signed: traces.map((v) => v - 0.02),
      run: run as unknown as Record<string, unknown>,
      frameTimes: times,
    });
    const dir = `calab-project/runs/${run.run.id}`;
    put(`${dir}/calab-run.json`, enc(JSON.stringify(run, null, 2)));
    put(`${dir}/${ref}/cala-export.npz`, bytes);
    return { activity, session };
  };
  const calaA = calaRun(CALA_RUN_A, REF_A, '2026-12-01T11:00:00.000Z');
  const calaB = calaRun(CALA_RUN_B, REF_B, '2026-12-02T11:00:00.000Z');
  const { activity } = await writeCala(SESSION_A, REF_A, calaA, 11);
  await writeCala(SESSION_B, REF_B, calaB, 12);

  // CaDecon activity for session A, made from its cala run.
  const deconRun = runFile(
    CADECON_RUN_A,
    'cadecon',
    '2026-12-01T12:00:00.000Z',
    [
      {
        role: 'traces',
        run: CALA_RUN_A,
        stream: REF_A,
        id_space: `cala:${CALA_RUN_A}`,
        artifact: 'cala-export',
        array: 'traces_signed',
        cells: CELL_IDS.length,
      },
    ],
    [
      {
        scope: 'stream',
        stream: REF_A,
        sessions: [],
        status: 'written',
        artifact: 'cadecon-activity',
        path: `${REF_A}/cadecon-activity.npz`,
        id_space: `cala:${CALA_RUN_A}`,
        cells: CELL_IDS.length,
        created: '2026-12-01T12:00:00.000Z',
      },
    ],
  );
  const sink = memorySink();
  const n = CELL_IDS.length;
  await writeCadeconActivity(sink, {
    activity,
    frames: nFrames,
    cellIds: Uint32Array.from(CELL_IDS),
    alpha: new Float32Array(n).fill(1),
    baseline: new Float32Array(n),
    pve: new Float32Array(n).fill(0.8),
    samplingRateHz: FPS,
    frameTimes: times,
    meta: {
      source: {
        run: CALA_RUN_A,
        stream: REF_A,
        id_space: `cala:${CALA_RUN_A}`,
        artifact: 'cala-export',
        array: 'traces_signed',
      },
      skipped_reason: new Array(n).fill(null),
      run: deconRun,
    },
  });
  put(`calab-project/runs/${CADECON_RUN_A}/calab-run.json`, enc(JSON.stringify(deconRun, null, 2)));
  put(
    `calab-project/runs/${CADECON_RUN_A}/${REF_A}/cadecon-activity.npz`,
    new Uint8Array(sink.toArrayBuffer()),
  );

  // Session A's behaviour, imported from its files by the same importer the app uses.
  let project = exampleProject(nFrames, clock);
  const inputs = await Promise.all(
    [
      ['behavior_timestamps.csv', a.timestamps],
      ...(withPosition ? [['position.csv', a.position]] : []),
      ['zone_annotations.csv', a.zones],
      ['tones.csv', a.tones],
    ].map(async ([name, text]) => ({
      path: `${SESSION_A}/${name}`,
      text,
      bytes: enc(text).length,
      sha256: await sha256Hex(enc(text)),
    })),
  );
  // The artifact as `importBehavior` builds it (the app tests that importer; this file stays free
  // of the JSON-schema imports that Node's loader refuses).
  const camera = parseMiniscopeTimestamps(a.timestamps);
  const table = parsePositionCsv(a.position);
  const at = new Map(camera.frames.map((f, i) => [f, camera.t_s[i]]));
  const camRef = `${SESSION_A}/${BEHAV_CAM}`;
  const when = '2026-12-01T12:30:00.000Z';
  const roles: Record<string, [string, string]> = {
    'behavior_timestamps.csv': ['behavior-timestamps', 'miniscope-timestamps'],
    'position.csv': ['behavior-position', 'position-csv'],
    'zone_annotations.csv': ['behavior-epochs', 'epochs-csv'],
    'tones.csv': ['behavior-markers', 'markers-csv'],
  };
  const sources = inputs.map((i) => {
    const [role, format] = roles[i.path.split('/').pop() as string];
    return { path: i.path, role, format, bytes: i.bytes, sha256: i.sha256 };
  });
  const provenance = (method: string) => ({
    run: null,
    method,
    params_fingerprint: null,
    causal: false,
    edited: false,
  });
  // The arrays in the order, dtypes and npz layout `buildBehavior` writes them.
  const nan = (v: number | null) => (v === null ? Number.NaN : v);
  const arrays: [string, Float64Array | Int32Array][] = [
    ['camera.frames', Int32Array.from(camera.frames)],
    ['camera.t_s', Float64Array.from(camera.t_s)],
    ...(withPosition
      ? ([
          ['position.frames', Int32Array.from(table.frames as number[])],
          ['position.t_s', Float64Array.from(table.frames as number[], (f) => at.get(f) as number)],
          ['position.x_px', Float64Array.from(table.x, nan)],
          ['position.y_px', Float64Array.from(table.y, nan)],
        ] as [string, Float64Array | Int32Array][])
      : []),
  ];
  const npz = new Uint8Array(
    zipFiles(
      Object.fromEntries(
        arrays.map(([n, d]) => [`${n}.npy`, new Uint8Array(writeNpy(d, [d.length]))]),
      ),
      { level: 0, mtime: new Date(1980, 0, 1) },
    ),
  );
  const doc: BehaviorFile = {
    format: 'calab-behavior',
    version: 2,
    created: when,
    session: SESSION_A,
    stream: camRef,
    sources,
    individuals: ['animal'],
    clocks: [{ id: 'camera', kind: 'camera', stream: camRef }],
    sync: [],
    arrays: {
      file: 'calab-behavior.npz',
      sha256: await sha256Hex(npz),
      entries: arrays.map(([name, d]) => ({
        name,
        dtype: d instanceof Int32Array ? '<i4' : '<f8',
        shape: [d.length],
      })),
    },
    camera: {
      clock: 'camera',
      frames: 'camera.frames',
      t_s: 'camera.t_s',
      provenance: provenance('miniscope-timestamps'),
    },
    position: withPosition
      ? {
          individual: 0,
          point: 'centroid',
          clock: 'camera',
          frames: 'position.frames',
          t_s: 'position.t_s',
          x_px: 'position.x_px',
          y_px: 'position.y_px',
          x_cm: null,
          y_cm: null,
          confidence: null,
          provenance: provenance('position-csv'),
        }
      : null,
    pose: null,
    head_orientation: null,
    arena: null,
    zones: [],
    epochs: [
      {
        name: 'zone_annotations',
        clock: 'camera',
        exclusive: true,
        source: `${SESSION_A}/zone_annotations.csv`,
        origin: 'imported',
        scorer: null,
        provenance: provenance('epochs-csv'),
        bouts: parseEpochsCsv(a.zones),
      },
    ],
    markers: [
      {
        name: 'tones',
        clock: 'camera',
        source: `${SESSION_A}/tones.csv`,
        provenance: provenance('markers-csv'),
        events: parseMarkersCsv(a.tones),
      },
    ],
    frame_labels: null,
  };
  const imported = { warnings: [] as string[], doc };
  project = {
    ...project,
    sessions: project.sessions.map((s) =>
      s.id === SESSION_A
        ? {
            ...s,
            files: sources.map((f) => ({ ...f, stream: camRef, added: when })),
          }
        : s,
    ),
  };
  const run = behaviorRunFile(
    BEHAVIOR_RUN_A,
    {
      project: project.project.id,
      doc: imported.doc,
      choices: {
        position_units: withPosition ? 'px' : null,
        event_clock: 'camera',
        camera_timestamps: null,
      },
      warnings: imported.warnings,
      started: '2026-12-01T12:30:00.000Z',
      appVersion: 'example',
    },
    new Date('2026-12-01T12:30:00.000Z'),
  );
  put(`calab-project/runs/${BEHAVIOR_RUN_A}/calab-run.json`, enc(JSON.stringify(run, null, 2)));
  put(
    `calab-project/runs/${BEHAVIOR_RUN_A}/${SESSION_A}/calab-behavior.json`,
    enc(JSON.stringify(imported.doc)),
  );
  put(`calab-project/runs/${BEHAVIOR_RUN_A}/${SESSION_A}/calab-behavior.npz`, npz);
  put('calab-project/calab-project.json', enc(JSON.stringify(project, null, 2)));
  put(`${SESSION_B}/arena_frame.png`, arenaFramePng());
  return files;
}
