//! A counter-based random generator: Philox-4x32-10 (Salmon et al., "Parallel
//! random numbers: as easy as 1, 2, 3", SC 2011; the Random123 library).
//!
//! A draw is a pure function of its coordinates, so the same coordinates give
//! the same bits on native and `wasm32` targets, and a draw never depends on
//! the order, the batch or the thread that asks for it. Only integer
//! arithmetic is used.
//!
//! A [`Stream`] fixes `(seed, analysis, stream)`. Within it, a surrogate (one
//! shuffle) is addressed by its index and reads its own draws in order
//! ([`Rng`]), or a whole index range is permuted without storing it
//! ([`Stream::permute_index`]). The coordinates are laid out in the Philox
//! counter as `[draw block, surrogate, analysis, stream]` with the seed as the
//! key; the layout is part of the contract and pinned by known-answer tests.

/// Philox multipliers and Weyl key increments (Random123).
const M0: u32 = 0xD251_1F53;
const M1: u32 = 0xCD9E_8D57;
const W0: u32 = 0x9E37_79B9;
const W1: u32 = 0xBB67_AE85;

/// Rounds of the Philox core.
const ROUNDS: usize = 10;

/// Rounds of the Feistel network of [`Stream::permute_index`].
const FEISTEL_ROUNDS: u32 = 6;

/// Marks the counter's first word as a Feistel round; draw blocks are below
/// `2^31`, so the two never share a counter.
const FEISTEL_FLAG: u32 = 0x8000_0000;

#[inline]
fn mulhilo(a: u32, b: u32) -> (u32, u32) {
    let p = u64::from(a) * u64::from(b);
    ((p >> 32) as u32, p as u32)
}

/// Philox-4x32-10: four 32-bit output words for a four-word counter and a
/// two-word key. Matches the Random123 known-answer vectors.
pub fn philox4x32_10(counter: [u32; 4], key: [u32; 2]) -> [u32; 4] {
    let [mut c0, mut c1, mut c2, mut c3] = counter;
    let [mut k0, mut k1] = key;
    for round in 0..ROUNDS {
        let (hi0, lo0) = mulhilo(M0, c0);
        let (hi1, lo1) = mulhilo(M1, c2);
        c0 = hi1 ^ c1 ^ k0;
        c1 = lo1;
        c2 = hi0 ^ c3 ^ k1;
        c3 = lo0;
        if round + 1 < ROUNDS {
            k0 = k0.wrapping_add(W0);
            k1 = k1.wrapping_add(W1);
        }
    }
    [c0, c1, c2, c3]
}

/// The coordinates `(seed, analysis, stream)` of a family of surrogates.
///
/// `analysis` is a stable id stored in the run's config (never a hash of a
/// display name); `stream` separates the purposes within an analysis (the
/// caller owns the enumeration and must never renumber it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stream {
    /// The run's seed: the Philox key.
    pub seed: u64,
    /// The analysis id.
    pub analysis: u32,
    /// The purpose within the analysis.
    pub stream: u32,
}

impl Stream {
    /// A stream of the given coordinates.
    pub fn new(seed: u64, analysis: u32, stream: u32) -> Self {
        Self {
            seed,
            analysis,
            stream,
        }
    }

    fn key(&self) -> [u32; 2] {
        [self.seed as u32, (self.seed >> 32) as u32]
    }

    /// The four words of block `block` of surrogate `surrogate`.
    pub fn block(&self, surrogate: u32, block: u32) -> [u32; 4] {
        philox4x32_10([block, surrogate, self.analysis, self.stream], self.key())
    }

    /// Draw number `draw` (0-based, below `2^32`) of surrogate `surrogate`
    /// as 64 bits.
    pub fn u64(&self, surrogate: u32, draw: u32) -> u64 {
        let w = self.block(surrogate, draw >> 1);
        let (lo, hi) = if draw & 1 == 0 {
            (w[0], w[1])
        } else {
            (w[2], w[3])
        };
        u64::from(lo) | (u64::from(hi) << 32)
    }

    /// A sequential reader over the draws of surrogate `surrogate`, from draw 0.
    pub fn surrogate(&self, surrogate: u32) -> Rng {
        Rng {
            stream: *self,
            surrogate,
            next: 0,
        }
    }

