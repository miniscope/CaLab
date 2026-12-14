use super::*;
use crate::rng::{stream, StreamKind};

fn states(n_states: usize, rows: &[&str], scored: &str) -> States {
    let n = scored.len();
    let mut member = vec![0u8; n_states * n];
    for (s, row) in rows.iter().enumerate() {
        for (t, c) in row.chars().enumerate() {
            member[s * n + t] = u8::from(c == '1');
        }
    }
    let scored = scored.chars().map(|c| u8::from(c == '1')).collect();
    States::new(n_states, member, scored).unwrap()
}

fn bools(s: &str) -> Vec<bool> {
    s.chars().map(|c| c == '1').collect()
}

#[test]
fn dilation_and_free_onsets_of_known_cases() {
    let mut out = Vec::new();
    dilate(&bools("0001000010"), 2, &mut out);
    assert_eq!(out, bools("0111111111"));
    dilate(&bools("1000000001"), 2, &mut out);
    assert_eq!(out, bools("1110000111"));
    dilate(&bools("0000"), 3, &mut out);
    assert_eq!(out, bools("0000"));
    let mut st = Vec::new();
    free_starts(&bools("1101111011"), 3, &mut st);
    assert_eq!(st, vec![3, 4]);
    free_starts(&bools("111"), 4, &mut st);
    assert!(st.is_empty());
}

#[test]
fn surrogates_keep_bout_lengths_and_stay_in_scored_frames() {
    let s = states(
        2,
        &[
            "0011100000001100000000000000",
            "0000000110000000000111100000",
        ],
        "1111111111111111111111111100",
    );
    let p = BoutPlan::new(&stream(4, 2, StreamKind::BoutPlacement), &s, 1, 50);
    assert!(p.exclusive && p.fixed.is_empty());
    assert_eq!(
        p.moved.iter().map(|b| b.len).collect::<Vec<_>>(),
        [4, 3, 2, 2]
    );
    assert_eq!(p.n_overlapped, 0);
    for i in 0..p.n_shuffles() {
        let q = p.states_of(i, &s);
        for st in 0..2 {
            let mut want: Vec<usize> = p
                .moved
                .iter()
                .filter(|b| b.state == st)
                .map(|b| b.len)
                .collect();
            let mut got: Vec<usize> = runs((0..q.n_frames).map(|t| q.holds(st, t)))
                .iter()
                .map(|r| r.1)
                .collect();
            want.sort_unstable();
            got.sort_unstable();
            // Placed a frame apart, bouts never merge.
            assert_eq!(got, want, "surrogate {i}, state {st}");
        }
        assert!((0..q.n_frames).all(|t| q.count_at(t) <= 1));
        assert!((26..28).all(|t| q.count_at(t) == 0));
    }
    // Replayable: the same stream gives the same plan.
    let again = BoutPlan::new(&stream(4, 2, StreamKind::BoutPlacement), &s, 1, 50);
    assert_eq!(again.hash(), p.hash());
}

#[test]
fn a_mostly_unscored_bout_stays() {
    // State 0's second bout is mostly unscored and stays; the other two move.
    let s = states(2, &["1100000000111", "0000111111000"], "1111111111000");
    let p = BoutPlan::new(&stream(1, 2, StreamKind::BoutPlacement), &s, 0, 20);
    assert_eq!(
        p.fixed,
        vec![BoutRun {
            state: 0,
            start: 10,
            len: 3
        }]
    );
    assert_eq!(p.moved.len(), 2);
    let q = p.states_of(0, &s);
    assert!((10..13).all(|t| q.holds(0, t)));
}

#[test]
fn overlapping_states_get_their_own_occupancy() {
    let s = states(2, &["0111000000", "0011100000"], "1111111111");
    let p = BoutPlan::new(&stream(2, 2, StreamKind::BoutPlacement), &s, 0, 30);
    assert!(!p.exclusive);
    for i in 0..30 {
        let q = p.states_of(i, &s);
        assert_eq!((0..10).filter(|&t| q.holds(0, t)).count(), 3);
        assert_eq!((0..10).filter(|&t| q.holds(1, t)).count(), 3);
    }
}

#[test]
fn a_crowded_bout_overlaps_within_the_scored_span() {
    // Bouts of 6 and 5 (4 of its 5 frames scored) in 10 scored frames: once
    // the 6 is placed the 5 never fits, so every surrogate overlaps.
    let s = states(2, &["111111000000", "000000111110"], "111111111100");
    let p = BoutPlan::new(&stream(3, 2, StreamKind::BoutPlacement), &s, 0, 40);
    assert!(p.exclusive && p.fixed.is_empty());
    assert_eq!(p.n_overlapped, 40);
    for i in 0..40 {
        let (a, b) = (p.onsets[2 * i] as usize, p.onsets[2 * i + 1] as usize);
        assert!(a <= 4 && b <= 5, "{a} {b}");
        // The later bout overwrites the earlier one where they overlap.
        let q = p.states_of(i, &s);
        assert_eq!((0..12).filter(|&t| q.holds(1, t)).count(), 5);
        assert!((0..12).all(|t| q.count_at(t) <= 1));
    }
}

#[test]
fn states_overlapping_only_where_nothing_is_scored_stay_apart() {
    let s = states(2, &["1110000000", "0011100000"], "0001111111");
    let p = BoutPlan::new(&stream(4, 2, StreamKind::BoutPlacement), &s, 0, 30);
    assert!(p.exclusive);
    for i in 0..30 {
        let q = p.states_of(i, &s);
        assert!((0..10).all(|t| q.scored[t] == 0 || q.count_at(t) <= 1));
    }
}
