"""Tests for MediaJob parsing, idempotent processing, retry tiers and heartbeat safety."""

from __future__ import annotations

import hashlib
import json
import queue
import shutil
import threading
import time
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pika
import pytest

from media_worker.config import Settings
from media_worker.consumer import (
    ATTEMPT_HEADER,
    RETRY_TIERS,
    MediaConsumer,
    MediaJob,
    MediaJobProcessor,
    PermanentJobError,
)
from media_worker.processing import MediaProcessingError, ProcessedMedia
from media_worker.storage import (
    PROCESSED_METADATA_KEY,
    PROCESSED_METADATA_VALUE,
    ObjectNotFoundError,
    StorageError,
    thumbnail_key,
)
from tests.conftest import Samples

MEDIA_OBJECT_ID = UUID("2f1c4a3e-7b1e-4b8f-9d2a-6c5e8f0a1b3c")
OBJECT_KEY = "uploads/photo.jpg"
PROCESSED_BYTES = b"processed"
PROCESSED_SHA256 = hashlib.sha256(PROCESSED_BYTES).hexdigest()


def payload(**overrides: Any) -> bytes:
    """Serialise a valid media job JSON message with optional field overrides."""
    data = {
        "media_object_id": str(MEDIA_OBJECT_ID),
        "object_key": OBJECT_KEY,
        "mime_type": "image/jpeg",
    }
    data.update(overrides)
    return json.dumps(data).encode()


def fake_process(input_path: Path, workdir: Path) -> ProcessedMedia:
    """Write dummy processed and thumbnail files without invoking ffmpeg."""
    output = Path(workdir) / "processed.jpg"
    output.write_bytes(PROCESSED_BYTES)
    thumbnail = Path(workdir) / "thumbnail.jpg"
    thumbnail.write_bytes(b"thumbnail")
    return ProcessedMedia(
        kind="photo",
        mime_type="image/jpeg",
        path=output,
        thumbnail_path=thumbnail,
        thumbnail_mime_type="image/jpeg",
    )


def fake_thumbnail(input_path: Path, thumbnail_path: Path) -> Path:
    """Write dummy thumbnail bytes for redelivery tests."""
    thumbnail_path.write_bytes(b"regenerated-thumb")
    return thumbnail_path


class FakeStorage:
    """In-memory S3 double supporting metadata, upload failures and deletions."""

    def __init__(
        self,
        source: Path,
        *,
        download_error: Exception | None = None,
        upload_error: Exception | None = None,
        fail_upload_key: str | None = None,
        initial_metadata: dict[str, str] | None = None,
        existing_keys: set[str] | None = None,
    ) -> None:
        self.source = source
        self.download_error = download_error
        self.upload_error = upload_error
        self.fail_upload_key = fail_upload_key
        self.downloads: list[str] = []
        self.uploads: list[tuple[str, str]] = []
        self.upload_metadata: dict[str, dict[str, str]] = {}
        self.deleted: list[str] = []
        self.objects: dict[str, bytes] = {OBJECT_KEY: source.read_bytes()}
        if existing_keys:
            for key in existing_keys:
                self.objects.setdefault(key, b"existing")
        if initial_metadata:
            self.upload_metadata[OBJECT_KEY] = dict(initial_metadata)

    def head_metadata(self, object_key: str) -> dict[str, str]:
        if self.download_error is not None:
            raise self.download_error
        if object_key not in self.objects:
            raise ObjectNotFoundError(f"object {object_key!r} does not exist")
        return dict(self.upload_metadata.get(object_key, {}))

    def exists(self, object_key: str) -> bool:
        return object_key in self.objects

    def download(self, object_key: str, directory: Path) -> Path:
        self.downloads.append(object_key)
        if self.download_error is not None:
            raise self.download_error
        target = Path(directory) / "source"
        if object_key in self.objects:
            target.write_bytes(self.objects[object_key])
        else:
            shutil.copyfile(self.source, target)
        return target

    def upload(
        self,
        path: Path,
        object_key: str,
        content_type: str,
        *,
        metadata: dict[str, str] | None = None,
    ) -> None:
        if self.upload_error is not None and (
            self.fail_upload_key is None or self.fail_upload_key == object_key
        ):
            raise self.upload_error
        self.uploads.append((object_key, content_type))
        self.objects[object_key] = Path(path).read_bytes()
        if metadata:
            self.upload_metadata[object_key] = dict(metadata)

    def delete(self, object_key: str) -> None:
        self.deleted.append(object_key)
        self.objects.pop(object_key, None)
        self.upload_metadata.pop(object_key, None)


