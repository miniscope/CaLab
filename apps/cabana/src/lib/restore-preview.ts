/**
 * "Restore original data" and "Reset to defaults" in the correction pop-ups. Ticking either one
 * only previews: the pop-up shows the original data (or the project's defaults) in place of its
 * draft, and nothing is written until Apply. Pure functions over the saved choices and the draft.
 */
import { getAt, layerEntries, type ParamSchema } from '@calab/core';
import type { JumpChoice } from './position-jumps.ts';

/** The jump choices as the pop-up shows them: the draft, or the original (no choice) when restoring. */
export function shownChoice(
  restoring: boolean,
  draft: ReadonlyMap<number, JumpChoice | undefined>,
  saved: readonly (JumpChoice | undefined)[],
  i: number,
): JumpChoice | undefined {
  if (restoring) return undefined;
  return draft.has(i) ? draft.get(i) : saved[i];
}

/** The changes that restoring the original data makes: every jump with a saved choice loses it. */
export function restoreChanges(
  saved: readonly (JumpChoice | undefined)[],
): Map<number, JumpChoice | undefined> {
  const out = new Map<number, JumpChoice | undefined>();
  saved.forEach((c, i) => {
    if (c !== undefined) out.set(i, undefined);
  });
  return out;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The settings under `prefixes` that differ between `now` and `defaults` (both full params),
 * as pointer to the default's value: the draft that "Reset to defaults" previews.
 */
export function resetDraft(
  now: unknown,
  defaults: unknown,
  prefixes: readonly string[],
  schema: ParamSchema,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [pointer, value] of layerEntries(schema, defaults)) {
    if (!prefixes.some((p) => pointer === p || pointer.startsWith(`${p}/`))) continue;
    if (!same(getAt(now, pointer), value)) out.set(pointer, value);
  }
  return out;
}
