"""Minian Zarr loader.

A Zarr array's metadata names the codecs that decode its chunks, and zarr resolves those
names in a registry that includes codecs which run code taken from the chunk bytes (pickle).
The loader therefore decodes an array only when its dtype is numeric or boolean and every
codec is one of the lossless byte-level compressors and filters listed below. Minian writes
float and integer arrays compressed with Blosc and no filters.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np

#: numcodecs ids accepted in Zarr v2 ``filters`` and ``compressor``.
_V2_CODEC_IDS = frozenset(
    {"blosc", "zstd", "zlib", "gzip", "lz4", "bz2", "lzma", "delta", "shuffle"}
)
#: Codec names accepted in Zarr v3 ``codecs``. ``numcodecs.<id>`` is zarr's v3 name for the
#: numcodecs codec ``<id>``.
_V3_CODEC_NAMES = frozenset({"bytes", "transpose", "crc32c", "blosc", "zstd", "gzip"}) | {
    f"numcodecs.{codec_id}" for codec_id in _V2_CODEC_IDS
}
#: numpy dtype kinds accepted: float, signed integer, unsigned integer, boolean.
_NUMERIC_KINDS = "fiub"
#: numpy type strings of those kinds, as Zarr v2 writes them (``<f8``, ``|u1``, ``|b1``).
_NUMPY_NUMERIC_DTYPE = re.compile(r"[<>|=]?[fiub][0-9]+")
#: Zarr v3 ``data_type`` names of those kinds.
_V3_NUMERIC_DTYPES = frozenset(
    {"bool", "float16", "float32", "float64"}
    | {f"{sign}int{bits}" for sign in ("", "u") for bits in (8, 16, 32, 64)}
)
#: Array metadata file names: Zarr v2, Zarr v3.
_ARRAY_METADATA_FILES = (".zarray", "zarr.json")


def _refusal(where: str, problem: str) -> ValueError:
    """The error for an array the loader will not decode; `problem` names the dtype or codec."""
    return ValueError(
        f"Refusing to load {where}: {problem}. load_minian reads only numeric or boolean "
        "arrays stored with standard lossless compression "
        f"({', '.join(sorted(_V2_CODEC_IDS))})."
    )


def _is_numeric_dtype_name(value: object) -> bool:
    """Whether `value` is a Zarr v2 or v3 spelling of a numeric or boolean dtype."""
    return isinstance(value, str) and (
        _NUMPY_NUMERIC_DTYPE.fullmatch(value) is not None or value in _V3_NUMERIC_DTYPES
    )


def _require_numeric_dtype(doc: Mapping[str, Any], where: str) -> None:
    """Raise ``ValueError`` unless array metadata `doc` declares a numeric or boolean dtype.

    Checks the v2 ``dtype`` and the v3 ``data_type`` field, whichever are present; structured
    dtypes (a list) and extension types (a dict) are refused.
    """
    declared = [doc[field] for field in ("dtype", "data_type") if field in doc]
    if not declared:
        raise _refusal(where, "the array metadata declares no dtype")
    for dtype in declared:
        if not _is_numeric_dtype_name(dtype):
            raise _refusal(where, f"dtype {dtype!r} is not numeric or boolean")


def _require_codec(entry: object, name_field: str, accepted: frozenset[str], where: str) -> None:
    """Raise ``ValueError`` unless codec `entry` is a dict naming an accepted codec.

    `name_field` is ``"id"`` for a v2 entry, whose parameters sit beside the id, and
    ``"name"`` for a v3 entry, whose parameters sit under ``configuration``. A dtype among
    the parameters (the delta filter's) must be numeric too, and a v3 configuration may not
    carry an ``id``, which would name a second codec.
    """
    name = entry.get(name_field) if isinstance(entry, dict) else None
    if not isinstance(entry, dict) or not isinstance(name, str) or name not in accepted:
        shown = repr(name) if isinstance(name, str) else repr(entry)[:80]
        raise _refusal(where, f"codec {shown} is not an accepted compressor or filter")
    params = entry if name_field == "id" else entry.get("configuration", {})
    if not isinstance(params, dict) or (name_field == "name" and "id" in params):
        raise _refusal(where, f"codec {name!r} has an unexpected configuration")
    for field in ("dtype", "astype"):
        if params.get(field) is not None and not _is_numeric_dtype_name(params[field]):
            raise _refusal(where, f"codec {name!r} uses the non-numeric dtype {params[field]!r}")


def _require_data_only_codecs(doc: Mapping[str, Any], where: str) -> None:
    """Raise ``ValueError`` unless every codec named in array metadata `doc` is accepted.

    `doc` is in Zarr v2 shape (``filters``, ``compressor``) or v3 shape (``codecs``, whose
    entries are a dict or a bare name); the entries of both shapes are checked when both are
    present. Unknown codecs are refused, so pickle, json2, msgpack2 and the vlen-* object
    codecs never reach zarr's decoder.
    """
    for entry in [*(doc.get("filters") or []), doc.get("compressor")]:
        if entry is not None:
            _require_codec(entry, "id", _V2_CODEC_IDS, where)
    for entry in doc.get("codecs") or []:
        v3_entry = {"name": entry} if isinstance(entry, str) else entry
        _require_codec(v3_entry, "name", _V3_CODEC_NAMES, where)


def _check_array_files(array_dir: Path, where: str) -> None:
    """Check the array metadata files in `array_dir` as plain JSON, before zarr parses them.

    zarr 2 unpickles the ``fill_value`` of an array with object fields while it loads
    ``.zarray``, so checking the opened array alone would come too late. A missing file is
    skipped, as is a ``zarr.json`` that describes a group.
    """
    for name in _ARRAY_METADATA_FILES:
        file = array_dir / name
        if not file.is_file():
            continue
        doc = json.loads(file.read_text(encoding="utf-8"))
        if not isinstance(doc, dict):
            raise _refusal(where, f"{name} is not a JSON object")
        if name == "zarr.json" and doc.get("node_type") == "group":
            continue
        _require_numeric_dtype(doc, where)
        _require_data_only_codecs(doc, where)


def _opened_codec_doc(array: Any) -> dict[str, Any]:
    """The codecs zarr resolved for an opened array, in the shape `_require_data_only_codecs` reads.

    zarr 3 keeps the resolved metadata on ``array.metadata`` (with ``codecs`` for a v3 array,
    ``filters`` and ``compressor`` for a v2 array); a zarr 2 array carries ``filters`` and
    ``compressor`` itself.
    """
    meta = getattr(array, "metadata", array)
    if hasattr(meta, "codecs"):
        return {"codecs": [codec.to_dict() for codec in meta.codecs]}
    return {
        "filters": [codec.get_config() for codec in meta.filters or ()],
        "compressor": None if meta.compressor is None else meta.compressor.get_config(),
    }


def _check_opened_array(array: Any, where: str) -> None:
    """Raise ``ValueError`` unless zarr will decode `array` as numeric data with accepted codecs.

    This reads the metadata zarr resolved, so it holds whichever file that came from (zarr 3
    prefers a group's consolidated metadata over the array's own file). Call it before
    reading any element of `array`.
    """
    dtype = np.dtype(array.dtype)
    if dtype.kind not in _NUMERIC_KINDS:
        raise _refusal(where, f"dtype {dtype.str!r} is not numeric or boolean")
    _require_data_only_codecs(_opened_codec_doc(array), where)


def _normalize_key(trace_key: str) -> str:
    """`trace_key` as the ``/``-joined path zarr resolves it to inside the store."""
    segments = [segment for segment in trace_key.replace("\\", "/").split("/") if segment]
    if not segments or any(segment in (".", "..") for segment in segments):
        raise ValueError(f"Invalid trace key: {trace_key!r}")
    return "/".join(segments)


def _open_local_group(zarr: Any, root: Path) -> Any:
    """Open the directory `root` read-only as a group on a plain directory store.

    Naming the store type keeps zarr from choosing one from the folder's name, so the files
    zarr reads are the files under `root`. A root that holds an array is an error here, before
    zarr parses that array's metadata.
    """
    if hasattr(zarr.storage, "LocalStore"):
        store = zarr.storage.LocalStore(root, read_only=True)
    else:
        store = zarr.storage.DirectoryStore(str(root))
    return zarr.open_group(store=store, mode="r")


def load_minian(
    path: str,
    trace_key: str = "C",
    fs: float | None = None,
) -> tuple[np.ndarray, dict]:
    """Load traces from a Minian Zarr output directory.

    Raises ``ValueError``, without decoding any chunk, unless the traces array has a numeric
    or boolean dtype and uses only the codecs in ``_V2_CODEC_IDS`` / ``_V3_CODEC_NAMES``.
    """
    try:
        import zarr
    except ImportError:
        raise ImportError(
            "zarr is required to load Minian files. Install it with: pip install calab[loaders]"
        ) from None

    root = Path(path)
    if not root.exists():
        raise FileNotFoundError(f"Minian Zarr directory not found: {path}")
    if not root.is_dir():
        raise NotADirectoryError(f"Minian Zarr path is not a directory: {path}")

    key = _normalize_key(trace_key)
    where = f"'{key}' from {path}"
    _check_array_files(root / key, where)

    group = _open_local_group(zarr, root)
    if key not in group:
        raise KeyError(
            f"Trace key '{trace_key}' not found in {path}. Available keys: {list(group.keys())}"
        )
    array = group[key]
    if not isinstance(array, zarr.Array):
        raise ValueError(f"Refusing to load {where}: it is a group, not an array.")
    _check_opened_array(array, where)

    traces = np.asarray(array, dtype=np.float64)

    if traces.ndim == 1:
        traces = traces.reshape(1, -1)

    metadata = {
        "source": "minian",
        "sampling_rate_hz": fs,
        "num_cells": int(traces.shape[0]),
        "num_timepoints": int(traces.shape[1]),
    }

    return traces, metadata
