//! Known-answer, property and planted-effect tests of the PETH analysis.

use proptest::prelude::*;

use super::*;
use crate::params::peth::{Direction, Overlap};
use crate::params::MinShiftRule;
use crate::simulate::{ActivityKind, Regime};
use crate::simulate_events::{simulate_events, EventSimSpec, ResponseGroup};

/// Frame times of `n` frames at `fs` Hz.
fn times(n: usize, fs: f64) -> Vec<f64> {
    (0..n).map(|t| t as f64 / fs).collect()
}

/// The windows and event rules these tests were written for, kept fixed so
/// a change of the defaults does not change what they check: 5 s before and
/// after, baseline [-2, 0) s, response [0, 2) s, at least 5 events, no
/// shortest epoch.
fn peth() -> Peth {
    Peth {
        pre_s: 5.0,
        post_s: 5.0,
        baseline_start_s: -2.0,
        baseline_end_s: 0.0,
        response_start_s: 0.0,
        response_end_s: 2.0,
        min_events: 5,
        min_epoch_s: 0.0,
        ..Peth::default()
    }
}

/// 10 Hz; the windows of [`peth`]; 1-frame bins; 199 shuffles.
fn params() -> CabanaParams {
    let mut p = CabanaParams::default();
    p.null.n_shuffles = 199;
    p.peth = Peth {
        bin_s: 0.1,
        ..peth()
    };
    p
}

fn go(
    activity: &[f64],
    n_cells: usize,
    neural_t: &[f64],
    events_s: &[f64],
    p: &CabanaParams,
) -> PethResult {
    analyze(
        &PethInput {
            activity,
            n_cells,
            neural_t,
            events_s,
        },
        p,
        PETH_ANALYSIS_ID,
        &mut |_| Control::Continue,
    )
    .unwrap()
}

#[test]
fn the_analysis_id_is_pinned() {
    assert_eq!(PETH_ANALYSIS_ID, 3);
}

#[test]
fn a_constant_response_gives_the_exact_curve_and_statistic() {
    let n = 3000;
    let t = times(n, 10.0);
    let events: Vec<f64> = (1..10).map(|k| 30.0 * f64::from(k)).collect();
    let mut x = vec![0.5; n];
    for &e in &events {
        let f = (e * 10.0) as usize;
        for v in &mut x[f..f + 20] {
            *v += 2.0;
        }
    }
    let r = go(&x, 1, &t, &events, &params());
    assert!(r.enough_events);
    assert_eq!(r.event_frames.len(), 9);
    assert_eq!((r.n_outside, r.n_edge, r.n_overlap), (0, 0, 0));
    assert_eq!(r.response, vec![2.0]);
    let nb = r.geometry.n_bins();
    assert_eq!(nb, 100);
    for b in 0..nb {
        let want = if (50..70).contains(&b) { 2.0 } else { 0.0 };
        assert_eq!(r.curve[b], want, "bin {b}");
        assert_eq!(r.curve_sem[b], 0.0, "bin {b}");
    }
    assert_eq!(r.bin_times_s[50], 0.0);
    assert!((r.bin_times_s[0] + 5.0).abs() < 1e-9);
    assert!(r.response_p[0] <= 2.0 / 200.0, "{}", r.response_p[0]);
    assert!(r.responsive[0]);
    // Equal differences: no spread, so the studentised value is the largest
    // finite number and ranks above every null value.
    assert_eq!(r.response_t, vec![f64::MAX]);
    assert_eq!(r.trial_diffs, vec![2.0; 9]);
    assert_eq!(r.latency_s[0], 0.0);
    assert_eq!(r.latency_sign[0], 1);
}

