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
//!
//! Determinism contract: a result depends only on the input, the parameters
//! and the seed. Random draws are pure functions of their coordinates, so
//! the browser, native code and Python produce identical plans and p-values.
//! Nothing on a public path panics: a panic is a trap that leaves the WASM
//! module unusable in its worker.

pub mod nullplan;
pub mod params;
pub mod preprocess;
pub mod rng;
pub mod stats;

/// The crate version, `version` in this crate's Cargo.toml.
pub const CABANA_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(feature = "jsbindings")]
mod js;
#[cfg(feature = "jsbindings")]
mod js_preprocess;
#[cfg(feature = "jsbindings")]
mod js_util;

#[cfg(feature = "pybindings")]
mod py_api;
