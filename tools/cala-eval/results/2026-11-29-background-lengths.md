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
  for both the full ground-truth footprint (with its halo) and the core footprint.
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

R4 is therefore not reported. The trial specs are not committed.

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

### Rebase

The branch was rebased on main after #616 (library build filters each footprint alone) and the runs above
were made with binaries built before it. The rebase touched neither `preprocess/` nor `trace/`, so the flattener σ
path of the scored binaries is the merged one.
