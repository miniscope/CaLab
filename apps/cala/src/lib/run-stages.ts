/**
 * Named run stages (docs/stages.md): Discover, Extract.
 *
 * - Discover finds cells and builds footprints with live traces (a file or a
 *   live stream). For a recording it runs with look-back, which re-reads
 *   earlier frames for each new cell, and ends with the Final settle, which
 *   lets the footprints converge with the cell set frozen. Results saved by
 *   older builds may list `refine` runs (`RecordedStageName`).
 * - Extract (recordings only) solves the final traces of every frame with the
 *   footprints frozen.
 *
 * This module is the pure part: which stage may run now and the log of the
 * runs (for the panel and the export). The stores (`pipeline-store`,
 * `pass2-store`) run the stages.
 */
import { createSignal } from 'solid-js';
import type { FactorInfo } from './compress-store.ts';
import type { MotionBackend } from './pipeline-types.ts';

export type StageName = 'discover' | 'extract';

/** A stage name as a saved result may hold it: `refine` runs exist only in results saved by older builds. */
export type RecordedStageName = StageName | 'refine';

/** The names as the UI, the export and the logs spell them. */
export const STAGE_LABEL: Record<RecordedStageName, string> = {
  discover: 'Discover',
  refine: 'Refine (removed stage)',
  extract: 'Extract',
};

/**
 * Where a run's starting library comes from: `discover` (an empty library).
 */
export type LibrarySource = { kind: 'discover' };

/** The state of one stage's store, as far as availability is concerned. */
export type StageActivity = 'idle' | 'running' | 'done' | 'error' | 'cancelled';

export interface StageInput {
  /** A live stream: Discover only. */
  live: boolean;
  /** Discover (the pipeline): idle, running (incl. starting, paused), done or error. */
  discover: StageActivity;
  extract: StageActivity;
  /** The slow loop's final library is out (after Discover and its Final settle). */
  finalLibrary: boolean;
  /** Cells in the newest library. */
  cells: number;
  /** Why the recorded motion and flicker cannot be replayed (null: they can). */
  replayBlocked: string | null;
  /** A `?factors` stream: Extract solves on the stream's factors. */
  liveFactors?: boolean;
}

export const LIVE_NOTE =
  'A live stream runs Discover only: there is no file to replay. Save the stream and load it as a recording later to Extract.';

/**
 * "Extract after Discover" (`stages.extract`) default for recordings: on. Discover (with
 * look-back and its Final settle) hands over settled footprints, so Extract follows it
 * directly. Off: a Discover-only run. The value is a params field, so config files and the
 * project's layers carry it.
 */
export const EXTRACT_AFTER_DISCOVER_DEFAULT = true;

/**
 * The "Extract after Discover" setting for the next start (the sheet's `/stages/extract`
 * binding). A started run reads its own resolved value (`PipelineStore.extractRun`).
 */
export const [extractAfterDiscover, setExtractAfterDiscover] = createSignal(
  EXTRACT_AFTER_DISCOVER_DEFAULT,
);

/**
 * A Discover-only run (`stages.extract` off): the footprints are written with the traces
 * Discover solved as it read; there is no Extract.
 */
export const DISCOVER_ONLY_NOTE =
  'Discover only: this run writes the footprints with the traces Discover solved as it read, and skips Extract. Restart with Extract after Discover on for the final traces.';

export const NEXT_STEP_HINT = 'Extract to solve the final traces with the settled footprints.';

/** Show the next-step hint: a recording whose Discover is done, before any Extract. */
export function showNextStepHint(i: {
  live: boolean;
  discover: StageActivity;
  extract: StageActivity;
}): boolean {
  return !i.live && i.discover === 'done' && i.extract === 'idle';
}

/**
 * The Progress heading of a recording whose Discover is done: Discover's result, plus how
 * Extract ended when it did not finish (`cancelled`, `error`).
 */
export function discoverDoneText(extract: StageActivity): string {
  if (extract === 'cancelled') return 'Discover done, Extract cancelled';
  if (extract === 'error') return 'Discover done, Extract stopped by an error';
  return 'Discover done';
}

/** What an Extract the user cancelled says, and how to run it again. */
export const EXTRACT_CANCELLED_TEXT =
  'Extract cancelled: press Extract to solve the final traces again.';

