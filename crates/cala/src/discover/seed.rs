//! Seeding a run from the footprints of a past run's export, and Apply.
//!
//! A seeded run starts its slow loop from the cells a past run found; an
//! Apply run traces those cells through a recording without changing them.
//! Both read the export's arrays (`cala-export.npz`: the support of every
//! cell as CSR pixels and unfiltered values, its support centre and radius,
//! and, when the export carries them, its skirt) and rebuild the cells
//! against the new run's own calibration: the library's filtered columns,
//! Gram and background terms depend on the FOV mask and the noise map, so a
//! library file from another session could not be reused as it is.
//!
//! # Where the cells go
//!
//! The past run's footprints are in its registered frame, which has the new
//! run's size whenever there is a reference to register onto. The new session is registered onto the past run's mean image with the
//! session aligner of Joint runs ([`crate::motion::session::estimate`]):
//! the mean of the new run's first registered frames before the background
//! floor is the moving image, the past run's `fov_mean` (the same domain,
//! where the anatomy is) the reference. The footprints are moved into the new
//! run's frame by that transform ([`align`], [`Placement`]); the new run's
//! frames are not touched, so a seeded run keeps its own coordinates and
//! can be compared with a fresh run of the same session pixel for pixel.
//!
//! A shift by whole pixels moves a footprint exactly (and its skirt, when the
//! shift is a whole number of moat blocks); a rotation resamples it
//! (bilinear, so values stay non-negative) and drops the skirt, which the
//! slow loop measures again as it refines the cell. A cell whose centre
//! lands outside the new frame or its FOV is dropped and counted.
//!
//! # The same library, rebuilt
//!
//! Placed at the identity, the cells give back the past run's final library
//! when the calibration (FOV mask, noise map) is the same: the library
//! builder takes the same support disks, values and skirts in the same order
//! ([`SlowLoop::seed_placed`] builds its cells from that library). Supports,
//! unfiltered values and skirts come back bit for bit; the filtered columns
//! and moats, which the builder filters one footprint at a time, agree
//! within [`REBUILD_TOLERANCE`] ([`check_rebuild`]).
//! `qc_eval --apply-self-check` checks this on a whole run.

use super::local::{Cell, Rect};
use super::SlowLoop;
use crate::motion::session::{estimate, SessionAlignConfig, SessionTransform};
use crate::motion::MotionError;
use crate::pmath::Pm;
use crate::preprocess::Dims;
use crate::trace::{Footprint, Library, LibraryBuilder, TraceError};

/// The footprint arrays of an export (see `apps/cala/src/lib/export.ts`).
/// Slices index cells in the export's row order.
#[derive(Debug, Clone, Copy)]
pub struct ExportFootprints<'a> {
    /// The past run's frame, px.
    pub width: usize,
    pub height: usize,
    /// Cell ids (`cell_ids`).
    pub ids: &'a [u32],
    /// CSR support: cell `i` owns `pixels[starts[i]..starts[i + 1]]`
    /// (row-major in the past run's frame) and the same `values`.
    pub starts: &'a [u32],
    pub pixels: &'a [u32],
    pub values: &'a [f32],
    /// Support centre `(y, x)` per cell, interleaved (`centroids_yx`).
    pub centers: &'a [f32],
    /// Support radius per cell (`radii_px`).
    pub radii: &'a [f32],
    /// Skirts in CSR (`footprint_skirt_*`); all empty for an export without
    /// them (an export from before skirts were written).
    pub skirt_starts: &'a [u32],
    pub skirt_blocks: &'a [u32],
    pub skirt_values: &'a [f32],
    /// Moat block side of the skirts, px (0: none).
    pub skirt_block_px: usize,
}

