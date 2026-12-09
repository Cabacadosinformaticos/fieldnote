"""Tests for backup/restore job orchestration, re-dumping on new erasures and pruning."""

import io
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from backup import job
from backup.archive import RestoredObject
from backup.config import Settings
from backup.database import SourceCounts
from backup.errors import BackupError
from backup.storage import ObjectInfo

FIRST = uuid.UUID(int=1)
SECOND = uuid.UUID(int=2)


class FakeStorage:
    """In-memory stand-in for ObjectStorage that records call order and ETags."""

    def __init__(
        self,
        fail_key: str | None = None,
        *,
        media: list[ObjectInfo] | None = None,
        payloads: dict[str, tuple[bytes, str]] | None = None,
        pruned_count: int = 0,
    ) -> None:
        self.prefixes: tuple[str, ...] = ()
        self.calls: list[object] = []
        self._fail_key = fail_key
        self._media = list(media or [])
        self._payloads = dict(payloads or {})
        self._pruned_count = pruned_count
        self.prune_cutoffs: list[datetime] = []
        self.opened_etags: list[tuple[str, str | None]] = []

    def ensure_backups_bucket(self) -> None:
        self.calls.append("ensure_backups_bucket")

    def media_objects(self, prefixes):
        self.prefixes = tuple(prefixes)
        self.calls.append("media_objects")
        return iter(self._media)

    @contextmanager
    def open_media(self, key: str, *, etag: str | None = None):
        self.opened_etags.append((key, etag))
        data, content_type = self._payloads[key]
        yield io.BytesIO(data), content_type, len(data)

    def upload_archive(self, path: Path, key: str) -> None:
        self.calls.append(("upload_archive", key))

    def prune_archives(self, cutoff: datetime) -> int:
        self.prune_cutoffs.append(cutoff)
        self.calls.append("prune_archives")
        return self._pruned_count

    def ensure_bucket(self, bucket: str) -> None:
        self.calls.append(("ensure_bucket", bucket))

    def upload_restored(self, path: Path, key: str, content_type: str) -> None:
        self.calls.append(("upload_restored", key))
        if key == self._fail_key:
            raise BackupError("cannot restore media object")


def test_erasure_requested_during_the_dump_is_dumped_again_and_skipped(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
) -> None:
    """If a new erasure appears mid-dump, dump_database re-runs and skips its S3 prefix."""
    initial = SourceCounts(pending_participants=(FIRST,), entries=10, media_objects=3)
    refreshed = SourceCounts(pending_participants=(FIRST, SECOND), entries=7, media_objects=2)
    dumps: list[tuple[uuid.UUID, ...]] = []
    count_calls: list[tuple[uuid.UUID, ...] | None] = []
    cleaned: list[datetime | None] = []

    def fake_cleanup(settings, *, now=None):
        cleaned.append(now)
        return 0

    def fake_source_counts(settings, pending=None):
        count_calls.append(pending)
        return initial if pending is None else refreshed

    def fake_dump(settings, destination, pending):
        # yes, this just writes 4 dummy bytes; we only care about the call sequence here
        dumps.append(tuple(pending))
        Path(destination).write_bytes(b"dump")
        return None

    def fake_write_archive(destination, public_key, dump_path, objects, metadata):
        # The job must hand over the public half only.
        assert public_key == private_key.public_key()
        assert list(objects) == []
        Path(destination).write_bytes(b"archive")
        return {**metadata, "bucket_objects": 0, "skipped_missing": 0}

    monkeypatch.setattr(job, "cleanup_stale_temporary_databases", fake_cleanup)
    monkeypatch.setattr(job, "source_counts", fake_source_counts)
    monkeypatch.setattr(job, "pending_participants", lambda settings: (FIRST, SECOND))
    monkeypatch.setattr(job, "dump_database", fake_dump)
    monkeypatch.setattr(job, "write_archive", fake_write_archive)

    storage = FakeStorage()
    moment = datetime(2026, 1, 1, tzinfo=UTC)
    result = job.run_backup(Settings(), storage, private_key.public_key(), now=moment)

    # The first dump missed the erasure requested while it ran, so it is written again.
    assert cleaned == [moment]
    assert dumps == [(FIRST,), (FIRST, SECOND)]
    assert count_calls == [None, (FIRST, SECOND)]
    assert storage.prefixes == (f"entries/{FIRST}/", f"entries/{SECOND}/")
    assert result.manifest["pending_participants"] == 2
    assert result.manifest["entries"] == 7
    assert result.manifest["media_objects"] == 2
    assert result.manifest["entries_before_dump"] == 10
    assert result.manifest["media_objects_before_dump"] == 3


