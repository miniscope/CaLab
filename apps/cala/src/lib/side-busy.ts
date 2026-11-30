/**
 * Busy time of the workers outside Discover's own accounting: the compress pool (the compress
 * worker and its helpers) and the history-review worker. Each sends a `BusySnapshot` with its
 * status; the main thread's `SideBusyMeter` turns the
 * snapshots into per-worker busy shares once per work reading (`WorkRates.side`), on the main
 * thread's clock. Only the time these workers spend computing counts: a browser exposes neither
 * whole-machine CPU load nor GPU utilisation.
 *
 * Everything here is pure (clocks are passed in), so it is unit-tested.
 */

/** Cumulative busy time of a set of workers since their run began, as a status carries it. */
export interface BusySnapshot {
  /** Busy ms per worker (closed spans only), in a fixed worker order. */
  ms: number[];
  /** Per worker: busy when the snapshot was taken (its open span is counted until the next snapshot). */
  open: boolean[];
}

/** The workers whose busy time `SideBusyMeter` rates. */
export const SIDE_SOURCES = ['compress', 'review'] as const;
export type SideSource = (typeof SIDE_SOURCES)[number];

/** Per source, each worker's busy share of the interval since the previous reading, in [0, 1]. */
export type SideShares = Record<SideSource, number[]>;

interface SourceState {
  snap: BusySnapshot;
  /** Main-thread time the snapshot arrived, ms. */
  at: number;
  /** Per worker: the cumulative estimate at the previous reading, or its total when first seen. */
  last: number[];
}

/**
 * Main-thread side: per source, the newest snapshot and the estimate at the previous reading.
 * A worker's cumulative busy at time `t` is its snapshot's ms plus, while it was open, the time
 * since the snapshot arrived; the estimate never goes backwards, so an open span that ended
 * early is paid back by the next intervals instead of showing a negative share.
 */
export class SideBusyMeter {
  private readonly src = new Map<SideSource, SourceState>();
  private lastTake: number | null = null;

  /** The run's stages begin at main-thread time `now`, ms: the first reading's interval opens here. */
  start(now: number): void {
    this.lastTake = now;
  }

  /** A snapshot of `source` that arrived at main-thread time `at`, ms. */
  push(source: SideSource, snap: BusySnapshot, at: number): void {
    const cur = this.src.get(source);
    // A snapshot that went backwards is a new run of those workers: their baseline starts afresh.
    const restarted = cur !== undefined && snap.ms.some((v, i) => v < (cur.snap.ms[i] ?? 0));
    if (!cur || restarted) {
      this.src.set(source, { snap, at, last: snap.ms.slice() });
      return;
    }
    // A worker that joins (the pool widened) starts at its total; one that left is dropped.
    cur.last = snap.ms.map((v, i) => cur.last[i] ?? v);
    cur.snap = snap;
    cur.at = at;
  }

  /**
   * Each worker's share of the time since the previous `take` or `start` (null without either:
   * that call only opens the interval). A worker counts from its first snapshot: busy time it
   * reported before then is not credited to any interval.
   */
  take(now: number): SideShares | null {
    const prev = this.lastTake;
    this.lastTake = now;
    const span = prev === null ? 0 : now - prev;
    const out: SideShares = { compress: [], review: [] };
    for (const source of SIDE_SOURCES) {
      const s = this.src.get(source);
      if (!s) continue;
      out[source] = s.snap.ms.map((ms, i) => {
        const est = ms + (s.snap.open[i] ? Math.max(0, now - s.at) : 0);
        const last = s.last[i];
        const cum = Math.max(last, est);
        s.last[i] = cum;
        return span > 0 ? Math.min(1, (cum - last) / span) : 0;
      });
    }
    return prev === null ? null : out;
  }

  /** A run starts or stops: every source is forgotten. */
  reset(): void {
    this.src.clear();
    this.lastTake = null;
  }
}
