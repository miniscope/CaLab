# Miniscope Zero, crop mode, in cala (6 Dec 2026)

Question: with the `miniscope-zero` preset (Python480, 4.8 µm pixels, measured 1.6×: 3.0 µm per pixel, point-spread σ
2.57 µm from the measured 6.05 µm FWHM, Sensor binning 1), what does cala find on two real crop-mode recordings, and
how does it agree with the Minian outputs published with them? Minian is a reference with missing and wrong cells, and
here it ran on its own preprocessing (pedestal, min-projection subtraction, despeckle, tophat, gain): this is
agreement, not recall.

## Setup

- Data: UCLA Dataverse doi:10.25346/S6PNI5WP, sessions WL25 (37,232 frames) and WL24 (38,092 frames), 200 × 200 px,
  8-bit, 20 fps (`--fps 20`, no `metaData.json`), already FFT-destriped. Files over 1 GB are OpenDML: `qc_eval`'s AVI
  reader now reads the standard indexes (before, it saw only the first 997 MB, 24,899 frames).
- `qc_eval real ... --motion --scope miniscope-zero` with the app's arm (fixed visit rate 0.15, look-back 2, Background
  settle 0.667, batch 8, settle batch 16, `--slow-seed 1`, no held-out frames, `--dump`), the whole recording in Discover
  and Extract on the file. Footprint 5.33 px (10 µm × 1.6 at 3.0 µm per pixel), σ 0.857 px. Two runs in parallel on
  one machine, release build.
- Scoring: `tools/cala-eval/zero_agree.py` (matching as in `binning_score.py workshop`: Hungarian on whole-frame
  footprint r; trace r on Minian `C` and cala's signed Extract trace, both high-passed by a 20 s moving mean).
  Minian's `A` is used unshifted; the matched count moves between 48 and 67 (WL25) and 8 and 16 (WL24) over shifts of
  -3..3 px in both axes, with no peak.

## Results

| session | frames | cells | cells passing QC | Minian units | matched r ≥ 0.5 | r ≥ 0.7 | median footprint r (≥ 0.5) | median trace r (≥ 0.5) | wall s | peak RSS GB |
| ------- | ------ | ----- | ---------------- | ------------ | --------------- | ------- | -------------------------- | ---------------------- | ------ | ----------- |
| WL25    | 37,232 | 408   | 242              | 154          | 55              | 20      | 0.664                      | -0.014                 | 1427   | 0.44        |
| WL24    | 38,092 | 98    | 25               | 81           | 14              | 4       | 0.608                      | 0.083                  | 725    | 0.26        |

Per Minian unit, the best trace r among cala cells whose footprint peak is within 4 px: WL25 has a cell near 70 of 154
units, WL24 near 18 of 81, and the median best trace r is about 0 (share ≥ 0.3: 0.03 and 0.06).

## What the figures show

`WL25` and `WL24` (max projection, cala footprints, Minian units): cala's footprints sit on the cells in the dense WL25
field. Odd: contours of small, noisy components fill the dim right and bottom-right corners and the top-right
corner (WL25), and a thin horizontal sliver at the top of WL24; the max projection has a bright bar at the top left
and a faint horizontal line near row 30 (stripe residue). In WL24 the brightest cells at the upper left carry no
cala footprint in the figure, and Minian units sit on cells where cala has none: the two sets differ more than
a shift explains.

Cala's motion estimate drifts by a median of +3.1 px (WL25) and +4.2 px (WL24) in y over the recording (max 6.6 and
7.6 px), so cala's frame (its start pose) is not Minian's (its own template); no integer shift of `A` was found that
aligns the two, and the raw video's first frames match Minian's max projection with a shift of 1 px or less.

## Conclusion

The preset runs the full pipeline on both recordings in crop mode in 12 and 24 minutes. Agreement with Minian is low
(0.36 and 0.17 of Minian's units matched at r ≥ 0.5), and the trace r is near zero even for footprint pairs at
r > 0.9, so a coordinate or time offset between the two outputs, not only different cell sets, has not been ruled out.
The cell count of WL24 (98, 25 passing QC) is a third of WL25's on a sparser field.

## Next

- Register cala's footprint frame to Minian's before matching (cala's motion trace gives the offset to frame 0; Minian's
  `motion.zarr` the offset to its template), then redo the match and the trace comparison.
- Look at WL24's missed bright cells and at the corner components (edge crop, a valid-region rule).
- A 2 × 2 subsampled Zero recording is refused (cells 2.7 px at 6 µm per pixel); supporting it is a separate evaluation.
