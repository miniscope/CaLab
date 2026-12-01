"""Untuned FPR and power (raw and BH per session) of three circular-shift auROC tests on the
`shift_orbit.py` model with state-tuned Markov-burst cells (rate x (1 + gain) in state 1):

* `1frame`: smallest shift one frame (every other alignment is a null);
* `plain`: the shipped plan, smallest shift --min-shift-s;
* `calibrated`: the same plan with a second-level p-value: each null shift gets its own p-value
  against the other null shifts at least the smallest shift away from it, plus the observed value,
  and the observed p-value is ranked among those, (1 + #{p_i <= p_obs}) / (n + 1).

Needs numpy. Behind results/2026-12-01-shift-null-bursts.md.
"""
import argparse
import sys

import numpy as np

from shift_orbit import auroc_all_shifts, sim_states


def sim_cell_rate(rng, rate_t, dt, burst_s=0.3, burst_rate=20.0):
    n = len(rate_t)
    p_on = rate_t * dt / (burst_rate * burst_s)
    p_off = dt / burst_s
    u = rng.random(n).tolist()
    pon = p_on.tolist()
    b = np.zeros(n, dtype=bool)
    on = False
    for t in range(n):
        on = (u[t] >= p_off) if on else (u[t] < pon[t])
        if on:
            b[t] = True
    x = np.zeros(n, dtype=np.int64)
    x[b] = rng.poisson(burst_rate * dt, int(b.sum()))
    return x


def p2(t0, null):
    ge = (null >= t0).sum()
    le = (null <= t0).sum()
    return min(1.0, 2 * (min(ge, le) + 1) / (len(null) + 1))


def calibrated(T, shifts, m_frames, n):
    t0 = T[0]
    null = T[shifts]
    p0 = p2(t0, null)
    d = np.abs(shifts[:, None] - shifts[None, :])
    d = np.minimum(d, n - d)
    keep = d >= m_frames  # excludes self (d = 0)
    ps = np.empty(len(shifts))
    for i in range(len(shifts)):
        comp = np.append(null[keep[i]], t0)
        ps[i] = p2(null[i], comp)
    return p0, (1 + (ps <= p0).sum()) / (len(shifts) + 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=40)
    ap.add_argument("--duration-s", type=float, default=300)
    ap.add_argument("--gains", default="0:40,0.5:20,1:20,2:20")
    ap.add_argument("--shuffles", type=int, default=1000)
    ap.add_argument("--min-shift-s", type=float, default=20)
    a = ap.parse_args()
    fs, dt = 30.0, 1 / 30.0
    n = int(round(a.duration_s * fs))
    m = int(round(a.min_shift_s * fs))
    groups = [(float(g), int(k)) for g, k in (s.split(":") for s in a.gains.split(","))]
    rows = []  # seed, gain, p_1frame, p_plain, p_cal
    for seed in range(a.seeds):
        rng = np.random.default_rng(seed)
        s1 = sim_states(rng, n, dt, 10.0) == 1
        prng = np.random.default_rng(10_000 + seed)
        plan1 = 1 + prng.permutation(n - 1)[: a.shuffles]
        plan = m + prng.permutation(n - 2 * m + 1)[: a.shuffles]
        for g, k in groups:
            for _ in range(k):
                r0 = 0.5 * np.exp(0.5 * rng.standard_normal())
                x = sim_cell_rate(rng, r0 * (1 + g * s1), dt)
                if x.max() == 0:
                    continue
                T, _, _ = auroc_all_shifts(x, s1)
                pp, pc = calibrated(T, plan, m, n)
                rows.append((seed, g, p2(T[0], T[plan1]), pp, pc))
        print(f"seed {seed}", file=sys.stderr)
    rows = np.array(rows)
    bh = np.zeros((len(rows), 3), dtype=bool)
    for sd in np.unique(rows[:, 0]):
        idx = np.where(rows[:, 0] == sd)[0]
        for j in range(3):
            p = rows[idx, 2 + j]
            o = np.argsort(p)
            q = p[o] * len(p) / np.arange(1, len(p) + 1)
            q = np.minimum.accumulate(q[::-1])[::-1]
            r = np.zeros(len(p), dtype=bool)
            r[o] = q < 0.05
            bh[idx, j] = r
    for g, _ in groups:
        sel = rows[rows[:, 1] == g]
        seeds = np.unique(sel[:, 0])
        line = [f"gain {g:g}"]
        for j, name in [(2, "1frame"), (3, "plain"), (4, "calibrated")]:
            per = np.array([(sel[sel[:, 0] == s, j] < 0.05).mean() for s in seeds])
            mu = per.mean()
            h = 2.02 * per.std(ddof=1) / np.sqrt(len(per))
            sel_bh = bh[rows[:, 1] == g, j - 2]
            bhr = np.array([sel_bh[sel[:, 0] == s].mean() for s in seeds]).mean()
            line.append(f"{name} {mu:.3f} [{mu-h:.3f}, {mu+h:.3f}] BH {bhr:.3f}")
        print(" | ".join(line))


if __name__ == "__main__":
    main()
