# Discover's remaining cost of factors on the trace stage, 3 Dec 2026

Question: `2026-11-30-compress-discover-cost.md` left about 0.4–0.5 ms per 600 x 600 frame of factors' cost on the
trace stage (stage C, Discover's bottleneck) and named two cheap targets: the FOV images' two copies of each batch
into WASM memory, and the feed's copy of each batch to the compressor. How much of that do the two fixes remove, and
what is left?

## Answer

- **The FOV images:** the fused back-half call (`backTraceFramesRegistered`, `backTraceQcFramesRegistered`) folds
  each batch into its session's `FovAccumulator` from the copy of the frames it already holds: the mean before the
  back half, the max after it, the same loops in the same frame order. The images fall from 0.24–0.26 to
  0.17–0.18 ms per frame. What is left is the per-pixel work itself, not copies.
- **The copy to the compressor:** the compress worker hands each chunk's buffer back (`free`), and the feed writes
  later chunks into those buffers instead of allocating one per chunk (`slice`). The copy falls from 0.13–0.16 to
  0.04 ms per frame. Almost all of the old cost was the allocation, not the bytes: `postMessage` was 0.003 ms per
  frame before and after.
- **Together** the two parts fall by 0.17 ms per frame on the sim and 0.18 on the recording, and the trace stage by
  0.15 and 0.12: from 4.13 to 3.98 ms per frame on the sim (factors off: 3.68) and from 3.29 to 3.17 on the real
  recording (factors off: 2.84).
- **Discover's wall time:** on the sim, factors cost +11 % of Discover on main and +8 % with this PR (42.4 s, 41.3 s,
  factors off 38.1 s); an earlier batch, whose branch build also had the cache-blocked fold dropped below (same
  speed), gave +16 % and +9 %. On the real recording the change is
  within the noise of two runs: +12 % on main, +11 % with the PR (62.6 s, 61.8 s, factors off 55.7 s). There the
  trace stage is barely the slowest stage (frame read 3.0 ms, motion 3.0 ms, trace 3.2 ms per frame with the PR),
  so a cut in it moves the wall time less.
- **What is left** of factors' cost on the trace stage, 0.30 ms per frame on the sim and 0.33 on the recording: the
  FOV images' per-pixel loops (0.17), the copy into the compressor's buffers (0.04), and a trace solve that is
  0.06–0.1 ms per frame slower with factors on (the runs found a few more cells; not attributed further).
- **Same results:** the images and the factors are bit-identical by construction and by test (below); a paced,
  repeatable run on main and on this branch gives equal Extract digests (section "Run comparison").

## Method

- Local Chrome, headed, real GPU (WebGPU), M5 Max. Dev server of each build;
  `apps/cala/scripts/memory-measure.mjs --single --headed --lookback --every 2`, Max, fresh profile per run, each
  stopped at Discover's last frame (a local `--stop-at-frames`); Discover's time is the in-page probe's.
- **Arms:** `D` = main `9b13f2db`, default (GPU factors); `R` = main with `?factors=0`; `P` = this PR on
  `9b13f2db`, default. The PR was then rebased onto main `f2ae852f` (#724, factor windows cut at session starts;
  one merge conflict in `compress-feed.ts`, resolved by hand) and the unit tests rerun there; the timing runs and the
  run comparison were not repeated on the rebased tree. #724 leaves both recordings' windows as they were: 9,600 =
  16 x 600 frames, and 17,879 is not 1 more than a multiple of 600.
  Two runs each, alternating `D R P` then `P R D`, through `heavy.sh` and `UI.lock`. Load average 5–7 at the starts
  (other agents' work on the machine).
- **Data:** sim `sims-v3/v3_motion_s5` (600 x 600, 9,600 frames) and Samara's session `10_43_21` (600 x 600,
  17,879 frames), opened from an APFS clone of the folder.
