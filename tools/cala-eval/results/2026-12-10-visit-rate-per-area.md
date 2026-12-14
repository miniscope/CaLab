# The visit rate per area (10 Dec 2026)

## Question

Discover's visit target is 0.15 tile visits per observed frame whatever the field. On a crop that
is many more visits per unit of tissue than on a full 600 x 600 field, and a small field cannot
hold them: visits cannot overlap and apply 32 frames after hand-out. Does a target scaled by the
field's area (target x tiled native px / 600 x 600) give a crop the cells a full-field run finds
in the same region?

## Setup

- Build: main `3b0c4c76` with the target set per run (`--params '{"discover":{"visit":{"target":R}}}'`).
  Headed Chrome, Metal GPU, Max speed, Look-back Off, 4 visit workers, `--single --extract`, one run
  at a time. Two runs with the same settings are bit-identical, so repeats give no spread; the spread
  is a floor of full-field runs at different targets.
- Recordings: workshop CA1 (600 x 600, 19.8 fps, 23,711 frames) and a hippocampal recording
  (600 x 600, 29.8 fps, 17,879 frames). Crops are 300 x 300 ffmpeg crops with a matching ROI in
  `metaData.json`: workshop centred (offset 150,150); the hippocampal recording centred, off-centre
  (40,230) and (250,40).
- Floor: full-field runs of the same recording at targets 0.10, 0.16, 0.17 and 0.15 (workshop, 4 runs,
  12 ordered pairs) and 0.13, 0.15, 0.17 (hippocampal, 3 runs, 6 ordered pairs).
- Scoring: both sides' footprints are clipped to the crop window before the unit-footprint cosine,
  so a cell cut by the crop edge is compared with the full-field cell cut the same way; greedy
  one-to-one at cosine >= 0.5, with a global shift estimated from a first pass. A cell is in a band
  by the distance of its own centroid to the window edge. Recall = matched share of the full-field
  cells in the band, precision = matched share of the crop's, F1 = (matched full + matched crop) /
  (full + crop cells in the band). Ranges are over the full-field references. The floor is every
  ordered pair of full-field runs scored in the same window the same way. Agreement with a full-field
  run is a proxy, not ground truth.

## Results

Workshop 300 x 300, cells 10 px or more from the edge (full field: 355 cells in the window):

| arm                  | crop cells | recall      | precision   | F1          |
| -------------------- | ---------: | ----------- | ----------- | ----------- |
| floor                |        355 | 0.839-0.903 | 0.839-0.903 | 0.856-0.879 |
| half, 0.01875        |        337 | 0.790-0.841 | 0.864-0.893 | 0.828-0.867 |
| **per area, 0.0375** |    **402** | 0.868-0.884 | 0.749-0.818 | 0.803-0.842 |
| twice, 0.075         |        412 | 0.811-0.861 | 0.706-0.769 | 0.764-0.806 |

- Quality moves with the rate; there is no flat region. Twice the per-area rate adds no recall and
  costs precision. Half has the best F1 and precision but its recall is below the floor. Per area is
  the recall end of a recall and precision trade.
- The full field moves the same way: a full-field run at 0.075 (half the per-area rate on the full
  reference) finds 642 cells against 721-772 at 0.10-0.17, recall 0.76-0.81 and precision 0.91-0.92
  against the other full-field runs in the window. A crop at a given rate per area behaves like the
  full field at that rate and keeps about 10 % more cells. This supports equal visits per area as
  the equivalence; it does not say 0.15 is the right full-field rate.
- Discover takes 68-71 s on the 300 crop at per area against 117 s for the full field (270-300 s with
  the unscaled 0.15).

Edge band, per area, matched on the crop's pixels only (workshop):

| band           | full cells |  crop cells | crop cells unmatched | floor | precision | floor precision |
| -------------- | ---------: | ----------: | -------------------: | ----: | --------- | --------------- |
| 10-30 px       |         85 | 116 (1.36x) |                29-39 |  7-17 | 0.66-0.75 | 0.81-0.92       |
| 30 px and more |        270 | 286 (1.06x) |                44-62 | 26-48 | 0.78-0.85 | 0.83-0.90       |

- Clipping both sides to the crop's pixels changes no figure by more than 0.01, so the excess is not
  an artifact of cut-off footprints: a small field finds extra cells within about 30 px of its edge.
  They hold more than half of the unmatched excess in a quarter of the window area. The extras are
  weak (median peak SNR 18 against 36 for matched cells in the band) and pass Extract QC (all of
  them in the band). Half the per-area rate brings the band to 91 cells and its unmatched cells to
  12-16, inside the floor.
- On the hippocampal recording the band excess is small: unmatched cells at 10 px and more are 14-20
  (centred), 17-26 (off-centre) and 9-11 (third crop) against floors of 9-18, 10-25 and 2-5.

Hippocampal recording, per area (0.0375), cells 10 px or more from the edge:

| crop                | full cells | crop cells | recall          | floor recall | precision   | F1          | floor F1    |
| ------------------- | ---------: | ---------: | --------------- | ------------ | ----------- | ----------- | ----------- |
| centred             |        178 |        183 | 0.912-0.925     | 0.899-0.948  | 0.891-0.923 | 0.907-0.923 | 0.911-0.938 |
| off-centre (40,230) |        206 |        209 | **0.851-0.886** | 0.882-0.950  | 0.876-0.919 | 0.866-0.902 | 0.900-0.929 |
| third (250,40)      |         50 |         58 | 0.882-0.938     | 0.902-0.958  | 0.810-0.845 | 0.844-0.887 | 0.912-0.949 |

- The centred crop is inside the floor on recall; the third crop (50 cells, so one cell is 0.02)
  overlaps the floor's range; the off-centre crop is just under the floor on recall (0.851-0.886
  against 0.882-0.950) and below it on F1, with the full field's cell count (209 against 206). A
  crop's position moves recall by about 0.04, the size of the three-run floor's own range.
- On this recording half the per-area rate loses recall below the floor on all three crops (0.82-0.85,
  0.84-0.87, 0.80-0.81) and twice adds none (off-centre 0.86-0.90) at lower precision.
- Discover takes 35-58 s on the crops against 109 s for the full field.

## The rule on a full field with a masked rim

Discover tiles the bounding box of the FOV mask, so a full field whose rim is masked (the motion
correction's invalid edge) has fewer tiles and the rule lowers its rate: factor 0.909 (rate 0.136) on
the workshop recording and 0.944 (0.142) on the hippocampal one. Same recordings, default target,
the run before and after the rule (headed Chrome, same settings):

| recording   | cells before -> after | recall vs the other full runs, before -> after | F1 vs the other full runs, before -> after | floor recall, F1         |
| ----------- | --------------------- | ---------------------------------------------- | ------------------------------------------ | ------------------------ |
| workshop    | 768 -> 752            | 0.873-0.893 -> 0.860-0.892                     | 0.865-0.875 -> 0.869-0.873                 | 0.841-0.900, 0.860-0.869 |
| hippocampal | 326 -> 310            | 0.914-0.921 -> 0.877-0.915                     | 0.907-0.911 -> 0.896-0.923                 | 0.910-0.934, 0.922       |

The masked-rim fields lose 2 % and 5 % of their cells, a little recall on the hippocampal recording
(its low end 0.877 is just under the floor's 0.910) and nothing on the workshop recording (inside
the floor).

## Conclusion

Equal visits per area give a crop the cells of the full-field run over the same region at recall
inside or near the floor, in a third to a half of the time, with some weak extra cells near the
crop's edge. The rule is the default from this change; a full 600 x 600 field is unchanged and a
masked rim lowers its rate a little.