impl ExportFootprints<'_> {
    /// Cells in the arrays.
    pub fn len(&self) -> usize {
        self.ids.len()
    }

    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }

    /// Lengths agree, every index is in range (pixels in the frame, skirt
    /// blocks in the moat grid of side `skirt_block_px` over the frame),
    /// values and skirt values are finite, centres are finite and radii are
    /// in `[0, hypot(width, height)]`.
    pub fn validate(&self) -> Result<(), TraceError> {
        let n = self.ids.len();
        let bad = |what: &str| Err(TraceError::InvalidFootprint(format!("seed arrays: {what}")));
        if self.width == 0 || self.height == 0 {
            return bad("empty frame");
        }
        if self.starts.len() != n + 1 || self.centers.len() != 2 * n || self.radii.len() != n {
            return bad("cell counts differ");
        }
        if self.pixels.len() != self.values.len()
            || self.starts.first() != Some(&0)
            || self.starts.last().map(|&s| s as usize) != Some(self.pixels.len())
            || self.starts.windows(2).any(|w| w[0] > w[1])
        {
            return bad("support offsets");
        }
        let px = (self.width * self.height) as u32;
        if self.pixels.iter().any(|&p| p >= px) {
            return bad("pixel outside the frame");
        }
        if self.values.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return bad("values must be finite and >= 0");
        }
        if self.centers.iter().any(|c| !c.is_finite()) {
            return bad("centres must be finite");
        }
        let max_r = (self.width as f32).phypot(self.height as f32);
        if self.radii.iter().any(|&r| !(0.0..=max_r).contains(&r)) {
            return bad("radii must be in [0, the frame's diagonal]");
        }
        if self.skirt_starts.is_empty() {
            if !self.skirt_blocks.is_empty() || !self.skirt_values.is_empty() {
                return bad("skirt without offsets");
            }
        } else if self.skirt_starts.len() != n + 1
            || self.skirt_blocks.len() != self.skirt_values.len()
            || self.skirt_starts.first() != Some(&0)
            || self.skirt_starts.last().map(|&s| s as usize) != Some(self.skirt_blocks.len())
            || self.skirt_starts.windows(2).any(|w| w[0] > w[1])
            || self.skirt_block_px == 0
        {
            return bad("skirt offsets");
        }
        if !self.skirt_starts.is_empty() {
            let b = self.skirt_block_px;
            let grid = self.width.div_ceil(b) * self.height.div_ceil(b);
            if self.skirt_blocks.iter().any(|&q| q as usize >= grid) {
                return bad("skirt block outside the grid");
            }
            if self.skirt_values.iter().any(|v| !v.is_finite()) {
                return bad("skirt values must be finite");
            }
        }
        Ok(())
    }

    fn support(&self, i: usize) -> (&[u32], &[f32]) {
        let (a, b) = (self.starts[i] as usize, self.starts[i + 1] as usize);
        (&self.pixels[a..b], &self.values[a..b])
    }

    fn skirt(&self, i: usize) -> (&[u32], &[f32]) {
        if self.skirt_starts.is_empty() {
            return (&[], &[]);
        }
        let (a, b) = (
            self.skirt_starts[i] as usize,
            self.skirt_starts[i + 1] as usize,
        );
        (&self.skirt_blocks[a..b], &self.skirt_values[a..b])
    }
}

