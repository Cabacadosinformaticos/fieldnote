"""Request and response bodies for immediate prompt requests."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

PromptRequestStatus = Literal["pending", "planned", "unplanned"]


class PromptRequestCreate(BaseModel):
    """Batch request to queue an immediate prompt for selected active participants."""

    activity_id: uuid.UUID
    participant_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)

    @field_validator("participant_ids")
    @classmethod
    def _unique_participants(cls, value: list[uuid.UUID]) -> list[uuid.UUID]:
        # Reject duplicates up front so the service doesn't create two requests for one person.
        if len(set(value)) != len(value):
            raise ValueError("participant_ids must be unique")
        return value


class PromptRequestOut(BaseModel):
    """Status and resulting prompt details of an immediate prompt request."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    study_id: uuid.UUID
    activity_id: uuid.UUID
    participant_id: uuid.UUID
    participant_alias: str | None = None
    requested_by: uuid.UUID | None = None
    requested_at: datetime
    status: PromptRequestStatus
    prompt_id: uuid.UUID | None = None
    reason: str | None = None
    processed_at: datetime | None = None
    scheduled_at: datetime | None = None
    sent_at: datetime | None = None
