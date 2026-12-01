"""App runs with the history review off and on, scored against a sim's ground truth, paired per seed.

    python review_app_score.py RUN_DIR SIM_ROOT [--seeds 5-9] [--prefix static] [--radius 5] [--on on]

``RUN_DIR`` holds ``s<seed>_off-final.json`` and ``s<seed>_on-final.json``, the final libraries
``apps/cala/scripts/memory-measure.mjs --single --lookback`` writes (``?review=0`` for ``off``).
``SIM_ROOT/<prefix>_s<seed>/`` holds the sim's ground truth: ``truth.npz`` (MiniMe sessions; its
``cat_late`` cells, which start firing late, also get ``late_tp`` and ``late_recall``) or ``oracle.bin``
(``CALAORC1``: each unit's footprint and whether it is detectable).

Each library cell's weighted centroid is matched one to one, nearest first, to a GT unit within
``--radius`` px (0.5 d at d = 10). A cell matched to a detectable unit is ``tp``, to an undetectable
one ``faint``; an unmatched cell within ``--radius`` of a unit another cell took is ``dup``; any other
is ``false``. ``recall`` is ``tp`` over the detectable units. A GT whose centres sit more than 1 px off the
off run's cells (median, a sim generated with a motion margin) is moved onto them first. Prints the counts per run and the paired
difference on − off with a 95 % t interval (``results/2026-12-01-history-review-quality.md``).

``--on`` names the review-on arm (default ``on``). Where its run left ``s<seed>_<on>-reviewed.json``
(the candidates passed to the slow loop, ``?debug``'s ``__cala.reviewed``), each candidate is also
classified: within ``--radius`` of a detectable GT unit (``real``; ``new`` when the ``off`` run's
library has no cell on that unit), of an undetectable one only (``faint``), or neither (``false``);
and ``kept`` when the on run's final library has a cell within ``--radius``.
"""

from __future__ import annotations

import argparse
import itertools
import json
import struct
from pathlib import Path

import numpy as np

T95 = {
    2: 12.706,
    3: 4.303,
    4: 3.182,
    5: 2.776,
    6: 2.571,
    7: 2.447,
    8: 2.365,
    9: 2.306,
    10: 2.262,
}
KEYS = ("cells", "tp", "faint", "dup", "false", "recall")
#: With a truth that marks cells starting late (``truth.npz`` ``cat_late``): those matched, and their recall.
LATE_KEYS = ("late_tp", "late_recall")


