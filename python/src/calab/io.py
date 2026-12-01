"""Readers for what CaLab apps write: the cala export, CaDecon's activity file and the
``calab-behavior`` artifact. Pure numpy and ``json``.

The layouts are the TypeScript readers' (``packages/io/src/cala-export.ts``,
``packages/io/src/cadecon-activity.ts``, ``packages/project/src/behavior.ts``). A file of
another format version is refused with the reason, never converted.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ._schema import schema_errors

CALA_EXPORT_FORMAT = "cala-export"
#: The only cala export format version read (the one cala writes).
CALA_EXPORT_FORMAT_VERSION = 10
CADECON_ACTIVITY_FORMAT = "cadecon-activity"
#: The only CaDecon activity format version read.
CADECON_ACTIVITY_FORMAT_VERSION = 1
BEHAVIOR_FORMAT = "calab-behavior"
#: The only ``calab-behavior`` version read.
BEHAVIOR_VERSION = 1
BEHAVIOR_FILE = "calab-behavior.json"

TRACE_KINDS = ("traces", "traces_signed", "traces_live")

F64 = NDArray[np.float64]


class FormatError(ValueError):
    """A file that is not of the expected CaLab format or version, or is incomplete."""


def _npz_meta(z: Any, what: str, fmt: str, version: int, path: Path) -> dict[str, Any]:
    if "meta_json" not in z.files:
        raise FormatError(f"{path}: not a {what} (no meta_json)")
    meta = json.loads(bytes(z["meta_json"]).decode("utf-8"))
    if not isinstance(meta, dict) or meta.get("format") != fmt:
        raise FormatError(f"{path}: not a {what} (meta_json names another format)")
    if meta.get("format_version") != version:
        raise FormatError(
            f"{path}: {what} format version {meta.get('format_version')!r}; this build reads "
            f"version {version} only. Run the app again to write it anew."
        )
    return meta


def _open_npz(path: Path, what: str) -> Any:
    try:
        return np.load(path, allow_pickle=False)
    except (OSError, ValueError) as e:
        raise FormatError(f"{path}: not a {what} (not an .npz file: {e})") from None


def _need(z: Any, names: list[str], what: str, path: Path) -> None:
    missing = [n for n in names if f"{n}.npy" not in z.zip.namelist() and n not in z.files]
    if missing:
        raise FormatError(f"{path}: this {what} is incomplete (no {', '.join(missing)})")


@dataclass
class CalaExport:
    """A cala export (format version 10), one session's cells and traces."""

    path: Path
    #: ``meta_json`` as written.
    meta: dict[str, Any]
    width: int
    height: int
    #: Frames per second, Hz (0: unknown).
    fps: float
    #: Per-frame times, seconds, on the session clock; length = frames.
    frame_times_s: F64
    #: Where ``frame_times_s`` comes from: ``timestamps``, ``stream``, ``rate`` or ``none``.
    frame_time_source: str
    #: Micrometres per frame pixel, or ``None`` when unknown.
    um_per_pixel: float | None
    um_per_pixel_source: str | None
    #: Library cell ids, the row order of every per-cell array.
    cell_ids: NDArray[np.uint32]
    #: (row, column) of each footprint's centre, px, shape (cells, 2).
    centroids_yx: NDArray[np.float32]
    radii_px: NDArray[np.float32]
    #: Footprints, CSR over the flat pixel index ``row * width + column``.
    footprint_starts: NDArray[np.uint32]
    footprint_pixels: NDArray[np.uint32]
    footprint_values: NDArray[np.float32]
    first_seen_frame: NDArray[np.int32]
    qc_peak_snr: NDArray[np.float32]
    #: 1 pass, 0 fail, -1 not measured.
    qc_pass: NDArray[np.int8]
    qc_flags: NDArray[np.uint32]
    #: The run file the export was written with (``calab-run`` v2), or ``None``.
    run: dict[str, Any] | None
    #: The trace matrices present (``traces`` is always there).
    trace_kinds: list[str] = field(default_factory=list)

    @property
    def n_cells(self) -> int:
        """Cells in the export."""
        return len(self.cell_ids)

    @property
    def n_frames(self) -> int:
        """Frames in the export."""
        return len(self.frame_times_s)

    def traces(self, kind: str = "traces") -> NDArray[np.float32]:
        """Trace matrix ``kind``, shape (cells, frames), float32 (read from the file now)."""
        if kind not in self.trace_kinds:
            raise KeyError(f"{self.path}: no {kind}; it has {self.trace_kinds}")
        with np.load(self.path, allow_pickle=False) as z:
            a = np.asarray(z[kind])
        if a.shape != (self.n_cells, self.n_frames):
            raise FormatError(
                f"{self.path}: {kind} has shape {a.shape}, not {(self.n_cells, self.n_frames)}"
            )
        return np.ascontiguousarray(a, dtype=np.float32)

    def footprint(self, i: int) -> tuple[NDArray[np.uint32], NDArray[np.uint32], NDArray[np.float32]]:
        """Cell ``i``'s footprint as ``(rows, columns, values)``."""
        a, b = int(self.footprint_starts[i]), int(self.footprint_starts[i + 1])
        px = self.footprint_pixels[a:b]
        return px // self.width, px % self.width, self.footprint_values[a:b]


