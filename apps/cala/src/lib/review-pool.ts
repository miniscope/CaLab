/**
 * History reviews over a pool of band workers, from the main thread.
 *
 * A review is cut into `REVIEW_PARTS` bands of grid rows (`review-band.ts`);
 * at most `concurrency` band workers run at a time, each reading the review's
 * factor files from OPFS and keeping only its band's rows of every tile. The
 * worker of band 0 keeps its review and, once every band's statistics are in,
 * picks the candidates from all of them (`HistoryReview.finishBands`): the
 * candidates of one whole review. Nothing is kept between reviews.
 *
 * `runBands` runs one review; `createPeriodicReview` runs the periodic reviews
 * the compress worker asks for (every few windows, over the last
 * `REVIEW_HISTORY_S`), one at a time, and reports them as the review worker
 * did (`ReviewToMain`); `final-review.ts` runs the final one.
 */
import type { CompressToReview, ReviewStatus, ReviewToMain } from '../workers/review-types.ts';
import type { BandToMain, MainToBand } from './review-band.ts';
import { candidateCount } from './review-history.ts';
import type { BusySnapshot } from './side-busy.ts';

/** Bands a review is cut into. */
export const REVIEW_PARTS = 8;
/** Most band workers at a time. */
export const MAX_REVIEW_WORKERS = 4;

/**
 * Band workers of a periodic review while Discover runs, for `cores` logical
 * cores: what the visit workers (at most 4), the fast loop, the slow loop and
 * the compressor leave (cores − 8), 1 to 4.
 */
export function reviewWorkers(cores: number | undefined): number {
  const n = Math.floor((cores ?? 4) - 8);
  return Math.max(1, Math.min(MAX_REVIEW_WORKERS, Number.isFinite(n) ? n : 1));
}

export type BandWorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

export interface BandJob {
  session: number;
  folder: string;
  /** The factor files to review, in stream order. */
  names: string[];
  width: number;
  height: number;
  params: string;
  library: Uint8Array | null;
  /** Band workers at a time. */
  concurrency: number;
  /** Bands (default `REVIEW_PARTS`). */
  parts?: number;
}

export interface BandOutcome {
  /** The candidates (`SlowLoop.addReviewed`'s array; empty: none, or too little history). */
  candidates: Float32Array;
  /** Some band had enough history to review. */
  reviewed: boolean;
  /** The most factor bytes one band held. */
  bandBytes: number;
}

/**
 * Run one review over band workers. `done` or `fail` is called once (never
 * after `cancel`, the returned function, which ends every worker); `progress`
 * after each band's statistics come in; `busy` whenever a worker starts or ends
 * a band or the merge: each worker slot's busy ms in this review (slots 0 to
 * `concurrency` − 1, held while a worker works).
 */
