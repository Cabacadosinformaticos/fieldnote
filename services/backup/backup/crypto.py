"""Hybrid RSA-OAEP + chunked AES-256-GCM archive encryption.

Format v2 (``FNBACKUP2\\n``) generates a fresh random 256-bit data key per archive and wraps it
with RSA-OAEP (SHA-256, MGF1-SHA-256) for one recipient public key:

    [10 B] magic: ``b"FNBACKUP2\\n"``
    [16 B] key_id: ASCII lowercase hex, first 16 chars of SHA-256(public key SPKI DER)
    [ 2 B] uint16 big-endian wrapped key length
    [ N B] RSA-OAEP wrapped 32-byte AES data key

The body keeps the v1 chunk framing: records of ``uint32 plaintext length``, a random 12-byte
nonce and the AES-GCM ciphertext (plaintext plus 16-byte tag). Header bytes, chunk index and
length are authenticated as GCM associated data, so neither the header nor any chunk can be
tampered with or reordered. The final record is the encrypted manifest with chunk count, byte
size and plaintext SHA-256, catching truncation.

Legacy v1 (``FNBACKUP1\\n``) archives encrypted directly with a static 32-byte symmetric key
remain readable during restore when ``legacy_key`` is supplied explicitly. Every primitive comes
from ``cryptography``; this module only frames the header and chunks.
"""

from __future__ import annotations

import hashlib
import io
import json
import secrets
import struct
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, BinaryIO

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backup.errors import ArchiveError

MAGIC_V1 = b"FNBACKUP1\n"
MAGIC_V2 = b"FNBACKUP2\n"
MAGIC = MAGIC_V2

DATA_KEY_BYTES = 32  # 256-bit AES-GCM key
MIN_RSA_KEY_BITS = 3072  # 3072- or 4096-bit RSA recipient keys
KEY_ID_HEX_LENGTH = 16  # 64-bit prefix of SHA-256(SPKI DER), enough to identify the key clearly
WRAPPED_KEY_LEN_BYTES = 2  # uint16 big-endian length prefix for the RSA-OAEP ciphertext
MAX_WRAPPED_KEY_BYTES = 1024  # covers up to 8192-bit RSA while blocking bogus allocations

NONCE_BYTES = 12  # 96-bit standard nonce for AES-GCM
TAG_BYTES = 16  # 128-bit authentication tag appended by AESGCM.encrypt
LENGTH_BYTES = 4  # uint32 plaintext length prefix per record
DEFAULT_CHUNK_BYTES = 1024 * 1024  # 1 MiB keeps memory bounded while amortising GCM overhead
MAX_CHUNK_BYTES = 8 * 1024 * 1024  # sanity cap so a corrupted header cannot trigger an 8 GiB read

_HEX_ASCII = frozenset(b"0123456789abcdef")


@dataclass(frozen=True)
class ArchiveHeader:
    """Unencrypted header metadata read from an archive without decrypting it."""

    version: int
    key_id: str | None = None
    wrapped_key_bytes: int = 0


def _oaep_padding() -> padding.OAEP:
    """Return the RSA-OAEP(SHA-256, MGF1-SHA-256) padding used to wrap archive data keys."""
    return padding.OAEP(
        mgf=padding.MGF1(algorithm=hashes.SHA256()),
        algorithm=hashes.SHA256(),
        label=None,
    )


def validate_public_key(public_key: RSAPublicKey) -> None:
    """Ensure the recipient key is an RSA public key of at least 3072 bits."""
    if not isinstance(public_key, rsa.RSAPublicKey):
        raise ValueError("backup encryption requires an RSA public key")
    if public_key.key_size < MIN_RSA_KEY_BITS:
        raise ValueError(
            f"backup RSA public key must be at least {MIN_RSA_KEY_BITS} bits, "
            f"got {public_key.key_size}"
        )


def public_key_id(public_key: RSAPublicKey) -> str:
    """Return the 16-char hex SHA-256 fingerprint of the public key's SubjectPublicKeyInfo DER."""
    der = public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return hashlib.sha256(der).hexdigest()[:KEY_ID_HEX_LENGTH]


def _associated_data(aad_prefix: bytes, index: int, length: int) -> bytes:
    """Bind the archive header prefix, chunk index and plaintext length into GCM AAD."""
    return aad_prefix + struct.pack(">QI", index, length)