/** Why each stage cannot start now (null: it can). */
export function stageAvailability(i: StageInput): Record<StageName, string | null> {
  const busy =
    i.discover === 'running'
      ? 'Discover is running.'
      : i.extract === 'running'
        ? 'Extract is running.'
        : null;
  const after = (stage: string): string | null => {
    if (i.live && !i.liveFactors) return LIVE_NOTE;
    if (busy) return busy;
    if (i.discover !== 'done') return `${stage} runs after Discover finishes.`;
    if (i.replayBlocked) return i.replayBlocked;
    if (!i.finalLibrary) return 'Waiting for the final library.';
    if (i.cells === 0) return 'No cells were found.';
    return null;
  };
  return {
    // A new Discover run is always possible (it starts over); never during a replay.
    discover: i.extract === 'running' ? busy : null,
    extract: after('Extract'),
  };
}

/** What one run of a stage did (the panel's readout, the export's `stages`). */
export interface StageRun {
  /** `refine` only in a result saved by an older build. */
  stage: RecordedStageName;
  /** 1-based count of this stage's runs since Discover started. */
  index: number;
  /** ISO timestamps. */
  startedAt: string;
  endedAt: string | null;
  outcome: 'running' | 'done' | 'cancelled' | 'error';
  /** Frames the run went through. */
  frames: number;
  /** Cells and library version at its end. */
  cells: number;
  libraryVersion: number;
  /** Discover: refinements the slow loop made during the run, and per minute of recording. */
  refines?: number;
  refinesPerMin?: number | null;
  /** Discover: cells added, merged, deleted and split during the run. */
  adds?: number;
  merges?: number;
  deletes?: number;
  splits?: number;
  /** Discover: it ran with look-back (and its settle). */
  lookback?: boolean;
  /** Discover: the Final settle read the factors or the file, and why. */
  settleSource?: 'factors' | 'file';
  settleSourceReason?: string;
  /**
   * Extract: it solved a live stream's factors (and which), or replayed the file of a run on the
   * factor route and why (`EXTRACT_FILE_REASON`). Absent: a run without factors.
   */
  source?: 'factors' | 'file';
  sourceReason?: string;
  /** Extract on the file: where its motion correction ran at the end (`wasm-failed`: the GPU failed during the run). */
  motionBackend?: MotionBackend;
  factors?: FactorInfo;
  /** Extract on factors through the extractor: windows from the factors, on rebuilt frames, and its helpers. */
  extractor?: { projected: number; rebuilt: number; workers: number };
  /**
   * Discover of a factor run: compress workers while it read and after its end,
   * the frames not compressed at its end, the waiting window files' peak, and
   * the pace after its end (frames/s); frames per window and where the
   * windows were compressed (absent in older records); a GPU run: the seconds
   * Discover waited for room in the GPU's ring, and how many times.
   */
  compress?: {
    workers: number;
    workersAfter: number;
    behindFrames: number | null;
    backlogPeakBytes: number;
    fpsAfter: number | null;
    window?: number;
    ring?: number;
    backend?: 'cpu' | 'gpu';
    waitS?: number;
    waits?: number;
  };
}

/** Runs of the stages since the last Discover start, in order. */
export function createStageLog(now: () => Date = () => new Date()) {
  const [runs, setRuns] = createSignal<StageRun[]>([]);

  function begin(stage: StageName): void {
    const list = runs();
    const index = list.filter((r) => r.stage === stage).length + 1;
    setRuns([
      ...list,
      {
        stage,
        index,
        startedAt: now().toISOString(),
        endedAt: null,
        outcome: 'running',
        frames: 0,
        cells: 0,
        libraryVersion: 0,
      },
    ]);
  }

  /** End the newest run of `stage` (no-op when none is running). */
  function end(
    stage: StageName,
    outcome: Exclude<StageRun['outcome'], 'running'>,
    data: Partial<Omit<StageRun, 'stage' | 'index' | 'startedAt' | 'endedAt' | 'outcome'>>,
  ): void {
    const list = runs();
    const k = list.findLastIndex((r) => r.stage === stage && r.outcome === 'running');
    if (k < 0) return;
    const next = list.slice();
    next[k] = { ...list[k], ...data, outcome, endedAt: now().toISOString() };
    setRuns(next);
  }

  return {
    runs,
    begin,
    end,
    /** The newest run of `stage`, if any. */
    last: (stage: StageName): StageRun | undefined => runs().findLast((r) => r.stage === stage),
    /** A new Discover run starts over. */
    reset(): void {
      setRuns([]);
    },
  };
}

export type StageLog = ReturnType<typeof createStageLog>;

/** Refinements per minute of recording (null when the frame rate or the frames are unknown). */
export function perMinute(count: number, frames: number, fps: number): number | null {
  if (!(fps > 0) || !(frames > 0)) return null;
  return count / (frames / fps / 60);
}
