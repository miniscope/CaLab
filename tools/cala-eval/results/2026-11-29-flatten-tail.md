# The flattener's low-pass tail and the library build's canvas packing (29 Nov 2026)

Question: the flattener's low-pass has about `1e-3` of its peak density at 6 σ, where the library build
assumed a Gaussian's `1.5e-8` (found by the seeding work, `2026-11-28-seeding.md`). What is wrong, what does it
cost, and what should the build do instead?

Measurement code: `crates/cala/examples/flatten_tail.rs` (`cargo run --release --example flatten_tail -- <sim>`),
run on the detectable ground-truth footprints of `v3_static_s5` (499 inside a round FOV of radius 0.47 × 600 px)
and `static_s5` (401). Section 1 was measured on main `a831e6ff`, where the example's `Reach` wrapper could
still set the packing distance.

## 1. What is there

### 1.1 The filter

`preprocess/gaussian.rs` is a third-order recursive (IIR) Gaussian after van Vliet, Young & Verbeek (1998),
run forward and backward per axis, with the pole scale solved so that the variance is exact. Its impulse
response is a sum of decaying exponentials, not a Gaussian: the core agrees with a sampled Gaussian within 1 % of
the peak, but beyond 3 σ the response decays like `exp(−1.17 |x| / σ)` and changes sign (first zero at 3.1 σ).
In 2-D the filter is the product of two 1-D responses, so the tail is a cross along the image axes, not a ring.

Low-pass of one pixel through `GlowFlattener` (σ = 20 px, full FOV, impulse at the centre), over its peak:

| distance | along an axis | along the diagonal | Gaussian |
| -------- | ------------- | ------------------ | -------- |
| 2 σ      | +1.4e-1       | +1.4e-1            | 1.4e-1   |
| 3 σ      | +2.7e-3       | +1.3e-2            | 1.1e-2   |
| 4 σ      | −3.0e-3       | +9.8e-5            | 3.4e-4   |
| 5 σ      | +1.9e-3       | +2.9e-5            | 3.7e-6   |
| 6 σ      | +1.3e-3       | +1.3e-6            | 1.5e-8   |
| 8 σ      | −4.1e-5       | +3.2e-6            | 1.3e-14  |
| 10 σ     | +5.4e-6       | +3.4e-8            | 1.9e-22  |
| 12 σ     | +2.3e-7       | +1.1e-9            | 5.4e-32  |
| 14 σ     | +2.1e-8       | +2.5e-11           | 2.7e-43  |

The finding is confirmed: `1.3e-3` at 6 σ along the axes. The response reaches a Gaussian's 6 σ level only
near 14 σ.

### 1.2 Where a reach is assumed, and what is truncated

- **The filter itself is never truncated.** The recursion runs over the whole frame and its zero-padded
  boundaries are exact, so there is no discontinuity in a flattened frame or in a filtered footprint.
- **Frames and footprints go through the same filter** (`GlowFlattener` for both), so the tail is not a mismatch
  between data and model: whatever the low-pass does to a cell's light in a frame, it does to the cell's column.
- **`FLATTEN_REACH_SIGMAS = 6`** (`trace/library.rs`, `LinearFilter::reach_px`) has one use: `LibraryBuilder::build`
  filters several footprints on one full-frame canvas when their centres are at least `6 σ + extents + 2 px`
  apart, and reads each one's column and moat from the shared result. This does not cut a cell's own tail. It
  adds the tails of its canvas-mates to its column and moat. With `reuse` only the edited cells are filtered,
  so a cell's column depends on which other cells were rebuilt in the same publish.
- **`MOAT_REACH_SIGMAS = 2`, `SIGMAS_PER_MOAT_BLOCK = 2.5`** (`moat_geometry`): a column is exact on its support
  and block means of `−L a` out to 2 σ beyond it, 0 after. This is the one real truncation of a cell's own
  low-pass, by design. Measured with the real filter, per footprint filtered alone: the part of `H a` beyond
  the moat blocks holds a median `1.8e-6` (max `7e-6`) of the column's energy (v3; `2.8e-6`, max `1.3e-5` on v2),
  inside the documented `< 0.1 %`. The heavy tail does not break this.
