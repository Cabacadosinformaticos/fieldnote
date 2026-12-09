"""Tests for chunked AES-256-GCM framing, authentication and truncation checks."""

import io
import math

import pytest

from backup.crypto import MAGIC, ChunkEncryptor, decrypt_to_bytes
from backup.errors import ArchiveError

KEY = bytes(range(32))


def encrypt(plaintext: bytes, *, key: bytes = KEY, chunk_size: int = 7) -> tuple[bytes, dict]:
    """Encrypt ``plaintext`` with a tiny 7-byte chunk size to force multi-chunk framing."""
    sink = io.BytesIO()
    encryptor = ChunkEncryptor(sink, key, chunk_size=chunk_size)
    encryptor.write(plaintext)
    manifest = encryptor.finish({"kind": "test"})
    return sink.getvalue(), manifest


def test_round_trip_keeps_bytes_and_manifest():
    """Decryption restores exact plaintext and matches the emitted chunk/byte manifest."""
    plaintext = bytes(range(256)) * 3

    archive, written = encrypt(plaintext)
    restored, manifest = decrypt_to_bytes(archive, KEY)

    assert restored == plaintext
    assert manifest == written
    assert manifest["chunks"] == math.ceil(len(plaintext) / 7)
    assert manifest["bytes"] == len(plaintext)
    assert manifest["kind"] == "test"


def test_tampered_chunk_is_rejected():
    """Flipping one byte in the first chunk's ciphertext must fail GCM tag verification."""
    archive, _ = encrypt(b"a chunk that must not change")
    # Skip magic header + uint32 length + 12-byte nonce to land inside ciphertext.
    first_ciphertext = len(MAGIC) + 4 + 12
    tampered = bytearray(archive)
    tampered[first_ciphertext] ^= 0xFF

    # isto tem de falhar na autenticação, não no tamanho
    with pytest.raises(ArchiveError, match="authentication"):
        decrypt_to_bytes(bytes(tampered), KEY)


def test_wrong_key_is_rejected():
    """Decrypting with a different 32-byte key fails GCM authentication."""
    archive, _ = encrypt(b"only the right key can read this")

    with pytest.raises(ArchiveError, match="authentication"):
        decrypt_to_bytes(archive, bytes(reversed(KEY)))


def test_truncated_archive_is_rejected():
    """Chopping bytes off the trailing manifest record raises a truncation error."""
    archive, _ = encrypt(b"the tail is the authenticated manifest")

    with pytest.raises(ArchiveError, match="truncated"):
        decrypt_to_bytes(archive[:-5], KEY)


def test_wrong_magic_is_rejected():
    """Files without the FMBACKUP1 magic header are rejected up front."""
    archive, _ = encrypt(b"payload")

    with pytest.raises(ArchiveError, match="not a Fieldnote backup"):
        decrypt_to_bytes(b"NOTBACKUP\n" + archive[len(MAGIC) :], KEY)


def test_key_must_be_32_bytes():
    """Reject keys that are not 256 bits before touching the sink."""
    with pytest.raises(ValueError, match="32 bytes"):
        ChunkEncryptor(io.BytesIO(), b"short")