#[test]
fn zero_response_ties_with_every_null_value() {
    let n = 3000;
    let t = times(n, 10.0);
    let events: Vec<f64> = (1..10).map(|k| 30.0 * f64::from(k)).collect();
    let x = vec![1.0; n];
    let r = go(&x, 1, &t, &events, &params());
    assert_eq!(r.response, vec![0.0]);
    assert_eq!(r.response_t, vec![0.0]);
    assert_eq!(r.response_p, vec![1.0]);
    assert_eq!(r.response_null_mean, vec![0.0]);
    assert_eq!(r.response_null_sd, vec![0.0]);
    assert!(r.curve.iter().all(|&v| v == 0.0));
    assert!(r.latency_s[0].is_nan());
    // Every surrogate's studentised curve is 0, so the threshold is 0 and
    // nothing lies strictly beyond it.
    assert_eq!(r.sim_threshold[0], 0.0);
}

#[test]
fn untuned_cells_give_a_null_centred_statistic() {
    let sim = simulate_events(&EventSimSpec {
        seed: 3,
        duration_s: 900.0,
        regime: Regime::Poisson,
        base_rate_hz: 1.0,
        groups: vec![ResponseGroup {
            n: 60,
            gain: 0.0,
            latency_s: 0.0,
            duration_s: 0.0,
        }],
        ..EventSimSpec::default()
    });
    let r = go(
        &sim.activity,
        sim.n_cells,
        &sim.neural_t,
        &sim.events_s,
        &params(),
    );
    let z: Vec<f64> = (0..sim.n_cells)
        .map(|c| (r.response[c] - r.response_null_mean[c]) / r.response_null_sd[c])
        .collect();
    let mean_z = z.iter().sum::<f64>() / z.len() as f64;
    // 60 cells sharing events: a loose bound on the mean standardised value.
    assert!(mean_z.abs() < 0.5, "{mean_z}");
    for c in 0..sim.n_cells {
        assert!(r.response_null_mean[c].abs() < 0.5 * r.response_null_sd[c]);
    }
}

#[test]
fn planted_excited_and_inhibited_cells_are_found_with_their_latency() {
    let mk = |gain| ResponseGroup {
        n: 5,
        gain,
        latency_s: 0.5,
        duration_s: 1.5,
    };
    let sim = simulate_events(&EventSimSpec {
        seed: 1,
        duration_s: 900.0,
        regime: Regime::Poisson,
        base_rate_hz: 3.0,
        base_rate_log_sd: 0.0,
        groups: vec![mk(4.0), mk(-0.9)],
        activity: ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        ..EventSimSpec::default()
    });
    let mut p = params();
    p.peth.bin_s = 0.2;
    let r = go(&sim.activity, sim.n_cells, &sim.neural_t, &sim.events_s, &p);
    for c in 0..5 {
        assert!(r.responsive[c] && r.response[c] > 0.0, "excited {c}");
        assert_eq!(r.latency_sign[c], 1);
        assert!((0.2..=0.8).contains(&r.latency_s[c]), "{}", r.latency_s[c]);
    }
    for c in 5..10 {
        assert!(r.responsive[c] && r.response[c] < 0.0, "inhibited {c}");
        assert_eq!(r.latency_sign[c], -1);
        assert!((0.2..=1.2).contains(&r.latency_s[c]), "{}", r.latency_s[c]);
    }
    // One-sided tests see only their own direction.
    p.peth.direction = Direction::Excited;
    let up = go(&sim.activity, sim.n_cells, &sim.neural_t, &sim.events_s, &p);
    assert!((0..5).all(|c| up.responsive[c]));
    assert!((5..10).all(|c| up.response_p[c] > 0.5 && up.latency_sign[c] != -1));
}

