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

1. **Trace solve by projection with pixels without data** (the masked window that Extract also routes to rebuilt
   frames). The rebuilt-frame route is where the workshop settle keeps its time (section 5); split the rest first,
   then evaluate under a new rule, with this run's arms as the base.
2. **Headed-Chrome timing** of the app's window settle, on a quiet machine only.
3. **The app path's three known differences from `qc_eval`** (PR body): no projection in the app, unspent visit
   credit carried with one extra all-due round at the end, and one 60 s look-back timeout per window.

## 7. Not covered

- Headed Chrome timing, and the app's settle on this engine beyond the e2e smoke test.
- A rebase onto main after 45bf38e8: #635 changes the trace solve's fill of missing pixels, bit-identical by its
  own gate.
- Two slow seeds per real recording, so R3 is one number per arm and recording.

## Files

- Runs, lane logs, the rule (`RULE.md`), the identity gate and the smoke test: `~/Projects/cala-data/runs/svd-prD/`.
- `tools/cala-eval/settle_step.sh` (arm `window`) and `settle_step_score.py`. Set `ARMS="b16-full b600-stats window"`,
  and pass `--base b600-stats` for the engine agreement.
