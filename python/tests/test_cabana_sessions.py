"""``analyze_auroc_session`` and ``analyze_peth_session`` on the example project: the behaviour
sources are read from the artifact, runs are deterministic and the record has the app's keys."""

from __future__ import annotations

import dataclasses
from pathlib import Path

import numpy as np
import pytest

from calab import cabana
from calab.project import Project

ANIMAL = Path(__file__).parent / "fixtures" / "ts" / "cabana-app"
SESSION = "2026_12_01/10_00_00"
PARAMS = {
    "null": {"n_shuffles": 49, "min_shift_s": 10.0},
    "peth": {
        "pre_s": 2.0,
        "post_s": 2.0,
        "baseline_start_s": -1.0,
        "baseline_end_s": 0.0,
        "response_end_s": 1.0,
        "min_events": 2,
        "min_epoch_s": 0.0,
    },
}
RECORD_KEYS = {
    "analysis",
    "seed",
    "rng_version",
    "core_version",
    "analysis_id",
    "plan_hash",
    "n_shuffles",
    "activity_source",
    "cells",
    "frames",
    "warnings",
}


@pytest.fixture(scope="module")
def session() -> cabana.SessionData:
    return cabana.load_session(Project.open(ANIMAL), SESSION)


def _bits(a: np.ndarray) -> bytes:
    return np.ascontiguousarray(a, dtype=np.float64).tobytes()


def test_auroc_from_epochs_is_deterministic(session):
    spec = {"source": "epochs", "set": "zone_annotations", "values": ["center", "periphery"]}
    a = cabana.analyze_auroc_session(session, PARAMS, spec)
    b = cabana.analyze_auroc_session(session, a.params, spec)
    assert RECORD_KEYS | {"comparisons", "states"} <= set(a.record)
    assert a.record["analysis"] == "auroc" and a.record["states"] == spec
    assert a.record["analysis_id"] == cabana.AUROC_ANALYSIS_ID
    assert a.record["cells"] == 24 and a.record["frames"] == 3600
    assert [c["name"] for c in a.record["comparisons"]] == [c.name for c in a.auroc.comparisons]
    assert a.record["plan_hash"] == a.record["comparisons"][0]["plan_hash"]
    for ca, cb in zip(a.auroc.comparisons, b.auroc.comparisons, strict=True):
        assert _bits(ca.p) == _bits(cb.p) and _bits(ca.auroc) == _bits(cb.auroc)
    assert a.record == b.record


def test_auroc_reports_the_speed_confound_when_the_position_preprocesses(session):
    spec = {"source": "epochs", "set": "zone_annotations", "values": ["center", "periphery"]}
    p = {**PARAMS, "preprocess": {"arena": {"cm_per_px": 0.1}}}
    run = cabana.analyze_auroc_session(session, p, spec)
    assert run.record["comparisons"][0]["speed_ks"] is not None
    with pytest.raises(ValueError, match="cm_per_px"):
        cabana.analyze_auroc_session(session, {**PARAMS, "auroc": {"speed_strata": True}}, spec)


def test_short_session_warning_follows_the_setting(session):
    spec = {"source": "epochs", "set": "zone_annotations", "values": ["center", "periphery"]}
    run = cabana.analyze_auroc_session(session, PARAMS, spec)
    assert any(
        w.startswith("The session is 120 s, shorter than 600 s") for w in run.record["warnings"]
    )
    long = {**PARAMS, "inference": {"short_session_s": 60.0}}
    run = cabana.analyze_auroc_session(session, long, spec)
    assert not any("shorter than" in w for w in run.record["warnings"])


def test_auroc_from_labels_reads_rows_with_a_time(session):
    b = session.behavior
    frames = [int(f) for f in b.camera_frames[::10]]
    labelled = ["a" if (i // 30) % 2 == 0 else "b" for i in range(len(frames))]
    labelled[3] = None
    labels = {
        "clock": "camera",
        "frames": frames + [10**6],
        "columns": [{"name": "state", "kind": "categorical", "values": [*labelled, "a"]}],
    }
    s2 = dataclasses.replace(session, behavior=dataclasses.replace(b, frame_labels=labels))
    spec = {"source": "labels", "column": "state", "values": ["a", "b"]}
    a = cabana.analyze_auroc_session(s2, PARAMS, spec)
    c = a.auroc.comparisons[0]
    assert c.n_pos > 0 and c.n_neg > 0
    assert _bits(c.p) == _bits(
        cabana.analyze_auroc_session(s2, PARAMS, spec).auroc.comparisons[0].p
    )
    ev = {"source": "label_onsets", "set": "state", "value": "b"}
    assert len(cabana.analyze_peth_session(s2, PARAMS, ev).peth.event_frames) >= 1


def test_peth_from_markers_and_epoch_edges(session):
    markers = {"source": "markers", "set": "tones", "value": None}
    a = cabana.analyze_peth_session(session, PARAMS, markers)
    b = cabana.analyze_peth_session(session, a.params, markers)
    assert RECORD_KEYS | {"events"} <= set(a.record) and a.record["events"] == markers
    assert a.record["analysis_id"] == cabana.PETH_ANALYSIS_ID
    assert a.peth.enough_events
    assert _bits(a.peth.response_p) == _bits(b.peth.response_p)
    assert a.record["plan_hash"] == str(a.peth.plan_hash)
    for src in ("epoch_onsets", "epoch_offsets"):
        spec = {"source": src, "set": "zone_annotations", "value": "center"}
        run = cabana.analyze_peth_session(session, PARAMS, spec)
        assert run.peth.n_events_given > 0


def test_peth_warnings_are_the_agreed_sentences(session):
    gap = {**PARAMS, "peth": {**PARAMS["peth"], "baseline_end_s": -0.5}}
    spec = {"source": "markers", "set": "tones", "value": None}
    w = cabana.analyze_peth_session(session, gap, spec).record["warnings"]
    assert (
        "The baseline window ends 0.5 s before the response window starts. The gap keeps "
        "anticipatory activity out of the baseline, but a drift faster than about 10 s can then "
        "look like a response (false positives up to 0.16 in tools/cabana-eval/results/2026-12-01-peth.md); "
        "a baseline that ends at onset avoids this."
    ) in w


def test_missing_sources_are_refused(session):
    with pytest.raises(ValueError, match="no epoch set"):
        cabana.analyze_auroc_session(
            session, PARAMS, {"source": "epochs", "set": "x", "values": ["a", "b"]}
        )
    with pytest.raises(ValueError, match="no marker set"):
        cabana.analyze_peth_session(
            session, PARAMS, {"source": "markers", "set": "x", "value": None}
        )
    with pytest.raises(ValueError, match="per-frame labels"):
        cabana.analyze_auroc_session(
            session, PARAMS, {"source": "labels", "column": "x", "values": ["a", "b"]}
        )
