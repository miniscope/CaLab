# Window moments on factors (SVD plan, PR B): the settle's footprint sums without rebuilding frames

29 Nov 2026. Branch `feat/cala-factor-moments` (on main `e39b0bcf`). Plan: `~/Projects/cala-data/svd/MINIME.md`
§2.2, §3 and §4 row B. Raw output and the pre-declared rules: `~/Projects/cala-data/runs/svd-prB/`.
No behaviour change: nothing in the app or the settle calls the new code yet.

## Verdict

**All pre-declared gates pass** (`PREDECLARED.md` in the run folder, written before any measurement).
`compress::moments` gives the Final settle's per-window footprint sums from the factors: the shared field, each cell's
`r`/`rc` terms, the split halves and the class moments. They agree with the shipped per-frame kernels on rebuilt frames
to 3e-5 of each disk's largest value. Footprint estimates agree to 1.4e-4 of the peak. On the app-like case (Samara,
offset grids, the run's own library) the factor path is **5.5 times** faster than the shipped statistics kernels,
not counting the frame rebuild. Counting a fresh plan per window, which is what a settle that rebuilds its library
every window pays, it is 2.3 times. The prototype's statistics took about 166 ms per window (1.9 times). This
implementation handles the moat per block instead of per pixel, but that change was not isolated as the cause.

## Method

- **Shipped arm**: each fitting frame is rebuilt from the factors. Then `update_fpstats`'s per-cell kernels run:
  `Library::render`, `Residual::fill`, `FpStats::rebase` and `push_mean` per cell, then `Residual::add_to`
  (`discover::moments_bench::ShippedStats`).
- **Factor arm**: `MomentPlan::window` on the same window, with the same traces, levels, weights and split-half
  counters.
- **Shared inputs**: traces and ring levels come from one `FactorExtractor::solve` of each window.
- **Weights**: they grow at the default half-life, and held-out frames get weight 0.
- **Push counters**: each cell starts at its own phase in `[0, 512)`, so block-A boundaries fall inside windows.
- **Disks**: the default statistics margin, 0.4 × 10 px. Samara's run used a 10 px diameter, the app's value; the sim
  dump's diameter was not checked.
- **Runs**: native, one thread, release build, both arms in one process, alternating which runs first per window.
  `examples/fpstats_bench.rs RUN_DIR --windows`, run through `heavy.sh` on a shared machine.
- **Agreement metric**: max |factor − shipped| over a cell's disk, divided by the disk's largest |shipped| value. The
  table gives median / p99 / max over cells.

## Agreement

| dump                                                                            | cells | `r` max | `rc` med / max  | half `r` max | half `rc` max | estimate med / p99 / max | 1 − cos max | moments max |
| ------------------------------------------------------------------------------- | ----- | ------- | --------------- | ------------ | ------------- | ------------------------ | ----------- | ----------- |
| sim `static_s5`, plain tiles, 16 windows, library rebuilt from `footprints.bin` | 519   | 6.8e-8  | 2.1e-6 / 1.9e-5 | 7.7e-8       | 1.0e-5        | 2.4e-6 / 7.4e-5 / 1.4e-4 | 7.0e-9      | 7.3e-15     |
| Samara `10_43_21`, offset grids, 30 windows, the run's own `library.bin`        | 359   | 5.9e-8  | 6.0e-6 / 3.1e-5 | 9.7e-8       | 1.9e-5        | 7.4e-6 / 5.1e-5 / 1.0e-4 | 6.2e-9      | 1.3e-14     |
| gate                                                                            |       | ≤ 1e-4  | ≤ 1e-4          | ≤ 1e-4       | ≤ 1e-4        | ≤ 1e-3                   |             | ≤ 1e-6      |

The unit tests (`discover::moments_tests`) also check every sum against a float64 evaluation of its definition on
rebuilt frames, at 1e-6. They cover:

- offset and plain tiles;
- a ring or no background;
- a partial field of view;
- a rank-0 tile;
- held-out frames;
- per-cell phases that cross a split-half boundary inside a window;
- two windows accumulated.

Dropping one moat term fails them at about 1e-2.

## Speed (ms per window of 600 frames; per fitting frame in brackets)

| dump                        | mean rank | cells / disk px / cells drawn on a disk | trace solve (shared) | rebuild (not gated) | **shipped kernels** | **factor path**  | ratio     |
| --------------------------- | --------- | --------------------------------------- | -------------------- | ------------------- | ------------------- | ---------------- | --------- |
| sim, plain, rebuilt library | 6.3       | 519 / 1,360 / 33                        | 169                  | 246                 | **240 (0.60)**      | **21.7 (0.054)** | **11.1×** |
| Samara, offset, own library | 2.6–16    | 359 / 2,410 / 88                        | 318                  | 953                 | **276 (0.69)**      | **50.6 (0.127)** | **5.5×**  |

- Plan setup (`MomentPlan::new`, once per library and disk set): 35 ms on the sim and 70 ms on Samara. A settle that
  builds a library per window pays this per window. With setup counted per window the factor path costs 57 ms on
  the sim (4.2× against the shipped kernels) and 121 ms on Samara (2.3×), so the gate still passes. Setup was timed
  as one cold call.
- On Samara the factor path costs 60–64 ms per window before the first flat-field map (rank 13–16) and 45–52 ms after
  (rank 3–4).
- The rebuild column overstates the offset case. `WindowFactors::reconstruct` builds a new blend layout on every call
  for a non-plain tiling, so read it as an upper bound. It is not part of any gate.
- MINIME §3.3 gives ms per frame of the window, and this table's brackets give ms per fitting frame. Per window, the
  prototype's shipped statistics took about 312 ms and this run's 276 ms; the prototype's factor statistics took
  about 166 ms and this module's 51 ms.
- Peak memory: 0.25 GB on the sim and 0.72 GB on Samara (the shipped arm included).
- The machine was shared with other evals: absolute times are loose, and the ratios come from within one process.

## Not in this PR

- Wiring into the settle (PR D).
- The ledger's signed trace: it is a per-frame functional (a projection with the ledger's weights), not a window sum.
  It fits `WindowProjector`, not this module.
- Cluster `CY`: by algebra it is `Σ w c_k d` on the store's pixels, which this module gives as one disk per member.
  That sum is tested against its definition. The store's whitening and own-signal folding are not exercised here.
- Missing samples: a factor window has none.
