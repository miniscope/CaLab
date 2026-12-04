/**
 * Leave guards: one place that knows whether leaving the current screen or the page loses work.
 *
 * An app registers what it has to lose with {@link useLeaveGuard}: work that is running (`busy`)
 * and results nobody has saved or exported yet (`unsaved`). While either holds, closing or
 * reloading the tab asks first (`beforeunload`), and the in-app controls that leave the screen
 * (Back to CaLab, the app name) ask with {@link confirmLeave}. Running work outranks unsaved
 * results, so the message names the bigger loss. Nothing asks while nothing is at stake.
 */
import { onCleanup } from 'solid-js';

/** The question while work is running. */
export const BUSY_MESSAGE = 'A run is in progress. Leave and lose it?';
/** The question while finished results are not saved or exported. */
export const UNSAVED_MESSAGE = "You have results that haven't been saved. Leave and lose them?";

/** What an app would lose by leaving; both checks are read when someone tries to leave. */
export interface LeaveGuard {
  /** True while work is running that leaving stops. */
  busy?: () => boolean;
  /** True while finished results exist that are not saved or exported. */
  unsaved?: () => boolean;
  /** Replaces {@link BUSY_MESSAGE}, to name the work (e.g. an upload). */
  busyMessage?: string;
  /** Replaces {@link UNSAVED_MESSAGE}, to name the results. */
  unsavedMessage?: string;
}

const guards = new Set<LeaveGuard>();
/** Set once the user confirmed leaving the page, so the tab's own prompt does not ask again. */
let leaving = false;

/**
 * The question to ask before leaving, or null when leaving loses nothing. `only` limits the
 * check to one guard, for a step that keeps some of the state (e.g. back to a project page that
 * keeps imported files but drops the shown runs); without it every registered guard counts.
 */
export function leaveMessage(only?: LeaveGuard): string | null {
  const list = only ? [only] : [...guards];
  for (const g of list) if (g.busy?.()) return g.busyMessage ?? BUSY_MESSAGE;
  for (const g of list) if (g.unsaved?.()) return g.unsavedMessage ?? UNSAVED_MESSAGE;
  return null;
}

/** True when the screen may be left: nothing is at stake (see `leaveMessage`), or the user said yes. */
export function confirmLeave(only?: LeaveGuard): boolean {
  const message = leaveMessage(only);
  return message === null || window.confirm(message);
}

/** Leave the page for `href` once {@link confirmLeave} agrees; the tab's prompt is not shown too. */
export function leaveTo(href: string): void {
  if (!confirmLeave()) return;
  leaving = true;
  window.location.assign(href);
}

function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (leaving || leaveMessage() === null) return;
  e.preventDefault();
  // Older browsers prompt only when returnValue is set; the text itself is never shown.
  e.returnValue = '';
}

// A page restored from the back/forward cache is open again: guard it again.
if (typeof window !== 'undefined') window.addEventListener('pageshow', () => (leaving = false));

/**
 * Register `guard` for the life of the calling owner (a component or root): while it reports
 * running work or unsaved results, leaving the page or screen asks first.
 */
export function useLeaveGuard(guard: LeaveGuard): void {
  if (typeof window === 'undefined') return;
  if (guards.size === 0) window.addEventListener('beforeunload', onBeforeUnload);
  guards.add(guard);
  onCleanup(() => {
    guards.delete(guard);
    if (guards.size === 0) window.removeEventListener('beforeunload', onBeforeUnload);
  });
}
