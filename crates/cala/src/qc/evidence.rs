//! Evidence recorder: per-frame partial coordinates of the library's cells,
//! of fixed placebo columns and of the low-order misfit modes, for offline
//! screens of a sequential decision rule.
//!
//! An evaluation tool (`examples/qc_eval.rs --evidence-dump DIR` drives it;
//! `tools/cala-eval/evidence_screens.py` reads its file); the fast and slow
//! loops do not use it.
//!
//! # Model
//!
//! The frame `y` is the preprocessed frame the fast loop solves (flattened,
//! registered). A cell's column `h` is its filtered column as the fast loop
//! has it ([`Library::add_columns`]: the support, and the negative moat of
//! the flattening's low-pass around it), so a level that is smooth over the
//! moat cancels from its coordinate. The weight of pixel `p` is
//! `w_p = 1 / σ_p²` from the library's noise map. With `H` the columns of a
//! set `S` and `W = diag(w)`:
//!
//! ```text
//! b_S = Hᵀ W y,   G_S = Hᵀ W H,   u_S = G_S⁻¹ b_S,   Cov(u_S) = G_S⁻¹
//! ```
//!
//! `u_S` is the unconstrained (signed) least-squares coordinate of every column
//! of `S` with the others re-solved: the partial coordinate. Its covariance is
//! `G_S⁻¹` for white noise of variance `σ_p²`; the real null departs from that
//! by a factor the screens measure at the placebos. No background term enters
//! beyond the high-pass ("None").
//!
//! Per cell `i` the recorder writes, on every frame:
//!
//! - `u`: the partial coordinate in the cell's overlap group (cells linked by
//!   shared column pixels); pair covariances come from the same `G⁻¹`;
//! - `u_loc`, `u_bg`: the partial coordinate in the local set `L_i` (cells
//!   whose column meets the background column), without and with one extra
//!   background column, a Gaussian of σ `σ_b` centred on the cell after the
//!   flattening's high-pass. Since `u_loc` is efficient without the
//!   background column, `u_loc − u_bg` is independent of `u_loc` with
//!   variance `v_bg − v_loc` when the background column carries no light;
//! - `m1..m3`: the whitened projection of the residual `y − H_C u_C` (`C`:
//!   the cells whose columns meet the cell's support) on three modes of the
//!   footprint on its support, `∂x h`, `∂y h` and `(x − x_c) ∂x h + (y − y_c)
//!   ∂y h` less its mean (shift and size misfit), each with unit variance and
//!   no correlation under white noise.
//!
//! Placebos: a fixed grid of Gaussian columns (σ `d / 4` on a core of radius
//! `0.6 d`, `d` the cell diameter; high-passed like the data) every
//! `spacing · d` px whose core lies inside the FOV of the first library. Each
//! gets its partial coordinate given the cells whose columns meet it. They do
//! not move, so their coordinates have an autocorrelation; which of them are
//! cell-free is decided offline. The high-passed background and placebo
//! columns reach `2 σ_f` beyond their core (the moat's reach).
//!
//! A coordinate is NaN on a frame where a core pixel (support, placebo or
//! background core) of a column it depends on is NaN (outside the valid
//! region after registration); NaN pixels outside the cores are skipped.
//!
//! # File (`evidence.bin`, little-endian)
//!
//! ```text
//! header  b"CALAEV01", width u32, height u32, cell_diameter f32,
//!         flatten_sigma f32, bump_sigma f32, bump_reach f32 (in bump σ),
//!         placebo_sigma f32, placebo_radius f32, P u32, P × (cy f32, cx f32)
//! b'V'    library version: version u64, frame u64, K u32, ids K × u32,
//!         v K × f32, v_loc K × f32, v_bg K × f32,
//!         n u32, n × (slot_i u32, slot_j u32, cov f32)  (pairs sharing
//!         support pixels; cov is their entry of the group's G⁻¹),
//!         placebo v P × f32
//! b'F'    frame u64, then K × [u, u_loc, u_bg, m1, m2, m3] f32 (slot order of
//!         the latest V), then P × f32 placebo u
//! b'B' / b'D' / b'E'
//!         footprint of a cell at its first library (B), at its last library
//!         before it left (D), or at the end (E): frame u64, id u32,
//!         cy f32, cx f32, n u32, n × pixel u32, n × unfiltered value f32
//! ```
//!
//! The header's other lengths and σ values are px.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::Arc;