- **`flatten_sigma_px`** sets σ only; the slow loop's `LocalFilter` (`discover/local.rs`) blurs each footprint on
  its own canvas with the same recursion and zero padding, which is exact for one footprint, so it has no
  packing and no reach.
- **The plane fit of the flattener** takes its moments from derivatives of the blur (`σ² ∂N`), an identity of the
  Gaussian. With this kernel it holds approximately: a pure plane (`100 + 0.5 x + 0.3 y`) on a round FOV leaves
  at most 0.49 grey levels at the FOV edge and 0.09 three σ inside it. That residual is static, the same for
  frames and columns, and the background floor absorbs it.
- **The background floor** (`preprocess/background.rs`) is a per-pixel running minimum over time and uses no
  spatial filter. The background learner (`trace/background.rs`) and the flat field's high-pass use the same
  recursion on full frames, with no reach assumption.
- There is no GPU copy of the flattener or its recursion. The GPU motion prefilter (`apps/cala/src/lib/gpu-motion.ts`)
  has its own blurs (exact Gaussian taps and box blurs) and is not involved.
- Not a tail effect, but measured on the way: the block grid misses a median 3 % (p90 15 %) of the moat's energy
  on these footprints (within-block variation), where `moat_geometry`'s doc says under 2 %. These are ground-truth
  `full` footprints, with wider supports than a run's cells; the number on a run's own footprints is a follow-up.

### 1.3 What the packing does to a library

Libraries of the same footprints, built with a packing distance of `k σ`, against every footprint filtered
alone; the largest difference per cell over its column scale (v3_static_s5, 499 cells):

| packing distance | build, ms | filtered column, median / max | moat block means, median / max |
| ---------------- | --------- | ----------------------------- | ------------------------------ |
| 4 σ              | 237       | 1.9e-5 / 1.5e-4               | 1.2e-4 / 9.3e-4                |
| **6 σ (main)**   | 252       | 3.2e-7 / 5.2e-6               | 2.5e-5 / 1.5e-4                |
| 8 σ              | 288       | 8.4e-8 / 6.3e-7               | 7.3e-7 / 1.8e-5                |
| 10 σ             | 336       | 9.6e-9 / 1.7e-7               | 4.8e-8 / 6.9e-7                |
| 12 σ             | 386       | 2.5e-9 / 1.3e-7               | 1.2e-9 / 1.2e-7                |
| 15 σ             | 467       | 0 / 7.0e-8                    | 1.4e-11 / 3.8e-9               |
| alone            | 718       | 0                             | 0                              |

(v2 static_s5, 401 cells, at 6 σ: column max `8.4e-6`, moat max `3.4e-4`.) So on main, canvas-mates move a
moat block by up to a few `1e-4` of the column scale and a column value by under `1e-5`. A moat block mean
is itself about `1e-2` of the column scale, so the moat changes by up to about 1 %. The error is small, but it
is not rounding: a cell's column is not a function of the cell alone.

## 2. What "correct" should be

| option                                                          | canvas-independent              | per-frame cost                               | library build                          | reach of the change        |
| --------------------------------------------------------------- | ------------------------------- | -------------------------------------------- | -------------------------------------- | -------------------------- |
| A. exact sampled Gaussian (FIR, cut at 6 σ)                     | yes, exactly (compact kernel)   | about 480 multiply-adds per pixel against 28 | as now                                 | every preprocessed frame   |
| B. more poles (fourth-order Deriche, five-pole van Vliet)       | no: any IIR tail is exponential | 1.3 to 1.7 ×                                 | as now                                 | every preprocessed frame   |
| C. box cascade (4 boxes: compact, 3.5 σ)                        | to f64 rounding (running sums)  | about the same                               | fewer canvases                         | every preprocessed frame   |
| D. wider packing distance (12 σ to 15 σ)                        | to `1e-7` (12 σ), `7e-8` (15 σ) | none                                         | +53 % (12 σ), +85 % (15 σ), table 1.3  | library columns, at `1e-4` |
| E. each footprint filtered alone on its own window of the frame | yes, bit for bit                | none                                         | lower (a window is ~1/20 of the frame) | library columns, at `1e-4` |

