# Background lengths in µm: published footprint size stops following the cell diameter

29 Nov 2026. Follows `~/Projects/cala-data/runs/v3size/DIAGNOSIS.md` (why the published footprint size follows
the cell diameter d on a real Miniscope V3 recording). Branch `feat/cala-background-lengths-um`. Runs, params,
scripts and logs: `~/Projects/cala-data/runs/bglen/`.

The rules below were written and committed before any scored run.

## Change under test

- The flattener σ (`scales.flatten_sigma_um`, default 32 µm) and the background ring radii
  (`discover.ring.inner_um` / `outer_um`, default 19.2 / 32 µm) are physical lengths resolved through the optics
  (µm per pixel), not multiples of d. Default tile margin: `max(24, ceil(1.2 × ring outer radius in px))`.
- The footprint smoothing σ (`scales.smooth_sigma_um`, default 1.6 µm) is a length resolved through the optics,
  not d / 10.
- At the 16 µm default diameter every length is the same number of pixels as on main on both presets (V4,
  1.6 µm/px: σ 20 px, ring 12–20 px, margin 24 px, smoothing 1.0 px; V3, 1.0 µm/px: σ 32 px, ring 19.2–32 px,
  margin 39 px, smoothing 1.6 px).

## Setup

- **Binaries**: `qc_eval --release` from main `67f6a101` (the branch's merge base) and from the branch.
- **Schedule**: the diagnosis' (and `2026-11-28-cell-size-v3.md`'s) app arm: `--budget 249600000 --visit-rate
fixed --batch 8 --passes 1 --joint-update all --joint-sign all --lookback 2 --merge-guard-sep 0.6 --csettle 0.667
--csettle-mode frames --lookback-drain 0 --settle-frames N --settle-batch 16 --settle-steps 0.0625 --no-signed
--no-heldout --slow-seed S`, N = the recording's frame count.
- **Arms**: `dD` = `--params` with `{"scales": {"cell_diameter_px": D}}`, plus the optics block of the
  `miniscope-v3` preset on every Miniscope V3 recording (demo, `msv3_*`), so that the µm lengths resolve at
  1.0 µm/px. V4-pixel sims (`v3_static`) carry no optics (the assumed V4, 1.6 µm/px). Each arm's
  `--dump-params` must show the same flatten σ, ring, margin and smoothing in px across its d arms on the branch.
- **Background length L** (R4): flattener σ = L, ring 0.6 L – L, default margin rule. L = 32 µm is the default;
  L = 20 µm gives on a V3 the lengths main used at d10.
- **Default arm per recording family**: Miniscope V3 (demo, `msv3_*`, `msv3_halo`): d16; V4 pixels
  (`v3_static`): d10.
- **Metric (demo, R1)**: `scripts/common.py` of the diagnosis (paired median half-max diameter d50 over the
  reference cells matched in every listed run, as published), reference = the d16 arm of the same rate and
  seed; `common_eq.py` (common 2.0 px resolution) reported beside it.
- **Metric (sims, R3)**: P8 and R8 (`summarize.py`, final), paired Δ = branch − main per seed, mean ± 95 % t-CI
  (n = 5, t = 2.776). Beyond noise = a mean Δ below −0.01 with the CI excluding 0.
- **Metric (R4)**: published half-max diameter over ground truth (`fp_scales.py --final --gt`), median per run,
  mean over seeds.

## Rules

- **R1, size does not follow the guess**: on the demo (2,000 frames, `--fps 6 --motion`), at
  `--visit-cap-ratio` 4 and 8 and slow seeds 1 and 2, the d10, d13 and d20 arms of the branch each lie within
  0.3 px of the d16 arm (paired median d50); and (d16 − d10) at ratio 8 is no more than 0.2 px above (d16 − d10)
  at ratio 4, per seed.
