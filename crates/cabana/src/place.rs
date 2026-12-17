//! The place-cell analysis: spatial information and map stability of every
//! cell, each tested against the circular-shift null, corrected across cells
//! and combined into a place-cell call.
//!
//! Inputs are per frame: activity (cells × frames, cell-major), position
//! (cm) and a moving mask (the preprocessing speed mask, `preprocess::speed_mask`),
//! with a uniform frame rate. Frames that are not moving or are off the grid
//! are in no bin. The neural data must be deconvolved events: spatial
//! information is per event, so a fluorescence trace measures a different
//! quantity. Events are never negative, so a negative sample refuses the run
//! (as in the CaBaNA framework) instead of being read as 0. A cell with any
//! non-finite sample gets `NaN` statistics and is never a place cell.
//!
//! Both statistics come from one shifted pass per cell and surrogate: the
//! binned sums of the two stability halves, whose sum is the full map's.
//! The halves and the bins are defined on behaviour frames, so a shift moves
//! only the activity.
//!
//! The information test's p-value runs slightly above α on untuned cells in
//! short sessions; the stability test's and the default call's do not. See
//! `tools/cabana-eval/results/2026-12-01-calibrated-p.md`.

use std::fmt;

use crate::kernels::folds::{first_second_half, interleaved_half};
use crate::kernels::grid::{frame_labels, occupancy_frames, Arena, Grid, GridError, NO_BIN};
use crate::kernels::ratemap::OccupancyMap;
use crate::kernels::smooth::Kernel;
use crate::kernels::sums::{shifted_binned_sums, SparseTrace};
use crate::metrics::fields::{field_ratio, place_fields, PlaceField};
use crate::metrics::{map_correlation, skaggs_information};
use crate::nullplan::timescale::{min_shift, neural_time, state_time, MinShift};
use crate::nullplan::{circular_shift_plan, CircularSpec, PlanError};
use crate::params::{CabanaParams, Correction, Place, PlaceRule, SmoothRule, StabilitySplit};
use crate::rng::{stream, StreamKind};
use crate::shuffle::{run, Cancelled, Control, PlanSlice, Progress, RunOptions, ShiftStatistic};
use crate::smoothing::{heldout_scores, CANDIDATES_BINS, N_FOLDS};
use crate::stats::Tail;

/// The analysis id that keys the place-cell null plan. The browser app, Python
/// and native code all run the place analysis under this id, so they draw the
/// same plan.
pub const PLACE_ANALYSIS_ID: u32 = 1;

/// Index of the spatial information among the statistics of [`PlaceStatistic`].
pub const STAT_INFORMATION: usize = 0;
/// Index of the map stability among the statistics of [`PlaceStatistic`].
pub const STAT_STABILITY: usize = 1;
/// Index of the field statistic (in-field over out-of-field rate) in the statistic's output.
pub const STAT_FIELDS: usize = 2;
/// Both statistics are tested on the upper tail: more information and more
/// stable maps than chance.
pub const TAIL: Tail = Tail::Upper;

/// One session's inputs to the place-cell analysis.
#[derive(Clone, Copy, Debug)]
pub struct PlaceInput<'a> {
    /// Activity, `n_cells` rows of one sample per frame.
    pub activity: &'a [f64],
    /// Cells in `activity`.
    pub n_cells: usize,
    /// Frame rate, Hz.
    pub fs_hz: f64,
    /// Position per frame, cm; `NaN` when lost.
    pub x_cm: &'a [f64],
    /// Position per frame, cm; `NaN` when lost.
    pub y_cm: &'a [f64],
    /// 1 where the frame counts as moving (the preprocessing speed mask), 0
    /// where it is left out of every map.
    pub moving: &'a [u8],
    /// The arena the grid covers.
    pub arena: Arena,
}

impl PlaceInput<'_> {
    /// Frames in the session.
    pub fn n_frames(&self) -> usize {
        self.x_cm.len()
    }
}

/// Why the analysis cannot run.
#[derive(Clone, Debug, PartialEq)]
pub enum PlaceError {
    /// The inputs' lengths or values do not fit together.
    Input(String),
    /// The grid cannot be made.
    Grid(GridError),
    /// The null plan cannot be made.
    Plan(PlanError),
    /// The progress hook cancelled the run.
    Cancelled,
}

