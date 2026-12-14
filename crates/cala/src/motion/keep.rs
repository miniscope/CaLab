//! The keep region: the pixels of the registered frame that held data in
//! every frame so far.
//!
//! The sensor's FOV mask is fixed on the sensor; registration moves it in
//! tissue coordinates, so near its edge a registered pixel holds tissue light
//! in some frames and the zeros outside the mask (or a blend with them) in
//! others ([`SourceMask`]). Keep is the part of the frame where that never
//! happened: every consumer that works in tissue coordinates (the trace
//! solve, QC, the slow loop) reads only keep pixels, and a frame is 0 outside
//! keep, as it is outside the FOV mask.
//!
//! Keep only shrinks. For rigid registration it is defined by the bounding
//! box of the shifts seen in the session, not by the exact set of shifts:
//!
//! ```text
//! keep == base AND (AND of SourceMask::fill_rigid(s) over every shift s in the box)
//! ```
//!
//! where `base` is the keep of the earlier sessions (all ones in the first).
//! Until a session's first shift the AND over the box stands in as the
//! session's source mask (unmoved); the first shift replaces it, and from
//! then on keep only shrinks. Four numbers per session define keep, and a
//! box that grows by less than the kernel's resolution changes nothing.

use super::warp::{Interpolation, SourceMask};
use super::MotionError;

/// The band keep lost on each side of the frame, px: the distance from the
/// first (last) row or column that holds a pixel of the run's first source
/// mask to the first (last) that holds a keep pixel. With an empty keep every
/// side is the source mask's extent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KeepBounds {
    pub top: usize,
    pub bottom: usize,
    pub left: usize,
    pub right: usize,
}

/// Inclusive range of anchors along one axis; `None` = empty.
type Span = Option<(isize, isize)>;

/// The anchor states one axis reaches for sample offsets in `[a, b]`
/// (`SourceMask::anchor`): integer anchors and fractional anchors.
fn axis_states(a: f32, b: f32) -> (Span, Span) {
    // Every state reached on `[a, b]` is reached at an endpoint, at an
    // integer or at a half-integer inside it: the offsets of one state form
    // an interval around `k` (integer) or around `k + 0.5` (fractional).
    let mut cand = vec![a, b];
    let (lo, hi) = (a.floor() as isize - 1, b.ceil() as isize + 1);
    for k in lo..=hi {
        for v in [k as f32, k as f32 + 0.5] {
            if v >= a && v <= b {
                cand.push(v);
            }
        }
    }
    let (mut int, mut frac): (Span, Span) = (None, None);
    let grow = |s: &mut Span, k: isize| {
        *s = Some(match *s {
            None => (k, k),
            Some((l, h)) => (l.min(k), h.max(k)),
        });
    };
    for v in cand {
        let (k, integer) = SourceMask::anchor(v);
        if integer {
            grow(&mut int, k);
        } else {
            grow(&mut frac, k);
        }
    }
    (int, frac)
}

fn union(a: Span, b: Span) -> Span {
    match (a, b) {
        (None, s) | (s, None) => s,
        (Some((a0, a1)), Some((b0, b1))) => Some((a0.min(b0), a1.max(b1))),
    }
}

/// `out(y, x) &= AND over (by, bx) in ys x xs of m(y + by, x + bx)` (0 out of
/// the frame); no constraint when either span is empty.
fn and_eroded(m: &[u8], h: usize, w: usize, ys: Span, xs: Span, out: &mut [u8]) {
    let (Some((y0, y1)), Some((x0, x1))) = (ys, xs) else {
        return;
    };
    // Rows: 1 where m is 1 on the whole window [x + x0, x + x1].
    let mut rows = vec![0u8; h * w];
    let mut pre = vec![0u32; w + 1];
    let need = (x1 - x0 + 1) as u32;
    for y in 0..h {
        let r = &m[y * w..(y + 1) * w];
        for x in 0..w {
            pre[x + 1] = pre[x] + u32::from(r[x] != 0);
        }
        for x in 0..w as isize {
            let (s, e) = (x + x0, x + x1);
            if s >= 0 && e < w as isize {
                let n = pre[e as usize + 1] - pre[s as usize];
                rows[y * w + x as usize] = u8::from(n == need);
            }
        }
    }
    // Columns of `rows`, then into `out`.
    let mut pre = vec![0u32; h + 1];
    let need = (y1 - y0 + 1) as u32;
    for x in 0..w {
        for y in 0..h {
            pre[y + 1] = pre[y] + u32::from(rows[y * w + x] != 0);
        }
        for y in 0..h as isize {
            let (s, e) = (y + y0, y + y1);
            let ok = s >= 0 && e < h as isize && pre[e as usize + 1] - pre[s as usize] == need;
            if !ok {
                out[y as usize * w + x] = 0;
            }
        }
    }
}

