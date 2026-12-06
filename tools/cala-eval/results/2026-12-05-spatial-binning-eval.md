# Spatial binning before cala: when is 2 × 2 acceptable? (5 Dec 2026)

Follow-up to `2026-12-05-spatial-binning-explore.md`, which ran one seed per arm. The question here, with the
Miniscope V4 at the centre: for which combinations of pixel size and cell size is 2 × 2 binning acceptable? Seeds
5–9, each 2 × 2 run paired with the 1 × 1 run of the same seed, with 95 % t confidence intervals (n = 5).

## Answers

- **Verdict per point** (rule in section 2; numbers in section 3):

| cells, px 1 × 1 → 2 × 2 | recording                   | motion | verdict at 2 × 2                                               |
| ----------------------- | --------------------------- | ------ | -------------------------------------------------------------- |
| 6.1 → 3.0               | `size6_static`              | no     | not acceptable (noise +41 %, mid events −0.11, r −0.046)       |
| 10.1 → 5.0              | `v3_static`                 | no     | not acceptable (noise +24 %; false share +1.5 pp, marginal)    |
| 10.1 → 5.0              | `v3_motion`                 | yes    | not acceptable (false cells +143 per ~780, noise +46 %)        |
| 15.8 → 7.9              | `size16_static`             | no     | acceptable                                                     |
| 14.5 → 7.3              | gt110 `motion_s5`, one seed | yes    | not acceptable, an indication (false cells +50, recall −0.037) |
| 16.7 → 8.3              | `msv3_static`               | no     | acceptable (Miniscope V3)                                      |
| 16.7 → 8.3              | `msv3_motion`               | yes    | acceptable (Miniscope V3)                                      |

- **For the V4 at full frame, 2 × 2 is not acceptable as cala stands.** Real somata of 10–15 µm are 6–10 px there, 3–5
  px after binning, which is where both static failures sit. With motion it is worse: three times the false cells.
  2 × 2 is 2.0–2.1× faster on the static V4 arms (1.6–1.7× with motion) and needs about half the memory.
- **Static, it holds for cells of 7.9 px and more after binning,** whatever the µm per pixel: V4 pixels with 16 px
  cells (`size16`, 3.3 µm/px after binning) and the Miniscope V3 (`msv3`, 2.0 µm/px) both pass. The static threshold
  is cell size in binned pixels, not pixel size in µm, and lies somewhere between 5 and 7.9 px (nothing in between
  was run). On `msv3` the false-share criterion passes on its mean only: its CI (± 2.7 pp static, ± 2.9 pp motion)
  is wider than the 1 pp bound.
- **With motion, the Miniscope V3 passes and V4 pixels do not, even with large cells.** `msv3_motion` (8.3 px cells
  after binning, 2.0 µm/px) is acceptable on every criterion. gt110 `motion_s5` (V4 pixels, 7.3 px cells after
  binning, 3.3 µm/px; one seed) gains 50 false cells and loses 0.037 recall. So with motion the pixel size in µm
  seems to matter too; one seed, so this is an indication.
- On the V3, 2 × 2 is also the biggest speed-up measured, 2.6×.
- **The trace-noise cost appears inside cala's processing, not in cala's footprints, and probably not in the data.**
  With the exact ground-truth footprints (oracle arms: preprocessing, fast loop and Extract) the noise rises as much
  as in the full runs (+28 % on 5 px cells, +48 % on 3 px, −1 % on 8 px), and the demixing variance inflation does
  not change (`vif` 1.023 → 1.024 on `v3`). A plain matched filter with the same footprints on the raw binned frames
  changes by −2 to +4 % (one seed). That filter is cruder than cala (noise over amplitude 0.10 against 0.04), so this
  is an indication, not proof, that the loss sits in a preprocessing or trace-solve step that assumes well-sampled
  cells and could be fixed.
