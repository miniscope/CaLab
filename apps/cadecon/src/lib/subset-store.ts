import { createEffect, createMemo, createRoot, createSignal, on } from 'solid-js';
import { resolveWorkerCount } from '@calab/compute';
import { numCells } from './data-store.ts';
import { CADECON_DEFAULTS, JOINT_SUBSET_DEFAULTS } from './cadecon-params.ts';
import { isJoint, runSessions } from './session-store.ts';

// --- Types ---

/** One subset: a block of rows and frames inside one session. */
export interface SubsetRectangle {
  tStart: number;
  tEnd: number;
  cellStart: number;
  cellEnd: number;
  /** Position in the run's subset list. */
  idx: number;
  /** The session whose frames hold the subset. */
  session: number;
}

// --- Config Signals ---

const D = CADECON_DEFAULTS.subsets;
const [numSubsets, setNumSubsets] = createSignal(D.num_subsets ?? resolveWorkerCount());
const [subsetsPerSession, setSubsetsPerSession] = createSignal(D.subsets_per_session);
const [targetCoverage, setTargetCoverage] = createSignal(D.target_coverage);
const [aspectRatio, setAspectRatio] = createSignal(D.aspect_ratio);
const [seed, setSeed] = createSignal(D.seed);

// Coverage and aspect start from the defaults of the loaded data's kind: a Joint load
// replacing one-session data takes the Joint geometry, and the reverse restores the schema's.
createRoot(() =>
  createEffect(
    on(
      isJoint,
      (joint) => {
        const d = joint ? JOINT_SUBSET_DEFAULTS : D;
        setTargetCoverage(d.target_coverage);
        setAspectRatio(d.aspect_ratio);
      },
      { defer: true },
    ),
  ),
);

// --- UI Signal ---

const [selectedSubsetIdx, setSelectedSubsetIdx] = createSignal<number | null>(null);

// --- Placement ---

/**
 * Subset size from coverage and aspect ratio, for `k` subsets over a block of `t` frames and
 * `n` rows: scale = sqrt(coverage / k), frames = t * scale * sqrt(aspect), rows = n * scale /
 * sqrt(aspect). Aspect 1 keeps the block's proportions; above 1 is wider (more time).
 */
function subsetSize(
  k: number,
  t: number,
  n: number,
  coverage: number,
  aspect: number,
): { tSub: number; nSub: number } {
  const scale = Math.sqrt(coverage / k);
  return {
    tSub: Math.max(1, Math.min(t, Math.floor(t * scale * Math.sqrt(aspect)))),
    nSub: Math.max(1, Math.min(n, Math.floor((n * scale) / Math.sqrt(aspect)))),
  };
}

// Seeded LCG for deterministic pseudo-random placement
function lcg(s: number): () => number {
  let state = s;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state >>> 0) / 0x100000000;
  };
}

/**
 * Place K non-overlapping subset rectangles that evenly sample a block of T frames and N rows
 * (frames from 0; the caller shifts them to the block's start).
 *
 * Strategy: build a grid of all possible non-overlapping slots, shuffle them
 * with a seeded RNG, then pick the first K. Each subset is jittered within
 * its slot for seed-dependent variation. This guarantees even spatial coverage
 * regardless of K relative to the grid size.
 */