/// The keep region of a registered recording (see the module docs).
#[derive(Debug, Clone)]
pub struct KeepRegion {
    h: usize,
    w: usize,
    src: SourceMask,
    /// The run's first source mask (the reference of [`KeepRegion::bounds`]).
    first: Vec<u8>,
    /// Keep at the start of the session (the earlier sessions' keep).
    base: Vec<u8>,
    /// The session's shift box: `(dy_min, dy_max, dx_min, dx_max)`.
    shift_box: Option<(f32, f32, f32, f32)>,
    /// The anchor states the box reaches: (y integer, y fractional, x
    /// integer, x fractional).
    states: [Span; 4],
    mask: Vec<u8>,
    version: u32,
}

impl KeepRegion {
    /// Keep before any frame: the source mask (`h * w`, nonzero = inside),
    /// for a bicubic warp (the motion corrector's kernel).
    pub fn new(h: usize, w: usize, source_mask: &[u8]) -> Result<KeepRegion, MotionError> {
        let src = SourceMask::new(h, w, source_mask, Interpolation::Bicubic)?;
        let mask = src.mask().to_vec();
        Ok(KeepRegion {
            h,
            w,
            first: mask.clone(),
            base: vec![1; h * w],
            src,
            shift_box: None,
            states: [None; 4],
            mask,
            version: 0,
        })
    }

    pub fn height(&self) -> usize {
        self.h
    }

    pub fn width(&self) -> usize {
        self.w
    }

    /// 1 = kept (`h * w`).
    pub fn mask(&self) -> &[u8] {
        &self.mask
    }

    /// Pixels kept.
    pub fn area(&self) -> usize {
        self.mask.iter().filter(|&&m| m != 0).count()
    }

    /// Times keep changed since [`KeepRegion::new`] (0: never).
    pub fn version(&self) -> u32 {
        self.version
    }

    /// The band lost per side ([`KeepBounds`]).
    pub fn bounds(&self) -> KeepBounds {
        let extent = |m: &[u8]| -> Option<(usize, usize, usize, usize)> {
            let (mut y0, mut y1, mut x0, mut x1) = (usize::MAX, 0, usize::MAX, 0);
            for (i, &v) in m.iter().enumerate() {
                if v != 0 {
                    let (y, x) = (i / self.w, i % self.w);
                    y0 = y0.min(y);
                    y1 = y1.max(y);
                    x0 = x0.min(x);
                    x1 = x1.max(x);
                }
            }
            (y0 != usize::MAX).then_some((y0, y1, x0, x1))
        };
        let Some((fy0, fy1, fx0, fx1)) = extent(&self.first) else {
            return KeepBounds::default();
        };
        match extent(&self.mask) {
            Some((y0, y1, x0, x1)) => KeepBounds {
                top: y0 - fy0,
                bottom: fy1 - y1,
                left: x0 - fx0,
                right: fx1 - x1,
            },
            None => KeepBounds {
                top: fy1 - fy0 + 1,
                bottom: fy1 - fy0 + 1,
                left: fx1 - fx0 + 1,
                right: fx1 - fx0 + 1,
            },
        }
    }

