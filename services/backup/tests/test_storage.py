"""Tests for S3 media streaming, ETag conditional reads and retry/error mapping."""

from __future__ import annotations

import io
from typing import Any

import pytest
from botocore.exceptions import ClientError

from backup.config import Settings
from backup.errors import BackupError, ObjectMissingError
from backup.storage import ObjectStorage


class FakeS3Client:
    """Scripted S3 client returning queued responses or ClientErrors per get_object call."""

    def __init__(self, responses: list[Any], listed: list[dict[str, Any]] | None = None) -> None:
        self._responses = list(responses)
        self._listed = list(listed or [])
        self.calls: list[dict[str, Any]] = []

    def get_paginator(self, operation: str):
        listed = self._listed

        class Paginator:
            def paginate(self, *, Bucket: str):
                return [{"Contents": listed}]

        return Paginator()

    def get_object(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(dict(kwargs))
        outcome = self._responses.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def _response(payload: bytes, content_type: str = "image/jpeg") -> dict[str, Any]:
    """Build a fake boto3 get_object response dict."""
    return {
        "Body": io.BytesIO(payload),
        "ContentType": content_type,
        "ContentLength": len(payload),
    }


def _client_error(code: str) -> ClientError:
    """Construct a botocore ClientError with the given S3 error code."""
    return ClientError({"Error": {"Code": code, "Message": code}}, "GetObject")


def test_media_objects_records_etag_and_open_media_uses_if_match() -> None:
    """Listing captures each object's ETag and passes it as IfMatch on open_media."""
    client = FakeS3Client(
        [_response(b"hello-world", "video/mp4")],
        listed=[{"Key": "entries/1/clip.mp4", "Size": 11, "ETag": '"etag-1"'}],
    )
    storage = ObjectStorage(Settings(), client=client)

    listed = list(storage.media_objects(()))
    assert len(listed) == 1
    assert listed[0].etag == '"etag-1"'

    with storage.open_media(listed[0].key, etag=listed[0].etag) as (body, content_type, size):
        assert body.read() == b"hello-world"
        assert content_type == "video/mp4"
        assert size == 11

    assert client.calls == [
        {"Bucket": "media", "Key": "entries/1/clip.mp4", "IfMatch": '"etag-1"'}
    ]


def test_open_media_rereads_once_without_if_match_on_precondition_failed() -> None:
    """A 412 PreconditionFailed drops IfMatch and retries once for the transcoded object."""
    client = FakeS3Client(
        [
            _client_error("PreconditionFailed"),
            _response(b"transcoded-new-bytes", "video/mp4"),
        ]
    )
    storage = ObjectStorage(Settings(), client=client)

    with storage.open_media("entries/1/clip.mp4", etag='"old"') as (body, content_type, size):
        assert body.read() == b"transcoded-new-bytes"
        assert content_type == "video/mp4"
        assert size == len(b"transcoded-new-bytes")

    assert client.calls == [
        {"Bucket": "media", "Key": "entries/1/clip.mp4", "IfMatch": '"old"'},
        {"Bucket": "media", "Key": "entries/1/clip.mp4"},
    ]


def test_open_media_raises_object_missing_on_nosuchkey() -> None:
    """NoSuchKey maps immediately to ObjectMissingError without retrying."""
    client = FakeS3Client([_client_error("NoSuchKey")])
    storage = ObjectStorage(Settings(), client=client)

    with (
        pytest.raises(ObjectMissingError),
        storage.open_media("entries/1/gone.jpg"),
    ):
        pass  # pragma: no cover

    assert len(client.calls) == 1


def test_open_media_retries_once_on_transient_error_then_fails() -> None:
    """Transient 503s get one retry; a second consecutive failure raises BackupError."""
    client = FakeS3Client([_client_error("503"), _response(b"recovered")])
    storage = ObjectStorage(Settings(), client=client)

    with storage.open_media("entries/1/photo.jpg") as (body, _ct, size):
        assert body.read() == b"recovered"
        assert size == len(b"recovered")
    assert len(client.calls) == 2

    failing_client = FakeS3Client([_client_error("503"), _client_error("503")])
    failing_storage = ObjectStorage(Settings(), client=failing_client)
    with (
        pytest.raises(BackupError, match="cannot read media object"),
        failing_storage.open_media("entries/1/photo.jpg"),
    ):
        pass  # pragma: no cover
    assert len(failing_client.calls) == 2
