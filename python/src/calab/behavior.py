"""Writing a ``calab-behavior`` artifact from numpy arrays.

Most behaviour processing happens in Python, so CaBaNA takes behaviour as plain arrays: this
writes them as the artifact the apps and :func:`calab.io.load_behavior` read, checked against
``schema/calab-behavior.schema.json`` and the consistency rules the TypeScript writer applies
(``behavior_problems``). Nothing is aligned: each series names its clock.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from ._schema import schema_errors
from .io import BEHAVIOR_FILE, BEHAVIOR_FORMAT, BEHAVIOR_VERSION, behavior_problems
from .project import FILE_VERSION, Project, now_iso, write_run_file

ArrayLike = Any


def _list(a: ArrayLike, dtype: type) -> list[Any]:
    return np.asarray(a, dtype=dtype).tolist()


def _lost(a: ArrayLike) -> list[float | None]:
    """Floats with ``NaN`` (a lost sample) as ``None``."""
    v = np.asarray(a, dtype=np.float64)
    return [None if not np.isfinite(x) else float(x) for x in v]


def build(
    session: str,
    *,
    position: ArrayLike | None = None,
    times_s: ArrayLike | None = None,
    rate_hz: float | None = None,
    units: str = "cm",
    clock: str = "camera",
    frames: ArrayLike | None = None,
    camera_times_s: ArrayLike | None = None,
    camera_frames: ArrayLike | None = None,
    head_orientation: Mapping[str, ArrayLike] | None = None,
    epochs: Mapping[str, Any] | None = None,
    markers: Mapping[str, Any] | None = None,
    labels: Mapping[str, Any] | None = None,
    label_frames: ArrayLike | None = None,
    stream: str | None = None,
    sources: Sequence[Mapping[str, Any]] = (),
) -> dict[str, Any]:
    """The artifact document (a dict) for these arrays; see :func:`write` for the arguments."""
    pos = None
    if position is not None:
        xy = np.asarray(position, dtype=np.float64)
        if xy.ndim != 2 or xy.shape[1] != 2:
            raise ValueError("position must have shape (samples, 2): columns x and y")
        if times_s is None:
            if rate_hz is None or not rate_hz > 0:
                raise ValueError("give times_s, or a positive rate_hz")
            t = np.arange(len(xy)) / float(rate_hz)
        else:
            t = np.asarray(times_s, dtype=np.float64)
        lost = ~(np.isfinite(xy[:, 0]) & np.isfinite(xy[:, 1]))
        xy = np.where(lost[:, None], np.nan, xy)
        pos = {
            "units": units,
            "clock": clock,
            "frames": None if frames is None else _list(frames, np.int64),
            "t_s": _list(t, np.float64),
            "x": _lost(xy[:, 0]),
            "y": _lost(xy[:, 1]),
        }
    cam = None
    if camera_times_s is not None:
        ct = np.asarray(camera_times_s, dtype=np.float64)
        cf = np.arange(len(ct)) if camera_frames is None else np.asarray(camera_frames)
        cam = {"frames": _list(cf, np.int64), "t_s": _list(ct, np.float64)}
    head = None
    if head_orientation is not None:
        head = {
            "clock": head_orientation.get("clock", "neural"),
            **{k: _list(head_orientation[k], np.float64) for k in ("t_s", "qw", "qx", "qy", "qz")},
        }
    ep = [
        {
            "name": name,
            "clock": s.get("clock", clock),
            "exclusive": s.get("exclusive"),
            "source": s.get("source"),
            "bouts": [
                {"label": str(b[0]), "start_s": float(b[1]), "stop_s": float(b[2])}
                for b in s["bouts"]
            ],
        }
        for name, s in (epochs or {}).items()
    ]
    mk = [
        {
            "name": name,
            "clock": s.get("clock", clock),
            "source": s.get("source"),
            "events": [{"label": str(e[0]), "time_s": float(e[1])} for e in s["events"]],
        }
        for name, s in (markers or {}).items()
    ]
    fl = None
    if labels:
        cols = []
        for name, col in labels.items():
            values = np.asarray(col["values"] if isinstance(col, Mapping) else col)
            kind = col["kind"] if isinstance(col, Mapping) and "kind" in col else (
                "categorical" if values.dtype.kind in "OUS" else "signal"
            )
            if kind == "signal":
                vals: list[Any] = _lost(values)
            else:
                vals = [None if v is None else (v.item() if hasattr(v, "item") else v) for v in values]
                if kind == "binary":
                    vals = [None if v is None else int(v) for v in vals]
            cols.append({"name": name, "kind": kind, "values": vals})
            n = len(vals)
        lf = np.arange(n) if label_frames is None else np.asarray(label_frames)
        fl = {"frames": _list(lf, np.int64), "columns": cols}
    doc = {
        "format": BEHAVIOR_FORMAT,
        "version": BEHAVIOR_VERSION,
        "created": now_iso(),
        "session": session,
        "stream": stream,
        "sources": [dict(s) for s in sources],
        "camera": cam,
        "position": pos,
        "head_orientation": head,
        "epochs": ep,
        "markers": mk,
        "frame_labels": fl,
    }
    errors = schema_errors(doc, BEHAVIOR_FORMAT) or behavior_problems(doc)
    if errors:
        raise ValueError(f"refusing to write calab-behavior: {'; '.join(errors[:5])}")
    return doc


def write(
    path: str | os.PathLike[str],
    session: str,
    **parts: Any,
) -> dict[str, Any]:
    """Write a ``calab-behavior`` artifact to ``path`` (the file, or a folder: ``calab-behavior.json``).

    ``parts`` are the arguments of :func:`build`:

    - ``position``: array (samples, 2) of x, y; ``NaN`` in either is a lost sample (lost in both).
    - ``times_s`` (seconds, strictly increasing) or ``rate_hz`` (times are ``index / rate_hz``).
    - ``units`` (``"px"`` or ``"cm"``), ``clock`` (``"camera"`` or ``"neural"``), ``frames``
      (camera frame of each position row).
    - ``camera_times_s`` / ``camera_frames``: the camera's frame times.
    - ``head_orientation``: ``{"t_s", "qw", "qx", "qy", "qz"}`` arrays (and ``clock``).
    - ``epochs``: ``{name: {"bouts": [(label, start_s, stop_s), ...], "clock", "exclusive"}}``.
    - ``markers``: ``{name: {"events": [(label, time_s), ...], "clock"}}``.
    - ``labels``: ``{column: values}`` (or ``{"kind", "values"}``), one value per row of
      ``label_frames`` (default: frames 0..n-1); ``None`` or ``NaN`` is missing, never 0.

    Returns the document. Raises ``ValueError`` for an inconsistent artifact.
    """
    doc = build(session, **parts)
    p = Path(path)
    if p.is_dir() or p.suffix == "":
        p = p / BEHAVIOR_FILE
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(doc), encoding="utf-8")
    return doc


def register(project: Project, session: str, doc: Mapping[str, Any]) -> Path:
    """Store ``doc`` in a new behaviour run of ``project`` and register it as the session's
    behaviour result. Returns the artifact's path.

    The run is app ``behavior``, kind ``import``, with one result of scope ``session`` and
    artifact ``calab-behavior``; apps find it with ``project.current_result("behavior",
    Target.of_session(session), "calab-behavior")``.
    """
    if session not in project.session_ids:
        raise KeyError(f"no session {session!r}; the project has {project.session_ids}")
    if doc.get("session") != session:
        raise ValueError(f"the artifact is of session {doc.get('session')!r}, not {session!r}")
    run_id, folder = project.new_run_folder("behavior")
    folder.mkdir(parents=True, exist_ok=False)
    artifact = folder / BEHAVIOR_FILE
    text = json.dumps(doc)
    artifact.write_text(text, encoding="utf-8")
    now = now_iso()
    inputs = [
        {
            "role": s["role"],
            "stream": None,
            "path": s["path"],
            "bytes": s["bytes"],
            "sha256": s["sha256"],
        }
        for s in doc["sources"]
    ]
    run = {
        "format": "calab-run",
        "version": FILE_VERSION,
        "run": {
            "id": run_id,
            "app": "behavior",
            "app_version": "python",
            "engine_version": None,
            "git_commit": None,
            "project": project.data["project"]["id"],
            "plan": None,
            "status": "finished",
            "stopped": None,
            "created": now,
            "updated": now,
        },
        "inputs": inputs,
        "links": [],
        "config": {
            "schema": "behavior-import",
            "params_version": 1,
            "requested": {},
            "sources": {},
            "ignored": [],
            "resolved": {},
            "fingerprint": hashlib.sha256(text.encode()).hexdigest()[:16],
        },
        "derived": {},
        "frame": None,
        "stages": [],
        "results": [
            {
                "scope": "session",
                "stream": None,
                "sessions": [session],
                "status": "written",
                "artifact": BEHAVIOR_FORMAT,
                "path": BEHAVIOR_FILE,
                "id_space": None,
                "created": now,
            }
        ],
        "record": {"written_by": "calab.behavior.register"},
    }
    write_run_file(folder / "calab-run.json", run)
    return artifact


__all__ = ["build", "register", "write"]
