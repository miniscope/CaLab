/**
 * "Run selected": the chosen analyses one after another, in the order of the Analysis page. The
 * analyses share one worker, so they never run at once; Cancel stops the running one and the rest.
 */
import { createSignal } from 'solid-js';
import type { RunState } from './run-slot.ts';

/** One analysis of a batch. */
export interface BatchStep {
  id: string;
  start: () => Promise<void>;
  /** The analysis's run state, read after `start` settles. */
  state: () => RunState;
}

/** How a batch ended: the analyses that finished, and whether Cancel or a failure stopped it. */
export interface BatchOutcome {
  finished: string[];
  stoppedAt: string | null;
}

/**
 * Run `steps` in order. Before each one, `cancelled()` is read: once true, the rest are skipped.
 * A step that ends cancelled stops the batch; one that fails is reported in its own card and the
 * batch goes on with the next.
 */
export async function runBatch(
  steps: readonly BatchStep[],
  cancelled: () => boolean,
  onStep?: (id: string) => void,
): Promise<BatchOutcome> {
  const finished: string[] = [];
  for (const s of steps) {
    if (cancelled()) return { finished, stoppedAt: s.id };
    onStep?.(s.id);
    await s.start();
    const st = s.state().state;
    if (st === 'cancelled' || cancelled()) return { finished, stoppedAt: s.id };
    if (st === 'idle') finished.push(s.id);
  }
  return { finished, stoppedAt: null };
}

const [batchAt, setBatchAt] = createSignal<string | null>(null);
let cancelFlag = false;

/** The analysis the running batch is on, or null when no batch runs. */
export { batchAt };

/** Run `steps` as a batch ({@link runBatch}). Does nothing while a batch runs. */
export async function startBatch(steps: readonly BatchStep[]): Promise<BatchOutcome | null> {
  if (batchAt() !== null || steps.length === 0) return null;
  cancelFlag = false;
  try {
    return await runBatch(steps, () => cancelFlag, setBatchAt);
  } finally {
    setBatchAt(null);
  }
}

/** Stop the batch: `cancelRunning` stops the analysis in the worker, and no other one starts. */
export function cancelBatch(cancelRunning: () => void): void {
  if (batchAt() === null) return;
  cancelFlag = true;
  cancelRunning();
}
