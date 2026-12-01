//! Running footprint statistics: every fitting frame refines every cell.
//!
//! The tile reservoir holds a few dozen frames per tile, so a footprint
//! re-estimated from it is noisy and changes on every visit (v2 made about
//! two refinements per cell per minute on real data, and the noise made
//! cells drift onto their neighbours). The fast loop, though, solves *every*
//! frame for every cell. Correlating each cell's own-signal residual
//! `r_t = y_t − model_t − level_t + h_t c_t` with a trace of the cell over
//! all fitting frames gives the footprint with the trace held fixed,
//!
//! `h(p) = cov(r(p), z) / cov(x, z)`,
//!
//! on a disk somewhat wider than the cell's support, so a footprint that
//! covers only part of its cell (a fragment) sees the rest of the cell in
//! its residual and grows to it. Centring removes static light and makes an
//! independent neighbour's signal average out instead of leaking in (the
//! overstretching Raymond Chang's cala ran into with uncentred updates).
//! The noise of `h` falls as `1 / sqrt(frames)`, so successive estimates
//! converge and the refinements they drive die out.
//!
//! The moments are kept per pixel class (block parity) with a separate
//! instrument `z` and regressor `x`, `h = cov(r, z) / cov(x, z)` scaled by
//! `λ = cov(x, z) / var(z)` in the standard error. Both are the fast loop's
//! trace `c_t` (`λ = 1`), so a pixel's noise enters its own estimate through
//! the trace. Cross-fitted instruments (leave one frame out, other parity)
//! were measured in S1.2 and gave no gain
//! (`tools/cala-eval/results/2026-11-11-s12-crossfit.md`); they were removed
//! after a64cd09.
//!
//! The own-signal term `h_t c_t` uses the column the fast loop had at frame
//! `t`, so it cancels that frame's own model exactly whatever the footprint
//! was then. Old frames are forgotten with a half-life, because the other
//! cells' footprints (and so the residual) keep improving. Held-out frames
//! are never accumulated: the slow loop's tests stay out of sample.
//!
//! The slow loop keeps a cell's per-pixel sums in mean-field form
//! ([`MeanField`]): the part every cell shares (`Σ w (y − model)`) is one field
//! for the whole frame, and a cell's own per-pixel work on a frame is one
//! multiply-add per disk pixel when its trace is non-zero and none when it is
//! zero. It is the same estimator as the plain per-frame push, with the terms
//! summed in another order, so the two agree to rounding
//! (`tools/cala-eval/results/2026-11-27-mean-field-fpstats.md`). A disk that
//! meets a missing sample, and a non-finite ring level, turn the cell's sums
//! plain for good ([`FpStats::push_frame`]).

use crate::compress::moments::CellSums;
use std::borrow::Cow;

/// Trace moments of one pixel class over the frames that pushed it:
/// `[Σ w, Σ w², Σ w z, Σ w z², Σ w x, Σ w x z]` (`z` the instrument, `x`
/// the regressor; both are the fast loop's trace).
pub(crate) type Mom = [f64; 6];

/// Statistics of one cell on a disk around its support.
///
/// The per-pixel sums are in one of two forms ([`Sums`]). Everything that
/// reads or writes them as plain sums goes through the plain form: the
/// readers through a [`Plain`] view ([`FpStats::plain`]), the plain pushes
/// and [`FpStats::seed_new`] by taking the loop's field and turning the cell
/// plain first. The mean-field pushes go through [`FpStats::mean_field`].
#[derive(Debug, Clone)]
pub(crate) struct FpStats {
    /// Disk centre and radius, px.
    pub center: (f32, f32),
    pub radius: f32,
    /// Global pixels of the disk (FOV only), row-major.
    pub pix: Vec<u32>,
    /// Block parity (pixel class, 0 or 1) of each pixel of `pix`, and the
    /// block side it was computed with.
    pub cls: Vec<u8>,
    pub blk: u32,
    /// Trace moments per pixel class.
    pub m: [Mom; 2],
    /// The class moments over alternate blocks of [`SPLIT_BLOCK_FRAMES`]
    /// frames only (split-half block A; see [`PlainSums::half_rc`]).
    pub half_m: [Mom; 2],
    /// Library version the column below belongs to, and that version's
    /// filtered column on `pix` (moat included).
    pub version: u64,
    pub col: Vec<f32>,
    /// Frames pushed (the split-half block counter).
    pub k: u64,
    /// Cache of `pix` as contiguous row runs ([`pixel_runs`]; empty until
    /// a push first needs it).
    pub runs: Vec<(u32, u32)>,
    /// The per-pixel sums.
    pub sums: Sums,
}

/// The two forms of a cell's per-pixel sums.
#[derive(Debug, Clone)]
pub(crate) enum Sums {
    /// The sums themselves.
    Plain(PlainSums),
    /// Their terms against the loop's shared field ([`MeanField`]). A cell
    /// with per-pixel moments is never in this form.
    MeanField(MeanField),
}

/// A cell's per-pixel sums in plain form.
#[derive(Debug, Clone, Default)]
pub(crate) struct PlainSums {
    /// `Σ w r(p) z` and `Σ w r(p)`.
    pub rc: Vec<f32>,
    pub r: Vec<f32>,
    /// Split-half: the same sums over split-half block A only. The support
    /// rule measures its standard error from them ([`Plain::halves`]).
    pub half_rc: Vec<f32>,
    pub half_r: Vec<f32>,
    /// Per-pixel moments over the frames in which the pixel was valid:
    /// `None` until a missing pixel has been pushed (a disk away from the
    /// FOV edge never needs them, and keeps the class moments).
    pub pm: Option<PixMoments>,
    /// The split-half sums' per-pixel moments.
    pub half_pm: Option<PixMoments>,
}

impl PlainSums {
    /// Zero sums on `n` pixels, without per-pixel moments.
    fn zeros(n: usize) -> PlainSums {
        PlainSums {
            rc: vec![0.0; n],
            r: vec![0.0; n],
            half_rc: vec![0.0; n],
            half_r: vec![0.0; n],
            pm: None,
            half_pm: None,
        }
    }
}

/// The per-pixel sums of one cell in mean-field form.
///
/// With `P(p) = Σ_t w_t d_t(p)` the loop's shared field of residuals `d = y −
/// model` over every frame pushed to all cells, the plain sums are
///
/// - `r = P + rb − l[0] + col·s[0]`,
/// - `rc = rcx − l[1] + col·s[1]`,
/// - `half_r = [in_a]·P + hb − hl[0] + col·hs[0]`,
/// - `half_rc = hrcx − hl[1] + col·hs[1]`,
///
/// the same terms as the plain push, summed in a different order: the field
/// carries the part every cell shares, `rb` cancels the field before the cell
/// joined, `rcx` takes `w c d` on frames where the trace is non-zero, and the
/// level and own-signal terms are scalars (`l = [Σ w level, Σ w c level]`,
/// `s = [Σ w c, Σ w c²]` since the column last changed, when they are folded
/// into `rb` and `rcx`). A push for a subset of cells (which leaves the field
/// alone) adds `w d` to `rb` directly. `in_a`: `hb` holds `−P` of the start of
/// the current split-half block A.
#[derive(Debug, Clone, Default)]
pub(crate) struct MeanField {
    pub rb: Vec<f64>,
    pub rcx: Vec<f32>,
    pub hb: Vec<f64>,
    pub hrcx: Vec<f32>,
    pub l: [f64; 2],
    pub hl: [f64; 2],
    pub s: [f64; 2],
    pub hs: [f64; 2],
    pub in_a: bool,
    /// Pushes of the field this cell's sums account for (the loop sweeps the
    /// cells a field push did not reach; see [`MeanCell::exclude`]).
    pub gen: u64,
}

impl MeanField {
    /// The plain sums of a cell on `pix` with column `col` under the field
    /// `p` (one value per frame pixel), rounded to f32 once.
    fn plain_sums(&self, pix: &[u32], col: &[f32], p: &[f64]) -> PlainSums {
        let n = pix.len();
        let colv = |i: usize| col.get(i).map_or(0.0, |&v| f64::from(v));
        let mut out = [(); 4].map(|_| Vec::with_capacity(n));
        for (i, &q) in pix.iter().enumerate() {
            let (pv, ci) = (p[q as usize], colv(i));
            let ha = if self.in_a { pv } else { 0.0 };
            out[0].push((f64::from(self.rcx[i]) - self.l[1] + ci * self.s[1]) as f32);
            out[1].push((pv + self.rb[i] - self.l[0] + ci * self.s[0]) as f32);
            out[2].push((f64::from(self.hrcx[i]) - self.hl[1] + ci * self.hs[1]) as f32);
            out[3].push((ha + self.hb[i] - self.hl[0] + ci * self.hs[0]) as f32);
        }
        let [rc, r, half_rc, half_r] = out;
        PlainSums {
            rc,
            r,
            half_rc,
            half_r,
            pm: None,
            half_pm: None,
        }
    }
}