impl<'a> ExportFootprints<'a> {
    /// The arrays of `lib` as an export writes them (slot order), held in `buf`.
    pub fn of_library(lib: &Library, buf: &'a mut ExportBuffers) -> ExportFootprints<'a> {
        buf.fill(lib);
        let buf: &'a ExportBuffers = buf;
        let dims = lib.dims();
        ExportFootprints {
            width: dims.width,
            height: dims.height,
            ids: &buf.ids,
            starts: &buf.starts,
            pixels: &buf.pixels,
            values: &buf.values,
            centers: &buf.centers,
            radii: &buf.radii,
            skirt_starts: &buf.skirt_starts,
            skirt_blocks: &buf.skirt_blocks,
            skirt_values: &buf.skirt_values,
            skirt_block_px: lib.block_px(),
        }
    }
}

/// Owned storage for [`ExportFootprints::of_library`].
#[derive(Debug, Clone, Default)]
pub struct ExportBuffers {
    ids: Vec<u32>,
    starts: Vec<u32>,
    pixels: Vec<u32>,
    values: Vec<f32>,
    centers: Vec<f32>,
    radii: Vec<f32>,
    skirt_starts: Vec<u32>,
    skirt_blocks: Vec<u32>,
    skirt_values: Vec<f32>,
}

impl ExportBuffers {
    fn fill(&mut self, lib: &Library) {
        *self = ExportBuffers::default();
        self.starts.push(0);
        self.skirt_starts.push(0);
        for s in 0..lib.len() {
            self.ids.push(lib.ids()[s] as u32);
            let ((cy, cx), r) = lib.support(s);
            self.centers.extend([cy, cx]);
            self.radii.push(r);
            let (pix, raw) = lib.unfiltered(s);
            self.pixels.extend_from_slice(pix);
            self.values.extend_from_slice(raw);
            self.starts.push(self.pixels.len() as u32);
            let (blk, val) = lib.skirt(s);
            self.skirt_blocks.extend_from_slice(blk);
            self.skirt_values.extend_from_slice(val);
            self.skirt_starts.push(self.skirt_blocks.len() as u32);
        }
    }
}

/// How the past run's frame maps into the new run's.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    /// The session transform registering the new session onto the past run
    /// ([`crate::motion::session`]'s convention, about `centre`): the past
    /// run's registered frame at `p` shows the new session's frame at
    /// `centre + R (p − t − centre)`.
    pub transform: SessionTransform,
    /// Rotation centre `(y, x)`, in the new run's frame.
    pub centre: (f32, f32),
}

impl Placement {
    /// No transform: the cells stay where they are.
    pub fn identity(dims: Dims) -> Placement {
        Placement {
            transform: SessionTransform::IDENTITY,
            centre: centre_of(dims),
        }
    }

    /// The whole-pixel shift `(dy, dx)` this placement is, if it is one.
    pub fn whole_shift(&self) -> Option<(i64, i64)> {
        let t = self.transform;
        let (dy, dx) = (-t.dy, -t.dx);
        (t.rotation_deg == 0.0 && dy.fract() == 0.0 && dx.fract() == 0.0)
            .then_some((dy as i64, dx as i64))
    }

    /// Past-run frame `(y, x)` to new-run frame.
    pub fn forward(&self, y: f32, x: f32) -> (f32, f32) {
        let (c, s) = self.trig();
        let (cy, cx) = self.centre;
        let t = self.transform;
        let py = f64::from(y - t.dy - cy);
        let px = f64::from(x - t.dx - cx);
        let qy = f64::from(cy) + c * py + s * px;
        let qx = f64::from(cx) - s * py + c * px;
        (qy as f32, qx as f32)
    }

    /// New-run frame `(y, x)` to past-run frame.
    pub fn inverse(&self, y: f32, x: f32) -> (f32, f32) {
        let (c, s) = self.trig();
        let (cy, cx) = self.centre;
        let t = self.transform;
        let qy = f64::from(y - cy);
        let qx = f64::from(x - cx);
        let py = c * qy - s * qx;
        let px = s * qy + c * qx;
        (
            (py + f64::from(t.dy + cy)) as f32,
            (px + f64::from(t.dx + cx)) as f32,
        )
    }

    fn trig(&self) -> (f64, f64) {
        let a = f64::from(self.transform.rotation_deg).to_radians();
        (a.pcos(), a.psin())
    }
}

/// The centre of a frame, as the session warp rotates about it.
pub fn centre_of(dims: Dims) -> (f32, f32) {
    (
        (dims.height as f32 - 1.0) / 2.0,
        (dims.width as f32 - 1.0) / 2.0,
    )
}

/// What [`align`] found.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SeedAlignment {
    /// The transform the footprints are moved by.
    pub transform: SessionTransform,
    /// The best fit (rotation, sub-pixel shift) and its correlation.
    pub fitted: SessionTransform,
    pub ncc: f32,
    /// The correlation the same search finds on unrelated content (the
    /// moving image mirrored); NaN without a correlation square.
    pub chance_ncc: f32,
    /// How the transform was decided.
    pub method: AlignMethod,
}

