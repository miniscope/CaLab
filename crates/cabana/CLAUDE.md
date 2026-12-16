# crates/cabana: conventions

The CaBaNA core (`calab-cabana`): behavioural and neural analysis of cala's traces, compiled to
WASM for `apps/cabana`. Repo-wide rules (comment policy, PRs) are in `/CLAUDE.md`. It shares
`crates/numerics` (linear algebra, the counter-based generator, quantiles) with `crates/cala`.

## Layout (`src/`)

| Module            | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rng`             | `StreamKind` and `stream(seed, analysis, kind)` over `calab_numerics::rng`; `RNG_VERSION`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `nullplan`        | null plans (integer arrays): `circular` shifts, `plan_hash`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `stats`           | `pvalue` (null counts to p-values), `correction` (Bonferroni, BH)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `params`          | `CabanaParams` and its JSON Schema (`schema/cabana-params.schema.json`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `preprocess`      | behaviour onto the neural frame clock: clock, resample, gaps, smoothing, speed, arena, grid, masks; `detmath` (`exp`, `sin`/`cos` without libm)                                                                                                                                                                                                                                                                                                                                                                                                        |
| `qc`              | position checks (lost samples, longest lost stretch, jumps, `jump_rows`; bridged and unbridged runs and dropped frames shown only), `qc::timing` (dropped frames and jitter, frame counts, camera coverage, clock progress), `qc::behavior` (epoch pairs, merge and drop of bouts, per-epoch flags), `qc::frame_labels` (join counts, binary-vs-categorical agreement) and `qc::labels` (markers outside the recording, the label registry); the position, timing and behavior checks are ported from CaBaNA with its limits, `Verdict` pass/warn/fail |
| `kernels`         | arena `grid` and frame labels, shifted binned `sums`, `ratemap`, `smooth`, `label`, `folds`, exact `rank` counts                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `shuffle`         | the streaming shift-null engine (`ShiftStatistic`, plan and cell slices)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `metrics`         | spatial information, map correlation, place `fields`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `place`           | the place-cell analysis (`analyze`, `PlaceStatistic`, `PLACE_ANALYSIS_ID`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `states`          | behaviour states per neural frame from bouts or labels (either clock), comparisons and their groups, the overlap policy                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `rebin`           | time bins: summed activity, mean covariate, states per bin (mixed bins left out or by majority, kept in place)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `confound`        | the KS distance between a comparison's two groups' speeds (the speed confound)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `auroc`           | the auROC analysis (`analyze`, `AurocStatistic`, speed bands, `AUROC_ANALYSIS_ID`); exact `2U` counts in `kernels::rank`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `peth`            | the PETH analysis (`analyze`, `PethStatistic`, event alignment and selection, the `period_s` and `baseline_gap_s` warnings, `PETH_ANALYSIS_ID`)                                                                                                                                                                                                                                                                                                                                                                                                        |
| `simulate`        | planted-tuning simulator (trajectory, place cells, Markov-burst or Poisson firing, rate drift, speed modulation)                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sim_states`      | planted-state simulator (bouts, state-dependent speed; state, speed or untuned cells)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `simulate_events` | planted event-response simulator (random or periodic events, excited and inhibited cells, coupled drift)                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Examples: `params_schema`, `parity_fixture`, `preprocess_fixture`, `auroc_fixture`, `peth_fixture`, `cabana_eval`, `auroc_eval` and `peth_eval`
(calibration and power, read by `tools/cabana-eval`; results notes in `tools/cabana-eval/results/`).

Bindings: `js.rs` and `js_preprocess.rs` (WASM, `jsbindings`, default) and `py_api.rs` (`pybindings`: numpy in and out, the same calls as the WASM surface;
`crates/pyext` builds it into the `calab` wheel as `calab._native._cabana`, read by `python/src/calab/cabana.py`). Tests: unit tests beside the code, `tests/parity.rs` and
`tests/wasm-parity.mjs` for the native-vs-WASM harness (preprocessing has its own case set:
`tests/fixtures/preprocess.json`, `tests/preprocess_parity.rs`, `tests/wasm-preprocess-parity.mjs`;
`cargo run --example preprocess_fixture` rewrites its outputs; so has the auROC: `tests/fixtures/auroc.json`,
`tests/auroc_parity.rs`, `tests/wasm-auroc-parity.mjs` and `python/tests/test_cabana_auroc.py`, rewritten by
`cargo run --example auroc_fixture`), and the PETH: `tests/fixtures/peth.json`, `tests/peth_parity.rs`,
`tests/wasm-peth-parity.mjs` and `python/tests/test_cabana_peth.py`, rewritten by `cargo run --example peth_fixture`.
The CaBaNA framework is the reference for methods: `tests/fixtures/framework.json` is written by the framework
(`scripts/export_calab_fixture.py` on its `backend-framework` branch; the commit is in the file) and `tests/framework_parity.rs`
checks the port's defaults and split-half stability against it. Never edit it by hand: change the framework, then regenerate it.
The auROC bindings are `js_auroc.rs` and `py_auroc.rs`; the PETH bindings are `js_peth.rs` and `py_peth.rs`; the timing and behavior checks' are `js_qc.rs` and `py_qc.rs`; position QC is in `js_preprocess.rs` (`positionQc`) and `py_qc.rs`.
The position, timing and behavior checks are tested against CaBaNA's own outputs, not native output: the folders `tests/fixtures/qc_position/` and `qc_behavior/` and the file `qc_timing.json` are copied from CaBaNA's
`qc_reference.json` (their README or `about` names the commit; the behavior one adds the parsed inputs the checks take). Fixture files stay under
500 lines: a large fixture is a folder with one file per key, read back by `tests/common/fixture_tree.rs`, `tests/fixture-tree.mjs` or `load_tree` in Python, checked by `tests/qc_position.rs`, `tests/qc_timing.rs`, `tests/qc_behavior.rs`,
`tests/wasm-qc-position.mjs`, `tests/wasm-qc-timing.mjs`, `tests/wasm-qc-behavior.mjs` and `python/tests/test_cabana_qc.py`. Text parsing (CSV to epochs, markers, frame labels) stays in `@calab/io`, so the
cases that only test CaBaNA's parse errors are skipped, and so is the position case `missingTimestamps` (the port refuses a sample with no time).
The WASM `placeCells`, `aurocCells` and `peth` take an optional last `onProgress(done, total)` (see `js_util::progress_hook`); it never changes a result, and the app cancels by terminating its worker.

