# Discover's look-back on or off, before and after the Final settle (9 Dec 2026)

## Question

Discover's need-driven look-back (`lookback.rate`, re-read frames per Discover frame) refines a new
cell's footprint from its past frames while Discover runs. A recording then runs the Final settle,
which re-reads the whole recording with the cell set frozen. Does Discover's look-back still change
the result once the Final settle has run (what a recording's user gets), and what does it change
before the Final settle (what a live stream shows while it streams)? This is the evidence for the
Look-back level's defaults: Off for a recording, Standard (rate 1) for a live stream.

## Setup

- Binary: `qc_eval` from CaLab `aead48db` (Discover's look-back on factors), release, features
  `jsbindings`; no code change.
- Arms: OFF = `--lookback 0` (Discover asks for no look-back frame; the Final settle keeps its own
  look-back), LB1 = `--lookback 1` (Standard). Both on the factor route with the Final settle on
  factors, lock-step (every frame observed):

  ```
  qc_eval sim SIM OUT --frames 9600 --scope miniscope-v4 [--motion] --budget 249600000 \
    --visit-rate 0.15 --batch 8 --passes 1 --joint-update all --joint-sign all \
    --merge-guard-sep 0.6 --lookback-drain 0 --settle-frames 9600 --settle-batch 16 \
    --settle-steps 0.0625 --no-heldout --dump --slow-seed S --lib-at 0.999 \
    --factors-out OUT/fac --factors-tiling offset --settle-source factors --lookback {0|1}
  ```

  Dose check per run from its log: OFF reads only the Final settle's 9,600 frames; LB1 reads 9,448
  look-back frames in Discover on every sim, plus the same 9,600 in the Final settle.

- Sims: `v3_static_s5`–`s9` and `v3_motion_s5`–`s9` (600 px, 9,600 frames), slow seeds 1 and 2;
  per-sim value = mean of the two seeds; LB1 − OFF, 95 % t interval over the 10 sims.
- D = the library at the end of Discover (`--lib-at 0.999`), before the Final settle; F = after the
  Final settle, Extract on the file (`binning_score.py score`). D's traces come from an Extract-only
  run on the D library (`--passes 1 --library FILE`), scored with `demix_metrics.py --ledger`.
  Mid-stream: the live library at frames 2,400, 4,800 and 7,200 (25, 50, 75 %).
- Neighbour demixing: trace-correlation excess of neighbouring cells over their true calcium
  correlation, by distance in cell diameters (lower is better).
- Real recordings: `qc_eval real --motion --scope miniscope-v4` with the same flags, slow seeds 1
  and 2: workshop CA1 (first 10 AVIs, `--frames 10000 --fps 20`) and a 17,879-frame hippocampal
  recording (`--fps 30`). Cell sets compared by footprint overlap (whole-frame footprint r ≥ 0.7),
  OFF against LB1 next to seed 1 against seed 2.
- Rates 0.5, 1 and 2: the earlier sweep with `qc_eval` from CaLab `07a5eaa4` (look-back on the
  file), the same sims, seeds and common flags, `--lookback 0.5|1|2`, scored at F; and the live
  library during Discover at the same checkpoints (5 sims × 2 seeds per kind).

## Results

**After the Final settle (F): equivalent.** LB1 − OFF, all 10 sims: matched cells −1.65
[−3.59, +0.29], false cells +0.4 [−2.67, +3.47], recall −0.0021 [−0.0046, +0.0004], median trace r
+0.0001 [−0.0005, +0.0007], trace r p10 −0.0017 [−0.0052, +0.0018], bitten share −0.008
[−0.029, +0.013]: every metric inside its equivalence line (matched ±1 %, false ±20 %, trace r median
±0.005, p10 ±0.01, bitten ±0.03). On the static sims alone matched cells are −3.2 [−6.0, −0.4] (below zero, inside the ±7.3 line)
and recall −0.0041 [−0.0077, −0.0005]. Late-born footprint r (cells born after frame
4,800, matched in both arms) −0.0007 [−0.0023, +0.0010]; neighbour excess correlation within 1
diameter +0.0010 [−0.0010, +0.0030].

Real recordings: OFF against LB1 changes the cell set about as much as the slow seed does. Cells in
both runs of one arm and neither of the other (all / late-born), after the Final settle: workshop CA1
16 / 7 and 25 / 19 between the arms, 23 / 11 and 22 / 14 between the seeds; the other recording 5 / 2
and 7 / 6 between the arms, 13 / 11 and 13 / 9 between the seeds. Only the workshop CA1 late-born
count in one direction (19) is above its seed split (11, 14).

**At the end of Discover (D): LB1 is better on footprints and demixing, not on counts.**

| LB1 − OFF at D, all 10 sims                       | [95 % CI]                  |
| ------------------------------------------------- | -------------------------- |
| footprint r, median of matched cells              | +0.0011 [+0.0009, +0.0014] |
| footprint r, late-born cells (born ≥ frame 4,800) | +0.0078 [+0.0031, +0.0124] |
| footprint r, dim cells (sim SNR < 3)              | +0.0055 [+0.0044, +0.0066] |
| neighbour excess correlation, within 1 diameter   | −0.0074 [−0.0115, −0.0033] |
| neighbour excess correlation, headline            | −0.0055 [−0.0086, −0.0024] |
| bitten share, static sims                         | −0.061 [−0.080, −0.042]    |
| bitten share, all sims                            | −0.039 [−0.083, +0.005]    |
| matched cells                                     | −1.75 [−3.65, +0.15]       |
| false cells                                       | 0.0 [−3.3, +3.3]           |
| median live trace r                               | +0.0001 [−0.0001, +0.0004] |

Mid-stream (live library), footprint r: +0.0027 [+0.0020, +0.0033] at 25 %, +0.0054 [+0.0048,
+0.0061] at 50 %, +0.0021 [+0.0018, +0.0025] at 75 %; false cells −3.1 [−5.1, −1.1] at 25 %, with
intervals that include zero later. The gain grows with birth time at D (cells matched in both arms: +0.0019
[+0.0014, +0.0023] born before frame 4,800, +0.0055 [+0.0041, +0.0069] after) and is gone at F.

**Cost of LB1** (sims): Discover +28.8 s [+24.5, +33.0] on 292 s (+10 %), CPU +27.8 s [+23.7,
+31.9], peak memory +0.67 GB [+0.50, +0.84].

**Rates 0.5–2.** At F, rate 2 − rate 0.5 is equivalent (matched +1.15 [−0.94, +3.24], bitten −0.008
[−0.030, +0.013]), and rate 2 − rate 1 is equivalent; rate 1 − rate 0.5 is inside every line but
bitten share, whose interval (−0.009 [−0.031, +0.014]) crosses its line. Discover time: rate 1 − 0.5
+18 s [+12, +25], rate 2 − 1 +38 s [+33, +43]. During Discover the live footprint r rises slightly
with the rate (rate 2 − rate 0.5 at 50 %: +0.0018 [+0.0009, +0.0028] on static sims, +0.0018
[+0.0007, +0.0029] on motion sims).

## Conclusion

- A recording defaults to the Look-back level **Off**: its Final settle gives the same final results,
  and Discover is about 10 % faster with 0.7 GB less peak memory.
- A live stream defaults to **Standard**: its footprints are used before any Final settle, where
  Standard gives sharper footprints (most for late-born and dim cells) and cleaner separation of
  neighbours.
- Light and Thorough stay available: their final results equal Standard's; during Discover the
  footprints sharpen slightly with the rate, and Discover time grows with it.