/// How [`align`] decided the transform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlignMethod {
    /// The best shift, rounded to whole pixels (no rotation was asked for).
    Shift,
    /// A rotation and a sub-pixel shift (the session aligner's rotation rule).
    Rotation,
    /// The fit did not beat chance (or there was no correlation square): no
    /// transform.
    Failed,
}

impl AlignMethod {
    /// `shift`, `rotation` or `failed` (the run file's `alignment.method`).
    pub fn name(self) -> &'static str {
        match self {
            AlignMethod::Shift => "shift",
            AlignMethod::Rotation => "rotation",
            AlignMethod::Failed => "failed",
        }
    }

    pub fn code(self) -> u8 {
        match self {
            AlignMethod::Shift => 0,
            AlignMethod::Rotation => 1,
            AlignMethod::Failed => 2,
        }
    }
}

/// How far the fit's correlation must rise above the chance level (the same
/// search on the moving image mirrored) to be used. On a frame too small or
/// too plain to register, the best shift scores only as well as chance and
/// is spurious; a clear fit of the same tissue stands far above it. See
/// tools/cala-eval/results/2026-11-28-seeding.md for the measured margins.
pub const ALIGN_MARGIN: f32 = 0.1;

/// Register the new run's mean image `moving` onto the past run's
/// `reference` (both `h x w`, in their registered frames; `fov` is the new
/// run's FOV mask) with the run's session settings `session` (its
/// `params::engine` `session_align`, whose lengths follow the pixel scale).
/// The session aligner's search and rotation rule, but every
/// translation is kept: in a Separate run no per-frame corrector takes up a
/// small offset, so the best shift is rounded to whole pixels (an exact
/// move); a rotation the data ask for moves the footprints by the fitted
/// rotation and sub-pixel shift. A fit less than [`ALIGN_MARGIN`] above the
/// chance level gives the identity, flagged [`AlignMethod::Failed`].
pub fn align(
    reference: &[f32],
    moving: &[f32],
    h: usize,
    w: usize,
    fov: &[u8],
    session: &SessionAlignConfig,
) -> Result<SeedAlignment, MotionError> {
    let cfg = SessionAlignConfig {
        min_translation_px: 0.0,
        ..session.clone()
    };
    let e = estimate(reference, moving, h, w, fov, &cfg)?;
    let beat_chance =
        e.ncc.is_finite() && e.chance_ncc.is_finite() && e.ncc - e.chance_ncc >= ALIGN_MARGIN;
    let (transform, method) = if !beat_chance {
        (SessionTransform::IDENTITY, AlignMethod::Failed)
    } else if e.transform.rotation_deg != 0.0 {
        (e.transform, AlignMethod::Rotation)
    } else {
        // `+ 0.0` turns a rounded `-0.0` into `0.0`.
        let t = SessionTransform {
            rotation_deg: 0.0,
            dy: e.transform.dy.round() + 0.0,
            dx: e.transform.dx.round() + 0.0,
        };
        (t, AlignMethod::Shift)
    };
    Ok(SeedAlignment {
        transform,
        fitted: e.fitted,
        ncc: e.ncc,
        chance_ncc: e.chance_ncc,
        method,
    })
}

/// One cell placed in the new frame, as the library builder takes it.
#[derive(Debug, Clone, PartialEq)]
pub struct SeedCell {
    /// Unfiltered values on the support disk's bounding box (zero off it).
    pub footprint: Footprint,
    pub center: (f32, f32),
    pub radius: f32,
    /// Ascending moat blocks and block means (empty: not measured).
    pub skirt: Vec<(u32, f32)>,
}

/// The cells [`place`] kept, and the ids it dropped.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Placed {
    pub cells: Vec<SeedCell>,
    /// Ids whose centre left the new frame or its FOV, or whose values
    /// were all zero there.
    pub dropped: Vec<u64>,
}

