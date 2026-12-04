//! Event-mass binarization of the native-rate relaxed solution: the spike
//! counts per frame the InDeCa pipeline reports.
//!
//! Everything here runs at the recorded frame rate; nothing is upsampled.
//! The relaxed solve (`native_solve`) gives each frame `j` a mass `x_j` (in
//! units of the solve's prescale), boxed to `[0, cap]` spikes' worth with
//! `cap = max(1, round(max_firing_rate / fs))`, the most spikes a frame can
//! hold. This module turns the masses into integer spike counts per frame
//! (0..=cap).
//!
//! # Events and counts
//!
//! The interior frames (the edge zone of `2 tau_decay` at each end is
//! excluded) are cut into **events**: maximal runs of positive mass. A run
//! is not split at local minima, so a long burst is one event whatever the
//! noise does to its profile. A spike size `a` turns each event's mass `m_e`
//! into `n_e(a) = round(m_e / a)` spikes.
//!
//! # Placement
//!
//! The `n` spikes of an event go where its cumulative mass crosses
//! `(i - 1/2) / n`, `i = 1..=n` (the quantiles of the mass profile, so a
//! burst keeps its shape and extent); a single spike goes to the centroid
//! frame. A frame holds an integer count up to `cap`; a spike whose frame is
//! full moves to the nearest frame of the event's span with room. If the
//! whole span is full, the spike cannot be placed and is recorded in
//! [`EventMassDiag::dropped_spikes`] (the count never exceeds what the span
//! can hold).
//!
//! # The size search and the pick
//!
//! `a` is swept over [`THRESHOLD_GRID_LEVELS`] levels on `[frame_max / cap,
//! a_max]`, with `frame_max` the largest single-frame interior mass and
//! `a_max` the largest event mass (above it every event vanishes). The
//! floor `frame_max / cap` is the densest allowed train: at that size the
//! busiest frame holds exactly `cap` spikes, so no frame is asked for more
//! than it can hold. Each candidate train is scored exactly through the
//! trace's own preprocessing chain ([`Scorer`]), with the amplitude and
//! offset fit freely, and compared with `E_relaxed`, the score of the
//! continuous relaxed solution `x` itself through the same scorer: how much
//! error does quantizing the relaxed solution into whole spikes of size `a`
//! cost?
//!
//! The pick is the **largest** `a` whose cost `E_q(a) - E_relaxed` is at most
//! one standard error of the noise energy ([`NoiseModel::std_error`] over the
//! interior): the sparsest quantization the data cannot tell from the
//! relaxed fit. If none qualifies (the relaxed fit is out of reach of every
//! whole-spike train, which is the usual case once the cap binds), the pick
//! is the size on the grid that fits the data best, `argmin E_q(a)`;
//! without a noise model it is the floor. There is
//! no penalty on the spike count: sparsity comes from the quantization (a
//! size a, an integer count) and from the fit ceiling alone.
//!
//! The relaxed solution these masses come from is the exact optimum of the
//! relaxed problem (interior point; `ipm`), so the floor `frame_max / cap`
//! is a property of the data and not of where an iteration happened to stop.
//!
//! # Diagnostics
//!
//! [`EventMassDiag`] reports, per cell and without acting on them:
//! `cap_limited` (the pick ended at the floor, so the cap set the spike
//! size), `no_size_fit` (no size passed the one-SE test, so the best-fitting
//! size was used), `peak_outlier_ratio`
//! (one frame dominating the floor) and `dropped_spikes` (spikes that could
//! not be placed).
use crate::banded::BandedAR2;
use crate::chain::Scorer;
use crate::threshold::{interior_pve, threshold_grid, NoiseModel};

/// The size-pick rule in effect. Production always uses [`DEFAULT_MODE`]; the
/// evaluation harnesses (`eval_exact_vs_fista`) switch it to compare the
/// alternatives:
///
/// | mode | spike-size floor | when no size is within one SE |
/// |---|---|---|
/// | 0 | busiest frame / cap | the floor |
/// | 1 | event span | the floor |
/// | 2 | event span | the best-fitting size |
/// | 3 | busiest frame / cap | the best-fitting size (default) |
/// | 4 | busiest frame / cap | (one-SE rule against the best-fitting size) |
/// | 5 | event span | (one-SE rule against the best-fitting size) |
///
/// The event-span floor is `max_e m_e / (cap * len_e)`: the smallest size at
/// which every event fits its own span at `cap` spikes per frame.
///
/// Open question: the busiest-frame floor ties a cell's scale to one extreme
/// frame of the relaxed solution (artifact-sensitive; the exact solve is
/// peakier than early-stopped FISTA, which costs bursting slow-indicator
/// cells F1). The event-span floor fixes bursts but loses on fast
/// indicators. A better floor is worth investigating later.
pub(crate) const DEFAULT_MODE: u8 = 3;

#[cfg(test)]
thread_local! {
    /// Per-thread override of the pick rule (255 = use [`GLOBAL_MODE`]).
    pub(crate) static FLOOR_MODE: std::cell::Cell<u8> = const { std::cell::Cell::new(255) };
}
/// Process-wide pick rule for tests that solve on worker threads.
#[cfg(test)]
pub(crate) static GLOBAL_MODE: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(DEFAULT_MODE);

