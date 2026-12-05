# Factors inspector Leftover: near 0 inside the lens, a −1 ring of constant pixels (4 Dec 2026)

Question: the inspector's **Leftover** view (per pixel `discarded / σ² − 1`, averaged over the tiles that
cover the pixel) looked empty on real data. Is that a bug or the data, and what display range makes it
readable?

## Verdict: the data, plus a ring that is not data

- **Inside the lens Leftover is close to 0, slightly negative.** Minian demo, 1,200 frames, two 600-frame
  windows: median −0.13 / −0.10, 99th percentile +0.17 / +0.21 per window; over the session (after Scan)
  median −0.12, p99 +0.16. On the old fixed ±3 range that is white: real, but invisible.
- **The light-purple ring at −1 is constant pixels**, not dropped structure: pixels outside the lens whose
  preprocessed value is the same in every frame, so `discarded` is exactly 0. Masking `discarded == 0` as
  no data turns the whole ring dark grey (dark-grey share of the image 5.8 % → 11.6 % in window 0).
- **Pixels missing in some frame of the window** (the motion edge) read low too: the compressor counts the
  missing frames as zero residual. They are masked as no data with the new `FactorWindow.alwaysValid`; on
  this recording that adds about 1 % of the image.
- **Default range ±0.5** (user-adjustable, as Difference's): wide enough for the p99 (~0.2) and the negative
  median, narrow enough that noise shows as speckle and structure the cut dropped as orange.

The negative median (the cut removes less than Discover's noise map predicts) was not investigated; the view
shows it as measured, and the legend gives each window's min, median and p99.

## What ran

- Branch `feat/cala-factors-component-panel` (before: main `8bb928b5`), `npm run build:e2e`, served
  locally; headless Chromium, `?factors=file&debug&fwait` (the CPU factor route).
- Recording: the Minian demo (`msCam1`–`msCam6`, 752 x 480, 20 fps, 200 frames each).
- Script: `tools/cala-eval/factors_leftover_measure.mjs` (one run per build; reads the legend and the image
  canvas per window, then the session after Scan).
- One run per build; the factor run is deterministic on the CPU route, and both builds gave the same mean
  ranks (14.5, 8.2).