use calab_numerics::linalg::{chol_solve, cholesky};

use crate::preprocess::Dims;
use crate::trace::Library;

/// What the recorder builds its columns from.
#[derive(Debug, Clone, Copy)]
pub struct EvidenceConfig {
    /// Cell diameter `d`, px: the placebo scale and spacing unit.
    pub cell_diameter_px: f32,
    /// σ of the flattening low-pass, px: the high-pass applied to the
    /// background and placebo columns (as the data had it).
    pub flatten_sigma_px: f32,
    /// σ of the background column, in cell diameters.
    pub bump_sigma_cells: f32,
    /// Radius of the background column and of the local set, in its σ.
    pub bump_reach_sigmas: f32,
    /// Placebo grid spacing, in cell diameters.
    pub placebo_spacing_cells: f32,
}

impl EvidenceConfig {
    /// The screens' declared geometry for a cell diameter and flattening σ.
    pub fn new(cell_diameter_px: f32, flatten_sigma_px: f32) -> EvidenceConfig {
        EvidenceConfig {
            cell_diameter_px,
            flatten_sigma_px,
            bump_sigma_cells: 1.0,
            bump_reach_sigmas: 3.0,
            placebo_spacing_cells: 1.5,
        }
    }
}

/// A column on sorted pixels: `val` is `h`, `wv` is `h · w`, `core` marks
/// the pixels whose loss makes the column's projection undefined; `bbox` is
/// `(y0, y1, x0, x1)`, end-exclusive.
#[derive(Default, Clone)]
struct Col {
    pix: Vec<u32>,
    val: Vec<f64>,
    wv: Vec<f64>,
    core: Vec<bool>,
    bbox: (usize, usize, usize, usize),
}

impl Col {
    /// `hᵀ W y` over the finite pixels; NaN when a weighted core pixel of `y`
    /// is not finite.
    fn project(&self, y: &[f32]) -> f64 {
        let mut s = 0.0f64;
        for ((&p, &wv), &core) in self.pix.iter().zip(&self.wv).zip(&self.core) {
            let v = y[p as usize];
            if !v.is_finite() {
                if core && wv != 0.0 {
                    return f64::NAN;
                }
                continue;
            }
            s += wv * f64::from(v);
        }
        s
    }

    fn meets(&self, o: &Col) -> bool {
        let (a, b) = (self.bbox, o.bbox);
        a.0 < b.1 && b.0 < a.1 && a.2 < b.3 && b.2 < a.3
    }
}

/// Dense scratch holding one column's `h · w` for dot products.
struct Scratch {
    dense: Vec<f64>,
    touched: Vec<u32>,
}

impl Scratch {
    fn load(&mut self, c: &Col) {
        for &p in &self.touched {
            self.dense[p as usize] = 0.0;
        }
        self.touched.clear();
        for (&p, &wv) in c.pix.iter().zip(&c.wv) {
            self.dense[p as usize] = wv;
            self.touched.push(p);
        }
    }

    /// `aᵀ W c` for the loaded `a`.
    fn dot(&self, c: &Col) -> f64 {
        c.pix
            .iter()
            .zip(&c.val)
            .map(|(&p, &v)| self.dense[p as usize] * v)
            .sum()
    }
}

/// Symmetric positive matrix inverse through the shared Cholesky (small ridge).
fn inverse(a: &[f64], n: usize) -> Vec<f64> {
    let l = cholesky(a, n);
    let mut inv = vec![0.0f64; n * n];
    let mut e = vec![0.0f64; n];
    for j in 0..n {
        e.iter_mut().for_each(|x| *x = 0.0);
        e[j] = 1.0;
        chol_solve(&l, n, &mut e);
        for i in 0..n {
            inv[i * n + j] = e[i];
        }
    }
    inv
}

/// Coefficients `r` with `u_target = r · b` over the given columns, and the
/// variance `(G⁻¹)_tt`, for the system of `cols` (target at `t`).
fn row_of_inverse(g: &[f64], n: usize, t: usize) -> (Vec<f64>, f64) {
    let l = cholesky(g, n);
    let mut e = vec![0.0f64; n];
    e[t] = 1.0;
    chol_solve(&l, n, &mut e);
    let v = e[t];
    (e, v)
}

struct Group {
    slots: Vec<usize>,
    inv: Vec<f64>,
}

