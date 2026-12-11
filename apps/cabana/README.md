# CaBaNA

CaBaNA (Calcium Behavioral and Neural Analysis) relates neural activity to
behavioral states. It generalizes two earlier tools, CaMAP (place cells) and
CaSA (social behavior). The Python project lives at
[github.com/miniscope/CaBaNA](https://github.com/miniscope/CaBaNA).

## Status

Beta (listed on the landing page, `calab.status` in `package.json`): the port of the Python
CaBaNA project, with place cells, auROC and PETH. Open an animal folder made by cala; the session table resolves each session's inputs (`src/lib/resolve-inputs.ts`:
CaDecon activity, else cala traces, else an attached file; footprints from the cala run the activity
was made from; the `calab-behavior` artifact), marks stale and blocked ones, and prepares behaviour
on the neural clock in a worker (`src/lib/cabana-client.ts`, `src/workers/cabana-worker.ts`; the
only WASM import is `src/lib/cabana-wasm.ts`). A behaviour series on the artifact's neural clock is
used as is, one with the artifact's sync to it takes that sync, and any other maps through
`preprocess.clock`; a sync and a non-identity `preprocess.clock` together are refused
(`src/lib/prepare-behavior.ts`).

The app follows a guided flow (`src/components/Shell.tsx`): Getting started (open an animal
folder), then a sidebar with **Project** (the session table; **Open** selects the session the steps
act on) and four steps for that session, each with a status line (`src/lib/readiness.ts`):

1. **Data setup** (`DataSetup.tsx`): the resolved inputs on a Neural data and a Behaviour data
   card, Experiment details (with the **Experimental setup** pop-up: the schema's session, tracking
   and coordinates, and spatial settings, plus the project's subject, read only), and reuse of
   settings from a config file. **+ Import** on the Behaviour card opens the behaviour import (CSV or
   NumPy arrays; `src/lib/behavior-import.ts`, `src/lib/numpy-import.ts`; the units and clock are
   asked every time).
2. **Data visualization** (`DataViz.tsx`): footprints (cala's, one fixed intensity range for all
   cells, ringed with cala's QC label, read only), the arena path (the editor for scale, origin and
   outline opens from it), and the timeline (fixed value ranges, changed only by the explicit Fit)
   on one shared window, cursor and set of picked cells (`src/lib/viz-window.ts`). Pills on the
   title open the position checks (amber or green), **Position preprocessing** (purple: gap filling,
   smoothing and speed as a draft with a live preview, applied by **Apply**) and behaviour timing.
   **Changes** lists every setting a config file or the page sets over the project's, with
   **Revert**, and opens **All preprocessing** (every `preprocess` and `qc` setting in one form).
   Review marks (`src/lib/review-marks.ts`) stay in this browser, per project and session.
3. **Analysis** (`AnalysisPage.tsx`, `AnalysisCard.tsx`, `src/lib/analyses.ts`): one card per
   analysis (Place cells, auROC, PETH) with what it finds, the inputs it reads (found or missing),
   whether it can run and why not, and its last run with that run's type and status. **Configure**
   opens the analysis's settings (`ConfigureDialog.tsx`): a section list (the states or events
   first, then the schema blocks) with a summary of each section's main values, the fields with
   units and ranges, and a **changes the test** mark on the settings whose schema entry carries
   `x-changes-test` (they change what the test computes, not only its precision). Edits are a
   draft until **Save**; Discard, Close and Escape change nothing, including the choice of states
   or events. PETH's Events section has a table of every label of the chosen set (events, analysed,
   dropped, too short, Ready or Too few) counted by the engine with the window settings in the
   pop-up, saved or not (`pethEventPlan` in `crates/cabana`, through the worker), a summary of the
   chosen label's drops by reason, and a session timeline of the events. **Quick look** runs with `null.quick_look_shuffles` (50) shuffles: the run is shown,
   labelled on every view, and never saved. **Run** runs it with progress and Cancel; **Run
   selected** runs the ticked cards one after another in card order (they share one worker), and
   its Cancel stops the running one and the rest (`src/lib/batch-run.ts`). **View results** opens
   the Results window or the analysis's results page (**← Analysis** goes back): the panels below,
   without the settings and run button.
