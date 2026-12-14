#!/usr/bin/env python
"""Score the spatial-binning runs of `spatial_binning.sh` against ground truth and against the full-resolution run
(results/2026-12-05-spatial-binning-explore.md, results/2026-12-05-spatial-binning-eval.md).

    binning_score.py score OUT_DIR LABEL=RUN=SIM[=KEEP] ...
    binning_score.py report OUT_DIR [--base-variant b1] [--md OUT.md]
    binning_score.py paired OUT_DIR --pair BASE:ARM [--pair ...] [--md OUT.md] [--tsv PER_SEED.tsv]
    binning_score.py workshop --minian MINIAN_OUT --run NAME=RUN [--run ...]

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

With KEEP (a qc_eval `keep.u8`, the final keep region: one byte per pixel of the run's frame, 1 = kept) the score
is read inside keep: ground-truth units and final cells whose rounded centre lies outside it are left out of recall,
false cells, duplicates, the QC counts and the per-cell and per-event rows, and counted instead (`n_det_outside`,
`cells_outside`, `matched_outside`). Give both arms of a pair the same KEEP so they are read on the same units.

`score` also records, from the QC of the Extract traces (`cells_pass2.tsv`), the cells and false cells passing QC
and the false cells by qc_eval's `fp_class`.

`paired`: labels `<recording>_s<seed>_<variant>`; per recording and variant pair, the per-seed differences ARM − BASE
(`pair_metrics`) as mean ± 95 % t-CI over the seeds both have.

`workshop`: real runs (no ground truth) against Minian and against each other, every library binned to the coarsest
run's grid (Minian's A shifted one row first, `lookback_settled.read_minian`); Hungarian match on whole-frame
footprint r, counted at r ≥ 0.5 and ≥ 0.7, and the trace r of the matches. Minian is a reference with missing and
wrong cells: this is agreement, not recall.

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


def qc_counts(run: Path, slots: set | None = None) -> dict:
    """From the QC of the Extract traces (`cells_pass2.tsv`, last frame): cells passing QC, false cells passing QC,
    and the false cells by qc_eval's `fp_class` (dup: overlaps a matched unit's footprint; adjacent, partial,
    noise). `slots`: only these library slots (the cells inside keep)."""
    p = run / "cells_pass2.tsv"
    if not p.exists():
        return {}
    c = pd.read_csv(p, sep="\t")
    c = c[c.frame == c.frame.max()]
    if slots is not None:
        c = c[c.slot.isin(slots)]
    um = c[c.matched == 0]
    out = dict(cells_pass=int(c["pass"].sum()), false_pass=int(um["pass"].sum()))
    for k, v in um.fp_class.value_counts().items():
        out[f"false_{k}"] = int(v)
    return out


def inside(keep: np.ndarray, cy, cx) -> np.ndarray:
    """Whether each rounded centre (cy, cx) is a kept pixel of `keep` (H x W)."""
    y = np.rint(np.asarray(cy, float)).astype(int)
    x = np.rint(np.asarray(cx, float)).astype(int)
    ok = (y >= 0) & (x >= 0) & (y < keep.shape[0]) & (x < keep.shape[1])
    out = np.zeros(y.shape, bool)
    out[ok] = keep[y[ok], x[ok]] != 0
    return out


def read_keep(path: Path, run: Path) -> np.ndarray:
    """A `keep.u8` as an H x W array, its shape from the run's `keep: ... (frame WxH)` line (`run.log`)."""
    k = np.fromfile(path, np.uint8)
    m = re.search(r"^keep: .*\(frame (\d+)x(\d+)\)", (run / "run.log").read_text(), re.M)
    w, h = (int(m.group(1)), int(m.group(2))) if m else (int(np.sqrt(k.size)),) * 2
    assert w * h == k.size, f"{path}: {k.size} bytes, frame {w}x{h}"
    return k.reshape(h, w)


