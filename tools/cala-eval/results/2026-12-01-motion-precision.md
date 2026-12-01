# Motion precision on generic_1p at FOV threshold 0.01 (1 Dec 2026)

Question: after #679, cala's rigid registration still wanders on the static minisim `generic_1p` recording at
`preprocess.fov.rel_threshold` 0.01 (arm g: shift sd 13 px, max 34 px, 6 of 8 units matched). #679 suggested an
estimate that uses the uncertainty of the peak's position. Does one fix arm g without touching recordings that move?

Answer: **no, and the reason is not noise. In arm g the registration locks onto cell activity: a frame whose active
cell resembles a neighbouring cell of the template registers onto that neighbour. The largest wrong-shift cluster,
near (20, −28) px, matches the offset between GT units 7 and 2, (16.8, −27.8) px. Those peaks are strong and well
located, so no test of how precisely a peak is located can reject them. Four position-uncertainty rules were
measured. None meets the gate, and the one that is a strict no-op on real motion makes arm g worse. No code change is
proposed. The static-fraction weights (`MotionConfig::variance_weighting`) remove the cluster and recover 7 of 8
units, but #274 measured them worse on real data, so they stay off.**

Base is main at `f22499c8` (#679). Runs, scripts, binaries and the spread-rule patch:
`~/Projects/cala-data/runs/motion-precision/` (`grun.sh`, `gall.sh`, `diagrun.sh`, `diagreal.sh`, `spread-rule.patch`,
`diag/`). Scoring: `~/Projects/cala-data/runs/motion-static/gscore.py`.

## Geometry of arm g

The note of #679 inferred a 160 px region and a 40 px search. In the diagnostic runs the crop offset stayed 0 on every
frame, and the confidence region reached 172 px from the peak, more than a 40 px search allows. The largest shift
resolves to 64 px (24 µm at 0.375 µm/px), which fits a region of about the whole 256 px frame. This is inferred from
the diagnostics; the geometry was still not printed.

## 1. Measures of position uncertainty

Per-frame statistics of the first registration, from a diagnostic build (`diag.patch`, not committed). The **spread**
is the radius of the confidence region of the peak: the largest distance from the integer peak of a searched lag
whose correlation is not significantly lower than the peak's. The test is at z 6 (Bonferroni over the lags at 1e-6),
with the noise of two lags correlated like the template's autocorrelation. The **curvature sd** is the parabolic
position sd from the surface's curvature at the peak and the same noise model. Largest shift: 15 px everywhere except
g (64 px).

| recording                       | µm per px |  frames | peak z, median | curvature sd, px | spread, px: median / max |
| ------------------------------- | --------: | ------: | -------------: | ---------------: | -----------------------: |
| motion_s5 (sim, 1,500 frames)   |      1.60 |   1,500 |             68 |     0.08 to 0.17 |                  1 / 3.0 |
| workshop (real)                 |      1.60 |   3,000 |             53 |                - |              1.41 / 3.61 |
| Samara `14_30_33` (real)        |      1.60 |   3,000 |            185 |                - |              1.00 / 1.41 |
| `motion_small` fixture (128 px) |      1.66 |     180 |              - |                - |      3.2 / 13.9 (radius) |
| generic_1p g, warm-up passes    |     0.375 | 2 × 200 |           10.8 |       0.70 (med) |                 44 / 118 |
| generic_1p g, after the warm-up |     0.375 |   1,500 |            7.4 |       1.89 (med) |                 96 / 173 |

- In the warm-up passes each frame is part of the template it registers onto, so those rows flatter the estimate.
- **The curvature sd under-predicts the error on g about sevenfold.** After the warm-up its median is 1.89 px while
  the peak position has an sd of 13.6 px. It also does not separate g from real motion in µm: g's 5th percentile is
  0.62 px (0.23 µm), and motion_s5's largest is 0.17 px (0.27 µm).
- **The spread separates nothing in µm or in cell diameters.** The fixture needs a threshold of at least 15 px (25
  µm at 1.66 µm/px): `cargo test --test motion` fails at 6.25, 8, 10 and 12.5 px, where rigid RMSE goes from 0.28 to
  0.34–0.54 px. g's correctly located frames already have spreads of 12 to 31 px (5th percentile to median, 4.7 to
  12 µm). The area-equivalent radius of the confidence region behaves the same (fixture largest 11.1 px; tests fail
  at 8 px and below).