class FakeRepository:
    """In-memory repository double tracking processed/failed calls and erasure simulation."""

    def __init__(self, *, row_exists: bool = True) -> None:
        self.row_exists = row_exists
        self.processed: list[tuple[UUID, str, int, str]] = []
        self.failed: list[tuple[UUID, str]] = []
        self.reconcile_calls: list[int] = []

    def mark_processed(
        self,
        media_object_id: UUID,
        *,
        sha256: str,
        size_bytes: int,
        mime_type: str,
    ) -> bool:
        if not self.row_exists:
            return False
        self.processed.append((media_object_id, sha256, size_bytes, mime_type))
        return True

    def mark_failed(self, media_object_id: UUID, *, reason: str) -> bool:
        if not self.row_exists:
            return False
        self.failed.append((media_object_id, reason))
        return True

    def reconcile_stale_uploaded(self, *, older_than_seconds: int = 3600) -> int:
        self.reconcile_calls.append(older_than_seconds)
        return 0


def make_processor(
    storage: FakeStorage,
    repository: FakeRepository,
    process: Any = fake_process,
    thumbnail: Any = fake_thumbnail,
) -> MediaJobProcessor:
    """Build a ``MediaJobProcessor`` wired to our test fakes."""
    return MediaJobProcessor(storage, repository, process=process, thumbnail=thumbnail)


def test_handle_uploads_thumbnail_before_processed_object_with_metadata(
    samples: Samples,
) -> None:
    """Happy path uploads thumbnail first, then processed object with ``processed=1``."""
    storage = FakeStorage(samples.photo)
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    make_processor(storage, repository).handle(job)

    assert storage.downloads == [OBJECT_KEY]
    assert storage.uploads == [
        (thumbnail_key(OBJECT_KEY), "image/jpeg"),
        (OBJECT_KEY, "image/jpeg"),
    ]
    assert storage.upload_metadata[OBJECT_KEY] == {
        PROCESSED_METADATA_KEY: PROCESSED_METADATA_VALUE
    }
    assert repository.processed == [
        (MEDIA_OBJECT_ID, PROCESSED_SHA256, len(PROCESSED_BYTES), "image/jpeg")
    ]
    assert repository.failed == []


def test_failed_thumbnail_upload_keeps_original_intact(samples: Samples) -> None:
    """If thumbnail upload throws, the original S3 object must not be overwritten."""
    original_bytes = samples.photo.read_bytes()
    storage = FakeStorage(
        samples.photo,
        upload_error=StorageError("thumb upload failed"),
        fail_upload_key=thumbnail_key(OBJECT_KEY),
    )
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    with pytest.raises(StorageError, match="thumb upload failed"):
        make_processor(storage, repository).handle(job)

    assert storage.uploads == []
    assert storage.objects[OBJECT_KEY] == original_bytes
    assert OBJECT_KEY not in storage.upload_metadata
    assert repository.processed == []


def test_handle_records_the_processed_file_metadata(samples: Samples) -> None:
    """Repository receives SHA-256, size and MIME type of the transcoded output."""
    storage = FakeStorage(samples.photo)
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())
    processed_bytes = b"transcoded-video"

    def processing(input_path: Path, workdir: Path) -> ProcessedMedia:
        output = Path(workdir) / "processed.mp4"
        output.write_bytes(processed_bytes)
        return ProcessedMedia(kind="video", mime_type="video/mp4", path=output)

    make_processor(storage, repository, process=processing).handle(job)

    assert repository.processed == [
        (
            MEDIA_OBJECT_ID,
            hashlib.sha256(processed_bytes).hexdigest(),
            len(processed_bytes),
            "video/mp4",
        )
    ]


