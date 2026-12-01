"""Import guard for the compiled Rust extension (``calab._native``).

``calab._native`` holds two submodules, one per Rust crate: ``_solver`` (the
deconvolution solver) and ``_cabana`` (the CaBaNA analysis core). This module
gives an actionable error instead of a bare ``ImportError`` when the extension
is missing (e.g. a source checkout that was never built).
"""

from __future__ import annotations

import importlib
from typing import Any

try:
    # import_module keeps the extension typed as Any for mypy.
    _native: Any = importlib.import_module("calab._native")
except ImportError as exc:  # pragma: no cover - exercised only without the build
    raise ImportError(
        "calab's compiled extension module 'calab._native' could not be imported "
        f"({exc}). Install a prebuilt wheel with `pip install calab`, or, from a "
        "source checkout, build it with `pip install maturin && cd python && "
        "maturin develop --release` (requires a Rust toolchain: https://rustup.rs)."
    ) from exc

_solver: Any = _native._solver
_cabana: Any = _native._cabana

__all__ = ["_cabana", "_solver"]
