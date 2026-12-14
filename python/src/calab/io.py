"""Readers for what CaLab apps write: the cala export, CaDecon's activity file and the
``calab-behavior`` artifact. Pure numpy and ``json``.

The layouts are the TypeScript readers' (``packages/io/src/cala-export.ts``,
``packages/io/src/cadecon-activity.ts``, ``packages/project/src/behavior.ts``). A file of
another format version is refused with the reason, never converted.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from collections.abc import Mapping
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
BEHAVIOR_VERSION = 2
BEHAVIOR_FILE = "calab-behavior.json"
#: The npz side file of a ``calab-behavior`` artifact, beside its JSON.
BEHAVIOR_ARRAYS_FILE = "calab-behavior.npz"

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
    #: The final keep region, shape (height, width), 1 = kept: the pixels of the registered frame
    #: that held data in every frame of the run (``keep_mask``; ``meta["keep"]`` describes it).
    #: ``None`` when the export has none.
    keep_mask: NDArray[np.uint8] | None = None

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
        height, width = int(shape[0]), int(shape[1])
        keep = np.asarray(z["keep_mask"], dtype=np.uint8) if "keep_mask" in z.files else None
        if keep is not None and keep.shape != (height, width):
            raise FormatError(f"{p}: keep_mask has shape {keep.shape}, not {(height, width)}")
        return CalaExport(
            path=p,
            meta=meta,
            height=height,
            width=width,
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
            keep_mask=keep,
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


def _increasing(t: Any) -> bool:
    a = np.asarray(t, dtype=np.float64)
    return bool(np.all(a[1:] > a[:-1]))


#: The dtype each kind of array is stored in: frame numbers ``<i4``, everything else ``<f8``.
_DTYPES = {"<f8": np.dtype("<f8"), "<i4": np.dtype("<i4")}


def behavior_problems(doc: dict[str, Any], arrays: Mapping[str, NDArray[Any]]) -> list[str]:
    """What the schema cannot say about a ``calab-behavior`` artifact (its JSON ``doc`` and its npz
    ``arrays`` by key): every clock, sync end and array reference resolves; the npz holds exactly
    the arrays the manifest lists, with their dtypes and shapes; arrays of one series agree in
    length; times increase; coordinates are lost in pairs; geometry is well formed; epochs stop
    after they start and are emitted after their onset; binary labels are 0 or 1; names are unique.
    Empty: the artifact is consistent. The rules are ``behaviorProblems`` in
    ``packages/project/src/behavior.ts``."""
    out: list[str] = []

    def unique(what: str, names: list[str]) -> None:
        if len(set(names)) != len(names):
            out.append(f"{what}: two share a name")

    unique("individuals", doc["individuals"])
    unique("clocks", [c["id"] for c in doc["clocks"]])
    clock_ids = {c["id"] for c in doc["clocks"]}
    if sum(c["kind"] == "neural" for c in doc["clocks"]) > 1:
        out.append("clocks: more than one is neural")
    pairs: set[tuple[str, str]] = set()
    for s in doc["sync"]:
        what = f"sync {s['from']} → {s['to']}"
        if s["from"] not in clock_ids or s["to"] not in clock_ids:
            out.append(f"{what}: names an unknown clock")
        if s["from"] == s["to"]:
            out.append(f"{what}: maps a clock onto itself")
        if (s["from"], s["to"]) in pairs:
            out.append(f"{what}: given twice")
        pairs.add((s["from"], s["to"]))
        if not (np.isfinite(s["offset_s"]) and np.isfinite(s["scale"]) and s["scale"] > 0):
            out.append(f"{what}: offset_s must be finite and scale above 0")

    def clock(what: str, cid: str) -> None:
        if cid not in clock_ids:
            out.append(f'{what}: clock "{cid}" is not in clocks')

    manifest = (doc["arrays"] or {}).get("entries", [])
    unique("arrays", [e["name"] for e in manifest])
    for e in manifest:
        a = arrays.get(e["name"])
        if a is None:
            out.append(f'arrays: "{e["name"]}" is not in the npz')
        elif a.dtype != _DTYPES.get(e["dtype"]) or list(a.shape) != list(e["shape"]):
            out.append(f'arrays: "{e["name"]}" is not {e["dtype"]} of shape {list(e["shape"])}')
    if len(arrays) != len(manifest):
        out.append("arrays: the npz and the manifest differ")
    used: set[str] = set()

    def get(what: str, ref: str, dtype: str, dims: int) -> NDArray[Any] | None:
        used.add(ref)
        a = arrays.get(ref)
        if a is None:
            out.append(f'{what}: array "{ref}" is missing')
            return None
        if a.dtype != _DTYPES[dtype] or a.ndim != dims:
            out.append(f'{what}: array "{ref}" must be {dtype} with {dims} axes')
            return None
        return a

    def length(what: str, n: int, *arrs: NDArray[Any] | None) -> None:
        if any(a is not None and a.shape[0] != n for a in arrs):
            out.append(f"{what}: arrays differ in length")

    c = doc["camera"]
    if c:
        clock("camera", c["clock"])
        t = get("camera", c["t_s"], "<f8", 1)
        f = get("camera", c["frames"], "<i4", 1)
        if t is not None:
            length("camera", t.shape[0], f)
            if not _increasing(t):
                out.append("camera: times do not increase")

    p = doc["position"]
    if p:
        clock("position", p["clock"])
        if p["individual"] >= len(doc["individuals"]):
            out.append(f"position: individual {p['individual']} is not in individuals")
        t = get("position", p["t_s"], "<f8", 1)
        given = []
        for u in ("px", "cm"):
            xr, yr = p[f"x_{u}"], p[f"y_{u}"]
            if (xr is None) != (yr is None):
                out.append(f"position: x_{u} and y_{u} are not given together")
                continue
            if xr is None:
                continue
            given.append(u)
            x = get("position", xr, "<f8", 1)
            y = get("position", yr, "<f8", 1)
            if t is not None:
                length("position", t.shape[0], x, y)
            if x is not None and y is not None and x.shape == y.shape and np.any(np.isnan(x) != np.isnan(y)):
                out.append(f"position: x_{u} and y_{u} are not lost together")
        if not given:
            out.append("position: neither pixels nor centimetres are given")
        if t is not None:
            if p["frames"] is not None:
                length("position", t.shape[0], get("position", p["frames"], "<i4", 1))
            if p["confidence"] is not None:
                length("position", t.shape[0], get("position", p["confidence"], "<f8", 1))
            if not _increasing(t):
                out.append("position: times do not increase")

    q = doc["pose"]
    if q:
        clock("pose", q["clock"])
        unique("pose keypoints", q["keypoints"])
        k = len(q["keypoints"])
        if any(i >= k or j >= k for i, j in q["skeleton"]):
            out.append("pose: a skeleton edge names a keypoint that is not there")
        t = get("pose", q["t_s"], "<f8", 1)
        xy = get("pose", q["xy"], "<f8", 4)
        conf = get("pose", q["confidence"], "<f8", 3)
        if t is not None:
            n, ind = t.shape[0], len(doc["individuals"])
            if xy is not None and xy.shape != (n, ind, k, 2):
                out.append(f"pose: xy must have shape [{n}, {ind}, {k}, 2]")
            if conf is not None and conf.shape != (n, ind, k):
                out.append(f"pose: confidence must have shape [{n}, {ind}, {k}]")
            if q["frames"] is not None:
                length("pose", n, get("pose", q["frames"], "<i4", 1))
            if not _increasing(t):
                out.append("pose: times do not increase")

    h = doc["head_orientation"]
    if h:
        clock("head_orientation", h["clock"])
        t = get("head_orientation", h["t_s"], "<f8", 1)
        qs = [get("head_orientation", h[k], "<f8", 1) for k in ("qw", "qx", "qy", "qz")]
        if t is not None:
            length("head_orientation", t.shape[0], *qs)
            if not _increasing(t):
                out.append("head_orientation: times do not increase")
    for ref in arrays:
        if ref not in used:
            out.append(f'arrays: "{ref}" is not referenced by any series')

    a = doc["arena"]
    if a:
        cal = a["calibration"]
        if cal["method"] == "scale" and not (cal["homography"] is None and (cal["cm_per_px"] or 0) > 0):
            out.append("arena: a scale calibration needs cm_per_px above 0 and no homography")
        if cal["method"] == "homography" and not (cal["homography"] is not None and cal["cm_per_px"] is None):
            out.append("arena: a homography calibration needs the homography and no cm_per_px")
    elif doc["zones"]:
        out.append("zones: given without an arena")
    unique("zones", [z["id"] for z in doc["zones"]])
    for z in doc["zones"]:
        if z["shape"] == "polygon":
            ok = len(z["points_cm"]) >= 3 and z["radius_cm"] is None
        else:
            ok = len(z["points_cm"]) == 1 and (z["radius_cm"] or 0) > 0
        if not ok:
            out.append(
                f'zone "{z["id"]}": a polygon needs three or more points and no radius, '
                "a circle its centre and a radius above 0"
            )

    for e in doc["epochs"]:
        clock(f'epochs "{e["name"]}"', e["clock"])
        if any(b["stop_s"] < b["start_s"] for b in e["bouts"]):
            out.append(f'epochs "{e["name"]}": an epoch stops before it starts')
        if any(b.get("emit_s") is not None and b["emit_s"] < b["start_s"] for b in e["bouts"]):
            out.append(f'epochs "{e["name"]}": an epoch is emitted before its onset')
    for m in doc["markers"]:
        clock(f'markers "{m["name"]}"', m["clock"])
        if any(v.get("emit_s") is not None and v["emit_s"] < v["time_s"] for v in m["events"]):
            out.append(f'markers "{m["name"]}": a marker is emitted before its onset')
    lab = doc["frame_labels"]
    if lab:
        clock("frame_labels", lab["clock"])
        if not _increasing(lab["frames"]):
            out.append("frame_labels: frames do not increase")
        for col in lab["columns"]:
            if len(col["values"]) != len(lab["frames"]):
                out.append(f'frame_labels "{col["name"]}": {len(col["values"])} values for {len(lab["frames"])} frames')
            if col["kind"] == "binary" and any(v not in (None, 0, 1) for v in col["values"]):
                out.append(f'frame_labels "{col["name"]}": a binary column holds a value other than 0 and 1')
    for what in ("epochs", "markers"):
        unique(what, [x["name"] for x in doc[what]])
    return out


@dataclass
class Position:
    """Tracked position of a behaviour artifact."""

    #: The units of ``x`` and ``y``: ``cm`` when the artifact has centimetres, else ``px``.
    units: str
    #: The id of the clock ``t_s`` is on (one of :attr:`Behavior.clocks`).
    clock: str
    t_s: F64
    #: ``NaN`` is a lost sample (in ``x`` and ``y`` alike).
    x: F64
    y: F64
    #: The camera frame of each row, when the source had frame numbers.
    frames: NDArray[np.int32] | None
    #: Both pairs as stored: pixels as measured and centimetres as calibrated (``None`` when absent).
    x_px: F64 | None = None
    y_px: F64 | None = None
    x_cm: F64 | None = None
    y_cm: F64 | None = None
    #: The tracker's confidence in [0, 1], or ``None``.
    confidence: F64 | None = None


@dataclass
class Behavior:
    """One session's behaviour (``calab-behavior`` version 2). Nothing in it is aligned: each
    series names a clock of :attr:`clocks`; :meth:`clock_to_neural` says how it reaches the neural
    clock."""

    path: Path
    #: The session id and the behaviour camera's stream ref (or ``None``).
    session: str
    stream: str | None
    created: str
    sources: list[dict[str, Any]]
    #: The animals in view; one name for a single animal.
    individuals: list[str]
    #: ``{"id", "kind", "stream"}`` per clock, and ``{"from", "to", "method", "offset_s", "scale",
    #: "residual_s", "n_points"}`` per sync, as in the file.
    clocks: list[dict[str, Any]]
    sync: list[dict[str, Any]]
    camera_frames: NDArray[np.int32] | None
    camera_t_s: F64 | None
    position: Position | None
    #: The head orientation as ``{"clock", "t_s", "qw", "qx", "qy", "qz"}`` (arrays), or ``None``.
    head_orientation: dict[str, Any] | None
    #: Epoch and marker sets as in the file (lists of dicts).
    epochs: list[dict[str, Any]]
    markers: list[dict[str, Any]]
    #: Per-frame label columns as in the file, or ``None``.
    frame_labels: dict[str, Any] | None
    #: The pose entry of the file with ``xy`` (T, I, K, 2), ``confidence`` (T, I, K), ``t_s`` and
    #: ``frames`` as arrays, or ``None``.
    pose: dict[str, Any] | None = None
    #: The arena (outline in cm and its calibration) and the zones, as in the file.
    arena: dict[str, Any] | None = None
    zones: list[dict[str, Any]] = field(default_factory=list)
    #: The npz's arrays by key.
    arrays: dict[str, NDArray[Any]] = field(repr=False, default_factory=dict)
    #: The document as read.
    doc: dict[str, Any] = field(repr=False, default_factory=dict)

    def neural_clock(self) -> str | None:
        """The id of the neural clock, or ``None`` for a behaviour-only artifact."""
        return next((c["id"] for c in self.clocks if c["kind"] == "neural"), None)

    def is_neural_clock(self, clock: str) -> bool:
        """True when ``clock`` is the neural clock."""
        return clock == self.neural_clock()

    def clock_to_neural(self, clock: str) -> dict[str, float] | None:
        """How times on ``clock`` reach the neural clock, as ``{"offset_s", "scale"}`` (neural time
        is ``scale × (t − offset_s)``): identity on the neural clock, the artifact's sync to it when
        there is one, ``None`` when there is none (the consumer's own setting maps them)."""
        n = self.neural_clock()
        if n is None:
            return None
        if clock == n:
            return {"offset_s": 0.0, "scale": 1.0}
        s = next((s for s in self.sync if s["from"] == clock and s["to"] == n), None)
        return None if s is None else {"offset_s": float(s["offset_s"]), "scale": float(s["scale"])}


def _read_arrays(npz: bytes, where: str) -> dict[str, NDArray[Any]]:
    try:
        with np.load(io.BytesIO(npz), allow_pickle=False) as z:
            arrays = {k: z[k] for k in z.files}
    except (OSError, ValueError) as e:
        raise FormatError(f"{where}: not an .npz file ({e})") from None
    for k, a in arrays.items():
        if a.dtype not in _DTYPES.values():
            raise FormatError(f'{where}: "{k}" is {a.dtype.str}; the artifact holds <f8 and <i4 only')
    return arrays


def load_behavior(path: str | os.PathLike[str]) -> Behavior:
    """Read a ``calab-behavior`` artifact: the file, or the folder that holds
    ``calab-behavior.json``, and the npz beside it that the document names. Version 1 is refused
    (import the session's behaviour files again)."""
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
    version = doc.get("version")
    if version != BEHAVIOR_VERSION:
        hint = (
            "Import the session's behaviour files again to write version 2."
            if isinstance(version, int) and version < BEHAVIOR_VERSION
            else "Open it with a newer calab."
        )
        raise FormatError(
            f"{p}: {BEHAVIOR_FORMAT} version {version!r}; this build reads version {BEHAVIOR_VERSION} only. {hint}"
        )
    errors = schema_errors(doc, BEHAVIOR_FORMAT)
    if errors:
        raise FormatError(f"{p}: {'; '.join(errors[:5])}")
    arrays: dict[str, NDArray[Any]] = {}
    if doc["arrays"] is not None:
        name = doc["arrays"]["file"]
        if "/" in name or "\\" in name or name.startswith("."):
            raise FormatError(f"{p}: arrays.file {name!r} is not a plain file name")
        side = p.parent / name
        try:
            npz = side.read_bytes()
        except FileNotFoundError:
            raise FormatError(f"{p}: its arrays file {name} is missing") from None
        if hashlib.sha256(npz).hexdigest() != doc["arrays"]["sha256"]:
            raise FormatError(f"{p}: {name} is not the arrays file this artifact was written with (its hash differs)")
        arrays = _read_arrays(npz, str(side))
    errors = behavior_problems(doc, arrays)
    if errors:
        raise FormatError(f"{p}: {'; '.join(errors[:5])}")

    def arr(ref: str | None, dtype: Any = np.float64) -> Any:
        return None if ref is None else arrays[ref].astype(dtype, copy=False)

    cam, pos, head, pose = doc["camera"], doc["position"], doc["head_orientation"], doc["pose"]
    position = None
    if pos is not None:
        cm = pos["x_cm"] is not None
        position = Position(
            units="cm" if cm else "px",
            clock=pos["clock"],
            t_s=arr(pos["t_s"]),
            x=arr(pos["x_cm"] if cm else pos["x_px"]),
            y=arr(pos["y_cm"] if cm else pos["y_px"]),
            frames=arr(pos["frames"], np.int32),
            x_px=arr(pos["x_px"]),
            y_px=arr(pos["y_px"]),
            x_cm=arr(pos["x_cm"]),
            y_cm=arr(pos["y_cm"]),
            confidence=arr(pos["confidence"]),
        )
    return Behavior(
        path=p,
        session=doc["session"],
        stream=doc["stream"],
        created=doc["created"],
        sources=doc["sources"],
        individuals=doc["individuals"],
        clocks=doc["clocks"],
        sync=doc["sync"],
        camera_frames=None if cam is None else arr(cam["frames"], np.int32),
        camera_t_s=None if cam is None else arr(cam["t_s"]),
        position=position,
        head_orientation=None
        if head is None
        else {"clock": head["clock"], **{k: arr(head[k]) for k in ("t_s", "qw", "qx", "qy", "qz")}},
        epochs=doc["epochs"],
        markers=doc["markers"],
        frame_labels=doc["frame_labels"],
        pose=None
        if pose is None
        else {
            **pose,
            **{k: arr(pose[k]) for k in ("t_s", "xy", "confidence")},
            "frames": arr(pose["frames"], np.int32),
        },
        arena=doc["arena"],
        zones=doc["zones"],
        arrays=arrays,
        doc=doc,
    )
