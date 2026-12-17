/**
 * A session's behavior on its neural frames: the position series from the `calab-behavior`
 * artifact, preprocessing and the position checks through the worker, and epochs and markers
 * placed on the neural clock. Each series goes through {@link clockFor}: a series on the neural
 * clock is identity, one with the artifact's sync to it takes that sync, any other takes
 * `preprocess.clock`.
 */
import { errMsg } from '@calab/core';
import { behaviorF64, clockToNeural, type Behavior, type BehaviorFile } from '@calab/project';
import type { CabanaClient } from './cabana-client.ts';
import type { FlagSpan } from './viz-flags.ts';
import { behaviorQcRequest } from './behavior-qc-request.ts';
import type {
  PositionQcResult,
  TimingChecks,
  BehaviorQcResult,
  PositionSeries,
  PreprocessedArrays,
} from '../workers/cabana-types.ts';
import type { CabanaParams } from '../params/cabana-params.d.ts';

/** The epochs of one file, on the neural clock. */
export interface NeuralEpochSet {
  name: string;
  exclusive: boolean;
  bouts: { label: string; start_s: number; stop_s: number }[];
}

/** The markers of one file, on the neural clock. */
export interface NeuralMarkerSet {
  name: string;
  events: { label: string; time_s: number }[];
}

/** The per-frame label columns of an artifact, each row placed in time on the neural clock. */
export interface NeuralFrameLabels {
  /** The camera frame number of each row. */
  frames: number[];
  /** Neural-clock time of each row, s; NaN where the row's camera frame has no time. */
  timesS: Float64Array;
  columns: {
    name: string;
    kind: 'binary' | 'categorical' | 'signal';
    values: (number | string | null)[];
  }[];
}

/** Behavior on the neural frames and its checks; each part is null with its error when it failed. */
export interface PreparedBehavior {
  series: PositionSeries | null;
  /** Whether the position is on the neural clock (`neural`) or another (`camera`). */
  positionClock: 'camera' | 'neural' | null;
  pre: PreprocessedArrays | null;
  preError: string | null;
  qc: PositionQcResult | null;
  qcError: string | null;
  /** The timing checks; null when they could not run at all (see `timingError`). */
  timing: TimingChecks | null;
  timingError: string | null;
  /** Each position QC event with its start and stop on the neural clock (for marking on plots). */
  qcSpans: FlagSpan[];
  /** The behavior checks; null when they could not run (see `behaviorQcError`). */
  behaviorQc: BehaviorQcResult | null;
  behaviorQcError: string | null;
  /** The epochs analyses use: after `preprocess.bouts` merged and removed bouts. */
  epochs: NeuralEpochSet[];
  /** The epochs as annotated (on the neural clock): what the behavior checks look at. */
  annotatedEpochs: NeuralEpochSet[];
  /** Bouts `preprocess.bouts` merged into an earlier one and removed, over all files. */
  boutCleanup: { merged: number; removed: number };
  markers: NeuralMarkerSet[];
  frameLabels: NeuralFrameLabels | null;
}

/**
 * The position series of an artifact (null: no position), a lost sample as NaN. Centimetres when
 * the artifact has them, else pixels (scaled by `preprocess.arena`).
 */
export function positionSeries(b: Behavior): PositionSeries | null {
  const p = b.doc.position;
  if (!p) return null;
  const cm = p.x_cm !== null && p.y_cm !== null;
  const x = cm ? p.x_cm : p.x_px;
  const y = cm ? p.y_cm : p.y_px;
  if (x === null || y === null) return null;
  return {
    cameraT: behaviorF64(b, p.t_s).slice(),
    x: behaviorF64(b, x).slice(),
    y: behaviorF64(b, y).slice(),
    units: cm ? 'cm' : 'px',
    frames: p.frames === null ? null : frameNumbers(b, p.frames),
  };
}

