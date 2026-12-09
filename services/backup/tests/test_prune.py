"""Tests for retention limits, S3 archive pruning and CLI prune fallback behaviour."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from backup import __main__ as cli
from backup.config import Settings
from backup.errors import BackupError
from backup.job import prune_backups
from backup.storage import ObjectStorage
from tests.conftest import public_pem


class FakePaginator:
    """Single-page S3 list_objects_v2 paginator fake."""

    def __init__(self, contents: list[dict[str, Any]]) -> None:
        self._contents = contents

    def paginate(self, *, Bucket: str):
        return [{"Contents": list(self._contents)}]


class FakeS3Client:
    """Minimal S3 client recording deleted keys during prune tests."""

    def __init__(self, contents: list[dict[str, Any]]) -> None:
        self.contents = contents
        self.deleted: list[str] = []

    def get_paginator(self, operation: str) -> FakePaginator:
        assert operation == "list_objects_v2"
        return FakePaginator(self.contents)

    def delete_object(self, *, Bucket: str, Key: str) -> None:
        self.deleted.append(Key)


def test_default_retention_is_six_days_and_capped_at_seven() -> None:
    """Retention defaults to 6 days and refuses anything above the 7-day erasure window."""
    assert Settings().retention_days == 6
    assert Settings(retention_days=7).retention_days == 7
    with pytest.raises(ValueError):
        Settings(retention_days=8)


def test_prune_removes_only_expired_fieldnote_archives(caplog: pytest.LogCaptureFixture) -> None:
    """Verify cutoff boundary, missing LastModified handling and foreign-key preservation."""
    now = datetime(2026, 12, 10, 12, 0, tzinfo=UTC)
    client = FakeS3Client(
        [
            {
                "Key": "fieldnote-20261203T120000Z-aaaa1111.fnb",
                "LastModified": now - timedelta(days=7),
            },
            {
                "Key": "fieldnote-20261204T120000Z-bbbb2222.fnb",
                "LastModified": now - timedelta(days=6),
            },
            {
                "Key": "fieldnote-20261205T120000Z-cccc3333.fnb",
                "LastModified": now - timedelta(days=5),
            },
            {"Key": "fieldnote-20261201T000000Z-dddd4444.fnb"},  # missing LastModified
            {"Key": "unrelated-notes.txt", "LastModified": now - timedelta(days=30)},
            {
                "Key": "nested/fieldnote-20261201T000000Z-eeee5555.fnb",
                "LastModified": now - timedelta(days=30),
            },
        ]
    )
    storage = ObjectStorage(Settings(), client=client)

    with caplog.at_level(logging.WARNING, logger="backup.storage"):
        pruned = prune_backups(Settings(), storage, now=now)

    # 7-day-old archive is removed; 6-day (equal to cutoff), 5-day, missing LastModified,
    # and foreign keys all stay.
    assert pruned == 1
    assert client.deleted == ["fieldnote-20261203T120000Z-aaaa1111.fnb"]
    assert any("missing LastModified" in record.message for record in caplog.records)


def test_cli_prune_subcommand_runs_without_public_key_and_exits_zero(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    """Standalone ``prune`` must not require the encryption key file."""
    settings = Settings(backup_public_key_file=tmp_path / "does-not-exist.pem")
    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: object())
    monkeypatch.setattr(cli, "prune_backups", lambda cfg, storage: 3)

    code = cli.main(["prune"])

    assert code == 0
    assert capsys.readouterr().out.strip() == "pruned: 3"


def test_cli_run_returns_nonzero_and_logs_error_after_failed_backup(
    private_key, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    """Failed ``run`` logs the BackupError and exits 1."""
    key_file = tmp_path / "backup_public.pem"
    key_file.write_bytes(public_pem(private_key))
    settings = Settings(backup_public_key_file=key_file)
    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: object())

    def failing_run(cfg, storage, key):
        raise BackupError("pg_dump failed")

    monkeypatch.setattr(cli, "run_backup", failing_run)

    with caplog.at_level(logging.ERROR, logger="backup"):
        code = cli.main(["run"])

    assert code == 1
    assert any("pg_dump failed" in record.message for record in caplog.records)


def test_cli_run_still_prunes_when_backup_key_is_missing(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    """Even when the key file is missing, ``run`` still prunes expired archives before failing."""
    settings = Settings(backup_public_key_file=tmp_path / "missing.pem")
    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: object())
    pruned_calls: list[bool] = []

    def fake_prune(cfg, storage):
        pruned_calls.append(True)
        return 1

    monkeypatch.setattr(cli, "prune_backups", fake_prune)

    with caplog.at_level(logging.ERROR, logger="backup"):
        code = cli.main(["run"])

    assert code == 1
    assert pruned_calls == [True]
    assert any("cannot read the backup public key" in record.message for record in caplog.records)
