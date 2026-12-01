//! The peri-event time histogram (PETH) analysis: each cell's activity
//! around a set of events, a test of its response, a null band for its curve
//! and the response latency.
//!
//! **Events.** Times in seconds on the neural clock (marker or TTL times,
//! epoch onsets or offsets from [`epoch_events`], label onsets or offsets
//! from [`label_events`]; times on the behaviour camera's clock go through
//! [`crate::preprocess::Clock::to_neural`] first). Each event is placed on
//! the neural frame whose time is nearest ([`align_events`]); events outside
//! the recording are dropped and counted. Then, in time order, events whose
//! curve window does not fit inside the session are dropped (`n_edge`), and
//! with [`Overlap::Drop`] an event whose window starts before the last kept
//! event's window ends is dropped (`n_overlap`).
//!
//! **Windows.** Seconds relative to the event become frame offsets by
//! rounding `time × fs`, `fs` the real frame rate of the neural frame times.
//! The curve covers whole bins of `bin_frames = max(1, round(bin_s · fs))`
//! frames, `ceil(pre / bin)` before the event and `ceil(post / bin)` after,
//! so bin 0 starts at the event frame. Baseline and response windows are
//! half-open frame ranges inside the curve.
//!
//! **Response.** The tested statistic of a cell is the mean over events of
//! (its mean activity in the response window − its mean in the baseline
//! window), in activity units. It is linear in the activity and uses each
//! event's own baseline, so slow changes of the activity cancel; its value
//! under no response is 0 in expectation. Negative samples (ΔF/F, calcium
//! noise) are used as they are: an inhibited cell's dip is part of the signal.
//!
//! **Null.** The circular-shift plan of [`crate::nullplan`] rolls the
//! activity against the fixed events, keyed by the analysis id. The tested
//! statistic and every curve bin are statistics of one [`ShiftStatistic`],
//! evaluated by the same gather for the observed alignment and every
//! surrogate, so the curve's null band comes from the same plan as the test.
//! The tail follows [`Direction`]. p-values are corrected across the cells
//! of the event set.
//!
//! **Band and latency.** Per bin, the pointwise band holds the `α/2` and
//! `1 − α/2` quantiles of the null curve values. The simultaneous band
//! controls the error over all bins after the event: each bin's null values
//! are standardised by their mean and standard deviation, each surrogate's
//! largest standardised excursion over the bins at or after the event (in
//! the tested direction) is taken, and the threshold `q` is the
//! `⌈(1 − α)(n + 1)⌉`-th smallest of them; the band is `mean ± q · sd`. The
//! latency is the start time of the first bin at or after the event whose
//! standardised value exceeds `q` in the tested direction and stays beyond
//! it, with the same sign, for at least `latency_hold_s` (whole bins,
//! at least one).
//!
//! **Trial-wise test.** The Wilcoxon signed-rank test of the per-event
//! differences ([`crate::stats::wilcoxon`]), on the same tail. It assumes the
//! events are independent trials, which autocorrelated activity breaks for
//! close events; the shift test does not need that assumption.

use std::fmt;

use crate::nullplan::{circular_shift_plan, CircularSpec, PlanError};
use crate::params::peth::{Direction, Overlap, Peth};
use crate::params::{CabanaParams, Correction};
use crate::preprocess::frame_rate_hz;
use crate::rng::{stream, StreamKind};
use crate::shuffle::{
    run, Cancelled, Control, PlanSlice, Progress, RunOptions, ShiftStatistic, ShuffleRun,
};
use crate::stats::wilcoxon::signed_rank;
use crate::stats::{benjamini_hochberg, bonferroni, Tail};

/// The analysis id that keys the PETH null plan. Every event set of a session
/// shares the plan (the same shifts), so onsets and offsets of one epoch set
/// are tested against the same surrogates. Persisted through plans and run
/// records: never change it.
pub const PETH_ANALYSIS_ID: u32 = 3;

/// Index of the tested statistic among the statistics of [`PethStatistic`];
/// curve bin `b` is statistic `1 + b`.
pub const STAT_RESPONSE: usize = 0;

/// Why the analysis cannot run.
#[derive(Clone, Debug, PartialEq)]
pub enum PethError {
    /// The inputs' lengths or values do not fit together.
    Input(String),
    /// A parameter is out of range.
    Params(String),
    /// The null plan cannot be made.
    Plan(PlanError),
    /// The progress hook cancelled the run.
    Cancelled,
}

