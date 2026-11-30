# Point-spread σ per microscope, in µm (30 Nov 2026)

Question: `scales.psf_sigma_px` was a fixed 1.5 px on every microscope. Written as a length at the sample and set
by each microscope preset, what σ does each preset get, does the V4 stay as it was, and what changes on a V3?

Answer: **V4 2.4 µm (exactly the old 1.5 px at 1.6 µm/px; byte-identical). V3 2.5 µm, an estimate from the optics
with an uncertainty of about ±0.8 µm; on a V3 the σ goes from 1.5 to 2.5 px and the change in quality is within
noise on the sims.** The real V3 recording (Minian demo) gives no evidence that its blur in µm differs from the V4's.

## 1. The σ from the optics

The σ is the effective blur of a cell's light at the sample, as a Gaussian: what the support tracer smooths at.
Treated as independent terms added in quadrature:

| term                                  | Miniscope V4                                   | Miniscope V3                                             |
| ------------------------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| diffraction, `0.21 λ / NA`, λ 0.52 µm | NA ≈ 0.89 (docs, from a 2.7 mm aperture): 0.12 | GRIN objective (1.8 mm, NA ≈ 0.5): 0.2; NA 0.3: 0.36     |
| one frame pixel, `p / √12`            | 1.6 µm: 0.46                                   | 1.0 µm: 0.29                                             |
| lens aberrations (field, chromatic)   | doublet objective: ≈ 0.5 (assumed)             | GRIN objective, worse off axis: ≈ 1.0 (0.5–1.5, assumed) |
| tissue: scattering and defocus        | ≈ 2.3 (what is left of the measured 2.4)       | the same preparation: ≈ 2.3                              |
| **total**                             | **2.4** (anchor, measured)                     | **√(2.3² + 0.2² + 0.29² + 1.0²) ≈ 2.5**                  |

- The V4 anchor is measured: cala's footprints of the workshop V4 recording have an edge σ of 1.4–1.6 px after
  removing cala's smoothing (`2026-11-12-sim-v3-scales.md`), 2.3–2.6 µm at 1.6 µm/px; 1.5 px is the value cala was
  tuned at. So V4 = 2.4 µm.
- Diffraction and the pixel are small against the tissue term at any plausible NA: the σ is mostly a property of
  1-photon imaging in tissue (scatter of the emission, out-of-focus light of cells within the depth of field), not of
  the lens. The NA values are rough (the V4 docs compute theirs from the working distance and the aperture; the V3
  has no published resolution), and they barely matter.
- No public measurement of either microscope's PSF was found. The V3's GRIN objective term is a guess.
- Uncertainty: the tissue term varies with depth, the GRIN relay or window and the preparation by perhaps ±30 %, and
  the aberration term is unknown within 0.5–1.5 µm: V3 1.7–3.3 µm. The central value is 2.5.

## 2. Sanity check on data (read-only, existing and new cala outputs)

`fp_scales.py` (S2.4 P1) on cala's published footprints, cala's smoothing (1.6 µm) removed in quadrature; medians
over cells, converted to µm with each recording's pixel. The P1 population "bound" swings between near-identical runs
(2.25 vs 1.22 px on the demo) and is not used.

