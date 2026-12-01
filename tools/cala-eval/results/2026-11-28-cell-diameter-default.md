# Ring and margin follow the cell diameter (PR 8); should the expected diameter default to 16 px (PR 9)?

28 Nov 2026. Params redesign PRs 8 and 9 (`~/Projects/cala-data/runs/params-audit/DESIGN.md` §4.4, §5.1, §8 rows
8–9). Raw runs, logs, params files and scripts: `~/Projects/cala-data/runs/params-audit/pr8-9/`.

The rules below were written and committed before any scored run.

## Pre-declared rules

### Common setup

- **Schedule: the shipped app arm**, the one used by `2026-11-27-mean-field-fpstats.md` and
  `2026-11-28-mean-field-clusters.md`: `--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all
--joint-sign all --lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0
--settle-frames 9600 --settle-batch 16 --settle-steps 0.0625 --no-signed --no-heldout --slow-seed 1`, 9,600
  frames, `--motion` on motion sims. The visit **count** binds there, not the work budget. A larger margin (39 px at
  d = 16 against 24) makes each visit cost more, so under M0's work-budget schedule (`--budget 30000000`) the
  d = 16 arms would get fewer visits and the comparison would partly measure the schedule. The visits made are
  checked per arm from the outputs.
- Sims: `~/Projects/cala-data/sims-v3` (`size6` GT d 6.1 px, `v3` 10.1 px, `size16` 15.8 px), seeds 5–9.
- Metrics: P8 and R8 (`summarize.py`: `gt_precision` / `gt_recall` at frame 9,600), cells. Paired
  Δ = arm − reference per seed, mean ± 95 % t-CI (n = 5, t = 2.776).
- **"Drops beyond noise"**: mean Δ < −0.01 **and** the 95 % CI lies entirely below 0.
- **Static is primary.** Motion sims are reported. `qc_eval` now moves the GT into cala's registered frame
  (`--gt-offset auto`), which removes M0 §6's offset. `--motion` is non-rigid correction; the app is rigid.

### PR 8: ring and margin ∝ d

- **What "main vs branch" means here.** PR 3 (#574) already made `resolve` scale the ring (1.2 d / 2.0 d) and the
  margin (`max(24, ceil(2.4 d))`) whenever the diameter comes from params. PR 8's own changes (validation, the
  held-out d from the engine, `min_support_px` = 4 × PSF σ) do not change results at PSF σ 1.5. So main and branch
  through `--params` should be byte-identical at d = 6 and 16 as well as at 10. That is checked (one seed each, plus
  the d = 10 gate on `v3_static_s5` and `v3_motion_s5`).
