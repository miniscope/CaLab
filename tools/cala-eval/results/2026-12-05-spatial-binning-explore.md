# Spatial binning before cala: an exploratory look (5 Dec 2026)

**Exploratory.** One sim seed per arm (two for gt110 static), one slow seed, no confidence intervals. Read it as an
indication of where binning hurts, not as a measurement to gate on.

Question: if frames are binned K × K before cala runs, how much detection, trace quality and demixing do we lose,
and how much time do we gain? Binning does not depend on the data, so unlike factors (windowed low-rank
compression) it should not shrink weak events selectively. The expected costs are demixing of neighbours, dim and
small cells, and motion precision. The expected gain is K² fewer pixels in every per-pixel stage.

## Answers

- **2 × 2 is about 2–2.4× faster end to end, and costs little on the gt110 sims.** Wall time per run went from
  379–485 s to 170–242 s.
  - Static gt110 loses 1–2 points of recall, with 1–2 more false cells.
  - Trace r is unchanged (0.954 → 0.956, 0.958 → 0.958), and so is neighbour crosstalk.
  - Events of every size keep 0.97–1.01 of their 1 × 1 height. Binning does not shrink weak events selectively.
- **With realistic cell sizes, 2 × 2 starts to hurt dim events and precision first.** v3_static_s5 has cells of
  10.1 px at 1 × 1, which are 5 px after binning.
  - Recall holds (0.925 → 0.937).
  - False cells go from 5 to 18.
  - Trace r falls 0.968 → 0.958, and the cell's noise over its amplitude rises 0.042 → 0.052 (+24 %).
  - Detection of the smallest true events (< 0.25 of the cell's amplitude) halves, 0.16 → 0.08. Larger events are
    untouched (0.92 → 0.92, 0.99 → 0.99).
- **Motion is the other early cost.** On motion_s5, 2 × 2 gives 83 false cells instead of 33, and recall drops
  0.812 → 0.774.
  - Registration jitter in full-resolution px grows a little: the sd of the residual offset rises from
    0.19 / 0.22 px to 0.22 / 0.25 px (y / x).
  - The flat-field estimator's scales stay in px (`radius` 4, `highpass_sigma` 8) whatever the binning, which is one
    candidate cause; this note did not test it.
- **3 × 3 buys little more time and loses more quality.** It is only about 10–15 % faster than 2 × 2 (152 s and 163 s).
  - On v3 (cells of 3.4 px): recall 0.887, 39 false cells, r 0.938, noise 0.066, and small-event detection 0.04.
  - It does not run with the optics alone. The V4 optics at 3 × 3 (4.8 µm/px) give a 3.3 px footprint, below the
    engine's 4 px floor, and a 0.5 px PSF σ, below its 0.6 px floor. The arm pins the diameter at 4 px and the PSF
    σ at 0.6 px.
- **Where the time goes.**
  - The per-pixel stages scale nearly as K²: slow loop 3.2–3.8× cheaper per frame at 2 × 2, QC 1.9–2.8×, look-back
    re-reads 1.6–1.8×, concurrent settle 2.8–3.8×.
  - The Final settle does not get faster (80 → 70 s). It is capped by frames, not work, and spends the saving on
    3.3–3.8× more visits.
  - With the default 64 px tiles (`b2t64`, static_s5) each tile covers 4× the tissue, so the slow loop saves almost
    nothing (6.19 against 7.32 ms/frame). The wall time is 199 s against 170 s with tiles halved. Recall is a
    little higher (0.833) and there are more false cells (18).
  - Peak RSS falls 1.2 → 0.45–0.56 GB.

Worth a proper evaluation? See the last section.

## 1. What ran

- **Code.** `qc_eval` from main `8bb928b5`, with one change in this PR: `--bin K` is allowed on sims when the sim's
  `oracle.bin` is at the binned size (an assert checks it).
- **Binning.** `bin_sim.py` writes each binned recording once, as uncompressed 8-bit GREY AVIs:
  - Each output pixel is the mean of a K × K block, rounded half up to u8. This is the arithmetic of
    `qc_eval --bin K`, so the value range stays the sensor's 8 bits.
  - The ground truth is binned the same way: every footprint is the mean of its blocks, centres move to binned
    pixel coordinates, and the true shifts are divided by K.
  - Units, traces and the `detectable` flag (computed at full resolution) are unchanged, so recall counts the same
    units in every arm.
  - The runs read the binned AVIs as ordinary recordings. The first 2 × 2 run used `--bin 2` on the full-resolution
    file instead. Its footprints, final table and traces are byte-identical to the run on the pre-binned AVIs, but
    it took 460 s against 170 s, because `--bin` decodes and bins the full frame on every read, look-back and settle
    re-reads included. Timing therefore uses the pre-binned runs only.
- **Rounding.** At 2 × 2 the frame-to-frame noise is 1.63 ADU (3.20 at 1 × 1); at 3 × 3 it is 1.11. Rounding to u8
  adds 0.29 ADU rms, about 1.5 % of the noise at 2 × 2 and 3.5 % at 3 × 3, so it does not explain the losses below.
- **Arm.** The shipped app arm of `qc_noise_map.sh` with Extract on the file (`--dump`, no factors), plus
  `--scope miniscope-v4`. Slow seed 1, 9,600 frames at 20 fps. Runner: `spatial_binning.sh`.
- **Scales.** With the V4 preset (sensor 608 px wide) the engine derives binning 2 from a 300 px frame. At 2 × 2
  the cell diameter goes 10 → 5 px, PSF σ 1.5 → 0.75 px, flatten σ 20 → 10 px, motion max shift 15 → 7.5 px and the
  ring 12/20 → 6/10 px (checked with `--dump-params`).
- **What stays in px.** Slow-loop tile and margin (64 / 24 px) and the flat-field estimator. The `b2` and `b3` arms
  set tile and margin to 32 / 12 and 21 / 8 px, so each tile covers the same tissue and the tile count is the same;
  `b2t64` keeps the defaults.
- **Recordings.**
  - gt110 `static_s5`, `static_s6` and `motion_s5` (`--motion`): cells of 14.5 px half-max diameter, which is
    larger than real somata (about 23 µm at 1.6 µm/px; real 10–15 µm somata are 6–10 px). They become 7.3 px at
    2 × 2 and 5.0 px at 3 × 3. cala looks for 10 px at 1 × 1 here.
  - v3 `v3_static_s5`: cells of 10.1 px, realistic for V4, and denser (829 units against 666; in-focus population
    50,625 against 33,750 per mm³). This is both the realistic-size arm and the denser arm.
  - Not run: motion and static_s6 at 3 × 3, the size6 sims (6 px cells, where 2 × 2 should break first), and the
    workshop CA1 recording against Minian.
- **Machine.** Lab Mac, one run at a time under `nice -n 10`. Another agent was running headed Chrome timing in
  parallel, so wall times carry some noise. CPU time tracks wall within 1 %.

## 2. Results

Scoring (`binning_score.py`):

- **Cells.** A cell is a matched row of `final.tsv` (`best_gt`). "Median r (common)" is over units matched in both
  this arm and 1 × 1.
- **Crosstalk.** The residual of y ≈ a·c + b fitted on the true traces of GT units within 20 full-resolution px, as
  Σ|coefficient·amplitude| over a·amplitude.
- **Noise.** The residual SD on quiet frames, over a·amplitude.
- **Events.** As in `factor_retention.py`: spikes grouped into events and fitted with kernel templates.
  - Size bins are in units of the cell's amplitude.
  - "Amp ratio" is the ratio of summed event heights against 1 × 1, each run normalised by its own global scale a.
    A uniform gain change cancels; a selective loss of small events shows.
  - "Detected" is the share of events at least 3 noise SD tall, 1 × 1 → this arm.
- **Times.** Wall and CPU from `/usr/bin/time`. Discover includes the look-back and concurrent settle.

| recording    | variant | recall | false cells | median r | r (common) | crosstalk | noise / amp | amp ratio <0.25 / 0.25–0.5 / ≥0.5 | detected <0.25 | 0.25–0.5    | wall s | slow loop ms/frame | QC ms/frame | Extract s |
| ------------ | ------- | ------ | ----------- | -------- | ---------- | --------- | ----------- | --------------------------------- | -------------- | ----------- | ------ | ------------------ | ----------- | --------- |
| static_s5    | 1×1     | 0.826  | 12          | 0.954    | 0.954      | 0.069     | 0.043       | 1 / 1 / 1                         | 0.21           | 0.89        | 413    | 7.32               | 0.389       | 8.3       |
| static_s5    | 2×2     | 0.808  | 13          | 0.956    | 0.957      | 0.076     | 0.043       | 0.98 / 0.99 / 0.99                | 0.22 → 0.19    | 0.91 → 0.90 | 170    | 1.91               | 0.137       | 4.6       |
| static_s5    | 2×2 t64 | 0.833  | 18          | 0.955    | 0.957      | 0.075     | 0.043       | 1.00 / 0.99 / 0.99                | 0.22 → 0.19    | 0.91 → 0.90 | 199    | 6.19               | 0.150       | 5.2       |
| static_s5    | 3×3     | 0.834  | 15          | 0.952    | 0.955      | 0.082     | 0.046       | 0.98 / 0.98 / 0.99                | 0.22 → 0.15    | 0.92 → 0.90 | 152    | 1.28               | 0.116       | 3.9       |
| static_s6    | 1×1     | 0.816  | 19          | 0.958    | 0.958      | 0.076     | 0.042       | 1 / 1 / 1                         | 0.21           | 0.92        | 379    | 6.08               | 0.331       | 10.6      |
| static_s6    | 2×2     | 0.805  | 21          | 0.958    | 0.959      | 0.074     | 0.043       | 1.01 / 1.00 / 0.99                | 0.22 → 0.20    | 0.93 → 0.92 | 175    | 1.89               | 0.143       | 5.2       |
| motion_s5    | 1×1     | 0.812  | 33          | 0.951    | 0.951      | 0.094     | 0.047       | 1 / 1 / 1                         | 0.19           | 0.88        | 485    | 6.32               | 0.326       | 9.2       |
| motion_s5    | 2×2     | 0.774  | 83          | 0.944    | 0.947      | 0.094     | 0.050       | 0.97 / 1.01 / 1.00                | 0.20 → 0.16    | 0.91 → 0.90 | 242    | 2.61               | 0.161       | 6.4       |
| v3_static_s5 | 1×1     | 0.925  | 5           | 0.968    | 0.968      | 0.057     | 0.042       | 1 / 1 / 1                         | 0.16           | 0.92        | 381    | 5.57               | 0.346       | 10.4      |
| v3_static_s5 | 2×2     | 0.937  | 18          | 0.958    | 0.960      | 0.055     | 0.052       | 0.99 / 0.99 / 0.99                | 0.16 → 0.08    | 0.93 → 0.92 | 189    | 1.94               | 0.184       | 5.9       |
| v3_static_s5 | 3×3     | 0.887  | 39          | 0.938    | 0.941      | 0.077     | 0.066       | 0.99 / 0.99 / 0.99                | 0.15 → 0.04    | 0.93 → 0.89 | 163    | 1.29               | 0.154       | 5.1       |

Events ≥ 0.5 are detected at 0.97–0.99 in every arm. No arm produced duplicate matches.

**Time ratio (wall, 1 × 1 / 2 × 2 with tiles halved):** 2.43 (static_s5), 2.17 (static_s6), 2.00 (motion_s5) and
2.02 (v3_static_s5). The stage parts, static_s5 1 × 1 → 2 × 2:

| stage                               | 1×1                | 2×2                 |
| ----------------------------------- | ------------------ | ------------------- |
| Discover (incl. look-back, csettle) | 369 s              | 149 s               |
| look-back wall                      | 168 s              | 93 s                |
| concurrent settle wall              | 94 s               | 25 s                |
| Final settle (frame-capped)         | 80 s, 7,363 visits | 70 s, 27,722 visits |
| Extract solve                       | 8.3 s              | 4.6 s               |
| peak RSS                            | 1.23 GB            | 0.45 GB             |

## 3. Where binning hurts first

1. **Dim, single-spike events on realistically sized cells.** Detection of events below 0.25 amplitude halves at
   2 × 2 on v3, because each cell's noise over its amplitude rises by about a quarter. On gt110's oversized cells it
   barely moves. Event heights themselves are kept: the loss is noise, not shrinkage, which is the difference from
   factors.
2. **False cells, most of all with motion.** v3: 5 → 18 at 2 × 2. motion_s5: 33 → 83.
3. **Everything at 3 × 3 on realistic cells,** where the footprint is at the engine's 4 px floor: recall, r and
   crosstalk all degrade.

Demixing (crosstalk from neighbours) does not get measurably worse at 2 × 2 on any arm.

## 4. Is a proper evaluation worth it?

Probably yes, for 2 × 2 as an opt-in or a speed preset. It halves run time and memory, keeps event heights
unbiased, and on these sims costs at most a couple of recall points. The open questions are the extra false cells
(×2–3) and the noisier small events on realistic cell sizes. Each needs to be pinned down before anyone relies on
it:

- seeds 5–9 with CIs on v3 and motion;
- size6 (where it should break);
- the flat-field and registration scales in px on motion;
- whether settle and QC thresholds need rescaling at a coarser grid;
- a real-recording check (workshop CA1 against Minian, as agreement).

3 × 3 does not look worth pursuing for V4 data: it saves only 10–15 % more and sits at the engine's size floors.

## Reproduce

```bash
source ~/Projects/cala-data/sims.env
# qc_eval from this branch: cargo build --release --example qc_eval (crates/cala)
BIN=<qc_eval> tools/cala-eval/spatial_binning.sh prep
BIN=<qc_eval> tools/cala-eval/spatial_binning.sh run static_s5:b1 static_s5:b2 v3_static_s5:b1 v3_static_s5:b2 ...
$MINISIM_PY tools/cala-eval/binning_score.py score <score dir> static_s5_b2=<runs>/static_s5_b2=<sims>/static_s5_b2 ...
$MINISIM_PY tools/cala-eval/binning_score.py report <score dir>
```

Runs and scores: `~/Projects/cala-data/runs/spatial-binning/explore/` (lab Mac); the binned videos were deleted, `spatial_binning.sh prep` rebuilds them.
