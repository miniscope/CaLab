"""Reading the project files, the current-result rule and the vendored schemas."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from calab.project import Project, ProjectFileError, Target, read_project_file, write_run_file
from calab._schema import SCHEMA_DIR

from .project_fixture import STREAM, add_run, make_project, project_doc, run_doc, stream_result

REPO_SCHEMAS = Path(__file__).parents[2] / "packages" / "project" / "src" / "schema"


def test_vendored_schemas_equal_the_package_schemas():
    if not REPO_SCHEMAS.exists():
        pytest.skip("not in a repository checkout")
    for f in SCHEMA_DIR.glob("*.schema.json"):
        assert f.read_text() == (REPO_SCHEMAS / f.name).read_text(), f"{f.name} drifted: copy it"


def test_open_by_data_folder_or_project_folder(tmp_path):
    p = make_project(tmp_path)
    assert Project.open(tmp_path).folder == p.folder
    assert Project.open(p.folder).name == "fixture"
    assert p.session_ids == ["."]
    assert p.stream_refs(".", "miniscope") == [STREAM]


def test_other_versions_and_formats_are_refused(tmp_path):
    f = tmp_path / "calab-project.json"
    f.write_text(json.dumps({**project_doc(), "version": 1}))
    with pytest.raises(ProjectFileError, match="version 1"):
        read_project_file(f)
    f.write_text(json.dumps({**project_doc(), "format": "other"}))
    with pytest.raises(ProjectFileError, match="not a calab-project"):
        read_project_file(f)
    bad = project_doc()
    del bad["sessions"]
    f.write_text(json.dumps(bad))
    with pytest.raises(ProjectFileError, match="sessions"):
        read_project_file(f)
    with pytest.raises(ProjectFileError, match="no such"):
        read_project_file(tmp_path / "missing.json")


def test_invalid_run_file_is_not_written(tmp_path):
    doc = run_doc("r", "cala", [])
    del doc["config"]
    with pytest.raises(ProjectFileError, match="config"):
        write_run_file(tmp_path / "calab-run.json", doc)
    assert not (tmp_path / "calab-run.json").exists()


def test_current_result_is_the_newest_unless_the_project_picks_one(tmp_path):
    p = make_project(tmp_path)
    for day in ["01", "02"]:
        rid = f"2026-12-{day}_00-00-00_cala"
        add_run(
            p,
            rid,
            run_doc(rid, "cala", [stream_result("cala-export", "cala-export.npz")], f"2026-12-{day}T00:00:00.000Z"),
        )
    t = Target.of_stream(STREAM)
    assert [r.run for r in p.results_for("cala", t)] == ["2026-12-02_00-00-00_cala", "2026-12-01_00-00-00_cala"]
    cur = p.current_result("cala", t, "cala-export")
    assert cur is not None and cur.run == "2026-12-02_00-00-00_cala"
    assert cur.path == p.folder / "runs" / cur.run / "cala-export.npz"
    p.data["current"].append(
        {"app": "cala", "scope": "stream", "stream": STREAM, "sessions": [], "run": "2026-12-01_00-00-00_cala"}
    )
    cur = p.current_result("cala", t)
    assert cur is not None and cur.run == "2026-12-01_00-00-00_cala"
    assert p.current_result("cadecon", t) is None


def test_a_renamed_stream_keeps_its_results(tmp_path):
    p = make_project(
        tmp_path, [{"id": "ms2", "role": "miniscope", "frames": None, "previous_ids": ["ms"]}]
    )
    add_run(p, "r1", run_doc("r1", "cala", [stream_result("cala-export", "cala-export.npz", "./ms")]))
    cur = p.current_result("cala", Target.of_stream("./ms2"))
    assert cur is not None and cur.run == "r1"


def test_unreadable_runs_are_named_not_hidden(tmp_path):
    p = make_project(tmp_path)
    old = p.folder / "runs" / "old"
    old.mkdir(parents=True)
    (old / "calab-run.json").write_text(json.dumps({"format": "calab-run", "version": 1}))
    assert p.run_files() == []
    assert "version 1" in p.unreadable_runs()[0]
