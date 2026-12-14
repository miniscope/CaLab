/**
 * The Final settle's pool of look-back workers on the main thread, for the pipeline store: started
 * for a Final settle on the recording's factors, or with Discover under `?debug&lbpoolmax`.
 */
import { untrack, type Accessor } from 'solid-js';
import type { LookbackFeed } from './lookback-client.ts';
import type { FactorSource } from '../workers/lookback-types.ts';

/** What the settle pool control reads from the pipeline store. */
export interface SettlePoolDeps {
  /** The look-back worker's feed (absent: look-back is not offered). */
  lookbackFeed?: LookbackFeed;
  /** Session of the current run with look-back (0: none). */
  lookbackSession: () => number;
  status: Accessor<string>;
  processed: Accessor<number>;
}

/** The settle pool. */
export function createSettlePoolControl(deps: SettlePoolDeps) {
  const { lookbackFeed, status, processed } = deps;
  // `?debug&lbpoolmax`: the settle pool starts with Discover (measurement: the pool's cost during Discover).
  let poolAtMax = false;
  /** Told when a run's settle pool starts (its workers, the frame reached); the run record's log. */
  const poolListeners: ((workers: number, frame: number, forFinal: boolean) => void)[] = [];
  /** The look-back session whose pool start was told (once per run). */
  let poolNoted = 0;

  /** With `?debug&lbpoolmax`, the settle pool starts with a look-back run's Discover. */
  function startSettlePool(): void {
    if (!poolAtMax) return;
    const st = untrack(status);
    if (st !== 'starting' && st !== 'running' && st !== 'paused') return;
    const lookbackSession = deps.lookbackSession();
    if (!lookbackSession) return;
    notePool(lookbackFeed?.startPool?.(lookbackSession) ?? 0, false);
  }
  /** The run record notes the pool's first start only. */
  function notePool(n: number, forFinal: boolean): void {
    const lookbackSession = deps.lookbackSession();
    if (n <= 0 || poolNoted === lookbackSession) return;
    poolNoted = lookbackSession;
    for (const cb of poolListeners) {
      try {
        cb(n, untrack(processed), forFinal);
      } catch {
        // Observers only.
      }
    }
  }
  /**
   * Discover of look-back run `session` ended and its Final settle reads the recording's factors
   * (`factors`): the settle pool starts now if it is not running, so the settle runs on S + 1
   * look-back workers. S is the pool size from the core count (`settlePoolSize`), never from a
   * measured speed. The pooled settle is order-dependent (footprints within noise, not
   * bit-repeatable); its visits are not (`SETTLE.visitRate`). `?debug&lbpool=0` turns it off.
   */
  function startFactorPool(session: number, factors: FactorSource['factors']): number {
    const lookbackSession = deps.lookbackSession();
    if (!lookbackSession || session !== lookbackSession) return 0;
    const n = lookbackFeed?.startFactorPool?.(session, factors) ?? 0;
    if (n > 0 && poolForFinal !== session && poolNoted !== session) poolForFinal = session;
    notePool(n, true);
    return n;
  }
  /** The look-back session whose pool was started for its Final settle (0: none). */
  let poolForFinal = 0;
  /**
   * The final library of look-back run `session` is out: a pool started for its Final settle
   * ends now, before Extract (which never uses it), so it adds nothing to Extract's memory.
   */
  function endFactorPool(session: number): number {
    if (!session || session !== poolForFinal) return 0;
    poolForFinal = 0;
    return lookbackFeed?.endPool?.(session) ?? 0;
  }

  return {
    startSettlePool,
    /** The settle pool starts with Discover too (measurement). */
    setPoolAtMax(on: boolean): void {
      poolAtMax = on;
    },
    startFactorPool,
    endFactorPool,
    /** Called once per run when its settle pool starts: the pool workers and the frame reached. */
    onPoolStart: (cb: (workers: number, frame: number, forFinal: boolean) => void) => {
      poolListeners.push(cb);
    },
  };
}

/** The pipeline store's settle pool control. */
export type SettlePoolControl = ReturnType<typeof createSettlePoolControl>;