- **The flat field does not cause the motion false cells,** and neither do the registration's px-fixed filters.
  Halving the flat-field scales or turning the flat field off at 2 × 2 adds 18 false cells (± 9–10) instead of
  removing any; halving the registration high-cut, with or without the median prefilter, changes nothing. The extra
  cells are duplicates on a matched cell's footprint whose traces follow the frame shift, and registration error in
  µm is 30–75 % larger at 2 × 2 (0.30–0.33 µm against 0.37–0.57 µm). The cause is not found. On the Miniscope V3
  (8 px cells after binning) motion costs nothing at 2 × 2 and registration error stays at 0.28–0.33 µm (seeds 5–7).
- **Workshop CA1 against Minian:** 2 × 2 agrees a little less (554 against 567 Minian units matched at footprint
  r ≥ 0.5, 502 against 530 at 0.7, median footprint r 0.916 against 0.948) and finds fewer cells (702 against 767);
  trace agreement with Minian is the same (0.809 against 0.807). One run per arm, no slow-seed null on the real
  recording; the two runs' summed footprints sit 1 binned px apart in y (phase correlation), so part of the
  footprint-r gap may be registration offset.
- **A V4 recording saved at 304 px** sits at the same 5 px footprint as the failing `v3` arm at 2 × 2 (not measured
  here; subsampled, not binned). Binning it again is refused: `--dump-params` on the workshop recording with
  `--bin 4` (152 px) stops with "the footprint is 2.5 px; it must be 4–64 px".
- **Parameters that stay in pixels** (section 4): the flat-field estimator's radius and high-pass σ, the
  registration's band-pass high-cut and median prefilter, the slow-loop tile and margin floor, the refinement-disk
  growth, the blur floor and the coarse detection grid (the last three are slow-loop items and cannot explain the
  noise rise, which appears without the slow loop). The flat-field and registration ones should be in µm by the
  "parameters mean what they say" rule, but this note found no quality effect from them at 2 × 2.

## 1. What ran

- **Binary.** `qc_eval` from main `d5870c71`, plus four measurement-only flags in this PR. They are not params and the
  app cannot reach them. `--ff-radius` and `--ff-highpass-sigma` override the flat-field estimator's largest binned
  shift (4 px) and its high-pass σ (8 px). `--motion-dog-small` and `--motion-median off` override the rigid
  registration's band-pass high-cut σ (1.5 px) and its 3 × 3 median prefilter. All four are fixed in pixels whatever
  the pixel size. Without them the binary reproduces the exploration's `v3_static_s5` 1 × 1 and 2 × 2 runs byte for
  byte.
- **Arm.** The exploration's: the shipped app arm with Extract on the file (`--dump`, no factors), slow seed 1,
  9,600 frames at 20 fps, and the recording's microscope preset (`--scope`). The preset derives the binning from the
  frame width. At 2 × 2 the cell diameter, PSF σ, flatten σ, ring and motion search all halve in px, and stay the same
  in µm (checked with `--dump-params`). The slow-loop tile and margin are fixed in px, so the 2 × 2 arm halves them by
  hand: 32 / 12 px on V4 (32 / 20 on V3), the same tissue per tile and the same tile count.
- **Binning.** `bin_sim.py` takes the mean of each 2 × 2 block, rounded to u8, the arithmetic of `qc_eval --bin 2`.
  The ground truth is binned the same way. The workshop recording is binned on read (`--bin 2`), so its wall time is
  not a speed measurement.
- **Which native resolution each arm stands for.**
  - The V4-pixel sims (`v3_*`, `size6_*`, `size16_*`, gt110 `motion_s5`) are 600 × 600 px at 1.655 µm/px: a
    full-frame V4 (608 px Python480 sensor, preset 1.6 µm/px). Their 2 × 2 arm is a full-frame V4 recording averaged
    to 300 px (3.3 µm/px).
  - The V4 preset describes 304 px files as 2 × 2 _subsampled_. Sensor subsampling skips pixels instead of averaging
    them, so it keeps each pixel's noise; these 2 × 2 runs are not a model of a recording saved at 304 px.
  - `msv3_static` has Miniscope V3 optics: 752 × 480 px at 1.0 µm/px, the `miniscope-v3` preset. Its 2 × 2 arm is
    376 × 240 px at 2.0 µm/px.
