//! The streaming shuffle engine of shift nulls.
//!
//! A [`ShiftStatistic`] gives, for one cell and one shift of its activity
//! against the behaviour, the values of a few statistics. The engine
//! evaluates the observed values (shift 0) and every surrogate of a slice of
//! the plan, and accumulates [`NullCounts`] and [`NullMoments`] per cell and
//! statistic as it goes; the null values themselves are kept only on request.
//!
//! A run covers any range of cells and any contiguous slice of the plan, so
//! workers can split either. Counts add: [`ShuffleRun::append_surrogates`]
//! joins consecutive plan slices and [`ShuffleRun::concat_cells`] joins cell
//! ranges, and either merge equals the one-piece run exactly (the moments of
//! joined plan slices to rounding, see [`NullMoments::merge`]). Between batches
//! of surrogates the engine reports progress and may be cancelled.

use std::fmt;
use std::ops::Range;

use crate::stats::{p_value, NullCounts, NullMoments, Tail};

/// Statistics of one cell under a shift of its activity.
pub trait ShiftStatistic {
    /// Per-thread working memory of [`ShiftStatistic::eval`].
    type Scratch;
    /// Cells the statistic is defined for.
    fn n_cells(&self) -> usize;
    /// Statistics per cell.
    fn n_stats(&self) -> usize;
    /// Fresh working memory.
    fn scratch(&self) -> Self::Scratch;
    /// Writes the `n_stats` values of `cell` with its activity rolled by
    /// `shift` frames against the behaviour into `out`. Shift 0 is the
    /// observed alignment; a value may be `NaN` (not defined).
    fn eval(&self, cell: usize, shift: u32, scratch: &mut Self::Scratch, out: &mut [f64]);
}

/// What the engine reports between batches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Progress {
    /// Surrogates of the slice evaluated for every cell of the run.
    pub done: u32,
    /// Surrogates in the slice.
    pub total: u32,
}

/// The caller's answer to a progress report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Control {
    /// Go on with the next batch.
    Continue,
    /// Stop: the run returns [`Cancelled`].
    Cancel,
}

/// The run was cancelled by its progress hook.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cancelled;

impl fmt::Display for Cancelled {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the shuffle run was cancelled")
    }
}

impl std::error::Error for Cancelled {}

/// Two runs that do not join.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MergeError(pub String);

impl fmt::Display for MergeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the shuffle runs do not join: {}", self.0)
    }
}

impl std::error::Error for MergeError {}

/// A slice of the plan to run.
#[derive(Clone, Copy, Debug)]
pub struct PlanSlice<'a> {
    /// The shifts of the slice's surrogates, frames.
    pub shifts: &'a [u32],
    /// Index in the whole plan of `shifts[0]`.
    pub first: u32,
}

/// What a run keeps and how often it reports.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunOptions {
    /// Surrogates between two progress reports (at least 1). It changes
    /// nothing in the results.
    pub batch: u32,
    /// Keep every surrogate's value of every statistic of every cell, for
    /// analyses that read the whole null distribution (the PETH's simulation
    /// band, threshold and latency). Off by default: it costs
    /// `cells x statistics x surrogates` `f64`s of memory, where the counts
    /// alone cost a constant per cell and statistic.
    pub keep_null: bool,
}

/// The outcome of a run over a range of cells and a slice of the plan.
#[derive(Clone, Debug, PartialEq)]
pub struct ShuffleRun {
    /// Cells covered.
    pub cells: Range<usize>,
    /// Surrogates covered (indices into the whole plan).
    pub surrogates: Range<u32>,
    /// Statistics per cell.
    pub n_stats: usize,
    /// Observed values, `[cell][stat]`.
    pub observed: Vec<f64>,
    /// Null counts against the observed values, `[cell][stat]`.
    pub counts: Vec<NullCounts>,
    /// Mean and standard deviation of the finite null values, `[cell][stat]`.
    pub moments: Vec<NullMoments>,
    /// Null values, `[cell][stat][surrogate]`, when `keep_null` was set.
    pub null: Option<Vec<f64>>,
}

