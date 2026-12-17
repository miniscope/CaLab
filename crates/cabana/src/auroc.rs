//! The auROC analysis: how well each cell's activity separates the frames of
//! a behaviour state from the rest of the scored frames, or from another
//! state's, tested against a shift null and corrected across cells.
//!
//! The auROC of a comparison is the Mann-Whitney probability that the
//! activity at a random frame of the first group exceeds the activity at a
//! random frame of the second, ties counting one half: 1 when the groups
//! separate completely with higher activity in the first, 0.5 at chance.
//! It is computed exactly from integer rank counts ([`kernels::rank`]), so
//! the observed value and every null value are exact and identical on every
//! target.
//!
//! Speed-stratified auROC: with a stratum width set, frames are put in speed
//! bands of that width (frames of unknown speed in a band of their own) and
//! only pairs of frames in the same band count, so a cell that follows speed
//! does not separate states that differ in speed.
//!
//! Inputs are per frame: activity (cells × frames, cell-major), the frame
//! rate, the [`States`] and the speed (needed by the speed strata, and used
//! to report the speed confound). A cell
//! with any non-finite sample gets `NaN` auROC and p-values. With a time bin,
//! activity is summed per bin, speed averaged per bin and states read per bin
//! ([`crate::rebin`]); every duration then converts at the bin rate.
//!
//! The null is the circular shift by default: one plan shared by every
//! comparison (stream [`StreamKind::ShiftPlan`] of the analysis id). The
//! speed-matched shift keeps only shifts that preserve each behavior's speed;
//! the bout shuffle instead moves the bouts and keeps the neural data
//! ([`crate::nullplan::bouts`], stream [`StreamKind::BoutPlacement`]).
//! Its p-value runs above α on untuned cells in short sessions, more on
//! calcium traces than on events, and BH discoveries in short sessions whose
//! cells may all be untuned are unreliable on calcium. See
//! `tools/cabana-eval/results/2026-12-01-calibrated-p.md`.
//!
//! Per-behavior masks, as the CaBaNA framework's `per_state_masks`: a time
//! bin partly in a behavior ([`MixedBins::DropMixed`](crate::rebin::MixedBins)) and, with a guard,
//! the frames within `guard_s` of the behavior's own starts and ends are left
//! out of that behavior's comparisons only, so other behaviors keep them and
//! the max-statistic correction still spans every comparison of a run. A
//! pair is left out on its first behavior's mask (the framework's A against
//! reference B). The masks stay fixed under every null.
//!
//! Speed confound: for every comparison the speed is compared between the two
//! groups ([`crate::confound`]) and reported with a flag; it does not change
//! the test.
//!
//! [`kernels::rank`]: crate::kernels::rank

use std::fmt;

use crate::confound::speed_ks;
use crate::kernels::rank::{auroc_of, two_u, Grouping, RankScratch, RankedTrace, OUT, POS};
use crate::nullplan::timescale::{min_shift, neural_time, state_time};
use crate::nullplan::{
    circular_shift_plan, matched_shift_plan, Balance, BoutPlan, CircularSpec, MatchSpec, PlanError,
};
use crate::params::auroc::{AurocNull, SpeedBalance};
use crate::params::{CabanaParams, Correction};
use crate::rebin::{
    any_bins, bin_states, frames_per_bin, mean_bins, near_edges, sum_bins, RebinError,
};
use crate::rng::{stream, StreamKind};
use crate::shuffle::{
    run, run_relabel, Cancelled, Control, PlanSlice, Progress, RelabelStatistic, RunOptions,
    ShiftStatistic,
};
use crate::states::Overlap;
use crate::states::{groups, Comparison, States, StatesError};
use crate::stats::{max_stat_p, Tail};

/// The stable id of the auROC analysis: the `analysis` coordinate of its
/// null plans' draws.
pub const AUROC_ANALYSIS_ID: u32 = 2;

/// One session's inputs to the auROC analysis.
#[derive(Clone, Copy, Debug)]
pub struct AurocInput<'a> {
    /// Activity, `n_cells` rows of one sample per frame.
    pub activity: &'a [f64],
    /// Cells in `activity`.
    pub n_cells: usize,
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// The behaviour states per frame.
    pub states: &'a States,
    /// The states' names, one per state (`params.auroc.pairs` names them).
    pub state_names: &'a [String],
    /// Speed per frame (cm/s; `NaN` where unknown): needed by the speed
    /// strata; with it, every comparison reports its speed confound.
    pub speed: Option<&'a [f64]>,
}

/// Why the analysis cannot run.
#[derive(Clone, Debug, PartialEq)]
pub enum AurocError {
    /// The inputs or parameters do not fit together.
    Input(String),
    /// The states cannot be grouped.
    States(StatesError),
    /// The time bin does not fit the session.
    Rebin(RebinError),
    /// A null plan cannot be made.
    Plan(PlanError),
    /// The progress hook cancelled the run.
    Cancelled,
}