impl fmt::Display for PlaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(m) => write!(f, "{m}"),
            Self::Grid(e) => write!(f, "{e}"),
            Self::Plan(e) => write!(f, "{e}"),
            Self::Cancelled => write!(f, "{Cancelled}"),
        }
    }
}

impl std::error::Error for PlaceError {}

fn check(input: &PlaceInput<'_>) -> Result<(), PlaceError> {
    let n = input.n_frames();
    if input.y_cm.len() != n || input.moving.len() != n {
        return Err(PlaceError::Input(
            "position and the moving mask need one value per frame".into(),
        ));
    }
    if n < 2 || input.activity.len() != input.n_cells * n {
        return Err(PlaceError::Input(format!(
            "activity of length {} is not {} cells of {n} frames",
            input.activity.len(),
            input.n_cells
        )));
    }
    if !(input.fs_hz.is_finite() && input.fs_hz > 0.0) {
        return Err(PlaceError::Input(format!(
            "the frame rate {} Hz is not positive",
            input.fs_hz
        )));
    }
    let (samples, cells) = negative_samples(input.activity, n);
    if samples > 0 {
        return Err(PlaceError::Input(format!(
            "{samples} samples in {cells} cells are negative: place cells need deconvolved \
             events, which are never negative"
        )));
    }
    Ok(())
}

/// Negative samples of `activity` (cells × `n_frames`, cell-major) and the
/// cells holding them.
pub fn negative_samples(activity: &[f64], n_frames: usize) -> (u64, u32) {
    let (mut samples, mut cells) = (0, 0);
    for cell in activity.chunks_exact(n_frames.max(1)) {
        let k = cell.iter().filter(|&&v| v < 0.0).count() as u64;
        samples += k;
        cells += u32::from(k > 0);
    }
    (samples, cells)
}

/// The cell's neural data as the analysis reads it; `None` when a sample is not
/// finite.
fn read_cell(x: &[f64]) -> Option<SparseTrace> {
    x.iter()
        .all(|v| v.is_finite())
        .then(|| SparseTrace::from_dense(x))
}

/// The frames that count (moving, in a bin of the grid) and, per cell, how many of them
/// have activity above 0: the events behind the cell's information. Detection rises with
/// the number of events, so they are reported with the calls.
pub fn events_used(activity: &[f64], labels: &[i32]) -> (u32, Vec<u32>) {
    let used: Vec<usize> = (0..labels.len()).filter(|&t| labels[t] != NO_BIN).collect();
    let per_cell = activity
        .chunks_exact(labels.len().max(1))
        .map(|x| used.iter().filter(|&&t| x[t] > 0.0).count() as u32)
        .collect();
    (used.len() as u32, per_cell)
}

/// The bins of every frame (not-moving frames are in no bin).
fn labels_of(input: &PlaceInput<'_>, grid: &Grid) -> Vec<i32> {
    frame_labels(grid, input.x_cm, input.y_cm, input.moving)
}

/// The place statistics of a set of cells, ready to evaluate under any shift:
/// a [`ShiftStatistic`] with information ([`STAT_INFORMATION`]), stability
/// ([`STAT_STABILITY`]) and the field ratio ([`STAT_FIELDS`]), the CaBaNA
/// framework's three place-cell tests.
#[derive(Clone, Debug)]
pub struct PlaceStatistic {
    traces: Vec<Option<SparseTrace>>,
    /// `bin + half · n_bins` per behaviour frame, or [`NO_BIN`].
    half_labels: Vec<i32>,
    grid: Grid,
    kernel: Option<Kernel>,
    full: OccupancyMap,
    halves: [OccupancyMap; 2],
    /// The full session's occupancy at the field test's minimum occupancy.
    field_occ: OccupancyMap,
    field_threshold: f64,
    min_field_area_cm2: f64,
}

/// Working memory of [`PlaceStatistic::eval`].
#[derive(Clone, Debug)]
pub struct PlaceScratch {
    sums: Vec<f64>,
    full: Vec<f64>,
    tmp: Vec<f64>,
    rate: Vec<f64>,
    rate_f: Vec<f64>,
    rate_a: Vec<f64>,
    rate_b: Vec<f64>,
}

