# Support-growth margins follow the cell diameter (µm audit PR 2)

28 Nov 2026. Audit rows D12–D14 of `~/Projects/cala-data/runs/params-audit/UM-AUDIT.md` (PR 2 of its split). Raw
runs, logs, params files and scripts: `~/Projects/cala-data/runs/um-prs/`.

The rules below were written and committed before any scored run.

## What changes

Three px constants of the slow loop describe one invariant (a visit's zone must hold what its refinements can
create) and become one family defined from `REFINE_GROWTH_PER_D` = 0.2 d (`crates/cala/src/discover/scales.rs`):

| site                                  | today      | follows d      | d = 5 | d = 10 | d = 16 |
| ------------------------------------- | ---------- | -------------- | ----- | ------ | ------ |
| refinement disk, `refine.rs`          | radius + 2 | radius + 0.2 d | + 1   | + 2    | + 3.2  |
| cluster-store reach, `cluster.rs`     | grow 2 px  | grow ⌈0.2 d⌉   | 1     | 2      | 4      |
| zone guard, `shard.rs` (`ZONE_GUARD`) | 4 px       | 2 ⌈0.2 d⌉      | 2     | 4      | 8      |

Lengths are computed in f64 and snapped to a 1e-6 px grid before the round-up (audit note R1/R3). At d = 10 every
value is today's, so results must be bit-identical there. `discover.margin_px` and `scales.flatten_sigma_px` are
persisted params keys and wait for the params-version migration (audit PR 5); they are not touched.

## Pre-declared rules

- **Arms.** `fixed` = `qc_eval` of the parent branch (`refactor/cala-name-d-multiples`, today's px margins);
  `scaled` = `qc_eval` of this branch. Both get the same `--params` (`scales.cell_diameter_px` = d), so only the
  three margins differ.
- **Schedule: the shipped app arm** of `2026-11-28-cell-diameter-default.md`: `--budget 249600000 --visit-rate fixed
--batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2 --merge-guard-sep 0.6 --csettle 0.667
--csettle-mode frames --lookback-drain 0 --settle-frames 9600 --settle-batch 16 --settle-steps 0.0625 --no-signed
--no-heldout --slow-seed 1`, 9,600 frames.
- **Sims** (`~/Projects/cala-data/sims-v3`, seeds 5–9, static only; static is primary and the motion sims are not
  run here):
  - d = 10 on `v3_static` (GT diameter 10.1 px): the identity arm;
  - d = 16 on `size16_static` (GT 15.8 px): a V3-like pixel size;
  - d = 5 on `size6_static` (GT 6.1 px). No 2 × 2-binned sims exist; d = 5 is the binned V4's diameter, run on the
    smallest-cell sims (an undersized seed by about 1.2×, the same in both arms).
- **Metrics:** P8 and R8 (`summarize.py`: `gt_precision` / `gt_recall` at frame 9,600) and cells, via
  `cell_diameter_eval.py sims`. Paired Δ = scaled − fixed per seed, mean ± 95 % t-CI (n = 5, t = 2.776).
- **Pass**, all of:
  1. d = 10: every output file of every seed byte-identical between the arms (wall-time fields masked as in the
     PR 8 gate's `compare.sh`).
  2. d = 16 and d = 5: the arms' outputs differ (otherwise the run does not reach the changed code and the arm
     says nothing).
  3. d = 16 and d = 5: mean ΔR8 ≥ −0.005 **and** mean ΔP8 ≥ −0.005 (no loss beyond half a percentage point
     against today's fixed px).
- **Fail:** the PR stays a draft and the numbers go to the PI.