fn mode() -> u8 {
    #[cfg(test)]
    {
        let local = FLOOR_MODE.with(|m| m.get());
        if local != 255 {
            return local;
        }
        GLOBAL_MODE.load(std::sync::atomic::Ordering::Relaxed)
    }
    #[cfg(not(test))]
    DEFAULT_MODE
}

/// One event of the relaxed solution.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Event {
    /// Mass (units of the solve's prescale; `mass / a` is a spike count).
    pub mass: f64,
    /// Mass-weighted centre, in frames.
    pub centre: f64,
    /// Frames `[start, end)` the event spans.
    pub start: usize,
    pub end: usize,
    /// Largest single-frame mass inside the event.
    pub peak: f64,
}

/// Per-cell diagnostics of the binarization. None of them changes the result.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct EventMassDiag {
    /// Chain-scored error of the continuous relaxed solution (0 without a
    /// noise model, where it is not computed).
    pub e_relaxed: f64,
    /// One standard error of the noise energy over the interior (0 without a
    /// noise model).
    pub std_error: f64,
    /// Chain-scored error of the picked train.
    pub e_pick: f64,
    /// Picked spike size, the floor and the largest event mass (units of the
    /// solve's prescale).
    pub a_pick: f64,
    pub a_floor: f64,
    pub a_max: f64,
    /// Spikes placed at the pick.
    pub count_pick: f64,
    /// The pick ended at the floor size `frame_max / cap` (the densest train
    /// the cap allows): the cap, not the data, set the spike size. With no
    /// size inside one SE, the best-fitting size is picked and it ends at the
    /// floor when no coarser size fits better. Always
    /// true without a noise model, where the floor is the rule.
    pub cap_limited: bool,
    /// A noise model was available and no spike size passed the one-SE test
    /// against the relaxed solution, so the best-fitting size on the grid
    /// was taken (which is the floor when finer quantization only fits
    /// better, the usual case).
    pub no_size_fit: bool,
    /// Largest event-peak frame mass over the second largest (each event's
    /// peak being its largest single-frame mass): how much one event
    /// dominates the floor `frame_max / cap`. 1 with fewer than two events
    /// (0 with none).
    pub peak_outlier_ratio: f64,
    /// Spikes the picked size asked for that no frame of their event's span
    /// had room for.
    pub dropped_spikes: u32,
}

/// The result of [`event_mass_search`].
pub(crate) struct EventMassResult {
    /// Integer spike count per frame (`0..=cap`), native length.
    pub counts: Vec<f32>,
    pub alpha: f64,
    pub baseline: f64,
    pub pve: f64,
    /// Chain-scored error of the picked train.
    pub error: f64,
    pub diag: EventMassDiag,
}

/// Cut the frame masses `x` over the interior `[lo, hi)` into events:
/// maximal runs of positive mass.
pub(crate) fn segment(x: &[f32], lo: usize, hi: usize) -> Vec<Event> {
    let hi = hi.min(x.len());
    let mut out = Vec::new();
    let mut i = lo;
    while i < hi {
        if x[i] <= 0.0 {
            i += 1;
            continue;
        }
        let start = i;
        let mut end = i + 1;
        while end < hi && x[end] > 0.0 {
            end += 1;
        }
        let (mut mass, mut moment, mut peak) = (0.0_f64, 0.0_f64, 0.0_f64);
        for (j, &v) in x.iter().enumerate().take(end).skip(start) {
            mass += v as f64;
            moment += j as f64 * v as f64;
            peak = peak.max(v as f64);
        }
        out.push(Event {
            mass,
            centre: moment / mass,
            start,
            end,
            peak,
        });
        i = end;
    }
    out
}

/// Place `n` spikes of event `e` into `s` (an integer count per frame, each
/// at most `cap`). Spike `i` of `n` goes to the frame where the event's
/// cumulative mass reaches `(i + 1/2) / n` of its total (the centroid frame
/// for `n = 1`); a full frame sends the spike to the nearest frame of the
/// event's span with room. Returns the number placed (less than `n` only
/// when the span is full).
fn place_event(e: &Event, x: &[f32], n: usize, cap: f32, s: &mut [f32]) -> usize {
    let len = e.end - e.start;
    if n == 0 || len == 0 {
        return 0;
    }
    // cum[m] = event mass in frames [start, start + m).
    let mut cum = Vec::with_capacity(len + 1);
    cum.push(0.0_f64);
    for j in e.start..e.end {
        cum.push(cum[j - e.start] + x[j].max(0.0) as f64);
    }
    let total = cum[len];
    let mut placed = 0usize;
    for i in 0..n {
        let target = if n == 1 {
            (e.centre.round() as isize - e.start as isize).clamp(0, len as isize - 1) as usize
        } else {
            let t = (i as f64 + 0.5) / n as f64 * total;
            // First frame whose cumulative mass reaches t.
            cum.partition_point(|&c| c < t)
                .saturating_sub(1)
                .min(len - 1)
        };
        for d in 0..len {
            let below = target.checked_sub(d);
            let above = (target + d < len).then_some(target + d);
            let slot = [below, above]
                .into_iter()
                .flatten()
                .find(|&b| s[e.start + b] < cap);
            if let Some(b) = slot {
                s[e.start + b] += 1.0;
                placed += 1;
                break;
            }
        }
    }
    placed
}

