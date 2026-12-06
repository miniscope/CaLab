# Spatial binning as a run setting: identity with the measured arms, subsampled input, the app in Chrome (5 Dec 2026)

`input.spatial_binning` (Spatial binning, 1 × or 2 ×) averages each 2 × 2 block of recording pixels at read, before
every stage. This note checks three things:

- that the option reproduces the 2 × 2 arms already measured with pre-binned files and hand-set scales
  (`2026-12-05-spatial-binning-eval.md`, `2026-12-05-binning-trace-noise.md`, `2026-12-05-hot-pixel-psf-default.md`);
- that a recording already subsampled 2 × 2 at acquisition gets the right µm per pixel when run as an ordinary
  recording;
- the app's wall time and memory at 1 × and 2 × on a real recording, in headed Chrome with the GPU.

## Answers

- **The option is the measured arm, byte for byte.** `qc_eval --spatial-binning 2` on the full-resolution sim
  writes the same footprints, traces, cell table, motion and hot-pixel flags as the earlier run on a pre-binned file
  with tile 32 px and margin 12 px set by hand. Checked on seed 5 of `v3_static`, `size6_static` and `v3_motion`, and
  on seed 9 of `v3_motion`. The 1 × arm equals the earlier 1 × run (seed 5 of `v3_static`). The app derives the same
  scales: the engine view of the V4 preset at 600 px with 2 × binning equals the hand-set arm's (unit test
  `spatial_binning_divides_every_scale_and_names_its_refusal`).
- **So the quality of 2 × is the measured one** (bounded hot-pixel test in both arms, seeds 5–9, paired):
  recall −0.011 ± 0.008 (10 → 5 px cells, static), −0.020 ± 0.007 (10 → 5 px, motion), −0.000 ± 0.011 (6 → 3 px,
  static). False cells and trace r do not change measurably; noise over amplitude rises 1.7–3.4 %. 2.1–2.2× faster, 2.7–3.3× less
  peak memory in `qc_eval` (section 2).
- **Already-subsampled input gets the right scale when its microscope is picked by hand.** Five read-1-skip-1
  subsampled `v3_static` sims (300 px) run with the V4 preset resolve to 3.2 µm per pixel, 5 px cells and the
  default tile 64 px, margin 24 px. Detection matches the run with tile 32 / margin 12 (recall +0.002 ± 0.006, false
  cells −0.4 ± 0.7); the larger tile costs 1.3× the time. Against the full-resolution recording the subsampled one
  loses recall 0.085 ± 0.017 and has 1.86× the noise over amplitude. That is the light thrown away at
  acquisition: the ideal estimator's bound doubles (`2026-12-05-binning-trace-noise.md`, section 4), so it is not
  a cost of cala. 2 × spatial binning on top is refused (2.5 px cells).
- **A detected microscope is read at sensor binning 1.** A V4 file of 304 px whose metadata names the V4 (the
  subsampled sims do) is taken as a crop at 1.6 µm per pixel: cells resolve to 10 px instead of 5, and 2 × is offered,
  which would bin the subsampled frames again. The width alone cannot tell a subsampled read-out from a centred crop
  of half the sensor, so no rule changes the scale; the footprint readout notes that the frame is 1/2 of the sensor
  and that Sensor binning should be 2 if the sensor was binned or subsampled. The Miniscope Zero's metadata device
  name is not known here.
- **In the app** (workshop CA1 recording, 600 × 600 px, 23,711 frames, headed Chrome, two runs per arm): 2 × takes
  142 s from start to saved result against 302 s (2.1×). Discover is 2.3× faster, the Final settle 2.2×, Extract 2.0×.
  Peak renderer memory falls from 4.3–4.4 GB to 2.1–2.2 GB; the workers' WebAssembly memory falls from 2.9 GB to
  0.9 GB. Agreement with Minian (a reference with missing and wrong cells, not ground truth) drops by 26 matched
  units of 708 on average (561–567 against 530–547 at r ≥ 0.5). Trace r with Minian is unchanged (0.80). The export is
  on the 300 px grid at 3.2 µm per pixel and records the binning and the 600 px recorded size.

## 1. What ran

- **Feature build.** Branch `feat/binning-option`, stacked on the bounded hot-pixel test. `qc_eval` built from it in
  release mode. The identity runs use the app's arm: fixed visit rate, look-back 2, Background settle 0.667,
  batch 8, settle batch 16, the slow worker seeded, 9,600 frames of Discover and of settle, no held-out frames.
- **Identity.** Hybrid sim folders: the full-resolution video with the oracle and the motion shifts binned 2 × 2, so
  the scorer reads the binned grid. Compared with `cmp` against the earlier pre-binned runs (`b2psf`), whose
  footprint, trace, cell, motion and hot-pixel files are the reference.
