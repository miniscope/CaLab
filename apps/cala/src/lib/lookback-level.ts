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
 * Standard's rate is the default chosen in tools/cala-eval/results/2026-12-09-lookback-on-factors.md.
 */
import { schemaDefaults } from '../params/schema.ts';

/** The levels, in the order the picker shows them, with their `lookback.rate`. */
export const LOOKBACK_LEVELS = {
  off: {
    label: 'Off',
    rate: 0,
    help: "No look-back during Discover: a cell's footprint is built only from the frames after its birth, until the Final settle.",
  },
  light: {
    label: 'Light',
    rate: 0.5,
    help: "Half Standard's re-reading: about 20 s less Discover per 8 minutes of recording, with the same cells and accuracy.",
  },
  standard: {
    label: 'Standard',
    rate: 1,
    help: "When a cell is born, re-reads its past frames and its neighbours', one past frame per new frame (default).",
  },
  thorough: {
    label: 'Thorough',
    rate: 2,
    help: "Twice Standard's re-reading: about 5–12 % more Discover time; late-born cells get most of their past frames (about 90 % against 70–80 %) and slightly wider footprints.",
  },
} as const;

/** A key of `LOOKBACK_LEVELS`. */
export type LookbackLevel = keyof typeof LOOKBACK_LEVELS;

/** A level, or `custom`: a rate no level has, or `lookback.enabled` off. */
export type LookbackLevelOrCustom = LookbackLevel | 'custom';

/** The level used when none is chosen: the params' defaults. */
export const LOOKBACK_LEVEL_DEFAULT: LookbackLevel = 'standard';

/** The params' default look-back rate (Standard's). */
export const LOOKBACK_RATE_DEFAULT: number = schemaDefaults().lookback.rate;

/** A valid level from a setting or a run record; anything else is the default. */
export function lookbackLevel(v: unknown): LookbackLevel {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(LOOKBACK_LEVELS, v)
    ? (v as LookbackLevel)
    : LOOKBACK_LEVEL_DEFAULT;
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
