/**
 * Which hard limit of the bi-exponential fit the shipped kernel rests on: the readout behind
 * "rise not resolved". It reads the shipped kernel and the subset fits the loop already made
 * over the final-selection window, needs no ground truth, solves nothing and changes no result.
 *
 * The limits mirror `crates/solver/src/biexp_fit.rs`: tau_rise >= max(1/fs, 5 ms), tau_decay >=
 * tau_rise / 0.99 (the stricter of its two order bounds), and for the fast component (which is
 * never passed to the solve) beta_fast <= beta (slow dominates), tau_rise_fast <= min(2 dt,
 * 0.99 tau_decay_fast) and tau_decay_fast <= min(8 dt, 0.15 tau_decay). The fast amplitude
 * ceiling of 2 x its sequential estimate is not checked: the fit does not report that estimate.
 */
import { median } from './math-utils.ts';

/** Absolute floor of the tau_rise clamp, seconds (biexp_fit.rs `tau_r_lo`). */
export const RISE_CLAMP_FLOOR_S = 0.005;
/** A value within this factor of its limit counts as on the limit (5 %). */
export const LIMIT_MARGIN = 1.05;
/** Smallest tau_decay / tau_rise the fit allows (tau_rise <= 0.99 tau_decay). */
export const RATIO_BOUND = 1 / 0.99;
/** tau_rise_fast ceiling, in frames. */
const FAST_RISE_CEIL_FRAMES = 2;
/** tau_decay_fast absolute ceiling, in frames. */
const FAST_DECAY_CEIL_FRAMES = 8;
/** tau_decay_fast relative ceiling, as a fraction of the slow tau_decay. */
const FAST_DECAY_REL_CAP = 0.15;

/** The tau_rise floor of the fit at frame rate `fs` (Hz), seconds. */
export function riseFloor(fs: number): number {
  return Math.max(1 / fs, RISE_CLAMP_FLOOR_S);
}

/** Counts over the trusted subset fits of the window. */
export interface SubsetLimitCounts {
  /** Trusted subset fits in the window. */
  fits: number;
  /** Of them, tau_rise within the margin of its session's floor. */
  rise_at_floor: number;
  /** Of them, tau_decay / tau_rise within the margin of the ratio bound. */
  ratio_at_bound: number;
  /** Trusted fits with a fast component (both its time constants and its amplitude > 0). */
  fast_fits: number;
  /** Of the fast fits, beta_fast within the margin of beta (the slow-dominates gate). */
  fast_at_gate: number;
  /** Of the fast fits, tau_rise_fast within the margin of its ceiling. */
  fast_rise_at_ceiling: number;
  /** Of the fast fits, tau_decay_fast within the margin of its ceiling. */
  fast_decay_at_ceiling: number;
  /** Of the fast fits, those on at least one of the three fast limits. */
  fast_at_limit: number;
}

/** The readout of a run's kernel. Time constants in seconds. */
export interface KernelLimits {
  /** The tau_rise floor the readout tests: the largest of the sessions' floors. */
  rise_floor: number;
  /** Shipped tau_rise over `rise_floor` (1 = on the floor). */
  rise_over_floor: number;
  /** Shipped tau_decay / tau_rise. */
  decay_over_rise: number;
  ratio_bound: number;
  margin: number;
  /** Shipped tau_rise <= margin x floor. */
  rise_at_floor: boolean;
  /** Shipped tau_decay / tau_rise <= margin x ratio bound. */
  ratio_at_bound: boolean;
  /** More than half of the window's fast fits sit on a fast limit. */
  fast_at_limit: boolean;
  /** Median over the fast fits of the fast component's share of the fitted model's area, in [0, 1]; null without fast fits. */
  fast_area_share: number | null;
  /** `rise_at_floor` or `ratio_at_bound`: the data did not set the rise time. */
  rise_not_resolved: boolean;
  subsets: SubsetLimitCounts;
}

/** The fields of an iteration snapshot the readout reads. */
interface LimitsSnapshot {
  subsets: readonly {
    subsetIdx: number;
    trustworthy: boolean;
    tauRise: number;
    tauDecay: number;
    beta: number;
    tauRiseFast: number;
    tauDecayFast: number;
    betaFast: number;
  }[];
}

/**
 * The readout of the kernel (`tauRise`, `tauDecay`) a run ships, with the trusted subset fits
 * of the last `window` iterations of `history` that hold subset fits. A subset's frame rate is
 * its session's (`rects[subsetIdx].session` into `sessionFs`). null when the kernel is not
 * finite and positive.
 */
