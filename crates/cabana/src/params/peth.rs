//! The peri-event block of the params ([`Peth`]): the windows around each
//! event, the tested direction and the rules that keep or drop events.
//!
//! Every time is in seconds relative to the event; windows are half-open,
//! `[start, end)`, and become frame offsets by rounding `time × fs` with the
//! session's real frame rate.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The peri-event time histogram (PETH) analysis: each cell's mean activity
/// around events, and a test of its response.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default)]
pub struct Peth {
    /// Seconds of the curve before each event.
    #[schemars(
        title = "Before the event",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub pre_s: f64,
    /// Seconds of the curve after each event.
    #[schemars(
        title = "After the event",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "main")
    )]
    pub post_s: f64,
    /// Start of the baseline window, relative to the event. Each event's
    /// response is measured against its own baseline, so slow changes of the
    /// activity cancel.
    #[schemars(
        title = "Baseline start",
        extend("x-unit" = "s", "x-level" = "main", "x-changes-test" = true)
    )]
    pub baseline_start_s: f64,
    /// End of the baseline window (excluded), relative to the event.
    #[schemars(title = "Baseline end", extend("x-unit" = "s", "x-level" = "main", "x-changes-test" = true))]
    pub baseline_end_s: f64,
    /// Start of the response window, relative to the event.
    #[schemars(
        title = "Response start",
        extend("x-unit" = "s", "x-level" = "main", "x-changes-test" = true)
    )]
    pub response_start_s: f64,
    /// End of the response window (excluded), relative to the event.
    #[schemars(title = "Response end", extend("x-unit" = "s", "x-level" = "main", "x-changes-test" = true))]
    pub response_end_s: f64,
    /// Width of a curve bin. It sets the resolution of the curve, its null
    /// band and the latency; the response test does not depend on it.
    #[schemars(
        title = "Curve bin",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub bin_s: f64,
    /// Which responses the test looks for.
    #[schemars(
        title = "Response direction",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub direction: Direction,
    /// Fewer events than this leave every result of the event set undefined.
    #[schemars(
        title = "Minimum events",
        range(min = 1, max = 100000),
        extend("x-unit" = "count", "x-level" = "advanced")
    )]
    pub min_events: u32,
    /// What happens to an event whose window overlaps the window of the event
    /// before it.
    #[schemars(
        title = "Overlapping windows",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub overlap: Overlap,
    /// The curve must stay outside the simultaneous null band this long for a
    /// latency to count.
    #[schemars(
        title = "Latency hold",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced")
    )]
    pub latency_hold_s: f64,
    /// Epochs shorter than this give no onset or offset event. Marker events
    /// are not filtered.
    #[schemars(
        title = "Shortest epoch",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_epoch_s: f64,
    /// Epochs that start less than this after the previous epoch of the same
    /// behavior ended give no time marker, so each time marker follows a quiet
    /// period; 0 keeps them. Time markers of a marker set are not filtered.
    #[schemars(
        title = "Shortest gap before an epoch",
        range(min = 0.0),
        extend("x-unit" = "s", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub min_gap_s: f64,
    /// The value tested against the shift null for each cell.
    #[schemars(
        title = "Tested statistic",
        extend("x-unit" = "none", "x-level" = "advanced", "x-changes-test" = true)
    )]
    pub statistic: PethStatistic,
    /// The correction of the response p-values across cells. A PETH run
    /// tests one behavior, so there is no family within a cell; the CaBaNA
    /// framework uses none.
    #[schemars(
        title = "Correction",
        extend("x-unit" = "none", "x-level" = "main", "x-changes-test" = true)
    )]
    pub correction: super::Correction,
}