impl fmt::Display for AurocError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(m) => f.write_str(m),
            Self::States(e) => write!(f, "{e}"),
            Self::Rebin(e) => write!(f, "{e}"),
            Self::Plan(e) => write!(f, "{e}"),
            Self::Cancelled => write!(f, "{Cancelled}"),
        }
    }
}

impl std::error::Error for AurocError {}

/// The auROC of a set of cells for a set of comparisons, ready to evaluate
/// under any shift: a [`ShiftStatistic`] with one statistic per comparison.
#[derive(Clone, Debug)]
pub struct AurocStatistic {
    traces: Vec<Option<RankedTrace>>,
    /// Per comparison: its groups within strata.
    groups: Vec<Grouping>,
    /// Per comparison: whether both groups are large enough.
    defined: Vec<bool>,
}

impl AurocStatistic {
    /// The statistic of the `n_cells` rows of `activity` for the comparisons
    /// `groups`; a comparison whose `defined` is false gives `NaN`.
    pub fn new(
        activity: &[f64],
        n_cells: usize,
        groups: Vec<Grouping>,
        defined: Vec<bool>,
    ) -> Self {
        let n = activity.len().checked_div(n_cells).unwrap_or(0).max(1);
        let traces = activity.chunks_exact(n).map(RankedTrace::new).collect();
        Self {
            traces,
            groups,
            defined,
        }
    }

    fn value(&self, cell: usize, j: usize, shift: u32, s: &mut RankScratch) -> f64 {
        self.value_in(cell, j, &self.groups[j], shift, s)
    }

    /// The auROC of comparison `j` of `cell` with the groups `g`.
    fn value_in(
        &self,
        cell: usize,
        j: usize,
        g: &Grouping,
        shift: u32,
        s: &mut RankScratch,
    ) -> f64 {
        let (Some(trace), true) = (&self.traces[cell], self.defined[j]) else {
            return f64::NAN;
        };
        auroc_of(two_u(trace, g, shift, s), g.pairs2())
    }
}

/// The auROC under the bout shuffle: each surrogate's states, from the plan,
/// grouped as the observed ones. A surrogate whose states cannot be grouped
/// gives `NaN`.
struct BoutAuroc<'a> {
    stat: &'a AurocStatistic,
    plan: &'a BoutPlan,
    states: &'a States,
    comparisons: &'a [Comparison],
    overlap: Overlap,
    /// Per comparison and sample, the samples it leaves out.
    left_out: &'a [Vec<u8>],
    stratum: &'a [u16],
    n_strata: usize,
}

impl RelabelStatistic for BoutAuroc<'_> {
    type Labels = Option<Vec<Grouping>>;
    type Scratch = RankScratch;

    fn n_cells(&self) -> usize {
        self.stat.traces.len()
    }

    fn n_stats(&self) -> usize {
        self.stat.groups.len()
    }

    fn scratch(&self) -> RankScratch {
        RankScratch::default()
    }

    fn labels(&self, surrogate: Option<u32>) -> Self::Labels {
        let Some(i) = surrogate else {
            return Some(self.stat.groups.clone());
        };
        let st = self.plan.states_of(i as usize, self.states);
        self.comparisons
            .iter()
            .zip(self.left_out)
            .map(|(&c, left)| {
                groups(&st, c, self.overlap).ok().map(|(mut code, _, _)| {
                    leave_out(&mut code, left);
                    Grouping::new(code, self.stratum.to_vec(), self.n_strata)
                })
            })
            .collect()
    }

    fn eval(&self, cell: usize, g: &Self::Labels, s: &mut RankScratch, out: &mut [f64]) {
        for (j, o) in out.iter_mut().enumerate() {
            *o = g
                .as_ref()
                .map_or(f64::NAN, |g| self.stat.value_in(cell, j, &g[j], 0, s));
        }
    }
}

impl ShiftStatistic for AurocStatistic {
    type Scratch = RankScratch;

    fn n_cells(&self) -> usize {
        self.traces.len()
    }

    fn n_stats(&self) -> usize {
        self.groups.len()
    }

    fn scratch(&self) -> RankScratch {
        RankScratch::default()
    }

    fn eval(&self, cell: usize, shift: u32, s: &mut RankScratch, out: &mut [f64]) {
        for (j, o) in out.iter_mut().enumerate() {
            *o = self.value(cell, j, shift, s);
        }
    }
}

