# crates/cala: conventions

The cala engine (`calab-cala`): raw 1-photon video to footprints and traces, compiled to WASM for
`apps/cala`. Repo-wide rules (comment policy, PRs) are in `/CLAUDE.md`; the domain glossary
(Discover, Final settle, Extract, look-back, Background settle, visits, factors) is in
`apps/cala/CLAUDE.md`. Use those terms here too.

## Layout (`src/`, pipeline order; module docs in `src/lib.rs`)

| Module       | Role                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------- |
| `avi`        | AVI header and frame-offset parsing on byte ranges (`js_avi.rs` is its binding)          |
| `preprocess` | hot pixels, flattening, line artifacts, flicker, flat field, background floor, noise map |
| `motion`     | rigid and piecewise-rigid registration, warps, session alignment                         |
| `discover`   | the slow loop: add, merge, refine; visits, reservoir, look-back scheduling, visit rate   |
| `trace`      | the fast loop: traces from a swappable footprint library                                 |
| `compress`   | windowed low-rank factors, factor files, history review, Extract on factors              |
| `qc`         | online QC of traces, footprints and demixing                                             |
| `params`     | `CalaParams`: the run parameters, their schema, migrations and engine-unit view          |

Each module's WASM binding is its `js.rs`; the Python stub is `src/py_api.rs`. Tests: unit tests in
`*/tests.rs`, integration and property tests in `tests/` (shared helpers in `tests/common/`).

## Features and CI

- `jsbindings` (default): the WASM surface. `pybindings`: a version-only stub, kept on purpose so
  cala can be exposed to Python later; CI lints it. `diagnostics`: opt-in capture for evals,
  never in shipped builds. `timing`: stage timers for measurement, no result changes.
- CI runs, in this directory: `cargo fmt --all --check`; `cargo clippy --all-targets
--no-default-features --features <jsbindings|pybindings|diagnostics> -- -D warnings`;
  `cargo test --no-default-features --features jsbindings`; and
  `cargo test --no-default-features --features diagnostics --lib discover::diagnostics`.
- `npm run gen:params` (repo root) regenerates the params schema, the golden engine views and
  the TS types after a change in `src/params`; the drift tests fail until it is run.
- The engine's config structs (`SlowLoopConfig`, `PreprocessConfig`, `MotionConfig`, ...) are
  built from params by `params::engine::Engine`. Every wasm constructor that needs a config takes
  a `ResolvedParams` handle (`params/js.rs`: `resolveParams`, `ResolvedParams.fromJson`), never
  loose arguments; `qc_eval`'s flags become params with `params::loose`. A config built by hand
  (tests) skips that and has fingerprint 0.
- `npm run build:wasm` (repo root) builds `pkg/` with wasm-pack and `+simd128` (`.cargo/config.toml`).

## WASM bindings

- Exports use `#[wasm_bindgen(js_name = camelCase)]` for methods, getters and functions; Rust
  names stay snake_case. (`cala_version` is the one existing snake_case export.)
- Errors cross the boundary as `JsError` through one helper (`js_err`, in `src/js_util.rs`); do not add another per-module copy. Public paths return typed errors and never panic:
  a panic traps and leaves the module unusable in its worker.
- No binding without a caller in `apps/cala` (or a script that loads `pkg/`). A setting the app
  can change is a params field read through `ResolvedParams`, not a binding argument or setter.
- Changing a binding means changing, in the same PR: `apps/cala/src/lib/cala-wasm.ts` (the only
  import point), hand-written TS mirrors such as `SlowLoopLike` in `src/lib/slow-runner.ts`,
  and the test fakes that implement them. Then run `npm run typecheck` and the cala tests.
- Wire formats (library bytes, factor files, `CALA*` headers) are versioned: bump the version and
  keep reading the old one when existing exports or run records depend on it.

## Determinism

- Output depends only on input, settings and seeds: never on wall time, thread count, worker
  count or machine speed. Schedules count frames or data, not milliseconds.
- The SIMD build is bit-identical to the scalar build; keep it so (no float reassociation tricks).
- A refactor is bit-identical. Gate: build `qc_eval` on `main` and on the branch
  (`cargo build --release --example qc_eval`), run both with the same sims, flags and
  `--slow-seed`, including the app's shipped settings (look-back + settle), and require identical
  output files; say so in the PR body. Anything that changes bits is a behaviour change and needs
  a paired multi-seed eval (`tools/cala-eval/README.md`) with a results note.
- Shared numeric helpers (median, MAD, Pearson, NNLS) are merged only when bit-identical.
- The dense linear algebra of the compression (QR, Jacobi eigensolver, ridge Cholesky) lives in
  `crates/numerics`, shared with `crates/cabana`; a change to it is held to the same bit-identity gate.

## Eval and benchmark code (protected)

- `examples/` (`qc_eval`, `discover_eval`, `motion_eval`, `compress_bench`, ...) and
  `tools/cala-eval` are the measurement record. `qc_eval` silently ignores unknown flags.
- `qc_eval` runs `CalaParams`: with no flags, the app's default params (its run-control flags,
  such as the visit schedule, budget and settle model, keep their own defaults; `--motion` runs the
  app's rigid registration, `--motion nonrigid` the piecewise-rigid one). `--params FILE` layers a partial params file on top (a key that is not a
  params field is an error), its config flags are overrides of params fields (`PARAM_FLAGS` in
  `examples/common/eval_params.rs`),
  and `--dump-params` prints the params, their fingerprint and the engine view, then stops. A new
  result-changing switch is a params field plus a row in `PARAM_FLAGS`.
  `tools/cala-eval/presets/qc-eval-legacy.json` is the engine's own configuration (cluster replay,
  merge guard and look-back off, non-rigid motion), the no-flag arm of older results notes: pass
  it to reproduce one.
- Before removing an example flag, an arm or a code path it reaches, grep `tools/`,
  `tools/cala-eval/results/` and `apps/cala/scripts/` for it. If a results note relies on it, it
  stays unless the experiment is concluded and the removal PR says so.
- New engine behaviour gets its `qc_eval` switch and a results note in `tools/cala-eval/results/`
  (`YYYY-MM-DD-topic.md`); code comments link the note instead of quoting its numbers.
