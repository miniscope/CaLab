#!/usr/bin/env python
"""Offline screens of a sequential decision rule for cala, on `qc_eval --evidence-dump` files.

    evidence_screens.py run RUN_DIR [--sim SIM_DIR] [--fps F] [--until-s S] [--out OUT.json]
    evidence_screens.py table OUT.json ...            (markdown tables over runs)

`RUN_DIR/evidence.bin` (format: `crates/cala/src/qc/evidence.rs`) holds, for every Discover frame, each library
cell's partial coordinate `u` (group solve), `u_loc` / `u_bg` (local set without / with a background column), three
whitened misfit-mode projections, and a fixed placebo grid's coordinates. Everything below is computed from it; with
`--sim` the cells are labelled against the simulation's ground truth (`oracle.bin`) and the run's `final.tsv` /
`footprints.bin`.

Statistic and evidence (all declared before scoring):

- Block statistic over blocks of `nb` frames aligned to frame 0: `z = sum(u/v) / sqrt(kappa * sum(1/v))` over the
  block's valid frames (at least half the block). `kappa` is the variance of the placebo block statistic at
  `kappa = 1` (cell-free placebos, 1 s blocks).
- Confirmation: `log e(z) = log(1 - q + q exp(A min(z, cap) - A^2/2))`, q = 1e-4, A = 4, cap = 5; a cell is confirmed
  once the running sum from its birth reaches log(1/alpha), alpha = 0.01. Silence never removes it.
  The first design's rule (q = 0.02, cap = A, removal when the sum falls to log(beta/(1-alpha)) before reaching
  log((1-beta)/alpha), beta = 0.05) is reported beside it.
- Background shortfall: on the cell's event blocks (z >= A), `d = u_loc - u_bg` has null variance `v_bg - v_loc` and
  is independent of `u_loc` when the background column carries no light. Per event block the log likelihood ratio
  of "the light is the background column's" against "it is the cell's" is `m z_d - m^2 / 2` with `m` the block
  statistic of `u_loc` on the `d` scale; each block's term is capped at log(1/beta)/2 so one block cannot remove.
  Removed when the sum reaches log(1/beta).
- Misfit: on event blocks the block sum of the three whitened modes, scaled by the cell's own null scale (its blocks
  with |z| < 2), is N(0, I) for a consistent cell and N(0, (1 + tau) I) under the alternative, tau = (f z)^2 / 3,
  f = 0.25 (a quarter of the event's light outside the footprint's shape). Mixture e-value
  `(1 + tau)^(-3/2) exp(tau |g|^2 / (2 (1 + tau)))`, per-block cap log(1/beta)/2, removed at log(1/beta).
- Pairs (overlapping cells alive together): a block is informative when either cell's z >= A. The proportional
  direction `(a, b)` is the leading eigenvector of the earlier informative blocks' (U_i, U_j) scatter; the block's
  deviation `z_d = (b U_i - a U_j) / sqrt(kappa w' V w)`. Two-sided e-value with q_p = 0.5, capped at +-A. First
  crossing of log((1-beta)/alpha) is "two cells", of log(beta/(1-alpha)) "one cell" (merge).
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

Q_REV, A_EV, CAP_REV = 1e-4, 4.0, 5.0
Q_FIRST = 0.02
ALPHA, BETA = 0.01, 0.05
ADD_LEVELS = (0.2, 0.05, 0.01)
Q_PAIR = 0.5
MISFIT_F = 0.25
# Exploratory composite nulls, fixed after the seed 5 scores and judged on seeds 6-9 apart (not part of the declared
# gates): the misfit test treats misfit up to MISFIT_TOL of the event as consistent, the pair test a deviation from the
# fitted ratio up to PAIR_TOL of the block's vector length as "one cell".
MISFIT_TOL = 0.1
PAIR_TOL = 0.2
SILENT_Z = 2.0
# Ground truth, with the thresholds of `fp_classes.MAIN`: a cell matches a unit at footprint r >= R_MATCH; a unit's
# body is where its footprint is at least TAU of its peak; a host holds at least THETA of the cell's light.
R_MATCH, TAU, THETA = 0.7, 0.2, 0.25


# ------------------------------------------------------------------------------------------------ evidence functions


def log_e(z, q=Q_REV, a=A_EV, cap=CAP_REV):
    """Log of the one-sided e-value `1 - q + q exp(a min(z, cap) - a^2/2)`; 0 where z is NaN."""
    z = np.asarray(z, dtype=np.float64)
    zc = np.minimum(np.nan_to_num(z, nan=-np.inf), cap)
    out = np.log1p(q * np.expm1(a * zc - a * a / 2))
    return np.where(np.isnan(z), 0.0, out)


def log_e_two_sided(z, q=Q_PAIR, a=A_EV):
    """Log of `1 - q + q/2 (exp(a zc - a^2/2) + exp(-a zc - a^2/2))`, zc = z clipped to +-a."""
    zc = np.clip(np.asarray(z, dtype=np.float64), -a, a)
    return np.log(1 - q + q / 2 * (np.exp(a * zc - a * a / 2) + np.exp(-a * zc - a * a / 2)))


def first_crossing(steps, upper, lower=None):
    """(+1 | -1 | 0, index) of the first crossing of the running sum of `steps` (0: none)."""
    s = np.cumsum(steps)
    up = np.nonzero(s >= upper)[0]
    lo = np.nonzero(s <= lower)[0] if lower is not None else np.array([], int)
    iu = up[0] if up.size else np.inf
    il = lo[0] if lo.size else np.inf
    if iu == np.inf and il == np.inf:
        return 0, -1
    return (1, int(iu)) if iu < il else (-1, int(il))


# ------------------------------------------------------------------------------------------------------- the dump


class Dump:
    """`evidence.bin`, regrouped per cell id, per overlapping pair and per placebo. `until`: keep only frames before
    it; `with_pairs=False`: skip the pair series (they are scored only with ground truth)."""

    def __init__(self, path: Path, until: int | None = None, with_pairs: bool = True):
        b = path.read_bytes()
        assert b[:8] == b"CALAEV01", "not a CALAEV01 file"
        self.w, self.h = struct.unpack_from("<2I", b, 8)
        (self.diam, self.flat_sigma, self.bump_sigma, self.bump_reach, self.pl_sigma, self.pl_radius) = (
            struct.unpack_from("<6f", b, 16)
        )
        p = struct.unpack_from("<I", b, 40)[0]
        self.placebo_centres = np.frombuffer(b, "<f4", 2 * p, 44).reshape(p, 2).astype(np.float64)
        o = 44 + 8 * p
        versions = []
        self.footprints: dict[int, dict[str, tuple]] = defaultdict(dict)
        pair_dt = np.dtype([("i", "<u4"), ("j", "<u4"), ("c", "<f4")])
        cur = None
        n = len(b)
        while o < n:
            tag = b[o]
            o += 1
            if tag == ord("V"):
                _ver, fr, k = struct.unpack_from("<QQI", b, o)
                o += 20
                ids = np.frombuffer(b, "<u4", k, o).copy()
                o += 4 * k
                v = np.frombuffer(b, "<f4", 3 * k, o).reshape(3, k)
                o += 12 * k
                npairs = struct.unpack_from("<I", b, o)[0]
                o += 4
                pairs = np.frombuffer(b, pair_dt, npairs, o)
                o += 12 * npairs
                pv = np.frombuffer(b, "<f4", p, o)
                o += 4 * p
                cur = dict(ids=ids, v=v, pairs=pairs, pv=pv, t=[], off=[])
                versions.append(cur)
            elif tag == ord("F"):
                t = struct.unpack_from("<Q", b, o)[0]
                o += 8
                if until is None or t < until:
                    cur["t"].append(t)
                    cur["off"].append(o)
                o += 4 * (6 * len(cur["ids"]) + p)
            elif tag in (ord("B"), ord("D"), ord("E")):
                fr, cid, cy, cx, m = struct.unpack_from("<QIffI", b, o)
                o += 24
                idx = np.frombuffer(b, "<u4", m, o).astype(np.int64)
                o += 4 * m
                val = np.frombuffer(b, "<f4", m, o).astype(np.float64)
                o += 4 * m
                self.footprints[cid][chr(tag)] = (fr, cy, cx, idx, val)
            else:
                raise ValueError(f"unknown record {tag} at {o - 1}")
        self._b = b
        self.versions = [x for x in versions if x["t"]]
        self.n_placebo = p
        self._regroup(with_pairs)

    def _rows(self, ver):
        k, p = len(ver["ids"]), self.n_placebo
        rec = 6 * k + p
        arr = np.empty((len(ver["off"]), rec), np.float32)
        for r, off in enumerate(ver["off"]):
            arr[r] = np.frombuffer(self._b, "<f4", rec, off)
        return arr[:, : 6 * k].reshape(-1, k, 6), arr[:, 6 * k :]

    def _regroup(self, with_pairs: bool):
        cells = defaultdict(list)
        pairs = defaultdict(list)
        pt, pu, pv = [], [], []
        for vi_, ver in enumerate(self.versions):
            t = np.asarray(ver["t"], np.int64)
            rows, plac = self._rows(ver)
            ids, v = ver["ids"], ver["v"]
            for s, cid in enumerate(ids):
                cells[int(cid)].append((t, rows[:, s, :], v[:, s]))
            for i, j, c in (ver["pairs"] if with_pairs else ()):
                a, bb = int(ids[i]), int(ids[j])
                key = (a, bb) if a < bb else (bb, a)
                ui, uj = rows[:, i, 0], rows[:, j, 0]
                vi, vj = float(v[0, i]), float(v[0, j])
                if a > bb:
                    ui, uj, vi, vj = uj, ui, vj, vi
                pairs[key].append((t, ui, uj, vi, vj, float(c), vi_))
            pt.append(t)
            pu.append(plac)
            pv.append(np.broadcast_to(ver["pv"], plac.shape))
        self.cells = {}
        for cid, parts in cells.items():
            t = np.concatenate([x[0] for x in parts])
            r = np.concatenate([x[1] for x in parts]).astype(np.float64)
            v = np.concatenate([np.broadcast_to(x[2], (len(x[0]), 3)) for x in parts]).astype(np.float64)
            self.cells[cid] = dict(t=t, u=r[:, 0], uloc=r[:, 1], ubg=r[:, 2], m=r[:, 3:6], v=v[:, 0],
                                   vloc=v[:, 1], vbg=v[:, 2])
        self.pairs = {}
        for key, parts in pairs.items():
            t = np.concatenate([x[0] for x in parts])
            ui = np.concatenate([x[1] for x in parts]).astype(np.float64)
            uj = np.concatenate([x[2] for x in parts]).astype(np.float64)
            V = np.concatenate([np.broadcast_to(np.array([x[3], x[4], x[5]]), (len(x[0]), 3)) for x in parts])
            ver = np.concatenate([np.full(len(x[0]), x[6]) for x in parts])
            self.pairs[key] = dict(t=t, ui=ui, uj=uj, V=V.astype(np.float64), ver=ver)
        self.placebo_t = np.concatenate(pt) if pt else np.zeros(0, np.int64)
        self.placebo_u = np.concatenate(pu).astype(np.float64) if pu else np.zeros((0, self.n_placebo))
        self.placebo_v = np.concatenate(pv).astype(np.float64) if pv else np.zeros((0, self.n_placebo))
        self.frames = int(self.placebo_t.max()) + 1 if self.placebo_t.size else 0
        del self._b

    def last_footprint(self, cid):
        f = self.footprints[cid]
        return f.get("E") or f.get("D") or f.get("B")


# ------------------------------------------------------------------------------------------------- block statistics


def block_sums(t, x, nb, weights=None):
    """Per block (frame // nb): sum of x (times weights) and frame count over finite samples."""
    ok = np.isfinite(x)
    if weights is not None:
        ok &= np.isfinite(weights)
    blk = t[ok] // nb
    if blk.size == 0:
        return np.zeros(0, np.int64), np.zeros(0), np.zeros(0)
    b0 = blk.min()
    xs = x[ok] * (weights[ok] if weights is not None else 1.0)
    s = np.bincount(blk - b0, xs)
    c = np.bincount(blk - b0)
    idx = np.arange(b0, b0 + len(s))
    return idx, s, c


# Baseline of a coordinate: the median of its block means over the previous BASELINE_S seconds (at least
# BASELINE_MIN earlier blocks), so a static offset or slow drift at a spot is not read as events. None: no baseline
# (the statistic as first written). Set by `run --baseline`.
BASELINE_S: float | None = 60.0
BASELINE_MIN = 3
_FPS = 20.0


def causal_baseline(idx, mean, nb=None):
    """Per block: median of `mean` over earlier blocks within BASELINE_S (NaN with fewer than BASELINE_MIN); zeros
    when no baseline is used."""
    if BASELINE_S is None:
        return np.zeros(len(mean))
    win = max(1, int(round(BASELINE_S * _FPS / (nb or _NB))))
    out = np.full(len(mean), np.nan)
    lo = 0
    for k in range(len(mean)):
        while idx[lo] < idx[k] - win:
            lo += 1
        prev = mean[lo:k]
        prev = prev[np.isfinite(prev)]
        if prev.size >= BASELINE_MIN:
            out[k] = np.median(prev)
    return out


_NB = 20


def block_z(t, u, v, nb, kappa=1.0):
    """Block statistic `sum((u - b)/v) / sqrt(kappa sum(1/v))` (b: the causal baseline) and the block indices;
    blocks with < nb/2 valid frames, or without a baseline yet, dropped."""
    ok = np.isfinite(u) & np.isfinite(v) & (v > 0)
    idx, s1, c = block_sums(t[ok], u[ok] / v[ok], nb)
    _, s2, _ = block_sums(t[ok], 1.0 / v[ok], nb)
    keep = c >= nb / 2
    idx, s1, s2 = idx[keep], s1[keep], s2[keep]
    b = causal_baseline(idx, s1 / s2, nb)
    s1 = s1 - b * s2
    with np.errstate(invalid="ignore", divide="ignore"):
        z = s1 / np.sqrt(kappa * s2)
    keep = np.isfinite(z)
    return idx[keep], z[keep], s1[keep], s2[keep]


# ------------------------------------------------------------------------------------------------------- the null


def cell_free_placebos(d: Dump, gt_units=None):
    """Placebo indices clear of every cell the run ever had (light >= TAU of its peak within the placebo radius
    plus half a cell diameter), and, with ground truth, also clear of every GT unit (dim ones included; patches in
    cala's frame)."""
    pc = d.placebo_centres
    reach = d.pl_radius + 0.5 * d.diam
    blocked = np.zeros(len(pc), bool)
    for cid in d.footprints:
        _fr, _cy, _cx, idx, val = d.last_footprint(cid)
        if val.size == 0 or val.max() <= 0:
            continue
        m = val >= TAU * val.max()
        ys, xs = idx[m] // d.w, idx[m] % d.w
        dist = np.hypot(pc[:, None, 0] - ys[None, :], pc[:, None, 1] - xs[None, :]).min(axis=1)
        blocked |= dist <= reach
    lib_free = np.nonzero(~blocked)[0]
    if gt_units is None:
        return lib_free, None
    gblocked = blocked.copy()
    for u in gt_units:
        y0, x0, v = u["full"]
        if v.max() <= 0:
            continue
        ys, xs = np.nonzero(v >= TAU * v.max())
        ys, xs = ys + y0, xs + x0
        near = np.abs(pc[:, 0] - (y0 + v.shape[0] / 2)) < reach + v.shape[0]
        if not near.any():
            continue
        sel = np.nonzero(near)[0]
        dist = np.hypot(pc[sel, None, 0] - ys[None, :], pc[sel, None, 1] - xs[None, :]).min(axis=1)
        gblocked[sel[dist <= reach]] = True
    return lib_free, np.nonzero(~gblocked)[0]


def null_stats(d: Dump, sites, fps):
    """kappa per frame and at 1 s blocks, the correlation time T_B, tails and e-value calibration at the sites."""
    if len(sites) == 0:
        return {}
    t = d.placebo_t
    U, V = d.placebo_u[:, sites], d.placebo_v[:, sites]
    x = U / np.sqrt(V)
    good = np.isfinite(x)
    kappa_frame = float(np.nanvar(x))
    # Autocorrelation of the standardised coordinate, averaged over sites (frames in order).
    order = np.argsort(t)
    xs = x[order]
    xs = xs - np.nanmean(xs, axis=0)
    max_lag = int(10 * fps)
    ac = []
    for lag in range(max_lag + 1):
        a, b = xs[: len(xs) - lag], xs[lag:]
        ok = np.isfinite(a) & np.isfinite(b)
        ac.append(float((a[ok] * b[ok]).sum() / np.sqrt((a[ok] ** 2).sum() * (b[ok] ** 2).sum())))
    ac = np.array(ac)
    below = np.nonzero(ac < 0.1)[0]
    tb_frames = int(below[0]) if below.size else max_lag
    out = dict(sites=int(len(sites)), kappa_frame=kappa_frame, tb_s=tb_frames / fps,
               ac_lag1=float(ac[1]), ac_1s=float(ac[min(int(round(fps)), max_lag)]), good=float(good.mean()))
    for name, nb in (("1s", max(1, int(round(fps)))), ("tb", max(1, int(np.ceil(max(tb_frames, 1)))))):
        zs = []
        for k in range(len(sites)):
            _i, z, _a, _b = block_z(t, U[:, k], V[:, k], nb)
            zs.append(z)
        z = np.concatenate(zs)
        z = z[np.isfinite(z)]
        kappa = float(np.var(z))
        mad = float((1.4826 * np.median(np.abs(z - np.median(z)))) ** 2)
        zk = z / np.sqrt(kappa)
        out[f"kappa_{name}"] = kappa
        out[f"kappa_mad_{name}"] = mad
        out[f"blocks_{name}"] = int(z.size)
        out[f"tail4_{name}"] = float((zk > 4).mean())
        out[f"tail5_{name}"] = float((zk > 5).mean())
        out[f"mean_e_{name}"] = float(np.exp(log_e(zk)).mean())
    out["gauss_tail4"] = 3.167e-5
    out["gauss_tail5"] = 2.867e-7
    return out


def placebo_entries(d: Dump, sites, fps, kappa, hours, skip_s=0.0):
    """Per add level: the share of cell-free placebo sites whose running evidence from frame 0 ever reaches
    log(1/level), and that per hour; and the share ever confirmed (alpha)."""
    nb = max(1, int(round(fps)))
    out = {}
    lam_max = []
    keep = d.placebo_t >= skip_s * fps
    hours = hours - skip_s / 3600
    for k in sites:
        _i, z, _a, _b = block_z(d.placebo_t[keep], d.placebo_u[keep, k], d.placebo_v[keep, k], nb, kappa)
        s = np.cumsum(log_e(z))
        lam_max.append(s.max() if s.size else 0.0)
    lam_max = np.array(lam_max)
    for lv in (*ADD_LEVELS, ALPHA):
        n = int((lam_max >= np.log(1 / lv)).sum())
        out[f"{lv:g}"] = dict(sites_reached=n, share=n / max(len(sites), 1), per_site_hour=n / max(len(sites), 1) / hours)
    return out


# ------------------------------------------------------------------------------------------------- cell rules


def cell_rules(c, nb, kappa):
    """The rules on one cell's Discover series: revised confirmation, first design's SPRT, and the two
    evidence-against tests. Returns a dict of outcomes."""
    t = c["t"]
    idx, z, s1, s2 = block_z(t, c["u"], c["v"], nb, kappa)
    r = dict(blocks=int(z.size), events=int((z >= A_EV).sum()), z_max=float(np.nanmax(z)) if z.size else np.nan)
    s = np.cumsum(log_e(z))
    r["lam"] = float(s[-1]) if s.size else 0.0
    r["lam_max"] = float(s.max()) if s.size else 0.0
    r["confirmed"] = bool(r["lam_max"] >= np.log(1 / ALPHA))
    r["confirm_block"] = int(np.nonzero(s >= np.log(1 / ALPHA))[0][0]) if r["confirmed"] else -1
    side, _ = first_crossing(log_e(z, q=Q_FIRST, cap=A_EV), np.log((1 - BETA) / ALPHA), np.log(BETA / (1 - ALPHA)))
    r["first_design"] = {1: "confirmed", -1: "removed", 0: "undecided"}[side]
    # Event blocks.
    ev = z >= A_EV
    cap = np.log(1 / BETA) / 2
    # Background shortfall on the local system.
    vd = c["vbg"] - c["vloc"]
    dlt = c["uloc"] - c["ubg"]
    ok = np.isfinite(dlt) & np.isfinite(vd) & (vd > 0)
    bi, ds1, dc = block_sums(t[ok], dlt[ok] / vd[ok], nb)
    _, ds2, _ = block_sums(t[ok], 1.0 / vd[ok], nb)
    _, us1, _ = block_sums(t[ok], c["uloc"][ok] / vd[ok], nb)
    if bi.size:
        full = dc >= nb / 2
        bi, ds1, dc, ds2, us1 = bi[full], ds1[full], dc[full], ds2[full], us1[full]
        ds1 = ds1 - causal_baseline(bi, ds1 / ds2) * ds2
        us1 = us1 - causal_baseline(bi, us1 / ds2) * ds2
    pos = {b: k for k, b in enumerate(bi)}
    terms, fr = [], []
    for b in idx[ev]:
        k = pos.get(b)
        if k is None or not (np.isfinite(ds1[k]) and np.isfinite(us1[k])):
            continue
        zd = ds1[k] / np.sqrt(kappa * ds2[k])
        m = us1[k] / np.sqrt(kappa * ds2[k])
        terms.append(min(m * zd - m * m / 2, cap))
        fr.append(zd / m if m > 0 else np.nan)
    terms = np.array(terms)
    r["bg_frac"] = float(np.nanmedian(fr)) if fr else np.nan
    r["bg_blocks"] = int(terms.size)
    r["bg_lam"] = float(terms.sum()) if terms.size else 0.0
    r["bg_removed"] = bool(terms.size and np.cumsum(terms).max() >= np.log(1 / BETA))
    # Misfit modes: block sums, scaled by the cell's silent blocks.
    M = c["m"]
    okm = np.all(np.isfinite(M), axis=1)
    sums = []
    for j in range(3):
        mi, ms, mc = block_sums(t[okm], M[okm, j], nb)
        if mi.size:
            full = mc >= nb / 2
            mi, ms, mc = mi[full], ms[full], mc[full]
            ms = ms - causal_baseline(mi, ms / mc) * mc
        sums.append(ms)
    G = np.stack(sums, axis=1) if sums and len(sums[0]) else np.zeros((0, 3))
    mpos = {b: k for k, b in enumerate(mi)} if sums and len(sums[0]) else {}
    silent = [mpos[b] for b, zz in zip(idx, z) if abs(zz) < SILENT_Z and b in mpos and np.isfinite(G[mpos[b]]).all()]
    if len(silent) >= 20:
        g2 = (G[silent] ** 2).sum(axis=1) / mc[silent]
        scale = float(np.mean(g2) / 3)
    else:
        scale = np.nan
    r["misfit_scale"] = scale
    terms, terms_tol, fr = [], [], []
    if np.isfinite(scale):
        for b, zz in zip(idx[ev], z[ev]):
            k = mpos.get(b)
            if k is None or not np.isfinite(G[k]).all():
                continue
            g = G[k] / np.sqrt(mc[k] * scale)
            tau = (MISFIT_F * zz) ** 2 / 3
            le = -1.5 * np.log1p(tau) + tau * float(g @ g) / (2 * (1 + tau))
            terms.append(min(le, cap))
            fr.append(np.sqrt(max(float(g @ g) - 3, 0)) / zz)
            gn = float(np.sqrt(g @ g))
            g2 = max(gn - MISFIT_TOL * zz, 0.0) ** 2
            terms_tol.append(min(-1.5 * np.log1p(tau) + tau * g2 / (2 * (1 + tau)), cap))
    terms_tol = np.array(terms_tol)
    r["misfit_tol_removed"] = bool(terms_tol.size and np.cumsum(terms_tol).max() >= np.log(1 / BETA))
    terms = np.array(terms)
    r["misfit_frac"] = float(np.median(fr)) if fr else np.nan
    r["misfit_blocks"] = int(terms.size)
    r["misfit_lam"] = float(terms.sum()) if terms.size else 0.0
    r["misfit_removed"] = bool(terms.size and np.cumsum(terms).max() >= np.log(1 / BETA))
    return r


def pair_rule(p, nb, kappa, gate="both", tol=0.0):
    """Pair accumulator over informative blocks: (final sum, first crossing, informative blocks).

    tol (exploratory): the block's deviation from the fitted ratio is shrunk towards 0 by tol times the length of the
    block's (U_i, U_j), so ratio changes up to that share count as "one cell".

    gate "either": a block counts when either cell's z >= A (the design as written). gate "both": once the ratio is
    known from blocks where both cells were active, a block counts only when the one-cell fit predicts both cells at
    A or more, so a silent neighbour (ratio near 0) is not evidence for "one cell". gate "both_v": as "both", with
    the ratio re-learned under each library version (a footprint change moves the ratio)."""
    t, ui, uj, V = p["t"], p["ui"], p["uj"], p["V"]
    pver = p.get("ver", np.zeros(len(t), int))
    ok = np.isfinite(ui) & np.isfinite(uj)
    t, ui, uj, V, pver = t[ok], ui[ok], uj[ok], V[ok], pver[ok]
    if t.size == 0:
        return 0.0, 0, 0
    blk = t // nb
    ub, inv, cnt = np.unique(blk, return_inverse=True, return_counts=True)
    Ui = np.bincount(inv, ui)
    Uj = np.bincount(inv, uj)
    Vii = np.bincount(inv, V[:, 0])
    Vjj = np.bincount(inv, V[:, 1])
    Vij = np.bincount(inv, V[:, 2])
    bver = np.zeros(len(ub), int)
    bver[inv] = pver
    full = cnt >= nb / 2
    ub, Ui, Uj, Vii, Vjj, Vij, cnt = ub[full], Ui[full], Uj[full], Vii[full], Vjj[full], Vij[full], cnt[full]
    bver = bver[full]
    Ui = Ui - causal_baseline(ub, Ui / cnt) * cnt
    Uj = Uj - causal_baseline(ub, Uj / cnt) * cnt
    full = np.isfinite(Ui) & np.isfinite(Uj)
    zi = Ui / np.sqrt(kappa * Vii)
    zj = Uj / np.sqrt(kappa * Vjj)
    S = np.zeros((2, 2))
    steps = []
    s_ver = -1
    for k in np.nonzero(full)[0]:
        x = np.array([Ui[k], Uj[k]])
        both = zi[k] >= A_EV and zj[k] >= A_EV
        if gate == "both_v" and bver[k] != s_ver:
            S = np.zeros((2, 2))
            s_ver = bver[k]
        if S.trace() == 0:
            if both or (gate == "either" and (zi[k] >= A_EV or zj[k] >= A_EV)):
                S += np.outer(x, x)
            continue
        _w, vec = np.linalg.eigh(S)
        a, b = vec[:, -1]
        Vb = np.array([[Vii[k], Vij[k]], [Vij[k], Vjj[k]]])
        if gate == "either":
            use = zi[k] >= A_EV or zj[k] >= A_EV
        else:
            # One-cell fit along (a, b): informative when it predicts both cells at A or more.
            xv = np.array([a, b])
            vinv = np.linalg.inv(Vb)
            c = float(xv @ vinv @ x) / float(xv @ vinv @ xv)
            use = (abs(c * a) / np.sqrt(kappa * Vii[k]) >= A_EV) and (abs(c * b) / np.sqrt(kappa * Vjj[k]) >= A_EV)
        if not use:
            continue
        wv = np.array([b, -a])
        var = kappa * float(wv @ Vb @ wv)
        if var > 0:
            dev = float(wv @ x)
            dev = np.sign(dev) * max(abs(dev) - tol * float(np.sqrt(x @ x)), 0.0)
            steps.append(float(log_e_two_sided(dev / np.sqrt(var))))
        S += np.outer(x, x)
    steps = np.array(steps)
    side, _ = first_crossing(steps, np.log((1 - BETA) / ALPHA), np.log(BETA / (1 - ALPHA))) if steps.size else (0, -1)
    return float(steps.sum()) if steps.size else 0.0, side, int(steps.size)


# ------------------------------------------------------------------------------------------------- ground truth


def gt_labels(d: Dump, sim: Path, run: Path):
    """Class labels from `fp_classes.py` (the shared false-cell classifier, its main thresholds) for the final
    library and for every Discover cell id (from its last Discover footprint; true or dim at r >= R_MATCH to a unit,
    without the Hungarian step), each cell's host unit for the pair screen, and the GT units in cala's frame."""
    import demix_metrics as DM
    import fp_classes as FC

    P = FC.prepare(run, sim)
    h, w = P["h"], P["w"]
    units = [{"full": g} for g in P["G"]]  # already moved into cala's frame on motion sims
    det = np.zeros(len(units), bool)
    _h, _w, oracle_units, _C = DM.read_oracle(sim / "oracle.bin")
    det[:] = [u["det"] for u in oracle_units]
    to_label = {"tp": "true"}
    final = {int(r["id"]): to_label.get(c, c) for r, c in zip(P["fin"], FC.classify(P, *FC.MAIN))}
    ids = sorted(d.footprints)
    cells = []
    for cid in ids:
        _fr, _cy, _cx, idx, val = d.last_footprint(cid)
        cells.append((idx, np.maximum(val, 0)))
    G = np.stack([dense(u["full"], h, w).ravel() for u in units])
    R = DM.pearson_matrix(cells, G, h, w)
    best = R.argmax(axis=1)
    rbest = R[np.arange(len(ids)), best]
    status = ["false" if rb < R_MATCH else ("tp" if det[b] else "dim") for b, rb in zip(best, rbest)]
    cls_d = FC.classify({**P, "cells": cells, "status": status}, *FC.MAIN)
    lab = {}
    for i, cid in enumerate(ids):
        idx, val = cells[i]
        host, nhost = hosts(idx, val, G, units, w)
        if rbest[i] >= R_MATCH:
            host = int(best[i])
        elif nhost != 1:
            host = -1
        lab[cid] = dict(cls=to_label.get(cls_d[i], cls_d[i]), host=host, r=float(rbest[i]))
    return lab, final, units


def dense(fp, h, w):
    """A unit's patch `(y0, x0, v)` on the full frame, clipped at every edge (origins may be negative)."""
    y0, x0, v = fp
    img = np.zeros((h, w), np.float32)
    ya, xa = max(y0, 0), max(x0, 0)
    yb, xb = min(h, y0 + v.shape[0]), min(w, x0 + v.shape[1])
    if yb > ya and xb > xa:
        img[ya:yb, xa:xb] = v[ya - y0 : yb - y0, xa - x0 : xb - x0]
    return img


def hosts(idx, val, G, units, w):
    """(host unit, number of hosts): units holding at least THETA of the cell's light in their bodies."""
    if val.sum() <= 0:
        return -1, 0
    sub = G[:, idx]
    peak = np.array([u["full"][2].max() for u in units])
    gn = sub / np.maximum(peak, 1e-12)[:, None]
    gn[gn < TAU] = 0
    owner = gn.argmax(axis=0)
    has = gn.max(axis=0) > 0
    share = np.bincount(owner[has], val[has], minlength=len(units)) / val.sum()
    hs = np.nonzero(share >= THETA)[0]
    if hs.size == 0:
        return -1, 0
    return int(hs[np.argmax(share[hs])]), int(hs.size)


def auc(pos, neg):
    """P(pos > neg) + P(pos = neg) / 2."""
    pos, neg = np.asarray(pos), np.asarray(neg)
    if pos.size == 0 or neg.size == 0:
        return np.nan
    allv = np.concatenate([pos, neg])
    order = np.argsort(allv, kind="mergesort")
    ranks = np.empty(len(allv))
    sv = allv[order]
    i = 0
    while i < len(sv):
        j = i
        while j + 1 < len(sv) and sv[j + 1] == sv[i]:
            j += 1
        ranks[order[i : j + 1]] = (i + j) / 2 + 1
        i = j + 1
    rp = ranks[: pos.size].sum()
    return float((rp - pos.size * (pos.size + 1) / 2) / (pos.size * neg.size))


# ------------------------------------------------------------------------------------------------------- one run


def run_screens(run: Path, sim: Path | None, fps: float, until_s: float | None = None, kappa: float | None = None):
    global _FPS, _NB
    _FPS, _NB = fps, max(1, int(round(fps)))
    d = Dump(run / "evidence.bin", None if until_s is None else int(round(until_s * fps)), with_pairs=sim is not None)
    hours = d.frames / fps / 3600
    res = dict(run=str(run), sim=str(sim) if sim else None, fps=fps, until_s=until_s, frames=d.frames, hours=hours, baseline_s=BASELINE_S,
               cells_ever=len(d.cells), placebos=d.n_placebo, diam=d.diam)
    lab = final = units = None
    if sim is not None:
        lab, final, units = gt_labels(d, sim, run)
    lib_free, gt_free = cell_free_placebos(d, units)
    res["null_lib_free"] = null_stats(d, lib_free, fps)
    if gt_free is not None:
        res["null_gt_free"] = null_stats(d, gt_free, fps)
    sites = gt_free if gt_free is not None else lib_free
    measured = res["null_gt_free" if gt_free is not None else "null_lib_free"].get("kappa_1s")
    # Without cell-free placebo sites the null is unmeasured: kappa must be given, else 1 (uncalibrated).
    kappa = kappa if kappa is not None else (measured if measured is not None else 1.0)
    res["kappa_measured"] = measured
    res["kappa_used"] = kappa
    res["entries"] = placebo_entries(d, sites, fps, kappa, hours)
    # Sensitivity: the first minute (preprocessing warm-up, a near-empty library) left out.
    res["entries_after_60s"] = placebo_entries(d, sites, fps, kappa, hours, skip_s=60.0)
    nb = max(1, int(round(fps)))
    per = {cid: cell_rules(c, nb, kappa) for cid, c in d.cells.items()}
    res["cells"] = per_rows = []
    for cid, r in per.items():
        row = dict(id=cid, **r)
        if lab is not None:
            row["cls"] = lab[cid]["cls"]
            row["host"] = lab[cid]["host"]
            row["final_cls"] = final.get(cid)
        per_rows.append(row)
    if lab is not None:
        prow = []
        cen = {cid: d.last_footprint(cid)[1:3] for cid in d.footprints}
        for (a, b), p in d.pairs.items():
            la, lb = lab[a], lab[b]
            if la["host"] < 0 or lb["host"] < 0 or la["cls"] in ("noise", "merge") or lb["cls"] in ("noise", "merge"):
                continue
            lam, side, nblk = pair_rule(p, nb, kappa, "both")
            lam_e, side_e, nblk_e = pair_rule(p, nb, kappa, "either")
            lam_v, side_v, nblk_v = pair_rule(p, nb, kappa, "both_v")
            lam_t, side_t, nblk_t = pair_rule(p, nb, kappa, "both", PAIR_TOL)
            dist = float(np.hypot(cen[a][0] - cen[b][0], cen[a][1] - cen[b][1]))
            prow.append(dict(a=a, b=b, same=la["host"] == lb["host"], lam=lam, side=side, blocks=nblk,
                             lam_either=lam_e, side_either=side_e, blocks_either=nblk_e,
                             lam_both_v=lam_v, side_both_v=side_v, blocks_both_v=nblk_v,
                             lam_tol=lam_t, side_tol=side_t, blocks_tol=nblk_t,
                             dist_d=dist / d.diam, both_true=la["cls"] == "true" and lb["cls"] == "true"))
        res["pairs"] = prow
    return res


# -------------------------------------------------------------------------------------------------------- tables


Z_BINS = ((-np.inf, 4.0), (4.0, 8.0), (8.0, 16.0), (16.0, 32.0), (32.0, np.inf))


def summarise(results):
    """Gate quantities pooled over runs (sims with labels)."""
    out = {}
    for pop, key in (("discover_ids", "cls"), ("final_library", "final_cls")):
        rows = [r for res in results for r in res.get("cells", []) if r.get(key) is not None]
        by = defaultdict(list)
        for r in rows:
            by[r[key]].append(r)
        o = {}
        groups = sorted(by.items())
        groups.append(("all false", [r for c2, rs in by.items() if c2 not in ("true", "dim") for r in rs]))
        for cls, rs in groups:
            n = len(rs)
            fire = [r for r in rs if r["events"] > 0]
            o[cls] = dict(
                n=n,
                confirmed=sum(r["confirmed"] for r in rs),
                first_removed=sum(r["first_design"] == "removed" for r in rs),
                first_confirmed=sum(r["first_design"] == "confirmed" for r in rs),
                fire=len(fire),
                bg_removed=sum(r["bg_removed"] for r in rs),
                misfit_removed=sum(r["misfit_removed"] for r in rs),
                either_removed=sum(r["bg_removed"] or r["misfit_removed"] for r in rs),
                bg_removed_fire=sum(r["bg_removed"] for r in fire),
                misfit_removed_fire=sum(r["misfit_removed"] for r in fire),
                misfit_tol_removed=sum(r.get("misfit_tol_removed", False) for r in rs),
                misfit_tol_removed_fire=sum(r.get("misfit_tol_removed", False) for r in fire),
            )
        out[pop] = o
        for key in ("bg_frac", "misfit_frac"):
            tv = [r[key] for r in by.get("true", []) if np.isfinite(r.get(key, np.nan))]
            fv = [r[key] for c2, rs in by.items() if c2 not in ("true", "dim") for r in rs
                  if np.isfinite(r.get(key, np.nan))]
            out[f"{pop}_{key}_auc"] = dict(auc=auc(fv, tv), n_true=len(tv), n_false=len(fv))
        # Descriptive: matched cells removed by each test against their largest block z.
        bins = {}
        for lo, hi in Z_BINS:
            rs = [r for r in by.get("true", []) if lo <= r["z_max"] < hi]
            bins[f"{lo:g}-{hi:g}"] = dict(n=len(rs), bg=sum(r["bg_removed"] for r in rs),
                                         misfit=sum(r["misfit_removed"] for r in rs),
                                         misfit_tol=sum(r.get("misfit_tol_removed", False) for r in rs))
        out[f"{pop}_true_by_zmax"] = bins
    pairs = [p for res in results for p in res.get("pairs", [])]
    if pairs:
        o = {}
        for gate, sfx in (("both", ""), ("both_v", "_both_v"), ("either", "_either"),
                          (f"both, tol {PAIR_TOL:g} (exploratory)", "_tol")):
            for name, sel in (("all", lambda p: True), ("informative", lambda p, sfx=sfx: p["blocks" + sfx] > 0),
                              ("close_0.6d", lambda p: p["dist_d"] < 0.6), ("true_true", lambda p: p["both_true"])):
                ps = [p for p in pairs if sel(p) and ("lam" + sfx) in p]
                same = [p["lam" + sfx] for p in ps if p["same"]]
                two = [p["lam" + sfx] for p in ps if not p["same"]]
                merged = [p for p in ps if p["side" + sfx] == -1]
                o[f"{gate}/{name}"] = dict(
                    n_same=len(same), n_two=len(two), auc=auc(two, same), merged=len(merged),
                    merged_two=sum(not p["same"] for p in merged),
                    merged_same=sum(p["same"] for p in merged),
                    split_two=sum(p["side" + sfx] == 1 and not p["same"] for p in ps),
                    split_same=sum(p["side" + sfx] == 1 and p["same"] for p in ps))
        out["pairs"] = o
        zmax = {(res["run"], r["id"]): r["z_max"] for res in results for r in res.get("cells", [])}
        bins = {}
        for lo, hi in Z_BINS:
            for same in (True, False):
                ps = [p for res in results for p in res.get("pairs", []) if p["same"] == same
                      and lo <= min(zmax[(res["run"], p["a"])], zmax[(res["run"], p["b"])]) < hi]
                bins[f"{'same' if same else 'two'} {lo:g}-{hi:g}"] = dict(
                    n=len(ps), two=sum(p["side"] == 1 for p in ps), one=sum(p["side"] == -1 for p in ps))
        out["pairs_by_zmax"] = bins
    return out


def wilson(k, n, z=1.96):
    """95 % Wilson interval of k / n."""
    if n == 0:
        return (np.nan, np.nan)
    p = k / n
    c = (p + z * z / (2 * n)) / (1 + z * z / n)
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return (c - h, c + h)


def pct(k, n):
    if n == 0:
        return "-"
    lo, hi = wilson(k, n)
    return f"{k}/{n} ({100 * k / n:.1f} %, {100 * lo:.1f}-{100 * hi:.1f})"


def run_label(r):
    """A run's name in the tables, with the scored span when cut short."""
    name = Path(r["run"]).name
    return f"{name} (first {r['until_s']:g} s)" if r.get("until_s") else name


def markdown(results):
    """The note's tables: per-run null, entries per hour, and the pooled gate quantities."""
    out = ["| run | sites (lib-free / GT-free) | kappa frame | kappa 1 s | kappa 1 s (MAD) | T_B s | P(z > 4) | P(z > 5) |"
           " mean e | sites confirmed |", "|" + " --- |" * 10]
    for r in results:
        name = run_label(r)
        for key in ("null_gt_free", "null_lib_free"):
            n = r.get(key)
            if not n:
                continue
            ent = r["entries"][f"{ALPHA:g}"] if (key == "null_gt_free" or "null_gt_free" not in r) else None
            conf = f"{ent['sites_reached']}/{n['sites']}" if ent else ""
            out.append(f"| {name} ({key[5:]}) | {n['sites']} | {n['kappa_frame']:.2f} | {n['kappa_1s']:.2f} | "
                       f"{n['kappa_mad_1s']:.2f} | {n['tb_s']:.2f} | {n['tail4_1s']:.2e} | {n['tail5_1s']:.2e} | "
                       f"{n['mean_e_1s']:.3f} | {conf} |")
    out += ["", "| run | from | hours | add 0.2 per site-hour | add 0.05 | add 0.01 | confirmed (alpha) | sites |",
            "|" + " --- |" * 8]
    for r in results:
        n = r.get("null_gt_free") or r.get("null_lib_free") or {}
        for key, frm, hrs in (("entries", "0 s", r["hours"]), ("entries_after_60s", "60 s", r["hours"] - 60 / 3600)):
            e = r.get(key)
            if not e:
                continue
            out.append(f"| {run_label(r)} | {frm} | {hrs:.3f} | " + " | ".join(
                f"{e[f'{lv:g}']['per_site_hour']:.3f}" for lv in ADD_LEVELS) +
                f" | {e[f'{ALPHA:g}']['sites_reached']} | {n.get('sites', 0)} |")
    # Pooled G-null: placebo sites ever confirmed (Wilson 95 %) and the block-weighted mean e.
    nulls = [r.get("null_gt_free") or r.get("null_lib_free") or {} for r in results]
    sites = sum(n.get("sites", 0) for n in nulls)
    blocks = sum(n.get("blocks_1s", 0) for n in nulls)
    mean_e = sum(n.get("mean_e_1s", 0) * n.get("blocks_1s", 0) for n in nulls) / max(blocks, 1)
    out += ["", f"- Pooled over {len(results)} runs: mean e {mean_e:.3f} over {blocks} placebo blocks; sites ever "
            f"confirmed from 0 s {pct(sum(r['entries'][f'{ALPHA:g}']['sites_reached'] for r in results), sites)}, "
            f"from 60 s {pct(sum(r['entries_after_60s'][f'{ALPHA:g}']['sites_reached'] for r in results), sites)}"]
    lab = [r for r in results if r.get("cells") and "cls" in r["cells"][0]]
    if lab:
        sm = summarise(lab)
        for pop in ("final_library", "discover_ids"):
            out += ["", f"**{pop}**", "",
                    "| class | n | confirmed | first design removed | fire | background test removed | misfit test removed |"
                    " either removed | background removed, of firing | misfit removed, of firing |"
                    f" misfit tol {MISFIT_TOL:g} removed, of firing (exploratory) |", "|" + " --- |" * 11]
            for cls, o in sm[pop].items():
                n, f = o["n"], o["fire"]
                out.append(f"| {cls} | {n} | {pct(o['confirmed'], n)} | {pct(o['first_removed'], n)} | {f} | "
                           f"{pct(o['bg_removed'], n)} | {pct(o['misfit_removed'], n)} | {pct(o['either_removed'], n)} | "
                           f"{pct(o['bg_removed_fire'], f)} | {pct(o['misfit_removed_fire'], f)} | "
                           f"{pct(o['misfit_tol_removed_fire'], f)} |")
            out += ["", f"Matched cells of {pop} by largest block z (descriptive):", "",
                    f"| z_max | n | background test removed | misfit test removed | misfit tol {MISFIT_TOL:g} (exploratory) |",
                    "|" + " --- |" * 5]
            for b, o in sm[f"{pop}_true_by_zmax"].items():
                out.append(f"| {b} | {o['n']} | {pct(o['bg'], o['n'])} | {pct(o['misfit'], o['n'])} | "
                           f"{pct(o['misfit_tol'], o['n'])} |")
        out += [""] + [f"- AUC of `{k}` (false cells above true; per-cell median over event blocks): "
                       f"{v['auc']:.3f} (true {v['n_true']}, false {v['n_false']})"
                       for k, v in sm.items() if k.endswith("_auc")]
        if "pairs" in sm:
            out += ["", "| gate/pairs | same-unit | two-unit | AUC | merged | of which two-unit | same-unit merged |"
                    " split (two-unit) | split (same-unit) |", "|" + " --- |" * 9]
            for name, o in sm["pairs"].items():
                out.append(f"| {name} | {o['n_same']} | {o['n_two']} | {o['auc']:.3f} | {o['merged']} | "
                           f"{pct(o['merged_two'], o['merged'])} | {pct(o['merged_same'], o['n_same'])} | "
                           f"{o['split_two']} | {o['split_same']} |")
            out += ["", "Pairs (gate both) by the smaller of the two cells' largest block z (descriptive):", "",
                    "| pairs, z | n | reached two | reached one (merge) |", "|" + " --- |" * 4]
            for b, o in sm["pairs_by_zmax"].items():
                out.append(f"| {b} | {o['n']} | {pct(o['two'], o['n'])} | {pct(o['one'], o['n'])} |")
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("run_dir", type=Path)
    r.add_argument("--sim", type=Path)
    r.add_argument("--fps", type=float, default=20.0)
    r.add_argument("--out", type=Path)
    r.add_argument("--baseline", default="60", help="causal baseline window, s, or 'none'")
    r.add_argument("--until-s", type=float, help="score only the frames before this time, s (real recordings)")
    r.add_argument("--kappa", type=float, help="kappa at 1 s blocks to use instead of the run's placebo estimate")
    t = sub.add_parser("table")
    t.add_argument("files", nargs="+", type=Path)
    a = ap.parse_args(argv)
    if a.cmd == "run":
        global BASELINE_S
        BASELINE_S = None if a.baseline == "none" else float(a.baseline)
        res = run_screens(a.run_dir, a.sim, a.fps, a.until_s, a.kappa)
        out = a.out or a.run_dir / "evidence_screens.json"
        out.write_text(json.dumps(res, default=float))
        print(json.dumps({k: v for k, v in res.items() if k not in ("cells", "pairs")}, indent=1, default=float))
        if res.get("cells") and "cls" in res["cells"][0]:
            print(json.dumps(summarise([res]), indent=1, default=float))
    else:
        results = [json.loads(f.read_text()) for f in a.files]
        print(markdown(results))


if __name__ == "__main__":
    main()
