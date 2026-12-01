# Where Discover's cost of the GPU factors goes, 30 Nov 2026

Question: with factors on (a recording's default since #620), Discover was 26 % slower on the workshop recording
(`2026-11-29-factors-default.md`, section 6: 141 s against 112 s). That note blamed contention between the
compressor and Discover's own GPU and CPU work but did not check it. Where does the time go, and can it be removed
cheaply?

## Answer

- **It is not contention.** All of the extra time is on the trace stage (stage C), Discover's slowest stage. The
  stages before it (frame read, motion on the GPU) cost the same per frame in both arms. The trace solve is the same,
  and the trace stage waited for room in the GPU's ring for less than 0.01 ms per frame.
- **About 85 % of it is the FOV images.** A run whose Extract may read factors builds the field of view's mean and
  max images in Discover, because Extract on factors replays no frames. This came in with #594 (29 Nov), after the
  25 Nov gate that measured +4–5 %, which is why the cost rose five-fold. The two JavaScript loops
  (`FovProjector.addRegistered` / `addOutput`) took 0.91–1.07 ms per 600 x 600 frame on the trace stage.
- **The rest is the copy to the compressor** (`CompressFeed.push`: `slice` and `postMessage` of each batch), at
  0.13–0.16 ms per frame.
- **Fix (this PR):** the two loops run in WASM (`FovAccumulator`, branchless so `+simd128` vectorizes them), with
  the same per-pixel rules and frame order. The images, and so every result, are bit-identical.
- **Measured:** on the workshop recording Discover took 134 s with the fix, 149 s on main and 122 s with factors
  off: factors' cost falls from +22 % to +10 % of Discover (on sim 6: from +22 % to +6 %). The FOV images fall from 0.90 to 0.25 ms per frame on the
  trace stage (0.99 to 0.29 on a sim).
- **What is left** of factors' cost in Discover, about 0.4–0.5 ms per frame on the trace stage, takes design
  changes, not cheap fixes. In descending order: the FOV images' remaining 0.25 ms, mostly the two copies of each
  batch into WASM memory (fusing them into the back half's WASM call, which holds the frames already, would remove
  them); the feed's copy, 0.15 ms (see below); and the larger cell set the workshop runs found with factors on.

## Method

- Local Chrome 156 on the M5 Max, headed, with the real GPU (WebGPU). Dev server of each build;
  `apps/cala/scripts/memory-measure.mjs --single --headed --lookback`, Max, with a fresh profile per run. Each run
  stopped at Discover's last frame (a local `--stop-at-frames`), and Discover's time is the in-page probe's.
- **Arms:** `D` = main `f6ee6b6b`, default (GPU factors); `R` = `?factors=0`; `P` = this PR, default.
- **Data:** sims `motion_s5` and `motion_s6` (`sims-gt110`, 600 x 600, 9,600 frames), and the workshop recording
  (23,711 frames, 600 x 600, 20 fps), two runs each.
- **Stage split:** a local diagnostic patch (not in this PR; `~/Projects/cala-data/runs/compress-contention/diag.patch`)
  sums, per batch, each stage's busy time, and on the trace stage the trace solve (swap + solve + forward), the
  projector's two calls, the copy to the compressor, and the wait for room in the GPU's ring.
- **Load:** the machine was shared with other agents' evals (load average 12–35 at the starts), and the runs went
  through `heavy.sh` and `UI.lock`. The arms alternate within each recording. Whole-run Discover times at Max are
  noisy under that load, so the per-stage timers carry the attribution.

## Before: where the time goes (main `f6ee6b6b`)

ms per frame. A = frame read and front half, B = motion, C = the trace stage. "solve" is swap + solve + forward;
"rest" is the remainder of C (imaging sample, previews, state snapshots).

| run   | arm | Discover s |    A |    B |    C | C: solve | C: FOV images | C: copy to compressor | C: rest |
| ----- | --- | ---------: | ---: | ---: | ---: | -------: | ------------: | --------------------: | ------: |
| sim 6 | D   |       44.3 | 2.91 | 2.98 | 4.40 |     3.02 |          0.92 |                  0.14 |    0.32 | 556 |
| sim 6 | P   |       38.6 | 2.93 | 2.98 | 3.79 |     3.09 |          0.25 |                  0.13 |    0.32 | 563 |
| sim 6 | R   |       36.4 | 3.01 | 3.12 | 3.52 |     3.21 |             – |                     – |    0.31 | 566 |
| sim 5 | D   |       47.2 | 3.15 | 3.24 | 4.65 |     3.17 |          0.99 |                  0.15 |    0.34 |
| sim 5 | R   |       40.5 | 3.46 | 3.51 | 3.89 |     3.54 |             – |                     – |    0.35 |
| sim 6 | D   |       50.9 | 3.43 | 3.43 | 5.06 |     3.47 |          1.07 |                  0.16 |    0.36 |
| sim 6 | R   |       40.2 | 3.42 | 3.44 | 3.87 |     3.52 |             – |                     – |    0.35 |
| ws 1  | D   |      161.7 | 3.17 | 3.15 | 6.69 |     5.20 |          0.98 |                  0.16 |    0.35 |
| ws 1  | R   |      124.4 | 2.92 | 3.03 | 5.14 |     4.82 |             – |                     – |    0.32 |

The sim 5 rows come from the after-fix batch, because the first sim 5 pair overlapped a WASM build on the same
machine. The first pair said the same: 45.4 s against 36.5 s, with the FOV images at 0.94 ms per frame.

- Discover with factors against without: +17 % and +27 % on the sims and +30 % on the workshop recording,
  one pair each (with the first sim 5 pair: +24 %). This confirms the 29 Nov figure. Wall time at Max under this
  load swings by several percent between runs, so the timers below carry the attribution.
- The trace stage's own work apart from the solve (C minus solve) is 1.13, 1.24 and 1.17 ms per frame higher with
  factors on. The FOV images plus the copy come to 1.14, 1.23 and 1.14 ms. That is all of it.
- On the workshop recording the solve is also 0.38 ms per frame higher with factors on. That run ended Discover with
  797 cells against 770, as the 29 Nov runs did (779–799 against 764–766). That is a difference in the cells Max
  found, not in the cost of the route.
- A second workshop pair of this batch (D 149.1 s, R 140.2 s) is left out: its file run may have overlapped another
  agent's headed-Chrome check.

## After: main against the fix (triplets, back to back)

Each recording ran main (`D`), this PR (`P`), both with factors on, and the PR with `?factors=0` (`R`), one after
the other under one `UI.lock` hold. The workshop triplet ran at load average 8–11.

| run   | arm | Discover s |    A |    B |    C | C: solve | C: FOV images | C: copy to compressor | C: rest | cells |
| ----- | --- | ---------: | ---: | ---: | ---: | -------: | ------------: | --------------------: | ------: | ----: |
| ws 1  | D   |      148.9 | 2.85 | 2.89 | 6.16 |     4.80 |          0.90 |                  0.14 |    0.33 |   807 |
| ws 1  | P   |      134.0 | 2.90 | 2.94 | 5.52 |     4.79 |          0.25 |                  0.15 |    0.33 |   782 |
| ws 1  | R   |      121.6 | 2.78 | 2.94 | 5.03 |     4.71 |             – |                     – |    0.32 |   786 |
| sim 5 | D   |       47.2 | 3.15 | 3.24 | 4.65 |     3.17 |          0.99 |                  0.15 |    0.34 |   539 |
| sim 5 | P   |       45.4 | 3.56 | 3.60 | 4.44 |     3.61 |          0.29 |                  0.17 |    0.37 |   538 |
| sim 5 | R   |       40.5 | 3.46 | 3.51 | 3.89 |     3.54 |             – |                     – |    0.35 |   537 |

- **Workshop:** `P` is 10 % shorter than `D` (134.0 against 148.9 s). Against `R`, factors cost +22 % on main and
  +10 % with the fix. The trace stage's work apart from the solve falls from 1.36 to 0.73 ms per frame (`R`: 0.32).
- **Sim 6:** `P` is 13 % shorter than `D` (38.6 against 44.3 s); factors cost +22 % of Discover on main and +6 %
  with the fix.
- **Sim 5:** the FOV images fall from 0.99 to 0.29 ms per frame. The wall time (45.4 against 47.2 s) understates
  it: load rose during `P`, and its stages A and B and its solve are each about 13 % slower than `D`'s. So read
  this triplet by its timers.
- One triplet per recording, at Max under shared load. The timers are the evidence; the wall times are single
  pairs, not a CI. A second workshop triplet was not run.
- The same results by construction: the WASM accumulator follows the same per-pixel rules in the same frame order
  (the tests below compare bits), and nothing else in the run changed. The cell counts differ between runs because
  Max is not repeatable by design.

## Not changed, and why

- **The copy to the compressor** (0.13–0.16 ms per frame). The feed copies each batch because the batch is the
  stages' pooled buffer, which goes back to stage A. Sending the pooled buffer itself would change who owns it and
  when it comes back, which is a design change. Left as it is.
- **The GPU.** Motion (stage B) costs the same per frame with the compressor on, so the GPU queue shows no
  contention at this resolution.

## Files

- Runs: `~/Projects/cala-data/runs/compress-contention/` (`base/`, `after/`, `run1.sh`, `queue_*.sh`,
  `summarize.py`, `diag.patch`).
- Bit-identity: `crates/cala/src/preprocess/projection.rs` tests (the branchless loops against the plain rules, on
  NaN, ±inf, ±0, subnormals and f32 extremes), `apps/cala/src/__tests__/fov-projection.test.ts` (the projector
  against the plain TS rules, with sessions split inside a batch) and the existing `result-file.test.tsx` projector
  tests.
