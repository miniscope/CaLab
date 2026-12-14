//! CaBaNA's analysis core (`calab-cabana`): behavioural and neural analysis
//! of cala's traces, compiled to WASM for the browser app.
//!
//! Modules:
//!
//! * [`rng`]: the null streams, a keyed layout over the counter-based
//!   generator of `calab-numerics`.
//! * [`nullplan`]: null plans, the integer arrays that say which shifts or
//!   permutations a shuffle test uses.
//! * [`stats`]: p-values from null counts and corrections across a family.
//! * [`params`]: the run parameters and their JSON Schema.
//! * [`preprocess`]: behaviour onto the neural frame clock: alignment, gaps,
//!   smoothing, speed, arena units, grid bins and masks.
//! * [`qc`]: quality checks of the tracked position (lost samples, gaps, jumps,
//!   speed outliers, dropped camera frames), of the recording clocks
//!   ([`qc::timing`]) and of annotated behavior ([`qc::behavior`],
//!   [`qc::frame_labels`], [`qc::labels`]).
//! * [`kernels`]: the arena grid, shifted binned sums, occupancy and rate
//!   maps, smoothing, connected components, folds.
//! * [`shuffle`]: the streaming shuffle engine of shift nulls.
//! * [`metrics`]: spatial information, map correlation, place fields.
//! * [`place`]: the place-cell analysis.
//! * [`states`]: behaviour states on the neural frames and the groups of a
//!   comparison; [`rebin`]: time bins.
//! * [`confound`]: the speed difference between a comparison's groups.
//! * [`auroc`]: the auROC analysis of behaviour states.
//! * [`peth`]: the peri-event time histogram analysis.
//! * [`simulate`]: the planted-tuning simulator of the tests and evaluations;
//!   [`sim_states`]: its planted-state counterpart for the auROC;
//!   [`simulate_events`]: the planted event-response simulator.
//!
//! Determinism contract: a result depends only on the input, the parameters
//! and the seed. Random draws are pure functions of their coordinates, so
//! the browser, native code and Python produce identical plans and p-values.
//! Nothing on a public path panics: a panic is a trap that leaves the WASM
//! module unusable in its worker.

pub mod auroc;
pub mod confound;
pub mod kernels;
pub mod metrics;
pub mod nullplan;
pub mod params;
pub mod peth;
pub mod place;
pub mod preprocess;
pub mod qc;
pub mod rebin;
pub mod rng;
pub mod shuffle;
pub mod sim_states;
pub mod simulate;
pub mod simulate_events;
pub mod smoothing;
pub mod states;
pub mod stats;

/// The crate version, `version` in this crate's Cargo.toml.
pub const CABANA_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(feature = "jsbindings")]
mod js;
#[cfg(feature = "jsbindings")]
mod js_auroc;
#[cfg(feature = "jsbindings")]
mod js_peth;
#[cfg(feature = "jsbindings")]
mod js_preprocess;
#[cfg(feature = "jsbindings")]
mod js_qc;
#[cfg(feature = "jsbindings")]
mod js_util;

#[cfg(feature = "pybindings")]
pub mod py_api;
#[cfg(feature = "pybindings")]
mod py_auroc;
#[cfg(feature = "pybindings")]
mod py_peth;
#[cfg(feature = "pybindings")]
mod py_qc;
