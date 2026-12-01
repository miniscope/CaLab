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
  say `raw frames read 0` for Extract. The app's window is 30 s at the params' legacy rate of 20 fps, so 600 frames at every frame rate (`--dump-params` at `--fps 30`: `window_frames` 600; the app's compressor status on the workshop recording: 600). As in the app, Extract on factors runs without the solver's consolidated ring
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

## 3. Verdict

**By the rule of section 2 the result is "default", for 600 px recordings: factors work as the default, and can stay on. Three measured caveats come with it.** every sim gate passes on both primary arms, the dim-cell gates pass, and each real gate
passes on at least two of the three recordings. The caveats are smaller than the margins, but they are real, and one
of them is about speed, which is the reason factors exist:

1. **Dim cells lose a little trace accuracy when the recording does not move.** `v3_static`, dimmest third: median
   trace r 0.906 on the file, 0.893 on factors (−0.013 ± 0.004, 5 of 5 sims; 8 % of the dim cells lose more than
   0.05). It comes from Extract, not from the settle. With motion the same cells do not lose (`v3_motion` +0.004 ± 0.002; `size16_motion` +0.003 ± 0.004), and over all cells factors are equal (static) or better by 0.002–0.003 (motion).
2. **Footprints differ slightly on real recordings, and repeat slightly less well.** Same Discover, the two settles
   end at cosine 0.992–0.994 of each other (0.9994 on a sim in `2026-11-24-settle-factors.md`). Seed-to-seed repeatability is lower on factors on all
   four real recordings, by 0.003–0.004 (the margin was 0.02), with 2–5 % fewer cells shared on three of them. One Samara session
   fails the close-pair gate on one seed. Held-out scores are equal.
3. **The time gain is all in Extract, and it is smaller than believed.** Quiet machine, workshop recording, two runs
   each way: the run ends 10 % sooner on factors (380 s against 420 s). Extract takes 40 s instead of 145 s, but
   Discover is 26 % slower (141 s against 112 s) and the Final settle 22 % slower (197 s against 162 s). Peak memory
   is 0.4 GiB higher.

So there is no quality reason to make factors an option. There is a speed reason to look at the route again: two of
the three stages are slower with it (section 6).

Not established here: 200 px recordings (`wl24`, where the earlier gate failed; the SSD was not mounted), 6 px cells
beyond one sim, and the sensor-pattern sims.

## 4. Sims

Binary: this branch on main `eeb4b61c` (commit `55d66bf2` before the branch was rebased; the runs were not repeated on the later main) (identical output to main `eeb4b61c` on the `R` command without
`--extract-factors`, section 7). All 16 sim pairs had the same Discover (`footprints_settle0.bin` byte-identical). Every Extract on factors read 0 raw frames. 12 of the 16 sims had all 16 windows solved from the factors; four motion sims had 1 to 5 windows on rebuilt frames.

Δ is `F − R` (footprints) or `FF − RR` (traces): mean of the per-sim differences ± 95 % t-CI, n = 5. "base" is the
file path's mean.

### Gates

| id  | measure                      | margin | `v3_static`: base, Δ         | `v3_motion`: base, Δ        | result |
| --- | ---------------------------- | ------ | ---------------------------- | --------------------------- | ------ |
| S1  | recall                       | 0.01   | 0.933, −0.0003 ± 0.0007      | 0.920, −0.0005 ± 0.0015     | pass   |
| S2  | unmatched share              | 0.01   | 0.0085, +0.0003 ± 0.0008     | 0.066, +0.0005 ± 0.0014     | pass   |
| S3  | light left out               | 0.01   | 0.0562, +0.0016 ± 0.0008     | 0.0562, +0.0012 ± 0.0010    | pass   |
| S4  | core shape error             | 0.005  | 0.0043, +0.00016 ± 0.00012   | 0.0051, +0.00014 ± 0.00012  | pass   |
| S5  | excess on a neighbour's core | 0.005  | 0.0040, −0.0002 ± 0.0003     | 0.0080, +0.0005 ± 0.0005    | pass   |
| S6  | trace r, all cells           | 0.01   | 0.968, −0.0004 ± 0.0007      | 0.959, **+0.0030 ± 0.0013** | pass   |
| S7  | close-pair crosstalk         | 0.02   | −0.030, +0.0035 ± 0.0045     | −0.024, +0.0002 ± 0.0045    | pass   |
| D1  | trace r, dim third           | 0.03   | 0.906, **−0.0134 ± 0.0038**  | 0.889, **+0.0044 ± 0.0015** | pass   |
| D2  | light left out, dim third    | 0.02   | 0.0821, **+0.0055 ± 0.0018** | 0.0809, +0.0012 ± 0.0014    | pass   |

- Bold: the CI excludes 0. None exceeds its margin.
- The cell set is the same in both arms (717 / 717 ... 808 / 808 cells); the matched count differs by at most 2 per
  sim, from cells at the match threshold. Recall of the dim third is 0.850 / 0.849 (static) and 0.809 / 0.807
  (motion): the factors do not decide which dim cells are found, because Discover works on pixels.
- The factor settle leaves slightly more of the true light out (S3, 5 of 5 sims on both arms, 0.001–0.002), and more
  in the dim third on the static arm (D2). This is the "less faint skirt" of the 24 Nov note, at about 3 % of
  the share itself.

### Where the trace difference comes from

| measure (median trace r)       | `v3_static`      | `v3_motion`      | `size16_motion`  |
| ------------------------------ | ---------------- | ---------------- | ---------------- |
| all cells, `RF − RR` (Extract) | −0.0005 ± 0.0007 | +0.0032 ± 0.0011 | +0.0020 ± 0.0010 |
| all cells, `FR − RR` (settle)  | −0.0001 ± 0.0004 | +0.0001 ± 0.0004 | −0.0001 ± 0.0002 |
| dim third, `RF − RR` (Extract) | −0.0132 ± 0.0041 | +0.0042 ± 0.0017 | +0.0032 ± 0.0060 |
| dim third, `FR − RR` (settle)  | −0.0003 ± 0.0005 | −0.0007 ± 0.0018 | +0.0002 ± 0.0013 |

- **The settle's source does not move the traces. Extract's source does.** The same split shows on real recordings
  (section 5).
- Per cell, `FF − RR`, pooled over five sims:

| arm         | cells     |     n | median Δ | share better on factors | 10th percentile | worse by more than 0.05 |
| ----------- | --------- | ----: | -------: | ----------------------: | --------------: | ----------------------: |
| `v3_static` | dim third | 1,093 |  −0.0078 |                    0.28 |          −0.044 |                      84 |
| `v3_static` | middle    | 1,240 |  +0.0002 |                    0.52 |          −0.007 |                       0 |
| `v3_static` | bright    | 1,272 |  +0.0006 |                    0.82 |          −0.000 |                       1 |
| `v3_motion` | dim third | 1,063 |  +0.0019 |                    0.56 |          −0.022 |                      29 |
| `v3_motion` | middle    | 1,267 |  +0.0023 |                    0.78 |          −0.002 |                       7 |
| `v3_motion` | bright    | 1,303 |  +0.0012 |                    0.90 |          −0.000 |                       4 |

- Bright and middle cells are never hurt. The loss is a tail of dim cells: the rank cut drops events that are small
  in their own 600-frame window, as the design probe measured.
- Why the dim third gains under motion and loses without it is **not explained here (post hoc)**. One reading: with
  registration, the frame carries residual jitter that the low-rank frames smooth, and that gain outweighs the cut.
  It was not tested.

### Early frames (before the first flat-field map, frame 3,000)

| arm             | cells     | early frames, `FF − RR` | later frames, `FF − RR` |
| --------------- | --------- | ----------------------- | ----------------------- |
| `v3_motion`     | all       | +0.0033 ± 0.0013        | +0.0032 ± 0.0009        |
| `v3_motion`     | dim third | +0.0081 ± 0.0049        | +0.0038 ± 0.0019        |
| `size16_motion` | all       | +0.0022 ± 0.0010        | +0.0027 ± 0.0009        |
| `size16_motion` | dim third | +0.0042 ± 0.0068        | +0.0026 ± 0.0057        |

No early-frame loss on these sims. They have no sensor pattern, so this does not test the case the concern was
about (Discover's frames before the first map carry the pattern; the `fpn` sims were not run).

### Secondary arm: `size16_motion` (16 px cells, `cell_diameter_px` 16), five sims

Recall −0.0015 ± 0.0020, unmatched share +0.0015 ± 0.0020, light left out 0.0178 → 0.0178, core error −0.00001 ±
0.00011, trace r +0.0021 ± 0.0010 (dim third +0.0025 ± 0.0039), crosstalk +0.0008 ± 0.0022. One difference with a CI
that excludes 0: excess on a neighbour's core in the dim third, 0.0585 → 0.0617 (+0.0032 ± 0.0013, margin 0.005).
Nothing beyond noise at the S margins.

### `size6_motion`, one sim (`s5`, `cell_diameter_px` 6; no CI)

Recall 0.914 → 0.913, unmatched share 0.126 → 0.128, light left out 0.182 → 0.188 (+0.006), core error unchanged,
trace r 0.928 → 0.934 (dim third 0.847 → 0.861), crosstalk +0.005. Same direction as the other motion arms; one sim
is not a result.

## 5. Real recordings

Runs on the first 12,000 frames (Samara, 30 fps) and 16,000 (workshop); held-out measures on the frames after, with
each library fixed and solved on file frames. All eight pairs had the same Discover.

| recording         | arm | cells (seeds 1, 2) | pixels with light | pixels ≥ 10 % of peak | held-out share | close-pair excess | repeatability: cosine (shared cells) |
| ----------------- | --- | ------------------ | ----------------- | --------------------- | -------------- | ----------------- | ------------------------------------ |
| Samara `14_57_02` | `R` | 248, 245           | 559, 549          | 376, 377              | 0.0026, 0.0026 | +0.001, −0.003    | 0.9929 (217)                         |
| Samara `14_57_02` | `F` | 248, 245           | 584, 573          | 396, 387              | 0.0025, 0.0025 | −0.002, −0.019    | 0.9893 (207)                         |
| Samara `14_30_33` | `R` | 295, 290           | 541, 544          | 394, 388              | 0.0053, 0.0053 | +0.022, +0.018    | 0.9945 (266)                         |
| Samara `14_30_33` | `F` | 295, 290           | 543, 578          | 405, 412              | 0.0052, 0.0052 | +0.077, +0.028    | 0.9919 (257)                         |
| workshop          | `R` | 775, 775           | 653, 655          | 442, 441              | 0.0357, 0.0357 | +0.037, +0.049    | 0.9821 (696)                         |
| workshop          | `F` | 775, 775           | 661, 668          | 438, 457              | 0.0355, 0.0358 | +0.013, +0.032    | 0.9792 (681)                         |

| gate                 | Samara `14_57_02`       | Samara `14_30_33`                   | workshop                |
| -------------------- | ----------------------- | ----------------------------------- | ----------------------- |
| R1 held-out share    | pass (0.0025 vs 0.0026) | pass (0.0052 vs 0.0053)             | pass (0.0357 vs 0.0357) |
| R2 close-pair excess | pass (−0.011 vs −0.001) | **fail** (+0.053 vs +0.020, +0.033) | pass (+0.023 vs +0.043) |
| R3 repeatability     | pass (−0.0036)          | pass (−0.0026)                      | pass (−0.0029)          |

- **R2 on `14_30_33`** fails through seed 1 alone (+0.077; seed 2 +0.028 against +0.018), on 71 close pairs. It is
  within twice the margin, so the rule's real condition holds. On the dense recording, with 400–470 close pairs, the
  excess is lower on factors on both seeds. **(post hoc)** One seed of one sparse session is not a pattern, but it
  is the measure to watch on more recordings.
- **R3** passes everywhere, yet the sign is the same on all three recordings and on the Minian demo (below), and
  fewer cells are shared. The earlier `wl24` result (−0.023) is the same direction and several times larger; that
  recording is 200 px, where a 64 px tile is a third of the frame.
- **Footprint size.** On these 600 px recordings the factor settle gives slightly larger footprints, not narrower
  ones: 2–6 % more pixels with light. `wl24` showed the opposite. With no truth, neither is "better"; the held-out
  score, which would punish light that does not belong, is equal.
- Same Discover, the two settles end at cosine 0.9923–0.9944 of each other. For scale, the file settle itself moves
  the library to 0.979–0.992 of Discover's.

Traces, per matched cell, against `RR` (median r; median `sd(x − y) / sd(y)`):

| recording         | `FF` (the default)     | `RF` (Extract only)    | `FR` (settle only)     |
| ----------------- | ---------------------- | ---------------------- | ---------------------- |
| Samara `14_57_02` | 0.905–0.912; 0.41–0.43 | 0.920–0.921; 0.39      | 0.996; 0.09            |
| Samara `14_30_33` | 0.912–0.913; 0.41      | 0.919–0.921; 0.39–0.40 | 0.997; 0.08–0.09       |
| workshop          | 0.962–0.963; 0.27–0.28 | 0.970–0.972; 0.24      | 0.995; 0.11            |
| Minian demo       | 0.975–0.977; 0.22–0.23 | 0.980; 0.20            | 0.998–0.999; 0.06–0.07 |

Extract on factors gives visibly different traces (r 0.91 on the sparse sessions): it solves low-rank frames, which
carry less per-frame noise. The sims say this difference is neutral to good for most cells and a small loss for dim
cells of a still recording; on real data there is no truth to say which.

**Early frames (post hoc).** Extract on factors solves Discover's frames, which have no flat field before the first map (frame 4,500 on Samara, 3,000 on the workshop recording); Extract on the file applies the final map from frame 0. If that mattered, `FF` and `RR` would agree less before the first map than after. They do not: median r before / after is 0.92 / 0.88 and 0.91–0.92 / 0.91 on the Samara sessions and 0.96 / 0.96 on the workshop recording.

**Which route Extract takes.** A window with a pixel without data under the library is solved on rebuilt frames.
That was 0 of 20 windows on Samara `14_57_02`, 15 of 20 on `14_30_33`, and every window of the workshop recording
(27 of 27) and of the Minian demo (4 of 4). So on recordings with registration borders under cells the fast
projected route is the exception; Extract is still fast there (section 6), but its "no frame rebuilt" design is not
what runs.

**Short recording** (Minian `pipeline-demo`, 2,000 frames at 6 fps, `cell_diameter_px` 16, 4 windows): same cells
(211, 222), footprints at cosine 0.994 of the file settle's, repeatability 0.9714 against 0.9741 (173 shared cells
both ways). No held-out frames were kept, and the agreement with Minian's own cells was not scored.

## 6. Cost: the app both ways (headed Chrome, quiet machine)

Workshop recording (23,711 frames, 600 px, 20 fps), Max, Chrome on an Apple M5 Max (18 cores, WebGPU), dev server of
this branch (the app is main's), `memory-measure.mjs --single --headed --lookback --extract`, fresh profile per run.
Order D1, R1, D2, R2 (`D` the default, `R` `?factors=0`). The driver waited until no heavy slot was taken and
free + inactive memory was ≥ 16 GB, then held `UI.lock` and all four heavy slots. Load average at the starts: 8.8
(the last eval run had just ended), 18.1, 6.3, 4.7. So something outside the slots ran during D1 and R1; the pairs
agree within 2 % on Discover and within 1 % on the settle all the same. Times from the in-page probe (100 ms) and the export.

| run | Discover s | Final settle s | Extract s | Discover's end to Extract done s | start to Extract done s | peak renderer RSS GiB | cells at Discover's end, final | frames dropped for the slow loop |
| --- | ---------: | -------------: | --------: | -------------------------------: | ----------------------: | --------------------: | ------------------------------ | -------------------------------: |
| D1  |      142.2 |          197.3 |      40.5 |                              238 |                     381 |                  4.49 | 779, 781                       |                            4,592 |
| D2  |      140.1 |          197.0 |      40.4 |                              237 |                     378 |                  4.21 | 799, 800                       |                            4,711 |
| R1  |      113.2 |          162.6 |     147.6 |                              310 |                     424 |                  3.81 | 766, 767                       |                            4,800 |
| R2  |      110.1 |          161.9 |     142.3 |                              304 |                     415 |                  4.11 | 764, 765                       |                            4,656 |

- **Final settle: 197 s on factors, 162 s on the file (+22 %).** Spread within an arm: 0.3 s and 0.7 s. This is the
  direction of `2026-11-25-factors-settle-attribution.md` (203 s against 181 s). A settle that feels slower with
  `?factors=0` is not what a quiet machine shows. Both settles ran on one look-back worker and fed the whole plan
  (17,984 frames, 7,193 visits each).
- **Extract: 40 s on factors, 145 s on the file** (3.6 times faster). In `qc_eval` every window of this recording takes the rebuilt route (section 5); the app's export does not say which route its windows took.
- **Discover: 141 s with the GPU compressor, 112 s without (+26 %).** The earlier gate measured +4–5 % at 600 px.
  The slow loop did the same work in both (3,790–3,812 against 3,766–3,794 visits, the same drops), so the GPU route costs Discover throughput here, not attention. The work samples say it is contention, not waiting: the compressor never held Discover back (no window pending, no backlog, 680–770 frames/s), and the trace stage is 99 % busy in both arms, so it is Discover's limit and does more per frame with the route on (the two stages before it fall from 0.57–0.61 busy to 0.47–0.49). Why the cost is five times the earlier figure was not investigated further.
- **End to end: 380 s against 420 s (−10 %).** After Discover: 238 s against 307 s (−23 %). The 25 Nov gate had
  −34 % and −55 % on an hour of V4, where Extract on the file took 16 minutes; the gain grows with the length of the
  recording, because only Extract scales well.
- **Memory:** peak renderer RSS 4.2–4.5 GiB against 3.8–4.1 GiB; the GPU process 0.35 against 0.27 GiB. Disk: the factors of this recording take 1.45 GB of browser storage (62 MB per 1,000 frames, from the compressor's status).
- **Does Discover differ between the app's arms?** The default runs ended Discover with 779 and 799 cells, the file
  runs with 766 and 764. Two runs each at Max, which is not repeatable by design, cannot settle that. If it is real,
  the `qc_eval` pairing (identical Discover) leaves it out.

### Does `qc_eval`'s factors arm reproduce the app's?

Same recording, final libraries (the app ran all 23,711 frames, `qc_eval` the first 16,000):

| measure                                      | app, default | app, `?factors=0` | `qc_eval` `F` | `qc_eval` `R` |
| -------------------------------------------- | ------------ | ----------------- | ------------- | ------------- |
| pixels with light, median                    | 644, 622     | 611, 612          | 661, 668      | 653, 655      |
| pixels ≥ 10 % of peak, median                | 433, 432     | 403, 414          | 438, 457      | 442, 441      |
| repeatability, cosine (shared cells)         | 0.9774 (664) | 0.9816 (656)      | 0.9792 (681)  | 0.9821 (696)  |
| settle source, raw frames read by the settle | factors      | file              | factors, 0    | file          |

The direction and size agree: slightly more light on factors, and repeatability lower by 0.003–0.004. The app's two
default runs agree with each other at 0.977 and with the file runs at 0.974–0.975, so in the app the arm matters
about as much as the run-to-run spread at Max.

## 7. Harness gates

- **Identity.** `qc_eval` of main `eeb4b61c` and of this branch, the `R` command without `--extract-factors`,
  `v3_motion_s6`, 2,400 frames: all 32 output files identical after `cmp_runs.py`'s wall-time mask.
- **Extract on factors against rebuilt frames**: the unit test `extract_on_factors_matches_the_rebuilt_frames_on_both_routes`
  (both routes, cold at each window, largest relative gap below 1e-3).
- `cargo fmt --check`, clippy with `jsbindings`, `pybindings` and `diagnostics` at `-D warnings`, `cargo test`
  (`jsbindings`) and the diagnostics test pass.

## 8. Not covered

- **200 px recordings** (`wl24`, `wl200`): the SSD was not mounted. This is where the earlier gates failed
  (repeatability, cell counts in the app, Discover's slowdown). The verdict above is for 600 px.
- **`size6_motion`**: one sim finished before the cut-off (below, no CI); four were not run. **`fpn`** (sensor pattern, the
  early-frame case): not run.
- **Agreement with Minian** on the demo and the workshop recording: not scored.
- **Seeds on real data**: two per recording; each repeatability figure is one number per arm.
- **The settle pool and paced runs**: every app run was at Max on one look-back worker.
- **Why Discover's cost of the GPU route rose** from +4–5 % to +26 %: located (the trace stage), not explained.
- **Long look-back**: a recording's factors serve the settle and Extract only. Nothing here measures look-back on
  factors, because a recording does not use it.

## 9. Recommendation

1. **Keep factors as the default for recordings.** No quality gate fails; the losses are a few thousandths where
   they exist.
2. **Say the dim-cell caveat in the user guide and release notes**: on a recording with little motion, Extract on
   factors lowers the trace accuracy of the dimmest cells slightly (median r −0.013 in the dimmest third of the
   sims). A user who cares about those cells more than about Extract's time has `?factors=0` today; a visible
   setting is cheap and would be the honest form of that, but nothing measured here requires it.
3. **Treat the speed as open.** Two stages are slower with the route on. In order of what the numbers say:
   Discover's +26 % (five times the figure the default was switched on), then the factor settle's +22 % (no
   prepare-ahead relay on that path, per the 25 Nov attribution). If neither is fixed, a hybrid is worth a
   measurement: settle on the file, Extract on factors. On this recording that would end near 112 + 162 + 40 s if
   the compressor's cost in Discover were also removed, which it cannot be while the factors are made there; so the
   hybrid only pays together with a cheaper compressor.
4. **Before calling it settled, run the same pairs on the 200 px recordings** when the SSD is mounted
   (`factors_default.sh`, then `factors_default_score.py real`).

## Files

- Runs, logs and scores: `~/Projects/cala-data/runs/factors-default/` (`runs/`, `score_*.md`, `chrome/`,
  `identity/`, `queue.sh`, `chrome_quiet.sh`).
- `tools/cala-eval/factors_default.sh` (pairs and fixed-library runs), `factors_default_score.py` (tables).
