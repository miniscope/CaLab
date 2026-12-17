use super::*;
use crate::params::auroc::{AurocNull, AurocTail, MixedBinsPolicy, OverlapPolicy};
use crate::params::MinShiftRule;
use crate::sim_states::{simulate_states, StateCellGroup, StateSession, StateSimSpec};
use proptest::prelude::*;

fn names(k: usize) -> Vec<String> {
    (0..k).map(|i| format!("s{i}")).collect()
}

fn params(n_shuffles: u32) -> CabanaParams {
    let mut p = CabanaParams::default();
    p.null.n_shuffles = n_shuffles;
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 10.0;
    p
}

fn group(n: usize, state_gain: f64, speed_gain: f64) -> StateCellGroup {
    StateCellGroup {
        n,
        state: 1,
        state_gain,
        speed_gain,
    }
}

fn sim(seed: u64, groups: Vec<StateCellGroup>, speeds: Vec<f64>, duration_s: f64) -> StateSession {
    simulate_states(&StateSimSpec {
        seed,
        fs_hz: 10.0,
        duration_s,
        speed_mean_cm_s: speeds,
        groups,
        ..StateSimSpec::default()
    })
}

fn go(s: &StateSession, comps: &[Comparison], p: &CabanaParams) -> AurocResult {
    let nm = names(s.states.n_states);
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &nm,
        speed: Some(&s.speed_cm_s),
    };
    analyze(&input, comps, p, AUROC_ANALYSIS_ID, &mut |_| {
        Control::Continue
    })
    .unwrap()
}

/// 200 frames: state 1 on frames 60..140, state 0 on the rest.
fn one_bout() -> States {
    let n = 200;
    let mut member = vec![0u8; 2 * n];
    for t in 0..n {
        let s = usize::from((60..140).contains(&t));
        member[s * n + t] = 1;
    }
    States::new(2, member, vec![1; n]).unwrap()
}

fn run_on(
    activity: &[f64],
    states: &States,
    p: &CabanaParams,
    comps: &[Comparison],
) -> AurocResult {
    let nm = names(states.n_states);
    let input = AurocInput {
        activity,
        n_cells: activity.len() / states.n_frames,
        fs_hz: 10.0,
        states,
        state_names: &nm,
        speed: None,
    };
    analyze(&input, comps, p, AUROC_ANALYSIS_ID, &mut |_| {
        Control::Continue
    })
    .unwrap()
}

#[test]
fn known_answers_through_the_analysis() {
    let st = one_bout();
    let n = st.n_frames;
    let inside = |t: usize| (60..140).contains(&t);
    // Cell 0: 1 in state 1, 0 in state 0 (perfect separation).
    // Cell 1: the same value everywhere (all ties).
    // Cell 2: in state 1 the value 2, in state 0 alternately 1 and 3.
    let mut a = Vec::new();
    a.extend((0..n).map(|t| f64::from(u8::from(inside(t)))));
    a.extend(std::iter::repeat_n(7.0, n));
    a.extend((0..n).map(|t| {
        if inside(t) {
            2.0
        } else {
            (1 + 2 * (t % 2)) as f64
        }
    }));
    let mut p = params(99);
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 1.0;
    let r = run_on(
        &a,
        &st,
        &p,
        &[Comparison::VsRest(1), Comparison::Pair(0, 1)],
    );
    let vs = &r.comparisons[0];
    assert_eq!(vs.name, "s1 vs rest");
    assert_eq!((vs.n_pos, vs.n_neg), (80, 120));
    assert_eq!(vs.auroc, vec![1.0, 0.5, 0.5]);
    let pair = &r.comparisons[1];
    assert_eq!(pair.auroc, vec![0.0, 0.5, 0.5]);
    // Only the observed alignment separates the groups perfectly: the
    // two-sided p-value is its floor, 2 / (shuffles + 1). The all-ties cell
    // equals every null value: p = 1.
    assert_eq!(vs.p[0], 0.02);
    assert_eq!(vs.p[1], 1.0);
    assert_eq!(vs.selective[1], 0);
}

