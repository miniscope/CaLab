# Always-valid crop: the keep region in the engine and qc_eval (8 Dec 2026)

Registration moves the sensor's FOV mask over the tissue, so near its edge a registered pixel holds data in some frames
and not in others. With keep on, every tissue-coordinate stage reads only **keep**, the pixels that held data in every
frame so far, and the frame is 0 outside it. This note is the paired evaluation of keep on against the masked
missing-sample path (`--keep off`, as on `main`).

## Answers

- **Keep on is no worse, and better at the edge.** gt110 motion sims seeds 5–9, keep on (with the slow-loop
  background fix below) minus `main`'s path, mean ± 95 % t-CI, n = 5, truth and cells read inside the final keep in
  both arms (one unit set):

  |                                        | Δ recall       | Δ false cells | Δ median r       | noise / amp    |
  | -------------------------------------- | -------------- | ------------- | ---------------- | -------------- |
  | overall                                | +0.017 ± 0.014 | +0.0 ± 6.1    | +0.0004 ± 0.0018 | −0.008 ± 0.013 |
  | edge band (≤ 16 px from the keep edge) | +0.108 ± 0.080 | +0.6 ± 2.9    | −0.007 ± 0.010   | +0.062 ± 0.107 |
  | interior                               | +0.002 ± 0.012 | −0.6 ± 3.8    | +0.0015 ± 0.0008 | −0.014 ± 0.023 |

- **Keep**: 95.0–95.8 % of the sensor FOV, 18–22 shrinks per run, 4–9 px lost per side. Cells dropped by the centre
  rule: 1, 0, 1, 1, 5. `frames_with_missing` 0 in Discover, look-back and Extract on every keep run (off: 108–814 frames
  in Discover); `keep_violations` 0.
- **Edge trace noise is the cost of cropping.** Before the background fix, cells whose true footprint crosses the keep
  edge had +7.6 % ± 3.3 % noise over amplitude: the pixels the crop removes carry no light. Edge cells are not the
  target of the crop; this is accepted.
- **The slow loop fitted a patch's background to the zeros outside the FOV mask.** Without the fix, keep on lost
  recall 16–40 px inside the keep edge (over 5 seeds: 45 truth units lost, 9 gained against off; with keep fixed at the
  final mask from frame 0, `--keep-shifts`, 57 lost and 5 gained, so the keep updates were not the cause). The tile
  background basis (3 × 3 Gaussians over the patch) had no mask. Image-border patches are clipped to the frame and
  never held a zero strip; under keep every border patch does. On `motion_s5` the fixed-keep arm made 1189 add
  proposals 4–16 px inside the keep edge (off: 502; 806 rejected, 287 absorbed) and accepted 10 % of those 16–40 px in
  (off: 16 %). With the basis masked to the FOV the 16–40 px band matches off (331 matched units in both; 14 lost,
  14 gained).
- **The fix alone (keep off) is neutral**: Δ recall +0.006 ± 0.009, Δ false cells −0.8 ± 3.8, Δ median r
  −0.0004 ± 0.0015. It changes `main`'s output wherever the sensor FOV mask cuts a patch.
- **Cost**: Discover wall time +2–5 % for the fixed arms against off (not same-load pairs: the base ran beside the
  first keep arm); before the fix, the same-load keep pair was 4 % faster than off. Peak RSS unchanged.
- **A scoring bug in qc_eval** (fixed in the same branch): with keep on, `gt.tsv` was built on the warm-up keep, so the
  arms scored different unit sets and truth was cut at an earlier keep than the cells; found edge cells matched the
  uncropped truth at r 0.45–0.76 against 0.88–0.99 cropped. Truth is now built on the sensor FOV and matched cropped
  to the current keep.

## Setup

- Base: `--keep off` from the branch before the background fix, bit-identical to `main` `b72c697e` apart from
  wall-time fields (`motion_s5`, 1500 frames, look-back, csettle, `--dump`).
- Arms: `qc_eval sim <gt110>/motion_sN OUT --frames 9600 --settle-frames 9600 --scope miniscope-v4 --motion
--slow-seed 1 --budget 249600000 --visit-rate fixed --batch 8 --passes 1 --joint-update all --joint-sign all
--lookback 2 --merge-guard-sep 0.6 --csettle 0.667 --csettle-mode frames --lookback-drain 0 --settle-batch 16
--settle-steps 0.0625 --no-heldout --dump --keep on|off` (fixed keep: `--keep-shifts <keep run>/motion.tsv`).
- Scoring: `binning_score.py score LABEL=RUN=SIM=KEEP` with the keep arm's `keep.u8` for every arm, `paired`, and
  `edge_band.py --keep-from <keep arm>` (band 16 px).