impl fmt::Display for PethError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(m) | Self::Params(m) => f.write_str(m),
            Self::Plan(e) => write!(f, "{e}"),
            Self::Cancelled => write!(f, "{Cancelled}"),
        }
    }
}

impl std::error::Error for PethError {}

/// The tail of the tests for `direction`.
pub fn tail_of(direction: Direction) -> Tail {
    match direction {
        Direction::Two => Tail::Two,
        Direction::Excited => Tail::Upper,
        Direction::Inhibited => Tail::Lower,
    }
}

/// Events placed on neural frames.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AlignedEvents {
    /// The frame of each event in the recording, ascending.
    pub frames: Vec<u32>,
    /// Events outside the recording (more than half a frame interval before
    /// the first frame or after the last) or with a non-finite time.
    pub n_outside: u32,
}

/// Places each event time (s, neural clock) on the neural frame whose time is
/// nearest; a time halfway between two frames goes to the later one.
/// `neural_t` must be finite and strictly increasing, with at least two
/// frames; half a frame interval is `0.5 / fs`, `fs` its real frame rate.
pub fn align_events(times_s: &[f64], neural_t: &[f64]) -> Result<AlignedEvents, PethError> {
    let fs = frame_rate_hz(neural_t).map_err(|e| PethError::Input(e.to_string()))?;
    let half = 0.5 / fs;
    let (first, last) = (neural_t[0], neural_t[neural_t.len() - 1]);
    let mut frames = Vec::with_capacity(times_s.len());
    let mut n_outside = 0u32;
    for &t in times_s {
        if !(t.is_finite() && t >= first - half && t < last + half) {
            n_outside += 1;
            continue;
        }
        let hi = neural_t.partition_point(|&x| x < t);
        let f = if hi == 0 {
            0
        } else if hi == neural_t.len() || t - neural_t[hi - 1] < neural_t[hi] - t {
            hi - 1
        } else {
            hi
        };
        frames.push(f as u32);
    }
    frames.sort_unstable();
    Ok(AlignedEvents { frames, n_outside })
}

/// Which edge of an epoch or label run is the event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edge {
    /// The start.
    Onset,
    /// The end.
    Offset,
}

/// Event times of epochs `[start, stop)` (s): their starts or stops. Epochs
/// shorter than `min_epoch_s` give no event and are counted (second value).
pub fn epoch_events(
    starts_s: &[f64],
    stops_s: &[f64],
    edge: Edge,
    min_epoch_s: f64,
) -> Result<(Vec<f64>, u32), PethError> {
    if starts_s.len() != stops_s.len() {
        return Err(PethError::Input(
            "epochs need one stop per start".to_string(),
        ));
    }
    let mut out = Vec::with_capacity(starts_s.len());
    let mut n_short = 0u32;
    for (&a, &b) in starts_s.iter().zip(stops_s) {
        if !(a.is_finite() && b.is_finite() && b >= a) {
            return Err(PethError::Input(format!(
                "the epoch [{a}, {b}) s does not end after it starts"
            )));
        }
        if b - a < min_epoch_s {
            n_short += 1;
            continue;
        }
        out.push(match edge {
            Edge::Onset => a,
            Edge::Offset => b,
        });
    }
    Ok((out, n_short))
}

/// Event times (s) of the runs of a per-frame label (`1` = on): the time of
/// a run's first frame (onset) or of the first frame after it (offset).
/// A run that starts at the first frame has no observed onset and one that
/// reaches the last frame has no observed offset: they give no event. Runs
/// shorter than `min_epoch_s` (frames × median interval) give no event and
/// are counted (second value).
pub fn label_events(
    on: &[u8],
    neural_t: &[f64],
    edge: Edge,
    min_epoch_s: f64,
) -> Result<(Vec<f64>, u32), PethError> {
    if on.len() != neural_t.len() {
        return Err(PethError::Input(
            "the label needs one value per neural frame".to_string(),
        ));
    }
    let fs = frame_rate_hz(neural_t).map_err(|e| PethError::Input(e.to_string()))?;
    let n = on.len();
    let mut out = Vec::new();
    let mut n_short = 0u32;
    let mut t = 0;
    while t < n {
        if on[t] == 0 {
            t += 1;
            continue;
        }
        let start = t;
        while t < n && on[t] != 0 {
            t += 1;
        }
        let observed = match edge {
            Edge::Onset => start > 0,
            Edge::Offset => t < n,
        };
        if !observed {
            continue;
        }
        if ((t - start) as f64) / fs < min_epoch_s {
            n_short += 1;
            continue;
        }
        out.push(match edge {
            Edge::Onset => neural_t[start],
            Edge::Offset => neural_t[t],
        });
    }
    Ok((out, n_short))
}

