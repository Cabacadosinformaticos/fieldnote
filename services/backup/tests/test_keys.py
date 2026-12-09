"""Tests for the key loaders and for how the CLI treats the public and private keys."""

from __future__ import annotations

from pathlib import Path

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from backup import __main__ as cli
from backup.config import (
    Settings,
    load_legacy_key,
    load_private_key,
    load_public_key,
)
from backup.crypto import public_key_id
from backup.job import RestoreResult
from tests.conftest import private_pem, public_pem


def test_public_key_loads_and_matches_the_private_half(tmp_path: Path, private_key: RSAPrivateKey):
    """The PEM written by openssl comes back as the same key id."""
    path = tmp_path / "backup_public.pem"
    path.write_bytes(public_pem(private_key))

    assert public_key_id(load_public_key(path)) == public_key_id(private_key.public_key())


def test_missing_public_key_is_a_clear_error(tmp_path: Path):
    """No file at all: the message names the public key and the path."""
    with pytest.raises(ValueError, match="cannot read the backup public key"):
        load_public_key(tmp_path / "nope.pem")


def test_public_key_must_be_pem(tmp_path: Path):
    """Garbage in the key file is reported instead of a stack trace from cryptography."""
    path = tmp_path / "backup_public.pem"
    path.write_bytes(b"not a key")

    with pytest.raises(ValueError, match="not a valid PEM public key"):
        load_public_key(path)


def test_public_key_must_be_big_enough(tmp_path: Path):
    """A 2048-bit key is refused at load time, before the job dumps anything."""
    weak = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    path = tmp_path / "backup_public.pem"
    path.write_bytes(public_pem(weak))

    with pytest.raises(ValueError, match="3072"):
        load_public_key(path)


def test_private_key_loads(tmp_path: Path, private_key: RSAPrivateKey):
    """An unencrypted PKCS#8 private key (openssl genpkey) loads."""
    path = tmp_path / "backup_private.pem"
    path.write_bytes(private_pem(private_key))

    assert public_key_id(load_private_key(path).public_key()) == public_key_id(
        private_key.public_key()
    )


def test_private_key_loader_rejects_a_public_key(tmp_path: Path, private_key: RSAPrivateKey):
    """Handing over the public PEM by mistake fails with a readable message."""
    path = tmp_path / "wrong.pem"
    path.write_bytes(public_pem(private_key))

    with pytest.raises(ValueError, match="not a valid PEM key"):
        load_private_key(path)


def test_passphrase_protected_private_key_is_explained(tmp_path: Path, private_key: RSAPrivateKey):
    """An encrypted key tells the operator to remove the passphrase first."""
    path = tmp_path / "protected.pem"
    path.write_bytes(
        private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.BestAvailableEncryption(b"secret"),
        )
    )

    with pytest.raises(ValueError, match="passphrase"):
        load_private_key(path)


def test_legacy_key_must_be_32_bytes(tmp_path: Path):
    """The old symmetric key file keeps its length check."""
    good = tmp_path / "backup.key"
    good.write_bytes(bytes(range(32)))
    bad = tmp_path / "short.key"
    bad.write_bytes(b"short")

    assert load_legacy_key(good) == bytes(range(32))
    with pytest.raises(ValueError, match="32 bytes"):
        load_legacy_key(bad)


class PruneOnlyStorage:
    """Storage double that only counts prune calls."""

    def __init__(self) -> None:
        self.pruned = 0

    def prune_archives(self, cutoff) -> int:
        self.pruned += 1
        return 0


def test_run_refuses_to_start_without_a_public_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
):
    """No public key means no archive, exit code 1 and an error that names the key."""
    storage = PruneOnlyStorage()
    settings = Settings(backup_public_key_file=tmp_path / "missing.pem")
    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: storage)
    monkeypatch.setattr(
        cli, "run_backup", lambda *args, **kwargs: pytest.fail("run_backup must not start")
    )

    assert cli.main(["run"]) == 1

    assert "backup public key" in caplog.text
    # Expired archives still go away even when the job cannot run.
    assert storage.pruned == 1


def _capture_restore(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> dict[str, object]:
    """Patch the CLI so ``restore`` records the keys it receives instead of running."""
    seen: dict[str, object] = {}

    def fake_restore(cfg, storage, archive, *, private_key=None, legacy_key=None):
        seen.update(archive=archive, private_key=private_key, legacy_key=legacy_key)
        return RestoreResult(entries=1, media_objects=2, bucket_objects=3, manifest={})

    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: object())
    monkeypatch.setattr(cli, "restore_backup", fake_restore)
    return seen


def test_restore_reads_the_private_key_from_the_flag(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
):
    """``--private-key`` is loaded and passed to the restore."""
    path = tmp_path / "backup_private.pem"
    path.write_bytes(private_pem(private_key))
    seen = _capture_restore(monkeypatch, Settings())

    assert cli.main(["restore", "archive.fnb", "--private-key", str(path)]) == 0

    assert seen["archive"] == "archive.fnb"
    assert public_key_id(seen["private_key"].public_key()) == public_key_id(
        private_key.public_key()
    )
    assert seen["legacy_key"] is None


def test_restore_reads_the_private_key_from_the_environment_setting(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
):
    """FIELDNOTE_BACKUP_PRIVATE_KEY_FILE (the setting) works when the flag is absent."""
    path = tmp_path / "backup_private.pem"
    path.write_bytes(private_pem(private_key))
    seen = _capture_restore(monkeypatch, Settings(backup_private_key_file=path))

    assert cli.main(["restore", "archive.fnb"]) == 0

    assert seen["private_key"] is not None


def test_restore_never_reads_a_private_key_by_default(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
):
    """Without flag or setting the restore stops early and asks for the key."""
    seen = _capture_restore(monkeypatch, Settings())

    assert cli.main(["restore", "archive.fnb"]) == 1

    assert seen == {}
    assert "--private-key" in caplog.text


def test_restore_accepts_the_legacy_key_alone(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    """Old FNBACKUP1 archives restore with ``--legacy-key`` and no private key."""
    path = tmp_path / "backup.key"
    path.write_bytes(bytes(range(32)))
    seen = _capture_restore(monkeypatch, Settings())

    assert cli.main(["restore", "old.fnb", "--legacy-key", str(path)]) == 0

    assert seen["legacy_key"] == bytes(range(32))
    assert seen["private_key"] is None