/** The `<i4` camera frame numbers `ref` of `b`. */
function frameNumbers(b: Behavior, ref: string): Int32Array {
  const a = b.arrays.get(ref)?.data;
  if (!(a instanceof Int32Array)) throw new Error(`calab-behavior has no <i4 array "${ref}"`);
  return a.slice();
}

type ClockParams = CabanaParams['preprocess']['clock'];

/**
 * The camera-to-neural map for times on clock `clock` of `doc`: identity for the neural clock, the
 * artifact's sync to it when there is one, else `preprocess.clock`. Throws when the artifact has a
 * sync and `preprocess.clock` is set as well (not identity): one of them would be ignored.
 */
export function clockFor(params: CabanaParams, doc: BehaviorFile, clock: string): ClockParams {
  const route = clockToNeural(doc, clock);
  if (route.kind === 'identity') return { offset_s: 0, scale: 1 };
  if (route.kind === 'unsynced') return params.preprocess.clock;
  const set = params.preprocess.clock;
  if (set.offset_s !== 0 || set.scale !== 1)
    throw new Error(
      `The behavior artifact maps clock "${clock}" to the neural clock (${route.sync.method} sync), and preprocess.clock is set too: clear preprocess.clock to use the artifact's sync.`,
    );
  return { offset_s: route.sync.offset_s, scale: route.sync.scale };
}

/** The params the WASM calls read: `preprocess` (with `clock` from {@link clockFor}) and `qc`. */
export function behaviorParams(
  params: CabanaParams,
  doc: BehaviorFile,
  clock: string,
): { preprocess: CabanaParams['preprocess']; qc: CabanaParams['qc'] } {
  return {
    preprocess: { ...params.preprocess, clock: clockFor(params, doc, clock) },
    qc: params.qc,
  };
}

