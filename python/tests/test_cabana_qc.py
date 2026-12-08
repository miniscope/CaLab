"""Timing checks from Python: the same verdicts and counts as CaBaNA's GUI.

The fixture is CaBaNA's output (see its ``about``); ``crates/cabana/tests/qc_timing.rs``
and ``tests/wasm-qc-timing.mjs`` check the native and WASM builds against it.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np
import pytest

from calab import cabana

FIXTURE = Path(__file__).parents[2] / "crates" / "cabana" / "tests" / "fixtures" / "qc_timing.json"
CASES = json.loads(FIXTURE.read_text())["cases"]


def check(checks: list[dict], check_id: str) -> dict:
    return next(c for c in checks if c["id"] == check_id)


def leading_count(c: dict) -> int:
    m = re.match(r"\d+", c["value"])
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
