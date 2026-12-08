#!/usr/bin/env python
"""A minisim recording and its ground truth binned or subsampled K x K
(results/2026-12-05-spatial-binning-explore.md, results/2026-12-05-binning-trace-noise.md).

    bin_sim.py SIM OUT_DIR K [--skip]

Writes OUT_DIR (made if missing) with
- `daq`: for K = 1 a symlink to SIM/daq. For K > 1, `daq/Miniscope/<i>.avi` are SIM's AVIs binned K x K (mean of each
  block, rounded half up to u8, a partial last row or column dropped), uncompressed 8-bit GREY; the frame timestamps
  and metadata are copied and `daq/ground_truth` is a symlink. An 8-bit file cannot hold the mean's fraction, so a run
  on them with `--bin 1` reads coarser frames than the app and `qc_eval --bin K` on SIM, which keep the block mean in
  f32 (`preprocess/binning.rs`). To score `qc_eval --bin K`, pair the full-resolution video with this `oracle.bin`.
- `oracle.bin`: SIM's CALAORC1 ground truth at the binned size. Every footprint (full and core) is the mean of its
  K x K blocks, on the binned frame's grid; centres move to binned pixel coordinates, (c - (K - 1) / 2) / K, with
  pixel centres at integers; flags and true traces are copied unchanged (so `detectable` is the full-resolution
  flag and the same units count towards recall in every arm).
- `shifts.npy` (motion sims): the true rigid shifts divided by K.
- `spec.json`: SIM's spec, copied.

`--skip` subsamples instead of binning: the pixel at the top left of each K x K block is kept and the others are
dropped (rows and columns 0, K, 2K, ...), the read-1-skip-1 subsampling of a monochrome onsemi PYTHON 480 in both
directions (datasheet NOIP1SN0480A/D, "Subsampling"; its colour variant reads 2 and skips 2, which is not modelled).
The kept pixels keep their own noise, so a cell's light falls to 1 / K² of the full frame's. The ground-truth
footprints are sampled at the same pixels and their centres become c / K.

Needs numpy.
"""

from __future__ import annotations

import shutil
import struct
import sys
from pathlib import Path

import numpy as np


