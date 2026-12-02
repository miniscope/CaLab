//! History review: cells the slow loop missed, found in the compressed
//! session history.
//!
//! # Why
//!
//! The slow loop's add test judges a candidate on the frames a tile's
//! reservoir holds. A dim cell is invisible in any such sample, but it
//! repeats over minutes. The factors of [`super::WindowCompressor`] keep the
//! whole session, so a test on them can use all of it and be its own noise
//! reference.
//!
//! # The test at one spot
//!
//! On a square patch around the spot, the library's cells and a smooth
//! background (polynomial of order 2) are removed from every frame by least
//! squares. The windows are split into two halves (even and odd). Each half
//! gives the leading spatial pattern of what is left, within a disk around
//! the spot. A noise pattern does not repeat, a cell's does:
//!
//! * `cos`: cosine between the two halves' patterns;
//! * `gain`: variance one half's pattern explains in the other half's
//!   frames, over the patch's average direction;
//! * `events`: calcium-like (positive only) events of one half's pattern in
//!   the other half's frames, per 1000 frames (the smaller of the two);
//! * `width`, `shift`: Gaussian width of the summed pattern and its peak's
//!   distance from the spot, px;
//! * `neighbour_corr`: largest correlation between the pattern's time
//!   course and a library cell's, the pattern fitted jointly with the model
//!   (the leftover of an imperfect footprint follows its cell).
//!
//! `gain` and `events` are thresholded in MADs of their own values at spots
//! far from every library cell ([`candidates`]).
//!
//! # No frames are rebuilt
//!
//! A window's frames on the patch are `X = C Sᵀ` (`C`: the time courses of
//! the tiles under the patch, `S`: their spatial factors on the patch).
//! Removing the model is a projection of `S` (`A = P⊥ S`), and every
//! statistic needs only `A`, the small Gram matrix `G = Cᵀ C` and, for the
//! event score, one time course `C (Aᵀ h)`.
//!
//! On a blended tiling (offset or overlap grids) the tiles under the patch
//! overlap and a frame is their weighted sum (`super::blend`), so each
//! tile's spatial factors enter `S` multiplied by its blending weights:
//! `X = Σ_k C_k (diag(b_k) S_k)ᵀ`, still `C Sᵀ` with the tiles' columns side
//! by side.

// Index loops over factor columns read more clearly here.
#![allow(clippy::needless_range_loop)]

use calab_numerics::linalg::{chol_solve, cholesky};

use super::blend::Tiling;
use super::{TileFactors, WindowFactors};
use crate::preprocess::Dims;
use crate::trace::Footprint;

/// Polynomial order of the background removed from every frame.
const BG_ORDER: usize = 2;
/// Most Lanczos steps for a half's leading pattern (the disk has about 150 pixels).
const LANCZOS_STEPS: usize = 40;
/// A Ritz pair is taken once its residual is below this share of its value.
const LANCZOS_TOL: f64 = 1e-9;
/// Values before a candidate's footprint in the wire format.
const WIRE_HEADER: usize = 6;

/// Settings of the review. The distances follow the footprint diameter d and
/// `stride` follows `max_shift_px` ([`ReviewConfig::for_cell_diameter`]);
/// [`Default`] is d = 10 px.
#[derive(Debug, Clone, PartialEq)]
pub struct ReviewConfig {
    /// Half the patch edge, px (patch: `2 * patch_half + 1`): 1.4 d.
    pub patch_half: usize,
    /// The pattern is looked for within this radius of the spot, px: 0.7 d.
    pub disk_px: f32,
    /// Grid step of the scan, px. A candidate needs its pattern's peak within
    /// `max_shift_px` of a spot, so the grid must cover every pixel: see
    /// [`stride_for_shift`].
    pub stride: usize,
    /// Spots stay within this share of the frame's short side from its
    /// centre.
    pub fov_share: f32,
    /// Shape: the halves' patterns agree and look like one cell at the spot:
    /// Gaussian width at most 0.33 d, peak within 0.3 d of the spot (px).
    pub min_cos: f32,
    pub max_width_px: f32,
    pub max_shift_px: f32,
    /// `gain` and `events` in MADs above the background spots' median.
    pub min_gain_z: f32,
    pub min_events_z: f32,
    /// A candidate's time course does not follow a library cell's; within
    /// `on_cell_px` (0.4 d) of a library cell the stricter bound applies.
    pub max_neighbour_corr: f32,
    pub max_neighbour_corr_on_cell: f32,
    pub on_cell_px: f32,
    /// Background spots are at least this far from every library cell, px: 1.0 d.
    pub background_px: f32,
    /// Candidates closer than this are one, px: 0.6 d.
    pub cluster_px: f32,
    /// Fewest windows for a review (each half needs two).
    pub min_windows: usize,
    /// Threads sharing the scan (1 on wasm).
    pub threads: usize,
}

/// The review's distances per footprint diameter d.
const PATCH_HALF_PER_D: f64 = 1.4;
const DISK_PER_D: f64 = 0.7;
const MAX_WIDTH_PER_D: f64 = 0.33;
const MAX_SHIFT_PER_D: f64 = 0.3;
const ON_CELL_PER_D: f64 = 0.4;
const BACKGROUND_PER_D: f64 = 1.0;
const CLUSTER_PER_D: f64 = 0.6;

/// Largest scan step: the cost cap, reached from d ≈ 9.43 px up.
const MAX_STRIDE: usize = 4;

/// The largest grid step, at most [`MAX_STRIDE`], at which every pixel is
/// within `max_shift` px of a grid spot, so no pixel position is excluded
/// from passing the shape test.
///
/// A spot's pattern peak is a pixel and its shift is that pixel's distance
/// from the spot, so on a grid of step `s` the farthest pixel from every spot
/// is `(s / 2, s / 2)` (integer division) away along the axes. Covering
/// condition: `hypot(s / 2, s / 2) <= max_shift`, compared as the shape test
/// compares (f32). Steps 2 and 3 have the same worst case, so the result is
/// never 2: 1 for `max_shift < √2`, 3 up to `2√2`, then [`MAX_STRIDE`].
/// Interior spots only: at the frame's edge the patch is clamped and the
/// shift is measured from its centre, not from the spot.
pub fn stride_for_shift(max_shift: f32) -> usize {
    (1..=MAX_STRIDE)
        .rev()
        .find(|&s| {
            let h = (s / 2) as f64;
            h.hypot(h) as f32 <= max_shift
        })
        .unwrap_or(1)
}

/// `per_d × d` in px, computed in f64 and snapped to a 1e-6 px grid, so the
/// product at d = 10 is the decimal it reads as (0.33 × 10 is 3.3, not the
/// f32 product 3.3000002).
fn d_multiple(per_d: f64, d: f64) -> f64 {
    (per_d * d * 1e6).round() / 1e6
}

impl ReviewConfig {
    /// The settings for footprints of diameter `d` px: the distances follow d
    /// (field docs), `patch_half` rounded to the nearest pixel, `stride` is
    /// [`stride_for_shift`] of `max_shift_px`, and every other field is the
    /// [`Default`]. `for_cell_diameter(10.0)` equals `ReviewConfig::default()`.
    pub fn for_cell_diameter(d: f64) -> ReviewConfig {
        let max_shift_px = d_multiple(MAX_SHIFT_PER_D, d) as f32;
        ReviewConfig {
            patch_half: d_multiple(PATCH_HALF_PER_D, d).round().max(1.0) as usize,
            disk_px: d_multiple(DISK_PER_D, d) as f32,
            max_width_px: d_multiple(MAX_WIDTH_PER_D, d) as f32,
            max_shift_px,
            stride: stride_for_shift(max_shift_px),
            on_cell_px: d_multiple(ON_CELL_PER_D, d) as f32,
            background_px: d_multiple(BACKGROUND_PER_D, d) as f32,
            cluster_px: d_multiple(CLUSTER_PER_D, d) as f32,
            ..ReviewConfig::default()
        }
    }
}

impl Default for ReviewConfig {
    fn default() -> ReviewConfig {
        ReviewConfig {
            patch_half: 14,
            disk_px: 7.0,
            stride: MAX_STRIDE,
            fov_share: 0.44,
            min_cos: 0.9,
            max_width_px: 3.3,
            max_shift_px: 3.0,
            min_gain_z: 5.0,
            min_events_z: 5.0,
            max_neighbour_corr: 0.6,
            max_neighbour_corr_on_cell: 0.3,
            on_cell_px: 4.0,
            background_px: 10.0,
            cluster_px: 6.0,
            min_windows: 4,
            threads: 1,
        }
    }
}

/// A library cell: pixel indices (row-major in the frame) and unfiltered
/// values.
#[derive(Debug, Clone, Copy)]
pub struct KnownCell<'a> {
    pub pix: &'a [u32],
    pub val: &'a [f32],
}