impl Default for Peth {
    fn default() -> Self {
        Self {
            pre_s: 4.0,
            post_s: 4.0,
            baseline_start_s: -4.0,
            baseline_end_s: -1.0,
            response_start_s: 0.0,
            response_end_s: 1.5,
            bin_s: 0.1,
            direction: Direction::Two,
            min_events: 3,
            overlap: Overlap::Drop,
            latency_hold_s: 0.2,
            min_epoch_s: 1.5,
            min_gap_s: 1.0,
            statistic: PethStatistic::Studentized,
            correction: super::Correction::None,
        }
    }
}

/// Which responses a test looks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    /// Activity rises or falls after the event.
    #[schemars(title = "Either (two-sided)")]
    Two,
    /// Activity rises after the event.
    #[schemars(title = "Excited")]
    Excited,
    /// Activity falls after the event.
    #[schemars(title = "Inhibited")]
    Inhibited,
}

/// The value the PETH tests against the shift null.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PethStatistic {
    /// The mean over time markers of response minus baseline, over its
    /// standard error across time markers: consistent responses count more
    /// than a few large ones.
    #[schemars(title = "Response over its standard error")]
    Studentized,
    /// The mean over time markers of response minus baseline, in neural
    /// signal units: the CaBaNA framework's default, for comparison with older
    /// results.
    #[schemars(title = "Response minus baseline")]
    Difference,
}

/// What happens to events whose windows overlap.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Overlap {
    /// An event whose window starts before the window of the last kept event
    /// ends is dropped and counted: every frame belongs to at most one
    /// event's window, so a baseline never holds the previous event's
    /// response and the events are separate trials.
    #[schemars(title = "Drop the later event")]
    Drop,
    /// Every event is kept; overlapping windows share frames.
    #[schemars(title = "Keep every event")]
    Keep,
}

impl Peth {
    /// Seconds between the end of the baseline window and the start of the
    /// response window when the baseline ends first; 0 when they are adjacent
    /// or overlap.
    pub fn baseline_gap_s(&self) -> f64 {
        (self.response_start_s - self.baseline_end_s).max(0.0)
    }

    /// Checks the values a schema range cannot express: windows inside the
    /// curve and in order.
    pub fn check(&self) -> Result<(), String> {
        let finite = [
            ("pre_s", self.pre_s),
            ("post_s", self.post_s),
            ("baseline_start_s", self.baseline_start_s),
            ("baseline_end_s", self.baseline_end_s),
            ("response_start_s", self.response_start_s),
            ("response_end_s", self.response_end_s),
            ("bin_s", self.bin_s),
            ("latency_hold_s", self.latency_hold_s),
            ("min_epoch_s", self.min_epoch_s),
            ("min_gap_s", self.min_gap_s),
        ];
        for (name, v) in finite {
            if !v.is_finite() {
                return Err(format!("peth.{name}: must be a number"));
            }
        }
        for (name, v) in [
            ("pre_s", self.pre_s),
            ("post_s", self.post_s),
            ("latency_hold_s", self.latency_hold_s),
            ("min_epoch_s", self.min_epoch_s),
            ("min_gap_s", self.min_gap_s),
        ] {
            if v < 0.0 {
                return Err(format!("peth.{name}: must be at least 0"));
            }
        }
        if self.bin_s <= 0.0 {
            return Err("peth.bin_s: must be above 0".into());
        }
        if self.pre_s + self.post_s <= 0.0 {
            return Err("peth: the curve window is empty (pre_s + post_s = 0)".into());
        }
        let inside = |what: &str, a: f64, b: f64| {
            if a >= b {
                Err(format!("peth: the {what} window must end after it starts"))
            } else if a < -self.pre_s || b > self.post_s {
                Err(format!(
                    "peth: the {what} window [{a}, {b}) s must lie within [-pre_s, post_s] = [{}, {}] s",
                    -self.pre_s, self.post_s
                ))
            } else {
                Ok(())
            }
        };
        inside("baseline", self.baseline_start_s, self.baseline_end_s)?;
        inside("response", self.response_start_s, self.response_end_s)?;
        if self.min_events < 1 {
            return Err("peth.min_events: must be at least 1".into());
        }
        Ok(())
    }
}
