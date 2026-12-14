# CaLab

Calcium imaging analysis tools

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/miniscope/CaLab/actions/workflows/ci.yml/badge.svg)](https://github.com/miniscope/CaLab/actions/workflows/ci.yml)
[![GitHub Pages](https://github.com/miniscope/CaLab/actions/workflows/deploy.yml/badge.svg)](https://calab.miniscope.org/)
[![PyPI](https://img.shields.io/pypi/v/calab)](https://pypi.org/project/calab/)
[![Documentation](https://readthedocs.org/projects/calab/badge/?version=latest)](https://calab.readthedocs.io)

## What is CaLab?

CaLab is a suite of tools for calcium imaging analysis — finding cells in raw 1-photon video, recovering neural spiking activity from fluorescence traces, and relating that activity to behaviour. The tools run entirely in the browser (no installation, no server-side processing) and are backed by a fast FISTA solver written in Rust.

Your trace data never leaves the browser. The apps collect anonymous usage analytics through Supabase (country/region, screen size, browser family, referrer domain, app version, and high-level event names). Sharing parameters with the community is a separate, explicit opt-in that requires email sign-in.

For deconvolution, CaLab provides two approaches:

- **[CaTune](https://calab.miniscope.org/CaTune/)** — interactive parameter tuning. You choose the deconvolution parameters (rise time, decay time, sparsity) while watching the solver update in real time, then export them for batch processing.
- **[CaDecon](https://calab.miniscope.org/CaDecon/)** — automated deconvolution. Estimates the calcium kernel and deconvolution parameters directly from your data using the InDeCa algorithm — no manual tuning needed.

- **[Cala](https://calab.miniscope.org/Cala/)** (beta) — streaming cell finding. Reads a raw 1-photon Miniscope AVI folder in place and finds somatic footprints and extracts traces frame by frame, with quality-control indicators. See the **[user guide](apps/cala/USER_GUIDE.md)**.
- **[CaBaNA](https://calab.miniscope.org/CaBaNA/)** (beta) — behavioural and neural analysis. Opens an animal project made by Cala and CaDecon, imports the behaviour, and finds place cells, behaviour-state selectivity (auROC) and peri-event responses (PETH), each tested against time shifts of the cell's own activity. **Try example data** runs it on a simulated animal. See its **[README](apps/cabana/README.md)**.

- **[Storage](https://calab.miniscope.org/Storage/)** (beta) — data sharing. Upload recordings, behaviour, traces and results privately to the CaLab team (sign-in required); nothing is public.

A companion **[Python package](https://calab.readthedocs.io)** (`calab`) provides the same solver as a native Python extension, plus utilities for loading data from CaImAn and Minian, synthetic trace simulation, and batch processing from scripts.

An optional **community sharing** feature (powered by Supabase) lets users share and browse deconvolution parameters across datasets and indicators.

|                                                  |                                                    |
| ------------------------------------------------ | -------------------------------------------------- |
| ![CaTune screenshot](apps/catune/screenshot.png) | ![CaDecon screenshot](apps/cadecon/screenshot.png) |
| **CaTune** — interactive parameter tuning        | **CaDecon** — automated deconvolution              |

## Quick Start

### Browser (no install)

1. Open **[CaTune](https://calab.miniscope.org/CaTune/)** or **[CaDecon](https://calab.miniscope.org/CaDecon/)** in your browser
2. Try the built-in demo data to explore the interface
3. Drag and drop your own `.npy` or `.npz` file containing calcium traces
4. **CaTune:** adjust parameters with the sliders, then export as JSON
5. **CaDecon:** configure and run — results are computed automatically

CaDecon also opens an animal project that cala made: **Open animal folder** (the folder holding
`calab-project/`) lists the sessions and streams with cala's current result for each, and
**Load traces** loads a stream's traces with their cala cell ids and frame rate (by default only
the cells that pass cala's QC; untick **Load only the cells that pass cala's QC** for all). Where
the browser may write the folder, the run file is written when the run starts and updated when it
ends; a run left running by a closed page reads as interrupted. After a run,
**Save to project** writes `calab-project/runs/<run id>/calab-run.json` and
`<stream>/cadecon-activity.npz` (per-cell event counts, `cell_ids`, `alpha`, `baseline`, `pve`,
`frame_times_s`; read it with `np.load`) and updates the index. Where the browser cannot write
to the folder (Firefox, Safari), the same files download as one zip to unpack into the animal
folder. A CaDecon result made from a cala result that cala has since replaced is marked "made
from an older cala result".

### Python

```bash
pip install calab
```

```python
import numpy as np
import calab

traces = np.load("my_traces.npy")

# CaTune: interactive tuning in the browser
params = calab.tune(traces, fs=30.0)

# CaDecon: automated deconvolution
result = calab.decon(traces, fs=30.0, autorun=True)

# Batch deconvolution with known parameters
activity = calab.run_deconvolution(traces, fs=30.0, tau_r=0.02, tau_d=0.4, lam=0.5)
```

See the **[Python documentation](https://calab.readthedocs.io)** for the full API, guides, and CLI reference.

## Apps

| App                                             | Description                                                                        | Status |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- | ------ |
| [CaTune](https://calab.miniscope.org/CaTune/)   | Interactive deconvolution parameter tuning                                         | Stable |
| [CaDecon](https://calab.miniscope.org/CaDecon/) | Automated deconvolution with kernel estimation                                     | Stable |
| [Cala](https://calab.miniscope.org/Cala/)       | Streaming cell finding from raw Miniscope video ([guide](apps/cala/USER_GUIDE.md)) | Beta   |
| [CaBaNA](https://calab.miniscope.org/CaBaNA/)   | Place cells, auROC and PETH from calcium activity and behaviour                    | Beta   |
| [Storage](https://calab.miniscope.org/Storage/) | Share imaging and behaviour data privately with the CaLab team                     | Beta   |

## Python Package

The `calab` Python package runs the same Rust FISTA solver (compiled to a native extension via PyO3) and provides:

- **CaTune workflow** — `tune()` for interactive parameter selection, `run_deconvolution()` for batch processing
- **CaDecon workflow** — `decon()` for automated deconvolution, with headless mode for scripting/CI
- **Data loaders** — load traces from CaImAn (HDF5) and Minian (Zarr) pipelines
- **Simulation** — generate synthetic traces with ground truth for benchmarking
- **CaLab projects and CaBaNA** — `calab.project` and `calab.io` read the projects, Cala exports, CaDecon activity and `calab-behavior` artifacts the apps write; `calab.behavior` writes behaviour; `calab.cabana` runs CaBaNA's analyses headless through the same Rust core as the browser
- **CLI** — `calab tune`, `calab cadecon`, `calab deconvolve`, `calab convert`, `calab info`, `calab cabana place`

```bash
pip install calab                # core package
pip install calab[loaders]       # + CaImAn/Minian support
pip install calab[headless]      # + headless browser for CaDecon
```

> **Full documentation:** [calab.readthedocs.io](https://calab.readthedocs.io)

## Monorepo Structure

```
.
├── apps/
│   ├── catune/                  # SolidJS SPA — interactive parameter tuning
│   ├── cadecon/                 # SolidJS SPA — automated deconvolution
│   ├── cala/                    # SolidJS SPA — streaming cell finding (WASM + WebGPU)
│   ├── cabana/                  # SolidJS SPA — behavioral & neural analysis
│   ├── storage/                 # SolidJS SPA — share data privately with the CaLab team
│   ├── admin/                   # SolidJS SPA — usage analytics and moderation (unlisted)
│   └── _template/               # Scaffold for a new app (docs/NEW_APP.md)
├── packages/
│   ├── core/                    # @calab/core — shared types, pure math, WASM adapter
│   ├── compute/                 # @calab/compute — worker pool, warm-start cache
│   ├── compute-gpu/             # @calab/compute-gpu — WebGPU batched FISTA solver (dev-only)
│   ├── io/                      # @calab/io — file parsers, validation, export
│   ├── project/                 # @calab/project — the CaLab project files shared by every app
│   ├── community/               # @calab/community — Supabase DAL, submission logic
│   ├── community-ui/            # @calab/community-ui — community sharing widgets
│   ├── tutorials/               # @calab/tutorials — tutorial types, progress persistence
│   ├── ui/                      # @calab/ui — shared layout components
│   └── vite-config/             # @calab/vite-config — shared Vite/Vitest config
├── crates/
│   ├── solver/                  # Rust FISTA solver crate (WASM + PyO3)
│   ├── cala/                    # Rust cala engine (WASM)
│   ├── cabana/                  # Rust CaBaNA analysis core (WASM + PyO3)
│   ├── numerics/                # Shared Rust linear algebra, RNG and quantiles
│   └── pyext/                   # The one Python extension wheel (solver + CaBaNA)
├── python/                      # Python companion package
├── docs/                        # Documentation
├── e2e/                         # Playwright smoke tests for the built site
├── scripts/                     # Build and deploy scripts
└── supabase/                    # Supabase config
```

## Packages

| Package                                         | Description                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| [`@calab/core`](packages/core/)                 | Shared types, pure utilities, domain math, WASM adapter              |
| [`@calab/compute`](packages/compute/)           | Generic worker pool, warm-start caching, kernel math, downsampling   |
| [`@calab/compute-gpu`](packages/compute-gpu/)   | WebGPU batched FISTA solver (dev-only CaTune backend)                |
| [`@calab/io`](packages/io/)                     | File parsers (.npy/.npz), data validation, cell ranking, JSON export |
| [`@calab/community`](packages/community/)       | Supabase data access layer for community parameter sharing           |
| [`@calab/community-ui`](packages/community-ui/) | SolidJS widgets for community sharing (browser, submit form)         |
| [`@calab/tutorials`](packages/tutorials/)       | Tutorial type definitions, progress persistence (localStorage)       |
| [`@calab/ui`](packages/ui/)                     | Shared SolidJS layout components (DashboardShell, panels, cards)     |
| [`@calab/vite-config`](packages/vite-config/)   | Shared Vite/Vitest config every app's `vite.config.ts` calls         |

## Development

### Prerequisites

- **Node.js 22** (LTS): use `.nvmrc` (`nvm use`)
- **Rust stable** with the `wasm32-unknown-unknown` target, plus **wasm-pack**. These are
  required for any JS work, not just solver changes. `crates/solver/pkg/` is gitignored, so
  `npm run dev`/`test`/`typecheck`/`build:apps` build it first (`scripts/ensure-wasm.mjs`).
  Install with [rustup](https://rustup.rs), then `cargo install wasm-pack` (or
  `brew install wasm-pack`). `rust-toolchain.toml` pins the channel and the wasm target.
- **Python >= 3.11** + **maturin**: only needed for the Python package (`python/`)
- **Playwright Chromium**: only needed for the browser smoke tests
  (`npx playwright install chromium`, once per Playwright version)
- **Docker**: only needed to run the Supabase RLS tests locally (`scripts/test-rls.sh`)

### Setup

```bash
git clone https://github.com/miniscope/CaLab.git
cd CaLab
nvm use
npm install
npm run dev            # CaTune; first run builds the WASM solver
```

Start any app with `npm run dev <app>` (`npm run dev cadecon`, `npm run dev cabana`, ...;
the directory name, `calab.id` or display name all work). Apps are discovered from
`apps/*/package.json`, so a new app needs no script of its own. `npm run dev -w apps/<name>`
also works once the solver has been built, but skips the WASM check.

### Key Scripts

| Script                  | Description                                                             |
| ----------------------- | ----------------------------------------------------------------------- |
| `npm run dev [app]`     | Start an app's dev server (default CaTune)                              |
| `npm run build`         | Build WASM + every app in `apps/`                                       |
| `npm run build:pages`   | Build + combine dist for GitHub Pages (`dist/CaLab/`, with `apps.json`) |
| `npm run build:site`    | The same with relative asset paths, for calab.miniscope.org             |
| `npm run build:wasm`    | Compile Rust solver to WASM                                             |
| `npm run test`          | Run Vitest tests across all workspaces                                  |
| `npm run test:coverage` | Tests under V8 coverage, with per-package floors                        |
| `npm run build:e2e`     | Build the combined site for the smoke tests                             |
| `npm run test:e2e`      | Playwright smoke tests (run `build:e2e` first)                          |
| `npm run lint`          | Run ESLint                                                              |
| `npm run typecheck`     | Type-check every app and package                                        |
| `npm run format`        | Format all files with Prettier                                          |

See [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) for the full development guide.

## Documentation

- **[Python Package (ReadTheDocs)](https://calab.readthedocs.io)** — API reference, guides, CLI
- [Architecture](docs/ARCHITECTURE.md) — module layout, dependency DAG, state management, boundaries
- [Contributing](docs/CONTRIBUTING.md) — setup, scripts, code style, CI
- [Changelog](docs/CHANGELOG.md) — release history
- [New App Guide](docs/NEW_APP.md) — adding a new app to the monorepo
- [WASM Solver](crates/solver/README.md) — Rust FISTA solver documentation

## Tech Stack

- **Frontend:** SolidJS + TypeScript + Vite
- **Solver:** Rust → WebAssembly (browser) + PyO3 (Python)
- **Charts:** uPlot
- **Community:** Supabase (optional)
- **Styling:** Pure CSS with custom properties

## Versioning

The monorepo uses a single `v*` tag for all web apps and packages (e.g., `v2.0.6`). The Python package has a separate `py/v*` tag series. See the [Changelog](docs/CHANGELOG.md) for release history.

## License

[MIT](LICENSE) — Copyright (c) 2025 Daniel Aharoni

## Contributing

Contributions are welcome! See [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) for setup instructions, code style guidelines, and the CI pipeline. Bug reports and feature requests can be filed via [GitHub Issues](https://github.com/miniscope/CaLab/issues).
