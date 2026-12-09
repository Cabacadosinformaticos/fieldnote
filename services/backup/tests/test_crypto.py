"""Tests for hybrid RSA-OAEP + chunked AES-256-GCM framing, authentication and truncation checks."""

import io
import json
import math
import struct

import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from backup.crypto import (
    MAGIC,
    MAGIC_V1,
    MAGIC_V2,
    ChunkEncryptor,
    LegacyChunkEncryptor,
    decrypt_to_bytes,
    inspect_archive_header,
    public_key_id,
)
from backup.errors import ArchiveError

LEGACY_KEY = bytes(range(32))
KEY_ID_LEN = 16
LENGTH_AND_NONCE = 4 + 12


def encrypt(
    plaintext: bytes, private_key: RSAPrivateKey, *, chunk_size: int = 7
) -> tuple[bytes, dict]:
    """Encrypt ``plaintext`` with a tiny 7-byte chunk size to force multi-chunk framing."""
    sink = io.BytesIO()
    encryptor = ChunkEncryptor(sink, private_key.public_key(), chunk_size=chunk_size)
    encryptor.write(plaintext)
    manifest = encryptor.finish({"kind": "test"})
    return sink.getvalue(), manifest


def header_length(archive: bytes) -> int:
    """Length of the v2 header: magic, key id, uint16 length and the wrapped key."""
    (wrapped,) = struct.unpack(">H", archive[len(MAGIC_V2) + KEY_ID_LEN :][:2])
    return len(MAGIC_V2) + KEY_ID_LEN + 2 + wrapped


def legacy_archive(plaintext: bytes) -> bytes:
    """Build an old FNBACKUP1 archive as the previous version of the job wrote it."""
    sink = io.BytesIO()
    encryptor = LegacyChunkEncryptor(sink, LEGACY_KEY, chunk_size=7)
    encryptor.write(plaintext)
    encryptor.finish({"kind": "test"})
    return sink.getvalue()


def test_round_trip_keeps_bytes_and_manifest(private_key: RSAPrivateKey):
    """Encrypt with the public key, decrypt with the private one, and the manifest matches."""
    plaintext = bytes(range(256)) * 3

    archive, written = encrypt(plaintext, private_key)
    restored, manifest = decrypt_to_bytes(archive, private_key=private_key)

    assert archive.startswith(MAGIC_V2)
    assert MAGIC == MAGIC_V2
    assert restored == plaintext
    assert manifest == written
    assert manifest["chunks"] == math.ceil(len(plaintext) / 7)
    assert manifest["bytes"] == len(plaintext)
    assert manifest["kind"] == "test"
    assert manifest["version"] == 2
    assert manifest["key_id"] == public_key_id(private_key.public_key())


def test_every_archive_gets_a_fresh_data_key(private_key: RSAPrivateKey):
    """Two archives of the same bytes must not share a wrapped key (nor a ciphertext)."""
    first, _ = encrypt(b"same plaintext", private_key)
    second, _ = encrypt(b"same plaintext", private_key)

    start = len(MAGIC_V2) + KEY_ID_LEN + 2
    assert first[start : header_length(first)] != second[start : header_length(second)]
    assert first != second


def test_empty_archive_round_trips(private_key: RSAPrivateKey):
    """An archive with no data chunks still carries and verifies its manifest."""
    archive, _ = encrypt(b"", private_key)

    restored, manifest = decrypt_to_bytes(archive, private_key=private_key)

    assert restored == b""
    assert manifest["chunks"] == 0


def test_wrong_private_key_is_rejected_with_both_key_ids(
    private_key: RSAPrivateKey, other_private_key: RSAPrivateKey
):
    """A restore with the wrong key says which key id the archive needs and which it got."""
    archive, _ = encrypt(b"only the right key can read this", private_key)

    with pytest.raises(ArchiveError, match="wrong private key") as raised:
        decrypt_to_bytes(archive, private_key=other_private_key)

    assert public_key_id(private_key.public_key()) in str(raised.value)
    assert public_key_id(other_private_key.public_key()) in str(raised.value)


def test_archive_without_private_key_names_the_key_it_needs(private_key: RSAPrivateKey):
    """No private key at all: the error points at the flag and the key id."""
    archive, _ = encrypt(b"payload", private_key)

    with pytest.raises(ArchiveError, match="--private-key") as raised:
        decrypt_to_bytes(archive)

    assert public_key_id(private_key.public_key()) in str(raised.value)


def test_edited_key_id_is_reported_as_a_mismatch(private_key: RSAPrivateKey):
    """Changing the key id in the header shows up as a key id mismatch before any decryption."""
    archive, _ = encrypt(b"payload", private_key)
    tampered = bytearray(archive)
    # Flip the first hex digit of the key id to a different valid hex digit.
    position = len(MAGIC_V2)
    tampered[position] = ord("0") if tampered[position] != ord("0") else ord("1")

    with pytest.raises(ArchiveError, match="archive requires key id"):
        decrypt_to_bytes(bytes(tampered), private_key=private_key)


