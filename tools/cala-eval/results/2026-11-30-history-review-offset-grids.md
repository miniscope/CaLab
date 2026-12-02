# History review on offset-grid factors (V4, 20 min)

The history review now reads blended tilings: each tile's spatial factors are weighted by its blending
weights, so it runs on the offset-grid factors the app writes by default.

**Setup:** `qc_eval real` on `real_v4/v4_dataverse_20min` (600 x 600, 23,711 frames, `--motion --fps 20`), two
arms that differ only in `--factors-tiling plain|offset`. Both ended with the same library (775 cells,
`footprints.bin` byte-identical). Then `history_review <run> --threads 8` on each arm's 40 factor windows.
Runs: `processed/cala_residual_history/review_tiling_{plain,offset}`.

| arm    | factors | review time (8 threads) | candidates | on a Minian/CaImAn unit (<= 6 px) |
| ------ | ------: | ----------------------: | ---------: | --------------------------------: |
| plain  |  666 MB |                  38.6 s |         11 |                                11 |
| offset |  1.3 GB |                  81.6 s |         10 |                                10 |

- All 10 offset candidates are plain candidates (within 3 px), with nearly the same gain and event z.
- The one plain-only candidate (426, 348) sits at gain z 5.21, just above the threshold of 5.
- Offset costs about 2x: twice the factor bytes and 2.1x the scan time (both grids' tiles under each patch).
  The review worker's 3 GB cap holds about 45 min of 600 px offset history before it drops old windows.
