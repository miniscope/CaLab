/**
 * The per-session kernel check of a run over several sessions: whether one session's subsets
 * read a different kernel than the other sessions'. It uses the per-subset fits the loop already
 * made over the final-selection window, solves nothing, and changes no result.
 */
import { median } from './math-utils.ts';

/** |z| above this flags a session. A convention (3 standard errors), not a tuned value. */
export const SESSION_FLAG_Z = 3;

/** Scale from the median absolute deviation to a normal standard deviation. */
const MAD_TO_SD = 1.4826;
/** Standard error of a median over that of a mean, for normal data (sqrt(pi / 2)). */
const MEDIAN_SE_FACTOR = 1.25;

/** One session's reading of the kernel. Time constants in seconds. */
export interface SessionKernelReading {
  /** Subsets of the session with a trustworthy fit in the window. */
  subsets: number;
  /** Median over its subsets of each subset's median tau rise; null without subsets. */
  tau_rise: number | null;
  /** Median over its subsets of each subset's median tau decay; null without subsets. */
  tau_decay: number | null;
  /**
   * (session median - other sessions' median) over the standard error of that difference:
   * 1.25 x spread x sqrt(1/K_s + 1/K_others), spread = 1.4826 x MAD of the others' subsets.
   * null when either side has too few subsets or the others do not spread.
   */
  z_tau_rise: number | null;
  z_tau_decay: number | null;
  /** |z_tau_decay| > `flag_z`. A readout only. */
  flagged: boolean;
  flag_z: number;
}

/** How much the subsets of the whole run disagree on tau decay (seconds). */
export interface KernelSpread {
  /** Subsets with a trustworthy fit in the window. */
  subsets: number;
  /** 1.4826 x MAD of the subsets' tau decay; null with fewer than 2 subsets. */
  tau_decay_spread: number | null;
  /** Standard error of the median tau decay: 1.25 x spread / sqrt(subsets). */
  tau_decay_se: number | null;
}

/** The check of a run: one reading per session, and the run's spread. */
export interface SessionKernelCheck {
  sessions: SessionKernelReading[];
  spread: KernelSpread;
}

/** The fields of an iteration snapshot the check reads. */
interface CheckSnapshot {
  subsets: readonly {
    subsetIdx: number;
    trustworthy: boolean;
    tauRise: number;
    tauDecay: number;
  }[];
}

function robustSpread(v: readonly number[]): number | null {
  if (v.length < 2) return null;
  const m = median([...v]);
  return MAD_TO_SD * median(v.map((x) => Math.abs(x - m)));
}

function zOf(mine: readonly number[], others: readonly number[]): number | null {
  const spread = robustSpread(others);
  if (mine.length === 0 || spread === null || !(spread > 0)) return null;
  const se = MEDIAN_SE_FACTOR * spread * Math.sqrt(1 / mine.length + 1 / others.length);
  return (median([...mine]) - median([...others])) / se;
}

/**
 * The check over the last `window` iterations of `history` that hold subset fits: per subset,
 * the median of its trustworthy fits there; per session (from each subset's `session`), the
 * median of its subsets, compared with the subsets of every other session.
 */
export function sessionKernelCheck(
  history: readonly CheckSnapshot[],
  rects: readonly { session: number }[],
  nSessions: number,
  window: number,
): SessionKernelCheck {
  const fitted = history.filter((h) => h.subsets.length > 0).slice(-Math.max(1, window));
  const rise = new Map<number, number[]>();
  const decay = new Map<number, number[]>();
  for (const h of fitted)
    for (const f of h.subsets) {
      if (!f.trustworthy || !rects[f.subsetIdx]) continue;
      rise.set(f.subsetIdx, [...(rise.get(f.subsetIdx) ?? []), f.tauRise]);
      decay.set(f.subsetIdx, [...(decay.get(f.subsetIdx) ?? []), f.tauDecay]);
    }
  const perSubset = [...decay.keys()].map((i) => ({
    session: rects[i].session,
    rise: median(rise.get(i)!),
    decay: median(decay.get(i)!),
  }));
  const sessions = Array.from({ length: nSessions }, (_, s): SessionKernelReading => {
    const mine = perSubset.filter((p) => p.session === s);
    const others = perSubset.filter((p) => p.session !== s);
    const zDecay =
      nSessions > 1
        ? zOf(
            mine.map((p) => p.decay),
            others.map((p) => p.decay),
          )
        : null;
    return {
      subsets: mine.length,
      tau_rise: mine.length > 0 ? median(mine.map((p) => p.rise)) : null,
      tau_decay: mine.length > 0 ? median(mine.map((p) => p.decay)) : null,
      z_tau_rise:
        nSessions > 1
          ? zOf(
              mine.map((p) => p.rise),
              others.map((p) => p.rise),
            )
          : null,
      z_tau_decay: zDecay,
      flagged: zDecay !== null && Math.abs(zDecay) > SESSION_FLAG_Z,
      flag_z: SESSION_FLAG_Z,
    };
  });
  const all = perSubset.map((p) => p.decay);
  const spread = robustSpread(all);
  return {
    sessions,
    spread: {
      subsets: all.length,
      tau_decay_spread: spread,
      tau_decay_se: spread === null ? null : (MEDIAN_SE_FACTOR * spread) / Math.sqrt(all.length),
    },
  };
}
