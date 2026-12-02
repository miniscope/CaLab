/**
 * The Position Preprocess pop-up's preview: which stretch of the session to show, and the params
 * a draft of settings gives. Pure functions.
 */
import { setAt } from '@calab/core';
import { lowerBound } from './timeline-model.ts';

/**
 * The frames `[i0, i1)` of the `lenS`-second window with the most untracked frames
 * (`tracked[i] === 0`), searched at window starts one frame apart. The first such window wins a tie;
 * a session shorter than `lenS` gives all of it.
 */
export function worstWindow(
  tracked: ArrayLike<number>,
  frameTimes: ArrayLike<number>,
  lenS: number,
): [number, number] {
  const n = frameTimes.length;
  if (n === 0) return [0, 0];
  if (frameTimes[n - 1] - frameTimes[0] <= lenS) return [0, n];
  let best = 0;
  let bestLost = -1;
  let lost = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const end = frameTimes[i] + lenS;
    while (j < n && frameTimes[j] < end) {
      if (!tracked[j]) lost++;
      j++;
    }
    if (j === n && frameTimes[n - 1] < end && i > 0) break;
    if (lost > bestLost) {
      bestLost = lost;
      best = i;
    }
    if (!tracked[i]) lost--;
  }
  const t0 = frameTimes[best];
  return [best, lowerBound(frameTimes, t0 + lenS)];
}

/** `base` params with every draft value set at its pointer. */
export function withDraft<T extends object>(base: T, draft: ReadonlyMap<string, unknown>): T {
  let out = base as unknown as Record<string, unknown>;
  for (const [p, v] of draft) out = setAt(out, p, v);
  return out as unknown as T;
}
