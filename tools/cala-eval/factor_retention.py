#!/usr/bin/env python
"""Extract on factors per ground-truth event, footprint retention, and the projected-Gram arms
(results/2026-12-05-factor-footprint-retention.md).

    factor_retention.py events OUT.tsv LABEL=RUN=SIM ...
    factor_retention.py cells OUT.tsv LABEL=RUN=SIM ...
    factor_retention.py pairs OUT.md LABEL=RUN=SIM ...
    factor_retention.py report OUT_DIR [--plot PNG] [--pairs OUT.md]

RUN is a `factor_retention.sh run` folder: one fixed library, Extract on the file (`dump_signed.f32`, "replay"),
on factors (`dump_signed_factors.f32`, "factor") and the projected-Gram arms of the probe
(`dump_signed_factors_pg{0,1,2}.f32`, guard λ 0.001, 0.1, 1: "pg0".."pg2"), with `retention.tsv` (per window and
cell: G_ii = fᵢᵀfᵢ, G̃_ii = fᵢᵀPfᵢ, and `pred`, the diagonal of (G − SQ)⁻¹(G̃ − SQ̃)) and `pairs.tsv`. SIM is the
minisim recording: `oracle.bin` (true calcium C) and `daq/ground_truth/ground_truth.zarr` (spike counts S per frame,
same unit order). A cell is a matched row of `final.tsv` (`best_gt` -> `gt.tsv` unit).

`events`: per cell the unit's spike frames are grouped into events (a gap of more than `--gap-s`, 0.5 s, starts a
new one). Each event's template is its spikes convolved with the spec's kernel (rise 0.05 s, decay 0.7 s, at the
frame rate, cut at 5 decays). One least-squares fit per cell and series, y ≈ Σ_e β_e k_e + per-window offset and
slope (the factor windows of `retention.tsv`), is made for the true calcium and for every route; the true event
size is β_e(truth)·max k_e over the cell's amplitude (mean of C's top 1 % − median), and a route's event amplitude
is β_e(route)·max k_e over replay's global scale (y_replay ≈ a·C + b over the run), so both are in truth amplitude
units. σ of a route is the SD of its fit residual over the frames where the true calcium is below 2 % of the cell's
amplitude above the window offset (`sd`), and, as a sensitivity rule, the QC estimator (MAD of first differences /
0.6745 / √2) on the same residual (`mad`). An event is detected on a route when its amplitude is at least k = 3 σ of
that route. Window activity: the cell's largest true rise over the window median, in amplitudes (quiet < 0.1, weak
0.1–0.5, strong ≥ 0.5) and its event count in the window; `r` = G̃_ii/G_ii of that window.

`cells`: per cell and route, the fit y ≈ a·C + b over the run; residual RMS over the amplitude, split at 1 s by a
zero-phase 4th-order Butterworth low-pass (fast, slow); per window class the slope of y on C within the window over
replay's global a (`weak_scale`, `strong_scale`); crosstalk: the residual regressed on the true traces of the GT
units within 20 px, `leak` = Σ |coefficient·amplitude of the unit| over a·amplitude. Per window (`cellwin` rows, in
OUT with `.win.tsv`): r, pred, activity and the local slope of each route on C.

`report`: per arm (gt110 static, gt110 motion, ctl) the per-seed values and mean ± 95 % t-CI over the seeds.

Needs numpy, scipy, pandas and zarr (the minisim venv); `--plot` also matplotlib.
"""

from __future__ import annotations

import argparse
import math
import re
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp
from scipy.signal import butter, sosfiltfilt

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M
from factors_default_score import ci

ROUTES = {
    "replay": "dump_signed.f32",
    "factor": "dump_signed_factors.f32",
    "pg0": "dump_signed_factors_pg0.f32",
    "pg1": "dump_signed_factors_pg1.f32",
    "pg2": "dump_signed_factors_pg2.f32",
}
TAU_RISE, TAU_DECAY = 0.05, 0.7  # s, the sims' `cell_activity` kernel
NB_PX = 20.0
K_DET = 3.0
MAD = 0.6744897501960817
SIZE_BINS = [0.0, 0.1, 0.25, 0.5, 1.0, np.inf]
SIZE_LABELS = ["<0.1", "0.1-0.25", "0.25-0.5", "0.5-1", ">=1"]
CLASSES = ("quiet", "weak", "strong")


def read_fps(run: Path) -> float:
    m = re.search(r"frame rate ([0-9.]+) Hz", (run / "run.log").read_text())
    return float(m.group(1)) if m else 20.0


