# Factors as the default for recordings: Final settle and Extract on factors against the file (29 Nov 2026)

Question (PI): do factors generally work as the default, or are there tradeoffs that mean they should only be an
option?

Since v2.23.0 a recording on a machine with WebGPU compresses its preprocessed frames during Discover into factors
(64 px tiles on two offset grids, 600-frame windows, randomized SVD, lag-1 rank cut) and its Final settle and Extract
read the factors. `?factors=0` re-reads the file. Discover works on pixels either way. Every `qc_eval` number in the
results notes of 22–28 Nov is the file path; the PI's browser runs were on factors.

**Scope of the decision: recordings only.** A stream has no file to re-read, so its settle and Extract stay on
factors whatever is decided here (`2026-11-24-settle-factors.md`: a stream's footprints gain a lot from them).

Sections 1 and 2 (the plan and the decision rule) were committed (`55d66bf2`) before any scored run. One exception
to "before any score": the harness smoke test, an 1,800-frame pair of `v3_motion_s5` (a primary sim, cut short),
was run through the scorer before that commit to debug it. The rule's text was not changed after it. Anything
decided after a score was read is marked **(post hoc)**.

## 1. Plan

### What exists already

- `2026-11-24-settle-factors.md`: the settle on factors against the settle on the file, one sim (`motion_s5`) and
  `wl24` (200 px), two seeds. Sim: equal. `wl24`: repeatability 0.895 against 0.918, fewer faint skirt pixels.
- `2026-11-25-gpu-recording-gate.md`: the app both ways on V4, `wl24` and two sims. After Discover the run is 55–57 %
  shorter; Discover is 4–9 % longer; on the sims the traces of Extract on factors are closer to the truth; the app's
  cell counts differ between the arms at 200 px.
- `2026-11-25-factors-settle-attribution.md`: the settle itself is not faster on factors (88–89 against 99 frames/s).
- `2026-11-24-gpu-compressor-check.md`: the GPU compressor's factors are the CPU compressor's to float rounding.
- The SVD design probe (`~/Projects/cala-data/svd/DESIGN.md`, not in the repo): the rank cut keeps strong events
  whole and cuts events below peak SNR 4 in their own window.

What is missing: several seeds and sims with truth, dim cells looked at separately, traces of Extract on factors
against truth in `qc_eval`, 600 px real recordings, and the two effects (settle source, Extract source) told apart.

### Harness change

`qc_eval` had no Extract on factors (its `--dump` pass reads the file). This branch adds `--extract-factors DIR`:
the final library's traces from the factor windows in `DIR`, solved as the app's `solveWindow` does (every window
cold; from the factors without rebuilding a frame, or on rebuilt frames when a pixel without data lies under the
library). It prints the windows on each route and writes `dump_{trace,signed}_factors.f32` and
`traces_signed_gt_factors.tsv`.

### Arms

Both arms are the shipped app arm of the last week's notes, on one binary (this branch):

```
--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
--merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-frames N --settle-batch 16
--settle-steps 0.0625 --no-heldout --settle-libs --dump --slow-seed S        (N = the run's frames; --motion where noted)
```

| arm | adds                                                                                      | models                        |
| --- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| `R` | `--extract-factors F's factors`                                                           | `?factors=0`: file and file   |
| `F` | `--factors-out DIR --factors-tiling offset --settle-source factors --extract-factors DIR` | the default: factors, factors |

Each run gives two sets of traces of its final library: Extract on the file (`--dump`) and Extract on factors. So
there are four cells, named settle source then Extract source: **`RR`** (the file path), **`FF`** (the default), and
`RF` and `FR`, which tell the settle's effect from Extract's. The headline comparison is `FF − RR`.

- **Pairing.** `--factors-out` cannot be combined with `--branch-after`, so the two arms are two runs of the same
  seed. The pairing is checked, not assumed: `footprints_settle0.bin` (Discover's library at the settle's start) must
  be byte-identical in both arms of every pair. A pair that fails the check is reported and left out.
- **Fidelity to the app.** Offset grids, 600-frame windows and the CPU compressor's default rank rule, which the GPU
  route reproduces to rounding. The factor settle rebuilds frames as the app's `FactorReader` does. `F`'s log must
  say `raw frames read 0` for Extract. As in the app, Extract on factors runs without the solver's consolidated ring
  gradient and Extract on the file with it (the same equations and stopping rule; the sums differ in rounding). Not
  modelled: the app's settle pool (a second look-back worker at Max on 12
  or more cores, factors only), and whatever the GPU route does to Discover's timing. Those are covered by the app
  check.

