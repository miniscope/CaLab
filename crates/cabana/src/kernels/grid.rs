//! The arena grid and the per-frame bin labels of a spatial analysis.
//!
//! Lengths are in cm (behavioural space). A bin is `bin_cm` square; bins are
//! numbered row-major, `iy · nx + ix`, from the arena's lower-left corner.

use std::fmt;

/// A frame's label when it is in no bin: position lost, outside the arena,
/// or below the speed threshold.
pub const NO_BIN: i32 = -1;

/// The rectangle the animal can visit, cm.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Arena {
    /// Left edge, cm.
    pub x_min_cm: f64,
    /// Right edge, cm.
    pub x_max_cm: f64,
    /// Bottom edge, cm.
    pub y_min_cm: f64,
    /// Top edge, cm.
    pub y_max_cm: f64,
}

/// A grid the arena or its bin size cannot make.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GridError {
    /// An edge is not finite or the arena has no area.
    BadArena(Arena),
    /// The bin size is not a positive finite length.
    BadBin(f64),
    /// More bins than an `i32` label holds.
    TooManyBins,
}

impl fmt::Display for GridError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BadArena(a) => write!(f, "the arena {a:?} has no finite area"),
            Self::BadBin(b) => write!(f, "the bin size {b} cm is not a positive length"),
            Self::TooManyBins => write!(f, "the grid has more bins than a label holds"),
        }
    }
}

impl std::error::Error for GridError {}

/// The arena cut into square bins.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grid {
    /// Left edge of bin column 0, cm.
    pub x_min_cm: f64,
    /// Bottom edge of bin row 0, cm.
    pub y_min_cm: f64,
    /// The arena's right edge, cm: positions beyond it are in no bin.
    pub x_max_cm: f64,
    /// The arena's top edge, cm: positions beyond it are in no bin.
    pub y_max_cm: f64,
    /// Side of a bin, cm.
    pub bin_cm: f64,
    /// Bin columns; the last one may reach past the arena's right edge.
    pub nx: usize,
    /// Bin rows; the last one may reach past the arena's top edge.
    pub ny: usize,
}

impl Grid {
    /// The grid of `arena` with square bins of `bin_cm`: `ceil(width / bin_cm)`
    /// columns and `ceil(height / bin_cm)` rows (a relative tolerance of `1e-9`
    /// keeps `30 / 0.1` from gaining a bin through rounding), so every point
    /// of the arena, its far edges included, is in a bin.
    pub fn new(arena: Arena, bin_cm: f64) -> Result<Self, GridError> {
        let w = arena.x_max_cm - arena.x_min_cm;
        let h = arena.y_max_cm - arena.y_min_cm;
        if !(w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0) {
            return Err(GridError::BadArena(arena));
        }
        if !(bin_cm.is_finite() && bin_cm > 0.0) {
            return Err(GridError::BadBin(bin_cm));
        }
        let nx = (w / bin_cm * (1.0 - 1e-9)).ceil().max(1.0);
        let ny = (h / bin_cm * (1.0 - 1e-9)).ceil().max(1.0);
        if nx * ny > f64::from(i32::MAX) {
            return Err(GridError::TooManyBins);
        }
        Ok(Self {
            x_min_cm: arena.x_min_cm,
            y_min_cm: arena.y_min_cm,
            x_max_cm: arena.x_max_cm,
            y_max_cm: arena.y_max_cm,
            bin_cm,
            nx: nx as usize,
            ny: ny as usize,
        })
    }

    /// Bins in the grid.
    pub fn n_bins(&self) -> usize {
        self.nx * self.ny
    }

    /// Area of one bin, cm².
    pub fn bin_area_cm2(&self) -> f64 {
        self.bin_cm * self.bin_cm
    }

    /// The bin holding `(x, y)` (cm), or `None` for a non-finite position or
    /// one outside the arena. A position on the arena's far edge is in the
    /// last bin; the last bin may reach past the arena, but only the arena's
    /// part of it is binned. The same rule as the preprocessing's grid binning.
    pub fn bin_of(&self, x: f64, y: f64) -> Option<usize> {
        let ix = axis_index(x, self.x_min_cm, self.x_max_cm, self.bin_cm, self.nx)?;
        let iy = axis_index(y, self.y_min_cm, self.y_max_cm, self.bin_cm, self.ny)?;
        Some(iy * self.nx + ix)
    }