def test_already_processed_object_skips_reencoding_and_regenerates_only_missing_thumbnail(
    samples: Samples,
) -> None:
    """When ``processed=1`` is set but thumbnail is missing, skip transcode and build thumb."""
    photo_bytes = samples.photo.read_bytes()
    storage = FakeStorage(
        samples.photo,
        initial_metadata={PROCESSED_METADATA_KEY: PROCESSED_METADATA_VALUE},
    )
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    def unreachable_process(input_path: Path, workdir: Path) -> ProcessedMedia:
        raise AssertionError("must not re-encode an object already marked processed=1")

    make_processor(storage, repository, process=unreachable_process).handle(job)

    assert storage.uploads == [(thumbnail_key(OBJECT_KEY), "image/jpeg")]
    assert repository.processed == [
        (
            MEDIA_OBJECT_ID,
            hashlib.sha256(photo_bytes).hexdigest(),
            len(photo_bytes),
            "image/jpeg",
        )
    ]


def test_already_processed_object_with_existing_thumbnail_does_not_upload_again(
    samples: Samples,
) -> None:
    """Redelivery when both ``processed=1`` and thumbnail exist performs zero S3 uploads."""
    photo_bytes = samples.photo.read_bytes()
    storage = FakeStorage(
        samples.photo,
        initial_metadata={PROCESSED_METADATA_KEY: PROCESSED_METADATA_VALUE},
        existing_keys={thumbnail_key(OBJECT_KEY)},
    )
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    def unreachable_process(input_path: Path, workdir: Path) -> ProcessedMedia:
        raise AssertionError("must not re-encode an object already marked processed=1")

    def unreachable_thumbnail(input_path: Path, thumbnail_path: Path) -> Path:
        raise AssertionError("must not regenerate a thumbnail that already exists")

    make_processor(
        storage,
        repository,
        process=unreachable_process,
        thumbnail=unreachable_thumbnail,
    ).handle(job)

    assert storage.uploads == []
    assert repository.processed == [
        (
            MEDIA_OBJECT_ID,
            hashlib.sha256(photo_bytes).hexdigest(),
            len(photo_bytes),
            "image/jpeg",
        )
    ]


def test_erased_participant_deletes_written_objects_and_succeeds(samples: Samples) -> None:
    """If the DB row vanished mid-job, delete any newly written S3 keys and ack cleanly."""
    storage = FakeStorage(samples.photo)
    repository = FakeRepository(row_exists=False)
    job = MediaJob.from_payload(payload())

    make_processor(storage, repository).handle(job)

    assert set(storage.deleted) == {thumbnail_key(OBJECT_KEY), OBJECT_KEY}
    assert repository.processed == []
    assert repository.failed == []


def test_erased_participant_on_permanent_error_finishes_as_success(samples: Samples) -> None:
    """If the row was erased before a permanent error is recorded, don't dead-letter it."""
    storage = FakeStorage(samples.photo, download_error=ObjectNotFoundError("already erased"))
    repository = FakeRepository(row_exists=False)
    job = MediaJob.from_payload(payload())

    # Does not raise because mark_failed found no row (participant erased).
    make_processor(storage, repository).handle(job)

    assert repository.failed == []
    assert repository.processed == []


def test_permanent_processing_error_marks_failed(samples: Samples) -> None:
    """Corrupt media marks the DB row failed and re-raises for DLQ rejection."""
    storage = FakeStorage(samples.photo)
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    def failing_process(input_path: Path, workdir: Path) -> ProcessedMedia:
        raise MediaProcessingError("corrupt stream")

    with pytest.raises(MediaProcessingError):
        make_processor(storage, repository, process=failing_process).handle(job)

    assert repository.failed == [(MEDIA_OBJECT_ID, "corrupt stream")]
    assert repository.processed == []
    assert storage.uploads == []


def test_missing_object_marks_failed(samples: Samples) -> None:
    """Missing S3 source object marks the DB row failed and propagates ObjectNotFoundError."""
    storage = FakeStorage(samples.photo, download_error=ObjectNotFoundError("missing"))
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    with pytest.raises(ObjectNotFoundError):
        make_processor(storage, repository).handle(job)

    assert repository.failed == [(MEDIA_OBJECT_ID, "missing")]
    assert repository.processed == []


def test_transient_storage_error_leaves_the_status_alone(samples: Samples) -> None:
    """Transient S3 errors must not mark the DB row failed so retries can succeed."""
    storage = FakeStorage(samples.photo, download_error=StorageError("S3 is down"))
    repository = FakeRepository()
    job = MediaJob.from_payload(payload())

    with pytest.raises(StorageError):
        make_processor(storage, repository).handle(job)

    assert repository.failed == []
    assert repository.processed == []