/// Per-event counts `round(m_e / a)` at spike size `a`.
fn counts_at(events: &[Event], a: f64, out: &mut [usize]) {
    for (c, e) in out.iter_mut().zip(events) {
        *c = (e.mass / a).round().max(0.0) as usize;
    }
}

/// Place every event's `counts[e]` spikes into `s` (cleared first). Returns
/// the number placed.
fn place_all(events: &[Event], x: &[f32], counts: &[usize], cap: usize, s: &mut [f32]) -> usize {
    s.iter_mut().for_each(|v| *v = 0.0);
    events
        .iter()
        .zip(counts)
        .map(|(e, &c)| place_event(e, x, c, cap as f32, s))
        .sum()
}

/// The frames where `next` gains (`added`) or loses (`removed`) spikes
/// relative to `prev`: one entry per spike gained or lost.
fn diff(prev: &[f32], next: &[f32], added: &mut Vec<usize>, removed: &mut Vec<usize>) {
    added.clear();
    removed.clear();
    for (j, (&p, &q)) in prev.iter().zip(next).enumerate() {
        if q > p {
            added.extend(std::iter::repeat_n(j, (q - p).round() as usize));
        } else if q < p {
            removed.extend(std::iter::repeat_n(j, (p - q).round() as usize));
        }
    }
}

/// The relaxed solution restricted to the interior (the edge zone carries no
/// spikes in any candidate, so it carries none here).
fn relaxed_profile(x: &[f32], lo: usize, hi: usize, out: &mut [f32]) {
    out.iter_mut().for_each(|v| *v = 0.0);
    for j in lo..hi.min(x.len()) {
        out[j] = x[j].max(0.0);
    }
}

/// Run the event-mass search on one trace. `x` are the frame masses of the
/// relaxed native-rate solve; candidates are scored through `scorer` with
/// `banded` over the interior `[pad, n - pad)`. `cap` is the most spikes one
/// frame holds. `noise` (the interior's noise model) enables the one-SE
/// pick; without it the pick is the floor.
///
/// The one-segment case of [`event_mass_search_joint`].
pub(crate) fn event_mass_search(
    x: &[f32],
    scorer: &mut Scorer,
    banded: &BandedAR2,
    pad: usize,
    cap: usize,
    noise: Option<NoiseModel>,
) -> EventMassResult {
    let mut segs = [SegmentSearch {
        x,
        scorer,
        banded,
        pad,
        noise,
        unit: 1.0,
    }];
    let (mut out, _) = event_mass_search_joint(&mut segs, cap);
    out.remove(0)
}

/// One segment of a joint search ([`event_mass_search_joint`]): the inputs
/// [`event_mass_search`] takes for one trace, plus the segment's unit.
pub(crate) struct SegmentSearch<'s, 'y> {
    /// Frame masses of the segment's relaxed solve (units of its prescale).
    pub x: &'s [f32],
    pub scorer: &'s mut Scorer<'y>,
    pub banded: &'s BandedAR2,
    /// Edge zone at each end of the segment, in frames.
    pub pad: usize,
    pub noise: Option<NoiseModel>,
    /// Shared size units per unit of this segment's mass (the segment's
    /// prescale over its gain). Only ratios between segments matter; must be
    /// finite and positive.
    pub unit: f64,
}

/// The shared spike size of a joint search and how it was set.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct JointPick {
    /// The shared spike size, in shared units (a segment's mass times its
    /// `unit`). 0 when no segment has an event.
    pub size: f64,
    /// Index of the segment holding the busiest frame (the one that sets the
    /// floor). `None` when no segment has an event.
    pub busiest: Option<usize>,
    /// The pick ended at the floor: the busiest frame over all segments holds
    /// exactly `cap` spikes' worth of mass at the shared size.
    pub cap_limited: bool,
    /// Some segment had a noise model and no size passed the one-SE test on
    /// the summed error, so the best-fitting size was taken.
    pub no_size_fit: bool,
    /// The size [`event_mass_search`] picks for the busiest segment alone, in
    /// shared units (equal to `size` when only one segment has events; 0
    /// when none has). A readout: it changes no result.
    pub size_busiest_alone: f64,
}

/// What a segment's masses give before any size is chosen.
struct Scan {
    events: Vec<Event>,
    /// Largest event mass (segment units); 0 when the segment has no event.
    a_max: f64,
    /// The segment's own floor under the active rule (segment units).
    a_floor: f64,
    /// Interior frames `[lo, hi)`.
    lo: usize,
    hi: usize,
}

impl Scan {
    fn new(x: &[f32], n: usize, pad: usize, cap: usize) -> Self {
        let (lo, hi) = (pad.min(n), n.saturating_sub(pad));
        let events = if lo < hi { segment(x, lo, hi) } else { vec![] };
        let a_max = events.iter().map(|e| e.mass).fold(0.0_f64, f64::max);
        let a_floor = if a_max <= 0.0 || n == 0 {
            0.0
        } else if matches!(mode(), 1 | 2 | 5) {
            // Every event fits its own span at `cap` spikes per frame.
            events
                .iter()
                .map(|e| e.mass / (cap as f64 * (e.end - e.start) as f64))
                .fold(0.0_f64, f64::max)
        } else {
            let frame_max = x[lo..hi].iter().fold(0.0_f64, |m, &v| m.max(v as f64));
            frame_max / cap as f64
        };
        Self {
            events,
            a_max,
            a_floor,
            lo,
            hi,
        }
    }

