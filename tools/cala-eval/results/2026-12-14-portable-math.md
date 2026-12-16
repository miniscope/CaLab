# The engine's math from libm on every target (14 Dec 2026)

The engine's transcendental functions (`exp`, `ln`, `powf`, `sin`, `cos`, ...) come from the `libm` crate on
every target instead of std's, which differ between the wasm32 build (a musl port) and a native build (the
platform's libm). The app's wasm32 build is unchanged; `qc_eval`'s native bits change. Does that change its
results?

## Answers

- **No shift detected; the outputs are a reseed.** The final libraries differ from main's, as a different seed's
  would. Paired branch − main over seeds 5–9, mean ± 95 % t-CI (n = 5); no gate was declared before the run, so read
  these as bounds (about ±4 false cells per motion run, ±1 per static run, ±0.7 pp recall):

  | group     | recall         | false cells | median trace r (common units) |
  | --------- | -------------- | ----------- | ----------------------------- |
  | v3_static | −0.002 ± 0.007 | +0.4 ± 0.7  | −0.0002 ± 0.0004              |
  | v3_motion | −0.001 ± 0.003 | +0.8 ± 4.1  | +0.0006 ± 0.0012              |

  Runs have about 705–765 cells and 2–54 false cells; every run made the same number of visits (1432) in both arms.

- **The app's build is bit-identical.** Workshop CA1 in headed Chrome (`apps/cala/scripts/memory-measure.mjs
--single --headed --extract`), Look-back Off and Standard: the final library, the live library and Extract's
  digests equal main's.

## Setup

- Binaries: `qc_eval` from origin/main 04956638 and from the branch (cdcc5052; the static runs of seeds 5–8 used
  its first commit e9d77cfc, which differs only in motion registration's `sin_cos`, not reached on static sims).
- Sims: v3_static and v3_motion seeds 5–9 (`$CALA_SIMS_V3`), 9600 frames, slow seed 1. Flags: `--scope
miniscope-v4 [--motion] --budget 249600000 --visit-rate 0.15 --batch 8 --passes 1 --joint-update all
--joint-sign all --merge-guard-sep 0.6 --lookback-drain 0 --settle-frames 9600 --settle-batch 16 --settle-steps
0.0625 --no-heldout --dump --slow-seed 1 --lookback 0` (Look-back Off, a recording's default).
- Scores: `binning_score.py score` and `paired`: recall = detectable units matched; false cells = unmatched final
  cells; trace r = median Pearson r of the signed Extract trace with the true calcium over the units matched in
  both arms.

## Limits

- One slow seed; five sims per recording.
- Time is not measured: the runs shared the machine with app runs and builds. The slow loop's deterministic work
  count (`slow_cost.tsv`) differs from main's by −0.7 % to +0.1 %.
- Still target-dependent, so native and wasm32 can differ there: the FFTs of motion registration, the compression's
  GEMMs and `calab-numerics`'s QR (`crates/cala/src/pmath.rs`).
