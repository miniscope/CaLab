# Joint runs on factors: measurement plan and decision rule (3 Dec 2026)

Question: should a cala Joint run (several sessions, one run, one library) take the factor route that single
recordings take (Discover compresses its preprocessed frames into factors; the Final settle and Extract read frames
rebuilt from them), by default?

Design and decision on the lab wiki: "Log/2026-12-03 Claude cala Joint runs on factors design" and "Decision/2026-12-03
cala Joint runs move to factors with whole-run fallback". Daniel's answers there bind this plan: the fallback is whole
run only (every session on factors or every session on the file); default-on needs the whole run at least 25 % shorter
**and** Discover at most 15 % longer **and** the footprint and trace gates passing; rim cells of a re-registered
session are a caveat, not a gate; the gates decide the settle-engine question (the frame engine on the file against
the window engine on factors) without chasing the engines' agreement gap first.

**This note was committed before any scored run** (the commit that adds it is the reference). The unscored harness
checks listed under "Harness" were run before it; no scorer ran on them. Anything decided after a score is read will
be marked **(post hoc)** in the results section, which is added below this plan later.

## 1. What exists and what this plan builds on

- `2026-11-29-factors-default.md`: factors as the default for single recordings. Its S and D gates and margins, its
  pairing check and its real-data proxies are reused here unchanged where they apply.
- `2026-11-30-settle-window.md`, `2026-11-30-settle-window-app.md`: the window engine of the Final settle on factors
  and its crop, as shipped.
- `2026-11-13-session-boundary.md`, `2026-11-13-session-boundary-fix.md`: the stitched two-session sims and the
  boundary fixes (`--session-fix`).
- The Extract profile (wiki "Log/2026-12-03 Claude cala Extract profile"): replay Joint run of 4 Samara sessions,
  626 s end to end, Extract on about two cores.

## 2. Harness (PR 0 of the design; no product change)

- `qc_eval --factors-out` ends a window at every `--sessions` start, and a session whose last window would be one
  frame ends `599 + 2` (`calab_cala::compress::window_cuts`, unit-tested in `src/compress/cuts.rs`). The settle on
  factors (`FactorFrames`, the window engine's trigger, the crop) and `--extract-factors` read those ragged windows.
  Without `--sessions` the windows are the plain 600-frame grid as before: on a 1,300-frame `v3_motion_s5` run with
  `--factors-out --settle-source factors --settle-engine window --extract-factors`, the main and branch binaries give
  byte-identical factor files and output files identical after `cmp_runs.py`'s wall-time mask (the PR body has the
  check). The same run with `--sessions 650 --session-fix all` writes windows at 0, 600, 650 and 1,250. The app gets the same rule in PR 1
  (`windowCuts`); the two must agree, and the check is the window list of a stitched sim in both (section 4, App).
- `tools/cala-eval/join_sessions.py join`: several session folders as one `qc_eval` input (APFS clones renumbered
  `0.avi, 1.avi, ...`), printing the `--sessions` list. `qc_eval` reads one folder of numbered AVIs, so this is
  what lets it run Samara's four sessions as one recording. Samara's Joint of 4 gives
  `--sessions 17878,35757,53632` (71,508 frames).
- `tools/cala-eval/join_sessions.py split`: a stitched sim as an animal folder of two session folders that the
  project page opens as a Joint of two. A stitched sim is one folder (one session to the app), so it does not open
  as a Joint of two by itself; the split clones whole AVI files, so the boundary must fall on a file boundary.
  Checked (unscored): `v3_motion_s5` split at 5,000 opens on the project page as two sessions (5,000 and 4,600
  frames), and `memory-measure.mjs --project --mode joint` starts the Joint run and reads past the boundary.
- `apps/cala/scripts/memory-measure.mjs`: the project-page flow (`--project`, the default for a folder of sessions;
  `--mode joint|separate`, `--keep`), `--tap` and `--profile-extract`. The harness's old multi-session flow waited
  for elements the project page no longer has; it is replaced.

## 3. Arms

The product arms, in the app:

| arm | page                             | Final settle                                 | Extract             |
| --- | -------------------------------- | -------------------------------------------- | ------------------- |
| `R` | `?factors=0` (today's Joint run) | frame engine, frames re-read from the files  | replay of the files |
| `F` | `?factors=gpu` (PR 2's opt-in)   | window engine on the factors (with its crop) | Extract on factors  |

**An `F` run counts only if its run record says factors for both stages** (`final_settle.source` and Extract's
`source`). On main, `?factors=gpu` on a Joint run still compresses on plain tiles and settles on the file; `F` needs
the PR 2 build. A run that fell back to the file is reported with its reason and run once more; two fallbacks in a row
on the same data are themselves a finding and block "default on".

In `qc_eval`, two runs per recording and seed, as on 29 Nov (`--settle-source` is not a tail flag, so one Discover
cannot branch into both settles): `F` dumps the factors and settles on them, `R` settles on the file, and each run's
final library is extracted both ways (`--dump` on the file; `--extract-factors` on `F`'s factor folder, which `R`
reads too). The pairing is checked, not assumed: both runs' `footprints_settle0.bin` must be byte-identical. The
four cells, named settle then Extract: **`RR`** (today), **`FF`** (the treatment), `FR` and `RF`. `FR − RR` is the
settle (engine and source together, as they ship together), `RF − RR` is Extract's source. The headline is
`FF − RR`.

- Base flags: the shipped app arm of `2026-11-29-factors-default.md` section 1 with `--settle-frames N` (N = the run's
  frames), `--motion`, `--factors-out DIR --factors-tiling offset`, `--sessions B --session-fix all` (the app's
  boundary fixes: re-registration, flicker re-seat, floor and noise rescale).
- Settle arms: `R` = the app's frame engine on the file, `--settle-observe full --settle-batch 16` (arm
  `b16-full` of `2026-11-30-settle-window.md`); `F` = the window engine on factors as shipped,
  `--settle-source factors --settle-observe stats --settle-batch 600 --settle-due 600 --settle-publish 600
--settle-engine window --settle-crop`.
- Fidelity checks before scoring (any failure is fixed before the first score, not after): every `F` log says
  `settle engine: window (N by projection, M on rebuilt frames)` and Extract on factors reads 0 raw frames; the
  `F` dump's window list equals `window_cuts(sessions, frames, 600)`; both runs start from a byte-identical
  `footprints_settle0.bin`. The recipe ran once, unscored, on `v3_motion_s5` cut to 1,300 frames with
  `--sessions 650 --session-fix all`: both logs as required, `footprints_settle0.bin` identical.
- Known modelling gaps of `qc_eval` (covered by the app runs, reported, not corrected): it settles with the CPU
  compressor's factors (the GPU route's are the same to rounding, `2026-11-24-gpu-compressor-check.md`); its window
  engine steps the slow loop every 600 settle frames, which with ragged windows does not fall on window ends; with
  `--settle-frames N` it reads every window in order, where the app's `windowPlan` takes whole windows spread over
  the run under the Final settle's cap; the settle's noise map is the one Discover ended with (the last session's
  level), which is also what the design infers the app does, unverified.

## 4. Data

### Sims with truth (the S, D and B gates)

`sims-v3` `v3_motion`, sim seeds 5–9, slow seed 1, each stitched into two sessions with
`tools/cala-eval/stitch_sessions.py --boundary 5000`:

| arm               | stitch flags               | what it tests                                                       |
| ----------------- | -------------------------- | ------------------------------------------------------------------- |
| `ctl`             | (none)                     | a boundary with nothing changed: the cut and the cold window alone  |
| `shift15gain1.25` | `--shift 9,12 --gain 1.25` | a re-registered session with a strip without data, and a light step |
| `rot1`            | `--rotate 1`               | a rotation the re-registration must undo                            |

The boundary is at frame **5000**, not the 4,800 of the 13 Nov sims, on purpose: 4,800 is 8 × 600, so a stitch there
gives the same windows with or without the session cut and would never exercise it. 5,000 gives session A
8 × 600 + 200 and session B 7 × 600 + 400 frames, so the cut ends a 200-frame window at the boundary. It is also
a file boundary (minisim writes 1,000 frames per AVI), so `join_sessions.py split` can make the app's Joint of two from
the same stitch. The one-frame tail rule is exercised by one unscored `qc_eval` run, `ctl` seed 5 with
`--frames 9201` (session B 4,201 = 7 × 600 + 1 frames): the dump must hold `w0008600` of 599 frames and `w0009199` of
2; reported, not gated (the rule is unit-tested).

The perturbation is applied by `stitch_sessions.py` to the raw 8-bit frames of session B outside cala (geometry moves
the tissue only, the sensor's vignette and glow stay fixed; edges brought in from outside are filled with session A's
time-mean tissue plus model noise; the ground truth is shared). Outputs go to `~/Projects/cala-data/sims-joint/`.

### Real: Samara's Joint of 4 (the R gates)