- **Recordings** (cell size = half-max diameter of the ground-truth footprints):

| recording         | microscope | µm/px 1 × 1 → 2 × 2 | cells, µm | cells, px 1 × 1 → 2 × 2 | motion | cala's diameter 1 × 1 → 2 × 2 |
| ----------------- | ---------- | ------------------- | --------- | ----------------------- | ------ | ----------------------------- |
| `size6_static`    | V4         | 1.66 → 3.31         | 10.1      | 6.1 → 3.0               | no     | 10 → 5 px (preset)            |
| `v3_static`       | V4         | 1.66 → 3.31         | 16.7      | 10.1 → 5.0              | no     | 10 → 5 px                     |
| `size16_static`   | V4         | 1.66 → 3.31         | 26.1      | 15.8 → 7.9              | no     | 10 → 5 px                     |
| `msv3_static`     | V3         | 1.0 → 2.0           | 16.7      | 16.7 → 8.3              | no     | 16 → 8 px                     |
| `v3_motion`       | V4         | 1.66 → 3.31         | 16.7      | 10.1 → 5.0              | yes    | 10 → 5 px                     |
| `msv3_motion`     | V3         | 1.0 → 2.0           | 16.7      | 16.7 → 8.3              | yes    | 16 → 8 px                     |
| gt110 `motion_s5` | V4         | 1.66 → 3.31         | 24        | 14.5 → 7.3              | yes    | 10 → 5 px (one seed)          |

Real somata of 10–15 µm are 6–10 px on a full-frame V4, so `size6` and `v3` bracket the V4 case. cala keeps the
preset diameter on every V4 sim, as a user would. A diameter matched to `size6` at 2 × 2 would be 3 px, below the
engine's 4 px floor (`scales.cell_diameter_px`), so 2 × 2 on cells that small is outside what the engine supports.

- **Extra arms.**
  - `v3_motion`, seeds 5–9: flat-field scales halved (`b2ff`: radius 2, high-pass σ 4 px), flat field off at 2 × 2
    (`b2ffoff`), registration high-cut halved (`b2dog`: 0.75 px), and that with the median prefilter off
    (`b2reg`). Flat field off at 1 × 1 on seeds 5–6. The same flat-field arms once on gt110 `motion_s5`, the
    exploration's 33 → 83 false-cell case.
  - Oracle (`qc_eval oracle`, no footprint perturbed): the fast loop and Extract on the exact ground-truth
    footprints, 1 × 1 and 2 × 2, on `v3_static`, `size6_static` and `msv3_static`, seeds 5–9.
  - Slow-seed null: `v3_static` seeds 5–6 with slow seed 2 at 1 × 1 and 2 × 2.
- **None of the motion sims has a sensor gain pattern** (their spec has no PRNU step). Any gain the flat field
  estimates on them is tissue that leaks into the map, so flat field off against on reads the estimator alone.
- **Workshop CA1 recording** (V4, 600 × 600 px, first 18,000 frames at 20 fps, `--motion`) at 1 × 1 and 2 × 2,
  against Minian's 708 units. Minian is a reference with missing and wrong cells, so this is agreement, not recall.
- **Scoring** (`binning_score.py`): as in the exploration (recall, false cells, median trace r on units matched in
  both arms, noise over amplitude, event heights and the detected share per event size). New: the false cells that
  pass QC and their `fp_class`, paired Δ ± 95 % t-CI over seeds (`paired`), and the workshop agreement on one grid
  (`workshop`). The workshop footprints are all binned to 300 px before matching, Minian's and the 1 × 1 run's
  included, so a footprint r compares like with like.
