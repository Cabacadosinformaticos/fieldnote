"""RabbitMQ consumer for ``media.process``.

pika is used instead of aio-pika because the work is blocking anyway: ffmpeg runs as a
subprocess and psycopg is synchronous. Each delivery is dispatched to a worker thread while the
consumer thread stays in ``process_data_events`` so RabbitMQ heartbeats are served during long
ffmpeg runs (prefetch stays at 1, so at most one job is in flight per consumer).

Uploads write the thumbnail first and the transcoded file second with S3 user metadata
``processed=1``. A redelivered message checks ``head_object`` first: when ``processed=1`` is
already set, transcoding is skipped (avoiding double-encoding quality loss), only a missing
thumbnail is regenerated, and ``mark_processed`` records the stored object's real hash and size.
If the participant was erased meanwhile (no ``media_object`` row), any newly written objects are
deleted and the message is acknowledged.

Queues declared by this service:

| Queue | Purpose | TTL |
|---|---|---|
| ``media.process`` | Main work queue (quorum, delivery-limit 5, DLX dead) | none |
| ``media.process.retry.1`` | 1st retry tier (quorum, no consumer, DLX main) | 5 s |
| ``media.process.retry.2`` | 2nd retry tier (quorum, no consumer, DLX main) | 30 s |
| ``media.process.retry.3`` | 3rd retry tier (quorum, no consumer, DLX main) | 120 s |
| ``media.process.dead`` | Dead-letter queue for permanent/exhausted jobs | none |
"""

from __future__ import annotations

import hashlib
import json
import logging
import tempfile
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any, Literal, Protocol
from uuid import UUID

import pika

from media_worker.config import Settings
from media_worker.processing import (
    MediaProcessingError,
    ProcessedMedia,
    generate_thumbnail,
    probe_media,
    process_media,
)
from media_worker.storage import (
    PROCESSED_METADATA_KEY,
    PROCESSED_METADATA_VALUE,
    ObjectNotFoundError,
    thumbnail_key,
)

logger = logging.getLogger(__name__)

MESSAGE_FIELDS = ("media_object_id", "object_key", "mime_type")
ALLOWED_MIME_PREFIXES = ("image/", "audio/", "video/")
MIME_PREFIX_BY_KIND = {"photo": "image/", "audio": "audio/", "video": "video/"}
DELIVERY_COUNT_HEADER = "x-delivery-count"
ATTEMPT_HEADER = "x-attempt"
# Backoff schedule between transient failures: 5s -> 30s -> 2m, then give up.
RETRY_TIERS: tuple[tuple[int, int], ...] = (
    (1, 5_000),
    (2, 30_000),
    (3, 120_000),
)
BROKER_HEADER_PREFIXES = ("x-death", "x-delivery-count", "x-first-death")
RECONNECT_MAX_SECONDS = 30.0
HASH_CHUNK_SIZE = 1024 * 1024  # 1 MiB reads keep sha256 streaming flat in memory


class PermanentJobError(RuntimeError):
    """The message itself is unusable; requeueing it would only repeat the failure."""


class Storage(Protocol):
    """Minimal S3 interface needed by ``MediaJobProcessor``."""

    def head_metadata(self, object_key: str) -> dict[str, str]: ...

    def exists(self, object_key: str) -> bool: ...

    def download(self, object_key: str, directory: Path) -> Path: ...

    def upload(
        self,
        path: Path,
        object_key: str,
        content_type: str,
        *,
        metadata: dict[str, str] | None = None,
    ) -> None: ...

    def delete(self, object_key: str) -> None: ...


class Repository(Protocol):
    """Database persistence contract for updating ``media_object`` status."""

    def mark_processed(
        self,
        media_object_id: UUID,
        *,
        sha256: str,
        size_bytes: int,
        mime_type: str,
    ) -> bool: ...

    def mark_failed(self, media_object_id: UUID, *, reason: str) -> bool: ...


ProcessFunction = Callable[[Path, Path], ProcessedMedia]
ThumbnailFunction = Callable[[Path, Path], Path | None]


