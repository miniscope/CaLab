#!/usr/bin/env python
"""Where a binned run's trace noise comes from (results/2026-12-05-binning-trace-noise.md).

    binning_noise.py cells OUT_DIR LABEL=RUN=SIM ...
    binning_noise.py paired OUT_DIR --pair BASE:ARM [--pair ...]
    binning_noise.py dose OUT_DIR BASE ARM
    binning_noise.py bound OUT_DIR LABEL=RUN=SIM ... [--frames 2000]

RUN is a `qc_eval oracle ... --dump --hot-dump` run (`dump_signed.f32`, `final.tsv`, `gt.tsv`, `hot_flags.u8`) and
SIM its `bin_sim.py` recording; labels are `<recording>_s<seed>_<variant>`, as in `binning_score.py`.

`cells` writes OUT_DIR/<LABEL>.noise.tsv, one row per matched cell, from the fit y ≈ a c + b of its signed trace y on
the true calcium c (amplitude = mean of the top 1 % of c − median of c; quiet frames: c below its median + 2 % of the
amplitude, the definitions of `binning_score.py`):
- `scale`: a, the trace per unit of true calcium;
- `sd`: SD of the residual on quiet frames over a · amplitude (noise over amplitude);
- `white`: the part of `sd` that is white in time, the SD of the residual's first differences on consecutive quiet
  frames over √2, over a · amplitude; `abs_white` the same in trace units (not divided by a · amplitude);
- `hot_w`: the share of the cell's squared ground-truth footprint that lies on pixels the hot-pixel map flags.

`paired`: per recording and pair, over the cells in both runs of a seed: the ratio of the median `sd`, of the median
`white` and of the median `abs_white`, the median and the 5th percentile of the per-cell `scale` ratio, and the
`white` ratio of the brightest fifth of the cells (by true amplitude); mean ± 95 % t-CI over seeds.

`dose`: cells of ARM against the same cells of BASE (labels of one seed), grouped by ARM's `hot_w`: per group the
median `scale` ratio and `white` ratio; and Spearman's ρ of `hot_w` with both.

`bound`: the least noise over amplitude any linear estimator could reach for a cell alone on a known background,
1 / (amplitude · √Σ(a_p² / σ_p²)), with a the ground-truth footprint in grey levels per unit of calcium and σ_p the
pixel's temporal noise in the raw frames (SD of first differences over √2, first FRAMES frames); prints the median of
the bound, of the run's `white`, and of their per-cell ratio. Needs `cells` first.

Needs numpy, scipy and pandas (the minisim venv).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
from binning_checks import load_frames
from binning_score import LABEL_RE, mean_ci, peak

HOT_BINS = [0.0, 1e-9, 0.1, 0.2, 0.4, 1.01]
HOT_LABELS = ["0", "0–0.1", "0.1–0.2", "0.2–0.4", "≥ 0.4"]


def cells(label: str, run: Path, sim: Path, out: Path) -> None:
    fin = pd.read_csv(run / "final.tsv", sep="\t")
    gt = pd.read_csv(run / "gt.tsv", sep="\t").set_index("gt")
    y_all = np.fromfile(run / "dump_signed.f32", "<f4").reshape(-1, len(fin))
    t = y_all.shape[0]
    h, w, units, C = M.read_oracle(sim / "oracle.bin")
    hot = run / "hot_flags.u8"
    flagged = np.fromfile(hot, np.uint8).reshape(h, w) != 0 if hot.exists() else np.zeros((h, w), bool)
    rows = []
    best = fin[fin.matched == 1].sort_values("best_r", ascending=False).drop_duplicates("best_gt")
    for _, row in best.iterrows():
        u = int(gt.unit[int(row.best_gt)])
        c = C[u, :t].astype(np.float64)
        y = y_all[:, int(row.slot)].astype(np.float64)
        amp = peak(c)
        if amp <= 0:
            continue
        a, b = np.linalg.lstsq(np.column_stack([c, np.ones(t)]), y, rcond=None)[0]
        if a <= 0:
            continue
        e = y - a * c - b
        quiet = c < np.median(c) + 0.02 * amp
        white = np.diff(e)[quiet[1:] & quiet[:-1]].std() / np.sqrt(2)
        y0, x0, fp = units[u]["full"]
        f2 = fp.astype(np.float64) ** 2
        hot_w = float(f2[flagged[y0 : y0 + fp.shape[0], x0 : x0 + fp.shape[1]]].sum() / f2.sum())
        rows.append(dict(unit=u, amp=amp, scale=a, sd=e[quiet].std() / (a * amp), white=white / (a * amp),
                         abs_white=white, hot_w=hot_w))  # fmt: skip
    pd.DataFrame(rows).to_csv(out / f"{label}.noise.tsv", sep="\t", index=False)
    print(f"{label}: {len(rows)} cells, {int(flagged.sum())} flagged px")


def joined(out: Path, base: str, arm: str) -> pd.DataFrame:
    b, k = (pd.read_csv(out / f"{x}.noise.tsv", sep="\t") for x in (base, arm))
    return b.merge(k, on="unit", suffixes=("_b", "_k"))


def pair_stats(j: pd.DataFrame) -> dict:
    bright = j[j.amp_b >= j.amp_b.quantile(0.8)]
    rs = j.scale_k / j.scale_b
    return dict(
        sd=j.sd_k.median() / j.sd_b.median() - 1,
        white=j.white_k.median() / j.white_b.median() - 1,
        abs_white=j.abs_white_k.median() / j.abs_white_b.median() - 1,
        scale=rs.median(),
        scale_p5=rs.quantile(0.05),
        white_bright=bright.white_k.median() / bright.white_b.median() - 1,
    )


COLS = {"sd": "noise / amp", "white": "white part", "abs_white": "white noise, trace units",
        "scale": "amplitude ratio, median", "scale_p5": "5th percentile", "white_bright": "white part, brightest fifth"}  # fmt: skip


def cmd_paired(a) -> int:
    out = Path(a.out_dir)
    labs = {}
    for p in sorted(out.glob("*.noise.tsv")):
        mm = LABEL_RE.match(p.name[: -len(".noise.tsv")])
        if mm:
            labs.setdefault((mm["fam"], mm["var"]), {})[int(mm["seed"])] = mm.group(0)
    print("| recording | arms | seeds | " + " | ".join(COLS.values()) + " |")
    print("|" + "---|" * (3 + len(COLS)))
    for pair in a.pair:
        bv, kv = pair.split(":")
        for fam in sorted({f for f, _ in labs}):
            B, K = labs.get((fam, bv), {}), labs.get((fam, kv), {})
            seeds = sorted(set(B) & set(K))
            if not seeds:
                continue
            ms = [pair_stats(joined(out, B[s], K[s])) for s in seeds]
            cells_ = []
            for k in COLS:
                mu, hw, _ = mean_ci([m[k] for m in ms])
                pct = not k.startswith("scale")
                cells_.append(f"{100 * mu:+.1f} ± {100 * hw:.1f} %" if pct else f"{mu:.3f} ± {hw:.3f}")
            print(f"| `{fam}` | {bv} → {kv} | {','.join(map(str, seeds))} | " + " | ".join(cells_) + " |")
    return 0


def cmd_dose(a) -> int:
    j = joined(Path(a.out_dir), a.base, a.arm)
    j["g"] = pd.cut(j.hot_w_k, HOT_BINS, labels=HOT_LABELS, right=False)
    j["rs"], j["rw"] = j.scale_k / j.scale_b, j.white_k / j.white_b
    print("| footprint weight on flagged pixels | cells | amplitude ratio | white noise / amp ratio |")
    print("|---|---|---|---|")
    for g, q in j.groupby("g", observed=True):
        print(f"| {g} | {len(q)} | {q.rs.median():.3f} | {q.rw.median():.3f} |")
    print(f"Spearman ρ of the weight with the amplitude ratio {spearmanr(j.hot_w_k, j.rs)[0]:+.2f}, "
          f"with the noise ratio {spearmanr(j.hot_w_k, j.rw)[0]:+.2f} ({len(j)} cells)")  # fmt: skip
    return 0


def cmd_bound(a) -> int:
    out = Path(a.out_dir)
    for spec in a.runs:
        label, _, sim = spec.split("=")
        Y = load_frames(Path(sim), a.frames).astype(np.float32)
        var = (np.diff(Y, axis=0) ** 2).mean(0) / 2
        del Y
        _, _, units, _ = M.read_oracle(Path(sim) / "oracle.bin")
        n = pd.read_csv(out / f"{label}.noise.tsv", sep="\t").set_index("unit")
        bound = {}
        for u in n.index:
            y0, x0, fp = units[u]["full"]
            v = var[y0 : y0 + fp.shape[0], x0 : x0 + fp.shape[1]]
            bound[u] = 1 / (n.amp[u] * np.sqrt((fp.astype(np.float64) ** 2 / np.maximum(v, 1e-6)).sum()))
        b = pd.Series(bound)
        print(f"{label}: {len(b)} cells, bound {b.median():.4f}, run's white part {n.white.median():.4f}, "
              f"run over bound, per-cell median {(n.white / b).median():.3f}")  # fmt: skip
        n.assign(bound=b).reset_index().to_csv(out / f"{label}.noise.tsv", sep="\t", index=False)
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("cells")
    c.add_argument("out_dir")
    c.add_argument("runs", nargs="+")
    q = sub.add_parser("paired")
    q.add_argument("out_dir")
    q.add_argument("--pair", action="append", required=True)
    d = sub.add_parser("dose")
    d.add_argument("out_dir")
    d.add_argument("base")
    d.add_argument("arm")
    b = sub.add_parser("bound")
    b.add_argument("out_dir")
    b.add_argument("runs", nargs="+")
    b.add_argument("--frames", type=int, default=2000)
    a = p.parse_args(argv)
    if a.cmd == "cells":
        out = Path(a.out_dir)
        out.mkdir(parents=True, exist_ok=True)
        for spec in a.runs:
            label, run, sim = spec.split("=")
            cells(label, Path(run), Path(sim), out)
        return 0
    return {"paired": cmd_paired, "dose": cmd_dose, "bound": cmd_bound}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
