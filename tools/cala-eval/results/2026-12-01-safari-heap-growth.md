# The Final settle on factors hangs in Safari: WASM heap growth (1 Dec 2026)

Question: in Safari (macOS, Apple GPU) the Final settle on factors of the 20-min UCLA V4 CA1 recording
stays at 0 / 18,000 frames after Discover, while headless Chrome finishes the same run. Why?

Answer: **the slow worker's first `SlowLoop.observeWindow` grows its WASM heap by about 175 MB (3,000
frames) to 280 MB (6,000 frames) in many small `memory.grow` calls, and WebKit copies the whole linear
memory on every grow: 45 to 130 ms per grow at 300 to 730 MB of heap, against 0.2 ms in Chrome. The
first window took 65 to 87 s on 3,000 frames (Chrome 0.3 s); on the full recording (735 cells, larger
heap, dearer grows) it outlasts the window request's timeout, which is the "hang at 0". Fixed by growing
the heap geometrically (`crates/cala/src/heap.rs`: at least an eighth of the heap, at least 4 MiB per
grow): the first window takes 0.45 s, and Discover and Extract in WebKit get 2 to 4 x faster.**

Branch `fix/cala-wasm-heap-growth`, base `236bb5b9`.

## Setup

- Playwright WebKit 2388 (Safari 26 engine, WebGPU present) with a **persistent** profile, headless, on
  an M-series Mac. An ephemeral Playwright context is like private browsing: the compressor's OPFS sync
  access handles fail there ("unknown transient reason") and the run falls back to the file, so it
  cannot reproduce this. System Chrome headless (`--channel chrome`) for comparison.
- `e2e/serve.mjs` build of the branch (`npm run build:e2e`), `Cala/?debug`, default settings (GPU
  factors, window engine).
- Inputs: APFS clones of the first 3 files (3,000 frames, 600 x 600, 5 factor windows) of
  `real_v4/v4_dataverse_20min/raw`, and `runs/discover-view-check-20261130/input_v4_6k` (6,000 frames,
  10 windows). The full recording (8.6 GB) does not upload through Playwright's `setInputFiles` in WebKit
  (stuck with no CPU for 12 min), so the full run is left to real Safari.
- Temporary `console.log` timing in the slow worker and the look-back worker (not committed).

## Where the time goes (WebKit, 3,000 frames, before)

- Look-back worker 0 answers every window in under 0.5 s (factor file reads 25 to 40 ms for 67 to 80 MB
  through `getFile().arrayBuffer()`, crop 0.2 s, solve 0.2 s). OPFS is not the cause.
- The slow worker: window 0's `observeWindow` 65 to 87 s, windows 1 to 4 0.15 to 0.6 s. Inside
  `observe_window` (Rust): `MomentPlan::new` 39 to 55 s (later windows 40 ms), `plan.window` 19 to 21 s
  (later 90 ms); even small steps (`never_valid`, `prep_fpstats`) are 70 x slower on the first call.
- Not SIMD: a build without `+simd128` is as slow (55 s in `MomentPlan::new`).
- The heap grows by 174 to 177 MB during window 0 and by 0 MB in windows 1, 3 (freed memory is reused),
  and by 76 MB in window 2 in one large allocation that costs 0.2 s. A single 64 KiB grow from JS costs
  45 to 68 ms in WebKit and 0.2 ms in Chrome at the same heap size. dlmalloc asks the system for what one
  allocation lacks, rounded to 64 KiB, so hundreds of small grows each copy the whole heap.

## Before and after (3,000 frames)

|                              | WebKit before | WebKit after | Chrome before | Chrome after |
| ---------------------------- | ------------- | ------------ | ------------- | ------------ |
| Discover, start to its end   | 65 to 100 s   | 24 s         | 19 to 20 s    | 20 s         |
| First window `observeWindow` | 65 to 87 s    | 0.45 s       | 0.33 s        | 0.29 s       |
| Final settle, all 5 windows  | 70 to 82 s    | 5 s          | 4 s           | 4 s          |
| Extract on factors           | 22 to 33 s    | 10 s         | 5.5 s         | 5.6 s        |

(WebKit before: four runs; Chrome: one run each. Cell counts differ run to run, 250 to 321, because a run
at Max speed depends on timing.)

With the fix, 6,000 frames (459 cells) in WebKit: Discover 49 s, Final settle 20 s for 10 windows (first
window 1.4 s, heap 445 to 728 MB), Extract 18 s. A single grow costs 111 to 133 ms at that heap size, so
the cost per grow rises with the heap: the reason the full recording stalls longer than the subsets.

## Not measured

- Real Safari on the full 20-min recording (asked of the user).
- Firefox (its grows were not measured).
- The solver (`crates/solver`) and CaBaNA (`crates/cabana`) WASM modules keep Rust's default allocator.
