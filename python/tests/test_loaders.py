"""Tests for format loaders (CaImAn HDF5, Minian Zarr).

Tests create small fixtures in-test and verify round-trip loading.
Marked with skipif when optional dependencies are missing.
"""

from __future__ import annotations

import base64
import json
import pickle
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np
import numpy.testing as npt
import pytest

# Check for optional dependencies
h5py = pytest.importorskip("h5py", reason="h5py not installed")
zarr = pytest.importorskip("zarr", reason="zarr not installed")

from calab import load_caiman, load_minian  # noqa: E402 — imports run after importorskip gates

_ZARR_MAJOR = int(zarr.__version__.split(".")[0])

# ---------------------------------------------------------------------------
# CaImAn HDF5 tests
# ---------------------------------------------------------------------------


def _create_caiman_hdf5(path: Path, traces: np.ndarray, fs: float) -> str:
    """Create a mock CaImAn HDF5 file."""
    filepath = str(path / "caiman_results.hdf5")
    with h5py.File(filepath, "w") as f:
        f.create_dataset("estimates/C", data=traces)
        f.create_dataset("params/data/fr", data=fs)
    return filepath


def test_caiman_load_basic(tmp_path: Path) -> None:
    """Load standard CaImAn file with traces and sampling rate."""
    rng = np.random.default_rng(42)
    traces_gt = rng.standard_normal((5, 200))
    filepath = _create_caiman_hdf5(tmp_path, traces_gt, 30.0)

    traces, meta = load_caiman(filepath)

    npt.assert_allclose(traces, traces_gt)
    assert meta["source"] == "caiman"
    assert meta["sampling_rate_hz"] == 30.0
    assert meta["num_cells"] == 5
    assert meta["num_timepoints"] == 200


def test_caiman_load_custom_keys(tmp_path: Path) -> None:
    """Load with non-default HDF5 keys."""
    rng = np.random.default_rng(0)
    traces_gt = rng.standard_normal((3, 100))
    filepath = str(tmp_path / "custom.hdf5")
    with h5py.File(filepath, "w") as f:
        f.create_dataset("my/traces", data=traces_gt)
        f.create_dataset("my/fs", data=50.0)

    traces, meta = load_caiman(filepath, trace_key="my/traces", fs_key="my/fs")

    npt.assert_allclose(traces, traces_gt)
    assert meta["sampling_rate_hz"] == 50.0


def test_caiman_load_fs_override(tmp_path: Path) -> None:
    """Override sampling rate ignores fs_key."""
    traces_gt = np.zeros((2, 50))
    filepath = _create_caiman_hdf5(tmp_path, traces_gt, 30.0)

    traces, meta = load_caiman(filepath, fs=100.0)

    assert meta["sampling_rate_hz"] == 100.0


def test_caiman_load_1d(tmp_path: Path) -> None:
    """1D traces are reshaped to (1, n)."""
    trace_1d = np.zeros(100)
    filepath = str(tmp_path / "1d.hdf5")
    with h5py.File(filepath, "w") as f:
        f.create_dataset("estimates/C", data=trace_1d)

    traces, meta = load_caiman(filepath)

    assert traces.shape == (1, 100)
    assert meta["num_cells"] == 1


def test_caiman_missing_file(tmp_path: Path) -> None:
    """Missing file raises FileNotFoundError."""
    with pytest.raises(FileNotFoundError):
        load_caiman(str(tmp_path / "nonexistent.hdf5"))


def test_caiman_missing_key(tmp_path: Path) -> None:
    """Missing trace key raises KeyError."""
    filepath = str(tmp_path / "empty.hdf5")
    with h5py.File(filepath, "w") as f:
        f.create_dataset("other/data", data=np.zeros(10))

    with pytest.raises(KeyError, match="estimates/C"):
        load_caiman(filepath)


# ---------------------------------------------------------------------------
# Minian Zarr tests
# ---------------------------------------------------------------------------


def _create_array(group: Any, name: str, data: np.ndarray) -> None:
    """Write `data` as array `name` with the installed zarr's default format and compressor."""
    if _ZARR_MAJOR >= 3:
        group.create_array(name, shape=data.shape, dtype=data.dtype)[...] = data
    else:
        group.create_dataset(name, data=data)


