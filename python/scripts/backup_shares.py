#!/usr/bin/env python3
"""Pull CaLab shares from R2 onto the lab server, and drop deleted ones.

R2 only holds a share until this script has it. Each run asks the ``share``
edge function what to do (``ingest_list``):

- ``pull``: finished shares still in R2, reviewed or not. Every file is
  downloaded from a presigned R2 URL, checked against the size and SHA-256 the
  uploader declared, read back from disk and checked again, then stored
  read-only. ``ingest_done`` confirms it; the edge function deletes the share
  from R2 a grace period later (``SHARE_PULL_GRACE_HOURS``), and from then on
  this copy is the only one.
- ``promote``: shares pulled before their review and approved since. Their
  folder moves from the unreviewed shares to the reviewed ones.
- ``remove``: deleted and rejected shares. Every copy here is removed and the
  removal confirmed (``ingest_removed``).

``pull`` comes in pages: an answer with ``next_cursor`` has more, and the next
call sends it back as ``cursor``. Each page is worked off before the next is
asked for, so a share that fails run after run never keeps the later ones
waiting. An answer without ``next_cursor`` is the whole list.

Per share::

    <dest>/.incoming/<id>/              download + verification (never read by anything else)
    <dest>/unreviewed/<user_id>/<id>/   verified, awaiting the CaLab team's review
    <dest>/<user_id>/<id>/              verified and approved, by uploader
    <dest>/.rejected/<id>/              failed verification: the download, .share.json and
                                        reason.txt; not confirmed, so R2 keeps the share.
                                        Delete the folder to retry on the next run.

A stored share has its files 0444, its folder 0555, plus .share.json (the
``ingest_list`` row: uploader, files). Nothing in an unreviewed share has been
looked at by a person: do not open its files with tools that run embedded code.

Lab server setup
----------------
- Python >= 3.11, standard library only. Outbound HTTPS only: to the Supabase
  edge function and to the presigned R2 URLs it hands out.
- The ingest token is the only credential: the edge function refuses every
  ingest action without it. ``SHARE_INGEST_TOKEN`` is sent if set, else
  ``INGEST_TOKEN`` (the one ``ingest_donations.py`` uses): the same order the
  ``share`` function reads its own secrets in. No Supabase key is sent (the
  public anon key grants nothing here: row level security hides every share
  from it), and no R2 key. Environment, from ``~/calab-ingest/ingest.env``
  (mode 0600)::

      SUPABASE_URL=https://<project>.supabase.co
      INGEST_TOKEN=<secret, from the edge function's INGEST_TOKEN secret>
      SHARE_INGEST_TOKEN=<optional: the share function's own token>
      CALAB_SHARES_DEST=/mnt/data_1/mbrosch/calab_data   # optional, the default
      CALAB_SHARES_MIN_FREE_GB=50                        # optional, the default

  The token is read from the environment only (command-line arguments are
  visible in ``ps``).
- A share is pulled only if the disk keeps ``--min-free-gb`` free after it;
  otherwise it stays in R2 and the run fails.
- Runs from the ``calab-ingest`` systemd user timer, after
  ``ingest_donations.py`` (see ``python/README.md``). The lock file makes
  overlapping runs exit at once.
- Try it first with ``--dry-run``: lists what would be done, writes nothing.
- Exit status 1 when a share failed or was rejected in this run, 2 on a
  configuration error.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import logging
import os
import re
import shutil
import stat
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NamedTuple, Protocol

log = logging.getLogger("backup_shares")

# ---------------------------------------------------------------------------
# Limits and names (mirrored from the share edge function's contract)
# ---------------------------------------------------------------------------

DEFAULT_DEST = Path("/mnt/data_1/mbrosch/calab_data")
DEST_ENV = "CALAB_SHARES_DEST"
FUNCTION = "share"

#: Largest JSON answer accepted from the edge function.
MAX_API_BYTES = 32 * 1024 * 1024
#: Pages of ``ingest_list`` followed in one run (a guard against a cursor that never ends).
MAX_LIST_PAGES = 10_000
#: Longest ``next_cursor`` accepted, characters.
MAX_CURSOR_CHARS = 200
#: The ingest token: the share function's own if set, else the shared one.
TOKEN_ENVS = ("SHARE_INGEST_TOKEN", "INGEST_TOKEN")
#: Files stream to disk (and through SHA-256) in blocks of this size.
BLOCK_BYTES = 8 * 1024 * 1024
#: Free space the dataset disk keeps after a pull, unless configured otherwise.
DEFAULT_MIN_FREE_GB = 50.0
MIN_FREE_ENV = "CALAB_SHARES_MIN_FREE_GB"

# Matched with ``fullmatch``: ``$`` would also accept a trailing newline.
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
#: A name a stored share may hold (``STORED_FILE_NAME`` of the ``share``
#: function): 1..200 chars of [A-Za-z0-9._ -], not starting with a dot. Wider
#: than the function's upload rule, so every stored share can be pulled.
FILE_NAME = re.compile(r"(?!\.)[A-Za-z0-9._ -]{1,200}")
SHA256_HEX = re.compile(r"[0-9a-fA-F]{64}")

INCOMING = ".incoming"
REJECTED = ".rejected"
#: Parent of the uploader folders of shares the CaLab team has not reviewed yet.
UNREVIEWED = "unreviewed"
LOCK_FILE = ".backup.lock"
ROW_FILE = ".share.json"
REASON_FILE = "reason.txt"


class VerificationError(Exception):
    """The share is not what it claims to be: reject it."""


class ApiError(Exception):
    """The edge function or R2 refused or failed a call: retry on the next run."""


# ---------------------------------------------------------------------------
# HTTP layer (injectable for tests)
# ---------------------------------------------------------------------------


class Response(Protocol):
    """The part of ``http.client.HTTPResponse`` this script uses."""

    status: int
    headers: Any

    def read(self, n: int = -1) -> bytes: ...
    def __enter__(self) -> Response: ...
    def __exit__(self, *exc: object) -> None: ...


#: Opens a request and returns the response; raises ``urllib.error.URLError`` on failure.
Opener = Callable[[urllib.request.Request], Response]


def default_opener(timeout: float) -> Opener:
    def open_(req: urllib.request.Request) -> Response:
        # Only the edge function and https presigned URLs reach here.
        return urllib.request.urlopen(req, timeout=timeout)

    return open_


class Listing(NamedTuple):
    """One answer of ``ingest_list``; non-object rows are dropped."""

    #: Finished shares still in R2 (``reviewed`` true: approved already).
    pull: list[dict[str, Any]]
    #: Shares pulled unreviewed and approved since.
    promote: list[dict[str, Any]]
    #: Deleted and rejected shares.
    remove: list[dict[str, Any]]
    #: Asks for the next page of ``pull``; None: this answer is the last.
    next_cursor: str | None = None


@dataclass(frozen=True)
class IngestApi:
    """The ingest actions of the ``share`` edge function."""

    supabase_url: str
    ingest_token: str
    opener: Opener

    @property
    def endpoint(self) -> str:
        return f"{self.supabase_url.rstrip('/')}/functions/v1/{FUNCTION}"

    def call(self, action: str, **body: Any) -> dict[str, Any]:
        req = urllib.request.Request(
            self.endpoint,
            data=json.dumps({"action": action, **body}).encode(),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "x-ingest-token": self.ingest_token,
            },
        )
        try:
            with self.opener(req) as resp:
                raw = resp.read(MAX_API_BYTES + 1)
        except urllib.error.HTTPError as e:
            raise ApiError(f"{action}: HTTP {e.code} {_error_message(e)}") from e
        except (urllib.error.URLError, OSError) as e:
            raise ApiError(f"{action}: {e}") from e
        if len(raw) > MAX_API_BYTES:
            raise ApiError(f"{action}: answer larger than {MAX_API_BYTES} bytes")
        try:
            data = json.loads(raw)
        except ValueError as e:
            raise ApiError(f"{action}: answer is not JSON") from e
        if not isinstance(data, dict):
            raise ApiError(f"{action}: answer is not a JSON object")
        return data

    def list_shares(self, cursor: str | None = None) -> Listing:
        """One page of ``ingest_list``: the first, or the one ``cursor`` asks for."""
        data = self.call("ingest_list", **({} if cursor is None else {"cursor": cursor}))
        lists: list[list[dict[str, Any]]] = []
        for key in ("pull", "promote", "remove"):
            rows = data.get(key)
            if not isinstance(rows, list):
                raise ApiError(
                    f"ingest_list: no {key} list "
                    "(deploy the share edge function that goes with this script)"
                )
            lists.append([r for r in rows if isinstance(r, dict)])
        # An edge function that does not page sends no next_cursor: one answer is all.
        following = data.get("next_cursor")
        if following is not None and not (
            isinstance(following, str) and 0 < len(following) <= MAX_CURSOR_CHARS
        ):
            raise ApiError("ingest_list: malformed next_cursor")
        return Listing(*lists, next_cursor=following)

    def list_pages(self) -> Iterator[Listing]:
        """Every page of ``ingest_list``, each asked for when the one before is used up."""
        seen: set[str] = set()
        cursor: str | None = None
        for _ in range(MAX_LIST_PAGES):
            page = self.list_shares(cursor)
            yield page
            cursor = page.next_cursor
            if cursor is None:
                return
            if cursor in seen:
                raise ApiError("ingest_list: next_cursor repeats")
            seen.add(cursor)
        raise ApiError(f"ingest_list: more than {MAX_LIST_PAGES} pages")

    def download_request(self, share_id: str, name: str) -> urllib.request.Request:
        req = self.call("ingest_download_url", share_id=share_id, name=name).get("request")
        if not isinstance(req, dict):
            raise ApiError(f"ingest_download_url: no request for {name}")
        url, method, headers = req.get("url"), req.get("method", "GET"), req.get("headers") or {}
        if not isinstance(url, str) or not url.startswith("https://"):
            raise ApiError(f"ingest_download_url: not an https URL for {name}")
        if method != "GET":
            raise ApiError(f"ingest_download_url: method {method!r} for {name}, expected GET")
        if not isinstance(headers, dict):
            raise ApiError("ingest_download_url: headers is not an object")
        return urllib.request.Request(
            url, method="GET", headers={str(k): str(v) for k, v in headers.items()}
        )

    def done(self, share_id: str, reviewed: bool) -> None:
        """A verified copy is stored: among the reviewed shares, or the unreviewed ones."""
        self.call("ingest_done", share_id=share_id, reviewed=reviewed)

    def removed(self, share_id: str) -> None:
        self.call("ingest_removed", share_id=share_id)


def _error_message(e: urllib.error.HTTPError) -> str:
    try:
        body = json.loads(e.read(64 * 1024))
        return str(body.get("error", "")) if isinstance(body, dict) else ""
    except (ValueError, OSError):
        return ""


# ---------------------------------------------------------------------------
# Validation of the ingest_list rows
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FileEntry:
    name: str
    size: int
    sha256: str


def valid_file_name(name: object) -> bool:
    return isinstance(name, str) and FILE_NAME.fullmatch(name) is not None


def owner_folder(row: dict[str, Any]) -> str:
    """``<user_id>``: the uploader's folder."""
    user_id = row.get("user_id")
    if not isinstance(user_id, str) or not UUID.fullmatch(user_id):
        raise VerificationError(f"malformed user_id {user_id!r}")
    return user_id