#[test]
fn a_pair_and_its_reverse_add_to_one() {
    let s = sim(1, vec![group(6, 2.0, 0.0)], vec![5.0, 5.0, 5.0], 300.0);
    let r = go(
        &s,
        &[Comparison::Pair(1, 2), Comparison::Pair(2, 1)],
        &params(19),
    );
    for c in 0..s.n_cells {
        let (a, b) = (r.comparisons[0].auroc[c], r.comparisons[1].auroc[c]);
        assert!((a + b - 1.0).abs() < 1e-15, "{a} + {b}");
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]
    #[test]
    fn a_shift_equals_the_rolled_activity_bit_for_bit(
        seed in 0u64..1000,
        shift_frac in 0.0f64..1.0,
    ) {
        let s = sim(seed, vec![group(3, 2.0, 1.0)], vec![3.0, 6.0, 4.0], 120.0);
        let n = s.states.n_frames;
        let comps = [Comparison::VsRest(1), Comparison::Pair(0, 2)];
        let g: Vec<_> = comps
            .iter()
            .map(|&c| Grouping::plain(groups(&s.states, c, crate::states::Overlap::Allow).unwrap().0))
            .collect();
        let k = ((shift_frac * n as f64) as usize).min(n - 1);
        let stat = AurocStatistic::new(&s.activity, s.n_cells, g.clone(), vec![true; 2]);
        let rolled: Vec<f64> = s
            .activity
            .chunks_exact(n)
            .flat_map(|row| (0..n).map(move |t| row[(t + n - k) % n]))
            .collect();
        let rstat = AurocStatistic::new(&rolled, s.n_cells, g, vec![true; 2]);
        let (mut a, mut b) = ([0.0; 2], [0.0; 2]);
        let (mut sa, mut sb) = (stat.scratch(), rstat.scratch());
        for c in 0..s.n_cells {
            stat.eval(c, k as u32, &mut sa, &mut a);
            rstat.eval(c, 0, &mut sb, &mut b);
            prop_assert_eq!(a[0].to_bits(), b[0].to_bits());
            prop_assert_eq!(a[1].to_bits(), b[1].to_bits());
        }
    }
}

#[test]
fn planted_state_cells_are_found_and_untuned_ones_mostly_not() {
    let s = sim(
        3,
        vec![
            group(30, 0.0, 0.0),
            group(10, 3.0, 0.0),
            group(10, -1.0, 0.0),
        ],
        vec![5.0, 5.0],
        900.0,
    );
    let r = go(&s, &[Comparison::VsRest(1)], &params(199));
    let c = &r.comparisons[0];
    let up = c.selective[30..40].iter().filter(|&&v| v == 1).count();
    let down = c.selective[40..].iter().filter(|&&v| v == -1).count();
    assert!(up >= 8, "{up} of 10 excited cells");
    assert!(down >= 6, "{down} of 10 suppressed cells");
    let fp = c.selective[..30].iter().filter(|&&v| v != 0).count();
    assert!(fp <= 2, "{fp} of 30 untuned cells");
    // The corrected magnitude is near 0 for untuned cells and clearly above it for tuned ones.
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let m = &c.corrected_magnitude;
    assert!(mean(&m[..30]).abs() < 0.02, "{}", mean(&m[..30]));
    assert!(mean(&m[30..40]) > 0.1, "{}", mean(&m[30..40]));
    assert!(c.null_sd.iter().all(|&v| v > 0.0));
}

#[test]
fn one_sided_tails_split_the_two_sided_test() {
    let s = sim(
        4,
        vec![group(6, 3.0, 0.0), group(6, -0.9, 0.0)],
        vec![5.0, 5.0],
        600.0,
    );
    let mut p = params(99);
    let two = go(&s, &[Comparison::VsRest(1)], &p);
    p.auroc.tail = AurocTail::Higher;
    let hi = go(&s, &[Comparison::VsRest(1)], &p);
    p.auroc.tail = AurocTail::Lower;
    let lo = go(&s, &[Comparison::VsRest(1)], &p);
    for c in 0..12 {
        let (t, h, l) = (
            two.comparisons[0].p[c],
            hi.comparisons[0].p[c],
            lo.comparisons[0].p[c],
        );
        assert!(
            h.min(l) <= t && t <= (2.0 * h.min(l)).min(1.0) + 1e-12,
            "{c}: {t} {h} {l}"
        );
    }
    assert!(hi.comparisons[0].p[..6].iter().all(|&v| v < 0.05));
    assert!(lo.comparisons[0].p[6..].iter().all(|&v| v < 0.05));
    assert_eq!(two.comparisons[0].auroc, hi.comparisons[0].auroc);
}

