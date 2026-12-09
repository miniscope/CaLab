/**
 * Look-back levels: how much Discover's need-driven look-back re-reads, as a few named choices
 * of `lookback.rate` (look-back frames per Discover frame). Every level keeps `lookback.enabled`
 * on, so Discover's slow-loop options and the Final settle are the same at every level; Off is
 * rate 0, which only stops Discover's look-back reads. `lookback.enabled` off (a config file, or
 * `?lookback=0`) is no level: no look-back and no Final settle.
 * The level is not a params field: a config file, a project layer or a run's params carry the two
 * fields, and the level is read back from them (`lookbackLevelOf`). A rate that matches no level,
 * or `lookback.enabled` off, runs as given and reads as `custom`.
 *
 * With no rate set (by the picker, a config file, a project or session layer, or a run record
 * applied), the level is the source kind's default (`lookbackLevelDefault`): Off for a recording,
 * whose Final settle does the same work, and Standard for a live stream, whose footprints are
 * used before the stream ends. See tools/cala-eval/results/2026-12-09-lookback-on-off.md.
 * Standard's rate is the one chosen in tools/cala-eval/results/2026-12-09-lookback-on-factors.md;
 * the schema's `lookback.rate` default is Standard's (the engine's, which `qc_eval` runs with).
 */

/** The levels, in the order the picker shows them, with their `lookback.rate`. */
export const LOOKBACK_LEVELS = {
  off: {
    label: 'Off',
    rate: 0,
    help: 'No look-back during Discover. Default for recordings: the Final settle does the same work there.',
  },
  light: {
    label: 'Light',
    rate: 0.5,
    help: "Half Standard's re-reading, at about half its extra Discover time; final results as Standard's, footprints during Discover slightly less sharp.",
  },
  standard: {
    label: 'Standard',
    rate: 1,
    help: 'Default for live streams: re-reads past frames for each new cell, giving sharper footprints and cleaner separation of neighbours before the stream ends; about 10 % more Discover time.',
  },
  thorough: {
    label: 'Thorough',
    rate: 2,
    help: "Twice Standard's re-reading, at about twice its extra Discover time; final results as Standard's, footprints during Discover slightly sharper.",
  },
} as const;

/** A key of `LOOKBACK_LEVELS`. */
export type LookbackLevel = keyof typeof LOOKBACK_LEVELS;

/** A level, or `custom`: a rate no level has, or `lookback.enabled` off. */
export type LookbackLevelOrCustom = LookbackLevel | 'custom';

/** The level a recording (`stream` false) or a live stream (`stream` true) runs with when none is set. */
export function lookbackLevelDefault(stream: boolean): LookbackLevel {
  return stream ? 'standard' : 'off';
}

/** A level from a setting or a run record (null: not a level). */
export function lookbackLevel(v: unknown): LookbackLevel | null {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(LOOKBACK_LEVELS, v)
    ? (v as LookbackLevel)
    : null;
}

/** The level `lookback.enabled` and `lookback.rate` make (`custom`: off, or a rate no level has). */
export function lookbackLevelOf(enabled: boolean, rate: number): LookbackLevelOrCustom {
  if (!enabled) return 'custom';
  for (const [k, l] of Object.entries(LOOKBACK_LEVELS))
    if (l.rate === rate) return k as LookbackLevel;
  return 'custom';
}

/** The params a level sets: look-back on, at the level's rate. */
export function lookbackLevelParams(level: LookbackLevel): { enabled: true; rate: number } {
  return { enabled: true, rate: LOOKBACK_LEVELS[level].rate };
}

/**
 * A level's or `custom`'s name for the UI: `custom` names its rate, or says look-back and the
 * Final settle are off (`enabled` false).
 */
export function lookbackLevelLabel(
  level: LookbackLevelOrCustom,
  rate: number,
  enabled = true,
): string {
  if (level !== 'custom') return LOOKBACK_LEVELS[level].label;
  return enabled ? `Custom (${rate}×)` : 'Disabled (no Final settle)';
}