export function runBands(
  job: BandJob,
  makeWorker: () => BandWorkerLike,
  on: {
    done: (o: BandOutcome) => void;
    fail: (message: string) => void;
    progress?: (bandsDone: number) => void;
    busy?: (snap: BusySnapshot) => void;
    now?: () => number;
  },
): () => void {
  const parts = Math.max(1, job.parts ?? REVIEW_PARTS);
  const limit = Math.max(1, job.concurrency);
  const stats: (Float32Array | null)[] = Array.from({ length: parts }, () => null);
  const workers = new Set<BandWorkerLike>();
  let worker0: BandWorkerLike | null = null;
  let next = 0;
  let active = 0;
  let reviewed = false;
  let bandBytes = 0;
  let over = false;
  const now = on.now ?? (() => performance.now());
  const slotOf = new Map<BandWorkerLike, number>();
  const since = new Map<BandWorkerLike, number>();
  const busyMs: number[] = Array.from({ length: limit }, () => 0);
  const tellBusy = (): void => {
    if (!on.busy) return;
    const open = busyMs.map(() => false);
    for (const w of since.keys()) open[slotOf.get(w)!] = true;
    on.busy({ ms: busyMs.slice(), open });
  };
  // A slot is held while its worker works (a band or the merge), so band 0's worker, idle until
  // the merge, holds none: at most `limit` workers work at a time.
  const startWork = (w: BandWorkerLike): void => {
    const used = new Set(slotOf.values());
    let slot = 0;
    while (used.has(slot)) slot++;
    slotOf.set(w, Math.min(slot, limit - 1));
    since.set(w, now());
    tellBusy();
  };
  const endWork = (w: BandWorkerLike): void => {
    const t = since.get(w);
    if (t === undefined) return;
    busyMs[slotOf.get(w)!] += now() - t;
    since.delete(w);
    slotOf.delete(w);
    tellBusy();
  };

  const end = (): void => {
    over = true;
    for (const w of [...since.keys()]) endWork(w);
    for (const w of workers) w.terminate();
    workers.clear();
  };
  const fail = (message: string): void => {
    if (over) return;
    end();
    on.fail(message);
  };
  const give = (w: BandWorkerLike, part: number): void => {
    active++;
    const library = job.library?.slice() ?? null;
    const msg: MainToBand = {
      type: 'band',
      session: job.session,
      folder: job.folder,
      names: job.names,
      width: job.width,
      height: job.height,
      params: job.params,
      library,
      part,
      parts,
    };
    w.postMessage(msg, library ? [library.buffer] : []);
    startWork(w);
  };
  const spawn = (): BandWorkerLike => {
    const w = makeWorker();
    workers.add(w);
    w.onmessage = (e: MessageEvent<BandToMain>) => onMessage(w, e.data);
    w.onerror = (e: ErrorEvent) => fail(e.message || 'a review worker crashed.');
    return w;
  };
  const onMessage = (w: BandWorkerLike, msg: BandToMain): void => {
    if (over || msg.session !== job.session) return;
    if (msg.type === 'error') {
      fail(msg.message);
    } else if (msg.type === 'stats') {
      active--;
      endWork(w);
      stats[msg.part] = msg.stats;
      reviewed ||= msg.running;
      bandBytes = Math.max(bandBytes, msg.factorBytes);
      on.progress?.(stats.filter((s) => s !== null).length);
      if (stats.every((s) => s !== null)) {
        const all = new Float32Array(stats.reduce((n, s) => n + s!.length, 0));
        let at = 0;
        for (const s of stats) {
          all.set(s!, at);
          at += s!.length;
        }
        const merge: MainToBand = { type: 'merge', session: job.session, stats: all };
        worker0!.postMessage(merge, [all.buffer]);
        startWork(worker0!);
        return;
      }
      // Band 0's worker keeps its review for the merge; another takes the next band.
      if (w !== worker0) {
        if (next < parts) give(w, next++);
        else {
          w.terminate();
          workers.delete(w);
        }
      }
      while (active < limit && next < parts) give(spawn(), next++);
    } else {
      endWork(w);
      end();
      on.done({ candidates: msg.candidates, reviewed, bandBytes });
    }
  };

  if (job.names.length === 0) {
    on.done({ candidates: new Float32Array(0), reviewed: false, bandBytes: 0 });
    return () => {};
  }
  worker0 = spawn();
  give(worker0, next++);
  while (active < limit && next < parts) give(spawn(), next++);
  return end;
}

export interface PeriodicReviewDeps {
  makeWorker: () => BandWorkerLike;
  /** Band workers at a time. */
  concurrency: number;
  /** Status, candidates and errors, as the review worker sent them (`review-store.ts`). */
  toMain: (msg: ReviewToMain) => void;
  now?: () => number;
}

/**
 * The periodic reviews the compress worker asks for (`CompressToReview`), one
 * at a time: one that comes due while another runs is skipped.
 */
