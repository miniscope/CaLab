# Engine-internal tissue lengths in µm (µm audit PR 4)

The engine's internal lengths in the tissue are constants in µm (`crates/cala/src/params/engine.rs`), converted to
frame pixels with the recording's pixel scale (`resolve::PixelScale::px`, snapped to 1e-6 px). Each µm value is the
old px value × 1.6 µm/px, so at the Miniscope V4 (or with no optics, which assumes the V4) every config is exactly
the old one. Persisted params (`psf_sigma_px`, `fov.margin_px`, `max_shift_px`, `max_patch_shift_px`) stay in px
until the params version 3 migration.

Raw runs and scripts: `~/Projects/cala-data/runs/um-prs/pr34/` (`scripts/gate4.sh`).

## What converts, and what it is at other pixel sizes

| Length                                                           | µm                                  | V4, 1.6 µm/px | V3, 1.0 µm/px | V4 2 × 2 binned, 3.2 µm/px |
| ---------------------------------------------------------------- | ----------------------------------- | ------------- | ------------- | -------------------------- |
| Non-rigid patch outlier (`NonRigidConfig::outlier_px`)           | 1.6                                 | 1 px          | 1.6 px        | 0.5 px                     |
| Motion template drift search (`MotionConfig::drift_search`)      | 6.4                                 | 4 px          | 6.4 px        | 2 px                       |
| Motion and session DoG low cut (`dog_sigma_large`)               | 24                                  | 15 px         | 24 px         | 7.5 px                     |
| Session translation search (`SessionAlignConfig::max_shift`)     | 64                                  | 40 px         | 64 px         | 20 px                      |
| Held-out placebo-pool tile (`HeldOutConfig::tile_px`, rounded)   | 204.8                               | 128 px        | 205 px        | 64 px                      |
| Session translation left to the corrector (`min_translation_px`) | 2/3 of the corrector's rigid search | 10 px         | 10 px         | 10 px                      |

- `min_translation_px` is derived from the corrector's rigid search (`motion.max_shift_px`), not from a µm constant:
  a session translation the session step leaves alone must be one the corrector can find. As a 16 µm constant it
  would be 16 px at V3, past the corrector's 15 px search.
- `dog_sigma_large` stays clamped to the registration region's side / 16 (24 px at the 384 px cap), so at V3 the
  clamp and the µm value coincide.
- Left in px: the DoG high cut (`dog_sigma_small`, a pixel-noise cut), the recrop threshold, the static-fraction
  smoothing, the registration region bounds, and the flat field's high-pass σ and dark margin (the sensor gain
  pattern lives on sensor pixels). The PSF σ has no engine-internal copy: every use reads `scales.psf_sigma_px`.

## Gate at V4 (identity)

`qc_eval` and `motion_eval`, base = `origin/main` 1960808c, branch = this PR (stacked on the history review PR), no
optics (assumed V4):

- shipped app arm (`--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all
--lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
--settle-steps 0.0625 --no-signed --slow-seed 1`, held-out on) on `sims-v3/v3_static_s5` and `v3_motion_s5`
  (`--motion`), 4,800 frames;
- the same arm on the two-session sim `sims-sessions/motion_s5_off10` with `--motion --sessions 4800 --session-fix
all`, 6,000 frames (session re-registration and its null);
- `motion_eval minisim` on `v3_motion_s5`, 2,000 frames (builds its own `MotionConfig`, so it checks the corrector's
  drift-search field, not the conversion).

## Results

**Identity holds.** On all three `qc_eval` runs every result file is byte-identical between base and branch
(`footprints.bin`, `cells.tsv`, `final.tsv`, `motion.tsv`, `session_boundaries.tsv` and the rest); the files that
differ (`cost.txt`, `csettle.txt`, `lookback.tsv`, `passes.tsv`, `settle_checks.tsv`, `slow_cost.tsv`,
`flat_field_updates.tsv`) differ only in wall-time fields. `motion_eval minisim` cannot run on the v3 sims (no
`nonrigid_field.npy`); `motion_eval synthetic` on `v3_motion_s5`'s video gives identical output in both builds.

Off V4 (V3, binned) the lengths change as in the table above; that was not measured here.
