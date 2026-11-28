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

## Results

(Filled in after the runs.)
