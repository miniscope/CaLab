"""CaBaNA from Python: place cells, the auROC of behaviour states, peri-event responses and the
quality checks (timing, annotated behavior) through the Rust core, headless.

The analysis is ``crates/cabana`` (``calab._native._cabana``), the same code the browser app
runs; this module reads a session's inputs from a project, calls it and writes the results.
The same data, parameters and seed give the same plans and p-values (bit for bit) here, in the
browser and in native Rust. No algorithm is written in Python.

Inputs of a session (:func:`load_session`): the traces (CaDecon activity when the stream has
it, else the cala export's traces), the frame times of the neural clock and the session's
``calab-behavior`` artifact. Parameters are the ``CabanaParams`` JSON object (a partial one
takes the defaults).
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

# The auROC analysis lives in `_auroc`; it is part of this module's surface.
from ._auroc import AUROC_ANALYSIS_ID as AUROC_ANALYSIS_ID
from ._auroc import AurocComparison as AurocComparison
from ._auroc import AurocResult as AurocResult
from ._auroc import States as States
from ._auroc import auroc as auroc
from ._auroc import states_from_bouts as states_from_bouts
from ._auroc import states_from_labels as states_from_labels
from ._ext import _cabana
from .io import (
    Behavior,
    CadeconActivity,
    CalaExport,
    load_behavior,
    load_cadecon_result,
    load_cala_export,
)
from .project import (
    FILE_VERSION,
    Project,
    Result,
    Target,
    now_iso,
    write_run_file,
)

#: The analysis id that keys the place-cell null plan: ``crates/cabana``'s ``PLACE_ANALYSIS_ID``,
#: the one the browser app uses too, so the two give the same p-values.
PLACE_ANALYSIS_ID: int = _cabana.place_analysis_id()
BEHAVIOR_ARTIFACT = "calab-behavior"
RESULTS_FILE = "cabana-results.npz"
RESULTS_ARTIFACT = "cabana-results"

F64 = NDArray[np.float64]


def resolve_params(params: dict[str, Any] | None = None) -> dict[str, Any]:
    """``params`` (a partial ``CabanaParams`` object) with every default filled in."""
    resolved: dict[str, Any] = json.loads(_cabana.resolve_params(json.dumps(params or {})))
    return resolved


@dataclass
class PlaceResult:
    """The place-cell results of one session: one entry per cell, in the row order of the activity."""

    #: Smoothing width used, cm, and one line on how it was set.
    sigma_cm: float
    smooth_note: str
    #: Smallest shift of the null plan, frames, and in seconds with the reason it was chosen.
    min_shift_frames: int
    min_shift_s: float
    min_shift_note: str
    n_shuffles: int
    #: Hash of the null plan (what a run record keeps).
    plan_hash: int
    #: Spatial information, bits per unit of activity; its p-values and corrected p-values.
    information: F64
    information_p: F64
    information_p_adj: F64
    #: Map stability; its p-values and corrected p-values.
    stability: F64
    stability_p: F64
    stability_p_adj: F64
    #: Field test: mean rate inside the place fields over the mean rate outside them (NaN without a
    #: field); its p-values and corrected p-values.
    field_ratio: F64
    field_p: F64
    field_p_adj: F64
    #: Each statistic minus the mean of its null: the values to compare between groups, since
    #: information rises with the number of events alone.
    information_bias_corrected: F64
    stability_bias_corrected: F64
    field_bias_corrected: F64
    #: Frames that count (moving, in a bin of the grid) and, per cell, those with activity above 0.
    n_frames_used: int
    n_events_used: NDArray[np.uint32]
    #: 1 for a place cell, 0 otherwise.
    is_place: NDArray[np.uint8]
    n_fields: NDArray[np.uint32]
    #: Bin size (cm) and the grid: a map is ``grid_ny`` rows of ``grid_nx`` bins.
    bin_cm: float = 0.0
    grid_nx: int = 0
    grid_ny: int = 0
    #: Cells with a non-finite sample.
    cells_nonfinite: int = 0
    #: Seconds in each bin, (grid_ny, grid_nx).
    occupancy_s: F64 = field(default_factory=lambda: np.empty(0))
    #: Observed rate maps (cells, grid_ny, grid_nx): the whole session and the two stability halves.
    rate_maps: F64 = field(default_factory=lambda: np.empty(0))
    rate_maps_a: F64 = field(default_factory=lambda: np.empty(0))
    rate_maps_b: F64 = field(default_factory=lambda: np.empty(0))
    #: Place fields, one row per field: cell, area (cm2), peak rate, centre x, centre y (cm).
    fields: F64 = field(default_factory=lambda: np.empty(0))


def _f64(a: Any) -> F64:
    return np.ascontiguousarray(a, dtype=np.float64).ravel()


def place_cells(
    activity: Any,
    fs_hz: float,
    x_cm: Any,
    y_cm: Any,
    moving: Any,
    arena: tuple[float, float, float, float] | list[float],
    params: dict[str, Any] | None = None,
    analysis: int = PLACE_ANALYSIS_ID,
) -> PlaceResult:
    """The place-cell analysis of one session (``crates/cabana`` ``place::analyze``).

    ``activity`` is (cells, frames); position (cm, ``NaN`` when lost) and ``moving`` (1 where
    the speed mask holds) are per frame; ``arena`` is ``(x_min, x_max, y_min, y_max)`` in cm.
    ``activity`` must be deconvolved events: a negative sample raises ``ValueError``. A cell with a
    non-finite sample gets ``NaN`` statistics and is never a place cell.
    """
    a = np.atleast_2d(np.asarray(activity))
    n_cells = a.shape[0]
    r = _cabana.place_cells(
        _f64(a),
        n_cells,
        float(fs_hz),
        _f64(x_cm),
        _f64(y_cm),
        np.ascontiguousarray(moving, dtype=np.uint8).ravel(),
        [float(v) for v in arena],
        json.dumps(params or {}),
        int(analysis),
    )
    return PlaceResult(
        sigma_cm=r.sigma_cm,
        smooth_note=r.smooth_note,
        min_shift_frames=r.min_shift_frames,
        min_shift_s=r.min_shift_s,
        min_shift_note=r.min_shift_note,
        n_shuffles=r.n_shuffles,
        plan_hash=r.plan_hash,
        information=r.information,
        information_p=r.information_p,
        information_p_adj=r.information_p_adj,
        stability=r.stability,
        stability_p=r.stability_p,
        stability_p_adj=r.stability_p_adj,
        field_ratio=r.field_ratio,
        field_p=r.field_p,
        field_p_adj=r.field_p_adj,
        information_bias_corrected=r.information_bias_corrected,
        stability_bias_corrected=r.stability_bias_corrected,
        field_bias_corrected=r.field_bias_corrected,
        n_frames_used=int(r.n_frames_used),
        n_events_used=r.n_events_used,
        is_place=r.is_place,
        n_fields=r.n_fields,
        bin_cm=r.bin_cm,
        grid_nx=r.grid_nx,
        grid_ny=r.grid_ny,
        cells_nonfinite=int(r.cells_nonfinite),
        occupancy_s=np.asarray(r.occupancy_s).reshape(r.grid_ny, r.grid_nx),
        rate_maps=np.asarray(r.rate_maps).reshape(n_cells, r.grid_ny, r.grid_nx),
        rate_maps_a=np.asarray(r.rate_maps_a).reshape(n_cells, r.grid_ny, r.grid_nx),
        rate_maps_b=np.asarray(r.rate_maps_b).reshape(n_cells, r.grid_ny, r.grid_nx),
        fields=np.asarray(r.fields).reshape(-1, 5),
    )


#: The analysis id that keys the PETH null plan (``crates/cabana`` ``PETH_ANALYSIS_ID``),
#: shared by the browser app and Python so both give the same p-values.
PETH_ANALYSIS_ID: int = int(_cabana.peth_analysis_id())

_EDGES = {"onset": 0, "offset": 1}


@dataclass
class PethResult:
    """The PETH results of one event set (``crates/cabana`` ``peth::analyze``).

    Per-cell arrays have one entry per cell in the row order of the activity; curve arrays are
    (cells, bins); ``trial_diffs`` is (cells, events). Times are seconds relative to the event.
    """

    fs_hz: float
    #: Start time of each curve bin relative to the event, s.
    bin_times_s: F64
    #: Events given, and those dropped: outside the recording, window past an edge of the
    #: session, window overlapping the previous kept event's.
    n_events_given: int
    n_outside: int
    n_edge: int
    n_overlap: int
    #: Neural frames of the analysed events.
    event_frames: NDArray[np.uint32]
    #: False when fewer than ``peth.min_events`` events were kept (every value is then NaN).
    enough_events: bool
    #: The period (s) of the analysed events when they are strictly periodic (at least 3 kept
    #: events whose intervals differ by at most one frame), else NaN: shifts near multiples of the
    #: period realign events with responses, so the corrected call loses power.
    period_s: float
    #: Seconds between the baseline window's end and the response window's start when the
    #: baseline ends first, else 0: a slow drift can look like a response across the gap.
    baseline_gap_s: float
    min_shift_frames: int
    #: The shift in seconds and the reason it was chosen.
    min_shift_s: float
    min_shift_note: str
    n_shuffles: int
    plan_hash: int
    #: Mean over events of (response-window mean − baseline-window mean), activity units.
    response: F64
    #: ``response`` over its standard error across events; tested unless ``peth.statistic`` is
    #: ``"difference"``, which tests ``response``.
    response_t: F64
    response_p: F64
    response_p_adj: F64
    #: 1 where the corrected p-value is below ``inference.alpha``.
    responsive: NDArray[np.uint8]
    response_null_mean: F64
    response_null_sd: F64
    #: ``(R - B) / (R + B)`` of the event-averaged response and baseline means, in [-1, 1]: the
    #: relative response size to compare between groups (the t and p also grow with the event
    #: rate and number of events). NaN on negative activity (traces).
    modulation_index: F64
    trial_diffs: F64
    #: The baseline-subtracted curve, its standard error over events, the null curve's mean and
    #: its pointwise ``alpha / 2`` and ``1 − alpha / 2`` quantiles.
    curve: F64
    curve_sem: F64
    null_mean: F64
    band_lo: F64
    band_hi: F64
    #: The simultaneous band is ``± sim_threshold · curve_sem``.
    sim_threshold: F64
    #: First time at or after the event the curve leaves the simultaneous band for the hold
    #: time (NaN: never), and the sign of that excursion.
    latency_s: F64
    latency_sign: NDArray[np.int8]


def epoch_events(
    starts_s: Any,
    stops_s: Any,
    edge: str = "onset",
    min_epoch_s: float = 0.0,
    min_gap_s: float = 0.0,
) -> tuple[F64, int, int]:
    """Event times of epochs ``[start, stop)`` (s), in any order: their onsets or offsets.

    An epoch gives none when it is shorter than ``min_epoch_s`` or starts less than
    ``min_gap_s`` after an earlier epoch ended. Returns the times, in start order, and the
    numbers of epochs dropped by each rule.
    """
    t, n_short, n_close = _cabana.peth_epoch_events(
        _f64(starts_s), _f64(stops_s), _EDGES[edge], float(min_epoch_s), float(min_gap_s)
    )
    return t, int(n_short), int(n_close)


def label_events(
    on: Any,
    neural_t: Any,
    edge: str = "onset",
    min_epoch_s: float = 0.0,
    min_gap_s: float = 0.0,
) -> tuple[F64, int, int]:
    """Event times of the runs of a per-neural-frame label (1 = on): onsets or offsets.

    A run already on at the first frame has no onset, one still on at the last frame no offset.
    A run also gives none when it is shorter than ``min_epoch_s`` or starts less than
    ``min_gap_s`` after the previous run ended. Returns the times and the numbers of runs
    dropped by each rule.
    """
    t, n_short, n_close = _cabana.peth_label_events(
        np.ascontiguousarray(on, dtype=np.uint8).ravel(),
        _f64(neural_t),
        _EDGES[edge],
        float(min_epoch_s),
        float(min_gap_s),
    )
    return t, int(n_short), int(n_close)


def camera_to_neural(times_s: Any, params: dict[str, Any] | None = None) -> F64:
    """Behaviour-camera times (s) on the neural clock, through ``preprocess.clock``."""
    out: F64 = _cabana.camera_to_neural(_f64(times_s), json.dumps(params or {}))
    return out


def position_qc(
    camera_t: Any, x: Any, y: Any, units: str, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The position checks of one series on the camera's clock, by CaBaNA's rules.

    ``params`` is a (partial) params dict: ``preprocess`` gives the scale and the longest
    bridged gap, ``qc`` the limits. A lost sample is ``NaN`` in ``x`` or ``y``. Returns
    ``report`` (keys as in ``crates/cabana/src/qc/mod.rs`` ``PositionQcReport``; the verdicts
    are ``"pass"``, ``"warn"`` or ``"fail"``), ``events`` (lost runs, jumps and dropped
    camera frames, by start time) and ``flags`` (one byte per sample: 1 lost and bridged,
    2 gap, 4 lands a jump, 16 after dropped frames). A jump's replaced samples are the rows
    between its ``first_sample`` and ``last_sample``.
    """
    out: dict[str, Any] = json.loads(
        _cabana.position_qc(_f64(camera_t), _f64(x), _f64(y), units, json.dumps(params or {}))
    )
    return out


