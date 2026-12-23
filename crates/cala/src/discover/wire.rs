//! Byte encoding of visit jobs and results (`shard.rs`), so a visit can run
//! in another Web Worker. Little-endian, length-prefixed; the decoder checks
//! every length against the buffer and returns `None` on a short or
//! malformed buffer instead of panicking.

use super::ledger::{EditCounts, EditEvent, EditKind};
use super::local::{Cell, Rect};
use super::reservoir::{Probe, SharedFrames, Slot, Tile};
use super::SlowStats;
use crate::discover::fpstats::{FpStats, PixMoments, Plain, PlainSums, Sums};

/// Format tag at the start of every buffer (bump on any layout change).
pub(crate) const MAGIC: u32 = 0x5649_5341; // "VISA"

/// Little-endian byte writer. A counting writer
/// ([`Writer::counter`]) only adds up the bytes it would write, so a
/// large buffer can be sized exactly before it is written
/// (`VisitJob::encode`): no reallocation copies it while it grows.
#[derive(Default)]
pub(crate) struct Writer {
    pub buf: Vec<u8>,
    /// Counting only: the bytes written so far.
    counted: Option<usize>,
}

impl Writer {
    /// A writer into a buffer of capacity `n`.
    pub fn with_capacity(n: usize) -> Writer {
        Writer {
            buf: Vec::with_capacity(n),
            counted: None,
        }
    }

    /// A writer that writes nothing and counts the bytes ([`Writer::len`]).
    pub fn counter() -> Writer {
        Writer {
            buf: Vec::new(),
            counted: Some(0),
        }
    }

    /// Bytes written (or counted) so far.
    pub fn len(&self) -> usize {
        self.counted.unwrap_or(self.buf.len())
    }

    fn put<const N: usize>(&mut self, b: [u8; N]) {
        match &mut self.counted {
            Some(n) => *n += N,
            None => self.buf.extend_from_slice(&b),
        }
    }

    /// `v.len()`, then every element of `v` as its `N` bytes: one resize
    /// and a loop over fixed-size chunks (vectorised), not a capacity
    /// check per element. The bytes are the same as element by element.
    fn put_all<T: Copy, const N: usize>(&mut self, v: &[T], le: impl Fn(T) -> [u8; N]) {
        self.usize(v.len());
        if let Some(n) = &mut self.counted {
            *n += v.len() * N;
            return;
        }
        let o = self.buf.len();
        self.buf.resize(o + v.len() * N, 0);
        let (chunks, _) = self.buf[o..].as_chunks_mut::<N>();
        for (b, &x) in chunks.iter_mut().zip(v) {
            *b = le(x);
        }
    }

