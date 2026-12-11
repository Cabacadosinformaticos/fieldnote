"""Request and response models for reusable activity templates."""

import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

from app.models.enums import EntryType


class TemplateSaveRequest(BaseModel):
    """Name chosen by the researcher when saving an activity as a template."""

    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be empty")
        return stripped


class TemplateFromRequest(BaseModel):
    """Template reference and optional title override when creating a new activity."""

    template_id: uuid.UUID
    title: str | None = None


class ActivityTemplateOut(BaseModel):
    """Summary fields shown in the researcher's template picker."""

    id: uuid.UUID
    name: str
    created_at: datetime
    title: str
    entry_types: list[EntryType]
    prompts_per_day: int
    expected_minutes: int
    track_route: bool
    capture_location: bool
