/**
 * Live trace QC over the current session so far.
 *
 * The QC monitor (Rust `QcMonitor`, in the fast worker) measures each cell's
 * peak SNR on its last 60 s of trace. With sparse firing a quiet minute reads
 * low, so a clean cell can show "low SNR" until Extract's QC (`extract-qc.ts`,
 * the whole session) replaces it. This module gives the live table the
 * Extract definition instead: the same function (`QcMonitor.spanStats`) over
 * the cell's Discover trace from the start of the current session (or its
 * first held frame) to now, read from the main-thread `TraceHistory`. See
 * tools/cala-eval/results/2026-11-28-live-snr-span.md.
 *
 * Until a cell has a window's worth of frames in the session (a new cell, the
 * first minute of a Joint session), the monitor's own value stands.
 *
 * Cost is bounded per snapshot: each snapshot recomputes up to
 * `ceil(n / every)` cells round-robin, stopping once it has read
 * `LIVE_QC_SAMPLES` trace samples (at least one cell), and reuses the rest.
 * Short sessions refresh every cell about once per `every` snapshots (seconds
 * of stream time); long ones less often, as their values move slowly. The
 * budget counts samples, not milliseconds, so the refreshes follow the data,
 * not the machine. `settle` recomputes every cell, so the values at the end
 * of Discover do not depend on how the refreshes fell. The engine's own uses of its window SNR (duplicate tie-break,
 * footprint error) are unchanged.
 */
import { MIN_SPAN_S, rowWithSpanStats } from './extract-qc.ts';
import type { SpanStats, SpanStatsBackend } from './extract-qc.ts';
import type { CellQcRow, GlobalQcRow, QcSnapshot } from './qc.ts';
import type { TraceHistory } from './trace-history.ts';

/** Snapshots per full round of refreshes while the budget allows (about seconds of stream time). */
export const LIVE_QC_EVERY = 15;

/** Trace samples a snapshot reads at most; its first cell is read whatever its length. */
export const LIVE_QC_SAMPLES = 250_000;

/** The statistics function and where sessions start. */
export interface LiveQcContext {
  backend: SpanStatsBackend;
  /** The session holding stream frame `frame`: its first frame and frame rate. */
  sessionAt(frame: number): { start: number; fps: number };
}

interface Entry {
  stats: SpanStats;
  /** Frames measured, [start, end). */
  start: number;
  end: number;
  /** Samples measured (frames held, gaps left out). */
  frames: number;
  /** First frame of the session it was measured in. */
  session: number;
}

/** Per-cell span statistics, refreshed round-robin and applied to each QC snapshot. */
export class LiveSpanQc {
  private cache = new Map<number, Entry>();
  private cursor = 0;

  constructor(
    readonly every = LIVE_QC_EVERY,
    readonly samples = LIVE_QC_SAMPLES,
  ) {}

  reset(): void {
    this.cache.clear();
    this.cursor = 0;
  }

  /**
   * `snap` with every cell measured in the current session so far replacing
   * the monitor's window statistics. Recomputes up to `ceil(n / every)` cells
   * within the sample budget first (every cell with `all`). Cells not yet measured in this session keep the
   * monitor's values, as do cells with less span than the monitor's window
   * (60 s), which would read lower still.
   */
  apply(snap: QcSnapshot, history: TraceHistory, ctx: LiveQcContext, all = false): QcSnapshot {
    const rows = snap.rows;
    const n = rows.length;
    if (n === 0) return snap;
    const { start: session, fps } = ctx.sessionAt(Math.max(0, snap.frame - 1));
    const live = new Set<number>();
    for (const r of rows) live.add(r.id);
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
    const k = all ? n : Math.min(n, Math.ceil(n / Math.max(1, this.every)));
    let read = 0;
    for (let i = 0; i < k; i++) {
      if (this.cursor >= n) this.cursor = 0;
      const id = rows[this.cursor].id;
      const held = history.span(id);
      const next = held ? held.end - Math.max(session, held.first) : 0;
      if (!all && i > 0 && read + next > this.samples) break;
      this.measure(id, history, ctx, session, fps);
      read += Math.max(0, next);
      this.cursor++;
    }
    const minFrames = Math.round(MIN_SPAN_S * fps);
    // A span shorter than the monitor's window would read lower than the window does.
    const minSpan = Math.max(minFrames, ctx.backend.windowFrames(fps));
    let changed = false;
    const out: CellQcRow[] = rows.map((r) => {
      const e = this.cache.get(r.id);
      // Under a window of span yet (a new cell, a new session): the monitor's window stands.
      if (!e || e.session !== session || e.frames < minSpan) return r;
      changed = true;
      return rowWithSpanStats(r, e.stats, e.frames, minFrames, {
        scope: 'live',
        start: e.start,
        end: e.end,
      });
    });
    if (!changed) return snap;
    return {
      ...snap,
      rows: out,
      byId: new Map(out.map((r) => [r.id, r])),
      global: { ...snap.global, ...monitorGlobals(out) },
    };
  }

  private measure(
    id: number,
    history: TraceHistory,
    ctx: LiveQcContext,
    session: number,
    fps: number,
  ): void {
    const held = history.span(id);
    if (!held || held.end <= session) {
      this.cache.delete(id);
      return;
    }
    const start = Math.max(session, held.first);
    const x = history.samples(id, start, held.end);
    this.cache.set(id, {
      stats: ctx.backend.stats(x, fps),
      start,
      end: held.end,
      frames: x.length,
      session,
    });
  }
}

/**
 * The row-derived global metrics with the QC monitor's definitions (Rust
 * `QcMonitor` snapshot): measured = a finite peak SNR; the median is the
 * sorted value at round((n - 1) / 2); the pass fraction is over measured cells.
 */
function monitorGlobals(
  rows: readonly CellQcRow[],
): Pick<GlobalQcRow, 'cellsMeasured' | 'snrMedian' | 'passFrac'> {
  const measured = rows.filter((r) => Number.isFinite(r.peakSnr));
  const v = measured.map((r) => r.peakSnr).sort((a, b) => a - b);
  return {
    cellsMeasured: measured.length,
    snrMedian: v.length ? v[Math.round((v.length - 1) * 0.5)] : NaN,
    passFrac: v.length ? measured.filter((r) => r.pass).length / measured.length : NaN,
  };
}
