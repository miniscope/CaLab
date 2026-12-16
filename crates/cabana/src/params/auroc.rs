//! The auROC block of the params ([`Auroc`]): which behaviors are compared,
//! how overlapping behaviors and time bins are read, and how a speed confound
//! is controlled.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::rebin::MixedBins;
use crate::states::Overlap;
use crate::stats::Tail;

/// The auROC analysis: how well each cell's neural signal separates one behavior
/// from the rest, or from another behavior.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Auroc {
    /// Compare every behavior with the rest of the scored time.
    #[schemars(
        title = "Each behavior vs the rest",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub each_vs_rest: bool,
    /// Pairs of behaviors compared with each other, by name: the first behavior's
    /// time against the second's, so higher neural signal in the first gives an
    /// auROC above 0.5.
    #[schemars(
        title = "Behavior pairs",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub pairs: Vec<[String; 2]>,
    /// What happens to time in more than one behavior.
    #[schemars(
        title = "Overlapping behaviors",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub overlap: OverlapPolicy,
    /// A comparison is made only when each of its two groups holds at least
    /// this much time; a shorter group gives no auROC.
    #[schemars(
        title = "Minimum time per group",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_group_s: f64,
    /// Which departures from chance count.
    #[schemars(
        title = "Direction tested",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub tail: AurocTail,
    /// Speed-stratified auROC, the control for a speed confound: only
    /// samples in the same speed band are compared, so a cell that follows
    /// speed does not look behavior-selective because the behaviors differ in
    /// speed. It compares fewer pairs and so costs power. Calcium traces lag
    /// speed: to be calibrated under a confound they also need a time bin of
    /// 2 to 4 s (longer for a stronger confound). Off, every pair is
    /// compared.
    #[schemars(
        title = "Speed-stratified auROC",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub speed_strata: bool,
    /// Width of the speed bands of the speed-stratified auROC. Narrower bands
    /// remove more of the speed effect and compare fewer pairs.
    #[schemars(
        title = "Speed band width",
        range(min = 0.0),
        extend("x-unit" = "cm/s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_stratum_cm_s: f64,
    /// A comparison is flagged as speed-confounded when the
    /// Kolmogorov-Smirnov distance between its two groups' speeds exceeds
    /// this; the app then suggests speed bands. The distance is reported for
    /// every comparison whatever this is set to.
    #[schemars(
        title = "Speed confound warning level",
        range(min = 0.0, max = 1.0),
        extend("x-unit" = "ratio", "x-level" = "advanced")
    )]
    pub speed_confound_ks: f64,
    /// The null each auROC is tested against.
    #[schemars(
        title = "Null",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub null: AurocNull,
    /// Speed-matched null: how the speed a shift brings to a behavior is
    /// compared with the observed speed there.
    #[schemars(
        title = "Speed balance",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_balance: SpeedBalance,
    /// Speed-matched null: a shift is kept when the speed balance of every
    /// matched behavior is at most this (the CaBaNA framework's speed-matched
    /// recipe uses 0.5 on the mean difference).
    #[schemars(
        title = "Speed balance tolerance",
        range(min = 0.0),
        extend("x-unit" = "ratio", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_balance_tolerance: f64,
    /// Speed-matched null: behaviors with less scored time are not matched
    /// and not tested. The framework counts frames (`min_frames`, 100) and
    /// tests smaller behaviors without speed control; a time stays the same
    /// when frames are binned.
    #[schemars(
        title = "Smallest matched behavior",
        range(min = 0.0, max = 100000.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_match_min_s: f64,
    /// Speed-matched null: candidate shifts examined per shift kept before
    /// the search gives up on a behavior.
    #[schemars(
        title = "Candidates per shift",
        range(min = 1, max = 100000),
        extend("x-unit" = "count", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_match_max_tries: u32,
    /// Speed-matched null: while fewer distinct shifts than this (or than the
    /// shuffles, if fewer) pass, the behavior that passes fewest is left out
    /// of the matching and not tested. Kept shifts are
    /// reused to fill the shuffles, and in simulations any reuse let untuned
    /// cells pass the test 3 to 5 times as often as the significance level;
    /// the default, the default number of shuffles, allows none.
    #[schemars(
        title = "Fewest distinct shifts",
        range(min = 1, max = 1000000),
        extend("x-unit" = "count", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub speed_match_min_distinct: u32,
    /// Bout shuffle: the smallest gap between re-placed bouts, where there is
    /// room for it (the framework's `refractory_s`).
    #[schemars(
        title = "Gap between moved bouts",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub bout_gap_s: f64,
    /// Neural signal is summed over bins of this length before the auROC, and
    /// behaviors are read per bin; 0 keeps the frames.
    #[schemars(
        title = "Time bin",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub time_bin_s: f64,
    /// What a time bin partly in a behavior becomes.
    #[schemars(
        title = "Bins partly in a behavior",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub mixed_bins: MixedBinsPolicy,
    /// Samples this close to a behavior's own start or end, on either side,
    /// are left out of that behavior's comparisons (a pair: of its first
    /// behavior's). Smoothing spreads a response about two standard deviations
    /// across an edge into the reference time, so with smoothed neural signal
    /// set this to twice the smoothing's standard deviation; 0 leaves out
    /// nothing. Other behaviors keep these samples.
    #[schemars(
        title = "Guard around behavior edges",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub guard_s: f64,
    /// A per-frame behavior label holds until the next one, but at most
    /// this long; later frames are unscored.
    #[schemars(
        title = "Longest label gap",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub label_max_gap_s: f64,
    /// The correction of the p-values. The CaBaNA framework uses the
    /// max-statistic across the behaviors within each cell.
    #[schemars(
        title = "Correction",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub correction: super::Correction,
}

impl Default for Auroc {
    fn default() -> Self {
        Self {
            each_vs_rest: true,
            pairs: Vec::new(),
            overlap: OverlapPolicy::Allow,
            min_group_s: 1.0,
            tail: AurocTail::TwoSided,
            speed_strata: false,
            speed_stratum_cm_s: 2.0,
            speed_confound_ks: 0.1,
            null: AurocNull::Circular,
            speed_balance: SpeedBalance::Mean,
            speed_balance_tolerance: 0.5,
            speed_match_min_s: 1.0,
            speed_match_max_tries: 100,
            speed_match_min_distinct: 1000,
            bout_gap_s: 2.0,
            time_bin_s: 0.0,
            mixed_bins: MixedBinsPolicy::DropMixed,
            guard_s: 0.0,
            label_max_gap_s: 0.5,
            correction: super::Correction::MaxStat,
        }
    }
}

impl Auroc {
    /// The values the schema's ranges cannot express or a config file may
    /// break: an error names the first field out of range.
    pub fn check(&self) -> Result<(), String> {
        let nonneg = |v: f64| v.is_finite() && v >= 0.0;
        if !nonneg(self.min_group_s) {
            return Err(format!(
                "auroc.min_group_s = {} is not >= 0",
                self.min_group_s
            ));
        }
        if !(self.speed_stratum_cm_s.is_finite() && self.speed_stratum_cm_s > 0.0) {
            return Err(format!(
                "auroc.speed_stratum_cm_s = {} is not > 0",
                self.speed_stratum_cm_s
            ));
        }
        if !(nonneg(self.speed_confound_ks) && self.speed_confound_ks <= 1.0) {
            return Err(format!(
                "auroc.speed_confound_ks = {} is not in [0, 1]",
                self.speed_confound_ks
            ));
        }
        if !(self.speed_balance_tolerance.is_finite() && self.speed_balance_tolerance > 0.0) {
            return Err(format!(
                "auroc.speed_balance_tolerance = {} is not > 0",
                self.speed_balance_tolerance
            ));
        }
        if !nonneg(self.speed_match_min_s) {
            return Err(format!(
                "auroc.speed_match_min_s = {} is not >= 0",
                self.speed_match_min_s
            ));
        }
        if self.speed_match_max_tries == 0 || self.speed_match_min_distinct == 0 {
            return Err(
                "auroc.speed_match_max_tries and speed_match_min_distinct must be at least 1"
                    .into(),
            );
        }
        if !nonneg(self.bout_gap_s) {
            return Err(format!(
                "auroc.bout_gap_s = {} is not >= 0",
                self.bout_gap_s
            ));
        }
        if !nonneg(self.time_bin_s) {
            return Err(format!(
                "auroc.time_bin_s = {} is not >= 0",
                self.time_bin_s
            ));
        }
        if !nonneg(self.guard_s) {
            return Err(format!("auroc.guard_s = {} is not >= 0", self.guard_s));
        }
        if !nonneg(self.label_max_gap_s) {
            return Err(format!(
                "auroc.label_max_gap_s = {} is not >= 0",
                self.label_max_gap_s
            ));
        }
        Ok(())
    }
}

/// What happens to time in more than one behavior.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum OverlapPolicy {
    /// Each behavior keeps all its time; a pair of behaviors leaves out the time
    /// in both.
    #[schemars(title = "Keep in each behavior")]
    Allow,
    /// Time in more than one behavior is left out of every comparison.
    #[schemars(title = "Leave out")]
    Exclude,
    /// Overlapping behaviors are an error.
    #[schemars(title = "Refuse")]
    Error,
}

impl From<OverlapPolicy> for Overlap {
    fn from(p: OverlapPolicy) -> Self {
        match p {
            OverlapPolicy::Allow => Overlap::Allow,
            OverlapPolicy::Exclude => Overlap::Exclude,
            OverlapPolicy::Error => Overlap::Error,
        }
    }
}

/// Which departures of the auROC from its null count.
/// The null of the auROC test.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AurocNull {
    /// The neural data is shifted in time against the behavior.
    #[schemars(title = "Circular shift")]
    Circular,
    /// Circular shifts kept only when the speed within every behavior is
    /// distributed as observed, so a cell that follows speed cannot beat the
    /// null because the behaviors differ in speed (the CaBaNA framework's
    /// covariate-matched shift). Needs the speed.
    #[schemars(title = "Speed-matched shift")]
    SpeedMatched,
    /// The neural data stays and every bout of every behavior moves to a
    /// random onset in the scored frames, keeping the number and lengths of
    /// bouts (the CaBaNA framework's bout shuffle). It asks whether the
    /// timing of the bouts matters, with each cell's own time course intact.
    #[schemars(title = "Bout shuffle")]
    BoutShuffle,
}

/// How the speed-matched null compares speeds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SpeedBalance {
    /// The difference of mean speeds over their pooled standard deviation.
    #[schemars(title = "Mean difference")]
    Mean,
    /// The Kolmogorov-Smirnov distance between the speed distributions.
    #[schemars(title = "KS distance")]
    Ks,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum AurocTail {
    /// Higher or lower neural signal in the behavior.
    #[schemars(title = "Either")]
    TwoSided,
    /// Higher neural signal in the behavior (the first of a pair).
    #[schemars(title = "Higher in the behavior")]
    Higher,
    /// Lower neural signal in the behavior (the first of a pair).
    #[schemars(title = "Lower in the behavior")]
    Lower,
}

impl From<AurocTail> for Tail {
    fn from(t: AurocTail) -> Self {
        match t {
            AurocTail::TwoSided => Tail::Two,
            AurocTail::Higher => Tail::Upper,
            AurocTail::Lower => Tail::Lower,
        }
    }
}

/// What a time bin partly in a behavior becomes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MixedBinsPolicy {
    /// Left out of that behavior's comparisons: a bin counts for a behavior
    /// when it is wholly in or wholly out of it, and still counts for the
    /// behaviors it is not partly in.
    #[schemars(title = "Leave out")]
    DropMixed,
    /// In the behavior when at least half of the bin is.
    #[schemars(title = "Majority")]
    Majority,
}

impl From<MixedBinsPolicy> for MixedBins {
    fn from(p: MixedBinsPolicy) -> Self {
        match p {
            MixedBinsPolicy::DropMixed => MixedBins::DropMixed,
            MixedBinsPolicy::Majority => MixedBins::Majority,
        }
    }
}