The defect is in the packing, not in the kernel: nothing downstream needs the low-pass to be a Gaussian beyond
its core, only to be the same linear filter for frames and footprints. A, B and C change every flattened frame
(and with it every result) to repair a property that only the library build uses; A is also too slow for the
fast loop. D keeps the packing and pays for it with canvases. E removes the assumption: the recursion's zero
padding is exact, so the low-pass of a footprint computed on a window that holds the footprint and its moat
equals the full-frame result at rounding level, with no other cell on the canvas.

Choice: **E**. The flattener gets a windowed apply; `LibraryBuilder::build` filters every footprint alone on
the bounding window of its support, skirt and moat blocks; `reach_px` and `FLATTEN_REACH_SIGMAS` go.

## 3. Decision rule (written before the change was built or any run scored)

Expected outcome: the change moves library terms by at most a few `1e-4` of a column scale, far below what
separates two Discover seeds, so quality metrics should show no effect; Discover is chaotic, so per-sim results
will still differ. The change is adopted if all of these hold.

1. **Canvas independence (the goal).** A cell's filtered column and moat are bit-identical whether it is built
   alone, with every other cell, or after a `reuse` (unit test). Against the full-frame flattener applied to
   each footprint alone (`flatten_tail`), the largest difference is at most `1e-6` of the column scale (rounding
   of the f32 results; main is at `1.5e-4`).
2. **Fixed footprints (`qc_eval oracle`, `--perturb-frac 0`, v3 static s5 and v3 motion s5).** Median trace r
   with the ground truth and the 90th-percentile crosstalk each move by at most 0.001 between main and the
   branch.
3. **Shipped app arm, paired** (`qc_eval sim`, v3 static and v3 motion, seeds 5–9, new − main per sim, mean and
   95 % t-CI over the 5 seeds of an arm; flags of `2026-11-28-mean-field-clusters.md` gate 3 with `--dump`,
   `--motion` rigid on the motion arm). For R8, P8, footprint r (`r_fp`) and trace r (`r_tr`) from
   `summarize.py`, and the headline trace correlation excess of `demix_report.py` (crosstalk): every CI covers 0
   or the mean moves in the good direction, and mean R8 moves by no more than 0.006 on either arm.
4. **Cost.** Library filter time (`--features timing` build breakdown on one static and one motion sim) does
   not rise, and mean wall time of the paired runs rises by no more than 2 %.

If 1 holds but 3 or 4 fails, the PR stays a draft with this note.

## 4. Results

Binaries (`--features timing`): `qc_eval-base` from main `a831e6ff`, `qc_eval-new` from this PR's library change on top of `a831e6ff` (before the rebase and the seeding check's change); `--dump-params`
gives the same params and fingerprint for both. There is no `qc_eval` switch: the packed path is deleted, and
the base arm is the main binary. Tables without a named script (4.2, 4.4, 4.5) are means and t-CIs computed from
the runs' `cells.tsv`, `run.json`, the `build` lines of their stdout and `summarize.run_metrics`.

### 4.1 Rule 1, canvas independence: holds

Unit tests: `trace::tests::a_column_does_not_depend_on_the_other_cells` (bit-identical column and moat built alone,
with seven other cells near and beyond 6 σ, in another order, and with the others reused; it was not run
against main's packing, where its far cells would share the probe's canvas),
`window_build_matches_the_whole_frame` (with skirts), `preprocess::flatten::tests::window_matches_the_frame`,
`preprocess::gaussian::tests::window_blur_matches_the_frame`.

`flatten_tail` on the branch, the build against each footprint filtered alone on the whole frame, largest
difference over the column scale: filtered column `0` (v3_static_s5) and `5.3e-9` (static_s5); moat block means
`1.7e-8` and `5.6e-11`. Rule: at most `1e-6`; main is at `1.5e-4` and `3.4e-4`.