    pub fn u8(&mut self, v: u8) {
        self.put([v]);
    }
    pub fn bool(&mut self, v: bool) {
        self.u8(u8::from(v));
    }
    pub fn u32(&mut self, v: u32) {
        self.put(v.to_le_bytes());
    }
    pub fn u64(&mut self, v: u64) {
        self.put(v.to_le_bytes());
    }
    pub fn usize(&mut self, v: usize) {
        self.u64(v as u64);
    }
    pub fn f32(&mut self, v: f32) {
        self.put(v.to_le_bytes());
    }
    pub fn f64(&mut self, v: f64) {
        self.put(v.to_le_bytes());
    }
    pub fn opt_u64(&mut self, v: Option<u64>) {
        self.bool(v.is_some());
        if let Some(v) = v {
            self.u64(v);
        }
    }
    pub fn u32s(&mut self, v: &[u32]) {
        self.put_all(v, u32::to_le_bytes);
    }
    pub fn u64s(&mut self, v: &[u64]) {
        self.put_all(v, u64::to_le_bytes);
    }
    pub fn f32s(&mut self, v: &[f32]) {
        self.put_all(v, f32::to_le_bytes);
    }
    pub fn f64s(&mut self, v: &[f64]) {
        self.put_all(v, f64::to_le_bytes);
    }
    pub fn i16s(&mut self, v: &[i16]) {
        self.put_all(v, i16::to_le_bytes);
    }
    /// The `i16s` of the rows `rows` yields, `n` values in all (a patch
    /// read straight from a larger store, without copying it out first).
    fn i16_rows<'a>(&mut self, n: usize, rows: impl Iterator<Item = &'a [i16]>) {
        self.usize(n);
        if let Some(c) = &mut self.counted {
            *c += n * 2;
            return;
        }
        let o = self.buf.len();
        self.buf.resize(o + n * 2, 0);
        let mut at = o;
        for row in rows {
            let (chunks, _) = self.buf[at..at + row.len() * 2].as_chunks_mut::<2>();
            for (b, &x) in chunks.iter_mut().zip(row) {
                *b = x.to_le_bytes();
            }
            at += row.len() * 2;
        }
        debug_assert_eq!(at, o + n * 2, "i16_rows: rows of other than {n} values");
    }
    pub fn rect(&mut self, r: Rect) {
        for v in [r.y0, r.x0, r.h, r.w] {
            self.usize(v);
        }
    }
    pub fn spots(&mut self, v: &[(f32, f32, u64, u32)]) {
        self.usize(v.len());
        for &(y, x, f, k) in v {
            self.f32(y);
            self.f32(x);
            self.u64(f);
            self.u32(k);
        }
    }
    pub fn cell(&mut self, c: &Cell) {
        self.u64(c.id);
        self.f32(c.center.0);
        self.f32(c.center.1);
        self.f32(c.radius);
        self.rect(c.bbox);
        self.u32s(&c.pix);
        self.f32s(&c.raw);
        self.f32s(&c.filt);
        self.u32s(&c.low_blk);
        self.f32s(&c.low);
        self.u32s(&c.skirt_blk);
        self.f32s(&c.skirt);
        self.u64(c.born);
    }
    pub fn slot(&mut self, s: &Slot) {
        self.slot_head(s);
        self.i16s(&s.data);
        self.proj(s.proj.as_ref());
    }
    /// A slot's fields before its pixels.
    fn slot_head(&mut self, s: &Slot) {
        self.u64(s.frame);
        self.f32(s.score);
        self.bool(s.test);
    }
    pub fn proj(&mut self, p: Option<&(Vec<f64>, f64)>) {
        self.bool(p.is_some());
        if let Some((q, yy)) = p {
            self.f64s(q);
            self.f64(*yy);
        }
    }
    /// `t`, with the reservoir slots of `slots` (the owner's tile, so a
    /// job need not copy them first); random slots without a patch of
    /// their own get theirs from `shared`.
    pub fn tile(&mut self, t: &Tile, slots: &Tile, shared: &SharedFrames) {
        self.rect(t.core);
        self.rect(t.rect);
        self.usize(slots.events.len());
        for s in &slots.events {
            self.slot(s);
        }
        self.usize(slots.randoms.len());
        for (j, s) in slots.randoms.iter().enumerate() {
            if s.data.is_empty() {
                // The patch, read from the shared store (as `SharedFrames::patch`).
                self.slot_head(s);
                self.i16_rows(slots.rect.len(), shared.patch_rows(j, slots.rect));
                self.proj(s.proj.as_ref());
            } else {
                self.slot(s);
            }
        }
        self.u32(t.fresh);
        self.spots(&t.rejected);
        self.spots(&t.tombs);
        self.usize(t.probes.len());
        for p in &t.probes {
            self.slot(&p.slot);
            self.u64s(&p.cells);
        }
        self.u64(t.last_visit);
    }
    /// Statistics with plain sums (the only form the wire carries).
    pub fn fpstats(&mut self, s: &Plain<'_>) {
        let sums = s.sums();
        self.f32(s.center.0);
        self.f32(s.center.1);
        self.f32(s.radius);
        self.u32s(&s.pix);
        self.u32(s.blk);
        self.put_all(&s.cls, |c| u32::from(c).to_le_bytes());
        self.f32s(&sums.rc);
        self.f32s(&sums.r);
        for m in &s.m {
            self.f64s(m);
        }
        self.u64(s.version);
        self.f32s(&s.col);
        // The layout's transient-band slot: always absent.
        self.bool(false);
        // Per-pixel moments (cells whose disk has seen missing samples).
        self.bool(sums.pm.is_some());
        if let Some(pm) = &sums.pm {
            for v in [&pm.n, &pm.n2, &pm.s1, &pm.s2] {
                self.f64s(v);
            }
        }
        // Split-half sums (the measured standard error of the support
        // rule), with their per-pixel moments when the full sums have them.
        self.f32s(&sums.half_rc);
        self.f32s(&sums.half_r);
        for m in &s.half_m {
            self.f64s(m);
        }
        if sums.pm.is_some() {
            let filled;
            let hpm = match &sums.half_pm {
                Some(h) => h,
                None => {
                    filled = PixMoments::filled(&s.cls, &s.half_m);
                    &filled
                }
            };
            for v in [&hpm.n, &hpm.n2, &hpm.s1, &hpm.s2] {
                self.f64s(v);
            }
        }
    }
    pub fn stats(&mut self, s: &SlowStats) {
        for v in stats_fields(s) {
            self.u64(v);
        }
    }
    pub fn edits(&mut self, e: &EditCounts) {
        for v in [
            e.adds, e.merges, e.deletes, e.refines, e.commits, e.splits, e.absorbs,
        ] {
            self.u64(v);
        }
    }
    pub fn event(&mut self, e: &EditEvent) {
        self.u64(e.frame);
        self.u8(kind_code(e.kind));
        self.u64(e.id);
        self.u64(e.other);
        self.f32(e.center.0);
        self.f32(e.center.1);
        self.f32(e.margin);
    }
}

