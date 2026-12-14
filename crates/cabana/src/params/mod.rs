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
//! (`place`, [`auroc`], [`peth`]).

pub mod auroc;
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
    /// The auROC analysis of behaviour states.
    #[schemars(title = "auROC")]
    pub auroc: auroc::Auroc,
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
    /// How the smallest circular shift of the neural signal against the
    /// behavior is set. It must exceed the slowest autocorrelation in either,
    /// or shifted copies overlap the real alignment.
    #[schemars(
        title = "Smallest shift rule",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_shift_rule: MinShiftRule,
    /// The smallest shift under the fixed rule, and under the
    /// autocorrelation rule when neither the neural signal nor the behavior
    /// has an autocorrelation time.
    #[schemars(
        title = "Fixed smallest shift",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_shift_s: f64,
    /// Autocorrelation rule: the smallest shift is this many times the longer
    /// autocorrelation time of the neural signal and the behavior.
    #[schemars(
        title = "Shift per autocorrelation time",
        range(min = 0.0),
        extend("x-unit" = "ratio", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_shift_multiple: f64,
    /// Autocorrelation rule: the smallest shift is at least this long.
    #[schemars(
        title = "Shift floor",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_shift_floor_s: f64,
    /// Autocorrelation rule: the smallest shift is at most this fraction of
    /// the session, so enough shifts remain.
    #[schemars(
        title = "Shift cap",
        range(min = 0.0, max = 0.5),
        extend("x-unit" = "ratio", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_shift_max_fraction: f64,
    /// Shuffles of a quick look: a run the app shows but never saves, to
    /// check the inputs and settings before the full run. Its p-values are
    /// coarser than a full run's (the smallest is `1 / (shuffles + 1)`).
    #[schemars(
        title = "Quick look shuffles",
        range(min = 19, max = 1000000),
        extend("x-unit" = "count", "x-level" = "advanced")
    )]
    pub quick_look_shuffles: u32,
}

impl Default for Null {
    fn default() -> Self {
        Self {
            seed: 0,
            n_shuffles: 1000,
            min_shift_rule: MinShiftRule::Autocorrelation,
            min_shift_s: 20.0,
            min_shift_multiple: 3.0,
            min_shift_floor_s: 5.0,
            min_shift_max_fraction: 0.25,
            quick_look_shuffles: 50,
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
    /// The auROC and PETH workspaces warn when the session is shorter than
    /// this: Benjamini-Hochberg discoveries are unreliable in short sessions
    /// where every cell may be untuned. A display setting: no statistic reads
    /// it. See `tools/cabana-eval/results/2026-12-01-shift-null-bursts.md`.
    #[schemars(
        title = "Short-session warning below",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub short_session_s: f64,
}

impl Default for Inference {
    fn default() -> Self {
        Self {
            alpha: 0.05,
            short_session_s: 600.0,
        }
    }
}

impl Inference {
    /// Checks the values a schema range cannot express.
    pub fn check(&self) -> Result<(), String> {
        if !(self.short_session_s.is_finite() && self.short_session_s >= 0.0) {
            return Err("inference.short_session_s: must be a number of at least 0".into());
        }
        Ok(())
    }
}

/// How the smallest circular shift is set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MinShiftRule {
    /// From the data, as the CaBaNA framework does: `min_shift_multiple` ×
    /// the longer autocorrelation time of the neural signal (median over
    /// cells) and the behavior, between `min_shift_floor_s` and
    /// `min_shift_max_fraction` of the session. The results report the
    /// chosen shift.
    #[schemars(title = "From the autocorrelation")]
    Autocorrelation,
    /// `min_shift_s` for every session.
    #[schemars(title = "Fixed")]
    Fixed,
}

/// A correction of p-values for the many tests of a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Correction {
    /// No correction: each test is read at the significance level.
    #[schemars(title = "None")]
    None,
    /// Max-statistic (Westfall–Young) across the behaviors tested within
    /// each cell: controls the chance that a cell is called responsive to
    /// any behavior by chance. No correction across cells. auROC only.
    #[schemars(title = "Max-statistic across behaviors, within each cell")]
    MaxStat,
    /// Bonferroni across cells, for each behavior or statistic: controls the
    /// chance of any false positive among the cells.
    #[schemars(title = "Bonferroni across cells")]
    Bonferroni,
    /// Benjamini-Hochberg across cells, for each behavior or statistic:
    /// controls the expected fraction of false positives among the cells
    /// called significant.
    #[schemars(title = "Benjamini-Hochberg across cells (false discovery rate)")]
    BenjaminiHochberg,
}

