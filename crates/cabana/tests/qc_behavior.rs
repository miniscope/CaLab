//! The behavior checks against CaBaNA: every in-scope case and example session
//! of `tests/fixtures/qc_behavior.json` (CaBaNA's GUI outputs) must give the same
//! verdicts, counts and flags here. The WASM half is `tests/wasm-qc-behavior.mjs`;
//! the Python half is `python/tests/test_cabana_qc.py`.
//!
//! Left out because they test CaBaNA's file parsing, not a check: the frame-label
//! cases `duplicateFrames` and `notBinary`, and the marker cases `badRows` and
//! `noTimeColumn`.

use calab_cabana::qc::behavior::{
    annotation_qc, drop_short_bouts, merge_bouts, pair_check, AnnotationLimits, Epoch, EpochFlag,
    PairKind,
};
use calab_cabana::qc::frame_labels::{agreement, join_counts, Agreement};
use calab_cabana::qc::labels::{label_registry, markers_outside, LabelInput};
use calab_cabana::qc::Verdict;
use serde_json::Value;

fn fixture() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/qc_behavior.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture is checked in"))
        .expect("the fixture is JSON")
}

fn verdict(v: Verdict) -> &'static str {
    match v {
        Verdict::Pass => "pass",
        Verdict::Warn => "warn",
        Verdict::Fail => "fail",
    }
}

/// The CaBaNA check with this id.
fn check<'a>(checks: &'a Value, id: &str) -> &'a Value {
    checks
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("no check {id}"))
}

/// The leading whole number of a check's `value` ("3 of 14", "1 bouts"); 0 for "None found".
fn leading_count(c: &Value) -> usize {
    let s = c["value"].as_str().unwrap_or("");
    s.chars()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .parse()
        .unwrap_or(0)
}

/// JavaScript's `Number(cell)`: a blank cell is 0.
fn js_number(s: &str) -> f64 {
    let s = s.trim();
    if s.is_empty() {
        0.0
    } else {
        s.parse().unwrap_or(f64::NAN)
    }
}