def peak(c: np.ndarray) -> float:
    top = max(c.size // 100, 3)
    return float(np.sort(c)[-top:].mean() - np.median(c))


def activity_class(x: float) -> str:
    return "quiet" if x < 0.1 else "weak" if x < 0.5 else "strong"


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x))) if x.size else np.nan


class Run:
    def __init__(self, spec: str):
        self.label, run, sim = spec.split("=")
        self.run, self.sim = Path(run), Path(sim)
        self.fps = read_fps(self.run)
        self.fin = pd.read_csv(self.run / "final.tsv", sep="\t")
        self.gt = pd.read_csv(self.run / "gt.tsv", sep="\t").set_index("gt")
        n = len(self.fin)
        self.y = {}
        for k, f in ROUTES.items():
            p = self.run / f
            if p.exists():
                self.y[k] = np.fromfile(p, "<f4").reshape(-1, n)
        self.t = min(v.shape[0] for v in self.y.values())
        _, _, _, self.C = M.read_oracle(self.sim / "oracle.bin")
        self.ret = pd.read_csv(self.run / "retention.tsv", sep="\t")
        self.ret["r"] = self.ret.gtii / self.ret.gii
        starts = sorted(self.ret.start.unique())
        self.starts = np.array(starts + [self.t])
        self.rebuilt = set(self.ret.loc[self.ret.rebuilt == 1, "win"].unique())
        self.win_of = np.searchsorted(self.starts, np.arange(self.t), side="right") - 1

    def spikes(self):
        import zarr

        z = zarr.open(str(self.sim / "daq/ground_truth/ground_truth.zarr"), "r")["ground_truth"]
        return z["S"]

    def cells(self):
        """(slot, id, gt, unit) of the matched cells."""
        units = self.gt.unit.values
        for s in range(len(self.fin)):
            if bool(self.fin.matched[s]):
                g = int(self.fin.best_gt[s])
                yield s, int(self.fin.id[s]), g, int(units[g])


def kernel(fps: float) -> np.ndarray:
    tt = np.arange(int(5 * TAU_DECAY * fps) + 1) / fps
    return np.exp(-tt / TAU_DECAY) - np.exp(-tt / TAU_RISE)


def group_events(s: np.ndarray, gap: int) -> list[np.ndarray]:
    f = np.flatnonzero(s > 0)
    if f.size == 0:
        return []
    cut = np.flatnonzero(np.diff(f) > gap) + 1
    return np.split(f, cut)


