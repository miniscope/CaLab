# 3 × 3 median as comparisons: the WASM motion fallback (7 Dec 2026)

Question: the 3 × 3 median of motion correction's registration prefilter (`motion::filter::median3x3`) took
about 1.46 ms per frame in WASM and 0.10 ms natively on the same 418 × 418 region. Does writing its min/max as
plain comparisons remove the WASM penalty, with identical results?

## Answer

- **Yes.** The WASM median drops from 1.46 to 0.11 ms/frame, and the CPU motion path (`processF32`, used when
  WebGPU is unavailable or `?gpu=0`) from 5.11 to 3.75 ms/frame (−27 %). Native speed is unchanged.
- **Results are bit-identical**: motion records native and WASM, and a `qc_eval --motion` run.
- Why: Rust's `f32::min`/`max` return the other operand when one is NaN. WASM's `f32x4.min`/`max` propagate NaN,
  so LLVM cannot use them and the loop stays scalar under wasm32. `if b < a { b } else { a }` is exactly
  `f32x4.pmin` (and the mirror `f32x4.pmax`), which vectorizes. On aarch64, `fminnm`/`fmaxnm` already match
  Rust's semantics, so native was fast before.
- The WebGPU prefilter (the default) runs the median on the GPU and is not affected.

## Setup

- Apple M5 Max, Node v24.18.0 (V8 13.6), rustc 1.100.1. Native: `cargo build --release --example
motion_stage_bench --no-default-features --features timing` (aarch64, NEON). WASM: `wasm-pack build --target
nodejs --release -- --features timing` with the crate's `+simd128`.
- Bench: the local measurement-only branch `measure/motion-stage-timing` (8c85717e, not merged) that adds per-stage timers behind the `timing` feature,
  `examples/motion_stage_bench.rs` and `tools/cala-eval/motion_stage_bench.mjs`. Both replay the frames the
  motion stage sees through `process_batch` / `processF32` in batches of 8, under the app's default params
  (rigid, median on, DoG σ 1.5 / 15 px, max shift 15 px, upsampling × 10).
- Data: sim `sims-gt110/motion_s5` (600 × 600, 20 fps), first 1,200 frames. Registration region 384 × 384,
  filtered (extended) region 418 × 418. Frames before 400 are warm-up (motion, then V8 tier-up) and are not
  counted.
- Before = `origin/main` c922d9a2 + timers; after = this branch + the same timers. Two rounds, interleaved
  (native before, native after, WASM before, WASM after). Load average 4.6–6.5 on 18 cores, no Chrome or other process near the top by CPU.

## Results (ms/frame, mean over batches; round 1 / round 2)

| Path                          | Before        | After         |
| ----------------------------- | ------------- | ------------- |
| WASM median                   | 1.469 / 1.463 | 0.108 / 0.107 |
| WASM CPU motion path, total   | 5.117 / 5.108 | 3.759 / 3.741 |
| Native median                 | 0.098 / 0.101 | 0.112 / 0.108 |
| Native CPU motion path, total | 3.034 / 3.091 | 3.061 / 2.966 |

Native totals differ within run-to-run noise (the DoG rows vary by ±0.05 ms between runs of the same build).

## Bit identity

- Motion records (`rec.f32`, every frame's shift and flags) are byte-identical before and after: native
  4 of 4 runs, WASM 4 of 4 runs. (Native and WASM differ from each other in the last bits of the shifts, from libm,
  as before.)
- `qc_eval sim sims-gt110/motion_s5 OUT --motion --frames 3000 --slow-seed 1`, built on `main` and on the branch:
  the app's default params (look-back on). Every output file is identical (motion, footprints, traces, cells,
  flat field) except for wall-time columns (`cost.txt`, `wall_s` in `passes.tsv` and `lookback.tsv`, `solve_s` in
  `flat_field_updates.tsv`, the `*_ms_per_frame` columns of `slow_cost.tsv`); work counters in those files match.
- Unit test `motion::filter::tests::median_matches_minmax_formulation` compares the new median with the
  `f32::min`/`max` formulation on random frames of 13 sizes (1 × 1, 1 × n, n × 1, 2 × n, widths not multiples of
  4), with ties, ±0.0, subnormal-adjacent values and ±`f32::MAX`: equal as numbers everywhere, and bit-equal when
  there is no `-0.0`.

## Contract

- The inputs are finite: every frame passes `Frame::to_f32`, which rejects NaN and infinity, before the
  prefilter. So the NaN difference between the two forms cannot be reached.
- With both `+0.0` and `-0.0` in a 3 × 3 block whose median is zero, the sign of the zero returned may differ
  from `f32::min`/`max`, whose sign for equal operands Rust leaves unspecified anyway. The value is the same.
