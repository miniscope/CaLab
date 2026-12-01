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

/// The bins of a run: `nx × ny` squares of side `bin_cm` from the extent's
/// lower-left corner.
#[derive(Clone, Debug, PartialEq)]
pub struct GridBins {
    pub nx: u32,
    pub ny: u32,
    /// The bin of each frame: `iy × nx + ix` (row-major, `x` fastest), or
    /// [`NO_BIN`].
    pub bins: Vec<i32>,
}

/// Bins per axis: `ceil(length / bin)`, at least one, so the whole extent is
/// covered. A relative tolerance of `1e-9` keeps `30 / 0.1` from gaining a
/// bin through rounding.
pub(crate) fn bin_count(length: f64, bin: f64) -> u32 {
    ((length / bin * (1.0 - 1e-9)).ceil() as u32).max(1)
}

/// The bin along one axis of `v` in `[lo, hi]` with bins of `bin` (`n` of
/// them): `None` outside the range, the last bin on the far edge.
pub(crate) fn axis_bin(v: f64, lo: f64, hi: f64, bin: f64, n: u32) -> Option<u32> {
    if !(v >= lo && v <= hi) {
        return None;
    }
    Some((((v - lo) / bin).floor() as u32).min(n - 1))
}

/// Bins the positions `(x, y)` (cm) on a grid of `bin_cm` squares over
/// `extent`, numbered row-major from the lower-left corner. The last bin of
/// an axis may reach past the extent, but a position outside the extent is
/// not binned; one on its far edge is inside. A frame outside the extent or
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
    let (nx, ny) = (bin_count(w, bin_cm), bin_count(h, bin_cm));
    let bins = x
        .iter()
        .zip(y)
        .map(|(&px, &py)| {
            match (
                axis_bin(px, extent.x0, extent.x1, bin_cm, nx),
                axis_bin(py, extent.y0, extent.y1, bin_cm, ny),
            ) {
                (Some(ix), Some(iy)) => (iy * nx + ix) as i32,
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
        // 10 / 3 -> 4 columns (the last reaches 12); 6 / 3 -> 2 rows.
        assert_eq!((g.nx, g.ny), (4, 2));
        // iy × 4 + ix: (3.0, 5.9) is column 1, row 1; the far edge (10, 6) and
        // 9.99 are in the last column and row.
        assert_eq!(g.bins, [0, 0, 5, 7, NO_BIN, NO_BIN, NO_BIN, 7]);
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
        assert_eq!(bin_grid(&[], &[], e, 7.0).unwrap().ny, 5);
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
            assert_eq!(g.bins[i], (iy * g.nx + ix) as i32);
        }
    }

    #[test]
    fn bad_input_is_an_error() {
        assert!(bin_grid(&[1.0], &[], E, 3.0).is_err());
        assert!(bin_grid(&[], &[], E, 0.0).is_err());
        assert!(bin_grid(&[], &[], Extent { x1: 0.0, ..E }, 3.0).is_err());
    }
}
