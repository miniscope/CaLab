"""Reading and writing the CaLab project files (``packages/project`` is the reference).

A project is one animal: ``calab-project/`` below its data folder holds
``calab-project.json`` (intent), one folder per run under ``runs/`` with its
``calab-run.json``, and ``calab-index.json`` (a cache). Every file carries
``format`` and an integer ``version`` and is read only at version 2; a file of
any other version is refused, never migrated.

Pure ``json`` and the standard library. Results are found from the run files
(the index is a rebuildable cache, so it is never trusted over them); which
result is current follows ``packages/project/src/run-index.ts``.
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ._schema import schema_errors

PROJECT_DIR = "calab-project"
PROJECT_FILE = "calab-project.json"
RUN_FILE = "calab-run.json"
INDEX_FILE = "calab-index.json"
RUNS_DIR = "runs"

#: The version of every project file this build reads and writes.
FILE_VERSION = 2
FORMATS = {"project": "calab-project", "run": "calab-run", "index": "calab-index"}


class ProjectFileError(ValueError):
    """A CaLab file that is missing, not JSON, of another version or invalid."""


def _read_json(path: Path, kind: str) -> dict[str, Any]:
    fmt = FORMATS[kind]
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ProjectFileError(f"{path}: no such {fmt} file") from None
    except (OSError, ValueError) as e:
        raise ProjectFileError(f"{path}: not readable JSON ({e})") from None
    if not isinstance(doc, dict) or doc.get("format") != fmt:
        raise ProjectFileError(f"{path}: not a {fmt} file")
    if doc.get("version") != FILE_VERSION:
        raise ProjectFileError(
            f"{path}: {fmt} version {doc.get('version')!r}; this build reads version "
            f"{FILE_VERSION} only (made by an older or newer CaLab; it is never migrated)"
        )
    errors = schema_errors(doc, fmt)
    if errors:
        raise ProjectFileError(f"{path}: {'; '.join(errors[:5])}")
    return doc


def read_project_file(path: str | os.PathLike[str]) -> dict[str, Any]:
    """``calab-project.json`` at ``path``, checked against its schema."""
    return _read_json(Path(path), "project")


def read_run_file(path: str | os.PathLike[str]) -> dict[str, Any]:
    """``calab-run.json`` at ``path``, checked against its schema."""
    return _read_json(Path(path), "run")


def read_index_file(path: str | os.PathLike[str]) -> dict[str, Any]:
    """``calab-index.json`` at ``path``, checked against its schema (a cache: see :meth:`Project.results`)."""
    return _read_json(Path(path), "index")


def write_run_file(path: str | os.PathLike[str], run: dict[str, Any]) -> None:
    """Write ``run`` as ``calab-run.json`` at ``path`` (atomically), refusing an invalid run file."""
    errors = schema_errors(run, FORMATS["run"])
    if run.get("version") != FILE_VERSION:
        errors.append(f"version must be {FILE_VERSION}")
    if errors:
        raise ProjectFileError(f"refusing to write an invalid run file: {'; '.join(errors[:5])}")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".calab-run-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(run, f, indent=2)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def now_iso() -> str:
    """The current UTC time as the files write it (``2026-12-01T09:00:00.000Z``)."""
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


@dataclass(frozen=True)
class Target:
    """What a result covers: a stream, a session, several sessions or the whole project."""

    scope: str
    stream: str | None = None
    sessions: tuple[str, ...] = ()

    @staticmethod
    def of_stream(ref: str) -> Target:
        """The target of the stream with ref ``<session id>/<stream id>``."""
        return Target("stream", ref, ())

    @staticmethod
    def of_session(session: str) -> Target:
        """The target of one session's result."""
        return Target("session", None, (session,))


@dataclass(frozen=True)
class Result:
    """A written result of a run, with its artifact path made absolute."""

    run: str
    app: str
    target: Target
    artifact: str
    path: Path
    id_space: str | None
    cells: int | None
    created: str


def _iso_ms(s: str | None) -> float:
    if not s:
        return 0.0
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