@dataclass(frozen=True)
class MediaJob:
    """Validated payload decoded from a ``media.process`` queue message."""

    media_object_id: UUID
    object_key: str
    mime_type: str

    @classmethod
    def from_payload(cls, payload: bytes | str) -> MediaJob:
        """Parse and validate a queue message, raising PermanentJobError on malformed input."""
        if isinstance(payload, bytes):
            try:
                payload = payload.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise PermanentJobError("message is not UTF-8") from exc

        try:
            data = json.loads(payload)
        except json.JSONDecodeError as exc:
            raise PermanentJobError("message is not valid JSON") from exc
        if not isinstance(data, dict):
            raise PermanentJobError("message must be a JSON object")

        missing = [field for field in MESSAGE_FIELDS if field not in data]
        if missing:
            raise PermanentJobError(f"message is missing {', '.join(missing)}")

        try:
            media_object_id = UUID(str(data["media_object_id"]))
        except (TypeError, ValueError) as exc:
            raise PermanentJobError("media_object_id must be a UUID") from exc

        object_key = data["object_key"]
        if not isinstance(object_key, str) or not _is_safe_object_key(object_key):
            raise PermanentJobError("object_key is not a safe object key")

        mime_type = data["mime_type"]
        if not isinstance(mime_type, str) or not mime_type.lower().startswith(
            ALLOWED_MIME_PREFIXES
        ):
            raise PermanentJobError("mime_type must be an image, audio or video type")

        return cls(
            media_object_id=media_object_id,
            object_key=object_key,
            mime_type=mime_type.lower(),
        )


def _is_safe_object_key(object_key: str) -> bool:
    """Reject traversal segments, backslashes, leading slashes and NULs in S3 keys."""
    if not object_key or object_key.startswith("/") or "\\" in object_key:
        return False
    if "\x00" in object_key:
        return False
    return all(segment not in {"", ".", ".."} for segment in object_key.split("/"))


class MediaJobProcessor:
    """Downloads, probes, transcodes and records one media object at a time."""

    def __init__(
        self,
        storage: Storage,
        repository: Repository,
        *,
        timeout: int = 300,
        process: ProcessFunction | None = None,
        thumbnail: ThumbnailFunction | None = None,
    ) -> None:
        self._storage = storage
        self._repository = repository
        self._timeout = timeout
        self._process = partial(process_media, timeout=timeout) if process is None else process
        self._thumbnail = (
            partial(generate_thumbnail, timeout=timeout) if thumbnail is None else thumbnail
        )

    def handle(self, job: MediaJob) -> None:
        """Process ``job`` idempotently and update its database row."""
        written_keys: list[str] = []
        try:
            metadata = self._storage.head_metadata(job.object_key)
            already_processed = metadata.get(PROCESSED_METADATA_KEY) == PROCESSED_METADATA_VALUE

            with tempfile.TemporaryDirectory(prefix="fieldnote-media-") as temporary_directory:
                workdir = Path(temporary_directory)
                source = self._storage.download(job.object_key, workdir)
                # yes, we still probe even when processed=1 so a lie in the payload never slips past
                info = probe_media(source, timeout=self._timeout)
                expected_prefix = MIME_PREFIX_BY_KIND[info.kind]
                if not job.mime_type.startswith(expected_prefix):
                    raise MediaProcessingError(
                        f"declared type {job.mime_type!r} does not match detected {info.kind}"
                    )

                if already_processed:
                    # Skip transcoding so retries never re-encode an already processed object.
                    sha256 = _file_sha256(source)
                    size_bytes = source.stat().st_size
                    mime_type = info.mime_type
                    thumb_key = thumbnail_key(job.object_key)
                    if info.kind in ("photo", "video") and not self._storage.exists(thumb_key):
                        thumb_path = self._thumbnail(source, workdir / "thumbnail.jpg")
                        if thumb_path is not None:
                            self._storage.upload(thumb_path, thumb_key, "image/jpeg")
                            written_keys.append(thumb_key)
                else:
                    processed = self._process(source, workdir)
                    sha256 = _file_sha256(processed.path)
                    size_bytes = processed.path.stat().st_size
                    mime_type = processed.mime_type
                    # Upload thumbnail before overwriting the original so a failed thumbnail step
                    # leaves the participant's original untouched (NFR-12).
                    if processed.thumbnail_path is not None:
                        thumb_key = thumbnail_key(job.object_key)
                        self._storage.upload(
                            processed.thumbnail_path,
                            thumb_key,
                            processed.thumbnail_mime_type or "image/jpeg",
                        )
                        written_keys.append(thumb_key)
                    self._storage.upload(
                        processed.path,
                        job.object_key,
                        mime_type,
                        metadata={PROCESSED_METADATA_KEY: PROCESSED_METADATA_VALUE},
                    )
                    written_keys.append(job.object_key)
        except (MediaProcessingError, ObjectNotFoundError) as exc:
            found = self.fail(job, reason=str(exc))
            if not found:
                # The participant was erased while we worked; drop anything we wrote and succeed.
                self._cleanup_written(written_keys)
                logger.info(
                    "media object %s gone while marking failed (erased); cleaned up %d object(s)",
                    job.media_object_id,
                    len(written_keys),
                )
                return
            raise

        found = self._repository.mark_processed(
            job.media_object_id,
            sha256=sha256,
            size_bytes=size_bytes,
            mime_type=mime_type,
        )
        if not found:
            # Erased between S3 upload and DB update; remove orphaned objects so nothing lingers.
            self._cleanup_written(written_keys)
            logger.info(
                "media object %s gone while marking processed (erased); cleaned up %d object(s)",
                job.media_object_id,
                len(written_keys),
            )

    def fail(self, job: MediaJob, *, reason: str) -> bool:
        """Mark the job failed in Postgres; return False only when the row no longer exists."""
        result = self._repository.mark_failed(job.media_object_id, reason=reason)
        # Treat None (from minimal test stubs) as True so callers don't think the row was erased.
        return True if result is None else bool(result)

    def reconcile_stale(self, *, older_than_seconds: int = 3600) -> int:
        """Fail ``uploaded`` rows left stranded longer than ``older_than_seconds``."""
        reconcile = getattr(self._repository, "reconcile_stale_uploaded", None)
        if reconcile is None:
            return 0
        return int(reconcile(older_than_seconds=older_than_seconds))

    def _cleanup_written(self, keys: list[str]) -> None:
        """Best-effort delete of keys uploaded during a run whose DB row was erased."""
        for key in keys:
            self._storage.delete(key)


