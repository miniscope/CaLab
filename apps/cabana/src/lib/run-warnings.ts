/**
 * The sentences of the warnings the auROC and PETH workspaces show and record. The same text is
 * written by `calab.cabana` (`analyze_auroc_session`, `analyze_peth_session`) so an app run and a
 * headless run of the same session read alike.
 */
import type { AurocResults } from './auroc-results.ts';
import type { PethResults } from './peth-results.ts';

const SHIFT_NOTE = 'tools/cabana-eval/results/2026-12-01-shift-null-bursts.md';

/** The speed-confound warning of one comparison. */
export const speedConfoundWarning = (name: string, ks: number): string =>
  `${name}: the two groups' speeds differ (KS distance ${ks.toFixed(2)}); a cell that follows speed can look selective. Compare within speed bands; the speed-matched null is the other control.`;

/** The warning for a session shorter than `inference.short_session_s`. */
export const shortSessionWarning = (durationS: number, limitS: number): string =>
  `The session is ${durationS.toFixed(0)} s, shorter than ${limitS.toFixed(0)} s: in short sessions the shift test calls slightly more untuned cells significant than the significance level (see ${SHIFT_NOTE}).`;

/** The warning for strictly periodic events. */
export const periodicWarning = (periodS: number): string =>
  `The time markers are strictly periodic (every ${periodS.toFixed(2)} s): shifts near multiples of the period realign time markers with responses, so the corrected call loses power.`;

/**
 * The warning for a baseline window set apart from the response window. The default baseline has
 * a 1 s gap on purpose, so the warning shows on default runs too: it says what the gap costs.
 */
export const baselineGapWarning = (gapS: number): string =>
  `The baseline window ends ${gapS.toFixed(1)} s before the response window starts. The gap keeps anticipatory activity out of the baseline, but a drift faster than about 10 s can then look like a response (false positives up to 0.16 in tools/cabana-eval/results/2026-12-01-peth.md); a baseline that ends at onset avoids this.`;

/** The note that speed bands on calcium need a time bin (live only: the record cannot know the activity is calcium). */
export const CALCIUM_BANDS_NOTE =
  'Speed bands on calcium traces need a time bin of 2 to 4 s (Time bin, under Advanced): calcium lags speed, so without a bin the bands do not remove the confound.';

/** The warning for auROC on a fluorescence trace: the value also tracks signal-to-noise. */
export const TRACE_AUROC_WARNING =
  'auROC from fluorescence traces mixes selectivity with signal-to-noise, which falls when activity falls: a group with lower activity looks less selective with the same tuning. Compare groups (animals, conditions) on deconvolved events where possible.';

/** Whether a run record's `activity_source` is deconvolved events (see `activitySourceOf`). */
export const isEventSource = (source: string): boolean =>
  source === 'cadecon' || source.endsWith(':events');

/** The warnings of an auROC run, in the order they are recorded. */
export function aurocWarnings(
  r: AurocResults,
  durationS: number,
  shortLimitS: number,
  activitySource: string,
): string[] {
  const out: string[] = [];
  if (!isEventSource(activitySource)) out.push(TRACE_AUROC_WARNING);
  for (const c of r.comparisons)
    if (c.speedConfoundWarn && c.speedKs !== null)
      out.push(speedConfoundWarning(c.name, c.speedKs));
  if (durationS < shortLimitS) out.push(shortSessionWarning(durationS, shortLimitS));
  return out;
}

/** The warning for a PETH on fluorescence traces: the slow decay carries activity across the onset. */
export const TRACE_PETH_WARNING =
  'On fluorescence traces the slow decay carries activity from before the time marker into the response window, so a cell whose activity rises before it can look responsive. Compare groups (animals, conditions) on deconvolved events where possible.';

/** The warning for a baseline window that ends within 1 s of the time marker. */
export const baselineNearOnsetWarning = (endS: number): string =>
  `The baseline window ends at ${endS.toFixed(1)} s, within 1 s of the time marker: activity that rises before the marker falls in the baseline, so the response can look suppressed. A gap (default −4 to −1 s) avoids this but lets slow drift between baseline and response pass into the difference.`;

/** The warnings of a PETH run, in the order they are recorded. */
export function pethWarnings(
  r: PethResults,
  durationS: number,
  shortLimitS: number,
  activitySource: string,
  baselineEndS: number,
): string[] {
  const out: string[] = [];
  if (!isEventSource(activitySource)) out.push(TRACE_PETH_WARNING);
  if (Number.isFinite(r.periodS)) out.push(periodicWarning(r.periodS));
  if (r.baselineGapS > 0) out.push(baselineGapWarning(r.baselineGapS));
  if (baselineEndS > -1) out.push(baselineNearOnsetWarning(baselineEndS));
  if (durationS < shortLimitS) out.push(shortSessionWarning(durationS, shortLimitS));
  return out;
}