/** Preprocess and check `b`'s behavior against the neural frame times. */
export async function prepareBehavior(
  client: CabanaClient,
  b: Behavior,
  neuralT: Float64Array,
  params: CabanaParams,
): Promise<PreparedBehavior> {
  const { doc } = b;
  const series = positionSeries(b);
  const clock = doc.position?.clock ?? null;
  const out: PreparedBehavior = {
    series,
    positionClock:
      clock === null ? null : clockToNeural(doc, clock).kind === 'identity' ? 'neural' : 'camera',
    pre: null,
    preError: null,
    qc: null,
    qcError: null,
    timing: null,
    timingError: null,
    qcSpans: [],
    behaviorQc: null,
    behaviorQcError: null,
    epochs: [],
    annotatedEpochs: [],
    boutCleanup: { merged: 0, removed: 0 },
    markers: [],
    frameLabels: null,
  };
  if (series && clock !== null) {
    let p: ReturnType<typeof behaviorParams> | null = null;
    try {
      p = behaviorParams(params, doc, clock);
    } catch (e) {
      out.preError = out.qcError = errMsg(e);
    }
    if (p) {
      const settings = p;
      // Each call is independent: a settings error in one does not hide the other.
      const [pre, qc] = await Promise.allSettled([
        client.preprocess(
          neuralT,
          { ...series, cameraT: series.cameraT.slice() },
          settings.preprocess,
        ),
        client.qc({ ...series, cameraT: series.cameraT.slice() }, settings),
      ]);
      if (pre.status === 'fulfilled') out.pre = pre.value;
      else out.preError = errMsg(pre.reason);
      if (qc.status === 'fulfilled') out.qc = qc.value;
      else out.qcError = errMsg(qc.reason);
    }
  }
  try {
    const cameraOnNeural =
      series && clock !== null
        ? clockToNeural(doc, clock).kind === 'identity'
          ? series.cameraT.slice()
          : await client.toNeural(series.cameraT.slice(), behaviorParams(params, doc, clock))
        : null;
    out.timing = await client.timing(
      neuralT.slice(),
      series ? series.cameraT.slice() : null,
      cameraOnNeural,
    );
  } catch (e) {
    out.timingError = errMsg(e);
  }
  const neural = async (times: number[], clockOf: string) => {
    const route = clockToNeural(doc, clockOf);
    return route.kind === 'identity'
      ? times
      : Array.from(
          await client.toNeural(Float64Array.from(times), behaviorParams(params, doc, clockOf)),
        );
  };
  // Merging and removing bouts (`preprocess.bouts`) runs on the neural clock, where analyses use them.
  const clean = params.preprocess.bouts;
  const cleaned = async (set: NeuralEpochSet): Promise<NeuralEpochSet> => {
    if (!(clean.merge_gap_s > 0 || clean.min_bout_s > 0)) return set;
    const c = await client.cleanBouts(
      set.bouts.map((x) => x.label),
      Float64Array.from(set.bouts, (x) => x.start_s),
      Float64Array.from(set.bouts, (x) => x.stop_s),
      { preprocess: { bouts: clean } },
    );
    out.boutCleanup.merged += c.merged;
    out.boutCleanup.removed += c.removed;
    return { ...set, bouts: c.epochs };
  };
  out.annotatedEpochs = await Promise.all(
    doc.epochs.map(async (e) => {
      const starts = await neural(
        e.bouts.map((x) => x.start_s),
        e.clock,
      );
      const stops = await neural(
        e.bouts.map((x) => x.stop_s),
        e.clock,
      );
      const bouts = e.bouts.map((x, i) => ({
        label: x.label,
        start_s: starts[i],
        stop_s: stops[i],
      }));
      return { name: e.name, exclusive: e.exclusive === true, bouts };
    }),
  );
  out.epochs = await Promise.all(out.annotatedEpochs.map(cleaned));
  out.markers = await Promise.all(
    doc.markers.map(async (m) => {
      const t = await neural(
        m.events.map((v) => v.time_s),
        m.clock,
      );
      return { name: m.name, events: m.events.map((v, i) => ({ label: v.label, time_s: t[i] })) };
    }),
  );
  if (out.qc && clock !== null && out.qc.events.length > 0) {
    try {
      const t = await neural(
        out.qc.events.flatMap((e) => [e.start_s, e.stop_s]),
        clock,
      );
      out.qcSpans = out.qc.events.map((e, i) => ({
        kind: e.kind,
        start_s: t[2 * i],
        stop_s: t[2 * i + 1],
      }));
    } catch {
      // The marks are only a display aid: without them the plots show no flagged times.
    }
  }
  out.frameLabels = await frameLabelsOf(b, neural);
  try {
    out.behaviorQc = await client.behaviorQc(
      behaviorQcRequest(neuralT, out.annotatedEpochs, out.markers, out.frameLabels),
    );
  } catch (e) {
    out.behaviorQcError = errMsg(e);
  }
  return out;
}

/**
 * The per-frame label table with each row placed in time: the time of the row's camera frame (from
 * the artifact's camera frame times, else the position's frame numbers) on the neural clock. Null
 * when there is no table or no frame numbers to place its rows.
 */
async function frameLabelsOf(
  b: Behavior,
  toNeural: (times: number[], clock: string) => Promise<number[]>,
): Promise<NeuralFrameLabels | null> {
  const { doc } = b;
  const l = doc.frame_labels;
  const ref = doc.camera ?? (doc.position?.frames ? doc.position : null);
  if (!l || !ref || !ref.frames) return null;
  const frames = b.arrays.get(ref.frames)?.data;
  if (!frames) return null;
  const t = behaviorF64(b, ref.t_s);
  const at = new Map<number, number>();
  for (let i = 0; i < frames.length; i++) at.set(frames[i], t[i]);
  const cameraT = l.frames.map((f) => at.get(f) ?? Number.NaN);
  const placed = await toNeural(
    cameraT.filter((v) => Number.isFinite(v)),
    ref.clock,
  );
  const timesS = new Float64Array(cameraT.length).fill(Number.NaN);
  let k = 0;
  cameraT.forEach((v, i) => {
    if (Number.isFinite(v)) timesS[i] = placed[k++];
  });
  return { frames: [...l.frames], timesS, columns: l.columns.map((c) => ({ ...c })) };
}
