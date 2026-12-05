/** Whether the current result has been exported by hand (so leaving the run can warn when it has not). */
import { createSignal } from 'solid-js';

const [exported, setExported] = createSignal(false);

export const resultExported = exported;
export const markResultExported = (): void => void setExported(true);
export const clearResultExported = (): void => void setExported(false);

const [exporting, setExporting] = createSignal(false);

/** True while an export is being written (leaving would cut it short). */
export const exportInProgress = exporting;
/** Mark an export as started (`true`) or ended, written or not (`false`). */
export const setExportInProgress = (on: boolean): void => void setExporting(on);

/**
 * True while a run's result could be lost on leaving: the run started (from its first Discover
 * frame, so before Extract too) and its result is neither exported nor written into the project.
 */
export function resultAtRisk(o: {
  started: boolean;
  exported: boolean;
  /** Its run wrote the result into the run folder (or its zip). */
  written: boolean;
}): boolean {
  return o.started && !o.exported && !o.written;
}