/// Move the cells of `src` for which `keep(id)` holds into the new frame
/// `dims` (FOV mask `fov`) by `at`. `block_px` is the new library's moat
/// block side: a skirt is carried over only on a whole-pixel shift by
/// whole blocks of the same side.
pub fn place(
    src: &ExportFootprints,
    keep: impl Fn(u32) -> bool,
    at: &Placement,
    dims: Dims,
    fov: &[u8],
    block_px: usize,
) -> Result<Placed, TraceError> {
    src.validate()?;
    crate::trace::check_len("FOV mask", dims.pixels(), fov.len())?;
    let shift = at.whole_shift();
    let mut out = Placed::default();
    for i in 0..src.len() {
        let id = src.ids[i];
        if !keep(id) {
            continue;
        }
        let (sy, sx) = (src.centers[2 * i], src.centers[2 * i + 1]);
        let r = src.radii[i];
        let (cy, cx) = match shift {
            Some((ky, kx)) => (sy + ky as f32, sx + kx as f32),
            None => at.forward(sy, sx),
        };
        let inside = cy >= 0.0
            && cx >= 0.0
            && cy <= (dims.height - 1) as f32
            && cx <= (dims.width - 1) as f32
            && fov[cy.round() as usize * dims.width + cx.round() as usize] != 0;
        if !inside || r == 0.0 {
            out.dropped.push(u64::from(id));
            continue;
        }
        let bbox = Rect::around(cy, cx, r, dims);
        let mut values = vec![0.0f32; bbox.len()];
        let (pix, raw) = src.support(i);
        match shift {
            Some((ky, kx)) => {
                for (&g, &v) in pix.iter().zip(raw) {
                    let (gy, gx) = (
                        (g as usize / src.width) as i64 + ky,
                        (g as usize % src.width) as i64 + kx,
                    );
                    if gy < 0 || gx < 0 {
                        continue;
                    }
                    if let Some(l) = bbox.local(gy as usize, gx as usize) {
                        values[l] = v;
                    }
                }
            }
            None => resample(src, pix, raw, at, bbox, &mut values),
        }
        if !(values.iter().copied().fold(0.0f32, f32::max) > 0.0) {
            out.dropped.push(u64::from(id));
            continue;
        }
        let skirt = match shift {
            Some(k) => move_skirt(src, i, k, dims, block_px),
            None => Vec::new(),
        };
        out.cells.push(SeedCell {
            footprint: Footprint {
                id: u64::from(id),
                y0: bbox.y0,
                x0: bbox.x0,
                height: bbox.h,
                width: bbox.w,
                values,
            },
            center: (cy, cx),
            radius: r,
            skirt,
        });
    }
    Ok(out)
}

/// Bilinear resampling of one cell's support values (zero off the support)
/// onto `bbox` of the new frame.
fn resample(
    src: &ExportFootprints,
    pix: &[u32],
    raw: &[f32],
    at: &Placement,
    bbox: Rect,
    out: &mut [f32],
) {
    if pix.is_empty() {
        return;
    }
    // The support's box in the past frame, as a dense patch.
    let (mut y0, mut y1, mut x0, mut x1) = (usize::MAX, 0, usize::MAX, 0);
    for &g in pix {
        let (y, x) = (g as usize / src.width, g as usize % src.width);
        y0 = y0.min(y);
        y1 = y1.max(y);
        x0 = x0.min(x);
        x1 = x1.max(x);
    }
    let (ph, pw) = (y1 - y0 + 1, x1 - x0 + 1);
    let mut patch = vec![0.0f32; ph * pw];
    for (&g, &v) in pix.iter().zip(raw) {
        let (y, x) = (g as usize / src.width, g as usize % src.width);
        patch[(y - y0) * pw + (x - x0)] = v;
    }
    let at_patch = |y: i64, x: i64| -> f32 {
        if y < 0 || x < 0 || y >= ph as i64 || x >= pw as i64 {
            0.0
        } else {
            patch[y as usize * pw + x as usize]
        }
    };
    for by in 0..bbox.h {
        for bx in 0..bbox.w {
            let (sy, sx) = at.inverse((bbox.y0 + by) as f32, (bbox.x0 + bx) as f32);
            let (fy, fx) = (sy - y0 as f32, sx - x0 as f32);
            let (iy, ix) = (fy.floor(), fx.floor());
            let (wy, wx) = (fy - iy, fx - ix);
            let (iy, ix) = (iy as i64, ix as i64);
            let v = (1.0 - wy) * ((1.0 - wx) * at_patch(iy, ix) + wx * at_patch(iy, ix + 1))
                + wy * ((1.0 - wx) * at_patch(iy + 1, ix) + wx * at_patch(iy + 1, ix + 1));
            out[by * bbox.w + bx] = v.max(0.0);
        }
    }
}