#[test]
fn the_difference_statistic_tests_the_response_itself() {
    let sim = simulate_events(&EventSimSpec {
        seed: 2,
        duration_s: 600.0,
        regime: Regime::Poisson,
        base_rate_hz: 3.0,
        base_rate_log_sd: 0.0,
        // Four responding cells and four untuned ones, whose p-values differ
        // between the two statistics.
        groups: [4.0, 0.0]
            .map(|gain| ResponseGroup {
                n: 4,
                gain,
                latency_s: 0.5,
                duration_s: 1.5,
            })
            .to_vec(),
        activity: ActivityKind::Calcium {
            decay_s: 0.6,
            noise_sd: 0.2,
        },
        ..EventSimSpec::default()
    });
    let mut p = params();
    let t = go(&sim.activity, sim.n_cells, &sim.neural_t, &sim.events_s, &p);
    p.peth.statistic = crate::params::peth::PethStatistic::Difference;
    let d = go(&sim.activity, sim.n_cells, &sim.neural_t, &sim.events_s, &p);
    // Same values reported, the same shifts; only the tested value changes.
    assert_eq!((&t.response, &t.response_t), (&d.response, &d.response_t));
    assert!((0..4).all(|c| d.responsive[c] && d.response[c] > 0.0));
    assert_ne!(t.response_p, d.response_p);
}

#[test]
fn the_event_plan_keeps_the_events_the_analysis_keeps() {
    let n = 3000;
    let t = times(n, 10.0);
    // Outside, past the start edge, overlapping, kept, past the end edge.
    let events = [-5.0, 2.0, 50.0, 52.0, 120.0, 180.0, 298.0, 400.0];
    for overlap in [Overlap::Drop, Overlap::Keep] {
        let mut p = params();
        p.peth.overlap = overlap;
        let r = go(&vec![1.0; n], 1, &t, &events, &p);
        let plan = plan_events(&events, &t, &p.peth).unwrap();
        assert_eq!(plan.kept, r.event_frames);
        assert_eq!(
            (plan.n_outside, plan.n_edge, plan.n_overlap),
            (r.n_outside, r.n_edge, r.n_overlap)
        );
        assert_eq!(plan.enough_events, r.enough_events);
        assert_eq!(plan.aligned, vec![20, 500, 520, 1200, 1800, 2980]);
    }
}

#[test]
fn a_cell_does_not_depend_on_the_other_cells() {
    let sim = simulate_events(&EventSimSpec {
        seed: 5,
        duration_s: 300.0,
        ..EventSimSpec::default()
    });
    let n = sim.neural_t.len();
    let all = go(
        &sim.activity,
        sim.n_cells,
        &sim.neural_t,
        &sim.events_s,
        &params(),
    );
    let c = 23;
    let one = go(
        &sim.activity[c * n..(c + 1) * n],
        1,
        &sim.neural_t,
        &sim.events_s,
        &params(),
    );
    let nb = all.geometry.n_bins();
    assert_eq!(one.plan_hash, all.plan_hash);
    assert_eq!(one.response_p[0].to_bits(), all.response_p[c].to_bits());
    assert_eq!(one.curve[..], all.curve[c * nb..(c + 1) * nb]);
    assert_eq!(one.band_hi[..], all.band_hi[c * nb..(c + 1) * nb]);
    assert_eq!(one.sim_threshold[0], all.sim_threshold[c]);
}

#[test]
fn a_non_finite_sample_makes_its_cell_undefined() {
    let n = 3000;
    let t = times(n, 10.0);
    let events: Vec<f64> = (1..10).map(|k| 30.0 * f64::from(k)).collect();
    let mut x = vec![1.0; 2 * n];
    x[17] = f64::NAN;
    let r = go(&x, 2, &t, &events, &params());
    assert!(r.response[0].is_nan() && r.response_p[0].is_nan());
    assert!(!r.responsive[0]);
    assert_eq!(r.response[1], 0.0);
}

#[test]
fn too_few_events_leave_everything_undefined() {
    let n = 3000;
    let t = times(n, 10.0);
    let r = go(&vec![1.0; n], 1, &t, &[100.0, 200.0], &params());
    assert!(!r.enough_events);
    assert_eq!(r.plan_hash, 0);
    assert!(r.response[0].is_nan() && r.curve.iter().all(|v| v.is_nan()));
}