class _ChunkStreamEncryptor:
    """Shared chunked AES-256-GCM writer used by both v2 and legacy v1 writers."""

    def __init__(
        self,
        sink: BinaryIO,
        data_key: bytes,
        *,
        header_bytes: bytes,
        version: int,
        extra_manifest: dict[str, Any] | None = None,
        chunk_size: int = DEFAULT_CHUNK_BYTES,
    ) -> None:
        if len(data_key) != DATA_KEY_BYTES:
            raise ValueError(f"the AES-256-GCM key must be {DATA_KEY_BYTES} bytes")
        if chunk_size <= 0 or chunk_size > MAX_CHUNK_BYTES:
            raise ValueError(f"chunk_size must be between 1 and {MAX_CHUNK_BYTES}")
        self._sink = sink
        self._cipher = AESGCM(data_key)
        self._aad_prefix = header_bytes
        self._version = version
        self._extra_manifest = dict(extra_manifest or {})
        self._chunk_size = chunk_size
        self._buffer = bytearray()
        self._index = 0
        self._count = 0
        self._bytes = 0
        self._digest = hashlib.sha256()
        self._sink.write(header_bytes)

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
            "version": self._version,
            "chunks": self._count,
            "bytes": self._bytes,
            "sha256": self._digest.hexdigest(),
            **self._extra_manifest,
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
            _associated_data(self._aad_prefix, self._index, len(plaintext)),
        )
        self._sink.write(struct.pack(">I", len(plaintext)))
        self._sink.write(nonce)
        self._sink.write(ciphertext)
        if data:
            self._digest.update(plaintext)
            self._bytes += len(plaintext)
            self._count += 1
        self._index += 1


class ChunkEncryptor(_ChunkStreamEncryptor):
    """Write-only stream producing a v2 archive encrypted for an RSA public key."""

    def __init__(
        self,
        sink: BinaryIO,
        public_key: RSAPublicKey,
        *,
        chunk_size: int = DEFAULT_CHUNK_BYTES,
    ) -> None:
        """Generate a fresh 256-bit data key, wrap it with RSA-OAEP and write the v2 header."""
        validate_public_key(public_key)
        key_id = public_key_id(public_key)
        data_key = secrets.token_bytes(DATA_KEY_BYTES)
        wrapped_key = public_key.encrypt(data_key, _oaep_padding())
        if len(wrapped_key) > MAX_WRAPPED_KEY_BYTES:
            raise ValueError(f"wrapped key is unexpectedly large: {len(wrapped_key)} bytes")

        # Include the whole header in GCM AAD so modifying key_id or wrapped_key also fails MAC.
        header_bytes = (
            MAGIC_V2
            + key_id.encode("ascii")
            + struct.pack(">H", len(wrapped_key))
            + wrapped_key
        )
        self.key_id = key_id
        super().__init__(
            sink,
            data_key,
            header_bytes=header_bytes,
            version=2,
            extra_manifest={"key_id": key_id},
            chunk_size=chunk_size,
        )


class LegacyChunkEncryptor(_ChunkStreamEncryptor):
    """Legacy v1 symmetric-key writer kept for backwards-compatibility tests."""

    def __init__(
        self,
        sink: BinaryIO,
        key: bytes,
        *,
        chunk_size: int = DEFAULT_CHUNK_BYTES,
    ) -> None:
        super().__init__(
            sink,
            key,
            header_bytes=MAGIC_V1,
            version=1,
            chunk_size=chunk_size,
        )


def _read_exact(source: BinaryIO, length: int) -> bytes:
    """Read ``length`` bytes or raise ArchiveError if the stream ended early."""
    data = source.read(length)
    if len(data) != length:
        raise ArchiveError("the archive is truncated")
    return data


def _read_v2_header(source: BinaryIO) -> tuple[str, bytes, bytes]:
    """Read the v2 header after ``MAGIC_V2``; returns ``(key_id, wrapped_key, raw_header)``."""
    key_id_bytes = _read_exact(source, KEY_ID_HEX_LENGTH)
    if not all(byte in _HEX_ASCII for byte in key_id_bytes):
        raise ArchiveError("the archive header has an invalid key id")
    key_id = key_id_bytes.decode("ascii")

    wrapped_len_bytes = _read_exact(source, WRAPPED_KEY_LEN_BYTES)
    (wrapped_len,) = struct.unpack(">H", wrapped_len_bytes)
    if wrapped_len == 0 or wrapped_len > MAX_WRAPPED_KEY_BYTES:
        raise ArchiveError("the archive header declares an invalid wrapped key length")
    wrapped_key = _read_exact(source, wrapped_len)
    raw_header = MAGIC_V2 + key_id_bytes + wrapped_len_bytes + wrapped_key
    return key_id, wrapped_key, raw_header


def inspect_archive_header(source: BinaryIO) -> ArchiveHeader:
    """Validate the archive magic, header fields and first chunk prefix without decrypting."""
    magic = _read_exact(source, len(MAGIC_V2))
    if magic == MAGIC_V2:
        key_id, wrapped_key, _raw = _read_v2_header(source)
        header = ArchiveHeader(version=2, key_id=key_id, wrapped_key_bytes=len(wrapped_key))
    elif magic == MAGIC_V1:
        header = ArchiveHeader(version=1, key_id=None, wrapped_key_bytes=0)
    else:
        raise ArchiveError("not a Fieldnote backup archive")

    # Even an empty archive has a manifest chunk, so a valid file always has a chunk length here.
    first_chunk_len_bytes = _read_exact(source, LENGTH_BYTES)
    (first_chunk_len,) = struct.unpack(">I", first_chunk_len_bytes)
    if first_chunk_len > MAX_CHUNK_BYTES:
        raise ArchiveError("the archive declares an oversized chunk")
    return header


