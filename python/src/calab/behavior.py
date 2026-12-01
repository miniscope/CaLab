"""Writing a ``calab-behavior`` artifact (version 2) from numpy arrays.

Most behaviour processing happens in Python, so CaBaNA takes behaviour as plain arrays: this
writes them as the artifact the apps and :func:`calab.io.load_behavior` read, a JSON document
(``calab-behavior.json``) and the npz of its per-sample arrays (``calab-behavior.npz``), checked
against ``schema/calab-behavior.schema.json`` and the consistency rules the TypeScript writer
applies (``behavior_problems``). Nothing is aligned: each series names its clock.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ._schema import schema_errors
from .io import (
    BEHAVIOR_ARRAYS_FILE,
    BEHAVIOR_FILE,
    BEHAVIOR_FORMAT,
    BEHAVIOR_VERSION,
    behavior_problems,
)
from .project import FILE_VERSION, Project, now_iso, write_run_file

ArrayLike = Any

#: The clock kinds of the clock ids a writer may name without declaring them in ``clocks``.
STANDARD_CLOCKS = {"camera": "camera", "neural": "neural"}
#: The individual a single-animal artifact names.
DEFAULT_INDIVIDUAL = "animal"


@dataclass
class Artifact:
    """A built ``calab-behavior`` artifact: the JSON document, its arrays by npz key and the npz's
    bytes (``None`` when the document has no ``arrays``)."""

    doc: dict[str, Any]
    arrays: dict[str, NDArray[Any]]
    npz: bytes | None


def provenance(
    method: str = "python",
    *,
    run: str | None = None,
    params_fingerprint: str | None = None,
    causal: bool = False,
    edited: bool = False,
) -> dict[str, Any]:
    """A series' provenance: how it was made (``method``), whether every value used only samples
    at or before its own time (``causal``), and whether a person changed values by hand."""
    return {
        "run": run,
        "method": method,
        "params_fingerprint": params_fingerprint,
        "causal": causal,
        "edited": edited,
    }


def _npz_bytes(arrays: Mapping[str, NDArray[Any]]) -> bytes:
    """The npz of ``arrays``: stored entries with a fixed time stamp, so the same arrays give the
    same bytes (the TypeScript writer does the same)."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        for name, a in arrays.items():
            entry = io.BytesIO()
            np.lib.format.write_array(entry, np.ascontiguousarray(a), version=(1, 0), allow_pickle=False)
            z.writestr(zipfile.ZipInfo(f"{name}.npy", date_time=(1980, 1, 1, 0, 0, 0)), entry.getvalue())
    return buf.getvalue()


def _lost_pair(xy: NDArray[np.float64]) -> NDArray[np.float64]:
    """(n, 2) coordinates with a sample lost in either coordinate lost in both."""
    lost = ~(np.isfinite(xy[:, 0]) & np.isfinite(xy[:, 1]))
    return np.where(lost[:, None], np.nan, xy)


