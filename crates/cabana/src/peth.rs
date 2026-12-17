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
//! The event window is `[−round(pre_s · fs), round(post_s · fs))`; the edge,
//! overlap and smallest-shift rules use it. The curve holds the whole bins of
//! `bin_frames = max(1, round(bin_s · fs))` frames that fit in the window on
//! each side of the event frame, so a bin starts at the event frame and the
//! bin width never changes which events are kept or the response test.
//! Baseline and response windows are half-open frame ranges inside the event
//! window.
//!
//! **Response.** A cell's per-event difference is its mean activity in the
//! response window minus its mean in the baseline window, so slow changes of
//! the activity cancel. The reported `response` is their mean over events,
//! in activity units. The tested statistic is that mean over its standard
//! error across events (`response_t`): the studentised form keeps the shift
//! null calibrated when events coincide with stretches of higher activity or
//! variance (a slow drift that also drives the events), where the plain mean
//! difference is not. Negative samples (ΔF/F, calcium noise) are used as
//! they are: an inhibited cell's dip is part of the signal. See
//! `tools/cabana-eval/results/2026-12-01-peth.md`.
//!
//! **Null.** The circular-shift plan of [`crate::nullplan`] rolls the
//! activity against the fixed events, keyed by the analysis id. The tested
//! statistic, the curve and its studentised form are statistics of one
//! [`ShiftStatistic`], evaluated by the same gather for the observed
//! alignment and every surrogate, so the curve's null band comes from the
//! same plan as the test. The tail follows [`Direction`]. p-values are
//! corrected across the cells of the event set.
//!
//! **Band and latency.** The pointwise band holds, per bin, the `α/2` and
//! `1 − α/2` quantiles of the null curve; it is descriptive. The latency uses
//! a simultaneous band: each bin's curve over its standard error across
//! events (studentised per bin), the largest excursion over the bins at or
//! after the event in the tested direction for every surrogate, and the
//! threshold `q`, the `⌈(1 − α)(n + 1)⌉`-th smallest of those maxima. The
//! curve leaves the band `±q · curve_sem` somewhere after the event with
//! probability at most `α` under the null. The latency is the start time of
//! the first bin at or after the event beyond `q`, staying beyond it with the
//! same sign for at least `latency_hold_s` (whole bins, at least one).
//!
//! **How far to trust the p-values of short sessions.** The circular-shift
//! test leaves out shifts within `null.min_shift_s` of the observed
//! alignment, which makes the raw p-value run low in short sessions; the
//! mechanism is in `tools/cabana-eval/results/2026-12-01-shift-null-bursts.md`
//! and the p-value that corrects for it, measured and not adopted, in
//! `2026-12-01-calibrated-p.md`. The PETH evaluation
//! (`2026-12-01-peth.md`, section 4) measured the raw response test on
//! unresponsive cells at 5, 10 and 20 minutes and found its false-positive
//! rate at or below α in each; it did not measure the corrected call on
//! sessions whose cells are all untuned. Benjamini-Hochberg discoveries in
//! such short sessions are unreliable, calcium more than events (the
//! shift note, measured for the auROC), so the workspace warns below
//! `inference.short_session_s`.
//!
//! **Strictly periodic events and a gapped baseline.** [`PethResult`] carries
//! two warnings the workspace shows: `period_s` (events on an exact grid
//! put the shifts near multiples of the period on the response, and the
//! corrected call loses power) and `baseline_gap_s` (a baseline apart from
//! the response sees a fast drift as a response).
//!
//! The Wilcoxon signed-rank test of the per-event differences is not part of
//! the analysis: it assumes differences symmetric about zero, which calcium
//! transients (fast rise, slow decay) and baseline and response windows of
//! different lengths break, and the evaluation measured it above `α` there.
//! The per-event differences are in the result (`trial_diffs`).

use std::fmt;

