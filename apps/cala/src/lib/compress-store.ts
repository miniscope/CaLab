/**
 * What the main thread knows about the compress worker: its latest status,
 * the back-fill and errors, for the status bar. Back-filled traces go to the
 * cell store's trace history.
 */
import { createSignal } from 'solid-js';
import type {
  CompressedWindow,
  CompressStatus,
  CompressTiling,
  CompressToMain,
} from '../workers/compress-types.ts';
import { FACTOR_TAIL_FILE, FACTOR_TILING } from './factor-run.ts';

/** A finished back-fill. */
export interface BackfillInfo {
  version: number;
  frames: number;
  msPerFrame: number;
}

/** Where back-filled traces go (the cell store). */
export interface BackfillSink {
  onBackfill(
    first: boolean,
    start: number,
    count: number,
    ids: Uint32Array,
    traces: Float32Array,
  ): void;
}

/** A live run's factors (`?factors`). */
export type FactorState = 'none' | 'compressing' | 'ready' | 'unusable';

/** What the settle (and a live stream's Extract) read: the run folder and its windows. */
export interface FactorInfo {
  folder: string;
  tiling: CompressTiling;
  windows: CompressedWindow[];
  /** Frames the windows cover from frame 0. */
  frames: number;
  meanRank: number;
}

/** The frames the windows cover from frame 0, and the first frame missing between two (null: none). */
export function factorCoverage(windows: readonly CompressedWindow[]): {
  frames: number;
  gap: number | null;
} {
  let end = 0;
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    if (w.start !== end) return { frames: end, gap: end };
    end += w.frames;
  }
  return { frames: end, gap: null };
}

/**
 * True when every session start below the frames the windows cover is the start of a window: no
 * window holds frames of two sessions. Windows may have any lengths.
 */
export function windowsStartSessions(
  windows: readonly CompressedWindow[],
  sessionStarts: readonly number[],
): boolean {
  const covered = factorCoverage(windows).frames;
  const starts = new Set(windows.map((w) => w.start));
  return sessionStarts.every((b) => b <= 0 || b >= covered || starts.has(b));
}

/**
 * The factors of a run whose `frames` frames Discover read: `ready` once the
 * stream ended, no window waits, they are on the offset grids, cover frames
 * 0.. without a gap (with `tail`, a live stream's rule: all but at most the
 * last frame, since a window of one frame cannot be compressed; without it, a
 * recording's: every frame) and every session start (`sessionStarts`, the
 * first frames of sessions 1..) is a window start; `unusable` after a
 * compression error or when they do not; `compressing` before. Windows of
 * unequal lengths are `ready`.
 */
export function factorState(
  s: CompressStatus | null,
  error: string | null,
  ended: boolean,
  frames: number,
  tail = true,
  sessionStarts: readonly number[] = [],
): FactorState {
  if (error) return 'unusable';
  if (!ended || !s || !s.final || s.pending > 0) return 'compressing';
  if (s.tiling !== FACTOR_TILING) return 'unusable';
  const c = factorCoverage(s.compressed);
  const covers = tail ? c.frames <= frames && c.frames >= frames - 1 : c.frames === frames;
  const sessions = windowsStartSessions(s.compressed, sessionStarts);
  return c.gap === null && c.frames >= 2 && covers && sessions ? 'ready' : 'unusable';
}

export function factorsBlocked(
  state: FactorState,
  s: CompressStatus | null,
  error: string | null,
): string | null {
  switch (state) {
    case 'ready':
      return null;
    case 'compressing':
      return `Waiting for the last windows to be compressed${s && s.pending > 0 ? ` (${s.pending} waiting)` : ''}.`;
    case 'unusable':
      return error
        ? `The factors cannot be read: ${error}`
        : 'The factors do not cover the stream.';
    default:
      return 'This run has no factors.';
  }
}

/** Why a recording's Final settle re-reads the file (null: the factors can be read). */
export function fileFactorsBlocked(
  state: FactorState,
  s: CompressStatus | null,
  error: string | null,
  frames: number,
): string | null {
  switch (state) {
    case 'ready':
      return null;
    case 'compressing': {
      const left = Math.max(0, frames - (s?.frames ?? 0));
      return `${left.toLocaleString('en-US')} frames are still being compressed.`;
    }
    case 'unusable': {
      if (error) return `The factors cannot be read: ${error}`;
      const c = s ? factorCoverage(s.compressed) : null;
      if (c?.gap === null && c.frames === frames && s?.tiling === FACTOR_TILING)
        return FACTOR_SESSION_SPAN;
      return c?.frames === frames - 1
        ? FACTOR_TAIL_FILE
        : 'The factors do not cover the recording.';
    }
    default:
      return 'This run has no factors.';
  }
}

/** Why a recording's factors that cover every frame are unusable: a window holds frames of two sessions. */
export const FACTOR_SESSION_SPAN = 'A window of the factors holds frames of two sessions.';

/** The factors' wait gives up after this long without a change in the compressor. */
export const FACTOR_STALL_MS = 120_000;

/** Notices a compressor that stopped (a lost OPFS open never settles; see `pinned`). */
export class FactorWatchdog {
  private key = '';
  private since = 0;
  constructor(private readonly stallMs = FACTOR_STALL_MS) {}
  note(s: CompressStatus | null, now: number): void {
    const key = s ? `${s.windows}/${s.pending}/${s.final}` : '-';
    if (key !== this.key || this.since === 0) {
      this.key = key;
      this.since = now;
    }
  }
  stalled(now: number): boolean {
    return this.since !== 0 && now - this.since >= this.stallMs;
  }
  reset(): void {
    this.key = '';
    this.since = 0;
  }
}

