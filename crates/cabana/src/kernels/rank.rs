//! Exact rank statistics of one cell's activity rolled against two groups of
//! behaviour frames: the kernel of the auROC.
//!
//! The Mann-Whitney count of a positive group `P` against a negative group
//! `N` is `U = #{(i, j) ∈ P × N : x_i > x_j} + ½ #{x_i = x_j}`. The kernel
//! returns `2U`, an integer, so ties are counted exactly and the statistic has
//! the same value on every target. The auROC is `2U / (2 |P| |N|)`.
//!
//! Strata: frames may carry a stratum (a speed band, say), and then only
//! pairs within the same stratum count: `2U = Σ_q 2U_q` over
//! `Σ_q 2 |P_q| |N_q|` pairs. One stratum is the plain auROC.
//!
//! A shift `k` pairs behaviour frame `t` with activity frame `(t − k) mod n`,
//! as in [`crate::kernels::sums`]. Groups and strata are sets of behaviour
//! frames, so a shift changes which activity values fall in each group but
//! never the groups' sizes.
//!
//! Values are compared by their dense rank (`0` = smallest distinct value).
//! A trace lists, in increasing rank, only the frames whose rank differs from
//! its most frequent one (the zero of event counts); the counts of that rank
//! follow by subtraction. A shift then costs the listed frames plus one step
//! per stratum, whatever the number of distinct values.

/// Group code of a behaviour frame in no group.
pub const OUT: u8 = 0;
/// Group code of a frame in the positive group (the state).
pub const POS: u8 = 1;
/// Group code of a frame in the negative group (the rest, or the other state).
pub const NEG: u8 = 2;

/// One cell's activity as dense ranks, ready for [`two_u`].
#[derive(Clone, Debug, PartialEq)]
pub struct RankedTrace {
    /// Frames whose rank is not `base`, in increasing rank (ascending frame
    /// within a rank).
    pub frames: Vec<u32>,
    /// The ranks at `frames`, non-decreasing.
    pub ranks: Vec<u32>,
    /// Index in `frames` of the first frame ranked above `base`.
    pub split: usize,
    /// The rank of every unlisted frame: the most frequent rank (the
    /// smallest such rank when several are equally frequent).
    pub base: u32,
    /// Frames in the session.
    pub n_frames: u32,
}

/// Dense ranks of `x`: equal values (with `-0.0 == 0.0`) share a rank, ranks
/// are `0..` in increasing value. Returns the ranks and the number of
/// distinct values; `None` when a value is not finite.
pub fn dense_ranks(x: &[f64]) -> Option<(Vec<u32>, u32)> {
    if x.iter().any(|v| !v.is_finite()) {
        return None;
    }
    // `v + 0.0` maps -0.0 to +0.0, so the two zeros are one value.
    let mut order: Vec<u32> = (0..x.len() as u32).collect();
    order.sort_by(|&a, &b| (x[a as usize] + 0.0).total_cmp(&(x[b as usize] + 0.0)));
    let mut ranks = vec![0u32; x.len()];
    let mut r = 0u32;
    for (i, &t) in order.iter().enumerate() {
        if i > 0 && x[t as usize] != x[order[i - 1] as usize] {
            r += 1;
        }
        ranks[t as usize] = r;
    }
    let n_ranks = if x.is_empty() { 0 } else { r + 1 };
    Some((ranks, n_ranks))
}

impl RankedTrace {
    /// The ranked trace of `x`; `None` when a sample is not finite.
    pub fn new(x: &[f64]) -> Option<Self> {
        let (ranks, n_ranks) = dense_ranks(x)?;
        let mut count = vec![0u32; n_ranks as usize];
        for &r in &ranks {
            count[r as usize] += 1;
        }
        let base = (0..n_ranks)
            .max_by(|&a, &b| count[a as usize].cmp(&count[b as usize]).then(b.cmp(&a)))
            .unwrap_or(0);
        let mut listed: Vec<(u32, u32)> = ranks
            .iter()
            .enumerate()
            .filter(|(_, &r)| r != base)
            .map(|(t, &r)| (r, t as u32))
            .collect();
        listed.sort_unstable();
        let split = listed.partition_point(|&(r, _)| r < base);
        let (ranks, frames) = listed.into_iter().unzip();
        Some(Self {
            frames,
            ranks,
            split,
            base,
            n_frames: x.len() as u32,
        })
    }
}