def expected_files(row: dict[str, Any]) -> list[FileEntry]:
    """The declared files, after checking names (contract rules), sizes and hashes."""
    files = row.get("files")
    if not isinstance(files, list) or not files:
        raise VerificationError("no files declared")
    out: list[FileEntry] = []
    for f in files:
        name = f.get("name") if isinstance(f, dict) else None
        size = f.get("bytes") if isinstance(f, dict) else None
        digest = f.get("sha256") if isinstance(f, dict) else None
        if not valid_file_name(name):
            raise VerificationError(f"bad file name {name!r}")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            raise VerificationError(f"{name}: bad declared size {size!r}")
        if not isinstance(digest, str) or not SHA256_HEX.fullmatch(digest):
            raise VerificationError(f"{name}: bad sha256 {digest!r}")
        out.append(FileEntry(name, size, digest.lower()))
    names = [f.name for f in out]
    if len(set(names)) != len(names):
        raise VerificationError("duplicate file names")
    return out


# ---------------------------------------------------------------------------
# Download and hashing
# ---------------------------------------------------------------------------


def download(opener: Opener, req: urllib.request.Request, path: Path, entry: FileEntry) -> None:
    """Stream ``req`` to ``path`` in 8 MiB blocks; size and SHA-256 must match ``entry``.

    Network errors raise ``ApiError`` (retry later); a wrong size or hash
    raises ``VerificationError`` (reject).
    """
    got, digest = 0, hashlib.sha256()
    try:
        with opener(req) as resp, path.open("xb") as out:
            length = resp.headers.get("Content-Length") if resp.headers else None
            if length is not None and length.isdigit() and int(length) != entry.size:
                raise VerificationError(
                    f"{entry.name}: server sends {length} bytes, declared {entry.size}"
                )
            while True:
                # Ask for one byte past the declared size so an oversized body is seen.
                block = resp.read(min(BLOCK_BYTES, entry.size - got + 1))
                if not block:
                    break
                got += len(block)
                if got > entry.size:
                    raise VerificationError(
                        f"{entry.name}: larger than the declared {entry.size} bytes"
                    )
                digest.update(block)
                out.write(block)
            out.flush()
            os.fsync(out.fileno())
    except (urllib.error.URLError, OSError) as e:
        raise ApiError(f"{entry.name}: download failed: {e}") from e
    if got != entry.size:
        raise VerificationError(f"{entry.name}: got {got} bytes, declared {entry.size}")
    if digest.hexdigest() != entry.sha256:
        raise VerificationError(
            f"{entry.name}: SHA-256 {digest.hexdigest()}, declared {entry.sha256}"
        )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(BLOCK_BYTES):
            digest.update(block)
    return digest.hexdigest()