    /// Position `i` of a keyed permutation of `0..domain` (a Feistel network
    /// over the smallest even-width bit field covering `domain`, cycle-walked
    /// into range). A pure function of `(stream, i, domain)`: `i -> result`
    /// is a bijection of `0..domain`, with no table and no dependence on how
    /// many positions are read. One stream holds one permutation per
    /// `domain`; `i >= domain` returns `i` unchanged.
    pub fn permute_index(&self, i: u32, domain: u32) -> u32 {
        if domain < 2 || i >= domain {
            return i;
        }
        let bits = 32 - (domain - 1).leading_zeros();
        let half = bits.div_ceil(2);
        let mask = if half >= 32 {
            u32::MAX
        } else {
            (1u32 << half) - 1
        };
        let mut x = i;
        loop {
            let (mut l, mut r) = (x >> half, x & mask);
            for round in 0..FEISTEL_ROUNDS {
                let f = philox4x32_10(
                    [FEISTEL_FLAG | round, r, self.analysis, self.stream],
                    self.key(),
                )[0] & mask;
                (l, r) = (r, l ^ f);
            }
            x = (l << half) | r;
            if x < domain {
                return x;
            }
        }
    }
}

/// Sequential reads of one surrogate's draws, in draw order. Still a pure
/// function of `(seed, analysis, stream, surrogate)`: two readers of the same
/// surrogate give the same sequence.
#[derive(Clone, Debug)]
pub struct Rng {
    stream: Stream,
    surrogate: u32,
    next: u32,
}

impl Rng {
    /// The next 64 random bits.
    pub fn next_u64(&mut self) -> u64 {
        let v = self.stream.u64(self.surrogate, self.next);
        self.next = self.next.wrapping_add(1);
        v
    }

