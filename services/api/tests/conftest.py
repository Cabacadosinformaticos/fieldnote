"""Shared pytest fixtures for the API test suite: isolated test DB, rollback sessions, and factories."""

import os
import secrets
from collections.abc import Callable, Iterator
from datetime import UTC, datetime
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

API_DIR = Path(__file__).resolve().parent.parent
DEFAULT_DATABASE_URL = "postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote"
# Several runs at once each set their own name, so they do not share one database.
TEST_DATABASE_NAME = os.environ.get("FIELDNOTE_TEST_DATABASE", "fieldnote_test")
TEST_PASSWORD = "correct horse battery staple"

_base_url = make_url(os.environ.get("FIELDNOTE_DATABASE_URL", DEFAULT_DATABASE_URL))
_test_url = (
    _base_url
    if _base_url.database == TEST_DATABASE_NAME
    else _base_url.set(database=TEST_DATABASE_NAME)
)
# The application engine is created on import, so point it at the test database first.
os.environ["FIELDNOTE_DATABASE_URL"] = _test_url.render_as_string(hide_password=False)

from app.config import settings  # noqa: E402
from app.db import get_session  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Participant, Study, UserAccount  # noqa: E402
from app.models.enums import (  # noqa: E402
    ParticipantStatus,
    ScheduleStyle,
    StudyKind,
    StudyStatus,
    UserRole,
)
from app.security.passwords import hash_password  # noqa: E402
from app.security.tokens import create_access_token, hash_token  # noqa: E402

# Argon2 already slows the tests down; the progressive delay is not what is under test.
settings.login_failure_delay_seconds = 0.0

engine = create_engine(
    _test_url,
    pool_pre_ping=True,
    connect_args={"connect_timeout": 5},
)


def _create_database_if_missing() -> None:
    """Create the test database if needed using an autocommit maintenance connection."""
    maintenance_database = (
        _base_url.database if _base_url.database != TEST_DATABASE_NAME else "postgres"
    )
    maintenance_engine = create_engine(
        _base_url.set(database=maintenance_database),
        isolation_level="AUTOCOMMIT",  # CREATE DATABASE cannot run inside a transaction block
        connect_args={"connect_timeout": 5},
    )
    try:
        with maintenance_engine.connect() as connection:
            exists = connection.scalar(
                text("SELECT 1 FROM pg_database WHERE datname = :name"),
                {"name": TEST_DATABASE_NAME},
            )
            if not exists:
                connection.execute(text(f'CREATE DATABASE "{TEST_DATABASE_NAME}"'))
    finally:
        maintenance_engine.dispose()


def _run_migrations() -> None:
    """Apply Alembic migrations up to head against the test database."""
    config = Config(str(API_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(API_DIR / "migrations"))
    command.upgrade(config, "head")


@pytest.fixture(scope="session", autouse=True)
def _database() -> Iterator[None]:
    """Ensure the test schema is ready once before any test runs."""
    _create_database_if_missing()
    _run_migrations()
    yield


@pytest.fixture
def session() -> Iterator[Session]:
    """Yield a Session wrapped in an outer transaction that rolls back after each test."""
    connection = engine.connect()
    transaction = connection.begin()
    # sem savepoint os commits dos testes ficavam presos na BD
    test_session = Session(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        yield test_session
    finally:
        test_session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture
def client(session: Session) -> Iterator[TestClient]:
    """FastAPI TestClient wired to the per-test rolled-back session over HTTPS."""
    def override() -> Iterator[Session]:
        yield session

    app.dependency_overrides[get_session] = override
    # base_url must be https because the refresh cookie sets the Secure flag.
    with TestClient(app, base_url="https://testserver") as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def make_user(session: Session) -> Callable[..., UserAccount]:
    """Factory fixture that inserts and commits a UserAccount (defaults to researcher)."""
    def _make_user(
        email: str = "researcher@example.org",
        password: str = TEST_PASSWORD,
        role: UserRole = UserRole.RESEARCHER,
        totp_secret: str | None = None,
        totp_confirmed: bool = True,
    ) -> UserAccount:
        user = UserAccount(
            email=email,
            password_hash=hash_password(password),
            role=role,
            totp_secret=totp_secret,
            totp_confirmed_at=(
                datetime.now(UTC) if totp_secret is not None and totp_confirmed else None
            ),
        )
        session.add(user)
        session.commit()
        return user

    return _make_user


@pytest.fixture
def make_study(session: Session) -> Callable[..., Study]:
    """Factory fixture that creates a balanced Lisbon-timezone study with a random device salt."""
    def _make_study(
        title: str = "A study",
        *,
        kind: StudyKind = StudyKind.PARTICIPANTS,
        status: StudyStatus = StudyStatus.DRAFT,
    ) -> Study:
        study = Study(
            title=title,
            kind=kind,
            status=status,
            timezone="Europe/Lisbon",
            max_prompts_per_day=4,
            max_prompts_per_slot=2,
            schedule_style=ScheduleStyle.BALANCED,
            device_salt=secrets.token_bytes(32),
        )
        session.add(study)
        session.commit()
        return study

    return _make_study


@pytest.fixture
def make_participant(session: Session) -> Callable[..., Participant]:
    """Factory fixture for an active participant, hashing the device token if supplied."""
    def _make_participant(
        study: Study,
        device_token: str | None = None,
        alias: str = "P01",
    ) -> Participant:
        participant = Participant(
            study_id=study.id,
            alias=alias,
            status=ParticipantStatus.ACTIVE,
            device_token_hash=hash_token(device_token) if device_token else None,
            entered_at=datetime.now(UTC),
        )
        session.add(participant)
        session.commit()
        return participant

    return _make_participant


@pytest.fixture
def bearer_headers() -> Callable[[UserAccount], dict[str, str]]:
    """Build Authorization Bearer headers for a researcher or admin account."""
    def _bearer_headers(user: UserAccount) -> dict[str, str]:
        return {"Authorization": f"Bearer {create_access_token(user)}"}

    return _bearer_headers
