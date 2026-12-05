/**
 * Leave guards: one place that knows whether leaving the current screen or the page could lose
 * something.
 *
 * An app registers a check with {@link useLeaveGuard} that is true while anything could be lost:
 * work in progress, finished results not saved or exported, an export being written. While any
 * registered check holds, closing or reloading the tab asks first (`beforeunload`), and the
 * in-app controls that leave a screen (Back to CaLab, the app name) ask with {@link confirmLeave},
 * always with {@link LEAVE_MESSAGE}. Nothing asks while nothing is at risk.
 */
import { onCleanup } from 'solid-js';

/** The one question every leave asks. */
export const LEAVE_MESSAGE =
  'Leave this page? Unsaved results and any work in progress will be lost.';

/** A check that is true while leaving could lose something. */
export type AtRisk = () => boolean;

const guards = new Set<AtRisk>();
/** Set once the user confirmed leaving the page, so the tab's own prompt does not ask again. */
let leaving = false;

/**
 * True while leaving could lose something. `only` limits the check to one guard, for a step that
 * keeps part of the state (e.g. back to a project page that keeps imported files but drops the
 * shown runs); without it every registered guard counts.
 */
export function atRisk(only?: AtRisk): boolean {
  if (only) return only();
  for (const g of guards) if (g()) return true;
  return false;
}

/** True when the screen may be left: nothing is at risk (see {@link atRisk}), or the user said yes. */
export function confirmLeave(only?: AtRisk): boolean {
  return !atRisk(only) || window.confirm(LEAVE_MESSAGE);
}

/** Leave the page for `href` once {@link confirmLeave} agrees; the tab's prompt is not shown too. */
export function leaveTo(href: string): void {
  if (!confirmLeave()) return;
  leaving = true;
  window.location.assign(href);
}

function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (leaving || !atRisk()) return;
  e.preventDefault();
  // Older browsers prompt only when returnValue is set; the text itself is never shown.
  e.returnValue = '';
}

// A page restored from the back/forward cache is open again: guard it again.
if (typeof window !== 'undefined') window.addEventListener('pageshow', () => (leaving = false));

/**
 * Register `check` for the life of the calling owner (a component or root): while it is true,
 * leaving the page or screen asks first.
 */
export function useLeaveGuard(check: AtRisk): void {
  if (typeof window === 'undefined') return;
  if (guards.size === 0) window.addEventListener('beforeunload', onBeforeUnload);
  guards.add(check);
  onCleanup(() => {
    guards.delete(check);
    if (guards.size === 0) window.removeEventListener('beforeunload', onBeforeUnload);
  });
}
