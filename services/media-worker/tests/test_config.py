"""Tests for production credential enforcement in media-worker Settings."""

from __future__ import annotations

import logging

import pytest

from media_worker.config import Settings


def _production_kwargs(**overrides: str) -> dict[str, str]:
    """Return a valid production Settings dict with optional overrides."""
    values = {
        "environment": "production",
        "database_url": "postgresql+psycopg://prod:secret@pg1/fieldnote",
        "s3_access_key": "GKprodaccesskey000000000001",
        "s3_secret_key": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    }
    values.update(overrides)
    return values


def test_production_accepts_non_default_credentials() -> None:
    """Explicit non-default secrets pass validation in production."""
    cfg = Settings(**_production_kwargs())
    assert cfg.environment == "production"


@pytest.mark.parametrize(
    ("field", "expected_var"),
    [
        ("database_url", "FIELDNOTE_DATABASE_URL"),
        ("s3_access_key", "FIELDNOTE_S3_ACCESS_KEY"),
        ("s3_secret_key", "FIELDNOTE_S3_SECRET_KEY"),
    ],
)
def test_production_refuses_default_credentials(field: str, expected_var: str) -> None:
    """Leaving any credential at its public dev default must fail Settings init in production."""
    kwargs = _production_kwargs()
    del kwargs[field]

    with pytest.raises(ValueError, match=expected_var):
        Settings(**kwargs)


def test_development_logs_warning_when_using_default_credentials(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Development mode warns about default credentials instead of failing."""
    with caplog.at_level(logging.WARNING, logger="media_worker.config"):
        Settings(environment="development")

    assert any("FIELDNOTE_DATABASE_URL" in record.message for record in caplog.records)
