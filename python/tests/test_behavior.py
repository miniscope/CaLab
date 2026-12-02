"""Writing the calab-behavior artifact (version 2) from numpy arrays and reading it back."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from calab import behavior
from calab._schema import schema_errors
from calab.cabana import clock_params, resolve_params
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


def _full():
    """Every v2 part: pose of two keypoints, cm beside px, an arena with a zone, a fitted sync."""
    t = np.arange(4) / 10.0
    xy = np.arange(16, dtype=np.float64).reshape(4, 2, 2)
    xy[0, 0] = np.nan
    return dict(
        position=np.arange(8, dtype=np.float64).reshape(4, 2),
        position_cm=np.arange(8, dtype=np.float64).reshape(4, 2) / 10,
        confidence=np.full(4, 0.8),
        times_s=t,
        units="px",
        pose={"keypoints": ["nose", "tail_base"], "skeleton": [(0, 1)], "xy": xy, "confidence": np.full((4, 2), 0.9),
              "times_s": t, "model": {"name": "resnet50", "sha256": None, "source": None}, "causal": True},
        sync=[{"from": "camera", "to": "neural", "method": "ttl", "offset_s": 0.25, "scale": 1.0001,
               "residual_s": 0.002, "n_points": 40}],
        arena={"calibration": {"method": "scale", "image_width_px": 640, "image_height_px": 480, "cm_per_px": 0.1,
                               "homography": None},
               "outline_cm": [[0, 0], [40, 0], [40, 40], [0, 40]], "version": 1},
        zones=[{"id": "obj1", "name": "Object 1", "kind": "object", "shape": "circle", "points_cm": [[10, 10]],
                "radius_cm": 3, "exclusive_group": None}],
        epochs={"freezing": {"bouts": [("freezing", 0.1, 0.3, 0.2)], "origin": "auto", "causal": True}},
        markers={"tones": {"events": [("tone", 0.15, 0.16)]}},
    )


def test_round_trip(tmp_path):
    parts = _parts()
    doc = behavior.write(tmp_path / "b", "s1", **parts)
    assert schema_errors(doc, "calab-behavior") == []
    assert (tmp_path / "b" / "calab-behavior.npz").exists()
    b = load_behavior(tmp_path / "b")
    assert b.session == "s1" and b.stream is None and b.individuals == ["animal"]
    assert [c["id"] for c in b.clocks] == ["camera", "neural"] and b.sync == []
    pos = b.position
    assert pos is not None and pos.units == "px" and pos.clock == "camera"
    assert pos.x_cm is None and pos.x_px is not None
    np.testing.assert_array_equal(pos.t_s, parts["times_s"])
    np.testing.assert_array_equal(pos.x, parts["position"][:, 0].copy() * np.where(np.isnan(parts["position"][:, 1]), np.nan, 1))
    # a sample lost in one coordinate is lost in both
    assert np.isnan(pos.x[20]) and np.isnan(pos.y[20]) and np.isnan(pos.x[10:13]).all()
    np.testing.assert_array_equal(pos.y[:10], parts["position"][:10, 1])
    assert pos.frames is not None and pos.frames.tolist() == list(range(50))
    assert b.camera_t_s is not None and len(b.camera_t_s) == 50
    assert b.head_orientation is not None and b.head_orientation["qw"].sum() == 50
    assert b.head_orientation["clock"] == "neural"
    assert b.epochs[0]["bouts"][1] == {"label": "B", "start_s": 0.5, "stop_s": 1.2}
    assert b.epochs[0]["exclusive"] is True and b.epochs[0]["origin"] == "imported"
    assert b.epochs[0]["provenance"] == behavior.provenance()
    assert b.markers[0]["events"] == [{"label": "tone", "time_s": 0.3}]
    cols = {c["name"]: c for c in b.frame_labels["columns"]}
    assert cols["state"]["kind"] == "categorical" and cols["state"]["values"][1] is None
    assert cols["speed"]["kind"] == "signal" and cols["speed"]["values"][3] is None
    assert cols["freezing"]["values"][:2] == [0, 1]
    assert b.frame_labels["clock"] == "camera"
    neural = behavior.build("s", labels={"f": [0, 1]}, clock="neural").doc
    assert neural["frame_labels"]["clock"] == "neural" and [c["id"] for c in neural["clocks"]] == ["neural"]
    assert {e["name"]: e["dtype"] for e in doc["arrays"]["entries"]}["camera.frames"] == "<i4"


def test_v2_parts_round_trip(tmp_path):
    doc = behavior.write(tmp_path, "s", **_full())
    b = load_behavior(tmp_path)
    assert b.doc == doc
    assert b.pose is not None and b.pose["xy"].shape == (4, 1, 2, 2) and np.isnan(b.pose["xy"][0, 0, 0]).all()
    assert b.pose["provenance"]["causal"] is True
    assert b.position is not None and b.position.units == "cm"
    np.testing.assert_array_equal(b.position.x, np.arange(0, 8, 2) / 10)
    np.testing.assert_array_equal(b.position.x_px, np.arange(0, 8, 2))
    assert b.arena is not None and b.zones[0]["id"] == "obj1"
    assert b.epochs[0]["bouts"][0]["emit_s"] == 0.2 and b.markers[0]["events"][0]["emit_s"] == 0.16
    assert b.clock_to_neural("camera") == {"offset_s": 0.25, "scale": 1.0001}
    assert b.clock_to_neural("neural") == {"offset_s": 0.0, "scale": 1.0}
    assert b.is_neural_clock("neural") and not b.is_neural_clock("camera")


def test_same_arrays_same_bytes(tmp_path):
    a = behavior.build("s", **_parts())
    b = behavior.build("s", **_parts())
    assert a.npz == b.npz and a.doc["arrays"] == b.doc["arrays"]


def test_behaviour_only_artifact_has_no_neural_clock(tmp_path):
    behavior.write(tmp_path, "s", position=np.zeros((5, 2)), rate_hz=20.0, units="cm")
    b = load_behavior(tmp_path)
    assert [c["kind"] for c in b.clocks] == ["camera"]
    assert b.neural_clock() is None and b.clock_to_neural("camera") is None
    np.testing.assert_allclose(b.position.t_s, np.arange(5) / 20)


def test_clock_params_routes_and_refuses_a_double_map(tmp_path):
    behavior.write(tmp_path / "a", "s", **_full())
    synced = load_behavior(tmp_path / "a")
    behavior.write(tmp_path / "b", "s", position=np.zeros((5, 2)), rate_hz=20.0)
    plain = load_behavior(tmp_path / "b")
    p = resolve_params({})
    assert clock_params(p, synced, "camera") == {"offset_s": 0.25, "scale": 1.0001}
    set_ = resolve_params({"preprocess": {"clock": {"offset_s": 2.0, "scale": 1.0}}})
    assert clock_params(set_, plain, "camera") == {"offset_s": 2.0, "scale": 1.0}
    with pytest.raises(ValueError, match="clear preprocess.clock"):
        clock_params(set_, synced, "camera")


@pytest.mark.parametrize(
    "change, message",
    [
        ({"times_s": [0, 1, 1, 2, 3] + [4] * 45}, "times do not increase"),
        ({"units": "m"}, "units"),
        ({"position": np.zeros((50, 3))}, "shape"),
        ({"labels": {"f": {"kind": "binary", "values": [0, 2] * 25}}}, "binary"),
        ({"epochs": {"z": {"bouts": [("A", 2.0, 1.0)]}}}, "stops before"),
        ({"epochs": {"z": {"bouts": [("A", 1.0, 2.0, 0.5)]}}}, "emitted before its onset"),
        ({"times_s": None, "rate_hz": None}, "times_s"),
        ({"clock": "wall"}, "not declared"),
        ({"sync": [{"from": "camera", "to": "neural", "method": "manual", "offset_s": 0, "scale": 0}]}, "scale above 0"),
        ({"zones": [{"id": "z", "name": "z", "kind": "zone", "shape": "circle", "points_cm": [[0, 0]],
                     "radius_cm": 1, "exclusive_group": None}]}, "without an arena"),
    ],
)
def test_inconsistent_artifacts_are_refused(tmp_path, change, message):
    parts = {**_parts(), **change}
    with pytest.raises(ValueError, match=message):
        behavior.write(tmp_path / "x", "s", **parts)
    assert not (tmp_path / "x").exists()


def test_reader_refuses_version_1_saying_to_reimport(tmp_path):
    doc = behavior.write(tmp_path, "s", **_parts())
    (tmp_path / "calab-behavior.json").write_text(json.dumps({**doc, "version": 1}))
    with pytest.raises(FormatError, match="version 1; this build reads version 2 only. Import the session"):
        load_behavior(tmp_path)


def test_reader_refuses_a_missing_or_foreign_arrays_file(tmp_path):
    behavior.write(tmp_path / "a", "s", **_parts())
    behavior.write(tmp_path / "b", "s", **_full())
    npz = tmp_path / "a" / "calab-behavior.npz"
    npz.write_bytes((tmp_path / "b" / "calab-behavior.npz").read_bytes())
    with pytest.raises(FormatError, match="hash differs"):
        load_behavior(tmp_path / "a")
    npz.unlink()
    with pytest.raises(FormatError, match="calab-behavior.npz is missing"):
        load_behavior(tmp_path / "a")


def test_register_on_a_session(tmp_path):
    p = make_project(tmp_path)
    art = behavior.build(SESSION, **_parts())
    path = behavior.register(p, SESSION, art)
    assert path.name == "calab-behavior.json" and (path.parent / "calab-behavior.npz").exists()
    res = p.current_result("behavior", Target.of_session(SESSION), "calab-behavior")
    assert res is not None and res.path == path
    assert load_behavior(res.path).session == SESSION
    with pytest.raises(ValueError, match="session 'other'"):
        behavior.register(p, SESSION, behavior.build("other", **_parts()))
    with pytest.raises(KeyError):
        behavior.register(p, "nope", art)


@pytest.mark.skipif(not (ROOT / "node_modules" / ".bin" / "esbuild").exists(), reason="no node toolchain")
def test_ts_reader_accepts_the_python_artifact(tmp_path):
    """The TypeScript reader (`readBehavior`) reads what Python wrote, npz included."""
    behavior.write(tmp_path, "s1", **_parts())
    behavior.write(tmp_path / "full", "s2", **_full())
    script = tmp_path / "check.ts"
    script.write_text(
        f"""import {{ readFileSync }} from 'node:fs';
import {{ readBehavior }} from '{ROOT}/packages/project/src/behavior.ts';
for (const dir of ['{tmp_path}', '{tmp_path}/full']) {{
  const r = await readBehavior(readFileSync(dir + '/calab-behavior.json', 'utf8'), async (f) =>
    new Uint8Array(readFileSync(dir + '/' + f)),
  );
  if (!r.ok) throw new Error(r.error);
  console.log('ok ' + r.value.doc.session);
}}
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
    assert res.stdout.split() == ["ok", "s1", "ok", "s2"]
