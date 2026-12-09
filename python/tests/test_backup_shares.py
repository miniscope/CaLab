"""Tests for python/scripts/backup_shares.py (CaLab shares, package F).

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
LAB = "33333333-3333-4333-8333-333333333333"
USER = "44444444-4444-4444-8444-444444444444"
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
        self.approved: list[dict[str, Any]] = []
        self.deleted: list[dict[str, Any]] = []
        #: (share id, file name) -> bytes served by R2.
        self.objects: dict[tuple[str, str], bytes] = {}
        self.done: list[str] = []
        self.removed: list[str] = []
        self.downloads: list[tuple[str, str]] = []
        self.calls: list[dict[str, Any]] = []
        self.fail_downloads = False
        self.fail_done = False

    def add(
        self, share_id: str, files: dict[str, bytes], lab_id: str | None = LAB, **over: Any
    ) -> dict[str, Any]:
        for name, data in files.items():
            self.objects[(share_id, name)] = data
        row = {
            "id": share_id,
            "lab_id": lab_id,
            "lab_name": "Aharoni lab" if lab_id else None,
            "user_id": USER,
            "files": [
                {"name": n, "bytes": len(b), "sha256": sha(b), "kind": "raw-imaging"}
                for n, b in files.items()
            ],
            **over,
        }
        self.approved.append(row)
        return row

    def __call__(self, req: urllib.request.Request) -> FakeResponse:
        url = req.full_url
        if url == ENDPOINT:
            assert req.get_method() == "POST"
            headers = {k.lower(): v for k, v in req.header_items()}
            assert headers["x-ingest-token"] == "tok"
            assert headers["apikey"] == "anon"
            assert headers["authorization"] == "Bearer anon"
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
            return {"approved": self.approved, "deleted": self.deleted}
        if action == "ingest_download_url":
            url = R2 + f"{body['share_id']}/{urllib.request.quote(body['name'])}"
            request = {"url": url, "method": "GET", "headers": {"X-Test": "1"}, "expires_in": 3600}
            return {"request": request}
        if action == "ingest_done":
            if self.fail_done:
                raise urllib.error.HTTPError(ENDPOINT, 503, "busy", {}, io.BytesIO(b"{}"))
            self.done.append(body["share_id"])
            return {}
        if action == "ingest_removed":
            self.removed.append(body["share_id"])
            return {}
        raise AssertionError(action)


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


@pytest.fixture(autouse=True)
def _writable_cleanup(tmp_path: Path) -> Any:
    """Read-only folders would make pytest's tmp_path cleanup fail."""
    yield
    for p in tmp_path.rglob("*"):
        if p.is_dir() and not p.is_symlink():
            p.chmod(0o755)


def run_main(backend: FakeBackend, dest: Path, *extra: str) -> int:
    return bs.main(
        ["--dest", str(dest), "--supabase-url", "https://proj.supabase.test", "--anon-key", "anon"]
        + list(extra),
        opener=backend,
    )


def reason(dest: Path, share_id: str) -> str:
    return (dest / ".rejected" / share_id / "reason.txt").read_text()


def assert_rejected(backend: FakeBackend, dest: Path, share_id: str) -> None:
    assert not (dest / LAB / share_id).exists()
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

    final = dest / LAB / ID_A
    assert (final / "session 1.avi").read_bytes() == b"frames" * 1000
    assert json.loads((final / ".share.json").read_text()) == row
    assert mode(final) == 0o555
    assert all(mode(p) == 0o444 for p in final.iterdir())
    assert backend.done == [ID_A]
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

    final = dest / LAB / ID_A
    for name, data in files.items():
        assert (final / name).read_bytes() == data
    assert sorted(n for _, n in backend.downloads) == sorted(files)
    assert backend.done == [ID_A]