    /// The segment has an event (and so takes part in the size choice).
    fn active(&self) -> bool {
        self.a_max > 0.0 && self.hi > self.lo
    }
}

/// The result for a segment with no event: no spikes, the trace mean as
/// the baseline.
fn empty_result(target: &[f32]) -> EventMassResult {
    let n = target.len();
    let baseline = if n == 0 {
        0.0
    } else {
        target.iter().map(|&v| v as f64).sum::<f64>() / n as f64
    };
    EventMassResult {
        counts: vec![0.0_f32; n],
        alpha: 0.0,
        baseline,
        pve: 0.0,
        error: f64::INFINITY,
        diag: EventMassDiag::default(),
    }
}

/// Chain-scored error of the train at each size `sizes[i]` (segment units,
/// ascending).
fn grid_errors(seg: &mut SegmentSearch, scan: &Scan, sizes: &[f64], cap: usize) -> Vec<f64> {
    let n = seg.scorer.target().len();
    let events = &scan.events;
    let mut s = vec![0.0_f32; n];
    let mut conv = vec![0.0_f32; n];
    let mut errors = vec![f64::INFINITY; sizes.len()];
    let mut per_event = vec![0usize; events.len()];
    let mut last_requested = usize::MAX;
    let mut last_error = f64::INFINITY;
    // Sparsest first. Consecutive candidates differ by a few spikes, so
    // where the chain allows it each candidate is scored from the previous
    // one by superposition, adding the spikes it gains and removing the ones
    // it loses (`Scorer::score_changed`).
    let nested = seg.scorer.begin_nested(seg.banded, n);
    let mut prev = vec![0.0_f32; n];
    let (mut added, mut removed) = (Vec::new(), Vec::new());
    for (i, &a) in sizes.iter().enumerate().rev() {
        counts_at(events, a, &mut per_event);
        let requested: usize = per_event.iter().sum();
        // Counts only grow as `a` falls, so an unchanged total is an
        // unchanged train: reuse its error instead of rescoring.
        if requested != last_requested {
            place_all(events, seg.x, &per_event, cap, &mut s);
            last_error = if nested {
                diff(&prev, &s, &mut added, &mut removed);
                prev.copy_from_slice(&s);
                seg.scorer
                    .score_changed(&added, &removed, seg.pad, f64::INFINITY, &mut conv)
                    .0
            } else {
                seg.scorer
                    .score(&s, seg.banded, seg.pad, f64::INFINITY, &mut conv)
                    .0
            };
            last_requested = requested;
        }
        errors[i] = last_error;
    }
    errors
}

/// Chain-scored error of the continuous relaxed solution and one standard
/// error of the noise energy over the segment's interior.
fn relaxed_error(seg: &mut SegmentSearch, scan: &Scan, nm: NoiseModel) -> (f64, f64) {
    let n = seg.scorer.target().len();
    let mut prof = vec![0.0_f32; n];
    let mut conv = vec![0.0_f32; n];
    relaxed_profile(seg.x, scan.lo, scan.hi, &mut prof);
    let (e_rel, _, _) = seg
        .scorer
        .score(&prof, seg.banded, seg.pad, f64::INFINITY, &mut conv);
    (e_rel, nm.std_error(scan.hi - scan.lo))
}

/// The pick on a grid of summed errors `total` (ascending sizes), given the
/// summed relaxed error and the standard error: the largest size whose cost
/// is within one SE; with none, the best-fitting size (modes 0 and 1: the
/// floor). Returns `(level, no_size_fit)`.
fn pick_level(total: &[f64], e_rel: f64, se: f64) -> (usize, bool) {
    // Largest size whose quantization cost is within one SE of the relaxed
    // fit (of the best-fitting size in modes 4 and 5).
    let reference = if matches!(mode(), 4 | 5) {
        total.iter().cloned().fold(f64::INFINITY, f64::min)
    } else {
        e_rel
    };
    let fit = (0..total.len()).rev().find(|&i| total[i] - reference <= se);
    let fallback = if matches!(mode(), 2 | 3) {
        (0..total.len())
            .min_by(|&p, &q| total[p].total_cmp(&total[q]))
            .unwrap_or(0)
    } else {
        0
    };
    (fit.unwrap_or(fallback), fit.is_none())
}

/// The index of the first largest `key` over `idx`.
fn argmax(idx: &[usize], key: impl Fn(usize) -> f64) -> usize {
    let mut best = idx[0];
    for &k in &idx[1..] {
        if key(k) > key(best) {
            best = k;
        }
    }
    best
}