/// The statistics of one grid spot (module docs).
#[derive(Debug, Clone)]
pub struct SpotStats {
    pub y: usize,
    pub x: usize,
    pub cos: f32,
    pub gain: f32,
    pub events: f32,
    pub width: f32,
    pub shift: f32,
    pub neighbour_corr: f32,
    /// Top-left corner of the patch.
    pub y0: usize,
    pub x0: usize,
    /// The two halves' summed pattern on the patch (positive part; kept only
    /// for spots that pass the shape rule).
    pub pattern: Option<Vec<f32>>,
}

/// A cell the history shows and the library does not have.
#[derive(Debug, Clone)]
pub struct Candidate {
    /// Peak of the pattern (row, column), px.
    pub center: (f32, f32),
    pub gain_z: f32,
    pub events_z: f32,
    /// The pattern as an unfiltered footprint (peak 1); its `id` is 0.
    pub footprint: Footprint,
}

/// Scan the field of view and return the candidates (module docs). Empty
/// with fewer than `min_windows` windows.
pub fn review(
    windows: &[WindowFactors],
    cells: &[KnownCell],
    dims: Dims,
    cfg: &ReviewConfig,
) -> Vec<Candidate> {
    let stats = scan(windows, cells, dims, cfg);
    candidates(&stats, cells, dims, cfg)
}

/// The statistics of every grid spot in the field of view.
pub fn scan(
    windows: &[WindowFactors],
    cells: &[KnownCell],
    dims: Dims,
    cfg: &ReviewConfig,
) -> Vec<SpotStats> {
    let rows = scan_rows(windows, dims, cfg);
    let threads = if cfg!(target_arch = "wasm32") {
        1
    } else {
        cfg.threads.clamp(1, rows.len().max(1))
    };
    if threads == 1 {
        return scan_band(windows, cells, dims, cfg, &rows);
    }
    // Contiguous bands of rows, so a thread's tile-group cache keeps hitting.
    let per = rows.len().div_ceil(threads);
    std::thread::scope(|s| {
        let hs: Vec<_> = rows
            .chunks(per)
            .map(|c| s.spawn(move || scan_band(windows, cells, dims, cfg, c)))
            .collect();
        hs.into_iter()
            .flat_map(|h| h.join().expect("review thread"))
            .collect()
    })
}

/// The grid rows [`scan`] visits, top to bottom. Empty when the history
/// cannot be reviewed: fewer than `min_windows` windows, a frame smaller
/// than a patch, windows with different tiles or tilings, or blended tiles
/// that do not fit their tiling's layout (their weights would be wrong).
pub fn scan_rows(windows: &[WindowFactors], dims: Dims, cfg: &ReviewConfig) -> Vec<usize> {
    let size = 2 * cfg.patch_half + 1;
    if windows.len() < cfg.min_windows.max(4)
        || dims.height < size
        || dims.width < size
        || !same_layout(windows)
        || !fits_layout(&windows[0])
    {
        return Vec::new();
    }
    (0..dims.height).step_by(cfg.stride.max(1)).collect()
}

/// Part `part` of `parts` of the grid rows (contiguous, in order; the last
/// parts may be empty): the rows one of several workers scans.
pub fn band(rows: &[usize], part: usize, parts: usize) -> &[usize] {
    let per = rows.len().div_ceil(parts.max(1)).max(1);
    let lo = (part * per).min(rows.len());
    &rows[lo..(lo + per).min(rows.len())]
}

/// Every grid row of a frame of `dims` (what [`scan_rows`] returns once the
/// history can be reviewed).
pub fn grid_rows(dims: Dims, cfg: &ReviewConfig) -> Vec<usize> {
    (0..dims.height).step_by(cfg.stride.max(1)).collect()
}

/// The frame rows `lo..hi` the patches of the spots on grid rows `rows`
/// cover (`None`: no rows, or a frame smaller than a patch).
pub fn rows_covered(rows: &[usize], dims: Dims, cfg: &ReviewConfig) -> Option<(usize, usize)> {
    let size = 2 * cfg.patch_half + 1;
    if rows.is_empty() || dims.height < size {
        return None;
    }
    let y0 = |y: usize| y.saturating_sub(cfg.patch_half).min(dims.height - size);
    let lo = rows.iter().map(|&y| y0(y)).min()?;
    let hi = rows.iter().map(|&y| y0(y) + size).max()?;
    Some((lo, hi))
}

/// Keep only what the review reads of `w`: the per-pixel means, discarded
/// variances and valid shares go. With `rows` (`lo..hi`, a band's), every
/// tile keeps only its pixels on those rows (one outside them keeps nothing,
/// rank 0), so a band's worker holds only its rows. A blended window's tiles
/// are multiplied by their blending weights first (`weights`: the layout's,
/// per tile) and the window is then marked plain: its tiles are summed as
/// they are, as the review sums plain tiles, with the same products as the
/// weighted scan.
pub fn keep_for_review(
    w: &mut WindowFactors,
    rows: Option<(usize, usize)>,
    weights: Option<&[Vec<f32>]>,
) {
    for (i, t) in w.tiles.iter_mut().enumerate() {
        t.mean = Vec::new();
        t.discarded = Vec::new();
        t.valid = Vec::new();
        let Some((lo, hi)) = rows else { continue };
        let (a, b) = (t.y0.max(lo), (t.y0 + t.h).min(hi));
        if a >= b {
            t.rank = 0;
            t.spatial = Vec::new();
            t.temporal = Vec::new();
            continue;
        }
        let r = t.rank;
        let mut spatial = Vec::with_capacity((b - a) * t.w * r);
        for y in a..b {
            let row = (y - t.y0) * t.w;
            for x in 0..t.w {
                let px = row + x;
                let src = &t.spatial[px * r..(px + 1) * r];
                match weights.and_then(|ws| ws.get(i)) {
                    Some(wt) => spatial.extend(src.iter().map(|&v| wt[px] * v)),
                    None => spatial.extend_from_slice(src),
                }
            }
        }
        t.spatial = spatial;
        t.y0 = a;
        t.h = b - a;
    }
    if rows.is_some() && weights.is_some() {
        w.tiling = Tiling::Plain;
    }
}

/// Values before a spot's pattern in the stats wire format.
const STATS_HEADER: usize = 11;

/// Spot statistics as one `f32` array, for a message between workers: per
/// spot `[y, x, cos, gain, events, width, shift, neighbour_corr, y0, x0, n]`,
/// then its pattern's `n` values (`n` 0 without one).
pub fn stats_to_wire(stats: &[SpotStats]) -> Vec<f32> {
    let mut out = Vec::new();
    for s in stats {
        let n = s.pattern.as_ref().map_or(0, Vec::len);
        out.extend([
            s.y as f32,
            s.x as f32,
            s.cos,
            s.gain,
            s.events,
            s.width,
            s.shift,
            s.neighbour_corr,
            s.y0 as f32,
            s.x0 as f32,
            n as f32,
        ]);
        if let Some(p) = &s.pattern {
            out.extend_from_slice(p);
        }
    }
    out
}

/// The spot statistics in [`stats_to_wire`] data; `None` when it is cut
/// short or a position is not a whole, non-negative number.
pub fn stats_from_wire(wire: &[f32]) -> Option<Vec<SpotStats>> {
    let whole = |v: f32| (v >= 0.0 && v.fract() == 0.0 && v < 16_777_216.0).then_some(v as usize);
    let mut out = Vec::new();
    let mut at = 0;
    while at < wire.len() {
        let h = wire.get(at..at + STATS_HEADER)?;
        let n = whole(h[10])?;
        at += STATS_HEADER;
        let pattern = if n > 0 {
            Some(wire.get(at..at + n)?.to_vec())
        } else {
            None
        };
        at += n;
        out.push(SpotStats {
            y: whole(h[0])?,
            x: whole(h[1])?,
            cos: h[2],
            gain: h[3],
            events: h[4],
            width: h[5],
            shift: h[6],
            neighbour_corr: h[7],
            y0: whole(h[8])?,
            x0: whole(h[9])?,
            pattern,
        });
    }
    Some(out)
}

/// The part of [`scan`] on the grid rows `rows` (some of [`scan_rows`]).
/// Bands scanned one after the other, in order, give the statistics of
/// `scan`; a caller that must not block for a whole review scans a few rows
/// at a time.
pub fn scan_band(
    windows: &[WindowFactors],
    cells: &[KnownCell],
    dims: Dims,
    cfg: &ReviewConfig,
    rows: &[usize],
) -> Vec<SpotStats> {
    if rows.is_empty() {
        return Vec::new();
    }
    let ctx = Context::new(windows, cells, dims, cfg);
    let (cy, cx) = (dims.height as f32 / 2.0, dims.width as f32 / 2.0);
    let radius = cfg.fov_share * dims.height.min(dims.width) as f32;
    let mut cache = GroupCache::default();
    let mut out = Vec::new();
    for &y in rows {
        for x in (0..dims.width).step_by(cfg.stride.max(1)) {
            if (y as f32 - cy).hypot(x as f32 - cx) <= radius {
                out.push(ctx.spot(y, x, &mut cache));
            }
        }
    }
    out
}