impl PlaceStatistic {
    /// The statistic of `input`'s cells on a grid of `bin_cm` bins
    /// (`preprocess.grid.bin_cm`), with Gaussian smoothing of `sigma_cm`
    /// (0 = none) and the rest of `place`.
    pub fn new(
        input: &PlaceInput<'_>,
        place: &Place,
        bin_cm: f64,
        sigma_cm: f64,
    ) -> Result<Self, PlaceError> {
        check(input)?;
        let grid = Grid::new(input.arena, bin_cm).map_err(PlaceError::Grid)?;
        let n = input.n_frames();
        let nb = grid.n_bins();
        let labels = labels_of(input, &grid);
        let block = (place.stability_block_s * input.fs_hz).round().max(1.0) as usize;
        // The halves split the frames that count (moving, in a bin), as the
        // framework does, so each half holds the same amount of data.
        let n_counted = labels.iter().filter(|&&l| l != NO_BIN).count();
        let mut rank = 0;
        let half_labels: Vec<i32> = labels
            .iter()
            .enumerate()
            .map(|(t, &l)| {
                if l == NO_BIN {
                    return NO_BIN;
                }
                let h = match place.stability_split {
                    StabilitySplit::Interleaved => interleaved_half(t, block),
                    StabilitySplit::FirstSecondHalf => first_second_half(rank, n_counted),
                };
                rank += 1;
                l + (h * nb) as i32
            })
            .collect();
        let frame_s = 1.0 / input.fs_hz;
        let kernel = Kernel::gaussian(sigma_cm / grid.bin_cm);
        let occ2 = occupancy_frames(&half_labels, 2 * nb);
        let occ_full: Vec<u32> = (0..nb).map(|b| occ2[b] + occ2[nb + b]).collect();
        let map = |frames: &[u32], min_occupancy_s: f64| {
            OccupancyMap::new(
                frames,
                frame_s,
                min_occupancy_s,
                kernel.as_ref(),
                grid.nx,
                grid.ny,
            )
        };
        let full = map(&occ_full, place.min_occupancy_s);
        let halves = [
            map(&occ2[..nb], place.min_occupancy_s),
            map(&occ2[nb..], place.min_occupancy_s),
        ];
        let field_occ = map(&occ_full, place.field_min_occupancy_s);
        let traces = input.activity.chunks_exact(n).map(read_cell).collect();
        Ok(Self {
            traces,
            half_labels,
            grid,
            kernel,
            full,
            halves,
            field_occ,
            field_threshold: place.field_threshold,
            min_field_area_cm2: place.min_field_area_cm2,
        })
    }

    /// Cells with a non-finite sample.
    pub fn n_nonfinite_cells(&self) -> usize {
        self.traces.iter().filter(|t| t.is_none()).count()
    }

    /// The grid of the maps.
    pub fn grid(&self) -> &Grid {
        &self.grid
    }

    /// The occupancy of the full session.
    pub fn occupancy(&self) -> &OccupancyMap {
        &self.full
    }

    /// The observed rate map of `cell` (`NaN` at invalid bins; all `NaN`
    /// for a cell with a non-finite sample).
    pub fn rate_map(&self, cell: usize) -> Vec<f64> {
        self.rate_maps(cell).0
    }

    /// The observed map of `cell` the field test reads (the full session at
    /// the field test's minimum occupancy).
    pub fn field_map(&self, cell: usize) -> Vec<f64> {
        let mut s = self.scratch();
        if self.maps(cell, 0, &mut s) {
            s.rate_f
        } else {
            vec![f64::NAN; self.grid.n_bins()]
        }
    }

    /// The observed maps of `cell`: the full session's and the two stability
    /// halves' (`NaN` at invalid bins, all `NaN` for a cell with a non-finite
    /// sample).
    pub fn rate_maps(&self, cell: usize) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let mut s = self.scratch();
        if self.maps(cell, 0, &mut s) {
            (s.rate, s.rate_a, s.rate_b)
        } else {
            let nan = vec![f64::NAN; self.grid.n_bins()];
            (nan.clone(), nan.clone(), nan)
        }
    }

    /// Fills the full and half rate maps of `cell` under `shift`; false for
    /// a cell with a non-finite sample.
    fn maps(&self, cell: usize, shift: u32, s: &mut PlaceScratch) -> bool {
        let Some(trace) = &self.traces[cell] else {
            return false;
        };
        let nb = self.grid.n_bins();
        shifted_binned_sums(trace, &self.half_labels, shift, &mut s.sums);
        for b in 0..nb {
            s.full[b] = s.sums[b] + s.sums[nb + b];
        }
        let k = self.kernel.as_ref();
        self.full.rate_map(&s.full, k, &mut s.tmp, &mut s.rate);
        self.halves[0].rate_map(&s.sums[..nb], k, &mut s.tmp, &mut s.rate_a);
        self.halves[1].rate_map(&s.sums[nb..], k, &mut s.tmp, &mut s.rate_b);
        self.field_occ
            .rate_map(&s.full, k, &mut s.tmp, &mut s.rate_f);
        true
    }
}