def bin_patch(y0: int, x0: int, ph: int, pw: int, vals: np.ndarray, k: int, h: int, w: int, skip: bool = False):
    """Mean of each k x k block of a patch at (y0, x0) of the raw frame (with `skip`: the block's top-left pixel), on
    the binned grid of an h x w frame."""
    by0, bx0 = y0 // k, x0 // k
    by1, bx1 = -(-(y0 + ph) // k), -(-(x0 + pw) // k)
    big = np.zeros(((by1 - by0) * k, (bx1 - bx0) * k), np.float64)
    oy, ox = y0 - by0 * k, x0 - bx0 * k
    big[oy : oy + ph, ox : ox + pw] = vals.reshape(ph, pw)
    out = big[::k, ::k] if skip else big.reshape(by1 - by0, k, bx1 - bx0, k).mean(axis=(1, 3))
    # crop to the binned frame (the recording drops a partial last row or column)
    cy0, cx0 = max(by0, 0), max(bx0, 0)
    cy1, cx1 = min(by1, h), min(bx1, w)
    if cy1 <= cy0 or cx1 <= cx0:
        return 0, 0, 1, 1, np.zeros(1, np.float32)
    out = out[cy0 - by0 : cy1 - by0, cx0 - bx0 : cx1 - bx0]
    return cy0, cx0, cy1 - cy0, cx1 - cx0, out.astype(np.float32).ravel()


def bin_oracle(src: Path, dst: Path, k: int, skip: bool = False) -> tuple[int, int, int]:
    b = src.read_bytes()
    assert b[:8] == b"CALAORC1", f"{src}: not a CALAORC1 file"
    h, w, n, t = struct.unpack_from("<4I", b, 8)
    hb, wb = h // k, w // k
    o = 24
    out = [b"CALAORC1", struct.pack("<4I", hb, wb, n, t)]
    for _ in range(n):
        uid, flags, cy, cx = struct.unpack_from("<I4sff", b, o)
        o += 16
        off = 0.0 if skip else (k - 1) / 2
        out.append(struct.pack("<I4sff", uid, flags, (cy - off) / k, (cx - off) / k))
        for _ in range(2):  # full, then core
            y0, x0, ph, pw = struct.unpack_from("<iiII", b, o)
            o += 16
            vals = np.frombuffer(b, "<f4", ph * pw, o)
            o += 4 * ph * pw
            ny0, nx0, nh, nw, nv = bin_patch(y0, x0, ph, pw, vals, k, hb, wb, skip)
            out.append(struct.pack("<iiII", ny0, nx0, nh, nw))
            out.append(nv.astype("<f4").tobytes())
    assert len(b) - o == 4 * n * t, "trailing bytes are not n x t traces"
    out.append(b[o:])
    dst.write_bytes(b"".join(out))
    return hb, wb, n


def avi_frames(path: Path):
    """(width, height, nominal fps, bytes, frame offsets) of an uncompressed 8-bit AVI: the `00dc` chunks of its `movi` list, as a memmap view."""
    b = np.memmap(path, np.uint8, "r")
    head = bytes(b[: 64 * 1024])
    i = head.index(b"avih")
    usec = struct.unpack_from("<I", head, i + 8)[0]
    w, h = struct.unpack_from("<II", head, i + 8 + 32)
    j = head.index(b"movi") + 4
    n = w * h
    offs = []
    end = len(b)
    while j + 8 <= end:
        tag, size = bytes(b[j : j + 4]), struct.unpack("<I", bytes(b[j + 4 : j + 8]))[0]
        if tag == b"00dc":
            assert size == n, f"{path}: frame chunk of {size} bytes, want {n}"
            offs.append(j + 8)
        elif tag in (b"idx1", b"LIST", b"RIFF"):
            break
        j += 8 + size + (size & 1)
    return w, h, round(1e6 / usec), b, offs


def write_avi(path: Path, w: int, h: int, frames: list[bytes], fps: int) -> None:
    """Uncompressed 8-bit GREY AVI with an idx1 index."""
    n, fsz = len(frames), w * h
    avih = struct.pack("<10I4I", 1_000_000 // fps, fsz * fps, 0, 0x10, n, 0, 1, fsz, w, h, 0, 0, 0, 0)
    strh = struct.pack("<4s4sIHHIIIIIIIIhhhh", b"vids", b"GREY", 0, 0, 0, 0, 1, fps, 0, n, fsz, 0xFFFFFFFF, 0,
                       0, 0, w, h)  # fmt: skip
    strf = struct.pack("<IiiHH4sIiiII", 40, w, h, 1, 8, b"GREY", fsz, 0, 0, 0, 0)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return tag + struct.pack("<I", len(data)) + data + (b"\0" if len(data) & 1 else b"")

    def lst(kind: bytes, data: bytes) -> bytes:
        return b"LIST" + struct.pack("<I", 4 + len(data)) + kind + data

    hdrl = lst(b"hdrl", chunk(b"avih", avih) + lst(b"strl", chunk(b"strh", strh) + chunk(b"strf", strf)))
    movi = b"".join(chunk(b"00dc", f) for f in frames)
    idx = b"".join(struct.pack("<4sIII", b"00dc", 0x10, 4 + i * (8 + fsz), fsz) for i in range(n))
    body = b"AVI " + hdrl + lst(b"movi", movi) + chunk(b"idx1", idx)
    path.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)


def bin_video(src: Path, dst: Path, k: int, skip: bool = False) -> None:
    """SIM's daq folder with every Miniscope AVI binned k x k, or subsampled with `skip` (see the module doc)."""
    (dst / "Miniscope").mkdir(parents=True, exist_ok=True)
    for f in ("metaData.json",):
        if (src / f).exists():
            shutil.copy(src / f, dst / f)
    for f in ("metaData.json", "timeStamps.csv"):
        if (src / "Miniscope" / f).exists():
            shutil.copy(src / "Miniscope" / f, dst / "Miniscope" / f)
    gt = dst / "ground_truth"
    if not gt.exists():
        gt.symlink_to(src / "ground_truth")
    nn = k * k
    for i in range(10_000):
        p = src / "Miniscope" / f"{i}.avi"
        if not p.exists():
            break
        q = dst / "Miniscope" / f"{i}.avi"
        if q.exists():
            continue
        w, h, fps, b, offs = avi_frames(p)
        hb, wb = h // k, w // k
        out = []
        for o in offs:
            fr = np.asarray(b[o : o + w * h], np.uint32).reshape(h, w)[: hb * k, : wb * k]
            if skip:
                out.append(fr[::k, ::k].astype(np.uint8).tobytes())
                continue
            sm = fr.reshape(hb, k, wb, k).sum(axis=(1, 3))
            out.append(((sm + nn // 2) // nn).astype(np.uint8).tobytes())
        write_avi(q, wb, hb, out, fps)


def main(argv: list[str]) -> None:
    skip = "--skip" in argv
    argv = [a for a in argv if a != "--skip"]
    if len(argv) != 3:
        sys.exit(__doc__)
    sim, out, k = Path(argv[0]).resolve(), Path(argv[1]), int(argv[2])
    assert k >= 1 and not (skip and k == 1)
    out.mkdir(parents=True, exist_ok=True)
    if k == 1:
        link = out / "daq"
        if not link.exists():
            link.symlink_to(sim / "daq")
    else:
        bin_video(sim / "daq", out / "daq", k, skip)
    hb, wb, n = bin_oracle(sim / "oracle.bin", out / "oracle.bin", k, skip)
    if (sim / "shifts.npy").exists():
        np.save(out / "shifts.npy", np.load(sim / "shifts.npy") / k)
    shutil.copy(sim / "spec.json", out / "spec.json")
    print(f"{out}: {wb}x{hb} px, {n} units, {'subsampled' if skip else 'bin'} {k}")


if __name__ == "__main__":
    main(sys.argv[1:])
