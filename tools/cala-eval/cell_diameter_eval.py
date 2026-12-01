#!/usr/bin/env python
"""Tables of `results/2026-11-28-cell-diameter-default.md` (ring and margin follow d; default diameter 16).

    $MINISIM_PY tools/cala-eval/cell_diameter_eval.py sims --runs RUNS \
        --pair fixed6:d6:size6_static --pair d10:d16:v3_static ...  > sims.md
    $MINISIM_PY tools/cala-eval/cell_diameter_eval.py real --minian MINIAN_OUT --run d10_s1=DIR ... > real.md

`sims`: RUNS holds `run_arms.py` trees (`RUNS/<label>/<arm>_s<seed>`). Each `--pair REF:ARM:SIM[,SIM]` gives per
sim the two arms' means of P8, R8 and cells (`summarize.run_metrics`), the paired Δ = ARM − REF with a 95 % t-CI
over the seeds both have, Discover's visits (the `visit rate:` line), wall time and peak RSS (`run.json`).

`real`: per run the final library's cells, its agreement with Minian (Hungarian on whole-frame footprint Pearson r,
`lookback_settled.agreement`; matches counted at r >= .5 and >= .7; Minian is a reference with missing and wrong
cells, so this is agreement, not recall), and the shift between the run's summed-footprint image and Minian's
(phase correlation, px), which shows whether an arm registered the recording differently.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import demix_metrics as DM  # noqa: E402
import lookback_settled as LS  # noqa: E402
import summarize as SU  # noqa: E402


def visits(run: Path) -> float:
    m = re.search(r"visit rate: .*?: (\d+) visits over", (run / "stdout.log").read_text(errors="replace"))
    return float(m.group(1)) if m else math.nan


def run_row(run: Path) -> dict:
    m = SU.run_metrics(run)
    info = json.loads((run / "run.json").read_text())
    return {"P8": m["P8"], "R8": m["R8"], "cells": m["cells"], "visits": visits(run),
            "wall": info["wall_s"], "rss": info["rss_gb"]}  # fmt: skip


def runs_of(root: Path, label: str, sim: str) -> dict[int, dict]:
    out = {}
    for d in sorted((root / label).glob(f"{sim}_s*")):
        if (d / "run.json").exists() and json.loads((d / "run.json").read_text())["rc"] == 0:
            out[int(d.name.rsplit("_s", 1)[1])] = run_row(d)
    return out


def ci(d: list[float]) -> tuple[float, float]:
    n = len(d)
    if n < 2:
        return (d[0] if d else math.nan), math.nan
    return sum(d) / n, SU.t_crit(n - 1) * statistics.stdev(d) / math.sqrt(n)


def cmd_sims(a) -> None:
    keys = ["P8", "R8", "cells", "visits", "wall", "rss"]
    print("| sim | ref → arm | seeds | P8 ref / arm | ΔP8 | R8 ref / arm | ΔR8 | cells ref / arm | Δcells | visits ref / arm | wall s ref / arm | RSS GB ref / arm |")  # fmt: skip
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for pair in a.pair:
        ref, arm, sims = pair.split(":")
        for sim in sims.split(","):
            R, A = runs_of(a.runs, ref, sim), runs_of(a.runs, arm, sim)
            seeds = sorted(set(R) & set(A))
            if not seeds:
                continue
            mean = {k: (statistics.mean(R[s][k] for s in seeds), statistics.mean(A[s][k] for s in seeds)) for k in keys}
            cell = []
            for k, nd in (("P8", 3), ("R8", 3), ("cells", 1)):
                m, h = ci([A[s][k] - R[s][k] for s in seeds])
                cell.append(f"{mean[k][0]:.{nd}f} / {mean[k][1]:.{nd}f} | {m:+.{nd}f} ± {h:.{nd}f}")
            print(f"| {sim} | {ref} → {arm} | {','.join(map(str, seeds))} | " + " | ".join(cell)
                  + f" | {mean['visits'][0]:.0f} / {mean['visits'][1]:.0f} | {mean['wall'][0]:.0f} / {mean['wall'][1]:.0f}"
                  + f" | {mean['rss'][0]:.2f} / {mean['rss'][1]:.2f} |")  # fmt: skip
    if a.per_seed:
        print("\nPer seed (P8 / R8 / cells):\n")
        for pair in a.pair:
            ref, arm, sims = pair.split(":")
            for sim in sims.split(","):
                for lab in (ref, arm):
                    rows = runs_of(a.runs, lab, sim)
                    s = "; ".join(f"s{k} {v['P8']:.3f}/{v['R8']:.3f}/{v['cells']:.0f}" for k, v in rows.items())
                    print(f"- {sim} {lab}: {s}")


def summed(csr, h, w) -> np.ndarray:
    return np.asarray(csr.sum(0)).ravel().reshape(h, w)


def shift_px(a: np.ndarray, b: np.ndarray) -> tuple[float, float]:
    """Integer shift (dy, dx) that best aligns b onto a (phase correlation)."""
    fa, fb = np.fft.fft2(a - a.mean()), np.fft.fft2(b - b.mean())
    x = fa * np.conj(fb)
    r = np.real(np.fft.ifft2(x / (np.abs(x) + 1e-12)))
    dy, dx = np.unravel_index(np.argmax(r), r.shape)
    h, w = a.shape
    return (dy - h if dy > h // 2 else dy), (dx - w if dx > w // 2 else dx)


def cmd_real(a) -> None:
    runs = dict(r.split("=", 1) for r in a.run)
    mini = None
    print("| run | cells | Minian units | matched r ≥ .5 | matched r ≥ .7 | median r (≥ .5) | summed-footprint shift vs Minian, px |")
    print("| --- | --- | --- | --- | --- | --- | --- |")
    for name, d in runs.items():
        h, w, ids, cells, _ = DM.read_library(Path(d) / "footprints.bin")
        A = LS.to_csr(cells, h * w)
        if mini is None:
            mini = LS.read_minian(a.minian, h * w, w)
        m5, na, nb, r5 = LS.agreement(A, mini, 0.5)
        m7, *_ = LS.agreement(A, mini, 0.7)
        dy, dx = shift_px(summed(mini, h, w), summed(A, h, w))
        print(f"| {name} | {na} | {nb} | {m5} | {m7} | {r5:.3f} | ({dy}, {dx}) |")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sims")
    s.add_argument("--runs", type=Path, required=True)
    s.add_argument("--pair", action="append", required=True, help="REF:ARM:SIM[,SIM]")
    s.add_argument("--per-seed", action="store_true")
    r = sub.add_parser("real")
    r.add_argument("--minian", type=Path, required=True, help="Minian output directory (A.zarr)")
    r.add_argument("--run", action="append", required=True, help="NAME=DIR")
    a = ap.parse_args(argv)
    {"sims": cmd_sims, "real": cmd_real}[a.cmd](a)


if __name__ == "__main__":
    main()
