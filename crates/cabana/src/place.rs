//! The place-cell analysis: spatial information and map stability of every
//! cell, each tested against the circular-shift null, corrected across cells
//! and combined into a place-cell call.
//!
//! Inputs are per frame: activity (cells × frames, cell-major), position
//! (cm) and a moving mask (the preprocessing speed mask, `preprocess::speed_mask`),
//! with a uniform frame rate. Frames that are not moving or are off the grid
//! are in no bin. The activity is read as
//! non-negative: a negative sample (a continuous trace's noise below its
//! baseline) counts as 0, for the observed and every null map alike. A cell
//! with any non-finite sample gets `NaN` statistics and is never a place cell.
//!
//! Both statistics come from one shifted pass per cell and surrogate: the
//! binned sums of the two stability halves, whose sum is the full map's.
//! The halves and the bins are defined on behaviour frames, so a shift moves
//! only the activity.

use std::fmt;

use crate::kernels::folds::{contiguous_fold, first_second_half, interleaved_half};
use crate::kernels::grid::{frame_labels, occupancy_frames, Arena, Grid, GridError, NO_BIN};
use crate::kernels::ratemap::OccupancyMap;
use crate::kernels::smooth::Kernel;
use crate::kernels::sums::{shifted_binned_sums, SparseTrace};
use crate::metrics::fields::{place_fields, PlaceField};
use crate::metrics::{map_correlation, skaggs_information};
use crate::nullplan::{circular_shift_plan, CircularSpec, PlanError};
use crate::params::{CabanaParams, Correction, Place, PlaceRule, Smoothing, StabilitySplit};
use crate::rng::{stream, StreamKind};
use crate::shuffle::{run, Cancelled, Control, PlanSlice, Progress, RunOptions, ShiftStatistic};
use crate::stats::{benjamini_hochberg, bonferroni, Tail};

/// Index of the spatial information among the statistics of [`PlaceStatistic`].
pub const STAT_INFORMATION: usize = 0;
/// Index of the map stability among the statistics of [`PlaceStatistic`].
pub const STAT_STABILITY: usize = 1;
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
    Ok(())
}

/// The cell's activity as the analysis reads it: negative samples are 0;
/// `None` when a sample is not finite.
fn read_cell(x: &[f64]) -> Option<SparseTrace> {
    if x.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let clipped: Vec<f64> = x.iter().map(|&v| v.max(0.0)).collect();
    Some(SparseTrace::from_dense(&clipped))
}

/// The bins of every frame (not-moving frames are in no bin).
fn labels_of(input: &PlaceInput<'_>, grid: &Grid) -> Vec<i32> {
    frame_labels(grid, input.x_cm, input.y_cm, input.moving)
}

/// The place statistics of a set of cells, ready to evaluate under any shift:
/// a [`ShiftStatistic`] with information ([`STAT_INFORMATION`]) and
/// stability ([`STAT_STABILITY`]).
#[derive(Clone, Debug)]
pub struct PlaceStatistic {
    traces: Vec<Option<SparseTrace>>,
    /// `bin + half · n_bins` per behaviour frame, or [`NO_BIN`].
    half_labels: Vec<i32>,
    grid: Grid,
    kernel: Option<Kernel>,
    full: OccupancyMap,
    halves: [OccupancyMap; 2],
}

/// Working memory of [`PlaceStatistic::eval`].
#[derive(Clone, Debug)]
pub struct PlaceScratch {
    sums: Vec<f64>,
    full: Vec<f64>,
    masked: Vec<f64>,
    tmp: Vec<f64>,
    rate: Vec<f64>,
    rate_a: Vec<f64>,
    rate_b: Vec<f64>,
}