def test_run_backup_prunes_even_when_dump_raises(
    monkeypatch: pytest.MonkeyPatch, private_key: RSAPrivateKey
) -> None:
    """Pruning still runs in finally on backup failure so old archives don't outlive retention."""
    monkeypatch.setattr(job, "cleanup_stale_temporary_databases", lambda settings, now=None: 0)
    monkeypatch.setattr(
        job,
        "source_counts",
        lambda settings, pending=None: SourceCounts(
            pending_participants=(), entries=1, media_objects=0
        ),
    )

    def failing_dump(settings, destination, pending):
        raise BackupError("pg_dump crashed")

    monkeypatch.setattr(job, "dump_database", failing_dump)
    storage = FakeStorage(pruned_count=2)

    with pytest.raises(BackupError, match="pg_dump crashed"):
        job.run_backup(
            Settings(), storage, private_key.public_key(), now=datetime(2026, 1, 10, tzinfo=UTC)
        )

    assert "prune_archives" in storage.calls
    assert storage.prune_cutoffs == [datetime(2026, 1, 4, tzinfo=UTC)]


def test_run_backup_passes_listed_etag_and_uses_filtered_dump_counts(
    monkeypatch: pytest.MonkeyPatch, private_key: RSAPrivateKey
) -> None:
    """Listed ETags flow through to open_media and filtered dump counts win over source_counts."""
    key_name = f"entries/{FIRST}/1/photo.jpg"
    storage = FakeStorage(
        media=[ObjectInfo(key=key_name, size=10, etag='"abc123"')],
        payloads={key_name: (b"rewritten-different-size", "image/jpeg")},
    )
    monkeypatch.setattr(job, "cleanup_stale_temporary_databases", lambda settings, now=None: 0)
    monkeypatch.setattr(
        job,
        "source_counts",
        lambda settings, pending=None: SourceCounts(
            pending_participants=(SECOND,), entries=10, media_objects=5
        ),
    )
    monkeypatch.setattr(job, "pending_participants", lambda settings: (SECOND,))

    def fake_dump(settings, destination, pending):
        Path(destination).write_bytes(b"filtered-dump")
        return (9, 4)

    monkeypatch.setattr(job, "dump_database", fake_dump)

    result = job.run_backup(
        Settings(), storage, private_key.public_key(), now=datetime(2026, 1, 10, tzinfo=UTC)
    )

    assert storage.opened_etags == [(key_name, '"abc123"')]
    assert result.manifest["entries"] == 9
    assert result.manifest["media_objects"] == 4
    assert result.manifest["entries_before_dump"] == 10
    assert result.manifest["media_objects_before_dump"] == 5
    assert result.manifest["bucket_objects"] == 1
    assert result.manifest["skipped_missing"] == 0


def _restore_fixture(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    """Set up a fake extracted archive folder with one media file and a dump."""
    archive = tmp_path / "backup.fnb"
    archive.write_bytes(b"archive")
    contents = tmp_path / "contents"
    contents.mkdir()
    dump = contents / "database.dump"
    dump.write_bytes(b"dump")
    restored = RestoredObject(
        key=f"entries/{FIRST}/1/photo",
        content_type="image/jpeg",
        path=contents / "media" / "photo",
    )

    seen: dict[str, object] = {}

    @contextmanager
    def fake_extracted_archive(path, *, private_key=None, legacy_key=None):
        seen["private_key"] = private_key
        seen["legacy_key"] = legacy_key
        yield contents, {"objects": []}

    monkeypatch.setattr(job, "extracted_archive", fake_extracted_archive)
    monkeypatch.setattr(job, "restored_objects", lambda folder: iter([restored]))
    return archive, restored, seen


def test_restore_uploads_objects_before_restoring_the_database(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
) -> None:
    """Media objects must be uploaded before pg_restore runs so retries remain idempotent."""
    archive, restored, seen = _restore_fixture(monkeypatch, tmp_path)
    calls: list[object] = []

    def fake_restore_database(settings, path):
        calls.append(("restore_database", path))

    monkeypatch.setattr(job, "restore_database", fake_restore_database)
    monkeypatch.setattr(job, "restore_counts", lambda settings: (4, 2))

    storage = FakeStorage()
    storage.calls = calls
    result = job.restore_backup(Settings(), storage, str(archive), private_key=private_key)

    # The key given by the operator is what reaches the decryption, nothing else.
    assert seen == {"private_key": private_key, "legacy_key": None}

    assert calls == [
        ("ensure_bucket", "media"),
        ("upload_restored", restored.key),
        ("restore_database", tmp_path / "contents" / "database.dump"),
    ]
    assert result.bucket_objects == 1
    assert (result.entries, result.media_objects) == (4, 2)


def test_restore_leaves_the_database_alone_when_an_upload_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
) -> None:
    """A media upload failure aborts restore before touching PostgreSQL."""
    archive, restored, _seen = _restore_fixture(monkeypatch, tmp_path)
    calls: list[object] = []
    monkeypatch.setattr(job, "restore_database", lambda settings, path: calls.append("database"))
    monkeypatch.setattr(job, "restore_counts", lambda settings: (0, 0))

    storage = FakeStorage(fail_key=restored.key)
    storage.calls = calls

    with pytest.raises(BackupError, match="cannot restore media object"):
        job.restore_backup(Settings(), storage, str(archive), private_key=private_key)

    assert "database" not in calls
