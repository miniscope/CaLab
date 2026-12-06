#!/usr/bin/env python
"""Two side checks of results/2026-12-05-spatial-binning-eval.md.

    binning_checks.py mf SIM_B1 SIM_B2 [--frames 3000]
    binning_checks.py shift-r2 RUN [RUN ...]

`mf`: does a binned recording still hold each trace's information? For every detectable ground-truth unit whose
footprint patch lies 2 px inside the frame, a plain matched filter on the raw frames (no preprocessing): the patch
weighted by the unit's footprint normalised to unit energy, minus the footprint sum times the mean of the 2 px frame
around the patch. Fit y ≈ a c + b on the true calcium c; noise over amplitude = SD of the residual on quiet frames
(c below its median + 2 % of the amplitude) over a · amplitude (amplitude = mean of the top 1 % of c − median of c),
the definition of `binning_score.py`. Prints the median over units matched in both recordings (SIM_B1 and SIM_B2 are
`bin_sim.py` outputs of the same sim at two binnings). Holds the first FRAMES frames in memory (u8).

`shift-r2`: do a motion run's Extract traces follow the frame's rigid shift? Per final cell, R² of its signed trace
(`dump_signed.f32`) on a quadratic of the shift (`motion.tsv`: 1, dy, dx, dy², dx², dy·dx) and on the sub-pixel phase
of the shift (1, fy(1 − fy), fx(1 − fx), their product, cos 2πfy, cos 2πfx; f = shift − floor(shift)), fitted on the
cell's frames at or below its median; median over false and over matched cells (`final.tsv` `matched`).

Needs numpy and pandas (the minisim venv).
"""

from __future__ import annotations

import argparse
import struct
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bin_sim import avi_frames  # noqa: E402

MARGIN = 2  # px, the background frame around a footprint patch


def load_frames(sim: Path, n: int) -> np.ndarray:
    files = sorted((sim / "daq/Miniscope").glob("*.avi"), key=lambda p: int(p.stem))
    out = []
    for f in files:
        w, h, _, b, offs = avi_frames(f)
        for o in offs:
            out.append(np.asarray(b[o : o + w * h]).reshape(h, w))
            if len(out) >= n:
                return np.stack(out)
    return np.stack(out)


def read_oracle(sim: Path):
    """Detectable flags, full footprints (y0, x0, patch) and true traces of a CALAORC1 `oracle.bin`."""
    b = (sim / "oracle.bin").read_bytes()
    _, _, n, t = struct.unpack_from("<4I", b, 8)
    o = 24
    units = []
    for _ in range(n):
        _, flags, _, _ = struct.unpack_from("<I4sff", b, o)
        o += 16
        pats = []
        for _ in range(2):  # full, then core
            y0, x0, ph, pw = struct.unpack_from("<iiII", b, o)
            o += 16
            pats.append((y0, x0, np.frombuffer(b, "<f4", ph * pw, o).reshape(ph, pw)))
            o += 4 * ph * pw
        units.append((bool(flags[0] & 1), pats[0]))
    return units, np.frombuffer(b, "<f4", n * t, o).reshape(n, t)


def mf_noise(sim: Path, frames: int) -> dict[int, float]:
    Y = load_frames(sim, frames)
    T, h, w = Y.shape
    units, C = read_oracle(sim)
    out = {}
    for u, (det, (y0, x0, a)) in enumerate(units):
        ph, pw = a.shape
        if not det or y0 < MARGIN or x0 < MARGIN or y0 + ph > h - MARGIN or x0 + pw > w - MARGIN:
            continue
        m = MARGIN
        patch = Y[:, y0 : y0 + ph, x0 : x0 + pw].astype(np.float32)
        ring = np.concatenate(
            [Y[:, y0 - m : y0, x0 - m : x0 + pw + m].reshape(T, -1),
             Y[:, y0 + ph : y0 + ph + m, x0 - m : x0 + pw + m].reshape(T, -1),
             Y[:, y0 : y0 + ph, x0 - m : x0].reshape(T, -1),
             Y[:, y0 : y0 + ph, x0 + pw : x0 + pw + m].reshape(T, -1)], 1,
        ).astype(np.float32).mean(1)  # fmt: skip
        aw = a / (a * a).sum()
        est = (patch * aw).sum((1, 2)) - ring * aw.sum()
        c = C[u, :T].astype(np.float64)
        A = np.column_stack([c, np.ones(T)])
        coef = np.linalg.lstsq(A, est, rcond=None)[0]
        amp = np.sort(c)[-max(T // 100, 3) :].mean() - np.median(c)
        quiet = c < np.median(c) + 0.02 * amp
        if coef[0] <= 0 or quiet.sum() < 100:
            continue
        out[u] = float((est - A @ coef)[quiet].std() / (coef[0] * amp))
    return out


def cmd_mf(a) -> int:
    r1, r2 = mf_noise(Path(a.sim_b1), a.frames), mf_noise(Path(a.sim_b2), a.frames)
    common = sorted(set(r1) & set(r2))
    m1, m2 = np.median([r1[u] for u in common]), np.median([r2[u] for u in common])
    print(f"{len(common)} units: matched-filter noise / amp {m1:.4f} -> {m2:.4f} ({m2 / m1 - 1:+.3f})")
    return 0


def r2_fit(X: np.ndarray, v: np.ndarray) -> float:
    q = v <= np.median(v)
    e = v[q] - X[q] @ np.linalg.lstsq(X[q], v[q], rcond=None)[0]
    return 1 - e.var() / v[q].var()


def cmd_shift_r2(a) -> int:
    for run in map(Path, a.runs):
        fin = pd.read_csv(run / "final.tsv", sep="\t")
        y = np.fromfile(run / "dump_signed.f32", "<f4").reshape(-1, len(fin)).astype(np.float64)
        mo = pd.read_csv(run / "motion.tsv", sep="\t")
        T = min(len(mo), y.shape[0])
        dy, dx = mo.dy.values[:T], mo.dx.values[:T]
        fy, fx = dy - np.floor(dy), dx - np.floor(dx)
        one = np.ones(T)
        shift = np.column_stack([one, dy, dx, dy * dy, dx * dx, dy * dx])
        gy, gx = fy * (1 - fy), fx * (1 - fx)
        phase = np.column_stack([one, gy, gx, gy * gx, np.cos(2 * np.pi * fy), np.cos(2 * np.pi * fx)])
        rs = np.array([r2_fit(shift, y[:T, j]) for j in range(len(fin))])
        rp = np.array([r2_fit(phase, y[:T, j]) for j in range(len(fin))])
        m = fin.matched.values == 1
        print(f"{run.name}: R² on shift, false {np.median(rs[~m]):.3f} matched {np.median(rs[m]):.3f}; "
              f"on sub-pixel phase, false {np.median(rp[~m]):.3f} matched {np.median(rp[m]):.3f}")  # fmt: skip
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    m = sub.add_parser("mf")
    m.add_argument("sim_b1")
    m.add_argument("sim_b2")
    m.add_argument("--frames", type=int, default=3000)
    s = sub.add_parser("shift-r2")
    s.add_argument("runs", nargs="+")
    a = p.parse_args(argv)
    return cmd_mf(a) if a.cmd == "mf" else cmd_shift_r2(a)


if __name__ == "__main__":
    sys.exit(main())