function tileSubsets(
  K: number,
  T: number,
  N: number,
  tSub: number,
  nSub: number,
  rng: () => number,
): Omit<SubsetRectangle, 'session'>[] {
  const cols = Math.max(1, Math.floor(T / tSub));
  const rows = Math.max(1, Math.floor(N / nSub));
  const totalSlots = cols * rows;

  // Build list of all grid slots and shuffle (Fisher-Yates)
  const slots = Array.from({ length: totalSlots }, (_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }

  const tileW = Math.floor(T / cols);
  const tileH = Math.floor(N / rows);
  const rects: Omit<SubsetRectangle, 'session'>[] = [];

  for (let k = 0; k < Math.min(K, totalSlots); k++) {
    const col = slots[k] % cols;
    const row = Math.floor(slots[k] / cols);

    // Last col/row extends to data edge to eliminate fringe gap
    const effW = col === cols - 1 ? T - col * tileW : tileW;
    const effH = row === rows - 1 ? N - row * tileH : tileH;

    // Jitter within the slot
    const tSlack = Math.max(0, effW - tSub);
    const nSlack = Math.max(0, effH - nSub);
    const tStart = col * tileW + Math.floor(rng() * (tSlack + 1));
    const cellStart = row * tileH + Math.floor(rng() * (nSlack + 1));

    rects.push({
      tStart,
      tEnd: tStart + tSub,
      cellStart,
      cellEnd: cellStart + nSub,
      idx: k,
    });
  }

  // Overflow: more subsets than grid slots — random placement for extras
  for (let k = totalSlots; k < K; k++) {
    const tStart = Math.floor(rng() * Math.max(1, T - tSub + 1));
    const cellStart = Math.floor(rng() * Math.max(1, N - nSub + 1));
    rects.push({ tStart, tEnd: tStart + tSub, cellStart, cellEnd: cellStart + nSub, idx: k });
  }

  return rects;
}

/** The settings `planSubsets` places subsets from. */
export interface SubsetPlanInput {
  /** The sessions, in matrix order: first frame and frame count. */
  sessions: readonly { start: number; frames: number }[];
  /** Rows of the matrix. */
  cells: number;
  /** Subsets of a one-session run. */
  numSubsets: number;
  /** Subsets per session of mean length, in a run over several sessions. */
  subsetsPerSession: number;
  coverage: number;
  aspect: number;
  seed: number;
}

/** Where a run's subsets go, and their size. */
export interface SubsetPlan {
  /** In list order: `rects[i].idx === i`. */
  rects: SubsetRectangle[];
  /** Frames per subset (0 without data). */
  tSub: number;
  /** Rows per subset (0 without data). */
  nSub: number;
  /** Subsets per session. */
  perSession: number[];
}

/** Fewest subsets a session gets in a run over several sessions, so its kernel check has data. */
export const MIN_SUBSETS_PER_SESSION = 3;

/**
 * Place a run's subsets. One session: `numSubsets` subsets tiled over the whole matrix, seeded
 * with `seed`. Several sessions: no subset crosses a session boundary. Every subset has one
 * size, from `subsetsPerSession` over the mean session length (at most the shortest session);
 * session `s` of `T_s` frames gets round(subsetsPerSession * T_s / mean T) subsets, at least
 * `MIN_SUBSETS_PER_SESSION`, tiled inside its block with seed `seed + s`. The result depends on
 * the settings and the session lengths only, never on the machine.
 */
export function planSubsets(o: SubsetPlanInput): SubsetPlan {
  const N = o.cells;
  const spans = o.sessions;
  const total = spans.reduce((a, s) => a + s.frames, 0);
  const none: SubsetPlan = { rects: [], tSub: 0, nSub: 0, perSession: spans.map(() => 0) };
  if (spans.length === 0 || total === 0 || N === 0) return none;
  if (spans.length === 1) {
    const K = o.numSubsets;
    if (K === 0) return none;
    const T = spans[0].frames;
    const { tSub, nSub } = subsetSize(K, T, N, o.coverage, o.aspect);
    const rects = tileSubsets(K, T, N, tSub, nSub, lcg(o.seed)).map((r) => ({
      ...r,
      tStart: r.tStart + spans[0].start,
      tEnd: r.tEnd + spans[0].start,
      session: 0,
    }));
    return { rects, tSub, nSub, perSession: [rects.length] };
  }
  const K = o.subsetsPerSession;
  const meanT = total / spans.length;
  const shortest = Math.min(...spans.map((s) => s.frames));
  const size = subsetSize(K, meanT, N, o.coverage, o.aspect);
  const tSub = Math.max(1, Math.min(shortest, size.tSub));
  const nSub = size.nSub;
  const rects: SubsetRectangle[] = [];
  const perSession: number[] = [];
  spans.forEach((span, s) => {
    const k = Math.max(MIN_SUBSETS_PER_SESSION, Math.round((K * span.frames) / meanT));
    perSession.push(k);
    for (const r of tileSubsets(k, span.frames, N, tSub, nSub, lcg(o.seed + s))) {
      rects.push({
        ...r,
        tStart: r.tStart + span.start,
        tEnd: r.tEnd + span.start,
        idx: rects.length,
        session: s,
      });
    }
  });
  return { rects, tSub, nSub, perSession };
}

// --- Derived ---

/** The run's subsets for the loaded data and the settings now. */
const subsetPlan = createMemo<SubsetPlan>(() =>
  planSubsets({
    sessions: runSessions(),
    cells: numCells(),
    numSubsets: numSubsets(),
    subsetsPerSession: subsetsPerSession(),
    coverage: targetCoverage(),
    aspect: aspectRatio(),
    seed: seed(),
  }),
);

const subsetRectangles = createMemo<SubsetRectangle[]>(() => subsetPlan().rects);
/** Frames per subset (100 before data is loaded). */
const effectiveTSub = createMemo(() => subsetPlan().tSub || 100);
/** Rows per subset (10 before data is loaded). */
const effectiveNSub = createMemo(() => subsetPlan().nSub || 10);

/** Percent of the rows, of a mean session's frames and of the whole matrix the subsets cover. */
const coverageStats = createMemo(() => {
  const { rects, tSub, nSub } = subsetPlan();
  const spans = runSessions();
  const N = numCells();
  const T = spans.reduce((a, s) => a + s.frames, 0);
  if (T === 0 || N === 0 || rects.length === 0) return { cellPct: 0, timePct: 0, totalPct: 0 };
  const cellPct = Math.min(100, (nSub / N) * 100);
  const timePct = Math.min(100, (tSub / (T / spans.length)) * 100);
  // Aggregate: union of non-overlapping tiles as fraction of full matrix
  const totalPct = Math.min(100, ((rects.length * tSub * nSub) / (T * N)) * 100);
  return { cellPct, timePct, totalPct };
});

/** Most subsets per session (one session: in all) that fit without overlapping. */
const maxNonOverlappingK = createMemo(() => {
  const { tSub, nSub } = subsetPlan();
  const N = numCells();
  if (N === 0 || tSub === 0) return 0;
  const shortest = Math.min(...runSessions().map((s) => s.frames));
  return Math.floor(shortest / tSub) * Math.floor(N / nSub);
});

export {
  numSubsets,
  setNumSubsets,
  subsetsPerSession,
  setSubsetsPerSession,
  targetCoverage,
  setTargetCoverage,
  aspectRatio,
  setAspectRatio,
  seed,
  setSeed,
  selectedSubsetIdx,
  setSelectedSubsetIdx,
  effectiveTSub,
  effectiveNSub,
  subsetRectangles,
  subsetPlan,
  coverageStats,
  maxNonOverlappingK,
};
