//! Tests of [`crate::indeca::solve_trace_segments`]: one cell solved over
//! several segments with one spike size.

use crate::indeca::{solve_trace_opts, solve_trace_segments, InDecaResult, SegmentsResult};
use crate::kernel::build_kernel;
use crate::test_util::white;
use crate::threshold::boundary_padding;

const MFR: f64 = 300.0;

/// `solve_trace_segments` with the app's solver settings.
fn solve_segments(trace: &[f32], lengths: &[usize], fs: f64, gains: &[f64]) -> SegmentsResult {
    let fs = vec![fs; lengths.len()];
    solve_trace_segments(
        trace, lengths, &fs, gains, TAU_R, TAU_D, MFR, 500, 1e-4, true, true, 0.0,
    )
}

/// `solve_trace_opts` with the same settings.
fn solve_one(trace: &[f32], fs: f64) -> InDecaResult {
    solve_trace_opts(
        trace, TAU_R, TAU_D, fs, MFR, 500, 1e-4, None, true, true, 0.0,
    )
}

const TAU_R: f64 = 0.1;
const TAU_D: f64 = 0.6;
const FS: f64 = 30.0;

/// A synthetic cell: bursts of 1-5 spikes every `every` frames (offset by
/// `phase`), peak amplitude `amp` per spike, baseline 2, white noise of std
/// `sigma`.
fn cell(n: usize, every: usize, phase: usize, amp: f32, sigma: f64, seed: u64) -> Vec<f32> {
    let k = build_kernel(TAU_R, TAU_D, FS);
    let mut t = vec![2.0_f32; n];
    let mut i = 0usize;
    let mut f = phase;
    while f < n {
        let c = 1 + (i * 7 + 3) % 5;
        for (j, &kv) in k.iter().enumerate() {
            if f + j < n {
                t[f + j] += amp * c as f32 * kv;
            }
        }
        i += 1;
        f += every + (i * 13) % 17;
    }
    for (v, e) in t.iter_mut().zip(white(n, sigma, seed)) {
        *v += e;
    }
    t
}

fn assert_same(a: &InDecaResult, b: &InDecaResult, label: &str) {
    assert_eq!(a.s_counts, b.s_counts, "{label}: s_counts");
    assert_eq!(
        a.filtered_trace, b.filtered_trace,
        "{label}: filtered_trace"
    );
    for (name, p, q) in [
        ("alpha", a.alpha, b.alpha),
        ("baseline", a.baseline, b.baseline),
        ("threshold", a.threshold, b.threshold),
        ("pve", a.pve, b.pve),
        ("noise_var", a.noise_var_processed, b.noise_var_processed),
        ("chain_gain", a.chain_noise_gain, b.chain_noise_gain),
        ("peak_ratio", a.peak_outlier_ratio, b.peak_outlier_ratio),
    ] {
        assert_eq!(p.to_bits(), q.to_bits(), "{label}: {name} {p} vs {q}");
    }
    assert_eq!(
        (
            a.iterations,
            a.converged,
            a.cap_limited,
            a.no_size_fit,
            a.dropped_spikes,
            a.rectified_input
        ),
        (
            b.iterations,
            b.converged,
            b.cap_limited,
            b.no_size_fit,
            b.dropped_spikes,
            b.rectified_input
        ),
        "{label}: flags"
    );
}

fn total(r: &InDecaResult) -> f32 {
    r.s_counts.iter().sum()
}

#[test]
fn one_segment_is_bit_identical_to_solve_trace_opts_on_every_preset() {
    let mut sets = crate::simulate::presets::all();
    sets.extend(crate::simulate::presets::legacy_peak_all());
    let n_tp = 1800;
    for (name, mut cfg) in sets {
        cfg.num_cells = 2;
        cfg.num_timepoints = n_tp;
        let sim = crate::simulate::simulate(&cfg);
        for c in 0..2 {
            let gt = &sim.ground_truth[c];
            let tr = &sim.traces[c * n_tp..(c + 1) * n_tp];
            let (tau_r, tau_d, fs) = (gt.tau_rise_s, gt.tau_decay_s, cfg.fs_hz);
            let want =
                solve_trace_opts(tr, tau_r, tau_d, fs, MFR, 500, 1e-4, None, true, true, 0.0);
            let got = solve_trace_segments(
                tr,
                &[n_tp],
                &[fs],
                &[1.0],
                tau_r,
                tau_d,
                MFR,
                500,
                1e-4,
                true,
                true,
                0.0,
            );
            let label = format!("{name} cell {c}");
            assert_same(got.segments[0].as_ref().unwrap(), &want, &label);
            assert_eq!(got.size_segment, Some(0), "{label}");
            assert_eq!(got.cap_limited, want.cap_limited, "{label}");
            assert_eq!(
                got.spike_size_busiest_alone.to_bits(),
                got.spike_size.to_bits(),
                "{label}"
            );
            assert!(got.spike_size > 0.0, "{label}");
        }
    }
}