def test_tampered_wrapped_key_is_rejected(private_key: RSAPrivateKey):
    """Flipping a byte of the RSA-wrapped data key fails the OAEP unwrap."""
    archive, _ = encrypt(b"payload", private_key)
    tampered = bytearray(archive)
    tampered[len(MAGIC_V2) + KEY_ID_LEN + 2 + 5] ^= 0xFF

    with pytest.raises(ArchiveError, match="cannot unwrap"):
        decrypt_to_bytes(bytes(tampered), private_key=private_key)


def test_tampered_chunk_is_rejected(private_key: RSAPrivateKey):
    """Flipping one byte in the first chunk's ciphertext must fail GCM tag verification."""
    archive, _ = encrypt(b"a chunk that must not change", private_key)
    # Skip the header + uint32 length + 12-byte nonce to land inside the first ciphertext.
    first_ciphertext = header_length(archive) + LENGTH_AND_NONCE
    tampered = bytearray(archive)
    tampered[first_ciphertext] ^= 0xFF

    # isto tem de falhar na autenticação, não no tamanho
    with pytest.raises(ArchiveError, match="authentication"):
        decrypt_to_bytes(bytes(tampered), private_key=private_key)


def test_truncated_archive_is_rejected(private_key: RSAPrivateKey):
    """Chopping bytes off the trailing manifest record raises a truncation error."""
    archive, _ = encrypt(b"the tail is the authenticated manifest", private_key)

    with pytest.raises(ArchiveError, match="truncated"):
        decrypt_to_bytes(archive[:-5], private_key=private_key)


def test_dropping_the_manifest_record_is_rejected(private_key: RSAPrivateKey):
    """Cutting at a record boundary drops the manifest; the last data chunk is not one."""
    archive, manifest = encrypt(b"the tail is the authenticated manifest", private_key)
    manifest_record = LENGTH_AND_NONCE + len(json.dumps(manifest, sort_keys=True)) + 16

    with pytest.raises(ArchiveError, match="manifest"):
        decrypt_to_bytes(archive[:-manifest_record], private_key=private_key)


def test_truncated_header_is_rejected(private_key: RSAPrivateKey):
    """A file that ends inside the wrapped key is reported as truncated."""
    archive, _ = encrypt(b"payload", private_key)

    with pytest.raises(ArchiveError, match="truncated"):
        decrypt_to_bytes(archive[: header_length(archive) - 10], private_key=private_key)


def test_wrong_magic_is_rejected(private_key: RSAPrivateKey):
    """Files without a FNBACKUP magic header are rejected up front."""
    archive, _ = encrypt(b"payload", private_key)

    with pytest.raises(ArchiveError, match="not a Fieldnote backup"):
        decrypt_to_bytes(b"NOTBACKUP\n" + archive[len(MAGIC_V2) :], private_key=private_key)


def test_legacy_v1_archive_restores_with_the_legacy_key():
    """Old FNBACKUP1 archives stay readable when the symmetric key is given explicitly."""
    plaintext = bytes(range(100))
    archive = legacy_archive(plaintext)

    restored, manifest = decrypt_to_bytes(archive, legacy_key=LEGACY_KEY)

    assert archive.startswith(MAGIC_V1)
    assert restored == plaintext
    assert manifest["version"] == 1


def test_legacy_v1_archive_needs_the_legacy_key(private_key: RSAPrivateKey):
    """A private key does not open a v1 archive, and the message names the right flag."""
    archive = legacy_archive(b"payload")

    with pytest.raises(ArchiveError, match="--legacy-key"):
        decrypt_to_bytes(archive, private_key=private_key)


def test_legacy_v1_archive_rejects_a_wrong_legacy_key():
    """The wrong symmetric key fails GCM authentication."""
    archive = legacy_archive(b"payload")

    with pytest.raises(ArchiveError, match="authentication"):
        decrypt_to_bytes(archive, legacy_key=bytes(reversed(LEGACY_KEY)))


def test_legacy_key_must_be_32_bytes():
    """Reject legacy keys that are not 256 bits before touching the sink."""
    with pytest.raises(ValueError, match="32 bytes"):
        LegacyChunkEncryptor(io.BytesIO(), b"short")


def test_recipient_key_must_be_at_least_3072_bits():
    """Weak recipient keys are refused before any byte is written."""
    weak = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    sink = io.BytesIO()

    with pytest.raises(ValueError, match="3072"):
        ChunkEncryptor(sink, weak.public_key())

    assert sink.getvalue() == b""


def test_inspect_reads_the_header_without_a_key(private_key: RSAPrivateKey):
    """Inspecting an archive reports version and key id with no key material."""
    archive, _ = encrypt(b"payload", private_key)

    header = inspect_archive_header(io.BytesIO(archive))

    assert header.version == 2
    assert header.key_id == public_key_id(private_key.public_key())
    assert inspect_archive_header(io.BytesIO(legacy_archive(b"x"))).version == 1