/// Event-mass search over several segments of one cell with one spike size
/// shared by all of them.
///
/// Each segment keeps its own events, edge zones, scorer and noise model.
/// Sizes are compared across segments in shared units (`unit` times a
/// segment's mass). Segments with no event take no part in the size choice
/// and return the empty result.
///
/// - **Floor**: the largest of the segments' floors in shared units, so the
///   busiest frame over all segments holds `cap` spikes and no frame in any
///   segment is asked for more.
/// - **Grid**: [`THRESHOLD_GRID_LEVELS`] sizes from the floor up to the
///   largest event mass over all segments.
/// - **Pick**: the largest size whose error summed over the segments with a
///   noise model is within one standard error of their summed relaxed
///   error; the standard error is that of the summed noise energy,
///   `sqrt(sum se_k^2)` (independent segments). With none, the size with the
///   smallest summed error. When no segment has a noise model, the floor.
/// - **Counts and placement**: per segment at the shared size, as in
///   [`event_mass_search`]; each segment's amplitude and offset are fit on
///   its own.
///
/// Sizes are carried in the units of the segment with the largest event mass
/// and converted once per segment, so with one segment every operation is
/// the one [`event_mass_search`] performs on that trace.
///
/// Each result's `diag` holds the segment's own floor, largest event mass,
/// relaxed error and standard error; `a_pick` is the shared size in the
/// segment's units, and `cap_limited` and `no_size_fit` are the joint ones.
pub(crate) fn event_mass_search_joint(
    segs: &mut [SegmentSearch],
    cap: usize,
) -> (Vec<EventMassResult>, JointPick) {
    let cap = cap.max(1);
    let scans: Vec<Scan> = segs
        .iter()
        .map(|s| Scan::new(s.x, s.scorer.target().len(), s.pad, cap))
        .collect();
    let active: Vec<usize> = (0..segs.len()).filter(|&k| scans[k].active()).collect();
    if active.is_empty() {
        let out = segs
            .iter()
            .map(|s| empty_result(s.scorer.target()))
            .collect();
        return (out, JointPick::default());
    }
    // The reference segment (largest event mass) and the busiest one.
    let r = argmax(&active, |k| segs[k].unit * scans[k].a_max);
    let b = argmax(&active, |k| segs[k].unit * scans[k].a_floor);
    let a_max = scans[r].a_max;
    let floor_ref = scans[b].a_floor * (segs[b].unit / segs[r].unit);
    let floor_rel = (floor_ref / a_max).clamp(1e-6, 1.0);
    // Levels ascending in `a` (relative to a_max): the last is the sparsest.
    let levels = threshold_grid(floor_rel);
    // Each segment's sizes in its own units.
    let sizes_of = |k: usize| -> Vec<f64> {
        let ratio = segs[r].unit / segs[k].unit;
        levels.iter().map(|&rel| rel * a_max * ratio).collect()
    };
    let sizes: Vec<Vec<f64>> = (0..segs.len()).map(sizes_of).collect();
    let mut errors: Vec<Vec<f64>> = vec![Vec::new(); segs.len()];
    for &k in &active {
        errors[k] = grid_errors(&mut segs[k], &scans[k], &sizes[k], cap);
    }
    // Relaxed error and standard error of each active segment with a noise
    // model.
    let mut rel: Vec<Option<(f64, f64)>> = vec![None; segs.len()];
    for &k in &active {
        if let Some(nm) = segs[k].noise {
            rel[k] = Some(relaxed_error(&mut segs[k], &scans[k], nm));
        }
    }
    let scored: Vec<usize> = active
        .iter()
        .copied()
        .filter(|&k| rel[k].is_some())
        .collect();
    let (pick, no_size_fit) = if scored.is_empty() {
        (0, false)
    } else {
        let mut total = vec![0.0_f64; levels.len()];
        let (mut e_rel, mut var_se) = (0.0_f64, 0.0_f64);
        for &k in &scored {
            for (t, &e) in total.iter_mut().zip(&errors[k]) {
                *t += e;
            }
            let (e, se) = rel[k].unwrap_or_default();
            e_rel += e;
            var_se += se * se;
        }
        pick_level(&total, e_rel, var_se.sqrt())
    };

    let mut out = Vec::with_capacity(segs.len());
    for (k, seg) in segs.iter_mut().enumerate() {
        let scan = &scans[k];
        if !scan.active() {
            out.push(empty_result(seg.scorer.target()));
            continue;
        }
        let n = seg.scorer.target().len();
        let (e_relaxed, std_error) = rel[k].unwrap_or_default();
        let mut diag = EventMassDiag {
            e_relaxed,
            std_error,
            a_floor: scan.a_floor,
            a_max: scan.a_max,
            peak_outlier_ratio: peak_outlier_ratio(&scan.events),
            cap_limited: pick == 0,
            no_size_fit,
            a_pick: sizes[k][pick],
            e_pick: errors[k][pick],
            ..Default::default()
        };
        let mut s = vec![0.0_f32; n];
        let mut conv = vec![0.0_f32; n];
        let mut per_event = vec![0usize; scan.events.len()];
        counts_at(&scan.events, diag.a_pick, &mut per_event);
        let requested: usize = per_event.iter().sum();
        let placed = place_all(&scan.events, seg.x, &per_event, cap, &mut s);
        diag.dropped_spikes = (requested - placed) as u32;
        diag.count_pick = placed as f64;
        let (_, alpha, baseline) =
            seg.scorer
                .score(&s, seg.banded, seg.pad, f64::INFINITY, &mut conv);
        let pve = interior_pve(seg.scorer.target(), &conv, alpha, baseline, seg.pad);
        out.push(EventMassResult {
            counts: s,
            alpha,
            baseline,
            pve,
            error: errors[k][pick],
            diag,
        });
    }

    let size = levels[pick] * a_max * segs[r].unit;
    let size_busiest_alone = if active.len() == 1 {
        size
    } else {
        // The busiest segment searched on its own grid, as
        // `event_mass_search` would.
        let scan = &scans[b];
        let own_levels = threshold_grid((scan.a_floor / scan.a_max).clamp(1e-6, 1.0));
        let own_sizes: Vec<f64> = own_levels.iter().map(|&l| l * scan.a_max).collect();
        let errs = grid_errors(&mut segs[b], scan, &own_sizes, cap);
        let p = match rel[b] {
            Some((e, se)) => pick_level(&errs, e, se).0,
            None => 0,
        };
        own_sizes[p] * segs[b].unit
    };
    let joint = JointPick {
        size,
        busiest: Some(b),
        cap_limited: pick == 0,
        no_size_fit,
        size_busiest_alone,
    };
    (out, joint)
}

