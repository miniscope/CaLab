"""auROC from Python: bit parity with native Rust (and so with WASM) on the shared case set,
and the analysis' contracts through the Python surface."""

from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from calab import cabana
from calab._ext import _cabana

FIXTURE = Path(__file__).parents[2] / "crates" / "cabana" / "tests" / "fixtures" / "auroc.json"
CASES = json.loads(FIXTURE.read_text())["cases"]


def _bits(values: Any) -> list[str]:
    """IEEE bits of floats as the fixture writes them."""
    return [struct.pack(">d", float(v)).hex() for v in values]


def _fnv(data: bytes) -> str:
    h = 0xCBF29CE484222325
    for b in data:
        h = ((h ^ b) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return str(h)


def _assert_bits(got: Any, want: list[str], label: str) -> None:
    assert len(got) == len(want), label
    for i, (g, w) in enumerate(zip(_bits(got), want, strict=True)):
        if math.isnan(struct.unpack(">d", bytes.fromhex(w))[0]):
            assert math.isnan(struct.unpack(">d", bytes.fromhex(g))[0]), f"{label}[{i}]"
        else:
            assert g == w, f"{label}[{i}]"


def _states(case: dict[str, Any], sim: Any, n: int) -> cabana.States:
    st = case["states"]
    names = case["state_names"]
    frame_t = np.arange(n) / case["fs_hz"]
    if st["kind"] == "sim":
        native = sim.states
        member = np.asarray(native.member).reshape(native.n_states, n)
        return cabana.States(names=names, member=member, scored=np.asarray(native.scored))
    if st["kind"] == "bouts":
        bouts = list(zip(st["state"], st["start_s"], st["stop_s"], strict=True))
        return cabana.states_from_bouts(frame_t, names, bouts, st["camera"], case["params"])
    return cabana.states_from_labels(
        frame_t, names, st["sample_t"], st["labels"], st["camera"], case["params"]
    )


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_python_reproduces_the_native_fixture_bit_for_bit(case: dict[str, Any]) -> None:
    g = case["groups"]
    sim = _cabana.simulate_state_session(
        case["seed"],
        case["fs_hz"],
        case["duration_s"],
        case["speed_means"],
        [int(x[0]) for x in g],
        [x[1] for x in g],
        [x[2] for x in g],
        case["regime"],
        case["activity"],
    )
    out = case["out"]
    act = np.asarray(sim.activity)
    assert [_fnv(act.tobytes()), _fnv(np.asarray(sim.speed_cm_s).tobytes())] == out["sim_hash"]
    n = act.size // sim.n_cells
    states = _states(case, sim, n)
    assert [
        _fnv(np.ascontiguousarray(states.member, dtype=np.uint8).tobytes()),
        _fnv(np.ascontiguousarray(states.scored, dtype=np.uint8).tobytes()),
    ] == out["states_hash"]
    r = cabana.auroc(
        act.reshape(sim.n_cells, n),
        sim.fs_hz,
        states,
        sim.speed_cm_s,
        case["params"],
        case["analysis"],
    )
    assert (r.frames_per_bin, r.n_samples, r.n_mixed_dropped, r.min_shift_samples) == (
        out["frames_per_bin"],
        out["n_samples"],
        out["n_mixed_dropped"],
        out["min_shift_samples"],
    )
    assert len(r.comparisons) == len(out["comparisons"])
    for c, want in zip(r.comparisons, out["comparisons"], strict=True):
        assert c.name == want["name"]
        _assert_bits(c.auroc, want["auroc"], f"{c.name} auroc")
        _assert_bits(c.p, want["p"], f"{c.name} p")
        _assert_bits(c.p_adj, want["p_adj"], f"{c.name} p_adj")
        assert c.selective.tolist() == want["selective"]
        _assert_bits(c.tied_pairs, want["tied_pairs"], f"{c.name} tied_pairs")
        _assert_bits(c.null_mean, want["null_mean"], f"{c.name} null_mean")
        _assert_bits(c.null_sd, want["null_sd"], f"{c.name} null_sd")
        _assert_bits(c.corrected_magnitude, want["corrected_magnitude"], f"{c.name} magnitude")
        assert str(c.plan_hash) == want["plan_hash"]
        info = json.loads(want["info"])
        assert (c.n_pos, c.n_neg, c.n_pairs, c.n_left_out, c.defined, c.n_shuffles) == (
            info["n_pos"],
            info["n_neg"],
            info["n_pairs"],
            info["n_left_out"],
            info["defined"],
            info["n_shuffles"],
        )
        assert c.speed_ks == info["speed_ks"]
        assert c.speed_confound_warn == info["speed_confound_warn"]


def test_known_answers() -> None:
    # 200 frames; state "in" on frames 60..140.
    n = 200
    t = np.arange(n) / 10.0
    states = cabana.states_from_bouts(t, ["out", "in"], [(1, 6.0, 14.0)])
    states.member[0] = 1 - states.member[1]
    inside = (np.arange(n) >= 60) & (np.arange(n) < 140)
    act = np.stack([inside.astype(float), np.full(n, 7.0)])
    params = {"null": {"n_shuffles": 99, "min_shift_s": 1.0}, "auroc": {"pairs": [["out", "in"]]}}
    r = cabana.auroc(act, 10.0, states, params=params)
    vs_in = r.comparisons[1]
    assert vs_in.name == "in vs rest"
    assert vs_in.auroc.tolist() == [1.0, 0.5]
    assert vs_in.p[0] == 0.02 and vs_in.p[1] == 1.0
    assert r.comparisons[2].name == "out vs in"
    assert r.comparisons[2].auroc.tolist() == [0.0, 0.5]
    assert cabana.AUROC_ANALYSIS_ID == 2


def test_refusals_are_value_errors() -> None:
    t = np.arange(4) / 10.0
    with pytest.raises(ValueError, match="stop"):
        cabana.states_from_bouts(t, ["a"], [(0, 1.0, 0.0)])
    with pytest.raises(ValueError, match="label 5"):
        cabana.states_from_labels(t, ["a", "b"], t, [0, 5, 1, 1])
    s = cabana.states_from_labels(t, ["a", "b"], t, [0, 1, 0, 1])
    act = np.arange(4.0)
    with pytest.raises(ValueError, match="speed"):
        cabana.auroc(act, 10.0, s, params={"auroc": {"speed_strata": True}})
    with pytest.raises(ValueError, match="no behavior is named"):
        cabana.auroc(act, 10.0, s, params={"auroc": {"pairs": [["a", "z"]]}})
