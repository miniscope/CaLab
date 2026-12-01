"""The extension import guard gives an actionable message when the build is missing."""

from __future__ import annotations

import importlib
import sys

import pytest


def test_missing_extension_raises_actionable_import_error(monkeypatch):
    import calab
    import calab._ext as ext

    # A None entry in sys.modules makes the import raise ImportError, which is
    # what a source checkout without `maturin develop` looks like. (The package
    # attribute must go too, or the import is satisfied from it.)
    monkeypatch.setitem(sys.modules, "calab._native", None)
    monkeypatch.delattr(calab, "_native", raising=False)
    with pytest.raises(ImportError, match="maturin develop") as excinfo:
        importlib.reload(ext)
    assert "pip install calab" in str(excinfo.value)

    monkeypatch.undo()
    importlib.reload(ext)  # restore the real module for other tests
    assert ext._solver.PySolver is not None


def test_one_extension_holds_both_crates():
    import calab._native as native
    from calab._ext import _cabana, _solver

    assert native._solver is _solver
    assert native._cabana is _cabana
    assert sys.modules["calab._native._cabana"] is _cabana
    assert _cabana.cabana_version()
    assert _solver.protocol_version()
