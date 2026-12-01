# Motion correction on a recording with nothing to register (1 Dec 2026)

Question: on a minisim `generic_1p` recording with no motion, cala's rigid registration reports shifts with sd 12 px and
peaks of ±33 px (±82 px with `preprocess.fov.rel_threshold` 0.01), beyond the resolved largest shift. Why, and what
makes it hold still without an off switch?

Answer: **two faults. (1) The search was centred on the previous frame's shift, so shifts reached 2 × largest shift + 2
px: fixed, every shift is now within the largest shift. (2) The estimator took the largest correlation value whatever
its height, and on this recording that is the largest of about a thousand noise lags: a peak now counts only when
noise would rarely reach it (`motion.false_peak_chance`, default 1e-6); otherwise the frame keeps the previous shift.
At the default FOV threshold the shifts are exactly 0. At FOV threshold 0.01 the wander is NOT fixed (sd 13 px, now
within the 40 px bound): see "Open". Shifts on the motion sims and on the Minian demo recording are byte-identical to
base.**

Base is `95be64c2`; the branch is `fix/cala-motion-static`. Runs, scripts and probes:
`~/Projects/cala-data/runs/motion-static/` (`grun.sh`, `gall.sh`, `gscore.py`, `arms.sh`, `mscore.py`, `demo.sh`).

## The recording

256 × 256 px, 6,000 frames at 20 fps, 0.375 µm/px, 8 cells of about 53 px (blur sigma 20 to 25 px), mean 9 counts with
a temporal sd of 4 per pixel, a bright corner glow, no motion. `qc_eval sim --motion` with the app arm of
`~/Projects/cala-data/runs/generic1p/run.sh`.

- FOV threshold 0.15: the lit square is 60 px, so the search is 15 px (a quarter of the region; the params resolve
  64 px) and the band-pass is 1.5 to 3.75 px (the low cut is capped at the region side / 16).
- FOV threshold 0.01: the region is about 160 px and the search 40 px. This is inferred from the ±82 px peaks
  (2 × 40 + 2); the geometry was not printed.

## 1. Shifts beyond the largest shift

`Engine::register` cut the crop at the previous frame's rounded shift and searched ±`max_shift` around it; `cut` clamped
the crop offset to the filtering margin (`max_shift + 2`). The largest reachable shift was therefore
2 × `max_shift` + 2 px: 32 + sub-pixel for 15 px (seen ±33), 18 for 8 px (seen ±19), 82 for 40 px (seen ±82). The
µm to px conversion and the pyramid are not involved. The search is now the lags that keep the recorded shift (crop
offset + lag + template drift) within ±`max_shift`. Test: `shifts_stay_within_max_shift`.

## 2. Why the shift wanders

`motion_eval real` on the recording, front half and FOV mask as the app (`MOTION_FRONT=1`), 2,000 frames:

| template                  | region  | shift RMS, dy / dx (px) | median peak NCC |
| ------------------------- | ------- | ----------------------: | --------------: |
| default (running, pinned) | 60 × 60 |           11.96 / 11.53 |            0.22 |
| frozen (warm-up only)     | 60 × 60 |           11.81 / 11.75 |            0.21 |

A frozen template wanders as much, so the template chasing itself is ruled out, and so is a moving mask edge (the
region and the mask are fixed). In the 1.5 to 3.75 px band of a 60 px region there is no structure common to two
frames: the correlation at zero shift is 0.03, and the peak is the largest of 961 noise lags (NCC 0.2), re-centred on
itself every frame. The existing low-quality flag is relative to the recording's own running peak quality, so a
recording that is all noise never trips it.