#[test]
fn a_shift_shorter_than_the_window_is_refused() {
    let mut p = params();
    p.null.min_shift_rule = MinShiftRule::Fixed;
    p.null.min_shift_s = 9.0;
    let t = times(3000, 10.0);
    let e = analyze(
        &PethInput {
            activity: &vec![0.0; 3000],
            n_cells: 1,
            neural_t: &t,
            events_s: &[100.0],
        },
        &p,
        PETH_ANALYSIS_ID,
        &mut |_| Control::Continue,
    )
    .unwrap_err();
    assert!(e.to_string().contains("min_shift_s"), "{e}");
}

#[test]
fn bad_windows_are_refused() {
    let t = times(3000, 10.0);
    let input = PethInput {
        activity: &[0.0; 3000],
        n_cells: 1,
        neural_t: &t,
        events_s: &[100.0],
    };
    let mut p = params();
    p.peth.response_end_s = 6.0;
    assert!(matches!(
        analyze(&input, &p, 3, &mut |_| Control::Continue),
        Err(PethError::Params(_))
    ));
    let mut p = params();
    p.peth.baseline_start_s = -0.01;
    p.peth.baseline_end_s = 0.0;
    assert!(analyze(&input, &p, 3, &mut |_| Control::Continue)
        .unwrap_err()
        .to_string()
        .contains("shorter than one frame"));
}

#[test]
fn events_go_to_the_nearest_frame_and_outside_ones_are_counted() {
    let t = times(10, 2.0); // 0, 0.5, ..., 4.5
    let a = align_events(&[0.2, 0.25, -0.25, -0.26, 4.74, 4.75, f64::NAN, 3.1], &t).unwrap();
    // 0.2 -> 0; 0.25 (halfway) -> 1; -0.25 -> 0; 4.74 -> 9; 3.1 -> 6.
    assert_eq!(a.frames, vec![0, 0, 1, 6, 9]);
    assert_eq!(a.n_outside, 3);
}

#[test]
fn edge_and_overlap_rules_drop_and_count() {
    let p = Peth {
        bin_s: 0.1,
        ..peth()
    };
    let g = Geometry::new(&p, 10.0).unwrap();
    assert_eq!((g.start(), g.len()), (-50, 100));
    let frames = [10, 100, 150, 199, 400, 990];
    let s = select_events(&frames, 1000, &g, Overlap::Drop);
    assert_eq!(s.frames, vec![100, 400]);
    assert_eq!((s.n_edge, s.n_overlap), (2, 2));
    let s = select_events(&frames, 1000, &g, Overlap::Keep);
    assert_eq!(s.frames, vec![100, 150, 199, 400]);
    assert_eq!((s.n_edge, s.n_overlap), (2, 0));
    // Windows that touch without sharing a frame are both kept.
    let s = select_events(&[100, 200], 1000, &g, Overlap::Drop);
    assert_eq!(s.frames, vec![100, 200]);
}

#[test]
fn bins_fit_inside_the_event_window_from_the_event_frame() {
    // 15 Hz, 0.1 s bins -> 2 frames; 5 s -> 75 frames -> 37 whole bins each side.
    let g = Geometry::new(&peth(), 15.0).unwrap();
    assert_eq!((g.pre_frames, g.post_frames, g.bin_frames), (75, 75, 2));
    assert_eq!((g.n_pre_bins, g.n_post_bins), (37, 37));
    assert_eq!((g.start(), g.len()), (-75, 150));
    assert_eq!(g.baseline, (-30, 0));
    assert_eq!(g.response, (0, 30));
    let bt = g.bin_times_s(15.0);
    assert_eq!(bt[37], 0.0);
    assert!((bt[0] + 74.0 / 15.0).abs() < 1e-12);
    // The bin width changes neither the event window nor the kept events.
    let wide = Geometry::new(
        &Peth {
            bin_s: 0.7,
            ..peth()
        },
        15.0,
    )
    .unwrap();
    assert_eq!((wide.start(), wide.len()), (g.start(), g.len()));
    let frames = [80, 150, 220, 1400];
    assert_eq!(
        select_events(&frames, 1500, &g, Overlap::Drop),
        select_events(&frames, 1500, &wide, Overlap::Drop)
    );
}