def score_run(label: str, run: Path, sim: Path, out_dir: Path, keep_path: Path | None = None) -> None:
    fps = read_fps(run)
    fin = pd.read_csv(run / "final.tsv", sep="\t")
    gt = pd.read_csv(run / "gt.tsv", sep="\t").set_index("gt")
    n = len(fin)
    y_all = np.fromfile(run / "dump_signed.f32", "<f4").reshape(-1, n)
    outside = {}
    keep_slots = None
    if keep_path is not None:
        keep = read_keep(keep_path, run)
        g_in = inside(keep, gt.cy.values, gt.cx.values)
        f_in = inside(keep, fin.cy.values, fin.cx.values)
        det0 = gt.detectable.values.astype(bool)
        outside = dict(
            n_det_outside=int((det0 & ~g_in).sum()), cells_outside=int((~f_in).sum()),
            matched_outside=int(((fin.matched == 1).values & ~f_in).sum()),
        )  # fmt: skip
        keep_slots = set(fin.slot[f_in])
        fin = fin[f_in]
        # A cell inside keep matched to a unit outside it is neither a hit nor a false cell.
        fin = fin[(fin.matched == 0) | g_in[fin.best_gt.clip(lower=0).values]]
        gt = gt.assign(detectable=gt.detectable.values.astype(bool) & g_in)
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
        label=label, bin=k_bin, cells=len(fin), false_cells=int((fin.matched == 0).sum()),
        duplicates=int(len(m) - len(best)), n_det=int(det.sum()),
        recall=float(det[best.best_gt.values].sum() / det.sum()),
    )  # fmt: skip
    summary.update(outside)
    summary.update(cost(run))
    summary.update(qc_counts(run, keep_slots))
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
        label, run, sim, *keep = spec.split("=")
        score_run(label, Path(run), Path(sim), out, Path(keep[0]) if keep else None)
    return 0


def fmt(x, d=3):
    return "–" if x is None or (isinstance(x, float) and not np.isfinite(x)) else f"{x:.{d}f}"


def cmd_report(a) -> int:
    out = Path(a.out_dir)
    runs = {p.name[: -len(".run.json")]: json.loads(p.read_text()) for p in sorted(out.glob("*.run.json"))}
    recs = sorted({lab.rsplit("_", 1)[0] for lab in runs})
    order = sorted({lab.rsplit("_", 1)[1] for lab in runs}, key=lambda v: (v != a.base_variant, v))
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


LABEL_RE = re.compile(r"^(?P<fam>.+)_s(?P<seed>\d+)_(?P<var>[a-z0-9]+)$")

# Paired metrics: name -> (column header, decimals).
PAIRED = {
    "d_recall": ("Δ recall", 3),
    "d_false": ("Δ false cells", 1),
    "d_false_share": ("Δ false share, pp", 2),
    "d_false_pass": ("Δ false cells passing QC", 1),
    "rel_noise": ("noise / amp change", 3),
    "d_det_lt25": ("Δ detected < 0.25", 3),
    "d_det_25_50": ("Δ detected 0.25–0.5", 3),
    "d_det_ge50": ("Δ detected ≥ 0.5", 3),
    "d_r_common": ("Δ median r (common)", 4),
    "amp_lt25": ("amp ratio < 0.25", 3),
    "wall_ratio": ("wall base / arm", 2),
    "cpu_ratio": ("CPU base / arm", 2),
    "rss_ratio": ("peak RSS base / arm", 2),
}


def pair_metrics(out: Path, base: str, lab: str) -> dict:
    """Paired differences of run `lab` against run `base` (labels of `score`), on the units matched in both for the
    trace and event metrics. `rel_noise` is the ratio of the median noise / amplitude over the common units, minus 1;
    `d_det_*` the change of the share of events of that size bin at least 3 noise SD tall."""
    Rb, Rk = (json.loads((out / f"{x}.run.json").read_text()) for x in (base, lab))
    eb, ek = (pd.read_csv(out / f"{x}.events.tsv", sep="\t") for x in (base, lab))
    cb, ck = (pd.read_csv(out / f"{x}.cells.tsv", sep="\t") for x in (base, lab))
    common = sorted(set(cb.unit) & set(ck.unit))
    j = eb[eb.unit.isin(common)].merge(ek[ek.unit.isin(common)], on=["unit", "ev"], suffixes=("_b", "_k"))
    j["bin"] = pd.cut(j.size_b, SIZE_BINS, labels=SIZE_LABELS, right=False)
    sd = j.groupby("unit")[["sd_b", "sd_k"]].first()
    m = dict(
        d_recall=Rk["recall"] - Rb["recall"],
        d_false=Rk["false_cells"] - Rb["false_cells"],
        d_false_share=100 * (Rk["false_cells"] / Rk["cells"] - Rb["false_cells"] / Rb["cells"]),
        rel_noise=sd.sd_k.median() / sd.sd_b.median() - 1,
        d_r_common=ck[ck.unit.isin(common)].r.median() - cb[cb.unit.isin(common)].r.median(),
    )
    if "false_pass" in Rb and "false_pass" in Rk:
        m["d_false_pass"] = Rk["false_pass"] - Rb["false_pass"]
    for key, lb in zip(("lt25", "25_50", "ge50"), SIZE_LABELS):
        q = j[j.bin == lb]
        m[f"d_det_{key}"] = (q.amp_k >= K_DET * q.sd_k).mean() - (q.amp_b >= K_DET * q.sd_b).mean()
        if key == "lt25":
            m["amp_lt25"] = q.amp_k.sum() / q.amp_b.sum()
    for k, r in (("wall_s", "wall_ratio"), ("cpu_s", "cpu_ratio"), ("rss_gb", "rss_ratio")):
        if k in Rb and k in Rk:
            m[r] = Rb[k] / Rk[k]
    return m


