"""Tests for Postgres helper functions, stale temp DB cleanup and CLI signal handling."""

from __future__ import annotations

import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from backup import __main__ as cli
from backup import database
from backup.config import Settings
from backup.errors import BackupError
from tests.conftest import public_pem


class FakeMaintenanceConnection:
    """Minimal psycopg connection double for ``cleanup_stale_temporary_databases``."""

    def __init__(self, rows: list[tuple[str, datetime | None]]) -> None:
        self._rows = rows
        self.executed: list[tuple[Any, Any]] = []

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False

    def execute(self, statement: Any, params: Any = None):
        self.executed.append((statement, params))

        class Cursor:
            def __init__(self, rows):
                self._rows = rows

            def fetchall(self):
                return list(self._rows)

        return Cursor(self._rows)


def test_cleanup_stale_temporary_databases_drops_only_old_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only scratch DBs past the 1-hour cutoff (by name timestamp or stats_reset) are dropped."""
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC)
    old_ts = (now - timedelta(hours=2)).strftime("%Y%m%d%H%M%S")
    fresh_ts = (now - timedelta(minutes=15)).strftime("%Y%m%d%H%M%S")
    rows = [
        (f"fieldnote_backup_{old_ts}_aaaaaaaa", None),
        (f"fieldnote_backup_{fresh_ts}_bbbbbbbb", None),
        ("fieldnote_backup_legacy123456", now - timedelta(hours=3)),
        ("fieldnote_backup_legacyfresh1", now - timedelta(minutes=10)),
    ]
    conn = FakeMaintenanceConnection(rows)
    monkeypatch.setattr(database.psycopg, "connect", lambda *args, **kwargs: conn)

    dropped = database.cleanup_stale_temporary_databases(Settings(), now=now)

    assert dropped == 2
    drop_statements = [str(stmt) for stmt, _ in conn.executed[1:]]
    assert len(drop_statements) == 2
    assert any(f"fieldnote_backup_{old_ts}_aaaaaaaa" in stmt for stmt in drop_statements)
    assert any("fieldnote_backup_legacy123456" in stmt for stmt in drop_statements)


def test_command_env_passes_only_minimal_variables(monkeypatch: pytest.MonkeyPatch) -> None:
    """S3 and Garage secrets must never leak into pg_dump/pg_restore child environments."""
    monkeypatch.setenv("PATH", "/usr/bin")
    monkeypatch.setenv("LANG", "C.UTF-8")
    monkeypatch.setenv("PGSSLMODE", "require")
    monkeypatch.setenv("FIELDNOTE_S3_SECRET_KEY", "super-secret")
    monkeypatch.setenv("GARAGE_ADMIN_TOKEN", "admin-secret")

    _args, env = database._command_env("postgresql://fieldnote:dbpass@pg1:5432/fieldnote")

    assert env["PATH"] == "/usr/bin"
    assert env["LANG"] == "C.UTF-8"
    assert env["PGSSLMODE"] == "require"
    assert env["PGPASSWORD"] == "dbpass"
    assert "FIELDNOTE_S3_SECRET_KEY" not in env
    assert "GARAGE_ADMIN_TOKEN" not in env


def test_run_passes_timeout_and_wraps_timeout_expired(monkeypatch: pytest.MonkeyPatch) -> None:
    """Subprocess timeouts are forwarded and surfaced as BackupError."""
    seen: list[dict[str, Any]] = []

    def fake_subprocess_run(command, **kwargs):
        seen.append(kwargs)
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])

    monkeypatch.setattr(database.subprocess, "run", fake_subprocess_run)

    with pytest.raises(BackupError, match="pg_dump timed out after 42s"):
        database._run(["pg_dump"], {}, "pg_dump", timeout=42)

    assert seen[0]["timeout"] == 42


def test_dump_database_deletes_full_dump_immediately_after_restore(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The unfiltered clear-text dump must be unlinked before pending rows are even deleted."""
    observed_full_dump_exists_at_delete: list[bool] = []
    dropped_dbs: list[str] = []
    full_dump_paths: list[Path] = []

    def fake_pg_dump(settings, conninfo, destination):
        path = Path(destination)
        path.write_bytes(b"dump-bytes")
        if path.name == "full.dump":
            full_dump_paths.append(path)

    def fake_pg_restore(settings, conninfo, dump_path):
        assert Path(dump_path).is_file()

    def fake_delete_pending(conninfo, pending):
        # full.dump must already be unlinked before pending deletion runs.
        observed_full_dump_exists_at_delete.append(full_dump_paths[0].exists())

    monkeypatch.setattr(database, "_pg_dump", fake_pg_dump)
    monkeypatch.setattr(database, "_pg_restore", fake_pg_restore)
    monkeypatch.setattr(
        database,
        "_create_temporary_database",
        lambda settings: ("fieldnote_backup_20261209120000_deadbeef", "postgresql://temp"),
    )
    monkeypatch.setattr(database, "_delete_pending_participants", fake_delete_pending)
    monkeypatch.setattr(database, "_counts_for_conninfo", lambda conninfo: (12, 5))
    monkeypatch.setattr(
        database,
        "_drop_temporary_database",
        lambda settings, name: dropped_dbs.append(name),
    )

    destination = tmp_path / "filtered.dump"
    counts = database.dump_database(Settings(), destination, (uuid.UUID(int=1),))

    assert counts == (12, 5)
    assert observed_full_dump_exists_at_delete == [False]
    assert dropped_dbs == ["fieldnote_backup_20261209120000_deadbeef"]


def test_sigterm_handler_triggers_keyboard_interrupt_cleanup(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, private_key: RSAPrivateKey
) -> None:
    """SIGTERM converts to KeyboardInterrupt and returns exit code 143 from the CLI."""
    with pytest.raises(KeyboardInterrupt, match="received signal 15"):
        cli._handle_sigterm(15, None)

    key_file = tmp_path / "backup_public.pem"
    key_file.write_bytes(public_pem(private_key))
    settings = Settings(backup_public_key_file=key_file)
    monkeypatch.setattr(cli, "Settings", lambda: settings)
    monkeypatch.setattr(cli, "ObjectStorage", lambda cfg: object())

    def interrupted_run(cfg, storage, public_key):
        raise KeyboardInterrupt("received signal 15")

    monkeypatch.setattr(cli, "run_backup", interrupted_run)

    assert cli.main(["run"]) == 143
