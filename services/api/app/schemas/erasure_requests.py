"""Requests the research team passes to the administrator for an outside-the-app erasure."""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from app.models.enums import StudyRole, StudyStatus


class ErasureRequestCreate(BaseModel):
    """Payload from the research team when logging an external erasure request."""

    received_at: datetime


class ErasureRequestSummaryOut(BaseModel):
    """Compact view of a request kept in the study list even after erasure."""

    id: uuid.UUID
    status: Literal["pending", "done", "cancelled"]
    # Null once the participant is erased; the alias and the counts stay on the request.
    participant_id: uuid.UUID | None
    participant_alias: str
    study_id: uuid.UUID
    requested_by: uuid.UUID | None
    requested_by_name: str | None
    received_at: datetime
    created_at: datetime


class ErasureRequestCountsOut(BaseModel):
    """Impact numbers shown to the admin before confirming an irreversible wipe."""

    entries: int
    files: int
    entry_types: dict[str, int]
    has_identity: bool
    study_participants: int
    study_entries: int


class PendingErasureRequestOut(ErasureRequestSummaryOut):
    """Admin queue item combining the request with study context and current counts."""

    alias: str | None
    study_title: str
    study_status: StudyStatus | None = None
    study_ends_on: date | None = None
    study_timezone: str | None = None
    requested_by_role: StudyRole | None
    erasure_due_at: datetime | None = None
    counts: ErasureRequestCountsOut
