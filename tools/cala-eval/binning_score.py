#!/usr/bin/env python
"""Score the spatial-binning runs of `spatial_binning.sh` against ground truth and against the full-resolution run
(results/2026-12-05-spatial-binning-explore.md).

    binning_score.py score OUT_DIR LABEL=RUN=SIM ...
    binning_score.py report OUT_DIR [--base-variant b1] [--md OUT.md]

`score`: per run, writes OUT_DIR/<LABEL>.cells.tsv, <LABEL>.events.tsv and <LABEL>.run.json. RUN is a qc_eval run
with `--dump` (`dump_signed.f32`, Extract on the file) and SIM the (binned) recording of `bin_sim.py`
(`oracle.bin`; spikes from `daq/ground_truth/ground_truth.zarr`). A cell is a matched row of `final.tsv`
(`best_gt` -> `gt.tsv` unit); a unit matched by several cells keeps the one with the highest `best_r`.
- Detection: recall = detectable units matched over detectable units of `gt.tsv`; false cells = unmatched final
  cells; duplicates = matched cells beyond the first per unit.
- Per cell: `r`, Pearson of the signed trace y with the true calcium c; the fit y ≈ a c + b; `leak`, crosstalk from
  neighbours, the residual's least-squares fit on the true traces of the GT units within 20 full-resolution px
  (20 / K binned px), as Σ |coefficient · amplitude of the unit| over a · amplitude (the `leak` of
  `factor_retention.py`); amplitude = mean of the top 1 % of c − median of c.
- Per true event (the event model of `factor_retention.py`): the unit's spike frames are grouped into events (a gap
  over 0.5 s starts a new one), each convolved with the sims' kernel (rise 0.05 s, decay 0.7 s); one least-squares
  fit per cell, y ≈ Σ β_e k_e + per-600-frame-window offset and slope, for the truth and for the route. `size` is
  the true event's height over the cell's amplitude; `amp` is the route's event height over the route's own global
  scale a (so a uniform gain change between binnings cancels and `amp`/`size` is selective shrinkage); `sd` is the
  route's residual SD over frames whose true calcium is below 2 % of the amplitude, over a · amplitude. Detected:
  amp ≥ 3 sd.

`report`: per recording and variant, the detection and trace numbers, and against the base variant on units
matched in both runs: the ratio of summed event amplitudes per size bin (< 0.25, 0.25–0.5, ≥ 0.5) and the detected
share per bin on both; and the run's cost from `time.txt` and `run.log`.

Needs numpy, scipy, pandas and zarr (the minisim venv).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M

TAU_RISE, TAU_DECAY = 0.05, 0.7  # s, the sims' `cell_activity` kernel
NB_PX = 20.0  # neighbour radius, full-resolution px
WINDOW = 600  # frames per baseline window of the event fit
GAP_S = 0.5
K_DET = 3.0
SIZE_BINS = [0.0, 0.25, 0.5, np.inf]
SIZE_LABELS = ["<0.25", "0.25-0.5", ">=0.5"]


def peak(c: np.ndarray) -> float:
    top = max(c.size // 100, 3)
    return float(np.sort(c)[-top:].mean() - np.median(c))


def read_bin(sim: Path, width: int) -> int:
    """The binning of a `bin_sim.py` recording: the spec's sensor width over the ground truth's frame width."""
    spec = json.loads((sim / "spec.json").read_text())
    return round(spec["acquisition"]["image_sensor"]["n_px_width"] / width)


def read_fps(run: Path) -> float:
    m = re.search(r"frame rate ([0-9.]+) Hz", (run / "run.log").read_text())
    return float(m.group(1)) if m else 20.0


def kernel(fps: float) -> np.ndarray:
    tt = np.arange(int(5 * TAU_DECAY * fps) + 1) / fps
    return np.exp(-tt / TAU_DECAY) - np.exp(-tt / TAU_RISE)


def baseline_cols(t: int) -> sp.csc_matrix:
    """Per WINDOW frames: a constant and a centred slope."""
    rows, cols, vals = [], [], []
    for w, s0 in enumerate(range(0, t, WINDOW)):
        idx = np.arange(s0, min(s0 + WINDOW, t))
        x = (idx - idx.mean()) / idx.size
        rows += [idx, idx]
        cols += [np.full(idx.size, 2 * w), np.full(idx.size, 2 * w + 1)]
        vals += [np.ones(idx.size), x]
    nw = len(range(0, t, WINDOW))
    return sp.csc_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(t, 2 * nw))


def cost(run: Path) -> dict:
    """Wall and CPU seconds (time.txt) and the stage times of run.log."""
    out = {}
    tt = (run / "time.txt").read_text()
    m = re.search(r"([0-9.]+) real\s+([0-9.]+) user\s+([0-9.]+) sys", tt)
    if m:
        out.update(wall_s=float(m.group(1)), cpu_s=float(m.group(2)) + float(m.group(3)))
    m = re.search(r"(\d+) +maximum resident set size", tt)
    if m:
        out["rss_gb"] = int(m.group(1)) / 1e9
    log = (run / "run.log").read_text()
    pats = {
        "discover_s": r"pass 1 done: .*; (\d+) s",
        "settle_s": r"settle: \d+ frames in ([0-9.]+) s",
        "extract_s": r"pass 2 solve: ([0-9.]+) s",
        "slow_ms_frame": r"slow loop ([0-9.]+) ms/frame",
        "qc_ms_frame": r"QC cost per frame: mean ([0-9.]+) ms",
        "lookback_s": r"lookback: .*, ([0-9.]+) s wall",
        "visits": r"visit rate: .*: (\d+) visits",
    }
    for k, p in pats.items():
        m = re.search(p, log)
        if m:
            out[k] = float(m.group(1))
    return out


def score_run(label: str, run: Path, sim: Path, out_dir: Path) -> None:
    fps = read_fps(run)
    fin = pd.read_csv(run / "final.tsv", sep="\t")
    gt = pd.read_csv(run / "gt.tsv", sep="\t").set_index("gt")
    n = len(fin)
    y_all = np.fromfile(run / "dump_signed.f32", "<f4").reshape(-1, n)
    t = y_all.shape[0]
    _, w_gt, _, C = M.read_oracle(sim / "oracle.bin")
    k_bin = read_bin(sim, w_gt)
    import zarr

    S = zarr.open(str(sim / "daq/ground_truth/ground_truth.zarr"), "r")["ground_truth"]["S"]
    h = kernel(fps)
    gap = int(round(GAP_S * fps))
    B = baseline_cols(t)
    gy, gx, units = gt.cy.values, gt.cx.values, gt.unit.values
    det = gt.detectable.values.astype(bool)
    m = fin[fin.matched == 1].sort_values("best_r", ascending=False)
    best = m.drop_duplicates("best_gt")
    summary = dict(
        label=label, bin=k_bin, cells=n, false_cells=int((fin.matched == 0).sum()),
        duplicates=int(len(m) - len(best)), n_det=int(det.sum()),
        recall=float(det[best.best_gt.values].sum() / det.sum()),
    )  # fmt: skip
    summary.update(cost(run))
    crow, erow = [], []
    for _, row in best.iterrows():
        s, g = int(row.slot), int(row.best_gt)
        u = int(units[g])
        c = C[u, :t].astype(np.float64)
        y = y_all[:, s].astype(np.float64)
        amp_c = peak(c)
        if amp_c <= 0 or c.std() == 0:
            continue
        a, b = np.linalg.lstsq(np.column_stack([c, np.ones(t)]), y, rcond=None)[0]
        if a <= 0:
            continue
        e = y - a * c - b
        r = float(np.corrcoef(y, c)[0, 1])
        rad = NB_PX / k_bin
        near = [j for j in np.where((gy - gy[g]) ** 2 + (gx - gx[g]) ** 2 <= rad**2)[0] if j != g]
        leak = 0.0
        if near:
            nbs = np.column_stack([C[units[j], :t] for j in near]).astype(np.float64)
            nb_amp = np.array([peak(nbs[:, j]) for j in range(nbs.shape[1])])
            cf = np.linalg.lstsq(np.column_stack([nbs, np.ones(t)]), e, rcond=None)[0]
            leak = float(np.sum(np.abs(cf[:-1] * nb_amp))) / (a * amp_c)
        crow.append(dict(run=label, unit=u, gt=g, snr=float(gt.snr[g]), r=r, scale=a, leak=leak, n_nb=len(near)))
        # Events.
        spk = np.asarray(S[u, :t])
        f = np.flatnonzero(spk > 0)
        if f.size == 0:
            continue
        evs = np.split(f, np.flatnonzero(np.diff(f) > gap) + 1)
        tr, tc, tv, kmax = [], [], [], []
        for j, fr in enumerate(evs):
            kk = np.zeros(t)
            for f0 in fr:
                seg = h[: t - f0]
                kk[f0 : f0 + seg.size] += spk[f0] * seg
            nz = np.flatnonzero(kk)
            tr.append(nz)
            tc.append(np.full(nz.size, j))
            tv.append(kk[nz])
            kmax.append(kk.max())
        K = sp.csc_matrix((np.concatenate(tv), (np.concatenate(tr), np.concatenate(tc))), shape=(t, len(evs)))
        X = sp.hstack([K, B]).tocsc()
        XtX = (X.T @ X).toarray()
        XtX += np.eye(XtX.shape[0]) * 1e-9 * np.trace(XtX) / XtX.shape[0]
        Y = np.column_stack([c, y])
        beta = np.linalg.solve(XtX, X.T @ Y)
        res = Y - X @ beta
        ne = len(evs)
        quiet = (K @ beta[:ne, 0]) < 0.02 * amp_c
        sd = float(np.std(res[quiet, 1])) / a / amp_c
        kmax = np.array(kmax)
        for j in range(ne):
            erow.append(dict(run=label, unit=u, ev=j, onset=int(evs[j][0]), size=beta[j, 0] * kmax[j] / amp_c,
                             amp=beta[j, 1] * kmax[j] / a / amp_c, sd=sd))  # fmt: skip
    cells = pd.DataFrame(crow)
    summary.update(
        matched=len(cells), r_median=float(cells.r.median()), leak_median=float(cells.leak.median()),
        leak_mean=float(cells.leak.mean()),
        sd_median=float(pd.DataFrame(erow).groupby("unit").sd.first().median()) if erow else np.nan,
    )  # fmt: skip
    cells.to_csv(out_dir / f"{label}.cells.tsv", sep="\t", index=False)
    pd.DataFrame(erow).to_csv(out_dir / f"{label}.events.tsv", sep="\t", index=False)
    (out_dir / f"{label}.run.json").write_text(json.dumps(summary, indent=1))
    print(f"{label}: {len(cells)} cells, {len(erow)} events", file=sys.stderr)


def cmd_score(a) -> int:
    out = Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for spec in a.runs:
        label, run, sim = spec.split("=")
        score_run(label, Path(run), Path(sim), out)
    return 0


def fmt(x, d=3):
    return "–" if x is None or (isinstance(x, float) and not np.isfinite(x)) else f"{x:.{d}f}"


def cmd_report(a) -> int:
    out = Path(a.out_dir)
    runs = {p.name[: -len(".run.json")]: json.loads(p.read_text()) for p in sorted(out.glob("*.run.json"))}
    recs = sorted({lab.rsplit("_", 1)[0] for lab in runs})
    order = ["b1", "b2", "b2t64", "b3"]
    lines = []
    for rec in recs:
        base = f"{rec}_{a.base_variant}"
        if base not in runs:
            continue
        eb = pd.read_csv(out / f"{base}.events.tsv", sep="\t")
        cb = pd.read_csv(out / f"{base}.cells.tsv", sep="\t")
        lines += [f"### {rec}", ""]
        hdr = ("| variant | recall | false cells | dup | median r | median r (common) | leak median | sd median | "
               "amp ratio <0.25 | 0.25–0.5 | ≥0.5 | detected <0.25 | 0.25–0.5 | ≥0.5 | wall s | CPU s | "
               "Discover s | settle s | Extract s | slow loop ms/frame | QC ms/frame | visits |")  # fmt: skip
        lines += [hdr, "|" + "---|" * (hdr.count("|") - 1)]
        for v in order:
            lab = f"{rec}_{v}"
            if lab not in runs:
                continue
            R = runs[lab]
            ev = pd.read_csv(out / f"{lab}.events.tsv", sep="\t")
            cc = pd.read_csv(out / f"{lab}.cells.tsv", sep="\t")
            common = sorted(set(cc.unit) & set(cb.unit))
            r_common = cc[cc.unit.isin(common)].r.median()
            j = eb[eb.unit.isin(common)].merge(ev[ev.unit.isin(common)], on=["unit", "ev"], suffixes=("_b", "_k"))
            j["bin"] = pd.cut(j.size_b, SIZE_BINS, labels=SIZE_LABELS, right=False)
            ratios, dets = [], []
            for lb in SIZE_LABELS:
                q = j[j.bin == lb]
                ratios.append(q.amp_k.sum() / q.amp_b.sum() if len(q) and q.amp_b.sum() > 0 else np.nan)
                db = (q.amp_b >= K_DET * q.sd_b).mean() if len(q) else np.nan
                dk = (q.amp_k >= K_DET * q.sd_k).mean() if len(q) else np.nan
                dets.append(f"{fmt(db, 2)}→{fmt(dk, 2)}")
            row = [v, fmt(R["recall"]), str(R["false_cells"]), str(R["duplicates"]), fmt(R["r_median"]),
                   fmt(r_common), fmt(R["leak_median"]), fmt(R["sd_median"])]  # fmt: skip
            row += [fmt(x) for x in ratios] + dets
            row += [fmt(R.get(k), 0) for k in ("wall_s", "cpu_s", "discover_s", "settle_s")]
            row += [fmt(R.get("extract_s"), 1), fmt(R.get("slow_ms_frame"), 2), fmt(R.get("qc_ms_frame"), 3),
                    fmt(R.get("visits"), 0)]  # fmt: skip
            lines.append("| " + " | ".join(row) + " |")
        lines.append("")
    text = "\n".join(lines)
    print(text)
    if a.md:
        Path(a.md).write_text(text)
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("score")
    s.add_argument("out_dir")
    s.add_argument("runs", nargs="+")
    r = sub.add_parser("report")
    r.add_argument("out_dir")
    r.add_argument("--base-variant", default="b1")
    r.add_argument("--md")
    a = p.parse_args(argv)
    return cmd_score(a) if a.cmd == "score" else cmd_report(a)


if __name__ == "__main__":
    sys.exit(main())