/// A coordinate as `Σ coef · b` over cell slots, plus `extra · b_extra`.
struct Linear {
    slots: Vec<usize>,
    coef: Vec<f64>,
    extra: f64,
    var: f64,
}

/// The whitened misfit projection of one cell: `g = b_M − A b_C`,
/// `m = Linv g`.
struct Misfit {
    slots: Vec<usize>,
    a: Vec<[f64; 3]>,
    linv: [[f64; 3]; 3],
}

/// Everything derived from one library version.
struct Version {
    version: u64,
    cells: Vec<Col>,
    bumps: Vec<Col>,
    modes: Vec<[Col; 3]>,
    groups: Vec<Group>,
    group_of: Vec<(usize, usize)>,
    loc: Vec<Linear>,
    bg: Vec<Linear>,
    misfit: Vec<Misfit>,
    placebo: Vec<Linear>,
}

/// Writes `evidence.bin` (module doc) from the frames and libraries it is fed.
pub struct EvidenceRecorder {
    dims: Dims,
    cfg: EvidenceConfig,
    out: BufWriter<File>,
    /// Placebo pixels and high-passed values; `placebos` are these under the
    /// current weights.
    placebo_shape: Vec<Shape>,
    placebos: Vec<Col>,
    bump: Vec<(i32, i32, f64, bool)>,
    weight: Vec<f64>,
    noise_len: usize,
    scratch: Scratch,
    state: Option<Version>,
    lib: Option<Arc<Library>>,
    b: Vec<f64>,
}

/// `exp(−r²/2σ²) − s²/(s² + σ_f²) · exp(−r²/2(s² + σ_f²))`: a unit Gaussian
/// after the flattening's high-pass (frame minus its σ_f Gaussian blur).
fn high_passed_gauss(r2: f64, s: f64, sf: f64) -> f64 {
    let s2 = s * s;
    let t2 = s2 + sf * sf;
    (-r2 / (2.0 * s2)).exp() - s2 / t2 * (-r2 / (2.0 * t2)).exp()
}

/// Pixels, values and core flags of a column before weighting.
#[derive(Default)]
struct Shape {
    pix: Vec<u32>,
    val: Vec<f32>,
    core: Vec<bool>,
}

/// Offsets `(dy, dx)`, values and core flags of a high-passed Gaussian of σ
/// `s`: its core out to `r`, and the high-pass wing `wing` beyond.
fn template(s: f64, r: f64, wing: f64, sf: f64) -> Vec<(i32, i32, f64, bool)> {
    let reach = r + wing;
    let ri = reach.ceil() as i32;
    let mut out = Vec::new();
    for dy in -ri..=ri {
        for dx in -ri..=ri {
            let r2 = f64::from(dy * dy + dx * dx);
            if r2 <= reach * reach {
                out.push((dy, dx, high_passed_gauss(r2, s, sf), r2 <= r * r));
            }
        }
    }
    out
}

fn put_u32(out: &mut impl Write, v: u32) -> std::io::Result<()> {
    out.write_all(&v.to_le_bytes())
}

fn put_f32(out: &mut impl Write, v: f64) -> std::io::Result<()> {
    out.write_all(&(v as f32).to_le_bytes())
}

