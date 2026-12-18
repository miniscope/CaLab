#!/usr/bin/env python
"""Truth-free cell diameter from the movie itself: covariance / correlation against distance.

    uv run --no-project --with numpy --with scipy --with opencv-python-headless \
        --with matplotlib --with zarr python tools/cala-eval/cell_size_estimate.py \
        RECORDING_DIR_OR_AVI --out OUT_DIR [--seconds 300] [--start 60] [--bin 4] \
        [--truth truth.npz] [--ref NAME=PATH ...] [--preset-px 10]

No optics and no clicking: the size is read from how far a pixel's activity is shared by its
neighbours. Steps:

1. Read `--seconds` of video from `--start`, fill dropped (black) frames with the previous frame,
   average `--bin` frames, register rigidly (phase correlation on a high-passed template).
2. Temporal high-pass (subtract a `--hp` s moving mean per pixel): removes the slow background,
   bleaching and most of the neuropil drift; the cells' transients stay.
3. Seeds: local maxima of Cn x PNR (CaImAn's seeding image), `--seeds` of them.
4. Per seed, the covariance of every pixel within `--radius` with the seed pixel. For an isolated
   cell with footprint a(x) and independent noise, cov(seed, x) = a(seed) a(x) var(c), so the map
   is the footprint up to a constant and a flat offset (shared background). The correlation map is
   also made; it saturates toward 1 inside bright cells, so it is reported, not used.
5. Diameter per seed = half-max equivalent diameter `2 sqrt(A_half / pi)` of the offset-removed
   covariance map (the component holding the seed), the same statistic as `fp_scales.py` and
   `gt_scales.py` use for footprints, so it compares directly to cala's `cell_diameter_px`.
   The estimate is the smallest prominent mode of the seeds' diameters (`smallest_mode`):
   out-of-focus cells and correlated neighbours only make seeds larger. The upper quartile of
   the seeds and variants (events-only reference, 2D Gaussian fit, pooled map, radial-profile
   fit) are reported beside it. Measurements: `results/2026-12-02-cell-size-estimate.md`.
6. A seedless variant: the movie's mean spatial autocovariance (Wiener-Khinchin), whose Gaussian
   width is sqrt(2) x the footprint's when one cell dominates.

Footprint diameters of references (`--truth` for a MiniMe sim, `--ref` for Minian / CaImAn / cala
footprints: npz with `A` dense or as CSR pieces, a scipy sparse npz, or a Minian `A.zarr`) are
measured with the same half-max statistic.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import struct
import sys
from pathlib import Path

import cv2
import numpy as np
from scipy import ndimage, optimize, sparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fp_scales import half_max_diameter

FWHM_PER_SIGMA = 2.0 * math.sqrt(2.0 * math.log(2.0))


# ---------------------------------------------------------------- reading


def avi_files(path: Path) -> list[Path]:
    """The recording's .avi files in numeric order (a single file is returned as is)."""
    if path.is_file():
        return [path]

    def key(p: Path) -> int:
        m = re.search(r"(\d+)\.avi$", p.name)
        return int(m.group(1)) if m else 0

    return sorted(path.glob("*.avi"), key=key)


def recording_fps(path: Path) -> float | None:
    """Frame rate of a recording: Miniscope `metaData.json` `frameRate` (a number or "30FPS"),
    else the first .avi's header; None when neither gives one."""
    meta = (path if path.is_dir() else path.parent) / "metaData.json"
    if meta.is_file():
        try:
            m = re.search(
                r"[\d.]+", str(json.loads(meta.read_text()).get("frameRate", ""))
            )
            if m and float(m.group()) > 0:
                return float(m.group())
        except (json.JSONDecodeError, AttributeError):
            pass
    files = avi_files(path)
    if files:
        fps = cv2.VideoCapture(str(files[0])).get(cv2.CAP_PROP_FPS)
        if fps and fps > 0:
            return float(fps)
    return None


def read_frames(path: Path, start: int, count: int) -> np.ndarray:
    """`count` greyscale frames from global frame `start` across the numbered files, uint8."""
    out: list[np.ndarray] = []
    offset = 0
    for f in avi_files(path):
        cap = cv2.VideoCapture(str(f))
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        if offset + n <= start:
            offset += n
            cap.release()
            continue
        cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, start - offset))
        while len(out) < count:
            ok, fr = cap.read()
            if not ok:
                break
            out.append(fr[..., 1] if fr.ndim == 3 else fr)
        cap.release()
        offset += n
        if len(out) >= count:
            break
    if not out:
        raise SystemExit(f"no frames read from {path}")
    return np.stack(out)


def fill_dropped(frames: np.ndarray) -> int:
    """Replace black / near-black frames by the previous good frame in place; returns how many."""
    means = frames.reshape(len(frames), -1).mean(1)
    bad = means < 0.5 * np.median(means)
    for i in np.flatnonzero(bad):
        frames[i] = frames[i - 1] if i > 0 else frames[np.flatnonzero(~bad)[0]]
    return int(bad.sum())