/// A cell as a finite number, or `None` for a blank or text cell.
fn cell(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn limits(v: &Value) -> AnnotationLimits {
    AnnotationLimits {
        max_error_pct: v["annotPct"].as_f64().unwrap(),
        min_bout_s: v["minBoutS"].as_f64().unwrap(),
        merge_gap_s: v["mergeGapS"].as_f64().unwrap(),
    }
}

fn epochs_of(want: &Value) -> Vec<Epoch> {
    want.as_array()
        .unwrap()
        .iter()
        .map(|e| Epoch {
            label: e["label"].as_str().unwrap().to_string(),
            start_s: e["start"].as_f64().unwrap(),
            stop_s: e["stop"].as_f64().unwrap(),
        })
        .collect()
}

/// One annotation record of CaBaNA (`want`) and the table and session length it ran on.
fn check_annotations(name: &str, want: &Value, input: &Value, limits: &AnnotationLimits) {
    let table = &input["table"];
    let col = |part: &str| {
        table["columns"]
            .as_array()
            .unwrap()
            .iter()
            .position(|c| c.as_str().unwrap().to_lowercase().contains(part))
            .unwrap()
    };
    let (li, si, ei) = (col("label"), col("start"), col("stop"));
    let rows: Vec<[&str; 3]> = table["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| [&r[li], &r[si], &r[ei]].map(|c| c.as_str().unwrap()))
        .collect();
    let epochs: Vec<Epoch> = rows
        .iter()
        .map(|[l, a, b]| Epoch {
            label: l.to_string(),
            start_s: js_number(a),
            stop_s: js_number(b),
        })
        .collect();
    // the epochs CaBaNA read from the same rows (a time that is not a number is null there)
    for (e, w) in epochs.iter().zip(want["epochs"].as_array().unwrap()) {
        assert_eq!(e.label, w["label"], "{name}");
        for (got, w) in [(e.start_s, &w["start"]), (e.stop_s, &w["stop"])] {
            assert!(
                w.as_f64().map_or(got.is_nan(), |w| got == w),
                "{name}: {got} vs {w}"
            );
        }
    }

    let duration = input["durationS"].as_f64().unwrap();
    let q = annotation_qc(&epochs, duration, limits);
    let checks = &want["checks"];
    let total = check(checks, "ann-total");
    assert_eq!(verdict(q.total.verdict), total["status"], "{name}: total");
    assert_eq!(q.total.count, leading_count(total), "{name}: total count");
    for (id, got) in [
        ("ann-times", q.times),
        ("ann-range", q.range),
        ("ann-merge", q.close),
        ("ann-short", q.short),
    ] {
        let c = check(checks, id);
        assert_eq!(verdict(got.verdict), c["status"], "{name}: {id}");
        assert_eq!(got.count, leading_count(c), "{name}: {id} count");
    }
    let few = check(checks, "ann-few");
    assert_eq!(verdict(q.few_verdict), few["status"], "{name}: ann-few");
    let listed = few["detail"]
        .as_str()
        .unwrap()
        .strip_prefix("Fewer than 5 epochs: ")
        .map(|s| s.split(". That").next().unwrap().to_string())
        .unwrap_or_default();
    assert_eq!(q.few_labels.join(", "), listed, "{name}: few labels");

    // the flags and notes of each epoch
    for (k, (got, w)) in q
        .epochs
        .iter()
        .zip(want["epochs"].as_array().unwrap())
        .enumerate()
    {
        let flags: Vec<&str> = got
            .flags
            .iter()
            .map(|f| match f {
                EpochFlag::StopNotAfterStart => "stop is not after start",
                EpochFlag::OutsideSession => "outside the session",
            })
            .collect();
        assert_eq!(Value::from(flags), w["flags"], "{name}: epoch {k} flags");
        let notes = w["notes"].as_array().unwrap();
        let note = |start: &str| {
            notes
                .iter()
                .filter_map(|n| n.as_str())
                .find(|n| n.starts_with(start))
        };
        assert_eq!(
            got.short,
            note("under").is_some(),
            "{name}: epoch {k} short"
        );
        match (got.gap_to_next_s, note("overlaps"), note("only ")) {
            (None, None, None) => {}
            (Some(g), Some(_), None) => assert!(g < 0.0, "{name}: epoch {k} overlap {g}"),
            (Some(g), None, Some(n)) => {
                // CaBaNA prints the gap with two decimals
                let shown: f64 = n["only ".len()..]
                    .split(' ')
                    .next()
                    .unwrap()
                    .parse()
                    .unwrap();
                assert!(
                    g >= 0.0 && (g - shown).abs() <= 0.005 + 1e-9,
                    "{name}: epoch {k}: {g} vs {n}"
                );
            }
            (g, ..) => panic!("{name}: epoch {k}: gap {g:?} vs notes {notes:?}"),
        }
    }

    // the onset/offset pairs, from the cells as written
    let pair_rows: Vec<(String, Option<f64>, Option<f64>)> = rows
        .iter()
        .map(|[l, a, b]| (l.to_string(), cell(a), cell(b)))
        .collect();
    let pairs = pair_check(&pair_rows);
    let pc = check(checks, "ann-pairs");
    assert_eq!(verdict(pairs.verdict), pc["status"], "{name}: ann-pairs");
    assert_eq!(pairs.issues.len(), leading_count(pc), "{name}: pair rows");
    let got: Vec<(u64, &str, &str)> = pairs
        .issues
        .iter()
        .map(|i| {
            let kind = match i.kind {
                PairKind::NoStart => "no-start",
                PairKind::NoStop => "no-stop",
                PairKind::Reversed => "reversed",
                PairKind::Zero => "zero",
            };
            (i.row as u64, i.label.as_str(), kind)
        })
        .collect();
    let want_pairs: Vec<(u64, &str, &str)> = want["pairs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| {
            (
                p["row"].as_u64().unwrap(),
                p["label"].as_str().unwrap(),
                p["kind"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(got, want_pairs, "{name}: pairs");

    // merging and dropping act on the epochs as read
    let merged = merge_bouts(&epochs, limits.merge_gap_s);
    assert_eq!(
        merged.merged as u64,
        want["merge"]["merged"].as_u64().unwrap(),
        "{name}"
    );
    assert_eq!(
        merged.epochs,
        epochs_of(&want["merge"]["epochs"]),
        "{name}: merged bouts"
    );
    let kept = drop_short_bouts(&epochs, limits.min_bout_s);
    assert_eq!(
        kept.removed as u64,
        want["drop"]["removed"].as_u64().unwrap(),
        "{name}"
    );
    assert_eq!(
        kept.epochs,
        epochs_of(&want["drop"]["epochs"]),
        "{name}: kept bouts"
    );
}

#[test]
fn annotations_match_cabana() {
    let f = fixture();
    let limits = limits(&f["limits"]);
    for (name, c) in f["cases"]["annotations"].as_object().unwrap() {
        check_annotations(name, c, &c["input"], &limits);
    }
    let mut n_sessions = 0;
    for (session, s) in f["sessions"].as_object().unwrap() {
        for (file, want) in s["annotations"].as_object().unwrap() {
            let input = &s["derived"]["annotations"][file];
            check_annotations(&format!("{session}/{file}"), want, input, &limits);
            n_sessions += 1;
        }
    }
    assert_eq!(n_sessions, 6, "the example sessions' annotation files");
}

/// The parsed frame labels of a case or session.
struct FrameLabels {
    frames: Vec<i64>,
    binary: Vec<(String, Vec<Option<bool>>)>,
    categorical: Vec<Vec<Option<String>>>,
    camera: Vec<i64>,
}

fn frame_labels_of(d: &Value) -> FrameLabels {
    let ints = |v: &Value| -> Vec<i64> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_i64().unwrap())
            .collect()
    };
    let binary = d["binary"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| {
            let values = b[1]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_i64().map(|x| x == 1))
                .collect();
            (b[0].as_str().unwrap().to_string(), values)
        })
        .collect();
    let categorical = d["categorical"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            c[1].as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().map(String::from))
                .collect()
        })
        .collect();
    FrameLabels {
        frames: ints(&d["frames"]),
        binary,
        categorical,
        camera: ints(&d["cameraFrames"]),
    }
}