4. **Results** (`ResultsPage.tsx`): the latest run of each analysis (shown or saved), its type
   (`Full analysis · 1,000 shuffles` or `Quick look · 50 shuffles`), its status, its one-sentence
   headline (`src/lib/headline.ts`, from the record alone) and the count of saved runs, with
   counters over the session's saved runs. **Current** means a new run would use the same
   settings, states or events and inputs; **Needs rerun** names what changed
   (`src/lib/run-status.ts`: the settings below the analysis's `deps` pointers, compared with the
   run's `config.resolved`, settings the run predates are not compared; the record's states or
   events; an input replaced since, by `staleLinks`). A quick look is never Current. The
   **Results window** (`ResultsWindow.tsx`) shows one run, picked from the shown run and the
   saved ones: Overview (headline, warnings, exports and save), Visualizations (a **Plot** list of
   the analysis's figures: place cells, information against stability and the rate maps of the
   place cells; auROC, the distribution and the auROC of every cell in every comparison; PETH,
   the response heat map and the responsive cells with their latency (`ResultFigures.tsx`); each
   with **Expand**, **SVG / PNG / CSV** and a closed **How to read this plot** note; SVG with computed styles inlined, PNG at 2× for
   vector figures and the canvas's pixels for canvas ones, `@calab/ui/chart` `figure-export.ts`),
   Tables (`TablesView.tsx`: the run's CSV tables with filter, sort, paging, Copy and Download,
   led by `#` notes of what the values depend on; `DataTable` in `@calab/ui`, `toCsv` in
   `@calab/io`), Statistics (the run record), a Summary column (headline, counts, a sortable and filterable cell
   list, `src/lib/cell-list.ts`, and the run information), and **Actions › Apply settings to new
   run** (after a confirmation, sets the settings the run read, except preprocessing, for the next
   run). Success is reported in a toast (saving a run, applying settings); errors stay inline.
   Runs cannot be deleted from the app: the project's run sink only writes.

Settings are project-wide: **Manage project › Project settings and config files** has every
block, config file download and load, and **Save as project defaults** only with a writable folder.
**Place cells** (`PlaceView.tsx`, `src/lib/place-*.ts`): settings from the schema (in Configure), a run in the worker
(`cabana-worker.ts`: progress between batches of shuffles; Cancel stops the worker and a new one starts),
and the results as overview, rate-map gallery, cell inspector and run details. A run is written as a
`cabana` run: `cabana-results.npz` (the keys `calab.cabana` writes, plus the rate maps) and a run file
whose `record` holds the seed, the shuffles, the null-plan hash, the analysis id and the count of negative
samples read as 0. The analysis id is `PLACE_ANALYSIS_ID` in `crates/cabana`; a run re-run with
`calab.cabana` gives identical p-values and calls (`python/tests/test_cabana_app_run.py`, with the fixture
`python/tests/fixtures/ts/cabana-app` written by `src/lib/__tests__/app-run-fixture.test.ts`, rewritten with
`WRITE_APP_RUN_FIXTURE=1`; the test compares a run file by its record and the parameters the analysis reads, so an unrelated setting does not break it). Every rate map (gallery and inspector) is drawn on one fixed colour range, the highest peak among the place cells unless you type another (`rateMapTop`); each map's own peak is printed under it. Maps are never scaled to their own peak.
The tutorial **Open field to place cells** is `src/tutorials/place-cells.ts`.

**auROC** (`AurocView.tsx`, `src/lib/auroc-*.ts`): choose the states (the labels of an epoch set or the values of a label column;
a pair of states can be compared too) and run. Each comparison (each state against the rest, and the pairs) gets the auROC of every
cell, a p-value against the circular-shift null and a BH-corrected call (higher, lower, neither); the overview counts them per comparison
and plots the auROC distribution, the inspector shows a cell's activity split by state beside its auROC and p-values. Warnings stay
visible where they apply: a comparison whose two groups differ in speed (Kolmogorov-Smirnov distance above `auroc.speed_confound_ks`)
is flagged with a button that re-runs it within speed bands; speed bands on calcium traces without a time bin note that 2 to 4 s bins
are needed; a session shorter than `inference.short_session_s` (600 s) warns that BH discoveries are unreliable when every cell may be
untuned (`tools/cabana-eval/results/2026-12-01-shift-null-bursts.md`). A run is written as `cabana-auroc.npz` plus a run file whose record
has the seed, the plan hashes, the states and the warnings; `calab.cabana.analyze_auroc_session` re-runs it with identical p-values.

**PETH** (`PethView.tsx`, `src/lib/peth-*.ts`): choose where the events come from (marker set, epoch onsets or offsets, label onsets or
offsets; times reach the neural clock through the artifact's clocks, `clockFor`), set the windows and run. Results: the events given,
analysed and dropped (outside the recording, window past an edge, overlapping), a heatmap of every cell's baseline-subtracted response
sorted by response (a fixed, stated colour range, orange above and purple below baseline), and per cell the curve with its standard error, the pointwise null band, the
simultaneous threshold, the latency and one row of raw activity per event. Warnings: strictly periodic events (the period is reported;
shifts near its multiples realign events and responses), a baseline window set apart from the response window, and short sessions as for
the auROC. The run is `cabana-peth.npz` plus a run file; `calab.cabana.analyze_peth_session` re-runs it with identical p-values.
How far to trust the p-values of short sessions is in `crates/cabana/src/peth.rs`.

**How far to trust the p-values of short sessions.** The auROC and PETH tests rank each cell against circular shifts of its own activity
that are at least a minimum shift away from the observed alignment. By default (`null.min_shift_rule` "autocorrelation") the shift is chosen
per session from the data, and the run record keeps it (`min_shift_s`) with a one-line reason (`min_shift_note`); "fixed" uses `null.min_shift_s`.
Leaving the near shifts out makes the raw p-value run low in short sessions, so the shift test calls slightly more untuned cells
significant than the significance level; calcium traces are worse than deconvolved events. The auROC and PETH cards therefore warn for a session
shorter than `inference.short_session_s` (600 s, a setting). Each analysis has its own `correction`: auROC uses the max-statistic across
behaviors within each cell by default; place cells and PETH use none.
Measured false-positive rates by session length and activity: `tools/cabana-eval/results/2026-12-01-shift-null-bursts.md` and
`2026-12-01-calibrated-p.md`; the PETH test's own calibration: `tools/cabana-eval/results/2026-12-01-peth.md`. Strictly periodic events
lose the corrected call in Markov-burst data (shifts near multiples of the period realign events with responses): add jitter to the events
or take more of them. The place-cell rule "Information only" is not calibrated for cells whose rate follows rest or speed
(`2026-12-01-place-cells.md`), and the Place cells card says so.

**Built-in examples.** **Try example data** on Getting started (and on the Project page) generates a simulated animal in the
page, nothing downloaded: two 10 min sessions at 30 fps with cala exports, CaDecon activity and an imported behaviour (position,
center and periphery epochs, jittered tones). Session A has 8 place cells, 6 cells excited and 2 suppressed by the tones, 4 cells
that fire more in the center and 4 untuned cells. Each example plants one problem:

| Example                    | Planted                                            | Where CaBaNA shows it                                     |
| -------------------------- | -------------------------------------------------- | --------------------------------------------------------- |
| Tuned open field (default) | a few lost frames, a 4 s dropout, five jumps       | every analysis finds its cells; Position checks           |
| Poor tracking              | a 70 s dropout, lost frames every 4.5 s, ten jumps | Position checks flag lost samples, gaps and jumps         |
| Camera clock drift         | camera clock 0.35 s ahead and 0.04 % slow          | `preprocess.clock` in the project's settings maps it back |
| Tone after the session     | a tone marker 15 s past the end                    | the PETH events table drops it as outside the recording   |
| No position                | states and events only                             | Place cells says the behaviour has no position            |

An example is opened from a folder in memory: runs, imports and settings save there and are lost with the page.
**Save a copy to a folder** writes the example with everything saved since as a new animal folder (inside a folder you pick, which
the page then uses; a zip download where the browser has no folder picker). Two of the original CaBaNA GUI's simulated scenarios are not built in, because no check in
CaBaNA shows their problem yet: social epochs that overlap (nothing checks that epochs marked exclusive do not overlap) and frame
labels that contradict each other (nothing compares a binary label column with a categorical one). Its clean three-chamber and
fear-conditioning (no position) sessions are close to the tuned and no-position examples.

All of them come from one generator, `src/lib/examples/example-project.ts` (options in `src/lib/examples/scenarios.ts`). To write
the tuned animal as a real folder at another length:

```sh
npm run example-project -w apps/cabana -- <outdir> [minutes]
```

```sh
npm run dev cabana
npm test -w apps/cabana
```

The `calab` block in `package.json` controls the landing-page card and the
`apps.json` manifest. See `docs/NEW_APP.md` at the repo root.
