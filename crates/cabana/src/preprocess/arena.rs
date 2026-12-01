//! Position in the file's units to centimetres in the arena frame.

use super::detmath::sin_cos_deg;

/// The map from a file's coordinates to arena centimetres, in this order:
/// subtract the origin, flip `y` if asked, multiply by `scale`, rotate
/// counterclockwise by `rotation_deg`, add the offset.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ArenaTransform {
    /// Centimetres per file unit: 1 for positions already in cm.
    pub scale: f64,
    /// The file coordinate of the arena origin.
    pub origin: (f64, f64),
    /// Measure `y` upward from the origin instead of downward.
    pub flip_y: bool,
    pub rotation_deg: f64,
    /// Added after the rotation, in cm.
    pub offset_cm: (f64, f64),
}

impl ArenaTransform {
    /// `(x, y)` mapped to arena centimetres; `NaN` in, `NaN` out.
    pub fn apply(&self, x: &[f64], y: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let (s, c) = sin_cos_deg(self.rotation_deg);
        x.iter()
            .zip(y)
            .map(|(&px, &py)| {
                let dx = (px - self.origin.0) * self.scale;
                let dy = if self.flip_y {
                    self.origin.1 - py
                } else {
                    py - self.origin.1
                } * self.scale;
                (
                    c * dx - s * dy + self.offset_cm.0,
                    s * dx + c * dy + self.offset_cm.1,
                )
            })
            .unzip()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity() -> ArenaTransform {
        ArenaTransform {
            scale: 1.0,
            origin: (0.0, 0.0),
            flip_y: false,
            rotation_deg: 0.0,
            offset_cm: (0.0, 0.0),
        }
    }

    #[test]
    fn identity_leaves_positions_unchanged() {
        let (x, y) = identity().apply(&[1.5, -2.0], &[3.0, 4.25]);
        assert_eq!((x, y), (vec![1.5, -2.0], vec![3.0, 4.25]));
    }

    #[test]
    fn pixels_to_cm_with_a_flipped_image_row_axis() {
        // 10 px per cm, origin at the lower-left of a 400 px tall image.
        let t = ArenaTransform {
            scale: 0.1,
            origin: (0.0, 400.0),
            flip_y: true,
            ..identity()
        };
        let (x, y) = t.apply(&[0.0, 100.0, 400.0], &[400.0, 300.0, 0.0]);
        let want = ([0.0, 10.0, 40.0], [0.0, 10.0, 40.0]);
        for i in 0..3 {
            assert!((x[i] - want.0[i]).abs() < 1e-12 && (y[i] - want.1[i]).abs() < 1e-12);
        }
    }

    #[test]
    fn a_quarter_turn_is_exact_and_other_angles_preserve_distances() {
        let t = ArenaTransform {
            rotation_deg: 90.0,
            offset_cm: (1.0, 2.0),
            ..identity()
        };
        assert_eq!(t.apply(&[3.0], &[0.0]), (vec![1.0], vec![5.0]));
        let t = ArenaTransform {
            rotation_deg: 37.0,
            scale: 2.0,
            ..identity()
        };
        let (x, y) = t.apply(&[0.0, 3.0], &[0.0, 4.0]);
        let d = ((x[1] - x[0]).powi(2) + (y[1] - y[0]).powi(2)).sqrt();
        assert!((d - 10.0).abs() < 1e-12);
    }

    #[test]
    fn missing_stays_missing() {
        let (x, y) = identity().apply(&[f64::NAN, 1.0], &[2.0, f64::NAN]);
        assert!(x[0].is_nan() && y[1].is_nan());
    }
}