/// The windows of the analysis in frame offsets from the event frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
    /// Frames per curve bin.
    pub bin_frames: u32,
    /// Bins before the event.
    pub n_pre_bins: u32,
    /// Bins at and after the event.
    pub n_post_bins: u32,
    /// Baseline window, `[start, end)` offsets.
    pub baseline: (i32, i32),
    /// Response window, `[start, end)` offsets.
    pub response: (i32, i32),
}

impl Geometry {
    /// The geometry of `p` at `fs` Hz.
    pub fn new(p: &Peth, fs: f64) -> Result<Self, PethError> {
        p.check().map_err(PethError::Params)?;
        let frames = |s: f64| (s * fs).round();
        let bin_frames = frames(p.bin_s).max(1.0);
        let n_pre_bins = (frames(p.pre_s) / bin_frames).ceil();
        let n_post_bins = (frames(p.post_s) / bin_frames).ceil();
        if n_pre_bins + n_post_bins < 1.0 || (n_pre_bins + n_post_bins) * bin_frames > 1e7 {
            return Err(PethError::Params(format!(
                "peth: the curve window of {} + {} s at {fs} Hz is not a usable number of frames",
                p.pre_s, p.post_s
            )));
        }
        let window = |what: &str, a: f64, b: f64| {
            let (a, b) = (frames(a), frames(b));
            if b <= a {
                Err(PethError::Params(format!(
                    "peth: the {what} window is shorter than one frame at {fs} Hz"
                )))
            } else {
                Ok((a as i32, b as i32))
            }
        };
        Ok(Self {
            bin_frames: bin_frames as u32,
            n_pre_bins: n_pre_bins as u32,
            n_post_bins: n_post_bins as u32,
            baseline: window("baseline", p.baseline_start_s, p.baseline_end_s)?,
            response: window("response", p.response_start_s, p.response_end_s)?,
        })
    }

    /// Curve bins.
    pub fn n_bins(&self) -> usize {
        (self.n_pre_bins + self.n_post_bins) as usize
    }

    /// First frame offset of the curve window (`≤ 0`).
    pub fn start(&self) -> i32 {
        -((self.n_pre_bins * self.bin_frames) as i32)
    }

    /// Frames in the curve window.
    pub fn len(&self) -> usize {
        self.n_bins() * self.bin_frames as usize
    }

    /// Whether the curve window is empty (never, for a checked geometry).
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Start time of each bin relative to the event, s.
    pub fn bin_times_s(&self, fs: f64) -> Vec<f64> {
        (0..self.n_bins())
            .map(|b| f64::from(self.start() + (b as u32 * self.bin_frames) as i32) / fs)
            .collect()
    }
}

/// The events an analysis keeps, and how many each rule dropped.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selection {
    /// Kept event frames, ascending.
    pub frames: Vec<u32>,
    /// Dropped: the curve window does not fit inside the session.
    pub n_edge: u32,
    /// Dropped: the window overlaps the last kept event's ([`Overlap::Drop`]).
    pub n_overlap: u32,
}

/// Applies the edge rule, then the overlap rule, to ascending `frames`.
pub fn select_events(
    frames: &[u32],
    n_frames: usize,
    geom: &Geometry,
    overlap: Overlap,
) -> Selection {
    let (lo, len) = (i64::from(geom.start()), geom.len() as i64);
    let mut kept = Vec::with_capacity(frames.len());
    let (mut n_edge, mut n_overlap) = (0u32, 0u32);
    let mut last: Option<i64> = None;
    for &f in frames {
        let start = i64::from(f) + lo;
        if start < 0 || start + len > n_frames as i64 {
            n_edge += 1;
            continue;
        }
        if overlap == Overlap::Drop {
            if let Some(prev) = last {
                if start < prev + len {
                    n_overlap += 1;
                    continue;
                }
            }
        }
        last = Some(start);
        kept.push(f);
    }
    Selection {
        frames: kept,
        n_edge,
        n_overlap,
    }
}

