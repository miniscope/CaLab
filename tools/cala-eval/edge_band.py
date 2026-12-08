#!/usr/bin/env python
"""Paired change of trace quality near the frame edge, where motion moves pixels in and out of the field of view.

    edge_band.py SCORE_DIR RUNS --pair BASE:ARM [--band 16] [--width 600 --height 600]

SCORE_DIR holds `binning_score.py score` outputs labelled `<recording>_s<seed>_<variant>` (`.cells.tsv`,
`.events.tsv`); RUNS/<recording>_s<seed>/gt.tsv (any arm's qc_eval run directory) gives each ground-truth unit's
centre. A unit is in the edge band when its centre lies within `--band` px of the frame's border, else interior.
Per seed and group, on the units matched in both arms: the median of each arm's trace r (`cells.tsv`) and quiet-frame
noise over amplitude (`events.tsv` `sd`), and the units counted. Prints ARM − BASE per seed and the mean ± 95 % t-CI
over seeds (`binning_score.mean_ci`).

Needs numpy, scipy and pandas (the minisim venv).
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from binning_score import mean_ci  # noqa: E402


def per_unit(score: Path, label: str) -> pd.DataFrame:
    c = pd.read_csv(score / f"{label}.cells.tsv", sep="\t")[["gt", "r"]]
    e = pd.read_csv(score / f"{label}.events.tsv", sep="\t")
    cells = pd.read_csv(score / f"{label}.cells.tsv", sep="\t")[["unit", "gt"]]
    sd = e.groupby("unit").sd.first().rename("sd").reset_index().merge(cells, on="unit")[["gt", "sd"]]
    return c.merge(sd, on="gt", how="left").groupby("gt").first()


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("score_dir")
    p.add_argument("runs")
    p.add_argument("--pair", required=True)
    p.add_argument("--band", type=float, default=16)
    p.add_argument("--width", type=int, default=600)
    p.add_argument("--height", type=int, default=600)
    a = p.parse_args()
    score, runs = Path(a.score_dir), Path(a.runs)
    base, arm = a.pair.split(":")
    rows = []
    for f in sorted(score.glob(f"*_{base}.cells.tsv")):
        rec = f.name[: -len(f"_{base}.cells.tsv")]
        if not (score / f"{rec}_{arm}.cells.tsv").exists() or not re.search(r"_s\d+$", rec):
            continue
        gt = pd.read_csv(runs / rec / "gt.tsv", sep="\t").set_index("gt")
        d = np.minimum.reduce([gt.cy, gt.cx, a.height - 1 - gt.cy, a.width - 1 - gt.cx])
        edge = pd.Series(d < a.band, index=gt.index)
        b, n = per_unit(score, f"{rec}_{base}"), per_unit(score, f"{rec}_{arm}")
        both = b.index.intersection(n.index)
        for group, sel in (("edge", edge), ("interior", ~edge)):
            u = [g for g in both if sel.get(g, False)]
            rows.append(dict(rec=rec, group=group, units=len(u),
                             dr=float(n.r[u].median() - b.r[u].median()) if u else np.nan,
                             dsd=float(n.sd[u].median() - b.sd[u].median()) if u else np.nan))  # fmt: skip
    df = pd.DataFrame(rows)
    print(f"band {a.band} px; {arm} − {base} on units matched in both")
    print(df.to_string(index=False, float_format=lambda v: f"{v:+.4f}"))
    print()
    print("| group | seeds | units (mean) | Δ median r | Δ median noise / amp |")
    print("|---|---|---|---|---|")
    for group, g in df.groupby("group"):
        mr, cr, k = mean_ci(list(g.dr))
        ms, cs, _ = mean_ci(list(g.dsd))
        print(f"| {group} | {k} | {g.units.mean():.0f} | {mr:+.4f} ± {cr:.4f} | {ms:+.4f} ± {cs:.4f} |")


if __name__ == "__main__":
    main()