impl PlaceStatistic {
    /// The statistic of `input`'s cells with Gaussian smoothing of
    /// `sigma_cm` (0 = none) and the rest of `place`.
    pub fn new(input: &PlaceInput<'_>, place: &Place, sigma_cm: f64) -> Result<Self, PlaceError> {
        check(input)?;
        let grid = Grid::new(input.arena, place.bin_cm).map_err(PlaceError::Grid)?;
        let n = input.n_frames();
        let nb = grid.n_bins();
        let labels = labels_of(input, &grid);
        let block = (place.stability_block_s * input.fs_hz).round().max(1.0) as usize;
        let half_labels: Vec<i32> = labels
            .iter()
            .enumerate()
            .map(|(t, &l)| {
                if l == NO_BIN {
                    return NO_BIN;
                }
                let h = match place.stability_split {
                    StabilitySplit::Interleaved => interleaved_half(t, block),
                    StabilitySplit::FirstSecondHalf => first_second_half(t, n),
                };
                l + (h * nb) as i32
            })
            .collect();
        let frame_s = 1.0 / input.fs_hz;
        let kernel = Kernel::gaussian(sigma_cm / grid.bin_cm);
        let occ2 = occupancy_frames(&half_labels, 2 * nb);
        let occ_full: Vec<u32> = (0..nb).map(|b| occ2[b] + occ2[nb + b]).collect();
        let map = |frames: &[u32]| {
            OccupancyMap::new(
                frames,
                frame_s,
                place.min_occupancy_s,
                kernel.as_ref(),
                grid.nx,
                grid.ny,
            )
        };
        let full = map(&occ_full);
        let halves = [map(&occ2[..nb]), map(&occ2[nb..])];
        let traces = input.activity.chunks_exact(n).map(read_cell).collect();
        Ok(Self {
            traces,
            half_labels,
            grid,
            kernel,
            full,
            halves,
        })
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
        let mut s = self.scratch();
        self.maps(cell, 0, &mut s);
        s.rate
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
        self.full
            .rate_map(&s.full, k, &mut s.masked, &mut s.tmp, &mut s.rate);
        self.halves[0].rate_map(&s.sums[..nb], k, &mut s.masked, &mut s.tmp, &mut s.rate_a);
        self.halves[1].rate_map(&s.sums[nb..], k, &mut s.masked, &mut s.tmp, &mut s.rate_b);
        true
    }
}

impl ShiftStatistic for PlaceStatistic {
    type Scratch = PlaceScratch;

    fn n_cells(&self) -> usize {
        self.traces.len()
    }

    fn n_stats(&self) -> usize {
        2
    }

    fn scratch(&self) -> PlaceScratch {
        let nb = self.grid.n_bins();
        PlaceScratch {
            sums: vec![0.0; 2 * nb],
            full: vec![0.0; nb],
            masked: vec![0.0; nb],
            tmp: vec![0.0; nb],
            rate: vec![f64::NAN; nb],
            rate_a: vec![0.0; nb],
            rate_b: vec![0.0; nb],
        }
    }

    fn eval(&self, cell: usize, shift: u32, s: &mut PlaceScratch, out: &mut [f64]) {
        if !self.maps(cell, shift, s) {
            out[STAT_INFORMATION] = f64::NAN;
            out[STAT_STABILITY] = f64::NAN;
            return;
        }
        out[STAT_INFORMATION] = skaggs_information(&s.rate, &self.full.occupancy_s);
        out[STAT_STABILITY] = map_correlation(&s.rate_a, &s.rate_b);
    }
}

