"""Scores the persistent-basis emulation of `basis_probe` (SVD track, gate M0).

  svd_m0.py PROBE_DIR RUN_DIR [--zarr GROUND_TRUTH.zarr] [--hours 1 --fps 30]

PROBE_DIR is `basis_probe`'s output (windows.tsv, compactions.tsv, final.tsv,
basis_<start>_<cap>.bin) on RUN_DIR's `qc_eval --frames-out` dump; RUN_DIR also
holds the plain factor dump (`factors/`), the final footprints (`footprints.bin`)
and, for a sim, gt.tsv. Prints one block per measure and writes summary.tsv
(one line per configuration) to PROBE_DIR.

Measures (configuration = basis start window : rank cap, 0 = none):
1. rank accrual: R per tile at the last window, its growth per window over the
   last half of the windows, and R extrapolated to `hours` at `fps` (linear in
   the late growth; and a power law fitted per tile), dense against sparse tiles
   (top and bottom quartile of final cells whose peak lies in the tile);
2. compaction: compactions per tile, windows between them, and what they dropped;
3. footprint energy: share of each footprint inside a span, cells with >= 80 %
   of their energy in one tile (svd/proto/factor_probe.py's b3 and b2);
4. fidelity: per window, the leftover share of the frame energy and of the lag-1
   energy outside the persistent basis (at the end of the run) against the same
   for the window's own factors;
5. cost: bytes per 1000 frames (float32) and the update's single-thread time
   against the window SVD's.
"""

import csv
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

WINDOW = 600


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def tsv(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f, delimiter="\t"))


def q(v, qs=(0.1, 0.5, 0.9)):
    v = np.asarray(v, float)
    return " / ".join(f"{x:.3f}" for x in np.quantile(v, qs)) if len(v) else "-"


def read_basis(path):
    b = path.read_bytes()
    (n,) = struct.unpack_from("<I", b, 0)
    at, out = 4, []
    for _ in range(n):
        x0, y0, w, h, r = struct.unpack_from("<5I", b, at)
        at += 20
        u = np.frombuffer(b, "<f4", w * h * r, at).reshape(w * h, r).astype(np.float64)
        at += 4 * w * h * r
        out.append(dict(x0=x0, y0=y0, w=w, h=h, u=u))
    return out


def read_window(path):
    """Plain-tile factor file (CALAFAC2): per tile the spatial factors."""
    b = path.read_bytes()
    n = struct.unpack_from("<I", b, 24)[0]
    at, out = 44, []
    for _ in range(n):
        (ln,) = struct.unpack_from("<I", b, at)
        tb = b[at + 4 : at + 4 + ln]
        at += 4 + ln
        x0, y0, w, h, rank, frames, _ = struct.unpack_from("<7I", tb, 4)
        p = w * h
        o = 48 + 4 * p * 3
        sp = np.frombuffer(tb, "<f4", p * rank, o).reshape(p, rank).astype(np.float64)
        tm = np.frombuffer(tb, "<f4", frames * rank, o + 4 * p * rank).reshape(frames, rank)
        out.append(dict(sp=sp, tm=tm, frames=frames))
    return out


def orth(a):
    if a.shape[1] == 0:
        return a
    qm, r = np.linalg.qr(a)
    keep = np.abs(np.diag(r)) > 1e-9 * max(1e-30, np.abs(np.diag(r)).max())
    return qm[:, keep]


def lag1(v):
    v = v - v.mean()
    return (v[1:] * v[:-1]).sum() / max((v * v).sum(), 1e-30)


def read_footprints(path):
    with path.open("rb") as f:
        assert f.read(8) == b"CALAFP01"
        hgt, wd, n = struct.unpack("<III", f.read(12))
        cells = []
        for _ in range(n):
            _, kpx = struct.unpack("<II", f.read(8))
            pix = np.frombuffer(f.read(4 * kpx), "<u4").astype(np.int64)
            raw = np.frombuffer(f.read(4 * kpx), "<f4").astype(np.float64)
            filt = np.frombuffer(f.read(4 * kpx), "<f4").astype(np.float64)
            cells.append((pix, raw, filt))
    return wd, cells


