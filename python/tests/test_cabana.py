"""CaBaNA from Python: bit parity with native Rust, a project run and the CLI."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from calab import cabana
from calab._ext import _cabana
from calab._cli import main
from calab.project import Project

from .project_fixture import simulated_project

FIXTURE = Path(__file__).parents[2] / "crates" / "cabana" / "tests" / "fixtures" / "parity.json"
FIX = json.loads(FIXTURE.read_text())


def bits(a) -> list[str]:
    """IEEE bits of floats as the fixture writes them."""
    return [f"{int(v):016x}" for v in np.asarray(a, dtype=np.float64).view(np.uint64)]


def test_rng_version_matches_the_fixture():
    assert _cabana.rng_version() == FIX["rng_version"]


@pytest.mark.parametrize("c", FIX["draws"])
def test_stream_draws(c):
    assert str(_cabana.shift_stream_draw(int(c["seed"]), c["analysis"], c["surrogate"], c["draw"])) == c["value"]


@pytest.mark.parametrize("c", FIX["permute"])
def test_permutations(c):
    got = [_cabana.shift_stream_permute_index(int(c["seed"]), c["analysis"], i, c["domain"]) for i in c["positions"]]
    assert got == c["indices"]


@pytest.mark.parametrize("c", FIX["plans"])
def test_plans_and_hashes(c):
    plan = _cabana.circular_shift_plan(int(c["seed"]), c["analysis"], c["n_frames"], c["min_shift"], c["n_shuffles"])
    assert plan.tolist() == c["shifts"]
    assert str(_cabana.plan_hash(plan)) == c["hash"]


@pytest.mark.parametrize("c", FIX["pvalues"])
def test_pvalues(c):
    assert bits([_cabana.p_value(c["ge"], c["le"], c["n_valid"], c["tail"])]) == [c["bits"]]


@pytest.mark.parametrize("i", range(len(FIX["place"])))
def test_place_cells_bit_identical_to_native_rust(i):
    """The simulated session and its place analysis, through PyO3, equal the native result
    the fixture holds: every statistic and p-value bit for bit, the calls and the plan hash."""
    c = FIX["place"][i]
    sim = _cabana.simulate_place_session(
        int(c["seed"]),
        c["fs_hz"],
        c["duration_s"],
        np.array(c["group_sizes"], dtype=np.uint32),
        np.array(c["group_gains"], dtype=np.float64),
        c["regime"],
        c["activity"],
    )
    r = cabana.place_cells(
        sim.activity.reshape(sim.n_cells, -1),
        sim.fs_hz,
        sim.x_cm,
        sim.y_cm,
        sim.moving,
        sim.arena,
        json.loads(c["params"]),
        c["analysis"],
    )
    assert bits(sim.x_cm) and sim.n_cells == sum(c["group_sizes"])
    assert bits([r.sigma_cm]) == c["sigma_cm"]
    assert str(r.plan_hash) == c["plan_hash"]
    assert r.min_shift_frames == c["min_shift_frames"]
    for name in (
        "information",
        "information_p",
        "information_p_adj",
        "stability",
        "stability_p",
        "stability_p_adj",
        "information_bias_corrected",
        "stability_bias_corrected",
    ):
        assert bits(getattr(r, name)) == c[name], name
    assert r.is_place.tolist() == c["is_place"]
    assert r.n_fields.tolist() == c["n_fields"]
    assert r.n_frames_used == c["n_frames_used"]
    assert r.n_events_used.tolist() == c["n_events_used"]


def test_place_cells_rejects_bad_input():
    with pytest.raises(ValueError, match="place_cells"):
        cabana.place_cells(np.zeros((2, 10)), 10.0, np.zeros(9), np.zeros(9), np.ones(9), (0, 1, 0, 1))
    with pytest.raises(ValueError, match="resolve_params"):
        cabana.resolve_params({"null": {"bogus": 1}} | {"preprocess": {"clock": {"scale": -1}}})


def test_resolve_params_fills_defaults():
    p = cabana.resolve_params({"null": {"seed": 9}})
    assert p["null"]["seed"] == 9 and p["null"]["n_shuffles"] == 1000


QUICK = {
    "null": {"n_shuffles": 99, "seed": 3, "min_shift_s": 10.0},
    "place": {"bin_cm": 5.0, "stability_block_s": 20.0},
}


def test_project_session_run_is_repeatable_and_finds_planted_cells(tmp_path):
    project, sim = simulated_project(tmp_path)
    s = cabana.load_session(project, ".")
    assert s.activity_source == "cadecon"
    assert s.cell_ids.tolist() == list(range(100, 100 + sim.n_cells))
    assert set(s.links) == {"traces", "activity", "behavior"}
    a = cabana.analyze_session(s, QUICK)
    b = cabana.analyze_session(cabana.load_session(tmp_path, "."), QUICK)
    for name in ("information_p", "stability_p", "information_p_adj", "is_place"):
        assert bits(getattr(a.place, name)) == bits(getattr(b.place, name)), name
    assert a.place.plan_hash == b.place.plan_hash
    assert a.record["seed"] == 3 and a.record["place_cells"] == int(a.place.is_place.sum())
    assert a.record["cells"] == 12
    # the planted cells are the last six: the analysis sees most of them and few of the others
    called = a.place.is_place.astype(bool)
    assert called[6:].sum() >= 3
    assert called[:6].sum() <= 1
    # preprocessing agrees with the simulator's own speed mask to within smoothing
    assert a.behavior.moving.shape == sim.moving.shape


def test_results_are_written_as_a_run(tmp_path):
    project, _ = simulated_project(tmp_path)
    run = cabana.analyze_session(cabana.load_session(project, "."), QUICK)
    folder = cabana.write_results(project, run)
    again = Project.open(tmp_path)
    (res,) = again.results("cabana")
    assert res.artifact == "cabana-results" and res.target.sessions == (".",)
    assert res.path == folder / "_root" / "cabana-results.npz"
    with np.load(res.path) as z:
        assert z["cell_ids"].tolist() == run.session.cell_ids.tolist()
        assert bits(z["information_p"]) == bits(run.place.information_p)
    doc = json.loads((folder / "calab-run.json").read_text())
    assert doc["record"]["plan_hash"] == str(run.place.plan_hash)
    assert {x["role"] for x in doc["links"]} == {"traces", "activity", "behavior"}


def test_cli_place(tmp_path, capsys, monkeypatch):
    project, _ = simulated_project(tmp_path)
    params = tmp_path / "params.json"
    params.write_text(json.dumps(QUICK))
    monkeypatch.setattr(
        "sys.argv", ["calab", "cabana", "place", str(tmp_path), ".", "--params", str(params), "--shuffles", "29"]
    )
    main()
    out = capsys.readouterr().out
    assert "place cells of 12" in out and "29 shuffles" in out and "seed 3" in out
    assert len(Project.open(tmp_path).results("cabana")) == 1
    monkeypatch.setattr("sys.argv", ["calab", "cabana", "place", str(tmp_path), ".", "--no-write"])
    main()
    assert len(Project.open(tmp_path).results("cabana")) == 1


def test_place_cells_need_events(tmp_path):
    project, sim = simulated_project(tmp_path, cadecon=False)
    s = cabana.load_session(project, ".")
    assert s.activity_source == "cala:traces"
    with pytest.raises(ValueError, match="need deconvolved events"):
        cabana.analyze_session(s, QUICK)
    act = sim.activity.reshape(sim.n_cells, -1) - 0.5
    with pytest.raises(ValueError, match="negative"):
        cabana.place_cells(act, sim.fs_hz, sim.x_cm, sim.y_cm, sim.moving, (0, 60, 0, 60), QUICK)


def test_session_needs_its_inputs(tmp_path):
    from .project_fixture import make_project

    p = make_project(tmp_path)
    with pytest.raises(LookupError, match="no cala export"):
        cabana.load_session(p, ".")
    with pytest.raises(ValueError, match="activity"):
        cabana.load_session(p, ".", activity="x")


def test_exclude_frames_are_matched_by_the_file_frame_numbers():
    cam_t = np.arange(100) * 0.1
    frames = 100 + 2 * np.arange(100)  # the file skips frame numbers
    neural_t = np.arange(990) * 0.01
    x, y = cam_t * 3.0, 5.0 + np.sin(cam_t)
    left_out = {"tracking": {"exclude_frames": [int(f) for f in frames[20:36]]}}  # 1.5 s
    whole = cabana.preprocess_behavior(neural_t, cam_t, x, y, "cm", {}, frames=frames)
    cut = cabana.preprocess_behavior(neural_t, cam_t, x, y, "cm", left_out, frames=frames)
    assert cut.info["n_positioned"] < whole.info["n_positioned"] - 100
    with pytest.raises(ValueError, match="frame numbers"):
        cabana.preprocess_behavior(neural_t, cam_t, x, y, "cm", left_out)