def load_cala_export(path: str | os.PathLike[str]) -> CalaExport:
    """Read a cala export (``cala-export.npz``, format version 10); the traces are read on demand."""
    p = Path(path)
    what = "cala export"
    with _open_npz(p, what) as z:
        meta = _npz_meta(z, what, CALA_EXPORT_FORMAT, CALA_EXPORT_FORMAT_VERSION, p)
        _need(
            z,
            ["cell_ids", "fov_shape", "footprint_starts", "traces", "frame_times_s", "um_per_pixel"],
            what,
            p,
        )
        shape = z["fov_shape"]
        ids = np.asarray(z["cell_ids"], dtype=np.uint32)
        times = np.asarray(z["frame_times_s"], dtype=np.float64)
        frames = meta.get("frames")
        if isinstance(frames, int) and len(times) != frames:
            raise FormatError(f"{p}: frame_times_s has {len(times)} values for {frames} frames")
        rate = float(z["sampling_rate_hz"][0])
        um = float(z["um_per_pixel"][0])
        um_source = meta.get("um_per_pixel_source")
        ft = meta.get("frame_times")
        source = ft.get("source") if isinstance(ft, dict) else None
        kinds = [k for k in TRACE_KINDS if k in z.files]
        run = meta.get("run")
        n = len(ids)
        return CalaExport(
            path=p,
            meta=meta,
            height=int(shape[0]),
            width=int(shape[1]),
            fps=rate if rate > 0 else 0.0,
            frame_times_s=times,
            frame_time_source=source if source in ("timestamps", "stream", "rate", "none") else "none",
            um_per_pixel=um if np.isfinite(um) and um > 0 and um_source else None,
            um_per_pixel_source=um_source if isinstance(um_source, str) else None,
            cell_ids=ids,
            centroids_yx=np.asarray(z["centroids_yx"], dtype=np.float32).reshape(n, 2),
            radii_px=np.asarray(z["radii_px"], dtype=np.float32),
            footprint_starts=np.asarray(z["footprint_starts"], dtype=np.uint32),
            footprint_pixels=np.asarray(z["footprint_pixels"], dtype=np.uint32),
            footprint_values=np.asarray(z["footprint_values"], dtype=np.float32),
            first_seen_frame=np.asarray(z["first_seen_frame"], dtype=np.int32),
            qc_peak_snr=np.asarray(z["qc_peak_snr"], dtype=np.float32),
            qc_pass=np.asarray(z["qc_pass"], dtype=np.int8),
            qc_flags=np.asarray(z["qc_flags"], dtype=np.uint32),
            run=run if isinstance(run, dict) else None,
            trace_kinds=kinds,
        )


@dataclass
class CadeconActivity:
    """A CaDecon activity file (format version 1): one stream's deconvolved cells."""

    path: Path
    meta: dict[str, Any]
    #: Event counts per frame, shape (cells, frames); a skipped cell's row is NaN.
    activity: NDArray[np.float32]
    #: The cala cell ids, the row order of every per-cell array.
    cell_ids: NDArray[np.uint32]
    #: Amplitude per event, baseline and proportion of variance explained (NaN: skipped).
    alpha: NDArray[np.float32]
    baseline: NDArray[np.float32]
    pve: NDArray[np.float32]
    sampling_rate_hz: float
    frame_times_s: F64
    #: Per cell: why it was not solved, or ``None`` for a solved cell.
    skipped_reason: list[str | None]
    run: dict[str, Any] | None

    @property
    def n_cells(self) -> int:
        """Cells in the file."""
        return len(self.cell_ids)

    @property
    def n_frames(self) -> int:
        """Frames per cell."""
        return self.activity.shape[1]