/// The PETH statistics of a set of cells around fixed events, ready to
/// evaluate under any shift: the response ([`STAT_RESPONSE`]) and one value
/// per curve bin (the mean over events of the bin's mean activity minus the
/// event's baseline mean).
///
/// A shift `k` pairs event-relative frame `t` with activity frame
/// `(t − k) mod n`. Each event's window is gathered in frame order and summed
/// in a fixed order, so the observed value (`k = 0`) and every null value
/// come from the same operations: the same bits on every target, and equal
/// to the statistics of an explicitly rolled copy of the activity.
#[derive(Clone, Debug)]
pub struct PethStatistic<'a> {
    activity: &'a [f64],
    n_frames: usize,
    finite: Vec<bool>,
    events: Vec<u32>,
    geom: Geometry,
}

/// Working memory of [`PethStatistic::eval`].
#[derive(Clone, Debug)]
pub struct PethScratch {
    window: Vec<f64>,
    curve: Vec<f64>,
}

impl<'a> PethStatistic<'a> {
    /// The statistic of `n_cells` rows of `activity` around `events`
    /// (frames whose window lies inside the session, see [`select_events`]).
    pub fn new(
        activity: &'a [f64],
        n_cells: usize,
        events: Vec<u32>,
        geom: Geometry,
    ) -> Result<Self, PethError> {
        if n_cells == 0 || !activity.len().is_multiple_of(n_cells) {
            return Err(PethError::Input(format!(
                "activity of length {} is not {n_cells} rows",
                activity.len()
            )));
        }
        let n_frames = activity.len() / n_cells;
        let lo = i64::from(geom.start());
        if events.iter().any(|&e| {
            i64::from(e) + lo < 0 || i64::from(e) + lo + geom.len() as i64 > n_frames as i64
        }) {
            return Err(PethError::Input(
                "an event's window lies outside the session".to_string(),
            ));
        }
        let finite = activity
            .chunks_exact(n_frames)
            .map(|r| r.iter().all(|v| v.is_finite()))
            .collect();
        Ok(Self {
            activity,
            n_frames,
            finite,
            events,
            geom,
        })
    }

    /// Events of the statistic.
    pub fn events(&self) -> &[u32] {
        &self.events
    }

    /// Fills `window` with `cell`'s activity around `event`, rolled by `shift`.
    fn gather(&self, cell: usize, event: u32, shift: u32, window: &mut [f64]) {
        let n = self.n_frames;
        let row = &self.activity[cell * n..(cell + 1) * n];
        // Event-relative frame t reads activity frame (t − shift) mod n.
        let first = i64::from(event) + i64::from(self.geom.start()) - i64::from(shift);
        let a = first.rem_euclid(n as i64) as usize;
        let len = window.len();
        let direct = (n - a).min(len);
        window[..direct].copy_from_slice(&row[a..a + direct]);
        if direct < len {
            window[direct..].copy_from_slice(&row[..len - direct]);
        }
    }

    /// The per-event response differences of `cell` at the observed alignment.
    pub fn trial_differences(&self, cell: usize) -> Vec<f64> {
        let mut w = vec![0.0; self.geom.len()];
        self.events
            .iter()
            .map(|&e| {
                self.gather(cell, e, 0, &mut w);
                let (base, resp) = self.window_means(&w);
                resp - base
            })
            .collect()
    }

    /// The per-event curves of `cell` at the observed alignment, events ×
    /// bins (each bin's mean minus the event's baseline mean).
    pub fn trial_curves(&self, cell: usize) -> Vec<f64> {
        let nb = self.geom.n_bins();
        let mut w = vec![0.0; self.geom.len()];
        let mut out = vec![0.0; self.events.len() * nb];
        for (i, &e) in self.events.iter().enumerate() {
            self.gather(cell, e, 0, &mut w);
            let (base, _) = self.window_means(&w);
            let bf = self.geom.bin_frames as usize;
            for (b, chunk) in w.chunks_exact(bf).enumerate() {
                out[i * nb + b] = sum(chunk) / bf as f64 - base;
            }
        }
        out
    }

    /// Baseline and response means of a gathered window.
    fn window_means(&self, w: &[f64]) -> (f64, f64) {
        let at = |(a, b): (i32, i32)| {
            let s = (a - self.geom.start()) as usize;
            let e = (b - self.geom.start()) as usize;
            sum(&w[s..e]) / (e - s) as f64
        };
        (at(self.geom.baseline), at(self.geom.response))
    }
}