#[test]
fn label_and_epoch_events() {
    let t = times(9, 1.0);
    let on = [1, 1, 0, 0, 1, 1, 1, 0, 1];
    let found = |times_s: Vec<f64>, n_short, n_close| FoundEvents {
        times_s,
        n_short,
        n_close,
    };
    let label =
        |edge, min_epoch_s, min_gap_s| label_events(&on, &t, edge, min_epoch_s, min_gap_s).unwrap();
    assert_eq!(label(Edge::Onset, 0.0, 0.0), found(vec![4.0, 8.0], 0, 0));
    assert_eq!(label(Edge::Offset, 0.0, 0.0), found(vec![2.0, 7.0], 0, 0));
    assert_eq!(label(Edge::Onset, 2.5, 0.0), found(vec![4.0], 1, 0));
    // The run at 4 s starts 2 s after the first ended; the run at 8 s, 1 s
    // after the second.
    assert_eq!(label(Edge::Onset, 0.0, 1.5), found(vec![4.0], 0, 1));
    assert_eq!(label(Edge::Onset, 0.0, 2.0), found(vec![4.0], 0, 1));
    assert_eq!(label(Edge::Offset, 0.0, 2.5), found(vec![2.0], 0, 1));
    let epochs = |starts: &[f64], stops: &[f64], edge, min_epoch_s, min_gap_s| {
        epoch_events(starts, stops, edge, min_epoch_s, min_gap_s).unwrap()
    };
    assert_eq!(
        epochs(&[1.0, 5.0, 9.0], &[2.0, 5.5, 12.0], Edge::Onset, 0.75, 0.0),
        found(vec![1.0, 9.0], 1, 0)
    );
    assert_eq!(
        epochs(&[1.0, 5.0], &[2.0, 5.5], Edge::Offset, 0.0, 0.0).times_s,
        vec![2.0, 5.5]
    );
    // Unordered: the epoch at 4.5 s starts 0.5 s after [3, 4) ended; that
    // short one still counts as the previous epoch.
    assert_eq!(
        epochs(&[4.5, 1.0, 3.0], &[7.0, 2.5, 4.0], Edge::Onset, 1.5, 1.0),
        found(vec![1.0], 1, 1)
    );
    // An epoch inside a longer one overlaps it: a negative gap.
    assert_eq!(
        epochs(&[0.0, 2.0], &[10.0, 4.0], Edge::Onset, 0.0, 1.0),
        found(vec![0.0], 0, 1)
    );
    assert!(epoch_events(&[2.0], &[1.0], Edge::Onset, 0.0, 0.0).is_err());
    assert!(label_events(&[1, 0], &t, Edge::Onset, 0.0, 0.0).is_err());
}

#[test]
fn an_exactly_periodic_train_gives_its_period() {
    let n = 6000;
    let t = times(n, 10.0);
    let events: Vec<f64> = (1..15).map(|k| 40.0 * f64::from(k)).collect();
    let r = go(&vec![1.0; n], 1, &t, &events, &params());
    assert!(r.enough_events);
    assert!((r.period_s - 40.0).abs() < 1e-9, "{}", r.period_s);
    // Intervals of 74 and 75 frames: the events sit on whole frames.
    let events: Vec<f64> = (1..60).map(|k| f64::from(k) * 7.45).collect();
    let mut short = params();
    short.peth.pre_s = 3.0;
    short.peth.post_s = 3.0;
    short.peth.baseline_start_s = -1.5;
    short.peth.response_end_s = 1.5;
    let r = go(&vec![1.0; n], 1, &t, &events, &short);
    assert!((r.period_s - 7.45).abs() < 0.02, "{}", r.period_s);
}

