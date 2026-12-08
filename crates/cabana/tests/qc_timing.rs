//! The timing checks against CaBaNA: every case of `tests/fixtures/qc_timing.json`
//! (CaBaNA's GUI outputs) must give the same verdicts and counts here. The WASM
//! half is `tests/wasm-qc-timing.mjs`; the Python half is `python/tests/test_cabana_qc.py`.

use calab_cabana::qc::timing::{camera_coverage, clock_progress, frame_counts, timing_report};
use calab_cabana::qc::Verdict;
use serde_json::Value;

fn cases() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/qc_timing.json");
    let f: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
            .expect("the fixture is JSON");
    f["cases"].clone()
}

fn floats(v: &Value) -> Vec<f64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_f64().unwrap_or(f64::NAN))
        .collect()
}

fn close(got: f64, want: f64, what: &str) {
    assert!(
        (got - want).abs() <= 1e-12 * want.abs().max(1.0),
        "{what}: {got} vs CaBaNA {want}"
    );
}

fn verdict(v: Verdict) -> &'static str {
    match v {
        Verdict::Pass => "pass",
        Verdict::Warn => "warn",
        Verdict::Fail => "fail",
    }
}

/// The CaBaNA check with this id in a case's list.
fn check<'a>(checks: &'a Value, id: &str) -> Option<&'a Value> {
    checks.as_array().unwrap().iter().find(|c| c["id"] == id)
}

/// The leading whole number of a check's `value` text ("60 frames outside, ...").
fn leading_count(c: &Value) -> usize {
    let s = c["value"].as_str().unwrap();
    let digits: String = s.chars().take_while(|ch| ch.is_ascii_digit()).collect();
    digits.parse().unwrap_or(0)
}

#[test]
fn timing_reports_match_cabana() {
    let cases = cases();
    for (name, c) in cases["timing"].as_object().unwrap() {
        let t: Vec<f64> = floats(&c["input"]["timeStampMs"])
            .iter()
            .map(|ms| ms / 1000.0)
            .collect();
        let r = timing_report(&t).unwrap();
        let want = &c["report"];
        assert_eq!(
            r.n_frames as u64,
            want["nFrames"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(
            r.n_dropped as u64,
            want["nDropped"].as_u64().unwrap(),
            "{name}"
        );
        let gaps: Vec<u64> = r.gap_frames.iter().map(|&g| g as u64).collect();
        let want_gaps: Vec<u64> = want["gapFrames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|g| g.as_u64().unwrap())
            .collect();
        assert_eq!(gaps, want_gaps, "{name}: gap frames");
        assert_eq!(
            r.gap_start_s,
            floats(&want["gapStart"]),
            "{name}: gap starts"
        );
        close(r.fs_median_hz, want["fsMedian"].as_f64().unwrap(), name);
        close(r.fs_mean_hz, want["fsMean"].as_f64().unwrap(), name);
        close(
            r.dropped_fraction,
            want["droppedFraction"].as_f64().unwrap(),
            name,
        );
        close(r.jitter_s, want["jitterS"].as_f64().unwrap(), name);
        assert_eq!(verdict(r.verdict), c["checks"][0]["status"], "{name}");
    }
}

#[test]
fn alignment_matches_cabana() {
    let cases = cases();
    for (name, c) in cases["alignment"].as_object().unwrap() {
        let input = &c["input"];
        let neural_t = floats(&input["neuralT"]);
        let counts: Vec<usize> = input["frames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f[1].as_u64().unwrap() as usize)
            .collect();
        let frames = frame_counts(neural_t.len(), &counts);
        let want = check(&c["checks"], "align-frames").unwrap();
        assert_eq!(verdict(frames.verdict), want["status"], "{name}: frames");
        assert_eq!(frames.mismatched.len(), leading_count(want), "{name}");

        let cov = camera_coverage(&neural_t, &floats(&input["cameraT"])).unwrap();
        let want = check(&c["checks"], "align-span").unwrap();
        assert_eq!(verdict(cov.verdict), want["status"], "{name}: coverage");
        assert_eq!(cov.n_outside, leading_count(want), "{name}: outside");
    }
}

#[test]
fn clock_progress_matches_cabana() {
    let c = &cases()["clockProgress"];
    let p = clock_progress(&floats(&c["input"]["a"]), &floats(&c["input"]["b"]));
    let want = &c["output"];
    assert_eq!(p.t, floats(&want[0]));
    for (got, want) in [(&p.a_pct, &want[1]), (&p.b_pct, &want[2])] {
        let want: Vec<Option<f64>> = want.as_array().unwrap().iter().map(Value::as_f64).collect();
        assert_eq!(got.len(), want.len());
        for (g, w) in got.iter().zip(&want) {
            match (g, w) {
                (Some(g), Some(w)) => close(*g, *w, "percent"),
                (None, None) => {}
                _ => panic!("{got:?} vs CaBaNA {want:?}"),
            }
        }
    }
}

#[test]
fn the_cases_reach_every_verdict() {
    let cases = cases();
    let statuses: Vec<String> = ["timing", "alignment"]
        .iter()
        .flat_map(|k| cases[k].as_object().unwrap().values())
        .flat_map(|c| c["checks"].as_array().unwrap().clone())
        .map(|c| {
            format!(
                "{}={}",
                c["id"].as_str().unwrap().split('-').next().unwrap(),
                c["status"].as_str().unwrap()
            )
        })
        .collect();
    for want in [
        "timing=pass",
        "timing=warn",
        "align=pass",
        "align=warn",
        "align=fail",
    ] {
        assert!(statuses.iter().any(|s| s == want), "no case gives {want}");
    }
}