impl EvidenceRecorder {
    /// Open `dir/evidence.bin` and lay out the placebo grid inside `lib`'s
    /// FOV. `lib` fixes the frame size; its noise map is read again at every
    /// version.
    pub fn new(dir: &Path, cfg: EvidenceConfig, lib: &Library) -> std::io::Result<Self> {
        let dims = lib.dims();
        let (w, h) = (dims.width, dims.height);
        let fov = lib.fov_mask();
        let inside = |y: i64, x: i64| {
            y >= 0
                && x >= 0
                && (y as usize) < h
                && (x as usize) < w
                && fov.get(y as usize * w + x as usize).is_none_or(|&m| m != 0)
        };
        let d = f64::from(cfg.cell_diameter_px.max(1.0));
        let sf = f64::from(cfg.flatten_sigma_px.max(0.0));
        let (ps, pr) = (d / 4.0, 0.6 * d);
        let step = (f64::from(cfg.placebo_spacing_cells) * d).max(1.0);
        let placebo_template = template(ps, pr, 2.0 * sf, sf);
        let mut placebo_shape = Vec::new();
        let mut centres = Vec::new();
        let mut cy = step / 2.0;
        while cy < h as f64 {
            let mut cx = step / 2.0;
            while cx < w as f64 {
                let (iy, ix) = (cy.round() as i64, cx.round() as i64);
                let mut shape = Shape::default();
                let mut ok = true;
                for &(dy, dx, v, core) in &placebo_template {
                    let (y, x) = (iy + i64::from(dy), ix + i64::from(dx));
                    if !inside(y, x) {
                        if core {
                            ok = false;
                            break;
                        }
                        continue;
                    }
                    shape.pix.push((y as usize * w + x as usize) as u32);
                    shape.val.push(v as f32);
                    shape.core.push(core);
                }
                if ok && shape.core.iter().any(|&c| c) {
                    centres.push((iy as f32, ix as f32));
                    placebo_shape.push(shape);
                }
                cx += step;
            }
            cy += step;
        }
        let bs = f64::from(cfg.bump_sigma_cells) * d;
        let br = f64::from(cfg.bump_reach_sigmas) * bs;
        let bump = template(bs, br, 2.0 * sf, sf);
        let mut out = BufWriter::new(File::create(dir.join("evidence.bin"))?);
        out.write_all(b"CALAEV01")?;
        put_u32(&mut out, w as u32)?;
        put_u32(&mut out, h as u32)?;
        for v in [d, sf, bs, f64::from(cfg.bump_reach_sigmas), ps, pr] {
            put_f32(&mut out, v)?;
        }
        put_u32(&mut out, placebo_shape.len() as u32)?;
        for &(y, x) in &centres {
            out.write_all(&y.to_le_bytes())?;
            out.write_all(&x.to_le_bytes())?;
        }
        Ok(EvidenceRecorder {
            dims,
            cfg,
            out,
            placebo_shape,
            placebos: Vec::new(),
            bump,
            weight: Vec::new(),
            noise_len: usize::MAX,
            scratch: Scratch {
                dense: vec![0.0; dims.pixels()],
                touched: Vec::new(),
            },
            state: None,
            lib: None,
            b: Vec::new(),
        })
    }

    /// Record frame `frame` (the preprocessed frame `y`) under `lib`, the
    /// library the fast loop solved it with.
    pub fn frame(&mut self, frame: u64, y: &[f32], lib: &Arc<Library>) -> std::io::Result<()> {
        if self
            .state
            .as_ref()
            .is_none_or(|s| s.version != lib.version())
        {
            self.footprint_changes(frame, lib)?;
            self.rebuild(frame, lib)?;
            self.lib = Some(lib.clone());
        }
        let st = self.state.as_ref().expect("built above");
        let k = st.cells.len();
        // b: cells, then bumps, then 3 modes per cell, then placebos.
        self.b.clear();
        self.b.extend(st.cells.iter().map(|c| c.project(y)));
        self.b.extend(st.bumps.iter().map(|c| c.project(y)));
        for m in &st.modes {
            self.b.extend(m.iter().map(|c| c.project(y)));
        }
        let b = &self.b;
        let mut u = vec![f64::NAN; k];
        for g in &st.groups {
            let n = g.slots.len();
            if g.slots.iter().any(|&s| b[s].is_nan()) {
                continue;
            }
            for (a, &sa) in g.slots.iter().enumerate() {
                u[sa] = (0..n).map(|c| g.inv[a * n + c] * b[g.slots[c]]).sum();
            }
        }
        let lin = |l: &Linear, extra: f64| -> f64 {
            l.slots
                .iter()
                .zip(&l.coef)
                .map(|(&s, &c)| c * b[s])
                .sum::<f64>()
                + if l.extra != 0.0 { l.extra * extra } else { 0.0 }
        };
        let out = &mut self.out;
        out.write_all(b"F")?;
        out.write_all(&frame.to_le_bytes())?;
        for i in 0..k {
            let uloc = lin(&st.loc[i], 0.0);
            let ubg = lin(&st.bg[i], b[k + i]);
            let mf = &st.misfit[i];
            let mut g = [0.0f64; 3];
            for (j, gj) in g.iter_mut().enumerate() {
                *gj = b[2 * k + 3 * i + j]
                    - mf.slots
                        .iter()
                        .zip(&mf.a)
                        .map(|(&s, a)| a[j] * b[s])
                        .sum::<f64>();
            }
            let mut m = [0.0f64; 3];
            for (r, mr) in m.iter_mut().enumerate() {
                *mr = (0..3).map(|c| mf.linv[r][c] * g[c]).sum();
            }
            for v in [u[i], uloc, ubg, m[0], m[1], m[2]] {
                put_f32(out, v)?;
            }
        }
        for (p, l) in self.placebos.iter().zip(&st.placebo) {
            let bp = p.project(y);
            put_f32(out, lin(l, bp))?;
        }
        Ok(())
    }