#[test]
fn a_quiet_segment_gets_few_counts_at_the_shared_size() {
    let n = 3000;
    let sigma = 0.08;
    let active = cell(n, 60, 40, 1.0, sigma, 11);
    // The same noise level and no spikes.
    let quiet: Vec<f32> = white(n, sigma, 12).iter().map(|&e| 2.0 + e).collect();
    let trace: Vec<f32> = active.iter().chain(&quiet).copied().collect();
    let joint = solve_segments(&trace, &[n, n], FS, &[1.0, 1.0]);
    let own_quiet = solve_one(&quiet, FS);
    let own_active = solve_one(&active, FS);
    let (ja, jq) = (
        joint.segments[0].as_ref().unwrap(),
        joint.segments[1].as_ref().unwrap(),
    );
    // The busiest frame is in the active segment, and its size governs both.
    assert_eq!(joint.size_segment, Some(0));
    let cap = (MFR / FS).round() as f32;
    for r in [ja, jq] {
        assert!(r.s_counts.iter().all(|&v| v <= cap && v == v.round()));
    }
    // With its own floor the quiet segment turns noise into many spikes;
    // with the shared size it keeps few.
    assert!(
        total(jq) * 5.0 <= total(&own_quiet),
        "quiet: shared {} vs own {}",
        total(jq),
        total(&own_quiet)
    );
    // An all-zero train still gives a finite fit.
    assert!(jq.alpha.is_finite() && jq.baseline.is_finite() && jq.pve.is_finite());
    // The active segment keeps roughly its own counts.
    let (a, b) = (total(ja), total(&own_active));
    assert!((a - b).abs() <= 0.25 * b, "active: shared {a} vs own {b}");
    // The busiest-segment readout is that segment's own pick.
    let alone = solve_segments(&active, &[n], FS, &[1.0]);
    assert_eq!(
        joint.spike_size_busiest_alone.to_bits(),
        alone.spike_size.to_bits()
    );
}

#[test]
fn unequal_lengths_and_brightness_share_one_size_in_trace_units() {
    let (na, nb) = (2400, 4200);
    let sigma = 0.05;
    let a = cell(na, 55, 30, 1.0, sigma, 21);
    // Twice as bright (and twice the noise), a different train.
    let b: Vec<f32> = cell(nb, 70, 50, 1.0, sigma, 22)
        .iter()
        .map(|&v| 2.0 * v)
        .collect();
    let trace: Vec<f32> = a.iter().chain(&b).copied().collect();
    for (gains, ratio) in [([1.0, 1.0], 1.0), ([1.0, 2.0], 2.0)] {
        let r = solve_segments(&trace, &[na, nb], FS, &gains);
        let (ra, rb) = (
            r.segments[0].as_ref().unwrap(),
            r.segments[1].as_ref().unwrap(),
        );
        assert_eq!(ra.s_counts.len(), na);
        assert_eq!(rb.s_counts.len(), nb);
        assert_eq!(rb.filtered_trace.as_ref().unwrap().len(), nb);
        let (pa, pb) = (r.prescales[0].unwrap(), r.prescales[1].unwrap());
        assert!(pb > 1.5 * pa, "prescales {pa} {pb}");
        // One fluorescence per spike (times the gain): the fitted amplitudes
        // per spike stand in the ratio of the gains.
        let got = rb.alpha / ra.alpha;
        assert!(
            (got / ratio - 1.0).abs() < 0.3,
            "gains {gains:?}: alpha ratio {got} (alphas {} {})",
            ra.alpha,
            rb.alpha
        );
        assert!(r.spike_size > 0.0);
    }
}

