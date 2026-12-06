#!/usr/bin/env python
"""Extract on factors against Extract on the file: each trace's error against the true calcium, split by time scale
(results/2026-12-04-factor-trace-error.md).

    factor_trace_error.py cells OUT.tsv LABEL=RUN=SIM ... [--factor-dump NAME] [--ranks RANKS.tsv]
    factor_trace_error.py report CELLS.tsv [CELLS.tsv ...] [--arm-of REGEX] [--plot PNG]
    factor_trace_error.py probe --base CELLS.tsv ... --alt CELLS.tsv ... [--base-name A] [--alt-name B]

`cells`: RUN is a qc_eval run with `--dump` and `--extract-factors` of one library, so `dump_signed.f32` (Extract on
the file, "replay") and `dump_signed_factors.f32` (Extract on factors; another name with `--factor-dump`) hold the
same cells. SIM is the minisim recording (`oracle.bin`). A cell is a matched row of `final.tsv` (`best_gt` ->
`gt.tsv` unit). Per cell and route the true trace c is fitted to the signed trace y by least squares,
y ≈ a c + b (`affine`), and, as a sensitivity fit, with the true traces of every GT unit within 20 px added (`nb`:
crosstalk from neighbours no longer counts as error). The residual e = y − fit is split at `--cut-s` (1 s) by a
zero-phase 4th-order Butterworth low-pass: slow = low-pass(e), fast = e − slow; slow is split again at the factor
window's length (30 s) into `mid` and `win`. Every RMS is over the cell's amplitude a·(mean of the top 1 % of c −
median of c), the peak of `crates/solver/src/snr.rs` on the fitted truth, so a uniform loss of signal shows in `a`
(column `scale`), not in the residual. `edge_*` and `int_*` are the RMS of fast and slow over the frames within
`--edge-s` (1.5 s) of a factor window's start or end and over the rest. `dfast` is the RMS of e's first differences
over √2 and `madfast` their MAD-based σ (the QC trace σ estimator applied to the residual), both over the amplitude.
Per factor window the cell's activity is its largest true rise over the window's median, in amplitudes: quiet below
0.1, weak 0.1–0.5, strong from 0.5. `{class}_err` is the RMS of e over that class's windows, `{class}_scale` the mean
over them of the slope of y on c within the window over replay's global scale (no slope for quiet windows), and `rw`
the median over weak and strong windows of the window's Pearson r. With `--ranks` (`factor_tile_ranks.py`
output) each cell gets the footprint-weighted kept rank of the tiles under it.

`report`: per arm, the per-seed mean over cells of each metric on both routes, then factor − replay paired per cell,
as mean and 95 % t-CI over the seeds; and the same by truth peak SNR third (`gt.tsv` `snr`, thirds cut over the
arm's cells), by window position and by rank third.

`probe`: two `cells` files of the same runs and library whose factor dumps differ (e.g. another rank cut): per arm,
the file route, both factor routes, and alt − file and alt − base, as mean and 95 % t-CI over the seeds.

Needs numpy, scipy and pandas (the minisim venv); `--plot` also matplotlib.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.signal import butter, sosfiltfilt

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
from factors_default_score import ci

WINDOW = 600  # frames per factor window (`CompressConfig::window`)
NB_PX = 20.0  # neighbour radius of the `nb` fit, px


def read_fps(run: Path) -> float:
    m = re.search(r"frame rate ([0-9.]+) Hz", (run / "run.log").read_text())
    return float(m.group(1)) if m else 20.0


def window_starts(run: Path, t: int) -> np.ndarray:
    """First frames of the factor windows: every WINDOW frames, restarting at each session start."""
    sess = [0]
    p = run / "session_boundaries.tsv"
    if p.exists():
        sess += [int(r) for r in pd.read_csv(p, sep="\t").frame]
    sess.append(t)
    out = []
    for s0, s1 in zip(sess[:-1], sess[1:]):
        out += list(range(s0, s1, WINDOW))
    return np.array(out + [t])


def edge_mask(starts: np.ndarray, t: int, frames: int) -> np.ndarray:
    m = np.zeros(t, bool)
    for s0, s1 in zip(starts[:-1], starts[1:]):
        m[s0 : min(s0 + frames, s1)] = True
        m[max(s1 - frames, s0) : s1] = True
    return m


MAD = 0.6744897501960817
CLASSES = ("quiet", "weak", "strong")


def activity_class(x: float) -> str:
    """A window by the cell's true activity in it: its largest rise over the window median, in cell amplitudes."""
    return "quiet" if x < 0.1 else "weak" if x < 0.5 else "strong"