- **"Significantly different from the held shift"** creates a dead zone on real motion. On motion_s5, frames whose
  peak lag is 1 px from the held lag have a median z of 2.8 for the difference, against a critical z of about 6.

## 2. Variants on arm g

Each row is a full 6,000-frame run of the app arm (`grun.sh`, slow seed 0). The columns are those of #679's table:
`matched` counts final footprints with r ≥ 0.7, and P / R / fp r are from the last checkpoint.

| variant                                                   | cells | matched | ckpt P / R / fp r   | shift sd (px) | shift max (px) | held |
| --------------------------------------------------------- | ----: | ------: | ------------------- | ------------: | -------------: | ---: |
| main                                                      |    33 |       6 | .182 / .750 / .531  |         12.96 |          34.05 | 45 % |
| spread > largest shift held (scale-free, no new setting)  |    32 |       6 | .188 / .750 / .386  |         17.54 |          32.96 | 82 % |
| + held if the jump is not significant and leaves the lobe |    34 |       5 | .147 / .625 / .502  |         17.53 |          32.87 |    - |
| main, frozen template (`template_tau_s` 0)                |    27 |       5 | .179 / .625 / .563  |         11.39 |          33.46 |    - |
| spread rule, frozen template                              |    33 |       6 | .219 / .875 / .581  |         11.92 |          31.07 |    - |
| spread rule + static-fraction weights                     |    30 |       7 | .233 / .875 / .908  |          4.50 |          21.25 |    - |
| no motion (`generic1p/results.tsv`, reference)            |    23 |       8 | .348 / 1.000 / .951 |             - |              - |    - |

- **The spread rule holds 82 % of frames, but the frames it accepts are the wrong ones.** It makes g worse: sd
  12.96 to 17.54 px, checkpoint footprint r .531 to .386. A held frame keeps the previous shift, so each wrongly
  accepted shift lasts longer. On the other arms it holds every frame of a, b and d at exactly 0. Arm d had one
  chance peak that persisted (sd 1.96, max 4.39 px); now d has 8 cells, 1 matched, P / R / fp r .125 / .250 / .936,
  the same as arm b. It holds no frame of the fixture (RMSE 0.280 px, as main), whose largest spread is 13.9 px
  against a 15 px search. The seeds and real recordings were not run with it.
- **The jump test does not fire on g.** The wrong peaks are significantly better than the held shift under the noise
  model. This is not independent evidence: the same model passes about 3 % of static frames at z 6.
- **Freezing the template does not stop the wander.** On this arm, as on #679's 60 px region, the template chasing
  itself is ruled out.

## 3. Cause: cell activity

The wrong shifts are not spread at random. On main, 916 of 6,000 frames lie within 8 px of (20, −28) px, and 1,920
lie there with the spread rule. GT units 7 and 2 are (16.8, −27.8) px apart, and units 2 and 5 and units 0 and 6 are
also close pairs (31 and 42 px). In a recording whose only structure in the pass-band is 8 large blurred cells, a
frame in which one cell is active correlates best where the template's neighbouring cell sits. Those peaks are high
and narrow, so any test of how precisely a peak is located accepts them. The timing against the GT traces was not
checked, so this is consistent with the data, not proven. The clusters within ±8 px of zero match no cell pair.

The static-fraction weights (`variance_weighting`: each pixel weighted by `T² / (T² + var_t)`, so active pixels pull
less) remove the cluster completely: 0 frames near (20, −28), and 2,868 of 6,000 frames within 3 px of zero against
735 on main. The arm then recovers 7 of 8 units with checkpoint R .875 and footprint r .908. #274 left the weights off
after measuring them worse on the motion presets and on real data (agreement with the reference registration 0.095
to 0.138 px), so they are not proposed here.

## Open

- Arm g's wander is activity-driven aliasing between similar neighbouring cells. A fix belongs to what the
  registration image contains, not to the hold rule: activity-robust weights that do not cost real data (the online
  static-fraction weights did, in #274), or a template of the static content only.
- The spread rule fixes arm d's persisting chance peak and is a no-op on every recording with motion measured here.
  It is not proposed while it makes arm g worse; `spread-rule.patch` keeps it.
- The geometry of arm g (region and search) is still inferred and not printed.
