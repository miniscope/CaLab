"""PETH from Python: bit parity with native Rust and WASM, and the Python API's contract."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from calab import cabana
from calab._ext import _cabana

FIXTURE = Path(__file__).parents[2] / "crates" / "cabana" / "tests" / "fixtures" / "peth.json"
CASES = json.loads(FIXTURE.read_text())["cases"]


def same_bits(got, want: list[str]) -> bool:
    """IEEE bits of ``got`` equal the fixture's hex bits (any NaN equals any NaN)."""
    g = np.asarray(got, dtype=np.float64).ravel()
    if g.size != len(want):
        return False
    for v, w in zip(g, want, strict=True):
        wb = np.array([int(w, 16)], dtype=np.uint64).view(np.float64)[0]
        if np.isnan(wb):
            if not np.isnan(v):
                return False
        elif f"{int(np.array([v]).view(np.uint64)[0]):016x}" != w:
            return False
    return True


def first_period_times(ev: dict) -> np.ndarray:
    """``first_s + i * period_s`` for ``i`` in ``0..n_events`` (periodic cases)."""
    return ev["first_s"] + np.arange(ev["n_events"]) * ev["period_s"]


def events_of(c: dict, sim) -> tuple[np.ndarray, int]:
    """The case's event times, derived as ``tests/common/peth.rs`` derives them."""
    ev = c["events"]
    edge = "offset" if ev.get("edge") == 1 else "onset"
    min_epoch = ev.get("min_epoch_s", 0.0)
    if ev["kind"] == "markers":
        return cabana.camera_to_neural(sim.events_s, c["params"]), 0
    if ev["kind"] == "epochs":
        starts = sim.events_s
        stops = starts + np.where(np.arange(starts.size) % 2 == 0, ev["long_s"], ev["short_s"])
        return cabana.epoch_events(starts, stops, edge, min_epoch)[:2]
    if ev["kind"] == "periodic":
        return first_period_times(ev), 0
    on = np.zeros(sim.neural_t.size, dtype=np.uint8)
    for a, n in c["out"]["label_runs"]:
        on[a : a + n] = 1
    return cabana.label_events(on, sim.neural_t, edge, min_epoch)[:2]


@pytest.mark.parametrize("c", CASES, ids=[c["name"] for c in CASES])
def test_peth_bit_identical_to_native_rust(c):
    """Simulation, event derivation and every PETH output through PyO3 equal the native
    result the fixture holds, bit for bit (the WASM build is held to the same file)."""
    sim = _cabana.simulate_event_session(
        int(c["seed"]),
        c["fs_hz"],
        c["duration_s"],
        c["mean_iti_s"],
        c["min_iti_s"],
        np.array(c["group_sizes"], dtype=np.uint32),
        np.array(c["group_gains"], dtype=np.float64),
        c["latency_s"],
        c["response_s"],
        c["regime"],
        c["activity"],
    )
    times, n_short = events_of(c, sim)
    out = c["out"]
    assert same_bits(times, out["events_s"])
    assert n_short == out["n_short"]
    assert c["analysis"] == cabana.PETH_ANALYSIS_ID
    r = cabana.peth(
        sim.activity.reshape(sim.n_cells, -1), sim.neural_t, times, c["params"], c["analysis"]
    )
    assert str(r.plan_hash) == out["plan_hash"]
    assert (r.n_outside, r.n_edge, r.n_overlap) == (
        out["n_outside"],
        out["n_edge"],
        out["n_overlap"],
    )
    assert r.enough_events == out["enough_events"]
    assert same_bits([r.period_s], out["period_s"])
    assert same_bits([r.baseline_gap_s], out["baseline_gap_s"])
    assert r.event_frames.tolist() == out["event_frames"]
    assert r.responsive.tolist() == out["responsive"]
    assert r.latency_sign.tolist() == out["latency_sign"]
    for key in (
        "bin_times_s",
        "response",
        "response_t",
        "response_p",
        "response_p_adj",
        "response_null_mean",
        "response_null_sd",
        "modulation_index",
        "trial_diffs",
        "curve",
        "curve_sem",
        "null_mean",
        "band_lo",
        "band_hi",
        "sim_threshold",
        "latency_s",
    ):
        assert same_bits(getattr(r, key), out[key]), key


def test_a_constant_response_gives_the_exact_curve():
    fs = 10.0
    t = np.arange(3000) / fs
    events = 30.0 * np.arange(1, 10)
    x = np.full(3000, 0.5)
    for e in events:
        f = int(e * fs)
        x[f : f + 20] += 2.0
    r = cabana.peth(x, t, events, {"null": {"n_shuffles": 199}})
    assert r.response.tolist() == [2.0]
    assert r.curve.shape == (1, r.bin_times_s.size)
    on = (r.bin_times_s >= -1e-9) & (r.bin_times_s < 2.0 - 1e-9)
    assert np.all(r.curve[0, on] == 2.0) and np.all(r.curve[0, ~on] == 0.0)
    assert r.trial_diffs.shape == (1, 9)
    assert r.response_p[0] <= 2 / 200
    assert r.latency_s[0] == 0.0


def test_bad_input_is_a_value_error():
    t = np.arange(100) / 10.0
    with pytest.raises(ValueError, match="activity of length"):
        cabana.peth(np.zeros((1, 99)), t, [5.0])
    with pytest.raises(ValueError, match="does not end after it starts"):
        cabana.epoch_events([2.0], [1.0])
    with pytest.raises(KeyError):
        cabana.label_events(np.zeros(100), t, "middle")


def test_events_closer_than_the_gap_to_the_previous_one_are_counted_not_kept():
    """The gap rule through PyO3: a gap of exactly min_gap_s keeps the event, a shorter one
    drops it, and the gap is measured from the end of the previous epoch."""
    times, n_short, n_close = cabana.epoch_events(
        [0.0, 2.0, 2.5, 10.0], [1.0, 2.3, 3.0, 11.0], "onset", 0.0, 1.0
    )
    np.testing.assert_array_equal(times, [0.0, 2.0, 10.0])
    assert (n_short, n_close) == (0, 1)

    t = np.arange(120) / 10.0
    on = np.zeros(t.size, dtype=np.uint8)
    for a, b in [(5, 10), (20, 25), (27, 30), (50, 60)]:
        on[a:b] = 1
    times, n_short, n_close = cabana.label_events(on, t, "onset", 0.0, 1.0)
    np.testing.assert_array_equal(times, t[[5, 20, 50]])
    assert (n_short, n_close) == (0, 1)
