"""Position, timing and behavior checks from Python: the same verdicts and counts as CaBaNA's GUI.

The fixtures are CaBaNA's output (see their ``about``); ``crates/cabana/tests/qc_position.rs``,
``qc_timing.rs``, ``qc_behavior.rs`` and the ``tests/wasm-qc-*.mjs`` files check the native and WASM builds
against them. The behavior cases skip CaBaNA's file-parse errors (frame-label cases
``duplicateFrames`` and ``notBinary``, marker cases ``badRows`` and ``noTimeColumn``).
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import pytest

from calab import cabana

FIXTURES = Path(__file__).parents[2] / "crates" / "cabana" / "tests" / "fixtures"
CASES = json.loads((FIXTURES / "qc_timing.json").read_text())["cases"]


def load_tree(folder: Path) -> dict:
    """A fixture folder as one document: ``<key>.json`` is that key's value, a subfolder a key
    split further (see the folder's README)."""
    out: dict = {}
    for p in sorted(folder.iterdir()):
        if p.is_dir():
            out[p.name] = load_tree(p)
        elif p.suffix == ".json":
            out[p.name.removesuffix(".json")] = json.loads(p.read_text())
    return out


BEHAVIOR = load_tree(FIXTURES / "qc_behavior")
LIMITS = BEHAVIOR["limits"]
POSITION = load_tree(FIXTURES / "qc_position")["cases"]["position"]


def check(checks: list[dict], check_id: str) -> dict:
    return next(c for c in checks if c["id"] == check_id)


def leading_count(c: dict) -> int:
    m = re.match(r"\d+", c.get("value", ""))
    return int(m.group()) if m else 0


@pytest.mark.parametrize("name", sorted(CASES["timing"]))
def test_timing_report_matches_cabana(name: str) -> None:
    c = CASES["timing"][name]
    r = cabana.timing_report(np.asarray(c["input"]["timeStampMs"], dtype=float) / 1000)
    want = c["report"]
    assert (r["n_frames"], r["n_dropped"], r["gap_frames"]) == (
        want["nFrames"],
        want["nDropped"],
        want["gapFrames"],
    )
    assert r["gap_start_s"] == want["gapStart"]
    for key, theirs in [
        ("fs_median_hz", "fsMedian"),
        ("fs_mean_hz", "fsMean"),
        ("dropped_fraction", "droppedFraction"),
        ("jitter_s", "jitterS"),
    ]:
        assert r[key] == pytest.approx(want[theirs], rel=1e-12, abs=1e-15)
    assert r["verdict"] == c["checks"][0]["status"]


@pytest.mark.parametrize("name", sorted(CASES["alignment"]))
def test_alignment_matches_cabana(name: str) -> None:
    c = CASES["alignment"][name]
    neural_t = c["input"]["neuralT"]
    frames = cabana.frame_counts(len(neural_t), [n for _, n in c["input"]["frames"]])
    want = check(c["checks"], "align-frames")
    assert frames["verdict"] == want["status"]
    assert len(frames["mismatched"]) == leading_count(want)

    cov = cabana.camera_coverage(neural_t, c["input"]["cameraT"])
    want = check(c["checks"], "align-span")
    assert (cov["verdict"], cov["n_outside"]) == (want["status"], leading_count(want))


def test_clock_progress_matches_cabana() -> None:
    c = CASES["clockProgress"]
    p = cabana.clock_progress(c["input"]["a"], c["input"]["b"])
    t, a_pct, b_pct = c["output"]
    assert p["t"] == t
    for got, want in [(p["a_pct"], a_pct), (p["b_pct"], b_pct)]:
        assert [g is None for g in got] == [w is None for w in want]
        assert [g for g in got if g is not None] == pytest.approx([w for w in want if w is not None])


def test_errors_are_value_errors() -> None:
    with pytest.raises(ValueError, match="time stamps"):
        cabana.timing_report([1.0])
    with pytest.raises(ValueError, match="camera times"):
        cabana.camera_coverage([0.0, 1.0], [])


# ---- behavior ----

FLAGS = {"stop_not_after_start": "stop is not after start", "outside_session": "outside the session"}
PAIR_KINDS = {"no_start": "no-start", "no_stop": "no-stop", "reversed": "reversed", "zero": "zero"}
ANNOTATION_RUNS = [
    (f"{name}", c, c["input"]) for name, c in BEHAVIOR["cases"]["annotations"].items()
] + [
    (f"{session}/{file}", want, s["derived"]["annotations"][file])
    for session, s in BEHAVIOR["sessions"].items()
    for file, want in s["annotations"].items()
]
FRAME_LABEL_RUNS = [
    (name, c, c["derived"]) for name, c in BEHAVIOR["cases"]["frameLabels"].items() if "derived" in c
] + [
    (session, s["frameLabels"], s["derived"]["frameLabels"])
    for session, s in BEHAVIOR["sessions"].items()
    if "frameLabels" in s
]


def as_number(cell: str) -> float:
    """JavaScript's ``Number(cell)``: a blank cell is 0."""
    return 0.0 if cell.strip() == "" else float(cell)


def blank_is_nan(cell: str) -> float:
    try:
        v = float(cell)
    except ValueError:
        return float("nan")
    return v if np.isfinite(v) else float("nan")


def epoch_columns(table: dict) -> tuple[list[str], list[list[str]]]:
    def at(part: str) -> int:
        return next(i for i, c in enumerate(table["columns"]) if part in c.lower())

    li, si, ei = at("label"), at("start"), at("stop")
    rows = table["rows"]
    return [r[li] for r in rows], [[r[si] for r in rows], [r[ei] for r in rows]]


def as_epochs(r: dict) -> list[tuple[str, float, float]]:
    return [(e["label"], e["start_s"], e["stop_s"]) for e in r["epochs"]]


@pytest.mark.parametrize(("name", "want", "inp"), ANNOTATION_RUNS, ids=[r[0] for r in ANNOTATION_RUNS])
def test_annotations_match_cabana(name: str, want: dict, inp: dict) -> None:
    labels, cells = epoch_columns(inp["table"])
    starts, stops = ([as_number(c) for c in col] for col in cells)
    limits = {
        "max_error_pct": LIMITS["annotPct"],
        "min_bout_s": LIMITS["minBoutS"],
        "merge_gap_s": LIMITS["mergeGapS"],
    }
    q = cabana.annotation_qc(labels, starts, stops, inp["durationS"], limits)
    total = check(want["checks"], "ann-total")
    assert (q["total"]["verdict"], q["total"]["count"]) == (total["status"], leading_count(total))
    for check_id, got in [
        ("ann-times", q["times"]),
        ("ann-range", q["range"]),
        ("ann-merge", q["close"]),
        ("ann-short", q["short"]),
    ]:
        c = check(want["checks"], check_id)
        assert (got["verdict"], got["count"]) == (c["status"], leading_count(c)), check_id
    few = check(want["checks"], "ann-few")
    m = re.match(r"Fewer than 5 epochs: (.*)\. That", few["detail"])
    assert (q["few_verdict"], ", ".join(q["few_labels"])) == (few["status"], m.group(1) if m else "")

    for k, (got, w) in enumerate(zip(q["epochs"], want["epochs"], strict=True)):
        assert [FLAGS[f] for f in got["flags"]] == w["flags"], k
        assert got["short"] == any(n.startswith("under") for n in w["notes"]), k
        only = next((n for n in w["notes"] if n.startswith("only ")), None)
        if any(n.startswith("overlaps") for n in w["notes"]):
            assert got["gap_to_next_s"] < 0, k
        elif only:
            # CaBaNA prints the gap with two decimals
            assert got["gap_to_next_s"] == pytest.approx(float(only.split()[1]), abs=0.005 + 1e-9), k
        else:
            assert got["gap_to_next_s"] is None, k

    pairs = cabana.pair_check(
        labels, [blank_is_nan(c) for c in cells[0]], [blank_is_nan(c) for c in cells[1]]
    )
    pc = check(want["checks"], "ann-pairs")
    assert (pairs["verdict"], len(pairs["issues"])) == (pc["status"], leading_count(pc))
    assert [{**i, "kind": PAIR_KINDS[i["kind"]]} for i in pairs["issues"]] == want["pairs"]

    merged = cabana.merge_bouts(labels, starts, stops, LIMITS["mergeGapS"])
    assert merged["merged"] == want["merge"]["merged"]
    assert as_epochs(merged) == [(e["label"], e["start"], e["stop"]) for e in want["merge"]["epochs"]]
    kept = cabana.drop_short_bouts(labels, starts, stops, LIMITS["minBoutS"])
    assert kept["removed"] == want["drop"]["removed"]
    assert as_epochs(kept) == [(e["label"], e["start"], e["stop"]) for e in want["drop"]["epochs"]]


@pytest.mark.parametrize(("name", "want", "d"), FRAME_LABEL_RUNS, ids=[r[0] for r in FRAME_LABEL_RUNS])
def test_frame_labels_match_cabana(name: str, want: dict, d: dict) -> None:
    j = cabana.join_counts(d["frames"], d["cameraFrames"])
    assert j == {"unscored": want["unscored"], "not_in_camera": want["notInCamera"]}
    got = cabana.frame_agreement(
        d["frames"],
        {n: v for n, v in d["binary"]},
        {n: v for n, v in d["categorical"]},
    )
    assert got == [
        {
            "label": g["label"],
            "conflicts": g["conflicts"],
            "first_frames": g["firstFrames"],
            "one_source_only": g["oneSourceOnly"],
        }
        for g in want["agreement"]
    ]


MARKER_RUNS = [
    (n, BEHAVIOR["cases"]["markers"][n], BEHAVIOR["cases"]["markers"][n]["derived"])
    for n in ("inside", "outside")
] + [
    (
        "simulated_tone_ttl",
        BEHAVIOR["sessions"]["simulated_tone_ttl"]["markers"],
        BEHAVIOR["sessions"]["simulated_tone_ttl"]["derived"],
    )
]


@pytest.mark.parametrize(("name", "want", "d"), MARKER_RUNS, ids=[r[0] for r in MARKER_RUNS])
def test_markers_outside_match_cabana(name: str, want: dict, d: dict) -> None:
    markers = d["markers"]
    assert len(markers) == want["count"]
    outside = cabana.markers_outside([t for _, t in markers], *d["span"])
    assert [{"label": markers[i][0], "timeS": markers[i][1]} for i in outside] == want["outside"]


@pytest.mark.parametrize("name", sorted(BEHAVIOR["cases"]["registry"]))
def test_label_registry_matches_cabana(name: str) -> None:
    c = BEHAVIOR["cases"]["registry"][name]
    agreements = [
        {
            "label": g["label"],
            "conflicts": g["conflicts"],
            "first_frames": g["firstFrames"],
            "one_source_only": g["oneSourceOnly"],
        }
        for g in c["input"]["agreements"]
    ]
    got = cabana.label_registry(c["input"]["inputs"], agreements)
    assert len(got) == len(c["entries"])
    for g, w in zip(got, c["entries"], strict=True):
        keys = ("name", "source", "file", "slot", "count", "blocked")
        assert [g[k] for k in keys] == [w[k] for k in keys]
        # CaBaNA's sentences, rebuilt from the structure
        problems = [
            f"Duplicate label: also in {d['file']} ({d['source'].replace('_', ' ', 1)}). "
            "Rename one or unload a file."
            for d in g["duplicate_in"]
        ] + [
            f"Binary column and category disagree on {d['conflicts']} frame(s), "
            f"first: {', '.join(map(str, d['first_frames']))}."
            for d in g["disagreements"]
        ]
        assert problems == w["problems"], g["name"]


def test_behavior_errors_are_value_errors() -> None:
    with pytest.raises(ValueError, match="pair_check"):
        cabana.pair_check(["a"], [], [])
    with pytest.raises(ValueError, match="annotation_qc: limits"):
        cabana.annotation_qc([], [], [], 10.0, {"min_bout_s": "x"})  # type: ignore[dict-item]
    with pytest.raises(ValueError, match="binary column a"):
        cabana.frame_agreement([0], {"a": [2]}, {"c": ["a"]})


def position_series(inp: dict) -> tuple[list[int], np.ndarray, np.ndarray, np.ndarray] | None:
    """Position rows joined to timestamp rows by frame number, as the port takes them.

    Returns frames, times (s), x and y, reading (-1, -1) as lost; ``None`` when a position
    row has no timestamp (CaBaNA leaves that sample out of the speed check, the port has no
    time for it: the case is skipped).
    """
    time_of = {int(float(f)): float(ms) / 1000 for f, ms, *_ in inp["timestamps"]["rows"]}
    frames, t, x, y = [], [], [], []
    for f, px, py in inp["position"]["rows"]:
        if int(float(f)) not in time_of:
            return None
        lost = float(px) == -1 and float(py) == -1
        frames.append(int(float(f)))
        t.append(time_of[int(float(f))])
        x.append(np.nan if lost else float(px))
        y.append(np.nan if lost else float(py))
    return frames, np.array(t), np.array(x), np.array(y)


POSITION_RUNS = [
    (name, c, series)
    for name, c in sorted(POSITION.items())
    if (series := position_series(c["input"])) is not None
]


def test_position_cases_skip_only_missing_timestamps() -> None:
    assert [n for n in POSITION if n not in {r[0] for r in POSITION_RUNS}] == ["missingTimestamps"]


@pytest.mark.parametrize(("name", "c", "series"), POSITION_RUNS, ids=[r[0] for r in POSITION_RUNS])
def test_position_matches_cabana(name: str, c: dict, series: tuple) -> None:
    frames, t, x, y = series
    scale = c["input"]["scale"]
    params = {} if scale == 1 else {"preprocess": {"arena": {"cm_per_px": 1 / scale}}}
    r = cabana.position_qc(t, x, y, "cm" if scale == 1 else "px", params)
    rep = r["report"]
    for key, theirs in [
        ("lost_verdict", "missing"),
        ("lost_stretch_verdict", "gap"),
        ("jump_verdict", "jumps"),
    ]:
        assert rep[key] == check(c["checks"], theirs)["status"], key
    assert rep["n_steps"] == c["speedSamples"]
    assert rep["fastest_cm_s"] == pytest.approx(c["maxSpeed"], rel=1e-12, abs=1e-15)
    landed = [frames[i] for i, f in enumerate(r["flags"]) if f & 4]
    assert landed == c["jumpFrames"]
    assert rep["n_jumps"] == len(c["jumpFrames"])

    # the review list: jumps and lost stretches over 1 s, by start
    limit_s = 1.0
    events = [
        e
        for e in r["events"]
        if e["kind"] == "jump"
        or (e["kind"] in ("lost", "gap") and e["value"] * rep["mean_interval_s"] > limit_s)
    ]
    events.sort(key=lambda e: e["start_s"])
    assert len(events) == len(c["segments"])
    for e, w in zip(events, c["segments"], strict=True):
        assert ("jump" if e["kind"] == "jump" else "lost") == w["kind"]
        assert (e["first_sample"], e["last_sample"]) == (w["first"], w["last"])
        assert (frames[e["first_sample"]], frames[e["last_sample"]]) == (w["firstFrame"], w["lastFrame"])
        assert (e["start_s"], e["stop_s"]) == pytest.approx((w["start"], w["stop"]), rel=1e-12)
        if w["kind"] == "jump":
            assert e["value"] == pytest.approx(w["peak"], rel=1e-12)
            rows = list(range(e["first_sample"] + 1, e["last_sample"]))
            assert rows == w["jumpRows"]
            assert [frames[i] for i in rows] == w["jumpRowFrames"]
        else:
            assert e["value"] == w["n"]


def test_old_position_limits_are_ignored_and_bad_ones_refused() -> None:
    t = np.arange(10) / 30
    x = np.linspace(0, 1, 10)
    old = {"qc": {"jump_speed_cm_s": 300, "event_merge_s": 0.5}}
    assert cabana.position_qc(t, x, x, "cm", old)["report"]["n_jumps"] == 0
    with pytest.raises(ValueError, match="qc.max_jump_fraction"):
        cabana.position_qc(t, x, x, "cm", {"qc": {"max_jump_fraction": 2}})
    with pytest.raises(ValueError, match="units"):
        cabana.position_qc(t, x, x, "mm")