/// The residual `d = y − model` of one frame (NaN where it is not finite: a
/// missing sample) and, when the frame has missing samples, their running
/// count, so a disk is checked per row run instead of per pixel.
#[derive(Debug, Clone, Default)]
pub(crate) struct Residual {
    pub d: Vec<f32>,
    /// `miss[p]`: missing samples before pixel `p` (`len + 1` entries); empty
    /// when the frame has none.
    miss: Vec<u32>,
}

impl Residual {
    /// `d = y − model` for one frame.
    pub fn fill(&mut self, frame: &[f32], model: &[f32]) {
        self.d.resize(frame.len(), 0.0);
        // `y − model` is finite exactly when both are (and it does not
        // overflow).
        for ((d, &y), &m) in self.d.iter_mut().zip(frame).zip(model) {
            let v = y - m;
            *d = if v.is_finite() { v } else { f32::NAN };
        }
        let any = self.d.iter().fold(false, |a, v| a | v.is_nan());
        self.miss.clear();
        if any {
            self.miss.reserve(self.d.len() + 1);
            let mut n = 0u32;
            self.miss.push(0);
            for v in &self.d {
                n += u32::from(v.is_nan());
                self.miss.push(n);
            }
        }
    }

    /// Whether the pixels of `runs` include a missing sample.
    pub fn missing_in(&self, runs: &[(u32, u32)]) -> bool {
        !self.miss.is_empty()
            && runs
                .iter()
                .any(|&(s, l)| self.miss[(s + l) as usize] != self.miss[s as usize])
    }

    /// Add `w d` to the field `p` (missing samples add nothing).
    pub fn add_to(&self, p: &mut [f64], w: f32) {
        let wf = f64::from(w);
        if self.miss.is_empty() {
            for (a, &v) in p.iter_mut().zip(&self.d) {
                *a += wf * f64::from(v);
            }
        } else {
            for (a, &v) in p.iter_mut().zip(&self.d) {
                if !v.is_nan() {
                    *a += wf * f64::from(v);
                }
            }
        }
    }
}

/// Frames per split-half block: a push with counter `k` goes to block A when
/// `k / SPLIT_BLOCK_FRAMES` is even (the statistics' and the cluster
/// stores' split halves).
pub(crate) const SPLIT_BLOCK_FRAMES: u64 = 256;

/// A pixel is trusted only when it was valid in at least this share of the
/// (forgetting-weighted) frames: below it the estimate rests on too few
/// frames to centre, and the pixel keeps "no signal" (0), as a new pixel does.
pub(crate) const MIN_VALID_SHARE: f64 = 0.1;

/// Block parity of global pixel `p`: `(⌊y/blk⌋ + ⌊x/blk⌋) mod 2`.
#[inline]
pub(crate) fn parity(p: u32, width: usize, blk: u32) -> u8 {
    let (y, x) = (p as usize / width, p as usize % width);
    let b = blk.max(1) as usize;
    ((y / b + x / b) % 2) as u8
}

/// Block side of the parity split for cells of diameter `d`, px: half a
/// cell, longer than the residual's 2–4 px correlation length and short
/// enough that every support (radius ≥ 6 px) covers blocks of both parities.
pub(crate) fn parity_block(cell_diameter_px: f32) -> u32 {
    (cell_diameter_px / 2.0).round().max(1.0) as u32
}

/// `λ = cov(x, z) / var(z)` of class moments (`None` when the instrument
/// has no variance or does not follow the regressor). Exactly 1 when the
/// regressor is the instrument (as the slow loop pushes).
fn lambda(m: &Mom) -> Option<f64> {
    let [n, _, s1, s2, sx, sxz] = *m;
    if !(n > 0.0) {
        return None;
    }
    if s1 == sx && s2 == sxz {
        return Some(1.0);
    }
    let vz = s2 - s1 * s1 / n;
    let cxz = sxz - sx * s1 / n;
    (vz > 0.0 && cxz > 0.0).then(|| cxz / vz)
}

/// Per-pixel `Σ w`, `Σ w²`, `Σ w z`, `Σ w z²` over the frames in which the
/// pixel was valid (a missing sample has zero weight, not a value). Same
/// roles as the first four class moments, one set per pixel of the disk.
#[derive(Debug, Clone, Default)]
pub(crate) struct PixMoments {
    pub n: Vec<f64>,
    pub n2: Vec<f64>,
    pub s1: Vec<f64>,
    pub s2: Vec<f64>,
}

impl PixMoments {
    /// Every pixel starts with its class moments: all frames so far saw it
    /// valid (the missing samples are new).
    pub fn filled(cls: &[u8], m: &[Mom; 2]) -> PixMoments {
        let f = |j: usize| cls.iter().map(|&c| m[c as usize][j]).collect();
        PixMoments {
            n: f(0),
            n2: f(1),
            s1: f(2),
            s2: f(3),
        }
    }

    #[inline]
    fn add(&mut self, i: usize, w: f64, c: f64) {
        self.n[i] += w;
        self.n2[i] += w * w;
        self.s1[i] += w * c;
        self.s2[i] += w * c * c;
    }

    fn scale(&mut self, f: f64) {
        self.n.iter_mut().for_each(|v| *v *= f);
        self.n2.iter_mut().for_each(|v| *v *= f * f);
        self.s1.iter_mut().for_each(|v| *v *= f);
        self.s2.iter_mut().for_each(|v| *v *= f);
    }

    fn get(&self, i: usize) -> [f64; 4] {
        [self.n[i], self.n2[i], self.s1[i], self.s2[i]]
    }

    /// The moments of pixel `i` minus those of `other` (the other
    /// split-half block).
    fn minus(&self, other: &PixMoments, i: usize) -> [f64; 4] {
        let (a, b) = (self.get(i), other.get(i));
        [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]]
    }

    /// Keep the pixels `new_pix` shares with `old_pix` (both sorted); the
    /// other pixels get their class's moments `fresh`.
    fn moved(&self, old_pix: &[u32], new_pix: &[u32], cls: &[u8], fresh: &[Mom; 2]) -> PixMoments {
        let mut out = PixMoments::filled(cls, fresh);
        let mut j = 0;
        for (i, &p) in new_pix.iter().enumerate() {
            while j < old_pix.len() && old_pix[j] < p {
                j += 1;
            }
            if j < old_pix.len() && old_pix[j] == p {
                out.n[i] = self.n[j];
                out.n2[i] = self.n2[j];
                out.s1[i] = self.s1[j];
                out.s2[i] = self.s2[j];
            }
        }
        out
    }
}

/// The regression `(rc - r m) / vz`, `m = s1 / n`, `vz = s2 - s1^2 / n` of
/// one pixel from its moments `[n, n2, s1, s2]`, and its standard error per
/// unit pixel noise `1 / sqrt(n_eff vz / n)` (both before the division by
/// `λ`). `None` when the pixel has too little valid weight (`<
/// MIN_VALID_SHARE * n_ref`) or the instrument no variance.
fn pixel_estimate(rc: f64, r: f64, m: [f64; 4], n_ref: f64) -> Option<(f32, f64)> {
    let [n, n2, s1, s2] = m;
    if !(n > 0.0) || !(n2 > 0.0) || n < MIN_VALID_SHARE * n_ref {
        return None;
    }
    let vc = s2 - s1 * s1 / n;
    if !(vc > 0.0) {
        return None;
    }
    let h = ((rc - r * (s1 / n)) / vc) as f32;
    let se = 1.0 / ((n * n / n2) * (vc / n)).sqrt();
    Some((h, se))
}

/// The estimate of pixel `i` from `rc`, `r` and its (or its class's)
/// moments `m`, before `λ`, and its standard error.
fn pixel(i: usize, rc: f64, r: f64, pm: Option<&PixMoments>, m: &Mom) -> Option<(f32, f64)> {
    let mm = match pm {
        Some(pm) => pm.get(i),
        None => [m[0], m[1], m[2], m[3]],
    };
    pixel_estimate(rc, r, mm, m[0])
}

/// Median of the finite values (`INFINITY` when there are none).
fn median_finite(mut v: Vec<f64>) -> f64 {
    v.retain(|x| x.is_finite());
    if v.is_empty() {
        return f64::INFINITY;
    }
    let mid = v.len() / 2;
    *v.select_nth_unstable_by(mid, f64::total_cmp).1
}

