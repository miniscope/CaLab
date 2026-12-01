# Changelog

Repo-level changelog for the CaLab monorepo. Uses [Keep a Changelog](https://keepachangelog.com/) format.
Versions correspond to git tags (`v*`) and apply to the entire monorepo.

## [Unreleased]

### Fixed

- Cala: **the Compute block's CPU squares fill with cala's busy workers.** "Your computer" draws one solid square per CPU thread; the first `round(busy)` are in the running stage's hue (Discover blue, Final settle plum; the figure in "5.6 of 13 workers busy"), the rest muted, and all muted when no stage runs. Before, they were empty outlines that never changed. Display only.

### Added

- Cala: **Max so far, a field of view that shows how far cell finding is.** A new view beside Bg removed (which stays the default): the brightest each pixel has been in Bg removed since the run started, so every cell that has fired stays lit instead of only the few active in one frame. Over it the cells are drawn as whole footprints coloured by when they were found (unless you picked an overlay or colouring yourself), so light without a footprint is activity no cell has claimed yet. It is built in the page from the previews the run already sends (two consecutive ones averaged, frames flagged by motion correction skipped) and costs the pipeline nothing; the export's `fov_max` is unchanged. The other views, overlays and colourings are as before.
- Cala: **removed and merged cells are visible.** A cell that leaves the library keeps a dotted outline for 300 frames, in every view with the overlay on, and the overlay legend counts the run's removed and merged cells.
- Cala: **the Compute block shows the machine.** A **Your computer** line shows the CPU threads (a block each) and the GPU (the WebGPU adapter's vendor and architecture, "not exposed" where the browser hides them), an **On the GPU** line which of cala's jobs run on it (motion correction, the window compressor), and the worker squares' heading how many workers run on those threads (e.g. 11 on 10). The compress pool and the history-review worker get worker squares of their own (jobs **Compress** and **Review**), counted in **Workers busy**. Only cala's own workers' busy time is shown: a browser cannot read whole-machine CPU load or GPU utilisation.
- Cala: **look-back failures say why.** Background settle that stops (no answer within 60 s, an error, a lost pool worker) shows its cause beside the look-back figures instead of only in the console. A crash of look-back worker 0 is told to the slow worker at once, so the look-back line shows the crash and not a 60 s timeout, and a throw inside a look-back worker's handler is reported instead of waiting for the timeout. The run record gains `work.realised.lookback_drops` (dropped look-back and settle requests with their frame, now in every run, not only repeatable ones) and `work.realised.background_settle_stopped`.
- Cala: **Discover on a recording is faster with factors on (the default).** The field of view's mean and max images, which Discover builds while it compresses (Extract on factors reads no frames), are accumulated in WASM instead of JavaScript on the trace stage, Discover's slowest. Bit-identical: the same images, traces and results. Results note: `tools/cala-eval/results/2026-11-30-compress-discover-cost.md`.
- Cala: **faster visits: the tile load.** A visit loads its tile with the background projections in one pass over each frame, decodes the stored frames without a NaN round trip, and keeps one background basis per tile shape instead of rebuilding it every visit. Bit-identical: the same results and the same `work`. Natively, replayed visit jobs take 9–14 % less time in Discover and 11–16 % less in the Final settle (visits that do work; 4–8 % in the window-sized settle). Results note: `tools/cala-eval/results/2026-11-30-visit-load-path.md`.
- Cala: **faster visits in the Final settle: the fitting side on demand.** A visit that may only refine loads its tile's fitting frames, solves the tile's model on them and builds the residuals only when a refinement reads them (a young cell whose running statistics give no estimate yet), and a visit with nothing to test loads nothing. The same edits, decisions and footprints; the visits' `work` counter is lower, so where settle visits are paid in `work` (no visit workers) more of them fit the same budget. Natively, replayed settle visits that do work take 32–33 % less time on the sim and 15–24 % less on the workshop recording; Discover visits run the same code. Results note: `tools/cala-eval/results/2026-11-30-visit-fit-on-demand.md`.
- Cala: **faster visits: job decode and columns.** A visit worker reads a job's number arrays in bulk instead of one checked value at a time (decoding a job takes 78–88 % less time natively), and a visit builds each cell's column and its block sums once instead of once per problem. Bit-identical: the same results and the same `work`; the job format is unchanged. Natively, replayed visit jobs, decode included, take 6 % less time in Discover, 20–22 % less in the Final settle on the sim and 11–12 % on the workshop recording. Results note: `tools/cala-eval/results/2026-11-30-visit-decode-columns.md`.
- Cala: **a faster trace solve on frames with registration borders.** The trace engine's fill of missing pixels tests each cell's box against the missing pixels through a summed-area table and fills only from the cells that reach one, instead of every cell against every missing pixel. Bit-identical: the same traces and results. On the workshop recording the Final settle on factors takes about 5 % less wall time in Chrome (about 3.5x on the solve in a synthetic border bench; no change in native `qc_eval`). Results note: `tools/cala-eval/results/2026-11-29-settle-trace-fill.md`.
- Cala: **a setup page that shows the data and keeps Run on screen.** A run bar stays at the bottom of the window with what will run (sessions, frames, recording length, the stages in order, the speed, the footprint) and **Run** or **Run plan**; when the run cannot start, the reason is written beside the button and **Show** scrolls to the field. Run is now held while the footprint is outside 4 to 64 px on a session's frames or a field holds text that is not a valid value (before, the run was refused after the click). A Data card shows the recording's first frame (raw, full range, with a scale bar and a ring the size of the footprint) and the sessions, frames, length, frame rate, field of view and microscope, each with its source ("assumed", "not set"). The settings are cards (Microscope and cell size, Stages, Speed, Advanced folded), still rendered from the params schema: the footprint is a figure on its range with how it is found, the stages are a track in their hues, and a value that is not the default has a rule at its left, a source badge and a count on its card. No setting, default or result changes.
- Shared UI (developers): `ActionBar` (a sticky primary-action bar with a summary and the held reason), `SettingsSection` (a settings card, optionally a folded `<details>`), `ProvenanceBadge` (where a value comes from) and `FactTile` (a static fact with its source) in `@calab/ui`, for the other apps' setup pages. `ParamForm` marks changed rows (`data-changed`), takes the app's wording for the source tooltip (`sourceTitle`), reports fields holding invalid text (`onInvalid`) and can hide its block titles (`flat`).
- Cala: **a scale bar on the field of view.** A bar of a round length (1, 2, 5 × 10^k µm, about 10 to 20% of the width in view) sits over the image in every view (video, footprints, contours, a saved result's images) and follows the zoom. The µm per pixel comes from the microscope's optics (a preset or your own; a saved result reads the one its run used). When the Miniscope V4 is assumed (no optics, and the recording names no microscope) the label says so ("100 µm (assumed V4)"); with a footprint set in pixels and no optics the bar is in pixels and the label says "µm per pixel not set". An overlay only: the image, its display range and the results do not change.
- Cala: **QC verdicts are provisional until Extract's QC lands.** The live peak SNR reads about two thirds of Extract's and about 1 % of cells (mostly young or late-born ones) fail live that pass after Extract. Until Extract's QC for the session has replaced the live snapshot, a fail is shown muted and outlined, not red: the Cell tab chip reads "low SNR · provisional" with the line "Live estimate from the session so far; final after Extract", the QC table marks its rows, its flag column, the fail filter and a note above the bar, the FOV pass/fail colouring uses a muted fail colour and says so in its legend, and the top-cells list marks the same way. After Extract, verdicts are normal; a Discover-only run or a live stream is final at its end, with a note that the QC is from Discover traces. Display only: the data and the exports do not change.
- Cala: **start from the footprints of a past run (seeding) and Apply.** The setup page's **Start from footprints of a past run** picks a result of the project (or an export file), which cells (**All**, **Pass QC**, **Listed ids**) and what the run does with them: **Refine + find new** (a seeded run: Discover starts with those cells, refines them and finds new ones, which get ids above the seeds) or **Apply unchanged** (the cells are traced through the recording as they are, with the source's ids, no Discover edits; then Extract). A bar shows how many cells are offered, and chips whether the source can be aligned (it has a mean image) and rebuilt exactly (it has skirts). The cells are moved into the new session by the session aligner of Joint runs (the mean of the run's first registered frames before the background floor against the source's `fov_mean`, its domain; a fit less than 0.1 above chance places them without a transform and says so; whole-pixel shifts move footprints exactly, a rotation resamples them) and rebuilt against the new session's calibration; cells whose centre leaves the frame or FOV are dropped and counted. The run page shows the source, the cells kept of those offered, and the shift. The run file's `links` gets a `seed` link (`library` for Apply) with `select`, `cells_offered`, `cells_kept`, the alignment and its score, the source's fingerprint and cell diameter; a seeded run starts from the source's cell diameter unless one was set, and writes the lineage match `identity/m-NNNN.json` (`calab-cell-match`: the seed ids still present), listed in the project file's `identity`. An Apply run's results keep the source's id space. A plan step of kind `apply` with a `library` link (or any step with a `seed` link) runs the same way. **Params version 3:** `seed.from` is `{run, stream, file}` (a version 2 string becomes `{run}`) and `seed.apply` is new. **Export format 9:** the footprints' skirts (`footprint_skirt_*`); older exports are read without them. A rebuild from an export gives back the supports, values and skirts exactly and the filtered columns within a tolerance (rounding plus the flattener's low-pass tail across the cells filtered together; `qc_eval --apply-self-check`). Results note: `tools/cala-eval/results/2026-11-28-seeding.md`.
- Cala: **Repeatable is a setting, off by default.** The setup page has **Repeatable runs** under **Speed**, rendered from the params schema (`compute.repeatable`): on, two runs of the same recording with the same settings at a target speed give identical results; the note under it says the Final settle can be noticeably slower on long recordings (about +41 % on a 10-file 30 fps recording) and that it has no effect at Max or on a live stream (greyed out there). The app no longer forces it on: the run follows the resolved params (the field, a config file, project defaults or a plan step), so it is saved and loaded with config files and the run file lists its source in `config.sources`. The run record gains `settings.repeatable_result` for a run that started repeatable: `repeatable: false` with each cause and its frame when the run lost the guarantee (`max`, `auto`, `barrier`, `late-libraries`, `flat-field`; the frame worker now reports a lost flat-field schedule instead of only logging it). The Speed block's note at Max points to the setting. Measurement: `?debug&repeatable=0|1` overrides the params (was `?debug&repeatable=0` only).

- Cala (developers): **the background ring and the tile margin follow the cell diameter, checked.** The run parameters now refuse a tile margin that does not cover the ring's outer radius, or a ring whose outer radius is not past its inner one, naming the field. The smallest seed support is 4 × the point-spread σ (6 px at the default), not a constant. The held-out score takes the run's diameter from the engine. Results at the default settings are unchanged (`tools/cala-eval/results/2026-11-28-cell-diameter-default.md`, which also measures a 16 px default: it is not adopted).
- Cala: **the cell size is physical everywhere: the microscope comes from the recording, else a Miniscope V4 is assumed.** There is no default footprint in pixels any more: the defaults are a 10 µm cell body and a footprint spread of 1.6 (a plain default, no longer derived from a pixel number), and the footprint in pixels always comes from them through a microscope's µm per pixel. A recording whose `metaData.json` names its microscope (`deviceType` or `deviceName`: `Miniscope_V4_BNO` / "Miniscope V4" / Python480 for the V4, `Miniscope_V3` / MT9V032 for the V3) picks that preset, shown on the setup page ("Detected Miniscope V4 from the recording (deviceType "Miniscope_V4_BNO" in metaData.json)") and recorded as `detected:<id>` in `config.sources`; a live source can send `deviceType` in its hello for the same. The detection is the lowest settings layer: a preset picked by hand, a config file, the project's values or an edit of any optics field replace it whole, and it is never written to Save config or the project defaults. When nothing names the microscope, the setup page says "Microscope not identified — assuming Miniscope V4. Change it if this is wrong." and the run sizes the footprint at the V4's 1.6 µm per pixel at binning 1 whatever the frame width (`cell_diameter.source` `assumed:miniscope-v4`, `um_per_px` 1.6). A V4 recording, named or not, resolves to the same 10 px footprint and the same engine values as before; a recording that names a V3 now gets the V3 preset's 16 px. Body and spread now apply without optics (through the assumed V4: a 30 µm body with spread 2 gives 37.5 px, not the old fixed 10 px), and optics with only one of sensor pixel size and magnification are not used (the readout says so). A `scales.cell_diameter_px` override still wins as before, so config files written with one resolve the same. `qc_eval` takes `--scope <preset id>` (e.g. `--scope miniscope-v4`) to set the optics from a preset and prints the diameter's source; without optics it assumes the V4 too. No params version change: no stored field changes meaning.
- Cala: **microscope presets and a cell size in physical terms.** The setup page has a **Microscope** preset: **Miniscope V4** (Python480, 4.8 µm pixels, 608 px wide, 3×: 1.6 µm per pixel, 3.2 µm on 2 × 2 subsampled 304 px frames) or **Miniscope V3** (MT9V032, 6 µm pixels, 752 px wide, about 6×: 1.0 µm per pixel); picking one fills the optics and the cell body diameter, every value stays editable, and the run file records them as `preset:<id>` in `config.sources`. Presets are config files in `crates/cala/presets/`; adding a microscope is adding a file. The cell size is now **Cell body diameter** (µm, default 10) and **Footprint spread** (how much larger a footprint looks than the body, mostly scattering); the engine uses the footprint, body × spread ÷ µm per pixel, shown live under the fields ("Footprint ≈ 16 px (26 µm)"). **Footprint diameter in pixels** (Advanced, `scales.cell_diameter_px`) still overrides both; without the optics the run uses the default footprint (`DEFAULT_FOOTPRINT_PX`, 10 px), so results without a preset are unchanged. The default spread is derived from that default and the V4 preset (10 px × 1.6 µm/px ÷ 10 µm = 1.6), so the V4 gives exactly the default footprint. **Breaking (params version 2):** `scales.expected_cell_diameter_um` is gone and `scales.cell_diameter_px` defaults to `null`; version 1 config files, run files and project defaults are migrated as they are read (the µm diameter becomes the cell body with a spread of 1, the same pixels), and a wasm `migrateParams` mirrors the TS migration. The run record's `cell_diameter.source` gains `default`.

- Cala: **a bit of soul.** A **Fun touches** switch (the sparkle by the theme buttons, on by default, remembered in the browser) turns on small moments tied to real events of a run: a pop and a note on the Cells figure at the first, 100th and 500th cell; a glint and the ✓ easing in when a stage finishes, and a shimmer across the stage track when Extract is done; the Cala name's dot pulsing like a calcium transient while Discover runs; a neuron sketch on the empty start screen and image, a friendly line when a QC filter shows nothing, and soft tab and stage transitions. The overlay's **Colour by** gains **Live activity** (footprints light up as their cell fires during playback, then fade; 2 Hz), **Rainbow by ID**, **Neon** and **Candy**. And there may be a few surprises. Overlay and page colours only: the data, the image's display range and every result are unchanged; nothing runs per frame; reduced motion is respected.
- Cala: **Discover only, again.** Turning off **Extract after Discover** (pre-run sheet, under Stages; the `stages.extract` params field) makes a recording's run stop after Discover: it writes the footprints with the traces Discover solved as it read, as a live stream does, and skips Extract, for when only the footprints are wanted. Since the single-recording project change every run Extracted. The choice is saved and loaded with config files, project defaults and a session's own values; the run file records it (`config.resolved.stages.extract: false`, a stage row `{"stage": "extract", "outcome": "skipped"}`, `record.settings.extract_after_discover: false`) and the export says so in `meta_json.notes` (no `traces_signed`; frames before a cell was found, and early frames a long run's trace memory did not keep, are NaN). The run rail and Run tab show Extract as off ("Discover only") rather than waiting, the project table shows "skipped (Discover only)", and a saved result shows the note. Separate and Joint plan steps follow it too. Default stays on; live streams are unchanged.

- Cala: **an app that feels alive, from the run itself.** Every new cell arrives with a bloom at its place in the field of view; milestones (first cell, 50, 100, 250, 500, 1,000), convergence, the hand-over to Final settle and Extract and the end of the run stand over the field of view for a moment (milestones no longer depend on catching the brief "starting" status: they are keyed on the run); the Cala dot beats with the cells' onsets while a stage runs; an **Onsets** strip under the field of view shows the share of cells firing per half second of recording over the last minute (fixed 0–25% scale, warm at 15%+: a burst or motion; placed by recording time and read from solved traces only, so the run's speed changes it little); Live activity is the colouring during Discover until you pick one (your pick is remembered); a **session portrait** at the end (footprints in your scheme, cells, recording, run time, most active cell, Save PNG); the start screen's neuron fires now and then and leans toward the cursor; game-style juice on the run rail (a shining running bar, a glowing edge, embers when the run is fast, sparks when a stage finishes) and hover lifts and halos. All behind the Fun touches switch except the Onsets strip and the Live activity default; reduced motion keeps them still; nothing changes the data or a display range.
- Cala (developers): **one definition of the run parameters.** `CalaParams` (`crates/cala/src/params`) holds every setting a user, a config file or `qc_eval` may set, at today's values, each with a label, help text, unit, range and level (main / advanced / internal). The cell diameter can be given in µm with the microscope's optics (sensor pixel size, magnification, binning) or in pixels directly; the default stays 10 px. `npm run gen:params` writes the JSON Schema (`crates/cala/schema/cala-params.schema.json`), the TS types (`apps/cala/src/params/cala-params.d.ts`) and golden files of the values the engine uses at 20 and 30 fps; cargo and vitest tests fail when any of them, or the app's constants, drift from the structs. A migration mechanism for later layout versions is in place. Nothing reads the params yet: runs and results are unchanged.
- Cala (developers): **a window settle engine on factors, off by default.** With `settle.on_factors.engine: window` (a config file; default `frame`), a Final settle on factors feeds the slow loop one factor window at a time: the footprint statistics, the shared field and the cluster stores are built from the factors (`SlowLoop.observeWindow`), and the library is published once per window. The run record gains `final_settle.engine`. `qc_eval --settle-engine frame|window` measures it. Evaluation: `tools/cala-eval/results/2026-11-30-settle-window.md`. Results with the default are unchanged.
- Cala (developers): **the window settle engine in the app solves each window as Extract on factors does**: by projection from the factors, or on rebuilt frames where a pixel without data lies under the library; the solve leaves out the pixels without data in any factor window of the run (`SettleCrop`), so every window goes by projection. A window request may take 1 s per frame (at least 60 s) before look-back is given up. The run record gains `final_settle.windows_projected`, `windows_rebuilt` and `crop_px`. Results with the default engine are unchanged.
- Cala (developers): **the window settle engine pipelines its windows.** The next window is solved on look-back worker 0 while the current one is observed and visited, with the library published after the window before (fixed by the plan, never by timing; the request carries that library). A window's visits go out in sweeps that hand each tile out once. The window engine's budget is its own param, `settle.on_factors.window_refines`: refining visits per tile per window (default 1, two sweeps); the settle visit rate is the frame engine's budget only. The settle step shows the window engine's refining visits per window instead of visits per frame, and the run record gains `final_settle.window_sweeps` and `window_sweeps_planned` (`visit_rate` is null under the window engine). It feeds whole windows under the same `settle.final.max_s` cap and level as the frame engine. Results with the default engine are unchanged.
- Cala (developers): **the engine is built from the run parameters.** Every engine config (preprocessing and flattening, motion, flat field, slow loop and visit schedule, look-back, trace solver, QC) is built from `CalaParams` (`crates/cala/src/params/engine.rs`); the wasm bindings keep their arguments and turn them into params first. Visit workers check a SHA-256 fingerprint of the params instead of four slow-loop options. `qc_eval` takes `--params FILE` and `--dump-params`, its config flags are params overrides, and with no flags its params are the app's defaults (look-back with the cluster replay and merge guard on); its run-control flags (visit schedule, budget, settle model) keep their own defaults, and `--motion` still meant non-rigid motion correction (now rigid, like the app: see Changed). `tools/cala-eval/presets/qc-eval-legacy.json` reproduces its earlier no-flag configuration. The app's results are unchanged.
- Cala (developers): **one wasm entry for the run parameters.** The app turns its settings into one params layer per Discover start (`apps/cala/src/lib/run-params.ts`); the frame worker resolves it against the recording once (`resolveParams`, the recording's frame rate or the declared 20 fps fallback), and the resolved params travel in every worker's init message, from which each engine object is built (`new SlowLoop(…, params)`, `QcMonitor`, `TraceEngine`, `MotionCorrector`, `FlatFieldEstimator`, `FactorExtractor`, `PreprocessWarmup`). Extract reuses Discover's resolved params. The loose-argument constructors, `withConfig`, `enableLookback`, `MotionOptions`, `PreprocessConfig` and the TS copies of engine values (`PIPELINE_DEFAULTS`, `FACTOR_SETTLE`, look-back's options, the Final settle cap, the factor window, the flat-field schedule, the QC pass rule, the visit target, the slow loop's budget) are gone. Any params field the app sets now reaches the engine; the run record gains a `params` block (fingerprint, context and every value). The app's results are unchanged.

- Cala: **the cell size and other settings can be set, and saved as config files** (the core of issue #511). The pre-run sheet is rendered from the run parameters' schema: **Expected cell diameter** in µm with the **Microscope** (sensor pixel size, magnification, binning, sensor width), showing the diameter in pixels it gives; an **Advanced** section with the diameter in pixels set directly (default 10 px, so results are unchanged), the motion template time constant and the other advanced settings, each range-checked. **Load config… / Save config…** read and write `calab-config` JSON files (comments accepted, partial files allowed, unknown keys listed and kept but not used, out-of-range values refused); each value shows whether it came from the file or was set in the sheet. The run record's `params` block adds `requested`, `sources` and `cell_diameter`. Shared: `ParamForm` in `@calab/ui`, the schema walk and layer validator in `@calab/core`.

- Cala: **an animal project writes three files, `calab-project/` at its root** (the app-neutral `@calab/project` package: JSON Schemas, generated types, reading, refusal, the index, the plan). `calab-project.json` holds intent (the project, its sessions, the plan, hand-set current results) and is written at each plan edit once writing is allowed, and at Start before the first step; `runs/<run id>/calab-run.json` holds one run (config, inputs, stages, results and the run record folded in) and is written before the run's first frame, after each export and when the run ends; `calab-index.json` is a cache rebuilt from the run files. One library per run: a Joint chain is one run and each Separate session a run of its own. Every `cala-export.npz` carries the run file as `meta_json.run` (export format 8; the CaDecon export's `run_json.npy`). **Breaking:** files of the older layout (`cala-results/`, `cala-project.json`, `cala-run.json`, `cala-session.json`, `cala-run-record.json`) are named in a warning and not read; run the sessions again. An unreadable `calab-project.json` opens the project read-only and is never overwritten. Also fixed: in Separate mode the switch to the next session could export the last result once more into the next run's file.

- Cala: **project defaults and per-session settings.** **Save as project defaults** in the pre-run sheet keeps the values you set (and a loaded file's) in `calab-project.json`, so every run of the project starts from them; with **This session only** they are kept for that session alone. A run's settings resolve, lowest first, as the defaults, the project's defaults, the plan step's settings, the session's own, a loaded config file, then the sheet's edits; the run file's `config.sources` names each value's layer (`project`, `step`, `stream`, `file:<name>`, `ui`), and the sheet shows it beside each field.
- Cala: **a past run's settings load from its export.** **Load config…** takes a `cala-export.npz` (its `meta_json.run`) or a `calab-run.json`: what that run asked for, not what its data set; **Also pin what the data set** adds the measured values (the frame rate) as settings for an exact repeat. **Config (.json)** in the Export menu saves a run's settings as a config file. Also fixed: a run file's params version was read from the wrong place, so one of another version was not refused.
- Cala: **the project is kept in the browser until it is on disk.** Before write permission (and always in Firefox and Safari) the project file's draft (the plan, defaults and session settings) is kept in IndexedDB and comes back when the same folder is opened again, also after a reload. Without the File System Access API a run's file is kept in browser storage (OPFS) until its zip downloads; after a crash or a closed tab the next open offers **Download run file**, and the step it was running can start again.

### Fixed

- Cala: **it is clear what scrolls on the run and setup screens.** The run screen scrolls in one place, the right-hand tab panel: it shows a shadow on the edge that has content beyond it, a thin scrollbar that stays drawn, and a tab row on its own surface; the Timing and Correlation tabs and the file list no longer scroll inside it. The setup page scrolls as a whole, under its sticky action bar, and keeps room for its scrollbar. The edge shadow is a shared `scroll-region` class in `@calab/ui`.
- Cala: **a run whose page closed reads as interrupted, not as going for ever.** A run writes its end (`finished` or `stopped`) only while its page is open, so a closed tab, a reload or a crash left its `calab-run.json` and the index at `planned` or `running` with Discover `running`. The next open of the project now reads such a run as `stopped` with the reason "Interrupted: …" and the stage that was going as `interrupted`; the session table says **interrupted**. When the browser may already write to the folder, the run file and the index are rewritten so; a project opened read-only only shows it. A refresh while a run of the page is going leaves it alone.
- Cala: **AVI files over 1 GB open.** Writers such as ffmpeg (and OpenCV through it) store a recording past about 1 GB as OpenDML: further `RIFF AVIX` chunks after the first, listed by a super index (`indx`) and per-chunk standard indexes (`ix00`). The app refused these files ("OpenDML AVI is not supported"); it now reads the super index from the header, reads each standard index with one small slice, and opens every frame of every chunk. Dropped-frame entries are skipped and counted as with idx1; a file cut short keeps its complete frames; a file whose writer never filled the super index in is still refused, by name, rather than opened with only its first gigabyte. On three 1.5 GB recordings (200 × 200, 37k to 41k frames) the frame count matches ffprobe and every frame decodes.
- Cala: **a finished plan is not an error.** Back on the setup page, an empty plan shows a neutral hint ("The plan has no steps: select sessions above and add a step.") beside the disabled Run plan, not a red cross.
- Cala: **after Extract is cancelled the Progress heading says so.** It reads "Discover done, Extract cancelled" (or "Extract stopped by an error"), and the Extract line says to press **Extract** to solve the final traces again.
- Cala: **a stopped run offers its zip.** In a browser that cannot write to the folder, a run that stops (Extract cancelled, a stage error) now downloads its zip like a finished run, so the next zip's index never names a stopped run whose folder was never delivered.
- Cala: **the seed picker is in the Stages card**, with the other settings that shape Discover, not loose below them.
- Cala: **the sessions table shows that it scrolls at phone width**: a line above it says to swipe sideways for more columns.
- Cala: **"Start from footprints of a past run" says why a run is missing.** The picker lists the results in the project folder's index; a run saved as a zip download is in no folder the browser can read, so with no folder access a note says to unzip it and pick its `cala-export.npz` with "An export file…".
- Cala: **the frame rate override reaches the run's own files.** With **Frame rate override** set, the `cala-export.npz` a run writes into its run folder (a plan run and the auto-export) said the files' rate (or 0 when they had none) while the engine and the Export menu used the override; each session's QC and the run history's times used the files' rate too. They all use the rate in force now, as do the run page's "× real time" and "into the recording". The run file keeps the files' rate in `inputs[].fps` and records the rate in force in `derived./time/fps` with `source: override` (or `data`); with no rate in the files it is no longer empty.
- Cala: **a single recording folder is named after the folder in the setup page's session row**, not ".".
- Cala: **a recording's opening warnings travel with the run.** A file cut short (fewer frames than its header declares), dropped-frame index entries, files without an `idx1` index (every one is named now, not only the first) and a `timeStamps.csv` whose rows differ from the frames were shown at load only. The run record's `input` now carries `warnings` and `timestamp_rows` (per session for a multi-session recording), so they are in the run file and in an export's `meta_json.run`, where frame-index alignment with timestamps or behaviour can be checked. No results change.
- Cala: **a project folder that cannot be read is an error, not a new project.** Opening an animal folder whose `calab-project/` fails to open for any reason other than not existing (a permission error, a stale handle on a network share or external drive) used to be treated as a folder with no project, and the next save wrote a fresh project file and index over the existing ones. Now the open fails with the browser's message and nothing is written. Also: a config file that cannot be read shows a refusal, and a failure to start a `?live=` run shows on the start screen, instead of the click or load doing nothing.
- Cala: **"Export for CaDecon" says how many cells CaDecon can use from live traces.** A Discover-only run or a live stream exports the traces Discover solved as it read: non-negative (no signed traces) and NaN before each cell was found, and CaDecon skips every cell with a NaN sample, while the button said "N cells". For such a result the button now counts the cells without gaps in the exported frames ("k of N cells usable") and its tooltip says the traces are live ones and that Extract gives complete ones. The trace values are unchanged. A solver that returns no signed traces during Extract is now an Extract error instead of a console warning with clipped traces in the export; Extract on factors stops at the first failed trace write and checks the frame count of the job.
- Cala: **cancelling Extract on factors, or a Restart, during the read of a factor file no longer hangs the compressor.** The window pool waited for an answer nobody would send, so the next Extract on factors stayed at 0 frames and every later run's factors waited for ever. A reset or a lost helper during the read now leaves the pool ready for the next job. A new run waits at most 10 s for the last run's compression to stop; past that it runs without factors and says why. A GPU give-up ("No factors: the GPU was lost") that a Restart overtakes no longer lands on the new run, and is still reported when its files cannot be removed. On a `?factors` live stream, Extract's wait for the last windows now ends with the same 120 s watchdog as the Final settle's.
- Cala: **GPU motion correction that fails goes on on the CPU, never on black frames or a lost run.** A GPU object the device refuses (out of memory, a limit, a pipeline that does not build) gave all-zero registered frames recorded as GPU motion, and a GPU lost during a run (a driver reset, sleep/wake) stopped the run. Each GPU motion batch is now checked for GPU errors and a lost device before its frames are used; on a failure the run continues on the CPU from that batch (a batch whose GPU readback failed is warped again on the CPU from its shifts), in Discover and in Extract. The run record says `wasm-failed` (`runtime.motion_backend`, and Extract's `motion_backend` in `stages`). Results on a working GPU are unchanged.
- Settings forms: **text you are typing in a number field is no longer replaced** when a value arrives from elsewhere (the microscope the recording names, the project's values, a preset). A value that arrives updates a field only while you have not touched it; a committed edit already won over later values.
- Cala: **the Final settle's "Cells still moving" reads as not measured (a dash) when no cell had a noise estimate, not `0 / 0 ✓`; a zero-width time window ("Last N" at stream time 0, a brush click without a drag) no longer breaks the Curve's plan line and the inspected marker; the CaDecon export honours a session's frame range.** Display and export-writer guards only; today's exports do not change.
- Cala: **the Final settle no longer ends early with nothing settled because a look-back worker was just started.** A look-back worker started for a run (worker 0 after the workers were released, or a settle-pool worker) could get the slow worker's first request before the main thread's `begin`, refuse it ("look-back is not set up for this run") and stop look-back for the run, so the settle fed no frames. A started worker now gets its run, with the run's params when they are known, before its port to the slow worker; a request that comes before its run's `begin` waits for it; and a worker given a new run never solves with an earlier run's params. The settle pool on a recording's factors also gets the run's params, which its factor servers need.
- Cala: **a repeatable Final settle on the factor pool goes on after a look-back worker fails.** In a repeatable run, answers are observed in request order; when the oldest request out failed (an error, or no answer within 60 s) while later answers waited behind it, the settle stopped at "settling" until **Stop settling**. The waiting answers are now observed and the settle goes on; the failure is in the run record's `repeatable_result` drops (`worker-failed` or `lookback-timeout`), as before. A run without failures is unchanged.
- Cala: **the run file tells the truth when a result fails to write.** A session is marked `written` in `calab-run.json` only after its `cala-export.npz` is on disk. When a write fails (quota, a revoked folder permission), the session whose file failed, and in a Joint run the sessions after it, are `failed` with the cause and no path or cell count; before, a Joint run marked its first session failed and kept a path to the missing file. When the project files (`calab-project.json`, the index) cannot be updated after a run file is written, the run page now says so under the session status instead of ending "Done" silently.
- Cala: **a live stream that ends exactly where a warm-up read ends no longer stops with an error.** When the stream ended on a calibration read boundary (64, 128 or 192 frames at the default 10 s warm-ups), the calibration was never finished and the run stopped with a TypeError instead of processing its frames; when it ended on a motion warm-up batch boundary (possible with a motion warm-up longer than the preprocessing one), the motion template was built from the first processed frame instead of the warm-up. Both warm-ups now finish on the frames the stream sent, as a recording of the same length does. Recordings and streams that end mid-read are unchanged.
- Cala: **start and export failures reach you.** A Run on the setup page or a Restart that fails before the run starts (the project folder gone, permission revoked, a full disk) says why beside Run instead of doing nothing. A session of a plan whose recording cannot be opened stops the run with that cause (on the setup page and in the run file) instead of keeping the previous session's recording facts on screen. Dismissing the Save dialog of an export no longer counts as an export, so leaving the run still asks before an unsaved result is dropped. A stream's export that leaves out the live traces (they are for other cells than Extract's) says so in `meta_json.notes`.
- Cala: **a failed cell-discovery worker stops the run instead of hanging it.** An error of the slow worker (a throw it caught, or a crash, also before its first status or during the Final settle) used to leave the run waiting for ever at the end of Discover for a final library that never came, so an unattended plan stalled at that session; a crash before the first status could instead read as "no cells were found". It now fails Discover with "Cell discovery failed: …": the run stops, History gets an error line, the run file is `stopped` with that reason and the session marked failed, as for any failed stage, and the next Run starts fresh workers. A stopped run's reason now carries the stage's error message ("Discover stopped with an error: …"). A flat-field estimator whose WASM failed to load now reports it (the flat-field panel and a History warning) instead of going quiet; the run still goes on without new maps.
- Cala: **seeding registers the new session with the run's own session settings.** Placing a past run's footprints searched with the Miniscope V4's pixel lengths (±40 px, a 15 px low cut) whatever the microscope; it now uses the run's µm-scaled session registration, as Joint runs do (±64 µm and a 24 µm low cut: on a V3 at 1.0 µm per pixel ±64 px, not ±40). Results on a V4 at 1.6 µm per pixel are unchanged. A seed source with a non-finite centre, a radius outside [0, the frame's diagonal], a skirt block outside its grid or a non-finite skirt value is refused when it is read. Developers: `seed::align` takes the session settings; the unused crop-origin path is removed (`SeedSource.setOrigin`, `SlowLoop.seedFrom`'s origin arguments, `Placement`'s origins, `SeedWire.sourceOrigin` / `origin`, `cropOrigin`).
- Cala: **a cell's filtered footprint no longer depends on which other cells were built with it.** The footprint library filtered several far-apart footprints on one frame-sized canvas, assuming the flattener's low-pass is negligible beyond 6 σ; it is not (about 0.1 % of its peak there, along the image axes), so each cell's column and moat carried a little of the others (up to a few 1e-4 of the column's scale), and differently from one library build to the next. Every footprint is now filtered alone, on the window of the frame that holds it and its moat: the result is the same bit for bit whatever else is built, and a library build filters about twice as fast. Frames are flattened as before. Cell counts, precision, recall and trace correlations are unchanged within seed noise (`tools/cala-eval/results/2026-11-29-flatten-tail.md`). An Apply or seeded run's library rebuilt from an export is now bit-identical to the run's (`qc_eval --apply-self-check`), so the rebuild check's packing allowance is removed. Developers: `LinearFilter::reach_px` is gone and `LinearFilter::apply_window` is new (default: the whole frame). `seed::packing_bound` and `seed::LowpassTail` are gone, and `seed::check_rebuild` takes no filter.
- Cala: **setup and run page polish.** Run is held, with the field to change shown, on half-entered optics (a sensor pixel size without a magnification, or the reverse: the run used to ignore them and assume the Miniscope V4) and on a background ring or tile margin the engine would refuse; both used to show only after the page had switched to the run page. The Run button's tooltip names the stages that will run, and the Speed fact reads "Live" for a live stream (its input rate paces it). A plan that does not start says why (the plan's error, the unreadable project file, an empty plan) instead of always blaming the results folder. Keyboard focus moves to the page title when Run opens the run page, and into the session portrait while it is open (back where it was when it closes). The Fun touches switch stays on screen on a phone-wide run page (the header actions wrap). A seeded run's alignment on the run page shows how the tissue moved (the negated shift, and for a rotation the negated angle: "shift 7, -11 px" where it read "shift -7, 11 px"); the run file's `alignment` values are unchanged.
- Cala: **the fun touches keep to the rules.** The hidden Synthwave theme no longer puts a glow on the field-of-view outlines (only the Neon scheme does; the theme never changes the overlay). The session portrait is no longer rebuilt over a saved result with the last run's figures (it shows only for a run on the run page and closes when you leave it), and its onset counts are taken a slice of cells at a time so a large library does not hold the page when Extract ends. The portrait's Save PNG carries only "Cells found" (QC fails included) and the recording and run time, with a line saying the colours are display estimates; "Most active" stays on the on-screen card, labelled an estimate. The Cells and Speed figures on the run rail show each 2 Hz reading as it is, no longer eased between readings. Display only: no result changes.

- Cala: **an export says which QC it holds, and waits for Extract's QC.** Extract's QC is computed after Extract finishes; a manual Export clicked in that moment wrote the provisional live verdicts unlabelled, and a failed Extract QC only went to the console and left the verdicts provisional for good. Export (.npz) and Export for CaDecon now wait ("QC finishing…") until Extract's QC of the result lands. If it fails, the run rail says so beside Export (the reason in its tooltip), the QC tab's note reads "Extract's QC failed; these are the live estimates of the session", the event log gets a warning, and the export goes ahead with the provisional QC. The `.npz` names its QC in `meta_json.qc_basis` (`extract`, `discover` for a run with no Extract, `provisional`, or null without QC), and the run record gains `qc_basis` (the QC the run's exports carry).
- Cala: **an export whose Extract read the factors (the default on a GPU) has its field-of-view images again**, so the viewer shows them and a run seeded from it is aligned to it. The factors hold no frame before the background floor, so `fov_mean` and `fov_max` are taken over Discover's frames; `fov_images.pass` in the export's meta says which pass (`extract` or `discover`) fed them.

- Cala: **a repeatable run no longer claims its guarantee after dropped look-back or settle work.** `settings.repeatable_result` now lists `lookback-timeout` (a look-back or settle request got no answer within 60 s and was given up) and `worker-failed` (a look-back or settle worker answered with an error), each with the stream frame, and `repeatable` is `false`.
- Cala: **the engine checks the settings' ranges too.** Resolving the run parameters refuses a value outside the range the setup page and config files allow (the schema's own minimum and maximum, one source for both), a non-finite number, and a footprint diameter outside 4–64 px however it was derived (for example a cell body and microscope that give too few pixels on one session of a plan), naming the field. `qc_eval` flags and `--params` files go through the same check.
- Cala (developers): **`compute.batch_frames` is gone.** A run's batch is always 8 frames (`PACE_BATCH`), the size the pacer, the apply barrier's lag and the repeatable flat-field lag count in; a config file that set another size read at the wrong speed. A file that still sets it loads with the key listed as ignored.
- Cala: **a config file or a past run's export sets the Speed block, and a run's params name only what ran.** The Speed block (mode, Fixed target, curve preset, Auto budget) is now the run parameters' `compute.speed`: **Load config…** sets it (a file that sets any Speed field sets the block; its missing fields take their defaults), Save config and project defaults keep it, and a run's `config.resolved.compute.speed` is the speed the run started at (Max on a live stream). Loading a run file or an export restores the Speed block that run ran at, so it starts the same run; before, the Speed block stayed as it was and a paced run reloaded unpaced (or the other way round) while its record said Max. Fields the app does not apply (`compute.visit_workers`, `compute.settle_pool`, `export.pass_qc_only`, `input.crop`, `motion.nonrigid`, `factors.mode`) are no longer recorded as the run's values: a start sends their defaults, the setup page names a loaded file's value for one as not used, and the run record lists it under `overridden`. **Also pin what the data set** no longer pins the frame rate: it belongs to the recording, and the app's clocks read the open recording's. **The params fingerprint changes for every run** (`config.fingerprint`, the run index): it now covers the target speed (`compute.speed.mode` and the one field that mode reads), which changes results, so runs before and after this change never share one, and a paced and a Max run no longer do. The schema marks those fields `x-affects: results`. The engine's output is unchanged.
- cala: picking a folder or files that yields no readable files (for example a folder of symlinks) shows an error instead of doing nothing.

- Cala: **live peak SNR reads clean cells much closer to Extract's value before Extract finishes.** While Discover runs, and until Extract's QC replaces it, each cell's peak SNR, low-SNR flag and pass are measured the way Extract measures them: over the current session so far (from the session's start, or the first frame the trace view holds), on Discover's traces, with the same statistic. Before, they came from the QC monitor's last 60 s, and a clean cell that was quiet for a minute could show "low SNR" (on the PI's Samara Joint run the population median read 5.8 on the last minute against 15.2 on the whole session). On a sim, cells below 5 before Extract (all of which pass after it) drop from about 4 % to about 1 %; the live value still reads lower than Extract's (about two thirds), because Discover's traces are not Extract's. Cells are refreshed round-robin within a fixed budget of trace samples per snapshot: in a 10-minute session of 400 cells each about every 30 s of recording, less often in long sessions, where the values move slowly. All cells are refreshed at once when Discover ends. Until a cell has a minute of trace in the session (a new cell, the first minute of a Joint session), its last minute stands as before. The run history's SNR median and pass fraction, and the QC that a Discover-only run or a live stream exports, follow the same definition. The Cell tab's SNR tooltip says which frames the value was measured on and that it settles at Extract. The engine's own uses of its window SNR (duplicate tie-break, footprint error) are unchanged. Diagnosis: `tools/cala-eval/results/2026-11-28-live-snr-span.md`.
- Cala: **the tick on the SNR bars is now labelled as the pass threshold, and the median of all cells is marked too.** The dashed tick on the Cell tab and QC table bars was the pass rule (peak SNR at least 5), explained only in a tooltip, so it read as a population average. The threshold is now a dashed tick with a visible key ("pass ≥ 5", also "pair > 0.8" and "flag > 0.2" on the other bars) and the median over the run's measured cells is a small triangle under each bar (tooltip: "median of N cells: 18.3"), computed once per QC update. The key sits in the QC table's SNR header, under the Cell tab's threshold bars and over the top-SNR list. `Meter` in `@calab/ui` gains `median`, `targetTitle` and `medianTitle`.

### Removed

- Cala (developers): **concluded cluster-replay switches and an unread setting.** The params fields `discover.cluster.admit`, `discover.cluster.carry`, `discover.cluster.iters` and `scales.adapt`, the `own` value of `discover.cluster.sign`, and their `qc_eval` flags (`--joint-admit`, `--joint-carry`, `--joint-iters`, `--joint-sign own`) are gone; each was measured and not adopted (`tools/cala-eval/results/2026-11-17-cluster-replay.md`, `2026-11-18-replay-stage2.md`, `2026-11-18-joint-l1.md`), and no estimator ever read `scales.adapt`. Results at every remaining setting are unchanged. A config file that still sets one of the removed fields loads with that key listed as ignored; one that sets `discover.cluster.sign` to `own` is refused.
- Cala: **the session setup screen and the plain folder open.** The **Multi-session run** and **Open animal project** buttons, the session list and its own results layout are gone; every folder opens through one path as a project (see Changed).
- Cala: the single-worker pipeline (`?pipeline=0`) is gone; every run uses the frame, motion and trace workers. That path had no flat field, look-back, Final settle, Extract or factors. A `?pipeline=` in the URL is ignored and the run record lists it under `url_flags.other_flags`; older records that list `pipeline` under `url_flags.flags` still open.

### Changed

- Cala: **the Compute tab reads as four sections**: Speed, Workers, Background jobs and Time per frame (folded), under one heading style. Compress and History review are rows of figures (windows, workers, fps and size; how often, reviews and cells added), with the finer figures on hover. The CPU thread count appears once, in the Workers heading. The Speed control's Visit rate gauge leaves the run page, where Discover's panel shows the visit rate (the setup page keeps the gauge); the sentence saying when the visit rate holds the speed down stays. Display only: no change to the run, the run record or the export.
- Cala: **the Run tab shows the progress, then the plots.** Errors and warnings sit at the top of the tab. Step headers give the name, state and percent (the rail gives the speed and the time left); the rows that repeated the stage bar are gone (Final settle's frames re-read, Extract's frames solved and speed). Discover's panel starts with a **Visit rate** meter (target tick, allowed band shaded, amber with a warning when the run is held). The Results section folds into Extract's line: its status, the **Extract** / **Extract again** button and the hints; Stop Final settle and Cancel Extract are on the rail only. The inspected-time chip sits in the header of "Over the recording". Display only.
- Cala: **the run screen puts each thing in one place.** The right-hand tabs are Run, Cell, QC, History, **Compute** and **Settings**, with Correlation, Flat field and Raw file under More. Compute holds the Speed control, the worker squares, the compress and history-review lines and, folded, the time per frame (the Timing tab's rows). Settings holds Settings used (opened), the seed line and the recording's facts (the Recording tab's). The run rail shows the machine in two lines under the figures: the CPU threads as squares filled with cala's busy workers beside Memory, then the GPU with a chip per job on it; this replaces the rail's Workers busy figure and the Compute block's header and machine lines. Restart sits with the rail's pause and stop buttons; the Run tab's own buttons are gone. Display only: no change to the run, the run record or the export.
- Cala: **the run rail keeps one height through the run.** When no stage runs, **Export ▾** sits in the buttons' slot beside Restart instead of on a row of its own; "Includes the run record" is the menu's first line, and the export's progress or failure is one line beside the button. The line under the stage track names the running stage's time left and the whole run's ("frame 3,928 / 9,600 · Discover 26 s left · whole run about 2 min"), and "finished" with the run time when done. An error or warning (the run's, cell discovery's, the reservoir's, the recording's such as a missing frame rate) shows as one line in the rail with its icon; the full card stays in the Run tab. Speed shows the running stage's speed in every stage. The Visit rate figure leaves the rail (its held ⚠ is on Speed); Cells takes the wider column with a longer sparkline and says its state in a word (still finding, converged, set frozen, final). Display only: no change to the run, the run record or the export.
- Cala: **the run screen's user guide and polish.** The user guide's "The screen" describes the new layout: which question each place answers, the rail, and the Run, Cell, QC, History, Compute, Settings and More tabs; `screenshot.png` shows the new run screen. Polish: the Run tab starts with Progress (its "Run" title, which repeated the tab, is kept for screen readers only) and "Over the recording" takes the tab's one heading style; the Settings tab no longer repeats each value as a chip above its row; the Extract hint shows only beside an Extract button that can be pressed; on a phone-wide window the GPU's name and chips stay beside their label, the status line is a step smaller, and the scale bar no longer covers the frame readout. Display only.
- Cala: **the final settle on stored factors uses the window engine by default** (`settle.on_factors.engine`, was `frame`; the frame engine stays selectable in a config file). A live stream's Final settle, and a recording's with `?factors=file`, step one factor window at a time instead of one rebuilt frame at a time: about 1.7× faster in Chrome on the workshop recording (about a third of the visits, spread evenly over the tiles), and close pairs slightly more correlated. The settle step shows "Refining visits per window" in place of "Visits per frame". A settle that reads the recording's file feeds frames as before. See `tools/cala-eval/results/2026-11-30-settle-window-app.md`.
- Cala: **the visit-rate gauge is named "Visit rate"** (it said "Refinement") on the run rail, the Speed block and the run's speed text, and the work-history legend says "Final settle" where it said "end settle". Display only; history keys, run-record and export fields are unchanged.
- Cala: **the point-spread σ belongs to the microscope, in µm.** **Point-spread σ** (`scales.psf_sigma_um`, Advanced) is the imaging's blur at the sample; the microscope presets set it (Miniscope V4 2.4 µm, which is the old 1.5 px at full frame; Miniscope V3 2.5 µm, an estimate from its optics) and it resolves through the µm per pixel like the other lengths, so a V3 now traces footprints at 2.5 px instead of 1.5 px and a V4 at 2 × 2 subsampling at 0.75 px. With no σ set the run takes the V4's 2.4 µm through its optics (1.5 px with no optics, as before). A σ under 0.6 px or over 8 px at the run's pixel size is refused at its field. `scales.psf_sigma_px` stays as a pixel override (Internal; `null` by default), so a config file, run file or project default that set it runs as before. The run record gains `params.psf_sigma`: `px`, `um`, and `source` `preset`, `override` or `scaled`, with the layer that set it. `qc_eval --scope <id>` also sets the preset's σ. Results on a V4 at full frame, and with no optics, are byte-identical; results note: `tools/cala-eval/results/2026-11-30-psf-per-microscope.md`.
- Cala: **the motion search is a tissue distance, and a frame is taken as binned only when it is a whole fraction of the sensor.** **Largest shift** is `motion.max_shift_um` (24 µm, 15 px on a Miniscope V4) and the non-rigid **Largest patch shift** `motion.nonrigid.max_patch_shift_um` (4.8 µm), resolved through the microscope's µm per pixel like the other lengths: a V3 (1.0 µm per pixel) searches 24 px, a V4 at 2 × 2 subsampling 7.5 px. A search under 1 px (0.5 px for a patch) is refused at its field. With the sensor width known and no binning given, the binning is the sensor width over the frame width only when that ratio is within 3 % of a whole number of at least 2; any other width is a crop at binning 1 (a Miniscope V4 picked by hand for a 400 px crop is 1.6 µm per pixel, not 3.2), and the footprint readout says which binning it took. With no microscope set, a frame that is a whole fraction of the assumed V4's 608 px sensor, or wider than it, gets a warning on the footprint readout and the Field of view tile. **Params version 6:** version 5 `max_shift_px` and `max_patch_shift_px` become µm at the layer's own optics (else the V4's 1.6 µm per pixel) as files, run files and project defaults are read. Results on V4 pixels are byte-identical; results note: `tools/cala-eval/results/2026-11-30-motion-search-um.md`.
- Cala: **Live activity is on a fixed scale.** Each footprint pixel is lit by what its cell adds to the image (the largest trace value since the last update × the footprint's value there) on the fixed display range of the **Bg removed** view whatever view is shown (so a flash looks the same in every view), instead of against each cell's own running peak. A dim cell looks dim, a bright one bright, and a cell whose transients shrink gets dimmer; Refit or a typed range on Bg removed changes it. The fill follows the footprint pixel by pixel and has no threshold; the legend reads "added light: 0 … Bg-removed range". The choir's notes and the Onsets strip are unchanged. Overlay only: the data and every result are unchanged.
- Cala: **the background lengths and the footprint smoothing are lengths in µm of their own, not multiples of the cell diameter.** The flattener σ (`scales.flatten_sigma_um`, 32 µm) and the background ring (`discover.ring.inner_um` / `outer_um`, 19.2 / 32 µm) are Advanced settings in µm, resolved through the microscope's µm per pixel; the footprint smoothing (`scales.smooth_sigma_um`, 1.6 µm, internal) follows the optics, not d / 10; the default tile margin follows the ring (max(24, ⌈1.2 × outer radius⌉) px). The cell diameter is then a detection scale only, so changing it no longer moves the level a footprint is measured above, which made the published footprint size follow the guessed diameter on real data. At the default 16 µm footprint every length is the same number of pixels as before on the V4 and V3 presets, so default runs are unchanged. **Params version 4:** `scales.flatten_sigma_per_d` and `discover.ring.{inner,outer}_per_d` are gone; older config files, run files and project defaults are migrated as they are read (each multiple × the layer's footprint diameter in µm). Results note: `tools/cala-eval/results/2026-11-29-background-lengths.md`.
- Cala (developers): **the engine's internal tissue lengths are in µm.** The motion corrector's DoG low cut, template drift search and non-rigid patch outlier bound, the session re-registration's translation search and band-pass, and the held-out score's placebo tiles are µm constants converted with the recording's µm per pixel (`crates/cala/src/params/engine.rs`); a session translation is left to the per-frame corrector within two thirds of the corrector's own search. `SessionAligner` takes the run's resolved params. On a Miniscope V4, or with no optics (an assumed V4), nothing changes; on a V3 (1.0 µm/px) these lengths are 1.6 times as many pixels (`tools/cala-eval/results/2026-11-28-um-constants.md`). Saved params keep their pixel fields.
- Cala (developers): **the history review's distances follow the cell diameter.** The review (`?review=N`) sized its patch, search disk, shape bounds, background distance and candidate merge radius for 10 px somata whatever the recording; they are now multiples of the run's footprint diameter (`HistoryReview` takes the run's resolved params, `ReviewConfig::for_cell_diameter`), so a V3 or binned recording is reviewed at its own cell size. At a 10 px footprint (the Miniscope V4 default) nothing changes (`tools/cala-eval/results/2026-11-28-review-follows-d.md`).
- Cala (developers): **the history review's scan step follows the cell diameter.** The review (`?review=N`) scanned a 4 px grid at every footprint diameter, so below d ≈ 9.4 px some pixel positions were farther than the 0.3 d shape bound from every grid spot and a missed cell peaking there could not be found (at d = 5, 7 of 16 positions). The step is now the largest, up to 4 px, at which every pixel is within reach of a spot: 3 px for d from about 4.7 to 9.4, 1 px below. At d ≥ 9.43 px (the Miniscope V4 default of 10 included) nothing changes (`tools/cala-eval/results/2026-11-28-review-follows-d.md`).
- Cala: **the slow loop's cluster-store reach and zone guard follow the cell diameter.** A visit's zone guard (2⌈0.2 d⌉ px, at least 4) and the cluster-store reach (⌈0.2 d⌉ px) scale with the footprint diameter, so a microscope with a different pixel size gets margins of the same physical size; the refinement disk keeps its fixed 2 px growth, because scaling it cost recall at 16 px. Results at a 10 px footprint (a Miniscope V4 at the default cell size) are unchanged (`tools/cala-eval/results/2026-11-28-margins-follow-d.md`).
- Cala (developers): **the slow loop's lengths in cell diameters have names.** The multiples of the footprint diameter d that were literals (the same-spot radius 0.5 d, the seed disk 0.75 d, the detection, smoothing and coarse blurs d/4, d/10 and d/8, the noise-correlation scale d/4, the split separation 0.3 d, the free bump d, the churn reach 3 d) are named once in `crates/cala/src/discover/scales.rs`, and the fast loop's moat block, moat reach and flattener reach are named constants. Results are bit-identical.
- Cala: **settings are chosen on the setup page, and Run starts the run page running.** Opening a folder (one recording or an animal's sessions) or connecting to a live stream shows one setup page for all of them: the sessions with their results, the **Settings** (config files, the schema-rendered fields, project defaults, **Speed**) and **Run** (one session) or the run plan with **Run plan** (several sessions). Nothing is opened or run before that click; the run page then opens and runs at once, and it has no pre-run sheet: **Settings used** at the top of the Run tab shows what the run asked for and where each value came from, read-only (**Find new cells** still applies at once). **Change settings and run again** and **Back to setup** return to the setup page with the settings kept; a saved result's **Run again with these settings** opens it with that run's settings loaded. With several sessions **Save as project defaults** now works before a run, and a session with settings of its own is marked in the table. If the recording or stream cannot be opened, the setup page says why and no run is left going. `?live=<url>` still connects and runs at once.
- Cala: **repeatable runs are repeatable on real recordings with a flat field.** A repeatable run at a target speed feeds every batch to the flat-field estimator and puts each new map in force a fixed 128 frames after the batch that made it, rather than whenever the map arrives (it waits for a late estimator; at Max nothing changes). Look-back requests name the flat-field map and the back-state snapshot in force at the batch they were issued at, and are preprocessed with exactly those. Two runs of a 10,000-frame workshop recording at 30 fps now end with identical footprints and Extract results. In the Final settle each visit worker queues up to two visits, which brings that recording's Final settle from about 1.65x to about 1.4x the time without repeatable.
- Cala: **the Final settle of a repeatable run is repeatable too.** Its look-back answers are observed in the order they were requested, so each request is served by the same look-back worker on every run (a worker's trace solve starts from the frame it solved last), and its tile visits are applied in the order they went out at fixed points in the settle's frames, waiting there for a late one. A run at a target speed now ends with the same footprints and Extract results on every run. At Max, for live streams and with Repeatable off, the Final settle is as before. On a long recording at a target speed the Final settle takes longer while it waits for late tile visits (about 1.65x on a 10,000-frame workshop recording at 30 fps; no measurable cost on a 1,000-frame clip).
- Cala (developers): **`qc_eval --motion` registers rigidly, like the app.** Bare `--motion` now runs the motion corrector with the run's params (`/motion`, whose non-rigid refinement is off, as in the app) instead of also turning on non-rigid patch registration, so motion-arm numbers measure what the app does. `--motion nonrigid` gives the old behaviour (byte-identical to earlier runs) and `--motion rigid` forces rigid over a params file; the legacy preset still sets non-rigid. Runs without `--motion` are unchanged. Measurement: `tools/cala-eval/results/2026-11-28-qc-eval-rigid-motion.md`.
- Cala: **durations are seconds at the recording's frame rate.** The slow loop's event, event-memory, probation, cooldown, statistics and churn times, the motion template's time constant, look-back horizon and Final settle cap were counted in frames tuned at 20 fps; they now convert at the recording's frame rate (or the frame rate override; a live stream's is the rate frames arrive at), and the engine's per-frame tracker rates (noise map, motion statistics, non-rigid smoothing, evidence ledger) became time constants. Settings whose frame count is itself the quantity are frame counts: the calibration (`preprocess.warmup_frames` 200), the background boxcar (`preprocess.background.boxcar_frames` 5), the motion template's refresh and warm-up (`motion.template_refresh_frames` 20, `warmup_frames` 200) and the factor window (`factors.window_frames` 600); params version 5 migrates a version 4 file's seconds for these to the frames they ran at. Results at 20 fps are unchanged. A recording without a frame rate (no usable `timeStamps.csv` or `metaData.json`) no longer runs at an assumed 20 fps: the setup page holds Run ("Set the frame rate: the files don't record it") until the frame rate override is set. The override field sits under the Data card's facts for every recording (a file's wrong rate can be replaced too), marked only while a recording without a rate leaves it empty. `qc_eval` reads the rate from the recording (`--fps` overrides) and runs its QC at it. See `tools/cala-eval/results/2026-11-28-durations-follow-fps.md`.
- Cala: **a single recording is a project with one session.** Whatever is opened (a recording folder, an animal folder of sessions, files picked one by one, a recent project, a live stream) becomes a project through one path and writes the same files. A recording folder opens on its pre-run sheet; **Run** writes `calab-project/calab-project.json` and the run's `calab-run.json` before the first frame, then Discover, Extract and the export go into `calab-project/runs/<run id>/` (a zip without the File System Access API). **Project** in the header shows its table. **Restart** after a run ended starts a new run. A live stream is a one-session project with no folder: its run starts on connect and downloads as a zip when it ends, with the live traces (or, on a factor run, Extract's) as its result. Analytics: a new `project_opened` event (session count, live, existing project); `mode` is the plan step's kind, so a single recording reports `separate` instead of `single` (`docs/analytics.md`).
- Cala: **dark theme.** A system / light / dark toggle at the top right of every cala screen; system follows the OS setting, and the choice is remembered in the browser. In dark the page, panels, text, stage hues, status colours, work-kind colours and every chart (History, convergence, time strip, Workers, traces, correlation) switch together, and charts redraw on the switch. The image and its display range are unchanged; overlay colours keep their roles. The dark token set lives in `packages/ui/src/styles/tokens.css`; a later theme is one more token block. Admin follows the OS setting as before; CaTune, CaDecon, CaBaNA and the landing page stay light for now.
- Cala: **a recording's Discover at a target speed is repeatable in its timing.** The slow worker hands out tile visits and look-back requests (need-driven and Background settle) only at batch ends and applies what comes back two batches later, in the order it went out, waiting if something is late; libraries are published at batch ends only and the fast loop adopts each at the frame it is stamped with. At Max, for live streams, and from the first batch a run drops at a target the machine cannot hold, results apply as they arrive. Each look-back worker gets a request at every batch end, named with the library it is solved with, so need-driven look-back and Background settle re-read as many frames as before. Only with **Repeatable** on (off by default, see Added); the run record says `repeatable`.
- Cala: **Background settle is dosed per live frame, not per second.** Below Max, each live frame the slow loop observes earns re-read frames (climbing from 0 at the first library by one re-read frame per live frame every 450 frames, up to the cap), and the frames to re-read are picked at the end of each live batch; nothing in the dose reads a clock, so the same recording at the same target asks for the same frames on every run. The dose no longer backs off when the machine falls behind: re-reads wait in a queue (its size is `backlog` in the governor readout) and what is still queued at Discover's end is dropped. The Curve mode's shortest step follows the frame-counted climb (longer below 60 fps, shorter above). Results differ slightly from earlier releases.
- All apps: **shared design tokens** (`packages/ui/src/styles/tokens.css`): spacing steps, a type scale, two radii (3 px controls, 6 px panels), ground/surface/inset, three ink tiers that all reach 4.5:1 (the faintest grey text is darker), status inks and tints, and the cala stage hues, with the existing token names kept as aliases. Progress bars no longer pulse and their phase and status lines are plain sentence case; header details use tabular figures in the text face instead of monospace; buttons get a visible keyboard focus ring; cala's header writes dimensions as 600 × 600.
- Cala: **workers with nothing left to do are ended, which returns their memory before Extract.** Once Discover's final library is out, the cell model's worker, its footprint helpers and the look-back workers are ended (Extract solves with the library the page holds and never used them); the flat-field worker is ended once its last map of the run is out; after an Extract on factors, its compress helpers are ended. The next Discover start, back-fill or Extract starts them again. Only ending a worker gives its WASM memory back to the system. Results are unchanged.
- Cala: **colour roles.** Each run stage has one hue everywhere: Discover blue, Final settle plum, Extract orange. The run strip and step panels fill in it, and a finished stage is its full hue with a ✓ instead of green. Green now means only QC pass and other ok status, and the violet accent marks only selection and focus. The Discover blue is a little darker, so white labels on it reach 4.5:1 (`--stage-discover` `#1f75d7`). The Workers colours follow the stages: Read frames light blue, Find cells blue, Look-back teal, Final settle plum, and Background settle plum stripes; History draws Background settle dashed. These colours pass the palette check that the old pink failed. QC pills, the convergence chip and warning text use the status colours, and Converged carries a ✓. The motion badge is grey, with a warning tint and icon only when WebGPU failed mid-run. Joint-run id chips use Okabe-Ito with readable labels. On the image, QC pass is mint green, fail is coral and not measured is grey, and the selected cell has a 2 px white outline. All apps: a warning status dot is amber, not brown.
- Cala: **run rail.** One panel above the tabs holds every live figure of the run, replacing the run strip, the narrow stepper and tiles, the convergence chip, the Discover readout, the cell-count readout and the Speed headline. A stage track shows Discover, Final settle and Extract as one bar sized by expected duration (setup hatched at its start; done = its stage hue with ✓), with one line under it (frame n / total and the whole run's time left) and the pause, end, stop and cancel buttons as icons. Under it: **Cells** with a sparkline (range rounded up, never shrinking), **Speed** on a fixed 10–500 fps log meter with target and floor ticks, **Workers busy** of N (N is the most workers counted so far in the run and never drops; it grows once when the Final settle's pool starts), **Refinement** visits per frame on 0–0.5 with the target band, and **Memory** (WebAssembly memory of all threads, its limits in the tooltip). Exact numbers are in the tooltips; figures update at most twice a second. The Cells figure follows the live library through the Final settle, so it now matches the QC count at the end (the convergence chip read from History and lagged behind: 338 against 383); History's series is renamed **Cells at frame**, its count at each QC snapshot. Multi-session runs show a session ribbon above the track. A 1024 px window keeps the image and the column side by side; narrower windows stack the rail above the image.
- Cala: **Run tab restructure, and opening a recording no longer starts the run.** Opening a folder loads the recording and shows a **pre-run sheet** in the Run tab: Look-back, Final settle, Extract after Discover, Find new cells and Speed, with a **Run** button; Discover starts only on Run. Connecting to a live stream and the Start of a multi-session run or a project's plan still start at once. After Run the settings fold to one line of chips, marked "applies on Restart", that opens to the same fields. The running step shows meter rows on fixed ranges instead of sentences (Discover: cells waiting for data, look-back re-read, Background settle per live frame; Final settle: frames re-read, cells still moving, footprints settled, visits per frame; Extract: frames solved, speed, cells), updated at most twice a second; every other step is one line, a finished one in its stage colour with ✓, its result and its time ("✓ Discover · 383 cells · 0:48"). **Export** moves to the run rail as its one primary button once there is a result, with "Includes the run record" beside it. The multi-session **Sessions** block shows its mode as a chip, a meter of the results written and each session's state as a badge.
- Cala: **the slow worker's cluster stores take about half the time per frame.** Each cluster's running sums read the residual `y − model` the loop already computes and keep the ring-level and own-signal parts as a few numbers per member, folded in only when that member's footprint changes (`crates/cala/src/discover/cluster.rs`). Same estimator in a different summation order: results change at rounding level (like a seed change), stay deterministic and do not depend on the machine. Natively the slow worker's `observe` is 8–12 % cheaper; on the v3 sims recall, false cells, footprints and demixing are unchanged within their CIs (`tools/cala-eval/results/2026-11-28-mean-field-clusters.md`).
- Cala: **the slow worker's per-frame intake is about 30 % cheaper.** The running footprint statistics keep the residual every cell shares in one field and touch a cell's pixels only on frames where its trace is non-zero, and the ledger sums in eight lanes (`crates/cala/src/discover/fpstats.rs`, `evidence.rs`). Same estimator in a different summation order: results change at rounding level (like a seed change), stay deterministic and do not depend on the machine. On the v3 sims recall, false cells, footprints and demixing are unchanged within their CIs; in the app at Max the Final settle and Discover ran faster in both runs on the workshop recording (`tools/cala-eval/results/2026-11-27-mean-field-fpstats.md`).
- Cala: **one time strip for convergence, speed and work, and a Compute block.** The Run tab's convergence plot, the speed plot and the workers-busy-by-kind plot are one strip of three rows on one time axis (the History window: Whole run, the last 1 min to 24 h, or a brushed range), with one set of time labels under the last row and a Final settle column on its own axis (frames re-read) holding the settle's frames/s and work; it redraws at most twice a second. The work bands no longer start hundreds of frames late or stop before the end: each once-a-second reading is drawn as a step back to the one before, from where the first interval opened to the first reading after the last frame. The time labels no longer collide at the Final settle seam ("1,0001,000"). **Compute** groups the motion chip (GPU motion / CPU motion), workers busy, **Speed** and **Workers**; the worker squares are 28 px with the busy percent under the square instead of white figures over the fill, and the four-line caption moved into a **?** popover. Speed: the floor and max labels over the track never overlap ("no gain here" is the hatched zone's tooltip), at Max the thumb sits on the Max stop, **Curve** shows its plan over the recording in place of the track and **Auto** its time budget (a bar before the run, budget used during it) instead of "set by Auto" printed over the track, and the refinement sentences are a **Refinement** gauge on the rail's 0 to 0.5 range and band, amber while the visit rate holds the run. Discover's panel gains a **Lag behind reading** row (0 to 60 s of recording), the settle panel's own frames/s chart moved into the strip, and the disabled Pause button is gone once Discover is done.
- Cala: **narrow layout.** The side column's tab row is Run, Cell, QC and History, then **More ▾**, a menu of the diagnostics (Correlation, Flat field, Timing, Raw file, Recording) at every width; while one of them is shown, More carries its name. The row no longer scrolls sideways at 1280 px and below. A 1024 px window keeps the image and the column side by side; narrower windows stack the run rail above the image, and nothing scrolls sideways down to phone width: the rail's figures go to two rows of two, the view picker wraps and the image's frame readout moves above the zoom bar. Stacked, the tab's panel no longer spills out of its card. The workers-busy band of the Run tab's time strip reaches the playhead: the interval since the last reading is drawn from the work so far, where it trailed by a whole reading (about 15 s of recording at Max). The compression and history-review lines use the UI font instead of monospace.
- Cala: **diagnostics tabs.** **Timing** shows its times as rows on one fixed log axis in ms instead of four paragraphs: pipeline stages as dots, the fast loop, online QC and slow loop as bars from the mean to the max with the 99th percentile as a dot, the frame budget at the recording's frame rate as a dashed line, and the slow loop's counts as a grid with a meter of the frames dropped; it refreshes at most twice a second. **Flat field** has a state badge, a striped placeholder instead of a black square until there is a map, and a **First map** meter of the seconds seen out of 150; the storage note moved into a **?** popover. **Correlation** shows the plot's empty axes before **Compute**, a legend of its marks above the plot and its figures on one line; the introduction moved into a **?** popover. **Recording** shows its warnings as an amber line with a ⚠ icon above the facts, and writes the frame size as 600 × 600. **Raw file** shows the frame larger, with a play/pause icon button and the frame readout in tabular figures; its function is unchanged.
- Cala: **Cell and QC tabs.** The Cell tab shows the footprint, then the cell's QC metrics as bullet bars on fixed ranges with the rule's threshold as a tick (peak SNR on a log scale 1–100 with the pass tick at 5, neighbour r with the pair tick at 0.8, motion R² with the flag tick at 0.2; trace fidelity, crosstalk and overlap without a tick; footprint error and events per minute as figures), then the trace, which shades the frames before the cell was found; with no cell selected it lists the cells with the highest SNR, each clickable. The QC tab opens with a pass / fail / not measured bar whose buttons (and parts) filter the table, replacing the count sentence and the "failing only" box; each row has one status mark beside the id, an SNR bar with the pass tick and four key columns (flag reason, neighbour r, proj r, motion R²), with **Columns ▾** for the rest; figures are right-aligned tabular numbers in the UI font. The field of view's overlay legend is a chip with the colour mode's marks that opens the settings card; on a phone-wide image it starts folded. The display range is a grey colour bar between its editable end values with a re-fit icon; it still changes only when you edit it or press re-fit.
- Cala: at Max, the Run tab's Speed block now notes that results can differ slightly between runs (the settle pool's second look-back worker answers in varying order) and that a target fps with **Repeatable** on makes runs identical.
- Cala: **Discover's visit rate has an opt-in Auto schedule (the fixed 0.15 stays the default).** The engine's schedule (`VisitSchedule`, `crates/cala/src/discover/visitrate.rs`, shared with `qc_eval --visit-rate auto`) keeps 0.15 refinement visits per frame while visits find new cells and slides down a ladder to 0.0375 as new cells stop turning up (new cells per visit, never time or machine speed), and back up when they appear again; the cap (4/3) and the hold's floor (2/3) follow the target in force, on live streams too. The Speed block shows the rate in force; the run record keeps the schedule, its parameters and the target's curve (`work.visit_rate`). The fixed 0.15 is unchanged and still the default; `?debug&visitrate=auto` (or `qc_eval --visit-rate auto`) turns Auto on, `?debug&visitrate=off` turns the cap off. The run record says which schedule a run used (`work.visit_rate.schedule`). Measured (`tools/cala-eval/results/2026-11-26-visit-rate-auto.md`): 12–59 % fewer Discover visits, Discover a little faster (3–8 % in the app at Max, up to 19 % in qc_eval on a 30,000-frame sim), and a few fewer cells (recall −0.8 points on 9,600-frame sims, −1.7 to −2.1 points on a 30,000-frame sim, −5 % cells on real data).

### Fixed

- Cala: the Workers display files the Final settle under **Final settle**: a settle-pool worker's Final-settle answers were painted as Background settle (and counted in its total), and the settle's tile visits, library builds and publishing were shown as Find cells although the cell set is frozen then. The `?debug` readout's pooled Final-settle share is no longer clamped at one worker. Display only; the pipeline and its results are unchanged.
- Cala: **with the sensor flat field on (the default), motion correction no longer overestimates shifts.** The flat field's solve modelled each shift bin at its integer shift, so its gain map took a copy of the tissue's fine structure, and dividing that out made rigid shifts read about 4 % too long overall and 6–10 % late in a recording. The solve now models each bin's sub-pixel offset (`DitherFlatField`, `crates/cala/src/preprocess/flatfield.rs`). On the motion sims registration error falls from 0.071 to 0.048 px RMS (no flat field: 0.045) and the gain from 1.065 to 1.003 late in the run; cell detection is unchanged within its CI (`tools/cala-eval/results/2026-11-27-ff-motion-gain.md`). Flat-field maps cached in the browser by earlier versions carry the copy, so they are no longer reused: the first run per device estimates a fresh map, as on a first visit.
- Cala: the run record's `url_flags.*.in_effect` now comes from the same reading of the URL the app uses, so it says what the run did. A bare `?csettle` (or `csettle=1`) is recorded as in effect (it turns Background settle on over a saved cap of 0); `?flatfield=1`, `?gpu=1`, `?debug&smooth=1` and other values the app ignores are recorded as not in effect. Keys and format are unchanged.
- Cala: the run record now marks `?debug&visitrate=auto` as in effect (`url_flags.flags.visitrate.in_effect`); since the opt-in Auto schedule it was written as `false`, although `work.visit_rate.schedule` said `auto`.

## [py/v0.6.0] - 2026-11-27

Python package `calab` `py/v0.6.0` only; the web apps are unchanged (`v2.23.1`). It also ships the `calab` changes made since `py/v0.5.0` and listed under earlier releases (for example the `.calaraw` reader and the CaDecon warning on rectified input traces).

### Changed

- Python (`calab`): the bridge now opens the apps at <https://calab.miniscope.org> by default (app manifest `https://calab.miniscope.org/apps.json`; the old `miniscope.github.io` host still works and still reaches the bridge). `tune()`, `decon()` and `launch()` take `version="2.23.1"` to open a kept release at `/<App>/v2.23.1/`. `PAGES_BASE_URL` stays as an alias of the new `SITE_BASE_URL`. `CALAB_APPS_MANIFEST` and `app_url=` work as before.

## [2.23.1] - 2026-11-25

### Added

- Releases also deploy to the lab's own server, <https://calab.miniscope.org>, where every release stays reachable at `/<App>/v<version>/` (e.g. `/CaTune/v2.23.1/`) and `/<App>/` is the newest. GitHub Pages keeps deploying as before. The server build (`npm run build:site`) uses relative asset paths; sign-in links return to the page they came from on either host, and the `geo-session` and `donation` edge functions accept the new origin. See `docs/CONTRIBUTING.md`, "Releases and hosting".

### Fixed

- Cala: **a recording held below 16 fps by the visit rate can speed up again.** The visit-rate governor judged its speed in 1 s windows and skipped any window with fewer than 16 frames, so once it held a run below 16 fps (early in a recording, when visits are slow) it could never raise the hold again; a 3 h recording stayed at about 5 fps for minutes. A short window now stays open until it has 16 frames (#522).

### Changed

- Cala: **faster Final settle at Max.** The Final settle now earns its refinement visits per settle frame (0.4 visits per frame, `?debug&settlevisits=R|off` to measure), not from whatever time the slow worker had spare, so its visits no longer depend on machine speed (#520). On machines with 12 or more cores at Max, the settle on factors also runs a second look-back worker (the settle pool), stopped once the final library is built; the workshop recording's settle went from about 198 s to about 150 s with quality on the sims within run-to-run noise. Because the two look-back workers can answer in a different order, results at Max can differ slightly between runs; set a target fps for repeatable runs (#521). Timing instrumentation for the factor settle (#518).

## [2.23.0] - 2026-11-25

### Added

- Cala (`?factors=gpu`, the recording default): a recording's frames are compressed on the GPU (WebGPU) while Discover runs, in windows of the GPU compressor's length, and the Final settle and Extract read those factors. While the GPU's ring is full, Discover waits for it (the export's `compress_wait_s` and `compress_waits` say how long and how often); a GPU without progress for 30 s while Discover waits, a lost device or a browser without WebGPU gives the factors up and the run reads the file, saying why. The GPU holds the frames in a ring of two windows (1,200 frames: 864 MB at 600 px, 96 MB at 200 px), or a window and a quarter (750 frames) where that does not fit, plus about 0.13 GB of work buffers (32 MB each, so one batch's GPU submission stays short on weak integrated GPUs). It asks for no raised WebGPU limits: ring blocks hold as many frames as one buffer may (fewer for frames over ~668 x 668 px), and the work buffers halve until they fit; a frame larger than one buffer gives no factors and says which limit. The export records `compress_window`, `compress_ring`, `compress_backend`, `compress_wait_s` and `compress_waits`.
- Cala (experimental, `?factors`): a live stream settles and extracts on its own factors after it ends. Discover runs as before; the stream's export keeps the live traces (`traces_live`) beside Extract's and is format version 7. Exports without these fields stay at version 6.
- Cala (experimental, `?factors=file`): a recording's Final settle and Extract read the factors Discover wrote when they are complete, and re-read the file otherwise (never waiting beyond the last window). The Run panel and the export (format version 7, `settle_source`, `source` and their reasons) say which source each stage read.
- Cala: Extract on factors solves each window from the factors without rebuilding frames (the factor extractor of #437), on up to 6 helper workers at once (6 on 10 cores); a window where a pixel without data lies under a cell is solved on rebuilt frames as before. The traces match the rebuilt-frame route to about 1e-4, apart from each window's first frames (every window starts the solver cold). The export of a factor run records `extract_engine`, `factor_windows_projected`, `factor_windows_rebuilt` and `extract_workers`. On a 3-min 600 px stream Extract took 1.5 s on six workers against 24 s before.
- Cala: the compressor shares each window's tiles with helper workers (the compress pool): one worker while Discover reads on most machines, up to 4 after its last frame (3 on 10 cores), so a `?factors=file` recording's Extract can read its factors and a stream's wait for its last window is shorter. The factor files are the same bytes for any number of workers. Window files waiting for compression are capped (8 GB, or half of the storage the browser allows); past the cap the run's factors are given up and the file is read. The export of a factor run records the pool (`compress_workers`, `compress_workers_after`, `compress_behind_frames`, `compress_backlog_peak_bytes`, `compress_fps_after`).

### Changed

- Cala: **a recording compresses on the GPU and settles and extracts on its factors by default** (what `?factors=gpu` did); `?factors=0` turns factors off for recordings as for streams (no compressor; the settle and Extract read the file), and `?factors=file` keeps the CPU route (experimental). Without WebGPU, or when the GPU route cannot start, the run reads the file and the Run panel and the export say why. A GPU that makes Discover wait more than 10 % of its time (after each window from the third on, while the recording runs) gives its factors up and the run reads the file, saying how much it waited. A Joint run of several sessions has no factor route, as before. A recording's export is now format version 7 (`settle_source`, `source` and the compress fields); `?factors=0` exports as before. `?compress` alone on a recording is a GPU factor run too; `?factors=0&compress` gives plain tiles.
- Cala: the compressor starts each tile's sketch near the rank that tile kept in the previous window (at least 16, instead of 40 every window), so it rarely redoes a tile's SVD at a larger size. About 30 % less compute per frame at 600 px and 23 % at 200 px in WASM; what it keeps differs from before by less than two runs of the old compressor differ from each other. The factor files stay the same bytes for any compress pool width.
- Cala (experimental, `?factors=file`): when a recording's Final settle re-reads the file because the compressor is behind, the compressor stops and drops the run's window and factor files, so it no longer slows the settle and Extract (which reads the file too, and says why).
- Cala: **a live stream settles and extracts on its factors by default** (what `?factors` did); `?factors=0` runs a stream on Discover only, as before. What changes for a stream: every stream export is format version 7, with the live traces as `traces_live` beside Extract's `traces` and `traces_signed` (a stream whose factors were not usable exports as before, format 6); the factors take about 55 MB per 1,000 frames at 600 x 600 in the browser's storage (OPFS), with no free-space check, and a failed write ends the stream at Discover's library; `?compress` on a stream is a factor run (offset grids, no back-fill); `?compress&review` turns the default off and keeps the review (it reads plain tiles only). The compress worker exists on every page but `?factors=0`. Recordings compress on the GPU and use their factors by default (see above); `?factors=file` stays experimental.
- Cala (experimental, `?compress`): the compressor writes factor format v2 (plain tiles, two SVD power iterations, per-pixel discarded variance and valid share; v1 files still read), and the crate can cut and blend the frame on two offset grids. `qc_eval --factors-out` and the history whole-test read and write v2.
- **Share recording (cala):** the "CaLab team may contact me" checkbox is gone; signing in with an email already covers it. The lab server now keeps each sharer's sign-in email in a private `contact.json` next to the recording (from the edge function's `ingest_list`), so the lab can reach them later; it never goes into `donation.json`, NWB files or DANDI.
- **Cala: fixed Discover visit rate.** How many cells Discover finds depends on how often it revisits each tile, and that used to be whatever time was spare: about 0.2 visits per frame at Max and about 4.7 paced at 30 fps, so the same recording gave different cells on a fast or slow machine, or at another Speed. Discover now keeps it between a floor of 0.1 and a cap of 0.2 visits per frame, aiming at 0.15 (in `VISIT_RATE`; chosen from constant-rate runs on full-length sims and real data: recall levels off near 0.2, more visits add mostly false cells, and fewer visits leave the slow worker more time, so Discover runs faster; only the first ~2000 frames find cells a little later). The cap lives in the slow loop (a visit credit per observed frame, recordings and live streams); when the workers cannot reach the target, a recording's frame loop is held slower than the Speed setting and the Speed block says so ("Held at N fps to keep refinement at 0.15 visits/frame"). A live stream keeps the cap only (it cannot slow down). The Speed block's "max now" is the speed the run can reach while keeping that rate, not the frame loop's own top speed (which could read about 2x higher); the record keeps both (`max_fps_median`, `fast_max_fps_median`). The run record has the bounds and what the run achieved (`work.visit_rate`). `?debug&visitrate=off` restores the behaviour before; qc_eval has `--visit-rate R`. See `apps/cala/docs/stages.md`.
- **Cala: cheaper Discover visits, same results.** A visit's tests rebuild and re-solve nearly the same patch problem many times (the tile's model, plus or minus a cell, on a few backgrounds). The slow loop now skips cell pairs whose footprints are apart in 2-D, reuses the Gram terms, column dots and solves it already has within a visit, and finds moat levels by table lookup. Every visit's result is bitwise the same as before (236 visit jobs replayed from a 23,711-frame recording), and costs about 45% less once tiles hold 100+ cells (40–50% per visit late in the recording). qc_eval has `--capture-jobs DIR` and `--replay-jobs DIR` to time and compare visits between builds.
- **Cala: warm-started visit solves.** Each comparison in a Discover visit (a cell added or not, a pair merged or kept, a refined or split footprint) solves the patch model with and without the change on the same frames. Those solves now start from the unchanged model's solution, and so does a re-solve of the unchanged model itself, so every arm of a comparison starts from the same point and stops by the same rule. That cuts the solver's sweeps by about 45% and visits by about 6% (10–11% once tiles hold 150+ cells). The results are no longer bitwise those of a solve from zero, but the comparisons move by less than 0.002 of their noise scale and none of the 236 replayed visit jobs changed a decision. `SlowLoopConfig::warm_start` (on by default; qc_eval `--warm-start on|off`).
- Cala: cheaper visit jobs (encoded in one exactly sized pass, #514) and an exact library build (#516), both with bitwise the same results; the Final settle on the recording (`?factors=0`, or when the factors are not ready) waits for its final inputs and prepares the next look-back request ahead (#515).

## [2.22.2] - 2026-11-24

### Changed

- **Share recording (cala):** the data donation feature is now called "Share recording" / "shared recordings" in the UI, and deletion requests no longer show a personal email.

### Fixed

- **`donation_to_nwb.py`:** runs `dandi` from its own virtual environment, so the upload works without activating it.

## [2.22.1] - 2026-11-23

### Changed

- **Donate data (cala):** the form's descriptive fields (indicator, species, brain region, expression, preparation, behavior, strain / genotype, scope) are now click-to-open dropdowns with presets and an "Other…" entry for a custom value; before, presets only appeared while typing, and not at all in some browsers. New preset lists for expression, preparation, behavior, strain / genotype and specific scope models in `packages/community/src/field-options.ts`, for reuse by the other CaLab tools.

## [2.22.0] - 2026-11-23

### Added

- **Donate data (cala):** send a recording to the CaLab team from the Run tab, either public on DANDI (CC BY 4.0, citable, listed under 'Browse donated recordings') or CaLab only.

## [2.21.1] - 2026-11-23

### Changed

- Cala: **clearer Run tab, worker grid and pre-run settings for sessions.** The multi-session setup screen and a project's run plan now have **Discover settings** (Look-back, Final settle level), so they can be chosen before the sessions start; before, they were only in the Run tab, which appears after the first session has already started, with the Final settle level locked while Discover ran. The Final settle level can now be changed during a run: it applies from the next Discover start, which in a Separate run is the next session (the Run tab says "this run: X, next session: Y"). The Run tab is ordered as it is used: **Settings**, **Progress** (status, convergence, look-back and Extract lines, Speed, Workers), **Results** (Extract, Export); "Find new cells" sits under **More settings**, and "Extract after Discover" is shown as always on in a session run (which always Extracts). The work display's per-worker bars are now a compact grid of squares, one per worker, filled bottom up with one colour per job (each as tall as that job's share of the last second) and showing the busy percent inside, with a caption, a fixed legend and hover detail; its height is fixed, so it no longer grows when the first reading arrives. The single progress bar above the tabs is now a **stepper** of the three main steps, Discover → Final settle → Extract: each box fills with its own progress and shows its percent and frames/s, the running one has a coloured edge and moving stripes, finished ones a ✓, and steps that will not run are dimmed. The Run tab's Progress section has one panel per step with the same header (name, state, %, frames/s, time left) and bar: Discover keeps its convergence plot, the Final settle and Extract panels have a frames/s trace over the step and their facts (cells still moving, footprints settled; traces solved). The work display's separate Stages block is folded into these panels. Renamed labels (display only; history keys, run-record and export fields unchanged): work kinds Live → **Read frames**, Discover/Discovery → **Find cells**, Spare → **Idle**; Work now → **Workers**; convergence chip Settling → **Cells still changing**; Discover cells → **Find new cells**; footprint updates N → **footprint helper N**; project Chain selected → **Run selected jointly** (plan groups read "Joint: N sessions").

## [2.21.0] - 2026-11-23

### Added

- Cala: **look-back and the Final settle in Joint runs** (several sessions read as one recording, the default multi-session mode). With the Refine stage gone, a Joint run had no footprint refinement after Discover; now it has the same look-back, Background settle and Final settle as one recording. While Discover runs, look-back re-reads frames of the session it is reading only (from a session's first frame on, an earlier frame is never re-read; new WASM `SlowLoop.setLookbackFloor`). The Final settle samples the whole run as before (same plan and cap) and preprocesses every frame as its own session's, as Extract's replay does: the session's recorded re-registration before the rigid shift, and the back half from that session's own state (stage C now also snapshots each session's first and last batch). The run record's `lookback_ran` is true for Joint runs. See `apps/cala/docs/stages.md`.

- Cala: **Auto speed** in the Speed block (recordings only). Pick how much extra time over a Max run you will spend (+50 %, +100 %, +200 %; default +100 %). Auto estimates the Max run's time from the measured Max rate and the frame count and sets the target speed so Discover ends near that budget (the Final settle comes on top), looking again every 2,000 frames or 30 s, never below the smart floor and never above Max (a new target within 15 % of the current one is ignored). It runs at Max until the Max rate is measured. The run record fills `auto_decisions` and `auto_extra_time_share`; replaying a record plays the realised targets back as a curve. Quality-driven control is not part of this. See `apps/cala/docs/run-record.md`.

- Cala: a versioned **run record** saved with every result: how the run was made, so it can be reproduced. It is `meta_json.run_record` in each `cala-export.npz` and `cala-run-record.json` beside `cala-run.json` in automatic runs. It holds the app version and git commit, the WASM engine version, every user-facing setting (defaults included), the URL and `?debug` flags in effect (`?live=` hosts are never written), the input (file names, sizes, frames, fps, sessions, mode), each stage's start and end, the final settle (frames fed, stopped early or not), time-stamped target-speed changes, the settle cap, pool size and governor summary, achieved fps, and machine context (cores, memory, GPU adapter description; no IP, no user identity). Empty named slots are reserved for the slider, curve and auto-mode work. With `?debug`, `__cala.applyRunRecord(json)` re-applies a record's settings. No analytics fields were added. See `apps/cala/docs/run-record.md`.

- Admin: a read-only **Schema status** panel on the Overview tab reporting which database migrations are applied (production migrations are applied by hand, and 008 and 015 were once skipped unnoticed). It uses the new optional `supabase/migrations/019_schema_fingerprint.sql` (`schema_fingerprint()`, admin-only, read-only, booleans only); **the project owner must apply 019 by hand** to enable it, and until then the panel shows "unknown" without affecting the dashboard. `supabase/README.md` lists the expected fingerprint per migration.

- Cala (experimental, off by default): a joint footprint update for overlapping cells in the Refine stage (`SlowLoopConfig::joint_update`, `qc_eval --joint-update refine`). Cells whose footprints overlap (normalised whitened overlap ≥ 0.05, at most 6 per cluster) keep a compact history of their residual (K numbers per fitting frame over one statistics half-life). A refine visit re-solves the stored frames' traces with the current footprints, refits the footprints jointly (non-negative) and accepts the members' new footprints together or not at all. On the 14-sim demixing suite it lowers the close-pair trace correlation excess +0.150 → +0.106 and the share of bitten neighbours at 0.75-1 soma diameters 0.49 → 0.34 (14/14 and 13/14 sims), with matched and false cells unchanged; the Refine pass's slow-loop frame cost rises about 30 %. The cluster support rule and Discover use are not done yet. See `tools/cala-eval/results/2026-11-17-cluster-replay.md`.

- Cala (experimental joint update): a cluster's history now follows its cells when their statistics disks move (re-expressed onto the new pixels, new pixels starting at the current model) instead of starting over, and stores cover only the cells' statistics disks. On the 14-sim suite against the first version: bitten neighbours at 0.75-1 soma diameters 0.34 → 0.20, close-pair trace correlation excess +0.106 → +0.084, footprint correlation with ground truth 0.9899 → 0.9920 (close pairs 0.9879 → 0.9917, 14/14 sims), isolated cells and matched/false cells unchanged; one Refine pass now beats three Refine passes without it. Open: footprints over-filled at a neighbour's centre 6.7 % → 7.5 % (main 5.9 %), and the Refine pass's slow-loop cost is +9 % (static) / +14 % (motion) over the flag-off pass. Off by default; `qc_eval --joint-admit`, `--joint-carry` are measured, unadopted switches. See `tools/cala-eval/results/2026-11-18-replay-stage2.md`.

### Changed

- Cala: pre-beta polish. The status chip and the stage strip follow the stage (Discover, Final settle, Extract, Done), the run options and Extract/Export sit under the Speed block, worker rows and the speed floor use plain names, the Speed track greys out once Discover is done, Start in a multi-session run says why it is disabled, and "Open another folder" asks before dropping an unexported result.

- Cala: the Bg removed view's fitted white level now has 3.5x headroom over the 0.5-99.5 % fit (about 6 → 20 on real 1p recordings), so active cells no longer saturate at the default range. Other views are unchanged; the range is still fitted once and held.

- Cala: **look-back and the Final settle are now the default for recordings, and the Refine stage is removed.** Discover of a recording re-reads earlier frames for each new cell and ends with a Thorough Final settle, so footprints converge without replaying the recording. The evaluation (`tools/cala-eval/results/2026-11-22-beta-gate.md` and the settle-size study) found fewer bites, less crosstalk and fewer false cells than Discover + Refine, with the same true cells. The Refine button, readout and plots, the "Refine runs before Extract" setting of multi-session plans and the project table's Refine column are gone; the worker's `refine` replay path and the lossless forward pool went with them. Look-back stays an option (**Look-back refinement** checkbox, or `?lookback=0` for off); it is off for a live stream, for a Joint run of several sessions (the run panel says why) and with `?pipeline=0`, where footprints get no refinement after Discover. Streaming is unchanged. Old data still loads: results and run records that list `refine` stage runs open (shown as "Refine (removed stage)"), and applying a run record that used Refine warns that it has no Refine replay. The run record no longer writes `refine_runs`, the project manifest's `settings` no longer holds it, and analytics no longer send it (the server still accepts it from older versions). The Rust engine keeps its Refine edit scope, which the Final settle uses. "Extract after Discover" is now on by default for recordings, so Extract follows Discover and its Final settle directly (turn it off to inspect the footprints first).

- Docs and Admin: a note that runs from local or dev builds send no analytics (no Supabase environment) and are not counted in Admin.

### Fixed

- Cala (pre-beta browser check): the Speed block said "Discover will read at this speed once it starts" (or the Auto/Curve pre-run sentence) through the whole Final settle and Extract; it now says Discover has read every frame and a change applies to the next run. After Auto or a curve went to Max, the headline kept the governor's last paced reading (e.g. "99.3 fps achieved · target Max" for 15 s while Discover ran at about 130); at Max it now shows the live top speed. A paced run's status line was empty until the governor's first reading; it now says "Measuring the speed." The floor mark and "max now" no longer move after Discover's last frame (the Final settle's load is not a live rate).
- Cala: a run record's replayed curve (`__cala.applyRunRecord` of a Curve or Auto run) was replaced by the saved Curve preset when the recording opened (the Speed block's brief pin to Max while look-back becomes available restored the preset, not the curve). It now restores the exact curve.
- Cala: a Joint run's status read "Running session 1 of 2" for the whole run; it now reads "Running all 2 sessions (Joint)".

## [2.20.0] - 2026-11-17

Web apps `v2.20.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala no longer leaves "bites" in footprints where a close neighbour sits, which
also cuts the crosstalk between close cells' traces. A new Correlation tab plots
pairwise trace correlation against distance. Plans and run status show the Refine
setting, and analytics count sessions per run (Admin splits them by Joint, Separate
and single-session runs). Plus internal cleanup. No database migration needed.

### Added

- Cala: a **Correlation** tab (live run and saved result) with the pairwise trace correlation against centre distance diagnostic for incomplete demixing: median and IQR of Pearson r per distance bin (<0.5 to 3-6 soma diameters, traces high-passed with a 15 s moving average), a dotted far-pair (1.5-3 D) reference line and a fixed -0.1 to 0.5 y axis, drawn over a small semi-transparent scatter of the individual pairs (continuous distance axis 0-6 D, off-scale points counted). Computed once on demand in a worker from all pairs within 6 D (thinned uniformly only above 400,000), 0.2-1 s for 650 cells x 18,000 frames.

### Changed

- Cala: neighbouring footprints are no longer left "bitten". A cell found after its neighbour was born without the light under that neighbour's centre and kept the hole, which leaked its events into the neighbour's trace. The refine gate now accepts a refinement from the running statistics when it lowers the held-out error at all (`SlowLoopConfig::refine_z` 3 → 0; the split-half test still applies, reservoir refinements keep `absorb_z`). On the dense static sims the footprint value at a neighbour 0.75-1 soma diameter away goes from 0.00 to 0.51 of truth (pairs sims: 0.11 → 0.61), trace leak there falls by a fifth to two fifths and close-pair trace correlation excess by about a fifth, with matched cells 991 → 1016 and no more false cells; Refine passes accept about 5× more (small) refinements. Discover is affected as well as Refine. `qc_eval --refine-z` sets it for comparison. See `tools/cala-eval/results/2026-11-17-refine-gate-refill.md`.
- Analytics (Cala): run events now describe what the run processed. `sessions` is the sessions in that stage run (Joint: all of the plan's, Separate and single: 1), and new `plan_sessions` and `refine_runs` fields carry the plan's size and its Refine setting (plans only; aggregate numbers, no migration). Admin: the Cala "Runs by stage and mode" table adds the sessions processed per stage, split Joint, Separate and single, and still reads older events (a Separate or single run counts as one session).
- Cala: the plan summary (project view and session list) and the run status show the Refine setting ("Refine runs: N before Extract"), with a warning when it is 0 (Extract runs straight after Discover and footprints are not refined). A regression test pins that Joint and Separate plans run Refine once per Refine run before Extract.
- Cala: removed unused internal discovery and motion fields, an uncalled discovery helper, and unused overlay/GPU binding code and worker types. Refine and Extract share their replay startup configuration; the native evaluation tools share their ground-truth reader. Consolidated local WASM initialization across 11 test suites while retaining all test cases.

## [2.19.1] - 2026-11-16

Web apps `v2.19.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
Admin hotfix (the dashboard stuck on "Loading analytics..."), Cala visitor
geography, and shorter usage-statistics notices. After deploying, paste
`supabase/functions/geo-session/index.ts` into the `geo-session` function in the
Supabase dashboard so the geography lookup takes effect.

### Fixed

- Admin: the dashboard stayed on "Loading analytics..." on the live site. Sessions were read by naming columns, and production lacks `analytics_sessions.is_anonymous` (migration 008), so the read failed; the error then escaped the loading state without a banner. Sessions and events are read with `select('*')` again, missing columns are reported in a banner and degrade (signed-in accounts shows n/a), and an `ErrorBoundary` with Retry guards the dashboard. Reads now use keyset pagination (offset paging was O(n) per page on `analytics_events`), load sessions and submissions first and events in the background with per-table progress, Stop and "Load 7 days instead" controls, a 30 s timeout with one retry per page, and per-table timing in the console. Optional migration `018_analytics_admin_read_performance.sql` adds matching indexes and a cheaper admin RLS expression.
- Analytics: sessions recorded no country or region since the `geo-session` function started reading `cf-ipcountry`, which Supabase's gateway does not forward. The function now looks the visitor's IP up once over HTTPS (ipwho.is, geojs.io as a backup, 1.5 s timeout each, no geography on failure) and never stores or logs the IP. The privacy notices (landing page and Cala) now say so.

## [2.19.0] - 2026-11-15

Web apps `v2.19.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala gets usage analytics (with a privacy notice, an opt-out and an optional
beta-tester tag), four speed and memory improvements, and the Admin dashboard
is rebuilt. Run `supabase/migrations/017_analytics_event_name_shape.sql` on the
Supabase project to store the new Cala events (the apps work without it).

### Added

- Admin: analytics dashboard overhaul. Global filters (app, UTC date range with previous-period comparison, version, dev builds hidden by default, kept in the URL hash); Overview with unique browsers, returning rate, signed-in accounts and median session; new Cala tab (funnel, runs, failures, unfinished-run rate, WebGPU and hardware mix, fps and failure rate by hardware, version-over-version comparison with regression flags, boundaries); new Users tab (new vs returning, retention cohorts, most active browsers with a per-browser drawer, testers); Geography, Usage (funnels, first-touch referrers), Submissions (search, sort, pagination) and Export (CSV and JSON of the filtered data with column docs) rebuilt. A dev-only synthetic fixture mode (`?fixture=1`) is excluded from production builds. See "Admin app" in `docs/analytics.md`.
- Cala: run telemetry now reports `peak_wasm_mb` summed over the main thread and all workers (it was almost always absent: the solver WASM lives in workers) on `run_finished` and `run_failed`. Workers report their heap over a low-rate `BroadcastChannel`.
- Cala: a once-per-session coarse hardware snapshot: new `device_info` event (OS family, CPU cores, memory class, browser major version, display scale) and GPU architecture/device/description and buffer limits on `webgpu_info`. The privacy notice says so; the existing opt-out covers it.
- Cala: usage analytics events (`run_started`, `run_finished`, `run_failed`, `boundary_summary`, `results_exported`, `webgpu_info`, `file_imported`) with aggregate numbers and categories only; failures report only a category and error class, never message text. See `docs/analytics.md`.
- Usage statistics opt-out (Cala start screen, landing page footer; Do Not Track is honoured) and an optional, off-by-default beta tester tag (32 characters, `[A-Za-z0-9 ._@-]`). The landing page notice now says what is collected.
- Migration `017_analytics_event_name_shape.sql` validates `analytics_events.event_name` by shape instead of a fixed list; it must be run on the Supabase project (the client works in either order).

### Changed

- Cala: Extract combines its ring trace solver’s Gram and background coupling rows once per frozen library, reducing repeated sparse work. Discover and Refine retain their original arithmetic.
- Cala: sensor flat-field shift bins store only field-of-view pixels, retaining float64 accumulation. Refinement computes its fixed weight maps once per solve instead of every iteration.
- Cala: the pipelined back-half preprocessing and trace/QC solve share one WASM batch, removing a redundant full-frame copy without retaining JavaScript views into WASM memory. Timing labels distinguish the combined back+trace stage.

### Fixed

- Analytics: events fired while the session is still being created (cala's `webgpu_info` at startup) were silently dropped. They are now queued (at most 25) and sent once the session exists.
- Admin: every analytics read is paged (it stopped silently at Supabase's 1000-row default), the last second of an end date is no longer dropped, weekly buckets use UTC weeks (they shifted by a day in non-UTC time zones), session duration is a median with a 4 h cap instead of a mean skewed by tabs left open, "Unique Users" counted only signed-in accounts, and a failed delete is reported instead of ignored.
- Cala: adding newly found cells no longer copies every existing trace buffer
  just to reduce the per-cell history share. Trace histories use 1024-frame
  blocks; a resize releases whole old blocks and copies only partial boundary
  blocks, while keeping the same frame alignment, retention window and byte
  budget.

## [2.18.1] - 2026-11-14

Web apps `v2.18.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
Fixes a v2.18.0 regression: in Chrome at GPU speed, Refine's tab memory grew by
gigabytes within seconds until Refine stalled.

### Fixed

- Cala: Refine no longer stalls with the tab's memory growing to 6-12 GB in
  Chrome on a machine with a real GPU. v2.18.0 "freed" consumed buffers in its
  workers with `ArrayBuffer.transfer(0)` (tile visit jobs and results, raw
  frames for the flat-field estimator). In Chrome that keeps the memory with
  an empty buffer that V8 counts as zero bytes, so no garbage collection is
  triggered for it. At the ~300 tile visits a second a GPU-speed Refine makes
  (3.35 MB each) the tab grew by about 1 GB/s. The buffers are now simply
  dropped and collected as usual; Refine stays at Discover's level (about
  2 GB for a 10-minute session).

## [2.18.0] - 2026-11-13

Web apps `v2.18.0`; the Python package `calab` is unchanged (`py/v0.5.0`; the
rectified-input warning in its `_compute` ships with the next `py/` release).
Cala becomes multi-session: open an animal's folder, see every session with its
metadata and cala status, and run Joint chains (one cell library carried
across sessions, with re-registration and brightness/noise correction at each
boundary, and a per-boundary health flag) or Separate runs, with results
exported per session to a parallel `cala-results/` tree and viewable read-only
later. Refine no longer pauses or slows over long runs, the tab uses about
0.4-0.5 GB less memory, an intermittent "non-finite pixels" crash is fixed, and
the right-hand column is reorganised into tabs under an always-visible run
strip.

### Added

- Cala: session-boundary health flags in Joint runs. Discover judges each
  boundary ok, warning or failed, with a plain-language reason: the
  re-registration's match against the same correlation within the sessions
  before (and against a chance level, the moving image mirrored) and a fit
  pinned at the edge of its search; whether the floor and noise corrections
  held over the next 30 s; and whether the library carried over (new cells,
  cells going silent at once), each against its own within-recording null
  (`src/lib/boundary-flags.ts`, `BOUNDARY_FLAG_RULES`). Shown as a badge on
  the session's row in the project table (with **Re-plan as Separate** for a
  failed one), in the run's session list, in History ("boundary check"), on
  the cell trace's boundary line and in View results; stored in the export
  (`meta_json.session.boundary`, export format 6), `cala-session.json`, the
  run manifest and the project index. Observers only: processing is
  unchanged. `qc_eval` writes the null samples to `boundary_null.tsv` and the
  chance level and pinned edges to `session_boundaries.tsv`;
  `tools/cala-eval/boundary_flags_eval.ts` runs the app's monitor on a
  qc_eval run; `stitch_sessions.py --b-source` stitches two different fields
  of view. Calibration:
  `tools/cala-eval/results/2026-11-13-boundary-flags.md`.

- Cala: session boundaries in Joint runs. Where a new session starts, cala
  re-registers it to the previous session (a similarity transform: ±3°
  rotation and a ±40 px translation search against the mean of the previous
  session's last 100 registered frames, applied to the whole session before
  the per-frame corrector), re-seats the flicker reference, maps the
  background floor into the new session's brightness (a gain and offset
  fitted on the session's first batch) and rescales the noise map. On
  stitched two-session sims this removes most of the baseline bump after a
  brightness step and recovers the cells of a rotated session (results in
  `tools/cala-eval/results/2026-11-13-session-boundary-fix.md`). Batches are
  cut at session boundaries; within a session nothing changes and one-session
  runs are byte-identical. Refine and Extract replay the recorded transform.
  `PipelineOptions.sessionFix` (default on) switches it off. `qc_eval`
  gains `--sessions` / `--session-fix` (and `session_boundaries.tsv`).

- CaDecon: warning for rectified input. A trace that is non-negative with at
  least a fifth of its samples exactly 0 (the baseline quantile the chain uses)
  is clipped at zero or already denoised: cala traces from a live run (no
  Extract), or Minian/CaImAn `C`. That is not a supported input. The solver now
  reports `rectified_input` per cell (JS result; Python `SolveTraceResult` and
  the `py_indeca_solve_trace` diagnostics tuple gain a fifth element, and
  `solve_trace` raises a `UserWarning`). The CaDecon app checks the same rule
  when the data loads (shared import store, `rectifiedInputCells`), so the
  banner with the number of affected cells and the fix, and the marker in the
  cell selector, appear before any run; after a run the Trace Inspector also
  notes each affected cell. Run Extract
  and export for CaDecon in cala (signed traces, see below), or use `C + YrA`
  from Minian/CaImAn. Detection and warning only: the preprocessing and every
  solver output are bit-identical to before.

- Cala: signed (unclipped) traces. The trace solve clips at 0, so a quiet
  cell's trace sat at exactly 0 with half-rectified noise, which CaDecon's
  bandpass and rolling baseline turn into fake humps and spurious spikes.
  Extract now also returns each trace plus the residual's projection on the
  cell (`c + g/m` at the converged solution, CNMF's `C + YrA`): a zero
  baseline with symmetric noise, equal to the trace where the solve does not
  clip. The solve and the non-negative traces are unchanged bit for bit
  (`TraceEngine::set_signed`; JS `setSigned` / `lastSigned`). The export
  (format version 4) adds `traces_signed` next to `traces`, also in each
  session's file of a multi-session run, and **Export for CaDecon** writes
  the signed traces. Live runs (no Extract) keep the clipped traces only.
  `qc_eval --dump` writes `dump_signed.f32` and `traces_signed_gt.tsv`.
- Cala: **View results**. Any session in a project's table with a result gets
  **View results** (on its current result, and on every result under
  **Results**): the saved export opens read-only in the normal viewer, with the
  footprints and contours over the field of view, the QC table and colours, the
  selected cell's footprint and Extract trace, the History plots and event log,
  the stages that ran and the flat field. There are no stage controls; **Back
  to project** returns to the table. Exports of every format version open;
  parts an older one lacks say "not in this export". The file is read lazily
  (`ZipArchive` in `@calab/io`, ZIP64-aware), so a large export opens without
  being read whole. See `apps/cala/docs/projects.md`.
- Cala: export format 5. `fov_mean` (mean of the registered, preprocessed
  frames before background removal) and `fov_max` (max of the frames with the
  background floor removed), float32 [H, W], kept by Extract over every frame
  of the export's span (each session of a Joint run gets its own), and
  `flat_field_gain`, the gain map Extract divided out. `meta_json.fov_images`
  stores each image's fixed display range (from the bit depth, never from the
  pixels; see `apps/cala/src/lib/fov-display.ts`).

- Cala: Refine plots in the Run panel. The current or last Refine run is
  plotted over its replay: refines per minute, the median and 90th
  percentile of the footprint changes at each publish, and the share of
  cells refined so far. A comparison across runs shows refines per minute
  (Discover, Refine 1, 2, ...) and the median change per run, with the
  "Looks settled" hint under it. Ranges are declared and anchored at 0, as
  in the History plots. Each Refine run's `meta_json.stages` entry adds
  `change_p90`, `refined_share` and the `series` columns.
- Cala: animal projects. **Open animal project** opens an animal's folder of
  sessions as a project: a session table with each session's date, length,
  Discover / Refine / Extract status, shared cell ids and current result, and
  a run plan built from selected rows (**Chain selected**: one Joint run;
  **Run selected separately**), run group by group. Each run is written to
  `cala-results/runs/<run id>/` and indexed in `cala-results/cala-project.json`
  (schema version 1: sessions, append-only runs, results with a current flag
  and the id space their cell ids belong to), updated as each session
  finishes. The index is validated on read and rebuilt from the run folders
  when missing or damaged, including results trees written by multi-session
  runs before projects; renamed session folders are matched by start time
  and frame count. **Set current** picks an older result. Chrome and Edge
  list recent projects for one-click reopening. A folder of several animals
  is offered as one project per animal. See `apps/cala/docs/projects.md`.

- Cala: a split-half merge rule (`MergeRule::SplitHalf`,
  `qc_eval --merge-rule legacy|split-half`). A pair of
  cells whose footprints overlap less than half merges only when the
  held-out test accepts it _and_ the two cells' running footprint estimates
  have the same shape within their own split-half noise (the refine gate's
  `Î ≤ 0`, applied both ways on the union support). On static sims
  distinct-cell merges fall 64 % while 90 % of true-duplicate merges are
  kept, with P8, R8 and r_fp flat. On real data merges fall about 70 %,
  late merges about 80 %, and seed-to-seed Jaccard rises from .711 to .757
  (`tools/cala-eval/results/2026-11-13-merge-rule.md`); it is now the
  default (see Changed). Diagnostics: `qc_eval --merge-log` writes one JSON
  line per merge test.
- Cala: multi-session runs. Pick a parent folder and every recording folder in
  it (any depth; Miniscope V4 `date/time/My_V4_Miniscope/` and `msCam` layouts)
  becomes a session; **Multi-session run** and **Add session** build the list by
  hand. The list shows each session's frames, frame rate, size and recording
  start (from `metaData.json`), is ordered by start time (else by path), and can
  be reordered and trimmed. Sessions must share size and bit depth; a different
  frame rate is a warning. Two library modes: **Joint** (one library through
  all sessions, the same cell ids in each) and **Separate** (a library per
  session). The run is automatic (Discover, the chosen Refine runs, Extract) and
  writes each session's results when they are final to a `cala-results` tree
  next to the data that mirrors the session paths: `cala-export.npz`,
  `cala-session.json` and a run manifest `cala-run.json`. Chrome and Edge write
  into the folder (a new timestamped folder if `cala-results` exists); other
  browsers download one zip. Session boundaries are recorded in the event log
  and marked on the History plots and the cell trace; the engines call a
  no-op `onSessionBoundary` hook there. Boundary handling itself is unchanged.
  A single recording folder opens as before.
- Cala: recordings named `msCam0.avi, msCam1.avi, ...` (older Miniscope DAQ
  software), zero-padded (`msCam001.avi`) or with another prefix now open, not only
  `0.avi, 1.avi, ...`. Videos are grouped into numbered series per folder; a
  `behavCam` series beside `msCam` is skipped automatically, and when several
  plausible series remain the open screen lists them to pick from. Numbering
  warnings use the real file names. Files chosen individually open in natural order
  even when not numbered. `metaData.json` and `timeStamps.csv` are still read from
  the chosen series' folder.

### Fixed

- Cala: Refine no longer pauses at every library publish, and no longer slows
  as the run goes on. Each publish (every 100 frames) rebuilt the library's
  solve terms (the Gram and ring couplings of every cell pair) from scratch,
  although a Refine publish changes 2 to 5 footprints out of hundreds. On a
  4-session Samara Joint run (411 cells) that took about 200 ms of slow-worker
  time per publish, growing with the footprints, and Refine, which never drops
  a frame, waited for it: 704 pauses over 150 ms (161 s of a 479 s Refine). A
  rebuild now copies the pair terms of unchanged cells from the previous
  library and computes only those of changed cells, and the glow flattener's
  vertical pass skips all-zero columns (most of a canvas when the build
  filters a few footprints). Both are exact: library bytes, footprints and
  traces are bit-identical (new tests; `qc_eval` with a Refine pass writes
  byte-identical outputs). Same run: publish 197 ms to 36 ms
  mean, pauses 704 to 2, Refine 149 to 161 frames/s, flat over the run. The
  Refine plots now get the run's series at most 4 times a second (the tracker
  still takes every batch and the logged series is unchanged), so the main
  thread's cost per batch no longer grows with the replay.

- Cala: "frame N has non-finite pixels under cell M" no longer stops Refine or
  Extract. The cause was the trace solver diverging, not bad pixels: under the
  ring background, a large footprint at the FOV edge whose own moat fills its
  clipped ring kept a small positive curvature (`ã_iᵀã_i − s_i q_ii` at 1% of
  `ã_iᵀã_i`, with `s_i` = −116), while the same `s_i` scaled its ring couplings
  to its neighbours to ~10. Projected SOR then grew ~11x per sweep, the traces
  reached inf within one frame (the Discover residual read 4e30), and the next
  frame with missing pixels was filled with NaN, which the solve rejects. The
  rule that already took the self term out of the ring level when the
  curvature went negative now applies below half of `ã_iᵀã_i` (the cell's level
  comes from its ring without its own term), and a library read from bytes is
  repaired the same way, so libraries saved before the fix also solve. Seen in
  Joint runs on stitched sims in the browser; intermittent because the cell
  depends on the run's library. Other cells' terms are unchanged.

- Cala: a multi-session run whose results go to a zip download (no folder
  picked, or no File System Access API) no longer keeps every session's
  export in memory after the download until the next run starts (about
  65 MB per 10-minute session; 180 MB after a 3-session Joint run).

- Cala: sessions and projects pick only Miniscope folders, read from the
  Miniscope metadata. A behaviour camera writes the same numbered `.avi` files
  as a Miniscope, and discovery used to tell them apart by name only (a `behav*`
  folder or prefix): a camera folder named otherwise made the app ask which
  series to use, and a dual-Miniscope rig or a Miniscope folder renamed between
  days made the user pick one Miniscope kind and lost the others. Discovery now
  reads the experiment `metaData.json` (`"miniscopes"` / `"cameras"`), else the
  device's own `metaData.json` (`deviceType`, or an `ewl` field), and keeps only
  Miniscope folders; each Miniscope of a session is its own row. Without
  metadata it works by name as before, and the series chooser marks a folder
  it takes for a behaviour camera.

- Cala: Refine's QC. Refine runs no QC monitor, so after a Refine the Cell QC
  table still showed Discover's last snapshot: peak SNR over each cell's last
  60 s of Discover (the pre-#385 numbers), lower than the whole-session SNR
  shown after Extract. Refine now keeps its replay's traces (a trace file, as
  Extract does) and, before it reports done, recomputes the trace statistics
  over the whole recording with the same function as after Extract
  (`extract-qc.ts`), replacing the shown snapshot. While Refine runs the table
  still shows the previous numbers. If there is no room for the traces, or the
  replay solves other cells than it started with, Refine runs without the QC
  and says so in the console.

- Cala: exports now hold the run's History bins and event log
  (`history_L{k}`, `run_events_json`). The writer supported them since format
  2, but neither the Export button nor the multi-session and project runs
  passed them in.
- Cala: the app's slow loop now gets the fast loop's per-cell ring-background
  levels with each frame's traces, in Discover and in Refine. Before, the slow
  worker observed the traces only, so the ledger and the footprint statistics
  kept each cell's local background, and the app did not run the slow loop that
  `qc_eval` evaluates. `TraceEngine.lastBackground()` is new, and
  `SlowLoop.observe` takes an optional `background`. The measured effect of the
  mismatch is within run-to-run noise (`qc_eval --no-bg-levels`,
  `tools/cala-eval/results/2026-11-13-app-background-levels.md`).
- Cala: QC after Extract. Refine and Extract run no QC monitor, so the app
  showed and exported the QC of Discover's last minute: a clean cell that was
  quiet then failed on a low peak SNR, and in a Joint run every session's
  export carried the same QC (the end of the last session). After Extract the
  trace statistics (peak SNR, events, the low-SNR flag) are now recomputed on
  the extracted traces over the **whole session** (each session's own span in
  a multi-session export), with the monitor's own function; the pass rule
  (peak SNR ≥ 5, no likely duplicate) is unchanged. Every QC duration is now
  seconds × the recording's frame rate (`QcConfig::for_fps`; identical at
  20 Hz). On real data the whole-session SNR passes 70 of 71 cells that failed
  on Discover's last minute and ranks cells against Minian far better (AUC
  .64 → .80); see `tools/cala-eval/results/2026-11-13-qc-snr.md`.

### Changed

- Cala: the right-hand column is one row of tabs under a run strip. The strip,
  always in view, shows the stage running (Discover, Refine, Extract, or the
  setup), its progress and frame rate, pause and stop or cancel, and the
  session in a multi-session run ("Session 3/8"); idle, what ran last and the
  cell count. Below it: **Run**, **Cell**, **QC**, **History**, **Flat field**,
  **Timing**, **Raw file** and **Recording** (View results: **Result** in place
  of Run, no Timing or Raw file), one panel at a time with the column's whole
  height, so the cell viewer no longer competes with the other panels for
  room. Selecting
  a cell opens the Cell tab; the tab is remembered per viewer (localStorage);
  arrow keys, Home and End move between tabs (the shared `TabStrip` now has
  one tab stop and links each tab to its panel). Hidden panels stop drawing;
  Run, Cell and Raw file stay mounted to keep their state, and the QC table's
  sort and filter outlive its tab. The cell's Trace / Demixing tabs became a
  switch, so there is one tab row. A visual polish pass on the column: the
  tab labels share the panel's left edge, the trace overview draws a faint
  track for the whole session, the captions around the trace lose the margins
  that opened a band above the plot (it gains about 30 px), the cell's metrics
  stay beside their labels on a wide column, its captions keep a readable
  measure, and the cell header buttons and Run/QC checkboxes match the small
  controls and readouts around them.
  Line plots in the column (the cell's trace and Demixing, History, the Run
  tab's convergence and Refine plots) are sized by their width, 3.5:1 within
  140-260 px (`plotHeight`), instead of stretched to the panel: a tall axis
  is harder to read, and the spare height stays empty. The expanded History
  caps at 340 px.

- Cala: the tab uses about 0.3-0.5 GB less memory, with identical results.
  Measured on one 600 x 600, 17,878-frame Miniscope session (Discover,
  Refine, Extract): the tab's footprint averaged 2.14 GB and peaked at
  2.40 GB during Discover before; 1.66 GB and 1.95 GB now. On a 3-session
  Joint run (53,632 frames) Discover averaged 2.36 GB before and 1.88 GB
  now, Refine 2.52 GB and 2.13 GB. Three changes:
  the motion warm-up keeps its 200 filtered frames in one exact-size
  allocation each instead of one doubling `Vec`, whose reallocation left the
  motion worker's WASM heap (which never shrinks) at 370 MB instead of
  162 MB; a visit worker drops a tile's background basis after each visit
  (a pure function of the tile, rebuilt on the next visit) instead of
  ending up with every tile's, about 30 MB per visit worker; and workers
  release consumed buffers (visit jobs and results, raw batches for the
  flat field) at once with `ArrayBuffer.prototype.transfer(0)` instead of
  leaving them to the next garbage collection, which in workers with tiny
  JS heaps came rarely (dead buffers averaged about 200 MB across the
  workers). Frame rates are unchanged. Every thread that loads the WASM
  module now answers `globalThis.__calaWasmHeapBytes()` (its WASM heap
  size), for memory measurements over DevTools.

- Cala: Refine replays the recording pipelined. It used to keep at most one
  batch ahead of the slow loop, so the three pipeline workers ran one batch at
  a time (Refine at about half Extract's frame rate). It now keeps up to four
  batches ahead (`REFINE_SLOW_LEAD`); the forward pool of a Refine run never
  drops a batch (lossless `ForwardPool`), so the slow loop still observes
  every frame in order. In a Refine run with visit workers, a batch also gives
  way between frames while a visit is out, so visit results are applied and
  new visits handed out without waiting for the batch. Refine on the 600 x 600
  sim (2000 frames, M-series, Metal): 139–146 fps before, 152–165 after (with
  the idle-visit change, 177–180). Visits per frame are compute-dependent in
  the app; with this change a Refine run makes about 20–35 % more visits per
  frame than before (and more refines per run). Refine's per-run work thus
  depends on machine speed, as Discover's does (PI decision, 13 Nov 2026).
  Discover is unchanged.
- Cala: in a Refine run with visit workers, the tile visits that would not
  refine (every other visit of a tile: Refine makes no adds, merges or keep
  tests) are made by the slow worker when they are due instead of being
  shipped to a visit worker with the tile's whole reservoir. About half the
  jobs of a Refine run, and the slow worker's time to hand them out and apply
  them, are gone. The footprints are the same, bit for bit
  (`refine_makes_idle_visits_at_hand_out_without_changing_footprints`).
- Cala: the split-half merge rule is the default (`MergeRule::SplitHalf`).
  Two cells whose footprints overlap less than half now merge only when the
  held-out test accepts the merge and their measured shapes agree within
  their own split-half noise; a pair with a young cell (no split halves yet)
  is decided by the held-out test alone, as before. Distinct-cell merges fall
  64 % (static sims), 52 % (4× budget) and 67 % (motion), true duplicates are
  kept, and real seed-to-seed footprint agreement rises (Jaccard .711 →
  .757); false duplicate cells rise slightly (+1.3 to +2.4 per sim run, within
  noise). `qc_eval --merge-rule legacy` keeps the old rule
  (`tools/cala-eval/results/2026-11-13-merge-rule.md`).
- Cala: for recordings, "Extract after Discover" is now off by default, so a Discover, Refine, Extract flow no longer wastes an Extract run that Refine discards. After Discover the panel shows the Refine and Extract buttons with the hint "Refine to let footprints settle, then Extract final traces." Turning the option on keeps the old behaviour. Live streams are unchanged.
- Cala: opening a folder uses the File System Access picker (`showDirectoryPicker`, read-only) in Chrome and Edge, whose prompt says "view files" instead of the misleading "Upload N files to this site". Firefox and Safari keep the `webkitdirectory` input. The start page now says files are read locally and never leave the computer.

### Developer tooling

- Cala: `apps/cala/scripts/memory-measure.mjs` runs a recording through the
  app headless and samples the tab's memory over time per thread (JS heap,
  ArrayBuffers and WASM heap of the main thread and every worker over CDP,
  plus the renderer's and GPU process's footprint), then forces a GC and
  samples again. The results zip is a download into `--out`, never written
  into the data folder.

- cala-eval: `qc_eval` scores motion runs against ground truth in cala's
  registered frame. cala registers to its warm-up template, which sits 1 to
  3.3 px from the sim's tissue frame on the motion sims, and the GT was never
  moved. The offset is measured from cala's rigid records against the sim's
  true shifts (`<sim>/shifts.npy`, `export_gt_motion.py`; reported in
  `motion_offset.tsv`), and the GT footprints are moved by it before scoring.
  `size6_motion` P8/R8 go from .17/.18 to .89/.94; 10–14 px arms change by
  under .02 in P8/R8 and gain about .024 in `r_fp`. Rescored, no earlier
  paired conclusion changes (support rule, refine gate, merge veto). Also
  `--gt-offset none`, `--rescore RUN` (rescore a `--churn-log` run offline) and
  a `unit` column in `gt.tsv`
  (`tools/cala-eval/results/2026-11-13-motion-offset.md`).

## [2.17.0] - 2026-11-13

Web apps `v2.17.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala's slow loop now publishes a footprint refinement only when the change
exceeds the footprint estimate's own split-half noise, cutting late refines by
about a third with no loss in final quality. Two opt-in features arrive for
long sessions: windowed low-rank compression of the frame stream, and a
history review that searches the compressed history for missed cells.

### Changed

- Cala: the split-half refine gate is the default (`RefineGate::SplitHalf`,
  #365, #367). The slow loop's statistics path now proposes a refinement only
  when the change from the current footprint exceeds the estimate's own
  split-half noise (`Î > 0`), instead of the χ² disagreement test and
  `refine_min_change`. Late real-data refines fall 37 %, every quality gate
  holds and seed-to-seed footprint agreement rises (Jaccard .697 → .711). The
  reservoir path, absorbs and merges are unchanged. `qc_eval --refine-gate
legacy` keeps the old rule
  (`tools/cala-eval/results/2026-11-12-refine-gate.md`).

### Added

- Cala (opt-in, `?compress`): windowed low-rank compression of the frame
  stream (#307). Each 64 px tile is compressed per 600-frame window to its mean
  plus a low-rank factorization (randomized SVD, rank cut by lag-1
  autocorrelation) in a worker of its own. The factors are kept in browser
  storage (OPFS) for the session, and at the end of a run traces are
  back-filled from them. The run panel shows the compression readout. Off by
  default.
- Cala (opt-in, `?compress&review`): a history review that looks through the
  session's compressed history for cells the slow loop missed (#354). Every N
  compressed windows (`review=N`, default 8) a worker scans the factors, and
  candidates are added to the slow loop on probation like any add. It needs
  `?compress` and is off without it. The slow loop's visit wire format tag is
  now `VIS7`.

### Developer tooling

- cala-eval: `qc_eval` scale flags (`--cell-diameter`, `--psf-sigma`,
  `--flatten-sigma`, `--tile-px`, `--margin-px`, `--bin`), a
  `SlowLoopConfig::psf_sigma_px` field (default unchanged), and offline scale
  estimators (`fp_scales.py`, `probe_scale.py`) with the S2.4 M0 results
  (`tools/cala-eval/results/2026-11-12-scales-m0.md`, #366).
- cala-eval: the 5-pass real refine-only check of BasinSkirt
  (`tools/cala-eval/results/2026-11-12-skirt-stability.md` §5, #364).
- Dependencies: pyo3 0.30 for cala's Python bindings (#275), jsdom 31 (#362),
  lint and build toolchain patches (#361), CI action patch (#363).

## [2.16.0] - 2026-11-12

Web apps `v2.16.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala measures each footprint's extent from where its own light is significant,
which stops footprints from growing without bound and removes textured
artifact cells.

### Changed

- Cala: a footprint's pixel support is now measured where its own light is
  significant, in the single-peaked basin around its peak, with a skirt that
  carries the measured light on the rest of the statistics disk
  (`SupportRule::BasinSkirt`, #344). It replaces the ring rule as the default
  in the app and in `qc_eval`/`discover_eval`. In repeated refine-only passes
  footprints no longer run away (largest after 3 passes about 1.2k px instead
  of up to 320k px), and real-data texture stays at 0. `--support-rule rings`
  keeps the old rule for comparisons (`tools/cala-eval/results/2026-11-12-skirt-stability.md`).

### Developer tooling

- cala-eval: simulations use minisim 1.1.0, whose `detectable` flag is a
  matched-filter SNR over the footprint and the session (threshold calibrated
  where cala's cell size matches); sims' ground truth recomputed (#355).

## [2.15.0] - 2026-11-12

Web apps `v2.15.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala gains a History view of how a run evolves, from 5 minutes to 5 days, and
a simulated live stream for testing the live source. Cala's pipeline and
results are unchanged.

### Added

- Cala: a **History** view of how the run evolves, for runs from 5 minutes to
  5 days. One overlaid plot per group (Convergence in the Run panel; Scales,
  Imaging, Motion and Throughput in a new History tab, which can expand into
  the large area), each series on its own fixed range that steps up visibly
  and never shrinks; chips as legend, readout and selector; hover readout with
  clock time, click to pin a time, brush and zoom on a shared time window; an
  event lane (flat-field maps, pauses, gaps, warnings, range steps). It
  replaces the Motion, Flicker, Cells and Lag tabs and the Run panel's
  sparkline rows (#352).
- Cala: noise σ and background (FOV medians), registration quality, the share
  of flagged frames, flat-field updates, processing rate and live drops are now
  tracked over the whole run.
- Cala: the `.npz` export (format version 2) adds `history_L{k}`,
  `history_band_L{k}` and `run_events_json`, with a Python reading example in
  the USER_GUIDE.
- `@calab/compute`: `StreamHistory`, a bounded multi-resolution history over
  stream time (min/max preserved at every level; about 9 MB for 5 days).

- Cala: `npm run sim-stream -- <path>` streams a recording over the live-source
  WebSocket, so the live source can be tested without hardware. It takes a
  Miniscope AVI folder or a minisim recording (the sim directory, its `daq/` or
  its `daq/Miniscope/`), and has `--fps`, `--loop`, `--start`, `--frames` and
  `--port`; it prints the `ws://` address to paste into the start page. It is the
  existing `live-sim.mjs`, extended; its WebSocket framing now lives in
  `src/lib/live-sim-protocol.ts` with unit tests. The start page links to a new
  USER_GUIDE section, "Testing with a simulated stream" (#349).

### Changed

- Cala: QC snapshots are paced by stream time (once per second of recording),
  not wall time; the convergence history no longer drops spikes by thinning;
  the live counters no longer stop silently after 100k batches.
- `@calab/ui`: `sparkRange` takes a declared range only; the 98th-percentile
  auto-range is gone. History chips keep a fixed width while values change.

### Developer tooling

- Simulations at the real recording's cell size and blur (v3: about 10 px
  cells, edge blur about 1.4 px) plus 6 px and 16 px cell-size arms, with the
  calibration evidence (#351).

## [2.14.0] - 2026-11-12

Web apps `v2.14.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
A redesigned Cala screen: one large, zoomable field of view and a single
right-hand column for the run, the selected cell and the pipeline details.
Cala's pipeline and results are unchanged; CaTune and CaDecon look the same.

### Changed

- **Cala layout** (#347). One square field of view at full height (about
  750 px at 1440×900, against two panes of about 280 px before), with a view
  selector (Raw, Preprocessed, Motion-corrected, Bg removed, Residual), each
  with its own fixed display range and Re-fit. The right column holds three
  collapsible panels: Run (pass 1 and pass 2 progress and the convergence
  metrics on one time axis), Cell (the single-cell viewer) and Details (cell
  table, motion, flicker, flat field, timing and the other tabs). Narrow
  windows get a horizontal pass stepper. Cala has its own violet accent.
- The start page's live-source field starts empty and is marked optional.

### Added

- Zoom and pan on the field of view while it plays (wheel, +/−, Fit, 1:1,
  drag), with a minimap when zoomed in; zooming adds no pipeline work.
- Overlay modes Off, Contours (default), Footprints (filled full extent,
  opacity = value over the cell's peak, no threshold) and Both, with every
  colour-by mode and a fixed-scale legend. The residual heat map stays as an
  option.
- A full-frame Residual view (frame minus footprints times traces), computed
  only while it is shown.
- Shared UI components in `packages/ui`: tabs, segmented control, a generic
  progress bar, metric tile with sparkline and one `.panel-label`; CaDecon's
  progress bar and analysis tabs use them.

### Fixed

- Cala's raw-file frame controls wrap instead of collapsing to zero width in
  the narrower column.

## [2.13.1] - 2026-11-12

Web apps `v2.13.1`; the Python package `calab` is unchanged (`py/v0.5.0`).
A refreshed landing page built from each app's manifest, and a cleanup after
the Cala beta. No behaviour change in any app; Cala's default pipeline is
byte-identical to 2.13.0.

### Changed

- Landing page refresh. It now takes its colours, type and spacing from the
  apps' shared tokens (`packages/ui/src/styles/tokens.css`, inlined at build
  time), opens with a one-line statement of what CaLab is and a short "how the
  apps fit together" panel, and lists released apps as screenshot cards in a
  grid that fills by width, so more apps need no layout change. Each card has
  a Details button that expands its `longDescription` and `features`.
  Coming-soon apps move to a compact, unlinked "In development" list. The
  header links docs, the Python package, the changelog and GitHub; the footer
  links the release, citation and licence. The page is built only from each
  app's `calab` block, rendered by the new `scripts/lib/landing.mjs` (#345).
- New optional `calab.pipeline` field (`{ input, output, step }`): the app's
  line in the landing page's workflow panel. `step` is a coarse stage of use;
  apps with equal steps are shown together as alternatives (Cala 1; CaDecon
  and CaTune 2). Set for Cala, CaDecon and CaTune, with an
  empty placeholder in `apps/_template`; `check:apps-manifest` validates it.
- Cala's landing image is now a single clean footprint from a real run on the
  workshop recording (cell 168, QC pass), not a full-interface screenshot.

### Removed

- Cala: code of settled experiments, all opt-in and off by default, so the
  default pipeline is unchanged (byte-identical `qc_eval` output). The joint
  sufficient-statistics store (#329, #331: no measured gain; reading it made
  convergence worse), with `qc_eval --footprint-stats` and `--joint-shadow`;
  visit jobs no longer carry it (wire format `VIS5`). Cross-fitted footprint
  statistics and rank-1 fits (#326: no measured gain), with
  `qc_eval --crossfit`. `OnlineFlatFieldConfig::enabled` (the app turns the
  flat field off itself), six functions without callers, the `flatfield_eval` and
  `texture_eval` examples, and `qc_eval --ff-dump-maps` and `--no-flat-field`
  (use `--flat-field off`). Reproduce the removed experiments at a64cd09
  (#343).

### Fixed

- Docs: Cala user guide and README match the app (button names, Safari
  untested, turning the flat field off); `cala-eval` README lists every script
  and results note, and notes show the flags that actually ran; minisim pin
  updated to a version that reproduces the evaluation sims (#342).

### Developer tooling

- `qc_eval --passes N`, `--later-passes` and `--stats-half-life` for the
  repeated-pass and statistics-window probes, with results notes (#337, #339,
  #340).
- Dependency updates (#266, #336).

## [2.13.0] - 2026-11-12

Web apps `v2.13.0`; the Python package `calab` is unchanged (`py/v0.5.0`).
Cala is new, as a beta: a streaming, in-browser pipeline (Rust and
WebAssembly, WebGPU where available) that turns raw 1-photon Miniscope video
into somatic cell footprints and traces. It reads a Miniscope AVI folder in
place, finds and prunes cells while the recording streams by, and re-solves
every frame with the final cells in a second pass. It appears on the landing
page as Beta, with a user guide at `apps/cala/USER_GUIDE.md` (#335). No
breaking changes to the Python, WASM or bridge APIs of the existing apps.

### Added

- **Cala app** (#272 foundations; #277, #280 live preprocessing). Opens a
  Miniscope AVI folder from disk frame by frame (never uploaded, never loaded
  whole); frame rate from `timeStamps.csv` or `metaData.json`, not the AVI
  header.
- **Preprocessing and motion correction** (#273, #274, #279, #280). Hot
  pixels, global flicker, glow, line removal, background and noise maps; rigid
  motion correction with a motion trace. WebGPU motion correction (#297) with
  a CPU fallback; the status bar says which is in use. The browser WASM is
  built with SIMD (#306).
- **Online sensor flat field** (#327, #330). Estimated from the recording's
  own motion (first map after about 150 s, then refined about every 60 s), on
  by default, cached per device in IndexedDB. Removes the textured footprints
  caused by fixed sensor pixel gain moving with registration (on the workshop
  recording: textured cells 28 to 2–5, seed-to-seed agreement .63 to .68). A
  "trace follows motion" QC flag marks cells whose trace tracks the frame
  shift.
- **Streaming cell discovery and pruning** (#281, #282, #283, #286, #288). A
  slow loop finds cells with an evidence ledger, keep tests, splits, merges
  and pruning; a fast loop extracts traces (#278) and is never blocked by the
  slow loop. Tile visits run in parallel across workers (#304); the pipeline
  stages are spread over workers (#296).
- **Full-extent footprints with a modelled moat** (#314), and per-frame
  validity treated as missing data (#322).
- **Quality control** (#284, #289, #301). Online QC metrics; a convergence
  strip (stability plus churn); a cell table with pass/fail and flags;
  overlays and a residual map.
- **Pass 2 and export** (#298). Replays the recording with the final library
  so late-found cells have traces from frame 0; exports a self-describing
  NumPy `.npz` (traces, footprints, motion, flicker, QC, provenance) and a
  CaDecon-ready `.npz`.
- **Long recordings** (#290, #305, #308). Pass-2 traces stream to the
  browser's origin private file system, the export streams (ZIP64 for entries
  of 4 GiB or more), per-cell trace history shares a fixed budget, and
  long-run displays and metric histories are bounded.
- **Live source (experimental)** (#311). Streams frames from a WebSocket,
  with a simulator and export of live traces.

### Changed

- Display ranges are fixed, not auto-contrast (#300).
- The slow loop is frozen: experimental switches became configuration, off by
  default, with dead paths deleted (#318).
- Cross-fitted footprint statistics (#326) and the joint statistics store
  (#329, #331) are in the library, opt-in.

### Fixed

- Pass-1 pauses of 50–90 ms every half second: a library install now copies
  the solver's precomputed terms instead of rebuilding them (62 ms to 3.5 ms
  at about 400 cells; traces bit-identical) (#334).
- NaN-safe QC event scan and a ring self-term fix for a hang on halo
  simulations (#321).
- Slow-loop reservoir by frames per tile: fixes 0 cells at 2 MPix (#309).
- Keep-test failures counted only when the probe could have passed (#299).
- Pass 2 and the export fall back to memory when the origin private file
  system exists but cannot be written (WebKit) (#335).

### Developer tooling

- `cala-eval`: paired multi-seed evaluation harness, held-out score,
  footprint convergence metric, churn log, baseline reference numbers (#319,
  #323, #324, #328, #333).
- `cala-label`: blind labelling tool for candidate footprints (#317).
- Simulation arms with halo and out-of-focus cells (#320).

### Known limitations

- Beta. On a 20-minute recording a small share of footprints (up to about 1
  in 10) is still changing at the end of pass 1; the slow loop's decision
  rule is being reworked to settle them.
- Cell counts vary between runs and browsers (parallel scheduling in the slow
  loop); seed-to-seed agreement on the workshop recording is about .68.
- Somatic footprints only; no dendrites or neuropil.
- The cell library grows with recording length; gain stability across days
  is untested, and the flat-field cache assumes it.
- Safari has not been tested directly (Playwright WebKit only).

## [2.12.0] - 2026-11-06

Web apps `v2.12.0`; Python package `calab` `py/v0.5.0`. CaDecon counts spikes
by event mass at the recorded frame rate with one biological parameter, the
max firing rate (#269, building on #268), and solves the relaxed problem
exactly with an interior-point method that is about 12x cheaper overall and
up to 27x on slow indicators (#270). Breaking changes to the Python, WASM and
bridge APIs and to the community-submissions schema (migration 016).

### Changed

- **CaDecon: spikes are counted by event mass at the frame rate, with one
  parameter, the max firing rate.** No upsampling anywhere in the InDeCa
  path: the relaxed solve, chain, scoring and binarization run at the
  recorded rate and the output is an integer spike count per frame. Events
  are maximal runs of positive mass; an event's count is `round(mass / a)`,
  placed along its mass profile; `a` is the largest spike size whose
  chain-scored error is within one noise standard error of the continuous
  relaxed solution (the best-fitting size otherwise, see below). No sparsity
  penalty. The tent threshold search, the 300 Hz grid and the upsample
  factor are removed. Builds on #268 (Krisha Aghi).
- **CaDecon setting:** "Max firing rate (spikes/s)", default 300, replaces
  the upsample target. It is a ceiling on spikes per frame
  (`max(1, round(rate / fs))`) and sets the scale of the counts.
- **Per-cell diagnostics** in WASM and Python results: `cap_limited`,
  `no_size_fit`, `peak_outlier_ratio`, `dropped_spikes` (none changes the
  result); the Trace Inspector shows a short note when they apply.
- **CaDecon: the relaxed solve is exact and about 12x cheaper.** The
  per-trace relaxed problem is solved with a primal-dual interior-point
  method on the banded AR(2) operator (tens of Newton steps at any frame rate
  or indicator speed) instead of FISTA stopped at its first certificate
  check. It reaches the optimum FISTA only approaches, and removes the
  slow-indicator cost (12x less total time on the 42-dataset sweep, GCaMP6s
  at 60 Hz 27x; jGCaMP8f at 10-30 Hz is 10-40% slower). FISTA is
  kept for penalised problems and as the fallback (it fired in 1.8% of the
  evaluated cells, all GCaMP6s at 60 Hz and SNR >= 12). `iterations` in the
  results is now the Newton step count. Builds on #269.
- **CaDecon: spike size falls back to the best-fitting size.** When no size
  is within one standard error of the relaxed fit (the usual case once the
  per-frame cap binds), the size that fits the data best through the
  trace's own filter chain is used instead of the floor
  `busiest frame / cap`. On the 42-dataset simulated sweep, F1 vs the
  previous FISTA behaviour: fast indicators (jGCaMP8f) +0.00 to +0.09,
  GCaMP6s -0.016 to +0.003 pooled over firing regimes, up to -0.06 for
  bursting GCaMP6s at 30-60 Hz where the pipeline undercounts. Builds on #269.
- **CaDecon: default Max Iterations raised from 20 to 30.** With event-mass
  counting the kernel drifts smoothly to its fixed point and then converges
  sharply; on real data that took ~18 iterations, close to the old cap, and
  runs are now fast enough to afford the headroom.
- **Fixed:** the FFT batch route of the superposition scorer dropped repeated
  spikes in one bin.

### Breaking

- **Python:** `solve_trace(upsample_factor=...)` is now
  `solve_trace(max_firing_rate=300.0)`; `compute_upsample_factor` is removed;
  `SolveTraceResult` gains the four diagnostics; `s_counts` are per-frame
  integer counts. The bridge CaDecon config field `upsample_target` is now
  `max_firing_rate`.
- **WASM:** `indeca_solve_trace` takes `max_firing_rate` instead of
  `upsample_factor`; `indeca_compute_upsample_factor` is removed.
- **Removed:** the CaDecon "Noise-floor guard" setting, the Sparsity
  Comparison Overlay and the `noise_path` result field. The `noise_constrained`
  argument is gone from WASM `indeca_solve_trace`, Python `solve_trace` and
  the bridge; the noise model now always sets the one-standard-error size
  pick. The results export drops `noise_guard_active`.
- **Community submissions:** migration 016 replaces
  `cadecon_submissions.upsample_factor` with `max_firing_rate` (NOT NULL,
  in (0, 10000]); existing rows are backfilled as `upsample_factor` times the
  sampling rate.

### Known limitations

- The spike-size floor `busiest frame / cap` ties a cell's scale to one
  extreme relaxed frame (artifact-sensitive, and bursting slow-indicator
  cells undercount with the exact solve). Better floor options are an open
  question for a later release.
- The count scale follows the max firing rate: sparse cells overcount at the
  default 300 spikes/s; a cell-type-appropriate rate fixes this.

## [2.11.0] - 2026-11-05

Web apps `v2.11.0`; Python package `calab` `py/v0.4.0`. Rebuilds the InDeCa
pipeline in CaDecon (native-rate solve with a convergence certificate,
chain-consistent scoring and noise budget, about 2x faster threshold search),
adds a robust burst-based SNR shared by the simulator, CaTune and CaDecon, a
Dataset overview in both apps, and skips cells with missing samples instead of
failing their solves.

### Changed

- **Python API:** `calab.solve_trace` returns a `SolveTraceResult` with two
  more fields, `noise_var_processed` and `chain_noise_gain`. Attribute access
  is unchanged; code that unpacks it positionally into 7 names must be updated
  (#249).

- **CaDecon: "Noise-Constrained Sparsity" is now "Noise-floor guard".**
  Same setting and default (on); only the text changed, to say what it does:
  it acts only when the best-fitting spike train overfits the measured noise
  floor by more than 1 SE (measured SNR below about 8, +.02-.08 F1 there) and
  leaves the best fit untouched above that. The solver now returns a per-cell
  `noise_path` flag (WASM `indeca_solve_trace`), shown in the Trace Inspector
  readout, the Results scatter tooltip and footer, and the results export as
  `noise_guard_active`. The Python `solve_trace` tuple is unchanged (#253).
- **CaDecon** names which PVE ceiling is shown: the Trace Inspector reads the
  cell's own processed-space ceiling, the PVE-vs-SNR scatter tooltip reads the
  dataset-level ceiling curve at that cell's SNR (#254).
- **Simulator noise convention (default changed).** `NoiseConfig.snr` now
  means the measured SNR of each noisy trace (`NoiseConfig.reference =
measured_snr`): the same burst-based metric users run on real data. The old
  `max(clean)/snr` convention gave 13–21x more noise per spike to bursting
  cells than to sparse ones; it stays available as `reference = "peak"`.
  Preset SNRs were re-derived as typical real-data values (6f 30, 6m 22, 6s 50,
  8f 45, OGB-1 14) and the web simulator's noise levels became 200/60/30/15/8, plus Severe (5) and
  Extreme (4) (#247).
- **InDeCa solver** (CaDecon and Python `solve_trace`), all in the Rust core:
  - free-kernel estimation uses a Gram-matrix formulation, so each FISTA
    iteration no longer scales with trace length (#235);
  - the banded AR(2) kernel is evaluated as a first-order cascade in f64,
    removing time-constant drift at 300 Hz (#236);
  - the binarization threshold is picked from a fixed 200-level grid with a
    one-standard-error allowance, instead of the relaxed solution's own values
    (#237);
  - the scale loop is a fixed-point iteration (block-coordinate descent on the
    relaxed fit with a single terminal binarization) (#239);
  - candidate spike trains are scored through the same filter and
    rolling-quantile chain the trace went through, with an O(n) rolling
    quantile (#240); nested candidates are scored by exact superposition,
    avoiding a full FFT per candidate (#255);
  - the inner solve runs at the native rate with a dual-gap convergence
    certificate (#242);
  - the noise budget includes the rolling-quantile stage (#249); the result
    gains `noise_var_processed` and `chain_noise_gain`;
  - the kernel fit gets an amplitude and offset that match its own model
    (#243);
  - the trace is detrended before the bandpass to remove the FFT edge-wrap
    artifact (#241).

### Added

- **CaDecon** Dataset overview tab and a PVE-vs-SNR results plot (#250).
- **CaTune** shares the SNR metric with CaDecon, with a Dataset tab and a
  "By SNR" cell selection (#252).
- **WebGPU batched FISTA solver** (`packages/compute-gpu`) and a dev-only
  CaTune GPU backend (#238).
- **Robust SNR metrics** (`snr` module; WASM `snr_*`, Python
  `calab.measured_snr`, `noise_sigma_mad_diff`, `noise_level_nu`, `peak_snr`),
  after Krisha Aghi's derivation. Simulated cells report `noise_sigma` and the
  ground-truth diagnostic `snr_1ap`.
- **Drift-robust SNR.** The measured SNR reads its top slice and median on the
  trace minus a slow baseline (centred rolling 20th percentile over 60 s), so
  photobleaching no longer inflates it: pure noise with 5 % of F0 drift over
  30 minutes reads 2.67 (4.18 linear / 3.33 exponential before). The metric
  functions take the frame rate (`measured_snr(trace, fs)`, `peak_snr(trace,
sigma, fs, ...)`, `measured_snr_report(trace, fs, ...)`; WASM and Python
  likewise); the simulator's calibration uses the same detrending.
- **Demo SNR spread.** Web-simulator noise levels now give each cell its own
  SNR (uniform ±50 % around the level, the clean level exact), so the demo
  datasets show a spread instead of one SNR for every cell.
- **Event detection and the silent flag** (`snr::detect_events`,
  `snr::measured_snr_report`; WASM `snr_detect_events`, `snr_measured_report`;
  Python `calab.detect_events`, `calab.measured_snr_report`). Events clear a
  noise-derived floor (about 0.1 false events per pure-noise trace);
  `is_silent` is true when none does. The SNR stays the top-slice number, whose
  pure-noise value is about 2.7.
- **Simulated drift scale.** Drift amplitudes are fractions of the robust
  signal (top-slice of the clean trace) instead of max(clean), so drift
  relative to the noise no longer depends on the firing regime.
  `reference = "peak"` keeps the old scaling.

- **Right sidebar collapse button** in CaDecon and CaTune; the header
  "Sidebar" button shows when the sidebar is open (#261).

### Fixed

- **Cells with missing samples (NaN/Inf) are skipped** instead of failing
  every solve that touches them. CaDecon leaves them out of kernel estimation,
  the per-cell solves and the PVE fits, shows "Skipped: N missing samples" in
  the Trace Inspector and a skipped count in Results, and marks them
  `skipped_reason: "non_finite_samples"` in the export (the Python bridge
  passes it through). CaTune never auto-selects them and shows a skipped state
  if one is picked by hand. Previously each affected cell failed in every
  iteration and kept a placeholder fit at PVE 0 % (#262).
- **CaDecon** dataset overview ignores a stale in-flight run after a cache hit
  or reset (#263).
- **CaDecon** raster heatmap max-pools (after smoothing along time) instead of
  sampling rows and columns, so cells and brief transients are no longer hidden
  when they outnumber pixels (#248).
- **CaDecon** Trace Inspector draws Filtered and Fit on the Raw scale, so they
  no longer fall off-screen for raw-F input (#251).

### Internal

- CaDecon results-export test runs under jsdom with Node's TextEncoder (#245).
- Supabase edge functions import supabase-js via an npm specifier so the Deno
  lock is stable (#246).
- Dependency bumps for npm, Cargo and GitHub Actions (#244, #234, #230).
- Pre-release cleanup: the superseded upsampled InDeCa scale loop and duplicate
  solver tests removed (output bit-identical), CaDecon's unused drill-down
  panel and per-iteration debug snapshots removed, dead CSS, exports and
  dependencies removed, and the dataset-overview store, ground-truth chart
  series and tutorial panel shared between CaTune and CaDecon (#256-#260,
  #263).

## [2.10.0] - 2026-10-23

Web apps `v2.10.0`; Python package `calab` unchanged (`py/v0.3.0`). Retires
CaRank from the site and adds the CaBaNA placeholder (#232), plus the CaTune
legend and residual fix (#223).

### Added

- **CaBaNA** (Calcium Behavioral and Neural Analysis) placeholder app,
  scaffolded from `apps/_template` and listed as "coming soon". It will relate
  neural activity to behavioral states with a cell x state x metric table and
  shuffle-based null distributions. It has no result schema and no bridge export

### Removed

- **CaRank** (`apps/carank`, `e2e/carank.spec.ts`): unused, with no plans to
  continue it. CaBaNA takes its place in the registries

### Fixed

- **CaTune** always draws the solver's working trace (raw minus the
  rolling-percentile baseline, bandpass-filtered too when the Noise Filter is
  on) in light blue, but the legend only listed it once the Noise Filter was
  enabled, leaving an unlabeled trace that could not be hidden. The legend now
  always lists it, as "Baseline-corrected" with the filter off and "Filtered"
  with it on, and the legend's "?" popover says this is the trace the solver
  fits. **CaDecon**'s Trace Inspector uses the same rule: "Filtered" only when
  the high-pass or low-pass filter is actually on
- **CaTune**'s Resid band is now the working trace minus Fit, as in CaDecon.
  It was Raw minus Fit, so it carried the rolling baseline the solver never
  saw and could look worse than the fit actually was

## [2.9.0] - 2026-10-03

Web apps `v2.9.0`; Python package `calab` `py/v0.3.0`. Phase 2 of the October
2026 codebase review: the structural work that makes adding a new web app a
single command.

### Added

- **CaTune** imports MATLAB `.mat` files, using the same trace-candidate rules
  as CaDecon: 1×1 arrays are never offered, a lone matrix among vectors is
  auto-selected, and the drop text and errors list `.mat` (#218)

- **Import** `.npy` files in float16, int64/uint64 (widened to Float64), bool
  and big-endian byte order now load; they used to be rejected (#213)

- **Python** version handshake for the bridge. Results from a web app carry
  `schema_version` (required) and `solver_version` (optional), checked with
  Cargo's caret rule against what the installed `calab` reads. An incompatible
  version raises `calab.BridgeVersionError` (and the app gets HTTP 409); a
  compatible but different one warns with `calab.BridgeVersionWarning`. The
  error says which side to upgrade. The solver version is the single `version`
  in `crates/solver/Cargo.toml`, exposed as `solver_version()` in WASM and as
  `calab._solver.__version__` / `calab._solver.protocol_version()` in Python.
  CaTune and CaDecon now send `solver_version` in their bridge exports
  (#212, #215)

- **Python** the bridge has an app registry (`calab._bridge.APPS`, one
  `AppSpec` per app slug), a generic `calab._bridge.launch(slug, traces, fs)`
  that `calab.tune()` / `calab.decon()` now wrap with unchanged signatures, and
  generic `POST /api/v1/results/{app}[/{array}]` routes. It reads the deployed
  site's `apps.json` (2 s timeout, fetched once per process), so a pinned
  `calab` follows renamed app paths and can tell you to upgrade for an app newer
  than itself; offline it falls back to the built-in registry.
  `CALAB_APPS_MANIFEST` points it at another manifest URL or turns it `off`
  (#212, #217)

- **Site** `apps.json`, a manifest of the published apps (id, display name,
  path, description, status, plus the release and commit), at the root of the
  GitHub Pages site. It is generated from each app's `package.json` `calab`
  block; `scripts/check-apps-manifest.mjs` fails CI and `build:pages` if it is
  missing or stale (#217)

- **Packages** `@calab/vite-config`: `defineCalabApp(appDir, { wasm })` is an
  app's whole Vite/Vitest config, so each `vite.config.ts` is three lines, and a
  root `tsconfig.app.json` replaces the per-app paths and references. App
  identity is `calab.id` in the app's `package.json`, injected as the build-time
  `__APP_ID__` and validated against a slug regex (#211)

- **Packages** `@calab/community-ui`, holding the community and auth widgets
  that used to be in `@calab/ui` (`AuthGate`, `CommunityBrowserShell`,
  `FilterBar`, `SubmitFormModal`, ...), plus the widgets hoisted from the apps:
  `SubmitForm` + `createSubmitFormFields`, `CommunityScatterPlot`,
  `FeedbackMenu`, `GroundTruthControls` and the submission payload builder
  (`buildBaseSubmissionPayload`, `toCommunityDataSource`) (#215, #218)

- **Packages** `createImportStore()` in `@calab/io` and the `@calab/ui/import`
  components (`ImportOverlay`, `FileDropZone`, ...): the import flow CaTune and
  CaDecon each kept a copy of. Shared app CSS moved to
  `@calab/ui/styles/app-global.css` and `app-controls.css` (#218)

- **Packages** `@calab/core/wasm` entry point: the solver adapter (`initWasm`,
  `Solver`, `solver_version`, the new `getSolverVersion()`, ...) is no longer in
  the `@calab/core` barrel, so importing types or math never bundles the WASM
  glue (#215)

- **Tooling** `npm run dev [app]` starts any app's dev server by directory name,
  `calab.id` or display name (default CaTune), running the WASM `predev` step
  that `npm run dev -w apps/<name>` skips (#217)

- **Tooling** `apps/_template` is now a minimal real app (auth callback,
  analytics session, import flow, chart, real test), and
  `npm run new-app -- <id> <DisplayName> [--wasm]` scaffolds a new app that
  runs, tests, builds and appears on the landing page and in `apps.json` with
  no further edits. CI runs the scaffolder end to end on every push (#219)

- **Tests** Playwright smoke test per app (`e2e/`), run against the production
  build in headless Chromium: CaTune's demo data solves, a CaDecon run reaches
  "Complete" and paints its raster, CaRank ranks an imported `.npy`, Admin's
  auth guard holds, and the landing page and `apps.json` list every app. Any
  console error, 4xx/5xx response or off-site request fails the test. Run with
  `npm run build:e2e && npm run test:e2e`; see `e2e/README.md` (#216)

- **Tests** degenerate-input sweeps over every FFI entry point: Rust
  (`solver_degenerate.rs`, `ffi_surface.rs`, and `proptest` property tests),
  pytest (`test_degenerate_inputs.py`, with an inventory test that fails if a
  new export is not swept) and WASM (`wasm-degenerate.test.ts`, against the
  real build). Parser tests cover every dtype, truncation at every byte, random
  corruption and zip/zlib bombs (#213)

- **CI** coverage: `npm run test:coverage` merges V8 coverage across workspaces
  and fails if a package drops below its floor (core, io, compute, community,
  ui, community-ui); the report is uploaded as `coverage-lcov`. New `e2e` job.
  `check:app-tests` fails if an app has no `test` script, which `npm test`
  would otherwise skip silently (#210, #216)

### Changed

- **Import** `.npz` and `.mat` decompression is capped at 1 GiB by default
  (`DEFAULT_MAX_DECOMPRESSED_BYTES`); larger archives throw
  `DecompressedSizeLimitError`. The `.npz` check runs on declared sizes before
  allocating, so a forged header is rejected up front, and `.mat` inflates in a
  stream that stops at the cap. `parseNpz` / `parseMat` take
  `{ maxDecompressedBytes }` to raise it. Parser error text no longer names
  CaTune or CaDecon (#213)

- **Community** a non-numeric "time since injection" or "imaging depth" is now
  dropped from a CaTune submission instead of being stored as `NaN` (#218)

- **CaTune** the λ legend in the community scatter plot reads `0` / `10`
  instead of `0.0e+0` / `10.000`, and when every point coincides the axis pads
  by 10% of the value (1 ms at zero) instead of collapsing (#218)

- **Python** bridge behaviour changes: a result payload without
  `schema_version` is rejected; the legacy routes (`/api/v1/params`,
  `/api/v1/results`, `/api/v1/results/activity`) accept results only for their
  own app (`/api/v1/params` on a CaDecon session now returns 404 instead of
  being stored and ignored); `BridgeServer(app=...)` rejects unknown slugs
  (#212)

- **Python** `calab.compute_lipschitz` raises `ValueError` for an empty, NaN or
  infinite kernel; it used to return `1e-10` (empty/NaN) or `inf` (#214)

- **Solver** biexponential fits reject a non-physical warm start: warm taus must
  satisfy `0 < tau_rise < tau_decay`, and the fast pair must be absent (both 0)
  or satisfy the same, else `ValueError` / a thrown `Error`. Feeding a previous
  fit back in always passes (#214)

- **Solver** `get_spectrum_frequencies()` always has the same length as
  `get_power_spectrum()`: empty with no trace or fewer than 8 samples (it
  returned `[NaN]`, or bins with no matching spectrum) (#214)

- **Supabase** analytics sessions validate `app_name` by shape, not by a list
  of apps: migration `015_app_name_slug_check.sql` replaces the `IN (...)`
  check with the regex `^[a-z][a-z0-9_-]{1,31}$`, and the `geo-session` edge
  function returns 400 for a malformed name. A new app's analytics no longer
  need a migration (#211)

- **CaRank** no longer ships the WASM solver: its `dist/` drops from 860 KB to
  348 KB (#215)

- **Community** importing `@calab/community` has no side effects. The auth
  subscription starts on `initCommunityStore()` (called in each app's
  `index.tsx`) or on the first `user()` / `authLoading()` read, so each app has
  exactly one auth subscription; CaRank, CaDecon and Admin used to open a
  second (#215)

- **Packages** `@calab/ui` no longer depends on `@calab/community`; an ESLint
  boundary keeps it that way. Code only one app uses moved into that app:
  CaTune's worker pool, worker protocol, export builder and export schema.
  There is one app-side `DataSource` (`'file' | 'demo' | 'bridge'`, in
  `@calab/core`) and one conversion to the stored vocabulary,
  `toCommunityDataSource` (#215, #218)

- **Tooling** ESLint 10, eslint-plugin-solid 0.18, Prettier 3.9 and Vitest 5
  (Vite stays on 7, TypeScript on 5). Dependabot updates these lint/build
  packages together in one `lint-build-toolchain` group (#210)

- **CI** the tag deploy now needs the same `rust`, `python`, `supabase` and
  `e2e` jobs as CI, not just the TypeScript checks, so a tag cannot deploy a
  commit CI would reject. `publish-python.yml` gains the `rust` job and a
  no-cancel concurrency group. The Pages output directory and upload path come
  from the repository name, so a fork or rename deploys correctly
  (#210, #216, #217)

- **Docs** README and CONTRIBUTING list `@calab/community-ui`,
  `@calab/vite-config`, `apps/admin`, `apps/_template` and `e2e/`, drop the
  path-alias instructions (packages resolve through `package.json` `exports`),
  and document Playwright, coverage and the e2e scripts.
  `python/docs/guides/bridge.md` documents the app manifest (#217)

### Removed

- **Tooling** the `dev:carank`, `dev:cadecon` and `dev:admin` root scripts; use
  `npm run dev carank` (etc.) instead (#217)

### Fixed

- **Python** `simulate_traces` could **abort the Python interpreter** (a Rust
  out-of-memory abort, SIGABRT; in the browser, a WASM trap) when given a huge
  `tau_decay_s` such as a units mistake, and overflowed on `fs_hz = 0` or an
  oversized cells × timepoints. Simulation input is now validated before
  anything is allocated, in both bindings, and raises `ValueError` / throws an
  `Error`. `tau_rise_s = 0` (NaN traces) and reversed taus (negative calcium)
  are rejected too, and extreme per-cell tau draws are clamped (#213)

- **Import** a 0-d `.npy` array counts as one element (it read as zero); a
  truncated last variable in a `.mat` file is reported instead of silently
  dropped; and corrupt `.mat` offsets raise "Not a valid .mat file" instead of
  a bare `RangeError` (#213)

- **Charts** dragging an edge of the trace overview's selection clamped against
  the total duration read at drag start rather than its current value (#210)

## [2.8.0] - 2026-10-02

### Added

- **Core** WASM ↔ native parity test. Until now no TypeScript test loaded the
  WASM build of the solver (all of them mock it), and nothing compared its
  output with the native build. `packages/core` now loads the real
  `crates/solver/pkg` through `initWasm` and asserts it reproduces the native
  golden fixtures in `python/tests/fixtures/` — same iteration counts, and
  kernel, filtered trace, solution, baseline and reconvolution within
  `atol=rtol=1e-4` (observed max difference 1.4e-5). The fixtures README now
  lists all five fixtures and the tolerances each consumer actually uses; the
  CaTune `smoke.test.ts` is renamed to `kernel-shape-roundtrip.test.ts`, which
  is what it tests

### Changed

- **Tooling** `npm run typecheck` now discovers every `apps/*` and `packages/*`
  project instead of a hardcoded list. `ensure-wasm` checks up front for
  `cargo`/`wasm-pack` and prints install steps. `rust-toolchain.toml` requests
  the `wasm32-unknown-unknown` target. Added `dev:cadecon` / `dev:admin`, and
  the setup docs now list the real prerequisites (Rust + wasm-pack are required).

- **CI** tokens are read-only by default (Pages/OIDC grants only on the jobs
  that publish). Superseded CI runs are cancelled. Clippy covers all targets
  and the `pybindings` feature set. Dependabot is enabled, and its first
  round of safe bumps is merged: GitHub Actions majors (checkout, setup-node,
  setup-python, cache), serde patches, `@types/node` 26 and jsdom 30
  (#195, #198-#203, #206)

- **README** the "no data upload" claim now states precisely what is collected:
  trace data never leaves the browser, anonymous usage analytics are collected
  via Supabase, and community sharing is explicit and opt-in

### Fixed

- **Solver** the FISTA solve depended on how often the UI polled the fit.
  The display getters (`get_reconvolution`, `get_reconvolution_with_baseline`,
  `get_baseline`) overwrote the scalar baseline that `step_batch` adds into the
  residual, and CaTune (which always subtracts a rolling baseline, so the solver
  never re-estimates it) polls those getters every 100 ms. Results therefore
  varied with wall-clock timing, and `load_state` restored the leaked value so
  warm and cold starts disagreed. The display baseline is now a separate,
  display-only EMA; the solver's baseline is pinned to 0 for filtered traces.
  **CaTune deconvolved activity can change** slightly versus earlier builds;
  results are now deterministic for a given trace and parameters

- **Python** `run_deconvolution_full` (and `deconvolve_single`/`deconvolve_batch`)
  returned `baseline` and `reconvolution` relative to the internally
  rolling-baseline-subtracted trace, contradicting the `DeconvolutionResult`
  docs. They are now in the input trace's frame: `reconvolution` is the full
  model fit including the removed slow baseline, and `baseline` is in input
  units (≈ the offset for a trace with a constant DC offset). **`baseline`
  values change** for any trace with a non-zero floor; `activity` is unchanged.
  Also: list input is accepted and non-1-D/2-D input raises a clear
  `ValueError` (was `AttributeError`); a missing compiled extension raises an
  `ImportError` explaining how to install or build it; the long-running solves
  release the GIL; and the `refine` (`fit_biexponential`) and `box01`
  (it keeps the L1 penalty; use `lam=0` for the pure box) docs now match the
  code

- **Solver** invalid input no longer traps the WASM module or panics the
  Python extension. A single validation layer (`crates/solver/src/validate.rs`),
  shared by both bindings, rejects non-finite traces/arrays, `fs <= 0`,
  `tau_rise >= tau_decay` (FFT and banded modes previously built opposite-sign
  kernels), negative `lambda`, `upsample_factor = 0`, negative or overflowing
  trace lengths, `kernel_length = 0`, and kernels above 2^20 samples (which
  used to abort on allocation). Also fixed: a longer kernel set after
  `set_trace` in FFT mode panicked on the next `step_batch`; toggling HP/LP after
  an `apply_filter` on a same-length trace reused the stale gain curve; an empty
  threshold search reported a NaN baseline; realfft errors `unwrap()`ed instead
  of propagating. **JS:** `Solver.set_params`, `Solver.set_trace`,
  `Solver.step_batch`, `indeca_solve_trace`, `indeca_estimate_kernel`,
  `indeca_fit_biexponential`, `indeca_compute_upsample_factor`, `seed_trace`,
  `simulate_traces` and `get_simulation_presets` now throw on invalid input or
  serialization failure instead of trapping or returning `null`. **Python:** the
  same cases raise `ValueError` (numerical failures `RuntimeError`)

- **Solver** `set_params` spent O(K²) on a direct DFT to compute the Lipschitz
  constant (~0.7 s at K≈13.8k kernel samples). For the non-negative kernels the
  solver builds, `max|H(ω)| = H(0)`, so `L = (Σh)²` is now computed in O(K); the
  DFT remains the fallback for kernels with negative taps

- **CaTune / CaDecon** a solver worker whose WASM failed to initialize only
  logged to the console, so its jobs queued forever: CaTune cells showed
  "solving" indefinitely and a CaDecon run never finished. Workers now report
  init failures to the pool, which also handles `onerror`/`onmessageerror`. A
  failed worker's in-flight job fails; a worker that dies after starting is
  replaced once. If every worker dies, all pending jobs fail and the app shows
  an error message. Disposing the pool now settles in-flight jobs as cancelled
  instead of leaving their callers waiting

- **CaDecon** a run could get stuck or finish with made-up numbers. Any
  exception in the run loop left the run state at "running" with no message.
  A Reset while stopping could let the abandoned loop resume and dispatch onto
  a disposed pool. If every solver job failed, the run quietly fell back to
  τ_rise=0.2 s / τ_decay=1.0 s and reported "complete". The run now always ends
  in a terminal state. A new **error** state shows the reason under the run
  controls, and the pool is disposed on every exit. A run aborts when more than
  half of any phase's jobs fail; smaller failure counts are shown as a warning.
  Reset during a run (including while stopping or paused) abandons it cleanly.
  The trace/kernel FISTA settings are now read once at run start like every
  other run parameter, and Stop during the seed traces no longer runs the seed
  kernel phase first

- **CaTune, CaDecon** the residual trace in the zoom charts subtracted two
  independently min/max-downsampled series, so once a window held more than
  2× the chart's bucket count (>1200 samples in the CaDecon Trace Inspector;
  high sampling rates or zoomed-out CaTune cards) it paired one series' bucket
  minimum with the other's maximum and drew spurious residual spikes. The
  residual is now computed at full resolution and downsampled afterwards. The
  band layout and residual math shared by both charts now live in
  `@calab/compute` (`computeBandLayout`, `scaleToBand`, `residualBandSeries`)

- **Charts** `downsampleMinMax` emitted `Infinity, -Infinity` for a bucket with
  no finite sample (e.g. an all-NaN stretch), breaking uPlot's autoscale. Such
  buckets are now `null` gaps; non-finite samples are skipped within mixed
  buckets and returned as `null` when no downsampling is needed

- **Import** the partial-NaN validation warning claimed "CaTune will skip NaN
  values during deconvolution"; nothing skips them. It now says the solver does
  not support NaN/Inf samples, that affected cells will fail to solve, and to
  interpolate over or remove them before importing. It remains a warning, so
  files whose other cells solve still import

- **CaTune** moving a parameter slider orphaned every cell's in-flight solver
  job instead of cancelling it: the job ran its full quantum, its result was
  discarded, and with more cells than workers the orphans queued ahead of the
  fresh jobs. On initial load every cell's first quantum was also solved twice.
  Superseded jobs are now cancelled on the first tick of a parameter change,
  and the parameter watcher no longer fires on mount

- **CaDecon** the bi-exponential kernel fit reported **cold-grid preset values**
  for `tau_rise`/`tau_decay` instead of measured ones. `golden_bracket` returned
  the midpoint of its narrowed interval — a point it never evaluated and never
  compared against the value it was asked to improve — so on the non-unimodal
  two-component objective a refinement step could move uphill,
  `golden_section_refine` drifted, `refine_candidate` discarded the whole
  refinement, and the raw grid node was reported. The next iteration warm-started
  from that node and repeated. `golden_bracket` now seeds from the incumbent,
  tracks the best point it actually evaluated, and can never return worse than
  its input; the fixed 10 iterations become a relative-width tolerance.

  **Reported time constants change.** Measured against synthetic ground truth,

  recovered `tau_decay` error improves from 0.5% to 0.0% on the single-component

  fixture and 0.4% to 0.05% on the two-component fixture. For values falling

  between grid nodes the pre-fix error reached 12.88% (the grid's worst case);

  results produced before this release are quantised to the 20 cold-grid nodes

  and are not comparable with results produced after it (PR #176)

- **CaDecon** `tau_rise` refinement was not clamped to the grid's upper bound,
  unlike every other refined coordinate, so a warm-started value could compound
  past the 0.5 s ceiling the grid searched (PR #176)

- **CaDecon** the log-scaled asymptote axis could hang mid-render. uPlot's
  `logAxisSplits` can loop without terminating on valid bounds — crossing a
  decade sets a non-canonical increment that is missing from its internal
  decimal map, the tick then rounds to zero, and the loop never exits — throwing
  `RangeError: Invalid array length` and killing the page. Replaced with a
  bounded `logSplits` (PR #176)

### Security

- Resolved all 22 `npm audit` findings (2 critical, 12 high) with in-range
  updates, including vite 7.3.6 (dev-server path traversal) and seroval (Solid
  transitive). Bumped solid-js 1.9.15, valibot 1.5, @supabase/supabase-js 2.117,
  driver.js 1.8, vitest 4.1, eslint 9.39.5, typescript-eslint 8.71; root
  `package.json` now declares `engines.node >= 22`

- **Supabase** the community `catune_submissions_public` and
  `cadecon_submissions_public` views (migration 010) run with their owner's
  privileges and are auto-updatable, and Supabase's default privileges grant
  `anon`/`authenticated` ALL on new views, so anyone holding the public anon key
  could insert forged submissions or rewrite/delete every submission through
  them, bypassing RLS. Migration 011 revokes everything but `SELECT` on both
  views. The RLS test harness now mirrors Supabase's real default grants, and
  `assert_denied` requires a specific SQLSTATE instead of accepting any error

- **Supabase** anonymous-auth visitors (every app signs in anonymously at load
  for analytics) carry the `authenticated` role and could post community
  submissions without ever entering an email. Migration 012 requires
  `is_anonymous = false` in the JWT for submission inserts; `subscribeAuth`
  and `AuthGate` now treat anonymous sessions as signed out, so the email
  sign-in prompt is shown

- **Supabase** clients could insert `analytics_sessions` rows directly and
  choose `country_code`, `region`, `is_anonymous`, `created_at`, and rewrite
  any column of their own sessions. Migration 013 makes the geo-session edge
  function the only way to create a session, restricts client updates to
  `ended_at`/`duration_seconds`, and caps each session at 500 events

- **Supabase** submission columns other than the kernel parameters were
  unvalidated server-side: negative counts, `NaN`/`Infinity` floats, unbounded
  text, and an unbounded `extra_metadata` that is republished to every visitor.
  Migration 014 adds length caps, two-sided finite range checks, an ORCID
  format check and a 4 KB `extra_metadata` cap, and aligns CaTune's
  `lambda`/`sampling_rate` minimums with the client. Constraints are added
  `NOT VALID`; existing rows must be checked and the constraints validated
  manually

## [2.7.2] - 2026-08-27

### Fixed

- **Community** the simulated indicator is now recorded on submission so the
  demo filter matches (PR #177)

### Changed

- CI builds abi3 wheels for the Python package, repairs the publish matrix, and
  smoke-tests the result (PR #175)

## [2.7.1] - 2026-08-21

### Added

- **CaDecon** MATLAB `.mat` file import — `parseMat` in `@calab/io` lets the
  CaDecon GUI accept `.mat` alongside `.npy`/`.npz` (PR #170)
- **CaDecon** results export — a download button producing a `.zip` containing
  the activity traces (`.npy`, `.npz`, or `.mat`, matching the input file type)
  and a JSON of run parameters, enabled once a run completes (PR #172)

### Fixed

- Solver: use `isolate_lowest_one` in the Fenwick tree update (PR #171)
- **CaDecon** trace-array selection is now meaningful for `.mat` imports (PR #170)

## [2.7.0] - 2026-07-23

### Changed

- **CaDecon** kernel-RMSE convergence metric and reworked asymptote dashboard —
  convergence is tested on the peak-normalized RMSE between successive
  iterations' bi-exponential kernels, which avoids the previous
  (peak time, FWHM) delta's over-sensitivity to jitter on the poorly-constrained
  rising edge (PR #169)

## [2.6.0] - 2026-07-08

> Covers every change since `v2.5.0` (PR #168).

### Added

- **CaDecon** noise-constrained sparsity — an optional `noise_constrained`
  spike-inference mode that picks the binarization threshold as the sparsest
  spike support whose residual still reaches the data-derived noise floor,
  instead of the fit-maximizing threshold. Knob-free and off by default;
  suppresses spurious low-SNR spikes. Exposed through the WASM solver, the
  CaDecon UI, and the `calab.solve_trace` Python binding (PR #168)

## [2.5.0] - 2026-07-08

> Covers PRs #153–#167 (all merged 2026-07-08).

### Added

- **CaDecon** bi-exponential fit outcome surfaced as `FitMode`
  (`TwoComponent` / `SlowOnly` / `Degenerate` / `Empty`) on the kernel result;
  Python `fit_biexponential` now returns an 8-tuple (trailing `fit_mode` string)
  and `BiexpFitResult` gained a `fit_mode` field; KernelDisplay warns when
  subset fits are degenerate (PR #162)
- **CaDecon** convergence redesign — converge in kernel **shape space** (peak
  time + FWHM asymptote) with median-tail kernel selection and both filters on
  by default (PR #154), plus an **asymptote dashboard** charting the four
  convergence signals (PR #155)
- Shared uPlot chart primitives in `@calab/ui/chart` — colorblind-safe
  Okabe-Ito palette (`TRACE_COLORS`, `GROUND_TRUTH_COLORS`, `KERNEL_FIT_COLORS`,
  `METRIC_COLORS`, `subsetColor`), viridis colormap (`VIRIDIS_LUT`,
  `viridisRGB`/`viridisCss`), tick math (`niceTicks`), and axis/cursor/range
  helpers (`chartAxis`, `labeledAxis`, `syncCursor`, `safeRange`) (PRs #158, #159, #160)

### Changed

- **CaDecon** raster overview uses the shared viridis colormap and drops the
  intensity colorbar (activity is assumed to span 0→full; absolute values are
  not meaningful) (PR #159)
- `calab-solver` tuning-constant hygiene: introduced `SeedConfig`, shared
  `baseline::DEFAULT_BASELINE_QUANTILE`, and a named `BASELINE_EMA_WEIGHT`;
  deduplicated the bi-exponential fast-component grid bounds so the grid search
  and golden-section refinement cannot drift (no behavior change) (PR #163)
- Tooling: ignore local Python virtualenvs `.venv*/` (PR #156)
- Documentation: reconciled repo docs with the CaDecon review series (PR #164),
  aligned the CaDecon tutorials with it (PR #165), and backfilled the changelog
  from git history (PR #167)

### Fixed

- `calab-solver` FFI boundaries (WASM and PyO3) reject non-finite (NaN/Inf)
  input traces with an explicit error instead of returning garbage results
  (PR #161)
- Solver: banded AR(2) forward model aligned via a one-sample source delay so
  the reconvolution matches the double-exponential kernel (PR #157)
- CaDecon: correct per-subset kernel attribution + init/variance robustness
  (PR #153)

## [2.4.0] - 2026-03-20

> Covers the entire 2.4.x line (PRs #99–#152). Reconstructed from git history;
> closely-related PRs are consolidated into single bullets for readability.

### Added

- **`calab` Python package** — CaDecon Python bridge with config, autorun,
  progress, and auto-export (PRs #108, #109); headless-browser batch mode +
  InDeCa PyO3 bindings (PR #110)
- Shared Rust **simulation module** producing synthetic ground-truth traces,
  exposed to both Python and WASM (PR #113)
- Solver: peak-seeded initial-kernel auto-estimation (PR #103); an independent
  fast component in the bi-exponential fit (PR #105); a `skip` parameter for
  bi-exponential fitting (PR #99)
- Migrated the kernel parameterization from (tau_rise, tau_decay) to
  (t_peak, FWHM) (PR #104)
- CaDecon tutorial set (PR #151)
- Draggable minimap edges on the trace overview (PR #145)
- Sphinx + ReadTheDocs documentation site for the Python package (PR #115)

### Changed

- Performance: CaDecon iteration hot paths (PR #107); solver
  cleanup/dedup/optimize (PR #106); snappier Peak/FWHM slider drag (PR #134)
- Tooling: ESLint/Prettier/lint-surface cleanup (PR #120); prune unused exports
  and internalize test-only surface (PR #125); bump GHA for Node 24 and clear
  reactivity lint (PR #133); gitignore the whole `.claude/` directory (PR #135)
- CI: Rust + Python lint/type jobs, a build matrix, and SHA-pinned actions
  (PR #124)
- Tests: smoke / export-roundtrip / sub-frame-timing / warm-start quick-wins
  (PR #127); CaDecon iteration-manager state transitions (PR #128); iteration-
  store & multi-cell-store reactivity (PR #129); geo-session edge function +
  RLS policy matrix (PR #130); bridge timeout & mid-run crash detection (PR #131)
- Documentation: separated CaTune and CaDecon into dedicated guides (PR #117);
  promoted CaDecon to stable + root README update (PR #118); reviewed/improved
  all Python docs (PR #116)

### Fixed

- Address pre-merge audit findings — WASM drift, RLS PII, FFI panics, config,
  tests (PR #150)
- Solver: corrected a binning-induced time offset in iterative kernel fitting
  (PR #102); golden-section refinement bug fix (PR #147)
- CaTune: GT marker alignment + spectrum/zoom-window perf sweep (PR #142);
  repair tutorial highlighting after the Peak/FWHM migration (PR #143)
- Headless: prevent resource leaks on browser start/close failures (PR #121)
- Logic + UX polish — tau constraints, bridge errors, reactivity (PR #126)
- Community: show bridge/training submissions and hide demo presets under
  User data (PR #152)
- CI deploy: bump the install-action pin to fix a wasm-pack 404 (PR #148)

### Security

- Hardened the bridge URL, added localhost bridge auth, and secured the
  geo-session edge function (PR #122)
- Locked down analytics row-level security (PR #123)

## [2.3.0] - 2026-02-26

> Covers the entire 2.3.x line (PRs #85–#96). Reconstructed from git history.

### Added

- **CaDecon** — a new app for automated calcium deconvolution (the InDeCa
  algorithm) that estimates the kernel and deconvolution parameters directly
  from the data, no manual tuning required: app scaffold + data loading +
  subset UI, the InDeCa compute engine with warm-start, visualization / QC
  distributions / drill-down, community-database integration, and ground-truth
  overlay (PRs #85, #86, #87, #88, #90, #91)
- Usage analytics extended to track CaDecon submissions (PR #93)

### Changed

- CaDecon left-sidebar layout/UX (PR #89); convergence-UI improvements and
  kernel-estimation groundwork, including rise-time-collapse mitigation (PR #94)
- CaTune: log-scale DualRangeSlider, card-grid fix, tutorial baseline docs (PR #96)
- Performance: FISTA pipeline (SIMD, loop fusion, Fenwick baseline) (PR #92)

### Fixed

- Solver: alpha/PVE double-counting and energy-pooling correctness (PR #91)

## [2.2.0] - 2026-02-23

> Covers the entire 2.2.x line (PRs #65–#84). Reconstructed from git history.

### Added

- **`calab` Python package** greatly expanded — PyO3 bindings, CaImAn/Minian
  loaders, browser bridge, and a CLI (PR #66)
- Community: DataSource tracking + bridge export button & heartbeat detection
  (PR #67)
- Solver: banded AR(2) O(T) convolution + box constraint (PR #78)
- Dynamic worker-pool scaling with a URL override (PR #77)
- Admin dashboard: analytics breakdowns and bulk moderation (PR #69)
- Chart/UX: transient-zone visual indicator (PR #81)
- Tutorials: Python Package tutorial (PR #68); Python syntax highlighting in
  code blocks (PR #75)

### Changed

- Moved the Rust solver to `crates/solver/` with dual WASM (`jsbindings`) /
  PyO3 (`pybindings`) Cargo features (PR #65)
- Replaced the export-to-Python page with a dismissible modal (PR #79)

### Fixed

- CaTune: minimap no longer pushes the zoom window off-screen (PRs #70, #82);
  clamp rise/decay sliders to prevent a negative kernel (PR #83)
- Analytics: reliable session-duration tracking via heartbeat (PR #84)

## [2.1.0] - 2026-02-20

> Covers the 2.0.8, 2.0.9, and 2.1.x patch line (PRs #58–#64). Reconstructed
> from git history.

### Added

- **Usage-analytics pipeline + admin dashboard** (PR #62)
- Shared **auth menu** in the header across all CaLab apps (PR #61)
- Community: highlight your own submissions in the scatter plot (PR #63)
- Comprehensive README files across all packages and apps (PR #58)

### Changed

- Made `@calab/community` app-agnostic (PR #60)
- Documentation: improved tutorial terminology and scientific accuracy (PR #59)

### Fixed

- Codebase-wide quality sweep — 26 fixes (PR #64)

## [2.0.6] - 2026-02-19

### Changed

- Extracted `FftConvolver` from Solver to enable split borrows in Rust WASM (PR #56)
- Replaced AR model reference with double-exponential time constants in CaTune description

### Fixed

- Consistent CaLab version display across all pages (PR #57)

## [2.0.5] - 2026-02-19

### Added

- Screenshots and version superscript to landing page (PR #55)

### Changed

- Extracted shared `Card`, `CardGrid`, and `Tutorial` components to `@calab/ui` (PR #54)
- Renamed package scope from `@catune` to `@calab` (PR #53)

## [2.0.4] - 2026-02-19

### Added

- Unit tests for `@calab/core` (~48 tests) and `@calab/community` (~22 tests) (PRs #48, #49)
- Shared `CompactHeader` component in `@calab/ui` (PR #50)
- `base.css` aggregate import for shared styles
- Glob-based `build-apps.mjs` and dynamic `combine-dist.mjs` for app auto-discovery (PR #51)
- App template (`apps/_template`) and `docs/NEW_APP.md` guide (PR #52)
- This changelog

### Changed

- Barrel exports trimmed to only externally consumed symbols (PR #47)
- CI build step uses `build:apps` instead of hardcoded app names

### Fixed

- `@calab/io` missing direct `valibot` dependency (phantom dep via `@calab/core`) (PR #47)

## [2.0.3] - 2026-02-18

### Changed

- Extracted chart logic to `@calab/compute` and shared CSS to `@calab/ui` (PR #46)
- Removed dead code — unused exports, signals, props, barrel re-exports (PR #45)
- Naming, import, and minor cleanup across monorepo
- Fixed 5 architecture boundary issues from codebase audit
- Optimized build pipeline and CI caching

### Fixed

- AR2 dt mismatch, ESLint rule override, CaRank missing memo (PR #45)

## [2.0.2] - 2026-02-18

### Fixed

- Capitalize app names in deploy URLs (CaTune, CaRank)

## [2.0.1] - 2026-02-18

### Fixed

- Bundle worker properly for production builds

## [2.0.0] - 2026-02-18

Major restructuring into a monorepo with reusable packages.

### Added

- `@calab/core` — WASM adapter, export schema, types (PR #42, #43)
- `@calab/compute` — worker pool, warm-start cache (PR #43)
- `@calab/io` — file parsers, validation, export (PR #43)
- `@calab/community` — Supabase DAL, submission logic (PR #43)
- `@calab/tutorials` — tutorial definitions, progress persistence (PR #43)
- `@calab/ui` — DashboardShell, DashboardPanel, VizLayout (PR #44)
- **CaRank** app — trace quality ranking with file import and SNR ranking (PR #44)
- Multi-app build pipeline with `combine-dist` script and base paths
- npm workspaces monorepo structure (PR #42)

### Changed

- Moved CaTune app into `apps/catune/` workspace
- Renamed Python package from `catune` to `calab`
- Renamed repo references from CaTune to CaLab
- Stabilized tooling and codified conventions (Prettier, ESLint, CI) (PR #41)

[2.6.0]: https://github.com/miniscope/CaLab/compare/v2.5.0...HEAD
[2.5.0]: https://github.com/miniscope/CaLab/compare/v2.4.10...v2.5.0
[2.4.0]: https://github.com/miniscope/CaLab/compare/v2.3.8...v2.4.10
[2.3.0]: https://github.com/miniscope/CaLab/compare/v2.2.7...v2.3.8
[2.2.0]: https://github.com/miniscope/CaLab/compare/v2.1.2...v2.2.7
[2.1.0]: https://github.com/miniscope/CaLab/compare/v2.0.6...v2.1.2
[2.0.6]: https://github.com/miniscope/CaLab/compare/v2.0.5...v2.0.6
[2.0.5]: https://github.com/miniscope/CaLab/compare/v2.0.4...v2.0.5
[2.0.4]: https://github.com/miniscope/CaLab/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/miniscope/CaLab/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/miniscope/CaLab/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/miniscope/CaLab/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/miniscope/CaLab/releases/tag/v2.0.0
