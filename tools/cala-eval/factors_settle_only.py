#!/usr/bin/env python
"""Stage times, routes and factor storage of the app runs of results/2026-12-05-factors-for-settle-only.md.

    python factors_settle_only.py times OUT_DIR TAG [TAG ...] [--json FILE]
    python factors_settle_only.py split OUT_DIR --file TAG [TAG ...] --factors TAG [TAG ...]
    python factors_settle_only.py quality OUT_DIR --file TAG [TAG ...] --factors TAG [TAG ...] [--minian DIR]

Per run, from the export zip's `calab-run.json` (`<tag>-*.zip`, written by `memory-measure.mjs`):
- Discover: the `discover` stage's `started_at` to `record.final_settle.started_at` (the stage record's end
  includes the Final settle);
- settle: `record.final_settle.started_at` to `ended_at`;
- Extract: the `extract` stage's `started_at` to `ended_at`;
- whole: the `discover` stage's start to the `extract` stage's end, and the gaps between the stages;
- T1: Run click to the first sample with Extract done (`EXTRACT_DONE_SEEN` in `<tag>.log`);
- routes: settle source and engine, Extract source, their `*_reason` fields (a factor run whose storage check
  failed or whose compressor fell behind reads the file and says why);
- peak renderer memory footprint, MB (`rendererFoot` in the `<tag>.json` samples);
- factor storage: the peak size of the browser profile (`<tag>-udd-kb.txt`, 5 s samples), which holds the OPFS
  factor files; the history review switch from `config.resolved.factors` and the URL flags.

`split` prints the means and spreads per arm and the savings: settle(file) - settle(factors),
Extract(file) - Extract(factors), Discover(factors) - Discover(file), and the planned route (Discover and settle
of the factor arm, Extract of the file arm) against the all-file whole run.

`quality` compares the final footprints (the export's `footprint_*` arrays; Extract does not change them, so
this is settle on the file against settle on factors). App runs do not share a Discover, so the cross-arm
agreement (file against factors) is judged against the agreement within each arm. Matching: one-to-one on
whole-frame Pearson r >= 0.7 (`lookback_settled.agreement`). With `--minian`, each run's agreement with Minian's
units (a reference with missing and wrong cells, not ground truth) at r >= 0.5 and >= 0.7.
Needs numpy, scipy and zarr (the minisim venv).
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import zipfile
from datetime import datetime
from pathlib import Path

import numpy as np


def iso(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def record(out: Path, tag: str) -> dict:
    zp = sorted(out.glob(f"{tag}-*.zip"))[0]
    z = zipfile.ZipFile(zp)
    return json.loads(z.read([n for n in z.namelist() if n.endswith("calab-run.json")][0]))


def one(out: Path, tag: str) -> dict:
    rec = record(out, tag)
    st = {s["stage"]: s for s in rec["stages"]}
    disc, ext = st["discover"], st["extract"]
    fs = rec["record"]["final_settle"]
    t0, ts0, ts1 = iso(disc["started_at"]), iso(fs["started_at"]), iso(fs["ended_at"])
    te0, te1 = iso(ext["started_at"]), iso(ext["ended_at"])
    log = (out / f"{tag}.log").read_text() if (out / f"{tag}.log").exists() else ""
    m = re.search(r"EXTRACT_DONE_SEEN ([\d.]+)s", log)
    udd = out / f"{tag}-udd-kb.txt"
    kb = [int(x) for x in udd.read_text().split()] if udd.exists() else []
    disturb = out / f"{tag}-disturb.txt"
    samples = out / f"{tag}.json"
    foot = max((x.get("rendererFoot", 0) for x in json.loads(samples.read_text())), default=0) if samples.exists() else 0
    resolved = rec.get("config", {}).get("resolved", {})
    return {
        "tag": tag,
        "discover_s": ts0 - t0,
        "settle_s": ts1 - ts0,
        "extract_s": te1 - te0,
        "whole_s": te1 - t0,
        "gap_settle_extract_s": te0 - ts1,
        "T1_s": float(m.group(1)) if m else float("nan"),
        "frames": disc["frames"],
        "cells": ext["cells"],
        "settle_source": disc.get("settle_source") or fs.get("source"),
        "settle_source_reason": disc.get("settle_source_reason"),
        "settle_engine": fs.get("engine"),
        "settle_frames_fed": fs.get("frames_fed"),
        "windows_projected": fs.get("windows_projected"),
        "extract_source": ext.get("source"),
        "extract_source_reason": ext.get("source_reason"),
        "history_review": (resolved.get("factors") or {}).get("history_review"),
        "url_flags": rec["record"].get("url_flags"),
        "peak_profile_gb": max(kb) / 2**20 if kb else float("nan"),
        "peak_renderer_mb": foot,
        "disturbed": disturb.exists() and disturb.read_text().strip() != "",
        "commit": rec["run"].get("git_commit", "")[:8],
    }


def cmd_times(a) -> int:
    rows = [one(Path(a.out), t) for t in a.tags]
    print("| run | Discover s | settle s | Extract s | whole s | gap s | T1 s | cells | settle (engine) | Extract | reasons | history review | profile GiB | renderer MB | disturbed |")  # fmt: skip
    print("| --- |" + " ---: |" * 7 + " --- | --- | --- | --- | ---: | ---: | --- |")
    for r in rows:
        reasons = "; ".join(x for x in (r["settle_source_reason"], r["extract_source_reason"]) if x) or "none"
        print(
            f"| {r['tag']} | {r['discover_s']:.1f} | {r['settle_s']:.1f} | {r['extract_s']:.1f} | {r['whole_s']:.1f} "
            f"| {r['gap_settle_extract_s']:.1f} | {r['T1_s']:.1f} | {r['cells']} | {r['settle_source']} ({r['settle_engine']}) "
            f"| {r['extract_source']} | {reasons} | {r['history_review']} | {r['peak_profile_gb']:.2f} | {r['peak_renderer_mb']:.0f} | {r['disturbed']} |"
        )
    if a.json:
        Path(a.json).write_text(json.dumps(rows, indent=1))
    return 0


def ms(v: list[float]) -> str:
    """Mean and (min, max) of a list."""
    return f"{np.mean(v):.1f} ({min(v):.1f}–{max(v):.1f})" if v else "-"


def cmd_split(a) -> int:
    out = Path(a.out)
    F = [one(out, t) for t in a.factors]
    R = [one(out, t) for t in a.file]
    keys = ("discover_s", "settle_s", "extract_s", "whole_s")
    print("| arm | runs | Discover s | settle s | Extract s | whole s |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    for name, rows in (("all file (`?factors=0`)", R), ("factors (default)", F)):
        print(f"| {name} | {len(rows)} | " + " | ".join(ms([r[k] for r in rows]) for k in keys) + " |")
    m = {k: (float(np.mean([r[k] for r in R])), float(np.mean([r[k] for r in F]))) for k in keys}
    whole_file = m["whole_s"][0]
    settle_save = m["settle_s"][0] - m["settle_s"][1]
    extract_save = m["extract_s"][0] - m["extract_s"][1]
    disc_cost = m["discover_s"][1] - m["discover_s"][0]
    gaps = float(np.mean([r["whole_s"] - r["discover_s"] - r["settle_s"] - r["extract_s"] for r in F + R]))
    planned = m["discover_s"][1] + m["settle_s"][1] + m["extract_s"][0]
    file_sum = m["discover_s"][0] + m["settle_s"][0] + m["extract_s"][0]

    def pct(x: float) -> str:
        return f"{100 * x / whole_file:+.1f} %"

    print(f"\nwhole run, all file: {whole_file:.1f} s (stage sum {file_sum:.1f} s; gaps between stages {gaps:.1f} s)")
    print(f"settle saving: {settle_save:.1f} s ({pct(settle_save)} of the all-file run)")
    print(f"Extract saving: {extract_save:.1f} s ({pct(extract_save)})")
    print(f"Discover cost: {disc_cost:+.1f} s ({100 * disc_cost / m['discover_s'][0]:+.1f} % of Discover; {pct(disc_cost)})")
    net = settle_save - disc_cost
    print(f"planned route (Discover + settle on factors, Extract on file): stage sum {planned:.1f} s against "
          f"{file_sum:.1f} s all file: net saving {net:.1f} s ({pct(net)})")  # fmt: skip
    if not math.isnan(m["whole_s"][1]):
        print(f"default today (all factors): whole {m['whole_s'][1]:.1f} s ({pct(m['whole_s'][1] - whole_file)})")
    return 0


def footprints(out: Path, tag: str):
    """(h, w, CSR cells x pixels) of a run's final library, from its first session's export."""
    import io

    import lookback_settled as LS

    zp = sorted(out.glob(f"{tag}-*.zip"))[0]
    z = zipfile.ZipFile(zp)
    d = np.load(io.BytesIO(z.read(sorted(n for n in z.namelist() if n.endswith(".npz"))[0])))
    h, w = (int(x) for x in d["fov_shape"])
    st, px, va = d["footprint_starts"], d["footprint_pixels"].astype(np.int64), d["footprint_values"]
    cells = [(px[st[k] : st[k + 1]], va[st[k] : st[k + 1]].astype(np.float64)) for k in range(len(st) - 1)]
    return h, w, LS.to_csr([c for c in cells if len(c[0])], h * w)


def cmd_quality(a) -> int:
    import itertools

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import lookback_settled as LS

    out = Path(a.out)
    libs = {t: footprints(out, t) for t in a.file + a.factors}
    print("| run | arm | cells |")
    print("| --- | --- | ---: |")
    for t in a.file + a.factors:
        print(f"| {t} | {'file' if t in a.file else 'factors'} | {libs[t][2].shape[0]} |")
    groups = {
        "within file": list(itertools.combinations(a.file, 2)),
        "within factors": list(itertools.combinations(a.factors, 2)),
        "file against factors": list(itertools.product(a.file, a.factors)),
    }
    print("\n| comparison | pairs | matched share (mean, min–max) | median r of matches (mean, min–max) |")
    print("| --- | ---: | ---: | ---: |")
    for name, pairs in groups.items():
        sh, rr = [], []
        for x, y in pairs:
            m, na, nb, r = LS.agreement(libs[x][2], libs[y][2])
            sh.append(m / max(na, nb))
            rr.append(r)
        if pairs:
            print(f"| {name} | {len(pairs)} | {np.mean(sh):.3f} ({min(sh):.3f}–{max(sh):.3f}) "
                  f"| {np.mean(rr):.4f} ({min(rr):.4f}–{max(rr):.4f}) |")  # fmt: skip
    if a.minian:
        h, w, _ = libs[a.file[0]]
        mini = LS.read_minian(Path(a.minian), h * w, w)
        print(f"\nMinian units: {mini.shape[0]}\n")
        print("| run | arm | cells | matched r >= .5 | matched r >= .7 | median r (>= .5) |")
        print("| --- | --- | ---: | ---: | ---: | ---: |")
        for t in a.file + a.factors:
            m5, na, _, r5 = LS.agreement(libs[t][2], mini, 0.5)
            m7, *_ = LS.agreement(libs[t][2], mini, 0.7)
            print(f"| {t} | {'file' if t in a.file else 'factors'} | {na} | {m5} | {m7} | {r5:.3f} |")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("times")
    t.add_argument("out")
    t.add_argument("tags", nargs="+")
    t.add_argument("--json")
    s = sub.add_parser("split")
    s.add_argument("out")
    s.add_argument("--file", nargs="+", required=True)
    s.add_argument("--factors", nargs="+", required=True)
    q = sub.add_parser("quality")
    q.add_argument("out")
    q.add_argument("--file", nargs="+", required=True)
    q.add_argument("--factors", nargs="+", required=True)
    q.add_argument("--minian")
    a = ap.parse_args()
    return {"times": cmd_times, "split": cmd_split, "quality": cmd_quality}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
