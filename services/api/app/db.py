"""SQLAlchemy engine, connection pool error hook and request session dependency."""

import logging
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.config import settings

logger = logging.getLogger(__name__)

# Recycle every 30 min so idle connections don't outlive proxy or DB restarts.
engine = create_engine(settings.database_url, pool_pre_ping=True, pool_recycle=1800)


def _handle_engine_error(exception_context) -> None:
    """Drop pooled connections when the server disconnects or turns read-only on failover."""
    original = exception_context.original_exception
    # limpar a pool se a ligação cair para só de leitura (acontece no failover do Postgres)
    read_only_failure = (
        original is not None
        and (
            type(original).__name__ == "ReadOnlySqlTransaction"
            or "read-only transaction" in str(original).casefold()
        )
    )
    if exception_context.is_disconnect or read_only_failure:
        engine.dispose()
        logger.warning("database connection failed; disposed the connection pool")


event.listen(engine, "handle_error", _handle_engine_error)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_session() -> Iterator[Session]:
    """Yield one SQLAlchemy session per request and close it on exit."""
    with SessionLocal() as session:
        yield session
