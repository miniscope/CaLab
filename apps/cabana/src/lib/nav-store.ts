/**
 * Which page of the sidebar is on screen. The Project row is always open once a project is; the
 * four steps act on the selected session and are closed without one (`project-store.selected`).
 */
import { createSignal } from 'solid-js';
import type { Step } from './readiness.ts';

const [step, setStep] = createSignal<Step>('project');

export { step };

/** Show `s`. A step other than Project needs a selected session; the caller checks. */
export function goTo(s: Step): void {
  setStep(s);
}
