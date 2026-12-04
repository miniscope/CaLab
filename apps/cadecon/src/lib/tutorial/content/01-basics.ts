// CADECON-TUTR-01: Your First Automated Deconvolution.

import type { Tutorial } from '@calab/tutorials';

export const basicsTutorial: Tutorial = {
  id: 'basics',
  title: 'Your First Automated Deconvolution',
  description:
    'Let\u2019s walk through the entirety of CaDecon together for the first time! Learn how to: load data, understand the dashboard, start an automated run, and read the results. No tuning required! CaDecon constructs the kernel for you.',
  level: 'beginner',
  prerequisites: [],
  estimatedMinutes: 5,
  steps: [
    // Step 1: Welcome
    {
      title: 'Welcome to CaDecon',
      description:
        'CaDecon performs <b>automated</b> calcium deconvolution. Unlike manually tuned approaches, you don\u2019t set most parameters by hand. Instead, CaDecon <b>constructs a shared kernel from your data</b> and refines it over several iterations.<br><br>' +
        'This tutorial walks through one complete run: setting the deconvolution configuration, starting the run, and interpreting the results. If you don\u2019t have data loaded, use the demo dataset from the import screen to follow along.',
    },
    // Step 2: Header bar
    {
      element: '[data-tutorial="header-bar"]',
      title: 'The Dashboard',
      description:
        'The header shows your dataset: filename, cell count, timepoints, sampling rate, and duration. The worker indicator (a light-grey “w” with a number) shows how many parallel workers are available — CaDecon deconvolves many traces at once, and the worker count is optimized automatically based on available memory. Action buttons on the right open the tutorials, the sidebar (dataset overview and community), and feedback, and let you switch datasets.',
      side: 'bottom',
    },
    // Step 3: The control sidebar overview
    {
      element: '[data-tutorial="subset-config"]',
      title: 'The Control Sidebar',
      description:
        'The left sidebar holds everything you configure <b>before</b> a run. From top to bottom: <b>Subset Configuration</b>, <b>Algorithm Settings</b>, and <b>Run Controls</b>. The defaults are generally good for most datasets but you can adjust them as needed. To understand how, check the rest of the tutorials. For your first run you can leave them all as they are and just press Start.<br><br>' +
        'Subsets are the slices of your data CaDecon learns the kernel from. The dedicated \u201CLearning What Subsetting Does for CaDecon\u201D tutorial covers them in depth; for now, the defaults are fine.',
      side: 'right',
      popoverClass: 'driver-popover--wide',
    },
    // Step 4: Algorithm settings
    {
      element: '[data-tutorial="algorithm-settings"]',
      title: 'Algorithm Settings',
      description:
        'These control <b>how</b> the algorithm runs: the max firing rate (the busiest burst rate you expect, which sets the scale of the spike counts), the maximum number of iterations, the convergence tolerance, and optional high-pass / low-pass filters applied before deconvolution. The defaults work well for most datasets, so leave them as they are for now. The <b>Reading Convergence &amp; Results</b> tutorial explains when and how to adjust them.',
      side: 'right',
    },
    // Step 5: Start the run
    {
      element: '[data-tutorial="run-controls"]',
      title: 'Start the Run',
      description:
        'Press <b>Start</b> to begin a run. CaDecon assigns traces across the worker pool and iterates: it constructs a kernel from the subsets, deconvolves the data, then refines both the kernel and the inferred activity. You can <b>Pause</b>, <b>Stop</b>, or <b>Reset</b> at any time, and the progress bar below tracks completion.<br><br>' +
        'If a run isn’t already going, <b>press Start now</b> so the panels in the next few steps fill with live results. Already running one? Just continue — you can read on while it works.',
      side: 'right',
      disableActiveInteraction: false,
    },
    // Step 6: Raster overview
    {
      element: '[data-tutorial="raster"]',
      title: 'The Raster & Subset Placement',
      description:
        'This is your data as a cells \u00D7 time image ( Brighter means higher activity). The outlined rectangles are the <b>subsets</b> CaDecon constructs the kernel from. Click a rectangle to select that subset: its kernel estimate is emphasised in the kernel view and its cells are highlighted in the trace inspector\u2019s cell selector.',
      side: 'bottom',
    },
    // Step 7: Analysis panel
    {
      element: '[data-tutorial="kernel-convergence"]',
      title: 'Watching It Converge',
      description:
        'These tabs track the learning process as the run iterates (the model-free <b>Dataset</b> overview of the imported traces, with SNR, event heights, baseline drift and quality flags, lives in the right sidebar). <b>Asymptote</b> (shown when you press Start) is the at-a-glance health check \u2014 small charts of the signals that should settle as the run converges: the kernel-change RMSE and activity change (both decaying toward 0 / the tolerance band), plus kernel-fit quality (R\u00b2) and reconstruction quality (PVE). <b>Kernel</b> shows the kernel shape evolving over iterations with the per-subset spread; <b>Results</b> plots each cell\u2019s PVE against its SNR with the dataset\u2019s noise ceiling, beside the alpha and event-rate histograms; with several sessions loaded together, <b>Sessions</b> shows each session\u2019s activity, its own reading of the kernel against the pooled one (flagged beyond 3 standard errors), its alpha ratio and its QC count. A good run shows the Asymptote curves leveling off \u2014 don\u2019t judge a fit until the run has converged.',
      side: 'bottom',
      popoverClass: 'driver-popover--wide',
    },
    // Step 8: Kernel display
    {
      element: '[data-tutorial="kernel-display"]',
      title: 'The Constructed Kernel',
      description:
        'This is the calcium kernel CaDecon <b>constructed from your data</b>. The thin colored curves are per-subset estimates of the free-kernel (See theory tutorial for more info). The <b>bold curve</b> is the fitted two-component model, annotated with the rise time to Peak and Full-width at Half Maximum (FWHM). A good calcium-shaped curve is one with a fast rise and slow, exponential-like decay. This indicates the subsets contained good events to learn from.',
      side: 'left',
    },
    // Step 9: Trace inspector
    {
      element: '[data-tutorial="trace-viewer"]',
      title: 'Inspecting a Trace',
      description:
        'The Trace Inspector overlays, for the selected cell: <b>raw</b> fluorescence, the optional <b>filtered</b> trace, the model <b>fit</b>, the <b>deconvolved</b> activity, and the <b>residual</b>. Toggle any band in the legend. When the run is good, the fit tracks the raw peaks and the residuals look like noise. Use the minimap to pan and Ctrl+Scroll to zoom.',
      side: 'top',
      popoverClass: 'driver-popover--wide',
    },
    // Step 10: Completion
    {
      title: 'First Run Complete',
      description:
        'That’s the full loop. Take a moment to explore each panel once your results are shown. Next, try <b>Learning What Subsetting Does for CaDecon</b> to see how subsets influence kernel construction, or <b>Understanding How CaDecon Works</b> for the theory behind it. Good luck with your analysis.',
    },
  ],
};