- The **substantive pairing** is therefore the rule itself on one binary:
  - `fixed`: ring 12 / 20 px, margin 24 (`--cell-diameter d`, the engine's old pixel sizes);
  - `scaled`: ring 1.2 d / 2.0 d, margin `max(24, ceil(2.4 d))` (`--params` with `cell_diameter_px: d`).

  Flatten σ is 2 d in both. `--dump-params` must show only the ring and the margin differing.

- Pairs: `size6_static` at d = 6 (ring 7.2 / 12 against 12 / 20; margin 24 in both, so this tests the ring alone) and
  `size16_static` at d = 16 (ring 19.2 / 32 against 12 / 20; margin 39 against 24), seeds 5–9.
- **Pass ("no worse")**: on both sizes, neither ΔP8 nor ΔR8 (scaled − fixed) drops beyond noise. A trade (one
  metric up, the other down beyond noise) is a fail. If it occurs at d = 16, one extra arm (fixed ring, margin 39)
  separates the margin from the ring, and the result goes to the PI without opening the PR.

### PR 9: default 16

- Arms: `d10` (today's default) and `d16` (`cell_diameter_px: 16`: flatten σ 32, ring 19.2 / 32, margin 39), on
  `size6`, `v3`, `size16`, static and motion, seeds 5–9.
- **σ = 32 check**: `d16s20` (d = 16 with `flatten_sigma_px: 20`) on the three static sims and on the workshop
  recording. `d16 − d16s20` isolates σ = 32; `d16s20 − d10` re-measures M0's d arms on today's engine.
- **Workshop recording** (`prerecorded/raw`, read-only), first 18,000 frames, `qc_eval real` with the same app arm
  (`--settle-frames 18000`) and `--motion`, seeds 1 and 2 for `d10` and `d16`, seed 1 (and 2 if time allows) for
  `d16s20`. Agreement with Minian (`minian_out/A.zarr`; a reference with missing and wrong cells, so agreement, not
  recall): Hungarian matching on whole-frame footprint Pearson r, matches counted at r ≥ .5 and ≥ .7
  (`lookback_settled.py`'s `agreement`). Anchor: `d10` must land near earlier notes (about 510–590 at r ≥ .5),
  otherwise the alignment is wrong and the real-data rule is not scored.
- **16 becomes the default only if all of these hold** (static rows; the same rows on motion must not fail by more):
  1. `v3_static`: neither ΔR8 nor ΔP8 (d16 − d10) drops beyond noise.
  2. `size16_static`: ΔR8 > 0 with its CI excluding 0.
  3. `size6_static`: mean ΔR8 ≥ −0.04 and mean ΔP8 ≥ −0.04 (M0's oversizing bound).
  4. Workshop: the mean over seeds of Minian matches at r ≥ .5 and at r ≥ .7 drops by no more than the d10
     seed-to-seed difference at the same threshold.
  5. σ = 32: `d16` is not worse than `d16s20` beyond noise on any static sim, nor beyond the d10 seed-to-seed
     difference in Minian matches on the workshop.

  On motion, "fails by more" means a row that passes on static fails on motion with a mean Δ at least 0.01 below
  the static bound. If rule 1 fails while the cost lies inside M0's 0.04 bound, the verdict is still "fail"; the
  magnitudes go to the PI.

- If the rules pass, PR 9 changes the schema default only: `scales.cell_diameter_px` 10 → 16 (DESIGN §5.1 names
  that field; the optics have no defaults, so a µm default could not resolve). `engine_params()` and
  `presets/qc-eval-legacy.json` pin 10 so older notes still reproduce.

### Addendum (28 Nov, after the rules were fixed; the rules are unchanged)

#589 (microscope presets) landed during the runs. The default footprint is now `DEFAULT_FOOTPRINT_PX` (10 px), and
`scales.cell_diameter_px` defaults to `null`. Had the rule passed, PR 9 would have changed `DEFAULT_FOOTPRINT_PX`
(the default footprint spread derives from it), not `scales.cell_diameter_px` and `engine_params()` as written
above. The eval arms set `cell_diameter_px` explicitly, so they are unaffected.

## Results

### Binaries and identity

- `qc_eval` from main and from the branch, `--release`. The sim and workshop runs used the branch before its rebase
  onto #589 (presets; `bin/qc_eval-p8`). It is byte-identical to the rebased branch (`0b6c4d2e`) at d = 10
  (`v3_static_s5`), 6 (`size6_static_s5`) and 16 (`size16_static_s5`), so the runs stand for the code in the PR.
- **Identity gate, main vs branch** (4,800 frames, the app arm with held-out scoring on, `--slow-seed 1`; every file
  identical after masking wall-time fields, 93 libraries each), run before and again after the rebase (main
  `089f3803`, then `0b613d76`):
  - d = 10: `v3_static_s5`, `v3_motion_s5`;
  - d = 6 (`size6_static_s5`) and d = 16 (`size16_static_s5`) through `--params`.
- `--dump-params` of the PR 8 arms differs only in `ring_px` (d = 6: 12 / 20 against 7.2 / 12; d = 16: 12 / 20
  against 19.2 / 32) and, at d = 16, `margin_px` (24 against 39).
- Every arm made 1,432 Discover visits (fixed visit rate), so no arm got more or fewer visits than its pair.

### PR 8: ring and margin ∝ d (Δ = scaled − fixed, static, seeds 5–9)

| sim           | ref → arm     | seeds     | P8 ref / arm  | ΔP8            | R8 ref / arm  | ΔR8            | cells ref / arm | Δcells      | visits ref / arm | wall s ref / arm | RSS GB ref / arm |
| ------------- | ------------- | --------- | ------------- | -------------- | ------------- | -------------- | --------------- | ----------- | ---------------- | ---------------- | ---------------- |
| size6_static  | fixed6 → d6   | 5,6,7,8,9 | 0.946 / 0.951 | +0.005 ± 0.005 | 0.929 / 0.926 | -0.003 ± 0.008 | 692.2 / 686.2   | -6.0 ± 7.7  | 1432 / 1432      | 380 / 365        | 1.13 / 1.12      |
| size16_static | fixed16 → d16 | 5,6,7,8,9 | 0.942 / 0.935 | -0.007 ± 0.016 | 0.884 / 0.881 | -0.003 ± 0.003 | 746.2 / 749.4   | +3.2 ± 15.0 | 1432 / 1432      | 553 / 622        | 1.40 / 1.72      |

**Verdict: passes.** No metric drops beyond noise on either size (the largest mean drop is ΔP8 −0.007 at d = 16,
inside its CI). The scaled ring is **neutral** on these sims: no better and no worse. At d = 16 it costs about
12 % more wall time and 23 % more peak memory (margin 39 against 24). The case for it is structural: at large d
the fixed 12 / 20 ring is squeezed by the per-cell clamp (INVENTORY §5.2). These sims do not show that as a loss
at 16 px.

Per seed (P8 / R8 / cells):

- size6_static fixed6: s5 0.939/0.906/675; s6 0.944/0.940/702; s7 0.954/0.932/692; s8 0.946/0.931/701; s9 0.948/0.934/691
- size6_static d6: s5 0.945/0.913/676; s6 0.952/0.930/689; s7 0.952/0.927/689; s8 0.955/0.924/689; s9 0.952/0.934/688
- size16_static fixed16: s5 0.941/0.881/723; s6 0.938/0.895/773; s7 0.946/0.881/744; s8 0.943/0.869/733; s9 0.942/0.895/758
- size16_static d16: s5 0.939/0.873/718; s6 0.918/0.895/790; s7 0.926/0.879/758; s8 0.937/0.865/734; s9 0.953/0.892/747

### PR 9: default 16 px (static sims, seeds 5–9)

Δ = second arm − first arm. `d16` = d 16 with flatten σ 32 (2 d), ring 19.2 / 32, margin 39; `d16s20` = the same with
flatten σ pinned at 20.

| sim           | ref → arm    | seeds     | P8 ref / arm  | ΔP8            | R8 ref / arm  | ΔR8            | cells ref / arm | Δcells       | visits ref / arm | wall s ref / arm | RSS GB ref / arm |
| ------------- | ------------ | --------- | ------------- | -------------- | ------------- | -------------- | --------------- | ------------ | ---------------- | ---------------- | ---------------- |
| size6_static  | d10 → d16    | 5,6,7,8,9 | 0.973 / 0.984 | +0.010 ± 0.011 | 0.936 / 0.897 | -0.039 ± 0.012 | 678.0 / 642.8   | -35.2 ± 14.1 | 1432 / 1432      | 374 / 470        | 1.08 / 1.44      |
| v3_static     | d10 → d16    | 5,6,7,8,9 | 0.990 / 0.992 | +0.002 ± 0.004 | 0.931 / 0.914 | -0.018 ± 0.004 | 727.8 / 712.4   | -15.4 ± 5.3  | 1432 / 1432      | 399 / 504        | 1.11 / 1.47      |
| size16_static | d10 → d16    | 5,6,7,8,9 | 0.937 / 0.935 | -0.003 ± 0.009 | 0.888 / 0.881 | -0.008 ± 0.010 | 753.4 / 749.4   | -4.0 ± 13.8  | 1432 / 1432      | 425 / 622        | 1.27 / 1.72      |
| size6_static  | d16s20 → d16 | 5,6,7,8,9 | 0.983 / 0.984 | +0.000 ± 0.006 | 0.896 / 0.897 | +0.001 ± 0.013 | 642.4 / 642.8   | +0.4 ± 7.0   | 1432 / 1432      | 414 / 470        | 1.28 / 1.44      |
| v3_static     | d16s20 → d16 | 5,6,7,8,9 | 0.986 / 0.992 | +0.006 ± 0.007 | 0.915 / 0.914 | -0.002 ± 0.008 | 718.4 / 712.4   | -6.0 ± 9.3   | 1432 / 1432      | 448 / 504        | 1.46 / 1.47      |
| size16_static | d16s20 → d16 | 5,6,7,8,9 | 0.873 / 0.935 | +0.061 ± 0.011 | 0.882 / 0.881 | -0.001 ± 0.003 | 803.4 / 749.4   | -54.0 ± 11.9 | 1432 / 1432      | 531 / 622        | 1.70 / 1.72      |
| size6_static  | d10 → d16s20 | 5,6,7,8,9 | 0.973 / 0.983 | +0.010 ± 0.008 | 0.936 / 0.896 | -0.040 ± 0.015 | 678.0 / 642.4   | -35.6 ± 13.3 | 1432 / 1432      | 374 / 414        | 1.08 / 1.28      |
| v3_static     | d10 → d16s20 | 5,6,7,8,9 | 0.990 / 0.986 | -0.004 ± 0.006 | 0.931 / 0.915 | -0.016 ± 0.011 | 727.8 / 718.4   | -9.4 ± 11.6  | 1432 / 1432      | 399 / 448        | 1.11 / 1.46      |
| size16_static | d10 → d16s20 | 5,6,7,8,9 | 0.937 / 0.873 | -0.064 ± 0.014 | 0.888 / 0.882 | -0.006 ± 0.011 | 753.4 / 803.4   | +50.0 ± 18.6 | 1432 / 1432      | 425 / 531        | 1.27 / 1.70      |

### PR 9: workshop recording (18,000 frames, seeds 1 and 2)

Minian is a reference with missing and wrong cells: agreement, not recall. The anchor holds (d10: 569 and 563 at
r ≥ .5, inside the 510–590 of earlier notes). Every arm registered the recording the same way: d10 and d16 motion
estimates differ by a median of 0.01 px. So the 1 px offsets in the last column come from footprint shape, not
registration.

| run       | cells | Minian units | matched r ≥ .5 | matched r ≥ .7 | median r (≥ .5) | summed-footprint shift vs Minian, px |
| --------- | ----- | ------------ | -------------- | -------------- | --------------- | ------------------------------------ |
| d10_s1    | 780   | 708          | 569            | 521            | 0.946           | (0, 0)                               |
| d10_s2    | 778   | 708          | 563            | 524            | 0.944           | (0, -1)                              |
| d16_s1    | 742   | 708          | 537            | 485            | 0.899           | (1, 0)                               |
| d16_s2    | 756   | 708          | 559            | 495            | 0.905           | (0, 1)                               |
| d16s20_s1 | 779   | 708          | 556            | 499            | 0.922           | (1, 0)                               |
| d16s20_s2 | 832   | 708          | 572            | 518            | 0.923           | (0, 0)                               |

| arm    | mean matched r ≥ .5 | mean matched r ≥ .7 | Δ vs d10 (.5 / .7)    | wall s, mean | peak RSS GB, mean |
| ------ | ------------------- | ------------------- | --------------------- | ------------ | ----------------- |
| d10    | 566.0               | 522.5               | — (seed spread 6 / 3) | 1,588        | 1.48              |
| d16    | 548.0               | 490.0               | −18.0 / −32.5         | 2,223        | 2.21              |
| d16s20 | 564.0               | 508.5               | −2.0 / −14.0          | 1,867        | 1.99              |

### PR 9: verdict against the pre-declared rule

| rule                                | measured                                                                                     | holds?             |
| ----------------------------------- | -------------------------------------------------------------------------------------------- | ------------------ |
| 1. v3: no drop beyond noise         | ΔR8 −0.018 ± 0.004 (CI −0.022 to −0.014); ΔP8 +0.002 ± 0.004                                 | **no**             |
| 2. size16: ΔR8 > 0, CI excluding 0  | ΔR8 −0.008 ± 0.010                                                                           | **no**             |
| 3. size6: ΔR8, ΔP8 ≥ −0.04          | ΔR8 −0.039 ± 0.012, ΔP8 +0.010                                                               | yes (at the edge)  |
| 4. workshop: drop ≤ d10 seed spread | −18 / −32.5 against 6 / 3                                                                    | **no**             |
| 5. σ 32 not worse than σ 20         | sims: yes on all three (size16 ΔP8 **+0.061** for σ 32); workshop: −16 / −18.5 against 6 / 3 | **no** (real data) |

**Verdict: fail. PR 9 is not opened; the default stays 10 px** (`DEFAULT_FOOTPRINT_PX`, #589).

Reading:

- **The premise has moved since M0.** M0 measured d16 on size16 at +0.040 R8 over d10 (then 0.831 → 0.872, under
  M0's legacy configuration and work-budget schedule). Under the shipped app arm used here, d10 already reaches R8
  0.888 on 16 px cells, and d16 adds nothing (−0.008). Which change since M0 closed the gap was not measured. The
  footprints d10 finds on 16 px cells are not truncated: matched footprint r is 0.993 at d10 and 0.989 at d16
  (`r_fp`, Δ −0.0035 ± 0.0004); trace r is equal (0.978). d16 does leave fewer duplicate and adjacent false cells
  on size16 (−2.4 ± 1.1 and −5.6 ± 4.9 per run, out of about 750 cells), which is the direction of the PI's
  leftover-light concern, but it does not move P8. At 1.6× undersizing, the cost that motivated "err large" is not
  measurable here. At larger ratios it may remain (M0: −0.47 at 2.7×; not re-measured).
- **Oversizing still costs recall**: −0.018 on 10 px cells and −0.039 on 6 px cells. In each case d16 finds 15–35
  fewer cells at the same precision. The loss comes from the detection-side scales, not the flattener: d16 with σ 20
  loses the same R8 (−0.016, −0.040).
- **On real data σ 32 looks like the larger cost.** d = 16 with σ 20 keeps the r ≥ .5 agreement (−2, within the
  d10 seed spread) and loses 14 at r ≥ .7. With σ 32 it loses 18 / 32.5, and the median matched r falls from 0.945
  to 0.90. With n = 2 this is not settled: σ 32 − σ 20 is −16 / −18.5, while the d16 and d16s20 arms' own seed
  spreads are 22 / 10 and 16 / 19. Only d16 against d10 at r ≥ .7 (−32.5) lies outside every spread. Rules 4 and 5
  fail as declared (against the d10 spread). The σ effect is consistent with M0 (σ 80 lost about 30 Minian matches;
  the real recording has glow structure between 20 and 80 px that the sims lack), and the sims point the other way
  (σ 32 is better on 16 px cells, +0.061 P8). DESIGN §5.7.3 gets evidence, not an answer.
- **cala against cala on the workshop** (Hungarian on footprint r, as for Minian): d10 seed 1 against seed 2 agree
  on 698 / 678 cells (r ≥ .5 / .7), median r 0.980. d10 against d16 at the same seed agree on 649–666 / 624–646,
  median r 0.946. So d16 changes both the cell set and the footprints' shape beyond run-to-run noise. d16s20 sits
  between them (672–708 / 652–685, median r 0.964).

  | A      | B         | cells A | cells B | matched r ≥ .5 | matched r ≥ .7 | median r |
  | ------ | --------- | ------- | ------- | -------------- | -------------- | -------- |
  | d10_s1 | d10_s2    | 780     | 778     | 698            | 678            | 0.980    |
  | d16_s1 | d16_s2    | 742     | 756     | 674            | 645            | 0.965    |
  | d10_s1 | d16_s1    | 780     | 742     | 649            | 624            | 0.946    |
  | d10_s2 | d16_s2    | 778     | 756     | 666            | 646            | 0.947    |
  | d10_s1 | d16s20_s1 | 780     | 779     | 672            | 652            | 0.964    |
  | d10_s2 | d16s20_s2 | 778     | 832     | 708            | 685            | 0.965    |

- **Speed**: d16 costs 26–46 % more wall time on the sims and 40 % on the workshop, and 0.35–0.75 GB more peak
  memory.
- **What this suggests (for the PI, not decided here).** On all three sims d10 matches or beats every d = 16 arm.
  A 16 px seed is not free on V4-like data with this engine. Decoupling the flattener from the seed (σ near 20 with
  a seed of 16: the `d_flat` / `d_det` split of DESIGN §5.2) recovers most of the real-data agreement. It is not a
  free option either: on size16 it costs **ΔP8 −0.064 ± 0.014** against d10 (the worst arm there), and −0.016 /
  −0.040 R8 on 10 / 6 px cells. The cheaper route looks like keeping 10 as the default footprint and letting the
  online estimate (PR 13) grow d where cells are larger.

### PR 9: motion sims

Reported only: the static rules above already decide. `--motion` is non-rigid correction (the app is rigid); the GT
is moved into cala's registered frame (`--gt-offset auto`).

| sim       | ref → arm | seeds     | P8 ref / arm  | ΔP8            | R8 ref / arm  | ΔR8            | cells ref / arm | Δcells       | visits ref / arm | wall s ref / arm | RSS GB ref / arm |
| --------- | --------- | --------- | ------------- | -------------- | ------------- | -------------- | --------------- | ------------ | ---------------- | ---------------- | ---------------- |
| v3_motion | d10 → d16 | 5,6,7,8,9 | 0.954 / 0.969 | +0.015 ± 0.009 | 0.920 / 0.904 | -0.016 ± 0.009 | 763.2 / 738.4   | -24.8 ± 11.9 | 1432 / 1432      | 657 / 793        | 1.47 / 1.80      |

v3_motion repeats the static result: recall −0.016 beyond noise, precision up, 25 fewer cells. `size6_motion` and
`size16_motion` were still queued for the shared run lock when this note was written. They can be added with
`cell_diameter_eval.py sims --pair d10:d16:size6_motion,size16_motion`.

## Reproduce

```
# ~/Projects/cala-data/runs/params-audit/pr8-9/scripts/
build.sh / gate2.sh        # binaries and the identity gates (gate.sh, compare.sh)
batch.sh ARMS LABEL...     # run_arms.py, app arm, seeds 5-9 (labels: d10 d16 d16s20 d6 fixed6 fixed16)
real.sh LABEL:SEED ...     # workshop, 18000 frames
$MINISIM_PY tools/cala-eval/cell_diameter_eval.py sims --runs RUNS --pair d10:d16:v3_static ...
$MINISIM_PY tools/cala-eval/cell_diameter_eval.py real --minian .../prerecorded/minian_out --run d10_s1=DIR ...
```
