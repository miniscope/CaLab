# Motion search in µm (30 Nov 2026)

Question: `motion.max_shift_px` (15) and `motion.nonrigid.max_patch_shift_px` (3) are tissue lengths in px. Written in
µm (`max_shift_um` 24, `max_patch_shift_um` 4.8, which equal the old values at the V4's 1.6 µm/px), do the V4
results stay as they were, and what does a coarser or finer pixel change?

Answer: **on 1.6 µm/px frames nothing changes (byte-identical). On 1.0 µm/px frames (V3 optics) the search grows from
15 to 24 px and the quality change is within noise.**

## Setup

`qc_eval`, the app arm (settings of `2026-11-29-background-lengths.md`: fixed visit rate 0.25, batch 8, look-back 2,
`--csettle 0.667`, `--settle-batch 16`), slow seed 1, `--motion` (and `--motion nonrigid`), 4,800 frames on sims, 6,000
on the sessions sim, 2,000 on the demo. Base is `f6ee6b6b`, the branch is this change. Scripts and outputs:
`~/Projects/cala-data/runs/um-part5/` (`scripts/gate.sh`, `score.py`, `compare.sh`).

## 1. Identity at 1.6 µm/px

Six runs at V4 pixels, with no optics given (so the assumed V4 applies): `v3_motion` seeds 5 and 6 and seed 5
non-rigid, `gt110` `motion` seeds 5 and 6, and the sessions sim (`motion_s5_off10`, 4,800 + 1,200 frames): every output file is byte-identical to base after
removing wall-time fields (`compare.sh`; 18 to 20 files per run). The engine receives 15 px and 3 px as before.

## 2. V3 optics (1.0 µm/px), `msv3_motion` seeds 5 to 9

Optics `sensor_pixel_um 6`, `magnification 6`: the search is 24 px (was 15) and the patch search 4.8 px (was 3).
The true shifts reach 9.6 to 10.8 px, inside both windows. GT precision and recall at the end of the run:

| seed | cells base / branch | precision base | precision branch |  delta | recall base | recall branch |  delta | max true shift (px) |
| ---: | ------------------: | -------------: | ---------------: | -----: | ----------: | ------------: | -----: | ------------------: |
|    5 |           320 / 322 |         0.8094 |           0.7919 | -0.018 |      0.9088 |        0.8947 | -0.014 |                9.61 |
|    6 |           326 / 320 |         0.8528 |           0.8656 | +0.013 |      0.9175 |        0.9142 | -0.003 |               10.82 |
|    7 |           332 / 337 |         0.7801 |           0.7685 | -0.012 |      0.9056 |        0.9056 |  0.000 |               10.69 |
|    8 |           308 / 312 |         0.8636 |           0.8590 | -0.005 |      0.8837 |        0.8904 | +0.007 |               10.67 |
|    9 |           345 / 343 |         0.7710 |           0.7784 | +0.007 |      0.9017 |        0.9051 | +0.003 |                9.91 |
| mean |                     |                |                  | -0.003 |             |               | -0.002 |                     |

Paired mean delta with a 95 % t interval (n = 5): precision **-0.003 [-0.019, +0.013]**, recall **-0.002 [-0.011,
+0.009]**. Both intervals contain zero. The largest rigid shift cala measures is identical per seed (8.97 to 10.11
px) and the registration robust sd differs by at most 0.0005 px (0.30 to 0.34 px).

Non-rigid, seed 5: precision 0.9014 to 0.8815 (-0.020), recall 0.8982 to 0.8877 (-0.011), cells 284 to 287, same
registration sd. One seed, so no interval; it is in line with the rigid table.

## 3. Minian demo (V3 optics, 6 fps, 2,000 frames)

202 to 205 cells; largest rigid shift 4.68 px on both arms. No ground truth.

## 4. Left for the PI: the PSF sigma

`scales.psf_sigma_px` stays in px. A PSF sigma in µm would follow the pixel size like the other lengths, but it is a
property of the optics and the sampling rather than of the tissue, so its unit and default need a decision. Migration converts only the two motion keys; `psf_sigma_px` is untouched.
