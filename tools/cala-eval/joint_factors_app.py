#!/usr/bin/env python
"""Times, routes, memory and per-session QC of the app runs of the Joint-runs-on-factors measurement
(results/2026-12-04-joint-factors-verdict.md), from `memory-measure.mjs --project --mode joint --tap --every 1`.

    python joint_factors_app.py OUT_DIR TAG [TAG ...] [--json FILE]

Per run (`<tag>.json` samples, `<tag>-tap.json`, `<tag>.log`, the export zip `<tag>-*.zip`):
- T1: Run plan click to the first sample with Extract done (`EXTRACT_DONE_SEEN`);
- T2: Discover, first to last Discover batch in the tap rows (rows before Extract starts);
- settle: the first sample with every frame read to the first sample with Extract running (1 s sampling);
- Extract: the Extract stage record's `started_at` to `ended_at`;
- the stage records' sources (`settle_source`, Extract's `source`, windows projected / rebuilt);
- peak renderer footprint (MB); per session: cells, cells failing QC (`qc_pass == 0`), boundary severity.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import zipfile
from datetime import datetime
from pathlib import Path

import numpy as np


def iso(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def one(out: Path, tag: str) -> dict:
    samples = json.loads((out / f"{tag}.json").read_text())
    log = (out / f"{tag}.log").read_text()
    tap = json.loads((out / f"{tag}-tap.json").read_text())
    zp = sorted(out.glob(f"{tag}-*.zip"))[0]
    z = zipfile.ZipFile(zp)
    rec = json.loads(z.read([n for n in z.namelist() if n.endswith("calab-run.json")][0]))
    st = {s["stage"]: s for s in rec["stages"]}
    disc, ext = st["discover"], st["extract"]
    total = disc["frames"]
    m = re.search(r"EXTRACT_DONE_SEEN ([\d.]+)s", log)
    t1 = float(m.group(1)) if m else float("nan")
    drows = [r for r in tap if r.get("ext") == "idle"]
    t2 = (drows[-1]["t"] - drows[0]["t"]) / 1000 if len(drows) > 1 else float("nan")
    t_read = next((s["t"] for s in samples if (s.get("st") or {}).get("pp", 0) >= total), float("nan"))
    t_ext = next((s["t"] for s in samples if (s.get("st") or {}).get("extract") in ("running", "done")), float("nan"))
    sessions = []
    for r in rec["results"]:
        name = [n for n in z.namelist() if n.endswith(r["path"])][0]
        npz = np.load(io.BytesIO(z.read(name)))
        q = npz["qc_pass"]
        b = r.get("boundary") or {}
        sessions.append({"session": r["stream"], "cells": int(len(q)), "qc_fail": int((q == 0).sum()),
                         "boundary": b.get("severity"), "frames": r["frame_range"]})  # fmt: skip
    return {
        "tag": tag,
        "T1_s": t1,
        "T2_discover_s": t2,
        "discover_stage_s": iso(disc["ended_at"]) - iso(disc["started_at"]),
        "settle_s": t_ext - t_read,
        "extract_s": iso(ext["ended_at"]) - iso(ext["started_at"]),
        "frames": total,
        "cells": ext["cells"],
        "settle_source": disc.get("settle_source"),
        "settle_source_reason": disc.get("settle_source_reason"),
        "extract_source": ext.get("source"),
        "extract_source_reason": ext.get("source_reason"),
        "windows_projected": ext.get("factor_windows_projected"),
        "windows_rebuilt": ext.get("factor_windows_rebuilt"),
        "compress_backend": disc.get("compress_backend"),
        "peak_renderer_footprint_mb": max(s.get("rendererFoot", 0) for s in samples),
        "sessions": sessions,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("tags", nargs="+")
    ap.add_argument("--json")
    a = ap.parse_args()
    rows = [one(Path(a.out), t) for t in a.tags]
    print("| run | T1 s | Discover s (T2) | Discover stage s | settle s | Extract s | cells | settle source | Extract source | windows proj/rebuilt | peak renderer MB |")  # fmt: skip
    print("| --- |" + " ---: |" * 6 + " --- | --- | ---: | ---: |")
    for r in rows:
        print(
            f"| {r['tag']} | {r['T1_s']:.1f} | {r['T2_discover_s']:.1f} | {r['discover_stage_s']:.1f} | {r['settle_s']:.1f} "
            f"| {r['extract_s']:.1f} | {r['cells']} | {r['settle_source']} | {r['extract_source']} "
            f"| {r['windows_projected']}/{r['windows_rebuilt']} | {r['peak_renderer_footprint_mb']:.0f} |"
        )
    print("\n| run | session | cells | QC fail | boundary |")
    print("| --- | --- | ---: | ---: | --- |")
    for r in rows:
        for s in r["sessions"]:
            print(f"| {r['tag']} | {s['session']} | {s['cells']} | {s['qc_fail']} | {s['boundary']} |")
    if a.json:
        Path(a.json).write_text(json.dumps(rows, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