    /// Write the footprints of the cells still in the last library and flush.
    pub fn finish(mut self, frame: u64) -> std::io::Result<()> {
        if let Some(lib) = self.lib.take() {
            for slot in 0..lib.len() {
                write_footprint(&mut self.out, b'E', frame, &lib, slot)?;
            }
        }
        self.out.flush()
    }

    fn footprint_changes(&mut self, frame: u64, lib: &Library) -> std::io::Result<()> {
        let old: HashSet<u64> = self
            .lib
            .as_ref()
            .map(|l| l.ids().iter().copied().collect())
            .unwrap_or_default();
        let new: HashSet<u64> = lib.ids().iter().copied().collect();
        if let Some(prev) = &self.lib {
            for (slot, id) in prev.ids().iter().enumerate() {
                if !new.contains(id) {
                    write_footprint(&mut self.out, b'D', frame, prev, slot)?;
                }
            }
        }
        for (slot, id) in lib.ids().iter().enumerate() {
            if !old.contains(id) {
                write_footprint(&mut self.out, b'B', frame, lib, slot)?;
            }
        }
        Ok(())
    }

    fn weights(&mut self, lib: &Library) {
        let noise = lib.noise_map();
        if noise.len() == self.noise_len && !self.weight.is_empty() {
            // Same map length: refresh only if it changed.
            let same = noise
                .iter()
                .zip(&self.weight)
                .all(|(&s, &w)| w == weight_of(s));
            if same {
                return;
            }
        }
        self.noise_len = noise.len();
        let n = self.dims.pixels();
        self.weight = if noise.len() == n {
            noise.iter().map(|&s| weight_of(s)).collect()
        } else {
            vec![1.0; n]
        };
    }

    /// A weighted column from pixels, values and core flags (any order).
    fn col(&self, pix: &[u32], val: &[f32], core: &[bool]) -> Col {
        let w = self.dims.width;
        let mut idx: Vec<usize> = (0..pix.len()).collect();
        idx.sort_by_key(|&i| pix[i]);
        let mut c = Col {
            bbox: (usize::MAX, 0, usize::MAX, 0),
            ..Col::default()
        };
        for i in idx {
            let p = pix[i];
            let wt = self.weight[p as usize];
            c.pix.push(p);
            c.val.push(f64::from(val[i]));
            c.wv.push(f64::from(val[i]) * wt);
            c.core.push(core[i]);
            let (y, x) = (p as usize / w, p as usize % w);
            c.bbox = (
                c.bbox.0.min(y),
                c.bbox.1.max(y + 1),
                c.bbox.2.min(x),
                c.bbox.3.max(x + 1),
            );
        }
        c
    }

    /// The column of `slot` as the fast loop has it (support and moat), its
    /// support pixels marked as core.
    fn full_col(&self, lib: &Library, slot: usize, dense: &mut [f32], mark: &mut [bool]) -> Col {
        let w = self.dims.width;
        let (sp, _) = lib.filtered(slot);
        for &p in sp {
            mark[p as usize] = true;
        }
        let (y0, y1, x0, x1) = lib
            .add_columns(&[(slot, 1.0)], dense)
            .expect("slot of this library");
        let (mut pix, mut val, mut core) = (Vec::new(), Vec::new(), Vec::new());
        for y in y0..y1 {
            for x in x0..x1 {
                let p = y * w + x;
                if dense[p] != 0.0 {
                    pix.push(p as u32);
                    val.push(dense[p]);
                    core.push(mark[p]);
                }
                dense[p] = 0.0;
            }
        }
        for &p in sp {
            mark[p as usize] = false;
        }
        self.col(&pix, &val, &core)
    }

