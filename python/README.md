# CaLab Python

Calcium imaging analysis tools -- deconvolution, simulation, and data preparation. Python companion package for the [CaLab](https://github.com/miniscope/CaLab) web tools.

The `calab` package runs the **same Rust FISTA solver** used by the CaLab web apps (compiled to a native Python extension via PyO3), and provides two deconvolution approaches:

- **CaTune** -- interactive parameter tuning in the browser, then batch deconvolution with those parameters. Uses established FISTA deconvolution with a double-exponential kernel.
- **CaDecon** -- automated deconvolution that estimates the calcium kernel and parameters from your data. A new approach developed by the CaLab team.

Plus utilities for loading data from common pipelines, synthetic trace simulation with ground truth, and batch processing from scripts.

> **Full documentation:** [calab.readthedocs.io](https://calab.readthedocs.io)

## Installation

```bash
pip install calab

# Optional: CaImAn HDF5 and Minian Zarr loaders
pip install calab[loaders]

# Optional: headless browser for batch CaDecon runs
pip install calab[headless]
playwright install chromium
```

Requires **Python 3.11+**. Pre-built wheels include the compiled Rust solver and the CaBaNA core for Linux, macOS, and Windows -- no Rust toolchain needed.

## CaBaNA and CaLab projects

`calab` reads what the CaLab apps write and runs CaBaNA's analyses headless through the same Rust core as the browser (one wheel holds the solver and the CaBaNA core: `calab._native`).

```python
import numpy as np
from calab import behavior, cabana
from calab.io import load_cala_export, load_cadecon_result, load_behavior
from calab.project import Project

# Behaviour processed in Python becomes a calab-behavior artifact: calab-behavior.json and the npz of
# its arrays (positions NaN where lost). Pose, arena and zones, clocks and their sync are optional:
behavior.write("behavior/", "session-1", position=xy, rate_hz=30.0, units="px", clock="camera")
b = load_behavior("behavior/")                   # b.position, b.pose, b.clocks, b.clock_to_neural("camera")

project = Project.open("data/mouse-1")          # the folder holding calab-project/
behavior.register(project, "session-1", behavior.build("session-1", position=xy, rate_hz=30.0, units="px"))

session = cabana.load_session(project, "session-1")   # CaDecon activity if present, else cala traces
run = cabana.analyze_session(session, {"null": {"seed": 7, "n_shuffles": 1000}, "preprocess": {"arena": {"cm_per_px": 0.1}}})
run.place.is_place, run.place.information_p_adj, run.table()
cabana.write_results(project, run)               # a new cabana run of the project
```

`load_cala_export` gives the cells, footprints and traces of one session; its `keep_mask` (height × width, 1 = kept, `None` in an export without it) is the region cala solved every frame in: the pixels that held data in every frame after motion correction. Footprints and traces cover only those pixels.

The same from a shell: `calab cabana place data/mouse-1 session-1 --params params.json`. The parameters are CaBaNA's `CabanaParams` (a partial object takes the defaults, see `crates/cabana/schema/cabana-params.schema.json`). The same data, parameters and seed give bit-identical null plans, p-values and place-cell calls in Python, in the browser and in native Rust. `calab.cabana.PLACE_ANALYSIS_ID` is the id that keys the place null plan.

The auROC of behaviour states runs the same way: `states = cabana.states_from_bouts(frame_t, ["other", "social"], bouts)` (or `states_from_labels`, from labels per sample; camera times are converted with the params' clock) and `cabana.auroc(activity, fs_hz, states, speed, params)` give, per comparison (each state vs the rest, and the `auroc.pairs`), the auROC, p-values, corrected p-values and selective cells, bit-identical to the browser. Each comparison also carries `speed_ks` (the KS distance between its two groups' speeds) and `speed_confound_warn`; `params={"auroc": {"speed_strata": True}}` compares only frames of similar speed. `calab.cabana.AUROC_ANALYSIS_ID` keys its null plans. Files of any other version than the current ones (project files 2, cala export 10, CaDecon activity 1, `calab-behavior` 2) are refused, never converted.

Peri-event responses (PETH) of one event set, on arrays:

```python
onsets, n_short = cabana.epoch_events(starts_s, stops_s, "onset", min_epoch_s=0.5)
events = cabana.camera_to_neural(onsets, params)   # when the epochs were scored on the camera clock
r = cabana.peth(activity, neural_t, events, {"peth": {"direction": "excited"}})
r.response, r.response_p_adj, r.curve, r.latency_s, (r.n_outside, r.n_edge, r.n_overlap)
```

`cabana.label_events` gives the onsets or offsets of a per-neural-frame label. The test, the bands and the latency are defined in `crates/cabana/src/peth.rs`; `calab.cabana.PETH_ANALYSIS_ID` keys the PETH null plan, and results are bit-identical to the browser's. `r.period_s` (the period of strictly periodic events, else `NaN`) and `r.baseline_gap_s` (seconds between the baseline and the response windows) carry the two warnings the app shows. A run the app recorded re-runs headless with `cabana.analyze_auroc_session(session, params, record["states"])` and `cabana.analyze_peth_session(session, params, record["events"])`: they read the same behaviour sources (epoch sets, label columns, marker sets) from the session's artifact and give the results, the resolved parameters and the run record.

**How far to trust the p-values of short sessions.** Place cells and the auROC test each cell against circular shifts at least `null.min_shift_s` (20 s) away from the observed alignment. Leaving out those near shifts makes the raw p-value run somewhat low in short sessions. Measured on simulated untuned cells, at α = 0.05 and 1000 shuffles (Markov-burst firing, 10 s behaviour states for the auROC):

| Test                | 5 min, events | 5 min, calcium | 20 min, events | 20 min, calcium |
| ------------------- | ------------- | -------------- | -------------- | --------------- |
| auROC (two-sided)   | 0.061–0.068   | 0.076–0.078    | 0.051–0.055    | 0.054           |
| Spatial information | 0.058         | 0.059          | 0.048–0.054    |                 |
| Map stability       | 0.046         | 0.054          | 0.052          |                 |

The default place call needs both tests, each corrected across cells, and stays far below α. With 30 s states the 20-minute auROC rate is 0.057–0.060. In short sessions the observed alignment also lands beyond every shift more often than the p-value's floor implies. In 5-minute sessions where every cell is untuned, Benjamini-Hochberg made at least one auROC discovery in 19 % of calcium sessions (1 % on events). Treat auROC discoveries in short calcium sessions where all cells may be untuned as unreliable. The PETH test uses the same shift plan and the same exclusion of near shifts, so treat its corrected discoveries in short sessions the same way (its own calibration, without a BH rate by session length: `tools/cabana-eval/results/2026-12-01-peth.md`); the app warns below `inference.short_session_s` (600 s) on both analysis cards. Sources: `tools/cabana-eval/results/2026-12-01-shift-null-bursts.md` and `2026-12-01-calibrated-p.md`.

## CaTune: Interactive Parameter Tuning

Choose your deconvolution parameters visually in the browser, then apply them in batch.

### 1. Tune in the browser

```python
import numpy as np
import calab

traces = np.load("my_traces.npy")  # (n_cells, n_timepoints)

# Opens CaTune in the browser -- tune parameters, click Export
params = calab.tune(traces, fs=30.0)
# Returns: {'tau_rise': 0.02, 'tau_decay': 0.4, 'lambda_': 0.01, 'fs': 30.0, 'filter_enabled': False}
```

### 2. Batch deconvolution

Apply the parameters you chose (or values from the literature) across all traces:

```python
activity = calab.run_deconvolution(
    traces, fs=30.0,
    tau_r=params["tau_rise"],
    tau_d=params["tau_decay"],
    lam=params["lambda_"],
)

# Full diagnostics: baseline, reconvolution, convergence
result = calab.run_deconvolution_full(traces, fs=30.0, tau_r=0.02, tau_d=0.4, lam=0.01)
```

> **Note:** The deconvolved output represents scaled neural activity, not discrete
> spikes or firing rates. The signal is scaled by an unknown constant (indicator
> expression level, optical path, etc.), so absolute values should not be
> interpreted as spike counts.

### 3. From a CaTune export JSON

```python
params = calab.load_export_params("catune-params.json")
activity = calab.deconvolve_from_export(traces, "catune-params.json")
```

## CaDecon: Automated Deconvolution

CaDecon estimates the calcium kernel and deconvolution parameters from your data -- no manual tuning needed.

### Interactive mode

```python
result = calab.decon(traces, fs=30.0)
```

### Autorun mode

```python
result = calab.decon(traces, fs=30.0, autorun=True)

print(result.activity.shape)    # (n_cells, n_timepoints), float32
print(result.kernel_slow.shape) # estimated slow kernel waveform
print(result.metadata)          # tau values, convergence info, etc.
```

### Headless mode (batch processing)

Run without a browser window. Requires `pip install calab[headless]` and `playwright install chromium`.

```python
# Single run
result = calab.decon(traces, fs=30.0, headless=True, autorun=True)

# Batch processing (reuses one browser across datasets)
from calab import HeadlessBrowser
with HeadlessBrowser() as hb:
    for traces, fs in datasets:
        result = calab.decon(traces, fs, headless=hb, autorun=True)
```

## Loading Data

```python
# CaImAn HDF5 -- reads traces and sampling rate directly
traces, meta = calab.load_caiman("caiman_results.hdf5")

# Minian Zarr -- reads traces, sampling rate must be provided
traces, meta = calab.load_minian("minian_output/", fs=30.0)

# Both return (ndarray, dict) with shape (n_cells, n_timepoints)
```

Requires `pip install calab[loaders]`.

`load_minian` reads a Zarr directory and accepts only numeric or boolean arrays stored with
standard lossless compression (Blosc, Zstd, Zlib, GZip, LZ4, BZ2, LZMA; delta and shuffle filters),
which covers what Minian writes (Blosc). It raises `ValueError` for anything else, such as object arrays or the
pickle codec, because those could run code from a folder you did not write.

### Saving for CaTune

```python
calab.save_for_tuning(traces, fs=30.0, path="my_recording")
# Creates my_recording.npy + my_recording_metadata.json
```

## Synthetic Data Simulation

Generate synthetic calcium traces with ground truth for testing and benchmarking. The simulation runs in Rust for performance.

```python
result = calab.simulate()

print(result.traces.shape)              # (100, 27000)
print(result.ground_truth[0].spikes)    # spike counts at imaging rate for cell 0
```

Available presets: `gcamp6f`, `gcamp6s`, `gcamp6m`, `jgcamp8f`, `ogb1`, and `clean` (minimal noise, for debugging). These are approximate starting points for generating synthetic data.

Custom configuration with Pydantic models:

```python
from calab import SimulationConfig, KernelConfig, NoiseConfig, PoissonConfig

config = SimulationConfig(
    num_cells=20,
    num_timepoints=9000,
    fs_hz=30.0,
    kernel=KernelConfig(tau_rise_s=0.05, tau_decay_s=0.3),
    spike_model=PoissonConfig(rate_hz=2.0),
    noise=NoiseConfig(snr=5.0),
)
result = calab.simulate(config)
```

## CLI

```bash
# CaTune: interactive tuning
calab tune my_traces.npy --fs 30.0

# CaDecon: automated deconvolution
calab cadecon my_traces.npy --fs 30.0 -o results

# Batch deconvolution with CaTune export params
calab deconvolve my_traces.npy --params catune-params.json -o activity.npy

# Convert from CaImAn/Minian to CaLab format
calab convert caiman_results.hdf5 --format caiman -o my_recording

# Show file info
calab info my_traces.npy

# CaBaNA place cells of one session of a CaLab project, written as a run of the project
calab cabana place data/mouse-1 session-1 --params params.json

# Print version
calab --version
```

## API Reference

For full API documentation with parameter details, see [calab.readthedocs.io](https://calab.readthedocs.io).

### CaTune

| Function                                                | Description                                                          |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| `tune(traces, fs, ...)`                                 | Open CaTune in browser for interactive tuning                        |
| `run_deconvolution(traces, fs, tau_r, tau_d, lam)`      | FISTA deconvolution, returns activity array                          |
| `run_deconvolution_full(traces, fs, tau_r, tau_d, lam)` | Full result with baseline, reconvolution                             |
| `load_export_params(path)`                              | Load params from CaTune export JSON                                  |
| `deconvolve_from_export(traces, params_path)`           | Load params + deconvolve in one step                                 |
| `save_for_tuning(traces, fs, path)`                     | Save traces for CaTune browser                                       |
| `load_tuning_data(path)`                                | Load traces saved by save_for_tuning                                 |
| `DeconvolutionResult`                                   | Namedtuple: activity, baseline, reconvolution, iterations, converged |

### CaDecon

| Function / Type                                    | Description                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------- |
| `decon(traces, fs, ...)`                           | Open CaDecon in browser                                                           |
| `HeadlessBrowser()`                                | Context manager for headless browser sessions                                     |
| `solve_trace(trace, tau_rise, tau_decay, fs, ...)` | Single-trace InDeCa pipeline                                                      |
| `estimate_kernel(traces_flat, spikes_flat, ...)`   | Free-form kernel estimation                                                       |
| `fit_biexponential(h_free, fs, ...)`               | Bi-exponential kernel fit                                                         |
| `CaDeconResult`                                    | Namedtuple: activity, alphas, baselines, pves, kernels, fs, metadata              |
| `SolveTraceResult`                                 | Namedtuple: s_counts, alpha, baseline, threshold, pve, iterations, converged, ... |
| `BiexpFitResult`                                   | Namedtuple: tau_rise, tau_decay, beta, residual, fast-component fields, fit_mode  |

> **Non-finite input:** the deconvolution/fit entry points (`run_deconvolution*`, `solve_trace`, `estimate_kernel`, `fit_biexponential`, and the batch paths) raise `ValueError` if an input trace/array contains `NaN` or `Inf`, rather than returning garbage. `fit_biexponential`'s `fit_mode` reports the outcome (`"TwoComponent"` / `"SlowOnly"` / `"Degenerate"` / `"Empty"`).

### Shared Utilities

| Function                                          | Description                            |
| ------------------------------------------------- | -------------------------------------- |
| `build_kernel(tau_rise, tau_decay, fs)`           | Double-exponential calcium kernel      |
| `bandpass_filter(trace, tau_rise, tau_decay, fs)` | FFT bandpass filter from kernel params |
| `compute_lipschitz(kernel)`                       | Lipschitz constant for FISTA step size |
| `tau_to_ar2(tau_rise, tau_decay, fs)`             | AR(2) coefficients from tau values     |

### Loaders

| Function                 | Description                            |
| ------------------------ | -------------------------------------- |
| `load_caiman(path, ...)` | Load traces from CaImAn HDF5 file      |
| `load_minian(path, ...)` | Load traces from Minian Zarr directory |

### Simulation

| Function / Type         | Description                                                                   |
| ----------------------- | ----------------------------------------------------------------------------- |
| `simulate(config, ...)` | Generate synthetic calcium traces with ground truth                           |
| `presets`               | Built-in indicator presets (gcamp6f, gcamp6s, gcamp6m, jgcamp8f, ogb1, clean) |
| `SimulationConfig`      | Top-level simulation configuration (Pydantic model)                           |
| `SimulationResult`      | Result with traces array and per-cell ground truth                            |
| `CellGroundTruth`       | Per-cell ground truth: spikes, clean_calcium, alpha, snr, tau values          |
| `KernelConfig`          | Double-exponential kernel parameters                                          |
| `MarkovConfig`          | Two-state HMM spike generator (default)                                       |
| `PoissonConfig`         | Homogeneous Poisson spike generator                                           |
| `NoiseConfig`           | Gaussian + optional shot noise                                                |
| `SinusoidalDrift`       | Deterministic sinusoidal baseline drift                                       |
| `RandomWalkDrift`       | Mean-reverting random walk drift (default)                                    |
| `PhotobleachingConfig`  | Exponential photobleaching model                                              |
| `SaturationConfig`      | Hill equation indicator saturation model                                      |

## Lab server: share pull job (`scripts/backup_shares.py`)

Pulls every finished CaLab share from R2 onto solaris, reviewed or not, and drops deleted
and rejected ones. R2 only holds a share until this job has it: a grace period after a pull
is confirmed (72 h by default) the edge function deletes the share from R2, and the copy here
is the only one. Standard library only; outbound HTTPS only; needs just the ingest token.
Details in the script's docstring.

- **Inputs:** the `share` edge function (`ingest_list`, `ingest_download_url`), with
  `SUPABASE_URL` and `INGEST_TOKEN` from `~/calab-ingest/ingest.env` (the same file as
  `ingest_donations.py`). The ingest token is the only credential; no Supabase key is sent.
  If `SHARE_INGEST_TOKEN` is set, it is sent instead of `INGEST_TOKEN` (the `share` function
  can have a token of its own, see `supabase/README.md`).
- **The pull list comes in pages** (`next_cursor`): each page is pulled before the next is
  asked for, so the run reaches every waiting share, also behind one that fails every time.
- **Outputs**, under `/mnt/data_1/mbrosch/calab_data` (override with `--dest` or
  `CALAB_SHARES_DEST`):
  - `unreviewed/<user_id>/<share_id>/`: a share the CaLab team has not reviewed yet. Nobody
    has looked at these files: do not open them with tools that run embedded code.
  - `<user_id>/<share_id>/`: an approved share. A share approved after its pull is moved
    here from `unreviewed/` by the next run.
  - Files `0444`, folder `0555`, plus `.share.json` (the `ingest_list` row).
- **Checks before R2 lets go of a share:** every file against its declared size and SHA-256
  as it downloads, flushed to disk, then read back from disk and checked again. Only then
  is the pull confirmed (`ingest_done`). A mismatch goes to `.rejected/<share_id>/` with
  `reason.txt` and is not confirmed, so R2 keeps the share; delete that folder to retry.
- **Disk space:** a share is pulled only if the disk keeps 50 GiB free after it
  (`--min-free-gb` or `CALAB_SHARES_MIN_FREE_GB`); otherwise it stays in R2 and the run fails.
- **Deleted and rejected shares:** every copy here is removed, then confirmed with
  `ingest_removed`.
- **Exit status:** 0 ok (or another run holds the lock), 1 a share failed or was rejected,
  2 configuration error. Try `--dry-run -v` first.
- **When it stops running:** shares pile up in R2 up to the bucket cap (1 TiB), the usage
  alert emails fire at 50 % and 80 %, and the review email of the next finished share warns
  about shares that waited more than 24 h. Nothing is lost: R2 keeps a share until its pull
  is confirmed, and for the grace period after.

Install: copy `backup_shares.py` next to `ingest_donations.py` in `~/calab-ingest`, then add
a second `ExecStart` to the `calab-ingest` service (a `Type=oneshot` unit runs them in order).
Prefix the donation line with `-` so a failed donation does not skip the pull:

```ini
[Service]
Type=oneshot
EnvironmentFile=%h/calab-ingest/ingest.env
ExecStart=-%h/calab-ingest/.venv/bin/python %h/calab-ingest/ingest_donations.py --dest /mnt/data_1/mbrosch/calab_donations
ExecStart=%h/calab-ingest/.venv/bin/python %h/calab-ingest/backup_shares.py --dest /mnt/data_1/mbrosch/calab_data
```

The `calab-ingest` timer runs hourly, which empties R2 soonest and retries a failed pull
within the hour. To pull once a day at a fixed time instead, set the timer to
`OnCalendar=*-*-* 03:00:00` with `Persistent=true`.

Then `systemctl --user daemon-reload`. Keep the existing unit's way of loading
`ingest.env` if it differs from `EnvironmentFile=`.