def baseline_cols(starts: np.ndarray, t: int) -> sp.csc_matrix:
    """Per window: a constant and a centred slope."""
    rows, cols, vals = [], [], []
    for w, (s0, s1) in enumerate(zip(starts[:-1], starts[1:])):
        idx = np.arange(s0, s1)
        rows += [idx, idx]
        cols += [np.full(idx.size, 2 * w), np.full(idx.size, 2 * w + 1)]
        x = (idx - idx.mean()) / max(idx.size, 1)
        vals += [np.ones(idx.size), x]
    return sp.csc_matrix(
        (np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(t, 2 * (len(starts) - 1))
    )


def cmd_events(a) -> int:
    rows = []
    for spec in a.runs:
        R = Run(spec)
        S = R.spikes()
        t, fps = R.t, R.fps
        h = kernel(fps)
        gap = int(round(a.gap_s * fps))
        B = baseline_cols(R.starts, t)
        nb = B.shape[1]
        ret = R.ret.set_index(["id", "win"])
        routes = list(R.y)
        n_cells = 0
        for s, cid, g, u in R.cells():
            c = R.C[u, :t].astype(np.float64)
            amp_c = peak(c)
            if amp_c <= 0:
                continue
            evs = group_events(np.asarray(S[u, :t]), gap)
            if not evs:
                continue
            spk = np.asarray(S[u, :t])
            # Templates.
            tr, tc, tv, kmax = [], [], [], []
            for e, fr in enumerate(evs):
                k = np.zeros(t)
                for f0 in fr:
                    seg = h[: t - f0]
                    k[f0 : f0 + seg.size] += spk[f0] * seg
                nz = np.flatnonzero(k)
                tr.append(nz)
                tc.append(np.full(nz.size, e))
                tv.append(k[nz])
                kmax.append(k.max())
            K = sp.csc_matrix((np.concatenate(tv), (np.concatenate(tr), np.concatenate(tc))), shape=(t, len(evs)))
            X = sp.hstack([K, B]).tocsc()
            XtX = (X.T @ X).toarray()
            XtX += np.eye(XtX.shape[0]) * 1e-9 * np.trace(XtX) / XtX.shape[0]
            Y = np.column_stack([c] + [R.y[k][:t, s].astype(np.float64) for k in routes])
            beta = np.linalg.solve(XtX, X.T @ Y)
            fit = X @ beta
            res = Y - fit
            ne = len(evs)
            # Replay's global scale: the common unit of every route's amplitudes.
            yr = Y[:, 1]
            a_r = np.linalg.lstsq(np.column_stack([c, np.ones(t)]), yr, rcond=None)[0][0]
            if a_r <= 0:
                continue
            ev_c = K @ beta[:ne, 0]  # true calcium above the window offsets
            quiet = ev_c < 0.02 * amp_c
            sig = {}
            for j, k in enumerate(routes):
                e = res[quiet, j + 1]
                sig[k] = (float(np.std(e)) / a_r, float(np.median(np.abs(np.diff(e)))) / MAD / math.sqrt(2) / a_r)
            r2_truth = 1 - res[:, 0].var() / c.var()
            kmax = np.array(kmax)
            # Window activity.
            wact, wnev = {}, {}
            for w, (s0, s1) in enumerate(zip(R.starts[:-1], R.starts[1:])):
                cw = c[s0:s1]
                wact[w] = (cw.max() - np.median(cw)) / amp_c
            onsets = np.array([fr[0] for fr in evs])
            ew = R.win_of[onsets]
            for w in ew:
                wnev[w] = wnev.get(w, 0) + 1
            for e in range(ne):
                w = int(ew[e])
                row = dict(
                    run=R.label, id=cid, gt=g, gt_snr=float(R.gt.snr[g]), ev=e, onset=int(onsets[e]),
                    nspk=int(spk[evs[e]].sum()), dur=int(evs[e][-1] - evs[e][0] + 1), win=w,
                    rebuilt=int(w in R.rebuilt), wact=wact[w], wclass=activity_class(wact[w]), wnev=wnev[w],
                    size=beta[e, 0] * kmax[e] / amp_c, r2_truth=r2_truth,
                )
                if (cid, w) in ret.index:
                    rr = ret.loc[(cid, w)]
                    row.update(r=float(rr.r), pred=float(rr.pred))
                for j, k in enumerate(routes):
                    row[f"amp_{k}"] = beta[e, j + 1] * kmax[e] / a_r / amp_c
                    row[f"sd_{k}"] = sig[k][0] / amp_c
                    row[f"mad_{k}"] = sig[k][1] / amp_c
                rows.append(row)
            n_cells += 1
        print(f"{R.label}: {n_cells} cells, {sum(1 for r in rows if r['run'] == R.label)} events", file=sys.stderr)
    pd.DataFrame(rows).to_csv(a.out, sep="\t", index=False)
    return 0


def cmd_cells(a) -> int:
    rows, wrows = [], []
    for spec in a.runs:
        R = Run(spec)
        t, fps = R.t, R.fps
        lo = butter(4, 1.0, fs=fps, output="sos")
        gy, gx, units = R.gt.cy.values, R.gt.cx.values, R.gt.unit.values
        ret = R.ret.set_index(["id", "win"])
        pr = pd.read_csv(R.run / "pairs.tsv", sep="\t")
        gd = R.ret[R.ret.win == 0].set_index("id").gii
        pr["rho"] = (pr.gij / np.sqrt(pr.id_i.map(gd) * pr.id_j.map(gd))).abs()
        pr0 = pr[pr.win == 0]
        rho_max = pd.concat([pr0[["id_i", "rho"]].rename(columns={"id_i": "id"}),
                             pr0[["id_j", "rho"]].rename(columns={"id_j": "id"})]).groupby("id").rho.max()
        for s, cid, g, u in R.cells():
            c = R.C[u, :t].astype(np.float64)
            amp_c = peak(c)
            if amp_c <= 0:
                continue
            near = [k for k in np.where((gy - R.fin.cy[s]) ** 2 + (gx - R.fin.cx[s]) ** 2 <= NB_PX**2)[0] if k != g]
            nbs = np.column_stack([R.C[units[k], :t] for k in near]) if near else np.zeros((t, 0))
            nb_amp = np.array([peak(nbs[:, j]) for j in range(nbs.shape[1])])
            X = np.column_stack([c, np.ones(t)])
            a_ref = None
            wins = []
            for w, (s0, s1) in enumerate(zip(R.starts[:-1], R.starts[1:])):
                cw = c[s0:s1]
                wins.append((w, s0, s1, activity_class((cw.max() - np.median(cw)) / amp_c), (cw.max() - np.median(cw)) / amp_c))
            base = dict(run=R.label, id=cid, gt=g, gt_snr=float(R.gt.snr[g]))
            wl = {w: {} for w, *_ in wins}
            for route, Y in R.y.items():
                y = Y[:t, s].astype(np.float64)
                beta, *_ = np.linalg.lstsq(X, y, rcond=None)
                if route == "replay":
                    a_ref = beta[0]
                e = y - X @ beta
                amp = beta[0] * amp_c
                if amp <= 0 or a_ref is None or a_ref <= 0:
                    continue
                slow = sosfiltfilt(lo, e)
                r = dict(base, route=route, scale=beta[0], total=rms(e) / amp, fast=rms(e - slow) / amp, slow=rms(slow) / amp)
                if nbs.shape[1]:
                    cf, *_ = np.linalg.lstsq(np.column_stack([nbs, np.ones(t)]), e, rcond=None)
                    r["leak"] = float(np.sum(np.abs(cf[:-1] * nb_amp))) / amp
                cls_a = {k: [] for k in CLASSES}
                cls_e = {k: [] for k in CLASSES}
                for w, s0, s1, k, act in wins:
                    cw, yw = c[s0:s1], y[s0:s1]
                    cls_e[k].append(e[s0:s1])
                    if cw.std() > 0:
                        sl = np.polyfit(cw, yw, 1)[0] / a_ref
                        wl[w][route] = sl
                        if k != "quiet":
                            cls_a[k].append(sl)
                for k in CLASSES:
                    r[f"{k}_err"] = rms(np.concatenate(cls_e[k])) / amp if cls_e[k] else np.nan
                    r[f"{k}_scale"] = float(np.mean(cls_a[k])) if cls_a[k] else np.nan
                rows.append(r)
            for w, s0, s1, k, act in wins:
                wr = dict(run=R.label, id=cid, win=w, rebuilt=int(w in R.rebuilt), wclass=k, wact=act,
                          gt_snr=float(R.gt.snr[g]), rho_max=float(rho_max.get(cid, 0.0)))
                if (cid, w) in ret.index:
                    rr = ret.loc[(cid, w)]
                    wr.update(r=float(rr.r), pred=float(rr.pred))
                for route, v in wl[w].items():
                    wr[f"slope_{route}"] = v
                wrows.append(wr)
        print(f"{R.label}: cells done", file=sys.stderr)
    pd.DataFrame(rows).to_csv(a.out, sep="\t", index=False)
    pd.DataFrame(wrows).to_csv(str(a.out).replace(".tsv", ".win.tsv"), sep="\t", index=False)
    return 0


def cmd_pairs(a) -> int:
    """Test C: normalised overlap ρ = G_ij/√(G_ii G_jj) of neighbouring cells, and its projected counterpart
    ρ̃ = ½(G̃_ij + G̃_ji)/√(G̃_ii G̃_jj), per window, from `pairs.tsv` and `retention.tsv`."""
    rows = []
    for spec in a.runs:
        label, run, _ = spec.split("=")
        run = Path(run)
        pr = pd.read_csv(run / "pairs.tsv", sep="\t")
        ret = pd.read_csv(run / "retention.tsv", sep="\t")[["win", "id", "gii", "gtii"]]
        pr = pr.merge(ret.rename(columns={"id": "id_i", "gii": "gii", "gtii": "gtii"}), on=["win", "id_i"])
        pr = pr.merge(ret.rename(columns={"id": "id_j", "gii": "gjj", "gtii": "gtjj"}), on=["win", "id_j"])
        pr["rho"] = pr.gij / np.sqrt(pr.gii * pr.gjj)
        den = np.sqrt(np.clip(pr.gtii * pr.gtjj, 1e-30, None))
        pr["rho_t"] = 0.5 * (pr.gtij + pr.gtji) / den
        pr["rmin"] = np.minimum(pr.gtii / pr.gii, pr.gtjj / pr.gjj)
        pr["run"] = label
        ok = (pr.gtii > 0) & (pr.gtjj > 0) & (pr.rho.abs() >= 0.05)
        rows.append(pr[ok][["run", "win", "id_i", "id_j", "rho", "rho_t", "rmin"]])
    df = pd.concat(rows)
    df["arm"] = df.run.map(arm_of)
    lines = []
    for arm, A in df.groupby("arm"):
        lines.append(f"### {arm}\n")
        lines.append(f"pairs with |ρ| ≥ 0.05 and both G̃_ii > 0: {len(A) / A.run.nunique():.0f} per seed (pair-windows)\n")
        lines.append("| min r of the pair | pair-windows/seed | median |ρ| | median |ρ̃| | share |ρ̃| > |ρ| | median of |ρ̃| − |ρ| |")
        lines.append("|---|---|---|---|---|---|")
        A = A.assign(b=pd.cut(A.rmin, [-1, 0.1, 0.25, 0.5, 0.75, 1.01]))
        for b, B in list(A.groupby("b", observed=True)) + [("all", A)]:
            d = seed_ci(B, lambda x: (x.rho_t.abs() - x.rho.abs()).median())
            sh = seed_ci(B, lambda x: (x.rho_t.abs() > x.rho.abs()).mean())
            lines.append(f"| {b} | {len(B) / B.run.nunique():.0f} | {B.rho.abs().median():.3f} | {B.rho_t.abs().median():.3f} | "
                         f"{fmt(*sh, 2)} | {fmt(*d)} |")
        lines.append("")
    Path(a.out).write_text("\n".join(lines) + "\n")
    return 0


def arm_of(label: str) -> str:
    return re.sub(r"_s\d+$", "", label)


def fmt(m: float, h: float, d: int = 3) -> str:
    if math.isnan(m):
        return "n/a"
    return f"{m:.{d}f} ± {h:.{d}f}" if not math.isnan(h) else f"{m:.{d}f}"


def seed_ci(df: pd.DataFrame, f) -> tuple[float, float]:
    """f(run frame) per seed, then mean and 95 % t-CI over the seeds."""
    return ci([f(d) for _, d in df.groupby("run")])


def cmd_report(a) -> int:
    out = Path(a.out_dir)
    ev = pd.read_csv(out / "events.tsv", sep="\t")
    ev["arm"] = ev.run.map(arm_of)
    ev["sbin"] = pd.cut(ev["size"], SIZE_BINS, labels=SIZE_LABELS, right=False)
    cells = pd.read_csv(out / "cells.tsv", sep="\t")
    cells["arm"] = cells.run.map(arm_of)
    win = pd.read_csv(out / "cells.win.tsv", sep="\t")
    win["arm"] = win.run.map(arm_of)
    if a.drop_rebuilt:
        ev, win = ev[ev.rebuilt == 0], win[win.rebuilt == 0]
    routes = [r for r in ROUTES if f"amp_{r}" in ev]
    p = print
    for rule in ("sd", "mad"):
        for r in routes:
            ev[f"det_{rule}_{r}"] = ev[f"amp_{r}"] >= K_DET * ev[f"{rule}_{r}"]
    p("# factor_retention report\n")
    p(f"Events: {len(ev)} over {ev.groupby('run').size().size} runs; truth fit R² median {ev.r2_truth.median():.4f}. "
      f"Detection: amplitude ≥ {K_DET:g} σ of the route's own residual.\n")
    for arm, A in ev.groupby("arm"):
        p(f"## {arm}\n")
        p(f"events {len(A)}, per seed {A.groupby('run').size().tolist()}; share by window class "
          + ", ".join(f"{k} {np.mean(A.wclass == k):.3f}" for k in CLASSES) + "\n")
        p("### Per event, by true size: gain against truth (ratio of sums), factor/replay, detection (σ = SD rule)\n")
        p("| size | events/seed | replay gain | factor gain | factor/replay (sums) | median per-event ratio, both detected | "
          "det replay | det factor | both | replay only | factor only | neither |")
        p("|---|---|---|---|---|---|---|---|---|---|---|---|")
        for sb in SIZE_LABELS:
            B = A[A.sbin == sb]
            if len(B) < 10:
                continue
            g = lambda col: seed_ci(B, lambda d: d[col].sum() / d["size"].sum())
            fr = seed_ci(B, lambda d: d.amp_factor.sum() / d.amp_replay.sum())
            def med_both(d):
                m = d.det_sd_replay & d.det_sd_factor
                return float(np.median(d.amp_factor[m] / d.amp_replay[m])) if m.sum() >= 3 else np.nan
            cls = {}
            for nm, f in (("both", lambda d: (d.det_sd_replay & d.det_sd_factor).mean()),
                          ("ro", lambda d: (d.det_sd_replay & ~d.det_sd_factor).mean()),
                          ("fo", lambda d: (~d.det_sd_replay & d.det_sd_factor).mean()),
                          ("nn", lambda d: (~d.det_sd_replay & ~d.det_sd_factor).mean())):
                cls[nm] = seed_ci(B, f)
            p(f"| {sb} | {len(B) / B.run.nunique():.0f} | {fmt(*g('amp_replay'))} | {fmt(*g('amp_factor'))} | {fmt(*fr)} | "
              f"{fmt(*seed_ci(B, med_both))} | {fmt(*seed_ci(B, lambda d: d.det_sd_replay.mean()))} | "
              f"{fmt(*seed_ci(B, lambda d: d.det_sd_factor.mean()))} | {fmt(*cls['both'])} | {fmt(*cls['ro'])} | "
              f"{fmt(*cls['fo'])} | {fmt(*cls['nn'])} |")
        p("")
        p("### Per event, by size x window class: factor/replay (sums) and detection replay → factor (SD rule; MAD rule)\n")
        p("| size | window | events/seed | factor/replay | det replay → factor (SD) | det replay → factor (MAD) |")
        p("|---|---|---|---|---|---|")
        for sb in SIZE_LABELS:
            for k in CLASSES:
                B = A[(A.sbin == sb) & (A.wclass == k)]
                if len(B) < 10:
                    continue
                p(f"| {sb} | {k} | {len(B) / B.run.nunique():.0f} | "
                  f"{fmt(*seed_ci(B, lambda d: d.amp_factor.sum() / d.amp_replay.sum()))} | "
                  f"{fmt(*seed_ci(B, lambda d: d.det_sd_replay.mean()), 2)} → {fmt(*seed_ci(B, lambda d: d.det_sd_factor.mean()), 2)} | "
                  f"{fmt(*seed_ci(B, lambda d: d.det_mad_replay.mean()), 2)} → {fmt(*seed_ci(B, lambda d: d.det_mad_factor.mean()), 2)} |")
        p("")
        # Shape of the ratio among events detected on replay (no selection on the factor route).
        p("### Factor/replay amplitude ratio per event, events detected on replay (SD rule), size < 0.5\n")
        p("| window | events/seed | q05 | q25 | median | q75 | q95 | share < 0.25 | share 0.25–0.75 | share ≥ 0.75 |")
        p("|---|---|---|---|---|---|---|---|---|---|")
        for k in CLASSES + ("all",):
            B = A[(A["size"] < 0.5) & A.det_sd_replay & ((A.wclass == k) if k != "all" else True)]
            if len(B) < 10:
                continue
            q = B.amp_factor / B.amp_replay
            p(f"| {k} | {len(B) / B.run.nunique():.0f} | " + " | ".join(f"{v:.2f}" for v in q.quantile([.05, .25, .5, .75, .95]))
              + f" | {np.mean(q < 0.25):.3f} | {np.mean((q >= 0.25) & (q < 0.75)):.3f} | {np.mean(q >= 0.75):.3f} |")
        p("")
        p("### Factor/replay ratio per event with no detection filter, weak windows\n")
        p("| size | events/seed | q10 | q25 | median | q75 | q90 | share < 0.25 (per seed) | ratio of sums |")
        p("|---|---|---|---|---|---|---|---|---|")
        for lo_, hi_ in ((0.1, 0.25), (0.25, 0.5)):
            B = A[(A["size"] >= lo_) & (A["size"] < hi_) & (A.wclass == "weak")]
            q = B.amp_factor / B.amp_replay
            p(f"| {lo_}-{hi_} | {len(B) / B.run.nunique():.0f} | " + " | ".join(f"{v:.2f}" for v in q.quantile([.1, .25, .5, .75, .9]))
              + f" | {fmt(*seed_ci(B, lambda d: (d.amp_factor / d.amp_replay < 0.25).mean()))} | "
              f"{fmt(*seed_ci(B, lambda d: d.amp_factor.sum() / d.amp_replay.sum()))} |")
        p("")
        # Test A per event.
        B = A[A.r.notna() & (A.amp_replay > 0) & A.det_sd_replay]
        p("### Test A per event (detected on replay): factor/replay ratio against r = G̃ii/Gii and pred\n")
        p("| r bin | events/seed | ratio (sums) | median r | median pred |")
        p("|---|---|---|---|---|")
        B = B.assign(rbin=pd.cut(B.r, [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.01]))
        for rb, C in B.groupby("rbin", observed=True):
            p(f"| {rb} | {len(C) / C.run.nunique():.0f} | {fmt(*seed_ci(C, lambda d: d.amp_factor.sum() / d.amp_replay.sum()))} | "
              f"{C.r.median():.3f} | {C.pred.median():.3f} |")
        p("")
        # PG arms per event.
        pg = [r for r in routes if r.startswith("pg")]
        if pg:
            p("### Projected-Gram arms per event: gain against truth (ratio of sums) and detection (SD rule)\n")
            p("| size | " + " | ".join(f"{r} gain | {r} det" for r in ["replay", "factor"] + pg) + " |")
            p("|---|" + "---|---|" * (2 + len(pg)))
            for sb in SIZE_LABELS:
                B = A[A.sbin == sb]
                if len(B) < 10:
                    continue
                cells_ = []
                for r in ["replay", "factor"] + pg:
                    cells_.append(fmt(*seed_ci(B, lambda d: d[f"amp_{r}"].sum() / d["size"].sum())))
                    cells_.append(fmt(*seed_ci(B, lambda d: d[f"det_sd_{r}"].mean()), 2))
                p(f"| {sb} | " + " | ".join(cells_) + " |")
            p("")
            p("Probe algebra check, events with r > 0.5: pg0/factor amplitude (ratio of sums) against the median of 1/pred\n")
            for lo_, hi_ in ((0.5, 0.75), (0.75, 0.9), (0.9, 1.01)):
                B = A[(A.r > lo_) & (A.r <= hi_) & (A["size"] >= 0.5)]
                p(f"- r in ({lo_}, {hi_}], size ≥ 0.5: pg0/factor {fmt(*seed_ci(B, lambda d: d.amp_pg0.sum() / d.amp_factor.sum()))}, "
                  f"median 1/pred {np.median(1 / B.pred):.3f}, median 1/r {np.median(1 / B.r):.3f}")
            p("")
            p("Route σ (SD rule, median over cells, in amplitudes): " + ", ".join(
                f"{r} {A.groupby(['run', 'id'])[f'sd_{r}'].first().median():.4f}" for r in ["replay", "factor"] + pg) + "\n")
    # Cells.
    p("## Whole-trace error (mean of seeds; differences paired per cell, 95 % t-CI over seeds)\n")
    met = ["scale", "total", "fast", "slow", "weak_scale", "strong_scale", "quiet_err", "leak"]
    for arm, A in cells.groupby("arm"):
        p(f"### {arm}\n")
        w = A.pivot_table(index=["run", "id"], columns="route", values=met)
        rts = [r for r in ROUTES if (met[0], r) in w.columns]
        p("| metric | " + " | ".join(rts) + " | " + " | ".join(f"{r} − replay" for r in rts[1:]) + " |")
        p("|---|" + "---|" * (2 * len(rts) - 1))
        for m in met:
            if (m, "replay") not in w.columns:
                continue
            lvl = [np.nanmean([d[(m, r)].mean() for _, d in w.groupby(level="run")]) for r in rts]
            dif = [ci([(d[(m, r)] - d[(m, "replay")]).mean() for _, d in w.groupby(level="run")]) for r in rts[1:]]
            p(f"| {m} | " + " | ".join(f"{v:.4f}" for v in lvl) + " | " + " | ".join(fmt(*x, 4) for x in dif) + " |")
        p("")
    # Test A per cell-window.
    p("## Test A per cell-window: local slope on truth, factor over replay, against r\n")
    for arm, A in win.groupby("arm"):
        B = A[A.r.notna() & A.slope_replay.notna() & (A.slope_replay > 0.2) & (A.wclass != "quiet")].copy()
        B["ratio"] = B.slope_factor / B.slope_replay
        rho = seed_ci(B, lambda d: d[["ratio", "r"]].corr(method="spearman").iloc[0, 1])
        rho_p = seed_ci(B, lambda d: d[["ratio", "pred"]].corr(method="spearman").iloc[0, 1])
        sl = seed_ci(B, lambda d: np.polyfit(d.r, d.ratio, 1)[0])
        ic = seed_ci(B, lambda d: np.polyfit(d.r, d.ratio, 1)[1])
        slp = seed_ci(B, lambda d: np.polyfit(d.pred, d.ratio, 1)[0])
        p(f"### {arm}\n\nweak+strong windows {len(B)}; Spearman(ratio, r) {fmt(*rho)}, (ratio, pred) {fmt(*rho_p)}; "
          f"OLS ratio = {fmt(*ic)} + {fmt(*sl)}·r; slope on pred {fmt(*slp)}\n")
        Wk = B[B.wclass == "weak"]
        p("Weak windows, factor/replay local slope: quantiles 10/25/50/75/90 % " + " / ".join(
            f"{v:.2f}" for v in Wk.ratio.quantile([.1, .25, .5, .75, .9])) + "; share < 0.25 per seed "
          + fmt(*seed_ci(Wk, lambda d: (d.ratio < 0.25).mean())) + "\n")
        p("| r bin | windows/seed | ratio median | ratio mean | weak share |")
        p("|---|---|---|---|---|")
        B["rbin"] = pd.cut(B.r, [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.01])
        for rb, C in B.groupby("rbin", observed=True):
            p(f"| {rb} | {len(C) / C.run.nunique():.0f} | {C.ratio.median():.3f} | {C.ratio.mean():.3f} | {np.mean(C.wclass == 'weak'):.2f} |")
        p("")
        B3 = A[A.r.notna()].copy()
        B3["snr3"] = pd.qcut(B3.gt_snr, 3, labels=["dim", "mid", "bright"])
        p("r by truth SNR third and window class (median): " + "; ".join(
            f"{t}: " + ", ".join(f"{k} {B3[(B3.snr3 == t) & (B3.wclass == k)].r.median():.3f}" for k in CLASSES)
            for t in ["dim", "mid", "bright"]) + "\n")
        if "rho_max" in B3:
            B3["ov"] = pd.cut(B3.rho_max, [0, 0.1, 0.2, 0.4, 10])
            p("r by largest neighbour overlap max|ρ| (median, all windows; Spearman per seed " +
              fmt(*seed_ci(B3.dropna(subset=["rho_max"]), lambda d: d[["r", "rho_max"]].corr(method="spearman").iloc[0, 1])) + "): " +
              ", ".join(f"{b} {G.r.median():.3f} (n/seed {len(G) / G.run.nunique():.0f})" for b, G in B3.groupby("ov", observed=True)) + "\n")
        p("r by window class (median): " + ", ".join(f"{k} {A[A.wclass == k].r.median():.3f}" for k in CLASSES) + "\n")
    # Test C.
    if a.pairs:
        p("## Test C: normalised overlap of neighbouring cells, original against projected\n")
        p(Path(a.pairs).read_text())
    if a.plot:
        plot(ev, a.plot)
    return 0


def plot(ev: pd.DataFrame, path: str) -> None:
    """Per-event factor/replay amplitude against true size, coloured by window class: points are events detected
    on both routes; solid lines the ratio of sums per size bin over those, dashed over all events."""
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    arms = sorted(ev.arm.unique())
    fig, axes = plt.subplots(1, len(arms), figsize=(5.2 * len(arms), 4.6), sharey=True)
    axes = np.atleast_1d(axes)
    cols = {"quiet": "#4C78A8", "weak": "#F58518", "strong": "#54A24B"}
    bins = np.geomspace(0.02, 4, 16)
    for ax, arm in zip(axes, arms):
        E = ev[(ev.arm == arm) & (ev["size"] > 0.02)].copy()
        E["b"] = pd.cut(E["size"], bins)
        both = E[E.det_sd_replay & E.det_sd_factor]
        ratio = (both.amp_factor / both.amp_replay).clip(-0.5, 2.0)
        for k in CLASSES:
            m = both.wclass == k
            ax.scatter(both["size"][m], ratio[m], s=2, alpha=0.12, color=cols[k], rasterized=True)
        for k in CLASSES:
            for D, ls, lab in ((both, "-", f"{k}, detected on both"), (E, "--", f"{k}, all events")):
                G = D[D.wclass == k].groupby("b", observed=True)
                x = G["size"].median()
                y = G.apply(lambda d: d.amp_factor.sum() / d.amp_replay.sum() if len(d) >= 20 else np.nan)
                ax.plot(x, y, ls, marker="o", color=cols[k], ms=3, lw=1.8, label=lab)
        ax.axhline(1, color="k", lw=0.8)
        ax.set_xscale("log")
        ax.set_xlabel("true event size (cell amplitudes)")
        ax.set_title(arm)
        ax.set_ylim(-0.5, 2.0)
    axes[0].set_ylabel("factor / replay event amplitude")
    axes[0].legend(loc="lower right", fontsize=7, markerscale=1)
    fig.suptitle("Extract on factors per true event: amplitude relative to replay, by the cell's activity in the window",
                 fontsize=10)
    fig.tight_layout()
    fig.savefig(path, dpi=130)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("events")
    e.add_argument("out")
    e.add_argument("runs", nargs="+")
    e.add_argument("--gap-s", type=float, default=0.5)
    c = sub.add_parser("cells")
    c.add_argument("out")
    c.add_argument("runs", nargs="+")
    r = sub.add_parser("report")
    r.add_argument("out_dir")
    r.add_argument("--plot")
    r.add_argument("--pairs")
    r.add_argument("--drop-rebuilt", action="store_true", help="leave out windows solved on rebuilt frames")
    q = sub.add_parser("pairs")
    q.add_argument("out")
    q.add_argument("runs", nargs="+")
    a = ap.parse_args()
    return {"events": cmd_events, "cells": cmd_cells, "report": cmd_report, "pairs": cmd_pairs}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
