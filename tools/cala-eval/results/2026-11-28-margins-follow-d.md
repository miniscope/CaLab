# Zone guard and cluster reach follow the cell diameter (µm audit PR 2)

28 Nov 2026. Audit rows D12–D14 of `~/Projects/cala-data/runs/params-audit/UM-AUDIT.md` (PR 2 of its split). Raw
runs, logs, params files and scripts: `~/Projects/cala-data/runs/um-prs/`.

The rules below were written and committed before any scored run.

## Outcome

**Adopted (PI): the cluster-store reach (⌈0.2 d⌉) and the zone guard (2⌈0.2 d⌉, at least 4 px so it exceeds the
2 px disk growth at every d) follow d; the refinement disk keeps its fixed +2 px growth.** The first measured
version scaled all three and failed rule 3 at d = 16; the ablation below showed the disk carries the whole loss.
The sections down to "Reproduce" describe that first, all-scaled version and its verdict as measured.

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

## Results

Binaries: `qc_eval --release` of `refactor/cala-name-d-multiples` 46e1eccd (`fixed`) and of this branch 87c394ea
(`scaled`), both before their rebase onto #602, which touches neither diff. Every run made 1,432 Discover visits.

### Identity and reach (rules 1 and 2)

- d = 10, `v3_static` seeds 5–9: all 13 output files of every seed **byte-identical** (wall-time fields masked).
- d = 16, `size16_static`: the outputs differ on all five seeds.
- d = 5, `size6_static`: the outputs differ on seeds 5, 7, 8 and 9; seed 6 is byte-identical.

### Paired Δ = scaled − fixed (static, seeds 5–9, mean ± 95 % t-CI)

| sim           | d   | P8 fixed / scaled | ΔP8            | R8 fixed / scaled | ΔR8                | cells fixed / scaled | Δcells       | wall s | RSS GB fixed / scaled |
| ------------- | --- | ----------------- | -------------- | ----------------- | ------------------ | -------------------- | ------------ | ------ | --------------------- |
| v3_static     | 10  | 0.990 / 0.990     | +0.000 ± 0.000 | 0.931 / 0.931     | +0.000 ± 0.000     | 727.8 / 727.8        | +0.0 ± 0.0   | 420    | 1.17 / 1.18           |
| size16_static | 16  | 0.935 / 0.939     | +0.004 ± 0.009 | 0.881 / 0.872     | **−0.009 ± 0.008** | 749.4 / 738.2        | −11.2 ± 12.5 | 609    | 1.59 / 1.57           |
| size6_static  | 5   | 0.934 / 0.935     | +0.001 ± 0.003 | 0.901 / 0.902     | +0.000 ± 0.003     | 680.2 / 680.0        | −0.2 ± 1.4   | 353    | 1.02 / 1.03           |

Per seed (P8 / R8 / cells):

- size16_static fixed16: s5 0.939/0.873/718; s6 0.918/0.895/790; s7 0.926/0.879/758; s8 0.937/0.865/734; s9 0.953/0.892/747
- size16_static scaled16: s5 0.945/0.860/703; s6 0.922/0.893/784; s7 0.941/0.861/731; s8 0.937/0.863/732; s9 0.949/0.881/741
- size6_static fixed5: s5 0.933/0.881/661; s6 0.925/0.916/698; s7 0.943/0.894/671; s8 0.940/0.900/682; s9 0.930/0.914/689
- size6_static scaled5: s5 0.935/0.880/659; s6 0.925/0.916/698; s7 0.943/0.894/671; s8 0.937/0.899/683; s9 0.935/0.919/689

The fixed16 arm reproduces `2026-11-28-cell-diameter-default.md`'s `d16` arm per seed exactly (same engine at d = 16).

### Verdict against the pre-declared rule

| rule                                | measured                                                     | holds? |
| ----------------------------------- | ------------------------------------------------------------ | ------ |
| 1. d = 10 byte-identical, all seeds | 5 / 5 seeds identical                                        | yes    |
| 2. d = 16, d = 5 outputs differ     | 5 / 5 and 4 / 5 seeds differ                                 | yes    |
| 3. d = 16: ΔR8, ΔP8 ≥ −0.005        | ΔR8 −0.009 ± 0.008 (CI −0.017 to −0.001), ΔP8 +0.004 ± 0.009 | **no** |
| 3. d = 5: ΔR8, ΔP8 ≥ −0.005         | ΔR8 +0.000 ± 0.003, ΔP8 +0.001 ± 0.003                       | yes    |

