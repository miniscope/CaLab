#!/usr/bin/env python3
"""Back up approved CaLab shares onto the lab server, and drop deleted ones.

See ``docs/superpowers/plans/2026-12-08-calab-shares.md`` (package F). Each run
asks the ``share`` edge function for approved and deleted shares. Every file of
an approved share is downloaded from a presigned R2 URL, checked against the
size and SHA-256 the uploader declared, stored read-only and the share marked
``backed_up`` (the R2 copy stays). A deleted share's copy is removed and the
removal confirmed.

Per share::

    <dest>/.incoming/<id>/          download + verification (never read by anything else)
    <dest>/<lab_id>/<id>/           verified lab share: the files 0444, folder 0555,
    <dest>/personal-<user_id>/<id>/ or a personal share (no lab); plus .share.json
                                    (the ingest_list row: lab name, uploader, files)
    <dest>/.rejected/<id>/          failed verification: the download, .share.json and
                                    reason.txt; not marked backed up.
                                    Delete the folder to retry on the next run.

Lab server setup
----------------
- Python >= 3.11, standard library only. Outbound HTTPS only: to the Supabase
  edge function and to the presigned R2 URLs it hands out.
- Needs only the ingest token (the same one ``ingest_donations.py`` uses), no
  R2 keys and no Supabase service key. Environment, from
  ``~/calab-ingest/ingest.env`` (mode 0600)::

      SUPABASE_URL=https://<project>.supabase.co
      SUPABASE_ANON_KEY=<public anon key>      # the gateway wants it on every call
      INGEST_TOKEN=<secret, from the edge function's INGEST_TOKEN secret>
      CALAB_SHARES_DEST=/mnt/data_1/mbrosch/calab_data   # optional, the default

  The token is read from the environment only (command-line arguments are
  visible in ``ps``).
- Runs from the hourly ``calab-ingest`` systemd user timer, after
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
from typing import Any, Protocol

log = logging.getLogger("backup_shares")

# ---------------------------------------------------------------------------
# Limits and names (mirrored from the share edge function's contract)
# ---------------------------------------------------------------------------

DEFAULT_DEST = Path("/mnt/data_1/mbrosch/calab_data")
DEST_ENV = "CALAB_SHARES_DEST"
FUNCTION = "share"

#: Largest JSON answer accepted from the edge function.
MAX_API_BYTES = 32 * 1024 * 1024
#: Files stream to disk (and through SHA-256) in blocks of this size.
BLOCK_BYTES = 8 * 1024 * 1024
#: Free space to leave on the dataset disk after a download.
DISK_MARGIN_BYTES = 1024**3

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
#: 1..200 chars of [A-Za-z0-9._ -], no leading dot (checked separately).
FILE_NAME = re.compile(r"^[A-Za-z0-9._ -]{1,200}$")
SHA256_HEX = re.compile(r"^[0-9a-fA-F]{64}$")
PERSONAL_PREFIX = "personal-"

INCOMING = ".incoming"
REJECTED = ".rejected"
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


@dataclass(frozen=True)
class IngestApi:
    """The ingest actions of the ``share`` edge function."""

    supabase_url: str
    anon_key: str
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
                "apikey": self.anon_key,
                "Authorization": f"Bearer {self.anon_key}",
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

    def list_shares(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """(approved, deleted) rows from ``ingest_list``; non-objects are dropped."""
        data = self.call("ingest_list")
        approved, deleted = data.get("approved"), data.get("deleted")
        if not isinstance(approved, list) or not isinstance(deleted, list):
            raise ApiError("ingest_list: no approved/deleted lists")
        return (
            [r for r in approved if isinstance(r, dict)],
            [r for r in deleted if isinstance(r, dict)],
        )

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

    def done(self, share_id: str) -> None:
        self.call("ingest_done", share_id=share_id)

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
    return isinstance(name, str) and bool(FILE_NAME.match(name)) and not name.startswith(".")


def owner_folder(row: dict[str, Any]) -> str:
    """``<lab_id>`` for a lab share, ``personal-<user_id>`` for a personal one."""
    lab_id = row.get("lab_id")
    if lab_id is not None:
        if not isinstance(lab_id, str) or not UUID.match(lab_id):
            raise VerificationError(f"malformed lab_id {lab_id!r}")
        return lab_id
    user_id = row.get("user_id")
    if not isinstance(user_id, str) or not UUID.match(user_id):
        raise VerificationError(f"personal share with malformed user_id {user_id!r}")
    return PERSONAL_PREFIX + user_id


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
        if not isinstance(digest, str) or not SHA256_HEX.match(digest):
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
        return self.dest / owner / share_id

    def incoming(self, share_id: str) -> Path:
        return self.dest / INCOMING / share_id

    def rejected(self, share_id: str) -> Path:
        return self.dest / REJECTED / share_id

    def stored_copies(self, share_id: str, owner: str | None) -> list[Path]:
        """Every folder of this share under ``dest``: its owner folder, incoming, rejected.

        With ``owner`` unknown, every lab and personal folder is searched for the id.
        """
        found = [self.incoming(share_id), self.rejected(share_id)]
        if owner is not None:
            found.append(self.final(owner, share_id))
        else:
            for folder in sorted(self.dest.iterdir()):
                if folder.is_dir() and not folder.is_symlink() and is_owner_folder(folder.name):
                    found.append(folder / share_id)
        return [p for p in found if p.exists() or p.is_symlink()]


def is_owner_folder(name: str) -> bool:
    return bool(UUID.match(name)) or (
        name.startswith(PERSONAL_PREFIX) and bool(UUID.match(name[len(PERSONAL_PREFIX) :]))
    )


def inside(dest: Path, path: Path) -> bool:
    """``path`` is strictly below ``dest`` (symlinks in the parents resolved)."""
    root = dest.resolve()
    target = path.parent.resolve() / path.name
    return target != root and root in target.parents


def write_row(directory: Path, row: dict[str, Any]) -> None:
    (directory / ROW_FILE).write_text(json.dumps(row, indent=2, sort_keys=True) + "\n")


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
# One approved share
# ---------------------------------------------------------------------------

# Outcomes of backup_one / remove_one.
BACKED_UP = "backed up"
ALREADY = "already on disk, marked backed up"
REJECTED_NOW = "rejected"
PREVIOUSLY_REJECTED = "previously rejected"
REMOVED = "removed"
FAILED = "failed"
DRY_RUN = "dry run"


def mark_done(api: IngestApi, share_id: str, where: Path) -> str | None:
    """``ingest_done``; returns FAILED if the call failed (the next run retries)."""
    try:
        api.done(share_id)
    except ApiError as e:
        log.error("%s: stored in %s, but marking it backed up failed: %s", share_id, where, e)
        return FAILED
    return None


def resume_stored(
    api: IngestApi, share_id: str, final: Path, files: list[FileEntry], dry_run: bool
) -> str:
    """A share whose folder already exists: check it, then only mark it backed up."""
    if dry_run:
        log.info("%s: already in %s, would check it and mark it backed up", share_id, final)
        return DRY_RUN
    why = stored_mismatch(final, files)
    if why:
        log.error("%s: %s exists but is not complete (%s); check it by hand", share_id, final, why)
        return FAILED
    lock_down(final)  # in case a crash came between the rename and the chmod
    log.info("%s: already complete in %s, marking it backed up", share_id, final)
    return mark_done(api, share_id, final) or ALREADY


def fetch_all(
    api: IngestApi, share_id: str, files: list[FileEntry], incoming: Path, row: dict[str, Any]
) -> None:
    """Download and verify every file into ``incoming``; raises Verification/ApiError."""
    for entry in files:
        req = api.download_request(share_id, entry.name)
        download(api.opener, req, incoming / entry.name, entry)
        log.debug("%s: %s ok (%s bytes)", share_id, entry.name, entry.size)
    write_row(incoming, row)


def backup_one(api: IngestApi, row: dict[str, Any], layout: Layout, dry_run: bool = False) -> str:
    """Back up one approved share; returns one of the outcome strings above."""
    share_id = str(row.get("id", ""))
    if not UUID.match(share_id):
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
    final = layout.final(owner, share_id)
    total = sum(f.size for f in files)

    if final.exists():
        return resume_stored(api, share_id, final, files, dry_run)
    if dry_run:
        log.info(
            "%s: would download %s file(s), %s bytes, into %s", share_id, len(files), total, final
        )
        return DRY_RUN

    free = shutil.disk_usage(layout.dest).free
    if free < total + DISK_MARGIN_BYTES:
        log.error("%s: not enough disk space (%s bytes free, needs %s)", share_id, free, total)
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

    publish(incoming, final)
    log.info("%s: verified %s file(s), %s bytes, stored in %s", share_id, len(files), total, final)
    return mark_done(api, share_id, final) or BACKED_UP


# ---------------------------------------------------------------------------
# One deleted share
# ---------------------------------------------------------------------------


def remove_one(api: IngestApi, row: dict[str, Any], layout: Layout, dry_run: bool = False) -> str:
    """Remove every copy of a deleted share under ``dest``, then confirm with ingest_removed."""
    share_id = str(row.get("id", ""))
    if not UUID.match(share_id):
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


def run(api: IngestApi, dest: Path, dry_run: bool = False) -> dict[str, str]:
    """Remove deleted shares (frees space first), then back up approved ones; id -> outcome."""
    approved, deleted = api.list_shares()
    log.info("%s approved, %s deleted share(s)", len(approved), len(deleted))
    layout = Layout(dest)
    outcomes: dict[str, str] = {}
    for step, rows in ((remove_one, deleted), (backup_one, approved)):
        for row in rows:
            share_id = str(row.get("id", ""))
            try:
                outcomes[share_id] = step(api, row, layout, dry_run)
            except (ApiError, OSError, RuntimeError) as e:
                log.error("%s: %s", share_id, e)
                outcomes[share_id] = FAILED
    return outcomes


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument(
        "--dest",
        type=Path,
        default=Path(os.environ.get(DEST_ENV) or DEFAULT_DEST),
        help=f"backup root (env {DEST_ENV}, default {DEFAULT_DEST})",
    )
    p.add_argument("--supabase-url", default=os.environ.get("SUPABASE_URL"))
    p.add_argument("--anon-key", default=os.environ.get("SUPABASE_ANON_KEY"))
    p.add_argument("--timeout", type=float, default=120.0, help="seconds per HTTP request")
    p.add_argument("--dry-run", action="store_true", help="list what would be done, write nothing")
    p.add_argument("-v", "--verbose", action="store_true")
    return p.parse_args(argv)


def missing_config(args: argparse.Namespace, token: str | None) -> list[str]:
    pairs = [
        ("SUPABASE_URL", args.supabase_url),
        ("SUPABASE_ANON_KEY", args.anon_key),
        ("INGEST_TOKEN", token),
    ]
    return [name for name, value in pairs if not value]


def main(argv: list[str] | None = None, opener: Opener | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        stream=sys.stderr,
    )
    token = os.environ.get("INGEST_TOKEN")
    missing = missing_config(args, token)
    if missing:
        log.error("missing %s", ", ".join(missing))
        return 2
    if not args.dest.is_dir():
        log.error("%s is not a directory", args.dest)
        return 2
    api = IngestApi(args.supabase_url, args.anon_key, token, opener or default_opener(args.timeout))

    with run_lock(args.dest) as locked:
        if not locked:
            log.info("another run holds %s; exiting", args.dest / LOCK_FILE)
            return 0
        try:
            outcomes = run(api, args.dest, args.dry_run)
        except ApiError as e:
            log.error("%s", e)
            return 1
    for share_id, outcome in outcomes.items():
        log.info("%s: %s", share_id, outcome)
    return 1 if any(o in (FAILED, REJECTED_NOW) for o in outcomes.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