- **Stage split:** the 30 Nov diagnostic patch (`~/Projects/cala-data/runs/compress-contention/diag.patch`) plus
  local timers, none in this PR: the feed's chunk copy split into the copy and `postMessage`, and on `P` a
  `performance.now()` timer around the two folds inside the WASM call (`fold_around`), since the FOV images no
  longer have a JavaScript call of their own. On `P`, "solve" is the fused call minus that timer. The exact local
  edits of each measurement tree are `diag-base-full.patch` (against main `9b13f2db`) and `diag-pr-full.patch`
  (against the branch's files at `b8da5e47`, the branch on `9b13f2db`) in the run folder.

## Results (ms per frame; A = frame read and front half, B = motion, C = the trace stage)

| run   | arm | Discover s |    A |    B |    C | C: solve | C: FOV images | C: copy to compressor | C: rest | cells |
| ----- | --- | ---------: | ---: | ---: | ---: | -------: | ------------: | --------------------: | ------: | ----: |
| sim 1 | D   |       41.7 | 2.84 | 3.32 | 4.05 |     3.38 |          0.24 |                 0.129 |    0.31 |   788 |
| sim 2 | D   |       43.1 | 2.91 | 3.40 | 4.20 |     3.51 |          0.25 |                 0.134 |    0.31 |   787 |
| sim 1 | P   |       41.6 | 2.96 | 3.41 | 4.01 |     3.48 |          0.17 |                 0.038 |    0.32 |   790 |
| sim 2 | P   |       40.9 | 2.89 | 3.36 | 3.95 |     3.43 |          0.17 |                 0.038 |    0.31 |   800 |
| sim 1 | R   |       37.9 | 2.79 | 3.28 | 3.67 |     3.37 |             – |                     – |    0.30 |   791 |
| sim 2 | R   |       38.2 | 2.89 | 3.34 | 3.69 |     3.39 |             – |                     – |    0.30 |   783 |
| rec 1 | D   |       62.0 | 2.97 | 2.93 | 3.26 |     2.57 |          0.25 |                 0.139 |    0.30 |   327 |
| rec 2 | D   |       63.1 | 2.94 | 2.93 | 3.32 |     2.62 |          0.25 |                 0.141 |    0.31 |   335 |
| rec 1 | P   |       62.6 | 3.09 | 3.03 | 3.22 |     2.68 |          0.18 |                 0.038 |    0.32 |   338 |
| rec 2 | P   |       61.0 | 3.00 | 2.95 | 3.12 |     2.62 |          0.17 |                 0.037 |    0.30 |   342 |
| rec 1 | R   |       56.5 | 2.99 | 2.88 | 2.84 |     2.54 |             – |                     – |    0.30 |   335 |
| rec 2 | R   |       54.9 | 2.87 | 2.82 | 2.84 |     2.55 |             – |                     – |    0.29 |   335 |

- The copy's split: on main 0.126–0.138 ms per frame in `slice`, 0.003 in `postMessage`; with the PR 0.035 in the
  write into a returned buffer, 0.002 in `postMessage`.
- Two earlier batches on the sim: with the FOV fold alone (no buffer reuse), the FOV images fell from 0.24–0.25 to
  0.17 ms per frame and the copy stayed at 0.14, and Discover did not move beyond noise (D 42.1, 43.7 s; P 42.5,
  42.9 s; R 39.3, 38.4 s). With both changes and a cache-blocked fold (not kept, below): D 45.1, 42.9 s; P 41.8,
  40.5 s; R 38.0, 37.8 s; the trace stage's parts as in the table.
- Two runs per arm at Max under shared load: the stage timers carry the attribution; the wall times are pairs, not
  a CI. Cell counts differ between runs because Max is not repeatable by design.

## Run comparison

Main and this branch (each with the local timers), one run each on the sim with Discover, Final settle and Extract,
repeatable (`?debug&repeatable=1`) at a 60 fps target (`memory-measure.mjs --extract --pacefps 60`). Both kept
their guarantee (`lostAt` null). The Extract digests (FNV-1a of the cell ids, the footprints, the traces and signed
traces, and, added locally, the FOV mean and max images) are equal: 786 cells, library version 109, Extract on
factors (`source: factors`), so the factors Extract read gave the same traces bit for bit.

At a 150 fps target both runs lost the guarantee near frame 200 (the fast loop dropped a batch while the machine was
busy) and their libraries differ; their FOV images were equal all the same, as Discover's frames do not depend on
the slow loop. A pair at Max (not repeatable by design) differed in everything, the images included.

## Tried and not kept

- **A cache-blocked fold** (each block of 2,048 pixels taking every frame of the batch before the next block, so
  the running images are read once per batch): bit-identical, but the FOV images stayed at 0.16–0.17 ms per frame,
  so the loops are not limited by memory traffic. Dropped.
- **Transferring the stages' pooled frame buffer** to the compress worker instead of copying it: Stage C still reads
  the batch after the solve (imaging sample, previews), a batch can be cut into two chunks at a window boundary,
  and the stage's credits would then wait on the compress worker's queue. Not attempted.

## Tests

- `crates/cala/src/preprocess/projection.rs`: `fold_around` against `add_mean`, the back half, `add_max` called one
  after the other, bit for bit (NaN, a back half that changes every value), and a failing back half.
- `apps/cala/src/__tests__/pass2.test.ts`: Stage C with a projector against a second projector fed the plain way
  (`addRegistered` before Stage C, `addOutput` after, from copies of the frames), bit for bit, on the fused call
  with and without QC, the separate calls, no fast loop, and a first library arriving mid-run (separate calls, then
  the fused call); traces, signed traces and previews unchanged.
- `apps/cala/scripts/stage-c-parity.mjs` (run by `stage-c-wasm.test.ts`): the fused calls with an accumulator
  against the separate calls with `addMean` / `addMax` around the back half, bit for bit, with and without QC and
  across forced WASM memory growth.
- `apps/cala/src/__tests__/fov-projection.test.ts`: `imagesFor` per session and null across a boundary.
- `apps/cala/src/__tests__/compress.test.ts`: the feed writes later chunks into returned buffers (real transfers
  with `structuredClone`, the frames exactly, the pipeline's batches untouched), and the factor files are
  byte-identical whether every chunk has a buffer of its own or buffers come back and carry later chunks.

## Files

- Runs: `~/Projects/cala-data/runs/discover-factor-overhead/` (`sim/`, `sim2/` earlier batches; `sim3/`, `samara/`
  the table; `ident/` the run comparison, `ident-max/` and `ident-150/` the runs that were not repeatable;
  `diag-base-full.patch`, `diag-pr-full.patch` the local timers; `run1.sh`, `queue_*.sh`, `diag_*.py`, `summarize.py`,
  `plot.py`, `trace-stage-split.png`).