/// The class moments and the frame counter, after the pixels of a frame.
fn finish_push(
    m: &mut [Mom; 2],
    half_m: &mut [Mom; 2],
    k: &mut u64,
    z: [f32; 2],
    x: f32,
    w: f32,
    in_half: bool,
) {
    let (wf, xf) = (f64::from(w), f64::from(x));
    for c in 0..2 {
        if z[c].is_nan() {
            continue;
        }
        let zf = f64::from(z[c]);
        add_mom(&mut m[c], wf, zf, xf);
        if in_half {
            add_mom(&mut half_m[c], wf, zf, xf);
        }
    }
    *k += 1;
}

impl FpStats {
    /// Empty statistics on the FOV pixels of the disk `(center, radius)`,
    /// pixel classes from blocks of side `blk`.
    pub fn new(
        center: (f32, f32),
        radius: f32,
        width: usize,
        height: usize,
        fov: &[u8],
        blk: u32,
    ) -> FpStats {
        let pix = disk_pixels(center, radius, width, height, fov);
        let n = pix.len();
        let cls = pix.iter().map(|&p| parity(p, width, blk)).collect();
        FpStats {
            center,
            radius,
            pix,
            cls,
            blk,
            m: [[0.0; 6]; 2],
            half_m: [[0.0; 6]; 2],
            version: u64::MAX,
            col: Vec::new(),
            k: 0,
            runs: Vec::new(),
            sums: Sums::Plain(PlainSums::zeros(n)),
        }
    }