def _create_minian_zarr(path: Path, traces: np.ndarray) -> str:
    """Create a mock Minian Zarr directory."""
    dirpath = str(path / "minian_output")
    store = zarr.open(dirpath, mode="w")
    _create_array(store, "C", traces)
    return dirpath


def test_minian_load_basic(tmp_path: Path) -> None:
    """Load standard Minian file."""
    rng = np.random.default_rng(42)
    traces_gt = rng.standard_normal((4, 150))
    dirpath = _create_minian_zarr(tmp_path, traces_gt)

    traces, meta = load_minian(dirpath, fs=30.0)

    npt.assert_allclose(traces, traces_gt)
    assert meta["source"] == "minian"
    assert meta["sampling_rate_hz"] == 30.0
    assert meta["num_cells"] == 4
    assert meta["num_timepoints"] == 150


def test_minian_load_custom_key(tmp_path: Path) -> None:
    """Load with non-default Zarr key."""
    rng = np.random.default_rng(0)
    traces_gt = rng.standard_normal((2, 80))
    dirpath = str(tmp_path / "custom_minian")
    store = zarr.open(dirpath, mode="w")
    _create_array(store, "traces", traces_gt)

    traces, meta = load_minian(dirpath, trace_key="traces", fs=25.0)

    npt.assert_allclose(traces, traces_gt)
    assert meta["sampling_rate_hz"] == 25.0


def test_minian_load_no_fs(tmp_path: Path) -> None:
    """Loading without fs results in None in metadata."""
    traces_gt = np.zeros((2, 50))
    dirpath = _create_minian_zarr(tmp_path, traces_gt)

    traces, meta = load_minian(dirpath)

    assert meta["sampling_rate_hz"] is None


def test_minian_missing_dir(tmp_path: Path) -> None:
    """Missing directory raises FileNotFoundError."""
    with pytest.raises(FileNotFoundError):
        load_minian(str(tmp_path / "nonexistent"))


def test_minian_missing_key(tmp_path: Path) -> None:
    """Missing trace key raises KeyError."""
    dirpath = str(tmp_path / "empty_minian")
    store = zarr.open(dirpath, mode="w")
    _create_array(store, "other", np.zeros(10))

    with pytest.raises(KeyError, match="C"):
        load_minian(dirpath)


# ---------------------------------------------------------------------------
# Minian Zarr: dtype and codec checks, on stores written by hand
# ---------------------------------------------------------------------------

_PICKLE = {"id": "pickle", "protocol": 4}
_VLEN_UTF8 = {"id": "vlen-utf8"}


class _CreatesFileWhenUnpickled:
    """Unpickling an instance creates the empty file `marker` and does nothing else."""

    def __init__(self, marker: Path) -> None:
        self.marker = marker

    def __reduce__(self) -> tuple[Any, tuple[Path]]:
        return (Path.touch, (self.marker,))


def _pickle_creating(marker: Path) -> bytes:
    """Pickle bytes whose loading creates `marker`."""
    return pickle.dumps(_CreatesFileWhenUnpickled(marker), protocol=4)


def _zarray(**overrides: Any) -> dict[str, Any]:
    """`.zarray` of a one-element, one-chunk, uncompressed float64 array, with `overrides`."""
    return {
        "zarr_format": 2,
        "shape": [1],
        "chunks": [1],
        "dtype": "<f8",
        "compressor": None,
        "fill_value": 0.0,
        "filters": None,
        "order": "C",
    } | overrides


def _write_zarr_v2(dirpath: Path, zarray: dict[str, Any], chunks: dict[str, bytes]) -> str:
    """Write a Zarr v2 group holding one array ``C`` with metadata `zarray` and chunk files `chunks`."""
    array_dir = dirpath / "C"
    array_dir.mkdir(parents=True)
    (dirpath / ".zgroup").write_text(json.dumps({"zarr_format": 2}))
    (array_dir / ".zarray").write_text(json.dumps(zarray))
    for name, data in chunks.items():
        (array_dir / name).write_bytes(data)
    return str(dirpath)


