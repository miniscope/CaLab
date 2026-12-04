// Leaving CaDecon's dashboard: back to the import start or to new data. Both drop the run, so
// both ask first while it is running or its results are not kept (`useLeaveGuard` in App).

import { confirmLeave } from '@calab/ui';
import { importStore } from './data-store.ts';
import { resetRun } from './iteration-manager.ts';
import { projectSource } from './project-store.ts';

/**
 * Back to the import start; the run and its results are cleared. A file, demo or bridge load is
 * kept (the import opens at its dimension step). Traces loaded from a project go back to the
 * first step, where the project stays open in the project panel: their shape and rate come from
 * the project's sessions, so they are not asked again.
 */
export function backToStart(): void {
  if (!confirmLeave()) return;
  resetRun();
  if (projectSource()) importStore.resetImport();
  else importStore.backToStart();
}

/** Clear the run and the loaded data, for other data. */
export function changeData(): void {
  if (!confirmLeave()) return;
  resetRun();
  importStore.resetImport();
}