/// Candidates as one `f32` array, for a message between workers: per
/// candidate `[y0, x0, height, width, gain_z, events_z]`, then the
/// footprint's `height * width` values.
pub fn candidates_to_wire(found: &[Candidate]) -> Vec<f32> {
    let mut out = Vec::new();
    for c in found {
        let fp = &c.footprint;
        out.extend([
            fp.y0 as f32,
            fp.x0 as f32,
            fp.height as f32,
            fp.width as f32,
            c.gain_z,
            c.events_z,
        ]);
        out.extend_from_slice(&fp.values);
    }
    out
}

/// The footprints (id 0) in [`candidates_to_wire`] data; `None` when it is
/// cut short or a header is not a whole, non-negative number.
pub fn footprints_from_wire(wire: &[f32]) -> Option<Vec<Footprint>> {
    let whole = |v: f32| (v >= 0.0 && v.fract() == 0.0 && v < 16_777_216.0).then_some(v as usize);
    let mut out = Vec::new();
    let mut at = 0;
    while at < wire.len() {
        let head = wire.get(at..at + WIRE_HEADER)?;
        let (y0, x0, height, width) = (
            whole(head[0])?,
            whole(head[1])?,
            whole(head[2])?,
            whole(head[3])?,
        );
        at += WIRE_HEADER;
        let values = wire.get(at..at + height * width)?.to_vec();
        at += height * width;
        out.push(Footprint {
            id: 0,
            y0,
            x0,
            height,
            width,
            values,
        });
    }
    Some(out)
}

/// The candidates among scanned spots: shape rule, `gain` and `events` in
/// MADs above the background spots, not following a neighbour; the
/// strongest of every cluster.
pub fn candidates(
    stats: &[SpotStats],
    cells: &[KnownCell],
    dims: Dims,
    cfg: &ReviewConfig,
) -> Vec<Candidate> {
    let centres: Vec<(f32, f32)> = cells.iter().map(|c| centroid(c, dims.width)).collect();
    let dlib: Vec<f32> = stats
        .iter()
        .map(|s| {
            centres
                .iter()
                .map(|c| (c.0 - s.y as f32).hypot(c.1 - s.x as f32))
                .fold(f32::INFINITY, f32::min)
        })
        .collect();
    let bg: Vec<usize> = (0..stats.len())
        .filter(|&i| dlib[i] >= cfg.background_px)
        .collect();
    if bg.len() < 30 {
        return Vec::new();
    }
    let scale = |f: fn(&SpotStats) -> f32| -> Option<(f32, f32)> {
        let mut v: Vec<f32> = bg.iter().map(|&i| f(&stats[i])).collect();
        let med = median(&mut v);
        let mut dev: Vec<f32> = v.iter().map(|x| (x - med).abs()).collect();
        let mad = 1.4826 * median(&mut dev);
        (mad > 0.0).then_some((med, mad))
    };
    let (Some(g), Some(e)) = (scale(|s| s.gain), scale(|s| s.events)) else {
        return Vec::new();
    };
    let z = |v: f32, (med, mad): (f32, f32)| (v - med) / mad;
    let mut pass: Vec<(usize, f32, f32)> = stats
        .iter()
        .enumerate()
        .filter_map(|(i, s)| {
            let (gz, ez) = (z(s.gain, g), z(s.events, e));
            let ok = s.pattern.is_some()
                && gz >= cfg.min_gain_z
                && ez >= cfg.min_events_z
                && s.neighbour_corr < cfg.max_neighbour_corr
                && (dlib[i] > cfg.on_cell_px || s.neighbour_corr < cfg.max_neighbour_corr_on_cell);
            ok.then_some((i, gz, ez))
        })
        .collect();
    pass.sort_by(|a, b| b.1.total_cmp(&a.1));
    let size = 2 * cfg.patch_half + 1;
    let mut out: Vec<Candidate> = Vec::new();
    let mut kept: Vec<(f32, f32)> = Vec::new();
    for (i, gz, ez) in pass {
        let s = &stats[i];
        let here = (s.y as f32, s.x as f32);
        if kept
            .iter()
            .any(|k| (k.0 - here.0).hypot(k.1 - here.1) <= cfg.cluster_px)
        {
            continue;
        }
        kept.push(here);
        let pattern = s.pattern.as_ref().expect("pattern");
        let (peak, top) =
            pattern
                .iter()
                .enumerate()
                .fold((0, 0.0f32), |b, (k, &v)| if v > b.1 { (k, v) } else { b });
        if top <= 0.0 {
            continue;
        }
        out.push(Candidate {
            center: ((s.y0 + peak / size) as f32, (s.x0 + peak % size) as f32),
            gain_z: gz,
            events_z: ez,
            footprint: Footprint {
                id: 0,
                y0: s.y0,
                x0: s.x0,
                height: size,
                width: size,
                values: pattern.iter().map(|v| v / top).collect(),
            },
        });
    }
    out
}

/// Every window has the same tiling and the same tiles in the same order.
fn same_layout(windows: &[WindowFactors]) -> bool {
    let rect = |t: &TileFactors| (t.x0, t.y0, t.w, t.h);
    let first: Vec<_> = windows[0].tiles.iter().map(rect).collect();
    let (tiling, tile) = (windows[0].tiling, windows[0].tile);
    windows.iter().all(|w| {
        w.tiling == tiling
            && (tiling == Tiling::Plain || w.tile == tile)
            && w.tiles.len() == first.len()
            && w.tiles.iter().map(rect).eq(first.iter().copied())
    })
}

/// A blended window's tiles are its layout's (plain: always).
fn fits_layout(win: &WindowFactors) -> bool {
    if win.tiling == Tiling::Plain {
        return true;
    }
    let layout = win.layout();
    layout.grid().len() == win.tiles.len()
        && layout
            .grid()
            .iter()
            .zip(&win.tiles)
            .all(|(g, t)| *g == (t.x0, t.y0, t.w, t.h))
}

fn centroid(c: &KnownCell, width: usize) -> (f32, f32) {
    let (mut sy, mut sx, mut m) = (0.0f64, 0.0f64, 0.0f64);
    for (&p, &v) in c.pix.iter().zip(c.val) {
        let v = f64::from(v);
        sy += v * (p as usize / width) as f64;
        sx += v * (p as usize % width) as f64;
        m += v;
    }
    if m > 0.0 {
        ((sy / m) as f32, (sx / m) as f32)
    } else {
        (f32::NEG_INFINITY, f32::NEG_INFINITY)
    }
}

/// Median (of the two middle values for an even count); sorts `v`.
fn median(v: &mut [f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(f32::total_cmp);
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        0.5 * (v[n / 2 - 1] + v[n / 2])
    }
}

fn median64(v: &mut [f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(f64::total_cmp);
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        0.5 * (v[n / 2 - 1] + v[n / 2])
    }
}

/// Event evidence of a time course per 1000 frames: squared excess above
/// 3 σ minus squared excess below −3 σ, σ being the noise below the median
/// (calcium events are positive only; noise and motion residue are
/// symmetric).
fn asym_events(c: &[f64]) -> f64 {
    if c.is_empty() {
        return 0.0;
    }
    let med = median64(&mut c.to_vec());
    let (mut low, mut n_low) = (0.0f64, 0usize);
    for &v in c {
        if v < med {
            low += (v - med) * (v - med);
            n_low += 1;
        }
    }
    if n_low == 0 || low <= 0.0 {
        return 0.0;
    }
    let noise = (low / n_low as f64).sqrt();
    let (mut pos, mut neg) = (0.0f64, 0.0f64);
    for &v in c {
        let z = (v - med) / noise;
        pos += (z - 3.0).max(0.0).powi(2);
        neg += (-z - 3.0).max(0.0).powi(2);
    }
    1000.0 * (pos - neg) / c.len() as f64
}

/// `(σ of the positive part around its peak, the peak's distance from the
/// patch centre)`, px.
fn pattern_shape(h: &[f32], size: usize) -> (f32, f32) {
    let (peak, _) = h
        .iter()
        .enumerate()
        .fold((0, 0.0f32), |b, (k, &v)| if v > b.1 { (k, v) } else { b });
    let (py, px) = ((peak / size) as f64, (peak % size) as f64);
    let half = (size / 2) as f64;
    let (mut m, mut s) = (0.0f64, 0.0f64);
    for (k, &v) in h.iter().enumerate() {
        let r2 = ((k / size) as f64 - py).powi(2) + ((k % size) as f64 - px).powi(2);
        if v > 0.0 && r2 <= half * half {
            m += f64::from(v);
            s += f64::from(v) * r2;
        }
    }
    let sigma = if m > 0.0 { (s / (2.0 * m)).sqrt() } else { 0.0 };
    (sigma as f32, (py - half).hypot(px - half) as f32)
}

