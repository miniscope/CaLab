"""Session folders for cala evals: several sessions as one qc_eval input, or one stitched sim as two
session folders for the app's project page. Never writes into a source folder: the outputs hold
APFS clones of the source AVIs (symlinks where the volume cannot clone) plus small text files.

    python tools/cala-eval/join_sessions.py join <out dir> <session dir> <session dir> ...
    python tools/cala-eval/join_sessions.py split <stitched sim> <out dir> [--boundary N]

join   One folder of `0.avi, 1.avi, ...` (in session order) that qc_eval reads as one
       recording, plus the first session's `timeStamps.csv` and `metaData.json` for its frame rate.
       A session dir is a folder of numbered AVIs or a Miniscope session with them in `img/`,
       `Miniscope/` or `My_V4_Miniscope/`. Prints the frames per session, each session's rate from
       its timestamps, and the `--sessions` list (first frames of sessions 2..) to pass to qc_eval.
       Fails when the rates differ by more than 1 %: one qc_eval run has one frame rate.

split  A stitched sim (`stitch_sessions.py`: `daq/Miniscope/N.avi`, `session.json`) as an animal
       folder of two sessions the project page opens as a Joint of two:
       `<out>/00_00_00/Miniscope/` (session A) and `<out>/<B start>/Miniscope/` (session B), each
       with its AVIs, its slice of `timeStamps.csv` (renumbered, B's times from 0), `metaData.json`,
       and a session `metaData.json` whose `recordingStartTime` orders A before B. The boundary
       (default: `session.json`'s) must fall between two AVI files, because files are cloned, not cut:
       stitch with `--boundary` on a file boundary (1,000 frames per file in minisim).
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import subprocess
import sys
from pathlib import Path

SUBDIRS = ("img", "Miniscope", "My_V4_Miniscope")


def avi_frame_count(path: Path) -> int:
    """Video frames of an uncompressed AVI: the `##dc` / `##db` chunks of its `movi` list."""
    n = 0
    with path.open("rb") as f:
        head = f.read(1 << 20)
        i = head.find(b"movi")
        if i < 0:
            raise SystemExit(f"{path}: no movi list")
        off = i + 4
        size = path.stat().st_size
        while off + 8 <= size:
            f.seek(off)
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            cid, sz = hdr[:4], struct.unpack("<I", hdr[4:])[0]
            if cid == b"idx1":
                break
            if cid[2:] in (b"dc", b"db"):
                n += 1
            off += 8 + sz + (sz & 1)
    return n


def avi_dir(session: Path) -> Path:
    """The folder of a session that holds `0.avi`."""
    for d in (session, *(session / s for s in SUBDIRS)):
        if (d / "0.avi").exists():
            return d
    raise SystemExit(f"{session}: no 0.avi in it or in {', '.join(SUBDIRS)}")


def numbered_avis(d: Path) -> list[Path]:
    """`0.avi, 1.avi, ...` of `d`, up to the first missing number (qc_eval's rule)."""
    out = []
    while (d / f"{len(out)}.avi").exists():
        out.append(d / f"{len(out)}.avi")
    return out


def timestamp_rows(d: Path) -> tuple[str, list[list[str]]] | None:
    p = d / "timeStamps.csv"
    if not p.exists():
        return None
    lines = [ln for ln in p.read_text().splitlines() if ln.strip()]
    return lines[0], [ln.split(",") for ln in lines[1:]]


def fps_of(d: Path) -> float | None:
    """1000 over the median positive frame interval of `timeStamps.csv`, ms (None: no timestamps)."""
    ts = timestamp_rows(d)
    if ts is None:
        return None
    t = [float(r[1]) for r in ts[1]]
    dt = sorted(b - a for a, b in zip(t, t[1:]) if b > a)
    return 1000.0 / dt[len(dt) // 2] if dt else None


def link(src: Path, dst: Path) -> None:
    """An APFS clone of `src` (no extra space, a real file for the browser's folder input), or a
    symlink where the volume cannot clone."""
    if subprocess.run(["cp", "-c", str(src), str(dst)], capture_output=True).returncode != 0:
        os.symlink(src.resolve(), dst)


def fresh(out: Path) -> None:
    if out.exists() and any(out.iterdir()):
        raise SystemExit(f"{out} exists and is not empty")
    out.mkdir(parents=True, exist_ok=True)


def join(out: Path, sessions: list[Path]) -> None:
    fresh(out)
    k, starts, total, rates = 0, [], 0, []
    for s in sessions:
        d = avi_dir(s)
        avis = numbered_avis(d)
        n = sum(avi_frame_count(a) for a in avis)
        starts.append(total)
        for a in avis:
            link(a, out / f"{k}.avi")
            k += 1
        r = fps_of(d)
        rates.append(r)
        print(f"{s}: {len(avis)} files, {n} frames from frame {total}, {r and round(r, 3)} fps")
        total += n
    first = avi_dir(sessions[0])
    for name in ("timeStamps.csv", "metaData.json"):
        if (first / name).exists():
            (out / name).write_text((first / name).read_text())
    known = [r for r in rates if r]
    if known and max(known) > 1.01 * min(known):
        raise SystemExit(f"frame rates differ by more than 1 %: {rates}")
    print(f"{total} frames in {out}")
    print("--sessions " + ",".join(str(b) for b in starts[1:]))


def split(sim: Path, out: Path, boundary: int | None) -> None:
    src = sim / "daq" / "Miniscope"
    if boundary is None:
        boundary = json.loads((sim / "session.json").read_text())["boundary"]
    avis = numbered_avis(src)
    counts = [avi_frame_count(a) for a in avis]
    edges = [sum(counts[:i]) for i in range(len(counts) + 1)]
    if boundary not in edges[1:-1]:
        raise SystemExit(f"boundary {boundary} is not between two files (file starts {edges[:-1]})")
    cut = edges.index(boundary)
    ts = timestamp_rows(src)
    fps = fps_of(src) or 20.0
    b_start_s = int(boundary / fps) + 60
    meta = json.loads((sim / "daq" / "metaData.json").read_text())
    epoch = meta.get("recordingStartTime", {}).get("msecSinceEpoch", 946684800000)
    fresh(out)
    parts = [("00_00_00", avis[:cut], 0, boundary, 0)]
    hh, mm, ss = b_start_s // 3600, b_start_s // 60 % 60, b_start_s % 60
    parts.append((f"{hh:02d}_{mm:02d}_{ss:02d}", avis[cut:], boundary, edges[-1], b_start_s))
    for name, files, lo, hi, start_s in parts:
        scope = out / name / "Miniscope"
        scope.mkdir(parents=True)
        for i, a in enumerate(files):
            link(a, scope / f"{i}.avi")
        if (src / "metaData.json").exists():
            (scope / "metaData.json").write_text((src / "metaData.json").read_text())
        if ts is not None:
            header, rows = ts
            t0 = float(rows[lo][1])
            body = [f"{f - lo},{float(r[1]) - t0:g},{r[2] if len(r) > 2 else 0}" for f, r in enumerate(rows) if lo <= f < hi]
            (scope / "timeStamps.csv").write_text(header + "\n" + "\n".join(body) + "\n")
        (out / name / "metaData.json").write_text(
            json.dumps({"recordingStartTime": {"msecSinceEpoch": epoch + 1000 * start_s}})
        )
        print(f"{out / name}: {len(files)} files, frames {lo}..{hi}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    j = sub.add_parser("join")
    j.add_argument("out", type=Path)
    j.add_argument("sessions", type=Path, nargs="+")
    s = sub.add_parser("split")
    s.add_argument("sim", type=Path)
    s.add_argument("out", type=Path)
    s.add_argument("--boundary", type=int)
    a = ap.parse_args()
    if a.cmd == "join":
        join(a.out, a.sessions)
    else:
        split(a.sim, a.out, a.boundary)


if __name__ == "__main__":
    sys.exit(main())
