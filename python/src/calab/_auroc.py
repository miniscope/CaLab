"""auROC of behaviour states through the Rust core (``crates/cabana`` ``auroc``).

Re-exported by :mod:`calab.cabana`. The same activity, states, parameters and seed give the same
auROC values, plans and p-values (bit for bit) here, in the browser and in native Rust. No
algorithm is written in Python: states are built from bouts or labels in Rust (camera times go
through the session's clock there), and the analysis runs there.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ._ext import _cabana

#: The analysis id that keys the auROC null plans; the browser app keys its runs with the same id.
AUROC_ANALYSIS_ID: int = _cabana.auroc_analysis_id()

F64 = NDArray[np.float64]


def _f64(a: Any) -> F64:
    return np.ascontiguousarray(a, dtype=np.float64).ravel()


@dataclass
class States:
    """Which behaviour states hold at each neural frame."""

    #: Names, one per state.
    names: list[str]
    #: (states, frames): 1 where the state holds.
    member: NDArray[np.uint8]
    #: Per frame: 1 where the frame is scored; an unscored frame is in no comparison.
    scored: NDArray[np.uint8]


def _states(native: Any, names: Sequence[str], n_frames: int) -> States:
    member = np.asarray(native.member, dtype=np.uint8).reshape(native.n_states, n_frames)
    return States(
        names=list(names), member=member, scored=np.asarray(native.scored, dtype=np.uint8)
    )


def states_from_bouts(
    frame_t: Any,
    names: Sequence[str],
    bouts: Sequence[tuple[int, float, float]],
    camera: bool = False,
    params: dict[str, Any] | None = None,
) -> States:
    """States from bouts ``(state index, start_s, stop_s)``: a frame is in a bout when
    ``start_s <= t < stop_s``. Times are on the camera clock when ``camera`` (converted with
    ``params["preprocess"]["clock"]``), else on the neural clock; ``frame_t`` are the neural
    frame times (s). Every frame is scored."""
    b = list(bouts)
    t = _f64(frame_t)
    native = _cabana.states_from_bouts(
        t,
        len(names),
        np.array([s for s, _, _ in b], dtype=np.uint32),
        np.array([a for _, a, _ in b], dtype=np.float64),
        np.array([z for _, _, z in b], dtype=np.float64),
        bool(camera),
        json.dumps(params or {}),
    )
    return _states(native, names, t.size)


def states_from_labels(
    frame_t: Any,
    names: Sequence[str],
    sample_t: Any,
    labels: Any,
    camera: bool = False,
    params: dict[str, Any] | None = None,
) -> States:
    """States from one label per sample (an index into ``names``, ``-1`` = unlabelled). Each
    frame takes the last sample at or before it, for at most ``auroc.label_max_gap_s``; later
    and unlabelled frames are unscored. Sample times are on the camera clock when ``camera``."""
    t = _f64(frame_t)
    native = _cabana.states_from_labels(
        t,
        len(names),
        _f64(sample_t),
        np.ascontiguousarray(labels, dtype=np.int32).ravel(),
        bool(camera),
        json.dumps(params or {}),
    )
    return _states(native, names, t.size)


@dataclass
class AurocComparison:
    """One comparison's results: one entry per cell, in the row order of the activity."""

    #: ``"<state> vs rest"`` or ``"<a> vs <b>"``.
    name: str
    #: auROC in [0, 1]: 0.5 is chance, above 0.5 is higher activity in the (first) state.
    auroc: F64
    p: F64
    p_adj: F64
    #: 1 higher in the state, -1 lower, 0 not significant after correction.
    selective: NDArray[np.int8]
    #: Share of the compared pairs whose two values are equal (``NaN`` for a cell with a
    #: non-finite sample). Ties count one half and pull the auROC toward 0.5; information only.
    tied_pairs: F64
    #: Mean and sample SD of the finite null auROCs.
    null_mean: F64
    null_sd: F64
    #: ``(|auroc - null_mean| - sqrt(2/pi) * null_sd) / (1 - tied_pairs)``: the selectivity size to
    #: compare between groups whose event rates or bout counts differ, which ``|auroc - 0.5|``
    #: cannot. On fluorescence traces lower activity still lowers it (signal-to-noise).
    corrected_magnitude: F64
    #: Hash of the comparison's null plan (what a run record keeps).
    plan_hash: int
    #: Samples in each group, pairs compared, shuffles and whether the comparison is defined.
    n_pos: int
    n_neg: int
    n_pairs: int
    #: Samples of the two groups left out on the comparison's behavior: time bins partly in it
    #: and, with ``params["auroc"]["guard_s"]``, samples near its starts and ends.
    n_left_out: int
    defined: bool
    n_shuffles: int
    #: Kolmogorov-Smirnov distance in [0, 1] between the speeds of the two groups (``None``
    #: without a speed, or when a group has no known speed): how much the states differ in speed.
    speed_ks: float | None
    #: Whether ``speed_ks`` exceeds ``params["auroc"]["speed_confound_ks"]``: a cell that
    #: follows speed can then look state-selective; set ``params["auroc"]["speed_strata"]``.
    speed_confound_warn: bool
    #: True when the speed-matched null could not match a group's speed: the comparison is not
    #: tested (``defined`` is False and every value ``NaN``).
    speed_unmatched: bool


