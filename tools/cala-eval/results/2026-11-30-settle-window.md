# The Final settle one factor window at a time, statistics from factors (30 Nov 2026)

Question (SVD speed plan, PR D; `MINIME.md` §4 row D): can the Final settle on factors feed the slow loop one
600-frame factor window at a time, with the footprint statistics, the shared field and the cluster stores built from
the factors (`SlowLoop::observe_window`), at the quality of today's settle and at least 1.8× faster?

`2026-11-30-settle-step.md` (PR A) showed that a settle stepping one window with one library and no per-frame
reservoir renewal (`b600-stats`) passes every quality gate. This note tests the engine that does that step on the
factors themselves. The rule (section 2) was written to the run folder before any scored run and was not amended.
Only the harness smoke test (one sim cut to 2,400 frames, not scored) and the identity gate ran before it.

## Verdict

**By the rule, not a pass: every quality gate passes, the speed gate fails on the workshop recording.**

**Follow-up (section 8, rule 2): with the settle crop, a pass.** The pixels without data that sent every workshop
window to rebuilt frames are left out of the trace solve (`window-crop`); every window then goes by projection,
quality equals `window`, and the workshop settle is 2.07× faster than `b16-full` (median of two seeds).

- **Quality passes.** S1–S8 pass on all four sim families and R1–R3 on all three real recordings. `window` agrees
  with `b600-stats` (PR A's arm, the frame engine) to within the seed spread on every measure: every sim Δ is at
  most a tenth of its margin, with a CI that includes 0.
- **Speed passes on the sims and fails on the workshop recording.** The median speed-up against `b16-full` is
  1.89–2.22× on the four sim families (visits equal within ±10 %), but 1.39× on the workshop recording. Its visits
  per frame are within the tolerance (0.92 of `b16-full`'s), so it is counted, and the gate must hold on every
  counted set. On both Samara recordings `window` makes about half the visits (as PR A predicted for a 600-frame step
  with a frozen reservoir), so they are not counted. Their speed-ups (1.94×, 3.76×) are reported only.
- **Where the shortfall is.** Every workshop window was solved on rebuilt frames (a pixel without data lies under the
  library in every window), and there `window` is no faster than `b600-stats` (1.02×). Where the windows are solved
  by projection, the settle time outside visits, statistics and builds drops from about 30 s to 3–6 s. On rebuilt
  frames it stays at 88 s (workshop) and 25 s (Samara `14_30_33`, 15 of 20 windows rebuilt); see section 5. The
  rest was not split further, so which part of the rebuilt-frame route costs the time is not measured. A trace solve
  by projection that handles pixels without data is the candidate; it is a follow-up under a new rule, since nothing
  in the engine changed after the first scored run.
- **Tracked from PR A, none grows.** Light left out (S3) and close-pair crosstalk (S8) are the same as `b600-stats`
  on every family. Workshop repeatability (R3) is −0.0049 against `b16-full` (−0.0012 against `b600-stats`), and
  that is inside twice PR A's `b600-stats` loss. Workshop close-pair excess (R2, not a tracked measure) is +0.014
  against a margin of 0.02 (`b600-stats`: +0.007). These two are the closest to their margins.

## 1. What is tested

Branch `perf/settle-window-engine`, on main 45bf38e8 plus PR A's two harness commits (#634).
`SlowLoop::observe_window` feeds one window to:

- the footprint statistics: mean-field form, or plain form for disks with per-pixel moments or a pixel without data;
- the shared field;
- the cluster stores: sums and the per-frame coordinates `v_t` (`MomentPlan::frame_dots`), so the replay keeps every
  settle frame.

The window's traces come by projection (`FactorExtractor`). A window where a pixel without data lies under the
library is solved on rebuilt frames instead, which is Extract's routing. This is the window form of PR A's `stats`
path. It has no ledger, frame counter, probes, reservoir or noise correlation, exactly like PR A's passing
`b600-stats` arm. The cell set is frozen in the settle, so the ledger could only change the status shown.

- **Agreement with the per-frame path.** Unit test `discover::tests::observe_window_matches_the_frame_path` passes.
  It covers 4 windows, held-out frames, a renormalisation, a library change with a disk move, ring background,
  offset tiles, a pixel without data (a plain disk and a skipped cluster store) and cluster replays. All sums agree
  to 1e-4 relative, estimates and replays to 1e-3, and push counters and clocks exactly. Two mutations make it fail:
  dropping the half-bilinear P₀ term, and scaling `v_t`.
- **Identity gate (refactor of `update_fpstats` / `update_clusters`).** `qc_eval` of the base (b353a2c8) and of this
  branch, `b16-full` unbranched and `b600-stats`, on `v3_motion_s5` cut to 2,400 frames. All 32 output files are
  identical after `cmp_runs.py`'s wall-time mask; `run.log` differs only by the `settle engine: frame` line.

## 2. Rule (written before scoring)

### Arms

One Discover per recording and seed with `--branch-after drain`. The base flags are those of PR A's
`settle_step.sh`.

| arm          | branch flags                                                                      | role                           |
| ------------ | --------------------------------------------------------------------------------- | ------------------------------ |
| `b16-full`   | `--settle-observe full --settle-batch 16`                                         | reference: the app's settle    |
| `b600-stats` | `--settle-observe stats --settle-batch 600 --settle-due 600 --settle-publish 600` | PR A's arm on the frame engine |
| `window`     | as `b600-stats`, plus `--settle-engine window`                                    | the treatment                  |

Every `window` log must say `settle engine: window (N by projection, M on rebuilt frames)` with N + M windows, and
`0 raw frames read`.

### Data

The same as PR A:

- sims `v3_static`, `v3_motion`, `static`, `motion`, seeds 5–9, 9,600 frames, slow seed 1;
- Samara `14_57_02` and `14_30_33`, first 12,000 frames, `--motion --fps 30`;
- the workshop recording, first 16,000 frames, `--motion`.

Real recordings run slow seeds 1 and 2, with `hold` (each arm's library solved fixed over the whole recording).

### Quality gates

Δ = `window` − `b16-full`, per sim, on the same Discover. A measure fails on a family when the mean Δ is worse than
its margin and the 95 % t-CI (n = 5) excludes 0. Margins: S1 recall 0.01, S2 unmatched 0.01, S3 light left out 0.01,
S4 core error 0.005, S5 excess on a neighbour's core 0.005, S6 footprint r 0.002, S7 signed trace r 0.01, S8
close-pair crosstalk 0.02.

On real data each gate takes the mean of the two seeds per recording, and fails as follows:

- R1, held-out share: below `b16-full` by more than the larger of its two-seed range and 10 % of its mean;
- R2, close-pair excess: above `b16-full` by more than 0.02;
- R3, repeatability: below `b16-full` by more than 0.01.

Real data pass when each R gate passes on at least two recordings and none is missed by more than twice its margin.

### Speed gate

Native `qc_eval`, one thread, `timing` build. Speed-up is `b16-full` settle wall over `window` settle wall. The
median speed-up over a set must be ≥ 1.8× on every set where `window`'s visits per frame are within ±10 % of
`b16-full`'s. A set is a sim family (five sims) or a real recording (two seeds). At least two sets must be counted.

### Verdict

Pass when the sim gates pass on all four families, the real gates pass and the speed gate passes. Then the PR is
ready for review, the default stays `frame` and the PI decides the flip. Otherwise the PR is a draft with the
evidence.

## 3. Checks

- **Pairing.** `footprints_settle0.bin` is byte-identical in the three arms of all 26 recording-seed pairs.
- **Engine and source.** Every `window` settle says `settle engine: window` and `0 raw frames read`. Windows solved
  by projection / on rebuilt frames:
  - sims: 16/0, except `motion_s9` 15/1 and `v3_motion_s9` 11/5;
  - Samara `14_57_02`: 19/1 and 20/0;
  - Samara `14_30_33`: 5/15 on both seeds;
  - workshop: 0/27 on both seeds.
- **Nothing missing.** Every recording and seed ran all three arms. Each real arm also ran its `hold` solve (the
  "held" lines of the lane logs).

## 4. Quality

### Sims

Paired Δ over five sims, mean ± 95 % t-CI. S1, S6 and S7 are better when higher, the others when lower. Every row
passes.

| family      | Δ                       | S1 recall        | S2 unmatched     | S3 light left out | S4 core error    | S5 excess nb.    | S6 fp r          | S7 trace r       | S8 crosstalk     |
| ----------- | ----------------------- | ---------------- | ---------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| `v3_static` | `b600-stats` − `b16`    | +0.0005 ± 0.0014 | −0.0005 ± 0.0015 | +0.0031 ± 0.0004  | +0.0002 ± 0.0001 | −0.0007 ± 0.0007 | −0.0001 ± 0.0001 | −0.0007 ± 0.0009 | +0.0108 ± 0.0048 |
|             | `window` − `b16`        | +0.0005 ± 0.0014 | −0.0005 ± 0.0015 | +0.0031 ± 0.0010  | +0.0002 ± 0.0001 | −0.0007 ± 0.0005 | −0.0002 ± 0.0001 | −0.0007 ± 0.0008 | +0.0106 ± 0.0051 |
|             | `window` − `b600-stats` | +0.0000 ± 0.0000 | +0.0000 ± 0.0000 | −0.0001 ± 0.0006  | +0.0000 ± 0.0000 | −0.0001 ± 0.0001 | −0.0000 ± 0.0000 | +0.0000 ± 0.0001 | −0.0002 ± 0.0008 |
| `v3_motion` | `b600-stats` − `b16`    | −0.0000 ± 0.0011 | −0.0000 ± 0.0012 | +0.0048 ± 0.0014  | +0.0003 ± 0.0002 | −0.0020 ± 0.0012 | −0.0002 ± 0.0002 | −0.0004 ± 0.0012 | +0.0093 ± 0.0058 |
|             | `window` − `b16`        | −0.0000 ± 0.0011 | −0.0000 ± 0.0012 | +0.0048 ± 0.0016  | +0.0003 ± 0.0001 | −0.0021 ± 0.0012 | −0.0002 ± 0.0002 | −0.0002 ± 0.0009 | +0.0082 ± 0.0059 |
|             | `window` − `b600-stats` | +0.0000 ± 0.0000 | +0.0000 ± 0.0000 | −0.0001 ± 0.0007  | −0.0000 ± 0.0001 | −0.0000 ± 0.0001 | +0.0000 ± 0.0000 | +0.0000 ± 0.0002 | −0.0005 ± 0.0012 |
| `static`    | `b600-stats` − `b16`    | −0.0026 ± 0.0018 | +0.0031 ± 0.0021 | +0.0020 ± 0.0013  | +0.0007 ± 0.0003 | −0.0006 ± 0.0006 | −0.0003 ± 0.0002 | −0.0009 ± 0.0008 | +0.0094 ± 0.0061 |
|             | `window` − `b16`        | −0.0026 ± 0.0018 | +0.0031 ± 0.0021 | +0.0021 ± 0.0010  | +0.0007 ± 0.0002 | −0.0006 ± 0.0005 | −0.0003 ± 0.0002 | −0.0009 ± 0.0008 | +0.0100 ± 0.0060 |
|             | `window` − `b600-stats` | +0.0000 ± 0.0000 | +0.0000 ± 0.0000 | −0.0000 ± 0.0006  | +0.0000 ± 0.0002 | +0.0001 ± 0.0001 | −0.0000 ± 0.0001 | −0.0000 ± 0.0003 | −0.0001 ± 0.0015 |
| `motion`    | `b600-stats` − `b16`    | −0.0000 ± 0.0019 | +0.0000 ± 0.0023 | +0.0037 ± 0.0028  | +0.0011 ± 0.0007 | −0.0004 ± 0.0007 | −0.0007 ± 0.0005 | −0.0013 ± 0.0007 | +0.0074 ± 0.0063 |
|             | `window` − `b16`        | −0.0003 ± 0.0025 | +0.0004 ± 0.0030 | +0.0038 ± 0.0025  | +0.0011 ± 0.0007 | −0.0005 ± 0.0006 | −0.0006 ± 0.0004 | −0.0014 ± 0.0004 | +0.0075 ± 0.0057 |
|             | `window` − `b600-stats` | −0.0003 ± 0.0009 | +0.0004 ± 0.0011 | −0.0000 ± 0.0006  | −0.0000 ± 0.0002 | −0.0001 ± 0.0002 | +0.0001 ± 0.0001 | +0.0000 ± 0.0001 | +0.0001 ± 0.0029 |

`b16-full` means for `v3_static` / `v3_motion` / `static` / `motion`:

| measure        | `v3_static` | `v3_motion` | `static` | `motion` |
| -------------- | ----------: | ----------: | -------: | -------: |
| recall         |       0.932 |       0.918 |    0.832 |    0.811 |
| light left out |       0.058 |       0.057 |    0.095 |    0.093 |
| footprint r    |      0.9945 |      0.9939 |   0.9937 |   0.9933 |
| trace r        |       0.968 |       0.960 |    0.957 |    0.949 |

### Real recordings

| recording         | arm          | held-out share s1, s2 | close-pair excess s1, s2 | repeatability (shared cells) | R1   | R2            | R3             |
| ----------------- | ------------ | --------------------- | ------------------------ | ---------------------------- | ---- | ------------- | -------------- |
| Samara `14_57_02` | `b16-full`   | 0.00254, 0.00247      | +0.007, −0.017           | 0.9902 (215)                 | —    | —             | —              |
|                   | `b600-stats` | 0.00257, 0.00259      | −0.000, −0.005           | 0.9892 (219)                 | pass | pass (+0.002) | pass (−0.0009) |
|                   | `window`     | 0.00256, 0.00259      | +0.006, −0.003           | 0.9899 (219)                 | pass | pass (+0.007) | pass (−0.0003) |
| Samara `14_30_33` | `b16-full`   | 0.00534, 0.00529      | +0.073, +0.035           | 0.9904 (264)                 | —    | —             | —              |
|                   | `b600-stats` | 0.00529, 0.00537      | +0.056, +0.033           | 0.9886 (271)                 | pass | pass (−0.009) | pass (−0.0018) |
|                   | `window`     | 0.00529, 0.00537      | +0.045, +0.030           | 0.9885 (271)                 | pass | pass (−0.017) | pass (−0.0019) |
| workshop          | `b16-full`   | 0.03542, 0.03535      | +0.042, +0.035           | 0.9789 (651)                 | —    | —             | —              |
|                   | `b600-stats` | 0.03538, 0.03528      | +0.045, +0.046           | 0.9752 (652)                 | pass | pass (+0.007) | pass (−0.0037) |
|                   | `window`     | 0.03535, 0.03517      | +0.055, +0.050           | 0.9741 (651)                 | pass | pass (+0.014) | pass (−0.0049) |

The cell counts are the same in every arm: 252 and 241 on `14_57_02`, 297 and 294 on `14_30_33`, 738 and 753 on the
workshop recording. Against `b600-stats` on real data (reported, not gated), `window` is within 0.00011 in held-out
share, between −0.011 and +0.010 in close-pair excess per seed, and within 0.0011 in repeatability.

## 5. Speed

Native `qc_eval`, one thread, mean settle wall per set. The machine was shared with other agents' runs, so ratios
within a recording are what count.

| set               | `b16-full` s | `b600-stats` s | `window` s | speed-up vs `b16-full`, median (range) | vs `b600-stats`, median | visits / frame `b16` → `window` (ratio) | counted |
| ----------------- | -----------: | -------------: | ---------: | -------------------------------------- | ----------------------: | --------------------------------------- | ------- |
| `v3_static`       |         92.6 |           70.8 |       48.2 | **1.92×** (1.88–1.95)                  |                   1.48× | 0.523 → 0.538 (1.03)                    | yes     |
| `v3_motion`       |        101.4 |           81.5 |       55.0 | **1.89×** (1.65–1.94)                  |                   1.53× | 0.463 → 0.498 (1.08)                    | yes     |
| `static`          |         88.0 |           63.1 |       41.5 | **2.12×** (1.94–2.41)                  |                   1.53× | 0.504 → 0.474 (0.94)                    | yes     |
| `motion`          |         86.1 |           62.3 |       40.0 | **2.22×** (2.02–2.27)                  |                   1.58× | 0.493 → 0.458 (0.93)                    | yes     |
| workshop          |        236.2 |          173.5 |      169.4 | **1.39×** (1.37–1.41), **fails**       |                   1.02× | 0.217 → 0.201 (0.92)                    | yes     |
| Samara `14_57_02` |        106.2 |           59.1 |       28.8 | 3.76× (3.25–4.27)                      |                   2.08× | 0.603 → 0.258 (0.43)                    | no      |
| Samara `14_30_33` |        109.1 |           66.4 |       56.3 | 1.94× (1.86–2.02)                      |                   1.18× | 0.561 → 0.297 (0.53)                    | no      |

The ±10 % tolerance is read on the set's mean visits. Read per run instead, workshop seed 1 (0.87) would drop out,
but so would sims of `motion`, `static` and `v3_motion`, which leaves fewer than two counted sets. Workshop seed 2
alone is 1.41×. Either reading fails the gate.

### Stage split

One run per set, settle wall in seconds, from the `stage settle-start` / `settle-end` lines:

- "statistics" is the slow loop's timed observe stages;
- "builds" is the library publishes;
- "rest" is everything else: the trace solve of each window, frame rebuilds, factor reads, and `b600-stats`'s
  untimed `observe_lookback`.

| run                  | arm          |  wall | statistics | visits | builds |  rest |
| -------------------- | ------------ | ----: | ---------: | -----: | -----: | ----: |
| `v3_static_s5`       | `b16-full`   |  95.9 |       16.0 |   48.9 |    3.6 |  27.4 |
|                      | `b600-stats` |  71.2 |          — |   39.9 |    0.7 |  30.6 |
|                      | `window`     |  49.4 |        2.2 |   40.7 |    0.7 |   5.8 |
| Samara `14_57_02` s2 | `b16-full`   | 106.7 |       17.5 |   54.1 |    3.9 |  31.3 |
| (20/0 by projection) | `b600-stats` |  56.0 |          — |   20.2 |    0.4 |  35.4 |
|                      | `window`     |  25.0 |        1.9 |   19.2 |    0.5 |   3.4 |
| Samara `14_30_33` s1 | `b16-full`   | 110.1 |       18.4 |   54.4 |    4.0 |  33.4 |
| (5/15 by projection) | `b600-stats` |  65.6 |          — |   27.3 |    0.5 |  37.8 |
|                      | `window`     |  54.4 |        2.1 |   26.7 |    0.5 |  25.1 |
| workshop s2          | `b16-full`   | 242.0 |       46.3 |   74.6 |   16.0 | 105.1 |
| (0/27 by projection) | `b600-stats` | 174.7 |          — |   64.5 |    2.9 | 107.4 |
|                      | `window`     | 171.3 |       15.5 |   64.5 |    2.9 |  88.4 |

On windows solved by projection, the window engine removes almost all of the per-frame cost outside the visits. On
rebuilt frames the rest stays close to the frame engine's. On the workshop recording the statistics also cost more
(13 s of `fpstats`; a disk with a pixel without data takes the plain form, which is the likely reason, not
measured). The rest was not split into trace solve, frame rebuild and factor reads. If it fell to 3–6 s on the
workshop recording, the settle would be about 85–90 s (about 2.7×); that assumes the workshop rest falls as far as
on the other recordings, although its frame-engine rest is 3–4 times theirs, so it is an estimate only.

## 6. Follow-ups

1. **Trace solve by projection with pixels without data.** Answered for the settle by the crop (section 8): the
   pixels without data are left out of the solve, so no window needs rebuilt frames. Extract still routes such a
   window to rebuilt frames. On the workshop recording the rest outside visits, statistics and builds stays at
   32–35 s with the crop (3–10 s elsewhere), and its statistics at 15–22 s; neither is split further.
2. **Headed-Chrome timing** of the app's window settle, on a quiet machine only.
3. **The app path's three known differences from `qc_eval`** (PR body): no projection in the app, unspent visit
   credit carried with one extra all-due round at the end, and one 60 s look-back timeout per window.

## 7. Not covered

- Headed Chrome timing, and the app's settle on this engine beyond the e2e smoke test.
- A rebase onto main after 45bf38e8: #635 changes the trace solve's fill of missing pixels, bit-identical by its
  own gate.
- Two slow seeds per real recording, so R3 is one number per arm and recording.

## 8. Follow-up: the settle crop (rule 2)

Question: why do the workshop windows (27 of 27) and most Samara `14_30_33` windows (15 of 20) fall back to rebuilt
frames, and does leaving the pixels without data out of the solve make every window go by projection at the quality
of `b16-full`, and at least 1.8× faster on the workshop recording?

### Diagnosis (written before the crop was evaluated)

An instrumented `window` run (`--settle-never-out`: each window's never-valid mask and the cells whose functionals
read it), slow seed 1, on the workshop recording, Samara `14_30_33` and `v3_motion_s9`.

- **The missing pixels are not an edge band of the sensor.** They are isolated pixels on the outermost ring of the
  field-of-view mask, one pixel from a pixel outside it. The masks are not rectangles (inside share 0.79, 0.80 and
  0.93 of the frame), and the pixels follow their curved rims.
- **Cause: registration's validity at the mask's rim, before the pixel's first valid sample.** With bicubic taps, a
  rim pixel is valid only in frames whose shift points inward by about a pixel on its side. The background stage
  fills a missing sample from the pixel's earlier valid samples, so a pixel is missing only until its first valid
  sample. The set is cumulative from frame 0: every window's set is a subset of the one before (checked on all three
  recordings). It is not the mask itself (pixels outside it read 0), a session alignment or the flat field.
- **What reads them: moats, not cells.** The moat functional sums whole grid blocks of the field of view, and a block
  on the rim holds such a pixel.

| recording         | windows rebuilt | missing px per window | all windows (share of FOV) | cells reading them            |
| ----------------- | --------------: | --------------------- | -------------------------: | ----------------------------- |
| workshop          |         27 / 27 | 86 falling to 30      |                86 (0.03 %) | 0 supports, 96 moats, 0 rings |
| Samara `14_30_33` |         15 / 20 | 397 falling to 72     |               397 (0.14 %) | 0 supports, 10 moats, 0 rings |
| `v3_motion_s9`    |          5 / 16 | 57, none after 3,000  |                57 (0.02 %) | 11 supports, 89 moats         |

- **Shifts.** Per-frame shifts span about −5 to +4 px (p1–p99 about −2.6 to +3.2 px) on all three. The set is not
  set by rare large shifts: an inward shift fills a pixel for good, so rare shifts shrink the set, never grow it.
- **Crop options.** The pixels missing in some window, which is the first window's set, cost 0.02–0.14 % of the field
  of view and no cell on the real recordings (9 sim cells lose a few rim pixels, none half its support). A
  rectangle-like "always valid" crop from the shift range plus the bicubic taps costs 3.9–5.2 % of the field of view
  (extremes) or 2.7–3.9 % (p1–p99); on the real recordings it touches 0–3 cells, on `v3_motion_s9` 84–101 cells
  (up to 9 lost entirely, since the sim puts cells up to the rim). It is not needed for projection.

So the crop evaluated here is the minimal one, shaped like the field of view: the pixels without data in some window
of the settle are taken out of the trace solve's field of view and supports (`Library::cropped`, built again for
each library version), fixed for the settle (`qc_eval --settle-crop`, arm `window-crop`). The statistics
(`observe_window`), the published footprints and Discover are unchanged. Cells keep their slots and none is dropped;
a cell with no support pixel left would keep its moat and a finite trace (unit test).

Tests: `a_cropped_library_reads_no_pixel_outside_the_crop`; `a_cropped_library_solves_by_projection_what_it_solves_on_rebuilt_frames`
(a missing pixel in a moat block: projection and the frame engine on the cropped library agree to the arms'
tolerance, and stay within 1 % of the largest trace of the uncropped library on rebuilt frames, which fills the
pixel); `a_cell_cropped_out_entirely_keeps_its_moat_and_a_finite_trace`.

### Rule 2 and runs

The rule (`RULE2.md`, in the run folder) was written before any scored run and not amended. Arms per recording and
seed, from one Discover (`--branch-after drain`, rotated order): `b16-full` (the app's settle), `window` (this
engine) and `window-crop` (`window` + `--settle-crop`, the treatment). One `timing` build of b88eeb83 for all arms.
The head (4a1c46cd) moves the same union and keep mask into `compress::project::SettleCrop` and adds the scorer
subcommands; the crop it computes is the same (unit test
`the_settle_crop_is_the_union_of_the_windows_pixels_without_data`). Identity gate (`identity2/`): `b16-full` and
`window` of 94f52ced and b88eeb83 on `v3_motion_s9` cut to 3,600 frames are identical apart from timer values.

Data: the workshop recording (16,000 frames, `--motion --fps 20`, hold over 23,711), Samara `14_30_33` (12,000,
`--motion --fps 30`, hold over 18,000), slow seeds 1 and 2 each; `v3_motion_s9` and `motion_s9` (9,600 frames,
`--motion`), slow seeds 1 and 2. Margins as in section 2.

### Verdict (rule 2)

**Pass.** The checks hold, the pooled sim gates pass, the real gates pass on both recordings and the workshop speed
gate passes (median 2.07× against 1.8×, visits 0.92 of `b16-full`'s).

- **Every window goes by projection.** All eight `window-crop` runs: every window by projection, 0 on rebuilt frames,
  0 raw frames read. Pairing byte-identical in all eight.
- **Quality equals `window`.** `window-crop` − `window` is 0.0000 on S1–S7 and +0.0008 on S8 (pooled), and on the
  real recordings R1–R3 move by at most 0.00005, 0.002 and 0.0006. The crop itself changes nothing measurable.
- **Closest to the margins** (both inherited from `window`, not added by the crop): S3 light left out +0.0052 against
  0.01; R2 close-pair excess +0.015 (workshop) and +0.016 (Samara `14_30_33`) against 0.02.
- **Edge cells.** No real cell loses a support pixel; 7–10 sim cells lose a few rim pixels and none loses all of them.
  Band units in the sims keep their recall and their matched shape measures against `window`; the real recordings
  have 0–1 cell centred in the band.

### Checks

| run                 | pairing  | px left out | cells losing support px (all) | moat blocks / ring px | `window-crop` by projection / rebuilt | `window` by projection / rebuilt |
| ------------------- | -------- | ----------: | ----------------------------- | --------------------- | ------------------------------------- | -------------------------------- |
| `v3_motion_s9` k1   | same × 3 |          57 | 10 (0)                        | 98 / 13               | 16 / 0                                | 11 / 5                           |
| `v3_motion_s9` k2   | same × 3 |          57 | 9 (0)                         | 96 / 10               | 16 / 0                                | 11 / 5                           |
| `motion_s9` k1      | same × 3 |          24 | 7 (0)                         | 62 / 7                | 16 / 0                                | 15 / 1                           |
| `motion_s9` k2      | same × 3 |          24 | 7 (0)                         | 61 / 10               | 16 / 0                                | 15 / 1                           |
| Samara `14_30_33` 1 | same × 3 |         397 | 0 (0)                         | 10 / 0                | 20 / 0                                | 5 / 15                           |
| Samara `14_30_33` 2 | same × 3 |         397 | 0 (0)                         | 8 / 0                 | 20 / 0                                | 5 / 15                           |
| workshop 1          | same × 3 |          86 | 0 (0)                         | 95 / 0                | 27 / 0                                | 0 / 27                           |
| workshop 2          | same × 3 |          86 | 0 (0)                         | 103 / 0               | 27 / 0                                | 0 / 27                           |

The crop columns are the `settle crop:` line. Every `window-crop` run read 0 raw frames (`settle source: factors`).

### Quality: sims, pooled over the four runs

Δ against `b16-full`, mean ± 95 % t-CI (n = 4; a gate fails when the mean is worse than its margin):

| arm           | S1 recall        | S2 unmatched     | S3 light left out | S4 core err      | S5 excess nb.    | S6 fp r          | S7 trace r       | S8 crosstalk     | gates |
| ------------- | ---------------- | ---------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- | ---------------- | ----- |
| `window`      | −0.0001 ± 0.0033 | +0.0001 ± 0.0038 | +0.0052 ± 0.0012  | +0.0008 ± 0.0008 | −0.0009 ± 0.0014 | −0.0005 ± 0.0004 | −0.0010 ± 0.0016 | +0.0051 ± 0.0086 | pass  |
| `window-crop` | −0.0001 ± 0.0033 | +0.0001 ± 0.0038 | +0.0052 ± 0.0012  | +0.0007 ± 0.0006 | −0.0008 ± 0.0014 | −0.0005 ± 0.0005 | −0.0010 ± 0.0018 | +0.0063 ± 0.0084 | pass  |
| margin        | 0.01             | 0.01             | 0.01              | 0.005            | 0.005            | 0.002            | 0.01             | 0.02             |       |

`window-crop` − `window` (reported), S1–S8: +0.0000 ± 0.0000, +0.0000 ± 0.0000, +0.0000 ± 0.0002, −0.0001 ± 0.0003,
+0.0001 ± 0.0002, −0.0000 ± 0.0001, −0.0000 ± 0.0002, +0.0008 ± 0.0020.

### Quality: real recordings

Δ against `b16-full`, mean of the two slow seeds (R1 in parentheses: Δ; the line, the larger of the two-seed range
and 10 % of the mean):

| recording         | arm           | cells s1, s2 | held-out share s1, s2 | R1                       | close-pair excess s1, s2 | R2            | repeatability (shared) | R3             |
| ----------------- | ------------- | ------------ | --------------------- | ------------------------ | ------------------------ | ------------- | ---------------------- | -------------- |
| workshop          | `b16-full`    | 738, 753     | 0.03542, 0.03535      |                          | +0.042, +0.035           |               | 0.9789 (651)           |                |
|                   | `window`      | 738, 753     | 0.03535, 0.03517      | pass (−0.00012; 0.00354) | +0.055, +0.050           | pass (+0.014) | 0.9741 (651)           | pass (−0.0049) |
|                   | `window-crop` | 738, 753     | 0.03534, 0.03529      | pass (−0.00007; 0.00354) | +0.060, +0.047           | pass (+0.015) | 0.9747 (653)           | pass (−0.0042) |
| Samara `14_30_33` | `b16-full`    | 273, 285     | 0.00538, 0.00523      |                          | +0.015, +0.034           |               | 0.9935 (247)           |                |
|                   | `window`      | 273, 285     | 0.00540, 0.00525      | pass (+0.00002; 0.00053) | +0.045, +0.040           | pass (+0.018) | 0.9924 (254)           | pass (−0.0012) |
|                   | `window-crop` | 273, 285     | 0.00540, 0.00525      | pass (+0.00001; 0.00053) | +0.039, +0.041           | pass (+0.016) | 0.9928 (253)           | pass (−0.0007) |

`window-crop` − `window` (reported): workshop R1 +0.00005, R2 +0.001, R3 +0.0006; Samara R1 −0.00000, R2 −0.002,
R3 +0.0004.

### Speed

Native `qc_eval`, one thread, settle wall from each arm's `settle:` line. The machine was shared with other agents'
runs (load average 8–15 at the end).

| run                 | `b16-full` s | `window` s | `window-crop` s | vs `b16-full` | vs `window` | visits / frame `b16-full` → `window-crop` |
| ------------------- | -----------: | ---------: | --------------: | ------------: | ----------: | ----------------------------------------- |
| workshop 1          |        243.7 |      207.0 |           126.3 |     **1.93×** |       1.64× | 0.220 → 0.191 (0.87)                      |
| workshop 2          |        346.1 |      223.4 |           156.6 |     **2.21×** |       1.43× | 0.215 → 0.208 (0.97)                      |
| Samara `14_30_33` 1 |        116.6 |       60.4 |            38.9 |         3.00× |       1.55× | 0.662 → 0.326 (0.49)                      |
| Samara `14_30_33` 2 |        120.6 |       66.8 |            42.6 |         2.83× |       1.57× | 0.636 → 0.281 (0.44)                      |
| `v3_motion_s9` k1   |        121.1 |      107.1 |            66.2 |         1.83× |       1.62× | 0.453 → 0.500 (1.10)                      |
| `v3_motion_s9` k2   |        118.5 |       70.0 |            61.5 |         1.93× |       1.14× | 0.450 → 0.505 (1.12)                      |
| `motion_s9` k1      |        115.0 |       61.8 |            50.6 |         2.27× |       1.22× | 0.473 → 0.482 (1.02)                      |
| `motion_s9` k2      |        124.3 |       61.5 |            56.5 |         2.20× |       1.10× | 0.468 → 0.470 (1.00)                      |

- **Gate (workshop): pass.** Median speed-up 2.07× (1.93×, 2.21×) ≥ 1.8×; visits per frame on the set mean 0.2175 →
  0.1995 (0.92), inside ±10 %. Read per run, seed 1's visits (0.87) fall outside the tolerance, the same caveat as
  section 5. Seed 2's walls are inflated by load: the same work per frame as seed 1, but 1.42× its wall for
  `b16-full` and 1.24× for `window-crop`. Seed 1 alone clears 1.8×.
- **Reported, not gated.** Samara makes about half of `b16-full`'s visits (0.44–0.49), so its speed-ups are not
  comparable. `v3_motion_s9` is at 1.10–1.12 visits, at or outside the tolerance; `motion_s9` is inside it.
  `v3_motion_s9` k1's `window` wall (107 s, 71 s of visits) looks load-inflated.
- **The crop's library builds** (`Library::cropped`, once per library version): 0.9–2.1 s on Samara and the sims,
  9.3 and 13.7 s on the workshop recording (7–9 % of its settle wall).

### Stage split

Settle wall in seconds from the `stage settle-start` / `settle-end` lines (`score2/split.py` in the run folder):
statistics (the slow loop's timed observe stages), visits, library publishes ("builds"), the crop's library builds
(from the `settle engine:` line) and the rest (trace solves, frame rebuilds, factor reads).

| run                 | arm           |  wall | statistics | visits | builds | crop builds |  rest |
| ------------------- | ------------- | ----: | ---------: | -----: | -----: | ----------: | ----: |
| workshop 1          | `b16-full`    | 243.7 |       49.7 |   76.8 |   17.0 |           — | 100.2 |
|                     | `window`      | 207.0 |       19.8 |   81.0 |    3.8 |           — | 102.4 |
|                     | `window-crop` | 126.3 |       15.5 |   67.0 |    2.9 |         9.3 |  31.6 |
| workshop 2          | `b16-full`    | 346.1 |       73.8 |  119.8 |   28.5 |           — | 124.0 |
|                     | `window`      | 223.4 |       23.2 |   87.7 |    4.4 |           — | 108.1 |
|                     | `window-crop` | 156.6 |       22.0 |   81.7 |    4.1 |        13.7 |  35.2 |
| Samara `14_30_33` 1 | `b16-full`    | 116.6 |       19.2 |   58.5 |    3.7 |           — |  35.1 |
|                     | `window`      |  60.4 |        1.9 |   31.0 |    0.5 |           — |  27.0 |
|                     | `window-crop` |  38.9 |        1.8 |   31.9 |    0.5 |         0.9 |   3.8 |
| `v3_motion_s9` k1   | `b16-full`    | 121.1 |       21.9 |   53.6 |    5.1 |           — |  40.6 |
|                     | `window`      | 107.1 |        4.3 |   71.3 |    1.9 |           — |  29.6 |
|                     | `window-crop` |  66.2 |        3.5 |   49.8 |    1.0 |         2.1 |   9.8 |

The crop removes the rebuilt-frame rest on Samara (27 → 4 s) and most of it on the workshop recording (102 → 32 s),
where the rest stays larger than on the other recordings and was not split further. The workshop statistics stay at
15–22 s against 2–4 s elsewhere: the crop leaves the statistics (`observe_window`) unchanged, so a disk with a pixel
without data still takes the plain form there (the likely reason, not measured).

### Edge cells and the band (reported, not gated)

Sims: detectable units centred within one cell diameter of the FOV edge (FOV mask from the run's `never/` dump);
recall, and on the units matched in both arms the median light left out, core shape error and footprint r. Each
comparison takes its own matched set, so the base column of the second table need not equal the arm column of the
first.

| run               | band units | recall `b16-full` → `window-crop` | light left out  | core error      | footprint r     |
| ----------------- | ---------: | --------------------------------- | --------------- | --------------- | --------------- |
| `v3_motion_s9` k1 |         65 | 0.754 → 0.754                     | 0.1288 → 0.1269 | 0.0480 → 0.0464 | 0.9268 → 0.9351 |
| `v3_motion_s9` k2 |         65 | 0.769 → 0.785                     | 0.1194 → 0.1269 | 0.0421 → 0.0493 | 0.9295 → 0.9352 |
| `motion_s9` k1    |         73 | 0.562 → 0.562                     | 0.2166 → 0.2133 | 0.0791 → 0.0781 | 0.9464 → 0.9490 |
| `motion_s9` k2    |         73 | 0.603 → 0.589                     | 0.2440 → 0.2443 | 0.0893 → 0.0929 | 0.9402 → 0.9396 |

| run               | recall `window` → `window-crop` | light left out  | core error      | footprint r     |
| ----------------- | ------------------------------- | --------------- | --------------- | --------------- |
| `v3_motion_s9` k1 | 0.754 → 0.754                   | 0.1269 → 0.1269 | 0.0446 → 0.0464 | 0.9351 → 0.9351 |
| `v3_motion_s9` k2 | 0.785 → 0.785                   | 0.1305 → 0.1305 | 0.0490 → 0.0497 | 0.9330 → 0.9330 |
| `motion_s9` k1    | 0.562 → 0.562                   | 0.2133 → 0.2133 | 0.0781 → 0.0781 | 0.9490 → 0.9490 |
| `motion_s9` k2    | 0.589 → 0.589                   | 0.2443 → 0.2443 | 0.0929 → 0.0929 | 0.9396 → 0.9396 |

Against `b16-full` the band moves as `window` moves it (the `window` rows of the scorer are the same as these to the
fourth decimal apart from core error). Against `window`, only the core error of the `v3_motion_s9` band units moves
(+0.0018, +0.0007).

Real (cells centred within 10 px, the runs' cell diameter, of the FOV edge; FOV from the diagnosis's `never` dump):

| recording         | seed | cells | band cells `b16-full` / `window` / `window-crop` | median cosine to `b16-full`, `window` / `window-crop` |
| ----------------- | ---: | ----: | ------------------------------------------------ | ----------------------------------------------------- |
| workshop          |    1 |   738 | 1 / 1 / 1                                        | 0.9993 / 0.9996                                       |
| workshop          |    2 |   753 | 1 / 1 / 1                                        | 0.9980 / 0.9981                                       |
| Samara `14_30_33` |    1 |   273 | 0 / 0 / 0                                        | — / —                                                 |
| Samara `14_30_33` |    2 |   285 | 1 / 0 / 0                                        | — / —                                                 |

Samara seed 2's one band cell is centred in the band only in `b16-full`; the cell counts are equal in all three arms.

## Files

- Runs, lane logs, the rules (`RULE.md`, `RULE2.md`), the diagnosis (`DIAGNOSIS2.md`), the identity gates
  (`identity/`, `identity2/`) and the smoke test: `~/Projects/cala-data/runs/svd-prD/`. Rule 2's runs are in `runs2/`,
  its scores in `score2/`.
- `tools/cala-eval/settle_step.sh` (arms `window`, `window-crop`) and `settle_step_score.py`. Rule 1: set
  `ARMS="b16-full b600-stats window"` and pass `--base b600-stats` for the engine agreement. Rule 2: set
  `ARMS="b16-full window window-crop"`; subcommands `pooled`, `real`, `cost` and `band-real`, with `--base window`
  for the crop's own effect.