/// The cross-validated smoothing width: the candidate (cm) whose maps, built
/// from all folds but one, give the least squared error predicting each cell's
/// activity in the held-out fold, summed over cells and folds. Only held-out
/// frames in a bin valid in the training maps are scored; that set does not
/// depend on the width, so the candidates are compared on the same frames.
/// Ties go to the narrower width. Folds are `folds` contiguous parts of the
/// session.
pub fn cross_validated_sigma(
    input: &PlaceInput<'_>,
    place: &Place,
    candidates_cm: &[f64],
    folds: usize,
) -> Result<f64, PlaceError> {
    check(input)?;
    let mut cands: Vec<f64> = candidates_cm
        .iter()
        .copied()
        .filter(|c| c.is_finite() && *c >= 0.0)
        .collect();
    if cands.is_empty() || folds < 2 {
        return Err(PlaceError::Input(
            "cross-validated smoothing needs a candidate width and two folds".into(),
        ));
    }
    cands.sort_by(f64::total_cmp);
    let grid = Grid::new(input.arena, place.bin_cm).map_err(PlaceError::Grid)?;
    let n = input.n_frames();
    let nb = grid.n_bins();
    let frame_s = 1.0 / input.fs_hz;
    let labels = labels_of(input, &grid);
    let traces: Vec<Option<SparseTrace>> = input.activity.chunks_exact(n).map(read_cell).collect();
    let mut errors = vec![0.0; cands.len()];
    let mut sums = vec![0.0; nb];
    let (mut masked, mut tmp, mut rate) = (vec![0.0; nb], vec![0.0; nb], vec![0.0; nb]);
    for f in 0..folds {
        let fold_of = |t: usize| contiguous_fold(t, n, folds);
        let train: Vec<i32> = (0..n)
            .map(|t| if fold_of(t) == f { NO_BIN } else { labels[t] })
            .collect();
        let test_frames: Vec<u32> = {
            let mut c = vec![0u32; nb];
            for t in 0..n {
                if fold_of(t) == f && labels[t] >= 0 {
                    c[labels[t] as usize] += 1;
                }
            }
            c
        };
        let train_occ = occupancy_frames(&train, nb);
        for (ci, &sigma) in cands.iter().enumerate() {
            let kernel = Kernel::gaussian(sigma / grid.bin_cm);
            let occ = OccupancyMap::new(
                &train_occ,
                frame_s,
                place.min_occupancy_s,
                kernel.as_ref(),
                grid.nx,
                grid.ny,
            );
            for trace in traces.iter().flatten() {
                shifted_binned_sums(trace, &train, 0, &mut sums);
                occ.rate_map(&sums, kernel.as_ref(), &mut masked, &mut tmp, &mut rate);
                // Σ_t (x_t − p_t)² over the scored frames, without the
                // width-independent Σ x_t²: Σ_b m_b p_b² − 2 Σ_t x_t p_t.
                let mut e = 0.0;
                for b in 0..nb {
                    if occ.valid[b] {
                        let p = rate[b] * frame_s;
                        e += f64::from(test_frames[b]) * p * p;
                    }
                }
                for (&t, &x) in trace.frames.iter().zip(&trace.values) {
                    let t = t as usize;
                    if fold_of(t) == f && labels[t] >= 0 && occ.valid[labels[t] as usize] {
                        e -= 2.0 * x * rate[labels[t] as usize] * frame_s;
                    }
                }
                errors[ci] += e;
            }
        }
    }
    let best = (0..cands.len())
        .min_by(|&a, &b| errors[a].total_cmp(&errors[b]).then(a.cmp(&b)))
        .unwrap_or(0);
    Ok(cands[best])
}

/// The place-cell results of one session.
#[derive(Clone, Debug, PartialEq)]
pub struct PlaceResult {
    /// Smoothing width used, cm.
    pub sigma_cm: f64,
    /// Smallest shift of the null plan, frames.
    pub min_shift_frames: u32,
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
    /// Map stability per cell (correlation of the two halves' maps).
    pub stability: Vec<f64>,
    /// Its p-value per cell.
    pub stability_p: Vec<f64>,
    /// Its p-value corrected across cells.
    pub stability_p_adj: Vec<f64>,
    /// Whether each cell passes the place-cell rule.
    pub is_place: Vec<bool>,
    /// Place fields of each cell's observed map.
    pub fields: Vec<Vec<PlaceField>>,
}

