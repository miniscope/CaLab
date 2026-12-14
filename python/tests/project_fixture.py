"""A small project folder on disk for the project, reader and CaBaNA tests."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from calab import behavior
from calab._ext import _cabana
from calab.project import FILE_VERSION, Project, write_run_file

SESSION = "."
STREAM = "./ms"
NOW = "2026-12-01T09:00:00.000Z"


def project_doc(streams: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """A valid ``calab-project`` document with one session holding one miniscope stream ``ms``."""
    streams = streams or [{"id": "ms", "role": "miniscope", "frames": None, "previous_ids": []}]
    return {
        "format": "calab-project",
        "version": FILE_VERSION,
        "project": {
            "id": "p-0a1b2c3d",
            "name": "fixture",
            "subject": {"id": None, "species": None, "notes": ""},
            "created": NOW,
            "updated": NOW,
        },
        "sessions": [{"id": SESSION, "start": None, "label": None, "streams": streams, "files": []}],
        "defaults": {},
        "plan": {"id": None, "steps": []},
        "current": [],
        "identity": [],
    }


def run_doc(
    run_id: str,
    app: str,
    results: list[dict[str, Any]],
    created: str = NOW,
    links: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """A valid ``calab-run`` document of ``app`` with these results."""
    return {
        "format": "calab-run",
        "version": FILE_VERSION,
        "run": {
            "id": run_id,
            "app": app,
            "app_version": "test",
            "engine_version": None,
            "git_commit": None,
            "project": "p-0a1b2c3d",
            "plan": None,
            "status": "finished",
            "stopped": None,
            "created": created,
            "updated": created,
        },
        "inputs": [],
        "links": links or [],
        "config": {
            "schema": "x",
            "params_version": 1,
            "requested": {},
            "sources": {},
            "ignored": [],
            "resolved": {},
            "fingerprint": None,
        },
        "derived": {},
        "frame": None,
        "stages": [],
        "results": results,
        "record": {},
    }


def stream_result(artifact: str, path: str, stream: str = STREAM, created: str = NOW) -> dict[str, Any]:
    """A written stream-scope result."""
    return {
        "scope": "stream",
        "stream": stream,
        "sessions": [],
        "status": "written",
        "artifact": artifact,
        "path": path,
        "id_space": "cala:r1",
        "created": created,
    }


def make_project(root: Path, streams: list[dict[str, Any]] | None = None) -> Project:
    """Write ``calab-project.json`` below ``root/calab-project`` and open it."""
    folder = root / "calab-project"
    folder.mkdir(parents=True)
    (folder / "calab-project.json").write_text(json.dumps(project_doc(streams)))
    return Project.open(root)


def add_run(project: Project, folder: str, doc: dict[str, Any]) -> Path:
    """Write run ``doc`` as ``runs/<folder>/calab-run.json``."""
    path = project.folder / "runs" / folder / "calab-run.json"
    write_run_file(path, doc)
    return path.parent


def write_cala_export(
    path: Path,
    activity: np.ndarray,
    fs_hz: float,
    ids: np.ndarray | None = None,
    keep_mask: np.ndarray | None = None,
) -> None:
    """A cala export (format 10) with these traces (cells, frames) on an 8 x 8 field; no footprints.
    ``keep_mask`` (8 x 8, 1 = kept) is written when given."""
    n, t = activity.shape
    ids = np.arange(n, dtype=np.uint32) if ids is None else ids
    meta = {
        "format": "cala-export",
        "format_version": 10,
        "frames": t,
        "frame_times": {"source": "rate"},
        "um_per_pixel_source": "assumed:miniscope-v4",
        "run": None,
    }
    extra = {} if keep_mask is None else {"keep_mask": np.asarray(keep_mask, dtype=np.uint8)}
    np.savez(
        path,
        **extra,
        meta_json=np.frombuffer(json.dumps(meta).encode(), dtype=np.uint8),
        cell_ids=ids,
        fov_shape=np.array([8, 8], dtype=np.int32),
        sampling_rate_hz=np.array([fs_hz], dtype=np.float32),
        frame_times_s=np.arange(t) / fs_hz,
        um_per_pixel=np.array([2.5], dtype=np.float32),
        centroids_yx=np.full((n, 2), 4.0, dtype=np.float32),
        radii_px=np.full(n, 2.0, dtype=np.float32),
        footprint_starts=np.zeros(n + 1, dtype=np.uint32),
        footprint_pixels=np.zeros(0, dtype=np.uint32),
        footprint_values=np.zeros(0, dtype=np.float32),
        first_seen_frame=np.zeros(n, dtype=np.int32),
        qc_peak_snr=np.full(n, 10.0, dtype=np.float32),
        qc_pass=np.ones(n, dtype=np.int8),
        qc_flags=np.zeros(n, dtype=np.uint32),
        traces=np.asarray(activity, dtype=np.float32),
    )


def write_cadecon_activity(path: Path, activity: np.ndarray, fs_hz: float, ids: np.ndarray) -> None:
    """A CaDecon activity file (format 1) with these events (cells, frames)."""
    n, t = activity.shape
    meta = {"format": "cadecon-activity", "format_version": 1, "run": None}
    np.savez(
        path,
        meta_json=np.frombuffer(json.dumps(meta).encode(), dtype=np.uint8),
        activity=np.asarray(activity, dtype=np.float32),
        cell_ids=ids,
        alpha=np.ones(n, dtype=np.float32),
        baseline=np.zeros(n, dtype=np.float32),
        pve=np.ones(n, dtype=np.float32),
        sampling_rate_hz=np.array([fs_hz], dtype=np.float32),
        frame_times_s=np.arange(t) / fs_hz,
    )


def simulated_project(
    root: Path, seed: int = 5, duration_s: float = 1200.0, cadecon: bool = True
) -> tuple[Project, Any]:
    """A project whose session has a simulated session's events (planted place cells) as a
    CaDecon result (and as the cala export's traces, which it is made from) and a behaviour
    artifact with its trajectory in cm. ``cadecon=False`` leaves the cala export alone. Returns it
    and the simulation."""
    project = make_project(root)
    sim = _cabana.simulate_place_session(
        seed,
        10.0,
        duration_s,
        np.array([6, 6], dtype=np.uint32),
        np.array([0.0, 6.0]),
        0,
        0,
    )
    act = sim.activity.reshape(sim.n_cells, -1)
    run_dir = add_run(
        project,
        "2026-12-01_09-00-00_cala",
        run_doc(
            "2026-12-01_09-00-00_cala",
            "cala",
            [stream_result("cala-export", "cala-export.npz")],
        ),
    )
    ids = np.arange(100, 100 + sim.n_cells, dtype=np.uint32)
    write_cala_export(run_dir / "cala-export.npz", act, sim.fs_hz, ids)
    if cadecon:
        dec_id = "2026-12-01_09-30-00_cadecon"
        dec_dir = add_run(
            project, dec_id, run_doc(dec_id, "cadecon", [stream_result("cadecon-activity", "cadecon-activity.npz")])
        )
        write_cadecon_activity(dec_dir / "cadecon-activity.npz", act, sim.fs_hz, ids)
    artifact = behavior.build(
        SESSION,
        position=np.column_stack([sim.x_cm, sim.y_cm]),
        rate_hz=sim.fs_hz,
        units="cm",
        clock="neural",
    )
    behavior.register(project, SESSION, artifact)
    return project, sim
