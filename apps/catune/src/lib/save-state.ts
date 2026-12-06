// Whether CaTune's result, the tuned parameters, is kept anywhere: leaving the page asks first
// while it is not (see useLeaveGuard in @calab/ui).

import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { parsedData } from './data-store.ts';
import { filterEnabled, fwhm, lambda, tPeak } from './viz-store.ts';

/** The parameters an export carries, as one comparable key. */
const paramsKey = (): string => JSON.stringify([tPeak(), fwhm(), lambda(), filterEnabled()]);

/** The key of the parameters last kept (exported, sent to the bridge or submitted); null: no data. */
const [keptKey, setKeptKey] = createSignal<string | null>(null);

createRoot(() => {
  // New data starts with nothing to lose: the parameters it opens with count as kept. Going back
  // to the import start keeps the same data, so it keeps any unsaved tuning too.
  createEffect(on(parsedData, (data) => setKeptKey(data ? untrack(paramsKey) : null)));
});

/** Record that the current parameters were exported, sent to the bridge or submitted. */
export function markParamsKept(): void {
  setKeptKey(paramsKey());
}

/** True while data is loaded and the parameters changed since they were last kept. */
export function paramsUnsaved(): boolean {
  const kept = keptKey();
  return kept !== null && paramsKey() !== kept;
}