/// The results of one comparison.
#[derive(Clone, Debug, PartialEq)]
pub struct ComparisonResult {
    /// What was compared.
    pub comparison: Comparison,
    /// `"<state> vs rest"` or `"<a> vs <b>"`.
    pub name: String,
    /// Samples (frames, or bins) in the first group.
    pub n_pos: u32,
    /// Samples in the second group.
    pub n_neg: u32,
    /// Pairs of samples the auROC compares: `n_pos · n_neg`, or with speed
    /// strata the pairs within a stratum.
    pub n_pairs: u64,
    /// Samples of the two groups left out on this comparison's behavior: time
    /// bins partly in it and samples near its starts and ends (the guard).
    pub n_left_out: u32,
    /// Per cell, the share of the compared pairs whose two values are equal
    /// (`NaN` for a cell with a non-finite sample or a comparison without
    /// pairs). A tie counts one half, which pulls the auROC toward 0.5; most
    /// pairs of sparse events are tied zeros. Information only.
    pub tied_pairs: Vec<f64>,
    /// Whether both groups hold at least `min_group_s` and some pair is
    /// compared; when not, every value is `NaN`.
    pub defined: bool,
    /// auROC per cell.
    pub auroc: Vec<f64>,
    /// Its p-value per cell.
    pub p: Vec<f64>,
    /// Its p-value corrected across cells.
    pub p_adj: Vec<f64>,
    /// Per cell, the mean and the sample standard deviation of the finite null auROCs.
    pub null_mean: Vec<f64>,
    /// See `null_mean`.
    pub null_sd: Vec<f64>,
    /// Per cell, [`corrected_magnitude`]: the selectivity size to compare between groups.
    pub corrected_magnitude: Vec<f64>,
    /// Per cell: 1 when the corrected p-value is below the significance
    /// level and the auROC is above 0.5, −1 when below 0.5, otherwise 0.
    pub selective: Vec<i8>,
    /// Surrogates in the null. The smallest p-value is
    /// `1 / (n_shuffles + 1)` (twice that, two-sided).
    pub n_shuffles: u32,
    /// Hash of the null plan.
    pub plan_hash: u64,
    /// The Kolmogorov-Smirnov distance between the speeds of the two groups,
    /// in `[0, 1]` (`NaN` when a group has no known speed); `None` when no
    /// speed was given.
    pub speed_ks: Option<f64>,
    /// Whether `speed_ks` exceeds `params.auroc.speed_confound_ks`: the
    /// comparison's states differ in speed enough that a cell that follows
    /// speed can look state-selective.
    pub speed_confound_warn: bool,
    /// Not tested: the speed-matched null could not match the speed of one
    /// of its behaviors ([`SpeedMatch::unmatched`]), or kept too few distinct
    /// shifts ([`SpeedMatch::too_few_shifts`]); every value is `NaN`.
    pub speed_unmatched: bool,
}

/// How the bout shuffle moved the bouts.
#[derive(Clone, Debug, PartialEq)]
pub struct BoutShuffleInfo {
    /// Bouts moved in every surrogate.
    pub n_moved: u32,
    /// Bouts left in place: fewer than half of their samples are scored.
    pub n_fixed: u32,
    /// The gap kept between moved bouts where there was room, samples.
    pub gap_samples: u32,
    /// Surrogates in which a bout had to overlap another: the scored frames
    /// are too full of bouts to place them all apart.
    pub n_overlapped: u32,
}

/// How the speed-matched null was made.
#[derive(Clone, Debug, PartialEq)]
pub struct SpeedMatch {
    /// Shifts kept over candidates examined.
    pub acceptance_rate: f64,
    /// Candidates examined.
    pub n_candidates: u32,
    /// Distinct shifts kept; below the shuffles they are reused.
    pub n_distinct: u32,
    /// The largest and the mean worst-behavior balance over the kept shifts.
    pub balance_max: f64,
    /// See `balance_max`.
    pub balance_mean: f64,
    /// Behaviors with enough samples to match.
    pub matched: Vec<String>,
    /// Behaviors with less scored time than `speed_match_min_s`, or whose
    /// speed no shift could match: their comparisons are not tested.
    pub unmatched: Vec<String>,
    /// The fewest distinct shifts the null may keep: `speed_match_min_distinct`,
    /// or the shuffles if fewer.
    pub min_distinct: u32,
    /// Fewer distinct shifts than `min_distinct` were kept even with every
    /// behavior left out (too few admissible shifts): no comparison is tested.
    pub too_few_shifts: bool,
}

impl AurocResult {
    /// [`AurocResult::bout_shuffle`] as a JSON object, or `null` under the
    /// shift nulls (the bindings' `bout_shuffle_json`).
    pub fn bout_shuffle_json(&self) -> String {
        match &self.bout_shuffle {
            None => "null".into(),
            Some(b) => serde_json::json!({
                "n_moved": b.n_moved,
                "n_fixed": b.n_fixed,
                "gap_samples": b.gap_samples,
                "n_overlapped": b.n_overlapped,
            })
            .to_string(),
        }
    }

