"""Bout cleaning from ``preprocess.bouts``: off by default, merge then remove when set."""

from __future__ import annotations

import pytest

from calab import cabana

LABELS = ["a", "b", "a", "b"]
STARTS = [0.0, 1.1, 1.3, 5.0]
STOPS = [1.0, 1.2, 2.0, 6.0]


def test_off_by_default() -> None:
    out = cabana.clean_bouts(LABELS, STARTS, STOPS)
    assert (out["merged"], out["removed"]) == (0, 0)
    assert [e["start_s"] for e in out["epochs"]] == STARTS


def test_merges_then_removes_short_bouts() -> None:
    params = {"preprocess": {"bouts": {"merge_gap_s": 0.5, "min_bout_s": 0.25}}}
    out = cabana.clean_bouts(LABELS, STARTS, STOPS, params)
    assert [(e["label"], e["start_s"], e["stop_s"]) for e in out["epochs"]] == [
        ("a", 0.0, 2.0),
        ("b", 5.0, 6.0),
    ]
    assert (out["merged"], out["removed"]) == (1, 1)


def test_refuses_a_negative_setting() -> None:
    with pytest.raises(ValueError):
        cabana.clean_bouts(LABELS, STARTS, STOPS, {"preprocess": {"bouts": {"min_bout_s": -1}}})
