//! Mean and max projections of the field of view over a span of frames.
//!
//! [`FovAccumulator`] folds frames in, one after the other, with the rules of
//! the app's FOV images (`apps/cala/src/lib/fov-projection.ts`):
//!
//! * mean: per pixel, the f64 sum of its finite values in frame order and how
//!   many there were; a pixel with none is NaN.
//! * max: per pixel, the largest value under `v > max` (NaN never wins, +inf
//!   does); a pixel no value ever beat (all NaN) is NaN.
//!
//! The loops are written without branches so the `+simd128` build vectorizes
//! them. They stay bit-identical to the plain per-pixel rules: a non-finite
//! value adds `+0.0` to the sum, and a sum that starts at `+0.0` and only
//! ever adds finite values is never `-0.0`, so `sum + 0.0 == sum` bit for bit.
//!
//! `qc_eval --seed-out` keeps its own `fov_mean` sum (every value of the frame,
//! one frame count for all pixels): a different contract, not this one.

/// Running mean and max images of one span of frames, `pixels` values each.
#[derive(Debug, Clone)]
pub struct FovAccumulator {
    pixels: usize,
    frames: u32,
    sum: Vec<f64>,
    count: Vec<u32>,
    max: Vec<f32>,
}

impl FovAccumulator {
    /// An empty accumulator for frames of `pixels` values.
    pub fn new(pixels: usize) -> Self {
        Self {
            pixels,
            frames: 0,
            sum: vec![0.0; pixels],
            count: vec![0; pixels],
            max: vec![f32::NEG_INFINITY; pixels],
        }
    }

    /// Values per frame.
    pub fn pixels(&self) -> usize {
        self.pixels
    }

    /// Frames folded into the mean so far.
    pub fn frames(&self) -> u32 {
        self.frames
    }

    /// Folds whole frames (`frames.len()` a multiple of `pixels`, frame after
    /// frame) into the mean; each one counts as a frame. A trailing partial
    /// frame is ignored.
    pub fn add_mean(&mut self, frames: &[f32]) {
        if self.pixels == 0 {
            return;
        }
        for frame in frames.chunks_exact(self.pixels) {
            self.frames += 1;
            for ((s, n), &v) in self.sum.iter_mut().zip(self.count.iter_mut()).zip(frame) {
                let finite = v.is_finite();
                *s += if finite { f64::from(v) } else { 0.0 };
                *n += u32::from(finite);
            }
        }
    }

    /// Folds whole frames into the max (they do not count as frames).
    pub fn add_max(&mut self, frames: &[f32]) {
        if self.pixels == 0 {
            return;
        }
        for frame in frames.chunks_exact(self.pixels) {
            for (m, &v) in self.max.iter_mut().zip(frame) {
                *m = if v > *m { v } else { *m };
            }
        }
    }

    /// Runs `back` on whole frames in place with the images folded around it,
    /// as the trace stage feeds them: the mean from `frames` as they come in,
    /// the max from what `back` leaves in them. Bit-identical to `add_mean`,
    /// `back`, `add_max` called one after the other. When `back` fails, the
    /// mean holds the batch and the max does not.
    pub fn fold_around<E>(
        &mut self,
        frames: &mut [f32],
        back: impl FnOnce(&mut [f32]) -> Result<(), E>,
    ) -> Result<(), E> {
        self.add_mean(frames);
        back(frames)?;
        self.add_max(frames);
        Ok(())
    }

    /// The mean image: `sum / count` rounded to f32, NaN where `count` is 0.
    pub fn mean(&self) -> Vec<f32> {
        self.sum
            .iter()
            .zip(&self.count)
            .map(|(&s, &n)| {
                if n > 0 {
                    (s / f64::from(n)) as f32
                } else {
                    f32::NAN
                }
            })
            .collect()
    }

