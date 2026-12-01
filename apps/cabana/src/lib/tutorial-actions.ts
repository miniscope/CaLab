/**
 * Tells the running tutorial that the user did what its current step waits for. A tutorial step
 * advances only on its own action; any other call does nothing.
 */
import { activeTutorial, currentStepIndex, notifyTutorialAction } from '@calab/tutorials';

/** Advance the tutorial when its current step waits for `action`. */
export function notifyIfWaiting(action: string): void {
  const t = activeTutorial();
  if (t?.steps[currentStepIndex()]?.waitForAction === action) notifyTutorialAction();
}