/// `Cᵀ C` and the column sums of the time courses of a group of tiles, per
/// window. Columns are the tiles' components in the group's order.
struct Gram {
    /// Total rank and each tile's first column.
    rank: usize,
    offsets: Vec<usize>,
    g: Vec<f64>,
    sums: Vec<f64>,
}

/// The Gram matrices of the tile group the last spot used.
#[derive(Default)]
struct GroupCache {
    tiles: Vec<usize>,
    grams: Vec<Gram>,
}

/// The leading eigenvector of a symmetric positive semi-definite operator
/// (`apply(x, out)`: `out = H x`) by Lanczos with full reorthogonalisation,
/// started from `start`. `None` when `H start` is zero (nothing to find).
fn lanczos_leading(start: &[f64], mut apply: impl FnMut(&[f64], &mut [f64])) -> Option<Vec<f64>> {
    let d = start.len();
    let norm0 = start.iter().map(|x| x * x).sum::<f64>().sqrt();
    if norm0 <= 0.0 {
        return None;
    }
    let mut basis: Vec<Vec<f64>> = vec![start.iter().map(|x| x / norm0).collect()];
    let (mut alpha, mut beta) = (Vec::new(), Vec::new());
    let mut w = vec![0.0f64; d];
    for step in 0..LANCZOS_STEPS.min(d) {
        apply(&basis[step], &mut w);
        if step == 0 && w.iter().all(|&x| x == 0.0) {
            return None;
        }
        let a = dot4(&basis[step], &w);
        alpha.push(a);
        // Full reorthogonalisation, twice (classical Gram-Schmidt keeps the basis orthogonal).
        for _ in 0..2 {
            for q in &basis {
                let c = dot4(q, &w);
                for (o, &qv) in w.iter_mut().zip(q) {
                    *o -= c * qv;
                }
            }
        }
        let b = w.iter().map(|x| x * x).sum::<f64>().sqrt();
        let (theta, y) = tridiagonal_top(&alpha, &beta);
        let done = b <= 1e-14 * theta.abs().max(1e-300)
            || b * y[step].abs() <= LANCZOS_TOL * theta.abs()
            || step + 1 == LANCZOS_STEPS.min(d);
        if done {
            let mut out = vec![0.0f64; d];
            for (q, &c) in basis.iter().zip(&y) {
                for (o, &qv) in out.iter_mut().zip(q) {
                    *o += c * qv;
                }
            }
            return Some(out);
        }
        beta.push(b);
        basis.push(w.iter().map(|x| x / b).collect());
    }
    None
}

/// The largest eigenvalue of the symmetric tridiagonal matrix with diagonal
/// `a` and off-diagonal `b` (`b.len() == a.len() - 1`) and its unit
/// eigenvector: the value by bisection on Sturm counts, the vector by
/// inverse iteration just above it (where `σ I − T` is positive definite, so
/// the tridiagonal solve needs no pivoting).
fn tridiagonal_top(a: &[f64], b: &[f64]) -> (f64, Vec<f64>) {
    let k = a.len();
    if k == 1 {
        return (a[0], vec![1.0]);
    }
    let off = |i: usize| -> f64 {
        let l = if i > 0 { b[i - 1].abs() } else { 0.0 };
        let r = if i + 1 < k { b[i].abs() } else { 0.0 };
        l + r
    };
    let mut lo = (0..k).map(|i| a[i] - off(i)).fold(f64::INFINITY, f64::min);
    let mut hi = (0..k)
        .map(|i| a[i] + off(i))
        .fold(f64::NEG_INFINITY, f64::max);
    // Eigenvalues below x (Sturm sequence of T − x I).
    let below = |x: f64| -> usize {
        let mut n = 0;
        let mut q = a[0] - x;
        if q < 0.0 {
            n += 1;
        }
        for i in 1..k {
            let qq = if q == 0.0 {
                f64::EPSILON * (b[i - 1].abs() + 1e-300)
            } else {
                q
            };
            q = a[i] - x - b[i - 1] * b[i - 1] / qq;
            if q < 0.0 {
                n += 1;
            }
        }
        n
    };
    for _ in 0..100 {
        let mid = 0.5 * (lo + hi);
        if mid <= lo || mid >= hi {
            break;
        }
        if below(mid) == k {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let theta = hi;
    let scale = a
        .iter()
        .chain(b)
        .map(|v| v.abs())
        .fold(0.0f64, f64::max)
        .max(1e-300);
    let sigma = theta + 1e-10 * scale;
    // Solve (σ I − T) x = y, three times from a flat start.
    let mut x = vec![1.0f64; k];
    for _ in 0..3 {
        let mut c = vec![0.0f64; k];
        let mut z = vec![0.0f64; k];
        let mut piv = sigma - a[0];
        c[0] = if k > 1 { -b[0] / piv } else { 0.0 };
        z[0] = x[0] / piv;
        for i in 1..k {
            piv = sigma - a[i] + b[i - 1] * c[i - 1];
            if i + 1 < k {
                c[i] = -b[i] / piv;
            }
            z[i] = (x[i] + b[i - 1] * z[i - 1]) / piv;
        }
        for i in (0..k - 1).rev() {
            z[i] -= c[i] * z[i + 1];
        }
        let n = z.iter().map(|v| v * v).sum::<f64>().sqrt();
        if !(n > 0.0 && n.is_finite()) {
            break;
        }
        x = z.into_iter().map(|v| v / n).collect();
    }
    (theta, x)
}

/// `a · b` with four running sums, so the loop vectorises (a plain `f64`
/// sum keeps its order and does not).
fn dot4(a: &[f64], b: &[f64]) -> f64 {
    let n = a.len().min(b.len());
    let (a, b) = (&a[..n], &b[..n]);
    let mut acc = [0.0f64; 4];
    let ((ca, ra), (cb, rb)) = (a.as_chunks::<4>(), b.as_chunks::<4>());
    for (x, y) in ca.iter().zip(cb) {
        for l in 0..4 {
            acc[l] += x[l] * y[l];
        }
    }
    let mut tail = 0.0f64;
    for (x, y) in ra.iter().zip(rb) {
        tail += x * y;
    }
    (acc[0] + acc[1]) + (acc[2] + acc[3]) + tail
}

/// One window's factors at a spot, with the model removed.
struct SpotWindow {
    /// `A` on the disk: `D x rank` (values rounded to `f32`, held as `f64`).
    a: Vec<f64>,
    /// `S` on the disk: `D x rank`.
    s: Vec<f32>,
    /// `Mᵀ S` and `M⁺ S`: `m x rank`.
    z: Vec<f64>,
    w: Vec<f64>,
}

struct Context<'a> {
    windows: &'a [WindowFactors],
    cells: &'a [KnownCell<'a>],
    /// Bounding box of each cell: `(y0, x0, y1, x1)`, inclusive.
    boxes: Vec<(usize, usize, usize, usize)>,
    dims: Dims,
    cfg: &'a ReviewConfig,
    size: usize,
    /// Patch indices of the disk.
    disk: Vec<usize>,
    /// The background columns, `n_bg x size²`.
    bg: Vec<Vec<f32>>,
    /// Blended tilings: each tile's blending weights (`w * h`, row-major);
    /// `None` on plain tiles (weight 1).
    weights: Option<Vec<Vec<f32>>>,
}

