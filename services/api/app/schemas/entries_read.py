"""Response models for the researcher views of entries, timeline and adherence."""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.enums import EntryType, MediaStatus, PromptStatus
from app.schemas.entry_context import RoutePoint, Weather


class TagOut(BaseModel):
    id: uuid.UUID
    name: str


class MediaOut(BaseModel):
    id: uuid.UUID
    mime_type: str
    size_bytes: int
    status: MediaStatus
    url: str | None = None
    url_expires_at: datetime | None = None
    thumbnail_url: str | None = None
    thumbnail_url_expires_at: datetime | None = None


class EntryOut(BaseModel):
    """Full entry card including prompt timing, context, tags and signed media URLs."""

    id: uuid.UUID
    participant_id: uuid.UUID
    participant_alias: str | None
    activity_id: uuid.UUID | None
    activity_title: str | None
    prompt_id: uuid.UUID | None
    prompt_plan_date: date | None = None
    prompt_occurrence: int | None = None
    prompt_scheduled_at: datetime | None = None
    prompt_sent_at: datetime | None = None
    prompt_shown_at: datetime | None = None
    prompt_opened_at: datetime | None = None
    entry_type: EntryType
    body: str | None
    value: int | None
    scale_shown: dict[str, object] | None
    choice: str | None
    latitude: float | None
    longitude: float | None
    weather: Weather | None = None
    from_gallery: bool = False
    captured_at: datetime | None = None
    route_point_count: int | None = None
    route: list[RoutePoint] | None = None
    recorded_at: datetime
    received_at: datetime
    tags: list[TagOut] = Field(default_factory=list)
    media: list[MediaOut] = Field(default_factory=list)


class EntryListResponse(BaseModel):
    """Cursor-paginated entry list together with faceted filter counts."""

    items: list[EntryOut]
    next_cursor: str | None = None
    total: int
    type_totals: dict[EntryType, int]
    tag_totals: dict[uuid.UUID, int] = Field(default_factory=dict)
    tagged_total: int = 0
    free_total: int = 0
    late_total: int = 0


class EntryTagsUpdate(BaseModel):
    tag_ids: list[uuid.UUID] = Field(default_factory=list)


class MediaRetryOut(BaseModel):
    entry_id: uuid.UUID
    media_ids: list[uuid.UUID]


class EntryTagsOut(BaseModel):
    entry_id: uuid.UUID
    tags: list[TagOut] = Field(default_factory=list)


class TimelineEntry(BaseModel):
    id: uuid.UUID
    participant_id: uuid.UUID
    activity_id: uuid.UUID | None
    prompt_id: uuid.UUID | None
    entry_type: EntryType
    recorded_at: datetime
    tag_ids: list[uuid.UUID] = Field(default_factory=list)
    media_count: int = 0


class TimelineMarker(BaseModel):
    """Prompt lifecycle marker rendered on a participant's timeline lane."""

    prompt_id: uuid.UUID
    activity_id: uuid.UUID
    status: PromptStatus
    scheduled_at: datetime | None
    sent_at: datetime | None
    # True when the prompt has no matching entry yet (drawn as an unfilled marker).
    hollow: bool = True


class TimelineLane(BaseModel):
    """One participant row in the study timeline view."""

    participant_id: uuid.UUID
    alias: str | None
    entries: list[TimelineEntry] = Field(default_factory=list)
    markers: list[TimelineMarker] = Field(default_factory=list)


class TimelineResponse(BaseModel):
    zoom: Literal["week", "day", "hours"]
    start: datetime
    end: datetime
    lanes: list[TimelineLane]


class AdherencePrompt(BaseModel):
    prompt_id: uuid.UUID
    activity_id: uuid.UUID
    status: PromptStatus
    scheduled_at: datetime | None
    sent_at: datetime | None
    shown_at: datetime | None
    opened_at: datetime | None


class AdherenceCell(BaseModel):
    """One scheduled slot cell in a participant's daily adherence matrix."""

    occurrence: int
    state: Literal["answered", "expired", "sent_pending", "not_sent"]
    prompts: list[AdherencePrompt] = Field(default_factory=list)


class AdherenceDay(BaseModel):
    date: date
    cells: list[AdherenceCell] = Field(default_factory=list)
    free_entries: int = 0


class AdherenceParticipant(BaseModel):
    id: uuid.UUID
    alias: str | None


class AdherenceSummary(BaseModel):
    answered: int
    expired: int
    sent_pending: int
    not_sent: int
    denominator: int
    percentage: float


class AdherenceResponse(BaseModel):
    """Complete adherence matrix and overall percentage summary for a participant."""

    participant: AdherenceParticipant
    days: list[AdherenceDay]
    slots: list[int]
    states: list[Literal["answered", "expired", "sent_pending", "not_sent"]]
    summary: AdherenceSummary
