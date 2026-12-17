// The first CaBaNA tutorial: an open-field session to place cells. Pure data (no driver.js).
import type { Tutorial } from '@calab/tutorials';

/** Actions the tutorial waits for (`notifyIfWaiting` in `tutorial-actions.ts`). */
export const ACTION_OPEN_SESSION = 'open-session';
export const ACTION_OPEN_PLACE_TAB = 'open-place-tab';
export const ACTION_RUN_FINISHED = 'place-run-finished';
export const ACTION_OPEN_PLACE_RESULTS = 'open-place-results';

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
        'A place cell fires mostly where the animal is in the arena. CaBaNA tests every cell against shuffles of its own neural signal (shifted in time against the behavior), so a cell is called only when its spatial information and the stability of its map beat chance. Open an animal folder made by cala, or choose Tuned open field under Try example data on Getting started, to follow along.',
    },
    {
      element: '[data-testid="session-table"]',
      title: 'The sessions',
      description:
        'One row per session, with the neural data, footprints and behavior found for it. A session needs neural data and an imported behavior with a position. Open one.',
      side: 'bottom',
      waitForAction: ACTION_OPEN_SESSION,
    },
    {
      element: '[data-testid="step-viz"]',
      title: 'Check the position first',
      description:
        'Data visualization shows the session’s neural data, arena and behavior on one time window. The amber pill on its title opens the position checks: lost samples, gaps, jumps and dropped camera frames. A tracker that loses the animal or jumps makes maps that are not the animal’s.',
      side: 'bottom',
    },
    {
      element: '[data-testid="step-analysis"]',
      title: 'The analyses',
      description:
        'Step 3, Analysis, has one card per analysis: the inputs it reads, whether it can run, and its last run. Open it.',
      side: 'bottom',
      waitForAction: ACTION_OPEN_PLACE_TAB,
    },
    {
      element: '[data-testid="actions-place"]',
      title: 'Actions',
      description:
        'Actions › Configure settings opens the settings of Place cells, one section per block, with units and ranges. Shuffles set the smallest p-value (1 / (shuffles + 1)); the default rule needs significant information and significant stability, each corrected across cells. Settings marked "changes the test" change what the test computes. Edits apply on Save and are project-wide. Actions › Quick look runs with a few shuffles to check the inputs; it is never saved.',
      side: 'bottom',
    },
    {
      element: '[data-testid="place-run-start"]',
      title: 'Run',
      description:
        'The analysis runs in a worker with progress and a Cancel button. Click Run and wait for it to finish.',
      side: 'left',
      waitForAction: ACTION_RUN_FINISHED,
    },
    {
      element: '[data-testid="open-results-place"]',
      title: 'View results',
      description:
        'The card now shows the run, its type and whether it matches the settings in force. Open results shows the results page with every panel; View results ▾ also opens the Results window, a summary of one run (headline, figure, tables, statistics). Click Open results.',
      side: 'top',
      waitForAction: ACTION_OPEN_PLACE_RESULTS,
    },
    {
      element: '[data-testid="place-overview"]',
      title: 'The population',
      description:
        'Counts of place cells and each cell’s information against its stability. Large dots are place cells; click a dot to open that cell. “How to read this plot” under a figure explains it.',
      side: 'top',
    },
    {
      element: '[data-testid="place-gallery"]',
      title: 'Rate maps',
      description:
        'Each map is the cell’s neural signal per second in each bin, all on one fixed color range stated above the maps, so a color means the same rate on every map. Each map’s own peak is printed under it.',
      side: 'top',
    },
    {
      element: '[data-testid="place-details"]',
      title: 'The run record',
      description:
        'The seed, the number of shuffles, the hash of the null plan and the neural signal are kept with the run. Place cells need deconvolved events (CaDecon): a session with only cala’s fluorescence traces cannot run them. The same data, settings and seed give the same p-values in the browser and in Python (calab.cabana).',
      side: 'top',
    },
    {
      element: '[data-testid="place-export"]',
      title: 'Export',
      description:
        'Download the cells as CSV, the place fields, or the results file. Save run into the project writes it as a run of the animal folder, where Python and later analyses find it. Step 4, Results, then lists it as Current, or as Needs rerun once a setting it read changes.',
      side: 'bottom',
    },
    {
      element: '[data-testid="back-to-analyses"]',
      title: 'Beyond place cells',
      description:
        '← Analysis goes back to the cards. auROC asks how well each cell’s neural signal separates one behavior from the rest or from another behavior; PETH aligns every cell to time markers and tests its response against shifted copies of its own neural signal. Each has its own Configure (behaviors or time markers first; PETH counts the time markers each label gives before you run), Quick look and Run; "Run selected" runs the ticked cards one after another. View results › Results window shows one run with a Plot list of its figures and a sortable cell list.',
      side: 'bottom',
    },
  ],
};