    fn rebuild(&mut self, frame: u64, lib: &Library) -> std::io::Result<()> {
        self.weights(lib);
        self.placebos = self
            .placebo_shape
            .iter()
            .map(|sh| self.col(&sh.pix, &sh.val, &sh.core))
            .collect();
        let (w, h) = (self.dims.width, self.dims.height);
        let k = lib.len();
        let mut dense = vec![0.0f32; self.dims.pixels()];
        let mut mark = vec![false; self.dims.pixels()];
        let cells: Vec<Col> = (0..k)
            .map(|s| self.full_col(lib, s, &mut dense, &mut mark))
            .collect();
        let support: Vec<Col> = (0..k)
            .map(|s| {
                let (p, v) = lib.filtered(s);
                self.col(p, v, &vec![true; p.len()])
            })
            .collect();
        let centre: Vec<(f64, f64)> = (0..k)
            .map(|s| {
                let ((cy, cx), _) = lib.support(s);
                (f64::from(cy), f64::from(cx))
            })
            .collect();
        // Cell pairs that share support pixels (the pairs the pair test is for).
        let mut owner: HashMap<u32, Vec<usize>> = HashMap::new();
        for (s, c) in support.iter().enumerate() {
            for &p in &c.pix {
                owner.entry(p).or_default().push(s);
            }
        }
        let mut pairs: HashSet<(usize, usize)> = HashSet::new();
        for v in owner.values() {
            for a in 0..v.len() {
                for b in a + 1..v.len() {
                    pairs.insert((v[a].min(v[b]), v[a].max(v[b])));
                }
            }
        }
        // Gram of the full columns over every pair whose columns meet.
        let mut gram: HashMap<(usize, usize), f64> = HashMap::new();
        let mut nbrs: Vec<Vec<usize>> = vec![Vec::new(); k];
        for i in 0..k {
            self.scratch.load(&cells[i]);
            gram.insert((i, i), self.scratch.dot(&cells[i]));
            for j in i + 1..k {
                if !cells[i].meets(&cells[j]) {
                    continue;
                }
                let g = self.scratch.dot(&cells[j]);
                if g != 0.0 {
                    gram.insert((i, j), g);
                    nbrs[i].push(j);
                    nbrs[j].push(i);
                }
            }
        }
        let g_of = |i: usize, j: usize| -> f64 { *gram.get(&(i.min(j), i.max(j))).unwrap_or(&0.0) };
        let dense_gram = |set: &[usize], extra: usize| -> Vec<f64> {
            let n = set.len() + extra;
            let mut gm = vec![0.0f64; n * n];
            for a in 0..set.len() {
                for c in 0..set.len() {
                    gm[a * n + c] = g_of(set[a], set[c]);
                }
            }
            gm
        };
        // Overlap groups (connected components of meeting columns).
        let mut group_of = vec![(usize::MAX, 0usize); k];
        let mut groups = Vec::new();
        for s in 0..k {
            if group_of[s].0 != usize::MAX {
                continue;
            }
            let gi = groups.len();
            let mut slots = vec![s];
            group_of[s] = (gi, 0);
            let mut q = 0;
            while q < slots.len() {
                let a = slots[q];
                q += 1;
                for &b in &nbrs[a] {
                    if group_of[b].0 == usize::MAX {
                        group_of[b] = (gi, slots.len());
                        slots.push(b);
                    }
                }
            }
            let inv = inverse(&dense_gram(&slots, 0), slots.len());
            groups.push(Group { slots, inv });
        }
        // Background columns, local sets and their coordinates.
        let fov = lib.fov_mask();
        let in_fov = |p: usize| fov.get(p).is_none_or(|&m| m != 0);
        let mut bumps = Vec::with_capacity(k);
        let mut loc = Vec::with_capacity(k);
        let mut bg = Vec::with_capacity(k);
        for i in 0..k {
            let (cy, cx) = (centre[i].0.round() as i32, centre[i].1.round() as i32);
            let mut sh = Shape::default();
            for &(dy, dx, v, core) in &self.bump {
                let (y, x) = (cy + dy, cx + dx);
                if y < 0 || x < 0 || y as usize >= h || x as usize >= w {
                    continue;
                }
                let p = y as usize * w + x as usize;
                if in_fov(p) {
                    sh.pix.push(p as u32);
                    sh.val.push(v as f32);
                    sh.core.push(core);
                }
            }
            let bump = self.col(&sh.pix, &sh.val, &sh.core);
            self.scratch.load(&bump);
            let mut set = Vec::new();
            let mut cross = Vec::new();
            for (j, cj) in cells.iter().enumerate() {
                if j == i || (cj.meets(&bump) && self.scratch.dot(cj) != 0.0) {
                    set.push(j);
                }
            }
            for &j in &set {
                cross.push(self.scratch.dot(&cells[j]));
            }
            let t = set.binary_search(&i).expect("a cell is in its own set");
            let n = set.len();
            let small = dense_gram(&set, 0);
            let (r, v) = row_of_inverse(&small, n, t);
            loc.push(Linear {
                slots: set.clone(),
                coef: r,
                extra: 0.0,
                var: v,
            });
            let mut gm = dense_gram(&set, 1);
            for a in 0..n {
                gm[a * (n + 1) + n] = cross[a];
                gm[n * (n + 1) + a] = cross[a];
            }
            gm[n * (n + 1) + n] = self.scratch.dot(&bump);
            let (r, v) = row_of_inverse(&gm, n + 1, t);
            bg.push(Linear {
                slots: set,
                coef: r[..n].to_vec(),
                extra: r[n],
                var: v,
            });
            bumps.push(bump);
        }
        // Misfit modes on each support.
        let mut modes = Vec::with_capacity(k);
        let mut misfit = Vec::with_capacity(k);
        for i in 0..k {
            let c = &support[i];
            let mut at_px: HashMap<u32, f64> = HashMap::new();
            for (&p, &v) in c.pix.iter().zip(&c.val) {
                at_px.insert(p, v);
            }
            let at = |y: i64, x: i64| -> f64 {
                if y < 0 || x < 0 || y as usize >= h || x as usize >= w {
                    return 0.0;
                }
                *at_px
                    .get(&((y as usize * w + x as usize) as u32))
                    .unwrap_or(&0.0)
            };
            let mut mv: [Vec<f32>; 3] = [Vec::new(), Vec::new(), Vec::new()];
            for &p in &c.pix {
                let (y, x) = ((p as usize / w) as i64, (p as usize % w) as i64);
                let dx = 0.5 * (at(y, x + 1) - at(y, x - 1));
                let dy = 0.5 * (at(y + 1, x) - at(y - 1, x));
                let rad = (x as f64 - centre[i].1) * dx + (y as f64 - centre[i].0) * dy;
                mv[0].push(dx as f32);
                mv[1].push(dy as f32);
                mv[2].push(rad as f32);
            }
            // The radial mode less its mean, so a level does not load on it.
            let mean = mv[2].iter().map(|&v| f64::from(v)).sum::<f64>() / mv[2].len().max(1) as f64;
            mv[2].iter_mut().for_each(|v| *v -= mean as f32);
            let core = vec![true; c.pix.len()];
            let m3 = [
                self.col(&c.pix, &mv[0], &core),
                self.col(&c.pix, &mv[1], &core),
                self.col(&c.pix, &mv[2], &core),
            ];
            let set: Vec<usize> = (0..k).filter(|&j| j == i || cells[j].meets(c)).collect();
            let n = set.len();
            let ginv = inverse(&dense_gram(&set, 0), n);
            // K = Mᵀ W H_C (3 × n), Σ = Mᵀ W M − K G⁻¹ Kᵀ.
            let mut kk = vec![[0.0f64; 3]; n];
            let mut mm = [[0.0f64; 3]; 3];
            for j in 0..3 {
                self.scratch.load(&m3[j]);
                for a in 0..n {
                    kk[a][j] = self.scratch.dot(&cells[set[a]]);
                }
                for l in 0..3 {
                    mm[j][l] = self.scratch.dot(&m3[l]);
                }
            }
            // A = K G⁻¹ (rows: modes), stored per set member.
            let mut a = vec![[0.0f64; 3]; n];
            for (col, ac) in a.iter_mut().enumerate() {
                for j in 0..3 {
                    ac[j] = (0..n).map(|b| kk[b][j] * ginv[b * n + col]).sum();
                }
            }
            let mut sig = [0.0f64; 9];
            for j in 0..3 {
                for l in 0..3 {
                    sig[j * 3 + l] = mm[j][l] - (0..n).map(|c| a[c][j] * kk[c][l]).sum::<f64>();
                }
            }
            for j in 0..3 {
                for l in 0..j {
                    let s = 0.5 * (sig[j * 3 + l] + sig[l * 3 + j]);
                    sig[j * 3 + l] = s;
                    sig[l * 3 + j] = s;
                }
            }
            misfit.push(Misfit {
                slots: set,
                a,
                linv: whitener(&sig),
            });
            modes.push(m3);
        }
        // Placebos: partial coordinate given the cells whose columns meet them.
        let mut placebo = Vec::with_capacity(self.placebos.len());
        for pc in &self.placebos {
            self.scratch.load(pc);
            let gpp = self.scratch.dot(pc);
            let mut set = Vec::new();
            let mut cross = Vec::new();
            for (j, cj) in cells.iter().enumerate() {
                if !cj.meets(pc) {
                    continue;
                }
                let v = self.scratch.dot(cj);
                if v != 0.0 {
                    set.push(j);
                    cross.push(v);
                }
            }
            let n = set.len();
            let mut gm = vec![0.0f64; (n + 1) * (n + 1)];
            gm[0] = gpp;
            for a in 0..n {
                gm[a + 1] = cross[a];
                gm[(a + 1) * (n + 1)] = cross[a];
                for c in 0..n {
                    gm[(a + 1) * (n + 1) + c + 1] = g_of(set[a], set[c]);
                }
            }
            let (r, v) = row_of_inverse(&gm, n + 1, 0);
            placebo.push(Linear {
                slots: set,
                coef: r[1..].to_vec(),
                extra: r[0],
                var: v,
            });
        }
        // Version record.
        let out = &mut self.out;
        out.write_all(b"V")?;
        out.write_all(&lib.version().to_le_bytes())?;
        out.write_all(&frame.to_le_bytes())?;
        put_u32(out, k as u32)?;
        for &id in lib.ids() {
            put_u32(out, id as u32)?;
        }
        for s in 0..k {
            let (gi, a) = group_of[s];
            let n = groups[gi].slots.len();
            put_f32(out, groups[gi].inv[a * n + a])?;
        }
        for l in &loc {
            put_f32(out, l.var)?;
        }
        for l in &bg {
            put_f32(out, l.var)?;
        }
        let mut plist: Vec<(usize, usize)> = pairs.into_iter().collect();
        plist.sort_unstable();
        put_u32(out, plist.len() as u32)?;
        for (i, j) in plist {
            let (gi, a) = group_of[i];
            let (_, c) = group_of[j];
            let n = groups[gi].slots.len();
            put_u32(out, i as u32)?;
            put_u32(out, j as u32)?;
            put_f32(out, groups[gi].inv[a * n + c])?;
        }
        for l in &placebo {
            put_f32(out, l.var)?;
        }
        self.state = Some(Version {
            version: lib.version(),
            cells,
            bumps,
            modes,
            groups,
            group_of,
            loc,
            bg,
            misfit,
            placebo,
        });
        Ok(())
    }
}

