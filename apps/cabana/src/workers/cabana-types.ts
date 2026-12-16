/**
 * The messages of the CaBaNA worker: one request type per WASM call, each answered by the reply
 * with the same `id`. Buffers are copied in and transferred out.
 */

import type { PlaceResults } from '../lib/place-results.ts';
import type { AurocResults } from '../lib/auroc-results.ts';
import type { PethResults } from '../lib/peth-results.ts';
import type { EventsInput, StatesInput } from '../lib/behavior-sources.ts';

/** Position units of a behavior file. */
export type PositionUnitsName = 'px' | 'cm';

/** Frame rate, counts, bin counts and extent of a preprocessing run (`PreprocessInfo`). */
export interface PreprocessInfo {
  fs_hz: number;
  n_frames: number;
  smoothing_window_frames: number;
  speed_window_frames: number;
  n_positioned: number;
  n_bridged: number;
  n_moving: number;
  bins_x: number;
  bins_y: number;
  extent_cm: [number, number, number, number];
}

/** Behavior on the neural frames, one entry per neural frame in each array. */
export interface PreprocessedArrays {
  /** Smoothed position, cm; NaN where untracked. */
  xCm: Float64Array;
  yCm: Float64Array;
  /** Speed, cm/s; NaN where its window lacks a position. */
  speedCmS: Float64Array;
  /** Grid bin (`iy * binsX + ix`), -1 outside the arena. */
  bin: Int32Array;
  /** 1 where tracked and inside the arena. */
  tracked: Uint8Array;
  /** 1 where the speed is within the speed bounds. */
  moving: Uint8Array;
  info: PreprocessInfo;
}

/** A check's outcome (`Verdict` in `crates/cabana/src/qc`). */
export type QcVerdict = 'pass' | 'warn' | 'fail';

/** The counts of the position checks (`PositionQcReport`). */
export interface PositionQcReport {
  n_samples: number;
  duration_s: number;
  fps_hz: number;
  /** Mean time between camera frames (s); a lost stretch's length is its samples times this. */
  mean_interval_s: number;
  n_lost: number;
  lost_fraction: number;
  lost_verdict: QcVerdict;
  longest_lost_samples: number;
  longest_lost_s: number;
  lost_stretch_verdict: QcVerdict;
  /** Shown, not judged: lost runs bridged or left, and dropped camera frames. */
  n_bridged_runs: number;
  n_bridged_samples: number;
  n_gaps: number;
  n_gap_samples: number;
  n_dropped: number;
  speed_measured: boolean;
  /** Steps between neighboring tracked samples, and those faster than `qc.max_speed_cm_s`. */
  n_steps: number;
  n_jumps: number;
  jump_fraction: number;
  /** Null when the speed checks are not measured. */
  fastest_cm_s: number | null;
  jump_verdict: QcVerdict | null;
}

/** What a check found (`EventKind`). */
export type QcEventKind = 'lost' | 'gap' | 'dropped' | 'jump';

/** One problem in the tracked position (`QcEvent`). */
export interface QcEvent {
  kind: QcEventKind;
  start_s: number;
  stop_s: number;
  first_sample: number;
  last_sample: number;
  value: number;
}

/** Flag bits of a position sample in `PositionQcResult.flags` (`FLAG_*` in `crates/cabana/src/qc`). */
export const QC_FLAG = { lost: 1, gap: 2, jump: 4, dropped: 16 } as const;

/** The position checks of one series. */
export interface PositionQcResult {
  report: PositionQcReport;
  events: QcEvent[];
  /** One byte per position sample: the `QC_FLAG` bits. */
  flags: Uint8Array;
}

/** A series on the camera's clock, as the WASM calls take it (NaN is a lost sample). */
export interface PositionSeries {
  cameraT: Float64Array;
  x: Float64Array;
  y: Float64Array;
  units: PositionUnitsName;
  /** Camera frame number of each sample, when the file had them (for `tracking.exclude_frames`). */
  frames?: Int32Array | null;
}

/** What a place-cell run takes: one session's activity and behavior on the neural frames. */
export interface PlaceRequest {
  /** Cells x frames, cell after cell. */
  activity: Float64Array;
  nCells: number;
  fsHz: number;
  xCm: Float64Array;
  yCm: Float64Array;
  /** 1 where the speed mask holds. */
  moving: Uint8Array;
  /** `[x_min, x_max, y_min, y_max]` cm: the grid's extent. */
  arena: number[];
  /** The full params as JSON text. */
  params: string;
}

/** What an auROC run takes: one session's activity, its states and the speed on the neural frames. */
export interface AurocRequest {
  activity: Float64Array;
  nCells: number;
  fsHz: number;
  frameT: Float64Array;
  states: StatesInput;
  stateNames: string[];
  /** Speed per neural frame, cm/s, or null when the session has no position. */
  speed: Float64Array | null;
  params: string;
}

/** What a PETH run takes: one session's activity, its frame times and where the events come from. */
export interface PethRequest {
  activity: Float64Array;
  nCells: number;
  neuralT: Float64Array;
  events: EventsInput;
  params: string;
}

/** What a PETH event plan takes: the session's frame times and one or more event choices. */
export interface PethEventsRequest {
  neuralT: Float64Array;
  /** One entry per event choice to count, each as a run with that choice would take it. */
  events: EventsInput[];
  params: string;
}

/** The events a PETH run would analyze, before the run (`crates/cabana` `plan_events`). */
export interface PethEventCount {
  /** Events found (epochs and label runs: those long enough to give one). */
  given: number;
  /** Epochs or label runs shorter than `peth.min_epoch_s`: no event. */
  short: number;
  /** Epochs or label runs starting less than `peth.min_gap_s` after the previous one ended: no event. */
  close: number;
  outside: number;
  edge: number;
  overlap: number;
  /** Frames of the events inside the recording, and of those kept, ascending. */
  aligned: Uint32Array;
  kept: Uint32Array;
  enoughEvents: boolean;
}

