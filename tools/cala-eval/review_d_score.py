"""History review candidates scored against a sim's ground truth, two arms paired per seed.

    python review_d_score.py RUN_DIR... [--arms fixed,scaled] [--radius 8]

Each ``RUN_DIR`` is a ``qc_eval sim`` run (``gt.tsv``, ``cells.tsv``, ``footprints.bin``) with
``hr_<arm>_candidates.tsv`` from ``examples/history_review`` for each arm. A candidate within
``--radius`` px of:

* a detectable GT unit that no library cell matched is a ``find``;
* a library cell's centroid or a matched GT unit is a ``dup``;
* an undetectable GT unit only is ``faint``;
* none of these is ``false``.

Prints the counts per run and arm, and the paired difference (second arm minus first) with a
95 % t interval (``results/2026-11-28-review-follows-d.md``).
"""

import argparse
import struct
from pathlib import Path

import numpy as np

T95 = {2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365, 9: 2.306, 10: 2.262}
KINDS = ("find", "dup", "faint", "false")


def tsv(p: Path) -> list[dict[str, str]]:
    lines = p.read_text().splitlines()
    head = lines[0].split("\t")
    return [dict(zip(head, ln.split("\t"), strict=False)) for ln in lines[1:]]


def centroids(p: Path) -> np.ndarray:
    """Weighted centroids (y, x) of a CALAFP01 library (unfiltered values)."""
    with p.open("rb") as fh:
        fh.read(8)
        _, w, n = struct.unpack("<III", fh.read(12))
        out = []
        for _ in range(n):
            _, k = struct.unpack("<II", fh.read(8))
            pix = np.frombuffer(fh.read(4 * k), "<u4")
            a = np.frombuffer(fh.read(4 * k), "<f4").astype(float)
            fh.seek(4 * k, 1)
            out.append((a @ (pix // w) / a.sum(), a @ (pix % w) / a.sum()))
    return np.array(out).reshape(-1, 2)


def near(pts: np.ndarray, q: tuple[float, float], r: float) -> bool:
    return bool(len(pts)) and bool((np.hypot(pts[:, 0] - q[0], pts[:, 1] - q[1]) <= r).any())


def score(run: Path, arm: str, r: float) -> dict[str, int]:
    gt = tsv(run / "gt.tsv")
    cells = tsv(run / "cells.tsv")
    last = max(int(c["frame"]) for c in cells)
    matched = {
        int(c["gt"])
        for c in cells
        if int(c["frame"]) == last and c["tp"] == "1" and int(c["gt"]) >= 0
    }
    pos = {int(g["gt"]): (float(g["cy"]), float(g["cx"])) for g in gt}
    det = {int(g["gt"]) for g in gt if g["detectable"] == "1"}
    missed = np.array([pos[g] for g in det - matched]).reshape(-1, 2)
    found = np.array([pos[g] for g in matched]).reshape(-1, 2)
    faint = np.array([pos[g] for g in set(pos) - det]).reshape(-1, 2)
    lib = centroids(run / "footprints.bin")
    out = dict.fromkeys(KINDS, 0)
    for c in tsv(run / f"hr_{arm}_candidates.tsv"):
        q = (float(c["y"]), float(c["x"]))
        if near(missed, q, r):
            out["find"] += 1
        elif near(lib, q, r) or near(found, q, r):
            out["dup"] += 1
        elif near(faint, q, r):
            out["faint"] += 1
        else:
            out["false"] += 1
    out["missed"] = len(missed)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("runs", nargs="+", type=Path)
    ap.add_argument("--arms", default="fixed,scaled")
    ap.add_argument("--radius", type=float, default=8.0)
    a = ap.parse_args()
    arms = a.arms.split(",")
    rows = {arm: [] for arm in arms}
    print("run\tarm\tmissed\t" + "\t".join(KINDS))
    for run in a.runs:
        for arm in arms:
            s = score(run, arm, a.radius)
            rows[arm].append(s)
            print(f"{run.name}\t{arm}\t{s['missed']}\t" + "\t".join(str(s[k]) for k in KINDS))
    n = len(a.runs)
    print(f"\nΔ = {arms[1]} − {arms[0]}, mean ± 95 % t-CI (n = {n})")
    for k in KINDS:
        d = np.array([rows[arms[1]][i][k] - rows[arms[0]][i][k] for i in range(n)], float)
        half = T95.get(n, 1.96) * d.std(ddof=1) / np.sqrt(n) if n > 1 else float("nan")
        print(f"{k}\t{d.mean():+.2f} ± {half:.2f}\t({', '.join(f'{v:+.0f}' for v in d)})")


if __name__ == "__main__":
    main()