impl ShiftStatistic for PlaceStatistic {
    type Scratch = PlaceScratch;

    fn n_cells(&self) -> usize {
        self.traces.len()
    }

    fn n_stats(&self) -> usize {
        3
    }

    fn scratch(&self) -> PlaceScratch {
        let nb = self.grid.n_bins();
        PlaceScratch {
            sums: vec![0.0; 2 * nb],
            full: vec![0.0; nb],
            tmp: vec![0.0; nb],
            rate: vec![f64::NAN; nb],
            rate_f: vec![f64::NAN; nb],
            rate_a: vec![0.0; nb],
            rate_b: vec![0.0; nb],
        }
    }

    fn eval(&self, cell: usize, shift: u32, s: &mut PlaceScratch, out: &mut [f64]) {
        if !self.maps(cell, shift, s) {
            out[STAT_INFORMATION] = f64::NAN;
            out[STAT_STABILITY] = f64::NAN;
            out[STAT_FIELDS] = f64::NAN;
            return;
        }
        out[STAT_INFORMATION] = skaggs_information(&s.rate, &self.full.occupancy_s);
        out[STAT_STABILITY] = map_correlation(&s.rate_a, &s.rate_b);
        out[STAT_FIELDS] = field_ratio(
            &s.rate_f,
            &self.grid,
            self.field_threshold,
            self.min_field_area_cm2,
        );
    }
}

/// The place-cell results of one session.
#[derive(Clone, Debug, PartialEq)]
pub struct PlaceResult {
    /// The analysis id the null plan was keyed with.
    pub analysis: u32,
    /// Smoothing width used, cm.
    pub sigma_cm: f64,
    /// How the smoothing width was set.
    pub smooth_note: String,
    /// Bin size of the grid, cm (`preprocess.grid.bin_cm`).
    pub bin_cm: f64,
    /// Bins of the grid along x and along y; a map is `ny` rows of `nx`.
    pub grid_nx: usize,
    /// See `grid_nx`.
    pub grid_ny: usize,
    /// Cells with a non-finite sample (their statistics are `NaN`).
    pub cells_nonfinite: u32,
    /// Seconds spent in each bin, speed-filtered frames.
    pub occupancy_s: Vec<f64>,
    /// Observed rate maps of the full session, cells × bins, activity per
    /// second; `NaN` at invalid bins.
    pub rate_maps: Vec<f64>,
    /// Observed rate maps of the first stability half, cells × bins.
    pub rate_maps_a: Vec<f64>,
    /// Observed rate maps of the second stability half, cells × bins.
    pub rate_maps_b: Vec<f64>,
    /// Smallest shift of the null plan, frames.
    pub min_shift_frames: u32,
    /// Smallest shift of the null plan, s, as the rule chose it.
    pub min_shift_s: f64,
    /// How the smallest shift was set.
    pub min_shift_note: String,
    /// Shuffles run.
    pub n_shuffles: u32,
    /// Hash of the null plan (`nullplan::plan_hash`).
    pub plan_hash: u64,
    /// Spatial information per cell, bits per unit of activity.
    pub information: Vec<f64>,
    /// Its p-value per cell.
    pub information_p: Vec<f64>,
    /// Its p-value corrected across cells.
    pub information_p_adj: Vec<f64>,
    /// Information minus the mean of its null: the value to compare between groups, since
    /// information rises with the number of events alone. `NaN` without a finite null.
    pub information_bias_corrected: Vec<f64>,
    /// Map stability per cell (correlation of the two halves' maps).
    pub stability: Vec<f64>,
    /// Its p-value per cell.
    pub stability_p: Vec<f64>,
    /// Its p-value corrected across cells.
    pub stability_p_adj: Vec<f64>,
    /// Stability minus the mean of its null.
    pub stability_bias_corrected: Vec<f64>,
    /// Field ratio per cell: mean rate inside the fields over mean rate
    /// outside them; `NaN` with no field.
    pub field_ratio: Vec<f64>,
    /// Its p-value per cell.
    pub field_p: Vec<f64>,
    /// Its p-value corrected across cells.
    pub field_p_adj: Vec<f64>,
    /// Field ratio minus the mean of its null.
    pub field_bias_corrected: Vec<f64>,
    /// Frames that count: moving and in a bin of the grid.
    pub n_frames_used: u32,
    /// Per cell, the counted frames with activity above 0.
    pub n_events_used: Vec<u32>,
    /// Whether each cell passes the place-cell rule.
    pub is_place: Vec<bool>,
    /// Place fields of each cell's observed map at the field test's minimum
    /// occupancy.
    pub fields: Vec<Vec<PlaceField>>,
}