impl<'a> Context<'a> {
    fn new(
        windows: &'a [WindowFactors],
        cells: &'a [KnownCell<'a>],
        dims: Dims,
        cfg: &'a ReviewConfig,
    ) -> Context<'a> {
        let size = 2 * cfg.patch_half + 1;
        let half = cfg.patch_half as f32;
        let disk = (0..size * size)
            .filter(|&k| ((k / size) as f32 - half).hypot((k % size) as f32 - half) <= cfg.disk_px)
            .collect();
        let g: Vec<f32> = (0..size)
            .map(|i| -1.0 + 2.0 * i as f32 / (size - 1) as f32)
            .collect();
        let mut bg = Vec::new();
        for a in 0..=BG_ORDER {
            for b in 0..=BG_ORDER - a {
                bg.push(
                    (0..size * size)
                        .map(|k| g[k / size].powi(a as i32) * g[k % size].powi(b as i32))
                        .collect(),
                );
            }
        }
        let boxes = cells
            .iter()
            .map(|c| {
                let mut b = (usize::MAX, usize::MAX, 0, 0);
                for &p in c.pix {
                    let (y, x) = (p as usize / dims.width, p as usize % dims.width);
                    b = (b.0.min(y), b.1.min(x), b.2.max(y), b.3.max(x));
                }
                b
            })
            .collect();
        let weights = windows
            .first()
            .filter(|w| w.tiling != Tiling::Plain)
            .map(|w| w.layout().weights().to_vec());
        Context {
            windows,
            cells,
            boxes,
            dims,
            cfg,
            size,
            disk,
            bg,
            weights,
        }
    }

    /// The model on the patch at `(y0, x0)`: library cells with at least 4
    /// pixels there, then the background. Returns the columns and the
    /// number of cells.
    fn model(&self, y0: usize, x0: usize) -> (Vec<Vec<f32>>, usize) {
        let size = self.size;
        let mut cols: Vec<Vec<f32>> = Vec::new();
        for (c, b) in self.cells.iter().zip(&self.boxes) {
            if b.2 < y0 || b.0 >= y0 + size || b.3 < x0 || b.1 >= x0 + size {
                continue;
            }
            let mut col = vec![0.0f32; size * size];
            let mut n = 0;
            for (&p, &v) in c.pix.iter().zip(c.val) {
                let (y, x) = (p as usize / self.dims.width, p as usize % self.dims.width);
                if y >= y0 && y < y0 + size && x >= x0 && x < x0 + size {
                    col[(y - y0) * size + (x - x0)] = v;
                    n += 1;
                }
            }
            if n >= 4 {
                cols.push(col);
            }
        }
        let n_cells = cols.len();
        cols.extend(self.bg.iter().cloned());
        (cols, n_cells)
    }

    /// Indices of the tiles under the patch.
    fn group(&self, y0: usize, x0: usize) -> Vec<usize> {
        let size = self.size;
        self.windows[0]
            .tiles
            .iter()
            .enumerate()
            .filter(|(_, t)| {
                t.y0 < y0 + size && y0 < t.y0 + t.h && t.x0 < x0 + size && x0 < t.x0 + t.w
            })
            .map(|(i, _)| i)
            .collect()
    }

    fn gram(&self, win: &WindowFactors, tiles: &[usize]) -> Gram {
        let mut offsets = Vec::with_capacity(tiles.len());
        let mut rank = 0;
        for &i in tiles {
            offsets.push(rank);
            rank += win.tiles[i].rank;
        }
        let mut g = vec![0.0f64; rank * rank];
        let mut sums = vec![0.0f64; rank];
        for (ia, &ta) in tiles.iter().enumerate() {
            let a = &win.tiles[ta];
            for t in 0..win.frames {
                for r in 0..a.rank {
                    sums[offsets[ia] + r] += f64::from(a.temporal[t * a.rank + r]);
                }
            }
            for (ib, &tb) in tiles.iter().enumerate().skip(ia) {
                let b = &win.tiles[tb];
                for t in 0..win.frames {
                    let ra = &a.temporal[t * a.rank..(t + 1) * a.rank];
                    let rb = &b.temporal[t * b.rank..(t + 1) * b.rank];
                    for (i, &u) in ra.iter().enumerate() {
                        let row = (offsets[ia] + i) * rank + offsets[ib];
                        for (j, &v) in rb.iter().enumerate() {
                            g[row + j] += f64::from(u) * f64::from(v);
                        }
                    }
                }
            }
        }
        for i in 0..rank {
            for j in 0..i {
                g[i * rank + j] = g[j * rank + i];
            }
        }
        Gram {
            rank,
            offsets,
            g,
            sums,
        }
    }

    /// The time course `C v` of a window (`v`: one weight per column of the
    /// group), appended to `out`.
    fn time_course(
        &self,
        win: &WindowFactors,
        tiles: &[usize],
        gram: &Gram,
        v: &[f64],
        out: &mut Vec<f64>,
    ) {
        let base = out.len();
        out.resize(base + win.frames, 0.0);
        for (k, &ti) in tiles.iter().enumerate() {
            let t = &win.tiles[ti];
            let w = &v[gram.offsets[k]..gram.offsets[k] + t.rank];
            for f in 0..win.frames {
                let row = &t.temporal[f * t.rank..(f + 1) * t.rank];
                let mut s = 0.0f64;
                for (&a, &b) in row.iter().zip(w) {
                    s += f64::from(a) * b;
                }
                out[base + f] += s;
            }
        }
    }

    /// The statistics of the spot at `(y, x)`.
    fn spot(&self, y: usize, x: usize, cache: &mut GroupCache) -> SpotStats {
        let size = self.size;
        let p = size * size;
        let half = self.cfg.patch_half;
        let y0 = y.saturating_sub(half).min(self.dims.height - size);
        let x0 = x.saturating_sub(half).min(self.dims.width - size);
        let d = self.disk.len();
        let (cols, n_cells) = self.model(y0, x0);
        let m = cols.len();
        // (MᵀM)⁻¹ through its Cholesky factor.
        let mut mtm = vec![0.0f64; m * m];
        for i in 0..m {
            for j in 0..=i {
                let s: f64 = cols[i]
                    .iter()
                    .zip(&cols[j])
                    .map(|(&a, &b)| f64::from(a) * f64::from(b))
                    .sum();
                mtm[i * m + j] = s;
                mtm[j * m + i] = s;
            }
        }
        let chol = cholesky(&mtm, m);
        // The model on the disk: `D x m`.
        let m_disk: Vec<f32> = self
            .disk
            .iter()
            .flat_map(|&k| cols.iter().map(move |c| c[k]))
            .collect();
        let tiles = self.group(y0, x0);
        if cache.tiles != tiles {
            cache.grams = self.windows.iter().map(|w| self.gram(w, &tiles)).collect();
            cache.tiles = tiles.clone();
        }
        let grams = &cache.grams;
        let mut wins: Vec<SpotWindow> = Vec::with_capacity(self.windows.len());
        let mut s_patch: Vec<f32> = Vec::new();
        for (win, gram) in self.windows.iter().zip(grams) {
            let r = gram.rank;
            s_patch.clear();
            s_patch.resize(p * r, 0.0);
            for (k, &ti) in tiles.iter().enumerate() {
                let t = &win.tiles[ti];
                let off = gram.offsets[k];
                let wt = self.weights.as_ref().map(|w| &w[ti]);
                let (ya, yb) = (y0.max(t.y0), (y0 + size).min(t.y0 + t.h));
                let (xa, xb) = (x0.max(t.x0), (x0 + size).min(t.x0 + t.w));
                for yy in ya..yb {
                    for xx in xa..xb {
                        let px = (yy - t.y0) * t.w + (xx - t.x0);
                        let src = px * t.rank;
                        let dst = ((yy - y0) * size + (xx - x0)) * r + off;
                        let from = &t.spatial[src..src + t.rank];
                        let to = &mut s_patch[dst..dst + t.rank];
                        match wt {
                            None => to.copy_from_slice(from),
                            Some(w) => {
                                let b = w[px];
                                for (o, &v) in to.iter_mut().zip(from) {
                                    *o = b * v;
                                }
                            }
                        }
                    }
                }
            }
            // Z = Mᵀ S, W = (MᵀM)⁻¹ Z.
            let mut z = vec![0.0f64; m * r];
            for (k, col) in cols.iter().enumerate() {
                let zr = &mut z[k * r..(k + 1) * r];
                for (i, &c) in col.iter().enumerate() {
                    if c != 0.0 {
                        let c = f64::from(c);
                        for (o, &s) in zr.iter_mut().zip(&s_patch[i * r..(i + 1) * r]) {
                            *o += c * f64::from(s);
                        }
                    }
                }
            }
            let mut w = z.clone();
            let mut rhs = vec![0.0f64; m];
            for j in 0..r {
                for k in 0..m {
                    rhs[k] = z[k * r + j];
                }
                chol_solve(&chol, m, &mut rhs);
                for k in 0..m {
                    w[k * r + j] = rhs[k];
                }
            }
            // A = S − M W on the disk (each element's terms in the order of the model's columns).
            let mut s = vec![0.0f32; d * r];
            let mut a = vec![0.0f64; d * r];
            let mut acc = vec![0.0f64; r];
            for (di, &k) in self.disk.iter().enumerate() {
                let srow = &s_patch[k * r..(k + 1) * r];
                s[di * r..(di + 1) * r].copy_from_slice(srow);
                for (o, &v) in acc.iter_mut().zip(srow) {
                    *o = f64::from(v);
                }
                for c in 0..m {
                    let mc = f64::from(m_disk[di * m + c]);
                    for (o, &wv) in acc.iter_mut().zip(&w[c * r..(c + 1) * r]) {
                        *o -= mc * wv;
                    }
                }
                for (o, &v) in a[di * r..(di + 1) * r].iter_mut().zip(&acc) {
                    *o = f64::from(v as f32);
                }
            }
            wins.push(SpotWindow { a, s, z, w });
        }
        // out = Σ_w A G (Aᵀ v) over one half's windows.
        let apply = |half_id: usize, v: &[f64], out: &mut [f64]| {
            out.fill(0.0);
            for (k, (sw, gram)) in wins.iter().zip(grams).enumerate() {
                if k % 2 != half_id {
                    continue;
                }
                let r = gram.rank;
                let mut t = vec![0.0f64; r];
                for (di, &vd) in v.iter().enumerate() {
                    for (o, &a) in t.iter_mut().zip(&sw.a[di * r..(di + 1) * r]) {
                        *o += vd * a;
                    }
                }
                let t2: Vec<f64> = (0..r)
                    .map(|i| dot4(&gram.g[i * r..(i + 1) * r], &t))
                    .collect();
                for (di, o) in out.iter_mut().enumerate() {
                    *o += dot4(&sw.a[di * r..(di + 1) * r], &t2);
                }
            }
        };
        let leading = |half_id: usize| -> Vec<f64> {
            let c = half as f64;
            let mut v: Vec<f64> = self
                .disk
                .iter()
                .map(|&k| {
                    let r2 = ((k / size) as f64 - c).powi(2) + ((k % size) as f64 - c).powi(2);
                    (-r2 / 18.0).exp()
                })
                .collect();
            if let Some(top) = lanczos_leading(&v, |x, out| apply(half_id, x, out)) {
                v = top;
            }
            let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt().max(1e-30);
            let sign = if v.iter().sum::<f64>() >= 0.0 {
                1.0
            } else {
                -1.0
            };
            v.iter().map(|x| sign * x / norm).collect()
        };
        let ha = leading(0);
        let mut hb = leading(1);
        let mut dot: f64 = ha.iter().zip(&hb).map(|(a, b)| a * b).sum();
        if dot < 0.0 {
            hb.iter_mut().for_each(|v| *v = -*v);
            dot = -dot;
        }
        // Each half's frames on the other half's pattern, and the energies.
        let (mut ca, mut cb) = (Vec::new(), Vec::new());
        let mut energy = 0.0f64;
        for (k, ((sw, gram), win)) in wins.iter().zip(grams).zip(self.windows).enumerate() {
            let r = gram.rank;
            let other = if k % 2 == 0 { &hb } else { &ha };
            let mut v = vec![0.0f64; r];
            // tr(A G Aᵀ) = Σ G ∘ (Aᵀ A), with Aᵀ A summed row by row (upper triangle).
            let mut ata = vec![0.0f64; r * r];
            for (di, &h) in other.iter().enumerate() {
                let arow = &sw.a[di * r..(di + 1) * r];
                for (o, &a) in v.iter_mut().zip(arow) {
                    *o += h * a;
                }
                for i in 0..r {
                    let ai = arow[i];
                    if ai != 0.0 {
                        for (o, &a) in ata[i * r + i..(i + 1) * r].iter_mut().zip(&arow[i..]) {
                            *o += ai * a;
                        }
                    }
                }
            }
            for i in 0..r {
                let row = i * r;
                energy += gram.g[row + i] * ata[row + i];
                energy += 2.0 * dot4(&gram.g[row + i + 1..row + r], &ata[row + i + 1..row + r]);
            }
            let out = if k % 2 == 0 { &mut ca } else { &mut cb };
            self.time_course(win, &tiles, gram, &v, out);
        }
        let mean_dir = energy / d as f64;
        let on_other: f64 = ca.iter().chain(&cb).map(|v| v * v).sum();
        let gain = if mean_dir > 0.0 {
            on_other / mean_dir
        } else {
            0.0
        };
        let mut h_img = vec![0.0f32; p];
        for (di, &k) in self.disk.iter().enumerate() {
            h_img[k] = (ha[di] + hb[di]) as f32;
        }
        let (width, shift) = pattern_shape(&h_img, size);
        let events = asym_events(&ca).min(asym_events(&cb));
        h_img.iter_mut().for_each(|v| *v = v.max(0.0));
        let neighbour_corr = self.neighbour_corr(&h_img, &m_disk, m, n_cells, &chol, &wins, grams);
        let shaped = dot as f32 >= self.cfg.min_cos
            && width <= self.cfg.max_width_px
            && shift <= self.cfg.max_shift_px;
        SpotStats {
            y,
            x,
            cos: dot as f32,
            gain: gain as f32,
            events: events as f32,
            width,
            shift,
            neighbour_corr,
            y0,
            x0,
            pattern: shaped.then_some(h_img),
        }
    }

    /// Largest correlation between the pattern's time course and a library
    /// cell's, with the pattern `h` fitted jointly with the model: the
    /// pattern's coefficient is `h⊥·x / h⊥·h` (`h⊥ = P⊥ h`), and a cell's is
    /// its own minus `(M⁺h)` times that.
    #[allow(clippy::too_many_arguments)]
    fn neighbour_corr(
        &self,
        h: &[f32],
        m_disk: &[f32],
        m: usize,
        n_cells: usize,
        chol: &[f64],
        wins: &[SpotWindow],
        grams: &[Gram],
    ) -> f32 {
        if n_cells == 0 {
            return 0.0;
        }
        let hd: Vec<f64> = self.disk.iter().map(|&k| f64::from(h[k])).collect();
        let mut mth = vec![0.0f64; m];
        for (di, &v) in hd.iter().enumerate() {
            for (o, &c) in mth.iter_mut().zip(&m_disk[di * m..(di + 1) * m]) {
                *o += v * f64::from(c);
            }
        }
        let mut q = mth.clone();
        chol_solve(chol, m, &mut q);
        let denom = hd.iter().map(|v| v * v).sum::<f64>()
            - mth.iter().zip(&q).map(|(a, b)| a * b).sum::<f64>();
        if denom <= 1e-12 {
            return 0.0;
        }
        // Sums over all frames of the pattern's coefficient `c` and every
        // cell's `c_k`: Σc, Σc², Σc_k, Σc_k², Σc c_k.
        let (mut n, mut sc, mut scc) = (0.0f64, 0.0f64, 0.0f64);
        let mut sk = vec![0.0f64; n_cells];
        let mut skk = vec![0.0f64; n_cells];
        let mut sck = vec![0.0f64; n_cells];
        for ((sw, gram), win) in wins.iter().zip(grams).zip(self.windows) {
            let r = gram.rank;
            n += win.frames as f64;
            if r == 0 {
                continue;
            }
            let mut uc = vec![0.0f64; r];
            for (di, &v) in hd.iter().enumerate() {
                for (o, &s) in uc.iter_mut().zip(&sw.s[di * r..(di + 1) * r]) {
                    *o += v * f64::from(s);
                }
            }
            for (j, o) in uc.iter_mut().enumerate() {
                let zq: f64 = (0..m).map(|k| sw.z[k * r + j] * q[k]).sum();
                *o = (*o - zq) / denom;
            }
            let g_times = |u: &[f64]| -> Vec<f64> {
                (0..r)
                    .map(|i| {
                        gram.g[i * r..(i + 1) * r]
                            .iter()
                            .zip(u)
                            .map(|(a, b)| a * b)
                            .sum()
                    })
                    .collect()
            };
            let guc = g_times(&uc);
            let dotv = |a: &[f64], b: &[f64]| -> f64 { a.iter().zip(b).map(|(x, y)| x * y).sum() };
            sc += dotv(&gram.sums, &uc);
            scc += dotv(&uc, &guc);
            for k in 0..n_cells {
                let uk: Vec<f64> = (0..r).map(|j| sw.w[k * r + j] - q[k] * uc[j]).collect();
                sk[k] += dotv(&gram.sums, &uk);
                skk[k] += dotv(&uk, &g_times(&uk));
                sck[k] += dotv(&uk, &guc);
            }
        }
        if n <= 0.0 {
            return 0.0;
        }
        let (mc, vc) = (sc / n, (scc / n - (sc / n).powi(2)).max(0.0));
        let mut best = 0.0f64;
        for k in 0..n_cells {
            let (mk, vk) = (sk[k] / n, (skk[k] / n - (sk[k] / n).powi(2)).max(0.0));
            let cov = sck[k] / n - mc * mk;
            let r = cov / ((vc.sqrt() + 1e-9) * (vk.sqrt() + 1e-9));
            best = best.max(r.abs());
        }
        best as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compress::{CompressConfig, WindowCompressor};

    #[test]
    fn distances_at_d_10_are_the_defaults() {
        assert_eq!(
            ReviewConfig::for_cell_diameter(10.0),
            ReviewConfig::default()
        );
        let d = ReviewConfig::default();
        assert_eq!(
            (d.patch_half, d.disk_px, d.max_width_px, d.max_shift_px),
            (14, 7.0, 3.3, 3.0)
        );
        assert_eq!(
            (d.on_cell_px, d.background_px, d.cluster_px),
            (4.0, 10.0, 6.0)
        );
    }

    #[test]
    fn distances_follow_d() {
        let c = ReviewConfig::for_cell_diameter(16.0);
        assert_eq!(c.patch_half, 22);
        assert_eq!(
            (c.disk_px, c.max_width_px, c.max_shift_px),
            (11.2, 5.28, 4.8)
        );
        assert_eq!(
            (c.on_cell_px, c.background_px, c.cluster_px),
            (6.4, 16.0, 9.6)
        );
        assert_eq!(c.stride, ReviewConfig::default().stride);
        assert_eq!(ReviewConfig::for_cell_diameter(5.0).patch_half, 7);
    }

    /// Whether every pixel offset in a grid cell of step `stride` is within
    /// `max_shift` of one of the cell's four corner spots (the shape test's
    /// f32 comparison).
    fn grid_covers(stride: usize, max_shift: f32) -> bool {
        (0..stride).all(|oy| {
            (0..stride).all(|ox| {
                [0, stride].iter().any(|&gy| {
                    [0, stride].iter().any(|&gx| {
                        let (dy, dx) = (oy as f64 - gy as f64, ox as f64 - gx as f64);
                        dy.hypot(dx) as f32 <= max_shift
                    })
                })
            })
        })
    }

    #[test]
    fn scan_grid_reaches_every_pixel() {
        for d10 in 40..=200 {
            let d = f64::from(d10) / 10.0;
            let c = ReviewConfig::for_cell_diameter(d);
            assert!(grid_covers(c.stride, c.max_shift_px), "d = {d}: {c:?}");
            // The largest covering step up to the cost cap.
            let best = (1..=4)
                .rev()
                .find(|&s| grid_covers(s, c.max_shift_px))
                .unwrap();
            assert_eq!(c.stride, best, "d = {d}");
        }
        // A fixed step of 4 leaves pixels out below d ≈ 9.43 px.
        assert!(!grid_covers(
            4,
            ReviewConfig::for_cell_diameter(5.0).max_shift_px
        ));
        assert!(!grid_covers(
            4,
            ReviewConfig::for_cell_diameter(9.4).max_shift_px
        ));
        for (d, stride) in [(4.0, 1), (5.0, 3), (9.4, 3), (9.5, 4), (10.0, 4), (16.0, 4)] {
            assert_eq!(ReviewConfig::for_cell_diameter(d).stride, stride, "d = {d}");
        }
    }

    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> f32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 40) as f32 + 0.5) / (1u64 << 24) as f32
        }
        fn normal(&mut self) -> f32 {
            (-2.0 * self.next().ln()).sqrt() * (std::f32::consts::TAU * self.next()).cos()
        }
    }

    const N: usize = 96;
    const WINDOW: usize = 200;
    /// A cell: pixel indices and values.
    type Soma = (Vec<u32>, Vec<f32>);

    /// A Gaussian soma (σ 2.5 px, peak 1) as pixel indices and values.
    fn soma(cy: f32, cx: f32) -> Soma {
        let (mut pix, mut val) = (Vec::new(), Vec::new());
        for y in 0..N {
            for x in 0..N {
                let r2 = (y as f32 - cy).powi(2) + (x as f32 - cx).powi(2);
                if r2 <= 64.0 {
                    pix.push((y * N + x) as u32);
                    val.push((-r2 / 12.5).exp());
                }
            }
        }
        (pix, val)
    }

    /// Calcium-like trace: events at random times, decaying over ~8 frames.
    fn trace(rng: &mut Lcg, t: usize, amp: f32) -> Vec<f32> {
        let mut c = vec![0.0f32; t];
        let mut level = 0.0f32;
        for v in c.iter_mut() {
            if rng.next() < 0.02 {
                level += amp;
            }
            *v = level;
            level *= 0.88;
        }
        c
    }

    /// Unit noise plus the given cells, compressed in windows of 200 frames
    /// (64 px tiles: the 96 px frame has four, so patches cross tile edges).
    fn history(cells: &[(Soma, Vec<f32>)], windows: usize) -> Vec<WindowFactors> {
        history_on(cells, windows, Tiling::Plain)
    }

    fn history_on(
        cells: &[(Soma, Vec<f32>)],
        windows: usize,
        tiling: Tiling,
    ) -> Vec<WindowFactors> {
        let dims = Dims::new(N, N).unwrap();
        let cfg = CompressConfig {
            window: WINDOW,
            tiling,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(dims, cfg);
        let mut rng = Lcg(7);
        let mut out = Vec::new();
        let mut frame = vec![0.0f32; N * N];
        for t in 0..windows * WINDOW {
            for v in frame.iter_mut() {
                *v = rng.normal();
            }
            for ((pix, val), c) in cells {
                for (&p, &a) in pix.iter().zip(val) {
                    frame[p as usize] += a * c[t];
                }
            }
            out.extend(wc.push(&frame));
        }
        out
    }

    fn movie(windows: usize) -> (Vec<WindowFactors>, [Soma; 2]) {
        movie_on(windows, Tiling::Plain)
    }

    fn movie_on(windows: usize, tiling: Tiling) -> (Vec<WindowFactors>, [Soma; 2]) {
        let mut rng = Lcg(3);
        let t = windows * WINDOW;
        // One bright cell the library has, one dimmer cell on a tile edge
        // that it lacks.
        let (known, hidden) = (soma(30.0, 30.0), soma(60.0, 62.0));
        let cells = [
            (known.clone(), trace(&mut rng, t, 8.0)),
            (hidden.clone(), trace(&mut rng, t, 4.0)),
        ];
        (history_on(&cells, windows, tiling), [known, hidden])
    }

    fn known(cells: &[Soma]) -> Vec<KnownCell<'_>> {
        cells
            .iter()
            .map(|(pix, val)| KnownCell { pix, val })
            .collect()
    }

    #[test]
    fn a_cell_the_library_lacks_is_found_and_a_known_one_is_not() {
        let (windows, cells) = movie(8);
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        let found = review(&windows, &known(&cells[..1]), dims, &cfg);
        assert_eq!(
            found.len(),
            1,
            "{:?}",
            found.iter().map(|c| c.center).collect::<Vec<_>>()
        );
        let c = found[0].center;
        assert!(
            (c.0 - 60.0).abs() <= 2.0 && (c.1 - 62.0).abs() <= 2.0,
            "{c:?}"
        );
        let fp = &found[0].footprint;
        assert_eq!(fp.values.len(), fp.height * fp.width);
        assert!(fp.values.iter().all(|v| (0.0..=1.0).contains(v)));
        // With both cells in the library nothing is left to find.
        assert!(review(&windows, &known(&cells), dims, &cfg).is_empty());
    }

    #[test]
    fn threads_do_not_change_the_result() {
        let (windows, cells) = movie(6);
        let dims = Dims::new(N, N).unwrap();
        let one = scan(
            &windows,
            &known(&cells[..1]),
            dims,
            &ReviewConfig::default(),
        );
        let four = scan(
            &windows,
            &known(&cells[..1]),
            dims,
            &ReviewConfig {
                threads: 4,
                ..ReviewConfig::default()
            },
        );
        assert_eq!(one.len(), four.len());
        for (a, b) in one.iter().zip(&four) {
            assert_eq!((a.y, a.x, a.gain, a.events), (b.y, b.x, b.gain, b.events));
        }
    }

    #[test]
    fn bands_of_rows_give_the_scan() {
        let (windows, cells) = movie(6);
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        let whole = scan(&windows, &known(&cells[..1]), dims, &cfg);
        let rows = scan_rows(&windows, dims, &cfg);
        assert_eq!(rows.len(), N.div_ceil(cfg.stride));
        let banded: Vec<SpotStats> = rows
            .chunks(5)
            .flat_map(|band| scan_band(&windows, &known(&cells[..1]), dims, &cfg, band))
            .collect();
        assert_eq!(whole.len(), banded.len());
        for (a, b) in whole.iter().zip(&banded) {
            assert_eq!((a.y, a.x, a.gain, a.events), (b.y, b.x, b.gain, b.events));
            assert_eq!(a.pattern, b.pattern);
        }
    }

    #[test]
    fn candidates_survive_the_wire() {
        let (windows, cells) = movie(8);
        let dims = Dims::new(N, N).unwrap();
        let found = review(
            &windows,
            &known(&cells[..1]),
            dims,
            &ReviewConfig::default(),
        );
        let wire = candidates_to_wire(&found);
        let back = footprints_from_wire(&wire).unwrap();
        assert_eq!(back.len(), found.len());
        for (fp, c) in back.iter().zip(&found) {
            let want = &c.footprint;
            assert_eq!(
                (fp.id, fp.y0, fp.x0, fp.height, fp.width),
                (0, want.y0, want.x0, want.height, want.width)
            );
            assert_eq!(fp.values, want.values);
        }
        assert_eq!(wire[4], found[0].gain_z);
        assert!(footprints_from_wire(&[]).unwrap().is_empty());
        // Cut short, or a header that is no pixel count.
        assert!(footprints_from_wire(&wire[..wire.len() - 1]).is_none());
        assert!(footprints_from_wire(&[0.0, 0.0, 2.5, 2.0, 0.0, 0.0]).is_none());
    }

    #[test]
    fn tridiagonal_top_matches_a_known_spectrum() {
        // Eigenvalues of tridiag(-1, 2, -1) of size n: 2 − 2 cos(kπ/(n+1)).
        let n = 7;
        let (theta, v) = tridiagonal_top(&vec![2.0; n], &vec![-1.0; n - 1]);
        let want = 2.0 - 2.0 * (n as f64 * std::f64::consts::PI / (n + 1) as f64).cos();
        assert!((theta - want).abs() < 1e-12, "{theta} vs {want}");
        // T v = θ v.
        for i in 0..n {
            let mut tv = 2.0 * v[i];
            if i > 0 {
                tv -= v[i - 1];
            }
            if i + 1 < n {
                tv -= v[i + 1];
            }
            assert!((tv - theta * v[i]).abs() < 1e-9, "row {i}");
        }
        assert_eq!(tridiagonal_top(&[3.5], &[]), (3.5, vec![1.0]));
    }

    #[test]
    fn lanczos_finds_the_leading_eigenvector() {
        // H = B Bᵀ (60 x 60, rank 12), compared with many power iterations.
        let (d, k) = (60, 12);
        let mut rng = Lcg(11);
        let b: Vec<f64> = (0..d * k).map(|_| f64::from(rng.normal())).collect();
        let apply = |x: &[f64], out: &mut [f64]| {
            let t: Vec<f64> = (0..k)
                .map(|j| (0..d).map(|i| b[i * k + j] * x[i]).sum())
                .collect();
            for (i, o) in out.iter_mut().enumerate() {
                *o = (0..k).map(|j| b[i * k + j] * t[j]).sum();
            }
        };
        let start = vec![1.0f64; d];
        let top = lanczos_leading(&start, apply).unwrap();
        let mut v = start.clone();
        let mut next = vec![0.0; d];
        for _ in 0..5000 {
            apply(&v, &mut next);
            let n = next.iter().map(|x| x * x).sum::<f64>().sqrt();
            v.iter_mut().zip(&next).for_each(|(a, b)| *a = b / n);
        }
        let n = top.iter().map(|x| x * x).sum::<f64>().sqrt();
        let cos: f64 = top.iter().zip(&v).map(|(a, b)| a * b).sum::<f64>() / n;
        assert!(cos.abs() > 1.0 - 1e-9, "cos {cos}");
        // Nothing to find on a zero operator.
        assert!(lanczos_leading(&start, |_, out| out.fill(0.0)).is_none());
    }

    #[test]
    fn dot4_is_the_dot_product() {
        for n in [0, 1, 3, 4, 5, 9, 37] {
            let a: Vec<f64> = (0..n).map(|i| i as f64 * 0.5 - 1.0).collect();
            let b: Vec<f64> = (0..n).map(|i| 2.0 - i as f64 * 0.25).collect();
            let want: f64 = a.iter().zip(&b).map(|(x, y)| x * y).sum();
            assert!((dot4(&a, &b) - want).abs() < 1e-12, "n {n}");
        }
    }

    #[test]
    fn bands_on_trimmed_windows_give_the_whole_review() {
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        for tiling in [Tiling::Plain, Tiling::Offset] {
            let (windows, cells) = movie_on(8, tiling);
            let lib = known(&cells[..1]);
            let whole = scan(&windows, &lib, dims, &cfg);
            let rows = scan_rows(&windows, dims, &cfg);
            for parts in [1, 2, 3, 5] {
                let mut wire = Vec::new();
                let mut trimmed_any = false;
                for part in 0..parts {
                    let mine = band(&rows, part, parts);
                    let mut trimmed = windows.clone();
                    let covered = rows_covered(mine, dims, &cfg).unwrap_or((0, 0));
                    let layout = (tiling != Tiling::Plain).then(|| windows[0].layout());
                    let weights = layout.as_ref().map(|l| l.weights());
                    trimmed
                        .iter_mut()
                        .for_each(|w| keep_for_review(w, Some(covered), weights));
                    let held: usize = trimmed[0].tiles.iter().map(|t| t.spatial.len()).sum();
                    let all: usize = windows[0].tiles.iter().map(|t| t.spatial.len()).sum();
                    if parts > 1 {
                        assert!(held < all, "{tiling:?} {part}/{parts}: {held} of {all}");
                    }
                    let kept = trimmed[0].tiles.iter().filter(|t| t.rank > 0).count();
                    trimmed_any |= kept < windows[0].tiles.len();
                    wire.extend(stats_to_wire(&scan_band(&trimmed, &lib, dims, &cfg, mine)));
                }
                // More than one band leaves tiles out of some band.
                assert_eq!(trimmed_any, parts > 1, "{tiling:?} {parts}");
                let merged = stats_from_wire(&wire).unwrap();
                assert_eq!(merged.len(), whole.len(), "{tiling:?} {parts}");
                for (a, b) in whole.iter().zip(&merged) {
                    assert_eq!((a.y, a.x, a.y0, a.x0), (b.y, b.x, b.y0, b.x0));
                    assert_eq!(
                        (a.cos, a.gain, a.events, a.width, a.shift, a.neighbour_corr),
                        (b.cos, b.gain, b.events, b.width, b.shift, b.neighbour_corr),
                        "{tiling:?} {parts} spot ({}, {})",
                        a.y,
                        a.x
                    );
                    assert_eq!(a.pattern, b.pattern);
                }
                let c1 = candidates(&whole, &lib, dims, &cfg);
                let c2 = candidates(&merged, &lib, dims, &cfg);
                assert_eq!(
                    c1.iter().map(|c| c.center).collect::<Vec<_>>(),
                    c2.iter().map(|c| c.center).collect::<Vec<_>>()
                );
            }
        }
    }

    #[test]
    fn bands_split_the_rows_in_order() {
        let rows: Vec<usize> = (0..10).collect();
        let parts: Vec<&[usize]> = (0..3).map(|p| band(&rows, p, 3)).collect();
        assert_eq!(parts, [&[0, 1, 2, 3][..], &[4, 5, 6, 7], &[8, 9]]);
        assert!(band(&rows[..2], 2, 3).is_empty());
        assert_eq!(band(&rows, 0, 1), &rows[..]);
        assert!(stats_from_wire(&[1.0; 5]).is_none());
        assert!(stats_from_wire(&[]).unwrap().is_empty());
    }

    #[test]
    fn a_history_on_mixed_tilings_is_not_reviewed() {
        let (mut windows, cells) = movie(6);
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        assert!(!scan_rows(&windows, dims, &cfg).is_empty());
        for tiling in [Tiling::Offset, Tiling::Overlap(8)] {
            windows[2].tiling = tiling;
            assert!(scan_rows(&windows, dims, &cfg).is_empty(), "{tiling:?}");
            assert!(scan(&windows, &known(&cells[..1]), dims, &cfg).is_empty());
        }
    }

    #[test]
    fn blended_tiles_that_do_not_fit_their_layout_are_not_reviewed() {
        let (mut windows, _) = movie_on(6, Tiling::Offset);
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        assert!(!scan_rows(&windows, dims, &cfg).is_empty());
        // Plain tiles labelled offset: the weights would be the wrong ones.
        let (plain, _) = movie(6);
        for (w, p) in windows.iter_mut().zip(plain) {
            w.tiles = p.tiles;
        }
        assert!(scan_rows(&windows, dims, &cfg).is_empty());
    }

    #[test]
    fn on_blended_tilings_the_missed_cell_is_found_and_a_known_one_is_not() {
        let dims = Dims::new(N, N).unwrap();
        let cfg = ReviewConfig::default();
        for tiling in [Tiling::Offset, Tiling::Overlap(8)] {
            let (windows, cells) = movie_on(8, tiling);
            assert_eq!(windows[0].tiling, tiling);
            let found = review(&windows, &known(&cells[..1]), dims, &cfg);
            assert_eq!(
                found.len(),
                1,
                "{tiling:?}: {:?}",
                found.iter().map(|c| c.center).collect::<Vec<_>>()
            );
            let c = found[0].center;
            assert!(
                (c.0 - 60.0).abs() <= 2.0 && (c.1 - 62.0).abs() <= 2.0,
                "{tiling:?}: {c:?}"
            );
            assert!(
                review(&windows, &known(&cells), dims, &cfg).is_empty(),
                "{tiling:?}"
            );
        }
    }

    #[test]
    fn too_little_history_decides_nothing() {
        let (windows, cells) = movie(3);
        let dims = Dims::new(N, N).unwrap();
        assert!(scan(
            &windows,
            &known(&cells[..1]),
            dims,
            &ReviewConfig::default()
        )
        .is_empty());
    }
}
