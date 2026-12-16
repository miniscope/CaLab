//! Windowed low-rank compression of a frame stream.
//!
//! A window of `T` frames is cut into square tiles; each tile's movie
//! `Y` (`P` pixels x `T` frames) is stored as
//!
//! ```text
//! Y  ≈  mean · 1ᵀ  +  W · Vᵀ        W: P x r,  V: T x r (orthonormal columns)
//! ```
//!
//! from a randomized SVD (Halko et al., `n_iter` power iterations) whose
//! rank is cut by the lag-1 autocorrelation of each temporal component:
//! spatial filters leave the noise white in time, while calcium transients,
//! background drift and motion residue are temporally correlated, so a
//! component is kept when its time course is not white. The rank starts at
//! `k0` and doubles while any of the last `ADAPT_MARGIN` components passes.
//!
//! Every later use of the frames that is linear in `y` (the fast loop's
//! projections `ãᵀ y`, a footprint update `Σ y cᵀ`) can then run on `W` and
//! `V` without the frames: `ãᵀ y_t = (ãᵀ W) v_t + ãᵀ mean`.
//!
//! [`WindowCompressor`] buffers one window of frames per tile as `i16`
//! (`round(value * quant)`) and returns a [`WindowFactors`] when the window
//! is full, so memory is one window at two bytes per pixel and frame.
//!
//! The kernels follow MiniMe's `minime-core` (`compress.rs`): the products
//! with `Y` are float32 GEMMs over chunks of [`CHUNK`] frames, converted
//! from the buffer chunk by chunk; the Householder QR, the small SVD (from
//! the eigenvectors of `B Bᵀ`) and the autocorrelations run in float64.

use crate::pmath::Pm;
pub mod blend;
pub mod cuts;
pub mod gpu;
pub mod moments;
pub mod project;

#[cfg(feature = "jsbindings")]
mod js;

use blend::{BlendLayout, Tiling};
use calab_numerics::linalg::{qr_q, sym_eig};
pub use cuts::{window_cuts, WindowCutError};

use crate::preprocess::Dims;

/// Extra random directions beyond the requested rank.
const N_OVERSAMPLES: usize = 10;
/// Trailing components that must all fail the cut for the rank to stop growing.
const ADAPT_MARGIN: usize = 10;
/// Extra components beyond the previous window's rank plus [`ADAPT_MARGIN`]
/// when a tile's sketch starts from that rank ([`k0_after`]).
const ADAPT_SLACK: usize = 4;
/// Smallest starting rank of [`k0_after`].
const K0_FLOOR: usize = 16;
/// Magic and header length of a factor file ([`WindowFactors::to_bytes`]),
/// and of the files written before format v2.
const FILE_MAGIC: &[u8; 8] = b"CALAFAC2";
const FILE_HEADER: usize = 44;
const FILE_MAGIC_V1: &[u8; 8] = b"CALAFAC1";
const FILE_HEADER_V1: usize = 36;
/// Frames converted to float32 at a time for a product with `Y`.
const CHUNK: usize = 512;

/// Settings of the compression.
#[derive(Debug, Clone, PartialEq)]
pub struct CompressConfig {
    /// Tile edge, px.
    pub tile: usize,
    /// Frames per window.
    pub window: usize,
    /// Starting rank.
    pub k0: usize,
    /// Largest rank of a tile.
    pub max_rank: usize,
    /// Power iterations of the randomized SVD.
    pub n_iter: usize,
    /// From a tile's second window on, start its sketch at [`k0_after`] of
    /// the rank it kept in the previous window instead of `k0`.
    pub adapt_k0: bool,
    /// A component is kept when its lag-1 autocorrelation exceeds
    /// `max(z / sqrt(T), rho_min)`.
    pub rho_min: f64,
    pub z: f64,
    pub seed: u64,
    /// Buffered values are `round(value * quant)` in `i16`: a resolution of
    /// `1 / quant` and a range of `± 32767 / quant`; a recording's is
    /// [`quant_for_bit_depth`] of its samples (64 for 8 bits: 1/64 grey
    /// level, ± 512 grey levels). `-32768` is reserved for a missing sample
    /// ([`MISSING`]).
    pub quant: f32,
    /// Threads that share a window's tiles (native builds; wasm uses one).
    pub threads: usize,
    /// How the frame is cut into tiles. Plain for the live factors of
    /// Discover; the factors that Refine and Extract use are cut on the
    /// offset grids.
    pub tiling: Tiling,
}

impl Default for CompressConfig {
    fn default() -> CompressConfig {
        CompressConfig {
            tile: 64,
            window: 600,
            k0: 40,
            max_rank: 300,
            n_iter: 2,
            adapt_k0: true,
            rho_min: 0.2,
            z: 4.0,
            seed: 0,
            quant: quant_for_bit_depth(8),
            threads: 1,
            tiling: Tiling::Plain,
        }
    }
}

/// One tile of one window.
#[derive(Debug, Clone)]
pub struct TileFactors {
    pub x0: usize,
    pub y0: usize,
    pub w: usize,
    pub h: usize,
    pub rank: usize,
    /// `P x rank`, row-major: left factors scaled by the singular values.
    pub spatial: Vec<f32>,
    /// `T x rank`, row-major: orthonormal time courses.
    pub temporal: Vec<f32>,
    /// Per-pixel mean over the window.
    pub mean: Vec<f32>,
    /// Per pixel: the variance over the window that the rank cut removed,
    /// `max(0, Σ (y − mean)² − ‖W(p, :)‖²) / T`. All 0 when read from a v1 file.
    pub discarded: Vec<f32>,
    /// Per pixel: the share of the window's frames in which the pixel was not
    /// missing. All 1 when read from a v1 file.
    pub valid: Vec<f32>,
    /// `Σ (y − mean)²` over the tile and the window, and the part kept.
    pub energy: f64,
    pub kept_energy: f64,
    /// Rank of the last randomized SVD (before the cut).
    pub svd_rank: usize,
}

impl TileFactors {
    pub fn pixels(&self) -> usize {
        self.w * self.h
    }

    pub fn bytes(&self) -> usize {
        4 * (self.spatial.len()
            + self.temporal.len()
            + self.mean.len()
            + self.discarded.len()
            + self.valid.len())
    }

    /// Little-endian encoding: `CTF2`, u32 x0, y0, w, h, rank, frames,
    /// svd_rank, f64 energy, kept_energy, then f32 mean (`P`), discarded
    /// (`P`), valid (`P`), spatial (`P x rank`) and temporal (`frames x rank`).
    pub fn to_bytes(&self) -> Vec<u8> {
        let frames = self.temporal.len().checked_div(self.rank).unwrap_or(0);
        let mut b = Vec::with_capacity(48 + self.bytes());
        b.extend_from_slice(b"CTF2");
        for v in [
            self.x0,
            self.y0,
            self.w,
            self.h,
            self.rank,
            frames,
            self.svd_rank,
        ] {
            b.extend_from_slice(&(v as u32).to_le_bytes());
        }
        b.extend_from_slice(&self.energy.to_le_bytes());
        b.extend_from_slice(&self.kept_energy.to_le_bytes());
        for a in [
            &self.mean,
            &self.discarded,
            &self.valid,
            &self.spatial,
            &self.temporal,
        ] {
            for v in a.iter() {
                b.extend_from_slice(&v.to_le_bytes());
            }
        }
        b
    }

    /// Inverse of [`TileFactors::to_bytes`]; `None` for truncated or
    /// inconsistent input.
    pub fn from_bytes(b: &[u8]) -> Option<TileFactors> {
        let v2 = match b.get(..4)? {
            b"CTF1" => false,
            b"CTF2" => true,
            _ => return None,
        };
        let u = |i: usize| -> Option<usize> {
            let o = 4 + 4 * i;
            Some(u32::from_le_bytes(b.get(o..o + 4)?.try_into().ok()?) as usize)
        };
        let (x0, y0, w, h, rank, frames, svd_rank) =
            (u(0)?, u(1)?, u(2)?, u(3)?, u(4)?, u(5)?, u(6)?);
        let f = |o: usize| -> Option<f64> {
            Some(f64::from_le_bytes(b.get(o..o + 8)?.try_into().ok()?))
        };
        let (energy, kept_energy) = (f(32)?, f(40)?);
        let p = w.checked_mul(h)?;
        let (ns, nt) = (p.checked_mul(rank)?, frames.checked_mul(rank)?);
        // Per-pixel arrays before the factors: mean, and in v2 discarded and valid.
        let head = if v2 { p.checked_mul(3)? } else { p };
        let total = head.checked_add(ns)?.checked_add(nt)?;
        let body = b.get(48..)?;
        if body.len() != total.checked_mul(4)? {
            return None;
        }
        let vals: Vec<f32> = body
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .collect();
        let (discarded, valid) = if v2 {
            (vals[p..2 * p].to_vec(), vals[2 * p..3 * p].to_vec())
        } else {
            (vec![0.0; p], vec![1.0; p])
        };
        Some(TileFactors {
            x0,
            y0,
            w,
            h,
            rank,
            spatial: vals[head..head + ns].to_vec(),
            temporal: vals[head + ns..].to_vec(),
            mean: vals[..p].to_vec(),
            discarded,
            valid,
            energy,
            kept_energy,
            svd_rank,
        })
    }
}

/// The factors of one window of frames.
#[derive(Debug, Clone)]
pub struct WindowFactors {
    pub dims: Dims,
    /// Index of the window's first frame, and its length.
    pub start: u64,
    pub frames: usize,
    /// Edge of the grid the tiles were cut on, px, and how they were cut.
    pub tile: usize,
    pub tiling: Tiling,
    pub tiles: Vec<TileFactors>,
    /// Compute time summed over the tiles (single-thread cost), seconds
    /// (0 on wasm, which has no clock here).
    pub compress_seconds: f64,
}

impl WindowFactors {
    /// Pixels with no valid sample in any frame of the window (valid share 0
    /// in every tile that covers them). A rebuilt frame reads its window
    /// mean there; the live frame had NaN.
    pub fn never_valid(&self) -> Vec<bool> {
        let width = self.dims.width;
        let mut never = vec![true; self.dims.pixels()];
        for tf in &self.tiles {
            for y in 0..tf.h {
                let row = (tf.y0 + y) * width + tf.x0;
                for x in 0..tf.w {
                    if tf.valid[y * tf.w + x] > 0.0 {
                        never[row + x] = false;
                    }
                }
            }
        }
        never
    }

