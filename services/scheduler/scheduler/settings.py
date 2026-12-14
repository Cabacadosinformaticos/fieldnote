"""Runtime settings of the scheduler service.

The pure planner in :mod:`scheduler.model` never reads the environment; this module is the only
place where the process configuration enters the library.
"""

from __future__ import annotations

import logging
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    """Environment-backed config for the scheduler daemon (all vars start with FIELDNOTE_)."""

    # Ignore unrelated env vars so the API and scheduler can share one .env / K8s Secret.
    model_config = SettingsConfigDict(env_prefix="FIELDNOTE_", extra="ignore")

    # The same database as the API: PostgreSQL is the only contract between the services.
    # The SQLAlchemy dialect suffix is removed in libpq_database_url for psycopg.
    database_url: str = "postgresql+psycopg://fieldnote:fieldnote@127.0.0.1:5432/fieldnote"
    database_connect_timeout_seconds: int = 5  # fail fast so a dead primary triggers lease loss quickly

    # Expo accepts sends without a token unless the project enforces push security.
    push_enabled: bool = True
    expo_access_token: str | None = None
    # Expo Push endpoint and the timeout of one batch. The timeout is below the lease TTL, so
    # a slow Expo cannot make the leader lose the lease inside one request.
    expo_push_url: str = "https://exp.host/--/api/v2/push/send"
    expo_push_timeout_seconds: float = 10.0

    # Studies close their activity windows at 22:00, so planning the next day at 22:00 local
    # leaves a complete day of prompts ahead (scheduler.md: "every night").
    plan_hour: int = Field(default=22, ge=0, le=23)
    # Used only when a study row has an unknown time zone. Normally the study's own zone
    # decides the local date and the planning hour.
    default_timezone: str = "UTC"

    # Active/standby coordination: renew every 5 s, expire after 15 s (2 missed ticks before failover).
    lease_name: str = "scheduler"
    # Both replicas must use the same lease_name: they compete for one leader_lease row.
    lease_ttl_seconds: int = Field(default=15, ge=3)
    lease_renew_seconds: float = Field(default=5.0, ge=0.5)

    # Main loop runs every 5 s; availability SHA-256 polling runs every 10 s to save DB chatter.
    tick_seconds: float = Field(default=5.0, gt=0)
    replan_poll_seconds: float = Field(default=10.0, gt=0)

    # Higher node cap than the pure library's 20k default, paired with a 10 s wall-clock guard
    # so a large study cannot stall the leader long enough to let the 15 s lease expire.
    plan_node_limit: int = Field(default=1_000_000, ge=1)
    plan_time_limit_seconds: float = Field(default=10.0, gt=0)
    send_batch_size: int = Field(default=100, ge=1, le=100)  # Expo's hard cap per HTTP POST is 100

    # Platform-wide weighted load allowed in one 15-minute slot, summed over every running
    # study (text=1, photo=2, audio=3, video=5). ``None`` switches the constraint off.
    slot_capacity: int | None = Field(default=40, ge=1)

    # Normalised to upper case by the validator below.
    log_level: str = "INFO"

    @field_validator("log_level")
    @classmethod
    def _normalise_log_level(cls, value: str) -> str:
        """Accept lowercase or padded level names like ' debug '."""
        return value.strip().upper()

    @model_validator(mode="after")
    def _renew_before_expiry(self) -> Settings:
        """Reject settings where the leader would renew after its lease expired."""
        # nunca deixar o renew maior que o TTL, senão perdemos o lease a meio
        if self.lease_renew_seconds >= self.lease_ttl_seconds:
            raise ValueError("lease_renew_seconds must be shorter than lease_ttl_seconds")
        return self

    @property
    def libpq_database_url(self) -> str:
        """The URL with the SQLAlchemy dialect suffix removed, for psycopg."""
        # The FastAPI service uses SQLAlchemy URLs (+psycopg/+psycopg2), but raw psycopg3 rejects them.
        return self.database_url.replace("postgresql+psycopg://", "postgresql://").replace(
            "postgresql+psycopg2://", "postgresql://"
        )

    def zone(self, name: str | None) -> ZoneInfo:
        """The zone of a study, falling back to the configured default when it is unknown."""
        candidate = (name or self.default_timezone).strip() or self.default_timezone
        try:
            return ZoneInfo(candidate)
        except (ZoneInfoNotFoundError, ValueError):
            # A typo in a study row must not crash the scheduler cycle for other studies.
            logger.warning("unknown study time zone %r, using %s", name, self.default_timezone)
            return ZoneInfo(self.default_timezone)


__all__ = ["Settings"]
