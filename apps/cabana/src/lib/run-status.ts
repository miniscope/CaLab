/**
 * Whether a run still matches the settings and inputs in force ("Current") or "Needs rerun", with
 * the reason. Pure rules: no I/O, no signals.
 */
import { getAt, schemaFields, type ParamSchema } from '@calab/core';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';

/** Where a run stands against what a new run would use now. */
export type RunStatus =
  { kind: 'current' } | { kind: 'needs-rerun'; reason: string } | { kind: 'quick-look' };

/** Settings that never make a run need a rerun: how a quick look is run is not part of a run. */
const IGNORED = new Set(['/null/quick_look_shuffles']);

/** A choice made outside the settings (the states or events of the run), as the record keeps it. */
export interface RunChoice {
  /** What the reason names: `States`, `Events`. */
  label: string;
  ran: unknown;
  now: unknown;
}

/** What the rule reads about one run. */
export interface RunStatusInput {
  /** The full params the run used (`config.resolved` of its run file). */
  ran: Record<string, unknown>;
  /** The params in force now. */
  now: Record<string, unknown>;
  /** JSON pointers (blocks or single fields) the analysis reads. */
  deps: readonly string[];
  quickLook?: boolean;
  /** Choices outside the settings that the run depends on. */
  choices?: readonly RunChoice[];
  /** True when an input the run read was replaced since (`staleLinks` of `@calab/project`). */
  inputsReplaced?: boolean;
}

const under = (pointer: string, deps: readonly string[]): boolean =>
  deps.some((d) => pointer === d || pointer.startsWith(`${d}/`));

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The titles of the settings below `deps` whose value differs between `ran` and `now`, in schema
 * order. A setting the run's params do not hold (a run made before the setting existed) is not
 * compared.
 */
export function changedSettings(
  ran: Record<string, unknown>,
  now: Record<string, unknown>,
  deps: readonly string[],
  schema: ParamSchema = CABANA_PARAMS_SCHEMA,
): string[] {
  const out: string[] = [];
  for (const f of schemaFields(schema)) {
    if (IGNORED.has(f.pointer) || !under(f.pointer, deps)) continue;
    const a = getAt(ran, f.pointer);
    if (a === undefined) continue;
    if (!same(a, getAt(now, f.pointer))) out.push(f.title);
  }
  return out;
}

/** "Bin size changed", "Bin size and Smoothing width changed", "Bin size and 3 more changed". */
function changedText(names: string[]): string {
  if (names.length === 1) return `${names[0]} changed`;
  if (names.length === 2) return `${names[0]} and ${names[1]} changed`;
  return `${names[0]} and ${names.length - 1} more changed`;
}

/**
 * The run's status. A quick look is never current. Otherwise the run needs a rerun when an input
 * it read was replaced, when a choice it ran with differs, or when a setting it reads differs.
 */
export function runStatus(r: RunStatusInput): RunStatus {
  if (r.quickLook) return { kind: 'quick-look' };
  if (r.inputsReplaced) return { kind: 'needs-rerun', reason: 'An input was replaced' };
  const names = [
    ...(r.choices ?? []).filter((c) => !same(c.ran, c.now)).map((c) => c.label),
    ...changedSettings(r.ran, r.now, r.deps),
  ];
  return names.length === 0
    ? { kind: 'current' }
    : { kind: 'needs-rerun', reason: changedText(names) };
}

/** The status as the chip says it. */
export function statusText(s: RunStatus): string {
  return s.kind === 'current'
    ? 'Current'
    : s.kind === 'quick-look'
      ? 'Quick look'
      : `Needs rerun: ${s.reason}`;
}