- **Machine.** Lab Mac, one run at a time under `nice -n 10`; CPU time tracks wall time within 1 %.

## 2. The acceptability rule

Written before the new seeds were scored (`v3_static_s5` was seen in the exploration). Paired over seeds 5–9,
Δ = 2 × 2 − 1 × 1. 2 × 2 is **acceptable** at a point if all five hold:

1. recall: mean Δ ≥ −0.02;
2. false cells: mean Δ of the false share (false cells over cells) ≤ +1 percentage point;
3. noise over amplitude: mean relative change ≤ +10 %;
4. detected share of events of 0.25–0.5 amplitude: mean Δ ≥ −0.03;
5. median trace r on cells matched in both arms: mean Δ ≥ −0.01.

**Marginal** if one criterion fails by less than twice its bound, **not acceptable** otherwise. Events below 0.25
amplitude (single spikes near the noise) and wall time are reported, not gated; so is the workshop comparison.

## 3. Results

Paired Δ = 2 × 2 − 1 × 1, mean ± 95 % t-CI over seeds 5–9 (one seed: no CI). "Noise" is the relative change of the
median noise over amplitude on the cells matched in both arms. "Detected" is the share of true events at least 3
noise SD tall, by event size in units of the cell's amplitude.

### 3.1 Detection and traces, 1 × 1 → 2 × 2

| recording       | seeds | Δ recall       | Δ false cells | Δ false share, pp | of them pass QC | noise         | Δ detected < 0.25 | Δ detected 0.25–0.5 | Δ median r (common) | wall / CPU 1 × 1 ÷ 2 × 2 | peak RSS ÷ |
| --------------- | ----- | -------------- | ------------- | ----------------- | --------------- | ------------- | ----------------- | ------------------- | ------------------- | ------------------------ | ---------- |
| `size6_static`  | 5–9   | −0.014 ± 0.011 | +13.2 ± 8.2   | +1.93 ± 1.19      | +11.4 ± 6.9     | +41.4 ± 2.8 % | −0.019 ± 0.001    | −0.110 ± 0.022      | −0.046 ± 0.004      | 2.03 ± 0.03              | 2.10       |
| `v3_static`     | 5–9   | +0.005 ± 0.008 | +11.0 ± 5.0   | +1.48 ± 0.67      | +5.6 ± 4.2      | +24.4 ± 3.5 % | −0.086 ± 0.014    | −0.009 ± 0.006      | −0.008 ± 0.002      | 2.00 ± 0.06              | 2.16       |
| `size16_static` | 5–9   | −0.010 ± 0.007 | −15.6 ± 7.7   | −1.94 ± 0.98      | −14.0 ± 8.1     | +3.2 ± 1.6 %  | −0.014 ± 0.004    | −0.006 ± 0.006      | −0.001 ± 0.001      | 2.11 ± 0.06              | 2.26       |
| `msv3_static`   | 5–9   | +0.016 ± 0.017 | +1.2 ± 7.8    | +0.34 ± 2.71      | +0.8 ± 8.3      | −3.9 ± 2.1 %  | −0.000 ± 0.005    | +0.010 ± 0.014      | +0.003 ± 0.001      | 2.59 ± 0.05              | 2.82       |
| `v3_motion`     | 5–9   | +0.001 ± 0.011 | +142.8 ± 25.5 | +14.37 ± 2.63     | +137.4 ± 25.1   | +46.4 ± 8.7 % | −0.079 ± 0.005    | −0.109 ± 0.016      | −0.029 ± 0.007      | 1.63 ± 0.19              | 2.54       |
| `msv3_motion`   | 5–9   | +0.000 ± 0.017 | +1.4 ± 14.0   | +0.32 ± 2.94      | −0.8 ± 13.3     | +2.0 ± 5.5 %  | −0.011 ± 0.011    | −0.006 ± 0.012      | +0.000 ± 0.002      | 2.54 ± 0.07              | 3.04       |
| gt110 `motion`  | 5     | −0.037         | +50           | +8.63             | +42             | +10.8 %       | −0.044            | −0.012              | −0.009              | 2.02                     | 2.91       |