    /// [`AurocResult::speed_match`] as a JSON object, or `null` under the
    /// circular shift (the bindings' `speed_match_json`; a `NaN` is `null`).
    pub fn speed_match_json(&self) -> String {
        match &self.speed_match {
            None => "null".into(),
            Some(m) => serde_json::json!({
                "acceptance_rate": m.acceptance_rate,
                "n_candidates": m.n_candidates,
                "n_distinct": m.n_distinct,
                "balance_max": m.balance_max,
                "balance_mean": m.balance_mean,
                "matched": m.matched,
                "unmatched": m.unmatched,
                "min_distinct": m.min_distinct,
                "too_few_shifts": m.too_few_shifts,
            })
            .to_string(),
        }
    }
}

impl ComparisonResult {
    /// Group sizes, pairs, shuffles, whether defined and the speed confound,
    /// as a JSON object (the bindings' `info_json`; a `NaN` is `null`).
    pub fn info_json(&self) -> String {
        serde_json::json!({
            "n_pos": self.n_pos,
            "n_neg": self.n_neg,
            "n_pairs": self.n_pairs,
            "n_left_out": self.n_left_out,
            "defined": self.defined,
            "n_shuffles": self.n_shuffles,
            "speed_ks": self.speed_ks,
            "speed_confound_warn": self.speed_confound_warn,
            "speed_unmatched": self.speed_unmatched,
        })
        .to_string()
    }
}

/// The auROC results of one session.
#[derive(Clone, Debug, PartialEq)]
pub struct AurocResult {
    /// Frames per sample: 1, or the frames of a time bin.
    pub frames_per_bin: u32,
    /// Samples analysed (frames, or bins).
    pub n_samples: u32,
    /// Scored bins partly in a behavior: each is left out of that behavior's
    /// comparisons only ([`ComparisonResult::n_left_out`]).
    pub n_mixed_dropped: u32,
    /// Smallest shift of the null plans, samples.
    pub min_shift_samples: u32,
    /// Smallest shift of the null plans, s, as the rule chose it.
    pub min_shift_s: f64,
    /// How the smallest shift was set.
    pub min_shift_note: String,
    /// How the speed-matched null was made; `None` under the other nulls.
    pub speed_match: Option<SpeedMatch>,
    /// How the bout shuffle moved the bouts; `None` under the shift nulls.
    pub bout_shuffle: Option<BoutShuffleInfo>,
    /// One entry per comparison, in the order they were asked for.
    pub comparisons: Vec<ComparisonResult>,
}

/// The comparisons `params.auroc` asks for, given the states' names.
pub fn comparisons_of(
    params: &CabanaParams,
    names: &[String],
) -> Result<Vec<Comparison>, AurocError> {
    let mut out = Vec::new();
    if params.auroc.each_vs_rest {
        out.extend((0..names.len()).map(Comparison::VsRest));
    }
    let index = |name: &String| {
        names
            .iter()
            .position(|n| n == name)
            .ok_or_else(|| AurocError::Input(format!("no behavior is named {name:?}")))
    };
    for [a, b] in &params.auroc.pairs {
        out.push(Comparison::Pair(index(a)?, index(b)?));
    }
    Ok(out)
}

fn name_of(c: Comparison, names: &[String]) -> String {
    match c {
        Comparison::VsRest(a) => format!("{} vs rest", names[a]),
        Comparison::Pair(a, b) => format!("{} vs {}", names[a], names[b]),
    }
}

fn check(input: &AurocInput<'_>) -> Result<usize, AurocError> {
    let n = input.states.n_frames;
    if input.activity.len() != input.n_cells * n || n < 2 {
        return Err(AurocError::Input(format!(
            "activity of length {} is not {} cells of {n} frames",
            input.activity.len(),
            input.n_cells
        )));
    }
    if input.state_names.len() != input.states.n_states {
        return Err(AurocError::Input(format!(
            "{} behavior names for {} behaviors",
            input.state_names.len(),
            input.states.n_states
        )));
    }
    if input.speed.is_some_and(|s| s.len() != n) {
        return Err(AurocError::Input("speed needs one value per frame".into()));
    }
    if !(input.fs_hz.is_finite() && input.fs_hz > 0.0) {
        return Err(AurocError::Input(format!(
            "the frame rate {} Hz is not positive",
            input.fs_hz
        )));
    }
    Ok(n)
}

