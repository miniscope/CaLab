# Discover's look-back on the factors, Background settle off (9 Dec 2026)

Discover's need-driven look-back re-reads past frames to refine footprints. It read the recording file. Under the
factor route a recording is compressed into windowed low-rank factors (600-frame windows) as Discover reads it, so
look-back can read frames rebuilt from the factors instead: closed windows from their factor files, the open window
from the compressor's quantized frames (the input the window will be compressed from). The same switch is what a
live stream needs, since it has no file. Background settle (an extra re-read dose while Discover runs below Max)
was measured on the same sims and dropped.

## Answers

- **Look-back 1 on factors is equivalent to look-back 1 on the file.** 10 sims, slow seed 1, factors − file (mean
  [95 % t-CI]): matched cells +1.1 [−2.3, +4.5], false cells −1.9 [−5.3, +1.5], recall +0.0014 [−0.0028, +0.0056],
  median trace r +0.0003 [−0.0002, +0.0008]. About 5 % of the look-back frames came from the open window.
- **Background settle on factors costs the dimmest cells.** Matched −3.4 [−6.2, −0.6], false +3.6 [−0.3, +7.5],
  footprint r of the cells with SNR < 3 −0.003. It is not kept.
- **Real recordings** (workshop CA1, a 10_43_21 hippocampal recording; slow seeds 1 and 2): switching the look-back
  source between file and factors changes the cell set less than switching the slow seed (cells in both runs of one
  arm and neither of the other on workshop CA1: 14 / 17 between the arms against 30 / 36 between the seeds), and agreement with the
  Minian reference is unchanged.
- **Discover is faster without Background settle.** In qc_eval, look-back 2 with Background settle (the shipped arm
  before this change) against look-back 1, both on the file: Discover +277 s [+228, +326], matched +1.0 [−2.4, +4.4],
  false −4.1 [−8.8, +0.6]. On factors, Discover's wall time is 47 s [38, 57] more than look-back 1 on the file
  (qc_eval rebuilds frames from factors where it reads an uncompressed dump on the file route); the look-back
  work itself is 28 s less. The paired gate of this change is the next point.
- **Gate: main against this change** (main: look-back 2 on the file with Background settle 0.667 frames; the change:
  no look-back flags, so its defaults, look-back 1 on factors), 10 sims, slow seed 1, change − main: matched
  −1.9 [−4.6, +0.8], false −0.1 [−2.2, +2.0], false passing QC +0.2 [−1.7, +2.1], recall −0.0025 [−0.0058,
  +0.0009], median trace r +0.0005 [+0.0001, +0.0009], Discover −92 s [−105, −79] (421 s → 330 s), Final settle
  +3 s [−2, +8]. Look-back frames per run 28,457 → 19,048 (the Final settle's 9,600 included), 8,937 from written
  windows and 511 from the open window on every sim. qc_eval's peak memory is 1.4 GB higher on factors: it keeps
  its own factor dump for look-back (the app reads the factor files it already writes).
- **The look-back default is 1 re-read frame per Discover frame** (`lookback.rate`; it was 2). On the file, look-back
  2 against 1: matched +0.0 [−3.5, +3.5], false +1.2 [−2.4, +4.8], Discover +37 s.
- A longer horizon (600 s against 150 s) lowered matched cells by 2.5 [−4.6, −0.4]; the horizon stays 150 s.

## Setup

- Sims: `v3_static_s5`–`s9` and `v3_motion_s5`–`s9` (600 px, 9600 frames), slow seed 1 (seed 2 where stated).
- qc_eval with the app's arm and `--lookback 1`; the source is `--lookback-source factors` (the default) or `file`.
  Background settle arms add `--csettle 0.667 --csettle-mode frames`. Scoring: `binning_score.py score` and
  `paired`.
- Real recordings: the same arms on the two recordings, cell sets compared by footprint overlap and against the
  Minian reference (a reference with missing and wrong cells, so agreement, not recall).
- The open window is served at each frame's own index: a frame whose window had closed by the time the request
  was taken reads that window's factors, any later frame the open window's quantized frames
  (`lookback_open_window_keeps_frames_at_their_index` in `qc_eval.rs`).