/// The two groups of a comparison, within strata: a group code and a stratum
/// per behaviour frame, and the groups' sizes per stratum.
#[derive(Clone, Debug, PartialEq)]
pub struct Grouping {
    /// [`POS`], [`NEG`] or [`OUT`] per frame.
    pub code: Vec<u8>,
    /// Stratum per frame, in `0..n_strata`.
    pub stratum: Vec<u16>,
    /// Strata.
    pub n_strata: usize,
    /// Positive frames per stratum.
    pub n_pos: Vec<u32>,
    /// Negative frames per stratum.
    pub n_neg: Vec<u32>,
}

impl Grouping {
    /// The grouping `code` within the strata `stratum` (each below
    /// `n_strata`).
    pub fn new(code: Vec<u8>, stratum: Vec<u16>, n_strata: usize) -> Self {
        let mut n_pos = vec![0u32; n_strata];
        let mut n_neg = vec![0u32; n_strata];
        for (&c, &q) in code.iter().zip(&stratum) {
            match c {
                POS => n_pos[q as usize] += 1,
                NEG => n_neg[q as usize] += 1,
                _ => {}
            }
        }
        Self {
            code,
            stratum,
            n_strata,
            n_pos,
            n_neg,
        }
    }

    /// The grouping `code` in one stratum: the plain auROC.
    pub fn plain(code: Vec<u8>) -> Self {
        let n = code.len();
        Self::new(code, vec![0; n], 1)
    }

    /// Positive frames.
    pub fn total_pos(&self) -> u32 {
        self.n_pos.iter().sum()
    }

    /// Negative frames.
    pub fn total_neg(&self) -> u32 {
        self.n_neg.iter().sum()
    }

    /// `2 Σ_q |P_q| |N_q|`: twice the pairs [`two_u`] counts, its largest value.
    pub fn pairs2(&self) -> u64 {
        self.n_pos
            .iter()
            .zip(&self.n_neg)
            .map(|(&p, &q)| 2 * u64::from(p) * u64::from(q))
            .sum()
    }
}

/// Working memory of [`two_u`]: counts per stratum.
#[derive(Clone, Debug, Default)]
pub struct RankScratch {
    base_pos: Vec<u32>,
    base_neg: Vec<u32>,
    below: Vec<u64>,
    tie_pos: Vec<u32>,
    tie_neg: Vec<u32>,
    touched: Vec<u16>,
}

/// `2U` of the positive against the negative group of `g`, within its
/// strata, with the activity rolled by `shift < n` frames.
pub fn two_u(trace: &RankedTrace, g: &Grouping, shift: u32, s: &mut RankScratch) -> u64 {
    let n = trace.n_frames;
    debug_assert_eq!(g.code.len(), n as usize);
    debug_assert!(shift < n.max(1));
    let ns = g.n_strata;
    let behaviour = |a: u32| {
        (if a >= n - shift {
            a + shift - n
        } else {
            a + shift
        }) as usize
    };
    s.base_pos.clear();
    s.base_pos.extend_from_slice(&g.n_pos);
    s.base_neg.clear();
    s.base_neg.extend_from_slice(&g.n_neg);
    for &a in &trace.frames {
        let t = behaviour(a);
        let q = g.stratum[t] as usize;
        match g.code[t] {
            POS => s.base_pos[q] -= 1,
            NEG => s.base_neg[q] -= 1,
            _ => {}
        }
    }
    s.below.clear();
    s.below.resize(ns, 0);
    s.tie_pos.clear();
    s.tie_pos.resize(ns, 0);
    s.tie_neg.clear();
    s.tie_neg.resize(ns, 0);
    let mut total = 0u64;
    // Each positive value beats every smaller negative value of its stratum
    // (2 each) and ties every equal one (1 each); ranks run upwards.
    let ties = |lo: usize, hi: usize, s: &mut RankScratch, total: &mut u64| {
        let mut i = lo;
        while i < hi {
            let mut j = i;
            while j < hi && trace.ranks[j] == trace.ranks[i] {
                let t = behaviour(trace.frames[j]);
                let q = g.stratum[t];
                let (p, m) = (&mut s.tie_pos[q as usize], &mut s.tie_neg[q as usize]);
                if *p == 0 && *m == 0 && g.code[t] != OUT {
                    s.touched.push(q);
                }
                match g.code[t] {
                    POS => *p += 1,
                    NEG => *m += 1,
                    _ => {}
                }
                j += 1;
            }
            for q in s.touched.drain(..) {
                let q = q as usize;
                let (p, m) = (u64::from(s.tie_pos[q]), u64::from(s.tie_neg[q]));
                *total += p * (2 * s.below[q] + m);
                s.below[q] += m;
                s.tie_pos[q] = 0;
                s.tie_neg[q] = 0;
            }
            i = j;
        }
    };
    ties(0, trace.split, s, &mut total);
    if n > 0 {
        for q in 0..ns {
            let (p, m) = (u64::from(s.base_pos[q]), u64::from(s.base_neg[q]));
            total += p * (2 * s.below[q] + m);
            s.below[q] += m;
        }
    }
    ties(trace.split, trace.frames.len(), s, &mut total);
    total
}

