from __future__ import annotations

import io
from typing import Any

import pytest
from botocore.exceptions import ClientError

from backup.config import Settings
from backup.errors import BackupError, ObjectMissingError
from backup.storage import ObjectStorage


class FakeS3Client:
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
    return {
        "Body": io.BytesIO(payload),
        "ContentType": content_type,
        "ContentLength": len(payload),
    }


def _client_error(code: str) -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": code}}, "GetObject")


def test_media_objects_records_etag_and_open_media_uses_if_match() -> None:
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
    client = FakeS3Client([_client_error("NoSuchKey")])
    storage = ObjectStorage(Settings(), client=client)

    with (
        pytest.raises(ObjectMissingError),
        storage.open_media("entries/1/gone.jpg"),
    ):
        pass  # pragma: no cover

    assert len(client.calls) == 1


def test_open_media_retries_once_on_transient_error_then_fails() -> None:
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