    /// Centre of bin `bin`, cm.
    pub fn bin_center(&self, bin: usize) -> (f64, f64) {
        let (ix, iy) = (bin % self.nx, bin / self.nx);
        (
            self.x_min_cm + (ix as f64 + 0.5) * self.bin_cm,
            self.y_min_cm + (iy as f64 + 0.5) * self.bin_cm,
        )
    }
}

/// The bin along one axis of `v` in `[lo, hi]` with bins of `bin` (`n` of them).
fn axis_index(v: f64, lo: f64, hi: f64, bin: f64, n: usize) -> Option<usize> {
    if !(v >= lo && v <= hi) {
        return None;
    }
    Some((((v - lo) / bin).floor() as usize).min(n - 1))
}

/// The bin of every frame, or [`NO_BIN`] when its position is not finite,
/// is outside the grid, or its speed is below `min_speed_cm_s` or not finite.
/// `x`, `y` (cm) and `speed` (cm/s) have one value per frame.
pub fn frame_labels(
    grid: &Grid,
    x: &[f64],
    y: &[f64],
    speed: &[f64],
    min_speed_cm_s: f64,
) -> Vec<i32> {
    x.iter()
        .zip(y)
        .zip(speed)
        .map(|((&x, &y), &v)| {
            if !(v.is_finite() && v >= min_speed_cm_s) {
                return NO_BIN;
            }
            grid.bin_of(x, y).map_or(NO_BIN, |b| b as i32)
        })
        .collect()
}

/// Frames per bin of `labels` (`n_bins` long); [`NO_BIN`] frames are not counted.
pub fn occupancy_frames(labels: &[i32], n_bins: usize) -> Vec<u32> {
    let mut occ = vec![0u32; n_bins];
    for &l in labels {
        if l >= 0 {
            occ[l as usize] += 1;
        }
    }
    occ
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(side: f64) -> Arena {
        Arena {
            x_min_cm: 0.0,
            x_max_cm: side,
            y_min_cm: 0.0,
            y_max_cm: side,
        }
    }

    #[test]
    fn bins_cover_the_arena_edges() {
        let g = Grid::new(square(10.0), 2.5).unwrap();
        assert_eq!((g.nx, g.ny), (4, 4));
        assert_eq!(g.bin_of(0.0, 0.0), Some(0));
        assert_eq!(g.bin_of(10.0, 10.0), Some(15));
        assert_eq!(g.bin_of(2.5, 0.0), Some(1));
        assert_eq!(g.bin_of(-0.1, 1.0), None);
        assert_eq!(g.bin_of(10.1, 1.0), None);
        assert_eq!(g.bin_of(f64::NAN, 1.0), None);
        assert_eq!(g.bin_center(5), (3.75, 3.75));
    }

    #[test]
    fn a_partial_last_bin_is_kept() {
        let g = Grid::new(square(10.0), 3.0).unwrap();
        assert_eq!((g.nx, g.ny), (4, 4));
        assert_eq!(g.bin_of(10.0, 0.0), Some(3));
        // The last bin reaches 12 cm, but past the arena's edge is no bin.
        assert_eq!(g.bin_of(10.5, 0.0), None);
        // Rounding does not add a bin: 30 / 0.1 is 300 bins.
        assert_eq!(Grid::new(square(30.0), 0.1).unwrap().nx, 300);
    }

    #[test]
    fn bad_grids_are_errors() {
        assert!(Grid::new(square(0.0), 1.0).is_err());
        assert!(Grid::new(square(10.0), 0.0).is_err());
        assert!(Grid::new(square(10.0), f64::NAN).is_err());
    }

    #[test]
    fn labels_apply_the_speed_threshold() {
        let g = Grid::new(square(10.0), 5.0).unwrap();
        let l = frame_labels(
            &g,
            &[1.0, 6.0, 6.0, f64::NAN],
            &[1.0, 1.0, 6.0, 1.0],
            &[3.0, 1.0, f64::NAN, 3.0],
            2.0,
        );
        assert_eq!(l, vec![0, NO_BIN, NO_BIN, NO_BIN]);
        assert_eq!(occupancy_frames(&[0, 3, 3, NO_BIN], 4), vec![1, 0, 0, 2]);
    }
}