/// Left-to-right sum (the fixed order every value of the analysis uses).
fn sum(x: &[f64]) -> f64 {
    let mut s = 0.0;
    for &v in x {
        s += v;
    }
    s
}

impl ShiftStatistic for PethStatistic<'_> {
    type Scratch = PethScratch;

    fn n_cells(&self) -> usize {
        self.finite.len()
    }

    fn n_stats(&self) -> usize {
        1 + self.geom.n_bins()
    }

    fn scratch(&self) -> PethScratch {
        PethScratch {
            window: vec![0.0; self.geom.len()],
            curve: vec![0.0; self.geom.n_bins()],
        }
    }

    fn eval(&self, cell: usize, shift: u32, s: &mut PethScratch, out: &mut [f64]) {
        if !self.finite[cell] || self.events.is_empty() {
            out.fill(f64::NAN);
            return;
        }
        let bf = self.geom.bin_frames as usize;
        s.curve.fill(0.0);
        let mut response = 0.0;
        for &e in &self.events {
            self.gather(cell, e, shift, &mut s.window);
            let (base, resp) = self.window_means(&s.window);
            response += resp - base;
            for (c, chunk) in s.curve.iter_mut().zip(s.window.chunks_exact(bf)) {
                *c += sum(chunk) / bf as f64 - base;
            }
        }
        let n_ev = self.events.len() as f64;
        out[STAT_RESPONSE] = response / n_ev;
        for (o, c) in out[1..].iter_mut().zip(&s.curve) {
            *o = c / n_ev;
        }
    }
}

/// One session's inputs to the PETH analysis of one event set.
#[derive(Clone, Copy, Debug)]
pub struct PethInput<'a> {
    /// Activity, `n_cells` rows of one sample per neural frame.
    pub activity: &'a [f64],
    /// Cells in `activity`.
    pub n_cells: usize,
    /// The neural frame times, s; finite and strictly increasing.
    pub neural_t: &'a [f64],
    /// Event times, s, on the neural clock, in any order.
    pub events_s: &'a [f64],
}

/// The PETH results of one event set.
#[derive(Clone, Debug, PartialEq)]
pub struct PethResult {
    /// Frame rate the windows were converted with, Hz.
    pub fs_hz: f64,
    /// The windows in frames.
    pub geometry: Geometry,
    /// Start time of each curve bin relative to the event, s.
    pub bin_times_s: Vec<f64>,
    /// Event times given.
    pub n_events_given: u32,
    /// Dropped: outside the recording or not finite.
    pub n_outside: u32,
    /// Dropped: the curve window does not fit inside the session.
    pub n_edge: u32,
    /// Dropped: the window overlaps the previous kept event's.
    pub n_overlap: u32,
    /// Frames of the events analysed, ascending.
    pub event_frames: Vec<u32>,
    /// Whether at least `min_events` events were kept. Without them every
    /// per-cell value is `NaN` and no plan is run.
    pub enough_events: bool,
    /// Smallest shift of the null plan, frames.
    pub min_shift_frames: u32,
    /// Shuffles run.
    pub n_shuffles: u32,
    /// Hash of the null plan (`nullplan::plan_hash`); 0 when none was run.
    pub plan_hash: u64,
    /// Response per cell: mean over events of response mean − baseline mean.
    pub response: Vec<f64>,
    /// Its p-value per cell (tail from the direction).
    pub response_p: Vec<f64>,
    /// Its p-value corrected across the cells.
    pub response_p_adj: Vec<f64>,
    /// Whether the corrected p-value is below the significance level.
    pub responsive: Vec<bool>,
    /// Mean of the response's null values per cell.
    pub response_null_mean: Vec<f64>,
    /// Standard deviation of the response's null values per cell.
    pub response_null_sd: Vec<f64>,
    /// Wilcoxon signed-rank p-value of the per-event differences, per cell.
    pub wilcoxon_p: Vec<f64>,
    /// Non-zero per-event differences the Wilcoxon test used, per cell.
    pub wilcoxon_n: Vec<u32>,
    /// The curve, cells × bins: mean over events of the bin's mean activity
    /// minus the event's baseline mean.
    pub curve: Vec<f64>,
    /// Standard error of the curve over events, cells × bins.
    pub curve_sem: Vec<f64>,
    /// Mean of the null curve, cells × bins.
    pub null_mean: Vec<f64>,
    /// Pointwise null band, `α/2` quantile, cells × bins.
    pub band_lo: Vec<f64>,
    /// Pointwise null band, `1 − α/2` quantile, cells × bins.
    pub band_hi: Vec<f64>,
    /// Simultaneous band, lower edge (`mean − q · sd`), cells × bins.
    pub sim_lo: Vec<f64>,
    /// Simultaneous band, upper edge (`mean + q · sd`), cells × bins.
    pub sim_hi: Vec<f64>,
    /// The simultaneous band's threshold `q` per cell, in null standard
    /// deviations; `+inf` when the shuffles are too few for the level.
    pub sim_threshold: Vec<f64>,
    /// Response latency per cell, s from the event; `NaN` when the curve
    /// never leaves the simultaneous band for the hold time.
    pub latency_s: Vec<f64>,
    /// Sign of the excursion that set the latency: 1 above, −1 below, 0 none.
    pub latency_sign: Vec<i8>,
}