Animal 1560, sessions `10_31_33`, `10_43_21`, `10_55_21`, `11_07_13` (24 Dec 2024; 17,878 + 17,879 + 17,875 + 17,876
frames, 600 px, 29.79 fps), from `~/Downloads/Samara Data` through `join_sessions.py join` (clones; the raw folders and
`calab-project/` are never written). Slow seeds 1 and 2.

**Held-out frames.** A Joint run uses every frame of its sessions, and the R gates need frames no run has seen. The
design proposed a fifth session of the same day solved with each library fixed. There is none: the animal's other
sessions in the folder are from 25–27 Dec, a different day each (and possibly a moved field of view). So the
`qc_eval` real runs are a Joint of 4 cut short, as `2026-11-29-factors-default.md` cut its real runs: Discover runs
on frames `0 .. 65632` (all of sessions 1–3 and the first 12,000 frames of session 4, `--frames 65632
--sessions 17878,35757,53632`); each final library is then solved, fixed, over all 71,508 frames
(`--library L --dump --motion --sessions ... --session-fix all`: the boundary fixes run in pass 0 whether or not a slow
loop runs; an unscored 1,300-frame fixed-library run with `--sessions 650` logged its `session_boundaries.tsv` row),
and the held-out measures are taken on frames from 65,632 on (the last 5,876
frames of session 4, about 3.3 min). The full Joint of 4 runs in the app (below).

### App (headed Chrome, real GPU)

- Samara's Joint of 4, defaults at Max, look-back on, Final settle Standard, `F` from the PR 2 build:
  `memory-measure.mjs --project --mode joint --lookback --tap --every 1 --headed`, in the order **F R F R**, one browser job at
  a time under `UI.lock`, nothing else heavy on the machine.
- One stitched `shift15gain1.25` sim (seed 5), split with `join_sessions.py split` into a Joint of two, once each way:
  the rim strip, the crop and the windows solved on rebuilt frames, seen in the app; and the app's window list
  against `qc_eval`'s for the same split (PR 1 and this harness must cut the same windows).

## 5. Measures