/// Cell `i`'s skirt moved by a whole-pixel shift: kept when the shift is a
/// whole number of blocks of the new library's side; blocks that leave the
/// grid are dropped.
fn move_skirt(
    src: &ExportFootprints,
    i: usize,
    (ky, kx): (i64, i64),
    dims: Dims,
    block_px: usize,
) -> Vec<(u32, f32)> {
    let (blk, val) = src.skirt(i);
    let b = src.skirt_block_px;
    if blk.is_empty() || b == 0 || b != block_px || ky % b as i64 != 0 || kx % b as i64 != 0 {
        return Vec::new();
    }
    let (sgw, gw, gh) = (
        src.width.div_ceil(b) as i64,
        dims.width.div_ceil(b) as i64,
        dims.height.div_ceil(b) as i64,
    );
    let (oy, ox) = (ky / b as i64, kx / b as i64);
    let mut out: Vec<(u32, f32)> = blk
        .iter()
        .zip(val)
        .filter_map(|(&q, &v)| {
            let (by, bx) = (q as i64 / sgw + oy, q as i64 % sgw + ox);
            (by >= 0 && bx >= 0 && by < gh && bx < gw).then_some(((by * gw + bx) as u32, v))
        })
        .collect();
    out.sort_by_key(|s| s.0);
    out
}

/// A library of placed cells against a calibration: what an Apply run
/// solves with, and what [`SlowLoop::seed_placed`] builds its cells from.
pub fn library_of(
    cells: &[SeedCell],
    builder: LibraryBuilder,
    filter: &mut dyn crate::trace::LinearFilter,
) -> Result<Library, TraceError> {
    let mut b = builder;
    for c in cells {
        b.push_disk_skirt(c.footprint.clone(), c.center, c.radius, c.skirt.clone());
    }
    b.build(filter)
}

impl SlowLoop {
    /// Add placed cells ([`place`]) to the working set exactly as given:
    /// the support disk, values and skirt are the library builder's input,
    /// so a run seeded with its own final cells at the identity publishes
    /// that library again. Ids are kept; a later new cell gets an id above
    /// the largest. Returns the ids added (an id already in the working set
    /// is an error). Published with the next commit.
    pub fn seed_placed(&mut self, cells: &[SeedCell]) -> Result<Vec<u64>, TraceError> {
        for (k, c) in cells.iter().enumerate() {
            let id = c.footprint.id;
            if self.cells.iter().any(|x| x.id == id)
                || cells[..k].iter().any(|x| x.footprint.id == id)
            {
                return Err(TraceError::InvalidFootprint(format!("duplicate id {id}")));
            }
        }
        if cells.is_empty() {
            return Ok(Vec::new());
        }
        let builder = LibraryBuilder::new(self.dims)
            .fov(self.fov.clone())
            .noise(self.noise.clone())
            .background(self.cfg.background.clone());
        let lib = library_of(cells, builder, &mut self.flattener)?;
        let born = self.frames;
        let mut added = Vec::with_capacity(lib.len());
        for slot in 0..lib.len() {
            let cell = Cell::from_library(&lib, slot, self.dims, born);
            self.next_id = self.next_id.max(cell.id + 1);
            added.push(cell.id);
            self.cells.push(cell);
        }
        self.pending = true;
        Ok(added)
    }

    /// The moat block side of this loop's libraries, px (0: no moat).
    pub fn moat_block_px(&self) -> usize {
        use crate::trace::LinearFilter;
        crate::trace::moat_geometry(self.flattener.lowpass_sigma_px()).map_or(0, |g| g.0)
    }