def build(
    session: str,
    *,
    position: ArrayLike | None = None,
    times_s: ArrayLike | None = None,
    rate_hz: float | None = None,
    units: str = "cm",
    clock: str = "camera",
    frames: ArrayLike | None = None,
    position_cm: ArrayLike | None = None,
    confidence: ArrayLike | None = None,
    camera_times_s: ArrayLike | None = None,
    camera_frames: ArrayLike | None = None,
    head_orientation: Mapping[str, ArrayLike] | None = None,
    pose: Mapping[str, Any] | None = None,
    epochs: Mapping[str, Any] | None = None,
    markers: Mapping[str, Any] | None = None,
    labels: Mapping[str, Any] | None = None,
    label_frames: ArrayLike | None = None,
    individuals: Sequence[str] = (DEFAULT_INDIVIDUAL,),
    clocks: Sequence[Mapping[str, Any]] = (),
    sync: Sequence[Mapping[str, Any]] = (),
    arena: Mapping[str, Any] | None = None,
    zones: Sequence[Mapping[str, Any]] = (),
    method: str = "python",
    causal: bool = False,
    stream: str | None = None,
    sources: Sequence[Mapping[str, Any]] = (),
) -> Artifact:
    """The artifact for these arrays; see :func:`write` for the arguments."""
    arrays: dict[str, NDArray[Any]] = {}
    used: list[str] = []

    def f64(name: str, a: ArrayLike) -> str:
        arrays[name] = np.ascontiguousarray(a, dtype="<f8")
        return name

    def i32(name: str, a: ArrayLike) -> str:
        v = np.asarray(a)
        if v.size and (v.min() < np.iinfo(np.int32).min or v.max() > np.iinfo(np.int32).max):
            raise ValueError(f"{name}: frame numbers do not fit in int32")
        arrays[name] = np.ascontiguousarray(v, dtype="<i4")
        return name

    def on(c: str) -> str:
        if c not in used:
            used.append(c)
        return c

    prov = provenance(method, causal=causal)
    pos = None
    if position is not None or position_cm is not None:
        if units not in ("px", "cm"):
            raise ValueError(f"units must be 'px' or 'cm', not {units!r}")
        if position_cm is not None and (position is None or units != "px"):
            raise ValueError("position_cm goes beside pixel positions: give position in units='px'")
        pairs: dict[str, NDArray[np.float64]] = {}
        for u, given in (
            (units, position),
            ("cm", position_cm if units == "px" else None),
        ):
            if given is None:
                continue
            xy = np.asarray(given, dtype=np.float64)
            if xy.ndim != 2 or xy.shape[1] != 2:
                raise ValueError("position must have shape (samples, 2): columns x and y")
            pairs[u] = _lost_pair(xy)
        n = len(next(iter(pairs.values())))
        if times_s is None:
            if rate_hz is None or not rate_hz > 0:
                raise ValueError("give times_s, or a positive rate_hz")
            t = np.arange(n) / float(rate_hz)
        else:
            t = np.asarray(times_s, dtype=np.float64)
        ref = {
            f"{a}_{u}": (f64(f"position.{a}_{u}", pairs[u][:, i]) if u in pairs else None)
            for u in ("px", "cm")
            for i, a in enumerate("xy")
        }
        pos = {
            "individual": 0,
            "point": "centroid",
            "clock": on(clock),
            "frames": None if frames is None else i32("position.frames", frames),
            "t_s": f64("position.t_s", t),
            **ref,
            "confidence": None if confidence is None else f64("position.confidence", confidence),
            "provenance": prov,
        }
    cam = None
    if camera_times_s is not None:
        ct = np.asarray(camera_times_s, dtype=np.float64)
        cam = {
            "clock": on("camera"),
            "frames": i32("camera.frames", np.arange(len(ct)) if camera_frames is None else camera_frames),
            "t_s": f64("camera.t_s", ct),
            "provenance": prov,
        }
    head = None
    if head_orientation is not None:
        head = {
            "clock": on(head_orientation.get("clock", "neural")),
            **{k: f64(f"head_orientation.{k}", head_orientation[k]) for k in ("t_s", "qw", "qx", "qy", "qz")},
            "provenance": prov,
        }
    po = None
    if pose is not None:
        xy = np.asarray(pose["xy"], dtype=np.float64)
        conf = np.asarray(pose["confidence"], dtype=np.float64)
        if xy.ndim == 3:
            xy, conf = xy[:, None], conf[:, None]
        pt = pose.get("times_s")
        if pt is None:
            if rate_hz is None or not rate_hz > 0:
                raise ValueError("pose: give times_s, or a positive rate_hz")
            pt = np.arange(len(xy)) / float(rate_hz)
        po = {
            "keypoints": [str(k) for k in pose["keypoints"]],
            "skeleton": [[int(i), int(j)] for i, j in pose.get("skeleton", [])],
            "units": pose.get("units", "px"),
            "clock": on(pose.get("clock", clock)),
            "frames": None if pose.get("frames") is None else i32("pose.frames", pose["frames"]),
            "t_s": f64("pose.t_s", pt),
            "xy": f64("pose.xy", xy),
            "confidence": f64("pose.confidence", conf),
            "model": None if pose.get("model") is None else dict(pose["model"]),
            "provenance": provenance(pose.get("method", method), causal=bool(pose.get("causal", causal))),
        }

    def emit(row: Sequence[Any], at: int) -> dict[str, float]:
        return {} if len(row) <= at or row[at] is None else {"emit_s": float(row[at])}

    ep = [
        {
            "name": name,
            "clock": on(s.get("clock", clock)),
            "exclusive": s.get("exclusive"),
            "source": s.get("source"),
            "origin": s.get("origin", "imported"),
            "scorer": s.get("scorer"),
            "provenance": provenance(s.get("method", method), causal=bool(s.get("causal", causal))),
            "bouts": [
                {"label": str(b[0]), "start_s": float(b[1]), "stop_s": float(b[2]), **emit(b, 3)}
                for b in s["bouts"]
            ],
        }
        for name, s in (epochs or {}).items()
    ]
    mk = [
        {
            "name": name,
            "clock": on(s.get("clock", clock)),
            "source": s.get("source"),
            "provenance": provenance(s.get("method", method), causal=bool(s.get("causal", causal))),
            "events": [{"label": str(e[0]), "time_s": float(e[1]), **emit(e, 2)} for e in s["events"]],
        }
        for name, s in (markers or {}).items()
    ]
    fl = None
    if labels:
        cols = []
        n = 0
        for name, col in labels.items():
            values = np.asarray(col["values"] if isinstance(col, Mapping) else col)
            kind = col["kind"] if isinstance(col, Mapping) and "kind" in col else (
                "categorical" if values.dtype.kind in "OUS" else "signal"
            )
            if kind == "signal":
                v = np.asarray(values, dtype=np.float64)
                vals: list[Any] = [None if not np.isfinite(x) else float(x) for x in v]
            else:
                vals = [None if x is None else (x.item() if hasattr(x, "item") else x) for x in values]
                if kind == "binary":
                    vals = [None if x is None else int(x) for x in vals]
            cols.append({"name": name, "kind": kind, "values": vals})
            n = len(vals)
        lf = np.arange(n) if label_frames is None else np.asarray(label_frames)
        fl = {"clock": on(clock), "frames": np.asarray(lf, dtype=np.int64).tolist(), "columns": cols, "provenance": prov}

    declared = [dict(c) for c in clocks]
    for s in sync:
        on(s["from"])
        on(s["to"])
    ids = {c["id"] for c in declared}
    for c in used:
        if c not in ids:
            if c not in STANDARD_CLOCKS:
                raise ValueError(f"clock {c!r} is not declared: pass it in clocks=[{{'id', 'kind', 'stream'}}]")
            declared.append({"id": c, "kind": STANDARD_CLOCKS[c], "stream": stream if c == "camera" else None})
    doc: dict[str, Any] = {
        "format": BEHAVIOR_FORMAT,
        "version": BEHAVIOR_VERSION,
        "created": now_iso(),
        "session": session,
        "stream": stream,
        "sources": [dict(s) for s in sources],
        "individuals": list(individuals),
        "clocks": declared,
        "sync": [
            {"residual_s": None, "n_points": None, **dict(s)} for s in sync
        ],
        "arrays": None,
        "camera": cam,
        "position": pos,
        "pose": po,
        "head_orientation": head,
        "arena": None if arena is None else dict(arena),
        "zones": [dict(z) for z in zones],
        "epochs": ep,
        "markers": mk,
        "frame_labels": fl,
    }
    npz = None
    if arrays:
        npz = _npz_bytes(arrays)
        doc["arrays"] = {
            "file": BEHAVIOR_ARRAYS_FILE,
            "sha256": hashlib.sha256(npz).hexdigest(),
            "entries": [{"name": k, "dtype": a.dtype.str, "shape": list(a.shape)} for k, a in arrays.items()],
        }
    errors = schema_errors(doc, BEHAVIOR_FORMAT) or behavior_problems(doc, arrays)
    if errors:
        raise ValueError(f"refusing to write calab-behavior: {'; '.join(errors[:5])}")
    return Artifact(doc=doc, arrays=arrays, npz=npz)