def bin_time(frames: np.ndarray, k: int) -> np.ndarray:
    """Average every `k` frames, float32."""
    t = len(frames) // k * k
    return frames[:t].reshape(t // k, k, *frames.shape[1:]).astype(np.float32).mean(1)


# ---------------------------------------------------------------- registration


def highpass_image(img: np.ndarray, sigma: float = 3.0) -> np.ndarray:
    return img - cv2.GaussianBlur(img, (0, 0), sigma)


def register_rigid(movie: np.ndarray) -> np.ndarray:
    """Rigid registration to the median frame (phase correlation of high-passed frames); in place.

    Shifts are rounded to whole pixels: a sub-pixel warp interpolates, which correlates the noise
    of neighbouring pixels and fakes a short-range peak in the covariance. Border pixels wrap,
    so `main` keeps seeds out of a band as wide as the largest shift.
    """
    tmpl = highpass_image(np.median(movie[:: max(1, len(movie) // 200)], axis=0))
    win = cv2.createHanningWindow(tmpl.shape[::-1], cv2.CV_32F)
    shifts = np.zeros((len(movie), 2), np.float32)
    for i, fr in enumerate(movie):
        (dx, dy), _ = cv2.phaseCorrelate(
            tmpl.astype(np.float32), highpass_image(fr), win
        )
        shifts[i] = dx, dy
        movie[i] = np.roll(fr, (-round(dy), -round(dx)), axis=(0, 1))
    return shifts


# ---------------------------------------------------------------- preprocessing


def temporal_highpass(movie: np.ndarray, win: int) -> None:
    """Subtract a centred moving mean of `win` frames per pixel, in place."""
    t = len(movie)
    cs = np.cumsum(movie, axis=0, dtype=np.float64)
    cs = np.concatenate([np.zeros((1, *movie.shape[1:])), cs])
    h = win // 2
    lo = np.clip(np.arange(t) - h, 0, t)
    hi = np.clip(np.arange(t) + h + 1, 0, t)
    for i in range(t):
        movie[i] -= ((cs[hi[i]] - cs[lo[i]]) / (hi[i] - lo[i])).astype(np.float32)


def remove_shared(x: np.ndarray, k: int, block: int = 8) -> np.ndarray | None:
    """Regress out the top `k` temporal components of the `block` x `block`-binned movie, in place.

    At that coarse scale single cells are averaged away, so the top components are what the whole
    field shares: LED / gain flicker, hemodynamics, broad neuropil. Left in, they correlate every
    pixel with its neighbours in proportion to brightness and swamp the cells (wireless session).
    """
    if k <= 0:
        return None
    t, h, w = x.shape
    hb, wb = h // block * block, w // block * block
    coarse = (
        x[:, :hb, :wb].reshape(t, hb // block, block, wb // block, block).mean((2, 4))
    )
    coarse = coarse.reshape(t, -1) - coarse.reshape(t, -1).mean(0)
    u, _, _ = np.linalg.svd(coarse, full_matrices=False)
    u = u[:, :k].astype(np.float32)
    flat = x.reshape(t, -1)
    flat -= u @ (u.T @ flat)
    return u


def local_corr_image(x: np.ndarray) -> np.ndarray:
    """Mean temporal correlation of each pixel with its 8 neighbours (Cn)."""
    z = x - x.mean(0)
    z /= z.std(0) + 1e-6
    acc = np.zeros(x.shape[1:], np.float32)
    cnt = np.zeros(x.shape[1:], np.float32)
    h, w = x.shape[1:]
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            ys, yd = (
                slice(max(0, dy), h + min(0, dy)),
                slice(max(0, -dy), h + min(0, -dy)),
            )
            xs, xd = (
                slice(max(0, dx), w + min(0, dx)),
                slice(max(0, -dx), w + min(0, -dx)),
            )
            acc[yd, xd] += np.einsum("tij,tij->ij", z[:, yd, xd], z[:, ys, xs]) / len(z)
            cnt[yd, xd] += 1
    return acc / cnt


def pnr_image(x: np.ndarray) -> np.ndarray:
    """Peak of the movie over its noise sd (from frame-to-frame differences)."""
    noise = np.diff(x, axis=0).std(0) / math.sqrt(2) + 1e-6
    return x.max(0) / noise


def pick_seeds(score: np.ndarray, n: int, margin: int, min_dist: int = 3) -> np.ndarray:
    """Top `n` local maxima of `score` at least `margin` px from the border, (y, x)."""
    peaks = score == ndimage.maximum_filter(score, size=2 * min_dist + 1)
    peaks[:margin] = peaks[-margin:] = False
    peaks[:, :margin] = peaks[:, -margin:] = False
    ys, xs = np.nonzero(peaks)
    order = np.argsort(score[ys, xs])[::-1][:n]
    return np.stack([ys[order], xs[order]], 1)


# ---------------------------------------------------------------- profiles


def patch(a: np.ndarray, y: int, x: int, r: int) -> np.ndarray:
    """The (2r+1)^2 window of `a` (2D, or 3D with time first) around (y, x), NaN outside the frame,
    so seeds near the border keep a map (small fields would otherwise lose most seeds)."""
    h, w = a.shape[-2:]
    out = np.full((*a.shape[:-2], 2 * r + 1, 2 * r + 1), np.nan, np.float32)
    y0, y1, x0, x1 = max(0, y - r), min(h, y + r + 1), max(0, x - r), min(w, x + r + 1)
    out[..., y0 - (y - r) : y1 - (y - r), x0 - (x - r) : x1 - (x - r)] = a[
        ..., y0:y1, x0:x1
    ]
    return out


def seed_maps(
    x: np.ndarray, seeds: np.ndarray, r: int
) -> tuple[np.ndarray, np.ndarray]:
    """Covariance and correlation of each pixel within `r` with the seed pixel, (n, 2r+1, 2r+1)."""
    xc = x - x.mean(0)
    sd = xc.std(0) + 1e-6
    t = len(x)
    cov = np.empty((len(seeds), 2 * r + 1, 2 * r + 1), np.float32)
    cor = np.empty_like(cov)
    for k, (y, xx) in enumerate(seeds):
        c = np.tensordot(xc[:, y, xx], patch(xc, y, xx, r), axes=(0, 0)) / t
        cov[k] = c
        cor[k] = c / (sd[y, xx] * patch(sd, y, xx, r))
    return cov, cor


def event_maps(x: np.ndarray, seeds: np.ndarray, r: int, k: float = 2.0) -> np.ndarray:
    """Covariance of each pixel within `r` with the seed's events only, (n, 2r+1, 2r+1).

    The reference is the seed trace with everything below `k` noise sd set to 0. Its noise is
    mostly gone while its transients stay, so the map (still a(x) x a constant for an isolated cell,
    since the pixels' own noise is independent of the reference) is much less noisy: an
    event-triggered footprint without choosing events by hand.
    """
    xc = x - x.mean(0)
    t = len(x)
    out = np.empty((len(seeds), 2 * r + 1, 2 * r + 1), np.float32)
    for j, (y, xx) in enumerate(seeds):
        tr = xc[:, y, xx]
        noise = 1.4826 * np.median(np.abs(np.diff(tr))) / math.sqrt(2) + 1e-6
        ref = np.where(tr > k * noise, tr, 0.0).astype(np.float32)
        ref -= ref.mean()
        out[j] = np.tensordot(ref, patch(xc, y, xx, r), axes=(0, 0)) / t
    return out


def gauss2d(
    yx: tuple[np.ndarray, np.ndarray],
    a: float,
    y0: float,
    x0: float,
    s: float,
    b: float,
) -> np.ndarray:
    yy, xx = yx
    return a * np.exp(-((yy - y0) ** 2 + (xx - x0) ** 2) / (2 * s**2)) + b


def fit_gauss2d(m: np.ndarray, rwin: int) -> float:
    """Circular 2D Gaussian + offset fit (free centre) within `rwin` of the centre; returns sigma.

    Uses every pixel instead of counting those above half the (noisy) peak, and the free centre
    removes the blur a radial profile gets from a seed that is off the cell's centre.
    """
    m = fix_centre(m)
    c = m.shape[0] // 2
    rwin = min(rwin, c)
    w = m[c - rwin : c + rwin + 1, c - rwin : c + rwin + 1].astype(float)
    yy, xx = np.mgrid[-rwin : rwin + 1, -rwin : rwin + 1].astype(float)
    b0 = float(np.nanmedian(w[np.hypot(yy, xx) > 0.8 * rwin]))
    ok = np.isfinite(w)
    try:
        (a, _, _, s, _), _ = optimize.curve_fit(
            gauss2d,
            (yy[ok], xx[ok]),
            w[ok],
            p0=(w[rwin, rwin] - b0, 0.0, 0.0, 2.0, b0),
            bounds=([0, -2, -2, 0.4, -np.inf], [np.inf, 2, 2, rwin, np.inf]),
            maxfev=4000,
        )
    except (RuntimeError, ValueError):
        return math.nan
    return float(s) if a > 0 else math.nan


def pooled_diameter(maps: np.ndarray) -> float:
    """Half-max diameter of the median of the peak-normalised, offset-removed maps."""
    norm = []
    for m in maps:
        mm = fix_centre(m) - offset_of(m)
        c = mm.shape[0] // 2
        pk = np.nanmax(mm[c - 1 : c + 2, c - 1 : c + 2])
        if pk > 0:
            norm.append(mm / pk)
    if not norm:
        return math.nan
    return half_max_diameter_map(np.nanmedian(np.stack(norm), 0))


def fix_centre(m: np.ndarray) -> np.ndarray:
    """Replace the centre (which carries the seed's own noise variance) by its 4 neighbours' mean."""
    m = m.copy()
    c = m.shape[0] // 2
    m[c, c] = (m[c - 1, c] + m[c + 1, c] + m[c, c - 1] + m[c, c + 1]) / 4
    return m


def radii(r: int) -> np.ndarray:
    yy, xx = np.mgrid[-r : r + 1, -r : r + 1]
    return np.hypot(yy, xx)


def radial_profile(m: np.ndarray) -> np.ndarray:
    """Mean of `m` in 1 px rings, p[0..r]."""
    r = m.shape[0] // 2
    ring = np.rint(radii(r)).astype(int)
    keep = (ring <= r) & np.isfinite(m)
    return (
        np.bincount(ring[keep], m[keep], minlength=r + 1)[: r + 1]
        / np.bincount(ring[keep], minlength=r + 1)[: r + 1]
    )


def offset_of(m: np.ndarray) -> float:
    """Flat background of a map: the median of its outer ring (distance > 0.8 r)."""
    r = m.shape[0] // 2
    return float(np.nanmedian(m[radii(r) > 0.8 * r]))


def peak_z(m: np.ndarray) -> float:
    """Peak of the offset-removed map over the robust sd of its outer ring: how clearly the seed's
    activity stands above estimation noise. Noise seeds (a single bright pixel) score low."""
    r = m.shape[0] // 2
    outer = m[radii(r) > 0.8 * r]
    outer = outer[np.isfinite(outer)]
    mm = fix_centre(m) - np.median(outer)
    noise = 1.4826 * np.median(np.abs(outer - np.median(outer))) + 1e-12
    return float(np.nanmax(mm[r - 1 : r + 2, r - 1 : r + 2]) / noise)


def half_max_diameter_map(m: np.ndarray) -> float:
    """Half-max equivalent diameter of the component holding the centre, offset removed."""
    m = fix_centre(m) - offset_of(m)
    c = m.shape[0] // 2
    pk = np.nanmax(m[c - 1 : c + 2, c - 1 : c + 2])
    if not pk > 0:
        return math.nan
    m = np.nan_to_num(m, nan=-np.inf)
    lab, _ = ndimage.label(m >= 0.5 * pk)
    centre_lab = lab[c - 1 : c + 2, c - 1 : c + 2].max()
    if centre_lab == 0:
        return math.nan
    # the centre's component only, so a neighbour above half the peak does not count
    # clipped at the centre's peak, so half of `pk` stays the threshold
    return half_max_diameter(np.where(lab == centre_lab, np.minimum(m, pk), 0.0))


def gauss_offset(d: np.ndarray, a: float, s: float, b: float) -> np.ndarray:
    return a * np.exp(-(d**2) / (2 * s**2)) + b


def fit_profile(p: np.ndarray, start: int = 1) -> tuple[float, float, float]:
    """Gaussian + offset fit of a radial profile from ring `start`; (amplitude, sigma, offset)."""
    d = np.arange(len(p), dtype=float)[start:]
    y = p[start:]
    ok = np.isfinite(y)
    d, y = d[ok], y[ok]
    if len(y) < 4:
        return math.nan, math.nan, math.nan
    try:
        (a, s, b), _ = optimize.curve_fit(
            gauss_offset,
            d,
            y,
            p0=(y[0] - y[-1], 3.0, y[-1]),
            bounds=([0, 0.3, -np.inf], [np.inf, len(p), np.inf]),
            maxfev=5000,
        )
        return float(a), float(s), float(b)
    except (RuntimeError, ValueError):
        return math.nan, math.nan, math.nan


def spatial_autocov(x: np.ndarray, r: int) -> np.ndarray:
    """Mean spatial autocovariance of the frames (Wiener-Khinchin), cropped to +-r."""
    h, w = x.shape[1:]
    power = np.zeros((h, w), np.float64)
    for fr in x:
        f = np.fft.fft2(fr - fr.mean())
        power += (f * f.conj()).real
    ac = np.fft.fftshift(np.fft.ifft2(power).real) / (len(x) * h * w)
    cy, cx = h // 2, w // 2
    return ac[cy - r : cy + r + 1, cx - r : cx + r + 1].astype(np.float32)


# ---------------------------------------------------------------- reference footprints


def load_footprints(path: Path, h: int, w: int) -> np.ndarray | sparse.csr_matrix:
    """Footprints as (cells, h*w): MiniMe truth / compare3 npz, scipy sparse npz or Minian zarr."""
    if path.suffix == ".zarr" or path.is_dir():
        import zarr

        g = zarr.open(str(path), mode="r")
        arr = np.asarray(g["A"][:] if "A" in g else g[:])
        return arr.reshape(arr.shape[0], -1)
    z = np.load(path, allow_pickle=True)
    if "A_data" in z.files:
        return sparse.csr_matrix(
            (z["A_data"], z["A_indices"], z["A_indptr"]), shape=tuple(z["A_shape"])
        )
    if "indptr" in z.files and "format" in z.files:
        return sparse.load_npz(path).tocsr()
    a = z["A"]
    if (
        a.shape[0] == h * w and a.shape[1] != h * w
    ):  # (pixels, cells), CaImAn's orientation
        a = a.T
    return a


def component_diameter(img: np.ndarray) -> float:
    """Half-max equivalent diameter of the connected part around the image's maximum."""
    pk = img.max()
    if pk <= 0:
        return math.nan
    lab, _ = ndimage.label(img >= 0.5 * pk)
    return half_max_diameter(np.where(lab == lab.flat[np.argmax(img)], img, 0.0))


def rendered_footprints(
    x: np.ndarray, traces: np.ndarray, min_z: float = 10.0
) -> np.ndarray:
    """Half-max diameters of the footprints as they are in the preprocessed movie.

    Joint least squares of the movie on every true trace (processed exactly as the movie: binned,
    high-passed, shared components removed): A = X C (C'C)^-1. Overlapping cells are separated by
    the regression. Returns one value per trace, NaN where the footprint peak is under `min_z`
    robust sd of the rest of its map (silent in this window).
    """
    t = len(x)
    flat = x.reshape(t, -1)
    c = traces - traces.mean(0)
    g = c.T @ c + 1e-6 * np.eye(c.shape[1])
    a = np.linalg.solve(g, c.T @ flat)
    h, w = x.shape[1:]
    out = []
    for row in a:
        mad = 1.4826 * np.median(np.abs(row - np.median(row))) + 1e-12
        if row.max() / mad < min_z:
            out.append(math.nan)
            continue
        img = row.reshape(h, w)
        py, px = np.unravel_index(np.argmax(img), img.shape)
        r = 20
        win = img[max(0, py - r) : py + r + 1, max(0, px - r) : px + r + 1]
        out.append(component_diameter(win - np.median(win)))
    return np.asarray(out)


def read_oracle(path: Path) -> tuple[np.ndarray, list[np.ndarray], np.ndarray]:
    """minisim `oracle.bin` (CALAORC1): detectable flags, full footprint patches, traces (n, T)."""
    b = path.read_bytes()
    assert b[:8] == b"CALAORC1", f"{path}: not a CALAORC1 file"
    _h, _w, n, t = struct.unpack("<4I", b[8:24])
    o = 24
    det, patches = [], []
    for _ in range(n):
        flags = b[o + 4 : o + 8]
        o += 16  # id, flags, centre
        for kind in range(2):  # full, core
            _y0, _x0, ph, pw = struct.unpack("<iiII", b[o : o + 16])
            o += 16
            v = np.frombuffer(b, "<f4", ph * pw, o).reshape(ph, pw)
            o += 4 * ph * pw
            if kind == 0:
                patches.append(np.maximum(v, 0))
        det.append(flags[0] != 0)
    return np.array(det), patches, np.frombuffer(b, "<f4", n * t, o).reshape(n, t)


def minisim_in_focus(oracle: Path) -> np.ndarray | None:
    """The `in_focus` flags of the sim's `daq/ground_truth/ground_truth.zarr`, oracle order."""
    z = oracle.parent / "daq/ground_truth/ground_truth.zarr"
    if not z.exists():
        return None
    import zarr

    return np.asarray(zarr.open(str(z), mode="r")["ground_truth/in_focus"][:]).astype(
        bool
    )


def patch_diameter(v: np.ndarray) -> float:
    return half_max_diameter(v)


def footprint_diameters(
    a: np.ndarray | sparse.csr_matrix, h: int, w: int
) -> np.ndarray:
    """Half-max equivalent diameter of every footprint (fp_scales.half_max_diameter)."""
    out = []
    for i in range(a.shape[0]):
        row = a[i].toarray().ravel() if sparse.issparse(a) else np.asarray(a[i]).ravel()
        if row.max() > 0:
            out.append(half_max_diameter(row))
    return np.asarray(out)


# ---------------------------------------------------------------- population estimate


def mode_of(v: np.ndarray, bw: float = 0.08) -> float:
    """Peak of a Gaussian KDE of log(d) (the highest mode)."""
    lv = np.log(v[np.isfinite(v) & (v > 0)])
    if len(lv) == 0:
        return math.nan
    grid = np.linspace(lv.min(), lv.max(), 400)
    dens = np.exp(-((grid[:, None] - lv[None]) ** 2) / (2 * bw**2)).sum(1)
    return float(np.exp(grid[np.argmax(dens)]))


def smallest_mode(
    v: np.ndarray, bw: float = 0.12, min_frac: float = 0.3, floor: float = 1.5
) -> float:
    """The smallest prominent mode of a KDE of log(d) (density >= `min_frac` x the highest).

    In-focus cells are the smallest coherent units in the field; out-of-focus cells, glow and
    correlated neighbours only make seeds larger. Where out-of-focus cells outnumber in-focus
    ones, seed sizes split into two groups and the median lands between them.
    """
    lv = np.log(v[np.isfinite(v) & (v > floor)])
    if len(lv) == 0:
        return math.nan
    grid = np.linspace(lv.min() - 2 * bw, lv.max() + 2 * bw, 500)
    dens = np.exp(-((grid[:, None] - lv[None]) ** 2) / (2 * bw**2)).sum(1)
    peaks = np.flatnonzero(
        (dens[1:-1] >= dens[:-2])
        & (dens[1:-1] >= dens[2:])
        & (dens[1:-1] >= min_frac * dens.max())
    )
    return float(np.exp(grid[peaks[0] + 1]))


# ---------------------------------------------------------------- report


def quart(v: np.ndarray) -> str:
    v = v[np.isfinite(v)]
    if len(v) == 0:
        return "n/a"
    q1, q2, q3 = np.percentile(v, [25, 50, 75])
    return f"{q2:5.1f}  [{q1:4.1f}-{q3:4.1f}]  n={len(v)}"


def figure(
    out: Path,
    title: str,
    cn: np.ndarray,
    seeds: np.ndarray,
    d_seed: np.ndarray,
    prof_cov: np.ndarray,
    prof_cor: np.ndarray,
    ac_prof: np.ndarray,
    refs: dict[str, np.ndarray],
    estimate: float,
) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots(1, 3, figsize=(16, 5.2))
    ax[0].imshow(
        cn, cmap="gray", vmin=np.percentile(cn, 1), vmax=np.percentile(cn, 99.7)
    )
    for (y, x), d in zip(seeds[:80], d_seed[:80]):
        if np.isfinite(d):
            ax[0].add_patch(
                plt.Circle((x, y), d / 2, fill=False, color="tab:orange", lw=0.7)
            )
    ax[0].set_title(
        f"Cn, rings = per-seed half-max diameter (top 80)\nestimate (smallest mode) {estimate:.1f} px"
    )
    ax[0].axis("off")

    d = np.arange(prof_cov.shape[1])
    for name, prof, col in (
        ("covariance (used)", prof_cov, "tab:blue"),
        ("correlation", prof_cor, "tab:green"),
    ):
        norm = (prof - prof[:, -3:].mean(1, keepdims=True)) / (
            prof[:, 1:2] - prof[:, -3:].mean(1, keepdims=True) + 1e-9
        )
        med = np.nanmedian(norm, 0)
        ax[1].plot(d[1:], med[1:], color=col, label=name)
        ax[1].fill_between(
            d[1:], *np.nanpercentile(norm, [25, 75], 0)[:, 1:], color=col, alpha=0.15
        )
    acn = (ac_prof - ac_prof[-3:].mean()) / (ac_prof[1] - ac_prof[-3:].mean())
    ax[1].plot(
        d[1:], acn[1:], color="tab:gray", ls="--", label="global autocov (seedless)"
    )
    ax[1].axhline(0.5, color="k", lw=0.5, ls=":")
    ax[1].axvline(estimate / 2, color="tab:orange", lw=1, label="estimate radius")
    ax[1].set_xlabel("distance from seed (px)")
    ax[1].set_ylabel("normalised to ring 1, offset removed")
    ax[1].set_title("activity shared with the seed vs distance")
    ax[1].legend(fontsize=8)

    bins = np.linspace(0, max(30, np.nanpercentile(d_seed, 99) + 2), 50)
    ax[2].hist(
        d_seed[np.isfinite(d_seed)],
        bins,
        alpha=0.5,
        label="seeds (covariance)",
        density=True,
    )
    for name, v in refs.items():
        ax[2].hist(
            v,
            bins,
            histtype="step",
            lw=1.5,
            label=f"{name} (med {np.median(v):.1f})",
            density=True,
        )
    ax[2].axvline(estimate, color="tab:orange", lw=1.5)
    ax[2].set_xlabel("half-max diameter (px)")
    ax[2].set_title("estimate vs reference footprints")
    ax[2].legend(fontsize=8)
    fig.suptitle(title)
    fig.tight_layout()
    fig.savefig(out / "cell_size.png", dpi=120)
    plt.close(fig)


# ---------------------------------------------------------------- main


def process_traces(
    tr: np.ndarray, t: int, k: int, hp_win: int, u: np.ndarray | None
) -> np.ndarray:
    """Traces (T_raw, n) processed as the movie: binned by `k`, high-passed, shared removed."""
    tr = tr[: t * k].astype(np.float32).reshape(t, k, -1).mean(1)
    temporal_highpass(tr, hp_win)
    if u is not None:
        tr -= u @ (u.T @ tr)
    return tr


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("recording", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument(
        "--fps",
        type=float,
        help="default: the recording's (metaData.json, else .avi header)",
    )
    ap.add_argument("--start", type=float, default=60.0, help="s")
    ap.add_argument("--seconds", type=float, default=300.0)
    ap.add_argument("--bin", type=int, default=4, help="frames averaged")
    ap.add_argument("--hp", type=float, default=10.0, help="high-pass window, s")
    ap.add_argument("--shared", type=int, default=2, help="shared components removed")
    ap.add_argument("--radius", type=int, default=25, help="px")
    ap.add_argument("--seeds", type=int, default=300)
    ap.add_argument(
        "--min-z", type=float, default=10.0, help="seed peak / outer-ring noise"
    )
    ap.add_argument("--no-register", action="store_true")
    ap.add_argument(
        "--oracle-shifts",
        type=int,
        choices=(1, -1),
        help="diagnostic: undo --truth shifts (sign)",
    )
    ap.add_argument("--truth", type=Path, help="MiniMe truth.npz (detectable cells)")
    ap.add_argument(
        "--oracle", type=Path, help="minisim oracle.bin (+ its in_focus flags)"
    )
    ap.add_argument("--masks", type=Path, help="truth_masks.npz (`masks`: n x H x W)")
    ap.add_argument("--ref", action="append", default=[], help="NAME=PATH footprints")
    ap.add_argument(
        "--preset-px", type=float, help="the scope preset's diameter, for the table"
    )
    a = ap.parse_args(argv)
    a.out.mkdir(parents=True, exist_ok=True)

    a.fps = a.fps or recording_fps(a.recording)
    if not a.fps:
        raise SystemExit(f"{a.recording}: no frame rate found; pass --fps")
    raw = read_frames(a.recording, int(a.start * a.fps), int(a.seconds * a.fps))
    dropped = fill_dropped(raw)
    if a.oracle_shifts:
        f0 = int(a.start * a.fps)
        tsh = np.load(a.truth)["shifts"][f0 : f0 + len(raw)].astype(int)
        for i, (sy, sx) in enumerate(tsh):
            raw[i] = np.roll(
                raw[i], (a.oracle_shifts * sy, a.oracle_shifts * sx), axis=(0, 1)
            )
        a.no_register = True
    x = bin_time(raw, a.bin)
    del raw
    t, h, w = x.shape
    shifts = np.zeros((t, 2)) if a.no_register else register_rigid(x)
    temporal_highpass(x, max(3, int(a.hp * a.fps / a.bin)))  # = hp_win
    u = remove_shared(x, a.shared)
    hp_win = max(3, int(a.hp * a.fps / a.bin))

    cn = local_corr_image(x)
    score = cn * pnr_image(x)
    # registration wraps rows and columns around the frame (np.roll): a band as wide as the
    # largest shift flickers together and seeds there are artefacts
    band = 3 + math.ceil(np.abs(shifts).max())
    seeds = pick_seeds(score, a.seeds, margin=band)
    cov, cor = seed_maps(x, seeds, a.radius)
    z = np.array([peak_z(m) for m in cov])
    d_all = np.array([half_max_diameter_map(m) for m in cov])
    keep = z >= a.min_z
    d_z6 = smallest_mode(d_all[z >= 6])
    if not keep.any():
        msg = f"# {a.recording}\nno seed with peak z >= {a.min_z:g} (best {np.nanmax(z):.1f}); "
        msg += f"smallest mode at z >= 6: {d_z6:.1f}"
        print(msg)
        (a.out / "cell_size.txt").write_text(msg + "\n")
        (a.out / "cell_size.json").write_text(
            json.dumps({"estimate_px": None, "z6_px": d_z6})
        )
        return
    seeds, cov, cor, d_seed = seeds[keep], cov[keep], cor[keep], d_all[keep]
    d_corr = np.array([half_max_diameter_map(m) for m in cor])
    ev = event_maps(x, seeds, a.radius)
    d_event = np.array([half_max_diameter_map(m) for m in ev])
    d_small = smallest_mode(d_seed)
    rwin = max(5, round(1.5 * d_small)) if math.isfinite(d_small) else 5
    d_g2 = FWHM_PER_SIGMA * np.array([fit_gauss2d(m, rwin) for m in cov])
    d_g2ev = FWHM_PER_SIGMA * np.array([fit_gauss2d(m, rwin) for m in ev])
    d_pool = pooled_diameter(cov)
    d_pool_ev = pooled_diameter(ev)
    prof_cov = np.array([radial_profile(fix_centre(m)) for m in cov])
    prof_cor = np.array([radial_profile(fix_centre(m)) for m in cor])
    fits = np.array([fit_profile(p) for p in prof_cov]).reshape(-1, 3)
    d_gauss = FWHM_PER_SIGMA * fits[:, 1]
    ac = spatial_autocov(x, a.radius)
    ac_prof = radial_profile(ac)
    _, s_ac, _ = fit_profile(ac_prof)
    d_acf = FWHM_PER_SIGMA * s_ac / math.sqrt(2)
    estimate = d_small
    d_q75 = float(np.nanpercentile(d_seed, 75))

    refs: dict[str, np.ndarray] = {}
    if a.truth:
        tz = np.load(a.truth, allow_pickle=True)
        fp = load_footprints(a.truth, h, w)
        det = (
            tz["cat_detectable"].astype(bool)
            if "cat_detectable" in tz.files
            else slice(None)
        )
        refs["truth"] = footprint_diameters(
            fp[np.flatnonzero(det)] if not isinstance(det, slice) else fp, h, w
        )
        f0 = int(a.start * a.fps)
        tr = process_traces(tz["traces"][:, f0:].T, t, a.bin, hp_win, u)
        r = rendered_footprints(x, tr)
        refs["rendered"] = r[np.isfinite(r)]
    if a.oracle:
        det, patches, c = read_oracle(a.oracle)
        inf = minisim_in_focus(a.oracle)
        d_true = np.array([patch_diameter(v) for v in patches])
        f0 = int(a.start * a.fps)
        r = rendered_footprints(x, process_traces(c[:, f0:].T, t, a.bin, hp_win, u))
        groups = {"detectable": det} | (
            {"in-focus": det & inf} if inf is not None else {}
        )
        for name, m in groups.items():
            refs[f"truth {name}"] = d_true[m & np.isfinite(d_true)]
            refs[f"rendered {name}"] = r[m & np.isfinite(r)]
    if a.masks:
        masks = np.load(a.masks)["masks"].astype(np.float32)
        refs["masks (area d)"] = np.array(
            [2 * math.sqrt(m.sum() / math.pi) for m in masks if m.sum() > 0]
        )
        mflat = masks.reshape(len(masks), -1)
        mflat /= np.maximum(mflat.sum(1, keepdims=True), 1)
        r = rendered_footprints(x, x.reshape(t, -1) @ mflat.T)
        refs["rendered from masks"] = r[np.isfinite(r)]
    for spec in a.ref:
        name, path = spec.split("=", 1)
        refs[name] = footprint_diameters(load_footprints(Path(path), h, w), h, w)

    lines = [
        f"# {a.recording}",
        (
            f"{t} binned frames ({a.seconds:.0f} s from {a.start:.0f} s, bin {a.bin}), {h}x{w}, "
            f"{a.shared} shared components removed, "
            f"{dropped} dropped frames filled, rigid shift sd {shifts.std(0).round(2).tolist()} px, "
            f"{keep.sum()} of {len(keep)} seeds with peak z >= {a.min_z:g}"
        ),
        "",
        "half-max diameter, px: median [IQR] n",
        f"  ESTIMATE  smallest mode of seeds   {d_small:5.1f}   (z >= 6: {d_z6:4.1f}, n={int((z >= 6).sum())})",
        f"            upper quartile of seeds  {d_q75:5.1f}",
        f"            all seeds                {quart(d_seed)}  mode {mode_of(d_seed):4.1f}",
        (
            f"            smallest mode, variants  events: {smallest_mode(d_event):4.1f}"
            f"   2D fit: {smallest_mode(d_g2):4.1f}   2D fit events: {smallest_mode(d_g2ev):4.1f}"
        ),
        f"            events-only reference    {quart(d_event)}",
        f"            2D Gaussian fit          {quart(d_g2)}",
        f"            2D Gaussian, events      {quart(d_g2ev)}",
        f"            pooled map / pooled ev   {d_pool:5.1f} / {d_pool_ev:4.1f}",
        f"            Gaussian fit of profile  {quart(d_gauss)}",
        f"            correlation (saturates)  {quart(d_corr)}",
        f"            global autocov / sqrt2   {d_acf:5.1f}",
    ]
    if a.preset_px:
        lines.append(f"  scope preset                       {a.preset_px:5.1f}")
    for name, v in refs.items():
        lines.append(f"  ref {name:<30} {quart(v)}  mode {mode_of(v):4.1f}")
    text = "\n".join(lines)
    print(text)
    (a.out / "cell_size.txt").write_text(text + "\n")
    (a.out / "cell_size.json").write_text(
        json.dumps(
            {
                "recording": str(a.recording),
                "estimate_px": estimate,
                "median_px": float(np.nanmedian(d_seed)),
                "gauss_px": float(np.nanmedian(d_gauss)),
                "event_px": float(np.nanmedian(d_event)),
                "small_mode_px": d_small,
                "q75_px": d_q75,
                "fps": a.fps,
                "z6_px": d_z6,
                "n_seeds": int(keep.sum()),
                "small_mode_event_px": smallest_mode(d_event),
                "small_mode_g2_px": smallest_mode(d_g2),
                "small_mode_g2ev_px": smallest_mode(d_g2ev),
                "g2_px": float(np.nanmedian(d_g2)),
                "g2ev_px": float(np.nanmedian(d_g2ev)),
                "pool_px": d_pool,
                "pool_ev_px": d_pool_ev,
                "corr_px": float(np.nanmedian(d_corr)),
                "acf_px": d_acf,
                "preset_px": a.preset_px,
                "refs_median_px": {k: float(np.median(v)) for k, v in refs.items()},
                "seeds": seeds.tolist(),
                "d_seed": d_seed.tolist(),
                "z_all": z.tolist(),
                "d_all": d_all.tolist(),
            },
            indent=1,
        )
    )
    figure(
        a.out,
        str(a.recording),
        cn,
        seeds,
        d_seed,
        prof_cov,
        prof_cor,
        ac_prof,
        refs,
        estimate,
    )


if __name__ == "__main__":
    main()