- Events of 0.5 amplitude and more are detected within 0.006 of 1 × 1 on every static arm (−0.039 ± 0.008 on
  `v3_motion`). Event heights are kept: the summed height of events below 0.25 is 0.98–1.00 of 1 × 1 on every arm.
  The small-event losses are noise, not shrinkage.
- On `size16` 2 × 2 has fewer false cells than 1 × 1. cala looks for 10 px cells at 1 × 1 on all V4 sims (the
  preset), which is small for 16 px cells; nothing here separates that from binning.
- With motion the gain is smaller: 1.63 ± 0.19 on `v3_motion` (1.72 ± 0.08 against `b2reg`), against 2.0–2.1 on
  the static V4 arms and 2.6 on the V3. This note did not break the motion runs' time down by stage.
- **Slow-seed null** (`v3_static` seeds 5–6, slow seed 2 against 1): at 1 × 1 Δ false cells +2.0 ± 12.7, recall
  +0.012 ± 0.031; at 2 × 2 +1.5 ± 6.4 and +0.003 ± 0.009; noise and detection within ±0.01. The 2 × 2 effects are
  not slow-loop luck.

### 3.2 Where the trace noise comes from

| recording      | noise, oracle 1 × 1 → 2 × 2 | Δ detected 0.25–0.5, oracle | Δ median r, oracle | noise, plain matched filter on raw frames (seed 5) |
| -------------- | --------------------------- | --------------------------- | ------------------ | -------------------------------------------------- |
| `size6_static` | +47.8 ± 2.7 %               | −0.140 ± 0.018              | −0.054 ± 0.003     | +3.5 %                                             |
| `v3_static`    | +27.9 ± 4.4 %               | −0.025 ± 0.008              | −0.010 ± 0.003     | −1.8 %                                             |
| `msv3_static`  | −1.0 ± 1.3 %                | +0.004 ± 0.003              | +0.002 ± 0.000     | −1.6 %                                             |

- The oracle arms run cala's preprocessing, fast loop and Extract on the ground-truth footprints (binned like the
  video), so footprint estimation plays no part. They reproduce the full runs' noise rise.
- The matched filter: each detectable unit's ground-truth footprint, normalised, applied to the raw (unpreprocessed)
  frames, minus the footprint-weighted mean of a 2 px frame around its patch; first 3,000 frames; noise over
  amplitude as in the scoring (`fit y ≈ a c + b`, SD on quiet frames over a · amplitude). It is a cruder estimator
  than cala's: at 1 × 1 its noise over amplitude is about 0.10 against cala's 0.04. But it shows that the binned
  frames still hold each trace's information for this estimator: the loss appears only inside cala's processing, and only for cells
  below 7.9 binned px (`binning_checks.py mf`).
- With rounding to u8 at 2 × 2 the frame noise falls from 3.20 to 1.63 ADU and rounding adds 0.29 ADU rms
  (the exploration), about 1.5 %, too little to explain any of this.

### 3.3 Motion: flat field and registration

| arm against `v3_motion` 2 × 2 (seeds 5–9)           | Δ recall       | Δ false cells | noise        | registration error, µm (seed 5, y / x) |
| --------------------------------------------------- | -------------- | ------------- | ------------ | -------------------------------------- |
| 2 × 2 (reference)                                   | –              | –             | –            | 0.42 / 0.37                            |
| flat-field radius 2, high-pass σ 4 px (`b2ff`)      | −0.004 ± 0.003 | +18.0 ± 9.1   | −0.5 ± 2.0 % |                                        |
| flat field off (`b2ffoff`)                          | −0.005 ± 0.007 | +18.8 ± 10.4  | −1.8 ± 1.3 % |                                        |
| registration high-cut 0.75 px (`b2dog`)             | −0.001 ± 0.007 | +10.4 ± 13.5  | +0.9 ± 2.2 % | 0.41 / 0.36                            |
| high-cut 0.75 px and median prefilter off (`b2reg`) | −0.002 ± 0.011 | +0.2 ± 20.2   | +1.0 ± 1.3 % | 0.40 / 0.37                            |
| 1 × 1                                               | −0.001 ± 0.011 | −142.8 ± 25.5 | −32 %        | 0.33 / 0.31                            |