/// The speed band of every sample: `0` for an unknown speed, `1 + ⌊v / w⌋`
/// for a speed `v` (cm/s) and band width `w`; and the number of bands.
pub fn speed_strata(speed: &[f64], width_cm_s: f64) -> Result<(Vec<u16>, usize), AurocError> {
    let band = |v: f64| {
        if v.is_finite() {
            1.0 + (v.max(0.0) / width_cm_s).floor()
        } else {
            0.0
        }
    };
    let top = speed.iter().map(|&v| band(v)).fold(0.0, f64::max);
    if top >= f64::from(u16::MAX) {
        return Err(AurocError::Input(format!(
            "speed bands of {width_cm_s} cm/s make more than {} bands",
            u16::MAX
        )));
    }
    let strata = speed.iter().map(|&v| band(v) as u16).collect();
    Ok((strata, top as usize + 1))
}

/// Runs the auROC analysis of `input` for `comparisons` under `params`.
/// `analysis` keys the null plans ([`AUROC_ANALYSIS_ID`] in the app and in
/// Python). `on_batch` is called between batches of shuffles and may cancel.
pub fn analyze(
    input: &AurocInput<'_>,
    comparisons: &[Comparison],
    params: &CabanaParams,
    analysis: u32,
    on_batch: &mut dyn FnMut(Progress) -> Control,
) -> Result<AurocResult, AurocError> {
    check(input)?;
    let a = &params.auroc;
    a.check().map_err(AurocError::Input)?;
    params.inference.check().map_err(AurocError::Input)?;

    let Samples {
        k,
        activity,
        states,
        speed,
        left_out,
        n_mixed,
        pair_overlap,
    } = samples(input, a)?;
    let fs = input.fs_hz / k as f64;
    let ns = states.n_frames;

    let (stratum, n_strata) = if a.speed_strata {
        let sp = speed
            .as_deref()
            .ok_or_else(|| AurocError::Input("speed strata need the speed".into()))?;
        speed_strata(sp, a.speed_stratum_cm_s)?
    } else {
        (vec![0; ns], 1)
    };
    let mut grouped = Vec::with_capacity(comparisons.len());
    let mut defined: Vec<bool> = Vec::with_capacity(comparisons.len());
    let mut ks = Vec::with_capacity(comparisons.len());
    let min_samples = a.min_group_s * fs;
    let mut n_left = Vec::with_capacity(comparisons.len());
    let lefts: Vec<Vec<u8>> = comparisons
        .iter()
        .map(|&c| comparison_left_out(&left_out, pair_overlap, input.states, k, c))
        .collect();
    for (&c, left) in comparisons.iter().zip(&lefts) {
        let (mut code, _, _) = groups(&states, c, a.overlap.into()).map_err(AurocError::States)?;
        n_left.push(leave_out(&mut code, left));
        ks.push(speed.as_deref().map(|sp| speed_ks(sp, &code)));
        let g = Grouping::new(code, stratum.clone(), n_strata);
        let (n_pos, n_neg) = (g.total_pos(), g.total_neg());
        defined.push(
            g.pairs2() > 0 && f64::from(n_pos) >= min_samples && f64::from(n_neg) >= min_samples,
        );
        grouped.push(g);
    }
    // The autocorrelation rule reads the scored samples: the neural signal
    // of every cell and the indicator of every state, as the CaBaNA
    // framework's auROC recipe does.
    let scored: Vec<bool> = states.scored.iter().map(|&v| v != 0).collect();
    let shift = min_shift(
        &params.null,
        fs,
        ns as f64 / fs,
        || neural_time(&activity, input.n_cells, &scored, fs),
        || state_time(states.n_states, |s, t| states.holds(s, t), &scored, fs),
    );
    let min_shift = shift.frames;
    let st = stream(params.null.seed, analysis, StreamKind::ShiftPlan);
    let tail: Tail = a.tail.into();
    let correction = a.correction;
    let options = RunOptions {
        batch: 50,
        // The max-statistic ranks each comparison's null values.
        keep_null: correction == Correction::MaxStat,
    };
    let spec = CircularSpec {
        n_frames: ns as u32,
        min_shift,
        n_shuffles: params.null.n_shuffles,
    };
    let null = match a.null {
        AurocNull::Circular => {
            let plan = circular_shift_plan(&st, &spec).map_err(AurocError::Plan)?;
            NullPlan {
                hash: plan.hash(),
                shifts: plan.shifts,
                speed_match: None,
                unmatched: Vec::new(),
                bouts: None,
            }
        }
        AurocNull::SpeedMatched => speed_matched_plan(
            &st,
            &spec,
            speed.as_deref(),
            &states,
            &scored,
            fs,
            a,
            input.state_names,
        )?,
        AurocNull::BoutShuffle => {
            let gap = (a.bout_gap_s * fs).round() as usize;
            let bst = stream(params.null.seed, analysis, StreamKind::BoutPlacement);
            let plan = BoutPlan::new(&bst, &states, gap, params.null.n_shuffles);
            NullPlan {
                shifts: Vec::new(),
                hash: plan.hash(),
                speed_match: None,
                unmatched: Vec::new(),
                bouts: Some(plan),
            }
        }
    };
    // A comparison of a behavior the null could not match is not tested.
    for (d, &c) in defined.iter_mut().zip(comparisons) {
        *d &= !null.untested(c);
    }
    let stat = AurocStatistic::new(&activity, input.n_cells, grouped, defined.clone());
    let r = match &null.bouts {
        None => run(
            &stat,
            0..input.n_cells,
            PlanSlice {
                shifts: &null.shifts,
                first: 0,
            },
            options,
            on_batch,
        ),
        Some(plan) => run_relabel(
            &BoutAuroc {
                stat: &stat,
                plan,
                states: &states,
                comparisons,
                overlap: a.overlap.into(),
                left_out: &lefts,
                stratum: &stratum,
                n_strata,
            },
            0..input.n_cells,
            0..params.null.n_shuffles,
            options,
            on_batch,
        ),
    }
    .map_err(|_| AurocError::Cancelled)?;

    let alpha = params.inference.alpha;
    let raw: Vec<Vec<f64>> = (0..comparisons.len())
        .map(|j| r.p_values(j, tail))
        .collect();
    let adjusted: Vec<Vec<f64>> = if correction == Correction::MaxStat {
        let per_cell: Vec<Vec<f64>> = (0..input.n_cells)
            .map(|c| {
                let nulls: Vec<&[f64]> = (0..comparisons.len())
                    .map(|j| r.null_of(c, j).expect("the run kept its null"))
                    .collect();
                let p: Vec<f64> = raw.iter().map(|p| p[c]).collect();
                max_stat_p(&nulls, &p, tail)
            })
            .collect();
        (0..comparisons.len())
            .map(|j| per_cell.iter().map(|q| q[j]).collect())
            .collect()
    } else {
        raw.iter().map(|p| correction.across_cells(p)).collect()
    };
    let mut out = Vec::with_capacity(comparisons.len());
    for (j, (p, p_adj)) in raw.into_iter().zip(adjusted).enumerate() {
        let auroc = r.observed_of(j);
        let selective = auroc
            .iter()
            .zip(&p_adj)
            .map(|(&v, &q)| match (q < alpha, v > 0.5, v < 0.5) {
                (true, true, _) => 1,
                (true, _, true) => -1,
                _ => 0,
            })
            .collect();
        let g = &stat.groups[j];
        let tied: Vec<f64> = activity
            .chunks_exact(ns)
            .map(|x| tied_pairs(x, g))
            .collect();
        let (null_mean, null_sd) = (r.null_mean(j), r.null_sd(j));
        let magnitude = (0..auroc.len())
            .map(|c| corrected_magnitude(auroc[c], null_mean[c], null_sd[c], tied[c]))
            .collect();
        out.push(ComparisonResult {
            comparison: comparisons[j],
            name: name_of(comparisons[j], input.state_names),
            n_pos: g.total_pos(),
            n_neg: g.total_neg(),
            n_pairs: g.pairs2() / 2,
            n_left_out: n_left[j],
            tied_pairs: tied,
            defined: defined[j],
            auroc,
            p,
            p_adj,
            null_mean,
            null_sd,
            corrected_magnitude: magnitude,
            selective,
            n_shuffles: params.null.n_shuffles,
            plan_hash: null.hash,
            speed_ks: ks[j],
            speed_confound_warn: ks[j].is_some_and(|d| d > a.speed_confound_ks),
            speed_unmatched: null.untested(comparisons[j]),
        });
    }
    Ok(AurocResult {
        frames_per_bin: k as u32,
        n_samples: ns as u32,
        n_mixed_dropped: n_mixed as u32,
        min_shift_samples: min_shift.max(1),
        min_shift_s: shift.s,
        min_shift_note: shift.note,
        speed_match: null.speed_match.clone(),
        bout_shuffle: null.bouts.as_ref().map(|p| BoutShuffleInfo {
            n_moved: p.moved.len() as u32,
            n_fixed: p.fixed.len() as u32,
            gap_samples: (a.bout_gap_s * fs).round() as u32,
            n_overlapped: p.n_overlapped,
        }),
        comparisons: out,
    })
}

