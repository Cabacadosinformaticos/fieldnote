"""Unit tests for SQLAlchemy engine error handling and pool disposal on disconnects or failover."""

from types import SimpleNamespace

from app import db


def test_disconnect_error_disposes_the_engine_pool(monkeypatch) -> None:
    """Drop all pooled connections when SQLAlchemy flags a disconnect error."""
    calls: list[bool] = []
    monkeypatch.setattr(db.engine, "dispose", lambda: calls.append(True))
    context = SimpleNamespace(
        is_disconnect=True,
        original_exception=RuntimeError("connection lost"),
        sqlalchemy_exception=None,
        connection=None,
    )

    db._handle_engine_error(context)

    assert calls == [True]


def test_normal_database_error_keeps_the_engine_pool(monkeypatch) -> None:
    """Ordinary query errors (e.g. constraint violations) must not nuke the connection pool."""
    calls: list[bool] = []
    monkeypatch.setattr(db.engine, "dispose", lambda: calls.append(True))
    context = SimpleNamespace(
        is_disconnect=False,
        original_exception=RuntimeError("constraint violation"),
        sqlalchemy_exception=None,
        connection=None,
    )

    db._handle_engine_error(context)

    assert calls == []


def test_read_only_transaction_error_disposes_the_engine_pool(monkeypatch) -> None:
    """Dispose the pool if Postgres reports a read-only transaction (stale connection to an old primary)."""
    # Found this the hard way during the failover tests.
    calls: list[bool] = []
    monkeypatch.setattr(db.engine, "dispose", lambda: calls.append(True))
    context = SimpleNamespace(
        is_disconnect=False,
        original_exception=RuntimeError(
            "cannot execute UPDATE in a read-only transaction"
        ),
        sqlalchemy_exception=None,
        connection=None,
    )

    db._handle_engine_error(context)

    assert calls == [True]
