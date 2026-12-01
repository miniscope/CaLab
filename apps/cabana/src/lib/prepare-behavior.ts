/**
 * A session's behaviour on its neural frames: the position series from the `calab-behavior`
 * artifact, preprocessing and the position checks through the worker, and epochs and markers
 * placed on the neural clock. A series on the neural clock skips the clock map; one on the
 * camera's goes through `preprocess.clock`.
 */
import { errMsg } from '@calab/core';
import type { BehaviorFile } from '@calab/project';
import type { CabanaClient } from './cabana-client.ts';
import type {
  PositionQcResult,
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

/** Behaviour on the neural frames and its checks; each part is null with its error when it failed. */
export interface PreparedBehavior {
  series: PositionSeries | null;
  /** The clock the position is on. */
  positionClock: 'camera' | 'neural' | null;
  pre: PreprocessedArrays | null;
  preError: string | null;
  qc: PositionQcResult | null;
  qcError: string | null;
  epochs: NeuralEpochSet[];
  markers: NeuralMarkerSet[];
}

/** The position series of an artifact (null: no position), a lost sample as NaN. */
export function positionSeries(doc: BehaviorFile): PositionSeries | null {
  const p = doc.position;
  if (!p) return null;
  const nan = (v: number | null) => (v === null ? Number.NaN : v);
  return {
    cameraT: Float64Array.from(p.t_s),
    x: Float64Array.from(p.x, nan),
    y: Float64Array.from(p.y, nan),
    units: p.units,
  };
}

/** The params the WASM calls read: `preprocess` and `qc`, with an identity clock for a neural series. */
export function behaviorParams(
  params: CabanaParams,
  clock: 'camera' | 'neural' | null,
): { preprocess: CabanaParams['preprocess']; qc: CabanaParams['qc'] } {
  const pre =
    clock === 'neural'
      ? { ...params.preprocess, clock: { offset_s: 0, scale: 1 } }
      : params.preprocess;
  return { preprocess: pre, qc: params.qc };
}

/** Preprocess and check `doc`'s behaviour against the neural frame times. */
export async function prepareBehavior(
  client: CabanaClient,
  doc: BehaviorFile,
  neuralT: Float64Array,
  params: CabanaParams,
): Promise<PreparedBehavior> {
  const series = positionSeries(doc);
  const clock = doc.position?.clock ?? null;
  const p = behaviorParams(params, clock);
  const out: PreparedBehavior = {
    series,
    positionClock: clock,
    pre: null,
    preError: null,
    qc: null,
    qcError: null,
    epochs: [],
    markers: [],
  };
  if (series) {
    // Each call is independent: a settings error in one does not hide the other.
    const [pre, qc] = await Promise.allSettled([
      client.preprocess(neuralT, { ...series, cameraT: series.cameraT.slice() }, p.preprocess),
      client.qc({ ...series, cameraT: series.cameraT.slice() }, p),
    ]);
    if (pre.status === 'fulfilled') out.pre = pre.value;
    else out.preError = errMsg(pre.reason);
    if (qc.status === 'fulfilled') out.qc = qc.value;
    else out.qcError = errMsg(qc.reason);
  }
  const neural = async (times: number[], clockOf: 'camera' | 'neural') =>
    clockOf === 'neural'
      ? times
      : Array.from(
          await client.toNeural(Float64Array.from(times), behaviorParams(params, 'camera')),
        );
  out.epochs = await Promise.all(
    doc.epochs.map(async (e) => {
      const starts = await neural(
        e.bouts.map((b) => b.start_s),
        e.clock,
      );
      const stops = await neural(
        e.bouts.map((b) => b.stop_s),
        e.clock,
      );
      return {
        name: e.name,
        exclusive: e.exclusive === true,
        bouts: e.bouts.map((b, i) => ({ label: b.label, start_s: starts[i], stop_s: stops[i] })),
      };
    }),
  );
  out.markers = await Promise.all(
    doc.markers.map(async (m) => {
      const t = await neural(
        m.events.map((v) => v.time_s),
        m.clock,
      );
      return { name: m.name, events: m.events.map((v, i) => ({ label: v.label, time_s: t[i] })) };
    }),
  );
  return out;
}