    /// Pixels with a valid sample in every frame of the window (valid share 1
    /// in every tile that covers them). Elsewhere `discarded` counts the
    /// missing frames as zero residual, so it reads low there.
    pub fn always_valid(&self) -> Vec<bool> {
        let width = self.dims.width;
        let mut always = vec![true; self.dims.pixels()];
        for tf in &self.tiles {
            for y in 0..tf.h {
                let row = (tf.y0 + y) * width + tf.x0;
                for x in 0..tf.w {
                    if tf.valid[y * tf.w + x] < 1.0 {
                        always[row + x] = false;
                    }
                }
            }
        }
        always
    }

    /// Per pixel, the variance over the window that the rank cut removed
    /// (`TileFactors::discarded`), averaged over the tiles that cover the
    /// pixel with a valid sample (both grids of an offset tiling); NaN where
    /// none does. An average of per-tile residuals, not the residual of the
    /// blended rebuild (which is at most this, by convexity). All 0 for a v1
    /// file, which stores no residual.
    pub fn discarded_mean(&self) -> Vec<f32> {
        let width = self.dims.width;
        let mut sum = vec![0.0f64; self.dims.pixels()];
        let mut n = vec![0u32; self.dims.pixels()];
        for tf in &self.tiles {
            for y in 0..tf.h {
                let row = (tf.y0 + y) * width + tf.x0;
                for x in 0..tf.w {
                    let p = y * tf.w + x;
                    if tf.valid[p] > 0.0 {
                        sum[row + x] += f64::from(tf.discarded[p]);
                        n[row + x] += 1;
                    }
                }
            }
        }
        sum.iter()
            .zip(&n)
            .map(|(&s, &k)| {
                if k > 0 {
                    (s / f64::from(k)) as f32
                } else {
                    f32::NAN
                }
            })
            .collect()
    }

    /// The tiles and blending weights of this window's tiling.
    pub fn layout(&self) -> BlendLayout {
        BlendLayout::new(self.dims, self.tile, self.tiling)
    }

    /// Frame `t` of the window (`0..frames`) rebuilt into `out`: the tiles
    /// side by side for a plain tiling, their weighted sum otherwise.
    pub fn reconstruct(&self, t: usize, out: &mut [f32]) {
        if self.tiling == Tiling::Plain {
            self.reconstruct_plain(t, out);
        } else {
            self.layout().reconstruct(self, t, out);
        }
    }

    fn reconstruct_plain(&self, t: usize, out: &mut [f32]) {
        let width = self.dims.width;
        for tf in &self.tiles {
            let v = &tf.temporal[t * tf.rank..(t + 1) * tf.rank];
            for y in 0..tf.h {
                let row = (tf.y0 + y) * width + tf.x0;
                for x in 0..tf.w {
                    let p = y * tf.w + x;
                    let wrow = &tf.spatial[p * tf.rank..(p + 1) * tf.rank];
                    let mut s = tf.mean[p];
                    for (a, b) in wrow.iter().zip(v) {
                        s += a * b;
                    }
                    out[row + x] = s;
                }
            }
        }
    }

    /// Frames `t0..t0 + count` of the window rebuilt into `out`, frame
    /// after frame.
    pub fn reconstruct_range(&self, t0: usize, count: usize, out: &mut [f32]) {
        let px = self.dims.pixels();
        let layout = (self.tiling != Tiling::Plain).then(|| self.layout());
        for (i, frame) in out.chunks_exact_mut(px).take(count).enumerate() {
            match &layout {
                Some(l) => l.reconstruct(self, t0 + i, frame),
                None => self.reconstruct_plain(t0 + i, frame),
            }
        }
    }

    pub fn bytes(&self) -> usize {
        self.tiles.iter().map(TileFactors::bytes).sum()
    }

    /// The header of a factor file: `CALAFAC2`, u32 width, height, tile,
    /// frames, tiles, f64 stream index of the first frame, u32 tiling kind
    /// and parameter ([`Tiling::code`]).
    pub fn header_bytes(
        dims: Dims,
        tile: usize,
        tiling: Tiling,
        frames: usize,
        tiles: usize,
        start: u64,
    ) -> Vec<u8> {
        let mut b = Vec::with_capacity(FILE_HEADER);
        b.extend_from_slice(FILE_MAGIC);
        for v in [dims.width, dims.height, tile, frames, tiles] {
            b.extend_from_slice(&(v as u32).to_le_bytes());
        }
        b.extend_from_slice(&(start as f64).to_le_bytes());
        let (kind, param) = tiling.code();
        b.extend_from_slice(&kind.to_le_bytes());
        b.extend_from_slice(&param.to_le_bytes());
        b
    }

    /// The window as a factor file: [`WindowFactors::header_bytes`], then per
    /// tile a u32 byte length and [`TileFactors::to_bytes`].
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut b = WindowFactors::header_bytes(
            self.dims,
            self.tile,
            self.tiling,
            self.frames,
            self.tiles.len(),
            self.start,
        );
        b.reserve(self.bytes() + 52 * self.tiles.len());
        for t in &self.tiles {
            let tb = t.to_bytes();
            b.extend_from_slice(&(tb.len() as u32).to_le_bytes());
            b.extend_from_slice(&tb);
        }
        b
    }

    /// Inverse of [`WindowFactors::to_bytes`], also for v1 files (`CALAFAC1`,
    /// read as plain). `None` for truncated input, tiles that do not fit the
    /// frame or the window's length, an unknown tiling, or tiles that are not
    /// the grid of the tiling the header names (for v1: the plain grid).
    pub fn from_bytes(b: &[u8]) -> Option<WindowFactors> {
        let v2 = match b.get(..8)? {
            m if m == FILE_MAGIC => true,
            m if m == FILE_MAGIC_V1 => false,
            _ => return None,
        };
        let u = |o: usize| -> Option<usize> {
            Some(u32::from_le_bytes(b.get(o..o + 4)?.try_into().ok()?) as usize)
        };
        let (width, height, tile, frames, n) = (u(8)?, u(12)?, u(16)?, u(20)?, u(24)?);
        let start = f64::from_le_bytes(b.get(28..36)?.try_into().ok()?);
        if !(start.is_finite() && start >= 0.0) {
            return None;
        }
        let tiling = if v2 {
            Tiling::from_code(u(36)? as u32, u(40)? as u32)?
        } else {
            Tiling::Plain
        };
        let dims = Dims::new(width, height).ok()?;
        let mut tiles = Vec::with_capacity(n.min(1 << 16));
        let mut at = if v2 { FILE_HEADER } else { FILE_HEADER_V1 };
        for _ in 0..n {
            let len = u(at)?;
            let end = at.checked_add(4)?.checked_add(len)?;
            let t = TileFactors::from_bytes(b.get(at + 4..end)?)?;
            let fits = t.x0.checked_add(t.w)? <= width
                && t.y0.checked_add(t.h)? <= height
                && t.temporal.len() == frames.checked_mul(t.rank)?;
            if !fits {
                return None;
            }
            tiles.push(t);
            at = end;
        }
        if at != b.len() {
            return None;
        }
        let wf = WindowFactors {
            dims,
            start: start as u64,
            frames,
            tile,
            tiling,
            tiles,
            compress_seconds: 0.0,
        };
        // A blended rebuild pairs tiles and weights by index, and a plain
        // one writes the tiles side by side: refuse a file whose tiles are
        // not the grid of its tiling. A v1 file names no tiling and is read
        // as plain, so its tiles must be the plain grid (v1 files with
        // overlapping or offset tiles exist and would overwrite each other).
        // Compare the count first: it costs nothing for a hostile header.
        if tile < 2 || BlendLayout::tile_count(dims, tile, tiling) != wf.tiles.len() {
            return None;
        }
        let same = blend::grid_of(dims, tile, tiling)
            .iter()
            .zip(&wf.tiles)
            .all(|(g, t)| *g == (t.x0, t.y0, t.w, t.h));
        same.then_some(wf)
    }

    /// Mean rank over the tiles.
    pub fn mean_rank(&self) -> f64 {
        let n = self.tiles.len().max(1) as f64;
        self.tiles.iter().map(|t| t.rank as f64).sum::<f64>() / n
    }

    /// Fraction of the mean-removed energy the factors keep.
    pub fn kept_fraction(&self) -> f64 {
        let e: f64 = self.tiles.iter().map(|t| t.energy).sum();
        let k: f64 = self.tiles.iter().map(|t| t.kept_energy).sum();
        k / e.max(1e-300)
    }
}

/// A tile to compress: its index, `(x0, y0, w, h)` and its buffered frames.
/// A tile's index, place, buffer and the rank its previous window kept.
type Job<'a> = (
    usize,
    &'a (usize, usize, usize, usize),
    &'a mut Vec<i16>,
    Option<usize>,
);

/// Buffers frames tile by tile and compresses each full window.
pub struct WindowCompressor {
    dims: Dims,
    cfg: CompressConfig,
    /// `(x0, y0, w, h)` of each tile.
    grid: Vec<(usize, usize, usize, usize)>,
    /// Per tile, `n x P` row-major, quantized.
    buf: Vec<Vec<i16>>,
    /// Per tile, the rank its last window kept (0: none yet).
    ranks: Vec<usize>,
    n: usize,
    start: u64,
    windows: u64,
}

impl WindowCompressor {
    /// Buffers frames for the tiles of `cfg.tiling` on a grid of `cfg.tile` px.
    ///
    /// A `tile` below 2 is raised to 2 (the smallest tile the layouts cut,
    /// and the smallest a factor file accepts).
    pub fn new(dims: Dims, cfg: CompressConfig) -> WindowCompressor {
        let cfg = CompressConfig {
            tile: cfg.tile.max(2),
            ..cfg
        };
        let grid = blend::grid_of(dims, cfg.tile, cfg.tiling);
        let buf = grid
            .iter()
            .map(|g| Vec::with_capacity(g.2 * g.3 * cfg.window))
            .collect();
        let ranks = vec![0; grid.len()];
        WindowCompressor {
            dims,
            cfg,
            grid,
            buf,
            ranks,
            n: 0,
            start: 0,
            windows: 0,
        }
    }

    /// Frames buffered in the open window.
    pub fn pending(&self) -> usize {
        self.n
    }

    /// Bytes held by the open window.
    pub fn buffer_bytes(&self) -> usize {
        self.buf.iter().map(|b| b.len() * 2).sum()
    }

    /// Add a frame (a non-finite pixel is a missing sample and counts as the
    /// pixel's mean over the window); returns the window's factors when it
    /// is full.
    pub fn push(&mut self, frame: &[f32]) -> Option<WindowFactors> {
        let width = self.dims.width;
        let q = self.cfg.quant;
        for (g, b) in self.grid.iter().zip(&mut self.buf) {
            for y in 0..g.3 {
                let row = (g.1 + y) * width + g.0;
                b.extend(frame[row..row + g.2].iter().map(|&v| quantize(v, q)));
            }
        }
        self.n += 1;
        (self.n >= self.cfg.window).then(|| self.flush()).flatten()
    }