/// Runs the surrogates of `plan` for `cells` of `stat`.
pub fn run<S: ShiftStatistic>(
    stat: &S,
    cells: Range<usize>,
    plan: PlanSlice<'_>,
    options: RunOptions,
    on_batch: &mut dyn FnMut(Progress) -> Control,
) -> Result<ShuffleRun, Cancelled> {
    let k = stat.n_stats();
    let n_cells = cells.len();
    let n_sur = plan.shifts.len();
    let mut scratch = stat.scratch();
    let mut observed = vec![0.0; n_cells * k];
    for (i, c) in cells.clone().enumerate() {
        stat.eval(c, 0, &mut scratch, &mut observed[i * k..(i + 1) * k]);
    }
    let mut counts = vec![NullCounts::default(); n_cells * k];
    let mut moments = vec![NullMoments::default(); n_cells * k];
    let mut null = options
        .keep_null
        .then(|| vec![f64::NAN; n_cells * k * n_sur]);
    let mut values = vec![0.0; k];
    let batch = options.batch.max(1) as usize;
    let total = n_sur as u32;
    if on_batch(Progress { done: 0, total }) == Control::Cancel {
        return Err(Cancelled);
    }
    let mut start = 0;
    while start < n_sur {
        let end = (start + batch).min(n_sur);
        for (i, c) in cells.clone().enumerate() {
            for (s, &shift) in plan.shifts[start..end].iter().enumerate() {
                stat.eval(c, shift, &mut scratch, &mut values);
                for (j, &v) in values.iter().enumerate() {
                    counts[i * k + j].push(observed[i * k + j], v);
                    moments[i * k + j].push(v);
                    if let Some(null) = null.as_mut() {
                        null[(i * k + j) * n_sur + start + s] = v;
                    }
                }
            }
        }
        start = end;
        if on_batch(Progress {
            done: end as u32,
            total,
        }) == Control::Cancel
        {
            return Err(Cancelled);
        }
    }
    Ok(ShuffleRun {
        cells,
        surrogates: plan.first..plan.first + total,
        n_stats: k,
        observed,
        counts,
        moments,
        null,
    })
}

/// Statistics of one cell under relabelled behavior: the nulls that move the
/// behavior and keep the neural data (the bout shuffle).
pub trait RelabelStatistic {
    /// The behavior of one surrogate, as the statistic reads it.
    type Labels;
    /// Per-thread working memory of [`RelabelStatistic::eval`].
    type Scratch;
    /// Cells the statistic is defined for.
    fn n_cells(&self) -> usize;
    /// Statistics per cell.
    fn n_stats(&self) -> usize;
    /// Fresh working memory.
    fn scratch(&self) -> Self::Scratch;
    /// The observed behavior (`None`) or that of surrogate `i` of the plan.
    fn labels(&self, surrogate: Option<u32>) -> Self::Labels;
    /// Writes the `n_stats` values of `cell` under `labels` into `out`.
    fn eval(
        &self,
        cell: usize,
        labels: &Self::Labels,
        scratch: &mut Self::Scratch,
        out: &mut [f64],
    );
}