/** Annotated bouts after `preprocess.bouts` (`cleanBouts`). */
export interface CleanedBouts {
  epochs: { label: string; start_s: number; stop_s: number }[];
  merged: number;
  removed: number;
}

/** Dropped frames and jitter of one clock's frame times (`timingReport`). */
export interface TimingReport {
  n_frames: number;
  fs_median_hz: number;
  fs_mean_hz: number;
  n_dropped: number;
  dropped_fraction: number;
  gap_start_s: number[];
  gap_frames: number[];
  jitter_s: number;
  jitter_limit_s: number;
  verdict: QcVerdict;
}

/** How much of the neural recording the camera covers (`cameraCoverage`), on the neural clock. */
export interface CameraCoverage {
  neural_start_s: number;
  neural_stop_s: number;
  camera_start_s: number;
  camera_stop_s: number;
  n_outside: number;
  outside_fraction: number;
  verdict: QcVerdict;
}

/** Both recordings' progress (%) on one time axis (`clockProgress`); null where a clock has no frame. */
export interface ClockProgress {
  t: number[];
  a_pct: (number | null)[];
  b_pct: (number | null)[];
}

/** The timing checks of a session; an entry is null when its input is missing, or holds the error. */
export interface TimingChecks {
  neural: TimingReport | { error: string };
  camera: TimingReport | { error: string } | null;
  coverage: CameraCoverage | { error: string } | null;
  progress: ClockProgress | null;
}

/** What the epoch checks found for one epoch (`annotationQc`), in the file's order. */
export interface EpochQc {
  flags: ('stop_not_after_start' | 'outside_session')[];
  short: boolean;
  gap_to_next_s: number | null;
}

/** The epoch checks of one annotation file (`annotationQc`). */
export interface AnnotationQc {
  limits: { max_error_pct: number; min_bout_s: number; merge_gap_s: number };
  n_epochs: number;
  epochs: EpochQc[];
  total: { count: number; verdict: QcVerdict };
  flagged_pct: number;
  times: { count: number; verdict: QcVerdict };
  range: { count: number; verdict: QcVerdict };
  close: { count: number; verdict: QcVerdict };
  short: { count: number; verdict: QcVerdict };
  few_labels: string[];
  few_verdict: QcVerdict;
}

/** A binary frame-label column against the categorical column holding its name (`frameAgreement`). */
export interface FrameAgreement {
  label: string;
  conflicts: number;
  first_frames: number[];
  one_source_only: number;
}

/** One label of the session and whether it is blocked (`labelRegistry`). */
export interface LabelEntry {
  name: string;
  source: 'epochs' | 'frame_binary' | 'frame_categorical' | 'markers';
  file: string;
  count: number;
  duplicate_in: { file: string; source: string }[];
  disagreements: { conflicts: number; first_frames: number[] }[];
  blocked: boolean;
}

/** The behavior checks' inputs: times in s from the first neural frame. */
export interface BehaviorQcRequest {
  epochs: { name: string; labels: string[]; starts: Float64Array; stops: Float64Array }[];
  durationS: number;
  markers: { name: string; times: Float64Array }[];
  frameLabels: {
    frames: Int32Array;
    binary: [string, (number | null)[]][];
    categorical: (string | null)[][];
  } | null;
  /** `labelRegistry`'s inputs: `{source, file, slot, labels: [{name, count}]}`. */
  labels: object[];
}

/** The behavior checks; an entry holds its error when it could not run. */
export interface BehaviorQcResult {
  epochs: { name: string; qc: AnnotationQc | { error: string } }[];
  markers: { name: string; outside: number[] }[];
  agreements: FrameAgreement[] | { error: string };
  labels: LabelEntry[] | { error: string };
}

/** The calls the worker answers. `params` is a (partial) params object as JSON text. */
export type CabanaRequest =
  | { type: 'preprocess'; neuralT: Float64Array; series: PositionSeries; params: string }
  | { type: 'qc'; series: PositionSeries; params: string }
  | { type: 'toNeural'; cameraT: Float64Array; params: string }
  | {
      type: 'cleanBouts';
      labels: string[];
      starts: Float64Array;
      stops: Float64Array;
      params: string;
    }
  | {
      type: 'timing';
      neuralT: Float64Array;
      cameraT: Float64Array | null;
      cameraOnNeural: Float64Array | null;
    }
  | ({ type: 'place' } & PlaceRequest)
  | ({ type: 'auroc' } & AurocRequest)
  | ({ type: 'peth' } & PethRequest)
  | ({ type: 'pethEvents' } & PethEventsRequest)
  | ({ type: 'behaviorQc' } & BehaviorQcRequest)
  | { type: 'version' };

/** A request with its correlation id. */
export type CabanaMessage = CabanaRequest & { id: number };

/** What each request type returns. */
export interface CabanaReplies {
  preprocess: PreprocessedArrays;
  qc: PositionQcResult;
  toNeural: Float64Array;
  cleanBouts: CleanedBouts;
  timing: TimingChecks;
  behaviorQc: BehaviorQcResult;
  place: PlaceResults;
  auroc: AurocResults;
  peth: PethResults;
  pethEvents: PethEventCount[];
  version: string;
}

/** Shuffles done of a run, reported between batches. */
export interface PlaceProgress {
  done: number;
  total: number;
}

/** The worker's answer: progress of a place run, a result, or the error text. */
export type CabanaReply =
  | { id: number; progress: PlaceProgress }
  | { id: number; ok: true; result: CabanaReplies[CabanaRequest['type']] }
  | { id: number; ok: false; error: string };
