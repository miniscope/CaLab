//! The position checks against CaBaNA: every case of `tests/fixtures/qc_position.json`
//! (CaBaNA's GUI outputs) must give the same verdicts, counts, jumps and
//! review segments here. The WASM half is `tests/wasm-qc-position.mjs`; the
//! Python half is `python/tests/test_cabana_qc.py`.
//!
//! CaBaNA reads a position table and a timestamp table joined by camera frame
//! number; the port takes one time per position sample. `series` is that
//! input layer: it looks each sample's time up by frame number and reads
//! (-1, -1), the tracker's marker for a lost frame, as lost.
//!
//! Set `CABANA_EXAMPLE_DATA` to CaBaNA's `example_data` folder to also run the
//! example sessions' outputs.

use std::collections::HashMap;

use calab_cabana::params::{preprocess::Preprocess, qc::PositionQc};
use calab_cabana::preprocess::PositionUnits;
use calab_cabana::qc::{jump_rows, position_qc, EventKind, QcResult, Verdict, FLAG_JUMP};
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/qc_position.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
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

/// A fixture array of integers.
fn ints(v: &Value) -> Vec<i64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_i64().unwrap())
        .collect()
}

fn number(cell: &Value) -> f64 {
    cell.as_str().unwrap().trim().parse().unwrap()
}

/// One position series as the port takes it.
struct Series {
    frames: Vec<i64>,
    t: Vec<f64>,
    x: Vec<f64>,
    y: Vec<f64>,
}

/// Joins position rows (`frame, x, y`) to timestamp rows (`frame number,
/// time stamp (ms)`) by frame number. `None` when a position row has no
/// timestamp: the port has no time for that sample.
fn series(position: &Value, timestamps: &Value) -> Option<Series> {
    let time_of: HashMap<i64, f64> = timestamps["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (number(&r[0]) as i64, number(&r[1]) / 1000.0))
        .collect();
    let mut s = Series {
        frames: vec![],
        t: vec![],
        x: vec![],
        y: vec![],
    };
    for r in position["rows"].as_array().unwrap() {
        let frame = number(&r[0]) as i64;
        let (x, y) = (number(&r[1]), number(&r[2]));
        s.frames.push(frame);
        s.t.push(*time_of.get(&frame)?);
        let lost = x == -1.0 && y == -1.0;
        s.x.push(if lost { f64::NAN } else { x });
        s.y.push(if lost { f64::NAN } else { y });
    }
    Some(s)
}

/// `scale` is position units per cm, as in CaBaNA.
fn run(s: &Series, scale: f64) -> QcResult {
    let mut pre = Preprocess::default();
    let units = if scale == 1.0 {
        PositionUnits::Cm
    } else {
        pre.arena.cm_per_px = Some(1.0 / scale);
        PositionUnits::Px
    };
    position_qc(&s.t, &s.x, &s.y, units, &pre, &PositionQc::default()).unwrap()
}

fn check<'a>(want: &'a Value, id: &str) -> &'a Value {
    want["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap()
}