def oracle_units(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Centres (y, x) and the detectable flag of every unit of a ``CALAORC1`` file. The centre is the
    weighted centroid of the unit's full footprint (as ``demix_metrics.centroid_patch``): the stored
    centre is not in frame pixels in every sim."""
    b = path.read_bytes()
    assert b[:8] == b"CALAORC1", f"{path}: not a CALAORC1 file"
    _h, _w, n, _t = struct.unpack("<4I", b[8:24])
    o = 24
    cen, det = [], []
    for _ in range(n):
        o += 4
        det.append(b[o] != 0)
        o += 4 + 8
        for k in range(2):
            y0, x0, ph, pw = struct.unpack("<4I", b[o : o + 16])
            o += 16
            if k == 0:
                v = np.frombuffer(b, "<f4", ph * pw, o).reshape(ph, pw)
                v = np.maximum(v, 0).astype(float)
                s = v.sum()
                yy, xx = np.mgrid[0:ph, 0:pw]
                c = (
                    (y0 + (v * yy).sum() / s, x0 + (v * xx).sum() / s)
                    if s > 0
                    else (np.nan, np.nan)
                )
                cen.append(c)
            o += 4 * ph * pw
    return np.array(cen, float), np.array(det, bool)


def truth_units(sim: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray | None]:
    """A sim's GT centres (y, x), detectable flags and late flags (None without them): ``truth.npz``
    (MiniMe sessions: ``centroids``, ``cat_detectable``, ``cat_late``), else ``oracle.bin``."""
    t = sim / "truth.npz"
    if t.exists():
        z = np.load(t)
        return (
            z["centroids"].astype(float),
            z["cat_detectable"].astype(bool),
            z["cat_late"].astype(bool),
        )
    gt, det = oracle_units(sim / "oracle.bin")
    return gt, det, None


def median_offset(cells: np.ndarray, gt: np.ndarray, r: float) -> tuple[float, float]:
    """Median (dy, dx) from each cell to its nearest GT unit within 2 r: a check that the frames line up."""
    d = np.hypot(cells[:, None, 0] - gt[None, :, 0], cells[:, None, 1] - gt[None, :, 1])
    d[~np.isfinite(d)] = np.inf
    j = d.argmin(1)
    m = d[np.arange(len(cells)), j] <= 2 * r
    if m.sum() < 10:
        return (float("nan"), float("nan"))
    dy, dx = np.median(cells[m] - gt[j[m]], axis=0)
    return float(dy), float(dx)


def library_centroids(path: Path) -> np.ndarray:
    """Weighted centroids (y, x) of the cells of a ``-final.json`` library dump."""
    d = json.loads(path.read_text())
    w = d["width"]
    pix = np.asarray(d["pixels"], np.int64)
    val = np.asarray(d["values"], float)
    starts = d["starts"]
    out = []
    for a, b in itertools.pairwise(starts):
        p, v = pix[a:b], np.maximum(val[a:b], 0)
        s = v.sum()
        out.append((v @ (p // w) / s, v @ (p % w) / s) if s > 0 else (np.nan, np.nan))
    return np.array(out, float).reshape(-1, 2)


def score(
    cells: np.ndarray,
    gt: np.ndarray,
    det: np.ndarray,
    r: float,
    late: np.ndarray | None = None,
) -> dict[str, float]:
    d = np.hypot(cells[:, None, 0] - gt[None, :, 0], cells[:, None, 1] - gt[None, :, 1])
    d[~np.isfinite(d)] = np.inf
    ci, ui = np.nonzero(d <= r)
    order = np.argsort(d[ci, ui])
    cell_unit = np.full(len(cells), -1)
    taken = np.zeros(len(gt), bool)
    for k in order:
        c, u = ci[k], ui[k]
        if cell_unit[c] < 0 and not taken[u]:
            cell_unit[c] = u
            taken[u] = True
    matched = cell_unit >= 0
    tp = int((matched & det[np.maximum(cell_unit, 0)]).sum())
    faint = int(matched.sum()) - tp
    near_taken = (
        (d <= r)[:, taken].any(axis=1) if taken.any() else np.zeros(len(cells), bool)
    )
    dup = int((~matched & near_taken).sum())
    out = {
        "cells": len(cells),
        "tp": tp,
        "faint": faint,
        "dup": dup,
        "false": len(cells) - tp - faint - dup,
        "recall": tp / max(1, int(det.sum())),
    }
    if late is not None:
        want = late & det
        late_tp = int(taken[want].sum())
        out |= {"late_tp": late_tp, "late_recall": late_tp / max(1, int(want.sum()))}
    return out


def candidate_rows(
    cands: list[dict],
    gt: np.ndarray,
    det: np.ndarray,
    on: np.ndarray,
    off: np.ndarray,
    r: float,
) -> list[dict]:
    """Each candidate's class against the GT, whether it is new to the off run and kept in the on run."""
    rows = []
    for c in cands:
        q = np.array([c["y"], c["x"]])
        d = np.hypot(*(gt - q).T)
        near = d <= r
        if (near & det).any():
            u = gt[np.argmin(np.where(det, d, np.inf))]
            kind = "real"
            new = not (len(off) and (np.hypot(*(off - u).T) <= r).any())
        else:
            kind, new = ("faint" if near.any() else "false"), False
        kept = bool(len(on)) and bool((np.hypot(*(on - q).T) <= r).any())
        rows.append({**c, "kind": kind, "new": new, "kept": kept})
    return rows


def seeds(spec: str) -> list[int]:
    """``5-9``, ``11,21-24``: the seeds, in order."""
    out = []
    for part in spec.split(","):
        a, _, b = part.partition("-")
        out.extend(range(int(a), int(b or a) + 1))
    return out


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("runs", type=Path)
    ap.add_argument("sims", type=Path)
    ap.add_argument("--seeds", default="5-9")
    ap.add_argument("--prefix", default="static")
    ap.add_argument("--radius", type=float, default=5.0)
    ap.add_argument("--on", default="on")
    a = ap.parse_args()

    first = truth_units(a.sims / f"{a.prefix}_s{seeds(a.seeds)[0]}")
    keys = KEYS + (LATE_KEYS if first[2] is not None else ())
    print("seed\tarm\t" + "\t".join(keys) + "\toffset")
    deltas: dict[str, list[float]] = {k: [] for k in keys}
    cand_rows: list[dict] = []
    for s in seeds(a.seeds):
        gt, det, late = truth_units(a.sims / f"{a.prefix}_s{s}")
        # A sim whose truth is in another frame (a motion margin): move it onto the off run's cells.
        off_lib = a.runs / f"s{s}_off-final.json"
        if off_lib.exists():
            shift = np.array(median_offset(library_centroids(off_lib), gt, a.radius))
            if np.all(np.isfinite(shift)) and np.hypot(*shift) > 1.0:
                gt = gt + shift
                print(f"# seed {s}: GT moved by {shift[0]:+.2f}, {shift[1]:+.2f} px")
        res = {}
        libs = {}
        for arm in ("off", a.on):
            f = a.runs / f"s{s}_{arm}-final.json"
            if not f.exists():
                break
            libs[arm] = library_centroids(f)
            res[arm] = score(libs[arm], gt, det, a.radius, late)
            row = res[arm]
            dy, dx = median_offset(libs[arm], gt, a.radius)
            print(
                f"{s}\t{arm}\t"
                + "\t".join(
                    f"{row[k]:.3f}" if k.endswith("recall") else str(row[k])
                    for k in keys
                )
                + f"\t{dy:.2f},{dx:.2f}"
            )
        if len(res) == 2:
            for k in keys:
                deltas[k].append(res[a.on][k] - res["off"][k])
            rf = a.runs / f"s{s}_{a.on}-reviewed.json"
            if rf.exists():
                cand_rows.extend(
                    {"seed": s, **row}
                    for row in candidate_rows(
                        json.loads(rf.read_text()),
                        gt,
                        det,
                        libs[a.on],
                        libs["off"],
                        a.radius,
                    )
                )
    if cand_rows:
        print("\ncandidates (seed source y x gain_z events_z kind new kept)")
        for c in cand_rows:
            print(
                f"{c['seed']}\t{c['source']}\t{c['y']:.1f}\t{c['x']:.1f}\t{c['gainZ']:.1f}\t{c['eventsZ']:.1f}"
                f"\t{c['kind']}\t{int(c['new'])}\t{int(c['kept'])}"
            )
        tally = {
            k: sum(c["kind"] == k for c in cand_rows)
            for k in ("real", "faint", "false")
        }
        print(
            f"total {len(cand_rows)}: real {tally['real']} (new {sum(c['new'] for c in cand_rows)}, "
            f"new and kept {sum(c['new'] and c['kept'] for c in cand_rows)}), faint {tally['faint']}, "
            f"false {tally['false']} (kept {sum(c['kind'] == 'false' and c['kept'] for c in cand_rows)})"
        )
    n = len(deltas["cells"])
    if n < 2:
        return
    print(f"\npaired {a.on} − off over {n} seeds (mean ± 95 % t-CI)")
    for k in keys:
        x = np.array(deltas[k])
        ci = T95[n] * x.std(ddof=1) / np.sqrt(n)
        fmt = ".4f" if k.endswith("recall") else ".1f"
        print(
            f"{k}\t{x.mean():+{fmt}} ± {ci:{fmt}}\t"
            + " ".join(f"{v:+{fmt}}" for v in x)
        )


if __name__ == "__main__":
    main()