    /// The preprocessing high-pass this loop filters footprints with.
    pub fn flattener(&self) -> &crate::preprocess::flatten::GlowFlattener {
        &self.flattener
    }

    /// The frame size.
    pub fn dims(&self) -> Dims {
        self.dims
    }

    /// The FOV mask this loop was built with.
    pub fn fov_mask(&self) -> &[u8] {
        &self.fov
    }

    /// Publish the working set again with the next commit even without an
    /// edit: an Apply run, whose cells never change, rebuilds its library
    /// against the newest noise map at the end.
    pub fn republish(&mut self) {
        self.pending = true;
    }
}

/// Relative rounding tolerance of a rebuilt library's filtered terms
/// (filtered columns, moat block means): `16 ε` of f32, against
/// each cell's column scale (the largest magnitude of its unfiltered or
/// filtered values). The filtered value (`raw − L`), the block means and the
/// skirt terms each add a rounding or two; `16 ε` leaves a margin. A
/// footprint that moved by a pixel differs by its own magnitude.
pub const REBUILD_TOLERANCE: f32 = 16.0 * f32::EPSILON;

/// What [`check_rebuild`] found.
#[derive(Debug, Clone, PartialEq)]
pub struct RebuildCheck {
    /// The first difference that fails the check (`None`: it passes): the
    /// cell slot and part, or `ids` / `calibration`.
    pub first_failure: Option<String>,
    /// The largest difference of a filtered term, relative to its cell's
    /// column scale (dense over the union of both columns' pixels, so a
    /// misplaced column counts in full).
    pub max_relative: f32,
    /// The slot where `max_relative` occurs.
    pub max_slot: usize,
    /// The largest relative difference per part: filtered column, moat,
    /// trace noise.
    pub max_by_part: [f32; 3],
    /// The largest difference of the filtered column and of the moat as a
    /// share of its allowance ([`REBUILD_TOLERANCE`], relative to the
    /// column scale): at most 1 when the check passes.
    pub max_share: [f32; 2],
    /// The largest allowance of the filtered column and of the moat
    /// (relative to the column scale), to show the check is not vacuous.
    pub max_allowance: [f32; 2],
}

impl RebuildCheck {
    /// Whether the rebuild matches.
    pub fn passes(&self) -> bool {
        self.first_failure.is_none()
    }
}

