"""The cala export, CaDecon activity and behaviour readers, on files the TypeScript writers wrote
(tests/fixtures/ts, made by `buildCalaExport` and `writeCadeconActivity` in packages/io)."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import numpy as np
import pytest

from calab.io import FormatError, load_cadecon_result, load_cala_export

from .project_fixture import write_cala_export

TS = Path(__file__).parent / "fixtures" / "ts"


def test_cala_export_written_by_the_ts_writer():
    ex = load_cala_export(TS / "cala-export.npz")
    assert ex.n_cells == 2 and ex.n_frames == 10
    assert ex.cell_ids.tolist() == [3, 7]
    assert ex.fps == 20.0
    np.testing.assert_allclose(ex.frame_times_s, np.arange(10) / 20)
    assert ex.frame_time_source == "rate"
    assert ex.um_per_pixel == 2.5 and ex.um_per_pixel_source == "assumed:miniscope-v4"
    assert ex.trace_kinds == ["traces", "traces_signed"]
    tr = ex.traces()
    assert tr.shape == (2, 10) and tr.dtype == np.float32
    # cell c at frame f is c + f / 1000, stored frame-major (Fortran order) by the writer
    np.testing.assert_allclose(tr[1, 5], 1.005, rtol=1e-6)
    np.testing.assert_allclose(tr[0], np.arange(10) / 1000, rtol=1e-6, atol=1e-7)
    assert ex.centroids_yx.shape == (2, 2)
    with pytest.raises(KeyError):
        ex.traces("traces_live")


def test_cala_export_keep_mask(tmp_path):
    assert load_cala_export(TS / "cala-export.npz").keep_mask is None
    keep = np.zeros((8, 8), dtype=np.uint8)
    keep[1:, 1:] = 1
    write_cala_export(tmp_path / "k.npz", np.zeros((1, 4)), 20.0, keep_mask=keep)
    ex = load_cala_export(tmp_path / "k.npz")
    assert ex.keep_mask is not None and ex.keep_mask.shape == (8, 8)
    assert int(ex.keep_mask.sum()) == 49
    write_cala_export(tmp_path / "bad.npz", np.zeros((1, 4)), 20.0, keep_mask=keep[1:])
    with pytest.raises(FormatError, match="keep_mask"):
        load_cala_export(tmp_path / "bad.npz")


def test_cadecon_activity_written_by_the_ts_writer():
    r = load_cadecon_result(TS / "cadecon-activity.npz")
    assert r.activity.shape == (2, 10)
    assert r.activity[0, 1] == 2 and r.activity[1, 2] == 1
    assert r.cell_ids.tolist() == [3, 7]
    assert r.sampling_rate_hz == 20.0
    assert r.skipped_reason == [None, "nan-gap"]
    assert np.isnan(r.pve[1]) and r.alpha.tolist() == [1.0, 2.0]
    assert r.meta["source"]["run"] == "r"


def test_other_versions_and_formats_are_refused(tmp_path):
    def with_meta(src: Path, dst: Path, **changes):
        zin = zipfile.ZipFile(src)
        with zipfile.ZipFile(dst, "w") as zout:
            for name in zin.namelist():
                data = zin.read(name)
                if name == "meta_json.npy":
                    meta = json.loads(bytes(np.load(io.BytesIO(data))).decode())
                    meta.update(changes)
                    buf = io.BytesIO()
                    np.save(buf, np.frombuffer(json.dumps(meta).encode(), dtype=np.uint8))
                    data = buf.getvalue()
                zout.writestr(name, data)
        return dst

    old = with_meta(TS / "cala-export.npz", tmp_path / "old.npz", format_version=9)
    with pytest.raises(FormatError, match="version 9"):
        load_cala_export(old)
    other = with_meta(TS / "cadecon-activity.npz", tmp_path / "other.npz", format="x")
    with pytest.raises(FormatError, match="another format"):
        load_cadecon_result(other)
    (tmp_path / "junk.npz").write_bytes(b"nope")
    with pytest.raises(FormatError, match="not an .npz"):
        load_cala_export(tmp_path / "junk.npz")
    with pytest.raises(FormatError):
        load_cala_export(TS / "cadecon-activity.npz")
