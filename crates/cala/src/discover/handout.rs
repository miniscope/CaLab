//! The visit hand-out ([`SlowLoop::take_job`]) in sweeps, and its
//! measurement.
//!
//! A sweep ([`SlowLoop::begin_sweep`]) makes every tile due and hands each
//! out once: a tile that a visit's edits make due again waits for the next
//! sweep or the sweep's end. Without it such tiles are handed out again at
//! once, and where zones overlap those visits run one after another. See
//! tools/cala-eval/results/2026-11-30-settle-window-app.md, part 3.
//!
//! The measurement ([`SlowLoop::hand_out_diag`], [`SlowLoop::tile_zones`])
//! is read-only.

use super::fpstats::Sums;
use super::SlowLoop;
use crate::trace::TraceError;

/// Values per visit of [`SlowLoop::hand_out_diag`].
pub const HAND_OUT_DIAG: usize = 12;

impl SlowLoop {
    /// Start a sweep: every tile is made due ([`SlowLoop::mark_all_due`])
    /// and, until [`SlowLoop::end_sweep`] or the next sweep, `take_job`
    /// hands out only tiles it has not visited (or passed over as idle)
    /// since this call.
    pub fn begin_sweep(&mut self) {
        self.mark_all_due();
        self.sweep_from = Some(self.tile_visits.clone());
    }

    /// End the sweep: `take_job` hands out any due tile again.
    pub fn end_sweep(&mut self) {
        self.sweep_from = None;
    }

    /// Tiles the sweep has not reached (0 without a sweep).
    pub fn sweep_left(&self) -> usize {
        (0..self.tiles.len())
            .filter(|&i| self.sweep_from.is_some() && self.in_sweep(i))
            .count()
    }

    /// The next visit [`SlowLoop::take_job`] would hand out (in a sweep, a
    /// tile the sweep has not reached; idle visits are made at the hand-out
    /// and not returned), made here at once: the in-process form of
    /// `take_job`, [`super::VisitRunner::run`] and `apply_job` with nothing
    /// in flight, as [`SlowLoop::step`] is of [`SlowLoop::step_via`].
    /// Returns false when nothing is handed out (nothing due, or the visit
    /// cap holds it). For `qc_eval`'s mirror of the app's window settle.
    pub fn visit_next(&mut self) -> Result<bool, TraceError> {
        let Some(ti) = self.next_job_tile() else {
            return Ok(false);
        };
        let new0 = self.churn.counts().adds_new;
        self.visit_begin(ti);
        self.visit_body(ti)?;
        self.visit_rate_done(new0);
        Ok(true)
    }

    /// Whether `take_job` may hand out tile `i`: always without a sweep;
    /// in one, only a tile not visited since it began.
    pub(super) fn in_sweep(&self, i: usize) -> bool {
        self.sweep_from
            .as_ref()
            .is_none_or(|s| s.get(i) == self.tile_visits.get(i))
    }

    /// Of the visit handed out last and still out, `HAND_OUT_DIAG` values:
    /// its tile, its zone's area (px), the cells in the zone, their support
    /// pixels, the longest side of their boxes (px), the pixels of their
    /// statistics disks, how many of them carry per-pixel moments, the bytes
    /// of the cluster stores of its cells (0 unless the visit refines);
    /// then the visits out, the tiles `take_job` may hand out (due, in the
    /// sweep, not out), those of them whose
    /// zone overlaps no visit out, and the area (px) of the union box of
    /// the zones out. Empty with no visit out.
    pub fn hand_out_diag(&self) -> Vec<f64> {
        let Some(f) = self.inflight.last() else {
            return Vec::new();
        };
        let ids: std::collections::HashSet<u64> = f.ids.iter().copied().collect();
        let (mut support, mut side, mut disk, mut pm) = (0usize, 0usize, 0usize, 0usize);
        for c in self.cells.iter().filter(|c| ids.contains(&c.id)) {
            support += c.pix.len();
            side = side.max(c.bbox.h).max(c.bbox.w);
            if let Some(st) = self.fpstats.get(&c.id) {
                disk += st.pix.len();
                pm += usize::from(matches!(&st.sums, Sums::Plain(s) if s.pm.is_some()));
            }
        }
        let clusters: usize = if self.refines_on(self.tile_visits[f.ti]) {
            self.clusters
                .iter()
                .filter(|c| c.ids.iter().any(|id| ids.contains(id)))
                .map(|c| c.bytes())
                .sum()
        } else {
            0
        };
        let due = self.cfg.visit_after_slots;
        let (mut n_due, mut n_free) = (0usize, 0usize);
        for (i, t) in self.tiles.iter().enumerate() {
            if t.fresh < due || !self.in_sweep(i) || self.inflight.iter().any(|g| g.ti == i) {
                continue;
            }
            n_due += 1;
            let z = self.zone(i).1;
            n_free += usize::from(!self.inflight.iter().any(|g| g.zone.intersects(&z)));
        }
        let hull = self
            .inflight
            .iter()
            .map(|g| g.zone)
            .reduce(|a, b| a.union(&b))
            .map_or(0, |r| r.h * r.w);
        [
            f.ti,
            f.zone.h * f.zone.w,
            f.ids.len(),
            support,
            side,
            disk,
            pm,
            clusters,
            self.inflight.len(),
            n_due,
            n_free,
            hull,
        ]
        .iter()
        .map(|&v| v as f64)
        .collect()
    }

    /// Every tile's zone now, `[y0, x0, h, w]` per tile in tile order.
    pub fn tile_zones(&self) -> Vec<f64> {
        (0..self.tiles.len())
            .flat_map(|i| {
                let z = self.zone(i).1;
                [z.y0 as f64, z.x0 as f64, z.h as f64, z.w as f64]
            })
            .collect()
    }
}
