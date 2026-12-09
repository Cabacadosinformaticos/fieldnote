"""Tests for S3 ObjectStorage metadata normalisation, deletes and error mapping."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from botocore.exceptions import ClientError

from media_worker.config import Settings
from media_worker.storage import (
    PROCESSED_METADATA_KEY,
    PROCESSED_METADATA_VALUE,
    ObjectNotFoundError,
    ObjectStorage,
    StorageError,
)


class FakeS3Client:
    """Minimal in-memory S3 client double for ObjectStorage tests."""

    def __init__(self) -> None:
        self.objects: dict[str, dict[str, Any]] = {}
        self.deleted: list[str] = []

    def head_object(self, *, Bucket: str, Key: str) -> dict[str, Any]:
        if Key not in self.objects:
            raise ClientError({"Error": {"Code": "404", "Message": "Not Found"}}, "HeadObject")
        return {"Metadata": self.objects[Key]["metadata"]}

    def upload_file(
        self,
        Filename: str,
        Bucket: str,
        Key: str,
        ExtraArgs: dict[str, Any] | None = None,
    ) -> None:
        extra = ExtraArgs or {}
        self.objects[Key] = {
            "bytes": Path(Filename).read_bytes(),
            "content_type": extra.get("ContentType"),
            "metadata": dict(extra.get("Metadata") or {}),
        }

    def delete_object(self, *, Bucket: str, Key: str) -> None:
        self.deleted.append(Key)
        self.objects.pop(Key, None)


def test_upload_stores_processed_metadata_and_head_reads_it(tmp_path: Path) -> None:
    """Uploaded user metadata round-trips through head_metadata and exists checks."""
    client = FakeS3Client()
    storage = ObjectStorage(Settings(), client=client)
    file_path = tmp_path / "out.jpg"
    file_path.write_bytes(b"jpeg")

    storage.upload(
        file_path,
        "entries/1/photo.jpg",
        "image/jpeg",
        metadata={PROCESSED_METADATA_KEY: PROCESSED_METADATA_VALUE},
    )

    assert storage.exists("entries/1/photo.jpg") is True
    assert storage.exists("entries/1/missing.jpg") is False
    assert storage.head_metadata("entries/1/photo.jpg") == {"processed": "1"}


def test_head_metadata_missing_raises_object_not_found() -> None:
    """404 on HeadObject maps to ObjectNotFoundError."""
    storage = ObjectStorage(Settings(), client=FakeS3Client())

    with pytest.raises(ObjectNotFoundError):
        storage.head_metadata("entries/1/missing.jpg")


def test_delete_removes_object_and_ignores_missing(tmp_path: Path) -> None:
    """Deleting a non-existent key succeeds cleanly for idempotent cleanup."""
    client = FakeS3Client()
    storage = ObjectStorage(Settings(), client=client)
    file_path = tmp_path / "out.jpg"
    file_path.write_bytes(b"jpeg")
    storage.upload(file_path, "entries/1/photo.jpg", "image/jpeg")

    storage.delete("entries/1/photo.jpg")
    storage.delete("entries/1/photo.jpg")

    assert storage.exists("entries/1/photo.jpg") is False
    assert client.deleted == ["entries/1/photo.jpg", "entries/1/photo.jpg"]


def test_delete_wraps_unexpected_s3_errors() -> None:
    """Non-404 S3 errors during delete surface as transient StorageError."""
    class BrokenClient(FakeS3Client):
        def delete_object(self, *, Bucket: str, Key: str) -> None:
            raise ClientError({"Error": {"Code": "500", "Message": "Boom"}}, "DeleteObject")

    storage = ObjectStorage(Settings(), client=BrokenClient())

    with pytest.raises(StorageError):
        storage.delete("entries/1/photo.jpg")