- **Subsampled input.** `bin_sim.py <sim> <out> 2 --skip` (every second pixel of every second row, the Miniscope
  Zero's read-out) on `v3_static`, seeds 5–9. Then `qc_eval sim ... --scope miniscope-v4` with no scale flags, the
  way the app runs a 300 px V4 recording whose microscope is picked by hand (arm `d2app`). It is compared with the
  earlier run on the same files with tile 32 and margin 12 (`d2psf`) and with the full-resolution 1 × run (`b1psf`).
- **Scoring.** `binning_score.py score` and `paired`; seeds 5–9, mean ± 95 % t-CI.
- **App.** `memory-measure.mjs --single --lookback --extract --headed` on the workshop CA1 recording, defaults at Max.
  The config file sets only `input.spatial_binning`. Run in the order 1 ×, 2 ×, 1 ×, 2 ×, on the lab Mac
  with its GPU. None of this work's `qc_eval` jobs ran at the same time.

## 2. Results on the sims

Bounded hot-pixel test in every arm. Δ = arm − base, paired by seed, seeds 5–9.

| recording      | base → arm                    | Δ recall       | Δ false cells | noise / amp change | Δ detected 0.25–0.5 | Δ median r (common) | wall base / arm | peak RSS base / arm |
| -------------- | ----------------------------- | -------------- | ------------- | ------------------ | ------------------- | ------------------- | --------------- | ------------------- |
| `v3_static`    | 1 × → 2 ×                     | −0.011 ± 0.008 | −1.8 ± 3.1    | +1.7 ± 1.7 %       | −0.004 ± 0.005      | +0.0007 ± 0.0011    | 2.23 ± 0.10     | 2.70 ± 0.26         |
| `size6_static` | 1 × → 2 ×                     | −0.000 ± 0.011 | +0.4 ± 2.9    | +2.6 ± 0.9 %       | −0.012 ± 0.006      | +0.0001 ± 0.0017    | 2.16 ± 0.17     | 2.97 ± 0.21         |
| `v3_motion`    | 1 × → 2 ×                     | −0.020 ± 0.007 | −5.6 ± 13.2   | +3.4 ± 1.7 %       | −0.009 ± 0.003      | −0.0013 ± 0.0013    | 2.12 ± 0.20     | 3.33 ± 0.53         |
| `v3_static`    | 1 × → subsampled              | −0.085 ± 0.017 | −4.2 ± 2.8    | +85.9 ± 3.0 %      | −0.131 ± 0.013      | −0.0379 ± 0.0025    | 2.04 ± 0.05     | 2.04 ± 0.15         |
| `v3_static`    | subsampled, tile 32 → tile 64 | +0.002 ± 0.006 | −0.4 ± 0.7    | +0.1 ± 0.2 %       | +0.002 ± 0.005      | +0.0002 ± 0.0004    | 0.79 ± 0.02     | 0.85 ± 0.14         |

Absolute means, seeds 5–9 (recall; cells; false cells; wall s; peak RSS GB):

- `v3_static` 1 × 0.932, 727, 4.6, 508, 1.07; 2 × 0.921, 716, 2.8, 228, 0.40; subsampled 0.847, 656, 0.4, 250, 0.52.
- `size6_static` 1 × 0.935, 670, 1.8, 458, 1.07; 2 × 0.934, 668, 2.2, 212, 0.36.
- `v3_motion` 1 × 0.923, 771, 39.6, 630, 1.61; 2 × 0.904, 747, 34.0, 297, 0.49.

Against the acceptability rule of `2026-12-05-spatial-binning-eval.md` (recall ≥ −0.02, false share ≤ +1 pp, noise ≤
+10 %, mid events ≥ −0.03, trace r ≥ −0.01), every 2 × row passes. `v3_motion` recall sits on the bound. The small
recall cost on 10 → 5 px cells is not explained (`2026-12-05-binning-trace-noise.md`).

## 3. The app in Chrome

Workshop CA1 recording (600 × 600 px, 23,711 frames at 19.8 fps), defaults at Max, look-back on, Final settle
Thorough, Extract on the file. Apple M5 Max, 36 GB. Stage times from the run record; memory sampled every 10 s.

| run  | binning | cells | Discover until settle, s | Final settle, s | Extract, s | start to saved, s | mean fps | peak renderer footprint, GB | peak renderer RSS, GB | peak GPU, GB | peak worker wasm, GB |
| ---- | ------- | ----- | ------------------------ | --------------- | ---------- | ----------------- | -------- | --------------------------- | --------------------- | ------------ | -------------------- |
| 1×-a | 1 ×     | 777   | 117.0                    | 67.4            | 116.2      | 300.7             | 128      | 4.39                        | 4.74                  | 2.00         | 2.86                 |
| 2×-a | 2 ×     | 706   | 51.0                     | 30.8            | 57.1       | 138.9             | 290      | 2.13                        | 2.57                  | 1.26         | 0.87                 |
| 1×-b | 1 ×     | 751   | 117.4                    | 72.5            | 113.7      | 303.8             | 125      | 4.26                        | 4.40                  | 2.01         | 2.89                 |
| 2×-b | 2 ×     | 722   | 52.3                     | 33.1            | 59.4       | 144.8             | 278      | 2.16                        | 2.50                  | 1.24         | 0.93                 |

Agreement with Minian (708 units), every library binned to 300 px for the comparison:

| run  | cells | pass QC | Minian units matched, r ≥ 0.5 | r ≥ 0.7 | median footprint r | median trace r with Minian |
| ---- | ----- | ------- | ----------------------------- | ------- | ------------------ | -------------------------- |
| 1×-a | 777   | 743     | 567                           | 524     | 0.938              | 0.801                      |
| 1×-b | 751   | 719     | 561                           | 521     | 0.934              | 0.799                      |
| 2×-a | 706   | 666     | 530                           | 475     | 0.908              | 0.798                      |
| 2×-b | 722   | 676     | 547                           | 484     | 0.902              | 0.798                      |

Run to run, the two 1 × runs share 673 cells at r ≥ 0.5 (footprint r 0.962), the two 2 × runs 620 (0.947), and a
1 × against a 2 × run 625–654 (0.929–0.933). The runs at Max are not repeatable (the settle sees what Discover
reached), so two runs per arm show the spread, not a confidence interval. The `qc_eval` workshop arms of
`2026-12-05-hot-pixel-psf-default.md` (18,000 frames, a fixed arm) moved by −13 matched units from 1 × 1 to 2 × 2;
the app moves by −14 and −37. Fewer cells at 2 × is consistent with the sims' small recall cost on 5 px cells.

## 4. The feasibility rule

The run is refused when, after binning, the configured detection diameter (`scales.cell_diameter_px` as resolved)
is below 4 px, the point-spread σ below 0.6 px, or the motion search below 1 px. These are the engine's existing
range checks on those values, applied to the binned scales. No new constant or setting is added. With 2 × the
refusal names Spatial binning when the unbinned plan passes, and the setup page offers 2 × only when the binned plan
resolves. The 4 px floor bounds the diameter cala looks for, not the size of a footprint.

Measured support: 5 px cells and 0.75 px σ (V4 at 2 ×, sections 2 and 3) pass. 3 px cells also passed the
quality rule (`size6_static`), but that run took its detection diameter from the preset (5 px). Detection diameters
from 4 to 5 px are allowed and not measured; the setup page's help text says so.

## Reproduce

```bash
# crates/cala, branch feat/binning-option
cargo build --release --example qc_eval --no-default-features --features jsbindings
# identity: hybrid dir = full-res daq + binned oracle.bin / shifts.npy
qc_eval sim <hyb> <out> --frames 9600 --settle-frames 9600 --scope miniscope-v4 <app arm> --spatial-binning 2 [--motion]
cmp <out>/footprints.bin <pre-binned b2psf run>/footprints.bin   # and final.tsv, cells.tsv, dump_trace.f32, motion.tsv, hot_flags.u8
# subsampled input
$MINISIM_PY tools/cala-eval/bin_sim.py $CALA_SIMS_V3/v3_static_s<seed> <d2> 2 --skip
qc_eval sim <d2> <out> --frames 9600 --settle-frames 9600 --scope miniscope-v4 <app arm>
$MINISIM_PY tools/cala-eval/binning_score.py score <score> <label>=<run>=<sim> ...
$MINISIM_PY tools/cala-eval/binning_score.py paired <score> --pair b1psf:b2psf --pair b1psf:d2app --pair d2psf:d2app
# app (dev server on its own port)
node apps/cala/scripts/memory-measure.mjs --url http://localhost:<port>/ --data <workshop raw> --out <dir> --tag k2 \
  --single --lookback --extract --headed --params '{"input":{"spatial_binning":2}}'
```

`<app arm>`: `--budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all
--lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
--settle-steps 0.0625 --no-heldout --slow-seed 1 --hot-dump --dump`.

Runs and scores: `~/Projects/cala-data/runs/binning-option/` (lab Mac); the reused runs are in
`~/Projects/cala-data/runs/binning-snr/`.
