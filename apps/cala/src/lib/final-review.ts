/**
 * The final history review: once Discover has read its last frame and the
 * slow loop waits for the factors, one more review over the whole compressed
 * history, in bands over several workers (`review-pool.ts`). The
 * periodic reviews run every few windows, so without it the last minutes of a
 * run are never reviewed. Its candidates reach the slow loop before the main
 * thread lets the Final settle start (`gate`), so the settle refines them too.
 * Its work is bounded (at most `REVIEW_HISTORY_S` of history, in `REVIEW_PARTS`
 * bands), so it is given the time it takes as long as it makes progress: it is
 * dropped, and the settle starts without it, only when no band finishes within
 * `FINAL_REVIEW_STALL_MS` (from its start, or from the band before).
 */
import { createSignal } from 'solid-js';
import { runBands, type BandWorkerLike } from './review-pool.ts';
import { candidateCount } from './review-history.ts';

export type { BandWorkerLike };

/**
 * The longest the final review may go without finishing a band before it is dropped. A band of
 * 20 windows (10 min at 600 px) takes about 15 s on one M1 Max core; this leaves a machine 4x
 * slower its time.
 */
export const FINAL_REVIEW_STALL_MS = 60_000;
/** Most band workers at a time (each holds its band's rows of every window). */
export const MAX_FINAL_BANDS = 4;

/** Band workers for `cores` logical cores: Discover is over, so all but two (the main thread, the compressor). */
export function finalBands(cores: number | undefined): number {
  const n = Math.floor((cores ?? 4) - 2);
  return Math.max(1, Math.min(MAX_FINAL_BANDS, Number.isFinite(n) ? n : 1));
}

/** How the final review of one session went. */
export interface FinalReviewResult {
  session: number;
  bands: number;
  windows: number;
  candidates: number;
  seconds: number;
  /** Why it found nothing to add: a failure or the time limit (null: it ran). */
  error: string | null;
}

export interface FinalReviewStart {
  session: number;
  folder: string;
  /** The factor files to review, in stream order. */
  names: string[];
  width: number;
  height: number;
  params: string;
  library: Uint8Array | null;
  /** Band workers at a time. */
  bands: number;
}

export interface FinalReviewDeps {
  makeWorker: () => BandWorkerLike;
  /** Pass the candidates to the slow loop of `session`. */
  apply: (session: number, candidates: Float32Array) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
}

export type FinalReviewState = 'idle' | 'running' | 'done';

export function createFinalReview(deps: FinalReviewDeps) {
  const now = deps.now ?? (() => performance.now());
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });
  const [state, setState] = createSignal<{ session: number; state: FinalReviewState }>({
    session: -1,
    state: 'idle',
  });
  const [result, setResult] = createSignal<FinalReviewResult | null>(null);
  let stopBands: (() => void) | null = null;
  let cancelTimer: (() => void) | null = null;

  const stopWorkers = (): void => {
    cancelTimer?.();
    cancelTimer = null;
    stopBands?.();
    stopBands = null;
  };

  const finish = (r: FinalReviewResult): void => {
    stopWorkers();
    setResult(r);
    setState({ session: r.session, state: 'done' });
  };

  const start = (o: FinalReviewStart): void => {
    stopWorkers();
    const t0 = now();
    const base = { session: o.session, bands: o.bands, windows: o.names.length };
    let over = false;
    const done = (candidates: number, error: string | null): void => {
      if (over) return;
      over = true;
      finish({ ...base, candidates, seconds: (now() - t0) / 1000, error });
    };
    setResult(null);
    setState({ session: o.session, state: 'running' });
    const watch = (): void => {
      cancelTimer?.();
      cancelTimer = setTimer(() => {
        done(
          0,
          `Final history review: no band finished within ${FINAL_REVIEW_STALL_MS / 1000} s, skipped.`,
        );
      }, FINAL_REVIEW_STALL_MS);
    };
    const cancelBands = runBands({ ...o, concurrency: o.bands }, deps.makeWorker, {
      progress: () => {
        if (!over) watch();
      },
      done: (r) => {
        // Counted first: `apply` transfers the array to the slow worker.
        const n = candidateCount(r.candidates);
        if (n > 0) deps.apply(o.session, r.candidates);
        done(n, null);
      },
      fail: (message) => done(0, `Final history review: ${message}`),
    });
    if (over) return;
    stopBands = cancelBands;
    watch();
  };

  return {
    state: (session: number): FinalReviewState =>
      state().session === session ? state().state : 'idle',
    result,
    start,
    /**
     * Whether the Final settle of `session` waits for the final review: the
     * slow loop waits (`waiting`), the final library is not out and the
     * review has not ended. Starts it (`begin`) the first time; `begin`
     * returns null when there is nothing to review.
     */
    gate(session: number, waiting: boolean, final: boolean, begin: () => FinalReviewStart | null) {
      if (!waiting || final) return false;
      const s = state().session === session ? state().state : 'idle';
      if (s === 'done') return false;
      if (s === 'running') return true;
      const o = begin();
      if (!o) {
        setState({ session, state: 'done' });
        return false;
      }
      start(o);
      return state().state === 'running';
    },
    /** A new run, or the page goes: stop the workers and forget. */
    reset(): void {
      stopWorkers();
      setResult(null);
      setState({ session: -1, state: 'idle' });
    },
  };
}

export type FinalReview = ReturnType<typeof createFinalReview>;
