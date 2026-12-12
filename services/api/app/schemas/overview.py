"""Response bodies for the study overview page."""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.enums import EntryType


class OverviewParticipantCounts(BaseModel):
    """Participant totals broken down by lifecycle status."""

    total: int = 0
    active: int = 0
    pending_approval: int = 0
    declined: int = 0
    withdrawn: int = 0
    removed: int = 0


class OverviewEntryCounts(BaseModel):
    """Summary counters for submitted entries overall and on the current study day."""

    total: int = 0
    today: int = 0
    today_answered: int = 0
    today_free: int = 0


class OverviewAdherence(BaseModel):
    """Prompt funnel counts and response percentage for a window."""

    answered: int = 0
    sent: int = 0
    shown: int = 0
    opened: int = 0
    expired: int = 0
    planned: int = 0
    percentage: float = 0.0


class OverviewDay(BaseModel):
    """Per-day breakdown used by the overview adherence chart."""

    date: date
    answered: int = 0
    expired: int = 0
    sent_pending: int = 0
    planned: int = 0
    unplanned: int = 0
    free_entries: int = 0


class OverviewActivityEntries(BaseModel):
    """Entry volume per activity, split by free and late submissions."""

    activity_id: uuid.UUID
    title: str
    total: int = 0
    free: int = 0
    late: int = 0


class OverviewEntry(BaseModel):
    """Minimal entry preview shown in the overview's recent activity feed."""

    id: uuid.UUID
    participant_id: uuid.UUID
    participant_alias: str | None
    activity_id: uuid.UUID | None
    activity_title: str | None
    prompt_id: uuid.UUID | None
    entry_type: EntryType
    recorded_at: datetime
    received_at: datetime


class OverviewAlert(BaseModel):
    """Actionable warning card surfaced on the overview (e.g. silent participants, failing media)."""

    kind: Literal[
        "pending_approval",
        "no_entries",
        "failed_media",
        "unplanned_prompts",
        "code_ending",
        "invitation_expiring",
    ]
    participant_id: uuid.UUID | None = None
    alias: str | None = None
    entered_at: datetime | None = None
    last_entry_at: datetime | None = None
    entry_id: uuid.UUID | None = None
    activity_title: str | None = None
    count: int | None = None
    code_name: str | None = None
    ends_at: datetime | None = None
    waiting_count: int | None = None


class StudyOverviewOut(BaseModel):
    """Top-level payload for the study overview dashboard."""

    study_id: uuid.UUID
    date: date
    timezone: str
    participants: OverviewParticipantCounts
    entries: OverviewEntryCounts
    adherence_today: OverviewAdherence
    adherence_study: OverviewAdherence
    days: list[OverviewDay] = Field(default_factory=list)
    entries_by_type: dict[EntryType, int] = Field(default_factory=dict)
    entries_by_activity: list[OverviewActivityEntries] = Field(default_factory=list)
    late_total: int = 0
    last_entries: list[OverviewEntry] = Field(default_factory=list)
    alerts: list[OverviewAlert] = Field(default_factory=list)