def test_personal_share_goes_to_personal_folder(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.csv": b"1,2\n"}, lab_id=None)

    assert run_main(backend, dest) == 0

    assert (dest / f"personal-{USER}" / ID_A / "a.csv").read_bytes() == b"1,2\n"
    assert not (dest / LAB).exists()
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
    ["../escape.txt", ".hidden", "a/b.txt", "", "x" * 201, "bad\nname", "ü.txt", "a;rm.txt"],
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


def test_duplicate_names_are_rejected(backend: FakeBackend, dest: Path) -> None:
    row = backend.add(ID_A, {"a.txt": b"1"})
    row["files"].append(dict(row["files"][0]))

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert "duplicate" in reason(dest, ID_A)


@pytest.mark.parametrize(
    ("field", "value", "why"),
    [
        ("lab_id", "../../etc", "lab_id"),
        ("lab_id", 5, "lab_id"),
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


def test_personal_share_needs_a_valid_user_id(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.txt": b"1"}, lab_id=None, user_id="../root")

    assert run_main(backend, dest) == 1

    assert "user_id" in reason(dest, ID_A)
    assert backend.downloads == []


@pytest.mark.parametrize("bad", ["../x", "not-a-uuid", "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", 42])
def test_malformed_share_id_is_skipped(backend: FakeBackend, dest: Path, bad: Any) -> None:
    backend.add(bad, {"a.txt": b"1"})
    backend.deleted.append({"id": bad, "lab_id": None})

    assert run_main(backend, dest) == 1

    assert backend.downloads == []
    assert backend.done == backend.removed == []
    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


def test_bad_declared_sha_is_rejected(backend: FakeBackend, dest: Path) -> None:
    row = backend.add(ID_A, {"a.txt": b"1"})
    row["files"][0]["sha256"] = "abc"

    assert run_main(backend, dest) == 1

    assert "sha256" in reason(dest, ID_A)
    assert backend.downloads == []


def test_rejection_does_not_stop_the_next_share(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.objects[(ID_A, "a.bin")] = b"abX"
    backend.add(ID_B, {"b.bin": b"def"})

    assert run_main(backend, dest) == 1

    assert_rejected(backend, dest, ID_A)
    assert (dest / LAB / ID_B / "b.bin").exists()
    assert backend.done == [ID_B]


# ---------------------------------------------------------------------------
# Resume and retries
# ---------------------------------------------------------------------------


def test_complete_share_on_disk_is_only_marked_done(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc", "b.bin": b"defg"})
    backend.fail_done = True
    assert run_main(backend, dest) == 1  # stored, but ingest_done failed
    assert (dest / LAB / ID_A / "b.bin").exists()
    assert backend.done == []

    backend.fail_done = False
    backend.downloads.clear()
    assert run_main(backend, dest) == 0

    assert backend.downloads == []
    assert backend.done == [ID_A]


def test_incomplete_share_on_disk_is_not_marked_done(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc", "b.bin": b"defg"})
    final = dest / LAB / ID_A
    final.mkdir(parents=True)
    (final / "a.bin").write_bytes(b"abc")
    (final / "b.bin").write_bytes(b"deXg")  # right size, wrong content

    assert run_main(backend, dest) == 1

    assert backend.done == []
    assert backend.downloads == []
    assert (final / "b.bin").read_bytes() == b"deXg"  # left for a human


def test_crash_before_chmod_is_locked_down_on_resume(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    final = dest / LAB / ID_A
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

    assert not (dest / LAB / ID_A).exists()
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
    assert (dest / LAB / ID_A / "a.bin").read_bytes() == b"abc"


# ---------------------------------------------------------------------------
# Deleted shares
# ---------------------------------------------------------------------------


def test_deleted_share_is_removed_and_confirmed(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.add(ID_B, {"b.bin": b"def"}, lab_id=None)
    assert run_main(backend, dest) == 0
    assert mode(dest / LAB / ID_A) == 0o555

    backend.approved.clear()
    backend.deleted = [
        {"id": ID_A, "lab_id": LAB, "user_id": USER},
        {"id": ID_B, "lab_id": None, "user_id": USER},
    ]
    assert run_main(backend, dest) == 0

    assert not (dest / LAB / ID_A).exists()
    assert not (dest / f"personal-{USER}" / ID_B).exists()
    assert (dest / LAB).is_dir()  # the lab folder itself stays
    assert backend.removed == [ID_A, ID_B]


def test_deleted_share_goes_straight_to_its_owner_folder(backend: FakeBackend, dest: Path) -> None:
    other = "66666666-6666-4666-8666-666666666666"
    for owner in (LAB, f"personal-{USER}", other):
        (dest / owner / ID_A).mkdir(parents=True)
    backend.deleted = [{"id": ID_A, "lab_id": None, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert not (dest / f"personal-{USER}" / ID_A).exists()
    # Only the owner named by the row is touched, no search across folders.
    assert (dest / LAB / ID_A).is_dir()
    assert (dest / other / ID_A).is_dir()
    assert backend.removed == [ID_A]


@pytest.mark.parametrize("user_id", [None, "../root"])
def test_deleted_personal_share_without_user_id_is_searched(
    backend: FakeBackend, dest: Path, user_id: Any
) -> None:
    backend.add(ID_A, {"a.bin": b"abc"}, lab_id=None)
    assert run_main(backend, dest) == 0
    assert (dest / f"personal-{USER}" / ID_A).is_dir()

    backend.approved.clear()
    entry: dict[str, Any] = {"id": ID_A, "lab_id": None}
    if user_id is not None:
        entry["user_id"] = user_id
    backend.deleted = [entry]
    assert run_main(backend, dest) == 0

    assert not (dest / f"personal-{USER}" / ID_A).exists()
    assert backend.removed == [ID_A]


def test_deleted_share_never_backed_up_is_just_confirmed(backend: FakeBackend, dest: Path) -> None:
    backend.deleted = [{"id": ID_A, "lab_id": LAB, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert backend.removed == [ID_A]
    assert sorted(p.name for p in dest.iterdir()) == [".backup.lock"]


def test_deleted_share_also_drops_rejected_copy(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    backend.objects[(ID_A, "a.bin")] = b"abX"
    assert run_main(backend, dest) == 1
    assert (dest / ".rejected" / ID_A).is_dir()

    backend.approved.clear()
    backend.deleted = [{"id": ID_A, "lab_id": LAB, "user_id": USER}]
    assert run_main(backend, dest) == 0

    assert not (dest / ".rejected" / ID_A).exists()
    assert backend.removed == [ID_A]


def test_removal_never_follows_a_symlink_out_of_dest(
    backend: FakeBackend, dest: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "precious"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep")
    (dest / LAB).mkdir()
    (dest / LAB / ID_A).symlink_to(outside)
    backend.deleted = [{"id": ID_A, "lab_id": LAB, "user_id": USER}]

    assert run_main(backend, dest) == 0

    assert (outside / "keep.txt").read_text() == "keep"
    assert not (dest / LAB / ID_A).is_symlink()


def test_inside_guard() -> None:
    root = Path("/srv/data")
    assert bs.inside(root, root / LAB / ID_A)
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
    (dest / LAB / ID_B).mkdir(parents=True)  # on disk: dry run must not mark it done
    gone = "55555555-5555-4555-8555-555555555555"
    (dest / LAB / gone).mkdir()
    backend.deleted = [{"id": gone, "lab_id": LAB, "user_id": USER}]

    assert run_main(backend, dest, "--dry-run") == 0

    assert backend.downloads == []
    assert backend.done == backend.removed == []
    assert [c["action"] for c in backend.calls] == ["ingest_list"]
    assert sorted(p.name for p in dest.iterdir()) == sorted([LAB, ".backup.lock"])
    assert sorted(p.name for p in (dest / LAB).iterdir()) == sorted([ID_B, gone])


def test_lock_held_exits_without_calls(backend: FakeBackend, dest: Path) -> None:
    backend.add(ID_A, {"a.bin": b"abc"})
    with (dest / ".backup.lock").open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert run_main(backend, dest) == 0
        fcntl.flock(f, fcntl.LOCK_UN)

    assert backend.calls == []
    assert not (dest / LAB).exists()


def test_missing_token_exits_2(
    backend: FakeBackend, dest: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("INGEST_TOKEN")
    assert run_main(backend, dest) == 2
    assert backend.calls == []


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
