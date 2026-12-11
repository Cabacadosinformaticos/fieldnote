"""Schemas for the optional participant account.

The account holds no name, no entries and no alias. A response never carries a recovery code after
creation and never carries an email address in clear, only its masked form.
"""

import re
import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.models.enums import ParticipantStatus
from app.schemas.participation import StudySummaryOut
from app.schemas.pool import PoolMemberOut

_EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class RecoveryAccountOut(BaseModel):
    recovery_code: str
    account_token: str
    token_type: str = "Account"
    confirmed: bool = False


class AccountLinkRequest(BaseModel):
    """Device tokens and optional pool credential to attach to an account."""

    # 50 tokens is plenty for one phone while bounding batch DB lookups.
    device_tokens: list[str] = Field(default_factory=list, max_length=50)
    pool_credential: str | None = Field(default=None, max_length=512)


class AccountConfirmRequest(AccountLinkRequest):
    """Payload for confirming a newly created recovery account."""

    pass


class RecoverySignInRequest(AccountLinkRequest):
    """Recovery-code sign-in payload, optionally linking current device tokens."""

    code: str = Field(min_length=1, max_length=40)


class EmailCodeRequest(BaseModel):
    """Request a 6-digit verification code sent to an email address."""

    email: str = Field(min_length=3, max_length=254)

    @field_validator("email")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        # Normalize case/whitespace so HMAC lookups always match.
        cleaned = value.strip().lower()
        if not _EMAIL_PATTERN.fullmatch(cleaned):
            raise ValueError("Enter a valid email address.")
        return cleaned


class EmailVerifyRequest(AccountLinkRequest):
    email: str = Field(min_length=3, max_length=254)
    code: str = Field(min_length=6, max_length=6, pattern=r"^\d{6}$")

    @field_validator("email")
    @classmethod
    def _validate_email(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not _EMAIL_PATTERN.fullmatch(cleaned):
            raise ValueError("Enter a valid email address.")
        return cleaned


class EmailCodeSentOut(BaseModel):
    detail: str


class AccountMethodsOut(BaseModel):
    recovery_code: bool
    email_masked: str | None
    # FR-99: Google sign-in is a production option and is off in the course project.
    google: bool = False


class AccountParticipationOut(BaseModel):
    participant_id: uuid.UUID
    study: StudySummaryOut
    status: ParticipantStatus
    alias: str | None
    erasure_due_at: datetime | None
    device_token: str | None = None


class AccountOut(BaseModel):
    """Current account status, configured methods and linked participations."""

    confirmed: bool
    created_at: datetime
    methods: AccountMethodsOut
    participations: list[AccountParticipationOut]
    pool_linked: bool


class PoolRestoredOut(BaseModel):
    credential: str
    member: PoolMemberOut


class SignInOut(BaseModel):
    """Session token and freshly rotated device/pool credentials after sign-in."""

    account_token: str
    token_type: str = "Account"
    created: bool = False
    participations: list[AccountParticipationOut]
    pool: PoolRestoredOut | None