def _write_files(folder: Path, artifact: Artifact) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / BEHAVIOR_FILE
    if artifact.npz is not None:
        (folder / BEHAVIOR_ARRAYS_FILE).write_bytes(artifact.npz)
    path.write_text(json.dumps(artifact.doc), encoding="utf-8")
    return path


def write(
    path: str | os.PathLike[str],
    session: str,
    **parts: Any,
) -> dict[str, Any]:
    """Write a ``calab-behavior`` artifact into the folder ``path`` (or, for a path ending in
    ``.json``, that file's folder): ``calab-behavior.json`` and, when there are per-sample arrays,
    ``calab-behavior.npz``.

    ``parts`` are the arguments of :func:`build`:

    - ``position``: array (samples, 2) of x, y in ``units`` (``"px"`` or ``"cm"``); ``NaN`` in
      either is a lost sample (lost in both). ``position_cm`` adds the calibrated centimetres
      beside pixel positions.
    - ``times_s`` (seconds, strictly increasing) or ``rate_hz`` (times are ``index / rate_hz``);
      ``frames`` (camera frame of each position row); ``confidence`` (per row, in [0, 1]).
    - ``clock``: the id of the clock the series are on unless they say another. ``"camera"`` (the
      behaviour camera) and ``"neural"`` (the session's neural frames) are declared as used;
      another id must be declared in ``clocks`` (``{"id", "kind", "stream"}``).
    - ``sync``: ``[{"from", "to", "method", "offset_s", "scale", "residual_s", "n_points"}]``; a
      ``to`` time is ``scale × (t − offset_s)``.
    - ``camera_times_s`` / ``camera_frames``: the camera's frame times.
    - ``head_orientation``: ``{"t_s", "qw", "qx", "qy", "qz"}`` arrays (and ``clock``).
    - ``pose``: ``{"keypoints", "xy" (T, I, K, 2) or (T, K, 2), "confidence" (T, I, K) or (T, K),
      "times_s", "skeleton", "units", "clock", "frames", "model", "method", "causal"}``.
    - ``arena`` and ``zones``: as the schema's ``BehaviorArena`` and ``BehaviorZone`` (cm).
    - ``epochs``: ``{name: {"bouts": [(label, start_s, stop_s[, emit_s]), ...], "clock",
      "exclusive", "origin", "scorer"}}``.
    - ``markers``: ``{name: {"events": [(label, time_s[, emit_s]), ...], "clock"}}``.
    - ``labels``: ``{column: values}`` (or ``{"kind", "values"}``), one value per row of
      ``label_frames`` (default: frames 0..n-1); ``None`` or ``NaN`` is missing, never 0.
    - ``individuals`` (default one), ``method`` and ``causal`` (every series' provenance).

    Returns the document. Raises ``ValueError`` for an inconsistent artifact.
    """
    artifact = build(session, **parts)
    p = Path(path)
    _write_files(p.parent if p.suffix == ".json" else p, artifact)
    return artifact.doc


def register(project: Project, session: str, artifact: Artifact) -> Path:
    """Store ``artifact`` in a new behaviour run of ``project`` and register it as the session's
    behaviour result. Returns the artifact's path.

    The run is app ``behavior``, kind ``import``, with one result of scope ``session`` and
    artifact ``calab-behavior``; apps find it with ``project.current_result("behavior",
    Target.of_session(session), "calab-behavior")``.
    """
    doc = artifact.doc
    if session not in project.session_ids:
        raise KeyError(f"no session {session!r}; the project has {project.session_ids}")
    if doc.get("session") != session:
        raise ValueError(f"the artifact is of session {doc.get('session')!r}, not {session!r}")
    run_id, folder = project.new_run_folder("behavior")
    folder.mkdir(parents=True, exist_ok=False)
    text = json.dumps(doc)
    artifact_path = _write_files(folder, artifact)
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
            # The document carries the npz's hash, so this covers the arrays too.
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
    return artifact_path


__all__ = ["DEFAULT_INDIVIDUAL", "STANDARD_CLOCKS", "Artifact", "build", "provenance", "register", "write"]