    /// Compress the frames buffered so far (the last, shorter window).
    pub fn flush(&mut self) -> Option<WindowFactors> {
        if self.n == 0 {
            return None;
        }
        let t = self.n;
        let (cfg, windows) = (&self.cfg, self.windows);
        let jobs: Vec<Job> = self
            .grid
            .iter()
            .zip(&mut self.buf)
            .zip(&self.ranks)
            .enumerate()
            .map(|(i, ((g, b), &r))| (i, g, b, (r > 0).then_some(r)))
            .collect();
        let run = |(i, g, b, prev): Job| {
            // No clock on wasm32-unknown-unknown (`Instant::now` panics).
            #[cfg(not(target_arch = "wasm32"))]
            let t0 = std::time::Instant::now();
            let seed = cfg.seed ^ (windows << 20) ^ i as u64;
            let mut tf = compress_tile(b, t, g.2 * g.3, &tile_config(cfg, prev), seed);
            (tf.x0, tf.y0, tf.w, tf.h) = *g;
            b.clear();
            #[cfg(not(target_arch = "wasm32"))]
            let secs = t0.elapsed().as_secs_f64();
            #[cfg(target_arch = "wasm32")]
            let secs = 0.0;
            (i, tf, secs)
        };
        let threads = if cfg!(target_arch = "wasm32") {
            1
        } else {
            cfg.threads.max(1)
        };
        let mut done: Vec<(usize, TileFactors, f64)> = if threads == 1 {
            jobs.into_iter().map(run).collect()
        } else {
            let mut lanes: Vec<Vec<_>> = (0..threads).map(|_| Vec::new()).collect();
            for (k, j) in jobs.into_iter().enumerate() {
                lanes[k % threads].push(j);
            }
            std::thread::scope(|s| {
                let hs: Vec<_> = lanes
                    .into_iter()
                    .map(|lane| s.spawn(|| lane.into_iter().map(run).collect::<Vec<_>>()))
                    .collect();
                hs.into_iter()
                    .flat_map(|h| h.join().expect("tile compression"))
                    .collect()
            })
        };
        done.sort_by_key(|d| d.0);
        for (r, d) in self.ranks.iter_mut().zip(&done) {
            *r = d.1.rank;
        }
        let compress_seconds = done.iter().map(|d| d.2).sum();
        let tiles = done.into_iter().map(|d| d.1).collect();
        let out = WindowFactors {
            dims: self.dims,
            start: self.start,
            frames: t,
            tile: self.cfg.tile,
            tiling: self.cfg.tiling,
            tiles,
            compress_seconds,
        };
        self.start += t as u64;
        self.n = 0;
        self.windows += 1;
        Some(out)
    }
}

/// Quantize `count` frames (frame after frame in `frames`) into tile order:
/// for each tile of `grid` (`(x0, y0, w, h)`, see [`blend::grid_of`]), its `count x P` values, a frame per row,
/// which is what [`compress_tile`] reads. `out` holds `count` times the
/// pixels of all tiles.
pub fn quantize_tiles(
    frames: &[f32],
    count: usize,
    dims: Dims,
    grid: &[(usize, usize, usize, usize)],
    quant: f32,
    out: &mut [i16],
) {
    let (width, px) = (dims.width, dims.pixels());
    let total: usize = grid.iter().map(|g| g.2 * g.3).sum();
    debug_assert_eq!(frames.len(), count * px);
    debug_assert_eq!(out.len(), count * total);
    let mut o = 0;
    for &(x0, y0, w, h) in grid {
        for t in 0..count {
            for y in 0..h {
                let row = t * px + (y0 + y) * width + x0;
                for (d, &v) in out[o..o + w].iter_mut().zip(&frames[row..row + w]) {
                    *d = quantize(v, quant);
                }
                o += w;
            }
        }
    }
}

/// The quantization scale ([`CompressConfig::quant`]) for preprocessed
/// frames of a recording with `bit_depth`-bit samples: `2^(14 − bit_depth)`,
/// so the buffered range `± 32767 / quant` is twice the samples' full scale
/// (to within one grey level; a preprocessed value is a sample less its
/// floor, and the flattening can move it either way) at a power-of-two step:
/// 64 for 8 bits (1/64 grey level, ± 512 grey levels), 1/4 for 16 bits
/// (4 grey levels, ± 131068). Values past the range clip.
pub fn quant_for_bit_depth(bit_depth: u32) -> f32 {
    2f32.powi(14 - bit_depth as i32)
}

/// The quantized value of a missing sample (a non-finite pixel). `quantize`
/// clamps to `±32767`, so no finite value maps to it. The one definition of
/// the marker: Discover's reservoir (`discover::reservoir`) uses it too.
pub const MISSING: i16 = i16::MIN;

/// `round(v * quant)` in `i16`; a non-finite value gives [`MISSING`].
///
/// Rounds half away from zero like `f32::round`, written out with `trunc`:
/// on wasm `round` is a libm call per pixel, `trunc` an instruction the
/// loop over a frame vectorizes with. The missing case is a select, not a
/// branch, for the same reason.
#[inline]
pub fn quantize(v: f32, quant: f32) -> i16 {
    let s = v * quant;
    let t = s.trunc();
    let r = if (s - t).abs() >= 0.5 {
        t + 1.0f32.copysign(s)
    } else {
        t
    };
    let q = r.clamp(-32767.0, 32767.0) as i32 as i16;
    if v.is_finite() {
        q
    } else {
        MISSING
    }
}

// ---------------------------------------------------------------------------
// One tile
// ---------------------------------------------------------------------------

/// Per-pixel statistics of one tile and window from its exact integer sums
/// (see [`stats_from_sums`]).
pub struct TileStats {
    /// Per-pixel mean, in the frames' units.
    pub mean: Vec<f32>,
    /// Per pixel: `Σ (y − mean)²` over its valid samples.
    pub ss: Vec<f64>,
    /// Per pixel: the share of the window's frames in which it was not missing.
    pub valid: Vec<f32>,
    /// `Σ (y − mean)²` over the tile.
    pub energy: f64,
}

/// The statistics of a tile from its per-pixel integer sums (`acc` = Σ v,
/// `sq` = Σ v², `cnt` = valid samples, over `t` frames quantized at `quant`).
fn stats_from_sums(acc: &[i64], sq: &[i64], cnt: &[u32], t: usize, quant: f32) -> TileStats {
    let q = f64::from(quant);
    // A missing sample counts as the mean of the pixel's valid samples,
    // which is 0 after centring; a pixel with no valid sample is all 0.
    // So the stored mean is 0 for a pixel that was never valid in this
    // window, and a factor solve reads that 0 where a frame solve on a
    // replay sees a missing pixel.
    let mean = acc
        .iter()
        .zip(cnt)
        .map(|(&a, &c)| {
            if c > 0 {
                (a as f64 / f64::from(c) / q) as f32
            } else {
                0.0
            }
        })
        .collect();
    let ss: Vec<f64> = acc
        .iter()
        .zip(sq)
        .zip(cnt)
        .map(|((&a, &s), &c)| {
            if c > 0 {
                (s as f64 - (a as f64) * (a as f64) / f64::from(c)).max(0.0) / (q * q)
            } else {
                0.0
            }
        })
        .collect();
    let energy = ss.iter().sum();
    let valid = cnt.iter().map(|&c| c as f32 / t as f32).collect();
    TileStats {
        mean,
        ss,
        valid,
        energy,
    }
}

/// Exact per-pixel integer sums of a window of quantized frames in frame
/// layout (the GPU compressor's side of `TileMatrix::new`).
pub struct WindowStats {
    width: usize,
    height: usize,
    acc: Vec<i64>,
    sq: Vec<i64>,
    cnt: Vec<u32>,
    frames: usize,
}

impl WindowStats {
    pub fn new(width: usize, height: usize) -> WindowStats {
        let n = width * height;
        WindowStats {
            width,
            height,
            acc: vec![0; n],
            sq: vec![0; n],
            cnt: vec![0; n],
            frames: 0,
        }
    }

    /// Add whole frames (`frames.len()` a multiple of the frame's pixels;
    /// a partial frame at the end is ignored).
    pub fn push(&mut self, frames: &[i16]) {
        let n = self.width * self.height;
        for f in frames.chunks_exact(n) {
            for (((a, s), c), &v) in self
                .acc
                .iter_mut()
                .zip(self.sq.iter_mut())
                .zip(self.cnt.iter_mut())
                .zip(f)
            {
                if v != MISSING {
                    let v = i64::from(v);
                    *a += v;
                    *s += v * v;
                    *c += 1;
                }
            }
            self.frames += 1;
        }
    }

    /// Frames added since the last reset.
    pub fn frames(&self) -> usize {
        self.frames
    }

    /// `(width, height)` of the frames.
    pub fn size(&self) -> (usize, usize) {
        (self.width, self.height)
    }

    /// Pixels of a frame.
    pub fn pixels(&self) -> usize {
        self.width * self.height
    }

    /// Per frame pixel, [`stats_from_sums`]'s mean (0 where no valid sample).
    pub fn mean(&self, quant: f32) -> Vec<f32> {
        stats_from_sums(&self.acc, &self.sq, &self.cnt, self.frames, quant).mean
    }

    pub fn reset(&mut self) {
        self.acc.fill(0);
        self.sq.fill(0);
        self.cnt.fill(0);
        self.frames = 0;
    }

    /// The statistics of the tile `(x0, y0, w, h)`, pixels row by row as
    /// [`compress_tile`] reads them.
    pub fn tile(&self, x0: usize, y0: usize, w: usize, h: usize, quant: f32) -> TileStats {
        let mut acc = Vec::with_capacity(w * h);
        let mut sq = Vec::with_capacity(w * h);
        let mut cnt = Vec::with_capacity(w * h);
        for y in y0..y0 + h {
            let r = y * self.width + x0;
            acc.extend_from_slice(&self.acc[r..r + w]);
            sq.extend_from_slice(&self.sq[r..r + w]);
            cnt.extend_from_slice(&self.cnt[r..r + w]);
        }
        stats_from_sums(&acc, &sq, &cnt, self.frames, quant)
    }
}

/// `Y` (`P x T`, mean removed) of one tile, held as `(T, P)` quantized
/// values and used in float32 chunks of [`CHUNK`] frames.
struct TileMatrix<'a> {
    raw: &'a [i16],
    t: usize,
    p: usize,
    inv_quant: f32,
    stats: TileStats,
}