| recording, run                                        | µm/px | grad-edge σ median |   ring σ median |
| ----------------------------------------------------- | ----: | -----------------: | --------------: |
| workshop V4 (`visit-rate-maxfps/ws_on_s1`)            |   1.6 |    1.98 px, 3.2 µm | 2.78 px, 4.4 µm |
| workshop V4 (`tile-visits/ws/app_s1`)                 |   1.6 |    1.65 px, 2.6 µm | 2.57 px, 4.1 µm |
| Minian demo V3, σ 1.5 px (this note's `px15` arm)     |   1.0 |    2.01 px, 2.0 µm | 4.61 px, 4.6 µm |
| Minian demo V3, σ 2.5 px (`preset` arm)               |   1.0 |    2.42 px, 2.4 µm | 4.79 px, 4.8 µm |
| `msv3_motion_s5` sim, σ 1.5 / 2.5 px (GT edge 2.3 px) |   1.0 |     2.09 / 2.11 px |  2.65 / 2.63 px |

- In µm the V3 demo's footprint edges are as sharp as, or sharper than, the V4 recording's: no sign that the V3 blurs
  more. The statistic is not free of the σ used to trace them on the demo (2.0 → 2.4 µm between arms); on the sim it
  is (2.09 → 2.11 px).
- The `msv3` sims were made with the V4 sims' blur in µm (`2026-11-28-cell-size-v3.md`: GT edge 2.3 px at 1.0 µm/px),
  so they favour σ ≈ 2.3–2.4 µm by construction. The demo is the only independent V3 evidence.
- The data place the V3 at about the V4's 2.4 µm; the optics estimate is 2.5. They agree within the uncertainty, and
  2.5 is the preset.

## 3. Setup

`qc_eval` built from this branch (`59921ab7`), the app arm of `2026-11-30-motion-search-um.md` (fixed visit rate 0.25,
batch 8, look-back 2, `--csettle 0.667`, `--settle-batch 16`), slow seed 1, `--motion`, 4,800 frames on sims, 6,000 on
the sessions sim, 2,000 on the demo (`--fps 6`). Arms on V3 optics (`sensor_pixel_um` 6, `magnification` 6,
`sensor_width_px` 752): `px15` adds `scales.psf_sigma_px` 1.5 (the old value, now a pixel override); `preset` adds
`scales.psf_sigma_um` 2.5 (`--dump-params` gives the same fingerprint and engine view as `--scope miniscope-v3`).
Scripts and outputs: `~/Projects/cala-data/runs/psf-per-microscope/` (`scripts/gate.sh`, `score.py`, `compare.sh`).

## 4. Identity

Every output file byte-identical after removing wall-time fields (`compare.sh`):

- V4 pixels with no optics (σ `scaled`: 2.4 µm at the assumed 1.6 µm/px = 1.5 px): `v3_motion` s5 and s6, `gt110`
  `motion` s5 and the sessions sim, against #646's outputs of the same runs.
- The V4 preset (`--scope miniscope-v4`, 600 px frames, binning 1) on `v3_motion` s5, against #646's binary.
- The `px15` arm (all five `msv3_motion` seeds and the demo) against #646's V3 outputs: a σ set in pixels reproduces
  the runs made before the σ was in µm.

Not identical by design, and not measured here:

- A V4 at 2 × 2 subsampling (3.2 µm/px) gets 0.75 px instead of 1.5 px.
- Optics without a σ (hand-set optics, or a config or project default saved from the V3 preset before the preset
  carried a σ) resolve as `scaled`: the V4's 2.4 µm through those optics, 2.4 px on a V3 rather than the preset's 2.5,
  until the preset is picked again.
- An earlier note's V3-optics arm (an optics-only params file, e.g. #646's `v3.json`) needs `--psf-sigma 1.5` to
  reproduce; the `px15` identity above shows that it then does.

## 5. V3 optics, `msv3_motion` seeds 5–9: σ 1.5 px against the preset's 2.5 µm (2.5 px)

| seed | cells px15 / preset | precision px15 | preset |      Δ | recall px15 | preset |      Δ | footprint r px15 | preset |
| ---: | ------------------: | -------------: | -----: | -----: | ----------: | -----: | -----: | ---------------: | -----: |
|    5 |           322 / 318 |         0.7919 | 0.8082 | +0.016 |      0.8947 | 0.9018 | +0.007 |           0.9899 | 0.9897 |
|    6 |           320 / 321 |         0.8656 | 0.8598 | -0.006 |      0.9142 | 0.9109 | -0.003 |           0.9925 | 0.9919 |
|    7 |           337 / 331 |         0.7685 | 0.7885 | +0.020 |      0.9056 | 0.9126 | +0.007 |           0.9909 | 0.9907 |
|    8 |           312 / 313 |         0.8590 | 0.8594 | +0.000 |      0.8904 | 0.8937 | +0.003 |           0.9914 | 0.9914 |
|    9 |           343 / 339 |         0.7784 | 0.7847 | +0.006 |      0.9051 | 0.9017 | -0.003 |           0.9909 | 0.9911 |

Paired mean Δ (preset − px15) with a 95 % t interval, n = 5: precision **+0.007 [-0.006, +0.021]**, recall
**+0.002 [-0.004, +0.009]**, median matched footprint r **-0.0002 [-0.0006, +0.0002]**, cells **-2.4 [-6.4, +1.6]**.
Every interval contains zero.

## 6. Minian demo (V3 optics, 6 fps, 2,000 frames)

| slow seed | cells px15 / preset | QC pass fraction px15 / preset |
| --------: | ------------------: | -----------------------------: |
|         1 |           205 / 206 |                  0.695 / 0.645 |
|         2 |           196 / 205 |                  0.673 / 0.650 |

The pass fraction drops on both seeds (by 0.05 and 0.02): the one adverse signal on real data, small and from two
seeds. Median half-max footprint diameter 20.6 px in both arms (seed 1). No ground truth.

## 7. For the PI

- V3 2.5 µm is an optics estimate, not a measurement; the demo's footprints do not show a V3 blurrier than the V4.
  A measured V3 σ (beads or a sharp edge through the scope) would replace it.
- The QC pass fraction on the demo drops by 0.02–0.05 at 2.5 px (two slow seeds); on the sims precision and recall do
  not move beyond noise.
- The 0.1 µm between the V3 (2.5) and the V4 (2.4) comes only from the assumed GRIN aberration term; 2.4 for both is
  as defensible from the data.