def peak(c: np.ndarray) -> float:
    top = max(c.size // 100, 3)
    return float(np.sort(c)[-top:].mean() - np.median(c))


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x))) if x.size else np.nan


def cmd_cells(a) -> int:
    rows = []
    ranks = pd.read_csv(a.ranks, sep="\t") if a.ranks else None
    for spec in a.runs:
        label, run, sim = spec.split("=")
        run, sim = Path(run), Path(sim)
        fps = read_fps(run)
        fin = pd.read_csv(run / "final.tsv", sep="\t")
        gt = pd.read_csv(run / "gt.tsv", sep="\t").set_index("gt")
        n = len(fin)
        y = {
            "replay": np.fromfile(run / "dump_signed.f32", "<f4").reshape(-1, n),
            "factor": np.fromfile(run / a.factor_dump, "<f4").reshape(-1, n),
        }
        t = min(v.shape[0] for v in y.values())
        _, _, _, C = M.read_oracle(sim / "oracle.bin")
        starts = window_starts(run, t)
        edge = edge_mask(starts, t, int(round(a.edge_s * fps)))
        lo = butter(4, 1.0 / a.cut_s, fs=fps, output="sos")
        lo_w = butter(2, 1.0 / (WINDOW / fps), fs=fps, output="sos")
        gy, gx, units = gt.cy.values, gt.cx.values, gt.unit.values
        a_glob: dict[int, float] = {}  # replay's global scale per cell: the reference of the local scales
        rk = ranks[ranks.run == label].set_index("id") if ranks is not None else None
        for s in range(n):
            if not bool(fin.matched[s]):
                continue
            g = int(fin.best_gt[s])
            cid = int(fin.id[s])
            c = C[units[g], :t].astype(np.float64)
            near = np.where((gy - fin.cy[s]) ** 2 + (gx - fin.cx[s]) ** 2 <= NB_PX**2)[0]
            others = [C[units[k], :t] for k in near if k != g]
            amp_c = peak(c)
            if amp_c <= 0:
                continue
            base = dict(run=label, id=cid, gt=g, gt_snr=float(gt.snr[g]), frames=t, fps=fps)
            if rk is not None and cid in rk.index:
                base.update(rank=float(rk.rank_w[cid]), kept_share=float(rk.kept_share_w[cid]))
            for route in ("replay", "factor"):
                yy = y[route][:t, s].astype(np.float64)
                r = dict(base, route=route, r=float(np.corrcoef(yy, c)[0, 1]))
                for fit, X in (
                    ("affine", np.column_stack([c, np.ones(t)])),
                    ("nb", np.column_stack([c, *others, np.ones(t)])),
                ):
                    beta, *_ = np.linalg.lstsq(X, yy, rcond=None)
                    e = yy - X @ beta
                    amp = beta[0] * amp_c
                    if amp <= 0:
                        continue
                    slow = sosfiltfilt(lo, e)
                    fast = e - slow
                    win = sosfiltfilt(lo_w, slow)
                    p = "" if fit == "affine" else "nb_"
                    r[p + "scale"] = float(beta[0])
                    r[p + "total"] = rms(e) / amp
                    r[p + "fast"] = rms(fast) / amp
                    r[p + "slow"] = rms(slow) / amp
                    r[p + "mid"] = rms(slow - win) / amp
                    r[p + "win"] = rms(win) / amp
                    if fit == "affine":
                        r["dfast"] = rms(np.diff(e)) / np.sqrt(2) / amp
                        r["madfast"] = float(np.median(np.abs(np.diff(e)))) / MAD / np.sqrt(2) / amp
                        a_ref = a_glob.setdefault(cid, beta[0])
                        cls_e = {k: [] for k in CLASSES}
                        cls_a = {k: [] for k in CLASSES}
                        rws = []
                        for s0, s1 in zip(starts[:-1], starts[1:]):
                            cw, yw = c[s0:s1], yy[s0:s1]
                            k = activity_class((cw.max() - np.median(cw)) / amp_c)
                            cls_e[k].append(e[s0:s1])
                            if k != "quiet" and cw.std() > 0:
                                cls_a[k].append(np.polyfit(cw, yw, 1)[0] / a_ref)
                                rws.append(np.corrcoef(yw, cw)[0, 1])
                        r["rw"] = float(np.median(rws)) if rws else np.nan
                        for k in CLASSES:
                            r[f"{k}_err"] = rms(np.concatenate(cls_e[k])) / amp if cls_e[k] else np.nan
                            r[f"{k}_scale"] = float(np.mean(cls_a[k])) if cls_a[k] else np.nan
                            r[f"{k}_windows"] = len(cls_e[k])
                        for zone, m in (("edge", edge), ("int", ~edge)):
                            r[f"{zone}_fast"] = rms(fast[m]) / amp
                            r[f"{zone}_slow"] = rms(slow[m]) / amp
                rows.append(r)
        print(f"{label}: {int(fin.matched.sum())} matched cells x {t} frames at {fps:g} Hz", file=sys.stderr)
    pd.DataFrame(rows).to_csv(a.out, sep="\t", index=False)
    return 0