    /// The max image, NaN where no value was above `-inf`.
    pub fn max(&self) -> Vec<f32> {
        self.max
            .iter()
            .map(|&m| if m == f32::NEG_INFINITY { f32::NAN } else { m })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The plain per-pixel rules, with branches, as the app's TS projector states them.
    fn reference(frames: &[Vec<f32>]) -> (Vec<f32>, Vec<f32>) {
        let px = frames[0].len();
        let mut sum = vec![0.0f64; px];
        let mut count = vec![0u32; px];
        let mut max = vec![f32::NEG_INFINITY; px];
        for f in frames {
            for i in 0..px {
                let v = f[i];
                if v.is_finite() {
                    sum[i] += f64::from(v);
                    count[i] += 1;
                }
                if v > max[i] {
                    max[i] = v;
                }
            }
        }
        let mean = (0..px)
            .map(|i| {
                if count[i] > 0 {
                    (sum[i] / f64::from(count[i])) as f32
                } else {
                    f32::NAN
                }
            })
            .collect();
        let max = max
            .into_iter()
            .map(|m| if m == f32::NEG_INFINITY { f32::NAN } else { m })
            .collect();
        (mean, max)
    }

    fn bits(v: &[f32]) -> Vec<u32> {
        v.iter().map(|x| x.to_bits()).collect()
    }

    #[test]
    fn matches_the_plain_rules_bit_for_bit_on_special_values() {
        let specials = [
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            0.0,
            -0.0,
            1e-40,
            -3.5,
            7.25,
            f32::MAX,
            f32::MIN,
        ];
        let px = 64;
        let mut rng = crate::test_rng::Lcg(7);
        let frames: Vec<Vec<f32>> = (0..23)
            .map(|k| {
                (0..px)
                    .map(|i| {
                        if (i + k) % 5 == 0 {
                            specials[(i * 3 + k) % specials.len()]
                        } else {
                            (rng.next() - 0.5) * 200.0
                        }
                    })
                    .collect()
            })
            .collect();
        let mut acc = FovAccumulator::new(px);
        // Batches of uneven size, as the stages hand them over.
        for chunk in frames.chunks(4) {
            let flat: Vec<f32> = chunk.concat();
            acc.add_mean(&flat);
            acc.add_max(&flat);
        }
        let (mean, max) = reference(&frames);
        assert_eq!(acc.frames(), 23);
        assert_eq!(bits(&acc.mean()), bits(&mean));
        assert_eq!(bits(&acc.max()), bits(&max));
    }

    #[test]
    fn fold_around_matches_the_separate_calls_bit_for_bit() {
        let px = 48;
        let mut rng = crate::test_rng::Lcg(11);
        let input: Vec<f32> = (0..5 * px)
            .map(|i| {
                if i % 7 == 0 {
                    f32::NAN
                } else {
                    (rng.next() - 0.5) * 300.0
                }
            })
            .collect();
        // A stand-in for the back half: changes every value, some to NaN.
        let back = |f: &mut [f32]| -> Result<(), ()> {
            for (i, v) in f.iter_mut().enumerate() {
                *v = if i % 11 == 0 {
                    f32::NAN
                } else {
                    *v * 0.5 - 3.0
                };
            }
            Ok(())
        };
        let mut separate = FovAccumulator::new(px);
        let mut a = input.clone();
        separate.add_mean(&a);
        back(&mut a).unwrap();
        separate.add_max(&a);
        let mut fused = FovAccumulator::new(px);
        let mut b = input.clone();
        fused.fold_around(&mut b, back).unwrap();
        assert_eq!(bits(&a), bits(&b));
        assert_eq!(fused.frames(), separate.frames());
        assert_eq!(bits(&fused.mean()), bits(&separate.mean()));
        assert_eq!(bits(&fused.max()), bits(&separate.max()));
    }

    #[test]
    fn fold_around_keeps_the_mean_when_back_fails() {
        let mut acc = FovAccumulator::new(2);
        let mut frames = [1.0, 2.0];
        assert!(acc.fold_around(&mut frames, |_| Err(())).is_err());
        assert_eq!(acc.frames(), 1);
        assert!(acc.max().iter().all(|m| m.is_nan()));
    }

    #[test]
    fn a_pixel_without_data_is_nan() {
        let mut acc = FovAccumulator::new(2);
        acc.add_mean(&[f32::NAN, 1.0, f32::INFINITY, 3.0]);
        acc.add_max(&[f32::NAN, 1.0, f32::NAN, 3.0]);
        let mean = acc.mean();
        let max = acc.max();
        assert!(mean[0].is_nan() && max[0].is_nan());
        assert_eq!((mean[1], max[1]), (2.0, 3.0));
    }

    #[test]
    fn a_minus_zero_frame_leaves_a_plus_zero_sum() {
        let mut acc = FovAccumulator::new(1);
        acc.add_mean(&[-0.0, f32::NAN, -0.0]);
        assert_eq!(acc.mean()[0].to_bits(), 0.0f32.to_bits());
    }
}