- Flat field off at 1 × 1 (seeds 5–6) changes nothing (Δ false cells +3.5 ± 31.8). On gt110 `motion_s5` (one seed)
  `b2ff` gives −8 and flat field off −16 against 2 × 2's +50 over 1 × 1: some of that case, not most.
- The online flat field estimates a gain map with sd 0.018 at 2 × 2 against 0.010 at 1 × 1 (gt110 `motion_s5`) on
  sims with no gain pattern, so at either binning the map is tissue leak, larger at 2 × 2. Removing it does not
  remove the false cells.
- Registration error (sd of cala's shift against the true shift, in µm at the sample) over seeds 5–9: 0.30–0.33 at
  1 × 1, 0.37–0.57 at 2 × 2.
- The extra false cells are of class `dup`, a second cell on a matched unit's footprint (seed 5: 174 of 196 at 2 × 2,
  43 of 59 at 1 × 1), and nearly all pass QC. Their traces follow the frame shift: the median R² of a trace on a
  quadratic of the shift is 0.10 for false cells and 0.02–0.03 for matched cells at 2 × 2, against 0.04 and 0.01 at
  1 × 1 (seeds 5–6). On the sub-pixel phase of the shift (interpolation blur) R² stays below 0.005
  (`binning_checks.py shift-r2`).

### 3.4 Workshop CA1 recording against Minian

All footprints binned to 300 px before matching (Hungarian match on whole-frame footprint r).

| run                 | cells     | pass QC | Minian units matched, r ≥ 0.5 | r ≥ 0.7 | median footprint r (≥ 0.5) | median trace r with Minian (≥ 0.5) |
| ------------------- | --------- | ------- | ----------------------------- | ------- | -------------------------- | ---------------------------------- |
| 1 × 1               | 767       | 666     | 567                           | 530     | 0.948                      | 0.807                              |
| 2 × 2               | 702       | 638     | 554                           | 502     | 0.916                      | 0.809                              |
| 1 × 1 against 2 × 2 | 767 / 702 | –       | 649                           | 634     | 0.956                      | 0.962 (trace r between the runs)   |

The 2 × 2 run was binned on read (`--bin 2`), which re-bins on every look-back and settle read, so its wall time
(1,091 s against 1,201 s) is not a speed measurement.

## 4. What is fixed in pixels

Inventory at 2 × 2 (`--dump-params` and the code). Everything derived from the cell diameter, the PSF or the motion
search in µm halves correctly; these do not:

