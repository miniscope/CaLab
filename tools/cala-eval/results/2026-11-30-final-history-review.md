# History review: 2x faster scan and a final review before the Final settle (V4, 20 min)

## Scan speed (native, single thread, V4 20 min, 40 windows)

Lanczos instead of 60 power iterations for each half's leading pattern, and vectorised sums. Same candidates on
both arms of `2026-11-30-history-review-offset-grids.md` (gain z within 0.1).

| factors | before | after |
| ------- | -----: | ----: |
| offset  |  354 s | 169 s |
| plain   |  189 s |  97 s |

## In the browser (headless system Chrome, M1 Max, 10 cores)

`memory-measure.mjs --single --lookback --chrome` on `real_v4/v4_dataverse_20min` (APFS clones plus a 20 fps
`metaData.json`), the app's defaults; the last arm with `?review=0`. Run folder:
`/Volumes/Extreme SSD/runs/review-final-20261130/`.

| arm             | Discover | final review                  | final library | peak footprint | peak worker WASM | cells |
| --------------- | -------: | ----------------------------- | ------------: | -------------: | ---------------: | ----: |
| review on       |  193.5 s | 53.8 s, 27 windows, 4 workers |         551 s |         5.1 GB |           3.8 GB |   820 |
| review on (rep) |  196.1 s | 51.8 s, 26 windows, 4 workers |         580 s |         5.4 GB |           3.7 GB |   821 |
| `?review=0`     |  227.2 s | –                             |         556 s |         3.9 GB |           2.5 GB |   807 |

- With the review on the run ends with 13-14 more cells (+1.7 %), in line with the 10-11 candidates of the native
  review of a finished run.
- Discover is not slower with the review on (one `?review=0` run, so the 30 s difference is within run-to-run
  spread). On 10 cores the review's core costs no visit worker (they are capped at 4).
- The final review adds about 53 s before the Final settle; the run's end moved within the spread (551-580 s vs
  556 s). It found no new cell here: the periodic reviews had found them. It covers the last 26-27 windows (the
  review's 3 GB budget at about 110 MB of factors per 600 px window).
- Memory is the cost: the review worker holds the factors (about 1.3 GB more WASM, 1.2-1.5 GB more peak footprint).
- A 6,000-frame V4 run (9 windows): final review 36.7 s over 4 workers, 0 candidates.
- Not measured: a machine below 10 cores (one visit worker fewer), and a recording with cells that start late (what
  the final review is for).

## Bounded history: nothing kept between reviews (same day, later)

Each review now reads the factor files of the last 10 min (`REVIEW_HISTORY_S`) from OPFS, scans them in 4 bands one
after another (each band keeps only its rows' tiles) and frees them; the final review covers the same 10 min. Same
browser setup, review on:

| run                 | Discover | reviews done by Discover's end                          | final review           | peak footprint | peak worker WASM | cells |
| ------------------- | -------: | ------------------------------------------------------- | ---------------------- | -------------: | ---------------: | ----: |
| bounded             |  245.1 s | (not logged)                                            | 38.6 s, 20 windows     |         4.2 GB |           2.9 GB |   806 |
| bounded (rep)       |  205.2 s | 1 (8 windows, 82 s, 9 candidates), 2 skipped, 1 running | 37.8 s, 20 windows     |              – |                – |   792 |
| `?review=0` (above) |  227.2 s | –                                                       | –                      |         3.9 GB |           2.5 GB |   807 |
| all history (above) |    194 s | (not logged)                                            | 52-54 s, 26-27 windows |     5.1-5.4 GB |           3.8 GB |   820 |

- Memory: +0.3 GB peak over `?review=0` (was +1.2-1.5 GB), and it no longer grows with the recording.
- A periodic review takes about 2 s per window per band in the browser (82 s for 8 windows in 4 bands; a 20-window
  review about 150 s). A recording replayed at about 6x real time (20 min in ~200 s) finishes about one periodic
  review before Discover ends; in a live recording (real time) a review every 8 windows (4 min) keeps up.
- Cell counts differ by up to 29 between runs of the same settings (792-821), more than the review's gain, so these
  single runs do not measure what it adds. Natively, on the qc_eval library, the last 10, 20, 27 and 40 windows give
  11, 29, 48 and 10 candidates (not checked against Minian/CaImAn).

## Periodic reviews on a band pool (same day, later)

The main thread runs each review in 8 row bands over band workers, at most `reviewWorkers` at a time while Discover
runs (logical cores − 8, 1-4: 2 here), and each band keeps only its rows of every tile (weights applied). The final
review uses the same pool with 4 workers. Same browser setup, review on:

| run         | Discover | periodic reviews by Discover's end                          | final review       | band bytes | peak footprint | peak worker WASM | cells |
| ----------- | -------: | ----------------------------------------------------------- | ------------------ | ---------: | -------------: | ---------------: | ----: |
| band pool   |  217.1 s | 2 done (last: 20 windows in 62 s), 14 candidates, 2 skipped | 26.3 s, 20 windows |     134 MB |         4.3 GB |           2.5 GB |   824 |
| one worker  |  205.2 s | 1 done (8 windows in 82 s), 9 candidates, 2 skipped         | 37.8 s, 20 windows |     196 MB |              – |                – |   792 |
| `?review=0` |  227.2 s | –                                                           | –                  |          – |         3.9 GB |           2.5 GB |   807 |

- A 20-window review takes 62 s on 2 workers (about 150 s before on one), and the final review 26 s on 4 (38 s).
- A band holds 134 MB for 20 windows (cropped to its rows) instead of about 490 MB.
- Discover's time stays within the run-to-run spread (194-245 s across all review-on runs).
