//! Spatial binning of raw frames (`input.spatial_binning`): each K × K block
//! of recording pixels becomes one pixel, the block's mean in `f32`, exact
//! (a sum of at most K² integer samples, divided by K²; exact for K a power
//! of two). A partial last row or column is dropped, so a `W × H` frame bins
//! to `⌊W / K⌋ × ⌊H / K⌋`.
//!
//! The mean is not rounded back to the sample type: a 2 × 2 mean of 8-bit
//! samples has two more bits than a sample, and rounding them away would add
//! 1/12 grey level² of quantization variance to a pixel whose noise variance
//! binning divided by four.
//!
//! Binning runs on the raw frames before every stage, so the hot-pixel map,
//! the flattener, motion, the slow loop, factors and Extract all see the
//! same binned frames. `examples/common/avi.rs` (`qc_eval`) bins with this
//! function too, so a binned run there reads the frames the app reads.

use super::PreprocessError;

/// A raw sample type that bins: `u8` or `u16`.
pub trait BinSample: Copy {
    fn widen(self) -> u32;
}

impl BinSample for u8 {
    #[inline]
    fn widen(self) -> u32 {
        u32::from(self)
    }
}

impl BinSample for u16 {
    #[inline]
    fn widen(self) -> u32 {
        u32::from(self)
    }
}

/// The binned size of a `width × height` frame at factor `k` (≥ 1).
pub fn binned_dims(width: usize, height: usize, k: usize) -> (usize, usize) {
    (width / k, height / k)
}

/// Bin `src` (whole frames of `width × height`, frame after frame) by `k`
/// into `dst` (the same number of frames at [`binned_dims`]), each pixel the
/// mean of its block. `k = 1` converts each sample to `f32` (exact). Fails on
/// `k = 0`, a frame that bins to nothing, or buffer lengths that are not
/// whole frames of the two sizes.
pub fn bin_frames<T: BinSample>(
    src: &[T],
    width: usize,
    height: usize,
    k: usize,
    dst: &mut [f32],
) -> Result<(), PreprocessError> {
    if k == 0 {
        return Err(PreprocessError::InvalidConfig(
            "spatial binning must be at least 1".into(),
        ));
    }
    let (w, h) = binned_dims(width, height, k);
    if w == 0 || h == 0 {
        return Err(PreprocessError::InvalidDims { width, height });
    }
    let raw = width * height;
    let frames = src.len() / raw;
    if frames * raw != src.len() {
        return Err(PreprocessError::LengthMismatch {
            what: "frames to bin",
            expected: (frames + 1) * raw,
            got: src.len(),
        });
    }
    if dst.len() != frames * w * h {
        return Err(PreprocessError::LengthMismatch {
            what: "binned frames",
            expected: frames * w * h,
            got: dst.len(),
        });
    }
    if k == 1 {
        for (d, &s) in dst.iter_mut().zip(src) {
            *d = s.widen() as f32;
        }
        return Ok(());
    }
    // A block sum is below 2^24 (k² × 65535 for k ≤ 16), so `sum as f32` is
    // exact and the mean is one correctly rounded division.
    let n = (k * k) as f32;
    for (f, out) in src.chunks_exact(raw).zip(dst.chunks_exact_mut(w * h)) {
        for y in 0..h {
            for x in 0..w {
                let mut sum = 0u32;
                for dy in 0..k {
                    let row = (y * k + dy) * width + x * k;
                    sum += f[row..row + k].iter().map(|v| v.widen()).sum::<u32>();
                }
                out[y * w + x] = sum as f32 / n;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mean_keeps_its_fraction_partial_edge_dropped() {
        // 5 × 3 frame at k = 2: 2 × 1 binned, the last column and row dropped.
        #[rustfmt::skip]
        let src: [u8; 15] = [
            1, 2,   10, 11,  99,
            3, 4,   12, 13,  99,
            99, 99, 99, 99,  99,
        ];
        let mut dst = [0f32; 2];
        bin_frames(&src, 5, 3, 2, &mut dst).unwrap();
        // (1+2+3+4)/4 = 2.5, (10+11+12+13)/4 = 11.5: no rounding to u8.
        assert_eq!(dst, [2.5, 11.5]);
        // Quarter steps survive too: (0+0+0+1)/4.
        let mut q = [0f32; 1];
        bin_frames(&[0u8, 0, 0, 1], 2, 2, 2, &mut q).unwrap();
        assert_eq!(q, [0.25]);
    }

    #[test]
    fn u16_keeps_its_range_and_frames_stay_apart() {
        let src: Vec<u16> = vec![65535; 8].into_iter().chain(vec![1; 8]).collect();
        let mut dst = vec![0f32; 4];
        bin_frames(&src, 4, 2, 2, &mut dst).unwrap();
        assert_eq!(dst, [65535.0, 65535.0, 1.0, 1.0]);
    }

    #[test]
    fn k1_converts_and_bad_sizes_fail() {
        let src = [7u8, 8, 9, 10];
        let mut dst = [0f32; 4];
        bin_frames(&src, 2, 2, 1, &mut dst).unwrap();
        assert_eq!(dst, [7.0, 8.0, 9.0, 10.0]);
        assert!(bin_frames(&src, 2, 2, 0, &mut dst).is_err());
        assert!(bin_frames(&src, 1, 4, 2, &mut [0f32; 0]).is_err());
        assert!(bin_frames(&src[..3], 2, 2, 2, &mut [0f32; 1]).is_err());
    }
}