    /// These statistics with plain sums: a mean-field cell's sums are
    /// computed under the field `p` (the loop's current one, one value per
    /// frame pixel); a plain cell's are borrowed.
    pub fn plain(&self, p: &[f64]) -> Plain<'_> {
        let sums = match &self.sums {
            Sums::Plain(s) => Cow::Borrowed(s),
            Sums::MeanField(mf) => Cow::Owned(mf.plain_sums(&self.pix, &self.col, p)),
        };
        Plain { st: self, sums }
    }

    /// The plain view of a cell already in plain form (`None` for a
    /// mean-field cell, whose sums need the loop's field).
    pub fn as_plain(&self) -> Option<Plain<'_>> {
        match &self.sums {
            Sums::Plain(s) => Some(Plain {
                st: self,
                sums: Cow::Borrowed(s),
            }),
            Sums::MeanField(_) => None,
        }
    }

    /// The plain sums, taken out of `self.sums` (a mean-field cell's computed
    /// under the field `p`); `self.sums` is left as empty plain sums until
    /// the caller puts them back.
    fn take_plain(&mut self, p: &[f64]) -> PlainSums {
        match std::mem::replace(&mut self.sums, Sums::Plain(PlainSums::default())) {
            Sums::Plain(s) => s,
            Sums::MeanField(mf) => mf.plain_sums(&self.pix, &self.col, p),
        }
    }

    /// Turn a mean-field cell into a plain one under the field `p` (no-op
    /// for a plain cell).
    pub fn materialise(&mut self, p: &[f64]) {
        let s = self.take_plain(p);
        self.sums = Sums::Plain(s);
    }

    /// Whether the support disk `(center, radius)` lies inside this disk.
    pub fn covers(&self, center: (f32, f32), radius: f32) -> bool {
        let d = ((center.0 - self.center.0).powi(2) + (center.1 - self.center.1).powi(2)).sqrt();
        d + radius <= self.radius + 0.5
    }

    /// Start the pixels of this disk that are not in `old_pix` (sorted; the
    /// disk before [`Plain::moved`]) at the current model: after `col` is
    /// set, their sums are made so that [`Plain::estimate`] and both
    /// [`Plain::halves`] return exactly `col` there (a new pixel otherwise
    /// starts at zero sums under the full trace moments, which dilutes its
    /// estimate toward 0 for about a half-life). Real frames then pull it
    /// toward the truth. A class without a usable `λ` is left alone. The
    /// cell is plain afterwards (under the field `p`).
    pub fn seed_new(&mut self, p: &[f64], old_pix: &[u32]) {
        let mut s = self.take_plain(p);
        self.seed_new_in(&mut s, old_pix);
        self.sums = Sums::Plain(s);
    }

    fn seed_new_in(&self, s: &mut PlainSums, old_pix: &[u32]) {
        if self.col.len() != self.pix.len() {
            return;
        }
        let lam = [0, 1].map(|c| lambda(&self.m[c]));
        let mut j = 0;
        for i in 0..self.pix.len() {
            let p = self.pix[i];
            while j < old_pix.len() && old_pix[j] < p {
                j += 1;
            }
            if j < old_pix.len() && old_pix[j] == p {
                continue;
            }
            let c = self.cls[i] as usize;
            let Some(l) = lam[c] else {
                continue;
            };
            let v = f64::from(self.col[i]) * l;
            let (full, half) = match (&s.pm, &s.half_pm) {
                (Some(pm), Some(hpm)) => ([pm.s1[i], pm.s2[i]], [hpm.s1[i], hpm.s2[i]]),
                _ => (
                    [self.m[c][2], self.m[c][3]],
                    [self.half_m[c][2], self.half_m[c][3]],
                ),
            };
            s.r[i] = (v * full[0]) as f32;
            s.rc[i] = (v * full[1]) as f32;
            s.half_r[i] = (v * half[0]) as f32;
            s.half_rc[i] = (v * half[1]) as f32;
        }
    }

    /// Scale all sums (renormalisation of the forgetting weights), in either
    /// form.
    pub fn scale(&mut self, f: f32) {
        let ff = f64::from(f);
        match &mut self.sums {
            Sums::Plain(s) => {
                s.rc.iter_mut().for_each(|v| *v *= f);
                s.r.iter_mut().for_each(|v| *v *= f);
                s.half_rc.iter_mut().for_each(|v| *v *= f);
                s.half_r.iter_mut().for_each(|v| *v *= f);
                if let Some(pm) = &mut s.pm {
                    pm.scale(ff);
                }
                if let Some(pm) = &mut s.half_pm {
                    pm.scale(ff);
                }
            }
            Sums::MeanField(mf) => {
                mf.rcx.iter_mut().for_each(|v| *v *= f);
                mf.hrcx.iter_mut().for_each(|v| *v *= f);
                mf.rb.iter_mut().for_each(|v| *v *= ff);
                mf.hb.iter_mut().for_each(|v| *v *= ff);
                for v in
                    mf.l.iter_mut()
                        .chain(&mut mf.hl)
                        .chain(&mut mf.s)
                        .chain(&mut mf.hs)
                {
                    *v *= ff;
                }
            }
        }
        for m in self.m.iter_mut().chain(self.half_m.iter_mut()) {
            scale_mom(m, ff);
        }
    }

    /// `λ` of each pixel class (1 for a class without a usable one, whose
    /// estimate is then `None` anyway).
    pub fn lambdas(&self) -> [f64; 2] {
        [0, 1].map(|c| lambda(&self.m[c]).unwrap_or(1.0))
    }

    /// Whether every pixel class present on the disk has an estimate: its
    /// instrument varies and follows the regressor.
    fn classes_ok(&self) -> bool {
        (0..2).all(|c| !self.cls.contains(&(c as u8)) || lambda(&self.m[c]).is_some())
    }

    /// The per-pixel moments (only a plain cell can have them).
    pub fn pix_moments(&self) -> Option<&PixMoments> {
        match &self.sums {
            Sums::Plain(s) => s.pm.as_ref(),
            Sums::MeanField(_) => None,
        }
    }

    /// Standard error of the estimate per unit pixel noise, the median over
    /// the disk's pixels of `1 / sqrt(n_eff var(z)) / λ`, `n_eff = (Σ w)² /
    /// Σ w²` (over the frames that saw the pixel). Needs only the moments, so
    /// it reads either form.
    pub fn std_err(&self) -> f64 {
        let lam = [0, 1].map(|c| lambda(&self.m[c]));
        let pm = self.pix_moments();
        median_finite(
            (0..self.pix.len())
                .map(|i| {
                    let c = self.cls[i] as usize;
                    let Some(l) = lam[c] else {
                        return f64::INFINITY;
                    };
                    let mm = &self.m[c];
                    let [n, n2, s1, s2] = match pm {
                        Some(pm) => pm.get(i),
                        None => [mm[0], mm[1], mm[2], mm[3]],
                    };
                    if !(n > 0.0) || !(n2 > 0.0) || n < MIN_VALID_SHARE * mm[0] {
                        return f64::INFINITY;
                    }
                    let vc = (s2 - s1 * s1 / n).max(0.0) / n;
                    if vc > 0.0 {
                        1.0 / ((n * n / n2) * vc).sqrt() / l
                    } else {
                        f64::INFINITY
                    }
                })
                .collect(),
        )
    }

    /// Add one frame: `r` on `pix`, the instrument `z[c]` of each pixel
    /// class `c` (NaN: the class is not updated this frame), the regressor
    /// `x`, weight `w`. A NaN in `r` is a missing sample: it has zero
    /// weight in that pixel's moments (see [`PixMoments`]) rather than a
    /// value. The slow loop passes `z = [c, c]` and `x = c`. The cell is
    /// plain afterwards (under the field `p`).
    pub fn push(&mut self, p: &[f64], r: &[f32], z: [f32; 2], x: f32, w: f32) {
        let mut s = self.take_plain(p);
        self.push_in(&mut s, r, z, x, w);
        self.sums = Sums::Plain(s);
    }

    /// [`FpStats::push`] on the plain sums `s`.
    fn push_in(&mut self, s: &mut PlainSums, r: &[f32], z: [f32; 2], x: f32, w: f32) {
        if x.is_nan() || z.iter().all(|v| v.is_nan()) {
            return;
        }
        if s.pm.is_none() && !r.iter().any(|v| v.is_nan()) {
            let in_half = (self.k / SPLIT_BLOCK_FRAMES).is_multiple_of(2);
            for (i, &v) in r.iter().enumerate() {
                let c = self.cls[i] as usize;
                let zc = z[c];
                if zc.is_nan() {
                    continue;
                }
                let wz = w * zc;
                s.rc[i] += wz * v;
                s.r[i] += w * v;
                if in_half {
                    s.half_rc[i] += wz * v;
                    s.half_r[i] += w * v;
                }
            }
            self.finish_push(z, x, w, in_half);
            return;
        }
        self.push_masked(s, r, z, x, w);
    }

    /// The plain push of one fitting frame (cells whose disk met a missing
    /// sample): the residual `r = y − model − level + col c` on the disk (a non-finite `y` is a
    /// missing sample), with `c` the instrument and regressor. The same
    /// arithmetic, element by element, as building `r` and calling
    /// `push(p, r, [c, c], c, w)`, but read in contiguous row runs and, for a
    /// complete disk, accumulated in vectorisable loops without per-pixel class lookups or branches.
    /// `buf` is scratch. `col` must be the column on `pix` (or empty with
    /// `c == 0`). The cell is plain afterwards (under the field `p`).
    #[allow(clippy::too_many_arguments)]
    pub fn push_frame(
        &mut self,
        p: &[f64],
        frame: &[f32],
        model: &[f32],
        level: f32,
        c: f32,
        w: f32,
        buf: &mut Vec<f32>,
    ) {
        let mut s = self.take_plain(p);
        self.push_frame_in(&mut s, frame, model, level, c, w, buf);
        self.sums = Sums::Plain(s);
    }

    /// [`FpStats::push_frame`] on the plain sums `s`.
    #[allow(clippy::too_many_arguments)]
    fn push_frame_in(
        &mut self,
        s: &mut PlainSums,
        frame: &[f32],
        model: &[f32],
        level: f32,
        c: f32,
        w: f32,
        buf: &mut Vec<f32>,
    ) {
        let n = self.pix.len();
        if self.runs.is_empty() && n > 0 {
            self.runs = pixel_runs(&self.pix);
        }
        // Scratch of at least `n` (grown only: no fill per call).
        if buf.len() < n {
            buf.resize(n, 0.0);
        }
        let buf = &mut buf[..n];
        let with_col = c != 0.0;
        debug_assert!(!with_col || self.col.len() == n);
        let mut bad = false;
        let mut i = 0;
        for &(start, len) in &self.runs {
            let (start, len) = (start as usize, len as usize);
            let (y, m) = (&frame[start..start + len], &model[start..start + len]);
            let out = &mut buf[i..i + len];
            if with_col {
                let col = &self.col[i..i + len];
                for j in 0..len {
                    let yv = y[j];
                    let v = if yv.is_finite() {
                        yv - m[j] - level
                    } else {
                        f32::NAN
                    };
                    let v = v + col[j] * c;
                    out[j] = v;
                    bad |= v.is_nan();
                }
            } else {
                for j in 0..len {
                    let yv = y[j];
                    let v = if yv.is_finite() {
                        yv - m[j] - level
                    } else {
                        f32::NAN
                    };
                    out[j] = v;
                    bad |= v.is_nan();
                }
            }
            i += len;
        }
        assert_eq!(i, n, "runs cover the pixels");
        if bad || c.is_nan() || s.pm.is_some() {
            self.push_in(s, buf, [c, c], c, w);
            return;
        }
        // `push` for a complete disk, `z = [c, c]`.
        let in_half = (self.k / SPLIT_BLOCK_FRAMES).is_multiple_of(2);
        let wz = w * c;
        for ((rc, r), &v) in s.rc.iter_mut().zip(s.r.iter_mut()).zip(buf.iter()) {
            *rc += wz * v;
            *r += w * v;
        }
        if in_half {
            let (h0, h1) = (&mut s.half_rc, &mut s.half_r);
            for ((rc, r), &v) in h0.iter_mut().zip(h1.iter_mut()).zip(buf.iter()) {
                *rc += wz * v;
                *r += w * v;
            }
        }
        self.finish_push([c, c], c, w, in_half);
    }

    /// The class moments and the frame counter, after the pixels of a frame.
    fn finish_push(&mut self, z: [f32; 2], x: f32, w: f32, in_half: bool) {
        finish_push(&mut self.m, &mut self.half_m, &mut self.k, z, x, w, in_half);
    }

    /// [`FpStats::push`] with missing (NaN) samples: the per-pixel sums skip
    /// them, and the per-pixel moments count only the frames that saw the
    /// pixel. The class moments still count every frame: they are the
    /// trace's own statistics.
    fn push_masked(&mut self, s: &mut PlainSums, r: &[f32], z: [f32; 2], x: f32, w: f32) {
        // Every earlier frame saw every pixel.
        let pm =
            s.pm.get_or_insert_with(|| PixMoments::filled(&self.cls, &self.m));
        let hpm = s
            .half_pm
            .get_or_insert_with(|| PixMoments::filled(&self.cls, &self.half_m));
        let wf = f64::from(w);
        let in_half = (self.k / SPLIT_BLOCK_FRAMES).is_multiple_of(2);
        for (i, &v) in r.iter().enumerate() {
            let c = self.cls[i] as usize;
            if v.is_nan() || z[c].is_nan() {
                continue;
            }
            let zf = f64::from(z[c]);
            let wz = w * z[c];
            s.rc[i] += wz * v;
            s.r[i] += w * v;
            pm.add(i, wf, zf);
            if in_half {
                s.half_rc[i] += wz * v;
                s.half_r[i] += w * v;
                hpm.add(i, wf, zf);
            }
        }
        self.finish_push(z, x, w, in_half);
    }

    /// Turn a plain cell without per-pixel moments into a mean-field one
    /// whose sums under the field `p` are its plain sums (no-op otherwise).
    /// `gen`: the field pushes `p` holds.
    pub fn rebase(&mut self, p: &[f64], gen: u64) {
        let Sums::Plain(s) = &mut self.sums else {
            return;
        };
        if s.pm.is_some() {
            return;
        }
        let rb = self
            .pix
            .iter()
            .zip(&s.r)
            .map(|(&q, &v)| f64::from(v) - p[q as usize])
            .collect();
        let hb = s.half_r.iter().map(|&v| f64::from(v)).collect();
        let mf = MeanField {
            rb,
            rcx: std::mem::take(&mut s.rc),
            hb,
            hrcx: std::mem::take(&mut s.half_rc),
            gen,
            ..MeanField::default()
        };
        self.sums = Sums::MeanField(mf);
    }

    /// Set the column on `pix` (a new library version): a mean-field cell
    /// first folds its own-signal sums under the old column into `rb` and
    /// `rcx`.
    pub fn set_col(&mut self, col: Vec<f32>) {
        if let Sums::MeanField(mf) = &mut self.sums {
            if mf.s != [0.0; 2] || mf.hs != [0.0; 2] {
                for (i, &v) in self.col.iter().enumerate() {
                    let v = f64::from(v);
                    mf.rb[i] += v * mf.s[0];
                    mf.rcx[i] = (f64::from(mf.rcx[i]) + v * mf.s[1]) as f32;
                    mf.hb[i] += v * mf.hs[0];
                    mf.hrcx[i] = (f64::from(mf.hrcx[i]) + v * mf.hs[1]) as f32;
                }
            }
            mf.s = [0.0; 2];
            mf.hs = [0.0; 2];
        }
        self.col = col;
    }

    /// The row runs of `pix` (cached).
    pub fn runs(&mut self) -> &[(u32, u32)] {
        if self.runs.is_empty() && !self.pix.is_empty() {
            self.runs = pixel_runs(&self.pix);
        }
        &self.runs
    }

    /// The mean-field pushes of this cell; `None` for a plain cell.
    pub fn mean_field(&mut self) -> Option<MeanCell<'_>> {
        let FpStats {
            pix,
            m,
            half_m,
            k,
            runs,
            sums,
            ..
        } = self;
        match sums {
            Sums::MeanField(mf) => Some(MeanCell {
                mf,
                pix,
                m,
                half_m,
                k,
                runs,
            }),
            Sums::Plain(_) => None,
        }
    }
}

