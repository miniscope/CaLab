"""The browser app's place run, re-run headless: identical p-values and calls.

``tests/fixtures/ts/cabana-app`` is an animal folder whose session has a place run written exactly
as ``apps/cabana`` writes it (``apps/cabana/src/lib/__tests__/place-fixture.test.ts`` checks the
files against a fresh app run). Here ``calab.cabana`` reads the same session's inputs from the
project, runs the analysis with the parameters the app recorded and compares every statistic,
p-value and call bit for bit, plus the plan hash and the clipped-sample count.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from calab import cabana
from calab.project import Project

ANIMAL = Path(__file__).parent / "fixtures" / "ts" / "cabana-app"
SESSION = "2026_12_01/10_00_00"


FILES = {
    "place": cabana.RESULTS_FILE,
    "auroc": "cabana-auroc.npz",
    "peth": "cabana-peth.npz",
}


def _app_run(analysis: str = "place") -> tuple[dict, dict[str, np.ndarray]]:
    """The app-written run of ``analysis``: its run file and the arrays of its results file."""
    for run in sorted((ANIMAL / "calab-project" / "runs").glob("*_cabana")):
        doc = json.loads((run / "calab-run.json").read_text())
        if doc["record"]["analysis"] != analysis:
            continue
        folder = run / SESSION.replace("/", "__")
        with np.load(folder / FILES[analysis]) as z:
            return doc, {k: z[k] for k in z.files}
    raise AssertionError(f"no {analysis} run in the fixture")


def _same_bits(got: object, want: np.ndarray, label: str) -> None:
    g = np.asarray(got, dtype=np.float64)
    w = want.astype(np.float64)
    assert g.shape == w.shape, label
    assert np.array_equal(g.view(np.uint64), w.view(np.uint64)), label


def test_the_app_run_re_runs_headless_with_identical_results():
    doc, app = _app_run()
    record = doc["record"]
    session = cabana.load_session(Project.open(ANIMAL), SESSION)
    run = cabana.analyze_session(session, doc["config"]["resolved"])
    p = run.place

    assert record["analysis_id"] == cabana.PLACE_ANALYSIS_ID
    assert record["plan_hash"] == str(p.plan_hash)
    assert record["n_shuffles"] == p.n_shuffles
    assert record["rng_version"] == run.record["rng_version"]
    assert np.array_equal(app["cell_ids"], session.cell_ids)
    for key in (
        "information",
        "information_p",
        "information_p_adj",
        "stability",
        "stability_p",
        "stability_p_adj",
        "information_bias_corrected",
        "stability_bias_corrected",
        "field_bias_corrected",
        "rate_maps",
        "rate_maps_a",
        "rate_maps_b",
        "occupancy_s",
    ):
        got = np.asarray(getattr(p, key), dtype=np.float64)
        want = app[key].astype(np.float64)
        assert got.shape == want.shape, key
        assert np.array_equal(got.view(np.uint64), want.view(np.uint64)), key
    assert np.array_equal(p.is_place, app["is_place"])
    assert np.array_equal(p.n_fields, app["n_fields"])
    assert np.array_equal(p.fields, app["fields"])
    assert np.array_equal(p.n_events_used, app["n_events_used"])
    assert record["n_frames_used"] == p.n_frames_used == run.record["n_frames_used"]
    assert record["median_information_bias_corrected"] == run.record["median_information_bias_corrected"]
    assert int(p.is_place.sum()) > 0


def test_the_app_auroc_run_re_runs_headless_with_identical_p_values():
    doc, app = _app_run("auroc")
    record = doc["record"]
    session = cabana.load_session(Project.open(ANIMAL), SESSION)
    run = cabana.analyze_auroc_session(session, doc["config"]["resolved"], record["states"])
    a = run.auroc
    assert record["analysis_id"] == cabana.AUROC_ANALYSIS_ID
    assert record["plan_hash"] == run.record["plan_hash"]
    assert [c["plan_hash"] for c in record["comparisons"]] == [
        c["plan_hash"] for c in run.record["comparisons"]
    ]
    assert record["warnings"] == run.record["warnings"]
    for key in ("auroc", "p", "p_adj", "null_mean", "null_sd", "corrected_magnitude"):
        _same_bits(np.stack([getattr(c, key) for c in a.comparisons]), app[key], f"auroc {key}")
    # a mean over cells: the app and numpy add in different orders
    assert [c["mean_corrected_magnitude"] for c in record["comparisons"]] == pytest.approx(
        [c["mean_corrected_magnitude"] for c in run.record["comparisons"]], rel=1e-12
    )
    assert np.array_equal(
        np.stack([c.selective for c in a.comparisons]).astype(np.int32), app["selective"]
    )


def test_the_app_peth_run_re_runs_headless_with_identical_results():
    doc, app = _app_run("peth")
    record = doc["record"]
    session = cabana.load_session(Project.open(ANIMAL), SESSION)
    run = cabana.analyze_peth_session(session, doc["config"]["resolved"], record["events"])
    p = run.peth
    assert record["analysis_id"] == cabana.PETH_ANALYSIS_ID
    assert record["plan_hash"] == str(p.plan_hash)
    assert record["n_events"] == len(p.event_frames)
    assert record["warnings"] == run.record["warnings"]
    assert record["median_modulation_index"] == run.record["median_modulation_index"]
    for key in (
        "response",
        "response_t",
        "modulation_index",
        "response_p",
        "response_p_adj",
        "curve",
        "curve_sem",
        "band_lo",
        "band_hi",
        "sim_threshold",
        "trial_diffs",
    ):
        _same_bits(getattr(p, key), app[key], f"peth {key}")
    assert np.array_equal(p.responsive, app["responsive"])
    assert np.array_equal(p.event_frames, app["event_frames"])


def test_a_headless_run_writes_the_keys_the_app_reads(tmp_path):
    import shutil

    folder = tmp_path / "animal"
    shutil.copytree(ANIMAL, folder, ignore=shutil.ignore_patterns("*_cabana"))
    project = Project.open(folder)
    doc, app = _app_run()
    run = cabana.analyze_session(cabana.load_session(project, SESSION), doc["config"]["resolved"])
    out = cabana.write_results(project, run)
    with np.load(out / SESSION.replace("/", "__") / cabana.RESULTS_FILE) as z:
        assert set(z.files) == set(app)