/// Compare a library rebuilt from an export (`rebuilt`) with the run's own
/// (`source`), both built with the same filter. Ids, support disks,
/// unfiltered values, skirts, the filtered and moat pixel sets, the FOV
/// mask and the noise map must be bit-identical. The filtered columns and
/// moat block means must agree within [`REBUILD_TOLERANCE`], relative to
/// the cell's column scale. The trace noise, the Gram and the background terms
/// are functions of those columns (the trace noise divides by the column's
/// curvature after the background, which can amplify a column change): the
/// trace noise's relative difference is reported and must be finite; the
/// others are not compared.
pub fn check_rebuild(source: &Library, rebuilt: &Library) -> Result<RebuildCheck, TraceError> {
    let mut out = RebuildCheck {
        first_failure: None,
        max_relative: 0.0,
        max_slot: 0,
        max_by_part: [0.0; 3],
        max_share: [0.0; 2],
        max_allowance: [0.0; 2],
    };
    let fail = |what: String, out: &mut RebuildCheck| {
        if out.first_failure.is_none() {
            out.first_failure = Some(what);
        }
    };
    if source.ids() != rebuilt.ids() {
        fail("ids".into(), &mut out);
        return Ok(out);
    }
    let bits = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<u32>>();
    if source.fov_mask() != rebuilt.fov_mask()
        || bits(source.noise_map()) != bits(rebuilt.noise_map())
    {
        fail("calibration".into(), &mut out);
    }
    for s in 0..source.len() {
        let (a_un, b_un) = (source.unfiltered(s), rebuilt.unfiltered(s));
        let (a_f, b_f) = (source.filtered(s), rebuilt.filtered(s));
        let (a_l, b_l) = (source.lowpass(s), rebuilt.lowpass(s));
        let (a_k, b_k) = (source.skirt(s), rebuilt.skirt(s));
        let (sa, sb) = (source.support(s), rebuilt.support(s));
        let exact = [
            (
                "support",
                [sa.0 .0, sa.0 .1, sa.1].map(f32::to_bits)
                    == [sb.0 .0, sb.0 .1, sb.1].map(f32::to_bits),
            ),
            (
                "unfiltered",
                a_un.0 == b_un.0 && bits(a_un.1) == bits(b_un.1),
            ),
            ("skirt", a_k.0 == b_k.0 && bits(a_k.1) == bits(b_k.1)),
            ("filtered pixels", a_f.0 == b_f.0),
            ("moat blocks", a_l.0 == b_l.0),
        ];
        if let Some((part, _)) = exact.iter().find(|p| !p.1) {
            fail(
                format!("slot {s} (id {}): {part}", source.ids()[s]),
                &mut out,
            );
        }
        let scale = a_un
            .1
            .iter()
            .chain(a_f.1)
            .fold(0.0f32, |m, v| m.max(v.abs()));
        let scale = if scale > 0.0 { scale } else { 1.0 };
        let tn = source.trace_noise()[s].abs();
        let tols = [REBUILD_TOLERANCE; 2];
        let parts = [
            ("filtered", dense_max_diff(a_f, b_f) / scale),
            ("moat", dense_max_diff(a_l, b_l) / scale),
            (
                "trace noise",
                (source.trace_noise()[s] - rebuilt.trace_noise()[s]).abs()
                    / if tn > 0.0 { tn } else { 1.0 },
            ),
        ];
        for (k, (part, rel)) in parts.into_iter().enumerate() {
            if !(rel <= out.max_by_part[k]) {
                out.max_by_part[k] = rel;
            }
            let tol = if k < 2 {
                out.max_allowance[k] = out.max_allowance[k].max(tols[k]);
                if !(rel / tols[k] <= out.max_share[k]) {
                    out.max_share[k] = rel / tols[k];
                }
                tols[k]
            } else {
                // Trace noise: reported, judged only finite (see above).
                f32::INFINITY
            };
            // NaN fails too.
            if !(rel <= tol) {
                fail(
                    format!(
                        "slot {s} (id {}): {part} differs by {rel:.3e} of its scale",
                        source.ids()[s]
                    ),
                    &mut out,
                );
            }
            if !(rel <= out.max_relative) {
                out.max_relative = rel;
                out.max_slot = s;
            }
        }
    }
    Ok(out)
}

/// The largest `|a − b|` of two sparse columns, a missing index reading 0.
fn dense_max_diff(a: (&[u32], &[f32]), b: (&[u32], &[f32])) -> f32 {
    let sorted = |c: (&[u32], &[f32])| {
        let mut v: Vec<(u32, f32)> = c.0.iter().copied().zip(c.1.iter().copied()).collect();
        v.sort_by_key(|p| p.0);
        v.into_iter().unzip::<u32, f32, Vec<u32>, Vec<f32>>()
    };
    let (a, b) = (sorted(a), sorted(b));
    let (a, b) = ((&a.0[..], &a.1[..]), (&b.0[..], &b.1[..]));
    let (mut i, mut j, mut m) = (0, 0, 0.0f32);
    while i < a.0.len() || j < b.0.len() {
        let d = match (a.0.get(i), b.0.get(j)) {
            (Some(&p), Some(&q)) if p == q => {
                i += 1;
                j += 1;
                a.1[i - 1] - b.1[j - 1]
            }
            (Some(&p), Some(&q)) if p < q => {
                i += 1;
                a.1[i - 1]
            }
            (Some(_), None) => {
                i += 1;
                a.1[i - 1]
            }
            _ => {
                j += 1;
                b.1[j - 1]
            }
        };
        let d = d.abs();
        if !(d <= m) {
            m = d;
        }
    }
    m
}