### 4.2 Rule 2, fixed footprints: holds

`qc_eval oracle --perturb-frac 0 --frames 9600` (`--motion` on the motion sim), matched cells of the last QC row:

| sim          | cells | median trace r, main → branch | crosstalk (`xt_rel`) p90, main → branch |
| ------------ | ----- | ----------------------------- | --------------------------------------- |
| v3_static_s5 | 762   | 0.9783 → 0.9783               | 0.1686 → 0.1688                         |
| v3_motion_s5 | 763   | 0.9758 → 0.9758               | 0.2329 → 0.2329                         |

The largest change of one cell's trace r is 0.0006 (static) and 0.0017 (motion). With the footprints fixed, the
packing error does not reach the traces.

### 4.3 Rule 3, shipped app arm: fails on the motion arm's precision

Paired d = branch − main, mean ± 95 % t-CI, n = 5 seeds per arm (`summarize.py`):

| metric          | v3 static main → branch | d                | v3 motion main → branch | d                    |
| --------------- | ----------------------- | ---------------- | ----------------------- | -------------------- |
| R8              | 0.931 → 0.931           | −0.0001 ± 0.0050 | 0.917 → 0.917           | −0.0001 ± 0.0041     |
| P8              | 0.990 → 0.991           | +0.0011 ± 0.0036 | 0.932 → 0.925           | **−0.0074 ± 0.0069** |
| r_fp            | 0.992 → 0.992           | −0.000 ± 0.000   | 0.990 → 0.990           | −0.000 ± 0.000       |
| r_tr            | 0.979 → 0.979           | +0.000 ± 0.000   | 0.972 → 0.972           | +0.001 ± 0.001       |
| cells           | 727.8 → 727.0           | −0.8 ± 6.3       | 778.0 → 784.0           | +6.0 ± 5.9           |
| false, adjacent | 2.0 → 2.2               | +0.2 ± 1.0       | 19.4 → 25.6             | +6.2 ± 5.1           |

On the motion arm P8 falls in all five seeds (−0.007, −0.016, −0.004, −0.001, −0.009) and its CI excludes 0:
about six more false cells next to a true one per run. Rule 3 fails as written.

The size of this does not fit the cause. The change moves a library term by at most a few `1e-4` of a column
scale with no preferred sign, rule 2 shows no effect with the footprints fixed, and the windowed filter equals
the whole-frame filter at `1e-8` (4.1). Nine gated comparisons were made, so one CI excluding 0 by chance is not
rare (about 1 in 3). But five seeds of five agree, so it is tested again rather than argued away.

Crosstalk (`demix_report.py`, both arms pooled, 10 sims): trace correlation excess below 1 D +0.001 → +0.001,
difference +0.000 [−0.006, +0.006]; median trace r with the ground truth 0.9792 → 0.9792. Of its 67 metrics, 62
are within noise; the flagged ones are the slow loop's time (better, 4.5) and the cluster stores' peak memory
(34.6 → 35.3 MB, flagged worse).

### 4.4 Replication of the motion-arm precision (rule written before these runs)

Twenty more paired runs with the same flags: v3 motion seeds 5–9 with `--slow-seed 2` (the same recordings,
another Discover random stream) and the v2 motion arm seeds 5–9 (`$CALA_SIMS`, other recordings), `--motion`
rigid. The one metric is P8, d = branch − main:

- the first result is taken as chance if the CI of the 10 new pairs covers 0 and the CI of all 15 motion pairs
  covers 0;
- it is taken as real if the CI of the 10 new pairs excludes 0 on the negative side;
- anything else is reported as unresolved.

The PR's state follows rule 3 as first written (it failed, so the PR is opened as a draft) whatever the
replication shows; the replication is evidence for the reader's decision.

Result (P8, d = branch − main, mean ± 95 % t-CI):