/// A mean-field cell's statistics, borrowed for a push ([`FpStats::mean_field`]).
pub(crate) struct MeanCell<'a> {
    mf: &'a mut MeanField,
    pix: &'a [u32],
    m: &'a mut [Mom; 2],
    half_m: &'a mut [Mom; 2],
    k: &'a mut u64,
    runs: &'a mut Vec<(u32, u32)>,
}

impl MeanCell<'_> {
    /// Pushes of the field the cell's sums account for ([`MeanField::gen`]).
    pub fn gen(&self) -> u64 {
        self.mf.gen
    }

    /// The mean-field push of one fitting frame: the same statistics as
    /// [`FpStats::push_frame`] with `y − model = d`, for a cell whose disk
    /// has no missing sample in `d`, with finite `c` and `level`. `p` is the
    /// field before this frame. `field`: the frame also goes into the field
    /// (a push to every cell; the loop adds it after all cells), so `w d`
    /// reaches `r` from there; otherwise it is added here.
    #[allow(clippy::too_many_arguments)]
    pub fn push_mean(
        &mut self,
        d: &[f32],
        p: &[f64],
        level: f32,
        c: f32,
        w: f32,
        field: bool,
        gen: u64,
    ) {
        if self.runs.is_empty() && !self.pix.is_empty() {
            *self.runs = pixel_runs(self.pix);
        }
        let in_a = (*self.k / SPLIT_BLOCK_FRAMES).is_multiple_of(2);
        let mf = &mut *self.mf;
        if in_a != mf.in_a {
            // Block A starts (hb −= P) or ends (hb += P) before this frame.
            let sign = if in_a { -1.0 } else { 1.0 };
            let mut i = 0;
            for &(s, len) in self.runs.iter() {
                let (s, len) = (s as usize, len as usize);
                for (h, &v) in mf.hb[i..i + len].iter_mut().zip(&p[s..s + len]) {
                    *h += sign * v;
                }
                i += len;
            }
            mf.in_a = in_a;
        }
        let wf = f64::from(w);
        let wc = w * c;
        let mut i = 0;
        for &(s, len) in self.runs.iter() {
            let (s, len) = (s as usize, len as usize);
            let dv = &d[s..s + len];
            if !field {
                for (a, &v) in mf.rb[i..i + len].iter_mut().zip(dv) {
                    *a += wf * f64::from(v);
                }
                if in_a {
                    for (a, &v) in mf.hb[i..i + len].iter_mut().zip(dv) {
                        *a += wf * f64::from(v);
                    }
                }
            }
            if c != 0.0 {
                for (a, &v) in mf.rcx[i..i + len].iter_mut().zip(dv) {
                    *a += wc * v;
                }
                if in_a {
                    for (a, &v) in mf.hrcx[i..i + len].iter_mut().zip(dv) {
                        *a += wc * v;
                    }
                }
            }
            i += len;
        }
        let (cf, lf) = (f64::from(c), f64::from(level));
        let add = |l: &mut [f64; 2], s: &mut [f64; 2]| {
            l[0] += wf * lf;
            l[1] += wf * cf * lf;
            s[0] += wf * cf;
            s[1] += wf * cf * cf;
        };
        add(&mut mf.l, &mut mf.s);
        if in_a {
            add(&mut mf.hl, &mut mf.hs);
        }
        if field {
            mf.gen = gen;
        }
        finish_push(self.m, self.half_m, self.k, [c, c], c, w, in_a);
    }

    /// A field push that must not reach this cell (it was not in the frame's
    /// library, or its trace was not finite): cancel the frame's `w d` before
    /// the loop adds it to the field. `gen`: the field pushes after it.
    pub fn exclude(&mut self, d: &[f32], w: f32, gen: u64) {
        let mf = &mut *self.mf;
        let wf = f64::from(w);
        for (i, &q) in self.pix.iter().enumerate() {
            let v = d[q as usize];
            if !v.is_nan() {
                mf.rb[i] -= wf * f64::from(v);
                if mf.in_a {
                    mf.hb[i] -= wf * f64::from(v);
                }
            }
        }
        mf.gen = gen;
    }

    /// The pushes of one window at once: the same statistics, to rounding,
    /// as one [`MeanCell::push_mean`] per fitting frame of the window, each
    /// with `field` true. `cs` holds the disk's window sums (counted from
    /// this cell's push counter), `p0` and `p1` the field before and after
    /// the window, `gen` the field pushes after it.
    ///
    /// `hb` carries the open block A: with `a0`, `a1` the cell's `in_a`
    /// before and after the window, `half_r` grows by the window's `Σ w^A d`
    /// when `hb₁ = hb₀ + half_d + a0·P₀ − a1·P₁` on the disk.
    pub fn add_window(&mut self, cs: &CellSums, p0: &[f64], p1: &[f64], gen: u64) {
        let mf = &mut *self.mf;
        let a0 = mf.in_a;
        let a1 = if cs.pushes > 0 {
            ((*self.k + cs.pushes - 1) / SPLIT_BLOCK_FRAMES).is_multiple_of(2)
        } else {
            a0
        };
        for (i, &q) in self.pix.iter().enumerate() {
            let q = q as usize;
            mf.rcx[i] = (f64::from(mf.rcx[i]) + cs.rcx[i]) as f32;
            mf.hrcx[i] = (f64::from(mf.hrcx[i]) + cs.half_rcx[i]) as f32;
            let mut h = mf.hb[i] + cs.half_d[i];
            if a0 {
                h += p0[q];
            }
            if a1 {
                h -= p1[q];
            }
            mf.hb[i] = h;
        }
        mf.in_a = a1;
        for (x, y) in mf.l.iter_mut().zip(cs.l) {
            *x += y;
        }
        for (x, y) in mf.hl.iter_mut().zip(cs.hl) {
            *x += y;
        }
        for (x, y) in mf.s.iter_mut().zip(cs.s) {
            *x += y;
        }
        for (x, y) in mf.hs.iter_mut().zip(cs.hs) {
            *x += y;
        }
        mf.gen = gen;
        add_window_moments(self.m, self.half_m, cs);
        *self.k += cs.pushes;
    }

    /// A window of field pushes that must not reach this cell (it is not in
    /// the window's library): [`MeanCell::exclude`] of every frame at once,
    /// `field` the window's `Σ w d` (0 where a sample is missing).
    pub fn exclude_window(&mut self, field: &[f64], gen: u64) {
        let mf = &mut *self.mf;
        for (i, &q) in self.pix.iter().enumerate() {
            let v = field[q as usize];
            mf.rb[i] -= v;
            if mf.in_a {
                mf.hb[i] -= v;
            }
        }
        mf.gen = gen;
    }
}

/// The class moments of a window's pushes, `[Σ w, Σ w², Σ w c, Σ w c², Σ w
/// c, Σ w c²]` (instrument and regressor are the trace), added to both
/// pixel classes as `finish_push` adds each frame's.
fn add_window_moments(m: &mut [Mom; 2], half_m: &mut [Mom; 2], cs: &CellSums) {
    for c in 0..2 {
        for j in 0..6 {
            m[c][j] += cs.m[j];
            half_m[c][j] += cs.half_m[j];
        }
    }
}

