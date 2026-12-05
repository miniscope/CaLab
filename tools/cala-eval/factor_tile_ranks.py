#!/usr/bin/env python
"""Kept rank of the factor tiles under each cell (results/2026-12-04-factor-trace-error.md).

    factor_tile_ranks.py OUT.tsv LABEL=FACTOR_DIR=FOOTPRINTS ... [--tiles TILES.tsv]

FACTOR_DIR holds the `w*.fac` files of one run (`qc_eval --factors-out`, format `CALAFAC2`; only the tile headers are
read), FOOTPRINTS the run's `footprints.bin` (`CALAFP01`). Per cell (library id) it writes `rank_w`, the kept rank of
the tiles covering the footprint weighted by the footprint's mass in each tile and averaged over the windows, and
`kept_share_w`, the same weighting of each tile's kept share of its window energy (`kept_energy / energy`). Tiles of
both offset grids count, each by the footprint mass inside it. `--tiles` also writes one row per window and tile.
"""

from __future__ import annotations

import struct
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import demix_metrics as M


def read_tiles(path: Path) -> tuple[int, int, int, list[tuple]]:
    """(width, height, start, [(x0, y0, w, h, rank, svd_rank, energy, kept_energy)]) of one factor file."""
    b = path.read_bytes()
    assert b[:8] == b"CALAFAC2", f"{path}: not a CALAFAC2 file"
    width, height, _tile, _frames, n = struct.unpack("<5I", b[8:28])
    start = int(struct.unpack("<d", b[28:36])[0])
    at, tiles = 44, []
    for _ in range(n):
        (ln,) = struct.unpack("<I", b[at : at + 4])
        x0, y0, w, h, rank, _fr, svd = struct.unpack("<7I", b[at + 8 : at + 36])
        e, ke = struct.unpack("<2d", b[at + 36 : at + 52])
        tiles.append((x0, y0, w, h, rank, svd, e, ke))
        at += 4 + ln
    return width, height, start, tiles


def main(argv: list[str]) -> int:
    out, specs, tiles_out = argv[0], [], None
    i = 1
    while i < len(argv):
        if argv[i] == "--tiles":
            tiles_out, i = argv[i + 1], i + 2
        else:
            specs.append(argv[i])
            i += 1
    rows, trows = [], []
    for spec in specs:
        label, fdir, fp = spec.split("=")
        h, w, ids, cells, _ = M.read_library(Path(fp))
        files = sorted(Path(fdir).glob("w*.fac"))
        acc_r = np.zeros(len(cells))
        acc_k = np.zeros(len(cells))
        acc_w = np.zeros(len(cells))
        wmat = None  # cells x tiles: footprint mass inside each tile (the grid is the same in every window)
        for f in files:
            width, height, start, tiles = read_tiles(f)
            assert (width, height) == (w, h), f"{f}: {width}x{height}, library {w}x{h}"
            if wmat is None:
                wmat = np.zeros((len(cells), len(tiles)))
                for c, (idx, val) in enumerate(cells):
                    yy, xx = np.divmod(idx, w)
                    for t, (x0, y0, tw, th, *_rest) in enumerate(tiles):
                        wmat[c, t] = val[(xx >= x0) & (xx < x0 + tw) & (yy >= y0) & (yy < y0 + th)].sum()
            rank = np.array([t[4] for t in tiles], float)
            share = np.array([t[7] / t[6] if t[6] > 0 else 0.0 for t in tiles])
            for x0, y0, tw, th, rk, svd, e, ke in tiles:
                trows.append(dict(run=label, start=start, x0=x0, y0=y0, rank=rk, svd_rank=svd,
                                  kept_share=ke / e if e > 0 else np.nan))
            acc_r += wmat @ rank
            acc_k += wmat @ share
            acc_w += wmat.sum(1)
        for c, cid in enumerate(ids):
            ok = acc_w[c] > 0
            rows.append(dict(run=label, id=cid, rank_w=acc_r[c] / acc_w[c] if ok else np.nan,
                             kept_share_w=acc_k[c] / acc_w[c] if ok else np.nan))
        print(f"{label}: {len(files)} windows, {len(cells)} cells", file=sys.stderr)
    pd.DataFrame(rows).to_csv(out, sep="\t", index=False)
    if tiles_out:
        pd.DataFrame(trows).to_csv(tiles_out, sep="\t", index=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