#[test]
fn the_speed_confound_is_reported_and_flagged() {
    // Speed 4 vs 6 cm/s between the states: the groups' speeds differ.
    let s = sim(5, vec![group(2, 0.0, 6.0)], vec![4.0, 6.0], 600.0);
    let mut p = params(19);
    let c = &go(&s, &[Comparison::VsRest(1)], &p).comparisons[0];
    let d = c.speed_ks.unwrap();
    assert!(d > 0.1 && d <= 1.0, "{d}");
    assert!(c.speed_confound_warn);
    // The warning level is a setting; the distance does not depend on it.
    p.auroc.speed_confound_ks = 1.0;
    let c = &go(&s, &[Comparison::VsRest(1)], &p).comparisons[0];
    assert_eq!(c.speed_ks, Some(d));
    assert!(!c.speed_confound_warn);
    // Equal speeds: the distance is small and nothing is flagged.
    let eq = sim(5, vec![group(2, 0.0, 6.0)], vec![5.0, 5.0], 600.0);
    let c = &go(&eq, &[Comparison::VsRest(1)], &params(19)).comparisons[0];
    assert!(c.speed_ks.unwrap() < 0.1 && !c.speed_confound_warn);
    // Without a speed there is nothing to report.
    let nm = names(2);
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &nm,
        speed: None,
    };
    let r = analyze(
        &input,
        &[Comparison::VsRest(1)],
        &params(19),
        AUROC_ANALYSIS_ID,
        &mut |_| Control::Continue,
    )
    .unwrap();
    assert_eq!(r.comparisons[0].speed_ks, None);
    assert!(!r.comparisons[0].speed_confound_warn);
}

#[test]
fn speed_strata_remove_the_speed_confound() {
    // Cells follow speed only, and speed is higher in state 1: every call is
    // a false positive. Comparing only frames of similar speed removes them.
    let s = sim(0, vec![group(30, 0.0, 10.0)], vec![3.0, 7.0], 1200.0);
    let mut p = params(199);
    p.auroc.correction = Correction::None;
    let calls = |r: &AurocResult| r.comparisons[0].p.iter().filter(|&&v| v < 0.05).count();
    let plain = go(&s, &[Comparison::VsRest(1)], &p);
    p.auroc.speed_strata = true;
    let strat = go(&s, &[Comparison::VsRest(1)], &p);
    assert!(calls(&plain) >= 12, "plain: {}", calls(&plain));
    assert!(calls(&strat) <= 5, "stratified: {}", calls(&strat));
    let c = &strat.comparisons[0];
    assert!(c.n_pairs < u64::from(c.n_pos) * u64::from(c.n_neg));
    // A band wider than every speed is the plain auROC.
    p.auroc.speed_stratum_cm_s = 1e6;
    assert_eq!(
        go(&s, &[Comparison::VsRest(1)], &p).comparisons[0].auroc,
        plain.comparisons[0].auroc
    );
}

#[test]
fn speed_bands() {
    let (q, n) = speed_strata(&[0.0, 1.9, 2.0, f64::NAN, 7.5, -0.1], 2.0).unwrap();
    assert_eq!((q, n), (vec![1, 1, 2, 0, 4, 1], 5));
    assert!(speed_strata(&[1e9], 1e-3).is_err());
}

#[test]
fn a_progress_hook_does_not_change_the_result() {
    let s = sim(6, vec![group(4, 1.0, 2.0)], vec![3.0, 6.0, 5.0], 300.0);
    let comps = [Comparison::VsRest(0), Comparison::VsRest(1)];
    let p = params(49);
    let quiet = go(&s, &comps, &p);
    let nm = names(s.states.n_states);
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &nm,
        speed: Some(&s.speed_cm_s),
    };
    let mut last = (0, 0);
    let watched = analyze(&input, &comps, &p, AUROC_ANALYSIS_ID, &mut |pr| {
        last = (pr.done, pr.total);
        Control::Continue
    })
    .unwrap();
    // Debug text compares NaN with NaN, which `==` does not.
    assert_eq!(format!("{quiet:?}"), format!("{watched:?}"));
    assert_eq!(last.0, last.1);
    assert_eq!(last.1, 49);
}

