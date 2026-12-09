"""Chunked AES-256-GCM archive encryption.

The file is the magic header followed by records of ``uint32 plaintext length``, a random
12-byte nonce and the AES-GCM ciphertext (plaintext plus 16-byte tag). Chunk index and length
are authenticated as associated data, so a chunk cannot be moved or re-labelled. The last
record is the encrypted manifest with the chunk count and a SHA-256 of the plaintext stream,
which catches truncation.

Every primitive comes from ``cryptography``; this module only frames the chunks.
"""

from __future__ import annotations

import hashlib
import io
import json
import secrets
import struct
from collections.abc import Iterator
from typing import Any, BinaryIO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backup.errors import ArchiveError

MAGIC = b"FNBACKUP1\n"
NONCE_BYTES = 12  # 96-bit standard nonce for AES-GCM
TAG_BYTES = 16  # 128-bit authentication tag appended by AESGCM.encrypt
LENGTH_BYTES = 4  # uint32 plaintext length prefix per record
DEFAULT_CHUNK_BYTES = 1024 * 1024  # 1 MiB keeps memory bounded while amortising GCM overhead
MAX_CHUNK_BYTES = 8 * 1024 * 1024  # sanity cap so a corrupted header cannot trigger an 8 GiB read


def _associated_data(index: int, length: int) -> bytes:
    """Bind magic, chunk index and plaintext length into GCM AAD to stop chunk reordering."""
    return MAGIC + struct.pack(">QI", index, length)


class ChunkEncryptor:
    """A write-only stream that encrypts what it receives, chunk by chunk."""

    def __init__(
        self,
        sink: BinaryIO,
        key: bytes,
        *,
        chunk_size: int = DEFAULT_CHUNK_BYTES,
    ) -> None:
        """Initialise the cipher stream and write the archive magic header."""
        if len(key) != 32:
            raise ValueError("the AES-256-GCM key must be 32 bytes")
        if chunk_size <= 0 or chunk_size > MAX_CHUNK_BYTES:
            raise ValueError(f"chunk_size must be between 1 and {MAX_CHUNK_BYTES}")
        self._sink = sink
        self._cipher = AESGCM(key)
        self._chunk_size = chunk_size
        self._buffer = bytearray()
        self._index = 0
        self._count = 0
        self._bytes = 0
        self._digest = hashlib.sha256()
        self._sink.write(MAGIC)

    def write(self, data: bytes) -> int:
        """Buffer incoming bytes and flush full ``chunk_size`` encrypted records."""
        self._buffer.extend(data)
        while len(self._buffer) >= self._chunk_size:
            chunk = bytes(self._buffer[: self._chunk_size])
            del self._buffer[: self._chunk_size]
            self._emit(chunk)
        return len(data)

    def finish(self, metadata: dict[str, Any]) -> dict[str, Any]:
        """Flush any trailing bytes and append the authenticated manifest record."""
        if self._buffer:
            self._emit(bytes(self._buffer))
            self._buffer.clear()
        manifest = {
            "version": 1,
            "chunks": self._count,
            "bytes": self._bytes,
            "sha256": self._digest.hexdigest(),
            **metadata,
        }
        # data=False keeps the manifest itself out of the plaintext byte count and SHA-256.
        self._emit(json.dumps(manifest, sort_keys=True).encode("utf-8"), data=False)
        return manifest

    def _emit(self, plaintext: bytes, *, data: bool = True) -> None:
        """Encrypt and write one record: [uint32 len][12B nonce][ciphertext + 16B tag]."""
        # Fresh random nonce per chunk; reusing a nonce under AES-GCM breaks confidentiality.
        nonce = secrets.token_bytes(NONCE_BYTES)
        ciphertext = self._cipher.encrypt(
            nonce,
            plaintext,
            _associated_data(self._index, len(plaintext)),
        )
        self._sink.write(struct.pack(">I", len(plaintext)))
        self._sink.write(nonce)
        self._sink.write(ciphertext)
        if data:
            self._digest.update(plaintext)
            self._bytes += len(plaintext)
            self._count += 1
        self._index += 1


def _read_exact(source: BinaryIO, length: int) -> bytes:
    """Read ``length`` bytes or raise ArchiveError if the stream ended early."""
    data = source.read(length)
    if len(data) != length:
        raise ArchiveError("the archive is truncated")
    return data


def _iter_chunks(source: BinaryIO, key: bytes) -> Iterator[bytes]:
    """Validate the header and yield each authenticated plaintext chunk in order."""
    if len(key) != 32:
        raise ValueError("the AES-256-GCM key must be 32 bytes")
    if _read_exact(source, len(MAGIC)) != MAGIC:
        raise ArchiveError("not a Fieldnote backup archive")
    cipher = AESGCM(key)
    index = 0
    while True:
        header = source.read(LENGTH_BYTES)
        if not header:
            return
        if len(header) != LENGTH_BYTES:
            raise ArchiveError("the archive is truncated")
        (length,) = struct.unpack(">I", header)
        # Reject huge lengths before allocating the read buffer.
        if length > MAX_CHUNK_BYTES:
            raise ArchiveError("the archive declares an oversized chunk")
        nonce = _read_exact(source, NONCE_BYTES)
        payload = _read_exact(source, length + TAG_BYTES)
        try:
            plaintext = cipher.decrypt(nonce, payload, _associated_data(index, length))
        except InvalidTag as exc:
            raise ArchiveError(
                "the archive failed authentication: wrong key or tampered bytes"
            ) from exc
        yield plaintext
        index += 1


def decrypt_to_file(source: BinaryIO, key: bytes, destination: BinaryIO) -> dict[str, Any]:
    """Decrypt an archive stream into ``destination`` and return the checked manifest."""
    chunks = _iter_chunks(source, key)
    # 1-chunk lookahead: hold back each chunk until the next arrives so the trailing manifest
    # chunk never gets written into destination.
    pending: bytes | None = None
    count = 0
    size = 0
    digest = hashlib.sha256()
    for chunk in chunks:
        if pending is not None:
            destination.write(pending)
            digest.update(pending)
            count += 1
            size += len(pending)
        pending = chunk

    if pending is None:
        raise ArchiveError("the archive has no manifest")

    try:
        manifest = json.loads(pending)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ArchiveError("the archive has no valid manifest") from exc
    if not isinstance(manifest, dict):
        raise ArchiveError("the archive manifest is not an object")
    # Even if every individual chunk passed GCM, check totals against the manifest to catch
    # silent truncation (e.g. dropping the last data chunk + manifest).
    if manifest.get("chunks") != count:
        raise ArchiveError("the archive is truncated or has extra chunks")
    if manifest.get("bytes") != size:
        raise ArchiveError("the archive manifest does not match its size")
    if manifest.get("sha256") != digest.hexdigest():
        raise ArchiveError("the archive manifest does not match its contents")
    return manifest


def decrypt_to_bytes(archive: bytes, key: bytes) -> tuple[bytes, dict[str, Any]]:
    """In-memory convenience wrapper around ``decrypt_to_file`` for tests."""
    destination = io.BytesIO()
    manifest = decrypt_to_file(io.BytesIO(archive), key, destination)
    return destination.getvalue(), manifest
