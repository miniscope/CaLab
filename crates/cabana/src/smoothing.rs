//! The width of the place maps' smoothing chosen from held-out data, as the
//! CaBaNA framework does (`AutoSmoothSigma` and `heldout_smoothing_scores` in
//! `cabana/_selectors.py`). It uses no shuffle and no p-value, so the chosen
//! width is a fixed number as far as the tests are concerned.
//!
//! The frames that count (moving, in a bin) are cut into [`N_FOLDS`]
//! contiguous blocks. For each block, the rate maps of every cell are made from
//! the other blocks with each candidate width, and the block is scored with the
//! Poisson scoring rule `Σ x log(λ dt + ε) − λ dt` over its frames in bins
//! valid in training (`ε` is 1e-6 of the cell's mean). Scores add over cells;
//! the mean and standard error over blocks rank the candidates. The chosen
//! width is the smallest within one standard error of the best, which leans
//! toward less smoothing.
//!
//! Smoothing is not chosen by split-half stability: stability keeps rising with
//! the width, while held-out scores penalise over-smoothing.

use crate::kernels::grid::Grid;
use crate::kernels::ratemap::OccupancyMap;
use crate::kernels::smooth::Kernel;

/// Candidate widths, in bins (the framework's defaults).
pub const CANDIDATES_BINS: [f64; 7] = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0];
/// Contiguous blocks of the held-out scoring.
pub const N_FOLDS: usize = 5;
/// The Poisson floor, relative to each cell's mean.
const EPS_REL: f64 = 1e-6;

/// The held-out scores of the candidate widths.
#[derive(Clone, Debug, PartialEq)]
pub struct Heldout {
    /// Mean score over blocks, per candidate; higher is better.
    pub mean: Vec<f64>,
    /// Standard error of the mean over blocks, per candidate.
    pub se: Vec<f64>,
}

impl Heldout {
    /// The index of the best candidate (the first, on a tie).
    pub fn best(&self) -> usize {
        (0..self.mean.len()).fold(0, |b, j| if self.mean[j] > self.mean[b] { j } else { b })
    }

    /// The smallest candidate within one standard error of the best
    /// (candidates in increasing order).
    pub fn one_se(&self) -> usize {
        let b = self.best();
        let floor = self.mean[b] - self.se[b];
        (0..self.mean.len())
            .find(|&j| self.mean[j] >= floor)
            .unwrap_or(b)
    }
}