/// The samples an auROC run compares, from the frames of its input.
#[derive(Clone, Debug)]
pub struct Samples {
    /// Frames per sample: 1, or the frames of a time bin.
    pub k: usize,
    /// Activity per sample, cell-major.
    pub activity: Vec<f64>,
    /// The behaviors per sample.
    pub states: States,
    /// Speed per sample, when given.
    pub speed: Option<Vec<f64>>,
    /// Per state and sample (state-major, 1 = left out), the samples that
    /// state's comparisons leave out: bins partly in it and, with a guard,
    /// samples near its own starts and ends.
    pub left_out: Vec<u8>,
    /// Scored bins partly in some behavior.
    pub n_mixed: usize,
    /// Whether a pair leaves out the bins with a frame in both of its
    /// behaviors (time bins under [`MixedBins::DropMixed`]).
    ///
    /// [`MixedBins::DropMixed`]: crate::rebin::MixedBins::DropMixed
    pub pair_overlap: bool,
}

/// The samples of `input` under the auROC params `a`: frames, or time bins
/// (activity summed, speed averaged, behaviors read per bin). The guard
/// (`guard_s`, rounded to whole frames, ties to even as the framework) is
/// found on the frames; a bin with a guarded frame is left out.
pub fn samples(
    input: &AurocInput<'_>,
    a: &crate::params::auroc::Auroc,
) -> Result<Samples, AurocError> {
    let n = check(input)?;
    let k = if a.time_bin_s > 0.0 {
        frames_per_bin(a.time_bin_s, input.fs_hz, n).map_err(AurocError::Rebin)?
    } else {
        1
    };
    let guard = near_edges(
        input.states,
        (a.guard_s * input.fs_hz).round_ties_even() as usize,
    );
    if k == 1 {
        return Ok(Samples {
            k,
            activity: input.activity.to_vec(),
            states: input.states.clone(),
            speed: input.speed.map(<[f64]>::to_vec),
            left_out: guard,
            n_mixed: 0,
            pair_overlap: false,
        });
    }
    let (states, mixed) = bin_states(input.states, k, a.mixed_bins.into());
    let nb = states.n_frames;
    let n_mixed = (0..nb)
        .filter(|&b| (0..states.n_states).any(|s| mixed[s * nb + b] == 1))
        .count();
    let mut left_out = any_bins(&guard, input.states.n_states, k);
    for (l, m) in left_out.iter_mut().zip(&mixed) {
        *l |= m;
    }
    Ok(Samples {
        k,
        activity: sum_bins(input.activity, input.n_cells, k),
        states,
        speed: input.speed.map(|s| mean_bins(s, k)),
        left_out,
        n_mixed,
        pair_overlap: a.mixed_bins == crate::params::auroc::MixedBinsPolicy::DropMixed,
    })
}