#[test]
fn comparisons_share_one_plan() {
    let s = sim(6, vec![group(4, 1.0, 2.0)], vec![3.0, 6.0, 5.0], 300.0);
    let plain = go(
        &s,
        &[Comparison::VsRest(0), Comparison::VsRest(1)],
        &params(49),
    );
    assert_eq!(
        plain.comparisons[0].plan_hash,
        plain.comparisons[1].plan_hash
    );
}

#[test]
fn time_bins_equal_the_analysis_of_binned_input() {
    let s = sim(7, vec![group(4, 2.0, 0.0)], vec![5.0, 5.0], 300.0);
    let mut p = params(49);
    p.auroc.time_bin_s = 0.5;
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 10.0;
    let binned = go(&s, &[Comparison::VsRest(1)], &p);
    assert_eq!(binned.frames_per_bin, 5);
    // By hand: sum the activity, read the states per bin, no time bin. For
    // one behavior against the rest, leaving its mixed bins out is the same
    // as unscoring them.
    let (mut st, flagged) = bin_states(&s.states, 5, crate::rebin::MixedBins::DropMixed);
    let nb = st.n_frames;
    let any = (0..nb)
        .filter(|&b| flagged[b] == 1 || flagged[nb + b] == 1)
        .count();
    assert_eq!(binned.n_mixed_dropped as usize, any);
    let left = flagged[nb..].iter().filter(|&&f| f == 1).count();
    assert!(left > 0);
    assert_eq!(binned.comparisons[0].n_left_out as usize, left);
    for (sc, &f) in st.scored.iter_mut().zip(&flagged[nb..]) {
        *sc &= 1 - f;
    }
    let act = sum_bins(&s.activity, s.n_cells, 5);
    let sp = mean_bins(&s.speed_cm_s, 5);
    let nm = names(2);
    let input = AurocInput {
        activity: &act,
        n_cells: s.n_cells,
        fs_hz: 2.0,
        states: &st,
        state_names: &nm,
        speed: Some(&sp),
    };
    let mut q = p.clone();
    q.auroc.time_bin_s = 0.0;
    let by_hand = analyze(
        &input,
        &[Comparison::VsRest(1)],
        &q,
        AUROC_ANALYSIS_ID,
        &mut |_| Control::Continue,
    )
    .unwrap();
    let mut want = by_hand.comparisons;
    want[0].n_left_out = binned.comparisons[0].n_left_out;
    assert_eq!(binned.comparisons, want);
    assert_eq!(binned.min_shift_samples, 20);
    // A majority bin keeps every scored bin.
    p.auroc.mixed_bins = MixedBinsPolicy::Majority;
    let maj = go(&s, &[Comparison::VsRest(1)], &p);
    assert_eq!(maj.n_mixed_dropped, 0);
    let c = &maj.comparisons[0];
    assert_eq!(c.n_pos + c.n_neg, maj.n_samples);
    assert_eq!(c.n_left_out, 0);
}

#[test]
fn undefined_comparisons_and_non_finite_cells_are_nan() {
    let mut s = sim(8, vec![group(3, 0.0, 0.0)], vec![5.0, 5.0], 200.0);
    s.activity[5] = f64::NAN;
    let mut p = params(19);
    let r = go(&s, &[Comparison::VsRest(1)], &p);
    let c = &r.comparisons[0];
    assert!(c.auroc[0].is_nan() && c.p[0].is_nan() && c.selective[0] == 0);
    assert!(c.auroc[1].is_finite());
    p.auroc.min_group_s = 1e6;
    let r = go(&s, &[Comparison::VsRest(1)], &p);
    assert!(!r.comparisons[0].defined);
    assert!(r.comparisons[0].auroc.iter().all(|v| v.is_nan()));
}