/** What Extract's port hears: the compress worker's Extract and error messages, and a reset (a new run). */
export type ExtractMessage = CompressToMain | { type: 'reset' };

/**
 * `sessionStarts`: the current run's first frames of sessions 1.. (its plan's `boundaries`); a
 * recording's factors are `ready` only when each is a window start.
 */
export function createCompressStore(
  sink?: BackfillSink,
  sessionStarts: () => readonly number[] = () => [],
) {
  const [status, setStatus] = createSignal<CompressStatus | null>(null);
  const [backfill, setBackfill] = createSignal<BackfillInfo | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  // Why the current run compresses nothing and reads the file (`skip`; null: it may compress).
  const [skipped, setSkipped] = createSignal<string | null>(null);
  let session = -1;
  let requested = -1;
  // Bytes of factor files the last run that compressed left on disk (kept across resets: the
  // compress worker removes them at the next run's `init`, after the storage check).
  let held = 0;
  let onExtract: ((msg: ExtractMessage) => void) | undefined;
  // Everything that waits for the next status, error or reset (`changed`).
  const waiters: (() => void)[] = [];
  const wake = (): void => {
    for (const w of waiters.splice(0)) w();
  };
  /** The state of a recording's factors (every frame covered; `frames`: what Discover read). */
  const fileFactors = (ended: boolean, frames: number): FactorState =>
    factorState(status(), skipped() ?? error(), ended, frames, false, sessionStarts());
  return {
    status,
    backfill,
    error,
    /** A new pipeline run: forget the previous one. */
    reset(next: number): void {
      session = next;
      requested = -1;
      setStatus(null);
      setBackfill(null);
      setError(null);
      setSkipped(null);
      wake();
      onExtract?.({ type: 'reset' });
    },
    /**
     * The current run is a factor run refused at its start (`FactorRunPlan.fileReason`): its
     * factors are `unusable` and `fileBlocked` says `reason` as it is, until the next reset.
     */
    skip(reason: string): void {
      setSkipped(reason);
      wake();
    },
    /**
     * Bytes of the factor files the last run that compressed left on disk (0: none known). The
     * next compressing run's start removes them, so a storage check may count them as free.
     */
    heldBytes: (): number => held,
    /** Resolves at the next status, error or reset. */
    changed: (): Promise<void> => new Promise<void>((r) => waiters.push(r)),
    /**
     * Mark the factors unusable (the compressor stalled, or the settle re-read the file), with
     * the reason. Factors already unusable keep their first reason, so the settle and a live
     * stream's Extract name the same cause.
     */
    fail(message: string): void {
      if (error() === null) setError(message);
      wake();
    },
    /** The state of a live run's factors (`ended`: the stream is over; `frames`: what Discover read). */
    factors(ended: boolean, frames: number): FactorState {
      return factorState(status(), error(), ended, frames, true, sessionStarts());
    },
    fileFactors,
    /** Why a recording's Final settle reads the file (null: the factors can be read). */
    fileBlocked(ended: boolean, frames: number): string | null {
      return skipped() ?? fileFactorsBlocked(fileFactors(ended, frames), status(), error(), frames);
    },
    /** Frames Discover read that are not compressed yet. */
    behind(frames: number): number {
      return Math.max(0, frames - (status()?.frames ?? 0));
    },
    /** The run folder and windows the settle, a live stream's Extract and the factors inspector read (null before the first status). */
    factorInfo(): FactorInfo | null {
      const s = status();
      if (!s) return null;
      return {
        folder: s.folder,
        tiling: s.tiling,
        windows: s.compressed,
        frames: factorCoverage(s.compressed).frames,
        meanRank: s.meanRank,
      };
    },
    /** Extract's messages: its windows, its end, its errors, a crash and a reset. */
    get onExtract() {
      return onExtract;
    },
    set onExtract(fn: ((msg: ExtractMessage) => void) | undefined) {
      onExtract = fn;
    },
    /**
     * True once per run, when everything a back-fill needs is there: the
     * recording ended, the final library is out and has cells, and every
     * window is compressed.
     */
    takeBackfill(pipelineDone: boolean, libraryFinal: boolean, version: number): boolean {
      if (!pipelineDone || !libraryFinal || version <= 0 || !status()?.final) return false;
      if (requested === session) return false;
      requested = session;
      return true;
    },
    onMessage(msg: CompressToMain): void {
      if (msg.type === 'error') {
        // An error of an Extract job ends that job only; every other one marks the factors unusable.
        if (msg.job === undefined) {
          setError(msg.message);
          wake();
        }
        // A crash (session -1), an error of this run and a job's error end an Extract job.
        if (msg.job !== undefined || msg.session === -1 || msg.session === session)
          onExtract?.(msg);
      } else if (msg.session !== session) return;
      else if (msg.type === 'extracted' || msg.type === 'extract-done') onExtract?.(msg);
      else if (msg.type === 'status') {
        held = msg.status.factorBytes;
        setStatus(msg.status);
        wake();
      } else if (msg.type === 'traces') {
        sink?.onBackfill(msg.first, msg.start, msg.count, msg.ids, msg.traces);
      } else setBackfill({ version: msg.version, frames: msg.frames, msPerFrame: msg.msPerFrame });
    },
  };
}

export type CompressStore = ReturnType<typeof createCompressStore>;
