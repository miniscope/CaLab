//! Binning positions on a square grid.

use super::PreprocessError;

/// The bin index of a frame with no valid bin: untracked or outside the
/// extent.
pub const NO_BIN: i32 = -1;

/// A rectangular extent in cm.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Extent {
    pub x0: f64,
    pub x1: f64,
    pub y0: f64,
    pub y1: f64,
}

/// The bins of a run: `nx × ny` squares of side `bin_cm` over an extent.
#[derive(Clone, Debug, PartialEq)]
pub struct GridBins {
    pub nx: u32,
    pub ny: u32,
    /// The bin of each frame: `ix × ny + iy` (row-major over `x`), or
    /// [`NO_BIN`].
    pub bins: Vec<i32>,
}

/// Bins per axis: whole bins that fit in `length`, at least one. A relative
/// tolerance of `1e-9` keeps `30 / 0.1` from losing its last bin to rounding.
fn count(length: f64, bin: f64) -> u32 {
    ((length / bin * (1.0 + 1e-9)).floor() as u32).max(1)
}

fn index(v: f64, lo: f64, hi: f64, bin: f64, n: u32) -> Option<u32> {
    if !(v >= lo && v <= hi) {
        return None;
    }
    Some((((v - lo) / bin).floor() as u32).min(n - 1))
}

/// Bins the positions `(x, y)` (cm) on a grid of `bin_cm` squares over
/// `extent`. The last bin of an axis absorbs the remainder of the extent; a
/// position on the extent's far edge is inside. A frame outside the extent or
/// with a missing position is [`NO_BIN`]. The extent must have positive
/// width and height.
pub fn bin_grid(
    x: &[f64],
    y: &[f64],
    extent: Extent,
    bin_cm: f64,
) -> Result<GridBins, PreprocessError> {
    if x.len() != y.len() {
        return Err(PreprocessError::LengthMismatch("x and y"));
    }
    if !(bin_cm.is_finite() && bin_cm > 0.0) {
        return Err(PreprocessError::BadParam(
            "the bin size must be above 0".into(),
        ));
    }
    let (w, h) = (extent.x1 - extent.x0, extent.y1 - extent.y0);
    if !(w > 0.0 && h > 0.0 && w.is_finite() && h.is_finite()) {
        return Err(PreprocessError::BadParam(
            "the arena extent must have a positive width and height".into(),
        ));
    }
    let (nx, ny) = (count(w, bin_cm), count(h, bin_cm));
    let bins = x
        .iter()
        .zip(y)
        .map(|(&px, &py)| {
            match (
                index(px, extent.x0, extent.x1, bin_cm, nx),
                index(py, extent.y0, extent.y1, bin_cm, ny),
            ) {
                (Some(ix), Some(iy)) => (ix * ny + iy) as i32,
                _ => NO_BIN,
            }
        })
        .collect();
    Ok(GridBins { nx, ny, bins })
}

#[cfg(test)]
mod tests {
    use super::*;

    const E: Extent = Extent {
        x0: 0.0,
        x1: 10.0,
        y0: 0.0,
        y1: 6.0,
    };

    #[test]
    fn known_bins_edges_and_outside() {
        let g = bin_grid(
            &[0.0, 2.9, 3.0, 10.0, 10.1, -0.1, f64::NAN, 9.99],
            &[0.0, 0.0, 5.9, 6.0, 1.0, 1.0, 1.0, 5.0],
            E,
            3.0,
        )
        .unwrap();
        // 10 / 3 -> 3 columns (the last is 4 wide); 6 / 3 -> 2 rows.
        assert_eq!((g.nx, g.ny), (3, 2));
        // ix × 2 + iy: the far edge (10, 6) and 9.99 fall in the last column.
        assert_eq!(g.bins, [0, 0, 3, 5, NO_BIN, NO_BIN, NO_BIN, 5]);
    }

    #[test]
    fn a_bin_count_survives_rounding() {
        let e = Extent {
            x0: 0.0,
            x1: 30.0,
            y0: 0.0,
            y1: 30.0,
        };
        assert_eq!(bin_grid(&[], &[], e, 0.1).unwrap().nx, 300);
    }

    #[test]
    fn every_inside_position_lands_in_exactly_its_bin() {
        let n = 25;
        let x: Vec<f64> = (0..n).map(|i| f64::from(i) * 0.4).collect();
        let y: Vec<f64> = (0..n).map(|i| f64::from(i) * 0.24).collect();
        let g = bin_grid(&x, &y, E, 2.0).unwrap();
        for i in 0..n as usize {
            let (ix, iy) = (
                ((x[i] / 2.0) as u32).min(g.nx - 1),
                ((y[i] / 2.0) as u32).min(g.ny - 1),
            );
            assert_eq!(g.bins[i], (ix * g.ny + iy) as i32);
        }
    }

    #[test]
    fn bad_input_is_an_error() {
        assert!(bin_grid(&[1.0], &[], E, 3.0).is_err());
        assert!(bin_grid(&[], &[], E, 0.0).is_err());
        assert!(bin_grid(&[], &[], Extent { x1: 0.0, ..E }, 3.0).is_err());
    }
}