/// Runs surrogates `surrogates` (indices into the plan) of `stat` for
/// `cells`: [`run`] for a statistic that relabels the behavior. Each
/// surrogate's labels are made once and read by every cell; the results
/// are laid out as [`run`]'s and merge with them the same way.
pub fn run_relabel<S: RelabelStatistic>(
    stat: &S,
    cells: Range<usize>,
    surrogates: Range<u32>,
    options: RunOptions,
    on_batch: &mut dyn FnMut(Progress) -> Control,
) -> Result<ShuffleRun, Cancelled> {
    let k = stat.n_stats();
    let n_cells = cells.len();
    let n_sur = surrogates.len();
    let mut scratch = stat.scratch();
    let mut observed = vec![0.0; n_cells * k];
    let labels = stat.labels(None);
    for (i, c) in cells.clone().enumerate() {
        stat.eval(c, &labels, &mut scratch, &mut observed[i * k..(i + 1) * k]);
    }
    let mut counts = vec![NullCounts::default(); n_cells * k];
    let mut moments = vec![NullMoments::default(); n_cells * k];
    let mut null = options
        .keep_null
        .then(|| vec![f64::NAN; n_cells * k * n_sur]);
    let mut values = vec![0.0; k];
    let batch = options.batch.max(1) as usize;
    let total = n_sur as u32;
    if on_batch(Progress { done: 0, total }) == Control::Cancel {
        return Err(Cancelled);
    }
    for (s, sur) in surrogates.clone().enumerate() {
        let labels = stat.labels(Some(sur));
        for (i, c) in cells.clone().enumerate() {
            stat.eval(c, &labels, &mut scratch, &mut values);
            for (j, &v) in values.iter().enumerate() {
                counts[i * k + j].push(observed[i * k + j], v);
                moments[i * k + j].push(v);
                if let Some(null) = null.as_mut() {
                    null[(i * k + j) * n_sur + s] = v;
                }
            }
        }
        let done = s + 1;
        if (done % batch == 0 || done == n_sur)
            && on_batch(Progress {
                done: done as u32,
                total,
            }) == Control::Cancel
        {
            return Err(Cancelled);
        }
    }
    Ok(ShuffleRun {
        cells,
        surrogates,
        n_stats: k,
        observed,
        counts,
        moments,
        null,
    })
}

impl ShuffleRun {
    fn n_sur(&self) -> usize {
        self.surrogates.len()
    }

    /// The p-values of statistic `stat`, one per cell.
    pub fn p_values(&self, stat: usize, tail: Tail) -> Vec<f64> {
        self.counts
            .iter()
            .skip(stat)
            .step_by(self.n_stats)
            .map(|&c| p_value(c, tail))
            .collect()
    }

    /// The kept null values of `stat` for the run's `i`-th cell, one per
    /// surrogate in plan order; `None` unless the run set `keep_null`.
    pub fn null_of(&self, i: usize, stat: usize) -> Option<&[f64]> {
        let n = self.n_sur();
        let at = (i * self.n_stats + stat) * n;
        self.null.as_ref().map(|v| &v[at..at + n])
    }

    /// The mean of the finite null values of statistic `stat`, one per cell (`NaN` without any).
    pub fn null_mean(&self, stat: usize) -> Vec<f64> {
        self.moments_of(stat).map(NullMoments::mean).collect()
    }

    /// The sample standard deviation of the null values of statistic `stat`, one per cell.
    pub fn null_sd(&self, stat: usize) -> Vec<f64> {
        self.moments_of(stat).map(NullMoments::sd).collect()
    }

    fn moments_of(&self, stat: usize) -> impl Iterator<Item = &NullMoments> {
        self.moments.iter().skip(stat).step_by(self.n_stats)
    }

    /// The observed values of statistic `stat`, one per cell.
    pub fn observed_of(&self, stat: usize) -> Vec<f64> {
        self.observed
            .iter()
            .skip(stat)
            .step_by(self.n_stats)
            .copied()
            .collect()
    }

    /// This run followed by `next`, the run of the same cells over the plan
    /// slice that starts where this one ends.
    pub fn append_surrogates(self, next: ShuffleRun) -> Result<ShuffleRun, MergeError> {
        if next.cells != self.cells || next.n_stats != self.n_stats {
            return Err(MergeError("different cells or statistics".into()));
        }
        if next.surrogates.start != self.surrogates.end {
            return Err(MergeError("the plan slices are not consecutive".into()));
        }
        let same_obs = self
            .observed
            .iter()
            .zip(&next.observed)
            .all(|(a, b)| a.to_bits() == b.to_bits());
        if !same_obs {
            return Err(MergeError("different observed values".into()));
        }
        let null = match (&self.null, &next.null) {
            (Some(a), Some(b)) => {
                let (na, nb) = (self.n_sur(), next.n_sur());
                let tests = self.observed.len();
                let mut v = Vec::with_capacity(tests * (na + nb));
                for t in 0..tests {
                    v.extend_from_slice(&a[t * na..(t + 1) * na]);
                    v.extend_from_slice(&b[t * nb..(t + 1) * nb]);
                }
                Some(v)
            }
            (None, None) => None,
            _ => return Err(MergeError("only one run kept its null".into())),
        };
        let counts = self
            .counts
            .iter()
            .zip(&next.counts)
            .map(|(a, b)| a.merge(*b))
            .collect();
        let moments = self
            .moments
            .iter()
            .zip(&next.moments)
            .map(|(a, b)| a.merge(*b))
            .collect();
        Ok(ShuffleRun {
            cells: self.cells,
            surrogates: self.surrogates.start..next.surrogates.end,
            n_stats: self.n_stats,
            observed: self.observed,
            counts,
            moments,
            null,
        })
    }