/// Compares a run with CaBaNA's output for the same series. `same_clock` is
/// true when the position rows are the timestamp rows, so the mean frame
/// interval has the same inputs.
fn compare(name: &str, s: &Series, r: &QcResult, want: &Value, same_clock: bool) {
    let rep = &r.report;
    for (id, got) in [
        ("missing", rep.lost_verdict),
        ("gap", rep.lost_stretch_verdict),
        ("jumps", rep.jump_verdict.unwrap()),
    ] {
        assert_eq!(verdict(got), check(want, id)["status"], "{name}: {id}");
    }
    assert_eq!(
        rep.n_steps as u64,
        want["speedSamples"].as_u64().unwrap(),
        "{name}: steps"
    );
    close(
        rep.fastest_cm_s.unwrap(),
        want["maxSpeed"].as_f64().unwrap(),
        name,
    );
    if same_clock {
        close(rep.mean_interval_s, want["dtFrame"].as_f64().unwrap(), name);
    }

    // The sample each jump step lands on, as camera frame numbers.
    let landed: Vec<i64> = (0..s.t.len())
        .filter(|&i| r.flags[i] & FLAG_JUMP != 0)
        .map(|i| s.frames[i])
        .collect();
    let want_frames = ints(&want["jumpFrames"]);
    assert_eq!(landed, want_frames, "{name}: jump frames");
    assert_eq!(rep.n_jumps, want_frames.len(), "{name}: n_jumps");

    // The review list: jumps, then lost stretches over the limit, by start.
    let limit_s = PositionQc::default().max_lost_stretch_s;
    let mut got: Vec<_> = r
        .events
        .iter()
        .filter(|e| match e.kind {
            EventKind::Jump => true,
            EventKind::Lost | EventKind::Gap => e.value * rep.mean_interval_s > limit_s,
            EventKind::Dropped => false,
        })
        .collect();
    got.sort_by(|a, b| a.start_s.total_cmp(&b.start_s));
    let segments = want["segments"].as_array().unwrap();
    assert_eq!(got.len(), segments.len(), "{name}: segments");
    for (e, w) in got.iter().zip(segments) {
        let kind = ["lost", "jump"][usize::from(e.kind == EventKind::Jump)];
        assert_eq!(kind, w["kind"], "{name}: segment kind");
        assert_eq!(
            e.first_sample as u64,
            w["first"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(e.last_sample as u64, w["last"].as_u64().unwrap(), "{name}");
        assert_eq!(s.frames[e.first_sample], w["firstFrame"].as_i64().unwrap());
        assert_eq!(s.frames[e.last_sample], w["lastFrame"].as_i64().unwrap());
        close(e.start_s, w["start"].as_f64().unwrap(), name);
        close(e.stop_s, w["stop"].as_f64().unwrap(), name);
        if kind == "lost" {
            assert_eq!(e.value as u64, w["n"].as_u64().unwrap(), "{name}: n lost");
            continue;
        }
        let steps = (e.first_sample + 1..=e.last_sample)
            .filter(|&i| r.flags[i] & FLAG_JUMP != 0)
            .count();
        assert_eq!(steps as u64, w["n"].as_u64().unwrap(), "{name}: n steps");
        close(e.value, w["peak"].as_f64().unwrap(), name);
        let rows: Vec<i64> = jump_rows(e).iter().map(|&i| i as i64).collect();
        assert_eq!(rows, ints(&w["jumpRows"]), "{name}: jump rows");
        let frames: Vec<i64> = rows.iter().map(|&i| s.frames[i as usize]).collect();
        assert_eq!(frames, ints(&w["jumpRowFrames"]), "{name}: jump row frames");
    }
}

#[test]
fn position_cases_match_cabana() {
    let f = fixture();
    let cases = f["cases"]["position"].as_object().unwrap();
    let mut skipped = 0;
    for (name, c) in cases {
        let input = &c["input"];
        let Some(s) = series(&input["position"], &input["timestamps"]) else {
            // CaBaNA leaves a sample with no timestamp out of the speed check.
            // The port has no such input: it refuses a series with a missing
            // time (see `a_missing_time_is_refused`).
            skipped += 1;
            continue;
        };
        let same_clock = s.t.len() == input["timestamps"]["rows"].as_array().unwrap().len();
        let scale = input["scale"].as_f64().unwrap();
        compare(name, &s, &run(&s, scale), c, same_clock);
    }
    assert_eq!(
        skipped, 1,
        "only the case with missing timestamps is skipped"
    );
}

#[test]
fn a_missing_time_is_refused() {
    let t = [0.0, 1.0, f64::NAN, 3.0];
    let v = [1.0; 4];
    let (pre, qc) = (Preprocess::default(), PositionQc::default());
    assert!(position_qc(&t, &v, &v, PositionUnits::Cm, &pre, &qc).is_err());
}

#[test]
fn the_cases_reach_every_verdict() {
    let f = fixture();
    let statuses: Vec<String> = f["cases"]["position"]
        .as_object()
        .unwrap()
        .values()
        .flat_map(|c| c["checks"].as_array().unwrap().clone())
        .map(|c| {
            format!(
                "{}={}",
                c["id"].as_str().unwrap(),
                c["status"].as_str().unwrap()
            )
        })
        .collect();
    let wanted = "missing=pass missing=fail gap=pass gap=warn jumps=pass jumps=fail";
    for want in wanted.split(' ') {
        assert!(statuses.iter().any(|s| s == want), "no case gives {want}");
    }
}

/// CaBaNA's example sessions, when their folder is given.
#[test]
fn example_sessions_match_cabana() {
    let Ok(dir) = std::env::var("CABANA_EXAMPLE_DATA") else {
        return;
    };
    let table = |session: &str, file: &str| -> Value {
        let text = std::fs::read_to_string(format!("{dir}/{session}/{file}")).unwrap();
        let rows: Vec<Vec<String>> = text
            .lines()
            .skip(1)
            .map(|l| l.split(',').map(String::from).collect())
            .collect();
        serde_json::json!({ "rows": rows })
    };
    let f = fixture();
    for (name, want) in f["sessions"].as_object().unwrap() {
        let s = series(
            &table(name, "position.csv"),
            &table(name, "behavior_timestamps.csv"),
        )
        .unwrap();
        compare(name, &s, &run(&s, 1.0), &want["position"], true);
    }
}