    /// Take a frame registered by the rigid shift `(dy, dx)` (a
    /// [`super::MotionRecord`]'s `dy`, `dx`; `out(p) = frame(p - s)`).
    /// Returns whether keep changed.
    pub fn extend(&mut self, (dy, dx): (f32, f32)) -> Result<bool, MotionError> {
        if !dy.is_finite() || !dx.is_finite() {
            return Err(MotionError::InvalidRecord("non-finite shift".into()));
        }
        let b = match self.shift_box {
            None => (dy, dy, dx, dx),
            Some((a, b, c, d)) => (a.min(dy), b.max(dy), c.min(dx), d.max(dx)),
        };
        if Some(b) == self.shift_box {
            return Ok(false);
        }
        let first = self.shift_box.is_none();
        self.shift_box = Some(b);
        // `fill_rigid` samples the source at offset `-s`.
        let (yi, yf) = axis_states(-b.1, -b.0);
        let (xi, xf) = axis_states(-b.3, -b.2);
        let states = [yi, yf, xi, xf];
        if states == self.states {
            return Ok(false);
        }
        self.states = states;
        let (h, w) = (self.h, self.w);
        let mut m = self.base.clone();
        let core = self.src.core();
        and_eroded(core, h, w, union(yi, yf), xf, &mut m);
        and_eroded(core, h, w, yf, union(xi, xf), &mut m);
        and_eroded(self.src.mask(), h, w, yi, xi, &mut m);
        Ok(self.replace(m, !first))
    }

    /// Take a frame whose validity (1 = every sample from inside the source
    /// mask, as [`super::Warper::fill_validity`] or
    /// [`super::MotionCorrector::validity`] give it) is `valid`: keep ANDs
    /// it. For non-rigid registration, where no shift box describes the
    /// warp. Returns whether keep changed.
    pub fn extend_valid(&mut self, valid: &[u8]) -> Result<bool, MotionError> {
        if valid.len() != self.mask.len() {
            return Err(MotionError::SizeMismatch("validity size".into()));
        }
        if !self.mask.iter().zip(valid).any(|(&k, &v)| k != 0 && v == 0) {
            return Ok(false);
        }
        let m: Vec<u8> = self
            .mask
            .iter()
            .zip(valid)
            .map(|(&k, &v)| u8::from(k != 0 && v != 0))
            .collect();
        Ok(self.replace(m, true))
    }

    /// A new session starts: its frames are registered from `source_mask`
    /// (the FOV mask as the session warp moved it). Keep stays the
    /// intersection with the earlier sessions' keep; the session's shift box
    /// starts empty. Returns whether keep changed.
    pub fn begin_session(&mut self, source_mask: &[u8]) -> Result<bool, MotionError> {
        self.src = SourceMask::new(self.h, self.w, source_mask, Interpolation::Bicubic)?;
        self.base = self.mask.clone();
        self.shift_box = None;
        self.states = [None; 4];
        let m: Vec<u8> = self
            .base
            .iter()
            .zip(self.src.mask())
            .map(|(&k, &s)| u8::from(k != 0 && s != 0))
            .collect();
        Ok(self.replace(m, true))
    }