/// The auROC of a `2U` count over `pairs2` ([`Grouping::pairs2`]), in
/// `[0, 1]`: one IEEE division of two integers below `2^53`, so it is the
/// same on every target and orders like `2U` (the pairs do not change with
/// the shift).
pub fn auroc_of(two_u: u64, pairs2: u64) -> f64 {
    two_u as f64 / pairs2 as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// `2U` by its definition, over every pair within a stratum.
    fn brute(x: &[f64], code: &[u8], stratum: &[u16], shift: usize) -> u64 {
        let n = x.len();
        let at = |t: usize| x[(t + n - shift) % n];
        let mut u = 0u64;
        for i in 0..n {
            for j in 0..n {
                if code[i] != POS || code[j] != NEG || stratum[i] != stratum[j] {
                    continue;
                }
                u += match at(i).partial_cmp(&at(j)).unwrap() {
                    std::cmp::Ordering::Greater => 2,
                    std::cmp::Ordering::Equal => 1,
                    std::cmp::Ordering::Less => 0,
                };
            }
        }
        u
    }

    fn go(x: &[f64], code: &[u8], shift: u32) -> u64 {
        let tr = RankedTrace::new(x).unwrap();
        two_u(
            &tr,
            &Grouping::plain(code.to_vec()),
            shift,
            &mut RankScratch::default(),
        )
    }

    fn plain_auroc(x: &[f64], code: &[u8]) -> f64 {
        auroc_of(go(x, code, 0), Grouping::plain(code.to_vec()).pairs2())
    }

    #[test]
    fn perfectly_separated_is_one_and_reversed_is_zero() {
        let x = [5.0, 6.0, 7.0, 1.0, 2.0, 3.0];
        let g = [POS, POS, POS, NEG, NEG, NEG];
        assert_eq!(go(&x, &g, 0), 18);
        assert_eq!(plain_auroc(&x, &g), 1.0);
        let flipped = [NEG, NEG, NEG, POS, POS, POS];
        assert_eq!(plain_auroc(&x, &flipped), 0.0);
    }

    #[test]
    fn identical_distributions_are_one_half() {
        // The same multiset in both groups: every value ties with its twin.
        let x = [1.0, 2.0, 3.0, 3.0, 2.0, 1.0];
        let g = [POS, POS, POS, NEG, NEG, NEG];
        assert_eq!(plain_auroc(&x, &g), 0.5);
        // A constant trace ties every pair.
        let c = [4.0; 6];
        assert_eq!(go(&c, &g, 0), 9);
        assert_eq!(plain_auroc(&c, &g), 0.5);
    }

    #[test]
    fn ties_known_answer() {
        // P = {0, 1, 1}, N = {0, 0, 1, 2}. The positive 0 ties two zeros (2);
        // each positive 1 beats two zeros (4) and ties one 1 (1): 2U = 2 + 2 × 5.
        let x = [0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 2.0];
        let g = [POS, POS, POS, NEG, NEG, NEG, NEG];
        assert_eq!(go(&x, &g, 0), 12);
        assert_eq!(plain_auroc(&x, &g), 0.5);
        // -0.0 and 0.0 are one value.
        let z = [-0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 2.0];
        assert_eq!(go(&z, &g, 0), 12);
    }

    #[test]
    fn strata_count_only_pairs_within_a_stratum() {
        // Stratum 0: P = {5}, N = {1}; stratum 1: P = {0}, N = {9}.
        // Pooled: 5 > 1, 5 < 9, 0 < 1, 0 < 9: 2U = 2 of 8. Within strata:
        // 5 > 1 only: 2U = 2 of 4.
        let x = [5.0, 1.0, 0.0, 9.0];
        let code = vec![POS, NEG, POS, NEG];
        let g = Grouping::new(code.clone(), vec![0, 0, 1, 1], 2);
        let tr = RankedTrace::new(&x).unwrap();
        let u = two_u(&tr, &g, 0, &mut RankScratch::default());
        assert_eq!((u, g.pairs2()), (2, 4));
        assert_eq!(auroc_of(u, g.pairs2()), 0.5);
        assert_eq!(plain_auroc(&x, &code), 0.25);
    }

    #[test]
    fn frames_out_of_both_groups_do_not_count() {
        let x = [9.0, 1.0, 0.0, 2.0];
        let g = [OUT, POS, OUT, NEG];
        assert_eq!(go(&x, &g, 0), 0);
        // Shift 1 puts x[0] = 9 on frame 1 (POS) and x[2] = 0 on frame 3 (NEG).
        assert_eq!(go(&x, &g, 1), 2);
    }

    #[test]
    fn non_finite_samples_have_no_ranks() {
        assert!(RankedTrace::new(&[1.0, f64::NAN]).is_none());
        assert!(RankedTrace::new(&[f64::INFINITY]).is_none());
        let (r, d) = dense_ranks(&[]).unwrap();
        assert!(r.is_empty() && d == 0);
    }

    type Case = (Vec<f64>, Vec<u8>, Vec<u16>, u32);

    fn data() -> impl Strategy<Value = Case> {
        (4usize..40).prop_flat_map(|n| {
            (
                // Few distinct values, so ties are common; zero is frequent.
                proptest::collection::vec(
                    prop_oneof![Just(0.0), (-3i32..4).prop_map(f64::from)],
                    n,
                ),
                proptest::collection::vec(0u8..3, n),
                proptest::collection::vec(0u16..3, n),
                0u32..n as u32,
            )
        })
    }

    fn strat(x: &[f64], g: &[u8], q: &[u16], k: u32) -> u64 {
        let tr = RankedTrace::new(x).unwrap();
        let gr = Grouping::new(g.to_vec(), q.to_vec(), 3);
        two_u(&tr, &gr, k, &mut RankScratch::default())
    }

    proptest! {
        #[test]
        fn equals_the_pairwise_definition((x, g, q, k) in data()) {
            prop_assert_eq!(strat(&x, &g, &q, k), brute(&x, &g, &q, k as usize));
            let one = vec![0u16; x.len()];
            prop_assert_eq!(go(&x, &g, k), brute(&x, &g, &one, k as usize));
        }

        #[test]
        fn a_shift_equals_the_rolled_trace((x, g, q, k) in data()) {
            let n = x.len();
            let rolled: Vec<f64> = (0..n).map(|t| x[(t + n - k as usize) % n]).collect();
            prop_assert_eq!(strat(&x, &g, &q, k), strat(&rolled, &g, &q, 0));
        }

        #[test]
        fn swapping_the_groups_complements((x, g, q, k) in data()) {
            let swapped: Vec<u8> = g
                .iter()
                .map(|&c| match c { POS => NEG, NEG => POS, o => o })
                .collect();
            let total = strat(&x, &g, &q, k) + strat(&x, &swapped, &q, k);
            prop_assert_eq!(total, Grouping::new(g, q, 3).pairs2());
        }

        #[test]
        fn auroc_is_invariant_to_monotone_maps((x, g, q, k) in data()) {
            let mapped: Vec<f64> = x.iter().map(|&v| 3.0 * v * v * v + 1.0).collect();
            prop_assert_eq!(strat(&x, &g, &q, k), strat(&mapped, &g, &q, k));
        }
    }
}