impl<'a> TileMatrix<'a> {
    fn new(raw: &'a [i16], t: usize, p: usize, quant: f32) -> TileMatrix<'a> {
        debug_assert_eq!(raw.len(), t * p);
        // Integer column sums are exact (|v| < 2^15, v² < 2^30).
        let mut acc = vec![0i64; p];
        let mut sq = vec![0i64; p];
        let mut cnt = vec![0u32; p];
        for row in raw.chunks_exact(p) {
            for (((a, s), c), &v) in acc
                .iter_mut()
                .zip(sq.iter_mut())
                .zip(cnt.iter_mut())
                .zip(row)
            {
                if v != MISSING {
                    let v = i64::from(v);
                    *a += v;
                    *s += v * v;
                    *c += 1;
                }
            }
        }
        TileMatrix {
            raw,
            t,
            p,
            inv_quant: 1.0 / quant,
            stats: stats_from_sums(&acc, &sq, &cnt, t, quant),
        }
    }

    /// Frames `c0..c0 + n` as `(n, P)` row-major float32, mean removed.
    fn block(&self, c0: usize, n: usize, buf: &mut Vec<f32>) {
        buf.clear();
        let s = self.inv_quant;
        for row in self.raw[c0 * self.p..(c0 + n) * self.p].chunks_exact(self.p) {
            buf.extend(row.iter().zip(&self.stats.mean).map(|(&v, &m)| {
                if v == MISSING {
                    0.0
                } else {
                    f32::from(v) * s - m
                }
            }));
        }
    }

    /// `Yᵀ Q`: `(T, l)` row-major from `q` `(P, l)` row-major.
    fn t_matmul(&self, q: &[f32], l: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; self.t * l];
        let mut x = Vec::new();
        for c0 in (0..self.t).step_by(CHUNK) {
            let n = CHUNK.min(self.t - c0);
            self.block(c0, n, &mut x);
            let c = &mut out[c0 * l..(c0 + n) * l];
            // SAFETY: `x` is (n, P), `q` is (P, l) and `c` is (n, l), all
            // row-major with the strides given; the buffers do not overlap.
            unsafe {
                matrixmultiply::sgemm(
                    n,
                    self.p,
                    l,
                    1.0,
                    x.as_ptr(),
                    self.p as isize,
                    1,
                    q.as_ptr(),
                    l as isize,
                    1,
                    0.0,
                    c.as_mut_ptr(),
                    l as isize,
                    1,
                );
            }
        }
        out
    }

    /// `Y Z`: `(P, l)` row-major from `z` `(T, l)` row-major.
    fn matmul(&self, z: &[f32], l: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; self.p * l];
        let mut x = Vec::new();
        for c0 in (0..self.t).step_by(CHUNK) {
            let n = CHUNK.min(self.t - c0);
            self.block(c0, n, &mut x);
            let zc = &z[c0 * l..(c0 + n) * l];
            // SAFETY: `xᵀ` is `x` (n, P) with swapped strides, `zc` is
            // (n, l) and `out` is (P, l) row-major; no overlap.
            unsafe {
                matrixmultiply::sgemm(
                    self.p,
                    n,
                    l,
                    1.0,
                    x.as_ptr(),
                    1,
                    self.p as isize,
                    zc.as_ptr(),
                    l as isize,
                    1,
                    1.0,
                    out.as_mut_ptr(),
                    l as isize,
                    1,
                );
            }
        }
        out
    }
}

/// Starting rank of a tile whose previous window kept `prev_rank`
/// components: enough that the last [`ADAPT_MARGIN`] components are noise
/// unless the rank grew by more than [`ADAPT_SLACK`], so the sketch rarely
/// doubles, at about half today's `k0 = 40` for a tile of rank 6-8.
/// `_k0` (the configured start) is the rank of a tile's first window.
pub fn k0_after(prev_rank: usize, _k0: usize) -> usize {
    (prev_rank + ADAPT_MARGIN + ADAPT_SLACK).max(K0_FLOOR)
}

/// The settings of a tile whose previous window kept `prev_rank`
/// components (`None`: its first window, or `cfg.adapt_k0` off).
pub fn tile_config(cfg: &CompressConfig, prev_rank: Option<usize>) -> CompressConfig {
    match prev_rank {
        Some(r) if cfg.adapt_k0 && r > 0 => CompressConfig {
            k0: k0_after(r, cfg.k0),
            ..cfg.clone()
        },
        _ => cfg.clone(),
    }
}

/// The rank cut's threshold for a window of `t` frames.
pub fn rank_threshold(cfg: &CompressConfig, t: usize) -> f64 {
    (cfg.z / (t as f64).sqrt()).max(cfg.rho_min)
}

/// The largest rank of a `p`-pixel tile over `t` frames.
pub fn rank_cap(cfg: &CompressConfig, p: usize, t: usize) -> usize {
    cfg.max_rank
        .min(p.saturating_sub(1))
        .min(t.saturating_sub(1))
        .max(1)
}

/// Which components of `svd` pass the lag-1 cut `thr`.
fn kept(svd: &Svd, t: usize, thr: f64) -> Vec<bool> {
    (0..svd.k)
        .map(|j| lag1_autocorr(&svd.v, t, svd.k, j) > thr)
        .collect()
}

/// `Some(next k)` when one of the last [`ADAPT_MARGIN`] components of `svd`
/// (a sketch of rank `k`) passes the cut and `k` may still grow.
fn grow(svd: &Svd, k: usize, k_cap: usize, thr: f64, t: usize) -> Option<usize> {
    if k >= k_cap {
        return None;
    }
    let keep = kept(svd, t, thr);
    let tail = svd.k.saturating_sub(ADAPT_MARGIN);
    keep[tail..].iter().any(|&b| b).then(|| (2 * k).min(k_cap))
}

/// The kept components of `svd` as a tile (position left at 0), from the
/// statistics of its `t` frames.
fn pack_tile(svd: Svd, stats: TileStats, t: usize, p: usize, thr: f64) -> TileFactors {
    let mut keep = kept(&svd, t, thr);
    if !keep.iter().any(|&b| b) {
        keep[0] = true;
    }
    let cols: Vec<usize> = (0..svd.k).filter(|&j| keep[j]).collect();
    let rank = cols.len();
    let mut spatial = vec![0.0f32; p * rank];
    let mut temporal = vec![0.0f32; t * rank];
    let mut kept_energy = 0.0;
    for (c, &j) in cols.iter().enumerate() {
        kept_energy += svd.s[j] * svd.s[j];
        for i in 0..p {
            spatial[i * rank + c] = (f64::from(svd.u[i * svd.k + j]) * svd.s[j]) as f32;
        }
        for i in 0..t {
            temporal[i * rank + c] = svd.v[i * svd.k + j];
        }
    }
    let discarded = (0..p)
        .map(|i| {
            let kept: f64 = spatial[i * rank..(i + 1) * rank]
                .iter()
                .map(|&w| f64::from(w) * f64::from(w))
                .sum();
            ((stats.ss[i] - kept).max(0.0) / t as f64) as f32
        })
        .collect();
    TileFactors {
        x0: 0,
        y0: 0,
        w: 0,
        h: 0,
        rank,
        spatial,
        temporal,
        mean: stats.mean,
        discarded,
        valid: stats.valid,
        energy: stats.energy,
        kept_energy,
        svd_rank: svd.k,
    }
}

/// Compress one tile: `raw` is `t x p` row-major (a frame per row),
/// quantized with `cfg.quant`. The tile's position is left at 0 for the
/// caller to fill.
pub fn compress_tile(
    raw: &[i16],
    t: usize,
    p: usize,
    cfg: &CompressConfig,
    seed: u64,
) -> TileFactors {
    let y = TileMatrix::new(raw, t, p, cfg.quant);
    let k_cap = rank_cap(cfg, p, t);
    let mut k = cfg.k0.clamp(1, k_cap);
    let mut rng = Normals::new(seed);
    let thr = rank_threshold(cfg, t);
    loop {
        let svd = rsvd(&y, k, cfg.n_iter, &mut rng);
        match grow(&svd, k, k_cap, thr, t) {
            Some(k2) => k = k2,
            None => return pack_tile(svd, y.stats, t, p, thr),
        }
    }
}

/// Lag-1 autocorrelation of column `j` of the `t x k` matrix `v`.
fn lag1_autocorr(v: &[f32], t: usize, k: usize, j: usize) -> f64 {
    let col = |i: usize| f64::from(v[i * k + j]);
    let mu = (0..t).map(col).sum::<f64>() / t as f64;
    let mut num = 0.0;
    let mut den = 0.0;
    for i in 0..t {
        let a = col(i) - mu;
        den += a * a;
        if i > 0 {
            num += a * (col(i - 1) - mu);
        }
    }
    num / den.max(1e-30)
}

// ---------------------------------------------------------------------------
// Randomized SVD
// ---------------------------------------------------------------------------

struct Svd {
    k: usize,
    /// `p x k`.
    u: Vec<f32>,
    s: Vec<f64>,
    /// `t x k`.
    v: Vec<f32>,
}

/// Sketch columns and rank of a rank-`k` randomized SVD of a `p x t` tile.
pub fn sketch_dims(p: usize, t: usize, k: usize) -> (usize, usize) {
    let l = (k + N_OVERSAMPLES).min(p).min(t);
    (l, k.min(l))
}

/// Rank-`k` randomized SVD of `Y` with every product streamed over chunks.
fn rsvd(y: &TileMatrix, k: usize, n_iter: usize, rng: &mut Normals) -> Svd {
    let (p, t) = (y.p, y.t);
    let (l, k) = sketch_dims(p, t, k);
    let omega: Vec<f32> = (0..t * l).map(|_| rng.next()).collect();
    let mut q = qr_q(&y.matmul(&omega, l), p, l);
    for _ in 0..n_iter {
        let z = qr_q(&y.t_matmul(&q, l), t, l);
        q = qr_q(&y.matmul(&z, l), p, l);
    }
    let bt = y.t_matmul(&q, l);
    svd_from_qb(&q, &bt, p, t, l, k, l)
}

