"""QC noise σ from the noise map vs from the trace, on replay and factor traces of one library.

usage: qc_noise_map.py RUN OUT [--sim SIMDIR] [--sessions a,b,...] [--fps F]

RUN is a qc_eval run with `--dump` and `--extract-factors` of the same final library
(`dump_{trace,signed}.f32` = Extract on the file, `dump_{trace,signed}_factors.f32` = Extract on
factors) and `cells_pass2.tsv` (model_sigma = Library::trace_noise, vif). Per cell and span
(the whole run, and each session when --sessions is given) it writes the trace statistics of
`QcConfig::trace_stats` (Python replica) under two σ rules:
  mad: σ = MAD of differences of the trace, zero pairs skipped (the app's Extract QC today);
  map: σ = the library's model trace noise (noise map propagated through the footprint).
With --sim (minisim dir holding oracle.bin) it adds the truth-derived trace noise: the MAD-of-
differences σ of the signed replay trace minus its least-squares fit on the GT traces of the
matched unit and of every GT unit within 20 px.
"""
import argparse
import os

import numpy as np
import pandas as pd

MAD = np.float32(0.6744897501960817)
SQRT2 = np.float32(np.sqrt(2.0))


def med_hi(v):
    """Rust's median_inplace: the element at len/2."""
    if v.size == 0:
        return np.nan
    return np.partition(v, v.size // 2)[v.size // 2]


def sigma_mad(x, tol):
    d = np.abs(np.diff(x))
    d = d[~((x[:-1] <= tol) & (x[1:] <= tol))]
    if d.size < 8:
        return np.float32(np.nan)
    return np.float32(med_hi(d)) / MAD / SQRT2


def sigma_all(x):
    return np.float32(med_hi(np.abs(np.diff(x)))) / MAD / SQRT2


def stats(x, sigma, event_z=4.0, smooth=None):
    """peak SNR and event count of QcConfig::trace_stats for a given σ (f32 like Rust)."""
    n = x.size
    med = np.float32(med_hi(x.copy()))
    top = min(max(n // 100, 3), n)
    tm = np.float32(np.sort(x)[n - top:].astype(np.float64).mean())
    snr = (tm - med) / sigma if sigma > 0 else np.nan
    ev = 0
    if sigma > 0 and smooth:
        ws = min(smooth | 1, n)
        h = ws // 2
        c = np.concatenate([[0.0], np.cumsum(x.astype(np.float64))])
        k = np.arange(n)
        lo_k, hi_k = np.maximum(k - h, 0), np.minimum(k + h + 1, n)
        sm = ((c[hi_k] - c[lo_k]) / (hi_k - lo_k)).astype(np.float32)
        ss = sigma / np.float32(np.sqrt(ws))
        lo, on = med + 2 * ss, med + event_z * ss
        above = sm > lo
        # maximal runs above lo whose peak exceeds on
        edges = np.diff(np.concatenate([[0], above.astype(np.int8), [0]]))
        starts, ends = np.where(edges == 1)[0], np.where(edges == -1)[0]
        for a, b in zip(starts, ends):
            if sm[a:b].max() > on:
                ev += 1
    return float(snr), ev, float(med), float(tm)


def read_oracle(path):
    with open(path, "rb") as f:
        assert f.read(8) == b"CALAORC1"
        h, w, n, t = np.frombuffer(f.read(16), "<u4")
        for _ in range(n):
            f.read(4 + 4 + 8)
            for _ in range(2):
                y0, x0, ph, pw = np.frombuffer(f.read(16), "<u4")
                f.seek(4 * int(ph) * int(pw), 1)
        c = np.frombuffer(f.read(4 * int(n) * int(t)), "<f4").reshape(int(n), int(t))
    return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("out")
    ap.add_argument("--sim")
    ap.add_argument("--sessions", default="")
    ap.add_argument("--fps", type=float, default=20.0)
    ap.add_argument("--smooth-s", type=float, default=0.25)
    a = ap.parse_args()
    run = a.run
    fin = pd.read_csv(f"{run}/final.tsv", sep="\t")
    p2 = pd.read_csv(f"{run}/cells_pass2.tsv", sep="\t").set_index("id")
    n = len(fin)
    tr = {}
    for route, suf in (("replay", ""), ("factor", "_factors")):
        c = np.fromfile(f"{run}/dump_trace{suf}.f32", "<f4")
        T = c.size // n
        tr[route] = (c.reshape(T, n), np.fromfile(f"{run}/dump_signed{suf}.f32", "<f4").reshape(T, n))
    cuts = [0] + [int(s) for s in a.sessions.split(",") if s] + [T]
    spans = [("all", 0, T)] + ([(f"s{i + 1}", cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1)] if len(cuts) > 2 else [])
    smooth = int(round(a.smooth_s * a.fps))

    truth = {}
    if a.sim:
        C = read_oracle(os.path.join(a.sim, "oracle.bin"))
        gt = pd.read_csv(f"{run}/gt.tsv", sep="\t").set_index("gt")
        sg = pd.read_csv(f"{run}/traces_signed_gt.tsv", sep="\t").set_index("id")
        gy, gx = gt.cy.values, gt.cx.values
        units = gt.unit.values
        for s in range(n):
            if not bool(fin.matched[s]):
                continue
            cid = int(fin.id[s])
            g = int(fin.best_gt[s])
            d2 = (gy - fin.cy[s]) ** 2 + (gx - fin.cx[s]) ** 2
            near = set(np.where(d2 <= 400)[0].tolist()) | {g}
            X = np.column_stack([C[units[k], :T] for k in sorted(near)] + [np.ones(T)]).astype(np.float64)
            for route in ("replay", "factor"):
                y = tr[route][1][:, s].astype(np.float64)
                beta, *_ = np.linalg.lstsq(X, y, rcond=None)
                res = (y - X @ beta).astype(np.float32)
                for name, t0, t1 in spans:
                    truth[(cid, route, name)] = float(sigma_all(res[t0:t1]))
            truth[(cid, "gt_snr")] = float(gt.snr.get(g, np.nan))
            truth[(cid, "r_signed")] = float(sg.r_signed.get(cid, np.nan))

    rows = []
    for s in range(n):
        cid = int(fin.id[s])
        ms = np.float32(p2.model_sigma.get(cid, np.nan))
        vif = float(p2.vif.get(cid, np.nan))
        for route in ("replay", "factor"):
            clip, signed = tr[route]
            for name, t0, t1 in spans:
                x = clip[t0:t1, s].astype(np.float32)
                g = signed[t0:t1, s].astype(np.float32)
                smad = sigma_mad(x, np.float32(0.0))
                r = dict(id=cid, slot=s, route=route, span=name, frames=t1 - t0,
                         matched=bool(fin.matched[s]) if "matched" in fin else np.nan,
                         model_sigma=float(ms), vif=vif,
                         sigma_mad=float(smad), sigma_signed=float(sigma_all(g)),
                         zero_frac=float((x <= 0).mean()))
                snr, ev, med, tm = stats(x, smad, smooth=smooth)
                r.update(snr_mad=snr, events_mad=ev, top_minus_med=tm - med)
                snr, ev, _, _ = stats(x, ms, smooth=smooth)
                r.update(snr_map=snr, events_map=ev)
                if truth:
                    r["sigma_truth"] = truth.get((cid, route, name), np.nan)
                    r["sigma_truth_replay"] = truth.get((cid, "replay", name), np.nan)
                    r["gt_snr"] = truth.get((cid, "gt_snr"), np.nan)
                    r["r_signed"] = truth.get((cid, "r_signed"), np.nan)
                rows.append(r)
    df = pd.DataFrame(rows)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    df.to_csv(a.out, sep="\t", index=False)
    print(f"{run}: {n} cells x {T} frames -> {a.out}")


if __name__ == "__main__":
    main()
