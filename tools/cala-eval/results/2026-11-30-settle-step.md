# The Final settle in window-sized steps: settle batch × reservoir mode (30 Nov 2026)

Question (SVD speed plan, PR A; `MINIME.md` §4 row A, `DESIGN.md` §5 M1-c): can the Final settle refine in steps of
one factor window (600 frames, one library per window) instead of every 16 frames, without losing quality, and does
it still need the reservoir renewed frame by frame? PR D (a window-step settle on factors) is built only if this
holds. Measurement only: no engine change.

The plan and the decision rule (sections 1 and 2) were written to the run folder before any scored run, and amended
once before scoring (section 2.1). Only the harness smoke test (one sim cut to 2,400 frames) and the identity gate
ran before the rule was written.

## Verdict

**By the rule, the Final settle can step one window at a time (600 frames), and needs no per-frame reservoir
renewal: `b600-full`, `b600-frozen` and `b600-stats` pass every sim gate on all four sim families and every real
gate on all three recordings. Recommended for PR D: step 600, reservoir mode `stats`.**

Two things the gates pass but that PR D should carry forward:

1. **A batch of 600 with the reservoir renewed (`b600-full`) is indistinguishable from today.** Every sim Δ is a
   tenth of its margin or less; repeatability on real data is equal or slightly higher.
2. **A frozen reservoir costs a little, consistently, below every margin.** `frozen` and `stats` leave
   0.002–0.005 more light out (CI excludes 0 on all four families; margin 0.01), raise close-pair crosstalk by
   0.007–0.011 (CI excludes 0 on three families; margin 0.02) and lower repeatability on the dense workshop
   recording by 0.004–0.006 (margin 0.01). This is the `ST-frozen` effect of `2026-11-19-lookback-settle.md`,
   much smaller here because the settle starts from a library that a concurrent settle in Discover has already
   moved. Accepted refinements per frame fall to about half of `b600-full`'s (held-out frames that no longer move
   to where the fit is wrong reject more proposals), and on Samara the visits per frame fall by 40 %.

Native settle time (one thread, shared machine, load average 5–6): `b600-full` is 5–13 % faster than `b16-full`;
`b600-stats` is 20–30 % faster on the sims and 31–55 % on real data, mostly because the frozen reservoir makes fewer
visits and accepts fewer refinements, not because a window step is cheaper per frame. No Chrome timing was run.

## 1. Plan

### What the code says (origin/main e39b0bcf)

- `--settle-batch B` exists (`SettleCfg::batch`, `LookBack::settle` in `qc_eval.rs`). The trace engine's library
  is swapped only after a request of B frames, so **every frame of a batch is solved with one library**. 600 is
  accepted (no upper bound). At stride 1 from frame 0 a batch of 600 covers exactly one 600-frame factor window.
  The steps a batch earns are spent as one `step` at their summed budget; a `step` visits each due tile at most once
  and does not bank idle budget, so a large batch can make fewer visits per frame. Visits, refines, publishes and
  work per arm are reported.
- `--settle-observe full|frozen|stats` exists. `frozen`: ordinary `observe`, reservoir and probes frozen, so no
  tile becomes due through new slots. `stats`: `observe_lookback`, which also does not advance the slow loop's frame
  counter, so `step` never publishes. As bare flags both would make almost no visits, so, as in
  `2026-11-19-lookback-settle.md`, they get `--settle-due max(B,64)` and `stats` also `--settle-publish max(B,100)`.

### Harness changes (`qc_eval` only; measurement knobs)

- On main, `--settle-observe stats` silently re-read the file even with `--settle-source factors` (`from_factors`
  required `full_observe`). The settle now reads the factors in every observe mode.
- `--factors-out` may be combined with `--branch-after drain` (the dump is finished before that point; the
  branches only read it), so one Discover serves every arm of a recording and seed. `--branch-after discover`
  still refuses it.
- **Identity gate.** `qc_eval` of main e39b0bcf and of this branch, the shipped settle command unbranched
  (`v3_motion_s5`, 2,400 frames, factors): all 32 output files identical after `cmp_runs.py`'s wall-time mask
  (`run.log` differs in timing fields only). A branched `b16-full` against the same command unbranched: identical.

### Arms

Base: the shipped app arm of `2026-11-29-factors-default.md`, settle and Extract source as below:

