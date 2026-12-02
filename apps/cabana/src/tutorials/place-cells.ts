// The first CaBaNA tutorial: an open-field session to place cells. Pure data (no driver.js).
import type { Tutorial } from '@calab/tutorials';

/** Actions the tutorial waits for (`notifyIfWaiting` in `tutorial-actions.ts`). */
export const ACTION_OPEN_SESSION = 'open-session';
export const ACTION_OPEN_PLACE_TAB = 'open-place-tab';
export const ACTION_RUN_FINISHED = 'place-run-finished';

export const placeCellsTutorial: Tutorial = {
  id: 'place-cells',
  title: 'Open field to place cells',
  description:
    'Check an open-field session, run the place-cell analysis and read its results: maps, p-values and the run record.',
  level: 'beginner',
  prerequisites: [],
  estimatedMinutes: 5,
  requiresData: false,
  steps: [
    {
      title: 'Place cells in an open field',
      description:
        'A place cell fires mostly where the animal is in the arena. CaBaNA tests every cell against shuffles of its own activity (shifted in time against the behaviour), so a cell is called only when its spatial information and the stability of its map beat chance. Open an animal folder made by cala to follow along.',
    },
    {
      element: '[data-testid="session-table"]',
      title: 'The sessions',
      description:
        'One row per session, with the neural activity, footprints and behaviour found for it. A session needs activity and an imported behaviour with a position. Open one.',
      side: 'bottom',
      waitForAction: ACTION_OPEN_SESSION,
    },
    {
      element: '[data-testid="step-viz"]',
      title: 'Check the position first',
      description:
        'Data visualization shows the session’s neural activity, arena and behaviour on one time window. The amber pill on its title opens the position checks: lost samples, gaps, jumps and dropped camera frames. A tracker that loses the animal or jumps makes maps that are not the animal’s.',
      side: 'bottom',
    },
    {
      element: '[data-testid="step-analysis"]',
      title: 'Place cells',
      description: 'Step 3, Analysis, holds the analyses; Place cells is the first. Open it.',
      side: 'bottom',
      waitForAction: ACTION_OPEN_PLACE_TAB,
    },
    {
      element: '[data-testid="settings-view"]',
      title: 'The settings',
      description:
        'Shuffles set the smallest p-value (1 / (shuffles + 1)). The default rule needs significant information and significant stability, each corrected across cells. Under Advanced: the smallest shift (seconds), the occupancy a bin needs and how the two stability halves are cut. Every value shows where it comes from and can be reset.',
      side: 'bottom',
    },
    {
      element: '[data-testid="place-run-start"]',
      title: 'Run',
      description:
        'The analysis runs in a worker with progress and a Cancel button. Click Run and wait for the results.',
      side: 'right',
      waitForAction: ACTION_RUN_FINISHED,
    },
    {
      element: '[data-testid="place-overview"]',
      title: 'The population',
      description:
        'Counts of place cells and each cell’s information against its stability. Large dots are place cells; click a dot to open that cell.',
      side: 'top',
    },
    {
      element: '[data-testid="place-gallery"]',
      title: 'Rate maps',
      description:
        'Each map is the cell’s activity per second in each bin. The colour scale is stated above the maps: each map to its own peak, or one fixed range for all.',
      side: 'top',
    },
    {
      element: '[data-testid="place-details"]',
      title: 'The run record',
      description:
        'The seed, the number of shuffles, the hash of the null plan and the count of negative samples read as 0 are kept with the run. The same data, settings and seed give the same p-values in the browser and in Python (calab.cabana).',
      side: 'top',
    },
    {
      element: '[data-testid="place-export"]',
      title: 'Export',
      description:
        'Download the cells as CSV, the place fields, or the results file. Save run into the project writes it as a run of the animal folder, where Python and later analyses find it.',
      side: 'bottom',
    },
    {
      element: '[data-testid="tab-auroc"]',
      title: 'Beyond place cells: auROC',
      description:
        'The auROC tab asks, for each cell, how well its activity separates one behaviour state from the rest (or from another state): choose the states from an epoch set or a label column, run, and read the cells called higher or lower in a state. When the states differ in speed the tab warns and offers the same comparison within speed bands. Sessions shorter than ten minutes carry a warning: corrected calls are unreliable there.',
      side: 'bottom',
    },
    {
      element: '[data-testid="tab-peth"]',
      title: 'Beyond place cells: PETH',
      description:
        'The PETH tab aligns every cell to events (markers, epoch or label onsets and offsets) and tests each cell’s response against shifted copies of its own activity. It shows the sorted population, each cell’s curve with the null band and the simultaneous threshold, its latency and the events dropped; strictly periodic events and a baseline set apart from the response are flagged.',
      side: 'bottom',
    },
  ],
};