/// The samples comparison `c` leaves out, from the per-state flags
/// `left_out` of [`Samples`]: a behavior against the rest leaves out its own,
/// a pair its first behavior's (the framework compares A with reference B on
/// A's mask). With `pair_overlap`, a pair also leaves out the bins of `k`
/// frames of `frames` that hold a frame in both behaviors: the framework
/// keeps the frames in exactly one of A and B before it bins them.
pub fn comparison_left_out(
    left_out: &[u8],
    pair_overlap: bool,
    frames: &States,
    k: usize,
    c: Comparison,
) -> Vec<u8> {
    let n = frames.n_frames / k;
    let (Comparison::VsRest(a) | Comparison::Pair(a, _)) = c;
    let mut out = left_out[a * n..(a + 1) * n].to_vec();
    if let (Comparison::Pair(a, b), true) = (c, pair_overlap) {
        for (bin, o) in out.iter_mut().enumerate() {
            if (bin * k..(bin + 1) * k).any(|t| frames.holds(a, t) && frames.holds(b, t)) {
                *o = 1;
            }
        }
    }
    out
}

/// Sets the samples of `code` flagged in `flags` to [`OUT`]; returns how many
/// were in a group.
///
pub fn leave_out(code: &mut [u8], flags: &[u8]) -> u32 {
    let mut n = 0;
    for (c, &f) in code.iter_mut().zip(flags) {
        if f != 0 && *c != OUT {
            *c = OUT;
            n += 1;
        }
    }
    n
}

/// The share of the pairs `g` compares (a positive and a negative sample in
/// one stratum) whose values in `x` are equal, `-0.0` equal to `0.0`; `NaN`
/// without pairs or with a non-finite sample in `x`.
pub fn tied_pairs(x: &[f64], g: &Grouping) -> f64 {
    let pairs = g.pairs2() / 2;
    if pairs == 0 || x.iter().any(|v| !v.is_finite()) {
        return f64::NAN;
    }
    let mut v: Vec<(u16, f64, bool)> = g
        .code
        .iter()
        .zip(&g.stratum)
        .zip(x)
        .filter(|((&c, _), _)| c != OUT)
        .map(|((&c, &q), &x)| (q, x + 0.0, c == POS))
        .collect();
    v.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let mut tied = 0u64;
    for run in v.chunk_by(|a, b| a.0 == b.0 && a.1 == b.1) {
        let pos = run.iter().filter(|r| r.2).count() as u64;
        tied += pos * (run.len() as u64 - pos);
    }
    tied as f64 / pairs as f64
}