METRICS = ["r", "rw", "scale", "total", "fast", "slow", "mid", "win", "dfast", "madfast", "nb_total", "nb_fast",
           "nb_slow", "quiet_err", "weak_err", "strong_err", "weak_scale", "strong_scale"]


def paired(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    """Per run: mean over cells of replay, factor and factor − replay (paired per cell)."""
    w = df.pivot_table(index=["run", "id"], columns="route", values=cols)
    out = []
    for run, d in w.groupby(level="run"):
        r = {"run": run, "cells": len(d)}
        for k in cols:
            rep, fac = d[(k, "replay")], d[(k, "factor")]
            ok = rep.notna() & fac.notna()
            r[f"{k}_R"], r[f"{k}_F"] = rep[ok].mean(), fac[ok].mean()
            r[f"{k}_d"] = (fac[ok] - rep[ok]).mean()
        out.append(r)
    return pd.DataFrame(out)


def fmt_ci(v: list[float], d: int = 4) -> str:
    m, h = ci(list(v))
    return f"{m:+.{d}f} ± {h:.{d}f}"


def table(per: pd.DataFrame, cols: list[str]) -> str:
    lines = ["| metric | replay | factor | factor − replay (95 % CI over seeds) |", "|---|---|---|---|"]
    for k in cols:
        if f"{k}_d" not in per:
            continue
        lines.append(f"| {k} | {per[f'{k}_R'].mean():.4f} | {per[f'{k}_F'].mean():.4f} | {fmt_ci(per[f'{k}_d'])} |")
    return "\n".join(lines)


def cmd_report(a) -> int:
    df = pd.concat([pd.read_csv(p, sep="\t") for p in a.cells])
    df["arm"] = df.run.str.replace(a.arm_of, "", regex=True)
    for arm, d in df.groupby("arm", sort=False):
        per = paired(d, [k for k in METRICS if k in d])
        print(f"\n## {arm}: {len(per)} seeds, {per.cells.sum()} matched cells\n")
        print(table(per, [k for k in METRICS if k in d]))
        rep = d[d.route == "replay"]
        # Share of the total squared error in each band, per route.
        for route in ("replay", "factor"):
            x = d[d.route == route]
            print(f"\n{route}: fast² share of total² {np.mean(x.fast**2 / x.total**2):.3f}, "
                  f"win² share {np.mean(x.win**2 / x.total**2):.3f}")
        n_win = rep[[f"{k}_windows" for k in CLASSES]].sum()
        print("\nWindows by the cell's activity: " + ", ".join(f"{k} {n_win[f'{k}_windows'] / n_win.sum():.2f}" for k in CLASSES))
        # Truth SNR thirds.
        cuts = np.quantile(rep.gt_snr, [1 / 3, 2 / 3])
        d = d.assign(snr3=np.digitize(d.gt_snr, cuts))
        print(f"\nBy truth peak SNR third (cuts {cuts[0]:.1f}, {cuts[1]:.1f}): factor − replay")
        print("\n| third | total | fast | slow | win | scale |\n|---|---|---|---|---|---|")
        for k in range(3):
            p = paired(d[d.snr3 == k], ["total", "fast", "slow", "win", "scale"])
            print(f"| {k + 1} | " + " | ".join(fmt_ci(p[f'{m}_d']) for m in ("total", "fast", "slow", "win", "scale")) + " |")
        print("\nBy window position (RMS over the zone's frames)\n")
        print("| zone | fast R | fast F | fast F − R | slow R | slow F | slow F − R |\n|---|---|---|---|---|---|---|")
        for z in ("edge", "int"):
            p = paired(d, [f"{z}_fast", f"{z}_slow"])
            print(f"| {z} | {p[f'{z}_fast_R'].mean():.4f} | {p[f'{z}_fast_F'].mean():.4f} | {fmt_ci(p[f'{z}_fast_d'])} "
                  f"| {p[f'{z}_slow_R'].mean():.4f} | {p[f'{z}_slow_F'].mean():.4f} | {fmt_ci(p[f'{z}_slow_d'])} |")
        if "rank" in d and d["rank"].notna().any():
            fr = d[d.route == "factor"]
            rc = np.quantile(fr["rank"].dropna(), [1 / 3, 2 / 3])
            d = d.assign(rank3=np.digitize(d["rank"], rc))
            print(f"\nBy kept rank third of the tiles under the cell (cuts {rc[0]:.1f}, {rc[1]:.1f}): factor − replay")
            print("\n| third | rank | gt snr | total | fast | slow | win |\n|---|---|---|---|---|---|---|")
            for k in range(3):
                dk = d[d.rank3 == k]
                p = paired(dk, ["total", "fast", "slow", "win"])
                print(f"| {k + 1} | {dk['rank'].mean():.1f} | {dk.gt_snr.mean():.1f} | "
                      + " | ".join(fmt_ci(p[f'{m}_d']) for m in ("total", "fast", "slow", "win")) + " |")
    if a.plot:
        plot(df, a.plot)
    return 0


PROBE = ["r", "rw", "scale", "total", "fast", "slow", "win", "madfast", "weak_scale", "strong_scale"]


def cmd_probe(a) -> int:
    """Two cells files of the same runs and cells whose factor dumps differ (BASE and ALT factors)."""
    base = pd.concat([pd.read_csv(p, sep="\t") for p in a.base])
    alt = pd.concat([pd.read_csv(p, sep="\t") for p in a.alt])
    key = ["run", "id"]
    rb = base[base.route == "replay"].set_index(key)
    ra = alt[alt.route == "replay"].set_index(key)
    fb = base[base.route == "factor"].set_index(key)
    fa = alt[alt.route == "factor"].set_index(key)
    idx = rb.index.intersection(fa.index)
    same = np.nanmax(np.abs(rb.loc[idx, "total"] - ra.loc[idx, "total"]))
    print(f"replay traces of the two files: largest difference in total error {same:.2e} ({len(idx)} cells)")
    arm = pd.Series(idx.get_level_values("run")).str.replace(a.arm_of, "", regex=True).values
    print(f"\n| arm | metric | file | factors ({a.base_name}) | factors ({a.alt_name}) | {a.alt_name} − file | "
          f"{a.alt_name} − {a.base_name} |\n|---|---|---|---|---|---|---|")
    for am in dict.fromkeys(arm):
        sel = idx[arm == am]
        for k in PROBE:
            R, B, A = rb.loc[sel, k], fb.loc[sel, k], fa.loc[sel, k]
            g = pd.DataFrame({"run": sel.get_level_values("run"), "R": R.values, "B": B.values, "A": A.values})
            per = g.groupby("run").mean()
            print(f"| {am} | {k} | {per.R.mean():.4f} | {per.B.mean():.4f} | {per.A.mean():.4f} | "
                  f"{fmt_ci(per.A - per.R)} | {fmt_ci(per.A - per.B)} |")
    return 0


def plot(df: pd.DataFrame, path: str) -> None:
    """Top: error by band per route; bottom: local scale by the cell's activity in the window (mean of seeds)."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    arms = list(dict.fromkeys(df.arm))
    rows = [
        ([("fast", "fast\n> 1 Hz"), ("mid", "slow\n1/30–1 Hz"), ("win", "slow\n< 1/30 Hz"), ("total", "total")],
         "RMS error / cell amplitude"),
        ([("weak_scale", "weak windows\n(rise 0.1–0.5)"), ("strong_scale", "strong windows\n(rise ≥ 0.5)")],
         "local scale / replay's global scale"),
    ]
    fig, axs = plt.subplots(2, len(arms), figsize=(3.4 * len(arms), 6.2), squeeze=False, sharey="row")
    for col, arm in enumerate(arms):
        for row, (bands, ylab) in enumerate(rows):
            ax = axs[row][col]
            per = paired(df[df.arm == arm], [b for b, _ in bands])
            x = np.arange(len(bands))
            rep = [per[f"{b}_R"].mean() for b, _ in bands]
            fac = [per[f"{b}_F"].mean() for b, _ in bands]
            hw = [ci(list(per[f"{b}_d"]))[1] for b, _ in bands]
            ax.bar(x - 0.2, rep, 0.4, color="#4C78A8", label="Extract on the file")
            ax.bar(x + 0.2, fac, 0.4, yerr=hw, color="#F58518", label="Extract on factors", capsize=3)
            ax.set_xticks(x, [lab for _, lab in bands], fontsize=8)
            ax.spines[["top", "right"]].set_visible(False)
            if row == 0:
                ax.set_title(arm, fontsize=10)
            if col == 0:
                ax.set_ylabel(ylab, fontsize=9)
    axs[0][0].legend(fontsize=8, frameon=False)
    fig.suptitle("Traces against true calcium, matched cells (mean of 5 seeds; whiskers: 95 % CI of factor − file)",
                 fontsize=9)
    fig.tight_layout()
    fig.savefig(path, dpi=150)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("cells")
    c.add_argument("out")
    c.add_argument("runs", nargs="+")
    c.add_argument("--factor-dump", default="dump_signed_factors.f32")
    c.add_argument("--ranks")
    c.add_argument("--cut-s", type=float, default=1.0)
    c.add_argument("--edge-s", type=float, default=1.5)
    r = sub.add_parser("report")
    r.add_argument("cells", nargs="+")
    r.add_argument("--arm-of", default=r"_s\d+$", help="regex removed from a run label to get its arm")
    r.add_argument("--plot")
    q = sub.add_parser("probe")
    q.add_argument("--base", nargs="+", required=True)
    q.add_argument("--alt", nargs="+", required=True)
    q.add_argument("--base-name", default="base")
    q.add_argument("--alt-name", default="alt")
    q.add_argument("--arm-of", default=r"_s\d+$")
    a = ap.parse_args(argv)
    return {"cells": cmd_cells, "report": cmd_report, "probe": cmd_probe}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