/// `p` corrected across its cells by `correction`; min-p takes the kept
/// null of statistic `stat` from `shuffled`.
fn correct(
    correction: Correction,
    p: &[f64],
    shuffled: &crate::shuffle::ShuffleRun,
    stat: usize,
) -> Result<Vec<f64>, PlaceError> {
    Ok(match correction {
        Correction::None => p.to_vec(),
        Correction::Bonferroni => bonferroni(p),
        Correction::BenjaminiHochberg => benjamini_hochberg(p),
        Correction::MinP => shuffled
            .min_p_adjusted(stat, TAIL)
            .ok_or_else(|| PlaceError::Input("min-p needs the kept null".into()))?,
    })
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
    let sigma_cm = match place.smoothing {
        Smoothing::Fixed => place.smooth_sigma_cm,
        Smoothing::CrossValidated => cross_validated_sigma(
            input,
            place,
            &place.smooth_sigma_candidates_cm,
            place.cv_folds as usize,
        )?,
    };
    let stat = PlaceStatistic::new(input, place, sigma_cm)?;
    let min_shift_frames = (params.null.min_shift_s * input.fs_hz).round().max(0.0) as u32;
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
    let correction = params.inference.correction;
    let shuffled = run(
        &stat,
        0..input.n_cells,
        PlanSlice {
            shifts: &plan.shifts,
            first: 0,
        },
        RunOptions {
            batch: 50,
            keep_null: correction == Correction::MinP,
        },
        on_batch,
    )
    .map_err(|_| PlaceError::Cancelled)?;
    let information_p = shuffled.p_values(STAT_INFORMATION, TAIL);
    let stability_p = shuffled.p_values(STAT_STABILITY, TAIL);
    let information_p_adj = correct(correction, &information_p, &shuffled, STAT_INFORMATION)?;
    let stability_p_adj = correct(correction, &stability_p, &shuffled, STAT_STABILITY)?;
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
                &stat.rate_map(c),
                stat.grid(),
                place.field_threshold,
                place.min_field_area_cm2,
            )
        })
        .collect();
    Ok(PlaceResult {
        sigma_cm,
        min_shift_frames: min_shift_frames.max(1),
        n_shuffles: params.null.n_shuffles,
        plan_hash: plan.hash(),
        information: shuffled.observed_of(STAT_INFORMATION),
        information_p,
        information_p_adj,
        stability: shuffled.observed_of(STAT_STABILITY),
        stability_p,
        stability_p_adj,
        is_place,
        fields,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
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
        p.null.min_shift_s = 10.0;
        p.place.bin_cm = 5.0;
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
            let stat = PlaceStatistic::new(&input(&s), &place, sigma).unwrap();
            let rolled: Vec<f64> = s
                .activity
                .chunks_exact(n)
                .flat_map(|row| (0..n).map(move |t| row[(t + n - k) % n]))
                .collect();
            let mut ri = input(&s);
            ri.activity = &rolled;
            let rstat = PlaceStatistic::new(&ri, &place, sigma).unwrap();
            let (mut a, mut b) = ([0.0; 2], [0.0; 2]);
            let (mut sa, mut sb) = (stat.scratch(), rstat.scratch());
            for c in 0..s.n_cells {
                stat.eval(c, k as u32, &mut sa, &mut a);
                rstat.eval(c, 0, &mut sb, &mut b);
                prop_assert_eq!(a[0].to_bits(), b[0].to_bits());
                prop_assert_eq!(a[1].to_bits(), b[1].to_bits());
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
            bin_cm: 1.0,
            min_occupancy_s: 0.0,
            ..Place::default()
        };
        PlaceStatistic::new(&input, &place, 0.0).unwrap()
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
        let mut out = [0.0; 2];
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
            Correction::MinP,
        ] {
            p.inference.correction = c;
            let r = go(&s, &p);
            assert_eq!(r.information_p_adj.len(), 10);
            adj.push(r);
        }
        // Raw p is the same under every correction.
        assert_eq!(adj[0].information_p, adj[3].information_p);
        for c in 0..10 {
            let raw = adj[0].information_p_adj[c];
            assert!(adj[1].information_p_adj[c] >= raw);
            assert!(adj[2].information_p_adj[c] >= adj[1].information_p_adj[c] - 1e-12);
            // Min-p never exceeds Bonferroni (it uses the dependence).
            assert!(adj[3].information_p_adj[c] <= adj[2].information_p_adj[c] + 1e-12);
            assert!(adj[3].information_p_adj[c] >= raw);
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
    fn negative_samples_read_as_zero() {
        let s = small(6, vec![CellGroup { n: 2, gain: 3.0 }], 120.0);
        let shifted: Vec<f64> = s
            .activity
            .iter()
            .map(|&v| if v == 0.0 { -0.5 } else { v })
            .collect();
        let mut i = input(&s);
        let a = go(&s, &params(19));
        i.activity = &shifted;
        let b = analyze(&i, &params(19), 1, &mut |_| Control::Continue).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn cross_validation_prefers_some_smoothing_for_broad_fields() {
        let s = small(7, vec![CellGroup { n: 20, gain: 6.0 }], 900.0);
        let mut place = params(1).place;
        place.bin_cm = 2.5;
        let sigma =
            cross_validated_sigma(&input(&s), &place, &[0.0, 2.0, 4.0, 6.0, 8.0], 5).unwrap();
        assert!(sigma > 0.0, "{sigma}");
        let mut p = params(19);
        p.place.smoothing = Smoothing::CrossValidated;
        assert_eq!(
            go(&s, &p).sigma_cm,
            cross_validated_sigma(&input(&s), &p.place, &p.place.smooth_sigma_candidates_cm, 5)
                .unwrap()
        );
    }
}