/// Whether comparison `c` involves a state in `unmatched`.
fn comparison_unmatched(c: Comparison, unmatched: &[usize]) -> bool {
    unmatched.iter().any(|&s| match c {
        Comparison::VsRest(x) => x == s,
        Comparison::Pair(x, y) => x == s || y == s,
    })
}

/// The shifts an auROC run tests against, and what the run reports of them.
struct NullPlan {
    shifts: Vec<u32>,
    hash: u64,
    speed_match: Option<SpeedMatch>,
    /// States the speed-matched null could not match.
    unmatched: Vec<usize>,
    /// The bout-shuffle plan; `None` for the shift nulls.
    bouts: Option<BoutPlan>,
}

impl NullPlan {
    /// Whether comparison `c` is left untested by the speed-matched null.
    fn untested(&self, c: Comparison) -> bool {
        self.speed_match.as_ref().is_some_and(|m| m.too_few_shifts)
            || comparison_unmatched(c, &self.unmatched)
    }
}

/// The speed-matched plan. Each state with at least `speed_match_min_s` of
/// scored samples (at `fs` per s) is matched over those samples, and one with
/// less is unmatched (not tested);
/// unknown speeds take the median of the known ones, as in the framework.
#[allow(clippy::too_many_arguments)]
fn speed_matched_plan(
    st: &crate::rng::Stream,
    spec: &CircularSpec,
    speed: Option<&[f64]>,
    states: &States,
    scored: &[bool],
    fs: f64,
    a: &crate::params::auroc::Auroc,
    names: &[String],
) -> Result<NullPlan, AurocError> {
    let sp =
        speed.ok_or_else(|| AurocError::Input("the speed-matched null needs the speed".into()))?;
    let mut known: Vec<f64> = sp.iter().copied().filter(|v| v.is_finite()).collect();
    if known.is_empty() {
        return Err(AurocError::Input(
            "the speed-matched null needs the speed, and no frame has one".into(),
        ));
    }
    known.sort_by(f64::total_cmp);
    let m = known.len();
    let median = if m % 2 == 1 {
        known[m / 2]
    } else {
        (known[m / 2 - 1] + known[m / 2]) / 2.0
    };
    let filled: Vec<f64> = sp
        .iter()
        .map(|&v| if v.is_finite() { v } else { median })
        .collect();
    // A behavior with too little scored time is not matched and not tested.
    let (mut ids, mut groups, mut too_short) = (Vec::new(), Vec::new(), Vec::new());
    for s in 0..states.n_states {
        let g: Vec<usize> = (0..states.n_frames)
            .filter(|&t| scored[t] && states.holds(s, t))
            .collect();
        if g.len() as f64 >= a.speed_match_min_s * fs - 1e-9 {
            ids.push(s);
            groups.push(g);
        } else if !g.is_empty() {
            too_short.push(s);
        }
    }
    let balance = match a.speed_balance {
        SpeedBalance::Mean => Balance::Mean,
        SpeedBalance::Ks => Balance::Ks,
    };
    let plan = matched_shift_plan(
        st,
        spec,
        &filled,
        &groups,
        &MatchSpec {
            balance,
            tolerance: a.speed_balance_tolerance,
            max_tries: a.speed_match_max_tries,
            min_distinct: a.speed_match_min_distinct,
        },
    )
    .map_err(AurocError::Plan)?;
    let mut unmatched: Vec<usize> = plan.unmatched.iter().map(|&g| ids[g]).collect();
    unmatched.extend(too_short);
    unmatched.sort_unstable();
    let min_distinct = a.speed_match_min_distinct.min(spec.n_shuffles);
    let name = |s: &usize| {
        names
            .get(*s)
            .cloned()
            .unwrap_or_else(|| format!("state {s}"))
    };
    let summary = SpeedMatch {
        acceptance_rate: plan.acceptance_rate,
        n_candidates: plan.n_candidates,
        n_distinct: plan.n_distinct,
        balance_max: plan.balance_max,
        balance_mean: plan.balance_mean,
        matched: ids
            .iter()
            .filter(|s| !unmatched.contains(s))
            .map(name)
            .collect(),
        unmatched: unmatched.iter().map(name).collect(),
        min_distinct,
        too_few_shifts: plan.n_distinct < min_distinct,
    };
    Ok(NullPlan {
        hash: plan.hash(),
        shifts: plan.shifts,
        speed_match: Some(summary),
        unmatched,
        bouts: None,
    })
}

mod magnitude;
pub use magnitude::corrected_magnitude;

#[cfg(test)]
mod tests;