```
--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2
--merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-steps 0.0625 --no-heldout
--settle-libs --dump --frames N --settle-frames N --slow-seed S --factors-out DIR --factors-tiling offset
--settle-source factors --branch-after drain
```

| arm           | branch flags                                                                      |
| ------------- | --------------------------------------------------------------------------------- |
| `b16-full`    | `--settle-observe full --settle-batch 16` (reference: the app's settle)           |
| `b600-full`   | `--settle-observe full --settle-batch 600`                                        |
| `b600-frozen` | `--settle-observe frozen --settle-batch 600 --settle-due 600`                     |
| `b600-stats`  | `--settle-observe stats --settle-batch 600 --settle-due 600 --settle-publish 600` |

Pairing: `footprints_settle0.bin` (Discover's library at the settle's start) byte-identical in every arm of every
recording and seed: checked, 26 of 26. Branch order rotated per recording. Extract is on the file (`--dump`), the
same for every arm, so the trace measures see only the settle's footprints.

### Data

Sims, 600 px, 9,600 frames, slow seed 1, seeds 5–9: `sims-v3` `v3_static`, `v3_motion` (`--motion`); `sims-gt110`
`static`, `motion` (`--motion`). Real, slow seeds 1 and 2: Samara `14_57_02` and `14_30_33` (first 12,000 frames,
`--motion --fps 30`), the workshop recording (first 16,000, `--motion`); each arm's final library then solved fixed
over the whole recording (`hold`) for the held-out measures after the cut.

### Measures

Sims (`settle_size.score_run`; Hungarian on footprint r ≥ 0.7, detectable units; per-sim medians over the cells
matched in both runs): recall, unmatched share, light left out, excess on a neighbour's core, core shape error,
footprint r, signed trace r, close-pair crosstalk. Real: held-out share and close-pair excess after the cut
(`settle_size.proxies`), repeatability between slow seeds (median cosine, one to one at ≥ 0.7). Cost: each arm's
settle line in the log.

## 2. Decision rule (written before scoring)

Δ = arm − `b16-full`, per sim, same Discover. A measure **fails** on a sim family when the mean Δ over the five sims
is worse than its margin **and** the 95 % t-CI (n = 5) excludes 0 (the convention of `2026-11-28-cell-size-v3.md`):

| id  | measure (sims)                       | margin |
| --- | ------------------------------------ | ------ |
| S1  | recall                               | 0.01   |
| S2  | unmatched share                      | 0.01   |
| S3  | light left out, median               | 0.01   |
| S4  | core shape error, median             | 0.005  |
| S5  | excess on a neighbour's core, median | 0.005  |
| S6  | footprint r, median                  | 0.002  |
| S7  | signed trace r, median               | 0.01   |
| S8  | close-pair crosstalk, median         | 0.02   |

An arm passes the sims when no gate fails on any family. Real, per recording, mean of the two slow seeds: R1 held-out
share fails when below `b16-full` by more than the larger of its two-seed range and 10 % of its mean; R2 close-pair
excess fails when above by more than 0.02; R3 repeatability fails when below by more than 0.01. An arm passes the
real data when each R gate passes on at least two recordings and none is missed by more than twice its margin.

Step size: the largest B whose `full` arm (and every smaller `full` arm) passes. Reservoir mode at that B: `stats`
if it passes, else `frozen`, else renewed (PR D would then need reservoir patches rebuilt from factors for the frames
the residual score picks). A pass at far fewer visits is named as such.

### 2.1 Amendment before scoring

The PI approved cutting the grid from 12 arms (B in 16, 64, 256, 600 × three modes) to the four above, to save
machine time. Nothing had been scored. If `b600-full` had failed, no step would have been recommended from this run
and a follow-up would have run `b256-full` (then `b64-full`) under the same rule. Arms of the original grid already
on disk (`v3_motion_s5`, workshop seed 1) are not scored. The dim-cell bin the original plan listed as "reported
only" was not computed.

## 3. Sims

Paired Δ arm − `b16-full` over five sims (mean ± 95 % t-CI). Signs: S1, S6, S7 higher is better; the others lower.
Every row passes.

| family      | arm           | S1 recall        | S2 unmatched     | S3 light left out | S4 core error    | S5 excess nb.    | S6 fp r          | S7 trace r       | S8 crosstalk     |
| ----------- | ------------- | ---------------- | ---------------- | ----------------- | ---------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| `v3_static` | `b600-full`   | +0.0003 ± 0.0007 | −0.0003 ± 0.0008 | +0.0009 ± 0.0010  | +0.0000 ± 0.0001 | −0.0001 ± 0.0003 | +0.0000 ± 0.0001 | +0.0000 ± 0.0002 | +0.0034 ± 0.0046 |
|             | `b600-frozen` | +0.0005 ± 0.0014 | −0.0005 ± 0.0015 | +0.0029 ± 0.0007  | +0.0002 ± 0.0001 | −0.0007 ± 0.0007 | −0.0001 ± 0.0001 | −0.0004 ± 0.0006 | +0.0101 ± 0.0050 |
|             | `b600-stats`  | +0.0005 ± 0.0014 | −0.0005 ± 0.0015 | +0.0031 ± 0.0004  | +0.0002 ± 0.0001 | −0.0007 ± 0.0007 | −0.0001 ± 0.0001 | −0.0007 ± 0.0009 | +0.0108 ± 0.0048 |
| `v3_motion` | `b600-full`   | +0.0008 ± 0.0009 | −0.0008 ± 0.0009 | +0.0010 ± 0.0002  | +0.0000 ± 0.0001 | −0.0005 ± 0.0004 | −0.0000 ± 0.0000 | −0.0001 ± 0.0004 | +0.0037 ± 0.0035 |
|             | `b600-frozen` | −0.0000 ± 0.0011 | −0.0000 ± 0.0012 | +0.0047 ± 0.0015  | +0.0003 ± 0.0002 | −0.0020 ± 0.0012 | −0.0002 ± 0.0002 | −0.0003 ± 0.0011 | +0.0088 ± 0.0059 |
|             | `b600-stats`  | −0.0000 ± 0.0011 | −0.0000 ± 0.0012 | +0.0048 ± 0.0014  | +0.0003 ± 0.0002 | −0.0020 ± 0.0012 | −0.0002 ± 0.0002 | −0.0004 ± 0.0012 | +0.0093 ± 0.0058 |
| `static`    | `b600-full`   | −0.0010 ± 0.0023 | +0.0011 ± 0.0027 | +0.0010 ± 0.0010  | +0.0001 ± 0.0001 | −0.0002 ± 0.0003 | −0.0000 ± 0.0001 | −0.0005 ± 0.0008 | +0.0029 ± 0.0044 |
|             | `b600-frozen` | −0.0023 ± 0.0011 | +0.0027 ± 0.0013 | +0.0017 ± 0.0007  | +0.0005 ± 0.0003 | −0.0007 ± 0.0004 | −0.0003 ± 0.0001 | −0.0008 ± 0.0006 | +0.0087 ± 0.0059 |
|             | `b600-stats`  | −0.0026 ± 0.0018 | +0.0031 ± 0.0021 | +0.0020 ± 0.0013  | +0.0007 ± 0.0003 | −0.0006 ± 0.0006 | −0.0003 ± 0.0002 | −0.0009 ± 0.0008 | +0.0094 ± 0.0061 |
| `motion`    | `b600-full`   | +0.0006 ± 0.0017 | −0.0007 ± 0.0021 | +0.0005 ± 0.0009  | +0.0001 ± 0.0003 | −0.0002 ± 0.0002 | −0.0001 ± 0.0001 | −0.0002 ± 0.0004 | +0.0005 ± 0.0054 |
|             | `b600-frozen` | +0.0003 ± 0.0016 | −0.0004 ± 0.0019 | +0.0032 ± 0.0024  | +0.0012 ± 0.0007 | −0.0006 ± 0.0005 | −0.0007 ± 0.0004 | −0.0014 ± 0.0005 | +0.0086 ± 0.0055 |
|             | `b600-stats`  | −0.0000 ± 0.0019 | +0.0000 ± 0.0023 | +0.0037 ± 0.0028  | +0.0011 ± 0.0007 | −0.0004 ± 0.0007 | −0.0007 ± 0.0005 | −0.0013 ± 0.0007 | +0.0074 ± 0.0063 |

`b16-full` means (`v3_static` / `v3_motion` / `static` / `motion`): recall 0.932 / 0.918 / 0.832 / 0.811; light
left out 0.058 / 0.057 / 0.095 / 0.093; footprint r 0.9945 / 0.9939 / 0.9937 / 0.9932; trace r 0.968 / 0.960 /
0.957 / 0.948.

- `b600-full`: only light left out on `v3_motion` has a CI that excludes 0 (+0.0010 ± 0.0002, a tenth of the
  margin).
- `frozen` and `stats` behave alike: more light left out (CI excludes 0 on every family), more crosstalk, slightly
  less excess on a neighbour's core (they move footprints less). On the older `static` sims recall is 0.002–0.003
  lower (CI excludes 0 for `frozen`), a quarter of the margin.

## 4. Real recordings

| recording         | arm           | held-out share s1, s2 | close-pair excess s1, s2 | repeatability (shared cells) | R1   | R2            | R3             |
| ----------------- | ------------- | --------------------- | ------------------------ | ---------------------------- | ---- | ------------- | -------------- |
| Samara `14_57_02` | `b16-full`    | 0.00254, 0.00247      | +0.007, −0.017           | 0.9902 (215)                 | —    | —             | —              |
|                   | `b600-full`   | 0.00256, 0.00246      | +0.002, −0.022           | 0.9905 (219)                 | pass | pass (−0.005) | pass (+0.0004) |
|                   | `b600-frozen` | 0.00254, 0.00259      | +0.012, +0.000           | 0.9895 (218)                 | pass | pass (+0.011) | pass (−0.0007) |
|                   | `b600-stats`  | 0.00257, 0.00259      | −0.000, −0.005           | 0.9892 (219)                 | pass | pass (+0.002) | pass (−0.0009) |
| Samara `14_30_33` | `b16-full`    | 0.00534, 0.00529      | +0.073, +0.035           | 0.9904 (264)                 | —    | —             | —              |
|                   | `b600-full`   | 0.00534, 0.00530      | +0.065, +0.026           | 0.9917 (265)                 | pass | pass (−0.009) | pass (+0.0013) |
|                   | `b600-frozen` | 0.00530, 0.00536      | +0.055, +0.032           | 0.9886 (271)                 | pass | pass (−0.011) | pass (−0.0017) |
|                   | `b600-stats`  | 0.00529, 0.00537      | +0.056, +0.033           | 0.9886 (271)                 | pass | pass (−0.009) | pass (−0.0018) |
| workshop          | `b16-full`    | 0.03542, 0.03535      | +0.042, +0.035           | 0.9789 (651)                 | —    | —             | —              |
|                   | `b600-full`   | 0.03515, 0.03534      | +0.028, +0.038           | 0.9792 (659)                 | pass | pass (−0.006) | pass (+0.0003) |
|                   | `b600-frozen` | 0.03531, 0.03535      | +0.051, +0.045           | 0.9729 (653)                 | pass | pass (+0.010) | pass (−0.0060) |
|                   | `b600-stats`  | 0.03538, 0.03528      | +0.045, +0.046           | 0.9752 (652)                 | pass | pass (+0.007) | pass (−0.0037) |

Held-out shares are equal within 1 % everywhere. Repeatability: `b600-full` is equal or higher on all three;
`frozen` and `stats` are lower on all three, most on the dense recording (−0.006 / −0.004 against a margin of 0.01).
Cell counts are identical across arms (the settle freezes the cell set).

## 5. Cost

Native `qc_eval`, one thread, mean settle wall over the sims (5 per family) or the two seeds, on a machine shared
with other agents' evals (load average 5–6). Ratios are within a family; absolute seconds are loose.

| set               | arm           | settle s | vs `b16-full` | visits / frame | accepted refines / frame | work / frame |
| ----------------- | ------------- | -------: | ------------: | -------------: | -----------------------: | -----------: |
| `v3_static`       | `b16-full`    |      101 |          1.00 |           0.52 |                     0.85 |       2.59e7 |
|                   | `b600-full`   |       95 |          0.95 |           0.54 |                     0.65 |       2.55e7 |
|                   | `b600-frozen` |       87 |          0.86 |           0.53 |                     0.34 |       2.49e7 |
|                   | `b600-stats`  |       80 |          0.80 |           0.53 |                     0.34 |       1.97e7 |
| `v3_motion`       | `b16-full`    |      111 |          1.00 |           0.46 |                     0.95 |       2.69e7 |
|                   | `b600-full`   |      101 |          0.91 |           0.47 |                     0.73 |       2.64e7 |
|                   | `b600-frozen` |       95 |          0.85 |           0.50 |                     0.37 |       2.60e7 |
|                   | `b600-stats`  |       89 |          0.80 |           0.50 |                     0.37 |       2.06e7 |
| `static`          | `b16-full`    |       88 |          1.00 |           0.50 |                     0.71 |       2.72e7 |
|                   | `b600-full`   |       80 |          0.91 |           0.51 |                     0.52 |       2.67e7 |
|                   | `b600-frozen` |       70 |          0.79 |           0.47 |                     0.27 |       2.41e7 |
|                   | `b600-stats`  |       65 |          0.74 |           0.47 |                     0.27 |       1.89e7 |
| `motion`          | `b16-full`    |       90 |          1.00 |           0.49 |                     0.76 |       2.74e7 |
|                   | `b600-full`   |       83 |          0.93 |           0.49 |                     0.55 |       2.70e7 |
|                   | `b600-frozen` |       71 |          0.79 |           0.46 |                     0.28 |       2.43e7 |
|                   | `b600-stats`  |       62 |          0.70 |           0.45 |                     0.27 |       1.87e7 |
| Samara `14_57_02` | `b16-full`    |      142 |          1.00 |           0.60 |                     0.43 |       2.47e7 |
|                   | `b600-full`   |      133 |          0.94 |           0.44 |                     0.40 |       2.35e7 |
|                   | `b600-frozen` |       73 |          0.51 |           0.25 |                     0.09 |       1.40e7 |
|                   | `b600-stats`  |       64 |          0.45 |           0.26 |                     0.10 |        9.7e6 |
| Samara `14_30_33` | `b16-full`    |      130 |          1.00 |           0.56 |                     0.45 |       2.51e7 |
|                   | `b600-full`   |      118 |          0.91 |           0.45 |                     0.42 |       2.46e7 |
|                   | `b600-frozen` |       78 |          0.60 |           0.27 |                     0.11 |       1.56e7 |
|                   | `b600-stats`  |       78 |          0.60 |           0.30 |                     0.13 |       1.20e7 |
| workshop          | `b16-full`    |      290 |          1.00 |           0.22 |                     0.57 |       3.35e7 |
|                   | `b600-full`   |      253 |          0.87 |           0.23 |                     0.56 |       3.26e7 |
|                   | `b600-frozen` |      214 |          0.74 |           0.20 |                     0.17 |       3.08e7 |
|                   | `b600-stats`  |      200 |          0.69 |           0.21 |                     0.17 |       2.47e7 |

- Visits per frame are about equal on the sims (budget-bound); on Samara a step of 600 makes fewer visits (0.44
  against 0.60 with `full`, 0.26 with a frozen reservoir: fewer tiles due). The `frozen` and `stats` savings there
  are largely visits not made.
- Accepted refinements per frame drop by a quarter at `b600-full` and to about a third or less with a frozen
  reservoir, at no gate-level loss: most of the refinements a 16-frame step accepts are small.
- `stats` saves `observe`'s per-frame work (render, ledger, reservoir offers) on top: work per frame about 20 %
  below `frozen`. This is the part a window engine on factors replaces anyway.

## 6. Recommendation for PR D

1. **Step one factor window (600 frames) with one library.** It costs nothing measurable.
2. **Do not renew the reservoir per frame in the window engine** (`stats`, the cheapest form, passes). Name the
   cost in PR D's own eval: the frozen reservoir's small, consistent losses (light left out +0.002–0.005, close-pair
   crosstalk +0.01, workshop repeatability −0.004) are the ones PR D's rule should track, with "rebuild reservoir
   patches from factors for the frames the residual score picks" as the remedy if they grow.
3. Speed from the step alone is small (5–13 % native); the gain PR D is after comes from window statistics on
   factors (`MINIME.md` §3) and, later, the batch update (PR F).

## 7. Not covered

- Batches 64 and 256 and the 16-frame `frozen` / `stats` arms (cut before scoring; section 2.1). On one sim and one
  real seed they ran but are not scored.
- Headed Chrome timing; 200 px recordings (SSD not mounted); the dim-cell bin.
- Two slow seeds per real recording: R3 is one number per arm and recording.

## Files

- Runs, logs, rule (`RULE.md`, original in `RULE.committed-1958.md`), scores (`score/`) and the identity gate:
  `~/Projects/cala-data/runs/svd-prA/`.
- `tools/cala-eval/settle_step.sh` (one Discover, a branch per arm; hold runs), `settle_step_score.py`
  (`sims`, `real`, `cost`).