def timing_report(times_s: Any) -> dict[str, Any]:
    """Dropped frames and jitter of one clock's frame times (s), with CaBaNA's verdict.

    Keys as in ``crates/cabana/src/qc/timing.rs`` ``TimingReport``; ``verdict`` is
    ``"pass"`` or ``"warn"`` (over 1% of frames dropped, or jitter over a quarter frame).
    """
    out: dict[str, Any] = json.loads(_cabana.timing_report(_f64(times_s)))
    return out


def frame_counts(n_timestamps: int, counts: list[int]) -> dict[str, Any]:
    """Each neural file's frame count against the timestamp rows; ``"fail"`` if any differs."""
    out: dict[str, Any] = json.loads(_cabana.frame_counts(int(n_timestamps), [int(c) for c in counts]))
    return out


def camera_coverage(neural_t: Any, camera_t: Any) -> dict[str, Any]:
    """Neural frames outside the camera recording, both on the neural clock (s).

    ``verdict`` is ``"warn"`` when over 1% of neural frames are outside: they get no position.
    """
    out: dict[str, Any] = json.loads(_cabana.camera_coverage(_f64(neural_t), _f64(camera_t)))
    return out


def clock_progress(a: Any, b: Any) -> dict[str, Any]:
    """Two clocks merged on one time axis: ``t``, and each frame's percent through its own
    recording in ``a_pct`` or ``b_pct`` (``None`` for the other clock's frames)."""
    out: dict[str, Any] = json.loads(_cabana.clock_progress(_f64(a), _f64(b)))
    return out