**Verdict: fail (d = 16 recall).** The PR stays a draft and the numbers go to the PI.

Reading:

- At d = 16 the d-scaled margins (refinement disk + 3.2 px instead of + 2, cluster reach 4, zone guard 8) lose
  recall on all five seeds (−0.013, −0.002, −0.018, −0.002, −0.011) and leave about 11 fewer cells, with
  precision flat. The loss is small (under one percentage point) but its CI excludes 0.
- At d = 5 the narrower margins (+ 1, reach 1, guard 2) are neutral.
- Which of the three sites carries the d = 16 loss was not measured. The zone guard and the cluster reach only
  decide which cells a visit copies and which visits may run together; the refinement disk changes the fitted
  footprints. A one-site arm (refinement disk at + 2 px with the d-scaled guard and reach) would separate them.
- The PI approved support growth following d rather than the PSF. These sims do not show a cost at d = 5 and
  show a small one at d = 16; whether to adopt it anyway (structural argument), adopt it for the guard and reach
  only, or keep the px growth is the PI's call.

## Reproduce

```
# ~/Projects/cala-data/runs/um-prs/
gate.sh BIN LABEL SIMS [--params FILE]   # identity gate, 4,800 frames
compare.sh A B; compare_runs.sh A B      # byte comparison, wall-time fields masked
eval.sh                                  # the paired runs (run1.sh LABEL SIM SEED), one heavy.sh slot, 2 at a time
$MINISIM_PY tools/cala-eval/cell_diameter_eval.py sims --runs ~/Projects/cala-data/runs/um-prs/runs \
  --pair fixed10:scaled10:v3_static --pair fixed16:scaled16:size16_static --pair fixed5:scaled5:size6_static --per-seed
```

## Ablation at d = 16: which margin causes the recall loss

Arm: the refinement disk keeps its fixed +2 px growth; the cluster-store reach
(`⌈0.2 d⌉` = 4 px) and the zone guard (`2⌈0.2 d⌉` = 8 px) follow d. Same
protocol as above: size16_static seeds 5-9, 9600 frames, shipped app arm, same
`--params`. Paired differences, mean ± 95 % CI over 5 seeds.

| arm vs ref              | ΔP8            | ΔR8            | Δcells       |
| ----------------------- | -------------- | -------------- | ------------ |
| ablation vs fixed       | +0.000 ± 0.000 | +0.000 ± 0.000 | +0.0 ± 0.0   |
| ablation vs scaled (PR) | -0.004 ± 0.009 | +0.009 ± 0.008 | +11.2 ± 12.5 |
| scaled (PR) vs fixed    | +0.004 ± 0.009 | -0.009 ± 0.008 | -11.2 ± 12.5 |

Ablation absolute: P8 0.935, R8 0.881, 749.4 cells.

The ablation is bit-identical to the fixed arm on every seed (per-seed
R8/cells match), so at d = 16 the guard and reach changes have no effect on
the result. The whole recall loss comes from the refinement disk radius
(+0.2 d = 3.2 px instead of +2 px).

## Adopted configuration: verification

The refinement disk is the fixed constant `REFINE_DISK_GROWTH_PX` = 2 px; the cluster reach is ⌈0.2 d⌉ and the zone
guard is 2·max(⌈0.2 d⌉, 2), so the guard exceeds both the disk growth and the reach at every d (at d ≤ 10 it is the
4 px of the fixed-px arm; at d = 16 it is 8). Seed 5, shipped app arm, 9,600 frames (`run1fin.sh`, label `fin*`):

| run                    | compared with              | result                                     |
| ---------------------- | -------------------------- | ------------------------------------------ |
| size16_static s5, d=16 | ablation arm (`abl16`)     | all 13 output files byte-identical         |
| v3_static s5, d=10     | fixed-px arm (`fixed10`)   | all 13 output files byte-identical         |
| size6_static s5, d=5   | fixed-px arm (`fixed5`)    | all 13 output files byte-identical         |
| size6_static s5, d=5   | all-scaled arm (`scaled5`) | differs (guard 4 px here, 2 px in scaled5) |

So the adopted configuration reproduces the ablation at d = 16 (recall and precision equal to the fixed-px arm,
R8 0.881, P8 0.935 on seeds 5-9) and is neutral at d = 10 and, on seed 5, at d = 5.