#[test]
fn a_jittered_or_short_train_has_no_period() {
    let n = 6000;
    let t = times(n, 10.0);
    let mut events: Vec<f64> = (1..15).map(|k| 40.0 * f64::from(k)).collect();
    events[5] += 0.2;
    let r = go(&vec![1.0; n], 1, &t, &events, &params());
    assert!(r.enough_events && r.period_s.is_nan());
    assert!(period_s(&[100, 500], 10.0).is_nan());
    assert!(period_s(&[], 10.0).is_nan());
    assert_eq!(period_s(&[100, 500, 900], 10.0), 40.0);
    assert_eq!(period_s(&[100, 500, 901], 10.0), 40.05);
    assert!(period_s(&[100, 500, 902], 10.0).is_nan());
    // Too few kept events to analyse: undefined.
    let r = go(&vec![1.0; n], 1, &t, &[100.0, 200.0, 300.0], &params());
    assert!(!r.enough_events && r.period_s.is_nan());
}

#[test]
fn the_baseline_gap_is_the_time_between_the_windows() {
    let mut p = peth();
    assert_eq!(p.baseline_gap_s(), 0.0);
    p.baseline_start_s = -4.0;
    p.baseline_end_s = -1.0;
    assert_eq!(p.baseline_gap_s(), 1.0);
    p.baseline_end_s = 1.0;
    p.response_start_s = 0.0;
    assert_eq!(p.baseline_gap_s(), 0.0);
    let n = 3000;
    let t = times(n, 10.0);
    let mut cp = params();
    cp.peth.baseline_start_s = -3.0;
    cp.peth.baseline_end_s = -1.0;
    let events: Vec<f64> = (1..10).map(|k| 30.0 * f64::from(k)).collect();
    let r = go(&vec![1.0; n], 1, &t, &events, &cp);
    assert!((r.baseline_gap_s - 1.0).abs() < 1e-12);
    assert_eq!(
        go(&vec![1.0; n], 1, &t, &events, &params()).baseline_gap_s,
        0.0
    );
}

#[test]
fn a_progress_hook_does_not_change_the_result() {
    let sim = simulate_events(&EventSimSpec {
        duration_s: 300.0,
        ..EventSimSpec::default()
    });
    let input = PethInput {
        activity: &sim.activity,
        n_cells: sim.n_cells,
        neural_t: &sim.neural_t,
        events_s: &sim.events_s,
    };
    let quiet = analyze(&input, &params(), PETH_ANALYSIS_ID, &mut |_| {
        Control::Continue
    })
    .unwrap();
    let mut last = (0, 0);
    let watched = analyze(&input, &params(), PETH_ANALYSIS_ID, &mut |p| {
        last = (p.done, p.total);
        Control::Continue
    })
    .unwrap();
    // Debug text compares NaN with NaN, which `==` does not.
    assert_eq!(format!("{quiet:?}"), format!("{watched:?}"));
    assert_eq!(last.0, last.1);
    assert_eq!(u64::from(last.1), sim.n_cells as u64 * 199);
}

#[test]
fn cancellation_stops_the_run() {
    let sim = simulate_events(&EventSimSpec {
        duration_s: 300.0,
        ..EventSimSpec::default()
    });
    let mut calls = 0;
    let out = analyze(
        &PethInput {
            activity: &sim.activity,
            n_cells: sim.n_cells,
            neural_t: &sim.neural_t,
            events_s: &sim.events_s,
        },
        &params(),
        PETH_ANALYSIS_ID,
        &mut |_| {
            calls += 1;
            if calls > 3 {
                Control::Cancel
            } else {
                Control::Continue
            }
        },
    );
    assert_eq!(out, Err(PethError::Cancelled));
}

