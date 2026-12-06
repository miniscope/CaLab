//! Spatial binning of raw frames (`input.spatial_binning`): each K × K block
//! of recording pixels becomes one pixel, the block's mean rounded half up,
//! in the frame's own sample type. A partial last row or column is dropped,
//! so a `W × H` frame bins to `⌊W / K⌋ × ⌊H / K⌋`.
//!
//! Binning runs on the raw frames before every stage, so the hot-pixel map,
//! the flattener, motion, the slow loop, factors and Extract all see the
//! same binned frames. `examples/common/avi.rs` (`qc_eval`) bins with this
//! function too, so a binned run there reads the frames the app reads.

use super::PreprocessError;

/// A raw sample type that bins: `u8` or `u16`.
pub trait BinSample: Copy {
    fn widen(self) -> u32;
    /// `v` back in the sample type; `v` never exceeds the type's maximum
    /// (it is a mean of samples of that type).
    fn narrow(v: u32) -> Self;
}

impl BinSample for u8 {
    #[inline]
    fn widen(self) -> u32 {
        u32::from(self)
    }
    #[inline]
    fn narrow(v: u32) -> Self {
        v as u8
    }
}

impl BinSample for u16 {
    #[inline]
    fn widen(self) -> u32 {
        u32::from(self)
    }
    #[inline]
    fn narrow(v: u32) -> Self {
        v as u16
    }
}

/// The binned size of a `width × height` frame at factor `k` (≥ 1).
pub fn binned_dims(width: usize, height: usize, k: usize) -> (usize, usize) {
    (width / k, height / k)
}

/// Bin `src` (whole frames of `width × height`, frame after frame) by `k`
/// into `dst` (the same number of frames at [`binned_dims`]). `k = 1`
/// copies. Fails on `k = 0`, a frame that bins to nothing, or buffer
/// lengths that are not whole frames of the two sizes.
pub fn bin_frames<T: BinSample>(
    src: &[T],
    width: usize,
    height: usize,
    k: usize,
    dst: &mut [T],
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
        dst.copy_from_slice(src);
        return Ok(());
    }
    let n = (k * k) as u32;
    for (f, out) in src.chunks_exact(raw).zip(dst.chunks_exact_mut(w * h)) {
        for y in 0..h {
            for x in 0..w {
                let mut sum = 0u32;
                for dy in 0..k {
                    let row = (y * k + dy) * width + x * k;
                    sum += f[row..row + k].iter().map(|v| v.widen()).sum::<u32>();
                }
                out[y * w + x] = T::narrow((sum + n / 2) / n);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mean_rounded_half_up_partial_edge_dropped() {
        // 5 × 3 frame at k = 2: 2 × 1 binned, the last column and row dropped.
        #[rustfmt::skip]
        let src: [u8; 15] = [
            1, 2,   10, 11,  99,
            3, 4,   12, 13,  99,
            99, 99, 99, 99,  99,
        ];
        let mut dst = [0u8; 2];
        bin_frames(&src, 5, 3, 2, &mut dst).unwrap();
        // (1+2+3+4+2)/4 = 3 (2.5 rounds up); (10+11+12+13+2)/4 = 12 (11.5 up).
        assert_eq!(dst, [3, 12]);
    }

    #[test]
    fn u16_keeps_its_range_and_frames_stay_apart() {
        let src: Vec<u16> = vec![65535; 8].into_iter().chain(vec![1; 8]).collect();
        let mut dst = vec![0u16; 4];
        bin_frames(&src, 4, 2, 2, &mut dst).unwrap();
        assert_eq!(dst, [65535, 65535, 1, 1]);
    }

    #[test]
    fn k1_copies_and_bad_sizes_fail() {
        let src = [7u8, 8, 9, 10];
        let mut dst = [0u8; 4];
        bin_frames(&src, 2, 2, 1, &mut dst).unwrap();
        assert_eq!(dst, src);
        assert!(bin_frames(&src, 2, 2, 0, &mut dst).is_err());
        assert!(bin_frames(&src, 1, 4, 2, &mut [0u8; 0]).is_err());
        assert!(bin_frames(&src[..3], 2, 2, 2, &mut [0u8; 1]).is_err());
    }
}
