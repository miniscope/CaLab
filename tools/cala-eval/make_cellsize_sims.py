#!/usr/bin/env python
"""Small-field MiniMe sims for the cell-size estimate: cell size x noise, 200 px, 10 min, 20 fps.

    $MINIME_PY tools/cala-eval/make_cellsize_sims.py OUT_ROOT [--dense]

`grin_v4` with the wl200 changes (no aperture, no vessel) and `cell_sigma` / `noise_sd` varied.
By default the counts `grin_v4` gives a 600 px field (40 correlated overlapping pairs, 100
out-of-focus cells, 20 late cells) are scaled to the 200 px field's area (4, 11, 2). `--dense`
keeps them unscaled, as `synth_v4_chal_wl200` does: 80 of about 91 cells sit in pairs with
correlation 0.8 and out-of-focus cells outnumber in-focus ones (a stress test).
Each sim gets `OUT_ROOT/<name>/{raw/, truth.npz, meta.json}` (`write_session` writes all three).
"""

from __future__ import annotations

import sys
from dataclasses import replace
from pathlib import Path

from minime.testing.synth import SCENARIOS, write_session

SIGMAS = (1.3, 1.9, 3.0)
NOISES = (1.5, 6.7)


SIDE = 200


def main(root: Path, dense: bool) -> None:
    base = SCENARIOS["grin_v4"]
    area = 1.0 if dense else (SIDE / 600) ** 2
    counts = {
        "overlap": round(base.overlap * area),
        "out_of_focus": round(base.out_of_focus * area),
        "late_active": round(base.late_active * area),
    }
    for i, sigma in enumerate(SIGMAS):
        for j, noise in enumerate(NOISES):
            name = f"s{sigma:g}_n{noise:g}".replace(".", "p")
            out = root / name
            if (out / "truth.npz").exists():
                continue
            opts = replace(
                base,
                aperture=0.0,
                vessels=0,
                cell_sigma=sigma,
                noise_sd=noise,
                **counts,
            )
            write_session(
                out / "raw",
                minutes=10,
                fps=20,
                seed=100 + 10 * i + j,
                side=SIDE,
                options=opts,
            )
            print(name, "done", flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]), "--dense" in sys.argv[2:])
