use super::*;
use crate::preprocess::interpolate_gaps;
use proptest::prelude::*;

const FS: f64 = 30.0;

fn times(n: usize) -> Vec<f64> {
    (0..n).map(|i| i as f64 / FS).collect()
}

/// A 40 x 40 cm walk: a slow circle (about 10 cm/s) of 600 samples.
fn walk(n: usize) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let t = times(n);
    let x = t.iter().map(|t| 20.0 + 10.0 * (t * 0.5).cos()).collect();
    let y = t.iter().map(|t| 20.0 + 10.0 * (t * 0.5).sin()).collect();
    (t, x, y)
}

fn run(t: &[f64], x: &[f64], y: &[f64], units: PositionUnits, scale: Option<f64>) -> QcResult {
    let mut pre = Preprocess::default();
    pre.arena.cm_per_px = scale;
    position_qc(t, x, y, units, &pre, &PositionQc::default()).unwrap()
}

#[test]
fn a_clean_walk_passes_every_check() {
    let (t, x, y) = walk(600);
    let r = run(&t, &x, &y, PositionUnits::Cm, None);
    assert!(r.events.is_empty());
    assert!(r.flags.iter().all(|&f| f == 0));
    let c = &r.report;
    assert_eq!((c.n_lost, c.n_gaps, c.n_jumps, c.n_dropped), (0, 0, 0, 0));
    assert_eq!(c.n_steps, 599);
    assert_eq!(c.lost_verdict, Verdict::Pass);
    assert_eq!(c.lost_stretch_verdict, Verdict::Pass);
    assert_eq!(c.jump_verdict, Some(Verdict::Pass));
    assert!((c.fps_hz - FS).abs() < 1e-9);
}

#[test]
fn planted_problems_are_found_exactly() {
    let (mut t, mut x, mut y) = walk(900);
    // Eight scattered lost samples (bridged), one 4 s dropout, five jumps that
    // return after two samples, and one 150 cm/s sprint (out and back).
    for i in [20, 70, 130, 200, 260, 330, 400, 460] {
        x[i] = f64::NAN;
        y[i] = f64::NAN;
    }
    for i in 500..620 {
        x[i] = f64::NAN;
        y[i] = f64::NAN;
    }
    for &i in &[100usize, 180, 300, 420, 700] {
        // Not inside the dropout and clear of the lost samples.
        for k in i + 1..=i + 2 {
            x[k] = 39.0;
            y[k] = 1.0;
        }
    }
    // A sprint: 5 cm in one frame (150 cm/s), then back to the circle.
    x[800] += 5.0;
    // 6 dropped camera frames after sample 850.
    for v in t.iter_mut().skip(851) {
        *v += 6.0 / FS;
    }
    let r = run(&t, &x, &y, PositionUnits::Cm, None);
    let c = &r.report;
    assert_eq!(c.n_lost, 8 + 120);
    assert_eq!((c.n_bridged_runs, c.n_bridged_samples), (8, 8));
    assert_eq!((c.n_gaps, c.n_gap_samples), (1, 120));
    assert_eq!(c.longest_lost_samples, 120);
    assert!((c.longest_lost_s - 4.0).abs() < 0.05);
    assert_eq!(c.lost_stretch_verdict, Verdict::Warn);
    assert_eq!(c.lost_verdict, Verdict::Fail);
    assert_eq!(c.n_dropped, 1);
    // Each of the 6 jumps has two fast steps, out and back.
    assert_eq!(c.n_jumps, 12);
    assert_eq!(c.jump_verdict, Some(Verdict::Fail));
    // The gap's samples carry the gap bit and only it.
    assert!(r.flags[500..620].iter().all(|&f| f == FLAG_GAP));
    assert_eq!(r.flags[20], FLAG_LOST);
    assert_eq!(r.flags[851] & FLAG_DROPPED, FLAG_DROPPED);
    // Each jump event spans its out and back transitions.
    let jumps: Vec<&QcEvent> = r
        .events
        .iter()
        .filter(|e| e.kind == EventKind::Jump)
        .collect();
    assert_eq!(jumps.len(), 6);
    assert_eq!((jumps[0].first_sample, jumps[0].last_sample), (100, 103));
    assert!(jumps[0].value > 25.0 * FS);
    assert_eq!(jump_rows(jumps[0]), vec![101, 102]);
    // The sprint: 150 cm/s out and 150 cm/s back.
    let sprint = jumps.iter().find(|e| e.first_sample == 799).unwrap();
    assert_eq!((sprint.last_sample, jump_rows(sprint)), (801, vec![800]));
    assert!((sprint.value - 150.0).abs() < 5.0);
}