use crate::nullplan::timescale::{min_shift, neural_time};
use crate::nullplan::{circular_shift_plan, CircularSpec, PlanError};
use crate::params::peth::{Direction, Overlap, Peth};
use crate::params::{CabanaParams, Correction};
use crate::preprocess::frame_rate_hz;
use crate::rng::{stream, StreamKind};
use crate::shuffle::{
    run, Cancelled, Control, PlanSlice, Progress, RunOptions, ShiftStatistic, ShuffleRun,
};
use crate::stats::Tail;

/// The analysis id that keys the PETH null plan. Every event set of a session
/// shares the plan (the same shifts), so onsets and offsets of one epoch set
/// are tested against the same surrogates. Persisted through plans and run
/// records: never change it.
pub const PETH_ANALYSIS_ID: u32 = 3;

/// Index of the response (mean difference) among the statistics of
/// [`PethStatistic`].
pub const STAT_RESPONSE: usize = 0;
/// Index of the studentised response: the mean of the per-event differences
/// over their standard error (`sd / √n_events`); 0 when every difference is
/// 0, and `±f64::MAX` when they are equal and not 0, both up to the rounding
/// of the window means (see `studentised`).
pub const STAT_STUDENT: usize = 1;
/// Index of curve bin 0: bin `b` is statistic `STAT_CURVE + b`, and its
/// studentised value (the bin's mean over its standard error across events)
/// is statistic `STAT_CURVE + n_bins + b`.
pub const STAT_CURVE: usize = 2;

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

/// The event times found in epochs or label runs, and how many gave none.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FoundEvents {
    /// Event times, s.
    pub times_s: Vec<f64>,
    /// Epochs or runs shorter than `min_epoch_s`.
    pub n_short: u32,
    /// Epochs or runs that start less than `min_gap_s` after the previous one
    /// of the same behaviour ended (and are long enough).
    pub n_close: u32,
}

/// Rounding allowance of the duration and gap comparisons, s (the CaBaNA
/// framework's).
const TIME_TOL_S: f64 = 1e-9;

impl FoundEvents {
    /// Keeps the edge `t` of an epoch lasting `dur` s that starts `gap` s after
    /// the previous one ended (`None` for the first), or counts why not. The
    /// two rules are the CaBaNA framework's (`event_onsets`): a bout counts
    /// when it lasts at least `min_epoch_s` and starts at least `min_gap_s`
    /// after the previous bout ended, kept or not.
    fn offer(&mut self, t: f64, dur: f64, gap: Option<f64>, min_epoch_s: f64, min_gap_s: f64) {
        if dur < min_epoch_s - TIME_TOL_S {
            self.n_short += 1;
        } else if min_gap_s > 0.0 && gap.is_some_and(|g| g < min_gap_s - TIME_TOL_S) {
            self.n_close += 1;
        } else {
            self.times_s.push(t);
        }
    }
}