/// The smoothing width of the place maps, cm, and a line on how it was set.
fn place_smoothing(
    input: &PlaceInput<'_>,
    place: &Place,
    bin_cm: f64,
) -> Result<(f64, String), PlaceError> {
    let fixed = place.smooth_sigma_cm;
    if place.smooth_rule == SmoothRule::Fixed {
        return Ok((fixed, format!("{fixed} cm, fixed")));
    }
    let grid = Grid::new(input.arena, bin_cm).map_err(PlaceError::Grid)?;
    let labels = frame_labels(&grid, input.x_cm, input.y_cm, input.moving);
    match heldout_scores(
        input.activity,
        input.n_cells,
        &labels,
        &grid,
        input.fs_hz,
        place.min_occupancy_s,
        &CANDIDATES_BINS,
    ) {
        Ok(h) => {
            let pick = h.one_se();
            let best = h.best();
            let sigma = CANDIDATES_BINS[pick] * grid.bin_cm;
            Ok((
                sigma,
                format!(
                    "{sigma} cm ({} bins): the smallest of 0 to 4 bins within one standard \
                     error of the best held-out score ({} bins), {N_FOLDS} blocks",
                    CANDIDATES_BINS[pick], CANDIDATES_BINS[best]
                ),
            ))
        }
        Err(why) => Ok((
            fixed,
            format!("{fixed} cm, fixed: no held-out score ({why})"),
        )),
    }
}

/// The smallest shift of the place-cell null. The autocorrelation rule reads
/// the frames that count (moving, inside the grid), the neural signal of every
/// cell and the indicator of every bin, as the CaBaNA framework's place-cell
/// recipe does.
fn place_min_shift(input: &PlaceInput<'_>, params: &CabanaParams, grid: &Grid) -> MinShift {
    let labels = frame_labels(grid, input.x_cm, input.y_cm, input.moving);
    let counted: Vec<bool> = labels.iter().map(|&l| l != NO_BIN).collect();
    let fs = input.fs_hz;
    min_shift(
        &params.null,
        fs,
        input.n_frames() as f64 / fs,
        || neural_time(input.activity, input.n_cells, &counted, fs),
        || state_time(grid.n_bins(), |b, t| labels[t] == b as i32, &counted, fs),
    )
}