proptest! {
    /// The statistic under shift `k` equals the statistic of an explicitly
    /// rolled copy of the activity, bit for bit.
    #[test]
    fn shifted_equals_the_rolled_copy_bit_for_bit(
        raw in proptest::collection::vec(-1.0e3f64..1.0e3, 120..200),
        ev in proptest::collection::vec(0usize..1000, 1..6),
        shift_frac in 0.0f64..1.0,
        bin in 1u32..4,
    ) {
        let n = raw.len();
        let p = Peth {
            pre_s: 1.0,
            post_s: 1.5,
            baseline_start_s: -1.0,
            baseline_end_s: -0.2,
            response_start_s: 0.0,
            response_end_s: 1.0,
            bin_s: f64::from(bin) / 10.0,
            ..peth()
        };
        let g = Geometry::new(&p, 10.0).unwrap();
        let mut frames: Vec<u32> = ev.iter().map(|&e| (e % n) as u32).collect();
        frames.sort_unstable();
        let events = select_events(&frames, n, &g, Overlap::Keep).frames;
        let k = ((shift_frac * n as f64) as usize).min(n - 1);
        let rolled: Vec<f64> = (0..n).map(|t| raw[(t + n - k) % n]).collect();
        let a = PethStatistic::new(&raw, 1, events.clone(), g).unwrap();
        let b = PethStatistic::new(&rolled, 1, events, g).unwrap();
        let (mut sa, mut sb) = (a.scratch(), b.scratch());
        let mut oa = vec![0.0; a.n_stats()];
        let mut ob = vec![0.0; b.n_stats()];
        a.eval(0, k as u32, &mut sa, &mut oa);
        b.eval(0, 0, &mut sb, &mut ob);
        for (x, y) in oa.iter().zip(&ob) {
            prop_assert_eq!(x.to_bits(), y.to_bits());
        }
    }

    /// Adding a constant to the activity changes neither the response nor
    /// the curve: both are differences from each event's own baseline.
    #[test]
    fn an_offset_cancels(
        raw in proptest::collection::vec(0i32..20, 200..300),
        offset in -50i32..50,
    ) {
        let n = raw.len();
        let p = Peth { pre_s: 1.0, post_s: 1.0, baseline_start_s: -1.0, baseline_end_s: 0.0,
            response_start_s: 0.0, response_end_s: 1.0, bin_s: 0.1, ..peth() };
        let g = Geometry::new(&p, 10.0).unwrap();
        let events = select_events(&[30, 80, 150], n, &g, Overlap::Drop).frames;
        // Small integers: every sum is exact; only the divisions into means
        // round, so the values agree to rounding, and a studentised value
        // whose spread is rounding alone is the same 0 or ±f64::MAX for both.
        let x: Vec<f64> = raw.iter().map(|&v| f64::from(v)).collect();
        let y: Vec<f64> = raw.iter().map(|&v| f64::from(v + offset)).collect();
        let a = PethStatistic::new(&x, 1, events.clone(), g).unwrap();
        let b = PethStatistic::new(&y, 1, events, g).unwrap();
        let (mut sa, mut sb) = (a.scratch(), b.scratch());
        let mut oa = vec![0.0; a.n_stats()];
        let mut ob = vec![0.0; b.n_stats()];
        a.eval(0, 0, &mut sa, &mut oa);
        b.eval(0, 0, &mut sb, &mut ob);
        for (u, v) in oa.iter().zip(&ob) {
            prop_assert!((u - v).abs() <= 1e-9 * u.abs().max(v.abs()).max(1.0), "{} vs {}", u, v);
        }
    }

    /// Kept events always have their window inside the session, and with the
    /// drop rule no two windows share a frame.
    #[test]
    fn selection_invariants(
        mut frames in proptest::collection::vec(0u32..2000, 0..40),
        n in 100usize..2000,
    ) {
        frames.sort_unstable();
        let g = Geometry::new(&Peth { bin_s: 0.1, ..peth() }, 10.0).unwrap();
        let s = select_events(&frames, n, &g, Overlap::Drop);
        prop_assert_eq!(s.frames.len() as u32 + s.n_edge + s.n_overlap, frames.len() as u32);
        for w in s.frames.windows(2) {
            prop_assert!(w[1] - w[0] >= g.len() as u32);
        }
        for &f in &s.frames {
            prop_assert!(i64::from(f) + i64::from(g.start()) >= 0);
            prop_assert!(i64::from(f) + i64::from(g.start()) + g.len() as i64 <= n as i64);
        }
    }
}
