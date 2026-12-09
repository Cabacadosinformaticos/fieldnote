"""Environment-backed settings for the media worker."""

from __future__ import annotations

import logging

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)

# Local compose/dev defaults; refused at startup when FIELDNOTE_ENVIRONMENT=production.
_DEFAULT_DATABASE_URL = "postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote"
_DEFAULT_S3_ACCESS_KEY = "GK0123456789abcdef01234567"
_DEFAULT_S3_SECRET_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"


class Settings(BaseSettings):
    """Worker configuration loaded from ``FIELDNOTE_*`` environment variables."""

    model_config = SettingsConfigDict(env_prefix="FIELDNOTE_", extra="ignore")

    database_url: str = _DEFAULT_DATABASE_URL
    environment: str = "development"

    s3_endpoint: str = "http://localhost:8080"
    s3_bucket: str = "media"
    s3_access_key: str = _DEFAULT_S3_ACCESS_KEY
    s3_secret_key: str = _DEFAULT_S3_SECRET_KEY
    s3_region: str = "garage"

    rabbitmq_url: str = "amqp://fieldnote:fieldnote@127.0.0.1:5672/"
    rabbitmq_heartbeat_seconds: int = Field(default=60, ge=1)

    media_queue: str = "media.process"
    media_dead_letter_queue: str = "media.process.dead"
    media_max_delivery_attempts: int = 5
    ffmpeg_timeout_seconds: int = 300

    # Periodic reconciliation catches rows stranded in 'uploaded' after broker dead-lettering.
    reconcile_interval_seconds: int = Field(default=600, ge=1)
    stale_uploaded_seconds: int = Field(default=3600, ge=1)

    @model_validator(mode="after")
    def _validate_credentials(self) -> Settings:
        """Refuse to start in production if any DB or S3 credential uses the public default."""
        # Public dev defaults are convenient locally, but production must refuse to boot with them.
        checks = (
            ("FIELDNOTE_DATABASE_URL", self.database_url, _DEFAULT_DATABASE_URL),
            ("FIELDNOTE_S3_ACCESS_KEY", self.s3_access_key, _DEFAULT_S3_ACCESS_KEY),
            ("FIELDNOTE_S3_SECRET_KEY", self.s3_secret_key, _DEFAULT_S3_SECRET_KEY),
        )
        using_defaults = [name for name, value, default in checks if not value or value == default]
        if self.environment.strip().lower() == "production":
            if using_defaults:
                raise ValueError(
                    f"{using_defaults[0]} must not use the development default in production"
                )
        elif using_defaults:
            logger.warning(
                "Using development default credentials for %s; override in production",
                ", ".join(using_defaults),
            )
        return self


settings = Settings()