    /// `shrinks`: `m` is a subset of the current mask (all but a session's
    /// first shift).
    fn replace(&mut self, m: Vec<u8>, shrinks: bool) -> bool {
        debug_assert!(!shrinks || m.iter().zip(&self.mask).all(|(&n, &o)| n <= o));
        if m == self.mask {
            return false;
        }
        self.mask = m;
        self.version += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rng(seed: &mut u64) -> f32 {
        *seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((*seed >> 40) as f32) / (1u64 << 24) as f32
    }

    /// AND of `fill_rigid` over offsets that reach every anchor state of the
    /// box: a fine grid plus integers, half-integers and points within the
    /// integer snap of an integer.
    fn brute(src: &SourceMask, b: (f32, f32, f32, f32)) -> Vec<u8> {
        let axis = |lo: f32, hi: f32| {
            let mut v = vec![lo, hi];
            let mut t = lo;
            while t < hi {
                v.push(t);
                t += 0.05;
            }
            for k in (lo.floor() as i32 - 1)..=(hi.ceil() as i32 + 1) {
                for d in [-2e-4, -5e-5, 0.0, 5e-5, 2e-4, 0.5] {
                    let x = k as f32 + d;
                    if x >= lo && x <= hi {
                        v.push(x);
                    }
                }
            }
            v
        };
        let (h, w) = (src.height(), src.width());
        let mut out = vec![1u8; h * w];
        let mut one = vec![0u8; h * w];
        for &dy in &axis(b.0, b.1) {
            for &dx in &axis(b.2, b.3) {
                src.fill_rigid((dy, dx), &mut one).unwrap();
                for (o, &v) in out.iter_mut().zip(&one) {
                    *o &= v;
                }
            }
        }
        out
    }

    fn disk(h: usize, w: usize, r: f32) -> Vec<u8> {
        let (cy, cx) = (h as f32 / 2.0, w as f32 / 2.0);
        (0..h * w)
            .map(|i| {
                let (y, x) = ((i / w) as f32 - cy, (i % w) as f32 - cx);
                u8::from(y * y + x * x <= r * r)
            })
            .collect()
    }

    #[test]
    fn keep_is_the_and_over_the_shift_box() {
        let (h, w) = (24, 31);
        let masks = [vec![1u8; h * w], disk(h, w, 11.0), {
            let mut m = vec![0u8; h * w];
            for y in 2..h - 3 {
                for x in 4..w - 1 {
                    m[y * w + x] = 1;
                }
            }
            m
        }];
        let mut seed = 7u64;
        let fixed: [&[(f32, f32)]; 6] = [
            &[(0.0, 0.0)],
            &[(1.0, -2.0)],
            &[(0.0, 0.0), (0.0, 0.3)],
            &[(2.99995, 0.0), (3.4, 0.0)],
            &[(-1.0, 1.0), (1.0, -1.0)],
            &[(40.0, 0.0)],
        ];
        for m in &masks {
            let src = SourceMask::new(h, w, m, Interpolation::Bicubic).unwrap();
            let mut sets: Vec<Vec<(f32, f32)>> = fixed.iter().map(|s| s.to_vec()).collect();
            for _ in 0..25 {
                let n = 1 + (rng(&mut seed) * 6.0) as usize;
                let mut s = Vec::with_capacity(n);
                for _ in 0..n {
                    let mut v = [0.0f32; 2];
                    for c in &mut v {
                        *c = rng(&mut seed) * 9.0 - 4.5;
                        if rng(&mut seed) < 0.3 {
                            *c = c.round();
                        }
                    }
                    s.push((v[0], v[1]));
                }
                sets.push(s);
            }
            for shifts in sets {
                let mut k = KeepRegion::new(h, w, m).unwrap();
                let mut one = vec![0u8; h * w];
                for &s in &shifts {
                    k.extend(s).unwrap();
                    // Safety: no kept pixel was ever invalid.
                    src.fill_rigid(s, &mut one).unwrap();
                    assert!(k.mask().iter().zip(&one).all(|(&a, &b)| a <= b));
                }
                let b = shifts
                    .iter()
                    .fold((f32::MAX, f32::MIN, f32::MAX, f32::MIN), |b, &(dy, dx)| {
                        (b.0.min(dy), b.1.max(dy), b.2.min(dx), b.3.max(dx))
                    });
                assert_eq!(k.mask(), &brute(&src, b)[..], "shifts {shifts:?}");
            }
        }
    }

    #[test]
    fn keep_only_shrinks_and_counts_changes() {
        let (h, w) = (20, 20);
        let mut k = KeepRegion::new(h, w, &vec![1; h * w]).unwrap();
        assert_eq!(k.area(), h * w);
        assert!(!k.extend((0.0, 0.0)).unwrap());
        assert!(k.extend((2.0, 0.0)).unwrap());
        assert_eq!(k.version(), 1);
        let a = k.area();
        // Inside the box: no change.
        assert!(!k.extend((1.0, 0.0)).unwrap());
        assert!(!k.extend((1.5, 0.0)).unwrap());
        assert_eq!(k.area(), a);
        assert_eq!(
            k.bounds(),
            KeepBounds {
                top: 3,
                bottom: 1,
                left: 1,
                right: 2
            }
        );
        // A new session intersects.
        let mut m = vec![1u8; h * w];
        m[..w].fill(0);
        m[w..2 * w].fill(0);
        m[2 * w..4 * w].fill(0);
        assert!(k.begin_session(&m).unwrap());
        assert_eq!(k.bounds().top, 4);
        assert!(k.extend((-2.5, 0.0)).unwrap());
        // The session's first shift replaces its unmoved source mask: row 3
        // holds data again (sampled from rows 4 and below).
        assert_eq!(k.bounds().bottom, 4);
        assert_eq!(k.bounds().top, 3);
        // Validity ANDs.
        let mut v = k.mask().to_vec();
        v[10 * w + 10] = 0;
        assert!(k.extend_valid(&v).unwrap());
        assert_eq!(k.mask()[10 * w + 10], 0);
        assert!(!k.extend_valid(&v).unwrap());
    }
}
