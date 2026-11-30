# The window settle in the app, headed Chrome (30 Nov 2026)

Question: with the three known gaps of #636 closed (projection, visit credit, timeout), is the window engine
(`settle.on_factors.engine: window`) faster than the frame engine in the app, at the same visits per frame?

## Verdict

**Still no.** After the cap, the pipelining and the sweep rule (part 2 below) the window engine is about **1.6–1.9×
slower** per settle frame than the frame engine on the workshop recording (median 73 against 129 settle fps), from
2.9×. The pipelining does what it should: the look-back solve is off the critical path. The window settle's wall is
now nearly all visits: 6,960 visits × 44.6 ms ÷ 1.25 busy slots is about 248 s of 255 s. Two things make them slow,
and neither is understood yet:

- within a window about 1.25–1.31 of 4 visit slots are busy, because a free slot finds every tile left due blocked by
  a visit out (about 5,000 times a run, from the first window on);
- a window visit costs 41–45 ms on the visit worker against 24 ms, with jobs of 8.1–8.2 MB against 5.7–5.9 MB.

The frame engine, under the same `takeJob` rule, keeps 3–4 visits in flight for most of its settle. Why the window
engine's visits block each other and carry more is open; see "What is left" in part 2.

On the motion sim (`v3_motion_s5`) the window engine is **1.26–1.44× faster**, so the workshop's slow visits are
specific to that recording.

Part 1 (below, first measurement): 2.9× slower, phases serial per window.

## Setup

- Branch `perf/settle-window-app` (commit 7cdefc34, wasm md5 71bbba45), stacked on #636 with the crop
  (`SettleCrop`, 4a1c46cd).
- Headed Chrome, real GPU, Max, `memory-measure.mjs --single --headed --lookback --settle-engine frame|window`,
  4 visit workers, default settle pool, the default (factors). UI.lock held; one heavy slot through `heavy.sh`;
  the machine was shared with qc_eval lanes (load 8-17), so only ratios within a pair count.
- Runs, logs and scripts: `~/Projects/cala-data/runs/svd-app/` (`chrome/drive.log`). Summaries with
  `tools/cala-eval/stage0/settle_ports.py`.

## Workshop recording (23,711 frames), pair 1

| run      | Discover s | settle s | settle fps | frames fed | visit jobs per frame | cells | peak RSS GiB | windows by projection   |
| -------- | ---------: | -------: | ---------: | ---------: | -------------------: | ----: | -----------: | ----------------------- |
| `frame`  |        147 |      130 |      136.5 |     17,792 |                0.403 |   780 |         4.42 | n/a                     |
| `window` |        142 |      503 |       47.1 |     23,711 |                0.405 |   764 |         4.20 | 40 of 40, 86 px cropped |

- The window engine feeds every factor window the plan touches, whole (`windowPlan`): 23,711 frames against the
  frame engine's 17,792 (`settle.final.max_s`). Per frame it is still 2.9× slower.
- Where the time goes (work samples, slow worker 82 % idle): per window, the look-back solve (about 1.9 s round
  trip, 2.4 ms per frame by projection against 8.9 ms rebuild + solve in the frame arm) runs while no visit is out;
  then `observeWindow`; then the window's visits, with about 1.3 visit workers busy on average and a drain between
  all-due sweeps. Nothing overlaps across windows, because the next window is asked for only after the publish.
- The pair-2 window run overlapped another agent's Chrome on the same dev server; it is discarded and re-run.

## Smoke run (rule since replaced)