export function createPeriodicReview(deps: PeriodicReviewDeps) {
  const now = deps.now ?? (() => performance.now());
  let session = -1;
  let run0: { width: number; height: number; params: string } | null = null;
  let cancel: (() => void) | null = null;
  let counts = { reviews: 0, skipped: 0, candidates: 0, windows: 0, seconds: 0, bandBytes: 0 };
  /** Busy ms per worker slot over the run's finished reviews, and the running review's snapshot. */
  const slots = Math.max(1, deps.concurrency);
  let busyBase: number[] = Array.from({ length: slots }, () => 0);
  let busyNow: BusySnapshot | null = null;
  const busy = (): BusySnapshot => ({
    ms: busyBase.map((b, i) => b + (busyNow?.ms[i] ?? 0)),
    open: busyBase.map((_, i) => busyNow?.open[i] ?? false),
  });

  const post = (running: boolean): void => {
    const status: ReviewStatus = {
      reviews: counts.reviews,
      skipped: counts.skipped,
      candidates: counts.candidates,
      running,
      windows: counts.windows,
      seconds: counts.seconds,
      factorBytes: counts.bandBytes,
      heapBytes: 0,
      busy: busy(),
    };
    deps.toMain({ type: 'status', session, status });
  };
  const stop = (): void => {
    cancel?.();
    cancel = null;
  };

  return {
    /** One message from the compress worker. */
    handle(msg: CompressToReview): void {
      if (msg.type === 'init') {
        stop();
        session = msg.session;
        run0 = { width: msg.width, height: msg.height, params: msg.params };
        counts = { reviews: 0, skipped: 0, candidates: 0, windows: 0, seconds: 0, bandBytes: 0 };
        busyBase = busyBase.map(() => 0);
        busyNow = null;
        // The band workers are part of the run from its start: idle squares until the first review.
        post(false);
        return;
      }
      if (msg.session !== session || !run0) return;
      if (msg.type === 'reset') {
        stop();
        run0 = null;
        session = -1;
        return;
      }
      if (cancel) {
        // One review at a time: a review due during another is not made up for.
        counts.skipped++;
        post(true);
        return;
      }
      const t0 = now();
      const mine = session;
      let finished = false;
      let stopped = false;
      // A review's busy time joins the run's when it ends (done, failed or stopped).
      const settle = (): void => {
        if (busyNow) busyBase = busyBase.map((b, i) => b + busyNow!.ms[i]);
        busyNow = null;
      };
      const stopThis = runBands(
        {
          session: mine,
          folder: msg.folder,
          names: msg.names,
          width: run0.width,
          height: run0.height,
          params: run0.params,
          library: msg.library,
          concurrency: deps.concurrency,
        },
        deps.makeWorker,
        {
          now,
          busy: (snap) => {
            if (mine !== session) return;
            busyNow = snap;
            if (!stopped) post(true);
          },
          done: (o) => {
            finished = true;
            cancel = null;
            settle();
            if (mine !== session) return;
            if (o.reviewed) {
              counts.reviews++;
              counts.candidates += candidateCount(o.candidates);
              counts.windows = msg.names.length;
              counts.seconds = (now() - t0) / 1000;
              counts.bandBytes = o.bandBytes;
              if (o.candidates.length > 0) {
                deps.toMain({
                  type: 'candidates',
                  session: mine,
                  version: msg.version,
                  candidates: o.candidates,
                });
              }
            }
            post(false);
          },
          fail: (message) => {
            finished = true;
            cancel = null;
            settle();
            if (mine !== session) return;
            deps.toMain({ type: 'error', session: mine, message });
            post(false);
          },
        },
      );
      if (!finished) {
        cancel = () => {
          stopped = true;
          stopThis();
          settle();
          if (mine === session) post(false);
        };
        post(true);
      }
    },
    /** Stop a running review (the final review takes over at Discover's end). */
    stop(forSession: number): void {
      if (forSession === session) stop();
    },
    /** A running review (for tests). */
    running: (): boolean => cancel !== null,
  };
}

export type PeriodicReview = ReturnType<typeof createPeriodicReview>;
