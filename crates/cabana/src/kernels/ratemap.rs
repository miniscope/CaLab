//! Occupancy and rate maps.
//!
//! A bin is valid when the animal spent at least the minimum occupancy in it.
//! The rate of a valid bin is activity per second there: the binned activity
//! sum over the occupancy in seconds. With smoothing, both are smoothed with
//! the same kernel over every bin before the division, so a valid bin's rate
//! is an occupancy-weighted average of its neighbourhood, including visits to
//! bins below the minimum occupancy; as in the CaBaNA framework
//! (`cabana._kernels.rate_map`). Invalid bins are `NaN`.

use super::smooth::{smooth, Kernel};

/// The occupancy of one set of frames and what a rate map over it needs.
#[derive(Clone, Debug, PartialEq)]
pub struct OccupancyMap {
    /// Seconds in each bin.
    pub occupancy_s: Vec<f64>,
    /// Whether each bin reaches the minimum occupancy.
    pub valid: Vec<bool>,
    /// The kernel-smoothed occupancy (the rate map's denominator), when
    /// smoothing.
    smoothed: Option<Vec<f64>>,
    nx: usize,
    ny: usize,
}

impl OccupancyMap {
    /// The map of `frames_per_bin` frames of `frame_s` seconds on an `nx × ny`
    /// grid; bins below `min_occupancy_s` are invalid.
    pub fn new(
        frames_per_bin: &[u32],
        frame_s: f64,
        min_occupancy_s: f64,
        kernel: Option<&Kernel>,
        nx: usize,
        ny: usize,
    ) -> Self {
        let occupancy_s: Vec<f64> = frames_per_bin
            .iter()
            .map(|&c| f64::from(c) * frame_s)
            .collect();
        // A bin with no frame is never valid, even at a zero threshold.
        let valid: Vec<bool> = frames_per_bin
            .iter()
            .zip(&occupancy_s)
            .map(|(&c, &s)| c > 0 && s >= min_occupancy_s)
            .collect();
        let smoothed = kernel.map(|k| {
            let mut tmp = vec![0.0; occupancy_s.len()];
            let mut out = vec![0.0; occupancy_s.len()];
            smooth(k, &occupancy_s, nx, ny, &mut tmp, &mut out);
            out
        });
        Self {
            occupancy_s,
            valid,
            smoothed,
            nx,
            ny,
        }
    }

    /// Valid bins.
    pub fn n_valid(&self) -> usize {
        self.valid.iter().filter(|&&v| v).count()
    }

    /// The rate map (activity per second) of the binned activity `sums`,
    /// into `out`; `NaN` at invalid bins. `kernel` must be the one this map
    /// was made with. `tmp` is scratch of the map's length.
    pub fn rate_map(
        &self,
        sums: &[f64],
        kernel: Option<&Kernel>,
        tmp: &mut [f64],
        out: &mut [f64],
    ) {
        match (kernel, &self.smoothed) {
            (Some(k), Some(den)) => {
                smooth(k, sums, self.nx, self.ny, tmp, out);
                for ((o, &d), &v) in out.iter_mut().zip(den).zip(&self.valid) {
                    *o = if v { *o / d } else { f64::NAN };
                }
            }
            _ => {
                for (((o, &s), &occ), &v) in out
                    .iter_mut()
                    .zip(sums)
                    .zip(&self.occupancy_s)
                    .zip(&self.valid)
                {
                    *o = if v { s / occ } else { f64::NAN };
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsmoothed_rate_is_sum_over_seconds() {
        let occ = OccupancyMap::new(&[10, 0, 2, 4], 0.5, 1.5, None, 2, 2);
        assert_eq!(occ.valid, vec![true, false, false, true]);
        let mut out = [0.0; 4];
        let mut t = [0.0; 4];
        occ.rate_map(&[5.0, 1.0, 1.0, 1.0], None, &mut t, &mut out);
        assert_eq!(out[0], 1.0);
        assert!(out[1].is_nan() && out[2].is_nan());
        assert_eq!(out[3], 0.5);
    }

    #[test]
    fn smoothing_a_uniform_rate_keeps_it() {
        let k = Kernel::gaussian(1.0).unwrap();
        let frames: Vec<u32> = (0..25).map(|i| (i % 4) as u32).collect();
        let occ = OccupancyMap::new(&frames, 0.25, 0.25, Some(&k), 5, 5);
        // Two units of activity per second everywhere.
        let sums: Vec<f64> = occ.occupancy_s.iter().map(|s| 2.0 * s).collect();
        let (mut t, mut out) = (vec![0.0; 25], vec![0.0; 25]);
        occ.rate_map(&sums, Some(&k), &mut t, &mut out);
        for (r, &v) in out.iter().zip(&occ.valid) {
            if v {
                assert!((r - 2.0).abs() < 1e-14);
            } else {
                assert!(r.is_nan());
            }
        }
    }
}