/// Per-bin null summaries and the latency of one cell.
struct BandSummary {
    mean: Vec<f64>,
    lo: Vec<f64>,
    hi: Vec<f64>,
    sim_lo: Vec<f64>,
    sim_hi: Vec<f64>,
    q: f64,
    latency_s: f64,
    sign: i8,
}

/// Mean and sample standard deviation of the finite values.
fn mean_sd(v: &[f64]) -> (f64, f64) {
    let f: Vec<f64> = v.iter().copied().filter(|x| x.is_finite()).collect();
    if f.is_empty() {
        return (f64::NAN, f64::NAN);
    }
    let m = sum(&f) / f.len() as f64;
    if f.len() < 2 {
        return (m, f64::NAN);
    }
    let mut ss = 0.0;
    for &x in &f {
        ss += (x - m) * (x - m);
    }
    (m, (ss / (f.len() - 1) as f64).sqrt())
}

/// The standardised excursion of `z` that counts for `direction`.
fn score(z: f64, direction: Direction) -> f64 {
    match direction {
        Direction::Two => z.abs(),
        Direction::Excited => z,
        Direction::Inhibited => -z,
    }
}

/// The bands and latency of one cell from its observed curve and the kept
/// null of every bin (`null[b]` holds bin `b`'s surrogate values).
fn band(
    curve: &[f64],
    null: &[&[f64]],
    geom: &Geometry,
    fs: f64,
    p: &Peth,
    alpha: f64,
) -> BandSummary {
    let nb = curve.len();
    let mut mean = vec![f64::NAN; nb];
    let mut sd = vec![f64::NAN; nb];
    let mut lo = vec![f64::NAN; nb];
    let mut hi = vec![f64::NAN; nb];
    for b in 0..nb {
        let (m, s) = mean_sd(null[b]);
        mean[b] = m;
        sd[b] = s;
        let mut sorted: Vec<f64> = null[b].iter().copied().filter(|x| x.is_finite()).collect();
        sorted.sort_by(f64::total_cmp);
        lo[b] = calab_numerics::quantile::quantile_sorted(&sorted, alpha / 2.0);
        hi[b] = calab_numerics::quantile::quantile_sorted(&sorted, 1.0 - alpha / 2.0);
    }
    let post = geom.n_pre_bins as usize;
    let usable = |b: usize| sd[b].is_finite() && sd[b] > 0.0 && mean[b].is_finite();
    let n_sur = null.first().map_or(0, |v| v.len());
    let mut maxima: Vec<f64> = (0..n_sur)
        .filter_map(|s| {
            let mut m = f64::NEG_INFINITY;
            let mut any = false;
            for b in (post..nb).filter(|&b| usable(b)) {
                let v = null[b][s];
                if !v.is_finite() {
                    return None;
                }
                any = true;
                m = m.max(score((v - mean[b]) / sd[b], p.direction));
            }
            any.then_some(m)
        })
        .collect();
    maxima.sort_by(f64::total_cmp);
    let k = ((1.0 - alpha) * (maxima.len() as f64 + 1.0)).ceil() as usize;
    let q = if maxima.is_empty() || k > maxima.len() || k == 0 {
        f64::INFINITY
    } else {
        maxima[k - 1]
    };
    let sim_lo: Vec<f64> = (0..nb).map(|b| mean[b] - q * sd[b]).collect();
    let sim_hi: Vec<f64> = (0..nb).map(|b| mean[b] + q * sd[b]).collect();
    let bin_s = f64::from(geom.bin_frames) / fs;
    let hold = ((p.latency_hold_s / bin_s) - 1e-9).ceil().max(1.0) as usize;
    let sign_at = |b: usize| -> i8 {
        if !usable(b) || !curve[b].is_finite() || !q.is_finite() {
            return 0;
        }
        let z = (curve[b] - mean[b]) / sd[b];
        if score(z, p.direction) > q {
            if z > 0.0 {
                1
            } else {
                -1
            }
        } else {
            0
        }
    };
    let signs: Vec<i8> = (0..nb).map(sign_at).collect();
    let mut latency_s = f64::NAN;
    let mut sign = 0i8;
    for b in post..nb {
        let sg = signs[b];
        if sg != 0 && b + hold <= nb && signs[b..b + hold].iter().all(|&x| x == sg) {
            latency_s = f64::from(geom.start() + (b as u32 * geom.bin_frames) as i32) / fs;
            sign = sg;
            break;
        }
    }
    BandSummary {
        mean,
        lo,
        hi,
        sim_lo,
        sim_hi,
        q,
        latency_s,
        sign,
    }
}