impl FpStats {
    /// The pushes of one window at once for a cell in plain form (it has
    /// per-pixel moments, or its disk holds a pixel without a sample in the
    /// window): the same statistics, to rounding, as one
    /// [`FpStats::push_frame`] per fitting frame. `p` is the loop's field
    /// before the window, `cs` the disk's window sums, `field` the window's
    /// `Σ w d` (0 where a sample is missing) and `never[q]` whether frame
    /// pixel `q` has no sample in the window (it adds nothing, as a missing
    /// sample in every frame).
    pub fn add_window_plain(&mut self, p: &[f64], cs: &CellSums, field: &[f64], never: &[bool]) {
        let mut s = self.take_plain(p);
        let missing = self.pix.iter().any(|&q| never[q as usize]);
        if missing || s.pm.is_some() {
            // `push_masked`: every earlier frame saw every pixel.
            s.pm.get_or_insert_with(|| PixMoments::filled(&self.cls, &self.m));
            s.half_pm
                .get_or_insert_with(|| PixMoments::filled(&self.cls, &self.half_m));
        }
        let [rc, r, hrc, hr] = cs.plain(&self.pix, &self.col, field);
        for (i, &q) in self.pix.iter().enumerate() {
            if never[q as usize] {
                continue;
            }
            s.rc[i] = (f64::from(s.rc[i]) + rc[i]) as f32;
            s.r[i] = (f64::from(s.r[i]) + r[i]) as f32;
            s.half_rc[i] = (f64::from(s.half_rc[i]) + hrc[i]) as f32;
            s.half_r[i] = (f64::from(s.half_r[i]) + hr[i]) as f32;
            if let Some(pm) = &mut s.pm {
                pm.n[i] += cs.m[0];
                pm.n2[i] += cs.m[1];
                pm.s1[i] += cs.m[2];
                pm.s2[i] += cs.m[3];
            }
            if let Some(pm) = &mut s.half_pm {
                pm.n[i] += cs.half_m[0];
                pm.n2[i] += cs.half_m[1];
                pm.s1[i] += cs.half_m[2];
                pm.s2[i] += cs.half_m[3];
            }
        }
        self.sums = Sums::Plain(s);
        add_window_moments(&mut self.m, &mut self.half_m, cs);
        self.k += cs.pushes;
    }
}

/// A cell's statistics with plain sums ([`FpStats::plain`]): the readers of
/// the sums and the estimates. Borrows the cell; owns the sums only when
/// they were computed from the mean-field form.
#[derive(Debug)]
pub(crate) struct Plain<'a> {
    st: &'a FpStats,
    sums: Cow<'a, PlainSums>,
}

impl std::ops::Deref for Plain<'_> {
    type Target = FpStats;
    fn deref(&self) -> &FpStats {
        self.st
    }
}

impl Plain<'_> {
    /// The plain sums.
    pub fn sums(&self) -> &PlainSums {
        &self.sums
    }

    /// Owned plain statistics (the cell's in plain form).
    pub fn into_stats(self) -> FpStats {
        let st = self.st;
        FpStats {
            center: st.center,
            radius: st.radius,
            pix: st.pix.clone(),
            cls: st.cls.clone(),
            blk: st.blk,
            m: st.m,
            half_m: st.half_m,
            version: st.version,
            col: st.col.clone(),
            k: st.k,
            runs: st.runs.clone(),
            sums: Sums::Plain(self.sums.into_owned()),
        }
    }

    /// Move to a new disk, keeping the sums of the pixels both disks share.
    /// New pixels start at zero (no signal: what the current footprint, zero
    /// outside its old support, says there).
    pub fn moved(
        &self,
        center: (f32, f32),
        radius: f32,
        width: usize,
        height: usize,
        fov: &[u8],
    ) -> FpStats {
        let (st, sums) = (self.st, &*self.sums);
        let mut s = FpStats::new(center, radius, width, height, fov, st.blk);
        s.m = st.m;
        s.half_m = st.half_m;
        s.k = st.k;
        let mut out = PlainSums::zeros(s.pix.len());
        if let Some(pm) = &sums.pm {
            out.pm = Some(pm.moved(&st.pix, &s.pix, &s.cls, &st.m));
        }
        if let Some(pm) = &sums.half_pm {
            out.half_pm = Some(pm.moved(&st.pix, &s.pix, &s.cls, &st.half_m));
        }
        // Both pixel lists are sorted.
        let mut j = 0;
        for (i, &p) in s.pix.iter().enumerate() {
            while j < st.pix.len() && st.pix[j] < p {
                j += 1;
            }
            if j < st.pix.len() && st.pix[j] == p {
                out.rc[i] = sums.rc[j];
                out.r[i] = sums.r[j];
                out.half_rc[i] = sums.half_rc[j];
                out.half_r[i] = sums.half_r[j];
            }
        }
        s.sums = Sums::Plain(out);
        s
    }

    /// DIAG: the two split-half estimates (block A, block B = total − A) and
    /// their standard errors per unit pixel noise. Both are divided by the
    /// full statistics' `λ`.
    pub fn halves(&self) -> Option<(Vec<f32>, Vec<f32>, f64, f64)> {
        let (st, s) = (self.st, &*self.sums);
        if !st.classes_ok() {
            return None;
        }
        let lam = st.lambdas();
        let len = st.pix.len();
        let mb: [Mom; 2] = [0, 1].map(|c| {
            let mut out = [0.0; 6];
            for j in 0..6 {
                out[j] = st.m[c][j] - st.half_m[c][j];
            }
            out
        });
        let (mut ha, mut hb) = (vec![0.0f32; len], vec![0.0f32; len]);
        let (mut sa, mut sb) = (Vec::new(), Vec::new());
        let pmb: Option<PixMoments> = match (&s.pm, &s.half_pm) {
            (Some(pm), Some(hpm)) => {
                let mut d = pm.clone();
                for i in 0..len {
                    let v = pm.minus(hpm, i);
                    d.n[i] = v[0];
                    d.n2[i] = v[1];
                    d.s1[i] = v[2];
                    d.s2[i] = v[3];
                }
                Some(d)
            }
            _ => None,
        };
        for i in 0..len {
            let c = st.cls[i] as usize;
            let l = lam[c];
            let rca = f64::from(s.half_rc[i]);
            let ra = f64::from(s.half_r[i]);
            let ma = st.half_m[c];
            match pixel(i, rca, ra, s.half_pm.as_ref(), &ma) {
                Some((h, se)) => {
                    ha[i] = (f64::from(h) / l) as f32;
                    sa.push(se / l);
                }
                None if s.pm.is_none() => return None,
                None => {}
            }
            let rcb = f64::from(s.rc[i] - s.half_rc[i]);
            let rb = f64::from(s.r[i] - s.half_r[i]);
            match pixel(i, rcb, rb, pmb.as_ref(), &mb[c]) {
                Some((h, se)) => {
                    hb[i] = (f64::from(h) / l) as f32;
                    sb.push(se / l);
                }
                None if s.pm.is_none() => return None,
                None => {}
            }
        }
        let (sa, sb) = (median_finite(sa), median_finite(sb));
        (sa.is_finite() && sb.is_finite()).then_some((ha, hb, sa, sb))
    }

    /// The footprint estimate `cov(r, z) / cov(x, z)` on `pix` (unwhitened,
    /// filtered); `None` while a pixel class's instrument has no variance
    /// or does not follow the trace.
    pub fn estimate(&self) -> Option<Vec<f32>> {
        let (st, s) = (self.st, &*self.sums);
        if !st.classes_ok() {
            return None;
        }
        let lam = st.lambdas();
        let mut out = Vec::with_capacity(st.pix.len());
        for i in 0..st.pix.len() {
            let c = st.cls[i] as usize;
            let e = pixel(
                i,
                f64::from(s.rc[i]),
                f64::from(s.r[i]),
                s.pm.as_ref(),
                &st.m[c],
            );
            match e {
                Some((h, _)) => out.push((f64::from(h) / lam[c]) as f32),
                // Scalar moments: the class has no variance (checked above
                // through λ, so only a degenerate disk gets here).
                None if s.pm.is_none() => return None,
                // A pixel valid in too few frames keeps "no signal".
                None => out.push(0.0),
            }
        }
        Some(out)
    }
}

#[inline]
fn add_mom(m: &mut Mom, w: f64, z: f64, x: f64) {
    m[0] += w;
    m[1] += w * w;
    m[2] += w * z;
    m[3] += w * z * z;
    m[4] += w * x;
    m[5] += w * x * z;
}

fn scale_mom(m: &mut Mom, f: f64) {
    m[0] *= f;
    m[1] *= f * f;
    for v in &mut m[2..] {
        *v *= f;
    }
}

/// Sorted global pixels `pix` as runs of consecutive indices `(first,
/// length)`, in order.
pub(crate) fn pixel_runs(pix: &[u32]) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = Vec::new();
    for &p in pix {
        match out.last_mut() {
            Some((s, l)) if *s + *l == p => *l += 1,
            _ => out.push((p, 1)),
        }
    }
    out
}

