"""The backup and restore operations behind the CLI."""

from __future__ import annotations

import logging
import os
import tempfile
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey

from backup.archive import ArchiveObject, extracted_archive, restored_objects, write_archive
from backup.config import Settings
from backup.database import (
    SourceCounts,
    cleanup_stale_temporary_databases,
    dump_database,
    pending_participants,
    restore_counts,
    restore_database,
    source_counts,
)
from backup.storage import ObjectStorage

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RunResult:
    """Outcome of a completed ``run_backup`` execution."""

    archive: str
    manifest: dict[str, Any]
    pruned: int


@dataclass(frozen=True)
class RestoreResult:
    """Counts and manifest returned after restoring an archive."""

    entries: int
    media_objects: int
    bucket_objects: int
    manifest: dict[str, Any]


def archive_key(now: datetime) -> str:
    """Generate a lexicographically sortable archive object key with a random suffix."""
    suffix = uuid.uuid4().hex[:8]
    return f"fieldnote-{now:%Y%m%dT%H%M%SZ}-{suffix}.fnb"


def prune_backups(
    settings: Settings,
    storage: ObjectStorage,
    *,
    now: datetime | None = None,
) -> int:
    """Remove expired archives measured against the moment pruning runs."""
    prune_time = now or datetime.now(UTC)
    cutoff = prune_time - timedelta(days=settings.retention_days)
    return storage.prune_archives(cutoff)


def run_backup(
    settings: Settings,
    storage: ObjectStorage,
    public_key: RSAPublicKey,
    *,
    now: datetime | None = None,
) -> RunResult:
    """Dump Postgres, stream media into one archive encrypted for ``public_key``, upload, prune."""
    moment = now or datetime.now(UTC)
    pruned = 0
    backup_failed = False
    interrupted = False

    try:
        # Sweep any scratch DBs left behind by an earlier killed backup before starting.
        cleanup_stale_temporary_databases(settings, now=moment)
        initial_counts = source_counts(settings)
        storage.ensure_backups_bucket()

        with tempfile.TemporaryDirectory(prefix="fieldnote-backup-") as temporary:
            directory = Path(temporary)
            dump_path = directory / "database.dump"
            dump_counts = dump_database(settings, dump_path, initial_counts.pending_participants)

            # An erasure may have been requested while the dump was running. Re-read the pending set
            # and, if it grew, dump again so those rows never reach the archive either. The union
            # also keeps their objects out of the media walk even if the erasure finished meanwhile.
            pending = tuple(
                sorted(
                    set(initial_counts.pending_participants) | set(pending_participants(settings))
                )
            )
            if set(pending) - set(initial_counts.pending_participants):
                dump_counts = dump_database(settings, dump_path, pending)

            if dump_counts is not None:
                entries, media_objects = dump_counts
            else:
                # Recount after the dump so the manifest reflects the state at dump completion too.
                post_counts = source_counts(settings, pending)
                entries, media_objects = post_counts.entries, post_counts.media_objects

            skipped_prefixes = SourceCounts(
                pending_participants=pending,
                entries=entries,
                media_objects=media_objects,
            ).skipped_object_prefixes()

            # gerador para não carregar os ficheiros todos para RAM de uma vez
            objects = (
                ArchiveObject(
                    key=item.key,
                    open=partial(storage.open_media, item.key, etag=item.etag),
                )
                for item in storage.media_objects(skipped_prefixes)
            )
            archive_path = directory / "backup.fnb"
            manifest = write_archive(
                archive_path,
                public_key,
                dump_path,
                objects,
                {
                    "created_at": moment.isoformat(),
                    "entries": entries,
                    "media_objects": media_objects,
                    "entries_before_dump": initial_counts.entries,
                    "media_objects_before_dump": initial_counts.media_objects,
                    "pending_participants": len(pending),
                },
            )

            name = archive_key(moment)
            storage.upload_archive(archive_path, name)
    except KeyboardInterrupt:
        interrupted = True
        raise
    except Exception:
        backup_failed = True
        raise
    finally:
        # Always prune on normal completion or backup failure so archives with erased data never
        # outlive the retention window (NFR-44). Skip only when interrupted by SIGTERM/SIGINT.
        if not interrupted:
            try:
                pruned = prune_backups(settings, storage, now=now)
            except Exception as prune_exc:
                # Don't mask the primary backup failure with a secondary prune error.
                if backup_failed:
                    logger.error("prune after failed backup also failed: %s", prune_exc)
                else:
                    raise

    return RunResult(archive=name, manifest=manifest, pruned=pruned)


def restore_backup(
    settings: Settings,
    storage: ObjectStorage,
    archive: str,
    *,
    private_key: RSAPrivateKey | None = None,
    legacy_key: bytes | None = None,
) -> RestoreResult:
    """Restore media objects and database state from a local archive file or S3 key."""
    local = Path(archive)
    temporary: str | None = None
    if not local.is_file():
        # Not a local file; treat ``archive`` as a key in the backups bucket and download it.
        descriptor, temporary = tempfile.mkstemp(prefix="fieldnote-archive-", suffix=".fnb")
        os.close(descriptor)  # close fd right away so boto3/extract can open the path cleanly
        storage.download_archive(archive, Path(temporary))
        local = Path(temporary)

    try:
        with extracted_archive(
            local, private_key=private_key, legacy_key=legacy_key
        ) as (contents, manifest):
            # Objects go first: a failed upload can simply be retried, because uploading the same
            # key again overwrites it. Restoring the database first would make the retry fail on
            # a schema that already exists and leave media missing.
            objects = list(restored_objects(contents))
            storage.ensure_bucket(settings.s3_bucket)
            for item in objects:
                storage.upload_restored(item.path, item.key, item.content_type)
            restore_database(settings, contents / "database.dump")
            entries, media_objects = restore_counts(settings)
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)

    return RestoreResult(
        entries=entries,
        media_objects=media_objects,
        bucket_objects=len(objects),
        manifest=manifest,
    )


def source_stats(settings: Settings, storage: ObjectStorage) -> dict[str, Any]:
    """Return current DB and bucket counts used by ``python -m backup stats``."""
    counts = source_counts(settings)
    return {
        "entries": counts.entries,
        "media_objects": counts.media_objects,
        "bucket_objects": storage.count_media(counts.skipped_object_prefixes()),
        "pending_participants": [str(item) for item in counts.pending_participants],
    }
