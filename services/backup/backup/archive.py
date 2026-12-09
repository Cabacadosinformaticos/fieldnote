"""Pack the database dump and the media bucket into one encrypted tar stream."""

from __future__ import annotations

import json
import logging
import tarfile
import tempfile
from collections.abc import Callable, Iterable, Iterator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, BinaryIO

from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey

from backup.crypto import ChunkEncryptor, decrypt_to_file
from backup.errors import ArchiveError, ObjectMissingError

logger = logging.getLogger(__name__)

DUMP_MEMBER = "database.dump"
MEDIA_DIRECTORY = "media"
METADATA_MEMBER = "metadata.json"
CONTENT_TYPE_HEADER = "fieldnote.content_type"
DEFAULT_CONTENT_TYPE = "application/octet-stream"

ObjectStream = AbstractContextManager[tuple[BinaryIO, str, int]]


@dataclass(frozen=True)
class ArchiveObject:
    """Lazy reference to a media object to stream into the tar archive."""

    key: str
    open: Callable[[], ObjectStream]


@dataclass(frozen=True)
class RestoredObject:
    """Extracted media file on disk ready to be uploaded back to S3."""

    key: str
    content_type: str
    path: Path


def safe_object_key(key: str) -> bool:
    """Reject traversal, backslashes, NUL bytes and empty path segments in S3 keys."""
    if not key or key.startswith("/") or "\\" in key or "\x00" in key:
        return False
    return all(part not in {"", ".", ".."} for part in key.split("/"))


def _add_bytes(tar: tarfile.TarFile, name: str, payload: bytes) -> None:
    """Write an in-memory payload into the tar stream with fixed deterministic metadata."""
    info = tarfile.TarInfo(name)
    info.size = len(payload)
    info.mode = 0o600
    info.mtime = 0
    tar.addfile(info, _BytesReader(payload))


class _BytesReader:
    """A minimal read() wrapper; tarfile only needs read() for a sized member."""

    def __init__(self, payload: bytes) -> None:
        self._payload = payload
        self._offset = 0

    def read(self, size: int = -1) -> bytes:
        # size < 0 means read everything left, matching BinaryIO.read().
        if size < 0:
            size = len(self._payload) - self._offset
        chunk = self._payload[self._offset : self._offset + size]
        self._offset += len(chunk)
        return chunk


def write_archive(
    destination: Path,
    public_key: RSAPublicKey,
    dump_path: Path,
    objects: Iterable[ArchiveObject],
    metadata: dict[str, Any],
) -> dict[str, Any]:
    """Write the archive encrypted for ``public_key`` and return its manifest."""
    destination = Path(destination)
    entries: list[dict[str, Any]] = []
    skipped_missing = 0

    with destination.open("wb") as sink:
        encryptor = ChunkEncryptor(sink, public_key)
        # isto tem de ser modo "w|" porque o ChunkEncryptor não tem seek
        with tarfile.open(fileobj=encryptor, mode="w|") as tar:
            dump_info = tarfile.TarInfo(DUMP_MEMBER)
            dump_info.size = dump_path.stat().st_size
            dump_info.mode = 0o600
            dump_info.mtime = 0
            with dump_path.open("rb") as dump:
                tar.addfile(dump_info, dump)

            for item in objects:
                if not safe_object_key(item.key):
                    raise ArchiveError(f"refusing unsafe object key {item.key!r}")
                try:
                    with item.open() as (stream, content_type, size):
                        info = tarfile.TarInfo(f"{MEDIA_DIRECTORY}/{item.key}")
                        # Use the streamed ContentLength rather than an earlier listing size in
                        # case the worker transcoded the object in the meantime.
                        info.size = size
                        info.mode = 0o600
                        info.mtime = 0
                        info.pax_headers = {CONTENT_TYPE_HEADER: content_type}
                        tar.addfile(info, stream)
                except ObjectMissingError:
                    # A participant may erase or delete a file while the backup runs; skip it.
                    logger.warning(
                        "skipping media object %r: disappeared before backup read it",
                        item.key,
                    )
                    skipped_missing += 1
                    continue
                entries.append(
                    {
                        "key": item.key,
                        "size": size,
                        "content_type": content_type,
                    }
                )

            _add_bytes(
                tar,
                METADATA_MEMBER,
                json.dumps({"objects": entries}, sort_keys=True).encode("utf-8"),
            )

        return encryptor.finish(
            {
                **metadata,
                "bucket_objects": len(entries),
                "skipped_missing": skipped_missing,
            }
        )


@contextmanager
def extracted_archive(
    archive_path: Path,
    *,
    private_key: RSAPrivateKey | None = None,
    legacy_key: bytes | None = None,
) -> Iterator[tuple[Path, dict[str, Any]]]:
    """Decrypt and extract an archive, yielding its contents directory and manifest."""
    with tempfile.TemporaryDirectory(prefix="fieldnote-restore-") as temporary:
        tar_path = Path(temporary) / "archive.tar"
        with Path(archive_path).open("rb") as source, tar_path.open("wb") as target:
            manifest = decrypt_to_file(
                source, target, private_key=private_key, legacy_key=legacy_key
            )

        contents = Path(temporary) / "contents"
        contents.mkdir()
        with tarfile.open(tar_path, mode="r:") as tar:
            # filter="data" blocks symlinks, device nodes and paths escaping contents/.
            tar.extractall(contents, filter="data")
        # Free the intermediate tar before yielding so we don't keep two plaintext copies on disk.
        tar_path.unlink()

        if not (contents / DUMP_MEMBER).is_file():
            raise ArchiveError("the archive has no database dump")
        yield contents, manifest


def restored_objects(contents: Path) -> Iterator[RestoredObject]:
    """Validate ``metadata.json`` and yield every extracted media object in order."""
    metadata_path = contents / METADATA_MEMBER
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ArchiveError("the archive has no valid object metadata") from exc

    entries = metadata.get("objects") if isinstance(metadata, dict) else None
    if not isinstance(entries, list):
        raise ArchiveError("the archive has no object list")

    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("key"), str):
            raise ArchiveError("the archive has an invalid object entry")
        object_key = entry["key"]
        if not safe_object_key(object_key):
            raise ArchiveError(f"refusing unsafe object key {object_key!r}")
        path = contents / MEDIA_DIRECTORY / object_key
        if not path.is_file():
            raise ArchiveError(f"the archive is missing object {object_key!r}")
        content_type = entry.get("content_type")
        if not isinstance(content_type, str) or not content_type:
            content_type = DEFAULT_CONTENT_TYPE
        yield RestoredObject(key=object_key, content_type=content_type, path=path)