def mean_ci(x: list[float]) -> tuple[float, float, int]:
    """Mean and the half-width of its 95 % t confidence interval."""
    from scipy import stats

    a = np.asarray([v for v in x if np.isfinite(v)], float)
    if a.size < 2:
        return (float(a.mean()) if a.size else np.nan), np.nan, int(a.size)
    return float(a.mean()), float(stats.t.ppf(0.975, a.size - 1) * a.std(ddof=1) / np.sqrt(a.size)), int(a.size)


def cmd_paired(a) -> int:
    out = Path(a.out_dir)
    labs = {}
    for p in sorted(out.glob("*.run.json")):
        mm = LABEL_RE.match(p.name[: -len(".run.json")])
        if mm:
            labs.setdefault((mm["fam"], mm["var"]), {})[int(mm["seed"])] = mm.group(0)
    rows, per_seed = [], []
    for pair in a.pair:
        bv, kv = pair.split(":")
        for fam in sorted({f for f, _ in labs}):
            B, K = labs.get((fam, bv), {}), labs.get((fam, kv), {})
            seeds = sorted(set(B) & set(K))
            if not seeds:
                continue
            ms = {s: pair_metrics(out, B[s], K[s]) for s in seeds}
            for s in seeds:
                per_seed.append(dict(family=fam, base=bv, arm=kv, seed=s, **ms[s]))
            row = [fam, f"{bv} → {kv}", ",".join(map(str, seeds))]
            for k, (_, d) in PAIRED.items():
                mu, hw, n = mean_ci([ms[s].get(k, np.nan) for s in seeds])
                row.append("–" if not np.isfinite(mu) else (f"{mu:+.{d}f}" if k.startswith(("d_", "rel")) else f"{mu:.{d}f}") + (f" ± {hw:.{d}f}" if np.isfinite(hw) else ""))  # fmt: skip
            rows.append(row)
    hdr = ["recording", "arms", "seeds"] + [h for h, _ in PAIRED.values()]
    lines = ["| " + " | ".join(hdr) + " |", "|" + "---|" * len(hdr)] + ["| " + " | ".join(r) + " |" for r in rows]
    text = "\n".join(lines)
    print(text)
    if a.md:
        Path(a.md).write_text(text + "\n")
    if a.tsv:
        pd.DataFrame(per_seed).to_csv(a.tsv, sep="\t", index=False)
    return 0