pub(crate) struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Reader<'a> {
        Reader { buf, pos: 0 }
    }
    pub fn done(&self) -> bool {
        self.pos == self.buf.len()
    }
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(n)?;
        let s = self.buf.get(self.pos..end)?;
        self.pos = end;
        Some(s)
    }
    pub fn u8(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }
    pub fn bool(&mut self) -> Option<bool> {
        self.u8().map(|v| v != 0)
    }
    pub fn u32(&mut self) -> Option<u32> {
        self.take(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Option<u64> {
        self.take(8)
            .map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    }
    pub fn usize(&mut self) -> Option<usize> {
        usize::try_from(self.u64()?).ok()
    }
    pub fn f32(&mut self) -> Option<f32> {
        self.take(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
    }
    pub fn f64(&mut self) -> Option<f64> {
        self.take(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
    }
    pub fn opt_u64(&mut self) -> Option<Option<u64>> {
        Some(if self.bool()? {
            Some(self.u64()?)
        } else {
            None
        })
    }
    /// A length that `size` bytes per element can still fit.
    fn len(&mut self, size: usize) -> Option<usize> {
        let n = self.usize()?;
        (n.checked_mul(size)? <= self.buf.len() - self.pos).then_some(n)
    }
    /// A length, then that many `N`-byte elements: one bounds check for the
    /// whole slice and a loop over fixed-size chunks (vectorised), not a
    /// check per element. The values are those of reading element by
    /// element, bit for bit.
    fn take_all<T, const N: usize>(&mut self, from: impl Fn([u8; N]) -> T) -> Option<Vec<T>> {
        let n = self.len(N)?;
        let b = self.take(n * N)?;
        Some(b.as_chunks::<N>().0.iter().map(|c| from(*c)).collect())
    }
    pub fn u32s(&mut self) -> Option<Vec<u32>> {
        self.take_all(u32::from_le_bytes)
    }
    pub fn u64s(&mut self) -> Option<Vec<u64>> {
        self.take_all(u64::from_le_bytes)
    }
    pub fn f32s(&mut self) -> Option<Vec<f32>> {
        self.take_all(f32::from_le_bytes)
    }
    pub fn f64s(&mut self) -> Option<Vec<f64>> {
        self.take_all(f64::from_le_bytes)
    }
    pub fn i16s(&mut self) -> Option<Vec<i16>> {
        self.take_all(i16::from_le_bytes)
    }
    /// A count of items at least `min` bytes each.
    pub fn count(&mut self, min: usize) -> Option<usize> {
        self.len(min)
    }
    pub fn rect(&mut self) -> Option<Rect> {
        Some(Rect {
            y0: self.usize()?,
            x0: self.usize()?,
            h: self.usize()?,
            w: self.usize()?,
        })
    }
    pub fn spots(&mut self) -> Option<Vec<(f32, f32, u64, u32)>> {
        let n = self.len(20)?;
        (0..n)
            .map(|_| Some((self.f32()?, self.f32()?, self.u64()?, self.u32()?)))
            .collect()
    }
    pub fn cell(&mut self) -> Option<Cell> {
        Some(Cell {
            id: self.u64()?,
            center: (self.f32()?, self.f32()?),
            radius: self.f32()?,
            bbox: self.rect()?,
            pix: self.u32s()?,
            raw: self.f32s()?,
            filt: self.f32s()?,
            low_blk: self.u32s()?,
            low: self.f32s()?,
            skirt_blk: self.u32s()?,
            skirt: self.f32s()?,
            born: self.u64()?,
        })
        .filter(|c| c.skirt_blk.len() == c.skirt.len())
    }
    pub fn slot(&mut self) -> Option<Slot> {
        Some(Slot {
            frame: self.u64()?,
            score: self.f32()?,
            test: self.bool()?,
            data: self.i16s()?,
            proj: self.proj()?,
        })
    }
    pub fn proj(&mut self) -> Option<Option<(Vec<f64>, f64)>> {
        Some(if self.bool()? {
            Some((self.f64s()?, self.f64()?))
        } else {
            None
        })
    }
    pub fn tile(&mut self) -> Option<Tile> {
        let core = self.rect()?;
        let rect = self.rect()?;
        let mut t = Tile::new(core, rect);
        let n = self.count(22)?;
        t.events = (0..n).map(|_| self.slot()).collect::<Option<_>>()?;
        let n = self.count(22)?;
        t.randoms = (0..n).map(|_| self.slot()).collect::<Option<_>>()?;
        t.fresh = self.u32()?;
        t.rejected = self.spots()?;
        t.tombs = self.spots()?;
        let n = self.count(30)?;
        t.probes = (0..n)
            .map(|_| {
                Some(Probe {
                    slot: self.slot()?,
                    cells: self.u64s()?,
                })
            })
            .collect::<Option<_>>()?;
        t.last_visit = self.u64()?;
        Some(t)
    }
    /// Statistics in plain form, as [`Writer::fpstats`] wrote them (the
    /// frame counter is not carried: 0).
    pub fn fpstats(&mut self) -> Option<FpStats> {
        let mom = |r: &mut Self| -> Option<[f64; 6]> { r.f64s()?.try_into().ok() };
        let pix_moments = |r: &mut Self, n: usize| -> Option<PixMoments> {
            let pm = PixMoments {
                n: r.f64s()?,
                n2: r.f64s()?,
                s1: r.f64s()?,
                s2: r.f64s()?,
            };
            [&pm.n, &pm.n2, &pm.s1, &pm.s2]
                .iter()
                .all(|v| v.len() == n)
                .then_some(pm)
        };
        let center = (self.f32()?, self.f32()?);
        let radius = self.f32()?;
        let pix = self.u32s()?;
        let blk = self.u32()?;
        let cls = self
            .u32s()?
            .into_iter()
            .map(|c| u8::try_from(c).ok().filter(|&c| c < 2))
            .collect::<Option<Vec<u8>>>()?;
        let (rc, r) = (self.f32s()?, self.f32s()?);
        let m = [mom(self)?, mom(self)?];
        let version = self.u64()?;
        let col = self.f32s()?;
        let n = pix.len();
        if cls.len() != n {
            return None;
        }
        // The layout's transient-band slot: a buffer that sets it is
        // malformed.
        if self.bool()? {
            return None;
        }
        let pm = if self.bool()? {
            Some(pix_moments(self, n)?)
        } else {
            None
        };
        let (half_rc, half_r) = (self.f32s()?, self.f32s()?);
        if half_rc.len() != n || half_r.len() != n {
            return None;
        }
        let half_m = [mom(self)?, mom(self)?];
        let half_pm = if pm.is_some() {
            Some(pix_moments(self, n)?)
        } else {
            None
        };
        Some(FpStats {
            center,
            radius,
            pix,
            cls,
            blk,
            m,
            half_m,
            version,
            col,
            k: 0,
            runs: Vec::new(),
            sums: Sums::Plain(PlainSums {
                rc,
                r,
                half_rc,
                half_r,
                pm,
                half_pm,
            }),
        })
    }
    pub fn stats(&mut self) -> Option<SlowStats> {
        let mut v = [0u64; N_STATS];
        for x in v.iter_mut() {
            *x = self.u64()?;
        }
        Some(stats_from(v))
    }
    pub fn edits(&mut self) -> Option<EditCounts> {
        Some(EditCounts {
            adds: self.u64()?,
            merges: self.u64()?,
            deletes: self.u64()?,
            refines: self.u64()?,
            commits: self.u64()?,
            splits: self.u64()?,
            absorbs: self.u64()?,
        })
    }
    pub fn event(&mut self) -> Option<EditEvent> {
        Some(EditEvent {
            frame: self.u64()?,
            kind: kind_from(self.u8()?)?,
            id: self.u64()?,
            other: self.u64()?,
            center: (self.f32()?, self.f32()?),
            margin: self.f32()?,
        })
    }
}

fn kind_code(k: EditKind) -> u8 {
    match k {
        EditKind::Add => 0,
        EditKind::Merge => 1,
        EditKind::Split => 2,
        EditKind::Delete => 3,
        EditKind::Refine => 4,
        EditKind::Absorb => 5,
    }
}

fn kind_from(v: u8) -> Option<EditKind> {
    Some(match v {
        0 => EditKind::Add,
        1 => EditKind::Merge,
        2 => EditKind::Split,
        3 => EditKind::Delete,
        4 => EditKind::Refine,
        5 => EditKind::Absorb,
        _ => return None,
    })
}

/// `SlowStats` as an array and back (one list, so the two never disagree).
macro_rules! stats_list {
    ($($f:ident),* $(,)?) => {
        pub(crate) const N_STATS: usize = [$(stringify!($f)),*].len();
        pub(crate) fn stats_fields(s: &SlowStats) -> [u64; N_STATS] {
            [$(s.$f),*]
        }
        pub(crate) fn stats_from(v: [u64; N_STATS]) -> SlowStats {
            let mut it = v.into_iter();
            SlowStats { $($f: it.next().unwrap_or(0)),* }
        }
    };
}

stats_list!(
    visits,
    proposals,
    adds,
    rejects,
    merges,
    merge_tests,
    refines,
    commits,
    deletes,
    pretest_rejects,
    merge_rejects,
    work_load,
    work_refine,
    work_merge,
    work_add,
    work_keep,
    keep_tests,
    keep_fails,
    keep_inconclusive,
    absorbs,
    splits,
    split_tests,
    work_split,
    work_stats,
    support_no_se,
);

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// The bulk slice writers give the bytes of writing element by
    /// element, and a counting writer counts exactly what is written.
    #[test]
    fn slices_write_element_by_element_bytes_and_count_exactly() {
        let u32s = [0u32, 1, 0xdead_beef, u32::MAX];
        let u64s = [7u64, u64::MAX, 1 << 40];
        let f32s = [0.0f32, -1.5, f32::NAN, f32::INFINITY, 1e-40];
        let f64s = [0.25f64, -0.0, f64::MAX];
        let i16s = [0i16, -1, i16::MIN, i16::MAX, 300];
        let rows: [&[i16]; 3] = [&i16s[..2], &[], &i16s[2..]];
        let write = |w: &mut Writer| {
            w.u32s(&u32s);
            w.u64s(&u64s);
            w.f32s(&f32s);
            w.f64s(&f64s);
            w.i16s(&i16s);
            w.i16_rows(i16s.len(), rows.into_iter());
            w.u32s(&[]);
            w.u8(9);
        };
        let mut want = Vec::new();
        let len = |want: &mut Vec<u8>, n: usize| want.extend_from_slice(&(n as u64).to_le_bytes());
        len(&mut want, u32s.len());
        u32s.iter()
            .for_each(|x| want.extend_from_slice(&x.to_le_bytes()));
        len(&mut want, u64s.len());
        u64s.iter()
            .for_each(|x| want.extend_from_slice(&x.to_le_bytes()));
        len(&mut want, f32s.len());
        f32s.iter()
            .for_each(|x| want.extend_from_slice(&x.to_le_bytes()));
        len(&mut want, f64s.len());
        f64s.iter()
            .for_each(|x| want.extend_from_slice(&x.to_le_bytes()));
        for _ in 0..2 {
            len(&mut want, i16s.len());
            i16s.iter()
                .for_each(|x| want.extend_from_slice(&x.to_le_bytes()));
        }
        len(&mut want, 0);
        want.push(9);

        let mut w = Writer::default();
        write(&mut w);
        assert_eq!(w.buf, want);
        let mut c = Writer::counter();
        write(&mut c);
        assert_eq!(c.len(), want.len());
        assert!(c.buf.is_empty());
    }

    /// The bulk slice readers give back, bit for bit, what the writers
    /// wrote (NaN payloads, signed zeros, subnormals, empty slices), leave
    /// the reader where element-by-element reads would, and refuse a
    /// buffer cut anywhere inside a slice.
    #[test]
    fn slices_read_back_bit_for_bit_and_refuse_a_short_buffer() {
        let u32s = [0u32, 1, 0xdead_beef, u32::MAX];
        let u64s = [7u64, u64::MAX, 1 << 40];
        let f32s = [
            0.0f32,
            -0.0,
            -1.5,
            f32::NAN,
            f32::from_bits(0x7fc0_1234),
            f32::from_bits(0xffa0_0001),
            f32::INFINITY,
            f32::NEG_INFINITY,
            1e-40,
        ];
        let f64s = [
            0.25f64,
            -0.0,
            f64::MAX,
            f64::from_bits(0x7ff8_0000_dead_beef),
            5e-320,
        ];
        let i16s = [0i16, -1, i16::MIN, i16::MAX, 300];
        let mut w = Writer::default();
        w.u32s(&u32s);
        w.u64s(&u64s);
        w.f32s(&f32s);
        w.f64s(&f64s);
        w.i16s(&i16s);
        w.f32s(&[]);
        w.f64s(&[]);
        w.u8(9);
        let buf = w.buf;

        let mut r = Reader::new(&buf);
        assert_eq!(r.u32s().unwrap(), u32s);
        assert_eq!(r.u64s().unwrap(), u64s);
        let bits32 = |v: &[f32]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
        let bits64 = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
        assert_eq!(bits32(&r.f32s().unwrap()), bits32(&f32s));
        assert_eq!(bits64(&r.f64s().unwrap()), bits64(&f64s));
        assert_eq!(r.i16s().unwrap(), i16s);
        assert!(r.f32s().unwrap().is_empty());
        assert!(r.f64s().unwrap().is_empty());
        assert_eq!(r.u8(), Some(9));
        assert!(r.done());

        // Element by element: the length, then one scalar read per element.
        let mut e = Reader::new(&buf);
        let n = e.usize().unwrap();
        let one: Vec<u32> = (0..n).map(|_| e.u32().unwrap()).collect();
        assert_eq!(one, u32s);
        let n = e.usize().unwrap();
        let one: Vec<u64> = (0..n).map(|_| e.u64().unwrap()).collect();
        assert_eq!(one, u64s);
        let n = e.usize().unwrap();
        let one: Vec<f32> = (0..n).map(|_| e.f32().unwrap()).collect();
        assert_eq!(bits32(&one), bits32(&f32s));
        let mut bulk = Reader::new(&buf);
        bulk.u32s().unwrap();
        bulk.u64s().unwrap();
        bulk.f32s().unwrap();
        assert_eq!(bulk.pos, e.pos);

        // A buffer cut inside any slice (or its length) is refused.
        let read_all = |b: &[u8]| -> Option<()> {
            let mut r = Reader::new(b);
            r.u32s()?;
            r.u64s()?;
            r.f32s()?;
            r.f64s()?;
            r.i16s()?;
            r.f32s()?;
            r.f64s()?;
            r.u8()?;
            Some(())
        };
        assert!(read_all(&buf).is_some());
        for cut in 0..buf.len() {
            assert!(read_all(&buf[..cut]).is_none(), "cut at {cut}");
        }
        // A length larger than the rest of the buffer is refused before
        // anything is allocated.
        let mut huge = Writer::default();
        huge.usize(usize::MAX / 2);
        huge.f32(1.0);
        assert!(Reader::new(&huge.buf).f32s().is_none());
        assert!(Reader::new(&huge.buf).f64s().is_none());
        assert!(Reader::new(&huge.buf).u32s().is_none());
    }

    fn read_scalars(buf: &[u8]) -> Option<(u8, bool, u32, u64, usize, f32, f64, Option<u64>)> {
        let mut r = Reader::new(buf);
        Some((
            r.u8()?,
            r.bool()?,
            r.u32()?,
            r.u64()?,
            r.usize()?,
            r.f32()?,
            r.f64()?,
            r.opt_u64()?,
        ))
    }

    fn read_slices(buf: &[u8]) -> Option<(Vec<u32>, Vec<u64>, Vec<f32>, Vec<f64>, Vec<i16>)> {
        let mut r = Reader::new(buf);
        Some((r.u32s()?, r.u64s()?, r.f32s()?, r.f64s()?, r.i16s()?))
    }

    proptest! {
        /// Arbitrary scalar fields survive a write/read round trip, bit for bit.
        #[test]
        fn scalars_round_trip(
            u8v in any::<u8>(),
            bv in any::<bool>(),
            u32v in any::<u32>(),
            u64v in any::<u64>(),
            uv in any::<u64>(),
            f32v in any::<u32>().prop_map(f32::from_bits),
            f64v in any::<u64>().prop_map(f64::from_bits),
            opt in proptest::option::of(any::<u64>()),
        ) {
            let mut w = Writer::default();
            w.u8(u8v);
            w.bool(bv);
            w.u32(u32v);
            w.u64(u64v);
            w.usize(uv as usize);
            w.f32(f32v);
            w.f64(f64v);
            w.opt_u64(opt);
            let got = read_scalars(&w.buf).expect("written scalars decode");
            prop_assert_eq!(got.0, u8v);
            prop_assert_eq!(got.1, bv);
            prop_assert_eq!(got.2, u32v);
            prop_assert_eq!(got.3, u64v);
            prop_assert_eq!(got.4, uv as usize);
            prop_assert_eq!(got.5.to_bits(), f32v.to_bits());
            prop_assert_eq!(got.6.to_bits(), f64v.to_bits());
            prop_assert_eq!(got.7, opt);
        }

        /// Arbitrary slices survive a write/read round trip, bit for bit.
        #[test]
        fn slices_round_trip(
            u32s in prop::collection::vec(any::<u32>(), 0..32),
            u64s in prop::collection::vec(any::<u64>(), 0..32),
            f32s in prop::collection::vec(any::<u32>().prop_map(f32::from_bits), 0..32),
            f64s in prop::collection::vec(any::<u64>().prop_map(f64::from_bits), 0..32),
            i16s in prop::collection::vec(any::<i16>(), 0..32),
        ) {
            let mut w = Writer::default();
            w.u32s(&u32s);
            w.u64s(&u64s);
            w.f32s(&f32s);
            w.f64s(&f64s);
            w.i16s(&i16s);
            let got = read_slices(&w.buf).expect("written slices decode");
            prop_assert_eq!(got.0, u32s);
            prop_assert_eq!(got.1, u64s);
            prop_assert_eq!(
                got.2.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
                f32s.iter().map(|x| x.to_bits()).collect::<Vec<_>>()
            );
            prop_assert_eq!(
                got.3.iter().map(|x| x.to_bits()).collect::<Vec<_>>(),
                f64s.iter().map(|x| x.to_bits()).collect::<Vec<_>>()
            );
            prop_assert_eq!(got.4, i16s);
        }

        /// Scalar and slice helpers, plus rect, spots, cell, and slot, do not
        /// panic on arbitrary or truncated buffers.
        #[test]
        fn reader_never_panics_on_arbitrary_or_truncated_bytes(
            buf in prop::collection::vec(any::<u8>(), 0..256),
            cut in 0usize..256,
        ) {
            let _ = read_scalars(&buf);
            let _ = read_slices(&buf);
            let mut r = Reader::new(&buf);
            let _ = r.rect();
            let _ = r.spots();
            let _ = r.cell();
            let _ = r.slot();
            let n = cut.min(buf.len());
            let _ = read_scalars(&buf[..n]);
            let _ = read_slices(&buf[..n]);
        }
    }
}