    /// The runs of consecutive cell ranges over the same plan slice, as one.
    pub fn concat_cells(parts: Vec<ShuffleRun>) -> Result<ShuffleRun, MergeError> {
        let mut it = parts.into_iter();
        let mut acc = it.next().ok_or_else(|| MergeError("no runs".into()))?;
        for p in it {
            if p.surrogates != acc.surrogates || p.n_stats != acc.n_stats {
                return Err(MergeError("different plan slices or statistics".into()));
            }
            if p.cells.start != acc.cells.end {
                return Err(MergeError("the cell ranges are not consecutive".into()));
            }
            match (acc.null.as_mut(), p.null) {
                (Some(a), Some(b)) => a.extend(b),
                (None, None) => {}
                _ => return Err(MergeError("only one run kept its null".into())),
            }
            acc.cells.end = p.cells.end;
            acc.observed.extend(p.observed);
            acc.counts.extend(p.counts);
            acc.moments.extend(p.moments);
        }
        Ok(acc)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// Statistic 0: the activity at behaviour frame 0; statistic 1: its negative.
    struct Probe {
        x: Vec<Vec<f64>>,
    }

    impl ShiftStatistic for Probe {
        type Scratch = ();
        fn n_cells(&self) -> usize {
            self.x.len()
        }
        fn n_stats(&self) -> usize {
            2
        }
        fn scratch(&self) {}
        fn eval(&self, cell: usize, shift: u32, _: &mut (), out: &mut [f64]) {
            let x = &self.x[cell];
            let n = x.len();
            let v = x[(n - shift as usize) % n];
            out[0] = v;
            out[1] = -v;
        }
    }

    /// The probe read through relabelling: surrogate `i` is the shift
    /// `shifts[i]`, so the relabel run must equal the shift run.
    struct Relabel<'a>(&'a Probe, &'a [u32]);

    impl RelabelStatistic for Relabel<'_> {
        type Labels = u32;
        type Scratch = ();
        fn n_cells(&self) -> usize {
            self.0.n_cells()
        }
        fn n_stats(&self) -> usize {
            2
        }
        fn scratch(&self) {}
        fn labels(&self, i: Option<u32>) -> u32 {
            i.map_or(0, |i| self.1[i as usize])
        }
        fn eval(&self, cell: usize, shift: &u32, s: &mut (), out: &mut [f64]) {
            self.0.eval(cell, *shift, s, out);
        }
    }

    #[test]
    fn a_relabel_run_equals_the_shift_run_it_mirrors() {
        let p = Probe {
            x: vec![vec![3.0, 1.0, 4.0, 1.0, 5.0], vec![9.0, 2.0, 6.0, 5.0, 3.0]],
        };
        let shifts = [1, 2, 3, 4, 2, 1, 3];
        let opts = RunOptions {
            batch: 3,
            keep_null: true,
        };
        let mut reports = Vec::new();
        let r = run_relabel(&Relabel(&p, &shifts), 0..2, 0..7, opts, &mut |pr| {
            reports.push(pr.done);
            Control::Continue
        })
        .unwrap();
        assert_eq!(r, go_with(&p, 0..2, &shifts, 0, true));
        assert_eq!(reports, [0, 3, 6, 7]);
        let cancelled = run_relabel(&Relabel(&p, &shifts), 0..2, 0..7, opts, &mut |pr| {
            if pr.done >= 3 {
                Control::Cancel
            } else {
                Control::Continue
            }
        });
        assert_eq!(cancelled, Err(Cancelled));
    }