def block_mean(A: sp.csr_matrix, h: int, w: int, k: int) -> sp.csr_matrix:
    """Footprints (cells x h·w pixels) as the mean of each k x k block, on the (h // k) x (w // k) grid (a partial last
    row or column dropped, as `bin_sim.py` and `qc_eval --bin` do)."""
    if k == 1:
        return A
    hb, wb = h // k, w // k
    y, x = np.divmod(np.arange(h * w), w)
    ok = (y < hb * k) & (x < wb * k)
    P = sp.csr_matrix((np.full(ok.sum(), 1.0 / (k * k)), (np.flatnonzero(ok), (y[ok] // k) * wb + x[ok] // k)),
                      shape=(h * w, hb * wb))  # fmt: skip
    return (A @ P).tocsr()


def match(A: sp.csr_matrix, B: sp.csr_matrix) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Hungarian match on whole-frame footprint Pearson r (`lookback_settled.agreement`): rows of A, rows of B, r."""
    from scipy.optimize import linear_sum_assignment

    N = A.shape[1]

    def mom(X):
        m = np.asarray(X.sum(1)).ravel() / N
        return m, np.sqrt(np.maximum(np.asarray(X.multiply(X).sum(1)).ravel() / N - m * m, 0)) + 1e-12

    (ma, sa), (mb, sb) = mom(A), mom(B)
    R = (np.asarray((A @ B.T).todense()) / N - np.outer(ma, mb)) / np.outer(sa, sb)
    ri, ci = linear_sum_assignment(-R)
    return ri, ci, R[ri, ci]


def read_export(path: Path) -> tuple:
    """The app's `cala-export.npz` as a workshop library: (height, width, footprints CSR on the export grid, traces
    frames x cells, the file). Negative footprint values are clipped as in `lookback_settled.to_csr`."""
    z = np.load(path)
    h, w = (int(v) for v in z["fov_shape"])
    st, px, val = z["footprint_starts"], z["footprint_pixels"], z["footprint_values"]
    rows = np.repeat(np.arange(len(st) - 1), np.diff(st))
    A = sp.csr_matrix((np.maximum(val, 0), (rows, px)), shape=(len(st) - 1, h * w))
    return h, w, A, z["traces"].T, path


def cmd_workshop(a) -> int:
    """Agreement of the workshop runs with Minian and with each other, every library on Minian's grid binned to the
    coarsest run's (footprints are block means, so a footprint r compares like with like)."""
    import zarr

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import lookback_settled as LS

    runs = dict(r.split("=", 1) for r in a.run)
    libs = {}
    for name, d in runs.items():
        if d.endswith(".npz"):
            libs[name] = read_export(Path(d))
            continue
        h, w, ids, cells, _ = M.read_library(Path(d) / "footprints.bin")
        fin = pd.read_csv(Path(d) / "final.tsv", sep="\t")
        tr = np.fromfile(Path(d) / "dump_trace.f32", "<f4").reshape(-1, len(fin))
        order = [int(np.flatnonzero(fin.id.values == c)[0]) for c in ids]
        libs[name] = (h, w, LS.to_csr(cells, h * w), tr[:, order], Path(d))
    H = max(v[0] for v in libs.values())
    W = max(v[1] for v in libs.values())
    k_out = max(round(W / v[1]) for v in libs.values())
    mini = block_mean(LS.read_minian(Path(a.minian), H * W, W), H, W, k_out)
    C = np.asarray(zarr.open(str(Path(a.minian) / "C.zarr"), mode="r")["C"], dtype=np.float64)
    on_grid = {n: block_mean(v[2], v[0], v[1], k_out // round(W / v[1])) for n, v in libs.items()}
    print(f"grid {W // k_out} px; Minian units {mini.shape[0]}\n")
    print("| run | cells | cells passing QC | matched Minian r ≥ .5 | r ≥ .7 | median footprint r (≥ .5) | "
          "median trace r with Minian C (≥ .5) | wall s | CPU s |")  # fmt: skip
    print("|---|---|---|---|---|---|---|---|---|")
    for n, (h, w, A, tr, d) in libs.items():
        ri, ci, r = match(on_grid[n], mini)
        ok5 = r >= 0.5
        T = min(tr.shape[0], C.shape[1])
        trr = [np.corrcoef(tr[:T, i], C[j, :T])[0, 1] for i, j in zip(ri[ok5], ci[ok5])]
        qc = {"cells_pass": int(np.load(d)["qc_pass"].sum())} if d.suffix == ".npz" else qc_counts(d)
        c = {} if d.suffix == ".npz" else cost(d)
        print(f"| {n} | {A.shape[0]} | {qc.get('cells_pass', '–')} | {int(ok5.sum())} | {int((r >= 0.7).sum())} | "
              f"{np.median(r[ok5]):.3f} | {np.nanmedian(trr):.3f} | {fmt(c.get('wall_s'), 0)} | {fmt(c.get('cpu_s'), 0)} |")  # fmt: skip
    print("\n| pair | cells | matched r ≥ .5 | r ≥ .7 | median footprint r (≥ .5) | median trace r (≥ .5) |")
    print("|---|---|---|---|---|---|")
    names = list(libs)
    for i, x in enumerate(names):
        for y in names[i + 1 :]:
            ri, ci, r = match(on_grid[x], on_grid[y])
            ok5 = r >= 0.5
            tx, ty = libs[x][3], libs[y][3]
            T = min(tx.shape[0], ty.shape[0])
            trr = [np.corrcoef(tx[:T, p], ty[:T, q])[0, 1] for p, q in zip(ri[ok5], ci[ok5])]
            print(f"| {x} vs {y} | {on_grid[x].shape[0]} / {on_grid[y].shape[0]} | {int(ok5.sum())} | "
                  f"{int((r >= 0.7).sum())} | {np.median(r[ok5]):.3f} | {np.nanmedian(trr):.3f} |")  # fmt: skip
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
    q = sub.add_parser("paired")
    q.add_argument("out_dir")
    q.add_argument("--pair", action="append", required=True, help="BASE:ARM variants, e.g. b1:b2 (repeatable)")
    q.add_argument("--md")
    q.add_argument("--tsv", help="per-seed paired metrics")
    w = sub.add_parser("workshop")
    w.add_argument("--minian", required=True, help="Minian output directory (A.zarr, C.zarr)")
    w.add_argument("--run", action="append", required=True, help="NAME=RUN (qc_eval real ... --dump, or an app cala-export.npz)")
    a = p.parse_args(argv)
    return {"score": cmd_score, "report": cmd_report, "paired": cmd_paired, "workshop": cmd_workshop}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