def tile_vectors(grid, wd, pix, val):
    """The footprint as a vector of the tile holding >= 80 % of its energy."""
    py, px = pix // wd, pix % wd
    e = (val**2).sum()
    if e <= 0:
        return None
    for k, g in enumerate(grid):
        m = (px >= g["x0"]) & (px < g["x0"] + g["w"]) & (py >= g["y0"]) & (py < g["y0"] + g["h"])
        if (val[m] ** 2).sum() >= 0.8 * e:
            a = np.zeros(g["w"] * g["h"])
            a[(py[m] - g["y0"]) * g["w"] + (px[m] - g["x0"])] = val[m]
            return k, a
    return None


def main():
    probe, run = Path(sys.argv[1]), Path(sys.argv[2])
    hours, fps = float(arg("--hours", 1)), float(arg("--fps", 30))
    horizon = hours * 3600 * fps / WINDOW  # windows
    rows = tsv(probe / "windows.tsv")
    comps = tsv(probe / "compactions.tsv")
    final = {(r["config"], int(r["tile"]), int(r["win"])): r for r in tsv(probe / "final.tsv")}
    configs = list(dict.fromkeys(r["config"] for r in rows))
    by = defaultdict(list)
    for r in rows:
        by[r["config"]].append(r)
    n_win = 1 + max(int(r["win"]) for r in rows)
    first = configs[0]
    grid = read_basis(probe / f"basis_{first.replace(':', '_')}.bin")
    nt = len(grid)
    print(f"# {run.name}: {n_win} windows of {WINDOW} frames, {nt} tiles; horizon {hours} h at {fps} fps = {horizon:.0f} windows")

    # Cells per tile (peak pixel) from the final footprints.
    wd, cells = read_footprints(run / "footprints.bin")
    per_tile = np.zeros(nt, int)
    for pix, raw, _ in cells:
        p = pix[np.argmax(raw)]
        y, x = p // wd, p % wd
        for k, g in enumerate(grid):
            if g["x0"] <= x < g["x0"] + g["w"] and g["y0"] <= y < g["y0"] + g["h"]:
                per_tile[k] += 1
    full = np.array([g["w"] * g["h"] == max(gg["w"] * gg["h"] for gg in grid) for g in grid])
    dense = full & (per_tile >= np.quantile(per_tile[full], 0.75))
    sparse = full & (per_tile <= np.quantile(per_tile[full], 0.25))
    print(f"final cells {len(cells)}; per full tile q10/50/90 {q(per_tile[full])}; dense tiles (>= {np.quantile(per_tile[full], 0.75):.0f} cells) {dense.sum()}, sparse (<= {np.quantile(per_tile[full], 0.25):.0f}) {sparse.sum()}")

    summary = []
    print("\n## 1. rank accrual (R per tile after the last window; growth = directions added per window over the last half)")
    print("config | windows | R q50 / p90 / max (all) | R p50/p90 dense | R p50/p90 sparse | growth p50/p90 | R@horizon linear p50/p90 | R@horizon power p50/p90 | ref rank mean | compactions")
    for c in configs:
        rs = by[c]
        start = min(int(r["win"]) for r in rs)
        R = np.zeros((nt, n_win)) * np.nan
        added = np.zeros((nt, n_win)) * np.nan
        rraw = np.zeros((nt, n_win)) * np.nan  # rank before compaction (= r_before + added)
        for r in rs:
            k, w = int(r["tile"]), int(r["win"])
            R[k, w] = int(r["r_after"])
            added[k, w] = int(r["added"])
            rraw[k, w] = int(r["r_before"]) + int(r["added"])
        wins = np.arange(start, n_win)
        nw = len(wins)
        late = wins[nw // 2 :]
        growth = np.nanmean(added[:, late], axis=1)
        r_end = R[:, -1]
        lin = r_end + growth * max(0.0, horizon - nw)
        pw = np.zeros(nt)
        for k in range(nt):
            # Uncapped growth path: cumulative additions.
            cum = np.nancumsum(added[k, wins])
            x = np.arange(1, nw + 1)
            m = cum > 0
            if m.sum() >= 3:
                b, a = np.polyfit(np.log(x[m]), np.log(cum[m]), 1)
                pw[k] = np.exp(a) * horizon**b
            else:
                pw[k] = cum[-1]
        ncomp = sum(1 for x in comps if x["config"] == c)
        ref_rank = np.mean([int(r["r_pass"]) for r in rs])
        print(
            f"{c} | {nw} | {np.median(r_end):.0f} / {np.quantile(r_end, 0.9):.0f} / {r_end.max():.0f} | "
            f"{np.median(r_end[dense]):.0f}/{np.quantile(r_end[dense], 0.9):.0f} | {np.median(r_end[sparse]):.0f}/{np.quantile(r_end[sparse], 0.9):.0f} | "
            f"{np.median(growth):.2f} / {np.quantile(growth, 0.9):.2f} | {np.median(lin):.0f} / {np.quantile(lin, 0.9):.0f} | "
            f"{np.median(pw):.0f} / {np.quantile(pw, 0.9):.0f} | {ref_rank:.1f} | {ncomp}"
        )
        mean_by_win = np.nanmean(rraw, axis=0)
        print(f"   mean R by window (before compaction): " + " ".join(f"{v:.1f}" for v in mean_by_win[start:]))
        summary.append(dict(config=c, windows=nw, r_p50=np.median(r_end), r_p90=np.quantile(r_end, 0.9), r_max=r_end.max(),
                            r_dense_p90=np.quantile(r_end[dense], 0.9), r_sparse_p90=np.quantile(r_end[sparse], 0.9),
                            growth_p50=np.median(growth), growth_p90=np.quantile(growth, 0.9), growth_dense_p90=np.quantile(growth[dense], 0.9),
                            r_horizon_lin_p90=np.quantile(lin, 0.9), r_horizon_pow_p90=np.quantile(pw, 0.9), compactions=ncomp))

    print("\n## 2. compaction (capped configurations)")
    print("config | tiles that compacted | compactions per tile p50/p90/max | windows per compaction (p10 over tiles that compacted, after the first) | alive at compaction p50/p90 | forced drops p50/p90 | signal (lag-1) dropped per compaction p50/p90/max | frame energy dropped p50/p90 | reference-factor energy lost p50/p90")
    for s in summary:
        c = s["config"]
        cs = [x for x in comps if x["config"] == c]
        if not cs:
            if c.split(":")[1] != "0":
                print(f"{c} | 0 | - | - | - | - | - | - | -")
            continue
        per = defaultdict(list)
        for x in cs:
            per[int(x["tile"])].append(int(x["win"]))
        counts = np.array([len(per.get(k, [])) for k in range(nt)])
        gaps = [np.diff(v).min() for v in per.values() if len(v) > 1]
        spans = [(n_win - v[0]) / len(v) for v in per.values()]
        f = lambda key: np.array([float(x[key]) for x in cs])
        print(
            f"{c} | {len(per)} | {np.median(counts):.0f}/{np.quantile(counts, 0.9):.0f}/{counts.max()} | "
            f"mean span {q(spans, (0.1, 0.5))}, min gap p10 {np.quantile(gaps, 0.1) if gaps else float('nan'):.1f} | "
            f"{q(f('alive'), (0.5, 0.9))} | {q(f('forced'), (0.5, 0.9))} | {q(f('signal_drop'), (0.5, 0.9, 1.0))} | "
            f"{q(f('drop_frame_energy'), (0.5, 0.9))} | {q(f('reference_loss'), (0.5, 0.9))}"
        )
        s.update(compact_tiles=len(per), compact_p90=np.quantile(counts, 0.9), windows_per_compaction_p10=np.quantile(spans, 0.1),
                 signal_drop_p90=np.quantile(f("signal_drop"), 0.9), signal_drop_max=f("signal_drop").max())

    print("\n## 4. fidelity per tile-window (after the basis start; capped configurations at the end of the run)")
    print("config | tile-windows | leftover of frame energy: reference, persistent (energy-weighted) | persistent - reference p50/p95/p99/max | lag-1 signal left: reference, persistent (lag-weighted) | difference p50/p95/p99 | windows with persistent leftover > reference + 0.005")
    for s in summary:
        c = s["config"]
        rs = by[c]
        e = np.array([float(r["y_energy"]) for r in rs])
        lg = np.array([float(r["y_lag"]) for r in rs])
        lr = np.array([float(r["leftover_ref"]) for r in rs])
        sr = np.array([float(r["signal_left_ref"]) for r in rs])
        if (c, int(rs[0]["tile"]), int(rs[0]["win"])) in final:
            lp = np.array([float(final[(c, int(r["tile"]), int(r["win"]))]["leftover_persistent_final"]) for r in rs])
            sp = np.array([float(final[(c, int(r["tile"]), int(r["win"]))]["signal_left_final"]) for r in rs])
        else:
            lp = np.array([float(r["leftover_persistent"]) for r in rs])
            sp = np.array([float(r["signal_left_persistent"]) for r in rs])
        # Hybrid: the window also keeps its local components (edge configurations).
        le = np.array([float(r.get("local_energy", 0) or 0) for r in rs])
        ll = np.array([float(r.get("local_lag", 0) or 0) for r in rs])
        lh = lp - le / np.maximum(e, 1e-30)
        sh = sp - ll / np.where(lg > 0, lg, np.inf)
        ok = e > 0
        wl = lg.clip(0)
        d = lp - lr
        ds = sp - sr
        wr = (lr * e)[ok].sum() / e[ok].sum()
        wp = (lp * e)[ok].sum() / e[ok].sum()
        sref = (sr * wl).sum() / wl.sum()
        sper = (sp * wl).sum() / wl.sum()
        print(
            f"{c} | {ok.sum()} | {wr:.4f}, {wp:.4f} | {q(d[ok], (0.5, 0.95, 0.99, 1.0))} | {sref:.4f}, {sper:.4f} | "
            f"{q(ds[wl > 0], (0.5, 0.95, 0.99))} | {(d[ok] > 0.005).mean():.4f}"
        )
        if le.any():
            dh = lh - lr
            nloc = np.mean([int(r["local"]) for r in rs])
            print(f"   hybrid (basis + {nloc:.2f} local components per tile-window): leftover {(lh * e)[ok].sum() / e[ok].sum():.4f}, "
                  f"diff p50/p95/p99 {q(dh[ok], (0.5, 0.95, 0.99))}; lag-1 left {(sh * wl).sum() / wl.sum():.4f}")
            s.update(hybrid_leftover=(lh * e)[ok].sum() / e[ok].sum(), hybrid_diff_p99=np.quantile(dh[ok], 0.99),
                     hybrid_signal_left=(sh * wl).sum() / wl.sum(), local_per_tw=nloc)
        s.update(leftover_ref=wr, leftover_pers=wp, leftover_diff_p99=np.quantile(d[ok], 0.99), signal_left_ref=sref, signal_left_pers=sper)

    print("\n## 5. cost")
    print("config | bytes per 1000 frames, f32: reference, persistent (coefficients + per-window mean/discarded/valid + new directions + local components), basis at the end (MB) | update seconds / window-SVD seconds (sum over tile-windows, single thread, interleaved)")
    ref_b = defaultdict(float)
    for r in by[first]:
        ref_b[int(r["win"])] += int(r["ref_bytes"])
    for s in summary:
        c = s["config"]
        rs = by[c]
        pb = defaultdict(float)
        rb = defaultdict(float)
        for r in rs:
            w, p = int(r["win"]), int(r["pixels"])
            pb[w] += 4 * (int(r["r_after"]) * WINDOW + 3 * p + int(r["added"]) * p + int(r.get("local", 0) or 0) * (p + WINDOW))
            rb[w] += int(r["ref_bytes"])
        ws = sorted(pb)
        per_k = lambda d: np.mean([d[w] for w in ws]) / WINDOW * 1000 / 1e6
        basis = sum(4 * g["w"] * g["h"] * g["u"].shape[1] for g in read_basis(probe / f"basis_{c.replace(':', '_')}.bin")) / 1e6
        tp = sum(float(r["secs"]) for r in rs)
        tr = sum(float(r["ref_secs"]) for r in rs)
        print(f"{c} | {per_k(rb):.1f} MB, {per_k(pb):.1f} MB, {basis:.1f} MB | {tp / tr:.2f}")
        s.update(ref_mb_per_kframe=per_k(rb), pers_mb_per_kframe=per_k(pb), basis_mb=basis, time_ratio=tp / tr)

    print("\n## 3. footprint energy inside spans (cells with >= 80 % of their energy in one tile)")
    files = sorted((run / "factors").glob("w*.fac"), key=lambda p: int(p.stem[1:]))
    wins = [read_window(p) for p in files]
    wins = [w for w in wins if w[0]["frames"] == WINDOW]
    sets = {}
    for pix, raw, filt in cells:
        for kind, val in (("run, unfiltered", raw), ("run, filtered column", filt)):
            tv = tile_vectors(grid, wd, pix, val)
            if tv:
                sets.setdefault(kind, []).append(tv)
    zarr_path = arg("--zarr")
    if zarr_path:
        import zarr

        g = zarr.open(zarr_path, "r")["ground_truth"]
        pd_, po, ps = np.asarray(g["planted/data"]), np.asarray(g["planted/offsets"]), np.asarray(g["planted/shapes"])
        starts = np.concatenate([[0], np.cumsum(ps[:, 0] * ps[:, 1])])
        off = run / "gt_offset.tsv"
        dy = dx = 0
        if off.exists():
            o = tsv(off)[0]
            dx, dy = int(round(float(o.get("dx", 0)))), int(round(float(o.get("dy", 0))))
        for u in tsv(run / "gt.tsv"):
            ui = int(u["unit"])
            hh, ww = ps[ui]
            patch = pd_[starts[ui] : starts[ui + 1]].reshape(hh, ww).astype(np.float64)
            y0p, x0p = po[ui][0] - dy, po[ui][1] - dx
            yy, xx = np.mgrid[y0p : y0p + hh, x0p : x0p + ww]
            m = (yy >= 0) & (xx >= 0) & (xx < wd)
            pix = (yy[m] * wd + xx[m]).astype(np.int64)
            tv = tile_vectors(grid, wd, pix, patch[m])
            if tv:
                k, a = tv
                a = a - a.mean()  # the preprocessing removes smooth light; a constant at least
                sets.setdefault("ground truth (constant removed)", []).append((k, a))
    for c in configs:
        start = int(c.split(":")[0])
        ws_ = wins[start:]
        U1 = [[orth(w[k]["sp"]) for k in range(nt)] for w in ws_]
        ALL = [orth(np.concatenate([w[k]["sp"] for w in ws_], axis=1)) for k in range(nt)]
        EVEN = []
        for k in range(nt):
            ev = np.concatenate([ws_[i][k]["sp"] for i in range(0, len(ws_), 2)], axis=1)
            EVEN.append(np.linalg.svd(ev, full_matrices=False)[0] if ev.shape[1] else ev)
        PB = [b["u"] for b in read_basis(probe / f"basis_{c.replace(':', '_')}.bin")]
        print(f"-- {c} ({len(ws_)} windows): footprint | cells | one window's span (median over windows) q10/50/90 | every window's span together | pooled top 16 of the even windows | persistent basis at the end | its R q10/50/90")
        for kind, vs in sets.items():
            o = []
            for k, a in vs:
                ea = (a**2).sum()
                sh = lambda U: ((U.T @ a) ** 2).sum() / ea
                o.append([np.median([sh(U1[i][k]) for i in range(len(ws_))]), sh(ALL[k]), sh(EVEN[k][:, :16]), sh(PB[k]), PB[k].shape[1]])
            o = np.array(o)
            print(f"{kind} | {len(o)} | {q(o[:, 0])} | {q(o[:, 1])} | {q(o[:, 2])} | {q(o[:, 3])} | {q(o[:, 4])}")
            for s in summary:
                if s["config"] == c:
                    tag = kind.split(",")[0].split(" ")[0]
                    if kind == "run, filtered column":
                        tag = "runfilt"
                    s[f"fp_{tag}_one_med"] = np.median(o[:, 0])
                    s[f"fp_{tag}_all_med"] = np.median(o[:, 1])
                    s[f"fp_{tag}_pool16_med"] = np.median(o[:, 2])
                    s[f"fp_{tag}_pool16_p10"] = np.quantile(o[:, 2], 0.1)
                    s[f"fp_{tag}_pers_med"] = np.median(o[:, 3])
                    s[f"fp_{tag}_pers_p10"] = np.quantile(o[:, 3], 0.1)
    keys = list(dict.fromkeys(k for s in summary for k in s))
    with open(probe / "summary.tsv", "w") as f:
        f.write("\t".join(keys) + "\n")
        for s in summary:
            f.write("\t".join(f"{s[k]:.4g}" if isinstance(s.get(k), (float, np.floating)) else str(s.get(k, "")) for k in keys) + "\n")


main()