## Features and CI

- CI runs in this directory: `cargo fmt --all --check`; `cargo clippy --all-targets
--no-default-features --features <jsbindings|pybindings> -- -D warnings`;
  `cargo test --no-default-features --features jsbindings`. `npm run test:wasm-parity` (repo
  root, after `npm run build:wasm`) checks the wasm32 build against the native reference.
- `npm run gen:params` rewrites the params schema; the drift test fails until it is run.

## Determinism

- A plan or p-value depends only on the data, the parameters and the seed: never on worker count,
  batch size, thread count or target. Every random draw is a pure function of
  `(seed, analysis id, stream kind, surrogate index, draw index)`; there is no sequential
  generator state shared between surrogates.
- A null plan is data (integer arrays), never a surrogate series. The run record keeps the seed,
  `RNG_VERSION` and `plan_hash` of each plan.
- A change to a stream's layout, a stream kind's number or a plan construction changes plans: bump
  `RNG_VERSION` and regenerate `tests/fixtures/parity.json` with `cargo run --example parity_fixture`.
- Float results that feed a comparison (observed value against null values) must come from the same
  kernel in the same summation order, so ties are exact on every target.
- No `rand`, no clock, no thread-count-dependent reduction in the core.
- `exp`, `sin`, `cos`, `hypot` and `atan2` differ in the last bit between the system library and wasm32.
  Code whose results are compared across targets uses `preprocess::detmath`, the `libm` crate or
  field operations and `sqrt` only.
- A shifted statistic is evaluated by the same kernel for shift 0 (observed) and every surrogate;
  a property test checks it equals the statistic of an explicitly rolled copy, bit for bit.

## WASM bindings

- Same rules as `crates/cala/CLAUDE.md`: `#[wasm_bindgen(js_name = camelCase)]`, errors through
  `js_err`, no panic on a public path, no binding without a caller (the parity script counts).
- `apps/cabana/src/lib/cabana-wasm.ts` is the only importer of `crates/cabana/pkg/`.

## Glossary

Use these terms in code, UI text and docs.

- **Analysis**: one metric computed for a session (place cells, auROC, PETH, ...); its stable
  numeric id is a coordinate of every random draw.
- **Null**: the distribution of the metric when behaviour and activity are unrelated, built from surrogates.
- **Surrogate** (shuffle): one draw from the null, addressed by its index.
- **Null plan**: the integer arrays (shifts, permutations, onsets) that define every surrogate of a run.
- **Stream**: the random draws of one purpose within an analysis (`StreamKind`).
- **Shift**: a circular roll of the activity against the behaviour, in frames.
- **Null counts**: `ge`, `le`, `n_valid`, the finite null values at or beyond the observed one.
- **Tail**: which end of the null is extreme (`Upper`, `Lower`, `Two`).
- **Family**: the set of tests a correction spans (for place cells: the cells of a session, per statistic).
- **Bin**: a square of the arena grid, `bin_cm` wide; a frame's **label** is its bin or none.
- **Occupancy**: seconds spent in a bin (speed-filtered frames).
- **Rate map**: activity per second in each valid bin; **valid** = occupancy at least `min_occupancy_s`.
- **Spatial information**: Skaggs information, bits per unit of activity ("bits per event").
- **Stability**: the correlation of the rate maps of two halves of the counted frames: first vs second half (default) or interleaved blocks.
- **Place field**: a connected set of bins at or above a fraction of the map's peak.
- **State**: a labelled behaviour (a zone, grooming, social contact) that holds or not at each frame;
  a frame is **scored** when its states are known.
- **Comparison**: a state against the rest of the scored frames, or against another state; its
  two **groups** are sets of behaviour frames.
- **auROC**: the probability that the activity at a frame of the first group exceeds the activity at
  a frame of the second, ties counting one half; 0.5 is chance.
- **Speed band**: a range of speeds of `speed_stratum_cm_s`; the speed-stratified auROC
  (`speed_strata`) compares only frames in the same band.
- **Speed confound**: the KS distance between the speeds of a comparison's two groups; above
  `speed_confound_ks` the comparison is flagged.
- **Time bin**: consecutive frames summed into one sample before an analysis.
- **Gain** (simulator): a place cell's peak rate increase at its field centre, as a multiple of its base rate;
  for an event-responsive cell, its rate change during the response (negative: inhibited).
- **Event**: an instant on the neural clock (a marker, a TTL, an epoch onset or offset) placed on its
  nearest neural frame. An **event set** is one PETH analysis; its cells form the correction family.
- **Event window**: `[−pre_s, post_s)` around an event; it decides the edge and overlap rules.
  **Baseline** and **response windows** lie inside it.
- **Per-event difference**: response-window mean minus baseline-window mean of one event.
  **Response**: their mean (activity units); the tested statistic is the response over its standard error
  across events (studentised).
- **Curve** (PETH): per bin, the mean over events of the bin's mean minus the event's baseline mean.
  **Latency**: when the curve first leaves the simultaneous null band, held for `latency_hold_s`.