/// The rank-`k` SVD from the range basis `q` (`p x l`, row-major, `stride`
/// columns of which the first `l` are read) and `bt = Yᵀ q` (`t x l`, likewise
/// `stride` columns): the tail of [`rsvd`].
fn svd_from_qb(
    q: &[f32],
    bt: &[f32],
    p: usize,
    t: usize,
    l: usize,
    k: usize,
    stride: usize,
) -> Svd {
    debug_assert!(l <= stride && k <= l);
    debug_assert!(q.len() >= p * stride && bt.len() >= t * stride);
    // B = Qᵀ Y (l x t), held as Bᵀ (t x l). B Bᵀ = E Λ Eᵀ gives
    // U = Q E, s = sqrt(Λ), V = Bᵀ E / s.
    let mut g = vec![0.0f64; l * l];
    let mut rowf = vec![0.0f64; l];
    for row in bt.chunks_exact(stride).take(t) {
        for (d, &v) in rowf.iter_mut().zip(&row[..l]) {
            *d = f64::from(v);
        }
        for a in 0..l {
            let ra = rowf[a];
            for (gv, &rb) in g[a * l + a..(a + 1) * l].iter_mut().zip(&rowf[a..]) {
                *gv += ra * rb;
            }
        }
    }
    for a in 0..l {
        for b in 0..a {
            g[a * l + b] = g[b * l + a];
        }
    }
    let (evals, evecs) = sym_eig(&g, l);
    let order: Vec<usize> = (0..l).rev().take(k).collect(); // descending
    let s: Vec<f64> = order.iter().map(|&j| evals[j].max(0.0).sqrt()).collect();
    // The kept eigenvectors as (l, k).
    let mut e2 = vec![0.0f64; l * k];
    for a in 0..l {
        for (i, &j) in order.iter().enumerate() {
            e2[a * k + i] = evecs[a * l + j];
        }
    }
    let project = |row: &[f32], d: &mut [f64]| {
        d.fill(0.0);
        for (&ra, e) in row.iter().zip(e2.chunks_exact(k)) {
            let ra = f64::from(ra);
            for (dv, &ev) in d.iter_mut().zip(e) {
                *dv += ra * ev;
            }
        }
    };
    let mut d = vec![0.0f64; k];
    let mut v = vec![0.0f32; t * k];
    for (br, vr) in bt.chunks_exact(stride).zip(v.chunks_exact_mut(k)) {
        project(&br[..l], &mut d);
        for ((o, &dv), &sv) in vr.iter_mut().zip(&d).zip(&s) {
            *o = if sv > 0.0 { (dv / sv) as f32 } else { 0.0 };
        }
    }
    let mut u = vec![0.0f32; p * k];
    for (qr, ur) in q.chunks_exact(stride).zip(u.chunks_exact_mut(k)) {
        project(&qr[..l], &mut d);
        for (o, &dv) in ur.iter_mut().zip(&d) {
            *o = dv as f32;
        }
    }
    Svd { k, u, s, v }
}

/// Standard normal draws (splitmix64 + Box-Muller).
struct Normals {
    state: u64,
    spare: Option<f32>,
}

impl Normals {
    fn new(seed: u64) -> Normals {
        Normals {
            state: seed ^ 0x5851_f42d_4c95_7f2d,
            spare: None,
        }
    }