- **R2, defaults unchanged**: at the preset default diameter, `footprints.bin` and `final.tsv` of the branch
  are byte-identical to main's on one V4-pixel sim (`v3_static_s5`, no params), one V3 sim (`msv3_static_s5`,
  `miniscope-v3` preset) and the demo (`miniscope-v3` preset, ratio 4, seed 1).
- **R3, no harm off the default**: on `msv3_static` (arms d10, d13, d20) and `v3_static` (arms d13, d16, d20),
  seeds 5–9, ratio 1 (the shipped rate), slow seed 1: no arm's P8 or R8 of the branch is worse than main's same
  arm beyond noise.
- **R4, the length itself (reported, no verdict; decided with the PI)**: on `msv3_halo` seeds 5–9, published
  d / d_gt for the arms d10, d13, d16, d20 at L = 32 µm, and for L = 20, 32 and 50 µm at d16. d_gt is reported
  for both the full ground-truth footprint (with its halo) and the core footprint. Thresholds and the result:
  section "R4, the length itself" below.
- Cell counts per arm are reported, not gated.

### Halo sim acceptance (before it is used for R4)

`msv3_halo` is `ca1_miniscope_v3_optics.spec.json` plus `scatter_halo_fraction` / `scatter_halo_blur_per_um`
(and the exposure raised so the in-focus peak-SNR proxy of `sim_stats.py` stays within ±15 % of
`msv3_static_s5`'s). It is accepted if `raw_probe.py` on it gives a median profile within 0.06 of the demo's raw
profile at r = 4, 8, 12, 16 and 20 px (fraction of peak) and a slope between 0.015 and 0.05 of peak per px at
every integer radius from 2 to 18 px. If no single-Gaussian halo meets this, the sim is not built: that is a
minisim capability request (a non-Gaussian or multi-component scatter wing), and R4 is reported as blocked.

## Results

### Halo sim: not built (minisim capability request); R4 blocked

Before any cala run on it, the ground-truth footprints of short trial sims (`make_trace_sim.py`, 10 s, seed 5,
`ca1_miniscope_v3_optics.spec.json` with the halo fields set; median radial profile of the `full` footprints of
the in-focus units, normalised to r ≤ 3 px) were compared with the demo's raw event profile:

| f (halo fraction), `scatter_halo_blur_per_um` | r = 0 | 4    | 8    | 12   | 16   | 20   | 23   | slope, 2–18 px (of peak / px) | GT half-max d |
| --------------------------------------------- | ----- | ---- | ---- | ---- | ---- | ---- | ---- | ----------------------------- | ------------- |
| demo, raw event light (diagnosis)             | 1.02  | 0.90 | 0.78 | 0.65 | 0.49 | 0.38 | 0.32 | 0.026–0.037                   | (31.9 raw)    |
| 0.95, 0.075                                   | 1.01  | 0.96 | 0.78 | 0.59 | 0.44 | 0.32 | 0.24 | 0.016–0.054                   | 29.1 px       |
| 0.97, 0.080 (best)                            | 1.01  | 0.97 | 0.82 | 0.65 | 0.51 | 0.37 | 0.29 | 0.014–0.045                   | 32.7 px       |
| 0.97, 0.097                                   | 1.01  | 0.97 | 0.83 | 0.68 | 0.56 | 0.45 | 0.37 | 0.012–0.043                   | 36.6 px       |
| 0.99, 0.080                                   | 1.01  | 0.97 | 0.85 | 0.71 | 0.56 | 0.41 | 0.32 | 0.012–0.040                   | 35.4 px       |

A fit of disk ⊛ ((1 − f) G(σ_core) + f G(σ_halo)) to the demo's profile (scratch analysis) gives the same picture:
f below 0.9 loses the tail (at f = 0.8 the profile is 0.30 at 12 px against 0.65), and only f ≈ 0.97 with
σ_halo ≈ 14–17 µm reproduces it beyond 8 px and the demo's light fractions (12 % of the light within 8 px, 36 %
within 16 px; demo 11 % and 35 %).

