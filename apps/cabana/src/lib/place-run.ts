/**
 * The run file of a place-cell run (app `cabana`, step kind `session`): the parameters in force,
 * the inputs it read, the links to the results it was made from, the record of the run
 * (seed, plan hash, shuffles, clipped count, warnings) and the `cabana-results` artifact it wrote.
 * Pure: nothing here touches a file. The record has the keys of `calab.cabana`'s headless run so
 * the two read alike.
 */
import type { SourceFile } from './cabana-folder-data.ts';
import type { RunFile, RunLink } from '@calab/project';
import { CABANA_RESULTS, CABANA_RESULTS_FILE } from './cabana-app.ts';
import { cabanaRunFile, inputLinks, sessionArtifactPath, type RunFileInput } from './run-file.ts';
import type { PlaceResults } from './place-results.ts';

/** What a place run reads, as the record keeps it. */
export interface PlaceRunInputs {
  session: string;
  stream: string | null;
  /** `cadecon` or `cala:<trace kind>` or `attached`. */
  activitySource: string;
  cells: number;
  frames: number;
  framesMoving: number;
  fsHz: number;
  /** The results the run was made from, by link role. */
  links: RunLink[];
  /**
   * The files of a CaBaNA folder the run's data was read from (session config included), with
   * their hashes when they were read; empty for a cala project.
   */
  files: SourceFile[];
}

/** The record of a place run. */
export interface PlaceRecord {
  analysis: 'place';
  seed: number;
  rng_version: number;
  core_version: string;
  /** The analysis id that keyed the null plan. */
  analysis_id: number;
  plan_hash: string;
  n_shuffles: number;
  min_shift_frames: number;
  min_shift_s: number;
  min_shift_note: string;
  sigma_cm: number;
  smooth_note: string;
  bin_cm: number;
  activity_source: string;
  cells: number;
  cells_nonfinite: number;
  frames: number;
  frames_moving: number;
  /** Frames that count: moving and in a bin of the grid (absent in older records). */
  n_frames_used?: number;
  /**
   * Median over cells of information minus its null mean, bits: the number to compare between
   * groups (null when no cell has one; absent in older records).
   */
  median_information_bias_corrected?: number | null;
  place_cells: number;
  warnings: string[];
}

/** What `placeRecord` takes besides the results. */
export interface RecordInput {
  seed: number;
  inputs: PlaceRunInputs;
  warnings: readonly string[];
}

/** The median of the finite values of `v`; null without any. */
export function median(v: ArrayLike<number>): number | null {
  const f = Array.from(v)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (f.length === 0) return null;
  const m = f.length >> 1;
  return f.length % 2 ? f[m] : (f[m - 1] + f[m]) / 2;
}

/** The record of a finished place run. */
export function placeRecord(r: PlaceResults, input: RecordInput): PlaceRecord {
  let place = 0;
  for (const v of r.isPlace) place += v ? 1 : 0;
  return {
    analysis: 'place',
    seed: input.seed,
    rng_version: r.rngVersion,
    core_version: r.coreVersion,
    analysis_id: r.analysis,
    plan_hash: r.planHash,
    n_shuffles: r.nShuffles,
    min_shift_frames: r.minShiftFrames,
    min_shift_s: r.minShiftS,
    min_shift_note: r.minShiftNote,
    sigma_cm: r.sigmaCm,
    smooth_note: r.smoothNote,
    bin_cm: r.binCm,
    activity_source: input.inputs.activitySource,
    cells: input.inputs.cells,
    cells_nonfinite: r.cellsNonfinite,
    frames: input.inputs.frames,
    frames_moving: input.inputs.framesMoving,
    n_frames_used: r.nFramesUsed,
    median_information_bias_corrected: median(r.informationBiasCorrected),
    place_cells: place,
    warnings: [...input.warnings],
  };
}

/** The artifact's path below the run folder for `session`. */
export function placeArtifactPath(session: string): string {
  return sessionArtifactPath(session, CABANA_RESULTS_FILE);
}

/** What `placeRunFile` takes. */
export interface PlaceRunFileInput extends Omit<
  RunFileInput,
  'session' | 'links' | 'artifact' | 'path' | 'record'
> {
  inputs: PlaceRunInputs;
  record: PlaceRecord;
}

/** The run file of place run `id`, finished at `now`. */
export function placeRunFile(id: string, input: PlaceRunFileInput, now: Date): RunFile {
  return cabanaRunFile(
    id,
    {
      ...input,
      session: input.inputs.session,
      links: input.inputs.links,
      artifact: CABANA_RESULTS,
      path: placeArtifactPath(input.inputs.session),
    },
    now,
  );
}

export { inputLinks };