Sims, per run, medians over matched cells (`settle_size.py`, Hungarian on footprint r ≥ 0.7, detectable units), as in
`2026-11-29-factors-default.md`: recall, unmatched share, light left out, core shape error, excess on a neighbour's
core, trace r with truth (signed trace), close-pair crosstalk; all cells and the dim third (the detectable units with
the lowest `gt.tsv` `snr`, pooled over the arm's five sims). Every measure is taken over the whole run; the trace
measures (S6, S7, D1) also over session B alone (frames 5,000 on). Footprints are one per run, so the footprint
measures have no per-session form. Also:

- **B1**: trace r with truth over the first window of session B (frames 5,000–5,599), where Extract on factors
  starts cold and the rank cut starts from session A's last window.
- **B2**: rim cells of session B (centre within 20 px of the field-of-view edge): recall and trace r.

Real (Samara), per run: held-out share of signal (`settle_size.proxies`, frames from 65,632 on, fixed library, file
frames); close-pair excess (pairs closer than 1 D against 1.5–3 D, D = 10 px); seed-to-seed repeatability (median
cosine of the cells the two seeds share one to one at cosine ≥ 0.7).

App, per run: time from Run plan to Extract done, Discover's time (start to last frame), the Final settle's and
Extract's times; per-session QC of the exports (cells flagged per session, boundary flags); peak renderer footprint;
factor bytes on disk; the stage records' sources and reasons.

Reported without a gate: the share of Extract windows solved on rebuilt frames; the crop in pixels; the settle's
frames and visits; the mean kept rank of each session's first window against its second; `FF` against `RR` traces
per session on Samara (r and `sd(x − y) / sd(y)`); the `F` against `R` footprint cosine from the same Discover.

## 6. Decision rule (written before scoring)

A difference is **beyond noise** when the paired mean Δ over the five sims is worse than the margin **and** its 95 %
t-CI (n = 5) excludes 0 (the convention of `2026-11-28-cell-size-v3.md`). Δ is `FF − RR` for traces and `F − R` for
footprints, per sim, on the cells matched in both.

### Gates

Sim gates are taken on each of the three stitched arms (`ctl`, `shift15gain1.25`, `rot1`), each over the whole run,
and the trace gates (S6, S7, D1) also over session B alone. `rot1` is a full gate arm: the gates compare `F` with `R` on the same rotated data, so
damage the rotation does to both arms cancels in Δ.

| id     | measure                                                                  | fails when `F` is worse than `R` by more than                                                                                  |
| ------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| S1, S2 | recall; unmatched share                                                  | 0.01                                                                                                                           |
| S3     | light left out, median                                                   | 0.01                                                                                                                           |
| S4     | core shape error, median                                                 | 0.005                                                                                                                          |
| S5     | excess on a neighbour's core, median                                     | 0.005                                                                                                                          |
| S6     | trace r with truth, median, all matched cells                            | 0.01                                                                                                                           |
| S7     | close-pair crosstalk, median                                             | 0.02                                                                                                                           |
| D1     | dim third: trace r, median                                               | 0.03                                                                                                                           |
| D2     | dim third: light left out, median                                        | 0.02                                                                                                                           |
| B1     | trace r with truth, first window of session B                            | 0.01                                                                                                                           |
| R1     | Samara held-out share, mean of two seeds                                 | the larger of `R`'s two-seed range and 20 % of `R`'s mean                                                                      |
| R2     | Samara close-pair excess, mean of two seeds                              | 0.02 (above `R`)                                                                                                               |
| R3     | Samara repeatability, median cosine                                      | 0.02                                                                                                                           |
| Q1     | per-session QC of the app exports, each F/R pair of the F R F R sequence | `F` flags more cells than `R` by over 2 % of the cells in any session, in both pairs; or a boundary flag differs in both pairs |
| T1     | whole run in the app, Run plan to Extract done, median of two per arm    | `F` is not at least 25 % shorter than `R`                                                                                      |
| T2     | Discover alone in the app, median of two per arm                         | `F` is more than 15 % longer than `R`                                                                                          |

Reported, never a gate:

- **B2** (rim cells of the re-registered session B, recall and trace r): a caveat, by the decision. If `F` is worse
  beyond noise at 0.02, the user guide names it.
- **M1**: peak renderer footprint and factor bytes. It blocks only above 6 GB renderer footprint (the harness cap).
- The one-frame-tail run, the sim app check, and everything in section 5's "reported" list.

R3 rests on two seeds of one recording: one number per arm, weak evidence; it is a gate anyway because footprint
repeatability is what a Joint run is for. With one real recording each R gate must pass on it (there is no "two of
three" as on 29 Nov).

### Verdict

- **Default on**: every quality gate passes (S1–S7, D1, D2, B1 on all three sim arms, whole run and session B; R1–R3;
  Q1) **and** both time gates pass (T1, T2). PR 3 makes the factor route the default for Joint runs and deletes the
  Joint special case.
- **Fix and re-measure**: T1 and every quality gate pass but T2 fails. Discover's cost of factors is a known
  per-frame cost on the trace stage (`2026-11-30-compress-discover-cost.md`), so the verdict waits: that cost is cut
  and T2 is measured again on the same arms. The verdict is then decided by this rule.
- **Option**: T1 passes but a quality gate fails. Joint runs stay on the file by default; the factor route
  becomes a visible setting (not a URL flag), and the user guide names the failed gate.
- **Drop**: T1 fails. Without the whole-run gain there is no reason for a second path; PR 3 removes the Joint branch
  of PR 2 and this note says why.

Timing: the timed app runs sample every second (`--every 1`). T1 is the time from the Run plan click to the first
sample with Extract done (Extract on factors runs in the compress worker and sends no `pipeline-step` batches, so the
tap cannot time it); T2 is Discover's first to last batch in the `--tap` rows.

This is stricter than the design's draft rule, on purpose: the design had a "default on with a caveat" tier for D1,
D2 and `rot1`. Daniel's answer ("quality of footprints/traces being good still") makes the quality gates part of
"default on"; so D1 and D2 are gates here (a failure means "option"), and `rot1` needs no exception because Δ is paired.
B2 is the one caveat, as decided. T2 failing alone (T1 and quality passing) is neither "option" nor "drop": Daniel
chose to keep the Discover bar strict and to remove Discover's known cost of factors first rather than settle for an
option.

## 7. Order and budget

1. PR 1 (window cuts in the app) and PR 2 (the opt-in, the storage check) land first; `F` app runs need PR 2.
2. Stitch the 15 sims; run the `qc_eval` sim pairs (`F` and `R`), then the Samara cut runs
   (two seeds) and their fixed-library solves. At most 2 heavy jobs at once, each under 6 GB.
3. App runs: Samara F R F R, then the sim app check.
4. Score, add the results section to this note, then PR 3 by the verdict.

## 8. Results

Not run yet.