With the first credit rule (a window's credit left when no tile is due expires), the window engine made 0.17 visits
per settle frame at rate 0.4 (1,331 handed out, 1,734 expired): one all-due round per window cannot spend 600
frames' credit. The app now spends a window's credit within it (every tile made due again while credit is left),
which gives the rate's visits per frame (0.405 above).

## Part 2: cap, pipelining, sweeps (commits 31cea4aa, aa73d277)

Changes:

1. `windowPlan` takes whole windows under the frame plan's cap and level: `floor(cap / window)` windows spread over
   the recording. The workshop settle feeds 17,400 frames against the frame engine's 17,792.
2. As window k is taken up, window k+1 goes out with the library published last, which is the one after window
   k−1's visits (the start library for windows 0 and 1). The request carries the library, and the slow loop holds its
   version (`SlowLoop.holdLibrary`). Which library solves which window is fixed by the plan.
3. Without the repeatable barrier, the next sweep (`markAllDue`) starts once every tile was visited since the last
   one (`SlowLoop.sweepLeft`), without waiting for the visits out.

Setup: as part 1, `~/Projects/cala-data/runs/svd-app2/` (vite 5347), wasm 8f6fba93, commits aa73d277/e36075f2 (the
same code), ABAB, machine shared (load 9–39).

### Workshop recording, ABAB

| run        | settle s | settle fps | frames fed | visits/frame | cells | peak RSS GiB | visit ms (worker) | MB per job | mean visit slots busy |
| ---------- | -------: | ---------: | ---------: | -----------: | ----: | -----------: | ----------------: | ---------: | --------------------: |
| `frame` 1  |      137 |      130.2 |     17,792 |        0.400 |   786 |         4.56 |              24.0 |       5.73 |                  2.72 |
| `window` 1 |      255 |       68.1 |     17,400 |        0.400 |   776 |         4.25 |              44.6 |       8.17 |                  1.25 |
| `frame` 2  |      140 |      127.1 |     17,792 |        0.400 |   804 |         4.54 |              24.0 |       5.92 |                  2.73 |
| `window` 2 |      223 |       78.1 |     17,400 |        0.400 |   804 |         4.24 |              40.9 |       8.10 |                  1.31 |

- **Window is 1.6–1.9× slower** (median settle fps 73 against 129); part 1 was 2.9×. All 29 windows went by projection.
- An intermediate run (`p-ws-*-1`, commit 31cea4aa: changes 1 and 2, and a first re-mark rule, "every tile made due
  again once none is due"): `frame` 142 s, `window` 261 s, `end.take.blocked` 5,383 with some tile always due. The
  sweep rule (change 3) did not help either (255 and 223 s, about 5,000 blocked per run). It is kept because it does
  not wait on blocked tiles, but it is not a fix.
- **The pipelining works.** Look-back worker 0 solves a window in 1.56 s round trip while the window before is
  observed and visited; nothing waits on it.
- **What is left: the visits.**
  - Concurrency: within a window, mean 1.25–1.31 visit slots are busy of 4 (time-weighted). About 5,000 times a run a
    free slot finds every tile left due blocked by a visit out (the zones overlap), at an even rate from the first
    window. The frame engine has 3–4 visits in flight for about 84 of its 137 s under the same `takeJob` rule; its
    visit-worker utilisation is also about 1.25 (7,116 × 24.0 ms ÷ 137 s), limited by its credit, not by blocking.
  - Cost: a window visit takes 41–45 ms on the visit worker against 24 ms, and its job is 8.1–8.2 MB against
    5.7–5.9 MB. The window arm's jobs start at 6.9 MB in its first 720 visits (the frame arm: 5.4 MB) and grow to
    9.4 MB; the frame arm's stay at 5.6–5.9 MB.
  - Not measured: zone area and cells per job per `takeJob` in both arms. That is the first thing to measure next:
    whether window zones are larger (more cells per zone, or larger cell boxes in the slow loop), or whether the
    all-due sweep order packs the zones worse than the frame engine's evidence-driven due set.
  - Serial per window on the slow worker: `observeWindow` 0.75–0.84 s (visit workers idle meanwhile), finalize and
    checkpoint about 0.2 s.
- **Quality proxy** (median cosine of matched footprints after the settle, run to run):
  - frame vs frame: 0.9783 (671 matched);
  - window vs window: 0.9633 (673);
  - frame vs window: 0.9636–0.9674 (655–677).

  So the window settle lands farther from the frame settle than two frame runs from each other, and its two runs
  agree less with each other. Part 1's serial window run (23,711 frames fed) against the frame run: 0.9700. Fewer
  frames fed and the one-window-older library are confounded here. A paired native `qc_eval` check of the library
  rule was not run, so quality is not shown to be within the #636 margins.

- Cells: `window` 776 and 804, `frame` 786 and 804.

### Motion sim `v3_motion_s5` (9,600 frames, every frame fed), ABAB

| run        | settle s | settle fps | visits/frame | cells | peak RSS GiB | visit ms | MB/job | mean slots busy |
| ---------- | -------: | ---------: | -----------: | ----: | -----------: | -------: | -----: | --------------: |
| `frame` 1  |       44 |      219.3 |        0.400 |   802 |         3.58 |     22.3 |   4.87 |            3.59 |
| `window` 1 |       35 |      275.5 |        0.400 |   794 |         3.30 |     19.2 |   4.86 |            2.35 |
| `frame` 2  |       47 |      204.7 |        0.400 |   801 |         3.56 |     23.8 |   4.91 |            3.41 |
| `window` 2 |       32 |      295.4 |        0.400 |   800 |         3.61 |     18.2 |   4.85 |            2.43 |

- **On the sim the window engine is 1.26–1.44× faster** (median 285 against 212 settle fps). Its visits cost less
  than the frame engine's (18–19 against 22–24 ms) with jobs of the same size, and it is blocked about 1,150 times a
  run. So the workshop's slow, large and blocked visits are specific to that recording (denser, about 800 cells on
  600 × 600 px), which fits the open question above.
- Agreement after the settle: frame vs frame 0.9989, window vs window 0.9982, frame vs window 0.9982–0.9984.