def load_cadecon_result(path: str | os.PathLike[str]) -> CadeconActivity:
    """Read a CaDecon activity file (``cadecon-activity.npz``, format version 1)."""
    p = Path(path)
    what = "CaDecon activity file"
    with _open_npz(p, what) as z:
        meta = _npz_meta(z, what, CADECON_ACTIVITY_FORMAT, CADECON_ACTIVITY_FORMAT_VERSION, p)
        _need(
            z,
            ["activity", "cell_ids", "alpha", "baseline", "pve", "sampling_rate_hz", "frame_times_s"],
            what,
            p,
        )
        act = np.asarray(z["activity"], dtype=np.float32)
        if act.ndim != 2:
            raise FormatError(f"{p}: activity is not a 2-D array")
        n, t = act.shape
        ids = np.asarray(z["cell_ids"], dtype=np.uint32)
        times = np.asarray(z["frame_times_s"], dtype=np.float64)
        if len(ids) != n or len(times) != t:
            raise FormatError(
                f"{p}: cell_ids has {len(ids)} values for {n} cells and frame_times_s "
                f"{len(times)} for {t} frames"
            )
        per_cell = {}
        for name in ("alpha", "baseline", "pve"):
            a = np.asarray(z[name], dtype=np.float32)
            if len(a) != n:
                raise FormatError(f"{p}: {name} has {len(a)} values, not {n}")
            per_cell[name] = a
        reasons = meta.get("skipped_reason")
        reasons = reasons if isinstance(reasons, list) else []
        run = meta.get("run")
        return CadeconActivity(
            path=p,
            meta=meta,
            activity=act,
            cell_ids=ids,
            sampling_rate_hz=float(z["sampling_rate_hz"][0]),
            frame_times_s=times,
            skipped_reason=[reasons[i] if i < len(reasons) and isinstance(reasons[i], str) else None for i in range(n)],
            run=run if isinstance(run, dict) else None,
            **per_cell,
        )


def _increasing(t: list[Any]) -> bool:
    return all(b > a for a, b in zip(t, t[1:], strict=False))


def behavior_problems(doc: dict[str, Any]) -> list[str]:
    """What the schema cannot say about a ``calab-behavior`` document: equal array lengths,
    increasing times, lost samples lost in both coordinates, epochs that stop after they start,
    binary labels that are 0 or 1, unique set names. Empty: the document is consistent."""
    out: list[str] = []

    def same(what: str, *lengths: int) -> None:
        if len(set(lengths)) > 1:
            out.append(f"{what}: arrays differ in length")

    if doc["camera"]:
        c = doc["camera"]
        same("camera", len(c["frames"]), len(c["t_s"]))
        if not _increasing(c["t_s"]):
            out.append("camera: times do not increase")
    if doc["position"]:
        p = doc["position"]
        n = len(p["t_s"])
        same("position", n, len(p["x"]), len(p["y"]), n if p["frames"] is None else len(p["frames"]))
        if not _increasing(p["t_s"]):
            out.append("position: times do not increase")
        if any((a is None) != (b is None) for a, b in zip(p["x"], p["y"], strict=False)):
            out.append("position: x and y are not lost together")
    if doc["head_orientation"]:
        h = doc["head_orientation"]
        same("head_orientation", *(len(h[k]) for k in ("t_s", "qw", "qx", "qy", "qz")))
        if not _increasing(h["t_s"]):
            out.append("head_orientation: times do not increase")
    for e in doc["epochs"]:
        if any(b["stop_s"] < b["start_s"] for b in e["bouts"]):
            out.append(f'epochs "{e["name"]}": an epoch stops before it starts')
    lab = doc["frame_labels"]
    if lab:
        if not _increasing(lab["frames"]):
            out.append("frame_labels: frames do not increase")
        for col in lab["columns"]:
            if len(col["values"]) != len(lab["frames"]):
                out.append(f'frame_labels "{col["name"]}": {len(col["values"])} values for {len(lab["frames"])} frames')
            if col["kind"] == "binary" and any(v not in (None, 0, 1) for v in col["values"]):
                out.append(f'frame_labels "{col["name"]}": a binary column holds a value other than 0 and 1')
    for what in ("epochs", "markers"):
        names = [x["name"] for x in doc[what]]
        if len(set(names)) != len(names):
            out.append(f"{what}: two sets share a name")
    return out


