# Samples without data at the moving FOV edge: held level or missing (8 Dec 2026)

Question: a pixel that the rigid shift moves in from outside the sensor's FOV mask holds no data that frame. The back
half (`RunningMinBackground::process_masked`) outputs it at its recent level above the floor once it has been valid,
and NaN only before its first valid sample. The trace solve treats only NaN as missing
(`TraceEngine::process_into`, EM imputation), so in Discover the held level enters the live traces and the online
QC as data. Extract freezes the background and already outputs NaN there. Does treating these samples as missing
change the results, and at what cost?

## Answer

- **Real, but it does not show in the results.** Both ways of removing the held level leave quality unchanged
  within the CIs, at the edge as in the interior, and both cost time.
- **A, every consumer sees NaN** (the back half outputs NaN): the slow loop's missing-sample paths make it 3.4×
  slower (8.3 → 28.5 ms/frame on `motion_s5`) and Discover 1.8× slower. Not pursued.
- **B, only the trace solve and the QC see NaN** (the frame keeps the held level for the slow loop and the
  factors): on the sims quality is unchanged, the QC costs 10–35 % more per frame, and the qc_eval wall time is
  9 ± 12 % longer. In headed Chrome on a real recording, Discover takes about 20 % longer, Extract about 25 %
  longer, and Discover drops about 4× as many frames for the slow loop.
- Neither variant makes the settle's crop (`SettleCrop`) consistent: that crop holds the pixels without any
  valid sample in a factor window, not the pixels that ever lacked data. An always-valid crop would remove these
  samples from the model without any missing-sample solve. That is the structural fix.

## Sims: paired seeds 5–9

gt110 `motion_s<seed>`, 600 × 600 px, 9,600 frames, `--motion`, the arm of `binning_score.py`'s runs (`--budget
249600000 --visit-rate fixed --batch 8 --lookback 2 … --dump`), one run at a time per arm with other evaluations
running on the machine (timings carry that load). Base `07a5eaa4`, B on `bcff037c`, which differs from it only in
docs and deleted bindings in `crates/cala/src`. `binning_score.py paired --pair base:gapb`, mean ± 95 % t-CI over
seeds:

| arms     | seeds | Δ recall       | Δ false cells | Δ false passing QC | noise / amp change | Δ median r (common) | wall base / arm |
| -------- | ----- | -------------- | ------------- | ------------------ | ------------------ | ------------------- | --------------- |
| base → B | 5–9   | −0.001 ± 0.006 | −1.6 ± 6.2    | −1.8 ± 4.9         | +0.006 ± 0.008     | +0.0008 ± 0.0009    | 0.91 ± 0.12     |
| base → A | 5, 6  | −0.003 ± 0.001 | +3.0 ± 63.5   | +5.0 ± 25.4        | −0.006 ± 0.049     | −0.0004 ± 0.0024    | 0.62 ± 0.55     |

Edge band (`edge_band.py`, units centred within 16 px of the frame border, matched in both arms):

| arms     | group    | units (mean) | Δ median r       | Δ median noise / amp |
| -------- | -------- | ------------ | ---------------- | -------------------- |
| base → B | edge     | 26           | −0.0009 ± 0.0032 | −0.0005 ± 0.0018     |
| base → B | interior | 480          | +0.0007 ± 0.0006 | +0.0003 ± 0.0005     |

Cost per seed, base / B: QC 0.45/0.57, 0.51/0.69, 0.56/0.74, 0.46/0.51, 0.52/0.57 ms/frame; slow loop
8.3/9.7, 8.9/11.6, 10.1/12.6, 8.3/8.8, 9.7/10.0 ms/frame.

## Real recording: headed Chrome

Samara V4 `10_43_21` (600 × 600 px, 30 fps, 17,879 frames), full resolution, `memory-measure.mjs --single
--lookback --extract --headed`, real GPU. Base and B alternated in time; four runs each (base runs 1–2 and B runs
1–2 were not interleaved).

| arm  | Discover settled, s        | Extract, s             | frames dropped for the slow loop | cells              |
| ---- | -------------------------- | ---------------------- | -------------------------------- | ------------------ |
| base | 111.6, 107.7, 109.6, 121.9 | 35.0, 33.8, 35.3, 38.7 | 696, 912, 680, 360               | 336, 352, 320, 333 |
| B    | 145.3, 132.6, 133.5, 144.6 | 38.8, 36.4, 45.8, 47.4 | 2968, 2768, 2935, 2928           | 324, 319, 313, 321 |

Truth-free comparison of the exports (`export_compare.py`, Hungarian match on footprint cosine ≥ 0.5): base
against base matches 307 cells (footprint cosine 0.986, trace r 0.990), and B is lower in noise over amplitude on
43 % of matched pairs (the run-to-run null). B against base, over the four cross pairs of runs 1–2, is lower on 48–57 % of
pairs and has a higher QC peak SNR on 51–58 %. That is the null.

## Not changed

The look-back re-solve (`lookback-reader.ts`), the slow loop and the factors still read the held level under B.
