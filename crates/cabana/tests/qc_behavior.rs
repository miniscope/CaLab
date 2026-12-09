//! The annotation checks against CaBaNA: every annotation case and example
//! session's annotation file in `tests/fixtures/qc_behavior.json` (CaBaNA's GUI
//! outputs) must give the same verdicts, counts and flags here.

use calab_cabana::qc::behavior::{
    annotation_qc, drop_short_bouts, merge_bouts, pair_check, AnnotationLimits, Epoch, EpochFlag,
    PairKind,
};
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
