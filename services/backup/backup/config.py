"""Environment-backed configuration and key loader for the backup service."""

from __future__ import annotations

import logging
from pathlib import Path

from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from backup.crypto import validate_public_key

logger = logging.getLogger(__name__)

LEGACY_KEY_BYTES = 32  # v1 archives used a raw AES-256 key

# Shared local-dev defaults; rejected when FIELDNOTE_ENVIRONMENT=production.
_DEFAULT_DATABASE_URL = "postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote"
_DEFAULT_S3_ACCESS_KEY = "GK0123456789abcdef01234567"
_DEFAULT_S3_SECRET_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"


class Settings(BaseSettings):
    """Runtime settings loaded from FIELDNOTE_* environment variables."""

    model_config = SettingsConfigDict(env_prefix="FIELDNOTE_", extra="ignore")

    database_url: str = _DEFAULT_DATABASE_URL
    environment: str = "development"

    s3_endpoint: str = "http://127.0.0.1:8080"
    s3_bucket: str = "media"
    backups_bucket: str = "backups"
    s3_access_key: str = _DEFAULT_S3_ACCESS_KEY
    s3_secret_key: str = _DEFAULT_S3_SECRET_KEY
    s3_region: str = "garage"

    # The job only ever sees the public key; the private key stays off the cluster (NFR-13) and
    # is read only when a restore is given it explicitly.
    backup_public_key_file: Path = Path("/run/secrets/backup_public.pem")
    backup_private_key_file: Path | None = None
    # Defaulting to 6 days leaves a 1-day safety margin below the 7-day erasure window
    # (NFR-44 / 02/10 decision).
    retention_days: int = Field(default=6, ge=1, le=7)

    # Garage's admin API is used once to create the backups bucket and allow the S3 key.
    garage_admin_endpoint: str | None = None
    garage_admin_token: str | None = None

    pg_dump: str = "pg_dump"
    pg_restore: str = "pg_restore"
    command_timeout_seconds: int = Field(default=1800, ge=1)

    @model_validator(mode="after")
    def _validate_credentials(self) -> Settings:
        """Fail fast in production if any credential is still set to its dev default."""
        # Public development defaults are fine locally, never in production.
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


def _read_pem(path: Path, what: str) -> bytes:
    try:
        return Path(path).read_bytes()
    except OSError as exc:
        raise ValueError(f"cannot read the backup {what} at {path}: {exc}") from exc


def load_public_key(path: Path) -> RSAPublicKey:
    """Read the PEM recipient public key (RSA 3072 or 4096) used to encrypt archives."""
    pem = _read_pem(path, "public key")
    try:
        key = serialization.load_pem_public_key(pem)
    except (ValueError, UnsupportedAlgorithm) as exc:
        raise ValueError(f"the backup public key at {path} is not a valid PEM public key") from exc
    if not isinstance(key, rsa.RSAPublicKey):
        raise ValueError(f"the backup public key at {path} is not an RSA key")
    validate_public_key(key)
    return key


def load_private_key(path: Path) -> RSAPrivateKey:
    """Read the PEM private key needed to restore; only called when the operator passes it."""
    pem = _read_pem(path, "private key")
    try:
        key = serialization.load_pem_private_key(pem, password=None)
    except TypeError as exc:
        raise ValueError(
            f"the backup private key at {path} is passphrase protected; "
            "remove the passphrase first (openssl pkey -in KEY -out PLAIN)"
        ) from exc
    except (ValueError, UnsupportedAlgorithm) as exc:
        raise ValueError(f"the backup private key at {path} is not a valid PEM key") from exc
    if not isinstance(key, rsa.RSAPrivateKey):
        raise ValueError(f"the backup private key at {path} is not an RSA key")
    return key


def load_legacy_key(path: Path) -> bytes:
    """Read the raw 32-byte AES-256 key that protected old ``FNBACKUP1`` archives."""
    key = _read_pem(path, "legacy key")
    if len(key) != LEGACY_KEY_BYTES:
        raise ValueError(
            f"the legacy backup key must be exactly {LEGACY_KEY_BYTES} bytes, got {len(key)}"
        )
    return key