def test_declared_and_detected_types_must_match(samples: Samples) -> None:
    """A payload claiming video/mp4 for a JPEG must fail before transcoding starts."""
    storage = FakeStorage(samples.photo)
    repository = FakeRepository()
    job = MediaJob.from_payload(payload(mime_type="video/mp4"))

    def unreachable_process(input_path: Path, workdir: Path) -> ProcessedMedia:
        raise AssertionError("the processor must not run for a type mismatch")

    with pytest.raises(MediaProcessingError, match="does not match"):
        make_processor(storage, repository, process=unreachable_process).handle(job)

    assert [item[0] for item in repository.failed] == [MEDIA_OBJECT_ID]
    assert "does not match" in repository.failed[0][1]
    assert storage.uploads == []


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"[]",
        json.dumps({"media_object_id": str(MEDIA_OBJECT_ID)}).encode(),
        payload(media_object_id="not-a-uuid"),
        payload(object_key="../escape.jpg"),
        payload(object_key="/absolute.jpg"),
        payload(object_key=""),
        payload(mime_type="text/html"),
        payload(mime_type="application/octet-stream"),
        payload(mime_type=123),
    ],
)
def test_invalid_messages_are_permanent(body: bytes) -> None:
    """Malformed JSON, bad UUIDs, unsafe keys and non-media MIMEs raise PermanentJobError."""
    with pytest.raises(PermanentJobError):
        MediaJob.from_payload(body)


def test_valid_message_is_parsed() -> None:
    """Valid payloads are decoded and their MIME type is normalised to lowercase."""
    job = MediaJob.from_payload(payload(mime_type="IMAGE/JPEG"))

    assert job.media_object_id == MEDIA_OBJECT_ID
    assert job.object_key == OBJECT_KEY
    assert job.mime_type == "image/jpeg"


class FakeChannel:
    """Fake pika channel recording queue declarations, acks, rejects and publishes."""

    def __init__(self) -> None:
        self.events: list[tuple[Any, ...]] = []
        self.published: list[tuple[str, bytes, Any]] = []
        self.declared: dict[str, dict[str, Any]] = {}
        self.is_open = True

    def queue_declare(
        self,
        *,
        queue: str,
        durable: bool = False,
        arguments: dict[str, Any] | None = None,
    ) -> None:
        self.declared[queue] = {"durable": durable, "arguments": dict(arguments or {})}

    def basic_ack(self, delivery_tag: int) -> None:
        self.events.append(("ack", delivery_tag))

    def basic_reject(self, delivery_tag: int, requeue: bool) -> None:
        self.events.append(("reject", delivery_tag, requeue))

    def basic_nack(self, delivery_tag: int, requeue: bool) -> None:
        self.events.append(("nack", delivery_tag, requeue))

    def basic_publish(
        self,
        *,
        exchange: str,
        routing_key: str,
        body: bytes,
        properties: Any = None,
    ) -> None:
        self.published.append((routing_key, body, properties))
        self.events.append(("publish", exchange, routing_key))


class StubProcessor:
    """Stub processor for testing MediaConsumer routing and threaded delivery."""

    def __init__(self, error: Exception | None = None, *, sleep_seconds: float = 0.0) -> None:
        self.error = error
        self.sleep_seconds = sleep_seconds
        self.handled: list[MediaJob] = []
        self.failed: list[tuple[UUID, str]] = []
        self.reconcile_calls: list[int] = []

    def handle(self, job: MediaJob) -> None:
        self.handled.append(job)
        if self.sleep_seconds > 0:
            time.sleep(self.sleep_seconds)
        if self.error is not None:
            raise self.error

    def fail(self, job: MediaJob, *, reason: str) -> bool:
        self.failed.append((job.media_object_id, reason))
        return True

    def reconcile_stale(self, *, older_than_seconds: int = 3600) -> int:
        self.reconcile_calls.append(older_than_seconds)
        return 0


def consume(
    processor: StubProcessor,
    body: bytes,
    *,
    delivery_count: int | None = None,
    attempt: int | None = None,
) -> FakeChannel:
    """Drive ``MediaConsumer._on_message`` with synthetic AMQP headers."""
    channel = FakeChannel()
    headers: dict[str, Any] = {}
    if delivery_count is not None:
        headers["x-delivery-count"] = delivery_count
    if attempt is not None:
        headers[ATTEMPT_HEADER] = attempt
    properties = SimpleNamespace(headers=headers, content_type="application/json")
    MediaConsumer(Settings(), processor)._on_message(
        channel,
        SimpleNamespace(delivery_tag=7),
        properties,
        body,
    )
    return channel