export function kernelLimits(
  tauRise: number,
  tauDecay: number,
  history: readonly LimitsSnapshot[],
  rects: readonly { session: number }[],
  sessionFs: readonly number[],
  window: number,
): KernelLimits | null {
  if (!(tauRise > 0 && tauDecay > 0) || !Number.isFinite(tauRise + tauDecay)) return null;
  if (sessionFs.length === 0) return null;
  const floor = Math.max(...sessionFs.map(riseFloor));
  const counts: SubsetLimitCounts = {
    fits: 0,
    rise_at_floor: 0,
    ratio_at_bound: 0,
    fast_fits: 0,
    fast_at_gate: 0,
    fast_rise_at_ceiling: 0,
    fast_decay_at_ceiling: 0,
    fast_at_limit: 0,
  };
  const shares: number[] = [];
  const fitted = history.filter((h) => h.subsets.length > 0).slice(-Math.max(1, window));
  for (const h of fitted)
    for (const f of h.subsets) {
      const rect = rects[f.subsetIdx];
      if (!f.trustworthy || !rect) continue;
      const fs = sessionFs[rect.session];
      if (!(fs > 0)) continue;
      const dt = 1 / fs;
      counts.fits++;
      if (f.tauRise <= riseFloor(fs) * LIMIT_MARGIN) counts.rise_at_floor++;
      if (f.tauDecay / f.tauRise <= RATIO_BOUND * LIMIT_MARGIN) counts.ratio_at_bound++;
      const hasFast = f.tauRiseFast > 0 && f.tauDecayFast > f.tauRiseFast && f.betaFast > 0;
      if (!hasFast) continue;
      counts.fast_fits++;
      const gate = f.betaFast * LIMIT_MARGIN >= f.beta;
      const riseCeil = Math.min(FAST_RISE_CEIL_FRAMES * dt, 0.99 * f.tauDecayFast);
      const decayCeil = Math.min(FAST_DECAY_CEIL_FRAMES * dt, FAST_DECAY_REL_CAP * f.tauDecay);
      const riseAt = f.tauRiseFast * LIMIT_MARGIN >= riseCeil;
      const decayAt = f.tauDecayFast * LIMIT_MARGIN >= decayCeil;
      if (gate) counts.fast_at_gate++;
      if (riseAt) counts.fast_rise_at_ceiling++;
      if (decayAt) counts.fast_decay_at_ceiling++;
      if (gate || riseAt || decayAt) counts.fast_at_limit++;
      // Area of beta (exp(-t/td) - exp(-t/tr)) over t >= 0 is beta (td - tr).
      const slowArea = f.beta * (f.tauDecay - f.tauRise);
      const fastArea = f.betaFast * (f.tauDecayFast - f.tauRiseFast);
      if (slowArea + fastArea > 0) shares.push(fastArea / (slowArea + fastArea));
    }
  const riseAtFloor = tauRise <= floor * LIMIT_MARGIN;
  const ratioAtBound = tauDecay / tauRise <= RATIO_BOUND * LIMIT_MARGIN;
  return {
    rise_floor: floor,
    rise_over_floor: tauRise / floor,
    decay_over_rise: tauDecay / tauRise,
    ratio_bound: RATIO_BOUND,
    margin: LIMIT_MARGIN,
    rise_at_floor: riseAtFloor,
    ratio_at_bound: ratioAtBound,
    fast_at_limit: counts.fast_fits > 0 && counts.fast_at_limit * 2 > counts.fast_fits,
    fast_area_share: shares.length > 0 ? median(shares) : null,
    rise_not_resolved: riseAtFloor || ratioAtBound,
    subsets: counts,
  };
}

/** A badge of the readout: its label and the plain-words explanation for its tooltip. */
export interface LimitNote {
  label: string;
  title: string;
}

/**
 * The badges of a readout: `rise` when the shipped kernel rests on a slow limit, `fast` when
 * most fast components of the window sit on a fast limit; null where nothing is on a limit.
 */
export function limitNotes(l: KernelLimits): { rise: LimitNote | null; fast: LimitNote | null } {
  const ms = (s: number) => (s * 1000).toFixed(1);
  const why: string[] = [];
  if (l.rise_at_floor)
    why.push(
      `τ_r sits on the fit's floor of ${ms(l.rise_floor)} ms (one frame, or 5 ms if longer): ` +
        'the rise is at or below what this frame rate can show, so τ_r is the floor, not a measurement.',
    );
  if (l.ratio_at_bound)
    why.push(
      `τ_d is only ${l.decay_over_rise.toFixed(2)} × τ_r, at the fit's limit (${l.ratio_bound.toFixed(2)} ×): ` +
        'the fit could not tell the rise from the decay.',
    );
  const rise: LimitNote | null =
    why.length > 0
      ? {
          label: 'Rise not resolved',
          title:
            why.join(' ') +
            ' The time to peak and the timing of the counts are less certain than the numbers suggest. ' +
            'Higher signal to noise or a higher frame rate can resolve the rise. This check changes no result.',
        }
      : null;
  const s = l.subsets;
  const which = [
    s.fast_at_gate > 0
      ? `its size equal to the slow part's, the most it may have (${s.fast_at_gate})`
      : '',
    s.fast_rise_at_ceiling > 0 ? `its rise ceiling (${s.fast_rise_at_ceiling})` : '',
    s.fast_decay_at_ceiling > 0 ? `its decay ceiling (${s.fast_decay_at_ceiling})` : '',
  ].filter((x) => x !== '');
  const share =
    l.fast_area_share !== null ? `${(l.fast_area_share * 100).toFixed(0)} %` : 'an unknown share';
  const fast: LimitNote | null = l.fast_at_limit
    ? {
        label: 'Fast part at limit',
        title:
          `In ${s.fast_at_limit} of ${s.fast_fits} subset fits of the last iterations, the fast part of the kernel ` +
          '(which absorbs noise on the rising edge and is never used to solve) sits on a limit of the fit: ' +
          `${which.join('; ')}. It holds ${share} of the fitted kernel's area. ` +
          'When it is large and held at a limit, it shapes the rise of the kernel shown. This check changes no result.',
      }
    : null;
  return { rise, fast };
}
