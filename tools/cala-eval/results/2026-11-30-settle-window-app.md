# The window settle in the app, headed Chrome (30 Nov 2026)

Question: with the three known gaps of #636 closed (projection, visit credit, timeout), is the window engine
(`settle.on_factors.engine: window`) faster than the frame engine in the app, at the same visits per frame?

## Verdict

**No: in the app the window engine is about 2.9× slower per settle frame than the frame engine** on the workshop
recording (one clean pair so far). Every window goes by projection (the crop works), the visits per frame match
(0.405 against 0.403), memory is lower, but the settle runs its phases one after another per window.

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

## What would make the window engine fast in the app

1. Overlap the next window's solve with the current window's visits (look-back worker 0 is idle during visits). That
   solves a window with the library published one window earlier than `qc_eval` does, so it needs its own eval.
2. Keep the visit workers full within a window: re-mark tiles due before the workers drain, and find why the
   effective visit concurrency is about 1.3 of 4 (it is about 1.1 in the frame arm too).
3. Respect `settle.final.max_s` in `windowPlan` (whole windows up to the cap), so both engines feed the same frames.

## Not covered yet

Pair 2 of the workshop recording and the motion sim (`v3_motion_s5`) pairs: queued in the same run folder.