/// Event times of epochs `[start, stop)` (s), in any order: their starts or
/// stops. An epoch gives no event when it is shorter than `min_epoch_s` or
/// starts less than `min_gap_s` after an earlier epoch ended (overlapping
/// epochs too); [`FoundEvents`] counts both. Events come in start order.
pub fn epoch_events(
    starts_s: &[f64],
    stops_s: &[f64],
    edge: Edge,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> Result<FoundEvents, PethError> {
    if starts_s.len() != stops_s.len() {
        return Err(PethError::Input(
            "epochs need one stop per start".to_string(),
        ));
    }
    for (&a, &b) in starts_s.iter().zip(stops_s) {
        if !(a.is_finite() && b.is_finite() && b >= a) {
            return Err(PethError::Input(format!(
                "the epoch [{a}, {b}) s does not end after it starts"
            )));
        }
    }
    let mut order: Vec<usize> = (0..starts_s.len()).collect();
    order.sort_by(|&i, &j| starts_s[i].total_cmp(&starts_s[j]));
    let mut out = FoundEvents::default();
    let mut last_end: Option<f64> = None;
    for i in order {
        let (a, b) = (starts_s[i], stops_s[i]);
        let t = match edge {
            Edge::Onset => a,
            Edge::Offset => b,
        };
        out.offer(t, b - a, last_end.map(|e| a - e), min_epoch_s, min_gap_s);
        last_end = Some(last_end.map_or(b, |e| e.max(b)));
    }
    Ok(out)
}

/// Event times (s) of the runs of a per-frame label (`1` = on): the time of
/// a run's first frame (onset) or of the first frame after it (offset).
/// A run that starts at the first frame has no observed onset and one that
/// reaches the last frame has no observed offset: they give no event. A run
/// also gives none when it is shorter than `min_epoch_s` or starts less than
/// `min_gap_s` after the previous run ended (frames × median interval);
/// [`FoundEvents`] counts both.
pub fn label_events(
    on: &[u8],
    neural_t: &[f64],
    edge: Edge,
    min_epoch_s: f64,
    min_gap_s: f64,
) -> Result<FoundEvents, PethError> {
    if on.len() != neural_t.len() {
        return Err(PethError::Input(
            "the label needs one value per neural frame".to_string(),
        ));
    }
    let fs = frame_rate_hz(neural_t).map_err(|e| PethError::Input(e.to_string()))?;
    let n = on.len();
    let mut out = FoundEvents::default();
    let mut last_end: Option<usize> = None;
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
        let gap = last_end.map(|e| (start - e) as f64 / fs);
        last_end = Some(t);
        let (observed, at) = match edge {
            Edge::Onset => (start > 0, start),
            Edge::Offset => (t < n, t),
        };
        if observed {
            let dur = (t - start) as f64 / fs;
            out.offer(neural_t[at], dur, gap, min_epoch_s, min_gap_s);
        }
    }
    Ok(out)
}