    fn uniform(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut x = self.state;
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        x ^= x >> 31;
        ((x >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }

    fn next(&mut self) -> f32 {
        if let Some(v) = self.spare.take() {
            return v;
        }
        let r = (-2.0 * self.uniform().pln()).sqrt();
        let a = std::f64::consts::TAU * self.uniform();
        self.spare = Some((r * a.psin()) as f32);
        (r * a.pcos()) as f32
    }
}

/// Draws `skip .. skip + t * l` of a tile's random stream (`Normals::new(seed)`),
/// `(t, l)` row-major: the `Ω` that [`compress_tile`] uses for a sketch of `l`
/// columns after sketches that took `skip` draws.
pub fn omega_draws(seed: u64, t: usize, skip: usize, l: usize) -> Vec<f32> {
    let mut rng = Normals::new(seed);
    for _ in 0..skip {
        rng.next();
    }
    (0..t * l).map(|_| rng.next()).collect()
}

/// `R⁻¹` of the Cholesky factor of `G[..l, ..l]` (`Rᵀ R = G`; `G` is
/// `stride x stride`, row-major), as `stride x stride` with zeros outside
/// `l x l`: CholeskyQR's step. A non-positive pivot retries with a diagonal
/// shift of `1e-10`, `1e-8`, ... `1e-2` times the trace; `None` if all fail.
/// An all-zero `G` (the sketch of a tile without variance: constant, or
/// never valid in the window) gives an all-zero `R⁻¹`, so its `Q` is 0 and
/// the tile finishes as [`compress_tile`]'s does, with every singular value 0.
pub fn chol_inv_upper(g: &[f32], stride: usize, l: usize) -> Option<Vec<f32>> {
    debug_assert!(l <= stride && g.len() >= stride * stride);
    let tr: f64 = (0..l).map(|i| f64::from(g[i * stride + i])).sum();
    if tr == 0.0 && (0..l).all(|i| g[i * stride..i * stride + l].iter().all(|&v| v == 0.0)) {
        return Some(vec![0.0f32; stride * stride]);
    }
    'shifts: for shift in [0.0, 1e-10, 1e-8, 1e-6, 1e-4, 1e-2] {
        // Upper-triangular R, row by row.
        let mut r = vec![0.0f64; l * l];
        for i in 0..l {
            for j in i..l {
                let mut s = f64::from(g[i * stride + j]) + if i == j { shift * tr } else { 0.0 };
                for k in 0..i {
                    s -= r[k * l + i] * r[k * l + j];
                }
                if i == j {
                    if s <= 0.0 || !s.is_finite() {
                        continue 'shifts;
                    }
                    r[i * l + i] = s.sqrt();
                } else {
                    r[i * l + j] = s / r[i * l + i];
                }
            }
        }
        // R⁻¹ column by column (back substitution of R x = e_j).
        let mut out = vec![0.0f32; stride * stride];
        let mut col = vec![0.0f64; l];
        for j in 0..l {
            for i in (0..=j).rev() {
                let mut s = if i == j { 1.0 } else { 0.0 };
                for k in i + 1..=j {
                    s -= r[i * l + k] * col[k];
                }
                col[i] = s / r[i * l + i];
            }
            for i in 0..=j {
                out[i * stride + j] = col[i] as f32;
            }
        }
        return Some(out);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUANT: f32 = 64.0;

    fn quantized(y: &[f32]) -> Vec<i16> {
        y.iter().map(|&v| quantize(v, QUANT)).collect()
    }

    /// A 16-bit recording's preprocessed values (a 12-bit sensor's events
    /// reach a few thousand grey levels above the floor) clip at 8-bit
    /// quantization (± 512) and round-trip at the 16-bit one; 8-bit
    /// recordings keep 64.
    #[test]
    fn the_quantization_range_follows_the_bit_depth() {
        assert_eq!(quant_for_bit_depth(8), QUANT);
        let q16 = quant_for_bit_depth(16);
        for v in [
            -65535.0f32,
            -1500.0,
            600.0,
            1493.6,
            4095.0,
            65535.0,
            131067.0,
        ] {
            let back = f32::from(quantize(v, q16)) / q16;
            assert!((back - v).abs() <= 0.5 / q16, "{v} -> {back}");
            let clipped = f32::from(quantize(v, QUANT)) / QUANT;
            assert!(
                v.abs() < 512.0 || (clipped - v).abs() > 80.0,
                "{v} -> {clipped}"
            );
        }
        // The full scale of each bit depth, twice over, fits.
        for b in 1..=16 {
            let full = 2.0 * ((1u32 << b) - 1) as f32;
            assert!(32767.0 / quant_for_bit_depth(b) >= full - 2.0, "{b}");
        }
    }

    #[test]
    fn never_and_always_valid_mark_pixels_by_their_valid_frames_in_the_window() {
        let dims = Dims::new(96, 80).unwrap();
        let cfg = CompressConfig {
            window: 50,
            tiling: Tiling::Offset,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(dims, cfg);
        let mut done = None;
        for t in 0..50 {
            let mut fr: Vec<f32> = (0..dims.pixels())
                .map(|p| 20.0 + ((p + t) % 7) as f32)
                .collect();
            fr[5] = f32::NAN; // never valid
            if t < 25 {
                fr[9] = f32::NAN; // valid in the second half
            }
            if let Some(w) = wc.push(&fr) {
                done = Some(w);
            }
        }
        let wf = done.or_else(|| wc.flush()).unwrap();
        let never = wf.never_valid();
        assert!(never[5]);
        assert!(!never[9]);
        assert_eq!(never.iter().filter(|&&n| n).count(), 1);
        let always = wf.always_valid();
        assert!(!always[5]);
        assert!(!always[9]);
        assert_eq!(always.iter().filter(|&&a| !a).count(), 2);
    }

    #[test]
    fn discarded_mean_is_the_residual_variance_of_the_tiles_and_spatial_norms_the_kept_energy() {
        // Rank-1 signal plus noise on an offset tiling. Per pixel, `discarded_mean` is the window
        // mean of the squared residual of each covering tile's own rebuild, averaged over those
        // tiles; a never-valid pixel is NaN. The squared column norms of `spatial` (left factors
        // scaled by the singular values) sum to the tile's kept energy: the factors inspector's
        // spectrum.
        let dims = Dims::new(64, 64).unwrap();
        let cfg = CompressConfig {
            window: 40,
            tiling: Tiling::Offset,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(dims, cfg);
        let mut done = None;
        let mut frames = Vec::new();
        for t in 0..40usize {
            let mut fr: Vec<f32> = (0..dims.pixels())
                .map(|p| {
                    let h = ((p * 2_654_435_761 + t * 40_503) % 1000) as f32 / 1000.0 - 0.5;
                    10.0 + (t as f32 * 0.3).psin() * (p % 13) as f32 + 2.0 * h
                })
                .collect();
            fr[3] = f32::NAN;
            frames.push(fr.clone());
            if let Some(w) = wc.push(&fr) {
                done = Some(w);
            }
        }
        let wf = done.or_else(|| wc.flush()).unwrap();
        let d = wf.discarded_mean();
        assert!(d[3].is_nan());
        let (px, py) = (40usize, 40usize);
        let mut want = 0.0f64;
        let mut covering = 0;
        for tf in &wf.tiles {
            let norms: f64 = (0..tf.rank)
                .map(|j| {
                    (0..tf.pixels())
                        .map(|p| f64::from(tf.spatial[p * tf.rank + j]).powi(2))
                        .sum::<f64>()
                })
                .sum();
            assert!(
                (norms - tf.kept_energy).abs() <= 1e-3 * tf.kept_energy.max(1.0),
                "spatial norms {norms} against kept energy {}",
                tf.kept_energy
            );
            if px < tf.x0 || px >= tf.x0 + tf.w || py < tf.y0 || py >= tf.y0 + tf.h {
                continue;
            }
            let p = (py - tf.y0) * tf.w + (px - tf.x0);
            let mut s = 0.0f64;
            for (t, fr) in frames.iter().enumerate() {
                let mut r = tf.mean[p];
                for j in 0..tf.rank {
                    r += tf.spatial[p * tf.rank + j] * tf.temporal[t * tf.rank + j];
                }
                let e = f64::from(fr[py * 64 + px] - r);
                s += e * e;
            }
            want += s / 40.0;
            covering += 1;
        }
        assert_eq!(covering, 2, "two offset grids cover an inner pixel");
        want /= 2.0;
        let got = f64::from(d[py * 64 + px]);
        assert!(
            (got - want).abs() <= 0.05 * want + 1e-3,
            "discarded {got} against the rebuilt residual {want}"
        );
    }

    #[test]
    fn a_missing_sample_is_marked_and_counts_as_the_pixels_mean() {
        assert_eq!(quantize(f32::NAN, QUANT), MISSING);
        assert_eq!(quantize(f32::INFINITY, QUANT), MISSING);
        assert_eq!(
            quantize(-1.0e9, QUANT),
            -32767,
            "the clamp never gives MISSING"
        );
        // 2 pixels, 6 frames; pixel 1 is missing in frames 1 and 4.
        let y = [
            1.0f32,
            5.0,
            2.0,
            f32::NAN,
            3.0,
            7.0,
            4.0,
            9.0,
            5.0,
            f32::NAN,
            6.0,
            11.0,
        ];
        let raw = quantized(&y);
        let m = TileMatrix::new(&raw, 6, 2, QUANT);
        assert!((m.stats.mean[0] - 3.5).abs() < 1e-6);
        assert!(
            (m.stats.mean[1] - 8.0).abs() < 1e-6,
            "mean over the 4 valid samples"
        );
        assert_eq!(m.stats.valid, vec![1.0, 4.0 / 6.0]);
        // Pixel 0: sum (y - 3.5)^2 = 17.5; pixel 1: 9 + 1 + 1 + 9 = 20.
        assert!((m.stats.ss[0] - 17.5).abs() < 1e-9 && (m.stats.ss[1] - 20.0).abs() < 1e-9);
        assert!((m.stats.energy - 37.5).abs() < 1e-9);
        let mut b = Vec::new();
        m.block(0, 6, &mut b);
        assert_eq!(
            (b[3], b[9]),
            (0.0, 0.0),
            "a missing sample is 0 after centring"
        );
        assert!((b[1] + 3.0).abs() < 1e-6);
    }

    #[test]
    fn a_pixel_missing_in_every_frame_gives_zeros() {
        let (t, p) = (40, 9);
        let mut y = vec![0.0f32; t * p];
        for i in 0..t {
            for j in 0..p {
                y[i * p + j] = 10.0 + (i as f32 / 5.0).psin() * (1.0 + j as f32);
            }
            y[i * p + 4] = f32::NAN;
        }
        let q = quantized(&y);
        let m = TileMatrix::new(&q, t, p, QUANT);
        assert_eq!(m.stats.valid[4], 0.0);
        assert_eq!(m.stats.ss[4], 0.0);
        assert_eq!(m.stats.mean[4], 0.0);
        let tf = compress_tile(&quantized(&y), t, p, &CompressConfig::default(), 3);
        assert_eq!(tf.mean[4], 0.0);
        // The randomized SVD's basis leaves rounding residue (about 1e-22) on a row of zeros.
        assert!(tf.spatial[4 * tf.rank..5 * tf.rank]
            .iter()
            .all(|&v| v.abs() < 1e-6));
        assert!(tf.spatial.iter().chain(&tf.temporal).all(|v| v.is_finite()));
    }

    #[test]
    fn quantize_rounds_like_f32_round() {
        let reference = |v: f32, q: f32| -> i16 {
            if v.is_finite() {
                (v * q).round().clamp(-32767.0, 32767.0) as i16
            } else {
                MISSING
            }
        };
        let mut values = vec![
            0.0,
            -0.0,
            0.5 / QUANT,
            -0.5 / QUANT,
            1.5 / QUANT,
            -2.5 / QUANT,
            0.499_999_97 / QUANT,
            511.99,
            -511.99,
            512.0,
            -600.0,
            1e30,
            -1e30,
            f32::MAX,
            f32::MIN_POSITIVE,
            f32::NAN,
            f32::INFINITY,
            f32::NEG_INFINITY,
        ];
        let mut noise = Normals::new(3);
        values.extend((0..20_000).map(|_| 40.0 * noise.next()));
        // Every half step in range, both signs.
        values.extend((-4000..4000).map(|k| (k as f32 + 0.5) / QUANT));
        for v in values {
            for q in [QUANT, 1.0, 7.3] {
                assert_eq!(quantize(v, q), reference(v, q), "v = {v}, quant = {q}");
            }
        }
    }

    /// `n_cells` Gaussian blobs with calcium-like (AR(1)) traces plus white
    /// noise of standard deviation `noise`: `(noisy, clean)` as `t x p`.
    fn synth(t: usize, side: usize, n_cells: usize, noise: f32) -> (Vec<f32>, Vec<f32>) {
        let p = side * side;
        let mut rng = Normals::new(7);
        let mut clean = vec![10.0f32; t * p];
        for c in 0..n_cells {
            let cy = (rng.uniform() * side as f64) as f32;
            let cx = (rng.uniform() * side as f64) as f32;
            let mut tr = 0.0f32;
            for i in 0..t {
                tr *= 0.9;
                if rng.uniform() < 0.03 {
                    tr += 8.0 + c as f32 * 0.1;
                }
                for y in 0..side {
                    for x in 0..side {
                        let d2 = (y as f32 - cy).powi(2) + (x as f32 - cx).powi(2);
                        clean[i * p + y * side + x] += tr * (-d2 / 18.0).pexp();
                    }
                }
            }
        }
        let noisy = clean.iter().map(|&v| v + noise * rng.next()).collect();
        (noisy, clean)
    }

    #[test]
    fn keeps_the_cells_and_drops_the_noise() {
        let (t, side, n_cells) = (400, 32, 6);
        let (noisy, clean) = synth(t, side, n_cells, 1.0);
        let cfg = CompressConfig {
            window: t,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(Dims::new(side, side).unwrap(), cfg);
        let mut out = None;
        for f in noisy.chunks_exact(side * side) {
            out = wc.push(f).or(out);
        }
        let wf = out.expect("one full window");
        let rank = wf.tiles[0].rank;
        assert!((n_cells..=n_cells + 3).contains(&rank), "rank {rank}");
        // The reconstruction is closer to the clean movie than the noisy one.
        let mut frame = vec![0.0f32; side * side];
        let (mut err_rec, mut err_noisy) = (0.0f64, 0.0f64);
        for i in 0..t {
            wf.reconstruct(i, &mut frame);
            let c = &clean[i * side * side..(i + 1) * side * side];
            let n = &noisy[i * side * side..(i + 1) * side * side];
            for j in 0..c.len() {
                err_rec += f64::from(frame[j] - c[j]).powi(2);
                err_noisy += f64::from(n[j] - c[j]).powi(2);
            }
        }
        assert!(err_rec < 0.1 * err_noisy, "{err_rec} vs {err_noisy}");
        assert!(wf.bytes() * 10 < t * side * side * 4);
    }

    #[test]
    fn a_later_window_sketches_near_the_rank_its_tile_kept() {
        let (t, side, n_cells) = (300, 32, 6);
        let (noisy, _) = synth(2 * t, side, n_cells, 1.0);
        let cfg = CompressConfig {
            window: t,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(Dims::new(side, side).unwrap(), cfg);
        let out: Vec<WindowFactors> = noisy
            .chunks_exact(side * side)
            .filter_map(|f| wc.push(f))
            .collect();
        let (a, b) = (&out[0].tiles[0], &out[1].tiles[0]);
        assert_eq!(a.svd_rank, 40, "the first window starts at k0");
        assert_eq!(b.svd_rank, k0_after(a.rank, 40), "no doubling");
        assert!(b.svd_rank < a.svd_rank);
        assert!(b.rank.abs_diff(a.rank) <= 1, "{} vs {}", b.rank, a.rank);
    }

    /// A tile record in the v1 layout (`CTF1`), as files written before format v2.
    fn v1_record(tf: &TileFactors) -> Vec<u8> {
        let frames = tf.temporal.len().checked_div(tf.rank).unwrap_or(0);
        let mut b = b"CTF1".to_vec();
        for v in [tf.x0, tf.y0, tf.w, tf.h, tf.rank, frames, tf.svd_rank] {
            b.extend_from_slice(&(v as u32).to_le_bytes());
        }
        b.extend_from_slice(&tf.energy.to_le_bytes());
        b.extend_from_slice(&tf.kept_energy.to_le_bytes());
        for a in [&tf.mean, &tf.spatial, &tf.temporal] {
            for v in a.iter() {
                b.extend_from_slice(&v.to_le_bytes());
            }
        }
        b
    }

    #[test]
    fn the_discarded_variance_closes_the_energy() {
        let (t, side) = (300, 24);
        let (noisy, _) = synth(t, side, 4, 1.0);
        let mut tf = compress_tile(
            &quantized(&noisy),
            t,
            side * side,
            &CompressConfig::default(),
            1,
        );
        (tf.w, tf.h) = (side, side);
        assert_eq!(tf.discarded.len(), side * side);
        assert!(tf.discarded.iter().all(|&d| d >= 0.0 && d.is_finite()));
        assert!(tf.valid.iter().all(|&v| v == 1.0));
        let d: f64 = tf.discarded.iter().map(|&v| f64::from(v)).sum::<f64>() * t as f64;
        let rel = (d - (tf.energy - tf.kept_energy)).abs() / (tf.energy - tf.kept_energy);
        assert!(
            rel < 0.02,
            "discarded {d}, energy {} kept {}",
            tf.energy,
            tf.kept_energy
        );
    }

    #[test]
    fn a_tile_record_round_trips_as_v2_and_still_reads_v1() {
        let (t, side) = (120, 10);
        let (noisy, _) = synth(t, side, 2, 0.5);
        let mut tf = compress_tile(
            &quantized(&noisy),
            t,
            side * side,
            &CompressConfig::default(),
            5,
        );
        (tf.x0, tf.y0, tf.w, tf.h) = (3, 7, side, side);
        let bytes = tf.to_bytes();
        assert_eq!(&bytes[..4], b"CTF2");
        let back = TileFactors::from_bytes(&bytes).expect("v2 record");
        assert_eq!(
            (back.x0, back.y0, back.w, back.h, back.rank),
            (3, 7, side, side, tf.rank)
        );
        assert_eq!(back.discarded, tf.discarded);
        assert_eq!(back.valid, tf.valid);
        assert_eq!(back.mean, tf.mean);
        assert_eq!(back.spatial, tf.spatial);
        assert_eq!(back.temporal, tf.temporal);
        let old = TileFactors::from_bytes(&v1_record(&tf)).expect("v1 record");
        assert_eq!(old.spatial, tf.spatial);
        assert_eq!(old.mean, tf.mean);
        assert!(old.discarded.iter().all(|&d| d == 0.0) && old.discarded.len() == side * side);
        assert!(old.valid.iter().all(|&v| v == 1.0) && old.valid.len() == side * side);
        assert!(TileFactors::from_bytes(&bytes[..bytes.len() - 1]).is_none());
        let mut bad = bytes.clone();
        bad[3] = b'9';
        assert!(TileFactors::from_bytes(&bad).is_none());
    }

    #[test]
    fn a_tile_with_a_missing_pixel_keeps_its_valid_share_through_a_record() {
        let (t, side) = (120, 6);
        let (mut noisy, _) = synth(t, side, 2, 0.5);
        for i in (0..t).step_by(3) {
            noisy[i * side * side + 8] = f32::NAN;
        }
        let mut tf = compress_tile(
            &quantized(&noisy),
            t,
            side * side,
            &CompressConfig::default(),
            2,
        );
        (tf.w, tf.h) = (side, side);
        assert!(tf.valid[8] < 1.0, "valid {}", tf.valid[8]);
        let back = TileFactors::from_bytes(&tf.to_bytes()).expect("v2 record");
        assert_eq!(back.valid, tf.valid);
        assert!(back.valid[8] < 1.0);
    }

    #[test]
    fn tile_order_and_bytes_round_trip() {
        // 2 frames of 5 x 3 px in 2 px tiles: quantize_tiles lays out each
        // tile's frames one after the other.
        let dims = Dims::new(5, 3).unwrap();
        let frames: Vec<f32> = (0..30).map(|i| i as f32).collect();
        let mut out = vec![0i16; 30];
        let grid = blend::grid_of(dims, 2, Tiling::Plain);
        quantize_tiles(&frames, 2, dims, &grid, 1.0, &mut out);
        assert_eq!(grid.len(), 6);
        assert_eq!(grid[2], (4, 0, 1, 2));
        // Tile 0 (x 0..2, y 0..2): frame 0 then frame 1.
        assert_eq!(&out[..8], &[0, 1, 5, 6, 15, 16, 20, 21]);
        // Last tile (x 4, y 2): one pixel per frame.
        assert_eq!(&out[28..], &[14, 29]);

        let (t, side) = (120, 12);
        let (noisy, _) = synth(t, side, 3, 0.5);
        let cfg = CompressConfig::default();
        let mut tf = compress_tile(&quantized(&noisy), t, side * side, &cfg, 4);
        (tf.x0, tf.y0, tf.w, tf.h) = (64, 128, side, side);
        let back = TileFactors::from_bytes(&tf.to_bytes()).expect("decodes");
        assert_eq!((back.x0, back.y0, back.w, back.h), (64, 128, side, side));
        assert_eq!((back.rank, back.svd_rank), (tf.rank, tf.svd_rank));
        assert_eq!(back.spatial, tf.spatial);
        assert_eq!(back.temporal, tf.temporal);
        assert_eq!(back.mean, tf.mean);
        assert_eq!(back.energy, tf.energy);
        let bytes = tf.to_bytes();
        assert!(TileFactors::from_bytes(&bytes[..bytes.len() - 1]).is_none());
    }

    #[test]
    fn a_window_file_round_trips_and_rejects_bad_input() {
        let (t, w, h) = (90, 20, 12);
        let dims = Dims::new(w, h).unwrap();
        let mut frames = Vec::new();
        for i in 0..t {
            for p in 0..w * h {
                let (a, b) = (i as f32 / 7.0, p as f32 / 13.0);
                frames.push(30.0 + 6.0 * a.psin() * b.pcos() + 2.0 * (0.4 * a).pcos() * b.psin());
            }
        }
        let cfg = CompressConfig {
            tile: 8,
            window: t,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(dims, cfg);
        let mut wf = None;
        for f in frames.chunks_exact(w * h) {
            wf = wc.push(f).or(wf);
        }
        let mut wf = wf.expect("one window");
        wf.start = 1200;
        let bytes = wf.to_bytes();
        let back = WindowFactors::from_bytes(&bytes).expect("decodes");
        assert_eq!((back.start, back.frames, back.tiles.len()), (1200, t, 6));
        // Rebuilding a range from the decoded window gives the frames back.
        let mut out = vec![0.0f32; 3 * w * h];
        back.reconstruct_range(40, 3, &mut out);
        let want = &frames[40 * w * h..43 * w * h];
        let worst = out
            .iter()
            .zip(want)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0f32, f32::max);
        assert!(worst < 0.1, "worst error {worst}");
        assert!(WindowFactors::from_bytes(&bytes[..bytes.len() - 3]).is_none());
        let mut bad = bytes.clone();
        bad[8..12].copy_from_slice(&10u32.to_le_bytes()); // frame narrower than its tiles
        assert!(WindowFactors::from_bytes(&bad).is_none());
    }

    /// Frame `t` of a slow movie of rank 2 on `dims`.
    fn smooth_frame(dims: Dims, t: usize) -> Vec<f32> {
        let a = t as f32 / 9.0;
        (0..dims.pixels())
            .map(|i| {
                let (x, y) = ((i % dims.width) as f32, (i / dims.width) as f32);
                let b = (x + 2.0 * y) / 11.0;
                20.0 + 9.0 * a.psin() * b.pcos() + 5.0 * (0.7 * a).pcos() * (2.0 * b).psin()
            })
            .collect()
    }

    fn window_of(dims: Dims, tiling: Tiling, frames: usize) -> WindowFactors {
        let cfg = CompressConfig {
            window: frames,
            tiling,
            ..CompressConfig::default()
        };
        let mut wc = WindowCompressor::new(dims, cfg);
        let mut out = None;
        for t in 0..frames {
            out = wc.push(&smooth_frame(dims, t)).or(out);
        }
        out.expect("a full window")
    }

    fn worst_error(wf: &WindowFactors, t: usize) -> f32 {
        let mut got = vec![0.0f32; wf.dims.pixels()];
        wf.reconstruct(t, &mut got);
        got.iter()
            .zip(&smooth_frame(wf.dims, t))
            .map(|(a, b)| (a - b).abs())
            .fold(0.0, f32::max)
    }

    #[test]
    fn a_v2_window_file_keeps_its_tiling_and_rebuilds_blended() {
        // 96 x 70: a thin last tile in y; 40 x 24: a frame smaller than a tile.
        for dims in [Dims::new(96, 70).unwrap(), Dims::new(40, 24).unwrap()] {
            for tiling in [Tiling::Plain, Tiling::Overlap(8), Tiling::Offset] {
                let wf = window_of(dims, tiling, 90);
                assert_eq!((wf.tile, wf.tiling), (64, tiling));
                let bytes = wf.to_bytes();
                assert_eq!(&bytes[..8], b"CALAFAC2");
                let back = WindowFactors::from_bytes(&bytes).expect("v2 file");
                assert_eq!((back.tile, back.tiling), (64, tiling));
                if tiling != Tiling::Plain {
                    // Blended, not the tiles side by side.
                    let (mut a, mut b) = (vec![0.0f32; dims.pixels()], vec![0.0f32; dims.pixels()]);
                    back.reconstruct(45, &mut a);
                    back.layout().reconstruct(&back, 45, &mut b);
                    assert_eq!(a, b, "{dims:?} {tiling:?}");
                }
                assert_eq!(back.tiles.len(), wf.tiles.len());
                assert!(worst_error(&back, 45) < 0.1, "{dims:?} {tiling:?}");
                let px = dims.pixels();
                let mut range = vec![0.0f32; 2 * px];
                back.reconstruct_range(44, 2, &mut range);
                let mut one = vec![0.0f32; px];
                back.reconstruct(45, &mut one);
                assert_eq!(&range[px..], &one[..]);
            }
        }
    }

    /// A window as a v1 file (`CALAFAC1`, no tiling in the header).
    fn v1_file(wf: &WindowFactors) -> Vec<u8> {
        let mut v1 = b"CALAFAC1".to_vec();
        for v in [
            wf.dims.width,
            wf.dims.height,
            wf.tile,
            wf.frames,
            wf.tiles.len(),
        ] {
            v1.extend_from_slice(&(v as u32).to_le_bytes());
        }
        v1.extend_from_slice(&(wf.start as f64).to_le_bytes());
        for t in &wf.tiles {
            let rec = v1_record(t);
            v1.extend_from_slice(&(rec.len() as u32).to_le_bytes());
            v1.extend_from_slice(&rec);
        }
        v1
    }

    #[test]
    fn a_v1_file_whose_tiles_are_not_the_plain_grid_is_refused() {
        // Overlap 8 on 96 x 70 cuts as many tiles as the plain grid (2 x 2),
        // but the second starts at x = 56, inside the first: read as plain,
        // the tiles would overwrite each other.
        let dims = Dims::new(96, 70).unwrap();
        let wf = window_of(dims, Tiling::Overlap(8), 90);
        assert_eq!(
            wf.tiles.len(),
            BlendLayout::tile_count(dims, 64, Tiling::Plain)
        );
        let (a, b) = (&wf.tiles[0], &wf.tiles[1]);
        assert!(b.x0 < a.x0 + a.w, "the second tile overlaps the first");
        assert!(WindowFactors::from_bytes(&v1_file(&wf)).is_none());
        // The offset grids: more tiles than the plain grid.
        let wf = window_of(dims, Tiling::Offset, 90);
        assert!(WindowFactors::from_bytes(&v1_file(&wf)).is_none());
        // A v1 file on the plain grid reads.
        let wf = window_of(dims, Tiling::Plain, 90);
        assert!(WindowFactors::from_bytes(&v1_file(&wf)).is_some());
    }

    /// Frame `t` of one tile at frame pixel `(x, y)`.
    fn tile_value(tf: &TileFactors, t: usize, x: usize, y: usize) -> f32 {
        let p = (y - tf.y0) * tf.w + (x - tf.x0);
        let v = &tf.temporal[t * tf.rank..(t + 1) * tf.rank];
        let w = &tf.spatial[p * tf.rank..(p + 1) * tf.rank];
        tf.mean[p] + w.iter().zip(v).map(|(a, b)| a * b).sum::<f32>()
    }

    #[test]
    fn where_the_offset_grids_disagree_the_rebuild_is_their_weighted_mean() {
        let dims = Dims::new(96, 70).unwrap();
        let mut wf = window_of(dims, Tiling::Offset, 90);
        // The second grid (cut at 32, 96) comes after the first grid's tiles.
        let first = BlendLayout::tile_count(dims, 64, Tiling::Plain);
        for tf in &mut wf.tiles[first..] {
            for m in &mut tf.mean {
                *m += 10.0;
            }
        }
        // Pixel (40, 10): in the first grid's tile (0, 0, 64, 64) and the
        // second grid's tile (32, 0, 64, 32), and in no other.
        let (x, y, t) = (40usize, 10usize, 45usize);
        let covers = |tf: &TileFactors| {
            (tf.x0..tf.x0 + tf.w).contains(&x) && (tf.y0..tf.y0 + tf.h).contains(&y)
        };
        let i1 = wf.tiles[..first].iter().position(covers).unwrap();
        let i2 = first + wf.tiles[first..].iter().position(covers).unwrap();
        assert_eq!(wf.tiles.iter().filter(|tf| covers(tf)).count(), 2);
        assert_eq!(
            (
                wf.tiles[i1].x0,
                wf.tiles[i1].y0,
                wf.tiles[i2].x0,
                wf.tiles[i2].y0
            ),
            (0, 0, 32, 0)
        );
        let (s1, s2) = (
            tile_value(&wf.tiles[i1], t, x, y),
            tile_value(&wf.tiles[i2], t, x, y),
        );
        assert!(
            (s2 - s1 - 10.0).abs() < 0.5,
            "the grids disagree: {s1} {s2}"
        );
        // Triangular weights over 32 px towards the inner edges: tile 1 at
        // x 40 of 64 (high side ramp), y 10 of 64 (beyond the ramp); tile 2
        // at x 8 of 64 (low side ramp), y 10 of 32 (high side ramp).
        let w1 = (64.0f32 - 40.5) / 32.0;
        let w2 = (8.5f32 / 32.0) * ((32.0 - 10.5) / 32.0);
        let (n1, n2) = (w1 / (w1 + w2), w2 / (w1 + w2));
        let lay = wf.layout();
        let at = |i: usize| {
            let g = lay.grid()[i];
            lay.weights()[i][(y - g.1) * g.2 + (x - g.0)]
        };
        assert!((at(i1) - n1).abs() < 1e-6 && (at(i2) - n2).abs() < 1e-6);
        let mut out = vec![0.0f32; dims.pixels()];
        wf.reconstruct(t, &mut out);
        let want = n1 * s1 + n2 * s2;
        let got = out[y * dims.width + x];
        assert!((got - want).abs() < 1e-3, "{got} vs {want}");
        assert!(
            (got - s1).abs() > 1.0 && (got - s2).abs() > 1.0,
            "a blend, not one tile"
        );
    }

    #[test]
    fn a_v1_window_file_still_reads_as_plain() {
        let dims = Dims::new(96, 70).unwrap();
        let wf = window_of(dims, Tiling::Plain, 90);
        let v1 = v1_file(&wf);
        let old = WindowFactors::from_bytes(&v1).expect("v1 file");
        assert_eq!((old.tile, old.tiling), (64, Tiling::Plain));
        let (mut a, mut b) = (vec![0.0f32; dims.pixels()], vec![0.0f32; dims.pixels()]);
        old.reconstruct(10, &mut a);
        wf.reconstruct(10, &mut b);
        assert_eq!(a, b);
    }

    #[test]
    fn a_file_whose_tiles_do_not_match_its_tiling_is_refused() {
        let dims = Dims::new(96, 70).unwrap();
        let wf = window_of(dims, Tiling::Plain, 90);
        let mut bytes = wf.to_bytes();
        // Header: kind at 36, parameter at 40. Claim the offset grids.
        bytes[36..40].copy_from_slice(&2u32.to_le_bytes());
        assert!(WindowFactors::from_bytes(&bytes).is_none());
        bytes[36..40].copy_from_slice(&9u32.to_le_bytes());
        assert!(
            WindowFactors::from_bytes(&bytes).is_none(),
            "unknown tiling kind"
        );
    }

    #[test]
    fn a_hostile_header_is_refused_before_any_weights_are_built() {
        // 4096 x 4096, tile 2, offset, no tiles: the weights of that layout
        // would take hundreds of MB.
        let dims = Dims::new(4096, 4096).unwrap();
        for tiling in [Tiling::Offset, Tiling::Overlap(1), Tiling::Plain] {
            let bytes = WindowFactors::header_bytes(dims, 2, tiling, 10, 0, 0);
            assert_eq!(bytes.len(), 44);
            assert!(WindowFactors::from_bytes(&bytes).is_none(), "{tiling:?}");
        }
    }

    #[test]
    fn a_compressor_with_a_tile_below_2_writes_a_readable_file() {
        let dims = Dims::new(9, 5).unwrap();
        for tile in [0, 1] {
            let cfg = CompressConfig {
                tile,
                window: 30,
                ..CompressConfig::default()
            };
            let mut wc = WindowCompressor::new(dims, cfg);
            let mut out = None;
            for t in 0..30 {
                out = wc.push(&smooth_frame(dims, t)).or(out);
            }
            let wf = out.expect("a full window");
            assert_eq!(wf.tile, 2);
            let back = WindowFactors::from_bytes(&wf.to_bytes()).expect("readable");
            assert_eq!(back.tiles.len(), wf.tiles.len());
        }
    }

    #[test]
    fn quantize_tiles_follows_the_grid_it_is_given() {
        let dims = Dims::new(40, 24).unwrap();
        let layout = blend::BlendLayout::new(dims, 16, Tiling::Offset);
        let grid = layout.grid();
        let total: usize = grid.iter().map(|g| g.2 * g.3).sum();
        assert!(
            total > dims.pixels(),
            "the offset grids cover every pixel twice or more"
        );
        let frames: Vec<f32> = (0..2 * dims.pixels()).map(|i| i as f32 / 8.0).collect();
        let mut out = vec![0i16; 2 * total];
        quantize_tiles(&frames, 2, dims, grid, QUANT, &mut out);
        // Second tile, second frame, its first pixel.
        let (x0, y0, w, h) = grid[1];
        let at = 2 * grid[0].2 * grid[0].3 + w * h;
        let want = quantize(frames[dims.pixels() + y0 * dims.width + x0], QUANT);
        assert_eq!(out[at], want);
    }

    #[test]
    fn white_noise_keeps_one_component() {
        let (t, side) = (300, 16);
        let mut rng = Normals::new(3);
        let y: Vec<f32> = (0..t * side * side).map(|_| rng.next()).collect();
        let cfg = CompressConfig::default();
        let tf = compress_tile(&quantized(&y), t, side * side, &cfg, 1);
        assert_eq!(tf.rank, 1);
    }

    #[test]
    fn an_exactly_low_rank_tile_is_recovered() {
        // Rank 3 with smooth time courses: the factors reproduce it to the
        // quantization step, and the energy bookkeeping agrees.
        let (t, p) = (700, 400); // more than one CHUNK
        let mut y = vec![0.0f32; t * p];
        for i in 0..t {
            for j in 0..p {
                let (a, b) = (i as f32 / 40.0, j as f32 / 30.0);
                y[i * p + j] = 20.0
                    + 9.0 * a.psin() * b.pcos()
                    + 5.0 * (0.7 * a).pcos() * (2.0 * b).psin()
                    + 3.0 * (1.9 * a).psin() * (3.0 * b).pcos();
            }
        }
        let tf = compress_tile(&quantized(&y), t, p, &CompressConfig::default(), 5);
        assert!((3..=5).contains(&tf.rank), "rank {}", tf.rank);
        let mut worst = 0.0f32;
        for i in (0..t).step_by(37) {
            let v = &tf.temporal[i * tf.rank..(i + 1) * tf.rank];
            for j in (0..p).step_by(11) {
                let w = &tf.spatial[j * tf.rank..(j + 1) * tf.rank];
                let rec = tf.mean[j] + w.iter().zip(v).map(|(x, y)| x * y).sum::<f32>();
                worst = worst.max((rec - y[i * p + j]).abs());
            }
        }
        assert!(worst < 2.0 / QUANT, "worst error {worst}");
        assert!((tf.kept_energy / tf.energy - 1.0).abs() < 1e-3);
    }

    #[test]
    fn projections_match_the_frames() {
        // ãᵀ y from the factors equals ãᵀ of the reconstructed frame.
        let (t, side) = (200, 24);
        let (noisy, _) = synth(t, side, 4, 0.5);
        let p = side * side;
        let tf = compress_tile(&quantized(&noisy), t, p, &CompressConfig::default(), 2);
        let a: Vec<f32> = (0..p).map(|i| ((i % 7) as f32) / 7.0).collect();
        let aw: Vec<f32> = (0..tf.rank)
            .map(|c| (0..p).map(|i| a[i] * tf.spatial[i * tf.rank + c]).sum())
            .collect();
        let am: f32 = a.iter().zip(&tf.mean).map(|(x, m)| x * m).sum();
        for i in [0, 57, 199] {
            let v = &tf.temporal[i * tf.rank..(i + 1) * tf.rank];
            let fast: f32 = am + aw.iter().zip(v).map(|(x, y)| x * y).sum::<f32>();
            let mut slow = 0.0f32;
            for (j, &aj) in a.iter().enumerate() {
                let w = &tf.spatial[j * tf.rank..(j + 1) * tf.rank];
                let rec = tf.mean[j] + w.iter().zip(v).map(|(x, y)| x * y).sum::<f32>();
                slow += aj * rec;
            }
            assert!(
                (fast - slow).abs() < 1e-2 * slow.abs().max(1.0),
                "{fast} {slow}"
            );
        }
    }

    #[test]
    fn a_second_power_iteration_captures_at_least_as_much_energy() {
        let (t, side) = (300, 24);
        let (noisy, _) = synth(t, side, 6, 3.0);
        let raw = quantized(&noisy);
        let y = TileMatrix::new(&raw, t, side * side, QUANT);
        let captured = |n_iter: usize| -> f64 {
            let svd = rsvd(&y, 20, n_iter, &mut Normals::new(11));
            svd.s.iter().map(|s| s * s).sum()
        };
        let (one, two) = (captured(1), captured(2));
        assert!(two >= one * 0.999, "one iteration {one}, two {two}");
        assert_eq!(CompressConfig::default().n_iter, 2);
    }

    #[test]
    fn a_one_pixel_edge_tile_round_trips_natively() {
        // 33 = 2 * 16 + 1: both frame edges end in a 1 px strip, whose corner
        // is a 1 x 1 tile.
        let dims = Dims::new(33, 33).unwrap();
        for tiling in [Tiling::Plain, Tiling::Offset] {
            let cfg = CompressConfig {
                tile: 16,
                window: 6,
                k0: 2,
                tiling,
                ..CompressConfig::default()
            };
            let mut wc = WindowCompressor::new(dims, cfg);
            let mut win = None;
            for t in 0..6 {
                let frame: Vec<f32> = (0..dims.pixels())
                    .map(|i| 10.0 + (i % 7) as f32 + t as f32 * 0.5 * ((i % 3) as f32))
                    .collect();
                win = wc.push(&frame);
            }
            let w = win.expect("a full window");
            assert!(w.tiles.iter().any(|t| t.w * t.h == 1), "{tiling:?}");
            let back = WindowFactors::from_bytes(&w.to_bytes()).expect("reads back");
            assert_eq!(back.tiles.len(), w.tiles.len());
            assert_eq!(back.tiling, tiling);
        }
    }
}