def _nan(values: list[Any]) -> F64:
    return np.array([np.nan if v is None else v for v in values], dtype=np.float64)


@dataclass
class Position:
    """Tracked position of a behaviour artifact."""

    #: ``px`` or ``cm``.
    units: str
    #: The clock ``t_s`` is on: ``camera`` or ``neural``.
    clock: str
    t_s: F64
    #: ``NaN`` is a lost sample (in ``x`` and ``y`` alike).
    x: F64
    y: F64
    #: The camera frame of each row, when the file had frame numbers.
    frames: NDArray[np.int64] | None


@dataclass
class Behavior:
    """One session's behaviour (``calab-behavior`` version 1). Nothing in it is aligned:
    each series names its clock."""

    path: Path
    #: The session id and the behaviour camera's stream ref (or ``None``).
    session: str
    stream: str | None
    created: str
    sources: list[dict[str, Any]]
    camera_frames: NDArray[np.int64] | None
    camera_t_s: F64 | None
    position: Position | None
    #: The head orientation as ``{"clock", "t_s", "qw", "qx", "qy", "qz"}`` arrays, or ``None``.
    head_orientation: dict[str, Any] | None
    #: Epoch and marker sets as in the file (lists of dicts).
    epochs: list[dict[str, Any]]
    markers: list[dict[str, Any]]
    #: Per-frame label columns as in the file, or ``None``.
    frame_labels: dict[str, Any] | None
    #: The document as read.
    doc: dict[str, Any] = field(repr=False, default_factory=dict)


def load_behavior(path: str | os.PathLike[str]) -> Behavior:
    """Read a ``calab-behavior`` artifact: the file, or the folder that holds ``calab-behavior.json``."""
    p = Path(path)
    if p.is_dir():
        p = p / BEHAVIOR_FILE
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise FormatError(f"{p}: no such {BEHAVIOR_FORMAT} file") from None
    except (OSError, ValueError) as e:
        raise FormatError(f"{p}: not readable JSON ({e})") from None
    if not isinstance(doc, dict) or doc.get("format") != BEHAVIOR_FORMAT:
        raise FormatError(f"{p}: not a {BEHAVIOR_FORMAT} file")
    if doc.get("version") != BEHAVIOR_VERSION:
        raise FormatError(
            f"{p}: {BEHAVIOR_FORMAT} version {doc.get('version')!r}; this build reads version "
            f"{BEHAVIOR_VERSION} only"
        )
    errors = schema_errors(doc, BEHAVIOR_FORMAT) or behavior_problems(doc)
    if errors:
        raise FormatError(f"{p}: {'; '.join(errors[:5])}")
    cam = doc["camera"]
    pos = doc["position"]
    head = doc["head_orientation"]
    position = None
    if pos is not None:
        x, y, t = _nan(pos["x"]), _nan(pos["y"]), np.asarray(pos["t_s"], dtype=np.float64)
        if not (len(x) == len(y) == len(t)):
            raise FormatError(f"{p}: position arrays differ in length")
        frames = pos["frames"]
        position = Position(
            units=pos["units"],
            clock=pos["clock"],
            t_s=t,
            x=x,
            y=y,
            frames=None if frames is None else np.asarray(frames, dtype=np.int64),
        )
    return Behavior(
        path=p,
        session=doc["session"],
        stream=doc["stream"],
        created=doc["created"],
        sources=doc["sources"],
        camera_frames=None if cam is None else np.asarray(cam["frames"], dtype=np.int64),
        camera_t_s=None if cam is None else np.asarray(cam["t_s"], dtype=np.float64),
        position=position,
        head_orientation=None
        if head is None
        else {
            "clock": head["clock"],
            **{k: np.asarray(head[k], dtype=np.float64) for k in ("t_s", "qw", "qx", "qy", "qz")},
        },
        epochs=doc["epochs"],
        markers=doc["markers"],
        frame_labels=doc["frame_labels"],
        doc=doc,
    )