/// The windows of the analysis in frame offsets from the event frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
    /// Frames of the event window before the event frame.
    pub pre_frames: u32,
    /// Frames of the event window from the event frame on.
    pub post_frames: u32,
    /// Frames per curve bin.
    pub bin_frames: u32,
    /// Curve bins before the event (whole bins inside the event window).
    pub n_pre_bins: u32,
    /// Curve bins at and after the event (whole bins inside the event window).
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
        let (pre, post) = (frames(p.pre_s), frames(p.post_s));
        if pre + post > 1e7 {
            return Err(PethError::Params(format!(
                "peth: the time-marker window of {} + {} s at {fs} Hz is too long",
                p.pre_s, p.post_s
            )));
        }
        let bin_frames = frames(p.bin_s).max(1.0);
        let n_pre_bins = (pre / bin_frames).floor();
        let n_post_bins = (post / bin_frames).floor();
        if n_pre_bins + n_post_bins < 1.0 {
            return Err(PethError::Params(format!(
                "peth: no curve bin of {} s fits in the time-marker window at {fs} Hz",
                p.bin_s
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
            pre_frames: pre as u32,
            post_frames: post as u32,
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

    /// First frame offset of the event window (`≤ 0`).
    pub fn start(&self) -> i32 {
        -(self.pre_frames as i32)
    }

    /// Frames in the event window.
    pub fn len(&self) -> usize {
        (self.pre_frames + self.post_frames) as usize
    }

    /// Whether the event window is empty (never, for a checked geometry).
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Frame offset of the start of curve bin `b`.
    pub fn bin_start(&self, b: usize) -> i32 {
        (b as i32 - self.n_pre_bins as i32) * self.bin_frames as i32
    }

    /// Start time of each bin relative to the event, s.
    pub fn bin_times_s(&self, fs: f64) -> Vec<f64> {
        (0..self.n_bins())
            .map(|b| f64::from(self.bin_start(b)) / fs)
            .collect()
    }

    /// The window positions of the curve bins: `[first, end)` indices into a
    /// gathered event window.
    fn curve_span(&self) -> (usize, usize) {
        let first = (self.bin_start(0) - self.start()) as usize;
        (first, first + self.n_bins() * self.bin_frames as usize)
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

/// The events a run of [`analyze`] would analyse, before any statistic.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventPlan {
    /// Frames of the events inside the recording, ascending.
    pub aligned: Vec<u32>,
    /// Frames of the events kept after the edge and overlap rules, ascending.
    pub kept: Vec<u32>,
    /// Dropped: outside the recording ([`AlignedEvents::n_outside`]).
    pub n_outside: u32,
    /// Dropped: the window does not fit inside the session ([`Selection::n_edge`]).
    pub n_edge: u32,
    /// Dropped: the window overlaps the last kept one ([`Selection::n_overlap`]).
    pub n_overlap: u32,
    /// Enough events kept to test: `peth.min_events`, and at least two.
    pub enough_events: bool,
}

/// The events [`analyze`] keeps of `events_s` (s, neural clock) on frames
/// `neural_t` with the `peth` settings `p`: [`align_events`], then
/// [`select_events`], the steps and order of the analysis.
pub fn plan_events(events_s: &[f64], neural_t: &[f64], p: &Peth) -> Result<EventPlan, PethError> {
    let fs = frame_rate_hz(neural_t).map_err(|e| PethError::Input(e.to_string()))?;
    let geom = Geometry::new(p, fs)?;
    let aligned = align_events(events_s, neural_t)?;
    let sel = select_events(&aligned.frames, neural_t.len(), &geom, p.overlap);
    let n = sel.frames.len();
    Ok(EventPlan {
        enough_events: n >= p.min_events as usize && n >= 2,
        aligned: aligned.frames,
        kept: sel.frames,
        n_outside: aligned.n_outside,
        n_edge: sel.n_edge,
        n_overlap: sel.n_overlap,
    })
}

/// The fewest events whose spacing [`period_s`] calls periodic.
pub const PERIODIC_MIN_EVENTS: usize = 3;

/// The period (s) of ascending event `frames` at `fs` Hz when they are
/// strictly periodic, else `NaN`: at least [`PERIODIC_MIN_EVENTS`] events
/// and consecutive intervals whose maximum and minimum differ by at most one
/// frame. The period is the mean interval over `fs`. Uses field operations
/// only, so it is the same on every target.
pub fn period_s(frames: &[u32], fs: f64) -> f64 {
    if frames.len() < PERIODIC_MIN_EVENTS {
        return f64::NAN;
    }
    let (mut lo, mut hi) = (u32::MAX, 0u32);
    for w in frames.windows(2) {
        let d = w[1] - w[0];
        lo = lo.min(d);
        hi = hi.max(d);
    }
    if hi - lo > 1 {
        return f64::NAN;
    }
    let span = f64::from(frames[frames.len() - 1] - frames[0]);
    span / (frames.len() - 1) as f64 / fs
}

/// The PETH statistics of a set of cells around fixed events, ready to
/// evaluate under any shift: the response ([`STAT_RESPONSE`]), its
/// studentised form ([`STAT_STUDENT`]), and per curve bin the mean over events
/// of the bin's mean activity minus the event's baseline mean and its
/// studentised form ([`STAT_CURVE`]).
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
    /// Per-event bin values, events × bins.
    bins: Vec<f64>,
    column: Vec<f64>,
    diffs: Vec<f64>,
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
                "a time marker's window lies outside the session".to_string(),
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
            let (a, z) = self.geom.curve_span();
            for (b, chunk) in w[a..z].chunks_exact(bf).enumerate() {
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

/// A bound on the rounding error of a difference of two window means, for a
/// window of `len` frames whose values are at most `scale` in magnitude:
/// each left-to-right sum of at most `len` values errs by at most
/// `len · ε · scale` after its division, and the bound doubles that for the
/// two means.
fn rounding_bound(len: usize, scale: f64) -> f64 {
    2.0 * len as f64 * f64::EPSILON * scale
}

/// `mean / (sd / √n)` of `d` (sample standard deviation). A spread `sd` at
/// or below `tol` (the rounding of the values of `d`) counts as no spread:
/// the value is then 0 when `|mean| ≤ tol` and `±f64::MAX` otherwise, so it
/// is finite, still ranks beyond every spread-out null value, and does not
/// depend on how the rounding of equal values fell (an offset added to the
/// activity changes no value). `NaN` for fewer than two values.
fn studentised(d: &[f64], mean: f64, tol: f64) -> f64 {
    let n = d.len();
    if n < 2 {
        return f64::NAN;
    }
    let mut ss = 0.0;
    for &x in d {
        ss += (x - mean) * (x - mean);
    }
    let sd = (ss / (n - 1) as f64).sqrt();
    if sd > tol {
        mean / (sd / (n as f64).sqrt())
    } else if mean.abs() <= tol {
        0.0
    } else {
        f64::MAX.copysign(mean)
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
        STAT_CURVE + 2 * self.geom.n_bins()
    }

    fn scratch(&self) -> PethScratch {
        let (nb, ne) = (self.geom.n_bins(), self.events.len());
        PethScratch {
            window: vec![0.0; self.geom.len()],
            bins: vec![0.0; ne * nb],
            column: vec![0.0; ne],
            diffs: vec![0.0; ne],
        }
    }

    fn eval(&self, cell: usize, shift: u32, s: &mut PethScratch, out: &mut [f64]) {
        if !self.finite[cell] || self.events.is_empty() {
            out.fill(f64::NAN);
            return;
        }
        let nb = self.geom.n_bins();
        let bf = self.geom.bin_frames as usize;
        let (a, z) = self.geom.curve_span();
        let mut scale = 0.0f64;
        for (i, &e) in self.events.iter().enumerate() {
            self.gather(cell, e, shift, &mut s.window);
            scale = s.window.iter().fold(scale, |m, v| m.max(v.abs()));
            let (base, resp) = self.window_means(&s.window);
            s.diffs[i] = resp - base;
            let row = &mut s.bins[i * nb..(i + 1) * nb];
            for (v, chunk) in row.iter_mut().zip(s.window[a..z].chunks_exact(bf)) {
                *v = sum(chunk) / bf as f64 - base;
            }
        }
        let n_ev = self.events.len() as f64;
        let tol = rounding_bound(self.geom.len(), scale);
        let mean = sum(&s.diffs) / n_ev;
        out[STAT_RESPONSE] = mean;
        out[STAT_STUDENT] = studentised(&s.diffs, mean, tol);
        for b in 0..nb {
            for (i, v) in s.column.iter_mut().enumerate() {
                *v = s.bins[i * nb + b];
            }
            let m = sum(&s.column) / n_ev;
            out[STAT_CURVE + b] = m;
            out[STAT_CURVE + nb + b] = studentised(&s.column, m, tol);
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

/// The PETH results of one event set. Per-cell arrays have one value per
/// cell; curve arrays are cells × bins, cell-major.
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
    /// Dropped: the event window does not fit inside the session.
    pub n_edge: u32,
    /// Dropped: the window overlaps the previous kept event's.
    pub n_overlap: u32,
    /// Frames of the events analysed, ascending.
    pub event_frames: Vec<u32>,
    /// The period of the analysed events, s, when they are strictly
    /// periodic: at least [`PERIODIC_MIN_EVENTS`] kept events whose
    /// consecutive intervals differ by at most one frame (events sit on
    /// frames, so an exact TTL train differs by at most the rounding); the
    /// period is the mean interval divided by the frame rate. `NaN`
    /// otherwise, and when too few events were kept to analyse. A shift near
    /// a multiple of the period realigns events with responses, so the
    /// shift null of an exactly periodic train loses power: the workspace
    /// warns, the analysis runs. See
    /// `tools/cabana-eval/results/2026-12-01-peth.md`.
    pub period_s: f64,
    /// Seconds between the end of the baseline window and the start of the
    /// response window when the baseline ends first; 0 when the windows are
    /// adjacent or overlap ([`Peth::baseline_gap_s`]). A baseline separated
    /// from the response by a gap is above `α` under fast drift. See
    /// `tools/cabana-eval/results/2026-12-01-peth.md`.
    pub baseline_gap_s: f64,
    /// Whether at least `min_events` events were kept. Without them every
    /// per-cell value is `NaN` and no plan is run.
    pub enough_events: bool,
    /// Smallest shift of the null plan, frames.
    pub min_shift_frames: u32,
    /// Smallest shift of the null plan, s, as the rule chose it.
    pub min_shift_s: f64,
    /// How the smallest shift was set.
    pub min_shift_note: String,
    /// Shuffles run.
    pub n_shuffles: u32,
    /// Hash of the null plan (`nullplan::plan_hash`); 0 when none was run.
    pub plan_hash: u64,
    /// Response per cell, activity units: the mean over events of
    /// (response-window mean − baseline-window mean).
    pub response: Vec<f64>,
    /// The response over its standard error across events per cell
    /// ([`STAT_STUDENT`]): the tested statistic unless `peth.statistic` is
    /// `difference`, which tests `response`.
    pub response_t: Vec<f64>,
    /// Its p-value per cell (tail from the direction).
    pub response_p: Vec<f64>,
    /// Its p-value corrected across the cells.
    pub response_p_adj: Vec<f64>,
    /// Whether the corrected p-value is below the significance level.
    pub responsive: Vec<bool>,
    /// Mean of the response's null values per cell, activity units.
    pub response_null_mean: Vec<f64>,
    /// Standard deviation of the response's null values per cell.
    pub response_null_sd: Vec<f64>,
    /// Modulation index per cell ([`modulation_index`]): the relative response size to
    /// compare between groups. `NaN` on negative neural signal.
    pub modulation_index: Vec<f64>,
    /// Per-event differences (response-window mean − baseline-window mean),
    /// cells × events, in event order.
    pub trial_diffs: Vec<f64>,
    /// The curve: mean over events of each bin's mean activity minus the
    /// event's baseline mean.
    pub curve: Vec<f64>,
    /// Standard error of the curve over events.
    pub curve_sem: Vec<f64>,
    /// Mean of the null curve.
    pub null_mean: Vec<f64>,
    /// Pointwise null band: the `α/2` quantile of the null curve per bin.
    /// Descriptive: no test reads it.
    pub band_lo: Vec<f64>,
    /// Pointwise null band: the `1 − α/2` quantile.
    pub band_hi: Vec<f64>,
    /// The simultaneous threshold `q` per cell, in standard errors: the
    /// curve lies outside the simultaneous band `±q · curve_sem` in a bin
    /// at or after the event with probability at most `α` under the null.
    /// `+inf` when the shuffles are too few for the level.
    pub sim_threshold: Vec<f64>,
    /// Response latency per cell, s from the event; `NaN` when the curve
    /// never leaves the simultaneous band for the hold time.
    pub latency_s: Vec<f64>,
    /// Sign of the excursion that set the latency: 1 above, −1 below, 0 none.
    pub latency_sign: Vec<i8>,
}

/// Per-bin null summaries and the latency of one cell ([`band`]).
#[derive(Clone, Debug, PartialEq)]
pub struct BandSummary {
    /// Null mean of the curve per bin.
    pub mean: Vec<f64>,
    /// Pointwise band per bin: the α/2 and 1 − α/2 quantiles of the null curve.
    pub lo: Vec<f64>,
    /// See `lo`.
    pub hi: Vec<f64>,
    /// Simultaneous threshold on the studentised curve (`inf` with too few
    /// surrogates).
    pub q: f64,
    /// Latency, s; `NaN` for none.
    pub latency_s: f64,
    /// Sign of the excursion that set the latency: 1 above, −1 below, 0 none.
    pub sign: i8,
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

/// The excursion of a studentised value `t` that counts for `direction`.
fn score(t: f64, direction: Direction) -> f64 {
    match direction {
        Direction::Two => t.abs(),
        Direction::Excited => t,
        Direction::Inhibited => -t,
    }
}

/// The bands and latency of one cell. `curve_t` holds the studentised curve
/// per bin; `null_curve[b]` and `null_t[b]` the surrogate values of bin `b`.
pub fn band(
    curve_t: &[f64],
    null_curve: &[&[f64]],
    null_t: &[&[f64]],
    geom: &Geometry,
    fs: f64,
    p: &Peth,
    alpha: f64,
) -> BandSummary {
    let nb = curve_t.len();
    let mut mean = vec![f64::NAN; nb];
    let mut lo = vec![f64::NAN; nb];
    let mut hi = vec![f64::NAN; nb];
    for b in 0..nb {
        mean[b] = mean_sd(null_curve[b]).0;
        let mut sorted: Vec<f64> = null_curve[b]
            .iter()
            .copied()
            .filter(|x| x.is_finite())
            .collect();
        sorted.sort_by(f64::total_cmp);
        lo[b] = calab_numerics::quantile::quantile_sorted(&sorted, alpha / 2.0);
        hi[b] = calab_numerics::quantile::quantile_sorted(&sorted, 1.0 - alpha / 2.0);
    }
    // Max-T over the bins at and after the event: each surrogate's largest
    // excursion; a surrogate with a non-finite bin counts nothing.
    let post = geom.n_pre_bins as usize;
    let n_sur = null_t.first().map_or(0, |v| v.len());
    let mut maxima: Vec<f64> = (0..n_sur)
        .filter_map(|s| {
            let mut m = f64::NEG_INFINITY;
            for t in null_t[post..].iter().map(|v| v[s]) {
                if !t.is_finite() {
                    return None;
                }
                m = m.max(score(t, p.direction));
            }
            Some(m)
        })
        .collect();
    maxima.sort_by(f64::total_cmp);
    let k = ((1.0 - alpha) * (maxima.len() as f64 + 1.0)).ceil() as usize;
    let q = if k == 0 || k > maxima.len() {
        f64::INFINITY
    } else {
        maxima[k - 1]
    };
    let bin_s = f64::from(geom.bin_frames) / fs;
    let hold = ((p.latency_hold_s / bin_s) - 1e-9).ceil().max(1.0) as usize;
    let signs: Vec<i8> = curve_t
        .iter()
        .map(|&t| {
            if t.is_finite() && score(t, p.direction) > q {
                if t > 0.0 {
                    1
                } else {
                    -1
                }
            } else {
                0
            }
        })
        .collect();
    let mut latency_s = f64::NAN;
    let mut sign = 0i8;
    for b in post..nb {
        let sg = signs[b];
        if sg != 0 && b + hold <= nb && signs[b..b + hold].iter().all(|&x| x == sg) {
            latency_s = f64::from(geom.bin_start(b)) / fs;
            sign = sg;
            break;
        }
    }
    BandSummary {
        mean,
        lo,
        hi,
        q,
        latency_s,
        sign,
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
    params.inference.check().map_err(PethError::Params)?;
    let alpha = params.inference.alpha;
    if !(alpha > 0.0 && alpha < 1.0) {
        return Err(PethError::Params(
            "inference.alpha: must lie in (0, 1)".to_string(),
        ));
    }
    if p.correction == Correction::MaxStat {
        return Err(PethError::Params(
            "peth.correction: the max-statistic corrects across behaviors, and a PETH run \
             tests one"
                .into(),
        ));
    }
    // The autocorrelation rule reads the neural signal of every cell over the
    // whole session; the events are onsets, with no behavior series. The
    // CaBaNA framework's PETH has no shift test, so this follows its rule for
    // the other analyses. The shift is then raised to the time-marker window.
    let all = vec![true; n];
    let mut shift = min_shift(
        &params.null,
        fs,
        n as f64 / fs,
        || neural_time(input.activity, input.n_cells, &all, fs),
        || None,
    );
    shift.frames = shift.frames.max(1);
    if shift.auto.is_some() && (shift.frames as usize) < geom.len() {
        shift.frames = geom.len() as u32;
        shift.s = geom.len() as f64 / fs;
        shift.note = format!(
            "{}; raised to the time-marker window, {:.3} s",
            shift.note, shift.s
        );
    }
    let min_shift_frames = shift.frames;
    if (min_shift_frames as usize) < geom.len() {
        return Err(PethError::Params(format!(
            "null.min_shift_s ({} s) must be at least the event window ({} frames, {:.3} s): \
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
    let n_ev = sel.frames.len();
    let enough = n_ev >= p.min_events as usize && n_ev >= 2;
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
        period_s: if enough {
            period_s(&sel.frames, fs)
        } else {
            f64::NAN
        },
        baseline_gap_s: p.baseline_gap_s(),
        enough_events: enough,
        min_shift_frames,
        min_shift_s: shift.s,
        min_shift_note: shift.note,
        n_shuffles: params.null.n_shuffles,
        plan_hash: 0,
        response: nan(n_cells),
        response_t: nan(n_cells),
        response_p: nan(n_cells),
        response_p_adj: nan(n_cells),
        responsive: vec![false; n_cells],
        response_null_mean: nan(n_cells),
        response_null_sd: nan(n_cells),
        modulation_index: nan(n_cells),
        trial_diffs: nan(n_cells * n_ev),
        curve: nan(n_cells * nb),
        curve_sem: nan(n_cells * nb),
        null_mean: nan(n_cells * nb),
        band_lo: nan(n_cells * nb),
        band_hi: nan(n_cells * nb),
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
    let tested = match p.statistic {
        crate::params::peth::PethStatistic::Studentized => STAT_STUDENT,
        crate::params::peth::PethStatistic::Difference => STAT_RESPONSE,
    };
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
        let null = |k: usize| r.null_of(0, k).unwrap_or(&[]);
        let curve = &r.observed[STAT_CURVE..STAT_CURVE + nb];
        let curve_t = &r.observed[STAT_CURVE + nb..];
        let null_curve: Vec<&[f64]> = (0..nb).map(|b| null(STAT_CURVE + b)).collect();
        let null_t: Vec<&[f64]> = (0..nb).map(|b| null(STAT_CURVE + nb + b)).collect();
        let bs = band(curve_t, &null_curve, &null_t, &geom, fs, p, alpha);
        let row = c * nb..(c + 1) * nb;
        out.curve[row.clone()].copy_from_slice(curve);
        out.null_mean[row.clone()].copy_from_slice(&bs.mean);
        out.band_lo[row.clone()].copy_from_slice(&bs.lo);
        out.band_hi[row].copy_from_slice(&bs.hi);
        out.sim_threshold[c] = bs.q;
        if stat.finite[c] {
            out.latency_s[c] = bs.latency_s;
            out.latency_sign[c] = bs.sign;
            let trials = stat.trial_curves(c);
            for b in 0..nb {
                let col: Vec<f64> = (0..n_ev).map(|i| trials[i * nb + b]).collect();
                out.curve_sem[c * nb + b] = mean_sd(&col).1 / (n_ev as f64).sqrt();
            }
            out.trial_diffs[c * n_ev..(c + 1) * n_ev].copy_from_slice(&stat.trial_differences(c));
            out.modulation_index[c] = stat.modulation_index(c);
        }
        let (m, s) = mean_sd(null(STAT_RESPONSE));
        out.response_null_mean[c] = m;
        out.response_null_sd[c] = s;
        out.response[c] = r.observed[STAT_RESPONSE];
        out.response_t[c] = r.observed[STAT_STUDENT];
        // The tested statistic's counts, for the p-value of each cell.
        parts.push(ShuffleRun {
            cells: c..c + 1,
            surrogates: r.surrogates.clone(),
            n_stats: 1,
            observed: vec![r.observed[tested]],
            counts: vec![r.counts[tested]],
            moments: vec![r.moments[tested]],
            null: None,
        });
    }
    let all = ShuffleRun::concat_cells(parts).map_err(|e| PethError::Input(e.to_string()))?;
    out.response_p = all.p_values(0, tail);
    out.response_p_adj = p.correction.across_cells(&out.response_p);
    out.responsive = out.response_p_adj.iter().map(|&q| q < alpha).collect();
    Ok(out)
}

mod modulation;
pub use modulation::modulation_index;

#[cfg(test)]
mod tests;
