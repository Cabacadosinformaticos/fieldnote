"""Tests for the append-only triggers on audit_log (migration 0012, IN-008)."""

import pytest
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DatabaseError
from sqlalchemy.orm import Session

from app.models import AuditLog
from app.models.enums import AuditActorType
from tests.conftest import engine


def _insert_row(session: Session, action: str = "append_only_test") -> AuditLog:
    """Insert and flush a minimal system AuditLog row for trigger tests."""
    row = AuditLog(actor_type=AuditActorType.SYSTEM, action=action)
    session.add(row)
    session.flush()
    return row


def test_audit_log_allows_insert(session: Session) -> None:
    """Verify normal inserts into audit_log succeed."""
    row = _insert_row(session, action="insert_allowed")

    loaded = session.scalar(select(AuditLog).where(AuditLog.id == row.id))
    assert loaded is not None
    assert loaded.action == "insert_allowed"


def test_audit_log_blocks_update(session: Session) -> None:
    """Confirm DB trigger rejects UPDATE on audit_log."""
    row = _insert_row(session)

    with pytest.raises(DatabaseError, match="audit_log is append only"):
        session.execute(
            update(AuditLog).where(AuditLog.id == row.id).values(action="tampered")
        )
    session.rollback()


def test_audit_log_blocks_delete(session: Session) -> None:
    """Confirm DB trigger rejects DELETE on audit_log when maintenance mode is off."""
    row = _insert_row(session)

    with pytest.raises(DatabaseError, match="audit_log is append only"):
        session.execute(delete(AuditLog).where(AuditLog.id == row.id))
    session.rollback()


def test_audit_log_blocks_truncate(session: Session) -> None:
    """Confirm DB trigger rejects TRUNCATE TABLE audit_log."""
    _insert_row(session)

    with pytest.raises(DatabaseError, match="audit_log is append only"):
        session.execute(text("TRUNCATE TABLE audit_log"))
    session.rollback()


def test_audit_log_maintenance_flag_allows_delete_only_in_same_transaction() -> None:
    """SET LOCAL fieldnote.audit_maintenance = 'on' must expire when the transaction ends."""
    # Real top-level transactions are required here because the session fixture wraps
    # everything in one outer transaction where SET LOCAL would stay active across savepoints.
    row_ids: list[int] = []
    try:
        with engine.begin() as conn:
            for label in ("maint_first", "maint_second"):
                row_id = conn.execute(
                    text(
                        "INSERT INTO audit_log (actor_type, action) "
                        "VALUES ('system'::audit_actor_type, :action) RETURNING id"
                    ),
                    {"action": label},
                ).scalar_one()
                row_ids.append(row_id)

        first_id, second_id = row_ids

        # Inside the transaction that sets SET LOCAL, deleting the first row succeeds.
        with engine.begin() as conn:
            conn.execute(text("SET LOCAL fieldnote.audit_maintenance = 'on'"))
            deleted = conn.execute(
                text("DELETE FROM audit_log WHERE id = :id"), {"id": first_id}
            )
            assert deleted.rowcount == 1

        # In the next transaction the flag is gone, so deleting the second row must fail again.
        with (
            pytest.raises(DatabaseError, match="audit_log is append only"),
            engine.begin() as conn,
        ):
            conn.execute(text("DELETE FROM audit_log WHERE id = :id"), {"id": second_id})

        with engine.connect() as conn:
            remaining = conn.execute(
                text("SELECT id FROM audit_log WHERE id = ANY(:ids)"), {"ids": row_ids}
            ).scalars().all()
            assert remaining == [second_id]
    finally:
        if row_ids:
            with engine.begin() as conn:
                conn.execute(text("SET LOCAL fieldnote.audit_maintenance = 'on'"))
                conn.execute(
                    text("DELETE FROM audit_log WHERE id = ANY(:ids)"), {"ids": row_ids}
                )