#[test]
fn a_lost_run_at_either_end_is_a_gap() {
    let (t, mut x, mut y) = walk(100);
    for i in [0, 1, 98, 99] {
        x[i] = f64::NAN;
        y[i] = f64::NAN;
    }
    let r = run(&t, &x, &y, PositionUnits::Cm, None);
    assert_eq!((r.report.n_gaps, r.report.n_bridged_runs), (2, 0));
}

#[test]
fn a_gap_is_measured_in_time_between_tracked_samples() {
    // Nine lost samples at 30 Hz span 10/30 s between their neighbours.
    let (t, mut x, mut y) = walk(100);
    for i in 40..49 {
        x[i] = f64::NAN;
        y[i] = f64::NAN;
    }
    let mut pre = Preprocess::default();
    pre.tracking.max_gap_s = 10.0 / FS;
    let at = position_qc(&t, &x, &y, PositionUnits::Cm, &pre, &PositionQc::default()).unwrap();
    assert_eq!((at.report.n_bridged_runs, at.report.n_gaps), (1, 0));
    pre.tracking.max_gap_s = 0.33;
    let under = position_qc(&t, &x, &y, PositionUnits::Cm, &pre, &PositionQc::default()).unwrap();
    assert_eq!((under.report.n_bridged_runs, under.report.n_gaps), (0, 1));
}

#[test]
fn pixels_without_a_scale_leave_speed_checks_unmeasured() {
    let (t, mut x, mut y) = walk(200);
    x[50] = f64::NAN;
    y[50] = f64::NAN;
    x[100] = 400.0;
    let r = run(&t, &x, &y, PositionUnits::Px, None);
    assert!(!r.report.speed_measured);
    assert_eq!(r.report.jump_verdict, None);
    assert_eq!(r.report.fastest_cm_s, None);
    assert_eq!(r.report.n_jumps, 0);
    assert_eq!(r.report.n_bridged_runs, 1);
}

#[test]
fn the_scale_turns_pixels_into_the_same_distances_as_cm() {
    let (t, x, y) = walk(300);
    let mut xj = x.clone();
    xj[150] += 20.0;
    let cm = run(&t, &xj, &y, PositionUnits::Cm, None);
    let px = run(
        &t,
        &xj.iter().map(|v| v * 4.0).collect::<Vec<_>>(),
        &y.iter().map(|v| v * 4.0).collect::<Vec<_>>(),
        PositionUnits::Px,
        Some(0.25),
    );
    assert_eq!(cm.report.n_jumps, px.report.n_jumps);
    assert_eq!(cm.flags, px.flags);
    assert!((cm.events[0].value - px.events[0].value).abs() < 1e-9);
}

#[test]
fn speed_is_not_judged_across_a_gap_that_stays_missing() {
    let (t, mut x, mut y) = walk(200);
    for i in 50..120 {
        x[i] = f64::NAN;
        y[i] = f64::NAN;
    }
    for v in x.iter_mut().skip(120) {
        *v += 15.0;
    }
    let r = run(&t, &x, &y, PositionUnits::Cm, None);
    assert_eq!((r.report.n_gaps, r.report.n_jumps), (1, 0));
}

#[test]
fn speed_is_not_judged_across_a_lost_sample_that_is_bridged() {
    let (t, mut x, mut y) = walk(200);
    x[50] = f64::NAN;
    y[50] = f64::NAN;
    for v in x.iter_mut().skip(51) {
        *v += 15.0;
    }
    let r = run(&t, &x, &y, PositionUnits::Cm, None);
    assert_eq!((r.report.n_bridged_runs, r.report.n_jumps), (1, 0));
    assert_eq!(r.report.n_steps, 197);
}

#[test]
fn steps_at_most_two_samples_apart_are_one_jump() {
    let jumps = |displaced: std::ops::Range<usize>| {
        let (t, mut x, y) = walk(300);
        for v in &mut x[displaced] {
            *v += 15.0;
        }
        let r = run(&t, &x, &y, PositionUnits::Cm, None);
        let events: Vec<_> = r
            .events
            .iter()
            .filter(|e| e.kind == EventKind::Jump)
            .map(|e| (e.first_sample, e.last_sample, jump_rows(e)))
            .collect();
        (r.report.n_jumps, events)
    };
    assert_eq!(jumps(100..101), (2, vec![(99, 101, vec![100])]));
    assert_eq!(jumps(100..102), (2, vec![(99, 102, vec![100, 101])]));
    // Out at 100, back at 103: three samples apart, so two jumps.
    let (n, events) = jumps(100..103);
    assert_eq!(n, 2);
    assert_eq!(events.len(), 2);
    // A move that stays is one step with no samples to replace.
    assert_eq!(jumps(150..300), (1, vec![(149, 150, vec![])]));
}

