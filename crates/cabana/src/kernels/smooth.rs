//! Gaussian smoothing of maps on the arena grid.
//!
//! The kernel is separable, truncated at four standard deviations (radius
//! `floor(4σ + 0.5)` bins, as `scipy.ndimage.gaussian_filter`, which the
//! CaBaNA framework uses), and not normalised: rate maps divide one smoothed map by another made with the same
//! weights, so the scale cancels. Outside the grid counts as zero. Rows are
//! smoothed first, then columns, always in index order, so the result has the
//! same bits on every target. The weights come from `libm::exp`.

/// Truncation of the kernel, in standard deviations.
const TRUNCATE_SD: f64 = 4.0;

/// One-dimensional Gaussian weights, centre first: `weights[j]` is the weight
/// at `±j` bins.
#[derive(Clone, Debug, PartialEq)]
pub struct Kernel {
    /// Weights at offsets `0..=radius`, `weights[0] = 1`.
    pub weights: Vec<f64>,
}

impl Kernel {
    /// The kernel of standard deviation `sigma_bins`; `None` when it is not
    /// positive (no smoothing).
    pub fn gaussian(sigma_bins: f64) -> Option<Self> {
        if !(sigma_bins.is_finite() && sigma_bins > 0.0) {
            return None;
        }
        let radius = (TRUNCATE_SD * sigma_bins + 0.5).floor() as usize;
        let weights = (0..=radius)
            .map(|j| {
                let z = j as f64 / sigma_bins;
                libm::exp(-0.5 * z * z)
            })
            .collect();
        Some(Self { weights })
    }

    /// Bins on each side of the centre.
    pub fn radius(&self) -> usize {
        self.weights.len() - 1
    }
}

/// `out = K ∗ map` on an `nx × ny` row-major grid, zero outside it. `tmp` is
/// scratch of the same length.
pub fn smooth(
    kernel: &Kernel,
    map: &[f64],
    nx: usize,
    ny: usize,
    tmp: &mut [f64],
    out: &mut [f64],
) {
    let r = kernel.radius();
    let w = &kernel.weights;
    for iy in 0..ny {
        let row = &map[iy * nx..(iy + 1) * nx];
        for ix in 0..nx {
            let mut acc = 0.0;
            let lo = ix.saturating_sub(r);
            let hi = (ix + r).min(nx - 1);
            for (jx, &v) in row.iter().enumerate().take(hi + 1).skip(lo) {
                acc += w[ix.abs_diff(jx)] * v;
            }
            tmp[iy * nx + ix] = acc;
        }
    }
    for ix in 0..nx {
        for iy in 0..ny {
            let mut acc = 0.0;
            let lo = iy.saturating_sub(r);
            let hi = (iy + r).min(ny - 1);
            for jy in lo..=hi {
                acc += w[iy.abs_diff(jy)] * tmp[jy * nx + ix];
            }
            out[iy * nx + ix] = acc;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_kernel_without_a_positive_sigma() {
        assert!(Kernel::gaussian(0.0).is_none());
        assert!(Kernel::gaussian(-1.0).is_none());
        assert!(Kernel::gaussian(f64::NAN).is_none());
        let k = Kernel::gaussian(1.0).unwrap();
        assert_eq!(k.radius(), 4);
        assert_eq!(k.weights[0], 1.0);
    }

    #[test]
    fn an_impulse_spreads_into_the_separable_kernel() {
        let k = Kernel::gaussian(1.0).unwrap();
        let (nx, ny) = (11, 11);
        let mut map = vec![0.0; nx * ny];
        map[5 * nx + 5] = 1.0;
        let mut tmp = vec![0.0; nx * ny];
        let mut out = vec![0.0; nx * ny];
        smooth(&k, &map, nx, ny, &mut tmp, &mut out);
        for iy in 0..ny {
            for ix in 0..nx {
                let w = |d: usize| k.weights.get(d).copied().unwrap_or(0.0);
                let want = w(ix.abs_diff(5)) * w(iy.abs_diff(5));
                assert_eq!(out[iy * nx + ix], want);
            }
        }
    }

    #[test]
    fn a_constant_ratio_survives_smoothing() {
        // num = c · den everywhere, so the smoothed ratio is c where den > 0.
        let k = Kernel::gaussian(1.5).unwrap();
        let (nx, ny) = (7, 5);
        let den: Vec<f64> = (0..nx * ny).map(|i| ((i * 7) % 5) as f64).collect();
        let num: Vec<f64> = den.iter().map(|d| 0.25 * d).collect();
        let (mut t, mut a, mut b) = (vec![0.0; 35], vec![0.0; 35], vec![0.0; 35]);
        smooth(&k, &num, nx, ny, &mut t, &mut a);
        smooth(&k, &den, nx, ny, &mut t, &mut b);
        for (x, y) in a.iter().zip(&b) {
            assert!((x / y - 0.25).abs() < 1e-15);
        }
    }
}
