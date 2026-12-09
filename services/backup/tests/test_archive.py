"""Tests for tar packing, safe key checks and archive extraction."""

import io
import logging
from contextlib import contextmanager
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from backup.archive import (
    ArchiveObject,
    extracted_archive,
    restored_objects,
    safe_object_key,
    write_archive,
)
from backup.errors import ArchiveError, ObjectMissingError


@contextmanager
def stream(payload: bytes, content_type: str):
    """Yield an in-memory object stream matching ``ObjectStorage.open_media``."""
    yield io.BytesIO(payload), content_type, len(payload)


def object_for(key: str, payload: bytes, content_type: str = "image/jpeg") -> ArchiveObject:
    """Build an ``ArchiveObject`` backed by an in-memory byte buffer."""
    return ArchiveObject(
        key=key,
        open=lambda: stream(payload, content_type),
    )


def test_archive_round_trip(tmp_path: Path, private_key: RSAPrivateKey):
    """Packing and extracting keeps dump bytes, media payloads, content types and manifest."""
    dump = tmp_path / "database.dump"
    dump.write_bytes(b"custom-format-dump")
    first = "entries/11111111-1111-1111-1111-111111111111/2222/3333"
    second = "entries/11111111-1111-1111-1111-111111111111/2222/4444.thumb.jpg"
    archive = tmp_path / "backup.fnb"

    manifest = write_archive(
        archive,
        private_key.public_key(),
        dump,
        [object_for(first, b"photo"), object_for(second, b"thumb", "image/jpeg")],
        {"entries": 4, "media_objects": 2, "pending_participants": 0},
    )

    with extracted_archive(archive, private_key=private_key) as (contents, read_manifest):
        assert read_manifest == manifest
        assert (contents / "database.dump").read_bytes() == b"custom-format-dump"
        objects = list(restored_objects(contents))
        assert [item.key for item in objects] == [first, second]
        assert [item.content_type for item in objects] == ["image/jpeg", "image/jpeg"]
        assert objects[0].path.read_bytes() == b"photo"

    assert manifest["bucket_objects"] == 2
    assert manifest["skipped_missing"] == 0
    assert manifest["entries"] == 4


def test_archive_uses_streamed_size_and_skips_missing_objects(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, private_key: RSAPrivateKey
):
    """Missing objects are logged and skipped instead of aborting the whole backup."""
    dump = tmp_path / "database.dump"
    dump.write_bytes(b"dump")
    archive = tmp_path / "backup.fnb"
    present_key = "entries/11111111-1111-1111-1111-111111111111/2222/3333"
    missing_key = "entries/11111111-1111-1111-1111-111111111111/2222/gone"
    rewritten_payload = b"transcoded-bigger-payload"

    @contextmanager
    def missing_stream():
        # Simulate an object deleted between S3 listing and streaming.
        raise ObjectMissingError("gone")
        yield  # pragma: no cover

    with caplog.at_level(logging.WARNING, logger="backup.archive"):
        manifest = write_archive(
            archive,
            private_key.public_key(),
            dump,
            [
                ArchiveObject(key=missing_key, open=missing_stream),
                object_for(present_key, rewritten_payload, "video/mp4"),
            ],
            {"entries": 1, "media_objects": 1, "pending_participants": 0},
        )

    assert manifest["bucket_objects"] == 1
    assert manifest["skipped_missing"] == 1
    assert any(missing_key in record.message for record in caplog.records)

    with extracted_archive(archive, private_key=private_key) as (contents, _read_manifest):
        objects = list(restored_objects(contents))
        assert [item.key for item in objects] == [present_key]
        assert objects[0].path.read_bytes() == rewritten_payload


def test_unsafe_object_key_is_refused(tmp_path: Path, private_key: RSAPrivateKey):
    """Path-traversal object keys must fail before touching the tar archive."""
    dump = tmp_path / "database.dump"
    dump.write_bytes(b"dump")
    archive = tmp_path / "backup.fnb"

    with pytest.raises(ArchiveError, match="unsafe object key"):
        write_archive(
            archive, private_key.public_key(), dump, [object_for("../escape", b"x")], {}
        )


def test_safe_object_key():
    """Verify key validation blocks absolute paths, dot segments, backslashes and empty keys."""
    assert safe_object_key("entries/id/entry/media")
    assert not safe_object_key("/absolute")
    assert not safe_object_key("entries/../escape")
    assert not safe_object_key("entries\\windows")
    assert not safe_object_key("")