#[test]
fn jumps_fail_over_their_share_of_steps_and_only_there() {
    let (t, mut x, y) = walk(2001);
    x[1000] += 15.0; // 2 of 2000 steps
    let at = |limit: f64| {
        let qc = PositionQc {
            max_jump_fraction: limit,
            ..PositionQc::default()
        };
        let r = position_qc(&t, &x, &y, PositionUnits::Cm, &Preprocess::default(), &qc).unwrap();
        r.report.jump_verdict
    };
    assert_eq!(at(0.0009), Some(Verdict::Fail));
    assert_eq!(at(0.001), Some(Verdict::Pass));
}

#[test]
fn the_longest_lost_stretch_is_its_samples_times_the_mean_interval() {
    let lost_run = |k: usize| {
        let (t, mut x, mut y) = walk(300);
        for i in 100..100 + k {
            x[i] = f64::NAN;
            y[i] = f64::NAN;
        }
        run(&t, &x, &y, PositionUnits::Cm, None).report
    };
    let short = lost_run(25);
    assert_eq!(short.lost_stretch_verdict, Verdict::Pass);
    assert!((short.longest_lost_s - 25.0 / FS).abs() < 1e-9);
    let long = lost_run(36);
    assert_eq!(long.lost_stretch_verdict, Verdict::Warn);
}

#[test]
fn too_much_lost_flags_tracking() {
    let (t, mut x, mut y) = walk(100);
    for i in (0..100).step_by(10) {
        x[i + 1] = f64::NAN;
        y[i + 1] = f64::NAN;
    }
    let lenient = PositionQc {
        max_lost_fraction: 0.11,
        ..PositionQc::default()
    };
    let r = position_qc(
        &t,
        &x,
        &y,
        PositionUnits::Cm,
        &Preprocess::default(),
        &lenient,
    )
    .unwrap();
    assert_eq!(r.report.lost_verdict, Verdict::Pass);
    let strict = PositionQc {
        max_lost_fraction: 0.05,
        ..PositionQc::default()
    };
    let r = position_qc(
        &t,
        &x,
        &y,
        PositionUnits::Cm,
        &Preprocess::default(),
        &strict,
    )
    .unwrap();
    assert_eq!(r.report.lost_verdict, Verdict::Fail);
}

#[test]
fn bad_input_is_an_error_not_a_panic() {
    let pre = Preprocess::default();
    let qc = PositionQc::default();
    let u = PositionUnits::Cm;
    assert!(position_qc(&[0.0, 1.0], &[1.0], &[1.0, 2.0], u, &pre, &qc).is_err());
    assert!(position_qc(&[0.0], &[1.0], &[1.0], u, &pre, &qc).is_err());
    assert!(position_qc(&[1.0, 0.5], &[1.0, 2.0], &[1.0, 2.0], u, &pre, &qc).is_err());
    let bad = PositionQc {
        max_speed_cm_s: 0.0,
        ..PositionQc::default()
    };
    assert!(position_qc(&[0.0, 1.0], &[1.0, 2.0], &[1.0, 2.0], u, &pre, &bad).is_err());
}

proptest! {
    /// Lost runs split into bridged and gap samples that add up, and the
    /// bridged ones are exactly what `interpolate_gaps` fills on the same grid.
    #[test]
    fn lost_samples_split_as_gap_bridging_does(
        lost in proptest::collection::vec(any::<bool>(), 20..200),
        max_gap_frames in 1usize..30,
    ) {
        let n = lost.len();
        let t = times(n);
        let x: Vec<f64> = lost.iter().map(|&l| if l { f64::NAN } else { 1.0 }).collect();
        let mut pre = Preprocess::default();
        pre.tracking.max_gap_s = max_gap_frames as f64 / FS;
        let r = position_qc(&t, &x, &x, PositionUnits::Cm, &pre, &PositionQc::default());
        if lost.iter().all(|&l| !l) {
            prop_assert_eq!(r.unwrap().report.n_lost, 0);
            return Ok(());
        }
        let r = r.unwrap();
        let (_, filled) = interpolate_gaps(&t, &x, pre.tracking.max_gap_s).unwrap();
        prop_assert_eq!(r.report.n_bridged_samples, filled);
        prop_assert_eq!(r.report.n_bridged_samples + r.report.n_gap_samples, r.report.n_lost);
    }
}