def stored_mismatch(directory: Path, files: list[FileEntry]) -> str | None:
    """Why ``directory`` does not hold exactly the declared files, or None if it does."""
    for entry in files:
        path = directory / entry.name
        if not path.is_file() or path.is_symlink():
            return f"{entry.name} missing"
        if path.stat().st_size != entry.size:
            return f"{entry.name}: {path.stat().st_size} bytes on disk, declared {entry.size}"
        if sha256_file(path) != entry.sha256:
            return f"{entry.name}: SHA-256 on disk differs from the declared one"
    return None


# ---------------------------------------------------------------------------
# Filesystem bookkeeping
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Layout:
    """Where a share lives under ``dest`` at each stage."""

    dest: Path

    def final(self, owner: str, share_id: str) -> Path:
        """A reviewed (approved) share."""
        return self.dest / owner / share_id

    def unreviewed(self, owner: str, share_id: str) -> Path:
        """A share awaiting review."""
        return self.dest / UNREVIEWED / owner / share_id

    def home(self, owner: str, share_id: str, reviewed: bool) -> Path:
        return self.final(owner, share_id) if reviewed else self.unreviewed(owner, share_id)

    def held(self, owner: str, share_id: str) -> Path | None:
        """The folder a stored share is in now (reviewed first), or None."""
        for path in (self.final(owner, share_id), self.unreviewed(owner, share_id)):
            if path.exists() or path.is_symlink():
                return path
        return None

    def incoming(self, share_id: str) -> Path:
        return self.dest / INCOMING / share_id

    def rejected(self, share_id: str) -> Path:
        return self.dest / REJECTED / share_id

    def stored_copies(self, share_id: str, owner: str | None) -> list[Path]:
        """Every folder of this share under ``dest``: reviewed, unreviewed, incoming, rejected.

        With ``owner`` unknown, every uploader folder is searched for the id.
        """
        found = [self.incoming(share_id), self.rejected(share_id)]
        if owner is not None:
            found += [self.final(owner, share_id), self.unreviewed(owner, share_id)]
        else:
            for parent in (self.dest, self.dest / UNREVIEWED):
                if not parent.is_dir() or parent.is_symlink():
                    continue
                for folder in sorted(parent.iterdir()):
                    if folder.is_dir() and not folder.is_symlink() and is_owner_folder(folder.name):
                        found.append(folder / share_id)
        return [p for p in found if p.exists() or p.is_symlink()]


