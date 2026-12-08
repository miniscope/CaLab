# Spatial binning keeps the block mean's fraction (7 Dec 2026)

Question: `input.spatial_binning` averages each 2 × 2 block of the recording's pixels into one. The mean was rounded
back to the sample type (`u8` or `u16`), so every binned pixel carried a rounding error, uniform on ±0.5 grey level
(variance 1/12 grey level²). For a 2 × 2 block of 8-bit samples whose noise σ is a few grey levels, the mean's σ is
halved and the rounding becomes a visible share of the noise. Does keeping the mean in `f32` help?

## Answer

- **Yes, real, and the fix helps.** Binned frames stay in `f32` from `bin_frames` through the front half (WASM entry
  points `pushFramesF32`, `frontFramesF32`, `frontFramesReplayF32`, flat field `pushFramesF32`).
- Sims, paired seeds 5–9 at 2 × 2: no metric is worse within its CI. Trace noise over amplitude is 1.4 ± 1.2 % lower
  on the motion sims, the share of small events detected is 0.3–0.4 points higher, and the median trace r is
  +0.0005 ± 0.0002 on the static sims.
- Real recording, 2 × 2 in headed Chrome: new has lower trace noise over amplitude than base on 69–71 % of matched
  cells, and a higher QC peak SNR on 64–67 %, against a run-to-run null of 50–51 %. Speed is the same.
- Unbinned runs are unchanged: at 1 × 1 qc_eval's outputs are byte-identical to base except the timing columns.

## Sims: paired seeds 5–9

gt110 `v3_static` and `v3_motion` seeds 5–9 at full resolution, read with `qc_eval --bin 2` (the app's binning),
scored against the 2 × 2 binned oracle (`binning_score.py score`, `paired --pair base:new`). Base `07a5eaa4`. One run
at a time per arm, with other evaluations running on the machine. Mean ± 95 % t-CI over seeds:

| recording | Δ recall       | Δ false cells | Δ false passing QC | noise / amp change | Δ detected < 0.25 | Δ detected 0.25–0.5 | Δ median r (common) | wall base / arm |
| --------- | -------------- | ------------- | ------------------ | ------------------ | ----------------- | ------------------- | ------------------- | --------------- |
| v3_static | +0.003 ± 0.005 | +0.8 ± 1.0    | +0.4 ± 1.4         | −0.003 ± 0.013     | +0.004 ± 0.002    | +0.003 ± 0.007      | +0.0005 ± 0.0002    | 0.97 ± 0.07     |
| v3_motion | −0.003 ± 0.004 | +1.6 ± 11.7   | +0.2 ± 8.7         | −0.014 ± 0.012     | +0.003 ± 0.002    | +0.001 ± 0.005      | +0.0007 ± 0.0010    | 0.98 ± 0.07     |

## Real recording: headed Chrome

Samara V4 `10_43_21` (600 × 600 px, 30 fps, 17,879 frames) at 2 × 2, `memory-measure.mjs --single --lookback
--extract --headed`, real GPU, two runs per arm. Discover settled in 54.5 and 54.7 s (base) and 54.5 and 54.4 s (new).
Extract took 17.6 and 15.3 s (base) and 18.5 and 16.4 s (new). The runs found 325 and 327 cells (base) and 329 and
322 (new).

`export_compare.py` (new: a truth-free comparison of two exports of one recording; Hungarian match on footprint
cosine ≥ 0.5):

| pair                 | matched | footprint cosine | trace r     | lower noise / amp in | higher QC peak SNR in |
| -------------------- | ------- | ---------------- | ----------- | -------------------- | --------------------- |
| base vs base (null)  | 300     | 0.989            | 0.992       | 51.3 %               | 50.3 %                |
| new vs new (null)    | 300     | 0.988            | 0.992       | 51.0 %               | 50.3 %                |
| base → new (4 pairs) | 294–306 | 0.985–0.988      | 0.986–0.988 | 69.4–70.9 %          | 63.6–66.7 %           |

Median paired change, new − base: noise over amplitude −0.0007 to −0.0009, QC peak SNR +0.27 to +0.38.

## Note on the eval tools

`bin_sim.py` writes pre-binned AVIs, which are rounded to `u8` as the app's binning used to be. `qc_eval --bin K`
bins in `f32` as the app does.
