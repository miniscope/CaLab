"""Tests for python/scripts/backup_shares.py (the lab server's pull of CaLab shares).

The script is not part of the calab package, so it is loaded from its path.
HTTP goes through a fake opener that plays the ``share`` edge function's
ingest actions and the presigned R2 GETs.
"""

from __future__ import annotations

import fcntl
import hashlib
import importlib.util
import io
import json
import stat
import sys
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load_script() -> Any:
    path = ROOT / "scripts" / "backup_shares.py"
    spec = importlib.util.spec_from_file_location("backup_shares", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


bs = _load_script()

ID_A = "11111111-1111-4111-8111-111111111111"
ID_B = "22222222-2222-4222-8222-222222222222"
USER = "44444444-4444-4444-8444-444444444444"
OTHER_USER = "33333333-3333-4333-8333-333333333333"
ENDPOINT = "https://proj.supabase.test/functions/v1/share"
R2 = "https://r2.test/shares/"


# ---------------------------------------------------------------------------
# Fake backend
# ---------------------------------------------------------------------------


class FakeResponse(io.BytesIO):
    def __init__(self, body: bytes, headers: dict[str, str] | None = None) -> None:
        super().__init__(body)
        self.status = 200
        self.headers = headers or {}

    def __enter__(self) -> FakeResponse:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FakeBackend:
    """Plays the share edge function's ingest actions and the presigned R2 GETs."""

    def __init__(self) -> None:
        self.pull: list[dict[str, Any]] = []
        self.promote: list[dict[str, Any]] = []
        self.remove: list[dict[str, Any]] = []
        #: (share id, file name) -> bytes served by R2.
        self.objects: dict[tuple[str, str], bytes] = {}
        self.done: list[str] = []
        #: share id -> the ``reviewed`` of its last ingest_done.
        self.done_reviewed: dict[str, bool] = {}
        self.removed: list[str] = []
        self.downloads: list[tuple[str, str]] = []
        self.calls: list[dict[str, Any]] = []
        self.fail_downloads = False
        self.fail_done = False
        #: The x-ingest-token the function accepts.
        self.token = "tok"
        #: Shares per ``ingest_list`` page; None: one answer without ``next_cursor``,
        #: as an edge function that does not page gives it.
        self.page_size: int | None = None

    def add(
        self,
        share_id: str,
        files: dict[str, bytes],
        user_id: Any = USER,
        reviewed: bool = True,
        **over: Any,
    ) -> dict[str, Any]:
        """A finished share in R2, listed in ``pull`` (approved unless ``reviewed`` is false)."""
        for name, data in files.items():
            self.objects[(share_id, name)] = data
        row = {
            "id": share_id,
            "user_id": user_id,
            "files": [
                {"name": n, "bytes": len(b), "sha256": sha(b), "kind": "raw-imaging"}
                for n, b in files.items()
            ],
            "reviewed": reviewed,
            **over,
        }
        self.pull.append(row)
        return row

    def __call__(self, req: urllib.request.Request) -> FakeResponse:
        url = req.full_url
        if url == ENDPOINT:
            assert req.get_method() == "POST"
            headers = {k.lower(): v for k, v in req.header_items()}
            assert headers["x-ingest-token"] == self.token
            # The ingest token is the only credential: no Supabase key goes along.
            assert "apikey" not in headers
            assert "authorization" not in headers
            body = json.loads(req.data)
            self.calls.append(body)
            return FakeResponse(json.dumps(self.answer(body)).encode())
        assert url.startswith(R2), url
        assert req.get_method() == "GET"
        assert req.get_header("X-test") == "1"
        share_id, name = urllib.request.unquote(url[len(R2) :]).split("/")
        if self.fail_downloads:
            raise urllib.error.URLError("connection reset")
        self.downloads.append((share_id, name))
        return FakeResponse(self.objects[(share_id, name)])

    def answer(self, body: dict[str, Any]) -> dict[str, Any]:
        action = body["action"]
        if action == "ingest_list":
            if self.page_size is None:
                assert "cursor" not in body
                return {"pull": self.pull, "promote": self.promote, "remove": self.remove}
            return self.page(body.get("cursor"))
        if action == "ingest_download_url":
            url = R2 + f"{body['share_id']}/{urllib.request.quote(body['name'])}"
            request = {"url": url, "method": "GET", "headers": {"X-Test": "1"}, "expires_in": 3600}
            return {"request": request}
        if action == "ingest_done":
            if self.fail_done:
                raise urllib.error.HTTPError(ENDPOINT, 503, "busy", {}, io.BytesIO(b"{}"))
            assert isinstance(body["reviewed"], bool)
            self.done.append(body["share_id"])
            self.done_reviewed[body["share_id"]] = body["reviewed"]
            return {}
        if action == "ingest_removed":
            self.removed.append(body["share_id"])
            return {}
        raise AssertionError(action)

    def page(self, cursor: str | None) -> dict[str, Any]:
        """A page of the shares still to pull, after the share id in ``cursor``.

        Like the edge function: confirmed shares leave the list, and only the
        first page carries ``promote`` and ``remove``.
        """
        assert self.page_size is not None
        pending = [r for r in self.pull if r["id"] not in self.done]
        if cursor is not None:
            assert cursor.startswith("after:")
            ids = [r["id"] for r in self.pull]
            pending = [r for r in pending if ids.index(r["id"]) > ids.index(cursor[6:])]
        rows = pending[: self.page_size]
        more = len(pending) > self.page_size
        first = cursor is None
        return {
            "pull": rows,
            "promote": self.promote if first else [],
            "remove": self.remove if first else [],
            "next_cursor": f"after:{rows[-1]['id']}" if more else None,
        }


@pytest.fixture
def backend() -> FakeBackend:
    return FakeBackend()


@pytest.fixture
def dest(tmp_path: Path) -> Path:
    d = tmp_path / "calab_data"
    d.mkdir()
    return d


@pytest.fixture(autouse=True)
def _token(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("INGEST_TOKEN", "tok")
    monkeypatch.delenv("SHARE_INGEST_TOKEN", raising=False)


@pytest.fixture(autouse=True)
def _writable_cleanup(tmp_path: Path) -> Any:
    """Read-only folders would make pytest's tmp_path cleanup fail."""
    yield
    for p in tmp_path.rglob("*"):
        if p.is_dir() and not p.is_symlink():
            p.chmod(0o755)


def run_main(backend: FakeBackend, dest: Path, *extra: str) -> int:
    """Run the script; the free-space floor is off unless ``extra`` sets it."""
    args = ["--dest", str(dest), "--supabase-url", "https://proj.supabase.test"]
    if "--min-free-gb" not in extra:
        args += ["--min-free-gb", "0"]
    return bs.main(args + list(extra), opener=backend)


def reason(dest: Path, share_id: str) -> str:
    return (dest / ".rejected" / share_id / "reason.txt").read_text()


def assert_rejected(backend: FakeBackend, dest: Path, share_id: str) -> None:
    assert not (dest / USER / share_id).exists()
    assert not (dest / ".incoming" / share_id).exists()
    assert (dest / ".rejected" / share_id / ".share.json").exists()
    assert share_id not in backend.done


def mode(p: Path) -> int:
    return stat.S_IMODE(p.stat().st_mode)


# ---------------------------------------------------------------------------
# Happy path
# ---------------------------------------------------------------------------


def test_single_file_backed_up_read_only(backend: FakeBackend, dest: Path) -> None:
    row = backend.add(ID_A, {"session 1.avi": b"frames" * 1000})

    assert run_main(backend, dest) == 0

    final = dest / USER / ID_A
    assert (final / "session 1.avi").read_bytes() == b"frames" * 1000
    stored = json.loads((final / ".share.json").read_text())
    assert stored == {k: v for k, v in row.items() if k != "reviewed"}
    assert mode(final) == 0o555
    assert all(mode(p) == 0o444 for p in final.iterdir())
    assert backend.done == [ID_A]
    assert backend.done_reviewed == {ID_A: True}
    assert list((dest / ".incoming").iterdir()) == []
    assert not (dest / ".rejected").exists()


def test_multi_file_streams_in_blocks(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bs, "BLOCK_BYTES", 7)  # many blocks per file
    files = {
        "frames-0000.calaraw.gz": bytes(range(256)) * 3,
        "behavior_tracking.csv": b"t,x,y\n0,1,2\n",
        "empty.txt": b"",
    }
    backend.add(ID_A, files)

    assert run_main(backend, dest) == 0

    final = dest / USER / ID_A
    for name, data in files.items():
        assert (final / name).read_bytes() == data
    assert sorted(n for _, n in backend.downloads) == sorted(files)
    assert backend.done == [ID_A]


def test_share_goes_to_its_uploader_folder(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.csv": b"1,2\n"}, user_id=OTHER_USER)

    assert run_main(backend, dest) == 0

    assert (dest / OTHER_USER / ID_A / "a.csv").read_bytes() == b"1,2\n"
    assert not (dest / USER).exists()
    assert backend.done == [ID_A]


# ---------------------------------------------------------------------------
# Rejections
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("delta", [+1, -1])
def test_size_mismatch_is_rejected(backend: FakeBackend, dest: Path, delta: int) -> None:
    backend.add(ID_A, {"a.bin": b"abcdef", "b.bin": b"ghij"})
    data = backend.objects[(ID_A, "b.bin")]
    backend.objects[(ID_A, "b.bin")] = data + b"\0" if delta > 0 else data[:-1]

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert "b.bin" in reason(dest, ID_A)
    assert ("larger" in reason(dest, ID_A)) == (delta > 0)


def test_hash_mismatch_is_rejected(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abcdef"})
    backend.objects[(ID_A, "a.bin")] = b"abcdeX"  # same size, other content

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert "SHA-256" in reason(dest, ID_A)
    # The download is kept for inspection, and a later run does not retry it.
    assert (dest / ".rejected" / ID_A / "a.bin").read_bytes() == b"abcdeX"
    backend.downloads.clear()
    assert run_main(backend, dest) == 0
    assert backend.downloads == []
    assert backend.done == []


@pytest.mark.parametrize(
    "name",
    [
        "../escape.txt",
        ".hidden",
        "a/b.txt",
        "",
        "x" * 201,
        "bad\nname",
        "ü.txt",
        "a;rm.txt",
        # `$` would let a trailing newline through.
        "trailing.txt\n",
    ],
)
def test_bad_file_name_is_rejected_before_download(
    backend: FakeBackend, dest: Path, name: str
) -> None:
    backend.add(ID_A, {"ok.txt": b"1", name: b"2"})

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert backend.downloads == []
    assert "bad file name" in reason(dest, ID_A)
    assert not (dest.parent / "escape.txt").exists()


@pytest.mark.parametrize("name", ["-rf.txt", " lead.txt", "_under.txt"])
def test_stored_name_outside_the_upload_rule_is_pulled(
    backend: FakeBackend, dest: Path, name: str
) -> None:
    backend.add(ID_A, {name: b"data"})

    assert run_main(backend, dest) == 0

    assert backend.done == [ID_A]
    assert (dest / USER / ID_A / name).read_bytes() == b"data"


def test_duplicate_names_are_rejected(backend: FakeBackend, dest: Path) -> None:
    row = backend.add(ID_A, {"a.txt": b"1"})
    row["files"].append(dict(row["files"][0]))

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert "duplicate" in reason(dest, ID_A)


@pytest.mark.parametrize(
    ("field", "value", "why"),
    [
        ("user_id", "../../etc", "user_id"),
        ("user_id", USER + "\n", "user_id"),
        ("user_id", 5, "user_id"),
        ("user_id", None, "user_id"),
        ("files", [], "no files"),
    ],
)
def test_bad_row_fields_are_rejected(
    backend: FakeBackend, dest: Path, field: str, value: Any, why: str
) -> None:
    row = backend.add(ID_A, {"a.txt": b"1"})
    row[field] = value

    assert run_main(backend, dest) == 1

    assert why in reason(dest, ID_A)
    assert backend.downloads == []
    assert backend.done == []


@pytest.mark.parametrize(
    "bad", ["../x", "not-a-uuid", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", 42, ID_A + "\n"]
)
def test_malformed_share_id_is_skipped(backend: FakeBackend, dest: Path, bad: Any) -> None:
    backend.add(bad, {"a.txt": b"1"})
    backend.remove.append({"id": bad, "user_id": USER})

    assert run_main(backend, dest) == 1

    assert backend.downloads == []
    assert backend.done == backend.removed == []
    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


@pytest.mark.parametrize("bad", ["abc", "ab" * 32 + "\n"])
def test_bad_declared_sha_is_rejected(backend: FakeBackend, dest: Path, bad: str) -> None:
    row = backend.add(ID_A, {"a.txt": b"1"})
    row["files"][0]["sha256"] = bad

    assert run_main(backend, dest) == 1

    assert "sha256" in reason(dest, ID_A)
    assert backend.downloads == []


def test_rejection_does_not_stop_the_next_share(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.objects[(ID_A, "a.bin")] = b"abX"
    backend.add(ID_B, {"b.bin": b"def"})

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert (dest / USER / ID_B / "b.bin").exists()
    assert backend.done == [ID_B]


# ---------------------------------------------------------------------------
# Resume and retries
# ---------------------------------------------------------------------------


def test_complete_share_on_disk_is_only_marked_done(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc", "b.bin": b"defg"})
    backend.fail_done = True
    assert run_main(backend, dest) == 1  # stored, but ingest_done failed
    assert (dest / USER / ID_A / "b.bin").exists()
    assert backend.done == []

    backend.fail_done = False
    backend.downloads.clear()
    assert run_main(backend, dest) == 0

    assert backend.downloads == []
    assert backend.done == [ID_A]


def test_incomplete_share_on_disk_is_not_marked_done(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc", "b.bin": b"defg"})
    final = dest / USER / ID_A
    final.mkdir(parents=True)
    (final / "a.bin").write_bytes(b"abc")
    (final / "b.bin").write_bytes(b"deXg")  # right size, wrong content

    assert run_main(backend, dest) == 1

    assert backend.done == []
    assert backend.downloads == []
    assert (final / "b.bin").read_bytes() == b"deXg"  # left for a human


def test_crash_before_chmod_is_locked_down_on_resume(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    final = dest / USER / ID_A
    final.mkdir(parents=True)
    (final / "a.bin").write_bytes(b"abc")

    assert run_main(backend, dest) == 0

    assert mode(final) == 0o555
    assert mode(final / "a.bin") == 0o444
    assert backend.done == [ID_A]


def test_network_failure_is_retried_not_rejected(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.fail_downloads = True

    assert run_main(backend, dest) == 1

    assert not (dest / USER / ID_A).exists()
    assert not (dest / ".rejected" / ID_A).exists()
    assert not (dest / ".incoming" / ID_A).exists()
    assert backend.done == []

    backend.fail_downloads = False
    assert run_main(backend, dest) == 0
    assert backend.done == [ID_A]


def test_leftover_incoming_is_replaced(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    stale = dest / ".incoming" / ID_A
    stale.mkdir(parents=True)
    (stale / "a.bin").write_bytes(b"partial")

    assert run_main(backend, dest) == 0
    assert (dest / USER / ID_A / "a.bin").read_bytes() == b"abc"


# ---------------------------------------------------------------------------
# Unreviewed shares
# ---------------------------------------------------------------------------


def test_unreviewed_share_is_pulled_apart_from_the_reviewed_ones(
    backend: FakeBackend, dest: Path
) -> None:
    backend.add(ID_A, {"a.avi": b"frames"}, reviewed=False)
    backend.add(ID_B, {"b.avi": b"more"})

    assert run_main(backend, dest) == 0

    waiting = dest / "unreviewed" / USER / ID_A
    assert (waiting / "a.avi").read_bytes() == b"frames"
    assert mode(waiting) == 0o555
    assert mode(waiting / "a.avi") == 0o444
    assert "reviewed" not in json.loads((waiting / ".share.json").read_text())
    assert not (dest / USER / ID_A).exists()
    assert (dest / USER / ID_B / "b.avi").exists()
    assert backend.done_reviewed == {ID_A: False, ID_B: True}


def test_approved_after_its_pull_moves_to_the_reviewed_shares(
    backend: FakeBackend, dest: Path
) -> None:
    backend.add(ID_A, {"a.avi": b"frames"}, reviewed=False)
    assert run_main(backend, dest) == 0
    backend.pull.clear()
    backend.downloads.clear()

    backend.promote = [{"id": ID_A, "user_id": USER}]
    assert run_main(backend, dest) == 0

    final = dest / USER / ID_A
    assert (final / "a.avi").read_bytes() == b"frames"
    assert mode(final) == 0o555
    assert not (dest / "unreviewed" / USER).exists()  # the emptied uploader folder goes too
    assert backend.downloads == []  # R2 no longer has it: a move, not a download
    assert backend.done == [ID_A, ID_A]
    assert backend.done_reviewed == {ID_A: True}
    # A run that could not confirm the move confirms it the next time.
    assert run_main(backend, dest) == 0
    assert (final / "a.avi").exists()


def test_promote_without_a_copy_fails_and_confirms_nothing(
    backend: FakeBackend, dest: Path
) -> None:
    backend.promote = [{"id": ID_A, "user_id": USER}, {"id": "nope", "user_id": USER}]

    assert run_main(backend, dest) == 1

    assert backend.done == []
    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


def test_approved_before_its_pull_was_confirmed_is_moved_and_confirmed(
    backend: FakeBackend, dest: Path
) -> None:
    row = backend.add(ID_A, {"a.avi": b"frames"}, reviewed=False)
    backend.fail_done = True
    assert run_main(backend, dest) == 1  # stored unreviewed, not confirmed
    backend.fail_done = False
    backend.downloads.clear()

    row["reviewed"] = True  # approved meanwhile: still listed in `pull`
    assert run_main(backend, dest) == 0

    assert (dest / USER / ID_A / "a.avi").read_bytes() == b"frames"
    assert not (dest / "unreviewed" / USER / ID_A).exists()
    assert backend.downloads == []
    assert backend.done_reviewed == {ID_A: True}


def test_rejected_share_is_removed_from_the_unreviewed_shares(
    backend: FakeBackend, dest: Path
) -> None:
    backend.add(ID_A, {"a.avi": b"frames"}, reviewed=False)
    assert run_main(backend, dest) == 0
    backend.pull.clear()

    backend.remove = [{"id": ID_A, "user_id": USER}]
    assert run_main(backend, dest) == 0

    assert not (dest / "unreviewed" / USER / ID_A).exists()
    assert backend.removed == [ID_A]


def test_removal_without_user_id_searches_the_unreviewed_shares_too(
    backend: FakeBackend, dest: Path
) -> None:
    backend.add(ID_A, {"a.avi": b"frames"}, reviewed=False)
    assert run_main(backend, dest) == 0
    backend.pull.clear()

    backend.remove = [{"id": ID_A}]
    assert run_main(backend, dest) == 0

    assert not (dest / "unreviewed" / USER / ID_A).exists()
    assert backend.removed == [ID_A]


# ---------------------------------------------------------------------------
# Checks before R2 lets go of a share
# ---------------------------------------------------------------------------


def test_a_file_that_reads_back_wrong_is_rejected(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend.add(ID_A, {"a.bin": b"abcdef"})
    monkeypatch.setattr(bs, "sha256_file", lambda path: "0" * 64)  # the disk returns other bytes

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert "read back from disk" in reason(dest, ID_A)


def test_share_stays_in_r2_when_the_disk_would_fall_below_its_floor(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gib = 1024**3
    backend.add(ID_A, {"a.bin": b"abc"})
    monkeypatch.setattr(bs.shutil, "disk_usage", lambda path: SimpleNamespace(free=10 * gib))

    assert run_main(backend, dest, "--min-free-gb", "10") == 1  # 10 GiB free minus 3 bytes

    assert backend.downloads == []
    assert backend.done == []
    assert not (dest / USER).exists()
    assert not (dest / ".rejected").exists()  # retried once there is room

    assert run_main(backend, dest, "--min-free-gb", "9.5") == 0
    assert backend.done == [ID_A]


def test_min_free_gb_from_env_and_default(monkeypatch: pytest.MonkeyPatch) -> None:
    assert bs.parse_args([]).min_free_gb == 50
    monkeypatch.setenv("CALAB_SHARES_MIN_FREE_GB", "200")
    assert bs.parse_args([]).min_free_gb == 200
    with pytest.raises(SystemExit):
        bs.parse_args(["--min-free-gb", "-1"])


def test_an_older_edge_function_is_a_failed_run_not_a_crash(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(backend, "answer", lambda body: {"approved": [], "deleted": []})

    assert run_main(backend, dest) == 1

    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


# ---------------------------------------------------------------------------
# The pull list in pages
# ---------------------------------------------------------------------------

ID_C = "66666666-6666-4666-8666-666666666666"


def list_calls(backend: FakeBackend) -> list[str | None]:
    """The ``cursor`` of every ``ingest_list`` call, in order."""
    return [c.get("cursor") for c in backend.calls if c["action"] == "ingest_list"]


def test_follows_the_cursor_until_the_list_ends(backend: FakeBackend, dest: Path) -> None:
    backend.page_size = 1
    for share_id, name in ((ID_A, "a.bin"), (ID_B, "b.bin"), (ID_C, "c.bin")):
        backend.add(share_id, {name: name.encode()})
    gone = "55555555-5555-4555-8555-555555555555"
    (dest / USER / gone).mkdir(parents=True)
    backend.remove = [{"id": gone, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert backend.done == [ID_A, ID_B, ID_C]
    assert backend.removed == [gone]
    assert list_calls(backend) == [None, f"after:{ID_A}", f"after:{ID_B}"]
    # A page is worked off before the next is asked for.
    assert [c["action"] for c in backend.calls][:6] == [
        "ingest_list",
        "ingest_removed",
        "ingest_download_url",
        "ingest_done",
        "ingest_list",
        "ingest_download_url",
    ]


def test_a_share_stuck_on_the_first_page_does_not_keep_the_later_pages_waiting(
    backend: FakeBackend, dest: Path
) -> None:
    backend.page_size = 1
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.objects[(ID_A, "a.bin")] = b"abX"  # never verifies
    backend.add(ID_B, {"b.bin": b"def"})
    backend.add(ID_C, {"c.bin": b"ghi"})

    assert run_main(backend, dest) == 1
    assert_rejected(backend, dest, ID_A)
    assert backend.done == [ID_B, ID_C]

    # The next run meets the stuck share again and still reaches the end.
    backend.add("77777777-7777-4777-8777-777777777777", {"d.bin": b"jkl"})
    assert run_main(backend, dest) == 0
    assert backend.done[-1] == "77777777-7777-4777-8777-777777777777"


def test_an_answer_without_next_cursor_is_the_whole_list(backend: FakeBackend, dest: Path) -> None:
    """An edge function that does not page: one call, and no cursor is ever sent."""
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.add(ID_B, {"b.bin": b"def"})

    assert run_main(backend, dest) == 0

    assert backend.done == [ID_A, ID_B]
    assert list_calls(backend) == [None]
    assert "cursor" not in backend.calls[0]


def test_a_later_page_that_fails_keeps_what_was_pulled(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend.page_size = 1
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.add(ID_B, {"b.bin": b"def"})
    page = backend.page

    def second_page_down(cursor: str | None) -> dict[str, Any]:
        if cursor is not None:
            raise urllib.error.HTTPError(ENDPOINT, 500, "down", {}, io.BytesIO(b"{}"))
        return page(cursor)

    monkeypatch.setattr(backend, "page", second_page_down)

    assert run_main(backend, dest) == 1

    assert backend.done == [ID_A]
    assert (dest / USER / ID_A / "a.bin").exists()
    assert not (dest / USER / ID_B).exists()


@pytest.mark.parametrize("cursor", [5, "", "x" * 201, ["a"]])
def test_a_malformed_next_cursor_fails_the_run(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch, cursor: Any
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    monkeypatch.setattr(
        backend,
        "page",
        lambda _cursor: {"pull": backend.pull, "promote": [], "remove": [], "next_cursor": cursor},
    )
    backend.page_size = 1

    assert run_main(backend, dest) == 1

    assert backend.downloads == []
    assert list_calls(backend) == [None]


def test_a_cursor_that_repeats_ends_the_run(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    monkeypatch.setattr(
        backend,
        "page",
        lambda _cursor: {"pull": backend.pull, "promote": [], "remove": [], "next_cursor": "same"},
    )
    backend.page_size = 1

    assert run_main(backend, dest) == 1

    assert list_calls(backend) == [None, "same"]
    # Listed twice, downloaded once: the second time it is found on disk.
    assert backend.downloads == [(ID_A, "a.bin")]


# ---------------------------------------------------------------------------
# Deleted and rejected shares
# ---------------------------------------------------------------------------


def test_deleted_share_is_removed_and_confirmed(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.add(ID_B, {"b.bin": b"def"}, user_id=OTHER_USER)
    assert run_main(backend, dest) == 0
    assert mode(dest / USER / ID_A) == 0o555

    backend.pull.clear()
    backend.remove = [
        {"id": ID_A, "user_id": USER},
        {"id": ID_B, "user_id": OTHER_USER},
    ]
    assert run_main(backend, dest) == 0

    assert not (dest / USER / ID_A).exists()
    assert not (dest / OTHER_USER / ID_B).exists()
    assert (dest / USER).is_dir()  # the uploader folder itself stays
    assert backend.removed == [ID_A, ID_B]


def test_deleted_share_goes_straight_to_its_owner_folder(backend: FakeBackend, dest: Path) -> None:
    for owner in (USER, OTHER_USER):
        (dest / owner / ID_A).mkdir(parents=True)
    backend.remove = [{"id": ID_A, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert not (dest / USER / ID_A).exists()
    # Only the owner named by the row is touched, no search across folders.
    assert (dest / OTHER_USER / ID_A).is_dir()
    assert backend.removed == [ID_A]


@pytest.mark.parametrize("user_id", [None, "../root"])
def test_deleted_share_without_user_id_is_searched(
    backend: FakeBackend, dest: Path, user_id: Any
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    assert run_main(backend, dest) == 0
    assert (dest / USER / ID_A).is_dir()

    backend.pull.clear()
    entry: dict[str, Any] = {"id": ID_A}
    if user_id is not None:
        entry["user_id"] = user_id
    backend.remove = [entry]
    assert run_main(backend, dest) == 0

    assert not (dest / USER / ID_A).exists()
    assert backend.removed == [ID_A]


def test_deleted_share_never_backed_up_is_just_confirmed(backend: FakeBackend, dest: Path) -> None:
    backend.remove = [{"id": ID_A, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert backend.removed == [ID_A]
    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


def test_deleted_share_also_drops_rejected_copy(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.objects[(ID_A, "a.bin")] = b"abX"
    assert run_main(backend, dest) == 1
    assert (dest / ".rejected" / ID_A).is_dir()

    backend.pull.clear()
    backend.remove = [{"id": ID_A, "user_id": USER}]
    assert run_main(backend, dest) == 0

    assert not (dest / ".rejected" / ID_A).exists()
    assert backend.removed == [ID_A]


def test_removal_never_follows_a_symlink_out_of_dest(
    backend: FakeBackend, dest: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "precious"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep")
    (dest / USER).mkdir()
    (dest / USER / ID_A).symlink_to(outside)
    backend.remove = [{"id": ID_A, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert (outside / "keep.txt").read_text() == "keep"
    assert not (dest / USER / ID_A).is_symlink()


def test_inside_guard() -> None:
    root = Path("/srv/data")
    assert bs.inside(root, root / USER / ID_A)
    assert not bs.inside(root, root)
    assert not bs.inside(root, root / ".." / "etc")
    assert not bs.inside(root, Path("/srv/data2/x"))
    with pytest.raises(RuntimeError):
        bs.remove_tree(root, Path("/etc"))


# ---------------------------------------------------------------------------
# Dry run, lock and configuration
# ---------------------------------------------------------------------------


def test_dry_run_writes_nothing(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.add(ID_B, {"b.bin": b"def"})
    (dest / USER / ID_B).mkdir(parents=True)  # on disk: dry run must not mark it done
    gone = "55555555-5555-4555-8555-555555555555"
    (dest / USER / gone).mkdir()
    backend.remove = [{"id": gone, "user_id": USER}]

    assert run_main(backend, dest, "--dry-run") == 0

    assert backend.downloads == []
    assert backend.done == backend.removed == []
    assert [c["action"] for c in backend.calls] == ["ingest_list"]
    assert sorted(p.name for p in dest.iterdir()) == sorted([USER, ".backup.lock"])
    assert sorted(p.name for p in (dest / USER).iterdir()) == sorted([ID_B, gone])


def test_lock_held_exits_without_calls(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    with (dest / ".backup.lock").open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert run_main(backend, dest) == 0
        fcntl.flock(f, fcntl.LOCK_UN)

    assert backend.calls == []
    assert not (dest / USER).exists()


def test_missing_token_exits_2(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("INGEST_TOKEN")
    assert run_main(backend, dest) == 2
    assert backend.calls == []


def test_the_share_token_is_sent_when_set_else_the_shared_one(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    assert run_main(backend, dest, "--dry-run") == 0  # INGEST_TOKEN alone

    monkeypatch.setenv("SHARE_INGEST_TOKEN", "share-tok")
    backend.token = "share-tok"
    assert run_main(backend, dest, "--dry-run") == 0

    monkeypatch.delenv("INGEST_TOKEN")
    assert run_main(backend, dest) == 0
    assert backend.done == [ID_A]


def test_dest_from_env(monkeypatch: pytest.MonkeyPatch, dest: Path) -> None:
    monkeypatch.setenv("CALAB_SHARES_DEST", str(dest))
    assert bs.parse_args([]).dest == dest
    monkeypatch.delenv("CALAB_SHARES_DEST")
    assert bs.parse_args([]).dest == Path("/mnt/data_1/mbrosch/calab_data")


def test_non_https_download_url_is_retried(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    answer = backend.answer

    def plain_http(body: dict[str, Any]) -> dict[str, Any]:
        out = answer(body)
        if body["action"] == "ingest_download_url":
            out["request"]["url"] = out["request"]["url"].replace("https://", "http://")
        return out

    monkeypatch.setattr(backend, "answer", plain_http)

    assert run_main(backend, dest) == 1

    assert backend.downloads == []
    assert not (dest / ".rejected" / ID_A).exists()
    assert backend.done == []