/// `p` corrected across its cells; min-p takes the kept response null of
/// every cell from `run`.
fn correct(correction: Correction, p: &[f64], run: &ShuffleRun, tail: Tail) -> Vec<f64> {
    match correction {
        Correction::None => p.to_vec(),
        Correction::Bonferroni => bonferroni(p),
        Correction::BenjaminiHochberg => benjamini_hochberg(p),
        Correction::MinP => run
            .min_p_adjusted(STAT_RESPONSE, tail)
            .unwrap_or_else(|| vec![f64::NAN; p.len()]),
    }
}

/// Runs the PETH analysis of one event set under `params` (`params.peth`,
/// the null, the inference). `analysis` keys the null plan
/// ([`PETH_ANALYSIS_ID`] for the app and Python). `on_batch` is called
/// between batches of shuffles (`done` and `total` count surrogates over all
/// cells) and may cancel the run.
pub fn analyze(
    input: &PethInput<'_>,
    params: &CabanaParams,
    analysis: u32,
    on_batch: &mut dyn FnMut(Progress) -> Control,
) -> Result<PethResult, PethError> {
    let p = &params.peth;
    let n = input.neural_t.len();
    if input.n_cells == 0 || input.activity.len() != input.n_cells * n {
        return Err(PethError::Input(format!(
            "activity of length {} is not {} cells of {n} frames",
            input.activity.len(),
            input.n_cells
        )));
    }
    let fs = frame_rate_hz(input.neural_t).map_err(|e| PethError::Input(e.to_string()))?;
    let geom = Geometry::new(p, fs)?;
    let alpha = params.inference.alpha;
    if !(alpha > 0.0 && alpha < 1.0) {
        return Err(PethError::Params(
            "inference.alpha: must lie in (0, 1)".to_string(),
        ));
    }
    let min_shift_frames = (params.null.min_shift_s * fs).round().max(1.0) as u32;
    if (min_shift_frames as usize) < geom.len() {
        return Err(PethError::Params(format!(
            "null.min_shift_s ({} s) must be at least the curve window ({} frames, {:.3} s): \
             a smaller shift can realign an event with its own response",
            params.null.min_shift_s,
            geom.len(),
            geom.len() as f64 / fs
        )));
    }
    let aligned = align_events(input.events_s, input.neural_t)?;
    let sel = select_events(&aligned.frames, n, &geom, p.overlap);
    let n_cells = input.n_cells;
    let nb = geom.n_bins();
    let enough = sel.frames.len() >= p.min_events as usize && !sel.frames.is_empty();
    let nan = |len: usize| vec![f64::NAN; len];
    let mut out = PethResult {
        fs_hz: fs,
        geometry: geom,
        bin_times_s: geom.bin_times_s(fs),
        n_events_given: input.events_s.len() as u32,
        n_outside: aligned.n_outside,
        n_edge: sel.n_edge,
        n_overlap: sel.n_overlap,
        event_frames: sel.frames.clone(),
        enough_events: enough,
        min_shift_frames,
        n_shuffles: params.null.n_shuffles,
        plan_hash: 0,
        response: nan(n_cells),
        response_p: nan(n_cells),
        response_p_adj: nan(n_cells),
        responsive: vec![false; n_cells],
        response_null_mean: nan(n_cells),
        response_null_sd: nan(n_cells),
        wilcoxon_p: nan(n_cells),
        wilcoxon_n: vec![0; n_cells],
        curve: nan(n_cells * nb),
        curve_sem: nan(n_cells * nb),
        null_mean: nan(n_cells * nb),
        band_lo: nan(n_cells * nb),
        band_hi: nan(n_cells * nb),
        sim_lo: nan(n_cells * nb),
        sim_hi: nan(n_cells * nb),
        sim_threshold: nan(n_cells),
        latency_s: nan(n_cells),
        latency_sign: vec![0; n_cells],
    };
    if !enough {
        return Ok(out);
    }
    let spec = CircularSpec {
        n_frames: n as u32,
        min_shift: min_shift_frames,
        n_shuffles: params.null.n_shuffles,
    };
    let plan = circular_shift_plan(
        &stream(params.null.seed, analysis, StreamKind::ShiftPlan),
        &spec,
    )
    .map_err(PethError::Plan)?;
    out.plan_hash = plan.hash();
    let stat = PethStatistic::new(input.activity, n_cells, sel.frames, geom)?;
    let tail = tail_of(p.direction);
    let n_sur = plan.shifts.len();
    let total = (n_cells as u64 * n_sur as u64).min(u64::from(u32::MAX)) as u32;
    let mut parts = Vec::with_capacity(n_cells);
    for c in 0..n_cells {
        let before = (c as u64 * n_sur as u64).min(u64::from(u32::MAX)) as u32;
        let r = run(
            &stat,
            c..c + 1,
            PlanSlice {
                shifts: &plan.shifts,
                first: 0,
            },
            RunOptions {
                batch: 50,
                keep_null: true,
            },
            &mut |pr| {
                on_batch(Progress {
                    done: before.saturating_add(pr.done),
                    total,
                })
            },
        )
        .map_err(|_| PethError::Cancelled)?;
        let curve = &r.observed[1..];
        let nulls: Vec<&[f64]> = (1..=nb).map(|b| r.null_of(0, b).unwrap_or(&[])).collect();
        let bs = band(curve, &nulls, &geom, fs, p, alpha);
        let row = c * nb..(c + 1) * nb;
        out.curve[row.clone()].copy_from_slice(curve);
        out.null_mean[row.clone()].copy_from_slice(&bs.mean);
        out.band_lo[row.clone()].copy_from_slice(&bs.lo);
        out.band_hi[row.clone()].copy_from_slice(&bs.hi);
        out.sim_lo[row.clone()].copy_from_slice(&bs.sim_lo);
        out.sim_hi[row.clone()].copy_from_slice(&bs.sim_hi);
        out.sim_threshold[c] = bs.q;
        if curve.iter().all(|v| v.is_finite()) {
            out.latency_s[c] = bs.latency_s;
            out.latency_sign[c] = bs.sign;
            let trials = stat.trial_curves(c);
            let n_ev = stat.events().len();
            if n_ev >= 2 {
                for b in 0..nb {
                    let col: Vec<f64> = (0..n_ev).map(|i| trials[i * nb + b]).collect();
                    out.curve_sem[c * nb + b] = mean_sd(&col).1 / (n_ev as f64).sqrt();
                }
            }
            let w = signed_rank(&stat.trial_differences(c), tail);
            out.wilcoxon_p[c] = w.p;
            out.wilcoxon_n[c] = w.n;
        }
        let response_null = r.null_of(0, STAT_RESPONSE).unwrap_or(&[]);
        let (m, s) = mean_sd(response_null);
        out.response_null_mean[c] = m;
        out.response_null_sd[c] = s;
        // Keep only the response's null for the correction across cells.
        parts.push(ShuffleRun {
            cells: c..c + 1,
            surrogates: r.surrogates.clone(),
            n_stats: 1,
            observed: vec![r.observed[STAT_RESPONSE]],
            counts: vec![r.counts[STAT_RESPONSE]],
            null: Some(response_null.to_vec()),
        });
    }
    let all = ShuffleRun::concat_cells(parts).map_err(|e| PethError::Input(e.to_string()))?;
    out.response = all.observed_of(STAT_RESPONSE);
    out.response_p = all.p_values(STAT_RESPONSE, tail);
    out.response_p_adj = correct(params.inference.correction, &out.response_p, &all, tail);
    out.responsive = out.response_p_adj.iter().map(|&q| q < alpha).collect();
    Ok(out)
}

#[cfg(test)]
mod tests;
