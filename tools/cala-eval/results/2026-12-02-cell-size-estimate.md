# Cell diameter from the movie, no optics (2 Dec 2026, prototype)

`tools/cala-eval/cell_size_estimate.py`. Per seed (local maxima of Cn × PNR) it takes the covariance of
every nearby pixel with the seed pixel and measures that map's half-max diameter, the statistic
`fp_scales.py` uses for footprints. Before that: 5 min (9–20 min for 200 px) binned ×4, integer-pixel
rigid registration, a 10 s temporal high-pass, and the top 2 shared components of an 8×8-binned movie
regressed out. Seeds with peak z < 10 are dropped. **The estimate is the smallest prominent mode of the
seeds' diameters.** Out-of-focus cells and correlated neighbours only make seeds larger. It runs in
about 50 s on 600 × 600.

The reference on the sims is the **rendered** footprint: a joint least-squares fit of the
preprocessed movie on all true traces. That is the size a cell has in the data, after motion and
blur, with overlapping cells separated.

## Results

All rows come from the final code (border-aware seeds, wrap band excluded).

| recording                                                  | estimate (px)  | rendered / reference (px)                   | ratio     |
| ---------------------------------------------------------- | -------------- | ------------------------------------------- | --------- |
| synth_v4_grin30 (600 px)                                   | 10.9           | rendered 9.4 (truth A 9.4)                  | 1.15      |
| synth_v4_chal_wl200 (200 px, noisy)                        | 4.3            | rendered 4.2                                | 1.01      |
| cellsize_grid, 6 sims, σ 1.3 / 1.9 / 3.0 × noise 1.5 / 6.7 | 3.4–8.2        | rendered 3.0–6.8                            | 0.86–1.21 |
| cellsize_grid_dense, same 6, many out-of-focus cells       | 3.6–6.8        | rendered 3.0–6.8                            | 0.85–1.38 |
| real v4_dataverse_20min                                    | 10.0           | Minian 9.0, CaImAn 9.0, cala 8.7            | 1.11–1.15 |
| real wl24_20251201 (wireless)                              | 7.1 (12 seeds) | Minian 4.4 (authors' parameters, not truth) | 1.6       |

Over the 14 sims, ratio to rendered:

| statistic                                    | median | range     | within ±20 % |
| -------------------------------------------- | ------ | --------- | ------------ |
| **smallest mode (estimate)**                 | 1.14   | 0.85–1.38 | 10/14        |
| median of seeds (first version)              | 1.17   | 1.04–2.67 | 8/14         |
| smallest mode, 2D Gaussian fit (free centre) | 1.12   | 0.72–1.77 | 10/14        |
| smallest mode, events-only reference         | 1.11   | 0.82–1.83 | 11/14        |
| pooled map                                   | 1.14   | 1.05–2.56 | 9/14         |

The events-only variant has one more sim within ±20 %, but its worst case is 1.83×. The estimate
keeps the tightest range.

## What changed and why

- **Small cells were never the problem; what sits next to them was.** On isolated in-focus cells
  the per-seed diameter is right at 3–7 px (3.4 vs 2.9, 3.7 vs 4.2, 7.1 vs 6.6). The excess came from:
  - **Correlated overlapping pairs.** The wl200 challenge sim and the first grid used a 600 px
    field's counts in 200 px: 80 of 91 cells sat in pairs with correlation 0.8, and the seed map holds
    both cells. The grid now scales pairs, out-of-focus cells and late cells to the area
    (`make_cellsize_sims.py`; `--dense` keeps the stress test).
  - **Out-of-focus cells.** At low noise they pass the z cut and outnumber in-focus cells. Seed
    sizes then split into two groups (3–4 and 8–10 px for 3 px cells), and the median falls between
    them. The smallest prominent mode picks the in-focus group.
- Noise was not what drove the error: the noisy sims were closer than the clean ones, because
  noise hides the out-of-focus cells.
- What's left: a +14 % median bias. Seeding favours larger, brighter cells, so seeds are not a
  random sample of cell sizes. The worst case is 1.38× (dense out-of-focus, σ 1.9, low noise).
- Real wireless is still unresolved. Only 9 seeds pass, and Minian's 4.4 px is not truth (its
  sparsity penalty shrinks footprints). The wl200 sim made to match it now reads correctly.

## Independent checks: minisim and SUNS (manual labels)

Everything above is MiniMe sims. These two sets come from outside MiniMe.

**minisim `motion_s5`–`s9`** (a different simulator, 600 px, oracle footprints, 170 of about 720 units
in focus):

|       | estimate  | truth in-focus | truth all detectable |
| ----- | --------- | -------------- | -------------------- |
| s5–s9 | 14.5–14.8 | 12.9–13.0      | 14.4–14.7            |

- Per cell it is right. Seeds on in-focus cells read 13.5–13.6 px against their truth of 13.0–13.1
  (+4 %). Seeds on out-of-focus cells read 15.5–15.7 against 14.8–15.1 (+4 %).
- The population estimate is +13 % over in-focus cells. Here out-of-focus cells are only about 15 %
  larger and outnumber in-focus ones, so they don't form a separate group for the smallest mode to
  find. It matches all detectable cells.
- The regression "rendered" reference fails on minisim: two groups at 7 and 11.5 px, below truth,
  because many overlapping, correlated cells split the light between them. The oracle footprints
  are used instead. Don't trust the rendered reference on dense data.

**SUNS `suns2ane_cnmfe`** (real 1p, CNMF-E paper recordings, 16 quarter-fields, manual consensus
masks). The reference is the mask's equivalent diameter `2 sqrt(area / pi)`. A drawn outline encloses
the visible cell, so it should read somewhat larger than a half-max diameter.

