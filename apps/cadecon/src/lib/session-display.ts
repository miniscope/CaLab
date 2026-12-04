/**
 * The sessions of the load and the per-session readout of the run on screen, for the session
 * views; null unless the loaded matrix holds more than one session. Display only.
 */
import { createMemo } from 'solid-js';
import { numCells } from './data-store.ts';
import { finalSelectionWindow } from './algorithm-store.ts';
import {
  cellResultLookup,
  checkedSubsets,
  convergenceHistory,
  currentTauDecay,
  runState,
  sessionCheck,
} from './iteration-store.ts';
import { projectSource } from './project-store.ts';
import { subsetRectangles } from './subset-store.ts';
import { isJoint, runSessions } from './session-store.ts';
import { subsetKernelMedians } from './session-check.ts';
import {
  finalResults,
  qcPassCount,
  sessionActivity,
  sessionAlphaRatios,
  sessionColor,
  sessionLabel,
  sessionStartDate,
  sessionTauSpreads,
  type SessionTauSpread,
} from './session-view.ts';

/** What a session is, from the load alone (it does not change during a run). */
export interface SessionMeta {
  index: number;
  /** Project stream (`<session>/<stream>`). */
  ref: string;
  /** Its session part, for labels. */
  label: string;
  color: string;
  /** Recording start; null when the project does not know it. */
  start: Date | null;
  /** First frame and frames of the session in the loaded matrix. */
  startFrame: number;
  frames: number;
  /** Session length, minutes (null while the rate is unknown). */
  minutes: number | null;
}

/** One session's readout. */
export interface SessionRow extends SessionMeta {
  /** Loaded rows, and those that pass cala's QC in this session. */
  cells: number;
  qcPass: number;
  /** Events per cell per minute in the final pass; null until the run is complete. */
  activity: number | null;
  /** Its subsets' tau decay over the check window (seconds). */
  tau: SessionTauSpread;
  /** The per-session check's z of tau decay and flag; null z before the check. */
  z: number | null;
  flagged: boolean;
  /** The median over cells of the cell's alpha here over its own median; null until the run is complete. */
  alphaRatio: number | null;
}

/** The readout of every session, with the pooled kernel it is read against. */
export interface SessionsSummary {
  rows: SessionRow[];
  /** The run's kernel tau decay, seconds; null before the first fit. */
  pooledTauDecay: number | null;
  /** 1.4826 x MAD of every subset's tau decay, and the standard error of its median (seconds). */
  spread: number | null;
  se: number | null;
  /** Subsets with a trustworthy fit in the check window. */
  subsets: number;
  /** |z| beyond this flags a session. */
  flagZ: number | null;
}

/** The sessions of the load; null for a load of one session. */
export const sessionMeta = createMemo<SessionMeta[] | null>(() => {
  if (!isJoint()) return null;
  const spans = runSessions();
  const src = projectSource()?.source ?? null;
  return spans.map((span, k) => ({
    index: k,
    ref: span.ref,
    label: sessionLabel(span.ref),
    color: sessionColor(k, spans.length),
    start: sessionStartDate(src?.sessions[k]?.startTime),
    startFrame: span.start,
    frames: span.frames,
    minutes: span.fs > 0 ? span.frames / span.fs / 60 : null,
  }));
});

/**
 * The final-pass readouts (activity and alpha ratio per session), read once the run is complete
 * so a running final pass does not rescan every cell on each result; null before.
 */
const finalReadouts = createMemo(() => {
  if (runState() !== 'complete' || !isJoint()) return null;
  const spans = runSessions();
  const finals = finalResults(cellResultLookup());
  if (finals.size === 0) return null;
  return {
    activity: sessionActivity(finals, spans),
    ratios: sessionAlphaRatios(finals, numCells(), spans.length),
  };
});

/**
 * The readout of the run on screen; null for a load of one session. Each session's tau decay is
 * read from the per-subset medians the per-session check used once it ran (so it matches the
 * recorded check), and live from the loop's history before.
 */
export const sessionsSummary = createMemo<SessionsSummary | null>(() => {
  const meta = sessionMeta();
  if (!meta) return null;
  const spans = runSessions();
  const cells = numCells();
  const check = sessionCheck();
  const perSubset =
    checkedSubsets() ??
    subsetKernelMedians(convergenceHistory(), subsetRectangles(), finalSelectionWindow());
  const taus = sessionTauSpreads(perSubset, meta.length);
  const fin = finalReadouts();
  const rows = meta.map((m, k): SessionRow => ({
    ...m,
    cells,
    qcPass: qcPassCount(spans[k], cells),
    activity: fin?.activity[k] ?? null,
    tau: taus[k],
    z: check?.sessions[k]?.z_tau_decay ?? null,
    flagged: check?.sessions[k]?.flagged ?? false,
    alphaRatio: fin?.ratios[k] ?? null,
  }));
  return {
    rows,
    pooledTauDecay: currentTauDecay(),
    spread: check?.spread.tau_decay_spread ?? null,
    se: check?.spread.tau_decay_se ?? null,
    subsets: check?.spread.subsets ?? perSubset.length,
    flagZ: check?.sessions[0]?.flag_z ?? null,
  };
});