def _write_zarr_v3(dirpath: Path, data_type: Any, codecs: list[Any]) -> str:
    """Write a Zarr v3 group holding one chunkless one-element array ``C``."""
    array_dir = dirpath / "C"
    array_dir.mkdir(parents=True)
    group = {"zarr_format": 3, "node_type": "group", "attributes": {}}
    array = {
        "zarr_format": 3,
        "node_type": "array",
        "shape": [1],
        "data_type": data_type,
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [1]}},
        "chunk_key_encoding": {"name": "default", "configuration": {"separator": "/"}},
        "fill_value": 0.0,
        "codecs": codecs,
        "attributes": {},
    }
    (dirpath / "zarr.json").write_text(json.dumps(group))
    (array_dir / "zarr.json").write_text(json.dumps(array))
    return str(dirpath)


@pytest.fixture
def unsafe_pickle_decoding(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Opt in to the pickle decoding that numcodecs and zarr releases with a switch keep off.

    With the switches on, a store that gets past the loader's own check runs its payload, so
    the tests that use this fixture fail on the loader and not on the libraries' defaults.
    """
    import numcodecs.pickles

    monkeypatch.setattr(numcodecs.pickles, "ALLOW_UNSAFE_PICKLE_DECODE", True, raising=False)
    if _ZARR_MAJOR >= 3:
        with zarr.config.set({"array.allow_unsafe_pickle_decode": True}):
            yield
    else:
        yield


def test_minian_load_blosc_v2_store(tmp_path: Path) -> None:
    """Loads what Minian writes: Zarr v2, float32, Blosc (lz4, shuffle), NaN fill value."""
    import numcodecs

    rng = np.random.default_rng(7)
    traces_gt = rng.standard_normal((4, 150)).astype("<f4")
    blosc = numcodecs.Blosc(cname="lz4", clevel=5, shuffle=numcodecs.Blosc.SHUFFLE)
    zarray = _zarray(
        shape=[4, 150],
        chunks=[4, 150],
        dtype="<f4",
        fill_value="NaN",
        compressor=blosc.get_config(),
    )
    dirpath = _write_zarr_v2(tmp_path / "minian", zarray, {"0.0": bytes(blosc.encode(traces_gt))})

    traces, meta = load_minian(dirpath)

    assert traces.dtype == np.float64
    npt.assert_allclose(traces, traces_gt)
    assert meta["num_cells"] == 4
    assert meta["num_timepoints"] == 150


@pytest.mark.parametrize(
    ("overrides", "named"),
    [
        pytest.param({"filters": [_PICKLE]}, "pickle", id="numeric-pickle-filter"),
        pytest.param({"compressor": _PICKLE}, "pickle", id="numeric-pickle-compressor"),
        pytest.param(
            {"dtype": "|O", "filters": [_PICKLE], "fill_value": None},
            "dtype",
            id="object-pickle-filter",
        ),
        pytest.param(
            {"dtype": "|O", "filters": [_VLEN_UTF8, _PICKLE], "fill_value": None},
            "dtype",
            id="object-pickle-after-vlen",
        ),
    ],
)
def test_minian_refuses_pickle_codec_without_unpickling(
    tmp_path: Path, unsafe_pickle_decoding: None, overrides: dict[str, Any], named: str
) -> None:
    """A pickle filter or compressor is refused before the chunk that holds the pickle is decoded."""
    marker = tmp_path / "unpickled"
    chunks = {"0": _pickle_creating(marker)}
    dirpath = _write_zarr_v2(tmp_path / "hostile", _zarray(**overrides), chunks)

    with pytest.raises(ValueError, match=f"Refusing to load .*{named}"):
        load_minian(dirpath)

    assert not marker.exists()


def test_minian_refuses_pickled_fill_value_without_unpickling(
    tmp_path: Path, unsafe_pickle_decoding: None
) -> None:
    """zarr 2 unpickles such a fill value while it opens the array; the loader refuses before that."""
    marker = tmp_path / "unpickled"
    fill_value = base64.standard_b64encode(_pickle_creating(marker)).decode()
    zarray = _zarray(dtype=[["a", "|O"]], filters=[_PICKLE], fill_value=fill_value)
    dirpath = _write_zarr_v2(tmp_path / "hostile", zarray, {})

    with pytest.raises(ValueError, match="Refusing to load .*dtype"):
        load_minian(dirpath)

    assert not marker.exists()


def test_minian_refuses_array_at_root_without_unpickling(
    tmp_path: Path, unsafe_pickle_decoding: None
) -> None:
    """A folder that is itself an array is not opened as one."""
    marker = tmp_path / "unpickled"
    fill_value = base64.standard_b64encode(_pickle_creating(marker)).decode()
    zarray = _zarray(dtype=[["a", "|O"]], filters=[_PICKLE], fill_value=fill_value)
    root = tmp_path / "hostile"
    root.mkdir()
    (root / ".zarray").write_text(json.dumps(zarray))

    with pytest.raises((ValueError, FileNotFoundError)):
        load_minian(str(root))

    assert not marker.exists()


@pytest.mark.skipif(
    _ZARR_MAJOR < 3, reason="zarr 2 opens a group without its consolidated metadata"
)
def test_minian_refuses_pickle_in_consolidated_metadata(
    tmp_path: Path, unsafe_pickle_decoding: None
) -> None:
    """zarr 3 takes the array's metadata from `.zmetadata`, so a clean `C/.zarray` is not enough."""
    marker = tmp_path / "unpickled"
    dirpath = _write_zarr_v2(tmp_path / "hostile", _zarray(), {"0": _pickle_creating(marker)})
    hostile = _zarray(dtype="|O", filters=[_VLEN_UTF8, _PICKLE], fill_value=None)
    consolidated = {
        "zarr_consolidated_format": 1,
        "metadata": {".zgroup": {"zarr_format": 2}, "C/.zarray": hostile},
    }
    (Path(dirpath) / ".zmetadata").write_text(json.dumps(consolidated))

    with pytest.raises(ValueError, match="Refusing to load"):
        load_minian(dirpath)

    assert not marker.exists()


@pytest.mark.parametrize(
    "dtype",
    ["|O", "<U8", "|S4", "<M8[ns]", "<c16", [["a", "<f8"]]],
    ids=["object", "unicode", "bytes", "datetime", "complex", "structured"],
)
def test_minian_refuses_non_numeric_dtype(tmp_path: Path, dtype: Any) -> None:
    """Object, string, datetime, complex and structured arrays are refused by dtype."""
    zarray = _zarray(dtype=dtype, fill_value=None)
    dirpath = _write_zarr_v2(tmp_path / "store", zarray, {})

    with pytest.raises(ValueError, match="Refusing to load .*dtype"):
        load_minian(dirpath)


@pytest.mark.parametrize("codec_id", ["no-such-codec", "json2", "msgpack2", "vlen-bytes"])
@pytest.mark.parametrize("field", ["filters", "compressor"])
def test_minian_refuses_codec_outside_allow_list(tmp_path: Path, field: str, codec_id: str) -> None:
    """A filter or compressor that is unknown, or known and not byte-level, is refused by name."""
    codec = {"id": codec_id}
    zarray = _zarray(**{field: [codec] if field == "filters" else codec})
    dirpath = _write_zarr_v2(tmp_path / "store", zarray, {})

    with pytest.raises(ValueError, match=f"Refusing to load .*{codec_id}"):
        load_minian(dirpath)


@pytest.mark.parametrize(
    ("data_type", "codecs", "named"),
    [
        pytest.param("float64", ["bytes", {"name": "numcodecs.pickle"}], "pickle", id="codec"),
        pytest.param("float64", [{"name": "vlen-utf8"}], "vlen-utf8", id="object-codec"),
        pytest.param(
            "float64",
            [{"name": "numcodecs.zlib", "configuration": {"id": "pickle"}}],
            "numcodecs.zlib",
            id="configuration-id",
        ),
        pytest.param("string", [{"name": "vlen-utf8"}], "dtype", id="data-type"),
    ],
)
def test_minian_refuses_zarr_v3_metadata(
    tmp_path: Path, data_type: str, codecs: list[Any], named: str
) -> None:
    """The same rules hold for Zarr v3 metadata (`zarr.json`: `data_type`, `codecs`)."""
    dirpath = _write_zarr_v3(tmp_path / "store", data_type, codecs)

    with pytest.raises(ValueError, match=f"Refusing to load .*{named}"):
        load_minian(dirpath)


def test_minian_refuses_non_directory(tmp_path: Path) -> None:
    """A file path is refused: the loader reads a directory store only."""
    file = tmp_path / "minian.zip"
    file.write_bytes(b"")

    with pytest.raises(NotADirectoryError):
        load_minian(str(file))