#[test]
fn bad_inputs_are_errors() {
    let s = sim(9, vec![group(2, 0.0, 0.0)], vec![5.0, 5.0], 120.0);
    let nm = names(2);
    let mut input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &nm,
        speed: None,
    };
    let mut p = params(19);
    let c = [Comparison::VsRest(0)];
    let e = |i: &AurocInput<'_>, p: &CabanaParams| {
        analyze(i, &c, p, AUROC_ANALYSIS_ID, &mut |_| Control::Continue)
    };
    p.auroc.speed_strata = true;
    assert!(
        matches!(e(&input, &p), Err(AurocError::Input(_))),
        "no speed"
    );
    p.auroc.speed_strata = false;
    p.auroc.speed_confound_ks = 2.0;
    assert!(matches!(e(&input, &p), Err(AurocError::Input(_))));
    p.auroc.speed_confound_ks = 0.1;
    p.auroc.speed_stratum_cm_s = 0.0;
    assert!(matches!(e(&input, &p), Err(AurocError::Input(_))));
    p.auroc.speed_stratum_cm_s = 2.0;
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 1e6;
    assert!(matches!(e(&input, &p), Err(AurocError::Plan(_))));
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 10.0;
    p.auroc.time_bin_s = 1e6;
    assert!(matches!(e(&input, &p), Err(AurocError::Rebin(_))));
    p.auroc.time_bin_s = 0.0;
    p.auroc.overlap = OverlapPolicy::Error;
    assert!(e(&input, &p).is_ok(), "exclusive states never overlap");
    input.n_cells = 3;
    assert!(matches!(e(&input, &p), Err(AurocError::Input(_))));
    assert_eq!(
        analyze(
            &AurocInput {
                n_cells: 2,
                ..input
            },
            &c,
            &p,
            2,
            &mut |_| Control::Cancel
        ),
        Err(AurocError::Cancelled)
    );
    p.auroc.pairs = vec![["s0".into(), "nope".into()]];
    assert!(comparisons_of(&p, &nm).is_err());
    p.auroc.pairs = vec![["s1".into(), "s0".into()]];
    assert_eq!(
        comparisons_of(&p, &nm).unwrap(),
        vec![
            Comparison::VsRest(0),
            Comparison::VsRest(1),
            Comparison::Pair(1, 0)
        ]
    );
}

#[test]
fn every_correction_runs() {
    let s = sim(
        10,
        vec![group(6, 0.0, 0.0), group(4, 2.0, 0.0)],
        vec![5.0, 5.0],
        600.0,
    );
    let mut p = params(99);
    let mut out = Vec::new();
    for c in [
        Correction::None,
        Correction::BenjaminiHochberg,
        Correction::Bonferroni,
    ] {
        p.auroc.correction = c;
        out.push(go(&s, &[Comparison::VsRest(1)], &p).comparisons.remove(0));
    }
    assert_eq!(out[0].p, out[2].p);
    for c in 0..10 {
        assert!(out[1].p_adj[c] >= out[0].p_adj[c]);
    }
}

