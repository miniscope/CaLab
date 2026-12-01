"""Writing the calab-behavior artifact from numpy arrays and reading it back."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from calab import behavior
from calab._schema import schema_errors
from calab.io import FormatError, load_behavior
from calab.project import Target

from .project_fixture import SESSION, make_project

ROOT = Path(__file__).parents[2]


def _parts():
    t = np.arange(50) / 30.0
    xy = np.column_stack([np.cos(t), np.sin(t)]) * 10
    xy[10:13] = np.nan
    xy[20, 0] = np.nan
    return dict(
        position=xy,
        times_s=t,
        units="px",
        clock="camera",
        frames=np.arange(50),
        camera_times_s=t,
        head_orientation={"t_s": t, "qw": np.ones(50), "qx": np.zeros(50), "qy": np.zeros(50), "qz": np.zeros(50)},
        epochs={"zones": {"bouts": [("A", 0.0, 0.5), ("B", 0.5, 1.2)], "exclusive": True}},
        markers={"tones": {"events": [("tone", 0.3)]}},
        labels={
            "freezing": {"kind": "binary", "values": [0, 1] * 25},
            "state": ["a", None, "b"] * 16 + ["a", "b"],
            "speed": np.where(np.arange(50) == 3, np.nan, np.arange(50) * 0.5),
        },
    )


def test_round_trip(tmp_path):
    parts = _parts()
    doc = behavior.write(tmp_path / "b", "s1", **parts)
    assert schema_errors(doc, "calab-behavior") == []
    b = load_behavior(tmp_path / "b")
    assert b.session == "s1" and b.stream is None
    pos = b.position
    assert pos is not None and pos.units == "px" and pos.clock == "camera"
    np.testing.assert_array_equal(pos.t_s, parts["times_s"])
    np.testing.assert_array_equal(pos.x, parts["position"][:, 0].copy() * np.where(np.isnan(parts["position"][:, 1]), np.nan, 1))
    # a sample lost in one coordinate is lost in both
    assert np.isnan(pos.x[20]) and np.isnan(pos.y[20]) and np.isnan(pos.x[10:13]).all()
    np.testing.assert_array_equal(pos.y[:10], parts["position"][:10, 1])
    assert pos.frames is not None and pos.frames.tolist() == list(range(50))
    assert b.camera_t_s is not None and len(b.camera_t_s) == 50
    assert b.head_orientation is not None and b.head_orientation["qw"].sum() == 50
    assert b.epochs[0]["bouts"][1] == {"label": "B", "start_s": 0.5, "stop_s": 1.2}
    assert b.epochs[0]["exclusive"] is True
    assert b.markers[0]["events"] == [{"label": "tone", "time_s": 0.3}]
    cols = {c["name"]: c for c in b.frame_labels["columns"]}
    assert cols["state"]["kind"] == "categorical" and cols["state"]["values"][1] is None
    assert cols["speed"]["kind"] == "signal" and cols["speed"]["values"][3] is None
    assert cols["freezing"]["values"][:2] == [0, 1]


def test_rate_gives_times(tmp_path):
    behavior.write(tmp_path, "s", position=np.zeros((5, 2)), rate_hz=20.0, units="cm")
    pos = load_behavior(tmp_path).position
    np.testing.assert_allclose(pos.t_s, np.arange(5) / 20)


@pytest.mark.parametrize(
    "change, message",
    [
        ({"times_s": [0, 1, 1, 2, 3] + [4] * 45}, "times do not increase"),
        ({"units": "m"}, "units"),
        ({"position": np.zeros((50, 3))}, "shape"),
        ({"labels": {"f": {"kind": "binary", "values": [0, 2] * 25}}}, "binary"),
        ({"epochs": {"z": {"bouts": [("A", 2.0, 1.0)]}}}, "stops before"),
        ({"times_s": None, "rate_hz": None}, "times_s"),
    ],
)
def test_inconsistent_artifacts_are_refused(tmp_path, change, message):
    parts = {**_parts(), **change}
    with pytest.raises(ValueError, match=message):
        behavior.write(tmp_path / "x", "s", **parts)
    assert not (tmp_path / "x").exists()


def test_reader_refuses_other_versions(tmp_path):
    doc = behavior.write(tmp_path, "s", **_parts())
    (tmp_path / "calab-behavior.json").write_text(json.dumps({**doc, "version": 2}))
    with pytest.raises(FormatError, match="version 2"):
        load_behavior(tmp_path)


def test_register_on_a_session(tmp_path):
    p = make_project(tmp_path)
    doc = behavior.build(SESSION, **_parts())
    path = behavior.register(p, SESSION, doc)
    assert path.name == "calab-behavior.json"
    res = p.current_result("behavior", Target.of_session(SESSION), "calab-behavior")
    assert res is not None and res.path == path
    assert load_behavior(res.path).session == SESSION
    with pytest.raises(ValueError, match="session 'other'"):
        behavior.register(p, SESSION, behavior.build("other", **_parts()))
    with pytest.raises(KeyError):
        behavior.register(p, "nope", doc)


@pytest.mark.skipif(not (ROOT / "node_modules" / ".bin" / "esbuild").exists(), reason="no node toolchain")
def test_ts_reader_accepts_the_python_artifact(tmp_path):
    """The TypeScript reader (`readBehaviorText`) reads what Python wrote."""
    behavior.write(tmp_path, "s1", **_parts())
    script = tmp_path / "check.ts"
    script.write_text(
        f"""import {{ readFileSync }} from 'node:fs';
import {{ readBehaviorText }} from '{ROOT}/packages/project/src/behavior.ts';
const r = readBehaviorText(readFileSync('{tmp_path}/calab-behavior.json', 'utf8'));
if (!r.ok) throw new Error(r.error);
console.log('ok ' + r.value.session);
"""
    )
    out = tmp_path / "check.mjs"
    subprocess.run(
        [str(ROOT / "node_modules/.bin/esbuild"), str(script), "--bundle", "--platform=node", "--format=esm",
         f"--outfile={out}", "--log-level=error", "--loader:.json=json",
         *(f"--alias:@calab/{pkg}={ROOT}/packages/{pkg}/src/index.ts" for pkg in ("core", "io"))],
        check=True,
    )
    res = subprocess.run([shutil.which("node") or "node", str(out)], capture_output=True, text=True)
    assert res.returncode == 0, res.stderr
    assert res.stdout.strip() == "ok s1"
