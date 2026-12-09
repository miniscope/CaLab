# Extract: the trace solve in a worker of its own (2026-12-07)

**Question.** In Extract the trace worker set the pace: it ran the preprocessing back half
(background, noise map) and the trace solve for every frame, one fused WASM call, and was busy
100 % of the time while the frame worker had room. Does moving the solve to one solve worker,
and dropping Extract's preview images, speed Extract up without changing a bit of its traces?

**Change.** The trace worker keeps the back half and the FOV images; one solve worker
(`workers/solve-worker.ts`, `SolveStage`) solves the batches in frame order with one engine, so
the warm start carries from batch to batch as before. Stage C hands each batch's pooled frames
over and gets them back once solved (the motion worker's pool of 3 bounds the queue). Extract
makes no previews in any stage. Live streams (Extract on factors) and Discover are unchanged.

## Setup

- Apple M5 Max (18 cores), 32 GB, Chrome 156 headed with Metal WebGPU (GPU warp), Vite dev
  servers of `main` (`5e3d32a6`) and the branch, one Chrome at a time, nothing else heavy.
- Samara's recordings (Miniscope V4, 600 × 600, 29.8 fps): the Joint of 4 sessions
  (10_31_33, 10_43_21, 10_55_21, 11_07_13; 71,508 frames) and 10_43_21 alone (17,879 frames),
  each through the project page (Joint step, or a Separate step of one session) with defaults at
  Max: Discover, Final settle, Extract (the file route), export.
- `apps/cala/scripts/memory-measure.mjs --lookback --tap --headed --every 5`; Extract's pace and
  per-worker busy ms from the tapped `pipeline-step` answers
  (`tools/cala-eval/extract_busy.py <dir> <tag>`); memory from the harness samples.
- The timed runs opened with `?debug&repeatable=1`, which asks for a repeatable run; at Max
  it is not one (the run record says so), and Extract does not depend on it. Main's Joint was
  run once, the others two or three times.
- Discover is not repeatable at Max (and a paced repeatable run lost its guarantee at a
  look-back barrier), so the runs' libraries differ by a few cells; each run is timed on its own
  library.

## Results

Extract wall time and pace (busy ms per frame of each worker, and its share of the wall time):

| Run                               | Extract s        | ms/frame   | frame worker | motion      | trace        | solve       |
| --------------------------------- | ---------------- | ---------- | ------------ | ----------- | ------------ | ----------- |
| Joint of 4, main (410 c.)         | 186.7            | 2.59       | 2.14 (83 %)  | 0.58 (22 %) | 2.58 (100 %) | –           |
| Joint of 4, branch (400, 411 c.)  | 142.0, 144.0     | 1.96, 1.99 | 1.96 (100 %) | 0.40 (21 %) | 1.37 (70 %)  | 1.16 (59 %) |
| Single, main (330, 323 c.)        | 44.2, 43.7       | 2.39, 2.36 | 2.07 (87 %)  | 0.57 (24 %) | 2.38 (100 %) | –           |
| Single, branch (333, 332, 327 c.) | 35.0, 35.2, 35.0 | 1.87–1.89  | 1.87 (100 %) | 0.40 (21 %) | 1.30 (69 %)  | 1.0 (55 %)  |

- **Speed-up:** Joint 1.31×, single session 1.25×.
- **The frame worker now sets the pace** (busy 99–100 %): decode, glow flattening, line
  correction and the replayed flicker. The trace worker (back half, FOV images) is at 70 % and
  the solve worker at 55–60 %. Dropping the previews took about 0.18 ms/frame off the frame
  worker and 0.17 off the motion worker.
- The split costs little: back half alone 1.37 + solve 1.16 = 2.53 ms against the fused 2.58.

**Bit identity.**

- Node, real data: `tools/cala-eval/extract_split_check.mjs` runs stage C fused (main's path)
  and split (back half, then `SolveStage`) on the same registered frames of each recording,
  with a library and motion record from a branch run (CPU warp, no flat field).
  Single session (17,879 frames, 333 cells) and the Joint of 4 (71,508 frames, 400 cells,
  three session boundaries): every batch's traces and signed traces equal bit for bit
  (FNV-1a of the traces / signed traces, fused = split: single `d4d6f734` / `baa51e03`, Joint `3cae24ae` / `0db18f51`).
- Browser, split against fused: a Joint of 4 run, then Extract again in the same page with the
  solve worker unlinked (`memory-measure.mjs --reextract-fused`), so the trace worker solves in
  its fused call as on main (3 busy stages reported instead of 4). Same library (412 cells),
  GPU warp and flat field: the traces and the signed traces have the same digest
  (`cde0cae6` / `e3a8b160`, 71,508 frames).
- Browser: two Extracts in one page with the same library (the plan's, then again by
  `--reextract`) give the same digest of the traces and the signed traces (`79542424` /
  `02ff7fe0`, 17,879 frames, 327 cells).
- Unit test (`pass2.test.ts`): split equals fused bit for bit, traces, signed traces and the
  FOV mean and max images.

**Memory.** The solve worker holds 32–38 MB of WASM (engine and library) and about 15 MB of
buffers; it starts with the first Extract and ends at the next Discover start, so Discover's
peak is unchanged. Peak renderer footprint during Extract: single 1408 / 1473 MB on main,
1454–1563 MB on the branch; Joint 1742 MB on main, 1733 / 1786 MB on the branch: within the
run-to-run spread.

## Conclusion

One solve worker takes the solve off the critical path: Extract is 1.25–1.31× faster with the
same traces bit for bit, for about 50 MB more during Extract only. The gain is below the
1.48× projected from the earlier profile because main's trace worker had meanwhile got faster
(2.58 ms/frame here against 3.14 then), while the frame worker barely moved.

**Next:** the frame worker limits now. The replayed front half is stateless (recorded flicker),
so two frame workers taking alternate batches would move the limit to the trace worker's back
half (about 1.4 ms/frame, a further ~1.4×).