#[test]
fn the_speed_matched_null_keeps_balanced_shifts_and_skips_what_it_cannot_match() {
    let mut p = params(199);
    p.auroc.correction = Correction::None;
    p.auroc.null = AurocNull::SpeedMatched;
    // Equal speeds in both states: every shift is balanced enough, and the
    // test is the circular-shift test.
    let s = sim(0, vec![group(30, 1.0, 10.0)], vec![4.0, 5.0], 1200.0);
    let m = go(&s, &[Comparison::VsRest(1)], &p);
    let sm = m.speed_match.as_ref().unwrap();
    assert_eq!((sm.acceptance_rate, sm.unmatched.len()), (1.0, 0));
    assert!(sm.balance_max <= p.auroc.speed_balance_tolerance);
    p.auroc.null = AurocNull::Circular;
    assert_eq!(
        go(&s, &[Comparison::VsRest(1)], &p).comparisons[0].p,
        m.comparisons[0].p
    );
    // Speed set by the state (3 vs 7 cm/s): within 0.1 no shift balances
    // either state, so the comparison is not tested.
    let s = sim(0, vec![group(30, 0.0, 10.0)], vec![3.0, 7.0], 1200.0);
    p.auroc.null = AurocNull::SpeedMatched;
    p.auroc.speed_balance_tolerance = 0.1;
    let m = go(&s, &[Comparison::VsRest(1), Comparison::VsRest(0)], &p);
    assert_eq!(m.speed_match.unwrap().unmatched, vec!["s0", "s1"]);
    for c in &m.comparisons {
        assert!(c.speed_unmatched && !c.defined && c.p.iter().all(|v| v.is_nan()));
    }
    // Between them: some shifts pass, but fewer distinct ones than the
    // shuffles, so the states are left out and not tested; a floor of 1
    // tests it.
    p.auroc.speed_balance_tolerance = 0.35;
    let m = go(&s, &[Comparison::VsRest(1)], &p);
    let sm = m.speed_match.unwrap();
    assert!(!sm.too_few_shifts && !sm.unmatched.is_empty());
    assert!(m.comparisons[0].speed_unmatched && !m.comparisons[0].defined);
    p.auroc.speed_match_min_distinct = 1;
    let m = go(&s, &[Comparison::VsRest(1)], &p);
    assert!(!m.speed_match.unwrap().too_few_shifts && m.comparisons[0].defined);
    p.auroc.speed_match_min_distinct = 1000;
    // A behavior with less scored time than the minimum is not tested.
    p.auroc.speed_balance_tolerance = 0.5;
    p.auroc.speed_match_min_s = 1e5;
    let m = go(&s, &[Comparison::VsRest(1)], &p);
    assert_eq!(m.speed_match.unwrap().unmatched, vec!["s0", "s1"]);
    assert!(m.comparisons[0].speed_unmatched && !m.comparisons[0].defined);
    p.auroc.speed_match_min_s = 1.0;
    // Without the speed there is nothing to match.
    let nm = names(s.states.n_states);
    let input = AurocInput {
        activity: &s.activity,
        n_cells: s.n_cells,
        fs_hz: s.fs_hz,
        states: &s.states,
        state_names: &nm,
        speed: None,
    };
    assert!(analyze(
        &input,
        &[Comparison::VsRest(1)],
        &p,
        AUROC_ANALYSIS_ID,
        &mut |_| { Control::Continue }
    )
    .is_err());
}

#[test]
fn the_bout_shuffle_finds_state_cells_and_reports_its_bouts() {
    let s = sim(
        3,
        vec![group(10, 0.0, 0.0), group(10, 2.0, 0.0)],
        vec![5.0, 5.0],
        600.0,
    );
    let mut p = params(199);
    p.auroc.correction = Correction::None;
    p.auroc.null = AurocNull::BoutShuffle;
    let r = go(&s, &[Comparison::VsRest(1)], &p);
    let b = r.bout_shuffle.as_ref().unwrap();
    assert!(b.n_moved > 10 && b.gap_samples == 20, "{b:?}");
    let c = &r.comparisons[0];
    let called = |cells: std::ops::Range<usize>| cells.filter(|&i| c.p[i] < 0.05).count();
    assert!(called(10..20) >= 9, "tuned: {}", called(10..20));
    assert!(called(0..10) <= 2, "untuned: {}", called(0..10));
    // The observed auROC does not depend on the null; the plan is replayable.
    p.auroc.null = AurocNull::Circular;
    let circ = go(&s, &[Comparison::VsRest(1)], &p);
    assert_eq!(circ.comparisons[0].auroc, c.auroc);
    assert!(circ.bout_shuffle.is_none());
    p.auroc.null = AurocNull::BoutShuffle;
    assert_eq!(go(&s, &[Comparison::VsRest(1)], &p).comparisons[0].p, c.p);
}

#[test]
fn tied_pairs_counts_equal_values_within_strata() {
    use crate::kernels::rank::{NEG, POS};
    // The framework's case: in 0, 0, 1 and out 0, 0, 2 give 4 tied pairs of 9.
    let x = [0.0, -0.0, 1.0, 0.0, 0.0, 2.0];
    let code = vec![POS, POS, POS, NEG, NEG, NEG];
    assert_eq!(tied_pairs(&x, &Grouping::plain(code.clone())), 4.0 / 9.0);
    // With strata only pairs within a stratum count: 1 of 1 and 1 of 4.
    let g = Grouping::new(code, vec![0, 1, 1, 0, 1, 1], 2);
    assert_eq!(tied_pairs(&x, &g), 2.0 / 5.0);
    assert!(tied_pairs(&[f64::NAN; 6], &g).is_nan());
}
