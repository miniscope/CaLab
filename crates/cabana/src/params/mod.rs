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
//! Blocks: the null test, inference, the behaviour preprocessing
//! ([`preprocess`]), the position checks ([`qc`]) and one block per analysis
//! (`place`, [`peth`]).

pub mod meta;
pub mod peth;
pub mod preprocess;
pub mod qc;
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
    /// What counts as a problem in the tracked position (lost samples, gaps,
    /// jumps, speed outliers, dropped camera frames).
    #[schemars(title = "Position checks")]
    pub qc: qc::PositionQc,
    /// The place-cell analysis.
    #[schemars(title = "Place cells")]
    pub place: Place,
    /// The peri-event time histogram (PETH) analysis.
    #[schemars(title = "Peri-event responses")]
    pub peth: peth::Peth,
}

impl CabanaParams {
    /// The first value of the behaviour preprocessing or the position checks
    /// that is out of range, as `"<path>: <reason>"`.
    pub fn check_behavior(&self) -> Result<(), String> {
        self.preprocess.check()?;
        self.qc.check()
    }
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
    /// The correction across cells applied to each statistic's p-values
    /// before a cell is classified.
    #[schemars(
        title = "Correction across cells",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub correction: Correction,
}

impl Default for Inference {
    fn default() -> Self {
        Self {
            alpha: 0.05,
            correction: Correction::BenjaminiHochberg,
        }
    }
}

/// A correction of p-values across the cells of a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Correction {
    /// No correction: each cell is tested at the significance level.
    #[schemars(title = "None")]
    None,
    /// Bonferroni: controls the chance of any false positive among the cells.
    #[schemars(title = "Bonferroni")]
    Bonferroni,
    /// Benjamini-Hochberg: controls the expected fraction of false positives
    /// among the cells called significant.
    #[schemars(title = "Benjamini-Hochberg (false discovery rate)")]
    BenjaminiHochberg,
    /// Westfall-Young min-p: controls the chance of any false positive, using
    /// the dependence between cells that share the shifts. It keeps every null
    /// value in memory (cells × shuffles), and it can call a cell only when
    /// the shuffles far outnumber cells / significance level: with fewer, the
    /// smallest null p-value of almost every shuffle is the floor
    /// `1 / (shuffles + 1)` and no cell passes.
    #[schemars(title = "Westfall-Young min-p")]
    MinP,
}

/// The place-cell analysis: spatial information and map stability, each
/// tested against the circular-shift null.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Place {
    /// Side of a square spatial bin.
    #[schemars(
        title = "Bin size",
        range(min = 0.1, max = 100.0),
        extend("x-unit" = "cm", "x-level" = "main")
    )]
    pub bin_cm: f64,
    /// A bin counts in a map only when the animal spent at least this long in
    /// it (in each half, for stability); rates from shorter visits are too noisy.
    #[schemars(
        title = "Minimum occupancy per bin",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub min_occupancy_s: f64,
    /// How the smoothing width is chosen.
    #[schemars(
        title = "Smoothing",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub smoothing: Smoothing,
    /// Standard deviation of the Gaussian that smooths every rate map when
    /// the smoothing is fixed; 0 means no smoothing.
    #[schemars(
        title = "Smoothing width",
        range(min = 0.0),
        extend("x-unit" = "cm", "x-level" = "main")
    )]
    pub smooth_sigma_cm: f64,
    /// The widths the cross-validated smoothing chooses from.
    #[schemars(
        title = "Smoothing widths to try",
        extend("x-unit" = "cm", "x-level" = "advanced")
    )]
    pub smooth_sigma_candidates_cm: Vec<f64>,
    /// Contiguous folds of the session for the cross-validated smoothing.
    #[schemars(
        title = "Cross-validation folds",
        range(min = 2, max = 20),
        extend("x-unit" = "count", "x-level" = "advanced")
    )]
    pub cv_folds: u32,
    /// How the session is cut into the two halves whose maps the stability
    /// test correlates.
    #[schemars(
        title = "Stability split",
        extend("x-unit" = "none", "x-level" = "advanced")
    )]
    pub stability_split: StabilitySplit,
    /// Length of each block of the interleaved split: consecutive blocks
    /// alternate between the two halves.
    #[schemars(
        title = "Stability block length",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub stability_block_s: f64,
    /// Which tests a place cell must pass.
    #[schemars(
        title = "Place-cell rule",
        extend("x-unit" = "none", "x-level" = "main")
    )]
    pub rule: PlaceRule,
    /// A place field is a connected set of bins at or above this fraction of
    /// the map's peak rate.
    #[schemars(
        title = "Field threshold",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub field_threshold: f64,
    /// Smaller connected sets of bins are not fields.
    #[schemars(
        title = "Minimum field area",
        range(min = 0.0),
        extend("x-unit" = "cm2", "x-level" = "advanced")
    )]
    pub min_field_area_cm2: f64,
}

impl Default for Place {
    fn default() -> Self {
        Self {
            bin_cm: 2.5,
            min_occupancy_s: 0.2,
            smoothing: Smoothing::Fixed,
            smooth_sigma_cm: 3.0,
            smooth_sigma_candidates_cm: vec![0.0, 2.0, 4.0, 6.0, 8.0],
            cv_folds: 5,
            stability_split: StabilitySplit::Interleaved,
            stability_block_s: 30.0,
            rule: PlaceRule::InformationAndStability,
            field_threshold: 0.5,
            min_field_area_cm2: 12.5,
        }
    }
}

/// How the smoothing width of the rate maps is chosen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Smoothing {
    /// The width set in `smooth_sigma_cm`.
    #[schemars(title = "Fixed width")]
    Fixed,
    /// The candidate width whose maps, built from all but one fold, best
    /// predict the held-out fold's activity (squared error summed over cells
    /// and folds). Chosen once per session from the observed alignment and
    /// then used for the observed and every null map.
    #[schemars(title = "Cross-validated")]
    CrossValidated,
}

/// How the session is cut into two halves for the stability test.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum StabilitySplit {
    /// Blocks of `stability_block_s` alternate between the halves, so both
    /// halves sample the whole session.
    #[schemars(title = "Interleaved blocks")]
    Interleaved,
    /// The first half of the session against the second.
    #[schemars(title = "First vs second half")]
    FirstSecondHalf,
}

/// Which tests a place cell must pass, each on its corrected p-value.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PlaceRule {
    /// Significant spatial information and significant map stability.
    #[schemars(title = "Information and stability")]
    InformationAndStability,
    /// Significant spatial information only.
    #[schemars(title = "Information only")]
    Information,
}