fn check_frame_labels(name: &str, want: &Value, derived: &Value) {
    let d = frame_labels_of(derived);
    let j = join_counts(&d.frames, &d.camera);
    assert_eq!(
        j.unscored as u64,
        want["unscored"].as_u64().unwrap(),
        "{name}: unscored"
    );
    assert_eq!(
        j.not_in_camera as u64,
        want["notInCamera"].as_u64().unwrap(),
        "{name}: not in camera"
    );
    let got = agreement(&d.frames, &d.binary, &d.categorical).unwrap();
    let want = want["agreement"].as_array().unwrap();
    assert_eq!(got.len(), want.len(), "{name}: agreement labels");
    for (g, w) in got.iter().zip(want) {
        assert_eq!(g.label, w["label"].as_str().unwrap(), "{name}");
        assert_eq!(
            g.conflicts as u64,
            w["conflicts"].as_u64().unwrap(),
            "{name}: {}",
            g.label
        );
        assert_eq!(
            g.one_source_only as u64,
            w["oneSourceOnly"].as_u64().unwrap(),
            "{name}: {}",
            g.label
        );
        let first: Vec<i64> = w["firstFrames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_i64().unwrap())
            .collect();
        assert_eq!(g.first_frames, first, "{name}: {}", g.label);
    }
}

#[test]
fn frame_labels_match_cabana() {
    let f = fixture();
    let mut n = 0;
    for (name, c) in f["cases"]["frameLabels"].as_object().unwrap() {
        if c.get("derived").is_some() {
            check_frame_labels(name, c, &c["derived"]);
            n += 1;
        }
    }
    assert_eq!(n, 4, "the cases without parse errors");
    for (session, s) in f["sessions"].as_object().unwrap() {
        if let Some(want) = s.get("frameLabels") {
            check_frame_labels(session, want, &s["derived"]["frameLabels"]);
            n += 1;
        }
    }
    assert_eq!(n, 5);
}

fn check_markers(name: &str, want: &Value, markers: &Value, span: &Value) {
    let markers = markers.as_array().unwrap();
    let times: Vec<f64> = markers.iter().map(|m| m[1].as_f64().unwrap()).collect();
    assert_eq!(
        markers.len() as u64,
        want["count"].as_u64().unwrap(),
        "{name}: count"
    );
    let outside = markers_outside(&times, span[0].as_f64().unwrap(), span[1].as_f64().unwrap());
    let got: Vec<(&str, f64)> = outside
        .iter()
        .map(|&i| (markers[i][0].as_str().unwrap(), times[i]))
        .collect();
    let want: Vec<(&str, f64)> = want["outside"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["label"].as_str().unwrap(), m["timeS"].as_f64().unwrap()))
        .collect();
    assert_eq!(got, want, "{name}: outside the recording");
}