/// FOV pixels of a disk, row-major, as global indices.
pub(crate) fn disk_pixels(
    center: (f32, f32),
    radius: f32,
    width: usize,
    height: usize,
    fov: &[u8],
) -> Vec<u32> {
    let mut out = Vec::new();
    let y0 = (center.0 - radius).floor().max(0.0) as usize;
    let y1 = ((center.0 + radius).ceil() as usize).min(height.saturating_sub(1));
    let x0 = (center.1 - radius).floor().max(0.0) as usize;
    let x1 = ((center.1 + radius).ceil() as usize).min(width.saturating_sub(1));
    for y in y0..=y1 {
        for x in x0..=x1 {
            let (dy, dx) = (y as f32 - center.0, x as f32 - center.1);
            if dy * dy + dx * dx <= radius * radius && fov[y * width + x] != 0 {
                out.push((y * width + x) as u32);
            }
        }
    }
    out
}

/// The plain view of statistics that tests keep in plain form.
#[cfg(test)]
fn plain(st: &FpStats) -> Plain<'_> {
    st.as_plain().expect("plain statistics")
}

#[cfg(test)]
mod stats_tests {
    use super::*;

    /// Push as the slow loop does: the trace is instrument and regressor.
    fn push1(st: &mut FpStats, r: &[f32], c: f32, w: f32) {
        st.push(&[], r, [c, c], c, w);
    }

    /// Uniform(-0.5, 0.5) from a counter (variance 1/12).
    fn u(k: u64) -> f32 {
        (crate::discover::reservoir::mix(k) >> 40) as f32 / (1u64 << 24) as f32 - 0.5
    }

    /// A cell whose rim is missing on half the frames: with zero weight for
    /// the missing samples the rim estimate is unbiased (within 2 standard
    /// errors); standing in a value of 0 (what the sums saw before) halves it.
    #[test]
    fn fpstats_ignores_missing_pixels() {
        let side = 11usize;
        let mut st = FpStats::new((5.0, 5.0), 5.5, side, side, &vec![1u8; side * side], 5);
        let mut zero = st.clone();
        let m = st.pix.len();
        let rim: Vec<bool> = st
            .pix
            .iter()
            .map(|&p| {
                let (y, x) = (p as usize / side, p as usize % side);
                x >= 8 || y >= 8
            })
            .collect();
        assert!(rim.iter().filter(|&&r| r).count() > 15);
        let frames = 6000u64;
        let mut c_slow = 0.0f32;
        for t in 0..frames {
            let kick = if u(t * 7 + 1) > 0.45 { 4.0 } else { 0.0 };
            c_slow = 0.85 * c_slow + kick;
            let c = c_slow;
            // The rim is missing on a random half of the frames.
            let gone = u(t * 13 + 5) > 0.0;
            let mut r = vec![0.0f32; m];
            let mut r0 = vec![0.0f32; m];
            for i in 0..m {
                // true footprint 1 everywhere, unit-variance noise
                let v = c + u(t * 1000 + i as u64 + 99) * 12f32.sqrt();
                r[i] = if rim[i] && gone { f32::NAN } else { v };
                r0[i] = if rim[i] && gone { 0.0 } else { v };
            }
            push1(&mut st, &r, c, 1.0);
            push1(&mut zero, &r0, c, 1.0);
        }
        assert!(st.pix_moments().is_some() && zero.pix_moments().is_none());
        let h = plain(&st).estimate().unwrap();
        let hz = plain(&zero).estimate().unwrap();
        let se = st.std_err();
        assert!(se.is_finite() && se > 0.0);
        let n_rim = rim.iter().filter(|&&r| r).count() as f32;
        let mean = |h: &[f32]| -> f32 {
            h.iter()
                .zip(&rim)
                .filter(|(_, &r)| r)
                .map(|(&v, _)| v)
                .sum::<f32>()
                / n_rim
        };
        let (a, b) = (mean(&h), mean(&hz));
        // Mean over n_rim pixels of per-pixel error of sd about `se`.
        assert!((a - 1.0).abs() < 2.0 * se as f32, "valid-only {a}, se {se}");
        assert!((b - 0.5).abs() < 0.1, "zero-filled {b}");
        // Interior pixels are untouched by the masking.
        let inner = h.iter().zip(&rim).filter(|(_, &r)| !r).map(|(&v, _)| v);
        let (s, k) = inner.fold((0.0f32, 0.0f32), |(s, k), v| (s + v, k + 1.0));
        assert!((s / k - 1.0).abs() < 0.05);
        // The split halves too.
        let (ha, hb, ..) = plain(&st).halves().unwrap();
        assert!((mean(&ha) - 1.0).abs() < 0.3 && (mean(&hb) - 1.0).abs() < 0.3);
    }

    /// With no missing sample the masked path is the scalar one.
    #[test]
    fn masked_push_without_missing_equals_scalar_push() {
        let mut a = FpStats::new((4.0, 4.0), 4.0, 9, 9, &[1u8; 81], 5);
        let mut b = a.clone();
        let m = a.pix.len();
        // Per-pixel moments from the start: they must track the scalar ones.
        if let Sums::Plain(s) = &mut b.sums {
            s.pm = Some(PixMoments::filled(&b.cls, &[[0.0; 6]; 2]));
            s.half_pm = Some(PixMoments::filled(&b.cls, &[[0.0; 6]; 2]));
        }
        for t in 0..2000u64 {
            let r: Vec<f32> = (0..m)
                .map(|i| u(t * 100 + i as u64) * 3.0 + i as f32 * 0.1)
                .collect();
            let c = u(t + 5_000_000) + 1.0;
            push1(&mut a, &r, c, 0.99f32.powi((t % 50) as i32));
            push1(&mut b, &r, c, 0.99f32.powi((t % 50) as i32));
        }
        let (ea, eb) = (plain(&a).estimate().unwrap(), plain(&b).estimate().unwrap());
        for (x, y) in ea.iter().zip(&eb) {
            assert!((x - y).abs() < 1e-4 * x.abs().max(1.0), "{x} vs {y}");
        }
        assert!((a.std_err() - b.std_err()).abs() < 1e-6 * a.std_err());
    }

    /// Per-pixel moments cross the wire and survive a move.
    #[test]
    fn per_pixel_moments_cross_the_wire_and_a_move() {
        let mut st = FpStats::new((4.0, 4.0), 4.0, 9, 9, &[1u8; 81], 5);
        let m = st.pix.len();
        for t in 0..768u64 {
            let r: Vec<f32> = (0..m)
                .map(|i| {
                    if (i + t as usize).is_multiple_of(5) {
                        f32::NAN
                    } else {
                        i as f32 * 0.1 + u(t * 77 + i as u64)
                    }
                })
                .collect();
            push1(&mut st, &r, u(t) + 1.0, 1.0);
        }
        let mut w = crate::discover::wire::Writer::default();
        w.fpstats(&plain(&st));
        let back = crate::discover::wire::Reader::new(&w.buf)
            .fpstats()
            .unwrap();
        assert_eq!(plain(&st).estimate(), plain(&back).estimate());
        assert_eq!(st.std_err(), back.std_err());
        // A larger disk keeps the shared pixels' moments.
        let big = plain(&st).moved((4.0, 4.0), 4.0, 9, 9, &[1u8; 81]);
        assert_eq!(plain(&big).estimate(), plain(&st).estimate());
        let mut s2 = st.clone();
        s2.scale(0.5);
        let (e1, e2) = (
            plain(&st).estimate().unwrap(),
            plain(&s2).estimate().unwrap(),
        );
        for (x, y) in e1.iter().zip(&e2) {
            assert!((x - y).abs() < 1e-3 * x.abs().max(1.0));
        }
    }

    /// Pixels new to a moved disk start at the current model: after
    /// `moved` and `seed_new`, the estimate and both split halves equal the
    /// column there (with and without per-pixel moments), and the shared
    /// pixels keep their estimate.
    #[test]
    fn moved_seeds_new_pixels_at_the_model() {
        for missing in [false, true] {
            let mut st = FpStats::new((8.0, 8.0), 3.0, 17, 17, &[1u8; 289], 5);
            let m = st.pix.len();
            for t in 0..1300u64 {
                let r: Vec<f32> = (0..m)
                    .map(|i| {
                        if missing && (i + t as usize).is_multiple_of(7) {
                            f32::NAN
                        } else {
                            i as f32 * 0.1 + u(t * 77 + i as u64)
                        }
                    })
                    .collect();
                push1(&mut st, &r, u(t) + 1.0, 1.0);
            }
            assert_eq!(st.pix_moments().is_some(), missing);
            let before = plain(&st).estimate().unwrap();
            let old = st.pix.clone();
            let mut big = plain(&st).moved((8.0, 8.0), 6.0, 17, 17, &[1u8; 289]);
            big.col = big.pix.iter().map(|&p| 0.25 + 0.01 * p as f32).collect();
            big.seed_new(&[], &old);
            let est = plain(&big).estimate().unwrap();
            let (ha, hb, _, _) = plain(&big).halves().unwrap();
            let mut new = 0;
            for (i, p) in big.pix.iter().enumerate() {
                match old.binary_search(p) {
                    Ok(j) => assert!((est[i] - before[j]).abs() < 1e-4, "shared {p}"),
                    Err(_) => {
                        new += 1;
                        let want = big.col[i];
                        for (what, v) in [("all", est[i]), ("A", ha[i]), ("B", hb[i])] {
                            assert!(
                                (v - want).abs() < 1e-3 * want.abs().max(1.0),
                                "{what} {p}: {v} vs {want} (missing {missing})"
                            );
                        }
                    }
                }
            }
            assert!(new > 50);
        }
    }
}

