#!/usr/bin/env python
"""Paired change of detection and trace quality near the edge of the keep region, where motion moved pixels in and
out of the field of view, and in the interior.

    edge_band.py SCORE_DIR --pair BASE:ARM --runs BASE=DIR --runs ARM=DIR --keep-from ARM [--band 16] [--md OUT.md]

SCORE_DIR holds `binning_score.py score` outputs labelled `<recording>_s<seed>_<variant>` (`.cells.tsv`,
`.events.tsv`), scored with the same KEEP for both arms. DIR/<recording>_s<seed>/ is each arm's qc_eval run
(`gt.tsv`, `final.tsv`); the keep region is `keep.u8` of the `--keep-from` arm's run. A ground-truth unit or a final
cell belongs to the edge band when its rounded centre is a kept pixel within `--band` px (Euclidean) of a pixel
outside keep, to the interior when it is kept and farther in; centres outside keep are left out.

Per seed and group: recall (detectable units matched over detectable units), false cells (unmatched final cells),
and, on the units matched in both arms, the median trace r (`cells.tsv`) and the median quiet-frame noise over
amplitude (`events.tsv` `sd`) as a ratio minus 1. Prints ARM − BASE per seed and the mean ± 95 % t-CI over seeds
(`binning_score.mean_ci`).

Needs numpy, scipy and pandas (the minisim venv).
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import ndimage

sys.path.insert(0, str(Path(__file__).resolve().parent))
from binning_score import inside, mean_ci, read_keep  # noqa: E402


def per_unit(score: Path, label: str) -> pd.DataFrame:
    """Trace r and quiet-frame noise over amplitude per matched ground-truth unit (`gt` index)."""
    c = pd.read_csv(score / f"{label}.cells.tsv", sep="\t")
    e = pd.read_csv(score / f"{label}.events.tsv", sep="\t")
    sd = e.groupby("unit").sd.first().rename("sd").reset_index().merge(c[["unit", "gt"]], on="unit")[["gt", "sd"]]
    return c[["gt", "r"]].merge(sd, on="gt", how="left").groupby("gt").first()


def group_of(dist: np.ndarray, keep: np.ndarray, cy, cx, band: float) -> np.ndarray:
    """'edge', 'interior' or 'outside' per rounded centre."""
    ok = inside(keep, cy, cx)
    y = np.clip(np.rint(np.asarray(cy, float)).astype(int), 0, keep.shape[0] - 1)
    x = np.clip(np.rint(np.asarray(cx, float)).astype(int), 0, keep.shape[1] - 1)
    d = dist[y, x]
    return np.where(~ok, "outside", np.where(d <= band, "edge", "interior"))


def detection(run: Path, keep: np.ndarray, dist: np.ndarray, band: float) -> dict:
    """Recall and false cells per group of one run."""
    gt = pd.read_csv(run / "gt.tsv", sep="\t").set_index("gt")
    fin = pd.read_csv(run / "final.tsv", sep="\t")
    gg = pd.Series(group_of(dist, keep, gt.cy, gt.cx, band), index=gt.index)
    fg = group_of(dist, keep, fin.cy, fin.cx, band)
    hit = set(fin.best_gt[fin.matched == 1])
    out = {}
    for g in ("edge", "interior"):
        det = gt.index[(gg == g) & gt.detectable.astype(bool)]
        out[g] = dict(
            recall=np.mean([u in hit for u in det]) if len(det) else np.nan,
            false=int(((fin.matched == 0).values & (fg == g)).sum()),
            n_det=len(det),
        )
    return out


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("score_dir")
    p.add_argument("--pair", required=True)
    p.add_argument("--runs", action="append", required=True, help="VARIANT=DIR (both arms)")
    p.add_argument("--keep-from", required=True, help="the variant whose run's keep.u8 defines keep")
    p.add_argument("--band", type=float, default=16)
    p.add_argument("--md")
    a = p.parse_args()
    score = Path(a.score_dir)
    base, arm = a.pair.split(":")
    runs = dict(r.split("=", 1) for r in a.runs)
    rows = []
    for f in sorted(score.glob(f"*_{base}.cells.tsv")):
        rec = f.name[: -len(f"_{base}.cells.tsv")]
        if not (score / f"{rec}_{arm}.cells.tsv").exists() or not re.search(r"_s\d+$", rec):
            continue
        kr = Path(runs[a.keep_from]) / rec
        keep = read_keep(kr / "keep.u8", kr)
        # Distance (px) from each kept pixel to the nearest pixel outside keep.
        dist = ndimage.distance_transform_edt(keep != 0)
        db = detection(Path(runs[base]) / rec, keep, dist, a.band)
        dk = detection(Path(runs[arm]) / rec, keep, dist, a.band)
        gt = pd.read_csv(kr / "gt.tsv", sep="\t").set_index("gt")
        gg = pd.Series(group_of(dist, keep, gt.cy, gt.cx, a.band), index=gt.index)
        b, n = per_unit(score, f"{rec}_{base}"), per_unit(score, f"{rec}_{arm}")
        both = b.index.intersection(n.index)
        for g in ("edge", "interior"):
            u = [x for x in both if gg.get(x) == g]
            rows.append(dict(
                rec=rec, group=g, units=len(u), n_det=db[g]["n_det"],
                d_recall=dk[g]["recall"] - db[g]["recall"], d_false=dk[g]["false"] - db[g]["false"],
                false_base=db[g]["false"], false_arm=dk[g]["false"],
                d_r=n.r[u].median() - b.r[u].median() if u else np.nan,
                rel_noise=n.sd[u].median() / b.sd[u].median() - 1 if u else np.nan,
            ))  # fmt: skip
    df = pd.DataFrame(rows)
    print(df.to_string(index=False, float_format=lambda v: f"{v:.4f}"))
    hdr = ["group", "seeds", "units (common)", "detectable", "Δ recall", "Δ false cells", "Δ median r", "noise / amp change"]
    lines = ["| " + " | ".join(hdr) + " |", "|" + "---|" * len(hdr)]
    for g in ("edge", "interior"):
        q = df[df.group == g]
        cells = [g, str(len(q)), f"{q.units.mean():.0f}", f"{q.n_det.mean():.0f}"]
        for k, d in (("d_recall", 3), ("d_false", 1), ("d_r", 4), ("rel_noise", 3)):
            mu, hw, _ = mean_ci(list(q[k]))
            cells.append(f"{mu:+.{d}f}" + (f" ± {hw:.{d}f}" if np.isfinite(hw) else ""))
        lines.append("| " + " | ".join(cells) + " |")
    text = "\n".join(lines)
    print(text)
    if a.md:
        Path(a.md).write_text(text + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