def test_declare_queues_sets_up_retry_tiers_and_dlq() -> None:
    """Verify main queue, DLQ and all three TTL retry queues are declared with DLX links."""
    channel = FakeChannel()
    MediaConsumer(Settings(), StubProcessor())._declare_queues(channel)

    assert "media.process" in channel.declared
    assert "media.process.dead" in channel.declared
    for tier, ttl_ms in RETRY_TIERS:
        queue_name = f"media.process.retry.{tier}"
        assert queue_name in channel.declared
        args = channel.declared[queue_name]["arguments"]
        assert args["x-message-ttl"] == ttl_ms
        assert args["x-dead-letter-exchange"] == ""
        assert args["x-dead-letter-routing-key"] == "media.process"


def test_message_is_acked_after_success() -> None:
    """Successful job handling acks the delivery."""
    processor = StubProcessor()

    channel = consume(processor, payload())

    assert channel.events == [("ack", 7)]
    assert len(processor.handled) == 1


def test_permanent_error_is_rejected_without_requeue() -> None:
    """MediaProcessingError rejects with requeue=False so it lands on the DLQ."""
    processor = StubProcessor(MediaProcessingError("bad codec"))

    channel = consume(processor, payload())

    assert channel.events == [("reject", 7, False)]
    assert channel.published == []


def test_missing_object_is_rejected_without_requeue() -> None:
    """ObjectNotFoundError rejects with requeue=False without publishing a retry."""
    processor = StubProcessor(ObjectNotFoundError("gone"))

    channel = consume(processor, payload())

    assert channel.events == [("reject", 7, False)]
    assert channel.published == []


def test_transient_error_routes_through_retry_tiers_then_marks_failed() -> None:
    """Transient errors step through retry.1 -> retry.2 -> retry.3 before failing on attempt 4."""
    body = payload()
    processor = StubProcessor(StorageError("Garage unreachable"))

    # Attempt 1 -> retry.1 with x-attempt=2, original acked.
    ch1 = consume(processor, body)
    assert ch1.events == [("publish", "", "media.process.retry.1"), ("ack", 7)]
    assert ch1.published[0][1] == body
    assert ch1.published[0][2].headers[ATTEMPT_HEADER] == 2
    assert processor.failed == []

    # Attempt 2 -> retry.2 with x-attempt=3, original acked.
    ch2 = consume(processor, body, attempt=2)
    assert ch2.events == [("publish", "", "media.process.retry.2"), ("ack", 7)]
    assert ch2.published[0][2].headers[ATTEMPT_HEADER] == 3
    assert processor.failed == []

    # Attempt 3 -> retry.3 with x-attempt=4, original acked.
    ch3 = consume(processor, body, attempt=3)
    assert ch3.events == [("publish", "", "media.process.retry.3"), ("ack", 7)]
    assert ch3.published[0][2].headers[ATTEMPT_HEADER] == 4
    assert processor.failed == []

    # Attempt 4 (past last tier) -> mark_failed("infrastructure: ...") and reject to DLQ.
    ch4 = consume(processor, body, attempt=4)
    assert ch4.events == [("reject", 7, False)]
    assert ch4.published == []
    assert processor.failed == [(MEDIA_OBJECT_ID, "infrastructure: Garage unreachable")]


def test_last_delivery_count_attempt_marks_failed_and_rejects() -> None:
    """When x-delivery-count alone reaches 4 (attempt 5), give up and reject."""
    processor = StubProcessor(StorageError("temporary"))

    channel = consume(processor, payload(), delivery_count=4)

    assert channel.events == [("reject", 7, False)]
    assert processor.failed == [(MEDIA_OBJECT_ID, "infrastructure: temporary")]


def test_invalid_message_is_rejected_without_reaching_the_processor() -> None:
    """Corrupt payloads are rejected in _evaluate_message before calling processor.handle."""
    processor = StubProcessor()

    channel = consume(processor, b"not json")

    assert channel.events == [("reject", 7, False)]
    assert processor.handled == []


