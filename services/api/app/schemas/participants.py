"""Schemas for researcher-side participant management, identities and approvals."""

import uuid
from datetime import date, datetime, time
from typing import Literal

from pydantic import BaseModel, Field

from app.models.enums import Locale, ParticipantStatus


class ParticipantCreate(BaseModel):
    """Optional alias and contact details when inviting a participant individually."""

    alias: str | None = Field(default=None, min_length=1, max_length=80)
    name: str | None = Field(default=None, max_length=200)
    email: str | None = Field(default=None, max_length=320)


class RecentAdherenceDay(BaseModel):
    """One day's answered/sent totals for the mini adherence sparkline."""

    date: date
    answered: int
    sent: int


class PersonalInviteCodeOut(BaseModel):
    """Single-use personal code returned once at creation time."""

    code: str
    expires_at: datetime


class AvailabilityIntervalOut(BaseModel):
    start_time: time
    end_time: time
    weekdays: list[int]


class AvailabilitySummaryOut(BaseModel):
    """Read-only summary of a participant's declared availability windows."""

    any_time: bool
    intervals: list[AvailabilityIntervalOut]


class ParticipantOut(BaseModel):
    """Pseudonymous participant row shown in the study roster."""

    id: uuid.UUID
    alias: str | None
    status: ParticipantStatus
    entered_at: datetime | None
    erasure_due_at: datetime | None
    entry_route: str | None
    consented_at: datetime | None = None
    consent_version: str | None = None
    locale: Locale | None = None
    availability_summary: AvailabilitySummaryOut | None = None
    last_entry_at: datetime | None = None
    adherence_recent: list[RecentAdherenceDay] = Field(default_factory=list)
    # Set only while the person has not accepted the invitation yet (UC10 postcondition).
    invite_state: Literal["unused", "expired"] | None = None


class ParticipantAddedOut(ParticipantOut):
    """Creation response carrying the plaintext personal invite code before hashing."""

    invite_code: PersonalInviteCodeOut


class ParticipantIdentityOut(BaseModel):
    """Contact fields kept in the separate identity table."""

    name: str | None
    email: str | None


class ApprovalOut(BaseModel):
    """A waiting entry, shown without an alias, an identity or any answer."""

    order: int
    participant_id: uuid.UUID
    entered_at: datetime | None
    invite_code_id: uuid.UUID | None
    code: str | None