#[test]
fn a_brighter_copy_at_gain_one_gets_more_counts_and_at_its_gain_the_same() {
    // Segment 2 is segment 1 times 2 (exact in floating point). At gain 1
    // its spikes are twice the fluorescence, so the shared size gives it
    // about twice the counts; at gain 2 both segments are the same data.
    let n = 3000;
    let a = cell(n, 60, 40, 1.0, 0.06, 31);
    let b: Vec<f32> = a.iter().map(|&v| 2.0 * v).collect();
    let trace: Vec<f32> = a.iter().chain(&b).copied().collect();
    let same = solve_segments(&trace, &[n, n], FS, &[1.0, 2.0]);
    let (sa, sb) = (
        same.segments[0].as_ref().unwrap(),
        same.segments[1].as_ref().unwrap(),
    );
    assert_eq!(sa.s_counts, sb.s_counts);
    assert_eq!((2.0 * sa.alpha).to_bits(), sb.alpha.to_bits());
    assert_eq!(
        same.prescales[1].unwrap().to_bits(),
        (2.0 * same.prescales[0].unwrap()).to_bits()
    );
    let unit = solve_segments(&trace, &[n, n], FS, &[1.0, 1.0]);
    assert_eq!(unit.size_segment, Some(1));
    let (ua, ub) = (
        total(unit.segments[0].as_ref().unwrap()),
        total(unit.segments[1].as_ref().unwrap()),
    );
    assert!(ub > 1.5 * ua, "bright {ub} vs dim {ua}");
}

#[test]
fn a_segment_with_a_non_finite_sample_is_skipped() {
    let n = 2400;
    let s0 = cell(n, 60, 40, 1.0, 0.06, 41);
    let mut s1 = cell(n, 50, 20, 1.0, 0.06, 42);
    let s2 = cell(n, 65, 35, 1.0, 0.06, 43);
    s1[700] = f32::NAN;
    let trace: Vec<f32> = s0.iter().chain(&s1).chain(&s2).copied().collect();
    let r = solve_segments(&trace, &[n, n, n], FS, &[1.0, 1.0, 1.0]);
    assert!(r.segments[1].is_none() && r.prescales[1].is_none());
    // The other two are solved as if the skipped segment were absent.
    let both: Vec<f32> = s0.iter().chain(&s2).copied().collect();
    let without = solve_segments(&both, &[n, n], FS, &[1.0, 1.0]);
    for (k, w) in [(0, 0), (2, 1)] {
        assert_same(
            r.segments[k].as_ref().unwrap(),
            without.segments[w].as_ref().unwrap(),
            &format!("segment {k}"),
        );
    }
    assert_eq!(r.spike_size.to_bits(), without.spike_size.to_bits());
    assert_eq!(
        r.size_segment,
        without.size_segment.map(|b| if b == 0 { 0 } else { 2 })
    );
    // One finite segment left: the single-trace solve.
    let one_left = solve_segments(&trace[..2 * n], &[n, n], FS, &[1.0, 1.0]);
    assert_same(
        one_left.segments[0].as_ref().unwrap(),
        &solve_one(&s0, FS),
        "one left",
    );
    // Nothing finite: nothing solved.
    let mut bad = s1.clone();
    bad[3] = f32::INFINITY;
    let none = solve_segments(
        &s1.iter().chain(&bad).copied().collect::<Vec<_>>(),
        &[n, n],
        FS,
        &[1.0, 1.0],
    );
    assert!(none.segments.iter().all(|s| s.is_none()));
    assert_eq!((none.spike_size, none.size_segment), (0.0, None));
}

#[test]
fn every_segment_has_edge_zones_at_both_ends() {
    // One long cell cut into three segments, so each cut falls in an
    // active stretch: each segment's first and last `pad` frames carry no
    // counts, as for a single trace.
    let lengths = [1500, 2100, 1800];
    let n: usize = lengths.iter().sum();
    let trace = cell(n, 25, 5, 1.0, 0.05, 51);
    let r = solve_segments(&trace, &lengths, FS, &[1.0; 3]);
    let pad = boundary_padding(TAU_D, FS);
    for (k, &len) in lengths.iter().enumerate() {
        let s = &r.segments[k].as_ref().unwrap().s_counts;
        assert_eq!(s.len(), len);
        let pad = pad.min(len / 4);
        assert!(
            s[..pad].iter().chain(&s[len - pad..]).all(|&v| v == 0.0),
            "segment {k} has counts in its edge zone"
        );
        assert!(s[pad..len - pad].iter().sum::<f32>() > 0.0, "segment {k}");
    }
}
