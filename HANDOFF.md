# HANDOFF: CaBaNA C1 auROC core (branch `feat/cabana-c1-auroc`)

Worktree `/Users/daharoni/Projects/CaLab-wt-cabana-c1`, rebased on origin/main after #693; pushed.
No PR is open yet. Delete this file before the PR is opened, or in its last commit.

## Done (committed and pushed)

- **Rust core** (`crates/cabana/src`):
  - `kernels/rank.rs`: integer `2U` per shift (ties exact), optionally within strata;
    O(non-zero samples + strata) per shift.
  - `states.rs`: states from bouts or labels, camera clock converted in Rust; comparisons
    `VsRest` / `Pair`; overlap policy `Allow` / `Exclude` / `Error`.
  - `rebin.rs`: time bins; `DropMixed` / `Majority`; unscored bins stay in place.
  - `covariate.rs`: speed-matched plan, built per comparison, with exact KS counts and
    diagnostics (mean, max and min KS; groups KS).
  - `auroc.rs` (+ `auroc/tests.rs`): `analyze`, `AUROC_ANALYSIS_ID = 2`, speed bands
    (`speed_stratum_cm_s`).
  - `sim_states.rs`; `params/auroc.rs`, which adds one `auroc` field to `CabanaParams`; schema
    regenerated.
  - `simulate.rs`: only `normal` / `poisson` made `pub(crate)`.
- **Bindings**:
  - WASM `js_auroc.rs`: `statesFromBouts`, `statesFromLabels`, `aurocCells`,
    `simulateStateSession`.
  - Python `py_auroc.rs` + `python/src/calab/_auroc.py`, re-exported in `calab.cabana`:
    `auroc`, `states_from_bouts`, `states_from_labels`, `States`, `AUROC_ANALYSIS_ID`.
- **Parity**: `tests/fixtures/auroc.json` (5 cases), checked by `tests/auroc_parity.rs`,
  `tests/wasm-auroc-parity.mjs` (added to the root `test:wasm-parity`) and
  `python/tests/test_cabana_auroc.py`. All three agree bit for bit. Regenerate the fixture with
  `cargo run --example auroc_fixture`.
- **Eval**:
  - `examples/auroc_eval.rs`;
  - `tools/cabana-eval/run_auroc.sh`, `summarize_auroc.py` and `test_summarize_auroc.py`;
  - the results note `tools/cabana-eval/results/2026-12-01-auroc.md`, which has criteria and
    setup only; its Results section is still "pending".
- **Docs**: `crates/cabana/CLAUDE.md` (layout, glossary), the eval README, the Python README,
  the CHANGELOG.
- **Checks passed**:
  - cabana: fmt, clippy jsbindings and pybindings, cargo test;
  - pyext: fmt, clippy;
  - Python: ruff, mypy, pytest (915 passed);
  - `node --test` on all three wasm parity files;
  - `python3 -m unittest discover tools/cabana-eval`.

## Eval status

Running at handoff, started by `run_auroc.sh` through `heavy.sh`:

- Output: `/private/tmp/claude-503/-Users-daharoni-Projects-CaLab/73bc0365-83ee-4d11-8309-f3d83735df68/scratchpad/cabana-c1/runs/`
- Log: `.../cabana-c1/run.log`; the last line is `exit N` when done.

If the scratchpad is gone, rerun with
`~/Projects/cala-data/runs/cleanup-2026-11-27/heavy.sh tools/cabana-eval/run_auroc.sh OUTDIR`
(about 1 h, under 1 GB). Then run `python3 tools/cabana-eval/summarize_auroc.py OUTDIR/*.tsv`.

Results so far (20 seeds, 1200 s, 1000 shuffles; FPR = raw p < 0.05, mean [95 % t CI over seeds]):

- **No confound (speeds 5/5): calibrated in every arm.**

  | Regime                | Activity | FPR                  |
  | --------------------- | -------- | -------------------- |
  | Markov                | events   | 0.065 [0.049, 0.081] |
  | Poisson               | events   | 0.051 [0.037, 0.065] |
  | Markov                | calcium  | 0.050 [0.033, 0.067] |
  | Poisson               | calcium  | 0.056 [0.041, 0.071] |
  | Markov, 600 s         | events   | 0.054 [0.038, 0.070] |
  | Markov, pair s1 vs s2 | events   | 0.055 [0.042, 0.068] |

  Variants `s2`, `b1`, `bm1`, `m0.1` and `seed1` are all similar.