impl Correction {
    /// `p`, one per cell, corrected across the cells. The max-statistic works
    /// within a cell, so across cells it leaves `p` as it is.
    pub fn across_cells(self, p: &[f64]) -> Vec<f64> {
        match self {
            Self::None | Self::MaxStat => p.to_vec(),
            Self::Bonferroni => crate::stats::bonferroni(p),
            Self::BenjaminiHochberg => crate::stats::benjamini_hochberg(p),
        }
    }
}

/// The place-cell analysis: spatial information and map stability, each
/// tested against the circular-shift null.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Place {
    /// A bin counts in a map only when the animal spent at least this long in
    /// it (in each half, for stability); rates from shorter visits are too noisy.
    #[schemars(
        title = "Minimum occupancy per bin",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_occupancy_s: f64,
    /// How the width of the Gaussian that smooths every rate map is set.
    #[schemars(
        title = "Smoothing rule",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub smooth_rule: SmoothRule,
    /// Standard deviation of the Gaussian that smooths every rate map under
    /// the fixed rule, and under the held-out rule when it cannot score, in
    /// cm (the bins are `preprocess.grid.bin_cm` wide); 0 means no smoothing.
    #[schemars(
        title = "Fixed smoothing width",
        range(min = 0.0),
        extend("x-unit" = "cm", "x-level" = "main", "x-changes-test" = true)
    )]
    pub smooth_sigma_cm: f64,
    /// How the session is cut into the two halves whose maps the stability
    /// test correlates.
    #[schemars(
        title = "Stability split",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub stability_split: StabilitySplit,
    /// Length of each block of the interleaved split: consecutive blocks
    /// alternate between the two halves.
    #[schemars(
        title = "Stability block length",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub stability_block_s: f64,
    /// Which tests a place cell must pass.
    #[schemars(
        title = "Place-cell rule",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub rule: PlaceRule,
    /// The correction of the information and stability p-values. The CaBaNA
    /// framework uses none, the usual practice for place cells.
    #[schemars(
        title = "Correction",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub correction: Correction,
    /// A place field is a connected set of bins at or above this fraction of
    /// the map's peak rate.
    #[schemars(
        title = "Field threshold",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub field_threshold: f64,
    /// A bin counts in the field test's map only when the animal spent at
    /// least this long in it, as in the CaBaNA framework's field metric.
    #[schemars(
        title = "Minimum occupancy for fields",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub field_min_occupancy_s: f64,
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
            min_occupancy_s: 0.05,
            smooth_rule: SmoothRule::HeldOut,
            smooth_sigma_cm: 3.0,
            stability_split: StabilitySplit::FirstSecondHalf,
            stability_block_s: 30.0,
            rule: PlaceRule::InformationAndStability,
            correction: Correction::None,
            field_threshold: 0.5,
            field_min_occupancy_s: 0.1,
            min_field_area_cm2: 12.5,
        }
    }
}

/// How the width of the place maps' smoothing is set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SmoothRule {
    /// From held-out data, as the CaBaNA framework does: of 0 to 4 bins, the
    /// smallest width whose held-out score is within one standard error of
    /// the best. The results report the chosen width.
    #[schemars(title = "From held-out data")]
    HeldOut,
    /// `smooth_sigma_cm` for every session.
    #[schemars(title = "Fixed")]
    Fixed,
}

/// How the session is cut into two halves for the stability test.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum StabilitySplit {
    /// Blocks of `stability_block_s` alternate between the halves, so both
    /// halves sample the whole session.
    #[schemars(title = "Interleaved blocks")]
    Interleaved,
    /// The first half of the frames that count (moving, inside the arena)
    /// against the second, so a map that drifts or remaps is unstable.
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
