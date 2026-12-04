/**
 * The recording sessions of the loaded trace matrix: each session is a block of its columns
 * (frames), in recording order. A project's Joint load holds several; every other load (one
 * stream, a file, the demo, the bridge) is one session spanning every frame.
 *
 * The table is tied to the matrix it was made for: once other data is loaded, `loadedSessions()`
 * is null and the run sees the one implicit session.
 */
import { createMemo, createSignal } from 'solid-js';
import { nonFiniteCounts, numTimepoints, parsedData, samplingRate } from './data-store.ts';

/** One session of the loaded matrix. */
export interface SessionSpan {
  /** The project stream (`<session>/<stream>`); '' for data from outside a project. */
  ref: string;
  /** First frame (column) of the session in the matrix. */
  start: number;
  /** Frames of the session. */
  frames: number;
  /** Frames per second, Hz (0 while unknown). */
  fs: number;
  /**
   * Per loaded row, 1 when the (cell, session) pair feeds the kernel fit (it passes cala's QC
   * in this session), else 0. null: every row feeds it.
   */
  kernelRows: Uint8Array | null;
  /** Per loaded row, its non-finite samples in this session; null: none in any row. */
  nonFinite: Uint32Array | null;
}

/** A session table and the matrix (identity) it describes. */
interface SessionTable {
  data: unknown;
  sessions: SessionSpan[];
}

const [table, setTable] = createSignal<SessionTable | null>(null);

/** Set the session table of matrix `data` (null clears it). */
export function setSessionTable(data: unknown, sessions: SessionSpan[] | null): void {
  setTable(sessions ? { data, sessions } : null);
}

/** The session table of the loaded matrix, or null when it is one implicit session. */
export const loadedSessions = createMemo<SessionSpan[] | null>(() => {
  const t = table();
  return t && t.data === parsedData() ? t.sessions : null;
});

/**
 * The sessions a run solves: the loaded table, or one session over every frame. With one
 * session its rate is the import's `samplingRate()` (the user may have set it after the load),
 * and its non-finite counts are the import's.
 */
export const runSessions = createMemo<SessionSpan[]>(() => {
  const t = loadedSessions();
  if (t && t.length > 1) return t;
  return [
    {
      ref: t?.[0]?.ref ?? '',
      start: 0,
      frames: numTimepoints(),
      fs: samplingRate() ?? 0,
      kernelRows: t?.[0]?.kernelRows ?? null,
      nonFinite: nonFiniteCounts(),
    },
  ];
});

/** Whether the loaded matrix holds more than one session. */
export const isJoint = createMemo(() => runSessions().length > 1);

/** The session holding frame `t` (the last one when `t` is past the end). */
export function sessionOfFrame(sessions: readonly SessionSpan[], t: number): number {
  for (let s = sessions.length - 1; s > 0; s--) if (t >= sessions[s].start) return s;
  return 0;
}

/** Whether the (cell, session) pair is skipped by every solve: it has non-finite samples there. */
export function isNonFinitePair(span: SessionSpan, cell: number): boolean {
  return !!span.nonFinite && (span.nonFinite[cell] ?? 0) > 0;
}

/** Whether the (cell, session) pair feeds the kernel fit (passes QC there and is finite). */
export function feedsKernel(span: SessionSpan, cell: number): boolean {
  return (!span.kernelRows || span.kernelRows[cell] === 1) && !isNonFinitePair(span, cell);
}

/**
 * Per session, per row, the non-finite samples of a cell-major matrix of `cells` rows and
 * `frames` columns; a session's entry is null when none of its samples is non-finite.
 */
export function nonFiniteBySession(
  traces: ArrayLike<number>,
  cells: number,
  frames: number,
  spans: readonly Pick<SessionSpan, 'start' | 'frames'>[],
): (Uint32Array | null)[] {
  return spans.map((s) => {
    let out: Uint32Array | null = null;
    for (let c = 0; c < cells; c++) {
      const row = c * frames + s.start;
      let n = 0;
      for (let t = 0; t < s.frames; t++) if (!Number.isFinite(traces[row + t])) n++;
      if (n > 0) (out ??= new Uint32Array(cells))[c] = n;
    }
    return out;
  });
}