### Data

| set                  | recordings                                                                   | seeds                 | role                        |
| -------------------- | ---------------------------------------------------------------------------- | --------------------- | --------------------------- |
| sims, primary        | `sims-v3`: `v3_static`, `v3_motion` (`--motion`), 600 px, 9,600 frames       | sim seeds 5–9, slow 1 | truth; the rule's sim gates |
| sims, secondary      | `size16_motion`, `size6_motion`                                              | sim seeds 5–9, slow 1 | other cell sizes; reported  |
| sims, sensor pattern | `sims-fpn` `fpn` (`--motion`), if it runs under the shipped arm              | as available          | early frames; reported      |
| real, sparse         | Samara `14_57_02` and `14_30_33` (600 px, 18k frames), `--motion`            | slow 1, 2             | truth-free proxies          |
| real, dense          | the workshop recording (600 px, 23,711 frames), `--motion`                   | slow 1, 2             | truth-free proxies          |
| real, reference      | Minian's `pipeline-demo` (Miniscope V3, 2,000 frames, `--fps 6`), `--motion` | slow 1, 2             | a short recording; reported |

- Real runs use the first 12,000 frames (Samara) and the first 16,000 (workshop), so that the frames after the cut
  were seen by no run. Each final library is then solved, fixed, over the whole recording
  (`--library L --dump`), and the held-out measures are taken after the cut.
- `static_s5` and Samara `10_43_21` were looked at in the design probe: smoke tests only.
- `wl24` and V4 are on the evaluation SSD, which is not mounted. Not run.
- There is no dim-cell sim. Dim cells are a bin of each sim: the third of the detectable units with the lowest
  `gt.tsv` `snr`, pooled over the arm's five sims (the cuts depend on the truth only).
- Runs go in priority order (primary sims, real, secondary sims, the rest) through the shared `heavy.sh` slots. What
  did not finish is listed under "Not covered".

### Measures

Sims, per run, medians over matched cells (`settle_size.py`: Hungarian on footprint r ≥ 0.7, detectable units):

- cells, matched, unmatched (false cells);
- footprints: light left out (`missed`), excess on a neighbour's core (`excess_nb`), core shape error (`err_core`),
  footprint r; all cells and the dim bin;
- traces: Pearson r of the signed trace with the matched unit's true trace; all cells, the dim bin, and the frames
  before the run's first flat-field map against the frames after it (Extract on factors solves Discover's frames,
  which have no flat field before the first map; Extract on the file applies the final map from frame 0);
- crosstalk: for matched pairs closer than 1 cell diameter, the trace correlation minus the true traces'
  correlation (median).

Real, per run:

- held-out score as a share of signal (`settle_size.proxies`, frames after the cut, fixed library, file frames);
- close-pair excess (trace correlation of pairs closer than 1 D minus pairs at 1.5–3 D, D = 10 px);
- repeatability per arm: median cosine and count of the cells the two slow seeds share (one to one, cosine ≥ 0.7);
- footprint size: pixels with light, pixels at ≥ 10 % of peak (reported; no truth);
- same Discover, `F` against `R`: cosine of each cell's two footprints (reported);
- traces, `FF` against `RR`, per cell: r and `sd(x − y) / sd(y)` (reported; no truth).

