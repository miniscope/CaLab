# Extract: two front workers (2026-12-07)

**Question.** With the trace solve in a worker of its own
(`2026-12-07-extract-solver-worker.md`), the frame worker set Extract's pace: it was busy 100 %
of the time reading, decoding and running the front half (hot pixels, the recorded flicker,
glow flattening, line correction, the final flat field). That front half carries no state from
frame to frame in Extract. Does a second front worker taking every other batch speed Extract up
without changing a bit of its traces?

**Statelessness, checked in the code before building.** `Preprocessor::front_replay` loads the
raw frame, applies the flat field and the hot-pixel repair from the frozen calibration, applies
the recorded flicker (`apply_record`, `&self`), then flattening and line correction, whose
`&mut self` buffers are scratch, overwritten every frame. The flicker reference, the only state
the front half keeps, is advanced only by `front` (Discover), never by `front_replay`.
`FrameSource.readFrames` plans each call's file spans from the parsed AVI index and decodes them
into the caller's buffer; what it keeps between calls is the read-ahead only (checked on real
Miniscope multi-file recordings read out of order, below; not on an OpenDML file). Spatial binning is a per-call
reduction. Calibration and the motion warm-up do advance state, so they stay in the frame
worker; only process batches are shared.

**Change.** In Extract a front helper worker (`workers/front-helper-worker.ts`) opens its own
`FrameSource` on the recording and, once the frame worker's calibration ends, restores the
front half from the frame worker's `Preprocessor.state()` with the same flat field
(`restoreFrontReplay`). The frame worker keeps the cursor and every batch's bookkeeping
(session boundaries, the flat-field event, the recorded shifts) and hands every other process
batch's buffer to the helper; both run the same `FrontReplay` code. Jobs go on to the motion
worker in frame order (a chain in the frame worker; bounded by the front pool, 4 buffers with a
helper). Extract keeps 6 step requests in flight instead of 4. A reader that reads every other
batch keeps its read-ahead (`FrameSource` now also reads ahead for a constant stride). Discover,
live streams and Extract on factors are unchanged; the helper starts with an Extract and ends
at the next Discover start, like the solve worker.

## Setup

- Apple M5 Max (18 cores), 32 GB, Chrome headed with Metal WebGPU (GPU warp), Vite dev servers
  of `main` (`ca7a1fa8`, which has the solve worker) and the branch, one Chrome at a time.
- Samara's recordings (Miniscope V4, 600 × 600, 29.8 fps), APFS clones without a project file:
  the Joint of 4 sessions (10_31_33, 10_43_21, 10_55_21, 11_07_13; 71,508 frames) and 10_43_21
  alone (17,879 frames), through the project page (Joint step, or a Separate step of one
  session), defaults at Max: Discover, Final settle, Extract on the file, export.
- `apps/cala/scripts/memory-measure.mjs --lookback --tap --headed --every 5`; pace and busy
  ms per frame from `tools/cala-eval/extract_busy.py`; memory from the harness samples.
- Discover is not repeatable at Max, so each run's library differs by a few cells; each run
  is timed on its own library.

## Results

Extract wall time; busy ms per frame of each worker and its share of the wall time (Joint
run 2 and single run 2; the other runs agree within 0.05 ms):

| Run                     | Extract s        | ms/frame  | frame worker | front helper | motion      | trace       | solve       |
| ----------------------- | ---------------- | --------- | ------------ | ------------ | ----------- | ----------- | ----------- |
| Joint of 4, main        | 140.7, 141.2     | 1.95      | 1.95 (100 %) | –            | 0.40 (21 %) | 1.36 (70 %) | 1.18 (61 %) |
| Joint of 4, branch      | 108.7, 109.2     | 1.51      | 1.03 (68 %)  | 1.03 (68 %)  | 0.47 (31 %) | 1.49 (99 %) | 1.27 (84 %) |
| Single, main            | 35.0, 34.9       | 1.87      | 1.86 (100 %) | –            | 0.39 (21 %) | 1.30 (70 %) | 0.96 (51 %) |
| Single, branch (3 runs) | 28.1, 27.9, 27.4 | 1.45–1.48 | 0.95 (66 %)  | 0.97 (67 %)  | 0.46 (32 %) | 1.40 (97 %) | 1.10 (76 %) |

- **Speed-up over main:** Joint 1.29×, single session 1.26×. Over the release before the solve
  worker (Joint 186.7 s, single 44 s in the note above): Joint 1.71×, single 1.58×.
- **The trace worker sets the pace now** (back half and FOV images, busy 97–99 %). Each front
  worker is at about two thirds. With six workers busy at once, the per-batch costs of motion,
  back half and solve rose by 0.06–0.14 ms/frame (most likely shared memory bandwidth; not
  profiled), so the gain is below the 1.43× that the trace worker's 1.36 ms/frame on main
  allowed.

**Bit identity.**

- Node, real data: `tools/cala-eval/extract_front_check.mjs` runs Extract twice on the same
  frames, stage A alone and stage A with an in-process front helper on a second `FrameSource`
  that answers after a random delay (its batches finish out of turn), each through motion (CPU
  warp), the back half and the solve, with a synthetic flat field so the map's hand-over is
  exercised. Every process batch's front-half frames, flicker records and job metadata, and
  every batch's traces and signed traces, are equal bit for bit. Single session (2,235 batches,
  1,117 of them by the helper, 343 cells): traces `bdfe9a1c`, signed `a75d27a9` both ways.
  Joint of 4 (8,940 batches, 4,470 by the helper, three session boundaries, 422 cells): traces `03c22615`, signed `3bf31566` both ways.
- Node, main against the branch: the same inputs without the flat field through `main`'s
  `extract_split_check.mjs` and the branch's `extract_front_check.mjs` give the same traces and
  signed traces, one front worker or two: single session `bf9d816a` / `b98dc908`, Joint of 4
  `0d0239b8` / `0365c7c0`. (With the synthetic flat field the digests differ from these, so the
  map was applied.)
- Browser, same page: a run, then Extract again with the front helper unlinked
  (`memory-measure.mjs --reextract-one-front`, 4 busy stages reported instead of 5). Same
  library, GPU warp and Discover's flat field: equal digests of the traces and signed traces.
  Single session (343 cells): `adecb123` / `f146ae6b`; Joint of 4 (422 cells, 71,508 frames):
  `4370ea6e` / `a076c61c`.
- Unit test (`pass2.test.ts`): with and without a flat field, Extract with a front helper whose
  batches finish out of turn equals stage A alone bit for bit (traces, signed traces, flicker).

**Memory.** The front helper holds about 76 MB of WASM (its recording's index tables and the
front half) and 75–85 MB of buffers, during Extract only (it is not started before the first
Extract and ends at the next Discover start; Discover's peak is unchanged). Peak renderer
footprint during Extract: Joint 1718 / 1749 MB on main, 1865 MB on the branch; single 1445 /
1498 MB on main, 1589 / 1579 MB on the branch: about 120 MB more.

## Conclusion

A second front worker takes the replayed front half off Extract's critical path: Extract is
1.26–1.29× faster than main (1.6–1.7× faster than before the solve worker) with the same traces
bit for bit, for about 120 MB more during Extract only.

**Next:** the trace worker limits now, at about 1.45 ms/frame: the back half (background,
noise map) and the FOV images. The back half carries state from frame to frame, so it cannot
be split by batches; moving the FOV images (the mean and max projections) to another worker
is the next candidate.
