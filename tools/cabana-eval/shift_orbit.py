"""The false-positive rate of the circular-shift auROC test against its smallest shift, on untuned cells.

A numpy model of `crates/cabana/src/sim_states.rs` (two states in bouts of mean `--bout-s`, untuned
Markov-burst or Poisson cells, events) that computes the auROC of state 1 against the rest for every
circular shift of the activity at once (one FFT per count level), so every plan is read off the same
orbit: `rand1000_m<S>` is the shipped plan (1000 distinct shifts drawn from [S, T - S]) and `all_m<S>`
uses every admissible shift. The p-value is the shipped two-sided `2 (min(ge, le) + 1) / (n + 1)`.
Prints the FPR at --alpha per plan, a mean over seeds with a normal 95 % interval.
Needs numpy. Behind results/2026-12-01-shift-null-bursts.md.
"""
import argparse
import sys

import numpy as np


def sim_states(rng, n, dt, bout_s, k=2):
    leave = rng.random(n) < dt / bout_s
    # With two states every bout end switches to the other state.
    return (rng.integers(k) + np.cumsum(leave)) % k


def sim_cell(rng, n, dt, rate, regime, burst_s, burst_rate):
    if regime == "poisson":
        return rng.poisson(rate * dt, n)
    # Markov burst chain: alternating geometric off/on runs (stationary start)
    p_on = rate * dt / (burst_rate * burst_s)
    p_off = dt / burst_s
    b = np.zeros(n, dtype=bool)
    on = rng.random() < p_on / (p_on + p_off)
    t = 0
    while t < n:
        d = int(rng.geometric(p_off if on else p_on))
        if on:
            b[t:t + d] = True
        t += d
        on = not on
    x = np.zeros(n, dtype=np.int64)
    x[b] = rng.poisson(burst_rate * dt, int(b.sum()))
    return x


def auroc_all_shifts(x, s1):
    """2U (integer) of x shifted by k, state1 vs rest, for every k in 0..n-1.

    Shift k: activity rolled by k, y[t] = x[t-k].
    """
    n = len(x)
    n1 = int(s1.sum())
    n0 = n - n1
    vmax = int(x.max())
    S = np.fft.rfft(s1.astype(float))
    # a[v][k] = # state-1 frames with y == v
    A = {}
    for v in range(1, vmax + 2):
        ind = (x >= v).astype(float)
        # sum_t s1[t] ind[t-k] = circular cross-corr; conv of ind with s1 reversed
        c = np.fft.irfft(np.fft.rfft(ind) * np.conj(S), n)  # c[m] = sum_t ind[t+m] s1[t]
        # want k: ind[t-k] -> m = -k
        cnt = np.rint(c).astype(np.int64)
        A[v] = np.roll(cnt[::-1], 1)  # A[v][k] = c[-k]
    A[0] = np.full(n, n1, dtype=np.int64)
    A[vmax + 1] = np.zeros(n, dtype=np.int64)
    Nge = {v: int((x >= v).sum()) for v in range(0, vmax + 2)}
    two_u = np.zeros(n, dtype=np.int64)
    for v in range(0, vmax + 1):
        a_v = A[v] - A[v + 1]
        tot_v = Nge[v] - Nge[v + 1]
        b_v = tot_v - a_v
        # group0 with value < v
        b_lt = (n - Nge[v]) - (A[0] - A[v])  # total below v minus state1 below v
        two_u += 2 * a_v * b_lt + a_v * b_v
    return two_u, n1, n0


def pval_plan(T, shifts):
    t0 = T[0]
    null = T[shifts]
    ge = (null >= t0).sum(-1)
    le = (null <= t0).sum(-1)
    nn = null.shape[-1]
    return np.minimum(1.0, 2 * (np.minimum(ge, le) + 1) / (nn + 1))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=40)
    ap.add_argument("--seed0", type=int, default=0)
    ap.add_argument("--cells", type=int, default=60)
    ap.add_argument("--duration-s", type=float, default=1200)
    ap.add_argument("--fs", type=float, default=30)
    ap.add_argument("--bout-s", type=float, default=10)
    ap.add_argument("--regime", default="markov")
    ap.add_argument("--burst-s", type=float, default=0.3)
    ap.add_argument("--burst-rate", type=float, default=20)
    ap.add_argument("--rate", type=float, default=0.5)
    ap.add_argument("--log-sd", type=float, default=0.5)
    ap.add_argument("--shuffles", type=int, default=1000)
    ap.add_argument("--min-shifts-s", default="0.034,1,5,20,60,120")
    ap.add_argument("--alpha", type=float, default=0.05)
    args = ap.parse_args()
    fs = args.fs
    dt = 1 / fs
    n = int(round(args.duration_s * fs))
    mins = [float(v) for v in args.min_shifts_s.split(",")]
    plans = {}
    for m in mins:
        plans[f"rand1000_m{m:g}"] = ("rand", m)
        plans[f"all_m{m:g}"] = ("all", m)
    res = {k: [] for k in plans}
    for seed in range(args.seed0, args.seed0 + args.seeds):
        rng = np.random.default_rng(seed)
        s = sim_states(rng, n, dt, args.bout_s)
        s1 = (s == 1)
        prng = np.random.default_rng(10_000 + seed)
        plan_idx = {}
        for name, (kind, m) in plans.items():
            lo = max(1, int(round(m * fs)))
            hi = n - lo
            if kind == "all":
                plan_idx[name] = np.arange(lo, hi + 1)
            else:
                plan_idx[name] = lo + prng.permutation(hi - lo + 1)[: args.shuffles]
        rej = {k: [] for k in plans}
        for c in range(args.cells):
            r0 = args.rate * np.exp(args.log_sd * rng.standard_normal())
            x = sim_cell(rng, n, dt, r0, args.regime, args.burst_s, args.burst_rate)
            if x.max() == 0:
                continue
            T, _, _ = auroc_all_shifts(x, s1)
            for name, idx in plan_idx.items():
                rej[name].append(pval_plan(T, idx) < args.alpha)
        for k in plans:
            res[k].append(float(np.mean(rej[k])))
        print(f"seed {seed}", file=sys.stderr)
    for k, v in res.items():
        v = np.array(v)
        m = v.mean()
        se = v.std(ddof=1) / np.sqrt(len(v))
        print(f"{k:22s} {m:.4f} [{m-1.96*se:.4f}, {m+1.96*se:.4f}]")


if __name__ == "__main__":
    main()