    fn go(p: &Probe, cells: Range<usize>, shifts: &[u32], first: u32) -> ShuffleRun {
        go_with(p, cells, shifts, first, false)
    }

    fn go_with(
        p: &Probe,
        cells: Range<usize>,
        shifts: &[u32],
        first: u32,
        keep_null: bool,
    ) -> ShuffleRun {
        run(
            p,
            cells,
            PlanSlice { shifts, first },
            RunOptions {
                batch: 3,
                keep_null,
            },
            &mut |_| Control::Continue,
        )
        .unwrap()
    }

    #[test]
    fn counts_known_answer() {
        let p = Probe {
            x: vec![vec![5.0, 1.0, 9.0, 5.0, f64::NAN]],
        };
        // Shifts 1..=4 put x[4], x[3], x[2], x[1] at frame 0: NaN, 5, 9, 1.
        let r = go_with(&p, 0..1, &[1, 2, 3, 4], 0, true);
        assert_eq!(r.observed, vec![5.0, -5.0]);
        assert_eq!(
            r.counts[0],
            NullCounts {
                ge: 2,
                le: 2,
                n_valid: 3
            }
        );
        assert_eq!(r.p_values(0, Tail::Upper), vec![0.75]);
        assert_eq!(r.null_mean(0), vec![5.0]);
        assert_eq!(r.null_sd(1), vec![4.0]);
        assert_eq!(r.null_of(0, 0).unwrap()[2], 9.0);
        assert!(go(&p, 0..1, &[1, 2, 3, 4], 0).null_of(0, 0).is_none());
    }

    #[test]
    fn cancellation_stops_between_batches() {
        let p = Probe {
            x: vec![vec![1.0; 10]],
        };
        let mut seen = Vec::new();
        let out = run(
            &p,
            0..1,
            PlanSlice {
                shifts: &[1, 2, 3, 4, 5, 6, 7],
                first: 0,
            },
            RunOptions {
                batch: 3,
                keep_null: false,
            },
            &mut |pr| {
                seen.push(pr.done);
                if pr.done >= 3 {
                    Control::Cancel
                } else {
                    Control::Continue
                }
            },
        );
        assert_eq!(out, Err(Cancelled));
        assert_eq!(seen, vec![0, 3]);
    }

    proptest! {
        #[test]
        fn slices_merge_to_the_whole(
            data in proptest::collection::vec(proptest::collection::vec(-5i32..5, 12), 1..5),
            cut_plan in 0usize..9,
            cut_cells_frac in 0.0f64..1.0,
        ) {
            let p = Probe { x: data.iter().map(|r| r.iter().map(|&v| f64::from(v)).collect()).collect() };
            let n = p.x.len();
            let shifts: Vec<u32> = (1..=8).collect();
            let whole = go(&p, 0..n, &shifts, 0);
            let a = go(&p, 0..n, &shifts[..cut_plan.min(8)], 0);
            let b = go(&p, 0..n, &shifts[cut_plan.min(8)..], cut_plan.min(8) as u32);
            let mut joined = a.append_surrogates(b).unwrap();
            for (m, w) in joined.moments.iter().zip(&whole.moments) {
                prop_assert_eq!(m.n, w.n);
                prop_assert!((m.mean - w.mean).abs() < 1e-12 && (m.m2 - w.m2).abs() < 1e-9);
            }
            joined.moments.clone_from(&whole.moments);
            prop_assert_eq!(&joined, &whole);
            let cut = ((cut_cells_frac * n as f64) as usize).min(n);
            let parts = vec![go(&p, 0..cut, &shifts, 0), go(&p, cut..n, &shifts, 0)];
            prop_assert_eq!(&ShuffleRun::concat_cells(parts).unwrap(), &whole);
        }
    }
}
