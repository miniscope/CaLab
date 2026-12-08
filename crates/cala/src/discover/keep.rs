//! The slow loop under a keep region ([`crate::motion::KeepRegion`]): the
//! FOV mask becomes keep, footprints are cropped to it, and a cell whose
//! centre leaves it is dropped.
//!
//! Why the centre: a footprint is one contiguous, single-peaked somatic blob;
//! with its centre cut away what remains is a flank, not a cell. The rule
//! needs no threshold and no memory of the footprint's earlier mass.

use super::local::{moat_column, Cell};
use super::{DeleteReason, DeletedCell, SlowLoop};
use crate::preprocess::Dims;
use crate::trace::TraceError;

/// The half-resolution FOV mask of `observe`'s coarse detection map: a
/// coarse pixel is inside when any of its fine pixels is.
pub(super) fn coarse_fov(fov: &[u8], dims: Dims) -> Vec<bool> {
    let cw = dims.width.div_ceil(2);
    let mut coarse = vec![false; cw * dims.height.div_ceil(2)];
    for (i, &m) in fov.iter().enumerate() {
        if m != 0 {
            let (y, x) = (i / dims.width, i % dims.width);
            coarse[(y / 2) * cw + x / 2] = true;
        }
    }
    coarse
}

/// Whether the rounded centre `(cy, cx)` is a pixel of `fov`.
fn centre_inside((cy, cx): (f32, f32), fov: &[u8], dims: Dims) -> bool {
    let (y, x) = (cy.round(), cx.round());
    y >= 0.0
        && x >= 0.0
        && (y as usize) < dims.height
        && (x as usize) < dims.width
        && fov[y as usize * dims.width + x as usize] != 0
}

impl SlowLoop {
    /// Replace the FOV mask with the keep region (`h * w`, 1 = kept), between
    /// visits. Keep only shrinks, so every pixel it drops held data until
    /// now:
    ///
    /// * new patches and seeds read only keep pixels (the whitening is 0
    ///   outside it); tiles stay where they are;
    /// * every cell's footprint is cropped to keep (0 outside it), and a
    ///   cell whose centre is outside keep is removed ([`DeleteReason::Cropped`], counted by
    ///   [`Self::cells_dropped_by_crop`]);
    /// * the statistics of a cell that lost pixels keep their sums on the
    ///   pixels it still has; a joint-update store that held a lost pixel is
    ///   moved to its members' disks at its next replay, keeping its history;
    /// * the next publish is built on keep, and from then on every publish
    ///   first crops a cell that arrived built on an older keep.
    pub fn set_keep(&mut self, keep: &[u8]) -> Result<(), TraceError> {
        self.set_fov(keep)?;
        self.keep_set = true;
        self.crop_cells_to_fov();
        let (w, h) = (self.dims.width, self.dims.height);
        let fov = &self.fov;
        for st in self.fpstats.values_mut() {
            if st.pix.iter().any(|&p| fov[p as usize] == 0) {
                *st = st
                    .plain(&self.stats_p)
                    .moved(st.center, st.radius, w, h, fov);
            }
        }
        for c in &mut self.clusters {
            if c.pix.iter().any(|&p| fov[p as usize] == 0) {
                c.invalidate_disks();
            }
        }
        self.pending = true;
        Ok(())
    }

    /// The FOV mask, the coarse map's mask, the whitening and the background
    /// basis of every patch that lost a pixel follow `fov` (`h * w`, nonzero
    /// = inside; such a patch's slots project onto the new basis when next
    /// loaded); the cells are left as they are.
    pub(super) fn set_fov(&mut self, fov: &[u8]) -> Result<(), TraceError> {
        crate::trace::check_len("keep mask", self.dims.pixels(), fov.len())?;
        let w = self.dims.width;
        for ti in 0..self.tiles.len() {
            let r = self.tiles[ti].rect;
            let changed = (r.y0..r.y0 + r.h).any(|y| {
                (y * w + r.x0..y * w + r.x0 + r.w).any(|p| (self.fov[p] != 0) != (fov[p] != 0))
            });
            if changed {
                self.bgs[ti] = None;
                let tile = &mut self.tiles[ti];
                for s in tile.slots() {
                    tile.slot_mut(s).proj = None;
                }
            }
        }
        self.fov.clear();
        self.fov.extend(fov.iter().map(|&k| u8::from(k != 0)));
        self.coarse_fov = coarse_fov(&self.fov, self.dims);
        let noise = std::mem::take(&mut self.noise);
        self.set_noise(noise)
    }

    /// Cells removed because their centre left the keep region.
    pub fn cells_dropped_by_crop(&self) -> u64 {
        self.cells_dropped_by_crop
    }

    /// Remove every cell centred outside the FOV mask, or with no light
    /// left inside it, and crop the others' footprints to it: 0 outside the
    /// mask, filtered column and moat taken again. A support keeps its
    /// pixels outside the mask at 0, as a cell at the lens edge does (the
    /// frame is 0 there).
    pub(super) fn crop_cells_to_fov(&mut self) {
        let dims = self.dims;
        let fov = &self.fov;
        let outside = |c: &Cell| {
            c.pix
                .iter()
                .zip(&c.raw)
                .any(|(&p, &v)| fov[p as usize] == 0 && v != 0.0)
        };
        let doomed: Vec<u64> = self
            .cells
            .iter()
            .filter(|c| {
                !centre_inside(c.center, fov, dims)
                    || (outside(c)
                        && !c
                            .pix
                            .iter()
                            .zip(&c.raw)
                            .any(|(&p, &v)| fov[p as usize] != 0 && v > 0.0))
            })
            .map(|c| c.id)
            .collect();
        for id in doomed {
            self.drop_cropped(id);
        }
        let (cells, fov, filter) = (&mut self.cells, &self.fov, &mut self.filter);
        let mut cropped = false;
        for c in cells.iter_mut() {
            if c.pix
                .iter()
                .zip(&c.raw)
                .any(|(&p, &v)| fov[p as usize] == 0 && v != 0.0)
            {
                crop_cell(c, fov, dims, filter);
                cropped = true;
            }
        }
        if cropped {
            self.pending = true;
        }
    }

    /// Remove cell `id` as cropped. No tomb: the spot is outside the FOV
    /// mask, and a tomb would hold back births of neighbours inside it.
    fn drop_cropped(&mut self, id: u64) {
        let Some(i) = self.cells.iter().position(|c| c.id == id) else {
            return;
        };
        let info = self.info(&self.cells[i]);
        self.cells.remove(i);
        self.ledger.remove(&id);
        self.lives.remove(&id);
        self.fpstats.remove(&id);
        self.deleted.push(DeletedCell {
            info,
            frame: self.frames,
            reason: DeleteReason::Cropped,
        });
        self.cells_dropped_by_crop += 1;
        self.pending = true;
    }
}

/// Set `c`'s footprint to 0 outside `fov` and take its filtered column and
/// moat again.
fn crop_cell(c: &mut Cell, fov: &[u8], dims: Dims, filter: &mut super::local::LocalFilter) {
    for (&p, v) in c.pix.iter().zip(c.raw.iter_mut()) {
        if fov[p as usize] == 0 {
            *v = 0.0;
        }
    }
    let skirt: Vec<(u32, f32)> = c
        .skirt_blk
        .iter()
        .copied()
        .zip(c.skirt.iter().copied())
        .collect();
    let (filt, low_blk, low) = moat_column(
        &c.pix, &c.raw, c.center, c.radius, c.bbox, dims, fov, filter, &skirt,
    );
    c.filt = filt;
    c.low_blk = low_blk;
    c.low = low;
}
