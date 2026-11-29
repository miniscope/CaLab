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

(Filled in after the runs.)
