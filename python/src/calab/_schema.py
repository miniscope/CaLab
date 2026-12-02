"""A small JSON Schema checker for the CaLab project files.

It implements the subset the schemas in ``calab/schema/`` use (``type``,
``enum``, ``const``, ``required``, ``properties``, ``items``, ``anyOf``,
``$ref`` into ``$defs``, ``minimum``). Those schemas are copies of
``packages/project/src/schema``; a test fails when they drift. Unknown
keywords are ignored, and objects are open: a key a schema does not list
passes, as in the TypeScript reader.
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Any

SCHEMA_DIR = Path(__file__).parent / "schema"

_TYPES: dict[str, Any] = {
    "object": lambda v: isinstance(v, dict),
    "array": lambda v: isinstance(v, list),
    "string": lambda v: isinstance(v, str),
    "boolean": lambda v: isinstance(v, bool),
    "null": lambda v: v is None,
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
}


@cache
def load_schema(name: str) -> dict[str, Any]:
    """The schema ``calab-<kind>.schema.json`` by file stem (e.g. ``calab-run``)."""
    schema: dict[str, Any] = json.loads((SCHEMA_DIR / f"{name}.schema.json").read_text())
    return schema


def _errors(value: Any, schema: dict[str, Any], root: dict[str, Any], path: str) -> list[str]:
    if "$ref" in schema:
        target: Any = root
        for part in schema["$ref"].removeprefix("#/").split("/"):
            target = target[part]
        return _errors(value, target, root, path)
    if "anyOf" in schema:
        branches = [_errors(value, s, root, path) for s in schema["anyOf"]]
        return [] if any(not b for b in branches) else min(branches, key=len)
    out: list[str] = []
    here = path or "(root)"
    if "const" in schema and value != schema["const"]:
        return [f"{here}: must be {schema['const']!r}"]
    if "enum" in schema and value not in schema["enum"]:
        return [f"{here}: must be one of {schema['enum']}"]
    types = schema.get("type")
    if types is not None:
        names = [types] if isinstance(types, str) else types
        if not any(_TYPES[t](value) for t in names):
            return [f"{here}: must be {' or '.join(names)}"]
    if "minimum" in schema and isinstance(value, (int, float)) and value < schema["minimum"]:
        out.append(f"{here}: must be at least {schema['minimum']}")
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                out.append(f"{here}: missing {key!r}")
        for key, sub in schema.get("properties", {}).items():
            if key in value:
                out += _errors(value[key], sub, root, f"{path}.{key}" if path else key)
    elif isinstance(value, list) and isinstance(schema.get("items"), dict):
        for i, item in enumerate(value):
            out += _errors(item, schema["items"], root, f"{path}[{i}]")
    return out


def schema_errors(doc: Any, name: str) -> list[str]:
    """What is wrong with ``doc`` against schema ``name``, one line each; empty when valid."""
    schema = load_schema(name)
    return _errors(doc, schema, schema, "")