def is_owner_folder(name: str) -> bool:
    return UUID.fullmatch(name) is not None


def inside(dest: Path, path: Path) -> bool:
    """``path`` is strictly below ``dest`` (symlinks in the parents resolved)."""
    root = dest.resolve()
    target = path.parent.resolve() / path.name
    return target != root and root in target.parents


def write_row(directory: Path, row: dict[str, Any]) -> None:
    """Store the ``ingest_list`` row, without ``reviewed``: the folder says that."""
    kept = {k: v for k, v in row.items() if k != "reviewed"}
    (directory / ROW_FILE).write_text(json.dumps(kept, indent=2, sort_keys=True) + "\n")


def lock_down(directory: Path) -> None:
    """Files 0444, folder 0555."""
    for p in directory.iterdir():
        if p.is_file() and not p.is_symlink():
            p.chmod(0o444)
    directory.chmod(0o555)


def publish(incoming: Path, final: Path) -> None:
    """Make the verified download read-only and move it into place in one rename."""
    for p in incoming.iterdir():
        p.chmod(0o444)
    final.parent.mkdir(parents=True, exist_ok=True)
    # Moving a directory to a new parent updates its "..", which needs write
    # permission on it: rename first, then lock the folder.
    os.rename(incoming, final)
    final.chmod(0o555)