@dataclass(frozen=True)
class _Settlement:
    """Decision computed by the worker thread and applied on the pika I/O thread."""

    kind: Literal["ack", "reject", "retry"]
    retry_queue: str | None = None
    body: bytes | None = None
    properties: pika.BasicProperties | None = None


class MediaConsumer:
    """Blocking RabbitMQ consumer with heartbeat-safe worker dispatch and TTL retry queues."""

    def __init__(
        self,
        settings: Settings,
        processor: MediaJobProcessor,
        *,
        heartbeat: int | None = None,
        connection_factory: Callable[[Any], Any] | None = None,
    ) -> None:
        self._settings = settings
        self._processor = processor
        self._heartbeat = (
            settings.rabbitmq_heartbeat_seconds if heartbeat is None else int(heartbeat)
        )
        self._connection_factory = connection_factory or pika.BlockingConnection
        self._active_worker: threading.Thread | None = None

    def run(self) -> None:
        """Consume forever, backing off exponentially when RabbitMQ is unreachable."""
        delay = 1.0
        while True:
            try:
                self._consume()
            except KeyboardInterrupt:
                raise
            except (pika.exceptions.AMQPError, OSError) as exc:
                logger.warning(
                    "RabbitMQ unavailable (%s); reconnecting in %.1f seconds",
                    exc,
                    delay,
                )
                time.sleep(delay)
                delay = min(delay * 2, RECONNECT_MAX_SECONDS)
            else:
                delay = 1.0

    def _consume(self, *, stop_event: threading.Event | None = None) -> None:
        """Open one AMQP connection, declare queues, reconcile stale rows and pump events."""
        parameters = pika.URLParameters(self._settings.rabbitmq_url)
        parameters.heartbeat = self._heartbeat
        parameters.blocked_connection_timeout = 30
        connection = self._connection_factory(parameters)
        try:
            channel = connection.channel()
            self._declare_queues(channel)
            channel.basic_qos(prefetch_count=1)
            self._reconcile()
            next_reconcile = time.monotonic() + self._settings.reconcile_interval_seconds
            channel.basic_consume(
                queue=self._settings.media_queue,
                on_message_callback=partial(self._on_delivery, connection),
                auto_ack=False,
            )
            # Wake at least 4x per heartbeat interval (and <= 0.5s) to flush heartbeats/callbacks.
            poll = min(0.5, max(0.05, self._heartbeat / 4.0))
            while connection.is_open:
                if stop_event is not None and stop_event.is_set() and self._active_worker is None:
                    break
                connection.process_data_events(time_limit=poll)
                # Only reconcile when idle so we don't contend with an active job's DB work.
                if self._active_worker is None and time.monotonic() >= next_reconcile:
                    self._reconcile()
                    next_reconcile = time.monotonic() + self._settings.reconcile_interval_seconds
        finally:
            if connection.is_open:
                connection.close()

    def _declare_queues(self, channel: pika.channel.Channel) -> None:
        """Declare the quorum main queue, 3 TTL retry tiers and the dead-letter queue."""
        dead_letter_queue = self._settings.media_dead_letter_queue
        channel.queue_declare(
            queue=dead_letter_queue,
            durable=True,
            arguments={"x-queue-type": "quorum"},
        )
        channel.queue_declare(
            queue=self._settings.media_queue,
            durable=True,
            arguments={
                "x-queue-type": "quorum",
                "x-delivery-limit": self._settings.media_max_delivery_attempts,
                # Empty exchange = AMQP default exchange, routing straight by queue name.
                "x-dead-letter-exchange": "",
                "x-dead-letter-routing-key": dead_letter_queue,
            },
        )
        for tier, ttl_ms in RETRY_TIERS:
            channel.queue_declare(
                queue=self._retry_queue_name(tier),
                durable=True,
                arguments={
                    "x-queue-type": "quorum",
                    "x-message-ttl": ttl_ms,
                    "x-dead-letter-exchange": "",
                    "x-dead-letter-routing-key": self._settings.media_queue,
                },
            )

    def _retry_queue_name(self, tier: int) -> str:
        """Build the retry queue name for ``tier`` (e.g. ``media.process.retry.1``)."""
        return f"{self._settings.media_queue}.retry.{tier}"

    def _reconcile(self) -> int:
        """Run stale-upload cleanup without letting a transient DB hiccup crash the consumer."""
        try:
            return self._processor.reconcile_stale(
                older_than_seconds=self._settings.stale_uploaded_seconds
            )
        except Exception:
            logger.exception("could not reconcile stale uploaded media objects")
            return 0

    def _on_delivery(
        self,
        connection: Any,
        channel: pika.channel.Channel,
        method: pika.spec.Basic.Deliver,
        properties: pika.spec.BasicProperties,
        body: bytes,
    ) -> None:
        """Hand the delivery off to a daemon thread so the I/O loop stays responsive for heartbeats."""
        worker = threading.Thread(
            target=self._run_delivery,
            args=(connection, channel, method, properties, body),
            name=f"media-job-{method.delivery_tag}",
            daemon=True,
        )
        self._active_worker = worker
        worker.start()

    def _run_delivery(
        self,
        connection: Any,
        channel: pika.channel.Channel,
        method: pika.spec.Basic.Deliver,
        properties: pika.spec.BasicProperties,
        body: bytes,
    ) -> None:
        """Process the job off-thread, then schedule ack/reject/retry back on the pika thread."""
        settlement = self._evaluate_message(properties, body)

        def finish() -> None:
            self._active_worker = None
            if getattr(channel, "is_open", True):
                self._apply_settlement(channel, method.delivery_tag, settlement)

        try:
            # pika channels are not thread-safe, so settlements must run via add_callback_threadsafe.
            connection.add_callback_threadsafe(finish)
        except (pika.exceptions.AMQPError, RuntimeError) as exc:
            logger.warning(
                "could not settle delivery %s on closed connection: %s",
                method.delivery_tag,
                exc,
            )

    def _on_message(
        self,
        channel: pika.channel.Channel,
        method: pika.spec.Basic.Deliver,
        properties: pika.spec.BasicProperties,
        body: bytes,
    ) -> None:
        """Synchronous delivery handler used directly by unit tests."""
        settlement = self._evaluate_message(properties, body)
        self._apply_settlement(channel, method.delivery_tag, settlement)

    def _evaluate_message(
        self,
        properties: pika.spec.BasicProperties,
        body: bytes,
    ) -> _Settlement:
        """Run one job and decide whether to ack, permanently reject, or route to a retry tier."""
        try:
            job = MediaJob.from_payload(body)
        except PermanentJobError as exc:
            logger.error("discarding invalid media message: %s", exc)
            return _Settlement(kind="reject")

        try:
            self._processor.handle(job)
        except (MediaProcessingError, ObjectNotFoundError) as exc:
            logger.error(
                "media object %s failed permanently: %s",
                job.media_object_id,
                exc,
            )
            return _Settlement(kind="reject")
        except Exception as exc:
            attempt = _delivery_attempt(properties)
            if attempt <= len(RETRY_TIERS):
                retry_queue = self._retry_queue_name(attempt)
                logger.warning(
                    "media object %s hit transient error on attempt %d; routing to %s: %s",
                    job.media_object_id,
                    attempt,
                    retry_queue,
                    exc,
                )
                headers = _retry_headers(properties, next_attempt=attempt + 1)
                retry_properties = pika.BasicProperties(
                    delivery_mode=2,  # persistent on disk across broker restarts
                    content_type=getattr(properties, "content_type", None) or "application/json",
                    headers=headers,
                )
                return _Settlement(
                    kind="retry",
                    retry_queue=retry_queue,
                    body=body,
                    properties=retry_properties,
                )

            logger.error(
                "media object %s failed after %d attempts: %s",
                job.media_object_id,
                attempt,
                exc,
            )
            try:
                self._processor.fail(job, reason=f"infrastructure: {exc}")
            except Exception:
                logger.exception(
                    "could not mark media object %s as failed",
                    job.media_object_id,
                )
            return _Settlement(kind="reject")
        else:
            logger.info("media object %s processed", job.media_object_id)
            return _Settlement(kind="ack")

    def _apply_settlement(
        self,
        channel: pika.channel.Channel,
        delivery_tag: int,
        settlement: _Settlement,
    ) -> None:
        """Apply the ack, non-requeue reject or retry publish on the consumer channel."""
        if settlement.kind == "ack":
            channel.basic_ack(delivery_tag)
        elif settlement.kind == "reject":
            channel.basic_reject(delivery_tag, requeue=False)
        else:
            # Publish to the TTL retry queue before acking so a publish failure keeps the original.
            assert settlement.retry_queue is not None and settlement.body is not None
            channel.basic_publish(
                exchange="",
                routing_key=settlement.retry_queue,
                body=settlement.body,
                properties=settlement.properties,
            )
            channel.basic_ack(delivery_tag)


