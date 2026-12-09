"""The audit row the worker writes when a media job fails (FR-68)."""

from __future__ import annotations

import json
from uuid import UUID

from media_worker import db

MEDIA_OBJECT_ID = UUID("2f1c4a3e-7b1e-4b8f-9d2a-6c5e8f0a1b3c")
ENTRY_ID = UUID("8a5b6c7d-1e2f-4a3b-9c4d-5e6f7a8b9c0d")


class FakeCursor:
    """Minimal psycopg cursor double returning scripted rows and rowcounts."""

    def __init__(self, row=None, *, rows=None, rowcount: int = 1) -> None:
        self._row = row
        self._rows = [] if rows is None else list(rows)
        self.rowcount = rowcount

    def fetchone(self):
        return self._row

    def fetchall(self):
        return list(self._rows)


class FakeConnection:
    """Psycopg connection double capturing executed SQL statements and parameters."""

    def __init__(self, media_row, *, rowcount: int = 1, returned_ids=None) -> None:
        self.media_row = media_row
        self.rowcount = rowcount
        self.returned_ids = [] if returned_ids is None else list(returned_ids)
        self.calls: list[tuple[str, tuple]] = []

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False

    def execute(self, sql: str, parameters: tuple = ()):
        self.calls.append((sql, parameters))
        if "RETURNING id" in sql:
            return FakeCursor(rows=[(item,) for item in self.returned_ids])
        if "SELECT" in sql:
            return FakeCursor(self.media_row)
        return FakeCursor(rowcount=self.rowcount)


def _repository(monkeypatch, connection: FakeConnection) -> db.MediaObjectRepository:
    """Create a repository wired to ``connection`` via monkeypatched psycopg.connect."""
    monkeypatch.setattr(db.psycopg, "connect", lambda *args, **kwargs: connection)
    return db.MediaObjectRepository(
        "postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote"
    )


def _audit_call(connection: FakeConnection) -> tuple[str, tuple]:
    """Assert exactly one audit_log insert happened and return its SQL and params."""
    inserts = [call for call in connection.calls if "INSERT INTO audit_log" in call[0]]
    assert len(inserts) == 1
    return inserts[0]


def test_mark_failed_targets_the_participant_alias_and_keeps_the_reason(monkeypatch) -> None:
    """Audit row uses the pseudonymous participant alias and stores the failure reason JSON."""
    connection = FakeConnection((ENTRY_ID, "P-09"))

    _repository(monkeypatch, connection).mark_failed(MEDIA_OBJECT_ID, reason="unsupported codec")

    sql, parameters = _audit_call(connection)
    assert "'system'::audit_actor_type" in sql
    assert "'media_failed'" in sql
    assert "'automatic_task'" in sql
    assert parameters[0] == "P-09"
    assert json.loads(parameters[1]) == {"reason": "unsupported codec"}
    updates = [call for call in connection.calls if "UPDATE media_object" in call[0]]
    assert updates and updates[0][1] == (MEDIA_OBJECT_ID,)


def test_mark_failed_falls_back_to_the_entry_id(monkeypatch) -> None:
    """When participant alias is NULL, fall back to entry_id in audit_log.target."""
    connection = FakeConnection((ENTRY_ID, None))

    _repository(monkeypatch, connection).mark_failed(MEDIA_OBJECT_ID, reason="missing")

    _sql, parameters = _audit_call(connection)
    assert parameters[0] == str(ENTRY_ID)


def test_mark_failed_without_a_media_row_writes_no_audit_row(monkeypatch) -> None:
    """If the media row was already deleted/erased, skip inserting an audit_log row."""
    connection = FakeConnection(None, rowcount=0)

    found = _repository(monkeypatch, connection).mark_failed(MEDIA_OBJECT_ID, reason="missing")

    assert found is False
    assert not any("INSERT INTO audit_log" in call[0] for call in connection.calls)


def test_reconcile_stale_uploaded_marks_only_old_uploaded_rows_and_audits(monkeypatch) -> None:
    """Reconciliation updates stale 'uploaded' rows and writes one audit row per id."""
    connection = FakeConnection((ENTRY_ID, "P-09"), returned_ids=[MEDIA_OBJECT_ID])

    reconciled = _repository(monkeypatch, connection).reconcile_stale_uploaded(
        older_than_seconds=3600
    )

    assert reconciled == 1
    update_sql, update_params = connection.calls[0]
    assert "status = 'uploaded'::media_status" in update_sql
    assert "created_at < now() - make_interval(secs => %s)" in update_sql
    assert update_params == (3600,)

    _audit_sql, audit_params = _audit_call(connection)
    assert audit_params[0] == "P-09"
    assert json.loads(audit_params[1]) == {"reason": "lost by the queue"}


def test_reconcile_stale_uploaded_is_safe_to_repeat_when_nothing_is_stale(monkeypatch) -> None:
    """No rows returned means zero audit rows and a clean 0 return value."""
    connection = FakeConnection((ENTRY_ID, "P-09"), returned_ids=[])

    reconciled = _repository(monkeypatch, connection).reconcile_stale_uploaded()

    assert reconciled == 0
    assert not any("INSERT INTO audit_log" in call[0] for call in connection.calls)