- **Power, Markov events, BH-corrected, by state gain:**

  | State gain | Power |
  | ---------- | ----- |
  | −0.5       | 0.35  |
  | 0.5        | 0.22  |
  | 1          | 0.62  |
  | 2          | 0.95  |

  Poisson: about 1.0. At 600 s, power is lower (gain 1: 0.35).

- **Moderate confound (speeds 4/6, groups KS 0.21), Markov events; FPR on speed-only cells:**

  | Variant             | Speed-only FPR                                        |
  | ------------------- | ----------------------------------------------------- |
  | plain               | 0.222 [0.188, 0.256]                                  |
  | `m0.2`              | 0.222                                                 |
  | `m0.15`             | 0.213                                                 |
  | `m0.1`              | 0.180 [0.149, 0.211]                                  |
  | `m0.05`             | 0.47; only about 28 shifts accepted, not a valid test |
  | `s1` (bands 1 cm/s) | 0.029 [0.019, 0.040]                                  |
  | `s2`                | 0.034 [0.023, 0.046]                                  |
  | `s4`                | 0.043 [0.031, 0.056]                                  |
  - Poisson: plain 0.89; `s2` 0.014.
  - Power of state + speed cells (gain 1, BH): plain 0.90; `s2` 0.41; `s4` 0.49. Bands cost power.

- **Speed-matched null, mechanism:**
  - A plain shift's KS is about half of the groups' KS, so a tolerance below that accepts almost
    nothing, and a tolerance above it is the plain null.
  - It keeps at most about a third of the speed effect before acceptance collapses: with
    noise-free cells, the null keeps a ratio of 0.15–0.36 of a speed effect and about 0.01 of a
    state effect.
  - **It cannot meet the gate.** The deterministic probe was in the auROC tests and has been
    deleted; the numbers are in this file.
- **Calcium lags speed**, so bands alone leave about 19 % FPR (probe, 4 seeds). Bands of 2 cm/s
  with a time bin of 2 s bring it to about 4 % (probe). The `conf*_markov_calcium` arms measure
  this properly.
- **Open calibration finding.** Untuned Markov-burst cells under the plain shift sit at 6–7 %, in
  both tails symmetrically. In the conf4-6 arm the interval excludes 0.05: 0.072 [0.052, 0.091].
  Poisson is fine. The place-cell note shows a similar, non-significant excess (Markov 20 min
  0.056). The cause has not been investigated: circular-shift approximation on bursty activity,
  rate dependence, or session length.
- **Cost on one thread** (100 cells, 1000 shuffles, 36 000 frames):

  | Activity             | Time                               |
  | -------------------- | ---------------------------------- |
  | events               | 0.4 s                              |
  | dense calcium traces | 45 s (every frame is its own rank) |
  | calcium with `b2`    | 0.9 s                              |

## Remaining

1. When the eval finishes, run the summarizer and fill in the Results section of the results note.
   State the answer first, then the tables (calibration, confound, tolerance sweep, bands, calcium
   - bins, power, cost), the open Markov finding, and the go/no-go against the pre-written criteria.
2. Pick defaults from the results. `speed_stratum_cm_s` is 0 (off) and `match_tolerance` is 0.1.
   Changing a default changes the schema: run `npm run gen:params`. Fixture cases set their params
   explicitly, so they are unaffected.
3. Delete HANDOFF.md, then open the PR, ready for review, titled
   "feat(cabana): auROC core: …" with "core" in the title. The PR body must:
   - flag the **deviation from the brief**: the speed-matched null as specified cannot hold the
     FPR at α under a real confound, so a speed-stratified auROC was added and does. Say what
     decides between them: keep bands as the confound control and drop the matched null, or keep
     it as a measured option. Say how the loser is removed;
   - note that the regenerated `cabana-params.schema.json` will conflict with B4; rerun
     `npm run gen:params` on rebase;
   - include the parity statement and the cost numbers;
   - end with the required footer.
4. Workspace UI (2.1b) comes after B4.

## Open questions for the PI

- Should the matched null be dropped in favour of speed bands, or kept as an option?
- Default band width: 2 cm/s? Should a time bin be recommended or required for calcium traces?
- The Markov circular-shift excess at about 6–7 %: investigate now (it also affects place cells)?
- Speed bands cost power on state + speed cells. Accept that?
