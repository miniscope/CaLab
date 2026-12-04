// Leaving CaDecon's dashboard: back to the import start or to new data. Both drop the run, so
// both ask first while it is running or its results are not kept (`useLeaveGuard` in App).

import { confirmLeave } from '@calab/ui';
import { importStore } from './data-store.ts';
import { resetRun } from './iteration-manager.ts';

/** Back to the import start with the loaded data kept; the run and its results are cleared. */
export function backToStart(): void {
  if (!confirmLeave()) return;
  resetRun();
  importStore.backToStart();
}

/** Clear the run and the loaded data, for other data. */
export function changeData(): void {
  if (!confirmLeave()) return;
  resetRun();
  importStore.resetImport();
}