/// `L⁻¹` for the Cholesky factor `L` of a symmetric positive 3 × 3 matrix.
fn whitener(sig: &[f64; 9]) -> [[f64; 3]; 3] {
    let lch = cholesky(sig, 3);
    let mut linv = [[0.0f64; 3]; 3];
    for c in 0..3 {
        let mut e = [0.0f64; 3];
        e[c] = 1.0;
        for r in 0..3 {
            let mut s = e[r];
            for q in 0..r {
                s -= lch[r * 3 + q] * e[q];
            }
            e[r] = s / lch[r * 3 + r];
        }
        for r in 0..3 {
            linv[r][c] = e[r];
        }
    }
    linv
}

/// `1 / σ²`, or 0 for a pixel without a usable noise estimate.
fn weight_of(s: f32) -> f64 {
    if s.is_finite() && s > 0.0 {
        1.0 / (f64::from(s) * f64::from(s))
    } else {
        0.0
    }
}

fn write_footprint(
    out: &mut impl Write,
    tag: u8,
    frame: u64,
    lib: &Library,
    slot: usize,
) -> std::io::Result<()> {
    let (pix, val) = lib.unfiltered(slot);
    let ((cy, cx), _) = lib.support(slot);
    out.write_all(&[tag])?;
    out.write_all(&frame.to_le_bytes())?;
    put_u32(out, lib.ids()[slot] as u32)?;
    out.write_all(&cy.to_le_bytes())?;
    out.write_all(&cx.to_le_bytes())?;
    put_u32(out, pix.len() as u32)?;
    for &p in pix {
        put_u32(out, p)?;
    }
    for &v in val {
        out.write_all(&v.to_le_bytes())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
