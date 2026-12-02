# History review on vs off, against ground truth (sims, in the browser)

The question from #667's review: are the extra cells of a run with the history review real cells or false positives?

## Setup

- Build: `perf/history-review-speed` (#667: offset-grid factors, bounded 10 min history, band pool, final review).
- `memory-measure.mjs --single --lookback --chrome`, headless system Chrome, M1 Max (10 cores), the app's defaults.
  `off` is `?review=0`. Each run ends with the final library (`<tag>-final.json`); `on2` runs also log every
  candidate passed to the slow loop (`?debug`, `__cala.reviewed`, `<tag>-reviewed.json`).
- Sims: minisim `static_s5`-`s9` (the `tools/cala-eval` arm, 8 min, 600 px, 20 fps, 646-668 GT units), paired by
  seed; and the challenge set `synth_v4_chal_late` (15 min, 461 units, 80 of them start firing from 40 % of the
  recording on), one seed.
- Scoring: `review_app_score.py`. A cell's weighted centroid is matched one to one to a GT unit's footprint centroid
  within 5 px (0.5 d): `tp` (detectable unit), `faint` (undetectable), `dup` (no free unit, one taken nearby),
  `false` (none). A candidate is `real` within 5 px of a detectable unit, `new` when the off run's library has no
  cell on that unit. The late set's truth sits 4.2 px off the frame (a motion margin); the scorer moves it by the
  median offset.
- Another Chrome run (the built-in example recording) shared the machine for part of the runs; timings are not
  compared here.
- Runs: `/Volumes/Extreme SSD/runs/review-quality-20261201/`.

## Candidates: real cells, found earlier rather than additionally

| set                  | candidates | real | false (kept as a cell) | new (not in the off run's library) |
| -------------------- | ---------: | ---: | ---------------------: | ---------------------------------: |
| static s5-s9 (`on2`) |         35 |   34 |                  1 (1) |                                  0 |
| late s11             |         16 |   13 |                  3 (1) |                       1 (not kept) |

- 47 of 51 candidates lie on a real cell. 2 false candidates ended as cells.
- Almost none is a cell the run without the review misses by its end: the review adds them minutes earlier, and
  Discover finds them later anyway. On these sims the review does not change which cells a run ends with.

## Final libraries, paired on - off (mean ± 95 % t-CI, n = 5)

| static s5-s9 | cells      | tp         | dup        | false      | recall         |
| ------------ | ---------- | ---------- | ---------- | ---------- | -------------- |
| `on`         | +5.2 ± 3.1 | +0.4 ± 3.4 | +2.4 ± 3.1 | +2.4 ± 3.9 | +0.06 ± 0.52 % |
| `on2`        | +1.0 ± 6.5 | +0.8 ± 6.3 | +1.6 ± 1.9 | -1.4 ± 3.1 | +0.12 ± 0.96 % |

Late set, one run each: off 343 cells (tp 269, false 56, recall 67.6 %), on 344 (tp 281, false 41, recall 70.6 %).

- Static sims: no change in real or false cells beyond run-to-run noise (two review-on replicates disagree by more
  than their mean). The +13-14 cells of the V4 runs (`2026-11-30-final-history-review.md`) are within the same
  noise there (792-824 cells across identical runs).
- Late set: +12 real and -15 false cells with the review on; one seed, one run, so not significant. This is the
  case the review is for.

## Also found

The final review's log line and run status read 0 candidates even when it passed some: it counted the array after
`apply` had transferred it to the slow worker. Fixed (counted first); `final-review.test.ts` now transfers as the
slow client does.

## Late-starting cells, five seeds (same day, later)

Four more seeds of the late challenge session (MiniMe `write_session`, `grin_v4` with `late_active=80`,
`late_active_start=0.4`, 15 min, seeds 21-24, `/Volumes/Extreme SSD/datasets/synthetic/synth_v4_chal_late_s<seed>/`),
with seed 11 above: 80 detectable cells start firing at frame 7,200 (6 min). One off and one on run per seed, this
branch with the progress-based final review limit; the safari e2e session shared the machine for part of it. The
scorer reads `truth.npz` and also scores the late cells (`late_tp`, `late_recall`). Scores:
`/Volumes/Extreme SSD/runs/review-quality-20261201/late/score.txt`.

| seed | off tp / false / late found | on tp / false / late found |
| ---- | --------------------------- | -------------------------- |
| 11   | 269 / 56 / 66               | 281 / 41 / 67              |
| 21   | 281 / 51 / 71               | 280 / 57 / 72              |
| 22   | 271 / 50 / 67               | 269 / 41 / 64              |
| 23   | 260 / 44 / 65               | 267 / 45 / 64              |
| 24   | 267 / 36 / 70               | 273 / 41 / 70              |

Paired on - off (mean ± 95 % t-CI, n = 5): real cells +4.4 ± 7.3, false -2.4 ± 11.4, late cells found
-0.4 ± 2.1 (late recall -0.5 ± 2.6 %).

- **The review does not find more late cells.** Without it, Discover already finds 81-89 % of them (65-71 of 80).
- Candidates: 71, of them 64 real, 1 faint, 6 false (3 ended as cells). 9 real ones are cells the off run's library
  lacks, 7 of them kept: about 1.4 recovered cells per run, and 0.6 false ones. 8 of the 9 are early cells, not late
  ones; the one late one was dropped on probation.
- The final review found candidates on every seed (1-5), so its count fix shows.

## Verdict

On ten sims (five static, five with late cells) the history review's candidates are mostly real (90-97 %), but the
final libraries do not change beyond run-to-run noise: no gain in real cells, false cells or late-cell recall. Its
one measurable effect is finding some cells earlier, and occasionally (about 1.4 per run) one the run would miss, at
about 0.6 false cells per run.

## Open

- Whether the review should run by default (#660): on these sims it costs about +0.4 GB peak and a short wait before
  the Final settle, and does not change the final library.