| recording                                 | parts | seeds | estimate  | mask d    | estimate / mask |
| ----------------------------------------- | ----- | ----- | --------- | --------- | --------------- |
| PFC4_15Hz (80 px, 10 min)                 | 4/4   | 3–16  | 8.6–12.1  | 10.8–12.4 | 0.78–0.98       |
| blood_vessel_10Hz (120 px, 10 min)        | 4/4   | 25–31 | 7.2–8.4   | 8.4–9.0   | 0.86–0.95       |
| CaMKII_TMT_5fps (240×192, 5 min at 5 fps) | 3/4   | 2–6   | 17.8–21.8 | 26.2–28.8 | 0.68–0.76       |
| bma22_epm (88 px)                         | 2/4   | 1–5   | 2.5, 10.8 | 13.2–14.2 | unusable        |

- **PFC4 and blood_vessel:** the estimate sits at 0.86–0.98 of the mask size in 7 of 8 parts, as
  expected for half-max against a drawn outline. Seed rings fall on the labelled cells.
- **CaMKII and bma22 can't be scored.** Their masks are large, streaky shapes that don't sit on the
  correlation-image cells. CaMKII is 5 fps for 5 min, and bma22's fps is assumed (README). Too few
  seeds pass z ≥ 10 there.
- **Fixed for small fields:**
  - Seeds may now sit near the border; maps are padded with NaN and use NaN-aware statistics.
    Before, an 80 px field kept 11–19 candidates.
  - A band as wide as the largest registration shift is excluded. The whole-pixel shifts wrap
    rows around the frame, and the wrapped rows made a line of fake edge seeds.
  - A run with no passing seed reports that instead of crashing.
  - All sets were rerun with these changes. The estimates moved by at most 0.2 px. grin30's
    rendered reference went from 8.8 to 9.4 because its fitting window grew from 12 to 20 px.

## Large cells: the M0 arms (review on #721)

The S2.4 M0 D0 probe read 0.21–0.59× on these arms (`2026-11-12-scales-m0.md`, section 2). Same
arms and seeds as M0 (`arms.py`, `gen_sims.py`): 600 px, 480 s, 20 fps, oracle footprints. The fps
is read from the recording. The reference is the oracle's half-max diameter over detectable units.

| arm                        | seeds | smallest mode | q75       | median    | truth detectable | truth in-focus | smallest mode / truth | q75 / truth |
| -------------------------- | ----- | ------------- | --------- | --------- | ---------------- | -------------- | --------------------- | ----------- |
| size16_static, s5–s9       | 300   | 15.9–16.1     | 16.5–16.7 | 15.9–16.2 | 15.8–15.9        | 15.9           | 1.00–1.01             | 1.04–1.05   |
| size16_motion, s5–s9       | 300   | 15.8–16.0     | 16.4–16.6 | 15.8–16.0 | 15.8–15.9        | 15.8–15.9      | 1.00                  | 1.04–1.05   |
| v2 static (14.4 px), s5–s9 | 297–9 | 14.5–14.7     | 16.5–17.2 | 14.8–15.1 | 14.5–14.8        | 12.9–13.0      | 0.98–1.00             | 1.12–1.17   |
| v2 motion (14.4 px), s5–s9 | —     | 14.5–14.8     | —         | —         | 14.4–14.7        | 12.9–13.0      | ≥ 0.98                | —           |

- **All 20 sims pass the 1/1.4 (0.71) bar; the lowest ratio is 0.98.** v2 motion is the minisim
  run above, made before q75 was reported.
- **q75 errs large** on every arm (1.04–1.17×), the cheap direction. It was not yet computed on
  the 14 MiniMe sims or SUNS (SSD not mounted); those decide whether q75 overshoots small cells.
- Outputs: `~/Projects/cala-data/runs/cell-size-m0/<arm>_s<seed>/`. Sims:
  `~/Projects/cala-data/sims-m0/` (minisim 729438a).

Changed for the review: measured numbers moved out of the docstrings into this note, `--fps` reads
the recording (`metaData.json` `frameRate`, else the AVI header), the half-max diameter comes from
`fp_scales.half_max_diameter`, and q75 is reported in the text and JSON (`q75_px`).

Open:

- **CaMKII reads 0.68–0.76× of its masks**, the one large-cell real set, and the costly direction.
  Recheck it with q75 and the z ≥ 6 value when the SSD is back.
- **q75 on small cells:** rerun the 14 MiniMe sims and SUNS to see whether it stays within 1.4×.
- **What it feeds:** cala's size is set physically now, and on real V3 the published size partly
  follows the starting value (`2026-11-28-cell-size-v3.md`). Matching the rendered footprint isn't
  the target yet; the check against the diameter cala works best at (#477) decides it.
- Short or low-SNR clips (SUNS CaMKII, bma22, wl24): too few seeds at z ≥ 10. Use a cut that
  adapts to clip length, or the z ≥ 6 value (now reported beside the estimate).
- Real wireless: decide what size cala should run at (try 4.4 vs 7 px, held-out residual).
- In the app: show the estimate as a ring on the Cn image, let the user click cells to refine it,
  and write `scales.cell_diameter_px`.

Data: `/Volumes/Extreme SSD/datasets/synthetic/cellsize_grid{,_dense}/` (generated here).
Outputs: `/Volumes/Extreme SSD/runs/cell-size-20261202/<recording>/cell_size.{txt,json,png}` (`minisim/`, `suns/`, with `suns/suns_overlay.png`).