class HeartbeatCheckedConnection:
    """Fake BlockingConnection that enforces RabbitMQ heartbeat intervals and thread safety."""

    def __init__(self, parameters: Any, messages: list[bytes], stop_event: threading.Event) -> None:
        self.heartbeat = float(parameters.heartbeat)
        self.messages = list(messages)
        self.stop_event = stop_event
        self.is_open = True
        self.owner_thread = threading.get_ident()
        self.last_heartbeat = time.monotonic()
        self.heartbeats_served = 0
        self.redeliveries = 0
        self.callbacks: queue.Queue[Callable[[], None]] = queue.Queue()
        self.channel_obj = _HeartbeatChannel(self)

    def channel(self) -> _HeartbeatChannel:
        return self.channel_obj

    def add_callback_threadsafe(self, callback: Callable[[], None]) -> None:
        if not self.is_open:
            raise pika.exceptions.StreamLostError("connection closed")
        self.callbacks.put(callback)

    def process_data_events(self, time_limit: float = 0.0) -> None:
        assert threading.get_ident() == self.owner_thread
        now = time.monotonic()
        if now - self.last_heartbeat > self.heartbeat:
            self.is_open = False
            self.redeliveries += 1
            raise pika.exceptions.StreamLostError("missed heartbeat")
        self.last_heartbeat = now
        self.heartbeats_served += 1

        # Deliver the next message if prefetch=1 allows it.
        if (
            self.channel_obj.callback is not None
            and not self.channel_obj.in_flight
            and self.messages
        ):
            body = self.messages.pop(0)
            self.channel_obj.delivery_tag += 1
            self.channel_obj.in_flight = True
            self.channel_obj.callback(
                self.channel_obj,
                SimpleNamespace(delivery_tag=self.channel_obj.delivery_tag),
                SimpleNamespace(headers={}, content_type="application/json"),
                body,
            )

        try:
            cb = self.callbacks.get(timeout=time_limit)
        except queue.Empty:
            return
        cb()

    def close(self) -> None:
        self.is_open = False


class _HeartbeatChannel:
    def __init__(self, connection: HeartbeatCheckedConnection) -> None:
        self.connection = connection
        self.is_open = True
        self.callback: Any = None
        self.in_flight = False
        self.delivery_tag = 0
        self.acks: list[tuple[int, int]] = []
        self.prefetch_count: int | None = None

    def queue_declare(self, **kwargs: Any) -> None:
        return None

    def basic_qos(self, *, prefetch_count: int) -> None:
        self.prefetch_count = prefetch_count

    def basic_consume(
        self,
        *,
        queue: str,
        on_message_callback: Any,
        auto_ack: bool = False,
    ) -> None:
        self.callback = on_message_callback

    def basic_ack(self, delivery_tag: int) -> None:
        assert threading.get_ident() == self.connection.owner_thread
        if time.monotonic() - self.connection.last_heartbeat > self.connection.heartbeat:
            self.connection.redeliveries += 1
            raise pika.exceptions.StreamLostError("connection lost before ack")
        self.acks.append((delivery_tag, threading.get_ident()))
        self.in_flight = False
        self.connection.stop_event.set()


def test_slow_job_keeps_heartbeat_alive_and_acks_once_without_redelivery() -> None:
    """A job longer than the heartbeat interval must still pump heartbeats and ack on owner thread."""
    stop_event = threading.Event()
    # yes, 2.2s sleep on a 1s heartbeat; if the worker thread blocks pika, this blows up
    processor = StubProcessor(sleep_seconds=2.2)
    created: list[HeartbeatCheckedConnection] = []

    def factory(parameters: Any) -> HeartbeatCheckedConnection:
        conn = HeartbeatCheckedConnection(parameters, [payload()], stop_event)
        created.append(conn)
        return conn

    consumer = MediaConsumer(
        Settings(),
        processor,
        heartbeat=1,
        connection_factory=factory,
    )
    consumer._consume(stop_event=stop_event)

    assert len(created) == 1
    conn = created[0]
    assert conn.channel_obj.prefetch_count == 1
    assert conn.heartbeats_served >= 6
    assert conn.redeliveries == 0
    assert len(conn.channel_obj.acks) == 1
    assert conn.channel_obj.acks[0][0] == 1
    assert conn.channel_obj.acks[0][1] == conn.owner_thread
    assert len(processor.handled) == 1
    assert processor.reconcile_calls == [3600]