def _unwrap_v2_data_key(
    key_id: str,
    wrapped_key: bytes,
    private_key: RSAPrivateKey | None,
) -> bytes:
    """Verify the private key matches ``key_id`` and unwrap the per-archive AES-256 key."""
    if private_key is None:
        raise ArchiveError(
            f"v2 archive requires private key for key id {key_id} "
            "(--private-key or FIELDNOTE_BACKUP_PRIVATE_KEY_FILE)"
        )
    if not isinstance(private_key, rsa.RSAPrivateKey):
        raise ValueError("v2 archive decryption requires an RSA private key")

    actual_key_id = public_key_id(private_key.public_key())
    if actual_key_id != key_id:
        raise ArchiveError(
            f"wrong private key: archive requires key id {key_id}, got {actual_key_id}"
        )

    try:
        data_key = private_key.decrypt(wrapped_key, _oaep_padding())
    except ValueError as exc:
        raise ArchiveError(
            f"cannot unwrap data key for archive (key id {key_id}): "
            "wrong private key or tampered header"
        ) from exc

    if len(data_key) != DATA_KEY_BYTES:
        raise ArchiveError("the unwrapped data key has an invalid length")
    return data_key


def _iter_chunks(
    source: BinaryIO,
    *,
    private_key: RSAPrivateKey | None = None,
    legacy_key: bytes | None = None,
) -> tuple[ArchiveHeader, Iterator[bytes]]:
    """Parse the header, resolve the AES data key and return ``(header, plaintext_chunk_iter)``."""
    magic = _read_exact(source, len(MAGIC_V2))
    if magic == MAGIC_V2:
        key_id, wrapped_key, raw_header = _read_v2_header(source)
        data_key = _unwrap_v2_data_key(key_id, wrapped_key, private_key)
        header = ArchiveHeader(version=2, key_id=key_id, wrapped_key_bytes=len(wrapped_key))
        aad_prefix = raw_header
    elif magic == MAGIC_V1:
        if legacy_key is None:
            raise ArchiveError(
                "legacy v1 archive requires a 32-byte symmetric key (--legacy-key)"
            )
        if len(legacy_key) != DATA_KEY_BYTES:
            raise ValueError(f"the AES-256-GCM key must be {DATA_KEY_BYTES} bytes")
        data_key = legacy_key
        header = ArchiveHeader(version=1, key_id=None, wrapped_key_bytes=0)
        aad_prefix = MAGIC_V1
    else:
        raise ArchiveError("not a Fieldnote backup archive")

    cipher = AESGCM(data_key)

    def _stream() -> Iterator[bytes]:
        index = 0
        while True:
            chunk_header = source.read(LENGTH_BYTES)
            if not chunk_header:
                return
            if len(chunk_header) != LENGTH_BYTES:
                raise ArchiveError("the archive is truncated")
            (length,) = struct.unpack(">I", chunk_header)
            # Reject huge lengths before allocating the read buffer.
            if length > MAX_CHUNK_BYTES:
                raise ArchiveError("the archive declares an oversized chunk")
            nonce = _read_exact(source, NONCE_BYTES)
            payload = _read_exact(source, length + TAG_BYTES)
            try:
                plaintext = cipher.decrypt(
                    nonce,
                    payload,
                    _associated_data(aad_prefix, index, length),
                )
            except InvalidTag as exc:
                raise ArchiveError(
                    "the archive failed authentication: wrong key or tampered bytes"
                ) from exc
            yield plaintext
            index += 1

    return header, _stream()


def decrypt_to_file(
    source: BinaryIO,
    destination: BinaryIO,
    *,
    private_key: RSAPrivateKey | None = None,
    legacy_key: bytes | None = None,
) -> dict[str, Any]:
    """Decrypt a v2 (or legacy v1) archive stream into ``destination`` and return its manifest."""
    header, chunks = _iter_chunks(source, private_key=private_key, legacy_key=legacy_key)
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
    if header.version == 2 and manifest.get("key_id") != header.key_id:
        raise ArchiveError("the archive manifest key id does not match its header")
    return manifest


def decrypt_to_bytes(
    archive: bytes,
    *,
    private_key: RSAPrivateKey | None = None,
    legacy_key: bytes | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """In-memory convenience wrapper around ``decrypt_to_file`` for tests."""
    destination = io.BytesIO()
    manifest = decrypt_to_file(
        io.BytesIO(archive),
        destination,
        private_key=private_key,
        legacy_key=legacy_key,
    )
    return destination.getvalue(), manifest