def _plain(v: Any) -> Any:
    """JSON-ready: numpy scalars to Python, NaN to ``None``."""
    if isinstance(v, np.generic):
        v = v.item()
    return None if isinstance(v, float) and v != v else v


def _column(values: Any) -> list[Any]:
    return [_plain(v) for v in values]


def pair_check(labels: list[str], starts_s: Any, stops_s: Any) -> dict[str, Any]:
    """Annotation rows whose start and stop do not make a pair (a blank time is NaN).

    ``issues`` lists each row's ``row``, ``label`` and ``kind`` (``no_start``, ``no_stop``,
    ``reversed``, ``zero``); ``verdict`` is ``"warn"`` when there is any. Keys as in
    ``crates/cabana/src/qc/behavior.rs`` ``PairCheck``.
    """
    out: dict[str, Any] = json.loads(
        _cabana.pair_check(list(labels), _f64(starts_s), _f64(stops_s))
    )
    return out


def annotation_qc(
    labels: list[str],
    starts_s: Any,
    stops_s: Any,
    duration_s: float,
    limits: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Flags and counts of annotated epochs in a session of ``duration_s``, with CaBaNA's verdicts.

    A blank time must be given as 0, as CaBaNA reads it. ``limits`` may hold ``max_error_pct``
    (5), ``min_bout_s`` (0.25) and ``merge_gap_s`` (0.5). Keys as in
    ``crates/cabana/src/qc/behavior.rs`` ``AnnotationQc``: ``epochs`` has one entry per epoch
    (``flags``, ``short``, ``gap_to_next_s``); ``total`` fails above ``max_error_pct``, the
    other checks warn on any.
    """
    out: dict[str, Any] = json.loads(
        _cabana.annotation_qc(
            list(labels), _f64(starts_s), _f64(stops_s), float(duration_s), json.dumps(limits or {})
        )
    )
    return out


def merge_bouts(labels: list[str], starts_s: Any, stops_s: Any, gap_s: float = 0.5) -> dict[str, Any]:
    """Bouts of one label that overlap or are less than ``gap_s`` apart merged into one bout.

    Returns ``epochs`` (label, start_s, stop_s; ordered by start) and ``merged``, the bouts absorbed.
    """
    out: dict[str, Any] = json.loads(
        _cabana.merge_bouts(list(labels), _f64(starts_s), _f64(stops_s), float(gap_s))
    )
    return out


def drop_short_bouts(
    labels: list[str], starts_s: Any, stops_s: Any, min_s: float = 0.25
) -> dict[str, Any]:
    """Bouts shorter than ``min_s`` removed: ``epochs`` kept, in order, and ``removed``."""
    out: dict[str, Any] = json.loads(
        _cabana.drop_short_bouts(list(labels), _f64(starts_s), _f64(stops_s), float(min_s))
    )
    return out


def clean_bouts(
    labels: list[str], starts_s: Any, stops_s: Any, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Bouts cleaned as ``preprocess.bouts`` of ``params`` asks: per label, bouts closer than
    ``merge_gap_s`` merged, then bouts shorter than ``min_bout_s`` removed. Both are off at 0 (the
    default), which returns the bouts as given. Use the same params as the analysis, so a saved run
    records the cleaning.

    Returns ``epochs`` (label, start_s, stop_s), ``merged`` and ``removed``.
    """
    p = json.dumps(resolve_params(params))
    out: dict[str, Any] = json.loads(
        _cabana.clean_bouts(list(labels), _f64(starts_s), _f64(stops_s), p)
    )
    return out


def join_counts(label_frames: Any, camera_frames: Any) -> dict[str, int]:
    """Camera frames with no row in a frame-label file (``unscored``) and rows that are no
    camera frame (``not_in_camera``)."""
    out: dict[str, int] = json.loads(
        _cabana.join_counts([int(f) for f in label_frames], [int(f) for f in camera_frames])
    )
    return out


def frame_agreement(
    frames: Any, binary: dict[str, Any], categorical: dict[str, Any]
) -> list[dict[str, Any]]:
    """Where binary (0, 1 or ``None``) and categorical (text or ``None``) frame-label columns disagree.

    One entry per binary column whose name is a value of a categorical column: ``label``,
    ``conflicts``, ``first_frames`` (up to 5) and ``one_source_only``. A label with
    conflicts is blocked in CaBaNA. Every column has one value per frame.
    """
    out: list[dict[str, Any]] = json.loads(
        _cabana.frame_agreement(
            [int(f) for f in frames],
            json.dumps([[name, _column(v)] for name, v in binary.items()]),
            json.dumps([_column(v) for v in categorical.values()]),
        )
    )
    return out


def markers_outside(times_s: Any, start_s: float, stop_s: float) -> list[int]:
    """Indices of time markers (s) before ``start_s`` or after ``stop_s``, the neural time span."""
    out: list[int] = json.loads(_cabana.markers_outside(_f64(times_s), float(start_s), float(stop_s)))
    return out


def label_registry(
    inputs: list[dict[str, Any]], agreements: list[dict[str, Any]] | None = None
) -> list[dict[str, Any]]:
    """Every label of every loaded file, and what blocks it.

    ``inputs`` are ``{"source", "file", "slot", "labels": [{"name", "count"}]}`` with ``source`` one
    of ``epochs``, ``frame_binary``, ``frame_categorical``, ``markers``; ``agreements`` the output
    of :func:`frame_agreement`. A name in two files is a duplicate in both entries
    (``duplicate_in``); a frame-label label with conflicts has ``disagreements``; either
    sets ``blocked``.
    """
    out: list[dict[str, Any]] = json.loads(
        _cabana.label_registry(json.dumps(inputs), json.dumps(agreements or []))
    )
    return out


def peth(
    activity: Any,
    neural_t: Any,
    events_s: Any,
    params: dict[str, Any] | None = None,
    analysis: int = PETH_ANALYSIS_ID,
) -> PethResult:
    """The PETH analysis of one event set (``crates/cabana`` ``peth::analyze``).

    ``activity`` is (cells, frames); ``neural_t`` the neural frame times (s); ``events_s`` the
    event times on the neural clock (markers, or :func:`epoch_events`, :func:`label_events`;
    camera-clock times go through :func:`camera_to_neural` first). Parameters are the
    ``peth``, ``null`` and ``inference`` blocks of ``CabanaParams``.
    """
    a = np.atleast_2d(np.asarray(activity))
    n_cells = a.shape[0]
    r = _cabana.peth(
        _f64(a), n_cells, _f64(neural_t), _f64(events_s), json.dumps(params or {}), int(analysis)
    )
    nb = int(r.n_bins)
    n_ev = len(r.event_frames)
    return PethResult(
        fs_hz=r.fs_hz,
        bin_times_s=r.bin_times_s,
        n_events_given=r.n_events_given,
        n_outside=r.n_outside,
        n_edge=r.n_edge,
        n_overlap=r.n_overlap,
        event_frames=r.event_frames,
        enough_events=bool(r.enough_events),
        period_s=float(r.period_s),
        baseline_gap_s=float(r.baseline_gap_s),
        min_shift_frames=r.min_shift_frames,
        min_shift_s=r.min_shift_s,
        min_shift_note=r.min_shift_note,
        n_shuffles=r.n_shuffles,
        plan_hash=r.plan_hash,
        response=r.response,
        response_t=r.response_t,
        response_p=r.response_p,
        response_p_adj=r.response_p_adj,
        responsive=r.responsive,
        response_null_mean=r.response_null_mean,
        response_null_sd=r.response_null_sd,
        modulation_index=r.modulation_index,
        trial_diffs=r.trial_diffs.reshape(n_cells, n_ev),
        curve=r.curve.reshape(n_cells, nb),
        curve_sem=r.curve_sem.reshape(n_cells, nb),
        null_mean=r.null_mean.reshape(n_cells, nb),
        band_lo=r.band_lo.reshape(n_cells, nb),
        band_hi=r.band_hi.reshape(n_cells, nb),
        sim_threshold=r.sim_threshold,
        latency_s=r.latency_s,
        latency_sign=r.latency_sign,
    )


@dataclass
class Preprocessed:
    """Behaviour on the neural frame clock (``preprocess::preprocess_behavior``)."""

    x_cm: F64
    y_cm: F64
    speed_cm_s: F64
    bin: NDArray[np.int32]
    tracked: NDArray[np.uint8]
    moving: NDArray[np.uint8]
    #: Frame rate, counts, bin counts and ``extent_cm`` (``[x0, x1, y0, y1]``).
    info: dict[str, Any]

    @property
    def arena(self) -> tuple[float, float, float, float]:
        """The extent the bins cover, as the place analysis' arena."""
        e = self.info["extent_cm"]
        return (e[0], e[1], e[2], e[3])


def preprocess_behavior(
    neural_t: Any,
    camera_t: Any,
    x: Any,
    y: Any,
    units: str,
    params: dict[str, Any] | None = None,
    frames: Any = None,
) -> Preprocessed:
    """Align one position series to the neural frames and derive speed, bins and masks.

    ``params`` is a (partial) ``preprocess`` block. A lost sample is ``NaN`` in ``x`` or ``y``.
    ``frames`` are the samples' camera frame numbers, needed for ``tracking.exclude_frames``.
    """
    p = _cabana.preprocess_behavior(
        _f64(neural_t),
        _f64(camera_t),
        _f64(x),
        _f64(y),
        units,
        json.dumps(params or {}),
        None if frames is None else np.ascontiguousarray(frames, dtype=np.int32),
    )
    return Preprocessed(
        x_cm=p.x_cm,
        y_cm=p.y_cm,
        speed_cm_s=p.speed_cm_s,
        bin=p.bin,
        tracked=p.tracked,
        moving=p.moving,
        info=json.loads(p.info_json()),
    )


@dataclass
class SessionData:
    """What a place run reads from one session of a project."""

    session: str
    stream: str
    #: Library cell ids, the row order of ``activity``.
    cell_ids: NDArray[np.uint32]
    #: Activity (cells, frames), float64.
    activity: F64
    #: ``cadecon`` or ``cala:<trace kind>``.
    activity_source: str
    #: Frame times of the neural clock, seconds, and the frame rate, Hz.
    frame_times_s: F64
    fs_hz: float
    behavior: Any
    #: The project results read, by role (``traces``, ``activity``, ``behavior``).
    links: dict[str, Result] = field(default_factory=dict)
    cala: CalaExport | None = None
    cadecon: CadeconActivity | None = None


def load_session(
    project: Project | str | os.PathLike[str],
    session: str,
    *,
    activity: str = "auto",
    stream: str | None = None,
    behavior: str | os.PathLike[str] | None = None,
) -> SessionData:
    """Read a session's inputs from ``project`` (a :class:`Project` or its folder).

    ``activity``: ``"cadecon"``, ``"cala"`` or ``"auto"`` (CaDecon's activity when the stream has
    a CaDecon result, else the cala export's traces). ``stream`` names the miniscope stream
    (``<session id>/<stream id>``) when the session has several. ``behavior`` is a behaviour
    artifact to use in place of the session's current one.
    """
    if activity not in ("auto", "cadecon", "cala"):
        raise ValueError("activity must be 'auto', 'cadecon' or 'cala'")
    proj = project if isinstance(project, Project) else Project.open(project)
    refs = proj.stream_refs(session, "miniscope")
    if stream is None:
        if len(refs) != 1:
            raise ValueError(
                f"session {session!r} has {len(refs)} miniscope streams {refs}: name one with stream="
            )
        stream = refs[0]
    target = Target.of_stream(stream)
    links: dict[str, Result] = {}
    cala_res = proj.current_result("cala", target, "cala-export")
    if cala_res is None:
        raise LookupError(f"stream {stream!r} has no cala export: run cala on it first")
    links["traces"] = cala_res
    cala = load_cala_export(cala_res.path)
    dec_res = (
        None if activity == "cala" else proj.current_result("cadecon", target, "cadecon-activity")
    )
    if activity == "cadecon" and dec_res is None:
        raise LookupError(f"stream {stream!r} has no CaDecon result")
    cadecon = None
    if dec_res is not None:
        cadecon = load_cadecon_result(dec_res.path)
        links["activity"] = dec_res
        data = cadecon.activity.astype(np.float64)
        ids = cadecon.cell_ids
        source = "cadecon"
    else:
        data = cala.traces("traces").astype(np.float64)
        ids = cala.cell_ids
        source = "cala:traces"
    beh_path: Path
    if behavior is not None:
        beh_path = Path(behavior)
    else:
        found = [
            r
            for r in proj.results()
            if r.artifact == BEHAVIOR_ARTIFACT and r.target == Target.of_session(session)
        ]
        if not found:
            raise LookupError(f"session {session!r} has no behaviour artifact")
        newest = max(found, key=lambda r: (r.created, r.run))
        links["behavior"] = newest
        beh_path = newest.path
    times = cala.frame_times_s
    if data.shape[1] != len(times):
        raise ValueError(f"activity has {data.shape[1]} frames, the frame times {len(times)}")
    fs = cala.fps if cala.fps > 0 else float((len(times) - 1) / (times[-1] - times[0]))
    return SessionData(
        session=session,
        stream=stream,
        cell_ids=ids,
        activity=data,
        activity_source=source,
        frame_times_s=times,
        fs_hz=fs,
        behavior=load_behavior(beh_path),
        links=links,
        cala=cala,
        cadecon=cadecon,
    )


@dataclass
class PlaceRun:
    """One place run of a session: the preprocessed behaviour, the results and the run record."""

    session: SessionData
    #: The full parameters the run used (defaults filled in).
    params: dict[str, Any]
    behavior: Preprocessed
    place: PlaceResult
    #: What the run record keeps: seed, ids, hashes, counts, warnings.
    record: dict[str, Any]
    #: The folder of the written results, once :func:`write_results` ran.
    folder: Path | None = None

    def table(self) -> list[dict[str, Any]]:
        """One row per cell: id, the statistics, their p-values, the bias-corrected values (statistic
        minus its null mean), the events used and the call."""
        p = self.place
        return [
            {
                "cell_id": int(self.session.cell_ids[i]),
                "information": float(p.information[i]),
                "information_p": float(p.information_p[i]),
                "information_p_adj": float(p.information_p_adj[i]),
                "stability": float(p.stability[i]),
                "stability_p": float(p.stability_p[i]),
                "stability_p_adj": float(p.stability_p_adj[i]),
                "field_ratio": float(p.field_ratio[i]),
                "field_p": float(p.field_p[i]),
                "field_p_adj": float(p.field_p_adj[i]),
                "information_bias_corrected": float(p.information_bias_corrected[i]),
                "stability_bias_corrected": float(p.stability_bias_corrected[i]),
                "field_bias_corrected": float(p.field_bias_corrected[i]),
                "n_events_used": int(p.n_events_used[i]),
                "n_fields": int(p.n_fields[i]),
                "is_place": bool(p.is_place[i]),
            }
            for i in range(len(p.is_place))
        ]


def clock_params(params: dict[str, Any], behavior: Behavior, clock: str) -> dict[str, float]:
    """The camera-to-neural map (``{"offset_s", "scale"}``, neural time ``scale × (t − offset_s)``)
    for times on clock ``clock`` of ``behavior``, given resolved ``params``: identity for the
    neural clock, the artifact's sync to it when there is one, else ``preprocess.clock``. Raises
    ``ValueError`` when the artifact has a sync and ``preprocess.clock`` is set as well (not
    identity): one of them would be ignored. The rule is ``clockFor`` in
    ``apps/cabana/src/lib/prepare-behavior.ts``."""
    route = behavior.clock_to_neural(clock)
    set_clock = {k: float(v) for k, v in params["preprocess"]["clock"].items()}
    if route is None:
        return set_clock
    if behavior.is_neural_clock(clock):
        return route
    if set_clock["offset_s"] != 0 or set_clock["scale"] != 1:
        raise ValueError(
            f'The behaviour artifact maps clock "{clock}" to the neural clock (its sync), and '
            "preprocess.clock is set too: clear preprocess.clock to use the artifact's sync."
        )
    return route


def _preprocess_position(session: SessionData, full: dict[str, Any]) -> Preprocessed:
    """The session's position on its neural frames, with the clock map of :func:`clock_params`.
    ``full`` is the resolved parameters. Raises ``ValueError`` without a position."""
    pos = session.behavior.position
    if pos is None:
        raise ValueError(f"session {session.session!r}: the behaviour artifact has no position")
    pre_params = {**full["preprocess"], "clock": clock_params(full, session.behavior, pos.clock)}
    return preprocess_behavior(
        session.frame_times_s, pos.t_s, pos.x, pos.y, pos.units, pre_params, frames=pos.frames
    )


#: The warning on unsmoothed rate maps; the app's ``UNSMOOTHED_WARNING`` has the same text.
UNSMOOTHED_WARNING = (
    "The rate maps are not smoothed (smoothing width 0 cm): on a 2-D arena, unsmoothed maps miss "
    "many place cells in sessions of normal length. A width of a few cm finds more."
)

#: The warning on auROC from fluorescence traces; the app's ``TRACE_AUROC_WARNING`` has the same
#: text.
TRACE_AUROC_WARNING = (
    "auROC from fluorescence traces mixes selectivity with signal-to-noise, which falls when "
    "activity falls: a group with lower activity looks less selective with the same tuning. "
    "Compare groups (animals, conditions) on deconvolved events where possible."
)


#: The warning on a PETH from fluorescence traces; the app's ``TRACE_PETH_WARNING`` has the same
#: text.
TRACE_PETH_WARNING = (
    "On fluorescence traces the slow decay carries activity from before the time marker into the "
    "response window, so a cell whose activity rises before it can look responsive. Compare "
    "groups (animals, conditions) on deconvolved events where possible."
)


def analyze_session(
    session: SessionData,
    params: dict[str, Any] | None = None,
    *,
    analysis: int = PLACE_ANALYSIS_ID,
) -> PlaceRun:
    """Preprocess the session's behaviour and run the place-cell analysis.

    The position's clock maps to the neural clock by :func:`clock_params`. Place cells need
    deconvolved events: a session whose neural data is cala's traces raises ``ValueError``.
    """
    if session.activity_source != "cadecon":
        raise ValueError(
            f"session {session.session!r}: place cells need deconvolved events, and the neural data "
            f"is {session.activity_source}: run CaDecon on the stream first"
        )
    full = resolve_params(params)
    pre = _preprocess_position(session, full)
    result = place_cells(
        session.activity, session.fs_hz, pre.x_cm, pre.y_cm, pre.moving, pre.arena, full, analysis
    )
    act = session.activity
    warnings = [UNSMOOTHED_WARNING] if result.sigma_cm == 0 else []
    if result.cells_nonfinite:
        warnings.append(
            f"{result.cells_nonfinite} cells have a non-finite sample and are never called place cells."
        )
    bc = result.information_bias_corrected
    record = {
        "seed": full["null"]["seed"],
        "rng_version": _cabana.rng_version(),
        "core_version": _cabana.cabana_version(),
        "analysis_id": analysis,
        "plan_hash": str(result.plan_hash),
        "n_shuffles": result.n_shuffles,
        "min_shift_frames": result.min_shift_frames,
        "min_shift_s": result.min_shift_s,
        "min_shift_note": result.min_shift_note,
        "sigma_cm": result.sigma_cm,
        "smooth_note": result.smooth_note,
        "activity_source": session.activity_source,
        "cells": int(act.shape[0]),
        "cells_nonfinite": result.cells_nonfinite,
        "bin_cm": result.bin_cm,
        "frames": int(act.shape[1]),
        "frames_moving": int(pre.moving.sum()),
        "n_frames_used": result.n_frames_used,
        "median_information_bias_corrected": (
            float(np.nanmedian(bc)) if np.isfinite(bc).any() else None
        ),
        "place_cells": int(result.is_place.sum()),
        "preprocess": pre.info,
        "warnings": warnings,
    }
    return PlaceRun(session, full, pre, result, record)


def _safe(session: str) -> str:
    return "_root" if session == "." else session.replace("/", "__")


def write_results(project: Project, run: PlaceRun) -> Path:
    """Write the run as a new ``cabana`` run of ``project``: ``cabana-results.npz`` (arrays: the
    statistics, their p-values, ``is_place``, ``cell_ids``, the rate maps; the same keys as the app's) and a ``calab-run.json`` with the
    parameters, the links to the inputs and the record. Returns the run folder."""
    s, p = run.session, run.place
    run_id, folder = project.new_run_folder("cabana")
    out = folder / _safe(s.session)
    out.mkdir(parents=True)
    np.savez(
        out / RESULTS_FILE,
        cell_ids=s.cell_ids,
        information=p.information,
        information_p=p.information_p,
        information_p_adj=p.information_p_adj,
        stability=p.stability,
        stability_p=p.stability_p,
        stability_p_adj=p.stability_p_adj,
        field_ratio=p.field_ratio,
        field_p=p.field_p,
        field_p_adj=p.field_p_adj,
        information_bias_corrected=p.information_bias_corrected,
        stability_bias_corrected=p.stability_bias_corrected,
        field_bias_corrected=p.field_bias_corrected,
        # float64, as the app writes it (NaN marks a run written before it was reported)
        n_events_used=p.n_events_used.astype(np.float64),
        is_place=p.is_place,
        n_fields=p.n_fields,
        rate_maps=p.rate_maps,
        rate_maps_a=p.rate_maps_a,
        rate_maps_b=p.rate_maps_b,
        occupancy_s=p.occupancy_s,
        fields=p.fields,
        grid=np.array([p.grid_nx, p.grid_ny], dtype=np.int32),
        bin_cm=np.array([p.bin_cm]),
    )
    now = now_iso()
    resolved = run.params
    id_space = next((r.id_space for r in (s.links.get("traces"),) if r), None)
    links = [
        {"role": role, "run": r.run, "stream": r.target.stream, "sessions": list(r.target.sessions)}
        for role, r in s.links.items()
    ]
    doc = {
        "format": "calab-run",
        "version": FILE_VERSION,
        "run": {
            "id": run_id,
            "app": "cabana",
            "app_version": "python",
            "engine_version": run.record["core_version"],
            "git_commit": None,
            "project": project.data["project"]["id"],
            "plan": None,
            "status": "finished",
            "stopped": None,
            "created": now,
            "updated": now,
        },
        "inputs": [],
        "links": links,
        "config": {
            "schema": "cabana-params",
            "params_version": 1,
            "requested": resolved,
            "sources": {},
            "ignored": [],
            "resolved": resolved,
            "fingerprint": hashlib.sha256(
                json.dumps(resolved, sort_keys=True).encode()
            ).hexdigest()[:16],
        },
        "derived": {},
        "frame": None,
        "stages": [],
        "results": [
            {
                "scope": "session",
                "stream": None,
                "sessions": [s.session],
                "status": "written",
                "artifact": RESULTS_ARTIFACT,
                "path": f"{_safe(s.session)}/{RESULTS_FILE}",
                "id_space": id_space,
                "cells": int(len(s.cell_ids)),
                "created": now,
            }
        ],
        "record": {"analysis": "place", **run.record},
    }
    write_run_file(folder / "calab-run.json", doc)
    run.folder = folder
    return folder


def _label_text(v: Any) -> str | None:
    """A label value as the app reads it as text (``String(v)``): a whole number has no
    decimal point, null stays ``None``."""
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _to_neural(session: SessionData, full: dict[str, Any], times: Any, clock: str) -> F64:
    """Times on clock ``clock`` of the session's behaviour on the neural clock: unchanged on the
    neural clock, else through :func:`clock_params` (``clockFor`` of the app)."""
    t = _f64(times)
    b = session.behavior
    if b.is_neural_clock(clock) or t.size == 0:
        return t
    return camera_to_neural(t, {"preprocess": {"clock": clock_params(full, b, clock)}})


def _find_set(sets: list[dict[str, Any]], name: str, what: str) -> dict[str, Any]:
    found = next((x for x in sets if x["name"] == name), None)
    if found is None:
        raise ValueError(f'The behaviour has no {what} "{name}".')
    return found


def _label_rows(
    session: SessionData, full: dict[str, Any], column: str
) -> tuple[F64, list[str | None]]:
    """The rows of a per-frame label column that have a time: their neural-clock times and values
    as text (``None`` = unlabelled). A row's time is the time of its camera frame, from the
    artifact's camera frame times, else from the position's frame numbers; rows whose frame has no
    time are left out."""
    b = session.behavior
    labels = b.frame_labels
    if labels is None:
        raise ValueError("The behaviour has no per-frame labels.")
    col = next((c for c in labels["columns"] if c["name"] == column), None)
    if col is None:
        raise ValueError(f'The behaviour has no label column "{column}".')
    if b.camera_frames is not None and b.camera_t_s is not None:
        frames, t, clock = b.camera_frames, b.camera_t_s, b.doc["camera"]["clock"]
    elif b.position is not None and b.position.frames is not None:
        frames, t, clock = b.position.frames, b.position.t_s, b.position.clock
    else:
        raise ValueError("The per-frame labels cannot be placed in time: no camera frame times.")
    at = {int(f): float(x) for f, x in zip(frames, t, strict=True)}
    camera_t = np.array([at.get(int(f), np.nan) for f in labels["frames"]], dtype=np.float64)
    keep = np.isfinite(camera_t)
    times = _to_neural(session, full, camera_t[keep], clock)
    values = [_label_text(v) for v, k in zip(col["values"], keep, strict=True) if k]
    return times, values


def _duration_s(session: SessionData) -> float:
    t = session.frame_times_s
    return float(t[-1] - t[0])


def _short_session_warning(session: SessionData, full: dict[str, Any]) -> list[str]:
    dur, limit = _duration_s(session), float(full["inference"]["short_session_s"])
    if dur >= limit:
        return []
    return [
        f"The session is {dur:.0f} s, shorter than {limit:.0f} s: in short sessions the shift test "
        "calls slightly more untuned cells significant than the significance level "
        "(see tools/cabana-eval/results/2026-12-01-shift-null-bursts.md)."
    ]


def _json_float(x: float | None) -> float | None:
    return None if x is None or not np.isfinite(x) else float(x)


@dataclass
class AurocSessionRun:
    """One auROC run of a session: the resolved parameters, the results and the run record."""

    session: SessionData
    #: The full parameters the run used (defaults filled in).
    params: dict[str, Any]
    auroc: AurocResult
    #: What the run record keeps: seed, ids, hashes, per-comparison counts, the states, warnings.
    record: dict[str, Any]


def analyze_auroc_session(
    session: SessionData,
    params: dict[str, Any] | None,
    states: dict[str, Any],
    *,
    analysis: int = AUROC_ANALYSIS_ID,
) -> AurocSessionRun:
    """Run the auROC analysis of ``session`` for the states ``states`` names, as the app does.

    ``states`` is the spec the app records (``record["states"]``): ``{"source": "epochs",
    "set": <epoch set>, "values": [<bout label>, ...]}`` or ``{"source": "labels", "column":
    <label column>, "values": [<value as text>, ...]}``. State ``i`` is named ``values[i]``: the
    bouts of the set with that label, or the frames whose label column has that value as text
    (null is unlabelled). Times go to the neural clock by :func:`clock_params`. The speed of the
    speed bands and of the confound is the preprocessed position's (absent without a position).
    """
    full = resolve_params(params)
    names = [str(v) for v in states["values"]]
    if len(names) < 2:
        raise ValueError("Choose at least two states.")
    ft = session.frame_times_s
    if states["source"] == "epochs":
        es = _find_set(session.behavior.epochs, states["set"], "epoch set")
        t0 = _to_neural(session, full, [x["start_s"] for x in es["bouts"]], es["clock"])
        t1 = _to_neural(session, full, [x["stop_s"] for x in es["bouts"]], es["clock"])
        bouts = [
            (names.index(x["label"]), float(a), float(z))
            for x, a, z in zip(es["bouts"], t0, t1, strict=True)
            if x["label"] in names
        ]
        st = states_from_bouts(ft, names, bouts, False, full)
    elif states["source"] == "labels":
        sample_t, text = _label_rows(session, full, states["column"])
        idx = [-1 if v is None or v not in names else names.index(v) for v in text]
        st = states_from_labels(ft, names, sample_t, np.array(idx, dtype=np.int32), False, full)
    else:
        raise ValueError(f'Unknown states source "{states["source"]}".')
    speed = None
    try:
        speed = _preprocess_position(session, full).speed_cm_s
    except ValueError:
        # No speed (no position, or one the settings cannot preprocess): the speed bands cannot
        # run and no confound is reported.
        if full["auroc"]["speed_strata"] or full["auroc"]["null"] == "speed_matched":
            raise
    res = auroc(session.activity, session.fs_hz, st, speed, full, analysis)
    warnings = []
    if session.activity_source != "cadecon":
        warnings.append(TRACE_AUROC_WARNING)
    for c in res.comparisons:
        if c.speed_confound_warn:
            ks = c.speed_ks if c.speed_ks is not None else float("nan")
            warnings.append(
                f"{c.name}: the two groups' speeds differ (KS distance {ks:.2f}); a cell that "
                "follows speed can look selective. Compare within speed bands; the speed-matched null is the other control."
            )
    warnings += _short_session_warning(session, full)
    act = session.activity
    record = {
        "analysis": "auroc",
        "seed": full["null"]["seed"],
        "rng_version": _cabana.rng_version(),
        "core_version": _cabana.cabana_version(),
        "analysis_id": analysis,
        "plan_hash": str(res.comparisons[0].plan_hash) if res.comparisons else "0",
        "min_shift_s": res.min_shift_s,
        "min_shift_note": res.min_shift_note,
        "speed_match": res.speed_match,
        "bout_shuffle": res.bout_shuffle,
        "comparisons": [
            {
                "name": c.name,
                "plan_hash": str(c.plan_hash),
                "n_pos": c.n_pos,
                "n_neg": c.n_neg,
                "defined": c.defined,
                "speed_ks": _json_float(c.speed_ks),
                "speed_confound_warn": c.speed_confound_warn,
                "speed_unmatched": c.speed_unmatched,
                "mean_corrected_magnitude": (
                    float(np.nanmean(c.corrected_magnitude))
                    if np.isfinite(c.corrected_magnitude).any()
                    else None
                ),
            }
            for c in res.comparisons
        ],
        "n_shuffles": full["null"]["n_shuffles"],
        "activity_source": session.activity_source,
        "cells": int(act.shape[0]),
        "frames": int(act.shape[1]),
        "states": states,
        "warnings": warnings,
    }
    return AurocSessionRun(session, full, res, record)


@dataclass
class PethSessionRun:
    """One PETH run of a session: the resolved parameters, the results and the run record."""

    session: SessionData
    #: The full parameters the run used (defaults filled in).
    params: dict[str, Any]
    peth: PethResult
    #: What the run record keeps: seed, ids, hashes, counts, the events, warnings.
    record: dict[str, Any]


def _event_times(session: SessionData, full: dict[str, Any], events: dict[str, Any]) -> F64:
    """The event times (neural clock, s) of the spec ``events`` (see :func:`analyze_peth_session`)."""
    source, name, value = events["source"], events["set"], events.get("value")
    b = session.behavior
    if source == "markers":
        ms = _find_set(b.markers, name, "marker set")
        ev = [e for e in ms["events"] if value is None or e["label"] == value]
        return _to_neural(session, full, [e["time_s"] for e in ev], ms["clock"])
    min_epoch, min_gap = float(full["peth"]["min_epoch_s"]), float(full["peth"]["min_gap_s"])
    edge = "offset" if source.endswith("offsets") else "onset"
    if source in ("epoch_onsets", "epoch_offsets"):
        es = _find_set(b.epochs, name, "epoch set")
        bouts = [x for x in es["bouts"] if value is None or x["label"] == value]
        starts = _to_neural(session, full, [x["start_s"] for x in bouts], es["clock"])
        stops = _to_neural(session, full, [x["stop_s"] for x in bouts], es["clock"])
        return epoch_events(starts, stops, edge, min_epoch, min_gap)[0]
    if source in ("label_onsets", "label_offsets"):
        if value is None:
            raise ValueError("Choose the label value whose runs give the events.")
        sample_t, text = _label_rows(session, full, name)
        idx = [-1 if v is None else (0 if v == value else 1) for v in text]
        st = states_from_labels(
            session.frame_times_s,
            [value, "other"],
            sample_t,
            np.array(idx, dtype=np.int32),
            False,
            full,
        )
        return label_events(st.member[0], session.frame_times_s, edge, min_epoch, min_gap)[0]
    raise ValueError(f'Unknown event source "{source}".')


def analyze_peth_session(
    session: SessionData,
    params: dict[str, Any] | None,
    events: dict[str, Any],
    *,
    analysis: int = PETH_ANALYSIS_ID,
) -> PethSessionRun:
    """Run the PETH analysis of ``session`` for the event set ``events`` names, as the app does.

    ``events`` is the spec the app records (``record["events"]``): ``{"source": "markers" |
    "epoch_onsets" | "epoch_offsets" | "label_onsets" | "label_offsets", "set": <marker set, epoch
    set or label column>, "value": <marker label, bout label or label value as text; ``None`` =
    all (a label source needs one)>}``. Times go to the neural clock by :func:`clock_params`;
    epoch events drop epochs shorter than ``peth.min_epoch_s``; label events are the run edges
    of the frames whose label is ``value`` (held for at most ``auroc.label_max_gap_s``).
    """
    full = resolve_params(params)
    times = _event_times(session, full, events)
    res = peth(session.activity, session.frame_times_s, times, full, analysis)
    warnings = [] if session.activity_source == "cadecon" else [TRACE_PETH_WARNING]
    if np.isfinite(res.period_s):
        warnings.append(
            f"The events are strictly periodic (every {res.period_s:.2f} s): shifts near "
            "multiples of the period realign events with responses, so the corrected call "
            "loses power."
        )
    if res.baseline_gap_s > 0:
        warnings.append(
            f"The baseline window ends {res.baseline_gap_s:.1f} s before the response window "
            "starts. The gap keeps anticipatory activity out of the baseline, but a drift faster "
            "than about 10 s can then look like a response (false positives up to 0.16 in "
            "tools/cabana-eval/results/2026-12-01-peth.md); a baseline that ends at onset avoids this."
        )
    end = float(full["peth"]["baseline_end_s"])
    if end > -1:
        warnings.append(
            f"The baseline window ends at {end:.1f} s, within 1 s of the time marker: "
            "activity that rises before the marker falls in the baseline, so the response can "
            "look suppressed. A gap (default −4 to −1 s) avoids this but lets slow "
            "drift between baseline and response pass into the difference."
        )
    warnings += _short_session_warning(session, full)
    mi = res.modulation_index
    act = session.activity
    record = {
        "analysis": "peth",
        "seed": full["null"]["seed"],
        "rng_version": _cabana.rng_version(),
        "core_version": _cabana.cabana_version(),
        "analysis_id": analysis,
        "plan_hash": str(res.plan_hash),
        "min_shift_s": res.min_shift_s,
        "min_shift_note": res.min_shift_note,
        "n_shuffles": full["null"]["n_shuffles"],
        "activity_source": session.activity_source,
        "cells": int(act.shape[0]),
        "frames": int(act.shape[1]),
        "events": events,
        "median_modulation_index": float(np.nanmedian(mi)) if np.isfinite(mi).any() else None,
        "warnings": warnings,
    }
    return PethSessionRun(session, full, res, record)