Cost: from the app check and the existing notes. `qc_eval` wall times under shared load are not used.

### App check

One headed-Chrome run each way (`?factors=0` and the default) on one recording, real GPU, one browser job at a time
under `UI.lock`:

- times of Discover, Final settle and Extract, peak memory, factor bytes on disk;
- cells at Discover's end and at the end, frames dropped for the slow loop, settle workers, `factor_windows_rebuilt`;
- whether Discover differs between the arms. If it does, the `qc_eval` pairing (identical Discover) understates the
  difference between the two app paths, and the note says so.

## 2. Decision rule (written before scoring)

A difference is **beyond noise** (the convention of `2026-11-28-cell-size-v3.md`) when the paired mean Δ over the
five sims is worse than the margin **and** its 95 % t-CI (n = 5) excludes 0. Δ is always `FF − RR` for traces and
`F − R` for footprints, per sim, on the cells matched in both arms.

### Sim gates (each on `v3_static` and on `v3_motion`)

| id  | measure                                  | margin (worse by more than) |
| --- | ---------------------------------------- | --------------------------- |
| S1  | matched true cells / detectable (recall) | 0.01                        |
| S2  | unmatched cells / cells (1 − precision)  | 0.01                        |
| S3  | light left out, median                   | 0.01                        |
| S4  | core shape error, median                 | 0.005                       |
| S5  | excess on a neighbour's core, median     | 0.005                       |
| S6  | trace r, median, all matched cells       | 0.01                        |
| S7  | close-pair crosstalk, median             | 0.02                        |
| D1  | trace r, median, dim bin                 | 0.03                        |
| D2  | light left out, median, dim bin          | 0.02                        |

S1 and S2 are expected to be 0 by construction: the settle freezes the cell set (548 against 548 in the 24 Nov
note). They are gates anyway, in case a settle drops cells.

The dim bin has wider margins on purpose: the PI accepts some loss on dim signals if it is measured. D1 and D2
decide between "default" and "default with caveats", not between "default" and "option".

### Real gates (per recording; three recordings)

| id  | measure                              | fails when                                                                              |
| --- | ------------------------------------ | --------------------------------------------------------------------------------------- |
| R1  | held-out share, mean of two seeds    | `F` is below `R` by more than the larger of `R`'s two-seed range and 20 % of `R`'s mean |
| R2  | close-pair excess, mean of two seeds | `F` is above `R` by more than 0.02                                                      |
| R3  | repeatability (median cosine)        | `F` is below `R` by more than 0.02                                                      |

R3's margin is set knowing the one earlier result: `wl24` had 0.895 against 0.918, a gap of 0.023, which would fail.
Two seeds give one repeatability number per arm, so R3 on one recording is weak evidence; the rule counts
recordings.

### Verdict

- **Default (as now)**: every S gate passes on both primary arms, D1 and D2 pass, and every real gate passes on at
  least two of the three recordings, with no real gate missed by more than twice its margin.
- **Default with caveats**: the S gates and the real condition hold, but D1 or D2 fails, or the early-frame traces,
  a secondary sim arm or the short recording are worse beyond noise at the S margins. The default stays; the
  release notes and the user guide name the measured loss and the case it applies to, and the file path becomes a
  visible setting instead of a URL flag.
- **Option**: an S gate fails on a primary arm, or a real gate fails on two or more recordings. Recordings go back
  to the file by default and factors become the opt-in.
- **Cost side.** Factors exist for speed and look-back. If the app check does not show the run finishing sooner on
  factors (Discover's end to Extract done), a "default" verdict needs that explained; quality equal to the file path
  at no time gain is not a reason to keep a second path on by default.

What the setting would be, in either direction: one choice in the run setup's advanced section, "Final settle and
Extract read: the compressed frames (faster) / the recording (re-read)", a params field recorded in the run record
(the export already records `settle_source` and `source`). `?factors=0` stays as the measurement flag.

The following sections are filled in after the runs.