class Project:
    """One opened project folder.

    ``Project.open`` takes the data folder (the one holding ``calab-project/``) or
    the project folder itself.
    """

    def __init__(self, folder: Path, data: dict[str, Any]) -> None:
        #: The project folder (``<data folder>/calab-project``).
        self.folder = folder
        #: ``calab-project.json`` as read.
        self.data = data

    @staticmethod
    def open(path: str | os.PathLike[str]) -> Project:
        """Open the project at ``path``; raises :class:`ProjectFileError` when there is none."""
        p = Path(path)
        folder = p / PROJECT_DIR if (p / PROJECT_DIR / PROJECT_FILE).exists() else p
        return Project(folder, read_project_file(folder / PROJECT_FILE))

    @property
    def name(self) -> str:
        """The project's name."""
        return str(self.data["project"]["name"])

    @property
    def session_ids(self) -> list[str]:
        """The ids of the sessions (the recording folder below the data root, ``.`` for the root)."""
        return [s["id"] for s in self.data["sessions"]]

    def session(self, session_id: str) -> dict[str, Any]:
        """The session ``session_id`` of the project file."""
        for s in self.data["sessions"]:
            if s["id"] == session_id:
                return dict(s)
        raise KeyError(f"no session {session_id!r}; the project has {self.session_ids}")

    def stream_refs(self, session_id: str, role: str | None = None) -> list[str]:
        """Refs (``<session id>/<stream id>``) of the session's streams, optionally of one ``role``."""
        s = self.session(session_id)
        return [f"{session_id}/{x['id']}" for x in s["streams"] if role is None or x["role"] == role]

    def _refs_of(self, ref: str) -> set[str]:
        """``ref`` and the refs its stream had before a rename."""
        refs = {ref}
        for s in self.data["sessions"]:
            for x in s["streams"]:
                own = f"{s['id']}/{x['id']}"
                if own == ref:
                    refs |= {f"{s['id']}/{p}" for p in x["previous_ids"]}
        return refs

    def run_files(self) -> list[tuple[str, dict[str, Any]]]:
        """Every readable run file as ``(run folder name, run)``, oldest first.

        A run file that cannot be read is skipped here; :meth:`unreadable_runs` names it.
        """
        found = []
        for f in sorted((self.folder / RUNS_DIR).glob(f"*/{RUN_FILE}")):
            try:
                found.append((f.parent.name, read_run_file(f)))
            except ProjectFileError:
                continue
        found.sort(key=lambda r: (_iso_ms(r[1]["run"]["created"]), r[1]["run"]["id"]))
        return found

    def unreadable_runs(self) -> list[str]:
        """Run files that are not readable (older or newer version, invalid), with the reason."""
        bad = []
        for f in sorted((self.folder / RUNS_DIR).glob(f"*/{RUN_FILE}")):
            try:
                read_run_file(f)
            except ProjectFileError as e:
                bad.append(str(e))
        return bad

    def results(self, app: str | None = None) -> list[Result]:
        """Every written result, from the run files, of ``app`` or of all apps."""
        out = []
        for folder, run in self.run_files():
            if app is not None and run["run"]["app"] != app:
                continue
            for r in run["results"]:
                if r["status"] != "written" or r["path"] is None:
                    continue
                out.append(
                    Result(
                        run=run["run"]["id"],
                        app=run["run"]["app"],
                        target=Target(r["scope"], r["stream"], tuple(r["sessions"])),
                        artifact=r["artifact"],
                        path=self.folder / RUNS_DIR / folder / r["path"],
                        id_space=r["id_space"],
                        cells=r.get("cells"),
                        created=r.get("created") or run["run"]["updated"],
                    )
                )
        return out

    def _covers(self, r: Target, target: Target) -> bool:
        if target.scope != "stream" or r.scope != "stream":
            return r == target
        return r.stream is not None and target.stream is not None and r.stream in self._refs_of(target.stream)

    def results_for(
        self, app: str, target: Target, artifact: str | None = None
    ) -> list[Result]:
        """Every result of ``app`` for ``target`` (of ``artifact``, if given), newest first."""
        found = [
            r
            for r in self.results(app)
            if self._covers(r.target, target) and (artifact is None or r.artifact == artifact)
        ]
        return sorted(found, key=lambda r: (_iso_ms(r.created), r.run), reverse=True)

    def current_result(
        self, app: str, target: Target, artifact: str | None = None
    ) -> Result | None:
        """The current result of ``app`` for ``target``: the one the project file picks by hand
        when that run still has a result for it, else the newest. ``None`` when there is none."""
        found = self.results_for(app, target, artifact)
        mine = [c for c in self.data["current"] if c["app"] == app]
        t = lambda c: Target(c["scope"], c["stream"], tuple(c["sessions"]))  # noqa: E731
        pick = next((c for c in mine if t(c) == target), None) or next(
            (c for c in mine if self._covers(t(c), target)), None
        )
        if pick is not None:
            for r in found:
                if r.run == pick["run"]:
                    return r
        return found[0] if found else None

    def new_run_folder(self, app: str, now: datetime | None = None) -> tuple[str, Path]:
        """A run id ``<local time>_<app>`` and its (not yet created) folder."""
        when = (now or datetime.now()).strftime("%Y-%m-%d_%H-%M-%S")
        run_id = f"{when}_{app}"
        return run_id, self.folder / RUNS_DIR / run_id