/// Runs the place-cell analysis of `input` under `params`. `analysis` is the
/// stable id that keys this analysis's null plan. `on_batch` is called
/// between batches of shuffles and may cancel the run.
pub fn analyze(
    input: &PlaceInput<'_>,
    params: &CabanaParams,
    analysis: u32,
    on_batch: &mut dyn FnMut(Progress) -> Control,
) -> Result<PlaceResult, PlaceError> {
    check(input)?;
    let place = &params.place;
    let bin_cm = params.preprocess.grid.bin_cm;
    let (sigma_cm, smooth_note) = place_smoothing(input, place, bin_cm)?;
    let stat = PlaceStatistic::new(input, place, bin_cm, sigma_cm)?;
    if place.correction == Correction::MaxStat {
        return Err(PlaceError::Input(
            "place.correction: the max-statistic corrects across behaviors, and place cells \
             test none"
                .into(),
        ));
    }
    let shift = place_min_shift(input, params, stat.grid());
    let min_shift_frames = shift.frames;
    let spec = CircularSpec {
        n_frames: input.n_frames() as u32,
        min_shift: min_shift_frames,
        n_shuffles: params.null.n_shuffles,
    };
    let plan = circular_shift_plan(
        &stream(params.null.seed, analysis, StreamKind::ShiftPlan),
        &spec,
    )
    .map_err(PlaceError::Plan)?;
    let correction = place.correction;
    let shuffled = run(
        &stat,
        0..input.n_cells,
        PlanSlice {
            shifts: &plan.shifts,
            first: 0,
        },
        RunOptions {
            batch: 50,
            keep_null: false,
        },
        on_batch,
    )
    .map_err(|_| PlaceError::Cancelled)?;
    let information_p = shuffled.p_values(STAT_INFORMATION, TAIL);
    let stability_p = shuffled.p_values(STAT_STABILITY, TAIL);
    let information_p_adj = correction.across_cells(&information_p);
    let stability_p_adj = correction.across_cells(&stability_p);
    let field_p = shuffled.p_values(STAT_FIELDS, TAIL);
    let field_p_adj = correction.across_cells(&field_p);
    let alpha = params.inference.alpha;
    let is_place = (0..input.n_cells)
        .map(|c| {
            let info = information_p_adj[c] < alpha;
            match place.rule {
                PlaceRule::Information => info,
                PlaceRule::InformationAndStability => info && stability_p_adj[c] < alpha,
            }
        })
        .collect();
    let fields = (0..input.n_cells)
        .map(|c| {
            place_fields(
                &stat.field_map(c),
                stat.grid(),
                place.field_threshold,
                place.min_field_area_cm2,
            )
        })
        .collect();
    let bias_corrected = |k: usize| -> Vec<f64> {
        let obs = shuffled.observed_of(k);
        obs.iter()
            .zip(shuffled.null_mean(k))
            .map(|(o, m)| o - m)
            .collect()
    };
    let (n_frames_used, n_events_used) =
        events_used(input.activity, &labels_of(input, stat.grid()));
    let nb = stat.grid().n_bins();
    let (mut rate_maps, mut rate_maps_a, mut rate_maps_b) = (
        Vec::with_capacity(input.n_cells * nb),
        Vec::with_capacity(input.n_cells * nb),
        Vec::with_capacity(input.n_cells * nb),
    );
    for c in 0..input.n_cells {
        let (f, a, b) = stat.rate_maps(c);
        rate_maps.extend(f);
        rate_maps_a.extend(a);
        rate_maps_b.extend(b);
    }
    Ok(PlaceResult {
        analysis,
        sigma_cm,
        smooth_note,
        bin_cm,
        grid_nx: stat.grid().nx,
        grid_ny: stat.grid().ny,
        cells_nonfinite: stat.n_nonfinite_cells() as u32,
        occupancy_s: stat.occupancy().occupancy_s.clone(),
        rate_maps,
        rate_maps_a,
        rate_maps_b,
        min_shift_frames: min_shift_frames.max(1),
        min_shift_s: shift.s,
        min_shift_note: shift.note,
        n_shuffles: params.null.n_shuffles,
        plan_hash: plan.hash(),
        information: shuffled.observed_of(STAT_INFORMATION),
        information_p,
        information_p_adj,
        information_bias_corrected: bias_corrected(STAT_INFORMATION),
        stability: shuffled.observed_of(STAT_STABILITY),
        stability_p,
        stability_p_adj,
        stability_bias_corrected: bias_corrected(STAT_STABILITY),
        field_ratio: shuffled.observed_of(STAT_FIELDS),
        field_p,
        field_p_adj,
        field_bias_corrected: bias_corrected(STAT_FIELDS),
        n_frames_used,
        n_events_used,
        is_place,
        fields,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::params::MinShiftRule;
    use crate::simulate::{simulate, CellGroup, SimSession, SimSpec};
    use proptest::prelude::*;

    fn input(s: &SimSession) -> PlaceInput<'_> {
        PlaceInput {
            activity: &s.activity,
            n_cells: s.n_cells,
            fs_hz: s.fs_hz,
            x_cm: &s.x_cm,
            y_cm: &s.y_cm,
            moving: &s.moving,
            arena: s.arena,
        }
    }

    fn small(seed: u64, groups: Vec<CellGroup>, duration_s: f64) -> SimSession {
        simulate(&SimSpec {
            seed,
            fs_hz: 10.0,
            duration_s,
            groups,
            ..SimSpec::default()
        })
    }

    fn params(n_shuffles: u32) -> CabanaParams {
        let mut p = CabanaParams::default();
        p.null.n_shuffles = n_shuffles;
        p.null.min_shift_rule = MinShiftRule::Fixed;
        p.null.min_shift_s = 10.0;
        p.preprocess.grid.bin_cm = 5.0;
        p.place.stability_block_s = 20.0;
        p
    }

    fn go(s: &SimSession, p: &CabanaParams) -> PlaceResult {
        analyze(&input(s), p, 1, &mut |_| Control::Continue).unwrap()
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(24))]
        #[test]
        fn a_shift_equals_the_rolled_activity_bit_for_bit(
            seed in 0u64..1000,
            shift_frac in 0.0f64..1.0,
            sigma in prop_oneof![Just(0.0), Just(4.0)],
            interleaved in any::<bool>(),
        ) {
            let s = small(seed, vec![CellGroup { n: 2, gain: 3.0 }], 120.0);
            let n = s.x_cm.len();
            let mut place = params(1).place;
            place.smooth_sigma_cm = sigma;
            if !interleaved {
                place.stability_split = StabilitySplit::FirstSecondHalf;
            }
            let k = ((shift_frac * n as f64) as usize).min(n - 1);
            let stat = PlaceStatistic::new(&input(&s), &place, 5.0, sigma).unwrap();
            let rolled: Vec<f64> = s
                .activity
                .chunks_exact(n)
                .flat_map(|row| (0..n).map(move |t| row[(t + n - k) % n]))
                .collect();
            let mut ri = input(&s);
            ri.activity = &rolled;
            let rstat = PlaceStatistic::new(&ri, &place, 5.0, sigma).unwrap();
            let (mut a, mut b) = ([0.0; 3], [0.0; 3]);
            let (mut sa, mut sb) = (stat.scratch(), rstat.scratch());
            for c in 0..s.n_cells {
                stat.eval(c, k as u32, &mut sa, &mut a);
                rstat.eval(c, 0, &mut sb, &mut b);
                prop_assert_eq!(a[0].to_bits(), b[0].to_bits());
                prop_assert_eq!(a[1].to_bits(), b[1].to_bits());
                prop_assert_eq!(a[2].to_bits(), b[2].to_bits());
            }
        }
    }

    /// A 2 × 2 arena of 1 cm bins, 8 frames of 0.5 s, always running:
    /// frames 0–3 in bin 0, 4–5 in bin 1, 6 in bin 2, 7 in bin 3.
    fn tiny(activity: &[f64]) -> PlaceStatistic {
        let x = [0.5, 0.5, 0.5, 0.5, 1.5, 1.5, 0.5, 1.5];
        let y = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1.5, 1.5];
        let input = PlaceInput {
            activity,
            n_cells: activity.len() / 8,
            fs_hz: 2.0,
            x_cm: &x,
            y_cm: &y,
            moving: &[1; 8],
            arena: Arena {
                x_min_cm: 0.0,
                x_max_cm: 2.0,
                y_min_cm: 0.0,
                y_max_cm: 2.0,
            },
        };
        let place = Place {
            min_occupancy_s: 0.0,
            ..Place::default()
        };
        PlaceStatistic::new(&input, &place, 1.0, 0.0).unwrap()
    }

    #[test]
    fn analytic_information_through_the_pipeline() {
        // Row 0: activity 1 in every frame, a uniform rate: 0 bits.
        // Row 1: activity only while in bin 1 (frames 4, 5), whose share of
        // the occupancy is 2/8: log2(8/2) = 2 bits.
        let mut a = vec![1.0; 8];
        a.extend([0.0, 0.0, 0.0, 0.0, 3.0, 1.0, 0.0, 0.0]);
        let stat = tiny(&a);
        assert_eq!(stat.occupancy().occupancy_s, vec![2.0, 1.0, 0.5, 0.5]);
        let mut s = stat.scratch();
        let mut out = [0.0; 3];
        stat.eval(0, 0, &mut s, &mut out);
        assert!(out[STAT_INFORMATION].abs() < 1e-15, "{}", out[0]);
        stat.eval(1, 0, &mut s, &mut out);
        assert!((out[STAT_INFORMATION] - 2.0).abs() < 1e-15, "{}", out[0]);
    }

    #[test]
    fn strong_place_cells_are_found_and_untuned_ones_mostly_not() {
        let s = small(
            3,
            vec![
                CellGroup { n: 20, gain: 0.0 },
                CellGroup { n: 10, gain: 20.0 },
            ],
            900.0,
        );
        let r = go(&s, &params(199));
        let found = r.is_place[20..].iter().filter(|&&b| b).count();
        assert!(found >= 8, "{found} of 10 planted cells");
        let false_pos = r.is_place[..20].iter().filter(|&&b| b).count();
        assert!(false_pos <= 2, "{false_pos} of 20 untuned cells");
        // The planted cells carry more information than the untuned ones.
        let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
        assert!(mean(&r.information[20..]) > 2.0 * mean(&r.information[..20]));
        assert!(r.fields[20..].iter().filter(|f| !f.is_empty()).count() >= 8);
        // Bias-corrected information is near 0 for untuned cells.
        let bc = &r.information_bias_corrected;
        assert!(mean(&bc[..20]).abs() < 0.2 * mean(&bc[20..]));
        assert_eq!(r.n_events_used.len(), 30);
        let moving = s.moving.iter().filter(|&&m| m == 1).count() as u32;
        assert!(r.n_frames_used > 0 && r.n_frames_used <= moving);
    }

    #[test]
    fn every_correction_runs_and_orders_as_expected() {
        let s = small(
            4,
            vec![CellGroup { n: 6, gain: 0.0 }, CellGroup { n: 4, gain: 4.0 }],
            600.0,
        );
        let mut p = params(99);
        let mut adj = Vec::new();
        for c in [
            Correction::None,
            Correction::BenjaminiHochberg,
            Correction::Bonferroni,
        ] {
            p.place.correction = c;
            let r = go(&s, &p);
            assert_eq!(r.information_p_adj.len(), 10);
            adj.push(r);
        }
        // Raw p is the same under every correction.
        assert_eq!(adj[0].information_p, adj[2].information_p);
        for c in 0..10 {
            let raw = adj[0].information_p_adj[c];
            assert!(adj[1].information_p_adj[c] >= raw);
            assert!(adj[2].information_p_adj[c] >= adj[1].information_p_adj[c] - 1e-12);
        }
    }

    #[test]
    fn non_finite_cells_and_bad_inputs() {
        let mut s = small(5, vec![CellGroup { n: 2, gain: 0.0 }], 120.0);
        s.activity[3] = f64::NAN;
        let r = go(&s, &params(19));
        assert!(r.information[0].is_nan() && r.information_p[0].is_nan());
        assert!(!r.is_place[0]);
        assert!(r.information[1].is_finite());
        let mut bad = input(&s);
        bad.n_cells = 3;
        assert!(matches!(
            analyze(&bad, &params(19), 1, &mut |_| Control::Continue),
            Err(PlaceError::Input(_))
        ));
        let mut p = params(19);
        p.null.min_shift_rule = MinShiftRule::Fixed;
        p.null.min_shift_s = 1000.0;
        assert!(matches!(
            analyze(&input(&s), &p, 1, &mut |_| Control::Continue),
            Err(PlaceError::Plan(_))
        ));
        assert_eq!(
            analyze(&input(&s), &params(19), 1, &mut |_| Control::Cancel),
            Err(PlaceError::Cancelled)
        );
    }

    #[test]
    fn negative_samples_refuse_the_run() {
        let s = small(6, vec![CellGroup { n: 2, gain: 3.0 }], 120.0);
        let shifted: Vec<f64> = s
            .activity
            .iter()
            .map(|&v| if v == 0.0 { -0.5 } else { v })
            .collect();
        let zeros = s.activity.iter().filter(|&&v| v == 0.0).count() as u64;
        let mut i = input(&s);
        i.activity = &shifted;
        let e = analyze(&i, &params(19), 1, &mut |_| Control::Continue).unwrap_err();
        let PlaceError::Input(m) = e else {
            panic!("{e}")
        };
        assert!(m.starts_with(&format!("{zeros} samples in ")), "{m}");
        assert!(m.contains("deconvolved events"), "{m}");
        assert_eq!(negative_samples(&s.activity, s.x_cm.len()).0, 0);
    }
}