/// The per-class moments with one trace for both classes.
#[cfg(test)]
mod parity_tests {
    use super::*;

    /// Standard normal-ish (sum of 4 uniforms, unit variance) from a counter.
    fn g(k: u64) -> f32 {
        let u = |j: u64| {
            (crate::discover::reservoir::mix(k * 4 + j) >> 40) as f32 / (1u64 << 24) as f32 - 0.5
        };
        (u(0) + u(1) + u(2) + u(3)) * 3f32.sqrt()
    }

    /// The class sums are the scalar ones: both classes see the same
    /// trace, so splitting changes nothing.
    #[test]
    fn fpstats_push_parity_sums_equal_full_sums() {
        let mut a = FpStats::new((6.0, 6.0), 6.0, 13, 13, &[1u8; 169], 1000);
        let mut b = FpStats::new((6.0, 6.0), 6.0, 13, 13, &[1u8; 169], 3);
        assert!(a.cls.iter().all(|&c| c == 0));
        assert!(b.cls.contains(&0) && b.cls.contains(&1));
        let m = a.pix.len();
        for t in 0..1500u64 {
            let r: Vec<f32> = (0..m)
                .map(|i| g(t * 1000 + i as u64) + i as f32 * 0.01)
                .collect();
            let c = g(t + 9_000_000).abs();
            a.push(&[], &r, [c, c], c, 1.0);
            b.push(&[], &r, [c, c], c, 1.0);
        }
        assert_eq!(plain(&a).estimate(), plain(&b).estimate());
        assert_eq!(a.std_err(), b.std_err());
        assert_eq!(a.lambdas(), [1.0, 1.0]);
    }
}

#[cfg(test)]
mod push_frame_tests {
    use super::*;

    fn u(k: u64) -> f32 {
        (crate::discover::reservoir::mix(k) >> 40) as f32 / (1u64 << 24) as f32 - 0.5
    }

    /// The slow loop's push before `push_frame`: build the residual per
    /// pixel, add the own-signal term, push.
    fn reference(st: &mut FpStats, frame: &[f32], model: &[f32], level: f32, c: f32, w: f32) {
        let mut r: Vec<f32> = st
            .pix
            .iter()
            .map(|&p| {
                let y = frame[p as usize];
                if y.is_finite() {
                    y - model[p as usize] - level
                } else {
                    f32::NAN
                }
            })
            .collect();
        if c != 0.0 {
            for (r, &v) in r.iter_mut().zip(&st.col) {
                *r += v * c;
            }
        }
        st.push(&[], &r, [c, c], c, w);
    }

    fn state(st: &FpStats) -> String {
        let mut s = st.clone();
        s.runs.clear();
        format!("{s:?}")
    }

    /// `push_frame` leaves every sum bit for bit where building the
    /// residual and calling `push` does: complete and masked disks (a NaN
    /// or infinite pixel, and every frame after), FOV holes, zero and NaN
    /// traces, ring levels, split-half block changes and a moved disk.
    #[test]
    fn push_frame_matches_building_the_residual() {
        let (wd, ht) = (40usize, 32usize);
        let mut fov = vec![1u8; wd * ht];
        fov[15 * wd + 18] = 0;
        fov[16 * wd + 18] = 0;
        let col_of = |st: &FpStats, k: u64| -> Vec<f32> {
            (0..st.pix.len())
                .map(|i| u(k * 1000 + i as u64) + 0.2)
                .collect()
        };
        for masked in [false, true] {
            let mut a = FpStats::new((15.0, 20.0), 9.0, wd, ht, &fov, 5);
            a.col = col_of(&a, 1);
            let mut b = a.clone();
            let mut buf = Vec::new();
            for t in 0..700u64 {
                let mut frame: Vec<f32> =
                    (0..wd * ht).map(|i| 3.0 * u(t * 5000 + i as u64)).collect();
                let model: Vec<f32> = (0..wd * ht).map(|i| u(t * 5000 + i as u64 + 77)).collect();
                if masked && (t == 300 || t == 450) {
                    frame[15 * wd + 20] = f32::NAN;
                    frame[17 * wd + 22] = f32::INFINITY;
                }
                let c = match t % 9 {
                    0 => 0.0,
                    4 if t == 13 => f32::NAN,
                    _ => 2.0 * u(t * 31 + 5) + 0.5,
                };
                let level = if t % 2 == 0 { 0.25 * u(t) } else { 0.0 };
                let w = 1.0 + t as f32 * 1e-3;
                if t == 500 {
                    a = plain(&a).moved((16.0, 21.0), 10.0, wd, ht, &fov);
                    b = plain(&b).moved((16.0, 21.0), 10.0, wd, ht, &fov);
                    a.col = col_of(&a, 2);
                    b.col = a.col.clone();
                }
                reference(&mut a, &frame, &model, level, c, w);
                b.push_frame(&[], &frame, &model, level, c, w, &mut buf);
                assert_eq!(state(&a), state(&b), "masked {masked} t {t}");
            }
            assert_eq!(a.pix_moments().is_some(), masked);
            assert!(a.k > 600);
        }
    }

    /// A field push followed by [`MeanCell::exclude`] leaves the sums where
    /// they were once the loop adds the frame to the field; a subset push
    /// (no field) adds the frame as the plain push does.
    #[test]
    fn exclude_cancels_a_field_push_and_a_subset_push_is_plain() {
        let (wd, ht) = (30usize, 30usize);
        let fov = vec![1u8; wd * ht];
        let mut plain = FpStats::new((15.0, 15.0), 7.0, wd, ht, &fov, 5);
        plain.col = (0..plain.pix.len()).map(|i| 0.3 + u(i as u64)).collect();
        let mut mean = plain.clone();
        let mut p = vec![0.0f64; wd * ht];
        mean.rebase(&p, 0);
        let (mut res, mut buf) = (Residual::default(), Vec::new());
        let mut gen = 0;
        for t in 0..600u64 {
            let frame: Vec<f32> = (0..wd * ht).map(|i| 2.0 * u(t * 9000 + i as u64)).collect();
            let model: Vec<f32> = (0..wd * ht).map(|i| u(t * 9000 + i as u64 + 5)).collect();
            res.fill(&frame, &model);
            let (c, level, w) = (u(t + 77) + 0.6, 0.1 * u(t + 99), 1.0 + t as f32 * 1e-3);
            match t % 3 {
                // A field push this cell must not take.
                0 => mean.mean_field().unwrap().exclude(&res.d, w, gen + 1),
                // A subset push: the field does not move.
                1 => {
                    plain.push_frame(&[], &frame, &model, level, c, w, &mut buf);
                    mean.mean_field()
                        .unwrap()
                        .push_mean(&res.d, &p, level, c, w, false, gen);
                    continue;
                }
                _ => {
                    plain.push_frame(&[], &frame, &model, level, c, w, &mut buf);
                    mean.mean_field()
                        .unwrap()
                        .push_mean(&res.d, &p, level, c, w, true, gen + 1);
                }
            }
            res.add_to(&mut p, w);
            gen += 1;
        }
        let (got, want) = (mean.plain(&p), super::plain(&plain));
        assert_eq!(got.k, want.k);
        let (gs, ws) = (got.sums(), want.sums());
        for (a, b) in [
            (&gs.rc, &ws.rc),
            (&gs.r, &ws.r),
            (&gs.half_rc, &ws.half_rc),
            (&gs.half_r, &ws.half_r),
        ] {
            let top = b.iter().fold(0.0f32, |t, v| t.max(v.abs()));
            for (x, y) in a.iter().zip(b.iter()) {
                assert!((x - y).abs() <= 1e-5 * top, "{x} vs {y}");
            }
        }
    }

    #[test]
    fn pixel_runs_split_at_gaps() {
        assert_eq!(pixel_runs(&[]), vec![]);
        assert_eq!(
            pixel_runs(&[3, 4, 5, 9, 10, 12]),
            vec![(3, 3), (9, 2), (12, 1)]
        );
    }
}