/// The held-out scores of `candidates_bins` for `n_cells` rows of `activity`
/// (one sample per frame; a cell with a non-finite sample is left out,
/// negative samples read as 0) on the bins `labels` (one per frame, negative
/// = not counted) of `grid`. `Err` says why there is no score.
pub fn heldout_scores(
    activity: &[f64],
    n_cells: usize,
    labels: &[i32],
    grid: &Grid,
    fs: f64,
    min_occupancy_s: f64,
    candidates_bins: &[f64],
) -> Result<Heldout, String> {
    let n = labels.len();
    let (nx, ny) = (grid.nx, grid.ny);
    let nb = nx * ny;
    let counted: Vec<usize> = (0..n).filter(|&t| labels[t] >= 0).collect();
    if counted.len() < 2 * N_FOLDS {
        return Err(format!(
            "only {} frames count, too few for {N_FOLDS} blocks",
            counted.len()
        ));
    }
    let mut fold = vec![usize::MAX; n];
    for (i, &t) in counted.iter().enumerate() {
        fold[t] = i * N_FOLDS / counted.len();
    }
    let mut test_n = vec![vec![0u32; nb]; N_FOLDS];
    for &t in &counted {
        test_n[fold[t]][labels[t] as usize] += 1;
    }
    let total_n: Vec<u32> = (0..nb).map(|b| test_n.iter().map(|f| f[b]).sum()).collect();
    let kernels: Vec<Option<Kernel>> = candidates_bins
        .iter()
        .map(|&s| Kernel::gaussian(s))
        .collect();
    // Training occupancy of each block and candidate: the same for every cell.
    let maps: Vec<Vec<OccupancyMap>> = (0..N_FOLDS)
        .map(|k| {
            let train: Vec<u32> = (0..nb).map(|b| total_n[b] - test_n[k][b]).collect();
            kernels
                .iter()
                .map(|kern| {
                    OccupancyMap::new(&train, 1.0 / fs, min_occupancy_s, kern.as_ref(), nx, ny)
                })
                .collect()
        })
        .collect();
    let dt = 1.0 / fs;
    let mut per_fold = vec![vec![0.0; candidates_bins.len()]; N_FOLDS];
    let (mut tmp, mut lam, mut train_s) = (vec![0.0; nb], vec![0.0; nb], vec![0.0; nb]);
    let mut any_cell = false;
    for x in activity.chunks_exact(n).take(n_cells) {
        if x.iter().any(|v| !v.is_finite()) {
            continue;
        }
        any_cell = true;
        let eps = EPS_REL * (x.iter().map(|&v| v.max(0.0)).sum::<f64>() / n as f64).max(1e-12);
        let mut test_s = vec![vec![0.0; nb]; N_FOLDS];
        for &t in &counted {
            test_s[fold[t]][labels[t] as usize] += x[t].max(0.0);
        }
        let total_s: Vec<f64> = (0..nb).map(|b| test_s.iter().map(|f| f[b]).sum()).collect();
        for k in 0..N_FOLDS {
            for b in 0..nb {
                train_s[b] = total_s[b] - test_s[k][b];
            }
            for (j, kern) in kernels.iter().enumerate() {
                let map = &maps[k][j];
                map.rate_map(&train_s, kern.as_ref(), &mut tmp, &mut lam);
                let mut score = 0.0;
                for b in 0..nb {
                    if map.valid[b] {
                        let mu = lam[b] * dt;
                        score += test_s[k][b] * libm::log(mu + eps) - f64::from(test_n[k][b]) * mu;
                    }
                }
                per_fold[k][j] += score;
            }
        }
    }
    if !any_cell {
        return Err("no cell has only finite samples".into());
    }
    let nf = N_FOLDS as f64;
    let mean: Vec<f64> = (0..candidates_bins.len())
        .map(|j| per_fold.iter().map(|f| f[j]).sum::<f64>() / nf)
        .collect();
    let se = (0..candidates_bins.len())
        .map(|j| {
            let ss: f64 = per_fold.iter().map(|f| (f[j] - mean[j]).powi(2)).sum();
            (ss / (nf - 1.0)).sqrt() / nf.sqrt()
        })
        .collect();
    Ok(Heldout { mean, se })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_se_leans_toward_less_smoothing() {
        let h = Heldout {
            mean: vec![1.0, 2.0, 3.0, 2.9],
            se: vec![0.1, 0.1, 0.2, 0.1],
        };
        assert_eq!(h.best(), 2);
        assert_eq!(h.one_se(), 2);
        let h = Heldout {
            mean: vec![1.0, 2.85, 3.0, 2.9],
            se: vec![0.1, 0.1, 0.2, 0.1],
        };
        assert_eq!(h.one_se(), 1);
    }

    fn test_grid(nx: usize, ny: usize) -> Grid {
        let arena = crate::kernels::grid::Arena {
            x_min_cm: 0.0,
            x_max_cm: nx as f64,
            y_min_cm: 0.0,
            y_max_cm: ny as f64,
        };
        Grid::new(arena, 1.0).unwrap()
    }

    #[test]
    fn a_smooth_field_prefers_some_smoothing() {
        // One cell firing in a broad bump on a 10 × 10 grid, visited in a
        // fixed sweep, with sparse sampling noise: no smoothing overfits.
        let (nx, ny, fs) = (10usize, 10usize, 20.0);
        let n = 4000;
        let labels: Vec<i32> = (0..n).map(|t| ((t * 37) % (nx * ny)) as i32).collect();
        let activity: Vec<f64> = (0..n)
            .map(|t| {
                let b = labels[t] as usize;
                let (x, y) = ((b % nx) as f64 - 4.5, (b / nx) as f64 - 4.5);
                let rate = (-(x * x + y * y) / 8.0).exp();
                // A deterministic, sparse "event" draw.
                if ((t * 7919) % 97) as f64 / 97.0 < 0.3 * rate {
                    1.0
                } else {
                    0.0
                }
            })
            .collect();
        let h = heldout_scores(
            &activity,
            1,
            &labels,
            &test_grid(nx, ny),
            fs,
            0.0,
            &CANDIDATES_BINS,
        )
        .unwrap();
        assert!(h.best() > 0, "{:?}", h.mean);
    }
}