| pairs                             | n   | per-seed d                                  | mean ± CI        |
| --------------------------------- | --- | ------------------------------------------- | ---------------- |
| first: v3 motion, `--slow-seed 1` | 5   | −0.0068, −0.0157, −0.0036, −0.0013, −0.0094 | −0.0074 ± 0.0069 |
| new: v3 motion, `--slow-seed 2`   | 5   | −0.0048, −0.0047, −0.0017, +0.0091, −0.0043 | −0.0013 ± 0.0074 |
| new: v2 motion, `--slow-seed 1`   | 5   | −0.0063, +0.0160, +0.0086, −0.0004, +0.0019 | +0.0040 ± 0.0107 |
| the 10 new pairs                  | 10  |                                             | +0.0013 ± 0.0054 |
| all 15 motion pairs               | 15  |                                             | −0.0016 ± 0.0044 |

Both CIs cover 0, so by the rule above the first result is taken as chance. In the 10 new pairs the false cells
next to a true one change by +0.6 ± 3.0 per run (first: +6.2 ± 5.1; all 15: +2.5 ± 2.7), the cell count by
−0.4 ± 5.1 and R8 by 0.000 ± 0.006.

What the rule does not settle: on the v3 motion recordings d is negative in 9 of 10 pairs (5 of 5, then 4 of 5),
pooled −0.0043 ± 0.0045. Those are the same five recordings under two Discover random streams, so they are
not ten independent samples, and the v2 motion recordings lean the other way (+0.0040 ± 0.0107). A small
precision cost specific to the v3 motion recordings (under 0.01) is not excluded. For scale: on main alone,
changing `--slow-seed` from 1 to 2 moves P8 of the same five v3 motion recordings by −0.010, −0.035, −0.010,
−0.016 and −0.021 (mean −0.019), so one random stream shifts all five the same way by more than twice the first
result.

### 4.5 Rule 4, cost: holds

From the 20 paired runs (two at a time, on a machine that other evaluations were using):

| arm       | library filter time per run, main → branch | wall time, branch / main − 1 |
| --------- | ------------------------------------------ | ---------------------------- |
| v3 static | 4.82 s → 1.33 s                            | −1.3 % ± 1.5 %               |
| v3 motion | 5.02 s → 1.39 s                            | −1.5 % ± 3.1 %               |

The filter part of the library builds (185 builds, about 10,000 to 12,000 filtered footprints per run) costs
72 % less; all build parts together fall from about 11 s to 7.7 s per run. The slow loop's step time falls by
0.20 ms per frame (7.97 → 7.77, lower in 10 of 10 sims). A full build of 499 footprints takes 130 ms against
252 ms (`flatten_tail`).

## 5. Verdict

- Rules 1, 2 and 4 hold: a cell's column and moat no longer depend on the other cells (bit for bit), fixed
  footprints give the same traces, and the library filter costs 72 % less.
- Rule 3 failed as written (motion P8, first five pairs). The replication declared after it finds no effect
  over all motion pairs (10 new pairs and all 15 cover 0), but 9 of the 10 v3 motion pairs are negative, so a
  small v3-motion precision cost is not excluded (4.4). The PR is opened as a draft for that reason. No mechanism
  for such a cost is known: the terms move by `1e-4` and fixed footprints give the same traces.
- The kernel is left as it is. Its tail matters to nothing else measured here: the moat's truncation is inside
  its documented bound and the plane fit's residual is static. If a later use needs a compact low-pass (a
  canvas shared by construction, a GPU port), option C (box cascade) is the candidate, and it changes every
  flattened frame.
- For seeding and Apply (`2026-11-28-seeding.md`, merged while this was measured): the canvas-packing allowance
  of the rebuild check (`seed::packing_bound`, `seed::LowpassTail`) is removed here, and `check_rebuild` judges
  with `REBUILD_TOLERANCE` alone. `qc_eval sim static_s5 --frames 2000 --apply-self-check` on the rebased branch
  (380 cells, 237 with skirts): the Apply rebuild and the seeded rebuild are both bit-identical to the run's
  library (largest filtered and moat difference 0), where the seeding note found the filtered columns differing
  on main.