- **Shape**: even the best halo keeps a flat top: 0.97 at r = 4 px against the demo's 0.90 (tolerance 0.06), and
  a slope of 0.012–0.017 of peak per px at 2–3 px (rule: at least 0.015). With 97 % of the light in a 14 µm wing
  the 3 % soma core still stands as a step on a broad Gaussian; a lower f removes the step and the tail with it.
  This fails the declared acceptance on the ground truth itself (the probe found the ground-truth edge on
  `msv3_static`, so it would not remove the step).
- **Exposure**: the halo lowers the in-focus peak-SNR proxy 4.6-fold (2.87 → 0.62 at the spec's exposure). The
  declared ±15 % band is out of reach: at 5,000 photons per unit the proxy is 1.11 (grey level 145) and at
  9,000 the sensor saturates (grey 213, the noise at the peak reads 0). (A second check, outside the rule:
  the median core event SNR of cala's cells is 5.7 on the demo and 18 on `msv3_static_s5`, so the V3 sims are
  brighter per pixel than the demo; a demo-matched exposure would be a calibration of its own.)
- **Request to minisim** (no minisim PR opened): a scatter wing whose radial profile is not one Gaussian (for
  example a sum of Gaussians, an exponential or a power-law kernel), so that the light can fall about linearly
  from the centre to about 20 µm with a tenth of it inside 8 µm and no soma step; and, separately, correlated
  neuropil at 20–40 µm, since part of the demo's tail may not be the cell's own light. With that, `msv3_halo`
  can be calibrated as declared above and R4 run.

The single-Gaussian trial specs are not committed. R4 was run later on a sim with an exponential wing (section
"R4, the length itself", below).

### R1, size does not follow the guess: pass

Demo (2,000 frames, `--fps 6 --motion`, branch binary, `miniscope-v3` optics), paired median half-max diameter d50
over the reference cells matched in every arm (reference = the d16 arm of the same ratio and seed), in px, as
published (`common.py`) and at a common 2.0 px resolution (`common_eq.py`, in brackets):

| ratio | seed | cells in all arms | d10 − d16     | d13 − d16     | d20 − d16     | d16 − d10 (published) |
| ----- | ---- | ----------------- | ------------- | ------------- | ------------- | --------------------- |
| 4     | 1    | 122               | -0.18 (-0.07) | +0.04 (+0.05) | -0.04 (-0.02) | +0.18                 |
| 4     | 2    | 122               | -0.16 (-0.20) | +0.00 (-0.16) | -0.08 (-0.08) | +0.16                 |
| 8     | 1    | 144               | +0.09 (+0.09) | +0.07 (+0.02) | -0.04 (-0.14) | -0.09                 |
| 8     | 2    | 144               | +0.14 (+0.14) | +0.11 (-0.04) | +0.09 (+0.25) | -0.14                 |

Every published arm lies within 0.18 px of its d16 arm (rule: 0.3). (d16 − d10) at ratio 8 minus the same at ratio 4:
-0.27 (seed 1) and -0.30 (seed 2), both below the 0.2 limit. At the common resolution every arm is within 0.25 px.
Cell counts at ratio 4, seed 1: d10 144, d13 254, d16 309, d20 357 (the count still follows d; not gated).

### R2, defaults unchanged: pass

`footprints.bin` and `final.tsv` of the branch are byte-identical (`cmp`) to main's on `v3_static_s5` (no params),
`msv3_static_s5` (`miniscope-v3` preset) and the demo (preset, ratio 4, seed 1).

### R3, no harm off the default: pass

Seeds 5-9, ratio 1, slow seed 1; paired Δ = branch − main, mean ± 95 % t-CI (n = 5). "Worse beyond noise" would be
a mean Δ below -0.01 with the CI excluding 0.

| arm         | d   | P8 main | P8 branch | ΔP8            | R8 main | R8 branch | ΔR8            | cells main → branch |
| ----------- | --- | ------- | --------- | -------------- | ------- | --------- | -------------- | ------------------- |
| msv3_static | 10  | 0.914   | 0.979     | +0.065 ± 0.024 | 0.926   | 0.923     | -0.003 ± 0.012 | 283.6 → 263.8       |
| msv3_static | 13  | 0.947   | 0.968     | +0.021 ± 0.020 | 0.942   | 0.939     | -0.003 ± 0.019 | 278.2 → 271.2       |
| msv3_static | 20  | 0.957   | 0.935     | -0.022 ± 0.026 | 0.920   | 0.931     | +0.011 ± 0.026 | 268.8 → 278.4       |
| v3_static   | 13  | 0.992   | 0.985     | -0.007 ± 0.008 | 0.926   | 0.929     | +0.003 ± 0.003 | 722.2 → 729.8       |
| v3_static   | 16  | 0.992   | 0.983     | -0.008 ± 0.007 | 0.914   | 0.919     | +0.006 ± 0.007 | 712.4 → 723.2       |
| v3_static   | 20  | 0.986   | 0.985     | -0.001 ± 0.004 | 0.890   | 0.906     | +0.017 ± 0.008 | 697.6 → 711.6       |

No arm is worse beyond noise. Two arms need a reading: `v3_static` d16 ΔP8 = -0.008 has a CI that excludes 0
(5 of 5 seeds negative) but its mean is above -0.01, so it is not "beyond noise" by the rule (main's P8 there is
0.992, the branch's 0.983); `msv3_static` d20 ΔP8 = -0.022 has a CI covering 0 (4 of 5 seeds negative).
At d10 on a V3 the branch removes false positives (`fp_noise` 16.2 → 2.4) and about 20 cells; R8 is unchanged.

### R4, the length itself: reported for the PI; on this sim the default is not beaten, and the sizes are far from ground truth

Runs, params, scripts and logs: `~/Projects/cala-data/runs/r4halo/`. Thresholds were left open above; they were
fixed in `runs/r4halo/PREREG.md` before any cala run on the sim, and amended once before scoring (below).

> **Limit: the halo sim fails the declared exposure clause.** Its in-focus peak-SNR proxy (`sim_stats.py`) is
> **0.60 against `msv3_static_s5`'s 2.62** (detectable units: 0.70 against 2.77), far outside the ±15 % band. With
> 90 % of each cell's light in the wing the footprint peak falls about four-fold at any exposure, and raising the
> exposure saturates the sensor before the proxy recovers (single-Gaussian trials above). The spec keeps the V3 sims'
> exposure (`photons_per_unit` 1800). cala's median core event SNR on `msv3_halo_s5` (all cells of the d16 run,
> `evsnr.py`) is 13.5, between the demo's 5.7 and `msv3_static_s5`'s 18. R4 is therefore a result about this
> sim's model of the tail at this exposure, not a calibrated stand-in for the demo.

**Sim** (`msv3_halo`, seeds 5–9): `tools/minisim-calibration/ca1_miniscope_v3_halo.spec.json`, minisim `729438a`
(#37). It is `ca1_miniscope_v3_optics.spec.json` plus an exponential scatter wing (`scatter_halo_fraction` 0.9,
`scatter_halo_blur_per_um` 0.06, `scatter_halo_profile` "exponential") and a `local_neuropil` step (σ 16 µm,
amplitude 0.3, `process_ratio` 3: each cell's neurites glow with three times its somatic light, co-active with it
but not part of its ground-truth footprint). Rendered with `make_trace_sim.py --dur 480 --npx 600 --seed S`.

- **Acceptance, profile clause (amended to the exponential wing): met.** `raw_probe_gt.py` on seed 5 (3,000
  frames, 151 cells): 0.95 / 0.81 / 0.66 / 0.52 / 0.39 at r = 4 / 8 / 12 / 16 / 20 px against the demo's 0.90 /
  0.78 / 0.65 / 0.49 / 0.38 (max |Δ| 0.052, rule 0.06); slope 0.023–0.042 of peak per px over 2–18 px (rule
  0.015–0.05); 13 % of the light within 8 px and 41 % within 16 px (demo 11 % and 35 %); event-light half-max
  diameter 33.6 px (demo 31.9).
- **Exposure clause: not met** (box above).
- **Ground truth**: detectable units' half-max diameter **21.4 px for the full footprint** (core plus the cell's
  own wing; 21.3–21.5 over seeds) and **16.8 px for the core** (the `msv3_static` cells: 16.8). The process light
  is in neither.

