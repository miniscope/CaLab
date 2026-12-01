//! Place fields: connected regions of a rate map at or above a fraction of
//! its peak. Descriptive; no test is attached to them.

use crate::kernels::grid::Grid;
use crate::kernels::label::components;

/// One place field.
#[derive(Clone, Debug, PartialEq)]
pub struct PlaceField {
    /// Area, cm².
    pub area_cm2: f64,
    /// Highest rate in the field (activity per second).
    pub peak_rate: f64,
    /// Rate-weighted centre, cm.
    pub center_x_cm: f64,
    /// Rate-weighted centre, cm.
    pub center_y_cm: f64,
}

/// The fields of `rate` (one value per bin of `grid`, `NaN` = invalid): the
/// 4-connected sets of valid bins with a positive rate at or above
/// `threshold × peak`, of at least `min_area_cm2`, ordered by their first bin.
/// None when the peak is not positive.
pub fn place_fields(
    rate: &[f64],
    grid: &Grid,
    threshold: f64,
    min_area_cm2: f64,
) -> Vec<PlaceField> {
    let peak = rate
        .iter()
        .copied()
        .filter(|r| r.is_finite())
        .fold(f64::NEG_INFINITY, f64::max);
    if peak <= 0.0 {
        return Vec::new();
    }
    let cut = threshold * peak;
    let inside: Vec<bool> = rate
        .iter()
        .map(|&r| r.is_finite() && r > 0.0 && r >= cut)
        .collect();
    components(&inside, grid.nx, grid.ny)
        .into_iter()
        .filter_map(|bins| {
            let area_cm2 = bins.len() as f64 * grid.bin_area_cm2();
            if area_cm2 < min_area_cm2 {
                return None;
            }
            let (mut w, mut cx, mut cy, mut pk) = (0.0, 0.0, 0.0, 0.0f64);
            for &b in &bins {
                let (x, y) = grid.bin_center(b);
                w += rate[b];
                cx += rate[b] * x;
                cy += rate[b] * y;
                pk = pk.max(rate[b]);
            }
            Some(PlaceField {
                area_cm2,
                peak_rate: pk,
                center_x_cm: cx / w,
                center_y_cm: cy / w,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernels::grid::Arena;

    #[test]
    fn two_fields_and_a_small_blob() {
        let grid = Grid::new(
            Arena {
                x_min_cm: 0.0,
                x_max_cm: 8.0,
                y_min_cm: 0.0,
                y_max_cm: 4.0,
            },
            2.0,
        )
        .unwrap();
        // 4 × 2 bins: row 0 = 4 4 0 1, row 1 = 4 0 0 3.
        let rate = [4.0, 4.0, 0.0, 1.0, 4.0, 0.0, f64::NAN, 3.0];
        let f = place_fields(&rate, &grid, 0.5, 8.0);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].area_cm2, 12.0);
        assert_eq!(f[0].peak_rate, 4.0);
        assert!((f[0].center_x_cm - 5.0 / 3.0).abs() < 1e-12);
        let f = place_fields(&rate, &grid, 0.5, 4.0);
        assert_eq!(f.len(), 2);
        assert_eq!((f[1].center_x_cm, f[1].center_y_cm), (7.0, 3.0));
        assert!(place_fields(&[0.0; 8], &grid, 0.5, 0.0).is_empty());
    }
}