| parameter                                         | value         | where                                     | effect tested here                                         |
| ------------------------------------------------- | ------------- | ----------------------------------------- | ---------------------------------------------------------- |
| flat-field largest binned shift `radius`          | 4 px          | `preprocess::flatfield::FlatFieldConfig`  | halved with `high-pass σ`: no gain, +18 false cells        |
| flat-field high-pass σ                            | 8 px          | same                                      | (with `radius`)                                            |
| flat-field dark margin                            | 20 px         | `flatfield::DARK_MARGIN`                  | no (unlit pixels only)                                     |
| registration band-pass high-cut `dog_sigma_small` | 1.5 px        | `motion::MotionConfig`                    | halved: no effect                                          |
| registration 3 × 3 median prefilter               | 3 px          | same                                      | off (with the high-cut halved): no effect                  |
| registration sub-pixel step (`upsample` 10)       | 0.1 px        | same                                      | no (0.33 µm at 2 × 2, quantisation sd 0.1 µm)              |
| slow-loop tile                                    | 64 px         | params `slow_loop.tile_px`                | halved in the main arm (the exploration: 64 px costs time) |
| slow-loop margin floor                            | 24 px         | `params::resolve`, `max(24, ⌈2.4 d⌉)`     | halved in the main arm                                     |
| refinement-disk growth                            | 2 px          | `discover::scales::REFINE_DISK_GROWTH_PX` | no flag                                                    |
| blur floor of the slow loop's filters             | 0.6 px        | `discover::scales::MIN_BLUR_SIGMA_PX`     | no flag; the 0.5 px smoothing σ is clamped to 0.6 at 2 × 2 |
| Discover's coarse grid                            | 2× downsample | `discover` (a 5 px cell is 2.5 coarse px) | no flag                                                    |
| QC residual-map block                             | 8 px          | `qc::QcConfig::block_px`                  | no (display only)                                          |
| engine floor of the footprint diameter            | 4 px          | `scales.cell_diameter_px` range           | `size6` at 2 × 2 would need 3 px                           |

- QC's pass rule (peak SNR ≥ 5, pair r ≥ 0.8) and the settle thresholds are in noise units or correlations, not
  pixels, and need no rescaling. Visits and the work budget scale with pixels by design (more visits per budget on a
  smaller frame, as the exploration saw in the Final settle).
- **Recommendation.** The flat-field radius and high-pass σ and the registration's high-cut and median are lengths in
  tissue (or, for the flat field's radius, a range of motion in tissue) written as pixel counts. By the rule that
  parameters mean what they say they belong in µm, like the motion search and the flatten σ already are. This note
  found no quality reason to rush it: at 2 × 2 neither changes the result.
- **Where to look for the noise loss.** The oracle arms (section 3.2) run no slow loop, so the slow loop's px-fixed
  items (refinement-disk growth, its blur floor, Discover's coarse grid) cannot cause the noise rise they reproduce.
  What remains is the preprocessing (flattening, hot-pixel and line filters, the background floor), the ring
  background and the trace solve. An oracle run per stage, at 1 × 1 and 2 × 2 on `v3_static`, is the next
  measurement. The extra motion false cells on V4 pixels are a separate, still unexplained cost.

## Reproduce

```bash
source ~/Projects/cala-data/sims.env
# qc_eval from this branch: cargo build --release --example qc_eval (crates/cala), copied to $OUT/bin/qc_eval-eval2
S=tools/cala-eval/spatial_binning.sh
$S prep v3_static_s5 ... size6_static_s5 ... size16_static_s5 ... msv3_static_s5 ... msv3_motion_s5 ... v3_motion_s5 ... motion_s5
$S run v3_static_s5:b1 v3_static_s5:b2 ...  # variants: b1 b2 b2ff b2ffoff b1ffoff b2dog b2reg o1 o2 b1s2 b2s2
$S run workshop:b1 workshop:b2
$S score
$MINISIM_PY tools/cala-eval/binning_score.py paired $OUT/score --pair b1:b2 --pair b2:b2ff --pair o1:o2 ...
$MINISIM_PY tools/cala-eval/binning_score.py workshop --minian <minian_out> --run b1=$OUT/runs/workshop_b1 --run b2=...
$MINISIM_PY tools/cala-eval/binning_checks.py mf $OUT/sims/v3_static_s5_b1 $OUT/sims/v3_static_s5_b2
$MINISIM_PY tools/cala-eval/binning_checks.py shift-r2 $OUT/runs/v3_motion_s5_b1 $OUT/runs/v3_motion_s5_b2
```

Runs, scores and the queue scripts: `~/Projects/cala-data/runs/spatial-binning/` (lab Mac). The binned videos were
deleted after scoring; `prep` rebuilds them.