    /// Uniform on `[0, 1)` with 53 bits.
    pub fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }

    /// Uniform on `0..n` without bias (Lemire's multiply-and-reject); `0` when
    /// `n` is 0. The number of draws consumed depends on the values drawn.
    pub fn below(&mut self, n: u64) -> u64 {
        if n == 0 {
            return 0;
        }
        let mut m = u128::from(self.next_u64()) * u128::from(n);
        if (m as u64) < n {
            let threshold = n.wrapping_neg() % n;
            while (m as u64) < threshold {
                m = u128::from(self.next_u64()) * u128::from(n);
            }
        }
        (m >> 64) as u64
    }

    /// Fisher-Yates shuffle of `items` in place, from the end.
    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for i in (1..items.len()).rev() {
            let j = self.below(i as u64 + 1) as usize;
            items.swap(i, j);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Random123 `kat_vectors`, philox4x32 with 10 rounds.
    #[test]
    fn philox_known_answers() {
        assert_eq!(
            philox4x32_10([0, 0, 0, 0], [0, 0]),
            [0x6627_e8d5, 0xe169_c58d, 0xbc57_ac4c, 0x9b00_dbd8]
        );
        assert_eq!(
            philox4x32_10([u32::MAX; 4], [u32::MAX; 2]),
            [0x408f_276d, 0x41c8_3b0e, 0xa20b_c7c6, 0x6d54_51fd]
        );
        assert_eq!(
            philox4x32_10(
                [0x243f_6a88, 0x85a3_08d3, 0x1319_8a2e, 0x0370_7344],
                [0xa409_3822, 0x299f_31d0]
            ),
            [0xd16c_fe09, 0x94fd_cceb, 0x5001_e420, 0x2412_6ea1]
        );
    }

    /// The counter layout of [`Stream`], pinned.
    #[test]
    fn stream_layout_is_pinned() {
        let s = Stream::new(0x0123_4567_89ab_cdef, 7, 3);
        assert_eq!(
            s.block(5, 2),
            philox4x32_10([2, 5, 7, 3], [0x89ab_cdef, 0x0123_4567])
        );
        let w = s.block(5, 1);
        assert_eq!(s.u64(5, 2), u64::from(w[0]) | (u64::from(w[1]) << 32));
        assert_eq!(s.u64(5, 3), u64::from(w[2]) | (u64::from(w[3]) << 32));
        assert_eq!(s.u64(5, 2), s.surrogate(5).skip(2));
    }

    impl Rng {
        fn skip(mut self, n: u32) -> u64 {
            for _ in 0..n {
                self.next_u64();
            }
            self.next_u64()
        }
    }

    #[test]
    fn coordinates_change_the_draw() {
        let base = Stream::new(1, 2, 3);
        let v = base.u64(4, 5);
        assert_ne!(v, Stream::new(9, 2, 3).u64(4, 5));
        assert_ne!(v, Stream::new(1, 9, 3).u64(4, 5));
        assert_ne!(v, Stream::new(1, 2, 9).u64(4, 5));
        assert_ne!(v, base.u64(9, 5));
        assert_ne!(v, base.u64(4, 9));
        assert_eq!(v, base.u64(4, 5));
    }

    #[test]
    fn below_is_in_range_and_unbiased() {
        let mut rng = Stream::new(11, 1, 0).surrogate(0);
        let n = 6u64;
        let mut counts = [0u32; 6];
        let draws = 60_000;
        for _ in 0..draws {
            let v = rng.below(n);
            assert!(v < n);
            counts[v as usize] += 1;
        }
        let expect = f64::from(draws) / n as f64;
        let sd = (expect * (1.0 - 1.0 / n as f64)).sqrt();
        for c in counts {
            assert!((f64::from(c) - expect).abs() < 5.0 * sd, "{counts:?}");
        }
        assert_eq!(rng.below(0), 0);
        assert_eq!(rng.below(1), 0);
    }

    #[test]
    fn unit_interval_draws() {
        let mut rng = Stream::new(5, 0, 0).surrogate(3);
        let mut sum = 0.0;
        let n = 20_000;
        for _ in 0..n {
            let x = rng.next_f64();
            assert!((0.0..1.0).contains(&x));
            sum += x;
        }
        // Mean 1/2, sd of the mean 1 / sqrt(12 n).
        assert!((sum / f64::from(n) - 0.5).abs() < 5.0 / (12.0 * f64::from(n)).sqrt());
    }

    #[test]
    fn shuffle_is_a_permutation() {
        let mut v: Vec<u32> = (0..100).collect();
        Stream::new(3, 3, 3).surrogate(9).shuffle(&mut v);
        let mut sorted = v.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, (0..100).collect::<Vec<u32>>());
        assert_ne!(v, sorted);
    }

    #[test]
    fn permute_index_is_a_bijection() {
        let s = Stream::new(42, 1, 2);
        for domain in [1u32, 2, 3, 4, 5, 7, 16, 17, 100, 1000, 4097] {
            let mut seen = vec![false; domain as usize];
            for i in 0..domain {
                let p = s.permute_index(i, domain);
                assert!(p < domain);
                assert!(!seen[p as usize], "domain {domain}: {p} twice");
                seen[p as usize] = true;
            }
        }
        assert_eq!(s.permute_index(9, 9), 9);
    }

    #[test]
    fn permute_index_is_not_the_identity_and_depends_on_the_key() {
        let a = Stream::new(1, 0, 0);
        let b = Stream::new(2, 0, 0);
        let pa: Vec<u32> = (0..64).map(|i| a.permute_index(i, 64)).collect();
        let pb: Vec<u32> = (0..64).map(|i| b.permute_index(i, 64)).collect();
        assert_ne!(pa, (0..64).collect::<Vec<u32>>());
        assert_ne!(pa, pb);
    }

    /// Position 0 of the permutation of `0..domain` is uniform over seeds.
    #[test]
    fn permute_index_position_is_uniform_over_seeds() {
        let domain = 10u32;
        let mut counts = [0u32; 10];
        let seeds = 20_000u64;
        for seed in 0..seeds {
            counts[Stream::new(seed, 0, 0).permute_index(0, domain) as usize] += 1;
        }
        let expect = seeds as f64 / f64::from(domain);
        let sd = (expect * 0.9).sqrt();
        for c in counts {
            assert!((f64::from(c) - expect).abs() < 5.0 * sd, "{counts:?}");
        }
    }

    proptest::proptest! {
        #[test]
        fn permute_index_bijects_any_domain(seed in 0u64..u64::MAX, domain in 1u32..600) {
            let s = Stream::new(seed, 1, 1);
            let mut seen = vec![false; domain as usize];
            for i in 0..domain {
                let p = s.permute_index(i, domain);
                proptest::prop_assert!(p < domain && !seen[p as usize]);
                seen[p as usize] = true;
            }
        }
    }
}
