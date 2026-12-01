//! The run parameters of CaBaNA ([`CabanaParams`]): every value a user or a
//! config file may set, with its unit, range, level and description.
//!
//! The structs are the one definition. The JSON Schema
//! (`crates/cabana/schema/cabana-params.schema.json`) is generated from them
//! by `npm run gen:params`; the drift test in `tests.rs` fails when the
//! checked-in file is stale. The vocabulary of the schema's `x-` keywords is
//! the one of `crates/cala` (`params::meta`): `x-unit`, `x-level`.
//!
//! Conventions, as in cala: durations are seconds (`_s`) and become frames
//! only through the session's frame times; a field's doc comment is its help
//! text; every block is `#[serde(default)]`, so a partial object deserialises
//! to the defaults plus what it sets.
//!
//! Blocks: the null test, inference and the behaviour preprocessing
//! ([`preprocess`]); each analysis adds its own block next to them.

pub mod meta;
pub mod preprocess;
#[cfg(test)]
mod tests;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The version of the [`CabanaParams`] layout.
pub const PARAMS_VERSION: u32 = 1;

/// The largest seed a JSON number holds exactly (`2^53 − 1`).
pub const MAX_SEED: u64 = (1 << 53) - 1;

/// All run parameters of CaBaNA.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(title = "CaBaNA parameters")]
pub struct CabanaParams {
    /// How null values are drawn.
    #[schemars(title = "Null")]
    pub null: Null,
    /// How p-values are read.
    #[schemars(title = "Inference")]
    pub inference: Inference,
    /// How behaviour becomes position, speed, bins and masks on the neural
    /// clock.
    #[schemars(title = "Behaviour preprocessing")]
    pub preprocess: preprocess::Preprocess,
}

/// How null values are drawn.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Null {
    /// The seed of every random draw of the run. Recorded with the results:
    /// the same seed, data and parameters give the same plans and p-values
    /// in the browser and in Python.
    #[schemars(
        title = "Seed",
        range(min = 0, max = 9007199254740991_u64),
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub seed: u64,
    /// Shuffles per test. The smallest p-value a test can give is
    /// `1 / (shuffles + 1)`.
    #[schemars(
        title = "Shuffles",
        range(min = 19, max = 1000000),
        extend("x-unit" = "count", "x-level" = "main")
    )]
    pub n_shuffles: u32,
    /// The smallest circular shift of the activity against the behaviour.
    /// It must exceed the slowest autocorrelation worth preserving.
    #[schemars(
        title = "Smallest shift",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub min_shift_s: f64,
}

impl Default for Null {
    fn default() -> Self {
        Self {
            seed: 0,
            n_shuffles: 1000,
            min_shift_s: 20.0,
        }
    }
}

/// How p-values are read.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Inference {
    /// A cell is significant when its p-value is below this.
    #[schemars(
        title = "Significance level",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "main")
    )]
    pub alpha: f64,
}

impl Default for Inference {
    fn default() -> Self {
        Self { alpha: 0.05 }
    }
}
