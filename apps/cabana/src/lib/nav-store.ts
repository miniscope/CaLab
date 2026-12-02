/**
 * Which page of the sidebar is on screen. The Project row is always open once a project is; the
 * four steps act on the selected session and are closed without one (`project-store.selected`).
 * Inside the Analysis step, either the cards or one analysis's results page is shown; the Results
 * window shows one analysis's runs over any page.
 */
import { createSignal } from 'solid-js';
import type { Step } from './readiness.ts';
import type { AnalysisId } from './analyses.ts';
import { notifyIfWaiting } from './tutorial-actions.ts';
import { ACTION_OPEN_PLACE_RESULTS } from '../tutorials/place-cells.ts';

const [step, setStep] = createSignal<Step>('project');
const [analysisView, setAnalysisView] = createSignal<AnalysisId | null>(null);
const [resultsWindow, setResultsWindow] = createSignal<AnalysisId | null>(null);

/** The step on screen; the analysis whose results page the Analysis step shows (null: the cards); the analysis the Results window shows (null: closed). */
export { step, analysisView, resultsWindow };

/** Show `s`. A step other than Project needs a selected session; the caller checks. */
export function goTo(s: Step): void {
  setStep(s);
}

/** Show the results page of analysis `id` in the Analysis step. */
export function openAnalysisResults(id: AnalysisId): void {
  setResultsWindow(null);
  setAnalysisView(id);
  setStep('analysis');
  if (id === 'place') notifyIfWaiting(ACTION_OPEN_PLACE_RESULTS);
}

/** Back from a results page to the analysis cards. */
export function showAnalysisCards(): void {
  setAnalysisView(null);
}

/** Open the Results window on analysis `id` (its shown run). */
export function openResultsWindow(id: AnalysisId): void {
  setResultsWindow(id);
}

/** Close the Results window. */
export function closeResultsWindow(): void {
  setResultsWindow(null);
}