/// Largest event peak over the second largest (see
/// [`EventMassDiag::peak_outlier_ratio`]).
fn peak_outlier_ratio(events: &[Event]) -> f64 {
    let (mut first, mut second) = (0.0_f64, 0.0_f64);
    for e in events {
        if e.peak > first {
            second = first;
            first = e.peak;
        } else if e.peak > second {
            second = e.peak;
        }
    }
    match events.len() {
        0 => 0.0,
        1 => 1.0,
        _ if second > 0.0 => first / second,
        _ => 1.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::Chain;
    use crate::filter::BandpassFilter;

    /// Counts per frame of a placed event set.
    fn place(
        events: &[Event],
        x: &[f32],
        counts: &[usize],
        cap: usize,
        n: usize,
    ) -> (Vec<f32>, usize) {
        let mut s = vec![0.0_f32; n];
        let placed = place_all(events, x, counts, cap, &mut s);
        (s, placed)
    }

    /// A smooth burst over frames 40..60 of total mass 12.
    fn burst() -> Vec<f32> {
        let mut x = vec![0.0_f32; 100];
        for (j, v) in x.iter_mut().enumerate().take(60).skip(40) {
            let u = (j as f32 - 49.5) / 6.0;
            *v = (-u * u).exp();
        }
        let total: f32 = x.iter().sum();
        x.iter_mut().for_each(|v| *v *= 12.0 / total);
        x
    }

    #[test]
    fn events_are_maximal_runs_and_are_not_split_at_local_minima() {
        let mut x = vec![0.0_f32; 30];
        // A run with a dip in the middle, then a separate singleton.
        for (j, v) in [(5, 1.0), (6, 0.5), (7, 0.1), (8, 0.6), (9, 1.2), (20, 0.4)] {
            x[j] = v;
        }
        let ev = segment(&x, 0, 30);
        assert_eq!(ev.len(), 2);
        assert_eq!((ev[0].start, ev[0].end), (5, 10));
        assert_eq!((ev[1].start, ev[1].end), (20, 21));
        assert!((ev[0].mass - 3.4).abs() < 1e-6);
        assert!((ev[0].peak - 1.2).abs() < 1e-6);
        assert!((ev[1].centre - 20.0).abs() < 1e-12);
    }

    #[test]
    fn events_outside_the_interior_are_excluded() {
        let mut x = vec![0.0_f32; 30];
        x[2] = 1.0;
        x[27] = 1.0;
        x[15] = 1.0;
        let ev = segment(&x, 5, 25);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0].start, 15);
    }

    #[test]
    fn a_single_spike_goes_to_the_centroid_frame() {
        let mut x = vec![0.0_f32; 40];
        x[19] = 0.25;
        x[20] = 0.5;
        x[21] = 0.25;
        let ev = segment(&x, 0, 40);
        let (s, placed) = place(&ev, &x, &[1], 10, 40);
        assert_eq!(placed, 1);
        assert_eq!(s[20], 1.0);
    }

    #[test]
    fn spikes_follow_the_mass_quantiles_of_the_event() {
        let x = burst();
        let ev = segment(&x, 0, 100);
        let (s, placed) = place(&ev, &x, &[12], 10, 100);
        assert_eq!(placed, 12);
        assert_eq!(s.iter().sum::<f32>(), 12.0);
        // The train spreads over the burst and keeps its centroid.
        let first = s.iter().position(|&v| v > 0.0).unwrap();
        let last = s.iter().rposition(|&v| v > 0.0).unwrap();
        assert!(last - first >= 6, "spread {first}..{last}");
        let centroid: f64 = s
            .iter()
            .enumerate()
            .map(|(j, &v)| j as f64 * v as f64)
            .sum::<f64>()
            / 12.0;
        assert!((centroid - ev[0].centre).abs() < 0.6, "{centroid}");
        // Frame counts are integers within the cap.
        assert!(s.iter().all(|&v| v == v.round() && v <= 10.0));
    }

    #[test]
    fn overflow_moves_to_the_nearest_frame_with_room_and_drops_when_full() {
        // A 3-frame event with all its mass on the middle frame.
        let mut x = vec![0.0_f32; 20];
        x[9] = 0.01;
        x[10] = 5.0;
        x[11] = 0.01;
        let ev = segment(&x, 0, 20);
        // cap 4: 6 spikes -> 4 in the middle, the rest in the neighbours.
        let (s, placed) = place(&ev, &x, &[6], 4, 20);
        assert_eq!(placed, 6);
        assert_eq!(s[10], 4.0);
        assert_eq!(s[9] + s[11], 2.0);
        // 13 spikes cannot fit in 3 frames of capacity 4: 12 placed.
        let (s, placed) = place(&ev, &x, &[13], 4, 20);
        assert_eq!(placed, 12);
        assert_eq!(s.iter().sum::<f32>(), 12.0);
        assert!(s.iter().all(|&v| v <= 4.0));
    }

    #[test]
    fn peak_outlier_ratio_is_largest_over_second_largest_event_peak() {
        let mk = |peak: f64| Event {
            mass: peak,
            centre: 0.0,
            start: 0,
            end: 1,
            peak,
        };
        assert_eq!(peak_outlier_ratio(&[]), 0.0);
        assert_eq!(peak_outlier_ratio(&[mk(3.0)]), 1.0);
        assert_eq!(peak_outlier_ratio(&[mk(1.0), mk(6.0), mk(2.0)]), 3.0);
        assert_eq!(peak_outlier_ratio(&[mk(2.0), mk(2.0)]), 1.0);
    }

    /// Frame masses for isolated events of `c` spikes, each smeared over
    /// three frames as the relaxed solve does (0.25 / 0.5 / 0.25).
    fn smeared(n: usize, events: &[(usize, usize)]) -> (Vec<f32>, Vec<f32>) {
        let mut x = vec![0.0_f32; n];
        let mut truth = vec![0.0_f32; n];
        for &(f, c) in events {
            x[f - 1] += 0.25 * c as f32;
            x[f] += 0.5 * c as f32;
            x[f + 1] += 0.25 * c as f32;
            truth[f] = c as f32;
        }
        (x, truth)
    }

    fn clean_trace(banded: &BandedAR2, truth: &[f32]) -> Vec<f32> {
        let mut y = vec![0.0_f32; truth.len()];
        banded.convolve_forward(truth, &mut y);
        y.iter().map(|&v| 3.0 * v + 0.5).collect()
    }

    #[test]
    fn without_a_noise_model_the_pick_is_the_floor() {
        let n = 400;
        let banded = BandedAR2::new(0.05, 0.4, 30.0);
        let (x, truth) = smeared(n, &[(80, 1), (200, 2), (320, 1)]);
        let y = clean_trace(&banded, &truth);
        let mut sc = Scorer::Plain { y: &y };
        let r = event_mass_search(&x, &mut sc, &banded, 24, 10, None);
        // The floor is frame_max / cap: the busiest frame (mass 1.0) holds
        // cap spikes, so a unit of 0.1 and ten spikes per mass unit.
        assert!(r.diag.cap_limited && !r.diag.no_size_fit);
        assert!((r.diag.a_pick - r.diag.a_floor).abs() < 1e-9);
        assert_eq!(r.counts.iter().sum::<f32>(), 40.0);
        assert!(r.counts.iter().all(|&v| v <= 10.0));
    }

    #[test]
    fn the_quantal_pick_finds_the_exact_counts_on_clean_events() {
        let n = 400;
        let banded = BandedAR2::new(0.05, 0.4, 30.0);
        // Clean relaxed masses (the events are exact: 1, 2 and 1 spikes).
        let (_, truth) = smeared(n, &[(80, 1), (200, 2), (320, 1)]);
        let x = truth.clone();
        let y = clean_trace(&banded, &truth);
        let mut sc = Scorer::Plain { y: &y };
        let nm = NoiseModel {
            sigma: 0.05,
            corr_sum: 1.0,
        };
        let r = event_mass_search(&x, &mut sc, &banded, 24, 10, Some(nm));
        // The pick is one spike per unit of mass: 1, 2 and 1 spikes.
        assert_eq!(
            (r.counts[80], r.counts[200], r.counts[320]),
            (1.0, 2.0, 1.0)
        );
        assert_eq!(r.counts.iter().sum::<f32>(), 4.0);
        assert!(!r.diag.cap_limited && !r.diag.no_size_fit);
        assert_eq!(r.diag.dropped_spikes, 0);
        assert!((r.alpha - 3.0).abs() < 0.1, "{}", r.alpha);
        assert!(r.diag.peak_outlier_ratio >= 1.0);
        assert!(r.diag.e_pick - r.diag.e_relaxed <= r.diag.std_error);
        // Nothing in the edge zone.
        assert!(r.counts[..24]
            .iter()
            .chain(&r.counts[n - 24..])
            .all(|&v| v == 0.0));
    }

    #[test]
    fn a_trace_the_sizes_cannot_fit_reports_no_size_fit_and_takes_the_best_fit() {
        // Masses that no whole-spike size reproduces within one SE of a tiny
        // noise level: two events whose masses are not commensurate.
        let n = 400;
        let banded = BandedAR2::new(0.05, 0.4, 30.0);
        let mut x = vec![0.0_f32; n];
        x[100] = 0.37;
        x[200] = 1.0;
        let mut y = vec![0.0_f32; n];
        banded.convolve_forward(&x, &mut y);
        let y: Vec<f32> = y.iter().map(|&v| 5.0 * v).collect();
        let mut sc = Scorer::Plain { y: &y };
        let nm = NoiseModel {
            sigma: 1e-4,
            corr_sum: 1.0,
        };
        let r = event_mass_search(&x, &mut sc, &banded, 24, 3, Some(nm));
        assert!(r.diag.no_size_fit);
        // The pick is the grid's best-fitting size: it fits at least as well
        // as the floor the earlier rule fell back to (mode 0).
        FLOOR_MODE.with(|m| m.set(0));
        let at_floor = event_mass_search(&x, &mut sc, &banded, 24, 3, Some(nm));
        FLOOR_MODE.with(|m| m.set(255));
        assert!((at_floor.diag.a_pick - at_floor.diag.a_floor).abs() < 1e-9);
        assert!(
            r.error <= at_floor.error,
            "{} vs {}",
            r.error,
            at_floor.error
        );
        assert_eq!(r.diag.cap_limited, r.diag.a_pick == r.diag.a_floor);
    }

    #[test]
    fn empty_mass_is_handled() {
        let banded = BandedAR2::new(0.1, 0.6, 30.0);
        let y = vec![1.0_f32; 100];
        let mut sc = Scorer::Plain { y: &y };
        let x = vec![0.0_f32; 100];
        let r = event_mass_search(&x, &mut sc, &banded, 5, 10, None);
        assert!(r.counts.iter().all(|&v| v == 0.0));
        assert_eq!(r.diag.peak_outlier_ratio, 0.0);
        assert!(!r.diag.cap_limited);
    }

    /// The nested (superposition) scoring of the integer trains equals
    /// scoring each from scratch through the chain, on a trace with repeated
    /// spikes per frame and a bandpass filter.
    #[test]
    fn nested_scoring_matches_from_scratch_chain_scoring() {
        let (fs, n) = (30.0, 3000);
        let banded = BandedAR2::new(0.05, 0.4, fs);
        let window = crate::baseline::baseline_window(0.4, fs);
        let mk_filter = || {
            let mut f = BandpassFilter::new();
            f.update_cutoffs(0.05, 0.4, fs);
            f.set_hp_enabled(true);
            f.set_lp_enabled(true);
            f
        };
        // Smeared events of 1..4 spikes through the trace.
        let events: Vec<(usize, usize)> = (0..25).map(|i| (60 + 110 * i, 1 + i % 4)).collect();
        let (x, truth) = smeared(n, &events);
        let mut y = vec![0.0_f32; n];
        banded.convolve_forward(&truth, &mut y);
        let noise = crate::test_util::white(n, 0.02, 3);
        y.iter_mut()
            .zip(&noise)
            .for_each(|(v, &e)| *v = 2.0 * *v + e);
        Chain::new(Some(mk_filter()), window).apply(&mut y);
        let nm = NoiseModel {
            sigma: 0.02,
            corr_sum: 1.0,
        };
        let run = |nested: bool| {
            let chain = Box::new(Chain::new(Some(mk_filter()), window));
            let mut sc = Scorer::Chain { y: &y, chain };
            if !nested {
                // A scorer that declines superposition: score every
                // candidate from scratch.
                return event_mass_search_scratch(&x, &mut sc, &banded, 24, 10, Some(nm));
            }
            event_mass_search(&x, &mut sc, &banded, 24, 10, Some(nm))
        };
        let (a, b) = (run(true), run(false));
        assert_eq!(a.counts, b.counts, "same pick");
        assert!((a.error - b.error).abs() < 1e-5 * b.error.max(1e-12));
    }

    /// The search with every candidate scored from scratch (the reference).
    fn event_mass_search_scratch(
        x: &[f32],
        scorer: &mut Scorer,
        banded: &BandedAR2,
        pad: usize,
        cap: usize,
        noise: Option<NoiseModel>,
    ) -> EventMassResult {
        let n = scorer.target().len();
        let (lo, hi) = (pad, n - pad);
        let events = segment(x, lo, hi);
        let a_max = events.iter().map(|e| e.mass).fold(0.0_f64, f64::max);
        let frame_max = x[lo..hi].iter().fold(0.0_f64, |m, &v| m.max(v as f64));
        let floor_rel = (frame_max / cap as f64 / a_max).clamp(1e-6, 1.0);
        let levels = threshold_grid(floor_rel);
        let mut s = vec![0.0_f32; n];
        let mut conv = vec![0.0_f32; n];
        let mut per_event = vec![0usize; events.len()];
        let mut errors = Vec::new();
        for &rel in &levels {
            counts_at(&events, rel * a_max, &mut per_event);
            place_all(&events, x, &per_event, cap, &mut s);
            errors.push(scorer.score(&s, banded, pad, f64::INFINITY, &mut conv).0);
        }
        let mut prof = vec![0.0_f32; n];
        relaxed_profile(x, lo, hi, &mut prof);
        let e_rel = scorer.score(&prof, banded, pad, f64::INFINITY, &mut conv).0;
        let se = noise.unwrap().std_error(hi - lo);
        let pick = (0..levels.len())
            .rev()
            .find(|&i| errors[i] - e_rel <= se)
            .unwrap_or(0);
        counts_at(&events, levels[pick] * a_max, &mut per_event);
        place_all(&events, x, &per_event, cap, &mut s);
        EventMassResult {
            counts: s,
            alpha: 0.0,
            baseline: 0.0,
            pve: 0.0,
            error: errors[pick],
            diag: EventMassDiag::default(),
        }
    }
}