def refile(src: Path, dst: Path) -> None:
    """Move a stored share under another parent folder; it stays read-only."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    # Moving a directory to a new parent updates its "..", which needs write
    # permission on it.
    src.chmod(0o755)
    os.rename(src, dst)
    dst.chmod(0o555)
    try:
        src.parent.rmdir()  # the uploader's folder, if this was its last share
    except OSError:
        pass


def reject(incoming: Path, rejected: Path, row: dict[str, Any], reason: str) -> None:
    """Keep the download for inspection, out of the dataset tree."""
    rejected.parent.mkdir(parents=True, exist_ok=True)
    if incoming.exists():
        os.rename(incoming, rejected)
    else:
        rejected.mkdir()
    write_row(rejected, row)
    (rejected / REASON_FILE).write_text(reason + "\n")


def remove_tree(dest: Path, path: Path) -> None:
    """Delete ``path`` (made writable first); refuses anything not strictly inside ``dest``."""
    if not inside(dest, path):
        raise RuntimeError(f"refusing to remove {path}: not inside {dest}")
    if path.is_symlink() or not path.is_dir():
        path.unlink()
        return
    for root, dirs, _ in os.walk(path):
        for d in [root, *(os.path.join(root, d) for d in dirs)]:
            if not os.path.islink(d):
                os.chmod(d, stat.S_IMODE(os.lstat(d).st_mode) | stat.S_IRWXU)
    shutil.rmtree(path)


def clear(dest: Path, path: Path) -> None:
    """Remove a leftover download (from a crashed or failed run)."""
    if path.exists() or path.is_symlink():
        remove_tree(dest, path)


@contextmanager
def run_lock(dest: Path) -> Iterator[bool]:
    """An exclusive, non-blocking lock so overlapping timer runs do not race."""
    with (dest / LOCK_FILE).open("a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(f, fcntl.LOCK_UN)


# ---------------------------------------------------------------------------
# One share to pull
# ---------------------------------------------------------------------------

# Outcomes of pull_one / promote_one / remove_one.
PULLED = "pulled"
ALREADY = "already on disk, confirmed"
PROMOTED = "filed as reviewed"
REJECTED_NOW = "rejected"
PREVIOUSLY_REJECTED = "previously rejected"
REMOVED = "removed"
FAILED = "failed"
DRY_RUN = "dry run"


def mark_done(api: IngestApi, share_id: str, reviewed: bool, where: Path) -> str | None:
    """``ingest_done``; returns FAILED if the call failed (the next run retries)."""
    try:
        api.done(share_id, reviewed)
    except ApiError as e:
        log.error("%s: stored in %s, but confirming it failed: %s", share_id, where, e)
        return FAILED
    return None


def resume_stored(
    api: IngestApi,
    share_id: str,
    held: Path,
    home: Path,
    files: list[FileEntry],
    reviewed: bool,
    dry_run: bool,
) -> str:
    """A share whose folder already exists: check it, file it in ``home``, confirm it."""
    if dry_run:
        log.info("%s: already in %s, would check and confirm it", share_id, held)
        return DRY_RUN
    if held.is_symlink() or not held.is_dir():
        log.error("%s: %s is not a folder; check it by hand", share_id, held)
        return FAILED
    why = stored_mismatch(held, files)
    if why:
        log.error("%s: %s exists but is not complete (%s); check it by hand", share_id, held, why)
        return FAILED
    if held != home:
        if not reviewed:
            log.error("%s: in %s, but not approved; check it by hand", share_id, held)
            return FAILED
        refile(held, home)  # pulled unreviewed, approved before it was confirmed
    lock_down(home)  # in case a crash came between the rename and the chmod
    log.info("%s: already complete in %s, confirming it", share_id, home)
    return mark_done(api, share_id, reviewed, home) or ALREADY


def fetch_all(
    api: IngestApi, share_id: str, files: list[FileEntry], incoming: Path, row: dict[str, Any]
) -> None:
    """Download and verify every file into ``incoming``; raises Verification/ApiError.

    Each file is checked as it arrives, and again read back from disk: after
    this pull the copy here is the only one.
    """
    for entry in files:
        req = api.download_request(share_id, entry.name)
        download(api.opener, req, incoming / entry.name, entry)
        log.debug("%s: %s ok (%s bytes)", share_id, entry.name, entry.size)
    why = stored_mismatch(incoming, files)
    if why:
        raise VerificationError(f"read back from disk: {why}")
    write_row(incoming, row)


def pull_one(
    api: IngestApi,
    row: dict[str, Any],
    layout: Layout,
    min_free_bytes: int = 0,
    dry_run: bool = False,
) -> str:
    """Pull one finished share from R2; returns one of the outcome strings above.

    The disk keeps ``min_free_bytes`` free after the download, or the share is
    left in R2.
    """
    share_id = str(row.get("id", ""))
    if not UUID.fullmatch(share_id):
        log.error("skipping a share with a malformed id %r", share_id)
        return FAILED
    incoming, rejected = layout.incoming(share_id), layout.rejected(share_id)
    if rejected.exists():
        log.warning("%s: rejected earlier (see %s); delete it to retry", share_id, rejected)
        return PREVIOUSLY_REJECTED

    try:
        owner = owner_folder(row)
        files = expected_files(row)
    except VerificationError as e:
        if not dry_run:
            reject(incoming, rejected, row, str(e))
        log.error("%s: rejected before download: %s", share_id, e)
        return REJECTED_NOW
    reviewed = row.get("reviewed") is True
    home = layout.home(owner, share_id, reviewed)
    total = sum(f.size for f in files)

    held = layout.held(owner, share_id)
    if held is not None:
        return resume_stored(api, share_id, held, home, files, reviewed, dry_run)
    if dry_run:
        log.info(
            "%s: would download %s file(s), %s bytes, into %s", share_id, len(files), total, home
        )
        return DRY_RUN

    free = shutil.disk_usage(layout.dest).free
    if free - total < min_free_bytes:
        log.error(
            "%s: not enough disk space: %s bytes free, the share needs %s and %s must stay free",
            share_id,
            free,
            total,
            min_free_bytes,
        )
        return FAILED
    clear(layout.dest, incoming)
    incoming.mkdir(parents=True)
    try:
        fetch_all(api, share_id, files, incoming, row)
    except VerificationError as e:
        reject(incoming, rejected, row, str(e))
        log.error("%s: rejected: %s (kept in %s)", share_id, e, rejected)
        return REJECTED_NOW
    except ApiError as e:
        clear(layout.dest, incoming)
        log.error("%s: will retry next run: %s", share_id, e)
        return FAILED

    publish(incoming, home)
    log.info("%s: verified %s file(s), %s bytes, stored in %s", share_id, len(files), total, home)
    return mark_done(api, share_id, reviewed, home) or PULLED


# ---------------------------------------------------------------------------
# One share approved after its pull
# ---------------------------------------------------------------------------


def promote_one(api: IngestApi, row: dict[str, Any], layout: Layout, dry_run: bool = False) -> str:
    """Move a share approved after its pull to the reviewed shares, then confirm it."""
    share_id = str(row.get("id", ""))
    if not UUID.fullmatch(share_id):
        log.error("skipping an approved share with a malformed id %r", share_id)
        return FAILED
    try:
        owner = owner_folder(row)
    except VerificationError as e:
        log.error("%s: approved share, %s; check it by hand", share_id, e)
        return FAILED
    final, waiting = layout.final(owner, share_id), layout.unreviewed(owner, share_id)
    if dry_run:
        log.info("%s: approved, would move %s to %s", share_id, waiting, final)
        return DRY_RUN
    if final.is_dir() and not final.is_symlink():
        lock_down(final)  # moved by an earlier run that could not confirm it
    elif waiting.is_dir() and not waiting.is_symlink():
        refile(waiting, final)
        log.info("%s: approved, moved to %s", share_id, final)
    else:
        log.error("%s: approved, but there is no copy in %s; check it by hand", share_id, waiting)
        return FAILED
    return mark_done(api, share_id, True, final) or PROMOTED


# ---------------------------------------------------------------------------
# One deleted or rejected share
# ---------------------------------------------------------------------------


def remove_one(api: IngestApi, row: dict[str, Any], layout: Layout, dry_run: bool = False) -> str:
    """Remove every copy of a deleted or rejected share under ``dest``, then confirm it."""
    share_id = str(row.get("id", ""))
    if not UUID.fullmatch(share_id):
        log.error("skipping a deleted share with a malformed id %r", share_id)
        return FAILED
    try:
        owner: str | None = owner_folder(row)
    except VerificationError as e:
        log.warning("%s: deleted share, %s; searching every folder for it", share_id, e)
        owner = None
    copies = layout.stored_copies(share_id, owner)
    if dry_run:
        log.info("%s: deleted, would remove %s", share_id, [str(p) for p in copies] or "nothing")
        return DRY_RUN
    for path in copies:
        remove_tree(layout.dest, path)
        log.info("%s: deleted share, removed %s", share_id, path)
    api.removed(share_id)
    return REMOVED


# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------


def run(
    api: IngestApi, dest: Path, min_free_bytes: int = 0, dry_run: bool = False
) -> dict[str, str]:
    """Page by page: remove (frees space first), promote, then pull; share id -> outcome.

    A page is worked off before the next is asked for. If a later page cannot
    be fetched, the outcomes so far stand and ``ingest_list`` counts as failed.
    """
    layout = Layout(dest)
    outcomes: dict[str, str] = {}
    pages = api.list_pages()
    listing = next(pages)  # no first page: nothing was done, the ApiError goes to the caller
    while True:
        log.info(
            "%s share(s) to pull, %s to file as reviewed, %s to remove%s",
            len(listing.pull),
            len(listing.promote),
            len(listing.remove),
            "" if listing.next_cursor is None else "; more to pull follow",
        )
        steps: list[tuple[Callable[[dict[str, Any]], str], list[dict[str, Any]]]] = [
            (lambda row: remove_one(api, row, layout, dry_run), listing.remove),
            (lambda row: promote_one(api, row, layout, dry_run), listing.promote),
            (lambda row: pull_one(api, row, layout, min_free_bytes, dry_run), listing.pull),
        ]
        for step, rows in steps:
            for row in rows:
                share_id = str(row.get("id", ""))
                try:
                    outcomes[share_id] = step(row)
                except (ApiError, OSError, RuntimeError) as e:
                    log.error("%s: %s", share_id, e)
                    outcomes[share_id] = FAILED
        try:
            following = next(pages, None)
        except ApiError as e:
            log.error("%s", e)
            outcomes["ingest_list"] = FAILED
            return outcomes
        if following is None:
            return outcomes
        listing = following


def min_free_gb(text: str) -> float:
    """A size in GiB, zero or more."""
    value = float(text)
    if not value >= 0:
        raise argparse.ArgumentTypeError(f"{text!r} is not a size of zero or more")
    return value


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument(
        "--dest",
        type=Path,
        default=Path(os.environ.get(DEST_ENV) or DEFAULT_DEST),
        help=f"backup root (env {DEST_ENV}, default {DEFAULT_DEST})",
    )
    p.add_argument("--supabase-url", default=os.environ.get("SUPABASE_URL"))
    p.add_argument(
        "--min-free-gb",
        type=min_free_gb,
        default=os.environ.get(MIN_FREE_ENV) or str(DEFAULT_MIN_FREE_GB),
        help=f"GiB the disk keeps free after a pull (env {MIN_FREE_ENV}, "
        f"default {DEFAULT_MIN_FREE_GB:g})",
    )
    p.add_argument("--timeout", type=float, default=120.0, help="seconds per HTTP request")
    p.add_argument("--dry-run", action="store_true", help="list what would be done, write nothing")
    p.add_argument("-v", "--verbose", action="store_true")
    return p.parse_args(argv)


def missing_config(args: argparse.Namespace, token: str | None) -> list[str]:
    pairs = [
        ("SUPABASE_URL", args.supabase_url),
        (" or ".join(TOKEN_ENVS), token),
    ]
    return [name for name, value in pairs if not value]


def main(argv: list[str] | None = None, opener: Opener | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stderr,
    )
    token = next((v for v in map(os.environ.get, TOKEN_ENVS) if v), None)
    missing = missing_config(args, token)
    if missing:
        log.error("missing %s", ", ".join(missing))
        return 2
    if not args.dest.is_dir():
        log.error("%s is not a directory", args.dest)
        return 2
    api = IngestApi(args.supabase_url, token, opener or default_opener(args.timeout))

    with run_lock(args.dest) as locked:
        if not locked:
            log.info("another run holds %s; exiting", args.dest / LOCK_FILE)
            return 0
        try:
            outcomes = run(api, args.dest, int(args.min_free_gb * 1024**3), args.dry_run)
        except ApiError as e:
            log.error("%s", e)
            return 1
    for share_id, outcome in outcomes.items():
        log.info("%s: %s", share_id, outcome)
    return 1 if any(o in (FAILED, REJECTED_NOW) for o in outcomes.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