def _file_sha256(path: Path) -> str:
    """Stream-hash a processed file on disk in 1 MiB chunks."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(HASH_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def _delivery_attempt(properties: pika.spec.BasicProperties) -> int:
    """Return the 1-based attempt number from our ``x-attempt`` header or quorum delivery count."""
    headers = getattr(properties, "headers", None) or {}
    # atenção: o x-delivery-count volta a zero quando a mensagem passa pela fila de retry
    if ATTEMPT_HEADER in headers:
        try:
            attempt = int(headers[ATTEMPT_HEADER])
            if attempt >= 1:
                return attempt
        except (TypeError, ValueError):
            pass
    try:
        count = int(headers.get(DELIVERY_COUNT_HEADER, 0))
    except (TypeError, ValueError):
        count = 0
    return count + 1


def _retry_headers(properties: pika.spec.BasicProperties, *, next_attempt: int) -> dict[str, Any]:
    """Strip RabbitMQ routing/death headers before republishing so they don't pile up."""
    raw = getattr(properties, "headers", None) or {}
    cleaned = {
        key: value
        for key, value in raw.items()
        if not any(str(key).startswith(prefix) for prefix in BROKER_HEADER_PREFIXES)
    }
    cleaned[ATTEMPT_HEADER] = next_attempt
    return cleaned