@dataclass
class AurocResult:
    """The auROC results of one session."""

    #: Frames per sample: 1, or the frames of a time bin.
    frames_per_bin: int
    n_samples: int
    #: Scored bins partly in a behavior; each is left out of that behavior's comparisons only.
    n_mixed_dropped: int
    #: Smallest shift of the null plans, samples.
    min_shift_samples: int
    #: The shift in seconds and the reason it was chosen.
    min_shift_s: float
    min_shift_note: str
    #: What the speed-matched null kept (``acceptance_rate``, ``n_candidates``, ``n_distinct``,
    #: ``balance_max``, ``balance_mean``, ``matched``, ``unmatched``); ``None`` under the circular shift.
    speed_match: dict[str, Any] | None
    #: What the bout shuffle did (``n_moved``, ``n_fixed``, ``gap_samples``, ``n_overlapped``);
    #: ``None`` under the shift nulls.
    bout_shuffle: dict[str, Any] | None
    #: In the order ``auroc.each_vs_rest`` then ``auroc.pairs`` ask for them.
    comparisons: list[AurocComparison]


def auroc(
    activity: Any,
    fs_hz: float,
    states: States,
    speed: Any = None,
    params: dict[str, Any] | None = None,
    analysis: int = AUROC_ANALYSIS_ID,
) -> AurocResult:
    """The auROC analysis of one session (``crates/cabana`` ``auroc::analyze``).

    ``activity`` is (cells, frames); ``speed`` (cm/s per frame, ``NaN`` where unknown) is
    needed by the speed bands; with it every comparison reports its speed confound. ``params`` is
    a partial ``CabanaParams`` object; its ``auroc`` block says which comparisons to make. A cell with a
    non-finite sample gets ``NaN`` values.
    """
    a = np.atleast_2d(np.asarray(activity))
    r = _cabana.auroc_cells(
        _f64(a),
        a.shape[0],
        float(fs_hz),
        len(states.names),
        np.ascontiguousarray(states.member, dtype=np.uint8).ravel(),
        np.ascontiguousarray(states.scored, dtype=np.uint8).ravel(),
        list(states.names),
        None if speed is None else _f64(speed),
        json.dumps(params or {}),
        int(analysis),
    )
    comparisons = []
    for j in range(r.n_comparisons):
        info = json.loads(r.info_json(j))
        comparisons.append(
            AurocComparison(
                name=r.name(j),
                auroc=r.auroc(j),
                p=r.p(j),
                p_adj=r.p_adj(j),
                selective=r.selective(j),
                tied_pairs=r.tied_pairs(j),
                null_mean=r.null_mean(j),
                null_sd=r.null_sd(j),
                corrected_magnitude=r.corrected_magnitude(j),
                plan_hash=r.plan_hash(j),
                n_pos=info["n_pos"],
                n_neg=info["n_neg"],
                n_pairs=info["n_pairs"],
                n_left_out=info["n_left_out"],
                defined=info["defined"],
                n_shuffles=info["n_shuffles"],
                speed_ks=info["speed_ks"],
                speed_confound_warn=info["speed_confound_warn"],
                speed_unmatched=info.get("speed_unmatched", False),
            )
        )
    return AurocResult(
        frames_per_bin=r.frames_per_bin,
        n_samples=r.n_samples,
        n_mixed_dropped=r.n_mixed_dropped,
        min_shift_samples=r.min_shift_samples,
        min_shift_s=r.min_shift_s,
        min_shift_note=r.min_shift_note,
        speed_match=json.loads(r.speed_match_json),
        bout_shuffle=json.loads(r.bout_shuffle_json),
        comparisons=comparisons,
    )