#[test]
fn markers_match_cabana() {
    let f = fixture();
    for name in ["inside", "outside"] {
        let c = &f["cases"]["markers"][name];
        check_markers(name, c, &c["derived"]["markers"], &c["derived"]["span"]);
    }
    let s = &f["sessions"]["simulated_tone_ttl"];
    check_markers(
        "simulated_tone_ttl",
        &s["markers"],
        &s["derived"]["markers"],
        &s["derived"]["span"],
    );
}

/// A CaBaNA agreement (camelCase) as the port's.
fn agreement_of(v: &Value) -> Agreement {
    Agreement {
        label: v["label"].as_str().unwrap().to_string(),
        conflicts: v["conflicts"].as_u64().unwrap() as usize,
        first_frames: v["firstFrames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_i64().unwrap())
            .collect(),
        one_source_only: v["oneSourceOnly"].as_u64().unwrap() as usize,
    }
}

#[test]
fn registry_matches_cabana() {
    let f = fixture();
    for (name, c) in f["cases"]["registry"].as_object().unwrap() {
        let inputs: Vec<LabelInput> = serde_json::from_value(c["input"]["inputs"].clone()).unwrap();
        let agreements: Vec<Agreement> = c["input"]["agreements"]
            .as_array()
            .unwrap()
            .iter()
            .map(agreement_of)
            .collect();
        let got = label_registry(&inputs, &agreements);
        let want = c["entries"].as_array().unwrap();
        assert_eq!(got.len(), want.len(), "{name}");
        for (g, w) in got.iter().zip(want) {
            let source = |s| serde_json::to_value(s).unwrap();
            assert_eq!(g.name, w["name"], "{name}");
            assert_eq!(source(g.source), w["source"], "{name}");
            assert_eq!(
                (g.file.as_str(), g.slot.as_str()),
                (w["file"].as_str().unwrap(), w["slot"].as_str().unwrap())
            );
            assert_eq!(g.count as u64, w["count"].as_u64().unwrap(), "{name}");
            assert_eq!(
                g.blocked,
                w["blocked"].as_bool().unwrap(),
                "{name}: {}",
                g.name
            );
            // CaBaNA's sentences, rebuilt from the structure
            let mut problems: Vec<String> = g
                .duplicate_in
                .iter()
                .map(|d| {
                    let src = source(d.source).as_str().unwrap().replacen('_', " ", 1);
                    format!(
                        "Duplicate label: also in {} ({src}). Rename one or unload a file.",
                        d.file
                    )
                })
                .collect();
            problems.extend(g.disagreements.iter().map(|d| {
                let frames: Vec<String> = d.first_frames.iter().map(i64::to_string).collect();
                format!(
                    "Binary column and category disagree on {} frame(s), first: {}.",
                    d.conflicts,
                    frames.join(", ")
                )
            }));
            assert_eq!(Value::from(problems), w["problems"], "{name}: {}", g.name);
        }
    }
}

#[test]
fn the_cases_reach_every_verdict() {
    let f = fixture();
    let statuses: Vec<String> = f["cases"]["annotations"]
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
    for want in [
        "ann-total=pass",
        "ann-total=fail",
        "ann-times=warn",
        "ann-range=warn",
        "ann-merge=warn",
        "ann-short=warn",
        "ann-few=warn",
        "ann-pairs=warn",
        "ann-pairs=pass",
    ] {
        assert!(statuses.iter().any(|s| s == want), "no case gives {want}");
    }
}