**Setup.** `qc_eval --release` from main `98ba9582` (#615 merged), this note's schedule at ratio 1, slow seed 1,
`--frames 9600`, the `miniscope-v3` optics block on every arm. Arms: d10, d13, d16, d20 at L = 32 µm; L = 20 and
50 µm at d16 (`--dump-params`: flatten σ 20 / 50 px, ring 12–20 / 30–50 px, margin 24 / 60 px; the d arms all
32 px, 19.2–32 px, 39 px, smoothing 1.6 px). Per run: median over matched cells of the published half-max d over
the matched unit's d_gt; per arm: mean over seeds ± 95 % t-half-width (n = 5). "Common units": GT units matched in
every arm of the comparison, paired per unit.

**Pre-registered readouts** (`PREREG.md`): full ground truth is the target, core is reported beside it.

- R4a: each of d10, d13, d20 within ±0.3 px of d16 (common units, mean over seeds).
- R4b: d / d_gt_full at the default (d16, L 32) within 0.90–1.10 = "tracks the ground-truth size".
- R4c: L 20 or L 50 beats the default if Δ|d / d_gt_full − 1| (arm − d16) has mean below −0.02 with the CI
  excluding 0, and neither P8 nor R8 is worse beyond noise (mean Δ below −0.01, CI excluding 0).
- Amendment before scoring: two declared extra arms that varied the footprint smoothing (1.0 and 2.4 µm) were
  dropped at the PI's request, since the question is the background length. Their runs are not scored.

Per arm, mean over seeds 5–9 (± 95 % t-half-width):

| arm (L, µm)  | matched | d, px        | d / d_gt full | d / d_gt core | cells | P8    | R8    |
| ------------ | ------- | ------------ | ------------- | ------------- | ----- | ----- | ----- |
| d10 (32)     | 162     | 30.91 ± 0.77 | 1.433 ± 0.035 | 1.826 ± 0.047 | 512   | 0.281 | 0.554 |
| d13 (32)     | 182     | 30.72 ± 0.50 | 1.439 ± 0.027 | 1.829 ± 0.026 | 633   | 0.250 | 0.607 |
| **d16 (32)** | 198     | 29.50 ± 0.39 | 1.377 ± 0.025 | 1.757 ± 0.025 | 830   | 0.212 | 0.676 |
| d20 (32)     | 203     | 29.10 ± 0.28 | 1.356 ± 0.020 | 1.739 ± 0.029 | 873   | 0.206 | 0.693 |
| d16 (20)     | 182     | 27.97 ± 0.31 | 1.304 ± 0.010 | 1.662 ± 0.024 | 834   | 0.198 | 0.634 |
| d16 (50)     | 209     | 30.59 ± 0.38 | 1.427 ± 0.020 | 1.828 ± 0.041 | 772   | 0.235 | 0.697 |

Paired against d16 (Δ = arm − d16; 104 common units for the d arms, 134 for the L arms, per seed on average):

| arm     | Δd, common units, px | Δ abs(d / d_gt full − 1) | ΔP8            | ΔR8            | Δcells    |
| ------- | -------------------- | ------------------------ | -------------- | -------------- | --------- |
| d10     | +1.12 ± 0.70         | +0.056 ± 0.031           | +0.070 ± 0.016 | −0.121 ± 0.049 | −318 ± 39 |
| d13     | +1.22 ± 0.55         | +0.062 ± 0.013           | +0.038 ± 0.018 | −0.068 ± 0.035 | −197 ± 16 |
| d20     | −0.32 ± 0.37         | −0.021 ± 0.013           | −0.005 ± 0.009 | +0.017 ± 0.045 | +43 ± 32  |
| L 20 µm | −1.19 ± 0.31         | −0.073 ± 0.024           | −0.014 ± 0.011 | −0.041 ± 0.051 | +4 ± 22   |
| L 50 µm | +1.13 ± 0.44         | +0.050 ± 0.024           | +0.023 ± 0.008 | +0.021 ± 0.060 | −58 ± 47  |

Verdicts:

| readout                     | verdict    | reading                                                                                                                    |
| --------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| R4a, d10 vs d16             | fail       | +1.12 px (bound 0.3); the smaller guess publishes **larger** footprints, the opposite of the demo before #615              |
| R4a, d13 vs d16             | fail       | +1.22 px                                                                                                                   |
| R4a, d20 vs d16             | fail       | −0.32 px, just outside the bound, CI covers 0                                                                              |
| R4b, size at the default    | fail       | d / d_gt 1.38 (full), 1.76 (core): a 38 % overestimate of the cell's own light, not "tracks"                               |
| R4c, L 20 µm beats L 32     | no         | size moves toward ground truth beyond noise (−0.073 ± 0.024), but P8 is worse beyond noise (−0.014 ± 0.011, CI excludes 0) |
| R4c, L 50 µm beats L 32     | no         | size moves away from ground truth (+0.050 ± 0.024); P8 better (+0.023 ± 0.008), R8 unchanged                               |
| Default (32 µm) on this sim | not beaten |                                                                                                                            |

Reading (not part of the rule):

- **The sim does not behave like a recording cala handles well.** At d16 cala publishes 830 cells per sim against
  about 270 detectable units, P8 0.21 and R8 0.68 (`msv3_static`, the R3 arms of the branch: 264–278 cells, P8
  0.94–0.98, R8 0.92–0.94). Of the
  false positives, 548 per sim are `fp_noise` (no ground-truth unit under them): the `local_neuropil` drift leg
  (independent slow fluctuations correlated over 16 µm) is found as cells. Whether the demo's background has that
  structure at that strength is not established, so this count is a property of the sim, not a prediction for
  the demo.
- **The published size sits between the cell's own light and all of its co-active light.** The matched footprints
  (median best r 0.88 on seed 5) have half-max diameters of 28–31 px, against 21.4 px for the cell's own light
  (core plus wing) and 33.6 px for the event-triggered light that includes the co-active process glow. The process
  light is excluded from ground truth by definition but co-varies exactly with the cell, so no background length
  separates it; a shorter L subtracts more of it and lowers the size, a longer L keeps more of it.
- **On this sim the cell diameter still moves the size** of the same units (+1.1 to +1.2 px at d10 and d13, in the
  direction opposite to the one #615 removed on the demo; at d20 within noise), and the cell count follows d (512
  cells at d10, 873 at d20). Not isolated here.
- **Nothing here argues for changing the 32 µm default.** L 20 µm gives sizes closer to ground truth at a small
  but resolved P8 cost and with the size still 30 % too large; L 50 µm gives better P8 and worse sizes. Which
  trade is right depends on how much of the demo's tail is the cell's own light and how much is co-active process
  or neuropil light, which this sim fixes by assumption (`process_ratio` 3, σ 16 µm) and the demo alone cannot
  answer. A decision on the length needs a ground truth for that split (for example a sim with `process_ratio` 0,
  or data with independent footprint truth).
- Main moved after these runs (#620 factors as the recording default, #621); sims go through `qc_eval sim`, and the
  runs above used `98ba9582`.

### Rebase

The branch was rebased on main after #616 (library build filters each footprint alone) and the runs above
were made with binaries built before it. The rebase touched neither `preprocess/` nor `trace/`, so the flattener σ
path of the scored binaries is the merged one.