Rule added: the peak's height above the mean of the correlation surface, in sd of the surface after removing the
best-fitting multiple of the template's autocorrelation centred on the peak, is a z score; the number of searched lags
times the Gaussian tail of that z (bounded by Mills' ratio) bounds the probability that noise alone gives such a peak.
Above `motion.false_peak_chance` the frame keeps the previous shift, is flagged held, and is not folded into the
template. The rule also runs in the warm-up passes.

Python probes of the statistic on 500 to 1,200 frames: a reimplementation on the raw frames (no front half, regions
placed by hand), so the numbers are indicative. z of the peak; the critical z is about 6.0 for 961 lags. On the
generic_1p rows there is no motion, and "spread" is the sd of the peak position:

| recording, region           | lags | peak within 1 px of truth | z min | z median | z max |
| --------------------------- | ---: | ------------------------: | ----: | -------: | ----: |
| generic_1p, 60 px           |  961 |               spread 8 px |   2.1 |      3.2 |   5.3 |
| generic_1p, 120 px          | 3721 |              spread 10 px |   3.9 |      6.6 |  13.8 |
| generic_1p, 160 px          | 6561 |              spread 10 px |   2.9 |      5.6 |  25.6 |
| motion_s5, 384 px (default) |  961 |                     0.997 |  47.0 |     58.7 |  83.7 |
| motion_s5, 128 px crop      |  961 |                     0.957 |  14.7 |     23.2 |  70.6 |
| motion_s5, 60 px crop       |  961 |                     0.817 |  11.7 |     21.8 |  32.7 |

## 3. generic_1p before and after

`cells`, `matched` (final footprints with r ≥ 0.7 against a GT unit) and their footprint r, the last checkpoint's
precision / recall / footprint r, and the rigid shift over 6,000 frames. Base reproduces
`~/Projects/cala-data/runs/generic1p/results.tsv`. The no-motion rows are that table's (motion off, for reference).

| run                             | arm       | cells | matched | matched footprint r             | ckpt P / R / fp r   | shift sd (px) | shift max (px) | flat-field updates |
| ------------------------------- | --------- | ----: | ------: | ------------------------------- | ------------------- | ------------: | -------------: | -----------------: |
| a default, FOV 0.15             | base      |     0 |       0 | -                               | 0 / 0 / -           |         12.33 |          33.07 |                  0 |
|                                 | branch    |     1 |       1 | .78                             | 0 / 0 / -           |          0.00 |           0.00 |                  0 |
|                                 | no motion |     0 |       0 | -                               | 0 / 0 / -           |             - |              - |                  - |
| b cell size, FOV 0.15           | base      |    15 |       1 | .77                             | .067 / .250 / .191  |         12.49 |          33.31 |                  0 |
|                                 | branch    |     8 |       1 | .70                             | .125 / .250 / .936  |          0.00 |           0.00 |                  0 |
|                                 | no motion |     7 |       1 | .72                             | 0 / 0 / -           |             - |              - |                  - |
| d cell size, largest shift 3 µm | base      |    10 |       0 | -                               | .200 / .500 / .523  |          7.94 |          19.34 |                  0 |
|                                 | branch    |     6 |       1 | .72                             | 0 / 0 / -           |          1.96 |           4.39 |                  1 |
| g cell size, FOV 0.01           | base      |    32 |       7 | .94 .85 .81 .94 .73 .92 .80     | .188 / .750 / .295  |         15.97 |          82.00 |                  0 |
|                                 | branch    |    33 |       6 | .94 .80 .80 .89 .76 .79         | .182 / .750 / .531  |         12.96 |          34.05 |                  0 |
|                                 | no motion |    23 |       8 | .88 .95 .88 .93 .91 .95 .89 .90 | .348 / 1.000 / .951 |             - |              - |                  - |

- a, b: every frame is held; the shift is exactly 0 on all 6,000 frames.
- d: one frame of 6,000 (frame 1650) passes as a peak, 4.4 px away, and the shift then stays there: a held frame
  keeps the previous shift, so one accepted chance peak persists until the next accepted peak.
- g: not fixed. See "Open".

## 4. Flat field

"0 updates" has its own reason, and it is by design. The online flat field needs frames at 2 or more distinct shift
bins with at least 25 new frames each (`flat_field_updates.tsv`: "skipped: too little motion: 0 shift bins with >= 25
new frames, need 2"). On base the noise shifts scatter the frames over a ±33 px range, so no bin fills. With the fix a
static recording fills one bin, and the sensor pattern cannot be separated from the tissue without motion, so it still
does not update. In run d the one false 4.4 px step gave it a second bin and one update, which is wrong and follows
from the false step.

## 5. Recordings with motion

`run_arms.py`, `motion` arm, seeds 5 to 9, 4,800 frames, slow seed 1, the app arm's Discover flags (fixed visit rate,
batch 8, look-back 2, `--csettle 0.667`; without `run.sh`'s window settle and factors flags). On every seed
`motion.tsv` and `final.tsv` are byte-identical between base and branch, so every paired difference is exactly 0 and
there is no interval to report (`summarize.py`: P2 0.960, R2 0.529, P8x 0.957, 471.2 cells, footprint r 0.980, trace r
0.965 on both). The hold rule never fires on these recordings.

| sim       | shift RMSE vs `shifts.npy`, base (px) | branch (px) | largest shift (px) | frames whose shift differs |
| --------- | ------------------------------------: | ----------: | -----------------: | -------------------------: |
| motion_s5 |                                0.3031 |      0.3031 |               5.58 |                          0 |
| motion_s6 |                                0.3296 |      0.3296 |               5.87 |                          0 |
| motion_s7 |                                0.3200 |      0.3200 |               5.60 |                          0 |
| motion_s8 |                                0.3454 |      0.3454 |               5.30 |                          0 |
| motion_s9 |                                0.3408 |      0.3408 |               7.92 |                          0 |

The RMSE is the rigid record against the sim's rigid content motion after removing the mean offset (`mscore.py`); the
sims also move non-rigidly, which the rigid record does not follow. Wall time per run: 156 to 185 s on base, 156 to 176
s on the branch (the rule adds one inverse FFT per template refresh and one pass over the surface per frame).

Minian demo recording (V3 optics, 6 fps, 2,000 frames, app arm, slow seed 1): 212 cells on both, largest shift 4.68 px
on both, `motion.tsv` identical on all 2,000 frames.

## 6. Real recordings

`qc_eval real --motion` on main (`7841b1e4`) and on the branch after its rebase, the app arm's Discover flags (as
`demo.sh`: fixed visit rate, batch 8, look-back 2, `--csettle 0.667`, settle batch 16), whole recording, slow seed 1.
Both builds write `motion_flags.tsv` (each frame's record flags). Largest shift resolves to 15 px on both
recordings. Runs and `score.py`: `~/Projects/cala-data/runs/motion-static/real679/`.

| recording                     | frames | held (branch) | flagged, main / branch | shift difference, max / RMS (px) | largest shift, main (px) | cells, main / branch | last checkpoint: explained, residual, SNR median, pass share |
| ----------------------------- | -----: | ------------: | ---------------------: | -------------------------------: | -----------------------: | -------------------: | ------------------------------------------------------------ |
| workshop, `--fps 20`          | 23,711 |             0 |                  0 / 0 |                        0.0 / 0.0 |                     5.08 |            833 / 833 | .866, 1.714, 11.2, .85 on both                               |
| Samara `14_30_33`, `--fps 30` | 17,874 |             0 |                  0 / 0 |                        0.0 / 0.0 |                     4.25 |            338 / 338 | .717, 0.665, 9.2, .76 on both                                |
| Minian demo, V3, `--fps 6`    |  2,000 |             0 |                  2 / 2 |                        0.0 / 0.0 |                     4.68 |            212 / 212 | .395, 4.920, 7.3, .65 on both                                |

`motion.tsv` and `final.tsv` are byte-identical between main and the branch on all three. No frame is held, so there
is nothing to localise; main never comes near the 15 px bound, so the bounded search does not bind either. Peak
RSS 1.2 to 1.65 GB per run.

Positive control for the flags file: run a of `generic_1p` (FOV threshold 0.15) with the rebased build. The shift is
exactly 0 on all 6,000 frames. `motion_flags.tsv` has 5,959 frames with flag 4 (held only) and 41 with 22 (held,
anomalous, brightness outlier), so the app's History reads 100 % held and 0.7 % flagged.

## Open

- **FOV threshold 0.01 (region about 160 px, inferred) still wanders**, sd 13 px, within the 40 px search. There the frames do
  contain the template (blurred cells give a broad correlation lobe, tens of px wide), so the peak is a real one, but
  its position inside the lobe is set by noise. The rule tests whether a peak exists, not how well it is located. A
  variant that takes the sd over the whole surface (lobe included) held every frame of all four runs (shift exactly 0;
  g: 20 cells, 7 matched, footprint r .86 to .96, checkpoint P / R / fp r .350 / .875 / .976), but it cannot pass a
  small region even with a perfect match (z 4.2 to 5.1 on a 60 px crop of motion_s5, 6.2 to 7.4 on 128 px), and it
  failed three motion fixture tests, so it is not in this PR. Follow-up (`2026-12-01-motion-precision.md`): position
  uncertainty does not fix it either; the wander is consistent with registration onto neighbouring cells when one is
  active, whose peaks are strong and well located.
- A held frame keeps the previous shift, so a single accepted chance peak persists (run d). The Gaussian tail is
  optimistic for this recording: one acceptance in 6,000 frames at a nominal 1e-6 per frame.
- A frame that is part of the warm-up template does register onto it (its own noise is in the template), at zero
  shift to within a pixel.
- The effective search is a quarter of the registration region (15 px here for a resolved 64 px) and nothing reports
  it.
